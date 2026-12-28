import { z } from "zod";
import {
  blingV3Preset,
  contaAzulV2Preset,
  olistV3Preset,
} from "./providers/index.js";

export type ErpProviderId = "bling-v3" | "olist-v3" | "conta-azul-v2";

const numberFromEnv = (fallback: number) =>
  z.preprocess((val) => {
    if (val === undefined || val === null || val === "") return fallback;
    const parsed = Number(val);
    return Number.isNaN(parsed) ? val : parsed;
  }, z.number());

const booleanFromEnv = (fallback: boolean | undefined) =>
  z.preprocess((val) => {
    if (val === undefined || val === null || val === "") return fallback;
    if (typeof val === "boolean") return val;
    if (val === "true" || val === "1") return true;
    if (val === "false" || val === "0") return false;
    return val;
  }, z.boolean().optional());

const configSchema = z.object({
  erpProvider: z.enum(["bling-v3", "olist-v3", "conta-azul-v2"]).default("bling-v3"),
  gatewayMode: z.enum(["sandbox", "live"]).default("sandbox"),
  host: z.string().min(1).default("0.0.0.0"),
  port: numberFromEnv(8080).pipe(z.number().int().min(1).max(65535)),

  storageDriver: z.enum(["sqlite", "postgres"]).default("sqlite"),
  databasePath: z.string().min(1).default("./data/erp-sidecar.db"),
  databaseUrl: z.string().url().optional(),
  databaseSsl: booleanFromEnv(undefined),
  databaseSslRejectUnauthorized: booleanFromEnv(undefined),
  databasePoolMax: numberFromEnv(10).pipe(z.number().int().min(1).max(100)),
  databaseStatementTimeoutMs: numberFromEnv(30000).pipe(
    z.number().int().min(1000).max(300000)
  ),

  blingClientId: z.string().min(1).default("sandbox-client-id"),
  blingClientSecret: z.string().min(1).default("sandbox-client-secret"),
  blingRedirectUri: z
    .string()
    .url()
    .default("http://localhost:8080/_sidecar/oauth/callback"),
  blingUpstreamBaseUrl: z
    .string()
    .url()
    .default("https://api.bling.com.br/Api/v3"),
  blingAuthorizeUrl: z
    .string()
    .url()
    .default("https://www.bling.com.br/Api/v3/oauth/authorize"),
  oauthTokenUrl: z.string().url().default("https://api.bling.com.br/Api/v3/oauth/token"),
  blingEnableJwt: z.boolean().default(true),
  olistWebhookToken: z.string().optional(),
  tenantOAuthCredentials: z
    .record(
      z.string().min(1),
      z.object({
        clientId: z.string().min(1),
        clientSecret: z.string().min(1),
        redirectUri: z.string().url().optional(),
      })
    )
    .default({}),
  oauthKeepAliveEnabled: z.boolean().default(false),
  oauthKeepAliveIntervalMinutes: numberFromEnv(180).pipe(z.number().int().min(1).max(1440)),
  proxyMaxRetryAfterSec: numberFromEnv(10).pipe(z.number().int().min(1).max(300)),
  rateLimitPerMinute: numberFromEnv(0).pipe(z.number().int().min(0).max(10000)),
  contaAzulWebhookSecret: z
    .string()
    .min(1)
    .default("whsec_sandbox_contaazul_secret_key_for_local_testing"),
  contaAzulWebhookPreviousSecret: z.string().optional(),
  contaAzulWebhookMaxAgeSec: numberFromEnv(300).pipe(z.number().int().min(0)),

  // Optional Receita Federal RTC (Reforma Tributaria do Consumo - MIT) calculator services
  rtcRegularUrl: z.string().url().optional(),
  rtcSimplesUrl: z.string().url().optional(),
  rtcDanfseUrl: z.string().url().optional(),
  rtcTimeoutMs: numberFromEnv(10000).pipe(z.number().int().positive()),

  // Optional Mercado Pago Payments / PIX / Reconciliation integration
  mercadoPagoAccessToken: z.string().optional(),
  mercadoPagoWebhookSecret: z.string().min(1).default("sandbox-mp-webhook-secret"),
  mercadoPagoBaseUrl: z.string().url().default("https://api.mercadopago.com"),
  mercadoPagoWebhookMaxAgeSec: numberFromEnv(0).pipe(z.number().int().min(0)),

  // Optional Mercado Livre Marketplace integration (OAuth 2.0 + PKCE S256, <500ms webhooks, stock drift & questions)
  mlClientId: z.string().optional(),
  mlClientSecret: z.string().optional(),
  mlRedirectUri: z
    .string()
    .url()
    .default("http://localhost:8080/_sidecar/mercadolivre/oauth/callback"),
  mlBaseUrl: z.string().url().default("https://api.mercadolibre.com"),
  mlAuthorizeUrl: z
    .string()
    .url()
    .default("https://auth.mercadolivre.com.br/authorization"),
  mlWebhookToken: z.string().optional(),
  mlAsyncWebhookHydration: z.boolean().default(true),

  // Optional Evolution API (WhatsApp v2) integration (docs.evolutionfoundation.com.br)
  evolutionBaseUrl: z.string().url().optional(),
  evolutionApiKey: z.string().optional(),
  evolutionInstance: z.string().min(1).default("erp-sidecar"),
  evolutionWebhookToken: z.string().optional(),
  evolutionAutoReplyAssist: z.boolean().default(true),
  evolutionAlertNumber: z.string().optional(),
  evolutionMinDelayMs: numberFromEnv(1200).pipe(z.number().int().min(0).max(30000)),
  evolutionDefaultCountryCode: z.string().min(1).max(4).default("55"),

  // Optional OpenBot Webhook Routine & MCP integration (github.com/openbot-hub/openbot)
  openbotWebhookUrl: z.string().url().optional(),
  openbotWebhookSecret: z.string().optional(),
  openbotAuthMode: z.enum(["hmac", "standard-webhooks", "bearer"]).default("hmac"),
  openbotAutoForward: z.boolean().default(true),
  openbotEventPrefix: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/)
    .default("erp"),
  openbotMaxAttempts: numberFromEnv(3).pipe(z.number().int().min(1).max(6)),
  openbotTimeoutMs: numberFromEnv(5000).pipe(z.number().int().min(500).max(30000)),
  openbotRetryBaseDelayMs: numberFromEnv(400).pipe(z.number().int().min(0).max(30000)),

  // Optional agentes.chat Routine Hook & Custom MCP Connector integration (github.com/agentes-chat/agentes-chat)
  agentesChatWebhookUrl: z.string().url().optional(),
  agentesChatWebhookSecret: z.string().optional(),
  agentesChatAutoForward: z.boolean().default(true),
  agentesChatEventPrefix: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/)
    .default("erp"),
  agentesChatGroupBy: z
    .string()
    .regex(/^[a-zA-Z0-9_.-]{1,200}$/)
    .default("tenantId"),
  agentesChatMaxAttempts: numberFromEnv(3).pipe(z.number().int().min(1).max(6)),
  agentesChatTimeoutMs: numberFromEnv(5000).pipe(z.number().int().min(500).max(30000)),
  agentesChatRetryBaseDelayMs: numberFromEnv(400).pipe(z.number().int().min(0).max(30000)),

  // Optional Bacen Pix API v2.11.0 (multi-PSP mTLS + OAuth2 client_credentials + Tax Split)
  pixPsp: z.string().min(1).default("generic-bacen"),
  pixBaseUrl: z.string().url().optional(),
  pixOauthTokenUrl: z.string().url().optional(),
  pixClientId: z.string().optional(),
  pixClientSecret: z.string().optional(),
  pixDefaultKey: z.string().optional(),
  pixMerchantName: z.string().min(1).default("ERP SIDECAR"),
  pixMerchantCity: z.string().min(1).default("SAO PAULO"),
  pixCertPath: z.string().optional(),
  pixKeyPath: z.string().optional(),
  pixPfxPath: z.string().optional(),
  pixPfxPassphrase: z.string().optional(),
  pixCaPath: z.string().optional(),
  pixCertPemBase64: z.string().optional(),
  pixKeyPemBase64: z.string().optional(),
  pixPfxBase64: z.string().optional(),
  pixBbDevAppKey: z.string().optional(),
  pixWebhookToken: z.string().optional(),
  pixTimeoutMs: numberFromEnv(10000).pipe(z.number().int().min(500).max(60000)),

  adminKey: z.string().min(1).optional(),
  tenantApiKeys: z.record(z.string().min(1), z.string().min(1)).default({}),
  allowedTenants: z.array(z.string().min(1)).default([]),
  allowUnauthenticatedLive: z.boolean().default(false),
  encryptionKey: z.string().min(1).optional(),

  // MCP Human-in-the-Loop write approval gate
  mcpRequireApprovalForWrites: z.boolean().default(false),
  mcpApprovalTtlSec: numberFromEnv(900).pipe(z.number().int().min(1).max(86400)),
  mcpApprovalMinBrl: numberFromEnv(0).pipe(z.number().min(0)),

  // LGPD / Privacy (retention TTLs & MCP PII minimization mode)
  retentionDaysWebhooks: numberFromEnv(0).pipe(z.number().int().min(0).max(3650)),
  retentionDaysWhatsapp: numberFromEnv(0).pipe(z.number().int().min(0).max(3650)),
  retentionDaysOpenbot: numberFromEnv(0).pipe(z.number().int().min(0).max(3650)),
  retentionPruneIntervalHours: numberFromEnv(0).pipe(z.number().int().min(0).max(720)),
  mcpMaskPii: z.boolean().default(false),

  rateLimitRps: numberFromEnv(2.5).pipe(z.number().positive().max(100)),
  rateLimitDaily: numberFromEnv(120000).pipe(z.number().int().positive()),
  rateLimitAuthPerMin: numberFromEnv(10).pipe(z.number().int().positive().max(60)),
  circuitBreakerErrorThreshold: numberFromEnv(40).pipe(z.number().int().positive()),
  circuitBreakerWindowMs: numberFromEnv(10000).pipe(z.number().int().positive()),
  circuitBreakerCooldownMs: numberFromEnv(30000).pipe(z.number().int().positive()),

  cacheGetTtlSeconds: numberFromEnv(60).pipe(z.number().int().min(0)),
  cacheMaxEntries: numberFromEnv(2000).pipe(z.number().int().positive()),

  webhookFanoutTargets: z.array(z.string().url()).default([]),
  webhookFanoutTimeoutMs: numberFromEnv(8000).pipe(z.number().int().positive()),
  webhookFanoutMaxAttempts: numberFromEnv(3).pipe(z.number().int().min(1).max(10)),
  webhookAsyncFanout: z.boolean().default(true),

  validateDateRangeLimit: z.boolean().default(true),

  syncIntervalMinutes: numberFromEnv(0).pipe(z.number().int().min(0)),
  sandboxRateLimitRps: numberFromEnv(3).pipe(z.number().positive().max(1000)),

  // Enterprise runtime hardening controls
  upstreamTimeoutMs: numberFromEnv(30000).pipe(z.number().int().min(1000).max(120000)),
  maxRequestBodyBytes: numberFromEnv(1_048_576).pipe(
    z.number().int().min(1024).max(20_971_520)
  ),
  maxMultipartBodyBytes: numberFromEnv(10_485_760).pipe(
    z.number().int().min(1024).max(52_428_800)
  ),
  shutdownTimeoutMs: numberFromEnv(15000).pipe(z.number().int().min(1000).max(120000)),
  logFormat: z.enum(["json", "pretty", "silent"]).default("json"),
  logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type SidecarConfig = z.infer<typeof configSchema>;

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  overrides: Partial<SidecarConfig> = {}
): SidecarConfig {
  const fanoutRaw = env.WEBHOOK_FANOUT_TARGETS ?? "";
  const fanoutList = fanoutRaw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  const allowedTenantsRaw = env.SIDECAR_ALLOWED_TENANTS ?? "";
  const allowedTenantsList = allowedTenantsRaw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  let parsedTenantApiKeys: Record<string, string> = {};
  if (env.SIDECAR_TENANT_KEYS) {
    try {
      const candidate = JSON.parse(env.SIDECAR_TENANT_KEYS) as unknown;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        for (const [k, v] of Object.entries(candidate as Record<string, unknown>)) {
          if (typeof v === "string" && k.trim().length > 0 && v.trim().length > 0) {
            parsedTenantApiKeys[k.trim()] = v.trim();
          }
        }
      }
    } catch {
      throw new Error("SIDECAR_TENANT_KEYS must be a valid JSON object mapping tenantId to API key.");
    }
  }

  let parsedTenantOAuthCredentials: Record<
    string,
    { clientId: string; clientSecret: string; redirectUri?: string }
  > = {};
  const rawTenantCreds = env.ERP_TENANT_CREDENTIALS ?? env.OLIST_TENANT_CREDENTIALS;
  if (rawTenantCreds) {
    try {
      const candidate = JSON.parse(rawTenantCreds) as unknown;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        for (const [k, v] of Object.entries(candidate as Record<string, unknown>)) {
          if (v && typeof v === "object" && !Array.isArray(v)) {
            const obj = v as Record<string, unknown>;
            if (
              typeof obj.clientId === "string" &&
              obj.clientId.trim() &&
              typeof obj.clientSecret === "string" &&
              obj.clientSecret.trim()
            ) {
              parsedTenantOAuthCredentials[k.trim()] = {
                clientId: obj.clientId.trim(),
                clientSecret: obj.clientSecret.trim(),
                ...(typeof obj.redirectUri === "string" && obj.redirectUri.trim()
                  ? { redirectUri: obj.redirectUri.trim() }
                  : {}),
              };
            }
          }
        }
      }
    } catch {
      throw new Error(
        "ERP_TENANT_CREDENTIALS / OLIST_TENANT_CREDENTIALS must be a valid JSON object mapping tenantId to { clientId, clientSecret, redirectUri? }."
      );
    }
  }

  const resolvedProvider = (overrides.erpProvider ??
    env.ERP_PROVIDER ??
    "bling-v3") as ErpProviderId;
  const preset =
    resolvedProvider === "olist-v3"
      ? olistV3Preset
      : resolvedProvider === "conta-azul-v2"
        ? contaAzulV2Preset
        : blingV3Preset;

  const resolvedDatabaseUrl =
    overrides.databaseUrl !== undefined
      ? overrides.databaseUrl
      : env.DATABASE_URL || undefined;

  const resolvedStorageDriver =
    overrides.storageDriver ??
    (env.STORAGE_DRIVER as "sqlite" | "postgres" | undefined) ??
    (resolvedDatabaseUrl ? "postgres" : "sqlite");

  const resolvedClientId =
    overrides.blingClientId ??
    env.ERP_CLIENT_ID ??
    (resolvedProvider === "olist-v3"
      ? env.OLIST_CLIENT_ID
      : resolvedProvider === "conta-azul-v2"
        ? env.CONTAAZUL_CLIENT_ID
        : undefined) ??
    env.BLING_CLIENT_ID ??
    "sandbox-client-id";

  const resolvedClientSecret =
    overrides.blingClientSecret ??
    env.ERP_CLIENT_SECRET ??
    (resolvedProvider === "olist-v3"
      ? env.OLIST_CLIENT_SECRET
      : resolvedProvider === "conta-azul-v2"
        ? env.CONTAAZUL_CLIENT_SECRET
        : undefined) ??
    env.BLING_CLIENT_SECRET ??
    "sandbox-client-secret";

  const resolvedRedirectUri =
    overrides.blingRedirectUri ??
    env.ERP_REDIRECT_URI ??
    (resolvedProvider === "olist-v3"
      ? env.OLIST_REDIRECT_URI
      : resolvedProvider === "conta-azul-v2"
        ? env.CONTAAZUL_REDIRECT_URI
        : undefined) ??
    env.BLING_REDIRECT_URI ??
    "http://localhost:8080/_sidecar/oauth/callback";

  const resolvedUpstreamBaseUrl =
    overrides.blingUpstreamBaseUrl ??
    env.ERP_UPSTREAM_BASE_URL ??
    (resolvedProvider === "olist-v3"
      ? env.OLIST_UPSTREAM_BASE_URL
      : resolvedProvider === "conta-azul-v2"
        ? env.CONTAAZUL_UPSTREAM_BASE_URL
        : env.BLING_UPSTREAM_BASE_URL) ??
    preset.upstreamBaseUrl;

  const resolvedAuthorizeUrl =
    overrides.blingAuthorizeUrl ??
    env.ERP_AUTHORIZE_URL ??
    (resolvedProvider === "olist-v3"
      ? env.OLIST_AUTHORIZE_URL
      : resolvedProvider === "conta-azul-v2"
        ? env.CONTAAZUL_AUTHORIZE_URL
        : env.BLING_AUTHORIZE_URL) ??
    preset.oauthAuthorizeUrl;

  const resolvedTokenUrl =
    overrides.oauthTokenUrl ??
    env.ERP_TOKEN_URL ??
    (resolvedProvider === "olist-v3"
      ? env.OLIST_TOKEN_URL
      : resolvedProvider === "conta-azul-v2"
        ? env.CONTAAZUL_TOKEN_URL
        : undefined) ??
    preset.oauthTokenUrl;

  const raw = {
    erpProvider: resolvedProvider,
    gatewayMode: overrides.gatewayMode ?? env.GATEWAY_MODE ?? "sandbox",
    host: overrides.host ?? env.HOST ?? "0.0.0.0",
    port: overrides.port ?? env.PORT,

    storageDriver: resolvedStorageDriver,
    databasePath: overrides.databasePath ?? env.DATABASE_PATH ?? "./data/erp-sidecar.db",
    databaseUrl: resolvedDatabaseUrl,
    databaseSsl: overrides.databaseSsl ?? env.DATABASE_SSL,
    databaseSslRejectUnauthorized:
      overrides.databaseSslRejectUnauthorized ?? env.DATABASE_SSL_REJECT_UNAUTHORIZED,
    databasePoolMax: overrides.databasePoolMax ?? env.DATABASE_POOL_MAX,
    databaseStatementTimeoutMs:
      overrides.databaseStatementTimeoutMs ?? env.DATABASE_STATEMENT_TIMEOUT_MS,

    blingClientId: resolvedClientId,
    blingClientSecret: resolvedClientSecret,
    blingRedirectUri: resolvedRedirectUri,
    blingUpstreamBaseUrl: resolvedUpstreamBaseUrl,
    blingAuthorizeUrl: resolvedAuthorizeUrl,
    oauthTokenUrl: resolvedTokenUrl,
    blingEnableJwt:
      overrides.blingEnableJwt ??
      (env.BLING_ENABLE_JWT !== undefined
        ? env.BLING_ENABLE_JWT !== "false" && env.BLING_ENABLE_JWT !== "0"
        : true),
    olistWebhookToken:
      overrides.olistWebhookToken !== undefined
        ? overrides.olistWebhookToken
        : env.OLIST_WEBHOOK_TOKEN || undefined,
    tenantOAuthCredentials: overrides.tenantOAuthCredentials ?? parsedTenantOAuthCredentials,
    oauthKeepAliveEnabled:
      overrides.oauthKeepAliveEnabled ??
      (env.OAUTH_KEEPALIVE_ENABLED === "true" || env.OAUTH_KEEPALIVE_ENABLED === "1"),
    oauthKeepAliveIntervalMinutes:
      overrides.oauthKeepAliveIntervalMinutes ?? env.OAUTH_KEEPALIVE_INTERVAL_MINUTES,
    proxyMaxRetryAfterSec: overrides.proxyMaxRetryAfterSec ?? env.PROXY_MAX_RETRY_AFTER_SEC,
    rateLimitPerMinute:
      overrides.rateLimitPerMinute ??
      env.RATE_LIMIT_PER_MINUTE ??
      (resolvedProvider === "conta-azul-v2" ? 600 : 0),
    contaAzulWebhookSecret:
      overrides.contaAzulWebhookSecret ??
      env.CONTAAZUL_WEBHOOK_SECRET ??
      "whsec_sandbox_contaazul_secret_key_for_local_testing",
    contaAzulWebhookPreviousSecret:
      overrides.contaAzulWebhookPreviousSecret !== undefined
        ? overrides.contaAzulWebhookPreviousSecret
        : env.CONTAAZUL_WEBHOOK_PREVIOUS_SECRET || undefined,
    contaAzulWebhookMaxAgeSec:
      overrides.contaAzulWebhookMaxAgeSec ?? env.CONTAAZUL_WEBHOOK_MAX_AGE_SEC,

    rtcRegularUrl:
      overrides.rtcRegularUrl !== undefined
        ? overrides.rtcRegularUrl
        : env.RTC_REGULAR_URL || undefined,
    rtcSimplesUrl:
      overrides.rtcSimplesUrl !== undefined
        ? overrides.rtcSimplesUrl
        : env.RTC_SIMPLES_URL || undefined,
    rtcDanfseUrl:
      overrides.rtcDanfseUrl !== undefined
        ? overrides.rtcDanfseUrl
        : env.RTC_DANFSE_URL || undefined,
    rtcTimeoutMs: overrides.rtcTimeoutMs ?? env.RTC_TIMEOUT_MS,

    mercadoPagoAccessToken:
      overrides.mercadoPagoAccessToken !== undefined
        ? overrides.mercadoPagoAccessToken
        : env.MERCADOPAGO_ACCESS_TOKEN || undefined,
    mercadoPagoWebhookSecret:
      overrides.mercadoPagoWebhookSecret ??
      env.MERCADOPAGO_WEBHOOK_SECRET ??
      "sandbox-mp-webhook-secret",
    mercadoPagoBaseUrl:
      overrides.mercadoPagoBaseUrl ??
      env.MERCADOPAGO_BASE_URL ??
      "https://api.mercadopago.com",
    mercadoPagoWebhookMaxAgeSec:
      overrides.mercadoPagoWebhookMaxAgeSec ?? env.MERCADOPAGO_WEBHOOK_MAX_AGE_SEC,

    mlClientId:
      overrides.mlClientId !== undefined ? overrides.mlClientId : env.ML_CLIENT_ID || undefined,
    mlClientSecret:
      overrides.mlClientSecret !== undefined
        ? overrides.mlClientSecret
        : env.ML_CLIENT_SECRET || undefined,
    mlRedirectUri:
      overrides.mlRedirectUri ??
      env.ML_REDIRECT_URI ??
      "http://localhost:8080/_sidecar/mercadolivre/oauth/callback",
    mlBaseUrl: overrides.mlBaseUrl ?? env.ML_BASE_URL ?? "https://api.mercadolibre.com",
    mlAuthorizeUrl:
      overrides.mlAuthorizeUrl ??
      env.ML_AUTHORIZE_URL ??
      "https://auth.mercadolivre.com.br/authorization",
    mlWebhookToken:
      overrides.mlWebhookToken !== undefined
        ? overrides.mlWebhookToken
        : env.ML_WEBHOOK_TOKEN || undefined,
    mlAsyncWebhookHydration:
      overrides.mlAsyncWebhookHydration ??
      (env.ML_ASYNC_WEBHOOK_HYDRATION !== undefined
        ? env.ML_ASYNC_WEBHOOK_HYDRATION !== "false" && env.ML_ASYNC_WEBHOOK_HYDRATION !== "0"
        : true),

    evolutionBaseUrl:
      overrides.evolutionBaseUrl !== undefined
        ? overrides.evolutionBaseUrl
        : env.EVOLUTION_API_URL || undefined,
    evolutionApiKey:
      overrides.evolutionApiKey !== undefined
        ? overrides.evolutionApiKey
        : env.EVOLUTION_API_KEY || undefined,
    evolutionInstance:
      overrides.evolutionInstance ?? env.EVOLUTION_INSTANCE ?? "erp-sidecar",
    evolutionWebhookToken:
      overrides.evolutionWebhookToken !== undefined
        ? overrides.evolutionWebhookToken
        : env.EVOLUTION_WEBHOOK_TOKEN || undefined,
    evolutionAutoReplyAssist:
      overrides.evolutionAutoReplyAssist ??
      (env.EVOLUTION_AUTO_REPLY_ASSIST !== undefined
        ? env.EVOLUTION_AUTO_REPLY_ASSIST !== "false" && env.EVOLUTION_AUTO_REPLY_ASSIST !== "0"
        : true),
    evolutionAlertNumber:
      overrides.evolutionAlertNumber !== undefined
        ? overrides.evolutionAlertNumber
        : env.EVOLUTION_ALERT_NUMBER || undefined,
    evolutionMinDelayMs:
      overrides.evolutionMinDelayMs ?? env.EVOLUTION_MIN_DELAY_MS,
    evolutionDefaultCountryCode:
      overrides.evolutionDefaultCountryCode ??
      env.EVOLUTION_DEFAULT_COUNTRY_CODE ??
      "55",

    openbotWebhookUrl:
      overrides.openbotWebhookUrl !== undefined
        ? overrides.openbotWebhookUrl
        : env.OPENBOT_WEBHOOK_URL || undefined,
    openbotWebhookSecret:
      overrides.openbotWebhookSecret !== undefined
        ? overrides.openbotWebhookSecret
        : env.OPENBOT_WEBHOOK_SECRET || undefined,
    openbotAuthMode:
      overrides.openbotAuthMode ??
      (env.OPENBOT_AUTH_MODE as "hmac" | "standard-webhooks" | "bearer" | undefined) ??
      "hmac",
    openbotAutoForward:
      overrides.openbotAutoForward ??
      (env.OPENBOT_AUTO_FORWARD !== undefined
        ? env.OPENBOT_AUTO_FORWARD !== "false" && env.OPENBOT_AUTO_FORWARD !== "0"
        : true),
    openbotEventPrefix:
      overrides.openbotEventPrefix ?? env.OPENBOT_EVENT_PREFIX ?? "erp",
    openbotMaxAttempts: overrides.openbotMaxAttempts ?? env.OPENBOT_MAX_ATTEMPTS,
    openbotTimeoutMs: overrides.openbotTimeoutMs ?? env.OPENBOT_TIMEOUT_MS,
    openbotRetryBaseDelayMs:
      overrides.openbotRetryBaseDelayMs ?? env.OPENBOT_RETRY_BASE_DELAY_MS,

    agentesChatWebhookUrl:
      overrides.agentesChatWebhookUrl !== undefined
        ? overrides.agentesChatWebhookUrl
        : env.AGENTES_CHAT_WEBHOOK_URL || undefined,
    agentesChatWebhookSecret:
      overrides.agentesChatWebhookSecret !== undefined
        ? overrides.agentesChatWebhookSecret
        : env.AGENTES_CHAT_WEBHOOK_SECRET || undefined,
    agentesChatAutoForward:
      overrides.agentesChatAutoForward ??
      (env.AGENTES_CHAT_AUTO_FORWARD !== undefined
        ? env.AGENTES_CHAT_AUTO_FORWARD !== "false" && env.AGENTES_CHAT_AUTO_FORWARD !== "0"
        : true),
    agentesChatEventPrefix:
      overrides.agentesChatEventPrefix ?? env.AGENTES_CHAT_EVENT_PREFIX ?? "erp",
    agentesChatGroupBy:
      overrides.agentesChatGroupBy ?? env.AGENTES_CHAT_GROUP_BY ?? "tenantId",
    agentesChatMaxAttempts:
      overrides.agentesChatMaxAttempts ?? env.AGENTES_CHAT_MAX_ATTEMPTS,
    agentesChatTimeoutMs:
      overrides.agentesChatTimeoutMs ?? env.AGENTES_CHAT_TIMEOUT_MS,
    agentesChatRetryBaseDelayMs:
      overrides.agentesChatRetryBaseDelayMs ?? env.AGENTES_CHAT_RETRY_BASE_DELAY_MS,

    pixPsp: overrides.pixPsp ?? env.PIX_PSP ?? "generic-bacen",
    pixBaseUrl:
      overrides.pixBaseUrl !== undefined ? overrides.pixBaseUrl : env.PIX_BASE_URL || undefined,
    pixOauthTokenUrl:
      overrides.pixOauthTokenUrl !== undefined
        ? overrides.pixOauthTokenUrl
        : env.PIX_OAUTH_TOKEN_URL || undefined,
    pixClientId:
      overrides.pixClientId !== undefined ? overrides.pixClientId : env.PIX_CLIENT_ID || undefined,
    pixClientSecret:
      overrides.pixClientSecret !== undefined
        ? overrides.pixClientSecret
        : env.PIX_CLIENT_SECRET || undefined,
    pixDefaultKey:
      overrides.pixDefaultKey !== undefined
        ? overrides.pixDefaultKey
        : env.PIX_DEFAULT_KEY || undefined,
    pixMerchantName: overrides.pixMerchantName ?? env.PIX_MERCHANT_NAME ?? "ERP SIDECAR",
    pixMerchantCity: overrides.pixMerchantCity ?? env.PIX_MERCHANT_CITY ?? "SAO PAULO",
    pixCertPath:
      overrides.pixCertPath !== undefined ? overrides.pixCertPath : env.PIX_CERT_PATH || undefined,
    pixKeyPath:
      overrides.pixKeyPath !== undefined ? overrides.pixKeyPath : env.PIX_KEY_PATH || undefined,
    pixPfxPath:
      overrides.pixPfxPath !== undefined ? overrides.pixPfxPath : env.PIX_PFX_PATH || undefined,
    pixPfxPassphrase:
      overrides.pixPfxPassphrase !== undefined
        ? overrides.pixPfxPassphrase
        : env.PIX_PFX_PASSPHRASE || undefined,
    pixCaPath:
      overrides.pixCaPath !== undefined ? overrides.pixCaPath : env.PIX_CA_PATH || undefined,
    pixCertPemBase64:
      overrides.pixCertPemBase64 !== undefined
        ? overrides.pixCertPemBase64
        : env.PIX_CERT_PEM_BASE64 || undefined,
    pixKeyPemBase64:
      overrides.pixKeyPemBase64 !== undefined
        ? overrides.pixKeyPemBase64
        : env.PIX_KEY_PEM_BASE64 || undefined,
    pixPfxBase64:
      overrides.pixPfxBase64 !== undefined
        ? overrides.pixPfxBase64
        : env.PIX_PFX_BASE64 || undefined,
    pixBbDevAppKey:
      overrides.pixBbDevAppKey !== undefined
        ? overrides.pixBbDevAppKey
        : env.PIX_BB_DEV_APP_KEY || undefined,
    pixWebhookToken:
      overrides.pixWebhookToken !== undefined
        ? overrides.pixWebhookToken
        : env.PIX_WEBHOOK_TOKEN || undefined,
    pixTimeoutMs: overrides.pixTimeoutMs ?? env.PIX_TIMEOUT_MS,

    adminKey:
      overrides.adminKey !== undefined
        ? overrides.adminKey
        : env.SIDECAR_ADMIN_KEY || undefined,
    tenantApiKeys: overrides.tenantApiKeys ?? parsedTenantApiKeys,
    allowedTenants: overrides.allowedTenants ?? allowedTenantsList,
    allowUnauthenticatedLive:
      overrides.allowUnauthenticatedLive ??
      (env.SIDECAR_ALLOW_UNAUTHENTICATED_LIVE === "true" ||
        env.SIDECAR_ALLOW_UNAUTHENTICATED_LIVE === "1"),
    encryptionKey:
      overrides.encryptionKey !== undefined
        ? overrides.encryptionKey
        : env.SIDECAR_ENCRYPTION_KEY || undefined,

    mcpRequireApprovalForWrites:
      overrides.mcpRequireApprovalForWrites ??
      (env.SIDECAR_MCP_REQUIRE_APPROVAL_FOR_WRITES === "true" ||
        env.SIDECAR_MCP_REQUIRE_APPROVAL_FOR_WRITES === "1"),
    mcpApprovalTtlSec:
      overrides.mcpApprovalTtlSec ?? env.SIDECAR_MCP_APPROVAL_TTL_SEC,
    mcpApprovalMinBrl:
      overrides.mcpApprovalMinBrl ?? env.SIDECAR_MCP_APPROVAL_MIN_BRL,

    retentionDaysWebhooks:
      overrides.retentionDaysWebhooks ?? env.SIDECAR_RETENTION_DAYS_WEBHOOKS,
    retentionDaysWhatsapp:
      overrides.retentionDaysWhatsapp ?? env.SIDECAR_RETENTION_DAYS_WHATSAPP,
    retentionDaysOpenbot:
      overrides.retentionDaysOpenbot ?? env.SIDECAR_RETENTION_DAYS_OPENBOT,
    retentionPruneIntervalHours:
      overrides.retentionPruneIntervalHours ?? env.SIDECAR_RETENTION_PRUNE_INTERVAL_HOURS,
    mcpMaskPii:
      overrides.mcpMaskPii ??
      (env.SIDECAR_MCP_MASK_PII === "true" || env.SIDECAR_MCP_MASK_PII === "1"),

    rateLimitRps: overrides.rateLimitRps ?? env.RATE_LIMIT_RPS ?? preset.rateLimits.recommendedSafeRps,
    rateLimitDaily: overrides.rateLimitDaily ?? env.RATE_LIMIT_DAILY ?? preset.rateLimits.dailyLimit,
    rateLimitAuthPerMin:
      overrides.rateLimitAuthPerMin ??
      env.RATE_LIMIT_AUTH_PER_MIN ??
      preset.rateLimits.oauthTokenPerMinLimit,
    circuitBreakerErrorThreshold:
      overrides.circuitBreakerErrorThreshold ?? env.CIRCUIT_BREAKER_ERROR_THRESHOLD,
    circuitBreakerWindowMs:
      overrides.circuitBreakerWindowMs ?? env.CIRCUIT_BREAKER_WINDOW_MS,
    circuitBreakerCooldownMs:
      overrides.circuitBreakerCooldownMs ?? env.CIRCUIT_BREAKER_COOLDOWN_MS,

    cacheGetTtlSeconds: overrides.cacheGetTtlSeconds ?? env.CACHE_GET_TTL_SECONDS,
    cacheMaxEntries: overrides.cacheMaxEntries ?? env.CACHE_MAX_ENTRIES,

    webhookFanoutTargets: overrides.webhookFanoutTargets ?? fanoutList,
    webhookFanoutTimeoutMs:
      overrides.webhookFanoutTimeoutMs ?? env.WEBHOOK_FANOUT_TIMEOUT_MS,
    webhookFanoutMaxAttempts:
      overrides.webhookFanoutMaxAttempts ?? env.WEBHOOK_FANOUT_MAX_ATTEMPTS,
    webhookAsyncFanout:
      overrides.webhookAsyncFanout ??
      (env.WEBHOOK_ASYNC_FANOUT !== undefined
        ? env.WEBHOOK_ASYNC_FANOUT !== "false" && env.WEBHOOK_ASYNC_FANOUT !== "0"
        : true),

    validateDateRangeLimit:
      overrides.validateDateRangeLimit ??
      (env.VALIDATE_DATE_RANGE_LIMIT !== undefined
        ? env.VALIDATE_DATE_RANGE_LIMIT !== "false" &&
          env.VALIDATE_DATE_RANGE_LIMIT !== "0"
        : true),

    syncIntervalMinutes: overrides.syncIntervalMinutes ?? env.SYNC_INTERVAL_MINUTES,
    sandboxRateLimitRps:
      overrides.sandboxRateLimitRps ??
      env.SANDBOX_RATE_LIMIT_RPS ??
      preset.rateLimits.officialRps,

    upstreamTimeoutMs: overrides.upstreamTimeoutMs ?? env.UPSTREAM_TIMEOUT_MS,
    maxRequestBodyBytes: overrides.maxRequestBodyBytes ?? env.MAX_REQUEST_BODY_BYTES,
    maxMultipartBodyBytes:
      overrides.maxMultipartBodyBytes ?? env.MAX_MULTIPART_BODY_BYTES,
    shutdownTimeoutMs: overrides.shutdownTimeoutMs ?? env.SHUTDOWN_TIMEOUT_MS,
    logFormat:
      overrides.logFormat ??
      (env.LOG_FORMAT as "json" | "pretty" | "silent" | undefined) ??
      (env.NODE_ENV === "test" || env.VITEST || process.env.VITEST
        ? "silent"
        : "json"),
    logLevel: overrides.logLevel ?? env.LOG_LEVEL ?? "info",
  };

  return configSchema.parse(raw);
}
