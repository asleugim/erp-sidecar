import type { ErpProviderPreset } from "./types.js";

/**
 * Maps Olist ERP (formerly Tiny ERP) webhook event names to affected REST path prefixes.
 */
export function olistWebhookEventToPrefixes(eventName: string): string[] {
  const lower = eventName.toLowerCase();
  if (lower.includes("estoque") || lower.includes("stock")) {
    return ["/estoque", "/produtos"];
  }
  if (lower.includes("produto") || lower.includes("product")) {
    return ["/produtos", "/estoque"];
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
