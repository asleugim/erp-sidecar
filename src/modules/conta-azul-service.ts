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
    totalOpen: number;
    overdueCount: number;
    overdueTotal: number;
    partialCount: number;
    items: Array<Record<string, unknown>>;
  };
  payables: {
    count: number;
    totalOpen: number;
    overdueCount: number;
    overdueTotal: number;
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
   * - Bank accounts + `conciliacoes_pendentes` (treating missing field as `null`, never `0`)
   * - Accounts receivable & payable with official derived status (`PERDIDO`, `RECEBIDO_PARCIAL`, `ATRASADO`)
   */
  async getFinancialSummary(
    tenantId = "default",
    options: { fromDate?: string; toDate?: string } = {}
  ): Promise<ContaAzulFinancialSummaryReport> {
    const todayBr = getBrasiliaDateIso();
    const from = options.fromDate ?? getBrasiliaDateIso(Date.now() - 30 * 86_400_000);
    const to = options.toDate ?? getBrasiliaDateIso(Date.now() + 60 * 86_400_000);

    const [accountsRes, recRes, payRes] = await Promise.all([
      this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: "/v1/financeiro/contas-financeiras?pagina=1&tamanho_pagina=100",
      }),
      this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: `/v1/financeiro/contas-a-receber?pagina=1&tamanho_pagina=100&data_vencimento_de=${encodeURIComponent(from)}&data_vencimento_ate=${encodeURIComponent(to)}`,
      }),
      this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: `/v1/financeiro/contas-a-pagar?pagina=1&tamanho_pagina=100&data_vencimento_de=${encodeURIComponent(from)}&data_vencimento_ate=${encodeURIComponent(to)}`,
      }),
    ]);

    if (accountsRes.status >= 400) {
      throw new Error(`Conta Azul /v1/financeiro/contas-financeiras failed (HTTP ${accountsRes.status}).`);
    }
    if (recRes.status >= 400) {
      throw new Error(`Conta Azul /v1/financeiro/contas-a-receber failed (HTTP ${recRes.status}).`);
    }
    if (payRes.status >= 400) {
      throw new Error(`Conta Azul /v1/financeiro/contas-a-pagar failed (HTTP ${payRes.status}).`);
    }

    const rawAccounts = extractList(accountsRes.body);
    const accounts: ContaAzulFinancialAccountSummary[] = rawAccounts.map((acc) => ({
      id: String(acc.id ?? ""),
      nome: String(acc.nome ?? ""),
      banco: String(acc.banco ?? ""),
      tipo: String(acc.tipo ?? ""),
      ativo: acc.ativo !== false,
      saldoAtual:
        typeof acc.saldo_atual === "number" && Number.isFinite(acc.saldo_atual)
          ? acc.saldo_atual
          : null,
      conciliacoesPendentes:
        typeof acc.conciliacoes_pendentes === "number" &&
        Number.isFinite(acc.conciliacoes_pendentes)
          ? acc.conciliacoes_pendentes
          : null,
    }));

    const totalPendingReconciliations = accounts.reduce(
      (sum, a) => sum + (a.conciliacoesPendentes ?? 0),
      0
    );

    const receivablesRaw = extractList(recRes.body).map((item) => ({
      ...item,
      status_calculado: computeContaAzulInstallmentStatus(item, todayBr),
    }));
    const payablesRaw = extractList(payRes.body).map((item) => ({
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
        totalOpen: recSummary.totalOpen,
        overdueCount: recSummary.overdueCount,
        overdueTotal: recSummary.overdueTotal,
        partialCount: recSummary.partialCount,
        items: receivablesRaw,
      },
      payables: {
        count: payablesRaw.length,
        totalOpen: paySummary.totalOpen,
        overdueCount: paySummary.overdueCount,
        overdueTotal: paySummary.overdueTotal,
        items: payablesRaw,
      },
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

  async revokeConnection(
    tenantId = "default",
    companyId?: string
  ): Promise<{ revoked: boolean; status: number; companyId: string }> {
    if (this.config.erpProvider !== "conta-azul-v2") {
      throw new Error(
        `Conta Azul revocation requires ERP_PROVIDER="conta-azul-v2" (active: "${this.config.erpProvider}").`
      );
    }
    return this.oauth.revokeContaAzulConnection(tenantId, companyId);
  }
}

function extractList(rawBody: string): Array<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(rawBody) as {
      itens?: Array<Record<string, unknown>>;
      items?: Array<Record<string, unknown>>;
      data?: Array<Record<string, unknown>>;
    };
    if (Array.isArray(parsed.itens)) return parsed.itens;
    if (Array.isArray(parsed.items)) return parsed.items;
    if (Array.isArray(parsed.data)) return parsed.data;
    return [];
  } catch {
    return [];
  }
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
    const open = Number(item.nao_pago ?? item.total ?? 0);
    const safeOpen = Number.isFinite(open) ? open : 0;
    if (status !== "QUITADO" && status !== "CANCELADO" && status !== "PERDIDO") {
      totalOpen += safeOpen;
    }
    if (status === "ATRASADO") {
      overdueCount += 1;
      overdueTotal += safeOpen;
    }
    if (status === "RECEBIDO_PARCIAL") {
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
