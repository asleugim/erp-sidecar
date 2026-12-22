import type { SidecarConfig } from "../config.js";
import type { BlingGatewayProxy } from "../core/proxy.js";

export interface OlistCashBalanceReport {
  tenantId: string;
  period: { dataInicial?: string; dataFinal?: string };
  status: number;
  data: unknown;
}

export interface OlistNotaDocumentResult {
  status: number;
  idNota: string;
  format: "pdf" | "html" | "png" | "xml";
  contentType: string;
  body: string;
  bodyBytes?: Uint8Array;
}

/**
 * High-level operational helper for Olist ERP API v3 (`https://api.tiny.com.br/public-api/v3`)
 * routed transparently through ERP Sidecar's rate limiter, single-flight OAuth lock, and cache.
 *
 * Covers 2026 v3.1.x endpoints:
 * - `GET /caixa/saldos` (v3.1.26 — cash account balances by period)
 * - `GET /notas/{idNota}/comprovante?format=pdf|html|png` (DANFE / receipt download)
 * - `GET /notas/{idNota}/xml` (authorized NF-e XML download)
 */
export class OlistService {
  constructor(
    private readonly config: SidecarConfig,
    private readonly proxy: BlingGatewayProxy
  ) {}

  private assertOlistProvider(): void {
    if (this.config.erpProvider !== "olist-v3") {
      throw new Error(
        `Olist ERP helper requires ERP_PROVIDER="olist-v3" (active: "${this.config.erpProvider}").`
      );
    }
  }

  /**
   * Queries Olist v3.1.26 `GET /caixa/saldos` (cash balances by period).
   * Pre-flight guard in `BlingGatewayProxy` prevents paired/inverted date HTTP 400s.
   */
  async getCashBalances(
    tenantId = "default",
    options: { dataInicial?: string; dataFinal?: string } = {}
  ): Promise<OlistCashBalanceReport> {
    this.assertOlistProvider();
    const qs = new URLSearchParams();
    if (options.dataInicial) qs.set("dataInicial", options.dataInicial.slice(0, 10));
    if (options.dataFinal) qs.set("dataFinal", options.dataFinal.slice(0, 10));
    const querySuffix = qs.toString() ? `?${qs.toString()}` : "";

    const res = await this.proxy.forward({
      tenantId,
      method: "GET",
      pathWithQuery: `/caixa/saldos${querySuffix}`,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Olist GET /caixa/saldos failed (HTTP ${res.status}): ${res.body.slice(0, 250)}`
      );
    }

    let data: unknown = res.body;
    try {
      data = JSON.parse(res.body);
    } catch {
      // keep raw string
    }

    return {
      tenantId,
      period: {
        ...(options.dataInicial ? { dataInicial: options.dataInicial.slice(0, 10) } : {}),
        ...(options.dataFinal ? { dataFinal: options.dataFinal.slice(0, 10) } : {}),
      },
      status: res.status,
      data,
    };
  }

  /**
   * Downloads an Olist ERP invoice receipt (`GET /notas/{idNota}/comprovante?format=pdf|html|png`)
   * or authorized XML (`GET /notas/{idNota}/xml`), preserving binary bytes when returned.
   */
  async downloadNotaDocument(
    tenantId = "default",
    idNota: string | number,
    format: "pdf" | "html" | "png" | "xml" = "pdf"
  ): Promise<OlistNotaDocumentResult> {
    this.assertOlistProvider();
    const cleanId = String(idNota).trim();
    if (!cleanId) {
      throw new Error("Provide a valid numeric Olist invoice idNota.");
    }

    const isXml = format === "xml";
    const pathWithQuery = isXml
      ? `/notas/${encodeURIComponent(cleanId)}/xml`
      : `/notas/${encodeURIComponent(cleanId)}/comprovante?format=${encodeURIComponent(format)}`;

    const accept =
      format === "pdf"
        ? "application/pdf"
        : format === "png"
          ? "image/png"
          : format === "html"
            ? "text/html"
            : "application/xml";

    const res = await this.proxy.forward({
      tenantId,
      method: "GET",
      pathWithQuery,
      headers: { accept },
      bypassCache: true,
    });

    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Olist ${pathWithQuery} failed (HTTP ${res.status}): ${res.body.slice(0, 250)}`
      );
    }

    return {
      status: res.status,
      idNota: cleanId,
      format,
      contentType: res.headers["content-type"] ?? accept,
      body: res.body,
      ...(res.bodyBytes ? { bodyBytes: res.bodyBytes } : {}),
    };
  }
}
