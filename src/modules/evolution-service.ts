import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import type { MetricsRegistry } from "../core/metrics.js";
import { sleep } from "../core/rate-limiter.js";
import { stripTrailingSlashes } from "../core/url-utils.js";
import { timingSafeStringEqual } from "../storage/crypto.js";
import type { StorageAdapter, WhatsAppMessageRecord } from "../storage/types.js";
import type { AssistService } from "./assist-service.js";
import type { MercadoPagoService } from "./mercadopago-service.js";

export interface EvolutionFetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type EvolutionFetcher = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }
) => Promise<EvolutionFetchResponse>;

export interface EvolutionSendTextInput {
  tenantId?: string;
  number: string;
  text: string;
  instance?: string;
  delay?: number;
  linkPreview?: boolean;
  quotedMessageId?: string;
  eventType?: string;
  orderNumber?: string;
}

export interface EvolutionSendMediaInput {
  tenantId?: string;
  number: string;
  mediatype: "image" | "document" | "video" | "audio";
  mimetype: string;
  media: string; // URL or base64
  caption?: string;
  fileName?: string;
  instance?: string;
  delay?: number;
  orderNumber?: string;
}

export interface EvolutionWebhookIngestInput {
  tenantId?: string;
  tokenHeaderOrQuery?: string;
  rawBody: string;
}

export interface ResolvedEvolutionJid {
  jid: string;
  phone: string;
  isGroup: boolean;
  isBroadcast: boolean;
  resolvedFromLid: boolean;
}

const EVOLUTION_DISCLAIMER =
  "Integracao HTTP opcional, independente, open source (MIT) e NAO OFICIAL com a Evolution API " +
  "(https://docs.evolutionfoundation.com.br/, projeto open source Apache 2.0). " +
  "WhatsApp e marca registrada da Meta Platforms, Inc. Sem vinculo ou direitos sobre marcas de terceiros.";

/**
 * Normalizes a Brazilian or international phone number / WhatsApp JID to pure digits
 * suitable for Evolution API v2 (adds default country code "55" for 10/11-digit BR numbers).
 */
export function normalizeBrazilPhone(raw: string, defaultCountryCode = "55"): string {
  const withoutDomain = raw.includes("@") ? raw.split("@")[0] ?? "" : raw;
  const digits = withoutDomain.replace(/\D/g, "");
  if (!digits) return "";
  if (
    (digits.length === 10 || digits.length === 11) &&
    !digits.startsWith(defaultCountryCode)
  ) {
    return `${defaultCountryCode}${digits}`;
  }
  return digits;
}

/**
 * Resolves Evolution API v2 webhook sender JIDs safely, handling WhatsApp's 2025/2026 LID migration:
 * when `remoteJid` arrives as `<id>@lid` and `remoteJidAlt` provides `<phone>@s.whatsapp.net`,
 * prefers `remoteJidAlt` so outbound replies and CRM/ERP lookups succeed without HTTP 400 errors.
 */
export function resolveEvolutionRemoteJid(key?: {
  remoteJid?: string;
  remoteJidAlt?: string;
}): ResolvedEvolutionJid {
  const primary = String(key?.remoteJid ?? "").trim();
  const alt = String(key?.remoteJidAlt ?? "").trim();

  const isGroup = primary.endsWith("@g.us");
  const isBroadcast = primary === "status@broadcast" || primary.endsWith("@broadcast");

  let resolved = primary;
  let resolvedFromLid = false;

  if (primary.endsWith("@lid") && alt && !alt.endsWith("@lid")) {
    resolved = alt;
    resolvedFromLid = true;
  }

  const phone = normalizeBrazilPhone(resolved);
  return {
    jid: resolved,
    phone,
    isGroup,
    isBroadcast,
    resolvedFromLid,
  };
}

/**
 * Extracts readable text from common Evolution API v2 / Baileys message objects.
 */
export function extractEvolutionMessageText(
  message?: Record<string, unknown> | null
): string {
  if (!message || typeof message !== "object") return "";
  if (typeof message.conversation === "string") return message.conversation.trim();

  const ext = message.extendedTextMessage as Record<string, unknown> | undefined;
  if (typeof ext?.text === "string") return ext.text.trim();

  const img = message.imageMessage as Record<string, unknown> | undefined;
  if (typeof img?.caption === "string") return img.caption.trim();

  const vid = message.videoMessage as Record<string, unknown> | undefined;
  if (typeof vid?.caption === "string") return vid.caption.trim();

  const doc = message.documentMessage as Record<string, unknown> | undefined;
  if (typeof doc?.caption === "string") return doc.caption.trim();

  const btn = message.buttonsResponseMessage as Record<string, unknown> | undefined;
  if (typeof btn?.selectedDisplayText === "string") return btn.selectedDisplayText.trim();

  const list = message.listResponseMessage as Record<string, unknown> | undefined;
  if (typeof list?.title === "string") return list.title.trim();

  const tpl = message.templateButtonReplyMessage as Record<string, unknown> | undefined;
  if (typeof tpl?.selectedDisplayText === "string") return tpl.selectedDisplayText.trim();

  return "";
}

/**
 * Evolution API v2 Integration (WhatsApp Transactional Alerts, PIX Charges,
 * LID-Safe Inbound Webhooks, Anti-Ban Send Pacing & Zero-Quota Pós-Venda Auto-Reply).
 *
 * Official docs studied: https://docs.evolutionfoundation.com.br/en/evolution-api
 */
export class EvolutionApiService {
  private readonly fetcher: EvolutionFetcher;
  private readonly instanceStates = new Map<string, string>();
  private outboundChain: Promise<void> = Promise.resolve();
  private lastOutboundAt = 0;

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    private readonly metrics: MetricsRegistry,
    private readonly assist: AssistService,
    private readonly mercadoPago?: MercadoPagoService,
    fetcher?: EvolutionFetcher
  ) {
    this.fetcher = fetcher ?? ((url, init) => fetch(url, init));
    this.instanceStates.set(this.config.evolutionInstance, "open");
  }

  get isLiveConfigured(): boolean {
    return Boolean(this.config.evolutionBaseUrl && this.config.evolutionApiKey);
  }

  getStatus(): Record<string, unknown> {
    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      baseUrl: this.config.evolutionBaseUrl ?? "sandbox://evolution-api",
      instance: this.config.evolutionInstance,
      connectionState: this.instanceStates.get(this.config.evolutionInstance) ?? "open",
      autoReplyAssist: this.config.evolutionAutoReplyAssist,
      minDelayMs: this.config.evolutionMinDelayMs,
      alertNumberConfigured: Boolean(this.config.evolutionAlertNumber),
      webhookFeatures: "LID->remoteJidAlt resolution, fromMe/group guard, key.id dedup, custom header auth",
      disclaimer: EVOLUTION_DISCLAIMER,
    };
  }

  async getConnectionState(instance?: string): Promise<Record<string, unknown>> {
    const inst = (instance ?? this.config.evolutionInstance).trim();
    if (!this.isLiveConfigured) {
      return {
        mode: "sandbox",
        instance: inst,
        state: this.instanceStates.get(inst) ?? "open",
        disclaimer: EVOLUTION_DISCLAIMER,
      };
    }

    const res = await this.callEvolutionApi(
      "GET",
      `/instance/connectionState/${encodeURIComponent(inst)}`
    );
    const instObj = res.instance as Record<string, unknown> | undefined;
    const state = String(instObj?.state ?? res.state ?? "unknown");
    this.instanceStates.set(inst, state);
    return {
      mode: "live",
      instance: inst,
      state,
      raw: res,
      disclaimer: EVOLUTION_DISCLAIMER,
    };
  }

  /**
   * Verifies if phone numbers exist on WhatsApp via `POST /chat/whatsappNumbers/{instance}`
   * (essential in Brazil to resolve 8-digit vs 9-digit mobile JIDs before messaging).
   */
  async checkWhatsAppNumbers(
    numbers: string[],
    instance?: string
  ): Promise<Record<string, unknown>> {
    const inst = (instance ?? this.config.evolutionInstance).trim();
    const normalized = numbers
      .map((n) => normalizeBrazilPhone(n, this.config.evolutionDefaultCountryCode))
      .filter((n) => n.length > 0);

    if (!this.isLiveConfigured) {
      return {
        mode: "sandbox",
        instance: inst,
        results: normalized.map((num) => ({
          exists: num.length >= 12,
          jid: `${num}@s.whatsapp.net`,
          number: num,
        })),
        disclaimer: EVOLUTION_DISCLAIMER,
      };
    }

    const res = await this.callEvolutionApi(
      "POST",
      `/chat/whatsappNumbers/${encodeURIComponent(inst)}`,
      JSON.stringify({ numbers: normalized })
    );

    return {
      mode: "live",
      instance: inst,
      results: Array.isArray(res) ? res : res.results ?? res,
      disclaimer: EVOLUTION_DISCLAIMER,
    };
  }

  /**
   * Configures Evolution API v2 instance webhook (`POST /webhook/set/{instance}`)
   * pointing to ERP Sidecar with optional security token header.
   */
  async configureWebhook(params: {
    webhookUrl: string;
    instance?: string;
    events?: string[];
    byEvents?: boolean;
    base64?: boolean;
  }): Promise<Record<string, unknown>> {
    const inst = (params.instance ?? this.config.evolutionInstance).trim();
    const headers: Record<string, string> = {};
    if (this.config.evolutionWebhookToken) {
      headers["x-evolution-webhook-token"] = this.config.evolutionWebhookToken;
    }

    const payload = {
      webhook: {
        enabled: true,
        url: params.webhookUrl,
        byEvents: params.byEvents === true,
        base64: params.base64 === true,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        events: params.events ?? [
          "MESSAGES_UPSERT",
          "MESSAGES_UPDATE",
          "CONNECTION_UPDATE",
          "QRCODE_UPDATED",
        ],
      },
    };

    if (!this.isLiveConfigured) {
      return {
        mode: "sandbox",
        instance: inst,
        configured: true,
        payload,
        disclaimer: EVOLUTION_DISCLAIMER,
      };
    }

    const res = await this.callEvolutionApi(
      "POST",
      `/webhook/set/${encodeURIComponent(inst)}`,
      JSON.stringify(payload)
    );
    return {
      mode: "live",
      instance: inst,
      configured: true,
      response: res,
      disclaimer: EVOLUTION_DISCLAIMER,
    };
  }

  /**
   * Sends a WhatsApp text message via Evolution API v2 (`POST /message/sendText/{instance}`)
   * with Brazilian number normalization, anti-ban pacing delay, and SQL persistence.
   */
  async sendText(input: EvolutionSendTextInput): Promise<Record<string, unknown>> {
    const tenantId = input.tenantId ?? "default";
    const inst = (input.instance ?? this.config.evolutionInstance).trim();
    const phone = normalizeBrazilPhone(input.number, this.config.evolutionDefaultCountryCode);
    const text = input.text.trim();

    if (!phone) {
      throw new Error("Invalid or empty destination WhatsApp phone number.");
    }
    if (!text) {
      throw new Error("WhatsApp message text cannot be empty.");
    }

    const delay = input.delay ?? this.config.evolutionMinDelayMs;
    const body: Record<string, unknown> = {
      number: phone,
      text,
      delay,
      linkPreview: input.linkPreview ?? true,
    };
    if (input.quotedMessageId) {
      body.quoted = { key: { id: input.quotedMessageId } };
    }

    return this.enqueueOutbound(async () => {
      let msgId = `evo-sbx-${crypto.randomBytes(8).toString("hex")}`;
      let apiResponse: Record<string, unknown>;

      if (!this.isLiveConfigured) {
        apiResponse = {
          key: {
            remoteJid: `${phone}@s.whatsapp.net`,
            fromMe: true,
            id: msgId,
          },
          status: "PENDING",
          message: { extendedTextMessage: { text } },
          messageTimestamp: Math.floor(Date.now() / 1000),
        };
      } else {
        apiResponse = await this.callEvolutionApi(
          "POST",
          `/message/sendText/${encodeURIComponent(inst)}`,
          JSON.stringify(body)
        );
        const keyObj = apiResponse.key as Record<string, unknown> | undefined;
        if (keyObj?.id) msgId = String(keyObj.id);
      }

      const record: WhatsAppMessageRecord = {
        tenantId,
        id: msgId,
        instanceName: inst,
        direction: "outbound",
        remoteJid: `${phone}@s.whatsapp.net`,
        phone,
        eventType: input.eventType ?? "send.text",
        orderNumber: input.orderNumber ?? "",
        messageText: text,
        status: "sent",
        rawJson: JSON.stringify(apiResponse),
        createdAt: Date.now(),
      };
      await this.store.insertWhatsAppMessage(record);

      return {
        mode: this.isLiveConfigured ? "live" : "sandbox",
        instance: inst,
        messageId: msgId,
        phone,
        delayMs: delay,
        status: "sent",
        message: record,
        disclaimer: EVOLUTION_DISCLAIMER,
      };
    });
  }

  /**
   * Sends media (image, PDF DANFE/DANFSe document, video, audio) via `POST /message/sendMedia/{instance}`.
   */
  async sendMedia(input: EvolutionSendMediaInput): Promise<Record<string, unknown>> {
    const tenantId = input.tenantId ?? "default";
    const inst = (input.instance ?? this.config.evolutionInstance).trim();
    const phone = normalizeBrazilPhone(input.number, this.config.evolutionDefaultCountryCode);
    if (!phone) {
      throw new Error("Invalid or empty destination WhatsApp phone number.");
    }
    if (!input.media?.trim()) {
      throw new Error("Required 'media' (URL or base64 string).");
    }

    const delay = input.delay ?? this.config.evolutionMinDelayMs;
    const body = {
      number: phone,
      mediatype: input.mediatype,
      mimetype: input.mimetype,
      caption: input.caption ?? "",
      media: input.media,
      ...(input.fileName ? { fileName: input.fileName } : {}),
      delay,
    };

    return this.enqueueOutbound(async () => {
      let msgId = `evo-media-${crypto.randomBytes(8).toString("hex")}`;
      let apiResponse: Record<string, unknown>;

      if (!this.isLiveConfigured) {
        apiResponse = {
          key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: true, id: msgId },
          status: "PENDING",
          mediatype: input.mediatype,
          fileName: input.fileName ?? "",
        };
      } else {
        apiResponse = await this.callEvolutionApi(
          "POST",
          `/message/sendMedia/${encodeURIComponent(inst)}`,
          JSON.stringify(body)
        );
        const keyObj = apiResponse.key as Record<string, unknown> | undefined;
        if (keyObj?.id) msgId = String(keyObj.id);
      }

      const record: WhatsAppMessageRecord = {
        tenantId,
        id: msgId,
        instanceName: inst,
        direction: "outbound",
        remoteJid: `${phone}@s.whatsapp.net`,
        phone,
        eventType: `send.${input.mediatype}`,
        orderNumber: input.orderNumber ?? "",
        messageText: input.caption || `[${input.mediatype}] ${input.fileName ?? input.media}`,
        status: "sent",
        rawJson: JSON.stringify(apiResponse),
        createdAt: Date.now(),
      };
      await this.store.insertWhatsAppMessage(record);

      return {
        mode: this.isLiveConfigured ? "live" : "sandbox",
        instance: inst,
        messageId: msgId,
        phone,
        mediatype: input.mediatype,
        status: "sent",
        disclaimer: EVOLUTION_DISCLAIMER,
      };
    });
  }

  /**
   * Sends a proactive, deduplicated WhatsApp order-status, tracking & NF-e notification
   * directly from the local Bling/Olist SQL mirror (0 ERP API calls!).
   */
  async notifyOrderUpdate(params: {
    tenantId?: string;
    orderNumber: string;
    phone?: string;
    eventType?: string;
    force?: boolean;
    customNote?: string;
    sendDanfeLink?: boolean;
  }): Promise<Record<string, unknown>> {
    const tenantId = params.tenantId ?? "default";
    const orderNumber = String(params.orderNumber).trim();
    const eventType = (params.eventType ?? "order.status_update").trim();

    const orders = await this.assist.lookupOrderStatus(tenantId, { numero: orderNumber });
    if (orders.length === 0) {
      throw new Error(
        `Order #${orderNumber} not found in local ERP mirror. Run POST /_sidecar/sync/run first.`
      );
    }
    const order = orders[0]!;

    if (!params.force) {
      const alreadySent = await this.store.hasSentOrderNotification(
        tenantId,
        orderNumber,
        eventType
      );
      if (alreadySent) {
        return {
          mode: this.isLiveConfigured ? "live" : "sandbox",
          orderNumber,
          eventType,
          skippedDuplicate: true,
          reason: "Notification already sent for this order and eventType (pass force=true to resend).",
          disclaimer: EVOLUTION_DISCLAIMER,
        };
      }
    }

    let destinationPhone = params.phone?.trim() ?? "";
    if (!destinationPhone) {
      destinationPhone = await this.resolveCustomerPhoneForOrder(tenantId, orderNumber);
    }
    if (!destinationPhone) {
      throw new Error(
        `No customer phone found in sync_contacts for order #${orderNumber}. Provide 'phone' explicitly.`
      );
    }

    const lines = [
      `Ola, ${order.customerName}! Atualizacao do seu pedido *#${order.orderNumber}*:`,
      `Status: *${order.status}*`,
      `Valor: R$ ${order.total.toFixed(2).replace(".", ",")}`,
    ];
    if (order.trackingCode) {
      lines.push(`Codigo de rastreio: *${order.trackingCode}*`);
    }
    if (order.invoice.number) {
      lines.push(`NF-e: *${order.invoice.number}*`);
    }
    if (params.sendDanfeLink !== false && order.invoice.danfeUrl) {
      lines.push(`DANFE: ${order.invoice.danfeUrl}`);
    }
    if (params.customNote?.trim()) {
      lines.push(params.customNote.trim());
    }

    const sent = await this.sendText({
      tenantId,
      number: destinationPhone,
      text: lines.join("\n"),
      eventType,
      orderNumber,
    });

    return {
      ...sent,
      orderNumber,
      eventType,
      skippedDuplicate: false,
    };
  }

  /**
   * Generates an idempotent Mercado Pago PIX payment (linked to an ERP order) and
   * delivers the PIX Copia e Cola code directly to the customer's WhatsApp via Evolution API.
   */
  async sendPixCharge(params: {
    tenantId?: string;
    orderNumber?: string;
    phone?: string;
    transactionAmount: number;
    payerEmail: string;
    payerDocument?: string;
    description?: string;
    idempotencyKey?: string;
  }): Promise<Record<string, unknown>> {
    if (!this.mercadoPago) {
      throw new Error("MercadoPagoService is not wired to EvolutionApiService.");
    }
    const tenantId = params.tenantId ?? "default";
    let destinationPhone = params.phone?.trim() ?? "";
    if (!destinationPhone && params.orderNumber) {
      destinationPhone = await this.resolveCustomerPhoneForOrder(tenantId, params.orderNumber);
    }
    if (!destinationPhone) {
      throw new Error("Provide 'phone' or an 'orderNumber' whose customer has a phone in sync_contacts.");
    }

    const pixRes = await this.mercadoPago.createPixPayment({
      tenantId,
      transactionAmount: params.transactionAmount,
      description:
        params.description ??
        (params.orderNumber ? `Pedido #${params.orderNumber}` : "Cobranca PIX"),
      externalReference: params.orderNumber,
      payerEmail: params.payerEmail,
      payerDocument: params.payerDocument,
      idempotencyKey: params.idempotencyKey,
    });

    const payment = (pixRes.payment ?? {}) as Record<string, unknown>;
    const poi = payment.point_of_interaction as Record<string, unknown> | undefined;
    const txData = poi?.transaction_data as Record<string, unknown> | undefined;
    const qrCode = String(txData?.qr_code ?? "");

    const msgLines = [
      `Ola! Segue o codigo *PIX Copia e Cola*${params.orderNumber ? ` do pedido *#${params.orderNumber}*` : ""}:`,
      `Valor: *R$ ${params.transactionAmount.toFixed(2).replace(".", ",")}*`,
      "",
      qrCode || "(QR Code disponivel no link de pagamento)",
      "",
      "Assim que o pagamento for confirmado, voce recebera a atualizacao por aqui.",
    ];

    const sent = await this.sendText({
      tenantId,
      number: destinationPhone,
      text: msgLines.join("\n"),
      eventType: "pix.charge",
      orderNumber: params.orderNumber ?? "",
      linkPreview: false,
    });

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      paymentId: payment.id,
      qrCode,
      whatsapp: sent,
      disclaimer: EVOLUTION_DISCLAIMER,
    };
  }

  /**
   * Sends an operational alert (e.g. Mercado Livre OVERSELL_RISK or critical low stock)
   * to the configured owner/ops WhatsApp number (`EVOLUTION_ALERT_NUMBER`).
   */
  async sendOpsAlert(params: {
    tenantId?: string;
    title: string;
    body: string;
    phone?: string;
  }): Promise<Record<string, unknown>> {
    const dest = (params.phone ?? this.config.evolutionAlertNumber ?? "").trim();
    if (!dest) {
      throw new Error("No destination phone provided and EVOLUTION_ALERT_NUMBER is not set.");
    }
    return this.sendText({
      tenantId: params.tenantId ?? "default",
      number: dest,
      text: `*[ERP Sidecar Alerta] ${params.title}*\n${params.body}`,
      eventType: "alert.ops",
    });
  }

  /**
   * Processes incoming Evolution API v2 webhooks (`MESSAGES_UPSERT`, `CONNECTION_UPDATE`, etc.):
   * - Validates optional custom header/query token (`EVOLUTION_WEBHOOK_TOKEN`)
   * - Resolves WhatsApp `@lid` -> `remoteJidAlt` safely
   * - Blocks `fromMe`, group (`@g.us`), and broadcast loops
   * - Deduplicates by `data.key.id`
   * - Optionally auto-replies to customer order-status / stock queries from local ERP mirror (0 ERP API calls!)
   */
  async ingestWebhook(input: EvolutionWebhookIngestInput): Promise<{
    accepted: boolean;
    event: string;
    instance: string;
    deduplicated: boolean;
    ignoredReason?: string;
    resolvedFromLid?: boolean;
    phone?: string;
    autoReplied: boolean;
    replyText?: string;
  }> {
    this.metrics.inc("webhooksReceived");
    const tenantId = input.tenantId ?? "default";

    if (this.config.evolutionWebhookToken) {
      const provided = (input.tokenHeaderOrQuery ?? "").trim();
      if (!provided || !timingSafeStringEqual(provided, this.config.evolutionWebhookToken)) {
        this.metrics.inc("webhooksRejectedSignature");
        throw new EvolutionWebhookAuthError(
          "Missing or invalid Evolution webhook token (X-Evolution-Webhook-Token, Authorization Bearer, or ?token=)."
        );
      }
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(input.rawBody) as Record<string, unknown>;
    } catch {
      throw new Error("Evolution webhook body is not valid JSON.");
    }

    const rawEvent = String(payload.event ?? "").trim().toLowerCase().replace(/_/g, ".");
    const instance = String(payload.instance ?? this.config.evolutionInstance).trim();
    const data = (payload.data ?? {}) as Record<string, unknown>;

    if (rawEvent === "connection.update") {
      const state = String(data.state ?? data.status ?? "unknown");
      this.instanceStates.set(instance, state);
      return {
        accepted: true,
        event: "connection.update",
        instance,
        deduplicated: false,
        autoReplied: false,
      };
    }

    if (rawEvent !== "messages.upsert") {
      return {
        accepted: true,
        event: rawEvent || "unknown",
        instance,
        deduplicated: false,
        autoReplied: false,
      };
    }

    const key = (data.key ?? {}) as {
      id?: string;
      fromMe?: boolean;
      remoteJid?: string;
      remoteJidAlt?: string;
    };

    if (key.fromMe === true) {
      return {
        accepted: true,
        event: "messages.upsert",
        instance,
        deduplicated: false,
        ignoredReason: "from_me",
        autoReplied: false,
      };
    }

    const resolved = resolveEvolutionRemoteJid(key);
    if (resolved.isGroup) {
      return {
        accepted: true,
        event: "messages.upsert",
        instance,
        deduplicated: false,
        ignoredReason: "group_message",
        autoReplied: false,
      };
    }
    if (resolved.isBroadcast) {
      return {
        accepted: true,
        event: "messages.upsert",
        instance,
        deduplicated: false,
        ignoredReason: "broadcast",
        autoReplied: false,
      };
    }

    const msgId = String(key.id ?? `evo-in-${crypto.randomBytes(8).toString("hex")}`);
    const isNew = await this.store.recordWebhookEventIfNew({
      eventId: `evo-${msgId}`,
      tenantId,
      event: "evolution.messages.upsert",
      companyId: instance,
      payloadJson: input.rawBody,
      receivedAt: Date.now(),
    });

    if (!isNew) {
      this.metrics.inc("webhooksDeduplicated");
      return {
        accepted: true,
        event: "messages.upsert",
        instance,
        deduplicated: true,
        resolvedFromLid: resolved.resolvedFromLid,
        phone: resolved.phone,
        autoReplied: false,
      };
    }

    const text = extractEvolutionMessageText(
      data.message as Record<string, unknown> | undefined
    );

    await this.store.insertWhatsAppMessage({
      tenantId,
      id: msgId,
      instanceName: instance,
      direction: "inbound",
      remoteJid: resolved.jid,
      phone: resolved.phone,
      eventType: "messages.upsert",
      orderNumber: "",
      messageText: text,
      status: "received",
      rawJson: input.rawBody,
      createdAt: Date.now(),
    });

    let autoReplied = false;
    let replyText: string | undefined;

    if (this.config.evolutionAutoReplyAssist && text && resolved.phone) {
      const reply = await this.buildAutoReplyFromErpMirror(tenantId, text);
      if (reply) {
        await this.sendText({
          tenantId,
          instance,
          number: resolved.phone,
          text: reply.text,
          quotedMessageId: msgId,
          eventType: "assist.autoreply",
          orderNumber: reply.orderNumber ?? "",
        });
        autoReplied = true;
        replyText = reply.text;
      }
    }

    return {
      accepted: true,
      event: "messages.upsert",
      instance,
      deduplicated: false,
      resolvedFromLid: resolved.resolvedFromLid,
      phone: resolved.phone,
      autoReplied,
      replyText,
    };
  }

  /**
   * Builds a realistic Evolution API v2 `messages.upsert` payload (including `@lid` + `remoteJidAlt`)
   * for local sandbox simulation and automated tests.
   */
  createSandboxInboundWebhook(params: {
    phone?: string;
    text?: string;
    useLid?: boolean;
    messageId?: string;
    pushName?: string;
  } = {}): string {
    const phone = normalizeBrazilPhone(
      params.phone ?? "5511999990001",
      this.config.evolutionDefaultCountryCode
    );
    const stdJid = `${phone}@s.whatsapp.net`;
    const useLid = params.useLid !== false;
    const key = useLid
      ? {
          remoteJid: `4252168646732@lid`,
          remoteJidAlt: stdJid,
          fromMe: false,
          id: params.messageId ?? `3EB0${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
        }
      : {
          remoteJid: stdJid,
          fromMe: false,
          id: params.messageId ?? `3EB0${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
        };

    return JSON.stringify({
      event: "messages.upsert",
      instance: this.config.evolutionInstance,
      data: {
        key,
        pushName: params.pushName ?? "Maria Silva",
        message: {
          conversation: params.text ?? "Ola! Qual o status do pedido 10042?",
        },
        messageType: "conversation",
        messageTimestamp: Math.floor(Date.now() / 1000),
      },
      date_time: new Date().toISOString(),
    });
  }

  // --- Internal Helpers ---

  private async resolveCustomerPhoneForOrder(
    tenantId: string,
    orderNumber: string
  ): Promise<string> {
    const rawOrders = await this.store.searchOrders(tenantId, {
      numero: orderNumber,
      limit: 1,
    });
    const row = rawOrders[0];
    if (!row) return "";

    const doc = String(row.contato_documento ?? "");
    const contact = await this.store.findContactByIdOrDocument(tenantId, {
      documento: doc,
    });
    if (contact?.telefone) {
      return normalizeBrazilPhone(contact.telefone, this.config.evolutionDefaultCountryCode);
    }
    return "";
  }

  private async buildAutoReplyFromErpMirror(
    tenantId: string,
    incomingText: string
  ): Promise<{ text: string; orderNumber?: string } | null> {
    const lower = incomingText.toLowerCase();

    // 1. Order number intent: "pedido 10042", "rastreio #50021", "status 10042"
    const orderMatch = incomingText.match(
      /(?:pedido|rastreio|status|nota|nf-?e)\s{0,4}#?\s{0,4}([0-9]{3,10})|#\s{0,4}([0-9]{3,10})/i
    );
    const matchedOrderNumber = orderMatch?.[1] ?? orderMatch?.[2];
    if (matchedOrderNumber) {
      const numero = matchedOrderNumber;
      const found = await this.assist.lookupOrderStatus(tenantId, { numero });
      if (found.length > 0) {
        return {
          text: found.map((o) => o.friendlySummaryPtBr).join("\n"),
          orderNumber: numero,
        };
      }
      return {
        text: `Nao encontrei o pedido #${numero} no momento. Confira o numero ou informe seu CPF/CNPJ.`,
      };
    }

    // 2. CPF (11 digits) or CNPJ (14 digits) lookup
    const docMatch = incomingText.match(
      /\b(\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})\b/
    );
    if (docMatch?.[1]) {
      const found = await this.assist.lookupOrderStatus(tenantId, {
        documento: docMatch[1],
      });
      if (found.length > 0) {
        return {
          text: found.slice(0, 3).map((o) => o.friendlySummaryPtBr).join("\n\n"),
          orderNumber: found[0]?.orderNumber,
        };
      }
    }

    // 3. Product stock / price lookup: "estoque cafeteira", "preco moedor"
    const stockMatch = lower.match(/(?:estoque|pre[cç]o|tem|disponivel)\s+([a-z0-9\-\s]{3,40})/i);
    if (stockMatch?.[1]) {
      let term = stockMatch[1].trim();
      while (term.length > 0 && "?!.,".includes(term[term.length - 1]!)) {
        term = term.slice(0, -1);
      }
      const products = await this.assist.lookupProductStock(tenantId, term, 3);
      if (products.length > 0) {
        const lines = products.map(
          (p) =>
            `*${p.name}* (${p.sku}): R$ ${p.price.toFixed(2).replace(".", ",")} — ${
              p.inStock ? `${p.availableStock} un. em estoque` : "indisponivel no momento"
            }`
        );
        return { text: lines.join("\n") };
      }
    }

    return null;
  }

  private enqueueOutbound<T>(task: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.isLiveConfigured && this.config.evolutionMinDelayMs > 0) {
        const elapsed = Date.now() - this.lastOutboundAt;
        const waitMs = this.config.evolutionMinDelayMs - elapsed;
        if (waitMs > 0 && this.lastOutboundAt > 0) {
          await sleep(waitMs);
        }
      }
      try {
        return await task();
      } finally {
        this.lastOutboundAt = Date.now();
      }
    };

    const resultPromise = this.outboundChain.then(run, run);
    this.outboundChain = resultPromise.then(
      () => undefined,
      () => undefined
    );
    return resultPromise;
  }

  private async callEvolutionApi(
    method: string,
    path: string,
    body?: string
  ): Promise<Record<string, unknown>> {
    const base = stripTrailingSlashes(this.config.evolutionBaseUrl!);
    const url = `${base}${path}`;
    const headers: Record<string, string> = {
      apikey: this.config.evolutionApiKey!,
      Accept: "application/json",
    };
    if (body) headers["Content-Type"] = "application/json";

    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = await this.fetcher(url, { method, headers, body });
      if ((res.status === 429 || res.status === 503) && attempt < 3) {
        this.metrics.inc("proxy429Retries");
        const retryAfter = Number(res.headers.get("retry-after"));
        const delayMs =
          !Number.isNaN(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 10_000)
            : 400 * 2 ** (attempt - 1);
        await sleep(delayMs);
        continue;
      }

      const text = await res.text();
      if (!res.ok) {
        throw new Error(
          `Evolution API ${method} ${path} failed (HTTP ${res.status}): ${text.slice(0, 350)}`
        );
      }
      return (text ? JSON.parse(text) : {}) as Record<string, unknown>;
    }

    throw new Error(`Evolution API ${method} ${path} exceeded retry limit.`);
  }
}

export class EvolutionWebhookAuthError extends Error {
  readonly status = 401;
  constructor(message: string) {
    super(message);
    this.name = "EvolutionWebhookAuthError";
  }
}
