import crypto from "node:crypto";
import readline from "node:readline";
import type { SidecarConfig } from "../config.js";
import type { MetricsRegistry } from "../core/metrics.js";
import type { BlingGatewayProxy } from "../core/proxy.js";
import type { TenantRateLimiter } from "../core/rate-limiter.js";
import type { ResponseCache } from "../core/response-cache.js";
import { LEGAL_NOTICE_TEXT } from "../legal.js";
import type {
  McpApprovalAuditRecord,
  McpApprovalStatus,
  McpPendingApprovalRecord,
  StorageAdapter,
} from "../storage/types.js";
import { APP_VERSION } from "../version.js";
import type { AssistService } from "./assist-service.js";
import type {
  BacenPixDebtorInput,
  BacenPixService,
  PixRecPeriodicidade,
  PixRecReceiverAccountType,
  PixRecRetryPolicy,
} from "./bacen-pix-service.js";
import type { ContaAzulService } from "./conta-azul-service.js";
import type { EvolutionApiService } from "./evolution-service.js";
import type { MercadoLivreService } from "./mercadolivre-service.js";
import type { MercadoPagoService } from "./mercadopago-service.js";
import type { AgentesChatService } from "./agentes-chat-service.js";
import type { OlistService } from "./olist-service.js";
import type { OpenBotAuthMode, OpenBotService } from "./openbot-service.js";
import { maskMcpToolTextOutput } from "./privacy.js";
import type { RtcBridgeService, RtcRegime, RtcSimulationItemInput } from "./rtc-bridge.js";
import type {
  BlingSyncEngine,
  SyncMode,
  SyncResource,
} from "./sync-engine.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface McpPromptDefinition {
  name: string;
  version: string;
  description: string;
  arguments: McpPromptArgument[];
}

export interface McpPromptMessage {
  role: "user" | "assistant";
  content: {
    type: "text";
    text: string;
  };
}

export interface McpApprovalDecisionResult {
  httpStatus: 200 | 404 | 409 | 410;
  status: "approved" | "executed" | "rejected" | "expired" | "conflict" | "not_found";
  error?: string;
  approval?: McpPendingApprovalRecord;
  result?: { content: Array<{ type: "text"; text: string }>; isError?: boolean };
}

export interface McpServerDeps {
  config: SidecarConfig;
  store: StorageAdapter;
  metrics: MetricsRegistry;
  rateLimiter: TenantRateLimiter;
  cache: ResponseCache;
  proxy: BlingGatewayProxy;
  syncEngine: BlingSyncEngine;
  assist: AssistService;
  rtc: RtcBridgeService;
  mercadoPago: MercadoPagoService;
  mercadoLivre: MercadoLivreService;
  evolution: EvolutionApiService;
  contaAzul: ContaAzulService;
  olist: OlistService;
  openbot: OpenBotService;
  agentesChat: AgentesChatService;
  bacenPix: BacenPixService;
}

export interface McpRequestContext {
  /** When set on a non-admin request, restricts all tool/resource calls strictly to this tenant. */
  scopedTenantId?: string;
  /** True for SIDECAR_ADMIN_KEY, local stdio, or unauthenticated sandbox mode. */
  isAdmin?: boolean;
  /** Non-secret caller identity recorded in approval audit logs (e.g. 'admin', 'tenant:acme', 'stdio'). */
  callerIdentity?: string;
}

const ADMIN_ONLY_MCP_TOOLS = new Set([
  "erp_list_webhook_dlq",
  "erp_gateway_metrics",
]);

/**
 * External write, financial, or destructive MCP tools subject to the
 * Human-in-the-Loop approval gate when `SIDECAR_MCP_REQUIRE_APPROVAL_FOR_WRITES=true`.
 */
export const WRITE_APPROVAL_MCP_TOOLS = new Set([
  "erp_mp_create_pix",
  "erp_ml_answer_question",
  "erp_whatsapp_send_text",
  "erp_whatsapp_notify_order",
  "erp_whatsapp_send_pix",
  "erp_ca_revoke_connection",
  "erp_openbot_trigger_routine",
  "erp_agentes_chat_send_event",
  "erp_agentes_chat_send_digest",
  "erp_pix_create_cob",
  "erp_pix_create_cobv",
  "erp_pix_create_rec",
  "erp_pix_schedule_cobr",
  "erp_pix_refund",
  "erp_ca_cobranca_create",
]);

const MCP_PROMPTS: McpPromptDefinition[] = [
  {
    name: "daily-ops-briefing",
    version: "1.0.0",
    description:
      "Executive daily operations briefing covering revenue KPIs, 7-day cashflow, low-stock SKUs, and Mercado Livre oversell risks (zero ERP API quota).",
    arguments: [
      {
        name: "tenantId",
        description: "Tenant identifier (defaults to 'default' or scoped tenant).",
        required: false,
      },
      {
        name: "days",
        description: "Cashflow lookback window in days (default: 7, max: 90).",
        required: false,
      },
    ],
  },
  {
    name: "triage-ml-oversell",
    version: "1.0.0",
    description:
      "Step-by-step Mercado Livre oversell verification and safe ERP -> ML stock reconciliation plan using local mirror tools first.",
    arguments: [
      {
        name: "tenantId",
        description: "Tenant identifier (defaults to 'default' or scoped tenant).",
        required: false,
      },
      {
        name: "sku",
        description: "Optional SKU filter to focus triage on a specific listing.",
        required: false,
      },
    ],
  },
  {
    name: "reconcile-payments",
    version: "1.0.0",
    description:
      "Audit AMOUNT_MISMATCH, UNPAID_IN_GATEWAY, and REFUNDED_OR_CHARGEBACK discrepancies across Mercado Pago and Bacen Pix mirrors.",
    arguments: [
      {
        name: "tenantId",
        description: "Tenant identifier (defaults to 'default' or scoped tenant).",
        required: false,
      },
      {
        name: "provider",
        description: "Optional payment provider filter ('all', 'mercadopago', or 'bacen-pix').",
        required: false,
      },
    ],
  },
  {
    name: "tax-reform-readiness",
    version: "1.0.0",
    description:
      "Audit catalog NCMs and simulate Brazilian Tax Reform (IBS/CBS 2026 vs 2027) impact via the Receita Federal RTC bridge.",
    arguments: [
      {
        name: "tenantId",
        description: "Tenant identifier (defaults to 'default' or scoped tenant).",
        required: false,
      },
      {
        name: "regime",
        description: "Tax regime to simulate ('regular' or 'simples', default: 'regular').",
        required: false,
      },
      {
        name: "year",
        description: "Target transition year to compare against 2026 (default: 2027).",
        required: false,
      },
    ],
  },
];

const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "erp_bi_summary",
    description:
      "Returns ERP KPI summary (total revenue, average ticket, order/product counts, low-stock count, recent daily sales) directly from the local SQL/BI mirror with zero Bling API calls.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
      },
    },
  },
  {
    name: "erp_sales_daily",
    description:
      "Returns daily revenue, order count, and average ticket series from vw_sales_daily without consuming Bling API quota.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        limit: { type: "number", description: "Max days to return (default: 30, max: 365)." },
      },
    },
  },
  {
    name: "erp_bi_cashflow",
    description:
      "Returns daily cashflow aggregation (inflows, outflows, net balance, receivables & payables counts) from vw_cashflow_daily directly from the local SQL/BI mirror with zero ERP API calls.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        tenant: { type: "string", description: "Optional alias for tenantId." },
        from: { type: "string", description: "Optional start date filter (YYYY-MM-DD)." },
        to: { type: "string", description: "Optional end date filter (YYYY-MM-DD)." },
        limit: { type: "number", description: "Max days to return (default: 30, max: 365)." },
      },
    },
  },
  {
    name: "erp_low_stock_products",
    description:
      "Lists active products at or below a stock threshold from the local mirror (zero Bling API calls).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        threshold: { type: "number", description: "Max stock balance to flag (default: 10)." },
        limit: { type: "number", description: "Max rows to return (default: 50)." },
      },
    },
  },
  {
    name: "erp_lookup_order_status",
    description:
      "Customer-support safe order lookup by order number or customer CPF/CNPJ. Returns status, tracking code, NF-e info, and Portuguese friendly summary.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        numero: { type: "string", description: "Sales order number (e.g. '10042')." },
        documento: { type: "string", description: "Customer CPF or CNPJ digits." },
      },
    },
  },
  {
    name: "erp_lookup_product_stock",
    description:
      "Instant product price and stock availability lookup by name or SKU from the local SQL mirror.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        tenantId: { type: "string" },
        query: { type: "string", description: "Product name or SKU substring." },
        limit: { type: "number", description: "Max results (default: 10)." },
      },
    },
  },
  {
    name: "erp_gateway_metrics",
    description:
      "Returns live gateway telemetry: storage driver, mode, queue depth, daily quota usage, cache hit ratio, 429/401 counters, and circuit breaker state.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
      },
    },
  },
  {
    name: "erp_sync_now",
    description:
      "Triggers a full or incremental (dataAlteracaoInicial) SQL/BI sync through the rate-limited gateway (respects 2.5 req/s pacing, 1-year Bling date-range chunking, and OAuth2 lock).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        resource: {
          type: "string",
          enum: [
            "all",
            "products",
            "contacts",
            "orders",
            "invoices",
            "accounts_payable",
            "accounts_receivable",
          ],
          description: "Resource to sync (default: 'all').",
        },
        mode: {
          type: "string",
          enum: ["full", "incremental"],
          description: "Sync strategy: 'incremental' uses dataAlteracaoInicial watermark (default: 'incremental').",
        },
        since: {
          type: "string",
          description: "Optional ISO start date/datetime for incremental sync (e.g. '2026-12-01').",
        },
      },
    },
  },
  {
    name: "erp_list_webhook_dlq",
    description:
      "Lists webhook fan-out deliveries in the Dead-Letter Queue (DLQ) for troubleshooting.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["failed", "replayed"] },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "erp_api_get",
    description:
      "Performs a read-only GET call to any configured ERP API v3 endpoint (Bling or Olist) through the ERP Sidecar proxy (protected by OAuth2 single-flight lock, pacing queue, and GET cache).",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: {
        tenantId: { type: "string" },
        path: {
          type: "string",
          description: "ERP v3 relative path starting with '/' (e.g. '/produtos?pagina=1' or '/produtos?limit=20&offset=0').",
        },
        bypassCache: { type: "boolean", description: "Bypass GET cache if true." },
      },
    },
  },
  {
    name: "erp_rtc_status",
    description:
      "Shows connection status of the optional Receita Federal Tax Reform (RTC - LC 214/2025) calculators (Regime Regular, Simples Nacional, DANFSe).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "erp_rtc_audit_catalog",
    description:
      "Audits all synced ERP products for Brazilian Tax Reform (IBS/CBS) readiness: detects missing/invalid NCMs and validates against Receita Federal's official /dados-abertos/ncm when configured (0 ERP API calls).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        date: { type: "string", description: "Reference date YYYY-MM-DD (default: today)." },
      },
    },
  },
  {
    name: "erp_rtc_simulate",
    description:
      "Simulates CBS, IBS (UF + Municipal) and Imposto Seletivo for a synced ERP order or explicit items using Receita Federal's official RTC observability API (Regime Regular or Simples Nacional) or sandbox estimate.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        regime: {
          type: "string",
          enum: ["regime-regular", "simples-nacional"],
          description: "Tax regime (default: 'regime-regular').",
        },
        orderNumber: { type: "string", description: "Synced order number to simulate." },
        dhFatoGerador: { type: "string", description: "ISO date-time (e.g. '2026-12-20T10:00:00-03:00' or '2027-03-10T10:00:00-03:00')." },
        municipio: { type: "number", description: "7-digit IBGE municipality code (default: 3550308 Sao Paulo)." },
        uf: { type: "string", description: "2-letter Brazilian state code (default: 'SP')." },
        itens: {
          type: "array",
          description: "Optional explicit items array if not simulating by orderNumber.",
          items: { type: "object" },
        },
      },
    },
  },
  {
    name: "erp_mp_reconciliation",
    description:
      "Reconciles synced ERP orders (Bling/Olist) against Mercado Pago payments (vw_payment_reconciliation): shows MATCHED_PAID, PAYMENT_PENDING, UNPAID_IN_GATEWAY, AMOUNT_MISMATCH, fees, and net received.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        status: {
          type: "string",
          enum: [
            "MATCHED_PAID",
            "PAYMENT_PENDING",
            "UNPAID_IN_GATEWAY",
            "AMOUNT_MISMATCH",
            "REFUNDED_OR_CHARGEBACK",
            "PAYMENT_FAILED",
          ],
          description: "Optional reconciliation status filter.",
        },
      },
    },
  },
  {
    name: "erp_mp_sync_payments",
    description:
      "Syncs Mercado Pago payments into the local SQL mirror (sync_payments) for ERP reconciliation.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        limit: { type: "number", description: "Max recent payments to sync (default: 50)." },
      },
    },
  },
  {
    name: "erp_mp_create_pix",
    description:
      "Creates an idempotent PIX charge via Mercado Pago (auto X-Idempotency-Key) linked to an ERP order externalReference, returning the PIX copy-paste QR code.",
    inputSchema: {
      type: "object",
      required: ["transactionAmount", "payerEmail"],
      properties: {
        tenantId: { type: "string" },
        transactionAmount: { type: "number", description: "Amount in BRL (e.g. 249.50)." },
        description: { type: "string" },
        externalReference: { type: "string", description: "ERP order number for automatic reconciliation." },
        payerEmail: { type: "string" },
        payerDocument: { type: "string", description: "Customer CPF or CNPJ digits." },
        idempotencyKey: { type: "string", description: "Optional explicit X-Idempotency-Key." },
      },
    },
  },
  {
    name: "erp_ml_sync",
    description:
      "Syncs Mercado Livre listings (/items) and unanswered buyer questions (/questions/search) into the local SQL mirror (sync_ml_items & sync_ml_questions).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
      },
    },
  },
  {
    name: "erp_ml_stock_drift",
    description:
      "Compares Mercado Livre listings against Bling/Olist ERP inventory & prices (vw_ml_stock_drift) to detect OVERSELL_RISK, UNDERSTOCKED_ON_ML, PRICE_MISMATCH, and SKU_NOT_IN_ERP.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        status: {
          type: "string",
          enum: [
            "OVERSELL_RISK",
            "UNDERSTOCKED_ON_ML",
            "PRICE_MISMATCH",
            "SKU_NOT_IN_ERP",
            "IN_SYNC",
          ],
          description: "Optional drift status filter.",
        },
      },
    },
  },
  {
    name: "erp_ml_unanswered_questions",
    description:
      "Lists unanswered Mercado Livre buyer questions enriched with real-time ERP stock balance and price so agents can reply accurately without risking overselling.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        status: {
          type: "string",
          enum: ["UNANSWERED", "ANSWERED"],
          description: "Question status filter (default: 'UNANSWERED').",
        },
      },
    },
  },
  {
    name: "erp_ml_answer_question",
    description:
      "Answers a Mercado Livre buyer question via POST /answers and updates the local mirror.",
    inputSchema: {
      type: "object",
      required: ["questionId", "text"],
      properties: {
        tenantId: { type: "string" },
        questionId: { type: "string", description: "Mercado Livre question ID." },
        text: { type: "string", description: "Answer text (max 2000 characters)." },
      },
    },
  },
  {
    name: "erp_whatsapp_status",
    description:
      "Returns Evolution API (WhatsApp v2) connection status, active instance, auto-reply config, and mode (live vs sandbox).",
    inputSchema: {
      type: "object",
      properties: {
        instance: { type: "string", description: "Optional Evolution API instance name." },
      },
    },
  },
  {
    name: "erp_whatsapp_send_text",
    description:
      "Sends a WhatsApp text message via Evolution API v2 with Brazilian phone normalization (auto DDI 55) and anti-ban pacing delay.",
    inputSchema: {
      type: "object",
      required: ["number", "text"],
      properties: {
        tenantId: { type: "string" },
        number: { type: "string", description: "Recipient WhatsApp number (e.g. '11999990001' or '5511999990001')." },
        text: { type: "string", description: "Message text to send." },
        orderNumber: { type: "string", description: "Optional ERP order number to associate in message logs." },
      },
    },
  },
  {
    name: "erp_whatsapp_notify_order",
    description:
      "Sends a deduplicated WhatsApp order status, tracking code, and NF-e update directly from the local Bling/Olist SQL mirror (auto-resolving customer phone from sync_contacts).",
    inputSchema: {
      type: "object",
      required: ["orderNumber"],
      properties: {
        tenantId: { type: "string" },
        orderNumber: { type: "string", description: "Synced ERP order number (e.g. '10042' or '50021')." },
        phone: { type: "string", description: "Optional explicit destination phone (auto-resolved from sync_contacts if omitted)." },
        eventType: { type: "string", description: "Dedup key for event type (default: 'order.status_update')." },
        force: { type: "boolean", description: "Resend even if already sent for this order/eventType." },
        customNote: { type: "string", description: "Optional custom note appended to the message." },
      },
    },
  },
  {
    name: "erp_whatsapp_send_pix",
    description:
      "Creates an idempotent Mercado Pago PIX payment linked to an ERP order and sends the PIX Copia e Cola code directly to the customer on WhatsApp via Evolution API.",
    inputSchema: {
      type: "object",
      required: ["transactionAmount", "payerEmail"],
      properties: {
        tenantId: { type: "string" },
        orderNumber: { type: "string", description: "ERP order number for reconciliation & customer phone lookup." },
        phone: { type: "string", description: "Optional explicit WhatsApp phone." },
        transactionAmount: { type: "number", description: "Amount in BRL." },
        payerEmail: { type: "string" },
        payerDocument: { type: "string" },
      },
    },
  },
  {
    name: "erp_ca_financial_summary",
    description:
      "Fetches a consolidated Conta Azul v2 financial summary: bank accounts with real saldo-atual and pending reconciliations (conciliacoes_pendentes), accounts receivable & payable (with >365d chunking and customer/supplier filtering), and normalized installment statuses (ATRASADO, RECEBIDO_PARCIAL, PERDIDO, QUITADO).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        fromDate: { type: "string", description: "Optional start due date YYYY-MM-DD (default: 30 days ago)." },
        toDate: { type: "string", description: "Optional end due date YYYY-MM-DD (default: 60 days ahead)." },
        idsClientes: {
          type: "array",
          items: { type: "string" },
          description: "Optional customer UUIDs filter for receivables.",
        },
        idsFornecedores: {
          type: "array",
          items: { type: "string" },
          description: "Optional supplier UUIDs filter for payables.",
        },
        fetchBalances: {
          type: "boolean",
          description: "Fetch real bank account balances via GET /v1/financeiro/contas-financeiras/{id}/saldo-atual (default: true).",
        },
      },
    },
  },
  {
    name: "erp_ca_nfse_list",
    description:
      "Queries Conta Azul v2 service invoices (NFS-e) across any date range by automatically chunking into <=15-day windows (official API limit) and valid tamanho_pagina enums.",
    inputSchema: {
      type: "object",
      required: ["dataCompetenciaDe", "dataCompetenciaAte"],
      properties: {
        tenantId: { type: "string" },
        dataCompetenciaDe: { type: "string", description: "Start competence date YYYY-MM-DD." },
        dataCompetenciaAte: { type: "string", description: "End competence date YYYY-MM-DD." },
        pageSize: { type: "number", description: "Page size snapped to 10, 20, 50, or 100 (default: 100)." },
      },
    },
  },
  {
    name: "erp_ca_revoke_connection",
    description:
      "Programmatically revokes a connected Conta Azul company's OAuth 2.0 connection via DELETE /oauth/connections/{id_empresa} (idempotent HTTP 204).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string" },
        companyId: { type: "string", description: "Optional id_empresa (auto-discovered via /v1/pessoas/conta-conectada if omitted)." },
      },
    },
  },
  {
    name: "erp_openbot_status",
    description:
      "Returns OpenBot Webhook Routine bridge status (redacted target, auth mode, auto-forward state), recent delivery history, and ready-to-use OpenBot MCP / Agent Skill / Routine filter config.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        includeConfig: {
          type: "boolean",
          description: "Include OpenBot MCP, Agent Skill, and Webhook Routine recipes (default: false).",
        },
        limit: {
          type: "number",
          description: "Max recent OpenBot deliveries to include (default: 10, max: 50).",
        },
      },
    },
  },
  {
    name: "erp_openbot_trigger_routine",
    description:
      "Triggers an OpenBot Webhook Routine with a signed request (X-OpenBot-Signature HMAC-SHA256, Standard Webhooks, or Bearer) for either a custom typed event or a zero-quota operational digest (low stock, ML oversell drift, MP reconciliation, cashflow).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        mode: {
          type: "string",
          enum: ["event", "digest"],
          description: "Dispatch mode: 'event' sends a custom event; 'digest' builds and sends a zero-quota operational digest (default: 'event').",
        },
        type: {
          type: "string",
          description: "Event type (1..256 chars, e.g. 'erp.ops.alert' or 'erp.order.created'). Required when mode='event'.",
        },
        data: {
          type: "object",
          description: "Optional JSON event data payload (OpenBot routines can filter via JSON Pointers like /severity or /provider).",
        },
        deliveryId: {
          type: "string",
          description: "Optional idempotent delivery ID (1..256 ASCII [A-Za-z0-9._:-]). Reusing an ID prevents duplicate runs.",
        },
        authMode: {
          type: "string",
          enum: ["hmac", "standard-webhooks", "bearer"],
          description: "Optional override of OPENBOT_AUTH_MODE.",
        },
        lowStockThreshold: {
          type: "number",
          description: "Optional stock threshold when mode='digest' (default: 10).",
        },
      },
    },
  },
  {
    name: "erp_agentes_chat_status",
    description:
      "Returns agentes.chat Routine Hook bridge status (redacted /api/hooks/[REDACTED] target, optional HMAC signing state, groupBy dot-path, ADR 0106 limits) and optional Custom MCP Connector (ADR 0186) + Approval policy + Skill URL bundle.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        includeConfig: {
          type: "boolean",
          description:
            "Include ready-to-paste agentes.chat Custom MCP Connector, Approval policy, Skill URL import, and Routine Hook recipes (default: false).",
        },
        limit: {
          type: "number",
          description: "Max recent agentes.chat deliveries to include (default: 10, max: 50).",
        },
      },
    },
  },
  {
    name: "erp_agentes_chat_send_event",
    description:
      "Dispatches a structured ERP event to an agentes.chat Routine Hook (POST /api/hooks/<token>) with Idempotency-Key (24h dedup), X-Event-Type/X-Event-Key headers, groupKey for 'Group calls by', and optional X-Agentes-Signature HMAC-SHA256.",
    inputSchema: {
      type: "object",
      required: ["event"],
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        event: {
          type: "string",
          description: "Event name (1..256 chars, e.g. 'erp.ops.alert' or 'erp.order.created').",
        },
        groupKey: {
          type: "string",
          description:
            "Optional grouping value for agentes.chat Routine 'Group calls by' dot-path (defaults to tenantId).",
        },
        data: {
          type: "object",
          description: "Optional JSON event data payload (keep total body <= 16,000 chars to avoid model truncation; hard limit 256 KiB).",
        },
        idempotencyKey: {
          type: "string",
          description:
            "Optional Idempotency-Key (1..128 ASCII [A-Za-z0-9._:-]). Reusing a key deduplicates runs for 24h.",
        },
      },
    },
  },
  {
    name: "erp_agentes_chat_send_digest",
    description:
      "Builds a compact zero-quota operational snapshot from the local SQL mirror (BI KPIs, low stock, ML oversell drift, unanswered ML questions, MP reconciliation, 7-day cashflow, and Bacen Pix charges) and dispatches it to agentes.chat.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        lowStockThreshold: {
          type: "number",
          description: "Stock threshold for low-stock alerts (default: 10).",
        },
        eventType: {
          type: "string",
          description: "Optional override for event type (default: erp.ops.alert or erp.ops.digest).",
        },
        groupKey: {
          type: "string",
          description: "Optional groupKey override (default: tenantId).",
        },
        idempotencyKey: {
          type: "string",
          description: "Optional Idempotency-Key for 24h deduplication.",
        },
      },
    },
  },
  {
    name: "erp_agentes_chat_deliveries",
    description:
      "Lists persisted agentes.chat Routine Hook deliveries for the tenant with runId, duplicate flag, signing status, and retryable idempotencyKey history.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        eventType: { type: "string", description: "Optional filter by eventType." },
        groupKey: { type: "string", description: "Optional filter by groupKey." },
        status: {
          type: "string",
          enum: ["accepted", "duplicate", "simulated", "failed"],
          description: "Optional filter by delivery status.",
        },
        limit: {
          type: "number",
          description: "Max records to return (default: 20, max: 100).",
        },
      },
    },
  },
  {
    name: "erp_pix_status",
    description:
      "Returns Bacen Pix API v2.11.0 gateway status (active PSP preset, mTLS readiness, live vs sandbox mode, Tax Split support) and recent Pix charges.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        limit: { type: "number", description: "Max recent Pix charges to include (default: 10, max: 50)." },
      },
    },
  },
  {
    name: "erp_pix_create_cob",
    description:
      "Creates an immediate Bacen Pix v2.11.0 charge (PUT /cob/{txid}) with EMVCo BR Code (Pix Copia e Cola), alphanumeric CNPJ support (IN RFB 2229/2024), and optional automatic Split Tributario (CBS + IBS via Receita Federal RTC).",
    inputSchema: {
      type: "object",
      required: ["valor"],
      properties: {
        tenantId: { type: "string" },
        valor: { type: "number", description: "Charge amount in BRL (e.g. 249.90)." },
        orderNumber: { type: "string", description: "Optional ERP order number for automatic vw_payment_reconciliation matching." },
        txid: { type: "string", description: "Optional explicit 26..35 alphanumeric txid." },
        expiracao: { type: "number", description: "Expiration in seconds (default: 3600)." },
        solicitacaoPagador: { type: "string" },
        devedor: {
          type: "object",
          description: "Optional debtor { nome, cpf | cnpj (supports alphanumeric CNPJ) }.",
        },
        autoTaxSplit: {
          type: "boolean",
          description: "Auto-populate v2.11.0 Split Tributario (tributo.cbs / tributo.ibs + valorLiquidoEstimado) via RTC bridge.",
        },
      },
    },
  },
  {
    name: "erp_pix_create_cobv",
    description:
      "Creates a due-date Bacen Pix v2.11.0 charge (PUT /cobv/{txid}) with due date, optional fine/interest/discount, alphanumeric CNPJ support, and optional Split Tributario.",
    inputSchema: {
      type: "object",
      required: ["valor", "dataDeVencimento", "devedor"],
      properties: {
        tenantId: { type: "string" },
        valor: { type: "number", description: "Charge amount in BRL." },
        dataDeVencimento: { type: "string", description: "Due date in YYYY-MM-DD format." },
        validadeAposVencimento: { type: "number", description: "Days valid after due date (default: 30)." },
        orderNumber: { type: "string" },
        devedor: {
          type: "object",
          description: "Required debtor { nome, cpf | cnpj (numeric or alphanumeric) }.",
        },
        autoTaxSplit: { type: "boolean", description: "Auto-populate v2.11.0 Split Tributario via RTC bridge." },
      },
    },
  },
  {
    name: "erp_pix_refund",
    description:
      "Requests a Bacen Pix v2.11.0 refund (PUT /pix/{e2eid}/devolucao/{id}) enforcing the original Pix value limit and updating local payment reconciliation.",
    inputSchema: {
      type: "object",
      required: ["e2eid", "valor"],
      properties: {
        tenantId: { type: "string" },
        e2eid: { type: "string", description: "32-character Bacen Pix endToEndId." },
        valor: { type: "number", description: "Refund amount in BRL (must be <= original Pix amount)." },
        descricao: { type: "string" },
      },
    },
  },
  {
    name: "erp_pix_create_rec",
    description:
      "Creates a Bacen Pix v2.11.0 Pix Automático recurrence mandate (POST /rec) with alphanumeric CNPJ validation (IN RFB 2229/2024), optional recebedor.convenio, periodicidade, and retry policy (NAO_PERMITE | PERMITE_3R_7D).",
    inputSchema: {
      type: "object",
      required: ["contrato", "devedor", "dataInicial", "periodicidade"],
      properties: {
        tenantId: { type: "string" },
        contrato: { type: "string", description: "Contract or subscription identifier (1..35 chars)." },
        objeto: { type: "string", description: "Optional human-readable recurrence description (max 35 chars)." },
        devedor: {
          type: "object",
          description: "Required debtor { nome, cpf | cnpj (supports alphanumeric CNPJ) }.",
        },
        dataInicial: { type: "string", description: "Estimated first payment date (YYYY-MM-DD)." },
        dataFinal: { type: "string", description: "Optional end date (YYYY-MM-DD)." },
        periodicidade: {
          type: "string",
          enum: ["SEMANAL", "MENSAL", "TRIMESTRAL", "SEMESTRAL", "ANUAL"],
          description: "Recurrence billing frequency.",
        },
        valorRec: {
          type: "number",
          description: "Optional fixed recurring amount in BRL (mutually exclusive with valorMinimoRecebedor).",
        },
        valorMinimoRecebedor: {
          type: "number",
          description: "Optional minimum amount floor in BRL (mutually exclusive with valorRec).",
        },
        convenio: { type: "string", description: "Optional recebedor.convenio agreement code (max 60 chars)." },
        politicaRetentativa: {
          type: "string",
          enum: ["NAO_PERMITE", "PERMITE_3R_7D"],
          description: "Post-due retry policy (default: NAO_PERMITE).",
        },
      },
    },
  },
  {
    name: "erp_pix_schedule_cobr",
    description:
      "Schedules a Bacen Pix v2.11.0 Pix Automático recurring charge (PUT /cobr/{txid}) linked to an idRec, with ajusteDiaUtil, optional v2.11.0 Split Tributário (CBS + IBS via RTC), and valorLiquidoEstimado.",
    inputSchema: {
      type: "object",
      required: ["idRec", "valor", "dataDeVencimento", "recebedor"],
      properties: {
        tenantId: { type: "string" },
        idRec: { type: "string", description: "29-character Bacen Pix Automático idRec (R[R|N]...)." },
        txid: { type: "string", description: "Optional 26..35 alphanumeric txid." },
        orderNumber: { type: "string", description: "Optional ERP order/contract reference for reconciliation." },
        valor: { type: "number", description: "Recurring charge amount in BRL." },
        dataDeVencimento: { type: "string", description: "Due date (YYYY-MM-DD)." },
        ajusteDiaUtil: {
          type: "boolean",
          description: "Shift settlement date to next business day when due date is non-business (default: true).",
        },
        infoAdicional: { type: "string", description: "Optional invoice note (max 140 chars)." },
        recebedor: {
          type: "object",
          description: "Required receiver account { agencia?, conta, tipoConta: 'CORRENTE' | 'POUPANCA' | 'PAGAMENTO' }.",
        },
        autoTaxSplit: {
          type: "boolean",
          description: "Auto-populate v2.11.0 Split Tributario (CBS + IBS) via RTC bridge.",
        },
      },
    },
  },
  {
    name: "erp_bling_situacoes",
    description:
      "Discovers and caches account-specific Bling v3 module status IDs and names via GET /situacoes/modulos (essential because Bling order status IDs are customizable per account).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        modulo: {
          type: "string",
          description: "Optional module name or numeric ID filter (e.g. 'Vendas').",
        },
        refresh: {
          type: "boolean",
          description: "Bypass the 10-minute status cache and refresh from Bling (default: false).",
        },
      },
    },
  },
  {
    name: "erp_bling_nfe_document",
    description:
      "Downloads an NF-e XML or DANFE PDF summary by 44-digit chaveAcesso via Bling v341+ GET /nfe/documento/{chaveAcesso}?formato=xml|pdf.",
    inputSchema: {
      type: "object",
      required: ["chaveAcesso"],
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        chaveAcesso: {
          type: "string",
          description: "44-digit NF-e access key (chave de acesso).",
        },
        formato: {
          type: "string",
          enum: ["xml", "pdf"],
          description: "Document format: 'xml' (returns XML text) or 'pdf' (returns byte count & base64 preview, default: 'xml').",
        },
      },
    },
  },
  {
    name: "erp_ca_cobranca_get",
    description:
      "Fetches a Conta Azul v2 charge by ID via GET /v1/financeiro/cobrancas/{id}. Since v2.1.2026.12.22, returns pix_copia_e_cola, linha_digitavel, and codigo_barras directly (ready for WhatsApp/MCP delivery without PDF rendering).",
    inputSchema: {
      type: "object",
      required: ["chargeId"],
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        chargeId: { type: "string", description: "Conta Azul charge UUID." },
      },
    },
  },
  {
    name: "erp_ca_cobranca_create",
    description:
      "Creates a new Conta Azul v2 charge (BOLETO, PIX_COBRANCA, or LINK_PAGAMENTO) via POST /v1/financeiro/cobrancas. Requires human approval in automated agents.",
    inputSchema: {
      type: "object",
      required: ["payload"],
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        payload: {
          type: "object",
          description: "Official Conta Azul POST /v1/financeiro/cobrancas JSON payload.",
        },
      },
    },
  },
  {
    name: "erp_ca_nfe_document",
    description:
      "Downloads a Conta Azul v2 NF-e XML (or ZIP archive when CC-e exists) by 44-digit chaveAcesso via GET /v1/notas-fiscais/{chave}.",
    inputSchema: {
      type: "object",
      required: ["chaveAcesso"],
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        chaveAcesso: { type: "string", description: "44-digit NF-e access key." },
      },
    },
  },
  {
    name: "erp_olist_caixa_saldos",
    description:
      "Queries Olist ERP v3.1.26 cash account balances by period via GET /caixa/saldos (with pre-flight date-range validation).",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        dataInicial: { type: "string", description: "Start date (YYYY-MM-DD, paired with dataFinal)." },
        dataFinal: { type: "string", description: "End date (YYYY-MM-DD, paired with dataInicial)." },
      },
    },
  },
  {
    name: "erp_olist_nota_document",
    description:
      "Downloads an Olist ERP v3 invoice receipt (DANFE PDF/HTML/PNG via GET /notas/{idNota}/comprovante) or authorized NF-e XML (GET /notas/{idNota}/xml).",
    inputSchema: {
      type: "object",
      required: ["idNota"],
      properties: {
        tenantId: { type: "string", description: "Optional tenant ID (default: 'default')." },
        idNota: { type: "string", description: "Numeric Olist invoice ID." },
        format: {
          type: "string",
          enum: ["pdf", "html", "png", "xml"],
          description: "Document format: 'xml' (text), 'html' (text), or 'pdf'/'png' (byte summary + download route, default: 'xml').",
        },
      },
    },
  },
];

const MCP_RESOURCES: McpResourceDefinition[] = [
  {
    uri: "sidecar://status/overview",
    name: "ERP Sidecar Live Status",
    description: "Gateway mode, storage driver, rate-limit quota, cache stats, and synced entity counts.",
    mimeType: "application/json",
  },
  {
    uri: "sidecar://bi/summary",
    name: "ERP BI Summary",
    description: "Aggregated revenue, average ticket, low-stock count, and recent daily sales.",
    mimeType: "application/json",
  },
  {
    uri: "sidecar://legal/notice",
    name: "Legal & Trademark Notice",
    description: "MIT license and non-affiliation disclosure for Bling / LWSA S/A.",
    mimeType: "text/plain",
  },
];

/**
 * Built-in Model Context Protocol (MCP) server (JSON-RPC 2.0).
 * Works identically over both Streamable HTTP (`POST /_sidecar/mcp`) and `stdio` (`erp-sidecar mcp`).
 */
export class SidecarMcpServer {
  constructor(private readonly deps: McpServerDeps) {}

  listTools(ctx: McpRequestContext = {}): McpToolDefinition[] {
    if (ctx.scopedTenantId && ctx.isAdmin !== true) {
      return MCP_TOOLS.filter((tool) => !ADMIN_ONLY_MCP_TOOLS.has(tool.name));
    }
    return MCP_TOOLS;
  }

  listResources(): McpResourceDefinition[] {
    return MCP_RESOURCES;
  }

  listPrompts(): McpPromptDefinition[] {
    return MCP_PROMPTS;
  }

  getWriteApprovalConfig(): {
    enabled: boolean;
    ttlSec: number;
    minBrl: number;
    gatedTools: string[];
  } {
    return {
      enabled: this.deps.config.mcpRequireApprovalForWrites,
      ttlSec: this.deps.config.mcpApprovalTtlSec,
      minBrl: this.deps.config.mcpApprovalMinBrl,
      gatedTools: Array.from(WRITE_APPROVAL_MCP_TOOLS),
    };
  }

  async listPendingApprovals(filters?: {
    tenantId?: string;
    status?: McpApprovalStatus;
    limit?: number;
  }): Promise<McpPendingApprovalRecord[]> {
    const rows = await this.deps.store.listMcpApprovals(filters);
    const now = Date.now();
    for (const row of rows) {
      if ((row.status === "pending" || row.status === "approved") && row.expiresAt <= now) {
        const transitioned = await this.deps.store.transitionMcpApproval({
          id: row.id,
          fromStatuses: ["pending", "approved"],
          toStatus: "expired",
          decidedAt: now,
        });
        if (transitioned) {
          row.status = "expired";
          row.decidedAt = now;
          await this.deps.store.insertMcpApprovalAudit({
            approvalId: row.id,
            tenantId: row.tenantId,
            toolName: row.toolName,
            callerIdentity: row.callerIdentity,
            argsDigest: row.argsDigest,
            event: "expired",
            actor: "system",
            outcome: "Approval TTL elapsed before execution.",
            createdAt: now,
          });
        }
      }
    }
    if (filters?.status) {
      return rows.filter((r) => r.status === filters.status);
    }
    return rows;
  }

  async listApprovalAudit(filters?: {
    tenantId?: string;
    approvalId?: string;
    toolName?: string;
    limit?: number;
  }): Promise<McpApprovalAuditRecord[]> {
    return this.deps.store.listMcpApprovalAudit(filters);
  }

  async approvePendingTool(
    id: string,
    options: {
      actor?: string;
      note?: string;
      expectedDigest?: string;
      execute?: boolean;
    } = {}
  ): Promise<McpApprovalDecisionResult> {
    const approvalId = id.trim();
    const record = await this.deps.store.getMcpApproval(approvalId);
    if (!record) {
      return {
        httpStatus: 404,
        status: "not_found",
        error: `Approval '${approvalId}' not found.`,
      };
    }

    const actor = sanitizeActor(options.actor ?? "admin");
    const note = typeof options.note === "string" ? options.note.slice(0, 500) : "";
    const now = Date.now();

    if (options.expectedDigest && options.expectedDigest.trim() !== record.argsDigest) {
      await this.deps.store.insertMcpApprovalAudit({
        approvalId: record.id,
        tenantId: record.tenantId,
        toolName: record.toolName,
        callerIdentity: record.callerIdentity,
        argsDigest: record.argsDigest,
        event: "replay_blocked",
        actor,
        outcome: "Argument digest mismatch on operator approval.",
        createdAt: now,
      });
      return {
        httpStatus: 409,
        status: "conflict",
        error: "Argument digest mismatch: approval rejected.",
        approval: record,
      };
    }

    if (record.expiresAt <= now) {
      if (record.status === "pending" || record.status === "approved") {
        await this.deps.store.transitionMcpApproval({
          id: record.id,
          fromStatuses: ["pending", "approved"],
          toStatus: "expired",
          decidedAt: now,
        });
        await this.deps.store.insertMcpApprovalAudit({
          approvalId: record.id,
          tenantId: record.tenantId,
          toolName: record.toolName,
          callerIdentity: record.callerIdentity,
          argsDigest: record.argsDigest,
          event: "expired",
          actor,
          outcome: "Attempted to approve expired request.",
          createdAt: now,
        });
      }
      const updated = (await this.deps.store.getMcpApproval(record.id)) ?? record;
      return {
        httpStatus: 410,
        status: "expired",
        error: `Approval '${record.id}' has expired.`,
        approval: updated,
      };
    }

    if (record.status !== "pending") {
      await this.deps.store.insertMcpApprovalAudit({
        approvalId: record.id,
        tenantId: record.tenantId,
        toolName: record.toolName,
        callerIdentity: record.callerIdentity,
        argsDigest: record.argsDigest,
        event: "replay_blocked",
        actor,
        outcome: `Approval already in terminal/decided state '${record.status}'.`,
        createdAt: now,
      });
      return {
        httpStatus: 409,
        status: "conflict",
        error: `Approval '${record.id}' cannot be approved from status '${record.status}'.`,
        approval: record,
      };
    }

    const executeImmediately = options.execute !== false;
    const targetStatus: McpApprovalStatus = executeImmediately ? "executed" : "approved";
    const transitioned = await this.deps.store.transitionMcpApproval({
      id: record.id,
      fromStatuses: ["pending"],
      toStatus: targetStatus,
      decisionBy: actor,
      decisionNote: note,
      decidedAt: now,
      executedAt: executeImmediately ? now : undefined,
    });

    if (!transitioned) {
      await this.deps.store.insertMcpApprovalAudit({
        approvalId: record.id,
        tenantId: record.tenantId,
        toolName: record.toolName,
        callerIdentity: record.callerIdentity,
        argsDigest: record.argsDigest,
        event: "replay_blocked",
        actor,
        outcome: "Concurrent approval/execution race blocked.",
        createdAt: now,
      });
      const current = (await this.deps.store.getMcpApproval(record.id)) ?? record;
      return {
        httpStatus: 409,
        status: "conflict",
        error: `Approval '${record.id}' was already decided concurrently.`,
        approval: current,
      };
    }

    await this.deps.store.insertMcpApprovalAudit({
      approvalId: record.id,
      tenantId: record.tenantId,
      toolName: record.toolName,
      callerIdentity: record.callerIdentity,
      argsDigest: record.argsDigest,
      event: "approved",
      actor,
      outcome: executeImmediately ? "Approved for immediate execution." : "Pre-approved for single-use MCP replay.",
      createdAt: now,
    });

    if (!executeImmediately) {
      const updated = (await this.deps.store.getMcpApproval(record.id)) ?? record;
      return {
        httpStatus: 200,
        status: "approved",
        approval: updated,
      };
    }

    let storedArgs: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(record.argsJson) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        storedArgs = parsed as Record<string, unknown>;
      }
    } catch {
      storedArgs = {};
    }

    const result = await this.executeTool(record.toolName, storedArgs, record.tenantId);
    const resultJson = JSON.stringify(result);
    await this.deps.store.updateMcpApprovalResult(record.id, resultJson);
    await this.deps.store.insertMcpApprovalAudit({
      approvalId: record.id,
      tenantId: record.tenantId,
      toolName: record.toolName,
      callerIdentity: record.callerIdentity,
      argsDigest: record.argsDigest,
      event: result.isError ? "execution_failed" : "executed",
      actor,
      outcome: result.isError ? "Tool execution returned an error." : "Tool executed successfully.",
      createdAt: Date.now(),
    });

    const updated = (await this.deps.store.getMcpApproval(record.id)) ?? record;
    return {
      httpStatus: 200,
      status: "executed",
      approval: updated,
      result,
    };
  }

  async rejectPendingTool(
    id: string,
    options: { actor?: string; note?: string } = {}
  ): Promise<McpApprovalDecisionResult> {
    const approvalId = id.trim();
    const record = await this.deps.store.getMcpApproval(approvalId);
    if (!record) {
      return {
        httpStatus: 404,
        status: "not_found",
        error: `Approval '${approvalId}' not found.`,
      };
    }

    const actor = sanitizeActor(options.actor ?? "admin");
    const note = typeof options.note === "string" ? options.note.slice(0, 500) : "";
    const now = Date.now();

    if (record.expiresAt <= now && (record.status === "pending" || record.status === "approved")) {
      await this.deps.store.transitionMcpApproval({
        id: record.id,
        fromStatuses: ["pending", "approved"],
        toStatus: "expired",
        decidedAt: now,
      });
      await this.deps.store.insertMcpApprovalAudit({
        approvalId: record.id,
        tenantId: record.tenantId,
        toolName: record.toolName,
        callerIdentity: record.callerIdentity,
        argsDigest: record.argsDigest,
        event: "expired",
        actor,
        outcome: "Approval expired before rejection.",
        createdAt: now,
      });
      const updated = (await this.deps.store.getMcpApproval(record.id)) ?? record;
      return {
        httpStatus: 410,
        status: "expired",
        error: `Approval '${record.id}' has expired.`,
        approval: updated,
      };
    }

    const transitioned = await this.deps.store.transitionMcpApproval({
      id: record.id,
      fromStatuses: ["pending", "approved"],
      toStatus: "rejected",
      decisionBy: actor,
      decisionNote: note,
      decidedAt: now,
    });

    if (!transitioned) {
      return {
        httpStatus: 409,
        status: "conflict",
        error: `Approval '${record.id}' cannot be rejected from status '${record.status}'.`,
        approval: record,
      };
    }

    await this.deps.store.insertMcpApprovalAudit({
      approvalId: record.id,
      tenantId: record.tenantId,
      toolName: record.toolName,
      callerIdentity: record.callerIdentity,
      argsDigest: record.argsDigest,
      event: "rejected",
      actor,
      outcome: note || "Rejected by operator.",
      createdAt: now,
    });

    const updated = (await this.deps.store.getMcpApproval(record.id)) ?? record;
    return {
      httpStatus: 200,
      status: "rejected",
      approval: updated,
    };
  }

  async handleJsonRpc(
    raw: unknown,
    ctx: McpRequestContext = {}
  ): Promise<JsonRpcResponse | null> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC Request object." },
      };
    }

    const req = raw as Partial<JsonRpcRequest>;
    const id = req.id !== undefined ? req.id : null;
    const isNotification = req.id === undefined;

    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      return isNotification
        ? null
        : {
            jsonrpc: "2.0",
            id,
            error: { code: -32600, message: "Request must have jsonrpc='2.0' and string method." },
          };
    }

    if (req.method === "notifications/initialized" || req.method.startsWith("notifications/")) {
      return null;
    }

    try {
      const result = await this.dispatch(req.method, req.params ?? {}, ctx);
      if (isNotification) return null;
      return { jsonrpc: "2.0", id, result };
    } catch (err) {
      if (isNotification) return null;
      const code = err instanceof McpMethodNotFoundError ? -32601 : -32602;
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  /**
   * Starts newline-delimited JSON-RPC MCP transport over stdin/stdout (`erp-sidecar mcp`).
   * Never writes diagnostic logs to stdout (stderr only).
   */
  startStdio(): void {
    const rl = readline.createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
    });

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      void (async () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          const errResp: JsonRpcResponse = {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error: invalid JSON." },
          };
          process.stdout.write(`${JSON.stringify(errResp)}\n`);
          return;
        }

        const resp = await this.handleJsonRpc(parsed, {
          isAdmin: true,
          callerIdentity: "stdio",
        });
        if (resp !== null) {
          process.stdout.write(`${JSON.stringify(resp)}\n`);
        }
      })();
    });
  }

  private async dispatch(
    method: string,
    params: Record<string, unknown>,
    ctx: McpRequestContext = {}
  ): Promise<unknown> {
    switch (method) {
      case "initialize": {
        const clientVersion =
          typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26";
        return {
          protocolVersion: clientVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: "erp-sidecar",
            version: APP_VERSION,
          },
          instructions:
            "Rate-safe MCP server for ERP Sidecar (unofficial multi-ERP gateway for Bling v3, Olist/Tiny v3 & Conta Azul v2, SQL/BI mirror, financial/marketplace tools, and customer-support assistant). Prefer SQL/BI mirror tools (erp_bi_summary, erp_lookup_order_status, erp_lookup_product_stock) and native MCP prompts (prompts/list) before calling erp_api_get to conserve upstream API quota.",
        };
      }

      case "ping":
        return {};

      case "tools/list":
        return { tools: this.listTools(ctx) };

      case "tools/call":
        return this.callTool(
          String(params.name ?? ""),
          (params.arguments as Record<string, unknown> | undefined) ?? {},
          ctx
        );

      case "resources/list":
        return { resources: MCP_RESOURCES };

      case "resources/read":
        return this.readResource(String(params.uri ?? ""), ctx);

      case "prompts/list":
        return {
          prompts: MCP_PROMPTS.map((p) => ({
            name: p.name,
            description: p.description,
            arguments: p.arguments,
          })),
        };

      case "prompts/get":
        return this.getPrompt(
          String(params.name ?? ""),
          (params.arguments as Record<string, unknown> | undefined) ?? {},
          ctx
        );

      default:
        throw new McpMethodNotFoundError(`Method not found: ${method}`);
    }
  }

  private async callTool(
    name: string,
    args: Record<string, unknown>,
    ctx: McpRequestContext = {}
  ): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
    const scopedTenant = ctx.scopedTenantId;
    const isScopedNonAdmin = Boolean(scopedTenant) && ctx.isAdmin !== true;

    if (isScopedNonAdmin) {
      if (ADMIN_ONLY_MCP_TOOLS.has(name)) {
        return errorResult(
          `MCP tool '${name}' requires SIDECAR_ADMIN_KEY (not available to tenant-scoped API keys).`
        );
      }

      const requestedRaw = args.tenantId ?? args.tenant;
      if (
        requestedRaw !== undefined &&
        requestedRaw !== null &&
        String(requestedRaw).trim() !== ""
      ) {
        const requestedTenant = sanitizeTenant(requestedRaw);
        if (requestedTenant !== scopedTenant) {
          return errorResult(
            `Tenant unauthorized: API key is scoped to tenant "${scopedTenant}" and cannot access tenant "${requestedTenant}".`
          );
        }
      }
    }

    const tenantId =
      isScopedNonAdmin && scopedTenant
        ? scopedTenant
        : sanitizeTenant(args.tenantId ?? args.tenant);

    // Human-in-the-Loop Write Approval Gate (Issue #38)
    if (
      this.deps.config.mcpRequireApprovalForWrites &&
      WRITE_APPROVAL_MCP_TOOLS.has(name)
    ) {
      const callerIdentity =
        ctx.callerIdentity ??
        (isScopedNonAdmin && scopedTenant
          ? `tenant:${scopedTenant}`
          : ctx.isAdmin
            ? "admin"
            : "anonymous");
      const rawApprovalId =
        typeof args._approvalId === "string" ? args._approvalId.trim() : "";
      const { canonicalJson, digest: argsDigest } = canonicalizeArgsForDigest(args);
      const now = Date.now();

      if (rawApprovalId) {
        const existing = await this.deps.store.getMcpApproval(rawApprovalId);
        if (!existing) {
          await this.deps.store.insertMcpApprovalAudit({
            approvalId: rawApprovalId,
            tenantId,
            toolName: name,
            callerIdentity,
            argsDigest,
            event: "replay_blocked",
            actor: callerIdentity,
            outcome: "Unknown approvalId supplied on MCP replay.",
            createdAt: now,
          });
          return errorResult(`Invalid approvalId '${rawApprovalId}': approval request not found.`);
        }

        if (existing.expiresAt <= now) {
          if (existing.status === "pending" || existing.status === "approved") {
            await this.deps.store.transitionMcpApproval({
              id: existing.id,
              fromStatuses: ["pending", "approved"],
              toStatus: "expired",
              decidedAt: now,
            });
            await this.deps.store.insertMcpApprovalAudit({
              approvalId: existing.id,
              tenantId: existing.tenantId,
              toolName: existing.toolName,
              callerIdentity,
              argsDigest,
              event: "expired",
              actor: callerIdentity,
              outcome: "Attempted MCP replay with expired approvalId.",
              createdAt: now,
            });
          }
          return errorResult(`Approval '${existing.id}' has expired.`);
        }

        if (
          existing.tenantId !== tenantId ||
          existing.toolName !== name ||
          existing.argsDigest !== argsDigest
        ) {
          await this.deps.store.insertMcpApprovalAudit({
            approvalId: existing.id,
            tenantId,
            toolName: name,
            callerIdentity,
            argsDigest,
            event: "replay_blocked",
            actor: callerIdentity,
            outcome: "Replay blocked: tool, tenant, or argument digest does not match approved payload.",
            createdAt: now,
          });
          return errorResult(
            `Approval '${existing.id}' does not match this tool, tenant, or exact argument digest (modified replay blocked).`
          );
        }

        if (existing.status !== "approved") {
          await this.deps.store.insertMcpApprovalAudit({
            approvalId: existing.id,
            tenantId: existing.tenantId,
            toolName: existing.toolName,
            callerIdentity,
            argsDigest,
            event: "replay_blocked",
            actor: callerIdentity,
            outcome: `Replay blocked: approval is in status '${existing.status}' (expected 'approved').`,
            createdAt: now,
          });
          return errorResult(
            `Approval '${existing.id}' cannot be executed (current status: '${existing.status}').`
          );
        }

        // Single-use atomic claim
        const claimed = await this.deps.store.transitionMcpApproval({
          id: existing.id,
          fromStatuses: ["approved"],
          toStatus: "executed",
          executedAt: now,
        });
        if (!claimed) {
          await this.deps.store.insertMcpApprovalAudit({
            approvalId: existing.id,
            tenantId: existing.tenantId,
            toolName: existing.toolName,
            callerIdentity,
            argsDigest,
            event: "replay_blocked",
            actor: callerIdentity,
            outcome: "Single-use approval token was already consumed.",
            createdAt: now,
          });
          return errorResult(`Approval '${existing.id}' has already been consumed.`);
        }

        const replayArgs = stripInternalApprovalFields(args);
        const result = await this.executeTool(name, replayArgs, tenantId);
        await this.deps.store.updateMcpApprovalResult(existing.id, JSON.stringify(result));
        await this.deps.store.insertMcpApprovalAudit({
          approvalId: existing.id,
          tenantId: existing.tenantId,
          toolName: existing.toolName,
          callerIdentity,
          argsDigest,
          event: result.isError ? "execution_failed" : "executed",
          actor: callerIdentity,
          outcome: result.isError
            ? "Approved MCP replay returned a tool error."
            : "Approved MCP replay executed successfully.",
          createdAt: Date.now(),
        });
        return result;
      }

      const amountBrl = extractApprovalAmountBrl(name, args);
      if (
        this.deps.config.mcpApprovalMinBrl > 0 &&
        amountBrl !== null &&
        amountBrl < this.deps.config.mcpApprovalMinBrl
      ) {
        await this.deps.store.insertMcpApprovalAudit({
          approvalId: "",
          tenantId,
          toolName: name,
          callerIdentity,
          argsDigest,
          event: "auto_approved_below_threshold",
          actor: "policy",
          outcome: `Auto-approved monetary write (${amountBrl} BRL < ${this.deps.config.mcpApprovalMinBrl} BRL threshold).`,
          createdAt: now,
        });
        return this.executeTool(name, args, tenantId);
      }

      const approvalId = `apr_${crypto.randomUUID()}`;
      const expiresAt = now + this.deps.config.mcpApprovalTtlSec * 1000;
      const sanitizedPreview = redactSensitiveArgs(stripInternalApprovalFields(args));
      await this.deps.store.insertMcpApproval({
        id: approvalId,
        tenantId,
        toolName: name,
        argsDigest,
        argsJson: canonicalJson,
        argsPreviewJson: JSON.stringify(sanitizedPreview),
        callerIdentity,
        amountBrl,
        status: "pending",
        decisionBy: "",
        decisionNote: "",
        executionResultJson: "",
        expiresAt,
        createdAt: now,
        decidedAt: null,
        executedAt: null,
      });
      await this.deps.store.insertMcpApprovalAudit({
        approvalId,
        tenantId,
        toolName: name,
        callerIdentity,
        argsDigest,
        event: "requested",
        actor: callerIdentity,
        outcome: "Pending human-in-the-loop approval before execution.",
        createdAt: now,
      });

      return textResult({
        status: "pending_approval",
        approvalId,
        tool: name,
        tenantId,
        argsDigest,
        amountBrl,
        expiresAt: new Date(expiresAt).toISOString(),
        approveEndpoint: `/_sidecar/mcp/approvals/${approvalId}/approve`,
        rejectEndpoint: `/_sidecar/mcp/approvals/${approvalId}/reject`,
        message:
          "Write action paused by Human-in-the-Loop approval gate. Approve in /_sidecar/ui or via POST /_sidecar/mcp/approvals/:id/approve with SIDECAR_ADMIN_KEY.",
      });
    }

    return this.executeTool(name, args, tenantId);
  }

  private async executeTool(
    name: string,
    args: Record<string, unknown>,
    tenantId: string
  ): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
    const result = await this.executeToolInner(name, args, tenantId);
    if (!this.deps.config.mcpMaskPii) {
      return result;
    }
    return {
      ...result,
      content: result.content.map((item) => ({
        ...item,
        text: maskMcpToolTextOutput(item.text),
      })),
    };
  }

  private async executeToolInner(
    name: string,
    args: Record<string, unknown>,
    tenantId: string
  ): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
    try {
      switch (name) {
        case "erp_bi_summary": {
          const data = await this.deps.store.getBiSummary(tenantId);
          return textResult(data);
        }

        case "erp_sales_daily": {
          const limit = clampInt(args.limit, 30, 1, 365);
          const rows = await this.deps.store.getSalesDaily(tenantId, limit);
          return textResult({ tenantId, rows });
        }

        case "erp_bi_cashflow": {
          const from = typeof args.from === "string" && args.from.trim() ? args.from.trim() : undefined;
          const to = typeof args.to === "string" && args.to.trim() ? args.to.trim() : undefined;
          const limit = clampInt(args.limit, 30, 1, 365);
          const rows = await this.deps.store.getCashflowDaily(tenantId, {
            from,
            to,
            limit,
          });
          const totals = rows.reduce(
            (acc, row) => ({
              inflows: Number((acc.inflows + row.inflows).toFixed(2)),
              outflows: Number((acc.outflows + row.outflows).toFixed(2)),
              net_balance: Number((acc.net_balance + row.net_balance).toFixed(2)),
              receivables_count: acc.receivables_count + row.receivables_count,
              payables_count: acc.payables_count + row.payables_count,
            }),
            { inflows: 0, outflows: 0, net_balance: 0, receivables_count: 0, payables_count: 0 }
          );
          return textResult({
            tenantId,
            filters: { from: from ?? null, to: to ?? null, limit },
            totals,
            rows,
          });
        }

        case "erp_low_stock_products": {
          const threshold = Number.isFinite(Number(args.threshold))
            ? Number(args.threshold)
            : 10;
          const limit = clampInt(args.limit, 50, 1, 200);
          const items = await this.deps.store.getLowStockProducts(
            tenantId,
            threshold,
            limit
          );
          return textResult({ tenantId, threshold, items });
        }

        case "erp_lookup_order_status": {
          const numero = typeof args.numero === "string" ? args.numero : undefined;
          const documento = typeof args.documento === "string" ? args.documento : undefined;
          if (!numero && !documento) {
            return errorResult("Provide at least 'numero' or 'documento'.");
          }
          const orders = await this.deps.assist.lookupOrderStatus(tenantId, {
            numero,
            documento,
          });
          return textResult({ tenantId, count: orders.length, orders });
        }

        case "erp_lookup_product_stock": {
          const query = typeof args.query === "string" ? args.query.trim() : "";
          if (!query) {
            return errorResult("Required argument 'query' cannot be empty.");
          }
          const limit = clampInt(args.limit, 10, 1, 100);
          const products = await this.deps.assist.lookupProductStock(
            tenantId,
            query,
            limit
          );
          return textResult({ tenantId, count: products.length, products });
        }

        case "erp_gateway_metrics": {
          const [tenantRateLimit, syncCounts] = await Promise.all([
            this.deps.rateLimiter.getTenantStats(tenantId),
            this.deps.store.getSyncCounts(tenantId),
          ]);
          return textResult(
            this.deps.metrics.snapshot({
              mode: this.deps.config.gatewayMode,
              storageDriver: this.deps.store.driver,
              cacheEntries: this.deps.cache.size(),
              tenantRateLimit,
              syncCounts,
            })
          );
        }

        case "erp_sync_now": {
          const rawRes = typeof args.resource === "string" ? args.resource : "all";
          const rawMode =
            args.mode === "full" || args.mode === "incremental"
              ? args.mode
              : "incremental";
          const since = typeof args.since === "string" ? args.since : undefined;
          const allowed: SyncResource[] = [
            "all",
            "products",
            "contacts",
            "orders",
            "invoices",
            "accounts_payable",
            "accounts_receivable",
          ];
          if (!allowed.includes(rawRes as SyncResource)) {
            return errorResult(`Invalid resource '${rawRes}'. Allowed: ${allowed.join(", ")}`);
          }
          const report = await this.deps.syncEngine.syncAll(
            tenantId,
            rawRes as SyncResource,
            { mode: rawMode as SyncMode, since }
          );
          return textResult(report);
        }

        case "erp_list_webhook_dlq": {
          const status =
            args.status === "failed" || args.status === "replayed"
              ? args.status
              : undefined;
          const limit = clampInt(args.limit, 50, 1, 200);
          const items = await this.deps.store.listWebhookDlq(status, limit);
          return textResult({ count: items.length, items });
        }

        case "erp_api_get": {
          const rawPath = typeof args.path === "string" ? args.path.trim() : "";
          if (!rawPath.startsWith("/") || rawPath.startsWith("//") || rawPath.includes("..")) {
            return errorResult(
              "Argument 'path' must be a safe relative Bling v3 path starting with '/' (e.g. '/produtos?pagina=1')."
            );
          }
          const result = await this.deps.proxy.forward({
            tenantId,
            method: "GET",
            pathWithQuery: rawPath,
            bypassCache: args.bypassCache === true,
          });
          let parsedBody: unknown = result.body;
          try {
            parsedBody = JSON.parse(result.body);
          } catch {
            // Keep string body
          }
          return textResult({
            status: result.status,
            cacheStatus: result.cacheStatus,
            queueWaitMs: result.queueWaitMs,
            data: parsedBody,
          });
        }

        case "erp_rtc_status": {
          return textResult(this.deps.rtc.getStatus());
        }

        case "erp_rtc_audit_catalog": {
          const date = typeof args.date === "string" ? args.date : undefined;
          const report = await this.deps.rtc.auditCatalog(tenantId, date);
          return textResult(report);
        }

        case "erp_rtc_simulate": {
          const regime: RtcRegime =
            args.regime === "simples-nacional" ? "simples-nacional" : "regime-regular";
          const report = await this.deps.rtc.simulateTax({
            tenantId,
            regime,
            orderNumber: typeof args.orderNumber === "string" ? args.orderNumber : undefined,
            dhFatoGerador: typeof args.dhFatoGerador === "string" ? args.dhFatoGerador : undefined,
            municipio: typeof args.municipio === "number" ? args.municipio : undefined,
            uf: typeof args.uf === "string" ? args.uf : undefined,
            itens: Array.isArray(args.itens)
              ? (args.itens as RtcSimulationItemInput[])
              : undefined,
          });
          return textResult(report);
        }

        case "erp_mp_reconciliation": {
          const statusFilter = typeof args.status === "string" ? args.status : undefined;
          const report = await this.deps.mercadoPago.getReconciliationSummary(
            tenantId,
            statusFilter
          );
          return textResult(report);
        }

        case "erp_mp_sync_payments": {
          const limit = clampInt(args.limit, 50, 1, 100);
          const result = await this.deps.mercadoPago.syncPayments(tenantId, limit);
          return textResult(result);
        }

        case "erp_mp_create_pix": {
          const amount = Number(args.transactionAmount);
          const email = typeof args.payerEmail === "string" ? args.payerEmail.trim() : "";
          if (!Number.isFinite(amount) || amount <= 0 || !email) {
            return errorResult("Provide positive 'transactionAmount' and valid 'payerEmail'.");
          }
          const res = await this.deps.mercadoPago.createPixPayment({
            tenantId,
            transactionAmount: amount,
            description:
              typeof args.description === "string" && args.description.trim()
                ? args.description.trim()
                : `Cobranca Pedido ${String(args.externalReference ?? "")}`.trim(),
            externalReference:
              typeof args.externalReference === "string" ? args.externalReference : undefined,
            payerEmail: email,
            payerDocument:
              typeof args.payerDocument === "string" ? args.payerDocument : undefined,
            idempotencyKey:
              typeof args.idempotencyKey === "string" ? args.idempotencyKey : undefined,
          });
          return textResult(res);
        }

        case "erp_ml_sync": {
          const res = await this.deps.mercadoLivre.syncListingsAndQuestions(tenantId);
          return textResult(res);
        }

        case "erp_ml_stock_drift": {
          const statusFilter = typeof args.status === "string" ? args.status : undefined;
          const report = await this.deps.mercadoLivre.getStockDriftReport(tenantId, statusFilter);
          return textResult(report);
        }

        case "erp_ml_unanswered_questions": {
          const statusFilter =
            typeof args.status === "string" && args.status.trim()
              ? args.status.trim()
              : "UNANSWERED";
          const res = await this.deps.mercadoLivre.listQuestionsEnriched(tenantId, statusFilter);
          return textResult(res);
        }

        case "erp_ml_answer_question": {
          const qId = String(args.questionId ?? "").trim();
          const text = typeof args.text === "string" ? args.text.trim() : "";
          if (!qId || !text) {
            return errorResult("Provide both 'questionId' and non-empty 'text'.");
          }
          const res = await this.deps.mercadoLivre.answerQuestion(tenantId, qId, text);
          return textResult(res);
        }

        case "erp_whatsapp_status": {
          const instance = typeof args.instance === "string" ? args.instance : undefined;
          const res = await this.deps.evolution.getConnectionState(instance);
          return textResult(res);
        }

        case "erp_whatsapp_send_text": {
          const number = typeof args.number === "string" ? args.number.trim() : "";
          const text = typeof args.text === "string" ? args.text.trim() : "";
          if (!number || !text) {
            return errorResult("Provide both 'number' and non-empty 'text'.");
          }
          const res = await this.deps.evolution.sendText({
            tenantId,
            number,
            text,
            orderNumber: typeof args.orderNumber === "string" ? args.orderNumber : undefined,
          });
          return textResult(res);
        }

        case "erp_whatsapp_notify_order": {
          const orderNumber = String(args.orderNumber ?? "").trim();
          if (!orderNumber) {
            return errorResult("Provide required 'orderNumber'.");
          }
          const res = await this.deps.evolution.notifyOrderUpdate({
            tenantId,
            orderNumber,
            phone: typeof args.phone === "string" ? args.phone : undefined,
            eventType: typeof args.eventType === "string" ? args.eventType : undefined,
            force: args.force === true,
            customNote: typeof args.customNote === "string" ? args.customNote : undefined,
          });
          return textResult(res);
        }

        case "erp_whatsapp_send_pix": {
          const amount = Number(args.transactionAmount);
          const email = typeof args.payerEmail === "string" ? args.payerEmail.trim() : "";
          if (!Number.isFinite(amount) || amount <= 0 || !email) {
            return errorResult("Provide positive 'transactionAmount' and valid 'payerEmail'.");
          }
          const res = await this.deps.evolution.sendPixCharge({
            tenantId,
            orderNumber: typeof args.orderNumber === "string" ? args.orderNumber : undefined,
            phone: typeof args.phone === "string" ? args.phone : undefined,
            transactionAmount: amount,
            payerEmail: email,
            payerDocument:
              typeof args.payerDocument === "string" ? args.payerDocument : undefined,
          });
          return textResult(res);
        }

        case "erp_ca_financial_summary": {
          const idsClientes = Array.isArray(args.idsClientes)
            ? args.idsClientes.map(String).filter(Boolean)
            : undefined;
          const idsFornecedores = Array.isArray(args.idsFornecedores)
            ? args.idsFornecedores.map(String).filter(Boolean)
            : undefined;
          const report = await this.deps.contaAzul.getFinancialSummary(tenantId, {
            fromDate: typeof args.fromDate === "string" ? args.fromDate : undefined,
            toDate: typeof args.toDate === "string" ? args.toDate : undefined,
            idsClientes,
            idsFornecedores,
            fetchBalances: args.fetchBalances !== false,
          });
          return textResult(report);
        }

        case "erp_ca_nfse_list": {
          const from = typeof args.dataCompetenciaDe === "string" ? args.dataCompetenciaDe.trim() : "";
          const to = typeof args.dataCompetenciaAte === "string" ? args.dataCompetenciaAte.trim() : "";
          if (!from || !to) {
            return errorResult("Provide both 'dataCompetenciaDe' and 'dataCompetenciaAte' (YYYY-MM-DD).");
          }
          const report = await this.deps.contaAzul.listNfseAcrossDateRange(tenantId, {
            dataCompetenciaDe: from,
            dataCompetenciaAte: to,
            pageSize: typeof args.pageSize === "number" ? args.pageSize : undefined,
          });
          return textResult(report);
        }

        case "erp_ca_revoke_connection": {
          const companyId = typeof args.companyId === "string" ? args.companyId : undefined;
          const res = await this.deps.contaAzul.revokeConnection(tenantId, companyId);
          return textResult(res);
        }

        case "erp_openbot_status": {
          const limit = clampInt(args.limit, 10, 1, 50);
          const deliveries = await this.deps.store.listOpenBotDeliveries(tenantId, { limit });
          const payload: Record<string, unknown> = {
            status: this.deps.openbot.getStatus(),
            recentDeliveriesCount: deliveries.length,
            recentDeliveries: deliveries.map((d) => ({
              deliveryId: d.deliveryId,
              eventType: d.eventType,
              mode: d.mode,
              authMode: d.authMode,
              status: d.status,
              httpStatus: d.httpStatus,
              attempts: d.attempts,
              updatedAt: new Date(d.updatedAt).toISOString(),
              ...(d.lastError ? { lastError: d.lastError } : {}),
            })),
          };
          if (args.includeConfig === true) {
            payload.integrationBundle = this.deps.openbot.buildIntegrationBundle({ tenantId });
          }
          return textResult(payload);
        }

        case "erp_openbot_trigger_routine": {
          const dispatchMode = args.mode === "digest" ? "digest" : "event";
          const deliveryId =
            typeof args.deliveryId === "string" && args.deliveryId.trim()
              ? args.deliveryId.trim()
              : undefined;

          if (dispatchMode === "digest") {
            const threshold = clampInt(args.lowStockThreshold, 10, 0, 10000);
            const eventType =
              typeof args.type === "string" && args.type.trim() ? args.type.trim() : undefined;
            const res = await this.deps.openbot.dispatchOperationalDigest({
              tenantId,
              lowStockThreshold: threshold,
              eventType,
              deliveryId,
            });
            return textResult(res);
          }

          const eventType = typeof args.type === "string" ? args.type.trim() : "";
          if (!eventType) {
            return errorResult("Provide required 'type' (e.g. 'erp.ops.alert') or set mode='digest'.");
          }
          const rawAuthMode = args.authMode;
          const authMode: OpenBotAuthMode | undefined =
            rawAuthMode === "hmac" ||
            rawAuthMode === "standard-webhooks" ||
            rawAuthMode === "bearer"
              ? rawAuthMode
              : undefined;

          const res = await this.deps.openbot.sendEvent({
            tenantId,
            type: eventType,
            data: args.data ?? {},
            deliveryId,
            authMode,
          });
          return textResult(res);
        }

        case "erp_agentes_chat_status": {
          const limit = clampInt(args.limit, 10, 1, 50);
          const deliveries = await this.deps.store.listAgentesChatDeliveries(tenantId, {
            limit,
          });
          const payload: Record<string, unknown> = {
            status: this.deps.agentesChat.getStatus(),
            recentDeliveriesCount: deliveries.length,
            recentDeliveries: deliveries.map((d) => ({
              idempotencyKey: d.idempotencyKey,
              eventType: d.eventType,
              groupKey: d.groupKey,
              mode: d.mode,
              signed: d.signed,
              status: d.status,
              runId: d.runId || null,
              httpStatus: d.httpStatus,
              attempts: d.attempts,
              updatedAt: new Date(d.updatedAt).toISOString(),
              ...(d.lastError ? { lastError: d.lastError } : {}),
            })),
          };
          if (args.includeConfig === true) {
            payload.integrationBundle = this.deps.agentesChat.buildIntegrationBundle({
              tenantId,
            });
          }
          return textResult(payload);
        }

        case "erp_agentes_chat_send_event": {
          const eventName =
            typeof args.event === "string" && args.event.trim()
              ? args.event.trim()
              : typeof args.type === "string" && args.type.trim()
                ? args.type.trim()
                : "";
          if (!eventName) {
            return errorResult("Provide required 'event' (e.g. 'erp.ops.alert').");
          }
          const res = await this.deps.agentesChat.sendEvent({
            tenantId,
            event: eventName,
            groupKey:
              typeof args.groupKey === "string" && args.groupKey.trim()
                ? args.groupKey.trim()
                : undefined,
            data: args.data ?? {},
            idempotencyKey:
              typeof args.idempotencyKey === "string" && args.idempotencyKey.trim()
                ? args.idempotencyKey.trim()
                : undefined,
          });
          return textResult(res);
        }

        case "erp_agentes_chat_send_digest": {
          const threshold = clampInt(args.lowStockThreshold, 10, 0, 10000);
          const res = await this.deps.agentesChat.dispatchOperationalDigest({
            tenantId,
            lowStockThreshold: threshold,
            eventType:
              typeof args.eventType === "string" && args.eventType.trim()
                ? args.eventType.trim()
                : undefined,
            groupKey:
              typeof args.groupKey === "string" && args.groupKey.trim()
                ? args.groupKey.trim()
                : undefined,
            idempotencyKey:
              typeof args.idempotencyKey === "string" && args.idempotencyKey.trim()
                ? args.idempotencyKey.trim()
                : undefined,
          });
          return textResult(res);
        }

        case "erp_agentes_chat_deliveries": {
          const limit = clampInt(args.limit, 20, 1, 100);
          const rawStatus = args.status;
          const status =
            rawStatus === "accepted" ||
            rawStatus === "duplicate" ||
            rawStatus === "simulated" ||
            rawStatus === "failed"
              ? rawStatus
              : undefined;
          const deliveries = await this.deps.store.listAgentesChatDeliveries(tenantId, {
            eventType: typeof args.eventType === "string" ? args.eventType : undefined,
            groupKey: typeof args.groupKey === "string" ? args.groupKey : undefined,
            status,
            limit,
          });
          return textResult({
            tenantId,
            count: deliveries.length,
            deliveries: deliveries.map((d) => ({
              idempotencyKey: d.idempotencyKey,
              eventType: d.eventType,
              groupKey: d.groupKey,
              mode: d.mode,
              signed: d.signed,
              status: d.status,
              runId: d.runId || null,
              httpStatus: d.httpStatus,
              attempts: d.attempts,
              updatedAt: new Date(d.updatedAt).toISOString(),
              ...(d.lastError ? { lastError: d.lastError } : {}),
            })),
          });
        }

        case "erp_pix_status": {
          const limit = clampInt(args.limit, 10, 1, 50);
          const [charges, recurrences, recurringCharges, batches] = await Promise.all([
            this.deps.store.listPixCharges(tenantId, { limit }),
            this.deps.store.listPixRecurrences(tenantId, { limit }),
            this.deps.store.listPixRecurringCharges(tenantId, { limit }),
            this.deps.store.listPixCobVBatches(tenantId, limit),
          ]);
          return textResult({
            status: this.deps.bacenPix.getStatus(),
            recentChargesCount: charges.length,
            recentCharges: charges.map((ch) => ({
              txid: ch.txid,
              kind: ch.kind,
              status: ch.status,
              orderNumber: ch.orderNumber,
              amount: ch.amount,
              cbsAmount: ch.cbsAmount,
              ibsAmount: ch.ibsAmount,
              estimatedNetAmount: ch.estimatedNetAmount,
              endToEndId: ch.endToEndId,
            })),
            recurrencesCount: recurrences.length,
            recentRecurrences: recurrences.map((r) => ({
              idRec: r.idRec,
              status: r.status,
              contractId: r.contractId,
              periodicidade: r.periodicidade,
              retryPolicy: r.retryPolicy,
              fixedAmount: r.fixedAmount,
              solicRecId: r.solicRecId,
              solicRecStatus: r.solicRecStatus,
              rejectionCode: r.rejectionCode,
            })),
            recurringChargesCount: recurringCharges.length,
            recentRecurringCharges: recurringCharges.map((rc) => ({
              txid: rc.txid,
              idRec: rc.idRec,
              status: rc.status,
              dueDate: rc.dueDate,
              amount: rc.amount,
              estimatedNetAmount: rc.estimatedNetAmount,
              attemptsCount: rc.attemptsCount,
              lastRejectionCode: rc.lastRejectionCode,
            })),
            cobvBatchesCount: batches.length,
          });
        }

        case "erp_pix_create_cob": {
          const valor = Number(args.valor);
          if (!Number.isFinite(valor) || valor <= 0) {
            return errorResult("Provide positive numeric 'valor'.");
          }
          const res = await this.deps.bacenPix.createImmediateCharge({
            tenantId,
            valor,
            orderNumber: typeof args.orderNumber === "string" ? args.orderNumber : undefined,
            txid: typeof args.txid === "string" ? args.txid : undefined,
            expiracao: typeof args.expiracao === "number" ? args.expiracao : undefined,
            solicitacaoPagador:
              typeof args.solicitacaoPagador === "string" ? args.solicitacaoPagador : undefined,
            devedor:
              args.devedor && typeof args.devedor === "object"
                ? (args.devedor as BacenPixDebtorInput)
                : undefined,
            autoTaxSplit: args.autoTaxSplit === true,
          });
          return textResult(res);
        }

        case "erp_pix_create_cobv": {
          const valor = Number(args.valor);
          const due =
            typeof args.dataDeVencimento === "string" ? args.dataDeVencimento.trim() : "";
          const devedor =
            args.devedor && typeof args.devedor === "object"
              ? (args.devedor as BacenPixDebtorInput)
              : null;
          if (!Number.isFinite(valor) || valor <= 0 || !due || !devedor) {
            return errorResult("Provide 'valor' (>0), 'dataDeVencimento' (YYYY-MM-DD), and 'devedor'.");
          }
          const res = await this.deps.bacenPix.createDueDateCharge({
            tenantId,
            valor,
            dataDeVencimento: due,
            validadeAposVencimento:
              typeof args.validadeAposVencimento === "number"
                ? args.validadeAposVencimento
                : undefined,
            orderNumber: typeof args.orderNumber === "string" ? args.orderNumber : undefined,
            devedor,
            autoTaxSplit: args.autoTaxSplit === true,
          });
          return textResult(res);
        }

        case "erp_pix_refund": {
          const e2eid = typeof args.e2eid === "string" ? args.e2eid.trim() : "";
          const valor = Number(args.valor);
          if (!e2eid || !Number.isFinite(valor) || valor <= 0) {
            return errorResult("Provide valid 'e2eid' and positive 'valor'.");
          }
          const res = await this.deps.bacenPix.refundPix({
            tenantId,
            e2eid,
            valor,
            descricao: typeof args.descricao === "string" ? args.descricao : undefined,
          });
          return textResult(res);
        }

        case "erp_pix_create_rec": {
          const contrato = typeof args.contrato === "string" ? args.contrato.trim() : "";
          const dataInicial = typeof args.dataInicial === "string" ? args.dataInicial.trim() : "";
          const periodicidade =
            typeof args.periodicidade === "string"
              ? (args.periodicidade.trim().toUpperCase() as PixRecPeriodicidade)
              : ("" as PixRecPeriodicidade);
          const devedor =
            args.devedor && typeof args.devedor === "object"
              ? (args.devedor as BacenPixDebtorInput)
              : null;
          if (!contrato || !dataInicial || !periodicidade || !devedor) {
            return errorResult(
              "Provide 'contrato', 'devedor' ({ nome, cpf|cnpj }), 'dataInicial' (YYYY-MM-DD), and 'periodicidade'."
            );
          }
          const res = await this.deps.bacenPix.createRecurrence({
            tenantId,
            vinculo: {
              contrato,
              objeto: typeof args.objeto === "string" ? args.objeto : undefined,
              devedor,
            },
            calendario: {
              dataInicial,
              dataFinal: typeof args.dataFinal === "string" ? args.dataFinal : undefined,
              periodicidade,
            },
            valor:
              typeof args.valorRec === "number" || typeof args.valorMinimoRecebedor === "number"
                ? {
                    valorRec: typeof args.valorRec === "number" ? args.valorRec : undefined,
                    valorMinimoRecebedor:
                      typeof args.valorMinimoRecebedor === "number"
                        ? args.valorMinimoRecebedor
                        : undefined,
                  }
                : undefined,
            recebedor:
              typeof args.convenio === "string" && args.convenio.trim()
                ? { convenio: args.convenio.trim() }
                : undefined,
            politicaRetentativa:
              typeof args.politicaRetentativa === "string"
                ? (args.politicaRetentativa.trim().toUpperCase() as PixRecRetryPolicy)
                : undefined,
          });
          return textResult(res);
        }

        case "erp_pix_schedule_cobr": {
          const idRec = typeof args.idRec === "string" ? args.idRec.trim() : "";
          const valor = Number(args.valor);
          const due =
            typeof args.dataDeVencimento === "string" ? args.dataDeVencimento.trim() : "";
          const recObj =
            args.recebedor && typeof args.recebedor === "object"
              ? (args.recebedor as {
                  agencia?: string;
                  conta?: string;
                  tipoConta?: PixRecReceiverAccountType;
                })
              : null;
          if (!idRec || !Number.isFinite(valor) || valor <= 0 || !due || !recObj?.conta || !recObj?.tipoConta) {
            return errorResult(
              "Provide 'idRec', positive 'valor', 'dataDeVencimento' (YYYY-MM-DD), and 'recebedor' ({ conta, tipoConta })."
            );
          }
          const res = await this.deps.bacenPix.createRecurringCharge({
            tenantId,
            idRec,
            txid: typeof args.txid === "string" ? args.txid : undefined,
            orderNumber: typeof args.orderNumber === "string" ? args.orderNumber : undefined,
            valor,
            dataDeVencimento: due,
            ajusteDiaUtil: typeof args.ajusteDiaUtil === "boolean" ? args.ajusteDiaUtil : true,
            infoAdicional: typeof args.infoAdicional === "string" ? args.infoAdicional : undefined,
            recebedor: {
              agencia: recObj.agencia,
              conta: recObj.conta,
              tipoConta: recObj.tipoConta,
            },
            autoTaxSplit: args.autoTaxSplit === true,
          });
          return textResult(res);
        }

        case "erp_bling_situacoes": {
          const res = await this.deps.syncEngine.getBlingModuleStatuses(tenantId, {
            modulo: typeof args.modulo === "string" ? args.modulo : undefined,
            refresh: args.refresh === true,
          });
          return textResult(res);
        }

        case "erp_bling_nfe_document": {
          const chaveAcesso =
            typeof args.chaveAcesso === "string" ? args.chaveAcesso.trim() : "";
          if (!chaveAcesso) {
            return errorResult("Provide 44-digit 'chaveAcesso'.");
          }
          const formato = args.formato === "pdf" ? "pdf" : "xml";
          const doc = await this.deps.syncEngine.downloadNfeDocument(
            tenantId,
            chaveAcesso,
            formato
          );
          if (doc.bodyBytes) {
            const b64 = Buffer.from(doc.bodyBytes).toString("base64");
            return textResult({
              status: doc.status,
              chaveAcesso: doc.chaveAcesso,
              formato: doc.formato,
              contentType: doc.contentType,
              bytes: doc.bodyBytes.byteLength,
              base64Preview: b64.slice(0, 128),
              downloadRoute: `/_sidecar/bling/nfe/documento/${doc.chaveAcesso}?formato=pdf`,
            });
          }
          return textResult({
            status: doc.status,
            chaveAcesso: doc.chaveAcesso,
            formato: doc.formato,
            contentType: doc.contentType,
            xml: doc.body,
          });
        }

        case "erp_ca_cobranca_get": {
          const chargeId = typeof args.chargeId === "string" ? args.chargeId.trim() : "";
          if (!chargeId) {
            return errorResult("Provide required 'chargeId'.");
          }
          const res = await this.deps.contaAzul.getChargeById(tenantId, chargeId);
          return textResult(res);
        }

        case "erp_ca_cobranca_create": {
          const payload =
            args.payload && typeof args.payload === "object" && !Array.isArray(args.payload)
              ? (args.payload as Record<string, unknown>)
              : null;
          if (!payload) {
            return errorResult("Provide required 'payload' object.");
          }
          const res = await this.deps.contaAzul.createCharge(tenantId, payload);
          return textResult(res);
        }

        case "erp_ca_nfe_document": {
          const chaveAcesso =
            typeof args.chaveAcesso === "string" ? args.chaveAcesso.trim() : "";
          if (!chaveAcesso) {
            return errorResult("Provide 44-digit 'chaveAcesso'.");
          }
          const doc = await this.deps.contaAzul.downloadNfeByKey(tenantId, chaveAcesso);
          if (doc.bodyBytes) {
            return textResult({
              status: doc.status,
              chaveAcesso: doc.chaveAcesso,
              contentType: doc.contentType,
              isZip: doc.isZip === true,
              bytes: doc.bodyBytes.byteLength,
              base64Preview: Buffer.from(doc.bodyBytes).toString("base64").slice(0, 128),
              downloadRoute: `/_sidecar/conta-azul/nfe/${doc.chaveAcesso}`,
            });
          }
          return textResult({
            status: doc.status,
            chaveAcesso: doc.chaveAcesso,
            contentType: doc.contentType,
            isZip: false,
            xml: doc.body,
          });
        }

        case "erp_olist_caixa_saldos": {
          const res = await this.deps.olist.getCashBalances(tenantId, {
            dataInicial: typeof args.dataInicial === "string" ? args.dataInicial : undefined,
            dataFinal: typeof args.dataFinal === "string" ? args.dataFinal : undefined,
          });
          return textResult(res);
        }

        case "erp_olist_nota_document": {
          const idNota = String(args.idNota ?? "").trim();
          if (!idNota) {
            return errorResult("Provide required numeric 'idNota'.");
          }
          const rawFormat = typeof args.format === "string" ? args.format.toLowerCase() : "xml";
          const format =
            rawFormat === "pdf" || rawFormat === "html" || rawFormat === "png" || rawFormat === "xml"
              ? rawFormat
              : "xml";
          const doc = await this.deps.olist.downloadNotaDocument(tenantId, idNota, format);
          if (doc.bodyBytes) {
            return textResult({
              status: doc.status,
              idNota: doc.idNota,
              format: doc.format,
              contentType: doc.contentType,
              bytes: doc.bodyBytes.byteLength,
              base64Preview: Buffer.from(doc.bodyBytes).toString("base64").slice(0, 128),
              downloadRoute: `/_sidecar/olist/notas/${doc.idNota}/comprovante?format=${doc.format}`,
            });
          }
          return textResult({
            status: doc.status,
            idNota: doc.idNota,
            format: doc.format,
            contentType: doc.contentType,
            content: doc.body,
          });
        }

        default:
          return errorResult(`Unknown MCP tool: ${name}`);
      }
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  }

  private async readResource(
    uri: string,
    ctx: McpRequestContext = {}
  ): Promise<{
    contents: Array<{ uri: string; mimeType: string; text: string }>;
  }> {
    const scopedTenant = ctx.scopedTenantId;
    const isScopedNonAdmin = Boolean(scopedTenant) && ctx.isAdmin !== true;

    if (uri === "sidecar://legal/notice") {
      return {
        contents: [
          {
            uri,
            mimeType: "text/plain",
            text: LEGAL_NOTICE_TEXT,
          },
        ],
      };
    }

    if (uri === "sidecar://status/overview") {
      if (isScopedNonAdmin) {
        throw new Error(
          "MCP resource 'sidecar://status/overview' requires SIDECAR_ADMIN_KEY."
        );
      }
      const [tenantRateLimit, syncCounts] = await Promise.all([
        this.deps.rateLimiter.getTenantStats("default"),
        this.deps.store.getSyncCounts("default"),
      ]);
      const data = this.deps.metrics.snapshot({
        mode: this.deps.config.gatewayMode,
        storageDriver: this.deps.store.driver,
        cacheEntries: this.deps.cache.size(),
        tenantRateLimit,
        syncCounts,
      });
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(data, null, 2),
          },
        ],
      };
    }

    if (uri === "sidecar://bi/summary") {
      const targetTenant = isScopedNonAdmin && scopedTenant ? scopedTenant : "default";
      const summary = await this.deps.store.getBiSummary(targetTenant);
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(summary, null, 2),
          },
        ],
      };
    }

    throw new Error(`Unknown MCP resource URI: ${uri}`);
  }

  getPrompt(
    name: string,
    args: Record<string, unknown> = {},
    ctx: McpRequestContext = {}
  ): {
    name: string;
    version: string;
    description: string;
    messages: McpPromptMessage[];
  } {
    const promptDef = MCP_PROMPTS.find((p) => p.name === name.trim());
    if (!promptDef) {
      throw new Error(`Unknown MCP prompt: ${name}`);
    }

    const scopedTenant = ctx.scopedTenantId;
    const isScopedNonAdmin = Boolean(scopedTenant) && ctx.isAdmin !== true;
    const requestedRaw = args.tenantId ?? args.tenant;
    if (
      isScopedNonAdmin &&
      requestedRaw !== undefined &&
      requestedRaw !== null &&
      String(requestedRaw).trim() !== ""
    ) {
      const requestedTenant = sanitizeTenant(requestedRaw);
      if (requestedTenant !== scopedTenant) {
        throw new Error(
          `Tenant unauthorized: API key is scoped to tenant "${scopedTenant}" and cannot request prompt for tenant "${requestedTenant}".`
        );
      }
    }

    const tenantId =
      isScopedNonAdmin && scopedTenant
        ? scopedTenant
        : sanitizeTenant(args.tenantId ?? args.tenant);

    switch (promptDef.name) {
      case "daily-ops-briefing": {
        const days = clampInt(args.days, 7, 1, 90);
        return {
          name: promptDef.name,
          version: promptDef.version,
          description: promptDef.description,
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: [
                  `Generate an executive daily operations briefing for ERP Sidecar tenant "${tenantId}" (zero upstream ERP API quota).`,
                  "Follow this exact read-only sequence:",
                  `1. Call erp_bi_summary({ tenantId: "${tenantId}" }) for revenue KPIs, order counts, and low-stock totals.`,
                  `2. Call erp_bi_cashflow({ tenantId: "${tenantId}", limit: ${days} }) for the last ${days}-day inflows, outflows, and net balance.`,
                  `3. Call erp_low_stock_products({ tenantId: "${tenantId}", threshold: 10, limit: 20 }) to list critical replenishment SKUs.`,
                  `4. Call erp_ml_stock_drift({ tenantId: "${tenantId}", status: "OVERSELL_RISK", limit: 20 }) to detect Mercado Livre oversell exposure.`,
                  "Output a concise Portuguese (PT-BR) executive summary with KPI highlights, top 3 urgent actions, and zero fabricated values.",
                ].join("\n"),
              },
            },
          ],
        };
      }

      case "triage-ml-oversell": {
        const sku = typeof args.sku === "string" ? args.sku.trim() : "";
        return {
          name: promptDef.name,
          version: promptDef.version,
          description: promptDef.description,
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: [
                  `Triage Mercado Livre oversell risks for tenant "${tenantId}"${sku ? ` focusing on SKU "${sku}"` : ""}.`,
                  "Follow this safe verification plan:",
                  `1. Call erp_ml_stock_drift({ tenantId: "${tenantId}", status: "OVERSELL_RISK", limit: 50 }) from the local SQL mirror (zero API quota).`,
                  sku
                    ? `2. Call erp_lookup_product_stock({ tenantId: "${tenantId}", query: "${sku}" }) to verify exact ERP balance and active status.`
                    : `2. For each flagged SKU, call erp_lookup_product_stock({ tenantId: "${tenantId}", query: "<sku>" }) to cross-check ERP balance.`,
                  `3. Call erp_ml_unanswered_questions({ tenantId: "${tenantId}", limit: 20 }) to check if buyers are asking about affected listings.`,
                  "4. Produce a prioritized ERP -> Mercado Livre stock correction table (SKU, ML ID, ERP stock, ML stock, delta, recommended action) without mutating external listings automatically.",
                ].join("\n"),
              },
            },
          ],
        };
      }

      case "reconcile-payments": {
        const provider =
          typeof args.provider === "string" &&
          ["all", "mercadopago", "bacen-pix"].includes(args.provider.trim().toLowerCase())
            ? args.provider.trim().toLowerCase()
            : "all";
        return {
          name: promptDef.name,
          version: promptDef.version,
          description: promptDef.description,
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: [
                  `Run a payment reconciliation audit for tenant "${tenantId}" (provider filter: "${provider}") using local SQL/BI mirror tools first.`,
                  "Execute in order:",
                  `1. Call erp_mp_reconciliation({ tenantId: "${tenantId}", status: "AMOUNT_MISMATCH", limit: 50 }).`,
                  `2. Call erp_mp_reconciliation({ tenantId: "${tenantId}", status: "UNPAID_IN_GATEWAY", limit: 50 }).`,
                  `3. Call erp_mp_reconciliation({ tenantId: "${tenantId}", status: "REFUNDED_OR_CHARGEBACK", limit: 50 }).`,
                  provider === "all" || provider === "bacen-pix"
                    ? `4. Call erp_pix_status({ tenantId: "${tenantId}" }) to inspect Bacen Pix charge settlement totals.`
                    : "4. Skip Bacen Pix status because provider filter is restricted to mercadopago.",
                  "5. Summarize total discrepancy amount (BRL), group by root cause, and flag any refund or charge action that requires human approval before execution.",
                ].join("\n"),
              },
            },
          ],
        };
      }

      case "tax-reform-readiness": {
        const regime = args.regime === "simples" ? "simples" : "regular";
        const year = clampInt(args.year, 2027, 2026, 2033);
        return {
          name: promptDef.name,
          version: promptDef.version,
          description: promptDef.description,
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: [
                  `Run a Brazilian Tax Reform (IBS/CBS) readiness audit for tenant "${tenantId}" (regime: "${regime}", comparing 2026 vs ${year}).`,
                  "Follow this deterministic RFB RTC sequence:",
                  `1. Call erp_rtc_status({ tenantId: "${tenantId}" }) to verify whether the official Receita Federal RTC calculator is online or in fallback mode.`,
                  `2. Call erp_rtc_audit_catalog({ tenantId: "${tenantId}", limit: 100 }) to detect products with missing/invalid 8-digit NCM codes.`,
                  `3. Select up to 5 top-priced active products with valid NCMs and call erp_rtc_simulate({ tenantId: "${tenantId}", regime: "${regime}", dataFatoGerador: "2026-07-01", itens: [...] }) and again for "${year}-07-01".`,
                  `4. Deliver a structured readiness report: % of catalog with valid NCM, exact IBS/CBS tax delta between 2026 and ${year}, and recommended fiscal remediation steps.`,
                ].join("\n"),
              },
            },
          ],
        };
      }

      default:
        throw new Error(`Unknown MCP prompt: ${name}`);
    }
  }
}

class McpMethodNotFoundError extends Error {}

const SENSITIVE_ARG_KEY_RE =
  /secret|token|password|passphrase|apikey|api_key|authorization|private|pfx|cert/i;

function stripInternalApprovalFields(args: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "_approvalId") continue;
    cleaned[k] = v;
  }
  return cleaned;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const val = (value as Record<string, unknown>)[key];
    if (val === undefined) continue;
    sorted[key] = canonicalizeValue(val);
  }
  return sorted;
}

export function canonicalizeArgsForDigest(args: Record<string, unknown>): {
  canonicalJson: string;
  digest: string;
} {
  const cleaned = stripInternalApprovalFields(args);
  const canonicalJson = JSON.stringify(canonicalizeValue(cleaned));
  const hex = crypto.createHash("sha256").update(canonicalJson).digest("hex");
  return { canonicalJson, digest: `sha256:${hex}` };
}

function redactSensitiveArgs(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redactSensitiveArgs(item));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_ARG_KEY_RE.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = redactSensitiveArgs(v);
    }
  }
  return out;
}

function extractApprovalAmountBrl(
  toolName: string,
  args: Record<string, unknown>
): number | null {
  const parseAmount = (raw: unknown): number | null => {
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return raw;
    if (typeof raw === "string" && raw.trim() !== "") {
      const parsed = Number(raw.trim().replace(",", "."));
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
    return null;
  };

  switch (toolName) {
    case "erp_mp_create_pix":
    case "erp_whatsapp_send_pix":
      return parseAmount(args.transactionAmount ?? args.amount);
    case "erp_pix_create_cob":
    case "erp_pix_create_cobv":
    case "erp_pix_schedule_cobr":
    case "erp_pix_refund":
      return parseAmount(args.valor ?? args.amount);
    case "erp_pix_create_rec":
      return parseAmount(args.valorRec ?? args.valorMinimoRecebedor ?? args.valor);
    case "erp_ca_cobranca_create": {
      const payload =
        args.payload && typeof args.payload === "object" && !Array.isArray(args.payload)
          ? (args.payload as Record<string, unknown>)
          : null;
      return parseAmount(args.amount ?? payload?.valor ?? payload?.valor_total ?? payload?.amount);
    }
    default:
      return null;
  }
}

function sanitizeActor(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._:@-]/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "admin";
}

function sanitizeTenant(raw: unknown): string {
  if (typeof raw !== "string") return "default";
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "default";
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function textResult(payload: unknown): {
  content: Array<{ type: "text"; text: string }>;
} {
  return {
    content: [
      {
        type: "text",
        text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function errorResult(message: string): {
  content: Array<{ type: "text"; text: string }>;
  isError: true;
} {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message }) }],
    isError: true,
  };
}
