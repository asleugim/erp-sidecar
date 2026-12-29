# Changelog

All notable changes to **ERP Sidecar** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- The MCP HTTP overview and `tools/list` now omit both admin-only tools for tenant API keys. The overview count reflects the filtered list.

## [0.10.0] - 2026-12-28

### Added
- **Bacen Pix API v2.11.0 — Phase 2: Pix Automático, `/lotecobv`, MED Alerts & 7 Additional Brazilian PSP Presets (#42, closes #30)** (`src/providers/pix-psps.ts`, `src/modules/bacen-pix-service.ts`, `src/server.ts`, `src/modules/mcp-server.ts`, `src/modules/dashboard-ui.ts`, `src/storage/sqlite-store.ts`, `src/storage/postgres-store.ts`, `integrations/sql/postgres-supabase-schema.sql`, `NOTICE.md`):
  - **Pix Automático (`/locrec`, `/rec`, `/solicrec`, `/cobr`):** full support for recurrence locations (`POST /locrec`, `GET /locrec/{id}`, `DELETE /locrec/{id}/idRec`), recurring mandates (`POST /rec`, `GET /rec`, `GET/PATCH /rec/{idRec}` with `recebedor.convenio`, mutually exclusive `valorRec`/`valorMinimoRecebedor`, `politicaRetentativa`, and IN RFB 2229/2024 alphanumeric CNPJ), consent requests (`POST /solicrec`, `GET/PATCH /solicrec/{idSolicRec}` with alphanumeric ISPB `^[0-9A-Z]{8}$` and `encerramento.rejeicao.codigo` incl. `AP15` / `motivo`), recurring charges (`POST/PUT/GET/PATCH /cobr` with `ajusteDiaUtil`, v2.11.0 Split Tributário via `RtcBridgeService`, and `POST /cobr/{txid}/retentativa/{data}` enforcing `PERMITE_3R_7D`), and official recurrence webhooks (`PUT /webhookrec`, `PUT /webhookcobr`, `POST /_sidecar/webhooks/pix/rec`, `POST /_sidecar/webhooks/pix/cobr`).
  - **Batch Due-Date Charges (`/lotecobv`):** `PUT /lotecobv/{id}`, `PATCH /lotecobv/{id}`, `GET /lotecobv/{id}`, and `GET /lotecobv` with per-item `CRIADA`/`EM_PROCESSAMENTO`/`NEGADA` status tracking, automatic mirroring of valid items into `pix_charges`, and RFC 7807 `problema.violacoes[]` reporting.
  - **7 New Brazilian PSP Presets (13 total):** **Sicredi** (`sicredi`), **Bradesco** (`bradesco`), **Santander** (`santander`), **BTG Pactual** (`btg`), **C6 Bank** (`c6`), **PagBank** (`pagbank`), and **Cora** (`cora`) with verified official docs URLs, OAuth2 auth styles, and expanded Bacen v2.11.0 scopes (zero proprietary bank SDKs bundled).
  - **MED Alerts, MCP Tools & Web Console Sub-View:** `GET /pix?finalidadeMED=true` filtering (`/_sidecar/pix/received?finalidadeMED=true`, `/_sidecar/pix/med`, and sandbox simulator) with deduplicated MED alert forwarding to **OpenBot** (`erp.pix.med_alert`), **agentes.chat** (`erp.pix.med_alert`), and **Evolution API** (`EVOLUTION_ALERT_NUMBER`); 2 new MCP tools (`erp_pix_create_rec`, `erp_pix_schedule_cobr` — **46 total MCP tools**, covered by the Human-in-the-Loop Write Approval Gate); SQLite + PostgreSQL/Supabase parity (`pix_recurrences`, `pix_recurring_charges`, `pix_cobv_batches` — **26 tables with RLS**); and a **Pix Automático** sub-view in `/_sidecar/ui`.
- **Expanded Verification Suite:** grew from 78 to **84 automated Vitest tests** covering Pix Automático, `/lotecobv`, live mocked Sicredi OAuth2/mTLS HTTP, MED alert deduplication, MCP lockstep, and PostgreSQL/Supabase RLS parity.

### Security
- **Protected dynamic route values & exception messages in access/error logs (#41, part of #32 — thanks `@freezweb`):** access and unhandled-error logs now emit registered route templates instead of caller-controlled raw path segments and omit raw exception messages (`src/core/log-route.ts`, `src/server.ts`).

### Dependencies
- Bumped `hono` from `5.0.3` to `5.0.5` in `package-lock.json` (#40).

## [0.9.0] - 2026-12-26

### Added
- **Native MCP Prompts & Human-in-the-Loop Write Approval Gate (#38)** (`src/modules/mcp-server.ts`, `src/server.ts`, `src/modules/dashboard-ui.ts`, `src/storage/sqlite-store.ts`, `src/storage/postgres-store.ts`, `integrations/sql/postgres-supabase-schema.sql`):
  - Full JSON-RPC 2.0 `prompts/list` and `prompts/get` over both `stdio` and Streamable HTTP (`/_sidecar/mcp`) with 4 curated, zero-quota-first operational playbooks (`daily-ops-briefing`, `triage-ml-oversell`, `reconcile-payments`, `tax-reform-readiness`) and strict multi-tenant isolation.
  - Configurable Human-in-the-Loop approval gate (`SIDECAR_MCP_REQUIRE_APPROVAL_FOR_WRITES`, `SIDECAR_MCP_APPROVAL_TTL_SEC`, `SIDECAR_MCP_APPROVAL_MIN_BRL`) covering all 13 write/financial MCP tools with canonical SHA-256 argument digests, secret-redacted previews, single-use atomic consumption, automatic TTL expiration (`410 Gone`), BRL auto-approval thresholds, admin-only REST endpoints (`/_sidecar/mcp/approvals`, `/_sidecar/mcp/approvals/audit`, `/:id/approve`, `/:id/reject`), interactive controls in `/_sidecar/ui`, and immutable SQLite/PostgreSQL audit logging (`mcp_pending_approvals`, `mcp_approval_audit_log`).
- **Compliance / LGPD (Lei nº 13.709/2018) — DSAR Anonymization, Retention TTL Pruning & MCP PII Masking Mode (#33)** (`src/modules/privacy.ts`, `src/storage/sqlite-store.ts`, `src/storage/postgres-store.ts`, `src/modules/mcp-server.ts`, `src/server.ts`, `src/cli.ts`, `integrations/sql/postgres-supabase-schema.sql`):
  - Strictly admin-only (`SIDECAR_ADMIN_KEY`, fail-closed `403` when unset or called by tenant keys) Right-to-Erasure API (`POST /_sidecar/privacy/anonymize`) that deterministically scrubs customer PII across `sync_contacts`, `sync_orders`, `sync_payments`, `pix_charges`, `whatsapp_messages`, `sync_accounts_payable`, and `sync_accounts_receivable` (columns + `raw_json`) while preserving exact numeric totals and dates in `vw_sales_daily`, `vw_cashflow_daily`, and `vw_payment_reconciliation`.
  - Configurable retention TTL pruning (`SIDECAR_RETENTION_DAYS_WEBHOOKS`, `SIDECAR_RETENTION_DAYS_WHATSAPP`, `SIDECAR_RETENTION_DAYS_OPENBOT`, `SIDECAR_RETENTION_PRUNE_INTERVAL_HOURS`), `POST /_sidecar/privacy/prune` (with `dryRun`), CLI command `erp-sidecar privacy prune`, and immutable `privacy_audit_log` (SHA-256 subject digest only, never storing erased PII; **24 tables with RLS** in `postgres-supabase-schema.sql`).
  - MCP PII minimization mode (`SIDECAR_MCP_MASK_PII=true`) masking CPF/CNPJ (`***.456.789-**`), emails, phone numbers, WhatsApp JIDs, and customer/debtor names in MCP tool outputs before data reaches external LLM providers.
- **Expanded Verification Suite:** grew from 73 to **78 automated Vitest tests** covering MCP Prompts, Human-in-the-Loop write approvals, LGPD DSAR anonymization, BI view preservation, retention TTL pruning, MCP PII masking, and PostgreSQL/Supabase RLS parity.

## [0.8.0] - 2026-12-23

### Added
- **Bling API v3.59 Full Compatibility Audit (P0/P1/P2)** (`src/core/oauth-manager.ts`, `src/core/proxy.ts`, `src/core/rate-limiter.ts`, `src/core/webhook-hub.ts`, `src/modules/sync-engine.ts`, `src/modules/sandbox-server.ts`, `src/modules/mcp-server.ts`, `src/server.ts`):
  - Full OAuth2 token lifecycle compliance including refresh token rotation, `401` auto-recovery, and official Bling v3.59 error contract parsing (`error.type`, `error.fields[]`, `SERVER_ERROR`/`TOO_MANY_REQUESTS` retry semantics).
  - Expanded Bling v3.59 rate-limiter controls, webhook HMAC-SHA256 verification and `v1` event envelope mapping, and SQL/BI sync coverage (orders, products, stock, contacts, NF-e/NFC-e, and receivables/payables).
  - Two new Bling MCP tools and full Bling v3.59 sandbox parity across SQLite and PostgreSQL/Supabase.
- **Olist ERP / Tiny v3 Full Compatibility Audit (v3.1.15–v3.1.27, P0/P1/P2)** (`src/providers/olist-v3.ts`, `src/modules/olist-service.ts`, `src/modules/olist-sandbox-server.ts`, `src/modules/sync-engine.ts`, `src/core/proxy.ts`):
  - Full alignment with Olist ERP v3 pagination (`offset`/`limit`), OIDC Keycloak token refresh, rate-limiting tiers, structured `detalhes[]` error handling, and webhook payload parsing (`product.price_updated`, `order.tracking_updated`, stock, and fiscal events).
  - Enhanced Olist service endpoints, sandbox fidelity, and incremental SQL/BI mirroring.
- **Conta Azul API v2 Full Compatibility Audit (v2.1.2026.12.22, P0/P1/P2)** (`src/providers/conta-azul-v2.ts`, `src/modules/conta-azul-service.ts`, `src/modules/conta-azul-sandbox-server.ts`, `src/modules/sync-engine.ts`, `src/core/oauth-manager.ts`):
  - Complete financial mirror (`contas-a-receber`, `contas-a-pagar`, `parcelas`, `centros-de-custo`, `categorias`, `contas-financeiras`), Pix/boleto charges (`cobrancas`), sales/NF-e sync, and AWS Cognito OAuth2 single-flight refresh with cold sandbox concurrency coalescing.
  - Five new Olist/Conta Azul MCP tools (**44 total MCP tools**, synchronized across `src/modules/mcp-server.ts`, `integrations/mcp/tool-definitions.json`, `integrations/agentes-chat/`, and `integrations/openbot/`).
- **Expanded Verification Suite:** grew from 64 to **73 automated Vitest tests** covering Bling v3.59, Olist v3, Conta Azul v2, concurrent OAuth token refresh, webhook delivery/extraction, and MCP tool schema lockstep.

## [0.7.0] - 2026-12-22

### Added
- **Native agentes.chat Integration (ADR 0106 Routine Hooks, ADR 0186 Custom MCP Connector, Approvals & Skills URL — Pure MIT)** (`src/modules/agentes-chat-service.ts`, `src/storage/crypto.ts`, `src/server.ts`, `src/modules/mcp-server.ts`, `src/modules/doctor.ts`, `src/cli.ts`, `src/modules/dashboard-ui.ts`, `integrations/agentes-chat/`):
  - Routine Hook bridge implementing `POST /api/hooks/<43-char-token>` with fail-closed URL validation and automatic `/api/hooks/[REDACTED]` redaction, `Idempotency-Key` (24h dedup), `X-Event-Type` & `X-Event-Key` headers, optional `X-Agentes-Signature: sha256=<hex>` direct-raw-body HMAC-SHA256 verification, `groupBy` dot-path envelopes (`tenantId` / `groupKey`), 256 KiB hard body limit, 16,000-char `bodyTruncationWarning`, `{ runId, duplicate }` parsing, and idempotent `429`/`503`/`504` retries.
  - Real-time ERP webhook & Bacen Pix settlement auto-forwarding plus zero-quota operational digest (`POST /_sidecar/agentes-chat/digest`) and manual replay (`POST /_sidecar/agentes-chat/deliveries/:idempotencyKey/retry`).
  - Full `agentes_chat_deliveries` persistence in SQLite and PostgreSQL/Supabase (21 tables with RLS in `integrations/sql/postgres-supabase-schema.sql`).
  - Four new MCP tools (`erp_agentes_chat_status`, `erp_agentes_chat_send_event`, `erp_agentes_chat_send_digest`, `erp_agentes_chat_deliveries` — **37 total MCP tools**), `erp-sidecar agentes-chat-config [--json]` CLI command, zero-leak `integration.agentes_chat` check in `erp-sidecar doctor`, and a dedicated **agentes.chat** tab (`A` shortcut) in `/_sidecar/ui`.
  - Ready-to-import assets: URL-importable `integrations/agentes-chat/skills/erp-sidecar/SKILL.md`, `integrations/agentes-chat/connector.template.json` (with 22 read-only / 3 sync / 12 human-approval tool split verified in CI), and `integrations/agentes-chat/README.md`.
- **Enterprise Runtime Hardening & Observability** (`src/server.ts`, `src/core/proxy.ts`, `src/core/metrics.ts`, `src/cli.ts`, `src/storage/sqlite-store.ts`, `src/storage/postgres-store.ts`, `Dockerfile`):
  - Kubernetes readiness probe (`GET /_sidecar/ready`) with storage health checks, graceful drain mode (`beginDrain()` / `isDraining()`), `SHUTDOWN_TIMEOUT_MS`, HTTP keep-alive/header/request timeouts, and container `HEALTHCHECK`.
  - `AbortController` upstream HTTP timeouts (`UPSTREAM_TIMEOUT_MS` → `504 Gateway Timeout`), `X-Request-Id` correlation & sanitization, security headers (`CSP`, `nosniff`, `frame-ancestors 'none'`), `413 Payload Too Large` body guard (`MAX_REQUEST_BODY_BYTES`), structured JSON `404`/`500` & secret-free access logs (`LOG_FORMAT`).
  - Prometheus/OpenMetrics HTTP latency histograms & Node.js runtime gauges, SQLite WAL/`busy_timeout`/`foreign_keys` PRAGMAs, PostgreSQL `pool.on("error")` & `statement_timeout`, and bounded `contaAzulWatermarks`.

### Security & Supply Chain
- **SLSA Level 3 Release Provenance & CODEOWNERS** (`.github/workflows/signed-release.yml`, `.github/CODEOWNERS`): added `slsa-framework/slsa-github-generator` (`generator_generic_slsa3.yml`) + GitHub build provenance attestations alongside Sigstore Cosign keyless signatures.

## [0.6.0] - 2026-12-22

### Added
- **Bacen Pix API v2.11.0 Multi-PSP Gateway (`github.com/bacen/pix-api`)** (`src/providers/pix-psps.ts`, `src/modules/bacen-pix-service.ts`, `src/server.ts`, `src/modules/mcp-server.ts`, `src/modules/doctor.ts`, `src/modules/dashboard-ui.ts`) — closes #20 (Phase 1; Phase 2 tracked in #30):
  - Declarative multi-PSP preset registry (`generic-bacen`, `efi`, `inter`, `bb`, `sicoob`, `itau`) with zero-dependency native `node:https` mTLS transport (`rejectUnauthorized: true`, PEM & PFX/P12 via file or base64 env) and Single-Flight OAuth 2.0 `client_credentials` lock + automatic `401` refresh & `429 Retry-After` retries + RFC 7807 error parser (`violacoes[]`).
  - Official `v2.11.0` immediate (`PUT /cob/{txid}`) and due-date (`PUT /cobv/{txid}`) charges, EMVCo BR Code (Pix Copia e Cola) generator with CRC16-CCITT checksum, **alphanumeric CNPJ** support (IN RFB 2229/2024, `^[0-9A-Z]{14}$`), and **Split Tributário (`cob.tributo` / `valorLiquidoEstimado`)** integrated directly with `RtcBridgeService` (`autoTaxSplit: true`).
  - Official Bacen webhooks (`POST /_sidecar/webhooks/pix` & `/_sidecar/webhooks/pix/pix`) supporting `WebhookPix` (`pix[]`), `WebhookCob` (`cobs[]`), `WebhookCobV` (`cobsv[]` including `CONCLUIDA_POR_OUTRO_ARRANJO`), PSP registration handshakes, `endToEndId` deduplication, unified ERP reconciliation in `sync_payments` (`provider="bacen-pix"` → `vw_payment_reconciliation`), and OpenBot `erp.pix.received` forwarding.
  - Full `pix_charges` persistence in SQLite and PostgreSQL/Supabase (with RLS), 4 new MCP tools (`erp_pix_status`, `erp_pix_create_cob`, `erp_pix_create_cobv`, `erp_pix_refund` — **33 total MCP tools**), X.509 mTLS certificate expiration inspection in `erp-sidecar doctor`, and a dedicated **Pix Bacen · v2.11** tab in `/_sidecar/ui` (with `P` keyboard shortcut).
- **Codex CLI MCP support & Grok Build client naming update** (`src/modules/codex-config.ts`, `src/cli.ts`, `src/server.ts`, `src/modules/dashboard-ui.ts`, `integrations/codex/`):
  - Added `erp-sidecar codex-config [--json]` CLI command, `GET /_sidecar/codex/config` endpoint, ready-to-use `integrations/codex/config.toml` + `README.md` (`stdio` & Streamable HTTP with `bearer_token_env_var = "SIDECAR_ADMIN_KEY"` + `codex mcp add`), and a copyable Codex TOML card in `/_sidecar/ui`.
  - Updated MCP client references across UI, CLI help, and READMEs to reflect **Grok Build** (formerly Cursor) and **Codex**.

### Security
- **Enforced strict multi-tenant isolation on `POST /_sidecar/mcp`** (`src/modules/mcp-server.ts`, `src/server.ts`): tenant-scoped API keys (`SIDECAR_TENANT_KEYS`) are now bound to their assigned tenant across all MCP tools and resources, blocked from accessing other tenants via `args.tenantId`/`args.tenant`, and blocked from calling admin-only tools/resources (`erp_list_webhook_dlq`, `erp_gateway_metrics`, `sidecar://status/overview`).
- **Protected `GET /_sidecar/oauth/status` with `SIDECAR_ADMIN_KEY`** (`src/server.ts`): corrected `ADMIN_ONLY_PATHS` so tenant-scoped API keys receive HTTP `403` and cannot enumerate OAuth token metadata across tenants.

### Changed & Fixed
- **Single source of truth for version & legal disclosures** (`src/version.ts`, `src/legal.ts`): unified `APP_VERSION`, `APP_MINOR_LABEL`, `APP_USER_AGENT`, and `LEGAL_NOTICE_TEXT` across HTTP endpoints, CLI banner, Dashboard UI, OpenBot User-Agent, and MCP `initialize` (`serverInfo.version`), locked in CI via Vitest parity assertions.
- **Synced `integrations/mcp/tool-definitions.json`** with all **33 live MCP tools** and **3 resources** (correcting `defaultBaseUrl` to `http://localhost:4189` and `erp_bi_cashflow` filters to `from`/`to`/`limit`).
- **Graceful mTLS shutdown & diagnostics polish:** `runtime.close()` now destroys the Bacen Pix keep-alive `https.Agent`, `doctor` excludes internal `pix:<tenant>` tokens from ERP token counts, `.github/workflows/publish-mcp-registry.yml` polls npm propagation before publishing, and `tests/sidecar.test.ts` constructs Standard Webhooks `whsec_` test fixtures dynamically.
- **Rewrote `README.md` and `README.en.md`** for clarity, architecture overview, quickstart flows, and contributor onboarding.

## [0.5.0] - 2026-12-21

### Added
- **Native OpenBot Integration (MIT, open-protocols only)** (`src/modules/openbot-service.ts`, `src/storage/crypto.ts`, `src/server.ts`, `src/modules/mcp-server.ts`, `src/modules/doctor.ts`, `src/cli.ts`, `src/modules/dashboard-ui.ts`, `integrations/openbot/`):
  - Signed **OpenBot Webhook Routine** bridge implementing `X-OpenBot-Timestamp`, `X-OpenBot-Delivery-Id`, and `X-OpenBot-Signature` (`sha256=<hex>` over `<timestamp>.<deliveryId>.<body>`), plus optional **Standard Webhooks v1** (`webhook-signature: v1,<base64>`) and `Authorization: Bearer` modes.
  - Idempotent retries on HTTP `429`, `503`, and `504` preserving the exact `deliveryId` and raw wire body bytes across attempts with fresh timestamps/signatures, plus manual replay (`POST /_sidecar/openbot/deliveries/:deliveryId/retry`).
  - Asynchronous ERP webhook auto-forwarding (`OPENBOT_AUTO_FORWARD=true`) with deterministic `deliveryId`s and a zero-quota operational digest dispatcher (`POST /_sidecar/openbot/dispatch-digest`) exposing JSON Pointer-filterable fields (`/alertKind`, `/severity`, `/provider`, `/tenantId`).
  - Full `openbot_deliveries` persistence in both **SQLite** and **PostgreSQL / Supabase** (with RLS in `integrations/sql/postgres-supabase-schema.sql`).
  - Two new native MCP tools (`erp_openbot_status`, `erp_openbot_trigger_routine` — **29 total MCP tools**), `erp-sidecar openbot-config [--json]` CLI command, non-destructive `integration.openbot` check in `erp-sidecar doctor` (with full secret/path-token redaction), and a dedicated **OpenBot** tab in `/_sidecar/ui`.
  - Ready-to-use OpenBot artifacts: shared Agent Skill (`integrations/openbot/skills/erp-sidecar/SKILL.md`), Marketplace plugin template (`integrations/openbot/plugin.template.json`), and setup guide (`integrations/openbot/README.md`).

## [0.4.0] - 2026-12-21

### Added
- **`erp-sidecar doctor` CLI diagnostics command** (`src/modules/doctor.ts`, `src/cli.ts`, `storage.checkHealth()`) — verifies Node.js version (`>=22.5`), active ERP provider and credentials, SQLite/PostgreSQL connectivity, OAuth2 token status & expiry per `--tenant`, encryption/admin-key hardening, and webhook secrets with redacted secret output plus machine-readable `--json` mode and CI-friendly exit codes (`0` healthy, `1` critical failure) (PR #28, closes #12 — thanks `@pedrohfonsecad-jpg`).
- **Accounts Payable & Receivable sync + Daily Cashflow BI view (`vw_cashflow_daily`)** (`src/modules/sync-engine.ts`, `src/storage/sqlite-store.ts`, `src/storage/postgres-store.ts`, `integrations/sql/postgres-supabase-schema.sql`, `src/server.ts`, `src/modules/mcp-server.ts`):
  - Mirrors `/contas/pagar` & `/contas/receber` (Bling v3), `/contas-pagar` & `/contas-receber` (Olist v3), and `/v1/financeiro/eventos-financeiros/...` (Conta Azul v2) into `sync_accounts_payable` and `sync_accounts_receivable` tables (SQLite + PostgreSQL/Supabase with RLS).
  - Adds the `vw_cashflow_daily` SQL view aggregating daily inflows, outflows, open receivables/payables, overdue balances, and net cashflow.
  - Exposes `GET /_sidecar/bi/cashflow` and the native MCP tool `erp_bi_cashflow` (**27 total MCP tools**) (PR #29, closes #8 — thanks `@pedrohfonsecad-jpg`).

## [0.3.1] - 2026-12-21

### Security
- **Fail-closed `live` mode:** protected `/_sidecar/*` control-plane routes and ERP proxy routes (`/v3/*`, `/v1/*`, `/Api/v3/*`, `/public-api/v3/*`) now reject unauthenticated requests with HTTP `403` when `GATEWAY_MODE=live` and neither `SIDECAR_ADMIN_KEY` nor `SIDECAR_TENANT_KEYS` is configured (explicit opt-out via `SIDECAR_ALLOW_UNAUTHENTICATED_LIVE=true`).
- **Tenant-scoped authorization & allowlist:** added `SIDECAR_ALLOWED_TENANTS` allowlist and `SIDECAR_TENANT_KEYS` JSON map binding per-tenant API keys strictly to their assigned tenant while blocking cross-tenant requests and global admin routes (`403`).
- **Header-only webhook token auth:** removed `?token=` URL query-string acceptance on `/_sidecar/webhooks/olist`, `/_sidecar/webhooks/mercadolivre`, and `/_sidecar/webhooks/evolution` (now returning HTTP `400` with explicit guidance to use HTTP headers) to prevent webhook secrets from appearing in proxy or access logs.
- **Supply-chain hardening:** upgraded AES-256-GCM key derivation to cached `scrypt` (`src/storage/crypto.ts`), hardened Supabase hostname TLS detection (`src/storage/postgres-store.ts`), replaced trailing-slash regexes with linear-time `stripTrailingSlashes`, added `fast-check` property-based fuzzing (`tests/fuzz.test.ts`), pinned Docker base image by `sha256` digest, and automated keyless OIDC npm Provenance + Sigstore Cosign signed releases.

## [0.3.0] - 2026-12-21

### Added
- Full **Conta Azul API v2 (`conta-azul-v2`)** provider integration (`src/providers/conta-azul-v2.ts`, `src/modules/conta-azul-sandbox-server.ts`, `src/modules/conta-azul-service.ts`):
  - AWS Cognito OAuth 2.0 + SPA `#/oauth/authorize?...` hash URL support, structured `OAuthTokenError` (`error_subtype`), and connection revocation (`DELETE /_sidecar/oauth/revoke` → `DELETE /oauth/connections/{id_empresa}`).
  - Official `X-CA-Signature-256` HMAC-SHA256 verification (`POST /_sidecar/webhooks/conta-azul`) using the literal `whsec_` signing key over raw bytes, 5-minute anti-replay window, 24-hour dual-`v1` secret rotation, verified against Conta Azul's official 425-byte documentation test vector.
  - Drop-in `/v1/*` proxy with pre-flight `<=15d` NFS-e date-range guard and automatic multi-window NFS-e chunking (`GET /_sidecar/conta-azul/nfse`).
  - Financial summary endpoint (`GET /_sidecar/conta-azul/financial-summary`) exposing bank accounts with `conciliacoes_pendentes` plus receivables/payables with derived statuses (`ATRASADO`, `RECEBIDO_PARCIAL`), and synchronous entry creation (`POST /_sidecar/conta-azul/financial-entry` → HTTP `201`).
  - Sync Engine normalization for `{ items }` and `{ itens }` payloads with deterministic UUID → numeric ID hashing, full local `ContaAzulSandboxServer`, and 3 new native MCP tools (`erp_ca_financial_summary`, `erp_ca_nfse_list`, `erp_ca_revoke_connection` → **26 total MCP tools**).
  - Explicit legal & trademark disclosure for **Conta Azul Software Ltda. (CNPJ `05.206.246/0001-38`)** and **Contaazul Instituição de Pagamento Ltda. (CNPJ `47.381.104/0001-57`)** across `NOTICE.md`, `README.md`, `README.en.md`, CLI banner, and `/_sidecar/ui`.
- Redesigned `/_sidecar/ui` Developer Console with sidebar/topbar navigation, dark & light theme toggle, `Ctrl+K` / `Cmd+K` Command Palette + keyboard shortcuts (`1–9`, `R`, `T`), accessible `:focus-visible` outlines, pure-SVG daily revenue chart, searchable synced orders, **Live Proxy Inspector** (`HTTP status`, `CACHE HIT`/`MISS`, queue & latency ms), dedicated **Conta Azul v2** Finance & NFS-e panel, structured Pós-Venda cards, and a searchable 26-tool MCP explorer.
- Automated Vitest regression check that compiles the embedded `/_sidecar/ui` `<script>` via `new Function(...)` to catch template-literal JS syntax regressions in CI.
- Refreshed desktop demo GIF (`docs/assets/erp-sidecar-demo.gif`) and 6 high-resolution console screenshots in `README.md` and `README.en.md`.
- TensorBlock MCP Index discovery badge (PR #24, thanks `@wilsonccccc`).

### Fixed
- Constructed the official Conta Azul public documentation HMAC test vector dynamically in `tests/sidecar.test.ts` so the shared `whsec_` prefix does not trigger false-positive Stripe secret-scanning alerts on forks or PRs.

## [0.2.0] - 2026-12-20

### Added
- Multi-arch Docker GHCR workflow (`.github/workflows/docker-ghcr.yml` publishing `ghcr.io/asleugim/erp-sidecar` for `linux/amd64` & `linux/arm64`), full English documentation (`README.en.md`), status badges, and PR/issue templates.
- Full **Evolution API v2 (WhatsApp)** integration (`src/modules/evolution-service.ts` & `integrations/n8n/evolution-proactive-order-alerts.workflow.json`): Brazilian phone normalization (auto DDI `55`), WhatsApp LID migration fix (`@lid` → `remoteJidAlt`), `fromMe`/`@g.us`/`status@broadcast` guards, `data.key.id` deduplication, outbound anti-ban pacing queue (`EVOLUTION_MIN_DELAY_MS`), `/chat/whatsappNumbers` validation, `/webhook/set` provisioning with custom security header, deduplicated ERP order-status notifications (`/_sidecar/evolution/notify-order`), Mercado Pago PIX → WhatsApp (`/_sidecar/evolution/send-pix`), zero-quota pós-venda auto-reply bot, `whatsapp_messages` table (SQLite & PostgreSQL/Supabase with RLS), Dashboard UI tab, and 4 new MCP tools (`23` total).
- Full **Mercado Livre** integration (`src/providers/mercado-livre.ts`, `src/modules/mercadolivre-service.ts`): OAuth 2.0 + RFC 7636 PKCE (`S256`) with single-flight rotating refresh-token lock (6h access / 6m refresh), `<500ms` fast-ACK async webhook receiver (`POST /_sidecar/webhooks/mercadolivre`) with `application_id`/`ML_WEBHOOK_TOKEN` guard & `/missed_feeds` recovery, `sync_ml_items` & `sync_ml_questions` tables + **`vw_ml_stock_drift`** BI view (SQLite & PostgreSQL/Supabase) detecting `OVERSELL_RISK` / `PRICE_MISMATCH` against Bling/Olist SKUs with 1-click ERP → ML stock push (`PUT /items/{id}`), pre-sale Q&A hub enriched with live ERP stock/price, Dashboard UI tab, 4 new MCP tools (`19` total), and explicit trademark disclosure for **Ebazar.com.br Ltda. (CNPJ `03.007.331/0001-41`)**.
- Full **Mercado Pago** integration (`src/modules/mercadopago-service.ts`): official `x-signature` HMAC manifest verification (`id:<lowercase_data.id>;request-id:<x-request-id>;ts:<ts>;`), mandatory `X-Idempotency-Key` PIX & Refund creation, Checkout Pro preferences, HTTP `429` `Retry-After` retries, `sync_payments` table + **`vw_payment_reconciliation`** BI view (SQLite & PostgreSQL/Supabase) joining Bling/Olist orders with Mercado Pago fees/net amounts, Dashboard UI tab, 3 new MCP tools (`15` total), and explicit trademark disclosure for **Mercado Pago Instituição de Pagamento Ltda. (CNPJ `10.573.521/0001-91`)**.
- Full **Olist ERP API v3 (formerly Tiny ERP)** provider (`olist-v3`): Keycloak OAuth2 (form-body client credentials, 4h access / 24h refresh lock), `limit`/`offset` sync normalization (`itens`/`paginacao`), `/public-api/v3/*` proxy alias, `POST /_sidecar/webhooks/olist`, `OlistSandboxServer` with `X-RateLimit-*` headers, and explicit trademark disclosure for **Olist Serviços Digitais LTDA (CNPJ `18.552.346/0001-68`)**.
- Optional **Receita Federal Tax Reform (RTC — LC 214/2025)** HTTP bridge (`src/modules/rtc-bridge.ts` + `docker-compose.rtc.yml`): catalog NCM fiscal audit, Regime Regular & Simples Nacional IBS/CBS observability simulator (with 2026 vs >=2027 `aliquotasNominais` rules), Unified Tax Base calculator, XSD XML validation, DANFSe PDF proxy, Dashboard UI tab, and 3 new MCP tools (`12` total).
- Fast-ACK asynchronous webhook fan-out (`WEBHOOK_ASYNC_FANOUT=true`) guaranteeing HTTP `202` in <20ms to comply with Bling's strict 5-second webhook timeout and prevent 3-day retry disablement.
- Full support for all 7 official Bling API v3 webhook resources (`order`, `product`, `stock`, `virtual_stock` with `vinculoComplexo` >200-component resync trigger, `product_supplier`, `invoice`, `consumer_invoice`) plus `*.deleted` mirror synchronization.
- Automatic multi-tenant `companyId -> tenantId` webhook routing discovered via `GET /empresas/me/dados-basicos`.
- Pre-flight 1-year date-range filter validator (`*Inicial` / `*Final` params) preventing wasted quota and IP-ban error bursts per `developer.bling.com.br/limites`.
- True incremental sync mode (`mode: "incremental"` using `dataAlteracaoInicial` / `dataEmissaoInicial` watermarks + automatic <=360-day chunking).
- Public-app compliant friendly HTML UI on `GET /_sidecar/oauth/callback` for both authorization success and error states (while preserving JSON via `?format=json` or `Accept: application/json`).
- Authentic Bling homologation simulation in Sandbox: intentional mid-flow `401` token revocation (verifying automatic `refresh_token` recovery), OpenAPI `204 No Content` responses, dynamic `nome`/`descricao` -> `"Copo"`, and SLA audit (`<=10s` total / `<=2s` per step).

## [0.1.0] - 2026-12-20

### Added
- Transparent drop-in reverse proxy (`/v3/*` and `/Api/v3/*`) with per-tenant FIFO rate-limiting (`2.5 req/s`, `120k/day` budget) and anti-ban circuit breaker.
- Centralized OAuth 2.0 manager with single-flight refresh lock (prevents `invalid_grant` race conditions) and optional AES-256-GCM encryption at rest.
- Webhook Hub with timing-safe HMAC-SHA256 verification (`X-Bling-Signature-256`), `eventId` deduplication, automatic GET cache invalidation, fan-out delivery retries, and SQLite Dead-Letter Queue (DLQ) with replay.
- Integrated incremental SQL/BI sync engine (`node:sqlite`) with ready-to-query BI views (`vw_sales_daily`, `vw_low_stock_products`, `vw_order_fulfillment`).
- Built-in local Bling v3 Sandbox server and automated 5-step `x-bling-homologacao` CLI runner.
- Lightweight self-contained Web Dashboard UI at `/_sidecar/ui` (quota progress bar, queue depth, circuit breaker state, BI/low-stock tables, customer-support lookup, DLQ 1-click replay, and MCP setup guide).
- Native PostgreSQL / Supabase storage adapter (`STORAGE_DRIVER=postgres` + `DATABASE_URL`), Supavisor-compatible with partial indexes, BI views, and RLS hardening SQL.
- Built-in native MCP (Model Context Protocol) server over both `stdio` (`erp-sidecar mcp`) and Streamable HTTP (`POST /_sidecar/mcp`) with 9 rate-safe tools and 3 resources.
- Sanitized customer-support lookup endpoints (`/_sidecar/assist/*`) and ready-to-use templates for n8n, PostgreSQL/Supabase, and AI/MCP tools.
- Modular `ErpProviderPreset` architecture (`src/providers/`) with `bling-v3` as the built-in flagship provider.
- Full trademark and legal disclaimer (`NOTICE.md`) clarifying non-affiliation with LWSA S/A (CNPJ `02.351.877/0011-24`).
