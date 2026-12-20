import { afterEach, describe, expect, it } from "vitest";
import {
  blingV3Preset,
  createSidecarApp,
  decryptSecret,
  encryptSecret,
  getProviderPreset,
  listProviderPresets,
  loadConfig,
  registerProviderPreset,
  signBlingWebhook,
  verifyBlingWebhookSignature,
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
      rateLimitRps: 50, // Fast pacing for test suite speed
      sandboxRateLimitRps: 100,
      cacheGetTtlSeconds: 60,
      ...overrides,
    }
  );
  const rt = createSidecarApp(config, deps);
  runtimes.push(rt);
  return rt;
}

afterEach(() => {
  while (runtimes.length > 0) {
    runtimes.pop()?.close();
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

    // Bootstrap initial token in sandbox
    const firstToken = await rt.oauth.getValidAccessToken("loja-a");
    expect(firstToken).toMatch(/^sbx_access_/);

    // Force token expiration in DB
    const stored = rt.store.getToken("loja-a")!;
    rt.store.saveToken({ ...stored, expiresAt: Date.now() - 5000 });

    // Fire 20 concurrent calls requiring valid access tokens simultaneously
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

    const res1 = await rt.app.request("/v3/produtos");
    expect(res1.status).toBe(200);
    expect(res1.headers.get("x-sidecar-cache")).toBe("MISS");

    const res2 = await rt.app.request("/v3/produtos");
    expect(res2.status).toBe(200);
    expect(res2.headers.get("x-sidecar-cache")).toBe("HIT");

    // Revoke access token in sandbox and bypass cache -> proxy must refresh once on 401 & succeed!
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

    for (let i = 0; i < 3; i++) {
      const r = await rt.app.request("/v3/produtos", {
        headers: { "x-bypass-cache": "true" },
      });
      expect(r.status).toBe(400);
    }

    // 4th request must be stopped locally by circuit breaker (503) before reaching Bling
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

    // 1. Run full SQL/BI sync
    const syncRes = await rt.app.request("/_sidecar/sync/run", { method: "POST" });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      synced: { products: number; orders: number; contacts: number; invoices: number };
    };
    expect(syncJson.synced.products).toBe(4);
    expect(syncJson.synced.orders).toBe(2);
    expect(syncJson.synced.invoices).toBe(1);

    // 2. Check BI summary & low stock
    const biRes = await rt.app.request("/_sidecar/bi/summary");
    expect(biRes.status).toBe(200);
    const biJson = (await biRes.json()) as { revenueTotal: number; lowStockCount: number };
    expect(biJson.revenueTotal).toBeGreaterThan(1000);
    expect(biJson.lowStockCount).toBe(2);

    // 3. Check Pós-Venda Assist endpoint (WhatsApp / n8n / AI Agent ready)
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

    // 4. Prime GET /v3/produtos cache
    const cached1 = await rt.app.request("/v3/produtos");
    expect(cached1.headers.get("x-sidecar-cache")).toBe("MISS");
    const cached2 = await rt.app.request("/v3/produtos");
    expect(cached2.headers.get("x-sidecar-cache")).toBe("HIT");

    // 5. Reject unsigned webhook with 401
    const badHook = await rt.app.request("/_sidecar/webhooks/bling", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "stock.changed" }),
    });
    expect(badHook.status).toBe(401);

    // 6. Emit signed stock.changed webhook reducing product 1001 stock from 14 -> 1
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

    // 7. Duplicate webhook with same eventId must be deduplicated cleanly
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

    // 8. Verify real-time stock mirror updated to 1 via Assist lookup
    const stockRes = await rt.app.request("/_sidecar/assist/product-stock?query=cafeteira");
    const stockJson = (await stockRes.json()) as {
      products: Array<{ availableStock: number }>;
    };
    expect(stockJson.products[0]?.availableStock).toBe(1);

    // 9. Replay DLQ entry now that downstream n8n recovered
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

describe("Automated Bling v3 Homologation & Admin Auth", () => {
  it("completes the 5-step chained x-bling-homologacao flow", async () => {
    const rt = createTestRuntime();
    const res = await rt.app.request("/_sidecar/homologate/run", { method: "POST" });
    expect(res.status).toBe(200);

    const report = (await res.json()) as { success: boolean; steps: unknown[] };
    expect(report.success).toBe(true);
    expect(report.steps.length).toBe(5);
  });

  it("enforces SIDECAR_ADMIN_KEY on control routes while keeping /_sidecar/health public", async () => {
    const rt = createTestRuntime({ adminKey: "secret-admin-key" });

    const health = await rt.app.request("/_sidecar/health");
    expect(health.status).toBe(200);

    const unauthorized = await rt.app.request("/_sidecar/metrics");
    expect(unauthorized.status).toBe(401);

    const authorized = await rt.app.request("/_sidecar/metrics", {
      headers: { "x-sidecar-key": "secret-admin-key" },
    });
    expect(authorized.status).toBe(200);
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
