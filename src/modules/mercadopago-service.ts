import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import type { MetricsRegistry } from "../core/metrics.js";
import { sleep } from "../core/rate-limiter.js";
import { stripTrailingSlashes } from "../core/url-utils.js";
import {
  signMercadoPagoWebhook,
  verifyMercadoPagoWebhookSignature,
} from "../storage/crypto.js";
import type { StorageAdapter, SyncedPayment } from "../storage/types.js";

export interface MpFetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type MpFetcher = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }
) => Promise<MpFetchResponse>;

export interface CreatePixInput {
  tenantId?: string;
  transactionAmount: number;
  description: string;
  externalReference?: string; // ERP order number for automatic reconciliation!
  payerEmail: string;
  payerDocument?: string;
  payerDocumentType?: "CPF" | "CNPJ";
  idempotencyKey?: string;
}

export interface CreateCheckoutPreferenceInput {
  tenantId?: string;
  externalReference?: string;
  items: Array<{
    title: string;
    quantity: number;
    unitPrice: number;
    currencyId?: string;
  }>;
  payerEmail?: string;
  notificationUrl?: string;
  backUrls?: { success?: string; failure?: string; pending?: string };
}

export interface MpWebhookIngestInput {
  tenantId?: string;
  xSignature: string | undefined;
  xRequestId: string | undefined;
  queryDataId: string | undefined;
  rawBody: string;
}

const MP_DISCLAIMER =
  "Integracao independente, open source (MIT) e NAO OFICIAL com a API do Mercado Pago. " +
  "Mercado Pago (https://www.mercadopago.com.br/) e marca da Mercado Pago Instituicao de Pagamento Ltda. " +
  "(CNPJ 10.573.521/0001-91). Sem vinculo, patrocinio ou direitos sobre a marca.";

/**
 * Mercado Pago Payments, PIX, Checkout Pro, Refunds, Verified Webhooks & ERP Reconciliation.
 *
 * Official docs studied: https://www.mercadopago.com.br/developers/pt
 * - Verifies `x-signature` (`ts=...,v1=...`) against exact manifest `id:<lowercase_data.id>;request-id:<x-request-id>;ts:<ts>;`
 * - Always attaches `X-Idempotency-Key` (UUID v4 or caller-provided) on POST payment/refund calls
 * - Respects HTTP 429 `Retry-After` backoff
 * - Mirrors payments into `sync_payments` and reconciles automatically with Bling/Olist orders via `vw_payment_reconciliation`
 */
export class MercadoPagoService {
  private readonly fetcher: MpFetcher;
  private readonly sandboxPayments = new Map<string, Record<string, unknown>>();
  private readonly sandboxIdempotency = new Map<string, Record<string, unknown>>();
  private nextSandboxPaymentId = 1390000100;

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    private readonly metrics: MetricsRegistry,
    fetcher?: MpFetcher
  ) {
    this.fetcher = fetcher ?? ((url, init) => fetch(url, init));
    this.seedSandboxPayments();
  }

  get isLiveConfigured(): boolean {
    return Boolean(this.config.mercadoPagoAccessToken);
  }

  private seedSandboxPayments(): void {
    const todayIso = new Date().toISOString();
    const seeds: Array<Record<string, unknown>> = [
      {
        id: 1390000001,
        external_reference: "10042", // Matches Bling sandbox order #10042 (R$ 839.40)
        status: "approved",
        status_detail: "accredited",
        payment_method_id: "pix",
        payment_type_id: "bank_transfer",
        transaction_amount: 839.4,
        transaction_details: { net_received_amount: 831.09 },
        fee_details: [{ type: "mercadopago_fee", amount: 8.31 }],
        currency_id: "BRL",
        payer: {
          email: "maria.silva@example.com",
          identification: { type: "CPF", number: "12345678901" },
        },
        date_approved: todayIso,
      },
      {
        id: 1390000002,
        external_reference: "10043", // Matches Bling sandbox order #10043 (R$ 249.50)
        status: "pending",
        status_detail: "pending_waiting_transfer",
        payment_method_id: "pix",
        payment_type_id: "bank_transfer",
        transaction_amount: 249.5,
        transaction_details: { net_received_amount: 0 },
        fee_details: [],
        currency_id: "BRL",
        payer: {
          email: "joao.pereira@example.com",
          identification: { type: "CPF", number: "98765432100" },
        },
        date_approved: null,
      },
      {
        id: 1390000003,
        external_reference: "50021", // Matches Olist sandbox order #50021 (R$ 284.40)
        status: "approved",
        status_detail: "accredited",
        payment_method_id: "pix",
        payment_type_id: "bank_transfer",
        transaction_amount: 284.4,
        transaction_details: { net_received_amount: 281.58 },
        fee_details: [{ type: "mercadopago_fee", amount: 2.82 }],
        currency_id: "BRL",
        payer: {
          email: "ana.costa@example.com",
          identification: { type: "CNPJ", number: "11222333000181" },
        },
        date_approved: todayIso,
      },
    ];

    for (const p of seeds) {
      this.sandboxPayments.set(String(p.id), p);
    }
  }

  getStatus(): Record<string, unknown> {
    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      baseUrl: this.config.mercadoPagoBaseUrl,
      webhookSignatureVerification: "x-signature HMAC-SHA256 (manifest id;request-id;ts;)",
      idempotencyHeader: "X-Idempotency-Key (auto UUID v4 on POST)",
      disclaimer: MP_DISCLAIMER,
    };
  }

  /**
   * Creates a server-side PIX payment via `POST /v1/payments` with mandatory `X-Idempotency-Key`,
   * immediately mirroring the payment in `sync_payments` for ERP order reconciliation.
   */
  async createPixPayment(input: CreatePixInput): Promise<Record<string, unknown>> {
    const tenantId = input.tenantId ?? "default";
    const idempotencyKey =
      input.idempotencyKey?.trim() || crypto.randomUUID();
    const cleanDoc = (input.payerDocument ?? "").replace(/\D/g, "");
    const docType =
      input.payerDocumentType ?? (cleanDoc.length === 14 ? "CNPJ" : "CPF");

    const payload: Record<string, unknown> = {
      transaction_amount: Number(input.transactionAmount.toFixed(2)),
      description: input.description,
      payment_method_id: "pix",
      external_reference: input.externalReference ?? "",
      payer: {
        email: input.payerEmail,
        ...(cleanDoc
          ? { identification: { type: docType, number: cleanDoc } }
          : {}),
      },
    };

    if (!this.isLiveConfigured) {
      const existing = this.sandboxIdempotency.get(idempotencyKey);
      if (existing) {
        return {
          mode: "sandbox",
          idempotencyKey,
          idempotentReplay: true,
          payment: existing,
          disclaimer: MP_DISCLAIMER,
        };
      }

      const id = ++this.nextSandboxPaymentId;
      const qrCode = `00020126580014br.gov.bcb.pix0136erp-sidecar-sandbox-${id}5204000053039865406${input.transactionAmount.toFixed(2)}5802BR5911ERP SIDECAR6009SAO PAULO6304ABCD`;
      const created: Record<string, unknown> = {
        id,
        status: "pending",
        status_detail: "pending_waiting_transfer",
        payment_method_id: "pix",
        payment_type_id: "bank_transfer",
        transaction_amount: Number(input.transactionAmount.toFixed(2)),
        transaction_details: { net_received_amount: 0 },
        fee_details: [],
        currency_id: "BRL",
        external_reference: input.externalReference ?? "",
        description: input.description,
        payer: payload.payer,
        point_of_interaction: {
          type: "PIX",
          transaction_data: {
            qr_code: qrCode,
            qr_code_base64: Buffer.from(`SANDBOX-QR-${id}`).toString("base64"),
            ticket_url: `https://sandbox.mercadopago.com.br/payments/${id}/ticket`,
          },
        },
        date_created: new Date().toISOString(),
        date_approved: null,
      };

      this.sandboxPayments.set(String(id), created);
      this.sandboxIdempotency.set(idempotencyKey, created);
      await this.persistPayment(tenantId, created);

      return {
        mode: "sandbox",
        idempotencyKey,
        idempotentReplay: false,
        payment: created,
        disclaimer: MP_DISCLAIMER,
      };
    }

    const res = await this.callMercadoPagoApi("POST", "/v1/payments", {
      body: JSON.stringify(payload),
      idempotencyKey,
    });
    await this.persistPayment(tenantId, res);

    return {
      mode: "live",
      idempotencyKey,
      idempotentReplay: false,
      payment: res,
      disclaimer: MP_DISCLAIMER,
    };
  }

  /**
   * Creates a Checkout Pro preference (`POST /checkout/preferences`) returning `init_point`.
   */
  async createCheckoutPreference(
    input: CreateCheckoutPreferenceInput
  ): Promise<Record<string, unknown>> {
    const payload = {
      external_reference: input.externalReference ?? "",
      items: input.items.map((it) => ({
        title: it.title,
        quantity: it.quantity,
        unit_price: Number(it.unitPrice.toFixed(2)),
        currency_id: it.currencyId ?? "BRL",
      })),
      ...(input.payerEmail ? { payer: { email: input.payerEmail } } : {}),
      ...(input.notificationUrl ? { notification_url: input.notificationUrl } : {}),
      ...(input.backUrls ? { back_urls: input.backUrls } : {}),
    };

    if (!this.isLiveConfigured) {
      const prefId = `sbx-pref-${crypto.randomBytes(6).toString("hex")}`;
      return {
        mode: "sandbox",
        preference: {
          id: prefId,
          external_reference: payload.external_reference,
          init_point: `https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=${prefId}`,
          sandbox_init_point: `https://sandbox.mercadopago.com.br/checkout/v1/redirect?pref_id=${prefId}`,
          items: payload.items,
        },
        disclaimer: MP_DISCLAIMER,
      };
    }

    const pref = await this.callMercadoPagoApi("POST", "/checkout/preferences", {
      body: JSON.stringify(payload),
    });
    return {
      mode: "live",
      preference: pref,
      disclaimer: MP_DISCLAIMER,
    };
  }

  /**
   * Fetches full payment details via `GET /v1/payments/{id}` and updates local `sync_payments`.
   */
  async fetchAndSyncPayment(
    tenantId: string,
    paymentId: string
  ): Promise<SyncedPayment | null> {
    if (!this.isLiveConfigured) {
      const found = this.sandboxPayments.get(String(paymentId));
      if (!found) return null;
      return this.persistPayment(tenantId, found);
    }

    const raw = await this.callMercadoPagoApi(
      "GET",
      `/v1/payments/${encodeURIComponent(paymentId)}`
    );
    return this.persistPayment(tenantId, raw);
  }

  /**
   * Refunds a payment (full or partial) via `POST /v1/payments/{id}/refunds` with `X-Idempotency-Key`.
   */
  async refundPayment(params: {
    tenantId?: string;
    paymentId: string;
    amount?: number;
    idempotencyKey?: string;
  }): Promise<Record<string, unknown>> {
    const tenantId = params.tenantId ?? "default";
    const idempotencyKey = params.idempotencyKey?.trim() || crypto.randomUUID();

    if (!this.isLiveConfigured) {
      const found = this.sandboxPayments.get(String(params.paymentId));
      if (!found) {
        throw new Error(`Payment #${params.paymentId} not found in Mercado Pago sandbox.`);
      }
      found.status = "refunded";
      found.status_detail = "refunded";
      await this.persistPayment(tenantId, found);
      return {
        mode: "sandbox",
        idempotencyKey,
        refund: {
          id: Math.floor(Math.random() * 1_000_000),
          payment_id: Number(params.paymentId) || params.paymentId,
          amount: params.amount ?? Number(found.transaction_amount ?? 0),
          status: "approved",
        },
        disclaimer: MP_DISCLAIMER,
      };
    }

    const body =
      params.amount !== undefined ? JSON.stringify({ amount: params.amount }) : undefined;
    const refund = await this.callMercadoPagoApi(
      "POST",
      `/v1/payments/${encodeURIComponent(params.paymentId)}/refunds`,
      { body, idempotencyKey }
    );
    await this.fetchAndSyncPayment(tenantId, params.paymentId);
    return {
      mode: "live",
      idempotencyKey,
      refund,
      disclaimer: MP_DISCLAIMER,
    };
  }

  /**
   * Syncs recent payments from Mercado Pago (`GET /v1/payments/search`) or sandbox into `sync_payments`.
   */
  async syncPayments(tenantId = "default", limit = 50): Promise<{
    mode: "live" | "sandbox";
    syncedCount: number;
  }> {
    if (!this.isLiveConfigured) {
      let count = 0;
      for (const p of this.sandboxPayments.values()) {
        await this.persistPayment(tenantId, p);
        count += 1;
      }
      return { mode: "sandbox", syncedCount: count };
    }

    const res = await this.callMercadoPagoApi(
      "GET",
      `/v1/payments/search?sort=date_created&criteria=desc&limit=${Math.min(limit, 100)}`
    );
    const list = Array.isArray(res.results)
      ? (res.results as Array<Record<string, unknown>>)
      : [];
    for (const item of list) {
      await this.persistPayment(tenantId, item);
    }
    return { mode: "live", syncedCount: list.length };
  }

  /**
   * Verifies Mercado Pago `x-signature` HMAC manifest, deduplicates, and hydrates payment into `sync_payments`
   * so ERP reconciliation (`vw_payment_reconciliation`) updates in real time.
   */
  async ingestWebhook(input: MpWebhookIngestInput): Promise<{
    accepted: boolean;
    deduplicated: boolean;
    dataId: string;
    action: string;
    syncedPayment: SyncedPayment | null;
  }> {
    this.metrics.inc("webhooksReceived");
    const tenantId = input.tenantId ?? "default";

    let bodyObj: Record<string, unknown> = {};
    if (input.rawBody.trim()) {
      try {
        bodyObj = JSON.parse(input.rawBody) as Record<string, unknown>;
      } catch {
        throw new Error("Mercado Pago webhook body is not valid JSON.");
      }
    }

    const bodyData = bodyObj.data as Record<string, unknown> | undefined;
    const dataId = String(input.queryDataId ?? bodyData?.id ?? "").trim();

    const check = verifyMercadoPagoWebhookSignature({
      xSignature: input.xSignature,
      xRequestId: input.xRequestId,
      dataId,
      secret: this.config.mercadoPagoWebhookSecret,
      maxAgeSeconds: this.config.mercadoPagoWebhookMaxAgeSec,
    });

    if (!check.valid) {
      this.metrics.inc("webhooksRejectedSignature");
      throw new MercadoPagoSignatureError(
        `Invalid Mercado Pago x-signature: ${check.reason ?? "verification failed"}`
      );
    }

    const action = String(bodyObj.action ?? bodyObj.type ?? "payment.updated");
    const eventId = `mp-${String(bodyObj.id ?? input.xRequestId ?? `${dataId}-${check.ts}`)}`;

    const isNew = await this.store.recordWebhookEventIfNew({
      eventId,
      tenantId,
      event: `mercadopago.${action}`,
      companyId: String(bodyObj.user_id ?? ""),
      payloadJson: input.rawBody || JSON.stringify({ data: { id: dataId }, action }),
      receivedAt: Date.now(),
    });

    if (!isNew) {
      this.metrics.inc("webhooksDeduplicated");
      return {
        accepted: true,
        deduplicated: true,
        dataId,
        action,
        syncedPayment: null,
      };
    }

    let syncedPayment: SyncedPayment | null = null;
    if (dataId && (action.includes("payment") || String(bodyObj.type ?? "") === "payment")) {
      syncedPayment = await this.fetchAndSyncPayment(tenantId, dataId);
    }

    return {
      accepted: true,
      deduplicated: false,
      dataId,
      action,
      syncedPayment,
    };
  }

  /**
   * Builds a signed Mercado Pago webhook request for local sandbox testing.
   */
  createSignedSandboxWebhook(params: {
    paymentId: string;
    newStatus?: string;
    action?: string;
  }): {
    queryDataId: string;
    xRequestId: string;
    xSignature: string;
    rawBody: string;
  } {
    const existing = this.sandboxPayments.get(String(params.paymentId));
    if (existing && params.newStatus) {
      existing.status = params.newStatus;
      if (params.newStatus === "approved") {
        const gross = Number(existing.transaction_amount ?? 0);
        const fee = Number((gross * 0.0099).toFixed(2));
        existing.status_detail = "accredited";
        existing.fee_details = [{ type: "mercadopago_fee", amount: fee }];
        existing.transaction_details = {
          net_received_amount: Number((gross - fee).toFixed(2)),
        };
        existing.date_approved = new Date().toISOString();
      }
    }

    const xRequestId = crypto.randomUUID();
    const signed = signMercadoPagoWebhook({
      dataId: params.paymentId,
      requestId: xRequestId,
      secret: this.config.mercadoPagoWebhookSecret,
    });

    const rawBody = JSON.stringify({
      id: Math.floor(Math.random() * 1_000_000_000),
      live_mode: false,
      type: "payment",
      action: params.action ?? "payment.updated",
      date_created: new Date().toISOString(),
      data: { id: params.paymentId },
    });

    return {
      queryDataId: params.paymentId,
      xRequestId,
      xSignature: signed.xSignature,
      rawBody,
    };
  }

  async getReconciliationSummary(
    tenantId = "default",
    statusFilter?: string
  ): Promise<Record<string, unknown>> {
    const rows = await this.store.getPaymentReconciliation(tenantId, {
      status: statusFilter,
      limit: 200,
    });

    const summary = {
      totalOrders: rows.length,
      matchedPaid: 0,
      paymentPending: 0,
      unpaidInGateway: 0,
      amountMismatch: 0,
      refundedOrChargeback: 0,
      paymentFailed: 0,
      totalGrossPaid: 0,
      totalNetReceived: 0,
      totalGatewayFees: 0,
    };

    for (const r of rows) {
      const st = String(r.reconciliation_status ?? "");
      if (st === "MATCHED_PAID") summary.matchedPaid += 1;
      else if (st === "PAYMENT_PENDING") summary.paymentPending += 1;
      else if (st === "UNPAID_IN_GATEWAY") summary.unpaidInGateway += 1;
      else if (st === "AMOUNT_MISMATCH") summary.amountMismatch += 1;
      else if (st === "REFUNDED_OR_CHARGEBACK") summary.refundedOrChargeback += 1;
      else if (st === "PAYMENT_FAILED") summary.paymentFailed += 1;

      if (String(r.payment_status) === "approved") {
        summary.totalGrossPaid += Number(r.paid_amount ?? 0);
        summary.totalNetReceived += Number(r.net_received_amount ?? 0);
        summary.totalGatewayFees += Number(r.gateway_fee_amount ?? 0);
      }
    }

    summary.totalGrossPaid = Number(summary.totalGrossPaid.toFixed(2));
    summary.totalNetReceived = Number(summary.totalNetReceived.toFixed(2));
    summary.totalGatewayFees = Number(summary.totalGatewayFees.toFixed(2));

    return {
      tenantId,
      mode: this.isLiveConfigured ? "live" : "sandbox",
      summary,
      rows,
      disclaimer: MP_DISCLAIMER,
    };
  }

  private async persistPayment(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<SyncedPayment> {
    const txDetails = raw.transaction_details as Record<string, unknown> | undefined;
    const feeList = Array.isArray(raw.fee_details)
      ? (raw.fee_details as Array<Record<string, unknown>>)
      : [];
    const feeAmount = feeList.reduce((acc, f) => acc + Number(f.amount ?? 0), 0);
    const payer = raw.payer as Record<string, unknown> | undefined;
    const ident = payer?.identification as Record<string, unknown> | undefined;

    const record: SyncedPayment = {
      tenantId,
      id: String(raw.id ?? ""),
      provider: "mercadopago",
      externalReference: String(raw.external_reference ?? ""),
      status: String(raw.status ?? ""),
      statusDetail: String(raw.status_detail ?? ""),
      paymentMethodId: String(raw.payment_method_id ?? ""),
      paymentTypeId: String(raw.payment_type_id ?? ""),
      transactionAmount: Number(raw.transaction_amount ?? 0),
      netReceivedAmount: Number(txDetails?.net_received_amount ?? 0),
      feeAmount: Number(feeAmount.toFixed(2)),
      currencyId: String(raw.currency_id ?? "BRL"),
      payerEmail: String(payer?.email ?? ""),
      payerDocument: String(ident?.number ?? ""),
      dateApproved: String(raw.date_approved ?? ""),
      rawJson: JSON.stringify(raw),
      syncedAt: Date.now(),
    };

    await this.store.upsertPayment(record);
    return record;
  }

  private async callMercadoPagoApi(
    method: string,
    path: string,
    opts: { body?: string; idempotencyKey?: string } = {}
  ): Promise<Record<string, unknown>> {
    const url = `${stripTrailingSlashes(this.config.mercadoPagoBaseUrl)}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.mercadoPagoAccessToken}`,
      Accept: "application/json",
    };
    if (opts.body) headers["Content-Type"] = "application/json";
    if (opts.idempotencyKey) headers["X-Idempotency-Key"] = opts.idempotencyKey;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = await this.fetcher(url, { method, headers, body: opts.body });
      if (res.status === 429 && attempt < 3) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const delayMs =
          !Number.isNaN(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 10_000)
            : 500 * 2 ** (attempt - 1);
        await sleep(delayMs);
        continue;
      }

      const text = await res.text();
      if (!res.ok) {
        throw new Error(
          `Mercado Pago API ${method} ${path} failed (HTTP ${res.status}): ${text.slice(0, 350)}`
        );
      }

      return JSON.parse(text) as Record<string, unknown>;
    }

    throw new Error(`Mercado Pago API ${method} ${path} exceeded retry limit.`);
  }
}

export class MercadoPagoSignatureError extends Error {
  readonly status = 401;
  constructor(message: string) {
    super(message);
    this.name = "MercadoPagoSignatureError";
  }
}
