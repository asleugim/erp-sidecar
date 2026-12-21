import { webhookEventToResourcePrefixes } from "../core/response-cache.js";
import type { ErpProviderPreset } from "./types.js";

/**
 * Built-in flagship provider preset for Bling ERP API v3.
 *
 * Legal notice: Bling (https://www.bling.com.br/) is a trademark of LWSA S/A
 * (CNPJ 02.351.877/0011-24). ERP Sidecar is an independent, unofficial open-source project.
 */
export const blingV3Preset: ErpProviderPreset = {
  id: "bling-v3",
  displayName: "Bling ERP API v3 (Unofficial)",
  docsUrl: "https://developer.bling.com.br/",
  trademarkNotice:
    "Bling (https://www.bling.com.br/) is a trademark of LWSA S/A (CNPJ 02.351.877/0011-24). No affiliation or trademark rights claimed.",
  upstreamBaseUrl: "https://api.bling.com.br/Api/v3",
  oauthAuthorizeUrl: "https://www.bling.com.br/Api/v3/oauth/authorize",
  oauthTokenUrl: "https://api.bling.com.br/Api/v3/oauth/token",
  oauthTokenPath: "/oauth/token",
  oauthClientAuthMethod: "basic",
  oauthIncludeRedirectUri: false,
  tokenLifetimes: {
    accessTokenSec: 6 * 3600, // 6 hours
    refreshTokenSec: 30 * 24 * 3600, // 30 days
  },
  paginationStyle: "page",
  hasOneYearDateLimit: true,
  endpoints: {
    products: "/produtos",
    orders: "/pedidos/vendas",
    contacts: "/contatos",
    invoices: "/nfe",
    companyInfo: "/empresas/me/dados-basicos",
    deposits: "/depositos",
    accountsPayable: "/contas/pagar",
    accountsReceivable: "/contas/receber",
  },
  rateLimits: {
    officialRps: 3,
    recommendedSafeRps: 2.5,
    dailyLimit: 120_000,
    oauthTokenPerMinLimit: 10, // Official IP-ban threshold is 20/min (60m block)
  },
  webhook: {
    signatureHeader: "x-bling-signature-256",
    signaturePrefix: "sha256=",
    algorithm: "sha256",
    eventToCachePrefixes: webhookEventToResourcePrefixes,
  },
};
