import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import type { MetricsRegistry } from "../core/metrics.js";
import { sleep } from "../core/rate-limiter.js";
import { stripTrailingSlashes } from "../core/url-utils.js";
import { generatePkcePair, timingSafeStringEqual } from "../storage/crypto.js";
import type {
  StorageAdapter,
  StoredOAuthToken,
  SyncedMlItem,
  SyncedMlQuestion,
} from "../storage/types.js";

export interface MlFetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type MlFetcher = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }
) => Promise<MlFetchResponse>;

export interface MlWebhookPayload {
  _id?: string;
  resource?: string;
  user_id?: number | string;
  topic?: string;
  application_id?: number | string;
  attempts?: number;
  sent?: string;
  received?: string;
}

export interface MlWebhookIngestInput {
  tenantId?: string;
  explicitTenantHeader?: boolean;
  tokenHeaderOrQuery?: string;
  rawBody: string;
  awaitHydration?: boolean;
}

export interface MlEnrichedQuestion {
  id: string;
  itemId: string;
  status: string;
  text: string;
  answerText: string;
  buyerId: string;
  dateCreated: string;
  itemTitle: string;
  sku: string;
  mlStock: number;
  mlPrice: number;
  erpProductId: number | null;
  erpProductName: string;
  erpStock: number | null;
  erpPrice: number | null;
  driftStatus: string;
}

const ML_DISCLAIMER =
  "Integracao independente, open source (MIT) e NAO OFICIAL com a API do Mercado Livre. " +
  "Mercado Livre (https://www.mercadolivre.com.br/) e marca operada no Brasil pela Ebazar.com.br Ltda. " +
  "(CNPJ 03.007.331/0001-41). Sem vinculo, patrocinio ou direitos sobre a marca.";

const ML_ACCESS_TOKEN_TTL_SEC = 6 * 3600; // 6 hours (21600s)
const ML_REFRESH_TOKEN_TTL_SEC = 180 * 24 * 3600; // 6 months (single-use rotating)

function mlTokenKey(tenantId: string): string {
  return `ml:${tenantId}`;
}

function extractMlSku(raw: Record<string, unknown>): string {
  const custom = typeof raw.seller_custom_field === "string" ? raw.seller_custom_field.trim() : "";
  if (custom) return custom;

  const findAttrSku = (attrs: unknown): string => {
    if (!Array.isArray(attrs)) return "";
    for (const a of attrs) {
      if (a && typeof a === "object") {
        const rec = a as Record<string, unknown>;
        if (String(rec.id ?? "").toUpperCase() === "SELLER_SKU") {
          const val = String(rec.value_name ?? "").trim();
          if (val) return val;
        }
      }
    }
    return "";
  };

  const topSku = findAttrSku(raw.attributes);
  if (topSku) return topSku;

  if (Array.isArray(raw.variations)) {
    for (const v of raw.variations) {
      if (v && typeof v === "object") {
        const rec = v as Record<string, unknown>;
        const vCustom =
          typeof rec.seller_custom_field === "string" ? rec.seller_custom_field.trim() : "";
        if (vCustom) return vCustom;
        const vAttr = findAttrSku(rec.attributes);
        if (vAttr) return vAttr;
      }
    }
  }

  return "";
}

/**
 * Mercado Livre Marketplace Integration (OAuth 2.0 + PKCE S256, Single-Flight Refresh Lock,
 * <500ms Fast-ACK Webhooks, /missed_feeds Recovery, ERP Stock/Price Drift & Pre-Sale Q&A Hub).
 *
 * Official docs studied: https://developers.mercadolivre.com.br/devcenter
 */
export class MercadoLivreService {
  private readonly fetcher: MlFetcher;
  private readonly pkceVerifiers = new Map<string, { codeVerifier: string; expiresAt: number }>();
  private readonly inflightRefreshes = new Map<string, Promise<StoredOAuthToken>>();
  private readonly pendingHydrations = new Set<Promise<unknown>>();

  private readonly sandboxItems = new Map<string, Record<string, unknown>>();
  private readonly sandboxQuestions = new Map<string, Record<string, unknown>>();
  private readonly sandboxUsedRefreshTokens = new Set<string>();
  private sandboxSellerId = "99887766";

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    private readonly metrics: MetricsRegistry,
    fetcher?: MlFetcher
  ) {
    this.fetcher = fetcher ?? ((url, init) => fetch(url, init));
    this.seedSandboxData();
  }

  get isLiveConfigured(): boolean {
    return Boolean(this.config.mlClientId && this.config.mlClientSecret);
  }

  private seedSandboxData(): void {
    const nowIso = new Date().toISOString();
    const hourAgoIso = new Date(Date.now() - 3600_000).toISOString();

    const items: Array<Record<string, unknown>> = [
      {
        id: "MLB3849201920",
        title: "Cafeteira Espresso Inox 220V - Pronta Entrega",
        price: 589.9,
        available_quantity: 20, // Bling ERP has 14 -> OVERSELL_RISK!
        status: "active",
        seller_custom_field: "SKU-CAF-001",
        attributes: [{ id: "SELLER_SKU", value_name: "SKU-CAF-001" }],
        permalink: "https://produto.mercadolivre.com.br/MLB-3849201920-cafeteira-espresso-inox-220v",
      },
      {
        id: "MLB3849201921",
        title: "Moedor de Cafe Eletrico Ceramic",
        price: 249.5,
        available_quantity: 4, // Bling ERP has 4 -> IN_SYNC
        status: "active",
        seller_custom_field: "SKU-MOE-002",
        attributes: [{ id: "SELLER_SKU", value_name: "SKU-MOE-002" }],
        permalink: "https://produto.mercadolivre.com.br/MLB-3849201921-moedor-cafe-eletrico",
      },
      {
        id: "MLB3849201922",
        title: "Jogo 6 Xicaras Porcelana Barista",
        price: 159.9, // Bling ERP has 139.00 -> PRICE_MISMATCH
        available_quantity: 2,
        status: "active",
        seller_custom_field: "SKU-XIC-003",
        attributes: [{ id: "SELLER_SKU", value_name: "SKU-XIC-003" }],
        permalink: "https://produto.mercadolivre.com.br/MLB-3849201922-jogo-6-xicaras-porcelana",
      },
      {
        id: "MLB3849201923",
        title: "Cafeteira Italiana Inox 6 Xicaras",
        price: 189.9,
        available_quantity: 12, // Olist ERP has 18 -> UNDERSTOCKED_ON_ML (or SKU_NOT_IN_ERP in Bling)
        status: "active",
        seller_custom_field: "OLIST-CAF-01",
        attributes: [{ id: "SELLER_SKU", value_name: "OLIST-CAF-01" }],
        permalink: "https://produto.mercadolivre.com.br/MLB-3849201923-cafeteira-italiana-inox",
      },
    ];

    for (const item of items) {
      this.sandboxItems.set(String(item.id), item);
    }

    const questions: Array<Record<string, unknown>> = [
      {
        id: 13100000001,
        item_id: "MLB3849201920",
        status: "UNANSWERED",
        text: "Ola! Voce tem 15 unidades a pronta entrega em 220V com nota fiscal?",
        from: { id: 22334455 },
        date_created: nowIso,
        answer: null,
      },
      {
        id: 13100000002,
        item_id: "MLB3849201922",
        status: "UNANSWERED",
        text: "Oi, o conjunto acompanha pires? Consegue enviar hoje?",
        from: { id: 66778899 },
        date_created: hourAgoIso,
        answer: null,
      },
    ];

    for (const q of questions) {
      this.sandboxQuestions.set(String(q.id), q);
    }
  }

  getStatus(): Record<string, unknown> {
    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      baseUrl: this.config.mlBaseUrl,
      authorizeUrl: this.config.mlAuthorizeUrl,
      redirectUri: this.config.mlRedirectUri,
      oauthFlow: "Authorization Code + PKCE S256 + Single-Flight Rotating Refresh Lock (6h access / 6m refresh)",
      webhookSla: "<500ms HTTP 200 fast ACK with async resource hydration + /missed_feeds recovery",
      asyncWebhookHydration: this.config.mlAsyncWebhookHydration,
      disclaimer: ML_DISCLAIMER,
    };
  }

  // --- OAuth 2.0 + PKCE (S256) + Single-Flight Refresh Lock ---

  async buildAuthorizeUrl(tenantId = "default"): Promise<{
    url: string;
    state: string;
    codeChallenge: string;
    codeChallengeMethod: "S256";
  }> {
    this.pruneExpiredPkce();
    const state = crypto.randomBytes(24).toString("hex");
    const pkce = generatePkcePair();

    await this.store.saveOAuthState(state, tenantId, 10 * 60 * 1000);
    this.pkceVerifiers.set(state, {
      codeVerifier: pkce.codeVerifier,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    const url = new URL(this.config.mlAuthorizeUrl);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.config.mlClientId ?? "sandbox-ml-app-id");
    url.searchParams.set("redirect_uri", this.config.mlRedirectUri);
    url.searchParams.set("state", state);
    url.searchParams.set("scope", "offline_access");
    url.searchParams.set("code_challenge", pkce.codeChallenge);
    url.searchParams.set("code_challenge_method", pkce.codeChallengeMethod);

    return {
      url: url.toString(),
      state,
      codeChallenge: pkce.codeChallenge,
      codeChallengeMethod: pkce.codeChallengeMethod,
    };
  }

  async handleCallback(
    code: string,
    state: string
  ): Promise<{
    mode: "live" | "sandbox";
    tenantId: string;
    userId: string;
    token: StoredOAuthToken;
  }> {
    const tenantId = await this.store.consumeOAuthState(state);
    if (!tenantId) {
      throw new Error("Invalid or expired Mercado Livre OAuth state (CSRF check failed).");
    }

    const pkceEntry = this.pkceVerifiers.get(state);
    this.pkceVerifiers.delete(state);
    const now = Date.now();

    if (!this.isLiveConfigured) {
      const token: StoredOAuthToken = {
        tenantId: mlTokenKey(tenantId),
        accessToken: `APP_USR-sbx-${crypto.randomBytes(12).toString("hex")}`,
        refreshToken: `TG-sbx-${crypto.randomBytes(12).toString("hex")}`,
        tokenType: "Bearer",
        scope: "offline_access read write",
        expiresAt: now + ML_ACCESS_TOKEN_TTL_SEC * 1000,
        refreshExpiresAt: now + ML_REFRESH_TOKEN_TTL_SEC * 1000,
        updatedAt: now,
      };
      await this.store.saveToken(token);
      await this.store.mapCompanyToTenant(`ml:${this.sandboxSellerId}`, tenantId);
      return {
        mode: "sandbox",
        tenantId,
        userId: this.sandboxSellerId,
        token,
      };
    }

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: this.config.mlClientId!,
      client_secret: this.config.mlClientSecret!,
      code,
      redirect_uri: this.config.mlRedirectUri,
    });
    if (pkceEntry?.codeVerifier) {
      form.set("code_verifier", pkceEntry.codeVerifier);
    }

    const res = await this.fetcher(
      `${stripTrailingSlashes(this.config.mlBaseUrl)}/oauth/token`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
      }
    );

    const text = await res.text();
    if (!res.ok) {
      throw new Error(
        `Mercado Livre OAuth token exchange failed (HTTP ${res.status}): ${text.slice(0, 300)}`
      );
    }

    const parsed = JSON.parse(text) as {
      access_token: string;
      refresh_token?: string;
      token_type?: string;
      scope?: string;
      expires_in?: number;
      user_id?: number | string;
    };

    const token: StoredOAuthToken = {
      tenantId: mlTokenKey(tenantId),
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token ?? "",
      tokenType: parsed.token_type ?? "Bearer",
      scope: parsed.scope ?? "offline_access",
      expiresAt: now + (parsed.expires_in ?? ML_ACCESS_TOKEN_TTL_SEC) * 1000,
      refreshExpiresAt: now + ML_REFRESH_TOKEN_TTL_SEC * 1000,
      updatedAt: now,
    };

    await this.store.saveToken(token);
    const userId = parsed.user_id !== undefined ? String(parsed.user_id) : "";
    if (userId) {
      await this.store.mapCompanyToTenant(`ml:${userId}`, tenantId);
    }

    return { mode: "live", tenantId, userId, token };
  }

  async getValidAccessToken(
    tenantId = "default",
    opts: { forceRefresh?: boolean } = {}
  ): Promise<string> {
    let token = await this.store.getToken(mlTokenKey(tenantId));

    if (!token) {
      if (!this.isLiveConfigured) {
        const now = Date.now();
        token = {
          tenantId: mlTokenKey(tenantId),
          accessToken: `APP_USR-sbx-init-${crypto.randomBytes(10).toString("hex")}`,
          refreshToken: `TG-sbx-init-${crypto.randomBytes(10).toString("hex")}`,
          tokenType: "Bearer",
          scope: "offline_access read write",
          expiresAt: now + ML_ACCESS_TOKEN_TTL_SEC * 1000,
          refreshExpiresAt: now + ML_REFRESH_TOKEN_TTL_SEC * 1000,
          updatedAt: now,
        };
        await this.store.saveToken(token);
        await this.store.mapCompanyToTenant(`ml:${this.sandboxSellerId}`, tenantId);
        return token.accessToken;
      }
      throw new Error(
        `No Mercado Livre OAuth token stored for tenant "${tenantId}". Authorize at GET /_sidecar/mercadolivre/oauth/authorize first.`
      );
    }

    if (opts.forceRefresh || token.expiresAt - Date.now() <= 60_000) {
      const refreshed = await this.refreshWithSingleFlightLock(tenantId);
      return refreshed.accessToken;
    }

    return token.accessToken;
  }

  /**
   * Single-flight refresh lock for Mercado Livre's single-use rotating refresh_token (valid 6 months).
   * Guarantees concurrent workers never trigger parallel refresh calls that invalidate each other.
   */
  async refreshWithSingleFlightLock(tenantId = "default"): Promise<StoredOAuthToken> {
    const existing = this.inflightRefreshes.get(tenantId);
    if (existing) {
      this.metrics.inc("oauthSingleFlightDeduped");
      return existing;
    }

    const promise = this.performRefresh(tenantId).finally(() => {
      this.inflightRefreshes.delete(tenantId);
    });
    this.inflightRefreshes.set(tenantId, promise);
    return promise;
  }

  private async performRefresh(tenantId: string): Promise<StoredOAuthToken> {
    const current = await this.store.getToken(mlTokenKey(tenantId));
    if (!current || !current.refreshToken) {
      throw new Error(
        `Cannot refresh Mercado Livre token for tenant "${tenantId}": missing refresh_token (ensure scope=offline_access).`
      );
    }

    const now = Date.now();

    if (!this.isLiveConfigured) {
      if (this.sandboxUsedRefreshTokens.has(current.refreshToken)) {
        throw new Error("Mercado Livre sandbox refresh_token was already rotated (single-use).");
      }
      this.sandboxUsedRefreshTokens.add(current.refreshToken);
      // Small yield so concurrent callers test single-flight deduplication deterministically
      await sleep(15);

      const rotated: StoredOAuthToken = {
        tenantId: mlTokenKey(tenantId),
        accessToken: `APP_USR-sbx-ref-${crypto.randomBytes(12).toString("hex")}`,
        refreshToken: `TG-sbx-ref-${crypto.randomBytes(12).toString("hex")}`,
        tokenType: "Bearer",
        scope: current.scope || "offline_access read write",
        expiresAt: now + ML_ACCESS_TOKEN_TTL_SEC * 1000,
        refreshExpiresAt: now + ML_REFRESH_TOKEN_TTL_SEC * 1000,
        updatedAt: now,
      };
      await this.store.saveToken(rotated);
      this.metrics.inc("oauthRefreshesTotal");
      return rotated;
    }

    const form = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: this.config.mlClientId!,
      client_secret: this.config.mlClientSecret!,
      refresh_token: current.refreshToken,
    });

    const res = await this.fetcher(
      `${stripTrailingSlashes(this.config.mlBaseUrl)}/oauth/token`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
      }
    );

    const text = await res.text();
    if (!res.ok) {
      throw new Error(
        `Mercado Livre OAuth refresh failed (HTTP ${res.status}): ${text.slice(0, 300)}`
      );
    }

    const parsed = JSON.parse(text) as {
      access_token: string;
      refresh_token?: string;
      token_type?: string;
      scope?: string;
      expires_in?: number;
    };

    const rotated: StoredOAuthToken = {
      tenantId: mlTokenKey(tenantId),
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token || current.refreshToken,
      tokenType: parsed.token_type ?? "Bearer",
      scope: parsed.scope ?? current.scope,
      expiresAt: now + (parsed.expires_in ?? ML_ACCESS_TOKEN_TTL_SEC) * 1000,
      refreshExpiresAt: now + ML_REFRESH_TOKEN_TTL_SEC * 1000,
      updatedAt: now,
    };

    await this.store.saveToken(rotated);
    this.metrics.inc("oauthRefreshesTotal");
    return rotated;
  }

  // --- Fast-ACK Webhook Receiver (<500ms SLA) & Async Resource Hydration ---

  async ingestWebhook(input: MlWebhookIngestInput): Promise<{
    accepted: boolean;
    deduplicated: boolean;
    asyncHydration: boolean;
    eventId: string;
    tenantId: string;
    topic: string;
    resource: string;
    hydrated: boolean;
  }> {
    this.metrics.inc("webhooksReceived");

    if (this.config.mlWebhookToken) {
      const provided = (input.tokenHeaderOrQuery ?? "").trim();
      if (!provided || !timingSafeStringEqual(provided, this.config.mlWebhookToken)) {
        this.metrics.inc("webhooksRejectedSignature");
        throw new MercadoLivreWebhookError(
          "Missing or invalid Mercado Livre webhook token (X-Ml-Webhook-Token or ?token=)."
        );
      }
    }

    let payload: MlWebhookPayload;
    try {
      payload = JSON.parse(input.rawBody) as MlWebhookPayload;
    } catch {
      throw new Error("Mercado Livre webhook body is not valid JSON.");
    }

    if (!payload || typeof payload !== "object" || !payload.topic || !payload.resource) {
      throw new Error("Mercado Livre webhook payload requires 'topic' and 'resource'.");
    }

    // Verify application_id matches configured ML_CLIENT_ID when both are present
    if (
      this.config.mlClientId &&
      payload.application_id !== undefined &&
      String(payload.application_id).trim() !== String(this.config.mlClientId).trim()
    ) {
      this.metrics.inc("webhooksRejectedSignature");
      throw new MercadoLivreWebhookError(
        `Mercado Livre webhook application_id (${String(payload.application_id)}) does not match configured ML_CLIENT_ID.`
      );
    }

    let tenantId = input.tenantId ?? "default";
    if (!input.explicitTenantHeader && payload.user_id !== undefined) {
      const mapped = await this.store.getTenantByCompanyId(`ml:${String(payload.user_id)}`);
      if (mapped) tenantId = mapped;
    }

    const topic = String(payload.topic).trim();
    const resource = String(payload.resource).trim();
    const rawId =
      payload._id?.trim() || `${topic}-${resource}-${String(payload.sent ?? Date.now())}`;
    const eventId = `ml-${rawId}`;

    const isNew = await this.store.recordWebhookEventIfNew({
      eventId,
      tenantId,
      event: `mercadolivre.${topic}`,
      companyId: payload.user_id !== undefined ? String(payload.user_id) : "",
      payloadJson: input.rawBody,
      receivedAt: Date.now(),
    });

    if (!isNew) {
      this.metrics.inc("webhooksDeduplicated");
      return {
        accepted: true,
        deduplicated: true,
        asyncHydration: false,
        eventId,
        tenantId,
        topic,
        resource,
        hydrated: false,
      };
    }

    const shouldAsync =
      input.awaitHydration !== undefined
        ? !input.awaitHydration
        : this.config.mlAsyncWebhookHydration;

    if (shouldAsync) {
      const task = this.hydrateResourceSafe(tenantId, topic, resource).finally(() => {
        this.pendingHydrations.delete(task);
      });
      this.pendingHydrations.add(task);

      return {
        accepted: true,
        deduplicated: false,
        asyncHydration: true,
        eventId,
        tenantId,
        topic,
        resource,
        hydrated: false,
      };
    }

    const hydrated = await this.hydrateResourceSafe(tenantId, topic, resource);
    return {
      accepted: true,
      deduplicated: false,
      asyncHydration: false,
      eventId,
      tenantId,
      topic,
      resource,
      hydrated,
    };
  }

  async flushPendingHydrations(): Promise<void> {
    if (this.pendingHydrations.size === 0) return;
    await Promise.allSettled(Array.from(this.pendingHydrations));
  }

  private async hydrateResourceSafe(
    tenantId: string,
    topic: string,
    resource: string
  ): Promise<boolean> {
    try {
      const normalized = resource.startsWith("/") ? resource : `/${resource}`;
      const lowerTopic = topic.toLowerCase();

      if (lowerTopic.includes("item") || normalized.startsWith("/items/")) {
        const itemId = normalized.split("/")[2] ?? "";
        if (!itemId) return false;
        const raw = await this.fetchItem(tenantId, itemId);
        if (raw) {
          await this.persistItem(tenantId, raw);
          return true;
        }
        return false;
      }

      if (lowerTopic.includes("question") || normalized.startsWith("/questions/")) {
        const qId = normalized.split("/")[2] ?? "";
        if (!qId) return false;
        const raw = await this.fetchQuestion(tenantId, qId);
        if (raw) {
          await this.persistQuestion(tenantId, raw);
          return true;
        }
        return false;
      }

      // For orders_v2 / shipments / payments / claims in live mode, fetch resource to warm mirror/logs
      if (this.isLiveConfigured && normalized.startsWith("/")) {
        await this.callMlApi(tenantId, "GET", normalized);
        return true;
      }

      return true;
    } catch {
      // Never propagate background hydration failure to crash the server
      return false;
    }
  }

  // --- Listings, Stock Drift & Pre-Sale Q&A Operations ---

  async syncListingsAndQuestions(tenantId = "default"): Promise<{
    mode: "live" | "sandbox";
    itemsSynced: number;
    questionsSynced: number;
    disclaimer: string;
  }> {
    if (!this.isLiveConfigured) {
      let itemsSynced = 0;
      for (const raw of this.sandboxItems.values()) {
        await this.persistItem(tenantId, raw);
        itemsSynced += 1;
      }
      let questionsSynced = 0;
      for (const raw of this.sandboxQuestions.values()) {
        await this.persistQuestion(tenantId, raw);
        questionsSynced += 1;
      }
      return {
        mode: "sandbox",
        itemsSynced,
        questionsSynced,
        disclaimer: ML_DISCLAIMER,
      };
    }

    const me = await this.callMlApi(tenantId, "GET", "/users/me");
    const sellerId = String(me.id ?? "");
    if (!sellerId) {
      throw new Error("Could not resolve Mercado Livre seller id from GET /users/me.");
    }
    await this.store.mapCompanyToTenant(`ml:${sellerId}`, tenantId);

    const search = await this.callMlApi(
      tenantId,
      "GET",
      `/users/${encodeURIComponent(sellerId)}/items/search?limit=50`
    );
    const ids = Array.isArray(search.results)
      ? (search.results as unknown[]).map((v) => String(v))
      : [];

    let itemsSynced = 0;
    // Batch hydrate in chunks of 20 (official ML multiget chunk size)
    for (let i = 0; i < ids.length; i += 20) {
      const chunk = ids.slice(i, i + 20);
      const batch = await this.callMlApi(
        tenantId,
        "GET",
        `/items?ids=${encodeURIComponent(chunk.join(","))}`
      );
      const entries = Array.isArray(batch) ? batch : [];
      for (const entry of entries) {
        if (entry && typeof entry === "object") {
          const rec = entry as Record<string, unknown>;
          if (Number(rec.code) === 200 && rec.body && typeof rec.body === "object") {
            await this.persistItem(tenantId, rec.body as Record<string, unknown>);
            itemsSynced += 1;
          }
        }
      }
    }

    const qRes = await this.callMlApi(
      tenantId,
      "GET",
      `/questions/search?seller_id=${encodeURIComponent(sellerId)}&status=UNANSWERED&sort_fields=date_created&sort_types=DESC&limit=50`
    );
    const qList = Array.isArray(qRes.questions)
      ? (qRes.questions as Array<Record<string, unknown>>)
      : [];
    for (const q of qList) {
      await this.persistQuestion(tenantId, q);
    }

    return {
      mode: "live",
      itemsSynced,
      questionsSynced: qList.length,
      disclaimer: ML_DISCLAIMER,
    };
  }

  async getStockDriftReport(
    tenantId = "default",
    statusFilter?: string
  ): Promise<Record<string, unknown>> {
    const rows = await this.store.getMlStockDrift(tenantId, {
      status: statusFilter,
      limit: 200,
    });

    const summary = {
      totalListings: rows.length,
      oversellRisk: 0,
      understockedOnMl: 0,
      priceMismatch: 0,
      skuNotInErp: 0,
      inSync: 0,
    };

    for (const r of rows) {
      const st = String(r.drift_status ?? "");
      if (st === "OVERSELL_RISK") summary.oversellRisk += 1;
      else if (st === "UNDERSTOCKED_ON_ML") summary.understockedOnMl += 1;
      else if (st === "PRICE_MISMATCH") summary.priceMismatch += 1;
      else if (st === "SKU_NOT_IN_ERP") summary.skuNotInErp += 1;
      else if (st === "IN_SYNC") summary.inSync += 1;
    }

    return {
      tenantId,
      mode: this.isLiveConfigured ? "live" : "sandbox",
      summary,
      rows,
      disclaimer: ML_DISCLAIMER,
    };
  }

  /**
   * Pushes local ERP stock balance (`sync_products.estoque_saldo`) to Mercado Livre listings
   * (`PUT /items/{id}`) for listings with OVERSELL_RISK or UNDERSTOCKED_ON_ML drift.
   */
  async syncStockFromErp(
    tenantId = "default",
    options: { itemId?: string; dryRun?: boolean } = {}
  ): Promise<Record<string, unknown>> {
    const dryRun = options.dryRun === true;
    const rows = await this.store.getMlStockDrift(tenantId, { limit: 200 });
    const itemsMap = new Map(
      (await this.store.listMlItems(tenantId, 500)).map((it) => [it.id, it])
    );

    const candidates = rows.filter((r) => {
      if (r.erp_product_id == null) return false;
      if (options.itemId && String(r.ml_item_id) !== options.itemId) return false;
      const st = String(r.drift_status ?? "");
      return st === "OVERSELL_RISK" || st === "UNDERSTOCKED_ON_ML";
    });

    const updates: Array<Record<string, unknown>> = [];

    for (const row of candidates) {
      const itemId = String(row.ml_item_id);
      const previousMlStock = Number(row.ml_stock ?? 0);
      const targetStock = Math.max(0, Math.floor(Number(row.erp_stock ?? 0)));

      if (!dryRun) {
        if (this.isLiveConfigured) {
          await this.callMlApi(tenantId, "PUT", `/items/${encodeURIComponent(itemId)}`, {
            body: JSON.stringify({ available_quantity: targetStock }),
          });
        } else {
          const sbx = this.sandboxItems.get(itemId);
          if (sbx) sbx.available_quantity = targetStock;
        }

        const existing = itemsMap.get(itemId);
        if (existing) {
          await this.store.upsertMlItem({
            ...existing,
            availableQuantity: targetStock,
            syncedAt: Date.now(),
          });
        }
      }

      updates.push({
        itemId,
        sku: String(row.sku ?? ""),
        previousStatus: String(row.drift_status ?? ""),
        previousMlStock,
        newMlStock: targetStock,
        applied: !dryRun,
      });
    }

    return {
      tenantId,
      mode: this.isLiveConfigured ? "live" : "sandbox",
      dryRun,
      updatedCount: updates.length,
      updates,
      disclaimer: ML_DISCLAIMER,
    };
  }

  /**
   * Lists Mercado Livre buyer questions enriched with real-time ERP stock & price
   * so agents, operators, or WhatsApp/n8n workflows can answer accurately without overselling.
   */
  async listQuestionsEnriched(
    tenantId = "default",
    status?: string
  ): Promise<{
    tenantId: string;
    mode: "live" | "sandbox";
    count: number;
    questions: MlEnrichedQuestion[];
    disclaimer: string;
  }> {
    const [questions, driftRows, items] = await Promise.all([
      this.store.listMlQuestions(tenantId, { status, limit: 100 }),
      this.store.getMlStockDrift(tenantId, { limit: 500 }),
      this.store.listMlItems(tenantId, 500),
    ]);

    const driftByItem = new Map<string, Record<string, unknown>>();
    for (const r of driftRows) {
      driftByItem.set(String(r.ml_item_id), r);
    }
    const itemById = new Map(items.map((it) => [it.id, it]));

    const enriched: MlEnrichedQuestion[] = questions.map((q) => {
      const drift = driftByItem.get(q.itemId);
      const item = itemById.get(q.itemId);
      return {
        id: q.id,
        itemId: q.itemId,
        status: q.status,
        text: q.text,
        answerText: q.answerText,
        buyerId: q.buyerId,
        dateCreated: q.dateCreated,
        itemTitle: String(drift?.ml_title ?? item?.title ?? ""),
        sku: String(drift?.sku ?? item?.sku ?? ""),
        mlStock: Number(drift?.ml_stock ?? item?.availableQuantity ?? 0),
        mlPrice: Number(drift?.ml_price ?? item?.price ?? 0),
        erpProductId: drift?.erp_product_id != null ? Number(drift.erp_product_id) : null,
        erpProductName: String(drift?.erp_name ?? ""),
        erpStock: drift?.erp_product_id != null ? Number(drift.erp_stock ?? 0) : null,
        erpPrice: drift?.erp_product_id != null ? Number(drift.erp_price ?? 0) : null,
        driftStatus: String(drift?.drift_status ?? "UNKNOWN"),
      };
    });

    return {
      tenantId,
      mode: this.isLiveConfigured ? "live" : "sandbox",
      count: enriched.length,
      questions: enriched,
      disclaimer: ML_DISCLAIMER,
    };
  }

  async answerQuestion(
    tenantId = "default",
    questionId: string,
    text: string
  ): Promise<Record<string, unknown>> {
    const cleanText = text.trim();
    if (!cleanText) {
      throw new Error("Answer text cannot be empty.");
    }
    if (cleanText.length > 2000) {
      throw new Error("Mercado Livre answer text exceeds maximum length (2000 characters).");
    }

    const qId = String(questionId).trim();
    const numericId = Number(qId);

    if (this.isLiveConfigured) {
      await this.callMlApi(tenantId, "POST", "/answers", {
        body: JSON.stringify({
          question_id: Number.isSafeInteger(numericId) ? numericId : qId,
          text: cleanText,
        }),
      });
    } else {
      const sbx = this.sandboxQuestions.get(qId);
      if (sbx) {
        sbx.status = "ANSWERED";
        sbx.answer = {
          text: cleanText,
          status: "ACTIVE",
          date_created: new Date().toISOString(),
        };
      }
    }

    const existingList = await this.store.listMlQuestions(tenantId, { limit: 200 });
    const existing = existingList.find((q) => q.id === qId);
    const updated: SyncedMlQuestion = {
      tenantId,
      id: qId,
      itemId: existing?.itemId ?? String(this.sandboxQuestions.get(qId)?.item_id ?? ""),
      status: "ANSWERED",
      text: existing?.text ?? String(this.sandboxQuestions.get(qId)?.text ?? ""),
      answerText: cleanText,
      buyerId: existing?.buyerId ?? "",
      dateCreated: existing?.dateCreated ?? new Date().toISOString(),
      rawJson: JSON.stringify({
        ...(existing ? JSON.parse(existing.rawJson || "{}") : {}),
        id: qId,
        status: "ANSWERED",
        answer: { text: cleanText, date_created: new Date().toISOString() },
      }),
      syncedAt: Date.now(),
    };
    await this.store.upsertMlQuestion(updated);

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      questionId: qId,
      status: "ANSWERED",
      answerText: cleanText,
      disclaimer: ML_DISCLAIMER,
    };
  }

  /**
   * Recovers missed webhook notifications via `GET /missed_feeds?app_id=<ML_CLIENT_ID>`
   * (official Mercado Livre reliability pattern when webhooks fail or time out).
   */
  async recoverMissedFeeds(tenantId = "default"): Promise<Record<string, unknown>> {
    if (!this.isLiveConfigured) {
      const simulatedId = `missed-${Date.now()}`;
      const newQId = "13100000099";
      if (!this.sandboxQuestions.has(newQId)) {
        this.sandboxQuestions.set(newQId, {
          id: 13100000099,
          item_id: "MLB3849201921",
          status: "UNANSWERED",
          text: "Boa tarde! O moedor tem regulagem para espresso e prensa francesa?",
          from: { id: 77889900 },
          date_created: new Date().toISOString(),
          answer: null,
        });
      }
      const res = await this.ingestWebhook({
        tenantId,
        explicitTenantHeader: true,
        tokenHeaderOrQuery: this.config.mlWebhookToken,
        awaitHydration: true,
        rawBody: JSON.stringify({
          _id: simulatedId,
          resource: `/questions/${newQId}`,
          user_id: Number(this.sandboxSellerId),
          topic: "questions",
          application_id: Number(this.config.mlClientId || 123456789),
          attempts: 1,
          sent: new Date().toISOString(),
          received: new Date().toISOString(),
        }),
      });
      return {
        mode: "sandbox",
        recoveredCount: 1,
        results: [res],
        disclaimer: ML_DISCLAIMER,
      };
    }

    const feed = await this.callMlApi(
      tenantId,
      "GET",
      `/missed_feeds?app_id=${encodeURIComponent(this.config.mlClientId!)}`
    );
    const messages = Array.isArray(feed.messages)
      ? (feed.messages as Array<Record<string, unknown>>)
      : [];

    const results = [];
    for (const msg of messages) {
      const r = await this.ingestWebhook({
        tenantId,
        explicitTenantHeader: true,
        tokenHeaderOrQuery: this.config.mlWebhookToken,
        awaitHydration: true,
        rawBody: JSON.stringify(msg),
      });
      results.push(r);
    }

    return {
      mode: "live",
      recoveredCount: results.length,
      results,
      disclaimer: ML_DISCLAIMER,
    };
  }

  /**
   * Builds a realistic Mercado Livre webhook payload for local sandbox simulation.
   */
  createSandboxWebhookPayload(params: {
    topic?: string;
    resource?: string;
    itemId?: string;
    newAvailableQuantity?: number;
    questionText?: string;
    eventId?: string;
  } = {}): { rawBody: string; topic: string; resource: string } {
    const topic = params.topic ?? "items";
    let resource = params.resource ?? "";

    if (topic === "items") {
      const itemId = params.itemId ?? "MLB3849201920";
      const existing = this.sandboxItems.get(itemId);
      if (existing && typeof params.newAvailableQuantity === "number") {
        existing.available_quantity = params.newAvailableQuantity;
      }
      if (!resource) resource = `/items/${itemId}`;
    } else if (topic === "questions") {
      const qId = String(13100000100 + Math.floor(Math.random() * 9000));
      const itemId = params.itemId ?? "MLB3849201920";
      this.sandboxQuestions.set(qId, {
        id: Number(qId),
        item_id: itemId,
        status: "UNANSWERED",
        text: params.questionText ?? "Ola! Esse produto tem garantia de fabrica?",
        from: { id: 55443322 },
        date_created: new Date().toISOString(),
        answer: null,
      });
      if (!resource) resource = `/questions/${qId}`;
    }

    const rawBody = JSON.stringify({
      _id: params.eventId ?? crypto.randomUUID(),
      resource: resource || "/items/MLB3849201920",
      user_id: Number(this.sandboxSellerId),
      topic,
      application_id: Number(this.config.mlClientId || 123456789),
      attempts: 1,
      sent: new Date().toISOString(),
      received: new Date().toISOString(),
    });

    return { rawBody, topic, resource: resource || "/items/MLB3849201920" };
  }

  // --- Internal Helpers ---

  private async fetchItem(
    tenantId: string,
    itemId: string
  ): Promise<Record<string, unknown> | null> {
    if (!this.isLiveConfigured) {
      return this.sandboxItems.get(itemId) ?? null;
    }
    return this.callMlApi(tenantId, "GET", `/items/${encodeURIComponent(itemId)}`);
  }

  private async fetchQuestion(
    tenantId: string,
    questionId: string
  ): Promise<Record<string, unknown> | null> {
    if (!this.isLiveConfigured) {
      return this.sandboxQuestions.get(questionId) ?? null;
    }
    return this.callMlApi(tenantId, "GET", `/questions/${encodeURIComponent(questionId)}`);
  }

  private async persistItem(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<SyncedMlItem> {
    const item: SyncedMlItem = {
      tenantId,
      id: String(raw.id ?? ""),
      sku: extractMlSku(raw),
      title: String(raw.title ?? ""),
      price: Number(raw.price ?? 0),
      availableQuantity: Number(raw.available_quantity ?? 0),
      status: String(raw.status ?? "active"),
      permalink: String(raw.permalink ?? ""),
      rawJson: JSON.stringify(raw),
      syncedAt: Date.now(),
    };
    await this.store.upsertMlItem(item);
    return item;
  }

  private async persistQuestion(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<SyncedMlQuestion> {
    const fromObj = raw.from as Record<string, unknown> | undefined;
    const answerObj = raw.answer as Record<string, unknown> | undefined;
    const q: SyncedMlQuestion = {
      tenantId,
      id: String(raw.id ?? ""),
      itemId: String(raw.item_id ?? ""),
      status: String(raw.status ?? "UNANSWERED"),
      text: String(raw.text ?? ""),
      answerText: String(answerObj?.text ?? ""),
      buyerId: String(fromObj?.id ?? ""),
      dateCreated: String(raw.date_created ?? ""),
      rawJson: JSON.stringify(raw),
      syncedAt: Date.now(),
    };
    await this.store.upsertMlQuestion(q);
    return q;
  }

  private async callMlApi(
    tenantId: string,
    method: string,
    path: string,
    opts: { body?: string } = {}
  ): Promise<Record<string, unknown>> {
    const url = `${stripTrailingSlashes(this.config.mlBaseUrl)}${path}`;
    let accessToken = await this.getValidAccessToken(tenantId);
    let refreshedOn401 = false;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      };
      if (opts.body) headers["Content-Type"] = "application/json";

      const res = await this.fetcher(url, { method, headers, body: opts.body });

      if (res.status === 401 && !refreshedOn401) {
        refreshedOn401 = true;
        this.metrics.inc("proxy401Refreshes");
        accessToken = await this.getValidAccessToken(tenantId, { forceRefresh: true });
        continue;
      }

      if (res.status === 429 && attempt < 3) {
        this.metrics.inc("proxy429Retries");
        const retryAfter = Number(res.headers.get("retry-after"));
        const delayMs =
          !Number.isNaN(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 10_000)
            : 500 * 2 ** (attempt - 1);
        await sleep(delayMs);
        continue;
      }

      const text = await res.text();
      if (!res.ok) {
        throw new Error(
          `Mercado Livre API ${method} ${path} failed (HTTP ${res.status}): ${text.slice(0, 350)}`
        );
      }

      return (text ? JSON.parse(text) : {}) as Record<string, unknown>;
    }

    throw new Error(`Mercado Livre API ${method} ${path} exceeded retry limit.`);
  }

  private pruneExpiredPkce(): void {
    const now = Date.now();
    for (const [k, v] of this.pkceVerifiers.entries()) {
      if (v.expiresAt <= now) {
        this.pkceVerifiers.delete(k);
      }
    }
  }
}

export class MercadoLivreWebhookError extends Error {
  readonly status = 401;
  constructor(message: string) {
    super(message);
    this.name = "MercadoLivreWebhookError";
  }
}
