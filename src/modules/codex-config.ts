import type { SidecarConfig } from "../config.js";

export interface CodexIntegrationBundle {
  client: "codex";
  configPaths: string[];
  skillPaths: string[];
  bundledSkillFile: string;
  cliAddStdio: string;
  cliAddHttp: string;
  stdioToml: string;
  httpToml: string;
  grokBuildJson: Record<string, unknown>;
}

function tomlQuote(value: string): string {
  return JSON.stringify(value);
}

/**
 * Generates ready-to-use Codex CLI (`~/.codex/config.toml` and `codex mcp add`)
 * and standard JSON MCP configs (Grok Build, Claude Desktop, Claude Code, Antigravity).
 * Never embeds literal secrets: remote HTTP auth references `SIDECAR_ADMIN_KEY` via `bearer_token_env_var`.
 */
export function buildCodexIntegrationBundle(
  config: SidecarConfig,
  options: { baseUrl?: string; tenantId?: string } = {}
): CodexIntegrationBundle {
  const hostDisplay = config.host === "0.0.0.0" ? "127.0.0.1" : config.host;
  const baseUrl = (options.baseUrl ?? `http://${hostDisplay}:${config.port}`).replace(
    /\/+$/,
    ""
  );
  const tenantId = (options.tenantId ?? "default").trim() || "default";
  const provider = config.erpProvider;
  const mode = config.gatewayMode;
  const mcpUrl = `${baseUrl}/_sidecar/mcp`;
  const requiresAuth = Boolean(config.adminKey || mode === "live");

  const stdioArgs = [
    "-y",
    "erp-sidecar",
    "mcp",
    "--provider",
    provider,
    "--mode",
    mode,
    "--tenant",
    tenantId,
  ];

  const stdioToml = [
    "[mcp_servers.erp-sidecar]",
    `command = "npx"`,
    `args = [${stdioArgs.map(tomlQuote).join(", ")}]`,
    "",
    "[mcp_servers.erp-sidecar.env]",
    `ERP_PROVIDER = ${tomlQuote(provider)}`,
    `GATEWAY_MODE = ${tomlQuote(mode)}`,
  ].join("\n");

  const httpLines = [
    "[mcp_servers.erp-sidecar]",
    `url = ${tomlQuote(mcpUrl)}`,
  ];
  if (requiresAuth) {
    httpLines.push(`bearer_token_env_var = "SIDECAR_ADMIN_KEY"`);
  }
  httpLines.push(
    "",
    "[mcp_servers.erp-sidecar.http_headers]",
    `"X-Tenant-Id" = ${tomlQuote(tenantId)}`
  );
  const httpToml = httpLines.join("\n");

  const cliAddStdio = `codex mcp add erp-sidecar -- npx -y erp-sidecar mcp --provider ${provider} --mode ${mode} --tenant ${tenantId}`;
  const cliAddHttp = requiresAuth
    ? `codex mcp add erp-sidecar --url ${mcpUrl} --bearer-token-env-var SIDECAR_ADMIN_KEY`
    : `codex mcp add erp-sidecar --url ${mcpUrl}`;

  const grokBuildJson = {
    mcpServers: {
      "erp-sidecar": {
        command: "npx",
        args: stdioArgs,
      },
    },
  };

  return {
    client: "codex",
    configPaths: ["~/.codex/config.toml", ".codex/config.toml"],
    skillPaths: [
      "~/.agents/skills/erp-sidecar/SKILL.md",
      "~/.codex/skills/erp-sidecar/SKILL.md",
    ],
    bundledSkillFile: "integrations/openbot/skills/erp-sidecar/SKILL.md",
    cliAddStdio,
    cliAddHttp,
    stdioToml,
    httpToml,
    grokBuildJson,
  };
}
