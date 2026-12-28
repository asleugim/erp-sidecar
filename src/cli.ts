#!/usr/bin/env node
import { serve } from "@hono/node-server";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, type SidecarConfig } from "./config.js";
import { logErrorKind } from "./core/log-route.js";
import { LEGAL_NOTICE_PT_BANNER_LINES } from "./legal.js";
import { AgentesChatService } from "./modules/agentes-chat-service.js";
import { buildCodexIntegrationBundle } from "./modules/codex-config.js";
import { formatDoctorReport, runDoctor } from "./modules/doctor.js";
import { runHomologationFlow } from "./modules/homologation-runner.js";
import { OpenBotService } from "./modules/openbot-service.js";
import { createSidecarApp } from "./server.js";
import { APP_VERSION } from "./version.js";

function loadDotEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parseCliArgs(argv: string[]): {
  command: string;
  subcommand: string;
  overrides: Partial<SidecarConfig>;
  tenantId: string;
  tenantSpecified: boolean;
  dryRun: boolean;
  json: boolean;
  help: boolean;
} {
  const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : "start";
  const subcommand =
    argv[0] && !argv[0].startsWith("-") && argv[1] && !argv[1].startsWith("-") ? argv[1] : "";
  const overrides: Partial<SidecarConfig> = {};
  let tenantId = "default";
  let tenantSpecified = false;
  let dryRun = false;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--mode" && (next === "sandbox" || next === "live")) {
      overrides.gatewayMode = next;
      i++;
    } else if (
      arg === "--provider" &&
      (next === "bling-v3" || next === "olist-v3" || next === "conta-azul-v2")
    ) {
      overrides.erpProvider = next;
      i++;
    } else if (arg === "--port" && next) {
      overrides.port = Number(next);
      i++;
    } else if (arg === "--host" && next) {
      overrides.host = next;
      i++;
    } else if (arg === "--db" && next) {
      overrides.databasePath = next;
      i++;
    } else if (arg === "--storage" && (next === "sqlite" || next === "postgres")) {
      overrides.storageDriver = next;
      i++;
    } else if (arg === "--database-url" && next) {
      overrides.databaseUrl = next;
      overrides.storageDriver = "postgres";
      i++;
    } else if (arg === "--tenant" && next) {
      tenantId = next;
      tenantSpecified = true;
      i++;
    } else if (arg === "--webhooks-days" && next) {
      overrides.retentionDaysWebhooks = Number(next);
      i++;
    } else if (arg === "--whatsapp-days" && next) {
      overrides.retentionDaysWhatsapp = Number(next);
      i++;
    } else if (arg === "--openbot-days" && next) {
      overrides.retentionDaysOpenbot = Number(next);
      i++;
    }
  }

  return { command, subcommand, overrides, tenantId, tenantSpecified, dryRun, json, help };
}

function printBanner(config: SidecarConfig): void {
  const hostDisplay = config.host === "0.0.0.0" ? "localhost" : config.host;
  const storageDisplay =
    config.storageDriver === "postgres" ? "PostgreSQL / Supabase" : `SQLite (${config.databasePath})`;

  console.log("");
  console.log("=======================================================================");
  console.log(`  ERP SIDECAR v${APP_VERSION} — Smart Proxy, OAuth2 Lock, SQL Sync, UI, MCP & RTC`);
  console.log("-----------------------------------------------------------------------");
  for (const line of LEGAL_NOTICE_PT_BANNER_LINES) {
    console.log(line);
  }
  console.log("=======================================================================");
  console.log(`  Provider:     ${config.erpProvider.toUpperCase()}`);
  console.log(`  Mode:         ${config.gatewayMode.toUpperCase()}`);
  console.log(`  Storage:      ${storageDisplay}`);
  console.log(`  Dashboard:    http://${hostDisplay}:${config.port}/_sidecar/ui`);
  console.log(
    `  Proxy Base:   http://${hostDisplay}:${config.port}${config.erpProvider === "conta-azul-v2" ? "/v1" : "/v3"}`
  );
  console.log(`  MCP HTTP:     http://${hostDisplay}:${config.port}/_sidecar/mcp`);
  console.log(`  MercadoPago:  ${config.mercadoPagoAccessToken ? "LIVE CONNECTED" : "SANDBOX MODE"}`);
  console.log(`  MercadoLivre: ${config.mlClientId && config.mlClientSecret ? "LIVE OAUTH2+PKCE" : "SANDBOX MODE"}`);
  console.log(`  EvolutionAPI: ${config.evolutionBaseUrl && config.evolutionApiKey ? `LIVE (${config.evolutionInstance})` : "SANDBOX MODE"}`);
  console.log(`  OpenBot:      ${config.openbotWebhookUrl && config.openbotWebhookSecret ? `LIVE WEBHOOK (${config.openbotAuthMode})` : "SANDBOX / MCP READY"}`);
  console.log(`  agentes.chat: ${config.agentesChatWebhookUrl ? `LIVE ROUTINE HOOK (${config.agentesChatWebhookSecret ? "signed" : "token-url"}, groupBy=${config.agentesChatGroupBy})` : "SANDBOX / MCP READY"}`);
  console.log(`  Bacen Pix:    ${config.pixClientId && config.pixClientSecret ? `LIVE (${config.pixPsp}, v2.11.0)` : `SANDBOX (${config.pixPsp}, v2.11.0 + Split RTC)`}`);
  console.log(`  RTC Bridge:   ${config.rtcRegularUrl || config.rtcSimplesUrl ? "OFFICIAL RFB CONNECTED" : "SANDBOX ESTIMATE"}`);
  console.log(`  Rate Limit:   ${config.rateLimitRps} req/s | ${config.rateLimitDaily} req/day`);
  console.log(`  GET Cache:    ${config.cacheGetTtlSeconds}s TTL`);
  console.log(`  Fan-Out:      ${config.webhookFanoutTargets.length} target(s)`);
  console.log("=======================================================================");
  console.log("");
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const { command, subcommand, overrides, tenantId, tenantSpecified, dryRun, json, help } =
    parseCliArgs(process.argv.slice(2));

  if (command === "help" || help) {
    console.log(`Usage: erp-sidecar <command> [options]

Commands:
  start          Start the HTTP gateway, Web Dashboard (/_sidecar/ui), MCP HTTP & Sandbox
  mcp            Run native MCP server over stdio (Claude Desktop / Claude Code / Codex / Grok Build / OpenBot / Antigravity)
  homologate     Run the 5-step x-bling-homologacao chain (GET->POST->PUT->PATCH->DELETE)
  sync           Run one-shot incremental sync into SQLite or PostgreSQL/Supabase
  doctor         Run non-destructive health & security diagnostics (env, storage, OAuth2, integrations)
  privacy prune  Prune expired webhooks, WhatsApp & OpenBot records per LGPD retention TTL
  openbot-config Print ready-to-use OpenBot MCP, Agent Skill & Webhook Routine configuration
  agentes-chat-config Print ready-to-use agentes.chat Custom MCP Connector, Skill URL & Routine Hook config
  codex-config   Print ready-to-use Codex CLI (~/.codex/config.toml) & codex mcp add snippets

Options:
  --provider <bling-v3|olist-v3|conta-azul-v2> Override ERP_PROVIDER (default "bling-v3")
  --mode <sandbox|live>          Override GATEWAY_MODE
  --storage <sqlite|postgres>    Override STORAGE_DRIVER
  --db <path>                 Override DATABASE_PATH (SQLite)
  --database-url <url>        PostgreSQL / Supabase connection URL
  --port <number>             Override PORT (default 8080)
  --host <address>            Override HOST (default 0.0.0.0)
  --tenant <id>               Tenant identifier (default "default")
  --webhooks-days <n>         Override SIDECAR_RETENTION_DAYS_WEBHOOKS (privacy prune)
  --whatsapp-days <n>         Override SIDECAR_RETENTION_DAYS_WHATSAPP (privacy prune)
  --openbot-days <n>          Override SIDECAR_RETENTION_DAYS_OPENBOT (privacy prune)
  --dry-run                   Preview retention prune counts without deleting (privacy prune)
  --json                      Output machine-readable JSON (doctor / privacy prune)
  --help, -h                  Show this help message`);
    return;
  }

  if (command === "doctor") {
    const report = await runDoctor({
      env: process.env,
      overrides,
      tenantId,
    });
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDoctorReport(report));
    }
    process.exitCode = report.ok ? 0 : 1;
    return;
  }

  if (command === "openbot-config") {
    const config = loadConfig(process.env, overrides);
    const openbot = new OpenBotService(config, null as never);
    const bundle = openbot.buildIntegrationBundle({ tenantId });
    if (json) {
      console.log(JSON.stringify(bundle, null, 2));
    } else {
      console.log("ERP Sidecar — OpenBot Integration Bundle");
      console.log("=======================================================================");
      console.log("1) OpenBot MCP Server (stdio):");
      console.log(JSON.stringify(bundle.mcpStdio, null, 2));
      console.log("");
      console.log("2) OpenBot MCP Server (Streamable HTTP):");
      console.log(JSON.stringify(bundle.mcpStreamableHttp, null, 2));
      console.log("");
      console.log("3) OpenBot Agent Skill (shared across all OpenBot providers):");
      console.log("   Copy integrations/openbot/skills/erp-sidecar/SKILL.md to:");
      console.log("   ~/.agents/skills/erp-sidecar/SKILL.md");
      console.log("");
      console.log("4) Signed Webhook Routine Env Vars:");
      for (const line of (bundle.webhookRoutines as { envVars: string[] }).envVars) {
        console.log(`   ${line}`);
      }
      console.log("=======================================================================");
    }
    return;
  }

  if (command === "agentes-chat-config") {
    const config = loadConfig(process.env, overrides);
    const agentesChat = new AgentesChatService(config, null as never);
    const bundle = agentesChat.buildIntegrationBundle({ tenantId });
    if (json) {
      console.log(JSON.stringify(bundle, null, 2));
    } else {
      const connector = bundle.customMcpConnector as {
        url: string;
        authOptions: Record<string, unknown>;
        approvalPolicy: { autoApproveReadOnly: string[]; requireHumanApproval: string[] };
      };
      const skill = bundle.skillImport as { importUrl: string; steps: string[] };
      const hooks = bundle.routineHooks as {
        recommendedGroupBy: string;
        envVars: string[];
      };
      console.log("ERP Sidecar — agentes.chat Integration Bundle (ADR 0106 + ADR 0186)");
      console.log("=======================================================================");
      console.log("1) Custom MCP Connector (Settings -> Connectors -> Add Custom MCP):");
      console.log(`   URL: ${connector.url}`);
      console.log(JSON.stringify(connector.authOptions, null, 2));
      console.log("");
      console.log("2) Recommended Tool Approvals:");
      console.log(`   Auto-approve read-only (${connector.approvalPolicy.autoApproveReadOnly.length} tools)`);
      console.log(`   Require human approval (${connector.approvalPolicy.requireHumanApproval.length} tools): ${connector.approvalPolicy.requireHumanApproval.join(", ")}`);
      console.log("");
      console.log("3) Skills Library URL Import (Settings -> Skills -> Import from URL):");
      console.log(`   ${skill.importUrl}`);
      console.log("");
      console.log(`4) Routine Hook Env Vars (Group calls by: ${hooks.recommendedGroupBy}):`);
      for (const line of hooks.envVars) {
        console.log(`   ${line}`);
      }
      console.log("=======================================================================");
    }
    return;
  }

  if (command === "codex-config") {
    const config = loadConfig(process.env, overrides);
    const bundle = buildCodexIntegrationBundle(config, { tenantId });
    if (json) {
      console.log(JSON.stringify(bundle, null, 2));
    } else {
      console.log("ERP Sidecar — Codex CLI Integration (~/.codex/config.toml)");
      console.log("=======================================================================");
      console.log("1) Quick CLI Add (stdio):");
      console.log(`   ${bundle.cliAddStdio}`);
      console.log("");
      console.log("2) ~/.codex/config.toml (stdio):");
      console.log(bundle.stdioToml);
      console.log("");
      console.log("3) ~/.codex/config.toml (Streamable HTTP):");
      console.log(bundle.httpToml);
      console.log("");
      console.log("4) Shared Agent Skill (Codex + OpenBot):");
      console.log("   cp integrations/openbot/skills/erp-sidecar/SKILL.md ~/.agents/skills/erp-sidecar/SKILL.md");
      console.log("=======================================================================");
    }
    return;
  }

  const config = loadConfig(process.env, overrides);
  const runtime = createSidecarApp(config);
  await runtime.init();

  if (command === "mcp") {
    if (config.gatewayMode === "sandbox") {
      await runtime.syncEngine.syncAll(tenantId, "all");
      await runtime.mercadoPago.syncPayments(tenantId);
      await runtime.mercadoLivre.syncListingsAndQuestions(tenantId);
    }
    console.error(
      `[erp-sidecar] Native MCP stdio server ready (mode=${config.gatewayMode}, storage=${runtime.store.driver}).`
    );
    runtime.mcp.startStdio();
    process.on("SIGINT", () => {
      void runtime.close().finally(() => process.exit(0));
    });
    process.on("SIGTERM", () => {
      void runtime.close().finally(() => process.exit(0));
    });
    return;
  }

  if (command === "homologate") {
    console.log(
      `[erp-sidecar] Running Bling v3 homologation flow (${config.gatewayMode} mode, tenant="${tenantId}")...`
    );
    const report = await runHomologationFlow(runtime.proxy, tenantId);
    for (const step of report.steps) {
      console.log(`  [${step.status}] ${step.step} (${step.method} ${step.path})`);
    }
    await runtime.close();
    if (!report.success) {
      console.error(`[erp-sidecar] Homologation FAILED: ${report.error}`);
      process.exitCode = 1;
      return;
    }
    console.log("[erp-sidecar] Homologation completed successfully!");
    return;
  }

  if (command === "sync") {
    console.log(
      `[erp-sidecar] Running SQL/BI sync (${config.gatewayMode} mode, storage=${runtime.store.driver}, tenant="${tenantId}")...`
    );
    const report = await runtime.syncEngine.syncAll(tenantId, "all");
    console.log(JSON.stringify(report, null, 2));
    await runtime.close();
    if (report.errors.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "privacy") {
    if (subcommand !== "prune") {
      console.error(
        `[erp-sidecar] Unknown privacy subcommand "${subcommand || "(none)"}". Supported: erp-sidecar privacy prune`
      );
      await runtime.close();
      process.exitCode = 1;
      return;
    }
    const result = await runtime.store.pruneRetentionData({
      tenantId: tenantSpecified ? tenantId : undefined,
      retentionDaysWebhooks: config.retentionDaysWebhooks,
      retentionDaysWhatsapp: config.retentionDaysWhatsapp,
      retentionDaysOpenbot: config.retentionDaysOpenbot,
      dryRun,
      actor: "cli",
    });
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const modeLabel = dryRun ? "DRY-RUN" : "PRUNED";
      console.log(
        `[erp-sidecar] LGPD retention ${modeLabel} (storage=${runtime.store.driver}, tenant=${result.tenantId ?? "ALL"}): total=${result.totalDeleted}`
      );
      console.log(
        `  webhooks=${result.deleted.webhookEvents} (dlq=${result.deleted.webhookDlq}), whatsapp=${result.deleted.whatsappMessages}, openbot=${result.deleted.openbotDeliveries}, agentes-chat=${result.deleted.agentesChatDeliveries}`
      );
    }
    await runtime.close();
    return;
  }

  // Default: "start"
  if (config.gatewayMode === "sandbox") {
    const initialSync = await runtime.syncEngine.syncAll("default", "all");
    const mpSync = await runtime.mercadoPago.syncPayments("default");
    const mlSync = await runtime.mercadoLivre.syncListingsAndQuestions("default");
    console.log(
      `[erp-sidecar] Sandbox mirror hydrated: ${initialSync.synced.products} products, ${initialSync.synced.orders} orders, ${initialSync.synced.contacts} contacts, ${initialSync.synced.invoices} invoices, ${mpSync.syncedCount} Mercado Pago payments, ${mlSync.itemsSynced} Mercado Livre listings, ${mlSync.questionsSynced} ML questions.`
    );
  }

  printBanner(config);

  const server = serve({
    fetch: runtime.app.fetch,
    hostname: config.host,
    port: config.port,
  });

  // Enterprise HTTP server timeouts (mitigates slowloris & ALB/NLB 502 keep-alive races)
  if ("keepAliveTimeout" in server) {
    server.keepAliveTimeout = 65_000;
  }
  if ("headersTimeout" in server) {
    server.headersTimeout = 66_000;
  }
  if ("requestTimeout" in server) {
    server.requestTimeout = config.upstreamTimeoutMs + 10_000;
  }

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(
      `\n[erp-sidecar] Received ${signal}. Marking /_sidecar/ready=503 and draining gracefully (timeout=${config.shutdownTimeoutMs}ms)...`
    );
    runtime.beginDrain();

    const forceTimer = setTimeout(() => {
      console.error(
        `[erp-sidecar] Graceful shutdown timed out after ${config.shutdownTimeoutMs}ms; forcing exit.`
      );
      process.exit(1);
    }, config.shutdownTimeoutMs);
    forceTimer.unref();

    const closeHttpServer = new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    void closeHttpServer
      .then(() => runtime.close())
      .then(() => {
        clearTimeout(forceTimer);
        process.exit(0);
      })
      .catch((err) => {
        clearTimeout(forceTimer);
        console.error("[erp-sidecar] Error during graceful shutdown:", logErrorKind(err));
        process.exit(1);
      });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[erp-sidecar] Fatal error:", logErrorKind(err));
  process.exit(1);
});
