# Codex CLI Integration Guide

ERP Sidecar works natively with **Codex** over both **`stdio`** and **Streamable HTTP (`/_sidecar/mcp`)**, exposing all **33 rate-safe ERP, Pix Bacen v2.11.0, Mercado Livre, Mercado Pago, WhatsApp (Evolution API), Tax Reform (RTC) & OpenBot MCP tools**.

## 1. Quick Add via `codex mcp add`

### Option A — Local `stdio` (Zero-Config Sandbox)
```bash
codex mcp add erp-sidecar -- npx -y erp-sidecar mcp --provider bling-v3 --mode sandbox --tenant default
```

### Option B — Remote / Docker Streamable HTTP
```bash
# Export your SIDECAR_ADMIN_KEY in your shell environment first (live mode)
codex mcp add erp-sidecar --url http://127.0.0.1:8080/_sidecar/mcp --bearer-token-env-var SIDECAR_ADMIN_KEY
```

## 2. Generate Tailored `~/.codex/config.toml` Snippets

```bash
npx -y erp-sidecar codex-config --provider bling-v3 --mode sandbox
# or JSON output:
npx -y erp-sidecar codex-config --json
```

See also the ready-to-copy template in [`config.toml`](./config.toml).

## 3. Install the Shared Agent Skill (`SKILL.md`)

Codex automatically reads Agent Skills from `~/.agents/skills/<name>/SKILL.md` (shared with OpenBot, Grok Build, and other Agent Skills-compatible tools) and `~/.codex/skills/<name>/SKILL.md`:

```bash
mkdir -p ~/.agents/skills/erp-sidecar
cp integrations/openbot/skills/erp-sidecar/SKILL.md ~/.agents/skills/erp-sidecar/SKILL.md
```
