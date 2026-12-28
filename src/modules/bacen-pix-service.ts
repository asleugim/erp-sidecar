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
  generateSandboxRecId,
  generateSandboxSolicRecId,
  getPixPspPreset,
  isValidAlphanumericCnpj,
  isValidCpf,
  isValidFiscalAccessKey,
  isValidPixBatchId,
  isValidPixEndToEndId,
  isValidPixIspb,
  isValidPixRecId,
  isValidPixSolicRecId,
  isValidPixTxId,
  listPixPspPresets,
  normalizePixDocument,
  type PixPspPreset,
} from "../providers/pix-psps.js";
import { timingSafeStringEqual } from "../storage/crypto.js";
import type {
  PixChargeRecord,
  PixCobVBatchRecord,
  PixRecurrenceRecord,
  PixRecurringChargeRecord,
  StorageAdapter,
} from "../storage/types.js";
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

export type BacenPixMedNatureza =
  | "MED_OPERACIONAL"
  | "MED_FRAUDE"
  | "MED_PIX_AUTOMATICO"
  | "MED";

export interface BacenPixMedAlertEvent {
  endToEndId: string;
  rtrId: string;
  txid: string;
  orderNumber: string;
  valor: number;
  natureza: BacenPixMedNatureza;
  status: string;
  motivo: string;
  horario: string;
  psp: string;
}

export type BacenPixMedAlertListener = (
  tenantId: string,
  event: BacenPixMedAlertEvent
) => void | Promise<void>;

export type PixRecPeriodicidade =
  | "SEMANAL"
  | "MENSAL"
  | "TRIMESTRAL"
  | "SEMESTRAL"
  | "ANUAL";

export type PixRecRetryPolicy = "NAO_PERMITE" | "PERMITE_3R_7D";

export type PixRecReceiverAccountType = "CORRENTE" | "POUPANCA" | "PAGAMENTO";

export interface CreateRecInput {
  tenantId?: string;
  vinculo: {
    contrato: string;
    objeto?: string;
    devedor: {
      nome: string;
      cpf?: string;
      cnpj?: string; // Supports traditional & IN RFB 2229/2024 alphanumeric CNPJ
    };
  };
  calendario: {
    dataInicial: string; // YYYY-MM-DD
    dataFinal?: string; // YYYY-MM-DD
    periodicidade: PixRecPeriodicidade;
  };
  valor?: {
    valorRec?: number;
    valorMinimoRecebedor?: number;
  };
  recebedor?: {
    convenio?: string;
  };
  politicaRetentativa?: PixRecRetryPolicy;
  locId?: number;
  ativacao?: {
    dadosJornada?: {
      txid?: string;
    };
  };
}

export interface UpdateRecInput {
  tenantId?: string;
  idRec: string;
  status?: "CANCELADA";
  devedorNome?: string;
  locId?: number;
  dataInicial?: string;
  ativacao?: {
    dadosJornada?: {
      txid?: string;
    };
  };
}

export interface ListRecsInput {
  tenantId?: string;
  inicio?: string;
  fim?: string;
  status?: string;
  cpf?: string;
  cnpj?: string;
  convenio?: string;
  contractId?: string;
  limit?: number;
}

export interface CreateSolicRecInput {
  tenantId?: string;
  idRec: string;
  calendario: {
    dataExpiracaoSolicitacao: string; // RFC 3339 date-time
  };
  destinatario: {
    agencia?: string;
    conta: string;
    ispbParticipante: string; // 8-char alphanumeric ISPB (^[0-9A-Z]{8}$)
    cpf?: string;
    cnpj?: string; // 14-char numeric or alphanumeric CNPJ
  };
}

export interface CreateCobRInput {
  tenantId?: string;
  idRec: string;
  txid?: string;
  orderNumber?: string;
  valor: number;
  dataDeVencimento: string; // YYYY-MM-DD
  ajusteDiaUtil?: boolean; // default true
  infoAdicional?: string;
  recebedor: {
    agencia?: string;
    conta: string;
    tipoConta: PixRecReceiverAccountType;
  };
  devedor?: {
    email?: string;
    logradouro?: string;
    cidade?: string;
    uf?: string;
    cep?: string;
  };
  tributo?: BacenPixTaxSplitInput;
  autoTaxSplit?: boolean;
  taxRegime?: RtcRegime;
  uf?: string;
  municipio?: number;
  usePost?: boolean;
}

export interface UpdateCobRInput {
  tenantId?: string;
  txid: string;
  status: "CANCELADA";
}

export interface ListCobRsInput {
  tenantId?: string;
  inicio?: string;
  fim?: string;
  idRec?: string;
  status?: string;
  limit?: number;
}

export interface RetryCobRInput {
  tenantId?: string;
  txid: string;
  data: string; // YYYY-MM-DD
}

export interface LoteCobVItemInput {
  txid?: string;
  orderNumber?: string;
  valor: number;
  dataDeVencimento: string;
  validadeAposVencimento?: number;
  chave?: string;
  devedor: BacenPixDebtorInput;
  solicitacaoPagador?: string;
  multa?: { modalidade: 1 | 2; valorPerc: number };
  juros?: { modalidade: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8; valorPerc: number };
  abatimento?: { modalidade: 1 | 2; valorPerc: number };
  desconto?: { modalidade: 1 | 2 | 3 | 4 | 5 | 6; valorPerc: number };
  tributo?: BacenPixTaxSplitInput;
  autoTaxSplit?: boolean;
}

export interface UpsertLoteCobVInput {
  tenantId?: string;
  batchId: string | number;
  descricao: string;
  cobsv: LoteCobVItemInput[];
}

export interface LoteCobVItemResult {
  txid: string;
  status: "EM_PROCESSAMENTO" | "CRIADA" | "NEGADA";
  criacao?: string;
  problema?: {
    type: string;
    title: string;
    status: number;
    detail: string;
    violacoes: BacenPixViolation[];
  };
}

const VALID_REC_PERIODICIDADES = new Set<string>([
  "SEMANAL",
  "MENSAL",
  "TRIMESTRAL",
  "SEMESTRAL",
  "ANUAL",
]);
const VALID_REC_RETRY_POLICIES = new Set<string>(["NAO_PERMITE", "PERMITE_3R_7D"]);
const VALID_RECEIVER_ACCOUNT_TYPES = new Set<string>(["CORRENTE", "POUPANCA", "PAGAMENTO"]);
const MED_DEVOLUCAO_NATUREZAS = new Set<string>([
  "MED_OPERACIONAL",
  "MED_FRAUDE",
  "MED_PIX_AUTOMATICO",
]);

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
  private readonly medAlertListeners: BacenPixMedAlertListener[] = [];
  private readonly sandboxLocRecs = new Map<
    string,
    { id: number; location: string; tipo: "rec"; criacao: string; idRec?: string }
  >();
  private sandboxLocRecSeq = 7000;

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

  onMedAlert(listener: BacenPixMedAlertListener): void {
    this.medAlertListeners.push(listener);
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
    supportsPixAutomatico: true;
    supportsLoteCobV: true;
    supportsMedAlerts: true;
    supportedPspsCount: number;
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
      supportsPixAutomatico: true,
      supportsLoteCobV: true,
      supportsMedAlerts: true,
      supportedPspsCount: listPixPspPresets().length,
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
      const payments = await this.store.listPayments(tenantId, {
        limit: Math.max(input.itensPorPagina ?? 50, 200),
      });
      const bacenOnly = payments
        .filter((p) => p.provider === "bacen-pix")
        .map((p) => safeJsonParse(p.rawJson) as Record<string, unknown>)
        .filter((item) => {
          if (input.txid && String(item.txid ?? "").trim() !== input.txid.trim()) {
            return false;
          }
          const devs = Array.isArray(item.devolucoes) ? item.devolucoes : [];
          if (input.devolucaoPresente !== undefined) {
            if ((devs.length > 0) !== input.devolucaoPresente) return false;
          }
          if (input.finalidadeMED !== undefined) {
            const isMed = isMedPixItem(item);
            if (isMed !== input.finalidadeMED) return false;
          }
          return true;
        })
        .slice(0, input.itensPorPagina ?? 50);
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
      await this.reconcileReceivedPixItem(tenantId, item, {
        forceMedAlert: input.finalidadeMED === true,
      });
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
   * - `WebhookPixBody` (`{ pix: [...] }`) -> deduplicated by `endToEndId`, updates `pix_charges` & `sync_payments` + MED detection
   * - `WebhookCobBody` (`{ cobs: [...] }`) -> updates immediate charge status & tax split
   * - `WebhookCobVBody` (`{ cobsv: [...] }`) -> updates due-date charge status (incl. `CONCLUIDA_POR_OUTRO_ARRANJO`) & tax split
   * - `WebhookRecBody` (`{ recs: [...] }`) -> updates `pix_recurrences` (Pix Automático)
   * - `WebhookCobRBody` (`{ cobsr: [...] }`) -> updates `pix_recurring_charges` & reconciles nested `pix[]`
   * - Empty/handshake verification pings from PSPs during webhook registration -> HTTP 200 OK
   */
  async ingestWebhook(input: BacenPixWebhookIngestInput): Promise<{
    accepted: boolean;
    handshake?: boolean;
    processedPix: number;
    duplicatesSkipped: number;
    processedCobs: number;
    processedCobsv: number;
    processedRecs?: number;
    processedCobsr?: number;
    medAlertsTriggered?: number;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    this.assertWebhookToken(input.tokenHeader);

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
      (!Array.isArray(parsed.pix) &&
        !Array.isArray(parsed.cobs) &&
        !Array.isArray(parsed.cobsv) &&
        !Array.isArray(parsed.recs) &&
        !Array.isArray(parsed.cobsr))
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
    let processedRecs = 0;
    let processedCobsr = 0;
    let medAlertsTriggered = 0;

    if (Array.isArray(parsed.pix)) {
      for (const item of parsed.pix) {
        if (!item || typeof item !== "object") continue;
        const outcome = await this.reconcileReceivedPixItem(
          tenantId,
          item as Record<string, unknown>
        );
        if (outcome.duplicate) duplicatesSkipped++;
        else if (outcome.processed) processedPix++;
        medAlertsTriggered += outcome.medAlertsTriggered;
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

    if (Array.isArray(parsed.recs)) {
      for (const rec of parsed.recs) {
        if (!rec || typeof rec !== "object") continue;
        const updated = await this.applyRecurrenceNotification(
          tenantId,
          rec as Record<string, unknown>
        );
        if (updated) processedRecs++;
      }
    }

    if (Array.isArray(parsed.cobsr)) {
      for (const cobr of parsed.cobsr) {
        if (!cobr || typeof cobr !== "object") continue;
        const outcome = await this.applyRecurringChargeNotification(
          tenantId,
          cobr as Record<string, unknown>
        );
        if (outcome.updated) processedCobsr++;
        medAlertsTriggered += outcome.medAlertsTriggered;
      }
    }

    return {
      accepted: true,
      processedPix,
      duplicatesSkipped,
      processedCobs,
      processedCobsv,
      ...(processedRecs > 0 ? { processedRecs } : {}),
      ...(processedCobsr > 0 ? { processedCobsr } : {}),
      ...(medAlertsTriggered > 0 ? { medAlertsTriggered } : {}),
    };
  }

  // =========================================================================
  // Phase 2 — Pix Automático (/locrec, /rec, /solicrec, /cobr, webhooks)
  // =========================================================================

  /**
   * Creates a Pix Automático payload location (`POST /locrec`, `tipo: "rec"`).
   */
  async createRecurrenceLocation(params: { tenantId?: string } = {}): Promise<{
    mode: "live" | "sandbox";
    id: number;
    location: string;
    tipo: "rec";
    criacao: string;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (params.tenantId ?? "default").trim() || "default";
    if (!this.isLiveConfigured) {
      const id = ++this.sandboxLocRecSeq;
      const token = crypto.randomBytes(16).toString("hex");
      const criacao = new Date().toISOString();
      const location = `sandbox.pix.local/qr/v2/rec/${token}`;
      const entry = { id, location, tipo: "rec" as const, criacao };
      this.sandboxLocRecs.set(`${tenantId}:${id}`, entry);
      return { mode: "sandbox", ...entry, raw: entry };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(tenantId, "POST", "/locrec", {
      tipo: "rec",
    });
    return {
      mode: "live",
      id: Number(raw.id ?? 0),
      location: String(raw.location ?? ""),
      tipo: "rec",
      criacao: String(raw.criacao ?? new Date().toISOString()),
      raw,
    };
  }

  /**
   * Fetches a Pix Automático payload location (`GET /locrec/{id}`).
   */
  async getRecurrenceLocation(
    tenantId: string,
    id: number | string
  ): Promise<{ mode: "live" | "sandbox"; raw: Record<string, unknown> }> {
    const cleanId = Number(id);
    if (!Number.isInteger(cleanId) || cleanId <= 0) {
      throw new Error(`Invalid /locrec id "${id}": expected positive integer.`);
    }
    if (!this.isLiveConfigured) {
      const found = this.sandboxLocRecs.get(`${tenantId}:${cleanId}`);
      if (!found) {
        throw new BacenPixApiError({
          status: 404,
          title: "Location de recorrência não encontrada",
          detail: `locrec ${cleanId} não encontrada no sandbox local.`,
        });
      }
      return { mode: "sandbox", raw: { ...found } };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "GET",
      `/locrec/${encodeURIComponent(String(cleanId))}`
    );
    return { mode: "live", raw };
  }

  /**
   * Unlinks a recurrence from a payload location (`DELETE /locrec/{id}/idRec`).
   */
  async unlinkRecurrenceLocation(
    tenantId: string,
    id: number | string
  ): Promise<{ mode: "live" | "sandbox"; raw: Record<string, unknown> }> {
    const cleanId = Number(id);
    if (!Number.isInteger(cleanId) || cleanId <= 0) {
      throw new Error(`Invalid /locrec id "${id}": expected positive integer.`);
    }
    if (!this.isLiveConfigured) {
      const found = this.sandboxLocRecs.get(`${tenantId}:${cleanId}`);
      if (!found) {
        throw new BacenPixApiError({
          status: 404,
          title: "Location de recorrência não encontrada",
          detail: `locrec ${cleanId} não encontrada no sandbox local.`,
        });
      }
      delete found.idRec;
      return { mode: "sandbox", raw: { ...found } };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "DELETE",
      `/locrec/${encodeURIComponent(String(cleanId))}/idRec`
    );
    return { mode: "live", raw };
  }

  /**
   * Creates a Pix Automático recurrence mandate (`POST /rec`).
   * Validates alphanumeric CNPJ (IN RFB 2229/2024), mutually exclusive fixed/minimum value,
   * retry policy (`NAO_PERMITE` | `PERMITE_3R_7D`), and optional `recebedor.convenio`.
   */
  async createRecurrence(input: CreateRecInput): Promise<{
    mode: "live" | "sandbox";
    psp: string;
    idRec: string;
    status: string;
    recurrence: PixRecurrenceRecord;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const contrato = input.vinculo?.contrato?.trim() ?? "";
    if (!contrato || contrato.length > 35) {
      throw new Error("Required 'vinculo.contrato' (1..35 characters).");
    }
    const objeto = input.vinculo?.objeto?.trim();
    if (objeto && objeto.length > 35) {
      throw new Error("'vinculo.objeto' must have at most 35 characters.");
    }
    const devedorPayload = buildValidatedRecDebtor(input.vinculo?.devedor);

    const dataInicial = input.calendario?.dataInicial?.trim() ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dataInicial)) {
      throw new Error("Required 'calendario.dataInicial' in YYYY-MM-DD format.");
    }
    const dataFinal = input.calendario?.dataFinal?.trim();
    if (dataFinal && !/^\d{4}-\d{2}-\d{2}$/.test(dataFinal)) {
      throw new Error("'calendario.dataFinal' must be in YYYY-MM-DD format.");
    }
    const periodicidade = input.calendario?.periodicidade;
    if (!periodicidade || !VALID_REC_PERIODICIDADES.has(periodicidade)) {
      throw new Error(
        `Invalid 'calendario.periodicidade': expected one of ${Array.from(VALID_REC_PERIODICIDADES).join(", ")}.`
      );
    }

    const politicaRetentativa: PixRecRetryPolicy = input.politicaRetentativa ?? "NAO_PERMITE";
    if (!VALID_REC_RETRY_POLICIES.has(politicaRetentativa)) {
      throw new Error(
        `Invalid 'politicaRetentativa': expected NAO_PERMITE or PERMITE_3R_7D.`
      );
    }

    const fixedAmount =
      typeof input.valor?.valorRec === "number" ? Number(input.valor.valorRec.toFixed(2)) : null;
    const minAmount =
      typeof input.valor?.valorMinimoRecebedor === "number"
        ? Number(input.valor.valorMinimoRecebedor.toFixed(2))
        : null;
    if (fixedAmount !== null && minAmount !== null) {
      throw new Error(
        "Bacen Pix Automático forbids setting both 'valor.valorRec' and 'valor.valorMinimoRecebedor'."
      );
    }
    if (fixedAmount !== null && (!Number.isFinite(fixedAmount) || fixedAmount <= 0)) {
      throw new Error("'valor.valorRec' must be a positive number.");
    }
    if (minAmount !== null && (!Number.isFinite(minAmount) || minAmount <= 0)) {
      throw new Error("'valor.valorMinimoRecebedor' must be a positive number.");
    }

    const convenio = input.recebedor?.convenio?.trim() ?? "";
    if (convenio.length > 60) {
      throw new Error("'recebedor.convenio' must have at most 60 characters.");
    }

    const jornadaTxid = input.ativacao?.dadosJornada?.txid?.trim();
    if (jornadaTxid && !isValidPixTxId(jornadaTxid)) {
      throw new Error(
        `Invalid 'ativacao.dadosJornada.txid' "${jornadaTxid}": must be 26..35 alphanumeric characters.`
      );
    }

    const valorBody =
      fixedAmount !== null
        ? { valorRec: formatBacenMoney(fixedAmount) }
        : minAmount !== null
          ? { valorMinimoRecebedor: formatBacenMoney(minAmount) }
          : undefined;

    const requestBody: Record<string, unknown> = {
      vinculo: {
        contrato,
        ...(objeto ? { objeto } : {}),
        devedor: devedorPayload,
      },
      calendario: {
        dataInicial,
        ...(dataFinal ? { dataFinal } : {}),
        periodicidade,
      },
      ...(valorBody ? { valor: valorBody } : {}),
      ...(convenio ? { recebedor: { convenio } } : {}),
      politicaRetentativa,
      ...(input.locId !== undefined ? { loc: { id: input.locId } } : {}),
      ...(jornadaTxid ? { ativacao: { dadosJornada: { txid: jornadaTxid } } } : {}),
    };

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    let rawResponse: Record<string, unknown>;
    let idRec: string;
    let status = "CRIADA";
    let locId: number | null = input.locId ?? null;
    let locationUrl = "";

    if (!this.isLiveConfigured) {
      idRec = generateSandboxRecId(politicaRetentativa);
      if (locId !== null) {
        const locEntry = this.sandboxLocRecs.get(`${tenantId}:${locId}`);
        if (locEntry) {
          locEntry.idRec = idRec;
          locationUrl = locEntry.location;
        }
      } else {
        const autoLoc = await this.createRecurrenceLocation({ tenantId });
        locId = autoLoc.id;
        locationUrl = autoLoc.location;
        const locEntry = this.sandboxLocRecs.get(`${tenantId}:${locId}`);
        if (locEntry) locEntry.idRec = idRec;
      }

      rawResponse = {
        idRec,
        ...requestBody,
        loc: {
          id: locId,
          location: locationUrl,
          criacao: nowIso,
        },
        status,
        atualizacao: [{ status, data: nowIso }],
      };
    } else {
      rawResponse = await this.callLiveApi<Record<string, unknown>>(
        tenantId,
        "POST",
        "/rec",
        requestBody
      );
      idRec = String(rawResponse.idRec ?? "").trim();
      status = String(rawResponse.status ?? "CRIADA");
      const locObj = rawResponse.loc as Record<string, unknown> | undefined;
      if (locObj?.id !== undefined) locId = Number(locObj.id);
      if (typeof locObj?.location === "string") locationUrl = locObj.location;
    }

    const record: PixRecurrenceRecord = {
      tenantId,
      idRec,
      psp: this.preset.id,
      status,
      contractId: contrato,
      contractObject: objeto ?? "",
      convenio,
      periodicidade,
      startDate: dataInicial,
      endDate: dataFinal ?? "",
      fixedAmount,
      minAmount,
      retryPolicy: politicaRetentativa,
      debtorDocument: String(devedorPayload.cnpj ?? devedorPayload.cpf ?? ""),
      debtorName: String(devedorPayload.nome ?? ""),
      payerIspb: "",
      locId,
      locationUrl,
      solicRecId: "",
      solicRecStatus: "",
      rejectionCode: "",
      rejectionReason: "",
      rawJson: JSON.stringify(rawResponse),
      createdAt: now,
      updatedAt: now,
    };
    await this.store.upsertPixRecurrence(record);

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      psp: this.preset.id,
      idRec,
      status,
      recurrence: record,
      raw: rawResponse,
    };
  }

  /**
   * Fetches a Pix Automático recurrence (`GET /rec/{idRec}`, optional `?txid=`).
   */
  async getRecurrence(
    tenantId: string,
    idRec: string,
    txid?: string
  ): Promise<{ mode: "live" | "sandbox"; recurrence: PixRecurrenceRecord | null; raw: Record<string, unknown> }> {
    const cleanIdRec = idRec.trim();
    if (!isValidPixRecId(cleanIdRec)) {
      throw new Error(`Invalid Bacen Pix idRec "${cleanIdRec}": expected 29-char R[R|N]... identifier.`);
    }
    if (txid && !isValidPixTxId(txid.trim())) {
      throw new Error(`Invalid txid "${txid}" for GET /rec/{idRec}.`);
    }

    if (!this.isLiveConfigured) {
      const local = await this.store.getPixRecurrence(tenantId, cleanIdRec);
      if (!local) {
        throw new BacenPixApiError({
          status: 404,
          title: "Recorrência não encontrada",
          detail: `idRec "${cleanIdRec}" não encontrado no sandbox local.`,
        });
      }
      return {
        mode: "sandbox",
        recurrence: local,
        raw: safeJsonParse(local.rawJson) as Record<string, unknown>,
      };
    }

    const qs = txid ? `?txid=${encodeURIComponent(txid.trim())}` : "";
    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "GET",
      `/rec/${encodeURIComponent(cleanIdRec)}${qs}`
    );
    const updated = await this.syncRecurrenceFromPayload(tenantId, cleanIdRec, raw);
    return { mode: "live", recurrence: updated, raw };
  }

  /**
   * Lists Pix Automático recurrences (`GET /rec`).
   */
  async listRecurrences(input: ListRecsInput = {}): Promise<{
    mode: "live" | "sandbox";
    count: number;
    recurrences: PixRecurrenceRecord[];
    raw?: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    if (!this.isLiveConfigured) {
      const list = await this.store.listPixRecurrences(tenantId, {
        status: input.status,
        contractId: input.contractId,
        convenio: input.convenio,
        limit: input.limit ?? 50,
      });
      return { mode: "sandbox", count: list.length, recurrences: list };
    }

    const nowIso = new Date().toISOString();
    const defaultStart = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const qs = new URLSearchParams({
      inicio: input.inicio ?? defaultStart,
      fim: input.fim ?? nowIso,
    });
    if (input.status) qs.set("status", input.status.toUpperCase());
    if (input.cpf) qs.set("cpf", input.cpf.replace(/\D/g, ""));
    if (input.cnpj) qs.set("cnpj", normalizePixDocument(input.cnpj));
    if (input.convenio) qs.set("convenio", input.convenio);
    if (input.limit) qs.set("paginacao.itensPorPagina", String(input.limit));

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "GET",
      `/rec?${qs.toString()}`
    );
    const recs = Array.isArray(raw.recs) ? raw.recs : [];
    const synced: PixRecurrenceRecord[] = [];
    for (const item of recs) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const id = String(obj.idRec ?? "").trim();
      if (!id) continue;
      synced.push(await this.syncRecurrenceFromPayload(tenantId, id, obj));
    }
    return { mode: "live", count: synced.length, recurrences: synced, raw };
  }

  /**
   * Updates or cancels a Pix Automático recurrence (`PATCH /rec/{idRec}`).
   */
  async updateRecurrence(input: UpdateRecInput): Promise<{
    mode: "live" | "sandbox";
    idRec: string;
    status: string;
    recurrence: PixRecurrenceRecord;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const idRec = input.idRec.trim();
    if (!isValidPixRecId(idRec)) {
      throw new Error(`Invalid Bacen Pix idRec "${idRec}".`);
    }

    const patchBody: Record<string, unknown> = {};
    if (input.status) {
      if (input.status !== "CANCELADA") {
        throw new Error('PATCH /rec/{idRec} only supports status "CANCELADA".');
      }
      patchBody.status = "CANCELADA";
    }
    if (input.devedorNome) {
      patchBody.vinculo = { devedor: { nome: input.devedorNome.trim().slice(0, 140) } };
    }
    if (input.locId !== undefined) {
      patchBody.loc = { id: input.locId };
    }
    if (input.dataInicial) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dataInicial)) {
        throw new Error("'dataInicial' must be in YYYY-MM-DD format.");
      }
      patchBody.calendario = { dataInicial: input.dataInicial };
    }
    if (input.ativacao?.dadosJornada?.txid) {
      const jTx = input.ativacao.dadosJornada.txid.trim();
      if (!isValidPixTxId(jTx)) {
        throw new Error(`Invalid 'ativacao.dadosJornada.txid' "${jTx}".`);
      }
      patchBody.ativacao = { dadosJornada: { txid: jTx } };
    }
    if (Object.keys(patchBody).length === 0) {
      throw new Error("PATCH /rec/{idRec} requires at least one updatable field.");
    }

    if (!this.isLiveConfigured) {
      const existing = await this.store.getPixRecurrence(tenantId, idRec);
      if (!existing) {
        throw new BacenPixApiError({
          status: 404,
          title: "Recorrência não encontrada",
          detail: `idRec "${idRec}" não encontrado no sandbox local.`,
        });
      }
      const prevRaw = safeJsonParse(existing.rawJson) as Record<string, unknown>;
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const nextStatus = input.status ?? existing.status;
      const atualizacao = Array.isArray(prevRaw.atualizacao) ? [...prevRaw.atualizacao] : [];
      if (input.status && input.status !== existing.status) {
        atualizacao.push({ status: nextStatus, data: nowIso });
      }
      const updatedRaw: Record<string, unknown> = {
        ...prevRaw,
        ...patchBody,
        status: nextStatus,
        atualizacao,
        ...(input.status === "CANCELADA"
          ? {
              encerramento: {
                cancelamento: {
                  solicitante: "USUARIO_RECEBEDOR",
                  codigo: "SLCR",
                  descricao: "Recorrência cancelada pelo usuário recebedor.",
                },
              },
            }
          : {}),
      };
      const updatedRecord: PixRecurrenceRecord = {
        ...existing,
        status: nextStatus,
        debtorName: input.devedorNome ? input.devedorNome.trim().slice(0, 140) : existing.debtorName,
        startDate: input.dataInicial ?? existing.startDate,
        locId: input.locId !== undefined ? input.locId : existing.locId,
        rawJson: JSON.stringify(updatedRaw),
        updatedAt: now,
      };
      await this.store.upsertPixRecurrence(updatedRecord);
      return {
        mode: "sandbox",
        idRec,
        status: nextStatus,
        recurrence: updatedRecord,
        raw: updatedRaw,
      };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "PATCH",
      `/rec/${encodeURIComponent(idRec)}`,
      patchBody
    );
    const updated = await this.syncRecurrenceFromPayload(tenantId, idRec, raw);
    return {
      mode: "live",
      idRec,
      status: updated.status,
      recurrence: updated,
      raw,
    };
  }

  /**
   * Initiates a Pix Automático consent request (`POST /solicrec`) to a payer's PSP.
   * Validates alphanumeric ISPB (`^[0-9A-Z]{8}$`) and CPF / alphanumeric CNPJ (`^[0-9A-Z]{14}$`).
   */
  async createRecurrenceRequest(input: CreateSolicRecInput): Promise<{
    mode: "live" | "sandbox";
    idSolicRec: string;
    idRec: string;
    status: string;
    rejectionCode: string;
    rejectionReason: string;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const idRec = input.idRec.trim();
    if (!isValidPixRecId(idRec)) {
      throw new Error(`Invalid Bacen Pix idRec "${idRec}".`);
    }
    const exp = input.calendario?.dataExpiracaoSolicitacao?.trim() ?? "";
    if (!exp || Number.isNaN(Date.parse(exp))) {
      throw new Error("Required valid RFC 3339 'calendario.dataExpiracaoSolicitacao'.");
    }

    const dest = input.destinatario;
    if (!dest || !dest.conta?.trim()) {
      throw new Error("Required 'destinatario.conta'.");
    }
    const ispb = (dest.ispbParticipante ?? "").trim().toUpperCase();
    if (!isValidPixIspb(ispb)) {
      throw new Error(
        `Invalid 'destinatario.ispbParticipante' "${dest.ispbParticipante}": expected 8 alphanumeric chars (^[0-9A-Z]{8}$).`
      );
    }
    if (dest.cpf && dest.cnpj) {
      throw new Error("Bacen /solicrec forbids setting both 'destinatario.cpf' and 'destinatario.cnpj'.");
    }
    const destBody: Record<string, unknown> = {
      ...(dest.agencia ? { agencia: dest.agencia.trim().slice(0, 4) } : {}),
      conta: dest.conta.trim().slice(0, 20),
      ispbParticipante: ispb,
    };
    if (dest.cpf) {
      const cleanCpf = dest.cpf.replace(/\D/g, "");
      if (!isValidCpf(cleanCpf)) {
        throw new Error(`Invalid 'destinatario.cpf' "${dest.cpf}".`);
      }
      destBody.cpf = cleanCpf;
    } else if (dest.cnpj) {
      const cleanCnpj = normalizePixDocument(dest.cnpj);
      if (!isValidAlphanumericCnpj(cleanCnpj)) {
        throw new Error(
          `Invalid 'destinatario.cnpj' "${dest.cnpj}": expected 14 alphanumeric chars (^[0-9A-Z]{14}$).`
        );
      }
      destBody.cnpj = cleanCnpj;
    } else {
      throw new Error("Required either 'destinatario.cpf' or 'destinatario.cnpj'.");
    }

    const requestBody = {
      idRec,
      calendario: { dataExpiracaoSolicitacao: exp },
      destinatario: destBody,
    };

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    let rawResponse: Record<string, unknown>;

    if (!this.isLiveConfigured) {
      const existingRec = await this.store.getPixRecurrence(tenantId, idRec);
      if (!existingRec) {
        throw new BacenPixApiError({
          status: 404,
          title: "Recorrência não encontrada",
          detail: `idRec "${idRec}" não encontrado no sandbox local.`,
        });
      }
      const idSolicRec = generateSandboxSolicRecId(ispb);
      rawResponse = {
        idSolicRec,
        idRec,
        calendario: {
          dataExpiracaoSolicitacao: exp,
        },
        destinatario: destBody,
        status: "ENVIADA",
        atualizacao: [
          { status: "CRIADA", data: nowIso },
          { status: "ENVIADA", data: nowIso },
        ],
      };
    } else {
      rawResponse = await this.callLiveApi<Record<string, unknown>>(
        tenantId,
        "POST",
        "/solicrec",
        requestBody
      );
    }

    const idSolicRec = String(rawResponse.idSolicRec ?? "").trim();
    const status = String(rawResponse.status ?? "CRIADA");
    const { rejectionCode, rejectionReason } = extractRecRejectionDetails(rawResponse);

    const existingRec = await this.store.getPixRecurrence(tenantId, idRec);
    if (existingRec) {
      await this.store.upsertPixRecurrence({
        ...existingRec,
        payerIspb: ispb,
        solicRecId: idSolicRec,
        solicRecStatus: status,
        rejectionCode: rejectionCode || existingRec.rejectionCode,
        rejectionReason: rejectionReason || existingRec.rejectionReason,
        rawJson: JSON.stringify({
          ...(safeJsonParse(existingRec.rawJson) as Record<string, unknown>),
          solicRec: rawResponse,
        }),
        updatedAt: now,
      });
    }

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      idSolicRec,
      idRec,
      status,
      rejectionCode,
      rejectionReason,
      raw: rawResponse,
    };
  }

  /**
   * Inspects a recurrence consent request (`GET /solicrec/{idSolicRec}`),
   * surfacing `encerramento.rejeicao.codigo` (incl. `AP15`) and `motivo`.
   */
  async getRecurrenceRequest(
    tenantId: string,
    idSolicRec: string
  ): Promise<{
    mode: "live" | "sandbox";
    idSolicRec: string;
    idRec: string;
    status: string;
    rejectionCode: string;
    rejectionReason: string;
    raw: Record<string, unknown>;
  }> {
    const cleanId = idSolicRec.trim();
    if (!isValidPixSolicRecId(cleanId)) {
      throw new Error(`Invalid Bacen Pix idSolicRec "${cleanId}": expected 29-char SC... identifier.`);
    }

    if (!this.isLiveConfigured) {
      const rec = await this.store.getPixRecurrenceBySolicRecId(tenantId, cleanId);
      if (!rec) {
        throw new BacenPixApiError({
          status: 404,
          title: "Solicitação de recorrência não encontrada",
          detail: `idSolicRec "${cleanId}" não encontrada no sandbox local.`,
        });
      }
      const parsedRec = safeJsonParse(rec.rawJson) as Record<string, unknown>;
      const solicObj = (parsedRec.solicRec as Record<string, unknown> | undefined) ?? {
        idSolicRec: cleanId,
        idRec: rec.idRec,
        status: rec.solicRecStatus || "ENVIADA",
      };
      const { rejectionCode, rejectionReason } = extractRecRejectionDetails(solicObj);
      return {
        mode: "sandbox",
        idSolicRec: cleanId,
        idRec: rec.idRec,
        status: String(solicObj.status ?? rec.solicRecStatus),
        rejectionCode: rejectionCode || rec.rejectionCode,
        rejectionReason: rejectionReason || rec.rejectionReason,
        raw: solicObj,
      };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "GET",
      `/solicrec/${encodeURIComponent(cleanId)}`
    );
    const idRec = String(raw.idRec ?? "").trim();
    const status = String(raw.status ?? "");
    const { rejectionCode, rejectionReason } = extractRecRejectionDetails(raw);

    if (idRec) {
      const existingRec = await this.store.getPixRecurrence(tenantId, idRec);
      if (existingRec) {
        await this.store.upsertPixRecurrence({
          ...existingRec,
          solicRecId: cleanId,
          solicRecStatus: status || existingRec.solicRecStatus,
          rejectionCode: rejectionCode || existingRec.rejectionCode,
          rejectionReason: rejectionReason || existingRec.rejectionReason,
          rawJson: JSON.stringify({
            ...(safeJsonParse(existingRec.rawJson) as Record<string, unknown>),
            solicRec: raw,
          }),
          updatedAt: Date.now(),
        });
      }
    }

    return {
      mode: "live",
      idSolicRec: cleanId,
      idRec,
      status,
      rejectionCode,
      rejectionReason,
      raw,
    };
  }

  /**
   * Cancels a recurrence consent request (`PATCH /solicrec/{idSolicRec}`, `status: "CANCELADA"`).
   */
  async cancelRecurrenceRequest(
    tenantId: string,
    idSolicRec: string
  ): Promise<{
    mode: "live" | "sandbox";
    idSolicRec: string;
    idRec: string;
    status: string;
    raw: Record<string, unknown>;
  }> {
    const cleanId = idSolicRec.trim();
    if (!isValidPixSolicRecId(cleanId)) {
      throw new Error(`Invalid Bacen Pix idSolicRec "${cleanId}".`);
    }

    if (!this.isLiveConfigured) {
      const rec = await this.store.getPixRecurrenceBySolicRecId(tenantId, cleanId);
      if (!rec) {
        throw new BacenPixApiError({
          status: 404,
          title: "Solicitação de recorrência não encontrada",
          detail: `idSolicRec "${cleanId}" não encontrada no sandbox local.`,
        });
      }
      const parsedRec = safeJsonParse(rec.rawJson) as Record<string, unknown>;
      const prevSolic = (parsedRec.solicRec as Record<string, unknown> | undefined) ?? {
        idSolicRec: cleanId,
        idRec: rec.idRec,
      };
      const now = Date.now();
      const updatedSolic: Record<string, unknown> = {
        ...prevSolic,
        status: "CANCELADA",
        atualizacao: [
          ...(Array.isArray(prevSolic.atualizacao) ? prevSolic.atualizacao : []),
          { status: "CANCELADA", data: new Date(now).toISOString() },
        ],
      };
      await this.store.upsertPixRecurrence({
        ...rec,
        solicRecStatus: "CANCELADA",
        rawJson: JSON.stringify({ ...parsedRec, solicRec: updatedSolic }),
        updatedAt: now,
      });
      return {
        mode: "sandbox",
        idSolicRec: cleanId,
        idRec: rec.idRec,
        status: "CANCELADA",
        raw: updatedSolic,
      };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "PATCH",
      `/solicrec/${encodeURIComponent(cleanId)}`,
      { status: "CANCELADA" }
    );
    const idRec = String(raw.idRec ?? "").trim();
    const status = String(raw.status ?? "CANCELADA");
    if (idRec) {
      const existingRec = await this.store.getPixRecurrence(tenantId, idRec);
      if (existingRec) {
        await this.store.upsertPixRecurrence({
          ...existingRec,
          solicRecId: cleanId,
          solicRecStatus: status,
          updatedAt: Date.now(),
        });
      }
    }
    return { mode: "live", idSolicRec: cleanId, idRec, status, raw };
  }

  /**
   * Schedules a Pix Automático recurring charge (`PUT /cobr/{txid}` or `POST /cobr`)
   * with `ajusteDiaUtil`, v2.11.0 Split Tributário (`tributo` / `autoTaxSplit` via RTC),
   * and `valorLiquidoEstimado`.
   */
  async createRecurringCharge(input: CreateCobRInput): Promise<{
    mode: "live" | "sandbox";
    psp: string;
    txid: string;
    idRec: string;
    status: string;
    dataDeVencimento: string;
    ajusteDiaUtil: boolean;
    valorOriginal: string;
    valorLiquidoEstimado: string;
    tributo?: Record<string, unknown>;
    charge: PixRecurringChargeRecord;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const idRec = input.idRec.trim();
    if (!isValidPixRecId(idRec)) {
      throw new Error(`Invalid Bacen Pix idRec "${idRec}".`);
    }
    if (!Number.isFinite(input.valor) || input.valor <= 0) {
      throw new Error("Required positive monetary field 'valor'.");
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dataDeVencimento)) {
      throw new Error("Required 'dataDeVencimento' in YYYY-MM-DD format.");
    }
    if (!input.recebedor || !input.recebedor.conta?.trim()) {
      throw new Error("Required 'recebedor.conta' for /cobr.");
    }
    if (!VALID_RECEIVER_ACCOUNT_TYPES.has(input.recebedor.tipoConta)) {
      throw new Error(
        `Invalid 'recebedor.tipoConta': expected CORRENTE, POUPANCA, or PAGAMENTO.`
      );
    }

    const txid = input.txid?.trim() || generatePixTxId(input.orderNumber);
    if (!isValidPixTxId(txid)) {
      throw new Error(
        `Invalid Bacen Pix txid "${txid}": must be 26..35 alphanumeric characters [a-zA-Z0-9].`
      );
    }

    const ajusteDiaUtil = input.ajusteDiaUtil !== false;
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

    const recebedorBody: Record<string, unknown> = {
      ...(input.recebedor.agencia ? { agencia: input.recebedor.agencia.trim().slice(0, 4) } : {}),
      conta: input.recebedor.conta.trim().slice(0, 20),
      tipoConta: input.recebedor.tipoConta,
    };

    const devedorBody =
      input.devedor && Object.keys(input.devedor).length > 0
        ? {
            ...(input.devedor.email ? { email: input.devedor.email.trim() } : {}),
            ...(input.devedor.logradouro
              ? { logradouro: input.devedor.logradouro.trim().slice(0, 200) }
              : {}),
            ...(input.devedor.cidade ? { cidade: input.devedor.cidade.trim().slice(0, 200) } : {}),
            ...(input.devedor.uf ? { uf: input.devedor.uf.trim().toUpperCase().slice(0, 2) } : {}),
            ...(input.devedor.cep ? { cep: input.devedor.cep.replace(/\D/g, "").slice(0, 8) } : {}),
          }
        : undefined;

    const requestBody: Record<string, unknown> = {
      idRec,
      ...(input.infoAdicional ? { infoAdicional: input.infoAdicional.slice(0, 140) } : {}),
      calendario: {
        dataDeVencimento: input.dataDeVencimento,
      },
      valor: {
        original: formatBacenMoney(input.valor),
      },
      ajusteDiaUtil,
      recebedor: recebedorBody,
      ...(devedorBody && Object.keys(devedorBody).length > 0 ? { devedor: devedorBody } : {}),
      ...(taxSplit.tributoRequest ? { tributo: taxSplit.tributoRequest } : {}),
    };

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    let rawResponse: Record<string, unknown>;
    let resolvedTxid = txid;
    let status = "ATIVA";

    if (!this.isLiveConfigured) {
      const rec = await this.store.getPixRecurrence(tenantId, idRec);
      if (!rec) {
        throw new BacenPixApiError({
          status: 404,
          title: "Recorrência não encontrada",
          detail: `idRec "${idRec}" não encontrado no sandbox local.`,
        });
      }
      if (rec.status === "CANCELADA" || rec.status === "REJEITADA" || rec.status === "EXPIRADA") {
        throw new BacenPixApiError({
          status: 400,
          title: "Operação inválida para cobrança recorrente",
          detail: `Não é possível agendar /cobr para recorrência com status ${rec.status}.`,
          violacoes: [
            {
              razao: `Recorrência ${idRec} encontra-se no status ${rec.status}.`,
              propriedade: "idRec",
            },
          ],
        });
      }
      const initialE2eId = generateSandboxEndToEndId("00000000");
      rawResponse = {
        ...requestBody,
        txid,
        status,
        politicaRetentativa: rec.retryPolicy,
        valorLiquidoEstimado: formatBacenMoney(taxSplit.estimatedNet),
        ...(taxSplit.tributoResponse ? { tributo: taxSplit.tributoResponse } : {}),
        atualizacao: [
          { status: "CRIADA", data: nowIso },
          { status: "ATIVA", data: nowIso },
        ],
        tentativas: [
          {
            dataLiquidacao: input.dataDeVencimento,
            tipo: "AGND",
            status: "AGENDADA",
            endToEndId: initialE2eId,
            atualizacao: [{ status: "AGENDADA", data: nowIso }],
          },
        ],
      };
    } else {
      rawResponse = input.usePost
        ? await this.callLiveApi<Record<string, unknown>>(tenantId, "POST", "/cobr", requestBody)
        : await this.callLiveApi<Record<string, unknown>>(
            tenantId,
            "PUT",
            `/cobr/${encodeURIComponent(txid)}`,
            requestBody
          );
      resolvedTxid = String(rawResponse.txid ?? txid).trim() || txid;
      status = String(rawResponse.status ?? "CRIADA");
    }

    const tentativasSummary = summarizeCobRTentativas(rawResponse.tentativas);
    const estNetApi =
      typeof rawResponse.valorLiquidoEstimado === "string"
        ? Number(rawResponse.valorLiquidoEstimado)
        : taxSplit.estimatedNet;
    const estimatedNet = Number.isFinite(estNetApi)
      ? Number(estNetApi.toFixed(2))
      : taxSplit.estimatedNet;

    const record: PixRecurringChargeRecord = {
      tenantId,
      txid: resolvedTxid,
      idRec,
      psp: this.preset.id,
      status,
      orderNumber: (input.orderNumber ?? "").trim(),
      dueDate: input.dataDeVencimento,
      adjustBusinessDay: ajusteDiaUtil,
      amount: Number(input.valor.toFixed(2)),
      cbsAmount: taxSplit.cbsValor,
      ibsAmount: taxSplit.ibsValor,
      estimatedNetAmount: estimatedNet,
      fiscalAccessKey: taxSplit.chaveDeAcesso,
      attemptsCount: tentativasSummary.count,
      lastAttemptStatus: tentativasSummary.lastStatus,
      lastRejectionCode: tentativasSummary.lastRejectionCode,
      lastRejectionDesc: tentativasSummary.lastRejectionDesc,
      lastSettlementDate: tentativasSummary.lastSettlementDate,
      endToEndId: tentativasSummary.endToEndId,
      rawJson: JSON.stringify(rawResponse),
      createdAt: now,
      updatedAt: now,
    };
    await this.store.upsertPixRecurringCharge(record);

    return {
      mode: this.isLiveConfigured ? "live" : "sandbox",
      psp: this.preset.id,
      txid: resolvedTxid,
      idRec,
      status,
      dataDeVencimento: input.dataDeVencimento,
      ajusteDiaUtil,
      valorOriginal: formatBacenMoney(record.amount),
      valorLiquidoEstimado: formatBacenMoney(record.estimatedNetAmount),
      ...(taxSplit.tributoResponse ? { tributo: taxSplit.tributoResponse } : {}),
      charge: record,
      raw: rawResponse,
    };
  }

  /**
   * Fetches a recurring charge (`GET /cobr/{txid}`).
   */
  async getRecurringCharge(
    tenantId: string,
    txid: string
  ): Promise<{ mode: "live" | "sandbox"; charge: PixRecurringChargeRecord | null; raw: Record<string, unknown> }> {
    const cleanTxid = txid.trim();
    if (!isValidPixTxId(cleanTxid)) {
      throw new Error(`Invalid Bacen Pix txid "${cleanTxid}".`);
    }
    if (!this.isLiveConfigured) {
      const local = await this.store.getPixRecurringCharge(tenantId, cleanTxid);
      if (!local) {
        throw new BacenPixApiError({
          status: 404,
          title: "Cobrança recorrente não encontrada",
          detail: `txid "${cleanTxid}" não encontrado no sandbox local.`,
        });
      }
      return {
        mode: "sandbox",
        charge: local,
        raw: safeJsonParse(local.rawJson) as Record<string, unknown>,
      };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "GET",
      `/cobr/${encodeURIComponent(cleanTxid)}`
    );
    const outcome = await this.applyRecurringChargeNotification(tenantId, raw);
    return { mode: "live", charge: outcome.record, raw };
  }

  /**
   * Lists recurring charges (`GET /cobr`).
   */
  async listRecurringCharges(input: ListCobRsInput = {}): Promise<{
    mode: "live" | "sandbox";
    count: number;
    charges: PixRecurringChargeRecord[];
    raw?: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    if (!this.isLiveConfigured) {
      const list = await this.store.listPixRecurringCharges(tenantId, {
        idRec: input.idRec,
        status: input.status,
        limit: input.limit ?? 50,
      });
      return { mode: "sandbox", count: list.length, charges: list };
    }

    const nowIso = new Date().toISOString();
    const defaultStart = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const qs = new URLSearchParams({
      inicio: input.inicio ?? defaultStart,
      fim: input.fim ?? nowIso,
    });
    if (input.idRec) qs.set("idRec", input.idRec.trim());
    if (input.status) qs.set("status", input.status.toUpperCase());
    if (input.limit) qs.set("paginacao.itensPorPagina", String(input.limit));

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "GET",
      `/cobr?${qs.toString()}`
    );
    const items = Array.isArray(raw.cobsr) ? raw.cobsr : [];
    const synced: PixRecurringChargeRecord[] = [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const outcome = await this.applyRecurringChargeNotification(
        tenantId,
        item as Record<string, unknown>
      );
      if (outcome.record) synced.push(outcome.record);
    }
    return { mode: "live", count: synced.length, charges: synced, raw };
  }

  /**
   * Cancels a recurring charge (`PATCH /cobr/{txid}`, `{ status: "CANCELADA" }`).
   */
  async updateRecurringCharge(input: UpdateCobRInput): Promise<{
    mode: "live" | "sandbox";
    txid: string;
    status: string;
    charge: PixRecurringChargeRecord;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const txid = input.txid.trim();
    if (!isValidPixTxId(txid)) {
      throw new Error(`Invalid Bacen Pix txid "${txid}".`);
    }
    if (input.status !== "CANCELADA") {
      throw new Error('PATCH /cobr/{txid} only supports status "CANCELADA".');
    }

    if (!this.isLiveConfigured) {
      const existing = await this.store.getPixRecurringCharge(tenantId, txid);
      if (!existing) {
        throw new BacenPixApiError({
          status: 404,
          title: "Cobrança recorrente não encontrada",
          detail: `txid "${txid}" não encontrado no sandbox local.`,
        });
      }
      const prevRaw = safeJsonParse(existing.rawJson) as Record<string, unknown>;
      const now = Date.now();
      const updatedRaw: Record<string, unknown> = {
        ...prevRaw,
        status: "CANCELADA",
        atualizacao: [
          ...(Array.isArray(prevRaw.atualizacao) ? prevRaw.atualizacao : []),
          { status: "CANCELADA", data: new Date(now).toISOString() },
        ],
      };
      const updated: PixRecurringChargeRecord = {
        ...existing,
        status: "CANCELADA",
        rawJson: JSON.stringify(updatedRaw),
        updatedAt: now,
      };
      await this.store.upsertPixRecurringCharge(updated);
      return { mode: "sandbox", txid, status: "CANCELADA", charge: updated, raw: updatedRaw };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "PATCH",
      `/cobr/${encodeURIComponent(txid)}`,
      { status: "CANCELADA" }
    );
    const outcome = await this.applyRecurringChargeNotification(tenantId, raw);
    const updated = outcome.record ?? (await this.store.getPixRecurringCharge(tenantId, txid))!;
    return { mode: "live", txid, status: updated.status, charge: updated, raw };
  }

  /**
   * Requests a post-due retry for a recurring charge (`POST /cobr/{txid}/retentativa/{data}`).
   * Enforces `PERMITE_3R_7D` retry policy (up to 3 post-due retries within 7 days) in sandbox.
   */
  async retryRecurringCharge(input: RetryCobRInput): Promise<{
    mode: "live" | "sandbox";
    txid: string;
    data: string;
    attemptsCount: number;
    charge: PixRecurringChargeRecord;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const txid = input.txid.trim();
    const data = input.data.trim();
    if (!isValidPixTxId(txid)) {
      throw new Error(`Invalid Bacen Pix txid "${txid}".`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) {
      throw new Error("Required retry 'data' in YYYY-MM-DD format.");
    }

    if (!this.isLiveConfigured) {
      const existing = await this.store.getPixRecurringCharge(tenantId, txid);
      if (!existing) {
        throw new BacenPixApiError({
          status: 404,
          title: "Cobrança recorrente não encontrada",
          detail: `txid "${txid}" não encontrado no sandbox local.`,
        });
      }
      const rec = await this.store.getPixRecurrence(tenantId, existing.idRec);
      if (rec && rec.retryPolicy !== "PERMITE_3R_7D") {
        throw new BacenPixApiError({
          status: 400,
          title: "Retentativa não permitida pela recorrência",
          detail: `Recorrência "${existing.idRec}" possui politicaRetentativa=${rec.retryPolicy}.`,
          violacoes: [
            {
              razao: "A recorrência não permite retentativas pós-vencimento (NAO_PERMITE).",
              propriedade: "politicaRetentativa",
            },
          ],
        });
      }

      const prevRaw = safeJsonParse(existing.rawJson) as Record<string, unknown>;
      const prevTentativas = Array.isArray(prevRaw.tentativas)
        ? ([...prevRaw.tentativas] as Array<Record<string, unknown>>)
        : [];
      const postDueRetries = prevTentativas.filter((t) => String(t.tipo ?? "") === "NTAG").length;
      if (postDueRetries >= 3) {
        throw new BacenPixApiError({
          status: 400,
          title: "Limite de retentativas excedido",
          detail: "Política PERMITE_3R_7D permite no máximo 3 retentativas pós-vencimento.",
          violacoes: [
            {
              razao: "Quantidade máxima de 3 retentativas já atingida.",
              propriedade: "tentativas",
            },
          ],
        });
      }

      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const retryE2eId = generateSandboxEndToEndId("00000000");
      prevTentativas.push({
        dataLiquidacao: data,
        tipo: "NTAG",
        status: "SOLICITADA",
        endToEndId: retryE2eId,
        atualizacao: [{ status: "SOLICITADA", data: nowIso }],
      });
      const updatedRaw: Record<string, unknown> = {
        ...prevRaw,
        status: "ATIVA",
        tentativas: prevTentativas,
      };
      const summary = summarizeCobRTentativas(prevTentativas);
      const updated: PixRecurringChargeRecord = {
        ...existing,
        status: "ATIVA",
        attemptsCount: summary.count,
        lastAttemptStatus: summary.lastStatus,
        lastRejectionCode: summary.lastRejectionCode,
        lastRejectionDesc: summary.lastRejectionDesc,
        lastSettlementDate: summary.lastSettlementDate,
        endToEndId: summary.endToEndId || existing.endToEndId,
        rawJson: JSON.stringify(updatedRaw),
        updatedAt: now,
      };
      await this.store.upsertPixRecurringCharge(updated);
      return {
        mode: "sandbox",
        txid,
        data,
        attemptsCount: updated.attemptsCount,
        charge: updated,
        raw: updatedRaw,
      };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "POST",
      `/cobr/${encodeURIComponent(txid)}/retentativa/${encodeURIComponent(data)}`
    );
    const outcome = await this.applyRecurringChargeNotification(tenantId, raw);
    const updated = outcome.record ?? (await this.store.getPixRecurringCharge(tenantId, txid))!;
    return {
      mode: "live",
      txid,
      data,
      attemptsCount: updated.attemptsCount,
      charge: updated,
      raw,
    };
  }

  /**
   * Registers the Pix Automático recurrence webhook URL (`PUT /webhookrec`).
   */
  async configureRecurrenceWebhook(params: {
    tenantId?: string;
    webhookUrl: string;
    skipMtlsChecking?: boolean;
  }): Promise<{ mode: "live" | "sandbox"; endpoint: "/webhookrec"; webhookUrl: string; raw: unknown }> {
    const tenantId = (params.tenantId ?? "default").trim() || "default";
    validateWebhookHttpsUrl(params.webhookUrl);

    if (!this.isLiveConfigured) {
      return {
        mode: "sandbox",
        endpoint: "/webhookrec",
        webhookUrl: params.webhookUrl,
        raw: { webhookUrl: params.webhookUrl, criacao: new Date().toISOString() },
      };
    }

    const extraHeaders: Record<string, string> = {};
    if (params.skipMtlsChecking && this.preset.supportsSkipMtlsWebhookHeader) {
      extraHeaders["x-skip-mtls-checking"] = "true";
    }
    const raw = await this.callLiveApi(
      tenantId,
      "PUT",
      "/webhookrec",
      { webhookUrl: params.webhookUrl },
      extraHeaders
    );
    return { mode: "live", endpoint: "/webhookrec", webhookUrl: params.webhookUrl, raw };
  }

  /**
   * Registers the Pix Automático recurring-charge webhook URL (`PUT /webhookcobr`).
   */
  async configureRecurringChargeWebhook(params: {
    tenantId?: string;
    webhookUrl: string;
    skipMtlsChecking?: boolean;
  }): Promise<{ mode: "live" | "sandbox"; endpoint: "/webhookcobr"; webhookUrl: string; raw: unknown }> {
    const tenantId = (params.tenantId ?? "default").trim() || "default";
    validateWebhookHttpsUrl(params.webhookUrl);

    if (!this.isLiveConfigured) {
      return {
        mode: "sandbox",
        endpoint: "/webhookcobr",
        webhookUrl: params.webhookUrl,
        raw: { webhookUrl: params.webhookUrl, criacao: new Date().toISOString() },
      };
    }

    const extraHeaders: Record<string, string> = {};
    if (params.skipMtlsChecking && this.preset.supportsSkipMtlsWebhookHeader) {
      extraHeaders["x-skip-mtls-checking"] = "true";
    }
    const raw = await this.callLiveApi(
      tenantId,
      "PUT",
      "/webhookcobr",
      { webhookUrl: params.webhookUrl },
      extraHeaders
    );
    return { mode: "live", endpoint: "/webhookcobr", webhookUrl: params.webhookUrl, raw };
  }

  /**
   * Ingests official Bacen Pix Automático `WebhookRecBody` (`POST /_sidecar/webhooks/pix/rec`).
   */
  async ingestRecurrenceWebhook(input: BacenPixWebhookIngestInput): Promise<{
    accepted: boolean;
    handshake?: boolean;
    processedRecs: number;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    this.assertWebhookToken(input.tokenHeader);

    const trimmed = input.rawBody.trim();
    if (!trimmed) {
      return { accepted: true, handshake: true, processedRecs: 0 };
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      throw new Error("Invalid JSON payload in Bacen Pix /rec webhook.");
    }
    if (parsed.evento === "teste_webhook" || !Array.isArray(parsed.recs)) {
      return { accepted: true, handshake: true, processedRecs: 0 };
    }

    let processedRecs = 0;
    for (const rec of parsed.recs) {
      if (!rec || typeof rec !== "object") continue;
      if (await this.applyRecurrenceNotification(tenantId, rec as Record<string, unknown>)) {
        processedRecs++;
      }
    }
    return { accepted: true, processedRecs };
  }

  /**
   * Ingests official Bacen Pix Automático `WebhookCobRBody` (`POST /_sidecar/webhooks/pix/cobr`),
   * updating `pix_recurring_charges` (`valor`, `tributo`, `valorLiquidoEstimado`, `tentativas`)
   * and reconciling any nested `pix[]` settlement items into `sync_payments`.
   */
  async ingestRecurringChargeWebhook(input: BacenPixWebhookIngestInput): Promise<{
    accepted: boolean;
    handshake?: boolean;
    processedCobsr: number;
    medAlertsTriggered: number;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    this.assertWebhookToken(input.tokenHeader);

    const trimmed = input.rawBody.trim();
    if (!trimmed) {
      return { accepted: true, handshake: true, processedCobsr: 0, medAlertsTriggered: 0 };
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      throw new Error("Invalid JSON payload in Bacen Pix /cobr webhook.");
    }
    if (parsed.evento === "teste_webhook" || !Array.isArray(parsed.cobsr)) {
      return { accepted: true, handshake: true, processedCobsr: 0, medAlertsTriggered: 0 };
    }

    let processedCobsr = 0;
    let medAlertsTriggered = 0;
    for (const cobr of parsed.cobsr) {
      if (!cobr || typeof cobr !== "object") continue;
      const outcome = await this.applyRecurringChargeNotification(
        tenantId,
        cobr as Record<string, unknown>
      );
      if (outcome.updated) processedCobsr++;
      medAlertsTriggered += outcome.medAlertsTriggered;
    }
    return { accepted: true, processedCobsr, medAlertsTriggered };
  }

  // =========================================================================
  // Phase 2 — Batch Due-Date Charges (/lotecobv)
  // =========================================================================

  /**
   * Creates or replaces a batch of due-date charges (`PUT /lotecobv/{id}`).
   */
  async createCobVBatch(input: UpsertLoteCobVInput): Promise<{
    mode: "live" | "sandbox";
    batchId: string;
    descricao: string;
    summary: { total: number; criada: number; emProcessamento: number; negada: number };
    cobsv: LoteCobVItemResult[];
    batch: PixCobVBatchRecord;
    raw: Record<string, unknown>;
  }> {
    return this.upsertCobVBatch("PUT", input);
  }

  /**
   * Partially updates a batch of due-date charges (`PATCH /lotecobv/{id}`).
   */
  async updateCobVBatch(input: UpsertLoteCobVInput): Promise<{
    mode: "live" | "sandbox";
    batchId: string;
    descricao: string;
    summary: { total: number; criada: number; emProcessamento: number; negada: number };
    cobsv: LoteCobVItemResult[];
    batch: PixCobVBatchRecord;
    raw: Record<string, unknown>;
  }> {
    return this.upsertCobVBatch("PATCH", input);
  }

  /**
   * Inspects a batch of due-date charges (`GET /lotecobv/{id}`) surfacing per-item
   * status (`CRIADA` | `EM_PROCESSAMENTO` | `NEGADA`) and RFC 7807 `violacoes[]`.
   */
  async getCobVBatch(
    tenantId: string,
    batchId: string | number
  ): Promise<{
    mode: "live" | "sandbox";
    batchId: string;
    descricao: string;
    summary: { total: number; criada: number; emProcessamento: number; negada: number };
    cobsv: LoteCobVItemResult[];
    batch: PixCobVBatchRecord | null;
    raw: Record<string, unknown>;
  }> {
    const cleanId = String(batchId).trim();
    if (!isValidPixBatchId(cleanId)) {
      throw new Error(`Invalid /lotecobv batch id "${batchId}": expected positive integer.`);
    }

    if (!this.isLiveConfigured) {
      const local = await this.store.getPixCobVBatch(tenantId, cleanId);
      if (!local) {
        throw new BacenPixApiError({
          status: 404,
          title: "Lote de cobranças não encontrado",
          detail: `Lote ${cleanId} não encontrado no sandbox local.`,
        });
      }
      const raw = safeJsonParse(local.rawJson) as Record<string, unknown>;
      const items = parseLoteCobVItems(raw.cobsv);
      return {
        mode: "sandbox",
        batchId: cleanId,
        descricao: local.description,
        summary: {
          total: local.totalItems,
          criada: local.createdItems,
          emProcessamento: local.processingItems,
          negada: local.deniedItems,
        },
        cobsv: items,
        batch: local,
        raw,
      };
    }

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      "GET",
      `/lotecobv/${encodeURIComponent(cleanId)}`
    );
    const items = parseLoteCobVItems(raw.cobsv);
    const counts = countLoteItems(items);
    const existing = await this.store.getPixCobVBatch(tenantId, cleanId);
    const now = Date.now();
    const record: PixCobVBatchRecord = {
      tenantId,
      batchId: cleanId,
      psp: this.preset.id,
      description: String(raw.descricao ?? existing?.description ?? ""),
      totalItems: counts.total,
      createdItems: counts.criada,
      processingItems: counts.emProcessamento,
      deniedItems: counts.negada,
      rawJson: JSON.stringify(raw),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.store.upsertPixCobVBatch(record);

    return {
      mode: "live",
      batchId: cleanId,
      descricao: record.description,
      summary: counts,
      cobsv: items,
      batch: record,
      raw,
    };
  }

  /**
   * Lists `/lotecobv` batches from live PSP or local SQL mirror.
   */
  async listCobVBatches(
    tenantId: string,
    limit = 50
  ): Promise<{ mode: "live" | "sandbox"; count: number; batches: PixCobVBatchRecord[] }> {
    const cleanTenant = tenantId.trim() || "default";
    if (!this.isLiveConfigured) {
      const batches = await this.store.listPixCobVBatches(cleanTenant, limit);
      return { mode: "sandbox", count: batches.length, batches };
    }

    const nowIso = new Date().toISOString();
    const startIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const qs = new URLSearchParams({
      inicio: startIso,
      fim: nowIso,
      "paginacao.itensPorPagina": String(limit),
    });
    const raw = await this.callLiveApi<Record<string, unknown>>(
      cleanTenant,
      "GET",
      `/lotecobv?${qs.toString()}`
    );
    const lotes = Array.isArray(raw.lotes) ? raw.lotes : [];
    const now = Date.now();
    const out: PixCobVBatchRecord[] = [];
    for (const entry of lotes) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const batchId = String(obj.id ?? "").trim();
      if (!batchId) continue;
      const items = parseLoteCobVItems(obj.cobsv);
      const counts = countLoteItems(items);
      const record: PixCobVBatchRecord = {
        tenantId: cleanTenant,
        batchId,
        psp: this.preset.id,
        description: String(obj.descricao ?? ""),
        totalItems: counts.total,
        createdItems: counts.criada,
        processingItems: counts.emProcessamento,
        deniedItems: counts.negada,
        rawJson: JSON.stringify(obj),
        createdAt: now,
        updatedAt: now,
      };
      await this.store.upsertPixCobVBatch(record);
      out.push(record);
    }
    return { mode: "live", count: out.length, batches: out };
  }

  private async upsertCobVBatch(
    method: "PUT" | "PATCH",
    input: UpsertLoteCobVInput
  ): Promise<{
    mode: "live" | "sandbox";
    batchId: string;
    descricao: string;
    summary: { total: number; criada: number; emProcessamento: number; negada: number };
    cobsv: LoteCobVItemResult[];
    batch: PixCobVBatchRecord;
    raw: Record<string, unknown>;
  }> {
    const tenantId = (input.tenantId ?? "default").trim() || "default";
    const batchId = String(input.batchId ?? "").trim();
    if (!isValidPixBatchId(batchId)) {
      throw new Error(`Invalid /lotecobv batch id "${input.batchId}": expected positive integer.`);
    }
    const descricao = (input.descricao ?? "").trim();
    if (method === "PUT" && !descricao) {
      throw new Error("Required 'descricao' for PUT /lotecobv/{id}.");
    }
    if (!Array.isArray(input.cobsv) || input.cobsv.length === 0) {
      throw new Error("Required non-empty 'cobsv' array for /lotecobv/{id}.");
    }

    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    if (!this.isLiveConfigured) {
      const existingBatch = await this.store.getPixCobVBatch(tenantId, batchId);
      const existingItemsMap = new Map<string, LoteCobVItemResult>();
      if (method === "PATCH" && existingBatch) {
        const prevRaw = safeJsonParse(existingBatch.rawJson) as Record<string, unknown>;
        for (const item of parseLoteCobVItems(prevRaw.cobsv)) {
          existingItemsMap.set(item.txid, item);
        }
      }

      for (let i = 0; i < input.cobsv.length; i++) {
        const entry = input.cobsv[i]!;
        const txid = entry.txid?.trim() || generatePixTxId(entry.orderNumber);
        const violations = validateBatchCobVItem(entry, txid, i);
        if (violations.length > 0) {
          existingItemsMap.set(txid, {
            txid,
            status: "NEGADA",
            problema: {
              type: "https://pix.bcb.gov.br/api/v2/error/CobVOperacaoInvalida",
              title: "Cobrança com vencimento inválida no lote",
              status: 400,
              detail: violations.map((v) => `${v.propriedade}: ${v.razao}`).join("; "),
              violacoes: violations,
            },
          });
          continue;
        }

        try {
          await this.createDueDateCharge({
            tenantId,
            txid,
            orderNumber: entry.orderNumber,
            valor: entry.valor,
            dataDeVencimento: entry.dataDeVencimento,
            validadeAposVencimento: entry.validadeAposVencimento,
            chave: entry.chave,
            devedor: entry.devedor,
            solicitacaoPagador: entry.solicitacaoPagador,
            multa: entry.multa,
            juros: entry.juros,
            abatimento: entry.abatimento,
            desconto: entry.desconto,
            tributo: entry.tributo,
            autoTaxSplit: entry.autoTaxSplit,
          });
          existingItemsMap.set(txid, {
            txid,
            status: "CRIADA",
            criacao: nowIso,
          });
        } catch (err) {
          existingItemsMap.set(txid, {
            txid,
            status: "NEGADA",
            problema: {
              type: "https://pix.bcb.gov.br/api/v2/error/CobVOperacaoInvalida",
              title: "Cobrança rejeitada no lote",
              status: 400,
              detail: err instanceof Error ? err.message : String(err),
              violacoes: [
                {
                  razao: err instanceof Error ? err.message : String(err),
                  propriedade: `cobsv[${i}]`,
                },
              ],
            },
          });
        }
      }

      const items = Array.from(existingItemsMap.values());
      const counts = countLoteItems(items);
      const effectiveDesc = descricao || existingBatch?.description || `Lote ${batchId}`;
      const raw: Record<string, unknown> = {
        id: Number(batchId),
        descricao: effectiveDesc,
        criacao: existingBatch ? new Date(existingBatch.createdAt).toISOString() : nowIso,
        cobsv: items,
      };
      const record: PixCobVBatchRecord = {
        tenantId,
        batchId,
        psp: this.preset.id,
        description: effectiveDesc,
        totalItems: counts.total,
        createdItems: counts.criada,
        processingItems: counts.emProcessamento,
        deniedItems: counts.negada,
        rawJson: JSON.stringify(raw),
        createdAt: existingBatch?.createdAt ?? now,
        updatedAt: now,
      };
      await this.store.upsertPixCobVBatch(record);

      return {
        mode: "sandbox",
        batchId,
        descricao: effectiveDesc,
        summary: counts,
        cobsv: items,
        batch: record,
        raw,
      };
    }

    // Live Bacen API: build conforming request payload
    const pixKeyDefault = (this.config.pixDefaultKey ?? SANDBOX_DEFAULT_PIX_KEY).trim();
    const requestItems: Array<Record<string, unknown>> = [];
    for (const entry of input.cobsv) {
      const txid = entry.txid?.trim() || generatePixTxId(entry.orderNumber);
      if (!isValidPixTxId(txid)) {
        throw new BacenPixApiError({
          status: 400,
          title: "Requisição de lote inválida",
          detail: `Invalid txid "${txid}" in /lotecobv item.`,
          violacoes: [{ razao: "txid deve conter entre 26 e 35 caracteres alfanuméricos.", propriedade: "cobsv.txid" }],
        });
      }
      const devedorPayload = buildValidatedDebtor(entry.devedor);
      const taxSplit = await this.resolveTaxSplit({
        tenantId,
        orderNumber: entry.orderNumber,
        valor: entry.valor,
        explicit: entry.tributo,
        autoTaxSplit: entry.autoTaxSplit === true,
      });
      const valorObj: Record<string, unknown> = {
        original: formatBacenMoney(entry.valor),
      };
      if (entry.multa) {
        valorObj.multa = {
          modalidade: entry.multa.modalidade,
          valorPerc: formatBacenMoney(entry.multa.valorPerc),
        };
      }
      if (entry.juros) {
        valorObj.juros = {
          modalidade: entry.juros.modalidade,
          valorPerc: formatBacenMoney(entry.juros.valorPerc),
        };
      }
      if (entry.abatimento) {
        valorObj.abatimento = {
          modalidade: entry.abatimento.modalidade,
          valorPerc: formatBacenMoney(entry.abatimento.valorPerc),
        };
      }
      if (entry.desconto) {
        valorObj.desconto = {
          modalidade: entry.desconto.modalidade,
          valorPerc: formatBacenMoney(entry.desconto.valorPerc),
        };
      }
      requestItems.push({
        txid,
        calendario: {
          dataDeVencimento: entry.dataDeVencimento,
          validadeAposVencimento: entry.validadeAposVencimento ?? 30,
        },
        devedor: devedorPayload,
        valor: valorObj,
        chave: (entry.chave ?? pixKeyDefault).trim(),
        ...(entry.solicitacaoPagador
          ? { solicitacaoPagador: entry.solicitacaoPagador.slice(0, 140) }
          : {}),
        ...(taxSplit.tributoRequest ? { tributo: taxSplit.tributoRequest } : {}),
      });
    }

    const body: Record<string, unknown> = {
      ...(descricao ? { descricao } : {}),
      cobsv: requestItems,
    };

    const raw = await this.callLiveApi<Record<string, unknown>>(
      tenantId,
      method,
      `/lotecobv/${encodeURIComponent(batchId)}`,
      body
    );

    const items: LoteCobVItemResult[] =
      Array.isArray(raw.cobsv) && raw.cobsv.length > 0
        ? parseLoteCobVItems(raw.cobsv)
        : requestItems.map((it) => ({
            txid: String(it.txid),
            status: "EM_PROCESSAMENTO",
          }));
    const counts = countLoteItems(items);
    const existingBatch = await this.store.getPixCobVBatch(tenantId, batchId);
    const effectiveDesc = String(raw.descricao ?? descricao ?? existingBatch?.description ?? "");
    const record: PixCobVBatchRecord = {
      tenantId,
      batchId,
      psp: this.preset.id,
      description: effectiveDesc,
      totalItems: counts.total,
      createdItems: counts.criada,
      processingItems: counts.emProcessamento,
      deniedItems: counts.negada,
      rawJson: JSON.stringify(
        Object.keys(raw).length > 0 ? raw : { id: Number(batchId), descricao: effectiveDesc, criacao: nowIso, cobsv: items }
      ),
      createdAt: existingBatch?.createdAt ?? now,
      updatedAt: now,
    };
    await this.store.upsertPixCobVBatch(record);

    return {
      mode: "live",
      batchId,
      descricao: effectiveDesc,
      summary: counts,
      cobsv: items,
      batch: record,
      raw,
    };
  }

  // =========================================================================
  // Phase 2 — MED (Mecanismo Especial de Devolução) Helpers
  // =========================================================================

  /**
   * Queries received Pix strictly filtered by `finalidadeMED=true` (`GET /pix?finalidadeMED=true`).
   */
  async listMedDisputes(params: {
    tenantId?: string;
    inicio?: string;
    fim?: string;
    limit?: number;
  } = {}): Promise<{
    mode: "live" | "sandbox";
    count: number;
    medDisputes: Array<Record<string, unknown>>;
  }> {
    const nowIso = new Date().toISOString();
    const defaultStart = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const res = await this.listReceivedPix({
      tenantId: params.tenantId,
      inicio: params.inicio ?? defaultStart,
      fim: params.fim ?? nowIso,
      finalidadeMED: true,
      itensPorPagina: params.limit ?? 50,
    });
    return {
      mode: res.mode,
      count: res.pix.length,
      medDisputes: res.pix,
    };
  }

  /**
   * Sandbox helper: simulates an incoming MED dispute/refund (`MED_FRAUDE`, `MED_OPERACIONAL`,
   * or `MED_PIX_AUTOMATICO`), reconciling it into `sync_payments` and triggering `onMedAlert`
   * (OpenBot `erp.pix.med_alert`, agentes.chat, and Evolution API `EVOLUTION_ALERT_NUMBER`).
   */
  async simulateSandboxMedAlert(params: {
    tenantId?: string;
    txid?: string;
    endToEndId?: string;
    valor?: number;
    natureza?: "MED_FRAUDE" | "MED_OPERACIONAL" | "MED_PIX_AUTOMATICO";
    motivo?: string;
  } = {}): Promise<{
    simulated: true;
    endToEndId: string;
    rtrId: string;
    natureza: BacenPixMedNatureza;
    webhookResult: Awaited<ReturnType<BacenPixService["ingestWebhook"]>>;
  }> {
    if (this.isLiveConfigured) {
      throw new Error("Sandbox MED simulator is only available when Bacen Pix is in sandbox mode.");
    }
    const tenantId = (params.tenantId ?? "default").trim() || "default";
    const charge = params.txid ? await this.store.getPixCharge(tenantId, params.txid.trim()) : null;
    const endToEndId =
      params.endToEndId?.trim() || charge?.endToEndId || generateSandboxEndToEndId("00000000");
    const valor =
      typeof params.valor === "number" && params.valor > 0 ? params.valor : charge?.amount ?? 150;
    const natureza = params.natureza ?? "MED_FRAUDE";
    const motivo =
      params.motivo?.trim() || "Notificação de infração MED (suspeita de fraude — FR01).";
    const rtrId = `D${endToEndId.slice(1)}`;
    const nowIso = new Date().toISOString();

    const pixItem: Record<string, unknown> = {
      endToEndId,
      ...(charge?.txid || params.txid ? { txid: charge?.txid ?? params.txid } : {}),
      chave: charge?.pixKey ?? this.config.pixDefaultKey ?? SANDBOX_DEFAULT_PIX_KEY,
      valor: formatBacenMoney(valor),
      horario: nowIso,
      finalidadeMED: true,
      infoPagador: motivo,
      devolucoes: [
        {
          id: `MED${crypto.randomBytes(6).toString("hex")}`,
          rtrId,
          valor: formatBacenMoney(valor),
          natureza,
          status: "EM_PROCESSAMENTO",
          motivo,
          horario: { solicitacao: nowIso },
        },
      ],
    };

    const webhookResult = await this.ingestWebhook({
      tenantId,
      tokenHeader: this.config.pixWebhookToken,
      rawBody: JSON.stringify({ pix: [pixItem] }),
    });

    return {
      simulated: true,
      endToEndId,
      rtrId,
      natureza,
      webhookResult,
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

  private assertWebhookToken(tokenHeader?: string): void {
    if (this.config.pixWebhookToken) {
      if (!tokenHeader || !timingSafeStringEqual(tokenHeader.trim(), this.config.pixWebhookToken)) {
        throw new BacenPixWebhookAuthError(
          "Invalid or missing X-Pix-Webhook-Token / Authorization Bearer header."
        );
      }
    }
  }

  private async reconcileReceivedPixItem(
    tenantId: string,
    item: Record<string, unknown>,
    options: { forceMedAlert?: boolean } = {}
  ): Promise<{ processed: boolean; duplicate: boolean; medAlertsTriggered: number }> {
    const endToEndId = String(item.endToEndId ?? "").trim();
    if (!endToEndId) return { processed: false, duplicate: false, medAlertsTriggered: 0 };

    const txid = String(item.txid ?? "").trim();
    const charge = txid ? await this.store.getPixCharge(tenantId, txid) : null;
    const recCharge = !charge && txid ? await this.store.getPixRecurringCharge(tenantId, txid) : null;
    const orderNumber = charge?.orderNumber ?? recCharge?.orderNumber ?? "";

    // Always inspect for MED disputes/refunds even if the original payment e2eid was already seen!
    const medAlertsTriggered = await this.detectAndEmitMedAlerts(
      tenantId,
      item,
      orderNumber,
      options.forceMedAlert === true
    );

    const isNew = await this.store.recordWebhookEventIfNew({
      eventId: `bacen-pix:${endToEndId}`,
      tenantId,
      event: "pix.received",
      companyId: this.preset.id,
      payloadJson: JSON.stringify(item),
      receivedAt: Date.now(),
    });
    if (!isNew) {
      // If a MED dispute arrived on an already-reconciled payment, update the payment mirror cleanly
      if (medAlertsTriggered > 0) {
        const existingPay = await this.store.getPaymentById(tenantId, endToEndId);
        if (existingPay) {
          await this.store.upsertPayment({
            ...existingPay,
            status: "charged_back",
            statusDetail: "bacen_pix_med_alert",
            rawJson: JSON.stringify(item),
            syncedAt: Date.now(),
          });
        }
      }
      return { processed: false, duplicate: true, medAlertsTriggered };
    }

    const valor = Number(item.valor ?? 0);
    const horario = String(item.horario ?? new Date().toISOString());
    const tributoObj = item.tributo as Record<string, unknown> | undefined;
    const cbsFromItem = extractTaxValue(tributoObj?.cbs);
    const ibsFromItem = extractTaxValue(tributoObj?.ibs);

    const cbsValor = cbsFromItem ?? charge?.cbsAmount ?? recCharge?.cbsAmount ?? 0;
    const ibsValor = ibsFromItem ?? charge?.ibsAmount ?? recCharge?.ibsAmount ?? 0;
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

    const isMedItem = medAlertsTriggered > 0 || isMedPixItem(item);
    await this.store.upsertPayment({
      tenantId,
      id: endToEndId,
      provider: "bacen-pix",
      externalReference: orderNumber || txid,
      status: isMedItem ? "charged_back" : "approved",
      statusDetail: isMedItem
        ? "bacen_pix_med_alert"
        : charge
          ? `bacen_${charge.kind}_concluida`
          : recCharge
            ? "bacen_cobr_concluida"
            : "bacen_pix_received",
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

    return { processed: true, duplicate: false, medAlertsTriggered };
  }

  private async detectAndEmitMedAlerts(
    tenantId: string,
    item: Record<string, unknown>,
    orderNumber: string,
    forceMedAlert: boolean
  ): Promise<number> {
    const endToEndId = String(item.endToEndId ?? "").trim();
    if (!endToEndId) return 0;

    const txid = String(item.txid ?? "").trim();
    const horario = String(item.horario ?? new Date().toISOString());
    const candidates: BacenPixMedAlertEvent[] = [];

    const devs = Array.isArray(item.devolucoes) ? item.devolucoes : [];
    for (const dev of devs) {
      if (!dev || typeof dev !== "object") continue;
      const d = dev as Record<string, unknown>;
      const nat = String(d.natureza ?? "").trim().toUpperCase();
      if (MED_DEVOLUCAO_NATUREZAS.has(nat)) {
        const dHor = d.horario as Record<string, unknown> | undefined;
        candidates.push({
          endToEndId,
          rtrId: String(d.rtrId ?? d.id ?? "").trim(),
          txid,
          orderNumber,
          valor: Number(Number(d.valor ?? item.valor ?? 0).toFixed(2)),
          natureza: nat as BacenPixMedNatureza,
          status: String(d.status ?? "EM_PROCESSAMENTO"),
          motivo: String(d.motivo ?? d.descricao ?? item.infoPagador ?? ""),
          horario: String(dHor?.solicitacao ?? horario),
          psp: this.preset.id,
        });
      }
    }

    if (candidates.length === 0 && (forceMedAlert || isMedPixItem(item))) {
      candidates.push({
        endToEndId,
        rtrId: "",
        txid,
        orderNumber,
        valor: Number(Number(item.valor ?? 0).toFixed(2)),
        natureza: "MED",
        status: "MED_DETECTADO",
        motivo: String(item.infoPagador ?? "Pix sinalizado com finalidadeMED=true"),
        horario,
        psp: this.preset.id,
      });
    }

    let triggered = 0;
    for (const alert of candidates) {
      const dedupKey = `bacen-pix-med:${alert.endToEndId}:${alert.rtrId || "root"}`;
      const isNewAlert = await this.store.recordWebhookEventIfNew({
        eventId: dedupKey,
        tenantId,
        event: "pix.med_alert",
        companyId: this.preset.id,
        payloadJson: JSON.stringify(alert),
        receivedAt: Date.now(),
      });
      if (!isNewAlert) continue;

      triggered++;
      for (const listener of this.medAlertListeners) {
        try {
          await listener(tenantId, alert);
        } catch {
          // Never fail webhook ACK due to downstream alert listeners
        }
      }
    }
    return triggered;
  }

  private async syncRecurrenceFromPayload(
    tenantId: string,
    idRec: string,
    payload: Record<string, unknown>
  ): Promise<PixRecurrenceRecord> {
    const existing = await this.store.getPixRecurrence(tenantId, idRec);
    const now = Date.now();
    const vinculo = payload.vinculo as Record<string, unknown> | undefined;
    const devedor = vinculo?.devedor as Record<string, unknown> | undefined;
    const calendario = payload.calendario as Record<string, unknown> | undefined;
    const valorObj = payload.valor as Record<string, unknown> | undefined;
    const recebedor = payload.recebedor as Record<string, unknown> | undefined;
    const locObj = payload.loc as Record<string, unknown> | undefined;
    const pagador = payload.pagador as Record<string, unknown> | undefined;
    const { rejectionCode, rejectionReason } = extractRecRejectionDetails(payload);

    const fixedAmount =
      valorObj?.valorRec !== undefined && Number.isFinite(Number(valorObj.valorRec))
        ? Number(Number(valorObj.valorRec).toFixed(2))
        : existing?.fixedAmount ?? null;
    const minAmount =
      valorObj?.valorMinimoRecebedor !== undefined &&
      Number.isFinite(Number(valorObj.valorMinimoRecebedor))
        ? Number(Number(valorObj.valorMinimoRecebedor).toFixed(2))
        : existing?.minAmount ?? null;

    const record: PixRecurrenceRecord = {
      tenantId,
      idRec,
      psp: existing?.psp ?? this.preset.id,
      status: String(payload.status ?? existing?.status ?? "CRIADA"),
      contractId: String(vinculo?.contrato ?? existing?.contractId ?? ""),
      contractObject: String(vinculo?.objeto ?? existing?.contractObject ?? ""),
      convenio: String(recebedor?.convenio ?? existing?.convenio ?? ""),
      periodicidade: String(calendario?.periodicidade ?? existing?.periodicidade ?? "MENSAL"),
      startDate: String(calendario?.dataInicial ?? existing?.startDate ?? ""),
      endDate: String(calendario?.dataFinal ?? existing?.endDate ?? ""),
      fixedAmount,
      minAmount,
      retryPolicy: String(payload.politicaRetentativa ?? existing?.retryPolicy ?? "NAO_PERMITE"),
      debtorDocument: String(devedor?.cnpj ?? devedor?.cpf ?? existing?.debtorDocument ?? ""),
      debtorName: String(devedor?.nome ?? existing?.debtorName ?? ""),
      payerIspb: String(pagador?.ispbParticipante ?? existing?.payerIspb ?? ""),
      locId:
        locObj?.id !== undefined && Number.isFinite(Number(locObj.id))
          ? Number(locObj.id)
          : existing?.locId ?? null,
      locationUrl: String(locObj?.location ?? existing?.locationUrl ?? ""),
      solicRecId: existing?.solicRecId ?? "",
      solicRecStatus: existing?.solicRecStatus ?? "",
      rejectionCode: rejectionCode || existing?.rejectionCode || "",
      rejectionReason: rejectionReason || existing?.rejectionReason || "",
      rawJson: JSON.stringify(payload),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.store.upsertPixRecurrence(record);
    return record;
  }

  private async applyRecurrenceNotification(
    tenantId: string,
    payload: Record<string, unknown>
  ): Promise<boolean> {
    const idRec = String(payload.idRec ?? "").trim();
    if (!idRec) return false;
    await this.syncRecurrenceFromPayload(tenantId, idRec, payload);
    return true;
  }

  private async applyRecurringChargeNotification(
    tenantId: string,
    payload: Record<string, unknown>
  ): Promise<{
    updated: boolean;
    record: PixRecurringChargeRecord | null;
    medAlertsTriggered: number;
  }> {
    const txid = String(payload.txid ?? "").trim();
    if (!txid) return { updated: false, record: null, medAlertsTriggered: 0 };

    const existing = await this.store.getPixRecurringCharge(tenantId, txid);
    const idRec = String(payload.idRec ?? existing?.idRec ?? "").trim();
    const status = String(payload.status ?? existing?.status ?? "CRIADA");
    const valorObj = payload.valor as Record<string, unknown> | undefined;
    const amountRaw = valorObj?.original !== undefined ? Number(valorObj.original) : NaN;
    const amount = Number.isFinite(amountRaw)
      ? Number(amountRaw.toFixed(2))
      : existing?.amount ?? 0;

    const tributoObj = payload.tributo as Record<string, unknown> | undefined;
    const cbsValor = extractTaxValue(tributoObj?.cbs) ?? existing?.cbsAmount ?? 0;
    const ibsValor = extractTaxValue(tributoObj?.ibs) ?? existing?.ibsAmount ?? 0;
    const docFiscal = tributoObj?.documentoFiscal as Record<string, unknown> | undefined;
    const fiscalAccessKey =
      typeof docFiscal?.chaveDeAcesso === "string"
        ? docFiscal.chaveDeAcesso
        : existing?.fiscalAccessKey ?? "";

    const estNetRaw =
      payload.valorLiquidoEstimado !== undefined ? Number(payload.valorLiquidoEstimado) : NaN;
    const estimatedNet = Number.isFinite(estNetRaw)
      ? Number(estNetRaw.toFixed(2))
      : Number(Math.max(0, amount - cbsValor - ibsValor).toFixed(2));

    const calendario = payload.calendario as Record<string, unknown> | undefined;
    const dueDate = String(calendario?.dataDeVencimento ?? existing?.dueDate ?? "");
    const adjustBusinessDay =
      typeof payload.ajusteDiaUtil === "boolean"
        ? payload.ajusteDiaUtil
        : existing?.adjustBusinessDay ?? true;

    const tentativasSummary = summarizeCobRTentativas(payload.tentativas);
    const now = Date.now();
    const record: PixRecurringChargeRecord = {
      tenantId,
      txid,
      idRec,
      psp: existing?.psp ?? this.preset.id,
      status,
      orderNumber: existing?.orderNumber ?? "",
      dueDate,
      adjustBusinessDay,
      amount,
      cbsAmount: cbsValor,
      ibsAmount: ibsValor,
      estimatedNetAmount: estimatedNet,
      fiscalAccessKey,
      attemptsCount:
        tentativasSummary.count > 0 ? tentativasSummary.count : existing?.attemptsCount ?? 0,
      lastAttemptStatus: tentativasSummary.lastStatus || existing?.lastAttemptStatus || "",
      lastRejectionCode: tentativasSummary.lastRejectionCode || existing?.lastRejectionCode || "",
      lastRejectionDesc: tentativasSummary.lastRejectionDesc || existing?.lastRejectionDesc || "",
      lastSettlementDate:
        tentativasSummary.lastSettlementDate || existing?.lastSettlementDate || "",
      endToEndId: tentativasSummary.endToEndId || existing?.endToEndId || "",
      rawJson: JSON.stringify(payload),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.store.upsertPixRecurringCharge(record);

    let medAlertsTriggered = 0;
    if (Array.isArray(payload.pix)) {
      for (const pixItem of payload.pix) {
        if (!pixItem || typeof pixItem !== "object") continue;
        const pObj = {
          ...(pixItem as Record<string, unknown>),
          txid: String((pixItem as Record<string, unknown>).txid ?? txid),
        };
        const res = await this.reconcileReceivedPixItem(tenantId, pObj);
        medAlertsTriggered += res.medAlertsTriggered;
      }
    }

    return { updated: true, record, medAlertsTriggered };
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
      let matchedOrder: Record<string, unknown> | undefined;
      if (params.orderNumber) {
        const orders = await this.store.searchOrders(params.tenantId, {
          numero: params.orderNumber,
          limit: 1,
        });
        matchedOrder = orders[0];
        if (
          matchedOrder &&
          typeof matchedOrder.nfe_chave === "string" &&
          matchedOrder.nfe_chave.trim()
        ) {
          chaveDeAcesso = matchedOrder.nfe_chave.trim();
        }
      }

      const sim = await this.rtc.simulateTax({
        tenantId: params.tenantId,
        regime: params.taxRegime ?? "regime-regular",
        ...(matchedOrder ? { orderNumber: params.orderNumber } : {}),
        uf: params.uf,
        municipio: params.municipio,
        itens: matchedOrder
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

function validateWebhookHttpsUrl(webhookUrl: string): void {
  const parsedUrl = new URL(webhookUrl);
  if (
    parsedUrl.protocol !== "https:" &&
    parsedUrl.hostname !== "localhost" &&
    parsedUrl.hostname !== "127.0.0.1"
  ) {
    throw new Error("Bacen Pix webhookUrl must use https:// for non-loopback hosts.");
  }
}

function buildValidatedRecDebtor(
  debtor?: { nome: string; cpf?: string; cnpj?: string }
): Record<string, unknown> {
  if (!debtor) {
    throw new Error("Required 'vinculo.devedor' (nome + cpf or alphanumeric cnpj).");
  }
  const nome = debtor.nome?.trim();
  if (!nome) {
    throw new Error("Recurrence debtor 'nome' is required.");
  }
  if (debtor.cpf && debtor.cnpj) {
    throw new Error("Bacen Pix Automático forbids setting both 'devedor.cpf' and 'devedor.cnpj'.");
  }
  const out: Record<string, unknown> = { nome: nome.slice(0, 140) };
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
    throw new Error("Recurrence debtor must include either 'cpf' or 'cnpj' (numeric or alphanumeric).");
  }
  return out;
}

function extractRecRejectionDetails(payload: Record<string, unknown>): {
  rejectionCode: string;
  rejectionReason: string;
} {
  const enc = payload.encerramento as Record<string, unknown> | undefined;
  const rej = enc?.rejeicao as Record<string, unknown> | undefined;
  if (rej && typeof rej === "object") {
    const codigo = String(rej.codigo ?? "").trim();
    const motivo = String(rej.motivo ?? rej.descricao ?? "").trim();
    return { rejectionCode: codigo, rejectionReason: motivo };
  }
  const canc = enc?.cancelamento as Record<string, unknown> | undefined;
  if (canc && typeof canc === "object") {
    return {
      rejectionCode: String(canc.codigo ?? "").trim(),
      rejectionReason: String(canc.descricao ?? "").trim(),
    };
  }
  return { rejectionCode: "", rejectionReason: "" };
}

function summarizeCobRTentativas(rawTentativas: unknown): {
  count: number;
  lastStatus: string;
  lastRejectionCode: string;
  lastRejectionDesc: string;
  lastSettlementDate: string;
  endToEndId: string;
} {
  if (!Array.isArray(rawTentativas) || rawTentativas.length === 0) {
    return {
      count: 0,
      lastStatus: "",
      lastRejectionCode: "",
      lastRejectionDesc: "",
      lastSettlementDate: "",
      endToEndId: "",
    };
  }
  const last = rawTentativas[rawTentativas.length - 1] as Record<string, unknown>;
  const rej = last?.rejeicao as Record<string, unknown> | undefined;
  return {
    count: rawTentativas.length,
    lastStatus: String(last?.status ?? ""),
    lastRejectionCode: String(rej?.codigo ?? ""),
    lastRejectionDesc: String(rej?.descricao ?? ""),
    lastSettlementDate: String(last?.dataLiquidacao ?? ""),
    endToEndId: String(last?.endToEndId ?? ""),
  };
}

function validateBatchCobVItem(
  item: LoteCobVItemInput,
  txid: string,
  index: number
): BacenPixViolation[] {
  const violations: BacenPixViolation[] = [];
  if (!isValidPixTxId(txid)) {
    violations.push({
      razao: `txid "${txid}" deve conter entre 26 e 35 caracteres alfanuméricos [a-zA-Z0-9].`,
      propriedade: `cobsv[${index}].txid`,
    });
  }
  if (!Number.isFinite(item.valor) || item.valor <= 0) {
    violations.push({
      razao: "valor deve ser estritamente positivo.",
      propriedade: `cobsv[${index}].valor.original`,
    });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(item.dataDeVencimento ?? "")) {
    violations.push({
      razao: "dataDeVencimento deve respeitar o formato YYYY-MM-DD.",
      propriedade: `cobsv[${index}].calendario.dataDeVencimento`,
    });
  }
  if (!item.devedor) {
    violations.push({
      razao: "devedor é obrigatório em cobranças com vencimento (/cobv).",
      propriedade: `cobsv[${index}].devedor`,
    });
  } else {
    try {
      buildValidatedDebtor(item.devedor);
    } catch (err) {
      violations.push({
        razao: err instanceof Error ? err.message : String(err),
        propriedade: `cobsv[${index}].devedor`,
      });
    }
  }
  return violations;
}

function parseLoteCobVItems(rawCobsv: unknown): LoteCobVItemResult[] {
  if (!Array.isArray(rawCobsv)) return [];
  return rawCobsv
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    .map((x) => {
      const st = String(x.status ?? "EM_PROCESSAMENTO").toUpperCase();
      const status: LoteCobVItemResult["status"] =
        st === "CRIADA" || st === "NEGADA" ? st : "EM_PROCESSAMENTO";
      const prob = x.problema as Record<string, unknown> | undefined;
      return {
        txid: String(x.txid ?? ""),
        status,
        ...(typeof x.criacao === "string" ? { criacao: x.criacao } : {}),
        ...(prob && typeof prob === "object"
          ? {
              problema: {
                type: String(prob.type ?? "about:blank"),
                title: String(prob.title ?? "Cobrança negada"),
                status: Number(prob.status ?? 400),
                detail: String(prob.detail ?? ""),
                violacoes: Array.isArray(prob.violacoes)
                  ? prob.violacoes
                      .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
                      .map((v) => ({
                        razao: String(v.razao ?? ""),
                        propriedade: String(v.propriedade ?? ""),
                      }))
                  : [],
              },
            }
          : {}),
      };
    });
}

function countLoteItems(items: LoteCobVItemResult[]): {
  total: number;
  criada: number;
  emProcessamento: number;
  negada: number;
} {
  let criada = 0;
  let emProcessamento = 0;
  let negada = 0;
  for (const it of items) {
    if (it.status === "CRIADA") criada++;
    else if (it.status === "NEGADA") negada++;
    else emProcessamento++;
  }
  return { total: items.length, criada, emProcessamento, negada };
}

function isMedPixItem(item: Record<string, unknown>): boolean {
  if (item.finalidadeMED === true) return true;
  if (String(item.finalidade ?? "").trim().toUpperCase() === "MED") return true;
  const devs = Array.isArray(item.devolucoes) ? item.devolucoes : [];
  return devs.some((d) => {
    if (!d || typeof d !== "object") return false;
    const nat = String((d as Record<string, unknown>).natureza ?? "").trim().toUpperCase();
    return MED_DEVOLUCAO_NATUREZAS.has(nat);
  });
}
