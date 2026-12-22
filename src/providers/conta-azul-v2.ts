import type { ErpProviderPreset } from "./types.js";

/**
 * Valid page sizes enforced by Conta Azul v2 enum-checked endpoints
 * (e.g. `GET /v1/venda/busca` and `GET /v1/notas-fiscais-servico`).
 * Passing any value outside this list returns HTTP 400 Bad Request.
 */
export const CONTA_AZUL_VALID_PAGE_SIZES = [10, 20, 50, 100] as const;

export type ContaAzulPageSize = (typeof CONTA_AZUL_VALID_PAGE_SIZES)[number];

/**
 * Snaps a requested page size to the nearest valid Conta Azul enum value (10, 20, 50, 100).
 */
export function normalizeContaAzulPageSize(size: number): ContaAzulPageSize {
  if (!Number.isFinite(size) || size <= 10) return 10;
  if (size <= 20) return 20;
  if (size <= 50) return 50;
  return 100;
}

/**
 * Maps official Conta Azul webhook event names to affected REST cache path prefixes.
 * Official events (developers.contaazul.com/webhooks/events/available-events):
 * - Financial: `parcela.criada`, `parcela.atualizada`, `parcela.excluida`
 * - People: `pessoa.atualizada`, `pessoa.excluida`
 */
export function contaAzulWebhookEventToPrefixes(eventName: string): string[] {
  const lower = eventName.toLowerCase();
  if (lower.startsWith("parcela.")) {
    return [
      "/v1/financeiro",
      "/v1/conta-financeira",
      "/v1/venda",
    ];
  }
  if (lower.startsWith("pessoa.")) {
    return ["/v1/pessoas"];
  }
  if (lower.startsWith("produto.")) {
    return ["/v1/produtos"];
  }
  if (lower.startsWith("venda.")) {
    return ["/v1/venda"];
  }
  if (lower.startsWith("nota")) {
    return ["/v1/notas-fiscais", "/v1/notas-fiscais-servico"];
  }
  return ["*"];
}

const CONTA_AZUL_STATUS_NORMALIZATION: Record<string, string> = {
  PENDING: "PENDENTE",
  PENDENTE: "PENDENTE",
  ACQUITTED: "QUITADO",
  QUITADO: "QUITADO",
  OVERDUE: "ATRASADO",
  ATRASADO: "ATRASADO",
  PARTIAL: "RECEBIDO_PARCIAL",
  RECEBIDO_PARCIAL: "RECEBIDO_PARCIAL",
  PAGO_PARCIAL: "RECEBIDO_PARCIAL",
  LOST: "PERDIDO",
  PERDIDO: "PERDIDO",
  RENEGOTIATED: "RENEGOCIADO",
  RENEGOCIADO: "RENEGOCIADO",
  CANCELLED: "CANCELADO",
  CANCELED: "CANCELADO",
  CANCELADO: "CANCELADO",
};

/**
 * Normalizes a Conta Azul installment status across REST list endpoints
 * (English enum: `PENDING`, `OVERDUE`, `ACQUITTED`, `PARTIAL`, `LOST`, `RENEGOTIATED`)
 * and Webhook / Portuguese values (`PENDENTE`, `QUITADO`, `CANCELADO`, `ATRASADO`,
 * `RECEBIDO_PARCIAL`, `PERDIDO`, `RENEGOCIADO`).
 */
export function normalizeContaAzulStatus(raw: unknown): string {
  const key = String(raw ?? "PENDENTE").trim().toUpperCase();
  return CONTA_AZUL_STATUS_NORMALIZATION[key] ?? key;
}

/**
 * Computes the official derived installment status described in
 * `developers.contaazul.com/webhooks/events/financial#status-calculado`
 * and normalizes REST list responses (`GET /v1/financeiro/contas-a-receber|pagar`)
 * which return English status enums (`ACQUITTED`, `OVERDUE`, `PARTIAL`, `PENDING`)
 * and `pago` / `nao_pago` / `total` without `valor_composicao`.
 */
export function computeContaAzulInstallmentStatus(
  dados: Record<string, unknown>,
  referenceDateBr?: string
): string {
  const perda = dados.perda as Record<string, unknown> | undefined;
  const perdaValor = Number(perda?.valor ?? 0);
  if (Number.isFinite(perdaValor) && perdaValor > 0) {
    return "PERDIDO";
  }

  const normalizedRaw = normalizeContaAzulStatus(
    dados.status ?? dados.status_traduzido ?? "PENDENTE"
  );
  if (
    normalizedRaw === "PERDIDO" ||
    normalizedRaw === "CANCELADO" ||
    normalizedRaw === "RENEGOCIADO" ||
    normalizedRaw === "QUITADO"
  ) {
    return normalizedRaw;
  }

  const naoPago = Number(dados.nao_pago ?? NaN);
  const valorComposicao = dados.valor_composicao as Record<string, unknown> | undefined;
  const valorLiquido = Number(valorComposicao?.valor_liquido ?? dados.total ?? NaN);
  const paidAmount = Number(dados.valor_pago ?? dados.pago ?? NaN);

  if (
    normalizedRaw === "RECEBIDO_PARCIAL" ||
    (Number.isFinite(naoPago) &&
      naoPago > 0 &&
      ((Number.isFinite(valorLiquido) && naoPago < valorLiquido) ||
        (Number.isFinite(paidAmount) && paidAmount > 0)))
  ) {
    return "RECEBIDO_PARCIAL";
  }

  if (normalizedRaw === "ATRASADO") {
    return "ATRASADO";
  }

  const dataVencimento =
    typeof dados.data_vencimento === "string" ? dados.data_vencimento.slice(0, 10) : "";

  if (normalizedRaw === "PENDENTE" && /^\d{4}-\d{2}-\d{2}$/.test(dataVencimento)) {
    const todayBr = referenceDateBr ?? getBrasiliaDateIso();
    if (todayBr > dataVencimento) {
      return "ATRASADO";
    }
  }

  return normalizedRaw;
}

/**
 * Returns the current calendar date (`YYYY-MM-DD`) in America/Sao_Paulo (UTC-3).
 */
export function getBrasiliaDateIso(nowMs: number = Date.now()): string {
  const shifted = new Date(nowMs - 3 * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Built-in provider preset for Conta Azul API v2 (`https://api-v2.contaazul.com`).
 *
 * Official documentation: https://developers.contaazul.com/
 *
 * Legal notice: Conta Azul (https://contaazul.com/) is a trademark of
 * Conta Azul Software Ltda. (CNPJ 05.206.246/0001-38) and
 * Contaazul Instituicao de Pagamento Ltda. (CNPJ 47.381.104/0001-57).
 * ERP Sidecar is an independent, unofficial open-source project with no affiliation.
 */
export const contaAzulV2Preset: ErpProviderPreset = {
  id: "conta-azul-v2",
  displayName: "Conta Azul API v2 (Unofficial)",
  docsUrl: "https://developers.contaazul.com/",
  trademarkNotice:
    "Conta Azul (https://contaazul.com/) is a trademark of Conta Azul Software Ltda. (CNPJ 05.206.246/0001-38) and Contaazul Instituicao de Pagamento Ltda. (CNPJ 47.381.104/0001-57). No affiliation or trademark rights claimed.",
  upstreamBaseUrl: "https://api-v2.contaazul.com",
  oauthAuthorizeUrl: "https://login.contaazul.com/#/oauth/authorize",
  oauthTokenUrl: "https://api-v2.contaazul.com/oauth/token",
  oauthTokenPath: "/oauth/token",
  oauthClientAuthMethod: "basic", // Authorization: Basic BASE64(client_id:client_secret)
  oauthAuthorizeScope: "openid profile aws.cognito.signin.user.admin",
  oauthIncludeRedirectUri: true,
  tokenLifetimes: {
    accessTokenSec: 3600, // Official access_token expires in 1 hour (3600s)
    refreshTokenSec: 2 * 365 * 24 * 3600, // Official refresh_token up to 2 years (rotates on every refresh)
  },
  paginationStyle: "page", // Uses ?pagina=1&tamanho_pagina=100 (valid enum: 10|20|50|100)
  hasOneYearDateLimit: true, // Financial endpoints enforce max 365-day window; NFS-e enforces max 15 days
  endpoints: {
    products: "/v1/produtos",
    orders: "/v1/venda/busca",
    contacts: "/v1/pessoas",
    invoices: "/v1/notas-fiscais",
    companyInfo: "/v1/pessoas/conta-conectada",
    deposits: "/v1/financeiro/contas-financeiras",
    accountsPayable: "/v1/financeiro/contas-a-pagar",
    accountsReceivable: "/v1/financeiro/contas-a-receber",
  },
  rateLimits: {
    officialRps: 10, // Official: 10 req/s and 600 req/min per connected company
    recommendedSafeRps: 8, // Safe pacing margin (~480 req/min) below 600 req/min burst ceiling
    dailyLimit: 500_000,
    oauthTokenPerMinLimit: 20,
  },
  webhook: {
    signatureHeader: "x-ca-signature-256",
    signaturePrefix: "t=",
    algorithm: "sha256",
    eventToCachePrefixes: contaAzulWebhookEventToPrefixes,
  },
};
