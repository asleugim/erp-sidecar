-- =============================================================================
-- ERP Sidecar — Native PostgreSQL / Supabase Schema, Indexes, Views & RLS
-- =============================================================================
-- Unofficial open-source schema (MIT).
-- Bling (https://www.bling.com.br/): LWSA S/A (CNPJ 02.351.877/0011-24).
-- Olist ERP / Tiny (https://erp.olist.com/): Olist Servicos Digitais LTDA (CNPJ 18.552.346/0001-68).
-- Mercado Pago (https://www.mercadopago.com.br/): Mercado Pago Instituicao de Pagamento Ltda. (CNPJ 10.573.521/0001-91).
-- Mercado Livre (https://www.mercadolivre.com.br/): Ebazar.com.br Ltda. (CNPJ 03.007.331/0001-41).
-- Evolution API (https://docs.evolutionfoundation.com.br/): optional HTTP integration (Apache 2.0).
-- No affiliation or trademark ownership is claimed.
--
-- Note: PostgresStore runs this schema automatically on startup (`store.init()`).
-- Use this file if you prefer explicit migrations or Supabase RLS hardening.
-- =============================================================================

CREATE TABLE IF NOT EXISTS oauth_tokens (
  tenant_id TEXT PRIMARY KEY,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  token_type TEXT NOT NULL DEFAULT 'Bearer',
  scope TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  refresh_expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states (expires_at);

CREATE TABLE IF NOT EXISTS company_tenants (
  company_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS daily_quotas (
  tenant_id TEXT NOT NULL,
  date_key DATE NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, date_key)
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event TEXT NOT NULL,
  company_id TEXT NOT NULL DEFAULT '',
  payload_json JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_received ON webhook_events (received_at DESC);

CREATE TABLE IF NOT EXISTS webhook_dlq (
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
);

CREATE INDEX IF NOT EXISTS idx_webhook_dlq_failed
  ON webhook_dlq (created_at DESC)
  WHERE status = 'failed';

CREATE TABLE IF NOT EXISTS sync_products (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_sync_products_codigo ON sync_products (tenant_id, codigo);
CREATE INDEX IF NOT EXISTS idx_sync_products_low_stock
  ON sync_products (tenant_id, estoque_saldo ASC)
  WHERE situacao = 'A' AND estoque_saldo <= 10;

CREATE TABLE IF NOT EXISTS sync_contacts (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  id BIGINT NOT NULL,
  nome TEXT NOT NULL DEFAULT '',
  numero_documento TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  telefone TEXT NOT NULL DEFAULT '',
  situacao TEXT NOT NULL DEFAULT 'A',
  raw_json JSONB NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_sync_contacts_doc ON sync_contacts (tenant_id, numero_documento);

CREATE TABLE IF NOT EXISTS sync_orders (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_sync_orders_numero ON sync_orders (tenant_id, numero);
CREATE INDEX IF NOT EXISTS idx_sync_orders_date ON sync_orders (tenant_id, data_pedido DESC);
CREATE INDEX IF NOT EXISTS idx_sync_orders_doc_digits
  ON sync_orders (tenant_id, regexp_replace(contato_documento, '[^0-9]', '', 'g'));

CREATE TABLE IF NOT EXISTS sync_invoices (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_sync_invoices_pedido ON sync_invoices (tenant_id, pedido_id);

CREATE TABLE IF NOT EXISTS sync_accounts_payable (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_sync_accounts_payable_vencimento
  ON sync_accounts_payable (tenant_id, vencimento DESC);
CREATE INDEX IF NOT EXISTS idx_sync_accounts_payable_situacao
  ON sync_accounts_payable (tenant_id, situacao);

CREATE TABLE IF NOT EXISTS sync_accounts_receivable (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_sync_accounts_receivable_vencimento
  ON sync_accounts_receivable (tenant_id, vencimento DESC);
CREATE INDEX IF NOT EXISTS idx_sync_accounts_receivable_situacao
  ON sync_accounts_receivable (tenant_id, situacao);

CREATE TABLE IF NOT EXISTS sync_payments (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_sync_payments_extref ON sync_payments (tenant_id, external_reference);
CREATE INDEX IF NOT EXISTS idx_sync_payments_status ON sync_payments (tenant_id, status);

CREATE TABLE IF NOT EXISTS sync_ml_items (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_sync_ml_items_sku ON sync_ml_items (tenant_id, LOWER(sku));

CREATE TABLE IF NOT EXISTS sync_ml_questions (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_sync_ml_questions_unanswered
  ON sync_ml_questions (tenant_id, date_created DESC)
  WHERE status = 'UNANSWERED';

CREATE TABLE IF NOT EXISTS whatsapp_messages (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_created ON whatsapp_messages (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone ON whatsapp_messages (tenant_id, phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_order ON whatsapp_messages (tenant_id, order_number, event_type);

CREATE TABLE IF NOT EXISTS openbot_deliveries (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_openbot_deliveries_created ON openbot_deliveries (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_openbot_deliveries_event ON openbot_deliveries (tenant_id, event_type, updated_at DESC);

CREATE TABLE IF NOT EXISTS agentes_chat_deliveries (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_agentes_chat_deliveries_created ON agentes_chat_deliveries (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agentes_chat_deliveries_event ON agentes_chat_deliveries (tenant_id, event_type, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agentes_chat_deliveries_group ON agentes_chat_deliveries (tenant_id, group_key, updated_at DESC);

CREATE TABLE IF NOT EXISTS pix_charges (
  tenant_id TEXT NOT NULL DEFAULT 'default',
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
);

CREATE INDEX IF NOT EXISTS idx_pix_charges_order ON pix_charges (tenant_id, order_number);
CREATE INDEX IF NOT EXISTS idx_pix_charges_status ON pix_charges (tenant_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS pix_recurrences (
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
);

CREATE INDEX IF NOT EXISTS idx_pix_recurrences_status ON pix_recurrences (tenant_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pix_recurrences_contract ON pix_recurrences (tenant_id, contract_id);
CREATE INDEX IF NOT EXISTS idx_pix_recurrences_solic ON pix_recurrences (tenant_id, solic_rec_id);

CREATE TABLE IF NOT EXISTS pix_recurring_charges (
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
);

CREATE INDEX IF NOT EXISTS idx_pix_recurring_charges_rec ON pix_recurring_charges (tenant_id, id_rec, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pix_recurring_charges_status ON pix_recurring_charges (tenant_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS pix_cobv_batches (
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
);

CREATE INDEX IF NOT EXISTS idx_pix_cobv_batches_updated ON pix_cobv_batches (tenant_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS sync_runs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  status TEXT NOT NULL,
  items_synced INTEGER NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_tenant_started
  ON sync_runs (tenant_id, started_at DESC);

-- BI Views (ready for Power BI / Metabase / Looker / Supabase Studio)
CREATE OR REPLACE VIEW vw_sales_daily AS
SELECT
  tenant_id,
  LEFT(data_pedido, 10) AS day,
  COUNT(*)::INTEGER AS orders_count,
  ROUND(SUM(total), 2)::DOUBLE PRECISION AS gross_revenue,
  ROUND(AVG(total), 2)::DOUBLE PRECISION AS avg_ticket
FROM sync_orders
WHERE data_pedido <> ''
GROUP BY tenant_id, LEFT(data_pedido, 10)
ORDER BY day DESC;

CREATE OR REPLACE VIEW vw_low_stock_products AS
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
ORDER BY estoque_saldo ASC, nome ASC;

CREATE OR REPLACE VIEW vw_order_fulfillment AS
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
  ON i.tenant_id = o.tenant_id AND i.pedido_id = o.id;

CREATE OR REPLACE VIEW vw_payment_reconciliation AS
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
  ON p.tenant_id = o.tenant_id AND p.external_reference = o.numero;

CREATE OR REPLACE VIEW vw_ml_stock_drift AS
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
  ON p.tenant_id = m.tenant_id AND LOWER(p.codigo) = LOWER(m.sku) AND m.sku <> '';

CREATE OR REPLACE VIEW vw_cashflow_daily AS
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
ORDER BY day DESC;

-- MCP Human-in-the-Loop Write Approval Gate & Immutable Audit Log (Issue #38)
CREATE TABLE IF NOT EXISTS mcp_pending_approvals (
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
);

CREATE INDEX IF NOT EXISTS idx_mcp_approvals_status ON mcp_pending_approvals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_approvals_tenant ON mcp_pending_approvals (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mcp_approval_audit_log (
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
);

CREATE INDEX IF NOT EXISTS idx_mcp_audit_created ON mcp_approval_audit_log (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_audit_approval ON mcp_approval_audit_log (approval_id, created_at DESC);

-- Compliance / LGPD Immutable Privacy Audit Log (Issue #33)
CREATE TABLE IF NOT EXISTS privacy_audit_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'admin',
  subject_digest TEXT NOT NULL DEFAULT '',
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_privacy_audit_created ON privacy_audit_log (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_privacy_audit_tenant ON privacy_audit_log (tenant_id, created_at DESC);

-- Supabase RLS Hardening:
-- Enabling RLS without anon/authenticated policies blocks public PostgREST access
-- while allowing backend/postgres/service_role connections used by ERP Sidecar.
ALTER TABLE oauth_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_dlq ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_accounts_payable ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_accounts_receivable ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_ml_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_ml_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE openbot_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE agentes_chat_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE pix_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE pix_recurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE pix_recurring_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE pix_cobv_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_pending_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_approval_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_runs ENABLE ROW LEVEL SECURITY;
