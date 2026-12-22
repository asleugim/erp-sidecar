# OpenBot Integration Guide

> **Notice:** ERP Sidecar is an independent, unofficial open-source project (MIT). [OpenBot](https://github.com/openbot-hub/openbot) is developed independently under its own license. This integration uses exclusively open protocols (MCP `stdio` / Streamable HTTP, the Agent Skills specification, and signed HTTP webhooks) with zero code copied from OpenBot.

ERP Sidecar integrates with **OpenBot** across three complementary surfaces:

1. **Native MCP Server (`stdio` or Streamable HTTP `/_sidecar/mcp`)** — gives OpenBot agents 29 rate-safe tools across Bling v3, Olist/Tiny v3, Conta Azul v2, Mercado Livre, Mercado Pago, Evolution API (WhatsApp), Receita Federal RTC, and OpenBot routines.
2. **OpenBot Agent Skill (`SKILL.md`)** — teaches every OpenBot provider (Claude Code, Codex, Gemini, OpenCode, Grok Build, Cline, Pi, Muse) how to query the zero-quota SQL mirror first and avoid burning ERP rate limits.
3. **Signed OpenBot Webhook Routine Bridge** — pushes verified ERP webhooks (`erp.stock.updated`, `erp.order.created`, `erp.parcela.atualizada`) and zero-quota operational digests (`erp.ops.alert`, `erp.ops.digest`) directly into OpenBot Webhook Routines using OpenBot's exact `X-OpenBot-Timestamp`, `X-OpenBot-Delivery-Id`, and `X-OpenBot-Signature` (`sha256=<hex>`) protocol, with idempotent retries (`429`/`503`/`504`) preserving the exact delivery ID and body bytes.

---

## 1. Connect ERP Sidecar as an MCP Server in OpenBot

Print a ready-to-use configuration tailored to your active provider and mode:

```bash
npx -y erp-sidecar openbot-config --provider bling-v3 --mode sandbox
# or JSON output:
npx -y erp-sidecar openbot-config --json
```

### Option A — Local `stdio` MCP Server (Zero-Config Sandbox or Local Live)
In OpenBot **Settings → MCP Servers → Add server**:
- **Transport:** `stdio`
- **Name:** `erp-sidecar`
- **Command:** `npx`
- **Args:** `["-y", "erp-sidecar", "mcp", "--provider", "bling-v3", "--mode", "sandbox"]`

### Option B — Remote / Docker Streamable HTTP MCP Server
If ERP Sidecar is already running in Docker or on a server (`http://127.0.0.1:8080` or HTTPS):
- **Transport:** `http`
- **URL:** `http://127.0.0.1:8080/_sidecar/mcp`
- **Headers:**
  - `X-Sidecar-Key`: `<YOUR_SIDECAR_ADMIN_KEY>` (required in `GATEWAY_MODE=live`)
  - `X-Tenant-Id`: `default`

---

## 2. Install the OpenBot Agent Skill

OpenBot automatically loads shared Agent Skills from `~/.agents/skills/<name>/SKILL.md` for every provider CLI (and workspace skills from `.agents/skills/` and `.claude/skills/`).

Copy [`skills/erp-sidecar/SKILL.md`](./skills/erp-sidecar/SKILL.md) to:

```bash
mkdir -p ~/.agents/skills/erp-sidecar
cp integrations/openbot/skills/erp-sidecar/SKILL.md ~/.agents/skills/erp-sidecar/SKILL.md
```

---

## 3. Trigger OpenBot Webhook Routines from ERP Sidecar

1. In OpenBot, open an agent or channel **Routine Editor** and set **When to run → Webhook**.
2. Save the routine to generate the **Webhook URL** (`https://hooks.openbot.run/v1/webhooks/...`) and **Signing Secret** (`whsec_...`).
3. Configure ERP Sidecar's `.env`:

```env
OPENBOT_WEBHOOK_URL=https://hooks.openbot.run/v1/webhooks/<routine-id>
OPENBOT_WEBHOOK_SECRET=whsec_<your-routine-secret>
OPENBOT_AUTH_MODE=hmac
OPENBOT_AUTO_FORWARD=true
OPENBOT_EVENT_PREFIX=erp
```

4. Verify your configuration safely without firing a live routine run:

```bash
npx -y erp-sidecar doctor
```

5. Trigger a live or sandbox operational digest (zero ERP API calls):

```bash
curl -X POST http://localhost:8080/_sidecar/openbot/dispatch-digest \
  -H "X-Sidecar-Key: $SIDECAR_ADMIN_KEY"
```

### Recommended OpenBot Routine Filters (JSON Pointer)

| Routine | Event Type (`type`) | JSON Pointer Filters |
| --- | --- | --- |
| **Mercado Livre Oversell Guard** | `erp.ops.alert` | `/alertKind` = `"oversell_risk"`, `/severity` = `"critical"` |
| **ERP Stock Update Triage** | `erp.stock.updated` | `/provider` = `"bling-v3"` (or `"olist-v3"`, `"conta-azul-v2"`) |
| **Daily Ops & Finance Digest** | `erp.ops.digest` | `/tenantId` = `"default"` |
