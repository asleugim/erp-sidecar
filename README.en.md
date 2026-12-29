# ERP Sidecar

**Open-source (MIT) multi-ERP smart proxy, Banco Central do Brasil Pix API (`v2.11.0`) mTLS gateway, single-flight OAuth 2.0 (+ PKCE) token manager, zero-quota SQL/BI mirror, and native MCP server (46 tools) for Brazilian commerce, payments, and tax compliance infrastructure.**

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

[![MCP Server](https://img.shields.io/badge/MCP-44%20Tools%20%7C%20stdio%20%2B%20HTTP-818cf8.svg)](#native-mcp-server)
[![Official MCP Registry](https://img.shields.io/badge/Official%20MCP%20Registry-active-10b981.svg)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.asleugim%2Ferp-sidecar)
[![Glama MCP Server](https://glama.ai/mcp/servers/asleugim/erp-sidecar/badges/score.svg)](https://glama.ai/mcp/servers/asleugim/erp-sidecar)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-asleugim-erp-sidecar-7f63dcc7/badge.svg)](https://www.tensorblock.co/mcp/servers/github-asleugim-erp-sidecar-7f63dcc7)

> **Language / Idioma:** **English** · [Documentação em Português (`README.md`)](./README.md)

---

## Overview

Production integrations across Brazilian ERPs, banks, marketplaces, and tax APIs break predictably once more than one service (storefronts, n8n workflows, BI dashboards, WhatsApp bots, or AI agents) shares the same account:

- **Strict rate ceilings & IP bans:** Bling v3 enforces `3 req/s`, `120,000 req/day`, and a 1-year date-filter ceiling; Conta Azul v2 caps NFS-e queries to `<= 15 days`; `429` bursts or `>20 req/min` on `/oauth/token` trigger automatic IP bans.
- **Rotating OAuth 2.0 refresh races (`invalid_grant`):** Bling, Olist/Tiny, Conta Azul, and Mercado Livre issue single-use rotating `refresh_token`s. Concurrent workers refreshing at the same time invalidate each other's sessions.
- **mTLS requirements for Brazil's Pix API:** the official Banco Central do Brasil Pix specification (`bacen/pix-api`) requires mTLS (`.p12`/`.pem`) + OAuth 2.0 `client_credentials`, which serverless runtimes, n8n Cloud, and MCP agents cannot establish directly.
- **Tight webhook SLAs:** Bling disables endpoints that exceed `5s`, and Mercado Livre requires HTTP `200` within `< 500ms`.
- **Wasted upstream quota:** BI dashboards, customer-support lookups, and AI agents should read from a local SQL mirror instead of burning ERP API limits.

**ERP Sidecar** solves these infrastructure problems as a single, self-contained, drop-in sidecar (Node.js 22.5+ with built-in `node:sqlite` or PostgreSQL/Supabase) combining **rate-limited reverse proxying, single-flight OAuth2 locking, webhook-invalidated caching, SQL/BI mirroring, Pix mTLS termination, Tax Reform (RTC) bridging, a zero-CDN Web Console (`/_sidecar/ui`), and a native MCP server**.

<p align="center">
  <img src="./docs/assets/erp-sidecar-demo.gif" alt="ERP Sidecar Console /_sidecar/ui running in sandbox mode: Local BI & Live Proxy Inspector, Ctrl+K Command Palette, Conta Azul API v2 Finance, Mercado Livre Stock Drift, WhatsApp Evolution API Bot, Brazilian Tax Reform IBS/CBS Simulator, and Native MCP Server" width="100%" />
</p>

<details>
  <summary>View high-resolution Web Console screenshots (<code>/_sidecar/ui</code>)</summary>
  <br />
  <p><strong>1. Overview &amp; Local BI — Telemetry, SVG Daily Revenue, Synced Orders &amp; Live Proxy Inspector</strong></p>
  <img src="./docs/assets/01-overview.png" alt="Local BI, Low Stock, Synced Orders and Live Proxy Inspector" width="100%" />
  <p><strong>2. Conta Azul API v2 — Bank Accounts (<code>conciliacoes_pendentes</code>), Sync Entries (<code>201</code>) &amp; Auto-Chunked NFS-e (≤15d)</strong></p>
  <img src="./docs/assets/05-conta-azul.png" alt="Conta Azul API v2 Financial Summary and NFS-e" width="100%" />
  <p><strong>3. Mercado Livre — Stock &amp; Price Drift Guard (<code>OVERSELL_RISK</code>) + Pre-Sale Q&amp;A Hub</strong></p>
  <img src="./docs/assets/02-mercado-livre.png" alt="Mercado Livre Stock Drift and Pre-Sale Q&A" width="100%" />
  <p><strong>4. WhatsApp (Evolution API v2) — Zero-Quota Post-Sale Bot with <code>@lid</code> → <code>remoteJidAlt</code> Resolution</strong></p>
  <img src="./docs/assets/03-evolution-whatsapp.png" alt="WhatsApp Evolution API @lid Bot and Message Log" width="100%" />
  <p><strong>5. Brazilian Tax Reform (RTC — LC 214/2025) — NCM Catalog Audit &amp; IBS/CBS Simulator</strong></p>
  <img src="./docs/assets/04-reforma-tributaria.png" alt="Tax Reform NCM Audit and IBS/CBS Simulator" width="100%" />
  <p><strong>6. Native MCP Server — Searchable Tool Explorer (<code>stdio</code> + <code>Streamable HTTP</code>)</strong></p>
  <img src="./docs/assets/06-mcp-tools.png" alt="Native MCP Server Tool Explorer" width="100%" />
</details>

---

## 60-Second Quickstart (Zero External Accounts Required)

Every integration ships with a **built-in local sandbox** (Bling v3, Olist/Tiny v3, Conta Azul v2, Bacen Pix v2.11.0, Mercado Pago, Mercado Livre, Evolution API, RFB RTC, OpenBot, and agentes.chat).

### 1. Instant via `npx` (Node.js `>= 22.5`)

```bash
# Bling ERP v3 Sandbox (default) — opens Console at http://localhost:8080/_sidecar/ui
npx -y erp-sidecar start --mode sandbox

# Switch to Olist ERP v3 (formerly Tiny) or Conta Azul API v2
npx -y erp-sidecar start --provider olist-v3 --mode sandbox
npx -y erp-sidecar start --provider conta-azul-v2 --mode sandbox

# Run environment, storage, security, OAuth2 & mTLS certificate diagnostics
npx -y erp-sidecar doctor --mode sandbox
```

### 2. Docker (GHCR — `linux/amd64` & `linux/arm64`)

```bash
docker run -p 8080:8080 -e GATEWAY_MODE=sandbox ghcr.io/asleugim/erp-sidecar:latest
```

To also run Receita Federal's open-source Tax Reform calculators alongside the sidecar, see [`docker-compose.rtc.yml`](./docker-compose.rtc.yml).

### 3. Embedded TypeScript / Node.js Library

```ts
import { createSidecarApp, loadConfig, blingV3Preset } from "erp-sidecar";

const config = loadConfig(process.env, {
  erpProvider: "bling-v3", // "olist-v3" | "conta-azul-v2"
  gatewayMode: "sandbox",  // or "live"
  rateLimitRps: blingV3Preset.rateLimits.recommendedSafeRps,
});

const sidecar = createSidecarApp(config);
await sidecar.init();

const res = await sidecar.proxy.forward({
  tenantId: "store-a",
  method: "GET",
  pathWithQuery: "/produtos?pagina=1&limite=50",
});
```

---

## Architecture

```text
  [Apps / SDKs]   [n8n / BI]   [Claude / Codex / Grok Build / OpenBot]   [External Webhooks]
        │              │                         │                                │
        ▼              ▼                         ▼                                ▼
  /v3/* & /v1/*   /_sidecar/bi/*          /_sidecar/mcp                 /_sidecar/webhooks/*
        └──────────────┴─────────────────────────┴────────────────────────────────┘
                                                 ▼
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                                    ERP SIDECAR (MIT)                                     │
│                                                                                          │
│  Core Gateway        • Single-Flight OAuth 2.0 (+ PKCE S256) + AES-256-GCM at Rest       │
│                      • Per-Tenant FIFO Rate Limiter + Webhook-Invalidated GET Cache      │
│                      • Anti-Ban Circuit Breaker + Date-Range Guards + 5-Step Homologation│
│                                                                                          │
│  Multi-ERP Presets   • Bling ERP v3 · Olist ERP v3 (formerly Tiny) · Conta Azul API v2   │
│                                                                                          │
│  Payments & Tax      • Bacen Pix API v2.11.0 (native mTLS, 13 PSPs, Pix Automático)  │
│                      • Mercado Pago (HMAC x-signature, idempotent PIX, reconciliation)   │
│                      • Receita Federal RTC (NCM audit, 2026–2027 IBS/CBS, XSD, DANFSe)   │
│                                                                                          │
│  Channels & Agents   • Mercado Livre (PKCE, <500ms webhooks, vw_ml_stock_drift, Q&A)     │
│                      • Evolution API v2 (WhatsApp @lid->PN, anti-ban, post-sale bot)     │
│                      • OpenBot Bridge (X-OpenBot-Signature HMAC, digests, Agent Skill)   │
│                      • agentes.chat Bridge (Routine Hooks ADR 0106, Custom MCP ADR 0186) │
│                                                                                          │
│  SQL Mirror & UI     • Embedded node:sqlite OR PostgreSQL / Supabase (Supavisor + RLS)   │
│                      • Zero-CDN Web Console (/_sidecar/ui) + Prometheus Metrics          │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## Modules & Key Endpoints

| Module | Production Capabilities | Main Routes |
| :--- | :--- | :--- |
| **Multi-ERP Proxy & OAuth2** | Drop-in proxy (`/v3/*`, `/v1/*`, `/Api/v3/*`, `/public-api/v3/*`) for **Bling v3**, **Olist/Tiny v3**, and **Conta Azul v2**; single-flight refresh lock; per-tenant pacing; 5-step Bling homologation runner (`x-bling-homologacao`) | `/v3/*`, `/v1/*`, `/_sidecar/oauth/authorize`, `/_sidecar/oauth/revoke` |
| **Conta Azul API v2** | SPA hash OAuth (`#/oauth/authorize`), raw-byte `X-CA-Signature-256` webhooks (24h `dual-v1` rotation + `±5m` replay guard), bank reconciliation summary (`conciliacoes_pendentes`), sync `201` entries, and auto-chunked `<= 15d` NFS-e | `/_sidecar/webhooks/conta-azul`, `/_sidecar/conta-azul/financial-summary`, `/_sidecar/conta-azul/nfse` |
| **Bacen Pix API (`v2.11.0`)** | Multi-PSP proxy (13 presets: `generic-bacen`, `efi`, `inter`, `bb`, `sicoob`, `itau`, `sicredi`, `bradesco`, `santander`, `btg`, `c6`, `pagbank`, `cora`) with native `node:https` mTLS, OAuth2 lock, RFC 7807 errors, EMVCo BR Code (CRC16-CCITT), **alphanumeric CNPJ** (`IN RFB 2229/2024`), **RTC Tax Split (`cob.tributo`)**, **Pix Automático** (`/rec`, `/solicrec`, `/cobr`, `/locrec`), `/lotecobv` batch invoicing, **MED** alerts (`finalidadeMED`), and `pix[]`/`cobs[]`/`cobsv[]`/`recs[]`/`cobsr[]` webhooks | `/_sidecar/pix/cob`, `/_sidecar/pix/cobv`, `/_sidecar/pix/rec`, `/_sidecar/pix/cobr`, `/_sidecar/pix/lotecobv`, `/_sidecar/pix/med`, `/_sidecar/webhooks/pix` |
| **Zero-Quota SQL / BI Mirror** | Incremental sync (`dataAlteracaoInicial` with `<= 360d` chunking), Accounts Payable/Receivable (`vw_cashflow_daily`), Daily Sales (`vw_sales_daily`), Low Stock, and Payment Reconciliation (`vw_payment_reconciliation`) on **SQLite** or **PostgreSQL / Supabase (RLS)** | `/_sidecar/sync/run`, `/_sidecar/bi/summary`, `/_sidecar/bi/cashflow`, `/_sidecar/bi/low-stock` |
| **Tax Reform (RFB RTC)** | Optional HTTP bridge to Receita Federal's MIT calculators (`github.com/ReceitaFederal`): NCM catalog audit, 2026/2027 IBS/CBS simulator, Unified Tax Base, XML/XSD validation, and DANFSe PDF generation | `/_sidecar/rtc/audit-catalog`, `/_sidecar/rtc/simulate`, `/_sidecar/rtc/danfse` |
| **Mercado Pago** | Official HMAC `x-signature` manifest verification, automatic `X-Idempotency-Key` PIX & refunds, `429 Retry-After` retries, and ERP order reconciliation | `/_sidecar/webhooks/mercadopago`, `/_sidecar/mercadopago/reconciliation`, `/_sidecar/mercadopago/pix` |
| **Mercado Livre** | OAuth 2.0 + PKCE `S256`, `< 500ms` fast-ACK webhooks + `/missed_feeds`, oversell guard (`vw_ml_stock_drift`) with 1-click `ERP -> ML` stock sync, and pre-sale Q&A enriched with real ERP inventory | `/_sidecar/webhooks/mercadolivre`, `/_sidecar/mercadolivre/stock-drift`, `/_sidecar/mercadolivre/questions` |
| **Evolution API v2 (WhatsApp)** | `@lid -> remoteJidAlt` resolution, BR phone normalization (`55`), anti-ban pacing queue (`EVOLUTION_MIN_DELAY_MS`), deduplicated order alerts, PIX via WhatsApp, and zero-quota post-sale auto-reply bot | `/_sidecar/webhooks/evolution`, `/_sidecar/evolution/notify-order`, `/_sidecar/evolution/send-pix` |
| **OpenBot Bridge** | Signed Webhook Routine dispatch (`X-OpenBot-Signature` HMAC-SHA256 & Standard Webhooks), idempotent `429`/`503`/`504` retries, JSON Pointer operational digests, and shared Agent Skill | `/_sidecar/openbot/status`, `/_sidecar/openbot/config`, `/_sidecar/openbot/dispatch-digest` |
| **agentes.chat Bridge** | Routine Hooks (ADR 0106: 24h `Idempotency-Key`, `X-Event-Type`/`X-Event-Key`, `groupBy` via `tenantId`/`groupKey`, optional `X-Agentes-Signature` HMAC-SHA256, 256 KiB cap), Custom MCP Connector (ADR 0186) with approval matrix, and URL-importable `SKILL.md` | `/_sidecar/agentes-chat/status`, `/_sidecar/agentes-chat/config`, `/_sidecar/agentes-chat/digest` |
| **AI Governance & LGPD** | **MCP Prompts** (4 operational playbooks), **Human-in-the-Loop Write Approval Gate** (SHA-256 digest, single-use, TTL, BRL threshold), **LGPD DSAR** anonymization preserving BI views, TTL retention pruning, and **MCP PII Masking** (`SIDECAR_MCP_MASK_PII=true`) | `/_sidecar/mcp/approvals`, `/_sidecar/privacy/anonymize`, `/_sidecar/privacy/prune`, `/_sidecar/privacy/audit` |
| **Observability & CLI** | Self-contained Web Console (`/_sidecar/ui`, `Ctrl+K` palette, dark/light theme), `doctor` diagnostics with X.509 mTLS expiry inspection, JSON/Prometheus metrics, and DLQ replay | `/_sidecar/ui`, `/_sidecar/metrics?format=prometheus`, `/_sidecar/webhooks/dlq` |

---

## CLI Commands

| Command | Description |
| :--- | :--- |
| `erp-sidecar start` | Starts the HTTP gateway, ERP reverse proxy, webhooks, Web Console (`/_sidecar/ui`), and Streamable HTTP MCP (`/_sidecar/mcp`) |
| `erp-sidecar mcp` | Runs the native MCP server over `stdio` (46 tools + 3 resources + 4 prompts) |
| `erp-sidecar doctor` | Non-destructive diagnostics for config, security hardening, DB schema, OAuth2 token lifetimes, and mTLS cert expiry (`--json`, `--tenant`) |
| `erp-sidecar privacy prune` | Prunes expired webhooks, WhatsApp messages, and OpenBot/agentes.chat deliveries per LGPD retention TTL (`--dry-run`, `--tenant`, `--json`) |
| `erp-sidecar sync` | Runs one-shot full or incremental sync into SQLite or PostgreSQL/Supabase |
| `erp-sidecar homologate` | Executes the official 5-step Bling v3 homologation chain (`GET -> POST -> PUT -> PATCH -> DELETE`) |
| `erp-sidecar openbot-config` | Prints ready-to-use OpenBot MCP (`stdio`/HTTP), Agent Skill, and Webhook Routine filter templates (`--json`) |
| `erp-sidecar agentes-chat-config` | Prints ready-to-use agentes.chat Custom MCP Connector (ADR 0186), approval matrix, `SKILL.md` import URL, and Routine Hook config (ADR 0106; `--json`) |
| `erp-sidecar codex-config` | Prints ready-to-use Codex CLI (`~/.codex/config.toml`) and `codex mcp add` snippets (`--json`) |

---

## Native MCP Server

ERP Sidecar includes a built-in **Model Context Protocol (MCP)** server supporting both **`stdio`** and **Streamable HTTP (`POST /_sidecar/mcp`)**, published in the **[Official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.asleugim%2Ferp-sidecar)**, exposing **46 rate-safe tools** (designed to query the local SQL mirror first), **3 resources**, **4 MCP Prompts** (`prompts/list`, `prompts/get`), a **Human-in-the-Loop Write Approval Gate** (`SIDECAR_MCP_REQUIRE_APPROVAL_FOR_WRITES=true`), and **MCP PII Masking Mode** (`SIDECAR_MCP_MASK_PII=true`).

Works out of the box with **Claude Desktop**, **Claude Code**, **Codex CLI**, **Grok Build** *(formerly Cursor)*, **OpenBot**, **agentes.chat**, and **Antigravity**.

With a tenant API key, `tools/list` and `GET /_sidecar/mcp` omit the two admin tools `erp_gateway_metrics` and `erp_list_webhook_dlq`. The admin key and `stdio` still show the full catalog.

### Claude Desktop, Claude Code, Grok Build & Antigravity (`stdio` JSON)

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

### Codex CLI (`~/.codex/config.toml` or `codex mcp add`)

```bash
codex mcp add erp-sidecar -- npx -y erp-sidecar mcp --provider bling-v3 --mode sandbox
```

```toml
[mcp_servers.erp-sidecar]
command = "npx"
args = ["-y", "erp-sidecar", "mcp", "--provider", "bling-v3", "--mode", "sandbox"]
```

For Streamable HTTP with environment-backed authentication (`bearer_token_env_var = "SIDECAR_ADMIN_KEY"`), run `npx -y erp-sidecar codex-config` or read [integrations/codex/README.md](./integrations/codex/README.md).

### OpenBot (MCP + Agent Skill + Webhook Routines)

- Generate the complete setup bundle with `npx -y erp-sidecar openbot-config` (see [integrations/openbot/README.md](./integrations/openbot/README.md)).
- Copy the shared Agent Skill [integrations/openbot/skills/erp-sidecar/SKILL.md](./integrations/openbot/skills/erp-sidecar/SKILL.md) into `~/.agents/skills/erp-sidecar/SKILL.md` (auto-discovered by OpenBot, Codex, and Agent Skills-compatible clients).

### agentes.chat (Custom MCP Connector + Skills URL + Routine Hooks)

- Generate the complete setup bundle (ADR 0106 + ADR 0186 + approval matrix) with `npx -y erp-sidecar agentes-chat-config` or read [integrations/agentes-chat/README.md](./integrations/agentes-chat/README.md).
- Import the Skill directly via **Settings → Skills → Import from URL**: `https://raw.githubusercontent.com/asleugim/erp-sidecar/main/integrations/agentes-chat/skills/erp-sidecar/SKILL.md`.

---

## Security, Reliability & Supply Chain

- **Fail-Closed `live` Mode:** enforces `SIDECAR_ADMIN_KEY` or tenant-scoped keys (`SIDECAR_TENANT_KEYS`) plus optional tenant allowlists (`SIDECAR_ALLOWED_TENANTS`), preventing cross-tenant access and protecting global operational routes (`403`).
- **Secrets Protection in Transit & at Rest:** OAuth2 tokens encrypted with **AES-256-GCM + `scrypt`** (`SIDECAR_ENCRYPTION_KEY`); webhook tokens accepted **strictly via HTTP headers** (`?token=` query strings rejected with `400`); strict mTLS (`rejectUnauthorized: true`) with secret redaction across logs and `doctor`.
- **PostgreSQL / Supabase RLS:** [integrations/sql/postgres-supabase-schema.sql](./integrations/sql/postgres-supabase-schema.sql) enables `ROW LEVEL SECURITY` across all 26 tables and supports Supavisor Transaction Pooler (`6543`).
- **LGPD Compliance (Brazil Law 13.709/2018):** deterministic DSAR anonymization (`POST /_sidecar/privacy/anonymize`, strictly behind `SIDECAR_ADMIN_KEY`), configurable retention TTL pruning (`erp-sidecar privacy prune`), immutable audit logging (SHA-256 subject digest only, zero erased PII), and LLM-safe PII masking (`SIDECAR_MCP_MASK_PII=true`).
- **Verifiable Release Pipeline:** keyless npm **OIDC Trusted Publishing + SLSA Provenance**, **Sigstore Cosign** signed release artifacts, `sha256`-pinned Docker base image, **CodeQL**, **OpenSSF Scorecard**, **OpenSSF Best Practices**, **Socket Security**, property-based fuzzing (`fast-check`), and **84 automated tests**.

For vulnerability disclosures, see [SECURITY.md](./SECURITY.md).

---

## Ready-to-Use Integrations (`integrations/`)

- **Codex CLI:** [integrations/codex/README.md](./integrations/codex/README.md) · [config.toml](./integrations/codex/config.toml)
- **OpenBot:** [integrations/openbot/README.md](./integrations/openbot/README.md) · [SKILL.md](./integrations/openbot/skills/erp-sidecar/SKILL.md) · [plugin.template.json](./integrations/openbot/plugin.template.json)
- **agentes.chat:** [integrations/agentes-chat/README.md](./integrations/agentes-chat/README.md) · [SKILL.md](./integrations/agentes-chat/skills/erp-sidecar/SKILL.md) · [connector.template.json](./integrations/agentes-chat/connector.template.json)
- **PostgreSQL / Supabase (RLS + BI Views):** [integrations/sql/postgres-supabase-schema.sql](./integrations/sql/postgres-supabase-schema.sql)
- **n8n + WhatsApp (Evolution API):** [reactive order lookup](./integrations/n8n/bling-sidecar-order-tracking.workflow.json) · [proactive order alerts](./integrations/n8n/evolution-proactive-order-alerts.workflow.json)
- **MCP Tool Schemas:** [integrations/mcp/tool-definitions.json](./integrations/mcp/tool-definitions.json)

---

## Governance, Roadmap & Contributing

Contributions are welcome! Read [CONTRIBUTING.md](./CONTRIBUTING.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), and [CHANGELOG.md](./CHANGELOG.md).

Active roadmap areas (see [open issues](https://github.com/asleugim/erp-sidecar/issues)):
- **OpenTelemetry Observability ([#32](https://github.com/asleugim/erp-sidecar/issues/32)):** opt-in OTLP/HTTP distributed tracing (`traceparent`), trace-correlated structured JSON logs, and centralized secret/PII redaction.
- **Additional ERP presets:** Omie, Sankhya, Totvs/Protheus, ERPNext.
- **Distributed adapters:** Redis/Valkey rate-limiting and multi-replica cache backends.

### Sponsor the Project (GitHub Sponsors)

**ERP Sidecar** is independently maintained and 100% open source (MIT License). If it saves your team engineering time or powers your production ERP/Pix/MCP stack, consider supporting ongoing maintenance via **[GitHub Sponsors](https://github.com/sponsors/asleugim)**.

---

## Legal & Trademark Notice

**ERP Sidecar** is an **independent, community-driven, unofficial open-source project (MIT License)** with no affiliation, sponsorship, endorsement, or payment-institution status with any organization listed below. All third-party references are strictly nominative for technical interoperability:

- **Bling** ([bling.com.br](https://www.bling.com.br/)) is a trademark of **LWSA S/A** (Brazil CNPJ `02.351.877/0011-24`).
- **Olist ERP / Tiny** ([erp.olist.com](https://erp.olist.com/)) is a trademark of **Olist Serviços Digitais LTDA** (Brazil CNPJ `18.552.346/0001-68`).
- **Conta Azul** ([contaazul.com](https://contaazul.com/)) is a trademark of **Conta Azul Software Ltda.** (Brazil CNPJ `05.206.246/0001-38`), with regulated payment services by **Contaazul Instituição de Pagamento Ltda.** (Brazil CNPJ `47.381.104/0001-57`).
- **Mercado Pago** ([mercadopago.com.br](https://www.mercadopago.com.br/)) is a trademark of **Mercado Pago Instituição de Pagamento Ltda.** (Brazil CNPJ `10.573.521/0001-91`).
- **Mercado Livre** ([mercadolivre.com.br](https://www.mercadolivre.com.br/)) is operated in Brazil by **Ebazar.com.br Ltda.** (Brazil CNPJ `03.007.331/0001-41`).
- **Evolution API** ([docs.evolutionfoundation.com.br](https://docs.evolutionfoundation.com.br/)): optional HTTP integration (Apache 2.0); **WhatsApp** is a registered trademark of Meta Platforms, Inc.
- **Receita Federal do Brasil (RTC — LC 214/2025):** optional HTTP bridge to MIT calculators at [github.com/ReceitaFederal](https://github.com/ReceitaFederal) (sandbox estimates do not replace official tax validation or licensed accounting advice).
- **Banco Central do Brasil (Pix API):** interoperability with the public OpenAPI 3.0 specification at [github.com/bacen/pix-api](https://github.com/bacen/pix-api) (Apache 2.0). **Pix** is a registered trademark of BCB; ERP Sidecar is not a payment institution or PSP.
- **OpenBot** ([github.com/openbot-hub/openbot](https://github.com/openbot-hub/openbot)): interoperability strictly over open protocols (MCP, Agent Skills, signed webhooks) with zero OpenBot source code bundled.
- **agentes.chat** ([github.com/agentes-chat/agentes-chat](https://github.com/agentes-chat/agentes-chat), AGPL-3.0): independent interoperability strictly over open protocols (Custom MCP Streamable HTTP ADR 0186, Routine Hooks ADR 0106, Markdown Skills) with zero AGPL code bundled.

See [NOTICE.md](./NOTICE.md) for the complete disclosure and [LICENSE](./LICENSE) for the MIT license text.
