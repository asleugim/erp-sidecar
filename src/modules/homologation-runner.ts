import type { BlingGatewayProxy } from "../core/proxy.js";

export interface HomologationStepResult {
  step: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  attempts: number;
  receivedHash: string | null;
}

export interface HomologationReport {
  success: boolean;
  tenantId: string;
  totalDurationMs: number;
  maxStepGapMs: number;
  withinOfficialTimeLimits: boolean; // <= 10s total and <= 2s per step per developer.bling.com.br/homologacao
  tokenRefreshTriggered: boolean;
  steps: HomologationStepResult[];
  warnings?: string[];
  error?: string;
}

export interface HomologationRunOptions {
  /** Configured per-tenant RPS; values < 1 risk violating Bling's 2s inter-step SLA. */
  rateLimitRps?: number;
}

/**
 * Automates the official Bling API v3 public app homologation chain:
 *   1. GET    /homologacao/produtos
 *   2. POST   /homologacao/produtos               (forwards x-bling-homologacao)
 *   3. PUT    /homologacao/produtos/:id           (updates nome/descricao -> "Copo", forwards hash;
 *                                                  automatically refreshes token on intentional 401!)
 *   4. PATCH  /homologacao/produtos/:id/situacoes (situacao: "I", forwards hash)
 *   5. DELETE /homologacao/produtos/:id           (forwards hash)
 */
export async function runHomologationFlow(
  proxy: BlingGatewayProxy,
  tenantId = "default",
  options: HomologationRunOptions = {}
): Promise<HomologationReport> {
  const steps: HomologationStepResult[] = [];
  const warnings: string[] = [];
  if (options.rateLimitRps !== undefined && options.rateLimitRps < 1) {
    warnings.push(
      `RATE_LIMIT_RPS=${options.rateLimitRps} is below 1 req/s and may exceed Bling's strict 2-second inter-step homologation SLA. Pause background syncs and use RATE_LIMIT_RPS >= 2 during homologation.`
    );
  }
  const flowStartedAt = Date.now();
  let lastCompletedAt = flowStartedAt;
  let maxStepGapMs = 0;
  let tokenRefreshTriggered = false;

  const recordTiming = (stepStart: number, attempts: number): number => {
    const now = Date.now();
    const gap = stepStart - lastCompletedAt;
    if (gap > maxStepGapMs) maxStepGapMs = gap;
    lastCompletedAt = now;
    if (attempts > 1) tokenRefreshTriggered = true;
    return now - stepStart;
  };

  try {
    // 1. GET initial sample payload + initial x-bling-homologacao hash
    const t1 = Date.now();
    const step1 = await proxy.forward({
      tenantId,
      method: "GET",
      pathWithQuery: "/homologacao/produtos",
      bypassCache: true,
    });
    const d1 = recordTiming(t1, step1.attempts);
    const hash1 = step1.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: "1. Fetch sample product",
      method: "GET",
      path: "/homologacao/produtos",
      status: step1.status,
      durationMs: d1,
      attempts: step1.attempts,
      receivedHash: hash1,
    });
    if (step1.status < 200 || step1.status >= 300 || !hash1) {
      throw new Error(`Step 1 failed (HTTP ${step1.status}, hash=${String(hash1)})`);
    }

    const parsed1 = JSON.parse(step1.body) as { data?: Record<string, unknown> };
    const sampleData = parsed1.data ?? {};

    // 2. POST product using exact sample data + hash1
    const t2 = Date.now();
    const step2 = await proxy.forward({
      tenantId,
      method: "POST",
      pathWithQuery: "/homologacao/produtos",
      headers: {
        "content-type": "application/json",
        "x-bling-homologacao": hash1,
      },
      body: JSON.stringify(sampleData),
    });
    const d2 = recordTiming(t2, step2.attempts);
    const hash2 = step2.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: "2. Create homologation product",
      method: "POST",
      path: "/homologacao/produtos",
      status: step2.status,
      durationMs: d2,
      attempts: step2.attempts,
      receivedHash: hash2,
    });
    if (step2.status < 200 || step2.status >= 300 || !hash2) {
      throw new Error(`Step 2 failed (HTTP ${step2.status})`);
    }

    const parsed2 = JSON.parse(step2.body) as { data?: { id?: number } };
    const productId = parsed2.data?.id;
    if (!productId) {
      throw new Error("Step 2 did not return created product id.");
    }

    // 3. PUT updated product ("Copo"): dynamically matches `nome` (OpenAPI 3.0) or `descricao` (legacy docs)
    const updatedPayload: Record<string, unknown> = { ...sampleData };
    if ("descricao" in sampleData && !("nome" in sampleData)) {
      updatedPayload.descricao = "Copo";
    } else {
      updatedPayload.nome = "Copo";
    }

    const t3 = Date.now();
    const step3 = await proxy.forward({
      tenantId,
      method: "PUT",
      pathWithQuery: `/homologacao/produtos/${productId}`,
      headers: {
        "content-type": "application/json",
        "x-bling-homologacao": hash2,
      },
      body: JSON.stringify(updatedPayload),
    });
    const d3 = recordTiming(t3, step3.attempts);
    const hash3 = step3.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: '3. Update product to "Copo" (handles mid-flow 401 refresh)',
      method: "PUT",
      path: `/homologacao/produtos/${productId}`,
      status: step3.status,
      durationMs: d3,
      attempts: step3.attempts,
      receivedHash: hash3,
    });
    if (step3.status < 200 || step3.status >= 300 || !hash3) {
      throw new Error(`Step 3 failed (HTTP ${step3.status})`);
    }

    // 4. PATCH product status to Inactive ("I")
    const t4 = Date.now();
    const step4 = await proxy.forward({
      tenantId,
      method: "PATCH",
      pathWithQuery: `/homologacao/produtos/${productId}/situacoes`,
      headers: {
        "content-type": "application/json",
        "x-bling-homologacao": hash3,
      },
      body: JSON.stringify({ situacao: "I" }),
    });
    const d4 = recordTiming(t4, step4.attempts);
    const hash4 = step4.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: '4. Patch product status to "I"',
      method: "PATCH",
      path: `/homologacao/produtos/${productId}/situacoes`,
      status: step4.status,
      durationMs: d4,
      attempts: step4.attempts,
      receivedHash: hash4,
    });
    if (step4.status < 200 || step4.status >= 300 || !hash4) {
      throw new Error(`Step 4 failed (HTTP ${step4.status})`);
    }

    // 5. DELETE homologation product
    const t5 = Date.now();
    const step5 = await proxy.forward({
      tenantId,
      method: "DELETE",
      pathWithQuery: `/homologacao/produtos/${productId}`,
      headers: {
        "x-bling-homologacao": hash4,
      },
    });
    const d5 = recordTiming(t5, step5.attempts);
    const hash5 = step5.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: "5. Delete homologation product",
      method: "DELETE",
      path: `/homologacao/produtos/${productId}`,
      status: step5.status,
      durationMs: d5,
      attempts: step5.attempts,
      receivedHash: hash5,
    });
    if (step5.status < 200 || step5.status >= 300) {
      throw new Error(`Step 5 failed (HTTP ${step5.status})`);
    }

    const totalDurationMs = Date.now() - flowStartedAt;
    return {
      success: true,
      tenantId,
      totalDurationMs,
      maxStepGapMs,
      withinOfficialTimeLimits: totalDurationMs <= 10_000 && maxStepGapMs <= 2_000,
      tokenRefreshTriggered,
      steps,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  } catch (err) {
    const totalDurationMs = Date.now() - flowStartedAt;
    return {
      success: false,
      tenantId,
      totalDurationMs,
      maxStepGapMs,
      withinOfficialTimeLimits: totalDurationMs <= 10_000 && maxStepGapMs <= 2_000,
      tokenRefreshTriggered,
      steps,
      ...(warnings.length > 0 ? { warnings } : {}),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
