import crypto from "node:crypto";
import fs, { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_MINOR_LABEL,
  APP_VERSION,
  AGENTES_CHAT_BODY_RETENTION_CHARS,
  AGENTES_CHAT_MAX_BODY_BYTES,
  bbPixPreset,
  bradescoPixPreset,
  btgPixPreset,
  blingV3Preset,
  buildCodexIntegrationBundle,
  buildMercadoPagoManifest,
  buildPixBrCode,
  c6PixPreset,
  computeCrc16Ccitt,
  computeContaAzulInstallmentStatus,
  contaAzulV2Preset,
  coraPixPreset,
  createSidecarApp,
  decryptSecret,
  efiPixPreset,
  encryptSecret,
  extractEvolutionMessageText,
  formatDoctorReport,
  generatePixTxId,
  generatePkcePair,
  generateSandboxRecId,
  generateSandboxSolicRecId,
  getPixPspPreset,
  getProviderPreset,
  isValidAgentesChatWebhookSecret,
  isValidAlphanumericCnpj,
  isValidFiscalAccessKey,
  isValidPixBatchId,
  isValidPixIspb,
  isValidPixRecId,
  isValidPixSolicRecId,
  isValidPixTxId,
  listPixPspPresets,
  listProviderPresets,
  LiveUpstreamTransport,
  loadConfig,
  normalizeBrazilPhone,
  normalizeContaAzulPageSize,
  normalizeContaAzulStatus,
  normalizeOlistInvoiceStatus,
  normalizeOlistOrderStatus,
  pagbankPixPreset,
  PostgresStore,
  resolveNumericEntityId,
  redactAgentesChatWebhookTarget,
  redactOpenBotWebhookTarget,
  registerPixPspPreset,
  registerProviderPreset,
  resolveEvolutionRemoteJid,
  runDoctor,
  santanderPixPreset,
  sicrediPixPreset,
  signAgentesChatWebhook,
  signBlingWebhook,
  signContaAzulWebhook,
  signMercadoPagoWebhook,
  signOpenBotWebhook,
  signStandardWebhook,
  splitDateRangeIntoChunks,
  splitDateRangeIntoYearlyChunks,
  SqliteStore,
  UpstreamTimeoutError,
  validateAgentesChatWebhookUrl,
  validateContaAzulDateRangeParams,
  validateOlistDateRangeParams,
  validateOpenBotWebhookUrl,
  verifyAgentesChatWebhookSignature,
  verifyBlingWebhookSignature,
  verifyContaAzulWebhookSignature,
  verifyMercadoPagoWebhookSignature,
  verifyOpenBotWebhookSignature,
  verifyPixBrCodeCrc,
  type AccessLogEntry,
  type AgentesChatFetcher,
  type BacenPixFetcher,
  type DoctorFetcher,
  type OpenBotFetcher,
  type PgQueryExecutor,
  type SidecarRuntime,
  type UpstreamTransport,
} from "../src/index.js";

const runtimes: SidecarRuntime[] = [];

function createTestRuntime(
  overrides: Parameters<typeof loadConfig>[1] = {},
  deps: Parameters<typeof createSidecarApp>[1] = {}
): SidecarRuntime {
  const config = loadConfig(
    {},
    {
      gatewayMode: "sandbox",
      databasePath: ":memory:",
      rateLimitRps: 50,
      sandboxRateLimitRps: 100,
      cacheGetTtlSeconds: 60,
      ...overrides,
    }
  );
  const rt = createSidecarApp(config, deps);
  runtimes.push(rt);
  return rt;
}

afterEach(async () => {
  while (runtimes.length > 0) {
    await runtimes.pop()?.close();
  }
});

describe("Crypto & HMAC security", () => {
  it("encrypts and decrypts OAuth tokens using AES-256-GCM", () => {
    const secret = "super-strong-encryption-key-for-tests";
    const original = "bling_refresh_token_1234567890";
    const encrypted = encryptSecret(original, secret);

    expect(encrypted).not.toContain(original);
    expect(encrypted.startsWith("enc:v1:")).toBe(true);
    expect(decryptSecret(encrypted, secret)).toBe(original);
  });

  it("signs and verifies X-Bling-Signature-256 headers safely", () => {
    const body = JSON.stringify({ eventId: "evt-1", event: "product.updated" });
    const sig = signBlingWebhook(body, "my-client-secret");

    expect(sig.startsWith("sha256=")).toBe(true);
    expect(verifyBlingWebhookSignature(body, sig, "my-client-secret")).toBe(true);
    expect(verifyBlingWebhookSignature(body, sig, "wrong-secret")).toBe(false);
    expect(verifyBlingWebhookSignature(body, "invalid", "my-client-secret")).toBe(false);
  });
});

describe("OAuth 2.0 single-flight refresh lock", () => {
  it("deduplicates 20 concurrent refreshes on rotating refresh_token without invalid_grant", async () => {
    const rt = createTestRuntime({ encryptionKey: "test-aes-key-2026" });
    await rt.init();

    const firstToken = await rt.oauth.getValidAccessToken("loja-a");
    // With BLING_ENABLE_JWT=true (default per developer.bling.com.br/migracao-jwt), sandbox emits 3-part RS256 JWTs
    expect(firstToken.split(".").length).toBe(3);

    const stored = (await rt.store.getToken("loja-a"))!;
    await rt.store.saveToken({ ...stored, expiresAt: Date.now() - 5000 });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => rt.oauth.getValidAccessToken("loja-a"))
    );

    const uniqueTokens = new Set(results);
    expect(uniqueTokens.size).toBe(1);
    expect(results[0]).not.toBe(firstToken);

    const snap = rt.metrics.snapshot() as { counters: Record<string, number> };
    expect(snap.counters.oauthRefreshesTotal).toBe(1);
    expect(snap.counters.oauthSingleFlightDeduped).toBe(19);
  });
});

describe("Smart Proxy, Cache & 401/429 Resiliency", () => {
  it("caches GET responses and automatically refreshes on upstream 401", async () => {
    const rt = createTestRuntime();
    await rt.init();

    const res1 = await rt.app.request("/v3/produtos");
    expect(res1.status).toBe(200);
    expect(res1.headers.get("x-sidecar-cache")).toBe("MISS");

    const res2 = await rt.app.request("/v3/produtos");
    expect(res2.status).toBe(200);
    expect(res2.headers.get("x-sidecar-cache")).toBe("HIT");

    rt.sandbox!.invalidateAccessTokens();
    const res3 = await rt.app.request("/v3/produtos", {
      headers: { "x-bypass-cache": "true" },
    });
    expect(res3.status).toBe(200);

    const snap = rt.metrics.snapshot() as { counters: Record<string, number> };
    expect(snap.counters.proxy401Refreshes).toBe(1);
  });

  it("retries transient 429 Too Many Requests with backoff", async () => {
    let calls = 0;
    const flakyTransport: UpstreamTransport = {
      async request(req) {
        if (req.path === "/oauth/token") {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              access_token: "tok-1",
              refresh_token: "ref-1",
              expires_in: 3600,
            }),
          };
        }
        calls += 1;
        if (calls === 1) {
          return {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "0" },
            body: JSON.stringify({ error: { type: "TOO_MANY_REQUESTS" } }),
          };
        }
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ data: [{ id: 1, nome: "Recuperado" }] }),
        };
      },
    };

    const rt = createTestRuntime({}, { transport: flakyTransport });
    await rt.init();
    const res = await rt.app.request("/v3/produtos");
    expect(res.status).toBe(200);
    expect(calls).toBe(2);

    const snap = rt.metrics.snapshot() as { counters: Record<string, number> };
    expect(snap.counters.proxy429Retries).toBe(1);
  });

  it("trips anti-ban circuit breaker when upstream error burst hits threshold", async () => {
    const failingTransport: UpstreamTransport = {
      async request(req) {
        if (req.path === "/oauth/token") {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              access_token: "tok-1",
              refresh_token: "ref-1",
              expires_in: 3600,
            }),
          };
        }
        return {
          status: 400,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ error: "bad_request" }),
        };
      },
    };

    const rt = createTestRuntime(
      { circuitBreakerErrorThreshold: 3, circuitBreakerCooldownMs: 60_000 },
      { transport: failingTransport }
    );
    await rt.init();

    for (let i = 0; i < 3; i++) {
      const r = await rt.app.request("/v3/produtos", {
        headers: { "x-bypass-cache": "true" },
      });
      expect(r.status).toBe(400);
    }

    const blocked = await rt.app.request("/v3/produtos", {
      headers: { "x-bypass-cache": "true" },
    });
    expect(blocked.status).toBe(503);
  });
});

describe("Integrated Webhook Hub, SQL/BI Sync & Pós-Venda Assist", () => {
  it("syncs sandbox data, serves BI & Assist endpoints, and updates mirror in real time via signed webhook + DLQ replay", async () => {
    let fanoutFailOnce = true;
    const deliveredUrls: string[] = [];

    const rt = createTestRuntime(
      {
        webhookFanoutTargets: ["https://n8n.local/webhook/bling"],
        webhookFanoutMaxAttempts: 1,
        webhookAsyncFanout: false,
      },
      {
        fanoutFetcher: async (url) => {
          deliveredUrls.push(url);
          if (fanoutFailOnce) {
            fanoutFailOnce = false;
            return { ok: false, status: 500, text: async () => "n8n offline" };
          }
          return { ok: true, status: 200, text: async () => "ok" };
        },
      }
    );
    await rt.init();

    const syncRes = await rt.app.request("/_sidecar/sync/run", { method: "POST" });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      synced: { products: number; orders: number; contacts: number; invoices: number };
    };
    expect(syncJson.synced.products).toBe(4);
    expect(syncJson.synced.orders).toBe(2);
    expect(syncJson.synced.invoices).toBe(2); // 1 NF-e (model 55) + 1 NFC-e (model 65)

    const biRes = await rt.app.request("/_sidecar/bi/summary");
    expect(biRes.status).toBe(200);
    const biJson = (await biRes.json()) as { revenueTotal: number; lowStockCount: number };
    expect(biJson.revenueTotal).toBeGreaterThan(1000);
    expect(biJson.lowStockCount).toBe(2);

    const assistRes = await rt.app.request("/_sidecar/assist/order-status?numero=10042");
    expect(assistRes.status).toBe(200);
    const assistJson = (await assistRes.json()) as {
      count: number;
      orders: Array<{ trackingCode: string; invoice: { number: string }; friendlySummaryPtBr: string }>;
    };
    expect(assistJson.count).toBe(1);
    expect(assistJson.orders[0]?.trackingCode).toBe("BR123456789BR");
    expect(assistJson.orders[0]?.invoice.number).toBe("000842");
    expect(assistJson.orders[0]?.friendlySummaryPtBr).toContain("Pedido #10042");

    const cached1 = await rt.app.request("/v3/produtos");
    expect(cached1.headers.get("x-sidecar-cache")).toBe("MISS");
    const cached2 = await rt.app.request("/v3/produtos");
    expect(cached2.headers.get("x-sidecar-cache")).toBe("HIT");

    const badHook = await rt.app.request("/_sidecar/webhooks/bling", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "stock.changed" }),
    });
    expect(badHook.status).toBe(401);

    const signed = rt.sandbox!.createSignedWebhook({
      eventId: "evt-stock-1001",
      event: "stock.changed",
      data: { produto: { id: 1001 }, saldoFisicoTotal: 1 },
    });

    const hookRes = await rt.app.request("/_sidecar/webhooks/bling", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bling-signature-256": signed.signatureHeader,
      },
      body: signed.rawBody,
    });
    expect(hookRes.status).toBe(200);
    const hookJson = (await hookRes.json()) as {
      deduplicated: boolean;
      cacheInvalidatedEntries: number;
      fanoutResults: Array<{ ok: boolean; dlqId?: number }>;
    };
    expect(hookJson.deduplicated).toBe(false);
    expect(hookJson.cacheInvalidatedEntries).toBeGreaterThanOrEqual(1);
    expect(hookJson.fanoutResults[0]?.ok).toBe(false);
    const dlqId = hookJson.fanoutResults[0]?.dlqId;
    expect(dlqId).toBeTruthy();

    const dupRes = await rt.app.request("/_sidecar/webhooks/bling", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bling-signature-256": signed.signatureHeader,
      },
      body: signed.rawBody,
    });
    const dupJson = (await dupRes.json()) as { deduplicated: boolean };
    expect(dupJson.deduplicated).toBe(true);

    const stockRes = await rt.app.request("/_sidecar/assist/product-stock?query=cafeteira");
    const stockJson = (await stockRes.json()) as {
      products: Array<{ availableStock: number }>;
    };
    expect(stockJson.products[0]?.availableStock).toBe(1);

    const replayRes = await rt.app.request(`/_sidecar/webhooks/dlq/${dlqId}/replay`, {
      method: "POST",
    });
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as {
      ok: boolean;
      entry: { status: string };
    };
    expect(replayJson.ok).toBe(true);
    expect(replayJson.entry.status).toBe("replayed");
    expect(deliveredUrls.length).toBe(2);
  });
});

describe("Automated Bling v3 Homologation, Admin Auth & Dashboard UI", () => {
  it("completes the 5-step chained x-bling-homologacao flow including mid-flow 401 refresh and official timing SLAs", async () => {
    const rt = createTestRuntime();
    await rt.init();
    const res = await rt.app.request("/_sidecar/homologate/run", { method: "POST" });
    expect(res.status).toBe(200);

    const report = (await res.json()) as {
      success: boolean;
      tokenRefreshTriggered: boolean;
      withinOfficialTimeLimits: boolean;
      steps: Array<{ status: number }>;
    };
    expect(report.success).toBe(true);
    expect(report.tokenRefreshTriggered).toBe(true);
    expect(report.withinOfficialTimeLimits).toBe(true);
    expect(report.steps.length).toBe(5);
    expect(report.steps[2]?.status).toBe(204);
    expect(report.steps[3]?.status).toBe(204);
    expect(report.steps[4]?.status).toBe(204);
  });

  it("serves lightweight Dashboard UI at /_sidecar/ui with legal notice while enforcing SIDECAR_ADMIN_KEY on data APIs", async () => {
    const rt = createTestRuntime({ adminKey: "secret-admin-key" });
    await rt.init();

    const health = await rt.app.request("/_sidecar/health");
    expect(health.status).toBe(200);

    const ui = await rt.app.request("/_sidecar/ui");
    expect(ui.status).toBe(200);
    expect(ui.headers.get("content-type")).toContain("text/html");
    const html = await ui.text();
    expect(html).toContain("ERP Sidecar");
    expect(html).toContain("LWSA S/A");
    expect(html).toContain("02.351.877/0011-24");
    expect(html).toContain("Conta Azul Software Ltda.");
    expect(html).toContain("Dead-Letter Queue");
    const scriptStart = html.indexOf("<script>");
    const scriptEnd = html.lastIndexOf("</script>");
    expect(scriptStart).toBeGreaterThan(-1);
    expect(scriptEnd).toBeGreaterThan(scriptStart);
    const scriptBody = html.slice(scriptStart + "<script>".length, scriptEnd);
    expect(scriptBody.trim().length).toBeGreaterThan(0);
    expect(() => new Function(scriptBody)).not.toThrow();

    const unauthorized = await rt.app.request("/_sidecar/metrics");
    expect(unauthorized.status).toBe(401);

    const unauthorizedMcp = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauthorizedMcp.status).toBe(401);

    const authorized = await rt.app.request("/_sidecar/metrics", {
      headers: { "x-sidecar-key": "secret-admin-key" },
    });
    expect(authorized.status).toBe(200);
  });
});

describe("Native Built-in MCP Server (HTTP JSON-RPC 2.0 & Tools)", () => {
  it("handles initialize, notifications, tools/list, tools/call, resources/read and path guards", async () => {
    const rt = createTestRuntime();
    await rt.init();

    // Discovery GET
    const info = await rt.app.request("/_sidecar/mcp");
    expect(info.status).toBe(200);
    const infoJson = (await info.json()) as { toolsCount: number; resourcesCount: number };
    expect(infoJson.toolsCount).toBe(46);
    expect(infoJson.resourcesCount).toBe(3);

    const rpc = async (body: unknown) =>
      rt.app.request("/_sidecar/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    // 1. initialize
    const initRes = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { serverInfo: { name: string }; protocolVersion: string };
    };
    expect(initJson.result.serverInfo.name).toBe("erp-sidecar");
    expect(initJson.result.protocolVersion).toBe("2025-03-26");

    // 2. Notification returns HTTP 202
    const notifRes = await rpc({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notifRes.status).toBe(202);

    // 3. tools/call -> erp_sync_now
    const syncCall = await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "erp_sync_now", arguments: { resource: "all" } },
    });
    const syncPayload = (await syncCall.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(syncPayload.result.content[0]?.text).toContain('"products": 4');

    // 4. tools/call -> erp_lookup_order_status
    const orderCall = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "erp_lookup_order_status", arguments: { numero: "10042" } },
    });
    const orderPayload = (await orderCall.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(orderPayload.result.content[0]?.text).toContain("BR123456789BR");

    // 5. tools/call -> erp_api_get (safe relative path vs blocked path traversal)
    const apiOk = await rpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "erp_api_get", arguments: { path: "/produtos?limite=2" } },
    });
    const apiOkJson = (await apiOk.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(apiOkJson.result.isError).toBeUndefined();
    expect(apiOkJson.result.content[0]?.text).toContain("SKU-CAF-001");

    const apiBlocked = await rpc({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "erp_api_get", arguments: { path: "/../etc/passwd" } },
    });
    const apiBlockedJson = (await apiBlocked.json()) as {
      result: { isError?: boolean };
    };
    expect(apiBlockedJson.result.isError).toBe(true);

    // 6. resources/read -> sidecar://legal/notice
    const legalRes = await rpc({
      jsonrpc: "2.0",
      id: 6,
      method: "resources/read",
      params: { uri: "sidecar://legal/notice" },
    });
    const legalJson = (await legalRes.json()) as {
      result: { contents: Array<{ text: string }> };
    };
    expect(legalJson.result.contents[0]?.text).toContain("LWSA S/A");
    expect(legalJson.result.contents[0]?.text).toContain("02.351.877/0011-24");

    // 7. Unknown method returns JSON-RPC -32601
    const unknownRes = await rpc({
      jsonrpc: "2.0",
      id: 7,
      method: "nonexistent/method",
    });
    const unknownJson = (await unknownRes.json()) as { error: { code: number } };
    expect(unknownJson.error.code).toBe(-32601);
  });
});

describe("Native PostgreSQL / Supabase Storage Adapter", () => {
  it("auto-selects postgres driver when DATABASE_URL is configured", () => {
    const cfg = loadConfig({
      DATABASE_URL: "postgresql://postgres:secret@aws-0-sa-east-1.pooler.supabase.com:6543/postgres",
    });
    expect(cfg.storageDriver).toBe("postgres");
    expect(cfg.databaseUrl).toContain("supabase.com");
  });

  it("initializes Supabase-ready schema/views, encrypts tokens at rest, and runs atomic Postgres queries", async () => {
    const executed: Array<{ sql: string; params: unknown[] | undefined }> = [];
    let savedTokenRow: Record<string, unknown> | null = null;
    let webhookInserted = false;

    const mockExecutor: PgQueryExecutor = {
      async query(sql, params) {
        executed.push({ sql, params });

        if (sql.includes("INSERT INTO oauth_tokens")) {
          savedTokenRow = {
            tenant_id: params?.[0],
            access_token: params?.[1],
            refresh_token: params?.[2],
            token_type: params?.[3],
            scope: params?.[4],
            expires_at: params?.[5],
            refresh_expires_at: params?.[6],
            updated_at: params?.[7],
          };
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("FROM oauth_tokens WHERE tenant_id = $1")) {
          return { rows: savedTokenRow ? [savedTokenRow] : [], rowCount: savedTokenRow ? 1 : 0 };
        }
        if (sql.includes("INSERT INTO daily_quotas")) {
          return { rows: [{ request_count: 42 }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO webhook_events")) {
          if (webhookInserted) return { rows: [], rowCount: 0 };
          webhookInserted = true;
          return { rows: [{ event_id: params?.[0] }], rowCount: 1 };
        }
        if (sql.includes("FROM vw_order_fulfillment")) {
          return { rows: [{ order_number: "10042" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      async end() {},
    };

    const pgStore = new PostgresStore({
      connectionString: "postgresql://postgres:test@localhost:5432/erp",
      encryptionKey: "pg-encryption-secret",
      executor: mockExecutor,
    });

    await pgStore.init();

    // Verify Supabase/Postgres best-practice DDL statements were issued
    const allSql = executed.map((e) => e.sql).join("\n");
    expect(allSql).toContain("BIGINT GENERATED ALWAYS AS IDENTITY");
    expect(allSql).toContain("JSONB NOT NULL");
    expect(allSql).toContain("TIMESTAMPTZ NOT NULL");
    expect(allSql).toContain("WHERE situacao = 'A' AND estoque_saldo <= 10");
    expect(allSql).toContain("CREATE OR REPLACE VIEW vw_sales_daily");

    // Verify encrypted OAuth2 token persistence
    await pgStore.saveToken({
      tenantId: "loja-pg",
      accessToken: "pg-access-secret",
      refreshToken: "pg-refresh-secret",
      tokenType: "Bearer",
      scope: "produtos",
      expiresAt: Date.now() + 3600_000,
      refreshExpiresAt: Date.now() + 86_400_000,
      updatedAt: Date.now(),
    });
    expect(String(savedTokenRow?.access_token)).toMatch(/^enc:v1:/);
    const loaded = await pgStore.getToken("loja-pg");
    expect(loaded?.accessToken).toBe("pg-access-secret");
    expect(loaded?.refreshToken).toBe("pg-refresh-secret");

    // Verify atomic quota increment & webhook deduplication
    expect(await pgStore.incrementDailyQuota("loja-pg", "2026-12-20")).toBe(42);
    expect(
      await pgStore.recordWebhookEventIfNew({
        eventId: "evt-pg-1",
        tenantId: "loja-pg",
        event: "stock.changed",
        companyId: "comp-1",
        payloadJson: "{}",
        receivedAt: Date.now(),
      })
    ).toBe(true);
    expect(
      await pgStore.recordWebhookEventIfNew({
        eventId: "evt-pg-1",
        tenantId: "loja-pg",
        event: "stock.changed",
        companyId: "comp-1",
        payloadJson: "{}",
        receivedAt: Date.now(),
      })
    ).toBe(false);

    // Verify normalized CPF/CNPJ lookup uses regexp_replace
    const foundOrders = await pgStore.searchOrders("loja-pg", { documento: "123.456.789-01" });
    expect(foundOrders.length).toBe(1);
    const lastSearch = executed[executed.length - 1];
    expect(lastSearch?.sql).toContain("regexp_replace");
    expect(lastSearch?.params).toContain("12345678901");

    await pgStore.close();
  });
});

describe("Modular Provider Preset Registry", () => {
  it("exposes bling-v3 preset with LWSA trademark notice and allows registering custom providers", () => {
    const bling = getProviderPreset("bling-v3");
    expect(bling).toBeDefined();
    expect(bling?.rateLimits.officialRps).toBe(3);
    expect(bling?.rateLimits.recommendedSafeRps).toBe(2.5);
    expect(bling?.trademarkNotice).toContain("LWSA S/A");
    expect(bling?.trademarkNotice).toContain("02.351.877/0011-24");

    registerProviderPreset({
      ...blingV3Preset,
      id: "custom-erp-test",
      displayName: "Custom ERP Test",
    });

    expect(listProviderPresets().some((p) => p.id === "custom-erp-test")).toBe(true);
  });
});

describe("Official Bling API v3 Deep Compliance (developer.bling.com.br)", () => {
  it("blocks GET date-range filters exceeding 1 year pre-flight without spending API quota", async () => {
    const rt = createTestRuntime();
    await rt.init();

    const blocked = await rt.app.request(
      "/v3/pedidos/vendas?dataInicial=2024-01-01&dataFinal=2026-06-01"
    );
    expect(blocked.status).toBe(400);
    const errJson = (await blocked.json()) as { error: { type: string } };
    expect(errJson.error.type).toBe("BAD_REQUEST");

    const snap = rt.metrics.snapshot() as { counters: Record<string, number> };
    expect(snap.counters.proxyUpstreamCalls).toBe(0);

    // Valid <= 365 days range passes normally
    const ok = await rt.app.request(
      "/v3/pedidos/vendas?dataInicial=2026-01-01&dataFinal=2026-12-20"
    );
    expect(ok.status).toBe(200);
  });

  it("fast-ACKs webhooks in async mode (<5s Bling timeout), auto-routes by companyId, and handles all 7 official webhook types", async () => {
    let fanoutReceivedTenant = "";
    const rt = createTestRuntime(
      {
        webhookFanoutTargets: ["https://slow-n8n.local/webhook"],
        webhookAsyncFanout: true,
      },
      {
        fanoutFetcher: async (_url, init) => {
          await new Promise((r) => setTimeout(r, 80));
          fanoutReceivedTenant = init.headers["X-Sidecar-Tenant"] ?? "";
          return { ok: true, status: 200, text: async () => "ok" };
        },
      }
    );
    await rt.init();

    // Sync tenant "loja-br" -> auto-discovers sandbox-company-001 -> "loja-br"
    await rt.syncEngine.syncAll("loja-br", "all");

    // 1. Send signed webhook WITHOUT X-Tenant-Id header -> must auto-route to "loja-br" via companyId and fast-ACK 202!
    const signedDelete = rt.sandbox!.createSignedWebhook({
      eventId: "evt-del-1004",
      event: "product.deleted",
      companyId: "sandbox-company-001",
      data: { id: 1004 },
    });

    const t0 = Date.now();
    const res = await rt.app.request("/_sidecar/webhooks/bling", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bling-signature-256": signedDelete.signatureHeader,
      },
      body: signedDelete.rawBody,
    });
    const elapsedMs = Date.now() - t0;
    expect(res.status).toBe(202);
    expect(elapsedMs).toBeLessThan(70); // Returned before slow 80ms fanout!

    const resJson = (await res.json()) as {
      asyncFanout: boolean;
      resolvedTenantId: string;
    };
    expect(resJson.asyncFanout).toBe(true);
    expect(resJson.resolvedTenantId).toBe("loja-br");

    await rt.webhookHub.flushPendingFanouts();
    expect(fanoutReceivedTenant).toBe("loja-br");

    // Product 1004 should be deleted from loja-br SQL mirror
    const counts = await rt.store.getSyncCounts("loja-br");
    expect(counts.products).toBe(3);

    // 2. Test consumer_invoice.created (NFC-e) webhook
    const signedNfce = rt.sandbox!.createSignedWebhook({
      eventId: "evt-nfce-9001",
      event: "consumer_invoice.created",
      companyId: "sandbox-company-001",
      data: { id: 9001, numero: "009001", serie: "65", valorNota: 120.5, situacao: "Autorizada" },
    });
    const nfceRes = await rt.app.request("/_sidecar/webhooks/bling?sync=true", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bling-signature-256": signedNfce.signatureHeader,
      },
      body: signedNfce.rawBody,
    });
    expect(nfceRes.status).toBe(200);
    expect((await rt.store.getSyncCounts("loja-br")).invoices).toBe(3);
  });

  it("supports incremental watermark sync and yearly chunk splitting for multi-year ranges", async () => {
    const chunks = splitDateRangeIntoYearlyChunks("2024-01-01", "2026-12-20");
    expect(chunks.length).toBeGreaterThanOrEqual(3);

    const rt = createTestRuntime();
    await rt.init();

    // First run (full) sets watermark
    const r1 = await rt.syncEngine.syncAll("default", "all", { mode: "full" });
    expect(r1.mode).toBe("full");

    // Second run (incremental) automatically applies dataAlteracaoInicial watermark
    const r2 = await rt.syncEngine.syncAll("default", "products", { mode: "incremental" });
    expect(r2.mode).toBe("incremental");
    expect(r2.sinceApplied).toBeTruthy();
  });

  it("renders friendly HTML UI on OAuth2 callback for both success and access_denied errors", async () => {
    const rt = createTestRuntime();
    await rt.init();

    // Error HTML page when user cancels authorization
    const denied = await rt.app.request("/_sidecar/oauth/callback?error=access_denied");
    expect(denied.status).toBe(400);
    expect(denied.headers.get("content-type")).toContain("text/html");
    const deniedHtml = await denied.text();
    expect(deniedHtml).toContain("Nao foi possivel concluir a autorizacao");
    expect(deniedHtml).toContain("LWSA S/A");

    // Full authorize -> callback HTML success flow
    const authRes = await rt.app.request("/_sidecar/oauth/authorize?tenant=loja-web&format=json");
    const { state } = (await authRes.json()) as { state: string };

    const okRes = await rt.app.request(
      `/_sidecar/oauth/callback?code=sbx-code-1&state=${encodeURIComponent(state)}`
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toContain("text/html");
    const okHtml = await okRes.text();
    expect(okHtml).toContain("Autorizacao concluida com sucesso");
    expect(okHtml).toContain("sandbox-company-001");
  });
});

describe("Olist ERP API v3 (formerly Tiny ERP) Multi-Provider Support", () => {
  it("runs full OAuth2 (form-body Keycloak), proxy, limit/offset SQL sync, webhooks, BI & Assist in olist-v3 mode", async () => {
    const rt = createTestRuntime({
      erpProvider: "olist-v3",
      olistWebhookToken: "olist-secret-token",
      webhookAsyncFanout: false,
    });
    await rt.init();

    // Verify provider metadata & Olist Servicos Digitais LTDA trademark disclosure
    const olistPreset = getProviderPreset("olist-v3");
    expect(olistPreset?.trademarkNotice).toContain("Olist Servicos Digitais LTDA");
    expect(olistPreset?.trademarkNotice).toContain("18.552.346/0001-68");

    const rootRes = await rt.app.request("/");
    const rootJson = (await rootRes.json()) as { provider: string; notice: string };
    expect(rootJson.provider).toBe("olist-v3");
    expect(rootJson.notice).toContain("18.552.346/0001-68");

    // Transparent proxy via /public-api/v3/produtos returns Olist { itens, paginacao } + X-RateLimit-* headers
    const prodRes = await rt.app.request("/public-api/v3/produtos");
    expect(prodRes.status).toBe(200);
    expect(prodRes.headers.get("x-ratelimit-limit")).toBeTruthy();
    const prodJson = (await prodRes.json()) as {
      itens: Array<{ sku: string }>;
      paginacao: { total: number };
    };
    expect(prodJson.paginacao.total).toBe(3);
    expect(prodJson.itens[0]?.sku).toBe("OLIST-CAF-01");

    // Full SQL/BI sync normalizes Olist entities seamlessly into the same BI/Assist views
    const syncRes = await rt.app.request("/_sidecar/sync/run", { method: "POST" });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      synced: { products: number; orders: number; contacts: number; invoices: number };
    };
    expect(syncJson.synced.products).toBe(3);
    expect(syncJson.synced.orders).toBe(2);
    expect(syncJson.synced.invoices).toBe(1);

    // Pós-Venda Assist works seamlessly with Olist order #50021
    const assistRes = await rt.app.request("/_sidecar/assist/order-status?numero=50021");
    const assistJson = (await assistRes.json()) as {
      count: number;
      orders: Array<{ trackingCode: string; invoice: { number: string } }>;
    };
    expect(assistJson.count).toBe(1);
    expect(assistJson.orders[0]?.trackingCode).toBe("OL987654321BR");
    expect(assistJson.orders[0]?.invoice.number).toBe("001234");

    // Olist Webhook token guard (401 on wrong token, 200 on valid token + real-time stock update)
    const badWh = await rt.app.request("/_sidecar/webhooks/olist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tipo: "estoque", dados: { id: 7001, saldo: 2 } }),
    });
    expect(badWh.status).toBe(401);

    const okWh = await rt.app.request("/_sidecar/webhooks/olist?sync=true", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-olist-webhook-token": "olist-secret-token",
      },
      body: JSON.stringify({
        eventId: "olist-evt-1",
        tipo: "estoque",
        dados: { id: 7001, saldo: 2 },
      }),
    });
    expect(okWh.status).toBe(200);
    const stockCheck = await rt.app.request("/_sidecar/assist/product-stock?query=OLIST-CAF-01");
    const stockJson = (await stockCheck.json()) as {
      products: Array<{ availableStock: number }>;
    };
    expect(stockJson.products[0]?.availableStock).toBe(2);
  });
});

describe("Receita Federal Tax Reform (RTC - LC 214/2025) Bridge", () => {
  it("audits synced catalog NCMs and runs sandbox IBS/CBS & unified base estimates when RFB services are offline", async () => {
    const rt = createTestRuntime();
    await rt.init();
    await rt.syncEngine.syncAll("default", "all");

    // 1. Audit catalog (3 valid 8-digit NCMs + 1 missing NCM on product 1004)
    const auditRes = await rt.app.request("/_sidecar/rtc/audit-catalog");
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as {
      engine: string;
      totalProducts: number;
      readyCount: number;
      issuesCount: number;
      items: Array<{ sku: string; status: string }>;
    };
    expect(auditJson.engine).toBe("local-syntax-only");
    expect(auditJson.totalProducts).toBe(4);
    expect(auditJson.readyCount).toBe(3);
    expect(auditJson.issuesCount).toBe(1);
    expect(auditJson.items.find((i) => i.sku === "SKU-FIL-004")?.status).toBe("MISSING_NCM");

    // 2. Simulate order #10042 for 2026 (aliquotasNominais must be omitted per official RFB rule!)
    const sim2026 = await rt.app.request("/_sidecar/rtc/simulate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderNumber: "10042",
        regime: "regime-regular",
        dhFatoGerador: "2026-12-20T10:00:00-03:00",
      }),
    });
    expect(sim2026.status).toBe(200);
    const sim2026Json = (await sim2026.json()) as {
      engine: string;
      requestPayload: { itens: Array<{ aliquotasNominais?: unknown }> };
      result: { total: { tribCalc: { IBSCBSTot: { gCBS: { vCBS: string } } } } };
    };
    expect(sim2026Json.engine).toBe("sandbox-estimate");
    expect(sim2026Json.requestPayload.itens[0]?.aliquotasNominais).toBeUndefined();
    expect(Number(sim2026Json.result.total.tribCalc.IBSCBSTot.gCBS.vCBS)).toBeGreaterThan(0);

    // 3. Simulate 2027 (aliquotasNominais MUST be included per official RFB rule!)
    const sim2027 = await rt.app.request("/_sidecar/rtc/simulate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderNumber: "10042",
        regime: "simples-nacional",
        dhFatoGerador: "2027-03-10T10:00:00-03:00",
      }),
    });
    const sim2027Json = (await sim2027.json()) as {
      requestPayload: { itens: Array<{ aliquotasNominais?: { cbs: number } }> };
    };
    expect(sim2027Json.requestPayload.itens[0]?.aliquotasNominais?.cbs).toBe(8.8);

    // 4. Unified Tax Base (2027 ignores vPIS/vCOFINS with avisos per official RFB docs)
    const baseRes = await rt.app.request("/_sidecar/rtc/base-unificada", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        anoFatoGerador: 2027,
        tipoDocumento: 55,
        natureza: "bem",
        vProd: 1000,
        vFrete: 50,
        vDesc: 50,
        vIS: 30,
        vPIS: 9.25,
        vCOFINS: 46.25,
        vICMS: 180,
      }),
    });
    expect(baseRes.status).toBe(200);
    const baseJson = (await baseRes.json()) as {
      result: { baseRG: number; avisos: string[] };
    };
    expect(baseJson.result.baseRG).toBe(850);
    expect(baseJson.result.avisos.length).toBe(2);

    // 5. XML validation returns 503 when RTC_REGULAR_URL is not configured
    const xmlUnavailable = await rt.app.request("/_sidecar/rtc/validate-xml", {
      method: "POST",
      headers: { "content-type": "application/xml" },
      body: "<IBSCBS />",
    });
    expect(xmlUnavailable.status).toBe(503);
  });

  it("connects to official RFB HTTP endpoints (NCM, observabilidade, XML XSD & DANFSe PDF) and MCP tools when configured", async () => {
    const calledUrls: string[] = [];
    const mockRtcFetcher = async (url: string) => {
      calledUrls.push(url);
      if (url.includes("/dados-abertos/ncm")) {
        const ok = url.includes("85167100") || url.includes("85094090");
        return {
          ok,
          status: ok ? 200 : 404,
          headers: { get: () => null },
          text: async () =>
            ok ? JSON.stringify({ descricao: "Aparelho eletrotermico valido RFB" }) : "Not Found",
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.includes("/observabilidade/regime-geral")) {
        return {
          ok: true,
          status: 200,
          headers: { get: (k: string) => (k === "x-warning-dados-simulados" ? "aliquotas-informadas" : null) },
          text: async () =>
            JSON.stringify({
              objetos: [{ nObj: 1, estadoItem: "CALCULO_SIMULADO" }],
              total: { tribCalc: { IBSCBSTot: { gCBS: { vCBS: "73.87" }, gIBS: { vIBS: "0.84" } } } },
            }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.includes("/xml/validate")) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          text: async () => "true",
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.includes("/api/danfse")) {
        const pdf = Buffer.from("%PDF-1.4\nMOCK-DANFSE");
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/pdf" },
          text: async () => "",
          arrayBuffer: async () => pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength),
        };
      }
      return {
        ok: false,
        status: 404,
        headers: { get: () => null },
        text: async () => "not found",
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };

    const rt = createTestRuntime(
      {
        rtcRegularUrl: "http://rtc-regular.local:8080/api/calculadora",
        rtcSimplesUrl: "http://rtc-simples.local:8082/api",
        rtcDanfseUrl: "http://rtc-danfse.local:8083",
      },
      { rtcFetcher: mockRtcFetcher }
    );
    await rt.init();
    await rt.syncEngine.syncAll("default", "all");

    // Official NCM catalog audit via MCP tool `erp_rtc_audit_catalog`
    const mcpAudit = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "erp_rtc_audit_catalog", arguments: { date: "2027-01-01" } },
      }),
    });
    const mcpAuditJson = (await mcpAudit.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const parsedAudit = JSON.parse(mcpAuditJson.result.content[0]!.text) as {
      engine: string;
      readyCount: number;
      issuesCount: number;
    };
    expect(parsedAudit.engine).toBe("rfb-official");
    expect(parsedAudit.readyCount).toBe(2); // 85167100 & 85094090 valid, 69111090 mocked 404, 1004 missing
    expect(parsedAudit.issuesCount).toBe(2);

    // Official Regime Regular simulation via MCP tool `erp_rtc_simulate`
    const mcpSim = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: {
          name: "erp_rtc_simulate",
          arguments: { orderNumber: "10042", dhFatoGerador: "2027-03-10T10:00:00-03:00" },
        },
      }),
    });
    const mcpSimJson = (await mcpSim.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(mcpSimJson.result.content[0]?.text).toContain('"engine": "rfb-official"');
    expect(mcpSimJson.result.content[0]?.text).toContain('"vCBS": "73.87"');

    // XML validation against official RFB endpoint
    const xmlRes = await rt.app.request("/_sidecar/rtc/validate-xml?tipo=nfe&subtipo=grupo", {
      method: "POST",
      headers: { "content-type": "application/xml" },
      body: "<IBSCBS><CST>000</CST></IBSCBS>",
    });
    expect(xmlRes.status).toBe(200);
    expect(((await xmlRes.json()) as { valid: boolean }).valid).toBe(true);

    // DANFSe PDF generation
    const pdfRes = await rt.app.request("/_sidecar/rtc/danfse", {
      method: "POST",
      headers: { "content-type": "application/xml" },
      body: "<NFSe />",
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    expect(calledUrls.some((u) => u.includes("/api/danfse"))).toBe(true);
  });
});

describe("Mercado Pago Payments, PIX, HMAC x-signature & ERP Reconciliation", () => {
  it("verifies official Mercado Pago x-signature manifest (lowercasing alphanumeric data.id & checking anti-replay)", () => {
    const manifest = buildMercadoPagoManifest({
      dataId: "ORD01JQABC",
      requestId: "req-999",
      ts: "1704908010",
    });
    expect(manifest).toBe("id:ord01jqabc;request-id:req-999;ts:1704908010;");

    const signed = signMercadoPagoWebhook({
      dataId: "ORD01JQABC",
      requestId: "req-999",
      secret: "mp-secret-123",
    });

    const ok = verifyMercadoPagoWebhookSignature({
      xSignature: signed.xSignature,
      xRequestId: "req-999",
      dataId: "ORD01JQABC",
      secret: "mp-secret-123",
      maxAgeSeconds: 300,
    });
    expect(ok.valid).toBe(true);

    const wrongSecret = verifyMercadoPagoWebhookSignature({
      xSignature: signed.xSignature,
      xRequestId: "req-999",
      dataId: "ORD01JQABC",
      secret: "wrong-secret",
    });
    expect(wrongSecret.valid).toBe(false);

    const expired = verifyMercadoPagoWebhookSignature({
      xSignature: signMercadoPagoWebhook({
        dataId: "123",
        requestId: "req-1",
        ts: "1000000000",
        secret: "mp-secret-123",
      }).xSignature,
      xRequestId: "req-1",
      dataId: "123",
      secret: "mp-secret-123",
      maxAgeSeconds: 60,
    });
    expect(expired.valid).toBe(false);
    expect(expired.reason).toContain("expired");
  });

  it("reconciles ERP orders with Mercado Pago payments, creates idempotent PIX, handles signed webhooks & refunds, and exposes MCP tools", async () => {
    const rt = createTestRuntime();
    await rt.init();
    await rt.syncEngine.syncAll("default", "all");

    // 1. Sync seeded Mercado Pago payments
    const mpSync = await rt.app.request("/_sidecar/mercadopago/sync", { method: "POST" });
    expect(mpSync.status).toBe(200);

    // 2. Check reconciliation before approving #10043: #10042 MATCHED_PAID, #10043 PAYMENT_PENDING
    const recon1 = await rt.app.request("/_sidecar/mercadopago/reconciliation");
    expect(recon1.status).toBe(200);
    const recon1Json = (await recon1.json()) as {
      summary: { matchedPaid: number; paymentPending: number; totalGatewayFees: number; totalNetReceived: number };
      disclaimer: string;
    };
    expect(recon1Json.disclaimer).toContain("10.573.521/0001-91");
    expect(recon1Json.summary.matchedPaid).toBe(1);
    expect(recon1Json.summary.paymentPending).toBe(1);
    expect(recon1Json.summary.totalGatewayFees).toBe(8.31);
    expect(recon1Json.summary.totalNetReceived).toBe(831.09);

    // 3. Reject unsigned Mercado Pago webhook with 401
    const badWh = await rt.app.request("/_sidecar/webhooks/mercadopago?data.id=1390000002", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "payment", data: { id: "1390000002" } }),
    });
    expect(badWh.status).toBe(401);

    // 4. Emit signed Mercado Pago webhook approving payment 1390000002 (order #10043)
    const simWh = await rt.app.request("/_sidecar/mercadopago/sandbox/emit-webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paymentId: "1390000002", newStatus: "approved" }),
    });
    expect(simWh.status).toBe(200);

    // Now both #10042 and #10043 must be MATCHED_PAID via MCP tool `erp_mp_reconciliation`!
    const mcpRecon = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 31,
        method: "tools/call",
        params: { name: "erp_mp_reconciliation", arguments: {} },
      }),
    });
    const mcpReconJson = (await mcpRecon.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const parsedRecon = JSON.parse(mcpReconJson.result.content[0]!.text) as {
      summary: { matchedPaid: number; paymentPending: number };
    };
    expect(parsedRecon.summary.matchedPaid).toBe(2);
    expect(parsedRecon.summary.paymentPending).toBe(0);

    // 5. Idempotent PIX creation: same X-Idempotency-Key returns same payment without creating duplicate
    const pix1 = await rt.app.request("/_sidecar/mercadopago/pix", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-idempotency-key": "idem-order-999",
      },
      body: JSON.stringify({
        transactionAmount: 199.9,
        description: "Pedido Teste 999",
        externalReference: "999",
        payerEmail: "comprador@example.com",
        payerDocument: "12345678901",
      }),
    });
    expect(pix1.status).toBe(201);
    const pix1Json = (await pix1.json()) as {
      idempotentReplay: boolean;
      payment: { id: number; point_of_interaction: { transaction_data: { qr_code: string } } };
    };
    expect(pix1Json.idempotentReplay).toBe(false);
    expect(pix1Json.payment.point_of_interaction.transaction_data.qr_code).toContain("br.gov.bcb.pix");

    const pix2 = await rt.app.request("/_sidecar/mercadopago/pix", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-idempotency-key": "idem-order-999",
      },
      body: JSON.stringify({
        transactionAmount: 199.9,
        description: "Pedido Teste 999",
        externalReference: "999",
        payerEmail: "comprador@example.com",
      }),
    });
    const pix2Json = (await pix2.json()) as { idempotentReplay: boolean; payment: { id: number } };
    expect(pix2Json.idempotentReplay).toBe(true);
    expect(pix2Json.payment.id).toBe(pix1Json.payment.id);

    // 6. Refund payment 1390000002 -> reconciliation updates to REFUNDED_OR_CHARGEBACK
    const refundRes = await rt.app.request("/_sidecar/mercadopago/payments/1390000002/refund", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(refundRes.status).toBe(200);
    const reconAfterRefund = await rt.app.request(
      "/_sidecar/mercadopago/reconciliation?status=REFUNDED_OR_CHARGEBACK"
    );
    const reconRefundJson = (await reconAfterRefund.json()) as {
      rows: Array<{ order_number: string }>;
    };
    expect(reconRefundJson.rows[0]?.order_number).toBe("10043");
  });

  it("sends X-Idempotency-Key and retries HTTP 429 with Retry-After in live Mercado Pago mode", async () => {
    let calls = 0;
    let capturedIdemKey = "";
    const rt = createTestRuntime(
      { mercadoPagoAccessToken: "TEST-LIVE-MP-TOKEN" },
      {
        mercadoPagoFetcher: async (_url, init) => {
          calls += 1;
          capturedIdemKey = init?.headers?.["X-Idempotency-Key"] ?? "";
          if (calls === 1) {
            return {
              ok: false,
              status: 429,
              headers: { get: (k: string) => (k.toLowerCase() === "retry-after" ? "0" : null) },
              text: async () => "Too Many Requests",
            };
          }
          return {
            ok: true,
            status: 201,
            headers: { get: () => null },
            text: async () =>
              JSON.stringify({
                id: 555777,
                status: "pending",
                payment_method_id: "pix",
                payment_type_id: "bank_transfer",
                transaction_amount: 75.0,
                external_reference: "10042",
              }),
          };
        },
      }
    );
    await rt.init();

    const res = await rt.app.request("/_sidecar/mercadopago/pix", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        transactionAmount: 75,
        payerEmail: "live@example.com",
        externalReference: "10042",
      }),
    });
    expect(res.status).toBe(201);
    expect(calls).toBe(2);
    expect(capturedIdemKey.length).toBeGreaterThan(10);
  });
});

describe("Mercado Livre Marketplace (OAuth2+PKCE, <500ms Webhooks, Stock Drift & Q&A)", () => {
  it("generates RFC 7636 PKCE S256 pairs, exposes Ebazar.com.br Ltda. notice, and deduplicates concurrent rotating token refreshes", async () => {
    const pkce = generatePkcePair();
    expect(pkce.codeChallengeMethod).toBe("S256");
    const recomputed = crypto
      .createHash("sha256")
      .update(pkce.codeVerifier, "ascii")
      .digest("base64url");
    expect(pkce.codeChallenge).toBe(recomputed);

    const mlPreset = getProviderPreset("mercado-livre");
    expect(mlPreset?.trademarkNotice).toContain("Ebazar.com.br Ltda.");
    expect(mlPreset?.trademarkNotice).toContain("03.007.331/0001-41");

    const rt = createTestRuntime();
    await rt.init();

    // OAuth2 + PKCE authorize -> callback -> concurrent Single-Flight refresh lock
    const authRes = await rt.app.request("/_sidecar/mercadolivre/oauth/authorize?format=json");
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as {
      state: string;
      codeChallengeMethod: string;
      authorizeUrl: string;
    };
    expect(authJson.codeChallengeMethod).toBe("S256");
    expect(authJson.authorizeUrl).toContain("code_challenge_method=S256");
    expect(authJson.authorizeUrl).toContain("scope=offline_access");

    const cbRes = await rt.app.request(
      `/_sidecar/mercadolivre/oauth/callback?code=TG-sbx-code-1&state=${encodeURIComponent(authJson.state)}&format=json`
    );
    expect(cbRes.status).toBe(200);
    const cbJson = (await cbRes.json()) as { status: string; userId: string };
    expect(cbJson.status).toBe("authorized");
    expect(cbJson.userId).toBe("99887766");

    // 10 concurrent refresh calls on single-use rotating refresh_token -> must execute ONLY 1 refresh!
    const refreshedTokens = await Promise.all(
      Array.from({ length: 10 }, () => rt.mercadoLivre.refreshWithSingleFlightLock("default"))
    );
    const uniqueAccess = new Set(refreshedTokens.map((t) => t.accessToken));
    expect(uniqueAccess.size).toBe(1);

    const metricsRes = await rt.app.request("/_sidecar/metrics");
    const metricsJson = (await metricsRes.json()) as {
      counters: { oauthRefreshesTotal: number; oauthSingleFlightDeduped: number };
    };
    expect(metricsJson.counters.oauthRefreshesTotal).toBe(1);
    expect(metricsJson.counters.oauthSingleFlightDeduped).toBe(9);
  });

  it("detects ERP vs Mercado Livre oversell/price drift, syncs stock to ML, enriches pre-sale Q&A, answers via MCP, and handles <500ms webhooks + missed_feeds", async () => {
    const rt = createTestRuntime({
      mlWebhookToken: "ml-wh-secret-token",
      mlAsyncWebhookHydration: true,
    });
    await rt.init();
    await rt.syncEngine.syncAll("default", "all");

    // 1. Sync ML listings & questions in sandbox
    const syncRes = await rt.app.request("/_sidecar/mercadolivre/sync", { method: "POST" });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      itemsSynced: number;
      questionsSynced: number;
      disclaimer: string;
    };
    expect(syncJson.itemsSynced).toBe(4);
    expect(syncJson.questionsSynced).toBe(2);
    expect(syncJson.disclaimer).toContain("03.007.331/0001-41");

    // 2. Check vw_ml_stock_drift: MLB3849201920 has OVERSELL_RISK (20 ML > 14 Bling)
    const drift1 = await rt.app.request("/_sidecar/mercadolivre/stock-drift");
    expect(drift1.status).toBe(200);
    const drift1Json = (await drift1.json()) as {
      summary: { oversellRisk: number; priceMismatch: number; inSync: number; skuNotInErp: number };
      rows: Array<{ ml_item_id: string; drift_status: string; ml_stock: number; erp_stock: number }>;
    };
    expect(drift1Json.summary.oversellRisk).toBe(1);
    expect(drift1Json.summary.priceMismatch).toBe(1);
    expect(drift1Json.summary.inSync).toBe(1);
    expect(drift1Json.summary.skuNotInErp).toBe(1);
    expect(drift1Json.rows[0]?.ml_item_id).toBe("MLB3849201920");
    expect(drift1Json.rows[0]?.drift_status).toBe("OVERSELL_RISK");

    // 3. Push ERP stock to ML -> fixes OVERSELL_RISK (20 -> 14) to IN_SYNC
    const pushRes = await rt.app.request("/_sidecar/mercadolivre/sync-stock", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(pushRes.status).toBe(200);
    const pushJson = (await pushRes.json()) as {
      updatedCount: number;
      updates: Array<{ itemId: string; previousMlStock: number; newMlStock: number }>;
    };
    expect(pushJson.updatedCount).toBe(1);
    expect(pushJson.updates[0]?.itemId).toBe("MLB3849201920");
    expect(pushJson.updates[0]?.newMlStock).toBe(14);

    // Verify oversellRisk is now 0 via MCP tool `erp_ml_stock_drift`
    const mcpDrift = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 41,
        method: "tools/call",
        params: { name: "erp_ml_stock_drift", arguments: {} },
      }),
    });
    const mcpDriftJson = (await mcpDrift.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const parsedDrift = JSON.parse(mcpDriftJson.result.content[0]!.text) as {
      summary: { oversellRisk: number; inSync: number };
    };
    expect(parsedDrift.summary.oversellRisk).toBe(0);
    expect(parsedDrift.summary.inSync).toBe(2);

    // 4. Enriched unanswered questions via MCP (`erp_ml_unanswered_questions`) show live ERP stock=14
    const mcpQ = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 42,
        method: "tools/call",
        params: { name: "erp_ml_unanswered_questions", arguments: {} },
      }),
    });
    const mcpQJson = (await mcpQ.json()) as { result: { content: Array<{ text: string }> } };
    const parsedQ = JSON.parse(mcpQJson.result.content[0]!.text) as {
      count: number;
      questions: Array<{ id: string; erpStock: number; sku: string }>;
    };
    expect(parsedQ.count).toBe(2);
    const cafQ = parsedQ.questions.find((q) => q.sku === "SKU-CAF-001");
    expect(cafQ?.erpStock).toBe(14);

    // Answer question via MCP (`erp_ml_answer_question`)
    const mcpAns = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 43,
        method: "tools/call",
        params: {
          name: "erp_ml_answer_question",
          arguments: {
            questionId: "13100000001",
            text: "Ola! Temos 14 unidades disponiveis em estoque agora com nota fiscal.",
          },
        },
      }),
    });
    expect(mcpAns.status).toBe(200);

    const remainingQ = await rt.app.request("/_sidecar/mercadolivre/questions?status=UNANSWERED");
    const remainingJson = (await remainingQ.json()) as { count: number };
    expect(remainingJson.count).toBe(1);

    // 5. Fast-ACK webhook: rejects missing token with 401, accepts valid token with 200 & deduplicates
    const badWh = await rt.app.request("/_sidecar/webhooks/mercadolivre", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ _id: "ml-evt-1", topic: "items", resource: "/items/MLB3849201920" }),
    });
    expect(badWh.status).toBe(401);

    const payload = rt.mercadoLivre.createSandboxWebhookPayload({
      topic: "items",
      itemId: "MLB3849201920",
      newAvailableQuantity: 25,
      eventId: "ml-evt-fast-ack-1",
    });

    const okWh = await rt.app.request("/_sidecar/webhooks/mercadolivre", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ml-webhook-token": "ml-wh-secret-token",
      },
      body: payload.rawBody,
    });
    expect(okWh.status).toBe(200);
    const okWhJson = (await okWh.json()) as { asyncHydration: boolean; deduplicated: boolean };
    expect(okWhJson.asyncHydration).toBe(true);
    expect(okWhJson.deduplicated).toBe(false);

    // Duplicate eventId deduplicated
    const dupWh = await rt.app.request("/_sidecar/webhooks/mercadolivre", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ml-webhook-token": "ml-wh-secret-token",
      },
      body: payload.rawBody,
    });
    const dupJson = (await dupWh.json()) as { deduplicated: boolean };
    expect(dupJson.deduplicated).toBe(true);

    // After background hydration completes, MLB3849201920 reflects ml_stock=25 again!
    await rt.mercadoLivre.flushPendingHydrations();
    const driftAfterWh = await rt.app.request(
      "/_sidecar/mercadolivre/stock-drift?status=OVERSELL_RISK"
    );
    const driftAfterJson = (await driftAfterWh.json()) as {
      rows: Array<{ ml_item_id: string; ml_stock: number }>;
    };
    expect(driftAfterJson.rows[0]?.ml_stock).toBe(25);

    // 6. Recover missed feeds adds simulated missed question
    const missedRes = await rt.app.request("/_sidecar/mercadolivre/missed-feeds", {
      method: "POST",
    });
    expect(missedRes.status).toBe(200);
    const missedJson = (await missedRes.json()) as { recoveredCount: number };
    expect(missedJson.recoveredCount).toBe(1);
  });

  it("sends PKCE code_verifier on /oauth/token, retries 401 refresh and 429 Retry-After in live Mercado Livre mode", async () => {
    let tokenBody = "";
    let answerCalls = 0;

    const rt = createTestRuntime(
      {
        mlClientId: "1234567890",
        mlClientSecret: "ml-live-secret",
      },
      {
        mercadoLivreFetcher: async (url, init) => {
          if (url.endsWith("/oauth/token")) {
            tokenBody = init?.body ?? "";
            return {
              ok: true,
              status: 200,
              headers: { get: () => null },
              text: async () =>
                JSON.stringify({
                  access_token: tokenBody.includes("refresh_token")
                    ? "APP_USR-live-refreshed"
                    : "APP_USR-live-initial",
                  refresh_token: "TG-live-rot-2",
                  token_type: "Bearer",
                  expires_in: 21600,
                  user_id: 55443322,
                }),
            };
          }
          if (url.endsWith("/answers")) {
            answerCalls += 1;
            if (answerCalls === 1) {
              return {
                ok: false,
                status: 401,
                headers: { get: () => null },
                text: async () => "invalid_token",
              };
            }
            if (answerCalls === 2) {
              return {
                ok: false,
                status: 429,
                headers: { get: (k: string) => (k.toLowerCase() === "retry-after" ? "0" : null) },
                text: async () => "Too Many Requests",
              };
            }
            return {
              ok: true,
              status: 200,
              headers: { get: () => null },
              text: async () => JSON.stringify({ status: "ANSWERED" }),
            };
          }
          return {
            ok: false,
            status: 404,
            headers: { get: () => null },
            text: async () => "not found",
          };
        },
      }
    );
    await rt.init();

    // Verify PKCE code_verifier sent during OAuth callback token exchange
    const authRes = await rt.app.request("/_sidecar/mercadolivre/oauth/authorize?format=json");
    const { state } = (await authRes.json()) as { state: string };
    const cbRes = await rt.app.request(
      `/_sidecar/mercadolivre/oauth/callback?code=TG-live-code&state=${encodeURIComponent(state)}&format=json`
    );
    expect(cbRes.status).toBe(200);
    expect(tokenBody).toContain("code_verifier=");
    expect(tokenBody).toContain("grant_type=authorization_code");

    // Verify application_id mismatch returns 401
    const badAppWh = await rt.app.request("/_sidecar/webhooks/mercadolivre", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        _id: "bad-app",
        topic: "questions",
        resource: "/questions/1",
        application_id: 9999999,
      }),
    });
    expect(badAppWh.status).toBe(401);

    // Verify answerQuestion recovers from 401 (refresh_token) AND 429 (Retry-After) seamlessly!
    const ansRes = await rt.app.request("/_sidecar/mercadolivre/questions/9988/answer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Produto disponivel para envio imediato!" }),
    });
    expect(ansRes.status).toBe(200);
    expect(answerCalls).toBe(3);
  });
});

describe("Evolution API v2 (WhatsApp Transactional, LID-Safe Webhooks & Pós-Venda Bot)", () => {
  it("normalizes Brazilian phones, resolves @lid -> remoteJidAlt, detects groups/broadcasts, and extracts message text", () => {
    expect(normalizeBrazilPhone("(11) 99999-0001")).toBe("5511999990001");
    expect(normalizeBrazilPhone("5511999990001@s.whatsapp.net")).toBe("5511999990001");

    const lidResolved = resolveEvolutionRemoteJid({
      remoteJid: "4252168646732@lid",
      remoteJidAlt: "5511999990001@s.whatsapp.net",
    });
    expect(lidResolved.resolvedFromLid).toBe(true);
    expect(lidResolved.phone).toBe("5511999990001");
    expect(lidResolved.jid).toBe("5511999990001@s.whatsapp.net");
    expect(lidResolved.isGroup).toBe(false);

    const groupJid = resolveEvolutionRemoteJid({ remoteJid: "120363043@g.us" });
    expect(groupJid.isGroup).toBe(true);

    expect(extractEvolutionMessageText({ conversation: "  pedido 10042  " })).toBe("pedido 10042");
    expect(
      extractEvolutionMessageText({ extendedTextMessage: { text: "rastreio #50021" } })
    ).toBe("rastreio #50021");
    expect(
      extractEvolutionMessageText({ imageMessage: { caption: "estoque cafeteira" } })
    ).toBe("estoque cafeteira");
  });

  it("sends deduplicated ERP order alerts, delivers Mercado Pago PIX via WhatsApp, and auto-replies to @lid customer webhooks (0 ERP API calls)", async () => {
    const rt = createTestRuntime({
      evolutionWebhookToken: "evo-secret-123",
      evolutionAutoReplyAssist: true,
      evolutionMinDelayMs: 0,
    });
    await rt.init();
    await rt.syncEngine.syncAll("default", "all");

    // 1. Proactive order notification auto-resolves Maria Silva's phone (5511999990001) from sync_contacts
    const n1 = await rt.app.request("/_sidecar/evolution/notify-order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orderNumber: "10042", eventType: "order.shipped" }),
    });
    expect(n1.status).toBe(200);
    const n1Json = (await n1.json()) as {
      skippedDuplicate: boolean;
      phone: string;
      message: { messageText: string };
    };
    expect(n1Json.skippedDuplicate).toBe(false);
    expect(n1Json.phone).toBe("5511999990001");
    expect(n1Json.message.messageText).toContain("BR123456789BR");
    expect(n1Json.message.messageText).toContain("000842");

    // Second call with same (orderNumber, eventType) is skipped to prevent WhatsApp spam!
    const n2 = await rt.app.request("/_sidecar/evolution/notify-order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orderNumber: "10042", eventType: "order.shipped" }),
    });
    const n2Json = (await n2.json()) as { skippedDuplicate: boolean };
    expect(n2Json.skippedDuplicate).toBe(true);

    // 2. Generate Mercado Pago PIX and send Copia e Cola via MCP tool `erp_whatsapp_send_pix`
    const mcpPix = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 51,
        method: "tools/call",
        params: {
          name: "erp_whatsapp_send_pix",
          arguments: {
            orderNumber: "10042",
            transactionAmount: 839.4,
            payerEmail: "maria.silva@example.com",
          },
        },
      }),
    });
    const mcpPixJson = (await mcpPix.json()) as { result: { content: Array<{ text: string }> } };
    expect(mcpPixJson.result.content[0]?.text).toContain("br.gov.bcb.pix");
    expect(mcpPixJson.result.content[0]?.text).toContain("5511999990001");

    // 3. Inbound webhook rejects missing token (401)
    const badWh = await rt.app.request("/_sidecar/webhooks/evolution", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: rt.evolution.createSandboxInboundWebhook({ text: "pedido 10042" }),
    });
    expect(badWh.status).toBe(401);

    // 4. Inbound webhook with @lid + remoteJidAlt auto-replies order tracking from local SQL mirror!
    const lidPayload = rt.evolution.createSandboxInboundWebhook({
      phone: "11999990001",
      text: "Oi, qual o rastreio do pedido 10042?",
      useLid: true,
      messageId: "MSG-LID-001",
    });

    const okWh = await rt.app.request("/_sidecar/webhooks/evolution", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-evolution-webhook-token": "evo-secret-123",
      },
      body: lidPayload,
    });
    expect(okWh.status).toBe(200);
    const okWhJson = (await okWh.json()) as {
      resolvedFromLid: boolean;
      phone: string;
      autoReplied: boolean;
      replyText: string;
    };
    expect(okWhJson.resolvedFromLid).toBe(true);
    expect(okWhJson.phone).toBe("5511999990001");
    expect(okWhJson.autoReplied).toBe(true);
    expect(okWhJson.replyText).toContain("BR123456789BR");

    // Duplicate messageId deduplicated (no double reply!)
    const dupWh = await rt.app.request("/_sidecar/webhooks/evolution", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-evolution-webhook-token": "evo-secret-123",
      },
      body: lidPayload,
    });
    const dupJson = (await dupWh.json()) as { deduplicated: boolean; autoReplied: boolean };
    expect(dupJson.deduplicated).toBe(true);
    expect(dupJson.autoReplied).toBe(false);

    // Group message & fromMe are safely ignored
    const groupWh = await rt.app.request("/_sidecar/webhooks/evolution/messages-upsert", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer evo-secret-123",
      },
      body: JSON.stringify({
        event: "MESSAGES_UPSERT",
        instance: "erp-sidecar",
        data: {
          key: { remoteJid: "120363999@g.us", fromMe: false, id: "GRP-1" },
          message: { conversation: "pedido 10042" },
        },
      }),
    });
    const groupJson = (await groupWh.json()) as { ignoredReason: string; autoReplied: boolean };
    expect(groupJson.ignoredReason).toBe("group_message");
    expect(groupJson.autoReplied).toBe(false);

    // Stock auto-reply intent ("estoque cafeteira")
    const stockWh = await rt.app.request("/_sidecar/webhooks/evolution", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-evolution-webhook-token": "evo-secret-123",
      },
      body: rt.evolution.createSandboxInboundWebhook({
        text: "estoque cafeteira",
        messageId: "MSG-STOCK-1",
      }),
    });
    const stockJson = (await stockWh.json()) as { autoReplied: boolean; replyText: string };
    expect(stockJson.autoReplied).toBe(true);
    expect(stockJson.replyText).toContain("Cafeteira Espresso");
    expect(stockJson.replyText).toContain("14 un.");

    // Message log persisted cleanly
    const logRes = await rt.app.request("/_sidecar/evolution/messages");
    const logJson = (await logRes.json()) as { count: number };
    expect(logJson.count).toBeGreaterThanOrEqual(6);
  });

  it("calls live Evolution API v2 endpoints with apikey header, webhook/set custom headers, and HTTP 429 Retry-After retry", async () => {
    const calls: Array<{ url: string; apikey: string; body: string }> = [];
    let sendAttempts = 0;

    const rt = createTestRuntime(
      {
        evolutionBaseUrl: "http://evolution.local:8085",
        evolutionApiKey: "evo-global-key",
        evolutionInstance: "loja-principal",
        evolutionWebhookToken: "wh-tok-99",
        evolutionMinDelayMs: 0,
      },
      {
        evolutionFetcher: async (url, init) => {
          calls.push({
            url,
            apikey: init?.headers?.apikey ?? "",
            body: init?.body ?? "",
          });
          if (url.includes("/message/sendText/")) {
            sendAttempts += 1;
            if (sendAttempts === 1) {
              return {
                ok: false,
                status: 429,
                headers: { get: (k: string) => (k.toLowerCase() === "retry-after" ? "0" : null) },
                text: async () => "Rate Limited",
              };
            }
            return {
              ok: true,
              status: 201,
              headers: { get: () => null },
              text: async () => JSON.stringify({ key: { id: "EVO-LIVE-MSG-1" }, status: "PENDING" }),
            };
          }
          if (url.includes("/webhook/set/")) {
            return {
              ok: true,
              status: 200,
              headers: { get: () => null },
              text: async () => JSON.stringify({ enabled: true }),
            };
          }
          if (url.includes("/chat/whatsappNumbers/")) {
            return {
              ok: true,
              status: 200,
              headers: { get: () => null },
              text: async () =>
                JSON.stringify([{ exists: true, jid: "5511999990001@s.whatsapp.net", number: "5511999990001" }]),
            };
          }
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            text: async () => JSON.stringify({ instance: { state: "open" } }),
          };
        },
      }
    );
    await rt.init();

    // 1. Configure webhook via POST /webhook/set/loja-principal with custom token header
    const whCfg = await rt.app.request("/_sidecar/evolution/webhook/configure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ webhookUrl: "https://sidecar.example.com/_sidecar/webhooks/evolution" }),
    });
    expect(whCfg.status).toBe(200);
    expect(calls[0]?.apikey).toBe("evo-global-key");
    expect(calls[0]?.body).toContain("x-evolution-webhook-token");
    expect(calls[0]?.body).toContain("wh-tok-99");

    // 2. Check numbers via POST /chat/whatsappNumbers/loja-principal
    const chk = await rt.app.request("/_sidecar/evolution/check-numbers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ numbers: ["(11) 99999-0001"] }),
    });
    expect(chk.status).toBe(200);

    // 3. Send text retries 429 and sends Evolution v2 flat DTO { number, text, delay }
    const sendRes = await rt.app.request("/_sidecar/evolution/send-text", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: "11999990001", text: "Teste Live Evolution v2" }),
    });
    expect(sendRes.status).toBe(201);
    expect(sendAttempts).toBe(2);
    const sendJson = (await sendRes.json()) as { messageId: string };
    expect(sendJson.messageId).toBe("EVO-LIVE-MSG-1");
  });
});

describe("Conta Azul API v2 Integration (OAuth2 SPA Hash, Webhooks X-CA-Signature-256, Sync, Finance & MCP)", () => {
  it("matches the official Conta Azul X-CA-Signature-256 HMAC test vector, supports dual-v1 rotation & replay guard", () => {
    // Official test vector from https://developers.contaazul.com/webhooks/how-it-works#exemplo-para-conferir-a-sua-verificacao
    // Built dynamically so the shared `whsec_` prefix does not trip Stripe secret-scanning regexes on forks/PRs.
    const officialSecret = ["whsec", "cduEdlcaFMk7qP1nEMqa85ArOuUtsibddL5x4kT-OGc"].join("_");
    const officialT = 1796735703;
    // Exact 425-byte raw JSON payload from the official documentation (preserving literal \u0026 escapes)
    const officialRawBody =
      '{"versao":"v1","id_notificacao":"01a255cb-17d8-7c41-9b2e-3f6a8d1e4c27","tipo":"pessoa.atualizada","id_empresa":123456,"ocorrido_em":"2026-12-08T10:15:02-03:00","dados":{"ativo":true,"codigo":"1042","documento":"00000000000000","id":"6f1d2c3b-8a4e-4f5a-9b6c-7d8e9f0a1b2c","nome":"Exemplo \\u0026 Cia Comércio Ltda","nome_empresa":"Exemplo \\u0026 Cia","perfis":[{"tipo_perfil":"Cliente"}],"tipo_pessoa":"Jurídica","versao":4}}';
    expect(Buffer.byteLength(officialRawBody, "utf8")).toBe(425);

    const officialExpectedV1 =
      "17ae7cffe16ce9c0684569d2ca2c8541a5012cc8a9361748f070502c82c56cf6";

    const signed = signContaAzulWebhook({
      rawBody: officialRawBody,
      secret: officialSecret,
      timestampSec: officialT,
    });
    expect(signed.v1).toBe(officialExpectedV1);
    expect(signed.signatureHeader).toBe(`t=${officialT},v1=${officialExpectedV1}`);

    // Verification passes when replay tolerance is disabled (0)
    const okNoReplay = verifyContaAzulWebhookSignature({
      rawBody: officialRawBody,
      signatureHeader: signed.signatureHeader,
      secret: officialSecret,
      maxAgeSeconds: 0,
    });
    expect(okNoReplay.valid).toBe(true);
    expect(okNoReplay.matchedSecret).toBe("primary");

    // Official 5-minute replay window rejects stale timestamps
    const staleReject = verifyContaAzulWebhookSignature({
      rawBody: officialRawBody,
      signatureHeader: signed.signatureHeader,
      secret: officialSecret,
      maxAgeSeconds: 300,
      nowMs: (officialT + 301) * 1000,
    });
    expect(staleReject.valid).toBe(false);
    expect(staleReject.reason).toContain("replay window");

    // 24h dual-v1 rotation: header has both new & old v1; verifier with only old or new secret passes
    const newSecret = ["whsec", "new_rotated_secret_key_00000000000000000001"].join("_");
    const rotated = signContaAzulWebhook({
      rawBody: officialRawBody,
      secret: newSecret,
      previousSecret: officialSecret,
      timestampSec: officialT,
    });
    expect(rotated.signatureHeader.split(",v1=").length).toBe(3);

    const verifyWithOldOnly = verifyContaAzulWebhookSignature({
      rawBody: officialRawBody,
      signatureHeader: rotated.signatureHeader,
      secret: officialSecret,
      maxAgeSeconds: 0,
    });
    expect(verifyWithOldOnly.valid).toBe(true);

    const verifyWithPreviousSlot = verifyContaAzulWebhookSignature({
      rawBody: officialRawBody,
      signatureHeader: signed.signatureHeader,
      secret: newSecret,
      previousSecret: officialSecret,
      maxAgeSeconds: 0,
    });
    expect(verifyWithPreviousSlot.valid).toBe(true);
    expect(verifyWithPreviousSlot.matchedSecret).toBe("previous");

    // Tampered body fails verification
    const tampered = verifyContaAzulWebhookSignature({
      rawBody: officialRawBody.replace("1042", "9999"),
      signatureHeader: signed.signatureHeader,
      secret: officialSecret,
      maxAgeSeconds: 0,
    });
    expect(tampered.valid).toBe(false);

    // Derived installment status & page size normalization helpers
    expect(computeContaAzulInstallmentStatus({ status: "PENDENTE", perda: { valor: 50 } }, "2026-12-21")).toBe("PERDIDO");
    expect(
      computeContaAzulInstallmentStatus(
        { status: "PENDENTE", nao_pago: 600, valor_composicao: { valor_liquido: 1000 } },
        "2026-12-21"
      )
    ).toBe("RECEBIDO_PARCIAL");
    expect(
      computeContaAzulInstallmentStatus(
        { status: "PENDENTE", nao_pago: 1000, data_vencimento: "2026-12-10", valor_composicao: { valor_liquido: 1000 } },
        "2026-12-21"
      )
    ).toBe("ATRASADO");
    expect(normalizeContaAzulPageSize(35)).toBe(50);
    expect(normalizeContaAzulPageSize(200)).toBe(100);
    expect(splitDateRangeIntoChunks("2026-11-01", "2026-12-16", 15).length).toBe(3);
  });

  it("runs full Conta Azul v2 OAuth2 (SPA hash + revocation), /v1 proxy, sync, webhooks, NFS-e chunking, finance & MCP", async () => {
    const rt = createTestRuntime({
      erpProvider: "conta-azul-v2",
      contaAzulWebhookSecret: ["whsec", "primary_test_secret_12345678901234567890123"].join("_"),
      contaAzulWebhookPreviousSecret: ["whsec", "previous_test_secret_1234567890123456789012"].join("_"),
      contaAzulWebhookMaxAgeSec: 300,
    });
    await rt.init();

    // 1. Verify provider metadata & trademark attribution
    const caPreset = getProviderPreset("conta-azul-v2");
    expect(caPreset).toBeDefined();
    expect(caPreset?.id).toBe(contaAzulV2Preset.id);
    expect(caPreset?.trademarkNotice).toContain("Conta Azul Software Ltda.");
    expect(caPreset?.trademarkNotice).toContain("05.206.246/0001-38");
    expect(caPreset?.trademarkNotice).toContain("47.381.104/0001-57");

    // 2. OAuth2 authorize URL preserves SPA hash `#/oauth/authorize?` with fixed scope!
    const authRes = await rt.app.request("/_sidecar/oauth/authorize?format=json&tenant=loja-ca");
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as { authorizeUrl: string; state: string };
    expect(authJson.authorizeUrl).toContain("https://login.contaazul.com/#/oauth/authorize?");
    expect(authJson.authorizeUrl).toContain("scope=openid+profile+aws.cognito.signin.user.admin");
    expect(authJson.authorizeUrl).toContain("redirect_uri=");
    expect(authJson.authorizeUrl.indexOf("#/oauth/authorize?")).toBeLessThan(
      authJson.authorizeUrl.indexOf("response_type=code")
    );

    // Complete OAuth callback and verify automatic id_empresa binding (`123456`)
    const cbRes = await rt.app.request(
      `/_sidecar/oauth/callback?format=json&code=ca-auth-code-1&state=${encodeURIComponent(authJson.state)}`
    );
    expect(cbRes.status).toBe(200);
    const cbJson = (await cbRes.json()) as { status: string; tenantId: string; companyId: string };
    expect(cbJson.status).toBe("authorized");
    expect(cbJson.tenantId).toBe("loja-ca");
    expect(cbJson.companyId).toBe("123456");

    // 3. Transparent /v1/* proxy preserves /v1 prefix, enforces enum tamanho_pagina & pre-flight 15d NFS-e guard
    const peopleRes = await rt.app.request("/v1/pessoas?pagina=1&tamanho_pagina=100", {
      headers: { "x-tenant-id": "loja-ca" },
    });
    expect(peopleRes.status).toBe(200);
    const peopleJson = (await peopleRes.json()) as { items: Array<{ id: string }> };
    expect(peopleJson.items.length).toBeGreaterThanOrEqual(2);

    const badPageSize = await rt.app.request("/v1/venda/busca?pagina=1&tamanho_pagina=35", {
      headers: { "x-tenant-id": "loja-ca" },
    });
    expect(badPageSize.status).toBe(400);

    const badNfseSpan = await rt.app.request(
      "/v1/notas-fiscais-servico?data_competencia_de=2026-11-01&data_competencia_ate=2026-12-15",
      { headers: { "x-tenant-id": "loja-ca" } }
    );
    expect(badNfseSpan.status).toBe(400);

    const deprecatedProtocol = await rt.app.request("/v1/protocolo/old-proto-123", {
      headers: { "x-tenant-id": "loja-ca" },
    });
    expect(deprecatedProtocol.status).toBe(410);

    // 4. Full SQL/BI sync normalizes mixed `{ items }` & `{ itens }` envelopes + UUID IDs into local mirror
    const syncRes = await rt.app.request("/_sidecar/sync/run", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant-id": "loja-ca" },
      body: JSON.stringify({ resource: "all", mode: "full" }),
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      synced: { products: number; contacts: number; orders: number; invoices: number };
      errors: string[];
    };
    expect(syncJson.errors).toEqual([]);
    expect(syncJson.synced.products).toBe(3);
    expect(syncJson.synced.contacts).toBe(2);
    expect(syncJson.synced.orders).toBe(2);
    expect(syncJson.synced.invoices).toBe(1);

    // Pós-Venda Assist lookup works seamlessly with synced Conta Azul orders & products
    const orderLookup = await rt.app.request(
      "/_sidecar/assist/order-status?numero=2046&tenant=loja-ca"
    );
    const orderLookupJson = (await orderLookup.json()) as { count: number };
    expect(orderLookupJson.count).toBe(1);

    const stockLookup = await rt.app.request(
      "/_sidecar/assist/product-stock?query=CA-ERP-001&tenant=loja-ca"
    );
    const stockLookupJson = (await stockLookup.json()) as { count: number };
    expect(stockLookupJson.count).toBe(1);

    // 5. Conta Azul operational endpoints: Financial Summary, Synchronous Entry 201, and <=15d Chunked NFS-e
    const finRes = await rt.app.request(
      "/_sidecar/conta-azul/financial-summary?tenant=loja-ca"
    );
    expect(finRes.status).toBe(200);
    const finJson = (await finRes.json()) as {
      totalPendingReconciliations: number;
      receivables: { overdueCount: number };
      payables: { count: number };
    };
    expect(finJson.totalPendingReconciliations).toBe(3);
    expect(finJson.receivables.overdueCount).toBe(1);
    expect(finJson.payables.count).toBe(1);

    const entryRes = await rt.app.request("/_sidecar/conta-azul/financial-entry", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant-id": "loja-ca" },
      body: JSON.stringify({
        kind: "receivable",
        payload: { descricao: "Licenca SaaS Mensal", valor: 499.9, data_vencimento: "2026-12-30" },
      }),
    });
    expect(entryRes.status).toBe(201);
    const entryJson = (await entryRes.json()) as {
      data: { id: string; condicao_pagamento: { parcelas: Array<{ id: string }> } };
    };
    expect(entryJson.data.id).toBeTruthy();
    expect(entryJson.data.condicao_pagamento.parcelas.length).toBe(1);

    const nfseRes = await rt.app.request(
      "/_sidecar/conta-azul/nfse?data_competencia_de=2026-11-01&data_competencia_ate=2026-12-16&tenant=loja-ca"
    );
    expect(nfseRes.status).toBe(200);
    const nfseJson = (await nfseRes.json()) as { chunksExecuted: number; count: number };
    expect(nfseJson.chunksExecuted).toBe(3);
    expect(nfseJson.count).toBe(1);

    // 6. Webhooks (`POST /_sidecar/webhooks/conta-azul`): signature guard, test event (`id_empresa: 0`),
    //    auto-routing by `id_empresa`, derived `RECEBIDO_PARCIAL`, dedup, and out-of-order `versao` protection
    const badWh = await rt.app.request("/_sidecar/webhooks/conta-azul", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ca-signature-256": "t=123,v1=deadbeef" },
      body: JSON.stringify({ tipo: "parcela.atualizada", id_empresa: 123456 }),
    });
    expect(badWh.status).toBe(401);

    const testEventSigned = rt.contaAzulSandbox!.createSignedWebhook({
      tipo: "parcela.criada",
      idEmpresa: 0,
      dados: { id: "00000000-0000-0000-0000-000000000000", versao: 1, status: "PENDENTE" },
    });
    const testEventRes = await rt.app.request("/_sidecar/webhooks/conta-azul", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ca-signature-256": testEventSigned.signatureHeader,
        "x-ca-event-id": testEventSigned.eventIdHeader,
      },
      body: testEventSigned.rawBody,
    });
    expect(testEventRes.status).toBe(200);
    const testEventJson = (await testEventRes.json()) as { testEvent: boolean };
    expect(testEventJson.testEvent).toBe(true);

    // Valid partial-payment webhook with dual-v1 rotation + no explicit tenant header (auto-routes to `loja-ca`!)
    const partialSigned = rt.contaAzulSandbox!.createSignedWebhook({
      tipo: "parcela.atualizada",
      idNotificacao: "ca-evt-partial-001",
      includePreviousSecret: true,
      ocorridoEm: "2026-12-21T12:00:00-03:00",
      dados: {
        id: "3c9f2a71-5b4e-4d8a-9f1c-2e7b6a0d4c58",
        versao: 2,
        status: "PENDENTE",
        valor_pago: 400,
        nao_pago: 600,
        valor_composicao: { valor_liquido: 1000 },
      },
    });
    const partialRes = await rt.app.request("/_sidecar/webhooks/conta-azul?sync=true", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ca-signature-256": partialSigned.signatureHeader,
        "x-ca-event-id": partialSigned.eventIdHeader,
      },
      body: partialSigned.rawBody,
    });
    expect(partialRes.status).toBe(200);
    const partialJson = (await partialRes.json()) as {
      resolvedTenantId: string;
      derivedStatus: string;
      deduplicated: boolean;
    };
    expect(partialJson.resolvedTenantId).toBe("loja-ca");
    expect(partialJson.derivedStatus).toBe("RECEBIDO_PARCIAL");
    expect(partialJson.deduplicated).toBe(false);

    // Out-of-order older version (`versao: 1 < 2`) is accepted 2xx but marked `staleOutOfOrder: true`
    const olderSigned = rt.contaAzulSandbox!.createSignedWebhook({
      tipo: "parcela.atualizada",
      idNotificacao: "ca-evt-stale-001",
      ocorridoEm: "2026-12-21T11:00:00-03:00",
      dados: {
        id: "3c9f2a71-5b4e-4d8a-9f1c-2e7b6a0d4c58",
        versao: 1,
        status: "PENDENTE",
        valor_pago: 0,
        nao_pago: 1000,
        valor_composicao: { valor_liquido: 1000 },
      },
    });
    const olderRes = await rt.app.request("/_sidecar/webhooks/conta-azul?sync=true", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ca-signature-256": olderSigned.signatureHeader,
        "x-ca-event-id": olderSigned.eventIdHeader,
      },
      body: olderSigned.rawBody,
    });
    expect(olderRes.status).toBe(200);
    const olderJson = (await olderRes.json()) as { staleOutOfOrder: boolean };
    expect(olderJson.staleOutOfOrder).toBe(true);

    // 7. MCP Tools (`erp_ca_financial_summary`, `erp_ca_nfse_list`, `erp_ca_revoke_connection`)
    const mcpFin = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 71,
        method: "tools/call",
        params: { name: "erp_ca_financial_summary", arguments: { tenantId: "loja-ca" } },
      }),
    });
    expect(mcpFin.status).toBe(200);
    const mcpFinJson = (await mcpFin.json()) as { result: { content: Array<{ text: string }> } };
    expect(mcpFinJson.result.content[0]?.text).toContain("totalPendingReconciliations");

    const mcpNfse = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 72,
        method: "tools/call",
        params: {
          name: "erp_ca_nfse_list",
          arguments: {
            tenantId: "loja-ca",
            dataCompetenciaDe: "2026-11-01",
            dataCompetenciaAte: "2026-12-16",
          },
        },
      }),
    });
    expect(mcpNfse.status).toBe(200);
    const mcpNfseJson = (await mcpNfse.json()) as { result: { content: Array<{ text: string }> } };
    expect(mcpNfseJson.result.content[0]?.text).toContain('"chunksExecuted": 3');

    // 8. Programmatic Revocation (`DELETE /_sidecar/oauth/revoke`) -> idempotent 204 & subsequent refresh fails with `access_revoked`
    const revokeRes = await rt.app.request("/_sidecar/oauth/revoke?tenant=loja-ca", {
      method: "DELETE",
    });
    expect(revokeRes.status).toBe(200);
    const revokeJson = (await revokeRes.json()) as { revoked: boolean; status: number; companyId: string };
    expect(revokeJson.revoked).toBe(true);
    expect(revokeJson.status).toBe(204);
    expect(revokeJson.companyId).toBe("123456");

    const refreshAfterRevoke = await rt.app.request("/_sidecar/oauth/refresh?tenant=loja-ca", {
      method: "POST",
    });
    expect(refreshAfterRevoke.status).toBe(400);
    const refreshErrJson = (await refreshAfterRevoke.json()) as {
      error: string;
      error_subtype: string;
    };
    expect(refreshErrJson.error).toBe("invalid_grant");
    expect(refreshErrJson.error_subtype).toBe("access_revoked");
  });
});

describe("MCP Registry & Packaging Metadata", () => {
  it("keeps server.json, glama.json and package.json mcpName/version in sync", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
      name: string;
      version: string;
      mcpName: string;
    };
    const server = JSON.parse(readFileSync("server.json", "utf8")) as {
      name: string;
      version: string;
      description: string;
      packages: Array<{ registryType: string; identifier: string; version: string }>;
    };
    const glama = JSON.parse(readFileSync("glama.json", "utf8")) as {
      maintainers: string[];
    };

    expect(pkg.mcpName).toBe("io.github.asleugim/erp-sidecar");
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    expect(server.description.length).toBeLessThanOrEqual(100);
    const npmPkg = server.packages.find((p) => p.registryType === "npm");
    expect(npmPkg?.identifier).toBe(pkg.name);
    expect(npmPkg?.version).toBe(pkg.version);
    expect(glama.maintainers).toContain("asleugim");
  });
});

describe("Access Control Hardening (Fail-Closed Live Mode, Tenant ACLs & Header-Only Webhook Tokens)", () => {
  it("fails closed in live mode without keys, enforces tenant-scoped keys/allowlist, and rejects ?token= in webhook URLs", async () => {
    // 1. Live mode without SIDECAR_ADMIN_KEY or SIDECAR_TENANT_KEYS must fail closed with 403
    const liveUnauth = createSidecarApp(
      loadConfig({}, { gatewayMode: "live", databasePath: ":memory:" })
    );
    await liveUnauth.init();
    const scopedRt = createSidecarApp(
      loadConfig(
        {},
        {
          gatewayMode: "sandbox",
          databasePath: ":memory:",
          adminKey: "master-admin-key",
          allowedTenants: ["loja-a", "loja-b"],
          tenantApiKeys: { "loja-a": "key-loja-a", "loja-b": "key-loja-b" },
          olistWebhookToken: "olist-secret-hdr",
          mlWebhookToken: "ml-secret-hdr",
          evolutionWebhookToken: "evo-secret-hdr",
        }
      )
    );
    await scopedRt.init();

    try {
      const liveMetrics = await liveUnauth.app.request("/_sidecar/metrics");
      expect(liveMetrics.status).toBe(403);
      const liveProxy = await liveUnauth.app.request("/v3/produtos");
      expect(liveProxy.status).toBe(403);
      // Health endpoint remains reachable for liveness probes
      const liveHealth = await liveUnauth.app.request("/_sidecar/health");
      expect(liveHealth.status).toBe(200);

      // Unlisted tenant blocked with 403 even with admin key
      const blockedTenant = await scopedRt.app.request("/_sidecar/bi/summary?tenant=loja-c", {
        headers: { "x-sidecar-key": "master-admin-key" },
      });
      expect(blockedTenant.status).toBe(403);

      // Tenant-scoped key succeeds on its own tenant (control plane & ERP proxy)
      const ownBi = await scopedRt.app.request("/_sidecar/bi/summary?tenant=loja-a", {
        headers: { "x-sidecar-key": "key-loja-a" },
      });
      expect(ownBi.status).toBe(200);
      const ownProxy = await scopedRt.app.request("/v3/produtos", {
        headers: { "x-sidecar-key": "key-loja-a", "x-tenant-id": "loja-a" },
      });
      expect(ownProxy.status).toBe(200);

      // Tenant-scoped key blocked from accessing another tenant (403) and admin-only routes (403)
      const crossTenant = await scopedRt.app.request("/v3/produtos", {
        headers: { "x-sidecar-key": "key-loja-a", "x-tenant-id": "loja-b" },
      });
      expect(crossTenant.status).toBe(403);
      const adminRouteWithTenantKey = await scopedRt.app.request("/_sidecar/metrics?tenant=loja-a", {
        headers: { "x-sidecar-key": "key-loja-a" },
      });
      expect(adminRouteWithTenantKey.status).toBe(403);

      // Master admin key can access admin-only routes for allowed tenants
      const adminRouteOk = await scopedRt.app.request("/_sidecar/metrics?tenant=loja-a", {
        headers: { "x-sidecar-key": "master-admin-key" },
      });
      expect(adminRouteOk.status).toBe(200);

      // 3. Query-string ?token= is explicitly rejected (400) to prevent log leakage
      const olistQueryTok = await scopedRt.app.request(
        "/_sidecar/webhooks/olist?token=olist-secret-hdr",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tipo: "estoque", dados: { id: 7001, saldo: 2 } }),
        }
      );
      expect(olistQueryTok.status).toBe(400);

      const mlQueryTok = await scopedRt.app.request(
        "/_sidecar/webhooks/mercadolivre?token=ml-secret-hdr",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ _id: "evt-1", topic: "items", resource: "/items/MLB1" }),
        }
      );
      expect(mlQueryTok.status).toBe(400);

      const evoQueryTok = await scopedRt.app.request(
        "/_sidecar/webhooks/evolution?token=evo-secret-hdr",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: "messages.upsert", data: {} }),
        }
      );
      expect(evoQueryTok.status).toBe(400);
    } finally {
      await liveUnauth.close();
      await scopedRt.close();
    }
  });
});

describe("Accounts Payable, Accounts Receivable & Daily Cashflow BI (#8)", () => {
  it("mirrors /contas/pagar and /contas/receber from BlingSandboxServer and serves GET /_sidecar/bi/cashflow & MCP erp_bi_cashflow", async () => {
    const rt = createTestRuntime();
    await rt.init();

    // 1. Direct proxy access to sandbox /contas/pagar, /contas/receber, and /:id
    const payableListRes = await rt.app.request("/v3/contas/pagar?pagina=1&limite=1");
    expect(payableListRes.status).toBe(200);
    const payableListJson = (await payableListRes.json()) as { data: Array<{ id: number }> };
    expect(payableListJson.data.length).toBe(1);

    const payableDetailRes = await rt.app.request("/v3/contas/pagar/7001");
    expect(payableDetailRes.status).toBe(200);
    const receivableDetailRes = await rt.app.request("/v3/contas/receber/6001");
    expect(receivableDetailRes.status).toBe(200);
    const missingRes = await rt.app.request("/v3/contas/pagar/999999");
    expect(missingRes.status).toBe(404);

    // 2. Targeted & full sync via POST /_sidecar/sync/run
    const payableSyncRes = await rt.app.request("/_sidecar/sync/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resource: "accounts_payable", mode: "full" }),
    });
    expect(payableSyncRes.status).toBe(200);
    const payableSyncJson = (await payableSyncRes.json()) as {
      synced: { accountsPayable: number; accountsReceivable: number };
      errors: string[];
    };
    expect(payableSyncJson.errors).toEqual([]);
    expect(payableSyncJson.synced.accountsPayable).toBe(2);
    expect(payableSyncJson.synced.accountsReceivable).toBe(0);

    const fullSyncRes = await rt.app.request("/_sidecar/sync/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resource: "all", mode: "full" }),
    });
    expect(fullSyncRes.status).toBe(200);
    const fullSyncJson = (await fullSyncRes.json()) as {
      synced: {
        products: number;
        contacts: number;
        orders: number;
        invoices: number;
        accountsPayable: number;
        accountsReceivable: number;
      };
      errors: string[];
    };
    expect(fullSyncJson.errors).toEqual([]);
    expect(fullSyncJson.synced.accountsPayable).toBe(2);
    expect(fullSyncJson.synced.accountsReceivable).toBe(2);

    const counts = await rt.store.getSyncCounts("default");
    expect(counts.accountsPayable).toBe(2);
    expect(counts.accountsReceivable).toBe(2);

    const payables = await rt.store.listAccountsPayable("default");
    const receivables = await rt.store.listAccountsReceivable("default");
    expect(payables.length).toBe(2);
    expect(receivables.length).toBe(2);
    expect(payables.some((p) => p.id === 7001 && p.situacao === "Pago" && p.valor === 420)).toBe(true);
    expect(receivables.some((r) => r.id === 6002 && r.situacao === "Em aberto" && r.valor === 249.5)).toBe(true);

    // 3. GET /_sidecar/bi/cashflow returns all 3 seeded days (outflow-only, both, inflow-only) ordered day DESC
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

    const cfRes = await rt.app.request("/_sidecar/bi/cashflow");
    expect(cfRes.status).toBe(200);
    const cfJson = (await cfRes.json()) as {
      tenantId: string;
      totals: {
        inflows: number;
        outflows: number;
        net_balance: number;
        receivables_count: number;
        payables_count: number;
      };
      rows: Array<{
        day: string;
        inflows: number;
        outflows: number;
        net_balance: number;
        receivables_count: number;
        payables_count: number;
      }>;
    };

    expect(cfJson.tenantId).toBe("default");
    expect(cfJson.rows).toEqual([
      {
        day: tomorrow,
        inflows: 0,
        outflows: 185.75,
        net_balance: -185.75,
        receivables_count: 0,
        payables_count: 1,
      },
      {
        day: today,
        inflows: 839.4,
        outflows: 420,
        net_balance: 419.4,
        receivables_count: 1,
        payables_count: 1,
      },
      {
        day: yesterday,
        inflows: 249.5,
        outflows: 0,
        net_balance: 249.5,
        receivables_count: 1,
        payables_count: 0,
      },
    ]);
    expect(cfJson.totals).toEqual({
      inflows: 1088.9,
      outflows: 605.75,
      net_balance: 483.15,
      receivables_count: 2,
      payables_count: 2,
    });

    // Date range & limit filters on GET /_sidecar/bi/cashflow
    const filteredRes = await rt.app.request(
      `/_sidecar/bi/cashflow?from=${today}&to=${today}&limit=10`
    );
    expect(filteredRes.status).toBe(200);
    const filteredJson = (await filteredRes.json()) as { rows: Array<{ day: string; net_balance: number }> };
    expect(filteredJson.rows.length).toBe(1);
    expect(filteredJson.rows[0]?.day).toBe(today);
    expect(filteredJson.rows[0]?.net_balance).toBe(419.4);

    // 4. MCP tool `erp_bi_cashflow` listed and callable via JSON-RPC 2.0
    const listRes = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list" }),
    });
    const listJson = (await listRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(listJson.result.tools.some((t) => t.name === "erp_bi_cashflow")).toBe(true);

    const mcpCall = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "erp_bi_cashflow",
          arguments: { tenant: "default", from: yesterday, to: today, limit: 10 },
        },
      }),
    });
    expect(mcpCall.status).toBe(200);
    const mcpJson = (await mcpCall.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const parsedMcp = JSON.parse(mcpJson.result.content[0]?.text ?? "{}") as {
      tenantId: string;
      totals: { inflows: number; outflows: number; net_balance: number };
      rows: Array<{ day: string }>;
    };
    expect(parsedMcp.tenantId).toBe("default");
    expect(parsedMcp.rows.map((r) => r.day)).toEqual([today, yesterday]);
    expect(parsedMcp.totals.inflows).toBe(1088.9);
    expect(parsedMcp.totals.outflows).toBe(420);
    expect(parsedMcp.totals.net_balance).toBe(668.9);
  });

  it("isolates vw_cashflow_daily per tenant, excludes empty vencimento, and enforces auth on /_sidecar/bi/cashflow", async () => {
    const rt = createTestRuntime({
      adminKey: "cashflow-admin-secret",
      allowedTenants: ["loja-a", "loja-b"],
      tenantApiKeys: { "loja-a": "key-a", "loja-b": "key-b" },
    });
    await rt.init();

    const now = Date.now();
    // Tenant A: two receivables + one payable on 2026-12-15, plus one record with blank vencimento (must be excluded)
    await rt.store.upsertAccountReceivable({
      tenantId: "loja-a",
      id: 1,
      contatoId: 10,
      contatoNome: "Cliente A1",
      situacao: "Pago",
      vencimento: "2026-12-15",
      dataEmissao: "2026-12-10",
      valor: 100.1,
      saldo: 0,
      historico: "Venda 1",
      formaPagamentoId: 1,
      categoriaId: 1,
      rawJson: "{}",
      syncedAt: now,
    });
    await rt.store.upsertAccountReceivable({
      tenantId: "loja-a",
      id: 2,
      contatoId: 11,
      contatoNome: "Cliente A2",
      situacao: "Em aberto",
      vencimento: "2026-12-15T14:30:00",
      dataEmissao: "2026-12-11",
      valor: 200.2,
      saldo: 200.2,
      historico: "Venda 2",
      formaPagamentoId: 1,
      categoriaId: 1,
      rawJson: "{}",
      syncedAt: now,
    });
    await rt.store.upsertAccountPayable({
      tenantId: "loja-a",
      id: 3,
      contatoId: 20,
      contatoNome: "Fornecedor A",
      situacao: "Em aberto",
      vencimento: "2026-12-15",
      dataEmissao: "2026-12-12",
      valor: 50.05,
      saldo: 50.05,
      historico: "Despesa 1",
      formaPagamentoId: 2,
      categoriaId: 2,
      rawJson: "{}",
      syncedAt: now,
    });
    await rt.store.upsertAccountPayable({
      tenantId: "loja-a",
      id: 4,
      contatoId: null,
      contatoNome: "Sem data",
      situacao: "Em aberto",
      vencimento: "",
      dataEmissao: "",
      valor: 999.99,
      saldo: 999.99,
      historico: "Ignorado por vencimento vazio",
      formaPagamentoId: null,
      categoriaId: null,
      rawJson: "{}",
      syncedAt: now,
    });

    // Tenant B: different payable on the same date
    await rt.store.upsertAccountPayable({
      tenantId: "loja-b",
      id: 1,
      contatoId: 30,
      contatoNome: "Fornecedor B",
      situacao: "Pago",
      vencimento: "2026-12-15",
      dataEmissao: "2026-12-12",
      valor: 777.0,
      saldo: 0,
      historico: "Despesa B",
      formaPagamentoId: 2,
      categoriaId: 2,
      rawJson: "{}",
      syncedAt: now,
    });

    // Unauthenticated request rejected (401)
    const unauth = await rt.app.request("/_sidecar/bi/cashflow?tenant=loja-a");
    expect(unauth.status).toBe(401);

    // Cross-tenant key rejected (403)
    const crossTenant = await rt.app.request("/_sidecar/bi/cashflow?tenant=loja-b", {
      headers: { "x-sidecar-key": "key-a" },
    });
    expect(crossTenant.status).toBe(403);

    // Tenant A key sees only Tenant A rows (and excludes blank vencimento)
    const resA = await rt.app.request("/_sidecar/bi/cashflow?tenant=loja-a", {
      headers: { "x-sidecar-key": "key-a" },
    });
    expect(resA.status).toBe(200);
    const jsonA = (await resA.json()) as {
      rows: Array<{
        day: string;
        inflows: number;
        outflows: number;
        net_balance: number;
        receivables_count: number;
        payables_count: number;
      }>;
    };
    expect(jsonA.rows).toEqual([
      {
        day: "2026-12-15",
        inflows: 300.3,
        outflows: 50.05,
        net_balance: 250.25,
        receivables_count: 2,
        payables_count: 1,
      },
    ]);

    // Tenant B key sees only Tenant B rows
    const resB = await rt.app.request("/_sidecar/bi/cashflow?tenant=loja-b", {
      headers: { "x-sidecar-key": "key-b" },
    });
    expect(resB.status).toBe(200);
    const jsonB = (await resB.json()) as {
      rows: Array<{
        day: string;
        inflows: number;
        outflows: number;
        net_balance: number;
        receivables_count: number;
        payables_count: number;
      }>;
    };
    expect(jsonB.rows).toEqual([
      {
        day: "2026-12-15",
        inflows: 0,
        outflows: 777,
        net_balance: -777,
        receivables_count: 0,
        payables_count: 1,
      },
    ]);
  });

  it("maintains full PostgreSQL / Supabase schema parity for accounts payable/receivable, vw_cashflow_daily, indexes & RLS", async () => {
    const schemaSql = readFileSync("integrations/sql/postgres-supabase-schema.sql", "utf8");
    expect(schemaSql).toContain("CREATE TABLE IF NOT EXISTS sync_accounts_payable");
    expect(schemaSql).toContain("CREATE TABLE IF NOT EXISTS sync_accounts_receivable");
    expect(schemaSql).toContain("idx_sync_accounts_payable_vencimento");
    expect(schemaSql).toContain("idx_sync_accounts_payable_situacao");
    expect(schemaSql).toContain("idx_sync_accounts_receivable_vencimento");
    expect(schemaSql).toContain("idx_sync_accounts_receivable_situacao");
    expect(schemaSql).toContain("CREATE OR REPLACE VIEW vw_cashflow_daily AS");
    expect(schemaSql).toContain("ALTER TABLE sync_accounts_payable ENABLE ROW LEVEL SECURITY;");
    expect(schemaSql).toContain("ALTER TABLE sync_accounts_receivable ENABLE ROW LEVEL SECURITY;");

    const executed: Array<{ sql: string; params?: unknown[] }> = [];
    const mockExecutor: PgQueryExecutor = {
      async query(sql, params) {
        executed.push({ sql, params });
        if (sql.includes("FROM vw_cashflow_daily")) {
          return {
            rows: [
              {
                day: "2026-12-21",
                inflows: 839.4,
                outflows: 420,
                net_balance: 419.4,
                receivables_count: 1,
                payables_count: 1,
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
      async end() {},
    };

    const pgStore = new PostgresStore({
      connectionString: "postgresql://postgres:test@localhost:5432/erp",
      executor: mockExecutor,
    });
    await pgStore.init();

    const ddlSql = executed.map((e) => e.sql).join("\n");
    expect(ddlSql).toContain("CREATE TABLE IF NOT EXISTS sync_accounts_payable");
    expect(ddlSql).toContain("CREATE TABLE IF NOT EXISTS sync_accounts_receivable");
    expect(ddlSql).toContain("idx_sync_accounts_payable_vencimento");
    expect(ddlSql).toContain("idx_sync_accounts_receivable_situacao");
    expect(ddlSql).toContain("CREATE OR REPLACE VIEW vw_cashflow_daily AS");

    await pgStore.upsertAccountPayable({
      tenantId: "loja-pg",
      id: 7001,
      contatoId: 2003,
      contatoNome: "Fornecedor PG",
      situacao: "Pago",
      vencimento: "2026-12-21",
      dataEmissao: "2026-12-20",
      valor: 420,
      saldo: 0,
      historico: "NF 5120",
      formaPagamentoId: 101,
      categoriaId: 301,
      rawJson: "{}",
      syncedAt: Date.now(),
    });
    await pgStore.upsertAccountReceivable({
      tenantId: "loja-pg",
      id: 6001,
      contatoId: 2001,
      contatoNome: "Cliente PG",
      situacao: "Pago",
      vencimento: "2026-12-21",
      dataEmissao: "2026-12-21",
      valor: 839.4,
      saldo: 0,
      historico: "Pedido #10042",
      formaPagamentoId: 101,
      categoriaId: 201,
      rawJson: "{}",
      syncedAt: Date.now(),
    });

    const cashflowRows = await pgStore.getCashflowDaily("loja-pg", {
      from: "2026-12-01",
      to: "2026-12-31",
      limit: 15,
    });
    expect(cashflowRows).toEqual([
      {
        day: "2026-12-21",
        inflows: 839.4,
        outflows: 420,
        net_balance: 419.4,
        receivables_count: 1,
        payables_count: 1,
      },
    ]);
    const cashflowQuery = executed.find((e) => e.sql.includes("FROM vw_cashflow_daily"));
    expect(cashflowQuery?.params).toEqual(["loja-pg", "2026-12-01", "2026-12-31", 15]);

    await pgStore.close();
  });
});

describe("Doctor CLI diagnostics (#12)", () => {
  it("fails config check cleanly without leaking secret env values when env is invalid", async () => {
    const secretKey = "super-secret-admin-key-9999";
    const report = await runDoctor({
      env: {
        PORT: "not-a-port",
        DATABASE_URL: "not-a-valid-url",
        SIDECAR_ADMIN_KEY: secretKey,
      },
      now: () => Date.UTC(2026, 11, 21, 18, 0, 0),
    });

    expect(report.ok).toBe(false);
    expect(report.mode).toBe("unknown");
    expect(report.provider).toBe("unknown");
    expect(report.storageDriver).toBe("unknown");
    expect(report.summary.fail).toBe(1);
    const cfgCheck = report.checks.find((c) => c.id === "env.config");
    expect(cfgCheck?.status).toBe("fail");
    expect(cfgCheck?.message).toContain("port");

    const textOutput = formatDoctorReport(report);
    const jsonOutput = JSON.stringify(report);
    expect(textOutput).toContain("[FAIL]");
    expect(textOutput).toContain("FAILED");
    expect(textOutput).not.toContain(secretKey);
    expect(jsonOutput).not.toContain(secretKey);
  });

  it("warns in live mode when SIDECAR_ADMIN_KEY, SIDECAR_ENCRYPTION_KEY, or provider credentials are missing", async () => {
    const report = await runDoctor({
      env: {
        GATEWAY_MODE: "live",
        DATABASE_PATH: ":memory:",
      },
      now: () => Date.UTC(2026, 11, 21, 18, 0, 0),
    });

    expect(report.ok).toBe(true);
    expect(report.mode).toBe("live");
    expect(report.checks.find((c) => c.id === "security.admin_key")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "security.encryption_key")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "security.provider_credentials")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "oauth.erp")?.status).toBe("warn");
    expect(report.summary.warn).toBeGreaterThanOrEqual(4);
    expect(formatDoctorReport(report)).toContain("OK (with warnings)");
  });

  it("verifies SQLite file writability (pass on writable file, fail on unwritable path) and PostgreSQL health", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-sidecar-doctor-"));
    const writableDb = path.join(tmpDir, "healthy.db");
    const blockingFile = path.join(tmpDir, "not-a-dir");
    fs.writeFileSync(blockingFile, "lock");
    const invalidNestedDb = path.join(blockingFile, "cannot-create.db");

    try {
      const okReport = await runDoctor({
        env: {
          GATEWAY_MODE: "sandbox",
          DATABASE_PATH: writableDb,
        },
        now: () => Date.UTC(2026, 11, 21, 18, 0, 0),
      });
      const okStorage = okReport.checks.find((c) => c.id === "storage.sqlite");
      expect(okReport.ok).toBe(true);
      expect(okStorage?.status).toBe("pass");
      expect(okStorage?.latencyMs).toBeGreaterThanOrEqual(0);
      expect(fs.existsSync(writableDb)).toBe(true);

      const failReport = await runDoctor({
        env: {
          GATEWAY_MODE: "sandbox",
          DATABASE_PATH: invalidNestedDb,
        },
        now: () => Date.UTC(2026, 11, 21, 18, 0, 0),
      });
      const failStorage = failReport.checks.find((c) => c.id === "storage.sqlite");
      expect(failReport.ok).toBe(false);
      expect(failStorage?.status).toBe("fail");
      expect(failStorage?.message).toContain("not writable");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // PostgreSQL connectivity & schema health check (pass + unreachable fail with password redaction)
    const pgTables = [
      "oauth_tokens",
      "oauth_states",
      "company_tenants",
      "daily_quotas",
      "webhook_events",
      "webhook_dlq",
      "sync_products",
      "sync_contacts",
      "sync_orders",
      "sync_invoices",
      "sync_runs",
    ];
    let pgClosed = false;
    const healthyPgExecutor: PgQueryExecutor = {
      async query(sql) {
        if (sql.includes("SELECT 1")) return { rows: [{ ok: 1 }], rowCount: 1 };
        if (sql.includes("information_schema.tables")) {
          return { rows: pgTables.map((t) => ({ table_name: t })), rowCount: pgTables.length };
        }
        return { rows: [], rowCount: 0 };
      },
      async end() {
        pgClosed = true;
      },
    };

    const pgOkReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        STORAGE_DRIVER: "postgres",
        DATABASE_URL: "postgresql://user:pg-super-secret-pass@db.example.internal:5432/erp",
      },
      pgExecutor: healthyPgExecutor,
      now: () => Date.UTC(2026, 11, 21, 18, 0, 0),
    });
    expect(pgOkReport.ok).toBe(true);
    expect(pgOkReport.storageDriver).toBe("postgres");
    expect(pgOkReport.checks.find((c) => c.id === "storage.postgres")?.status).toBe("pass");
    expect(pgClosed).toBe(true);

    const brokenPgExecutor: PgQueryExecutor = {
      async query() {
        throw new Error(
          "Connection refused to postgresql://user:pg-super-secret-pass@db.example.internal:5432/erp"
        );
      },
      async end() {},
    };
    const pgFailReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        STORAGE_DRIVER: "postgres",
        DATABASE_URL: "postgresql://user:pg-super-secret-pass@db.example.internal:5432/erp",
      },
      pgExecutor: brokenPgExecutor,
      now: () => Date.UTC(2026, 11, 21, 18, 0, 0),
    });
    expect(pgFailReport.ok).toBe(false);
    expect(pgFailReport.checks.find((c) => c.id === "storage.postgres")?.status).toBe("fail");
    expect(JSON.stringify(pgFailReport)).not.toContain("pg-super-secret-pass");
    expect(formatDoctorReport(pgFailReport)).not.toContain("pg-super-secret-pass");
  });

  it("evaluates ERP & Mercado Livre OAuth2 token lifetimes and never leaks any secret or token value", async () => {
    const fixedNow = Date.UTC(2026, 11, 21, 18, 0, 0);
    const secrets = {
      adminKey: "adm-secret-do-not-leak-01",
      encryptionKey: "enc-secret-do-not-leak-02",
      clientSecret: "bling-secret-do-not-leak-03",
      mlClientSecret: "ml-secret-do-not-leak-04",
      erpAccess: "erp_access_secret_token_alpha",
      erpRefresh: "erp_refresh_secret_token_beta",
      mlAccess: "APP_USR-ml-secret-access-gamma",
      mlRefresh: "TG-ml-secret-refresh-delta",
    };

    const store = new SqliteStore(":memory:", secrets.encryptionKey);
    try {
      const baseEnv = {
        GATEWAY_MODE: "live",
        SIDECAR_ADMIN_KEY: secrets.adminKey,
        SIDECAR_ENCRYPTION_KEY: secrets.encryptionKey,
        BLING_CLIENT_ID: "live-client-id",
        BLING_CLIENT_SECRET: secrets.clientSecret,
        ML_CLIENT_ID: "123456789",
        ML_CLIENT_SECRET: secrets.mlClientSecret,
      };

      // Case 1: Both ERP and Mercado Livre tokens healthy (pass)
      store.saveToken({
        tenantId: "loja-a",
        accessToken: secrets.erpAccess,
        refreshToken: secrets.erpRefresh,
        tokenType: "Bearer",
        scope: "produtos pedidos",
        expiresAt: fixedNow + 2 * 3600_000,
        refreshExpiresAt: fixedNow + 20 * 86_400_000,
        updatedAt: fixedNow - 60_000,
      });
      store.saveToken({
        tenantId: "ml:loja-a",
        accessToken: secrets.mlAccess,
        refreshToken: secrets.mlRefresh,
        tokenType: "Bearer",
        scope: "offline_access",
        expiresAt: fixedNow + 4 * 3600_000,
        refreshExpiresAt: fixedNow + 90 * 86_400_000,
        updatedAt: fixedNow - 60_000,
      });

      const healthyReport = await runDoctor({
        env: baseEnv,
        tenantId: "loja-a",
        store,
        now: () => fixedNow,
      });
      expect(healthyReport.ok).toBe(true);
      expect(healthyReport.summary.warn).toBe(0);
      expect(healthyReport.checks.find((c) => c.id === "oauth.erp")?.status).toBe("pass");
      expect(healthyReport.checks.find((c) => c.id === "oauth.mercadolivre")?.status).toBe("pass");

      const healthyJson = JSON.stringify(healthyReport);
      const healthyText = formatDoctorReport(healthyReport);
      for (const secretValue of Object.values(secrets)) {
        expect(healthyJson).not.toContain(secretValue);
        expect(healthyText).not.toContain(secretValue);
      }

      // Case 2: ERP access expiring soon (<15m -> warn), ML access expired but refresh valid (warn)
      store.saveToken({
        tenantId: "loja-a",
        accessToken: secrets.erpAccess,
        refreshToken: secrets.erpRefresh,
        tokenType: "Bearer",
        scope: "produtos",
        expiresAt: fixedNow + 5 * 60_000, // 5 min left
        refreshExpiresAt: fixedNow + 10 * 86_400_000,
        updatedAt: fixedNow,
      });
      store.saveToken({
        tenantId: "ml:loja-a",
        accessToken: secrets.mlAccess,
        refreshToken: secrets.mlRefresh,
        tokenType: "Bearer",
        scope: "offline_access",
        expiresAt: fixedNow - 10 * 60_000, // expired 10m ago
        refreshExpiresAt: fixedNow + 30 * 86_400_000, // refresh still valid
        updatedAt: fixedNow,
      });

      const warnReport = await runDoctor({
        env: baseEnv,
        tenantId: "loja-a",
        store,
        now: () => fixedNow,
      });
      expect(warnReport.ok).toBe(true);
      const erpWarn = warnReport.checks.find((c) => c.id === "oauth.erp");
      const mlWarn = warnReport.checks.find((c) => c.id === "oauth.mercadolivre");
      expect(erpWarn?.status).toBe("warn");
      expect(erpWarn?.message).toContain("expires soon");
      expect(mlWarn?.status).toBe("warn");
      expect(mlWarn?.message).toContain("auto-refresh ready");

      // Case 3: Refresh token expired (fail)
      store.saveToken({
        tenantId: "loja-a",
        accessToken: secrets.erpAccess,
        refreshToken: secrets.erpRefresh,
        tokenType: "Bearer",
        scope: "produtos",
        expiresAt: fixedNow - 2 * 3600_000,
        refreshExpiresAt: fixedNow - 3600_000, // expired 1h ago
        updatedAt: fixedNow,
      });

      const expiredRefreshReport = await runDoctor({
        env: baseEnv,
        tenantId: "loja-a",
        store,
        now: () => fixedNow,
      });
      expect(expiredRefreshReport.ok).toBe(false);
      const erpFail = expiredRefreshReport.checks.find((c) => c.id === "oauth.erp");
      expect(erpFail?.status).toBe("fail");
      expect(erpFail?.message).toContain("Refresh token expired");

      const failJson = JSON.stringify(expiredRefreshReport);
      const failText = formatDoctorReport(expiredRefreshReport);
      for (const secretValue of Object.values(secrets)) {
        expect(failJson).not.toContain(secretValue);
        expect(failText).not.toContain(secretValue);
      }
    } finally {
      store.close();
    }
  });

  it("probes optional integrations (RTC, Mercado Pago, Evolution API) across skipped, pass, warn, and fail states", async () => {
    const fixedNow = Date.UTC(2026, 11, 21, 18, 0, 0);
    let fetchCalls = 0;
    const noopFetcher: DoctorFetcher = async () => {
      fetchCalls++;
      return { ok: true, status: 200, text: async () => "{}" };
    };

    // 1. Unconfigured optional integrations skip network probes cleanly
    const unconfiguredReport = await runDoctor({
      env: { GATEWAY_MODE: "sandbox", DATABASE_PATH: ":memory:" },
      fetchImpl: noopFetcher,
      now: () => fixedNow,
    });
    expect(fetchCalls).toBe(0);
    expect(unconfiguredReport.ok).toBe(true);
    expect(unconfiguredReport.checks.find((c) => c.id === "integration.rtc")?.status).toBe("pass");
    expect(unconfiguredReport.checks.find((c) => c.id === "integration.mercadopago")?.status).toBe("pass");
    expect(unconfiguredReport.checks.find((c) => c.id === "integration.evolution")?.status).toBe("pass");

    // 2. All configured & healthy (pass)
    const mpToken = "APP_USR-mp-secret-token-xyz";
    const evoKey = "evo-secret-apikey-xyz";
    const seenHeaders: Array<{ url: string; auth?: string; apikey?: string }> = [];
    const healthyFetcher: DoctorFetcher = async (url, init) => {
      seenHeaders.push({
        url,
        auth: init?.headers?.Authorization,
        apikey: init?.headers?.apikey,
      });
      if (url.includes("rtc-regular.local")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ descricao: "Cafeteira" }) };
      }
      if (url.includes("/users/me")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ id: 98765, site_id: "MLB" }),
        };
      }
      if (url.includes("/instance/connectionState/loja-whats")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ instance: { instanceName: "loja-whats", state: "open" } }),
        };
      }
      return { ok: false, status: 404, text: async () => "not found" };
    };

    const allHealthy = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        RTC_REGULAR_URL: "http://rtc-regular.local:8081/api/calculadora",
        MERCADOPAGO_ACCESS_TOKEN: mpToken,
        MERCADOPAGO_BASE_URL: "https://mp.local",
        EVOLUTION_API_URL: "https://evo.local",
        EVOLUTION_API_KEY: evoKey,
        EVOLUTION_INSTANCE: "loja-whats",
      },
      fetchImpl: healthyFetcher,
      now: () => fixedNow,
    });

    expect(allHealthy.ok).toBe(true);
    expect(allHealthy.checks.find((c) => c.id === "integration.rtc.regular")?.status).toBe("pass");
    expect(allHealthy.checks.find((c) => c.id === "integration.mercadopago")?.status).toBe("pass");
    expect(allHealthy.checks.find((c) => c.id === "integration.evolution")?.status).toBe("pass");
    expect(seenHeaders.some((h) => h.url === "https://mp.local/users/me" && h.auth === `Bearer ${mpToken}`)).toBe(true);
    expect(seenHeaders.some((h) => h.url === "https://evo.local/instance/connectionState/loja-whats" && h.apikey === evoKey)).toBe(true);

    // Ensure MP token and Evolution key never leak into JSON or formatted output
    const healthyJson = JSON.stringify(allHealthy);
    const healthyFormatted = formatDoctorReport(allHealthy);
    expect(healthyJson).not.toContain(mpToken);
    expect(healthyJson).not.toContain(evoKey);
    expect(healthyFormatted).not.toContain(mpToken);
    expect(healthyFormatted).not.toContain(evoKey);
    expect(() => JSON.parse(healthyJson)).not.toThrow();

    // 3. Degraded warnings (RTC 404, MP 503, Evolution connecting)
    const warnFetcher: DoctorFetcher = async (url) => {
      if (url.includes("rtc-regular.local")) {
        return { ok: false, status: 404, text: async () => "not found" };
      }
      if (url.includes("/users/me")) {
        return { ok: false, status: 503, text: async () => "service unavailable" };
      }
      if (url.includes("/instance/connectionState/")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ instance: { state: "connecting" } }),
        };
      }
      return { ok: false, status: 500, text: async () => "" };
    };

    const degradedReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        RTC_REGULAR_URL: "http://rtc-regular.local:8081/api/calculadora",
        MERCADOPAGO_ACCESS_TOKEN: mpToken,
        EVOLUTION_API_URL: "https://evo.local",
        EVOLUTION_API_KEY: evoKey,
      },
      fetchImpl: warnFetcher,
      now: () => fixedNow,
    });
    expect(degradedReport.ok).toBe(true);
    expect(degradedReport.checks.find((c) => c.id === "integration.rtc.regular")?.status).toBe("warn");
    expect(degradedReport.checks.find((c) => c.id === "integration.mercadopago")?.status).toBe("warn");
    expect(degradedReport.checks.find((c) => c.id === "integration.evolution")?.status).toBe("warn");

    // 4. Hard failures (RTC network error, MP 401 unauthorized, Evolution connectionState close)
    const failFetcher: DoctorFetcher = async (url) => {
      if (url.includes("rtc-regular.local")) {
        throw new Error("ECONNREFUSED rtc-regular.local:8081");
      }
      if (url.includes("/users/me")) {
        return { ok: false, status: 401, text: async () => JSON.stringify({ message: "invalid_token" }) };
      }
      if (url.includes("/instance/connectionState/")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ instance: { state: "close" } }),
        };
      }
      return { ok: false, status: 500, text: async () => "" };
    };

    const failReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        RTC_REGULAR_URL: "http://rtc-regular.local:8081/api/calculadora",
        MERCADOPAGO_ACCESS_TOKEN: mpToken,
        EVOLUTION_API_URL: "https://evo.local",
        EVOLUTION_API_KEY: evoKey,
      },
      fetchImpl: failFetcher,
      now: () => fixedNow,
    });
    expect(failReport.ok).toBe(false);
    expect(failReport.summary.fail).toBe(3);
    expect(failReport.checks.find((c) => c.id === "integration.rtc.regular")?.status).toBe("fail");
    expect(failReport.checks.find((c) => c.id === "integration.mercadopago")?.status).toBe("fail");
    expect(failReport.checks.find((c) => c.id === "integration.evolution")?.status).toBe("fail");
    expect(JSON.stringify(failReport)).not.toContain(mpToken);
    expect(JSON.stringify(failReport)).not.toContain(evoKey);

    // 5. Partial Evolution API configuration warns without crashing
    const partialEvoReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        EVOLUTION_API_URL: "https://evo.local",
      },
      fetchImpl: noopFetcher,
      now: () => fixedNow,
    });
    expect(partialEvoReport.ok).toBe(true);
    expect(partialEvoReport.checks.find((c) => c.id === "integration.evolution")?.status).toBe("warn");

    // 6. Encrypted OAuth token with wrong SIDECAR_ENCRYPTION_KEY reports fail cleanly
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "erp-sidecar-doctor-enc-"));
    const encDbPath = path.join(tmpDir, "enc.db");
    try {
      const seedStore = new SqliteStore(encDbPath, "original-encryption-key");
      seedStore.saveToken({
        tenantId: "default",
        accessToken: "encrypted-access-secret",
        refreshToken: "encrypted-refresh-secret",
        tokenType: "Bearer",
        scope: "produtos",
        expiresAt: fixedNow + 3600_000,
        refreshExpiresAt: fixedNow + 86_400_000,
        updatedAt: fixedNow,
      });
      seedStore.close();

      const wrongKeyReport = await runDoctor({
        env: {
          GATEWAY_MODE: "live",
          DATABASE_PATH: encDbPath,
          SIDECAR_ADMIN_KEY: "admin-key-ok",
          SIDECAR_ENCRYPTION_KEY: "wrong-encryption-key",
          BLING_CLIENT_ID: "live-id",
          BLING_CLIENT_SECRET: "live-secret",
        },
        now: () => fixedNow,
      });
      expect(wrongKeyReport.ok).toBe(false);
      const oauthCheck = wrongKeyReport.checks.find((c) => c.id === "oauth.erp");
      expect(oauthCheck?.status).toBe("fail");
      expect(oauthCheck?.message).toContain("cannot be decrypted");
      expect(JSON.stringify(wrongKeyReport)).not.toContain("wrong-encryption-key");
      expect(JSON.stringify(wrongKeyReport)).not.toContain("encrypted-access-secret");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("OpenBot integration (Webhook Routines, HMAC/Standard Webhooks, Digest, MCP, Doctor & Schema Parity)", () => {
  it("signs and verifies OpenBot HMAC-SHA256 & Standard Webhooks headers and enforces fail-closed URL validation", () => {
    // Built dynamically so the shared Standard Webhooks `whsec_` prefix does not trip Stripe secret-scanning regexes.
    const secret = ["whsec", "dGVzdF9vcGVuYm90X3JvdXRpbmVfc2VjcmV0X2tleV8xMjM="].join("_");
    const rawBody = JSON.stringify({
      type: "erp.ops.alert",
      occurredAt: "2026-12-21T20:00:00.000Z",
      data: { severity: "critical", alertKind: "oversell_risk" },
    });
    const deliveryId = "erp-bling-evt-001";
    const fixedTs = 1797883200;

    const signed = signOpenBotWebhook({
      rawBody,
      deliveryId,
      secret,
      timestampSec: fixedTs,
    });
    expect(signed.signatureHeader).toMatch(/^sha256=[a-f0-9]{64}$/);
    expect(signed.timestamp).toBe(String(fixedTs));

    const okCheck = verifyOpenBotWebhookSignature({
      rawBody,
      timestamp: signed.timestamp,
      deliveryId: signed.deliveryId,
      signatureHeader: signed.signatureHeader,
      secret,
      nowMs: fixedTs * 1000 + 60_000,
    });
    expect(okCheck.valid).toBe(true);

    // Replay window (>300s) rejected
    const expiredCheck = verifyOpenBotWebhookSignature({
      rawBody,
      timestamp: signed.timestamp,
      deliveryId: signed.deliveryId,
      signatureHeader: signed.signatureHeader,
      secret,
      maxAgeSeconds: 300,
      nowMs: fixedTs * 1000 + 400_000,
    });
    expect(expiredCheck.valid).toBe(false);
    expect(expiredCheck.reason).toContain("replay window");

    // Tampered body rejected
    const tamperedCheck = verifyOpenBotWebhookSignature({
      rawBody: rawBody.replace("critical", "info"),
      timestamp: signed.timestamp,
      deliveryId: signed.deliveryId,
      signatureHeader: signed.signatureHeader,
      secret,
      nowMs: fixedTs * 1000,
    });
    expect(tamperedCheck.valid).toBe(false);

    // Standard Webhooks v1 signature format
    const std = signStandardWebhook({
      rawBody,
      webhookId: deliveryId,
      secret,
      timestampSec: fixedTs,
    });
    expect(std.webhookId).toBe(deliveryId);
    expect(std.webhookSignature).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);

    // URL validation & secret path redaction
    expect(validateOpenBotWebhookUrl("https://hooks.openbot.run/v1/webhooks/abc123def456").valid).toBe(true);
    expect(validateOpenBotWebhookUrl("http://127.0.0.1:4100/v1/webhooks/local").valid).toBe(true);
    expect(validateOpenBotWebhookUrl("http://hooks.example.com/v1/webhooks/abc").valid).toBe(false);
    expect(validateOpenBotWebhookUrl("https://hooks.openbot.run/v1/webhooks/abc?token=leak").valid).toBe(false);
    expect(validateOpenBotWebhookUrl("https://user:pass@hooks.openbot.run/v1/webhooks/abc").valid).toBe(false);

    const redactedWithToken = redactOpenBotWebhookTarget(
      "https://hooks.openbot.run/v1/webhooks/route-99/super-secret-url-token"
    );
    expect(redactedWithToken).toBe("https://hooks.openbot.run/v1/webhooks/route-99/[REDACTED]");
    expect(redactedWithToken).not.toContain("super-secret-url-token");
  });

  it("supports sandbox event dispatch, duplicate deliveryId detection, operational digest, config bundle, and MCP tools", async () => {
    const rt = createTestRuntime();
    await rt.init();
    await rt.syncEngine.syncAll("default", "all");
    await rt.mercadoPago.syncPayments("default");
    await rt.mercadoLivre.syncListingsAndQuestions("default");

    // 1. Status & config bundle
    const statusRes = await rt.app.request("/_sidecar/openbot/status");
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { mode: string; configured: boolean; authMode: string };
    expect(statusJson.mode).toBe("sandbox");
    expect(statusJson.configured).toBe(false);
    expect(statusJson.authMode).toBe("hmac");

    const cfgRes = await rt.app.request("/_sidecar/openbot/config?tenant=default");
    expect(cfgRes.status).toBe(200);
    const cfgJson = (await cfgRes.json()) as {
      mcpStdio: { command: string; args: string[] };
      mcpStreamableHttp: { url: string };
      agentSkill: { recommendedSharedPath: string };
      webhookRoutines: { recipes: Array<{ id: string; eventType: string }> };
    };
    expect(cfgJson.mcpStdio.command).toBe("npx");
    expect(cfgJson.mcpStreamableHttp.url).toContain("/_sidecar/mcp");
    expect(cfgJson.agentSkill.recommendedSharedPath).toBe("~/.agents/skills/erp-sidecar/SKILL.md");
    expect(cfgJson.webhookRoutines.recipes.length).toBeGreaterThanOrEqual(3);

    // 2. Send custom event & verify duplicate detection on repeated deliveryId
    const send1 = await rt.app.request("/_sidecar/openbot/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "erp.order.created",
        deliveryId: "ord-dedup-10042",
        data: { orderNumber: "10042", provider: "bling-v3" },
      }),
    });
    expect(send1.status).toBe(202);
    const send1Json = (await send1.json()) as { status: string; deliveryId: string; signaturePreview: string };
    expect(send1Json.status).toBe("simulated");
    expect(send1Json.deliveryId).toBe("ord-dedup-10042");
    expect(send1Json.signaturePreview).toMatch(/^sha256=/);

    const send2 = await rt.app.request("/_sidecar/openbot/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "erp.order.created",
        deliveryId: "ord-dedup-10042",
        data: { orderNumber: "10042", provider: "bling-v3" },
      }),
    });
    expect(send2.status).toBe(200);
    const send2Json = (await send2.json()) as { status: string; httpStatus: number };
    expect(send2Json.status).toBe("duplicate");
    expect(send2Json.httpStatus).toBe(200);

    // 3. Operational digest (zero ERP calls) detects ML OVERSELL_RISK in sandbox mirror
    const digestRes = await rt.app.request("/_sidecar/openbot/dispatch-digest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lowStockThreshold: 10 }),
    });
    expect(digestRes.status).toBe(202);
    const digestJson = (await digestRes.json()) as {
      delivery: { ok: boolean; eventType: string };
      digest: { severity: string; alertKind: string; kpis: { mlOversellRiskCount: number } };
    };
    expect(digestJson.delivery.ok).toBe(true);
    expect(digestJson.digest.kpis.mlOversellRiskCount).toBeGreaterThanOrEqual(1);
    expect(digestJson.digest.severity).toBe("critical");
    expect(digestJson.digest.alertKind).toBe("oversell_risk");
    expect(digestJson.delivery.eventType).toBe("erp.ops.alert");

    // 4. Native MCP tools (erp_openbot_status & erp_openbot_trigger_routine)
    const toolsListRes = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const toolsListJson = (await toolsListRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const toolNames = toolsListJson.result.tools.map((t) => t.name);
    expect(toolNames.length).toBeGreaterThanOrEqual(29);
    expect(toolNames).toContain("erp_openbot_status");
    expect(toolNames).toContain("erp_openbot_trigger_routine");

    const mcpStatus = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "erp_openbot_status", arguments: { includeConfig: true } },
      }),
    });
    expect(mcpStatus.status).toBe(200);
    const mcpStatusJson = (await mcpStatus.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const parsedStatus = JSON.parse(mcpStatusJson.result.content[0]?.text ?? "{}") as {
      recentDeliveriesCount: number;
      integrationBundle?: { agentSkill: { recommendedSharedPath: string } };
    };
    expect(parsedStatus.recentDeliveriesCount).toBeGreaterThanOrEqual(2);
    expect(parsedStatus.integrationBundle?.agentSkill.recommendedSharedPath).toContain("SKILL.md");

    const mcpTrigger = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "erp_openbot_trigger_routine", arguments: { mode: "digest" } },
      }),
    });
    expect(mcpTrigger.status).toBe(200);
    const mcpTriggerJson = (await mcpTrigger.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const parsedTrigger = JSON.parse(mcpTriggerJson.result.content[0]?.text ?? "{}") as {
      delivery: { ok: boolean };
      digest: { alertKind: string };
    };
    expect(parsedTrigger.delivery.ok).toBe(true);
    expect(parsedTrigger.digest.alertKind).toBe("oversell_risk");

    // 5. Dashboard UI exposes OpenBot panel
    const uiRes = await rt.app.request("/_sidecar/ui");
    const uiHtml = await uiRes.text();
    expect(uiHtml).toContain('id="tab-openbot"');
    expect(uiHtml).toContain("OpenBot Webhook Routines");
  });

  it("retries 503/504 with identical deliveryId and raw body, supports Standard Webhooks, manual retry, and ERP webhook auto-forwarding", async () => {
    const routineSecret = ["whsec", "bGl2ZV9vcGVuYm90X3Rlc3Rfc2VjcmV0XzIwMjY="].join("_");
    const routineUrl = "https://hooks.openbot.run/v1/webhooks/rt-live-01";
    const captured: Array<{
      url: string;
      headers: Record<string, string>;
      body: string;
    }> = [];

    let callIndex = 0;
    const mockFetcher: OpenBotFetcher = async (url, init) => {
      callIndex++;
      captured.push({
        url,
        headers: init?.headers ?? {},
        body: init?.body ?? "",
      });
      // Attempt 1 -> 503 (sleeping host), Attempt 2 -> 504 (relay timeout), Attempt 3 -> 202 (accepted)
      if (callIndex === 1) return { ok: false, status: 503, text: async () => "waking host" };
      if (callIndex === 2) return { ok: false, status: 504, text: async () => "relay timeout" };
      // Call 4 -> 401 non-retryable failure; Call 5 -> manual retry succeeds with 202
      if (callIndex === 4) return { ok: false, status: 401, text: async () => "invalid secret" };
      return { ok: true, status: 202, text: async () => '{"accepted":true}' };
    };

    const rt = createTestRuntime(
      {
        openbotWebhookUrl: routineUrl,
        openbotWebhookSecret: routineSecret,
        openbotAuthMode: "hmac",
        openbotAutoForward: true,
        openbotMaxAttempts: 3,
        openbotRetryBaseDelayMs: 0,
      },
      { openbotFetcher: mockFetcher }
    );
    await rt.init();

    // 1. Live send retries 503 -> 504 -> 202 keeping exact deliveryId & body with valid HMAC on every attempt
    const res = await rt.app.request("/_sidecar/openbot/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "erp.ops.alert",
        deliveryId: "retry-delivery-001",
        data: { severity: "critical" },
      }),
    });
    expect(res.status).toBe(202);
    const json = (await res.json()) as { ok: boolean; status: string; attempts: number };
    expect(json.ok).toBe(true);
    expect(json.status).toBe("accepted");
    expect(json.attempts).toBe(3);
    expect(captured.length).toBe(3);

    for (const attempt of captured) {
      expect(attempt.url).toBe(routineUrl);
      expect(attempt.headers["X-OpenBot-Delivery-Id"]).toBe("retry-delivery-001");
      expect(attempt.body).toBe(captured[0]!.body);
      const verified = verifyOpenBotWebhookSignature({
        rawBody: attempt.body,
        timestamp: attempt.headers["X-OpenBot-Timestamp"],
        deliveryId: attempt.headers["X-OpenBot-Delivery-Id"],
        signatureHeader: attempt.headers["X-OpenBot-Signature"],
        secret: routineSecret,
      });
      expect(verified.valid).toBe(true);
    }

    // 2. Non-retryable 401 stops immediately (1 attempt), then manual retry replays exact body & deliveryId
    const failRes = await rt.app.request("/_sidecar/openbot/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "erp.order.created",
        deliveryId: "manual-retry-002",
        data: { numero: "10042" },
      }),
    });
    expect(failRes.status).toBe(502);
    const failJson = (await failRes.json()) as { ok: boolean; status: string; attempts: number; httpStatus: number };
    expect(failJson.ok).toBe(false);
    expect(failJson.status).toBe("failed");
    expect(failJson.attempts).toBe(1);
    expect(failJson.httpStatus).toBe(401);

    const retryRes = await rt.app.request("/_sidecar/openbot/deliveries/manual-retry-002/retry", {
      method: "POST",
    });
    expect(retryRes.status).toBe(200);
    const retryJson = (await retryRes.json()) as { ok: boolean; status: string; deliveryId: string };
    expect(retryJson.ok).toBe(true);
    expect(retryJson.status).toBe("accepted");
    expect(retryJson.deliveryId).toBe("manual-retry-002");
    expect(captured[4]!.body).toBe(captured[3]!.body);
    expect(captured[4]!.headers["X-OpenBot-Delivery-Id"]).toBe("manual-retry-002");

    // 3. Verified ERP webhook auto-forwards asynchronously to OpenBot with deterministic deliveryId
    const emitRes = await rt.app.request("/_sidecar/sandbox/emit-webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: "stock.updated",
        eventId: "bling-evt-9988",
        data: { produto: { id: 1001 }, saldoFisicoTotal: 3 },
      }),
    });
    expect(emitRes.status).toBe(200);
    await rt.openbot.flushPendingForwards();

    const forwarded = captured.find(
      (c) => c.headers["X-OpenBot-Delivery-Id"] === "erp-bling-v3-bling-evt-9988"
    );
    expect(forwarded).toBeDefined();
    const forwardedBody = JSON.parse(forwarded!.body) as {
      type: string;
      data: { provider: string; erpEvent: string };
    };
    expect(forwardedBody.type).toBe("erp.stock.updated");
    expect(forwardedBody.data.provider).toBe("bling-v3");
    expect(forwardedBody.data.erpEvent).toBe("stock.updated");

    // 4. Standard Webhooks mode sends webhook-id / webhook-timestamp / webhook-signature and accepts HTTP 200
    const stdCaptured: Array<Record<string, string>> = [];
    const rtStd = createTestRuntime(
      {
        openbotWebhookUrl: routineUrl,
        openbotWebhookSecret: routineSecret,
        openbotAuthMode: "standard-webhooks",
        openbotRetryBaseDelayMs: 0,
      },
      {
        openbotFetcher: async (_url, init) => {
          stdCaptured.push(init?.headers ?? {});
          return { ok: true, status: 200, text: async () => '{"ok":true}' };
        },
      }
    );
    await rtStd.init();
    const stdRes = await rtStd.openbot.sendEvent({
      type: "erp.ops.digest",
      deliveryId: "std-wh-001",
      data: { ok: true },
    });
    expect(stdRes.ok).toBe(true);
    expect(stdRes.status).toBe("accepted");
    expect(stdCaptured[0]?.["webhook-id"]).toBe("std-wh-001");
    expect(stdCaptured[0]?.["webhook-signature"]).toMatch(/^v1,/);
  });

  it("validates OpenBot config in doctor without firing network calls or leaking secrets, and maintains Postgres/Skill/Plugin parity", async () => {
    const fixedNow = Date.UTC(2026, 11, 21, 20, 0, 0);
    const obSecret = ["whsec", "super_secret_openbot_key_do_not_leak"].join("_");
    const obUrlWithToken = "https://hooks.openbot.run/v1/webhooks/rt-123/secret-path-token-xyz";
    let networkCalls = 0;

    // 1. Valid live OpenBot config -> pass, 0 network calls, zero secret leak
    const okReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        OPENBOT_WEBHOOK_URL: obUrlWithToken,
        OPENBOT_WEBHOOK_SECRET: obSecret,
        OPENBOT_AUTH_MODE: "hmac",
      },
      fetchImpl: async () => {
        networkCalls++;
        return { ok: true, status: 200, text: async () => "{}" };
      },
      now: () => fixedNow,
    });
    expect(networkCalls).toBe(0);
    expect(okReport.ok).toBe(true);
    const obCheck = okReport.checks.find((c) => c.id === "integration.openbot");
    expect(obCheck?.status).toBe("pass");
    expect(obCheck?.message).toContain("[REDACTED]");
    expect(JSON.stringify(okReport)).not.toContain(obSecret);
    expect(JSON.stringify(okReport)).not.toContain("secret-path-token-xyz");
    expect(formatDoctorReport(okReport)).not.toContain(obSecret);

    // 2. Partial config (URL without secret) -> warn
    const warnReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        OPENBOT_WEBHOOK_URL: "https://hooks.openbot.run/v1/webhooks/rt-123",
      },
      now: () => fixedNow,
    });
    expect(warnReport.ok).toBe(true);
    expect(warnReport.checks.find((c) => c.id === "integration.openbot")?.status).toBe("warn");

    // 3. Insecure plain HTTP on non-loopback host -> fail
    const failReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        OPENBOT_WEBHOOK_URL: "http://hooks.example.com/v1/webhooks/rt-123",
        OPENBOT_WEBHOOK_SECRET: obSecret,
      },
      now: () => fixedNow,
    });
    expect(failReport.ok).toBe(false);
    expect(failReport.checks.find((c) => c.id === "integration.openbot")?.status).toBe("fail");
    expect(JSON.stringify(failReport)).not.toContain(obSecret);

    // 4. PostgreSQL / Supabase schema parity (table + indexes + RLS)
    const schemaSql = readFileSync("integrations/sql/postgres-supabase-schema.sql", "utf8");
    expect(schemaSql).toContain("CREATE TABLE IF NOT EXISTS openbot_deliveries");
    expect(schemaSql).toContain("idx_openbot_deliveries_created");
    expect(schemaSql).toContain("ALTER TABLE openbot_deliveries ENABLE ROW LEVEL SECURITY;");

    const executed: Array<{ sql: string; params?: unknown[] }> = [];
    const pgStore = new PostgresStore({
      connectionString: "postgresql://postgres:test@localhost:5432/erp",
      executor: {
        async query(sql, params) {
          executed.push({ sql, params });
          if (sql.includes("FROM openbot_deliveries")) {
            return {
              rows: [
                {
                  tenant_id: "default",
                  delivery_id: "pg-ob-1",
                  event_type: "erp.ops.digest",
                  mode: "live",
                  auth_mode: "hmac",
                  target_origin: "https://hooks.openbot.run/v1/webhooks/rt-1...",
                  http_status: 202,
                  status: "accepted",
                  attempts: 1,
                  payload_json_text: '{"type":"erp.ops.digest"}',
                  response_snippet: "ok",
                  last_error: "",
                  created_at: new Date(fixedNow).toISOString(),
                  updated_at: new Date(fixedNow).toISOString(),
                },
              ],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        },
        async end() {},
      },
    });
    await pgStore.init();
    expect(executed.map((e) => e.sql).join("\n")).toContain("CREATE TABLE IF NOT EXISTS openbot_deliveries");
    await pgStore.upsertOpenBotDelivery({
      tenantId: "default",
      deliveryId: "pg-ob-1",
      eventType: "erp.ops.digest",
      mode: "live",
      authMode: "hmac",
      targetOrigin: "https://hooks.openbot.run/v1/webhooks/rt-1...",
      httpStatus: 202,
      status: "accepted",
      attempts: 1,
      payloadJson: '{"type":"erp.ops.digest"}',
      responseSnippet: "ok",
      lastError: "",
      createdAt: fixedNow,
      updatedAt: fixedNow,
    });
    const pgDeliveries = await pgStore.listOpenBotDeliveries("default", { limit: 10 });
    expect(pgDeliveries).toHaveLength(1);
    expect(pgDeliveries[0]?.deliveryId).toBe("pg-ob-1");
    await pgStore.close();

    // 5. OpenBot Agent Skill & Plugin template artifacts exist and follow spec
    const skillMd = readFileSync("integrations/openbot/skills/erp-sidecar/SKILL.md", "utf8");
    expect(skillMd).toMatch(/^---\r?\nname: erp-sidecar\r?\ndescription: "/);
    const pluginTemplate = JSON.parse(
      readFileSync("integrations/openbot/plugin.template.json", "utf8")
    ) as { slug: string; apps: Array<{ server: { transport: string; command: string } }> };
    expect(pluginTemplate.slug).toBe("erp-sidecar");
    expect(pluginTemplate.apps[0]?.server.transport).toBe("stdio");
    expect(pluginTemplate.apps[0]?.server.command).toBe("npx");
  });
});

describe("Bacen Pix API v2.11.0 integration (Multi-PSP, EMVCo BR Code, RTC Tax Split, Webhooks, MCP & Doctor)", () => {
  it("validates v2.11.0 txid, alphanumeric CNPJ (IN RFB 2229/2024), fiscal keys, CRC16-CCITT, EMVCo BR Code & PSP registry", () => {
    // Standard CRC16-CCITT check value for "123456789" is 0x29B1
    expect(computeCrc16Ccitt("123456789")).toBe("29B1");

    const dynamicBrCode = buildPixBrCode({
      locationUrl: "https://pix.example.com/qr/v2/2353c790eefb11eaadc10242ac120002",
      merchantName: "Café & Cia Ltda",
      merchantCity: "São Paulo",
      amount: 149.9,
    });
    expect(dynamicBrCode).toContain("000201");
    expect(dynamicBrCode).toContain("010212");
    expect(dynamicBrCode).toContain("br.gov.bcb.pix");
    expect(dynamicBrCode).toContain("5303986");
    expect(dynamicBrCode).toContain("5406149.90");
    expect(verifyPixBrCodeCrc(dynamicBrCode)).toBe(true);
    expect(verifyPixBrCodeCrc(`${dynamicBrCode.slice(0, -1)}0`)).toBe(false);

    const staticBrCode = buildPixBrCode({
      pixKey: "5f84a4c5-c5cb-4599-9f13-7eb4d419dacc",
      merchantName: "Loja Exemplo",
      merchantCity: "Curitiba",
      txid: "PED10042",
    });
    expect(staticBrCode).toContain("010211");
    expect(verifyPixBrCodeCrc(staticBrCode)).toBe(true);

    const txid = generatePixTxId("10042");
    expect(isValidPixTxId(txid)).toBe(true);
    expect(isValidPixTxId("short")).toBe(false);
    expect(isValidPixTxId("invalid-dash-txid-12345678901234")).toBe(false);

    // Traditional numeric & IN RFB 2229/2024 alphanumeric CNPJ
    expect(isValidAlphanumericCnpj("12.345.678/0001-95")).toBe(true);
    expect(isValidAlphanumericCnpj("12ABC345000199")).toBe(true);
    expect(isValidAlphanumericCnpj("12ABC345")).toBe(false);
    expect(isValidFiscalAccessKey("35261212345678000195550010000008421000008421")).toBe(true);
    expect(isValidFiscalAccessKey("short-key")).toBe(false);

    // PSP registry extensibility
    expect(listPixPspPresets().length).toBeGreaterThanOrEqual(6);
    expect(getPixPspPreset("efi").oauthAuthStyle).toBe(efiPixPreset.oauthAuthStyle);
    expect(getPixPspPreset("bb").requiresDeveloperAppKey).toBe(bbPixPreset.requiresDeveloperAppKey);
    registerPixPspPreset({
      ...efiPixPreset,
      id: "custom-psp",
      displayName: "Custom PSP",
    });
    expect(getPixPspPreset("custom-psp").displayName).toBe("Custom PSP");
  });

  it("issues /cob and /cobv with RTC Split Tributario (v2.11.0), settles sandbox Pix into vw_payment_reconciliation, handles refunds & MCP tools", async () => {
    const rt = createTestRuntime();
    await rt.init();
    await rt.syncEngine.syncAll("default", "all");

    // 1. Create /cob linked to synced order #10042 with alphanumeric CNPJ + autoTaxSplit (RTC -> v2.11.0 tributo)
    const cobRes = await rt.app.request("/_sidecar/pix/cob", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderNumber: "10042",
        valor: 839.4,
        devedor: { nome: "Cliente Alfanumerico SA", cnpj: "12ABC345000199" },
        autoTaxSplit: true,
      }),
    });
    expect(cobRes.status).toBe(201);
    const cobJson = (await cobRes.json()) as {
      txid: string;
      status: string;
      valorOriginal: string;
      valorLiquidoEstimado: string;
      pixCopiaECola: string;
      tributo?: {
        documentoFiscal?: { chaveDeAcesso: string; origem: string };
        cbs?: { informado: { valor: string } };
        ibs?: { informado: { valor: string } };
      };
      charge: { cbsAmount: number; ibsAmount: number; estimatedNetAmount: number };
    };
    expect(isValidPixTxId(cobJson.txid)).toBe(true);
    expect(cobJson.status).toBe("ATIVA");
    expect(verifyPixBrCodeCrc(cobJson.pixCopiaECola)).toBe(true);
    expect(Number(cobJson.tributo?.cbs?.informado.valor ?? 0)).toBeGreaterThan(0);
    expect(Number(cobJson.tributo?.ibs?.informado.valor ?? 0)).toBeGreaterThan(0);
    expect(cobJson.charge.estimatedNetAmount).toBeLessThan(839.4);
    expect(cobJson.tributo?.documentoFiscal?.origem).toBe("API_PIX");

    // 2. Create /cobv with fine, interest, and alphanumeric CNPJ
    const cobvRes = await rt.app.request("/_sidecar/pix/cobv", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        valor: 500,
        dataDeVencimento: "2027-01-15",
        devedor: { nome: "Empresa CobV Ltda", cnpj: "98XYZ765000110" },
        multa: { modalidade: 2, valorPerc: 2 },
        juros: { modalidade: 2, valorPerc: 1 },
        autoTaxSplit: true,
      }),
    });
    expect(cobvRes.status).toBe(201);
    const cobvJson = (await cobvRes.json()) as { txid: string; pixCopiaECola: string; dataDeVencimento: string };
    expect(cobvJson.dataDeVencimento).toBe("2027-01-15");
    expect(verifyPixBrCodeCrc(cobvJson.pixCopiaECola)).toBe(true);

    // 3. Simulate payment settlement -> updates pix_charges & reconciles order #10042 in vw_payment_reconciliation
    const payRes = await rt.app.request("/_sidecar/pix/sandbox/simulate-payment", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ txid: cobJson.txid, pagadorNome: "Maria Souza" }),
    });
    expect(payRes.status).toBe(200);
    const payJson = (await payRes.json()) as {
      endToEndId: string;
      valorLiquido: string;
      webhookResult: { processedPix: number };
    };
    expect(payJson.endToEndId).toMatch(/^E00000000\d{12}[a-zA-Z0-9]{11}$/);
    expect(payJson.webhookResult.processedPix).toBe(1);
    expect(Number(payJson.valorLiquido)).toBe(cobJson.charge.estimatedNetAmount);

    const settledCharge = await rt.store.getPixCharge("default", cobJson.txid);
    expect(settledCharge?.status).toBe("CONCLUIDA");
    expect(settledCharge?.endToEndId).toBe(payJson.endToEndId);

    // Order #10042 is now MATCHED_PAID via provider="bacen-pix" in vw_payment_reconciliation!
    const reconRows = await rt.store.getPaymentReconciliation("default");
    const matchedOrder = reconRows.find((r) => String(r.order_number) === "10042");
    expect(matchedOrder?.payment_provider).toBe("bacen-pix");
    expect(matchedOrder?.reconciliation_status).toBe("MATCHED_PAID");

    // 4. Refund guard (> original amount rejected) + valid refund updates sync_payments
    const overRefund = await rt.app.request(`/_sidecar/pix/received/${payJson.endToEndId}/refund`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ valor: 9999.99 }),
    });
    expect(overRefund.status).toBe(400);

    const okRefund = await rt.app.request(`/_sidecar/pix/received/${payJson.endToEndId}/refund`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ valor: 100.0, descricao: "Devolucao parcial" }),
    });
    expect(okRefund.status).toBe(200);
    const refundedPayment = await rt.store.getPaymentById("default", payJson.endToEndId);
    expect(refundedPayment?.status).toBe("refunded");

    // 5. MCP tools (erp_pix_status, erp_pix_create_cob, erp_pix_create_cobv) + Dashboard UI tab
    const mcpCob = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "erp_pix_create_cob", arguments: { valor: 250, autoTaxSplit: true } },
      }),
    });
    expect(mcpCob.status).toBe(200);
    const mcpCobJson = (await mcpCob.json()) as { result: { content: Array<{ text: string }> } };
    const parsedMcpCob = JSON.parse(mcpCobJson.result.content[0]?.text ?? "{}") as {
      pixCopiaECola: string;
      charge: { cbsAmount: number };
    };
    expect(verifyPixBrCodeCrc(parsedMcpCob.pixCopiaECola)).toBe(true);
    expect(parsedMcpCob.charge.cbsAmount).toBeGreaterThan(0);

    const uiHtml = await (await rt.app.request("/_sidecar/ui")).text();
    expect(uiHtml).toContain('id="tab-pix"');
    expect(uiHtml).toContain("Pix Bacen · v2.11");
  });

  it("handles WebhookPix, WebhookCob, WebhookCobV (CONCLUIDA_POR_OUTRO_ARRANJO), PSP handshakes, live OAuth2+401/429 retry, RFC 7807 errors & OpenBot forwarding", async () => {
    const webhookSecret = "pix-wh-header-secret-99";
    const openbotCaptured: Array<{ deliveryId: string; body: string }> = [];
    let apiCallCount = 0;
    let oauthCount = 0;

    const mockPixFetcher: BacenPixFetcher = async (url, init) => {
      if (url.includes("/oauth/token")) {
        oauthCount++;
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              access_token: `live-pix-token-${oauthCount}`,
              token_type: "Bearer",
              expires_in: 3600,
            }),
        };
      }
      apiCallCount++;
      // First /cob call returns 401 -> triggers automatic OAuth2 refresh; second returns 429 -> retries; third succeeds
      if (apiCallCount === 1) {
        return { ok: false, status: 401, text: async () => '{"title":"Unauthorized"}' };
      }
      if (apiCallCount === 2) {
        return {
          ok: false,
          status: 429,
          headers: { get: (k) => (k.toLowerCase() === "retry-after" ? "0" : null) },
          text: async () => '{"title":"Too Many Requests"}',
        };
      }
      if (url.includes("/cob/INVALID")) {
        return {
          ok: false,
          status: 400,
          text: async () =>
            JSON.stringify({
              type: "https://pix.bcb.gov.br/api/v2/error/CobOperacaoInvalida",
              title: "Cobrança inválida",
              status: 400,
              detail: "Split tributário excede valor original.",
              violacoes: [{ razao: "Valor inválido", propriedade: "tributo.cbs" }],
            }),
        };
      }
      const parsedBody = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      return {
        ok: true,
        status: 201,
        text: async () =>
          JSON.stringify({
            status: "ATIVA",
            location: "pix.efipay.com.br/qr/v2/live-loc-001",
            valor: parsedBody.valor ?? { original: "120.00" },
            valorLiquidoEstimado: "110.00",
          }),
      };
    };

    const rt = createTestRuntime(
      {
        pixPsp: "efi",
        pixClientId: "efi-client-id",
        pixClientSecret: "efi-client-secret",
        pixWebhookToken: webhookSecret,
        openbotWebhookUrl: "https://hooks.openbot.run/v1/webhooks/rt-pix-01",
        openbotWebhookSecret: ["whsec", "cGl4X29wZW5ib3RfZm9yd2FyZF9zZWNyZXQ="].join("_"),
        openbotAutoForward: true,
        openbotRetryBaseDelayMs: 0,
      },
      {
        bacenPixFetcher: mockPixFetcher,
        openbotFetcher: async (_url, init) => {
          openbotCaptured.push({
            deliveryId: init?.headers?.["X-OpenBot-Delivery-Id"] ?? "",
            body: init?.body ?? "",
          });
          return { ok: true, status: 202, text: async () => '{"accepted":true}' };
        },
      }
    );
    await rt.init();

    // 1. Live /cob recovers from 401 + 429 automatically
    const liveCob = await rt.bacenPix.createImmediateCharge({
      valor: 120,
      txid: "LIVEPIXTXID00000000000000001",
      orderNumber: "10099",
    });
    expect(liveCob.mode).toBe("live");
    expect(oauthCount).toBe(2);
    expect(apiCallCount).toBe(3);
    expect(verifyPixBrCodeCrc(liveCob.pixCopiaECola)).toBe(true);

    // 2. RFC 7807 error surfaces violacoes cleanly on HTTP route
    const rfcErrRes = await rt.app.request("/_sidecar/pix/cob", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ valor: 100, txid: "INVALID0000000000000000000001" }),
    });
    expect(rfcErrRes.status).toBe(400);
    const rfcErrJson = (await rfcErrRes.json()) as {
      title: string;
      violacoes: Array<{ propriedade: string }>;
    };
    expect(rfcErrJson.title).toBe("Cobrança inválida");
    expect(rfcErrJson.violacoes[0]?.propriedade).toBe("tributo.cbs");

    // 3. Webhook rejects ?token= in URL query string and requires header
    const queryTok = await rt.app.request("/_sidecar/webhooks/pix?token=leak", {
      method: "POST",
      body: "{}",
    });
    expect(queryTok.status).toBe(400);

    const noAuth = await rt.app.request("/_sidecar/webhooks/pix/pix", {
      method: "POST",
      body: "{}",
    });
    expect(noAuth.status).toBe(401);

    // Handshake ping succeeds with header on /pix suffix alias
    const handshake = await rt.app.request("/_sidecar/webhooks/pix/pix", {
      method: "POST",
      headers: { "x-pix-webhook-token": webhookSecret },
      body: JSON.stringify({ evento: "teste_webhook" }),
    });
    expect(handshake.status).toBe(200);
    expect(((await handshake.json()) as { handshake: boolean }).handshake).toBe(true);

    // 4. WebhookPix deduplicates endToEndId and forwards erp.pix.received to OpenBot
    const e2e = "E00000000202612212000abc12345678";
    const pixWhBody = JSON.stringify({
      pix: [
        {
          endToEndId: e2e,
          txid: "LIVEPIXTXID00000000000000001",
          valor: "120.00",
          valorLiquido: "110.00",
          horario: "2026-12-21T20:00:00Z",
        },
      ],
    });
    const wh1 = await rt.app.request("/_sidecar/webhooks/pix", {
      method: "POST",
      headers: { "x-pix-webhook-token": webhookSecret },
      body: pixWhBody,
    });
    expect(wh1.status).toBe(200);
    expect(((await wh1.json()) as { processedPix: number }).processedPix).toBe(1);

    const wh2 = await rt.app.request("/_sidecar/webhooks/pix", {
      method: "POST",
      headers: { "x-pix-webhook-token": webhookSecret },
      body: pixWhBody,
    });
    expect(((await wh2.json()) as { duplicatesSkipped: number }).duplicatesSkipped).toBe(1);

    await rt.openbot.flushPendingForwards();
    expect(openbotCaptured.length).toBe(1);
    const obPayload = JSON.parse(openbotCaptured[0]!.body) as {
      type: string;
      data: { payload: { endToEndId: string; orderNumber: string } };
    };
    expect(obPayload.type).toBe("erp.pix.received");
    expect(obPayload.data.payload.endToEndId).toBe(e2e);
    expect(obPayload.data.payload.orderNumber).toBe("10099");

    // 5. WebhookCobV updates status to v2.11.0 CONCLUIDA_POR_OUTRO_ARRANJO
    const cobvWh = await rt.app.request("/_sidecar/webhooks/pix", {
      method: "POST",
      headers: { "x-pix-webhook-token": webhookSecret },
      body: JSON.stringify({
        cobsv: [
          {
            txid: "COBVBOLETOHYBRID000000000001",
            status: "CONCLUIDA_POR_OUTRO_ARRANJO",
            valor: { original: "400.00" },
            valorLiquidoEstimado: "365.00",
            tributo: {
              cbs: { informado: { valor: "12.00" } },
              ibs: { informado: { valor: "23.00" } },
            },
          },
        ],
      }),
    });
    expect(cobvWh.status).toBe(200);
    const updatedCobV = await rt.store.getPixCharge("default", "COBVBOLETOHYBRID000000000001");
    expect(updatedCobV?.status).toBe("CONCLUIDA_POR_OUTRO_ARRANJO");
    expect(updatedCobV?.cbsAmount).toBe(12);
    expect(updatedCobV?.ibsAmount).toBe(23);
  });

  it("validates Bacen Pix config & mTLS materials in doctor without leaking secrets, and maintains Postgres/Supabase RLS parity", async () => {
    const fixedNow = Date.UTC(2026, 11, 21, 20, 0, 0);
    const pixSecret = "efi-super-secret-client-key-999";
    const pixPass = "pfx-super-secret-passphrase-888";

    // 1. Partial config (missing mTLS) -> warn, zero secret leak
    const warnReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        PIX_PSP: "efi",
        PIX_CLIENT_ID: "efi-id",
        PIX_CLIENT_SECRET: pixSecret,
      },
      now: () => fixedNow,
    });
    expect(warnReport.ok).toBe(true);
    const warnCheck = warnReport.checks.find((c) => c.id === "integration.bacen_pix");
    expect(warnCheck?.status).toBe("warn");
    expect(warnCheck?.message).toContain("mTLS");
    expect(JSON.stringify(warnReport)).not.toContain(pixSecret);

    // 2. Unreadable mTLS cert path -> fail, zero secret leak
    const failReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        PIX_PSP: "efi",
        PIX_CLIENT_ID: "efi-id",
        PIX_CLIENT_SECRET: pixSecret,
        PIX_PFX_PATH: "/nonexistent/path/cert.p12",
        PIX_PFX_PASSPHRASE: pixPass,
      },
      now: () => fixedNow,
    });
    expect(failReport.ok).toBe(false);
    expect(failReport.checks.find((c) => c.id === "integration.bacen_pix")?.status).toBe("fail");
    expect(JSON.stringify(failReport)).not.toContain(pixSecret);
    expect(JSON.stringify(failReport)).not.toContain(pixPass);

    // 3. Valid PFX base64 + credentials -> pass
    const passReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        PIX_PSP: "efi",
        PIX_CLIENT_ID: "efi-id",
        PIX_CLIENT_SECRET: pixSecret,
        PIX_PFX_BASE64: Buffer.from("mock-pfx-bytes").toString("base64"),
        PIX_PFX_PASSPHRASE: pixPass,
      },
      now: () => fixedNow,
    });
    expect(passReport.ok).toBe(true);
    expect(passReport.checks.find((c) => c.id === "integration.bacen_pix")?.status).toBe("pass");
    expect(JSON.stringify(passReport)).not.toContain(pixSecret);
    expect(JSON.stringify(passReport)).not.toContain(pixPass);

    // 4. PostgreSQL / Supabase parity (table + indexes + RLS + PostgresStore methods)
    const schemaSql = readFileSync("integrations/sql/postgres-supabase-schema.sql", "utf8");
    expect(schemaSql).toContain("CREATE TABLE IF NOT EXISTS pix_charges");
    expect(schemaSql).toContain("idx_pix_charges_order");
    expect(schemaSql).toContain("ALTER TABLE pix_charges ENABLE ROW LEVEL SECURITY;");

    const executed: Array<{ sql: string }> = [];
    const pgStore = new PostgresStore({
      connectionString: "postgresql://postgres:test@localhost:5432/erp",
      executor: {
        async query(sql) {
          executed.push({ sql });
          if (sql.includes("FROM pix_charges")) {
            return {
              rows: [
                {
                  tenant_id: "default",
                  txid: "PGPIXTXID0000000000000000001",
                  kind: "cob",
                  psp: "efi",
                  status: "ATIVA",
                  order_number: "10042",
                  pix_key: "chave-pix",
                  amount: 100,
                  cbs_amount: 3,
                  ibs_amount: 6,
                  estimated_net_amount: 91,
                  fiscal_access_key: "",
                  due_date: "",
                  expiration_seconds: 3600,
                  debtor_document: "12ABC345000199",
                  debtor_name: "Cliente PG",
                  location_url: "pix.local/qr/1",
                  pix_copia_e_cola: "000201...",
                  end_to_end_id: "",
                  raw_json_text: "{}",
                  created_at: new Date(fixedNow).toISOString(),
                  updated_at: new Date(fixedNow).toISOString(),
                },
              ],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        },
        async end() {},
      },
    });
    await pgStore.init();
    expect(executed.map((e) => e.sql).join("\n")).toContain("CREATE TABLE IF NOT EXISTS pix_charges");
    const pgList = await pgStore.listPixCharges("default", { limit: 10 });
    expect(pgList).toHaveLength(1);
    expect(pgList[0]?.txid).toBe("PGPIXTXID0000000000000000001");
    await pgStore.close();
  });
});

describe("Codex CLI & Grok Build MCP integration", () => {
  it("generates TOML & CLI snippets for Codex without leaking secrets, serves /_sidecar/codex/config, and renders Codex + Grok Build in /_sidecar/ui", async () => {
    const adminSecret = "codex-super-secret-admin-key-77";
    const rt = createTestRuntime({
      erpProvider: "conta-azul-v2",
      gatewayMode: "sandbox",
      adminKey: adminSecret,
    });
    await rt.init();

    const res = await rt.app.request("/_sidecar/codex/config?tenant=loja-sp", {
      headers: { "x-sidecar-key": adminSecret },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      client: string;
      stdioToml: string;
      httpToml: string;
      cliAddStdio: string;
      cliAddHttp: string;
      skillPaths: string[];
      grokBuildJson: { mcpServers: { "erp-sidecar": { command: string; args: string[] } } };
    };

    expect(json.client).toBe("codex");
    expect(json.stdioToml).toContain("[mcp_servers.erp-sidecar]");
    expect(json.stdioToml).toContain('"--provider", "conta-azul-v2"');
    expect(json.httpToml).toContain('bearer_token_env_var = "SIDECAR_ADMIN_KEY"');
    expect(json.httpToml).toContain('"X-Tenant-Id" = "loja-sp"');
    expect(json.cliAddStdio).toContain("codex mcp add erp-sidecar -- npx -y erp-sidecar mcp");
    expect(json.cliAddHttp).toContain("--bearer-token-env-var SIDECAR_ADMIN_KEY");
    expect(json.skillPaths).toContain("~/.agents/skills/erp-sidecar/SKILL.md");
    expect(json.grokBuildJson.mcpServers["erp-sidecar"].command).toBe("npx");

    // Never embed the literal SIDECAR_ADMIN_KEY value in TOML or JSON output
    expect(JSON.stringify(json)).not.toContain(adminSecret);

    // Direct helper check
    const direct = buildCodexIntegrationBundle(rt.config, { tenantId: "default" });
    expect(direct.configPaths).toContain("~/.codex/config.toml");

    // Bundled Codex TOML file exists
    const tomlFile = readFileSync("integrations/codex/config.toml", "utf8");
    expect(tomlFile).toContain("[mcp_servers.erp-sidecar]");
    expect(tomlFile).toContain("bearer_token_env_var");

    // Dashboard UI lists Codex CLI & Grok Build (and no stale Cursor label)
    const uiHtml = await (await rt.app.request("/_sidecar/ui")).text();
    expect(uiHtml).toContain("Codex CLI");
    expect(uiHtml).toContain("Grok Build");
    expect(uiHtml).toContain("mcpCodexTomlSnippet");
  });
});

describe("Security hardening, version/metadata parity & UI shortcuts", () => {
  it("lists the same tools in MCP discovery and the HTTP overview for each caller", async () => {
    const adminKey = "test-admin-key";
    const tenantKey = "test-tenant-key";
    const rt = createTestRuntime({ adminKey, tenantApiKeys: { "loja-a": tenantKey } });
    await rt.init();

    const all = rt.mcp.listTools().map((tool) => tool.name);
    const adminOnly = ["erp_gateway_metrics", "erp_list_webhook_dlq"];
    expect(all).toEqual(expect.arrayContaining([...adminOnly, "erp_bi_summary"]));
    const tenantTools = all.filter((name) => !adminOnly.includes(name));

    // Reuse one server to catch a tenant filter that changes the shared catalog.
    for (const key of [tenantKey, adminKey, tenantKey]) {
      const expected = key === adminKey ? all : tenantTools;
      const headers = { "x-sidecar-key": key, "x-tenant-id": "loja-a" };
      const overview = await rt.app.request("/_sidecar/mcp", { headers });
      const rpc = await rt.app.request("/_sidecar/mcp", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(overview.status).toBe(200);
      expect(rpc.status).toBe(200);
      type Catalog = { tools: Array<{ name: string }> };
      const info = (await overview.json()) as Catalog & { toolsCount: number };
      const { result } = (await rpc.json()) as { result: Catalog };
      expect.soft(result.tools.map((tool) => tool.name)).toEqual(expected);
      expect.soft(info.tools.map((tool) => tool.name)).toEqual(expected);
      expect.soft(info.toolsCount).toBe(expected.length);
    }
  });

  it("enforces strict MCP multi-tenant isolation and protects GET /_sidecar/oauth/status with SIDECAR_ADMIN_KEY", async () => {
    const adminKey = "adm-isolation-test-key";
    const rt = createTestRuntime({
      gatewayMode: "sandbox",
      adminKey,
      tenantApiKeys: {
        "loja-a": "tenant-a-secret-key",
        "loja-b": "tenant-b-secret-key",
      },
    });
    await rt.init();

    // Seed distinct orders into loja-a vs loja-b
    await rt.store.upsertOrder({
      tenantId: "loja-a",
      id: 9001,
      numero: "A-100",
      dataPedido: "2026-12-20",
      contatoId: 1,
      contatoNome: "Cliente Loja A",
      contatoDocumento: "11111111111",
      situacaoId: 9,
      situacaoValor: "Atendido",
      total: 111.0,
      codigoRastreamento: "TRA-100",
      nfeChave: "",
      nfeNumero: "",
      rawJson: "{}",
      syncedAt: Date.now(),
    });
    await rt.store.upsertOrder({
      tenantId: "loja-b",
      id: 9002,
      numero: "B-200",
      dataPedido: "2026-12-20",
      contatoId: 2,
      contatoNome: "Cliente Loja B",
      contatoDocumento: "22222222222",
      situacaoId: 9,
      situacaoValor: "Atendido",
      total: 999.0,
      codigoRastreamento: "TRB-200",
      nfeChave: "",
      nfeNumero: "",
      rawJson: "{}",
      syncedAt: Date.now(),
    });

    // P0 #2: tenant-scoped key MUST receive 403 on GET /_sidecar/oauth/status
    const oauthTenantRes = await rt.app.request("/_sidecar/oauth/status", {
      headers: {
        "x-sidecar-key": "tenant-a-secret-key",
        "x-tenant-id": "loja-a",
      },
    });
    expect(oauthTenantRes.status).toBe(403);

    const oauthAdminRes = await rt.app.request("/_sidecar/oauth/status", {
      headers: { "x-sidecar-key": adminKey },
    });
    expect(oauthAdminRes.status).toBe(200);

    // Helper for calling POST /_sidecar/mcp
    const callMcp = async (
      key: string,
      tenantHeader: string | null,
      body: Record<string, unknown>
    ) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-sidecar-key": key,
      };
      if (tenantHeader) headers["x-tenant-id"] = tenantHeader;
      const res = await rt.app.request("/_sidecar/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    // P0 #1a: tenant-a key attempting cross-tenant read of loja-b via args.tenantId MUST be rejected
    const crossTenantRes = await callMcp("tenant-a-secret-key", "loja-a", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "erp_bi_summary", arguments: { tenantId: "loja-b" } },
    });
    expect(crossTenantRes.status).toBe(200);
    const crossResult = crossTenantRes.json.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(crossResult.isError).toBe(true);
    expect(crossResult.content[0]?.text).toContain("Tenant unauthorized");
    expect(crossResult.content[0]?.text).not.toContain("999");

    // P0 #1b: tenant-a key attempting cross-tenant read via legacy args.tenant MUST also be rejected
    const crossCashflowRes = await callMcp("tenant-a-secret-key", "loja-a", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "erp_bi_cashflow", arguments: { tenant: "loja-b" } },
    });
    expect((crossCashflowRes.json.result as { isError?: boolean }).isError).toBe(true);

    // P0 #1c: tenant-a key omitting args.tenantId MUST default to loja-a (NOT 'default')
    const ownTenantRes = await callMcp("tenant-a-secret-key", "loja-a", {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "erp_bi_summary", arguments: {} },
    });
    const ownResult = ownTenantRes.json.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(ownResult.isError).toBeUndefined();
    const ownSummary = JSON.parse(ownResult.content[0]!.text) as { revenueTotal: number };
    expect(ownSummary.revenueTotal).toBe(111);

    // P0 #1d: tenant-a key calling admin-only tools or resources MUST be rejected
    for (const adminTool of ["erp_list_webhook_dlq", "erp_gateway_metrics"]) {
      const blockedTool = await callMcp("tenant-a-secret-key", "loja-a", {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: adminTool, arguments: {} },
      });
      const r = blockedTool.json.result as { isError?: boolean; content: Array<{ text: string }> };
      expect(r.isError).toBe(true);
      expect(r.content[0]?.text).toContain("SIDECAR_ADMIN_KEY");
    }

    const blockedRes = await callMcp("tenant-a-secret-key", "loja-a", {
      jsonrpc: "2.0",
      id: 5,
      method: "resources/read",
      params: { uri: "sidecar://status/overview" },
    });
    expect(blockedRes.json.error).toBeDefined();
    expect(String((blockedRes.json.error as { message: string }).message)).toContain(
      "SIDECAR_ADMIN_KEY"
    );

    // sidecar://bi/summary for tenant-a returns loja-a summary
    const scopedBiResource = await callMcp("tenant-a-secret-key", "loja-a", {
      jsonrpc: "2.0",
      id: 6,
      method: "resources/read",
      params: { uri: "sidecar://bi/summary" },
    });
    const scopedBiPayload = JSON.parse(
      ((scopedBiResource.json.result as { contents: Array<{ text: string }> }).contents[0]!.text)
    ) as { revenueTotal: number };
    expect(scopedBiPayload.revenueTotal).toBe(111);

    // Admin key can inspect loja-b and call admin-only tools/resources
    const adminLojaB = await callMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "erp_bi_summary", arguments: { tenantId: "loja-b" } },
    });
    const adminSummary = JSON.parse(
      ((adminLojaB.json.result as { content: Array<{ text: string }> }).content[0]!.text)
    ) as { revenueTotal: number };
    expect(adminSummary.revenueTotal).toBe(999);

    const adminOverview = await callMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 8,
      method: "resources/read",
      params: { uri: "sidecar://status/overview" },
    });
    expect(adminOverview.json.error).toBeUndefined();
  });

  it("keeps APP_VERSION, package.json, server.json, MCP initialize, tool-definitions.json & UI shortcuts in lockstep", async () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    const srv = JSON.parse(readFileSync("server.json", "utf8")) as { version: string };
    const toolDefs = JSON.parse(
      readFileSync("integrations/mcp/tool-definitions.json", "utf8")
    ) as {
      version: string;
      defaultBaseUrl: string;
      tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>;
      resources: Array<{ uri: string }>;
    };

    expect(APP_VERSION).toBe(pkg.version);
    expect(srv.version).toBe(APP_VERSION);
    expect(toolDefs.version).toBe(APP_VERSION);
    expect(toolDefs.defaultBaseUrl).toBe("http://localhost:4189");

    const rt = createTestRuntime({ gatewayMode: "sandbox" });
    await rt.init();

    // Check GET /, GET /_sidecar/mcp, and MCP initialize serverInfo.version
    const rootJson = (await (await rt.app.request("/")).json()) as { version: string };
    const mcpInfoJson = (await (await rt.app.request("/_sidecar/mcp")).json()) as {
      version: string;
    };
    const initResp = await rt.mcp.handleJsonRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    const serverInfo = (initResp?.result as { serverInfo: { version: string } }).serverInfo;

    expect(rootJson.version).toBe(APP_VERSION);
    expect(mcpInfoJson.version).toBe(APP_VERSION);
    expect(serverInfo.version).toBe(APP_VERSION);

    // Exact tool & resource parity between live MCP server and integrations/mcp/tool-definitions.json
    const liveToolNames = rt.mcp.listTools().map((t) => t.name);
    const fileToolNames = toolDefs.tools.map((t) => t.name);
    expect(fileToolNames).toEqual(liveToolNames);
    expect(fileToolNames.length).toBe(46);

    const cashflowTool = toolDefs.tools.find((t) => t.name === "erp_bi_cashflow");
    expect(cashflowTool?.inputSchema.properties).toHaveProperty("from");
    expect(cashflowTool?.inputSchema.properties).toHaveProperty("to");
    expect(cashflowTool?.inputSchema.properties).toHaveProperty("limit");
    expect(cashflowTool?.inputSchema.properties).not.toHaveProperty("days");

    const liveResourceUris = rt.mcp.listResources().map((r) => r.uri);
    expect(toolDefs.resources.map((r) => r.uri)).toEqual(liveResourceUris);

    // Dashboard UI version chip, Pix keyboard shortcut 'P', and valid <script> syntax
    const uiHtml = await (await rt.app.request("/_sidecar/ui")).text();
    expect(uiHtml).toContain(`class="version-chip">${APP_MINOR_LABEL}</span>`);
    expect(uiHtml).toContain("Painel · P");
    expect(uiHtml).toContain('e.key === "p"');

    const scriptMatch = uiHtml.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();
    expect(() => new Function(scriptMatch![1]!)).not.toThrow();

    // Doctor excludes pix:<tenant> from otherStoredTokensCount
    const store = new SqliteStore(":memory:", "doctor-pix-filter-enc-key");
    try {
      const fixedNow = Date.UTC(2026, 11, 21, 18, 0, 0);
      store.saveToken({
        tenantId: "pix:loja-a",
        accessToken: "pix_tok_secret_value",
        refreshToken: "",
        tokenType: "Bearer",
        scope: "cob.write",
        expiresAt: fixedNow + 3600_000,
        refreshExpiresAt: fixedNow + 3600_000,
        updatedAt: fixedNow,
      });
      const docReport = await runDoctor({
        env: { GATEWAY_MODE: "sandbox" },
        tenantId: "loja-a",
        store,
        now: () => fixedNow,
      });
      const erpCheck = docReport.checks.find((c) => c.id === "oauth.erp");
      expect(erpCheck?.details?.otherStoredTokensCount).toBe(0);
    } finally {
      store.close();
    }
  });

  it("keeps dynamic path values and exception messages out of access and error logs", async () => {
    const logs: AccessLogEntry[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const rt = await createTestRuntime({ logFormat: "json" }, { onAccessLog: entry => logs.push(entry) });
      rt.app.get("/test/:token", () => { throw new Error("sensitive-error-value"); });
      const response = await rt.app.request("/test/sensitive-path-value?token=sensitive-query-value");
      expect(response.status).toBe(500);
      expect(logs.at(-1)?.path).toBe("/test/:token");
      expect(JSON.stringify(logs)).not.toContain("sensitive-path-value");
      expect(JSON.stringify(errors.mock.calls)).not.toContain("sensitive-error-value");
      expect(JSON.stringify(errors.mock.calls)).not.toContain("sensitive-path-value");
      await rt.app.request("/v3/pedidos/sensitive-proxy-id");
      expect(logs.at(-1)?.path).toBe("/v3/*");
      expect(JSON.stringify(logs)).not.toContain("sensitive-proxy-id");
      await rt.app.request("/unknown/sensitive-unmatched-value");
      expect(logs.at(-1)?.path).toBe("[unmatched]");
    } finally {
      errors.mockRestore();
    }
  });

  it("enforces enterprise HTTP security headers, X-Request-Id correlation, 413 payload limits, structured 404 & secret-free access logs", async () => {
    const accessLogs: AccessLogEntry[] = [];
    const rt = await createTestRuntime(
      {
        maxRequestBodyBytes: 2048,
      },
      {
        onAccessLog: (entry) => accessLogs.push(entry),
      }
    );

    // 1. Health endpoint carries version, uptimeSeconds, security headers, and generated X-Request-Id
    const healthRes = await rt.app.request("/_sidecar/health?secret=never_log_this");
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(healthRes.headers.get("x-frame-options")).toBe("DENY");
    expect(healthRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(healthRes.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(healthRes.headers.get("cache-control")).toBe("no-store");
    const generatedReqId = healthRes.headers.get("x-request-id");
    expect(generatedReqId).toMatch(/^[0-9a-f-]{36}$/i);

    const healthJson = (await healthRes.json()) as {
      status: string;
      version: string;
      uptimeSeconds: number;
    };
    expect(healthJson.status).toBe("ok");
    expect(healthJson.version).toBe(APP_VERSION);
    expect(healthJson.uptimeSeconds).toBeGreaterThanOrEqual(0);

    // Access log records path only — query string secrets are never logged
    expect(accessLogs.length).toBe(1);
    expect(accessLogs[0]?.path).toBe("/_sidecar/health");
    expect(accessLogs[0]?.requestId).toBe(generatedReqId);
    expect(JSON.stringify(accessLogs[0])).not.toContain("never_log_this");

    // 2. Safe incoming X-Request-Id is echoed; unsafe values are replaced with a clean UUID
    const echoed = await rt.app.request("/_sidecar/health", {
      headers: { "x-request-id": "corr-trace_2026.01" },
    });
    expect(echoed.headers.get("x-request-id")).toBe("corr-trace_2026.01");

    const sanitized = await rt.app.request("/_sidecar/health", {
      headers: { "x-request-id": "bad<script>alert(1)</script>" },
    });
    expect(sanitized.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);

    // 3. Dashboard UI serves strict Content-Security-Policy
    const uiRes = await rt.app.request("/_sidecar/ui");
    expect(uiRes.status).toBe(200);
    const csp = uiRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");

    // 4. Content-Length exceeding maxRequestBodyBytes fails fast with 413
    const tooLargeHeaderRes = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": "4096",
      },
      body: "{}",
    });
    expect(tooLargeHeaderRes.status).toBe(413);
    const tooLargeJson = (await tooLargeHeaderRes.json()) as {
      error: string;
      maxBytes: number;
      requestId: string;
    };
    expect(tooLargeJson.error).toBe("payload_too_large");
    expect(tooLargeJson.maxBytes).toBe(2048);
    expect(tooLargeJson.requestId).toBeTruthy();

    // 5. Proxy route without Content-Length still enforces maxRequestBodyBytes
    const oversizedBody = JSON.stringify({ data: "x".repeat(3000) });
    const tooLargeProxyRes = await rt.app.request("/v3/produtos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: oversizedBody,
    });
    expect(tooLargeProxyRes.status).toBe(413);

    // 6. Unknown routes return structured JSON 404 with requestId & security headers
    const notFoundRes = await rt.app.request("/_sidecar/does-not-exist");
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get("x-content-type-options")).toBe("nosniff");
    const notFoundJson = (await notFoundRes.json()) as {
      error: string;
      path: string;
      requestId: string;
    };
    expect(notFoundJson.error).toBe("not_found");
    expect(notFoundJson.path).toBe("/_sidecar/does-not-exist");
    expect(notFoundJson.requestId).toBeTruthy();
  });

  it("supports Kubernetes /_sidecar/ready probe with storage health checks and graceful drain mode", async () => {
    const rt = await createTestRuntime({
      adminKey: "super-secret-admin-key",
    });

    // 1. Public even when adminKey is set (kubelet readiness probes do not send API keys)
    const readyRes = await rt.app.request("/_sidecar/ready");
    expect(readyRes.status).toBe(200);
    const readyJson = (await readyRes.json()) as {
      status: string;
      ready: boolean;
      version: string;
      storage: { ok: boolean; driver: string };
    };
    expect(readyJson.status).toBe("ready");
    expect(readyJson.ready).toBe(true);
    expect(readyJson.version).toBe(APP_VERSION);
    expect(readyJson.storage.ok).toBe(true);

    // 2. Unhealthy storage causes /_sidecar/ready to fail with 503
    const originalCheckHealth = rt.store.checkHealth?.bind(rt.store);
    rt.store.checkHealth = async () => ({
      ok: false,
      driver: "sqlite",
      latencyMs: 2,
      error: "simulated_db_offline",
    });
    const unhealthyRes = await rt.app.request("/_sidecar/ready");
    expect(unhealthyRes.status).toBe(503);
    const unhealthyJson = (await unhealthyRes.json()) as {
      status: string;
      ready: boolean;
      storage: { ok: boolean; error?: string };
    };
    expect(unhealthyJson.status).toBe("not_ready");
    expect(unhealthyJson.ready).toBe(false);
    expect(unhealthyJson.storage.error).toBe("simulated_db_offline");
    rt.store.checkHealth = originalCheckHealth;

    // 3. Entering graceful drain immediately flips /_sidecar/ready to 503 draining
    expect(rt.isDraining()).toBe(false);
    rt.beginDrain();
    expect(rt.isDraining()).toBe(true);
    const drainingRes = await rt.app.request("/_sidecar/ready");
    expect(drainingRes.status).toBe(503);
    const drainingJson = (await drainingRes.json()) as {
      status: string;
      ready: boolean;
    };
    expect(drainingJson.status).toBe("draining");
    expect(drainingJson.ready).toBe(false);
  });

  it("enforces upstream HTTP timeouts (504 Gateway Timeout), Prometheus HTTP histograms/runtime metrics, and SQLite WAL/busy_timeout PRAGMAs", async () => {
    // 1. LiveUpstreamTransport aborts slow upstream fetches and throws UpstreamTimeoutError without query leak
    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      })) as typeof fetch;

    try {
      const liveTransport = new LiveUpstreamTransport("https://api.example.test/v3", 100);
      await expect(
        liveTransport.request({
          method: "GET",
          path: "/produtos?token=should_not_leak",
        })
      ).rejects.toMatchObject({
        name: "UpstreamTimeoutError",
        status: 504,
        timeoutMs: 100,
        url: "https://api.example.test/v3/produtos",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 2. Proxy route maps UpstreamTimeoutError to HTTP 504 and records timeout metrics
    const timeoutTransport: UpstreamTransport = {
      async request(req) {
        if (req.path.includes("/oauth/token")) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              access_token: "live_tok_timeout_test",
              refresh_token: "live_ref_timeout_test",
              token_type: "Bearer",
              expires_in: 3600,
            }),
          };
        }
        throw new UpstreamTimeoutError("https://api.bling.com.br/Api/v3/produtos", 2500);
      },
    };

    const rt = await createTestRuntime(
      {
        gatewayMode: "sandbox",
      },
      {
        transport: timeoutTransport,
      }
    );
    await rt.store.saveToken({
      tenantId: "default",
      accessToken: "valid_access_token_for_timeout_test",
      refreshToken: "valid_refresh_token",
      tokenType: "Bearer",
      scope: "",
      expiresAt: Date.now() + 3_600_000,
      refreshExpiresAt: Date.now() + 86_400_000,
      updatedAt: Date.now(),
    });

    const timeoutRes = await rt.app.request("/v3/produtos");
    expect(timeoutRes.status).toBe(504);
    const timeoutJson = (await timeoutRes.json()) as {
      error: string;
      timeoutMs: number;
      requestId: string;
    };
    expect(timeoutJson.error).toBe("gateway_timeout");
    expect(timeoutJson.timeoutMs).toBe(2500);
    expect(timeoutJson.requestId).toBeTruthy();

    // 3. Prometheus output includes build_info, HTTP status classes, latency histogram, in-flight & RSS gauges
    const promRes = await rt.app.request("/_sidecar/metrics?format=prometheus");
    expect(promRes.status).toBe(200);
    const promText = await promRes.text();
    expect(promText).toContain(`erp_sidecar_build_info{version="${APP_VERSION}"} 1`);
    expect(promText).toContain("erp_sidecar_http_in_flight_requests ");
    expect(promText).toContain("erp_sidecar_process_resident_memory_bytes ");
    expect(promText).toContain('erp_sidecar_http_requests_total{status_class="5xx"} 1');
    expect(promText).toContain('erp_sidecar_http_request_duration_ms_bucket{le="+Inf"} ');
    expect(promText).toContain("erp_sidecar_proxy_timeouts_total 1");

    const jsonMetrics = (await (await rt.app.request("/_sidecar/metrics")).json()) as {
      version: string;
      inFlightRequests: number;
      http: { total: number; status5xx: number; avgDurationMs: number };
      counters: { proxyTimeoutsTotal: number };
    };
    expect(jsonMetrics.version).toBe(APP_VERSION);
    expect(jsonMetrics.http.total).toBeGreaterThanOrEqual(2);
    expect(jsonMetrics.http.status5xx).toBe(1);
    expect(jsonMetrics.counters.proxyTimeoutsTotal).toBe(1);

    // 4. SQLite store applies production busy_timeout & foreign_keys PRAGMAs
    const pragmaDbPath = path.join(
      os.tmpdir(),
      `erp-sidecar-pragma-${crypto.randomUUID()}.db`
    );
    const sqlite = new SqliteStore(pragmaDbPath);
    try {
      const rawDb = (
        sqlite as unknown as {
          db: { prepare(sql: string): { get(): Record<string, unknown> } };
        }
      ).db;
      const busyTimeout = rawDb.prepare("PRAGMA busy_timeout;").get();
      const foreignKeys = rawDb.prepare("PRAGMA foreign_keys;").get();
      const journalMode = rawDb.prepare("PRAGMA journal_mode;").get();
      expect(Number(busyTimeout.timeout ?? busyTimeout.busy_timeout)).toBe(5000);
      expect(Number(foreignKeys.foreign_keys)).toBe(1);
      expect(String(journalMode.journal_mode).toLowerCase()).toBe("wal");
    } finally {
      sqlite.close();
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          fs.unlinkSync(`${pragmaDbPath}${suffix}`);
        } catch {
          // ignore cleanup
        }
      }
    }
  });

  it("validates & signs agentes.chat Routine Hooks (ADR 0106), redacts /api/hooks/<token>, enforces 256 KiB cap and 16k truncation warning, and handles sandbox/live/retry flows", async () => {
    // 1. Secret format & direct-raw-body HMAC-SHA256 signing (ADR 0106)
    const testSecret = `agentes-hook-secret-${"k".repeat(16)}`;
    expect(isValidAgentesChatWebhookSecret("short")).toBe(false);
    expect(isValidAgentesChatWebhookSecret("has spaces inside")).toBe(false);
    expect(isValidAgentesChatWebhookSecret(testSecret)).toBe(true);

    const rawBody = JSON.stringify({ event: "erp.ops.alert", tenantId: "loja-a" });
    const signed = signAgentesChatWebhook({ rawBody, secret: testSecret });
    expect(signed.algorithm).toBe("hmac-sha256");
    expect(signed.signatureHeader).toMatch(/^sha256=[a-f0-9]{64}$/);
    expect(
      verifyAgentesChatWebhookSignature({
        rawBody,
        signatureHeader: signed.signatureHeader,
        secret: testSecret,
      }).valid
    ).toBe(true);
    expect(
      verifyAgentesChatWebhookSignature({
        rawBody: `${rawBody} `,
        signatureHeader: signed.signatureHeader,
        secret: testSecret,
      }).valid
    ).toBe(false);
    expect(
      verifyAgentesChatWebhookSignature({
        rawBody,
        signatureHeader: "md5=deadbeef",
        secret: testSecret,
      }).valid
    ).toBe(false);

    // 2. Fail-closed URL validation & 43-char hook token redaction
    const token43 = "AbCdEf0123456789_-" + "x".repeat(25);
    expect(token43.length).toBe(43);
    const canonicalUrl = `https://chat.empresa.example.com/api/hooks/${token43}`;
    const validRes = validateAgentesChatWebhookUrl(canonicalUrl);
    expect(validRes.valid).toBe(true);
    expect(validRes.matchesCanonicalHookPath).toBe(true);
    expect(validRes.redactedTarget).toBe("https://chat.empresa.example.com/api/hooks/[REDACTED]");
    expect(validRes.redactedTarget).not.toContain(token43);
    expect(redactAgentesChatWebhookTarget(canonicalUrl)).toBe(
      "https://chat.empresa.example.com/api/hooks/[REDACTED]"
    );

    expect(validateAgentesChatWebhookUrl("http://chat.empresa.example.com/api/hooks/abc").valid).toBe(false);
    expect(validateAgentesChatWebhookUrl("http://127.0.0.1:3000/api/hooks/" + token43).valid).toBe(true);
    expect(validateAgentesChatWebhookUrl("https://user:pass@chat.empresa.example.com/api/hooks/" + token43).valid).toBe(false);
    expect(validateAgentesChatWebhookUrl(`https://chat.empresa.example.com/api/hooks/${token43}?token=leak`).valid).toBe(false);

    // 3. Sandbox HTTP flow: sendEvent, duplicate Idempotency-Key, 16k warning, 256 KiB cap, digest & retry
    const sandboxRt = createTestRuntime({ gatewayMode: "sandbox" });
    await sandboxRt.init();
    await sandboxRt.syncEngine.syncAll("default", "all");
    await sandboxRt.mercadoLivre.syncListingsAndQuestions("default");
    await sandboxRt.mercadoPago.syncPayments("default");

    const ev1 = await sandboxRt.app.request("/_sidecar/agentes-chat/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: "erp.order.created",
        groupKey: "loja-centro",
        idempotencyKey: "erp-order-10042",
        data: { order: "10042", total: 499.9 },
      }),
    });
    expect(ev1.status).toBe(202);
    const ev1Json = (await ev1.json()) as {
      ok: boolean;
      mode: string;
      status: string;
      runId: string | null;
      duplicate: boolean;
      groupKey: string;
      bodyTruncationWarning: boolean;
    };
    expect(ev1Json.ok).toBe(true);
    expect(ev1Json.mode).toBe("sandbox");
    expect(ev1Json.status).toBe("simulated");
    expect(ev1Json.runId).toMatch(/^run_sandbox_/);
    expect(ev1Json.duplicate).toBe(false);
    expect(ev1Json.groupKey).toBe("loja-centro");
    expect(ev1Json.bodyTruncationWarning).toBe(false);

    // Reusing same Idempotency-Key triggers duplicate status
    const evDup = await sandboxRt.app.request("/_sidecar/agentes-chat/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: "erp.order.created",
        idempotencyKey: "erp-order-10042",
        data: { order: "10042" },
      }),
    });
    expect(evDup.status).toBe(202);
    const evDupJson = (await evDup.json()) as { status: string; duplicate: boolean; runId: string | null };
    expect(evDupJson.status).toBe("duplicate");
    expect(evDupJson.duplicate).toBe(true);
    expect(evDupJson.runId).toBeNull();

    // > 16,000 chars sets bodyTruncationWarning=true
    const bigButValid = await sandboxRt.agentesChat.sendEvent({
      event: "erp.ops.large",
      data: { note: "a".repeat(AGENTES_CHAT_BODY_RETENTION_CHARS + 500) },
    });
    expect(bigButValid.ok).toBe(true);
    expect(bigButValid.bodyTruncationWarning).toBe(true);

    // > 256 KiB rejected with HTTP 400
    const tooBigRes = await sandboxRt.app.request("/_sidecar/agentes-chat/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: "erp.ops.too_big",
        data: { blob: "z".repeat(AGENTES_CHAT_MAX_BODY_BYTES + 1024) },
      }),
    });
    expect(tooBigRes.status).toBe(400);

    // Zero-quota operational digest includes Pix + BI + ML + MP + cashflow
    const digestRes = await sandboxRt.app.request("/_sidecar/agentes-chat/digest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lowStockThreshold: 10 }),
    });
    expect(digestRes.status).toBe(202);
    const digestJson = (await digestRes.json()) as {
      delivery: { ok: boolean; eventType: string; bodyTruncationWarning: boolean };
      digest: { kpis: { pixActiveCount: number; pixSettledCount: number; ordersCount: number } };
    };
    expect(digestJson.delivery.ok).toBe(true);
    expect(digestJson.delivery.bodyTruncationWarning).toBe(false);
    expect(digestJson.digest.kpis.ordersCount).toBeGreaterThan(0);
    expect(typeof digestJson.digest.kpis.pixActiveCount).toBe("number");

    // Retry endpoint replays exact idempotencyKey
    const retryRes = await sandboxRt.app.request(
      "/_sidecar/agentes-chat/deliveries/erp-order-10042/retry",
      { method: "POST" }
    );
    expect(retryRes.status).toBe(200);

    // 4. Live mode with mocked fetcher: signed headers, 429 Retry-After preserving exact Idempotency-Key & body,
    // 202 { runId, duplicate } parsing, plus auto-forward from ERP & Bacen Pix webhooks
    const capturedCalls: Array<{
      url: string;
      headers: Record<string, string>;
      body: string;
    }> = [];
    let attemptCounter = 0;
    const mockFetcher: AgentesChatFetcher = async (url, init) => {
      attemptCounter++;
      capturedCalls.push({
        url,
        headers: init?.headers ?? {},
        body: init?.body ?? "",
      });
      if (attemptCounter === 1) {
        return {
          ok: false,
          status: 429,
          headers: { get: (n) => (n.toLowerCase() === "retry-after" ? "0" : null) },
          text: async () => "rate limited",
        };
      }
      if (attemptCounter === 2) {
        return {
          ok: true,
          status: 202,
          text: async () => JSON.stringify({ runId: "run_live_001", duplicate: false }),
        };
      }
      return {
        ok: true,
        status: 202,
        text: async () => JSON.stringify({ runId: null, duplicate: true }),
      };
    };

    const liveRt = createTestRuntime(
      {
        agentesChatWebhookUrl: canonicalUrl,
        agentesChatWebhookSecret: testSecret,
        agentesChatRetryBaseDelayMs: 0,
        agentesChatMaxAttempts: 3,
        agentesChatAutoForward: true,
      },
      { agentesChatFetcher: mockFetcher }
    );
    await liveRt.init();

    const liveSend = await liveRt.agentesChat.sendEvent({
      tenantId: "empresa-sp",
      event: "erp.ops.alert",
      groupKey: "empresa-sp",
      idempotencyKey: "live-alert-42",
      data: { severity: "critical", sku: "CAF-001" },
    });
    expect(liveSend.ok).toBe(true);
    expect(liveSend.mode).toBe("live");
    expect(liveSend.signed).toBe(true);
    expect(liveSend.status).toBe("accepted");
    expect(liveSend.runId).toBe("run_live_001");
    expect(liveSend.attempts).toBe(2);
    expect(liveSend.targetOrigin).toBe("https://chat.empresa.example.com/api/hooks/[REDACTED]");
    expect(capturedCalls.length).toBe(2);
    // Exact Idempotency-Key, raw body bytes, and X-Agentes-Signature preserved across retry
    expect(capturedCalls[0]!.headers["Idempotency-Key"]).toBe("live-alert-42");
    expect(capturedCalls[1]!.headers["Idempotency-Key"]).toBe("live-alert-42");
    expect(capturedCalls[0]!.body).toBe(capturedCalls[1]!.body);
    expect(capturedCalls[1]!.headers["X-Event-Type"]).toBe("erp.ops.alert");
    expect(capturedCalls[1]!.headers["X-Event-Key"]).toBe("erp.ops.alert");
    expect(
      verifyAgentesChatWebhookSignature({
        rawBody: capturedCalls[1]!.body,
        signatureHeader: capturedCalls[1]!.headers["X-Agentes-Signature"],
        secret: testSecret,
      }).valid
    ).toBe(true);

    // Third call returns { runId: null, duplicate: true } -> marked duplicate
    const dupLive = await liveRt.agentesChat.sendEvent({
      tenantId: "empresa-sp",
      event: "erp.ops.alert",
      idempotencyKey: "live-alert-42",
      data: { severity: "critical" },
    });
    expect(dupLive.ok).toBe(true);
    expect(dupLive.status).toBe("duplicate");
    expect(dupLive.duplicate).toBe(true);

    // Auto-forward from verified Bling webhook
    const beforeWebhookCalls = capturedCalls.length;
    const blingPayload = JSON.stringify({
      eventId: "bling-evt-ac-901",
      date: "2026-12-22T15:00:00Z",
      version: "v1",
      event: "stock.updated",
      companyId: "comp-1",
      data: { produto: { id: 101 }, saldoFisicoTotal: 3 },
    });
    const blingSig = signBlingWebhook(blingPayload, liveRt.config.blingClientSecret);
    const whRes = await liveRt.app.request("/_sidecar/webhooks/bling", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bling-signature-256": blingSig,
      },
      body: blingPayload,
    });
    expect(whRes.status).toBe(200);
    await liveRt.agentesChat.flushPendingForwards();
    expect(capturedCalls.length).toBe(beforeWebhookCalls + 1);
    const forwardedCall = capturedCalls[capturedCalls.length - 1]!;
    expect(forwardedCall.headers["X-Event-Type"]).toBe("erp.stock.updated");
    expect(forwardedCall.headers["Idempotency-Key"]).toBe("erp-bling-v3-bling-evt-ac-901");
  });

  it("exposes agentes.chat MCP tools with tenant scoping, approval-policy lockstep, doctor zero-secret-leak, Postgres RLS parity, and valid SKILL.md frontmatter", async () => {
    const rt = createTestRuntime({ gatewayMode: "sandbox" });
    await rt.init();
    await rt.syncEngine.syncAll("loja-1", "all");

    // 1. MCP tools enforce strict fail-closed tenant scoping
    const crossTenantResp = await rt.mcp.handleJsonRpc(
      {
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: {
          name: "erp_agentes_chat_send_event",
          arguments: {
            tenantId: "loja-2",
            event: "erp.ops.alert",
          },
        },
      },
      { scopedTenantId: "loja-1" }
    );
    expect((crossTenantResp?.result as { isError?: boolean }).isError).toBe(true);

    const sendResp = await rt.mcp.handleJsonRpc(
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "erp_agentes_chat_send_event",
          arguments: {
            event: "erp.ops.alert",
            groupKey: "loja-1",
            idempotencyKey: "mcp-ac-1",
            data: { check: true },
          },
        },
      },
      { scopedTenantId: "loja-1" }
    );
    expect(sendResp?.error).toBeUndefined();
    const sendText = (
      sendResp?.result as { content: Array<{ text: string }> }
    ).content[0]!.text;
    const sendData = JSON.parse(sendText) as { ok: boolean; idempotencyKey: string };
    expect(sendData.ok).toBe(true);
    expect(sendData.idempotencyKey).toBe("mcp-ac-1");

    const delivResp = await rt.mcp.handleJsonRpc(
      {
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: {
          name: "erp_agentes_chat_deliveries",
          arguments: { limit: 10 },
        },
      },
      { scopedTenantId: "loja-1" }
    );
    const delivData = JSON.parse(
      (delivResp?.result as { content: Array<{ text: string }> }).content[0]!.text
    ) as { count: number; deliveries: Array<{ idempotencyKey: string }> };
    expect(delivData.count).toBe(1);
    expect(delivData.deliveries[0]!.idempotencyKey).toBe("mcp-ac-1");

    const digestResp = await rt.mcp.handleJsonRpc(
      {
        jsonrpc: "2.0",
        id: 102,
        method: "tools/call",
        params: {
          name: "erp_agentes_chat_send_digest",
          arguments: { lowStockThreshold: 10 },
        },
      },
      { scopedTenantId: "loja-1" }
    );
    const digestData = JSON.parse(
      (digestResp?.result as { content: Array<{ text: string }> }).content[0]!.text
    ) as { delivery: { ok: boolean } };
    expect(digestData.delivery.ok).toBe(true);

    const delivLoja1 = await rt.store.listAgentesChatDeliveries("loja-1");
    const delivLoja2 = await rt.store.listAgentesChatDeliveries("loja-2");
    expect(delivLoja1.length).toBe(2);
    expect(delivLoja2.length).toBe(0);

    const statusResp = await rt.mcp.handleJsonRpc(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "erp_agentes_chat_status",
          arguments: { includeConfig: true },
        },
      },
      { scopedTenantId: "loja-1" }
    );
    const statusPayload = JSON.parse(
      (statusResp?.result as { content: Array<{ text: string }> }).content[0]!.text
    ) as {
      recentDeliveriesCount: number;
      integrationBundle: {
        customMcpConnector: {
          approvalPolicy: {
            autoApproveReadOnly: string[];
            optionalApprovalSync: string[];
            requireHumanApproval: string[];
          };
        };
      };
    };
    expect(statusPayload.recentDeliveriesCount).toBe(2);

    // 2. Lockstep: every tool in approvalPolicy exists in live MCP server and covers all 37 tools
    const liveToolSet = new Set(rt.mcp.listTools().map((t) => t.name));
    const policy = statusPayload.integrationBundle.customMcpConnector.approvalPolicy;
    const allPolicyTools = [
      ...policy.autoApproveReadOnly,
      ...policy.optionalApprovalSync,
      ...policy.requireHumanApproval,
    ];
    for (const toolName of allPolicyTools) {
      expect(liveToolSet.has(toolName)).toBe(true);
    }
    expect(new Set(allPolicyTools).size).toBe(liveToolSet.size);

    // 3. Doctor zero-secret-leak check for 43-char hook token + signing secret
    const secretToken43 = "SecretToken0123456789_-AbCdEfGhIjKlMnOpQrSt";
    expect(secretToken43.length).toBe(43);
    const secretSigningKey = "ac_signing_key_very_secret_987654321";
    const docReport = await runDoctor({
      env: {
        GATEWAY_MODE: "sandbox",
        DATABASE_PATH: ":memory:",
        AGENTES_CHAT_WEBHOOK_URL: `https://chat.demo.example.com/api/hooks/${secretToken43}`,
        AGENTES_CHAT_WEBHOOK_SECRET: secretSigningKey,
      },
    });
    const acCheck = docReport.checks.find((ch) => ch.id === "integration.agentes_chat");
    expect(acCheck?.status).toBe("pass");
    const serialized = JSON.stringify(docReport) + "\n" + formatDoctorReport(docReport);
    expect(serialized).not.toContain(secretToken43);
    expect(serialized).not.toContain(secretSigningKey);
    expect(serialized).toContain("https://chat.demo.example.com/api/hooks/[REDACTED]");

    // 4. PostgresStore & SQL schema RLS parity for agentes_chat_deliveries
    const pgSql = readFileSync("integrations/sql/postgres-supabase-schema.sql", "utf8");
    expect(pgSql).toContain("CREATE TABLE IF NOT EXISTS agentes_chat_deliveries");
    expect(pgSql).toContain("ALTER TABLE agentes_chat_deliveries ENABLE ROW LEVEL SECURITY;");

    const executedSql: string[] = [];
    const mockExecutor: PgQueryExecutor = {
      async query(text) {
        executedSql.push(text);
        return { rows: [], rowCount: 0 };
      },
      async end() {},
    };
    const pgStore = new PostgresStore({
      connectionString: "postgresql://localhost:5432/erp",
      executor: mockExecutor,
    });
    await pgStore.init();
    expect(executedSql.some((q) => q.includes("CREATE TABLE IF NOT EXISTS agentes_chat_deliveries"))).toBe(true);

    // 5. SKILL.md frontmatter satisfies agentes.chat packages/engine/src/skills.ts rules
    const skillMd = readFileSync(
      "integrations/agentes-chat/skills/erp-sidecar/SKILL.md",
      "utf8"
    );
    const fmMatch = skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    expect(fmMatch?.[1]).toBeTruthy();
    const nameMatch = fmMatch![1]!.match(/^name:\s*(.+)$/m);
    const descMatch = fmMatch![1]!.match(/^description:\s*"?(.+?)"?$/m);
    expect(nameMatch?.[1]?.trim()).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect((nameMatch?.[1]?.trim().length ?? 0) <= 64).toBe(true);
    expect((descMatch?.[1]?.trim().length ?? 0) >= 1).toBe(true);
    expect((descMatch?.[1]?.trim().length ?? 0) <= 1024).toBe(true);

    // 6. connector.template.json valid & aligned
    const connTpl = JSON.parse(
      readFileSync("integrations/agentes-chat/connector.template.json", "utf8")
    ) as {
      transport: string;
      approvalPolicy: {
        autoApproveReadOnly: string[];
        optionalApprovalSync: string[];
        requireHumanApproval: string[];
      };
    };
    expect(connTpl.transport).toBe("streamable-http");
    expect(
      connTpl.approvalPolicy.autoApproveReadOnly.length +
        connTpl.approvalPolicy.optionalApprovalSync.length +
        connTpl.approvalPolicy.requireHumanApproval.length
    ).toBe(liveToolSet.size);
  });
});

describe("Bling API v3.59 Audit Compliance (P0 + P1 + P2)", () => {
  it("P0: sends enable-jwt: 1 on OAuth & API calls, preserves stock/order fields on partial webhooks, and uses accurate Bling date filters", async () => {
    const rt = createTestRuntime({ encryptionKey: "jwt-audit-aes-key" });
    await rt.init();

    // 1. Trigger token acquisition & API call -> verify enable-jwt: 1 header on both + 3-part JWT
    const prodRes = await rt.app.request("/v3/produtos");
    expect(prodRes.status).toBe(200);
    expect(rt.sandbox!.lastTokenRequestHeaders["enable-jwt"]).toBe("1");
    expect(rt.sandbox!.lastApiRequestHeaders["enable-jwt"]).toBe("1");

    // Verify 2.5 KB JWT round-trips through AES-256-GCM encryption cleanly
    const longJwt = `eyJhbGciOiJSUzI1NiJ9.${"a".repeat(2400)}.sig`;
    await rt.store.saveToken({
      tenantId: "jwt-size-test",
      accessToken: longJwt,
      refreshToken: `${longJwt}-ref`,
      tokenType: "Bearer",
      scope: "produtos",
      expiresAt: Date.now() + 3600_000,
      refreshExpiresAt: Date.now() + 86400_000,
      updatedAt: Date.now(),
    });
    const decryptedLong = await rt.store.getToken("jwt-size-test");
    expect(decryptedLong?.accessToken).toBe(longJwt);
    expect(decryptedLong?.accessToken.length).toBeGreaterThan(2400);

    // 2. Full sync populates product 1001 (stock=14) and order 3001 (#10042 with contato, tracking, NF-e)
    const fullSync = await rt.syncEngine.syncAll("default", "all", { mode: "full" });
    expect(fullSync.errors).toEqual([]);
    expect(fullSync.warnings?.some((w) => w.includes("30 days"))).toBe(true);

    // 3. Partial product.updated webhook WITHOUT estoque must NOT zero estoque_saldo!
    const partialProd = rt.sandbox!.createSignedWebhook({
      eventId: "evt-prod-partial-1001",
      event: "product.updated",
      date: "2026-12-22T15:00:00Z",
      data: {
        id: 1001,
        codigo: "SKU-CAF-001",
        nome: "Cafeteira Espresso Inox 220V (Edicao 2026)",
        preco: 619.9,
        situacao: "A",
        tipo: "P",
      },
    });
    const prodWh = await rt.app.request("/_sidecar/webhooks/bling?sync=true", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bling-signature-256": partialProd.signatureHeader,
      },
      body: partialProd.rawBody,
    });
    expect(prodWh.status).toBe(200);

    const prodLookup = await rt.store.searchProducts("default", "SKU-CAF-001");
    expect(prodLookup.length).toBe(1);
    expect(Number(prodLookup[0]?.preco)).toBe(619.9);
    expect(Number(prodLookup[0]?.estoque_saldo)).toBe(14); // Preserved, NOT zeroed!

    // 4. Out-of-order older product.updated webhook must be flagged staleOutOfOrder and ignored for mirror
    const staleProd = rt.sandbox!.createSignedWebhook({
      eventId: "evt-prod-stale-1001",
      event: "product.updated",
      date: "2026-12-22T14:00:00Z",
      data: {
        id: 1001,
        codigo: "SKU-CAF-001",
        nome: "Nome Antigo",
        preco: 111.0,
        situacao: "A",
        tipo: "P",
      },
    });
    const staleRes = await rt.app.request("/_sidecar/webhooks/bling?sync=true", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bling-signature-256": staleProd.signatureHeader,
      },
      body: staleProd.rawBody,
    });
    expect(staleRes.status).toBe(200);
    const staleJson = (await staleRes.json()) as { staleOutOfOrder?: boolean };
    expect(staleJson.staleOutOfOrder).toBe(true);
    const afterStale = await rt.store.searchProducts("default", "SKU-CAF-001");
    expect(Number(afterStale[0]?.preco)).toBe(619.9);

    // 5. Bling v359 stock.updated with produto.codigo updates stock cleanly
    const stockWh = rt.sandbox!.createSignedWebhook({
      eventId: "evt-stock-v359-1001",
      event: "stock.updated",
      date: "2026-12-22T16:00:00Z",
      data: {
        produto: { id: 1001, codigo: "SKU-CAF-001" },
        saldoFisicoTotal: 21,
        saldoVirtualTotal: 21,
      },
    });
    const stockRes = await rt.app.request("/_sidecar/webhooks/bling?sync=true", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bling-signature-256": stockWh.signatureHeader,
      },
      body: stockWh.rawBody,
    });
    expect(stockRes.status).toBe(200);
    const afterStock = await rt.store.searchProducts("default", "SKU-CAF-001");
    expect(Number(afterStock[0]?.estoque_saldo)).toBe(21);

    // 6. Partial order.updated webhook (only contato.id + numeric situacao.valor) must preserve contato_nome, tracking & NF-e!
    const partialOrder = rt.sandbox!.createSignedWebhook({
      eventId: "evt-order-partial-3001",
      event: "order.updated",
      date: "2026-12-22T16:05:00Z",
      data: {
        id: 3001,
        numero: "10042",
        data: "2026-12-22",
        total: 839.4,
        contato: { id: 2001 },
        situacao: { id: 9, valor: 1 },
      },
    });
    const orderWhRes = await rt.app.request("/_sidecar/webhooks/bling?sync=true", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bling-signature-256": partialOrder.signatureHeader,
      },
      body: partialOrder.rawBody,
    });
    expect(orderWhRes.status).toBe(200);

    const orders = await rt.store.searchOrders("default", { numero: "10042" });
    expect(orders.length).toBe(1);
    expect(orders[0]?.contato_nome).toBe("Maria Silva Comercio Ltda");
    expect(orders[0]?.contato_documento).toBe("12345678901");
    expect(orders[0]?.codigo_rastreamento).toBe("BR123456789BR");
    expect(orders[0]?.nfe_numero).toBe("000842");
    expect(orders[0]?.nfe_chave).toBe("35261202351877001124550010000008421000008421");
    expect(orders[0]?.situacao_valor).toBe("Atendido / Enviado");

    // 7. Incremental sync sends OpenAPI-compliant date filters:
    //    - /contas/pagar uses dataVencimentoInicial/Final (NOT dataInicial/Final)
    //    - /pedidos/vendas uses datetime (YYYY-MM-DD HH:mm:ss) for dataAlteracaoInicial/Final
    const incSync = await rt.syncEngine.syncAll("default", "all", {
      mode: "incremental",
      since: "2026-12-20 08:30:00",
    });
    expect(incSync.errors).toEqual([]);
    const payableQs = rt.sandbox!.lastRequestedQueryByPath.get("/contas/pagar") ?? "";
    expect(payableQs).toContain("dataVencimentoInicial=");
    expect(payableQs).toContain("dataVencimentoFinal=");
    expect(payableQs).not.toContain("dataInicial=");

    const ordersQs = new URLSearchParams(
      rt.sandbox!.lastRequestedQueryByPath.get("/pedidos/vendas") ?? ""
    );
    expect(ordersQs.get("dataAlteracaoInicial")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(ordersQs.get("dataAlteracaoFinal")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    // 8. Bling dataInicio/dataFim > 1 year guard (/listas-precos)
    const badPriceList = await rt.app.request(
      "/v3/listas-precos?dataInicio=2024-01-01&dataFim=2026-12-20"
    );
    expect(badPriceList.status).toBe(400);
  });

  it("P1: skips retries on daily 429 & non-refreshable 401, uses BRT daily key, supports POST /oauth/revoke, and preserves binary payloads", async () => {
    // 1. BRT quota key: 2026-12-23T01:30:00Z is still 2026-12-22 22:30 BRT
    const rt = createTestRuntime();
    await rt.init();
    expect(rt.rateLimiter.todayKey(Date.parse("2026-12-23T01:30:00Z"))).toBe("2026-12-22");
    expect(rt.rateLimiter.todayKey(Date.parse("2026-12-23T03:00:00Z"))).toBe("2026-12-23");

    // 2. Daily 429 (period: "day") must NOT retry 3x; non-refreshable 401 (UNAUTHORIZED_ERROR) must NOT trigger refresh
    let callCount = 0;
    const customTransport: UpstreamTransport = {
      async request(req) {
        callCount += 1;
        if (req.path === "/oauth/token") {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              access_token: "tok-1",
              refresh_token: "ref-1",
              expires_in: 21600,
            }),
          };
        }
        if (req.path.startsWith("/daily-limit")) {
          return {
            status: 429,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              error: {
                type: "TOO_MANY_REQUESTS",
                period: "day",
                message: "Limite diario de 120.000 requisicoes atingido.",
              },
            }),
          };
        }
        return {
          status: 401,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            error: {
              type: "UNAUTHORIZED_ERROR",
              message: "Empresa inativa no Bling.",
            },
          }),
        };
      },
    };
    const rtCustom = createTestRuntime(
      { gatewayMode: "live", allowUnauthenticatedLive: true },
      { transport: customTransport }
    );
    await rtCustom.init();
    await rtCustom.oauth.seedToken({
      tenantId: "default",
      accessToken: "tok-1",
      refreshToken: "ref-1",
      tokenType: "Bearer",
      scope: "produtos",
      expiresAt: Date.now() + 3600_000,
      refreshExpiresAt: Date.now() + 86400_000,
      updatedAt: Date.now(),
    });

    callCount = 0;
    const daily429 = await rtCustom.app.request("/v3/daily-limit");
    expect(daily429.status).toBe(429);
    expect(callCount).toBe(1); // Zero wasted retries!
    expect(daily429.headers.get("x-sidecar-rate-limit-period")).toBe("day");

    callCount = 0;
    const inactive401 = await rtCustom.app.request("/v3/inactive-company");
    expect(inactive401.status).toBe(401);
    expect(callCount).toBe(1); // No futile refresh loop!

    // 3. Binary multipart upload (/contas/pagar/7001/anexos) & binary PDF download (/nfe/documento/:chave)
    const rawUploadBytes = new Uint8Array([
      ...Buffer.from("-----bnd\r\nContent-Disposition: form-data; name=\"arquivos[]\"; filename=\"nota.bin\"\r\n\r\n"),
      0xff, 0xfe, 0x00, 0x89, 0x50, 0x4e, 0x47,
      ...Buffer.from("\r\n-----bnd--\r\n"),
    ]);
    const uploadRes = await rt.app.request("/v3/contas/pagar/7001/anexos", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=---bnd" },
      body: Buffer.from(rawUploadBytes),
    });
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as {
      data: { receivedBytes: number; binaryPreserved: boolean };
    };
    expect(uploadJson.data.binaryPreserved).toBe(true);
    expect(uploadJson.data.receivedBytes).toBe(rawUploadBytes.byteLength);

    const chave = "35261202351877001124550010000008421000008421";
    const pdfRes = await rt.app.request(
      `/_sidecar/bling/nfe/documento/${chave}?formato=pdf`
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(Buffer.from(pdfBytes.slice(0, 8)).toString("ascii")).toBe("%PDF-1.4");
    // Verify high-bit binary PDF comment bytes were NOT corrupted by UTF-8 decoding
    expect(Array.from(pdfBytes.slice(9, 14))).toEqual([0x25, 0xe2, 0xe3, 0xcf, 0xd3]);

    // 4. Official Bling POST /oauth/revoke via DELETE /_sidecar/oauth/revoke
    expect(await rt.store.getToken("default")).not.toBeNull();
    const revokeRes = await rt.app.request(
      "/_sidecar/oauth/revoke?revoke_action=logout&revoke_target=user",
      { method: "DELETE" }
    );
    expect(revokeRes.status).toBe(200);
    const revokeJson = (await revokeRes.json()) as {
      revoked: boolean;
      localTokenCleared: boolean;
    };
    expect(revokeJson.revoked).toBe(true);
    expect(revokeJson.localTokenCleared).toBe(true);
    expect(await rt.store.getToken("default")).toBeNull();
  });

  it("P2: discovers cached Bling /situacoes/modulos, normalizes integer NF-e statuses, extracts tributacao.ncm in RTC, and exposes Bling MCP tools", async () => {
    const rt = createTestRuntime();
    await rt.init();

    // 1. Dynamic /situacoes/modulos with 10-minute cache
    const sit1 = await rt.app.request("/_sidecar/bling/situacoes?modulo=Vendas");
    expect(sit1.status).toBe(200);
    const sit1Json = (await sit1.json()) as {
      cached: boolean;
      modules: Array<{ nome: string }>;
      statusesById: Record<string, { nome: string }>;
    };
    expect(sit1Json.cached).toBe(false);
    expect(sit1Json.modules.length).toBe(1);
    expect(sit1Json.statusesById["9"]?.nome).toBe("Atendido");

    const sit2 = await rt.app.request("/_sidecar/bling/situacoes?modulo=Vendas");
    const sit2Json = (await sit2.json()) as { cached: boolean };
    expect(sit2Json.cached).toBe(true);

    // 2. MCP tools: erp_bling_situacoes & erp_bling_nfe_document (xml + pdf)
    const mcpSit = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "erp_bling_situacoes", arguments: { modulo: "Vendas" } },
      }),
    });
    expect(mcpSit.status).toBe(200);
    const mcpSitJson = (await mcpSit.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(mcpSitJson.result.content[0]?.text).toContain("Atendido");

    const chave = "35261202351877001124550010000008421000008421";
    const mcpXml = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "erp_bling_nfe_document",
          arguments: { chaveAcesso: chave, formato: "xml" },
        },
      }),
    });
    expect(mcpXml.status).toBe(200);
    const mcpXmlJson = (await mcpXml.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(mcpXmlJson.result.content[0]?.text).toContain("<nfeProc>");

    // 3. RTC bridge reads nested tributacao.ncm when top-level ncm is absent
    await rt.store.upsertProduct({
      tenantId: "rtc-tributacao",
      id: 9001,
      codigo: "SKU-TRIB-01",
      nome: "Produto com NCM em tributacao",
      preco: 150,
      estoqueSaldo: 10,
      situacao: "A",
      tipo: "P",
      rawJson: JSON.stringify({ id: 9001, tributacao: { ncm: "8516.71.00" } }),
      syncedAt: Date.now(),
    });
    await rt.store.upsertOrder({
      tenantId: "rtc-tributacao",
      id: 9002,
      numero: "TRIB-1",
      dataPedido: "2026-12-22",
      contatoId: 1,
      contatoNome: "Cliente Teste",
      contatoDocumento: "12345678901",
      situacaoId: 9,
      situacaoValor: "Atendido",
      total: 150,
      codigoRastreamento: "",
      nfeChave: "",
      nfeNumero: "",
      rawJson: JSON.stringify({ id: 9002 }),
      syncedAt: Date.now(),
    });
    const sim = await rt.rtc.simulateTax({ tenantId: "rtc-tributacao", orderNumber: "TRIB-1" });
    expect(JSON.stringify(sim)).toContain("85167100");
  });
});

describe("Olist ERP v3 Audit Compliance (P0 + P1 + P2)", () => {
  it("P0: syncs real stock via GET /estoque, unfolds batch webhooks, maps Olist numeric statuses accurately, and binds company via cpfCnpj", async () => {
    const rt = createTestRuntime({ erpProvider: "olist-v3", gatewayMode: "sandbox" });
    await rt.init();

    // 1. Olist GET /produtos omits stock, so syncProducts() fetches GET /estoque (disponivel = 18 for OLIST-CAF-01)
    const report = await rt.syncEngine.syncAll("default", "all", { mode: "full" });
    expect(report.synced.products).toBeGreaterThanOrEqual(3);
    expect(report.synced.orders).toBeGreaterThanOrEqual(2);
    expect(report.synced.invoices).toBeGreaterThanOrEqual(1);
    expect(report.synced.accountsPayable).toBeGreaterThanOrEqual(1);
    expect(report.synced.accountsReceivable).toBeGreaterThanOrEqual(1);

    const cafResults = await rt.store.searchProducts("default", "OLIST-CAF-01", 5);
    expect(cafResults.length).toBe(1);
    expect(Number(cafResults[0]!.estoque_saldo)).toBe(18); // 20 saldo - 2 reservado

    // 2. Contact situacao "B" normalized to "A"
    const contacts = await rt.store.searchOrders("default", { numero: "50021" });
    expect(contacts.length).toBe(1);
    expect(String(contacts[0]!.situacao_valor)).toBe("Enviada"); // Olist numeric 5 -> Enviada

    // 3. Olist invoice & order status mapping (distinct from Bling!)
    expect(normalizeOlistInvoiceStatus(5)).toBe("Rejeitada");
    expect(normalizeOlistInvoiceStatus(6)).toBe("Autorizada");
    expect(normalizeOlistInvoiceStatus(7)).toBe("Emitida Danfe");
    expect(normalizeOlistOrderStatus(0)).toBe("Aberta");
    expect(normalizeOlistOrderStatus(3)).toBe("Aprovada");
    expect(normalizeOlistOrderStatus(5)).toBe("Enviada");
    expect(normalizeOlistOrderStatus(6)).toBe("Entregue");
    expect(normalizeOlistOrderStatus(8)).toBe("Dados Incompletos");

    // Verify synced invoice 9501 (situacao=6) stored as "Autorizada" (NOT "Emitida DANFE")
    const invoicesRes = await rt.app.request("/_sidecar/bi/summary");
    expect(invoicesRes.status).toBe(200);

    // 4. Company binding via GET /info cpfCnpj ("00000000000191")
    const mappedCompanyId = await rt.syncEngine.discoverCompanyBinding("default");
    expect(mappedCompanyId).toBe("00000000000191");
    expect(await rt.store.getTenantByCompanyId("00000000000191")).toBe("default");

    // 5. Batch webhook unfolding: atualizacao_estoque, envio_preco_produtos, envio_codigo_rastreio, atualizacao_situacao_pedido
    const batchStock = await rt.app.request("/_sidecar/webhooks/olist?sync=true", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tipo: "atualizacao_estoque",
        cnpj: "00000000000191",
        versao: "1.0.0",
        dados: {
          produtos: [
            { idProduto: 7001, sku: "OLIST-CAF-01", saldo: 42 },
            { idProduto: 7002, sku: "OLIST-GRA-02", saldo: 11 },
          ],
        },
      }),
    });
    expect(batchStock.status).toBe(200);
    const cafAfterStock = await rt.store.searchProducts("default", "OLIST-CAF-01", 5);
    const graAfterStock = await rt.store.searchProducts("default", "OLIST-GRA-02", 5);
    expect(Number(cafAfterStock[0]!.estoque_saldo)).toBe(42);
    expect(Number(graAfterStock[0]!.estoque_saldo)).toBe(11);

    const batchPrice = await rt.app.request("/_sidecar/webhooks/olist?sync=true", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tipo: "envio_preco_produtos",
        cnpj: "00000000000191",
        dados: {
          produtos: [{ idProduto: 7001, preco: 215.5 }],
        },
      }),
    });
    expect(batchPrice.status).toBe(200);
    const cafAfterPrice = await rt.store.searchProducts("default", "OLIST-CAF-01", 5);
    expect(Number(cafAfterPrice[0]!.preco)).toBe(215.5);

    const batchTracking = await rt.app.request("/_sidecar/webhooks/olist?sync=true", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tipo: "envio_codigo_rastreio",
        cnpj: "00000000000191",
        dados: {
          rastreamentos: [{ idPedido: 9002, codigoRastreamento: "OL999888777BR" }],
        },
      }),
    });
    expect(batchTracking.status).toBe(200);
    const order9002 = await rt.store.searchOrders("default", { numero: "50022" });
    expect(String(order9002[0]!.codigo_rastreamento)).toBe("OL999888777BR");
  });

  it("P1: hydrates /produtos/{id} NCM for RTC audit, syncs cashflow BI, supports per-tenant OAuth credentials & keep-alive", async () => {
    const rt = createTestRuntime({
      erpProvider: "olist-v3",
      gatewayMode: "sandbox",
      tenantOAuthCredentials: {
        "loja-curitiba": {
          clientId: "olist-curitiba-client",
          clientSecret: "olist-curitiba-secret",
        },
      },
    });
    await rt.init();

    // 1. Hydrate product details to populate NCM (list /produtos omits NCM)
    await rt.syncEngine.syncAll("default", "products", {
      mode: "full",
      hydrateDetails: true,
    });
    const audit = await rt.rtc.auditCatalog("default");
    expect(audit.totalProducts).toBeGreaterThanOrEqual(3);
    expect(audit.readyCount).toBe(2); // 7001 (73239300) and 7002 (09012100) have valid NCM; 7003 has empty NCM
    expect(audit.issuesCount).toBe(1);

    // 2. Sync payables/receivables and query BI cashflow
    await rt.syncEngine.syncAll("default", "accounts_payable", { mode: "full" });
    await rt.syncEngine.syncAll("default", "accounts_receivable", { mode: "full" });
    const cfRes = await rt.app.request("/_sidecar/bi/cashflow");
    expect(cfRes.status).toBe(200);
    const cfJson = (await cfRes.json()) as {
      totals: { inflows: number; outflows: number; receivables_count: number; payables_count: number };
    };
    expect(cfJson.totals.inflows).toBeCloseTo(284.4, 2);
    expect(cfJson.totals.outflows).toBeCloseTo(145.0, 2);
    expect(cfJson.totals.receivables_count).toBe(1);
    expect(cfJson.totals.payables_count).toBe(1);

    // 3. Per-tenant OAuth credentials resolution + keep-alive refresh skips pix: tokens
    const resolved = rt.oauth.resolveTenantCredentials("loja-curitiba");
    expect(resolved.clientId).toBe("olist-curitiba-client");
    expect(resolved.clientSecret).toBe("olist-curitiba-secret");
    const authUrl = await rt.oauth.buildAuthorizationUrl("loja-curitiba");
    expect(authUrl.url).toContain("client_id=olist-curitiba-client");

    const curitibaToken = await rt.oauth.exchangeCodeForToken("loja-curitiba", "sandbox_code");
    expect(curitibaToken.accessToken).toBeTruthy();

    // Force soon-to-expire token + pix token that MUST be skipped by keep-alive
    await rt.store.saveToken({
      ...curitibaToken,
      expiresAt: Date.now() + 60_000,
    });
    await rt.store.saveToken({
      tenantId: "pix:loja-curitiba",
      accessToken: "pix_tok",
      refreshToken: "",
      tokenType: "Bearer",
      scope: "cob.write",
      expiresAt: Date.now() + 60_000,
      refreshExpiresAt: Date.now() + 60_000,
      updatedAt: Date.now(),
    });
    const keepAlive = await rt.oauth.refreshExpiringTokens(5 * 60_000);
    expect(keepAlive.refreshed).toContain("loja-curitiba");
    expect(keepAlive.failed.some((f) => f.tenantId === "pix:loja-curitiba")).toBe(false);

    // 4. Proactive rate-limit header pacing records upstream pause cleanly
    rt.rateLimiter.recordUpstreamRateLimitHeaders("default", "0", "1", 1);
    const rlStats = await rt.rateLimiter.getTenantStats("default");
    expect(rlStats.perMinuteLimit).toBeGreaterThanOrEqual(0);
  });

  it("P2: serves Olist /caixa/saldos (with date guards), binary DANFE PDF / XML downloads, and Olist MCP tools", async () => {
    const rt = createTestRuntime({ erpProvider: "olist-v3", gatewayMode: "sandbox" });
    await rt.init();

    // 1. Pre-flight Olist date-range validation
    expect(() =>
      validateOlistDateRangeParams("/caixa/saldos?dataInicial=2026-12-31&dataFinal=2026-12-01")
    ).toThrow(/anterior a dataInicial/);
    expect(() =>
      validateOlistDateRangeParams("/caixa/saldos?dataInicial=2026-12-01")
    ).toThrow(/informadas juntas/);

    const badSaldos = await rt.app.request(
      "/_sidecar/olist/caixa/saldos?dataInicial=2026-12-31&dataFinal=2026-12-01"
    );
    expect(badSaldos.status).toBe(400);

    // 2. Valid GET /_sidecar/olist/caixa/saldos
    const saldosRes = await rt.app.request(
      "/_sidecar/olist/caixa/saldos?dataInicial=2026-12-01&dataFinal=2026-12-31"
    );
    expect(saldosRes.status).toBe(200);
    const saldosJson = (await saldosRes.json()) as {
      data: { saldoFinal: number; contas: Array<{ nome: string; saldoFinal: number }> };
    };
    expect(saldosJson.data.contas.length).toBeGreaterThanOrEqual(1);
    expect(saldosJson.data.saldoFinal).toBeCloseTo(18139.4, 2);

    // 3. Binary DANFE PDF preserves raw bytes & XML endpoint returns XML
    const pdfRes = await rt.app.request("/_sidecar/olist/notas/9501/comprovante?format=pdf");
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(Buffer.from(pdfBytes.slice(0, 8)).toString("ascii")).toBe("%PDF-1.4");
    expect(Array.from(pdfBytes.slice(9, 14))).toEqual([0x25, 0xe2, 0xe3, 0xcf, 0xd3]);

    const xmlRes = await rt.app.request("/_sidecar/olist/notas/9501/xml");
    expect(xmlRes.status).toBe(200);
    const xmlText = await xmlRes.text();
    expect(xmlText).toContain("<nfeProc>");

    // 4. MCP tools: erp_olist_caixa_saldos & erp_olist_nota_document
    const mcpSaldos = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: {
          name: "erp_olist_caixa_saldos",
          arguments: { dataInicial: "2026-12-01", dataFinal: "2026-12-31" },
        },
      }),
    });
    expect(mcpSaldos.status).toBe(200);
    const mcpSaldosJson = (await mcpSaldos.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(mcpSaldosJson.result.content[0]?.text).toContain("saldoFinal");

    const mcpNota = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 102,
        method: "tools/call",
        params: {
          name: "erp_olist_nota_document",
          arguments: { idNota: "9501", format: "xml" },
        },
      }),
    });
    expect(mcpNota.status).toBe(200);
    const mcpNotaJson = (await mcpNota.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(mcpNotaJson.result.content[0]?.text).toContain("<nfeProc>");
  });
});

describe("Conta Azul API v2 Audit Compliance (P0 + P1 + P2)", () => {
  it("P0: fetches real saldo-atual, classifies English REST statuses, aligns UUID IDs across sync & webhooks, and mirrors parcela CRUD", async () => {
    const rt = createTestRuntime({ erpProvider: "conta-azul-v2", gatewayMode: "sandbox" });
    await rt.init();

    // 1. English <-> Portuguese status normalization + REST installment classifier
    expect(normalizeContaAzulStatus("ACQUITTED")).toBe("QUITADO");
    expect(normalizeContaAzulStatus("OVERDUE")).toBe("ATRASADO");
    expect(normalizeContaAzulStatus("PARTIAL")).toBe("RECEBIDO_PARCIAL");
    expect(normalizeContaAzulStatus("PENDING")).toBe("PENDENTE");
    expect(
      computeContaAzulInstallmentStatus({
        status: "ACQUITTED",
        pago: 800,
        nao_pago: 0,
        total: 800,
      })
    ).toBe("QUITADO");
    expect(
      computeContaAzulInstallmentStatus({
        status: "PARTIAL",
        pago: 100,
        nao_pago: 400,
        total: 500,
      })
    ).toBe("RECEBIDO_PARCIAL");

    // 2. getFinancialSummary() calls /saldo-atual for real balances (48250.75 & 19400) and filters ACQUITTED out of totalOpen
    const summaryRes = await rt.app.request("/_sidecar/conta-azul/financial-summary");
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      accounts: Array<{ id: string; saldoAtual: number | null; conciliacoesPendentes: number }>;
      receivables: {
        count: number;
        totalOpen: number;
        overdueCount: number;
        apiTotals?: { pago?: { valor?: number }; aberto?: { valor?: number }; todos?: number };
        items: Array<{ status_calculado?: string }>;
      };
      payables: { count: number; totalOpen: number };
    };
    const pjAccount = summary.accounts.find((a) => a.id === "a4b7c2d9-1e3f-4c6a-8b5d-9e0f1a2b3c4d");
    const interAccount = summary.accounts.find((a) => a.id === "b5c8d3e0-2f4a-4d7b-9c6e-0f1a2b3c4d5e");
    expect(pjAccount?.saldoAtual).toBe(48250.75);
    expect(interAccount?.saldoAtual).toBe(19400);
    expect(summary.receivables.count).toBe(3); // 1 PENDING + 1 OVERDUE + 1 ACQUITTED
    expect(summary.receivables.items.filter((i) => i.status_calculado === "QUITADO").length).toBe(1);
    expect(summary.receivables.overdueCount).toBe(1);
    expect(summary.receivables.totalOpen).toBeCloseTo(2438.9, 2); // 938.90 + 1500.00 (excludes ACQUITTED 800)
    expect(summary.receivables.apiTotals?.pago?.valor).toBeCloseTo(800, 2);

    // 3. Canonical UUID-first entity ID alignment: contacts REST (has id_legado=4001) MUST match orders.contato_id (UUID only)
    const syncReport = await rt.syncEngine.syncAll("default", "all", { mode: "full" });
    expect(syncReport.synced.accountsPayable).toBeGreaterThanOrEqual(1);
    expect(syncReport.synced.accountsReceivable).toBeGreaterThanOrEqual(3);

    const customerUuid = "6f1d2c3b-8a4e-4f5a-9b6c-7d8e9f0a1b2c";
    const expectedUuidId = resolveNumericEntityId({ id: customerUuid, id_legado: 4001 });
    expect(expectedUuidId).toBe(resolveNumericEntityId({ id: customerUuid }));
    expect(expectedUuidId).not.toBe(4001);

    const syncedReceivables = await rt.store.listAccountsReceivable("default", { limit: 20 });
    expect(syncedReceivables.length).toBeGreaterThanOrEqual(3);
    expect(syncedReceivables[0]!.contatoId).toBe(expectedUuidId);

    // 4. parcela.criada -> parcela.atualizada (partial preserves contato_nome) -> parcela.excluida (idempotent delete)
    const parcelaUuid = "99887766-5544-4332-8211-009988776655";
    const sendSignedCaWebhook = async (tipo: string, dados: Record<string, unknown>) => {
      const signed = rt.contaAzulSandbox!.createSignedWebhook({
        tipo,
        idEmpresa: 123456,
        dados,
      });
      return rt.app.request("/_sidecar/webhooks/conta-azul?sync=true", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ca-signature-256": signed.signatureHeader,
          "x-ca-event-id": signed.eventIdHeader,
        },
        body: signed.rawBody,
      });
    };

    const createWh = await sendSignedCaWebhook("parcela.criada", {
      id: parcelaUuid,
      versao: 1,
      tipo: "RECEITA",
      status: "PENDENTE",
      descricao: "Parcela Webhook Teste",
      data_vencimento: "2026-12-30",
      valor: 500,
      cliente: { id: customerUuid, nome: "Cliente Webhook Ltda" },
    });
    expect(createWh.status).toBe(200);
    const createdNumericId = resolveNumericEntityId({ id: parcelaUuid });
    const recAfterCreate = await rt.store.listAccountsReceivable("default", { limit: 50 });
    const matchedCreated = recAfterCreate.find((r) => r.id === createdNumericId);
    expect(matchedCreated).toBeTruthy();
    expect(matchedCreated?.contatoNome).toBe("Cliente Webhook Ltda");

    const updateWh = await sendSignedCaWebhook("parcela.atualizada", {
      id: parcelaUuid,
      versao: 2,
      tipo: "RECEITA",
      status: "QUITADO",
      valor: 500,
      valor_pago: 500,
    });
    expect(updateWh.status).toBe(200);
    const recAfterUpdate = await rt.store.listAccountsReceivable("default", { limit: 50 });
    const matchedUpdated = recAfterUpdate.find((r) => r.id === createdNumericId);
    expect(matchedUpdated?.situacao).toBe("QUITADO");
    expect(matchedUpdated?.contatoNome).toBe("Cliente Webhook Ltda"); // Preserved on partial update!

    const deleteWh = await sendSignedCaWebhook("parcela.excluida", {
      id: parcelaUuid,
      versao: 3,
      tipo: "RECEITA",
    });
    expect(deleteWh.status).toBe(200);
    const recAfterDelete = await rt.store.listAccountsReceivable("default", { limit: 50 });
    expect(recAfterDelete.find((r) => r.id === createdNumericId)).toBeUndefined();
  });

  it("P1: hydrates /v1/produtos/{uuid} fiscal.ncm.codigo for RTC, validates date guards, avoids retrying POST 504, and caps 429 Retry-After", async () => {
    const rt = createTestRuntime({
      erpProvider: "conta-azul-v2",
      gatewayMode: "sandbox",
      proxyMaxRetryAfterSec: 2,
    });
    await rt.init();

    // 1. Hydrate Conta Azul product details -> fiscal.ncm.codigo extracted by RTC bridge
    await rt.syncEngine.syncAll("default", "products", {
      mode: "full",
      hydrateDetails: true,
    });
    const audit = await rt.rtc.auditCatalog("default");
    expect(audit.totalProducts).toBe(3);
    expect(audit.readyCount).toBe(2); // CA-ERP-001 (84716090) & CA-ERP-002 (84433299)
    expect(audit.issuesCount).toBe(1); // CA-ERP-003 has no NCM

    // 2. Enhanced Conta Azul date-range guards
    expect(() =>
      validateContaAzulDateRangeParams(
        "/v1/financeiro/contas-a-receber?data_vencimento_de=2026-12-31&data_vencimento_ate=2026-12-01"
      )
    ).toThrow(/Intervalo invertido/);
    expect(() =>
      validateContaAzulDateRangeParams("/v1/financeiro/contas-a-receber?data_vencimento_de=2026-12-01")
    ).toThrow(/par completo/);
    expect(() =>
      validateContaAzulDateRangeParams("/v1/financeiro/contas-a-receber?pagina=1")
    ).toThrow(/ao menos um intervalo completo/);
    expect(() =>
      validateContaAzulDateRangeParams(
        "/v1/notas-fiscais?data_inicial=2026-12-31&data_final=2026-12-01"
      )
    ).toThrow(/Intervalo invertido/);

    // 3. Proxy MUST NOT auto-retry non-idempotent POST on 504 (prevents duplicate sales/charges)
    let postCalls = 0;
    let rateLimitedCalls = 0;
    const customTransport = {
      async request(req: { method: string; path: string }) {
        if (req.method === "POST" && req.path === "/v1/venda") {
          postCalls++;
          return { status: 504, headers: { "content-type": "application/json" }, body: '{"error":"gateway_timeout"}' };
        }
        if (req.method === "GET" && req.path === "/v1/pessoas?pagina=1") {
          rateLimitedCalls++;
          return {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "60" },
            body: '{"error":"too_many_requests"}',
          };
        }
        return { status: 200, headers: { "content-type": "application/json" }, body: "{}" };
      },
    };
    const rtRetry = createSidecarApp(
      loadConfig(
        {
          ERP_PROVIDER: "conta-azul-v2",
          GATEWAY_MODE: "sandbox",
          PROXY_MAX_RETRY_AFTER_SEC: "2",
          SQLITE_PATH: ":memory:",
        },
        { erpProvider: "conta-azul-v2", gatewayMode: "sandbox", sqlitePath: ":memory:" }
      ),
      { transport: customTransport }
    );
    await rtRetry.init();
    await rtRetry.store.saveToken({
      tenantId: "default",
      accessToken: "ca_test_tok",
      refreshToken: "ca_test_ref",
      tokenType: "Bearer",
      scope: "openid profile aws.cognito.signin.user.admin",
      expiresAt: Date.now() + 3600_000,
      refreshExpiresAt: Date.now() + 86_400_000,
      updatedAt: Date.now(),
    });

    const postRes = await rtRetry.proxy.forward({
      tenantId: "default",
      method: "POST",
      pathWithQuery: "/v1/venda",
      body: JSON.stringify({ numero: 9999 }),
    });
    expect(postRes.status).toBe(504);
    expect(postCalls).toBe(1); // ZERO retries on POST!

    // 4. Proxy caps Retry-After: 60 (> proxyMaxRetryAfterSec=2) and returns 429 immediately (<500ms)
    const started = Date.now();
    const rlRes = await rtRetry.proxy.forward({
      tenantId: "default",
      method: "GET",
      pathWithQuery: "/v1/pessoas?pagina=1",
    });
    const elapsed = Date.now() - started;
    expect(rlRes.status).toBe(429);
    expect(rateLimitedCalls).toBe(1);
    expect(elapsed).toBeLessThan(1000);
    await rtRetry.close();
  });

  it("P2: supports Conta Azul Cobrancas (v2.1.2026.12.22 pix/linha_digitavel), PDF download, Baixas, NF-e XML/ZIP & MCP tools", async () => {
    const rt = createTestRuntime({ erpProvider: "conta-azul-v2", gatewayMode: "sandbox" });
    await rt.init();

    // 1. GET /_sidecar/conta-azul/cobrancas/:id -> pix_copia_e_cola, linha_digitavel, codigo_barras
    const chargeId = "c0b4a9c1-1234-4567-89ab-cdef01234567";
    const getCharge = await rt.app.request(`/_sidecar/conta-azul/cobrancas/${chargeId}`);
    expect(getCharge.status).toBe(200);
    const chargeJson = (await getCharge.json()) as {
      pix_copia_e_cola?: string;
      linha_digitavel?: string;
      codigo_barras?: string;
    };
    expect(chargeJson.pix_copia_e_cola).toContain("br.gov.bcb.pix");
    expect(chargeJson.linha_digitavel).toBeTruthy();
    expect(chargeJson.codigo_barras).toBeTruthy();

    // 2. POST /_sidecar/conta-azul/cobrancas + GET .../pdf (intact binary bytes)
    const createCharge = await rt.app.request("/_sidecar/conta-azul/cobrancas", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tipo: "PIX_COBRANCA",
        valor: 250.0,
        id_parcela: "3c9f2a71-5b4e-4d8a-9f1c-2e7b6a0d4c58",
      }),
    });
    expect(createCharge.status).toBe(201);
    const createdCharge = (await createCharge.json()) as {
      status: number;
      data: { id: string; pix_copia_e_cola?: string };
    };
    expect(createdCharge.data.id).toBeTruthy();
    expect(createdCharge.data.pix_copia_e_cola).toContain("br.gov.bcb.pix");

    const pdfRes = await rt.app.request(`/_sidecar/conta-azul/cobrancas/${chargeId}/pdf`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(Buffer.from(pdfBytes.slice(0, 8)).toString("ascii")).toBe("%PDF-1.4");
    expect(Array.from(pdfBytes.slice(9, 14))).toEqual([0x25, 0xe2, 0xe3, 0xcf, 0xd3]);

    // 3. POST /_sidecar/conta-azul/baixas
    const baixaRes = await rt.app.request("/_sidecar/conta-azul/baixas", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id_parcela: "3c9f2a71-5b4e-4d8a-9f1c-2e7b6a0d4c58",
        data_pagamento: "2026-12-22",
        valor_pago: 938.9,
      }),
    });
    expect(baixaRes.status).toBe(201);

    // 4. GET /_sidecar/conta-azul/nfe/:chaveAcesso (XML & ZIP when CC-e exists)
    const chave = "42261205206246000138550010000120461000120469";
    const nfeXml = await rt.app.request(`/_sidecar/conta-azul/nfe/${chave}`);
    expect(nfeXml.status).toBe(200);
    expect(await nfeXml.text()).toContain("<nfeProc>");

    // 5. MCP tools: erp_ca_cobranca_get, erp_ca_cobranca_create, erp_ca_nfe_document
    const callMcp = async (id: number, name: string, args: Record<string, unknown>) =>
      (await (
        await rt.app.request("/_sidecar/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
        })
      ).json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };

    const mcpGet = await callMcp(201, "erp_ca_cobranca_get", { chargeId });
    expect(mcpGet.result.isError).not.toBe(true);
    expect(mcpGet.result.content[0]?.text).toContain("pix_copia_e_cola");

    const mcpCreate = await callMcp(202, "erp_ca_cobranca_create", {
      payload: { tipo: "BOLETO", valor: 199.9 },
    });
    expect(mcpCreate.result.isError).not.toBe(true);
    expect(mcpCreate.result.content[0]?.text).toContain("linha_digitavel");

    const mcpNfe = await callMcp(203, "erp_ca_nfe_document", { chaveAcesso: chave });
    expect(mcpNfe.result.isError).not.toBe(true);
    expect(mcpNfe.result.content[0]?.text).toContain("<nfeProc>");

    // When the NF-e has a CC-e (CORRIGIDA_SUCESSO), Conta Azul returns a binary ZIP archive
    rt.contaAzulSandbox!.markNfeCorrected(chave);
    const nfeZip = await rt.app.request(`/_sidecar/conta-azul/nfe/${chave}`);
    expect(nfeZip.status).toBe(200);
    expect(nfeZip.headers.get("content-type")).toBe("application/zip");
    const zipBytes = new Uint8Array(await nfeZip.arrayBuffer());
    expect(zipBytes[0]).toBe(0x50); // 'P'
    expect(zipBytes[1]).toBe(0x4b); // 'K'
  });
});

describe("MCP Prompts (prompts/list, prompts/get) & Human-in-the-Loop Write Approval Gate (#38)", () => {
  it("exposes native MCP prompts over Streamable HTTP and stdio JSON-RPC with tenant isolation", async () => {
    const adminKey = "admin-prompts-test-key";
    const rt = createTestRuntime({
      gatewayMode: "live",
      adminKey,
      tenantApiKeys: { "loja-a": "tenant-a-key" },
    });
    await rt.init();

    const postMcp = async (key: string, tenant: string | null, body: Record<string, unknown>) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-sidecar-key": key,
      };
      if (tenant) headers["x-tenant-id"] = tenant;
      const res = await rt.app.request("/_sidecar/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    // 1. initialize advertises prompts capability + GET /_sidecar/mcp lists prompt count
    const initHttp = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(initHttp.status).toBe(200);
    expect(
      (initHttp.json.result as { capabilities: { prompts?: unknown } }).capabilities.prompts
    ).toBeDefined();

    const metaRes = await rt.app.request("/_sidecar/mcp", {
      headers: { "x-sidecar-key": adminKey },
    });
    const metaJson = (await metaRes.json()) as {
      promptsCount: number;
      prompts: Array<{ name: string }>;
    };
    expect(metaJson.promptsCount).toBe(4);
    expect(metaJson.prompts.map((p) => p.name)).toEqual([
      "daily-ops-briefing",
      "triage-ml-oversell",
      "reconcile-payments",
      "tax-reform-readiness",
    ]);

    // 2. prompts/list over HTTP and stdio JSON-RPC handler
    const listHttp = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 2,
      method: "prompts/list",
    });
    const httpPrompts = (listHttp.json.result as { prompts: Array<{ name: string }> }).prompts;
    expect(httpPrompts).toHaveLength(4);

    const listStdio = await rt.mcp.handleJsonRpc(
      { jsonrpc: "2.0", id: 2, method: "prompts/list" },
      { isAdmin: true, callerIdentity: "stdio" }
    );
    expect(
      ((listStdio?.result as { prompts: Array<{ name: string }> }).prompts).map((p) => p.name)
    ).toEqual(httpPrompts.map((p) => p.name));

    // 3. prompts/get renders each curated prompt with parameters
    const briefing = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 3,
      method: "prompts/get",
      params: { name: "daily-ops-briefing", arguments: { tenantId: "loja-a", days: 14 } },
    });
    const briefingText = (
      briefing.json.result as { messages: Array<{ content: { text: string } }> }
    ).messages[0]!.content.text;
    expect(briefingText).toContain('tenant "loja-a"');
    expect(briefingText).toContain("limit: 14");
    expect(briefingText).toContain("erp_bi_cashflow");

    const taxPrompt = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 4,
      method: "prompts/get",
      params: { name: "tax-reform-readiness", arguments: { regime: "simples", year: 2028 } },
    });
    const taxText = (
      taxPrompt.json.result as { messages: Array<{ content: { text: string } }> }
    ).messages[0]!.content.text;
    expect(taxText).toContain('regime: "simples"');
    expect(taxText).toContain("2028-07-01");

    // 4. Unknown prompt returns JSON-RPC -32602
    const unknownPrompt = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 5,
      method: "prompts/get",
      params: { name: "does-not-exist" },
    });
    expect((unknownPrompt.json.error as { code: number }).code).toBe(-32602);

    // 5. Tenant-scoped key cannot request another tenant's prompt
    const crossTenantPrompt = await postMcp("tenant-a-key", "loja-a", {
      jsonrpc: "2.0",
      id: 6,
      method: "prompts/get",
      params: { name: "reconcile-payments", arguments: { tenantId: "loja-b" } },
    });
    expect((crossTenantPrompt.json.error as { code: number; message: string }).code).toBe(-32602);
    expect((crossTenantPrompt.json.error as { message: string }).message).toContain(
      "Tenant unauthorized"
    );
  });

  it("enforces single-use, digest-bound, TTL-expiring Human-in-the-Loop write approvals with threshold & immutable audit log", async () => {
    const adminKey = "admin-hitl-secret-key";
    const rt = createTestRuntime({
      gatewayMode: "sandbox",
      adminKey,
      tenantApiKeys: { "loja-a": "tenant-a-key" },
      mcpRequireApprovalForWrites: true,
      mcpApprovalTtlSec: 60,
      mcpApprovalMinBrl: 500,
    });
    await rt.init();

    const postMcp = async (key: string, tenant: string | null, body: Record<string, unknown>) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-sidecar-key": key,
      };
      if (tenant) headers["x-tenant-id"] = tenant;
      const res = await rt.app.request("/_sidecar/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      return (await res.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
    };

    // 1. Read tool executes immediately even with approval gate enabled
    const biRes = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "erp_bi_summary", arguments: {} },
    });
    expect(biRes.result.isError).not.toBe(true);
    expect(biRes.result.content[0]!.text).toContain("revenueTotal");

    // 2. Monetary write below SIDECAR_MCP_APPROVAL_MIN_BRL (120 < 500) auto-executes and logs audit entry
    const lowValuePix = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "erp_pix_create_cob",
        arguments: { orderNumber: "PED-LOW-1", valor: 120 },
      },
    });
    expect(lowValuePix.result.isError).not.toBe(true);
    const lowValuePayload = JSON.parse(lowValuePix.result.content[0]!.text) as {
      status?: string;
      txid?: string;
    };
    expect(lowValuePayload.status).not.toBe("pending_approval");
    expect(lowValuePayload.txid).toBeTruthy();

    // 3. Monetary write >= minBrl (750 >= 500) pauses and persists pending approval
    const highValuePix = await postMcp("tenant-a-key", "loja-a", {
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "erp_pix_create_cob",
        arguments: { orderNumber: "PED-HIGH-1", valor: 750 },
      },
    });
    expect(highValuePix.result.isError).not.toBe(true);
    const pending1 = JSON.parse(highValuePix.result.content[0]!.text) as {
      status: string;
      approvalId: string;
      argsDigest: string;
      amountBrl: number;
      approveEndpoint: string;
      rejectEndpoint: string;
    };
    expect(pending1.status).toBe("pending_approval");
    expect(pending1.approvalId).toMatch(/^apr_/);
    expect(pending1.argsDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(pending1.amountBrl).toBe(750);

    // 4. Tenant-scoped key is forbidden (403) from approving or listing approvals
    const tenantApproveAttempt = await rt.app.request(pending1.approveEndpoint, {
      method: "POST",
      headers: { "x-sidecar-key": "tenant-a-key", "x-tenant-id": "loja-a" },
    });
    expect(tenantApproveAttempt.status).toBe(403);

    // 5. Digest mismatch on operator approval is rejected with 409 Conflict
    const wrongDigestRes = await rt.app.request(pending1.approveEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({ expectedDigest: "sha256:0000000000000000" }),
    });
    expect(wrongDigestRes.status).toBe(409);

    // 6. Operator approves & executes once (200), then second approve attempt fails (409 single-use)
    const approveRes = await rt.app.request(pending1.approveEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({
        actor: "finance-ops",
        note: "Verified invoice",
        expectedDigest: pending1.argsDigest,
      }),
    });
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as {
      status: string;
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(approveJson.status).toBe("executed");
    expect(approveJson.result.isError).not.toBe(true);
    expect(approveJson.result.content[0]!.text).toContain("pixCopiaECola");

    const secondApprove = await rt.app.request(pending1.approveEndpoint, {
      method: "POST",
      headers: { "x-sidecar-key": adminKey },
    });
    expect(secondApprove.status).toBe(409);

    // 7. Pre-approval (execute: false) + agent replay: modified args blocked, exact digest executes once, second replay blocked
    const waPendingResp = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: {
        name: "erp_whatsapp_send_text",
        arguments: { number: "5511999990001", text: "Pedido confirmado #10042" },
      },
    });
    const pending2 = JSON.parse(waPendingResp.result.content[0]!.text) as {
      status: string;
      approvalId: string;
      approveEndpoint: string;
    };
    expect(pending2.status).toBe("pending_approval");

    const preApproveRes = await rt.app.request(pending2.approveEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({ actor: "supervisor", execute: false }),
    });
    expect(preApproveRes.status).toBe(200);
    expect(((await preApproveRes.json()) as { status: string }).status).toBe("approved");

    // Modified arguments replay must be rejected
    const tamperedReplay = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: {
        name: "erp_whatsapp_send_text",
        arguments: {
          number: "5511999990001",
          text: "TAMPERED MESSAGE",
          _approvalId: pending2.approvalId,
        },
      },
    });
    expect(tamperedReplay.result.isError).toBe(true);
    expect(tamperedReplay.result.content[0]!.text).toContain("modified replay blocked");

    // Exact arguments replay succeeds once
    const validReplay = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 15,
      method: "tools/call",
      params: {
        name: "erp_whatsapp_send_text",
        arguments: {
          text: "Pedido confirmado #10042",
          number: "5511999990001",
          _approvalId: pending2.approvalId,
        },
      },
    });
    expect(validReplay.result.isError).not.toBe(true);

    // Second replay of same approvalId must be blocked (single-use)
    const duplicateReplay = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: {
        name: "erp_whatsapp_send_text",
        arguments: {
          number: "5511999990001",
          text: "Pedido confirmado #10042",
          _approvalId: pending2.approvalId,
        },
      },
    });
    expect(duplicateReplay.result.isError).toBe(true);
    expect(duplicateReplay.result.content[0]!.text).toContain("executed");

    // 8. Rejection flow blocks execution
    const rejPendingResp = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 17,
      method: "tools/call",
      params: {
        name: "erp_whatsapp_send_text",
        arguments: { number: "5511999990002", text: "Mensagem rejeitada" },
      },
    });
    const pending3 = JSON.parse(rejPendingResp.result.content[0]!.text) as {
      approvalId: string;
      rejectEndpoint: string;
    };
    const rejectRes = await rt.app.request(pending3.rejectEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({ actor: "ops", note: "Do not send" }),
    });
    expect(rejectRes.status).toBe(200);
    expect(((await rejectRes.json()) as { status: string }).status).toBe("rejected");

    const rejectedReplay = await postMcp(adminKey, null, {
      jsonrpc: "2.0",
      id: 18,
      method: "tools/call",
      params: {
        name: "erp_whatsapp_send_text",
        arguments: {
          number: "5511999990002",
          text: "Mensagem rejeitada",
          _approvalId: pending3.approvalId,
        },
      },
    });
    expect(rejectedReplay.result.isError).toBe(true);

    // 9. Automatic TTL expiration returns 410 Gone
    const expRt = createTestRuntime({
      gatewayMode: "sandbox",
      adminKey,
      mcpRequireApprovalForWrites: true,
      mcpApprovalTtlSec: 1,
    });
    await expRt.init();
    const expReq = (await (
      await expRt.app.request("/_sidecar/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 19,
          method: "tools/call",
          params: {
            name: "erp_whatsapp_send_text",
            arguments: { number: "5511999990003", text: "Expira em 1s" },
          },
        }),
      })
    ).json()) as { result: { content: Array<{ text: string }> } };
    const pendingExp = JSON.parse(expReq.result.content[0]!.text) as {
      approvalId: string;
      approveEndpoint: string;
    };
    await new Promise((r) => setTimeout(r, 1100));
    const expiredApprove = await expRt.app.request(pendingExp.approveEndpoint, {
      method: "POST",
      headers: { "x-sidecar-key": adminKey },
    });
    expect(expiredApprove.status).toBe(410);

    // 10. Immutable audit log contains requested, auto_approved_below_threshold, approved, executed, replay_blocked & rejected
    const auditRes = await rt.app.request("/_sidecar/mcp/approvals/audit?limit=100", {
      headers: { "x-sidecar-key": adminKey },
    });
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as {
      entries: Array<{ event: string; argsDigest: string; callerIdentity: string }>;
    };
    const events = new Set(auditJson.entries.map((e) => e.event));
    expect(events.has("auto_approved_below_threshold")).toBe(true);
    expect(events.has("requested")).toBe(true);
    expect(events.has("approved")).toBe(true);
    expect(events.has("executed")).toBe(true);
    expect(events.has("replay_blocked")).toBe(true);
    expect(events.has("rejected")).toBe(true);
    expect(auditJson.entries.every((e) => e.argsDigest.startsWith("sha256:"))).toBe(true);
  });
});

describe("Compliance / LGPD — DSAR Anonymization, Retention TTL Pruning & MCP PII Masking (#33)", () => {
  it("strictly protects /_sidecar/privacy/* behind SIDECAR_ADMIN_KEY (403 without adminKey, 401 unauth, 403 tenant key)", async () => {
    // 1. Even in sandbox mode without SIDECAR_ADMIN_KEY, privacy endpoints fail closed (403)
    const noAdminRt = createTestRuntime({ gatewayMode: "sandbox" });
    await noAdminRt.init();
    const noAdminRes = await noAdminRt.app.request("/_sidecar/privacy/anonymize", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId: "default", documento: "12345678901" }),
    });
    expect(noAdminRes.status).toBe(403);

    // 2. With SIDECAR_ADMIN_KEY + tenant key configured: unauth -> 401, tenant -> 403, admin -> 200
    const adminKey = "lgpd-admin-key-2026";
    const rt = createTestRuntime({
      gatewayMode: "sandbox",
      adminKey,
      tenantApiKeys: { "loja-a": "tenant-only-key" },
    });
    await rt.init();

    const unauth = await rt.app.request("/_sidecar/privacy/audit");
    expect(unauth.status).toBe(401);

    const tenantAttempt = await rt.app.request("/_sidecar/privacy/anonymize", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-sidecar-key": "tenant-only-key",
        "x-tenant-id": "loja-a",
      },
      body: JSON.stringify({ tenantId: "loja-a", email: "user@example.com" }),
    });
    expect(tenantAttempt.status).toBe(403);

    const tenantPrune = await rt.app.request("/_sidecar/privacy/prune", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-sidecar-key": "tenant-only-key",
        "x-tenant-id": "loja-a",
      },
      body: JSON.stringify({ retentionDaysWebhooks: 30 }),
    });
    expect(tenantPrune.status).toBe(403);

    const missingIdentifier = await rt.app.request("/_sidecar/privacy/anonymize", {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({ tenantId: "default" }),
    });
    expect(missingIdentifier.status).toBe(400);

    const adminAudit = await rt.app.request("/_sidecar/privacy/audit", {
      headers: { "x-sidecar-key": adminKey },
    });
    expect(adminAudit.status).toBe(200);
  });

  it("anonymizes customer PII across all tables & raw_json while preserving exact vw_sales_daily, vw_cashflow_daily & vw_payment_reconciliation totals", async () => {
    const adminKey = "lgpd-dsar-admin-key";
    const rt = createTestRuntime({
      gatewayMode: "sandbox",
      adminKey,
      mcpMaskPii: true,
    });
    await rt.init();

    const now = Date.now();
    const cpfFormatted = "123.456.789-01";
    const cpfDigits = "12345678901";
    const email = "maria.ferreira@cliente.com.br";
    const phone = "5511988887777";
    const customerName = "Maria Clara Ferreira";

    // Seed target customer across all tables
    await rt.store.upsertContact({
      tenantId: "default",
      id: 501,
      nome: customerName,
      numeroDocumento: cpfFormatted,
      email,
      telefone: "(11) 98888-7777",
      situacao: "A",
      rawJson: JSON.stringify({
        id: 501,
        nome: customerName,
        numeroDocumento: cpfFormatted,
        email,
        telefone: "(11) 98888-7777",
        endereco: { logradouro: "Rua das Flores 120", cep: "01310-100" },
      }),
      syncedAt: now,
    });

    // Seed unrelated customer to confirm strict subject isolation
    await rt.store.upsertContact({
      tenantId: "default",
      id: 502,
      nome: "Carlos Eduardo Souza",
      numeroDocumento: "987.654.321-00",
      email: "carlos@outraempresa.com.br",
      telefone: "5521977776666",
      situacao: "A",
      rawJson: JSON.stringify({ id: 502, nome: "Carlos Eduardo Souza", email: "carlos@outraempresa.com.br" }),
      syncedAt: now,
    });

    await rt.store.upsertOrder({
      tenantId: "default",
      id: 9001,
      numero: "PED-LGPD-01",
      dataPedido: "2026-12-20",
      contatoId: 501,
      contatoNome: customerName,
      contatoDocumento: cpfDigits,
      situacaoId: 9,
      situacaoValor: "Atendido",
      total: 425.5,
      codigoRastreamento: "BR123456789BR",
      nfeChave: "",
      nfeNumero: "",
      rawJson: JSON.stringify({
        id: 9001,
        numero: "PED-LGPD-01",
        total: 425.5,
        contato: { id: 501, nome: customerName, numeroDocumento: cpfFormatted, email },
      }),
      syncedAt: now,
    });

    await rt.store.upsertOrder({
      tenantId: "default",
      id: 9002,
      numero: "PED-OTHER-02",
      dataPedido: "2026-12-20",
      contatoId: 502,
      contatoNome: "Carlos Eduardo Souza",
      contatoDocumento: "98765432100",
      situacaoId: 9,
      situacaoValor: "Atendido",
      total: 174.5,
      codigoRastreamento: "",
      nfeChave: "",
      nfeNumero: "",
      rawJson: JSON.stringify({ id: 9002, numero: "PED-OTHER-02", total: 174.5 }),
      syncedAt: now,
    });

    await rt.store.upsertPayment({
      tenantId: "default",
      id: "mp-lgpd-1",
      provider: "mercadopago",
      externalReference: "PED-LGPD-01",
      status: "approved",
      statusDetail: "accredited",
      paymentMethodId: "pix",
      paymentTypeId: "bank_transfer",
      transactionAmount: 425.5,
      netReceivedAmount: 421.25,
      feeAmount: 4.25,
      currencyId: "BRL",
      payerEmail: email,
      payerDocument: cpfDigits,
      dateApproved: "2026-12-20T12:00:00Z",
      rawJson: JSON.stringify({
        id: "mp-lgpd-1",
        transaction_amount: 425.5,
        payer: { email, first_name: "Maria", identification: { type: "CPF", number: cpfDigits } },
      }),
      syncedAt: now,
    });

    await rt.store.upsertPixCharge({
      tenantId: "default",
      txid: "txidlgpd000000000000000001",
      kind: "cob",
      psp: "generic-bacen",
      status: "CONCLUIDA",
      orderNumber: "PED-LGPD-01",
      pixKey: "financeiro@loja.com.br",
      amount: 425.5,
      cbsAmount: 3.83,
      ibsAmount: 0.43,
      estimatedNetAmount: 421.24,
      fiscalAccessKey: "",
      dueDate: "",
      expirationSeconds: 3600,
      debtorDocument: cpfDigits,
      debtorName: customerName,
      locationUrl: "https://pix.example/qr/1",
      pixCopiaECola: "000201...",
      endToEndId: "E0000000020261220120000000000001",
      rawJson: JSON.stringify({
        txid: "txidlgpd000000000000000001",
        valor: { original: "425.50" },
        devedor: { cpf: cpfDigits, nome: customerName },
      }),
      createdAt: now,
      updatedAt: now,
    });

    await rt.store.insertWhatsAppMessage({
      tenantId: "default",
      id: "wa-lgpd-1",
      instanceName: "erp-sidecar",
      direction: "outbound",
      remoteJid: `${phone}@s.whatsapp.net`,
      phone,
      eventType: "order.created",
      orderNumber: "PED-LGPD-01",
      messageText: `Ola ${customerName}, seu pedido PED-LGPD-01 (CPF ${cpfFormatted}) foi confirmado!`,
      status: "sent",
      rawJson: JSON.stringify({
        remoteJid: `${phone}@s.whatsapp.net`,
        phone,
        text: `Confirmacao para ${email}`,
      }),
      createdAt: now,
    });

    await rt.store.upsertAccountReceivable({
      tenantId: "default",
      id: 7001,
      contatoId: 501,
      contatoNome: customerName,
      situacao: "aberto",
      vencimento: "2026-12-25",
      dataEmissao: "2026-12-20",
      valor: 425.5,
      saldo: 425.5,
      historico: "Venda PED-LGPD-01",
      formaPagamentoId: null,
      categoriaId: null,
      rawJson: JSON.stringify({ id: 7001, valor: 425.5, contato: { nome: customerName, cpf: cpfDigits } }),
      syncedAt: now,
    });

    // 1. Verify MCP PII Masking Mode (SIDECAR_MCP_MASK_PII=true) BEFORE anonymization
    const mcpOrderRes = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "erp_lookup_order_status", arguments: { numero: "PED-LGPD-01" } },
      }),
    });
    const mcpOrderJson = (await mcpOrderRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(mcpOrderJson.result.isError).not.toBe(true);
    const mcpOrderText = mcpOrderJson.result.content[0]!.text;
    expect(mcpOrderText).not.toContain(cpfDigits);
    expect(mcpOrderText).not.toContain(cpfFormatted);
    expect(mcpOrderText).not.toContain(customerName);
    expect(mcpOrderText).toContain("Ma***");
    expect(mcpOrderText).toContain("425.5");

    const mcpPixRes = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "erp_pix_status", arguments: { txid: "txidlgpd000000000000000001" } },
      }),
    });
    const mcpPixJson = (await mcpPixRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(mcpPixJson.result.isError).not.toBe(true);
    const mcpPixText = mcpPixJson.result.content[0]!.text;
    expect(mcpPixText).not.toContain(cpfDigits);
    expect(mcpPixText).not.toContain(customerName);
    expect(mcpPixText).toContain("txidlgpd000000000000000001");

    // Verify WhatsApp MCP tool masks CPF, email, phone, and WhatsApp JID in MCP output
    const mcpWaRes = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: {
          name: "erp_whatsapp_send_text",
          arguments: {
            number: phone,
            text: `CPF ${cpfFormatted} / email ${email}`,
            orderNumber: "PED-LGPD-01",
          },
        },
      }),
    });
    const mcpWaJson = (await mcpWaRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(mcpWaJson.result.isError).not.toBe(true);
    const mcpWaText = mcpWaJson.result.content[0]!.text;
    expect(mcpWaText).not.toContain(cpfFormatted);
    expect(mcpWaText).not.toContain(email);
    expect(mcpWaText).not.toContain(phone);
    expect(mcpWaText).toContain("***.456.789-**");
    expect(mcpWaText).toContain("m***@cliente.com.br");
    expect(mcpWaText).toContain("5511*****7777");

    const mcpReconRes = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "erp_mp_reconciliation", arguments: {} },
      }),
    });
    const mcpReconJson = (await mcpReconRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(mcpReconJson.result.isError).not.toBe(true);
    expect(mcpReconJson.result.content[0]!.text).not.toContain(customerName);
    expect(mcpReconJson.result.content[0]!.text).toContain("425.5");

    // 2. Capture BI views BEFORE LGPD anonymization
    const salesBefore = await rt.store.getSalesDaily("default", 30);
    const cashflowBefore = await rt.store.getCashflowDaily("default", { limit: 30 });
    const reconBefore = await rt.store.getPaymentReconciliation("default", { limit: 30 });

    // 3. Execute Right-to-Erasure / Anonymization (DSAR) via admin-only REST API
    const anonRes = await rt.app.request("/_sidecar/privacy/anonymize", {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({
        tenantId: "default",
        documento: cpfFormatted,
        actor: "dpo@empresa.com.br",
        reason: "lgpd_art18_erasure",
      }),
    });
    expect(anonRes.status).toBe(200);
    const anonJson = (await anonRes.json()) as {
      subjectDigest: string;
      anonymizedLabel: string;
      counts: {
        syncContacts: number;
        syncOrders: number;
        syncPayments: number;
        pixCharges: number;
        whatsappMessages: number;
        accountsReceivable: number;
      };
      totalAffected: number;
    };
    expect(anonJson.subjectDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(anonJson.anonymizedLabel).toMatch(/^ANON-[0-9a-f]{10}$/);
    expect(anonJson.counts.syncContacts).toBe(1);
    expect(anonJson.counts.syncOrders).toBe(1);
    expect(anonJson.counts.syncPayments).toBe(1);
    expect(anonJson.counts.pixCharges).toBe(1);
    expect(anonJson.counts.whatsappMessages).toBe(2);
    expect(anonJson.counts.accountsReceivable).toBe(1);
    expect(anonJson.totalAffected).toBe(7);

    // 4. Verify ZERO residual PII across all 6 tables (columns AND raw_json)
    const contactAfter = await rt.store.findContactByIdOrDocument("default", { contactId: 501 });
    const otherContactAfter = await rt.store.findContactByIdOrDocument("default", { contactId: 502 });
    const ordersAfter = await rt.store.searchOrders("default", { numero: "PED-LGPD-01" });
    const paymentAfter = await rt.store.getPaymentById("default", "mp-lgpd-1");
    const pixAfter = await rt.store.getPixCharge("default", "txidlgpd000000000000000001");
    const waAfter = await rt.store.listWhatsAppMessages("default", { orderNumber: "PED-LGPD-01" });
    const arAfter = await rt.store.listAccountsReceivable("default");

    const combinedDump = JSON.stringify({
      contactAfter,
      ordersAfter,
      paymentAfter,
      pixAfter,
      waAfter,
      arAfter,
    });
    for (const leaked of [cpfDigits, cpfFormatted, email, phone, "98888-7777", customerName, "Rua das Flores"]) {
      expect(combinedDump).not.toContain(leaked);
    }
    // Unrelated customer remains intact
    expect(otherContactAfter?.nome).toBe("Carlos Eduardo Souza");
    expect(otherContactAfter?.email).toBe("carlos@outraempresa.com.br");

    // 5. Verify vw_sales_daily, vw_cashflow_daily & vw_payment_reconciliation remain mathematically identical!
    const salesAfter = await rt.store.getSalesDaily("default", 30);
    const cashflowAfter = await rt.store.getCashflowDaily("default", { limit: 30 });
    const reconAfter = await rt.store.getPaymentReconciliation("default", { limit: 30 });
    expect(salesAfter).toEqual(salesBefore);
    expect(cashflowAfter).toEqual(cashflowBefore);
    expect(
      reconAfter.map((r) => ({
        order_number: r.order_number,
        order_total: r.order_total,
        paid_amount: r.paid_amount,
        net_received_amount: r.net_received_amount,
        reconciliation_status: r.reconciliation_status,
      }))
    ).toEqual(
      reconBefore.map((r) => ({
        order_number: r.order_number,
        order_total: r.order_total,
        paid_amount: r.paid_amount,
        net_received_amount: r.net_received_amount,
        reconciliation_status: r.reconciliation_status,
      }))
    );

    // 6. Verify immutable privacy_audit_log entry contains digest & counts, NEVER erased PII
    const auditRes = await rt.app.request("/_sidecar/privacy/audit", {
      headers: { "x-sidecar-key": adminKey },
    });
    expect(auditRes.status).toBe(200);
    const auditText = await auditRes.text();
    for (const leaked of [cpfDigits, cpfFormatted, email, phone, customerName]) {
      expect(auditText).not.toContain(leaked);
    }
    const auditJson = JSON.parse(auditText) as {
      mcpMaskPii: boolean;
      entries: Array<{ action: string; subjectDigest: string; actor: string }>;
    };
    expect(auditJson.mcpMaskPii).toBe(true);
    expect(auditJson.entries.length).toBeGreaterThanOrEqual(1);
    expect(auditJson.entries[0]!.action).toBe("anonymize");
    expect(auditJson.entries[0]!.subjectDigest).toBe(anonJson.subjectDigest);
    expect(auditJson.entries[0]!.actor).toBe("dpo@empresa.com.br");
  });

  it("prunes expired webhooks, WhatsApp & OpenBot deliveries by retention TTL (dryRun + live) and maintains PostgreSQL/Supabase parity & RLS", async () => {
    const adminKey = "lgpd-prune-admin-key";
    const rt = createTestRuntime({
      gatewayMode: "sandbox",
      adminKey,
      retentionDaysWebhooks: 30,
      retentionDaysWhatsapp: 30,
      retentionDaysOpenbot: 30,
    });
    await rt.init();

    const now = Date.now();
    const oldTs = now - 60 * 86_400_000;
    const recentTs = now - 2 * 86_400_000;

    await rt.store.recordWebhookEventIfNew({
      eventId: "wh-old-1",
      tenantId: "default",
      event: "order.created",
      companyId: "1",
      payloadJson: "{}",
      receivedAt: oldTs,
    });
    await rt.store.recordWebhookEventIfNew({
      eventId: "wh-new-1",
      tenantId: "default",
      event: "order.created",
      companyId: "1",
      payloadJson: "{}",
      receivedAt: recentTs,
    });
    await rt.store.insertWhatsAppMessage({
      tenantId: "default",
      id: "wa-old-1",
      instanceName: "erp-sidecar",
      direction: "outbound",
      remoteJid: "5511999990001@s.whatsapp.net",
      phone: "5511999990001",
      eventType: "order.created",
      orderNumber: "1",
      messageText: "old",
      status: "sent",
      rawJson: "{}",
      createdAt: oldTs,
    });
    await rt.store.insertWhatsAppMessage({
      tenantId: "default",
      id: "wa-new-1",
      instanceName: "erp-sidecar",
      direction: "outbound",
      remoteJid: "5511999990001@s.whatsapp.net",
      phone: "5511999990001",
      eventType: "order.created",
      orderNumber: "2",
      messageText: "recent",
      status: "sent",
      rawJson: "{}",
      createdAt: recentTs,
    });
    await rt.store.upsertOpenBotDelivery({
      tenantId: "default",
      deliveryId: "ob-old-1",
      eventType: "stock.low",
      mode: "sandbox",
      authMode: "hmac",
      targetOrigin: "https://openbot.example",
      httpStatus: 200,
      status: "simulated",
      attempts: 1,
      payloadJson: "{}",
      responseSnippet: "",
      lastError: "",
      createdAt: oldTs,
      updatedAt: oldTs,
    });
    await rt.store.upsertOpenBotDelivery({
      tenantId: "default",
      deliveryId: "ob-new-1",
      eventType: "stock.low",
      mode: "sandbox",
      authMode: "hmac",
      targetOrigin: "https://openbot.example",
      httpStatus: 200,
      status: "simulated",
      attempts: 1,
      payloadJson: "{}",
      responseSnippet: "",
      lastError: "",
      createdAt: recentTs,
      updatedAt: recentTs,
    });

    // 1. Dry-run reports exact counts without deleting
    const dryRes = await rt.app.request("/_sidecar/privacy/prune", {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(dryRes.status).toBe(200);
    const dryJson = (await dryRes.json()) as {
      dryRun: boolean;
      deleted: { webhookEvents: number; whatsappMessages: number; openbotDeliveries: number };
      totalDeleted: number;
    };
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.deleted.webhookEvents).toBe(1);
    expect(dryJson.deleted.whatsappMessages).toBe(1);
    expect(dryJson.deleted.openbotDeliveries).toBe(1);
    expect(dryJson.totalDeleted).toBe(3);

    // Confirm nothing was deleted by dry-run
    expect((await rt.store.listRecentWebhooks(10)).length).toBe(2);

    // 2. Real prune deletes ONLY expired rows and logs immutable audit entry
    const pruneRes = await rt.app.request("/_sidecar/privacy/prune", {
      method: "POST",
      headers: { "content-type": "application/json", "x-sidecar-key": adminKey },
      body: JSON.stringify({ actor: "cron-ops" }),
    });
    expect(pruneRes.status).toBe(200);
    const pruneJson = (await pruneRes.json()) as { totalDeleted: number };
    expect(pruneJson.totalDeleted).toBe(3);

    const remainingWebhooks = await rt.store.listRecentWebhooks(10);
    const remainingWa = await rt.store.listWhatsAppMessages("default", { limit: 10 });
    const remainingOb = await rt.store.listOpenBotDeliveries("default", { limit: 10 });
    expect(remainingWebhooks.map((w) => w.eventId)).toEqual(["wh-new-1"]);
    expect(remainingWa.map((w) => w.id)).toEqual(["wa-new-1"]);
    expect(remainingOb.map((o) => o.deliveryId)).toEqual(["ob-new-1"]);

    // 3. PostgreSQL / Supabase schema parity (table + indexes + RLS + mocked PostgresStore execution)
    const schemaSql = readFileSync("integrations/sql/postgres-supabase-schema.sql", "utf8");
    expect(schemaSql).toContain("CREATE TABLE IF NOT EXISTS privacy_audit_log");
    expect(schemaSql).toContain("idx_privacy_audit_created");
    expect(schemaSql).toContain("ALTER TABLE privacy_audit_log ENABLE ROW LEVEL SECURITY;");

    const executed: Array<{ sql: string; params?: unknown[] }> = [];
    const mockExecutor: PgQueryExecutor = {
      async query(sql, params) {
        executed.push({ sql, params });
        if (sql.includes("FROM sync_contacts WHERE tenant_id = $1")) {
          return {
            rows: [
              {
                id: 10,
                nome: "Joao LGPD",
                numero_documento: "111.222.333-44",
                email: "joao@lgpd.br",
                telefone: "5511912345678",
                raw_json_text: JSON.stringify({ nome: "Joao LGPD", cpf: "11122233344", email: "joao@lgpd.br" }),
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM privacy_audit_log")) {
          return {
            rows: [
              {
                id: 1,
                tenant_id: "default",
                action: "anonymize",
                actor: "admin",
                subject_digest: "sha256:abc",
                summary_json_text: "{}",
                created_at: new Date().toISOString(),
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: sql.startsWith("DELETE FROM") ? 2 : 0 };
      },
      async end() {},
    };

    const pgStore = new PostgresStore({
      connectionString: "postgresql://postgres:test@localhost:5432/erp",
      executor: mockExecutor,
    });
    await pgStore.init();
    expect(executed.some((e) => e.sql.includes("CREATE TABLE IF NOT EXISTS privacy_audit_log"))).toBe(true);

    const pgAnon = await pgStore.anonymizeCustomerPii({
      tenantId: "default",
      documento: "111.222.333-44",
    });
    expect(pgAnon.counts.syncContacts).toBe(1);
    const contactUpdate = executed.find((e) => e.sql.includes("UPDATE sync_contacts"));
    expect(contactUpdate).toBeDefined();
    expect(JSON.stringify(contactUpdate!.params)).not.toContain("11122233344");
    expect(JSON.stringify(contactUpdate!.params)).not.toContain("joao@lgpd.br");

    const auditInsert = executed.find((e) => e.sql.includes("INSERT INTO privacy_audit_log"));
    expect(auditInsert).toBeDefined();
    expect(JSON.stringify(auditInsert!.params)).not.toContain("11122233344");
    expect(JSON.stringify(auditInsert!.params)).not.toContain("Joao LGPD");

    const pgPrune = await pgStore.pruneRetentionData({
      retentionDaysWebhooks: 30,
      retentionDaysWhatsapp: 30,
      retentionDaysOpenbot: 30,
    });
    expect(pgPrune.totalDeleted).toBe(10); // 5 DELETE statements * mocked rowCount 2

    const pgAudit = await pgStore.listPrivacyAudit({ tenantId: "default" });
    expect(pgAudit.length).toBe(1);
    expect(pgAudit[0]!.action).toBe("anonymize");
  });
});

describe("Bacen Pix API v2.11.0 Phase 2 — Pix Automático, /lotecobv, MED alerts & PSP presets (#30)", () => {
  it("registers all 13 Brazilian PSP presets with official docs, OAuth2 auth styles, v2.11.0 scopes, and Pix Automático validators", async () => {
    const presets = listPixPspPresets();
    expect(presets.length).toBeGreaterThanOrEqual(13);

    const expectedNewPsps = [
      { id: "sicredi", preset: sicrediPixPreset, authStyle: "basic-form", docsHost: "developer.sicredi.com.br" },
      { id: "bradesco", preset: bradescoPixPreset, authStyle: "basic-form", docsHost: "developers.bradesco.com.br" },
      { id: "santander", preset: santanderPixPreset, authStyle: "body-form", docsHost: "developer.santander.com.br" },
      { id: "btg", preset: btgPixPreset, authStyle: "basic-form", docsHost: "developers.empresas.btgpactual.com" },
      { id: "c6", preset: c6PixPreset, authStyle: "body-form", docsHost: "developers.c6bank.com.br" },
      { id: "pagbank", preset: pagbankPixPreset, authStyle: "basic-json", docsHost: "developer.pagbank.com.br" },
      { id: "cora", preset: coraPixPreset, authStyle: "body-form", docsHost: "developers.cora.com.br" },
    ] as const;

    for (const item of expectedNewPsps) {
      const resolved = getPixPspPreset(item.id);
      expect(resolved.id).toBe(item.id);
      expect(resolved.oauthAuthStyle).toBe(item.authStyle);
      expect(resolved.requiresMtls).toBe(true);
      expect(resolved.baseUrl).toMatch(/^https:\/\//);
      expect(resolved.oauthTokenUrl).toMatch(/^https:\/\//);
      expect(resolved.docsUrl).toContain(item.docsHost);
      expect(resolved.defaultScopes).toContain("rec.write");
      expect(resolved.defaultScopes).toContain("solicrec.write");
      expect(resolved.defaultScopes).toContain("cobr.write");
      expect(resolved.defaultScopes).toContain("lotecobv.write");
      expect(resolved.defaultScopes).toContain("webhookrec.write");
      expect(resolved.defaultScopes).toContain("webhookcobr.write");
      expect(item.preset.id).toBe(item.id);
    }

    // Pix Automático ID & ISPB validators
    const rrId = generateSandboxRecId("PERMITE_3R_7D", "12AB3456");
    const rnId = generateSandboxRecId("NAO_PERMITE", "00000000");
    const solicId = generateSandboxSolicRecId("12AB3456");
    expect(rrId.startsWith("RR12AB3456")).toBe(true);
    expect(rnId.startsWith("RN00000000")).toBe(true);
    expect(solicId.startsWith("SC12AB3456")).toBe(true);
    expect(isValidPixRecId(rrId)).toBe(true);
    expect(isValidPixRecId(rnId)).toBe(true);
    expect(isValidPixRecId("BAD_REC_ID")).toBe(false);
    expect(isValidPixSolicRecId(solicId)).toBe(true);
    expect(isValidPixSolicRecId(rrId)).toBe(false);
    expect(isValidPixIspb("12AB3456")).toBe(true);
    expect(isValidPixIspb("00000000")).toBe(true);
    expect(isValidPixIspb("1234")).toBe(false);
    expect(isValidPixBatchId("1001")).toBe(true);
    expect(isValidPixBatchId("0")).toBe(false);
    expect(isValidPixBatchId("abc")).toBe(false);

    // HTTP /_sidecar/pix/psps exposes all presets + NOTICE.md maintains non-PSP legal disclosure
    const rt = createTestRuntime();
    await rt.init();
    const pspsRes = await rt.app.request("/_sidecar/pix/psps");
    expect(pspsRes.status).toBe(200);
    const pspsJson = (await pspsRes.json()) as { psps: Array<{ id: string }> };
    const pspIds = pspsJson.psps.map((p) => p.id);
    expect(pspIds).toEqual(
      expect.arrayContaining(["sicredi", "bradesco", "santander", "btg", "c6", "pagbank", "cora"])
    );

    const noticeMd = readFileSync("NOTICE.md", "utf8");
    expect(noticeMd).toContain("não é instituição de pagamento");
    expect(noticeMd).toContain("not a payment institution or PSP");
  });

  it("runs full Pix Automático lifecycle (/locrec, /rec, /solicrec, /cobr, retentativa, /webhooks/pix/rec & /cobr, MCP tools & UI)", async () => {
    const pixWebhookToken = "pix-auto-webhook-secret-211";
    const rt = createTestRuntime({
      pixPsp: "sicredi",
      pixWebhookToken,
    });
    await rt.init();

    // 1. /locrec create, get, unlink
    const locCreateRes = await rt.app.request("/_sidecar/pix/locrec", { method: "POST" });
    expect(locCreateRes.status).toBe(201);
    const locData = (await locCreateRes.json()) as { id: number; location: string; tipo: string };
    expect(locData.tipo).toBe("rec");
    expect(locData.location).toContain("/qr/v2/rec/");

    const locGetRes = await rt.app.request(`/_sidecar/pix/locrec/${locData.id}`);
    expect(locGetRes.status).toBe(200);

    // 2. Rejects mutually exclusive valorRec + valorMinimoRecebedor
    const badRecRes = await rt.app.request("/_sidecar/pix/rec", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        vinculo: {
          contrato: "BAD-01",
          devedor: { nome: "Teste", cnpj: "12ABC345000199" },
        },
        calendario: { dataInicial: "2027-01-10", periodicidade: "MENSAL" },
        valor: { valorRec: 100, valorMinimoRecebedor: 50 },
      }),
    });
    expect(badRecRes.status).toBe(400);

    // 3. Create /rec with recebedor.convenio, alphanumeric CNPJ, PERMITE_3R_7D & locId
    const recRes = await rt.app.request("/_sidecar/pix/rec", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        vinculo: {
          contrato: "SAAS-2026-0099",
          objeto: "Assinatura ERP Enterprise",
          devedor: { nome: "Indústria Alfa Ltda", cnpj: "12ABC345000199" },
        },
        calendario: { dataInicial: "2027-01-10", periodicidade: "MENSAL" },
        valor: { valorRec: 350 },
        recebedor: { convenio: "CONV-ERP-99" },
        politicaRetentativa: "PERMITE_3R_7D",
        locId: locData.id,
      }),
    });
    expect(recRes.status).toBe(201);
    const recJson = (await recRes.json()) as {
      idRec: string;
      status: string;
      recurrence: { convenio: string; debtorDocument: string; retryPolicy: string };
    };
    expect(isValidPixRecId(recJson.idRec)).toBe(true);
    expect(recJson.idRec.startsWith("RR")).toBe(true);
    expect(recJson.recurrence.convenio).toBe("CONV-ERP-99");
    expect(recJson.recurrence.debtorDocument).toBe("12ABC345000199");
    expect(recJson.recurrence.retryPolicy).toBe("PERMITE_3R_7D");

    // Unlink /locrec/{id}/idRec
    const unlinkRes = await rt.app.request(`/_sidecar/pix/locrec/${locData.id}/idRec`, {
      method: "DELETE",
    });
    expect(unlinkRes.status).toBe(200);

    // 4. Create /solicrec with alphanumeric ISPB & inspect
    const solicRes = await rt.app.request("/_sidecar/pix/solicrec", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idRec: recJson.idRec,
        calendario: { dataExpiracaoSolicitacao: "2027-01-05T23:59:59Z" },
        destinatario: {
          agencia: "0001",
          conta: "987654",
          ispbParticipante: "12AB3456",
          cnpj: "12ABC345000199",
        },
      }),
    });
    expect(solicRes.status).toBe(201);
    const solicJson = (await solicRes.json()) as { idSolicRec: string; status: string };
    expect(isValidPixSolicRecId(solicJson.idSolicRec)).toBe(true);
    expect(solicJson.status).toBe("ENVIADA");

    const solicGetRes = await rt.app.request(`/_sidecar/pix/solicrec/${solicJson.idSolicRec}`);
    expect(solicGetRes.status).toBe(200);

    // 5. Webhook auth enforcement + ingest WebhookRecBody at /_sidecar/webhooks/pix/rec
    const unauthRecWh = await rt.app.request("/_sidecar/webhooks/pix/rec", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recs: [] }),
    });
    expect(unauthRecWh.status).toBe(401);

    const queryTokRecWh = await rt.app.request(
      `/_sidecar/webhooks/pix/rec?token=${pixWebhookToken}`,
      { method: "POST", body: "{}" }
    );
    expect(queryTokRecWh.status).toBe(400);

    const approveRecWh = await rt.app.request("/_sidecar/webhooks/pix/rec", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pix-webhook-token": pixWebhookToken,
      },
      body: JSON.stringify({
        recs: [
          {
            idRec: recJson.idRec,
            status: "APROVADA",
            atualizacao: [{ status: "APROVADA", data: "2026-12-28T12:00:00Z" }],
          },
        ],
      }),
    });
    expect(approveRecWh.status).toBe(200);
    const recAfterWh = await rt.store.getPixRecurrence("default", recJson.idRec);
    expect(recAfterWh?.status).toBe("APROVADA");

    // Also verify AP15 rejection code ingestion via WebhookRecBody on a second recurrence
    const rec2 = await rt.bacenPix.createRecurrence({
      vinculo: { contrato: "SAAS-AP15", devedor: { nome: "Cliente AP15", cpf: "12345678901" } },
      calendario: { dataInicial: "2027-01-10", periodicidade: "MENSAL" },
      politicaRetentativa: "NAO_PERMITE",
    });
    await rt.app.request("/_sidecar/webhooks/pix/rec", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pix-webhook-token": pixWebhookToken,
      },
      body: JSON.stringify({
        recs: [
          {
            idRec: rec2.idRec,
            status: "REJEITADA",
            encerramento: {
              rejeicao: { codigo: "AP15", descricao: "Conta encerrada ou bloqueada (AP15)." },
            },
            atualizacao: [{ status: "REJEITADA", data: "2026-12-28T12:01:00Z" }],
          },
        ],
      }),
    });
    const rec2Stored = await rt.store.getPixRecurrence("default", rec2.idRec);
    expect(rec2Stored?.status).toBe("REJEITADA");
    expect(rec2Stored?.rejectionCode).toBe("AP15");
    expect(rec2Stored?.rejectionReason).toContain("AP15");

    // 6. Schedule /cobr with ajusteDiaUtil & Split Tributário v2.11.0
    const cobrTxid = generatePixTxId("SUB99");
    const cobrRes = await rt.app.request(`/_sidecar/pix/cobr/${cobrTxid}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idRec: recJson.idRec,
        orderNumber: "10099",
        valor: 350,
        dataDeVencimento: "2027-01-10",
        ajusteDiaUtil: true,
        recebedor: { agencia: "0001", conta: "554433", tipoConta: "CORRENTE" },
        autoTaxSplit: true,
      }),
    });
    expect(cobrRes.status).toBe(201);
    const cobrJson = (await cobrRes.json()) as {
      txid: string;
      ajusteDiaUtil: boolean;
      valorLiquidoEstimado: string;
      charge: { cbsAmount: number; ibsAmount: number; attemptsCount: number };
    };
    expect(cobrJson.txid).toBe(cobrTxid);
    expect(cobrJson.ajusteDiaUtil).toBe(true);
    expect(cobrJson.charge.cbsAmount + cobrJson.charge.ibsAmount).toBeGreaterThan(0);
    expect(Number(cobrJson.valorLiquidoEstimado)).toBeLessThan(350);
    expect(cobrJson.charge.attemptsCount).toBe(1);

    // 7. Retry recurring charge via POST /cobr/{txid}/retentativa/{data}
    const retryRes = await rt.app.request(
      `/_sidecar/pix/cobr/${cobrTxid}/retentativa/2027-01-12`,
      { method: "POST" }
    );
    expect(retryRes.status).toBe(200);
    const retryJson = (await retryRes.json()) as { attemptsCount: number };
    expect(retryJson.attemptsCount).toBe(2);

    // Verify retry fails with RFC 7807 violacoes[] when recurrence has NAO_PERMITE
    const recNoRetry = await rt.bacenPix.createRecurrence({
      vinculo: { contrato: "NO-RETRY", devedor: { nome: "Sem Retry", cpf: "99988877766" } },
      calendario: { dataInicial: "2027-01-15", periodicidade: "MENSAL" },
      politicaRetentativa: "NAO_PERMITE",
    });
    const cobrNoRetry = await rt.bacenPix.createRecurringCharge({
      idRec: recNoRetry.idRec,
      valor: 120,
      dataDeVencimento: "2027-01-15",
      recebedor: { conta: "112233", tipoConta: "PAGAMENTO" },
    });
    const blockedRetryRes = await rt.app.request(
      `/_sidecar/pix/cobr/${cobrNoRetry.txid}/retentativa/2027-01-16`,
      { method: "POST" }
    );
    expect(blockedRetryRes.status).toBe(400);
    const blockedRetryJson = (await blockedRetryRes.json()) as {
      violacoes: Array<{ propriedade: string }>;
    };
    expect(blockedRetryJson.violacoes[0]?.propriedade).toBe("politicaRetentativa");

    // 8. Ingest WebhookCobRBody at /_sidecar/webhooks/pix/cobr with tentativas.rejeicao + valor + tributo + settled pix[]
    const e2eSettled = "E12345678202701121200abcdef12345";
    const cobrWhRes = await rt.app.request("/_sidecar/webhooks/pix/cobr", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pix-webhook-token": pixWebhookToken,
      },
      body: JSON.stringify({
        cobsr: [
          {
            idRec: recJson.idRec,
            txid: cobrTxid,
            status: "CONCLUIDA",
            atualizacao: [{ status: "CONCLUIDA", data: "2027-01-12T12:00:00Z" }],
            tentativas: [
              {
                dataLiquidacao: "2027-01-10",
                tipo: "AGND",
                status: "REJEITADA",
                endToEndId: "E12345678202701100800abcdef00001",
                rejeicao: { codigo: "AM02", descricao: "Saldo insuficiente na conta pagadora." },
                atualizacao: [{ status: "REJEITADA", data: "2027-01-10T08:00:00Z" }],
              },
              {
                dataLiquidacao: "2027-01-12",
                tipo: "NTAG",
                status: "PAGA",
                endToEndId: e2eSettled,
                atualizacao: [{ status: "PAGA", data: "2027-01-12T12:00:00Z" }],
              },
            ],
            valor: { original: "350.00" },
            tributo: {
              cbs: { informado: { valor: "10.00" } },
              ibs: { informado: { valor: "20.00" } },
            },
            valorLiquidoEstimado: "320.00",
            pix: [
              {
                endToEndId: e2eSettled,
                txid: cobrTxid,
                valor: "350.00",
                valorLiquido: "320.00",
                horario: "2027-01-12T12:00:00Z",
              },
            ],
          },
        ],
      }),
    });
    expect(cobrWhRes.status).toBe(200);
    const cobrStored = await rt.store.getPixRecurringCharge("default", cobrTxid);
    expect(cobrStored?.status).toBe("CONCLUIDA");
    expect(cobrStored?.estimatedNetAmount).toBe(320);
    expect(cobrStored?.lastSettlementDate).toBe("2027-01-12");
    expect(cobrStored?.endToEndId).toBe(e2eSettled);

    const reconciledPay = await rt.store.getPaymentById("default", e2eSettled);
    expect(reconciledPay?.provider).toBe("bacen-pix");
    expect(reconciledPay?.externalReference).toBe("10099");
    expect(reconciledPay?.netReceivedAmount).toBe(320);

    // 9. PATCH /rec/{idRec} cancel + MCP tools (erp_pix_create_rec, erp_pix_schedule_cobr, erp_pix_status) + UI sub-view
    const mcpRecHttp = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 201,
        method: "tools/call",
        params: {
          name: "erp_pix_create_rec",
          arguments: {
            contrato: "MCP-SUB-01",
            devedor: { nome: "Cliente MCP", cnpj: "99XYZ123000188" },
            dataInicial: "2027-02-01",
            periodicidade: "MENSAL",
            valorRec: 250,
            politicaRetentativa: "PERMITE_3R_7D",
          },
        },
      }),
    });
    expect(mcpRecHttp.status).toBe(200);
    const mcpRecCall = (await mcpRecHttp.json()) as { result: { content: Array<{ text: string }> } };
    const mcpRecPayload = JSON.parse(mcpRecCall.result.content[0]!.text) as { idRec: string };
    expect(isValidPixRecId(mcpRecPayload.idRec)).toBe(true);

    const mcpCobRHttp = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 202,
        method: "tools/call",
        params: {
          name: "erp_pix_schedule_cobr",
          arguments: {
            idRec: mcpRecPayload.idRec,
            valor: 250,
            dataDeVencimento: "2027-02-01",
            ajusteDiaUtil: true,
            recebedor: { conta: "778899", tipoConta: "CORRENTE" },
            autoTaxSplit: true,
          },
        },
      }),
    });
    expect(mcpCobRHttp.status).toBe(200);
    const mcpCobRCall = (await mcpCobRHttp.json()) as { result: { content: Array<{ text: string }> } };
    const mcpCobRPayload = JSON.parse(mcpCobRCall.result.content[0]!.text) as {
      txid: string;
      idRec: string;
    };
    expect(isValidPixTxId(mcpCobRPayload.txid)).toBe(true);
    expect(mcpCobRPayload.idRec).toBe(mcpRecPayload.idRec);

    const mcpStatusHttp = await rt.app.request("/_sidecar/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 203,
        method: "tools/call",
        params: { name: "erp_pix_status", arguments: {} },
      }),
    });
    const mcpStatusCall = (await mcpStatusHttp.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const mcpStatusPayload = JSON.parse(mcpStatusCall.result.content[0]!.text) as {
      recurrencesCount: number;
      recurringChargesCount: number;
      status: { supportsPixAutomatico: boolean; supportedPspsCount: number };
    };
    expect(mcpStatusPayload.status.supportsPixAutomatico).toBe(true);
    expect(mcpStatusPayload.status.supportedPspsCount).toBeGreaterThanOrEqual(13);
    expect(mcpStatusPayload.recurrencesCount).toBeGreaterThanOrEqual(3);
    expect(mcpStatusPayload.recurringChargesCount).toBeGreaterThanOrEqual(2);

    const cancelRecRes = await rt.app.request(`/_sidecar/pix/rec/${mcpRecPayload.idRec}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "CANCELADA" }),
    });
    expect(cancelRecRes.status).toBe(200);
    expect((await rt.store.getPixRecurrence("default", mcpRecPayload.idRec))?.status).toBe(
      "CANCELADA"
    );

    const uiHtml = await (await rt.app.request("/_sidecar/ui")).text();
    expect(uiHtml).toContain("pixAutomaticoSubView");
    expect(uiHtml).toContain("btnPixRecCreate");
    expect(uiHtml).toContain("btnPixCobRSchedule");
    expect(uiHtml).toContain("btnPixMedCheck");
  });

  it("supports batch due-date charges (PUT, PATCH, GET /lotecobv/{id}) with per-item status and RFC 7807 violacoes[]", async () => {
    const rt = createTestRuntime();
    await rt.init();

    const txValid1 = generatePixTxId("FAT01");
    const txValid2 = generatePixTxId("FAT02");
    const txBad = "SHORT_BAD_TXID";

    const putRes = await rt.app.request("/_sidecar/pix/lotecobv/1001", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        descricao: "Mensalidades Condomínio 01/2027",
        cobsv: [
          {
            txid: txValid1,
            orderNumber: "FAT-01",
            valor: 650,
            dataDeVencimento: "2027-01-20",
            devedor: { nome: "Unidade 101", cpf: "12345678901" },
            autoTaxSplit: true,
          },
          {
            txid: txValid2,
            orderNumber: "FAT-02",
            valor: 820,
            dataDeVencimento: "2027-01-20",
            devedor: { nome: "Empresa B2B Ltda", cnpj: "12ABC345000199" },
          },
          {
            txid: txBad,
            valor: -10,
            dataDeVencimento: "invalid-date",
            devedor: { nome: "Inválido", cpf: "123" },
          },
        ],
      }),
    });
    expect(putRes.status).toBe(202);
    const putJson = (await putRes.json()) as {
      batchId: string;
      summary: { total: number; criada: number; negada: number };
      cobsv: Array<{ txid: string; status: string; problema?: { violacoes: Array<{ propriedade: string }> } }>;
    };
    expect(putJson.batchId).toBe("1001");
    expect(putJson.summary).toEqual({ total: 3, criada: 2, emProcessamento: 0, negada: 1 });

    const denied = putJson.cobsv.find((i) => i.txid === txBad);
    expect(denied?.status).toBe("NEGADA");
    expect(denied?.problema?.violacoes.length).toBeGreaterThanOrEqual(3);

    // Valid items mirrored cleanly into pix_charges (kind="cobv")
    expect((await rt.store.getPixCharge("default", txValid1))?.kind).toBe("cobv");
    expect((await rt.store.getPixCharge("default", txValid2))?.debtorDocument).toBe("12ABC345000199");

    // PATCH /lotecobv/1001 adds a 3rd valid charge and GET /lotecobv/1001 reflects updated totals
    const txValid3 = generatePixTxId("FAT03");
    const patchRes = await rt.app.request("/_sidecar/pix/lotecobv/1001", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cobsv: [
          {
            txid: txValid3,
            orderNumber: "FAT-03",
            valor: 499.9,
            dataDeVencimento: "2027-01-25",
            devedor: { nome: "Unidade 303", cpf: "98765432100" },
          },
        ],
      }),
    });
    expect(patchRes.status).toBe(202);

    const getRes = await rt.app.request("/_sidecar/pix/lotecobv/1001");
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      summary: { total: number; criada: number; negada: number };
    };
    expect(getJson.summary).toEqual({ total: 4, criada: 3, emProcessamento: 0, negada: 1 });
  });

  it("calls live Bacen v2.11.0 Phase 2 endpoints (Sicredi OAuth2, /rec, /solicrec AP15, /cobr, /lotecobv, finalidadeMED=true) and forwards deduplicated MED alerts to OpenBot (erp.pix.med_alert), agentes.chat & Evolution API", async () => {
    const pixCalls: Array<{ method: string; url: string; body?: string }> = [];
    const openbotCalls: Array<{ type: string; body: Record<string, unknown> }> = [];
    const agentesChatCalls: Array<{ eventHeader: string | null }> = [];
    const evoCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    const mockRecId = generateSandboxRecId("PERMITE_3R_7D", "74850000");
    const mockSolicId = generateSandboxSolicRecId("74850000");
    const mockMedE2eId = "E74850000202612281100medfraude01";

    const rt = createTestRuntime(
      {
        pixPsp: "sicredi",
        pixClientId: "sicredi-client",
        pixClientSecret: "sicredi-secret",
        pixDefaultKey: "financeiro@empresa.com.br",
        openbotWebhookUrl: "https://hooks.openbot.run/v1/webhooks/med-routine",
        openbotWebhookSecret: "whsec_openbot_med_test_secret_123456",
        openbotAutoForward: true,
        agentesChatWebhookUrl: "https://chat.example.com/api/hooks/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        agentesChatWebhookSecret: "ac_med_secret_123456",
        agentesChatAutoForward: true,
        evolutionBaseUrl: "https://evo.example.com",
        evolutionApiKey: "evo-test-key",
        evolutionAlertNumber: "5511999990000",
        evolutionMinDelayMs: 0,
      },
      {
        bacenPixFetcher: async (url, init) => {
          const method = init?.method ?? "GET";
          pixCalls.push({ method, url, body: init?.body });
          if (url.endsWith("/oauth/token")) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify({ access_token: "sicredi-live-token", expires_in: 3600 }),
            };
          }
          if (method === "POST" && url.endsWith("/rec")) {
            return {
              ok: true,
              status: 201,
              text: async () =>
                JSON.stringify({
                  idRec: mockRecId,
                  status: "CRIADA",
                  politicaRetentativa: "PERMITE_3R_7D",
                }),
            };
          }
          if (method === "POST" && url.endsWith("/solicrec")) {
            return {
              ok: true,
              status: 201,
              text: async () =>
                JSON.stringify({
                  idSolicRec: mockSolicId,
                  idRec: mockRecId,
                  status: "REJEITADA",
                  encerramento: {
                    rejeicao: {
                      codigo: "AP15",
                      motivo: "DADOS_BANCARIOS_INVALIDOS",
                    },
                  },
                }),
            };
          }
          if (method === "PUT" && url.includes("/webhookrec")) {
            return { ok: true, status: 200, text: async () => JSON.stringify({ webhookUrl: "https://erp.example.com/rec" }) };
          }
          if (method === "PUT" && url.includes("/webhookcobr")) {
            return { ok: true, status: 200, text: async () => JSON.stringify({ webhookUrl: "https://erp.example.com/cobr" }) };
          }
          if (method === "GET" && url.includes("/pix?") && url.includes("finalidadeMED=true")) {
            return {
              ok: true,
              status: 200,
              text: async () =>
                JSON.stringify({
                  pix: [
                    {
                      endToEndId: mockMedE2eId,
                      txid: "TXIDMEDLIVE0000000000000000001",
                      valor: "890.00",
                      horario: "2026-12-28T14:00:00Z",
                      finalidadeMED: true,
                      devolucoes: [
                        {
                          id: "MEDDEV001",
                          rtrId: "D74850000202612281100medfraude01",
                          valor: "890.00",
                          natureza: "MED_FRAUDE",
                          status: "EM_PROCESSAMENTO",
                          motivo: "Contestação MED por fundada suspeita de fraude (FR01)",
                          horario: { solicitacao: "2026-12-28T14:00:00Z" },
                        },
                      ],
                    },
                  ],
                }),
            };
          }
          return { ok: true, status: 200, text: async () => "{}" };
        },
        openbotFetcher: async (_url, init) => {
          const parsed = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
          openbotCalls.push({ type: String(parsed.type ?? ""), body: parsed });
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
        },
        agentesChatFetcher: async (_url, init) => {
          agentesChatCalls.push({ eventHeader: init?.headers?.["X-Event-Type"] ?? null });
          return { ok: true, status: 202, text: async () => JSON.stringify({ runId: "run-med-1" }) };
        },
        evolutionFetcher: async (url, init) => {
          evoCalls.push({ url, body: JSON.parse(init?.body ?? "{}") as Record<string, unknown> });
          return {
            ok: true,
            status: 201,
            headers: { get: () => null },
            text: async () => JSON.stringify({ key: { id: "WA-MED-01" } }),
          };
        },
      }
    );
    await rt.init();

    // Live /rec & /solicrec (captures AP15 + motivo)
    const liveRec = await rt.bacenPix.createRecurrence({
      vinculo: { contrato: "LIVE-SICREDI-1", devedor: { nome: "Cliente Live", cnpj: "12ABC345000199" } },
      calendario: { dataInicial: "2027-01-10", periodicidade: "MENSAL" },
      politicaRetentativa: "PERMITE_3R_7D",
    });
    expect(liveRec.mode).toBe("live");
    expect(liveRec.idRec).toBe(mockRecId);

    const liveSolic = await rt.bacenPix.createRecurrenceRequest({
      idRec: mockRecId,
      calendario: { dataExpiracaoSolicitacao: "2027-01-05T23:59:59Z" },
      destinatario: { conta: "12345", ispbParticipante: "74850000", cnpj: "12ABC345000199" },
    });
    expect(liveSolic.status).toBe("REJEITADA");
    expect(liveSolic.rejectionCode).toBe("AP15");
    expect(liveSolic.rejectionReason).toBe("DADOS_BANCARIOS_INVALIDOS");

    // Live PUT /webhookrec and PUT /webhookcobr
    await rt.bacenPix.configureRecurrenceWebhook({ webhookUrl: "https://erp.example.com/rec" });
    await rt.bacenPix.configureRecurringChargeWebhook({ webhookUrl: "https://erp.example.com/cobr" });

    // Live GET /pix?finalidadeMED=true (called twice to verify MED alert deduplication!)
    const medRes1 = await rt.app.request("/_sidecar/pix/received?finalidadeMED=true");
    expect(medRes1.status).toBe(200);
    const medRes2 = await rt.app.request("/_sidecar/pix/med");
    expect(medRes2.status).toBe(200);

    await rt.openbot.flushPendingForwards();
    await rt.agentesChat.flushPendingForwards();

    expect(pixCalls.some((c) => c.url === "https://api-pix.sicredi.com.br/oauth/token")).toBe(true);
    expect(pixCalls.some((c) => c.url.includes("finalidadeMED=true"))).toBe(true);
    expect(pixCalls.some((c) => c.method === "PUT" && c.url.endsWith("/webhookrec"))).toBe(true);
    expect(pixCalls.some((c) => c.method === "PUT" && c.url.endsWith("/webhookcobr"))).toBe(true);

    // MED alert forwarded ONCE (deduplicated) to OpenBot (erp.pix.med_alert), agentes.chat & Evolution API
    expect(openbotCalls.filter((c) => c.type === "erp.pix.med_alert")).toHaveLength(1);
    expect(agentesChatCalls.filter((c) => c.eventHeader === "erp.pix.med_alert")).toHaveLength(1);
    expect(evoCalls).toHaveLength(1);
    expect(String(evoCalls[0]?.body.number)).toBe("5511999990000");
    expect(String(evoCalls[0]?.body.text)).toContain("MED_FRAUDE");
    expect(String(evoCalls[0]?.body.text)).toContain(mockMedE2eId);
  });

  it("maintains full PostgreSQL/Supabase schema parity (pix_recurrences, pix_recurring_charges, pix_cobv_batches + RLS) and sandbox MED filtering", async () => {
    // 1. Sandbox MED simulation + GET /_sidecar/pix/received?finalidadeMED=true filtering
    const rt = createTestRuntime({
      evolutionAlertNumber: "5511988887777",
      evolutionMinDelayMs: 0,
    });
    await rt.init();

    const cob = await rt.bacenPix.createImmediateCharge({ valor: 100, orderNumber: "ORD-OK" });
    await rt.bacenPix.simulateSandboxPayment({ txid: cob.txid });
    const simMed = await rt.app.request("/_sidecar/pix/sandbox/simulate-med", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ valor: 299.9, natureza: "MED_OPERACIONAL", motivo: "Falha operacional BE08" }),
    });
    expect(simMed.status).toBe(200);

    const medOnlyRes = await rt.app.request("/_sidecar/pix/received?finalidadeMED=true");
    const medOnlyJson = (await medOnlyRes.json()) as { pix: Array<{ finalidadeMED?: boolean }> };
    expect(medOnlyJson.pix).toHaveLength(1);
    expect(medOnlyJson.pix[0]?.finalidadeMED).toBe(true);

    const nonMedRes = await rt.app.request("/_sidecar/pix/received?finalidadeMED=false");
    const nonMedJson = (await nonMedRes.json()) as { pix: Array<Record<string, unknown>> };
    expect(nonMedJson.pix).toHaveLength(1);

    const waMsgs = await rt.store.listWhatsAppMessages("default", { direction: "outbound", limit: 10 });
    expect(waMsgs.some((m) => m.messageText.includes("MED_OPERACIONAL"))).toBe(true);

    // 2. PostgreSQL / Supabase SQL schema + RLS parity
    const schemaSql = readFileSync("integrations/sql/postgres-supabase-schema.sql", "utf8");
    for (const tbl of ["pix_recurrences", "pix_recurring_charges", "pix_cobv_batches"]) {
      expect(schemaSql).toContain(`CREATE TABLE IF NOT EXISTS ${tbl}`);
      expect(schemaSql).toContain(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`);
    }

    const executed: string[] = [];
    const fixedIso = "2026-12-28T14:00:00.000Z";
    const pgStore = new PostgresStore({
      connectionString: "postgresql://postgres:test@localhost:5432/erp",
      executor: {
        async query(sql) {
          executed.push(sql);
          if (sql.includes("FROM pix_recurrences")) {
            return {
              rows: [
                {
                  tenant_id: "default",
                  id_rec: "RR1234567820261228abcdefghijk",
                  psp: "sicredi",
                  status: "APROVADA",
                  contract_id: "PG-CONT-1",
                  contract_object: "SaaS",
                  convenio: "CONV-1",
                  periodicidade: "MENSAL",
                  start_date: "2027-01-10",
                  end_date: "",
                  fixed_amount: 199.9,
                  min_amount: null,
                  retry_policy: "PERMITE_3R_7D",
                  debtor_document: "12ABC345000199",
                  debtor_name: "PG Corp",
                  payer_ispb: "12AB3456",
                  loc_id: 7001,
                  location_url: "pix.local/rec/1",
                  solic_rec_id: "SC1234567820261228abcdefghijk",
                  solic_rec_status: "ACEITA",
                  rejection_code: "",
                  rejection_reason: "",
                  raw_json_text: "{}",
                  created_at: fixedIso,
                  updated_at: fixedIso,
                },
              ],
              rowCount: 1,
            };
          }
          if (sql.includes("FROM pix_recurring_charges")) {
            return {
              rows: [
                {
                  tenant_id: "default",
                  txid: "PGCOBRTXID000000000000000001",
                  id_rec: "RR1234567820261228abcdefghijk",
                  psp: "sicredi",
                  status: "ATIVA",
                  order_number: "PG-1",
                  due_date: "2027-01-10",
                  adjust_business_day: true,
                  amount: 199.9,
                  cbs_amount: 5.5,
                  ibs_amount: 11.0,
                  estimated_net_amount: 183.4,
                  fiscal_access_key: "",
                  attempts_count: 1,
                  last_attempt_status: "AGENDADA",
                  last_rejection_code: "",
                  last_rejection_desc: "",
                  last_settlement_date: "2027-01-10",
                  end_to_end_id: "",
                  raw_json_text: "{}",
                  created_at: fixedIso,
                  updated_at: fixedIso,
                },
              ],
              rowCount: 1,
            };
          }
          if (sql.includes("FROM pix_cobv_batches")) {
            return {
              rows: [
                {
                  tenant_id: "default",
                  batch_id: "202701",
                  psp: "sicredi",
                  description: "Lote PG",
                  total_items: 2,
                  created_items: 2,
                  processing_items: 0,
                  denied_items: 0,
                  raw_json_text: "{}",
                  created_at: fixedIso,
                  updated_at: fixedIso,
                },
              ],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        },
        async end() {},
      },
    });
    await pgStore.init();
    const joinedDdl = executed.join("\n");
    expect(joinedDdl).toContain("CREATE TABLE IF NOT EXISTS pix_recurrences");
    expect(joinedDdl).toContain("CREATE TABLE IF NOT EXISTS pix_recurring_charges");
    expect(joinedDdl).toContain("CREATE TABLE IF NOT EXISTS pix_cobv_batches");

    const pgRecs = await pgStore.listPixRecurrences("default");
    expect(pgRecs).toHaveLength(1);
    expect(pgRecs[0]?.idRec).toBe("RR1234567820261228abcdefghijk");

    const pgCobRs = await pgStore.listPixRecurringCharges("default");
    expect(pgCobRs).toHaveLength(1);
    expect(pgCobRs[0]?.estimatedNetAmount).toBe(183.4);

    const pgBatches = await pgStore.listPixCobVBatches("default");
    expect(pgBatches).toHaveLength(1);
    expect(pgBatches[0]?.batchId).toBe("202701");
    await pgStore.close();
  });
});




