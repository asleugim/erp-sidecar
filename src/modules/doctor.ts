import fs from "node:fs";
import path from "node:path";
import { ZodError } from "zod";
import { loadConfig, type ErpProviderId, type SidecarConfig } from "../config.js";
import { stripTrailingSlashes } from "../core/url-utils.js";
import { getPixPspPreset } from "../providers/pix-psps.js";
import { inspectMtlsCertificate } from "./bacen-pix-service.js";
import { validateAgentesChatWebhookUrl } from "./agentes-chat-service.js";
import { validateOpenBotWebhookUrl } from "./openbot-service.js";
import { isValidAgentesChatWebhookSecret } from "../storage/crypto.js";
import { PostgresStore, type PgQueryExecutor } from "../storage/postgres-store.js";
import { SqliteStore } from "../storage/sqlite-store.js";
import type { StorageAdapter, StorageHealthResult, TokenStatusSummary } from "../storage/types.js";

export type DoctorCheckStatus = "pass" | "warn" | "fail";
export type DoctorCheckCategory = "config" | "security" | "storage" | "oauth" | "integration";

export interface DoctorCheckResult {
  id: string;
  name: string;
  category: DoctorCheckCategory;
  status: DoctorCheckStatus;
  message: string;
  latencyMs?: number;
  details?: Record<string, unknown>;
}

export interface DoctorReport {
  ok: boolean;
  timestamp: string;
  mode: "sandbox" | "live" | "unknown";
  provider: ErpProviderId | "unknown";
  storageDriver: "sqlite" | "postgres" | "unknown";
  tenantId: string;
  summary: {
    pass: number;
    warn: number;
    fail: number;
  };
  checks: DoctorCheckResult[];
}

export interface DoctorFetchResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}

export type DoctorFetcher = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  }
) => Promise<DoctorFetchResponse>;

export interface DoctorOptions {
  env?: Record<string, string | undefined>;
  overrides?: Partial<SidecarConfig>;
  tenantId?: string;
  fetchImpl?: DoctorFetcher;
  now?: () => number;
  timeoutMs?: number;
  pgExecutor?: PgQueryExecutor;
  store?: StorageAdapter;
}

const EXPIRING_SOON_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_TIMEOUT_MS = 5_000;

const SECRET_ENV_KEYS = [
  "SIDECAR_ADMIN_KEY",
  "SIDECAR_ENCRYPTION_KEY",
  "SIDECAR_TENANT_KEYS",
  "ERP_CLIENT_SECRET",
  "BLING_CLIENT_SECRET",
  "OLIST_CLIENT_SECRET",
  "OLIST_WEBHOOK_TOKEN",
  "CONTAAZUL_CLIENT_SECRET",
  "CONTAAZUL_WEBHOOK_SECRET",
  "CONTAAZUL_WEBHOOK_PREVIOUS_SECRET",
  "MERCADOPAGO_ACCESS_TOKEN",
  "MERCADOPAGO_WEBHOOK_SECRET",
  "ML_CLIENT_SECRET",
  "ML_WEBHOOK_TOKEN",
  "EVOLUTION_API_KEY",
  "EVOLUTION_WEBHOOK_TOKEN",
  "OPENBOT_WEBHOOK_SECRET",
  "OPENBOT_WEBHOOK_URL",
  "AGENTES_CHAT_WEBHOOK_SECRET",
  "AGENTES_CHAT_WEBHOOK_URL",
  "PIX_CLIENT_SECRET",
  "PIX_PFX_PASSPHRASE",
  "PIX_KEY_PEM_BASE64",
  "PIX_PFX_BASE64",
  "PIX_BB_DEV_APP_KEY",
  "PIX_WEBHOOK_TOKEN",
  "DATABASE_URL",
] as const;

/**
 * Runs non-destructive diagnostics covering environment config, security hardening,
 * storage connectivity & schema health, OAuth2 token lifetimes (ERP + Mercado Livre),
 * and optional external integrations (RFB RTC, Mercado Pago, Evolution API).
 *
 * Guarantees that raw credentials, API keys, DB passwords, and OAuth2 tokens are
 * never returned in check messages, details, or formatted output.
 */
export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const overrides = options.overrides ?? {};
  const tenantId = (options.tenantId ?? "default").trim() || "default";
  const nowFn = options.now ?? (() => Date.now());
  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const fetchImpl: DoctorFetcher =
    options.fetchImpl ?? ((url, init) => fetch(url, init));

  const nowMs = nowFn();
  const timestamp = new Date(nowMs).toISOString();
  const checks: DoctorCheckResult[] = [];
  const secrets = collectRawEnvSecrets(env);

  // 1. Validate environment configuration via loadConfig()
  let config: SidecarConfig;
  try {
    config = loadConfig(env, overrides);
    addConfigSecrets(config, secrets);
    checks.push({
      id: "env.config",
      name: "Environment Configuration",
      category: "config",
      status: "pass",
      message: `Configuration valid (provider=${config.erpProvider}, mode=${config.gatewayMode}, storage=${config.storageDriver}).`,
      details: {
        provider: config.erpProvider,
        mode: config.gatewayMode,
        storageDriver: config.storageDriver,
        port: config.port,
      },
    });
  } catch (err) {
    checks.push({
      id: "env.config",
      name: "Environment Configuration",
      category: "config",
      status: "fail",
      message: formatConfigError(err, secrets),
    });
    return buildReport({
      timestamp,
      mode: "unknown",
      provider: "unknown",
      storageDriver: "unknown",
      tenantId,
      checks,
    });
  }

  // 2. Security hardening checks (especially important in GATEWAY_MODE=live)
  checks.push(...checkSecurity(config));

  // 3. Storage connectivity & schema health check
  const storageOutcome = await checkStorage(config, options, secrets);
  checks.push(storageOutcome.check);

  try {
    // 4. OAuth2 token health (ERP provider + Mercado Livre)
    if (storageOutcome.store) {
      const tokenChecks = await checkOAuthTokens(
        config,
        storageOutcome.store,
        tenantId,
        nowMs,
        secrets
      );
      checks.push(...tokenChecks);
    } else {
      checks.push({
        id: "oauth.tokens",
        name: "OAuth2 Token Health",
        category: "oauth",
        status: "warn",
        message: "Skipped OAuth2 token inspection because storage is unavailable.",
        details: { skipped: true, reason: "storage_unavailable" },
      });
    }
  } finally {
    if (storageOutcome.store && storageOutcome.owned) {
      try {
        await storageOutcome.store.close();
      } catch {
        // Ignore cleanup errors during diagnostics
      }
    }
  }

  // 5. Optional integrations (non-destructive probes only when configured)
  checks.push(...(await checkRtcIntegration(config, fetchImpl, timeoutMs, nowMs, secrets)));
  checks.push(await checkMercadoPagoIntegration(config, fetchImpl, timeoutMs, secrets));
  checks.push(await checkEvolutionIntegration(config, fetchImpl, timeoutMs, secrets));
  checks.push(checkOpenBotIntegration(config, secrets));
  checks.push(checkAgentesChatIntegration(config, secrets));
  checks.push(checkBacenPixIntegration(config, nowMs, secrets));

  return buildReport({
    timestamp,
    mode: config.gatewayMode,
    provider: config.erpProvider,
    storageDriver: config.storageDriver,
    tenantId,
    checks,
  });
}

/**
 * Formats a DoctorReport as a human-readable CLI report with [PASS]/[WARN]/[FAIL] lines.
 */
export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push("ERP Sidecar Doctor");
  lines.push(
    `  Mode: ${report.mode.toUpperCase()} | Provider: ${report.provider.toUpperCase()} | Storage: ${report.storageDriver.toUpperCase()} | Tenant: ${report.tenantId}`
  );
  lines.push(`  Timestamp: ${report.timestamp}`);
  lines.push("-----------------------------------------------------------------------");

  for (const check of report.checks) {
    const tag = check.status.toUpperCase().padEnd(4, " ");
    const latency =
      check.latencyMs !== undefined ? ` (${check.latencyMs}ms)` : "";
    lines.push(`  [${tag}] ${check.name} — ${check.message}${latency}`);
  }

  lines.push("-----------------------------------------------------------------------");
  const verdict = report.ok
    ? report.summary.warn > 0
      ? "OK (with warnings)"
      : "OK"
    : "FAILED";
  lines.push(
    `Summary: ${report.summary.pass} passed, ${report.summary.warn} warning(s), ${report.summary.fail} failed — ${verdict}`
  );

  return lines.join("\n");
}

function buildReport(params: {
  timestamp: string;
  mode: "sandbox" | "live" | "unknown";
  provider: ErpProviderId | "unknown";
  storageDriver: "sqlite" | "postgres" | "unknown";
  tenantId: string;
  checks: DoctorCheckResult[];
}): DoctorReport {
  let pass = 0;
  let warn = 0;
  let fail = 0;
  for (const check of params.checks) {
    if (check.status === "pass") pass++;
    else if (check.status === "warn") warn++;
    else fail++;
  }

  return {
    ok: fail === 0,
    timestamp: params.timestamp,
    mode: params.mode,
    provider: params.provider,
    storageDriver: params.storageDriver,
    tenantId: params.tenantId,
    summary: { pass, warn, fail },
    checks: params.checks,
  };
}

function checkSecurity(config: SidecarConfig): DoctorCheckResult[] {
  const results: DoctorCheckResult[] = [];
  const tenantKeyCount = Object.keys(config.tenantApiKeys).length;

  // Admin key check
  if (config.gatewayMode === "live") {
    if (!config.adminKey && tenantKeyCount === 0) {
      results.push({
        id: "security.admin_key",
        name: "Admin API Key (SIDECAR_ADMIN_KEY)",
        category: "security",
        status: "warn",
        message: config.allowUnauthenticatedLive
          ? "GATEWAY_MODE=live with SIDECAR_ALLOW_UNAUTHENTICATED_LIVE=true and no SIDECAR_ADMIN_KEY configured. Protected routes are exposed without API key auth."
          : "GATEWAY_MODE=live without SIDECAR_ADMIN_KEY (or SIDECAR_TENANT_KEYS). Protected routes will fail closed (HTTP 403) until configured.",
        details: {
          adminKeyConfigured: false,
          tenantApiKeyCount: 0,
          allowUnauthenticatedLive: config.allowUnauthenticatedLive,
        },
      });
    } else if (!config.adminKey) {
      results.push({
        id: "security.admin_key",
        name: "Admin API Key (SIDECAR_ADMIN_KEY)",
        category: "security",
        status: "warn",
        message: `GATEWAY_MODE=live has ${tenantKeyCount} tenant API key(s) configured, but SIDECAR_ADMIN_KEY is missing (admin-only routes such as /_sidecar/metrics and DLQ replay will be inaccessible).`,
        details: {
          adminKeyConfigured: false,
          tenantApiKeyCount: tenantKeyCount,
        },
      });
    } else {
      results.push({
        id: "security.admin_key",
        name: "Admin API Key (SIDECAR_ADMIN_KEY)",
        category: "security",
        status: "pass",
        message: "SIDECAR_ADMIN_KEY is configured for live mode protection.",
        details: {
          adminKeyConfigured: true,
          tenantApiKeyCount: tenantKeyCount,
          allowedTenantsCount: config.allowedTenants.length,
        },
      });
    }
  } else {
    results.push({
      id: "security.admin_key",
      name: "Admin API Key (SIDECAR_ADMIN_KEY)",
      category: "security",
      status: "pass",
      message: config.adminKey
        ? "SIDECAR_ADMIN_KEY is configured (sandbox mode)."
        : "Running in sandbox mode (SIDECAR_ADMIN_KEY optional).",
      details: {
        adminKeyConfigured: Boolean(config.adminKey),
        tenantApiKeyCount: tenantKeyCount,
      },
    });
  }

  // Encryption key check
  if (config.gatewayMode === "live") {
    if (!config.encryptionKey) {
      results.push({
        id: "security.encryption_key",
        name: "Token Encryption Key (SIDECAR_ENCRYPTION_KEY)",
        category: "security",
        status: "warn",
        message:
          "GATEWAY_MODE=live without SIDECAR_ENCRYPTION_KEY. OAuth2 tokens will be stored unencrypted at rest instead of AES-256-GCM.",
        details: { encryptionAtRest: false },
      });
    } else {
      results.push({
        id: "security.encryption_key",
        name: "Token Encryption Key (SIDECAR_ENCRYPTION_KEY)",
        category: "security",
        status: "pass",
        message: "SIDECAR_ENCRYPTION_KEY is configured (AES-256-GCM token encryption at rest enabled).",
        details: { encryptionAtRest: true },
      });
    }
  } else {
    results.push({
      id: "security.encryption_key",
      name: "Token Encryption Key (SIDECAR_ENCRYPTION_KEY)",
      category: "security",
      status: "pass",
      message: config.encryptionKey
        ? "SIDECAR_ENCRYPTION_KEY is configured (AES-256-GCM enabled)."
        : "Running in sandbox mode (SIDECAR_ENCRYPTION_KEY optional).",
      details: { encryptionAtRest: Boolean(config.encryptionKey) },
    });
  }

  // ERP provider OAuth client credentials presence in live mode
  const hasDefaultClientId = config.blingClientId === "sandbox-client-id";
  const hasDefaultClientSecret = config.blingClientSecret === "sandbox-client-secret";
  if (config.gatewayMode === "live") {
    if (hasDefaultClientId || hasDefaultClientSecret) {
      const envHint =
        config.erpProvider === "olist-v3"
          ? "OLIST_CLIENT_ID / OLIST_CLIENT_SECRET (or ERP_CLIENT_ID / ERP_CLIENT_SECRET)"
          : config.erpProvider === "conta-azul-v2"
            ? "CONTAAZUL_CLIENT_ID / CONTAAZUL_CLIENT_SECRET (or ERP_CLIENT_ID / ERP_CLIENT_SECRET)"
            : "BLING_CLIENT_ID / BLING_CLIENT_SECRET (or ERP_CLIENT_ID / ERP_CLIENT_SECRET)";
      results.push({
        id: "security.provider_credentials",
        name: `ERP Provider Credentials (${config.erpProvider})`,
        category: "security",
        status: "warn",
        message: `GATEWAY_MODE=live is still using default sandbox OAuth client credentials. Set ${envHint}.`,
        details: {
          provider: config.erpProvider,
          clientIdConfigured: !hasDefaultClientId,
          clientSecretConfigured: !hasDefaultClientSecret,
        },
      });
    } else {
      results.push({
        id: "security.provider_credentials",
        name: `ERP Provider Credentials (${config.erpProvider})`,
        category: "security",
        status: "pass",
        message: `OAuth2 client credentials are configured for provider "${config.erpProvider}".`,
        details: {
          provider: config.erpProvider,
          clientIdConfigured: true,
          clientSecretConfigured: true,
        },
      });
    }
  } else {
    results.push({
      id: "security.provider_credentials",
      name: `ERP Provider Credentials (${config.erpProvider})`,
      category: "security",
      status: "pass",
      message: `Using sandbox credentials for provider "${config.erpProvider}".`,
      details: {
        provider: config.erpProvider,
        clientIdConfigured: !hasDefaultClientId,
        clientSecretConfigured: !hasDefaultClientSecret,
      },
    });
  }

  return results;
}

async function checkStorage(
  config: SidecarConfig,
  options: DoctorOptions,
  secrets: Set<string>
): Promise<{
  check: DoctorCheckResult;
  store: StorageAdapter | null;
  owned: boolean;
}> {
  // If caller injected an existing store instance (e.g. unit tests)
  if (options.store) {
    const start = performance.now();
    try {
      await options.store.init();
      const health: StorageHealthResult = options.store.checkHealth
        ? await options.store.checkHealth()
        : {
            ok: true,
            driver: options.store.driver,
            latencyMs: Number((performance.now() - start).toFixed(2)),
            tablesFound: [],
            missingTables: [],
          };

      if (!health.ok) {
        return {
          store: options.store,
          owned: false,
          check: {
            id: `storage.${health.driver}`,
            name: `${health.driver === "postgres" ? "PostgreSQL" : "SQLite"} Storage & Schema`,
            category: "storage",
            status: "fail",
            latencyMs: health.latencyMs,
            message: `Storage connected, but missing required schema tables: ${health.missingTables.join(", ")}.`,
            details: {
              driver: health.driver,
              tablesFoundCount: health.tablesFound.length,
              missingTables: health.missingTables,
            },
          },
        };
      }

      return {
        store: options.store,
        owned: false,
        check: {
          id: `storage.${health.driver}`,
          name: `${health.driver === "postgres" ? "PostgreSQL" : "SQLite"} Storage & Schema`,
          category: "storage",
          status: "pass",
          latencyMs: health.latencyMs,
          message: `Storage reachable and schema healthy (${health.tablesFound.length} tables verified).`,
          details: {
            driver: health.driver,
            tablesFoundCount: health.tablesFound.length,
          },
        },
      };
    } catch (err) {
      return {
        store: null,
        owned: false,
        check: {
          id: `storage.${options.store.driver}`,
          name: `${options.store.driver === "postgres" ? "PostgreSQL" : "SQLite"} Storage & Schema`,
          category: "storage",
          status: "fail",
          latencyMs: Number((performance.now() - start).toFixed(2)),
          message: `Storage health check failed: ${sanitizeText(errorMessage(err), secrets)}`,
        },
      };
    }
  }

  if (config.storageDriver === "postgres") {
    if (!config.databaseUrl && !options.pgExecutor) {
      return {
        store: null,
        owned: false,
        check: {
          id: "storage.postgres",
          name: "PostgreSQL Storage & Schema",
          category: "storage",
          status: "fail",
          message: 'STORAGE_DRIVER="postgres" requires DATABASE_URL.',
        },
      };
    }

    const start = performance.now();
    let pgStore: PostgresStore | null = null;
    try {
      pgStore = new PostgresStore({
        connectionString: config.databaseUrl ?? "postgresql://localhost:5432/erp",
        ssl: config.databaseSsl,
        maxPoolSize: 2,
        encryptionKey: config.encryptionKey,
        executor: options.pgExecutor,
      });

      const health = await pgStore.checkHealth();
      if (!health.ok) {
        return {
          store: pgStore,
          owned: true,
          check: {
            id: "storage.postgres",
            name: "PostgreSQL Storage & Schema",
            category: "storage",
            status: "fail",
            latencyMs: health.latencyMs,
            message: `Connected to PostgreSQL, but missing required tables: ${health.missingTables.join(", ")}. Run erp-sidecar start or apply integrations/sql/postgres-supabase-schema.sql.`,
            details: {
              driver: "postgres",
              tablesFoundCount: health.tablesFound.length,
              missingTables: health.missingTables,
            },
          },
        };
      }

      return {
        store: pgStore,
        owned: true,
        check: {
          id: "storage.postgres",
          name: "PostgreSQL Storage & Schema",
          category: "storage",
          status: "pass",
          latencyMs: health.latencyMs,
          message: `PostgreSQL reachable and schema healthy (${health.tablesFound.length} tables verified).`,
          details: {
            driver: "postgres",
            tablesFoundCount: health.tablesFound.length,
          },
        },
      };
    } catch (err) {
      if (pgStore) {
        await pgStore.close().catch(() => {});
      }
      return {
        store: null,
        owned: false,
        check: {
          id: "storage.postgres",
          name: "PostgreSQL Storage & Schema",
          category: "storage",
          status: "fail",
          latencyMs: Number((performance.now() - start).toFixed(2)),
          message: `PostgreSQL connectivity check failed: ${sanitizeText(errorMessage(err), secrets)}`,
        },
      };
    }
  }

  // SQLite storage check
  const isMemory = config.databasePath === ":memory:";
  if (!isMemory) {
    const writableCheck = checkSqlitePathWritable(config.databasePath);
    if (!writableCheck.writable) {
      return {
        store: null,
        owned: false,
        check: {
          id: "storage.sqlite",
          name: "SQLite Storage & Schema",
          category: "storage",
          status: "fail",
          message: `SQLite path "${config.databasePath}" is not writable: ${writableCheck.reason}`,
          details: {
            driver: "sqlite",
            databasePath: config.databasePath,
            writable: false,
          },
        },
      };
    }
  }

  const start = performance.now();
  let sqliteStore: SqliteStore | null = null;
  try {
    sqliteStore = new SqliteStore(config.databasePath, config.encryptionKey);
    sqliteStore.init();
    const health = sqliteStore.checkHealth();
    if (!health.ok) {
      return {
        store: sqliteStore,
        owned: true,
        check: {
          id: "storage.sqlite",
          name: "SQLite Storage & Schema",
          category: "storage",
          status: "fail",
          latencyMs: health.latencyMs,
          message: `SQLite opened, but missing required schema tables: ${health.missingTables.join(", ")}.`,
          details: {
            driver: "sqlite",
            databasePath: config.databasePath,
            tablesFoundCount: health.tablesFound.length,
            missingTables: health.missingTables,
          },
        },
      };
    }

    return {
      store: sqliteStore,
      owned: true,
      check: {
        id: "storage.sqlite",
        name: "SQLite Storage & Schema",
        category: "storage",
        status: "pass",
        latencyMs: health.latencyMs,
        message: isMemory
          ? `In-memory SQLite initialized and schema healthy (${health.tablesFound.length} tables verified).`
          : `SQLite file "${config.databasePath}" writable and schema healthy (${health.tablesFound.length} tables verified).`,
        details: {
          driver: "sqlite",
          databasePath: config.databasePath,
          inMemory: isMemory,
          tablesFoundCount: health.tablesFound.length,
        },
      },
    };
  } catch (err) {
    if (sqliteStore) {
      try {
        sqliteStore.close();
      } catch {
        // ignore
      }
    }
    return {
      store: null,
      owned: false,
      check: {
        id: "storage.sqlite",
        name: "SQLite Storage & Schema",
        category: "storage",
        status: "fail",
        latencyMs: Number((performance.now() - start).toFixed(2)),
        message: `SQLite health check failed: ${sanitizeText(errorMessage(err), secrets)}`,
        details: {
          driver: "sqlite",
          databasePath: config.databasePath,
        },
      },
    };
  }
}

function checkSqlitePathWritable(databasePath: string): { writable: boolean; reason?: string } {
  const resolved = path.resolve(databasePath);

  if (fs.existsSync(resolved)) {
    try {
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        return { writable: false, reason: "path points to a directory, not a file." };
      }
    } catch (err) {
      return { writable: false, reason: errorMessage(err) };
    }

    try {
      fs.accessSync(resolved, fs.constants.R_OK | fs.constants.W_OK);
    } catch {
      return { writable: false, reason: "file lacks read/write permissions." };
    }

    const parentDir = path.dirname(resolved);
    try {
      fs.accessSync(parentDir, fs.constants.W_OK | fs.constants.X_OK);
    } catch {
      return { writable: false, reason: "parent directory is not writable (required for SQLite WAL files)." };
    }

    return { writable: true };
  }

  // File does not exist yet: walk up to nearest existing ancestor and ensure it's a writable directory
  let current = path.dirname(resolved);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return { writable: false, reason: "no writable ancestor directory found." };
    }
    current = parent;
  }

  try {
    const stat = fs.statSync(current);
    if (!stat.isDirectory()) {
      return { writable: false, reason: `ancestor "${current}" is not a directory.` };
    }
    fs.accessSync(current, fs.constants.W_OK | fs.constants.X_OK);
    return { writable: true };
  } catch {
    return { writable: false, reason: `directory "${current}" is not writable.` };
  }
}

async function checkOAuthTokens(
  config: SidecarConfig,
  store: StorageAdapter,
  tenantId: string,
  nowMs: number,
  secrets: Set<string>
): Promise<DoctorCheckResult[]> {
  const results: DoctorCheckResult[] = [];
  let statuses: TokenStatusSummary[];
  try {
    statuses = await store.listTokenStatuses();
  } catch (err) {
    return [
      {
        id: "oauth.tokens",
        name: "OAuth2 Token Health",
        category: "oauth",
        status: "fail",
        message: `Failed to inspect stored OAuth2 tokens: ${sanitizeText(errorMessage(err), secrets)}`,
      },
    ];
  }

  const byKey = new Map<string, TokenStatusSummary>();
  for (const s of statuses) {
    byKey.set(s.tenantId, s);
  }

  // 1. Primary ERP provider token (`tenantId`)
  const erpStatus = byKey.get(tenantId);
  results.push(
    await evaluateTokenCheck({
      id: "oauth.erp",
      name: `OAuth2 Token (${config.erpProvider}, tenant="${tenantId}")`,
      tokenKey: tenantId,
      tokenStatus: erpStatus,
      store,
      nowMs,
      requiredForLive: config.gatewayMode === "live",
      authorizePath: `/_sidecar/oauth/authorize?tenant=${encodeURIComponent(tenantId)}`,
      unconfiguredMessage: `No OAuth2 token stored yet for tenant "${tenantId}" (sandbox mode auto-bootstraps on first request).`,
      secrets,
      extraDetails: {
        provider: config.erpProvider,
        tenantId,
        otherStoredTokensCount: statuses.filter(
          (s) =>
            s.tenantId !== tenantId &&
            s.tenantId !== `ml:${tenantId}` &&
            s.tenantId !== `pix:${tenantId}`
        ).length,
      },
    })
  );

  // 2. Mercado Livre token (`ml:${tenantId}`)
  const mlKey = `ml:${tenantId}`;
  const mlStatus = byKey.get(mlKey);
  const mlConfigured = Boolean(config.mlClientId && config.mlClientSecret);

  if (!mlStatus && !mlConfigured) {
    results.push({
      id: "oauth.mercadolivre",
      name: `OAuth2 Token (Mercado Livre, tenant="${tenantId}")`,
      category: "oauth",
      status: "pass",
      message: "Mercado Livre OAuth2 not configured and no token stored (optional; skipped).",
      details: {
        provider: "mercado-livre",
        tenantId,
        configured: false,
        skipped: true,
      },
    });
  } else {
    results.push(
      await evaluateTokenCheck({
        id: "oauth.mercadolivre",
        name: `OAuth2 Token (Mercado Livre, tenant="${tenantId}")`,
        tokenKey: mlKey,
        tokenStatus: mlStatus,
        store,
        nowMs,
        requiredForLive: mlConfigured,
        authorizePath: `/_sidecar/mercadolivre/oauth/authorize?tenant=${encodeURIComponent(tenantId)}`,
        unconfiguredMessage: `No Mercado Livre OAuth2 token stored for tenant "${tenantId}".`,
        secrets,
        extraDetails: {
          provider: "mercado-livre",
          tenantId,
          configured: mlConfigured,
        },
      })
    );
  }

  return results;
}

async function evaluateTokenCheck(params: {
  id: string;
  name: string;
  tokenKey: string;
  tokenStatus: TokenStatusSummary | undefined;
  store: StorageAdapter;
  nowMs: number;
  requiredForLive: boolean;
  authorizePath: string;
  unconfiguredMessage: string;
  secrets: Set<string>;
  extraDetails: Record<string, unknown>;
}): Promise<DoctorCheckResult> {
  const { tokenStatus, nowMs } = params;

  if (!tokenStatus) {
    if (params.requiredForLive) {
      return {
        id: params.id,
        name: params.name,
        category: "oauth",
        status: "warn",
        message: `Not authorized yet. Complete OAuth2 flow via GET ${params.authorizePath}.`,
        details: {
          ...params.extraDetails,
          authorized: false,
        },
      };
    }
    return {
      id: params.id,
      name: params.name,
      category: "oauth",
      status: "pass",
      message: params.unconfiguredMessage,
      details: {
        ...params.extraDetails,
        authorized: false,
      },
    };
  }

  // Verify token can be decrypted cleanly without EVER retaining or exposing secret values
  let hasRefreshToken = false;
  let tokenType = "Bearer";
  let scope = "";
  try {
    const decrypted = await params.store.getToken(params.tokenKey);
    if (decrypted) {
      hasRefreshToken = decrypted.refreshToken.trim().length > 0;
      tokenType = decrypted.tokenType || "Bearer";
      scope = decrypted.scope;
    }
  } catch (err) {
    return {
      id: params.id,
      name: params.name,
      category: "oauth",
      status: "fail",
      message: `Stored OAuth2 token cannot be decrypted (${sanitizeText(errorMessage(err), params.secrets)}). Verify SIDECAR_ENCRYPTION_KEY.`,
      details: {
        ...params.extraDetails,
        authorized: true,
        decryptable: false,
      },
    };
  }

  const accessRemainingMs = tokenStatus.expiresAt - nowMs;
  const refreshRemainingMs = tokenStatus.refreshExpiresAt - nowMs;
  const safeDetails: Record<string, unknown> = {
    ...params.extraDetails,
    authorized: true,
    decryptable: true,
    tokenType,
    hasRefreshToken,
    accessExpiresAt: new Date(tokenStatus.expiresAt).toISOString(),
    refreshExpiresAt: new Date(tokenStatus.refreshExpiresAt).toISOString(),
    accessRemainingSeconds: Math.round(accessRemainingMs / 1000),
    refreshRemainingSeconds: Math.round(refreshRemainingMs / 1000),
    ...(scope ? { scope } : {}),
  };

  if (!hasRefreshToken) {
    if (accessRemainingMs <= 0) {
      return {
        id: params.id,
        name: params.name,
        category: "oauth",
        status: "fail",
        message: `Access token expired ${formatDuration(Math.abs(accessRemainingMs))} ago and no refresh token is stored. Re-authorize via GET ${params.authorizePath}.`,
        details: safeDetails,
      };
    }
    return {
      id: params.id,
      name: params.name,
      category: "oauth",
      status: "warn",
      message: `Access token valid for ${formatDuration(accessRemainingMs)}, but no refresh token is stored (re-authorization will be required on expiry).`,
      details: safeDetails,
    };
  }

  if (refreshRemainingMs <= 0) {
    return {
      id: params.id,
      name: params.name,
      category: "oauth",
      status: "fail",
      message: `Refresh token expired ${formatDuration(Math.abs(refreshRemainingMs))} ago. Re-authorize via GET ${params.authorizePath}.`,
      details: safeDetails,
    };
  }

  if (accessRemainingMs <= 0) {
    return {
      id: params.id,
      name: params.name,
      category: "oauth",
      status: "warn",
      message: `Access token expired ${formatDuration(Math.abs(accessRemainingMs))} ago, but refresh token is valid for ${formatDuration(refreshRemainingMs)} (auto-refresh ready).`,
      details: safeDetails,
    };
  }

  if (accessRemainingMs < EXPIRING_SOON_MS) {
    return {
      id: params.id,
      name: params.name,
      category: "oauth",
      status: "warn",
      message: `Access token expires soon (in ${formatDuration(accessRemainingMs)}); refresh token valid for ${formatDuration(refreshRemainingMs)}.`,
      details: safeDetails,
    };
  }

  return {
    id: params.id,
    name: params.name,
    category: "oauth",
    status: "pass",
    message: `Access token valid for ${formatDuration(accessRemainingMs)}; refresh token valid for ${formatDuration(refreshRemainingMs)}.`,
    details: safeDetails,
  };
}

async function checkRtcIntegration(
  config: SidecarConfig,
  fetchImpl: DoctorFetcher,
  timeoutMs: number,
  nowMs: number,
  secrets: Set<string>
): Promise<DoctorCheckResult[]> {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const endpoints: Array<{ id: string; name: string; baseUrl: string; probeUrl: string }> = [];

  if (config.rtcRegularUrl) {
    const base = stripTrailingSlashes(config.rtcRegularUrl);
    endpoints.push({
      id: "integration.rtc.regular",
      name: "Receita Federal RTC (Regime Regular)",
      baseUrl: config.rtcRegularUrl,
      probeUrl: `${base}/dados-abertos/ncm?ncm=85167100&data=${encodeURIComponent(today)}`,
    });
  }
  if (config.rtcSimplesUrl) {
    const base = stripTrailingSlashes(config.rtcSimplesUrl);
    endpoints.push({
      id: "integration.rtc.simples",
      name: "Receita Federal RTC (Simples Nacional)",
      baseUrl: config.rtcSimplesUrl,
      probeUrl: base,
    });
  }
  if (config.rtcDanfseUrl) {
    const base = stripTrailingSlashes(config.rtcDanfseUrl);
    endpoints.push({
      id: "integration.rtc.danfse",
      name: "Receita Federal RTC (DANFSe Generator)",
      baseUrl: config.rtcDanfseUrl,
      probeUrl: base,
    });
  }

  if (endpoints.length === 0) {
    return [
      {
        id: "integration.rtc",
        name: "Receita Federal RTC Endpoints",
        category: "integration",
        status: "pass",
        message: "Receita Federal RTC not configured (using local sandbox estimates; skipped).",
        details: { configured: false, skipped: true },
      },
    ];
  }

  const results: DoctorCheckResult[] = [];
  for (const ep of endpoints) {
    const start = performance.now();
    try {
      const res = await fetchWithTimeout(fetchImpl, ep.probeUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        timeoutMs,
      });
      const latencyMs = Number((performance.now() - start).toFixed(2));
      if (res.ok) {
        results.push({
          id: ep.id,
          name: ep.name,
          category: "integration",
          status: "pass",
          latencyMs,
          message: `RTC endpoint reachable (HTTP ${res.status}).`,
          details: { configured: true, url: ep.baseUrl, httpStatus: res.status },
        });
      } else if (res.status >= 400 && res.status < 500) {
        results.push({
          id: ep.id,
          name: ep.name,
          category: "integration",
          status: "warn",
          latencyMs,
          message: `RTC endpoint reachable but returned HTTP ${res.status}. Verify base URL path.`,
          details: { configured: true, url: ep.baseUrl, httpStatus: res.status },
        });
      } else {
        results.push({
          id: ep.id,
          name: ep.name,
          category: "integration",
          status: "fail",
          latencyMs,
          message: `RTC endpoint returned server error (HTTP ${res.status}).`,
          details: { configured: true, url: ep.baseUrl, httpStatus: res.status },
        });
      }
    } catch (err) {
      const latencyMs = Number((performance.now() - start).toFixed(2));
      results.push({
        id: ep.id,
        name: ep.name,
        category: "integration",
        status: "fail",
        latencyMs,
        message: `RTC endpoint unreachable: ${sanitizeText(errorMessage(err), secrets)}`,
        details: { configured: true, url: ep.baseUrl },
      });
    }
  }

  return results;
}

async function checkMercadoPagoIntegration(
  config: SidecarConfig,
  fetchImpl: DoctorFetcher,
  timeoutMs: number,
  secrets: Set<string>
): Promise<DoctorCheckResult> {
  if (!config.mercadoPagoAccessToken) {
    return {
      id: "integration.mercadopago",
      name: "Mercado Pago API",
      category: "integration",
      status: "pass",
      message: "Mercado Pago not configured (running in sandbox mode; skipped).",
      details: { configured: false, skipped: true },
    };
  }

  const probeUrl = `${stripTrailingSlashes(config.mercadoPagoBaseUrl)}/users/me`;
  const start = performance.now();
  try {
    const res = await fetchWithTimeout(fetchImpl, probeUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${config.mercadoPagoAccessToken}`,
        Accept: "application/json",
      },
      timeoutMs,
    });
    const latencyMs = Number((performance.now() - start).toFixed(2));

    if (res.status === 200 || res.ok) {
      let accountId: string | undefined;
      let siteId: string | undefined;
      try {
        const body = JSON.parse(await res.text()) as Record<string, unknown>;
        if (body.id !== undefined) accountId = String(body.id);
        if (typeof body.site_id === "string") siteId = body.site_id;
      } catch {
        // Non-JSON 200 body is still valid
      }
      return {
        id: "integration.mercadopago",
        name: "Mercado Pago API",
        category: "integration",
        status: "pass",
        latencyMs,
        message: `Mercado Pago token valid (HTTP ${res.status}${siteId ? `, site=${siteId}` : ""}).`,
        details: {
          configured: true,
          baseUrl: config.mercadoPagoBaseUrl,
          httpStatus: res.status,
          ...(accountId ? { accountId } : {}),
          ...(siteId ? { siteId } : {}),
        },
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        id: "integration.mercadopago",
        name: "Mercado Pago API",
        category: "integration",
        status: "fail",
        latencyMs,
        message: `Mercado Pago access token rejected (HTTP ${res.status}). Verify MERCADOPAGO_ACCESS_TOKEN.`,
        details: {
          configured: true,
          baseUrl: config.mercadoPagoBaseUrl,
          httpStatus: res.status,
        },
      };
    }

    return {
      id: "integration.mercadopago",
      name: "Mercado Pago API",
      category: "integration",
      status: "warn",
      latencyMs,
      message: `Mercado Pago probe returned unexpected HTTP ${res.status}.`,
      details: {
        configured: true,
        baseUrl: config.mercadoPagoBaseUrl,
        httpStatus: res.status,
      },
    };
  } catch (err) {
    const latencyMs = Number((performance.now() - start).toFixed(2));
    return {
      id: "integration.mercadopago",
      name: "Mercado Pago API",
      category: "integration",
      status: "fail",
      latencyMs,
      message: `Mercado Pago API unreachable: ${sanitizeText(errorMessage(err), secrets)}`,
      details: {
        configured: true,
        baseUrl: config.mercadoPagoBaseUrl,
      },
    };
  }
}

async function checkEvolutionIntegration(
  config: SidecarConfig,
  fetchImpl: DoctorFetcher,
  timeoutMs: number,
  secrets: Set<string>
): Promise<DoctorCheckResult> {
  const hasUrl = Boolean(config.evolutionBaseUrl);
  const hasKey = Boolean(config.evolutionApiKey);

  if (!hasUrl && !hasKey) {
    return {
      id: "integration.evolution",
      name: "Evolution API (WhatsApp)",
      category: "integration",
      status: "pass",
      message: "Evolution API not configured (running in sandbox mode; skipped).",
      details: { configured: false, skipped: true },
    };
  }

  if (!hasUrl || !hasKey) {
    return {
      id: "integration.evolution",
      name: "Evolution API (WhatsApp)",
      category: "integration",
      status: "warn",
      message:
        "Evolution API partially configured: both EVOLUTION_API_URL and EVOLUTION_API_KEY are required for live mode.",
      details: {
        configured: false,
        hasBaseUrl: hasUrl,
        hasApiKey: hasKey,
        instance: config.evolutionInstance,
      },
    };
  }

  const instance = config.evolutionInstance.trim();
  const probeUrl = `${stripTrailingSlashes(config.evolutionBaseUrl!)}/instance/connectionState/${encodeURIComponent(instance)}`;
  const start = performance.now();
  try {
    const res = await fetchWithTimeout(fetchImpl, probeUrl, {
      method: "GET",
      headers: {
        apikey: config.evolutionApiKey!,
        Accept: "application/json",
      },
      timeoutMs,
    });
    const latencyMs = Number((performance.now() - start).toFixed(2));

    if (!res.ok) {
      return {
        id: "integration.evolution",
        name: "Evolution API (WhatsApp)",
        category: "integration",
        status: "fail",
        latencyMs,
        message: `Evolution API connectionState probe failed (HTTP ${res.status}) for instance "${instance}".`,
        details: {
          configured: true,
          instance,
          httpStatus: res.status,
        },
      };
    }

    let state = "unknown";
    try {
      const body = JSON.parse(await res.text()) as Record<string, unknown>;
      const instObj = body.instance as Record<string, unknown> | undefined;
      state = String(instObj?.state ?? body.state ?? "unknown").trim().toLowerCase();
    } catch {
      state = "unknown";
    }

    if (state === "open") {
      return {
        id: "integration.evolution",
        name: "Evolution API (WhatsApp)",
        category: "integration",
        status: "pass",
        latencyMs,
        message: `Evolution API instance "${instance}" connectionState is "open".`,
        details: { configured: true, instance, connectionState: state },
      };
    }

    if (state === "connecting") {
      return {
        id: "integration.evolution",
        name: "Evolution API (WhatsApp)",
        category: "integration",
        status: "warn",
        latencyMs,
        message: `Evolution API instance "${instance}" connectionState is "connecting" (QR code scan or reconnect in progress).`,
        details: { configured: true, instance, connectionState: state },
      };
    }

    return {
      id: "integration.evolution",
      name: "Evolution API (WhatsApp)",
      category: "integration",
      status: "fail",
      latencyMs,
      message: `Evolution API instance "${instance}" connectionState is "${state}".`,
      details: { configured: true, instance, connectionState: state },
    };
  } catch (err) {
    const latencyMs = Number((performance.now() - start).toFixed(2));
    return {
      id: "integration.evolution",
      name: "Evolution API (WhatsApp)",
      category: "integration",
      status: "fail",
      latencyMs,
      message: `Evolution API unreachable: ${sanitizeText(errorMessage(err), secrets)}`,
      details: { configured: true, instance },
    };
  }
}

function checkOpenBotIntegration(
  config: SidecarConfig,
  secrets: Set<string>
): DoctorCheckResult {
  const hasUrl = Boolean(config.openbotWebhookUrl);
  const hasSecret = Boolean(config.openbotWebhookSecret);

  if (!hasUrl && !hasSecret) {
    return {
      id: "integration.openbot",
      name: "OpenBot Webhook Bridge",
      category: "integration",
      status: "pass",
      message: "OpenBot Webhook Bridge not configured (running in local sandbox mode; skipped).",
      details: { configured: false, skipped: true },
    };
  }

  if (!hasUrl) {
    return {
      id: "integration.openbot",
      name: "OpenBot Webhook Bridge",
      category: "integration",
      status: "warn",
      message:
        "OPENBOT_WEBHOOK_SECRET is set, but OPENBOT_WEBHOOK_URL is missing. Set both to enable live routine dispatch.",
      details: {
        configured: false,
        hasWebhookUrl: false,
        hasWebhookSecret: true,
        authMode: config.openbotAuthMode,
      },
    };
  }

  const urlCheck = validateOpenBotWebhookUrl(config.openbotWebhookUrl!);
  if (!urlCheck.valid) {
    return {
      id: "integration.openbot",
      name: "OpenBot Webhook Bridge",
      category: "integration",
      status: "fail",
      message: sanitizeText(urlCheck.reason ?? "Invalid OPENBOT_WEBHOOK_URL.", secrets),
      details: {
        configured: false,
        hasWebhookUrl: true,
        hasWebhookSecret: hasSecret,
        authMode: config.openbotAuthMode,
      },
    };
  }

  if (!hasSecret) {
    return {
      id: "integration.openbot",
      name: "OpenBot Webhook Bridge",
      category: "integration",
      status: "warn",
      message: `OPENBOT_WEBHOOK_URL (${urlCheck.redactedTarget}) is set without OPENBOT_WEBHOOK_SECRET. Set the routine signing secret to enable signed live delivery.`,
      details: {
        configured: false,
        hasWebhookUrl: true,
        hasWebhookSecret: false,
        targetOrigin: urlCheck.redactedTarget,
        authMode: config.openbotAuthMode,
      },
    };
  }

  return {
    id: "integration.openbot",
    name: "OpenBot Webhook Bridge",
    category: "integration",
    status: "pass",
    message: `OpenBot Webhook Bridge configured (${urlCheck.redactedTarget}, auth=${config.openbotAuthMode}, autoForward=${config.openbotAutoForward}). Non-destructive check passed (no routine triggered).`,
    details: {
      configured: true,
      targetOrigin: urlCheck.redactedTarget,
      authMode: config.openbotAuthMode,
      autoForward: config.openbotAutoForward,
      eventPrefix: config.openbotEventPrefix,
      maxAttempts: config.openbotMaxAttempts,
    },
  };
}

function checkAgentesChatIntegration(
  config: SidecarConfig,
  secrets: Set<string>
): DoctorCheckResult {
  const hasUrl = Boolean(config.agentesChatWebhookUrl);
  const hasSecret = Boolean(config.agentesChatWebhookSecret);

  if (!hasUrl && !hasSecret) {
    return {
      id: "integration.agentes_chat",
      name: "agentes.chat Routine Hook Bridge",
      category: "integration",
      status: "pass",
      message:
        "agentes.chat Routine Hook Bridge not configured (running in local sandbox mode; Custom MCP /_sidecar/mcp ready; skipped).",
      details: { configured: false, skipped: true },
    };
  }

  if (!hasUrl) {
    return {
      id: "integration.agentes_chat",
      name: "agentes.chat Routine Hook Bridge",
      category: "integration",
      status: "warn",
      message:
        "AGENTES_CHAT_WEBHOOK_SECRET is set, but AGENTES_CHAT_WEBHOOK_URL is missing. Set the routine hook URL (/api/hooks/<token>) to enable live dispatch.",
      details: {
        configured: false,
        hasWebhookUrl: false,
        hasSigningSecret: true,
      },
    };
  }

  const urlCheck = validateAgentesChatWebhookUrl(config.agentesChatWebhookUrl!);
  if (!urlCheck.valid) {
    return {
      id: "integration.agentes_chat",
      name: "agentes.chat Routine Hook Bridge",
      category: "integration",
      status: "fail",
      message: sanitizeText(urlCheck.reason ?? "Invalid AGENTES_CHAT_WEBHOOK_URL.", secrets),
      details: {
        configured: false,
        hasWebhookUrl: true,
        hasSigningSecret: hasSecret,
      },
    };
  }

  if (hasSecret && !isValidAgentesChatWebhookSecret(config.agentesChatWebhookSecret!)) {
    return {
      id: "integration.agentes_chat",
      name: "agentes.chat Routine Hook Bridge",
      category: "integration",
      status: "fail",
      message:
        "AGENTES_CHAT_WEBHOOK_SECRET has invalid format (agentes.chat ADR 0106 requires 8..512 non-whitespace characters).",
      details: {
        configured: false,
        hasWebhookUrl: true,
        hasSigningSecret: false,
        targetOrigin: urlCheck.redactedTarget,
      },
    };
  }

  if (!urlCheck.matchesCanonicalHookPath) {
    return {
      id: "integration.agentes_chat",
      name: "agentes.chat Routine Hook Bridge",
      category: "integration",
      status: "warn",
      message: `agentes.chat URL (${urlCheck.redactedTarget}) is valid but does not match canonical /api/hooks/<43-char-token> path. Verify if behind a custom reverse proxy.`,
      details: {
        configured: true,
        targetOrigin: urlCheck.redactedTarget,
        signed: hasSecret,
        matchesCanonicalHookPath: false,
        autoForward: config.agentesChatAutoForward,
        groupBy: config.agentesChatGroupBy,
      },
    };
  }

  return {
    id: "integration.agentes_chat",
    name: "agentes.chat Routine Hook Bridge",
    category: "integration",
    status: "pass",
    message: `agentes.chat Routine Hook Bridge configured (${urlCheck.redactedTarget}, signed=${hasSecret}, groupBy=${config.agentesChatGroupBy}, autoForward=${config.agentesChatAutoForward}). Non-destructive check passed (no routine triggered).`,
    details: {
      configured: true,
      targetOrigin: urlCheck.redactedTarget,
      signed: hasSecret,
      matchesCanonicalHookPath: true,
      autoForward: config.agentesChatAutoForward,
      eventPrefix: config.agentesChatEventPrefix,
      groupBy: config.agentesChatGroupBy,
      maxAttempts: config.agentesChatMaxAttempts,
    },
  };
}

function checkBacenPixIntegration(
  config: SidecarConfig,
  nowMs: number,
  secrets: Set<string>
): DoctorCheckResult {
  const preset = getPixPspPreset(config.pixPsp);
  const hasClientId = Boolean(config.pixClientId);
  const hasClientSecret = Boolean(config.pixClientSecret);
  const certInfo = inspectMtlsCertificate(config, nowMs);
  const anyConfigured =
    hasClientId || hasClientSecret || certInfo.configured || Boolean(config.pixBaseUrl);

  if (!anyConfigured) {
    return {
      id: "integration.bacen_pix",
      name: `Bacen Pix API v${preset.specVersion} (${preset.id})`,
      category: "integration",
      status: "pass",
      message: "Bacen Pix API not configured (running in local sandbox mode with EMVCo BR Code & Split Tributario; skipped).",
      details: { configured: false, skipped: true, psp: preset.id },
    };
  }

  if (certInfo.configured && !certInfo.readable) {
    return {
      id: "integration.bacen_pix",
      name: `Bacen Pix API v${preset.specVersion} (${preset.id})`,
      category: "integration",
      status: "fail",
      message: `mTLS certificate (${certInfo.format}) cannot be read or parsed: ${sanitizeText(certInfo.error ?? "unknown error", secrets)}`,
      details: {
        configured: false,
        psp: preset.id,
        certFormat: certInfo.format,
        readable: false,
      },
    };
  }

  if (certInfo.expired) {
    return {
      id: "integration.bacen_pix",
      name: `Bacen Pix API v${preset.specVersion} (${preset.id})`,
      category: "integration",
      status: "fail",
      message: `Bacen Pix mTLS certificate expired on ${certInfo.validTo}. Renew your PSP/ICP-Brasil certificate immediately.`,
      details: {
        configured: false,
        psp: preset.id,
        certFormat: certInfo.format,
        validTo: certInfo.validTo,
        daysRemaining: certInfo.daysRemaining,
        expired: true,
      },
    };
  }

  const missingParts: string[] = [];
  if (!hasClientId) missingParts.push("PIX_CLIENT_ID");
  if (!hasClientSecret) missingParts.push("PIX_CLIENT_SECRET");
  if (preset.requiresMtls && !certInfo.configured) {
    missingParts.push("mTLS certificate (PIX_CERT_PATH+PIX_KEY_PATH or PIX_PFX_PATH)");
  }
  if (preset.id === "generic-bacen" && !config.pixBaseUrl) {
    missingParts.push("PIX_BASE_URL");
  }
  if (preset.requiresDeveloperAppKey && !config.pixBbDevAppKey) {
    missingParts.push("PIX_BB_DEV_APP_KEY");
  }

  if (missingParts.length > 0) {
    return {
      id: "integration.bacen_pix",
      name: `Bacen Pix API v${preset.specVersion} (${preset.id})`,
      category: "integration",
      status: "warn",
      message: `Bacen Pix partially configured for PSP "${preset.id}"; missing: ${missingParts.join(", ")}.`,
      details: {
        configured: false,
        psp: preset.id,
        missing: missingParts,
        certFormat: certInfo.format,
      },
    };
  }

  if (certInfo.daysRemaining !== undefined && certInfo.daysRemaining <= 30) {
    return {
      id: "integration.bacen_pix",
      name: `Bacen Pix API v${preset.specVersion} (${preset.id})`,
      category: "integration",
      status: "warn",
      message: `Bacen Pix configured (${preset.displayName}), but mTLS certificate expires soon in ${certInfo.daysRemaining} day(s) (${certInfo.validTo}).`,
      details: {
        configured: true,
        psp: preset.id,
        certFormat: certInfo.format,
        validTo: certInfo.validTo,
        daysRemaining: certInfo.daysRemaining,
      },
    };
  }

  const certSummary =
    certInfo.daysRemaining !== undefined
      ? `, cert valid for ${certInfo.daysRemaining}d`
      : `, mTLS=${certInfo.format}`;
  return {
    id: "integration.bacen_pix",
    name: `Bacen Pix API v${preset.specVersion} (${preset.id})`,
    category: "integration",
    status: "pass",
    message: `Bacen Pix configured (${preset.displayName}${certSummary}, auth=${preset.oauthAuthStyle}).`,
    details: {
      configured: true,
      psp: preset.id,
      certFormat: certInfo.format,
      ...(certInfo.validTo ? { validTo: certInfo.validTo } : {}),
      ...(certInfo.daysRemaining !== undefined ? { daysRemaining: certInfo.daysRemaining } : {}),
    },
  };
}

async function fetchWithTimeout(
  fetchImpl: DoctorFetcher,
  url: string,
  opts: { method: string; headers: Record<string, string>; timeoutMs: number }
): Promise<DoctorFetchResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    return await fetchImpl(url, {
      method: opts.method,
      headers: opts.headers,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function collectRawEnvSecrets(env: Record<string, string | undefined>): Set<string> {
  const secrets = new Set<string>();
  for (const key of SECRET_ENV_KEYS) {
    const raw = env[key];
    if (typeof raw === "string" && raw.trim().length >= 4) {
      secrets.add(raw.trim());
      if (key === "DATABASE_URL") {
        extractUrlPassword(raw.trim(), secrets);
      }
    }
  }
  return secrets;
}

function addConfigSecrets(config: SidecarConfig, secrets: Set<string>): void {
  const candidates: Array<string | undefined> = [
    config.adminKey,
    config.encryptionKey,
    config.blingClientSecret !== "sandbox-client-secret" ? config.blingClientSecret : undefined,
    config.olistWebhookToken,
    config.contaAzulWebhookSecret !== "whsec_sandbox_contaazul_secret_key_for_local_testing"
      ? config.contaAzulWebhookSecret
      : undefined,
    config.contaAzulWebhookPreviousSecret,
    config.mercadoPagoAccessToken,
    config.mercadoPagoWebhookSecret !== "sandbox-mp-webhook-secret"
      ? config.mercadoPagoWebhookSecret
      : undefined,
    config.mlClientSecret,
    config.mlWebhookToken,
    config.evolutionApiKey,
    config.evolutionWebhookToken,
    config.openbotWebhookSecret,
    config.openbotWebhookUrl,
    config.agentesChatWebhookSecret,
    config.agentesChatWebhookUrl,
    config.pixClientSecret,
    config.pixPfxPassphrase,
    config.pixKeyPemBase64,
    config.pixPfxBase64,
    config.pixBbDevAppKey,
    config.pixWebhookToken,
    ...Object.values(config.tenantApiKeys),
  ];

  for (const val of candidates) {
    if (typeof val === "string" && val.trim().length >= 4) {
      secrets.add(val.trim());
    }
  }
  if (config.databaseUrl) {
    secrets.add(config.databaseUrl);
    extractUrlPassword(config.databaseUrl, secrets);
  }
}

function extractUrlPassword(rawUrl: string, secrets: Set<string>): void {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) {
      secrets.add(parsed.password);
      try {
        secrets.add(decodeURIComponent(parsed.password));
      } catch {
        // ignore malformed URI escape
      }
    }
  } catch {
    // Not a valid URL
  }
}

function sanitizeText(input: string, secrets: Set<string>): string {
  let out = input;
  for (const secret of secrets) {
    if (secret.length >= 4 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

function formatConfigError(err: unknown, secrets: Set<string>): string {
  if (err instanceof ZodError) {
    const parts = err.issues.map((issue) => {
      const pathStr = issue.path.length > 0 ? issue.path.join(".") : "config";
      return `${pathStr}: ${issue.message}`;
    });
    return `Invalid configuration: ${sanitizeText(parts.join("; "), secrets)}`;
  }
  return `Invalid configuration: ${sanitizeText(errorMessage(err), secrets)}`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 48) {
    return remMinutes > 0 ? `${totalHours}h ${remMinutes}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}
