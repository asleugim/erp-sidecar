export interface DashboardUiOptions {
  provider: "bling-v3" | "olist-v3";
  mode: "sandbox" | "live";
  storageDriver: "sqlite" | "postgres";
  requiresAdminKey: boolean;
}

/**
 * Renders a zero-dependency, self-contained developer observability, BI & RTC dashboard
 * served at GET /_sidecar/ui. Works offline/in Docker with no external CDN calls.
 */
export function renderDashboardHtml(options: DashboardUiOptions): string {
  const providerLabel = options.provider.toUpperCase();
  const modeLabel = options.mode.toUpperCase();
  const driverLabel = options.storageDriver === "postgres" ? "PostgreSQL / Supabase" : "SQLite (Built-in)";

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ERP Sidecar — Observabilidade, BI, DLQ &amp; MCP</title>
  <style>
    :root {
      --bg: #0b1020;
      --surface: #121a2f;
      --surface-2: #18233f;
      --border: #26355a;
      --text: #e6edf7;
      --muted: #93a4c3;
      --accent: #38bdf8;
      --accent-2: #818cf8;
      --green: #34d399;
      --amber: #fbbf24;
      --red: #f87171;
      --radius: 12px;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: radial-gradient(circle at top right, #172554 0%, var(--bg) 52%);
      color: var(--text);
      min-height: 100vh;
      line-height: 1.45;
    }
    .container {
      max-width: 1220px;
      margin: 0 auto;
      padding: 20px 18px 40px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 14px;
      padding: 16px 20px;
      background: rgba(18, 26, 47, 0.88);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      backdrop-filter: blur(8px);
      margin-bottom: 18px;
    }
    .brand { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .brand h1 { margin: 0; font-size: 1.18rem; letter-spacing: -0.01em; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
      font-family: var(--mono);
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--accent);
    }
    .badge.sandbox { color: var(--amber); border-color: rgba(251, 191, 36, 0.4); }
    .badge.live { color: var(--green); border-color: rgba(52, 211, 153, 0.4); }
    .badge.danger { color: var(--red); border-color: rgba(248, 113, 113, 0.45); }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    input, select, button {
      font-family: inherit;
      font-size: 0.85rem;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      padding: 7px 11px;
    }
    input::placeholder { color: var(--muted); }
    button {
      cursor: pointer;
      font-weight: 600;
      transition: background 0.15s, border-color 0.15s, transform 0.08s;
    }
    button:hover { border-color: var(--accent); background: #1e2d52; }
    button:active { transform: translateY(1px); }
    button.primary {
      background: linear-gradient(135deg, #0284c7, #4f46e5);
      border-color: transparent;
      color: #fff;
    }
    button.primary:hover { filter: brightness(1.08); }
    button.small { padding: 4px 9px; font-size: 0.78rem; }
    .actions-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      margin-bottom: 18px;
    }
    .toast {
      margin-left: auto;
      font-size: 0.82rem;
      font-family: var(--mono);
      color: var(--green);
      min-height: 20px;
    }
    .toast.error { color: var(--red); }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }
    .card {
      background: rgba(18, 26, 47, 0.9);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px 18px;
    }
    .card-title {
      font-size: 0.76rem;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      margin-bottom: 8px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .kpi {
      font-size: 1.65rem;
      font-weight: 700;
      font-family: var(--mono);
      margin-bottom: 6px;
    }
    .sub { font-size: 0.82rem; color: var(--muted); }
    .progress {
      width: 100%;
      height: 8px;
      background: #0a0f1f;
      border-radius: 999px;
      overflow: hidden;
      margin: 8px 0;
      border: 1px solid var(--border);
    }
    .progress > span {
      display: block;
      height: 100%;
      background: linear-gradient(90deg, var(--green), var(--accent));
      width: 0%;
      transition: width 0.3s ease;
    }
    .tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 14px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 10px;
    }
    .tab-btn {
      background: transparent;
      border: 1px solid transparent;
      color: var(--muted);
      padding: 7px 14px;
    }
    .tab-btn.active {
      background: var(--surface-2);
      border-color: var(--accent);
      color: var(--text);
    }
    .panel { display: none; }
    .panel.active { display: block; }
    .two-col {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
      gap: 16px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.84rem;
    }
    th, td {
      text-align: left;
      padding: 9px 10px;
      border-bottom: 1px solid rgba(38, 53, 90, 0.65);
    }
    th {
      color: var(--muted);
      font-weight: 600;
      font-size: 0.76rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    td.mono, th.mono { font-family: var(--mono); }
    .empty { color: var(--muted); font-size: 0.85rem; padding: 14px 4px; }
    pre {
      background: #080d1a;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      overflow-x: auto;
      font-family: var(--mono);
      font-size: 0.8rem;
      color: #cbd5e1;
      margin: 8px 0 0;
    }
    .form-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
    .auth-banner {
      display: none;
      padding: 12px 16px;
      margin-bottom: 16px;
      border-radius: var(--radius);
      border: 1px solid rgba(251, 191, 36, 0.5);
      background: rgba(251, 191, 36, 0.08);
      color: var(--amber);
      font-size: 0.86rem;
    }
    footer {
      margin-top: 28px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      font-size: 0.78rem;
      color: var(--muted);
      line-height: 1.55;
    }
    footer a { color: var(--accent); text-decoration: none; }
    footer a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">
        <h1>ERP Sidecar</h1>
        <span class="badge">${providerLabel}</span>
        <span class="badge ${options.mode}">${modeLabel}</span>
        <span class="badge">${driverLabel}</span>
        <span class="badge" id="cbBadge">Circuit: OK</span>
      </div>
      <div class="controls">
        <label style="font-size:0.78rem;color:var(--muted);">Tenant:
          <input id="tenantInput" value="default" style="width:110px;margin-left:4px;" />
        </label>
        ${
          options.requiresAdminKey
            ? `<input id="adminKeyInput" type="password" placeholder="X-Sidecar-Key" style="width:155px;" />`
            : `<input id="adminKeyInput" type="password" placeholder="Admin Key (opcional)" style="width:155px;" />`
        }
        <label style="font-size:0.78rem;color:var(--muted);display:inline-flex;align-items:center;gap:4px;">
          <input id="autoRefresh" type="checkbox" checked /> Auto 5s
        </label>
        <button id="refreshBtn" class="primary">Atualizar</button>
      </div>
    </header>

    <div id="authBanner" class="auth-banner">
      Este servidor exige <code>SIDECAR_ADMIN_KEY</code>. Informe a chave no campo acima e clique em <strong>Atualizar</strong>.
    </div>

    <div class="actions-bar">
      <button id="btnSync" class="primary">Rodar Sync SQL/BI</button>
      <button id="btnHomologate">Testar Homologação (5 passos)</button>
      <button id="btnRefreshOauth">Forçar Refresh OAuth2</button>
      ${
        options.mode === "sandbox"
          ? `<button id="btnSimWebhook">Simular Webhook Assinado (stock.updated)</button>`
          : ""
      }
      <div id="toast" class="toast"></div>
    </div>

    <section class="grid">
      <div class="card">
        <div class="card-title"><span>Cota Diária &amp; Fila</span><span id="rpsLabel">2.5 req/s</span></div>
        <div class="kpi" id="kpiQuota">0 / 120.000</div>
        <div class="progress"><span id="quotaBar"></span></div>
        <div class="sub" id="kpiQueue">Fila atual: 0 | Erros na janela: 0</div>
      </div>

      <div class="card">
        <div class="card-title"><span>Cache GET &amp; Resiliência</span><span id="kpiCacheEntries">0 itens</span></div>
        <div class="kpi" id="kpiCacheRate">0%</div>
        <div class="sub" id="kpiProxyStats">Upstream: 0 | Retries 429: 0 | Refresh 401: 0</div>
      </div>

      <div class="card">
        <div class="card-title"><span>BI Local (0 chamadas API)</span><span id="kpiLowStockBadge">0 alerta(s)</span></div>
        <div class="kpi" id="kpiRevenue">R$ 0,00</div>
        <div class="sub" id="kpiBiSub">Ticket médio: R$ 0,00 | Pedidos: 0 | Produtos: 0</div>
      </div>

      <div class="card">
        <div class="card-title"><span>Webhooks, DLQ &amp; OAuth2</span><span id="kpiOauthCount">0 token(s)</span></div>
        <div class="kpi" id="kpiDlq">0 na DLQ</div>
        <div class="sub" id="kpiWebhookSub">Recebidos: 0 | Dedup: 0 | Fan-out OK: 0</div>
      </div>
    </section>

    <nav class="tabs">
      <button class="tab-btn active" data-tab="bi">BI &amp; Estoque Baixo</button>
      <button class="tab-btn" data-tab="ml">Mercado Livre</button>
      <button class="tab-btn" data-tab="mp">Mercado Pago &amp; Conciliação</button>
      <button class="tab-btn" data-tab="evo">WhatsApp (Evolution)</button>
      <button class="tab-btn" data-tab="rtc">Reforma Tributária (RTC)</button>
      <button class="tab-btn" data-tab="assist">Pós-Venda (WhatsApp / IA)</button>
      <button class="tab-btn" data-tab="webhooks">Webhooks &amp; DLQ</button>
      <button class="tab-btn" data-tab="mcp">MCP &amp; Integrações</button>
    </nav>

    <section id="tab-ml" class="panel">
      <div class="two-col">
        <div class="card">
          <div class="card-title"><span>Stock &amp; Price Drift (ERP × Mercado Livre — vw_ml_stock_drift)</span></div>
          <div class="form-row">
            <button id="btnMlSync" class="primary">Sincronizar Mercado Livre</button>
            <button id="btnMlSyncStock">Sincronizar Estoque ERP → ML</button>
            <button id="btnMlRefresh">Atualizar</button>
          </div>
          <div id="mlDriftWrap" class="empty">Clique em "Sincronizar Mercado Livre" para cruzar anúncios MLB com o estoque real do ERP e detectar risco de oversell.</div>
        </div>
        <div class="card">
          <div class="card-title"><span>Perguntas Pré-Venda (com estoque real do ERP)</span></div>
          <div id="mlQuestionsWrap" class="empty">Nenhuma pergunta carregada ainda.</div>
        </div>
      </div>
    </section>

    <section id="tab-mp" class="panel">
      <div class="two-col">
        <div class="card">
          <div class="card-title"><span>Conciliação ERP × Mercado Pago (vw_payment_reconciliation)</span></div>
          <div class="form-row">
            <button id="btnMpSync" class="primary">Sincronizar Pagamentos MP</button>
            <button id="btnMpRecon">Atualizar Conciliação</button>
          </div>
          <div id="mpReconWrap" class="empty">Clique em "Sincronizar Pagamentos MP" ou "Atualizar Conciliação" para cruzar pedidos do ERP com pagamentos recebidos e taxas.</div>
        </div>
        <div class="card">
          <div class="card-title"><span>Gerar Cobrança PIX (X-Idempotency-Key automático)</span></div>
          <div class="form-row">
            <input id="mpPixOrder" placeholder="Nº Pedido (external_reference)" />
            <input id="mpPixAmount" type="number" step="0.01" placeholder="Valor R$ (ex: 149.90)" />
            <input id="mpPixEmail" placeholder="E-mail pagador" />
            <button id="btnMpPix" class="primary">Gerar PIX</button>
          </div>
          <pre id="mpPixOut">Preencha valor e e-mail do pagador para gerar um PIX vinculado ao pedido.</pre>
        </div>
      </div>
    </section>

    <section id="tab-evo" class="panel">
      <div class="two-col">
        <div class="card">
          <div class="card-title"><span>WhatsApp Transacional &amp; Bot Pós-Venda (Evolution API v2)</span></div>
          <div class="form-row">
            <input id="evoOrderNum" placeholder="Nº Pedido (ex: 10042)" />
            <button id="btnEvoNotify" class="primary">Notificar Pedido no WhatsApp</button>
          </div>
          <div class="form-row">
            <input id="evoSimText" placeholder="Simular msg cliente (ex: pedido 10042)" style="flex:1;" />
            <button id="btnEvoSimIn">Simular Webhook @lid</button>
            <button id="btnEvoRefresh">Atualizar</button>
          </div>
          <pre id="evoOut">Envie uma atualização de pedido ou simule uma mensagem recebida (com resolução @lid → remoteJidAlt).</pre>
        </div>
        <div class="card">
          <div class="card-title"><span>Histórico WhatsApp (whatsapp_messages)</span></div>
          <div id="evoMsgsWrap" class="empty">Nenhuma mensagem registrada ainda.</div>
        </div>
      </div>
    </section>

    <section id="tab-rtc" class="panel">
      <div class="two-col">
        <div class="card">
          <div class="card-title"><span>Auditoria Fiscal de NCM (Catálogo ERP vs RFB)</span></div>
          <div class="form-row">
            <button id="btnRtcAudit" class="primary">Auditar Catálogo NCM</button>
          </div>
          <div id="rtcAuditWrap" class="empty">Clique em "Auditar Catálogo NCM" para verificar produtos sem NCM ou pendentes de validação oficial RFB.</div>
        </div>
        <div class="card">
          <div class="card-title"><span>Simulador IBS / CBS (LC 214/2025)</span></div>
          <div class="form-row">
            <input id="rtcOrderNum" placeholder="Nº Pedido (ex: 10042 ou 50021)" />
            <select id="rtcRegime">
              <option value="regime-regular">Regime Regular</option>
              <option value="simples-nacional">Simples Nacional</option>
            </select>
            <select id="rtcYear">
              <option value="2026-12-20T10:00:00-03:00">2026 (Transição)</option>
              <option value="2027-03-10T10:00:00-03:00">2027 (Alíq. Nominais)</option>
            </select>
            <button id="btnRtcSim" class="primary">Simular IBS/CBS</button>
          </div>
          <pre id="rtcSimOut">Informe um número de pedido sincronizado e clique em "Simular IBS/CBS".</pre>
        </div>
      </div>
    </section>

    <section id="tab-bi" class="panel active">
      <div class="two-col">
        <div class="card">
          <div class="card-title"><span>Vendas Diárias (vw_sales_daily)</span></div>
          <div id="salesTableWrap" class="empty">Carregando...</div>
        </div>
        <div class="card">
          <div class="card-title"><span>Estoque Baixo (<= 10 un.)</span></div>
          <div id="lowStockTableWrap" class="empty">Carregando...</div>
        </div>
      </div>
    </section>

    <section id="tab-assist" class="panel">
      <div class="two-col">
        <div class="card">
          <div class="card-title"><span>Consulta Pós-Venda (Status, Rastreio &amp; NF-e)</span></div>
          <div class="form-row">
            <input id="orderNumero" placeholder="Número do pedido (ex: 10042)" />
            <input id="orderDoc" placeholder="CPF/CNPJ (opcional)" />
            <button id="btnOrderLookup" class="primary">Consultar Pedido</button>
          </div>
          <pre id="orderLookupOut">Informe um número de pedido ou CPF/CNPJ para testar.</pre>
        </div>
        <div class="card">
          <div class="card-title"><span>Consulta Rápida de Estoque &amp; Preço</span></div>
          <div class="form-row">
            <input id="stockQuery" placeholder="SKU ou nome (ex: cafeteira)" style="flex:1;" />
            <button id="btnStockLookup" class="primary">Buscar Produto</button>
          </div>
          <pre id="stockLookupOut">Digite um nome ou SKU para consultar o espelho local.</pre>
        </div>
      </div>
    </section>

    <section id="tab-webhooks" class="panel">
      <div class="two-col">
        <div class="card">
          <div class="card-title"><span>Dead-Letter Queue (Falhas de Fan-Out)</span></div>
          <div id="dlqTableWrap" class="empty">Carregando...</div>
        </div>
        <div class="card">
          <div class="card-title"><span>Últimos Webhooks Validados</span></div>
          <div id="eventsTableWrap" class="empty">Carregando...</div>
        </div>
      </div>
    </section>

    <section id="tab-mcp" class="panel">
      <div class="two-col">
        <div class="card">
          <div class="card-title"><span>MCP Nativo via stdio (Claude Code / Claude Desktop / Cursor)</span></div>
          <div class="sub">Adicione ao arquivo de configuração MCP do seu cliente:</div>
          <pre>{
  "mcpServers": {
    "erp-sidecar": {
      "command": "npx",
      "args": ["-y", "erp-sidecar", "mcp", "--mode", "${options.mode}"]
    }
  }
}</pre>
        </div>
        <div class="card">
          <div class="card-title"><span>MCP Streamable HTTP &amp; Observabilidade</span></div>
          <div class="sub">Endpoint JSON-RPC 2.0 MCP ativo neste servidor:</div>
          <pre>POST /_sidecar/mcp
Content-Type: application/json

{"jsonrpc":"2.0","id":1,"method":"tools/list"}</pre>
          <div class="sub" style="margin-top:10px;">
            Métricas Prometheus: <a href="/_sidecar/metrics?format=prometheus" target="_blank" style="color:var(--accent);">/_sidecar/metrics?format=prometheus</a>
          </div>
        </div>
      </div>
    </section>

    <footer>
      <strong>Aviso Legal / Legal Notice:</strong> O <strong>ERP Sidecar</strong> é um projeto independente, open source (licença MIT) e <strong>NÃO OFICIAL</strong>.
      A marca <a href="https://www.bling.com.br/" target="_blank" rel="noreferrer">Bling</a> (ERP) pertence à
      <a href="https://www.econodata.com.br/consulta-empresa/02351877001124-lwsa-sa" target="_blank" rel="noreferrer">LWSA S/A</a>
      (CNPJ <code>02.351.877/0011-24</code>). A marca <a href="https://erp.olist.com/" target="_blank" rel="noreferrer">Olist ERP</a> (antigo Tiny ERP) pertence à
      <strong>Olist Serviços Digitais LTDA</strong> (CNPJ <code>18.552.346/0001-68</code>). A marca <a href="https://www.mercadopago.com.br/" target="_blank" rel="noreferrer">Mercado Pago</a> pertence à
      <strong>Mercado Pago Instituição de Pagamento Ltda.</strong> (CNPJ <code>10.573.521/0001-91</code>). A marca <a href="https://www.mercadolivre.com.br/" target="_blank" rel="noreferrer">Mercado Livre</a> é operada no Brasil pela
      <strong>Ebazar.com.br Ltda.</strong> (CNPJ <code>03.007.331/0001-41</code>). As integrações opcionais consomem via HTTP a
      <a href="https://docs.evolutionfoundation.com.br/" target="_blank" rel="noreferrer">Evolution API</a> (Apache 2.0) e as APIs MIT da
      <a href="https://github.com/ReceitaFederal" target="_blank" rel="noreferrer">Receita Federal do Brasil</a>. Sem vínculo oficial ou direitos sobre marcas de terceiros.
    </footer>
  </div>

  <script>
    const $ = (id) => document.getElementById(id);
    const keyInput = $("adminKeyInput");
    const tenantInput = $("tenantInput");
    const toastEl = $("toast");

    const savedKey = sessionStorage.getItem("erp_sidecar_admin_key");
    if (savedKey) keyInput.value = savedKey;
    keyInput.addEventListener("change", () => {
      sessionStorage.setItem("erp_sidecar_admin_key", keyInput.value.trim());
    });

    function esc(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function fmtMoney(val) {
      return Number(val || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    }

    function showToast(msg, isError = false) {
      toastEl.textContent = msg;
      toastEl.className = isError ? "toast error" : "toast";
    }

    function apiHeaders(extra = {}) {
      const headers = { "X-Tenant-Id": tenantInput.value.trim() || "default", ...extra };
      const key = keyInput.value.trim();
      if (key) headers["X-Sidecar-Key"] = key;
      return headers;
    }

    async function apiFetch(path, init = {}) {
      const res = await fetch(path, {
        ...init,
        headers: apiHeaders(init.headers || {}),
      });
      if (res.status === 401) {
        $("authBanner").style.display = "block";
        throw new Error("Unauthorized (401): informe SIDECAR_ADMIN_KEY.");
      }
      $("authBanner").style.display = "none";
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || ("HTTP " + res.status));
      return data;
    }

    async function refreshAll() {
      try {
        const [metrics, bi, lowStock, dlq, events, oauth] = await Promise.all([
          apiFetch("/_sidecar/metrics"),
          apiFetch("/_sidecar/bi/summary"),
          apiFetch("/_sidecar/bi/low-stock?threshold=10"),
          apiFetch("/_sidecar/webhooks/dlq"),
          apiFetch("/_sidecar/webhooks/events?limit=20"),
          apiFetch("/_sidecar/oauth/status"),
        ]);

        const rl = metrics.tenantRateLimit || {};
        const used = Number(rl.dailyUsed || 0);
        const limit = Number(rl.dailyLimit || 120000);
        const pct = Math.min(100, (used / Math.max(limit, 1)) * 100);
        $("kpiQuota").textContent = used.toLocaleString("pt-BR") + " / " + limit.toLocaleString("pt-BR");
        $("quotaBar").style.width = pct.toFixed(2) + "%";
        $("rpsLabel").textContent = (rl.rpsLimit || 2.5) + " req/s";
        $("kpiQueue").textContent = "Fila atual: " + (rl.queueDepth || 0) + " | Erros janela: " + (rl.recentErrorsInWindow || 0);

        const cb = $("cbBadge");
        cb.textContent = rl.circuitOpen ? "Circuit: OPEN (Anti-Ban)" : "Circuit: OK";
        cb.className = rl.circuitOpen ? "badge danger" : "badge live";

        const c = metrics.counters || {};
        $("kpiCacheRate").textContent = ((metrics.cacheHitRate || 0) * 100).toFixed(1) + "%";
        $("kpiCacheEntries").textContent = (metrics.cacheEntries || 0) + " itens";
        $("kpiProxyStats").textContent =
          "Upstream: " + (c.proxyUpstreamCalls || 0) +
          " | Retries 429: " + (c.proxy429Retries || 0) +
          " | Refresh 401: " + (c.proxy401Refreshes || 0);

        $("kpiRevenue").textContent = fmtMoney(bi.revenueTotal);
        $("kpiLowStockBadge").textContent = (bi.lowStockCount || 0) + " alerta(s)";
        $("kpiBiSub").textContent =
          "Ticket médio: " + fmtMoney(bi.averageTicket) +
          " | Pedidos: " + ((bi.counts && bi.counts.orders) || 0) +
          " | Produtos: " + ((bi.counts && bi.counts.products) || 0);

        const failedDlq = (dlq.items || []).filter((i) => i.status === "failed");
        $("kpiDlq").textContent = failedDlq.length + " na DLQ";
        $("kpiOauthCount").textContent = (oauth.tokens || []).length + " token(s)";
        $("kpiWebhookSub").textContent =
          "Recebidos: " + (c.webhooksReceived || 0) +
          " | Dedup: " + (c.webhooksDeduplicated || 0) +
          " | Fan-out OK: " + (c.webhooksFanoutSucceeded || 0);

        renderSalesTable(bi.recentDailySales || []);
        renderLowStockTable(lowStock.items || []);
        renderDlqTable(dlq.items || []);
        renderEventsTable(events.events || []);
      } catch (err) {
        showToast(err.message, true);
      }
    }

    function renderSalesTable(rows) {
      if (!rows.length) {
        $("salesTableWrap").innerHTML = '<div class="empty">Nenhum pedido sincronizado ainda. Clique em "Rodar Sync SQL/BI".</div>';
        return;
      }
      $("salesTableWrap").innerHTML =
        "<table><thead><tr><th>Dia</th><th class='mono'>Pedidos</th><th class='mono'>Faturamento</th><th class='mono'>Ticket Médio</th></tr></thead><tbody>" +
        rows.map((r) =>
          "<tr><td class='mono'>" + esc(r.day) + "</td><td class='mono'>" + esc(r.orders_count) +
          "</td><td class='mono'>" + esc(fmtMoney(r.gross_revenue)) + "</td><td class='mono'>" + esc(fmtMoney(r.avg_ticket)) + "</td></tr>"
        ).join("") + "</tbody></table>";
    }

    function renderLowStockTable(items) {
      if (!items.length) {
        $("lowStockTableWrap").innerHTML = '<div class="empty">Nenhum produto abaixo do limite de estoque.</div>';
        return;
      }
      $("lowStockTableWrap").innerHTML =
        "<table><thead><tr><th>SKU</th><th>Produto</th><th class='mono'>Preço</th><th class='mono'>Saldo</th></tr></thead><tbody>" +
        items.map((p) =>
          "<tr><td class='mono'>" + esc(p.codigo) + "</td><td>" + esc(p.nome) +
          "</td><td class='mono'>" + esc(fmtMoney(p.preco)) + "</td><td class='mono' style='color:var(--amber);font-weight:700;'>" + esc(p.estoque_saldo) + "</td></tr>"
        ).join("") + "</tbody></table>";
    }

    function renderDlqTable(items) {
      if (!items.length) {
        $("dlqTableWrap").innerHTML = '<div class="empty">Nenhuma entrega na Dead-Letter Queue.</div>';
        return;
      }
      $("dlqTableWrap").innerHTML =
        "<table><thead><tr><th class='mono'>ID</th><th>Destino</th><th>Status</th><th>Erro</th><th>Ação</th></tr></thead><tbody>" +
        items.map((d) =>
          "<tr><td class='mono'>#" + esc(d.id) + "</td><td class='mono'>" + esc(d.targetUrl) +
          "</td><td><span class='badge " + (d.status === "failed" ? "danger" : "live") + "'>" + esc(d.status) +
          "</span></td><td>" + esc(d.lastError || "-") + "</td><td>" +
          (d.status === "failed" ? "<button class='small' onclick='replayDlq(" + Number(d.id) + ")'>Replay</button>" : "-") +
          "</td></tr>"
        ).join("") + "</tbody></table>";
    }

    function renderEventsTable(events) {
      if (!events.length) {
        $("eventsTableWrap").innerHTML = '<div class="empty">Nenhum webhook recebido ainda.</div>';
        return;
      }
      $("eventsTableWrap").innerHTML =
        "<table><thead><tr><th>Evento</th><th class='mono'>Event ID</th><th class='mono'>Recebido</th></tr></thead><tbody>" +
        events.map((e) =>
          "<tr><td class='mono'>" + esc(e.event) + "</td><td class='mono'>" + esc(String(e.eventId).slice(0, 18)) +
          "</td><td class='mono'>" + esc(new Date(e.receivedAt).toLocaleString("pt-BR")) + "</td></tr>"
        ).join("") + "</tbody></table>";
    }

    window.replayDlq = async function(id) {
      try {
        showToast("Reenviando DLQ #" + id + "...");
        const res = await apiFetch("/_sidecar/webhooks/dlq/" + id + "/replay", { method: "POST" });
        showToast(res.ok ? "DLQ #" + id + " reenviado com sucesso!" : "Falha no replay #" + id, !res.ok);
        await refreshAll();
      } catch (err) {
        showToast(err.message, true);
      }
    };

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
        btn.classList.add("active");
        $("tab-" + btn.dataset.tab).classList.add("active");
      });
    });

    $("refreshBtn").addEventListener("click", refreshAll);

    $("btnSync").addEventListener("click", async () => {
      try {
        showToast("Sincronizando SQL/BI...");
        const r = await apiFetch("/_sidecar/sync/run", { method: "POST" });
        showToast("Sync concluído: " + r.synced.products + " produtos, " + r.synced.orders + " pedidos.");
        await refreshAll();
      } catch (err) { showToast(err.message, true); }
    });

    $("btnHomologate").addEventListener("click", async () => {
      try {
        showToast("Executando homologação (5 passos)...");
        const r = await apiFetch("/_sidecar/homologate/run", { method: "POST" });
        showToast(r.success ? "Homologação 5/5 aprovada!" : "Homologação falhou: " + r.error, !r.success);
        await refreshAll();
      } catch (err) { showToast(err.message, true); }
    });

    $("btnRefreshOauth").addEventListener("click", async () => {
      try {
        showToast("Renovando token OAuth2 com lock...");
        const r = await apiFetch("/_sidecar/oauth/refresh", { method: "POST" });
        showToast("Token renovado! Expira em " + new Date(r.expiresAt).toLocaleTimeString("pt-BR"));
        await refreshAll();
      } catch (err) { showToast(err.message, true); }
    });

    const simBtn = $("btnSimWebhook");
    if (simBtn) {
      simBtn.addEventListener("click", async () => {
        try {
          const randStock = Math.floor(Math.random() * 9) + 1;
          showToast("Disparando webhook stock.updated (saldo=" + randStock + ")...");
          await apiFetch("/_sidecar/sandbox/emit-webhook", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ event: "stock.updated", data: { produto: { id: 1001 }, saldoFisicoTotal: randStock } }),
          });
          showToast("Webhook assinado processado! Estoque do produto #1001 atualizado para " + randStock + ".");
          await refreshAll();
        } catch (err) { showToast(err.message, true); }
      });
    }

    $("btnOrderLookup").addEventListener("click", async () => {
      try {
        const qs = new URLSearchParams();
        if ($("orderNumero").value.trim()) qs.set("numero", $("orderNumero").value.trim());
        if ($("orderDoc").value.trim()) qs.set("documento", $("orderDoc").value.trim());
        const data = await apiFetch("/_sidecar/assist/order-status?" + qs.toString());
        $("orderLookupOut").textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        $("orderLookupOut").textContent = "Erro: " + err.message;
      }
    });

    $("btnStockLookup").addEventListener("click", async () => {
      try {
        const q = $("stockQuery").value.trim();
        const data = await apiFetch("/_sidecar/assist/product-stock?query=" + encodeURIComponent(q));
        $("stockLookupOut").textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        $("stockLookupOut").textContent = "Erro: " + err.message;
      }
    });

    $("btnRtcAudit").addEventListener("click", async () => {
      try {
        showToast("Auditando NCMs do catalogo...");
        const r = await apiFetch("/_sidecar/rtc/audit-catalog");
        $("rtcAuditWrap").innerHTML =
          "<div class='sub' style='margin-bottom:8px;'>Motor: <strong>" + esc(r.engine) + "</strong> | Prontidao: <strong>" + esc(r.readinessPercent) + "%</strong> (" + esc(r.readyCount) + "/" + esc(r.totalProducts) + ")</div>" +
          "<table><thead><tr><th>SKU</th><th>Produto</th><th class='mono'>NCM</th><th>Status</th></tr></thead><tbody>" +
          (r.items || []).map((i) =>
            "<tr><td class='mono'>" + esc(i.sku) + "</td><td>" + esc(i.name) +
            "</td><td class='mono'>" + esc(i.ncm || "-") + "</td><td><span class='badge " +
            (i.status === "VALID_OFFICIAL" || i.status === "SYNTAX_OK_LOCAL" ? "live" : "danger") +
            "'>" + esc(i.status) + "</span></td></tr>"
          ).join("") + "</tbody></table>";
        showToast("Auditoria RTC concluida: " + r.issuesCount + " pendencia(s).");
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $("btnRtcSim").addEventListener("click", async () => {
      try {
        const orderNumber = $("rtcOrderNum").value.trim();
        const regime = $("rtcRegime").value;
        const dhFatoGerador = $("rtcYear").value;
        const body = orderNumber
          ? { orderNumber, regime, dhFatoGerador }
          : { regime, dhFatoGerador, itens: [{ numero: 1, ncm: "85167100", baseCalculo: 500 }] };
        const data = await apiFetch("/_sidecar/rtc/simulate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        $("rtcSimOut").textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        $("rtcSimOut").textContent = "Erro: " + err.message;
      }
    });

    async function loadMpReconciliation() {
      try {
        const r = await apiFetch("/_sidecar/mercadopago/reconciliation");
        const s = r.summary || {};
        $("mpReconWrap").innerHTML =
          "<div class='sub' style='margin-bottom:8px;'>Modo: <strong>" + esc(r.mode) + "</strong> | Pagos OK: <strong>" + esc(s.matchedPaid || 0) +
          "</strong> | Pendentes: <strong>" + esc(s.paymentPending || 0) + "</strong> | Liquido: <strong>" + esc(fmtMoney(s.totalNetReceived)) +
          "</strong> | Taxas MP: <strong>" + esc(fmtMoney(s.totalGatewayFees)) + "</strong></div>" +
          "<table><thead><tr><th class='mono'>Pedido</th><th class='mono'>Valor ERP</th><th class='mono'>Pago MP</th><th class='mono'>Taxa</th><th>Status</th></tr></thead><tbody>" +
          (r.rows || []).map((row) =>
            "<tr><td class='mono'>#" + esc(row.order_number) + "</td><td class='mono'>" + esc(fmtMoney(row.order_total)) +
            "</td><td class='mono'>" + esc(fmtMoney(row.paid_amount)) + "</td><td class='mono'>" + esc(fmtMoney(row.gateway_fee_amount)) +
            "</td><td><span class='badge " + (row.reconciliation_status === "MATCHED_PAID" ? "live" : "sandbox") + "'>" +
            esc(row.reconciliation_status) + "</span></td></tr>"
          ).join("") + "</tbody></table>";
      } catch (err) {
        showToast(err.message, true);
      }
    }

    $("btnMpSync").addEventListener("click", async () => {
      try {
        showToast("Sincronizando pagamentos Mercado Pago...");
        const r = await apiFetch("/_sidecar/mercadopago/sync", { method: "POST" });
        showToast("Mercado Pago sincronizado: " + r.syncedCount + " pagamento(s).");
        await loadMpReconciliation();
      } catch (err) { showToast(err.message, true); }
    });

    $("btnMpRecon").addEventListener("click", loadMpReconciliation);

    $("btnMpPix").addEventListener("click", async () => {
      try {
        const amount = Number($("mpPixAmount").value || 100);
        const email = $("mpPixEmail").value.trim() || "cliente@example.com";
        const extRef = $("mpPixOrder").value.trim() || undefined;
        const res = await apiFetch("/_sidecar/mercadopago/pix", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transactionAmount: amount, payerEmail: email, externalReference: extRef }),
        });
        $("mpPixOut").textContent = JSON.stringify(res, null, 2);
        await loadMpReconciliation();
      } catch (err) {
        $("mpPixOut").textContent = "Erro: " + err.message;
      }
    });

    async function loadMlPanel() {
      try {
        const [drift, qRes] = await Promise.all([
          apiFetch("/_sidecar/mercadolivre/stock-drift"),
          apiFetch("/_sidecar/mercadolivre/questions?status=UNANSWERED"),
        ]);
        const s = drift.summary || {};
        const rows = drift.rows || [];
        if (!rows.length) {
          $("mlDriftWrap").innerHTML = '<div class="empty">Nenhum anúncio ML sincronizado. Clique em "Sincronizar Mercado Livre".</div>';
        } else {
          $("mlDriftWrap").innerHTML =
            "<div class='sub' style='margin-bottom:8px;'>Modo: <strong>" + esc(drift.mode) + "</strong> | Risco Oversell: <strong style='color:var(--red);'>" + esc(s.oversellRisk || 0) +
            "</strong> | Diverg. Preço: <strong>" + esc(s.priceMismatch || 0) + "</strong> | Em Sync: <strong style='color:var(--green);'>" + esc(s.inSync || 0) + "</strong></div>" +
            "<table><thead><tr><th class='mono'>Anúncio</th><th class='mono'>SKU</th><th class='mono'>ML</th><th class='mono'>ERP</th><th>Status</th></tr></thead><tbody>" +
            rows.map((r) => {
              const cls = r.drift_status === "IN_SYNC" ? "live" : (r.drift_status === "OVERSELL_RISK" ? "danger" : "sandbox");
              return "<tr><td class='mono'>" + esc(r.ml_item_id) + "</td><td class='mono'>" + esc(r.sku || "-") +
                "</td><td class='mono'>" + esc(r.ml_stock) + "</td><td class='mono'>" + esc(r.erp_product_id != null ? r.erp_stock : "-") +
                "</td><td><span class='badge " + cls + "'>" + esc(r.drift_status) + "</span></td></tr>";
            }).join("") + "</tbody></table>";
        }

        const qs = qRes.questions || [];
        if (!qs.length) {
          $("mlQuestionsWrap").innerHTML = '<div class="empty">Nenhuma pergunta pendente (UNANSWERED).</div>';
        } else {
          $("mlQuestionsWrap").innerHTML = qs.map((q) => {
            const safeId = esc(q.id);
            return "<div style='padding:10px 0;border-bottom:1px solid var(--border);'>" +
              "<div class='sub'><strong class='mono'>" + esc(q.itemId) + "</strong> (" + esc(q.sku || "sem SKU") + ") — Estoque ERP: <strong>" +
              esc(q.erpStock != null ? q.erpStock : "N/A") + "</strong> | Preço ERP: <strong>" + esc(q.erpPrice != null ? fmtMoney(q.erpPrice) : "N/A") + "</strong></div>" +
              "<div style='margin:6px 0;'>" + esc(q.text) + "</div>" +
              "<div class='form-row' style='margin-bottom:0;'>" +
              "<input id='ml-ans-" + safeId + "' placeholder='Digite a resposta para enviar ao comprador...' style='flex:1;' />" +
              "<button class='small primary' data-qid='" + safeId + "' onclick='answerMlQuestion(this.dataset.qid)'>Responder</button>" +
              "</div></div>";
          }).join("");
        }
      } catch (err) {
        showToast(err.message, true);
      }
    }

    window.answerMlQuestion = async function(qId) {
      try {
        const input = $("ml-ans-" + qId);
        const text = input ? input.value.trim() : "";
        if (!text) {
          showToast("Digite o texto da resposta antes de enviar.", true);
          return;
        }
        showToast("Enviando resposta para pergunta #" + qId + "...");
        await apiFetch("/_sidecar/mercadolivre/questions/" + encodeURIComponent(qId) + "/answer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        showToast("Pergunta #" + qId + " respondida!");
        await loadMlPanel();
      } catch (err) {
        showToast(err.message, true);
      }
    };

    $("btnMlSync").addEventListener("click", async () => {
      try {
        showToast("Sincronizando anúncios e perguntas do Mercado Livre...");
        const r = await apiFetch("/_sidecar/mercadolivre/sync", { method: "POST" });
        showToast("ML sincronizado: " + r.itemsSynced + " anúncios, " + r.questionsSynced + " perguntas.");
        await loadMlPanel();
      } catch (err) { showToast(err.message, true); }
    });

    $("btnMlSyncStock").addEventListener("click", async () => {
      try {
        showToast("Ajustando estoque no Mercado Livre com base no ERP...");
        const r = await apiFetch("/_sidecar/mercadolivre/sync-stock", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        showToast("Estoque atualizado em " + r.updatedCount + " anúncio(s) no ML!");
        await loadMlPanel();
      } catch (err) { showToast(err.message, true); }
    });

    $("btnMlRefresh").addEventListener("click", loadMlPanel);

    async function loadEvoMessages() {
      try {
        const [st, msgs] = await Promise.all([
          apiFetch("/_sidecar/evolution/status"),
          apiFetch("/_sidecar/evolution/messages?limit=25"),
        ]);
        const list = msgs.messages || [];
        if (!list.length) {
          $("evoMsgsWrap").innerHTML = "<div class='sub' style='margin-bottom:6px;'>Modo: <strong>" + esc(st.mode) + "</strong> | Instância: <strong class='mono'>" + esc(st.instance) + "</strong></div><div class='empty'>Nenhuma mensagem registrada ainda.</div>";
          return;
        }
        $("evoMsgsWrap").innerHTML =
          "<div class='sub' style='margin-bottom:8px;'>Modo: <strong>" + esc(st.mode) + "</strong> | Instância: <strong class='mono'>" + esc(st.instance) + "</strong> | Estado: <strong>" + esc(st.connectionState) + "</strong></div>" +
          "<table><thead><tr><th>Dir</th><th class='mono'>Telefone</th><th>Evento</th><th>Mensagem</th></tr></thead><tbody>" +
          list.map((m) =>
            "<tr><td><span class='badge " + (m.direction === "inbound" ? "sandbox" : "live") + "'>" + esc(m.direction) +
            "</span></td><td class='mono'>" + esc(m.phone) + "</td><td class='mono'>" + esc(m.eventType) +
            "</td><td>" + esc(String(m.messageText || "").slice(0, 90)) + "</td></tr>"
          ).join("") + "</tbody></table>";
      } catch (err) { showToast(err.message, true); }
    }

    $("btnEvoNotify").addEventListener("click", async () => {
      try {
        const orderNumber = $("evoOrderNum").value.trim() || "10042";
        showToast("Notificando pedido #" + orderNumber + " via WhatsApp...");
        const res = await apiFetch("/_sidecar/evolution/notify-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderNumber, force: true }),
        });
        $("evoOut").textContent = JSON.stringify(res, null, 2);
        await loadEvoMessages();
      } catch (err) { $("evoOut").textContent = "Erro: " + err.message; }
    });

    $("btnEvoSimIn").addEventListener("click", async () => {
      try {
        const text = $("evoSimText").value.trim() || "Qual o rastreio do pedido 10042?";
        showToast("Simulando webhook Evolution API (@lid)...");
        const res = await apiFetch("/_sidecar/evolution/sandbox/simulate-inbound", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, useLid: true }),
        });
        $("evoOut").textContent = JSON.stringify(res, null, 2);
        await loadEvoMessages();
      } catch (err) { $("evoOut").textContent = "Erro: " + err.message; }
    });

    $("btnEvoRefresh").addEventListener("click", loadEvoMessages);

    refreshAll();
    setInterval(() => {
      if ($("autoRefresh").checked) refreshAll();
    }, 5000);
  </script>
</body>
</html>`;
}
