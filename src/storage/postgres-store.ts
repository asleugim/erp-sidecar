import pg from "pg";
import { logErrorKind } from "../core/log-route.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import {
  expandBrazilPhoneVariants,
  LGPD_REDACTED_MARKER,
  normalizeDocumentDigits,
  normalizeEmail,
  normalizeLgpdTarget,
  scrubRawJsonForLgpd,
} from "../modules/privacy.js";
import type {
  AgentesChatDeliveryRecord,
  BiSummaryResult,
  CashflowDailyRow,
  LgpdAnonymizeCounts,
  LgpdAnonymizeInput,
  LgpdAnonymizeResult,
  McpApprovalAuditEvent,
  McpApprovalAuditRecord,
  McpApprovalStatus,
  McpPendingApprovalRecord,
  OpenBotDeliveryRecord,
  PixChargeRecord,
  PixCobVBatchRecord,
  PixRecurrenceRecord,
  PixRecurringChargeRecord,
  PrivacyAuditAction,
  PrivacyAuditRecord,
  RetentionPruneInput,
  RetentionPruneResult,
  StorageAdapter,
  StorageHealthResult,
  StoredOAuthToken,
  SyncEntityCounts,
  SyncedAccountPayableRecord,
  SyncedAccountReceivableRecord,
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
} from "./types.js";

const { Pool } = pg;

export interface PgQueryResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number | null;
}

export interface PgQueryExecutor {
  query(text: string, params?: unknown[]): Promise<PgQueryResult>;
  end(): Promise<void>;
}

export interface PostgresStoreOptions {
  connectionString: string;
  ssl?: boolean;
  sslRejectUnauthorized?: boolean;
  maxPoolSize?: number;
  statementTimeoutMs?: number;
  encryptionKey?: string;
  executor?: PgQueryExecutor;
}

/**
 * Native PostgreSQL / Supabase storage adapter for ERP Sidecar.
 *
 * Follows Postgres & Supabase best practices:
 * - Compatible with Supabase Supavisor Transaction Pooler (port 6543)
 * - Uses BIGINT GENERATED ALWAYS AS IDENTITY, TIMESTAMPTZ, NUMERIC(14,2), and JSONB
 * - Composite tenant-first B-Tree & partial indexes for low-stock and failed DLQ lookups
 * - Atomic ON CONFLICT upserts for multi-replica rate quotas and webhook idempotency
 */
export class PostgresStore implements StorageAdapter {
  readonly driver = "postgres" as const;
  private readonly pool: PgQueryExecutor;
  private readonly encryptionKey?: string;
  private initialized = false;

  constructor(options: PostgresStoreOptions) {
    this.encryptionKey = options.encryptionKey;

    if (options.executor) {
      this.pool = options.executor;
    } else {
      let inferredSsl = false;
      try {
        const parsed = new URL(options.connectionString);
        const host = parsed.hostname.toLowerCase();
        const isSupabaseHost =
          host === "supabase.co" ||
          host.endsWith(".supabase.co") ||
          host === "supabase.com" ||
          host.endsWith(".supabase.com");
        const requiresSslParam =
          parsed.searchParams.get("sslmode")?.toLowerCase() === "require";
        inferredSsl = isSupabaseHost || requiresSslParam;
      } catch {
        inferredSsl = false;
      }
      const shouldUseSsl = options.ssl ?? inferredSsl;
      const statementTimeoutMs = options.statementTimeoutMs ?? 30_000;

      const pgPool = new Pool({
        connectionString: options.connectionString,
        max: options.maxPoolSize ?? 10,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000,
        statement_timeout: statementTimeoutMs,
        query_timeout: statementTimeoutMs,
        allowExitOnIdle: true,
        ssl: shouldUseSsl
          ? { rejectUnauthorized: options.sslRejectUnauthorized ?? false }
          : undefined,
      });

      // Prevent unhandled 'error' events on dropped idle connections from crashing the process
      pgPool.on("error", (err) => {
        console.error(`[erp-sidecar] Postgres idle client error: ${logErrorKind(err)}`);
      });

      this.pool = pgPool as unknown as PgQueryExecutor;
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;

    const statements = [
      `CREATE TABLE IF NOT EXISTS oauth_tokens (
        tenant_id TEXT PRIMARY KEY,
        access_token TEXT NOT NULL,
        refresh_token TEXT NOT NULL,
        token_type TEXT NOT NULL DEFAULT 'Bearer',
        scope TEXT NOT NULL DEFAULT '',
        expires_at TIMESTAMPTZ NOT NULL,
        refresh_expires_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS oauth_states (
        state TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states (expires_at)`,
      `CREATE TABLE IF NOT EXISTS company_tenants (
        company_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS daily_quotas (
        tenant_id TEXT NOT NULL,
        date_key DATE NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (tenant_id, date_key)
      )`,
      `CREATE TABLE IF NOT EXISTS webhook_events (
        event_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        event TEXT NOT NULL,
        company_id TEXT NOT NULL DEFAULT '',
        payload_json JSONB NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_webhook_events_received ON webhook_events (received_at DESC)`,
      `CREATE TABLE IF NOT EXISTS webhook_dlq (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        event_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        target_url TEXT NOT NULL,
        payload_json JSONB NOT NULL,
        signature TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 1,
        last_error TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'failed',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_webhook_dlq_failed ON webhook_dlq (created_at DESC) WHERE status = 'failed'`,
      `CREATE TABLE IF NOT EXISTS sync_products (
        tenant_id TEXT NOT NULL,
        id BIGINT NOT NULL,
        codigo TEXT NOT NULL DEFAULT '',
        nome TEXT NOT NULL DEFAULT '',
        preco NUMERIC(14, 2) NOT NULL DEFAULT 0,
        estoque_saldo NUMERIC(14, 4) NOT NULL DEFAULT 0,
        situacao TEXT NOT NULL DEFAULT 'A',
        tipo TEXT NOT NULL DEFAULT 'P',
        raw_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_products_codigo ON sync_products (tenant_id, codigo)`,
      `CREATE INDEX IF NOT EXISTS idx_sync_products_low_stock ON sync_products (tenant_id, estoque_saldo ASC) WHERE situacao = 'A' AND estoque_saldo <= 10`,
      `CREATE TABLE IF NOT EXISTS sync_contacts (
        tenant_id TEXT NOT NULL,
        id BIGINT NOT NULL,
        nome TEXT NOT NULL DEFAULT '',
        numero_documento TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        telefone TEXT NOT NULL DEFAULT '',
        situacao TEXT NOT NULL DEFAULT 'A',
        raw_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_contacts_doc ON sync_contacts (tenant_id, numero_documento)`,
      `CREATE TABLE IF NOT EXISTS sync_orders (
        tenant_id TEXT NOT NULL,
        id BIGINT NOT NULL,
        numero TEXT NOT NULL DEFAULT '',
        data_pedido TEXT NOT NULL DEFAULT '',
        contato_id BIGINT,
        contato_nome TEXT NOT NULL DEFAULT '',
        contato_documento TEXT NOT NULL DEFAULT '',
        situacao_id BIGINT,
        situacao_valor TEXT NOT NULL DEFAULT '',
        total NUMERIC(14, 2) NOT NULL DEFAULT 0,
        codigo_rastreamento TEXT NOT NULL DEFAULT '',
        nfe_chave TEXT NOT NULL DEFAULT '',
        nfe_numero TEXT NOT NULL DEFAULT '',
        raw_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_orders_numero ON sync_orders (tenant_id, numero)`,
      `CREATE INDEX IF NOT EXISTS idx_sync_orders_date ON sync_orders (tenant_id, data_pedido DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_sync_orders_doc_digits ON sync_orders (tenant_id, regexp_replace(contato_documento, '[^0-9]', '', 'g'))`,
      `CREATE TABLE IF NOT EXISTS sync_invoices (
        tenant_id TEXT NOT NULL,
        id BIGINT NOT NULL,
        numero TEXT NOT NULL DEFAULT '',
        serie TEXT NOT NULL DEFAULT '',
        chave_acesso TEXT NOT NULL DEFAULT '',
        situacao TEXT NOT NULL DEFAULT '',
        pedido_id BIGINT,
        valor_nota NUMERIC(14, 2) NOT NULL DEFAULT 0,
        data_emissao TEXT NOT NULL DEFAULT '',
        link_danfe TEXT NOT NULL DEFAULT '',
        raw_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_invoices_pedido ON sync_invoices (tenant_id, pedido_id)`,
      `CREATE TABLE IF NOT EXISTS sync_accounts_payable (
        tenant_id TEXT NOT NULL,
        id BIGINT NOT NULL,
        contato_id BIGINT,
        contato_nome TEXT NOT NULL DEFAULT '',
        situacao TEXT NOT NULL DEFAULT '',
        vencimento TEXT NOT NULL DEFAULT '',
        data_emissao TEXT NOT NULL DEFAULT '',
        valor NUMERIC(14, 2) NOT NULL DEFAULT 0,
        saldo NUMERIC(14, 2) NOT NULL DEFAULT 0,
        historico TEXT NOT NULL DEFAULT '',
        forma_pagamento_id BIGINT,
        categoria_id BIGINT,
        raw_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_accounts_payable_vencimento ON sync_accounts_payable (tenant_id, vencimento DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_sync_accounts_payable_situacao ON sync_accounts_payable (tenant_id, situacao)`,
      `CREATE TABLE IF NOT EXISTS sync_accounts_receivable (
        tenant_id TEXT NOT NULL,
        id BIGINT NOT NULL,
        contato_id BIGINT,
        contato_nome TEXT NOT NULL DEFAULT '',
        situacao TEXT NOT NULL DEFAULT '',
        vencimento TEXT NOT NULL DEFAULT '',
        data_emissao TEXT NOT NULL DEFAULT '',
        valor NUMERIC(14, 2) NOT NULL DEFAULT 0,
        saldo NUMERIC(14, 2) NOT NULL DEFAULT 0,
        historico TEXT NOT NULL DEFAULT '',
        forma_pagamento_id BIGINT,
        categoria_id BIGINT,
        raw_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_accounts_receivable_vencimento ON sync_accounts_receivable (tenant_id, vencimento DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_sync_accounts_receivable_situacao ON sync_accounts_receivable (tenant_id, situacao)`,
      `CREATE TABLE IF NOT EXISTS sync_payments (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'mercadopago',
        external_reference TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        status_detail TEXT NOT NULL DEFAULT '',
        payment_method_id TEXT NOT NULL DEFAULT '',
        payment_type_id TEXT NOT NULL DEFAULT '',
        transaction_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        net_received_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        fee_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        currency_id TEXT NOT NULL DEFAULT 'BRL',
        payer_email TEXT NOT NULL DEFAULT '',
        payer_document TEXT NOT NULL DEFAULT '',
        date_approved TEXT NOT NULL DEFAULT '',
        raw_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_payments_extref ON sync_payments (tenant_id, external_reference)`,
      `CREATE INDEX IF NOT EXISTS idx_sync_payments_status ON sync_payments (tenant_id, status)`,
      `CREATE TABLE IF NOT EXISTS sync_ml_items (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        sku TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        price NUMERIC(14, 2) NOT NULL DEFAULT 0,
        available_quantity INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        permalink TEXT NOT NULL DEFAULT '',
        raw_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_ml_items_sku ON sync_ml_items (tenant_id, LOWER(sku))`,
      `CREATE TABLE IF NOT EXISTS sync_ml_questions (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        item_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'UNANSWERED',
        text TEXT NOT NULL DEFAULT '',
        answer_text TEXT NOT NULL DEFAULT '',
        buyer_id TEXT NOT NULL DEFAULT '',
        date_created TEXT NOT NULL DEFAULT '',
        raw_json JSONB NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_ml_questions_unanswered ON sync_ml_questions (tenant_id, date_created DESC) WHERE status = 'UNANSWERED'`,
      `CREATE TABLE IF NOT EXISTS whatsapp_messages (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        instance_name TEXT NOT NULL DEFAULT '',
        direction TEXT NOT NULL,
        remote_jid TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        event_type TEXT NOT NULL DEFAULT '',
        order_number TEXT NOT NULL DEFAULT '',
        message_text TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'sent',
        raw_json JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_created ON whatsapp_messages (tenant_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone ON whatsapp_messages (tenant_id, phone, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_order ON whatsapp_messages (tenant_id, order_number, event_type)`,
      `CREATE TABLE IF NOT EXISTS openbot_deliveries (
        tenant_id TEXT NOT NULL,
        delivery_id TEXT NOT NULL,
        event_type TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'sandbox',
        auth_mode TEXT NOT NULL DEFAULT 'hmac',
        target_origin TEXT NOT NULL DEFAULT '',
        http_status INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'simulated',
        attempts INTEGER NOT NULL DEFAULT 1,
        payload_json JSONB NOT NULL,
        response_snippet TEXT NOT NULL DEFAULT '',
        last_error TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, delivery_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_openbot_deliveries_created ON openbot_deliveries (tenant_id, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_openbot_deliveries_event ON openbot_deliveries (tenant_id, event_type, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS agentes_chat_deliveries (
        tenant_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        event_type TEXT NOT NULL DEFAULT '',
        group_key TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'sandbox',
        signed BOOLEAN NOT NULL DEFAULT FALSE,
        target_origin TEXT NOT NULL DEFAULT '',
        http_status INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'simulated',
        run_id TEXT NOT NULL DEFAULT '',
        attempts INTEGER NOT NULL DEFAULT 1,
        payload_json JSONB NOT NULL,
        response_snippet TEXT NOT NULL DEFAULT '',
        last_error TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, idempotency_key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_agentes_chat_deliveries_created ON agentes_chat_deliveries (tenant_id, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_agentes_chat_deliveries_event ON agentes_chat_deliveries (tenant_id, event_type, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_agentes_chat_deliveries_group ON agentes_chat_deliveries (tenant_id, group_key, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS pix_charges (
        tenant_id TEXT NOT NULL,
        txid TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'cob',
        psp TEXT NOT NULL DEFAULT 'generic-bacen',
        status TEXT NOT NULL DEFAULT 'ATIVA',
        order_number TEXT NOT NULL DEFAULT '',
        pix_key TEXT NOT NULL DEFAULT '',
        amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        cbs_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        ibs_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        estimated_net_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        fiscal_access_key TEXT NOT NULL DEFAULT '',
        due_date TEXT NOT NULL DEFAULT '',
        expiration_seconds INTEGER NOT NULL DEFAULT 3600,
        debtor_document TEXT NOT NULL DEFAULT '',
        debtor_name TEXT NOT NULL DEFAULT '',
        location_url TEXT NOT NULL DEFAULT '',
        pix_copia_e_cola TEXT NOT NULL DEFAULT '',
        end_to_end_id TEXT NOT NULL DEFAULT '',
        raw_json JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, txid)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pix_charges_order ON pix_charges (tenant_id, order_number)`,
      `CREATE INDEX IF NOT EXISTS idx_pix_charges_status ON pix_charges (tenant_id, status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS pix_recurrences (
        tenant_id TEXT NOT NULL DEFAULT 'default',
        id_rec TEXT NOT NULL,
        psp TEXT NOT NULL DEFAULT 'generic-bacen',
        status TEXT NOT NULL DEFAULT 'CRIADA',
        contract_id TEXT NOT NULL DEFAULT '',
        contract_object TEXT NOT NULL DEFAULT '',
        convenio TEXT NOT NULL DEFAULT '',
        periodicidade TEXT NOT NULL DEFAULT 'MENSAL',
        start_date TEXT NOT NULL DEFAULT '',
        end_date TEXT NOT NULL DEFAULT '',
        fixed_amount NUMERIC(14, 2),
        min_amount NUMERIC(14, 2),
        retry_policy TEXT NOT NULL DEFAULT 'NAO_PERMITE',
        debtor_document TEXT NOT NULL DEFAULT '',
        debtor_name TEXT NOT NULL DEFAULT '',
        payer_ispb TEXT NOT NULL DEFAULT '',
        loc_id BIGINT,
        location_url TEXT NOT NULL DEFAULT '',
        solic_rec_id TEXT NOT NULL DEFAULT '',
        solic_rec_status TEXT NOT NULL DEFAULT '',
        rejection_code TEXT NOT NULL DEFAULT '',
        rejection_reason TEXT NOT NULL DEFAULT '',
        raw_json JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, id_rec)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pix_recurrences_status ON pix_recurrences (tenant_id, status, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_pix_recurrences_contract ON pix_recurrences (tenant_id, contract_id)`,
      `CREATE INDEX IF NOT EXISTS idx_pix_recurrences_solic ON pix_recurrences (tenant_id, solic_rec_id)`,
      `CREATE TABLE IF NOT EXISTS pix_recurring_charges (
        tenant_id TEXT NOT NULL DEFAULT 'default',
        txid TEXT NOT NULL,
        id_rec TEXT NOT NULL,
        psp TEXT NOT NULL DEFAULT 'generic-bacen',
        status TEXT NOT NULL DEFAULT 'CRIADA',
        order_number TEXT NOT NULL DEFAULT '',
        due_date TEXT NOT NULL DEFAULT '',
        adjust_business_day BOOLEAN NOT NULL DEFAULT TRUE,
        amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        cbs_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        ibs_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        estimated_net_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
        fiscal_access_key TEXT NOT NULL DEFAULT '',
        attempts_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_status TEXT NOT NULL DEFAULT '',
        last_rejection_code TEXT NOT NULL DEFAULT '',
        last_rejection_desc TEXT NOT NULL DEFAULT '',
        last_settlement_date TEXT NOT NULL DEFAULT '',
        end_to_end_id TEXT NOT NULL DEFAULT '',
        raw_json JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, txid)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pix_recurring_charges_rec ON pix_recurring_charges (tenant_id, id_rec, updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_pix_recurring_charges_status ON pix_recurring_charges (tenant_id, status, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS pix_cobv_batches (
        tenant_id TEXT NOT NULL DEFAULT 'default',
        batch_id TEXT NOT NULL,
        psp TEXT NOT NULL DEFAULT 'generic-bacen',
        description TEXT NOT NULL DEFAULT '',
        total_items INTEGER NOT NULL DEFAULT 0,
        created_items INTEGER NOT NULL DEFAULT 0,
        processing_items INTEGER NOT NULL DEFAULT 0,
        denied_items INTEGER NOT NULL DEFAULT 0,
        raw_json JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, batch_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pix_cobv_batches_updated ON pix_cobv_batches (tenant_id, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS mcp_pending_approvals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        args_digest TEXT NOT NULL,
        args_json JSONB NOT NULL,
        args_preview_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        caller_identity TEXT NOT NULL DEFAULT 'unknown',
        amount_brl NUMERIC(14, 2),
        status TEXT NOT NULL DEFAULT 'pending',
        decision_by TEXT NOT NULL DEFAULT '',
        decision_note TEXT NOT NULL DEFAULT '',
        execution_result_json TEXT NOT NULL DEFAULT '',
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        decided_at TIMESTAMPTZ,
        executed_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_mcp_approvals_status ON mcp_pending_approvals (status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_mcp_approvals_tenant ON mcp_pending_approvals (tenant_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS mcp_approval_audit_log (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        approval_id TEXT NOT NULL DEFAULT '',
        tenant_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        caller_identity TEXT NOT NULL DEFAULT 'unknown',
        args_digest TEXT NOT NULL,
        event TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT '',
        outcome TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_mcp_audit_created ON mcp_approval_audit_log (created_at DESC, id DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_mcp_audit_approval ON mcp_approval_audit_log (approval_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS privacy_audit_log (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        action TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT 'admin',
        subject_digest TEXT NOT NULL DEFAULT '',
        summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS idx_privacy_audit_created ON privacy_audit_log (created_at DESC, id DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_privacy_audit_tenant ON privacy_audit_log (tenant_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS sync_runs (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        resource TEXT NOT NULL,
        status TEXT NOT NULL,
        items_synced INTEGER NOT NULL DEFAULT 0,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        finished_at TIMESTAMPTZ,
        error_message TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_runs_tenant_started ON sync_runs (tenant_id, started_at DESC)`,
      `CREATE OR REPLACE VIEW vw_sales_daily AS
       SELECT
         tenant_id,
         LEFT(data_pedido, 10) AS day,
         COUNT(*)::INTEGER AS orders_count,
         ROUND(SUM(total), 2)::DOUBLE PRECISION AS gross_revenue,
         ROUND(AVG(total), 2)::DOUBLE PRECISION AS avg_ticket
       FROM sync_orders
       WHERE data_pedido <> ''
       GROUP BY tenant_id, LEFT(data_pedido, 10)
       ORDER BY day DESC`,
      `CREATE OR REPLACE VIEW vw_low_stock_products AS
       SELECT
         tenant_id,
         id,
         codigo,
         nome,
         preco::DOUBLE PRECISION AS preco,
         estoque_saldo::DOUBLE PRECISION AS estoque_saldo,
         situacao,
         synced_at
       FROM sync_products
       WHERE situacao = 'A' AND estoque_saldo <= 10
       ORDER BY estoque_saldo ASC, nome ASC`,
      `CREATE OR REPLACE VIEW vw_order_fulfillment AS
       SELECT
         o.tenant_id,
         o.id AS order_id,
         o.numero AS order_number,
         o.data_pedido,
         o.contato_nome,
         o.contato_documento,
         o.situacao_valor,
         o.total::DOUBLE PRECISION AS total,
         o.codigo_rastreamento,
         COALESCE(NULLIF(o.nfe_numero, ''), i.numero, '') AS nfe_numero,
         COALESCE(NULLIF(o.nfe_chave, ''), i.chave_acesso, '') AS nfe_chave,
         COALESCE(i.link_danfe, '') AS link_danfe
       FROM sync_orders o
       LEFT JOIN sync_invoices i
         ON i.tenant_id = o.tenant_id AND i.pedido_id = o.id`,
      `CREATE OR REPLACE VIEW vw_payment_reconciliation AS
       SELECT
         o.tenant_id,
         o.id AS order_id,
         o.numero AS order_number,
         o.data_pedido,
         o.contato_nome,
         o.situacao_valor AS erp_status,
         ROUND(o.total, 2)::DOUBLE PRECISION AS order_total,
         p.id AS payment_id,
         COALESCE(p.provider, '') AS payment_provider,
         COALESCE(p.status, 'unpaid') AS payment_status,
         COALESCE(p.payment_method_id, '') AS payment_method_id,
         ROUND(COALESCE(p.transaction_amount, 0), 2)::DOUBLE PRECISION AS paid_amount,
         ROUND(COALESCE(p.net_received_amount, 0), 2)::DOUBLE PRECISION AS net_received_amount,
         ROUND(COALESCE(p.fee_amount, 0), 2)::DOUBLE PRECISION AS gateway_fee_amount,
         ROUND(COALESCE(p.transaction_amount, 0) - o.total, 2)::DOUBLE PRECISION AS difference_amount,
         CASE
           WHEN p.id IS NULL THEN 'UNPAID_IN_GATEWAY'
           WHEN p.status IN ('refunded', 'charged_back') THEN 'REFUNDED_OR_CHARGEBACK'
           WHEN p.status IN ('rejected', 'cancelled') THEN 'PAYMENT_FAILED'
           WHEN p.status IN ('pending', 'in_process', 'authorized') THEN 'PAYMENT_PENDING'
           WHEN p.status = 'approved' AND ABS(p.transaction_amount - o.total) <= 0.05 THEN 'MATCHED_PAID'
           WHEN p.status = 'approved' THEN 'AMOUNT_MISMATCH'
           ELSE 'OTHER'
         END AS reconciliation_status
       FROM sync_orders o
       LEFT JOIN sync_payments p
         ON p.tenant_id = o.tenant_id AND p.external_reference = o.numero`,
      `CREATE OR REPLACE VIEW vw_ml_stock_drift AS
       SELECT
         m.tenant_id,
         m.id AS ml_item_id,
         m.sku,
         m.title AS ml_title,
         m.status AS ml_status,
         m.available_quantity AS ml_stock,
         ROUND(m.price, 2)::DOUBLE PRECISION AS ml_price,
         p.id AS erp_product_id,
         COALESCE(p.nome, '') AS erp_name,
         COALESCE(p.estoque_saldo, 0)::DOUBLE PRECISION AS erp_stock,
         ROUND(COALESCE(p.preco, 0), 2)::DOUBLE PRECISION AS erp_price,
         (m.available_quantity - COALESCE(p.estoque_saldo, 0))::DOUBLE PRECISION AS stock_diff,
         ROUND(m.price - COALESCE(p.preco, 0), 2)::DOUBLE PRECISION AS price_diff,
         CASE
           WHEN p.id IS NULL THEN 'SKU_NOT_IN_ERP'
           WHEN m.available_quantity > p.estoque_saldo THEN 'OVERSELL_RISK'
           WHEN m.available_quantity < p.estoque_saldo THEN 'UNDERSTOCKED_ON_ML'
           WHEN ABS(m.price - p.preco) > 0.05 THEN 'PRICE_MISMATCH'
           ELSE 'IN_SYNC'
         END AS drift_status
       FROM sync_ml_items m
       LEFT JOIN sync_products p
         ON p.tenant_id = m.tenant_id AND LOWER(p.codigo) = LOWER(m.sku) AND m.sku <> ''`,
      `CREATE OR REPLACE VIEW vw_cashflow_daily AS
       SELECT
         tenant_id,
         day,
         ROUND(SUM(inflow), 2)::DOUBLE PRECISION AS inflows,
         ROUND(SUM(outflow), 2)::DOUBLE PRECISION AS outflows,
         ROUND(SUM(inflow) - SUM(outflow), 2)::DOUBLE PRECISION AS net_balance,
         SUM(receivable_cnt)::INTEGER AS receivables_count,
         SUM(payable_cnt)::INTEGER AS payables_count
       FROM (
         SELECT
           tenant_id,
           LEFT(vencimento, 10) AS day,
           valor AS inflow,
           0::NUMERIC(14, 2) AS outflow,
           1 AS receivable_cnt,
           0 AS payable_cnt
         FROM sync_accounts_receivable
         WHERE vencimento <> ''
         UNION ALL
         SELECT
           tenant_id,
           LEFT(vencimento, 10) AS day,
           0::NUMERIC(14, 2) AS inflow,
           valor AS outflow,
           0 AS receivable_cnt,
           1 AS payable_cnt
         FROM sync_accounts_payable
         WHERE vencimento <> ''
       ) cf
       GROUP BY tenant_id, day
       ORDER BY day DESC`,
    ];

    for (const sql of statements) {
      await this.pool.query(sql);
    }
    this.initialized = true;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async checkHealth(
    requiredTables: readonly string[] = [
      "oauth_tokens",
      "oauth_states",
      "company_tenants",
      "daily_quotas",
      "webhook_events",
      "webhook_dlq",
      "sync_products",
      "sync_contacts",
      "sync_orders",
      "sync_invoices",
      "sync_runs",
    ]
  ): Promise<StorageHealthResult> {
    const start = performance.now();
    await this.pool.query("SELECT 1 AS ok");
    const res = await this.pool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
    );
    const foundSet = new Set(res.rows.map((r) => String(r.table_name)));
    const missingTables = requiredTables.filter((t) => !foundSet.has(t));
    const latencyMs = Number((performance.now() - start).toFixed(2));
    return {
      ok: missingTables.length === 0,
      driver: "postgres",
      latencyMs,
      tablesFound: Array.from(foundSet).sort(),
      missingTables,
    };
  }

  // --- OAuth Tokens ---

  async saveToken(token: StoredOAuthToken): Promise<void> {
    await this.pool.query(
      `INSERT INTO oauth_tokens (
         tenant_id, access_token, refresh_token, token_type, scope,
         expires_at, refresh_expires_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id) DO UPDATE SET
         access_token = EXCLUDED.access_token,
         refresh_token = EXCLUDED.refresh_token,
         token_type = EXCLUDED.token_type,
         scope = EXCLUDED.scope,
         expires_at = EXCLUDED.expires_at,
         refresh_expires_at = EXCLUDED.refresh_expires_at,
         updated_at = EXCLUDED.updated_at`,
      [
        token.tenantId,
        encryptSecret(token.accessToken, this.encryptionKey),
        encryptSecret(token.refreshToken, this.encryptionKey),
        token.tokenType,
        token.scope,
        new Date(token.expiresAt).toISOString(),
        new Date(token.refreshExpiresAt).toISOString(),
        new Date(token.updatedAt).toISOString(),
      ]
    );
  }

  async getToken(tenantId: string): Promise<StoredOAuthToken | null> {
    const res = await this.pool.query(
      `SELECT tenant_id, access_token, refresh_token, token_type, scope,
              expires_at, refresh_expires_at, updated_at
       FROM oauth_tokens WHERE tenant_id = $1`,
      [tenantId]
    );
    const row = res.rows[0];
    if (!row) return null;

    return {
      tenantId: String(row.tenant_id),
      accessToken: decryptSecret(String(row.access_token), this.encryptionKey),
      refreshToken: decryptSecret(String(row.refresh_token), this.encryptionKey),
      tokenType: String(row.token_type),
      scope: String(row.scope),
      expiresAt: toEpochMs(row.expires_at),
      refreshExpiresAt: toEpochMs(row.refresh_expires_at),
      updatedAt: toEpochMs(row.updated_at),
    };
  }

  async deleteToken(tenantId: string): Promise<void> {
    await this.pool.query(`DELETE FROM oauth_tokens WHERE tenant_id = $1`, [tenantId]);
  }

  async listTokenStatuses(): Promise<TokenStatusSummary[]> {
    const now = Date.now();
    const res = await this.pool.query(
      `SELECT tenant_id, expires_at, refresh_expires_at, updated_at
       FROM oauth_tokens ORDER BY tenant_id`
    );

    return res.rows.map((row) => {
      const expiresAt = toEpochMs(row.expires_at);
      return {
        tenantId: String(row.tenant_id),
        expiresAt,
        refreshExpiresAt: toEpochMs(row.refresh_expires_at),
        updatedAt: toEpochMs(row.updated_at),
        expired: expiresAt <= now,
      };
    });
  }

  // --- OAuth States ---

  async saveOAuthState(
    state: string,
    tenantId: string,
    ttlMs = 10 * 60 * 1000
  ): Promise<void> {
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    await this.pool.query(`DELETE FROM oauth_states WHERE expires_at < NOW()`);
    await this.pool.query(
      `INSERT INTO oauth_states (state, tenant_id, expires_at) VALUES ($1, $2, $3)`,
      [state, tenantId, expiresAt]
    );
  }

  async consumeOAuthState(state: string): Promise<string | null> {
    const res = await this.pool.query(
      `DELETE FROM oauth_states
       WHERE state = $1 AND expires_at >= NOW()
       RETURNING tenant_id`,
      [state]
    );
    const row = res.rows[0];
    return row ? String(row.tenant_id) : null;
  }

  // --- Company ID -> Tenant mapping ---

  async mapCompanyToTenant(companyId: string, tenantId: string): Promise<void> {
    if (!companyId) return;
    await this.pool.query(
      `INSERT INTO company_tenants (company_id, tenant_id, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (company_id) DO UPDATE SET
         tenant_id = EXCLUDED.tenant_id,
         updated_at = NOW()`,
      [companyId, tenantId]
    );
  }

  async getTenantByCompanyId(companyId: string): Promise<string | null> {
    if (!companyId) return null;
    const res = await this.pool.query(
      `SELECT tenant_id FROM company_tenants WHERE company_id = $1`,
      [companyId]
    );
    return res.rows[0] ? String(res.rows[0].tenant_id) : null;
  }

  // --- Daily Quotas ---

  async incrementDailyQuota(tenantId: string, dateKey: string): Promise<number> {
    const res = await this.pool.query(
      `INSERT INTO daily_quotas (tenant_id, date_key, request_count)
       VALUES ($1, $2::DATE, 1)
       ON CONFLICT (tenant_id, date_key) DO UPDATE SET
         request_count = daily_quotas.request_count + 1
       RETURNING request_count`,
      [tenantId, dateKey]
    );
    return Number(res.rows[0]?.request_count ?? 1);
  }

  async getDailyQuota(tenantId: string, dateKey: string): Promise<number> {
    const res = await this.pool.query(
      `SELECT request_count FROM daily_quotas WHERE tenant_id = $1 AND date_key = $2::DATE`,
      [tenantId, dateKey]
    );
    return Number(res.rows[0]?.request_count ?? 0);
  }

  // --- Webhooks & DLQ ---

  async recordWebhookEventIfNew(record: WebhookEventRecord): Promise<boolean> {
    const res = await this.pool.query(
      `INSERT INTO webhook_events (event_id, tenant_id, event, company_id, payload_json, received_at)
       VALUES ($1, $2, $3, $4, $5::JSONB, $6)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [
        record.eventId,
        record.tenantId,
        record.event,
        record.companyId,
        record.payloadJson,
        new Date(record.receivedAt).toISOString(),
      ]
    );
    return res.rows.length > 0;
  }

  async listRecentWebhooks(limit = 50): Promise<WebhookEventRecord[]> {
    const res = await this.pool.query(
      `SELECT event_id, tenant_id, event, company_id, payload_json::TEXT AS payload_json, received_at
       FROM webhook_events ORDER BY received_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map((row) => ({
      eventId: String(row.event_id),
      tenantId: String(row.tenant_id),
      event: String(row.event),
      companyId: String(row.company_id),
      payloadJson: String(row.payload_json),
      receivedAt: toEpochMs(row.received_at),
    }));
  }

  async insertWebhookDlq(entry: Omit<WebhookDlqRecord, "id">): Promise<number> {
    const res = await this.pool.query(
      `INSERT INTO webhook_dlq (
         event_id, tenant_id, target_url, payload_json, signature,
         attempts, last_error, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4::JSONB, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        entry.eventId,
        entry.tenantId,
        entry.targetUrl,
        entry.payloadJson,
        entry.signature,
        entry.attempts,
        entry.lastError,
        entry.status,
        new Date(entry.createdAt).toISOString(),
        new Date(entry.updatedAt).toISOString(),
      ]
    );
    return Number(res.rows[0]?.id ?? 0);
  }

  async listWebhookDlq(
    status?: "failed" | "replayed",
    limit = 100
  ): Promise<WebhookDlqRecord[]> {
    const res = status
      ? await this.pool.query(
          `SELECT id, event_id, tenant_id, target_url, payload_json::TEXT AS payload_json,
                  signature, attempts, last_error, status, created_at, updated_at
           FROM webhook_dlq WHERE status = $1 ORDER BY created_at DESC LIMIT $2`,
          [status, limit]
        )
      : await this.pool.query(
          `SELECT id, event_id, tenant_id, target_url, payload_json::TEXT AS payload_json,
                  signature, attempts, last_error, status, created_at, updated_at
           FROM webhook_dlq ORDER BY created_at DESC LIMIT $1`,
          [limit]
        );
    return res.rows.map(mapPgDlqRow);
  }

  async getWebhookDlqById(id: number): Promise<WebhookDlqRecord | null> {
    const res = await this.pool.query(
      `SELECT id, event_id, tenant_id, target_url, payload_json::TEXT AS payload_json,
              signature, attempts, last_error, status, created_at, updated_at
       FROM webhook_dlq WHERE id = $1`,
      [id]
    );
    return res.rows[0] ? mapPgDlqRow(res.rows[0]) : null;
  }

  async updateWebhookDlqStatus(
    id: number,
    status: "failed" | "replayed",
    attempts: number,
    lastError: string
  ): Promise<void> {
    await this.pool.query(
      `UPDATE webhook_dlq
       SET status = $1, attempts = $2, last_error = $3, updated_at = NOW()
       WHERE id = $4`,
      [status, attempts, lastError, id]
    );
  }

  // --- SQL / BI Sync Mirror ---

  async upsertProduct(
    p: SyncedProduct,
    options: { preserveExistingStock?: boolean } = {}
  ): Promise<void> {
    const preserveStock = Boolean(options.preserveExistingStock);
    await this.pool.query(
      `INSERT INTO sync_products (
         tenant_id, id, codigo, nome, preco, estoque_saldo, situacao, tipo, raw_json, synced_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::JSONB, $10)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         codigo = CASE WHEN EXCLUDED.codigo <> '' THEN EXCLUDED.codigo ELSE sync_products.codigo END,
         nome = CASE WHEN EXCLUDED.nome <> '' THEN EXCLUDED.nome ELSE sync_products.nome END,
         preco = EXCLUDED.preco,
         estoque_saldo = CASE WHEN $11::BOOLEAN THEN sync_products.estoque_saldo ELSE EXCLUDED.estoque_saldo END,
         situacao = CASE WHEN EXCLUDED.situacao <> '' THEN EXCLUDED.situacao ELSE sync_products.situacao END,
         tipo = CASE WHEN EXCLUDED.tipo <> '' THEN EXCLUDED.tipo ELSE sync_products.tipo END,
         raw_json = EXCLUDED.raw_json,
         synced_at = EXCLUDED.synced_at`,
      [
        p.tenantId,
        p.id,
        p.codigo,
        p.nome,
        p.preco,
        p.estoqueSaldo,
        p.situacao,
        p.tipo,
        p.rawJson,
        new Date(p.syncedAt).toISOString(),
        preserveStock,
      ]
    );
  }

  async deleteProduct(tenantId: string, productId: number): Promise<void> {
    await this.pool.query(
      `DELETE FROM sync_products WHERE tenant_id = $1 AND id = $2`,
      [tenantId, productId]
    );
  }

  async updateProductStock(
    tenantId: string,
    productId: number,
    saldo: number,
    sku?: string
  ): Promise<void> {
    const cleanSku = (sku ?? "").trim();
    await this.pool.query(
      `UPDATE sync_products
       SET estoque_saldo = $1,
           codigo = CASE WHEN codigo = '' AND $4 <> '' THEN $4 ELSE codigo END,
           synced_at = NOW()
       WHERE tenant_id = $2 AND id = $3`,
      [saldo, tenantId, productId, cleanSku]
    );
  }

  async updateProductPrice(tenantId: string, productId: number, preco: number): Promise<void> {
    await this.pool.query(
      `UPDATE sync_products
       SET preco = $1, synced_at = NOW()
       WHERE tenant_id = $2 AND id = $3`,
      [preco, tenantId, productId]
    );
  }

  async upsertContact(c: SyncedContact): Promise<void> {
    await this.pool.query(
      `INSERT INTO sync_contacts (
         tenant_id, id, nome, numero_documento, email, telefone, situacao, raw_json, synced_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::JSONB, $9)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         nome = CASE WHEN EXCLUDED.nome <> '' THEN EXCLUDED.nome ELSE sync_contacts.nome END,
         numero_documento = CASE WHEN EXCLUDED.numero_documento <> '' THEN EXCLUDED.numero_documento ELSE sync_contacts.numero_documento END,
         email = CASE WHEN EXCLUDED.email <> '' THEN EXCLUDED.email ELSE sync_contacts.email END,
         telefone = CASE WHEN EXCLUDED.telefone <> '' THEN EXCLUDED.telefone ELSE sync_contacts.telefone END,
         situacao = CASE WHEN EXCLUDED.situacao <> '' THEN EXCLUDED.situacao ELSE sync_contacts.situacao END,
         raw_json = EXCLUDED.raw_json,
         synced_at = EXCLUDED.synced_at`,
      [
        c.tenantId,
        c.id,
        c.nome,
        c.numeroDocumento,
        c.email,
        c.telefone,
        c.situacao,
        c.rawJson,
        new Date(c.syncedAt).toISOString(),
      ]
    );
  }

  async upsertOrder(o: SyncedOrder): Promise<void> {
    await this.pool.query(
      `INSERT INTO sync_orders (
         tenant_id, id, numero, data_pedido, contato_id, contato_nome, contato_documento,
         situacao_id, situacao_valor, total, codigo_rastreamento, nfe_chave, nfe_numero,
         raw_json, synced_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::JSONB, $15)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         numero = CASE WHEN EXCLUDED.numero <> '' THEN EXCLUDED.numero ELSE sync_orders.numero END,
         data_pedido = CASE WHEN EXCLUDED.data_pedido <> '' THEN EXCLUDED.data_pedido ELSE sync_orders.data_pedido END,
         contato_id = COALESCE(EXCLUDED.contato_id, sync_orders.contato_id),
         contato_nome = CASE WHEN EXCLUDED.contato_nome <> '' THEN EXCLUDED.contato_nome ELSE sync_orders.contato_nome END,
         contato_documento = CASE WHEN EXCLUDED.contato_documento <> '' THEN EXCLUDED.contato_documento ELSE sync_orders.contato_documento END,
         situacao_id = COALESCE(EXCLUDED.situacao_id, sync_orders.situacao_id),
         situacao_valor = CASE WHEN EXCLUDED.situacao_valor <> '' THEN EXCLUDED.situacao_valor ELSE sync_orders.situacao_valor END,
         total = EXCLUDED.total,
         codigo_rastreamento = CASE WHEN EXCLUDED.codigo_rastreamento <> '' THEN EXCLUDED.codigo_rastreamento ELSE sync_orders.codigo_rastreamento END,
         nfe_chave = CASE WHEN EXCLUDED.nfe_chave <> '' THEN EXCLUDED.nfe_chave ELSE sync_orders.nfe_chave END,
         nfe_numero = CASE WHEN EXCLUDED.nfe_numero <> '' THEN EXCLUDED.nfe_numero ELSE sync_orders.nfe_numero END,
         raw_json = EXCLUDED.raw_json,
         synced_at = EXCLUDED.synced_at`,
      [
        o.tenantId,
        o.id,
        o.numero,
        o.dataPedido,
        o.contatoId,
        o.contatoNome,
        o.contatoDocumento,
        o.situacaoId,
        o.situacaoValor,
        o.total,
        o.codigoRastreamento,
        o.nfeChave,
        o.nfeNumero,
        o.rawJson,
        new Date(o.syncedAt).toISOString(),
      ]
    );
  }

  async updateOrderTracking(
    tenantId: string,
    orderId: number,
    codigoRastreamento: string
  ): Promise<void> {
    const clean = codigoRastreamento.trim();
    if (!clean) return;
    await this.pool.query(
      `UPDATE sync_orders
       SET codigo_rastreamento = $1, synced_at = NOW()
       WHERE tenant_id = $2 AND id = $3`,
      [clean, tenantId, orderId]
    );
  }

  async deleteOrder(tenantId: string, orderId: number): Promise<void> {
    await this.pool.query(
      `DELETE FROM sync_orders WHERE tenant_id = $1 AND id = $2`,
      [tenantId, orderId]
    );
  }

  async upsertInvoice(i: SyncedInvoice): Promise<void> {
    await this.pool.query(
      `INSERT INTO sync_invoices (
         tenant_id, id, numero, serie, chave_acesso, situacao, pedido_id,
         valor_nota, data_emissao, link_danfe, raw_json, synced_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::JSONB, $12)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         numero = CASE WHEN EXCLUDED.numero <> '' THEN EXCLUDED.numero ELSE sync_invoices.numero END,
         serie = CASE WHEN EXCLUDED.serie <> '' THEN EXCLUDED.serie ELSE sync_invoices.serie END,
         chave_acesso = CASE WHEN EXCLUDED.chave_acesso <> '' THEN EXCLUDED.chave_acesso ELSE sync_invoices.chave_acesso END,
         situacao = CASE WHEN EXCLUDED.situacao <> '' THEN EXCLUDED.situacao ELSE sync_invoices.situacao END,
         pedido_id = COALESCE(EXCLUDED.pedido_id, sync_invoices.pedido_id),
         valor_nota = CASE WHEN EXCLUDED.valor_nota > 0 THEN EXCLUDED.valor_nota ELSE sync_invoices.valor_nota END,
         data_emissao = CASE WHEN EXCLUDED.data_emissao <> '' THEN EXCLUDED.data_emissao ELSE sync_invoices.data_emissao END,
         link_danfe = CASE WHEN EXCLUDED.link_danfe <> '' THEN EXCLUDED.link_danfe ELSE sync_invoices.link_danfe END,
         raw_json = EXCLUDED.raw_json,
         synced_at = EXCLUDED.synced_at`,
      [
        i.tenantId,
        i.id,
        i.numero,
        i.serie,
        i.chaveAcesso,
        i.situacao,
        i.pedidoId,
        i.valorNota,
        i.dataEmissao,
        i.linkDanfe,
        i.rawJson,
        new Date(i.syncedAt).toISOString(),
      ]
    );
  }

  async deleteInvoice(tenantId: string, invoiceId: number): Promise<void> {
    await this.pool.query(
      `DELETE FROM sync_invoices WHERE tenant_id = $1 AND id = $2`,
      [tenantId, invoiceId]
    );
  }

  async upsertAccountPayable(record: SyncedAccountPayableRecord): Promise<void> {
    await this.upsertAccountRecord("sync_accounts_payable", record);
  }

  async deleteAccountPayable(tenantId: string, id: number): Promise<void> {
    await this.pool.query(
      `DELETE FROM sync_accounts_payable WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id]
    );
  }

  async upsertAccountReceivable(record: SyncedAccountReceivableRecord): Promise<void> {
    await this.upsertAccountRecord("sync_accounts_receivable", record);
  }

  async deleteAccountReceivable(tenantId: string, id: number): Promise<void> {
    await this.pool.query(
      `DELETE FROM sync_accounts_receivable WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id]
    );
  }

  async listAccountsPayable(
    tenantId: string,
    filters: { situacao?: string; from?: string; to?: string; limit?: number } = {}
  ): Promise<SyncedAccountPayableRecord[]> {
    return this.listAccountRecords("sync_accounts_payable", tenantId, filters);
  }

  async listAccountsReceivable(
    tenantId: string,
    filters: { situacao?: string; from?: string; to?: string; limit?: number } = {}
  ): Promise<SyncedAccountReceivableRecord[]> {
    return this.listAccountRecords("sync_accounts_receivable", tenantId, filters);
  }

  private async upsertAccountRecord(
    table: "sync_accounts_payable" | "sync_accounts_receivable",
    record: SyncedAccountPayableRecord
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO ${table} (
         tenant_id, id, contato_id, contato_nome, situacao, vencimento, data_emissao,
         valor, saldo, historico, forma_pagamento_id, categoria_id, raw_json, synced_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::JSONB, $14)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         contato_id = COALESCE(EXCLUDED.contato_id, ${table}.contato_id),
         contato_nome = CASE WHEN EXCLUDED.contato_nome <> '' THEN EXCLUDED.contato_nome ELSE ${table}.contato_nome END,
         situacao = CASE WHEN EXCLUDED.situacao <> '' THEN EXCLUDED.situacao ELSE ${table}.situacao END,
         vencimento = CASE WHEN EXCLUDED.vencimento <> '' THEN EXCLUDED.vencimento ELSE ${table}.vencimento END,
         data_emissao = CASE WHEN EXCLUDED.data_emissao <> '' THEN EXCLUDED.data_emissao ELSE ${table}.data_emissao END,
         valor = EXCLUDED.valor,
         saldo = EXCLUDED.saldo,
         historico = CASE WHEN EXCLUDED.historico <> '' THEN EXCLUDED.historico ELSE ${table}.historico END,
         forma_pagamento_id = COALESCE(EXCLUDED.forma_pagamento_id, ${table}.forma_pagamento_id),
         categoria_id = COALESCE(EXCLUDED.categoria_id, ${table}.categoria_id),
         raw_json = EXCLUDED.raw_json,
         synced_at = EXCLUDED.synced_at`,
      [
        record.tenantId,
        record.id,
        record.contatoId,
        record.contatoNome,
        record.situacao,
        record.vencimento,
        record.dataEmissao,
        record.valor,
        record.saldo,
        record.historico,
        record.formaPagamentoId,
        record.categoriaId,
        record.rawJson,
        new Date(record.syncedAt).toISOString(),
      ]
    );
  }

  private async listAccountRecords(
    table: "sync_accounts_payable" | "sync_accounts_receivable",
    tenantId: string,
    filters: { situacao?: string; from?: string; to?: string; limit?: number }
  ): Promise<SyncedAccountPayableRecord[]> {
    const clauses = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.situacao) {
      params.push(filters.situacao.trim());
      clauses.push(`LOWER(situacao) = LOWER($${params.length})`);
    }
    if (filters.from) {
      params.push(filters.from.trim().slice(0, 10));
      clauses.push(`LEFT(vencimento, 10) >= $${params.length}`);
    }
    if (filters.to) {
      params.push(filters.to.trim().slice(0, 10));
      clauses.push(`LEFT(vencimento, 10) <= $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM ${table}
       WHERE ${clauses.join(" AND ")}
       ORDER BY vencimento DESC, id DESC
       LIMIT $${params.length}`,
      params
    );

    return res.rows.map((r) => ({
      tenantId: String(r.tenant_id),
      id: Number(r.id),
      contatoId: r.contato_id == null ? null : Number(r.contato_id),
      contatoNome: String(r.contato_nome),
      situacao: String(r.situacao),
      vencimento: String(r.vencimento),
      dataEmissao: String(r.data_emissao),
      valor: Number(r.valor),
      saldo: Number(r.saldo),
      historico: String(r.historico),
      formaPagamentoId: r.forma_pagamento_id == null ? null : Number(r.forma_pagamento_id),
      categoriaId: r.categoria_id == null ? null : Number(r.categoria_id),
      rawJson: String(r.raw_json_text ?? r.raw_json ?? "{}"),
      syncedAt: toEpochMs(r.synced_at),
    }));
  }

  async startSyncRun(tenantId: string, resource: string): Promise<number> {
    const res = await this.pool.query(
      `INSERT INTO sync_runs (tenant_id, resource, status, items_synced, started_at)
       VALUES ($1, $2, 'running', 0, NOW())
       RETURNING id`,
      [tenantId, resource]
    );
    return Number(res.rows[0]?.id ?? 0);
  }

  async finishSyncRun(
    id: number,
    status: "completed" | "failed",
    itemsSynced: number,
    errorMessage?: string
  ): Promise<void> {
    await this.pool.query(
      `UPDATE sync_runs
       SET status = $1, items_synced = $2, finished_at = NOW(), error_message = $3
       WHERE id = $4`,
      [status, itemsSynced, errorMessage ?? null, id]
    );
  }

  async listSyncRuns(tenantId: string, limit = 20): Promise<SyncRunRecord[]> {
    const res = await this.pool.query(
      `SELECT id, tenant_id, resource, status, items_synced, started_at, finished_at, error_message
       FROM sync_runs WHERE tenant_id = $1 ORDER BY started_at DESC LIMIT $2`,
      [tenantId, limit]
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      tenantId: String(r.tenant_id),
      resource: String(r.resource),
      status: String(r.status),
      itemsSynced: Number(r.items_synced),
      startedAt: toEpochMs(r.started_at),
      finishedAt: r.finished_at == null ? null : toEpochMs(r.finished_at),
      errorMessage: r.error_message == null ? null : String(r.error_message),
    }));
  }

  async getLastCompletedSyncAt(
    tenantId: string,
    resource: string
  ): Promise<number | null> {
    const res = await this.pool.query(
      `SELECT MAX(finished_at) AS last_at
       FROM sync_runs
       WHERE tenant_id = $1 AND status = 'completed' AND (resource = $2 OR resource = 'all')`,
      [tenantId, resource]
    );
    const val = res.rows[0]?.last_at;
    return val == null ? null : toEpochMs(val);
  }

  // --- BI & Assist Queries ---

  async getSyncCounts(tenantId: string): Promise<SyncEntityCounts> {
    const res = await this.pool.query(
      `SELECT
         (SELECT COUNT(*)::INTEGER FROM sync_products WHERE tenant_id = $1) AS products,
         (SELECT COUNT(*)::INTEGER FROM sync_contacts WHERE tenant_id = $1) AS contacts,
         (SELECT COUNT(*)::INTEGER FROM sync_orders WHERE tenant_id = $1) AS orders,
         (SELECT COUNT(*)::INTEGER FROM sync_invoices WHERE tenant_id = $1) AS invoices,
         (SELECT COUNT(*)::INTEGER FROM sync_accounts_payable WHERE tenant_id = $1) AS accounts_payable,
         (SELECT COUNT(*)::INTEGER FROM sync_accounts_receivable WHERE tenant_id = $1) AS accounts_receivable`,
      [tenantId]
    );
    const row = res.rows[0] ?? {};
    return {
      products: Number(row.products ?? 0),
      contacts: Number(row.contacts ?? 0),
      orders: Number(row.orders ?? 0),
      invoices: Number(row.invoices ?? 0),
      accountsPayable: Number(row.accounts_payable ?? 0),
      accountsReceivable: Number(row.accounts_receivable ?? 0),
    };
  }

  async getBiSummary(tenantId: string): Promise<BiSummaryResult> {
    const [counts, aggRes, lowRes, recentDailySales] = await Promise.all([
      this.getSyncCounts(tenantId),
      this.pool.query(
        `SELECT
           COALESCE(ROUND(SUM(total), 2), 0)::DOUBLE PRECISION AS rev,
           COALESCE(ROUND(AVG(total), 2), 0)::DOUBLE PRECISION AS avg_ticket
         FROM sync_orders WHERE tenant_id = $1`,
        [tenantId]
      ),
      this.pool.query(
        `SELECT COUNT(*)::INTEGER AS cnt FROM vw_low_stock_products WHERE tenant_id = $1`,
        [tenantId]
      ),
      this.getSalesDaily(tenantId, 14),
    ]);

    return {
      counts,
      revenueTotal: Number(aggRes.rows[0]?.rev ?? 0),
      averageTicket: Number(aggRes.rows[0]?.avg_ticket ?? 0),
      lowStockCount: Number(lowRes.rows[0]?.cnt ?? 0),
      recentDailySales,
    };
  }

  async getSalesDaily(
    tenantId: string,
    limit = 30
  ): Promise<Array<Record<string, unknown>>> {
    const res = await this.pool.query(
      `SELECT day, orders_count, gross_revenue, avg_ticket
       FROM vw_sales_daily WHERE tenant_id = $1 LIMIT $2`,
      [tenantId, limit]
    );
    return res.rows;
  }

  async getCashflowDaily(
    tenantId: string,
    filters: { from?: string; to?: string; limit?: number } = {}
  ): Promise<CashflowDailyRow[]> {
    const clauses = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.from) {
      params.push(filters.from.trim().slice(0, 10));
      clauses.push(`day >= $${params.length}`);
    }
    if (filters.to) {
      params.push(filters.to.trim().slice(0, 10));
      clauses.push(`day <= $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 30, 1), 365);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT day, inflows, outflows, net_balance, receivables_count, payables_count
       FROM vw_cashflow_daily
       WHERE ${clauses.join(" AND ")}
       ORDER BY day DESC
       LIMIT $${params.length}`,
      params
    );

    return res.rows.map((r) => ({
      day: String(r.day),
      inflows: Number(r.inflows ?? 0),
      outflows: Number(r.outflows ?? 0),
      net_balance: Number(r.net_balance ?? 0),
      receivables_count: Number(r.receivables_count ?? 0),
      payables_count: Number(r.payables_count ?? 0),
    }));
  }

  async getLowStockProducts(
    tenantId: string,
    threshold = 10,
    limit = 50
  ): Promise<Array<Record<string, unknown>>> {
    const res = await this.pool.query(
      `SELECT id, codigo, nome, preco::DOUBLE PRECISION AS preco,
              estoque_saldo::DOUBLE PRECISION AS estoque_saldo, situacao, synced_at
       FROM sync_products
       WHERE tenant_id = $1 AND situacao = 'A' AND estoque_saldo <= $2
       ORDER BY estoque_saldo ASC, nome ASC
       LIMIT $3`,
      [tenantId, threshold, limit]
    );
    return res.rows;
  }

  async searchOrders(
    tenantId: string,
    filters: { numero?: string; documento?: string; status?: string; limit?: number }
  ): Promise<Array<Record<string, unknown>>> {
    const clauses = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.numero) {
      params.push(filters.numero.trim());
      clauses.push(`order_number = $${params.length}`);
    }
    if (filters.documento) {
      const cleanDoc = filters.documento.replace(/\D/g, "");
      params.push(cleanDoc);
      clauses.push(
        `regexp_replace(contato_documento, '[^0-9]', '', 'g') = $${params.length}`
      );
    }
    if (filters.status) {
      params.push(`%${filters.status.toLowerCase()}%`);
      clauses.push(`LOWER(situacao_valor) LIKE $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT * FROM vw_order_fulfillment
       WHERE ${clauses.join(" AND ")}
       ORDER BY data_pedido DESC, order_id DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows;
  }

  async searchProducts(
    tenantId: string,
    query: string,
    limit = 20
  ): Promise<Array<Record<string, unknown>>> {
    const term = `%${query.trim().toLowerCase()}%`;
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const res = await this.pool.query(
      `SELECT id, codigo, nome, preco::DOUBLE PRECISION AS preco,
              estoque_saldo::DOUBLE PRECISION AS estoque_saldo, situacao, synced_at
       FROM sync_products
       WHERE tenant_id = $1 AND (LOWER(nome) LIKE $2 OR LOWER(codigo) LIKE $2)
       ORDER BY estoque_saldo DESC, nome ASC
       LIMIT $3`,
      [tenantId, term, safeLimit]
    );
    return res.rows;
  }

  async listProductsForAudit(
    tenantId: string,
    limit = 500
  ): Promise<
    Array<{ id: number; codigo: string; nome: string; preco: number; situacao: string; rawJson: string }>
  > {
    const safeLimit = Math.min(Math.max(limit, 1), 5000);
    const res = await this.pool.query(
      `SELECT id, codigo, nome, preco::DOUBLE PRECISION AS preco, situacao, raw_json::TEXT AS raw_json
       FROM sync_products
       WHERE tenant_id = $1
       ORDER BY id ASC
       LIMIT $2`,
      [tenantId, safeLimit]
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      codigo: String(r.codigo ?? ""),
      nome: String(r.nome ?? ""),
      preco: Number(r.preco ?? 0),
      situacao: String(r.situacao ?? "A"),
      rawJson: String(r.raw_json ?? "{}"),
    }));
  }

  // --- Payment Mirror & ERP Reconciliation ---

  async upsertPayment(p: SyncedPayment): Promise<void> {
    await this.pool.query(
      `INSERT INTO sync_payments (
         tenant_id, id, provider, external_reference, status, status_detail,
         payment_method_id, payment_type_id, transaction_amount, net_received_amount,
         fee_amount, currency_id, payer_email, payer_document, date_approved, raw_json, synced_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::JSONB,$17)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         provider = EXCLUDED.provider,
         external_reference = EXCLUDED.external_reference,
         status = EXCLUDED.status,
         status_detail = EXCLUDED.status_detail,
         payment_method_id = EXCLUDED.payment_method_id,
         payment_type_id = EXCLUDED.payment_type_id,
         transaction_amount = EXCLUDED.transaction_amount,
         net_received_amount = EXCLUDED.net_received_amount,
         fee_amount = EXCLUDED.fee_amount,
         currency_id = EXCLUDED.currency_id,
         payer_email = EXCLUDED.payer_email,
         payer_document = EXCLUDED.payer_document,
         date_approved = EXCLUDED.date_approved,
         raw_json = EXCLUDED.raw_json,
         synced_at = EXCLUDED.synced_at`,
      [
        p.tenantId,
        p.id,
        p.provider,
        p.externalReference,
        p.status,
        p.statusDetail,
        p.paymentMethodId,
        p.paymentTypeId,
        p.transactionAmount,
        p.netReceivedAmount,
        p.feeAmount,
        p.currencyId,
        p.payerEmail,
        p.payerDocument,
        p.dateApproved,
        p.rawJson,
        new Date(p.syncedAt).toISOString(),
      ]
    );
  }

  async getPaymentById(
    tenantId: string,
    paymentId: string
  ): Promise<SyncedPayment | null> {
    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text FROM sync_payments WHERE tenant_id = $1 AND id = $2`,
      [tenantId, paymentId]
    );
    return res.rows[0] ? mapPgPaymentRow(res.rows[0]) : null;
  }

  async listPayments(
    tenantId: string,
    filters: { externalReference?: string; status?: string; limit?: number } = {}
  ): Promise<SyncedPayment[]> {
    const clauses = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.externalReference) {
      params.push(filters.externalReference.trim());
      clauses.push(`external_reference = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status.trim());
      clauses.push(`status = $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM sync_payments
       WHERE ${clauses.join(" AND ")}
       ORDER BY synced_at DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows.map(mapPgPaymentRow);
  }

  async getPaymentReconciliation(
    tenantId: string,
    filters: { status?: string; limit?: number } = {}
  ): Promise<Array<Record<string, unknown>>> {
    const clauses = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.status) {
      params.push(filters.status.trim().toUpperCase());
      clauses.push(`reconciliation_status = $${params.length}`);
    }
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT * FROM vw_payment_reconciliation
       WHERE ${clauses.join(" AND ")}
       ORDER BY data_pedido DESC, order_id DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows;
  }

  // --- Mercado Livre Mirror (Listings, Questions & ERP Stock Drift) ---

  async upsertMlItem(item: SyncedMlItem): Promise<void> {
    await this.pool.query(
      `INSERT INTO sync_ml_items (
         tenant_id, id, sku, title, price, available_quantity, status, permalink, raw_json, synced_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::JSONB,$10)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         sku = EXCLUDED.sku,
         title = EXCLUDED.title,
         price = EXCLUDED.price,
         available_quantity = EXCLUDED.available_quantity,
         status = EXCLUDED.status,
         permalink = EXCLUDED.permalink,
         raw_json = EXCLUDED.raw_json,
         synced_at = EXCLUDED.synced_at`,
      [
        item.tenantId,
        item.id,
        item.sku,
        item.title,
        item.price,
        item.availableQuantity,
        item.status,
        item.permalink,
        item.rawJson,
        new Date(item.syncedAt).toISOString(),
      ]
    );
  }

  async listMlItems(tenantId: string, limit = 100): Promise<SyncedMlItem[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text FROM sync_ml_items WHERE tenant_id = $1 ORDER BY synced_at DESC LIMIT $2`,
      [tenantId, safeLimit]
    );
    return res.rows.map((r) => ({
      tenantId: String(r.tenant_id),
      id: String(r.id),
      sku: String(r.sku),
      title: String(r.title),
      price: Number(r.price),
      availableQuantity: Number(r.available_quantity),
      status: String(r.status),
      permalink: String(r.permalink),
      rawJson: String(r.raw_json_text ?? r.raw_json ?? "{}"),
      syncedAt: toEpochMs(r.synced_at),
    }));
  }

  async getMlStockDrift(
    tenantId: string,
    filters: { status?: string; limit?: number } = {}
  ): Promise<Array<Record<string, unknown>>> {
    const clauses = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];
    if (filters.status) {
      params.push(filters.status.trim().toUpperCase());
      clauses.push(`drift_status = $${params.length}`);
    }
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT * FROM vw_ml_stock_drift
       WHERE ${clauses.join(" AND ")}
       ORDER BY
         CASE drift_status
           WHEN 'OVERSELL_RISK' THEN 1
           WHEN 'SKU_NOT_IN_ERP' THEN 2
           WHEN 'PRICE_MISMATCH' THEN 3
           WHEN 'UNDERSTOCKED_ON_ML' THEN 4
           ELSE 5
         END,
         ml_item_id ASC
       LIMIT $${params.length}`,
      params
    );
    return res.rows;
  }

  async upsertMlQuestion(q: SyncedMlQuestion): Promise<void> {
    await this.pool.query(
      `INSERT INTO sync_ml_questions (
         tenant_id, id, item_id, status, text, answer_text, buyer_id, date_created, raw_json, synced_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::JSONB,$10)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         item_id = EXCLUDED.item_id,
         status = EXCLUDED.status,
         text = EXCLUDED.text,
         answer_text = EXCLUDED.answer_text,
         buyer_id = EXCLUDED.buyer_id,
         date_created = EXCLUDED.date_created,
         raw_json = EXCLUDED.raw_json,
         synced_at = EXCLUDED.synced_at`,
      [
        q.tenantId,
        q.id,
        q.itemId,
        q.status,
        q.text,
        q.answerText,
        q.buyerId,
        q.dateCreated,
        q.rawJson,
        new Date(q.syncedAt).toISOString(),
      ]
    );
  }

  async listMlQuestions(
    tenantId: string,
    filters: { status?: string; limit?: number } = {}
  ): Promise<SyncedMlQuestion[]> {
    const clauses = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];
    if (filters.status) {
      params.push(filters.status.trim().toUpperCase());
      clauses.push(`status = $${params.length}`);
    }
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM sync_ml_questions
       WHERE ${clauses.join(" AND ")}
       ORDER BY date_created DESC, id DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows.map((r) => ({
      tenantId: String(r.tenant_id),
      id: String(r.id),
      itemId: String(r.item_id),
      status: String(r.status),
      text: String(r.text),
      answerText: String(r.answer_text),
      buyerId: String(r.buyer_id),
      dateCreated: String(r.date_created),
      rawJson: String(r.raw_json_text ?? r.raw_json ?? "{}"),
      syncedAt: toEpochMs(r.synced_at),
    }));
  }

  // --- WhatsApp / Evolution API Message Log & Customer Phone Lookup ---

  async findContactByIdOrDocument(
    tenantId: string,
    params: { contactId?: number | null; documento?: string }
  ): Promise<SyncedContact | null> {
    let row: Record<string, unknown> | undefined;
    if (params.contactId != null) {
      const res = await this.pool.query(
        `SELECT *, raw_json::TEXT AS raw_json_text FROM sync_contacts WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [tenantId, params.contactId]
      );
      row = res.rows[0];
    }
    if (!row && params.documento) {
      const cleanDoc = params.documento.replace(/\D/g, "");
      if (cleanDoc) {
        const res = await this.pool.query(
          `SELECT *, raw_json::TEXT AS raw_json_text FROM sync_contacts
           WHERE tenant_id = $1 AND regexp_replace(numero_documento, '[^0-9]', '', 'g') = $2
           LIMIT 1`,
          [tenantId, cleanDoc]
        );
        row = res.rows[0];
      }
    }
    if (!row) return null;
    return {
      tenantId: String(row.tenant_id),
      id: Number(row.id),
      nome: String(row.nome),
      numeroDocumento: String(row.numero_documento),
      email: String(row.email),
      telefone: String(row.telefone),
      situacao: String(row.situacao),
      rawJson: String(row.raw_json_text ?? row.raw_json ?? "{}"),
      syncedAt: toEpochMs(row.synced_at),
    };
  }

  async insertWhatsAppMessage(msg: WhatsAppMessageRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO whatsapp_messages (
         tenant_id, id, instance_name, direction, remote_jid, phone,
         event_type, order_number, message_text, status, raw_json, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::JSONB,$12)
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         status = EXCLUDED.status,
         raw_json = EXCLUDED.raw_json`,
      [
        msg.tenantId,
        msg.id,
        msg.instanceName,
        msg.direction,
        msg.remoteJid,
        msg.phone,
        msg.eventType,
        msg.orderNumber,
        msg.messageText,
        msg.status,
        msg.rawJson,
        new Date(msg.createdAt).toISOString(),
      ]
    );
  }

  async listWhatsAppMessages(
    tenantId: string,
    filters: {
      phone?: string;
      orderNumber?: string;
      direction?: "inbound" | "outbound";
      limit?: number;
    } = {}
  ): Promise<WhatsAppMessageRecord[]> {
    const clauses = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.phone) {
      params.push(`%${filters.phone.replace(/\D/g, "")}%`);
      clauses.push(`phone LIKE $${params.length}`);
    }
    if (filters.orderNumber) {
      params.push(filters.orderNumber.trim());
      clauses.push(`order_number = $${params.length}`);
    }
    if (filters.direction) {
      params.push(filters.direction);
      clauses.push(`direction = $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM whatsapp_messages
       WHERE ${clauses.join(" AND ")}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
      params
    );

    return res.rows.map((r) => ({
      tenantId: String(r.tenant_id),
      id: String(r.id),
      instanceName: String(r.instance_name),
      direction: String(r.direction) === "inbound" ? "inbound" : "outbound",
      remoteJid: String(r.remote_jid),
      phone: String(r.phone),
      eventType: String(r.event_type),
      orderNumber: String(r.order_number),
      messageText: String(r.message_text),
      status: String(r.status),
      rawJson: String(r.raw_json_text ?? r.raw_json ?? "{}"),
      createdAt: toEpochMs(r.created_at),
    }));
  }

  async hasSentOrderNotification(
    tenantId: string,
    orderNumber: string,
    eventType: string
  ): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT 1 FROM whatsapp_messages
       WHERE tenant_id = $1 AND direction = 'outbound'
         AND order_number = $2 AND event_type = $3 AND status = 'sent'
       LIMIT 1`,
      [tenantId, orderNumber.trim(), eventType.trim()]
    );
    return res.rows.length > 0;
  }

  // --- OpenBot Webhook Deliveries ---

  async upsertOpenBotDelivery(record: OpenBotDeliveryRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO openbot_deliveries (
         tenant_id, delivery_id, event_type, mode, auth_mode, target_origin,
         http_status, status, attempts, payload_json, response_snippet,
         last_error, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14)
       ON CONFLICT (tenant_id, delivery_id) DO UPDATE SET
         event_type = EXCLUDED.event_type,
         mode = EXCLUDED.mode,
         auth_mode = EXCLUDED.auth_mode,
         target_origin = EXCLUDED.target_origin,
         http_status = EXCLUDED.http_status,
         status = EXCLUDED.status,
         attempts = EXCLUDED.attempts,
         payload_json = EXCLUDED.payload_json,
         response_snippet = EXCLUDED.response_snippet,
         last_error = EXCLUDED.last_error,
         updated_at = EXCLUDED.updated_at`,
      [
        record.tenantId,
        record.deliveryId,
        record.eventType,
        record.mode,
        record.authMode,
        record.targetOrigin,
        record.httpStatus,
        record.status,
        record.attempts,
        record.payloadJson,
        record.responseSnippet,
        record.lastError,
        new Date(record.createdAt).toISOString(),
        new Date(record.updatedAt).toISOString(),
      ]
    );
  }

  async getOpenBotDelivery(
    tenantId: string,
    deliveryId: string
  ): Promise<OpenBotDeliveryRecord | null> {
    const res = await this.pool.query(
      `SELECT *, payload_json::TEXT AS payload_json_text
       FROM openbot_deliveries
       WHERE tenant_id = $1 AND delivery_id = $2`,
      [tenantId, deliveryId]
    );
    const row = res.rows[0];
    return row ? mapPgOpenBotDelivery(row) : null;
  }

  async listOpenBotDeliveries(
    tenantId: string,
    filters: {
      eventType?: string;
      status?: "accepted" | "duplicate" | "simulated" | "failed";
      limit?: number;
    } = {}
  ): Promise<OpenBotDeliveryRecord[]> {
    const clauses: string[] = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.eventType) {
      params.push(filters.eventType.trim());
      clauses.push(`event_type = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status);
      clauses.push(`status = $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, payload_json::TEXT AS payload_json_text
       FROM openbot_deliveries
       WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC, delivery_id DESC
       LIMIT $${params.length}`,
      params
    );

    return res.rows.map(mapPgOpenBotDelivery);
  }

  // --- agentes.chat Routine Hook Deliveries (ADR 0106) ---

  async upsertAgentesChatDelivery(record: AgentesChatDeliveryRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO agentes_chat_deliveries (
         tenant_id, idempotency_key, event_type, group_key, mode, signed, target_origin,
         http_status, status, run_id, attempts, payload_json, response_snippet,
         last_error, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16)
       ON CONFLICT (tenant_id, idempotency_key) DO UPDATE SET
         event_type = EXCLUDED.event_type,
         group_key = EXCLUDED.group_key,
         mode = EXCLUDED.mode,
         signed = EXCLUDED.signed,
         target_origin = EXCLUDED.target_origin,
         http_status = EXCLUDED.http_status,
         status = EXCLUDED.status,
         run_id = CASE WHEN EXCLUDED.run_id <> '' THEN EXCLUDED.run_id ELSE agentes_chat_deliveries.run_id END,
         attempts = EXCLUDED.attempts,
         payload_json = EXCLUDED.payload_json,
         response_snippet = EXCLUDED.response_snippet,
         last_error = EXCLUDED.last_error,
         updated_at = EXCLUDED.updated_at`,
      [
        record.tenantId,
        record.idempotencyKey,
        record.eventType,
        record.groupKey,
        record.mode,
        record.signed,
        record.targetOrigin,
        record.httpStatus,
        record.status,
        record.runId,
        record.attempts,
        record.payloadJson,
        record.responseSnippet,
        record.lastError,
        new Date(record.createdAt).toISOString(),
        new Date(record.updatedAt).toISOString(),
      ]
    );
  }

  async getAgentesChatDelivery(
    tenantId: string,
    idempotencyKey: string
  ): Promise<AgentesChatDeliveryRecord | null> {
    const res = await this.pool.query(
      `SELECT *, payload_json::TEXT AS payload_json_text
       FROM agentes_chat_deliveries
       WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, idempotencyKey]
    );
    const row = res.rows[0];
    return row ? mapPgAgentesChatDelivery(row) : null;
  }

  async listAgentesChatDeliveries(
    tenantId: string,
    filters: {
      eventType?: string;
      groupKey?: string;
      status?: "accepted" | "duplicate" | "simulated" | "failed";
      limit?: number;
    } = {}
  ): Promise<AgentesChatDeliveryRecord[]> {
    const clauses: string[] = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.eventType) {
      params.push(filters.eventType.trim());
      clauses.push(`event_type = $${params.length}`);
    }
    if (filters.groupKey) {
      params.push(filters.groupKey.trim());
      clauses.push(`group_key = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status);
      clauses.push(`status = $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, payload_json::TEXT AS payload_json_text
       FROM agentes_chat_deliveries
       WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC, idempotency_key DESC
       LIMIT $${params.length}`,
      params
    );

    return res.rows.map(mapPgAgentesChatDelivery);
  }

  // --- Bacen Pix API v2.11.0 Charges ---

  async upsertPixCharge(record: PixChargeRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO pix_charges (
         tenant_id, txid, kind, psp, status, order_number, pix_key,
         amount, cbs_amount, ibs_amount, estimated_net_amount, fiscal_access_key,
         due_date, expiration_seconds, debtor_document, debtor_name,
         location_url, pix_copia_e_cola, end_to_end_id, raw_json,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::jsonb, $21, $22)
       ON CONFLICT (tenant_id, txid) DO UPDATE SET
         kind = EXCLUDED.kind,
         psp = EXCLUDED.psp,
         status = EXCLUDED.status,
         order_number = CASE WHEN EXCLUDED.order_number <> '' THEN EXCLUDED.order_number ELSE pix_charges.order_number END,
         pix_key = EXCLUDED.pix_key,
         amount = EXCLUDED.amount,
         cbs_amount = EXCLUDED.cbs_amount,
         ibs_amount = EXCLUDED.ibs_amount,
         estimated_net_amount = EXCLUDED.estimated_net_amount,
         fiscal_access_key = EXCLUDED.fiscal_access_key,
         due_date = EXCLUDED.due_date,
         expiration_seconds = EXCLUDED.expiration_seconds,
         debtor_document = EXCLUDED.debtor_document,
         debtor_name = EXCLUDED.debtor_name,
         location_url = EXCLUDED.location_url,
         pix_copia_e_cola = EXCLUDED.pix_copia_e_cola,
         end_to_end_id = CASE WHEN EXCLUDED.end_to_end_id <> '' THEN EXCLUDED.end_to_end_id ELSE pix_charges.end_to_end_id END,
         raw_json = EXCLUDED.raw_json,
         updated_at = EXCLUDED.updated_at`,
      [
        record.tenantId,
        record.txid,
        record.kind,
        record.psp,
        record.status,
        record.orderNumber,
        record.pixKey,
        record.amount,
        record.cbsAmount,
        record.ibsAmount,
        record.estimatedNetAmount,
        record.fiscalAccessKey,
        record.dueDate,
        record.expirationSeconds,
        record.debtorDocument,
        record.debtorName,
        record.locationUrl,
        record.pixCopiaECola,
        record.endToEndId,
        record.rawJson,
        new Date(record.createdAt).toISOString(),
        new Date(record.updatedAt).toISOString(),
      ]
    );
  }

  async getPixCharge(tenantId: string, txid: string): Promise<PixChargeRecord | null> {
    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM pix_charges WHERE tenant_id = $1 AND txid = $2`,
      [tenantId, txid.trim()]
    );
    const row = res.rows[0];
    return row ? mapPgPixCharge(row) : null;
  }

  async listPixCharges(
    tenantId: string,
    filters: {
      kind?: "cob" | "cobv";
      status?: string;
      orderNumber?: string;
      limit?: number;
    } = {}
  ): Promise<PixChargeRecord[]> {
    const clauses: string[] = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.kind) {
      params.push(filters.kind);
      clauses.push(`kind = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status.trim().toUpperCase());
      clauses.push(`status = $${params.length}`);
    }
    if (filters.orderNumber) {
      params.push(filters.orderNumber.trim());
      clauses.push(`order_number = $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM pix_charges
       WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC, txid DESC
       LIMIT $${params.length}`,
      params
    );

    return res.rows.map(mapPgPixCharge);
  }

  // --- Bacen Pix API v2.11.0 Phase 2 (Pix Automático & Batch /lotecobv) ---

  async upsertPixRecurrence(record: PixRecurrenceRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO pix_recurrences (
         tenant_id, id_rec, psp, status, contract_id, contract_object, convenio,
         periodicidade, start_date, end_date, fixed_amount, min_amount, retry_policy,
         debtor_document, debtor_name, payer_ispb, loc_id, location_url,
         solic_rec_id, solic_rec_status, rejection_code, rejection_reason,
         raw_json, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23::jsonb, $24, $25)
       ON CONFLICT (tenant_id, id_rec) DO UPDATE SET
         psp = EXCLUDED.psp,
         status = EXCLUDED.status,
         contract_id = CASE WHEN EXCLUDED.contract_id <> '' THEN EXCLUDED.contract_id ELSE pix_recurrences.contract_id END,
         contract_object = CASE WHEN EXCLUDED.contract_object <> '' THEN EXCLUDED.contract_object ELSE pix_recurrences.contract_object END,
         convenio = CASE WHEN EXCLUDED.convenio <> '' THEN EXCLUDED.convenio ELSE pix_recurrences.convenio END,
         periodicidade = CASE WHEN EXCLUDED.periodicidade <> '' THEN EXCLUDED.periodicidade ELSE pix_recurrences.periodicidade END,
         start_date = CASE WHEN EXCLUDED.start_date <> '' THEN EXCLUDED.start_date ELSE pix_recurrences.start_date END,
         end_date = CASE WHEN EXCLUDED.end_date <> '' THEN EXCLUDED.end_date ELSE pix_recurrences.end_date END,
         fixed_amount = COALESCE(EXCLUDED.fixed_amount, pix_recurrences.fixed_amount),
         min_amount = COALESCE(EXCLUDED.min_amount, pix_recurrences.min_amount),
         retry_policy = CASE WHEN EXCLUDED.retry_policy <> '' THEN EXCLUDED.retry_policy ELSE pix_recurrences.retry_policy END,
         debtor_document = CASE WHEN EXCLUDED.debtor_document <> '' THEN EXCLUDED.debtor_document ELSE pix_recurrences.debtor_document END,
         debtor_name = CASE WHEN EXCLUDED.debtor_name <> '' THEN EXCLUDED.debtor_name ELSE pix_recurrences.debtor_name END,
         payer_ispb = CASE WHEN EXCLUDED.payer_ispb <> '' THEN EXCLUDED.payer_ispb ELSE pix_recurrences.payer_ispb END,
         loc_id = COALESCE(EXCLUDED.loc_id, pix_recurrences.loc_id),
         location_url = CASE WHEN EXCLUDED.location_url <> '' THEN EXCLUDED.location_url ELSE pix_recurrences.location_url END,
         solic_rec_id = CASE WHEN EXCLUDED.solic_rec_id <> '' THEN EXCLUDED.solic_rec_id ELSE pix_recurrences.solic_rec_id END,
         solic_rec_status = CASE WHEN EXCLUDED.solic_rec_status <> '' THEN EXCLUDED.solic_rec_status ELSE pix_recurrences.solic_rec_status END,
         rejection_code = CASE WHEN EXCLUDED.rejection_code <> '' THEN EXCLUDED.rejection_code ELSE pix_recurrences.rejection_code END,
         rejection_reason = CASE WHEN EXCLUDED.rejection_reason <> '' THEN EXCLUDED.rejection_reason ELSE pix_recurrences.rejection_reason END,
         raw_json = EXCLUDED.raw_json,
         updated_at = EXCLUDED.updated_at`,
      [
        record.tenantId,
        record.idRec,
        record.psp,
        record.status,
        record.contractId,
        record.contractObject,
        record.convenio,
        record.periodicidade,
        record.startDate,
        record.endDate,
        record.fixedAmount,
        record.minAmount,
        record.retryPolicy,
        record.debtorDocument,
        record.debtorName,
        record.payerIspb,
        record.locId,
        record.locationUrl,
        record.solicRecId,
        record.solicRecStatus,
        record.rejectionCode,
        record.rejectionReason,
        record.rawJson,
        new Date(record.createdAt).toISOString(),
        new Date(record.updatedAt).toISOString(),
      ]
    );
  }

  async getPixRecurrence(tenantId: string, idRec: string): Promise<PixRecurrenceRecord | null> {
    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM pix_recurrences WHERE tenant_id = $1 AND id_rec = $2`,
      [tenantId, idRec.trim()]
    );
    const row = res.rows[0];
    return row ? mapPgPixRecurrence(row) : null;
  }

  async getPixRecurrenceBySolicRecId(
    tenantId: string,
    solicRecId: string
  ): Promise<PixRecurrenceRecord | null> {
    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM pix_recurrences WHERE tenant_id = $1 AND solic_rec_id = $2 LIMIT 1`,
      [tenantId, solicRecId.trim()]
    );
    const row = res.rows[0];
    return row ? mapPgPixRecurrence(row) : null;
  }

  async listPixRecurrences(
    tenantId: string,
    filters: {
      status?: string;
      contractId?: string;
      convenio?: string;
      limit?: number;
    } = {}
  ): Promise<PixRecurrenceRecord[]> {
    const clauses: string[] = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.status) {
      params.push(filters.status.trim().toUpperCase());
      clauses.push(`status = $${params.length}`);
    }
    if (filters.contractId) {
      params.push(filters.contractId.trim());
      clauses.push(`contract_id = $${params.length}`);
    }
    if (filters.convenio) {
      params.push(filters.convenio.trim());
      clauses.push(`convenio = $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM pix_recurrences
       WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC, id_rec DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows.map(mapPgPixRecurrence);
  }

  async upsertPixRecurringCharge(record: PixRecurringChargeRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO pix_recurring_charges (
         tenant_id, txid, id_rec, psp, status, order_number, due_date,
         adjust_business_day, amount, cbs_amount, ibs_amount, estimated_net_amount,
         fiscal_access_key, attempts_count, last_attempt_status, last_rejection_code,
         last_rejection_desc, last_settlement_date, end_to_end_id, raw_json,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::jsonb, $21, $22)
       ON CONFLICT (tenant_id, txid) DO UPDATE SET
         id_rec = CASE WHEN EXCLUDED.id_rec <> '' THEN EXCLUDED.id_rec ELSE pix_recurring_charges.id_rec END,
         psp = EXCLUDED.psp,
         status = EXCLUDED.status,
         order_number = CASE WHEN EXCLUDED.order_number <> '' THEN EXCLUDED.order_number ELSE pix_recurring_charges.order_number END,
         due_date = CASE WHEN EXCLUDED.due_date <> '' THEN EXCLUDED.due_date ELSE pix_recurring_charges.due_date END,
         adjust_business_day = EXCLUDED.adjust_business_day,
         amount = CASE WHEN EXCLUDED.amount > 0 THEN EXCLUDED.amount ELSE pix_recurring_charges.amount END,
         cbs_amount = EXCLUDED.cbs_amount,
         ibs_amount = EXCLUDED.ibs_amount,
         estimated_net_amount = EXCLUDED.estimated_net_amount,
         fiscal_access_key = CASE WHEN EXCLUDED.fiscal_access_key <> '' THEN EXCLUDED.fiscal_access_key ELSE pix_recurring_charges.fiscal_access_key END,
         attempts_count = EXCLUDED.attempts_count,
         last_attempt_status = EXCLUDED.last_attempt_status,
         last_rejection_code = EXCLUDED.last_rejection_code,
         last_rejection_desc = EXCLUDED.last_rejection_desc,
         last_settlement_date = EXCLUDED.last_settlement_date,
         end_to_end_id = CASE WHEN EXCLUDED.end_to_end_id <> '' THEN EXCLUDED.end_to_end_id ELSE pix_recurring_charges.end_to_end_id END,
         raw_json = EXCLUDED.raw_json,
         updated_at = EXCLUDED.updated_at`,
      [
        record.tenantId,
        record.txid,
        record.idRec,
        record.psp,
        record.status,
        record.orderNumber,
        record.dueDate,
        record.adjustBusinessDay,
        record.amount,
        record.cbsAmount,
        record.ibsAmount,
        record.estimatedNetAmount,
        record.fiscalAccessKey,
        record.attemptsCount,
        record.lastAttemptStatus,
        record.lastRejectionCode,
        record.lastRejectionDesc,
        record.lastSettlementDate,
        record.endToEndId,
        record.rawJson,
        new Date(record.createdAt).toISOString(),
        new Date(record.updatedAt).toISOString(),
      ]
    );
  }

  async getPixRecurringCharge(
    tenantId: string,
    txid: string
  ): Promise<PixRecurringChargeRecord | null> {
    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM pix_recurring_charges WHERE tenant_id = $1 AND txid = $2`,
      [tenantId, txid.trim()]
    );
    const row = res.rows[0];
    return row ? mapPgPixRecurringCharge(row) : null;
  }

  async listPixRecurringCharges(
    tenantId: string,
    filters: {
      idRec?: string;
      status?: string;
      limit?: number;
    } = {}
  ): Promise<PixRecurringChargeRecord[]> {
    const clauses: string[] = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];

    if (filters.idRec) {
      params.push(filters.idRec.trim());
      clauses.push(`id_rec = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status.trim().toUpperCase());
      clauses.push(`status = $${params.length}`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM pix_recurring_charges
       WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC, txid DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows.map(mapPgPixRecurringCharge);
  }

  async upsertPixCobVBatch(record: PixCobVBatchRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO pix_cobv_batches (
         tenant_id, batch_id, psp, description, total_items,
         created_items, processing_items, denied_items, raw_json,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
       ON CONFLICT (tenant_id, batch_id) DO UPDATE SET
         psp = EXCLUDED.psp,
         description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE pix_cobv_batches.description END,
         total_items = EXCLUDED.total_items,
         created_items = EXCLUDED.created_items,
         processing_items = EXCLUDED.processing_items,
         denied_items = EXCLUDED.denied_items,
         raw_json = EXCLUDED.raw_json,
         updated_at = EXCLUDED.updated_at`,
      [
        record.tenantId,
        record.batchId,
        record.psp,
        record.description,
        record.totalItems,
        record.createdItems,
        record.processingItems,
        record.deniedItems,
        record.rawJson,
        new Date(record.createdAt).toISOString(),
        new Date(record.updatedAt).toISOString(),
      ]
    );
  }

  async getPixCobVBatch(tenantId: string, batchId: string): Promise<PixCobVBatchRecord | null> {
    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM pix_cobv_batches WHERE tenant_id = $1 AND batch_id = $2`,
      [tenantId, batchId.trim()]
    );
    const row = res.rows[0];
    return row ? mapPgPixCobVBatch(row) : null;
  }

  async listPixCobVBatches(tenantId: string, limit = 50): Promise<PixCobVBatchRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const res = await this.pool.query(
      `SELECT *, raw_json::TEXT AS raw_json_text
       FROM pix_cobv_batches
       WHERE tenant_id = $1
       ORDER BY updated_at DESC, batch_id DESC
       LIMIT $2`,
      [tenantId, safeLimit]
    );
    return res.rows.map(mapPgPixCobVBatch);
  }

  // --- MCP Human-in-the-Loop Write Approval Gate & Audit Log ---

  async insertMcpApproval(record: McpPendingApprovalRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO mcp_pending_approvals (
         id, tenant_id, tool_name, args_digest, args_json, args_preview_json,
         caller_identity, amount_brl, status, decision_by, decision_note,
         execution_result_json, expires_at, created_at, decided_at, executed_at
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        record.id,
        record.tenantId,
        record.toolName,
        record.argsDigest,
        record.argsJson,
        record.argsPreviewJson,
        record.callerIdentity,
        record.amountBrl,
        record.status,
        record.decisionBy,
        record.decisionNote,
        record.executionResultJson,
        new Date(record.expiresAt).toISOString(),
        new Date(record.createdAt).toISOString(),
        record.decidedAt !== null ? new Date(record.decidedAt).toISOString() : null,
        record.executedAt !== null ? new Date(record.executedAt).toISOString() : null,
      ]
    );
  }

  async getMcpApproval(id: string): Promise<McpPendingApprovalRecord | null> {
    const res = await this.pool.query(
      `SELECT *, args_json::TEXT AS args_json_text, args_preview_json::TEXT AS args_preview_json_text
       FROM mcp_pending_approvals WHERE id = $1`,
      [id.trim()]
    );
    const row = res.rows[0];
    return row ? mapPgMcpApproval(row) : null;
  }

  async listMcpApprovals(
    filters: {
      tenantId?: string;
      status?: McpApprovalStatus;
      limit?: number;
    } = {}
  ): Promise<McpPendingApprovalRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters.tenantId) {
      params.push(filters.tenantId.trim());
      clauses.push(`tenant_id = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status);
      clauses.push(`status = $${params.length}`);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT *, args_json::TEXT AS args_json_text, args_preview_json::TEXT AS args_preview_json_text
       FROM mcp_pending_approvals
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
      params
    );

    return res.rows.map(mapPgMcpApproval);
  }

  async transitionMcpApproval(params: {
    id: string;
    fromStatuses: McpApprovalStatus[];
    toStatus: McpApprovalStatus;
    decisionBy?: string;
    decisionNote?: string;
    executionResultJson?: string;
    decidedAt?: number;
    executedAt?: number;
  }): Promise<boolean> {
    if (params.fromStatuses.length === 0) return false;
    const setClauses: string[] = [];
    const values: unknown[] = [];

    values.push(params.toStatus);
    setClauses.push(`status = $${values.length}`);

    if (params.decisionBy !== undefined) {
      values.push(params.decisionBy);
      setClauses.push(`decision_by = $${values.length}`);
    }
    if (params.decisionNote !== undefined) {
      values.push(params.decisionNote);
      setClauses.push(`decision_note = $${values.length}`);
    }
    if (params.executionResultJson !== undefined) {
      values.push(params.executionResultJson);
      setClauses.push(`execution_result_json = $${values.length}`);
    }
    if (params.decidedAt !== undefined) {
      values.push(new Date(params.decidedAt).toISOString());
      setClauses.push(`decided_at = $${values.length}`);
    }
    if (params.executedAt !== undefined) {
      values.push(new Date(params.executedAt).toISOString());
      setClauses.push(`executed_at = $${values.length}`);
    }

    values.push(params.id.trim());
    const idIdx = values.length;
    const statusPlaceholders = params.fromStatuses.map((s) => {
      values.push(s);
      return `$${values.length}`;
    });

    const res = await this.pool.query(
      `UPDATE mcp_pending_approvals
       SET ${setClauses.join(", ")}
       WHERE id = $${idIdx} AND status IN (${statusPlaceholders.join(", ")})`,
      values
    );

    return (res.rowCount ?? 0) > 0;
  }

  async updateMcpApprovalResult(id: string, executionResultJson: string): Promise<void> {
    await this.pool.query(
      `UPDATE mcp_pending_approvals SET execution_result_json = $1 WHERE id = $2`,
      [executionResultJson, id.trim()]
    );
  }

  async insertMcpApprovalAudit(record: Omit<McpApprovalAuditRecord, "id">): Promise<void> {
    await this.pool.query(
      `INSERT INTO mcp_approval_audit_log (
         approval_id, tenant_id, tool_name, caller_identity,
         args_digest, event, actor, outcome, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        record.approvalId,
        record.tenantId,
        record.toolName,
        record.callerIdentity,
        record.argsDigest,
        record.event,
        record.actor,
        record.outcome,
        new Date(record.createdAt).toISOString(),
      ]
    );
  }

  async listMcpApprovalAudit(
    filters: {
      tenantId?: string;
      approvalId?: string;
      toolName?: string;
      limit?: number;
    } = {}
  ): Promise<McpApprovalAuditRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters.tenantId) {
      params.push(filters.tenantId.trim());
      clauses.push(`tenant_id = $${params.length}`);
    }
    if (filters.approvalId) {
      params.push(filters.approvalId.trim());
      clauses.push(`approval_id = $${params.length}`);
    }
    if (filters.toolName) {
      params.push(filters.toolName.trim());
      clauses.push(`tool_name = $${params.length}`);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT * FROM mcp_approval_audit_log
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
      params
    );

    return res.rows.map(mapPgMcpApprovalAudit);
  }

  async anonymizeCustomerPii(input: LgpdAnonymizeInput): Promise<LgpdAnonymizeResult> {
    const target = normalizeLgpdTarget(input);
    const tenantId = target.tenantId;
    const actor = (input.actor ?? "admin").trim().slice(0, 64) || "admin";
    const reason = (input.reason ?? "lgpd_dsar").trim().slice(0, 120) || "lgpd_dsar";
    const executedAt = Date.now();

    const docDigitsSet = new Set<string>(target.documentoDigits ? [target.documentoDigits] : []);
    const emailSet = new Set<string>(target.emailNormalized ? [target.emailNormalized] : []);
    const phoneSet = new Set<string>(target.phoneVariants);
    const matchedContactIds = new Set<number>();
    const matchedOrderNumbers = new Set<string>();
    const matchedNames = new Set<string>();

    const matchesPhone = (raw: string | null | undefined): boolean => {
      if (phoneSet.size === 0 || !raw) return false;
      for (const variant of expandBrazilPhoneVariants(raw)) {
        if (phoneSet.has(variant)) return true;
      }
      return false;
    };

    const serializeJsonb = (val: unknown): string =>
      typeof val === "string" ? val : JSON.stringify(val ?? {});

    const counts: LgpdAnonymizeCounts = {
      syncContacts: 0,
      syncOrders: 0,
      syncPayments: 0,
      pixCharges: 0,
      whatsappMessages: 0,
      accountsPayable: 0,
      accountsReceivable: 0,
    };

    // 1. sync_contacts
    const contactsRes = await this.pool.query(
      `SELECT id, nome, numero_documento, email, telefone, raw_json::TEXT AS raw_json_text
       FROM sync_contacts WHERE tenant_id = $1`,
      [tenantId]
    );
    const matchedContacts: Array<Record<string, unknown>> = [];
    for (const row of contactsRes.rows) {
      const rowDoc = normalizeDocumentDigits(String(row.numero_documento ?? ""));
      const rowEmail = normalizeEmail(String(row.email ?? ""));
      const rowPhone = String(row.telefone ?? "");
      const matched =
        (rowDoc !== "" && docDigitsSet.has(rowDoc)) ||
        (rowEmail !== "" && emailSet.has(rowEmail)) ||
        matchesPhone(rowPhone);
      if (matched) {
        matchedContacts.push(row);
        matchedContactIds.add(Number(row.id));
        const rowName = String(row.nome ?? "").trim();
        if (rowName) matchedNames.add(rowName);
        if (rowDoc) docDigitsSet.add(rowDoc);
        if (rowEmail) emailSet.add(rowEmail);
        for (const v of expandBrazilPhoneVariants(rowPhone)) phoneSet.add(v);
      }
    }

    const expandedTarget = {
      ...target,
      documentoDigits: target.documentoDigits || Array.from(docDigitsSet)[0] || "",
      emailNormalized: target.emailNormalized || Array.from(emailSet)[0] || "",
      phoneVariants: Array.from(phoneSet),
    };
    const namesArray = (): string[] => Array.from(matchedNames);

    for (const row of matchedContacts) {
      const scrubbed = scrubRawJsonForLgpd(
        serializeJsonb(row.raw_json_text ?? row.raw_json),
        expandedTarget,
        namesArray()
      );
      await this.pool.query(
        `UPDATE sync_contacts
         SET nome = $1, numero_documento = '', email = '', telefone = '', raw_json = $2::jsonb
         WHERE tenant_id = $3 AND id = $4`,
        [target.anonymizedLabel, scrubbed, tenantId, Number(row.id)]
      );
      counts.syncContacts++;
    }

    // 2. sync_orders (preserves total, data_pedido, situacao_valor, numero for BI views)
    const ordersRes = await this.pool.query(
      `SELECT id, numero, contato_id, contato_nome, contato_documento, raw_json::TEXT AS raw_json_text
       FROM sync_orders WHERE tenant_id = $1`,
      [tenantId]
    );
    for (const row of ordersRes.rows) {
      const cId =
        row.contato_id === null || row.contato_id === undefined ? null : Number(row.contato_id);
      const rowDoc = normalizeDocumentDigits(String(row.contato_documento ?? ""));
      const rawText = serializeJsonb(row.raw_json_text ?? row.raw_json);
      const rawLower = rawText.toLowerCase();
      const rawEmailHit =
        emailSet.size > 0 && Array.from(emailSet).some((em) => rawLower.includes(em));
      const matched =
        (cId !== null && matchedContactIds.has(cId)) ||
        (rowDoc !== "" && docDigitsSet.has(rowDoc)) ||
        rawEmailHit;
      if (matched) {
        const orderNum = String(row.numero ?? "").trim();
        if (orderNum) matchedOrderNumbers.add(orderNum);
        const orderName = String(row.contato_nome ?? "").trim();
        if (orderName) matchedNames.add(orderName);
        const scrubbed = scrubRawJsonForLgpd(rawText, expandedTarget, namesArray());
        await this.pool.query(
          `UPDATE sync_orders
           SET contato_nome = $1, contato_documento = '', raw_json = $2::jsonb
           WHERE tenant_id = $3 AND id = $4`,
          [target.anonymizedLabel, scrubbed, tenantId, Number(row.id)]
        );
        counts.syncOrders++;
      }
    }

    // 3. sync_payments (preserves financial totals & reconciliation fields)
    const paymentsRes = await this.pool.query(
      `SELECT id, external_reference, payer_email, payer_document, raw_json::TEXT AS raw_json_text
       FROM sync_payments WHERE tenant_id = $1`,
      [tenantId]
    );
    for (const row of paymentsRes.rows) {
      const rowDoc = normalizeDocumentDigits(String(row.payer_document ?? ""));
      const rowEmail = normalizeEmail(String(row.payer_email ?? ""));
      const extRef = String(row.external_reference ?? "").trim();
      const matched =
        (rowDoc !== "" && docDigitsSet.has(rowDoc)) ||
        (rowEmail !== "" && emailSet.has(rowEmail)) ||
        (extRef !== "" && matchedOrderNumbers.has(extRef));
      if (matched) {
        const scrubbed = scrubRawJsonForLgpd(
          serializeJsonb(row.raw_json_text ?? row.raw_json),
          expandedTarget,
          namesArray()
        );
        await this.pool.query(
          `UPDATE sync_payments
           SET payer_email = '', payer_document = '', raw_json = $1::jsonb
           WHERE tenant_id = $2 AND id = $3`,
          [scrubbed, tenantId, String(row.id)]
        );
        counts.syncPayments++;
      }
    }

    // 4. pix_charges (preserves amount, cbs_amount, ibs_amount, estimated_net_amount, status)
    const pixRes = await this.pool.query(
      `SELECT txid, order_number, debtor_document, debtor_name, raw_json::TEXT AS raw_json_text
       FROM pix_charges WHERE tenant_id = $1`,
      [tenantId]
    );
    for (const row of pixRes.rows) {
      const rowDoc = normalizeDocumentDigits(String(row.debtor_document ?? ""));
      const orderNum = String(row.order_number ?? "").trim();
      const matched =
        (rowDoc !== "" && docDigitsSet.has(rowDoc)) ||
        (orderNum !== "" && matchedOrderNumbers.has(orderNum));
      if (matched) {
        const debtorName = String(row.debtor_name ?? "").trim();
        if (debtorName) matchedNames.add(debtorName);
        const scrubbed = scrubRawJsonForLgpd(
          serializeJsonb(row.raw_json_text ?? row.raw_json),
          expandedTarget,
          namesArray()
        );
        await this.pool.query(
          `UPDATE pix_charges
           SET debtor_document = '', debtor_name = $1, raw_json = $2::jsonb
           WHERE tenant_id = $3 AND txid = $4`,
          [target.anonymizedLabel, scrubbed, tenantId, String(row.txid)]
        );
        counts.pixCharges++;
      }
    }

    // 4b. pix_recurrences (preserves fixed_amount, status, contract_id while scrubbing debtor PII)
    const pixRecRes = await this.pool.query(
      `SELECT id_rec, debtor_document, debtor_name, raw_json::TEXT AS raw_json_text
       FROM pix_recurrences WHERE tenant_id = $1`,
      [tenantId]
    );
    for (const row of pixRecRes.rows) {
      const rowDoc = normalizeDocumentDigits(String(row.debtor_document ?? ""));
      if (rowDoc !== "" && docDigitsSet.has(rowDoc)) {
        const debtorName = String(row.debtor_name ?? "").trim();
        if (debtorName) matchedNames.add(debtorName);
        const scrubbed = scrubRawJsonForLgpd(
          serializeJsonb(row.raw_json_text ?? row.raw_json),
          expandedTarget,
          namesArray()
        );
        await this.pool.query(
          `UPDATE pix_recurrences
           SET debtor_document = '', debtor_name = $1, raw_json = $2::jsonb
           WHERE tenant_id = $3 AND id_rec = $4`,
          [target.anonymizedLabel, scrubbed, tenantId, String(row.id_rec)]
        );
        counts.pixCharges++;
      }
    }

    // 5. whatsapp_messages
    const waRes = await this.pool.query(
      `SELECT id, remote_jid, phone, order_number, raw_json::TEXT AS raw_json_text
       FROM whatsapp_messages WHERE tenant_id = $1`,
      [tenantId]
    );
    for (const row of waRes.rows) {
      const orderNum = String(row.order_number ?? "").trim();
      const matched =
        matchesPhone(String(row.phone ?? "")) ||
        matchesPhone(String(row.remote_jid ?? "")) ||
        (orderNum !== "" && matchedOrderNumbers.has(orderNum));
      if (matched) {
        const scrubbed = scrubRawJsonForLgpd(
          serializeJsonb(row.raw_json_text ?? row.raw_json),
          expandedTarget,
          namesArray()
        );
        await this.pool.query(
          `UPDATE whatsapp_messages
           SET remote_jid = '', phone = '', message_text = $1, raw_json = $2::jsonb
           WHERE tenant_id = $3 AND id = $4`,
          [LGPD_REDACTED_MARKER, scrubbed, tenantId, String(row.id)]
        );
        counts.whatsappMessages++;
      }
    }

    // 6. sync_accounts_payable & sync_accounts_receivable (preserves valor, saldo, vencimento)
    const scrubFinancialTable = async (
      table: "sync_accounts_payable" | "sync_accounts_receivable"
    ): Promise<number> => {
      const res = await this.pool.query(
        `SELECT id, contato_id, contato_nome, raw_json::TEXT AS raw_json_text
         FROM ${table} WHERE tenant_id = $1`,
        [tenantId]
      );
      let updated = 0;
      for (const row of res.rows) {
        const cId =
          row.contato_id === null || row.contato_id === undefined ? null : Number(row.contato_id);
        const cName = String(row.contato_nome ?? "").trim();
        const matched =
          (cId !== null && matchedContactIds.has(cId)) ||
          (cName !== "" && matchedNames.has(cName));
        if (matched) {
          const scrubbed = scrubRawJsonForLgpd(
            serializeJsonb(row.raw_json_text ?? row.raw_json),
            expandedTarget,
            namesArray()
          );
          await this.pool.query(
            `UPDATE ${table} SET contato_nome = $1, raw_json = $2::jsonb WHERE tenant_id = $3 AND id = $4`,
            [target.anonymizedLabel, scrubbed, tenantId, Number(row.id)]
          );
          updated++;
        }
      }
      return updated;
    };

    counts.accountsPayable = await scrubFinancialTable("sync_accounts_payable");
    counts.accountsReceivable = await scrubFinancialTable("sync_accounts_receivable");

    const totalAffected =
      counts.syncContacts +
      counts.syncOrders +
      counts.syncPayments +
      counts.pixCharges +
      counts.whatsappMessages +
      counts.accountsPayable +
      counts.accountsReceivable;

    // Immutable LGPD audit entry — stores ONLY SHA-256 subject digest & counts, NEVER erased PII
    await this.pool.query(
      `INSERT INTO privacy_audit_log (
         tenant_id, action, actor, subject_digest, summary_json, created_at
       ) VALUES ($1, 'anonymize', $2, $3, $4::jsonb, $5)`,
      [
        tenantId,
        actor,
        target.subjectDigest,
        JSON.stringify({
          anonymizedLabel: target.anonymizedLabel,
          reason,
          counts,
          totalAffected,
        }),
        new Date(executedAt).toISOString(),
      ]
    );

    return {
      tenantId,
      subjectDigest: target.subjectDigest,
      anonymizedLabel: target.anonymizedLabel,
      actor,
      counts,
      totalAffected,
      executedAt,
    };
  }

  async pruneRetentionData(input: RetentionPruneInput): Promise<RetentionPruneResult> {
    const nowMs = input.nowMs ?? Date.now();
    const tenantId = input.tenantId?.trim() || null;
    const dryRun = input.dryRun === true;
    const actor = (input.actor ?? "admin").trim().slice(0, 64) || "admin";
    const webhooksDays = Math.max(0, Math.trunc(input.retentionDaysWebhooks ?? 0));
    const whatsappDays = Math.max(0, Math.trunc(input.retentionDaysWhatsapp ?? 0));
    const openbotDays = Math.max(0, Math.trunc(input.retentionDaysOpenbot ?? 0));

    const DAY_MS = 86_400_000;
    const deleted = {
      webhookEvents: 0,
      webhookDlq: 0,
      whatsappMessages: 0,
      openbotDeliveries: 0,
      agentesChatDeliveries: 0,
    };

    const countOrDelete = async (table: string, tsCol: string, cutoffMs: number): Promise<number> => {
      const cutoffIso = new Date(cutoffMs).toISOString();
      const where = tenantId ? `WHERE tenant_id = $1 AND ${tsCol} < $2` : `WHERE ${tsCol} < $1`;
      const params = tenantId ? [tenantId, cutoffIso] : [cutoffIso];
      if (dryRun) {
        const res = await this.pool.query(
          `SELECT COUNT(*)::INTEGER AS cnt FROM ${table} ${where}`,
          params
        );
        return Number(res.rows[0]?.cnt ?? 0);
      }
      const res = await this.pool.query(`DELETE FROM ${table} ${where}`, params);
      return res.rowCount ?? 0;
    };

    if (webhooksDays > 0) {
      const cutoff = nowMs - webhooksDays * DAY_MS;
      deleted.webhookEvents = await countOrDelete("webhook_events", "received_at", cutoff);
      deleted.webhookDlq = await countOrDelete("webhook_dlq", "updated_at", cutoff);
    }
    if (whatsappDays > 0) {
      const cutoff = nowMs - whatsappDays * DAY_MS;
      deleted.whatsappMessages = await countOrDelete("whatsapp_messages", "created_at", cutoff);
    }
    if (openbotDays > 0) {
      const cutoff = nowMs - openbotDays * DAY_MS;
      deleted.openbotDeliveries = await countOrDelete("openbot_deliveries", "created_at", cutoff);
      deleted.agentesChatDeliveries = await countOrDelete(
        "agentes_chat_deliveries",
        "created_at",
        cutoff
      );
    }

    const totalDeleted =
      deleted.webhookEvents +
      deleted.webhookDlq +
      deleted.whatsappMessages +
      deleted.openbotDeliveries +
      deleted.agentesChatDeliveries;

    const result: RetentionPruneResult = {
      tenantId,
      dryRun,
      actor,
      retentionDays: {
        webhooks: webhooksDays,
        whatsapp: whatsappDays,
        openbot: openbotDays,
      },
      deleted,
      totalDeleted,
      executedAt: nowMs,
    };

    if (!dryRun) {
      await this.pool.query(
        `INSERT INTO privacy_audit_log (
           tenant_id, action, actor, subject_digest, summary_json, created_at
         ) VALUES ($1, 'retention_prune', $2, '', $3::jsonb, $4)`,
        [
          tenantId ?? "*",
          actor,
          JSON.stringify({
            retentionDays: result.retentionDays,
            deleted,
            totalDeleted,
          }),
          new Date(nowMs).toISOString(),
        ]
      );
    }

    return result;
  }

  async listPrivacyAudit(
    filters: {
      tenantId?: string;
      action?: PrivacyAuditAction;
      limit?: number;
    } = {}
  ): Promise<PrivacyAuditRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters.tenantId) {
      params.push(filters.tenantId.trim());
      clauses.push(`tenant_id = $${params.length}`);
    }
    if (filters.action) {
      params.push(filters.action);
      clauses.push(`action = $${params.length}`);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    const res = await this.pool.query(
      `SELECT id, tenant_id, action, actor, subject_digest, summary_json::TEXT AS summary_json_text, created_at
       FROM privacy_audit_log
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
      params
    );

    return res.rows.map(mapPgPrivacyAudit);
  }
}

function mapPgPrivacyAudit(r: Record<string, unknown>): PrivacyAuditRecord {
  const action: PrivacyAuditAction =
    String(r.action) === "retention_prune" ? "retention_prune" : "anonymize";
  return {
    id: Number(r.id),
    tenantId: String(r.tenant_id),
    action,
    actor: String(r.actor ?? "admin"),
    subjectDigest: String(r.subject_digest ?? ""),
    summaryJson: String(r.summary_json_text ?? r.summary_json ?? "{}"),
    createdAt: toEpochMs(r.created_at),
  };
}

function mapPgMcpApproval(r: Record<string, unknown>): McpPendingApprovalRecord {
  const rawStatus = String(r.status);
  const status: McpApprovalStatus =
    rawStatus === "approved" ||
    rawStatus === "rejected" ||
    rawStatus === "executed" ||
    rawStatus === "expired"
      ? rawStatus
      : "pending";
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    toolName: String(r.tool_name),
    argsDigest: String(r.args_digest),
    argsJson: String(r.args_json_text ?? r.args_json ?? "{}"),
    argsPreviewJson: String(r.args_preview_json_text ?? r.args_preview_json ?? "{}"),
    callerIdentity: String(r.caller_identity ?? "unknown"),
    amountBrl: r.amount_brl === null || r.amount_brl === undefined ? null : Number(r.amount_brl),
    status,
    decisionBy: String(r.decision_by ?? ""),
    decisionNote: String(r.decision_note ?? ""),
    executionResultJson: String(r.execution_result_json ?? ""),
    expiresAt: toEpochMs(r.expires_at),
    createdAt: toEpochMs(r.created_at),
    decidedAt: r.decided_at === null || r.decided_at === undefined ? null : toEpochMs(r.decided_at),
    executedAt: r.executed_at === null || r.executed_at === undefined ? null : toEpochMs(r.executed_at),
  };
}

function mapPgMcpApprovalAudit(r: Record<string, unknown>): McpApprovalAuditRecord {
  return {
    id: Number(r.id),
    approvalId: String(r.approval_id ?? ""),
    tenantId: String(r.tenant_id),
    toolName: String(r.tool_name),
    callerIdentity: String(r.caller_identity ?? "unknown"),
    argsDigest: String(r.args_digest),
    event: String(r.event) as McpApprovalAuditEvent,
    actor: String(r.actor ?? ""),
    outcome: String(r.outcome ?? ""),
    createdAt: toEpochMs(r.created_at),
  };
}

function mapPgPixCharge(r: Record<string, unknown>): PixChargeRecord {
  return {
    tenantId: String(r.tenant_id),
    txid: String(r.txid),
    kind: String(r.kind) === "cobv" ? "cobv" : "cob",
    psp: String(r.psp),
    status: String(r.status),
    orderNumber: String(r.order_number),
    pixKey: String(r.pix_key),
    amount: Number(r.amount),
    cbsAmount: Number(r.cbs_amount),
    ibsAmount: Number(r.ibs_amount),
    estimatedNetAmount: Number(r.estimated_net_amount),
    fiscalAccessKey: String(r.fiscal_access_key),
    dueDate: String(r.due_date),
    expirationSeconds: Number(r.expiration_seconds),
    debtorDocument: String(r.debtor_document),
    debtorName: String(r.debtor_name),
    locationUrl: String(r.location_url),
    pixCopiaECola: String(r.pix_copia_e_cola),
    endToEndId: String(r.end_to_end_id),
    rawJson: String(r.raw_json_text ?? r.raw_json ?? "{}"),
    createdAt: toEpochMs(r.created_at),
    updatedAt: toEpochMs(r.updated_at),
  };
}

function mapPgPixRecurrence(r: Record<string, unknown>): PixRecurrenceRecord {
  return {
    tenantId: String(r.tenant_id),
    idRec: String(r.id_rec),
    psp: String(r.psp),
    status: String(r.status),
    contractId: String(r.contract_id),
    contractObject: String(r.contract_object),
    convenio: String(r.convenio),
    periodicidade: String(r.periodicidade),
    startDate: String(r.start_date),
    endDate: String(r.end_date),
    fixedAmount: r.fixed_amount === null || r.fixed_amount === undefined ? null : Number(r.fixed_amount),
    minAmount: r.min_amount === null || r.min_amount === undefined ? null : Number(r.min_amount),
    retryPolicy: String(r.retry_policy),
    debtorDocument: String(r.debtor_document),
    debtorName: String(r.debtor_name),
    payerIspb: String(r.payer_ispb),
    locId: r.loc_id === null || r.loc_id === undefined ? null : Number(r.loc_id),
    locationUrl: String(r.location_url),
    solicRecId: String(r.solic_rec_id),
    solicRecStatus: String(r.solic_rec_status),
    rejectionCode: String(r.rejection_code),
    rejectionReason: String(r.rejection_reason),
    rawJson: String(r.raw_json_text ?? r.raw_json ?? "{}"),
    createdAt: toEpochMs(r.created_at),
    updatedAt: toEpochMs(r.updated_at),
  };
}

function mapPgPixRecurringCharge(r: Record<string, unknown>): PixRecurringChargeRecord {
  return {
    tenantId: String(r.tenant_id),
    txid: String(r.txid),
    idRec: String(r.id_rec),
    psp: String(r.psp),
    status: String(r.status),
    orderNumber: String(r.order_number),
    dueDate: String(r.due_date),
    adjustBusinessDay: Boolean(r.adjust_business_day),
    amount: Number(r.amount),
    cbsAmount: Number(r.cbs_amount),
    ibsAmount: Number(r.ibs_amount),
    estimatedNetAmount: Number(r.estimated_net_amount),
    fiscalAccessKey: String(r.fiscal_access_key),
    attemptsCount: Number(r.attempts_count),
    lastAttemptStatus: String(r.last_attempt_status),
    lastRejectionCode: String(r.last_rejection_code),
    lastRejectionDesc: String(r.last_rejection_desc),
    lastSettlementDate: String(r.last_settlement_date),
    endToEndId: String(r.end_to_end_id),
    rawJson: String(r.raw_json_text ?? r.raw_json ?? "{}"),
    createdAt: toEpochMs(r.created_at),
    updatedAt: toEpochMs(r.updated_at),
  };
}

function mapPgPixCobVBatch(r: Record<string, unknown>): PixCobVBatchRecord {
  return {
    tenantId: String(r.tenant_id),
    batchId: String(r.batch_id),
    psp: String(r.psp),
    description: String(r.description),
    totalItems: Number(r.total_items),
    createdItems: Number(r.created_items),
    processingItems: Number(r.processing_items),
    deniedItems: Number(r.denied_items),
    rawJson: String(r.raw_json_text ?? r.raw_json ?? "{}"),
    createdAt: toEpochMs(r.created_at),
    updatedAt: toEpochMs(r.updated_at),
  };
}

function mapPgOpenBotDelivery(r: Record<string, unknown>): OpenBotDeliveryRecord {
  const rawAuth = String(r.auth_mode);
  const authMode: OpenBotDeliveryRecord["authMode"] =
    rawAuth === "standard-webhooks" || rawAuth === "bearer" ? rawAuth : "hmac";
  const rawStatus = String(r.status);
  const status: OpenBotDeliveryRecord["status"] =
    rawStatus === "accepted" ||
    rawStatus === "duplicate" ||
    rawStatus === "failed"
      ? rawStatus
      : "simulated";
  return {
    tenantId: String(r.tenant_id),
    deliveryId: String(r.delivery_id),
    eventType: String(r.event_type),
    mode: String(r.mode) === "live" ? "live" : "sandbox",
    authMode,
    targetOrigin: String(r.target_origin),
    httpStatus: Number(r.http_status),
    status,
    attempts: Number(r.attempts),
    payloadJson: String(r.payload_json_text ?? r.payload_json ?? "{}"),
    responseSnippet: String(r.response_snippet),
    lastError: String(r.last_error),
    createdAt: toEpochMs(r.created_at),
    updatedAt: toEpochMs(r.updated_at),
  };
}

function mapPgAgentesChatDelivery(r: Record<string, unknown>): AgentesChatDeliveryRecord {
  const rawStatus = String(r.status);
  const status: AgentesChatDeliveryRecord["status"] =
    rawStatus === "accepted" ||
    rawStatus === "duplicate" ||
    rawStatus === "failed"
      ? rawStatus
      : "simulated";
  return {
    tenantId: String(r.tenant_id),
    idempotencyKey: String(r.idempotency_key),
    eventType: String(r.event_type),
    groupKey: String(r.group_key),
    mode: String(r.mode) === "live" ? "live" : "sandbox",
    signed: Boolean(r.signed),
    targetOrigin: String(r.target_origin),
    httpStatus: Number(r.http_status),
    status,
    runId: String(r.run_id),
    attempts: Number(r.attempts),
    payloadJson: String(r.payload_json_text ?? r.payload_json ?? "{}"),
    responseSnippet: String(r.response_snippet),
    lastError: String(r.last_error),
    createdAt: toEpochMs(r.created_at),
    updatedAt: toEpochMs(r.updated_at),
  };
}

function mapPgPaymentRow(r: Record<string, unknown>): SyncedPayment {
  return {
    tenantId: String(r.tenant_id),
    id: String(r.id),
    provider: String(r.provider),
    externalReference: String(r.external_reference),
    status: String(r.status),
    statusDetail: String(r.status_detail),
    paymentMethodId: String(r.payment_method_id),
    paymentTypeId: String(r.payment_type_id),
    transactionAmount: Number(r.transaction_amount),
    netReceivedAmount: Number(r.net_received_amount),
    feeAmount: Number(r.fee_amount),
    currencyId: String(r.currency_id),
    payerEmail: String(r.payer_email),
    payerDocument: String(r.payer_document),
    dateApproved: String(r.date_approved),
    rawJson: String(r.raw_json_text ?? r.raw_json ?? "{}"),
    syncedAt: toEpochMs(r.synced_at),
  };
}

function toEpochMs(value: unknown): number {
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? Number(value) || 0 : parsed;
  }
  return 0;
}

function mapPgDlqRow(row: Record<string, unknown>): WebhookDlqRecord {
  return {
    id: Number(row.id),
    eventId: String(row.event_id),
    tenantId: String(row.tenant_id),
    targetUrl: String(row.target_url),
    payloadJson: String(row.payload_json),
    signature: String(row.signature),
    attempts: Number(row.attempts),
    lastError: String(row.last_error),
    status: String(row.status) === "replayed" ? "replayed" : "failed",
    createdAt: toEpochMs(row.created_at),
    updatedAt: toEpochMs(row.updated_at),
  };
}
