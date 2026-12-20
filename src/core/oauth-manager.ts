import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import { blingV3Preset, olistV3Preset, type ErpProviderPreset } from "../providers/index.js";
import type { StorageAdapter, StoredOAuthToken } from "../storage/types.js";
import type { MetricsRegistry } from "./metrics.js";
import type { TenantRateLimiter } from "./rate-limiter.js";

export interface UpstreamHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface UpstreamTransport {
  request(req: {
    method: string;
    path: string; // e.g. "/produtos?pagina=1" or "/oauth/token"
    headers?: Record<string, string>;
    body?: string;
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
 * Centralized OAuth 2.0 token manager supporting both:
 * - Bling ERP API v3 (HTTP Basic Auth, 6h access / 30d refresh)
 * - Olist ERP API v3 / Tiny (Keycloak form-body client_id+client_secret, 4h access / 1d refresh)
 *
 * Eliminates the classic rotating refresh_token race condition (`invalid_grant`)
 * via an in-process single-flight lock per tenant + OAuth rate guard.
 */
export class OAuthManager {
  private readonly inFlightRefreshes = new Map<string, Promise<StoredOAuthToken>>();
  private readonly preset: ErpProviderPreset;

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    private readonly rateLimiter: TenantRateLimiter,
    private readonly metrics: MetricsRegistry,
    private readonly transport: UpstreamTransport
  ) {
    this.preset =
      config.erpProvider === "olist-v3" ? olistV3Preset : blingV3Preset;
  }

  async buildAuthorizationUrl(tenantId = "default"): Promise<{ url: string; state: string }> {
    const state = crypto.randomBytes(24).toString("hex");
    await this.store.saveOAuthState(state, tenantId);

    const url = new URL(this.config.blingAuthorizeUrl);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.config.blingClientId);
    url.searchParams.set("state", state);

    if (this.preset.oauthAuthorizeScope) {
      url.searchParams.set("scope", this.preset.oauthAuthorizeScope);
    }
    if (this.preset.oauthIncludeRedirectUri) {
      url.searchParams.set("redirect_uri", this.config.blingRedirectUri);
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

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
    });
    if (this.preset.oauthIncludeRedirectUri) {
      form.set("redirect_uri", this.config.blingRedirectUri);
    }

    const tokenPayload = await this.callTokenEndpoint(form);
    const stored = this.toStoredToken(tenantId, tokenPayload);
    await this.store.saveToken(stored);
    return stored;
  }

  /**
   * Manually seeds credentials (useful for CLI bootstrap, migration, or sandbox).
   */
  async seedToken(token: StoredOAuthToken): Promise<void> {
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
        const bootstrapped = await this.exchangeCodeForToken(
          tenantId,
          `sandbox-bootstrap-${tenantId}`
        );
        return bootstrapped.accessToken;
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

      const tokenPayload = await this.callTokenEndpoint(form);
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

  private async callTokenEndpoint(form: URLSearchParams): Promise<TokenApiResponse> {
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };

    if (this.preset.oauthClientAuthMethod === "basic") {
      const basicCredentials = Buffer.from(
        `${this.config.blingClientId}:${this.config.blingClientSecret}`,
        "utf8"
      ).toString("base64");
      headers.Authorization = `Basic ${basicCredentials}`;
    } else {
      // Olist ERP / Keycloak passes client_id & client_secret in form body
      form.set("client_id", this.config.blingClientId);
      form.set("client_secret", this.config.blingClientSecret);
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
      throw new Error(
        `OAuth2 token endpoint failed with HTTP ${response.status}: ${response.body.slice(0, 300)}`
      );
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
