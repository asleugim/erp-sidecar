export { loadConfig, type SidecarConfig } from "./config.js";
export { MetricsRegistry } from "./core/metrics.js";
export {
  OAuthManager,
  type UpstreamHttpResponse,
  type UpstreamTransport,
} from "./core/oauth-manager.js";
export {
  BlingDateRangeError,
  BlingGatewayProxy,
  LiveUpstreamTransport,
  validateBlingDateRangeParams,
  type ProxyRequestInput,
  type ProxyResult,
} from "./core/proxy.js";
export {
  CircuitBreakerOpenError,
  QuotaExceededError,
  TenantRateLimiter,
  type RateLimiterOptions,
} from "./core/rate-limiter.js";
export {
  ResponseCache,
  webhookEventToResourcePrefixes,
} from "./core/response-cache.js";
export {
  WebhookHub,
  WebhookSignatureError,
  type BlingWebhookPayload,
  type WebhookProcessResult,
} from "./core/webhook-hub.js";
export {
  AssistService,
  type SanitizedOrderStatus,
  type SanitizedProductStock,
} from "./modules/assist-service.js";
export {
  renderDashboardHtml,
  type DashboardUiOptions,
} from "./modules/dashboard-ui.js";
export {
  EvolutionApiService,
  EvolutionWebhookAuthError,
  extractEvolutionMessageText,
  normalizeBrazilPhone,
  resolveEvolutionRemoteJid,
  type EvolutionFetcher,
  type EvolutionFetchResponse,
  type EvolutionSendMediaInput,
  type EvolutionSendTextInput,
  type EvolutionWebhookIngestInput,
  type ResolvedEvolutionJid,
} from "./modules/evolution-service.js";
export {
  runHomologationFlow,
  type HomologationReport,
} from "./modules/homologation-runner.js";
export {
  SidecarMcpServer,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpResourceDefinition,
  type McpToolDefinition,
} from "./modules/mcp-server.js";
export {
  MercadoLivreService,
  MercadoLivreWebhookError,
  type MlEnrichedQuestion,
  type MlFetcher,
  type MlFetchResponse,
  type MlWebhookIngestInput,
  type MlWebhookPayload,
} from "./modules/mercadolivre-service.js";
export {
  MercadoPagoService,
  MercadoPagoSignatureError,
  type CreateCheckoutPreferenceInput,
  type CreatePixInput,
  type MpFetcher,
  type MpFetchResponse,
  type MpWebhookIngestInput,
} from "./modules/mercadopago-service.js";
export {
  OlistSandboxServer,
  type OlistSandboxOptions,
} from "./modules/olist-sandbox-server.js";
export {
  RtcBridgeService,
  RtcServiceUnavailableError,
  type RtcCatalogAuditItem,
  type RtcCatalogAuditReport,
  type RtcFetcher,
  type RtcRegime,
  type RtcSimulateInput,
  type RtcSimulationItemInput,
  type RtcStatusReport,
  type RtcUnifiedBaseInput,
} from "./modules/rtc-bridge.js";
export {
  BlingSandboxServer,
  type BlingSandboxOptions,
} from "./modules/sandbox-server.js";
export {
  BlingSyncEngine,
  splitDateRangeIntoYearlyChunks,
  type SyncExecutionReport,
  type SyncMode,
  type SyncOptions,
  type SyncResource,
} from "./modules/sync-engine.js";
export {
  blingV3Preset,
  getProviderPreset,
  listProviderPresets,
  mercadoLivrePreset,
  mercadoLivreTopicToPrefixes,
  olistV3Preset,
  olistWebhookEventToPrefixes,
  registerProviderPreset,
  type ErpProviderPreset,
} from "./providers/index.js";
export { createSidecarApp, type SidecarRuntime } from "./server.js";
export {
  buildMercadoPagoManifest,
  decryptSecret,
  encryptSecret,
  generatePkcePair,
  signBlingWebhook,
  signMercadoPagoWebhook,
  verifyBlingWebhookSignature,
  verifyMercadoPagoWebhookSignature,
} from "./storage/crypto.js";
export {
  PostgresStore,
  type PgQueryExecutor,
  type PgQueryResult,
  type PostgresStoreOptions,
} from "./storage/postgres-store.js";
export { SqliteStore } from "./storage/sqlite-store.js";
export type {
  BiSummaryResult,
  StorageAdapter,
  StoredOAuthToken,
  SyncEntityCounts,
  SyncedContact,
  SyncedInvoice,
  SyncedMlItem,
  SyncedMlQuestion,
  SyncedOrder,
  SyncedPayment,
  SyncedProduct,
  SyncRunRecord,
  TokenStatusSummary,
  WebhookDlqRecord,
  WebhookEventRecord,
  WhatsAppMessageRecord,
} from "./storage/types.js";
