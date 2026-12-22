import type { SidecarConfig } from "../config.js";
import type { OAuthManager } from "../core/oauth-manager.js";
import type { BlingGatewayProxy } from "../core/proxy.js";
import {
  computeContaAzulInstallmentStatus,
  getBrasiliaDateIso,
  normalizeContaAzulPageSize,
} from "../providers/conta-azul-v2.js";
import { splitDateRangeIntoChunks } from "./sync-engine.js";

export interface ContaAzulFinancialAccountSummary {
  id: string;
  nome: string;
  banco: string;
  tipo: string;
  ativo: boolean;
  saldoAtual: number | null;
  /** Per 2026-10-27 changelog: undefined means unavailable, NOT zero. */
  conciliacoesPendentes: number | null;
}

export interface ContaAzulFinancialSummaryReport {
  tenantId: string;
  period: { from: string; to: string };
  accounts: ContaAzulFinancialAccountSummary[];
  totalPendingReconciliations: number;
  receivables: {
    count: number;
    totalItems?: number;
    truncated?: boolean;
    totalOpen: number;
    overdueCount: number;
    overdueTotal: number;
    partialCount: number;
    apiTotals?: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
  };
  payables: {
    count: number;
    totalItems?: number;
    truncated?: boolean;
    totalOpen: number;
    overdueCount: number;
    overdueTotal: number;
    partialCount: number;
    apiTotals?: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
  };
}

export interface ContaAzulNfseRangeReport {
  tenantId: string;
  range: { from: string; to: string };
  chunksExecuted: number;
  count: number;
  items: Array<Record<string, unknown>>;
}

export interface ContaAzulChargeDetails {
  id: string;
  status: string;
  url?: string;
  /** Available on BOLETO charges once registered (v2.1.2026.12.22). */
  linha_digitavel?: string;
  /** Available on BOLETO charges once registered (v2.1.2026.12.22). */
  codigo_barras?: string;
  /** Available on PIX_COBRANCA and BOLETO with Pix enabled (v2.1.2026.12.22). */
  pix_copia_e_cola?: string;
  raw: Record<string, unknown>;
}

export interface ContaAzulBinaryDocument {
  status: number;
  contentType: string;
  body: string;
  bodyBytes?: Uint8Array;
  isZip?: boolean;
}

/**
 * High-level operational helper for Conta Azul API v2 (`https://api-v2.contaazul.com`)
 * routed transparently through ERP Sidecar's rate limiter, single-flight OAuth lock, and cache.
 */
export class ContaAzulService {
  constructor(
    private readonly config: SidecarConfig,
    private readonly proxy: BlingGatewayProxy,
    private readonly oauth: OAuthManager
  ) {}

  /**
   * Builds a consolidated financial dashboard summary:
   * - Bank accounts + `conciliacoes_pendentes` (missing = `null`, never `0`)
   * - Current balance fetched from official `GET /v1/financeiro/contas-financeiras/{id}/saldo-atual`
   * - Accounts receivable & payable across full pagination and >365-day auto-chunking,
   *   normalizing official English REST statuses (`ACQUITTED`, `OVERDUE`, `PARTIAL`, `PENDING`)
   *   and optional `idsClientes` / `idsFornecedores` (v2.1.2026.12.16) filters.
   */
  async getFinancialSummary(
    tenantId = "default",
    options: {
      fromDate?: string;
      toDate?: string;
      idsClientes?: string[];
      idsFornecedores?: string[];
      fetchBalances?: boolean;
      maxPages?: number;
    } = {}
  ): Promise<ContaAzulFinancialSummaryReport> {
    const todayBr = getBrasiliaDateIso();
    const from = (options.fromDate ?? getBrasiliaDateIso(Date.now() - 30 * 86_400_000)).slice(
      0,
      10
    );
    const to = (options.toDate ?? getBrasiliaDateIso(Date.now() + 60 * 86_400_000)).slice(0, 10);
    const maxPages = Math.max(1, Math.min(options.maxPages ?? 10, 50));

    const [accountsRes, recBundle, payBundle] = await Promise.all([
      this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: "/v1/financeiro/contas-financeiras?pagina=1&tamanho_pagina=100",
      }),
      this.fetchFinanceListAcrossRange(
        tenantId,
        "/v1/financeiro/contas-a-receber",
        from,
        to,
        maxPages,
        options.idsClientes?.length
          ? { ids_clientes: options.idsClientes.join(",") }
          : {}
      ),
      this.fetchFinanceListAcrossRange(
        tenantId,
        "/v1/financeiro/contas-a-pagar",
        from,
        to,
        maxPages,
        options.idsFornecedores?.length
          ? { ids_fornecedores: options.idsFornecedores.join(",") }
          : {}
      ),
    ]);

    if (accountsRes.status >= 400) {
      throw new Error(
        `Conta Azul /v1/financeiro/contas-financeiras failed (HTTP ${accountsRes.status}).`
      );
    }

    const rawAccounts = extractList(accountsRes.body);
    const shouldFetchBalances = options.fetchBalances !== false;

    const accounts: ContaAzulFinancialAccountSummary[] = await Promise.all(
      rawAccounts.map(async (acc) => {
        const id = String(acc.id ?? "");
        const ativo = acc.ativo !== false;
        let saldoAtual: number | null =
          typeof acc.saldo_atual === "number" && Number.isFinite(acc.saldo_atual)
            ? acc.saldo_atual
            : null;

        if (saldoAtual === null && shouldFetchBalances && id && ativo) {
          saldoAtual = await this.fetchAccountCurrentBalance(tenantId, id);
        }

        return {
          id,
          nome: String(acc.nome ?? ""),
          banco: String(acc.banco ?? ""),
          tipo: String(acc.tipo ?? ""),
          ativo,
          saldoAtual,
          conciliacoesPendentes:
            typeof acc.conciliacoes_pendentes === "number" &&
            Number.isFinite(acc.conciliacoes_pendentes)
              ? acc.conciliacoes_pendentes
              : null,
        };
      })
    );

    const totalPendingReconciliations = accounts.reduce(
      (sum, a) => sum + (a.conciliacoesPendentes ?? 0),
      0
    );

    const receivablesRaw = recBundle.items.map((item) => ({
      ...item,
      status_calculado: computeContaAzulInstallmentStatus(item, todayBr),
    }));
    const payablesRaw = payBundle.items.map((item) => ({
      ...item,
      status_calculado: computeContaAzulInstallmentStatus(item, todayBr),
    }));

    const recSummary = summarizeInstallments(receivablesRaw);
    const paySummary = summarizeInstallments(payablesRaw);

    return {
      tenantId,
      period: { from, to },
      accounts,
      totalPendingReconciliations,
      receivables: {
        count: receivablesRaw.length,
        totalItems: recBundle.totalItems,
        truncated: recBundle.truncated,
        totalOpen: recSummary.totalOpen,
        overdueCount: recSummary.overdueCount,
        overdueTotal: recSummary.overdueTotal,
        partialCount: recSummary.partialCount,
        ...(recBundle.apiTotals ? { apiTotals: recBundle.apiTotals } : {}),
        items: receivablesRaw,
      },
      payables: {
        count: payablesRaw.length,
        totalItems: payBundle.totalItems,
        truncated: payBundle.truncated,
        totalOpen: paySummary.totalOpen,
        overdueCount: paySummary.overdueCount,
        overdueTotal: paySummary.overdueTotal,
        partialCount: paySummary.partialCount,
        ...(payBundle.apiTotals ? { apiTotals: payBundle.apiTotals } : {}),
        items: payablesRaw,
      },
    };
  }

  /**
   * Fetches the current balance of a financial account via official
   * `GET /v1/financeiro/contas-financeiras/{id_conta_financeira}/saldo-atual`.
   */
  async fetchAccountCurrentBalance(tenantId: string, accountId: string): Promise<number | null> {
    try {
      const res = await this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: `/v1/financeiro/contas-financeiras/${encodeURIComponent(accountId)}/saldo-atual`,
      });
      if (res.status < 200 || res.status >= 300) return null;
      const parsed = JSON.parse(res.body) as { saldo_atual?: unknown };
      const val = Number(parsed.saldo_atual);
      return Number.isFinite(val) ? val : null;
    } catch {
      return null;
    }
  }

  private async fetchFinanceListAcrossRange(
    tenantId: string,
    endpoint: string,
    from: string,
    to: string,
    maxPages: number,
    extraQuery: Record<string, string>
  ): Promise<{
    items: Array<Record<string, unknown>>;
    totalItems: number;
    truncated: boolean;
    apiTotals?: Record<string, unknown>;
  }> {
    const chunks = splitDateRangeIntoChunks(from, to, 360);
    const seenIds = new Set<string>();
    const items: Array<Record<string, unknown>> = [];
    let totalItemsSum = 0;
    let truncated = false;
    let apiTotals: Record<string, unknown> | undefined;

    for (const chunk of chunks) {
      const chunkFrom = chunk.start.slice(0, 10);
      const chunkTo = chunk.end.slice(0, 10);
      let chunkFetched = 0;
      let chunkKnownTotal: number | undefined;

      for (let page = 1; page <= maxPages; page++) {
        const qs = new URLSearchParams({
          pagina: String(page),
          tamanho_pagina: "100",
          data_vencimento_de: chunkFrom,
          data_vencimento_ate: chunkTo,
          ...extraQuery,
        });
        const res = await this.proxy.forward({
          tenantId,
          method: "GET",
          pathWithQuery: `${endpoint}?${qs.toString()}`,
        });
        if (res.status >= 400) {
          throw new Error(`Conta Azul ${endpoint} failed (HTTP ${res.status}).`);
        }

        const parsed = parseFinancePage(res.body);
        if (page === 1) {
          if (typeof parsed.itensTotais === "number") {
            chunkKnownTotal = parsed.itensTotais;
            totalItemsSum += parsed.itensTotais;
          }
          if (chunks.length === 1 && parsed.totais) {
            apiTotals = parsed.totais;
          }
        }

        for (const row of parsed.items) {
          const rowId = String(row.id ?? "");
          if (rowId) {
            if (seenIds.has(rowId)) continue;
            seenIds.add(rowId);
          }
          items.push(row);
        }
        chunkFetched += parsed.items.length;

        if (parsed.items.length < 100) break;
        if (chunkKnownTotal !== undefined && chunkFetched >= chunkKnownTotal) break;
        if (page === maxPages) {
          truncated = true;
        }
      }
    }

    return {
      items,
      totalItems: totalItemsSum > 0 ? totalItemsSum : items.length,
      truncated,
      ...(apiTotals ? { apiTotals } : {}),
    };
  }

  /**
   * Lists Conta Azul NFS-e (`GET /v1/notas-fiscais-servico`) across any date span
   * by automatically slicing into <= 15-day windows (strict official API limit)
   * and snapping `tamanho_pagina` to the valid enum (`10 | 20 | 50 | 100`).
   */
  async listNfseAcrossDateRange(
    tenantId = "default",
    options: {
      dataCompetenciaDe: string;
      dataCompetenciaAte: string;
      pageSize?: number;
      maxPagesPerChunk?: number;
    }
  ): Promise<ContaAzulNfseRangeReport> {
    const pageSize = normalizeContaAzulPageSize(options.pageSize ?? 100);
    const maxPages = options.maxPagesPerChunk ?? 10;
    const chunks = splitDateRangeIntoChunks(
      options.dataCompetenciaDe,
      options.dataCompetenciaAte,
      15
    );

    const seenIds = new Set<string>();
    const items: Array<Record<string, unknown>> = [];

    for (const chunk of chunks) {
      const fromDay = chunk.start.slice(0, 10);
      const toDay = chunk.end.slice(0, 10);

      for (let page = 1; page <= maxPages; page++) {
        const qs = new URLSearchParams({
          pagina: String(page),
          tamanho_pagina: String(pageSize),
          data_competencia_de: fromDay,
          data_competencia_ate: toDay,
        });
        const res = await this.proxy.forward({
          tenantId,
          method: "GET",
          pathWithQuery: `/v1/notas-fiscais-servico?${qs.toString()}`,
        });
        if (res.status < 200 || res.status >= 300) {
          throw new Error(
            `Conta Azul /v1/notas-fiscais-servico failed for ${fromDay}..${toDay} (HTTP ${res.status}): ${res.body.slice(0, 200)}`
          );
        }
        const batch = extractList(res.body);
        for (const row of batch) {
          const id = String(row.id ?? `${row.numero_nfse ?? ""}-${row.numero_rps ?? ""}`);
          if (!seenIds.has(id)) {
            seenIds.add(id);
            items.push(row);
          }
        }
        if (batch.length < pageSize) break;
      }
    }

    return {
      tenantId,
      range: { from: options.dataCompetenciaDe, to: options.dataCompetenciaAte },
      chunksExecuted: chunks.length,
      count: items.length,
      items,
    };
  }

  /**
   * Creates a synchronous receivable or payable entry using the post-18/10/2026
   * Conta Azul endpoints (`POST /v1/financeiro/contas-a-receber` or `contas-a-pagar`),
   * returning HTTP 201 with the created `id` and `parcelas` directly (no protocol polling).
   */
  async createFinancialEntry(
    tenantId = "default",
    kind: "receivable" | "payable",
    payload: Record<string, unknown>
  ): Promise<{ status: number; data: unknown }> {
    const endpoint =
      kind === "receivable"
        ? "/v1/financeiro/contas-a-receber"
        : "/v1/financeiro/contas-a-pagar";

    const res = await this.proxy.forward({
      tenantId,
      method: "POST",
      pathWithQuery: endpoint,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    let data: unknown = res.body;
    try {
      data = JSON.parse(res.body);
    } catch {
      // keep raw string
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Conta Azul ${endpoint} failed with HTTP ${res.status}: ${res.body.slice(0, 300)}`
      );
    }

    return { status: res.status, data };
  }

  /**
   * Fetches a Conta Azul charge by ID via `GET /v1/financeiro/cobrancas/{id}`.
   * Since `v2.1.2026.12.22`, returns `linha_digitavel`, `codigo_barras`, and `pix_copia_e_cola`
   * directly when available (enabling WhatsApp/MCP delivery without PDF rendering).
   */
  async getChargeById(tenantId = "default", chargeId: string): Promise<ContaAzulChargeDetails> {
    const cleanId = chargeId.trim();
    if (!cleanId) {
      throw new Error("Provide a valid Conta Azul charge id.");
    }
    const res = await this.proxy.forward({
      tenantId,
      method: "GET",
      pathWithQuery: `/v1/financeiro/cobrancas/${encodeURIComponent(cleanId)}`,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Conta Azul GET /v1/financeiro/cobrancas/${cleanId} failed (HTTP ${res.status}): ${res.body.slice(0, 250)}`
      );
    }
    const parsed = JSON.parse(res.body) as Record<string, unknown>;
    return {
      id: String(parsed.id ?? cleanId),
      status: String(parsed.status ?? ""),
      ...(typeof parsed.url === "string" ? { url: parsed.url } : {}),
      ...(typeof parsed.linha_digitavel === "string"
        ? { linha_digitavel: parsed.linha_digitavel }
        : {}),
      ...(typeof parsed.codigo_barras === "string"
        ? { codigo_barras: parsed.codigo_barras }
        : {}),
      ...(typeof parsed.pix_copia_e_cola === "string"
        ? { pix_copia_e_cola: parsed.pix_copia_e_cola }
        : {}),
      raw: parsed,
    };
  }

  /**
   * Issues a new Conta Azul charge (Boleto, Pix, or Link de Pagamento) via
   * `POST /v1/financeiro/cobrancas`.
   */
  async createCharge(
    tenantId = "default",
    payload: Record<string, unknown>
  ): Promise<{ status: number; data: unknown }> {
    const res = await this.proxy.forward({
      tenantId,
      method: "POST",
      pathWithQuery: "/v1/financeiro/cobrancas",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    let data: unknown = res.body;
    try {
      data = JSON.parse(res.body);
    } catch {
      // keep raw
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Conta Azul POST /v1/financeiro/cobrancas failed (HTTP ${res.status}): ${res.body.slice(0, 250)}`
      );
    }
    return { status: res.status, data };
  }

  /**
   * Downloads the PDF of a Boleto charge via `GET /v1/financeiro/cobrancas/{id}/imprimir`
   * (added in Conta Azul `v2.1.2026.10.01`).
   */
  async downloadChargePdf(
    tenantId = "default",
    chargeId: string
  ): Promise<ContaAzulBinaryDocument> {
    const cleanId = chargeId.trim();
    if (!cleanId) throw new Error("Provide a valid Conta Azul charge id.");
    const res = await this.proxy.forward({
      tenantId,
      method: "GET",
      pathWithQuery: `/v1/financeiro/cobrancas/${encodeURIComponent(cleanId)}/imprimir`,
      headers: { accept: "application/pdf" },
      bypassCache: true,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Conta Azul GET /v1/financeiro/cobrancas/${cleanId}/imprimir failed (HTTP ${res.status}): ${res.body.slice(0, 250)}`
      );
    }
    return {
      status: res.status,
      contentType: res.headers["content-type"] ?? "application/pdf",
      body: res.body,
      ...(res.bodyBytes ? { bodyBytes: res.bodyBytes } : {}),
    };
  }

  /**
   * Records a payment (baixa) on a Conta Azul installment via `POST /v1/financeiro/baixas`.
   */
  async recordInstallmentPayment(
    tenantId = "default",
    payload: Record<string, unknown>
  ): Promise<{ status: number; data: unknown }> {
    const res = await this.proxy.forward({
      tenantId,
      method: "POST",
      pathWithQuery: "/v1/financeiro/baixas",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    let data: unknown = res.body;
    try {
      data = JSON.parse(res.body);
    } catch {
      // keep raw
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Conta Azul POST /v1/financeiro/baixas failed (HTTP ${res.status}): ${res.body.slice(0, 250)}`
      );
    }
    return { status: res.status, data };
  }

  /**
   * Downloads an NF-e by 44-digit access key via `GET /v1/notas-fiscais/{chave}`.
   * Per official docs, returns XML when there is no CC-e, or a binary ZIP archive
   * containing the NF-e XML + CC-e XML(s) when corrected.
   */
  async downloadNfeByKey(
    tenantId = "default",
    chaveAcesso: string
  ): Promise<ContaAzulBinaryDocument & { chaveAcesso: string }> {
    const cleanKey = chaveAcesso.replace(/\D/g, "");
    if (!/^\d{44}$/.test(cleanKey)) {
      throw new Error("Invalid Conta Azul NF-e access key: expected exactly 44 numeric digits.");
    }
    const res = await this.proxy.forward({
      tenantId,
      method: "GET",
      pathWithQuery: `/v1/notas-fiscais/${encodeURIComponent(cleanKey)}`,
      headers: { accept: "application/xml, application/zip, application/octet-stream" },
      bypassCache: true,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Conta Azul GET /v1/notas-fiscais/${cleanKey} failed (HTTP ${res.status}): ${res.body.slice(0, 250)}`
      );
    }
    const ct = (res.headers["content-type"] ?? "application/xml").toLowerCase();
    const hasZipMagic =
      res.bodyBytes &&
      res.bodyBytes.length >= 2 &&
      res.bodyBytes[0] === 0x50 &&
      res.bodyBytes[1] === 0x4b;
    const isZip = ct.includes("zip") || Boolean(hasZipMagic);
    return {
      status: res.status,
      chaveAcesso: cleanKey,
      contentType: res.headers["content-type"] ?? (isZip ? "application/zip" : "application/xml"),
      body: res.body,
      ...(res.bodyBytes ? { bodyBytes: res.bodyBytes } : {}),
      isZip,
    };
  }

  async revokeConnection(
    tenantId = "default",
    companyId?: string
  ): Promise<{ revoked: boolean; status: number; companyId: string; localTokenCleared: boolean }> {
    if (this.config.erpProvider !== "conta-azul-v2") {
      throw new Error(
        `Conta Azul revocation requires ERP_PROVIDER="conta-azul-v2" (active: "${this.config.erpProvider}").`
      );
    }
    return this.oauth.revokeContaAzulConnection(tenantId, companyId);
  }
}

function parseFinancePage(rawBody: string): {
  items: Array<Record<string, unknown>>;
  itensTotais?: number;
  totais?: Record<string, unknown>;
} {
  try {
    const parsed = JSON.parse(rawBody) as {
      itens?: Array<Record<string, unknown>>;
      items?: Array<Record<string, unknown>>;
      data?: Array<Record<string, unknown>>;
      itens_totais?: number;
      totais?: Record<string, unknown>;
    };
    const items = Array.isArray(parsed.itens)
      ? parsed.itens
      : Array.isArray(parsed.items)
        ? parsed.items
        : Array.isArray(parsed.data)
          ? parsed.data
          : [];
    return {
      items,
      ...(typeof parsed.itens_totais === "number" ? { itensTotais: parsed.itens_totais } : {}),
      ...(parsed.totais && typeof parsed.totais === "object" ? { totais: parsed.totais } : {}),
    };
  } catch {
    return { items: [] };
  }
}

function extractList(rawBody: string): Array<Record<string, unknown>> {
  return parseFinancePage(rawBody).items;
}

function summarizeInstallments(items: Array<Record<string, unknown>>): {
  totalOpen: number;
  overdueCount: number;
  overdueTotal: number;
  partialCount: number;
} {
  let totalOpen = 0;
  let overdueCount = 0;
  let overdueTotal = 0;
  let partialCount = 0;

  for (const item of items) {
    const status = String(item.status_calculado ?? item.status ?? "").toUpperCase();
    const isClosed =
      status === "QUITADO" ||
      status === "ACQUITTED" ||
      status === "CANCELADO" ||
      status === "CANCELLED" ||
      status === "CANCELED" ||
      status === "PERDIDO" ||
      status === "LOST";

    const openRaw =
      item.nao_pago !== undefined && item.nao_pago !== null
        ? Number(item.nao_pago)
        : isClosed
          ? 0
          : Number(item.total ?? 0);
    const safeOpen = Number.isFinite(openRaw) ? openRaw : 0;

    if (!isClosed) {
      totalOpen += safeOpen;
    }
    if (status === "ATRASADO" || status === "OVERDUE") {
      overdueCount += 1;
      overdueTotal += safeOpen;
    }
    if (status === "RECEBIDO_PARCIAL" || status === "PARTIAL" || status === "PAGO_PARCIAL") {
      partialCount += 1;
    }
  }

  return {
    totalOpen: Math.round(totalOpen * 100) / 100,
    overdueCount,
    overdueTotal: Math.round(overdueTotal * 100) / 100,
    partialCount,
  };
}
