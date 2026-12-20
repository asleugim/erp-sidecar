-- =============================================================================
-- ERP Sidecar — PostgreSQL / Supabase Mirror Schema & BI Views
-- =============================================================================
-- Unofficial open-source schema (MIT).
-- Bling (https://www.bling.com.br/) is a trademark of LWSA S/A
-- (CNPJ 02.351.877/0011-24). No affiliation or trademark ownership is claimed.
-- =============================================================================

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
CREATE INDEX IF NOT EXISTS idx_sync_products_stock ON sync_products (tenant_id, estoque_saldo);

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
  data_pedido DATE,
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

CREATE TABLE IF NOT EXISTS sync_invoices (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  id BIGINT NOT NULL,
  numero TEXT NOT NULL DEFAULT '',
  serie TEXT NOT NULL DEFAULT '1',
  chave_acesso TEXT NOT NULL DEFAULT '',
  situacao TEXT NOT NULL DEFAULT '',
  pedido_id BIGINT,
  valor_nota NUMERIC(14, 2) NOT NULL DEFAULT 0,
  data_emissao TIMESTAMPTZ,
  link_danfe TEXT NOT NULL DEFAULT '',
  raw_json JSONB NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_sync_invoices_pedido ON sync_invoices (tenant_id, pedido_id);

-- BI View: Daily Revenue & Ticket Average (ready for Power BI / Metabase / Looker)
CREATE OR REPLACE VIEW vw_sales_daily AS
SELECT
  tenant_id,
  data_pedido AS day,
  COUNT(*) AS orders_count,
  ROUND(SUM(total), 2) AS gross_revenue,
  ROUND(AVG(total), 2) AS avg_ticket
FROM sync_orders
WHERE data_pedido IS NOT NULL
GROUP BY tenant_id, data_pedido
ORDER BY day DESC;

-- BI View: Low-Stock Alert
CREATE OR REPLACE VIEW vw_low_stock_products AS
SELECT
  tenant_id,
  id,
  codigo,
  nome,
  preco,
  estoque_saldo,
  synced_at
FROM sync_products
WHERE situacao = 'A' AND estoque_saldo <= 10
ORDER BY estoque_saldo ASC, nome ASC;

-- BI View: Order Fulfillment (Order + Tracking + NF-e + DANFE)
CREATE OR REPLACE VIEW vw_order_fulfillment AS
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
