# Changelog

All notable changes to **ERP Sidecar** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-20

### Added
- Transparent drop-in reverse proxy (`/v3/*` and `/Api/v3/*`) with per-tenant FIFO rate-limiting (`2.5 req/s`, `120k/day` budget) and anti-ban circuit breaker.
- Centralized OAuth 2.0 manager with single-flight refresh lock (prevents `invalid_grant` race conditions) and optional AES-256-GCM encryption at rest.
- Webhook Hub with timing-safe HMAC-SHA256 verification (`X-Bling-Signature-256`), `eventId` deduplication, automatic GET cache invalidation, fan-out delivery retries, and SQLite Dead-Letter Queue (DLQ) with replay.
- Integrated incremental SQL/BI sync engine (`node:sqlite`) with ready-to-query BI views (`vw_sales_daily`, `vw_low_stock_products`, `vw_order_fulfillment`).
- Built-in local Bling v3 Sandbox server and automated 5-step `x-bling-homologacao` CLI runner.
- Sanitized customer-support lookup endpoints (`/_sidecar/assist/*`) and ready-to-use templates for n8n, PostgreSQL/Supabase, and AI/MCP tools.
- Modular `ErpProviderPreset` architecture (`src/providers/`) with `bling-v3` as the built-in flagship provider.
- Full trademark and legal disclaimer (`NOTICE.md`) clarifying non-affiliation with LWSA S/A (CNPJ `02.351.877/0011-24`).
