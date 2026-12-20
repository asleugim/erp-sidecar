import type { ErpProviderPreset } from "./types.js";

/**
 * Maps Mercado Livre notification topics to affected REST path prefixes.
 * Official topics: orders_v2, items, questions, shipments, messages, payments, claims, stock-locations
 */
export function mercadoLivreTopicToPrefixes(topic: string): string[] {
  const lower = topic.toLowerCase();
  if (lower.includes("order")) return ["/orders"];
  if (lower.includes("item") || lower.includes("stock")) return ["/items", "/users"];
  if (lower.includes("question")) return ["/questions"];
  if (lower.includes("shipment")) return ["/shipments", "/orders"];
  if (lower.includes("message")) return ["/messages"];
  if (lower.includes("payment")) return ["/payments", "/orders"];
  if (lower.includes("claim")) return ["/claims", "/orders"];
  return ["*"];
}

/**
 * Built-in provider preset for Mercado Livre (Brazil / MLB).
 *
 * Official documentation: https://developers.mercadolivre.com.br/
 *
 * Legal notice: Mercado Livre (https://www.mercadolivre.com.br/) is a trademark and
 * marketplace operated in Brazil by Ebazar.com.br Ltda. (CNPJ 03.007.331/0001-41).
 * ERP Sidecar is an independent, unofficial open-source project with no affiliation.
 */
export const mercadoLivrePreset: ErpProviderPreset = {
  id: "mercado-livre",
  displayName: "Mercado Livre API / MLB (Unofficial)",
  docsUrl: "https://developers.mercadolivre.com.br/",
  trademarkNotice:
    "Mercado Livre (https://www.mercadolivre.com.br/) is operated in Brazil by Ebazar.com.br Ltda. (CNPJ 03.007.331/0001-41). No affiliation or trademark rights claimed.",
  upstreamBaseUrl: "https://api.mercadolibre.com",
  oauthAuthorizeUrl: "https://auth.mercadolivre.com.br/authorization",
  oauthTokenUrl: "https://api.mercadolibre.com/oauth/token",
  oauthTokenPath: "/oauth/token",
  oauthClientAuthMethod: "body", // client_id + client_secret + code_verifier (PKCE S256)
  oauthAuthorizeScope: "offline_access",
  oauthIncludeRedirectUri: true,
  tokenLifetimes: {
    accessTokenSec: 6 * 3600, // 6 hours (21600s)
    refreshTokenSec: 180 * 24 * 3600, // 6 months, single-use rotating
  },
  paginationStyle: "offset",
  hasOneYearDateLimit: false,
  endpoints: {
    products: "/users/me/items/search",
    orders: "/orders/search",
    contacts: "/users/me",
    invoices: "/orders/search",
    companyInfo: "/users/me",
    deposits: "/users/me",
  },
  rateLimits: {
    officialRps: 5, // Varies per endpoint/app; conservative pacing prevents HTTP 429
    recommendedSafeRps: 3,
    dailyLimit: 250_000,
    oauthTokenPerMinLimit: 15,
  },
  webhook: {
    signatureHeader: "x-ml-webhook-token",
    signaturePrefix: "",
    algorithm: "none", // ML verifies via application_id + resource callback GET (<500ms HTTP 200 ACK)
    eventToCachePrefixes: mercadoLivreTopicToPrefixes,
  },
};
