import crypto from "node:crypto";

export type PixPspId =
  | "generic-bacen"
  | "efi"
  | "inter"
  | "bb"
  | "sicoob"
  | "itau"
  | "sicredi"
  | "bradesco"
  | "santander"
  | "btg"
  | "c6"
  | "pagbank"
  | "cora"
  | (string & {});

export interface PixPspPreset {
  readonly id: string;
  readonly displayName: string;
  readonly specVersion: string;
  readonly baseUrl: string;
  readonly oauthTokenUrl: string;
  readonly oauthAuthStyle: "basic-json" | "basic-form" | "body-form";
  readonly defaultScopes: readonly string[];
  readonly requiresMtls: boolean;
  readonly supportsSkipMtlsWebhookHeader: boolean;
  readonly requiresDeveloperAppKey: boolean;
  readonly docsUrl: string;
}

const DEFAULT_BACEN_SCOPES = [
  "cob.write",
  "cob.read",
  "cobv.write",
  "cobv.read",
  "lotecobv.write",
  "lotecobv.read",
  "pix.read",
  "pix.write",
  "webhook.read",
  "webhook.write",
  "rec.write",
  "rec.read",
  "solicrec.write",
  "solicrec.read",
  "cobr.write",
  "cobr.read",
  "webhookrec.read",
  "webhookrec.write",
  "webhookcobr.read",
  "webhookcobr.write",
  "payloadlocationrec.read",
  "payloadlocationrec.write",
] as const;

export const BACEN_PIX_V211_SCOPES = DEFAULT_BACEN_SCOPES;

export const genericBacenPixPreset: PixPspPreset = {
  id: "generic-bacen",
  displayName: "Generic Bacen Pix API (v2.11.0)",
  specVersion: "2.11.0",
  baseUrl: "https://pix.example.invalid/api/v2",
  oauthTokenUrl: "https://pix.example.invalid/oauth/token",
  oauthAuthStyle: "basic-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://bacen.github.io/pix-api/index.html",
};

export const efiPixPreset: PixPspPreset = {
  id: "efi",
  displayName: "Efí Bank (Pix API)",
  specVersion: "2.11.0",
  baseUrl: "https://pix.api.efipay.com.br/v2",
  oauthTokenUrl: "https://pix.api.efipay.com.br/oauth/token",
  oauthAuthStyle: "basic-json",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: true,
  requiresDeveloperAppKey: false,
  docsUrl: "https://dev.efipay.com.br/docs/api-pix",
};

export const interPixPreset: PixPspPreset = {
  id: "inter",
  displayName: "Banco Inter (Pix API v2)",
  specVersion: "2.11.0",
  baseUrl: "https://cdpj.partners.bancointer.com.br/pix/v2",
  oauthTokenUrl: "https://cdpj.partners.bancointer.com.br/oauth/v2/token",
  oauthAuthStyle: "body-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://developers.inter.co/references/pix",
};

export const bbPixPreset: PixPspPreset = {
  id: "bb",
  displayName: "Banco do Brasil (Pix API v2)",
  specVersion: "2.11.0",
  baseUrl: "https://api.bb.com.br/pix/v2",
  oauthTokenUrl: "https://oauth.bb.com.br/oauth/token",
  oauthAuthStyle: "basic-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: true,
  docsUrl: "https://apoio.developers.bb.com.br/",
};

export const sicoobPixPreset: PixPspPreset = {
  id: "sicoob",
  displayName: "Sicoob (Pix API v2)",
  specVersion: "2.11.0",
  baseUrl: "https://api.sicoob.com.br/pix/api/v2",
  oauthTokenUrl: "https://auth.sicoob.com.br/auth/realms/cooperado/protocol/openid-connect/token",
  oauthAuthStyle: "body-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://developers.sicoob.com.br/",
};

export const itauPixPreset: PixPspPreset = {
  id: "itau",
  displayName: "Itaú (Pix Recebimentos v2)",
  specVersion: "2.11.0",
  baseUrl: "https://secure.api.itau/pix_recebimentos/v2",
  oauthTokenUrl: "https://sts.itau.com.br/api/oauth/token",
  oauthAuthStyle: "body-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://devportal.itau.com.br/",
};

export const sicrediPixPreset: PixPspPreset = {
  id: "sicredi",
  displayName: "Sicredi (API Pix v2)",
  specVersion: "2.11.0",
  baseUrl: "https://api-pix.sicredi.com.br/api/v2",
  oauthTokenUrl: "https://api-pix.sicredi.com.br/oauth/token",
  oauthAuthStyle: "basic-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://developer.sicredi.com.br/",
};

export const bradescoPixPreset: PixPspPreset = {
  id: "bradesco",
  displayName: "Bradesco (API Pix v2)",
  specVersion: "2.11.0",
  baseUrl: "https://qrpix.bradesco.com.br/v2",
  oauthTokenUrl: "https://qrpix.bradesco.com.br/auth/server/oauth/token",
  oauthAuthStyle: "basic-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://developers.bradesco.com.br/",
};

export const santanderPixPreset: PixPspPreset = {
  id: "santander",
  displayName: "Santander Brasil (API Pix v2)",
  specVersion: "2.11.0",
  baseUrl: "https://trust-open.api.santander.com.br/api/v1/pix",
  oauthTokenUrl: "https://trust-open.api.santander.com.br/auth/oauth/v2/token",
  oauthAuthStyle: "body-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://developer.santander.com.br/",
};

export const btgPixPreset: PixPspPreset = {
  id: "btg",
  displayName: "BTG Pactual Empresas (API Pix)",
  specVersion: "2.11.0",
  baseUrl: "https://api.empresas.btgpactual.com/v1/pix",
  oauthTokenUrl: "https://id.btgpactual.com/oauth2/token",
  oauthAuthStyle: "basic-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://developers.empresas.btgpactual.com/",
};

export const c6PixPreset: PixPspPreset = {
  id: "c6",
  displayName: "C6 Bank (API Pix v2)",
  specVersion: "2.11.0",
  baseUrl: "https://baas-api.c6bank.info/v2/pix",
  oauthTokenUrl: "https://baas-api.c6bank.info/v1/auth",
  oauthAuthStyle: "body-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://developers.c6bank.com.br/",
};

export const pagbankPixPreset: PixPspPreset = {
  id: "pagbank",
  displayName: "PagBank (API Pix v2)",
  specVersion: "2.11.0",
  baseUrl: "https://secure.api.pagseguro.com/instant-payments",
  oauthTokenUrl: "https://secure.api.pagseguro.com/pix/oauth2",
  oauthAuthStyle: "basic-json",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://developer.pagbank.com.br/",
};

export const coraPixPreset: PixPspPreset = {
  id: "cora",
  displayName: "Cora (API Pix Direta mTLS)",
  specVersion: "2.11.0",
  baseUrl: "https://matls-clients.api.cora.com.br/pix/v2",
  oauthTokenUrl: "https://matls-clients.api.cora.com.br/token",
  oauthAuthStyle: "body-form",
  defaultScopes: DEFAULT_BACEN_SCOPES,
  requiresMtls: true,
  supportsSkipMtlsWebhookHeader: false,
  requiresDeveloperAppKey: false,
  docsUrl: "https://developers.cora.com.br/",
};

const PIX_PSP_REGISTRY = new Map<string, PixPspPreset>([
  [genericBacenPixPreset.id, genericBacenPixPreset],
  [efiPixPreset.id, efiPixPreset],
  [interPixPreset.id, interPixPreset],
  [bbPixPreset.id, bbPixPreset],
  [sicoobPixPreset.id, sicoobPixPreset],
  [itauPixPreset.id, itauPixPreset],
  [sicrediPixPreset.id, sicrediPixPreset],
  [bradescoPixPreset.id, bradescoPixPreset],
  [santanderPixPreset.id, santanderPixPreset],
  [btgPixPreset.id, btgPixPreset],
  [c6PixPreset.id, c6PixPreset],
  [pagbankPixPreset.id, pagbankPixPreset],
  [coraPixPreset.id, coraPixPreset],
]);

export function registerPixPspPreset(preset: PixPspPreset): void {
  PIX_PSP_REGISTRY.set(preset.id, preset);
}

export function getPixPspPreset(id: string): PixPspPreset {
  return PIX_PSP_REGISTRY.get(id) ?? genericBacenPixPreset;
}

export function listPixPspPresets(): PixPspPreset[] {
  return Array.from(PIX_PSP_REGISTRY.values());
}

// --- Official Bacen Pix API v2.11.0 Validators ---

const PIX_TXID_RE = /^[a-zA-Z0-9]{26,35}$/;
const PIX_RECEIVED_TXID_RE = /^[a-zA-Z0-9]{1,35}$/;
const PIX_E2EID_RE = /^E[0-9A-Z]{8}\d{12}[a-zA-Z0-9]{11}$/;
const PIX_CPF_RE = /^\d{11}$/;
// IN RFB 2229/2024 + Bacen Pix API v2.9.0+: Alphanumeric CNPJ (14 uppercase alphanumeric chars)
const PIX_ALPHANUMERIC_CNPJ_RE = /^[0-9A-Z]{14}$/;
const PIX_FISCAL_ACCESS_KEY_RE = /^[a-zA-Z0-9]{44,50}$/;
// Bacen Pix API v2.11.0 — Pix Automático identifiers & alphanumeric ISPB
const PIX_REC_ID_RE = /^R[RN][0-9A-Z]{8}\d{8}[a-zA-Z0-9]{11}$/;
const PIX_SOLIC_REC_ID_RE = /^SC[0-9A-Z]{8}\d{8}[a-zA-Z0-9]{11}$/;
const PIX_ISPB_RE = /^[0-9A-Z]{8}$/;
const PIX_BATCH_ID_RE = /^\d{1,19}$/;

export function isValidPixTxId(txid: string): boolean {
  return PIX_TXID_RE.test(txid);
}

export function isValidPixReceivedTxId(txid: string): boolean {
  return PIX_RECEIVED_TXID_RE.test(txid);
}

export function isValidPixEndToEndId(e2eid: string): boolean {
  return PIX_E2EID_RE.test(e2eid);
}

export function isValidPixRecId(idRec: string): boolean {
  return PIX_REC_ID_RE.test(idRec);
}

export function isValidPixSolicRecId(idSolicRec: string): boolean {
  return PIX_SOLIC_REC_ID_RE.test(idSolicRec);
}

export function isValidPixIspb(ispb: string): boolean {
  return PIX_ISPB_RE.test(ispb.trim().toUpperCase());
}

export function isValidPixBatchId(batchId: string | number): boolean {
  const s = String(batchId).trim();
  return PIX_BATCH_ID_RE.test(s) && s !== "0";
}

export function isValidCpf(value: string): boolean {
  return PIX_CPF_RE.test(value.replace(/\D/g, ""));
}

/**
 * Validates both traditional numeric CNPJs and post-IN RFB 2229/2024 alphanumeric CNPJs
 * per Bacen Pix API v2.9.0+ (`^[0-9A-Z]{14}$`).
 */
export function isValidAlphanumericCnpj(value: string): boolean {
  const normalized = normalizePixDocument(value);
  return PIX_ALPHANUMERIC_CNPJ_RE.test(normalized);
}

export function normalizePixDocument(value: string): string {
  return value.trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
}

export function isValidFiscalAccessKey(chave: string): boolean {
  return PIX_FISCAL_ACCESS_KEY_RE.test(chave.trim());
}

export function formatBacenMoney(amount: number): string {
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error(`Invalid monetary amount for Bacen Pix API: ${amount}`);
  }
  return amount.toFixed(2);
}

/**
 * Generates a Bacen-compliant `txid` (26..35 alphanumeric characters).
 * Optionally embeds a sanitized order number prefix to aid ERP reconciliation.
 */
export function generatePixTxId(orderNumber?: string): string {
  const cleanOrder = (orderNumber ?? "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 12);
  const prefix = cleanOrder ? `ERP${cleanOrder}` : "ERPSIDECAR";
  const needed = Math.max(26 - prefix.length, 16);
  const randomHex = crypto.randomBytes(Math.ceil(needed / 2)).toString("hex");
  return `${prefix}${randomHex}`.slice(0, 32);
}

/**
 * Generates a Bacen-compliant sandbox EndToEndId (`E<8-char ISPB><YYYYMMDDHHmm><11-char rand>` = 32 chars).
 */
export function generateSandboxEndToEndId(ispb = "00000000", now = new Date()): string {
  const cleanIspb = ispb.toUpperCase().replace(/[^0-9A-Z]/g, "").padEnd(8, "0").slice(0, 8);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getUTCFullYear(),
    pad2(now.getUTCMonth() + 1),
    pad2(now.getUTCDate()),
    pad2(now.getUTCHours()),
    pad2(now.getUTCMinutes()),
  ].join("");
  const suffix = crypto.randomBytes(8).toString("hex").slice(0, 11);
  return `E${cleanIspb}${stamp}${suffix}`;
}

/**
 * Generates a Bacen Pix Automático `idRec` (`R[R|N]<8-char ISPB><YYYYMMDD><11-char alnum>` = 29 chars).
 * Uses `RR` when `politicaRetentativa` allows post-due retries (`PERMITE_3R_7D`), otherwise `RN`.
 */
export function generateSandboxRecId(
  politicaRetentativa: "NAO_PERMITE" | "PERMITE_3R_7D" = "PERMITE_3R_7D",
  ispb = "00000000",
  now = new Date()
): string {
  const prefix = politicaRetentativa === "PERMITE_3R_7D" ? "RR" : "RN";
  const cleanIspb = ispb.toUpperCase().replace(/[^0-9A-Z]/g, "").padEnd(8, "0").slice(0, 8);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const datePart = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}`;
  const suffix = crypto.randomBytes(8).toString("hex").slice(0, 11);
  return `${prefix}${cleanIspb}${datePart}${suffix}`;
}

/**
 * Generates a Bacen Pix Automático `idSolicRec` (`SC<8-char ISPB><YYYYMMDD><11-char alnum>` = 29 chars).
 */
export function generateSandboxSolicRecId(ispb = "00000000", now = new Date()): string {
  const cleanIspb = ispb.toUpperCase().replace(/[^0-9A-Z]/g, "").padEnd(8, "0").slice(0, 8);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const datePart = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}`;
  const suffix = crypto.randomBytes(8).toString("hex").slice(0, 11);
  return `SC${cleanIspb}${datePart}${suffix}`;
}

// --- EMVCo BR Code (Pix Copia e Cola) + CRC16-CCITT (0x1021 / 0xFFFF) ---

function tlv(id: string, value: string): string {
  const len = String(Buffer.byteLength(value, "utf8")).padStart(2, "0");
  return `${id}${len}${value}`;
}

function sanitizeEmvText(input: string, maxLen: number): string {
  const ascii = input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 .\-/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (ascii || "ERP SIDECAR").slice(0, maxLen);
}

/**
 * Computes EMVCo / Bacen Manual de Padrões para Iniciação do Pix CRC16-CCITT
 * (polynomial 0x1021, initial value 0xFFFF) returned as 4 uppercase hex digits.
 */
export function computeCrc16Ccitt(payload: string): string {
  const bytes = Buffer.from(payload, "utf8");
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/**
 * Builds a valid EMVCo BR Code (Pix Copia e Cola) string for either:
 * - Dynamic QR Code (`locationUrl` from Bacen `loc.location`, POI Method `12`)
 * - Static QR Code (`pixKey` + optional `amount` + `txid`, POI Method `11`)
 */
export function buildPixBrCode(params: {
  locationUrl?: string;
  pixKey?: string;
  merchantName: string;
  merchantCity: string;
  amount?: number;
  txid?: string;
}): string {
  const gui = tlv("00", "br.gov.bcb.pix");
  let merchantAccountInfo: string;
  let poiMethod: string;

  if (params.locationUrl && params.locationUrl.trim()) {
    const cleanLoc = params.locationUrl.trim().replace(/^https?:\/\//i, "");
    merchantAccountInfo = tlv("26", `${gui}${tlv("25", cleanLoc)}`);
    poiMethod = tlv("01", "12");
  } else if (params.pixKey && params.pixKey.trim()) {
    merchantAccountInfo = tlv("26", `${gui}${tlv("01", params.pixKey.trim())}`);
    poiMethod = tlv("01", "11");
  } else {
    throw new Error("buildPixBrCode requires either 'locationUrl' (dynamic) or 'pixKey' (static).");
  }

  const parts: string[] = [
    tlv("00", "01"), // Payload Format Indicator
    poiMethod, // Point of Initiation Method (12 = dynamic, 11 = static)
    merchantAccountInfo,
    tlv("52", "0000"), // Merchant Category Code
    tlv("53", "986"), // Transaction Currency (BRL)
  ];

  if (typeof params.amount === "number" && params.amount > 0) {
    parts.push(tlv("54", formatBacenMoney(params.amount)));
  }

  parts.push(tlv("58", "BR"));
  parts.push(tlv("59", sanitizeEmvText(params.merchantName, 25)));
  parts.push(tlv("60", sanitizeEmvText(params.merchantCity, 15)));

  const txidRef = params.locationUrl ? "***" : (params.txid?.trim().slice(0, 25) || "***");
  parts.push(tlv("62", tlv("05", txidRef)));

  const withoutCrc = `${parts.join("")}6304`;
  return `${withoutCrc}${computeCrc16Ccitt(withoutCrc)}`;
}

/**
 * Verifies the CRC16-CCITT checksum (field 6304) of an EMVCo Pix BR Code.
 */
export function verifyPixBrCodeCrc(brCode: string): boolean {
  const trimmed = brCode.trim();
  if (trimmed.length < 12) return false;
  const tagIdx = trimmed.length - 8;
  if (trimmed.slice(tagIdx, tagIdx + 4) !== "6304") return false;
  const expected = computeCrc16Ccitt(trimmed.slice(0, trimmed.length - 4));
  return trimmed.slice(-4).toUpperCase() === expected;
}
