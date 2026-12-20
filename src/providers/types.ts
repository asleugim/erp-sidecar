/**
 * Declarative specification for an OAuth2 + rate-limited ERP / e-commerce API provider.
 *
 * External contributors can add new providers under `src/providers/` by implementing
 * this interface and registering the preset in `src/providers/index.ts`.
 */
export interface ErpProviderPreset {
  /** Unique slug (e.g. "bling-v3", "tiny-v3", "mercado-livre"). */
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
  /** OAuth 2.0 token path relative to upstreamBaseUrl. */
  readonly oauthTokenPath: string;
  /** Safe default pacing limits below the provider's official IP-ban thresholds. */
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
    readonly algorithm: "sha256";
    readonly eventToCachePrefixes: (eventName: string) => string[];
  };
}
