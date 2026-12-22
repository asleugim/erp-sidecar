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
[![MCP Server](https://img.shields.io/badge/MCP-33%20Tools%20%7C%20stdio%20%2B%20HTTP-818cf8.svg)](#built-in-mcp-server-claude-codex-grok-build-openbot--antigravity)
[![Official MCP Registry](https://img.shields.io/badge/Official%20MCP%20Registry-active-10b981.svg)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.asleugim%2Ferp-sidecar)
[![Glama MCP Server](https://glama.ai/mcp/servers/asleugim/erp-sidecar/badges/score.svg)](https://glama.ai/mcp/servers/asleugim/erp-sidecar)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-asleugim-erp-sidecar-7f63dcc7/badge.svg)](https://www.tensorblock.co/mcp/servers/github-asleugim-erp-sidecar-7f63dcc7)

> 🇺🇸 **English** | [🇧🇷 Leia em Português (README.md)](./README.md)

**Open-source (MIT) multi-ERP smart proxy sidecar, single-flight OAuth 2.0 (+ PKCE) token manager, per-tenant rate limiter, fast-ACK webhook hub with Dead-Letter Queue, incremental SQLite/PostgreSQL+Supabase BI mirror, lightweight Web Dashboard, native MCP server (33 tools), Bacen Pix API v2.11.0 multi-PSP mTLS & Tax Split gateway, OpenBot Webhook Routine & Skill bridge, Mercado Pago reconciliation, Mercado Livre oversell guard, Evolution API v2 WhatsApp bridge, and Brazilian Tax Reform (Receita Federal RTC) simulator.**

Built to eliminate the production infrastructure pain points shared by thousands of Brazilian SMEs and developers integrating **Bling ERP v3**, **Olist ERP v3 (formerly Tiny ERP)**, and **Conta Azul API v2** across multiple concurrent apps (e-commerce storefronts, n8n workflows, BI dashboards, WhatsApp bots, and AI agents).

<p align="center">
  <img src="./docs/assets/erp-sidecar-demo.gif" alt="ERP Sidecar — Live /_sidecar/ui Console running via npx -y erp-sidecar start --mode sandbox: Local BI & Live Proxy Inspector, Ctrl+K Command Palette, Conta Azul API v2 Finance, Mercado Livre Stock Drift, WhatsApp @lid Bot (Evolution API), Brazilian Tax Reform IBS/CBS Simulator, and 27 MCP Tools" width="100%" />
</p>

<p align="center">
  <sub>Real sandbox walkthrough via <code>npx -y erp-sidecar start --mode sandbox</code> → <code>http://localhost:8080/_sidecar/ui</code> (Local BI &amp; Live Proxy Inspector → <code>Ctrl+K</code> Command Palette → Conta Azul API v2 Finance &amp; NFS-e → Mercado Livre Stock Drift → WhatsApp <code>@lid</code> Auto-Reply Bot → NCM Audit &amp; IBS/CBS Tax Reform → 27 Native MCP Tools).</sub>
</p>

<details>
  <summary>View full-resolution screenshots (6 Console views)</summary>
  <br />
  <p><strong>1. Overview &amp; BI — Telemetry, SVG Daily Revenue, Synced Orders &amp; Live Proxy Inspector</strong></p>
  <img src="./docs/assets/01-overview.png" alt="Local BI, Low Stock, Synced Orders and Live Proxy Inspector" width="100%" />
  <p><strong>2. Conta Azul API v2 — Bank Accounts (<code>conciliacoes_pendentes</code>), Sync Entries (<code>201</code>) &amp; NFS-e (≤15d)</strong></p>
  <img src="./docs/assets/05-conta-azul.png" alt="Conta Azul API v2 Financial Summary and Auto-Chunked NFS-e" width="100%" />
  <p><strong>3. Mercado Livre — Stock &amp; Price Drift Guard (<code>OVERSELL_RISK</code>) + Pre-Sale Q&amp;A</strong></p>
  <img src="./docs/assets/02-mercado-livre.png" alt="Mercado Livre Stock Drift and Pre-Sale Q&A" width="100%" />
  <p><strong>4. WhatsApp (Evolution API v2) — Zero-Quota Post-Sale Bot with <code>@lid</code> → <code>remoteJidAlt</code> Resolution</strong></p>
  <img src="./docs/assets/03-evolution-whatsapp.png" alt="WhatsApp Evolution API @lid Bot and Message Log" width="100%" />
  <p><strong>5. Brazilian Tax Reform (RTC — LC 214/2025) — NCM Catalog Audit &amp; IBS/CBS Simulator</strong></p>
  <img src="./docs/assets/04-reforma-tributaria.png" alt="Tax Reform NCM Audit and IBS/CBS Simulator" width="100%" />
  <p><strong>6. Native MCP Server — Searchable 27-Tool Explorer (<code>stdio</code> + <code>Streamable HTTP</code>)</strong></p>
  <img src="./docs/assets/06-mcp-tools.png" alt="Native MCP Server 27-Tool Explorer" width="100%" />
</details>

> ### Legal & Trademark Notice
>
> **ERP Sidecar** is an **independent, community-driven, unofficial open-source project (MIT License)**.
>
> - **Bling** ([bling.com.br](https://www.bling.com.br/)) is a trademark owned by **LWSA S/A** (Brazil **CNPJ 02.351.877/0011-24**).
> - **Olist ERP / Tiny** ([erp.olist.com](https://erp.olist.com/)) is a trademark owned by **Olist Serviços Digitais LTDA** (Brazil **CNPJ 18.552.346/0001-68**).
> - **Conta Azul** ([contaazul.com](https://contaazul.com/)) is a trademark owned by **Conta Azul Software Ltda.** (Brazil **CNPJ 05.206.246/0001-38**), with payment services by **Contaazul Instituição de Pagamento Ltda.** (Brazil **CNPJ 47.381.104/0001-57**).
> - **Mercado Pago** ([mercadopago.com.br](https://www.mercadopago.com.br/)) is a trademark owned by **Mercado Pago Instituição de Pagamento Ltda.** (Brazil **CNPJ 10.573.521/0001-91**).
> - **Mercado Livre** ([mercadolivre.com.br](https://www.mercadolivre.com.br/)) is operated in Brazil by **Ebazar.com.br Ltda.** (Brazil **CNPJ 03.007.331/0001-41**).
> - Optional HTTP/open-protocol integrations connect to **[Evolution API](https://docs.evolutionfoundation.com.br/)** (open-source Apache 2.0; **WhatsApp** is a registered trademark of Meta Platforms, Inc.), official MIT-licensed Brazilian Tax Reform calculators at **[github.com/ReceitaFederal](https://github.com/ReceitaFederal)**, the public **[Banco Central do Brasil Pix API](https://github.com/bacen/pix-api)** OpenAPI 3.0 specification (Apache 2.0; **Pix** is a registered trademark of BCB — ERP Sidecar is not a payment institution), and **[OpenBot](https://github.com/openbot-hub/openbot)** (MCP, Agent Skills, and signed webhooks — zero OpenBot source code bundled).
>
> No affiliation, endorsement, sponsorship, or trademark ownership is claimed. See [NOTICE.md](./NOTICE.md) for the complete disclosure.

---

## Why ERP Sidecar?

Integrating Brazilian SMB ERPs in production breaks quickly as soon as more than one service talks to the same account:

1. **Strict Global Rate Limits & Anti-Ban Protection:** Bling enforces `3 req/s`, `120,000 req/day`, and a 1-year date-filter ceiling; bursts of `429` or `>20 req/min` on `/oauth/token` trigger automatic IP bans. ERP Sidecar serializes traffic per tenant (`2.5 req/s`), caches `GET` responses (auto-invalidated by webhooks), pre-validates 1-year date ranges, and trips an anti-ban circuit breaker before your IP is blocked.
2. **OAuth 2.0 Single-Flight Refresh Lock (+ PKCE `S256`):** Bling, Olist/Tiny, and Mercado Livre use **single-use rotating `refresh_token`s**. Two workers refreshing concurrently invalidate each other (`invalid_grant`). ERP Sidecar deduplicates concurrent refreshes under a single-flight lock and optionally encrypts tokens at rest with **AES-256-GCM**.
3. **Fast-ACK Webhooks & Dead-Letter Queue (DLQ):** Bling disables webhooks after timeouts >5s; Mercado Livre enforces `<500ms`. ERP Sidecar validates signatures/tokens, deduplicates by event ID, updates the local SQL mirror, ACKs immediately (`<20ms`), and fans out asynchronously with retries and a replayable DLQ.
4. **Zero-Quota Local SQL/BI & Cross-Platform Operations:** Mirrors products, contacts, orders, invoices, accounts payable/receivable (`vw_cashflow_daily`), payments, marketplace listings, pre-sale questions, and WhatsApp logs into **embedded SQLite (`node:sqlite`, zero native C++ build)** or **PostgreSQL / Supabase (Supavisor-ready + RLS)**. BI queries, cashflow reports, customer-support lookups, payment reconciliation, oversell detection, and AI agent tools run with **0 upstream ERP API calls**.

---

## Architecture

```text
 [n8n]  [Your App/SDK]  [Power BI / Metabase]  [Claude / MCP]  [WhatsApp / Evolution]
   │          │                   │                  │                   │
   └────┬─────┘                   ▼                  ▼                   ▼
        ▼                  /_sidecar/bi/*      /_sidecar/mcp    /_sidecar/webhooks/evolution
  /v3/* (Drop-In Proxy)           │                  │                   │
        │                         └──────────────────┴───────────────────┘
        ▼                                            ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                              ERP SIDECAR (MIT)                               │
│ • Multi-ERP Proxy & Sync: Bling v3 | Olist/Tiny (olist-v3) | Conta Azul v2   │
│ • OAuth 2.0 (+ PKCE S256) Single-Flight Lock + Optional AES-256-GCM at Rest  │
│ • Per-Tenant Rate Limiter (FIFO) + GET Cache + Anti-Ban Circuit Breaker      │
│ • Verified Webhook Hub (<20ms ACK, Async Fan-Out, DLQ Replay, /missed_feeds) │
│ • Dual SQL Mirror: Built-in node:sqlite  OR  PostgreSQL / Supabase (+ RLS)   │
│ • Cross-Platform Modules:                                                    │
│     - Mercado Pago: x-signature HMAC, idempotent PIX, vw_payment_reconciliation │
│     - Mercado Livre: OAuth2+PKCE, vw_ml_stock_drift (oversell guard), Q&A    │
│     - Evolution API v2: @lid->remoteJidAlt, anti-ban pacing, pós-venda bot   │
│     - Receita Federal RTC: NCM audit, 2026/2027 IBS/CBS simulator, DANFSe    │
│ • Self-Contained Web Dashboard (/_sidecar/ui) + Native MCP (stdio & HTTP)    │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 60-Second Quickstart (Zero Accounts Required — Built-in Sandbox!)

### Option 1: Instant via `npx` (Node.js 22.5+, no clone needed)

```bash
# Bling ERP v3 Sandbox (default)
npx -y erp-sidecar start --mode sandbox

# Or Olist ERP v3 (formerly Tiny ERP) Sandbox
npx -y erp-sidecar start --provider olist-v3 --mode sandbox

# Or Conta Azul API v2 Sandbox (OAuth SPA hash, Finance 201, NFS-e <=15d, X-CA-Signature-256)
npx -y erp-sidecar start --provider conta-azul-v2 --mode sandbox

# Run environment, database, OAuth2, and security diagnostics (supports --json & --tenant)
npx -y erp-sidecar doctor --mode sandbox
```

### Option 2: Docker (GHCR — `linux/amd64` & `linux/arm64`)

```bash
docker run -p 8080:8080 -e GATEWAY_MODE=sandbox ghcr.io/asleugim/erp-sidecar:latest
```

Open **`http://localhost:8080/_sidecar/ui`** in your browser to explore the live sandbox Dashboard (BI, Low Stock, Mercado Livre Stock Drift & Q&A, Mercado Pago Reconciliation & PIX, WhatsApp Evolution Bot, Tax Reform RTC, Webhooks & DLQ, and MCP).

### Option 3: From Source (Node.js 22.5+)

```bash
git clone https://github.com/asleugim/erp-sidecar.git
cd erp-sidecar
npm install

# Run with Bling ERP v3 Sandbox (default)
npm run dev:sandbox

# Or switch to Olist ERP v3 (formerly Tiny ERP) Sandbox
npm run dev:olist

# Or switch to Conta Azul API v2 Sandbox
npm run dev:conta-azul
```

### Option 4: Embedded TypeScript / Node.js Library

```ts
import { createSidecarApp, loadConfig, blingV3Preset } from "erp-sidecar";

const config = loadConfig(process.env, {
  erpProvider: "bling-v3", // "olist-v3" or "conta-azul-v2"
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

## Key Capabilities & Endpoints

| Module | Highlights | Main Routes |
| :--- | :--- | :--- |
| **ERP Proxy & OAuth2** | Drop-in `/v3/*`, `/v1/*` (Conta Azul), `/Api/v3/*`, `/public-api/v3/*`; single-flight lock; date guards; 5-step Bling homologation runner | `/v3/*`, `/v1/*`, `/_sidecar/oauth/authorize`, `/_sidecar/oauth/revoke` |
| **Conta Azul API v2** | SPA `#/oauth/authorize`, dual-`v1` `X-CA-Signature-256` webhooks, `error_subtype` + revocation, `conciliacoes_pendentes`, auto `<=15d` NFS-e chunking, built-in local sandbox | `/_sidecar/webhooks/conta-azul`, `/_sidecar/conta-azul/financial-summary`, `/_sidecar/conta-azul/nfse` |
| **SQL/BI Mirror** | Incremental `dataAlteracaoInicial` sync; accounts payable/receivable & `vw_cashflow_daily`; `node:sqlite` or PostgreSQL/Supabase (`DATABASE_URL` + Supavisor + RLS) | `/_sidecar/sync/run`, `/_sidecar/bi/summary`, `/_sidecar/bi/cashflow`, `/_sidecar/bi/low-stock` |
| **Mercado Pago** | Official `x-signature` HMAC manifest verification; mandatory `X-Idempotency-Key` PIX & refunds; `vw_payment_reconciliation` | `/_sidecar/webhooks/mercadopago`, `/_sidecar/mercadopago/reconciliation`, `/_sidecar/mercadopago/pix` |
| **Mercado Livre** | OAuth 2.0 + RFC 7636 PKCE (`S256`); `<500ms` fast-ACK webhooks + `/missed_feeds`; `vw_ml_stock_drift` oversell fix & Q&A hub | `/_sidecar/webhooks/mercadolivre`, `/_sidecar/mercadolivre/stock-drift`, `/_sidecar/mercadolivre/questions` |
| **Evolution API v2 (WhatsApp)** | `@lid → remoteJidAlt` fix; BR phone normalization; deduplicated order alerts; PIX via WhatsApp; zero-quota pós-venda auto-reply bot | `/_sidecar/webhooks/evolution`, `/_sidecar/evolution/notify-order`, `/_sidecar/evolution/send-pix` |
| **Tax Reform (RFB RTC)** | Optional HTTP bridge to official MIT calculators (`github.com/ReceitaFederal`): NCM catalog audit, 2026/2027 IBS/CBS simulator, XSD & DANFSe PDF | `/_sidecar/rtc/audit-catalog`, `/_sidecar/rtc/simulate`, `/_sidecar/rtc/danfse` |
| **Bacen Pix API v2.11.0** | Multi-PSP mTLS + OAuth2 proxy (`efi`, `inter`, `bb`, `sicoob`, `itau`, `generic-bacen`), EMVCo BR Code CRC16, alphanumeric CNPJ, RTC Split Tributário (`cob.tributo`), `WebhookPix`/`Cob`/`CobV`, unified reconciliation & X.509 cert expiry check in `doctor` | `/_sidecar/pix/cob`, `/_sidecar/pix/cobv`, `/_sidecar/pix/received`, `/_sidecar/webhooks/pix` |
| **OpenBot Bridge** | Signed Webhook Routines (`X-OpenBot-Signature` HMAC-SHA256 & Standard Webhooks), idempotent `429`/`503`/`504` retries, JSON Pointer operational digests, shared Agent Skill (`SKILL.md`), and `erp-sidecar openbot-config` CLI | `/_sidecar/openbot/status`, `/_sidecar/openbot/config`, `/_sidecar/openbot/send`, `/_sidecar/openbot/dispatch-digest` |
| **Observability & UI** | Zero-CDN self-contained Dashboard, `erp-sidecar doctor` CLI diagnostics (`--json`, `--tenant`), JSON & Prometheus metrics, DLQ replay | `/_sidecar/ui`, `/_sidecar/metrics?format=prometheus`, `/_sidecar/webhooks/dlq` |

---

## Built-in MCP Server (Claude, Codex, Grok Build, OpenBot & Antigravity)

ERP Sidecar includes a native **Model Context Protocol (MCP)** server over both **`stdio`** (`erp-sidecar mcp`) and **Streamable HTTP** (`POST /_sidecar/mcp`), exposing **33 rate-safe tools** and **3 resources** across ERP BI (including daily cashflow `erp_bi_cashflow`), customer support, Conta Azul Finance/NFS-e, Tax Reform (RTC), Bacen Pix v2.11.0 (multi-PSP + Tax Split), Mercado Pago, Mercado Livre, WhatsApp (Evolution API), and OpenBot routines.

JSON `stdio` configuration (Claude Desktop, Claude Code, Grok Build — formerly Cursor — & Antigravity):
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

**Codex CLI** (`~/.codex/config.toml` or `npx -y erp-sidecar codex-config` — see [integrations/codex/README.md](./integrations/codex/README.md)):
```bash
codex mcp add erp-sidecar -- npx -y erp-sidecar mcp --provider bling-v3 --mode sandbox
```
```toml
[mcp_servers.erp-sidecar]
command = "npx"
args = ["-y", "erp-sidecar", "mcp", "--provider", "bling-v3", "--mode", "sandbox"]
```

For **OpenBot** setup (MCP `stdio`/HTTP, shared `~/.agents/skills/erp-sidecar/SKILL.md`, and signed Webhook Routine JSON Pointer filters), run `npx -y erp-sidecar openbot-config` or see [integrations/openbot/README.md](./integrations/openbot/README.md).

---

## Contributing & License

Contributions, bug reports, new ERP presets (e.g., Omie, Sankhya), storage adapters (Redis), and BI/n8n templates are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) and open issues.

Distributed under the **MIT License**. See [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md).
