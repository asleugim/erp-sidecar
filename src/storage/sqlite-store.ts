import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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

export type {
  AgentesChatDeliveryRecord,
  BiSummaryResult,
  CashflowDailyRow,
  OpenBotDeliveryRecord,
  PixChargeRecord,
  PixCobVBatchRecord,
  PixRecurrenceRecord,
  PixRecurringChargeRecord,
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

export class SqliteStore implements StorageAdapter {
  readonly driver = "sqlite" as const;
  private readonly db: DatabaseSync;
  private readonly encryptionKey?: string;

  constructor(databasePath: string, encryptionKey?: string) {
    this.encryptionKey = encryptionKey;

    if (databasePath !== ":memory:") {
      const dir = path.dirname(path.resolve(databasePath));
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA temp_store = MEMORY;");
    this.db.exec("PRAGMA cache_size = -16000;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS oauth_tokens (
        tenant_id TEXT PRIMARY KEY,
        access_token TEXT NOT NULL,
        refresh_token TEXT NOT NULL,
        token_type TEXT NOT NULL DEFAULT 'Bearer',
        scope TEXT NOT NULL DEFAULT '',
        expires_at INTEGER NOT NULL,
        refresh_expires_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_states (
        state TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS company_tenants (
        company_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_quotas (
        tenant_id TEXT NOT NULL,
        date_key TEXT NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (tenant_id, date_key)
      );

      CREATE TABLE IF NOT EXISTS webhook_events (
        event_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        event TEXT NOT NULL,
        company_id TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL,
        received_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_dlq (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        target_url TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        signature TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 1,
        last_error TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'failed',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sync_products (
        tenant_id TEXT NOT NULL,
        id INTEGER NOT NULL,
        codigo TEXT NOT NULL DEFAULT '',
        nome TEXT NOT NULL DEFAULT '',
        preco REAL NOT NULL DEFAULT 0,
        estoque_saldo REAL NOT NULL DEFAULT 0,
        situacao TEXT NOT NULL DEFAULT 'A',
        tipo TEXT NOT NULL DEFAULT 'P',
        raw_json TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_products_codigo ON sync_products(tenant_id, codigo);
      CREATE INDEX IF NOT EXISTS idx_sync_products_stock ON sync_products(tenant_id, estoque_saldo);

      CREATE TABLE IF NOT EXISTS sync_contacts (
        tenant_id TEXT NOT NULL,
        id INTEGER NOT NULL,
        nome TEXT NOT NULL DEFAULT '',
        numero_documento TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        telefone TEXT NOT NULL DEFAULT '',
        situacao TEXT NOT NULL DEFAULT 'A',
        raw_json TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_contacts_doc ON sync_contacts(tenant_id, numero_documento);

      CREATE TABLE IF NOT EXISTS sync_orders (
        tenant_id TEXT NOT NULL,
        id INTEGER NOT NULL,
        numero TEXT NOT NULL DEFAULT '',
        data_pedido TEXT NOT NULL DEFAULT '',
        contato_id INTEGER,
        contato_nome TEXT NOT NULL DEFAULT '',
        contato_documento TEXT NOT NULL DEFAULT '',
        situacao_id INTEGER,
        situacao_valor TEXT NOT NULL DEFAULT '',
        total REAL NOT NULL DEFAULT 0,
        codigo_rastreamento TEXT NOT NULL DEFAULT '',
        nfe_chave TEXT NOT NULL DEFAULT '',
        nfe_numero TEXT NOT NULL DEFAULT '',
        raw_json TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_orders_numero ON sync_orders(tenant_id, numero);
      CREATE INDEX IF NOT EXISTS idx_sync_orders_doc ON sync_orders(tenant_id, contato_documento);
      CREATE INDEX IF NOT EXISTS idx_sync_orders_date ON sync_orders(tenant_id, data_pedido);

      CREATE TABLE IF NOT EXISTS sync_invoices (
        tenant_id TEXT NOT NULL,
        id INTEGER NOT NULL,
        numero TEXT NOT NULL DEFAULT '',
        serie TEXT NOT NULL DEFAULT '',
        chave_acesso TEXT NOT NULL DEFAULT '',
        situacao TEXT NOT NULL DEFAULT '',
        pedido_id INTEGER,
        valor_nota REAL NOT NULL DEFAULT 0,
        data_emissao TEXT NOT NULL DEFAULT '',
        link_danfe TEXT NOT NULL DEFAULT '',
        raw_json TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_invoices_pedido ON sync_invoices(tenant_id, pedido_id);

      CREATE TABLE IF NOT EXISTS sync_accounts_payable (
        tenant_id TEXT NOT NULL,
        id INTEGER NOT NULL,
        contato_id INTEGER,
        contato_nome TEXT NOT NULL DEFAULT '',
        situacao TEXT NOT NULL DEFAULT '',
        vencimento TEXT NOT NULL DEFAULT '',
        data_emissao TEXT NOT NULL DEFAULT '',
        valor REAL NOT NULL DEFAULT 0,
        saldo REAL NOT NULL DEFAULT 0,
        historico TEXT NOT NULL DEFAULT '',
        forma_pagamento_id INTEGER,
        categoria_id INTEGER,
        raw_json TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_accounts_payable_vencimento ON sync_accounts_payable(tenant_id, vencimento);
      CREATE INDEX IF NOT EXISTS idx_sync_accounts_payable_situacao ON sync_accounts_payable(tenant_id, situacao);

      CREATE TABLE IF NOT EXISTS sync_accounts_receivable (
        tenant_id TEXT NOT NULL,
        id INTEGER NOT NULL,
        contato_id INTEGER,
        contato_nome TEXT NOT NULL DEFAULT '',
        situacao TEXT NOT NULL DEFAULT '',
        vencimento TEXT NOT NULL DEFAULT '',
        data_emissao TEXT NOT NULL DEFAULT '',
        valor REAL NOT NULL DEFAULT 0,
        saldo REAL NOT NULL DEFAULT 0,
        historico TEXT NOT NULL DEFAULT '',
        forma_pagamento_id INTEGER,
        categoria_id INTEGER,
        raw_json TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_accounts_receivable_vencimento ON sync_accounts_receivable(tenant_id, vencimento);
      CREATE INDEX IF NOT EXISTS idx_sync_accounts_receivable_situacao ON sync_accounts_receivable(tenant_id, situacao);

      CREATE TABLE IF NOT EXISTS sync_payments (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'mercadopago',
        external_reference TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        status_detail TEXT NOT NULL DEFAULT '',
        payment_method_id TEXT NOT NULL DEFAULT '',
        payment_type_id TEXT NOT NULL DEFAULT '',
        transaction_amount REAL NOT NULL DEFAULT 0,
        net_received_amount REAL NOT NULL DEFAULT 0,
        fee_amount REAL NOT NULL DEFAULT 0,
        currency_id TEXT NOT NULL DEFAULT 'BRL',
        payer_email TEXT NOT NULL DEFAULT '',
        payer_document TEXT NOT NULL DEFAULT '',
        date_approved TEXT NOT NULL DEFAULT '',
        raw_json TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_payments_extref ON sync_payments(tenant_id, external_reference);
      CREATE INDEX IF NOT EXISTS idx_sync_payments_status ON sync_payments(tenant_id, status);

      CREATE TABLE IF NOT EXISTS sync_ml_items (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        sku TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        price REAL NOT NULL DEFAULT 0,
        available_quantity INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        permalink TEXT NOT NULL DEFAULT '',
        raw_json TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_ml_items_sku ON sync_ml_items(tenant_id, sku);

      CREATE TABLE IF NOT EXISTS sync_ml_questions (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        item_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'UNANSWERED',
        text TEXT NOT NULL DEFAULT '',
        answer_text TEXT NOT NULL DEFAULT '',
        buyer_id TEXT NOT NULL DEFAULT '',
        date_created TEXT NOT NULL DEFAULT '',
        raw_json TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sync_ml_questions_status ON sync_ml_questions(tenant_id, status);

      CREATE TABLE IF NOT EXISTS whatsapp_messages (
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
        raw_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_created ON whatsapp_messages(tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone ON whatsapp_messages(tenant_id, phone, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_order ON whatsapp_messages(tenant_id, order_number, event_type);

      CREATE TABLE IF NOT EXISTS openbot_deliveries (
        tenant_id TEXT NOT NULL,
        delivery_id TEXT NOT NULL,
        event_type TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'sandbox',
        auth_mode TEXT NOT NULL DEFAULT 'hmac',
        target_origin TEXT NOT NULL DEFAULT '',
        http_status INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'simulated',
        attempts INTEGER NOT NULL DEFAULT 1,
        payload_json TEXT NOT NULL,
        response_snippet TEXT NOT NULL DEFAULT '',
        last_error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, delivery_id)
      );

      CREATE INDEX IF NOT EXISTS idx_openbot_deliveries_created ON openbot_deliveries(tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_openbot_deliveries_event ON openbot_deliveries(tenant_id, event_type, created_at DESC);

      CREATE TABLE IF NOT EXISTS agentes_chat_deliveries (
        tenant_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        event_type TEXT NOT NULL DEFAULT '',
        group_key TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'sandbox',
        signed INTEGER NOT NULL DEFAULT 0,
        target_origin TEXT NOT NULL DEFAULT '',
        http_status INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'simulated',
        run_id TEXT NOT NULL DEFAULT '',
        attempts INTEGER NOT NULL DEFAULT 1,
        payload_json TEXT NOT NULL,
        response_snippet TEXT NOT NULL DEFAULT '',
        last_error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, idempotency_key)
      );

      CREATE INDEX IF NOT EXISTS idx_agentes_chat_deliveries_created ON agentes_chat_deliveries(tenant_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agentes_chat_deliveries_event ON agentes_chat_deliveries(tenant_id, event_type, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agentes_chat_deliveries_group ON agentes_chat_deliveries(tenant_id, group_key, updated_at DESC);

      CREATE TABLE IF NOT EXISTS pix_charges (
        tenant_id TEXT NOT NULL,
        txid TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'cob',
        psp TEXT NOT NULL DEFAULT 'generic-bacen',
        status TEXT NOT NULL DEFAULT 'ATIVA',
        order_number TEXT NOT NULL DEFAULT '',
        pix_key TEXT NOT NULL DEFAULT '',
        amount REAL NOT NULL DEFAULT 0,
        cbs_amount REAL NOT NULL DEFAULT 0,
        ibs_amount REAL NOT NULL DEFAULT 0,
        estimated_net_amount REAL NOT NULL DEFAULT 0,
        fiscal_access_key TEXT NOT NULL DEFAULT '',
        due_date TEXT NOT NULL DEFAULT '',
        expiration_seconds INTEGER NOT NULL DEFAULT 3600,
        debtor_document TEXT NOT NULL DEFAULT '',
        debtor_name TEXT NOT NULL DEFAULT '',
        location_url TEXT NOT NULL DEFAULT '',
        pix_copia_e_cola TEXT NOT NULL DEFAULT '',
        end_to_end_id TEXT NOT NULL DEFAULT '',
        raw_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, txid)
      );

      CREATE INDEX IF NOT EXISTS idx_pix_charges_order ON pix_charges(tenant_id, order_number);
      CREATE INDEX IF NOT EXISTS idx_pix_charges_status ON pix_charges(tenant_id, status, updated_at DESC);

      CREATE TABLE IF NOT EXISTS pix_recurrences (
        tenant_id TEXT NOT NULL,
        id_rec TEXT NOT NULL,
        psp TEXT NOT NULL DEFAULT 'generic-bacen',
        status TEXT NOT NULL DEFAULT 'CRIADA',
        contract_id TEXT NOT NULL DEFAULT '',
        contract_object TEXT NOT NULL DEFAULT '',
        convenio TEXT NOT NULL DEFAULT '',
        periodicidade TEXT NOT NULL DEFAULT 'MENSAL',
        start_date TEXT NOT NULL DEFAULT '',
        end_date TEXT NOT NULL DEFAULT '',
        fixed_amount REAL,
        min_amount REAL,
        retry_policy TEXT NOT NULL DEFAULT 'NAO_PERMITE',
        debtor_document TEXT NOT NULL DEFAULT '',
        debtor_name TEXT NOT NULL DEFAULT '',
        payer_ispb TEXT NOT NULL DEFAULT '',
        loc_id INTEGER,
        location_url TEXT NOT NULL DEFAULT '',
        solic_rec_id TEXT NOT NULL DEFAULT '',
        solic_rec_status TEXT NOT NULL DEFAULT '',
        rejection_code TEXT NOT NULL DEFAULT '',
        rejection_reason TEXT NOT NULL DEFAULT '',
        raw_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id_rec)
      );

      CREATE INDEX IF NOT EXISTS idx_pix_recurrences_status ON pix_recurrences(tenant_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pix_recurrences_contract ON pix_recurrences(tenant_id, contract_id);
      CREATE INDEX IF NOT EXISTS idx_pix_recurrences_solic ON pix_recurrences(tenant_id, solic_rec_id);

      CREATE TABLE IF NOT EXISTS pix_recurring_charges (
        tenant_id TEXT NOT NULL,
        txid TEXT NOT NULL,
        id_rec TEXT NOT NULL,
        psp TEXT NOT NULL DEFAULT 'generic-bacen',
        status TEXT NOT NULL DEFAULT 'CRIADA',
        order_number TEXT NOT NULL DEFAULT '',
        due_date TEXT NOT NULL DEFAULT '',
        adjust_business_day INTEGER NOT NULL DEFAULT 1,
        amount REAL NOT NULL DEFAULT 0,
        cbs_amount REAL NOT NULL DEFAULT 0,
        ibs_amount REAL NOT NULL DEFAULT 0,
        estimated_net_amount REAL NOT NULL DEFAULT 0,
        fiscal_access_key TEXT NOT NULL DEFAULT '',
        attempts_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_status TEXT NOT NULL DEFAULT '',
        last_rejection_code TEXT NOT NULL DEFAULT '',
        last_rejection_desc TEXT NOT NULL DEFAULT '',
        last_settlement_date TEXT NOT NULL DEFAULT '',
        end_to_end_id TEXT NOT NULL DEFAULT '',
        raw_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, txid)
      );

      CREATE INDEX IF NOT EXISTS idx_pix_recurring_charges_rec ON pix_recurring_charges(tenant_id, id_rec, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pix_recurring_charges_status ON pix_recurring_charges(tenant_id, status, updated_at DESC);

      CREATE TABLE IF NOT EXISTS pix_cobv_batches (
        tenant_id TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        psp TEXT NOT NULL DEFAULT 'generic-bacen',
        description TEXT NOT NULL DEFAULT '',
        total_items INTEGER NOT NULL DEFAULT 0,
        created_items INTEGER NOT NULL DEFAULT 0,
        processing_items INTEGER NOT NULL DEFAULT 0,
        denied_items INTEGER NOT NULL DEFAULT 0,
        raw_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, batch_id)
      );

      CREATE INDEX IF NOT EXISTS idx_pix_cobv_batches_updated ON pix_cobv_batches(tenant_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS mcp_pending_approvals (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        args_digest TEXT NOT NULL,
        args_json TEXT NOT NULL,
        args_preview_json TEXT NOT NULL DEFAULT '{}',
        caller_identity TEXT NOT NULL DEFAULT 'unknown',
        amount_brl REAL,
        status TEXT NOT NULL DEFAULT 'pending',
        decision_by TEXT NOT NULL DEFAULT '',
        decision_note TEXT NOT NULL DEFAULT '',
        execution_result_json TEXT NOT NULL DEFAULT '',
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        decided_at INTEGER,
        executed_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_mcp_approvals_status ON mcp_pending_approvals(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mcp_approvals_tenant ON mcp_pending_approvals(tenant_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS mcp_approval_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        approval_id TEXT NOT NULL DEFAULT '',
        tenant_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        caller_identity TEXT NOT NULL DEFAULT 'unknown',
        args_digest TEXT NOT NULL,
        event TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT '',
        outcome TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_mcp_audit_created ON mcp_approval_audit_log(created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_mcp_audit_approval ON mcp_approval_audit_log(approval_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS privacy_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL,
        action TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT 'admin',
        subject_digest TEXT NOT NULL DEFAULT '',
        summary_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_privacy_audit_created ON privacy_audit_log(created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_privacy_audit_tenant ON privacy_audit_log(tenant_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL,
        resource TEXT NOT NULL,
        status TEXT NOT NULL,
        items_synced INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        error_message TEXT
      );

      CREATE VIEW IF NOT EXISTS vw_sales_daily AS
      SELECT
        tenant_id,
        substr(data_pedido, 1, 10) AS day,
        COUNT(*) AS orders_count,
        ROUND(SUM(total), 2) AS gross_revenue,
        ROUND(AVG(total), 2) AS avg_ticket
      FROM sync_orders
      WHERE data_pedido != ''
      GROUP BY tenant_id, substr(data_pedido, 1, 10)
      ORDER BY day DESC;

      CREATE VIEW IF NOT EXISTS vw_low_stock_products AS
      SELECT
        tenant_id,
        id,
        codigo,
        nome,
        preco,
        estoque_saldo,
        situacao,
        synced_at
      FROM sync_products
      WHERE situacao = 'A' AND estoque_saldo <= 10
      ORDER BY estoque_saldo ASC, nome ASC;

      CREATE VIEW IF NOT EXISTS vw_order_fulfillment AS
      SELECT
        o.tenant_id,
        o.id AS order_id,
        o.numero AS order_number,
        o.data_pedido,
        o.contato_nome,
        o.contato_documento,
        o.situacao_valor,
        o.total,
        o.codigo_rastreamento,
        COALESCE(NULLIF(o.nfe_numero, ''), i.numero, '') AS nfe_numero,
        COALESCE(NULLIF(o.nfe_chave, ''), i.chave_acesso, '') AS nfe_chave,
        COALESCE(i.link_danfe, '') AS link_danfe
      FROM sync_orders o
      LEFT JOIN sync_invoices i
        ON i.tenant_id = o.tenant_id AND i.pedido_id = o.id;

      CREATE VIEW IF NOT EXISTS vw_payment_reconciliation AS
      SELECT
        o.tenant_id,
        o.id AS order_id,
        o.numero AS order_number,
        o.data_pedido,
        o.contato_nome,
        o.situacao_valor AS erp_status,
        ROUND(o.total, 2) AS order_total,
        p.id AS payment_id,
        COALESCE(p.provider, '') AS payment_provider,
        COALESCE(p.status, 'unpaid') AS payment_status,
        COALESCE(p.payment_method_id, '') AS payment_method_id,
        ROUND(COALESCE(p.transaction_amount, 0), 2) AS paid_amount,
        ROUND(COALESCE(p.net_received_amount, 0), 2) AS net_received_amount,
        ROUND(COALESCE(p.fee_amount, 0), 2) AS gateway_fee_amount,
        ROUND(COALESCE(p.transaction_amount, 0) - o.total, 2) AS difference_amount,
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
        ON p.tenant_id = o.tenant_id AND p.external_reference = o.numero;

      CREATE VIEW IF NOT EXISTS vw_ml_stock_drift AS
      SELECT
        m.tenant_id,
        m.id AS ml_item_id,
        m.sku,
        m.title AS ml_title,
        m.status AS ml_status,
        m.available_quantity AS ml_stock,
        ROUND(m.price, 2) AS ml_price,
        p.id AS erp_product_id,
        COALESCE(p.nome, '') AS erp_name,
        COALESCE(p.estoque_saldo, 0) AS erp_stock,
        ROUND(COALESCE(p.preco, 0), 2) AS erp_price,
        (m.available_quantity - COALESCE(p.estoque_saldo, 0)) AS stock_diff,
        ROUND(m.price - COALESCE(p.preco, 0), 2) AS price_diff,
        CASE
          WHEN p.id IS NULL THEN 'SKU_NOT_IN_ERP'
          WHEN m.available_quantity > p.estoque_saldo THEN 'OVERSELL_RISK'
          WHEN m.available_quantity < p.estoque_saldo THEN 'UNDERSTOCKED_ON_ML'
          WHEN ABS(m.price - p.preco) > 0.05 THEN 'PRICE_MISMATCH'
          ELSE 'IN_SYNC'
        END AS drift_status
      FROM sync_ml_items m
      LEFT JOIN sync_products p
        ON p.tenant_id = m.tenant_id AND LOWER(p.codigo) = LOWER(m.sku) AND m.sku != '';

      CREATE VIEW IF NOT EXISTS vw_cashflow_daily AS
      SELECT
        tenant_id,
        day,
        ROUND(SUM(inflow), 2) AS inflows,
        ROUND(SUM(outflow), 2) AS outflows,
        ROUND(SUM(inflow) - SUM(outflow), 2) AS net_balance,
        SUM(receivable_cnt) AS receivables_count,
        SUM(payable_cnt) AS payables_count
      FROM (
        SELECT
          tenant_id,
          substr(vencimento, 1, 10) AS day,
          valor AS inflow,
          0.0 AS outflow,
          1 AS receivable_cnt,
          0 AS payable_cnt
        FROM sync_accounts_receivable
        WHERE vencimento != ''
        UNION ALL
        SELECT
          tenant_id,
          substr(vencimento, 1, 10) AS day,
          0.0 AS inflow,
          valor AS outflow,
          0 AS receivable_cnt,
          1 AS payable_cnt
        FROM sync_accounts_payable
        WHERE vencimento != ''
      ) cf
      GROUP BY tenant_id, day
      ORDER BY day DESC;
    `);
  }

  init(): void {
    // Schema already initialized synchronously in constructor
  }

  close(): void {
    this.db.close();
  }

  checkHealth(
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
  ): StorageHealthResult {
    const start = performance.now();
    this.db.prepare("SELECT 1 AS ok").get();
    const rows = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<Record<string, unknown>>;
    const foundSet = new Set(rows.map((r) => String(r.name)));
    const missingTables = requiredTables.filter((t) => !foundSet.has(t));
    const latencyMs = Number((performance.now() - start).toFixed(2));
    return {
      ok: missingTables.length === 0,
      driver: "sqlite",
      latencyMs,
      tablesFound: Array.from(foundSet).sort(),
      missingTables,
    };
  }

  // --- OAuth Tokens ---

  saveToken(token: StoredOAuthToken): void {
    const stmt = this.db.prepare(`
      INSERT INTO oauth_tokens (
        tenant_id, access_token, refresh_token, token_type, scope,
        expires_at, refresh_expires_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET
        access_token = excluded.access_token,
        refresh_token = excluded.refresh_token,
        token_type = excluded.token_type,
        scope = excluded.scope,
        expires_at = excluded.expires_at,
        refresh_expires_at = excluded.refresh_expires_at,
        updated_at = excluded.updated_at
    `);
    stmt.run(
      token.tenantId,
      encryptSecret(token.accessToken, this.encryptionKey),
      encryptSecret(token.refreshToken, this.encryptionKey),
      token.tokenType,
      token.scope,
      token.expiresAt,
      token.refreshExpiresAt,
      token.updatedAt
    );
  }

  getToken(tenantId: string): StoredOAuthToken | null {
    const stmt = this.db.prepare(`SELECT * FROM oauth_tokens WHERE tenant_id = ?`);
    const row = stmt.get(tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;

    return {
      tenantId: String(row.tenant_id),
      accessToken: decryptSecret(String(row.access_token), this.encryptionKey),
      refreshToken: decryptSecret(String(row.refresh_token), this.encryptionKey),
      tokenType: String(row.token_type),
      scope: String(row.scope),
      expiresAt: Number(row.expires_at),
      refreshExpiresAt: Number(row.refresh_expires_at),
      updatedAt: Number(row.updated_at),
    };
  }

  deleteToken(tenantId: string): void {
    this.db.prepare(`DELETE FROM oauth_tokens WHERE tenant_id = ?`).run(tenantId);
  }

  listTokenStatuses(): TokenStatusSummary[] {
    const now = Date.now();
    const rows = this.db
      .prepare(
        `SELECT tenant_id, expires_at, refresh_expires_at, updated_at FROM oauth_tokens ORDER BY tenant_id`
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      tenantId: String(row.tenant_id),
      expiresAt: Number(row.expires_at),
      refreshExpiresAt: Number(row.refresh_expires_at),
      updatedAt: Number(row.updated_at),
      expired: Number(row.expires_at) <= now,
    }));
  }

  // --- OAuth States ---

  saveOAuthState(state: string, tenantId: string, ttlMs = 10 * 60 * 1000): void {
    const expiresAt = Date.now() + ttlMs;
    this.db
      .prepare(`DELETE FROM oauth_states WHERE expires_at < ?`)
      .run(Date.now());
    this.db
      .prepare(`INSERT INTO oauth_states (state, tenant_id, expires_at) VALUES (?, ?, ?)`)
      .run(state, tenantId, expiresAt);
  }

  consumeOAuthState(state: string): string | null {
    const row = this.db
      .prepare(`SELECT tenant_id, expires_at FROM oauth_states WHERE state = ?`)
      .get(state) as Record<string, unknown> | undefined;

    if (!row) return null;
    this.db.prepare(`DELETE FROM oauth_states WHERE state = ?`).run(state);

    if (Number(row.expires_at) < Date.now()) {
      return null;
    }
    return String(row.tenant_id);
  }

  // --- Company ID -> Tenant mapping ---

  mapCompanyToTenant(companyId: string, tenantId: string): void {
    if (!companyId) return;
    this.db
      .prepare(`
        INSERT INTO company_tenants (company_id, tenant_id, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(company_id) DO UPDATE SET
          tenant_id = excluded.tenant_id,
          updated_at = excluded.updated_at
      `)
      .run(companyId, tenantId, Date.now());
  }

  getTenantByCompanyId(companyId: string): string | null {
    if (!companyId) return null;
    const row = this.db
      .prepare(`SELECT tenant_id FROM company_tenants WHERE company_id = ?`)
      .get(companyId) as Record<string, unknown> | undefined;
    return row ? String(row.tenant_id) : null;
  }

  // --- Daily Quotas ---

  incrementDailyQuota(tenantId: string, dateKey: string): number {
    this.db
      .prepare(`
        INSERT INTO daily_quotas (tenant_id, date_key, request_count)
        VALUES (?, ?, 1)
        ON CONFLICT(tenant_id, date_key) DO UPDATE SET
          request_count = request_count + 1
      `)
      .run(tenantId, dateKey);

    return this.getDailyQuota(tenantId, dateKey);
  }

  getDailyQuota(tenantId: string, dateKey: string): number {
    const row = this.db
      .prepare(`SELECT request_count FROM daily_quotas WHERE tenant_id = ? AND date_key = ?`)
      .get(tenantId, dateKey) as Record<string, unknown> | undefined;
    return row ? Number(row.request_count) : 0;
  }

  // --- Webhooks & DLQ ---

  recordWebhookEventIfNew(record: WebhookEventRecord): boolean {
    const existing = this.db
      .prepare(`SELECT event_id FROM webhook_events WHERE event_id = ?`)
      .get(record.eventId);
    if (existing) return false;

    this.db
      .prepare(`
        INSERT INTO webhook_events (event_id, tenant_id, event, company_id, payload_json, received_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.eventId,
        record.tenantId,
        record.event,
        record.companyId,
        record.payloadJson,
        record.receivedAt
      );
    return true;
  }

  listRecentWebhooks(limit = 50): WebhookEventRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM webhook_events ORDER BY received_at DESC LIMIT ?`)
      .all(limit) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      eventId: String(row.event_id),
      tenantId: String(row.tenant_id),
      event: String(row.event),
      companyId: String(row.company_id),
      payloadJson: String(row.payload_json),
      receivedAt: Number(row.received_at),
    }));
  }

  insertWebhookDlq(entry: Omit<WebhookDlqRecord, "id">): number {
    const result = this.db
      .prepare(`
        INSERT INTO webhook_dlq (
          event_id, tenant_id, target_url, payload_json, signature,
          attempts, last_error, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        entry.eventId,
        entry.tenantId,
        entry.targetUrl,
        entry.payloadJson,
        entry.signature,
        entry.attempts,
        entry.lastError,
        entry.status,
        entry.createdAt,
        entry.updatedAt
      );
    return Number(result.lastInsertRowid);
  }

  listWebhookDlq(status?: "failed" | "replayed", limit = 100): WebhookDlqRecord[] {
    const rows = (
      status
        ? this.db
            .prepare(`SELECT * FROM webhook_dlq WHERE status = ? ORDER BY created_at DESC LIMIT ?`)
            .all(status, limit)
        : this.db
            .prepare(`SELECT * FROM webhook_dlq ORDER BY created_at DESC LIMIT ?`)
            .all(limit)
    ) as Array<Record<string, unknown>>;

    return rows.map(mapDlqRow);
  }

  getWebhookDlqById(id: number): WebhookDlqRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM webhook_dlq WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapDlqRow(row) : null;
  }

  updateWebhookDlqStatus(
    id: number,
    status: "failed" | "replayed",
    attempts: number,
    lastError: string
  ): void {
    this.db
      .prepare(`
        UPDATE webhook_dlq
        SET status = ?, attempts = ?, last_error = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(status, attempts, lastError, Date.now(), id);
  }

  // --- SQL / BI Sync Mirror ---

  upsertProduct(
    p: SyncedProduct,
    options: { preserveExistingStock?: boolean } = {}
  ): void {
    const preserveStock = options.preserveExistingStock ? 1 : 0;
    this.db
      .prepare(`
        INSERT INTO sync_products (
          tenant_id, id, codigo, nome, preco, estoque_saldo, situacao, tipo, raw_json, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id) DO UPDATE SET
          codigo = CASE WHEN excluded.codigo != '' THEN excluded.codigo ELSE sync_products.codigo END,
          nome = CASE WHEN excluded.nome != '' THEN excluded.nome ELSE sync_products.nome END,
          preco = excluded.preco,
          estoque_saldo = CASE WHEN ? = 1 THEN sync_products.estoque_saldo ELSE excluded.estoque_saldo END,
          situacao = CASE WHEN excluded.situacao != '' THEN excluded.situacao ELSE sync_products.situacao END,
          tipo = CASE WHEN excluded.tipo != '' THEN excluded.tipo ELSE sync_products.tipo END,
          raw_json = excluded.raw_json,
          synced_at = excluded.synced_at
      `)
      .run(
        p.tenantId,
        p.id,
        p.codigo,
        p.nome,
        p.preco,
        p.estoqueSaldo,
        p.situacao,
        p.tipo,
        p.rawJson,
        p.syncedAt,
        preserveStock
      );
  }

  deleteProduct(tenantId: string, productId: number): void {
    this.db
      .prepare(`DELETE FROM sync_products WHERE tenant_id = ? AND id = ?`)
      .run(tenantId, productId);
  }

  updateProductStock(
    tenantId: string,
    productId: number,
    saldo: number,
    sku?: string
  ): void {
    const cleanSku = (sku ?? "").trim();
    this.db
      .prepare(`
        UPDATE sync_products
        SET estoque_saldo = ?,
            codigo = CASE WHEN codigo = '' AND ? != '' THEN ? ELSE codigo END,
            synced_at = ?
        WHERE tenant_id = ? AND id = ?
      `)
      .run(saldo, cleanSku, cleanSku, Date.now(), tenantId, productId);
  }

  updateProductPrice(tenantId: string, productId: number, preco: number): void {
    this.db
      .prepare(`
        UPDATE sync_products
        SET preco = ?, synced_at = ?
        WHERE tenant_id = ? AND id = ?
      `)
      .run(preco, Date.now(), tenantId, productId);
  }

  upsertContact(c: SyncedContact): void {
    this.db
      .prepare(`
        INSERT INTO sync_contacts (
          tenant_id, id, nome, numero_documento, email, telefone, situacao, raw_json, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id) DO UPDATE SET
          nome = CASE WHEN excluded.nome != '' THEN excluded.nome ELSE sync_contacts.nome END,
          numero_documento = CASE WHEN excluded.numero_documento != '' THEN excluded.numero_documento ELSE sync_contacts.numero_documento END,
          email = CASE WHEN excluded.email != '' THEN excluded.email ELSE sync_contacts.email END,
          telefone = CASE WHEN excluded.telefone != '' THEN excluded.telefone ELSE sync_contacts.telefone END,
          situacao = CASE WHEN excluded.situacao != '' THEN excluded.situacao ELSE sync_contacts.situacao END,
          raw_json = excluded.raw_json,
          synced_at = excluded.synced_at
      `)
      .run(
        c.tenantId,
        c.id,
        c.nome,
        c.numeroDocumento,
        c.email,
        c.telefone,
        c.situacao,
        c.rawJson,
        c.syncedAt
      );
  }

  upsertOrder(o: SyncedOrder): void {
    this.db
      .prepare(`
        INSERT INTO sync_orders (
          tenant_id, id, numero, data_pedido, contato_id, contato_nome, contato_documento,
          situacao_id, situacao_valor, total, codigo_rastreamento, nfe_chave, nfe_numero,
          raw_json, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id) DO UPDATE SET
          numero = CASE WHEN excluded.numero != '' THEN excluded.numero ELSE sync_orders.numero END,
          data_pedido = CASE WHEN excluded.data_pedido != '' THEN excluded.data_pedido ELSE sync_orders.data_pedido END,
          contato_id = COALESCE(excluded.contato_id, sync_orders.contato_id),
          contato_nome = CASE WHEN excluded.contato_nome != '' THEN excluded.contato_nome ELSE sync_orders.contato_nome END,
          contato_documento = CASE WHEN excluded.contato_documento != '' THEN excluded.contato_documento ELSE sync_orders.contato_documento END,
          situacao_id = COALESCE(excluded.situacao_id, sync_orders.situacao_id),
          situacao_valor = CASE WHEN excluded.situacao_valor != '' THEN excluded.situacao_valor ELSE sync_orders.situacao_valor END,
          total = excluded.total,
          codigo_rastreamento = CASE WHEN excluded.codigo_rastreamento != '' THEN excluded.codigo_rastreamento ELSE sync_orders.codigo_rastreamento END,
          nfe_chave = CASE WHEN excluded.nfe_chave != '' THEN excluded.nfe_chave ELSE sync_orders.nfe_chave END,
          nfe_numero = CASE WHEN excluded.nfe_numero != '' THEN excluded.nfe_numero ELSE sync_orders.nfe_numero END,
          raw_json = excluded.raw_json,
          synced_at = excluded.synced_at
      `)
      .run(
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
        o.syncedAt
      );
  }

  updateOrderTracking(tenantId: string, orderId: number, codigoRastreamento: string): void {
    const clean = codigoRastreamento.trim();
    if (!clean) return;
    this.db
      .prepare(`
        UPDATE sync_orders
        SET codigo_rastreamento = ?, synced_at = ?
        WHERE tenant_id = ? AND id = ?
      `)
      .run(clean, Date.now(), tenantId, orderId);
  }

  deleteOrder(tenantId: string, orderId: number): void {
    this.db
      .prepare(`DELETE FROM sync_orders WHERE tenant_id = ? AND id = ?`)
      .run(tenantId, orderId);
  }

  upsertInvoice(i: SyncedInvoice): void {
    this.db
      .prepare(`
        INSERT INTO sync_invoices (
          tenant_id, id, numero, serie, chave_acesso, situacao, pedido_id,
          valor_nota, data_emissao, link_danfe, raw_json, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id) DO UPDATE SET
          numero = CASE WHEN excluded.numero != '' THEN excluded.numero ELSE sync_invoices.numero END,
          serie = CASE WHEN excluded.serie != '' THEN excluded.serie ELSE sync_invoices.serie END,
          chave_acesso = CASE WHEN excluded.chave_acesso != '' THEN excluded.chave_acesso ELSE sync_invoices.chave_acesso END,
          situacao = CASE WHEN excluded.situacao != '' THEN excluded.situacao ELSE sync_invoices.situacao END,
          pedido_id = COALESCE(excluded.pedido_id, sync_invoices.pedido_id),
          valor_nota = CASE WHEN excluded.valor_nota > 0 THEN excluded.valor_nota ELSE sync_invoices.valor_nota END,
          data_emissao = CASE WHEN excluded.data_emissao != '' THEN excluded.data_emissao ELSE sync_invoices.data_emissao END,
          link_danfe = CASE WHEN excluded.link_danfe != '' THEN excluded.link_danfe ELSE sync_invoices.link_danfe END,
          raw_json = excluded.raw_json,
          synced_at = excluded.synced_at
      `)
      .run(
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
        i.syncedAt
      );
  }

  deleteInvoice(tenantId: string, invoiceId: number): void {
    this.db
      .prepare(`DELETE FROM sync_invoices WHERE tenant_id = ? AND id = ?`)
      .run(tenantId, invoiceId);
  }

  upsertAccountPayable(record: SyncedAccountPayableRecord): void {
    this.upsertAccountRecord("sync_accounts_payable", record);
  }

  deleteAccountPayable(tenantId: string, id: number): void {
    this.db
      .prepare(`DELETE FROM sync_accounts_payable WHERE tenant_id = ? AND id = ?`)
      .run(tenantId, id);
  }

  upsertAccountReceivable(record: SyncedAccountReceivableRecord): void {
    this.upsertAccountRecord("sync_accounts_receivable", record);
  }

  deleteAccountReceivable(tenantId: string, id: number): void {
    this.db
      .prepare(`DELETE FROM sync_accounts_receivable WHERE tenant_id = ? AND id = ?`)
      .run(tenantId, id);
  }

  listAccountsPayable(
    tenantId: string,
    filters: { situacao?: string; from?: string; to?: string; limit?: number } = {}
  ): SyncedAccountPayableRecord[] {
    return this.listAccountRecords("sync_accounts_payable", tenantId, filters);
  }

  listAccountsReceivable(
    tenantId: string,
    filters: { situacao?: string; from?: string; to?: string; limit?: number } = {}
  ): SyncedAccountReceivableRecord[] {
    return this.listAccountRecords("sync_accounts_receivable", tenantId, filters);
  }

  private upsertAccountRecord(
    table: "sync_accounts_payable" | "sync_accounts_receivable",
    record: SyncedAccountPayableRecord
  ): void {
    this.db
      .prepare(`
        INSERT INTO ${table} (
          tenant_id, id, contato_id, contato_nome, situacao, vencimento, data_emissao,
          valor, saldo, historico, forma_pagamento_id, categoria_id, raw_json, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id) DO UPDATE SET
          contato_id = COALESCE(excluded.contato_id, ${table}.contato_id),
          contato_nome = CASE WHEN excluded.contato_nome != '' THEN excluded.contato_nome ELSE ${table}.contato_nome END,
          situacao = CASE WHEN excluded.situacao != '' THEN excluded.situacao ELSE ${table}.situacao END,
          vencimento = CASE WHEN excluded.vencimento != '' THEN excluded.vencimento ELSE ${table}.vencimento END,
          data_emissao = CASE WHEN excluded.data_emissao != '' THEN excluded.data_emissao ELSE ${table}.data_emissao END,
          valor = excluded.valor,
          saldo = excluded.saldo,
          historico = CASE WHEN excluded.historico != '' THEN excluded.historico ELSE ${table}.historico END,
          forma_pagamento_id = COALESCE(excluded.forma_pagamento_id, ${table}.forma_pagamento_id),
          categoria_id = COALESCE(excluded.categoria_id, ${table}.categoria_id),
          raw_json = excluded.raw_json,
          synced_at = excluded.synced_at
      `)
      .run(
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
        record.syncedAt
      );
  }

  private listAccountRecords(
    table: "sync_accounts_payable" | "sync_accounts_receivable",
    tenantId: string,
    filters: { situacao?: string; from?: string; to?: string; limit?: number }
  ): SyncedAccountPayableRecord[] {
    const clauses = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.situacao) {
      clauses.push("LOWER(situacao) = LOWER(?)");
      params.push(filters.situacao.trim());
    }
    if (filters.from) {
      clauses.push("substr(vencimento, 1, 10) >= ?");
      params.push(filters.from.trim().slice(0, 10));
    }
    if (filters.to) {
      clauses.push("substr(vencimento, 1, 10) <= ?");
      params.push(filters.to.trim().slice(0, 10));
    }

    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM ${table}
        WHERE ${clauses.join(" AND ")}
        ORDER BY vencimento DESC, id DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      tenantId: String(r.tenant_id),
      id: Number(r.id),
      contatoId: r.contato_id === null || r.contato_id === undefined ? null : Number(r.contato_id),
      contatoNome: String(r.contato_nome),
      situacao: String(r.situacao),
      vencimento: String(r.vencimento),
      dataEmissao: String(r.data_emissao),
      valor: Number(r.valor),
      saldo: Number(r.saldo),
      historico: String(r.historico),
      formaPagamentoId:
        r.forma_pagamento_id === null || r.forma_pagamento_id === undefined
          ? null
          : Number(r.forma_pagamento_id),
      categoriaId:
        r.categoria_id === null || r.categoria_id === undefined
          ? null
          : Number(r.categoria_id),
      rawJson: String(r.raw_json),
      syncedAt: Number(r.synced_at),
    }));
  }

  startSyncRun(tenantId: string, resource: string): number {
    const res = this.db
      .prepare(`
        INSERT INTO sync_runs (tenant_id, resource, status, items_synced, started_at)
        VALUES (?, ?, 'running', 0, ?)
      `)
      .run(tenantId, resource, Date.now());
    return Number(res.lastInsertRowid);
  }

  finishSyncRun(
    id: number,
    status: "completed" | "failed",
    itemsSynced: number,
    errorMessage?: string
  ): void {
    this.db
      .prepare(`
        UPDATE sync_runs
        SET status = ?, items_synced = ?, finished_at = ?, error_message = ?
        WHERE id = ?
      `)
      .run(status, itemsSynced, Date.now(), errorMessage ?? null, id);
  }

  listSyncRuns(tenantId: string, limit = 20): SyncRunRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM sync_runs WHERE tenant_id = ? ORDER BY started_at DESC LIMIT ?`)
      .all(tenantId, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      tenantId: String(r.tenant_id),
      resource: String(r.resource),
      status: String(r.status),
      itemsSynced: Number(r.items_synced),
      startedAt: Number(r.started_at),
      finishedAt: r.finished_at === null ? null : Number(r.finished_at),
      errorMessage: r.error_message === null ? null : String(r.error_message),
    }));
  }

  getLastCompletedSyncAt(tenantId: string, resource: string): number | null {
    const row = this.db
      .prepare(`
        SELECT MAX(finished_at) AS last_at
        FROM sync_runs
        WHERE tenant_id = ? AND status = 'completed' AND (resource = ? OR resource = 'all')
      `)
      .get(tenantId, resource) as Record<string, unknown> | undefined;
    if (!row || row.last_at === null || row.last_at === undefined) return null;
    return Number(row.last_at);
  }

  // --- BI & Assist Queries ---

  getSyncCounts(tenantId: string): SyncEntityCounts {
    const count = (table: string) => {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE tenant_id = ?`)
        .get(tenantId) as Record<string, unknown>;
      return Number(row.cnt ?? 0);
    };
    return {
      products: count("sync_products"),
      contacts: count("sync_contacts"),
      orders: count("sync_orders"),
      invoices: count("sync_invoices"),
      accountsPayable: count("sync_accounts_payable"),
      accountsReceivable: count("sync_accounts_receivable"),
    };
  }

  getBiSummary(tenantId: string): BiSummaryResult {
    const counts = this.getSyncCounts(tenantId);
    const revRow = this.db
      .prepare(
        `SELECT COALESCE(ROUND(SUM(total), 2), 0) AS rev, COALESCE(ROUND(AVG(total), 2), 0) AS avg_ticket FROM sync_orders WHERE tenant_id = ?`
      )
      .get(tenantId) as Record<string, unknown>;
    const lowRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM vw_low_stock_products WHERE tenant_id = ?`)
      .get(tenantId) as Record<string, unknown>;
    const recentDailySales = this.getSalesDaily(tenantId, 14);

    return {
      counts,
      revenueTotal: Number(revRow.rev ?? 0),
      averageTicket: Number(revRow.avg_ticket ?? 0),
      lowStockCount: Number(lowRow.cnt ?? 0),
      recentDailySales,
    };
  }

  getSalesDaily(tenantId: string, limit = 30): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT day, orders_count, gross_revenue, avg_ticket FROM vw_sales_daily WHERE tenant_id = ? LIMIT ?`)
      .all(tenantId, limit) as Array<Record<string, unknown>>;
  }

  getCashflowDaily(
    tenantId: string,
    filters: { from?: string; to?: string; limit?: number } = {}
  ): CashflowDailyRow[] {
    const clauses = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.from) {
      clauses.push("day >= ?");
      params.push(filters.from.trim().slice(0, 10));
    }
    if (filters.to) {
      clauses.push("day <= ?");
      params.push(filters.to.trim().slice(0, 10));
    }

    const limit = Math.min(Math.max(filters.limit ?? 30, 1), 365);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT day, inflows, outflows, net_balance, receivables_count, payables_count
        FROM vw_cashflow_daily
        WHERE ${clauses.join(" AND ")}
        ORDER BY day DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      day: String(r.day),
      inflows: Number(r.inflows ?? 0),
      outflows: Number(r.outflows ?? 0),
      net_balance: Number(r.net_balance ?? 0),
      receivables_count: Number(r.receivables_count ?? 0),
      payables_count: Number(r.payables_count ?? 0),
    }));
  }

  getLowStockProducts(tenantId: string, threshold = 10, limit = 50): Array<Record<string, unknown>> {
    return this.db
      .prepare(`
        SELECT id, codigo, nome, preco, estoque_saldo, situacao, synced_at
        FROM sync_products
        WHERE tenant_id = ? AND situacao = 'A' AND estoque_saldo <= ?
        ORDER BY estoque_saldo ASC, nome ASC
        LIMIT ?
      `)
      .all(tenantId, threshold, limit) as Array<Record<string, unknown>>;
  }

  searchOrders(
    tenantId: string,
    filters: { numero?: string; documento?: string; status?: string; limit?: number }
  ): Array<Record<string, unknown>> {
    const clauses = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.numero) {
      clauses.push("order_number = ?");
      params.push(filters.numero.trim());
    }
    if (filters.documento) {
      const cleanDoc = filters.documento.replace(/\D/g, "");
      clauses.push("REPLACE(REPLACE(REPLACE(contato_documento, '.', ''), '-', ''), '/', '') = ?");
      params.push(cleanDoc);
    }
    if (filters.status) {
      clauses.push("LOWER(situacao_valor) LIKE ?");
      params.push(`%${filters.status.toLowerCase()}%`);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    return this.db
      .prepare(`
        SELECT * FROM vw_order_fulfillment
        WHERE ${clauses.join(" AND ")}
        ORDER BY data_pedido DESC, order_id DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;
  }

  searchProducts(
    tenantId: string,
    query: string,
    limit = 20
  ): Array<Record<string, unknown>> {
    const term = `%${query.trim().toLowerCase()}%`;
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    return this.db
      .prepare(`
        SELECT id, codigo, nome, preco, estoque_saldo, situacao, synced_at
        FROM sync_products
        WHERE tenant_id = ? AND (LOWER(nome) LIKE ? OR LOWER(codigo) LIKE ?)
        ORDER BY estoque_saldo DESC, nome ASC
        LIMIT ?
      `)
      .all(tenantId, term, term, safeLimit) as Array<Record<string, unknown>>;
  }

  listProductsForAudit(
    tenantId: string,
    limit = 500
  ): Array<{ id: number; codigo: string; nome: string; preco: number; situacao: string; rawJson: string }> {
    const safeLimit = Math.min(Math.max(limit, 1), 5000);
    const rows = this.db
      .prepare(`
        SELECT id, codigo, nome, preco, situacao, raw_json
        FROM sync_products
        WHERE tenant_id = ?
        ORDER BY id ASC
        LIMIT ?
      `)
      .all(tenantId, safeLimit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      codigo: String(r.codigo ?? ""),
      nome: String(r.nome ?? ""),
      preco: Number(r.preco ?? 0),
      situacao: String(r.situacao ?? "A"),
      rawJson: String(r.raw_json ?? "{}"),
    }));
  }

  // --- Payment Mirror & ERP Reconciliation ---

  upsertPayment(p: SyncedPayment): void {
    this.db
      .prepare(`
        INSERT INTO sync_payments (
          tenant_id, id, provider, external_reference, status, status_detail,
          payment_method_id, payment_type_id, transaction_amount, net_received_amount,
          fee_amount, currency_id, payer_email, payer_document, date_approved, raw_json, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id) DO UPDATE SET
          provider = excluded.provider,
          external_reference = excluded.external_reference,
          status = excluded.status,
          status_detail = excluded.status_detail,
          payment_method_id = excluded.payment_method_id,
          payment_type_id = excluded.payment_type_id,
          transaction_amount = excluded.transaction_amount,
          net_received_amount = excluded.net_received_amount,
          fee_amount = excluded.fee_amount,
          currency_id = excluded.currency_id,
          payer_email = excluded.payer_email,
          payer_document = excluded.payer_document,
          date_approved = excluded.date_approved,
          raw_json = excluded.raw_json,
          synced_at = excluded.synced_at
      `)
      .run(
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
        p.syncedAt
      );
  }

  getPaymentById(tenantId: string, paymentId: string): SyncedPayment | null {
    const row = this.db
      .prepare(`SELECT * FROM sync_payments WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, paymentId) as Record<string, unknown> | undefined;
    return row ? mapSqlitePaymentRow(row) : null;
  }

  listPayments(
    tenantId: string,
    filters: { externalReference?: string; status?: string; limit?: number } = {}
  ): SyncedPayment[] {
    const clauses = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.externalReference) {
      clauses.push("external_reference = ?");
      params.push(filters.externalReference.trim());
    }
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status.trim());
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM sync_payments
        WHERE ${clauses.join(" AND ")}
        ORDER BY synced_at DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map(mapSqlitePaymentRow);
  }

  getPaymentReconciliation(
    tenantId: string,
    filters: { status?: string; limit?: number } = {}
  ): Array<Record<string, unknown>> {
    const clauses = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];
    if (filters.status) {
      clauses.push("reconciliation_status = ?");
      params.push(filters.status.trim().toUpperCase());
    }
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    return this.db
      .prepare(`
        SELECT * FROM vw_payment_reconciliation
        WHERE ${clauses.join(" AND ")}
        ORDER BY data_pedido DESC, order_id DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;
  }

  // --- Mercado Livre Mirror (Listings, Questions & ERP Stock Drift) ---

  upsertMlItem(item: SyncedMlItem): void {
    this.db
      .prepare(`
        INSERT INTO sync_ml_items (
          tenant_id, id, sku, title, price, available_quantity, status, permalink, raw_json, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id) DO UPDATE SET
          sku = excluded.sku,
          title = excluded.title,
          price = excluded.price,
          available_quantity = excluded.available_quantity,
          status = excluded.status,
          permalink = excluded.permalink,
          raw_json = excluded.raw_json,
          synced_at = excluded.synced_at
      `)
      .run(
        item.tenantId,
        item.id,
        item.sku,
        item.title,
        item.price,
        item.availableQuantity,
        item.status,
        item.permalink,
        item.rawJson,
        item.syncedAt
      );
  }

  listMlItems(tenantId: string, limit = 100): SyncedMlItem[] {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const rows = this.db
      .prepare(`SELECT * FROM sync_ml_items WHERE tenant_id = ? ORDER BY synced_at DESC LIMIT ?`)
      .all(tenantId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      tenantId: String(r.tenant_id),
      id: String(r.id),
      sku: String(r.sku),
      title: String(r.title),
      price: Number(r.price),
      availableQuantity: Number(r.available_quantity),
      status: String(r.status),
      permalink: String(r.permalink),
      rawJson: String(r.raw_json),
      syncedAt: Number(r.synced_at),
    }));
  }

  getMlStockDrift(
    tenantId: string,
    filters: { status?: string; limit?: number } = {}
  ): Array<Record<string, unknown>> {
    const clauses = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];
    if (filters.status) {
      clauses.push("drift_status = ?");
      params.push(filters.status.trim().toUpperCase());
    }
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    return this.db
      .prepare(`
        SELECT * FROM vw_ml_stock_drift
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
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;
  }

  upsertMlQuestion(q: SyncedMlQuestion): void {
    this.db
      .prepare(`
        INSERT INTO sync_ml_questions (
          tenant_id, id, item_id, status, text, answer_text, buyer_id, date_created, raw_json, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id) DO UPDATE SET
          item_id = excluded.item_id,
          status = excluded.status,
          text = excluded.text,
          answer_text = excluded.answer_text,
          buyer_id = excluded.buyer_id,
          date_created = excluded.date_created,
          raw_json = excluded.raw_json,
          synced_at = excluded.synced_at
      `)
      .run(
        q.tenantId,
        q.id,
        q.itemId,
        q.status,
        q.text,
        q.answerText,
        q.buyerId,
        q.dateCreated,
        q.rawJson,
        q.syncedAt
      );
  }

  listMlQuestions(
    tenantId: string,
    filters: { status?: string; limit?: number } = {}
  ): SyncedMlQuestion[] {
    const clauses = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status.trim().toUpperCase());
    }
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM sync_ml_questions
        WHERE ${clauses.join(" AND ")}
        ORDER BY date_created DESC, id DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      tenantId: String(r.tenant_id),
      id: String(r.id),
      itemId: String(r.item_id),
      status: String(r.status),
      text: String(r.text),
      answerText: String(r.answer_text),
      buyerId: String(r.buyer_id),
      dateCreated: String(r.date_created),
      rawJson: String(r.raw_json),
      syncedAt: Number(r.synced_at),
    }));
  }

  // --- WhatsApp / Evolution API Message Log & Customer Phone Lookup ---

  findContactByIdOrDocument(
    tenantId: string,
    params: { contactId?: number | null; documento?: string }
  ): SyncedContact | null {
    let row: Record<string, unknown> | undefined;
    if (params.contactId != null) {
      row = this.db
        .prepare(`SELECT * FROM sync_contacts WHERE tenant_id = ? AND id = ? LIMIT 1`)
        .get(tenantId, params.contactId) as Record<string, unknown> | undefined;
    }
    if (!row && params.documento) {
      const cleanDoc = params.documento.replace(/\D/g, "");
      if (cleanDoc) {
        row = this.db
          .prepare(
            `SELECT * FROM sync_contacts WHERE tenant_id = ? AND REPLACE(REPLACE(REPLACE(numero_documento, '.', ''), '-', ''), '/', '') = ? LIMIT 1`
          )
          .get(tenantId, cleanDoc) as Record<string, unknown> | undefined;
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
      rawJson: String(row.raw_json),
      syncedAt: Number(row.synced_at),
    };
  }

  insertWhatsAppMessage(msg: WhatsAppMessageRecord): void {
    this.db
      .prepare(`
        INSERT INTO whatsapp_messages (
          tenant_id, id, instance_name, direction, remote_jid, phone,
          event_type, order_number, message_text, status, raw_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id) DO UPDATE SET
          status = excluded.status,
          raw_json = excluded.raw_json
      `)
      .run(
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
        msg.createdAt
      );
  }

  listWhatsAppMessages(
    tenantId: string,
    filters: {
      phone?: string;
      orderNumber?: string;
      direction?: "inbound" | "outbound";
      limit?: number;
    } = {}
  ): WhatsAppMessageRecord[] {
    const clauses = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.phone) {
      clauses.push("phone LIKE ?");
      params.push(`%${filters.phone.replace(/\D/g, "")}%`);
    }
    if (filters.orderNumber) {
      clauses.push("order_number = ?");
      params.push(filters.orderNumber.trim());
    }
    if (filters.direction) {
      clauses.push("direction = ?");
      params.push(filters.direction);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM whatsapp_messages
        WHERE ${clauses.join(" AND ")}
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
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
      rawJson: String(r.raw_json),
      createdAt: Number(r.created_at),
    }));
  }

  hasSentOrderNotification(
    tenantId: string,
    orderNumber: string,
    eventType: string
  ): boolean {
    const row = this.db
      .prepare(`
        SELECT 1 AS found FROM whatsapp_messages
        WHERE tenant_id = ? AND direction = 'outbound'
          AND order_number = ? AND event_type = ? AND status = 'sent'
        LIMIT 1
      `)
      .get(tenantId, orderNumber.trim(), eventType.trim()) as Record<string, unknown> | undefined;
    return Boolean(row);
  }

  // --- OpenBot Webhook Deliveries ---

  upsertOpenBotDelivery(record: OpenBotDeliveryRecord): void {
    this.db
      .prepare(`
        INSERT INTO openbot_deliveries (
          tenant_id, delivery_id, event_type, mode, auth_mode, target_origin,
          http_status, status, attempts, payload_json, response_snippet,
          last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, delivery_id) DO UPDATE SET
          event_type = excluded.event_type,
          mode = excluded.mode,
          auth_mode = excluded.auth_mode,
          target_origin = excluded.target_origin,
          http_status = excluded.http_status,
          status = excluded.status,
          attempts = excluded.attempts,
          payload_json = excluded.payload_json,
          response_snippet = excluded.response_snippet,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at
      `)
      .run(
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
        record.createdAt,
        record.updatedAt
      );
  }

  getOpenBotDelivery(tenantId: string, deliveryId: string): OpenBotDeliveryRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM openbot_deliveries WHERE tenant_id = ? AND delivery_id = ?`
      )
      .get(tenantId, deliveryId) as Record<string, unknown> | undefined;
    return row ? mapSqliteOpenBotDelivery(row) : null;
  }

  listOpenBotDeliveries(
    tenantId: string,
    filters: {
      eventType?: string;
      status?: "accepted" | "duplicate" | "simulated" | "failed";
      limit?: number;
    } = {}
  ): OpenBotDeliveryRecord[] {
    const clauses: string[] = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.eventType) {
      clauses.push("event_type = ?");
      params.push(filters.eventType.trim());
    }
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM openbot_deliveries
        WHERE ${clauses.join(" AND ")}
        ORDER BY updated_at DESC, delivery_id DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map(mapSqliteOpenBotDelivery);
  }

  // --- agentes.chat Routine Hook Deliveries (ADR 0106) ---

  upsertAgentesChatDelivery(record: AgentesChatDeliveryRecord): void {
    this.db
      .prepare(`
        INSERT INTO agentes_chat_deliveries (
          tenant_id, idempotency_key, event_type, group_key, mode, signed, target_origin,
          http_status, status, run_id, attempts, payload_json, response_snippet,
          last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, idempotency_key) DO UPDATE SET
          event_type = excluded.event_type,
          group_key = excluded.group_key,
          mode = excluded.mode,
          signed = excluded.signed,
          target_origin = excluded.target_origin,
          http_status = excluded.http_status,
          status = excluded.status,
          run_id = CASE WHEN excluded.run_id != '' THEN excluded.run_id ELSE agentes_chat_deliveries.run_id END,
          attempts = excluded.attempts,
          payload_json = excluded.payload_json,
          response_snippet = excluded.response_snippet,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at
      `)
      .run(
        record.tenantId,
        record.idempotencyKey,
        record.eventType,
        record.groupKey,
        record.mode,
        record.signed ? 1 : 0,
        record.targetOrigin,
        record.httpStatus,
        record.status,
        record.runId,
        record.attempts,
        record.payloadJson,
        record.responseSnippet,
        record.lastError,
        record.createdAt,
        record.updatedAt
      );
  }

  getAgentesChatDelivery(
    tenantId: string,
    idempotencyKey: string
  ): AgentesChatDeliveryRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM agentes_chat_deliveries WHERE tenant_id = ? AND idempotency_key = ?`
      )
      .get(tenantId, idempotencyKey) as Record<string, unknown> | undefined;
    return row ? mapSqliteAgentesChatDelivery(row) : null;
  }

  listAgentesChatDeliveries(
    tenantId: string,
    filters: {
      eventType?: string;
      groupKey?: string;
      status?: "accepted" | "duplicate" | "simulated" | "failed";
      limit?: number;
    } = {}
  ): AgentesChatDeliveryRecord[] {
    const clauses: string[] = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.eventType) {
      clauses.push("event_type = ?");
      params.push(filters.eventType.trim());
    }
    if (filters.groupKey) {
      clauses.push("group_key = ?");
      params.push(filters.groupKey.trim());
    }
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM agentes_chat_deliveries
        WHERE ${clauses.join(" AND ")}
        ORDER BY updated_at DESC, idempotency_key DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map(mapSqliteAgentesChatDelivery);
  }

  // --- Bacen Pix API v2.11.0 Charges ---

  upsertPixCharge(record: PixChargeRecord): void {
    this.db
      .prepare(`
        INSERT INTO pix_charges (
          tenant_id, txid, kind, psp, status, order_number, pix_key,
          amount, cbs_amount, ibs_amount, estimated_net_amount, fiscal_access_key,
          due_date, expiration_seconds, debtor_document, debtor_name,
          location_url, pix_copia_e_cola, end_to_end_id, raw_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, txid) DO UPDATE SET
          kind = excluded.kind,
          psp = excluded.psp,
          status = excluded.status,
          order_number = CASE WHEN excluded.order_number != '' THEN excluded.order_number ELSE pix_charges.order_number END,
          pix_key = excluded.pix_key,
          amount = excluded.amount,
          cbs_amount = excluded.cbs_amount,
          ibs_amount = excluded.ibs_amount,
          estimated_net_amount = excluded.estimated_net_amount,
          fiscal_access_key = excluded.fiscal_access_key,
          due_date = excluded.due_date,
          expiration_seconds = excluded.expiration_seconds,
          debtor_document = excluded.debtor_document,
          debtor_name = excluded.debtor_name,
          location_url = excluded.location_url,
          pix_copia_e_cola = excluded.pix_copia_e_cola,
          end_to_end_id = CASE WHEN excluded.end_to_end_id != '' THEN excluded.end_to_end_id ELSE pix_charges.end_to_end_id END,
          raw_json = excluded.raw_json,
          updated_at = excluded.updated_at
      `)
      .run(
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
        record.createdAt,
        record.updatedAt
      );
  }

  getPixCharge(tenantId: string, txid: string): PixChargeRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM pix_charges WHERE tenant_id = ? AND txid = ?`)
      .get(tenantId, txid.trim()) as Record<string, unknown> | undefined;
    return row ? mapSqlitePixCharge(row) : null;
  }

  listPixCharges(
    tenantId: string,
    filters: {
      kind?: "cob" | "cobv";
      status?: string;
      orderNumber?: string;
      limit?: number;
    } = {}
  ): PixChargeRecord[] {
    const clauses: string[] = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.kind) {
      clauses.push("kind = ?");
      params.push(filters.kind);
    }
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status.trim().toUpperCase());
    }
    if (filters.orderNumber) {
      clauses.push("order_number = ?");
      params.push(filters.orderNumber.trim());
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM pix_charges
        WHERE ${clauses.join(" AND ")}
        ORDER BY updated_at DESC, txid DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map(mapSqlitePixCharge);
  }

  // --- Bacen Pix API v2.11.0 Phase 2 (Pix Automático & Batch /lotecobv) ---

  upsertPixRecurrence(record: PixRecurrenceRecord): void {
    this.db
      .prepare(`
        INSERT INTO pix_recurrences (
          tenant_id, id_rec, psp, status, contract_id, contract_object, convenio,
          periodicidade, start_date, end_date, fixed_amount, min_amount, retry_policy,
          debtor_document, debtor_name, payer_ispb, loc_id, location_url,
          solic_rec_id, solic_rec_status, rejection_code, rejection_reason,
          raw_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, id_rec) DO UPDATE SET
          psp = excluded.psp,
          status = excluded.status,
          contract_id = CASE WHEN excluded.contract_id != '' THEN excluded.contract_id ELSE pix_recurrences.contract_id END,
          contract_object = CASE WHEN excluded.contract_object != '' THEN excluded.contract_object ELSE pix_recurrences.contract_object END,
          convenio = CASE WHEN excluded.convenio != '' THEN excluded.convenio ELSE pix_recurrences.convenio END,
          periodicidade = CASE WHEN excluded.periodicidade != '' THEN excluded.periodicidade ELSE pix_recurrences.periodicidade END,
          start_date = CASE WHEN excluded.start_date != '' THEN excluded.start_date ELSE pix_recurrences.start_date END,
          end_date = CASE WHEN excluded.end_date != '' THEN excluded.end_date ELSE pix_recurrences.end_date END,
          fixed_amount = COALESCE(excluded.fixed_amount, pix_recurrences.fixed_amount),
          min_amount = COALESCE(excluded.min_amount, pix_recurrences.min_amount),
          retry_policy = CASE WHEN excluded.retry_policy != '' THEN excluded.retry_policy ELSE pix_recurrences.retry_policy END,
          debtor_document = CASE WHEN excluded.debtor_document != '' THEN excluded.debtor_document ELSE pix_recurrences.debtor_document END,
          debtor_name = CASE WHEN excluded.debtor_name != '' THEN excluded.debtor_name ELSE pix_recurrences.debtor_name END,
          payer_ispb = CASE WHEN excluded.payer_ispb != '' THEN excluded.payer_ispb ELSE pix_recurrences.payer_ispb END,
          loc_id = COALESCE(excluded.loc_id, pix_recurrences.loc_id),
          location_url = CASE WHEN excluded.location_url != '' THEN excluded.location_url ELSE pix_recurrences.location_url END,
          solic_rec_id = CASE WHEN excluded.solic_rec_id != '' THEN excluded.solic_rec_id ELSE pix_recurrences.solic_rec_id END,
          solic_rec_status = CASE WHEN excluded.solic_rec_status != '' THEN excluded.solic_rec_status ELSE pix_recurrences.solic_rec_status END,
          rejection_code = CASE WHEN excluded.rejection_code != '' THEN excluded.rejection_code ELSE pix_recurrences.rejection_code END,
          rejection_reason = CASE WHEN excluded.rejection_reason != '' THEN excluded.rejection_reason ELSE pix_recurrences.rejection_reason END,
          raw_json = excluded.raw_json,
          updated_at = excluded.updated_at
      `)
      .run(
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
        record.createdAt,
        record.updatedAt
      );
  }

  getPixRecurrence(tenantId: string, idRec: string): PixRecurrenceRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM pix_recurrences WHERE tenant_id = ? AND id_rec = ?`)
      .get(tenantId, idRec.trim()) as Record<string, unknown> | undefined;
    return row ? mapSqlitePixRecurrence(row) : null;
  }

  getPixRecurrenceBySolicRecId(
    tenantId: string,
    solicRecId: string
  ): PixRecurrenceRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM pix_recurrences WHERE tenant_id = ? AND solic_rec_id = ? LIMIT 1`)
      .get(tenantId, solicRecId.trim()) as Record<string, unknown> | undefined;
    return row ? mapSqlitePixRecurrence(row) : null;
  }

  listPixRecurrences(
    tenantId: string,
    filters: {
      status?: string;
      contractId?: string;
      convenio?: string;
      limit?: number;
    } = {}
  ): PixRecurrenceRecord[] {
    const clauses: string[] = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status.trim().toUpperCase());
    }
    if (filters.contractId) {
      clauses.push("contract_id = ?");
      params.push(filters.contractId.trim());
    }
    if (filters.convenio) {
      clauses.push("convenio = ?");
      params.push(filters.convenio.trim());
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM pix_recurrences
        WHERE ${clauses.join(" AND ")}
        ORDER BY updated_at DESC, id_rec DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map(mapSqlitePixRecurrence);
  }

  upsertPixRecurringCharge(record: PixRecurringChargeRecord): void {
    this.db
      .prepare(`
        INSERT INTO pix_recurring_charges (
          tenant_id, txid, id_rec, psp, status, order_number, due_date,
          adjust_business_day, amount, cbs_amount, ibs_amount, estimated_net_amount,
          fiscal_access_key, attempts_count, last_attempt_status, last_rejection_code,
          last_rejection_desc, last_settlement_date, end_to_end_id, raw_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, txid) DO UPDATE SET
          id_rec = CASE WHEN excluded.id_rec != '' THEN excluded.id_rec ELSE pix_recurring_charges.id_rec END,
          psp = excluded.psp,
          status = excluded.status,
          order_number = CASE WHEN excluded.order_number != '' THEN excluded.order_number ELSE pix_recurring_charges.order_number END,
          due_date = CASE WHEN excluded.due_date != '' THEN excluded.due_date ELSE pix_recurring_charges.due_date END,
          adjust_business_day = excluded.adjust_business_day,
          amount = CASE WHEN excluded.amount > 0 THEN excluded.amount ELSE pix_recurring_charges.amount END,
          cbs_amount = excluded.cbs_amount,
          ibs_amount = excluded.ibs_amount,
          estimated_net_amount = excluded.estimated_net_amount,
          fiscal_access_key = CASE WHEN excluded.fiscal_access_key != '' THEN excluded.fiscal_access_key ELSE pix_recurring_charges.fiscal_access_key END,
          attempts_count = excluded.attempts_count,
          last_attempt_status = excluded.last_attempt_status,
          last_rejection_code = excluded.last_rejection_code,
          last_rejection_desc = excluded.last_rejection_desc,
          last_settlement_date = excluded.last_settlement_date,
          end_to_end_id = CASE WHEN excluded.end_to_end_id != '' THEN excluded.end_to_end_id ELSE pix_recurring_charges.end_to_end_id END,
          raw_json = excluded.raw_json,
          updated_at = excluded.updated_at
      `)
      .run(
        record.tenantId,
        record.txid,
        record.idRec,
        record.psp,
        record.status,
        record.orderNumber,
        record.dueDate,
        record.adjustBusinessDay ? 1 : 0,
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
        record.createdAt,
        record.updatedAt
      );
  }

  getPixRecurringCharge(tenantId: string, txid: string): PixRecurringChargeRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM pix_recurring_charges WHERE tenant_id = ? AND txid = ?`)
      .get(tenantId, txid.trim()) as Record<string, unknown> | undefined;
    return row ? mapSqlitePixRecurringCharge(row) : null;
  }

  listPixRecurringCharges(
    tenantId: string,
    filters: {
      idRec?: string;
      status?: string;
      limit?: number;
    } = {}
  ): PixRecurringChargeRecord[] {
    const clauses: string[] = ["tenant_id = ?"];
    const params: Array<string | number> = [tenantId];

    if (filters.idRec) {
      clauses.push("id_rec = ?");
      params.push(filters.idRec.trim());
    }
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status.trim().toUpperCase());
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM pix_recurring_charges
        WHERE ${clauses.join(" AND ")}
        ORDER BY updated_at DESC, txid DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map(mapSqlitePixRecurringCharge);
  }

  upsertPixCobVBatch(record: PixCobVBatchRecord): void {
    this.db
      .prepare(`
        INSERT INTO pix_cobv_batches (
          tenant_id, batch_id, psp, description, total_items,
          created_items, processing_items, denied_items, raw_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, batch_id) DO UPDATE SET
          psp = excluded.psp,
          description = CASE WHEN excluded.description != '' THEN excluded.description ELSE pix_cobv_batches.description END,
          total_items = excluded.total_items,
          created_items = excluded.created_items,
          processing_items = excluded.processing_items,
          denied_items = excluded.denied_items,
          raw_json = excluded.raw_json,
          updated_at = excluded.updated_at
      `)
      .run(
        record.tenantId,
        record.batchId,
        record.psp,
        record.description,
        record.totalItems,
        record.createdItems,
        record.processingItems,
        record.deniedItems,
        record.rawJson,
        record.createdAt,
        record.updatedAt
      );
  }

  getPixCobVBatch(tenantId: string, batchId: string): PixCobVBatchRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM pix_cobv_batches WHERE tenant_id = ? AND batch_id = ?`)
      .get(tenantId, batchId.trim()) as Record<string, unknown> | undefined;
    return row ? mapSqlitePixCobVBatch(row) : null;
  }

  listPixCobVBatches(tenantId: string, limit = 50): PixCobVBatchRecord[] {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const rows = this.db
      .prepare(`
        SELECT * FROM pix_cobv_batches
        WHERE tenant_id = ?
        ORDER BY updated_at DESC, batch_id DESC
        LIMIT ?
      `)
      .all(tenantId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map(mapSqlitePixCobVBatch);
  }

  // --- MCP Human-in-the-Loop Write Approval Gate & Audit Log ---

  insertMcpApproval(record: McpPendingApprovalRecord): void {
    this.db
      .prepare(`
        INSERT INTO mcp_pending_approvals (
          id, tenant_id, tool_name, args_digest, args_json, args_preview_json,
          caller_identity, amount_brl, status, decision_by, decision_note,
          execution_result_json, expires_at, created_at, decided_at, executed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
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
        record.expiresAt,
        record.createdAt,
        record.decidedAt,
        record.executedAt
      );
  }

  getMcpApproval(id: string): McpPendingApprovalRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM mcp_pending_approvals WHERE id = ?`)
      .get(id.trim()) as Record<string, unknown> | undefined;
    return row ? mapSqliteMcpApproval(row) : null;
  }

  listMcpApprovals(
    filters: {
      tenantId?: string;
      status?: McpApprovalStatus;
      limit?: number;
    } = {}
  ): McpPendingApprovalRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters.tenantId) {
      clauses.push("tenant_id = ?");
      params.push(filters.tenantId.trim());
    }
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM mcp_pending_approvals
        ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map(mapSqliteMcpApproval);
  }

  transitionMcpApproval(params: {
    id: string;
    fromStatuses: McpApprovalStatus[];
    toStatus: McpApprovalStatus;
    decisionBy?: string;
    decisionNote?: string;
    executionResultJson?: string;
    decidedAt?: number;
    executedAt?: number;
  }): boolean {
    if (params.fromStatuses.length === 0) return false;
    const setClauses: string[] = ["status = ?"];
    const values: Array<string | number | null> = [params.toStatus];

    if (params.decisionBy !== undefined) {
      setClauses.push("decision_by = ?");
      values.push(params.decisionBy);
    }
    if (params.decisionNote !== undefined) {
      setClauses.push("decision_note = ?");
      values.push(params.decisionNote);
    }
    if (params.executionResultJson !== undefined) {
      setClauses.push("execution_result_json = ?");
      values.push(params.executionResultJson);
    }
    if (params.decidedAt !== undefined) {
      setClauses.push("decided_at = ?");
      values.push(params.decidedAt);
    }
    if (params.executedAt !== undefined) {
      setClauses.push("executed_at = ?");
      values.push(params.executedAt);
    }

    const placeholders = params.fromStatuses.map(() => "?").join(", ");
    values.push(params.id.trim(), ...params.fromStatuses);

    const res = this.db
      .prepare(`
        UPDATE mcp_pending_approvals
        SET ${setClauses.join(", ")}
        WHERE id = ? AND status IN (${placeholders})
      `)
      .run(...values);

    return Number(res.changes) > 0;
  }

  updateMcpApprovalResult(id: string, executionResultJson: string): void {
    this.db
      .prepare(`UPDATE mcp_pending_approvals SET execution_result_json = ? WHERE id = ?`)
      .run(executionResultJson, id.trim());
  }

  insertMcpApprovalAudit(record: Omit<McpApprovalAuditRecord, "id">): void {
    this.db
      .prepare(`
        INSERT INTO mcp_approval_audit_log (
          approval_id, tenant_id, tool_name, caller_identity,
          args_digest, event, actor, outcome, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.approvalId,
        record.tenantId,
        record.toolName,
        record.callerIdentity,
        record.argsDigest,
        record.event,
        record.actor,
        record.outcome,
        record.createdAt
      );
  }

  listMcpApprovalAudit(
    filters: {
      tenantId?: string;
      approvalId?: string;
      toolName?: string;
      limit?: number;
    } = {}
  ): McpApprovalAuditRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters.tenantId) {
      clauses.push("tenant_id = ?");
      params.push(filters.tenantId.trim());
    }
    if (filters.approvalId) {
      clauses.push("approval_id = ?");
      params.push(filters.approvalId.trim());
    }
    if (filters.toolName) {
      clauses.push("tool_name = ?");
      params.push(filters.toolName.trim());
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM mcp_approval_audit_log
        ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map(mapSqliteMcpApprovalAudit);
  }

  anonymizeCustomerPii(input: LgpdAnonymizeInput): LgpdAnonymizeResult {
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

    const counts: LgpdAnonymizeCounts = {
      syncContacts: 0,
      syncOrders: 0,
      syncPayments: 0,
      pixCharges: 0,
      whatsappMessages: 0,
      accountsPayable: 0,
      accountsReceivable: 0,
    };

    this.db.exec("BEGIN IMMEDIATE");
    try {
      // 1. sync_contacts
      const contacts = this.db
        .prepare(
          `SELECT id, nome, numero_documento, email, telefone, raw_json
           FROM sync_contacts WHERE tenant_id = ?`
        )
        .all(tenantId) as Array<Record<string, unknown>>;

      const matchedContacts: Array<Record<string, unknown>> = [];
      for (const row of contacts) {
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

      const updateContactStmt = this.db.prepare(
        `UPDATE sync_contacts
         SET nome = ?, numero_documento = '', email = '', telefone = '', raw_json = ?
         WHERE tenant_id = ? AND id = ?`
      );
      for (const row of matchedContacts) {
        const scrubbed = scrubRawJsonForLgpd(
          String(row.raw_json ?? "{}"),
          expandedTarget,
          namesArray()
        );
        updateContactStmt.run(target.anonymizedLabel, scrubbed, tenantId, Number(row.id));
        counts.syncContacts++;
      }

      // 2. sync_orders (preserves total, data_pedido, situacao_valor, numero for BI views)
      const orders = this.db
        .prepare(
          `SELECT id, numero, contato_id, contato_nome, contato_documento, raw_json
           FROM sync_orders WHERE tenant_id = ?`
        )
        .all(tenantId) as Array<Record<string, unknown>>;

      const updateOrderStmt = this.db.prepare(
        `UPDATE sync_orders
         SET contato_nome = ?, contato_documento = '', raw_json = ?
         WHERE tenant_id = ? AND id = ?`
      );
      for (const row of orders) {
        const cId = row.contato_id === null || row.contato_id === undefined ? null : Number(row.contato_id);
        const rowDoc = normalizeDocumentDigits(String(row.contato_documento ?? ""));
        const rawText = String(row.raw_json ?? "{}");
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
          updateOrderStmt.run(target.anonymizedLabel, scrubbed, tenantId, Number(row.id));
          counts.syncOrders++;
        }
      }

      // 3. sync_payments (preserves transaction_amount, net_received_amount, fee_amount, status, external_reference)
      const payments = this.db
        .prepare(
          `SELECT id, external_reference, payer_email, payer_document, raw_json
           FROM sync_payments WHERE tenant_id = ?`
        )
        .all(tenantId) as Array<Record<string, unknown>>;

      const updatePaymentStmt = this.db.prepare(
        `UPDATE sync_payments
         SET payer_email = '', payer_document = '', raw_json = ?
         WHERE tenant_id = ? AND id = ?`
      );
      for (const row of payments) {
        const rowDoc = normalizeDocumentDigits(String(row.payer_document ?? ""));
        const rowEmail = normalizeEmail(String(row.payer_email ?? ""));
        const extRef = String(row.external_reference ?? "").trim();
        const matched =
          (rowDoc !== "" && docDigitsSet.has(rowDoc)) ||
          (rowEmail !== "" && emailSet.has(rowEmail)) ||
          (extRef !== "" && matchedOrderNumbers.has(extRef));
        if (matched) {
          const scrubbed = scrubRawJsonForLgpd(
            String(row.raw_json ?? "{}"),
            expandedTarget,
            namesArray()
          );
          updatePaymentStmt.run(scrubbed, tenantId, String(row.id));
          counts.syncPayments++;
        }
      }

      // 4. pix_charges (preserves amount, cbs_amount, ibs_amount, estimated_net_amount, status, order_number)
      const pixRows = this.db
        .prepare(
          `SELECT txid, order_number, debtor_document, debtor_name, raw_json
           FROM pix_charges WHERE tenant_id = ?`
        )
        .all(tenantId) as Array<Record<string, unknown>>;

      const updatePixStmt = this.db.prepare(
        `UPDATE pix_charges
         SET debtor_document = '', debtor_name = ?, raw_json = ?
         WHERE tenant_id = ? AND txid = ?`
      );
      for (const row of pixRows) {
        const rowDoc = normalizeDocumentDigits(String(row.debtor_document ?? ""));
        const orderNum = String(row.order_number ?? "").trim();
        const matched =
          (rowDoc !== "" && docDigitsSet.has(rowDoc)) ||
          (orderNum !== "" && matchedOrderNumbers.has(orderNum));
        if (matched) {
          const debtorName = String(row.debtor_name ?? "").trim();
          if (debtorName) matchedNames.add(debtorName);
          const scrubbed = scrubRawJsonForLgpd(
            String(row.raw_json ?? "{}"),
            expandedTarget,
            namesArray()
          );
          updatePixStmt.run(target.anonymizedLabel, scrubbed, tenantId, String(row.txid));
          counts.pixCharges++;
        }
      }

      // 4b. pix_recurrences (preserves fixed_amount, status, contract_id while scrubbing debtor PII)
      const pixRecRows = this.db
        .prepare(
          `SELECT id_rec, debtor_document, debtor_name, raw_json
           FROM pix_recurrences WHERE tenant_id = ?`
        )
        .all(tenantId) as Array<Record<string, unknown>>;

      const updatePixRecStmt = this.db.prepare(
        `UPDATE pix_recurrences
         SET debtor_document = '', debtor_name = ?, raw_json = ?
         WHERE tenant_id = ? AND id_rec = ?`
      );
      for (const row of pixRecRows) {
        const rowDoc = normalizeDocumentDigits(String(row.debtor_document ?? ""));
        if (rowDoc !== "" && docDigitsSet.has(rowDoc)) {
          const debtorName = String(row.debtor_name ?? "").trim();
          if (debtorName) matchedNames.add(debtorName);
          const scrubbed = scrubRawJsonForLgpd(
            String(row.raw_json ?? "{}"),
            expandedTarget,
            namesArray()
          );
          updatePixRecStmt.run(target.anonymizedLabel, scrubbed, tenantId, String(row.id_rec));
          counts.pixCharges++;
        }
      }

      // 5. whatsapp_messages
      const waRows = this.db
        .prepare(
          `SELECT id, remote_jid, phone, order_number, raw_json
           FROM whatsapp_messages WHERE tenant_id = ?`
        )
        .all(tenantId) as Array<Record<string, unknown>>;

      const updateWaStmt = this.db.prepare(
        `UPDATE whatsapp_messages
         SET remote_jid = '', phone = '', message_text = ?, raw_json = ?
         WHERE tenant_id = ? AND id = ?`
      );
      for (const row of waRows) {
        const orderNum = String(row.order_number ?? "").trim();
        const matched =
          matchesPhone(String(row.phone ?? "")) ||
          matchesPhone(String(row.remote_jid ?? "")) ||
          (orderNum !== "" && matchedOrderNumbers.has(orderNum));
        if (matched) {
          const scrubbed = scrubRawJsonForLgpd(
            String(row.raw_json ?? "{}"),
            expandedTarget,
            namesArray()
          );
          updateWaStmt.run(LGPD_REDACTED_MARKER, scrubbed, tenantId, String(row.id));
          counts.whatsappMessages++;
        }
      }

      // 6. sync_accounts_payable & sync_accounts_receivable (preserves valor, saldo, vencimento for vw_cashflow_daily)
      const scrubFinancialTable = (table: "sync_accounts_payable" | "sync_accounts_receivable"): number => {
        const rows = this.db
          .prepare(
            `SELECT id, contato_id, contato_nome, raw_json FROM ${table} WHERE tenant_id = ?`
          )
          .all(tenantId) as Array<Record<string, unknown>>;
        const stmt = this.db.prepare(
          `UPDATE ${table} SET contato_nome = ?, raw_json = ? WHERE tenant_id = ? AND id = ?`
        );
        let updated = 0;
        for (const row of rows) {
          const cId =
            row.contato_id === null || row.contato_id === undefined ? null : Number(row.contato_id);
          const cName = String(row.contato_nome ?? "").trim();
          const matched =
            (cId !== null && matchedContactIds.has(cId)) ||
            (cName !== "" && matchedNames.has(cName));
          if (matched) {
            const scrubbed = scrubRawJsonForLgpd(
              String(row.raw_json ?? "{}"),
              expandedTarget,
              namesArray()
            );
            stmt.run(target.anonymizedLabel, scrubbed, tenantId, Number(row.id));
            updated++;
          }
        }
        return updated;
      };

      counts.accountsPayable = scrubFinancialTable("sync_accounts_payable");
      counts.accountsReceivable = scrubFinancialTable("sync_accounts_receivable");

      const totalAffected =
        counts.syncContacts +
        counts.syncOrders +
        counts.syncPayments +
        counts.pixCharges +
        counts.whatsappMessages +
        counts.accountsPayable +
        counts.accountsReceivable;

      // Immutable LGPD audit entry — stores ONLY SHA-256 subject digest & counts, NEVER erased PII
      this.db
        .prepare(
          `INSERT INTO privacy_audit_log (
             tenant_id, action, actor, subject_digest, summary_json, created_at
           ) VALUES (?, 'anonymize', ?, ?, ?, ?)`
        )
        .run(
          tenantId,
          actor,
          target.subjectDigest,
          JSON.stringify({
            anonymizedLabel: target.anonymizedLabel,
            reason,
            counts,
            totalAffected,
          }),
          executedAt
        );

      this.db.exec("COMMIT");

      return {
        tenantId,
        subjectDigest: target.subjectDigest,
        anonymizedLabel: target.anonymizedLabel,
        actor,
        counts,
        totalAffected,
        executedAt,
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  pruneRetentionData(input: RetentionPruneInput): RetentionPruneResult {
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

    const countOrDelete = (table: string, tsCol: string, cutoffMs: number): number => {
      const where = tenantId ? `WHERE tenant_id = ? AND ${tsCol} < ?` : `WHERE ${tsCol} < ?`;
      const params = tenantId ? [tenantId, cutoffMs] : [cutoffMs];
      if (dryRun) {
        const row = this.db
          .prepare(`SELECT COUNT(*) AS cnt FROM ${table} ${where}`)
          .get(...params) as { cnt?: number } | undefined;
        return Number(row?.cnt ?? 0);
      }
      const res = this.db.prepare(`DELETE FROM ${table} ${where}`).run(...params);
      return Number(res.changes);
    };

    if (webhooksDays > 0) {
      const cutoff = nowMs - webhooksDays * DAY_MS;
      deleted.webhookEvents = countOrDelete("webhook_events", "received_at", cutoff);
      deleted.webhookDlq = countOrDelete("webhook_dlq", "updated_at", cutoff);
    }
    if (whatsappDays > 0) {
      const cutoff = nowMs - whatsappDays * DAY_MS;
      deleted.whatsappMessages = countOrDelete("whatsapp_messages", "created_at", cutoff);
    }
    if (openbotDays > 0) {
      const cutoff = nowMs - openbotDays * DAY_MS;
      deleted.openbotDeliveries = countOrDelete("openbot_deliveries", "created_at", cutoff);
      deleted.agentesChatDeliveries = countOrDelete("agentes_chat_deliveries", "created_at", cutoff);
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
      this.db
        .prepare(
          `INSERT INTO privacy_audit_log (
             tenant_id, action, actor, subject_digest, summary_json, created_at
           ) VALUES (?, 'retention_prune', ?, '', ?, ?)`
        )
        .run(
          tenantId ?? "*",
          actor,
          JSON.stringify({
            retentionDays: result.retentionDays,
            deleted,
            totalDeleted,
          }),
          nowMs
        );
    }

    return result;
  }

  listPrivacyAudit(
    filters: {
      tenantId?: string;
      action?: PrivacyAuditAction;
      limit?: number;
    } = {}
  ): PrivacyAuditRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters.tenantId) {
      clauses.push("tenant_id = ?");
      params.push(filters.tenantId.trim());
    }
    if (filters.action) {
      clauses.push("action = ?");
      params.push(filters.action);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(limit);

    const rows = this.db
      .prepare(`
        SELECT * FROM privacy_audit_log
        ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map(mapSqlitePrivacyAudit);
  }
}

function mapSqlitePrivacyAudit(r: Record<string, unknown>): PrivacyAuditRecord {
  const action: PrivacyAuditAction =
    String(r.action) === "retention_prune" ? "retention_prune" : "anonymize";
  return {
    id: Number(r.id),
    tenantId: String(r.tenant_id),
    action,
    actor: String(r.actor ?? "admin"),
    subjectDigest: String(r.subject_digest ?? ""),
    summaryJson: String(r.summary_json ?? "{}"),
    createdAt: Number(r.created_at),
  };
}

function mapSqliteMcpApproval(r: Record<string, unknown>): McpPendingApprovalRecord {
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
    argsJson: String(r.args_json),
    argsPreviewJson: String(r.args_preview_json ?? "{}"),
    callerIdentity: String(r.caller_identity ?? "unknown"),
    amountBrl: r.amount_brl === null || r.amount_brl === undefined ? null : Number(r.amount_brl),
    status,
    decisionBy: String(r.decision_by ?? ""),
    decisionNote: String(r.decision_note ?? ""),
    executionResultJson: String(r.execution_result_json ?? ""),
    expiresAt: Number(r.expires_at),
    createdAt: Number(r.created_at),
    decidedAt: r.decided_at === null || r.decided_at === undefined ? null : Number(r.decided_at),
    executedAt: r.executed_at === null || r.executed_at === undefined ? null : Number(r.executed_at),
  };
}

function mapSqliteMcpApprovalAudit(r: Record<string, unknown>): McpApprovalAuditRecord {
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
    createdAt: Number(r.created_at),
  };
}

function mapSqlitePixCharge(r: Record<string, unknown>): PixChargeRecord {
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
    rawJson: String(r.raw_json),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapSqlitePixRecurrence(r: Record<string, unknown>): PixRecurrenceRecord {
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
    rawJson: String(r.raw_json),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapSqlitePixRecurringCharge(r: Record<string, unknown>): PixRecurringChargeRecord {
  return {
    tenantId: String(r.tenant_id),
    txid: String(r.txid),
    idRec: String(r.id_rec),
    psp: String(r.psp),
    status: String(r.status),
    orderNumber: String(r.order_number),
    dueDate: String(r.due_date),
    adjustBusinessDay: Number(r.adjust_business_day) !== 0,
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
    rawJson: String(r.raw_json),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapSqlitePixCobVBatch(r: Record<string, unknown>): PixCobVBatchRecord {
  return {
    tenantId: String(r.tenant_id),
    batchId: String(r.batch_id),
    psp: String(r.psp),
    description: String(r.description),
    totalItems: Number(r.total_items),
    createdItems: Number(r.created_items),
    processingItems: Number(r.processing_items),
    deniedItems: Number(r.denied_items),
    rawJson: String(r.raw_json),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapSqliteOpenBotDelivery(r: Record<string, unknown>): OpenBotDeliveryRecord {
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
    payloadJson: String(r.payload_json),
    responseSnippet: String(r.response_snippet),
    lastError: String(r.last_error),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapSqliteAgentesChatDelivery(r: Record<string, unknown>): AgentesChatDeliveryRecord {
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
    signed: Boolean(Number(r.signed)),
    targetOrigin: String(r.target_origin),
    httpStatus: Number(r.http_status),
    status,
    runId: String(r.run_id),
    attempts: Number(r.attempts),
    payloadJson: String(r.payload_json),
    responseSnippet: String(r.response_snippet),
    lastError: String(r.last_error),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapSqlitePaymentRow(r: Record<string, unknown>): SyncedPayment {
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
    rawJson: String(r.raw_json),
    syncedAt: Number(r.synced_at),
  };
}

function mapDlqRow(row: Record<string, unknown>): WebhookDlqRecord {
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
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}
