import type { ErpProviderPreset } from "./types.js";

/**
 * Official Olist ERP API v3 (`BaseNotaFiscalModel.situacao`) invoice status codes.
 * Note: shifted by +1 compared to Bling v3 (e.g. Olist 2 = Emitida, 5 = Rejeitada, 6 = Autorizada).
 */
export const OLIST_INVOICE_STATUS_MAP: Record<number, string> = {
  1: "Pendente",
  2: "Emitida",
  3: "Cancelada",
  4: "Enviada Aguardando Recibo",
  5: "Rejeitada",
  6: "Autorizada",
  7: "Emitida Danfe",
  8: "Registrada",
  9: "Enviada Aguardando Protocolo",
  10: "Denegada",
};

/**
 * Official Olist ERP API v3 (`ListagemPedidoModelResponse.situacao`) order status codes.
 */
export const OLIST_ORDER_STATUS_MAP: Record<number, string> = {
  0: "Aberta",
  1: "Faturada",
  2: "Cancelada",
  3: "Aprovada",
  4: "Preparando Envio",
  5: "Enviada",
  6: "Entregue",
  7: "Pronto Envio",
  8: "Dados Incompletos",
  9: "Nao Entregue",
  10: "Em Devolucao",
};

export function normalizeOlistInvoiceStatus(raw: unknown): string {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    return OLIST_INVOICE_STATUS_MAP[raw] ?? String(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const code = Number(trimmed);
      return OLIST_INVOICE_STATUS_MAP[code] ?? trimmed;
    }
    return trimmed;
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.descricao === "string" && obj.descricao.trim()) return obj.descricao.trim();
    if (typeof obj.nome === "string" && obj.nome.trim()) return obj.nome.trim();
    if (obj.valor !== undefined) return normalizeOlistInvoiceStatus(obj.valor);
    if (obj.id !== undefined) return normalizeOlistInvoiceStatus(obj.id);
  }
  return "";
}

export function normalizeOlistOrderStatus(raw: unknown): string {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    return OLIST_ORDER_STATUS_MAP[raw] ?? String(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const code = Number(trimmed);
      return OLIST_ORDER_STATUS_MAP[code] ?? trimmed;
    }
    return trimmed;
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.descricao === "string" && obj.descricao.trim()) return obj.descricao.trim();
    if (typeof obj.nome === "string" && obj.nome.trim()) return obj.nome.trim();
    if (obj.id !== undefined) return normalizeOlistOrderStatus(obj.id);
  }
  return "";
}

/**
 * Maps Olist ERP (formerly Tiny ERP) webhook event names to affected REST path prefixes.
 */
export function olistWebhookEventToPrefixes(eventName: string): string[] {
  const lower = eventName.toLowerCase();
  if (lower.includes("estoque") || lower.includes("stock")) {
    return ["/estoque", "/produtos"];
  }
  if (lower.includes("preco") || lower.includes("price")) {
    return ["/produtos"];
  }
  if (lower.includes("produto") || lower.includes("product")) {
    return ["/produtos", "/estoque"];
  }
  if (lower.includes("rastreio") || lower.includes("rastreamento") || lower.includes("tracking")) {
    return ["/pedidos"];
  }
  if (lower.includes("venda") || lower.includes("pedido") || lower.includes("order")) {
    return ["/pedidos"];
  }
  if (lower.includes("nota") || lower.includes("invoice") || lower.includes("nfe")) {
    return ["/notas", "/pedidos"];
  }
  if (lower.includes("contato") || lower.includes("contact")) {
    return ["/contatos"];
  }
  if (lower.includes("pagar") || lower.includes("receber") || lower.includes("conta")) {
    return ["/contas-pagar", "/contas-receber", "/caixa"];
  }
  return ["*"];
}

/**
 * Built-in provider preset for Olist ERP API v3 (formerly Tiny ERP).
 *
 * Official documentation: https://api-docs.erp.olist.com/
 *
 * Legal notice: Olist ERP / Tiny ERP (https://erp.olist.com/) is a trademark and product
 * of Olist Servicos Digitais LTDA (CNPJ 18.552.346/0001-68).
 * ERP Sidecar is an independent, unofficial open-source project with no affiliation.
 */
export const olistV3Preset: ErpProviderPreset = {
  id: "olist-v3",
  displayName: "Olist ERP API v3 / Tiny (Unofficial)",
  docsUrl: "https://api-docs.erp.olist.com/",
  trademarkNotice:
    "Olist ERP (formerly Tiny ERP, https://erp.olist.com/) is a trademark of Olist Servicos Digitais LTDA (CNPJ 18.552.346/0001-68). No affiliation or trademark rights claimed.",
  upstreamBaseUrl: "https://api.tiny.com.br/public-api/v3",
  oauthAuthorizeUrl:
    "https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/auth",
  oauthTokenUrl:
    "https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/token",
  oauthTokenPath: "/oauth/token",
  oauthClientAuthMethod: "body", // Keycloak expects client_id + client_secret in form body
  oauthAuthorizeScope: "openid",
  oauthIncludeRedirectUri: true,
  tokenLifetimes: {
    accessTokenSec: 4 * 3600, // Official Olist v3 access_token expires in 4 hours
    refreshTokenSec: 24 * 3600, // Official Olist v3 refresh_token expires in 1 day
  },
  paginationStyle: "offset", // ?limit=100&offset=0 -> { itens, paginacao }
  hasOneYearDateLimit: false,
  endpoints: {
    products: "/produtos",
    orders: "/pedidos",
    contacts: "/contatos",
    invoices: "/notas",
    companyInfo: "/info",
    deposits: "/depositos",
    accountsPayable: "/contas-pagar",
    accountsReceivable: "/contas-receber",
  },
  rateLimits: {
    officialRps: 2, // Typical 120 req/min account quota (varies by plan, shared across apps)
    recommendedSafeRps: 1.5,
    dailyLimit: 100_000,
    oauthTokenPerMinLimit: 15,
  },
  webhook: {
    signatureHeader: "x-olist-webhook-token",
    signaturePrefix: "",
    algorithm: "none", // Olist webhooks confirm with HTTP 200 (up to 10 retries, +5 min backoff)
    eventToCachePrefixes: olistWebhookEventToPrefixes,
  },
};
