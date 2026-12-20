import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import { olistWebhookEventToPrefixes } from "../providers/olist-v3.js";
import { timingSafeStringEqual, verifyBlingWebhookSignature } from "../storage/crypto.js";
import type { StorageAdapter, WebhookDlqRecord } from "../storage/types.js";
import type { MetricsRegistry } from "./metrics.js";
import { sleep } from "./rate-limiter.js";
import {
  type ResponseCache,
  webhookEventToResourcePrefixes,
} from "./response-cache.js";

export interface BlingWebhookPayload {
  eventId?: string;
  date?: string;
  version?: string;
  event: string;
  companyId?: string;
  data?: Record<string, unknown>;
}

export interface WebhookProcessResult {
  accepted: boolean;
  deduplicated: boolean;
  asyncFanout: boolean;
  resolvedTenantId: string;
  eventId: string;
  event: string;
  cacheInvalidatedEntries: number;
  fanoutResults: Array<{
    targetUrl: string;
    ok: boolean;
    attempts: number;
    error?: string;
    dlqId?: number;
  }>;
}

export type WebhookSyncHandler = (
  tenantId: string,
  payload: BlingWebhookPayload
) => Promise<void> | void;

export type FanoutFetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * Bling API v3 Webhook Hub:
 * 1. Verifies X-Bling-Signature-256 (HMAC-SHA256 using client_secret, timing-safe)
 * 2. Auto-resolves multi-tenant routing from payload.companyId when no X-Tenant-Id header is sent
 * 3. Deduplicates by eventId in SQL/DB (idempotent against Bling's 3-day retries)
 * 4. Automatically invalidates affected GET cache entries (all 7 official Bling webhook resources)
 * 5. Feeds real-time updates to the integrated SQL/BI Sync Engine
 * 6. Responds 2xx well under Bling's strict 5-second timeout via async fan-out + DLQ retries
 */
export class WebhookHub {
  private readonly syncHandlers: WebhookSyncHandler[] = [];
  private readonly fetcher: FanoutFetcher;
  private readonly pendingFanouts = new Set<Promise<void>>();

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    private readonly cache: ResponseCache,
    private readonly metrics: MetricsRegistry,
    fetcher?: FanoutFetcher
  ) {
    this.fetcher = fetcher ?? ((url, init) => fetch(url, init));
  }

  onVerifiedWebhook(handler: WebhookSyncHandler): void {
    this.syncHandlers.push(handler);
  }

  /**
   * Waits for any in-flight background fan-out deliveries to finish (useful in tests & shutdown).
   */
  async flushPendingFanouts(): Promise<void> {
    if (this.pendingFanouts.size === 0) return;
    await Promise.allSettled(Array.from(this.pendingFanouts));
  }

  async ingest(params: {
    tenantId?: string;
    explicitTenantHeader?: boolean;
    rawBody: string;
    signatureHeader: string | undefined;
    awaitFanout?: boolean;
  }): Promise<WebhookProcessResult> {
    this.metrics.inc("webhooksReceived");

    const valid = verifyBlingWebhookSignature(
      params.rawBody,
      params.signatureHeader,
      this.config.blingClientSecret
    );

    if (!valid) {
      this.metrics.inc("webhooksRejectedSignature");
      throw new WebhookSignatureError(
        "Invalid or missing X-Bling-Signature-256 HMAC signature."
      );
    }

    let payload: BlingWebhookPayload;
    try {
      payload = JSON.parse(params.rawBody) as BlingWebhookPayload;
    } catch {
      throw new Error("Webhook body is not valid JSON.");
    }

    if (!payload.event || typeof payload.event !== "string") {
      throw new Error("Webhook JSON payload missing required 'event' field.");
    }

    // Resolve tenant automatically from Bling's companyId when no explicit tenant header was sent
    let resolvedTenantId = params.tenantId ?? "default";
    if (!params.explicitTenantHeader && payload.companyId) {
      const mapped = await this.store.getTenantByCompanyId(payload.companyId);
      if (mapped) {
        resolvedTenantId = mapped;
      }
    }

    const eventId =
      payload.eventId && payload.eventId.trim().length > 0
        ? payload.eventId
        : crypto.createHash("sha256").update(params.rawBody).digest("hex");

    const isNew = await this.store.recordWebhookEventIfNew({
      eventId,
      tenantId: resolvedTenantId,
      event: payload.event,
      companyId: payload.companyId ?? "",
      payloadJson: params.rawBody,
      receivedAt: Date.now(),
    });

    const shouldRunAsync =
      params.awaitFanout !== undefined
        ? !params.awaitFanout
        : this.config.webhookAsyncFanout;

    if (!isNew) {
      this.metrics.inc("webhooksDeduplicated");
      return {
        accepted: true,
        deduplicated: true,
        asyncFanout: shouldRunAsync,
        resolvedTenantId,
        eventId,
        event: payload.event,
        cacheInvalidatedEntries: 0,
        fanoutResults: [],
      };
    }

    // 1. Invalidate related GET cache entries immediately (<1ms)
    let invalidated = 0;
    for (const prefix of webhookEventToResourcePrefixes(payload.event)) {
      invalidated += this.cache.invalidateByResource(resolvedTenantId, prefix);
    }

    // 2. Apply real-time update to integrated Sync Engine / local SQL mirror
    for (const handler of this.syncHandlers) {
      await handler(resolvedTenantId, payload);
    }

    // 3. Fan-out verified event to configured targets (n8n, WhatsApp bot, CRM, etc.)
    // Bling enforces a strict 5-second HTTP timeout (disabling webhooks after 3 days of failures),
    // so async fan-out lets ERP Sidecar return HTTP 2xx in <20ms while retrying downstream targets.
    const signature = params.signatureHeader ?? "";

    const executeFanout = async (): Promise<WebhookProcessResult["fanoutResults"]> => {
      const results: WebhookProcessResult["fanoutResults"] = [];
      for (const targetUrl of this.config.webhookFanoutTargets) {
        const delivery = await this.deliverWithRetry(targetUrl, params.rawBody, signature, {
          tenantId: resolvedTenantId,
          eventId,
          event: payload.event,
        });

        if (delivery.ok) {
          this.metrics.inc("webhooksFanoutSucceeded");
          results.push({
            targetUrl,
            ok: true,
            attempts: delivery.attempts,
          });
        } else {
          this.metrics.inc("webhooksFanoutFailed");
          const now = Date.now();
          const dlqId = await this.store.insertWebhookDlq({
            eventId,
            tenantId: resolvedTenantId,
            targetUrl,
            payloadJson: params.rawBody,
            signature,
            attempts: delivery.attempts,
            lastError: delivery.error ?? "Unknown delivery error",
            status: "failed",
            createdAt: now,
            updatedAt: now,
          });

          results.push({
            targetUrl,
            ok: false,
            attempts: delivery.attempts,
            error: delivery.error,
            dlqId,
          });
        }
      }
      return results;
    };

    if (shouldRunAsync && this.config.webhookFanoutTargets.length > 0) {
      const bgTask = executeFanout().then(() => undefined);
      this.pendingFanouts.add(bgTask);
      void bgTask.finally(() => {
        this.pendingFanouts.delete(bgTask);
      });

      return {
        accepted: true,
        deduplicated: false,
        asyncFanout: true,
        resolvedTenantId,
        eventId,
        event: payload.event,
        cacheInvalidatedEntries: invalidated,
        fanoutResults: [],
      };
    }

    const fanoutResults = await executeFanout();

    return {
      accepted: true,
      deduplicated: false,
      asyncFanout: false,
      resolvedTenantId,
      eventId,
      event: payload.event,
      cacheInvalidatedEntries: invalidated,
      fanoutResults,
    };
  }

  /**
   * Ingests Olist ERP (formerly Tiny ERP) webhooks (`POST /_sidecar/webhooks/olist`).
   * Per api-docs.erp.olist.com/documentacao/webhooks/webhooks:
   * - Olist expects HTTP 200 acknowledgement (retries up to 10 times with +5 min progressive backoff)
   * - Supports optional shared-secret verification via `OLIST_WEBHOOK_TOKEN` (`X-Olist-Webhook-Token` or `?token=`)
   * - Normalizes Olist event types (`venda`, `pedido_enviado`, `estoque`, `nota_fiscal`) for cache invalidation & sync
   */
  async ingestOlist(params: {
    tenantId?: string;
    explicitTenantHeader?: boolean;
    rawBody: string;
    tokenHeaderOrQuery?: string;
    awaitFanout?: boolean;
  }): Promise<WebhookProcessResult> {
    this.metrics.inc("webhooksReceived");

    if (this.config.olistWebhookToken) {
      const provided = params.tokenHeaderOrQuery ?? "";
      if (!provided || !timingSafeStringEqual(provided, this.config.olistWebhookToken)) {
        this.metrics.inc("webhooksRejectedSignature");
        throw new WebhookSignatureError(
          "Invalid or missing OLIST_WEBHOOK_TOKEN (use X-Olist-Webhook-Token header or ?token=)."
        );
      }
    }

    let rawObj: Record<string, unknown>;
    try {
      rawObj = JSON.parse(params.rawBody) as Record<string, unknown>;
    } catch {
      throw new Error("Olist webhook body is not valid JSON.");
    }

    const rawEvent = String(rawObj.tipo ?? rawObj.evento ?? rawObj.event ?? "olist.event");
    const companyId = String(rawObj.cnpj ?? rawObj.idEmpresa ?? rawObj.companyId ?? "");
    const eventData = (rawObj.dados ?? rawObj.data ?? rawObj) as Record<string, unknown>;

    let resolvedTenantId = params.tenantId ?? "default";
    if (!params.explicitTenantHeader && companyId) {
      const mapped = await this.store.getTenantByCompanyId(companyId);
      if (mapped) resolvedTenantId = mapped;
    }

    const eventId =
      typeof rawObj.eventId === "string" && rawObj.eventId.trim().length > 0
        ? rawObj.eventId
        : `olist-${crypto.createHash("sha256").update(params.rawBody).digest("hex").slice(0, 32)}`;

    const isNew = await this.store.recordWebhookEventIfNew({
      eventId,
      tenantId: resolvedTenantId,
      event: rawEvent,
      companyId,
      payloadJson: params.rawBody,
      receivedAt: Date.now(),
    });

    const shouldRunAsync =
      params.awaitFanout !== undefined
        ? !params.awaitFanout
        : this.config.webhookAsyncFanout;

    if (!isNew) {
      this.metrics.inc("webhooksDeduplicated");
      return {
        accepted: true,
        deduplicated: true,
        asyncFanout: shouldRunAsync,
        resolvedTenantId,
        eventId,
        event: rawEvent,
        cacheInvalidatedEntries: 0,
        fanoutResults: [],
      };
    }

    let invalidated = 0;
    for (const prefix of olistWebhookEventToPrefixes(rawEvent)) {
      invalidated += this.cache.invalidateByResource(resolvedTenantId, prefix);
    }

    const normalizedEvent = normalizeOlistEventForSync(rawEvent);
    for (const handler of this.syncHandlers) {
      await handler(resolvedTenantId, {
        eventId,
        event: normalizedEvent,
        companyId,
        data: eventData,
      });
    }

    const executeFanout = async (): Promise<WebhookProcessResult["fanoutResults"]> => {
      const results: WebhookProcessResult["fanoutResults"] = [];
      for (const targetUrl of this.config.webhookFanoutTargets) {
        const delivery = await this.deliverWithRetry(targetUrl, params.rawBody, "", {
          tenantId: resolvedTenantId,
          eventId,
          event: rawEvent,
        });
        if (delivery.ok) {
          this.metrics.inc("webhooksFanoutSucceeded");
          results.push({ targetUrl, ok: true, attempts: delivery.attempts });
        } else {
          this.metrics.inc("webhooksFanoutFailed");
          const now = Date.now();
          const dlqId = await this.store.insertWebhookDlq({
            eventId,
            tenantId: resolvedTenantId,
            targetUrl,
            payloadJson: params.rawBody,
            signature: "",
            attempts: delivery.attempts,
            lastError: delivery.error ?? "Unknown delivery error",
            status: "failed",
            createdAt: now,
            updatedAt: now,
          });
          results.push({
            targetUrl,
            ok: false,
            attempts: delivery.attempts,
            error: delivery.error,
            dlqId,
          });
        }
      }
      return results;
    };

    if (shouldRunAsync && this.config.webhookFanoutTargets.length > 0) {
      const bgTask = executeFanout().then(() => undefined);
      this.pendingFanouts.add(bgTask);
      void bgTask.finally(() => this.pendingFanouts.delete(bgTask));
      return {
        accepted: true,
        deduplicated: false,
        asyncFanout: true,
        resolvedTenantId,
        eventId,
        event: rawEvent,
        cacheInvalidatedEntries: invalidated,
        fanoutResults: [],
      };
    }

    const fanoutResults = await executeFanout();
    return {
      accepted: true,
      deduplicated: false,
      asyncFanout: false,
      resolvedTenantId,
      eventId,
      event: rawEvent,
      cacheInvalidatedEntries: invalidated,
      fanoutResults,
    };
  }

  async replayDlqEntry(id: number): Promise<{ ok: boolean; entry: WebhookDlqRecord; error?: string }> {
    const entry = await this.store.getWebhookDlqById(id);
    if (!entry) {
      throw new Error(`DLQ entry #${id} not found.`);
    }

    const parsed = JSON.parse(entry.payloadJson) as BlingWebhookPayload;
    const delivery = await this.deliverWithRetry(
      entry.targetUrl,
      entry.payloadJson,
      entry.signature,
      {
        tenantId: entry.tenantId,
        eventId: entry.eventId,
        event: parsed.event ?? "unknown",
      }
    );

    const totalAttempts = entry.attempts + delivery.attempts;
    if (delivery.ok) {
      this.metrics.inc("webhooksFanoutSucceeded");
      await this.store.updateWebhookDlqStatus(entry.id, "replayed", totalAttempts, "");
    } else {
      this.metrics.inc("webhooksFanoutFailed");
      await this.store.updateWebhookDlqStatus(
        entry.id,
        "failed",
        totalAttempts,
        delivery.error ?? "Replay failed"
      );
    }

    const updated = (await this.store.getWebhookDlqById(id)) ?? entry;
    return {
      ok: delivery.ok,
      entry: updated,
      error: delivery.error,
    };
  }

  private async deliverWithRetry(
    targetUrl: string,
    rawBody: string,
    signature: string,
    meta: { tenantId: string; eventId: string; event: string }
  ): Promise<{ ok: boolean; attempts: number; error?: string }> {
    let attempts = 0;
    let lastError = "";

    while (attempts < this.config.webhookFanoutMaxAttempts) {
      attempts += 1;
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        this.config.webhookFanoutTimeoutMs
      );

      try {
        const res = await this.fetcher(targetUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Bling-Signature-256": signature,
            "X-Sidecar-Event-Id": meta.eventId,
            "X-Sidecar-Event": meta.event,
            "X-Sidecar-Tenant": meta.tenantId,
          },
          body: rawBody,
          signal: controller.signal,
        });

        clearTimeout(timer);
        if (res.ok) {
          return { ok: true, attempts };
        }
        const errBody = await res.text().catch(() => "");
        lastError = `HTTP ${res.status}: ${errBody.slice(0, 200)}`;
      } catch (err) {
        clearTimeout(timer);
        lastError = err instanceof Error ? err.message : String(err);
      }

      if (attempts < this.config.webhookFanoutMaxAttempts) {
        await sleep(250 * 2 ** (attempts - 1));
      }
    }

    return { ok: false, attempts, error: lastError };
  }
}

export class WebhookSignatureError extends Error {
  readonly status = 401;
  constructor(message: string) {
    super(message);
    this.name = "WebhookSignatureError";
  }
}

function normalizeOlistEventForSync(rawEvent: string): string {
  const lower = rawEvent.toLowerCase();
  if (lower.includes("estoque") || lower.includes("stock")) return "stock.updated";
  if (lower.includes("venda") || lower.includes("pedido") || lower.includes("order")) {
    return "order.updated";
  }
  if (lower.includes("nota") || lower.includes("invoice") || lower.includes("nfe")) {
    return "invoice.updated";
  }
  if (lower.includes("produto") || lower.includes("product")) return "product.updated";
  return rawEvent;
}
