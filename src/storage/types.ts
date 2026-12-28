export interface StoredOAuthToken {
  tenantId: string;
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  scope: string;
  expiresAt: number; // epoch ms
  refreshExpiresAt: number; // epoch ms
  updatedAt: number; // epoch ms
}

export interface TokenStatusSummary {
  tenantId: string;
  expiresAt: number;
  refreshExpiresAt: number;
  updatedAt: number;
  expired: boolean;
}

export interface WebhookEventRecord {
  eventId: string;
  tenantId: string;
  event: string;
  companyId: string;
  payloadJson: string;
  receivedAt: number;
}

export interface WebhookDlqRecord {
  id: number;
  eventId: string;
  tenantId: string;
  targetUrl: string;
  payloadJson: string;
  signature: string;
  attempts: number;
  lastError: string;
  status: "failed" | "replayed";
  createdAt: number;
  updatedAt: number;
}

export interface SyncedProduct {
  tenantId: string;
  id: number;
  codigo: string;
  nome: string;
  preco: number;
  estoqueSaldo: number;
  situacao: string;
  tipo: string;
  rawJson: string;
  syncedAt: number;
}

export interface SyncedContact {
  tenantId: string;
  id: number;
  nome: string;
  numeroDocumento: string;
  email: string;
  telefone: string;
  situacao: string;
  rawJson: string;
  syncedAt: number;
}

export interface SyncedOrder {
  tenantId: string;
  id: number;
  numero: string;
  dataPedido: string;
  contatoId: number | null;
  contatoNome: string;
  contatoDocumento: string;
  situacaoId: number | null;
  situacaoValor: string;
  total: number;
  codigoRastreamento: string;
  nfeChave: string;
  nfeNumero: string;
  rawJson: string;
  syncedAt: number;
}

export interface SyncedInvoice {
  tenantId: string;
  id: number;
  numero: string;
  serie: string;
  chaveAcesso: string;
  situacao: string;
  pedidoId: number | null;
  valorNota: number;
  dataEmissao: string;
  linkDanfe: string;
  rawJson: string;
  syncedAt: number;
}

export interface SyncedAccountPayableRecord {
  tenantId: string;
  id: number;
  contatoId: number | null;
  contatoNome: string;
  situacao: string;
  vencimento: string;
  dataEmissao: string;
  valor: number;
  saldo: number;
  historico: string;
  formaPagamentoId: number | null;
  categoriaId: number | null;
  rawJson: string;
  syncedAt: number;
}

export interface SyncedAccountReceivableRecord {
  tenantId: string;
  id: number;
  contatoId: number | null;
  contatoNome: string;
  situacao: string;
  vencimento: string;
  dataEmissao: string;
  valor: number;
  saldo: number;
  historico: string;
  formaPagamentoId: number | null;
  categoriaId: number | null;
  rawJson: string;
  syncedAt: number;
}

export interface CashflowDailyRow {
  day: string;
  inflows: number;
  outflows: number;
  net_balance: number;
  receivables_count: number;
  payables_count: number;
}

export interface SyncedPayment {
  tenantId: string;
  id: string;
  provider: string; // e.g. "mercadopago"
  externalReference: string; // links to sync_orders.numero
  status: string; // approved | pending | in_process | rejected | cancelled | refunded | charged_back
  statusDetail: string;
  paymentMethodId: string; // pix | visa | master | bolbradesco
  paymentTypeId: string; // bank_transfer | credit_card | debit_card | ticket
  transactionAmount: number;
  netReceivedAmount: number;
  feeAmount: number;
  currencyId: string;
  payerEmail: string;
  payerDocument: string;
  dateApproved: string;
  rawJson: string;
  syncedAt: number;
}

export interface SyncedMlItem {
  tenantId: string;
  id: string; // e.g. MLB3849201920
  sku: string; // seller_custom_field or SELLER_SKU attribute
  title: string;
  price: number;
  availableQuantity: number;
  status: string; // active | paused | closed
  permalink: string;
  rawJson: string;
  syncedAt: number;
}

export interface SyncedMlQuestion {
  tenantId: string;
  id: string;
  itemId: string;
  status: string; // UNANSWERED | ANSWERED | CLOSED_UNANSWERED
  text: string;
  answerText: string;
  buyerId: string;
  dateCreated: string;
  rawJson: string;
  syncedAt: number;
}

export interface WhatsAppMessageRecord {
  tenantId: string;
  id: string;
  instanceName: string;
  direction: "inbound" | "outbound";
  remoteJid: string;
  phone: string;
  eventType: string;
  orderNumber: string;
  messageText: string;
  status: string;
  rawJson: string;
  createdAt: number;
}

export interface OpenBotDeliveryRecord {
  tenantId: string;
  deliveryId: string;
  eventType: string;
  mode: "sandbox" | "live";
  authMode: "hmac" | "standard-webhooks" | "bearer";
  targetOrigin: string;
  httpStatus: number;
  status: "accepted" | "duplicate" | "simulated" | "failed";
  attempts: number;
  payloadJson: string;
  responseSnippet: string;
  lastError: string;
  createdAt: number;
  updatedAt: number;
}

export interface AgentesChatDeliveryRecord {
  tenantId: string;
  idempotencyKey: string;
  eventType: string;
  groupKey: string;
  mode: "sandbox" | "live";
  signed: boolean;
  targetOrigin: string;
  httpStatus: number;
  status: "accepted" | "duplicate" | "simulated" | "failed";
  runId: string;
  attempts: number;
  payloadJson: string;
  responseSnippet: string;
  lastError: string;
  createdAt: number;
  updatedAt: number;
}

export interface PixChargeRecord {
  tenantId: string;
  txid: string;
  kind: "cob" | "cobv";
  psp: string;
  status: string;
  orderNumber: string;
  pixKey: string;
  amount: number;
  cbsAmount: number;
  ibsAmount: number;
  estimatedNetAmount: number;
  fiscalAccessKey: string;
  dueDate: string;
  expirationSeconds: number;
  debtorDocument: string;
  debtorName: string;
  locationUrl: string;
  pixCopiaECola: string;
  endToEndId: string;
  rawJson: string;
  createdAt: number;
  updatedAt: number;
}

export interface PixRecurrenceRecord {
  tenantId: string;
  idRec: string;
  psp: string;
  status: string; // CRIADA | APROVADA | REJEITADA | EXPIRADA | CANCELADA
  contractId: string;
  contractObject: string;
  convenio: string;
  periodicidade: string; // SEMANAL | MENSAL | TRIMESTRAL | SEMESTRAL | ANUAL
  startDate: string;
  endDate: string;
  fixedAmount: number | null;
  minAmount: number | null;
  retryPolicy: string; // NAO_PERMITE | PERMITE_3R_7D
  debtorDocument: string;
  debtorName: string;
  payerIspb: string;
  locId: number | null;
  locationUrl: string;
  solicRecId: string;
  solicRecStatus: string;
  rejectionCode: string; // e.g. AP13 | AP14 | AP15
  rejectionReason: string; // e.g. DADOS_BANCARIOS_INVALIDOS or descricao
  rawJson: string;
  createdAt: number;
  updatedAt: number;
}

export interface PixRecurringChargeRecord {
  tenantId: string;
  txid: string;
  idRec: string;
  psp: string;
  status: string; // CRIADA | ATIVA | CONCLUIDA | EXPIRADA | REJEITADA | CANCELADA
  orderNumber: string;
  dueDate: string;
  adjustBusinessDay: boolean;
  amount: number;
  cbsAmount: number;
  ibsAmount: number;
  estimatedNetAmount: number;
  fiscalAccessKey: string;
  attemptsCount: number;
  lastAttemptStatus: string;
  lastRejectionCode: string;
  lastRejectionDesc: string;
  lastSettlementDate: string;
  endToEndId: string;
  rawJson: string;
  createdAt: number;
  updatedAt: number;
}

export interface PixCobVBatchRecord {
  tenantId: string;
  batchId: string;
  psp: string;
  description: string;
  totalItems: number;
  createdItems: number;
  processingItems: number;
  deniedItems: number;
  rawJson: string;
  createdAt: number;
  updatedAt: number;
}

export interface SyncRunRecord {
  id: number;
  tenantId: string;
  resource: string;
  status: string;
  itemsSynced: number;
  startedAt: number;
  finishedAt: number | null;
  errorMessage: string | null;
}

export interface SyncEntityCounts {
  products: number;
  contacts: number;
  orders: number;
  invoices: number;
  accountsPayable: number;
  accountsReceivable: number;
}

export interface BiSummaryResult {
  counts: SyncEntityCounts;
  revenueTotal: number;
  averageTicket: number;
  lowStockCount: number;
  recentDailySales: Array<Record<string, unknown>>;
}

export interface StorageHealthResult {
  ok: boolean;
  driver: "sqlite" | "postgres";
  latencyMs: number;
  tablesFound: string[];
  missingTables: string[];
}

export type MaybePromise<T> = T | Promise<T>;

/**
 * Unified storage contract implemented by both SqliteStore (default embedded)
 * and PostgresStore (native PostgreSQL / Supabase).
 */
export interface StorageAdapter {
  readonly driver: "sqlite" | "postgres";
  init(): MaybePromise<void>;
  close(): MaybePromise<void>;
  checkHealth?(requiredTables?: readonly string[]): MaybePromise<StorageHealthResult>;

  // OAuth tokens & CSRF states
  saveToken(token: StoredOAuthToken): MaybePromise<void>;
  getToken(tenantId: string): MaybePromise<StoredOAuthToken | null>;
  deleteToken(tenantId: string): MaybePromise<void>;
  listTokenStatuses(): MaybePromise<TokenStatusSummary[]>;
  saveOAuthState(state: string, tenantId: string, ttlMs?: number): MaybePromise<void>;
  consumeOAuthState(state: string): MaybePromise<string | null>;

  // Company ID -> Tenant mapping (Bling sends companyId in webhooks across multi-tenant apps)
  mapCompanyToTenant(companyId: string, tenantId: string): MaybePromise<void>;
  getTenantByCompanyId(companyId: string): MaybePromise<string | null>;

  // Daily quotas
  incrementDailyQuota(tenantId: string, dateKey: string): MaybePromise<number>;
  getDailyQuota(tenantId: string, dateKey: string): MaybePromise<number>;

  // Webhooks & Dead-Letter Queue
  recordWebhookEventIfNew(record: WebhookEventRecord): MaybePromise<boolean>;
  listRecentWebhooks(limit?: number): MaybePromise<WebhookEventRecord[]>;
  insertWebhookDlq(entry: Omit<WebhookDlqRecord, "id">): MaybePromise<number>;
  listWebhookDlq(
    status?: "failed" | "replayed",
    limit?: number
  ): MaybePromise<WebhookDlqRecord[]>;
  getWebhookDlqById(id: number): MaybePromise<WebhookDlqRecord | null>;
  updateWebhookDlqStatus(
    id: number,
    status: "failed" | "replayed",
    attempts: number,
    lastError: string
  ): MaybePromise<void>;

  // SQL / BI Sync Mirror
  upsertProduct(
    p: SyncedProduct,
    options?: { preserveExistingStock?: boolean }
  ): MaybePromise<void>;
  deleteProduct(tenantId: string, productId: number): MaybePromise<void>;
  updateProductStock(
    tenantId: string,
    productId: number,
    saldo: number,
    sku?: string
  ): MaybePromise<void>;
  updateProductPrice(
    tenantId: string,
    productId: number,
    preco: number
  ): MaybePromise<void>;
  upsertContact(c: SyncedContact): MaybePromise<void>;
  upsertOrder(o: SyncedOrder): MaybePromise<void>;
  updateOrderTracking(
    tenantId: string,
    orderId: number,
    codigoRastreamento: string
  ): MaybePromise<void>;
  deleteOrder(tenantId: string, orderId: number): MaybePromise<void>;
  upsertInvoice(i: SyncedInvoice): MaybePromise<void>;
  deleteInvoice(tenantId: string, invoiceId: number): MaybePromise<void>;
  upsertAccountPayable(record: SyncedAccountPayableRecord): MaybePromise<void>;
  deleteAccountPayable(tenantId: string, id: number): MaybePromise<void>;
  upsertAccountReceivable(record: SyncedAccountReceivableRecord): MaybePromise<void>;
  deleteAccountReceivable(tenantId: string, id: number): MaybePromise<void>;
  listAccountsPayable(
    tenantId: string,
    filters?: { situacao?: string; from?: string; to?: string; limit?: number }
  ): MaybePromise<SyncedAccountPayableRecord[]>;
  listAccountsReceivable(
    tenantId: string,
    filters?: { situacao?: string; from?: string; to?: string; limit?: number }
  ): MaybePromise<SyncedAccountReceivableRecord[]>;
  startSyncRun(tenantId: string, resource: string): MaybePromise<number>;
  finishSyncRun(
    id: number,
    status: "completed" | "failed",
    itemsSynced: number,
    errorMessage?: string
  ): MaybePromise<void>;
  listSyncRuns(tenantId: string, limit?: number): MaybePromise<SyncRunRecord[]>;
  getLastCompletedSyncAt(tenantId: string, resource: string): MaybePromise<number | null>;

  // BI & Pós-Venda Assist queries
  getSyncCounts(tenantId: string): MaybePromise<SyncEntityCounts>;
  getBiSummary(tenantId: string): MaybePromise<BiSummaryResult>;
  getSalesDaily(tenantId: string, limit?: number): MaybePromise<Array<Record<string, unknown>>>;
  getCashflowDaily(
    tenantId: string,
    filters?: { from?: string; to?: string; limit?: number }
  ): MaybePromise<CashflowDailyRow[]>;
  getLowStockProducts(
    tenantId: string,
    threshold?: number,
    limit?: number
  ): MaybePromise<Array<Record<string, unknown>>>;
  searchOrders(
    tenantId: string,
    filters: { numero?: string; documento?: string; status?: string; limit?: number }
  ): MaybePromise<Array<Record<string, unknown>>>;
  searchProducts(
    tenantId: string,
    query: string,
    limit?: number
  ): MaybePromise<Array<Record<string, unknown>>>;
  listProductsForAudit(
    tenantId: string,
    limit?: number
  ): MaybePromise<Array<{ id: number; codigo: string; nome: string; preco: number; situacao: string; rawJson: string }>>;

  // Payment Gateway Mirror & ERP Order Reconciliation (Mercado Pago)
  upsertPayment(payment: SyncedPayment): MaybePromise<void>;
  getPaymentById(tenantId: string, paymentId: string): MaybePromise<SyncedPayment | null>;
  listPayments(
    tenantId: string,
    filters?: { externalReference?: string; status?: string; limit?: number }
  ): MaybePromise<SyncedPayment[]>;
  getPaymentReconciliation(
    tenantId: string,
    filters?: { status?: string; limit?: number }
  ): MaybePromise<Array<Record<string, unknown>>>;

  // Mercado Livre Mirror (Listings, Pre-Sale Questions & ERP Stock/Price Drift)
  upsertMlItem(item: SyncedMlItem): MaybePromise<void>;
  listMlItems(tenantId: string, limit?: number): MaybePromise<SyncedMlItem[]>;
  getMlStockDrift(
    tenantId: string,
    filters?: { status?: string; limit?: number }
  ): MaybePromise<Array<Record<string, unknown>>>;
  upsertMlQuestion(question: SyncedMlQuestion): MaybePromise<void>;
  listMlQuestions(
    tenantId: string,
    filters?: { status?: string; limit?: number }
  ): MaybePromise<SyncedMlQuestion[]>;

  // WhatsApp / Evolution API Message Log & Customer Phone Lookup
  findContactByIdOrDocument(
    tenantId: string,
    params: { contactId?: number | null; documento?: string }
  ): MaybePromise<SyncedContact | null>;
  insertWhatsAppMessage(msg: WhatsAppMessageRecord): MaybePromise<void>;
  listWhatsAppMessages(
    tenantId: string,
    filters?: {
      phone?: string;
      orderNumber?: string;
      direction?: "inbound" | "outbound";
      limit?: number;
    }
  ): MaybePromise<WhatsAppMessageRecord[]>;
  hasSentOrderNotification(
    tenantId: string,
    orderNumber: string,
    eventType: string
  ): MaybePromise<boolean>;

  // OpenBot Webhook Routine Deliveries & Idempotency Log
  upsertOpenBotDelivery(record: OpenBotDeliveryRecord): MaybePromise<void>;
  getOpenBotDelivery(
    tenantId: string,
    deliveryId: string
  ): MaybePromise<OpenBotDeliveryRecord | null>;
  listOpenBotDeliveries(
    tenantId: string,
    filters?: {
      eventType?: string;
      status?: "accepted" | "duplicate" | "simulated" | "failed";
      limit?: number;
    }
  ): MaybePromise<OpenBotDeliveryRecord[]>;

  // agentes.chat Routine Hook Deliveries & Idempotency-Key Log (ADR 0106)
  upsertAgentesChatDelivery(record: AgentesChatDeliveryRecord): MaybePromise<void>;
  getAgentesChatDelivery(
    tenantId: string,
    idempotencyKey: string
  ): MaybePromise<AgentesChatDeliveryRecord | null>;
  listAgentesChatDeliveries(
    tenantId: string,
    filters?: {
      eventType?: string;
      groupKey?: string;
      status?: "accepted" | "duplicate" | "simulated" | "failed";
      limit?: number;
    }
  ): MaybePromise<AgentesChatDeliveryRecord[]>;

  // Bacen Pix API v2.11.0 Charges Mirror (Cob / CobV + Tax Split)
  upsertPixCharge(record: PixChargeRecord): MaybePromise<void>;
  getPixCharge(tenantId: string, txid: string): MaybePromise<PixChargeRecord | null>;
  listPixCharges(
    tenantId: string,
    filters?: {
      kind?: "cob" | "cobv";
      status?: string;
      orderNumber?: string;
      limit?: number;
    }
  ): MaybePromise<PixChargeRecord[]>;

  // Bacen Pix API v2.11.0 Phase 2 — Pix Automático (/rec, /solicrec, /cobr) & Batch /lotecobv
  upsertPixRecurrence(record: PixRecurrenceRecord): MaybePromise<void>;
  getPixRecurrence(tenantId: string, idRec: string): MaybePromise<PixRecurrenceRecord | null>;
  getPixRecurrenceBySolicRecId(
    tenantId: string,
    solicRecId: string
  ): MaybePromise<PixRecurrenceRecord | null>;
  listPixRecurrences(
    tenantId: string,
    filters?: {
      status?: string;
      contractId?: string;
      convenio?: string;
      limit?: number;
    }
  ): MaybePromise<PixRecurrenceRecord[]>;

  upsertPixRecurringCharge(record: PixRecurringChargeRecord): MaybePromise<void>;
  getPixRecurringCharge(
    tenantId: string,
    txid: string
  ): MaybePromise<PixRecurringChargeRecord | null>;
  listPixRecurringCharges(
    tenantId: string,
    filters?: {
      idRec?: string;
      status?: string;
      limit?: number;
    }
  ): MaybePromise<PixRecurringChargeRecord[]>;

  upsertPixCobVBatch(record: PixCobVBatchRecord): MaybePromise<void>;
  getPixCobVBatch(tenantId: string, batchId: string): MaybePromise<PixCobVBatchRecord | null>;
  listPixCobVBatches(tenantId: string, limit?: number): MaybePromise<PixCobVBatchRecord[]>;

  // MCP Human-in-the-Loop Write Approval Gate & Immutable Audit Log
  insertMcpApproval(record: McpPendingApprovalRecord): MaybePromise<void>;
  getMcpApproval(id: string): MaybePromise<McpPendingApprovalRecord | null>;
  listMcpApprovals(filters?: {
    tenantId?: string;
    status?: McpApprovalStatus;
    limit?: number;
  }): MaybePromise<McpPendingApprovalRecord[]>;
  transitionMcpApproval(params: {
    id: string;
    fromStatuses: McpApprovalStatus[];
    toStatus: McpApprovalStatus;
    decisionBy?: string;
    decisionNote?: string;
    executionResultJson?: string;
    decidedAt?: number;
    executedAt?: number;
  }): MaybePromise<boolean>;
  updateMcpApprovalResult(id: string, executionResultJson: string): MaybePromise<void>;
  insertMcpApprovalAudit(record: Omit<McpApprovalAuditRecord, "id">): MaybePromise<void>;
  listMcpApprovalAudit(filters?: {
    tenantId?: string;
    approvalId?: string;
    toolName?: string;
    limit?: number;
  }): MaybePromise<McpApprovalAuditRecord[]>;

  // Compliance / LGPD (DSAR Anonymization, Retention Pruning & Immutable Audit Log)
  anonymizeCustomerPii(input: LgpdAnonymizeInput): MaybePromise<LgpdAnonymizeResult>;
  pruneRetentionData(input: RetentionPruneInput): MaybePromise<RetentionPruneResult>;
  listPrivacyAudit(filters?: {
    tenantId?: string;
    action?: PrivacyAuditAction;
    limit?: number;
  }): MaybePromise<PrivacyAuditRecord[]>;
}

export type PrivacyAuditAction = "anonymize" | "retention_prune";

export interface LgpdAnonymizeInput {
  tenantId: string;
  documento?: string;
  email?: string;
  phone?: string;
  actor?: string;
  reason?: string;
}

export interface LgpdAnonymizeCounts {
  syncContacts: number;
  syncOrders: number;
  syncPayments: number;
  pixCharges: number;
  whatsappMessages: number;
  accountsPayable: number;
  accountsReceivable: number;
}

export interface LgpdAnonymizeResult {
  tenantId: string;
  subjectDigest: string;
  anonymizedLabel: string;
  actor: string;
  counts: LgpdAnonymizeCounts;
  totalAffected: number;
  executedAt: number;
}

export interface RetentionPruneInput {
  tenantId?: string;
  retentionDaysWebhooks?: number;
  retentionDaysWhatsapp?: number;
  retentionDaysOpenbot?: number;
  dryRun?: boolean;
  actor?: string;
  nowMs?: number;
}

export interface RetentionPruneResult {
  tenantId: string | null;
  dryRun: boolean;
  actor: string;
  retentionDays: {
    webhooks: number;
    whatsapp: number;
    openbot: number;
  };
  deleted: {
    webhookEvents: number;
    webhookDlq: number;
    whatsappMessages: number;
    openbotDeliveries: number;
    agentesChatDeliveries: number;
  };
  totalDeleted: number;
  executedAt: number;
}

export interface PrivacyAuditRecord {
  id: number;
  tenantId: string;
  action: PrivacyAuditAction;
  actor: string;
  subjectDigest: string;
  summaryJson: string;
  createdAt: number;
}

export type McpApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "executed"
  | "expired";

export interface McpPendingApprovalRecord {
  id: string;
  tenantId: string;
  toolName: string;
  argsDigest: string;
  argsJson: string;
  argsPreviewJson: string;
  callerIdentity: string;
  amountBrl: number | null;
  status: McpApprovalStatus;
  decisionBy: string;
  decisionNote: string;
  executionResultJson: string;
  expiresAt: number;
  createdAt: number;
  decidedAt: number | null;
  executedAt: number | null;
}

export type McpApprovalAuditEvent =
  | "requested"
  | "auto_approved_below_threshold"
  | "approved"
  | "rejected"
  | "executed"
  | "execution_failed"
  | "expired"
  | "replay_blocked";

export interface McpApprovalAuditRecord {
  id: number;
  approvalId: string;
  tenantId: string;
  toolName: string;
  callerIdentity: string;
  argsDigest: string;
  event: McpApprovalAuditEvent;
  actor: string;
  outcome: string;
  createdAt: number;
}
