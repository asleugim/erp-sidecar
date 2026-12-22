import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import {
  computeContaAzulInstallmentStatus,
  contaAzulWebhookEventToPrefixes,
} from "../providers/conta-azul-v2.js";
import { olistWebhookEventToPrefixes } from "../providers/olist-v3.js";
import {
  timingSafeStringEqual,
  verifyBlingWebhookSignature,
  verifyContaAzulWebhookSignature,
} from "../storage/crypto.js";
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
  testEvent?: boolean;
  staleOutOfOrder?: boolean;
  derivedStatus?: string;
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

export interface ContaAzulWebhookEnvelope {
  versao?: string;
  id_notificacao?: string;
  tipo: string;
  id_empresa: number | string;
  ocorrido_em?: string;
  dados?: Record<string, unknown>;
}

interface ContaAzulVersionWatermark {
  versao: number;
  ocorridoEmMs: number;
  deleted: boolean;
}

interface BlingEventWatermark {
  dateMs: number;
  deleted: boolean;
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
  private readonly contaAzulWatermarks = new Map<string, ContaAzulVersionWatermark>();
  private static readonly MAX_CONTAAZUL_WATERMARKS = 10_000;
  private readonly blingWatermarks = new Map<string, BlingEventWatermark>();
  private static readonly MAX_BLING_WATERMARKS = 10_000;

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

    // 1b. Guard against out-of-order Bling webhook delivery (developer.bling.com.br/webhooks)
    // using `payload.date` per (tenantId, resource, entityId).
    let staleOutOfOrder = false;
    const blingEntityKey = extractBlingWatermarkKey(resolvedTenantId, payload);
    const incomingDateMs = payload.date ? Date.parse(payload.date) : NaN;
    if (blingEntityKey && !Number.isNaN(incomingDateMs)) {
      const isDeleteEvent = payload.event.toLowerCase().endsWith(".deleted");
      const prev = this.blingWatermarks.get(blingEntityKey);
      if (prev) {
        if (incomingDateMs < prev.dateMs) {
          staleOutOfOrder = true;
        } else if (prev.deleted && incomingDateMs === prev.dateMs && !isDeleteEvent) {
          staleOutOfOrder = true;
        }
      }
      if (!staleOutOfOrder) {
        if (
          !this.blingWatermarks.has(blingEntityKey) &&
          this.blingWatermarks.size >= WebhookHub.MAX_BLING_WATERMARKS
        ) {
          const oldestKey = this.blingWatermarks.keys().next().value;
          if (oldestKey !== undefined) {
            this.blingWatermarks.delete(oldestKey);
          }
        }
        this.blingWatermarks.set(blingEntityKey, {
          dateMs: incomingDateMs,
          deleted: isDeleteEvent,
        });
      }
    }

    // 2. Apply real-time update to integrated Sync Engine / local SQL mirror (unless stale out-of-order)
    if (!staleOutOfOrder) {
      for (const handler of this.syncHandlers) {
        await handler(resolvedTenantId, payload);
      }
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
        ...(staleOutOfOrder ? { staleOutOfOrder: true } : {}),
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
      ...(staleOutOfOrder ? { staleOutOfOrder: true } : {}),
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

    const normalizedEvents = unfoldOlistWebhookItems(rawEvent, rawObj, eventData);
    for (const item of normalizedEvents) {
      for (const handler of this.syncHandlers) {
        await handler(resolvedTenantId, {
          eventId,
          date:
            typeof rawObj.data_hora === "string"
              ? rawObj.data_hora
              : typeof rawObj.date === "string"
                ? rawObj.date
                : undefined,
          event: item.event,
          companyId,
          data: item.data,
        });
      }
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

  /**
   * Ingests official Conta Azul v2 webhooks (`POST /_sidecar/webhooks/conta-azul`).
   *
   * Faithfully implements `developers.contaazul.com/webhooks`:
   * 1. Verifies `X-CA-Signature-256` (`t=<unix>,v1=<hex>[,v1=<hex_prev>]`) over raw bytes using literal `whsec_*` key + 5-min anti-replay
   * 2. Accepts portal test events (`id_empresa === 0`) with 2xx without mutating real tenant data
   * 3. Auto-routes multi-tenant deliveries via `id_empresa` (matches `GET /v1/pessoas/conta-conectada`)
   * 4. Deduplicates retries/resends via `X-CA-Event-Id` / `id_notificacao`
   * 5. Guards against out-of-order deliveries using `dados.versao` + `ocorrido_em` tie-breaker (payments/baixas keep `versao` unchanged!)
   * 6. Computes official derived installment status (`PERDIDO`, `RECEBIDO_PARCIAL`, `ATRASADO`)
   * 7. Invalidates affected GET cache prefixes, updates local SQL mirror, and fans out asynchronously (<5s SLA) with DLQ
   */
  async ingestContaAzul(params: {
    tenantId?: string;
    explicitTenantHeader?: boolean;
    rawBody: string;
    rawBodyBuffer?: Buffer;
    signatureHeader: string | undefined;
    eventIdHeader?: string | undefined;
    awaitFanout?: boolean;
    nowMs?: number;
  }): Promise<WebhookProcessResult> {
    this.metrics.inc("webhooksReceived");

    const verification = verifyContaAzulWebhookSignature({
      rawBody: params.rawBodyBuffer ?? params.rawBody,
      signatureHeader: params.signatureHeader,
      secret: this.config.contaAzulWebhookSecret,
      previousSecret: this.config.contaAzulWebhookPreviousSecret,
      maxAgeSeconds: this.config.contaAzulWebhookMaxAgeSec,
      nowMs: params.nowMs,
    });

    if (!verification.valid) {
      this.metrics.inc("webhooksRejectedSignature");
      throw new WebhookSignatureError(
        verification.reason ?? "Invalid or missing X-CA-Signature-256 HMAC signature."
      );
    }

    let envelope: ContaAzulWebhookEnvelope;
    try {
      envelope = JSON.parse(params.rawBody) as ContaAzulWebhookEnvelope;
    } catch {
      throw new Error("Conta Azul webhook body is not valid JSON.");
    }

    if (!envelope.tipo || typeof envelope.tipo !== "string") {
      throw new Error("Conta Azul webhook JSON payload missing required 'tipo' field.");
    }

    const eventId =
      (params.eventIdHeader && params.eventIdHeader.trim().length > 0
        ? params.eventIdHeader.trim()
        : undefined) ??
      (typeof envelope.id_notificacao === "string" && envelope.id_notificacao.trim().length > 0
        ? envelope.id_notificacao.trim()
        : `ca-${crypto.createHash("sha256").update(params.rawBody).digest("hex").slice(0, 32)}`);

    const companyIdNum = Number(envelope.id_empresa);
    const companyIdStr =
      envelope.id_empresa !== undefined && envelope.id_empresa !== null
        ? String(envelope.id_empresa).trim()
        : "";

    const shouldRunAsync =
      params.awaitFanout !== undefined
        ? !params.awaitFanout
        : this.config.webhookAsyncFanout;

    // Official rule: Portal test events carry `id_empresa === 0`; respond 2xx and ignore persistence.
    if (companyIdNum === 0) {
      return {
        accepted: true,
        deduplicated: false,
        testEvent: true,
        asyncFanout: false,
        resolvedTenantId: params.tenantId ?? "default",
        eventId,
        event: envelope.tipo,
        cacheInvalidatedEntries: 0,
        fanoutResults: [],
      };
    }

    let resolvedTenantId = params.tenantId ?? "default";
    if (!params.explicitTenantHeader && companyIdStr) {
      const mapped = await this.store.getTenantByCompanyId(companyIdStr);
      if (mapped) {
        resolvedTenantId = mapped;
      }
    }

    const isNew = await this.store.recordWebhookEventIfNew({
      eventId,
      tenantId: resolvedTenantId,
      event: envelope.tipo,
      companyId: companyIdStr,
      payloadJson: params.rawBody,
      receivedAt: Date.now(),
    });

    if (!isNew) {
      this.metrics.inc("webhooksDeduplicated");
      return {
        accepted: true,
        deduplicated: true,
        asyncFanout: shouldRunAsync,
        resolvedTenantId,
        eventId,
        event: envelope.tipo,
        cacheInvalidatedEntries: 0,
        fanoutResults: [],
      };
    }

    const dados =
      envelope.dados && typeof envelope.dados === "object" ? envelope.dados : {};
    const entityId = typeof dados.id === "string" ? dados.id : String(dados.id ?? "");
    const eventTipoLower = envelope.tipo.toLowerCase();
    const isDeleteEvent = eventTipoLower.endsWith(".excluida");
    const entityKind = eventTipoLower.split(".")[0] ?? "entity";
    const incomingVersao = Number(dados.versao ?? 0);
    const incomingOcorridoMs = envelope.ocorrido_em
      ? Date.parse(envelope.ocorrido_em)
      : Date.now();
    const safeOcorridoMs = Number.isNaN(incomingOcorridoMs) ? Date.now() : incomingOcorridoMs;

    let staleOutOfOrder = false;
    if (entityId) {
      const wmKey = `${resolvedTenantId}:${entityKind}:${entityId}`;
      const prev = this.contaAzulWatermarks.get(wmKey);
      if (prev) {
        if (prev.deleted && incomingVersao <= prev.versao) {
          staleOutOfOrder = true;
        } else if (incomingVersao < prev.versao) {
          staleOutOfOrder = true;
        } else if (
          incomingVersao === prev.versao &&
          !isDeleteEvent &&
          safeOcorridoMs < prev.ocorridoEmMs
        ) {
          staleOutOfOrder = true;
        }
      }
      if (!staleOutOfOrder) {
        if (
          !this.contaAzulWatermarks.has(wmKey) &&
          this.contaAzulWatermarks.size >= WebhookHub.MAX_CONTAAZUL_WATERMARKS
        ) {
          const oldestKey = this.contaAzulWatermarks.keys().next().value;
          if (oldestKey !== undefined) {
            this.contaAzulWatermarks.delete(oldestKey);
          }
        }
        this.contaAzulWatermarks.set(wmKey, {
          versao: incomingVersao,
          ocorridoEmMs: safeOcorridoMs,
          deleted: isDeleteEvent,
        });
      }
    }

    const derivedStatus =
      eventTipoLower === "parcela.criada" || eventTipoLower === "parcela.atualizada"
        ? computeContaAzulInstallmentStatus(dados)
        : undefined;

    let invalidated = 0;
    for (const prefix of contaAzulWebhookEventToPrefixes(envelope.tipo)) {
      invalidated += this.cache.invalidateByResource(resolvedTenantId, prefix);
    }

    if (!staleOutOfOrder) {
      const normalizedEvent = normalizeContaAzulEventForSync(envelope.tipo);
      const enrichedData: Record<string, unknown> = derivedStatus
        ? { ...dados, status_calculado: derivedStatus }
        : dados;
      for (const handler of this.syncHandlers) {
        await handler(resolvedTenantId, {
          eventId,
          date: envelope.ocorrido_em,
          version: envelope.versao,
          event: normalizedEvent,
          companyId: companyIdStr,
          data: enrichedData,
        });
      }
    }

    const signature = params.signatureHeader ?? "";

    const executeFanout = async (): Promise<WebhookProcessResult["fanoutResults"]> => {
      const results: WebhookProcessResult["fanoutResults"] = [];
      for (const targetUrl of this.config.webhookFanoutTargets) {
        const delivery = await this.deliverWithRetry(targetUrl, params.rawBody, signature, {
          tenantId: resolvedTenantId,
          eventId,
          event: envelope.tipo,
          signatureHeaderName: "X-CA-Signature-256",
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
      void bgTask.finally(() => this.pendingFanouts.delete(bgTask));
      return {
        accepted: true,
        deduplicated: false,
        staleOutOfOrder,
        derivedStatus,
        asyncFanout: true,
        resolvedTenantId,
        eventId,
        event: envelope.tipo,
        cacheInvalidatedEntries: invalidated,
        fanoutResults: [],
      };
    }

    const fanoutResults = await executeFanout();
    return {
      accepted: true,
      deduplicated: false,
      staleOutOfOrder,
      derivedStatus,
      asyncFanout: false,
      resolvedTenantId,
      eventId,
      event: envelope.tipo,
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
    meta: {
      tenantId: string;
      eventId: string;
      event: string;
      signatureHeaderName?: string;
    }
  ): Promise<{ ok: boolean; attempts: number; error?: string }> {
    let attempts = 0;
    let lastError = "";
    const sigHeader = meta.signatureHeaderName ?? "X-Bling-Signature-256";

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
            [sigHeader]: signature,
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

function normalizeOlistEventForSync(rawEvent: string, acao?: string): string {
  const lower = rawEvent.toLowerCase();
  if (lower.includes("rastreio") || lower.includes("rastreamento") || lower.includes("tracking")) {
    return "order.tracking_updated";
  }
  if (lower.includes("preco") || lower.includes("price")) {
    return "product.price_updated";
  }
  if (lower.includes("estoque") || lower.includes("stock")) return "stock.updated";
  if (lower.includes("venda") || lower.includes("pedido") || lower.includes("order")) {
    return "order.updated";
  }
  if (lower.includes("nota") || lower.includes("invoice") || lower.includes("nfe")) {
    return "invoice.updated";
  }
  if (lower.includes("produto") || lower.includes("product")) {
    const actionLower = (acao ?? "").toLowerCase();
    if (actionLower === "exclusao" || actionLower === "delete" || actionLower === "deleted") {
      return "product.deleted";
    }
    return "product.updated";
  }
  if (lower.includes("contato") || lower.includes("contact")) return "contact.updated";
  return rawEvent;
}

/**
 * Official Olist ERP webhooks deliver batch arrays at the root payload:
 * - `atualizacao_estoque`: `{ produtos: [{ id, sku, nome, saldo, ... }] }`
 * - `atualizacao_situacao_pedido`: `{ pedidos: [{ id, numero, situacao_atual, ... }] }`
 * - `envio_nota_fiscal`: `{ notas: [{ id, numero, serie, chave_acesso, danfe_url, ... }] }`
 * - `envio_codigo_rastreio`: `{ rastreamentos: [{ id_origem, numero_pedido, codigo_rastreamento }] }`
 * - `envio_produtos`: `{ acao, produtos: [{ id, sku, nome, preco, ncm, estoque, ... }] }`
 * - `envio_preco_produtos`: `{ produtos: [{ id, sku, preco_atual, preco_promocional_atual }] }`
 *
 * Unfolds batch arrays into per-entity sync events while staying backward-compatible
 * with single-entity `{ dados }` payloads.
 */
function unfoldOlistWebhookItems(
  rawEvent: string,
  rawObj: Record<string, unknown>,
  fallbackData: Record<string, unknown>
): Array<{ event: string; data: Record<string, unknown> }> {
  const acao = typeof rawObj.acao === "string" ? rawObj.acao : undefined;
  const normalizedEvent = normalizeOlistEventForSync(rawEvent, acao);

  const arrayFieldCandidates: Array<{ key: string; eventOverride?: string }> = [
    { key: "rastreamentos", eventOverride: "order.tracking_updated" },
    { key: "pedidos", eventOverride: "order.updated" },
    { key: "notas", eventOverride: "invoice.updated" },
    { key: "produtos" },
  ];

  for (const candidate of arrayFieldCandidates) {
    const arr = rawObj[candidate.key] ?? fallbackData[candidate.key];
    if (Array.isArray(arr) && arr.length > 0) {
      const eventName = candidate.eventOverride ?? normalizedEvent;
      return arr
        .filter((el): el is Record<string, unknown> => Boolean(el) && typeof el === "object")
        .map((el) => ({ event: eventName, data: el }));
    }
  }

  return [{ event: normalizedEvent, data: fallbackData }];
}

function normalizeContaAzulEventForSync(rawEvent: string): string {
  const lower = rawEvent.toLowerCase();
  if (lower === "pessoa.atualizada") return "contact.updated";
  if (lower === "pessoa.excluida") return "contact.deleted";
  return lower;
}

function extractBlingWatermarkKey(
  tenantId: string,
  payload: BlingWebhookPayload
): string | null {
  const data = payload.data;
  if (!data || typeof data !== "object") return null;
  const resource = payload.event.toLowerCase().split(".")[0] ?? "";
  if (!resource) return null;
  const produto = data.produto as Record<string, unknown> | undefined;
  const rawId =
    resource === "stock" || resource === "virtual_stock" || resource === "estoque"
      ? produto?.id ?? data.produtoId ?? data.id
      : data.id;
  if (rawId === undefined || rawId === null || String(rawId).trim() === "") {
    return null;
  }
  return `${tenantId}:${resource}:${String(rawId).trim()}`;
}
