/**
 * Declarative specification for an OAuth2 + rate-limited ERP / e-commerce API provider.
 *
 * External contributors can add new providers under `src/providers/` by implementing
 * this interface and registering the preset in `src/providers/index.ts`.
 */
export interface ErpProviderPreset {
  /** Unique slug (e.g. "bling-v3", "olist-v3"). */
  readonly id: string;
  /** Human-readable display name. */
  readonly displayName: string;
  /** Official developer documentation URL. */
  readonly docsUrl: string;
  /** Explicit trademark attribution notice for nominative compatibility. */
  readonly trademarkNotice: string;
  /** Default upstream REST base URL. */
  readonly upstreamBaseUrl: string;
  /** OAuth 2.0 authorization URL. */
  readonly oauthAuthorizeUrl: string;
  /** Full OAuth 2.0 token URL (may live on a separate IdP host like Keycloak). */
  readonly oauthTokenUrl: string;
  /** OAuth 2.0 token path when routed through an in-process sandbox transport. */
  readonly oauthTokenPath: string;
  /** Whether client_id/client_secret are sent via HTTP Basic header or form body. */
  readonly oauthClientAuthMethod: "basic" | "body";
  /** Optional OAuth scope parameter required on /authorize (e.g. "openid" for Olist). */
  readonly oauthAuthorizeScope?: string;
  /** Whether redirect_uri must be sent on /authorize and authorization_code exchange. */
  readonly oauthIncludeRedirectUri: boolean;
  /** Official token lifetimes used for proactive refresh and expiration metadata. */
  readonly tokenLifetimes: {
    readonly accessTokenSec: number;
    readonly refreshTokenSec: number;
  };
  /** Pagination convention used by list endpoints. */
  readonly paginationStyle: "page" | "offset";
  /** Whether GET period filters (*Inicial/*Final) enforce a strict 1-year cap. */
  readonly hasOneYearDateLimit: boolean;
  /** Canonical REST endpoints for unified SQL/BI sync & company discovery. */
  readonly endpoints: {
    readonly products: string;
    readonly orders: string;
    readonly contacts: string;
    readonly invoices: string;
    readonly companyInfo: string;
    readonly deposits: string;
    readonly accountsPayable?: string;
    readonly accountsReceivable?: string;
  };
  /** Safe default pacing limits below the provider's official IP-ban / 429 thresholds. */
  readonly rateLimits: {
    readonly officialRps: number;
    readonly recommendedSafeRps: number;
    readonly dailyLimit: number;
    readonly oauthTokenPerMinLimit: number;
  };
  /** Webhook signature verification metadata. */
  readonly webhook: {
    readonly signatureHeader: string;
    readonly signaturePrefix: string;
    readonly algorithm: "sha256" | "none";
    readonly eventToCachePrefixes: (eventName: string) => string[];
  };
}
