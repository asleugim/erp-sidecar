# Contributing to ERP Sidecar

Thank you for considering contributing to **ERP Sidecar**! This is an independent, community-driven open-source project (MIT).

> **Trademark reminder:** Bling ([bling.com.br](https://www.bling.com.br/)) is a trademark of **LWSA S/A** (CNPJ `02.351.877/0011-24`). Never use official Bling logos, trademarked brand assets, or wording that implies official endorsement. See [NOTICE.md](./NOTICE.md).

## Development Setup

Requirements: **Node.js >= 22.5** (uses built-in `node:sqlite`, zero native C++ build steps).

```bash
npm install
npm test
npm run dev:sandbox
```

## Architecture Overview

```text
src/
├── config.ts                  # Typed environment configuration (Zod)
├── storage/
│   ├── sqlite-store.ts        # Embedded SQLite persistence (tokens, webhooks, DLQ, SQL/BI mirror)
│   └── crypto.ts              # Optional AES-256-GCM encryption at rest for OAuth tokens
├── core/
│   ├── rate-limiter.ts        # Per-tenant FIFO queue + token bucket (2.5 req/s), daily budget, circuit breaker
│   ├── oauth-manager.ts       # Centralized OAuth2 manager with single-flight refresh lock
│   ├── response-cache.ts      # TTL GET response cache with webhook-driven invalidation
│   ├── proxy.ts               # Transparent Bling v3 reverse proxy with 401/429 backoff retries
│   ├── webhook-hub.ts         # HMAC-SHA256 verification (X-Bling-Signature-256), dedup, fan-out & DLQ
│   └── metrics.ts             # Live JSON + Prometheus metrics registry
├── modules/
│   ├── sync-engine.ts         # Incremental SQL/BI mirror engine + ready-to-query BI views
│   ├── sandbox-server.ts      # Local Bling v3 mock server (rate limit, rotating OAuth, homologation flow)
│   ├── homologation-runner.ts # Automated 5-step x-bling-homologacao runner
│   └── assist-service.ts      # Rate-safe order tracking & stock lookup for WhatsApp/n8n/AI Agents
├── providers/
│   ├── types.ts               # Modular ErpProviderPreset interface
│   ├── bling-v3.ts            # Flagship Bling ERP API v3 preset (LWSA S/A trademark notice)
│   └── index.ts               # Provider preset registry (`erp-sidecar/providers`)
├── server.ts                  # Hono HTTP app wiring all routes together
├── cli.ts                     # CLI entry point (`start`, `homologate`, `sync`)
└── index.ts                   # Public programmatic TypeScript exports
```

## Great Ways to Contribute

- **New ERP / E-commerce Provider Presets (`src/providers/`):** implement `ErpProviderPreset` for other OAuth2 + rate-limited APIs (e.g., Tiny/Olist, Omie, Mercado Livre, Shopee, Conta Azul, HubSpot, QuickBooks) with full trademark attribution and unit tests.
- **New Sync Entities / BI Views:** add support for accounts payable/receivable (`contas/pagar`, `contas/receber`), logistics/shipping, or new SQL views.
- **Storage Adapters:** add PostgreSQL, Supabase, DuckDB, or Redis lock adapters implementing the storage interfaces.
- **Integration Templates:** add n8n workflows, Metabase/Power BI dashboards, Evolution API / WhatsApp flows, or MCP tool definitions under `integrations/`.
- **Bug Fixes & Tests:** add edge-case tests in `tests/` using `vitest`.

## Contribution Quality Policy

We welcome genuine, substantive engineering contributions. Trivial, automated, duplicate, or low-effort PRs (such as cosmetic README edits or metric-farming commits) will be closed without merge.

## Pull Request Checklist

1. Run `npm run typecheck` and `npm test` — both must pass cleanly.
2. Keep changes focused and well-typed (TypeScript `strict: true`).
3. Add unit/integration tests for any new behavior or bug fix.
4. Never commit real credentials, tokens, client secrets, or customer PII.
