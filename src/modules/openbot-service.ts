import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import type { BlingWebhookPayload } from "../core/webhook-hub.js";
import {
  isValidOpenBotDeliveryId,
  signOpenBotWebhook,
  signStandardWebhook,
} from "../storage/crypto.js";
import type { OpenBotDeliveryRecord, StorageAdapter } from "../storage/types.js";
import { APP_USER_AGENT } from "../version.js";

export type OpenBotAuthMode = "hmac" | "standard-webhooks" | "bearer";

export interface OpenBotFetchResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}

export type OpenBotFetcher = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<OpenBotFetchResponse>;

export interface OpenBotSendEventInput {
  tenantId?: string;
  type: string;
  data?: unknown;
  occurredAt?: string;
  deliveryId?: string;
  authMode?: OpenBotAuthMode;
}

export interface OpenBotSendEventResult {
  ok: boolean;
  mode: "sandbox" | "live";
  authMode: OpenBotAuthMode;
  status: OpenBotDeliveryRecord["status"];
  httpStatus: number;
  deliveryId: string;
  eventType: string;
  occurredAt: string;
  attempts: number;
  targetOrigin: string;
  payloadBytes: number;
  dataSpillWarning: boolean;
  signaturePreview: string;
  responseSnippet?: string;
  lastError?: string;
}

export interface OpenBotDigestOptions {
  tenantId?: string;
  lowStockThreshold?: number;
  eventType?: string;
  deliveryId?: string;
}

export interface OpenBotUrlValidationResult {
  valid: boolean;
  reason?: string;
  origin?: string;
  redactedTarget?: string;
  isLoopback?: boolean;
}

const MAX_OPENBOT_BODY_BYTES = 512 * 1024; // 512 KiB documented OpenBot webhook payload limit
const DATA_SPILL_THRESHOLD_CHARS = 60_000; // OpenBot writes data > 60k chars to a file on host
const SANDBOX_OPENBOT_SECRET = "whsec_sandbox_openbot_routine_secret_for_local_testing";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const DISALLOWED_SECRET_QUERY_PARAMS = new Set([
  "token",
  "secret",
  "key",
  "apikey",
  "api_key",
  "signature",
  "auth",
  "password",
]);
const RETRYABLE_HTTP_STATUSES = new Set([429, 503, 504]);

export class OpenBotConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenBotConfigError";
  }
}

/**
 * Validates an OpenBot webhook URL with fail-closed rules:
 * - Only `https:` is allowed for remote hosts (`http:` allowed strictly on loopback).
 * - Rejects embedded URL credentials (`user:pass@`) and secret-like query parameters.
 */
export function validateOpenBotWebhookUrl(rawUrl: string): OpenBotUrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, reason: "OPENBOT_WEBHOOK_URL is not a valid URL." };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      valid: false,
      reason: `Unsupported URL protocol "${parsed.protocol}". Use https:// (or http:// only on localhost/127.0.0.1).`,
    };
  }

  const hostLower = parsed.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(hostLower);
  if (parsed.protocol === "http:" && !isLoopback) {
    return {
      valid: false,
      reason: `Refusing plain http:// OpenBot webhook URL on non-loopback host "${parsed.hostname}". Use https://.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      reason: "OPENBOT_WEBHOOK_URL must not contain embedded username/password credentials.",
    };
  }

  for (const key of parsed.searchParams.keys()) {
    if (DISALLOWED_SECRET_QUERY_PARAMS.has(key.toLowerCase())) {
      return {
        valid: false,
        reason: `OPENBOT_WEBHOOK_URL must not carry secrets in query parameter "?${key}=". Use OPENBOT_WEBHOOK_SECRET with signed headers.`,
      };
    }
  }

  return {
    valid: true,
    origin: parsed.origin,
    redactedTarget: redactOpenBotWebhookTarget(parsed),
    isLoopback,
  };
}

/**
 * Redacts potential path tokens (e.g. OpenBot URL-with-secret `/v1/webhooks/<id>/<token>`)
 * so secrets never leak into logs, status endpoints, or diagnostics.
 */
export function redactOpenBotWebhookTarget(parsedOrRaw: URL | string): string {
  let parsed: URL;
  if (typeof parsedOrRaw === "string") {
    try {
      parsed = new URL(parsedOrRaw);
    } catch {
      return "(invalid-url)";
    }
  } else {
    parsed = parsedOrRaw;
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return parsed.origin;
  }
  if (segments.length >= 4 && segments[0] === "v1" && segments[1] === "webhooks") {
    return `${parsed.origin}/v1/webhooks/${segments[2]}/[REDACTED]`;
  }
  if (segments.length === 3 && segments[0] === "v1" && segments[1] === "webhooks") {
    const routeId = segments[2] ?? "";
    const maskedId = routeId.length > 8 ? `${routeId.slice(0, 6)}...` : routeId;
    return `${parsed.origin}/v1/webhooks/${maskedId}`;
  }
  return `${parsed.origin}/${segments[0]}/...`;
}

export function sanitizeOpenBotDeliveryId(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._:-]/g, "-");
  const prefixed = /^[A-Za-z0-9]/.test(cleaned) ? cleaned : `ev-${cleaned}`;
  const trimmed = prefixed.slice(0, 256);
  return isValidOpenBotDeliveryId(trimmed) ? trimmed : crypto.randomUUID();
}

/**
 * Independent, MIT-licensed OpenBot interoperability bridge:
 * - Signs & dispatches events to OpenBot Webhook Routines using OpenBot's documented
 *   HMAC-SHA256 protocol (`X-OpenBot-Timestamp`, `X-OpenBot-Delivery-Id`, `X-OpenBot-Signature`),
 *   Standard Webhooks v1, or Authorization Bearer headers.
 * - Preserves identical `deliveryId` and exact wire body bytes across retries (429/503/504)
 *   while recomputing a fresh timestamp and HMAC signature per attempt.
 * - Generates ready-to-use OpenBot MCP (`stdio` + Streamable HTTP), Agent Skill (`SKILL.md`),
 *   and JSON Pointer Webhook Routine recipes.
 */
export class OpenBotService {
  private readonly fetcher: OpenBotFetcher;
  private readonly pendingForwards = new Set<Promise<void>>();

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    fetcher?: OpenBotFetcher
  ) {
    this.fetcher = fetcher ?? ((url, init) => fetch(url, init));
  }

  get isLiveConfigured(): boolean {
    if (!this.config.openbotWebhookUrl || !this.config.openbotWebhookSecret) {
      return false;
    }
    return validateOpenBotWebhookUrl(this.config.openbotWebhookUrl).valid;
  }

  getStatus(): {
    mode: "live" | "sandbox";
    configured: boolean;
    hasWebhookUrl: boolean;
    hasWebhookSecret: boolean;
    authMode: OpenBotAuthMode;
    autoForward: boolean;
    eventPrefix: string;
    targetOrigin: string;
    maxAttempts: number;
    timeoutMs: number;
    urlValidationError?: string;
  } {
    const hasUrl = Boolean(this.config.openbotWebhookUrl);
    const hasSecret = Boolean(this.config.openbotWebhookSecret);
    const validation = hasUrl
      ? validateOpenBotWebhookUrl(this.config.openbotWebhookUrl!)
      : null;

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      configured: this.isLiveConfigured,
      hasWebhookUrl: hasUrl,
      hasWebhookSecret: hasSecret,
      authMode: this.config.openbotAuthMode,
      autoForward: this.config.openbotAutoForward,
      eventPrefix: this.config.openbotEventPrefix,
      targetOrigin: validation?.redactedTarget ?? "sandbox://hooks.openbot.local/v1/webhooks/demo",
      maxAttempts: this.config.openbotMaxAttempts,
      timeoutMs: this.config.openbotTimeoutMs,
      ...(validation && !validation.valid ? { urlValidationError: validation.reason } : {}),
    };
  }

  /**
   * Sends a signed event to the configured OpenBot Webhook Routine (or simulates it cleanly
   * with real HMAC signing and duplicate deliveryId detection in sandbox mode).
   */
  async sendEvent(input: OpenBotSendEventInput): Promise<OpenBotSendEventResult> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const eventType = input.type.trim();
    if (!eventType || eventType.length > 256) {
      throw new OpenBotConfigError("Event 'type' must be a non-empty string (1..256 chars).");
    }

    const authMode: OpenBotAuthMode = input.authMode ?? this.config.openbotAuthMode;
    const occurredAt = input.occurredAt?.trim() || new Date().toISOString();
    const deliveryId = input.deliveryId
      ? validateExplicitDeliveryId(input.deliveryId)
      : crypto.randomUUID();

    const envelope = {
      type: eventType,
      occurredAt,
      data: input.data === undefined ? null : input.data,
    };

    const rawBody = JSON.stringify(envelope);
    const payloadBytes = Buffer.byteLength(rawBody, "utf8");
    if (payloadBytes > MAX_OPENBOT_BODY_BYTES) {
      throw new OpenBotConfigError(
        `OpenBot webhook payload exceeds 512 KiB limit (${payloadBytes} bytes). Reduce 'data' size.`
      );
    }

    const dataChars = JSON.stringify(envelope.data).length;
    const dataSpillWarning = dataChars > DATA_SPILL_THRESHOLD_CHARS;

    return this.deliverRawEnvelope({
      tenantId,
      deliveryId,
      eventType,
      occurredAt,
      rawBody,
      payloadBytes,
      dataSpillWarning,
      authMode,
    });
  }

  /**
   * Retries a previously persisted delivery reusing the EXACT stored `deliveryId`
   * and `payloadJson` bytes (per OpenBot deduplication rules) with a fresh timestamp/signature.
   */
  async retryDelivery(
    tenantId: string,
    deliveryId: string
  ): Promise<OpenBotSendEventResult> {
    const existing = await this.store.getOpenBotDelivery(tenantId, deliveryId);
    if (!existing) {
      throw new Error(`OpenBot delivery "${deliveryId}" not found for tenant "${tenantId}".`);
    }

    let occurredAt = new Date(existing.createdAt).toISOString();
    let dataChars = 0;
    try {
      const parsed = JSON.parse(existing.payloadJson) as {
        occurredAt?: unknown;
        data?: unknown;
      };
      if (typeof parsed.occurredAt === "string" && parsed.occurredAt.trim()) {
        occurredAt = parsed.occurredAt;
      }
      dataChars = JSON.stringify(parsed.data ?? null).length;
    } catch {
      // Keep raw stored payload bytes untouched
    }

    return this.deliverRawEnvelope({
      tenantId,
      deliveryId: existing.deliveryId,
      eventType: existing.eventType,
      occurredAt,
      rawBody: existing.payloadJson,
      payloadBytes: Buffer.byteLength(existing.payloadJson, "utf8"),
      dataSpillWarning: dataChars > DATA_SPILL_THRESHOLD_CHARS,
      authMode: existing.authMode,
      priorCreatedAt: existing.createdAt,
    });
  }

  /**
   * Maps a verified ERP webhook (Bling / Olist / Conta Azul) into an OpenBot event
   * with a deterministic `deliveryId` so ERP webhook retries never trigger duplicate OpenBot runs.
   */
  async forwardErpWebhook(
    tenantId: string,
    payload: BlingWebhookPayload
  ): Promise<OpenBotSendEventResult | null> {
    if (!this.config.openbotAutoForward || !this.isLiveConfigured) {
      return null;
    }

    const rawEvent = (payload.event || "webhook.event").trim();
    const prefix = this.config.openbotEventPrefix;
    const normalizedType = rawEvent.startsWith(`${prefix}.`)
      ? rawEvent
      : `${prefix}.${rawEvent}`;
    const deliveryId = sanitizeOpenBotDeliveryId(
      `erp-${this.config.erpProvider}-${payload.eventId}`
    );

    return this.sendEvent({
      tenantId,
      type: normalizedType.slice(0, 256),
      occurredAt: payload.date || new Date().toISOString(),
      deliveryId,
      data: {
        source: "erp-sidecar",
        provider: this.config.erpProvider,
        tenantId,
        erpEvent: rawEvent,
        erpEventId: payload.eventId,
        companyId: payload.companyId ?? "",
        version: payload.version ?? "v1",
        payload: payload.data ?? {},
      },
    });
  }

  /**
   * Queues an ERP webhook forward asynchronously so the ERP webhook ACK stays fast (<20ms).
   */
  scheduleErpWebhookForward(tenantId: string, payload: BlingWebhookPayload): void {
    if (!this.config.openbotAutoForward || !this.isLiveConfigured) {
      return;
    }
    const task = this.forwardErpWebhook(tenantId, payload)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.pendingForwards.delete(task);
      });
    this.pendingForwards.add(task);
  }

  async flushPendingForwards(): Promise<void> {
    if (this.pendingForwards.size === 0) return;
    await Promise.allSettled(Array.from(this.pendingForwards));
  }

  /**
   * Builds a zero-quota operational snapshot from the local SQL mirror (low stock,
   * Mercado Livre oversell drift, Mercado Pago reconciliation discrepancies, unanswered
   * ML questions, and cashflow summary) and dispatches it as a JSON Pointer-filterable
   * event to OpenBot.
   */
  async dispatchOperationalDigest(
    options: OpenBotDigestOptions = {}
  ): Promise<{
    delivery: OpenBotSendEventResult;
    digest: Record<string, unknown>;
  }> {
    const tenantId = (options.tenantId ?? "default").trim() || "default";
    const lowStockThreshold = options.lowStockThreshold ?? 10;

    const [biSummary, lowStock, oversellRows, unansweredQuestions, mpRows, cashflowRows] =
      await Promise.all([
        this.store.getBiSummary(tenantId),
        this.store.getLowStockProducts(tenantId, lowStockThreshold, 10),
        this.store.getMlStockDrift(tenantId, { status: "OVERSELL_RISK", limit: 10 }),
        this.store.listMlQuestions(tenantId, { status: "UNANSWERED", limit: 10 }),
        this.store.getPaymentReconciliation(tenantId, { limit: 100 }),
        this.store.getCashflowDaily(tenantId, { limit: 7 }),
      ]);

    let unpaidCount = 0;
    let amountMismatchCount = 0;
    let matchedPaidCount = 0;
    for (const row of mpRows) {
      const st = String(row.reconciliation_status ?? "");
      if (st === "MATCHED_PAID") matchedPaidCount++;
      else if (st === "AMOUNT_MISMATCH") amountMismatchCount++;
      else if (st === "UNPAID_IN_GATEWAY" || st === "PAYMENT_PENDING") unpaidCount++;
    }

    const oversellCount = oversellRows.length;
    const lowStockCount = lowStock.length;
    const unansweredCount = unansweredQuestions.length;

    const severity: "critical" | "warning" | "info" =
      oversellCount > 0 || amountMismatchCount > 0
        ? "critical"
        : lowStockCount > 0 || unansweredCount > 0 || unpaidCount > 0
          ? "warning"
          : "info";

    const alertKind: "oversell_risk" | "payment_mismatch" | "low_stock" | "daily_digest" =
      oversellCount > 0
        ? "oversell_risk"
        : amountMismatchCount > 0
          ? "payment_mismatch"
          : lowStockCount > 0
            ? "low_stock"
            : "daily_digest";

    const prefix = this.config.openbotEventPrefix;
    const eventType =
      options.eventType?.trim() ||
      (severity === "info" ? `${prefix}.ops.digest` : `${prefix}.ops.alert`);

    const cashflowNet7d = Number(
      cashflowRows
        .reduce((acc, row) => acc + Number(row.net_balance || 0), 0)
        .toFixed(2)
    );

    const digest: Record<string, unknown> = {
      source: "erp-sidecar",
      provider: this.config.erpProvider,
      tenantId,
      severity,
      alertKind,
      kpis: {
        revenueTotal: biSummary.revenueTotal,
        averageTicket: biSummary.averageTicket,
        ordersCount: biSummary.counts.orders,
        productsCount: biSummary.counts.products,
        lowStockCount,
        mlOversellRiskCount: oversellCount,
        mlUnansweredQuestionsCount: unansweredCount,
        mpMatchedPaidCount: matchedPaidCount,
        mpUnpaidOrPendingCount: unpaidCount,
        mpAmountMismatchCount: amountMismatchCount,
        cashflowNet7d,
      },
      lowStockItems: lowStock.slice(0, 5),
      mlOversellItems: oversellRows.slice(0, 5),
      mlUnansweredQuestions: unansweredQuestions.slice(0, 5).map((q) => ({
        id: q.id,
        itemId: q.itemId,
        text: q.text,
        dateCreated: q.dateCreated,
      })),
    };

    const delivery = await this.sendEvent({
      tenantId,
      type: eventType,
      deliveryId: options.deliveryId,
      data: digest,
    });

    return { delivery, digest };
  }

  /**
   * Builds copy-paste ready OpenBot configuration snippets (MCP stdio, MCP Streamable HTTP,
   * Agent Skill path, Webhook Routine JSON Pointer filter recipes, and Marketplace plugin template).
   * Never includes secret values.
   */
  buildIntegrationBundle(options: {
    baseUrl?: string;
    tenantId?: string;
  } = {}): Record<string, unknown> {
    const hostDisplay = this.config.host === "0.0.0.0" ? "127.0.0.1" : this.config.host;
    const baseUrl = (options.baseUrl ?? `http://${hostDisplay}:${this.config.port}`).replace(
      /\/+$/,
      ""
    );
    const tenantId = (options.tenantId ?? "default").trim() || "default";
    const prefix = this.config.openbotEventPrefix;
    const provider = this.config.erpProvider;
    const mode = this.config.gatewayMode;

    return {
      compatibility: {
        openbotProject: "https://github.com/openbot-hub/openbot",
        integrationMode: "open-protocols-only (MCP stdio/HTTP, Agent Skills spec, Signed Webhooks)",
        licenseBoundary: "ERP Sidecar is MIT; zero OpenBot code is bundled.",
      },
      mcpStdio: {
        name: "erp-sidecar",
        transport: "stdio",
        command: "npx",
        args: ["-y", "erp-sidecar", "mcp", "--provider", provider, "--mode", mode, "--tenant", tenantId],
        env: {
          ERP_PROVIDER: provider,
          GATEWAY_MODE: mode,
        },
        secretEnvHint:
          mode === "live"
            ? "Store ERP OAuth client credentials or DATABASE_URL in OpenBot's encrypted MCP env/Vault; never commit secrets."
            : "Sandbox mode works immediately with zero credentials.",
      },
      mcpStreamableHttp: {
        name: "erp-sidecar",
        transport: "http",
        url: `${baseUrl}/_sidecar/mcp`,
        headers: {
          "X-Tenant-Id": tenantId,
          ...(this.config.adminKey || mode === "live"
            ? { "X-Sidecar-Key": "<YOUR_SIDECAR_ADMIN_KEY>" }
            : {}),
        },
      },
      agentSkill: {
        spec: "https://agentskills.io/specification",
        recommendedSharedPath: "~/.agents/skills/erp-sidecar/SKILL.md",
        workspacePaths: [
          ".agents/skills/erp-sidecar/SKILL.md",
          ".claude/skills/erp-sidecar/SKILL.md",
        ],
        bundledSourceFile: "integrations/openbot/skills/erp-sidecar/SKILL.md",
      },
      webhookRoutines: {
        signingFormat: this.config.openbotAuthMode,
        headers:
          this.config.openbotAuthMode === "standard-webhooks"
            ? ["webhook-id", "webhook-timestamp", "webhook-signature"]
            : this.config.openbotAuthMode === "bearer"
              ? ["Authorization: Bearer <token>"]
              : ["X-OpenBot-Timestamp", "X-OpenBot-Delivery-Id", "X-OpenBot-Signature"],
        envVars: [
          "OPENBOT_WEBHOOK_URL=https://hooks.openbot.run/v1/webhooks/<routine-id>",
          "OPENBOT_WEBHOOK_SECRET=whsec_<copied-from-openbot-routine-editor>",
          `OPENBOT_AUTH_MODE=${this.config.openbotAuthMode}`,
          "OPENBOT_AUTO_FORWARD=true",
        ],
        recipes: [
          {
            id: "ml-oversell-guard",
            title: "Mercado Livre Oversell Guard",
            eventType: `${prefix}.ops.alert`,
            filters: [
              { pointer: "/alertKind", value: "oversell_risk" },
              { pointer: "/severity", value: "critical" },
            ],
            suggestedInstruction:
              "Inspect the oversell items in the webhook event, cross-check real ERP stock with erp_ml_stock_drift and erp_lookup_product_stock, and report an action plan before changing listings.",
          },
          {
            id: "erp-stock-realtime",
            title: "ERP Real-Time Stock Update Triage",
            eventType: `${prefix}.stock.updated`,
            filters: [{ pointer: "/provider", value: provider }],
            suggestedInstruction:
              "When an ERP stock.updated webhook arrives, check erp_low_stock_products and erp_ml_stock_drift to identify SKUs at risk of stockout or oversell.",
          },
          {
            id: "daily-ops-digest",
            title: "Daily BI, Cashflow & Reconciliation Digest",
            eventType: `${prefix}.ops.digest`,
            filters: [{ pointer: "/tenantId", value: tenantId }],
            suggestedInstruction:
              "Summarize revenue, 7-day cashflow, unpaid Mercado Pago orders (erp_mp_reconciliation), and unanswered Mercado Livre questions (erp_ml_unanswered_questions) in concise Portuguese.",
          },
          {
            id: "pix-med-alert",
            title: "Bacen Pix MED Dispute / Fraud Alert",
            eventType: `${prefix}.pix.med_alert`,
            filters: [{ pointer: "/erpEvent", value: "pix.med_alert" }],
            suggestedInstruction:
              "Inspect the MED dispute (endToEndId, rtrId, natureza, valor, motivo), cross-check the related ERP order with erp_lookup_order_status and erp_pix_status, and escalate immediately to Finance/Fraud operations.",
          },
        ],
      },
      marketplacePluginTemplate: "integrations/openbot/plugin.template.json",
    };
  }

  private async deliverRawEnvelope(params: {
    tenantId: string;
    deliveryId: string;
    eventType: string;
    occurredAt: string;
    rawBody: string;
    payloadBytes: number;
    dataSpillWarning: boolean;
    authMode: OpenBotAuthMode;
    priorCreatedAt?: number;
  }): Promise<OpenBotSendEventResult> {
    const now = Date.now();
    const createdAt = params.priorCreatedAt ?? now;

    // Sandbox simulation mode when OPENBOT_WEBHOOK_URL / OPENBOT_WEBHOOK_SECRET are not configured
    if (!this.isLiveConfigured) {
      if (this.config.openbotWebhookUrl) {
        const validation = validateOpenBotWebhookUrl(this.config.openbotWebhookUrl);
        if (!validation.valid) {
          throw new OpenBotConfigError(validation.reason ?? "Invalid OPENBOT_WEBHOOK_URL.");
        }
      }

      const existing = await this.store.getOpenBotDelivery(params.tenantId, params.deliveryId);
      const isDuplicate = Boolean(existing && params.priorCreatedAt === undefined);
      const signedPreview = this.buildSignedHeaders(
        params.rawBody,
        params.deliveryId,
        this.config.openbotWebhookSecret || SANDBOX_OPENBOT_SECRET,
        params.authMode
      );

      const httpStatus = isDuplicate ? 200 : 202;
      const status: OpenBotDeliveryRecord["status"] = isDuplicate ? "duplicate" : "simulated";
      const targetOrigin = this.config.openbotWebhookUrl
        ? redactOpenBotWebhookTarget(this.config.openbotWebhookUrl)
        : "sandbox://hooks.openbot.local/v1/webhooks/demo";

      const responseSnippet = isDuplicate
        ? '{"status":"duplicate","simulated":true}'
        : '{"status":"accepted","simulated":true}';

      const record: OpenBotDeliveryRecord = {
        tenantId: params.tenantId,
        deliveryId: params.deliveryId,
        eventType: params.eventType,
        mode: "sandbox",
        authMode: params.authMode,
        targetOrigin,
        httpStatus,
        status,
        attempts: (existing?.attempts ?? 0) + 1,
        payloadJson: params.rawBody,
        responseSnippet,
        lastError: "",
        createdAt: existing?.createdAt ?? createdAt,
        updatedAt: now,
      };
      await this.store.upsertOpenBotDelivery(record);

      return {
        ok: true,
        mode: "sandbox",
        authMode: params.authMode,
        status,
        httpStatus,
        deliveryId: params.deliveryId,
        eventType: params.eventType,
        occurredAt: params.occurredAt,
        attempts: record.attempts,
        targetOrigin,
        payloadBytes: params.payloadBytes,
        dataSpillWarning: params.dataSpillWarning,
        signaturePreview: signedPreview.preview,
        responseSnippet,
      };
    }

    // Live delivery mode
    const url = this.config.openbotWebhookUrl!;
    const secret = this.config.openbotWebhookSecret!;
    const validation = validateOpenBotWebhookUrl(url);
    if (!validation.valid) {
      throw new OpenBotConfigError(validation.reason ?? "Invalid OPENBOT_WEBHOOK_URL.");
    }

    const targetOrigin = validation.redactedTarget!;
    const maxAttempts = this.config.openbotMaxAttempts;
    let attempts = 0;
    let lastHttpStatus = 0;
    let lastError = "";
    let lastResponseSnippet = "";
    let lastSignaturePreview = "";
    let finalStatus: OpenBotDeliveryRecord["status"] = "failed";

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attempts = attempt;
      // Per OpenBot docs: on every retry, reuse exact deliveryId & rawBody bytes with a FRESH timestamp & signature!
      const signed = this.buildSignedHeaders(
        params.rawBody,
        params.deliveryId,
        secret,
        params.authMode
      );
      lastSignaturePreview = signed.preview;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.config.openbotTimeoutMs);
      try {
        const res = await this.fetcher(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": APP_USER_AGENT,
            ...signed.headers,
          },
          body: params.rawBody,
          signal: controller.signal,
        });
        lastHttpStatus = res.status;
        const bodyText = await res.text().catch(() => "");
        lastResponseSnippet = bodyText.slice(0, 300);

        if (res.status === 202) {
          finalStatus = "accepted";
          lastError = "";
          break;
        }
        if (res.status === 200) {
          // OpenBot HMAC format answers 202 for new events and 200 for duplicate delivery IDs;
          // Standard Webhooks and Bearer formats answer 200 for both new and duplicate events.
          finalStatus = params.authMode === "hmac" ? "duplicate" : "accepted";
          lastError = "";
          break;
        }
        if (res.status >= 200 && res.status < 300) {
          finalStatus = "accepted";
          lastError = "";
          break;
        }

        lastError = `OpenBot webhook returned HTTP ${res.status}${lastResponseSnippet ? `: ${lastResponseSnippet}` : ""}`;
        const retryable = RETRYABLE_HTTP_STATUSES.has(res.status);
        if (!retryable || attempt >= maxAttempts) {
          finalStatus = "failed";
          break;
        }

        const retryAfterMs = parseRetryAfterMs(res.headers?.get("retry-after"));
        const delayMs =
          retryAfterMs !== null
            ? Math.min(retryAfterMs, 10_000)
            : Math.min(this.config.openbotRetryBaseDelayMs * Math.pow(2, attempt - 1), 10_000);
        if (delayMs > 0) {
          await sleep(delayMs);
        }
      } catch (err) {
        lastHttpStatus = 0;
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt >= maxAttempts) {
          finalStatus = "failed";
          break;
        }
        const delayMs = Math.min(
          this.config.openbotRetryBaseDelayMs * Math.pow(2, attempt - 1),
          10_000
        );
        if (delayMs > 0) {
          await sleep(delayMs);
        }
      } finally {
        clearTimeout(timer);
      }
    }

    const updatedAt = Date.now();
    await this.store.upsertOpenBotDelivery({
      tenantId: params.tenantId,
      deliveryId: params.deliveryId,
      eventType: params.eventType,
      mode: "live",
      authMode: params.authMode,
      targetOrigin,
      httpStatus: lastHttpStatus,
      status: finalStatus,
      attempts,
      payloadJson: params.rawBody,
      responseSnippet: lastResponseSnippet,
      lastError,
      createdAt,
      updatedAt,
    });

    return {
      ok: finalStatus === "accepted" || finalStatus === "duplicate",
      mode: "live",
      authMode: params.authMode,
      status: finalStatus,
      httpStatus: lastHttpStatus,
      deliveryId: params.deliveryId,
      eventType: params.eventType,
      occurredAt: params.occurredAt,
      attempts,
      targetOrigin,
      payloadBytes: params.payloadBytes,
      dataSpillWarning: params.dataSpillWarning,
      signaturePreview: lastSignaturePreview,
      responseSnippet: lastResponseSnippet || undefined,
      ...(lastError ? { lastError } : {}),
    };
  }

  private buildSignedHeaders(
    rawBody: string,
    deliveryId: string,
    secret: string,
    authMode: OpenBotAuthMode
  ): { headers: Record<string, string>; preview: string } {
    if (authMode === "bearer") {
      return {
        headers: {
          Authorization: `Bearer ${secret}`,
          "X-OpenBot-Delivery-Id": deliveryId,
        },
        preview: "Bearer [REDACTED]",
      };
    }

    if (authMode === "standard-webhooks") {
      const signed = signStandardWebhook({
        rawBody,
        webhookId: deliveryId,
        secret,
      });
      return {
        headers: {
          "webhook-id": signed.webhookId,
          "webhook-timestamp": signed.webhookTimestamp,
          "webhook-signature": signed.webhookSignature,
        },
        preview: `${signed.webhookSignature.slice(0, 14)}...`,
      };
    }

    const signed = signOpenBotWebhook({
      rawBody,
      deliveryId,
      secret,
    });
    return {
      headers: {
        "X-OpenBot-Timestamp": signed.timestamp,
        "X-OpenBot-Delivery-Id": signed.deliveryId,
        "X-OpenBot-Signature": signed.signatureHeader,
      },
      preview: `${signed.signatureHeader.slice(0, 19)}...`,
    };
  }
}

function validateExplicitDeliveryId(raw: string): string {
  const trimmed = raw.trim();
  if (!isValidOpenBotDeliveryId(trimmed)) {
    throw new OpenBotConfigError(
      "Invalid deliveryId: must be 1..256 ASCII chars [A-Za-z0-9._:-] starting with a letter or digit."
    );
  }
  return trimmed;
}

function parseRetryAfterMs(headerVal: string | null | undefined): number | null {
  if (!headerVal) return null;
  const seconds = Number(headerVal.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
