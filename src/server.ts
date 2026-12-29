import crypto from "node:crypto";
import { accessLogRoute, logErrorKind } from "./core/log-route.js";
import { redactLogValue } from "./core/log-redaction.js";
import { requestLogContext, shouldLog } from "./core/request-log-context.js";
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { SidecarConfig } from "./config.js";
import { LEGAL_NOTICE_TEXT } from "./legal.js";
import { APP_VERSION } from "./version.js";
import { MetricsRegistry } from "./core/metrics.js";
import {
  OAuthManager,
  OAuthTokenError,
  type UpstreamTransport,
} from "./core/oauth-manager.js";
import {
  BlingDateRangeError,
  BlingGatewayProxy,
  ContaAzulDateRangeError,
  isBinaryContentType,
  LiveUpstreamTransport,
  OlistDateRangeError,
  UpstreamTimeoutError,
} from "./core/proxy.js";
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
import {
  BacenPixApiError,
  BacenPixService,
  BacenPixWebhookAuthError,
  type BacenPixFetcher,
  type CreateCobInput,
  type CreateCobRInput,
  type CreateCobVInput,
  type CreateRecInput,
  type CreateSolicRecInput,
  type UpdateRecInput,
  type UpsertLoteCobVInput,
} from "./modules/bacen-pix-service.js";
import { buildCodexIntegrationBundle } from "./modules/codex-config.js";
import { ContaAzulSandboxServer } from "./modules/conta-azul-sandbox-server.js";
import { ContaAzulService } from "./modules/conta-azul-service.js";
import { renderDashboardHtml } from "./modules/dashboard-ui.js";
import {
  EvolutionApiService,
  EvolutionWebhookAuthError,
  type EvolutionFetcher,
  type EvolutionSendMediaInput,
  type EvolutionSendTextInput,
} from "./modules/evolution-service.js";
import { runHomologationFlow } from "./modules/homologation-runner.js";
import { SidecarMcpServer } from "./modules/mcp-server.js";
import {
  MercadoLivreService,
  MercadoLivreWebhookError,
  type MlFetcher,
} from "./modules/mercadolivre-service.js";
import {
  MercadoPagoService,
  MercadoPagoSignatureError,
  type CreateCheckoutPreferenceInput,
  type CreatePixInput,
  type MpFetcher,
} from "./modules/mercadopago-service.js";
import { OlistSandboxServer } from "./modules/olist-sandbox-server.js";
import { OlistService } from "./modules/olist-service.js";
import {
  AgentesChatConfigError,
  AgentesChatService,
  type AgentesChatFetcher,
} from "./modules/agentes-chat-service.js";
import {
  OpenBotConfigError,
  OpenBotService,
  type OpenBotAuthMode,
  type OpenBotFetcher,
} from "./modules/openbot-service.js";
import {
  RtcBridgeService,
  RtcServiceUnavailableError,
  type RtcFetcher,
  type RtcSimulateInput,
  type RtcUnifiedBaseInput,
} from "./modules/rtc-bridge.js";
import { BlingSandboxServer } from "./modules/sandbox-server.js";
import {
  BlingSyncEngine,
  type SyncMode,
  type SyncResource,
} from "./modules/sync-engine.js";
import { timingSafeStringEqual } from "./storage/crypto.js";
import { listPixPspPresets } from "./providers/pix-psps.js";
import { PostgresStore } from "./storage/postgres-store.js";
import { SqliteStore } from "./storage/sqlite-store.js";
import type { StorageAdapter } from "./storage/types.js";

export interface AccessLogEntry {
  ts: string;
  level: "info" | "warn" | "error";
  msg: "http_request";
  requestId: string;
  traceId: string;
  spanId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  tenantId?: string;
}

export type SidecarAppEnv = {
  Variables: {
    requestId: string;
    traceId: string;
    spanId: string;
    scopedTenantId?: string;
    isAdmin: boolean;
  };
};

export interface SidecarRuntime {
  app: Hono<SidecarAppEnv>;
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
  rtc: RtcBridgeService;
  mercadoPago: MercadoPagoService;
  mercadoLivre: MercadoLivreService;
  evolution: EvolutionApiService;
  contaAzul: ContaAzulService;
  olist: OlistService;
  openbot: OpenBotService;
  agentesChat: AgentesChatService;
  bacenPix: BacenPixService;
  mcp: SidecarMcpServer;
  sandbox: BlingSandboxServer | null;
  olistSandbox: OlistSandboxServer | null;
  contaAzulSandbox: ContaAzulSandboxServer | null;
  beginDrain(): void;
  isDraining(): boolean;
  init(): Promise<void>;
  close(): Promise<void>;
}

export interface CreateSidecarOptions {
  store?: StorageAdapter;
  transport?: UpstreamTransport;
  fanoutFetcher?: FanoutFetcher;
  rtcFetcher?: RtcFetcher;
  mercadoPagoFetcher?: MpFetcher;
  mercadoLivreFetcher?: MlFetcher;
  evolutionFetcher?: EvolutionFetcher;
  openbotFetcher?: OpenBotFetcher;
  agentesChatFetcher?: AgentesChatFetcher;
  bacenPixFetcher?: BacenPixFetcher;
  onAccessLog?: (entry: AccessLogEntry) => void;
}

const PUBLIC_SIDECAR_PATHS = new Set([
  "/_sidecar/health",
  "/_sidecar/ready",
  "/_sidecar/ui",
  "/_sidecar/oauth/callback",
  "/_sidecar/mercadolivre/oauth/callback",
  "/_sidecar/webhooks/bling",
  "/_sidecar/webhooks/olist",
  "/_sidecar/webhooks/conta-azul",
  "/_sidecar/webhooks/mercadopago",
  "/_sidecar/webhooks/mercadolivre",
  "/_sidecar/webhooks/evolution",
  "/_sidecar/webhooks/pix",
  "/_sidecar/webhooks/pix/pix",
  "/_sidecar/webhooks/pix/rec",
  "/_sidecar/webhooks/pix/cobr",
]);

const SAFE_REQUEST_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const DASHBOARD_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

function resolveRequestId(rawHeader: string | undefined): string {
  if (rawHeader && SAFE_REQUEST_ID_RE.test(rawHeader.trim())) {
    return rawHeader.trim();
  }
  return crypto.randomUUID();
}

function applySecurityHeaders(c: Context, requestId: string, path: string): void {
  c.res.headers.set("X-Request-Id", requestId);
  c.res.headers.set("X-Content-Type-Options", "nosniff");
  c.res.headers.set("X-Frame-Options", "DENY");
  c.res.headers.set("Referrer-Policy", "no-referrer");
  c.res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (path === "/_sidecar/ui") {
    c.res.headers.set("Content-Security-Policy", DASHBOARD_CSP);
  } else if (!c.res.headers.has("cache-control")) {
    c.res.headers.set("Cache-Control", "no-store");
  }
}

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
      sslRejectUnauthorized: config.databaseSslRejectUnauthorized,
      maxPoolSize: config.databasePoolMax,
      statementTimeoutMs: config.databaseStatementTimeoutMs,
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
      perMinuteLimit: config.rateLimitPerMinute > 0 ? config.rateLimitPerMinute : undefined,
    },
    store,
    metrics
  );

  let sandbox: BlingSandboxServer | null = null;
  let olistSandbox: OlistSandboxServer | null = null;
  let contaAzulSandbox: ContaAzulSandboxServer | null = null;
  let transport: UpstreamTransport;

  if (options.transport) {
    transport = options.transport;
  } else if (config.gatewayMode === "sandbox") {
    if (config.erpProvider === "olist-v3") {
      olistSandbox = new OlistSandboxServer({
        clientId: config.blingClientId,
        clientSecret: config.blingClientSecret,
        rateLimitPerMinute: Math.max(60, Math.round(config.sandboxRateLimitRps * 60)),
        tenantCredentials: config.tenantOAuthCredentials,
      });
      transport = olistSandbox;
    } else if (config.erpProvider === "conta-azul-v2") {
      contaAzulSandbox = new ContaAzulSandboxServer({
        clientId: config.blingClientId,
        clientSecret: config.blingClientSecret,
        webhookSecret: config.contaAzulWebhookSecret,
        webhookPreviousSecret: config.contaAzulWebhookPreviousSecret,
        rateLimitRps: config.sandboxRateLimitRps,
      });
      transport = contaAzulSandbox;
    } else {
      sandbox = new BlingSandboxServer({
        clientId: config.blingClientId,
        clientSecret: config.blingClientSecret,
        rateLimitRps: config.sandboxRateLimitRps,
      });
      transport = sandbox;
    }
  } else {
    transport = new LiveUpstreamTransport(
      config.blingUpstreamBaseUrl,
      config.upstreamTimeoutMs
    );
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
  const syncEngine = new BlingSyncEngine(
    proxy,
    store,
    metrics,
    config.erpProvider
  );
  const assist = new AssistService(store);
  const rtc = new RtcBridgeService(config, store, options.rtcFetcher);
  const mercadoPago = new MercadoPagoService(
    config,
    store,
    metrics,
    options.mercadoPagoFetcher
  );
  const mercadoLivre = new MercadoLivreService(
    config,
    store,
    metrics,
    options.mercadoLivreFetcher
  );
  const evolution = new EvolutionApiService(
    config,
    store,
    metrics,
    assist,
    mercadoPago,
    options.evolutionFetcher
  );
  const contaAzul = new ContaAzulService(config, proxy, oauth);
  const olist = new OlistService(config, proxy);
  const openbot = new OpenBotService(config, store, options.openbotFetcher);
  const agentesChat = new AgentesChatService(config, store, options.agentesChatFetcher);
  const bacenPix = new BacenPixService(config, store, rtc, options.bacenPixFetcher);
  const mcp = new SidecarMcpServer({
    config,
    store,
    metrics,
    rateLimiter,
    cache,
    proxy,
    syncEngine,
    assist,
    rtc,
    mercadoPago,
    mercadoLivre,
    evolution,
    contaAzul,
    olist,
    openbot,
    agentesChat,
    bacenPix,
  });

  // Forward settled Bacen Pix payments to OpenBot & agentes.chat routines when auto-forward is live
  bacenPix.onPaymentReceived((tenantId, evt) => {
    const pixPayload = {
      eventId: evt.endToEndId,
      event: "pix.received",
      date: evt.horario,
      version: "2.11.0",
      companyId: config.pixPsp,
      data: evt,
    };
    openbot.scheduleErpWebhookForward(tenantId, pixPayload);
    agentesChat.scheduleErpWebhookForward(tenantId, pixPayload);
  });

  // Forward MED (Mecanismo Especial de Devolução) alerts to OpenBot (`erp.pix.med_alert`),
  // agentes.chat, and Evolution API (`EVOLUTION_ALERT_NUMBER`)
  bacenPix.onMedAlert(async (tenantId, evt) => {
    const medPayload = {
      eventId: `med-${evt.endToEndId}-${evt.rtrId || "root"}`,
      event: "pix.med_alert",
      date: evt.horario,
      version: "2.11.0",
      companyId: evt.psp,
      data: { ...evt },
    };
    openbot.scheduleErpWebhookForward(tenantId, medPayload);
    agentesChat.scheduleErpWebhookForward(tenantId, medPayload);

    if (config.evolutionAlertNumber) {
      try {
        await evolution.sendOpsAlert({
          tenantId,
          title: `Alerta MED Pix (${evt.natureza})`,
          body: [
            `E2EID: ${evt.endToEndId}`,
            ...(evt.rtrId ? [`RtrId: ${evt.rtrId}`] : []),
            ...(evt.orderNumber ? [`Pedido: #${evt.orderNumber}`] : []),
            `Valor: R$ ${evt.valor.toFixed(2)}`,
            `Status: ${evt.status}`,
            ...(evt.motivo ? [`Motivo: ${evt.motivo}`] : []),
          ].join("\n"),
        });
      } catch {
        // Never fail Pix webhook ingestion due to outbound WhatsApp transport errors
      }
    }
  });

  // Wire real-time webhooks directly into the SQL/BI mirror and optional OpenBot / agentes.chat bridges!
  webhookHub.onVerifiedWebhook(async (tenantId, payload) => {
    await syncEngine.applyWebhookEvent(tenantId, payload);
    openbot.scheduleErpWebhookForward(tenantId, payload);
    agentesChat.scheduleErpWebhookForward(tenantId, payload);
  });

  if (config.syncIntervalMinutes > 0) {
    syncEngine.startSchedule(config.syncIntervalMinutes);
  }
  if (config.oauthKeepAliveEnabled) {
    oauth.startKeepAlive(config.oauthKeepAliveIntervalMinutes);
  }

  const app = new Hono<SidecarAppEnv>();
  const startedAtMs = Date.now();
  let draining = false;

  const emitAccessLog = (entry: AccessLogEntry): void => {
    entry = redactLogValue(entry) as AccessLogEntry;
    if (options.onAccessLog) {
      options.onAccessLog(entry);
      return;
    }
    if (config.logFormat === "silent" || !shouldLog(entry.level, config.logLevel)) return;
    if (config.logFormat === "pretty") {
      const tenantTag = entry.tenantId ? ` tenant=${entry.tenantId}` : "";
      console.log(
        `[${entry.ts}] ${entry.method} ${entry.path} ${entry.status} ${entry.durationMs}ms req=${entry.requestId} trace=${entry.traceId} span=${entry.spanId}${tenantTag}`
      );
      return;
    }
    console.log(JSON.stringify(entry));
  };

  // Enterprise middleware: correlation X-Request-Id, payload-size guard (413),
  // security headers, HTTP latency/status telemetry, and structured access logging
  app.use("*", async (c, next) => {
    const startMs = Date.now();
    const requestId = resolveRequestId(c.req.header("x-request-id"));
    const logContext = requestLogContext(c.req.header("traceparent"));
    const method = c.req.method.toUpperCase();
    const path = c.req.path;
    c.set("requestId", requestId);
    c.set("traceId", logContext.traceId);
    c.set("spanId", logContext.spanId);

    if (method === "POST" || method === "PUT" || method === "PATCH") {
      const contentLengthHeader = c.req.header("content-length");
      if (contentLengthHeader) {
        const parsedLength = Number(contentLengthHeader);
        if (Number.isFinite(parsedLength) && parsedLength > config.maxRequestBodyBytes) {
          const res = c.json(
            {
              error: "payload_too_large",
              message: `Request body exceeds maximum allowed size of ${config.maxRequestBodyBytes} bytes.`,
              maxBytes: config.maxRequestBodyBytes,
              requestId,
            },
            413
          );
          c.res = res;
          applySecurityHeaders(c, requestId, path);
          const durationMs = Math.max(0, Date.now() - startMs);
          metrics.recordHttpRequest(413, durationMs);
          emitAccessLog({
            ts: new Date().toISOString(),
            level: "warn",
            msg: "http_request",
            requestId,
            ...logContext,
            method,
            path: accessLogRoute(c),
            status: 413,
            durationMs,
            tenantId: c.req.header("x-tenant-id") ? resolveTenantId(c) : undefined,
          });
          return res;
        }
      }
    }

    metrics.incInFlight();
    try {
      await next();
    } finally {
      metrics.decInFlight();
    }

    applySecurityHeaders(c, requestId, path);
    const status = c.res.status;
    const durationMs = Math.max(0, Date.now() - startMs);
    metrics.recordHttpRequest(status, durationMs);

    const level: AccessLogEntry["level"] =
      status >= 500 ? "error" : status >= 400 ? "warn" : "info";
    const resolvedTenant =
      c.get("scopedTenantId") ??
      (c.req.header("x-tenant-id") ? resolveTenantId(c) : undefined);

    emitAccessLog({
      ts: new Date().toISOString(),
      level,
      msg: "http_request",
      requestId,
      ...logContext,
      method,
      path: accessLogRoute(c),
      status,
      durationMs,
      ...(resolvedTenant ? { tenantId: resolvedTenant } : {}),
    });
  });

  app.onError((err, c) => {
    const requestId = c.get("requestId") || resolveRequestId(c.req.header("x-request-id"));
    if (config.logFormat !== "silent" && shouldLog("error", config.logLevel)) {
      console.error(
        JSON.stringify(redactLogValue({
          ts: new Date().toISOString(),
          level: "error",
          msg: "unhandled_http_error",
          requestId,
          traceId: c.get("traceId"),
          spanId: c.get("spanId"),
          method: c.req.method,
          path: accessLogRoute(c),
          error: logErrorKind(err),
        }))
      );
    }
    const res = c.json(
      {
        error: "internal_error",
        message: "Internal server error",
        requestId,
      },
      500
    );
    res.headers.set("X-Request-Id", requestId);
    res.headers.set("X-Content-Type-Options", "nosniff");
    res.headers.set("X-Frame-Options", "DENY");
    res.headers.set("Referrer-Policy", "no-referrer");
    res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
    res.headers.set("Cache-Control", "no-store");
    return res;
  });

  app.notFound((c) => {
    const requestId = c.get("requestId") || resolveRequestId(c.req.header("x-request-id"));
    return c.json(
      {
        error: "not_found",
        message: `Route not found: ${c.req.method} ${c.req.path}`,
        path: c.req.path,
        requestId,
      },
      404
    );
  });

  const allowedTenantSet =
    config.allowedTenants.length > 0 ? new Set(config.allowedTenants) : null;
  const tenantKeyEntries = Object.entries(config.tenantApiKeys);
  const hasAnyAuthKey = Boolean(config.adminKey) || tenantKeyEntries.length > 0;
  const ADMIN_ONLY_PATHS = new Set([
    "/_sidecar/metrics",
    "/_sidecar/oauth/status",
    "/_sidecar/webhooks/events",
    "/_sidecar/webhooks/dlq",
  ]);

  // Fail-closed access control & tenant authorization middleware for control-plane & ERP proxy routes
  app.use("*", async (c, next) => {
    const path = c.req.path;
    const isProtectedControlPlane =
      path.startsWith("/_sidecar/") &&
      !PUBLIC_SIDECAR_PATHS.has(path) &&
      !path.startsWith("/_sidecar/webhooks/evolution/");
    const isProtectedProxy =
      path.startsWith("/v3/") ||
      path.startsWith("/v1/") ||
      path.startsWith("/Api/v3/") ||
      path.startsWith("/public-api/v3/");

    if (!isProtectedControlPlane && !isProtectedProxy) {
      await next();
      return;
    }

    // 0. Strict fail-closed protection for LGPD / Privacy endpoints (ALWAYS requires SIDECAR_ADMIN_KEY)
    const isPrivacyRoute =
      path === "/_sidecar/privacy" || path.startsWith("/_sidecar/privacy/");
    if (isPrivacyRoute && !config.adminKey) {
      return c.json(
        {
          error: "admin_key_required",
          message:
            "LGPD / Privacy endpoints are strictly protected behind SIDECAR_ADMIN_KEY and cannot be accessed when SIDECAR_ADMIN_KEY is not configured.",
        },
        403
      );
    }

    // 1. Fail-closed in live mode unless SIDECAR_ADMIN_KEY or SIDECAR_TENANT_KEYS is configured
    if (
      config.gatewayMode === "live" &&
      !hasAnyAuthKey &&
      !config.allowUnauthenticatedLive
    ) {
      return c.json(
        {
          error: "admin_key_required",
          message:
            "Access denied: GATEWAY_MODE=live requires SIDECAR_ADMIN_KEY or SIDECAR_TENANT_KEYS (or explicit SIDECAR_ALLOW_UNAUTHENTICATED_LIVE=true).",
        },
        403
      );
    }

    const tenantId = resolveTenantId(c);

    // 2. Enforce tenant allowlist when SIDECAR_ALLOWED_TENANTS is configured
    if (allowedTenantSet && !allowedTenantSet.has(tenantId)) {
      return c.json(
        {
          error: "tenant_not_allowed",
          message: `Tenant "${tenantId}" is not in SIDECAR_ALLOWED_TENANTS.`,
        },
        403
      );
    }

    // 3. Enforce constant-time API key & per-tenant authorization when keys are configured
    if (hasAnyAuthKey) {
      const headerKey = c.req.header("x-sidecar-key");
      const authHeader = c.req.header("authorization") ?? "";
      const bearerKey = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const provided = headerKey || bearerKey;

      if (!provided) {
        return c.json(
          {
            error: "unauthorized",
            message: "Missing SIDECAR_ADMIN_KEY or tenant API key (use X-Sidecar-Key or Authorization Bearer header).",
          },
          401
        );
      }

      const isAdmin = Boolean(
        config.adminKey && timingSafeStringEqual(provided, config.adminKey)
      );

      if (!isAdmin) {
        let matchedTenant: string | null = null;
        for (const [configuredTenant, configuredKey] of tenantKeyEntries) {
          if (timingSafeStringEqual(provided, configuredKey)) {
            matchedTenant = configuredTenant;
          }
        }

        if (!matchedTenant) {
          return c.json(
            {
              error: "unauthorized",
              message: "Invalid SIDECAR_ADMIN_KEY or tenant API key.",
            },
            401
          );
        }

        if (
          ADMIN_ONLY_PATHS.has(path) ||
          path.startsWith("/_sidecar/webhooks/dlq/") ||
          path === "/_sidecar/mcp/approvals" ||
          path.startsWith("/_sidecar/mcp/approvals/") ||
          isPrivacyRoute
        ) {
          return c.json(
            {
              error: "forbidden",
              message: "This operational endpoint requires SIDECAR_ADMIN_KEY.",
            },
            403
          );
        }

        if (matchedTenant !== tenantId) {
          return c.json(
            {
              error: "tenant_unauthorized",
              message: `API key is scoped to tenant "${matchedTenant}" and cannot access tenant "${tenantId}".`,
            },
            403
          );
        }

        c.set("isAdmin", false);
        c.set("scopedTenantId", matchedTenant);
      } else {
        c.set("isAdmin", true);
      }
    } else {
      c.set("isAdmin", true);
    }

    await next();
  });

  // --- Root Info & Trademark Notice ---
  app.get("/", (c) =>
    c.json({
      service: "erp-sidecar",
      version: APP_VERSION,
      provider: config.erpProvider,
      mode: config.gatewayMode,
      storageDriver: store.driver,
      notice: LEGAL_NOTICE_TEXT,
      endpoints: {
        dashboardUi: "/_sidecar/ui",
        proxy: "/v3/* (Bling/Olist), /v1/* (Conta Azul), /Api/v3/* and /public-api/v3/*",
        mcpHttp: "/_sidecar/mcp",
        mcpApprovals: "/_sidecar/mcp/approvals",
        mcpApprovalAudit: "/_sidecar/mcp/approvals/audit",
        privacyAnonymize: "/_sidecar/privacy/anonymize",
        privacyPrune: "/_sidecar/privacy/prune",
        privacyAudit: "/_sidecar/privacy/audit",
        health: "/_sidecar/health",
        ready: "/_sidecar/ready",
        metrics: "/_sidecar/metrics",
        oauthAuthorize: "/_sidecar/oauth/authorize",
        oauthRevoke: "/_sidecar/oauth/revoke",
        webhooksBling: "/_sidecar/webhooks/bling",
        webhooksOlist: "/_sidecar/webhooks/olist",
        webhooksContaAzul: "/_sidecar/webhooks/conta-azul",
        webhooksMercadoPago: "/_sidecar/webhooks/mercadopago",
        webhooksMercadoLivre: "/_sidecar/webhooks/mercadolivre",
        webhooksEvolution: "/_sidecar/webhooks/evolution",
        contaAzulFinancialSummary: "/_sidecar/conta-azul/financial-summary",
        contaAzulNfse: "/_sidecar/conta-azul/nfse",
        contaAzulFinancialEntry: "/_sidecar/conta-azul/financial-entry",
        contaAzulCobrancas: "/_sidecar/conta-azul/cobrancas",
        contaAzulBaixas: "/_sidecar/conta-azul/baixas",
        contaAzulNfeDocument: "/_sidecar/conta-azul/nfe/:chaveAcesso",
        olistCaixaSaldos: "/_sidecar/olist/caixa/saldos",
        olistNotaComprovante: "/_sidecar/olist/notas/:idNota/comprovante",
        olistNotaXml: "/_sidecar/olist/notas/:idNota/xml",
        sync: "/_sidecar/sync/run",
        bi: "/_sidecar/bi/summary",
        biCashflow: "/_sidecar/bi/cashflow",
        assist: "/_sidecar/assist/order-status",
        rtcStatus: "/_sidecar/rtc/status",
        rtcAuditCatalog: "/_sidecar/rtc/audit-catalog",
        rtcSimulate: "/_sidecar/rtc/simulate",
        mercadoPagoReconciliation: "/_sidecar/mercadopago/reconciliation",
        mercadoPagoPix: "/_sidecar/mercadopago/pix",
        mercadoLivreOauth: "/_sidecar/mercadolivre/oauth/authorize",
        mercadoLivreStockDrift: "/_sidecar/mercadolivre/stock-drift",
        mercadoLivreQuestions: "/_sidecar/mercadolivre/questions",
        evolutionStatus: "/_sidecar/evolution/status",
        evolutionNotifyOrder: "/_sidecar/evolution/notify-order",
        evolutionSendPix: "/_sidecar/evolution/send-pix",
        openbotStatus: "/_sidecar/openbot/status",
        openbotConfig: "/_sidecar/openbot/config",
        openbotSend: "/_sidecar/openbot/send",
        openbotDigest: "/_sidecar/openbot/dispatch-digest",
        openbotEvents: "/_sidecar/openbot/events",
        agentesChatStatus: "/_sidecar/agentes-chat/status",
        agentesChatConfig: "/_sidecar/agentes-chat/config",
        agentesChatEvents: "/_sidecar/agentes-chat/events",
        agentesChatDigest: "/_sidecar/agentes-chat/digest",
        agentesChatDeliveries: "/_sidecar/agentes-chat/deliveries",
        codexConfig: "/_sidecar/codex/config",
        webhooksPix: "/_sidecar/webhooks/pix",
        webhooksPixRec: "/_sidecar/webhooks/pix/rec",
        webhooksPixCobR: "/_sidecar/webhooks/pix/cobr",
        pixStatus: "/_sidecar/pix/status",
        pixPsps: "/_sidecar/pix/psps",
        pixCob: "/_sidecar/pix/cob",
        pixCobV: "/_sidecar/pix/cobv",
        pixLoteCobV: "/_sidecar/pix/lotecobv",
        pixRec: "/_sidecar/pix/rec",
        pixSolicRec: "/_sidecar/pix/solicrec",
        pixCobR: "/_sidecar/pix/cobr",
        pixLocRec: "/_sidecar/pix/locrec",
        pixCharges: "/_sidecar/pix/charges",
        pixReceived: "/_sidecar/pix/received",
        pixMed: "/_sidecar/pix/med",
      },
    })
  );

  // --- Lightweight Web Dashboard UI ---
  app.get("/_sidecar/ui", (c) => {
    const html = renderDashboardHtml({
      provider: config.erpProvider,
      mode: config.gatewayMode,
      storageDriver: store.driver,
      requiresAdminKey: Boolean(
        hasAnyAuthKey || (config.gatewayMode === "live" && !config.allowUnauthenticatedLive)
      ),
    });
    return c.html(html, 200);
  });

  // --- Native Built-in MCP Server (Streamable HTTP JSON-RPC 2.0) ---
  app.get("/_sidecar/mcp", (c) => {
    const tools = mcp.listTools({
      scopedTenantId: c.get("scopedTenantId"),
      isAdmin: c.get("isAdmin"),
    });
    return c.json({
      name: "erp-sidecar",
      version: APP_VERSION,
      transport: ["streamable-http", "stdio"],
      stdioCommand: "erp-sidecar mcp",
      toolsCount: tools.length,
      resourcesCount: mcp.listResources().length,
      promptsCount: mcp.listPrompts().length,
      writeApprovalGate: mcp.getWriteApprovalConfig(),
      prompts: mcp.listPrompts().map((p) => ({
        name: p.name,
        version: p.version,
        description: p.description,
      })),
      tools: tools.map((t) => ({ name: t.name, description: t.description })),
    });
  });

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

    const scopedTenantId = c.get("scopedTenantId");
    const isAdmin = c.get("isAdmin");
    const mcpCtx = {
      scopedTenantId,
      isAdmin,
      callerIdentity:
        !isAdmin && scopedTenantId
          ? `tenant:${scopedTenantId}`
          : config.adminKey
            ? "admin"
            : "sandbox",
    };

    if (Array.isArray(payload)) {
      const results = [];
      for (const item of payload) {
        const resp = await mcp.handleJsonRpc(item, mcpCtx);
        if (resp !== null) results.push(resp);
      }
      if (results.length === 0) {
        return c.body(null, 202);
      }
      return c.json(results, 200);
    }

    const response = await mcp.handleJsonRpc(payload, mcpCtx);
    if (response === null) {
      return c.body(null, 202);
    }
    return c.json(response, 200);
  });

  // --- MCP Human-in-the-Loop Write Approvals (Admin-only) ---
  app.get("/_sidecar/mcp/approvals", async (c) => {
    const rawTenant = c.req.query("tenant");
    const rawStatus = c.req.query("status");
    const limit = clampInt(c.req.query("limit"), 50, 1, 200);
    const validStatuses = new Set(["pending", "approved", "rejected", "executed", "expired"]);
    const status =
      rawStatus && validStatuses.has(rawStatus)
        ? (rawStatus as "pending" | "approved" | "rejected" | "executed" | "expired")
        : undefined;
    const approvals = await mcp.listPendingApprovals({
      tenantId: rawTenant ? sanitizeTenant(rawTenant) : undefined,
      status,
      limit,
    });
    return c.json({
      writeApprovalGate: mcp.getWriteApprovalConfig(),
      count: approvals.length,
      approvals: approvals.map((a) => ({
        id: a.id,
        tenantId: a.tenantId,
        toolName: a.toolName,
        argsDigest: a.argsDigest,
        argsPreview: safeJsonParse(a.argsPreviewJson, {}),
        callerIdentity: a.callerIdentity,
        amountBrl: a.amountBrl,
        status: a.status,
        decisionBy: a.decisionBy,
        decisionNote: a.decisionNote,
        expiresAt: new Date(a.expiresAt).toISOString(),
        createdAt: new Date(a.createdAt).toISOString(),
        decidedAt: a.decidedAt !== null ? new Date(a.decidedAt).toISOString() : null,
        executedAt: a.executedAt !== null ? new Date(a.executedAt).toISOString() : null,
      })),
    });
  });

  app.get("/_sidecar/mcp/approvals/audit", async (c) => {
    const rawTenant = c.req.query("tenant");
    const approvalId = c.req.query("approvalId");
    const toolName = c.req.query("tool");
    const limit = clampInt(c.req.query("limit"), 100, 1, 500);
    const entries = await mcp.listApprovalAudit({
      tenantId: rawTenant ? sanitizeTenant(rawTenant) : undefined,
      approvalId: approvalId?.trim() || undefined,
      toolName: toolName?.trim() || undefined,
      limit,
    });
    return c.json({
      count: entries.length,
      entries: entries.map((e) => ({
        ...e,
        createdAt: new Date(e.createdAt).toISOString(),
      })),
    });
  });

  app.post("/_sidecar/mcp/approvals/:id/approve", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const decision = await mcp.approvePendingTool(id, {
      actor: typeof body.actor === "string" ? body.actor : "admin",
      note: typeof body.note === "string" ? body.note : "",
      expectedDigest:
        typeof body.expectedDigest === "string" ? body.expectedDigest : undefined,
      execute: body.execute !== false,
    });
    return c.json(
      {
        status: decision.status,
        error: decision.error,
        approval: decision.approval
          ? {
              id: decision.approval.id,
              tenantId: decision.approval.tenantId,
              toolName: decision.approval.toolName,
              argsDigest: decision.approval.argsDigest,
              status: decision.approval.status,
              decisionBy: decision.approval.decisionBy,
              decisionNote: decision.approval.decisionNote,
              expiresAt: new Date(decision.approval.expiresAt).toISOString(),
              decidedAt:
                decision.approval.decidedAt !== null
                  ? new Date(decision.approval.decidedAt).toISOString()
                  : null,
              executedAt:
                decision.approval.executedAt !== null
                  ? new Date(decision.approval.executedAt).toISOString()
                  : null,
            }
          : undefined,
        result: decision.result,
      },
      decision.httpStatus
    );
  });

  app.post("/_sidecar/mcp/approvals/:id/reject", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const decision = await mcp.rejectPendingTool(id, {
      actor: typeof body.actor === "string" ? body.actor : "admin",
      note: typeof body.note === "string" ? body.note : "",
    });
    return c.json(
      {
        status: decision.status,
        error: decision.error,
        approval: decision.approval
          ? {
              id: decision.approval.id,
              tenantId: decision.approval.tenantId,
              toolName: decision.approval.toolName,
              argsDigest: decision.approval.argsDigest,
              status: decision.approval.status,
              decisionBy: decision.approval.decisionBy,
              decisionNote: decision.approval.decisionNote,
              decidedAt:
                decision.approval.decidedAt !== null
                  ? new Date(decision.approval.decidedAt).toISOString()
                  : null,
            }
          : undefined,
      },
      decision.httpStatus
    );
  });

  // --- Health, Readiness & Observability ---
  app.get("/_sidecar/health", (c) =>
    c.json({
      status: "ok",
      version: APP_VERSION,
      mode: config.gatewayMode,
      storageDriver: store.driver,
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      timestamp: new Date().toISOString(),
    })
  );

  app.get("/_sidecar/ready", async (c) => {
    const timestamp = new Date().toISOString();
    if (draining) {
      return c.json(
        {
          status: "draining",
          ready: false,
          version: APP_VERSION,
          mode: config.gatewayMode,
          storageDriver: store.driver,
          timestamp,
        },
        503
      );
    }

    let storage: {
      ok: boolean;
      driver: string;
      latencyMs: number;
      error?: string;
    };
    const healthStartMs = Date.now();
    try {
      storage = store.checkHealth
        ? await store.checkHealth()
        : { ok: true, driver: store.driver, latencyMs: 0 };
    } catch (err) {
      storage = {
        ok: false,
        driver: store.driver,
        latencyMs: Math.max(0, Date.now() - healthStartMs),
        error: errorMessage(err),
      };
    }

    if (!storage.ok) {
      return c.json(
        {
          status: "not_ready",
          ready: false,
          version: APP_VERSION,
          mode: config.gatewayMode,
          storageDriver: store.driver,
          storage,
          timestamp,
        },
        503
      );
    }

    return c.json(
      {
        status: "ready",
        ready: true,
        version: APP_VERSION,
        mode: config.gatewayMode,
        storageDriver: store.driver,
        storage,
        timestamp,
      },
      200
    );
  });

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
    const wantsJson =
      c.req.query("format") === "json" ||
      (c.req.header("accept") ?? "").includes("application/json");
    const oauthError = c.req.query("error");
    const oauthErrorDesc = c.req.query("error_description");
    const code = c.req.query("code");
    const state = c.req.query("state");

    if (oauthError) {
      const msg = oauthErrorDesc || `Autorizacao recusada pelo usuario (${oauthError}).`;
      if (wantsJson) {
        return c.json({ error: oauthError, message: msg }, 400);
      }
      return c.html(renderOAuthCallbackHtml({ ok: false, message: msg }), 400);
    }

    if (!code || !state) {
      const msg = "Parametros obrigatorios ausentes: code e state.";
      if (wantsJson) {
        return c.json({ error: "missing_oauth_params", message: msg }, 400);
      }
      return c.html(renderOAuthCallbackHtml({ ok: false, message: msg }), 400);
    }

    try {
      const token = await oauth.handleAuthorizationCallback(code, state);
      const companyId = await syncEngine.discoverCompanyBinding(token.tenantId);

      if (wantsJson) {
        return c.json({
          status: "authorized",
          tenantId: token.tenantId,
          companyId,
          expiresAt: new Date(token.expiresAt).toISOString(),
          refreshExpiresAt: new Date(token.refreshExpiresAt).toISOString(),
        });
      }

      return c.html(
        renderOAuthCallbackHtml({
          ok: true,
          tenantId: token.tenantId,
          companyId,
          expiresAtIso: new Date(token.expiresAt).toISOString(),
        }),
        200
      );
    } catch (err) {
      const msg = errorMessage(err);
      if (wantsJson) {
        return c.json({ error: "oauth_callback_failed", message: msg }, 400);
      }
      return c.html(renderOAuthCallbackHtml({ ok: false, message: msg }), 400);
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
      if (err instanceof OAuthTokenError) {
        return c.json(
          {
            error: err.errorCode ?? "oauth_refresh_failed",
            error_subtype: err.errorSubtype,
            message: err.message,
          },
          400
        );
      }
      return c.json({ error: "oauth_refresh_failed", message: errorMessage(err) }, 400);
    }
  });

  const handleOAuthRevoke = async (c: Context) => {
    const tenantId = resolveTenantId(c);
    try {
      if (config.erpProvider === "bling-v3") {
        const body = (await c.req.json().catch(() => ({}))) as {
          tokenTypeHint?: "access_token" | "refresh_token";
          revokeAction?: "logout" | "uninstall";
          revokeTarget?: "user" | "company";
          clearLocal?: boolean;
        };
        const tokenTypeHint =
          (c.req.query("token_type_hint") as "access_token" | "refresh_token" | undefined) ??
          body.tokenTypeHint;
        const revokeAction =
          (c.req.query("revoke_action") as "logout" | "uninstall" | undefined) ??
          body.revokeAction;
        const revokeTarget =
          (c.req.query("revoke_target") as "user" | "company" | undefined) ??
          body.revokeTarget;
        const clearLocal =
          c.req.query("clear_local") !== undefined
            ? c.req.query("clear_local") !== "false"
            : body.clearLocal;
        const result = await oauth.revokeBlingToken(tenantId, {
          tokenTypeHint,
          revokeAction,
          revokeTarget,
          clearLocal,
        });
        return c.json(result, 200);
      }

      const companyId = c.req.query("companyId") ?? c.req.query("id_empresa");
      const result = await contaAzul.revokeConnection(tenantId, companyId);
      return c.json(result, 200);
    } catch (err) {
      return c.json({ error: "oauth_revoke_failed", message: errorMessage(err) }, 400);
    }
  };

  app.delete("/_sidecar/oauth/revoke", handleOAuthRevoke);
  app.post("/_sidecar/oauth/revoke", handleOAuthRevoke);

  // --- Webhook Hub (Verify HMAC, Dedup, Cache Invalidation, Real-time Sync, Async <5s Fan-out & DLQ) ---
  app.post("/_sidecar/webhooks/bling", async (c) => {
    const explicitTenantHeader = Boolean(
      c.req.header("x-tenant-id") || c.req.query("tenant")
    );
    const tenantId = resolveTenantId(c);
    const rawBody = await c.req.text();
    const signatureHeader = c.req.header("x-bling-signature-256");
    const awaitFanout =
      c.req.query("sync") === "true"
        ? true
        : c.req.query("sync") === "false"
          ? false
          : undefined;

    try {
      const result = await webhookHub.ingest({
        tenantId,
        explicitTenantHeader,
        rawBody,
        signatureHeader,
        awaitFanout,
      });
      return c.json(result, result.asyncFanout ? 202 : 200);
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        return c.json({ error: "invalid_signature", message: err.message }, 401);
      }
      return c.json({ error: "invalid_webhook", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/webhooks/olist", async (c) => {
    if (c.req.query("token") !== undefined) {
      return c.json(
        {
          error: "query_token_disallowed",
          message:
            "Olist webhook tokens must be sent in the X-Olist-Webhook-Token or Authorization Bearer header, never in URL query strings.",
        },
        400
      );
    }
    const explicitTenantHeader = Boolean(
      c.req.header("x-tenant-id") || c.req.query("tenant")
    );
    const tenantId = resolveTenantId(c);
    const rawBody = await c.req.text();
    const authHeader = c.req.header("authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined;
    const token = c.req.header("x-olist-webhook-token") ?? bearer;
    const awaitFanout =
      c.req.query("sync") === "true"
        ? true
        : c.req.query("sync") === "false"
          ? false
          : undefined;

    try {
      const result = await webhookHub.ingestOlist({
        tenantId,
        explicitTenantHeader,
        rawBody,
        tokenHeaderOrQuery: token,
        awaitFanout,
      });
      // Olist docs explicitly require HTTP 200 to stop the 10-retry (+5m backoff) loop
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        return c.json({ error: "invalid_webhook_token", message: err.message }, 401);
      }
      return c.json({ error: "invalid_webhook", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/webhooks/conta-azul", async (c) => {
    const explicitTenantHeader = Boolean(
      c.req.header("x-tenant-id") || c.req.query("tenant")
    );
    const tenantId = resolveTenantId(c);
    // Read raw request bytes untouched so X-CA-Signature-256 HMAC verifies exact wire bytes
    const rawBodyBuffer = Buffer.from(await c.req.arrayBuffer());
    const rawBody = rawBodyBuffer.toString("utf8");
    const signatureHeader = c.req.header("x-ca-signature-256");
    const eventIdHeader = c.req.header("x-ca-event-id");
    const awaitFanout =
      c.req.query("sync") === "true"
        ? true
        : c.req.query("sync") === "false"
          ? false
          : undefined;

    try {
      const result = await webhookHub.ingestContaAzul({
        tenantId,
        explicitTenantHeader,
        rawBody,
        rawBodyBuffer,
        signatureHeader,
        eventIdHeader,
        awaitFanout,
      });
      // Conta Azul requires HTTP 2xx within 5 seconds without 3xx redirects
      return c.json(result, result.asyncFanout ? 202 : 200);
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        return c.json({ error: "invalid_signature", message: err.message }, 401);
      }
      return c.json({ error: "invalid_webhook", message: errorMessage(err) }, 400);
    }
  });

  // --- Conta Azul v2 Operational Helpers (Financial Summary, <=15d Chunked NFS-e, Sync Entry, Cobrancas, Baixas, NFe XML/ZIP) ---
  app.get("/_sidecar/conta-azul/financial-summary", async (c) => {
    const tenantId = resolveTenantId(c);
    const idsClientesRaw = c.req.query("ids_clientes");
    const idsFornecedoresRaw = c.req.query("ids_fornecedores");
    const fetchBalances = c.req.query("fetchBalances") !== "false";
    try {
      const report = await contaAzul.getFinancialSummary(tenantId, {
        fromDate: c.req.query("from") ?? c.req.query("data_vencimento_de"),
        toDate: c.req.query("to") ?? c.req.query("data_vencimento_ate"),
        idsClientes: idsClientesRaw
          ? idsClientesRaw.split(",").map((s) => s.trim()).filter(Boolean)
          : undefined,
        idsFornecedores: idsFornecedoresRaw
          ? idsFornecedoresRaw.split(",").map((s) => s.trim()).filter(Boolean)
          : undefined,
        fetchBalances,
      });
      return c.json(report, 200);
    } catch (err) {
      return c.json({ error: "conta_azul_financial_error", message: errorMessage(err) }, 502);
    }
  });

  app.get("/_sidecar/conta-azul/nfse", async (c) => {
    const tenantId = resolveTenantId(c);
    const from = c.req.query("data_competencia_de") ?? c.req.query("from") ?? "";
    const to = c.req.query("data_competencia_ate") ?? c.req.query("to") ?? "";
    if (!from || !to) {
      return c.json(
        { error: "Provide data_competencia_de and data_competencia_ate (YYYY-MM-DD)." },
        400
      );
    }
    const pageSize = c.req.query("tamanho_pagina")
      ? Number(c.req.query("tamanho_pagina"))
      : undefined;
    try {
      const report = await contaAzul.listNfseAcrossDateRange(tenantId, {
        dataCompetenciaDe: from,
        dataCompetenciaAte: to,
        pageSize,
      });
      return c.json(report, 200);
    } catch (err) {
      return c.json({ error: "conta_azul_nfse_error", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/conta-azul/financial-entry", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      kind?: string;
      payload?: Record<string, unknown>;
    };
    const kind = body.kind === "payable" ? "payable" : "receivable";
    const entryPayload =
      body.payload && typeof body.payload === "object" ? body.payload : (body as Record<string, unknown>);
    try {
      const result = await contaAzul.createFinancialEntry(tenantId, kind, entryPayload);
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: "conta_azul_entry_error", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/conta-azul/cobrancas/:id", async (c) => {
    const tenantId = resolveTenantId(c);
    const chargeId = c.req.param("id");
    try {
      const details = await contaAzul.getChargeById(tenantId, chargeId);
      return c.json(details, 200);
    } catch (err) {
      return c.json({ error: "conta_azul_charge_error", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/conta-azul/cobrancas", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const result = await contaAzul.createCharge(tenantId, body);
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: "conta_azul_charge_create_error", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/conta-azul/cobrancas/:id/pdf", async (c) => {
    const tenantId = resolveTenantId(c);
    const chargeId = c.req.param("id");
    try {
      const doc = await contaAzul.downloadChargePdf(tenantId, chargeId);
      const outHeaders: Record<string, string> = {
        "content-type": doc.contentType,
        "content-disposition": `attachment; filename="cobranca-${chargeId}.pdf"`,
      };
      if (doc.bodyBytes) {
        return new Response(Buffer.from(doc.bodyBytes), { status: 200, headers: outHeaders });
      }
      return c.body(doc.body, 200, outHeaders);
    } catch (err) {
      return c.json({ error: "conta_azul_charge_pdf_error", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/conta-azul/baixas", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const result = await contaAzul.recordInstallmentPayment(tenantId, body);
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: "conta_azul_baixa_error", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/conta-azul/nfe/:chaveAcesso", async (c) => {
    const tenantId = resolveTenantId(c);
    const chaveAcesso = c.req.param("chaveAcesso");
    try {
      const doc = await contaAzul.downloadNfeByKey(tenantId, chaveAcesso);
      const ext = doc.isZip ? "zip" : "xml";
      const outHeaders: Record<string, string> = {
        "content-type": doc.contentType,
        "content-disposition": `attachment; filename="nfe-${doc.chaveAcesso}.${ext}"`,
      };
      if (doc.bodyBytes) {
        return new Response(Buffer.from(doc.bodyBytes), { status: 200, headers: outHeaders });
      }
      return c.body(doc.body, 200, outHeaders);
    } catch (err) {
      return c.json({ error: "conta_azul_nfe_error", message: errorMessage(err) }, 400);
    }
  });

  // --- Olist ERP v3 Operational Helpers (Cash Balances v3.1.26, DANFE Comprovante & XML) ---
  app.get("/_sidecar/olist/caixa/saldos", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const report = await olist.getCashBalances(tenantId, {
        dataInicial: c.req.query("dataInicial") ?? c.req.query("from"),
        dataFinal: c.req.query("dataFinal") ?? c.req.query("to"),
      });
      return c.json(report, 200);
    } catch (err) {
      if (err instanceof OlistDateRangeError) {
        return c.json(err.toOlistErrorResponse(), 400);
      }
      return c.json({ error: "olist_caixa_saldos_error", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/olist/notas/:idNota/comprovante", async (c) => {
    const tenantId = resolveTenantId(c);
    const idNota = c.req.param("idNota");
    const fmtRaw = (c.req.query("format") ?? "pdf").toLowerCase();
    if (fmtRaw !== "pdf" && fmtRaw !== "html" && fmtRaw !== "png") {
      return c.json({ error: 'Invalid format. Allowed: "pdf", "html", or "png".' }, 400);
    }
    try {
      const doc = await olist.downloadNotaDocument(tenantId, idNota, fmtRaw);
      const outHeaders: Record<string, string> = {
        "content-type": doc.contentType,
        "content-disposition": `attachment; filename="olist-nota-${doc.idNota}.${doc.format}"`,
      };
      if (doc.bodyBytes) {
        return new Response(Buffer.from(doc.bodyBytes), { status: 200, headers: outHeaders });
      }
      return c.body(doc.body, 200, outHeaders);
    } catch (err) {
      return c.json({ error: "olist_nota_comprovante_error", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/olist/notas/:idNota/xml", async (c) => {
    const tenantId = resolveTenantId(c);
    const idNota = c.req.param("idNota");
    try {
      const doc = await olist.downloadNotaDocument(tenantId, idNota, "xml");
      const outHeaders: Record<string, string> = {
        "content-type": doc.contentType,
        "content-disposition": `attachment; filename="olist-nota-${doc.idNota}.xml"`,
      };
      return c.body(doc.body, 200, outHeaders);
    } catch (err) {
      return c.json({ error: "olist_nota_xml_error", message: errorMessage(err) }, 400);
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
    const body = (await c.req.json().catch(() => ({}))) as {
      resource?: string;
      mode?: string;
      since?: string;
      includeNfce?: boolean;
      fullHistoryDays?: number;
      hydrateDetails?: boolean;
      hydrateLimit?: number;
      receivableDateFilterType?: "E" | "V" | "R";
    };
    const resourceParam = body.resource ?? c.req.query("resource") ?? "all";
    const modeParam = body.mode ?? c.req.query("mode") ?? "full";
    const sinceParam = body.since ?? c.req.query("since");
    const includeNfce =
      body.includeNfce !== undefined
        ? body.includeNfce
        : c.req.query("includeNfce") !== undefined
          ? c.req.query("includeNfce") !== "false"
          : undefined;
    const fullHistoryDaysRaw =
      body.fullHistoryDays ??
      (c.req.query("fullHistoryDays") ? Number(c.req.query("fullHistoryDays")) : undefined);
    const fullHistoryDays =
      typeof fullHistoryDaysRaw === "number" &&
      Number.isFinite(fullHistoryDaysRaw) &&
      fullHistoryDaysRaw > 0
        ? Math.trunc(fullHistoryDaysRaw)
        : undefined;
    const hydrateDetails =
      body.hydrateDetails ??
      (c.req.query("hydrateDetails") === "true" ? true : undefined);
    const hydrateLimitRaw =
      body.hydrateLimit ??
      (c.req.query("hydrateLimit") ? Number(c.req.query("hydrateLimit")) : undefined);
    const hydrateLimit =
      typeof hydrateLimitRaw === "number" &&
      Number.isFinite(hydrateLimitRaw) &&
      hydrateLimitRaw > 0
        ? Math.trunc(hydrateLimitRaw)
        : undefined;
    const receivableDateFilterType =
      body.receivableDateFilterType ??
      (c.req.query("receivableDateFilterType") as "E" | "V" | "R" | undefined);
    const allowed: SyncResource[] = [
      "all",
      "products",
      "contacts",
      "orders",
      "invoices",
      "accounts_payable",
      "accounts_receivable",
    ];
    if (!allowed.includes(resourceParam as SyncResource)) {
      return c.json(
        { error: `Invalid resource. Allowed: ${allowed.join(", ")}` },
        400
      );
    }
    if (modeParam !== "full" && modeParam !== "incremental") {
      return c.json({ error: 'Invalid mode. Allowed: "full", "incremental".' }, 400);
    }

    try {
      const report = await syncEngine.syncAll(tenantId, resourceParam as SyncResource, {
        mode: modeParam as SyncMode,
        since: sinceParam,
        includeNfce,
        fullHistoryDays,
        hydrateDetails,
        hydrateLimit,
        receivableDateFilterType,
      });
      return c.json(report, report.errors.length === 0 ? 200 : 207);
    } catch (err) {
      return c.json({ error: "sync_failed", message: errorMessage(err) }, 409);
    }
  });

  // --- Bling v3 Operational Helpers (Dynamic Module Statuses & NF-e Document Download) ---
  app.get("/_sidecar/bling/situacoes", async (c) => {
    const tenantId = resolveTenantId(c);
    const modulo = c.req.query("modulo");
    const refresh = c.req.query("refresh") === "true";
    try {
      const result = await syncEngine.getBlingModuleStatuses(tenantId, { modulo, refresh });
      return c.json(result, 200);
    } catch (err) {
      return c.json({ error: "bling_situacoes_failed", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/bling/nfe/documento/:chaveAcesso", async (c) => {
    const tenantId = resolveTenantId(c);
    const chaveAcesso = c.req.param("chaveAcesso");
    const formatoRaw = (c.req.query("formato") ?? "pdf").toLowerCase();
    if (formatoRaw !== "pdf" && formatoRaw !== "xml") {
      return c.json({ error: 'Invalid formato. Allowed: "pdf" or "xml".' }, 400);
    }
    try {
      const doc = await syncEngine.downloadNfeDocument(tenantId, chaveAcesso, formatoRaw);
      const status = (doc.status >= 200 && doc.status <= 599
        ? doc.status
        : 502) as ContentfulStatusCode;
      const outHeaders: Record<string, string> = {
        "content-type": doc.contentType,
        "content-disposition": `attachment; filename="nfe-${doc.chaveAcesso}.${doc.formato}"`,
      };
      if (doc.bodyBytes) {
        return new Response(Buffer.from(doc.bodyBytes), {
          status,
          headers: outHeaders,
        });
      }
      return c.body(doc.body, status, outHeaders);
    } catch (err) {
      return c.json({ error: "bling_nfe_document_failed", message: errorMessage(err) }, 400);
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

  app.get("/_sidecar/bi/cashflow", async (c) => {
    const tenantId = resolveTenantId(c);
    const rawLimit = Number(c.req.query("limit") ?? 30);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), 365)
      : 30;
    const from = c.req.query("from")?.trim() || undefined;
    const to = c.req.query("to")?.trim() || undefined;
    const rows = await store.getCashflowDaily(tenantId, { from, to, limit });
    const totals = rows.reduce(
      (acc, row) => ({
        inflows: Number((acc.inflows + row.inflows).toFixed(2)),
        outflows: Number((acc.outflows + row.outflows).toFixed(2)),
        net_balance: Number((acc.net_balance + row.net_balance).toFixed(2)),
        receivables_count: acc.receivables_count + row.receivables_count,
        payables_count: acc.payables_count + row.payables_count,
      }),
      { inflows: 0, outflows: 0, net_balance: 0, receivables_count: 0, payables_count: 0 }
    );
    return c.json({
      tenantId,
      filters: { from: from ?? null, to: to ?? null, limit },
      totals,
      rows,
    });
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

  // --- Receita Federal RTC Bridge (Reforma Tributaria do Consumo - LC 214/2025) ---
  app.get("/_sidecar/rtc/status", (c) => c.json(rtc.getStatus()));

  app.get("/_sidecar/rtc/audit-catalog", async (c) => {
    const tenantId = resolveTenantId(c);
    const date = c.req.query("date");
    const report = await rtc.auditCatalog(tenantId, date);
    return c.json(report);
  });

  app.post("/_sidecar/rtc/simulate", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as RtcSimulateInput;
    try {
      const report = await rtc.simulateTax({ ...body, tenantId });
      return c.json(report, 200);
    } catch (err) {
      return c.json({ error: "rtc_simulate_failed", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/rtc/base-unificada", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<RtcUnifiedBaseInput>;
    if (
      typeof body.anoFatoGerador !== "number" ||
      typeof body.vProd !== "number" ||
      (body.tipoDocumento !== 55 && body.tipoDocumento !== 65)
    ) {
      return c.json(
        {
          error: "invalid_base_unificada_input",
          message: "Required fields: anoFatoGerador (number), tipoDocumento (55|65), natureza ('bem'|'servico'), vProd (number).",
        },
        400
      );
    }
    try {
      const report = await rtc.calculateUnifiedBase({
        ...(body as RtcUnifiedBaseInput),
        natureza: body.natureza === "servico" ? "servico" : "bem",
      });
      return c.json(report, 200);
    } catch (err) {
      return c.json({ error: "rtc_base_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/rtc/validate-xml", async (c) => {
    const xml = await c.req.text();
    if (!xml.trim()) {
      return c.json({ error: "Missing XML payload in request body." }, 400);
    }
    const tipo = c.req.query("tipo") ?? "nfe";
    const subtipo = c.req.query("subtipo") === "nota" ? "nota" : "grupo";
    try {
      const result = await rtc.validateXml(xml, tipo, subtipo);
      return c.json(result, result.valid ? 200 : 422);
    } catch (err) {
      if (err instanceof RtcServiceUnavailableError) {
        return c.json({ error: "rtc_not_configured", message: err.message }, 503);
      }
      return c.json({ error: "rtc_xml_error", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/rtc/danfse", async (c) => {
    const xml = await c.req.text();
    if (!xml.trim()) {
      return c.json({ error: "Missing NFS-e XML payload in request body." }, 400);
    }
    try {
      const pdfBytes = await rtc.generateDanfsePdf(xml);
      return new Response(Buffer.from(pdfBytes), {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-disposition": 'inline; filename="danfse.pdf"',
        },
      });
    } catch (err) {
      if (err instanceof RtcServiceUnavailableError) {
        return c.json({ error: "rtc_not_configured", message: err.message }, 503);
      }
      return c.json({ error: "rtc_danfse_error", message: errorMessage(err) }, 502);
    }
  });

  // --- Mercado Pago Payments, PIX, Webhooks (x-signature HMAC) & ERP Reconciliation ---
  app.post("/_sidecar/webhooks/mercadopago", async (c) => {
    const tenantId = resolveTenantId(c);
    const rawBody = await c.req.text();
    const xSignature = c.req.header("x-signature");
    const xRequestId = c.req.header("x-request-id");
    const queryDataId = c.req.query("data.id") ?? c.req.query("id");

    try {
      const result = await mercadoPago.ingestWebhook({
        tenantId,
        xSignature,
        xRequestId,
        queryDataId,
        rawBody,
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof MercadoPagoSignatureError) {
        return c.json({ error: "invalid_signature", message: err.message }, 401);
      }
      return c.json({ error: "invalid_webhook", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/mercadopago/status", (c) => c.json(mercadoPago.getStatus()));

  app.post("/_sidecar/mercadopago/sync", async (c) => {
    const tenantId = resolveTenantId(c);
    const limit = Number(c.req.query("limit") ?? 50);
    try {
      const result = await mercadoPago.syncPayments(tenantId, limit);
      return c.json(result, 200);
    } catch (err) {
      return c.json({ error: "mp_sync_failed", message: errorMessage(err) }, 502);
    }
  });

  app.get("/_sidecar/mercadopago/payments", async (c) => {
    const tenantId = resolveTenantId(c);
    const payments = await store.listPayments(tenantId, {
      externalReference: c.req.query("external_reference"),
      status: c.req.query("status"),
      limit: Number(c.req.query("limit") ?? 50),
    });
    return c.json({ count: payments.length, payments });
  });

  app.get("/_sidecar/mercadopago/reconciliation", async (c) => {
    const tenantId = resolveTenantId(c);
    const statusFilter = c.req.query("status");
    const report = await mercadoPago.getReconciliationSummary(tenantId, statusFilter);
    return c.json(report, 200);
  });

  app.post("/_sidecar/mercadopago/pix", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<CreatePixInput>;
    if (typeof body.transactionAmount !== "number" || body.transactionAmount <= 0 || !body.payerEmail) {
      return c.json(
        {
          error: "invalid_pix_input",
          message: "Required fields: transactionAmount (>0) and payerEmail.",
        },
        400
      );
    }
    try {
      const res = await mercadoPago.createPixPayment({
        tenantId,
        transactionAmount: body.transactionAmount,
        description: body.description ?? `Cobranca Pedido ${body.externalReference ?? ""}`.trim(),
        externalReference: body.externalReference,
        payerEmail: body.payerEmail,
        payerDocument: body.payerDocument,
        payerDocumentType: body.payerDocumentType,
        idempotencyKey: c.req.header("x-idempotency-key") ?? body.idempotencyKey,
      });
      return c.json(res, 201);
    } catch (err) {
      return c.json({ error: "mp_pix_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/mercadopago/preferences", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<CreateCheckoutPreferenceInput>;
    if (!Array.isArray(body.items) || body.items.length === 0) {
      return c.json({ error: "Required non-empty 'items' array." }, 400);
    }
    try {
      const res = await mercadoPago.createCheckoutPreference({
        tenantId,
        externalReference: body.externalReference,
        items: body.items,
        payerEmail: body.payerEmail,
        notificationUrl: body.notificationUrl,
        backUrls: body.backUrls,
      });
      return c.json(res, 201);
    } catch (err) {
      return c.json({ error: "mp_preference_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/mercadopago/payments/:id/refund", async (c) => {
    const tenantId = resolveTenantId(c);
    const paymentId = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { amount?: number };
    try {
      const res = await mercadoPago.refundPayment({
        tenantId,
        paymentId,
        amount: body.amount,
        idempotencyKey: c.req.header("x-idempotency-key"),
      });
      return c.json(res, 200);
    } catch (err) {
      return c.json({ error: "mp_refund_failed", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/mercadopago/sandbox/emit-webhook", async (c) => {
    if (mercadoPago.isLiveConfigured) {
      return c.json(
        { error: "Sandbox webhook simulator is only available when MERCADOPAGO_ACCESS_TOKEN is not set." },
        404
      );
    }
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      paymentId?: string;
      newStatus?: string;
    };
    const paymentId = String(body.paymentId ?? "1390000002");
    const signed = mercadoPago.createSignedSandboxWebhook({
      paymentId,
      newStatus: body.newStatus ?? "approved",
    });
    const result = await mercadoPago.ingestWebhook({
      tenantId,
      xSignature: signed.xSignature,
      xRequestId: signed.xRequestId,
      queryDataId: signed.queryDataId,
      rawBody: signed.rawBody,
    });
    return c.json({ simulated: true, xSignature: signed.xSignature, result }, 200);
  });

  // --- Mercado Livre Marketplace (OAuth 2.0 + PKCE S256, <500ms Webhooks, Stock Drift & Q&A Hub) ---
  app.post("/_sidecar/webhooks/mercadolivre", async (c) => {
    if (c.req.query("token") !== undefined) {
      return c.json(
        {
          error: "query_token_disallowed",
          message:
            "Mercado Livre webhook tokens must be sent in the X-ML-Webhook-Token or Authorization Bearer header, never in URL query strings.",
        },
        400
      );
    }
    const explicitTenantHeader = Boolean(
      c.req.header("x-tenant-id") || c.req.query("tenant")
    );
    const tenantId = resolveTenantId(c);
    const rawBody = await c.req.text();
    const authHeader = c.req.header("authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined;
    const token = c.req.header("x-ml-webhook-token") ?? bearer;
    const awaitHydration =
      c.req.query("sync") === "true"
        ? true
        : c.req.query("sync") === "false"
          ? false
          : undefined;

    try {
      const result = await mercadoLivre.ingestWebhook({
        tenantId,
        explicitTenantHeader,
        tokenHeaderOrQuery: token,
        rawBody,
        awaitHydration,
      });
      // Mercado Livre requires HTTP 200 within 500ms!
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof MercadoLivreWebhookError) {
        return c.json({ error: "invalid_webhook_auth", message: err.message }, 401);
      }
      return c.json({ error: "invalid_webhook", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/mercadolivre/status", (c) => c.json(mercadoLivre.getStatus()));

  app.get("/_sidecar/mercadolivre/oauth/authorize", async (c) => {
    const tenantId = resolveTenantId(c);
    const auth = await mercadoLivre.buildAuthorizeUrl(tenantId);
    if (c.req.query("format") === "json") {
      return c.json({
        tenantId,
        state: auth.state,
        codeChallenge: auth.codeChallenge,
        codeChallengeMethod: auth.codeChallengeMethod,
        authorizeUrl: auth.url,
      });
    }
    return c.redirect(auth.url, 302);
  });

  app.get("/_sidecar/mercadolivre/oauth/callback", async (c) => {
    const wantsJson =
      c.req.query("format") === "json" ||
      (c.req.header("accept") ?? "").includes("application/json");
    const oauthError = c.req.query("error");
    const oauthErrorDesc = c.req.query("error_description");
    const code = c.req.query("code");
    const state = c.req.query("state");

    if (oauthError) {
      const msg = oauthErrorDesc || `Autorizacao Mercado Livre recusada (${oauthError}).`;
      if (wantsJson) return c.json({ error: oauthError, message: msg }, 400);
      return c.html(
        renderOAuthCallbackHtml({ ok: false, providerLabel: "Mercado Livre", message: msg }),
        400
      );
    }

    if (!code || !state) {
      const msg = "Parametros obrigatorios ausentes: code e state.";
      if (wantsJson) return c.json({ error: "missing_oauth_params", message: msg }, 400);
      return c.html(
        renderOAuthCallbackHtml({ ok: false, providerLabel: "Mercado Livre", message: msg }),
        400
      );
    }

    try {
      const result = await mercadoLivre.handleCallback(code, state);
      if (wantsJson) {
        return c.json({
          status: "authorized",
          mode: result.mode,
          tenantId: result.tenantId,
          userId: result.userId,
          expiresAt: new Date(result.token.expiresAt).toISOString(),
          refreshExpiresAt: new Date(result.token.refreshExpiresAt).toISOString(),
        });
      }
      return c.html(
        renderOAuthCallbackHtml({
          ok: true,
          providerLabel: "Mercado Livre",
          tenantId: result.tenantId,
          companyId: result.userId || null,
          expiresAtIso: new Date(result.token.expiresAt).toISOString(),
        }),
        200
      );
    } catch (err) {
      const msg = errorMessage(err);
      if (wantsJson) return c.json({ error: "ml_oauth_callback_failed", message: msg }, 400);
      return c.html(
        renderOAuthCallbackHtml({ ok: false, providerLabel: "Mercado Livre", message: msg }),
        400
      );
    }
  });

  app.post("/_sidecar/mercadolivre/oauth/refresh", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const updated = await mercadoLivre.refreshWithSingleFlightLock(tenantId);
      return c.json({
        status: "refreshed",
        tenantId,
        expiresAt: new Date(updated.expiresAt).toISOString(),
      });
    } catch (err) {
      return c.json({ error: "ml_oauth_refresh_failed", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/mercadolivre/sync", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const result = await mercadoLivre.syncListingsAndQuestions(tenantId);
      return c.json(result, 200);
    } catch (err) {
      return c.json({ error: "ml_sync_failed", message: errorMessage(err) }, 502);
    }
  });

  app.get("/_sidecar/mercadolivre/items", async (c) => {
    const tenantId = resolveTenantId(c);
    const limit = Number(c.req.query("limit") ?? 100);
    const items = await store.listMlItems(tenantId, limit);
    return c.json({ count: items.length, items });
  });

  app.get("/_sidecar/mercadolivre/stock-drift", async (c) => {
    const tenantId = resolveTenantId(c);
    const statusFilter = c.req.query("status");
    const report = await mercadoLivre.getStockDriftReport(tenantId, statusFilter);
    return c.json(report, 200);
  });

  app.post("/_sidecar/mercadolivre/sync-stock", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      itemId?: string;
      dryRun?: boolean;
    };
    try {
      const result = await mercadoLivre.syncStockFromErp(tenantId, {
        itemId: body.itemId,
        dryRun: body.dryRun,
      });
      return c.json(result, 200);
    } catch (err) {
      return c.json({ error: "ml_sync_stock_failed", message: errorMessage(err) }, 502);
    }
  });

  app.get("/_sidecar/mercadolivre/questions", async (c) => {
    const tenantId = resolveTenantId(c);
    const status = c.req.query("status");
    const result = await mercadoLivre.listQuestionsEnriched(tenantId, status);
    return c.json(result, 200);
  });

  app.post("/_sidecar/mercadolivre/questions/:id/answer", async (c) => {
    const tenantId = resolveTenantId(c);
    const questionId = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { text?: string };
    if (!body.text || !body.text.trim()) {
      return c.json({ error: "Required non-empty 'text' field." }, 400);
    }
    try {
      const result = await mercadoLivre.answerQuestion(tenantId, questionId, body.text);
      return c.json(result, 200);
    } catch (err) {
      return c.json({ error: "ml_answer_failed", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/mercadolivre/missed-feeds", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const result = await mercadoLivre.recoverMissedFeeds(tenantId);
      return c.json(result, 200);
    } catch (err) {
      return c.json({ error: "ml_missed_feeds_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/mercadolivre/sandbox/emit-webhook", async (c) => {
    if (mercadoLivre.isLiveConfigured) {
      return c.json(
        { error: "Sandbox webhook simulator is only available when ML_CLIENT_ID/ML_CLIENT_SECRET are not set." },
        404
      );
    }
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      topic?: string;
      itemId?: string;
      newAvailableQuantity?: number;
      questionText?: string;
    };
    const payload = mercadoLivre.createSandboxWebhookPayload(body);
    const result = await mercadoLivre.ingestWebhook({
      tenantId,
      explicitTenantHeader: true,
      tokenHeaderOrQuery: config.mlWebhookToken,
      rawBody: payload.rawBody,
      awaitHydration: true,
    });
    return c.json({ simulated: true, topic: payload.topic, resource: payload.resource, result }, 200);
  });

  // --- Evolution API v2 (WhatsApp Transactional, LID-Safe Webhooks & Zero-Quota Pós-Venda Auto-Reply) ---
  const handleEvolutionWebhook = async (c: Context) => {
    if (c.req.query("token") !== undefined) {
      return c.json(
        {
          error: "query_token_disallowed",
          message:
            "Evolution webhook tokens must be sent in the X-Evolution-Webhook-Token or Authorization Bearer header, never in URL query strings.",
        },
        400
      );
    }
    const tenantId = resolveTenantId(c);
    const rawBody = await c.req.text();
    const authHeader = c.req.header("authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined;
    const token = c.req.header("x-evolution-webhook-token") ?? bearer;

    try {
      const result = await evolution.ingestWebhook({
        tenantId,
        tokenHeaderOrQuery: token,
        rawBody,
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof EvolutionWebhookAuthError) {
        return c.json({ error: "invalid_webhook_token", message: err.message }, 401);
      }
      return c.json({ error: "invalid_webhook", message: errorMessage(err) }, 400);
    }
  };

  app.post("/_sidecar/webhooks/evolution", handleEvolutionWebhook);
  app.post("/_sidecar/webhooks/evolution/:event", handleEvolutionWebhook);

  app.get("/_sidecar/evolution/status", (c) => c.json(evolution.getStatus()));

  app.get("/_sidecar/evolution/connection-state", async (c) => {
    try {
      const state = await evolution.getConnectionState(c.req.query("instance"));
      return c.json(state, 200);
    } catch (err) {
      return c.json({ error: "evolution_state_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/evolution/check-numbers", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      numbers?: string[];
      instance?: string;
    };
    if (!Array.isArray(body.numbers) || body.numbers.length === 0) {
      return c.json({ error: "Required non-empty 'numbers' array." }, 400);
    }
    try {
      const res = await evolution.checkWhatsAppNumbers(body.numbers, body.instance);
      return c.json(res, 200);
    } catch (err) {
      return c.json({ error: "evolution_check_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/evolution/webhook/configure", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      webhookUrl?: string;
      instance?: string;
      events?: string[];
      byEvents?: boolean;
      base64?: boolean;
    };
    if (!body.webhookUrl) {
      return c.json({ error: "Required 'webhookUrl' field." }, 400);
    }
    try {
      const res = await evolution.configureWebhook({
        webhookUrl: body.webhookUrl,
        instance: body.instance,
        events: body.events,
        byEvents: body.byEvents,
        base64: body.base64,
      });
      return c.json(res, 200);
    } catch (err) {
      return c.json({ error: "evolution_webhook_config_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/evolution/send-text", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<EvolutionSendTextInput>;
    if (!body.number || !body.text) {
      return c.json({ error: "Required fields: 'number' and 'text'." }, 400);
    }
    try {
      const res = await evolution.sendText({
        tenantId,
        number: body.number,
        text: body.text,
        instance: body.instance,
        delay: body.delay,
        linkPreview: body.linkPreview,
        quotedMessageId: body.quotedMessageId,
        eventType: body.eventType,
        orderNumber: body.orderNumber,
      });
      return c.json(res, 201);
    } catch (err) {
      return c.json({ error: "evolution_send_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/evolution/send-media", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<EvolutionSendMediaInput>;
    if (!body.number || !body.media || !body.mediatype || !body.mimetype) {
      return c.json(
        { error: "Required fields: 'number', 'mediatype', 'mimetype', 'media'." },
        400
      );
    }
    try {
      const res = await evolution.sendMedia({
        tenantId,
        number: body.number,
        mediatype: body.mediatype,
        mimetype: body.mimetype,
        media: body.media,
        caption: body.caption,
        fileName: body.fileName,
        instance: body.instance,
        delay: body.delay,
        orderNumber: body.orderNumber,
      });
      return c.json(res, 201);
    } catch (err) {
      return c.json({ error: "evolution_media_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/evolution/notify-order", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      orderNumber?: string;
      phone?: string;
      eventType?: string;
      force?: boolean;
      customNote?: string;
      sendDanfeLink?: boolean;
    };
    if (!body.orderNumber) {
      return c.json({ error: "Required 'orderNumber' field." }, 400);
    }
    try {
      const res = await evolution.notifyOrderUpdate({
        tenantId,
        orderNumber: body.orderNumber,
        phone: body.phone,
        eventType: body.eventType,
        force: body.force,
        customNote: body.customNote,
        sendDanfeLink: body.sendDanfeLink,
      });
      return c.json(res, 200);
    } catch (err) {
      return c.json({ error: "evolution_notify_failed", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/evolution/send-pix", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      orderNumber?: string;
      phone?: string;
      transactionAmount?: number;
      payerEmail?: string;
      payerDocument?: string;
      description?: string;
      idempotencyKey?: string;
    };
    if (
      typeof body.transactionAmount !== "number" ||
      body.transactionAmount <= 0 ||
      !body.payerEmail
    ) {
      return c.json(
        { error: "Required fields: 'transactionAmount' (>0) and 'payerEmail'." },
        400
      );
    }
    try {
      const res = await evolution.sendPixCharge({
        tenantId,
        orderNumber: body.orderNumber,
        phone: body.phone,
        transactionAmount: body.transactionAmount,
        payerEmail: body.payerEmail,
        payerDocument: body.payerDocument,
        description: body.description,
        idempotencyKey: c.req.header("x-idempotency-key") ?? body.idempotencyKey,
      });
      return c.json(res, 201);
    } catch (err) {
      return c.json({ error: "evolution_pix_failed", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/evolution/ops-alert", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      body?: string;
      phone?: string;
    };
    if (!body.title || !body.body) {
      return c.json({ error: "Required fields: 'title' and 'body'." }, 400);
    }
    try {
      const res = await evolution.sendOpsAlert({
        tenantId,
        title: body.title,
        body: body.body,
        phone: body.phone,
      });
      return c.json(res, 201);
    } catch (err) {
      return c.json({ error: "evolution_alert_failed", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/evolution/messages", async (c) => {
    const tenantId = resolveTenantId(c);
    const dir = c.req.query("direction");
    const messages = await store.listWhatsAppMessages(tenantId, {
      phone: c.req.query("phone"),
      orderNumber: c.req.query("order_number"),
      direction: dir === "inbound" || dir === "outbound" ? dir : undefined,
      limit: Number(c.req.query("limit") ?? 50),
    });
    return c.json({ count: messages.length, messages });
  });

  app.post("/_sidecar/evolution/sandbox/simulate-inbound", async (c) => {
    if (evolution.isLiveConfigured) {
      return c.json(
        { error: "Sandbox simulator is only available when EVOLUTION_API_URL/EVOLUTION_API_KEY are not set." },
        404
      );
    }
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      phone?: string;
      text?: string;
      useLid?: boolean;
      pushName?: string;
    };
    const rawBody = evolution.createSandboxInboundWebhook(body);
    const result = await evolution.ingestWebhook({
      tenantId,
      tokenHeaderOrQuery: config.evolutionWebhookToken,
      rawBody,
    });
    return c.json({ simulated: true, result }, 200);
  });

  // --- OpenBot Integration (Signed Webhook Routines, Operational Digest & MCP/Skill Setup) ---
  app.get("/_sidecar/openbot/status", async (c) => {
    const tenantId = resolveTenantId(c);
    const recent = await store.listOpenBotDeliveries(tenantId, { limit: 100 });
    let accepted = 0;
    let duplicate = 0;
    let simulated = 0;
    let failed = 0;
    for (const d of recent) {
      if (d.status === "accepted") accepted++;
      else if (d.status === "duplicate") duplicate++;
      else if (d.status === "failed") failed++;
      else simulated++;
    }
    return c.json({
      ...openbot.getStatus(),
      tenantId,
      deliveriesSummary: {
        total: recent.length,
        accepted,
        duplicate,
        simulated,
        failed,
      },
    });
  });

  app.get("/_sidecar/openbot/config", (c) => {
    const tenantId = resolveTenantId(c);
    const reqUrl = new URL(c.req.url);
    const baseUrl = c.req.query("base_url")?.trim() || reqUrl.origin;
    return c.json(openbot.buildIntegrationBundle({ baseUrl, tenantId }), 200);
  });

  app.get("/_sidecar/codex/config", (c) => {
    const tenantId = resolveTenantId(c);
    const reqUrl = new URL(c.req.url);
    const baseUrl = c.req.query("base_url")?.trim() || reqUrl.origin;
    return c.json(buildCodexIntegrationBundle(config, { baseUrl, tenantId }), 200);
  });

  app.get("/_sidecar/openbot/events", async (c) => {
    const tenantId = resolveTenantId(c);
    const rawStatus = c.req.query("status");
    const status =
      rawStatus === "accepted" ||
      rawStatus === "duplicate" ||
      rawStatus === "simulated" ||
      rawStatus === "failed"
        ? rawStatus
        : undefined;
    const deliveries = await store.listOpenBotDeliveries(tenantId, {
      eventType: c.req.query("event_type"),
      status,
      limit: Number(c.req.query("limit") ?? 50),
    });
    return c.json({ count: deliveries.length, deliveries }, 200);
  });

  app.post("/_sidecar/openbot/send", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      type?: string;
      data?: unknown;
      occurredAt?: string;
      deliveryId?: string;
      authMode?: string;
    };
    if (!body.type || typeof body.type !== "string" || !body.type.trim()) {
      return c.json({ error: "Required non-empty string field: 'type'." }, 400);
    }
    const authMode: OpenBotAuthMode | undefined =
      body.authMode === "hmac" ||
      body.authMode === "standard-webhooks" ||
      body.authMode === "bearer"
        ? body.authMode
        : undefined;
    try {
      const result = await openbot.sendEvent({
        tenantId,
        type: body.type,
        data: body.data,
        occurredAt: body.occurredAt,
        deliveryId: body.deliveryId,
        authMode,
      });
      return c.json(result, result.ok ? (result.httpStatus === 200 ? 200 : 202) : 502);
    } catch (err) {
      if (err instanceof OpenBotConfigError) {
        return c.json({ error: "openbot_invalid_request", message: err.message }, 400);
      }
      return c.json({ error: "openbot_send_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/openbot/dispatch-digest", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      lowStockThreshold?: number;
      eventType?: string;
      deliveryId?: string;
    };
    try {
      const result = await openbot.dispatchOperationalDigest({
        tenantId,
        lowStockThreshold:
          typeof body.lowStockThreshold === "number" ? body.lowStockThreshold : undefined,
        eventType: typeof body.eventType === "string" ? body.eventType : undefined,
        deliveryId: typeof body.deliveryId === "string" ? body.deliveryId : undefined,
      });
      return c.json(
        result,
        result.delivery.ok ? (result.delivery.httpStatus === 200 ? 200 : 202) : 502
      );
    } catch (err) {
      if (err instanceof OpenBotConfigError) {
        return c.json({ error: "openbot_invalid_request", message: err.message }, 400);
      }
      return c.json({ error: "openbot_digest_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/openbot/deliveries/:deliveryId/retry", async (c) => {
    const tenantId = resolveTenantId(c);
    const deliveryId = c.req.param("deliveryId");
    try {
      const result = await openbot.retryDelivery(tenantId, deliveryId);
      return c.json(result, result.ok ? 200 : 502);
    } catch (err) {
      if (err instanceof OpenBotConfigError) {
        return c.json({ error: "openbot_invalid_request", message: err.message }, 400);
      }
      return c.json({ error: "openbot_retry_failed", message: errorMessage(err) }, 404);
    }
  });

  // --- agentes.chat Integration (ADR 0106 Routine Hooks, ADR 0186 Custom MCP Connector & Skills) ---
  app.get("/_sidecar/agentes-chat/status", async (c) => {
    const tenantId = resolveTenantId(c);
    const recent = await store.listAgentesChatDeliveries(tenantId, { limit: 100 });
    let accepted = 0;
    let duplicate = 0;
    let simulated = 0;
    let failed = 0;
    for (const d of recent) {
      if (d.status === "accepted") accepted++;
      else if (d.status === "duplicate") duplicate++;
      else if (d.status === "failed") failed++;
      else simulated++;
    }
    return c.json({
      ...agentesChat.getStatus(),
      tenantId,
      deliveriesSummary: {
        total: recent.length,
        accepted,
        duplicate,
        simulated,
        failed,
      },
    });
  });

  app.get("/_sidecar/agentes-chat/config", (c) => {
    const tenantId = resolveTenantId(c);
    const reqUrl = new URL(c.req.url);
    const baseUrl = c.req.query("base_url")?.trim() || reqUrl.origin;
    return c.json(agentesChat.buildIntegrationBundle({ baseUrl, tenantId }), 200);
  });

  app.get("/_sidecar/agentes-chat/deliveries", async (c) => {
    const tenantId = resolveTenantId(c);
    const rawStatus = c.req.query("status");
    const status =
      rawStatus === "accepted" ||
      rawStatus === "duplicate" ||
      rawStatus === "simulated" ||
      rawStatus === "failed"
        ? rawStatus
        : undefined;
    const deliveries = await store.listAgentesChatDeliveries(tenantId, {
      eventType: c.req.query("event_type"),
      groupKey: c.req.query("group_key"),
      status,
      limit: Number(c.req.query("limit") ?? 50),
    });
    return c.json({ count: deliveries.length, deliveries }, 200);
  });

  app.post("/_sidecar/agentes-chat/events", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      event?: string;
      type?: string;
      groupKey?: string;
      data?: unknown;
      occurredAt?: string;
      idempotencyKey?: string;
    };
    const eventName =
      typeof body.event === "string" && body.event.trim()
        ? body.event
        : typeof body.type === "string" && body.type.trim()
          ? body.type
          : "";
    if (!eventName) {
      return c.json({ error: "Required non-empty string field: 'event' (or 'type')." }, 400);
    }
    try {
      const result = await agentesChat.sendEvent({
        tenantId,
        event: eventName,
        groupKey: typeof body.groupKey === "string" ? body.groupKey : undefined,
        data: body.data,
        occurredAt: typeof body.occurredAt === "string" ? body.occurredAt : undefined,
        idempotencyKey:
          typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
      });
      return c.json(result, result.ok ? 202 : 502);
    } catch (err) {
      if (err instanceof AgentesChatConfigError) {
        return c.json({ error: "agentes_chat_invalid_request", message: err.message }, 400);
      }
      return c.json({ error: "agentes_chat_send_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/agentes-chat/digest", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      lowStockThreshold?: number;
      eventType?: string;
      groupKey?: string;
      idempotencyKey?: string;
    };
    try {
      const result = await agentesChat.dispatchOperationalDigest({
        tenantId,
        lowStockThreshold:
          typeof body.lowStockThreshold === "number" ? body.lowStockThreshold : undefined,
        eventType: typeof body.eventType === "string" ? body.eventType : undefined,
        groupKey: typeof body.groupKey === "string" ? body.groupKey : undefined,
        idempotencyKey:
          typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
      });
      return c.json(result, result.delivery.ok ? 202 : 502);
    } catch (err) {
      if (err instanceof AgentesChatConfigError) {
        return c.json({ error: "agentes_chat_invalid_request", message: err.message }, 400);
      }
      return c.json({ error: "agentes_chat_digest_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/agentes-chat/deliveries/:idempotencyKey/retry", async (c) => {
    const tenantId = resolveTenantId(c);
    const idempotencyKey = c.req.param("idempotencyKey");
    try {
      const result = await agentesChat.retryDelivery(tenantId, idempotencyKey);
      return c.json(result, result.ok ? 200 : 502);
    } catch (err) {
      if (err instanceof AgentesChatConfigError) {
        return c.json({ error: "agentes_chat_invalid_request", message: err.message }, 400);
      }
      return c.json({ error: "agentes_chat_retry_failed", message: errorMessage(err) }, 404);
    }
  });

  // --- Bacen Pix API v2.11.0 (Multi-PSP mTLS + OAuth2, Cob/CobV, Split Tributário RTC & Webhooks) ---
  const extractPixWebhookHeaders = (c: Context) => {
    if (c.req.query("token") !== undefined) {
      return {
        errorResponse: c.json(
          {
            error: "query_token_disallowed",
            message:
              "Bacen Pix webhook tokens must be sent in X-Pix-Webhook-Token or Authorization Bearer header, never in URL query strings.",
          },
          400
        ),
      };
    }
    const authHeader = c.req.header("authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined;
    const tokenHeader = c.req.header("x-pix-webhook-token") ?? bearer;
    return { tokenHeader };
  };

  const handleBacenPixWebhook = async (c: Context) => {
    const extracted = extractPixWebhookHeaders(c);
    if (extracted.errorResponse) return extracted.errorResponse;
    const tenantId = resolveTenantId(c);
    const rawBody = await c.req.text();

    try {
      const result = await bacenPix.ingestWebhook({
        tenantId,
        tokenHeader: extracted.tokenHeader,
        rawBody,
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof BacenPixWebhookAuthError) {
        return c.json({ error: "invalid_webhook_token", message: err.message }, 401);
      }
      return c.json({ error: "invalid_pix_webhook", message: errorMessage(err) }, 400);
    }
  };

  const handleBacenPixApiError = (c: Context, err: unknown, fallbackCode: string) => {
    if (err instanceof BacenPixApiError) {
      return c.json(
        {
          error: "bacen_pix_api_error",
          type: err.type,
          title: err.title,
          detail: err.detail,
          violacoes: err.violacoes,
        },
        (err.status >= 400 && err.status < 600 ? err.status : 502) as ContentfulStatusCode
      );
    }
    return c.json({ error: fallbackCode, message: errorMessage(err) }, 400);
  };

  app.post("/_sidecar/webhooks/pix", handleBacenPixWebhook);
  app.post("/_sidecar/webhooks/pix/pix", handleBacenPixWebhook);

  app.post("/_sidecar/webhooks/pix/rec", async (c) => {
    const extracted = extractPixWebhookHeaders(c);
    if (extracted.errorResponse) return extracted.errorResponse;
    const tenantId = resolveTenantId(c);
    const rawBody = await c.req.text();
    try {
      const result = await bacenPix.ingestRecurrenceWebhook({
        tenantId,
        tokenHeader: extracted.tokenHeader,
        rawBody,
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof BacenPixWebhookAuthError) {
        return c.json({ error: "invalid_webhook_token", message: err.message }, 401);
      }
      return c.json({ error: "invalid_pix_rec_webhook", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/webhooks/pix/cobr", async (c) => {
    const extracted = extractPixWebhookHeaders(c);
    if (extracted.errorResponse) return extracted.errorResponse;
    const tenantId = resolveTenantId(c);
    const rawBody = await c.req.text();
    try {
      const result = await bacenPix.ingestRecurringChargeWebhook({
        tenantId,
        tokenHeader: extracted.tokenHeader,
        rawBody,
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof BacenPixWebhookAuthError) {
        return c.json({ error: "invalid_webhook_token", message: err.message }, 401);
      }
      return c.json({ error: "invalid_pix_cobr_webhook", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/pix/status", (c) => c.json(bacenPix.getStatus()));

  app.get("/_sidecar/pix/psps", (c) => c.json({ psps: listPixPspPresets() }));

  app.get("/_sidecar/pix/charges", async (c) => {
    const tenantId = resolveTenantId(c);
    const rawKind = c.req.query("kind");
    const kind = rawKind === "cob" || rawKind === "cobv" ? rawKind : undefined;
    const charges = await store.listPixCharges(tenantId, {
      kind,
      status: c.req.query("status"),
      orderNumber: c.req.query("order_number"),
      limit: Number(c.req.query("limit") ?? 50),
    });
    return c.json({ count: charges.length, charges }, 200);
  });

  app.post("/_sidecar/pix/cob", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<CreateCobInput>;
    if (typeof body.valor !== "number" || body.valor <= 0) {
      return c.json({ error: "Required positive numeric field 'valor'." }, 400);
    }
    try {
      const res = await bacenPix.createImmediateCharge({
        ...body,
        tenantId,
        valor: body.valor,
      });
      return c.json(res, 201);
    } catch (err) {
      if (err instanceof BacenPixApiError) {
        return c.json(
          {
            error: "bacen_pix_api_error",
            type: err.type,
            title: err.title,
            detail: err.detail,
            violacoes: err.violacoes,
          },
          (err.status >= 400 && err.status < 600 ? err.status : 502) as ContentfulStatusCode
        );
      }
      return c.json({ error: "pix_cob_failed", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/pix/cob/:txid", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.getImmediateCharge(tenantId, c.req.param("txid"));
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof BacenPixApiError) {
        return c.json(
          {
            error: "bacen_pix_api_error",
            title: err.title,
            detail: err.detail,
            violacoes: err.violacoes,
          },
          (err.status >= 400 && err.status < 600 ? err.status : 502) as ContentfulStatusCode
        );
      }
      return c.json({ error: "pix_cob_get_failed", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/pix/cobv", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<CreateCobVInput>;
    if (typeof body.valor !== "number" || body.valor <= 0 || !body.dataDeVencimento || !body.devedor) {
      return c.json(
        { error: "Required fields for /cobv: 'valor' (>0), 'dataDeVencimento' (YYYY-MM-DD), and 'devedor'." },
        400
      );
    }
    try {
      const res = await bacenPix.createDueDateCharge({
        ...body,
        tenantId,
        valor: body.valor,
        dataDeVencimento: body.dataDeVencimento,
        devedor: body.devedor,
      });
      return c.json(res, 201);
    } catch (err) {
      if (err instanceof BacenPixApiError) {
        return c.json(
          {
            error: "bacen_pix_api_error",
            type: err.type,
            title: err.title,
            detail: err.detail,
            violacoes: err.violacoes,
          },
          (err.status >= 400 && err.status < 600 ? err.status : 502) as ContentfulStatusCode
        );
      }
      return c.json({ error: "pix_cobv_failed", message: errorMessage(err) }, 400);
    }
  });

  app.get("/_sidecar/pix/received", async (c) => {
    const tenantId = resolveTenantId(c);
    const nowIso = new Date().toISOString();
    const defaultStart = new Date(Date.now() - 7 * 86_400_000).toISOString();
    try {
      const res = await bacenPix.listReceivedPix({
        tenantId,
        inicio: c.req.query("inicio") ?? defaultStart,
        fim: c.req.query("fim") ?? nowIso,
        txid: c.req.query("txid"),
        devolucaoPresente:
          c.req.query("devolucaoPresente") !== undefined
            ? c.req.query("devolucaoPresente") === "true"
            : undefined,
        finalidadeMED:
          c.req.query("finalidadeMED") !== undefined
            ? c.req.query("finalidadeMED") === "true"
            : undefined,
        itensPorPagina: Number(c.req.query("limit") ?? 50),
      });
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof BacenPixApiError) {
        return c.json(
          { error: "bacen_pix_api_error", title: err.title, detail: err.detail },
          (err.status >= 400 && err.status < 600 ? err.status : 502) as ContentfulStatusCode
        );
      }
      return c.json({ error: "pix_received_failed", message: errorMessage(err) }, 502);
    }
  });

  app.post("/_sidecar/pix/received/:e2eid/refund", async (c) => {
    const tenantId = resolveTenantId(c);
    const e2eid = c.req.param("e2eid");
    const body = (await c.req.json().catch(() => ({}))) as {
      valor?: number;
      refundId?: string;
      natureza?: "ORIGINAL" | "RETIRADA";
      descricao?: string;
    };
    if (typeof body.valor !== "number" || body.valor <= 0) {
      return c.json({ error: "Required positive numeric field 'valor'." }, 400);
    }
    try {
      const res = await bacenPix.refundPix({
        tenantId,
        e2eid,
        valor: body.valor,
        refundId: body.refundId,
        natureza: body.natureza,
        descricao: body.descricao,
      });
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof BacenPixApiError) {
        return c.json(
          { error: "bacen_pix_api_error", title: err.title, detail: err.detail, violacoes: err.violacoes },
          (err.status >= 400 && err.status < 600 ? err.status : 502) as ContentfulStatusCode
        );
      }
      return c.json({ error: "pix_refund_failed", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/pix/webhook/configure", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      chave?: string;
      webhookUrl?: string;
      skipMtlsChecking?: boolean;
    };
    if (!body.webhookUrl) {
      return c.json({ error: "Required 'webhookUrl' field." }, 400);
    }
    try {
      const res = await bacenPix.configureWebhook({
        tenantId,
        chave: body.chave,
        webhookUrl: body.webhookUrl,
        skipMtlsChecking: body.skipMtlsChecking,
      });
      return c.json(res, 200);
    } catch (err) {
      return c.json({ error: "pix_webhook_config_failed", message: errorMessage(err) }, 400);
    }
  });

  app.post("/_sidecar/pix/sandbox/simulate-payment", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      txid?: string;
      valor?: number;
      endToEndId?: string;
      pagadorNome?: string;
    };
    if (!body.txid) {
      return c.json({ error: "Required 'txid' field." }, 400);
    }
    try {
      const res = await bacenPix.simulateSandboxPayment({
        tenantId,
        txid: body.txid,
        valor: body.valor,
        endToEndId: body.endToEndId,
        pagadorNome: body.pagadorNome,
      });
      return c.json(res, 200);
    } catch (err) {
      return c.json({ error: "pix_sandbox_payment_failed", message: errorMessage(err) }, 400);
    }
  });

  // --- Bacen Pix v2.11.0 Phase 2: Pix Automático (/locrec, /rec, /solicrec, /cobr), /lotecobv & MED ---

  app.post("/_sidecar/pix/locrec", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.createRecurrenceLocation({ tenantId });
      return c.json(res, 201);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_locrec_create_failed");
    }
  });

  app.get("/_sidecar/pix/locrec/:id", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.getRecurrenceLocation(tenantId, c.req.param("id"));
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_locrec_get_failed");
    }
  });

  app.delete("/_sidecar/pix/locrec/:id/idRec", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.unlinkRecurrenceLocation(tenantId, c.req.param("id"));
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_locrec_unlink_failed");
    }
  });

  app.get("/_sidecar/pix/rec", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.listRecurrences({
        tenantId,
        inicio: c.req.query("inicio"),
        fim: c.req.query("fim"),
        status: c.req.query("status"),
        cpf: c.req.query("cpf"),
        cnpj: c.req.query("cnpj"),
        convenio: c.req.query("convenio"),
        contractId: c.req.query("contrato"),
        limit: Number(c.req.query("limit") ?? 50),
      });
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_rec_list_failed");
    }
  });

  app.post("/_sidecar/pix/rec", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<CreateRecInput>;
    if (!body.vinculo || !body.calendario) {
      return c.json(
        { error: "Required fields for /rec: 'vinculo' (contrato + devedor) and 'calendario' (dataInicial + periodicidade)." },
        400
      );
    }
    try {
      const res = await bacenPix.createRecurrence({
        ...body,
        tenantId,
        vinculo: body.vinculo,
        calendario: body.calendario,
      });
      return c.json(res, 201);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_rec_create_failed");
    }
  });

  app.get("/_sidecar/pix/rec/:idRec", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.getRecurrence(
        tenantId,
        c.req.param("idRec"),
        c.req.query("txid")
      );
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_rec_get_failed");
    }
  });

  app.patch("/_sidecar/pix/rec/:idRec", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<UpdateRecInput>;
    try {
      const res = await bacenPix.updateRecurrence({
        ...body,
        tenantId,
        idRec: c.req.param("idRec"),
      });
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_rec_patch_failed");
    }
  });

  app.post("/_sidecar/pix/solicrec", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<CreateSolicRecInput>;
    if (!body.idRec || !body.calendario || !body.destinatario) {
      return c.json(
        { error: "Required fields for /solicrec: 'idRec', 'calendario.dataExpiracaoSolicitacao', and 'destinatario'." },
        400
      );
    }
    try {
      const res = await bacenPix.createRecurrenceRequest({
        tenantId,
        idRec: body.idRec,
        calendario: body.calendario,
        destinatario: body.destinatario,
      });
      return c.json(res, 201);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_solicrec_create_failed");
    }
  });

  app.get("/_sidecar/pix/solicrec/:idSolicRec", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.getRecurrenceRequest(tenantId, c.req.param("idSolicRec"));
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_solicrec_get_failed");
    }
  });

  app.patch("/_sidecar/pix/solicrec/:idSolicRec", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.cancelRecurrenceRequest(tenantId, c.req.param("idSolicRec"));
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_solicrec_cancel_failed");
    }
  });

  app.get("/_sidecar/pix/cobr", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.listRecurringCharges({
        tenantId,
        inicio: c.req.query("inicio"),
        fim: c.req.query("fim"),
        idRec: c.req.query("idRec"),
        status: c.req.query("status"),
        limit: Number(c.req.query("limit") ?? 50),
      });
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_cobr_list_failed");
    }
  });

  const handleCreateCobR = async (c: Context, explicitTxid?: string) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<CreateCobRInput>;
    if (
      !body.idRec ||
      typeof body.valor !== "number" ||
      body.valor <= 0 ||
      !body.dataDeVencimento ||
      !body.recebedor
    ) {
      return c.json(
        {
          error:
            "Required fields for /cobr: 'idRec', positive 'valor', 'dataDeVencimento' (YYYY-MM-DD), and 'recebedor' ({ conta, tipoConta }).",
        },
        400
      );
    }
    try {
      const res = await bacenPix.createRecurringCharge({
        ...body,
        tenantId,
        idRec: body.idRec,
        txid: explicitTxid ?? body.txid,
        valor: body.valor,
        dataDeVencimento: body.dataDeVencimento,
        recebedor: body.recebedor,
      });
      return c.json(res, 201);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_cobr_create_failed");
    }
  };

  app.post("/_sidecar/pix/cobr", (c) => handleCreateCobR(c));
  app.put("/_sidecar/pix/cobr/:txid", (c) => handleCreateCobR(c, c.req.param("txid")));

  app.get("/_sidecar/pix/cobr/:txid", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.getRecurringCharge(tenantId, c.req.param("txid"));
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_cobr_get_failed");
    }
  });

  app.patch("/_sidecar/pix/cobr/:txid", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.updateRecurringCharge({
        tenantId,
        txid: c.req.param("txid"),
        status: "CANCELADA",
      });
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_cobr_patch_failed");
    }
  });

  app.post("/_sidecar/pix/cobr/:txid/retentativa/:data", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.retryRecurringCharge({
        tenantId,
        txid: c.req.param("txid"),
        data: c.req.param("data"),
      });
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_cobr_retry_failed");
    }
  });

  app.put("/_sidecar/pix/webhookrec", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      webhookUrl?: string;
      skipMtlsChecking?: boolean;
    };
    if (!body.webhookUrl) {
      return c.json({ error: "Required 'webhookUrl' field." }, 400);
    }
    try {
      const res = await bacenPix.configureRecurrenceWebhook({
        tenantId,
        webhookUrl: body.webhookUrl,
        skipMtlsChecking: body.skipMtlsChecking,
      });
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_webhookrec_config_failed");
    }
  });

  app.put("/_sidecar/pix/webhookcobr", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      webhookUrl?: string;
      skipMtlsChecking?: boolean;
    };
    if (!body.webhookUrl) {
      return c.json({ error: "Required 'webhookUrl' field." }, 400);
    }
    try {
      const res = await bacenPix.configureRecurringChargeWebhook({
        tenantId,
        webhookUrl: body.webhookUrl,
        skipMtlsChecking: body.skipMtlsChecking,
      });
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_webhookcobr_config_failed");
    }
  });

  app.get("/_sidecar/pix/lotecobv", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.listCobVBatches(tenantId, Number(c.req.query("limit") ?? 50));
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_lotecobv_list_failed");
    }
  });

  app.put("/_sidecar/pix/lotecobv/:id", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<UpsertLoteCobVInput>;
    if (!body.descricao || !Array.isArray(body.cobsv) || body.cobsv.length === 0) {
      return c.json(
        { error: "Required fields for PUT /lotecobv/{id}: 'descricao' and non-empty 'cobsv' array." },
        400
      );
    }
    try {
      const res = await bacenPix.createCobVBatch({
        tenantId,
        batchId: c.req.param("id"),
        descricao: body.descricao,
        cobsv: body.cobsv,
      });
      return c.json(res, 202);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_lotecobv_put_failed");
    }
  });

  app.patch("/_sidecar/pix/lotecobv/:id", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<UpsertLoteCobVInput>;
    if (!Array.isArray(body.cobsv) || body.cobsv.length === 0) {
      return c.json(
        { error: "Required non-empty 'cobsv' array for PATCH /lotecobv/{id}." },
        400
      );
    }
    try {
      const res = await bacenPix.updateCobVBatch({
        tenantId,
        batchId: c.req.param("id"),
        descricao: body.descricao ?? "",
        cobsv: body.cobsv,
      });
      return c.json(res, 202);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_lotecobv_patch_failed");
    }
  });

  app.get("/_sidecar/pix/lotecobv/:id", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.getCobVBatch(tenantId, c.req.param("id"));
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_lotecobv_get_failed");
    }
  });

  app.get("/_sidecar/pix/med", async (c) => {
    const tenantId = resolveTenantId(c);
    try {
      const res = await bacenPix.listMedDisputes({
        tenantId,
        inicio: c.req.query("inicio"),
        fim: c.req.query("fim"),
        limit: Number(c.req.query("limit") ?? 50),
      });
      return c.json(res, 200);
    } catch (err) {
      return handleBacenPixApiError(c, err, "pix_med_list_failed");
    }
  });

  app.post("/_sidecar/pix/sandbox/simulate-med", async (c) => {
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      txid?: string;
      endToEndId?: string;
      valor?: number;
      natureza?: "MED_FRAUDE" | "MED_OPERACIONAL" | "MED_PIX_AUTOMATICO";
      motivo?: string;
    };
    try {
      const res = await bacenPix.simulateSandboxMedAlert({
        tenantId,
        txid: body.txid,
        endToEndId: body.endToEndId,
        valor: body.valor,
        natureza: body.natureza,
        motivo: body.motivo,
      });
      return c.json(res, 200);
    } catch (err) {
      return c.json({ error: "pix_sandbox_med_failed", message: errorMessage(err) }, 400);
    }
  });

  // --- Compliance / LGPD Privacy Endpoints (Strictly Admin-Only: SIDECAR_ADMIN_KEY) ---
  app.post("/_sidecar/privacy/anonymize", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      tenantId?: string;
      documento?: string;
      email?: string;
      phone?: string;
      actor?: string;
      reason?: string;
    } | null;

    if (!body || typeof body !== "object") {
      return c.json(
        {
          error: "invalid_request",
          message: "Provide a JSON body with at least one of 'documento', 'email', or 'phone'.",
        },
        400
      );
    }

    const tenantId = sanitizeTenant(body.tenantId ?? resolveTenantId(c));
    try {
      const result = await store.anonymizeCustomerPii({
        tenantId,
        documento: typeof body.documento === "string" ? body.documento : undefined,
        email: typeof body.email === "string" ? body.email : undefined,
        phone: typeof body.phone === "string" ? body.phone : undefined,
        actor: typeof body.actor === "string" ? body.actor : "admin",
        reason: typeof body.reason === "string" ? body.reason : "lgpd_dsar",
      });
      return c.json(result, 200);
    } catch (err) {
      return c.json(
        { error: "privacy_anonymize_invalid", message: errorMessage(err) },
        400
      );
    }
  });

  app.post("/_sidecar/privacy/prune", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      tenantId?: string;
      retentionDaysWebhooks?: number;
      retentionDaysWhatsapp?: number;
      retentionDaysOpenbot?: number;
      dryRun?: boolean;
      actor?: string;
    };

    const webhooksDays =
      typeof body.retentionDaysWebhooks === "number" && Number.isFinite(body.retentionDaysWebhooks)
        ? Math.max(0, Math.trunc(body.retentionDaysWebhooks))
        : config.retentionDaysWebhooks;
    const whatsappDays =
      typeof body.retentionDaysWhatsapp === "number" && Number.isFinite(body.retentionDaysWhatsapp)
        ? Math.max(0, Math.trunc(body.retentionDaysWhatsapp))
        : config.retentionDaysWhatsapp;
    const openbotDays =
      typeof body.retentionDaysOpenbot === "number" && Number.isFinite(body.retentionDaysOpenbot)
        ? Math.max(0, Math.trunc(body.retentionDaysOpenbot))
        : config.retentionDaysOpenbot;

    const result = await store.pruneRetentionData({
      tenantId: typeof body.tenantId === "string" && body.tenantId.trim() ? sanitizeTenant(body.tenantId) : undefined,
      retentionDaysWebhooks: webhooksDays,
      retentionDaysWhatsapp: whatsappDays,
      retentionDaysOpenbot: openbotDays,
      dryRun: body.dryRun === true,
      actor: typeof body.actor === "string" ? body.actor : "admin",
    });
    return c.json(result, 200);
  });

  app.get("/_sidecar/privacy/audit", async (c) => {
    const tenantQuery = c.req.query("tenant");
    const actionQuery = c.req.query("action");
    const action =
      actionQuery === "anonymize" || actionQuery === "retention_prune"
        ? actionQuery
        : undefined;
    const limit = clampInt(c.req.query("limit"), 100, 1, 500);
    const entries = await store.listPrivacyAudit({
      tenantId: tenantQuery ? sanitizeTenant(tenantQuery) : undefined,
      action,
      limit,
    });
    return c.json(
      {
        mcpMaskPii: config.mcpMaskPii,
        retentionDays: {
          webhooks: config.retentionDaysWebhooks,
          whatsapp: config.retentionDaysWhatsapp,
          openbot: config.retentionDaysOpenbot,
        },
        count: entries.length,
        entries: entries.map((e) => ({
          ...e,
          summary: safeJsonParse(e.summaryJson, {}),
        })),
      },
      200
    );
  });

  // --- Automated Homologation Endpoint ---
  app.post("/_sidecar/homologate/run", async (c) => {
    const tenantId = resolveTenantId(c);
    if (sandbox) sandbox.resetHomologation();
    const report = await runHomologationFlow(proxy, tenantId, {
      rateLimitRps: config.rateLimitRps,
    });
    return c.json(report, report.success ? 200 : 502);
  });

  // --- Sandbox Utilities (enabled only in sandbox mode) ---
  app.post("/_sidecar/sandbox/emit-webhook", async (c) => {
    if (!sandbox && !contaAzulSandbox) {
      return c.json(
        { error: "Sandbox utilities are only available when GATEWAY_MODE=sandbox." },
        404
      );
    }
    const tenantId = resolveTenantId(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      event?: string;
      tipo?: string;
      eventId?: string;
      idEmpresa?: number;
      includePreviousSecret?: boolean;
      data?: Record<string, unknown>;
      dados?: Record<string, unknown>;
    };

    if (contaAzulSandbox) {
      const tipo = body.tipo ?? body.event ?? "parcela.atualizada";
      const dados = body.dados ?? body.data ?? {
        id: "3c9f2a71-5b4e-4d8a-9f1c-2e7b6a0d4c58",
        versao: 1,
        status: "PENDENTE",
        valor_pago: 400,
        nao_pago: 538.9,
        data_vencimento: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
        valor_composicao: { valor_bruto: 938.9, valor_liquido: 938.9 },
      };
      const signed = contaAzulSandbox.createSignedWebhook({
        tipo,
        idNotificacao: body.eventId,
        idEmpresa: body.idEmpresa,
        includePreviousSecret: body.includePreviousSecret,
        dados,
      });
      const result = await webhookHub.ingestContaAzul({
        tenantId,
        rawBody: signed.rawBody,
        signatureHeader: signed.signatureHeader,
        eventIdHeader: signed.eventIdHeader,
      });
      return c.json({
        simulated: true,
        provider: "conta-azul-v2",
        signatureHeader: signed.signatureHeader,
        eventIdHeader: signed.eventIdHeader,
        result,
      });
    }

    const event = body.event ?? "stock.updated";
    const data = body.data ?? {
      produto: { id: 1001 },
      saldoFisicoTotal: 5,
    };

    const signed = sandbox!.createSignedWebhook({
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

  // --- Transparent ERP Reverse Proxy (/v3/*, /Api/v3/*, /public-api/v3/* and Conta Azul /v1/*) ---
  const handleProxy = async (c: Context) => {
    const tenantId = resolveTenantId(c);
    const url = new URL(c.req.url);
    const strippedPath = url.pathname.startsWith("/v1/")
      ? url.pathname
      : url.pathname.replace(/^\/(?:Api\/|public-api\/)?v3/i, "") || "/";
    const pathWithQuery = `${strippedPath}${url.search}`;

    const rawHeaders: Record<string, string> = {};
    c.req.raw.headers.forEach((value, key) => {
      rawHeaders[key.toLowerCase()] = value;
    });

    const bypassCache =
      rawHeaders["x-bypass-cache"] === "true" ||
      rawHeaders["cache-control"]?.includes("no-cache") === true;

    const method = c.req.method.toUpperCase();
    const reqContentType = rawHeaders["content-type"] ?? "";
    const isBinaryReq = isBinaryContentType(reqContentType);
    const maxBytes = reqContentType.toLowerCase().startsWith("multipart/")
      ? config.maxMultipartBodyBytes
      : config.maxRequestBodyBytes;

    let body: string | Uint8Array | undefined;
    let bodyBytesLength = 0;
    if (method !== "GET" && method !== "HEAD") {
      if (isBinaryReq) {
        const rawBytes = new Uint8Array(await c.req.arrayBuffer());
        body = rawBytes;
        bodyBytesLength = rawBytes.byteLength;
      } else {
        const textBody = await c.req.text();
        body = textBody;
        bodyBytesLength = Buffer.byteLength(textBody, "utf8");
      }
    }

    if (body !== undefined && bodyBytesLength > maxBytes) {
      return c.json(
        {
          error: "payload_too_large",
          message: `Request body exceeds maximum allowed size of ${maxBytes} bytes.`,
          maxBytes,
          requestId: c.get("requestId"),
        },
        413
      );
    }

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

      if (result.bodyBytes) {
        return new Response(Buffer.from(result.bodyBytes), {
          status,
          headers: result.headers,
        });
      }

      return c.body(result.body, status, result.headers);
    } catch (err) {
      if (err instanceof BlingDateRangeError) {
        return c.json(err.toBlingErrorResponse(), 400);
      }
      if (err instanceof ContaAzulDateRangeError) {
        return c.json(err.toContaAzulErrorResponse(), 400);
      }
      if (err instanceof OlistDateRangeError) {
        return c.json(err.toOlistErrorResponse(), 400);
      }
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
      if (err instanceof UpstreamTimeoutError) {
        return c.json(
          {
            error: "gateway_timeout",
            message: err.message,
            timeoutMs: err.timeoutMs,
            requestId: c.get("requestId"),
          },
          504
        );
      }
      return c.json(
        {
          error: "proxy_error",
          message: errorMessage(err),
          requestId: c.get("requestId"),
        },
        502
      );
    }
  };

  app.all("/v1/*", handleProxy);
  app.all("/v3/*", handleProxy);
  app.all("/Api/v3/*", handleProxy);
  app.all("/public-api/v3/*", handleProxy);

  let retentionTimer: NodeJS.Timeout | null = null;
  const hasRetentionPolicy =
    config.retentionDaysWebhooks > 0 ||
    config.retentionDaysWhatsapp > 0 ||
    config.retentionDaysOpenbot > 0;
  if (config.retentionPruneIntervalHours > 0 && hasRetentionPolicy) {
    const intervalMs = config.retentionPruneIntervalHours * 3_600_000;
    retentionTimer = setInterval(() => {
      void Promise.resolve(
        store.pruneRetentionData({
          retentionDaysWebhooks: config.retentionDaysWebhooks,
          retentionDaysWhatsapp: config.retentionDaysWhatsapp,
          retentionDaysOpenbot: config.retentionDaysOpenbot,
          actor: "scheduler",
        })
      ).catch(() => {});
    }, intervalMs);
    retentionTimer.unref();
  }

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
    rtc,
    mercadoPago,
    mercadoLivre,
    evolution,
    contaAzul,
    olist,
    openbot,
    agentesChat,
    bacenPix,
    mcp,
    sandbox,
    olistSandbox,
    contaAzulSandbox,
    beginDrain() {
      draining = true;
    },
    isDraining() {
      return draining;
    },
    async init() {
      await store.init();
    },
    async close() {
      draining = true;
      if (retentionTimer) {
        clearInterval(retentionTimer);
        retentionTimer = null;
      }
      syncEngine.stopSchedule();
      oauth.stopKeepAlive();
      await webhookHub.flushPendingFanouts();
      await mercadoLivre.flushPendingHydrations();
      await openbot.flushPendingForwards();
      await agentesChat.flushPendingForwards();
      bacenPix.close();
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

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function sanitizeTenant(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "default";
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderOAuthCallbackHtml(params: {
  ok: boolean;
  providerLabel?: string;
  tenantId?: string;
  companyId?: string | null;
  expiresAtIso?: string;
  message?: string;
}): string {
  const provider = params.providerLabel ?? "ERP";
  const title = params.ok
    ? "Autorizacao concluida com sucesso"
    : "Nao foi possivel concluir a autorizacao";
  const accent = params.ok ? "#34d399" : "#f87171";
  const details = params.ok
    ? `<p>A conta <strong>${escapeHtml(provider)}</strong> foi conectada ao <strong>ERP Sidecar</strong> com renovacao automatica de token (Single-Flight Lock).</p>
       <ul>
         <li><strong>Tenant:</strong> <code>${escapeHtml(params.tenantId ?? "default")}</code></li>
         ${params.companyId ? `<li><strong>Account / Company ID (Webhooks):</strong> <code>${escapeHtml(params.companyId)}</code></li>` : ""}
         <li><strong>Access Token valido ate:</strong> <code>${escapeHtml(params.expiresAtIso ?? "")}</code></li>
       </ul>`
    : `<p>${escapeHtml(params.message ?? "Erro desconhecido no fluxo OAuth 2.0.")}</p>
       <p>Tente iniciar a autorizacao novamente a partir do aplicativo ou verifique as credenciais configuradas.</p>`;

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ERP Sidecar — ${title}</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0b1020; color:#e6edf7; display:grid; place-items:center; min-height:100vh; padding:20px; }
    .card { max-width:540px; width:100%; background:#121a2f; border:1px solid #26355a; border-radius:14px; padding:28px; box-shadow:0 20px 50px rgba(0,0,0,.35); }
    h1 { margin:0 0 12px; font-size:1.3rem; color:${accent}; }
    p, li { color:#cbd5e1; line-height:1.55; font-size:0.95rem; }
    code { background:#0b1020; padding:2px 6px; border-radius:6px; font-family:monospace; color:#38bdf8; }
    a.btn { display:inline-block; margin-top:14px; padding:9px 16px; border-radius:8px; background:#0284c7; color:#fff; text-decoration:none; font-weight:600; }
    footer { margin-top:20px; padding-top:12px; border-top:1px solid #26355a; font-size:0.75rem; color:#93a4c3; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${title}</h1>
    ${details}
    <a class="btn" href="/_sidecar/ui">Abrir Dashboard ERP Sidecar</a>
    <footer>Projeto independente, open source (MIT) e nao oficial. Bling: LWSA S/A (CNPJ 02.351.877/0011-24). Olist/Tiny: Olist Servicos Digitais LTDA (CNPJ 18.552.346/0001-68). Conta Azul: Conta Azul Software Ltda. (CNPJ 05.206.246/0001-38). Mercado Livre: Ebazar.com.br Ltda. (CNPJ 03.007.331/0001-41).</footer>
  </main>
</body>
</html>`;
}
