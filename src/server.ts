import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { SidecarConfig } from "./config.js";
import { MetricsRegistry } from "./core/metrics.js";
import { OAuthManager, type UpstreamTransport } from "./core/oauth-manager.js";
import { BlingGatewayProxy, LiveUpstreamTransport } from "./core/proxy.js";
import {
  CircuitBreakerOpenError,
  QuotaExceededError,
  TenantRateLimiter,
} from "./core/rate-limiter.js";
import { ResponseCache } from "./core/response-cache.js";
import {
  type FanoutFetcher,
  WebhookHub,
  WebhookSignatureError,
} from "./core/webhook-hub.js";
import { AssistService } from "./modules/assist-service.js";
import { renderDashboardHtml } from "./modules/dashboard-ui.js";
import { runHomologationFlow } from "./modules/homologation-runner.js";
import { SidecarMcpServer } from "./modules/mcp-server.js";
import { BlingSandboxServer } from "./modules/sandbox-server.js";
import { BlingSyncEngine, type SyncResource } from "./modules/sync-engine.js";
import { timingSafeStringEqual } from "./storage/crypto.js";
import { PostgresStore } from "./storage/postgres-store.js";
import { SqliteStore } from "./storage/sqlite-store.js";
import type { StorageAdapter } from "./storage/types.js";

export interface SidecarRuntime {
  app: Hono;
  config: SidecarConfig;
  store: StorageAdapter;
  metrics: MetricsRegistry;
  rateLimiter: TenantRateLimiter;
  oauth: OAuthManager;
  cache: ResponseCache;
  proxy: BlingGatewayProxy;
  webhookHub: WebhookHub;
  syncEngine: BlingSyncEngine;
  assist: AssistService;
  mcp: SidecarMcpServer;
  sandbox: BlingSandboxServer | null;
  init(): Promise<void>;
  close(): Promise<void>;
}

export interface CreateSidecarOptions {
  store?: StorageAdapter;
  transport?: UpstreamTransport;
  fanoutFetcher?: FanoutFetcher;
}

const PUBLIC_SIDECAR_PATHS = new Set([
  "/_sidecar/health",
  "/_sidecar/ui",
  "/_sidecar/oauth/callback",
  "/_sidecar/webhooks/bling",
]);

function createDefaultStore(config: SidecarConfig): StorageAdapter {
  if (config.storageDriver === "postgres") {
    if (!config.databaseUrl) {
      throw new Error(
        'STORAGE_DRIVER="postgres" requires DATABASE_URL (PostgreSQL / Supabase connection string).'
      );
    }
    return new PostgresStore({
      connectionString: config.databaseUrl,
      ssl: config.databaseSsl,
      maxPoolSize: config.databasePoolMax,
      encryptionKey: config.encryptionKey,
    });
  }

  return new SqliteStore(config.databasePath, config.encryptionKey);
}

export function createSidecarApp(
  config: SidecarConfig,
  options: CreateSidecarOptions = {}
): SidecarRuntime {
  const store = options.store ?? createDefaultStore(config);
  const metrics = new MetricsRegistry();
  const rateLimiter = new TenantRateLimiter(
    {
      rps: config.rateLimitRps,
      dailyLimit: config.rateLimitDaily,
      authPerMinLimit: config.rateLimitAuthPerMin,
      circuitBreakerErrorThreshold: config.circuitBreakerErrorThreshold,
      circuitBreakerWindowMs: config.circuitBreakerWindowMs,
      circuitBreakerCooldownMs: config.circuitBreakerCooldownMs,
    },
    store,
    metrics
  );

  let sandbox: BlingSandboxServer | null = null;
  let transport: UpstreamTransport;

  if (options.transport) {
    transport = options.transport;
  } else if (config.gatewayMode === "sandbox") {
    sandbox = new BlingSandboxServer({
      clientId: config.blingClientId,
      clientSecret: config.blingClientSecret,
      rateLimitRps: config.sandboxRateLimitRps,
    });
    transport = sandbox;
  } else {
    transport = new LiveUpstreamTransport(config.blingUpstreamBaseUrl);
  }

  const oauth = new OAuthManager(config, store, rateLimiter, metrics, transport);
  const cache = new ResponseCache(config.cacheGetTtlSeconds, config.cacheMaxEntries);
  const proxy = new BlingGatewayProxy(
    config,
    oauth,
    rateLimiter,
    cache,
    metrics,
    transport
  );
  const webhookHub = new WebhookHub(
    config,
    store,
    cache,
    metrics,
    options.fanoutFetcher
  );
  const syncEngine = new BlingSyncEngine(proxy, store, metrics);
  const assist = new AssistService(store);
  const mcp = new SidecarMcpServer({
    config,
    store,
    metrics,
    rateLimiter,
    cache,
    proxy,
    syncEngine,
    assist,
  });

  // Wire real-time webhooks directly into the SQL/BI mirror!
  webhookHub.onVerifiedWebhook(async (tenantId, payload) => {
    await syncEngine.applyWebhookEvent(tenantId, payload);
  });

  if (config.syncIntervalMinutes > 0) {
    syncEngine.startSchedule(config.syncIntervalMinutes);
  }

  const app = new Hono();

  // Optional Admin Key middleware for /_sidecar/* control plane routes
  app.use("/_sidecar/*", async (c, next) => {
    if (!config.adminKey || PUBLIC_SIDECAR_PATHS.has(c.req.path)) {
      await next();
      return;
    }

    const headerKey = c.req.header("x-sidecar-key");
    const authHeader = c.req.header("authorization") ?? "";
    const bearerKey = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const provided = headerKey || bearerKey;

    if (!provided || !timingSafeStringEqual(provided, config.adminKey)) {
      return c.json(
        {
          error: "unauthorized",
          message: "Missing or invalid SIDECAR_ADMIN_KEY (use X-Sidecar-Key header).",
        },
        401
      );
    }

    await next();
  });

  // --- Root Info & Trademark Notice ---
  app.get("/", (c) =>
    c.json({
      service: "erp-sidecar",
      version: "0.1.0",
      mode: config.gatewayMode,
      storageDriver: store.driver,
      notice:
        "Unofficial open-source community project (MIT). Bling (https://www.bling.com.br/) is a trademark of LWSA S/A (CNPJ 02.351.877/0011-24). No affiliation or trademark ownership is claimed.",
      endpoints: {
        dashboardUi: "/_sidecar/ui",
        proxy: "/v3/* (or /Api/v3/*)",
        mcpHttp: "/_sidecar/mcp",
        health: "/_sidecar/health",
        metrics: "/_sidecar/metrics",
        oauthAuthorize: "/_sidecar/oauth/authorize",
        webhooks: "/_sidecar/webhooks/bling",
        sync: "/_sidecar/sync/run",
        bi: "/_sidecar/bi/summary",
        assist: "/_sidecar/assist/order-status",
      },
    })
  );

  // --- Lightweight Web Dashboard UI ---
  app.get("/_sidecar/ui", (c) => {
    const html = renderDashboardHtml({
      mode: config.gatewayMode,
      storageDriver: store.driver,
      requiresAdminKey: Boolean(config.adminKey),
    });
    return c.html(html, 200);
  });

  // --- Native Built-in MCP Server (Streamable HTTP JSON-RPC 2.0) ---
  app.get("/_sidecar/mcp", (c) =>
    c.json({
      name: "erp-sidecar",
      version: "0.1.0",
      transport: ["streamable-http", "stdio"],
      stdioCommand: "erp-sidecar mcp",
      toolsCount: mcp.listTools().length,
      resourcesCount: mcp.listResources().length,
      tools: mcp.listTools().map((t) => ({ name: t.name, description: t.description })),
    })
  );

  app.post("/_sidecar/mcp", async (c) => {
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON body." },
        },
        400
      );
    }

    if (Array.isArray(payload)) {
      const results = [];
      for (const item of payload) {
        const resp = await mcp.handleJsonRpc(item);
        if (resp !== null) results.push(resp);
      }
      if (results.length === 0) {
        return c.body(null, 202);
      }
      return c.json(results, 200);
    }

    const response = await mcp.handleJsonRpc(payload);
    if (response === null) {
      return c.body(null, 202);
    }
    return c.json(response, 200);
  });

  // --- Health & Observability ---
  app.get("/_sidecar/health", (c) =>
    c.json({
      status: "ok",
      mode: config.gatewayMode,
      storageDriver: store.driver,
      timestamp: new Date().toISOString(),
    })
  );

  app.get("/_sidecar/metrics", async (c) => {
    const format = c.req.query("format");
    if (format === "prometheus") {
      return c.text(metrics.toPrometheus(), 200, {
        "content-type": "text/plain; version=0.0.4; charset=utf-8",
      });
    }
    const tenantId = resolveTenantId(c);
    const [tenantRateLimit, syncCounts] = await Promise.all([
      rateLimiter.getTenantStats(tenantId),
      store.getSyncCounts(tenantId),
    ]);
    return c.json(
      metrics.snapshot({
        mode: config.gatewayMode,
        storageDriver: store.driver,
        cacheEntries: cache.size(),
        tenantRateLimit,
        syncCounts,
      })
    );
  });

  // --- OAuth 2.0 Control Plane ---
  app.get("/_sidecar/oauth/authorize", async (c) => {
    const tenantId = resolveTenantId(c);
    const { url, state } = await oauth.buildAuthorizationUrl(tenantId);
    if (c.req.query("format") === "json") {
      return c.json({ tenantId, state, authorizeUrl: url });
    }
    return c.redirect(url, 302);
  });

  app.get("/_sidecar/oauth/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return c.json({ error: "Missing required query params: code and state." }, 400);
    }

    try {
      const token = await oauth.handleAuthorizationCallback(code, state);
      return c.json({
        status: "authorized",
        tenantId: token.tenantId,
        expiresAt: new Date(token.expiresAt).toISOString(),
        refreshExpiresAt: new Date(token.refreshExpiresAt).toISOString(),
      });
    } catch (err) {
      return c.json(
        { error: "oauth_callback_failed", message: errorMessage(err) },
        400
      );
    }
  });

  app.get("/_sidecar/oauth/status", async (c) => {
    return c.json({
      mode: config.gatewayMode,
      tokens: await store.listTokenStatuses(),
    });
  });

  app.post("/_sidecar/oauth/refresh", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const updated = await oauth.refreshWithSingleFlightLock(tenantId);
      return c.json({
        status: "refreshed",
        tenantId: updated.tenantId,
        expiresAt: new Date(updated.expiresAt).toISOString(),
      });
    } catch (err) {
      return c.json({ error: "oauth_refresh_failed", message: errorMessage(err) }, 400);
    }
  });

  // --- Webhook Hub (Verify HMAC, Dedup, Cache Invalidation, Real-time Sync, Fan-out & DLQ) ---
  app.post("/_sidecar/webhooks/bling", async (c) => {
    const tenantId = resolveTenantId(c);
    const rawBody = await c.req.text();
    const signatureHeader = c.req.header("x-bling-signature-256");

    try {
      const result = await webhookHub.ingest({
        tenantId,
        rawBody,
        signatureHeader,
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        return c.json({ error: "invalid_signature", message: err.message }, 401);
      }
      return c.json({ error: "invalid_webhook", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/webhooks/events", async (c) => {
    const limit = Number(c.req.query("limit") ?? 50);
    return c.json({ events: await store.listRecentWebhooks(Math.min(limit, 200)) });
  });

  app.get("/_sidecar/webhooks/dlq", async (c) => {
    const statusParam = c.req.query("status");
    const status =
      statusParam === "failed" || statusParam === "replayed" ? statusParam : undefined;
    return c.json({ items: await store.listWebhookDlq(status) });
  });

  app.post("/_sidecar/webhooks/dlq/:id/replay", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: "Invalid DLQ id." }, 400);
    }
    try {
      const result = await webhookHub.replayDlqEntry(id);
      return c.json(result, result.ok ? 200 : 502);
    } catch (err) {
      return c.json({ error: "dlq_replay_failed", message: errorMessage(err) }, 404);
    }
  });

  // --- Integrated SQL / BI Sync Engine ---
  app.post("/_sidecar/sync/run", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as { resource?: string };
    const resourceParam = body.resource ?? c.req.query("resource") ?? "all";
    const allowed: SyncResource[] = ["all", "products", "contacts", "orders", "invoices"];
    if (!allowed.includes(resourceParam as SyncResource)) {
      return c.json(
        { error: `Invalid resource. Allowed: ${allowed.join(", ")}` },
        400
      );
    }

    try {
      const report = await syncEngine.syncAll(tenantId, resourceParam as SyncResource);
      return c.json(report, report.errors.length === 0 ? 200 : 207);
    } catch (err) {
      return c.json({ error: "sync_failed", message: errorMessage(err) }, 409);
    }
  });

  app.get("/_sidecar/sync/status", async (c) => {
    const tenantId = resolveTenantId(c);
    const [counts, recentRuns] = await Promise.all([
      store.getSyncCounts(tenantId),
      store.listSyncRuns(tenantId),
    ]);
    return c.json({
      tenantId,
      counts,
      recentRuns,
    });
  });

  // --- BI / Analytics Read Endpoints (0 Bling API calls!) ---
  app.get("/_sidecar/bi/summary", async (c) => {
    const tenantId = resolveTenantId(c);
    return c.json(await store.getBiSummary(tenantId));
  });

  app.get("/_sidecar/bi/sales-daily", async (c) => {
    const tenantId = resolveTenantId(c);
    const limit = Number(c.req.query("limit") ?? 30);
    return c.json({ rows: await store.getSalesDaily(tenantId, Math.min(limit, 365)) });
  });

  app.get("/_sidecar/bi/low-stock", async (c) => {
    const tenantId = resolveTenantId(c);
    const threshold = Number(c.req.query("threshold") ?? 10);
    return c.json({
      threshold,
      items: await store.getLowStockProducts(tenantId, threshold),
    });
  });

  app.get("/_sidecar/bi/orders", async (c) => {
    const tenantId = resolveTenantId(c);
    return c.json({
      orders: await store.searchOrders(tenantId, {
        numero: c.req.query("numero"),
        documento: c.req.query("documento"),
        status: c.req.query("status"),
        limit: Number(c.req.query("limit") ?? 50),
      }),
    });
  });

  // --- Pós-Venda / WhatsApp / n8n / AI Agent Safe Lookup Endpoints ---
  app.get("/_sidecar/assist/order-status", async (c) => {
    const tenantId = resolveTenantId(c);
    const numero = c.req.query("numero");
    const documento = c.req.query("documento");
    if (!numero && !documento) {
      return c.json(
        { error: "Provide at least one filter: ?numero=<order> or ?documento=<cpf_cnpj>" },
        400
      );
    }
    const orders = await assist.lookupOrderStatus(tenantId, { numero, documento });
    return c.json({ count: orders.length, orders });
  });

  app.get("/_sidecar/assist/product-stock", async (c) => {
    const tenantId = resolveTenantId(c);
    const query = c.req.query("query") ?? c.req.query("q") ?? "";
    if (!query.trim()) {
      return c.json({ error: "Provide ?query=<product name or sku>" }, 400);
    }
    const products = await assist.lookupProductStock(tenantId, query);
    return c.json({ count: products.length, products });
  });

  // --- Automated Homologation Endpoint ---
  app.post("/_sidecar/homologate/run", async (c) => {
    const tenantId = resolveTenantId(c);
    if (sandbox) sandbox.resetHomologation();
    const report = await runHomologationFlow(proxy, tenantId);
    return c.json(report, report.success ? 200 : 502);
  });

  // --- Sandbox Utilities (enabled only in sandbox mode) ---
  app.post("/_sidecar/sandbox/emit-webhook", async (c) => {
    if (!sandbox) {
      return c.json(
        { error: "Sandbox utilities are only available when GATEWAY_MODE=sandbox." },
        404
      );
    }
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      event?: string;
      eventId?: string;
      data?: Record<string, unknown>;
    };

    const event = body.event ?? "stock.changed";
    const data = body.data ?? {
      produto: { id: 1001 },
      saldoFisicoTotal: 5,
    };

    const signed = sandbox.createSignedWebhook({
      event,
      eventId: body.eventId,
      data,
    });

    const result = await webhookHub.ingest({
      tenantId,
      rawBody: signed.rawBody,
      signatureHeader: signed.signatureHeader,
    });

    return c.json({
      simulated: true,
      signatureHeader: signed.signatureHeader,
      result,
    });
  });

  // --- Transparent Bling v3 Reverse Proxy (/v3/* and /Api/v3/*) ---
  const handleProxy = async (c: Context) => {
    const tenantId = resolveTenantId(c);
    const url = new URL(c.req.url);
    const strippedPath = url.pathname.replace(/^\/(?:Api\/)?v3/i, "") || "/";
    const pathWithQuery = `${strippedPath}${url.search}`;

    const rawHeaders: Record<string, string> = {};
    c.req.raw.headers.forEach((value, key) => {
      rawHeaders[key.toLowerCase()] = value;
    });

    const bypassCache =
      rawHeaders["x-bypass-cache"] === "true" ||
      rawHeaders["cache-control"]?.includes("no-cache") === true;

    const method = c.req.method.toUpperCase();
    const body =
      method !== "GET" && method !== "HEAD" ? await c.req.text() : undefined;

    try {
      const result = await proxy.forward({
        tenantId,
        method,
        pathWithQuery,
        headers: rawHeaders,
        body,
        bypassCache,
      });

      if (result.status === 204) {
        return c.body(null, 204, result.headers);
      }

      const status = (result.status >= 200 && result.status <= 599
        ? result.status
        : 502) as ContentfulStatusCode;

      return c.body(result.body, status, result.headers);
    } catch (err) {
      if (err instanceof QuotaExceededError) {
        return c.json(
          { error: "quota_exceeded", message: err.message },
          429,
          { "Retry-After": String(err.retryAfterSeconds) }
        );
      }
      if (err instanceof CircuitBreakerOpenError) {
        return c.json(
          { error: "circuit_breaker_open", message: err.message },
          503,
          { "Retry-After": String(err.retryAfterSeconds) }
        );
      }
      return c.json(
        { error: "proxy_error", message: errorMessage(err) },
        502
      );
    }
  };

  app.all("/v3/*", handleProxy);
  app.all("/Api/v3/*", handleProxy);

  return {
    app,
    config,
    store,
    metrics,
    rateLimiter,
    oauth,
    cache,
    proxy,
    webhookHub,
    syncEngine,
    assist,
    mcp,
    sandbox,
    async init() {
      await store.init();
    },
    async close() {
      syncEngine.stopSchedule();
      await store.close();
    },
  };
}

function resolveTenantId(c: Context): string {
  const raw = c.req.header("x-tenant-id") ?? c.req.query("tenant") ?? "default";
  const sanitized = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "");
  return sanitized.length > 0 ? sanitized.slice(0, 64) : "default";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
