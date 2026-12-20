import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import { verifyBlingWebhookSignature } from "../storage/crypto.js";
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
 * 2. Deduplicates by eventId in SQLite (idempotent against Bling retries)
 * 3. Automatically invalidates affected GET cache entries
 * 4. Feeds real-time updates to the integrated SQL/BI Sync Engine
 * 5. Fans out verified events to N downstream URLs (n8n, WhatsApp, CRM) with retry + DLQ
 */
export class WebhookHub {
  private readonly syncHandlers: WebhookSyncHandler[] = [];
  private readonly fetcher: FanoutFetcher;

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

  async ingest(params: {
    tenantId: string;
    rawBody: string;
    signatureHeader: string | undefined;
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

    const eventId =
      payload.eventId && payload.eventId.trim().length > 0
        ? payload.eventId
        : crypto.createHash("sha256").update(params.rawBody).digest("hex");

    const isNew = await this.store.recordWebhookEventIfNew({
      eventId,
      tenantId: params.tenantId,
      event: payload.event,
      companyId: payload.companyId ?? "",
      payloadJson: params.rawBody,
      receivedAt: Date.now(),
    });

    if (!isNew) {
      this.metrics.inc("webhooksDeduplicated");
      return {
        accepted: true,
        deduplicated: true,
        eventId,
        event: payload.event,
        cacheInvalidatedEntries: 0,
        fanoutResults: [],
      };
    }

    // 1. Invalidate related GET cache entries
    let invalidated = 0;
    for (const prefix of webhookEventToResourcePrefixes(payload.event)) {
      invalidated += this.cache.invalidateByResource(params.tenantId, prefix);
    }

    // 2. Apply real-time update to integrated Sync Engine / local SQL mirror
    for (const handler of this.syncHandlers) {
      await handler(params.tenantId, payload);
    }

    // 3. Fan-out verified event to configured targets (n8n, WhatsApp bot, CRM, etc.)
    const fanoutResults: WebhookProcessResult["fanoutResults"] = [];
    const signature = params.signatureHeader ?? "";

    for (const targetUrl of this.config.webhookFanoutTargets) {
      const delivery = await this.deliverWithRetry(targetUrl, params.rawBody, signature, {
        tenantId: params.tenantId,
        eventId,
        event: payload.event,
      });

      if (delivery.ok) {
        this.metrics.inc("webhooksFanoutSucceeded");
        fanoutResults.push({
          targetUrl,
          ok: true,
          attempts: delivery.attempts,
        });
      } else {
        this.metrics.inc("webhooksFanoutFailed");
        const now = Date.now();
        const dlqId = await this.store.insertWebhookDlq({
          eventId,
          tenantId: params.tenantId,
          targetUrl,
          payloadJson: params.rawBody,
          signature,
          attempts: delivery.attempts,
          lastError: delivery.error ?? "Unknown delivery error",
          status: "failed",
          createdAt: now,
          updatedAt: now,
        });

        fanoutResults.push({
          targetUrl,
          ok: false,
          attempts: delivery.attempts,
          error: delivery.error,
          dlqId,
        });
      }
    }

    return {
      accepted: true,
      deduplicated: false,
      eventId,
      event: payload.event,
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
