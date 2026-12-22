import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import {
  blingV3Preset,
  getProviderPreset,
  type ErpProviderPreset,
} from "../providers/index.js";
import type { StorageAdapter, StoredOAuthToken } from "../storage/types.js";
import type { MetricsRegistry } from "./metrics.js";
import type { TenantRateLimiter } from "./rate-limiter.js";

export class OAuthTokenError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly errorSubtype?: string;
  readonly errorDescription?: string;

  constructor(params: {
    status: number;
    message: string;
    errorCode?: string;
    errorSubtype?: string;
    errorDescription?: string;
  }) {
    super(params.message);
    this.name = "OAuthTokenError";
    this.status = params.status;
    this.errorCode = params.errorCode;
    this.errorSubtype = params.errorSubtype;
    this.errorDescription = params.errorDescription;
  }
}

export interface UpstreamHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  bodyBytes?: Uint8Array;
}

export interface UpstreamTransport {
  request(req: {
    method: string;
    path: string; // e.g. "/produtos?pagina=1" or "/oauth/token"
    headers?: Record<string, string>;
    body?: string | Uint8Array;
  }): Promise<UpstreamHttpResponse>;
}

interface TokenApiResponse {
  access_token: string;
  refresh_token: string;
  expires_in?: number;
  refresh_expires_in?: number;
  token_type?: string;
  scope?: string;
}

const PROACTIVE_REFRESH_MARGIN_MS = 5 * 60 * 1000; // 5 minutes before expiration

/**
 * Centralized OAuth 2.0 token manager supporting:
 * - Bling ERP API v3 (HTTP Basic Auth, 6h access / 30d refresh)
 * - Olist ERP API v3 / Tiny (Keycloak form-body client_id+client_secret, 4h access / 1d refresh)
 * - Conta Azul API v2 (SPA hash `#/oauth/authorize`, HTTP Basic Auth, 1h access / up to 2y rotating refresh, `error_subtype`, programmatic revocation)
 *
 * Eliminates the classic rotating refresh_token race condition (`invalid_grant`)
 * via an in-process single-flight lock per tenant + OAuth rate guard.
 */
export class OAuthManager {
  private readonly inFlightRefreshes = new Map<string, Promise<StoredOAuthToken>>();
  private readonly revokedTenants = new Set<string>();
  private readonly preset: ErpProviderPreset;
  private keepAliveTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    private readonly rateLimiter: TenantRateLimiter,
    private readonly metrics: MetricsRegistry,
    private readonly transport: UpstreamTransport
  ) {
    this.preset = getProviderPreset(config.erpProvider) ?? blingV3Preset;
  }

  /**
   * Resolves OAuth client credentials for a specific tenant.
   * Supports per-tenant private apps (essential for Olist ERP v3 multi-tenant deployments
   * via `ERP_TENANT_CREDENTIALS` / `OLIST_TENANT_CREDENTIALS`) with fallback to global config.
   */
  resolveTenantCredentials(tenantId = "default"): {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  } {
    const custom = this.config.tenantOAuthCredentials[tenantId];
    if (custom) {
      return {
        clientId: custom.clientId,
        clientSecret: custom.clientSecret,
        redirectUri: custom.redirectUri ?? this.config.blingRedirectUri,
      };
    }
    return {
      clientId: this.config.blingClientId,
      clientSecret: this.config.blingClientSecret,
      redirectUri: this.config.blingRedirectUri,
    };
  }

  /**
   * Optional proactive OAuth refresh loop (especially valuable for Olist v3's 24h refresh_token TTL).
   */
  startKeepAlive(intervalMinutes = this.config.oauthKeepAliveIntervalMinutes): void {
    if (intervalMinutes <= 0 || this.keepAliveTimer) return;
    const intervalMs = Math.max(60_000, intervalMinutes * 60 * 1000);
    this.keepAliveTimer = setInterval(() => {
      void this.refreshExpiringTokens().catch(() => {});
    }, intervalMs);
    this.keepAliveTimer.unref?.();
  }

  stopKeepAlive(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  async refreshExpiringTokens(marginMs = 30 * 60 * 1000): Promise<{
    checked: number;
    refreshed: string[];
    failed: Array<{ tenantId: string; error: string }>;
  }> {
    const statuses = await this.store.listTokenStatuses();
    const refreshed: string[] = [];
    const failed: Array<{ tenantId: string; error: string }> = [];
    const now = Date.now();

    for (const st of statuses) {
      if (st.tenantId.startsWith("pix:") || this.revokedTenants.has(st.tenantId)) {
        continue;
      }
      if (st.expiresAt <= now + marginMs || st.refreshExpiresAt <= now + 6 * 3600 * 1000) {
        try {
          await this.refreshWithSingleFlightLock(st.tenantId);
          refreshed.push(st.tenantId);
        } catch (err) {
          failed.push({
            tenantId: st.tenantId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return { checked: statuses.length, refreshed, failed };
  }

  async buildAuthorizationUrl(tenantId = "default"): Promise<{ url: string; state: string }> {
    const state = crypto.randomBytes(24).toString("hex");
    await this.store.saveOAuthState(state, tenantId);
    const creds = this.resolveTenantCredentials(tenantId);

    const params = new URLSearchParams();
    params.set("response_type", "code");
    params.set("client_id", creds.clientId);
    if (this.preset.oauthIncludeRedirectUri) {
      params.set("redirect_uri", creds.redirectUri);
    }
    params.set("state", state);
    if (this.preset.oauthAuthorizeScope) {
      params.set("scope", this.preset.oauthAuthorizeScope);
    }

    // Conta Azul uses an SPA hash route (`https://login.contaazul.com/#/oauth/authorize`),
    // where OAuth query params MUST follow `#/oauth/authorize?`, NOT precede the `#`.
    if (this.config.blingAuthorizeUrl.includes("#")) {
      const separator = this.config.blingAuthorizeUrl.includes("?") ? "&" : "?";
      return {
        url: `${this.config.blingAuthorizeUrl}${separator}${params.toString()}`,
        state,
      };
    }

    const url = new URL(this.config.blingAuthorizeUrl);
    for (const [k, v] of params.entries()) {
      url.searchParams.set(k, v);
    }

    return { url: url.toString(), state };
  }

  async handleAuthorizationCallback(
    code: string,
    state: string
  ): Promise<StoredOAuthToken> {
    const tenantId = await this.store.consumeOAuthState(state);
    if (!tenantId) {
      throw new Error("Invalid or expired OAuth state parameter.");
    }

    return this.exchangeCodeForToken(tenantId, code);
  }

  async exchangeCodeForToken(
    tenantId: string,
    code: string
  ): Promise<StoredOAuthToken> {
    this.rateLimiter.acquireAuthSlot(tenantId);

    const creds = this.resolveTenantCredentials(tenantId);
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
    });
    if (this.preset.oauthIncludeRedirectUri) {
      form.set("redirect_uri", creds.redirectUri);
    }

    const tokenPayload = await this.callTokenEndpoint(form, tenantId);
    const stored = this.toStoredToken(tenantId, tokenPayload);
    this.revokedTenants.delete(tenantId);
    await this.store.saveToken(stored);
    return stored;
  }

  /**
   * Manually seeds credentials (useful for CLI bootstrap, migration, or sandbox).
   */
  async seedToken(token: StoredOAuthToken): Promise<void> {
    this.revokedTenants.delete(token.tenantId);
    await this.store.saveToken(token);
  }

  /**
   * Returns a valid access token for the tenant, transparently refreshing it
   * if expired or within the proactive refresh window.
   */
  async getValidAccessToken(
    tenantId = "default",
    options: { forceRefresh?: boolean } = {}
  ): Promise<string> {
    const existing = await this.store.getToken(tenantId);
    if (!existing) {
      if (this.config.gatewayMode === "sandbox") {
        const activeBootstrap = this.inFlightRefreshes.get(tenantId);
        if (activeBootstrap) {
          this.metrics.inc("oauthSingleFlightDeduped");
          const bootstrapped = await activeBootstrap;
          return bootstrapped.accessToken;
        }
        const bootstrapPromise = (async () => {
          const already = await this.store.getToken(tenantId);
          if (already) return already;
          return this.exchangeCodeForToken(tenantId, `sandbox-bootstrap-${tenantId}`);
        })();
        this.inFlightRefreshes.set(tenantId, bootstrapPromise);
        try {
          const bootstrapped = await bootstrapPromise;
          return bootstrapped.accessToken;
        } finally {
          this.inFlightRefreshes.delete(tenantId);
        }
      }
      throw new Error(
        `No OAuth2 token stored for tenant "${tenantId}". Authorize first via GET /_sidecar/oauth/authorize?tenant=${encodeURIComponent(tenantId)}`
      );
    }

    const needsRefresh =
      options.forceRefresh ||
      existing.expiresAt <= Date.now() + PROACTIVE_REFRESH_MARGIN_MS;

    if (!needsRefresh) {
      return existing.accessToken;
    }

    const refreshed = await this.refreshWithSingleFlightLock(tenantId, existing);
    return refreshed.accessToken;
  }

  /**
   * Single-flight refresh lock: if N concurrent requests hit an expired token,
   * only 1 call goes to /oauth/token and the remaining N-1 await the same promise.
   */
  async refreshWithSingleFlightLock(
    tenantId: string,
    snapshot?: StoredOAuthToken
  ): Promise<StoredOAuthToken> {
    const activePromise = this.inFlightRefreshes.get(tenantId);
    if (activePromise) {
      this.metrics.inc("oauthSingleFlightDeduped");
      return activePromise;
    }

    const refreshPromise = (async () => {
      // Double-check DB in case another refresh completed just before acquiring
      const latest = (await this.store.getToken(tenantId)) ?? snapshot;
      if (!latest) {
        if (this.revokedTenants.has(tenantId)) {
          throw new OAuthTokenError({
            status: 400,
            errorCode: "invalid_grant",
            errorSubtype: "access_revoked",
            errorDescription:
              "O acesso desta empresa foi revogado. Autorize novamente via /_sidecar/oauth/authorize.",
            message: `OAuth2 access for tenant "${tenantId}" was revoked (invalid_grant / access_revoked). Re-authorization required.`,
          });
        }
        throw new Error(`No refresh token available for tenant "${tenantId}".`);
      }

      if (
        snapshot &&
        latest.updatedAt > snapshot.updatedAt &&
        latest.expiresAt > Date.now() + PROACTIVE_REFRESH_MARGIN_MS
      ) {
        return latest;
      }

      this.rateLimiter.acquireAuthSlot(tenantId);
      this.metrics.inc("oauthRefreshesTotal");

      const form = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: latest.refreshToken,
      });

      const tokenPayload = await this.callTokenEndpoint(form, tenantId);
      const updated = this.toStoredToken(tenantId, tokenPayload);
      await this.store.saveToken(updated);
      return updated;
    })();

    this.inFlightRefreshes.set(tenantId, refreshPromise);
    try {
      return await refreshPromise;
    } finally {
      this.inFlightRefreshes.delete(tenantId);
    }
  }

  /**
   * Programmatically revokes a connected Conta Azul company connection via
   * `DELETE https://api-v2.contaazul.com/oauth/connections/{id_empresa}`.
   *
   * Per developers.contaazul.com/revokingaccess:
   * - Idempotent HTTP 204 response
   * - Immediately invalidates the `refresh_token`; the current `access_token`
   *   expires naturally within its 1h lifetime.
   */
  async revokeContaAzulConnection(
    tenantId = "default",
    explicitCompanyId?: string,
    options: { clearLocal?: boolean } = {}
  ): Promise<{ revoked: boolean; status: number; companyId: string; localTokenCleared: boolean }> {
    if (this.config.erpProvider !== "conta-azul-v2") {
      throw new Error(
        `Programmatic connection revocation is only supported for provider "conta-azul-v2" (active: "${this.config.erpProvider}").`
      );
    }

    const accessToken = await this.getValidAccessToken(tenantId);
    let companyId = (explicitCompanyId ?? "").trim();

    if (!companyId) {
      const infoRes = await this.transport.request({
        method: "GET",
        path: this.preset.endpoints.companyInfo,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
      });
      if (infoRes.status < 200 || infoRes.status >= 300) {
        throw new Error(
          `Failed to discover Conta Azul id_empresa via ${this.preset.endpoints.companyInfo} (HTTP ${infoRes.status}).`
        );
      }
      const parsed = JSON.parse(infoRes.body) as { id_empresa?: string | number };
      companyId = String(parsed.id_empresa ?? "").trim();
      if (!companyId) {
        throw new Error("Conta Azul /v1/pessoas/conta-conectada did not return id_empresa.");
      }
    }

    // Per developers.contaazul.com/revokingaccess: DELETE is idempotent; retry transient 502s.
    let revokeRes: UpstreamHttpResponse | null = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      revokeRes = await this.transport.request({
        method: "DELETE",
        path: `/oauth/connections/${encodeURIComponent(companyId)}`,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
      });
      if (revokeRes.status !== 502 || attempt === 3) {
        break;
      }
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }

    const finalRes = revokeRes!;
    if (finalRes.status === 204 || (finalRes.status >= 200 && finalRes.status < 300)) {
      const shouldClear = options.clearLocal !== false;
      this.revokedTenants.add(tenantId);
      if (shouldClear) {
        await this.store.deleteToken(tenantId);
      }
      return {
        revoked: true,
        status: finalRes.status,
        companyId,
        localTokenCleared: shouldClear,
      };
    }

    throw new OAuthTokenError({
      status: finalRes.status,
      message: `Conta Azul connection revocation failed with HTTP ${finalRes.status}: ${finalRes.body.slice(0, 300)}`,
    });
  }

  /**
   * Programmatically revokes a Bling API v3 OAuth2 token via
   * `POST https://api.bling.com.br/Api/v3/oauth/revoke` (HTTP Basic Auth).
   *
   * Per developer.bling.com.br/aplicativos#revogando-o-access-token:
   * - Supports `token`, `token_type_hint` (`access_token` | `refresh_token`)
   * - Supports advanced revocation via `revoke_action` (`logout` | `uninstall`)
   *   and `revoke_target` (`user` | `company`)
   */
  async revokeBlingToken(
    tenantId = "default",
    options: {
      tokenTypeHint?: "access_token" | "refresh_token";
      revokeAction?: "logout" | "uninstall";
      revokeTarget?: "user" | "company";
      clearLocal?: boolean;
    } = {}
  ): Promise<{
    revoked: boolean;
    status: number;
    tenantId: string;
    tokenTypeHint: "access_token" | "refresh_token";
    localTokenCleared: boolean;
  }> {
    if (this.config.erpProvider !== "bling-v3") {
      throw new Error(
        `Bling OAuth token revocation is only supported for provider "bling-v3" (active: "${this.config.erpProvider}").`
      );
    }

    const existing = await this.store.getToken(tenantId);
    if (!existing) {
      throw new Error(`No OAuth2 token stored for tenant "${tenantId}" to revoke.`);
    }

    const tokenTypeHint = options.tokenTypeHint ?? "refresh_token";
    const tokenValue =
      tokenTypeHint === "access_token" ? existing.accessToken : existing.refreshToken;

    const form = new URLSearchParams({
      token: tokenValue,
      token_type_hint: tokenTypeHint,
    });
    if (options.revokeAction) {
      form.set("revoke_action", options.revokeAction);
    }
    if (options.revokeTarget) {
      form.set("revoke_target", options.revokeTarget);
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };
    const basicCredentials = Buffer.from(
      `${this.config.blingClientId}:${this.config.blingClientSecret}`,
      "utf8"
    ).toString("base64");
    headers.Authorization = `Basic ${basicCredentials}`;
    if (this.config.blingEnableJwt) {
      headers["enable-jwt"] = "1";
    }

    this.rateLimiter.acquireAuthSlot(tenantId);

    const response = await this.transport.request({
      method: "POST",
      path: "/oauth/revoke",
      headers,
      body: form.toString(),
    });

    if (response.status >= 200 && response.status < 300) {
      const shouldClear = options.clearLocal !== false;
      this.revokedTenants.add(tenantId);
      if (shouldClear) {
        await this.store.deleteToken(tenantId);
      }
      return {
        revoked: true,
        status: response.status,
        tenantId,
        tokenTypeHint,
        localTokenCleared: shouldClear,
      };
    }

    const parsedErr = parseOAuthErrorBody(response.body);
    throw new OAuthTokenError({
      status: response.status,
      errorCode: parsedErr.errorCode,
      errorSubtype: parsedErr.errorSubtype,
      errorDescription: parsedErr.errorDescription,
      message: `Bling OAuth token revocation failed with HTTP ${response.status}: ${response.body.slice(0, 300)}`,
    });
  }

  private async callTokenEndpoint(
    form: URLSearchParams,
    tenantId = "default"
  ): Promise<TokenApiResponse> {
    const creds = this.resolveTenantCredentials(tenantId);
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };

    if (this.config.erpProvider === "bling-v3" && this.config.blingEnableJwt) {
      // Mandatory per developer.bling.com.br/migracao-jwt (opaque tokens deprecated)
      headers["enable-jwt"] = "1";
    }

    if (this.preset.oauthClientAuthMethod === "basic") {
      const basicCredentials = Buffer.from(
        `${creds.clientId}:${creds.clientSecret}`,
        "utf8"
      ).toString("base64");
      headers.Authorization = `Basic ${basicCredentials}`;
    } else {
      // Olist ERP / Keycloak passes client_id & client_secret in form body
      form.set("client_id", creds.clientId);
      form.set("client_secret", creds.clientSecret);
    }

    let response: UpstreamHttpResponse;
    const isExternalIdpInLive =
      this.config.gatewayMode === "live" &&
      !this.config.oauthTokenUrl.startsWith(this.config.blingUpstreamBaseUrl);

    if (isExternalIdpInLive) {
      const res = await fetch(this.config.oauthTokenUrl, {
        method: "POST",
        headers,
        body: form.toString(),
      });
      const outHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        outHeaders[k.toLowerCase()] = v;
      });
      response = {
        status: res.status,
        headers: outHeaders,
        body: await res.text(),
      };
    } else {
      response = await this.transport.request({
        method: "POST",
        path: this.preset.oauthTokenPath,
        headers,
        body: form.toString(),
      });
    }

    if (response.status < 200 || response.status >= 300) {
      const { errorCode, errorSubtype, errorDescription } = parseOAuthErrorBody(
        response.body
      );
      throw new OAuthTokenError({
        status: response.status,
        errorCode,
        errorSubtype,
        errorDescription,
        message: `OAuth2 token endpoint failed with HTTP ${response.status}${errorSubtype ? ` (${errorSubtype})` : errorCode ? ` (${errorCode})` : ""}: ${response.body.slice(0, 300)}`,
      });
    }

    let parsed: TokenApiResponse;
    try {
      parsed = JSON.parse(response.body) as TokenApiResponse;
    } catch {
      throw new Error(`OAuth2 token endpoint returned non-JSON body.`);
    }

    if (!parsed.access_token || !parsed.refresh_token) {
      throw new Error(
        `OAuth2 token response missing access_token or refresh_token.`
      );
    }

    return parsed;
  }

  private toStoredToken(tenantId: string, data: TokenApiResponse): StoredOAuthToken {
    const now = Date.now();
    const expiresInSec =
      typeof data.expires_in === "number" && data.expires_in > 0
        ? data.expires_in
        : this.preset.tokenLifetimes.accessTokenSec;
    const refreshExpiresInSec =
      typeof data.refresh_expires_in === "number" && data.refresh_expires_in > 0
        ? data.refresh_expires_in
        : this.preset.tokenLifetimes.refreshTokenSec;

    return {
      tenantId,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      tokenType: data.token_type ?? "Bearer",
      scope: data.scope ?? this.preset.oauthAuthorizeScope ?? "",
      expiresAt: now + expiresInSec * 1000,
      refreshExpiresAt: now + refreshExpiresInSec * 1000,
      updatedAt: now,
    };
  }
}

function parseOAuthErrorBody(rawBody: string): {
  errorCode?: string;
  errorSubtype?: string;
  errorDescription?: string;
} {
  try {
    const parsedErr = JSON.parse(rawBody) as {
      error?: unknown;
      error_subtype?: unknown;
      error_description?: unknown;
    };
    let errorCode: string | undefined;
    let errorSubtype: string | undefined;
    let errorDescription: string | undefined;

    if (typeof parsedErr.error === "string") {
      errorCode = parsedErr.error;
    } else if (parsedErr.error && typeof parsedErr.error === "object") {
      const nested = parsedErr.error as Record<string, unknown>;
      if (typeof nested.type === "string") errorCode = nested.type;
      if (typeof nested.description === "string") errorDescription = nested.description;
      else if (typeof nested.message === "string") errorDescription = nested.message;
    }

    if (typeof parsedErr.error_subtype === "string") {
      errorSubtype = parsedErr.error_subtype;
    }
    if (typeof parsedErr.error_description === "string") {
      errorDescription = parsedErr.error_description;
    }
    return { errorCode, errorSubtype, errorDescription };
  } catch {
    return {};
  }
}
