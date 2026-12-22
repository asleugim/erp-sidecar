import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import type { SidecarConfig } from "../config.js";
import { stripTrailingSlashes } from "../core/url-utils.js";
import {
  buildPixBrCode,
  formatBacenMoney,
  generatePixTxId,
  generateSandboxEndToEndId,
  getPixPspPreset,
  isValidAlphanumericCnpj,
  isValidCpf,
  isValidFiscalAccessKey,
  isValidPixEndToEndId,
  isValidPixTxId,
  normalizePixDocument,
  type PixPspPreset,
} from "../providers/pix-psps.js";
import { timingSafeStringEqual } from "../storage/crypto.js";
import type { PixChargeRecord, StorageAdapter } from "../storage/types.js";
import type { RtcBridgeService, RtcRegime } from "./rtc-bridge.js";

export interface BacenPixFetchResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}

export type BacenPixFetcher = ((
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<BacenPixFetchResponse>) & {
  close?: () => void;
};

export interface BacenPixViolation {
  razao: string;
  propriedade: string;
}

export class BacenPixApiError extends Error {
  readonly status: number;
  readonly type: string;
  readonly title: string;
  readonly detail: string;
  readonly violacoes: BacenPixViolation[];

  constructor(params: {
    status: number;
    type?: string;
    title?: string;
    detail?: string;
    violacoes?: BacenPixViolation[];
  }) {
    const title = params.title ?? `Bacen Pix API Error (HTTP ${params.status})`;
    const detail = params.detail ?? "";
    super(detail ? `${title}: ${detail}` : title);
    this.name = "BacenPixApiError";
    this.status = params.status;
    this.type = params.type ?? "about:blank";
    this.title = title;
    this.detail = detail;
    this.violacoes = params.violacoes ?? [];
  }
}

export class BacenPixWebhookAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BacenPixWebhookAuthError";
  }
}

export interface BacenPixDebtorInput {
  nome: string;
  cpf?: string;
  cnpj?: string; // Supports traditional numeric AND IN RFB 2229/2024 alphanumeric CNPJs
  logradouro?: string;
  cidade?: string;
  uf?: string;
  cep?: string;
}

export interface BacenPixTaxSplitInput {
  chaveDeAcesso?: string; // 44..50 alphanumeric NF-e / NFC-e / NFS-e key
  cbsValor: number;
  ibsValor: number;
}

export interface CreateCobInput {
  tenantId?: string;
  txid?: string;
  orderNumber?: string;
  valor: number;
  expiracao?: number; // seconds (default: 3600)
  chave?: string;
  solicitacaoPagador?: string;
  devedor?: BacenPixDebtorInput;
  infoAdicionais?: Array<{ nome: string; valor: string }>;
  tributo?: BacenPixTaxSplitInput;
  autoTaxSplit?: boolean; // Automatically calculates CBS/IBS via RtcBridgeService (v2.11.0)
  taxRegime?: RtcRegime;
  uf?: string;
  municipio?: number;
}

export interface CreateCobVInput extends CreateCobInput {
  dataDeVencimento: string; // YYYY-MM-DD
  validadeAposVencimento?: number; // days (default: 30)
  devedor: BacenPixDebtorInput; // Mandatory in Bacen /cobv
  multa?: { modalidade: 1 | 2; valorPerc: number };
  juros?: { modalidade: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8; valorPerc: number };
  abatimento?: { modalidade: 1 | 2; valorPerc: number };
  desconto?: { modalidade: 1 | 2 | 3 | 4 | 5 | 6; valorPerc: number };
}

export interface ListReceivedPixInput {
  tenantId?: string;
  inicio: string; // ISO-8601
  fim: string; // ISO-8601
  txid?: string;
  devolucaoPresente?: boolean;
  finalidadeMED?: boolean;
  paginaAtual?: number;
  itensPorPagina?: number;
}

export interface RefundPixInput {
  tenantId?: string;
  e2eid: string;
  refundId?: string;
  valor: number;
  natureza?: "ORIGINAL" | "RETIRADA";
  descricao?: string;
}

export interface BacenPixWebhookIngestInput {
  tenantId?: string;
  tokenHeader?: string;
  rawBody: string;
}

export interface MtlsCertificateInspection {
  configured: boolean;
  format: "pem" | "pfx" | "none";
  readable: boolean;
  subject?: string;
  issuer?: string;
  validFrom?: string;
  validTo?: string;
  daysRemaining?: number;
  expired?: boolean;
  error?: string;
}

export type BacenPixPaymentListener = (
  tenantId: string,
  event: {
    endToEndId: string;
    txid: string;
    orderNumber: string;
    valor: number;
    valorLiquido: number;
    horario: string;
    cbsValor: number;
    ibsValor: number;
  }
) => void | Promise<void>;

const SANDBOX_DEFAULT_PIX_KEY = "5f84a4c5-c5cb-4599-9f13-7eb4d419dacc";

/**
 * Inspects configured mTLS materials safely without ever retaining or returning private keys.
 * For PEM certificates, parses X.509 metadata and expiration using Node's native `crypto.X509Certificate`.
 */
export function inspectMtlsCertificate(
  config: SidecarConfig,
  nowMs = Date.now()
): MtlsCertificateInspection {
  const hasPem = Boolean(
    (config.pixCertPath && config.pixKeyPath) ||
      (config.pixCertPemBase64 && config.pixKeyPemBase64)
  );
  const hasPfx = Boolean(config.pixPfxPath || config.pixPfxBase64);

  if (!hasPem && !hasPfx) {
    return { configured: false, format: "none", readable: false };
  }

  if (hasPem) {
    try {
      const certBuf = config.pixCertPemBase64
        ? Buffer.from(config.pixCertPemBase64, "base64")
        : fs.readFileSync(config.pixCertPath!);
      // Verify private key is readable too without retaining its content
      if (config.pixKeyPath && !config.pixKeyPemBase64) {
        fs.accessSync(config.pixKeyPath, fs.constants.R_OK);
      }
      const x509 = new crypto.X509Certificate(certBuf);
      const validToMs = Date.parse(x509.validTo);
      const daysRemaining = Number.isFinite(validToMs)
        ? Math.floor((validToMs - nowMs) / 86_400_000)
        : undefined;
      return {
        configured: true,
        format: "pem",
        readable: true,
        subject: x509.subject,
        issuer: x509.issuer,
        validFrom: x509.validFrom,
        validTo: x509.validTo,
        daysRemaining,
        expired: daysRemaining !== undefined ? daysRemaining < 0 : false,
      };
    } catch (err) {
      return {
        configured: true,
        format: "pem",
        readable: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // PFX / P12 container
  try {
    if (config.pixPfxPath && !config.pixPfxBase64) {
      fs.accessSync(config.pixPfxPath, fs.constants.R_OK);
    }
    return {
      configured: true,
      format: "pfx",
      readable: true,
    };
  } catch (err) {
    return {
      configured: true,
      format: "pfx",
      readable: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Creates a zero-dependency mTLS HTTP client backed by Node's native `node:https`.
 * Always enforces TLS certificate verification (`rejectUnauthorized: true`).
 */
export function createMtlsPixFetcher(config: SidecarConfig): BacenPixFetcher {
  const agentOptions: https.AgentOptions = {
    keepAlive: true,
    rejectUnauthorized: true,
  };

  if (config.pixCertPemBase64 && config.pixKeyPemBase64) {
    agentOptions.cert = Buffer.from(config.pixCertPemBase64, "base64");
    agentOptions.key = Buffer.from(config.pixKeyPemBase64, "base64");
  } else if (config.pixCertPath && config.pixKeyPath) {
    agentOptions.cert = fs.readFileSync(config.pixCertPath);
    agentOptions.key = fs.readFileSync(config.pixKeyPath);
  } else if (config.pixPfxBase64) {
    agentOptions.pfx = Buffer.from(config.pixPfxBase64, "base64");
    if (config.pixPfxPassphrase) agentOptions.passphrase = config.pixPfxPassphrase;
  } else if (config.pixPfxPath) {
    agentOptions.pfx = fs.readFileSync(config.pixPfxPath);
    if (config.pixPfxPassphrase) agentOptions.passphrase = config.pixPfxPassphrase;
  }

  if (config.pixCaPath) {
    agentOptions.ca = fs.readFileSync(config.pixCaPath);
  }

  const agent = new https.Agent(agentOptions);

  const mtlsFetcher: BacenPixFetcher = (rawUrl, init) =>
    new Promise<BacenPixFetchResponse>((resolve, reject) => {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "https:") {
        reject(new Error(`Bacen Pix mTLS transport requires https:// URL (got ${parsed.protocol}).`));
        return;
      }

      const method = init?.method ?? "GET";
      const headers: Record<string, string> = { ...(init?.headers ?? {}) };
      const bodyStr = init?.body;
      if (bodyStr !== undefined && !headers["Content-Length"] && !headers["content-length"]) {
        headers["Content-Length"] = String(Buffer.byteLength(bodyStr, "utf8"));
      }

      const req = https.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || 443,
          path: `${parsed.pathname}${parsed.search}`,
          method,
          headers,
          agent,
          timeout: config.pixTimeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            const status = res.statusCode ?? 0;
            resolve({
              ok: status >= 200 && status < 300,
              status,
              headers: {
                get(name: string) {
                  const val = res.headers[name.toLowerCase()];
                  if (Array.isArray(val)) return val.join(", ");
                  return val ?? null;
                },
              },
              text: async () => text,
            });
          });
        }
      );

      if (init?.signal) {
        const onAbort = () => req.destroy(new Error("Bacen Pix request aborted."));
        if (init.signal.aborted) {
          onAbort();
          return;
        }
        init.signal.addEventListener("abort", onAbort, { once: true });
      }

      req.on("timeout", () => req.destroy(new Error("Bacen Pix mTLS request timed out.")));
      req.on("error", reject);

      if (bodyStr !== undefined) {
        req.write(bodyStr);
      }
      req.end();
    });

  mtlsFetcher.close = () => {
    agent.destroy();
  };
  return mtlsFetcher;
}

/**
 * Independent, MIT-licensed Bacen Pix API v2.11.0 client & sandbox gateway:
 * - Multi-PSP presets (Generic Bacen, Efí, Inter, BB, Sicoob, Itaú)
 * - mTLS termination + Single-Flight OAuth2 `client_credentials` token manager
 * - Official v2.11.0 Split Tributário (`cob.tributo`, `valorLiquidoEstimado`, `valorLiquido`)
 *   with automatic calculation via `RtcBridgeService` (IBS/CBS — LC 214/2025)
 * - Alphanumeric CNPJ support (IN RFB 2229/2024, Bacen Pix v2.9.0+)
 * - Real EMVCo BR Code (Pix Copia e Cola) generator with CRC16-CCITT checksum
 * - Unified reconciliation into `sync_payments` (`vw_payment_reconciliation`)
 */
export class BacenPixService {
  private readonly preset: PixPspPreset;
  private readonly baseUrl: string;
  private readonly oauthTokenUrl: string;
  private fetcher: BacenPixFetcher | null;
  private readonly injectedFetcher: boolean;
  private readonly tokenRefreshInFlight = new Map<string, Promise<string>>();
  private readonly paymentListeners: BacenPixPaymentListener[] = [];

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    private readonly rtc?: RtcBridgeService,
    fetcher?: BacenPixFetcher
  ) {
    this.preset = getPixPspPreset(config.pixPsp);
    this.baseUrl = stripTrailingSlashes(config.pixBaseUrl ?? this.preset.baseUrl);
    this.oauthTokenUrl = stripTrailingSlashes(
      config.pixOauthTokenUrl ?? this.preset.oauthTokenUrl
    );
    this.fetcher = fetcher ?? null;
    this.injectedFetcher = Boolean(fetcher);
  }

  onPaymentReceived(listener: BacenPixPaymentListener): void {
    this.paymentListeners.push(listener);
  }

  /**
   * Destroys any underlying keep-alive mTLS sockets on graceful shutdown.
   */
  close(): void {
    if (this.fetcher && !this.injectedFetcher && typeof this.fetcher.close === "function") {
      this.fetcher.close();
      this.fetcher = null;
    }
  }

  get isMtlsConfigured(): boolean {
    return Boolean(
      (this.config.pixCertPath && this.config.pixKeyPath) ||
        (this.config.pixCertPemBase64 && this.config.pixKeyPemBase64) ||
        this.config.pixPfxPath ||
        this.config.pixPfxBase64
    );
  }

  get isLiveConfigured(): boolean {
    if (!this.config.pixClientId || !this.config.pixClientSecret) {
      return false;
    }
    if (this.baseUrl.includes("pix.example.invalid")) {
      return false;
    }
    if (this.injectedFetcher) {
      return true;
    }
    return this.preset.requiresMtls ? this.isMtlsConfigured : true;
  }

  getStatus(): {
    mode: "live" | "sandbox";
    specVersion: string;
    psp: string;
    pspDisplayName: string;
    baseUrl: string;
    oauthAuthStyle: PixPspPreset["oauthAuthStyle"];
    hasClientCredentials: boolean;
    hasMtlsCertificate: boolean;
    hasDefaultPixKey: boolean;
    hasWebhookToken: boolean;
    supportsTaxSplitV211: true;
    supportsAlphanumericCnpj: true;
  } {
    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      specVersion: this.preset.specVersion,
      psp: this.preset.id,
      pspDisplayName: this.preset.displayName,
      baseUrl: this.isLiveConfigured ? this.baseUrl : "sandbox://bacen-pix.local/v2",
      oauthAuthStyle: this.preset.oauthAuthStyle,
      hasClientCredentials: Boolean(this.config.pixClientId && this.config.pixClientSecret),
      hasMtlsCertificate: this.isMtlsConfigured,
      hasDefaultPixKey: Boolean(this.config.pixDefaultKey),
      hasWebhookToken: Boolean(this.config.pixWebhookToken),
      supportsTaxSplitV211: true,
      supportsAlphanumericCnpj: true,
    };
  }

  /**
   * Creates an immediate Pix charge (`PUT /cob/{txid}`) conforming to Bacen Pix API v2.11.0.
   * When `autoTaxSplit` is true, automatically queries `RtcBridgeService` to populate
   * `tributo` (CBS + IBS + NF-e `chaveDeAcesso`) and `valorLiquidoEstimado`.
   */
  async createImmediateCharge(input: CreateCobInput): Promise<{
    mode: "live" | "sandbox";
    psp: string;
    txid: string;
    status: string;
    valorOriginal: string;
    valorLiquidoEstimado: string;
    tributo?: Record<string, unknown>;
    pixCopiaECola: string;
    location: string;
    charge: PixChargeRecord;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    if (!Number.isFinite(input.valor) || input.valor <= 0) {
      throw new Error("Required positive monetary field 'valor'.");
    }

    const txid = input.txid?.trim() || generatePixTxId(input.orderNumber);
    if (!isValidPixTxId(txid)) {
      throw new Error(
        `Invalid Bacen Pix txid "${txid}": must be 26..35 alphanumeric characters [a-zA-Z0-9].`
      );
    }

    const pixKey = (input.chave ?? this.config.pixDefaultKey ?? SANDBOX_DEFAULT_PIX_KEY).trim();
    if (!pixKey) {
      throw new Error("Provide 'chave' or configure PIX_DEFAULT_KEY.");
    }

    const expiracao =
      typeof input.expiracao === "number" && input.expiracao > 0
        ? Math.trunc(input.expiracao)
        : 3600;

    const devedorPayload = input.devedor ? buildValidatedDebtor(input.devedor) : undefined;
    const taxSplit = await this.resolveTaxSplit({
      tenantId,
      orderNumber: input.orderNumber,
      valor: input.valor,
      explicit: input.tributo,
      autoTaxSplit: input.autoTaxSplit === true,
      taxRegime: input.taxRegime,
      uf: input.uf,
      municipio: input.municipio,
    });

    const requestBody: Record<string, unknown> = {
      calendario: { expiracao },
      ...(devedorPayload ? { devedor: devedorPayload } : {}),
      valor: { original: formatBacenMoney(input.valor) },
      chave: pixKey,
      ...(input.solicitacaoPagador
        ? { solicitacaoPagador: input.solicitacaoPagador.slice(0, 140) }
        : {}),
      ...(taxSplit.tributoRequest ? { tributo: taxSplit.tributoRequest } : {}),
      ...(input.infoAdicionais && input.infoAdicionais.length > 0
        ? { infoAdicionais: input.infoAdicionais.slice(0, 50) }
        : {}),
    };

    const now = Date.now();
    let rawResponse: Record<string, unknown>;
    let locationUrl: string;
    let pixCopiaECola: string;
    let status = "ATIVA";

    if (!this.isLiveConfigured) {
      locationUrl = `sandbox.pix.local/qr/v2/cob/${txid}`;
      pixCopiaECola = buildPixBrCode({
        locationUrl,
        merchantName: this.config.pixMerchantName,
        merchantCity: this.config.pixMerchantCity,
        amount: input.valor,
        txid,
      });
      rawResponse = {
        calendario: {
          criacao: new Date(now).toISOString(),
          expiracao,
        },
        txid,
        revisao: 0,
        loc: {
          id: Math.floor((now % 899_999) + 100_000),
          location: locationUrl,
          tipoCob: "cob",
          criacao: new Date(now).toISOString(),
        },
        location: locationUrl,
        status,
        ...(devedorPayload ? { devedor: devedorPayload } : {}),
        valor: { original: formatBacenMoney(input.valor) },
        valorLiquidoEstimado: formatBacenMoney(taxSplit.estimatedNet),
        ...(taxSplit.tributoResponse ? { tributo: taxSplit.tributoResponse } : {}),
        chave: pixKey,
        pixCopiaECola,
        ...(input.solicitacaoPagador ? { solicitacaoPagador: input.solicitacaoPagador } : {}),
      };
    } else {
      rawResponse = await this.callLiveApi<Record<string, unknown>>(
        tenantId,
        "PUT",
        `/cob/${encodeURIComponent(txid)}`,
        requestBody
      );
      status = String(rawResponse.status ?? "ATIVA");
      locationUrl = String(
        rawResponse.location ??
          (rawResponse.loc as Record<string, unknown> | undefined)?.location ??
          ""
      );
      pixCopiaECola =
        typeof rawResponse.pixCopiaECola === "string" && rawResponse.pixCopiaECola.trim()
          ? rawResponse.pixCopiaECola.trim()
          : locationUrl
            ? buildPixBrCode({
                locationUrl,
                merchantName: this.config.pixMerchantName,
                merchantCity: this.config.pixMerchantCity,
                amount: input.valor,
                txid,
              })
            : "";
    }

    const estimatedNetFromApi =
      typeof rawResponse.valorLiquidoEstimado === "string"
        ? Number(rawResponse.valorLiquidoEstimado)
        : taxSplit.estimatedNet;
    const estimatedNet = Number.isFinite(estimatedNetFromApi)
      ? Number(estimatedNetFromApi.toFixed(2))
      : taxSplit.estimatedNet;

    const record: PixChargeRecord = {
      tenantId,
      txid,
      kind: "cob",
      psp: this.preset.id,
      status,
      orderNumber: (input.orderNumber ?? "").trim(),
      pixKey,
      amount: Number(input.valor.toFixed(2)),
      cbsAmount: taxSplit.cbsValor,
      ibsAmount: taxSplit.ibsValor,
      estimatedNetAmount: estimatedNet,
      fiscalAccessKey: taxSplit.chaveDeAcesso,
      dueDate: "",
      expirationSeconds: expiracao,
      debtorDocument: devedorPayload
        ? String(devedorPayload.cnpj ?? devedorPayload.cpf ?? "")
        : "",
      debtorName: devedorPayload ? String(devedorPayload.nome ?? "") : "",
      locationUrl,
      pixCopiaECola,
      endToEndId: "",
      rawJson: JSON.stringify(rawResponse),
      createdAt: now,
      updatedAt: now,
    };
    await this.store.upsertPixCharge(record);

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      psp: this.preset.id,
      txid,
      status,
      valorOriginal: formatBacenMoney(record.amount),
      valorLiquidoEstimado: formatBacenMoney(record.estimatedNetAmount),
      ...(taxSplit.tributoResponse ? { tributo: taxSplit.tributoResponse } : {}),
      pixCopiaECola,
      location: locationUrl,
      charge: record,
      raw: rawResponse,
    };
  }

  /**
   * Fetches a Cob charge (`GET /cob/{txid}`) from the live PSP or local mirror.
   */
  async getImmediateCharge(
    tenantId: string,
    txid: string
  ): Promise<{ mode: "live" | "sandbox"; charge: PixChargeRecord | null; raw: unknown }> {
    const cleanTxid = txid.trim();
    if (!this.isLiveConfigured) {
      const local = await this.store.getPixCharge(tenantId, cleanTxid);
      if (!local) {
        throw new BacenPixApiError({
          status: 404,
          title: "Cobrança não encontrada",
          detail: `txid "${cleanTxid}" não encontrado no sandbox local.`,
        });
      }
      return {
        mode: "sandbox",
        charge: local,
        raw: safeJsonParse(local.rawJson),
      };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "GET",
      `/cob/${encodeURIComponent(cleanTxid)}`
    );
    const existing = await this.store.getPixCharge(tenantId, cleanTxid);
    if (existing) {
      const updated: PixChargeRecord = {
        ...existing,
        status: String(raw.status ?? existing.status),
        rawJson: JSON.stringify(raw),
        updatedAt: Date.now(),
      };
      await this.store.upsertPixCharge(updated);
      return { mode: "live", charge: updated, raw };
    }
    return { mode: "live", charge: null, raw };
  }

  /**
   * Creates a due-date Pix charge (`PUT /cobv/{txid}`) with fine/interest/discount,
   * mandatory debtor (CPF or alphanumeric CNPJ), and optional v2.11.0 Split Tributário.
   */
  async createDueDateCharge(input: CreateCobVInput): Promise<{
    mode: "live" | "sandbox";
    psp: string;
    txid: string;
    status: string;
    dataDeVencimento: string;
    valorOriginal: string;
    valorLiquidoEstimado: string;
    tributo?: Record<string, unknown>;
    pixCopiaECola: string;
    location: string;
    charge: PixChargeRecord;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    if (!Number.isFinite(input.valor) || input.valor <= 0) {
      throw new Error("Required positive monetary field 'valor'.");
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dataDeVencimento)) {
      throw new Error("Required 'dataDeVencimento' in YYYY-MM-DD format.");
    }
    if (!input.devedor) {
      throw new Error("Bacen /cobv requires 'devedor' (nome + cpf or alphanumeric cnpj).");
    }

    const txid = input.txid?.trim() || generatePixTxId(input.orderNumber);
    if (!isValidPixTxId(txid)) {
      throw new Error(
        `Invalid Bacen Pix txid "${txid}": must be 26..35 alphanumeric characters [a-zA-Z0-9].`
      );
    }

    const pixKey = (input.chave ?? this.config.pixDefaultKey ?? SANDBOX_DEFAULT_PIX_KEY).trim();
    const validadeAposVencimento =
      typeof input.validadeAposVencimento === "number" && input.validadeAposVencimento >= 0
        ? Math.trunc(input.validadeAposVencimento)
        : 30;
    const devedorPayload = buildValidatedDebtor(input.devedor);

    const taxSplit = await this.resolveTaxSplit({
      tenantId,
      orderNumber: input.orderNumber,
      valor: input.valor,
      explicit: input.tributo,
      autoTaxSplit: input.autoTaxSplit === true,
      taxRegime: input.taxRegime,
      uf: input.uf,
      municipio: input.municipio,
    });

    const valorObj: Record<string, unknown> = {
      original: formatBacenMoney(input.valor),
    };
    if (input.multa) {
      valorObj.multa = {
        modalidade: input.multa.modalidade,
        valorPerc: formatBacenMoney(input.multa.valorPerc),
      };
    }
    if (input.juros) {
      valorObj.juros = {
        modalidade: input.juros.modalidade,
        valorPerc: formatBacenMoney(input.juros.valorPerc),
      };
    }
    if (input.abatimento) {
      valorObj.abatimento = {
        modalidade: input.abatimento.modalidade,
        valorPerc: formatBacenMoney(input.abatimento.valorPerc),
      };
    }
    if (input.desconto) {
      valorObj.desconto = {
        modalidade: input.desconto.modalidade,
        valorPerc: formatBacenMoney(input.desconto.valorPerc),
      };
    }

    const requestBody: Record<string, unknown> = {
      calendario: {
        dataDeVencimento: input.dataDeVencimento,
        validadeAposVencimento,
      },
      devedor: devedorPayload,
      valor: valorObj,
      chave: pixKey,
      ...(input.solicitacaoPagador
        ? { solicitacaoPagador: input.solicitacaoPagador.slice(0, 140) }
        : {}),
      ...(taxSplit.tributoRequest ? { tributo: taxSplit.tributoRequest } : {}),
    };

    const now = Date.now();
    let rawResponse: Record<string, unknown>;
    let locationUrl: string;
    let pixCopiaECola: string;
    let status = "ATIVA";

    if (!this.isLiveConfigured) {
      locationUrl = `sandbox.pix.local/qr/v2/cobv/${txid}`;
      pixCopiaECola = buildPixBrCode({
        locationUrl,
        merchantName: this.config.pixMerchantName,
        merchantCity: this.config.pixMerchantCity,
        amount: input.valor,
        txid,
      });
      rawResponse = {
        calendario: {
          criacao: new Date(now).toISOString(),
          dataDeVencimento: input.dataDeVencimento,
          validadeAposVencimento,
        },
        txid,
        revisao: 0,
        loc: {
          id: Math.floor((now % 899_999) + 100_000),
          location: locationUrl,
          tipoCob: "cobv",
          criacao: new Date(now).toISOString(),
        },
        location: locationUrl,
        status,
        devedor: devedorPayload,
        valor: valorObj,
        valorLiquidoEstimado: formatBacenMoney(taxSplit.estimatedNet),
        ...(taxSplit.tributoResponse ? { tributo: taxSplit.tributoResponse } : {}),
        chave: pixKey,
        pixCopiaECola,
      };
    } else {
      rawResponse = await this.callLiveApi<Record<string, unknown>>(
        tenantId,
        "PUT",
        `/cobv/${encodeURIComponent(txid)}`,
        requestBody
      );
      status = String(rawResponse.status ?? "ATIVA");
      locationUrl = String(
        rawResponse.location ??
          (rawResponse.loc as Record<string, unknown> | undefined)?.location ??
          ""
      );
      pixCopiaECola =
        typeof rawResponse.pixCopiaECola === "string" && rawResponse.pixCopiaECola.trim()
          ? rawResponse.pixCopiaECola.trim()
          : locationUrl
            ? buildPixBrCode({
                locationUrl,
                merchantName: this.config.pixMerchantName,
                merchantCity: this.config.pixMerchantCity,
                amount: input.valor,
                txid,
              })
            : "";
    }

    const record: PixChargeRecord = {
      tenantId,
      txid,
      kind: "cobv",
      psp: this.preset.id,
      status,
      orderNumber: (input.orderNumber ?? "").trim(),
      pixKey,
      amount: Number(input.valor.toFixed(2)),
      cbsAmount: taxSplit.cbsValor,
      ibsAmount: taxSplit.ibsValor,
      estimatedNetAmount: taxSplit.estimatedNet,
      fiscalAccessKey: taxSplit.chaveDeAcesso,
      dueDate: input.dataDeVencimento,
      expirationSeconds: 0,
      debtorDocument: String(devedorPayload.cnpj ?? devedorPayload.cpf ?? ""),
      debtorName: String(devedorPayload.nome ?? ""),
      locationUrl,
      pixCopiaECola,
      endToEndId: "",
      rawJson: JSON.stringify(rawResponse),
      createdAt: now,
      updatedAt: now,
    };
    await this.store.upsertPixCharge(record);

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      psp: this.preset.id,
      txid,
      status,
      dataDeVencimento: input.dataDeVencimento,
      valorOriginal: formatBacenMoney(record.amount),
      valorLiquidoEstimado: formatBacenMoney(record.estimatedNetAmount),
      ...(taxSplit.tributoResponse ? { tributo: taxSplit.tributoResponse } : {}),
      pixCopiaECola,
      location: locationUrl,
      charge: record,
      raw: rawResponse,
    };
  }

  /**
   * Lists received Pix (`GET /pix`) and reconciles every entry into `sync_payments`
   * (`provider="bacen-pix"`) so `vw_payment_reconciliation` matches ERP orders automatically.
   */
  async listReceivedPix(input: ListReceivedPixInput): Promise<{
    mode: "live" | "sandbox";
    syncedCount: number;
    pix: Array<Record<string, unknown>>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";

    if (!this.isLiveConfigured) {
      const payments = await this.store.listPayments(tenantId, { limit: input.itensPorPagina ?? 50 });
      const bacenOnly = payments
        .filter((p) => p.provider === "bacen-pix")
        .map((p) => safeJsonParse(p.rawJson) as Record<string, unknown>);
      return {
        mode: "sandbox",
        syncedCount: bacenOnly.length,
        pix: bacenOnly,
      };
    }

    const qs = new URLSearchParams({
      inicio: input.inicio,
      fim: input.fim,
    });
    if (input.txid) qs.set("txid", input.txid);
    if (input.devolucaoPresente !== undefined) {
      qs.set("devolucaoPresente", String(input.devolucaoPresente));
    }
    if (input.finalidadeMED !== undefined) {
      qs.set("finalidadeMED", String(input.finalidadeMED));
    }
    if (input.paginaAtual !== undefined) {
      qs.set("paginacao.paginaAtual", String(input.paginaAtual));
    }
    if (input.itensPorPagina !== undefined) {
      qs.set("paginacao.itensPorPagina", String(input.itensPorPagina));
    }

    const res = await this.callLiveApi<{ pix?: Array<Record<string, unknown>> }>(
      tenantId,
      "GET",
      `/pix?${qs.toString()}`
    );
    const items = Array.isArray(res.pix) ? res.pix : [];
    for (const item of items) {
      await this.reconcileReceivedPixItem(tenantId, item);
    }
    return {
      mode: "live",
      syncedCount: items.length,
      pix: items,
    };
  }

  /**
   * Requests a Pix refund (`PUT /pix/{e2eid}/devolucao/{id}`), enforcing v2.11.0 amount cap
   * (`refund <= original Pix amount`) and updating `sync_payments` to `refunded`.
   */
  async refundPix(input: RefundPixInput): Promise<{
    mode: "live" | "sandbox";
    e2eid: string;
    refundId: string;
    status: string;
    valor: string;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const e2eid = input.e2eid.trim();
    if (!isValidPixEndToEndId(e2eid)) {
      throw new Error(`Invalid Bacen Pix endToEndId "${e2eid}".`);
    }
    if (!Number.isFinite(input.valor) || input.valor <= 0) {
      throw new Error("Required positive refund 'valor'.");
    }

    const existingPayment = await this.store.getPaymentById(tenantId, e2eid);
    if (existingPayment && input.valor > existingPayment.transactionAmount + 0.001) {
      throw new Error(
        `Refund amount (${formatBacenMoney(input.valor)}) exceeds original Pix amount (${formatBacenMoney(existingPayment.transactionAmount)}).`
      );
    }

    const refundId =
      input.refundId?.trim().replace(/[^a-zA-Z0-9]/g, "").slice(0, 35) ||
      `DEV${crypto.randomBytes(12).toString("hex")}`.slice(0, 32);
    const body: Record<string, unknown> = {
      valor: formatBacenMoney(input.valor),
      ...(input.natureza ? { natureza: input.natureza } : {}),
      ...(input.descricao ? { descricao: input.descricao.slice(0, 140) } : {}),
    };

    let raw: Record<string, unknown>;
    if (!this.isLiveConfigured) {
      raw = {
        id: refundId,
        rtrId: `D${e2eid.slice(1)}`,
        valor: formatBacenMoney(input.valor),
        natureza: input.natureza ?? "ORIGINAL",
        horario: { solicitacao: new Date().toISOString() },
        status: "DEVOLVIDO",
      };
    } else {
      raw = await this.callLiveApi<Record<string, unknown>>(
        tenantId,
        "PUT",
        `/pix/${encodeURIComponent(e2eid)}/devolucao/${encodeURIComponent(refundId)}`,
        body
      );
    }

    if (existingPayment) {
      await this.store.upsertPayment({
        ...existingPayment,
        status: "refunded",
        statusDetail: String(raw.status ?? "DEVOLVIDO"),
        syncedAt: Date.now(),
      });
    }

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      e2eid,
      refundId,
      status: String(raw.status ?? "EM_PROCESSAMENTO"),
      valor: formatBacenMoney(input.valor),
      raw,
    };
  }

  /**
   * Registers the webhook URL on the PSP (`PUT /webhook/{chave}`).
   */
  async configureWebhook(params: {
    tenantId?: string;
    chave?: string;
    webhookUrl: string;
    skipMtlsChecking?: boolean;
  }): Promise<{ mode: "live" | "sandbox"; chave: string; webhookUrl: string; raw: unknown }> {
    const tenantId = (params.tenantId ?? "default").trim() || "default";
    const chave = (params.chave ?? this.config.pixDefaultKey ?? SANDBOX_DEFAULT_PIX_KEY).trim();
    const parsedUrl = new URL(params.webhookUrl);
    if (
      parsedUrl.protocol !== "https:" &&
      parsedUrl.hostname !== "localhost" &&
      parsedUrl.hostname !== "127.0.0.1"
    ) {
      throw new Error("Bacen Pix webhookUrl must use https:// for non-loopback hosts.");
    }

    if (!this.isLiveConfigured) {
      return {
        mode: "sandbox",
        chave,
        webhookUrl: params.webhookUrl,
        raw: { webhookUrl: params.webhookUrl, chave, criacao: new Date().toISOString() },
      };
    }

    const extraHeaders: Record<string, string> = {};
    if (params.skipMtlsChecking && this.preset.supportsSkipMtlsWebhookHeader) {
      extraHeaders["x-skip-mtls-checking"] = "true";
    }

    const raw = await this.callLiveApi(
      tenantId,
      "PUT",
      `/webhook/${encodeURIComponent(chave)}`,
      { webhookUrl: params.webhookUrl },
      extraHeaders
    );
    return { mode: "live", chave, webhookUrl: params.webhookUrl, raw };
  }

  /**
   * Ingests official Bacen Pix API v2.11.0 webhooks:
   * - `WebhookPixBody` (`{ pix: [...] }`) -> deduplicated by `endToEndId`, updates `pix_charges` & `sync_payments`
   * - `WebhookCobBody` (`{ cobs: [...] }`) -> updates immediate charge status & tax split
   * - `WebhookCobVBody` (`{ cobsv: [...] }`) -> updates due-date charge status (incl. `CONCLUIDA_POR_OUTRO_ARRANJO`) & tax split
   * - Empty/handshake verification pings from PSPs during webhook registration -> HTTP 200 OK
   */
  async ingestWebhook(input: BacenPixWebhookIngestInput): Promise<{
    accepted: boolean;
    handshake?: boolean;
    processedPix: number;
    duplicatesSkipped: number;
    processedCobs: number;
    processedCobsv: number;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";

    if (this.config.pixWebhookToken) {
      if (
        !input.tokenHeader ||
        !timingSafeStringEqual(input.tokenHeader.trim(), this.config.pixWebhookToken)
      ) {
        throw new BacenPixWebhookAuthError(
          "Invalid or missing X-Pix-Webhook-Token / Authorization Bearer header."
        );
      }
    }

    const trimmed = input.rawBody.trim();
    if (!trimmed) {
      return {
        accepted: true,
        handshake: true,
        processedPix: 0,
        duplicatesSkipped: 0,
        processedCobs: 0,
        processedCobsv: 0,
      };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      throw new Error("Invalid JSON payload in Bacen Pix webhook.");
    }

    // PSP registration handshake ping (e.g. Efí sends {"evento":"teste_webhook"} or {})
    if (
      parsed.evento === "teste_webhook" ||
      (!Array.isArray(parsed.pix) && !Array.isArray(parsed.cobs) && !Array.isArray(parsed.cobsv))
    ) {
      return {
        accepted: true,
        handshake: true,
        processedPix: 0,
        duplicatesSkipped: 0,
        processedCobs: 0,
        processedCobsv: 0,
      };
    }

    let processedPix = 0;
    let duplicatesSkipped = 0;
    let processedCobs = 0;
    let processedCobsv = 0;

    if (Array.isArray(parsed.pix)) {
      for (const item of parsed.pix) {
        if (!item || typeof item !== "object") continue;
        const outcome = await this.reconcileReceivedPixItem(
          tenantId,
          item as Record<string, unknown>
        );
        if (outcome.duplicate) duplicatesSkipped++;
        else if (outcome.processed) processedPix++;
      }
    }

    if (Array.isArray(parsed.cobs)) {
      for (const cob of parsed.cobs) {
        if (!cob || typeof cob !== "object") continue;
        const updated = await this.applyChargeNotification(
          tenantId,
          "cob",
          cob as Record<string, unknown>
        );
        if (updated) processedCobs++;
      }
    }

    if (Array.isArray(parsed.cobsv)) {
      for (const cobv of parsed.cobsv) {
        if (!cobv || typeof cobv !== "object") continue;
        const updated = await this.applyChargeNotification(
          tenantId,
          "cobv",
          cobv as Record<string, unknown>
        );
        if (updated) processedCobsv++;
      }
    }

    return {
      accepted: true,
      processedPix,
      duplicatesSkipped,
      processedCobs,
      processedCobsv,
    };
  }

  /**
   * Sandbox helper: settles an existing `ATIVA` charge with an official-format 32-char `endToEndId`,
   * computes `valorLiquido` after Split Tributário (CBS + IBS), and runs it through `ingestWebhook`.
   */
  async simulateSandboxPayment(params: {
    tenantId?: string;
    txid: string;
    valor?: number;
    endToEndId?: string;
    pagadorNome?: string;
  }): Promise<{
    simulated: true;
    endToEndId: string;
    txid: string;
    valor: string;
    valorLiquido: string;
    webhookResult: Awaited<ReturnType<BacenPixService["ingestWebhook"]>>;
  }> {
    if (this.isLiveConfigured) {
      throw new Error("Sandbox payment simulator is only available when Bacen Pix is in sandbox mode.");
    }
    const tenantId = (params.tenantId ?? "default").trim() || "default";
    const charge = await this.store.getPixCharge(tenantId, params.txid.trim());
    if (!charge) {
      throw new Error(`Pix charge "${params.txid}" not found in sandbox.`);
    }

    const paidAmount =
      typeof params.valor === "number" && params.valor > 0 ? params.valor : charge.amount;
    const taxTotal = Number((charge.cbsAmount + charge.ibsAmount).toFixed(2));
    const valorLiquido = Number(Math.max(0, paidAmount - taxTotal).toFixed(2));
    const endToEndId = params.endToEndId?.trim() || generateSandboxEndToEndId("00000000");
    const horario = new Date().toISOString();

    const pixItem: Record<string, unknown> = {
      endToEndId,
      txid: charge.txid,
      chave: charge.pixKey,
      valor: formatBacenMoney(paidAmount),
      valorLiquido: formatBacenMoney(valorLiquido),
      horario,
      ...(params.pagadorNome ? { infoPagador: `Pago por ${params.pagadorNome}` } : {}),
      ...(taxTotal > 0
        ? {
            tributo: {
              ...(charge.fiscalAccessKey
                ? {
                    documentoFiscal: {
                      chaveDeAcesso: charge.fiscalAccessKey,
                      origem: "API_PIX",
                    },
                  }
                : {}),
              cbs: { informado: { valor: formatBacenMoney(charge.cbsAmount) } },
              ibs: { informado: { valor: formatBacenMoney(charge.ibsAmount) } },
            },
          }
        : {}),
    };

    const webhookResult = await this.ingestWebhook({
      tenantId,
      tokenHeader: this.config.pixWebhookToken,
      rawBody: JSON.stringify({ pix: [pixItem] }),
    });

    return {
      simulated: true,
      endToEndId,
      txid: charge.txid,
      valor: formatBacenMoney(paidAmount),
      valorLiquido: formatBacenMoney(valorLiquido),
      webhookResult,
    };
  }

  private async reconcileReceivedPixItem(
    tenantId: string,
    item: Record<string, unknown>
  ): Promise<{ processed: boolean; duplicate: boolean }> {
    const endToEndId = String(item.endToEndId ?? "").trim();
    if (!endToEndId) return { processed: false, duplicate: false };

    const isNew = await this.store.recordWebhookEventIfNew({
      eventId: `bacen-pix:${endToEndId}`,
      tenantId,
      event: "pix.received",
      companyId: this.preset.id,
      payloadJson: JSON.stringify(item),
      receivedAt: Date.now(),
    });
    if (!isNew) {
      return { processed: false, duplicate: true };
    }

    const txid = String(item.txid ?? "").trim();
    const valor = Number(item.valor ?? 0);
    const horario = String(item.horario ?? new Date().toISOString());
    const tributoObj = item.tributo as Record<string, unknown> | undefined;
    const cbsFromItem = extractTaxValue(tributoObj?.cbs);
    const ibsFromItem = extractTaxValue(tributoObj?.ibs);

    const charge = txid ? await this.store.getPixCharge(tenantId, txid) : null;
    const orderNumber = charge?.orderNumber ?? "";
    const cbsValor = cbsFromItem ?? charge?.cbsAmount ?? 0;
    const ibsValor = ibsFromItem ?? charge?.ibsAmount ?? 0;
    const valorLiquidoRaw = item.valorLiquido !== undefined ? Number(item.valorLiquido) : NaN;
    const valorLiquido = Number.isFinite(valorLiquidoRaw)
      ? Number(valorLiquidoRaw.toFixed(2))
      : Number(Math.max(0, valor - cbsValor - ibsValor).toFixed(2));
    const taxSplitDeducted = Number(Math.max(0, valor - valorLiquido).toFixed(2));

    if (charge) {
      await this.store.upsertPixCharge({
        ...charge,
        status: "CONCLUIDA",
        cbsAmount: cbsValor,
        ibsAmount: ibsValor,
        estimatedNetAmount: valorLiquido,
        endToEndId,
        updatedAt: Date.now(),
      });
    }

    await this.store.upsertPayment({
      tenantId,
      id: endToEndId,
      provider: "bacen-pix",
      externalReference: orderNumber || txid,
      status: "approved",
      statusDetail: charge ? `bacen_${charge.kind}_concluida` : "bacen_pix_received",
      paymentMethodId: "pix",
      paymentTypeId: "bank_transfer",
      transactionAmount: Number(valor.toFixed(2)),
      netReceivedAmount: valorLiquido,
      feeAmount: taxSplitDeducted,
      currencyId: "BRL",
      payerEmail: "",
      payerDocument: charge?.debtorDocument ?? "",
      dateApproved: horario,
      rawJson: JSON.stringify(item),
      syncedAt: Date.now(),
    });

    for (const listener of this.paymentListeners) {
      try {
        await listener(tenantId, {
          endToEndId,
          txid,
          orderNumber,
          valor: Number(valor.toFixed(2)),
          valorLiquido,
          horario,
          cbsValor,
          ibsValor,
        });
      } catch {
        // Never fail webhook ACK due to downstream notification listeners
      }
    }

    return { processed: true, duplicate: false };
  }

  private async applyChargeNotification(
    tenantId: string,
    kind: "cob" | "cobv",
    payload: Record<string, unknown>
  ): Promise<boolean> {
    const txid = String(payload.txid ?? "").trim();
    if (!txid) return false;

    const existing = await this.store.getPixCharge(tenantId, txid);
    const status = String(payload.status ?? existing?.status ?? "ATIVA");
    const tributoObj = payload.tributo as Record<string, unknown> | undefined;
    const cbsValor = extractTaxValue(tributoObj?.cbs) ?? existing?.cbsAmount ?? 0;
    const ibsValor = extractTaxValue(tributoObj?.ibs) ?? existing?.ibsAmount ?? 0;
    const docFiscal = tributoObj?.documentoFiscal as Record<string, unknown> | undefined;
    const fiscalKey =
      typeof docFiscal?.chaveDeAcesso === "string"
        ? docFiscal.chaveDeAcesso
        : existing?.fiscalAccessKey ?? "";
    const valorObj = payload.valor as Record<string, unknown> | undefined;
    const amount =
      valorObj?.original !== undefined ? Number(valorObj.original) : existing?.amount ?? 0;
    const estNetRaw =
      payload.valorLiquidoEstimado !== undefined ? Number(payload.valorLiquidoEstimado) : NaN;
    const estimatedNet = Number.isFinite(estNetRaw)
      ? Number(estNetRaw.toFixed(2))
      : Number(Math.max(0, amount - cbsValor - ibsValor).toFixed(2));

    const now = Date.now();
    await this.store.upsertPixCharge({
      tenantId,
      txid,
      kind,
      psp: existing?.psp ?? this.preset.id,
      status,
      orderNumber: existing?.orderNumber ?? "",
      pixKey: String(payload.chave ?? existing?.pixKey ?? ""),
      amount: Number(amount.toFixed(2)),
      cbsAmount: cbsValor,
      ibsAmount: ibsValor,
      estimatedNetAmount: estimatedNet,
      fiscalAccessKey: fiscalKey,
      dueDate: existing?.dueDate ?? "",
      expirationSeconds: existing?.expirationSeconds ?? 3600,
      debtorDocument: existing?.debtorDocument ?? "",
      debtorName: existing?.debtorName ?? "",
      locationUrl: String(payload.location ?? existing?.locationUrl ?? ""),
      pixCopiaECola: existing?.pixCopiaECola ?? "",
      endToEndId: existing?.endToEndId ?? "",
      rawJson: JSON.stringify(payload),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    return true;
  }

  private async resolveTaxSplit(params: {
    tenantId: string;
    orderNumber?: string;
    valor: number;
    explicit?: BacenPixTaxSplitInput;
    autoTaxSplit: boolean;
    taxRegime?: RtcRegime;
    uf?: string;
    municipio?: number;
  }): Promise<{
    cbsValor: number;
    ibsValor: number;
    estimatedNet: number;
    chaveDeAcesso: string;
    tributoRequest?: Record<string, unknown>;
    tributoResponse?: Record<string, unknown>;
  }> {
    let cbsValor = 0;
    let ibsValor = 0;
    let chaveDeAcesso = "";

    if (params.explicit) {
      cbsValor = Number(Math.max(0, params.explicit.cbsValor).toFixed(2));
      ibsValor = Number(Math.max(0, params.explicit.ibsValor).toFixed(2));
      chaveDeAcesso = (params.explicit.chaveDeAcesso ?? "").trim();
    } else if (params.autoTaxSplit && this.rtc) {
      const sim = await this.rtc.simulateTax({
        tenantId: params.tenantId,
        regime: params.taxRegime ?? "regime-regular",
        orderNumber: params.orderNumber,
        uf: params.uf,
        municipio: params.municipio,
        itens: params.orderNumber
          ? undefined
          : [{ numero: 1, ncm: "85167100", baseCalculo: params.valor }],
      });
      const resultObj = sim.result as Record<string, unknown> | undefined;
      const tot =
        ((resultObj?.total as Record<string, unknown> | undefined)?.tribCalc as
          | Record<string, unknown>
          | undefined)?.IBSCBSTot as Record<string, unknown> | undefined;
      const gCbs = tot?.gCBS as Record<string, unknown> | undefined;
      const gIbs = tot?.gIBS as Record<string, unknown> | undefined;
      cbsValor = Number(Number(gCbs?.vCBS ?? 0).toFixed(2));
      ibsValor = Number(Number(gIbs?.vIBS ?? 0).toFixed(2));

      if (params.orderNumber) {
        const orders = await this.store.searchOrders(params.tenantId, {
          numero: params.orderNumber,
          limit: 1,
        });
        const matched = orders[0];
        if (matched && typeof matched.nfe_chave === "string" && matched.nfe_chave.trim()) {
          chaveDeAcesso = matched.nfe_chave.trim();
        }
      }
    }

    if (chaveDeAcesso && !isValidFiscalAccessKey(chaveDeAcesso)) {
      throw new Error(
        `Invalid fiscal document chaveDeAcesso "${chaveDeAcesso}": must be 44..50 alphanumeric characters.`
      );
    }

    const totalTax = Number((cbsValor + ibsValor).toFixed(2));
    if (totalTax > params.valor) {
      throw new Error(
        `Split Tributário (CBS + IBS = ${formatBacenMoney(totalTax)}) cannot exceed charge amount (${formatBacenMoney(params.valor)}).`
      );
    }

    const estimatedNet = Number(Math.max(0, params.valor - totalTax).toFixed(2));

    if (!params.explicit && !params.autoTaxSplit) {
      return { cbsValor: 0, ibsValor: 0, estimatedNet, chaveDeAcesso: "" };
    }

    const tributoRequest: Record<string, unknown> = {
      ...(chaveDeAcesso ? { documentoFiscal: { chaveDeAcesso } } : {}),
      cbs: { informado: { valor: formatBacenMoney(cbsValor) } },
      ibs: { informado: { valor: formatBacenMoney(ibsValor) } },
    };
    const tributoResponse: Record<string, unknown> = {
      ...(chaveDeAcesso
        ? { documentoFiscal: { chaveDeAcesso, origem: "API_PIX" } }
        : {}),
      cbs: { informado: { valor: formatBacenMoney(cbsValor) } },
      ibs: { informado: { valor: formatBacenMoney(ibsValor) } },
    };

    return {
      cbsValor,
      ibsValor,
      estimatedNet,
      chaveDeAcesso,
      tributoRequest,
      tributoResponse,
    };
  }

  private getFetcher(): BacenPixFetcher {
    if (!this.fetcher) {
      this.fetcher = createMtlsPixFetcher(this.config);
    }
    return this.fetcher;
  }

  private async getAccessToken(tenantId: string, forceRefresh = false): Promise<string> {
    const tokenKey = `pix:${tenantId}`;
    if (!forceRefresh) {
      const stored = await this.store.getToken(tokenKey);
      if (stored && stored.expiresAt - Date.now() > 60_000) {
        return stored.accessToken;
      }
    }

    const inflight = this.tokenRefreshInFlight.get(tokenKey);
    if (inflight) return inflight;

    const promise = this.fetchOAuthToken(tokenKey).finally(() => {
      this.tokenRefreshInFlight.delete(tokenKey);
    });
    this.tokenRefreshInFlight.set(tokenKey, promise);
    return promise;
  }

  private async fetchOAuthToken(tokenKey: string): Promise<string> {
    const clientId = this.config.pixClientId ?? "";
    const clientSecret = this.config.pixClientSecret ?? "";
    const scope = this.preset.defaultScopes.join(" ");
    const headers: Record<string, string> = { Accept: "application/json" };
    let body: string;

    if (this.preset.oauthAuthStyle === "basic-json") {
      headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64")}`;
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({ grant_type: "client_credentials" });
    } else if (this.preset.oauthAuthStyle === "basic-form") {
      headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64")}`;
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams({
        grant_type: "client_credentials",
        scope,
      }).toString();
    } else {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "client_credentials",
        scope,
      }).toString();
    }

    const res = await this.getFetcher()(this.oauthTokenUrl, {
      method: "POST",
      headers,
      body,
    });
    const text = await res.text();
    if (!res.ok) {
      throw parseRfc7807Error(res.status, text);
    }

    const parsed = safeJsonParse(text) as Record<string, unknown>;
    const accessToken = String(parsed.access_token ?? "");
    if (!accessToken) {
      throw new BacenPixApiError({
        status: 502,
        title: "OAuth2 Token Missing",
        detail: "PSP OAuth2 response did not include 'access_token'.",
      });
    }

    const expiresInSec = Number(parsed.expires_in ?? 3600);
    const now = Date.now();
    await this.store.saveToken({
      tenantId: tokenKey,
      accessToken,
      refreshToken: "",
      tokenType: String(parsed.token_type ?? "Bearer"),
      scope: String(parsed.scope ?? scope),
      expiresAt: now + Math.max(60, expiresInSec) * 1000,
      refreshExpiresAt: now + Math.max(60, expiresInSec) * 1000,
      updatedAt: now,
    });
    return accessToken;
  }

  private async callLiveApi<T = unknown>(
    tenantId: string,
    method: string,
    relativePath: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {}
  ): Promise<T> {
    let token = await this.getAccessToken(tenantId, false);
    const fullUrl = this.appendPspParams(`${this.baseUrl}${relativePath}`);
    const bodyStr = body !== undefined ? JSON.stringify(body) : undefined;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(bodyStr !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(this.preset.requiresDeveloperAppKey && this.config.pixBbDevAppKey
          ? { "gw-dev-app-key": this.config.pixBbDevAppKey }
          : {}),
        ...extraHeaders,
      };

      const res = await this.getFetcher()(fullUrl, {
        method,
        headers,
        body: bodyStr,
      });
      const text = await res.text();

      if (res.ok) {
        return (text.trim() ? safeJsonParse(text) : {}) as T;
      }

      if (res.status === 401 && attempt === 1) {
        token = await this.getAccessToken(tenantId, true);
        continue;
      }

      if (res.status === 429 && attempt < 3) {
        const retryAfterSec = Number(res.headers?.get("retry-after") ?? "0");
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(retryAfterSec * 1000, 3000)
            : 250 * attempt;
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      throw parseRfc7807Error(res.status, text);
    }

    throw new BacenPixApiError({ status: 502, title: "Bacen Pix request failed after retries" });
  }

  private appendPspParams(rawUrl: string): string {
    if (!this.preset.requiresDeveloperAppKey || !this.config.pixBbDevAppKey) {
      return rawUrl;
    }
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has("gw-dev-app-key")) {
      parsed.searchParams.set("gw-dev-app-key", this.config.pixBbDevAppKey);
    }
    return parsed.toString();
  }
}

function buildValidatedDebtor(debtor: BacenPixDebtorInput): Record<string, unknown> {
  const nome = debtor.nome?.trim();
  if (!nome) {
    throw new Error("Debtor 'nome' is required.");
  }
  if (debtor.cpf && debtor.cnpj) {
    throw new Error("Bacen Pix forbids setting both 'devedor.cpf' and 'devedor.cnpj'.");
  }
  const out: Record<string, unknown> = { nome: nome.slice(0, 200) };

  if (debtor.cpf) {
    const cleanCpf = debtor.cpf.replace(/\D/g, "");
    if (!isValidCpf(cleanCpf)) {
      throw new Error(`Invalid debtor CPF "${debtor.cpf}": expected 11 numeric digits.`);
    }
    out.cpf = cleanCpf;
  } else if (debtor.cnpj) {
    const cleanCnpj = normalizePixDocument(debtor.cnpj);
    if (!isValidAlphanumericCnpj(cleanCnpj)) {
      throw new Error(
        `Invalid debtor CNPJ "${debtor.cnpj}": expected 14 alphanumeric chars (^[0-9A-Z]{14}$ per IN RFB 2229/2024).`
      );
    }
    out.cnpj = cleanCnpj;
  } else {
    throw new Error("Debtor must include either 'cpf' or 'cnpj' (numeric or alphanumeric).");
  }

  if (debtor.logradouro) out.logradouro = debtor.logradouro.trim().slice(0, 200);
  if (debtor.cidade) out.cidade = debtor.cidade.trim().slice(0, 200);
  if (debtor.uf) out.uf = debtor.uf.trim().toUpperCase().slice(0, 2);
  if (debtor.cep) out.cep = debtor.cep.replace(/\D/g, "").slice(0, 8);
  return out;
}

function parseRfc7807Error(status: number, rawBody: string): BacenPixApiError {
  const parsed = safeJsonParse(rawBody) as Record<string, unknown>;
  const violacoesRaw = Array.isArray(parsed.violacoes) ? parsed.violacoes : [];
  const violacoes: BacenPixViolation[] = violacoesRaw
    .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
    .map((v) => ({
      razao: String(v.razao ?? ""),
      propriedade: String(v.propriedade ?? ""),
    }));

  return new BacenPixApiError({
    status: typeof parsed.status === "number" ? parsed.status : status,
    type: typeof parsed.type === "string" ? parsed.type : undefined,
    title:
      typeof parsed.title === "string"
        ? parsed.title
        : typeof parsed.mensagem === "string"
          ? parsed.mensagem
          : `Bacen Pix API Error (HTTP ${status})`,
    detail:
      typeof parsed.detail === "string"
        ? parsed.detail
        : typeof parsed.error_description === "string"
          ? parsed.error_description
          : rawBody.slice(0, 240),
    violacoes,
  });
}

function extractTaxValue(node: unknown): number | null {
  if (!node || typeof node !== "object") return null;
  const obj = node as Record<string, unknown>;
  const corrigido = obj.corrigido as Record<string, unknown> | undefined;
  const informado = obj.informado as Record<string, unknown> | undefined;
  const rawVal = corrigido?.valor ?? informado?.valor;
  if (rawVal === undefined || rawVal === null) return null;
  const num = Number(rawVal);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : null;
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
