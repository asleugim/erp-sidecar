# ERP Sidecar

[![CI](https://github.com/asleugim/erp-sidecar/actions/workflows/ci.yml/badge.svg)](https://github.com/asleugim/erp-sidecar/actions/workflows/ci.yml)
[![CodeQL](https://github.com/asleugim/erp-sidecar/actions/workflows/codeql.yml/badge.svg)](https://github.com/asleugim/erp-sidecar/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/asleugim/erp-sidecar/badge)](https://scorecard.dev/viewer/?uri=github.com/asleugim/erp-sidecar)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18484/badge)](https://www.bestpractices.dev/projects/18484)
[![Socket Security](https://socket.dev/api/badge/npm/package/erp-sidecar)](https://socket.dev/npm/package/erp-sidecar)
[![npm version](https://img.shields.io/npm/v/erp-sidecar.svg)](https://www.npmjs.com/package/erp-sidecar)
[![npm downloads](https://img.shields.io/npm/dm/erp-sidecar.svg)](https://www.npmjs.com/package/erp-sidecar)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >=22.5](https://img.shields.io/badge/node-%3E%3D22.5-brightgreen.svg)](https://nodejs.org/)
[![Docker GHCR](https://img.shields.io/badge/docker-ghcr.io%2Fasleugim%2Ferp--sidecar-2496ED?logo=docker&logoColor=white)](https://github.com/asleugim/erp-sidecar/pkgs/container/erp-sidecar)
[![MCP Server](https://img.shields.io/badge/MCP-33%20Tools%20%7C%20stdio%20%2B%20HTTP-818cf8.svg)](#servidor-mcp-nativo-claude-desktop-claude-code-codex-grok-build-openbot--antigravity)
[![Official MCP Registry](https://img.shields.io/badge/Official%20MCP%20Registry-active-10b981.svg)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.asleugim%2Ferp-sidecar)
[![Glama MCP Server](https://glama.ai/mcp/servers/asleugim/erp-sidecar/badges/score.svg)](https://glama.ai/mcp/servers/asleugim/erp-sidecar)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-asleugim-erp-sidecar-7f63dcc7/badge.svg)](https://www.tensorblock.co/mcp/servers/github-asleugim-erp-sidecar-7f63dcc7)

> 🇧🇷 **Português** | [🇺🇸 Read in English (README.en.md)](./README.en.md)

**Proxy Inteligente Multi-ERP, Lock de OAuth 2.0 (+ PKCE), Rate Limiter, Webhook Fan-Out, Sync SQL/BI, Dashboard Web, Servidor MCP Nativo, Mercado Pago, Mercado Livre, WhatsApp (Evolution API v2) e Ponte para a Reforma Tributária (Receita Federal) — compatível com Bling ERP v3, Olist ERP v3 (antigo Tiny ERP) e Conta Azul API v2, em um único projeto open source (MIT).**

<p align="center">
  <img src="./docs/assets/erp-sidecar-demo.gif" alt="ERP Sidecar — Console /_sidecar/ui rodando via npx -y erp-sidecar start --mode sandbox: Visão Geral BI + Inspetor de Proxy ao Vivo, Paleta Ctrl+K, Conta Azul v2 Financeiro, Mercado Livre Stock Drift, WhatsApp Bot @lid (Evolution API), Reforma Tributária IBS/CBS e 27 ferramentas MCP" width="100%" />
</p>

<p align="center">
  <sub>Demo real rodando com <code>npx -y erp-sidecar start --mode sandbox</code> → <code>http://localhost:8080/_sidecar/ui</code> (Visão Geral BI & Inspetor de Proxy → Paleta <code>Ctrl+K</code> → Conta Azul API v2 Financeiro & NFS-e → Mercado Livre Stock Drift → WhatsApp <code>@lid</code> Evolution API → Reforma Tributária IBS/CBS → Servidor MCP 27 tools).</sub>
</p>

<details>
  <summary>Ver capturas em alta resolução (6 telas do Console)</summary>
  <br />
  <p><strong>1. Visão Geral &amp; BI — Telemetria, Faturamento Diário SVG, Pedidos Sincronizados &amp; Inspetor de Proxy ao Vivo</strong></p>
  <img src="./docs/assets/01-overview.png" alt="Visão Geral BI, Estoque Baixo, Pedidos Sincronizados e Inspetor de Proxy ao Vivo" width="100%" />
  <p><strong>2. Conta Azul API v2 — Contas Bancárias (<code>conciliacoes_pendentes</code>), Lançamento Síncrono (<code>201</code>) &amp; NFS-e (≤15d)</strong></p>
  <img src="./docs/assets/05-conta-azul.png" alt="Conta Azul API v2 Financeiro, Conciliações Pendentes e NFS-e" width="100%" />
  <p><strong>3. Mercado Livre — Detecção de Stock &amp; Price Drift (<code>OVERSELL_RISK</code>) + Perguntas Pré-Venda</strong></p>
  <img src="./docs/assets/02-mercado-livre.png" alt="Mercado Livre Stock Drift e Perguntas Pré-Venda" width="100%" />
  <p><strong>4. WhatsApp (Evolution API v2) — Bot Pós-Venda com Resolução <code>@lid</code> → <code>remoteJidAlt</code></strong></p>
  <img src="./docs/assets/03-evolution-whatsapp.png" alt="WhatsApp Evolution API Bot @lid e Histórico" width="100%" />
  <p><strong>5. Reforma Tributária (RTC — LC 214/2025) — Auditoria Fiscal NCM &amp; Simulador IBS/CBS</strong></p>
  <img src="./docs/assets/04-reforma-tributaria.png" alt="Reforma Tributária Auditoria NCM e Simulador IBS/CBS" width="100%" />
  <p><strong>6. Servidor MCP Nativo — Catálogo Pesquisável de 27 Ferramentas (<code>stdio</code> + <code>Streamable HTTP</code>)</strong></p>
  <img src="./docs/assets/06-mcp-tools.png" alt="Servidor MCP Nativo com 27 ferramentas pesquisáveis" width="100%" />
</details>

> ### Aviso Legal e de Marca / Legal & Trademark Notice
>
> Este é um projeto **independente, open source (licença MIT) e NÃO OFICIAL**.
>
> - A marca **[Bling](https://www.bling.com.br/)** (ERP / sistema de gestão) é de propriedade da **[LWSA S/A](https://www.econodata.com.br/consulta-empresa/02351877001124-lwsa-sa)**, inscrita no **CNPJ sob o nº 02.351.877/0011-24**.
> - A marca **[Olist ERP](https://erp.olist.com/)** (antigo Tiny ERP) é de propriedade da **Olist Serviços Digitais LTDA**, inscrita no **CNPJ sob o nº 18.552.346/0001-68**.
> - A marca **[Conta Azul](https://contaazul.com/)** é de propriedade da **Conta Azul Software Ltda.**, inscrita no **CNPJ sob o nº 05.206.246/0001-38** (serviços de pagamento pela **Contaazul Instituição de Pagamento Ltda.**, **CNPJ 47.381.104/0001-57**).
> - A marca **[Mercado Pago](https://www.mercadopago.com.br/)** é de propriedade da **Mercado Pago Instituição de Pagamento Ltda.**, inscrita no **CNPJ sob o nº 10.573.521/0001-91**.
> - A marca **[Mercado Livre](https://www.mercadolivre.com.br/)** é operada no Brasil pela **Ebazar.com.br Ltda.**, inscrita no **CNPJ sob o nº 03.007.331/0001-41**.
> - A integração opcional com a **[Evolution API](https://docs.evolutionfoundation.com.br/)** (Apache 2.0) ocorre exclusivamente via HTTP; **WhatsApp** é marca registrada da Meta Platforms, Inc.
> - A integração opcional da **Reforma Tributária (RTC — LC 214/2025)** consome via HTTP as APIs open source (MIT) oficiais publicadas em **[github.com/ReceitaFederal](https://github.com/ReceitaFederal)** (Portaria Cotec nº 342/2026).
> - A integração opcional de **Pix Multi-PSP** implementa interoperabilidade com a especificação pública OpenAPI 3.0 **[bacen/pix-api](https://github.com/bacen/pix-api)** (Apache 2.0, `v2.11.0`) do Banco Central do Brasil (**Pix** é marca registrada do BCB; o ERP Sidecar não é instituição de pagamento nem possui vínculo com o BCB).
> - A integração opcional com o **[OpenBot](https://github.com/openbot-hub/openbot)** usa exclusivamente protocolos abertos (MCP `stdio`/HTTP, Agent Skills `SKILL.md` e Webhooks assinados `X-OpenBot-Signature`), sem código copiado do repositório OpenBot.
>
> O autor e os contribuidores deste repositório **não detêm direitos sobre essas marcas** e **não possuem vínculo, afiliação, patrocínio ou endosso** da LWSA S/A, da Olist Serviços Digitais LTDA, da Conta Azul Software Ltda., da Contaazul Instituição de Pagamento Ltda., da Mercado Pago Instituição de Pagamento Ltda., da Ebazar.com.br Ltda., da Receita Federal do Brasil ou dos mantenedores do OpenBot. Leia o aviso completo em [NOTICE.md](./NOTICE.md).

---

## Por que o ERP Sidecar existe?

Quem integra a **API v3 do Bling** em produção com mais de um sistema (e-commerce, n8n, BI, CRM, bot de WhatsApp ou agentes de IA) esbarra sempre nas mesmas 4 dores:

1. **Limite global de 3 req/s, 120k/dia e janela máxima de 1 ano em filtros:** se dois sistemas consultarem a mesma conta ao mesmo tempo, ambos tomam `429 Too Many Requests` (insistir gera **bloqueio de IP**), e filtros GET `*Inicial`/`*Final` > 1 ano retornam `400`. O Sidecar aplica fila por conta (`2.5 req/s`), circuit breaker anti-ban e validação preventiva de datas.
2. **Corrida de Refresh Token OAuth 2.0 (`invalid_grant`) e aprovação pública:** quando o *access token* expira e dois workers tentam renovar juntos, um invalida o token do outro (>20 req/min em `/oauth/token` = **bloqueio de IP por 1 hora**). O Sidecar centraliza o refresh com *Single-Flight Lock* e já entrega página HTML amigável no callback OAuth exigida pela revisão de apps públicos.
3. **Timeout rígido de 5s em Webhooks + multi-tenant via `companyId`:** se o receptor demorar >5s para retornar `2xx`, o Bling entra em retry por 3 dias e depois **desabilita o webhook**. O Sidecar valida `X-Bling-Signature-256`, deduplica por `eventId`, roteia automaticamente pelo `companyId` (descoberto em `/empresas/me/dados-basicos`), suporta todos os **7 recursos oficiais** (`order`, `product`, `stock`, `virtual_stock` com `vinculoComplexo`, `product_supplier`, `invoice`, `consumer_invoice`) e responde `202` em <20ms enquanto o fan-out + DLQ rodam em segundo plano.
4. **Relatórios/BI, sync incremental e homologação oficial:** sincronização incremental real via `dataAlteracaoInicial` / `dataEmissaoInicial` (com fatiamento automático <=360 dias) e Sandbox local com simulação do `401` proposital de homologação + auditoria do SLA (`<=10s` total / `<=2s` entre etapas).

**A solução:** coloque o **ERP Sidecar** na frente da API v3 do Bling. Seus sistemas apenas trocam `https://api.bling.com.br/Api/v3` por `http://localhost:8080/v3` — sem reescrever seus SDKs ou fluxos no n8n.

---

## Arquitetura Integrada

```text
  [n8n]   [Seu App/SDK]   [Power BI / Metabase]   [WhatsApp / Agente IA]
    │           │                    │                       │
    └───────┬───┘                    ▼                       ▼
            ▼               /_sidecar/bi/*           /_sidecar/assist/*
   /v3/* (Proxy Drop-in)             │                       │
            │                        └───────────┬───────────┘
            ▼                                    ▼
┌───────────────────────────────────────────────────────────────────────┐
│                            ERP SIDECAR                                │
│  • OAuth2 Manager (Single-Flight Lock + AES-256-GCM opcional)         │
│  • Rate Limiter por Tenant (2.5 req/s + teto 120k/dia + Anti-Ban CB)  │
│  • Cache Inteligente de GET (invalidação automática via Webhook)      │
│  • Webhook Hub (HMAC X-Bling-Signature-256 + Dedup + Fan-Out + DLQ)   │
│  • Sync Engine Incremental (Bling v3 → SQLite / Views BI / Postgres)  │
│  • Sandbox Local + Runner de Homologação (x-bling-homologacao)        │
└───────────────────────────────┬───────────────────────────────────────┘
                                │
                 ┌──────────────┴──────────────┐
                 ▼                             ▼
      Modo "live": API oficial       Modo "sandbox": Mock local
      api.bling.com.br/Api/v3        (3 req/s, OAuth rotativo,
                                      homologação e webhooks)
```

---

## Início Rápido (em menos de 1 minuto — sem precisar de conta Bling!)

### Opção 1 — Instantâneo via `npx` (Node.js 22.5+, sem clonar o repositório)

```bash
# Bling ERP v3 Sandbox (padrão)
npx -y erp-sidecar start --mode sandbox

# Ou Olist ERP v3 (antigo Tiny ERP) Sandbox
npx -y erp-sidecar start --provider olist-v3 --mode sandbox

# Ou Conta Azul API v2 Sandbox (inclui OAuth SPA hash, Financeiro 201, NFS-e e Webhooks X-CA-Signature-256)
npx -y erp-sidecar start --provider conta-azul-v2 --mode sandbox

# Diagnóstico rápido do ambiente, banco, OAuth2 e segurança (suporta --json e --tenant)
npx -y erp-sidecar doctor --mode sandbox
```

### Opção 2 — Docker (imagem oficial GHCR `amd64` / `arm64`)

```bash
docker run -p 8080:8080 -e GATEWAY_MODE=sandbox ghcr.io/asleugim/erp-sidecar:latest
```

Abra **`http://localhost:8080/_sidecar/ui`** no navegador para explorar o Dashboard completo em modo sandbox!

### Opção 3 — Código-fonte local (Node.js 22.5+, usa `node:sqlite` nativo)

```bash
git clone https://github.com/asleugim/erp-sidecar.git
cd erp-sidecar
npm install

# Sobe com Bling ERP v3 Sandbox (padrão)
npm run dev:sandbox

# Ou sobe com Olist ERP v3 (antigo Tiny ERP) Sandbox!
npm run dev:olist
```

Com o servidor rodando em `http://localhost:8080`, teste agora mesmo:

```bash
# 1. Healthcheck
curl http://localhost:8080/_sidecar/health

# 2. Proxy transparente (cacheia automaticamente na 2ª chamada!)
curl http://localhost:8080/v3/produtos

# 3. Rodar sincronização incremental para o espelho SQL/BI
curl -X POST http://localhost:8080/_sidecar/sync/run

# 4. Consultar resumo de BI direto do banco local (0 chamadas na API do Bling!)
curl http://localhost:8080/_sidecar/bi/summary

# 5. Simular um Webhook oficial assinado com X-Bling-Signature-256
curl -X POST http://localhost:8080/_sidecar/sandbox/emit-webhook \
  -H "Content-Type: application/json" \
  -d '{"event":"stock.changed","data":{"produto":{"id":1001},"saldoFisicoTotal":3}}'

# 6. Consultar atendimento/pós-venda seguro (para WhatsApp / n8n / Agente IA)
curl "http://localhost:8080/_sidecar/assist/order-status?numero=10042"

# 7. Rodar fluxo completo de homologação (GET -> POST -> PUT -> PATCH -> DELETE)
npm run homologate
```

---

## Usando em Produção (Modo `live`)

1. Copie o arquivo de ambiente:
   ```bash
   cp .env.example .env
   ```
2. Configure no `.env`:
   - `GATEWAY_MODE=live`
   - `BLING_CLIENT_ID` e `BLING_CLIENT_SECRET` (do seu aplicativo em `developer.bling.com.br`)
   - `BLING_REDIRECT_URI` (ex.: `https://seu-dominio.com/_sidecar/oauth/callback`)
   - `SIDECAR_ADMIN_KEY` (obrigatório em produção para proteger `/_sidecar/*`)
   - `SIDECAR_ENCRYPTION_KEY` (chave forte para criptografar tokens OAuth2 em repouso com AES-256-GCM)
   - `WEBHOOK_FANOUT_TARGETS` (URLs separadas por vírgula, ex.: n8n, bot WhatsApp, backend interno)
3. Suba com Docker Compose:
   ```bash
   docker compose up -d --build
   ```
4. Autorize sua conta Bling abrindo `http://localhost:8080/_sidecar/oauth/authorize` no navegador.

---

## Principais Endpoints

| Rota | Método | Descrição |
| :--- | :--- | :--- |
| `/_sidecar/ui` | `GET` | **Dashboard Web leve** (fila, cota diária, circuit breaker, BI, pós-venda, DLQ com replay e guia MCP) |
| `/_sidecar/mcp` | `GET` / `POST` | **Servidor MCP nativo** (Streamable HTTP JSON-RPC 2.0 com 27 tools e 3 resources) |
| `/v3/*` ou `/Api/v3/*` | `ALL` | Proxy transparente com OAuth2 automático, fila `2.5 req/s`, retry `429/401` e cache de `GET` |
| `/_sidecar/health` | `GET` | Status, modo (`sandbox`/`live`) e uptime |
| `/_sidecar/metrics` | `GET` | Métricas JSON (ou Prometheus com `?format=prometheus`) |
| `/_sidecar/oauth/authorize` | `GET` | Inicia fluxo OAuth 2.0 Authorization Code |
| `/_sidecar/oauth/callback` | `GET` | Recebe `code`, troca por tokens via Basic Auth e persiste com segurança |
| `/_sidecar/oauth/status` | `GET` | Estado atual do token por tenant (sem expor segredos) |
| `/_sidecar/webhooks/bling` | `POST` | Receptor oficial Bling (`X-Bling-Signature-256`, ACK `<20ms`, dedup, sync, fan-out e DLQ) |
| `/_sidecar/webhooks/olist` | `POST` | Receptor Olist ERP / Tiny (ACK HTTP `200`, token opcional `OLIST_WEBHOOK_TOKEN`, sync e fan-out) |
| `/_sidecar/webhooks/mercadopago` | `POST` | Receptor Mercado Pago (validação HMAC `x-signature` + hidratação `/v1/payments/{id}` + conciliação) |
| `/_sidecar/mercadopago/reconciliation` | `GET` | Conciliação financeira automática ERP × Mercado Pago (`vw_payment_reconciliation`) |
| `/_sidecar/mercadopago/pix` | `POST` | Gera cobrança PIX com `X-Idempotency-Key` automático vinculada ao pedido ERP |
| `/_sidecar/mercadopago/preferences` | `POST` | Gera link Checkout Pro (`/checkout/preferences`) |
| `/_sidecar/mercadopago/payments/:id/refund` | `POST` | Reembolso total ou parcial com `X-Idempotency-Key` |
| `/_sidecar/webhooks/mercadolivre` | `POST` | Receptor Mercado Livre (ACK HTTP `200` `<20ms` cumprindo SLA `<500ms` + hidratação assíncrona) |
| `/_sidecar/mercadolivre/oauth/authorize` | `GET` | Inicia OAuth 2.0 + PKCE `S256` (`offline_access`) para conta Mercado Livre |
| `/_sidecar/mercadolivre/oauth/callback` | `GET` | Callback OAuth 2.0 ML (troca `code` + `code_verifier`, mapeia `user_id -> tenantId`) |
| `/_sidecar/mercadolivre/stock-drift` | `GET` | Auditoria ERP × Mercado Livre (`vw_ml_stock_drift`: `OVERSELL_RISK`, `PRICE_MISMATCH`, `IN_SYNC`) |
| `/_sidecar/mercadolivre/sync-stock` | `POST` | Ajusta `available_quantity` no ML (`PUT /items/{id}`) com base no saldo real do ERP |
| `/_sidecar/mercadolivre/questions` | `GET` | Perguntas pré-venda enriquecidas com estoque e preço reais do ERP |
| `/_sidecar/mercadolivre/questions/:id/answer` | `POST` | Responde pergunta de comprador no ML (`POST /answers`) |
| `/_sidecar/mercadolivre/missed-feeds` | `POST` | Recupera notificações perdidas via `GET /missed_feeds?app_id=...` |
| `/_sidecar/webhooks/evolution` | `POST` | Receptor Evolution API v2 (`MESSAGES_UPSERT` com fix `@lid → remoteJidAlt`, dedup e auto-resposta pós-venda) |
| `/_sidecar/evolution/notify-order` | `POST` | Dispara atualização de pedido (status, rastreio, NF-e) no WhatsApp com deduplicação e delay anti-ban |
| `/_sidecar/evolution/send-pix` | `POST` | Gera PIX Mercado Pago idempotente e envia o código Copia e Cola no WhatsApp do cliente |
| `/_sidecar/evolution/send-text` / `send-media` | `POST` | Envia texto ou mídia/DANFE via Evolution API v2 (`apikey`, normalização DDI `55`, fila anti-ban) |
| `/_sidecar/evolution/check-numbers` | `POST` | Valida números registrados no WhatsApp (`POST /chat/whatsappNumbers/{instance}`) |
| `/_sidecar/evolution/webhook/configure` | `POST` | Provisiona webhook na instância Evolution API (`POST /webhook/set/{instance}`) com header secreto |
| `/_sidecar/rtc/status` | `GET` | Status da ponte opcional com as calculadoras da Receita Federal (RTC) |
| `/_sidecar/rtc/audit-catalog` | `GET` | Auditoria fiscal de NCM do catálogo espelhado (0 chamadas na API do ERP) |
| `/_sidecar/rtc/simulate` | `POST` | Simulação CBS/IBS/IS (Regime Regular ou Simples Nacional) por pedido ou itens |
| `/_sidecar/rtc/base-unificada` | `POST` | Base de cálculo unificada NF-e (55) / NFC-e (65) com regras de vigência 2026/2027 |
| `/_sidecar/rtc/validate-xml` | `POST` | Validação de XML contra XSD oficial da RFB (requer `RTC_REGULAR_URL`) |
| `/_sidecar/rtc/danfse` | `POST` | Geração de PDF DANFSe via serviço Go oficial da RFB (requer `RTC_DANFSE_URL`) |
| `/_sidecar/webhooks/dlq` | `GET` | Lista entregas de fan-out que falharam (Dead-Letter Queue) |
| `/_sidecar/webhooks/dlq/:id/replay` | `POST` | Reenvia um evento específico da DLQ |
| `/_sidecar/sync/run` | `POST` | Dispara sincronização incremental para o espelho SQL local |
| `/_sidecar/sync/status` | `GET` | Última execução e contagens sincronizadas |
| `/_sidecar/bi/summary` | `GET` | KPIs prontos (faturamento, pedidos, estoque baixo, top produtos) |
| `/_sidecar/bi/sales-daily` | `GET` | Série diária de vendas (`vw_sales_daily`) |
| `/_sidecar/bi/cashflow` | `GET` | Fluxo de caixa diário a partir de Contas a Pagar e a Receber (`vw_cashflow_daily`) |
| `/_sidecar/bi/low-stock` | `GET` | Produtos abaixo do limite de estoque (`vw_low_stock_products`) |
| `/_sidecar/bi/orders` | `GET` | Busca de pedidos no espelho SQL sem consumir cota da API |
| `/_sidecar/assist/order-status` | `GET` | Endpoint sanitizado para pós-venda (WhatsApp/Evolution/n8n/IA) |
| `/_sidecar/assist/product-stock` | `GET` | Consulta rápida de preço e estoque para bots e agentes |
| `/_sidecar/sandbox/emit-webhook` | `POST` | *(Somente `sandbox`)* Dispara webhook assinado localmente para testes |

> **Multi-tenant:** passe o cabeçalho `X-Tenant-Id: loja-a` para isolar fila de rate limit, cota diária, tokens OAuth2, cache e espelho SQL por conta Bling.

---

## Uso como Biblioteca TypeScript/Node (`npm install erp-sidecar`)

Além de rodar como container/sidecar standalone, você pode embutir o motor do **ERP Sidecar** (proxy, lock de OAuth2, rate limiter, webhook verifier e presets) diretamente no seu backend Node.js / Hono / Express / Fastify:

```ts
import {
  createSidecarApp,
  loadConfig,
  verifyBlingWebhookSignature,
  blingV3Preset,
} from "erp-sidecar";

const config = loadConfig(process.env, {
  gatewayMode: "sandbox", // ou "live"
  rateLimitRps: blingV3Preset.rateLimits.recommendedSafeRps,
});

const sidecar = createSidecarApp(config);

// Chamada protegida por OAuth2 lock + fila 2.5 req/s + cache GET
const res = await sidecar.proxy.forward({
  tenantId: "loja-principal",
  method: "GET",
  pathWithQuery: "/produtos?pagina=1&limite=50",
});

console.log(res.status, res.cacheStatus);
```

---

## PostgreSQL / Supabase Nativo

Por padrão o ERP Sidecar usa **SQLite embutido (`node:sqlite`)** sem precisar configurar banco externo. Para produção multi-instância, Power BI/Metabase ou **Supabase**, basta informar `DATABASE_URL` no `.env`:

```env
STORAGE_DRIVER=postgres
DATABASE_URL=postgresql://postgres.<ref>:<senha>@aws-0-sa-east-1.pooler.supabase.com:6543/postgres
```

- Compatível com **Supabase Transaction Pooler (Supavisor porta 6543)** e detecção automática de SSL.
- Cria automaticamente tabelas (`TIMESTAMPTZ`, `NUMERIC(14,2)`, `JSONB`, índices parciais — incluindo `sync_accounts_payable` e `sync_accounts_receivable`) e views BI (`vw_sales_daily`, `vw_cashflow_daily`, `vw_low_stock_products`, `vw_order_fulfillment`) no startup.
- Para aplicar também hardening de **Row-Level Security (RLS)** no Supabase, rode [integrations/sql/postgres-supabase-schema.sql](./integrations/sql/postgres-supabase-schema.sql).

---

## Multi-ERP: Bling v3 e Olist ERP v3 (antigo Tiny)

Troque de ERP com uma única variável de ambiente (`ERP_PROVIDER`) ou flag `--provider`:

```bash
# Bling ERP API v3 (padrão)
ERP_PROVIDER=bling-v3 npm run dev:sandbox

# Olist ERP API v3 / antigo Tiny (Keycloak OAuth2 4h/24h, paginação limit/offset, X-RateLimit-*)
ERP_PROVIDER=olist-v3 npm run dev:olist
```

No modo `olist-v3`, o proxy drop-in aceita `/v3/*` e `/public-api/v3/*`, gerencia automaticamente o OAuth2 via `accounts.tiny.com.br` (credenciais no form body + `scope=openid`), renova o `refresh_token` de 24h com *Single-Flight Lock* e normaliza os dados para as mesmas tabelas SQL/BI, Dashboard e MCP.

---

## Mercado Pago & Conciliação Automática com o ERP

Conecte sua conta do **Mercado Pago** (ou teste imediatamente em modo `sandbox` sem credenciais) configurando `MERCADOPAGO_ACCESS_TOKEN` e `MERCADOPAGO_WEBHOOK_SECRET`:

- **Validação oficial `x-signature` (HMAC-SHA256):** monta o *manifest* exato `id:<data.id_lowercase>;request-id:<x-request-id>;ts:<ts>;`, valida com `timingSafeEqual` e opcionalmente bloqueia replay por idade (`MERCADOPAGO_WEBHOOK_MAX_AGE_SEC`).
- **Idempotência obrigatória (`X-Idempotency-Key`):** enviada automaticamente (UUID v4) em `POST /v1/payments` (PIX) e `/refunds`, evitando cobrança duplicada.
- **Conciliação ERP × Pagamentos (`vw_payment_reconciliation`):** cruza `sync_orders` (Bling ou Olist) com `sync_payments` pelo `external_reference`, classificando cada pedido em `MATCHED_PAID`, `PAYMENT_PENDING`, `AMOUNT_MISMATCH`, `REFUNDED_OR_CHARGEBACK` ou `UNPAID_IN_GATEWAY`, somando valor bruto, taxas do Mercado Pago e valor líquido recebido — disponível via API, **Dashboard `/_sidecar/ui`** e **MCP** (`erp_mp_reconciliation`, `erp_mp_create_pix`, `erp_mp_sync_payments`).

---

## Mercado Livre (OAuth 2.0 + PKCE, Webhooks <500ms, Stock Drift & Perguntas)

Conecte sua conta de vendedor do **Mercado Livre** (ou teste imediatamente em modo `sandbox` sem credenciais) configurando `ML_CLIENT_ID` e `ML_CLIENT_SECRET`:

- **OAuth 2.0 + PKCE (`S256`) + Single-Flight Lock:** gera `code_challenge`/`code_verifier` (RFC 7636) com `scope=offline_access` e protege o `refresh_token` rotativo de uso único (6 meses) contra corridas simultâneas de workers, renovando o `access_token` de 6h automaticamente.
- **Webhooks `<500ms` + `/missed_feeds`:** valida `application_id` e token opcional (`ML_WEBHOOK_TOKEN`), deduplica por `_id`, responde HTTP `200` em `<20ms` e hidrata `/items/*` e `/questions/*` em segundo plano; permite recuperar eventos perdidos via `POST /_sidecar/mercadolivre/missed-feeds`.
- **Prevenção de Oversell (`vw_ml_stock_drift`):** cruza `sync_ml_items` com `sync_products` (Bling ou Olist) pelo SKU (`seller_custom_field` / `SELLER_SKU`), destacando `OVERSELL_RISK`, `UNDERSTOCKED_ON_ML`, `PRICE_MISMATCH` e `SKU_NOT_IN_ERP`, com sincronização em 1 clique (`POST /_sidecar/mercadolivre/sync-stock`).
- **Hub de Perguntas Pré-Venda + MCP:** enriquece perguntas `UNANSWERED` com saldo e preço reais do ERP, permitindo responder via Dashboard `/_sidecar/ui`, API ou MCP (`erp_ml_sync`, `erp_ml_stock_drift`, `erp_ml_unanswered_questions`, `erp_ml_answer_question`).

---

## WhatsApp Transacional & Bot Pós-Venda (Evolution API v2)

Conecte sua instância da **[Evolution API](https://docs.evolutionfoundation.com.br/en/evolution-api)** (ou teste imediatamente em modo `sandbox` sem instância) configurando `EVOLUTION_API_URL`, `EVOLUTION_API_KEY` e `EVOLUTION_INSTANCE`:

- **Resolução nativa de `@lid` → `remoteJidAlt`:** compatível com a migração LID do WhatsApp/Baileys na Evolution API v2, além de bloquear loops `fromMe`, mensagens de grupos (`@g.us`) e duplicatas por `data.key.id`.
- **Autoatendimento Pós-Venda com 0 chamadas no ERP:** quando `EVOLUTION_AUTO_REPLY_ASSIST=true`, mensagens recebidas como `"pedido 10042"`, CPF/CNPJ ou `"estoque cafeteira"` são respondidas automaticamente direto do espelho SQL local (Bling ou Olist).
- **Alertas Proativos Deduplicados & PIX no WhatsApp:** `POST /_sidecar/evolution/notify-order` busca o telefone do cliente em `sync_contacts`, normaliza para DDI `55`, evita spam duplicado por `(orderNumber, eventType)` e aplica fila serializada com delay anti-ban (`EVOLUTION_MIN_DELAY_MS`); `POST /_sidecar/evolution/send-pix` combina Mercado Pago + Evolution API em uma única chamada.
- **Dashboard `/_sidecar/ui` + MCP:** nova aba *WhatsApp (Evolution)* e 4 novas tools MCP (`erp_whatsapp_status`, `erp_whatsapp_send_text`, `erp_whatsapp_notify_order`, `erp_whatsapp_send_pix`).

---

## Reforma Tributária (RTC — Receita Federal, Opcional)

Conecte o `erp-sidecar` via HTTP (sem exigir Java 25 no processo principal) às calculadoras oficiais open source (MIT) da **[Receita Federal](https://github.com/ReceitaFederal)** usando [docker-compose.rtc.yml](./docker-compose.rtc.yml) ou configurando no `.env`:

```env
RTC_REGULAR_URL=http://localhost:8081/api/calculadora
RTC_SIMPLES_URL=http://localhost:8082/api
RTC_DANFSE_URL=http://localhost:8083
```

- **Auditoria de Catálogo (`GET /_sidecar/rtc/audit-catalog`):** valida NCM de todos os produtos sincronizados contra `/dados-abertos/ncm` (0 chamadas na API do ERP).
- **Simulação IBS/CBS (`POST /_sidecar/rtc/simulate`):** monta o payload oficial da LC 214/2025 (respeitando `aliquotasNominais` obrigatório a partir de 2027 e proibido em 2026) para **Regime Regular** e **Simples Nacional**, inclusive direto a partir de um pedido já sincronizado (`orderNumber`).
- **Base Unificada, Validação XML/XSD e DANFSe PDF** disponíveis via API, **Dashboard `/_sidecar/ui`** (aba *Reforma Tributária*) e **MCP** (`erp_rtc_audit_catalog`, `erp_rtc_simulate`, `erp_rtc_status`).

---

## Conta Azul API v2 (`--provider conta-azul-v2`)

Integração completa com a nova **[API v2 da Conta Azul](https://developers.contaazul.com/)** (`https://api-v2.contaazul.com`), incluindo **Sandbox Local embutido** (já que a Conta Azul não oferece sandbox isolado):

- **OAuth 2.0 atualizado (ago–out/2026):** monta a URL SPA `https://login.contaazul.com/#/oauth/authorize?...` preservando os parâmetros após `#/oauth/authorize?`, escopo fixo `openid+profile+aws.cognito.signin.user.admin`, `Authorization: Basic`, Single-Flight Lock para `refresh_token` rotativo (2 anos), leitura de `error_subtype` (`access_revoked`, `invalid_refresh_token`, `invalid_client`) e revogação programática (`DELETE /_sidecar/oauth/revoke` → `DELETE /oauth/connections/{id_empresa}`).
- **Rate Limit & Proxy Transparente `/v1/*`:** pacing seguro de `8 req/s` (abaixo do limite oficial de `10 req/s` e `600 req/min`), suporte a `Retry-After` no formato `429 too_many_requests`, trava preventiva de janela ≤15 dias para NFS-e e ≤365 dias para financeiro.
- **Webhooks oficiais `X-CA-Signature-256` (`POST /_sidecar/webhooks/conta-azul`):** verificação HMAC-SHA256 sobre os bytes brutos (`t.<rawBody>` com chave literal `whsec_*`), suporte a **rotação sem downtime (`dual-v1`, 24h)** via `CONTAAZUL_WEBHOOK_PREVIOUS_SECRET`, anti-replay `±5 min`, descarte limpo de evento de teste (`id_empresa: 0`), roteamento multi-tenant via `id_empresa` (`/v1/pessoas/conta-conectada`), proteção contra entregas fora de ordem (`dados.versao` + `ocorrido_em`) e cálculo automático de status derivado (`PERDIDO`, `RECEBIDO_PARCIAL`, `ATRASADO`).
- **Financeiro síncrono (`201`) & NFS-e fatiada (≤15 dias):** `GET /_sidecar/conta-azul/financial-summary` (contas bancárias + `conciliacoes_pendentes`, contas a receber/pagar e atrasados), `POST /_sidecar/conta-azul/financial-entry` (pós-breaking-change `18/10/2026`, sem protocolo) e `GET /_sidecar/conta-azul/nfse` com fatiamento automático em blocos de 15 dias + MCP (`erp_ca_financial_summary`, `erp_ca_nfse_list`, `erp_ca_revoke_connection`).

---

## Servidor MCP Nativo (Claude Desktop, Claude Code, Codex, Grok Build, OpenBot & Antigravity)

O ERP Sidecar já traz um **servidor MCP (Model Context Protocol) nativo embutido**, tanto via **`stdio`** quanto via **HTTP (`POST /_sidecar/mcp`)**, com **33 ferramentas** seguras contra rate limit (BI/ERP + fluxo de caixa diário `erp_bi_cashflow`, Pós-Venda, Proxy `GET`, Conta Azul Financeiro/NFS-e/Revogação, Reforma Tributária RTC, **API Pix Bacen v2.11.0 Multi-PSP + Split Tributário**, Mercado Pago PIX/Conciliação, Mercado Livre Stock Drift/Perguntas, WhatsApp/Evolution API e ponte OpenBot) e 3 resources.

Configuração JSON via `stdio` (Claude Desktop, Claude Code, Grok Build — antigo Cursor — e Antigravity):
```json
{
  "mcpServers": {
    "erp-sidecar": {
      "command": "npx",
      "args": ["-y", "erp-sidecar", "mcp", "--mode", "sandbox"]
    }
  }
}
```

Configuração **Codex CLI** (`~/.codex/config.toml` ou `npx -y erp-sidecar codex-config`):
```bash
codex mcp add erp-sidecar -- npx -y erp-sidecar mcp --provider bling-v3 --mode sandbox
```
```toml
[mcp_servers.erp-sidecar]
command = "npx"
args = ["-y", "erp-sidecar", "mcp", "--provider", "bling-v3", "--mode", "sandbox"]
```
Veja o guia completo (incluindo Streamable HTTP com `bearer_token_env_var` e Agent Skill) em [integrations/codex/README.md](./integrations/codex/README.md).

---

## API Pix Padrão Banco Central (`bacen/pix-api v2.11.0`) — Multi-PSP, mTLS & Split Tributário

Conecte qualquer banco/PSP brasileiro compatível com a **[API Pix do Banco Central](https://github.com/bacen/pix-api)** (presets prontos para **Efí Bank**, **Banco Inter**, **Banco do Brasil**, **Sicoob**, **Itaú** e **Genérico Bacen**, além de **Sandbox local completo** sem certificado):

- **Terminação mTLS + OAuth2 `client_credentials` com Single-Flight Lock:** resolve a dor de chamar APIs Pix mTLS a partir de n8n, serverless ou agentes MCP. Suporta certificados `.pem` ou `.p12`/`.pfx` (arquivo ou base64 em memória), sempre com `rejectUnauthorized: true`, e o `erp-sidecar doctor` inspeciona automaticamente a validade X.509 do certificado (avisa com `<30 dias`).
- **Conformidade `v2.11.0` + Split Tributário conectado ao módulo RTC:** emite cobranças imediatas (`POST /_sidecar/pix/cob` → `PUT /cob/{txid}`) e com vencimento (`POST /_sidecar/pix/cobv` → `PUT /cobv/{txid}`), gera **BR Code EMVCo com CRC16-CCITT**, aceita **CNPJ alfanumérico** (IN RFB nº 2229/2024), calcula automaticamente `tributo.cbs` + `tributo.ibs` + `valorLiquidoEstimado` via `RtcBridgeService` (`autoTaxSplit: true`) e processa erros **RFC 7807**.
- **Webhooks & Conciliação Unificada:** recebe `POST /_sidecar/webhooks/pix` (e `/_sidecar/webhooks/pix/pix`), tratando `pix[]`, `WebhookCob` (`cobs[]`) e `WebhookCobV` (`cobsv[]` incluindo `CONCLUIDA_POR_OUTRO_ARRANJO`), deduplicando por `endToEndId`, gravando em `pix_charges` + `sync_payments` (`vw_payment_reconciliation`) e encaminhando eventos para o **OpenBot** + 4 tools MCP (`erp_pix_status`, `erp_pix_create_cob`, `erp_pix_create_cobv`, `erp_pix_refund`).

---

## Integração Nativa com OpenBot (MCP, Agent Skill & Webhook Routines)

O ERP Sidecar integra-se ao **[OpenBot](https://github.com/openbot-hub/openbot)** por meio de protocolos abertos (sem acoplamento de licença):

- **MCP (`stdio` ou Streamable HTTP `/_sidecar/mcp`) + CLI `openbot-config`:** rode `npx -y erp-sidecar openbot-config` (ou `--json`) para gerar a configuração pronta para o OpenBot.
- **Agent Skill compartilhada (`SKILL.md`):** copie [integrations/openbot/skills/erp-sidecar/SKILL.md](./integrations/openbot/skills/erp-sidecar/SKILL.md) para `~/.agents/skills/erp-sidecar/SKILL.md` — lida automaticamente por todos os provedores suportados no OpenBot.
- **Webhook Routines assinadas (`X-OpenBot-Signature`):** encaminha automaticamente webhooks validados do ERP (`erp.stock.updated`, `erp.order.created`, `erp.parcela.atualizada`) e digests operacionais zero-quota (`POST /_sidecar/openbot/dispatch-digest`, `erp_openbot_trigger_routine`) usando HMAC-SHA256 sobre `<timestamp>.<deliveryId>.<body>`, com suporte a Standard Webhooks (`webhook-signature`), retry idempotente em `429`/`503`/`504` (mantendo o mesmo `deliveryId` e payload exato) e filtros JSON Pointer (`/alertKind`, `/severity`, `/provider`).
- **Aba OpenBot no Console `/_sidecar/ui` + Guia Completo:** veja [integrations/openbot/README.md](./integrations/openbot/README.md) e [integrations/openbot/plugin.template.json](./integrations/openbot/plugin.template.json).

---

## Integrações Prontas (`integrations/`)

- **Codex CLI (`~/.codex/config.toml` & `codex mcp add`):** [integrations/codex/README.md](./integrations/codex/README.md)
- **OpenBot (MCP, Agent Skill `SKILL.md` & Plugin Template):** [integrations/openbot/README.md](./integrations/openbot/README.md)
- **n8n + WhatsApp (Evolution API):**
  - Consulta reativa de pedidos: [integrations/n8n/bling-sidecar-order-tracking.workflow.json](./integrations/n8n/bling-sidecar-order-tracking.workflow.json)
  - Alertas proativos de atualização de pedido: [integrations/n8n/evolution-proactive-order-alerts.workflow.json](./integrations/n8n/evolution-proactive-order-alerts.workflow.json)
- **PostgreSQL / Supabase / Power BI / Metabase:** [integrations/sql/postgres-supabase-schema.sql](./integrations/sql/postgres-supabase-schema.sql)
- **Agentes de IA / MCP Tool Schemas:** [integrations/mcp/tool-definitions.json](./integrations/mcp/tool-definitions.json)

---

## Contribuindo

Contribuições são muito bem-vindas! Veja [CONTRIBUTING.md](./CONTRIBUTING.md) para rodar testes, conhecer a arquitetura e escolher uma issue (novas entidades de sync, views de BI, adaptadores Postgres/Redis, templates n8n ou suporte a novos ERPs).

## Licença

Distribuído sob a licença **MIT**. Consulte [LICENSE](./LICENSE) e [NOTICE.md](./NOTICE.md).
