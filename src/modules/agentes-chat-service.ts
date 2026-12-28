import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import type { BlingWebhookPayload } from "../core/webhook-hub.js";
import {
  isValidAgentesChatWebhookSecret,
  signAgentesChatWebhook,
} from "../storage/crypto.js";
import type { AgentesChatDeliveryRecord, StorageAdapter } from "../storage/types.js";
import { APP_USER_AGENT } from "../version.js";

export interface AgentesChatFetchResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}

export type AgentesChatFetcher = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<AgentesChatFetchResponse>;

export interface AgentesChatSendEventInput {
  tenantId?: string;
  event?: string;
  /** Alias for `event` for ergonomic parity with OpenBot payloads. */
  type?: string;
  groupKey?: string;
  data?: unknown;
  occurredAt?: string;
  idempotencyKey?: string;
}

export interface AgentesChatSendEventResult {
  ok: boolean;
  mode: "sandbox" | "live";
  signed: boolean;
  status: AgentesChatDeliveryRecord["status"];
  httpStatus: number;
  idempotencyKey: string;
  eventType: string;
  groupKey: string;
  runId: string | null;
  duplicate: boolean;
  occurredAt: string;
  attempts: number;
  targetOrigin: string;
  payloadBytes: number;
  bodyTruncationWarning: boolean;
  signaturePreview: string;
  responseSnippet?: string;
  lastError?: string;
}

export interface AgentesChatDigestOptions {
  tenantId?: string;
  lowStockThreshold?: number;
  eventType?: string;
  groupKey?: string;
  idempotencyKey?: string;
}

export interface AgentesChatUrlValidationResult {
  valid: boolean;
  reason?: string;
  origin?: string;
  redactedTarget?: string;
  isLoopback?: boolean;
  matchesCanonicalHookPath?: boolean;
}

/** agentes.chat ADR 0106 Routine Hook limits (packages/engine/src/routine-hooks.ts). */
export const AGENTES_CHAT_MAX_BODY_BYTES = 256 * 1024; // 256 KiB hard limit (HTTP 413 above)
export const AGENTES_CHAT_BODY_RETENTION_CHARS = 16_000; // Per-call body truncation threshold
export const AGENTES_CHAT_RATE_LIMIT_PER_MIN = 60; // 60 calls/min per routine (HTTP 429)

/** agentes.chat ADR 0186 reserved custom MCP connector headers. */
export const AGENTES_CHAT_RESERVED_MCP_HEADERS = [
  "host",
  "content-length",
  "content-type",
  "accept",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
] as const;

const CANONICAL_HOOK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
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

export class AgentesChatConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentesChatConfigError";
  }
}

/**
 * Validates an agentes.chat Routine Hook URL with fail-closed security rules:
 * - Only `https:` is allowed for remote hosts (`http:` allowed strictly on loopback).
 * - Rejects embedded URL credentials (`user:pass@`) and secret-like query parameters.
 * - Detects canonical `/api/hooks/<43-char-base64url>` path shape without blocking reverse proxies.
 */
export function validateAgentesChatWebhookUrl(
  rawUrl: string
): AgentesChatUrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, reason: "AGENTES_CHAT_WEBHOOK_URL is not a valid URL." };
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
      reason: `Refusing plain http:// agentes.chat webhook URL on non-loopback host "${parsed.hostname}". Use https://.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      reason:
        "AGENTES_CHAT_WEBHOOK_URL must not contain embedded username/password credentials.",
    };
  }

  for (const key of parsed.searchParams.keys()) {
    if (DISALLOWED_SECRET_QUERY_PARAMS.has(key.toLowerCase())) {
      return {
        valid: false,
        reason: `AGENTES_CHAT_WEBHOOK_URL must not carry secrets in query parameter "?${key}=". Use the routine hook URL token path and optional AGENTES_CHAT_WEBHOOK_SECRET.`,
      };
    }
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  const matchesCanonicalHookPath =
    segments.length >= 3 &&
    segments[segments.length - 3] === "api" &&
    segments[segments.length - 2] === "hooks" &&
    CANONICAL_HOOK_TOKEN_RE.test(segments[segments.length - 1] ?? "");

  return {
    valid: true,
    origin: parsed.origin,
    redactedTarget: redactAgentesChatWebhookTarget(parsed),
    isLoopback,
    matchesCanonicalHookPath,
  };
}

/**
 * Redacts the 43-character bearer hook credential in `/api/hooks/<token>`
 * so secrets never leak into logs, status endpoints, or `doctor` diagnostics.
 */
export function redactAgentesChatWebhookTarget(parsedOrRaw: URL | string): string {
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

  const hooksIdx = segments.findIndex(
    (seg, idx) => seg === "hooks" && idx > 0 && segments[idx - 1] === "api"
  );
  if (hooksIdx !== -1 && hooksIdx + 1 < segments.length) {
    const prefix = segments.slice(0, hooksIdx + 1).join("/");
    const hasTrailing = hooksIdx + 2 < segments.length;
    return `${parsed.origin}/${prefix}/[REDACTED]${hasTrailing ? "/..." : ""}`;
  }

  if (segments.length === 1) {
    return `${parsed.origin}/${segments[0]}`;
  }
  return `${parsed.origin}/${segments[0]}/[REDACTED]`;
}

export function sanitizeAgentesChatIdempotencyKey(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._:-]/g, "-");
  const prefixed = /^[A-Za-z0-9]/.test(cleaned) ? cleaned : `ev-${cleaned}`;
  const trimmed = prefixed.slice(0, 128);
  return IDEMPOTENCY_KEY_RE.test(trimmed) ? trimmed : crypto.randomUUID();
}

/**
 * Independent, MIT-licensed agentes.chat interoperability bridge:
 * - Dispatches ERP/Pix events and operational digests to agentes.chat Routine Hooks
 *   (ADR 0106: `POST /api/hooks/<token>`, `Idempotency-Key` 24h dedup, `X-Event-Type` /
 *   `X-Event-Key`, optional `X-Agentes-Signature: sha256=<hex>` over raw body bytes,
 *   256 KiB payload limit, 16k-char retention warning, and dot-path `groupBy`).
 * - Preserves identical `Idempotency-Key` and exact wire body bytes across retries (429/503/504).
 * - Generates ready-to-paste agentes.chat Custom MCP Connector (ADR 0186), per-tool
 *   Approval recommendations, Skill URL import (`SKILL.md`), and Routine Hook recipes.
 */
export class AgentesChatService {
  private readonly fetcher: AgentesChatFetcher;
  private readonly pendingForwards = new Set<Promise<void>>();

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    fetcher?: AgentesChatFetcher
  ) {
    this.fetcher = fetcher ?? ((url, init) => fetch(url, init));
  }

  get hasSigningSecret(): boolean {
    const secret = this.config.agentesChatWebhookSecret;
    return Boolean(secret && isValidAgentesChatWebhookSecret(secret));
  }

  get isLiveConfigured(): boolean {
    if (!this.config.agentesChatWebhookUrl) {
      return false;
    }
    if (!validateAgentesChatWebhookUrl(this.config.agentesChatWebhookUrl).valid) {
      return false;
    }
    if (
      this.config.agentesChatWebhookSecret &&
      !isValidAgentesChatWebhookSecret(this.config.agentesChatWebhookSecret)
    ) {
      return false;
    }
    return true;
  }

  getStatus(): {
    mode: "live" | "sandbox";
    configured: boolean;
    hasWebhookUrl: boolean;
    hasSigningSecret: boolean;
    signed: boolean;
    autoForward: boolean;
    eventPrefix: string;
    groupBy: string;
    targetOrigin: string;
    matchesCanonicalHookPath: boolean;
    maxAttempts: number;
    timeoutMs: number;
    limits: {
      maxBodyBytes: number;
      bodyRetentionChars: number;
      rateLimitPerMin: number;
    };
    urlValidationError?: string;
    secretValidationError?: string;
  } {
    const hasUrl = Boolean(this.config.agentesChatWebhookUrl);
    const hasRawSecret = Boolean(this.config.agentesChatWebhookSecret);
    const urlCheck = hasUrl
      ? validateAgentesChatWebhookUrl(this.config.agentesChatWebhookUrl!)
      : null;
    const secretValid = hasRawSecret
      ? isValidAgentesChatWebhookSecret(this.config.agentesChatWebhookSecret!)
      : true;

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      configured: this.isLiveConfigured,
      hasWebhookUrl: hasUrl,
      hasSigningSecret: this.hasSigningSecret,
      signed: this.hasSigningSecret,
      autoForward: this.config.agentesChatAutoForward,
      eventPrefix: this.config.agentesChatEventPrefix,
      groupBy: this.config.agentesChatGroupBy,
      targetOrigin:
        urlCheck?.redactedTarget ?? "sandbox://agentes.chat.local/api/hooks/[REDACTED]",
      matchesCanonicalHookPath: urlCheck?.matchesCanonicalHookPath ?? true,
      maxAttempts: this.config.agentesChatMaxAttempts,
      timeoutMs: this.config.agentesChatTimeoutMs,
      limits: {
        maxBodyBytes: AGENTES_CHAT_MAX_BODY_BYTES,
        bodyRetentionChars: AGENTES_CHAT_BODY_RETENTION_CHARS,
        rateLimitPerMin: AGENTES_CHAT_RATE_LIMIT_PER_MIN,
      },
      ...(urlCheck && !urlCheck.valid ? { urlValidationError: urlCheck.reason } : {}),
      ...(!secretValid
        ? {
            secretValidationError:
              "AGENTES_CHAT_WEBHOOK_SECRET must be 8..512 non-whitespace characters.",
          }
        : {}),
    };
  }

  /**
   * Sends a structured ERP event to the configured agentes.chat Routine Hook
   * (or simulates it cleanly with Idempotency-Key dedup and optional HMAC signing in sandbox mode).
   */
  async sendEvent(input: AgentesChatSendEventInput): Promise<AgentesChatSendEventResult> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const eventType = (input.event ?? input.type ?? "").trim();
    if (!eventType || eventType.length > 256) {
      throw new AgentesChatConfigError(
        "Event 'event' (or 'type') must be a non-empty string (1..256 chars)."
      );
    }

    const groupKey = (input.groupKey ?? tenantId).trim() || tenantId;
    if (groupKey.length > 200) {
      throw new AgentesChatConfigError("Field 'groupKey' must be at most 200 characters.");
    }

    const occurredAt = input.occurredAt?.trim() || new Date().toISOString();
    const idempotencyKey = input.idempotencyKey
      ? validateExplicitIdempotencyKey(input.idempotencyKey)
      : crypto.randomUUID();

    // Top-level fields (`event`, `tenantId`, `provider`, `groupKey`, `occurredAt`, `data`)
    // align directly with agentes.chat Routine Hook `groupBy` dot-paths (e.g. `tenantId` or `groupKey`).
    const envelope = {
      event: eventType,
      tenantId,
      provider: this.config.erpProvider,
      groupKey,
      occurredAt,
      data: input.data === undefined ? null : input.data,
    };

    const rawBody = JSON.stringify(envelope);
    const payloadBytes = Buffer.byteLength(rawBody, "utf8");
    if (payloadBytes > AGENTES_CHAT_MAX_BODY_BYTES) {
      throw new AgentesChatConfigError(
        `agentes.chat Routine Hook payload exceeds 256 KiB hard limit (${payloadBytes} bytes). Reduce 'data' size.`
      );
    }

    const bodyTruncationWarning = rawBody.length > AGENTES_CHAT_BODY_RETENTION_CHARS;

    return this.deliverRawEnvelope({
      tenantId,
      idempotencyKey,
      eventType,
      groupKey,
      occurredAt,
      rawBody,
      payloadBytes,
      bodyTruncationWarning,
    });
  }

  /**
   * Retries a previously persisted delivery reusing the EXACT stored `idempotencyKey`
   * and `payloadJson` bytes (preserving agentes.chat 24h deduplication guarantees).
   */
  async retryDelivery(
    tenantId: string,
    idempotencyKey: string
  ): Promise<AgentesChatSendEventResult> {
    const existing = await this.store.getAgentesChatDelivery(tenantId, idempotencyKey);
    if (!existing) {
      throw new Error(
        `agentes.chat delivery "${idempotencyKey}" not found for tenant "${tenantId}".`
      );
    }

    let occurredAt = new Date(existing.createdAt).toISOString();
    try {
      const parsed = JSON.parse(existing.payloadJson) as { occurredAt?: unknown };
      if (typeof parsed.occurredAt === "string" && parsed.occurredAt.trim()) {
        occurredAt = parsed.occurredAt;
      }
    } catch {
      // Keep raw stored bytes untouched
    }

    return this.deliverRawEnvelope({
      tenantId,
      idempotencyKey: existing.idempotencyKey,
      eventType: existing.eventType,
      groupKey: existing.groupKey || tenantId,
      occurredAt,
      rawBody: existing.payloadJson,
      payloadBytes: Buffer.byteLength(existing.payloadJson, "utf8"),
      bodyTruncationWarning: existing.payloadJson.length > AGENTES_CHAT_BODY_RETENTION_CHARS,
      priorCreatedAt: existing.createdAt,
    });
  }

  /**
   * Maps a verified ERP or Bacen Pix webhook into an agentes.chat Routine Hook call
   * with deterministic `Idempotency-Key` so upstream webhook retries never duplicate runs.
   */
  async forwardErpWebhook(
    tenantId: string,
    payload: BlingWebhookPayload
  ): Promise<AgentesChatSendEventResult | null> {
    if (!this.config.agentesChatAutoForward || !this.isLiveConfigured) {
      return null;
    }

    const rawEvent = (payload.event || "webhook.event").trim();
    const prefix = this.config.agentesChatEventPrefix;
    const normalizedEvent = rawEvent.startsWith(`${prefix}.`)
      ? rawEvent
      : `${prefix}.${rawEvent}`;
    const idempotencyKey = sanitizeAgentesChatIdempotencyKey(
      `erp-${this.config.erpProvider}-${payload.eventId}`
    );

    return this.sendEvent({
      tenantId,
      event: normalizedEvent.slice(0, 256),
      groupKey: tenantId,
      occurredAt: payload.date || new Date().toISOString(),
      idempotencyKey,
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
   * Queues an ERP webhook forward asynchronously so ERP webhook ACKs stay fast (<20ms).
   */
  scheduleErpWebhookForward(tenantId: string, payload: BlingWebhookPayload): void {
    if (!this.config.agentesChatAutoForward || !this.isLiveConfigured) {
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
   * Builds a compact, zero-quota operational snapshot from the local SQL mirror
   * (BI KPIs, low stock, ML oversell drift, unanswered ML questions, MP reconciliation,
   * 7-day cashflow, and active Bacen Pix charges) tailored for agentes.chat's 16,000-char
   * body retention window and dispatches it to the configured Routine Hook.
   */
  async dispatchOperationalDigest(
    options: AgentesChatDigestOptions = {}
  ): Promise<{
    delivery: AgentesChatSendEventResult;
    digest: Record<string, unknown>;
  }> {
    const tenantId = (options.tenantId ?? "default").trim() || "default";
    const lowStockThreshold = options.lowStockThreshold ?? 10;

    const [
      biSummary,
      lowStock,
      oversellRows,
      unansweredQuestions,
      mpRows,
      cashflowRows,
      pixCharges,
    ] = await Promise.all([
      this.store.getBiSummary(tenantId),
      this.store.getLowStockProducts(tenantId, lowStockThreshold, 10),
      this.store.getMlStockDrift(tenantId, { status: "OVERSELL_RISK", limit: 10 }),
      this.store.listMlQuestions(tenantId, { status: "UNANSWERED", limit: 10 }),
      this.store.getPaymentReconciliation(tenantId, { limit: 100 }),
      this.store.getCashflowDaily(tenantId, { limit: 7 }),
      this.store.listPixCharges(tenantId, { limit: 50 }),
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

    let pixActiveCount = 0;
    let pixSettledCount = 0;
    for (const ch of pixCharges) {
      if (ch.status === "CONCLUIDA") pixSettledCount++;
      else if (ch.status === "ATIVA") pixActiveCount++;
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

    const prefix = this.config.agentesChatEventPrefix;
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
        pixActiveCount,
        pixSettledCount,
        cashflowNet7d,
      },
      lowStockItems: lowStock.slice(0, 5),
      mlOversellItems: oversellRows.slice(0, 5),
      mlUnansweredQuestions: unansweredQuestions.slice(0, 5).map((q) => ({
        id: q.id,
        itemId: q.itemId,
        text: q.text.slice(0, 240),
        dateCreated: q.dateCreated,
      })),
    };

    const delivery = await this.sendEvent({
      tenantId,
      event: eventType,
      groupKey: options.groupKey ?? tenantId,
      idempotencyKey: options.idempotencyKey,
      data: digest,
    });

    return { delivery, digest };
  }

  /**
   * Generates copy-paste ready agentes.chat configuration snippets:
   * - Custom MCP Connector (ADR 0186 Streamable HTTP + non-reserved headers + API Key option)
   * - Human-in-the-loop Approval policy split (read-only auto-run vs sensitive tools requiring approval)
   * - Skills Library URL import (`SKILL.md` with strict agentes.chat frontmatter)
   * - Routine Hook (ADR 0106) setup + `groupBy` + 4 channel recipes
   * Never includes real secrets.
   */
  buildIntegrationBundle(
    options: {
      baseUrl?: string;
      tenantId?: string;
    } = {}
  ): Record<string, unknown> {
    const hostDisplay = this.config.host === "0.0.0.0" ? "127.0.0.1" : this.config.host;
    const baseUrl = (options.baseUrl ?? `http://${hostDisplay}:${this.config.port}`).replace(
      /\/+$/,
      ""
    );
    const tenantId = (options.tenantId ?? "default").trim() || "default";
    const prefix = this.config.agentesChatEventPrefix;
    const provider = this.config.erpProvider;
    const mode = this.config.gatewayMode;
    const needsAuth = Boolean(this.config.adminKey || mode === "live");

    return {
      compatibility: {
        agentesChatProject: "https://github.com/agentes-chat/agentes-chat",
        agentesChatHomepage: "https://agentes.chat",
        integrationMode:
          "open-protocols-only (Custom MCP Streamable HTTP ADR 0186, Routine Hooks ADR 0106, Skills Library URL)",
        licenseBoundary:
          "ERP Sidecar is pure MIT; zero agentes.chat (AGPL-3.0) source code is bundled.",
      },
      customMcpConnector: {
        name: "ERP Sidecar",
        transport: "streamable-http",
        url: `${baseUrl}/_sidecar/mcp`,
        authOptions: {
          recommendedApiKey: {
            description:
              "Use agentes.chat API Key field (sent as Authorization: Bearer <key>) plus X-Tenant-Id in Custom Headers. Do NOT also add Authorization in Custom Headers.",
            apiKey: needsAuth ? "<YOUR_SIDECAR_ADMIN_KEY>" : "(optional in sandbox mode)",
            customHeaders: {
              "X-Tenant-Id": tenantId,
            },
          },
          alternativeCustomHeadersOnly: {
            description:
              "Leave API Key empty and pass X-Sidecar-Key + X-Tenant-Id as Custom Headers (max 10 headers per ADR 0186).",
            customHeaders: {
              "X-Tenant-Id": tenantId,
              ...(needsAuth ? { "X-Sidecar-Key": "<YOUR_SIDECAR_ADMIN_KEY>" } : {}),
            },
          },
        },
        reservedHeadersAvoided: [...AGENTES_CHAT_RESERVED_MCP_HEADERS],
        approvalPolicy: {
          description:
            "Recommended agentes.chat tool approval split: allow read-only mirror queries automatically and require human approval in chat for payments, WhatsApp sends, marketplace replies, and routine dispatches.",
          autoApproveReadOnly: [
            "erp_bi_summary",
            "erp_sales_daily",
            "erp_bi_cashflow",
            "erp_low_stock_products",
            "erp_lookup_order_status",
            "erp_lookup_product_stock",
            "erp_gateway_metrics",
            "erp_list_webhook_dlq",
            "erp_api_get",
            "erp_rtc_status",
            "erp_rtc_audit_catalog",
            "erp_rtc_simulate",
            "erp_mp_reconciliation",
            "erp_ml_stock_drift",
            "erp_ml_unanswered_questions",
            "erp_whatsapp_status",
            "erp_ca_financial_summary",
            "erp_ca_nfse_list",
            "erp_openbot_status",
            "erp_pix_status",
            "erp_agentes_chat_status",
            "erp_agentes_chat_deliveries",
            "erp_bling_situacoes",
            "erp_bling_nfe_document",
            "erp_ca_cobranca_get",
            "erp_ca_nfe_document",
            "erp_olist_caixa_saldos",
            "erp_olist_nota_document",
          ],
          optionalApprovalSync: [
            "erp_sync_now",
            "erp_mp_sync_payments",
            "erp_ml_sync",
          ],
          requireHumanApproval: [
            "erp_mp_create_pix",
            "erp_pix_create_cob",
            "erp_pix_create_cobv",
            "erp_pix_create_rec",
            "erp_pix_schedule_cobr",
            "erp_pix_refund",
            "erp_whatsapp_send_text",
            "erp_whatsapp_notify_order",
            "erp_whatsapp_send_pix",
            "erp_ml_answer_question",
            "erp_ca_cobranca_create",
            "erp_ca_revoke_connection",
            "erp_openbot_trigger_routine",
            "erp_agentes_chat_send_event",
            "erp_agentes_chat_send_digest",
          ],
        },
      },
      skillImport: {
        skillName: "erp-sidecar",
        importUrl:
          "https://raw.githubusercontent.com/asleugim/erp-sidecar/main/integrations/agentes-chat/skills/erp-sidecar/SKILL.md",
        bundledSourceFile: "integrations/agentes-chat/skills/erp-sidecar/SKILL.md",
        supportsDailyAutoUpdate: true,
        steps: [
          "Open agentes.chat -> Settings -> Skills -> Import from URL",
          "Paste the raw SKILL.md URL above (optionally enable daily auto-update)",
          "Assign the 'erp-sidecar' skill and 'ERP Sidecar' MCP connector to your operations agent",
        ],
      },
      routineHooks: {
        spec: "ADR 0106 (agentes.chat Routine Hooks)",
        method: "POST",
        urlPattern: "https://<your-agentes-chat-host>/api/hooks/<43-char-base64url-token>",
        signatureHeader: "X-Agentes-Signature",
        signatureFormat: "sha256=<lowercase-hmac-sha256-hex-of-raw-body> (optional)",
        idempotencyHeader: "Idempotency-Key (24h deduplication)",
        eventHeaders: ["X-Event-Type", "X-Event-Key"],
        recommendedGroupBy: this.config.agentesChatGroupBy,
        limits: {
          maxBodyBytes: AGENTES_CHAT_MAX_BODY_BYTES,
          bodyRetentionChars: AGENTES_CHAT_BODY_RETENTION_CHARS,
          rateLimitPerMin: AGENTES_CHAT_RATE_LIMIT_PER_MIN,
        },
        envVars: [
          "AGENTES_CHAT_WEBHOOK_URL=https://<your-agentes-chat-host>/api/hooks/<43-char-token>",
          "AGENTES_CHAT_WEBHOOK_SECRET=<optional-8-to-512-char-signing-secret>",
          "AGENTES_CHAT_AUTO_FORWARD=true",
          `AGENTES_CHAT_EVENT_PREFIX=${prefix}`,
          `AGENTES_CHAT_GROUP_BY=${this.config.agentesChatGroupBy}`,
        ],
        recipes: [
          {
            id: "ml-oversell-guard",
            title: "Mercado Livre Oversell Guard (#ops-alerts)",
            eventType: `${prefix}.ops.alert`,
            groupBy: "tenantId",
            suggestedPrompt:
              "When an erp.ops.alert webhook arrives with alertKind=oversell_risk, inspect erp_ml_stock_drift and erp_lookup_product_stock, post a clear SKU action table in the channel, and request approval before any ERP or marketplace mutation.",
          },
          {
            id: "pix-and-erp-realtime",
            title: "Real-Time ERP Orders & Bacen Pix Settlement (#financeiro)",
            eventType: `${prefix}.pix.received`,
            groupBy: "tenantId",
            suggestedPrompt:
              "When an ERP order or Pix settlement event arrives (X-Event-Type: erp.pix.received or erp.order.created), cross-check erp_mp_reconciliation and erp_lookup_order_status, then post a concise reconciliation note in Portuguese.",
          },
          {
            id: "daily-ops-digest",
            title: "Daily BI, Cashflow & Tax Split Digest (#gestao)",
            eventType: `${prefix}.ops.digest`,
            groupBy: "tenantId",
            suggestedPrompt:
              "Summarize revenue, 7-day cashflow, low-stock SKUs, Mercado Pago reconciliation discrepancies, active Pix charges, and unanswered Mercado Livre questions in concise Portuguese bullets.",
          },
          {
            id: "ml-presale-triage",
            title: "Mercado Livre Pre-Sale Question Triage (#atendimento)",
            eventType: `${prefix}.ops.alert`,
            groupBy: "groupKey",
            suggestedPrompt:
              "List unanswered Mercado Livre buyer questions using erp_ml_unanswered_questions, verify real SKU stock via erp_lookup_product_stock, draft accurate replies, and ask for human approval before calling erp_ml_answer_question.",
          },
          {
            id: "pix-med-alert",
            title: "Bacen Pix MED Dispute Alert (#financeiro)",
            eventType: `${prefix}.pix.med_alert`,
            groupBy: "tenantId",
            suggestedPrompt:
              "When an erp.pix.med_alert event arrives, inspect endToEndId, natureza (MED_FRAUDE/MED_OPERACIONAL), valor, and order reconciliation using erp_pix_status and erp_lookup_order_status, then post an urgent MED triage checklist in Portuguese.",
          },
        ],
      },
      connectorTemplateFile: "integrations/agentes-chat/connector.template.json",
    };
  }

  private async deliverRawEnvelope(params: {
    tenantId: string;
    idempotencyKey: string;
    eventType: string;
    groupKey: string;
    occurredAt: string;
    rawBody: string;
    payloadBytes: number;
    bodyTruncationWarning: boolean;
    priorCreatedAt?: number;
  }): Promise<AgentesChatSendEventResult> {
    const now = Date.now();
    const createdAt = params.priorCreatedAt ?? now;

    // Validate explicit config errors loudly before sandbox fallback
    if (this.config.agentesChatWebhookUrl) {
      const validation = validateAgentesChatWebhookUrl(this.config.agentesChatWebhookUrl);
      if (!validation.valid) {
        throw new AgentesChatConfigError(
          validation.reason ?? "Invalid AGENTES_CHAT_WEBHOOK_URL."
        );
      }
    }
    if (
      this.config.agentesChatWebhookSecret &&
      !isValidAgentesChatWebhookSecret(this.config.agentesChatWebhookSecret)
    ) {
      throw new AgentesChatConfigError(
        "Invalid AGENTES_CHAT_WEBHOOK_SECRET: expected 8..512 non-whitespace characters."
      );
    }

    // Sandbox simulation mode when AGENTES_CHAT_WEBHOOK_URL is not configured
    if (!this.isLiveConfigured) {
      const existing = await this.store.getAgentesChatDelivery(
        params.tenantId,
        params.idempotencyKey
      );
      const isDuplicate = Boolean(existing && params.priorCreatedAt === undefined);
      const signed = this.hasSigningSecret;
      const signaturePreview = signed
        ? formatSignaturePreview(
            signAgentesChatWebhook({
              rawBody: params.rawBody,
              secret: this.config.agentesChatWebhookSecret!,
            }).signatureHeader
          )
        : "unsigned (token-in-url)";

      const runId = isDuplicate
        ? null
        : `run_sandbox_${crypto.randomBytes(6).toString("hex")}`;
      const httpStatus = 202;
      const status: AgentesChatDeliveryRecord["status"] = isDuplicate
        ? "duplicate"
        : "simulated";
      const targetOrigin = "sandbox://agentes.chat.local/api/hooks/[REDACTED]";
      const responseSnippet = JSON.stringify({
        runId,
        duplicate: isDuplicate,
        simulated: true,
      });

      const record: AgentesChatDeliveryRecord = {
        tenantId: params.tenantId,
        idempotencyKey: params.idempotencyKey,
        eventType: params.eventType,
        groupKey: params.groupKey,
        mode: "sandbox",
        signed,
        targetOrigin,
        httpStatus,
        status,
        runId: runId ?? existing?.runId ?? "",
        attempts: (existing?.attempts ?? 0) + 1,
        payloadJson: params.rawBody,
        responseSnippet,
        lastError: "",
        createdAt: existing?.createdAt ?? createdAt,
        updatedAt: now,
      };
      await this.store.upsertAgentesChatDelivery(record);

      return {
        ok: true,
        mode: "sandbox",
        signed,
        status,
        httpStatus,
        idempotencyKey: params.idempotencyKey,
        eventType: params.eventType,
        groupKey: params.groupKey,
        runId,
        duplicate: isDuplicate,
        occurredAt: params.occurredAt,
        attempts: record.attempts,
        targetOrigin,
        payloadBytes: params.payloadBytes,
        bodyTruncationWarning: params.bodyTruncationWarning,
        signaturePreview,
        responseSnippet,
      };
    }

    // Live delivery mode
    const url = this.config.agentesChatWebhookUrl!;
    const validation = validateAgentesChatWebhookUrl(url);
    const targetOrigin = validation.redactedTarget!;
    const signed = this.hasSigningSecret;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": APP_USER_AGENT,
      "Idempotency-Key": params.idempotencyKey,
      "X-Event-Type": params.eventType,
      "X-Event-Key": params.eventType,
    };

    let signaturePreview = "unsigned (token-in-url)";
    if (signed) {
      const sig = signAgentesChatWebhook({
        rawBody: params.rawBody,
        secret: this.config.agentesChatWebhookSecret!,
      });
      headers["X-Agentes-Signature"] = sig.signatureHeader;
      signaturePreview = formatSignaturePreview(sig.signatureHeader);
    }

    const maxAttempts = this.config.agentesChatMaxAttempts;
    let attempts = 0;
    let lastHttpStatus = 0;
    let lastError = "";
    let lastResponseSnippet = "";
    let runId: string | null = null;
    let duplicate = false;
    let finalStatus: AgentesChatDeliveryRecord["status"] = "failed";

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attempts = attempt;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.config.agentesChatTimeoutMs);
      try {
        const res = await this.fetcher(url, {
          method: "POST",
          headers,
          body: params.rawBody,
          signal: controller.signal,
        });
        lastHttpStatus = res.status;
        const bodyText = await res.text().catch(() => "");
        lastResponseSnippet = bodyText.slice(0, 300);

        if (res.status >= 200 && res.status < 300) {
          const parsed = parseAgentesChatHookResponse(bodyText);
          runId = parsed.runId;
          duplicate = parsed.duplicate;
          finalStatus = duplicate ? "duplicate" : "accepted";
          lastError = "";
          break;
        }

        lastError = `agentes.chat Routine Hook returned HTTP ${res.status}${lastResponseSnippet ? `: ${lastResponseSnippet}` : ""}`;
        const retryable = RETRYABLE_HTTP_STATUSES.has(res.status);
        if (!retryable || attempt >= maxAttempts) {
          finalStatus = "failed";
          break;
        }

        const retryAfterMs = parseRetryAfterMs(res.headers?.get("retry-after"));
        const delayMs =
          retryAfterMs !== null
            ? Math.min(retryAfterMs, 10_000)
            : Math.min(
                this.config.agentesChatRetryBaseDelayMs * Math.pow(2, attempt - 1),
                10_000
              );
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
          this.config.agentesChatRetryBaseDelayMs * Math.pow(2, attempt - 1),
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
    await this.store.upsertAgentesChatDelivery({
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      eventType: params.eventType,
      groupKey: params.groupKey,
      mode: "live",
      signed,
      targetOrigin,
      httpStatus: lastHttpStatus,
      status: finalStatus,
      runId: runId ?? "",
      attempts,
      payloadJson: params.rawBody,
      responseSnippet: lastResponseSnippet,
      lastError,
      createdAt,
      updatedAt,
    });

    const ok = finalStatus === "accepted" || finalStatus === "duplicate";
    return {
      ok,
      mode: "live",
      signed,
      status: finalStatus,
      httpStatus: lastHttpStatus,
      idempotencyKey: params.idempotencyKey,
      eventType: params.eventType,
      groupKey: params.groupKey,
      runId,
      duplicate,
      occurredAt: params.occurredAt,
      attempts,
      targetOrigin,
      payloadBytes: params.payloadBytes,
      bodyTruncationWarning: params.bodyTruncationWarning,
      signaturePreview,
      ...(lastResponseSnippet ? { responseSnippet: lastResponseSnippet } : {}),
      ...(lastError ? { lastError } : {}),
    };
  }
}

function validateExplicitIdempotencyKey(raw: string): string {
  const trimmed = raw.trim();
  if (!IDEMPOTENCY_KEY_RE.test(trimmed)) {
    throw new AgentesChatConfigError(
      "Invalid 'idempotencyKey': must be 1..128 ASCII chars [A-Za-z0-9._:-] starting with a letter or digit."
    );
  }
  return trimmed;
}

function formatSignaturePreview(signatureHeader: string): string {
  if (signatureHeader.length <= 20) return signatureHeader;
  return `${signatureHeader.slice(0, 19)}...`;
}

function parseAgentesChatHookResponse(bodyText: string): {
  runId: string | null;
  duplicate: boolean;
} {
  if (!bodyText.trim()) {
    return { runId: null, duplicate: false };
  }
  try {
    const parsed = JSON.parse(bodyText) as { runId?: unknown; duplicate?: unknown };
    return {
      runId: typeof parsed.runId === "string" && parsed.runId.trim() ? parsed.runId : null,
      duplicate: parsed.duplicate === true,
    };
  } catch {
    return { runId: null, duplicate: false };
  }
}

function parseRetryAfterMs(headerVal: string | null | undefined): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
