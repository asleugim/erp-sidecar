import type { BlingGatewayProxy } from "../core/proxy.js";

export interface HomologationStepResult {
  step: string;
  method: string;
  path: string;
  status: number;
  receivedHash: string | null;
}

export interface HomologationReport {
  success: boolean;
  tenantId: string;
  steps: HomologationStepResult[];
  error?: string;
}

/**
 * Automates the official Bling API v3 public app homologation chain:
 *   1. GET    /homologacao/produtos
 *   2. POST   /homologacao/produtos             (forwards x-bling-homologacao)
 *   3. PUT    /homologacao/produtos/:id         (forwards x-bling-homologacao)
 *   4. PATCH  /homologacao/produtos/:id/situacoes (forwards x-bling-homologacao)
 *   5. DELETE /homologacao/produtos/:id         (forwards x-bling-homologacao)
 */
export async function runHomologationFlow(
  proxy: BlingGatewayProxy,
  tenantId = "default"
): Promise<HomologationReport> {
  const steps: HomologationStepResult[] = [];

  try {
    // 1. GET initial sample payload + initial x-bling-homologacao hash
    const step1 = await proxy.forward({
      tenantId,
      method: "GET",
      pathWithQuery: "/homologacao/produtos",
      bypassCache: true,
    });
    const hash1 = step1.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: "1. Fetch sample product",
      method: "GET",
      path: "/homologacao/produtos",
      status: step1.status,
      receivedHash: hash1,
    });
    if (step1.status < 200 || step1.status >= 300 || !hash1) {
      throw new Error(`Step 1 failed (HTTP ${step1.status}, hash=${String(hash1)})`);
    }

    const parsed1 = JSON.parse(step1.body) as { data?: Record<string, unknown> };
    const sampleData = parsed1.data ?? {};

    // 2. POST product using exact sample data + hash1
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
    const hash2 = step2.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: "2. Create homologation product",
      method: "POST",
      path: "/homologacao/produtos",
      status: step2.status,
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

    // 3. PUT updated product name ("Copo" requirement in Bling homologation)
    const step3 = await proxy.forward({
      tenantId,
      method: "PUT",
      pathWithQuery: `/homologacao/produtos/${productId}`,
      headers: {
        "content-type": "application/json",
        "x-bling-homologacao": hash2,
      },
      body: JSON.stringify({
        ...sampleData,
        nome: "Copo",
      }),
    });
    const hash3 = step3.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: "3. Update homologation product",
      method: "PUT",
      path: `/homologacao/produtos/${productId}`,
      status: step3.status,
      receivedHash: hash3,
    });
    if (step3.status < 200 || step3.status >= 300 || !hash3) {
      throw new Error(`Step 3 failed (HTTP ${step3.status})`);
    }

    // 4. PATCH product status to Inactive ("I")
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
    const hash4 = step4.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: "4. Patch homologation product status",
      method: "PATCH",
      path: `/homologacao/produtos/${productId}/situacoes`,
      status: step4.status,
      receivedHash: hash4,
    });
    if (step4.status < 200 || step4.status >= 300 || !hash4) {
      throw new Error(`Step 4 failed (HTTP ${step4.status})`);
    }

    // 5. DELETE homologation product
    const step5 = await proxy.forward({
      tenantId,
      method: "DELETE",
      pathWithQuery: `/homologacao/produtos/${productId}`,
      headers: {
        "x-bling-homologacao": hash4,
      },
    });
    const hash5 = step5.headers["x-bling-homologacao"] ?? null;
    steps.push({
      step: "5. Delete homologation product",
      method: "DELETE",
      path: `/homologacao/produtos/${productId}`,
      status: step5.status,
      receivedHash: hash5,
    });
    if (step5.status < 200 || step5.status >= 300) {
      throw new Error(`Step 5 failed (HTTP ${step5.status})`);
    }

    return {
      success: true,
      tenantId,
      steps,
    };
  } catch (err) {
    return {
      success: false,
      tenantId,
      steps,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
