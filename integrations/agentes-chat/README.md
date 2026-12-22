# ERP Sidecar + agentes.chat Integration

Independent, **MIT-licensed** interoperability bundle connecting **ERP Sidecar** with **[agentes.chat](https://github.com/agentes-chat/agentes-chat)** over open protocols only:

1. **Custom MCP Connector (ADR 0186 — Streamable HTTP):** connects `agentes.chat` channel agents directly to all **44** ERP Sidecar MCP tools (`/_sidecar/mcp`) with clear read-only vs human-approval boundaries.
2. **Skills Library URL Import:** import [`skills/erp-sidecar/SKILL.md`](./skills/erp-sidecar/SKILL.md) directly by raw GitHub URL (`Settings → Skills → Import from URL`, with optional daily auto-update).
3. **Routine Hooks Bridge (ADR 0106 — Event-Driven Channels):** forwards verified ERP webhooks (Bling v3, Olist/Tiny v3, Conta Azul v2), Bacen Pix v2.11.0 settlements, and zero-quota operational digests into `agentes.chat` routines (`POST /api/hooks/<token>`) with `Idempotency-Key` (24h deduplication), `X-Event-Type` / `X-Event-Key` headers, dot-path `groupBy` (`tenantId` / `groupKey`), and optional `X-Agentes-Signature: sha256=<hex>` HMAC-SHA256 verification.

> **License & Non-Affiliation Boundary:** ERP Sidecar is **MIT** and bundles zero `agentes.chat` (AGPL-3.0) source code. Interoperation uses strictly standard HTTP/JSON Routine Hooks, MCP Streamable HTTP, and Markdown Skills.

---

## Quick Setup (5 minutes)

Generate tailored, copy-paste snippets from your running sidecar or CLI:

```bash
npx erp-sidecar agentes-chat-config --provider bling-v3 --mode live --tenant loja-sp
# Or machine-readable JSON:
npx erp-sidecar agentes-chat-config --json
# Or via HTTP on a running sidecar:
curl http://localhost:8080/_sidecar/agentes-chat/config
```

### 1. Connect the Custom MCP Server (`Settings → Connectors → Add Custom MCP`)

- **Name:** `ERP Sidecar`
- **Transport:** `Streamable HTTP`
- **URL:** `https://<your-erp-sidecar-host>/_sidecar/mcp`
- **Authentication (pick ONE option):**
  - **Option A (Recommended — API Key field):** set API Key to `<YOUR_SIDECAR_ADMIN_KEY>` (sent by `agentes.chat` as `Authorization: Bearer <key>`) and add Custom Header `X-Tenant-Id: default`. **Do not** add `Authorization` in Custom Headers when using the API Key field.
  - **Option B (Custom Headers only):** leave API Key empty and add Custom Headers `X-Sidecar-Key: <YOUR_SIDECAR_ADMIN_KEY>` and `X-Tenant-Id: default`.
- **Reserved Headers (ADR 0186):** never add `host`, `content-length`, `content-type`, `accept`, `mcp-session-id`, `mcp-protocol-version`, or `last-event-id` (max 10 custom headers).

### 2. Configure Tool Approvals (Human-in-the-Loop)

`agentes.chat` supports native approval cards in chat before sensitive tool calls execute. Recommended split (full list in [`connector.template.json`](./connector.template.json)):

- **Auto-approve (28 read-only tools):** `erp_bi_summary`, `erp_sales_daily`, `erp_bi_cashflow`, `erp_low_stock_products`, `erp_lookup_order_status`, `erp_lookup_product_stock`, `erp_ml_stock_drift`, `erp_mp_reconciliation`, `erp_ml_unanswered_questions`, `erp_ca_financial_summary`, `erp_ca_nfse_list`, `erp_ca_cobranca_get`, `erp_ca_nfe_document`, `erp_olist_caixa_saldos`, `erp_olist_nota_document`, `erp_bling_situacoes`, `erp_bling_nfe_document`, `erp_rtc_status`, `erp_rtc_audit_catalog`, `erp_rtc_simulate`, `erp_pix_status`, `erp_whatsapp_status`, `erp_agentes_chat_status`, `erp_agentes_chat_deliveries`, etc.
- **Require human approval (13 mutating / financial / messaging tools):** `erp_mp_create_pix`, `erp_pix_create_cob`, `erp_pix_create_cobv`, `erp_pix_refund`, `erp_whatsapp_send_text`, `erp_whatsapp_notify_order`, `erp_whatsapp_send_pix`, `erp_ml_answer_question`, `erp_ca_cobranca_create`, `erp_ca_revoke_connection`, `erp_openbot_trigger_routine`, `erp_agentes_chat_send_event`, `erp_agentes_chat_send_digest`.

### 3. Import the `erp-sidecar` Skill

1. In `agentes.chat`, open **Settings → Skills → Import from URL**.
2. Paste:
   ```text
   https://raw.githubusercontent.com/asleugim/erp-sidecar/main/integrations/agentes-chat/skills/erp-sidecar/SKILL.md
   ```
3. Optionally enable **daily auto-update** and assign the `erp-sidecar` skill to your ERP/Ops agent.

### 4. Wire Routine Hooks (ADR 0106) for Real-Time Channel Alerts

1. Create a webhook-triggered Routine in your `agentes.chat` channel (e.g. `#ops-alerts` or `#financeiro`).
2. Copy the generated Routine Hook URL (`https://<your-host>/api/hooks/<43-char-token>`).
3. *(Optional, recommended for production)* Configure a signing secret (8–512 non-whitespace chars) on the routine so `agentes.chat` verifies `X-Agentes-Signature: sha256=<hex>`.
4. Set **"Group calls by"** to `tenantId` (or `groupKey`) so multi-company events run on independent routine lines.
5. Configure ERP Sidecar `.env`:

```env
AGENTES_CHAT_WEBHOOK_URL=https://chat.suaempresa.com.br/api/hooks/<43-char-token>
AGENTES_CHAT_WEBHOOK_SECRET=<optional-signing-secret>
AGENTES_CHAT_AUTO_FORWARD=true
AGENTES_CHAT_EVENT_PREFIX=erp
AGENTES_CHAT_GROUP_BY=tenantId
AGENTES_CHAT_MAX_ATTEMPTS=3
AGENTES_CHAT_TIMEOUT_MS=5000
AGENTES_CHAT_RETRY_BASE_DELAY_MS=400
```

6. Verify with zero side effects (no routine triggered, token & secret redacted):

```bash
npx erp-sidecar doctor
```

---

## Protocol Details (ADR 0106 Alignment)

| Feature | ERP Sidecar Behavior |
|---|---|
| **Endpoint** | `POST <AGENTES_CHAT_WEBHOOK_URL>` (`/api/hooks/<token>` redacted as `/api/hooks/[REDACTED]` in all logs/status/doctor) |
| **Idempotency** | Sends `Idempotency-Key` (deterministic `erp-<provider>-<eventId>` on auto-forward); replays exact key + raw body bytes on retries (`429`/`503`/`504`) |
| **HMAC Signing (Optional)** | When `AGENTES_CHAT_WEBHOOK_SECRET` is set, sends `X-Agentes-Signature: sha256=<lowercase-hex>` computed directly over raw UTF-8 body bytes |
| **Event Headers** | Sends `X-Event-Type` and `X-Event-Key` (natively parsed & retained by `agentes.chat`) |
| **Payload Limits** | Hard-rejects payloads > `256 KiB` before sending; flags `bodyTruncationWarning: true` when body exceeds `16,000` chars |
| **Response Handling** | Parses `HTTP 202 { "runId": "...", "duplicate": false }` and persists `runId` + delivery status in SQLite & PostgreSQL/Supabase |

---

## HTTP & MCP Endpoints

- **HTTP:**
  - `GET /_sidecar/agentes-chat/status`
  - `GET /_sidecar/agentes-chat/config`
  - `GET /_sidecar/agentes-chat/deliveries`
  - `POST /_sidecar/agentes-chat/events`
  - `POST /_sidecar/agentes-chat/digest`
  - `POST /_sidecar/agentes-chat/deliveries/:idempotencyKey/retry`
- **MCP Tools:**
  - `erp_agentes_chat_status`
  - `erp_agentes_chat_send_event`
  - `erp_agentes_chat_send_digest`
  - `erp_agentes_chat_deliveries`
