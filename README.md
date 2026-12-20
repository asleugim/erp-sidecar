# ERP Sidecar

**Proxy Inteligente, Lock de OAuth 2.0, Rate Limiter, Webhook Fan-Out, Sync SQL/BI e Sandbox Local para a API v3 do Bling ERP — tudo em um único serviço open source (MIT).**

> ### Aviso Legal e de Marca / Legal & Trademark Notice
>
> Este é um projeto **independente, open source (licença MIT) e NÃO OFICIAL**.
>
> A marca **[Bling](https://www.bling.com.br/)** (ERP / sistema de gestão) é de propriedade da **[LWSA S/A](https://www.econodata.com.br/consulta-empresa/02351877001124-lwsa-sa)**, inscrita no **CNPJ sob o nº 02.351.877/0011-24**. O autor e os contribuidores deste repositório **não detêm quaisquer direitos sobre a marca Bling** e não possuem vínculo, afiliação, patrocínio ou endosso da LWSA S/A. Todas as referências ao nome "Bling" têm caráter exclusivamente nominativo para indicar compatibilidade técnica com a API pública oficial documentada em [developer.bling.com.br](https://developer.bling.com.br/). Leia o aviso completo em [NOTICE.md](./NOTICE.md).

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

Requisitos: **Node.js 22.5+** (usa `node:sqlite` nativo, zero compilação C++).

```bash
git clone https://github.com/asleugim/erp-sidecar.git
cd erp-sidecar
npm install

# Sobe o gateway + sandbox local + sync + BI prontos para testar!
npm run dev:sandbox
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
| `/_sidecar/mcp` | `GET` / `POST` | **Servidor MCP nativo** (Streamable HTTP JSON-RPC 2.0 com 9 tools e 3 resources) |
| `/v3/*` ou `/Api/v3/*` | `ALL` | Proxy transparente com OAuth2 automático, fila `2.5 req/s`, retry `429/401` e cache de `GET` |
| `/_sidecar/health` | `GET` | Status, modo (`sandbox`/`live`) e uptime |
| `/_sidecar/metrics` | `GET` | Métricas JSON (ou Prometheus com `?format=prometheus`) |
| `/_sidecar/oauth/authorize` | `GET` | Inicia fluxo OAuth 2.0 Authorization Code |
| `/_sidecar/oauth/callback` | `GET` | Recebe `code`, troca por tokens via Basic Auth e persiste com segurança |
| `/_sidecar/oauth/status` | `GET` | Estado atual do token por tenant (sem expor segredos) |
| `/_sidecar/webhooks/bling` | `POST` | Receptor oficial com validação `X-Bling-Signature-256`, dedup, invalidação de cache, sync e fan-out |
| `/_sidecar/webhooks/dlq` | `GET` | Lista entregas de fan-out que falharam (Dead-Letter Queue) |
| `/_sidecar/webhooks/dlq/:id/replay` | `POST` | Reenvia um evento específico da DLQ |
| `/_sidecar/sync/run` | `POST` | Dispara sincronização incremental para o espelho SQL local |
| `/_sidecar/sync/status` | `GET` | Última execução e contagens sincronizadas |
| `/_sidecar/bi/summary` | `GET` | KPIs prontos (faturamento, pedidos, estoque baixo, top produtos) |
| `/_sidecar/bi/sales-daily` | `GET` | Série diária de vendas (`vw_sales_daily`) |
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
- Cria automaticamente tabelas (`TIMESTAMPTZ`, `NUMERIC(14,2)`, `JSONB`, índices parciais) e views BI (`vw_sales_daily`, `vw_low_stock_products`, `vw_order_fulfillment`) no startup.
- Para aplicar também hardening de **Row-Level Security (RLS)** no Supabase, rode [integrations/sql/postgres-supabase-schema.sql](./integrations/sql/postgres-supabase-schema.sql).

---

## Servidor MCP Nativo (Claude Desktop, Claude Code, Cursor & Antigravity)

O ERP Sidecar já traz um **servidor MCP (Model Context Protocol) nativo embutido**, tanto via **`stdio`** quanto via **HTTP (`POST /_sidecar/mcp`)**, com 9 ferramentas seguras contra rate limit (`erp_bi_summary`, `erp_sales_daily`, `erp_low_stock_products`, `erp_lookup_order_status`, `erp_lookup_product_stock`, `erp_gateway_metrics`, `erp_sync_now`, `erp_list_webhook_dlq`, `erp_api_get`) e 3 resources.

Configuração via `stdio`:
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

---

## Integrações Prontas (`integrations/`)

- **n8n + WhatsApp (Evolution API):** [integrations/n8n/bling-sidecar-order-tracking.workflow.json](./integrations/n8n/bling-sidecar-order-tracking.workflow.json)
- **PostgreSQL / Supabase / Power BI / Metabase:** [integrations/sql/postgres-supabase-schema.sql](./integrations/sql/postgres-supabase-schema.sql)
- **Agentes de IA / MCP Tool Schemas:** [integrations/mcp/tool-definitions.json](./integrations/mcp/tool-definitions.json)

---

## Contribuindo

Contribuições são muito bem-vindas! Veja [CONTRIBUTING.md](./CONTRIBUTING.md) para rodar testes, conhecer a arquitetura e escolher uma issue (novas entidades de sync, views de BI, adaptadores Postgres/Redis, templates n8n ou suporte a novos ERPs).

## Licença

Distribuído sob a licença **MIT**. Consulte [LICENSE](./LICENSE) e [NOTICE.md](./NOTICE.md).
