# ERP Sidecar

**Gateway inteligente Multi-ERP, terminação mTLS para API Pix do Banco Central (`v2.11.0`), gerenciador OAuth 2.0 (+ PKCE) com Single-Flight Lock, espelho SQL/BI zero-cota e servidor MCP nativo (46 tools) para a infraestrutura de comércio, finanças e compliance fiscal no Brasil.**

[![CI](https://github.com/asleugim/erp-sidecar/actions/workflows/ci.yml/badge.svg)](https://github.com/asleugim/erp-sidecar/actions/workflows/ci.yml)
[![CodeQL](https://github.com/asleugim/erp-sidecar/actions/workflows/codeql.yml/badge.svg)](https://github.com/asleugim/erp-sidecar/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/asleugim/erp-sidecar/badge)](https://scorecard.dev/viewer/?uri=github.com/asleugim/erp-sidecar)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18484/badge)](https://www.bestpractices.dev/projects/18484)
[![Socket Security](https://socket.dev/api/badge/npm/package/erp-sidecar)](https://socket.dev/npm/package/erp-sidecar)

[![npm version](https://img.shields.io/npm/v/erp-sidecar.svg)](https://www.npmjs.com/package/erp-sidecar)
[![npm downloads](https://img.shields.io/npm/dm/erp-sidecar.svg)](https://www.npmjs.com/package/erp-sidecar)
[![Docker GHCR](https://img.shields.io/badge/docker-ghcr.io%2Fasleugim%2Ferp--sidecar-2496ED?logo=docker&logoColor=white)](https://github.com/asleugim/erp-sidecar/pkgs/container/erp-sidecar)
[![Node.js >=22.5](https://img.shields.io/badge/node-%3E%3D22.5-brightgreen.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![GitHub Sponsors](https://img.shields.io/badge/Sponsor-%E2%9D%A4-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/asleugim)

[![MCP Server](https://img.shields.io/badge/MCP-44%20Tools%20%7C%20stdio%20%2B%20HTTP-818cf8.svg)](#servidor-mcp-nativo)
[![Official MCP Registry](https://img.shields.io/badge/Official%20MCP%20Registry-active-10b981.svg)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.asleugim%2Ferp-sidecar)
[![Glama MCP Server](https://glama.ai/mcp/servers/asleugim/erp-sidecar/badges/score.svg)](https://glama.ai/mcp/servers/asleugim/erp-sidecar)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-asleugim-erp-sidecar-7f63dcc7/badge.svg)](https://www.tensorblock.co/mcp/servers/github-asleugim-erp-sidecar-7f63dcc7)

> **Idioma / Language:** **Português (Brasil)** · [English Documentation (`README.en.md`)](./README.en.md)

---

## Visão Geral

Integrar ERPs, bancos, marketplaces e regras fiscais brasileiras em produção costuma quebrar assim que mais de um sistema (e-commerce, n8n, BI, CRM, bot de WhatsApp ou agentes de IA) acessa a mesma conta:

- **Limites rígidos e bloqueios de IP:** Bling v3 impõe `3 req/s`, `120.000 req/dia` e janela máxima de 1 ano em filtros; Conta Azul v2 impõe janelas de `<= 15 dias` em NFS-e; picos de `429` ou `>20 req/min` em `/oauth/token` resultam em bloqueio de IP.
- **Corridas de Refresh Token (`invalid_grant`):** Bling, Olist/Tiny, Conta Azul e Mercado Livre utilizam `refresh_token` rotativo de uso único. Dois workers renovando simultaneamente invalidam a sessão um do outro.
- **Terminação mTLS para Pix padrão Bacen:** a API Pix oficial (`bacen/pix-api`) exige mTLS (`.p12`/`.pem`) + OAuth 2.0 `client_credentials`, inviabilizando chamadas diretas a partir de n8n Cloud, serverless ou agentes MCP.
- **Timeouts agressivos em Webhooks:** Bling desativa webhooks acima de `5s` e o Mercado Livre exige resposta em `< 500ms`.
- **Cota consumida por leituras repetitivas:** dashboards, atendimento pós-venda e agentes de IA não deveriam gastar chamadas upstream do ERP para consultar pedidos, saldo ou fluxo de caixa.

O **ERP Sidecar** posiciona-se como uma camada única, leve e *drop-in* (Node.js 22.5+ com `node:sqlite` nativo ou PostgreSQL/Supabase) que centraliza **proxy autenticado, fila por tenant, cache invalidado por webhook, espelho SQL/BI, terminação mTLS Pix, ponte fiscal RTC, Console Web (`/_sidecar/ui`) e servidor MCP nativo**.

<p align="center">
  <img src="./docs/assets/erp-sidecar-demo.gif" alt="ERP Sidecar Console /_sidecar/ui rodando em modo sandbox: Visão Geral BI, Inspetor de Proxy, Paleta Ctrl+K, Conta Azul v2, Mercado Livre Stock Drift, WhatsApp Evolution API, Reforma Tributária IBS/CBS e Servidor MCP" width="100%" />
</p>

<details>
  <summary>Ver capturas em alta resolução do Console Web (<code>/_sidecar/ui</code>)</summary>
  <br />
  <p><strong>1. Visão Geral &amp; BI Local — Telemetria, Faturamento SVG, Pedidos Sincronizados &amp; Inspetor de Proxy</strong></p>
  <img src="./docs/assets/01-overview.png" alt="Visão Geral BI e Inspetor de Proxy ao Vivo" width="100%" />
  <p><strong>2. Conta Azul API v2 — Contas Bancárias (<code>conciliacoes_pendentes</code>), Lançamento Síncrono (<code>201</code>) &amp; NFS-e (≤15d)</strong></p>
  <img src="./docs/assets/05-conta-azul.png" alt="Conta Azul API v2 Financeiro e NFS-e" width="100%" />
  <p><strong>3. Mercado Livre — Detecção de Stock &amp; Price Drift (<code>OVERSELL_RISK</code>) + Perguntas Pré-Venda</strong></p>
  <img src="./docs/assets/02-mercado-livre.png" alt="Mercado Livre Stock Drift e Perguntas Pré-Venda" width="100%" />
  <p><strong>4. WhatsApp (Evolution API v2) — Pós-Venda Zero-Cota com Resolução <code>@lid</code> → <code>remoteJidAlt</code></strong></p>
  <img src="./docs/assets/03-evolution-whatsapp.png" alt="WhatsApp Evolution API Bot @lid e Histórico" width="100%" />
  <p><strong>5. Reforma Tributária (RTC — LC 214/2025) — Auditoria Fiscal NCM &amp; Simulador IBS/CBS</strong></p>
  <img src="./docs/assets/04-reforma-tributaria.png" alt="Reforma Tributária Auditoria NCM e Simulador IBS/CBS" width="100%" />
  <p><strong>6. Servidor MCP Nativo — Catálogo Pesquisável de Ferramentas (<code>stdio</code> + <code>Streamable HTTP</code>)</strong></p>
  <img src="./docs/assets/06-mcp-tools.png" alt="Servidor MCP Nativo" width="100%" />
</details>

---

## Início Rápido (em 60 segundos — sem contas externas)

O projeto traz **sandboxes locais completos embutidos** para todos os provedores (Bling v3, Olist/Tiny v3, Conta Azul v2, Bacen Pix v2.11.0, Mercado Pago, Mercado Livre, Evolution API, RFB RTC, OpenBot e agentes.chat).

### 1. Instantâneo via `npx` (Node.js `>= 22.5`)

```bash
# Bling ERP v3 Sandbox (padrão) — abre Console em http://localhost:8080/_sidecar/ui
npx -y erp-sidecar start --mode sandbox

# Olist ERP v3 (antigo Tiny) ou Conta Azul API v2
npx -y erp-sidecar start --provider olist-v3 --mode sandbox
npx -y erp-sidecar start --provider conta-azul-v2 --mode sandbox

# Diagnóstico de ambiente, banco, segurança, OAuth2 e certificado mTLS Pix
npx -y erp-sidecar doctor --mode sandbox
```

### 2. Docker (GHCR — `linux/amd64` e `linux/arm64`)

```bash
docker run -p 8080:8080 -e GATEWAY_MODE=sandbox ghcr.io/asleugim/erp-sidecar:latest
```

Para subir também as calculadoras oficiais da Reforma Tributária (Receita Federal), use [`docker-compose.rtc.yml`](./docker-compose.rtc.yml).

### 3. Biblioteca TypeScript / Node.js Embutida

```ts
import { createSidecarApp, loadConfig, blingV3Preset } from "erp-sidecar";

const config = loadConfig(process.env, {
  erpProvider: "bling-v3", // "olist-v3" | "conta-azul-v2"
  gatewayMode: "sandbox",  // ou "live"
  rateLimitRps: blingV3Preset.rateLimits.recommendedSafeRps,
});

const sidecar = createSidecarApp(config);
await sidecar.init();

const res = await sidecar.proxy.forward({
  tenantId: "loja-sp",
  method: "GET",
  pathWithQuery: "/produtos?pagina=1&limite=50",
});
```

---

## Arquitetura

```text
  [Apps / SDKs]   [n8n / BI]   [Claude / Codex / Grok Build / OpenBot]   [Webhooks Externos]
        │              │                         │                                │
        ▼              ▼                         ▼                                ▼
  /v3/* & /v1/*   /_sidecar/bi/*          /_sidecar/mcp                 /_sidecar/webhooks/*
        └──────────────┴─────────────────────────┴────────────────────────────────┘
                                                 ▼
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                                    ERP SIDECAR (MIT)                                     │
│                                                                                          │
│  Core Gateway        • OAuth 2.0 (+ PKCE S256) Single-Flight Lock + AES-256-GCM em disco │
│                      • Fila FIFO por Tenant + Cache GET (invalidação via Webhook)        │
│                      • Circuit Breaker Anti-Ban + Validador de Datas + Homologação 5x    │
│                                                                                          │
│  Multi-ERP Presets   • Bling ERP v3 · Olist ERP v3 (antigo Tiny) · Conta Azul API v2     │
│                                                                                          │
│  Pagamentos & Fiscal • API Pix Bacen v2.11.0 (mTLS nativo, 13 PSPs, Pix Automático)  │
│                      • Mercado Pago (HMAC x-signature, PIX idempotente, conciliação)     │
│                      • Reforma Tributária RFB RTC (NCM, IBS/CBS 2026–2027, XSD, DANFSe)  │
│                                                                                          │
│  Canais & Automação  • Mercado Livre (PKCE, <500ms webhooks, vw_ml_stock_drift, Q&A)     │
│                      • Evolution API v2 (WhatsApp @lid->PN, anti-ban, bot pós-venda)     │
│                      • OpenBot Bridge (X-OpenBot-Signature HMAC, digests, Agent Skill)   │
│                      • agentes.chat Bridge (Routine Hooks ADR 0106, Custom MCP ADR 0186) │
│                                                                                          │
│  Espelho SQL & UI    • node:sqlite embutido OU PostgreSQL / Supabase (Supavisor + RLS)   │
│                      • Console Web zero-CDN (/_sidecar/ui) + Métricas Prometheus         │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## Módulos e Rotas Principais

| Módulo | Capacidades de Produção | Principais Endpoints |
| :--- | :--- | :--- |
| **Multi-ERP Proxy & OAuth2** | Proxy drop-in (`/v3/*`, `/v1/*`, `/Api/v3/*`, `/public-api/v3/*`) para **Bling v3**, **Olist/Tiny v3** e **Conta Azul v2**; Single-Flight refresh lock; fila `2.5 req/s` / `8 req/s`; homologação 5 passos Bling (`x-bling-homologacao`) | `/v3/*`, `/v1/*`, `/_sidecar/oauth/authorize`, `/_sidecar/oauth/revoke` |
| **Conta Azul API v2** | OAuth SPA (`#/oauth/authorize`), webhooks `X-CA-Signature-256` (bytes brutos + rotação `dual-v1` 24h + anti-replay `±5m`), resumo financeiro (`conciliacoes_pendentes`), lançamento síncrono `201` e NFS-e fatiada (`<= 15d`) | `/_sidecar/webhooks/conta-azul`, `/_sidecar/conta-azul/financial-summary`, `/_sidecar/conta-azul/nfse` |
| **API Pix Bacen (`v2.11.0`)** | Proxy multi-PSP (13 presets: `generic-bacen`, `efi`, `inter`, `bb`, `sicoob`, `itau`, `sicredi`, `bradesco`, `santander`, `btg`, `c6`, `pagbank`, `cora`) com mTLS nativo (`node:https`), OAuth2 lock, erros RFC 7807, BR Code EMVCo (CRC16-CCITT), **CNPJ alfanumérico** (IN RFB 2229/2024), **Split Tributário (`cob.tributo` via RTC)**, **Pix Automático** (`/rec`, `/solicrec`, `/cobr`, `/locrec`), lotes `/lotecobv`, alertas **MED** (`finalidadeMED`) e webhooks `pix[]`/`cobs[]`/`cobsv[]`/`recs[]`/`cobsr[]` | `/_sidecar/pix/cob`, `/_sidecar/pix/cobv`, `/_sidecar/pix/rec`, `/_sidecar/pix/cobr`, `/_sidecar/pix/lotecobv`, `/_sidecar/pix/med`, `/_sidecar/webhooks/pix` |
| **Espelho SQL / BI (Zero-Cota)** | Sync incremental (`dataAlteracaoInicial` com fatiamento `<= 360d`), Contas a Pagar/Receber (`vw_cashflow_daily`), Vendas Diárias (`vw_sales_daily`), Estoque Baixo e Conciliação (`vw_payment_reconciliation`) em **SQLite** ou **PostgreSQL / Supabase (RLS)** | `/_sidecar/sync/run`, `/_sidecar/bi/summary`, `/_sidecar/bi/cashflow`, `/_sidecar/bi/low-stock` |
| **Reforma Tributária (RFB RTC)** | Ponte HTTP opcional para calculadoras MIT da Receita Federal (`github.com/ReceitaFederal`): auditoria NCM do catálogo, simulação IBS/CBS (`2026` transição vs `>= 2027` alíquotas nominais), Base Unificada, validação XML/XSD e DANFSe PDF | `/_sidecar/rtc/audit-catalog`, `/_sidecar/rtc/simulate`, `/_sidecar/rtc/danfse` |
| **Mercado Pago** | Verificação HMAC `x-signature` (manifest oficial), PIX e estornos com `X-Idempotency-Key` automático, retry `429 Retry-After` e conciliação ERP × Gateway | `/_sidecar/webhooks/mercadopago`, `/_sidecar/mercadopago/reconciliation`, `/_sidecar/mercadopago/pix` |
| **Mercado Livre** | OAuth 2.0 + PKCE `S256`, webhooks `< 500ms` + `/missed_feeds`, prevenção de oversell (`vw_ml_stock_drift`) com sync 1-clique `ERP -> ML` e hub de perguntas pré-venda enriquecidas com estoque real | `/_sidecar/webhooks/mercadolivre`, `/_sidecar/mercadolivre/stock-drift`, `/_sidecar/mercadolivre/questions` |
| **Evolution API v2 (WhatsApp)** | Resolução `@lid -> remoteJidAlt`, normalização DDI `55`, fila anti-ban (`EVOLUTION_MIN_DELAY_MS`), alertas deduplicados de pedido, cobrança PIX via WhatsApp e bot pós-venda zero-cota | `/_sidecar/webhooks/evolution`, `/_sidecar/evolution/notify-order`, `/_sidecar/evolution/send-pix` |
| **OpenBot Bridge** | Encaminhamento assinado de Webhook Routines (`X-OpenBot-Signature` HMAC-SHA256 & Standard Webhooks), retry idempotente em `429`/`503`/`504`, digests operacionais filtráveis por JSON Pointer e Agent Skill compartilhada | `/_sidecar/openbot/status`, `/_sidecar/openbot/config`, `/_sidecar/openbot/dispatch-digest` |
| **agentes.chat Bridge** | Routine Hooks (ADR 0106: `Idempotency-Key` 24h, `X-Event-Type`/`X-Event-Key`, `groupBy` por `tenantId`/`groupKey`, `X-Agentes-Signature` HMAC-SHA256 opcional, limite 256 KiB), Custom MCP Connector (ADR 0186) com mapa de aprovações e importação de `SKILL.md` por URL | `/_sidecar/agentes-chat/status`, `/_sidecar/agentes-chat/config`, `/_sidecar/agentes-chat/digest` |
| **Governança IA & LGPD** | **MCP Prompts** (4 playbooks), **Human-in-the-Loop Write Approval Gate** (SHA-256, uso único, TTL, threshold R$), anonimização **LGPD DSAR** preservando views BI, poda por retenção TTL e mascaramento **PII no MCP** (`SIDECAR_MCP_MASK_PII=true`) | `/_sidecar/mcp/approvals`, `/_sidecar/privacy/anonymize`, `/_sidecar/privacy/prune`, `/_sidecar/privacy/audit` |
| **Observabilidade & CLI** | Console Web offline (`/_sidecar/ui`, paleta `Ctrl+K`, tema claro/escuro), `doctor` com inspeção X.509 mTLS, métricas JSON/Prometheus e replay de Dead-Letter Queue (DLQ) | `/_sidecar/ui`, `/_sidecar/metrics?format=prometheus`, `/_sidecar/webhooks/dlq` |

---

## Comandos CLI

| Comando | Descrição |
| :--- | :--- |
| `erp-sidecar start` | Sobe o gateway HTTP, proxy ERP, Webhooks, Console Web (`/_sidecar/ui`) e MCP Streamable HTTP (`/_sidecar/mcp`) |
| `erp-sidecar mcp` | Inicia o servidor MCP nativo sobre `stdio` (46 tools + 3 resources + 4 prompts) |
| `erp-sidecar doctor` | Diagnóstico não-destrutivo de config, segurança, banco, validade OAuth2 e expiração de certificado mTLS (suporta `--json` e `--tenant`) |
| `erp-sidecar privacy prune` | Remove webhooks, mensagens WhatsApp e entregas OpenBot/agentes.chat expirados conforme TTL LGPD (`--dry-run`, `--tenant`, `--json`) |
| `erp-sidecar sync` | Executa sincronização incremental ou completa para SQLite / PostgreSQL |
| `erp-sidecar homologate` | Executa a cadeia oficial de 5 passos do Bling v3 (`GET -> POST -> PUT -> PATCH -> DELETE`) |
| `erp-sidecar openbot-config` | Imprime configuração pronta para OpenBot (MCP `stdio`/HTTP, Agent Skill e filtros de Webhook Routine; suporta `--json`) |
| `erp-sidecar agentes-chat-config` | Imprime configuração pronta para agentes.chat (Custom MCP Connector ADR 0186, política de aprovações, URL do `SKILL.md` e Routine Hooks ADR 0106; suporta `--json`) |
| `erp-sidecar codex-config` | Imprime configuração pronta para Codex CLI (`~/.codex/config.toml` e `codex mcp add`; suporta `--json`) |

---

## Servidor MCP Nativo

O ERP Sidecar embute um servidor **Model Context Protocol (MCP)** completo em **`stdio`** e **Streamable HTTP (`POST /_sidecar/mcp`)**, registrado no **[Official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.asleugim%2Ferp-sidecar)**, com **46 ferramentas** projetadas para priorizar consultas no espelho SQL local (zero consumo de cota upstream), **3 resources**, **4 MCP Prompts** (`prompts/list`, `prompts/get`), **Human-in-the-Loop Write Approval Gate** (`SIDECAR_MCP_REQUIRE_APPROVAL_FOR_WRITES=true`) e **mascaramento de PII** (`SIDECAR_MCP_MASK_PII=true`).

Compatível com **Claude Desktop**, **Claude Code**, **Codex CLI**, **Grok Build** *(antigo Cursor)*, **OpenBot**, **agentes.chat** e **Antigravity**.

Com uma chave de API de um tenant, `tools/list` e `GET /_sidecar/mcp` omitem as ferramentas administrativas `erp_gateway_metrics` e `erp_list_webhook_dlq`. A chave de administrador e o transporte `stdio` continuam exibindo o catálogo completo.

### Claude Desktop, Claude Code, Grok Build e Antigravity (`stdio` JSON)

```json
{
  "mcpServers": {
    "erp-sidecar": {
      "command": "npx",
      "args": ["-y", "erp-sidecar", "mcp", "--provider", "bling-v3", "--mode", "sandbox"]
    }
  }
}
```

### Codex CLI (`~/.codex/config.toml` ou `codex mcp add`)

```bash
codex mcp add erp-sidecar -- npx -y erp-sidecar mcp --provider bling-v3 --mode sandbox
```

```toml
[mcp_servers.erp-sidecar]
command = "npx"
args = ["-y", "erp-sidecar", "mcp", "--provider", "bling-v3", "--mode", "sandbox"]
```

Para Streamable HTTP com autenticação via variável de ambiente (`bearer_token_env_var = "SIDECAR_ADMIN_KEY"`), rode `npx -y erp-sidecar codex-config` ou consulte [integrations/codex/README.md](./integrations/codex/README.md).

### OpenBot (MCP + Agent Skill + Webhook Routines)

- Gere o bundle completo com `npx -y erp-sidecar openbot-config` (ou veja [integrations/openbot/README.md](./integrations/openbot/README.md)).
- Copie a Agent Skill compartilhada [integrations/openbot/skills/erp-sidecar/SKILL.md](./integrations/openbot/skills/erp-sidecar/SKILL.md) para `~/.agents/skills/erp-sidecar/SKILL.md` (lida automaticamente por OpenBot, Codex e demais clientes compatíveis com a especificação Agent Skills).

### agentes.chat (Custom MCP Connector + Skills URL + Routine Hooks)

- Gere o bundle pronto (ADR 0106 + ADR 0186 + matriz de aprovações) com `npx -y erp-sidecar agentes-chat-config` ou consulte [integrations/agentes-chat/README.md](./integrations/agentes-chat/README.md).
- Importe a Skill direto em **Settings → Skills → Import from URL**: `https://raw.githubusercontent.com/asleugim/erp-sidecar/main/integrations/agentes-chat/skills/erp-sidecar/SKILL.md`.

---

## Segurança, Confiabilidade e Supply Chain

- **Modo `live` Fail-Closed:** exige `SIDECAR_ADMIN_KEY` ou chaves por tenant (`SIDECAR_TENANT_KEYS`) e suporta allowlist (`SIDECAR_ALLOWED_TENANTS`), bloqueando acesso cross-tenant e endpoints administrativos (`403`).
- **Segredos protegidos em trânsito e em repouso:** tokens OAuth2 criptografados com **AES-256-GCM + `scrypt`** (`SIDECAR_ENCRYPTION_KEY`); tokens de webhook aceitos **exclusivamente via cabeçalho HTTP** (rejeita `?token=` na URL com `400`); mTLS estrito (`rejectUnauthorized: true`) com redação completa de credenciais em logs e no `doctor`.
- **PostgreSQL / Supabase com RLS:** esquema pronto em [integrations/sql/postgres-supabase-schema.sql](./integrations/sql/postgres-supabase-schema.sql) com `ENABLE ROW LEVEL SECURITY` em todas as 26 tabelas e compatibilidade com Supavisor Transaction Pooler (porta `6543`).
- **Compliance LGPD (Lei nº 13.709/2018):** anonimização determinística DSAR (`POST /_sidecar/privacy/anonymize`, estritamente atrás de `SIDECAR_ADMIN_KEY`), retenção configurável (`erp-sidecar privacy prune`), log de auditoria imutável (apenas digest SHA-256, zero PII) e mascaramento de CPF/CNPJ/e-mail/telefone antes de chegar aos LLMs (`SIDECAR_MCP_MASK_PII=true`).
- **Cadeia de suprimentos verificável:** publicação npm via **OIDC Trusted Publishing + SLSA Provenance** (sem tokens estáticos), artefatos assinados com **Sigstore Cosign**, imagem Docker fixada por digest `sha256`, **CodeQL**, **OpenSSF Scorecard**, **OpenSSF Best Practices**, **Socket Security**, fuzzing baseado em propriedades (`fast-check`) e **84 testes automatizados**.

Para reportar vulnerabilidades com divulgação responsável, consulte [SECURITY.md](./SECURITY.md).

---

## Integrações Prontas (`integrations/`)

- **Codex CLI:** [integrations/codex/README.md](./integrations/codex/README.md) · [config.toml](./integrations/codex/config.toml)
- **OpenBot:** [integrations/openbot/README.md](./integrations/openbot/README.md) · [SKILL.md](./integrations/openbot/skills/erp-sidecar/SKILL.md) · [plugin.template.json](./integrations/openbot/plugin.template.json)
- **agentes.chat:** [integrations/agentes-chat/README.md](./integrations/agentes-chat/README.md) · [SKILL.md](./integrations/agentes-chat/skills/erp-sidecar/SKILL.md) · [connector.template.json](./integrations/agentes-chat/connector.template.json)
- **PostgreSQL / Supabase (RLS + Views BI):** [integrations/sql/postgres-supabase-schema.sql](./integrations/sql/postgres-supabase-schema.sql)
- **n8n + WhatsApp (Evolution API):** [rastreio reativo](./integrations/n8n/bling-sidecar-order-tracking.workflow.json) · [alertas proativos](./integrations/n8n/evolution-proactive-order-alerts.workflow.json)
- **Schemas MCP:** [integrations/mcp/tool-definitions.json](./integrations/mcp/tool-definitions.json)

---

## Governança, Roadmap e Contribuições

Contribuições da comunidade são bem-vindas! Veja o guia completo em [CONTRIBUTING.md](./CONTRIBUTING.md), o [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) e o histórico de versões em [CHANGELOG.md](./CHANGELOG.md).

Áreas abertas para contribuição (veja também as [issues abertas](https://github.com/asleugim/erp-sidecar/issues)):
- **Observabilidade OpenTelemetry ([#32](https://github.com/asleugim/erp-sidecar/issues/32)):** tracing distribuído OTLP/HTTP (`traceparent`), logger JSON correlacionado e redação centralizada de segredos/PII.
- **Novos presets de ERP:** Omie, Sankhya, Totvs/Protheus, ERPNext.
- **Infraestrutura:** adaptadores distribuídos (Redis/Valkey) para rate limit e cache multi-réplica.

### Apoie o Projeto (GitHub Sponsors)

O **ERP Sidecar** é mantido de forma independente e 100% open source (licença MIT). Se ele economiza tempo, evita bloqueios de API ou roda na sua infraestrutura em produção, considere apoiar a manutenção contínua via **[GitHub Sponsors](https://github.com/sponsors/asleugim)**.

---

## Aviso Legal e de Marca

Este é um projeto **independente, gratuito, open source (licença MIT) e NÃO OFICIAL**, sem vínculo, patrocínio, homologação ou endosso das empresas e órgãos abaixo. Todas as menções são estritamente nominativas para fins de interoperabilidade técnica:

- **Bling** ([bling.com.br](https://www.bling.com.br/)) é marca de propriedade da **[LWSA S/A](https://www.econodata.com.br/consulta-empresa/02351877001124-lwsa-sa)** (CNPJ `02.351.877/0011-24`).
- **Olist ERP / Tiny** ([erp.olist.com](https://erp.olist.com/)) é marca de propriedade da **Olist Serviços Digitais LTDA** (CNPJ `18.552.346/0001-68`).
- **Conta Azul** ([contaazul.com](https://contaazul.com/)) é marca de propriedade da **Conta Azul Software Ltda.** (CNPJ `05.206.246/0001-38`), com serviços regulados pela **Contaazul Instituição de Pagamento Ltda.** (CNPJ `47.381.104/0001-57`).
- **Mercado Pago** ([mercadopago.com.br](https://www.mercadopago.com.br/)) é marca de propriedade da **Mercado Pago Instituição de Pagamento Ltda.** (CNPJ `10.573.521/0001-91`).
- **Mercado Livre** ([mercadolivre.com.br](https://www.mercadolivre.com.br/)) é operado no Brasil pela **Ebazar.com.br Ltda.** (CNPJ `03.007.331/0001-41`).
- **Evolution API** ([docs.evolutionfoundation.com.br](https://docs.evolutionfoundation.com.br/)): integração opcional via HTTP (Apache 2.0); **WhatsApp** é marca registrada da Meta Platforms, Inc.
- **Receita Federal do Brasil (RTC — LC 214/2025):** integração opcional via HTTP com as calculadoras MIT em [github.com/ReceitaFederal](https://github.com/ReceitaFederal) (simulações sandbox não substituem validação oficial nem orientação contábil).
- **Banco Central do Brasil (API Pix):** interoperabilidade com a especificação pública OpenAPI 3.0 em [github.com/bacen/pix-api](https://github.com/bacen/pix-api) (Apache 2.0). **Pix** é marca registrada do BCB; o ERP Sidecar não é instituição de pagamento nem PSP.
- **OpenBot** ([github.com/openbot-hub/openbot](https://github.com/openbot-hub/openbot)): interoperabilidade estritamente via protocolos abertos (MCP, Agent Skills e webhooks assinados), sem incorporação de código-fonte.
- **agentes.chat** ([github.com/agentes-chat/agentes-chat](https://github.com/agentes-chat/agentes-chat), AGPL-3.0): interoperabilidade independente estritamente via protocolos abertos (Custom MCP Streamable HTTP ADR 0186, Routine Hooks ADR 0106 e Skills Markdown), sem incorporação de código-fonte AGPL.

Leia a declaração completa em [NOTICE.md](./NOTICE.md) e a licença em [LICENSE](./LICENSE).
