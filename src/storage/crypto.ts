import crypto from "node:crypto";

const ENCRYPTED_PREFIX = "enc:v1:";
const KEY_DERIVATION_SALT = "erp-sidecar:aes-256-gcm:v1";
const derivedKeyCache = new Map<string, Buffer>();

function deriveAesKey(secret: string): Buffer {
  const cached = derivedKeyCache.get(secret);
  if (cached) return cached;
  const derived = crypto.scryptSync(secret, KEY_DERIVATION_SALT, 32);
  if (derivedKeyCache.size >= 32) {
    derivedKeyCache.clear();
  }
  derivedKeyCache.set(secret, derived);
  return derived;
}

/**
 * Encrypts sensitive strings (such as OAuth2 access/refresh tokens) using AES-256-GCM
 * when an encryption key is configured. Returns plaintext unchanged if key is omitted.
 */
export function encryptSecret(plaintext: string, encryptionKey?: string): string {
  if (!encryptionKey) return plaintext;

  const key = deriveAesKey(encryptionKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENCRYPTED_PREFIX}${iv.toString("base64")}.${authTag.toString("base64")}.${encrypted.toString("base64")}`;
}

export function decryptSecret(stored: string, encryptionKey?: string): string {
  if (!stored.startsWith(ENCRYPTED_PREFIX)) {
    return stored;
  }
  if (!encryptionKey) {
    throw new Error(
      "Stored OAuth token is encrypted, but SIDECAR_ENCRYPTION_KEY is not configured."
    );
  }

  const payload = stored.slice(ENCRYPTED_PREFIX.length);
  const parts = payload.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted token payload.");
  }

  const [ivB64, tagB64, dataB64] = parts as [string, string, string];
  const key = deriveAesKey(encryptionKey);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

/**
 * Computes Bling API v3 webhook signature header value: "sha256=<hex>".
 */
export function signBlingWebhook(rawBody: string | Buffer, clientSecret: string): string {
  const digest = crypto
    .createHmac("sha256", clientSecret)
    .update(rawBody)
    .digest("hex");
  return `sha256=${digest}`;
}

/**
 * Timing-safe verification of the X-Bling-Signature-256 webhook header.
 */
export function verifyBlingWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined | null,
  clientSecret: string
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }

  const expected = signBlingWebhook(rawBody, clientSecret);
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(signatureHeader.trim(), "utf8");

  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Builds the exact official Mercado Pago Webhook HMAC manifest string:
 * `id:<lowercase_data_id>;request-id:<x-request-id>;ts:<ts>;`
 * Per mercadopago.com.br/developers/pt docs: alphanumeric data.id values MUST be lowercased,
 * and missing optional parts are omitted.
 */
export function buildMercadoPagoManifest(params: {
  dataId?: string;
  requestId?: string;
  ts?: string;
}): string {
  const parts: string[] = [];
  if (params.dataId && params.dataId.trim().length > 0) {
    parts.push(`id:${params.dataId.trim().toLowerCase()};`);
  }
  if (params.requestId && params.requestId.trim().length > 0) {
    parts.push(`request-id:${params.requestId.trim()};`);
  }
  if (params.ts && params.ts.trim().length > 0) {
    parts.push(`ts:${params.ts.trim()};`);
  }
  return parts.join("");
}

/**
 * Signs a Mercado Pago webhook notification returning `x-signature` header value: `ts=<ts>,v1=<hex>`.
 */
export function signMercadoPagoWebhook(params: {
  dataId?: string;
  requestId?: string;
  ts?: string;
  secret: string;
}): { xSignature: string; manifest: string; ts: string } {
  const ts = params.ts ?? String(Math.floor(Date.now() / 1000));
  const manifest = buildMercadoPagoManifest({
    dataId: params.dataId,
    requestId: params.requestId,
    ts,
  });
  const v1 = crypto
    .createHmac("sha256", params.secret)
    .update(manifest, "utf8")
    .digest("hex");
  return {
    xSignature: `ts=${ts},v1=${v1}`,
    manifest,
    ts,
  };
}

/**
 * Timing-safe verification of Mercado Pago's `x-signature` (`ts=...,v1=...`) + `x-request-id` + `data.id`.
 */
export function verifyMercadoPagoWebhookSignature(params: {
  xSignature: string | undefined | null;
  xRequestId: string | undefined | null;
  dataId: string | undefined | null;
  secret: string;
  maxAgeSeconds?: number;
}): { valid: boolean; reason?: string; ts?: string } {
  if (!params.xSignature) {
    return { valid: false, reason: "Missing x-signature header." };
  }

  let ts = "";
  let v1 = "";
  for (const part of params.xSignature.split(",")) {
    const [k, ...rest] = part.split("=");
    const key = (k ?? "").trim();
    const val = rest.join("=").trim();
    if (key === "ts") ts = val;
    if (key === "v1") v1 = val;
  }

  if (!ts || !v1) {
    return { valid: false, reason: "Malformed x-signature header (expected ts=...,v1=...)." };
  }

  if (params.maxAgeSeconds && params.maxAgeSeconds > 0) {
    const rawNum = Number(ts);
    if (!Number.isFinite(rawNum)) {
      return { valid: false, reason: "Invalid numeric ts in x-signature." };
    }
    // Mercado Pago may emit ts in seconds or milliseconds depending on event version
    const tsMs = rawNum > 1e12 ? rawNum : rawNum * 1000;
    const ageSec = Math.abs(Date.now() - tsMs) / 1000;
    if (ageSec > params.maxAgeSeconds) {
      return {
        valid: false,
        reason: `Webhook timestamp expired (${Math.round(ageSec)}s > ${params.maxAgeSeconds}s).`,
      };
    }
  }

  const manifest = buildMercadoPagoManifest({
    dataId: params.dataId ?? undefined,
    requestId: params.xRequestId ?? undefined,
    ts,
  });

  const expected = crypto
    .createHmac("sha256", params.secret)
    .update(manifest, "utf8")
    .digest("hex");

  const valid = timingSafeStringEqual(expected, v1);
  return valid ? { valid: true, ts } : { valid: false, reason: "HMAC v1 signature mismatch.", ts };
}

/**
 * Generates an RFC 7636 PKCE verifier + S256 challenge pair (recommended by Mercado Livre OAuth 2.0).
 */
export function generatePkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
} {
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier, "ascii")
    .digest("base64url");
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

/**
 * Signs a Conta Azul webhook payload returning the official `X-CA-Signature-256` header:
 * `t=<unix_sec>,v1=<hex64>` (or `t=<unix_sec>,v1=<new>,v1=<previous>` during 24h secret rotation).
 *
 * Official spec (developers.contaazul.com/webhooks/how-it-works#assinatura):
 * - Algorithm: HMAC-SHA256
 * - Key: full signing secret INCLUDING the `whsec_` prefix as literal UTF-8 text (never decode!)
 * - Message: `<t>.<raw_body_bytes>` with no spaces
 */
export function signContaAzulWebhook(params: {
  rawBody: string | Buffer;
  secret: string;
  previousSecret?: string;
  timestampSec?: number;
}): { signatureHeader: string; timestampSec: number; v1: string; previousV1?: string } {
  const timestampSec = params.timestampSec ?? Math.floor(Date.now() / 1000);
  const rawBuf = Buffer.isBuffer(params.rawBody)
    ? params.rawBody
    : Buffer.from(params.rawBody, "utf8");
  const payload = Buffer.concat([Buffer.from(`${timestampSec}.`, "utf8"), rawBuf]);

  const v1 = crypto.createHmac("sha256", params.secret).update(payload).digest("hex");

  if (params.previousSecret && params.previousSecret.trim().length > 0) {
    const previousV1 = crypto
      .createHmac("sha256", params.previousSecret)
      .update(payload)
      .digest("hex");
    return {
      signatureHeader: `t=${timestampSec},v1=${v1},v1=${previousV1}`,
      timestampSec,
      v1,
      previousV1,
    };
  }

  return {
    signatureHeader: `t=${timestampSec},v1=${v1}`,
    timestampSec,
    v1,
  };
}

/**
 * Timing-safe verification of Conta Azul's `X-CA-Signature-256` header:
 * - Supports multiple `v1=` signatures sent simultaneously during 24h secret rotation
 * - Supports checking both current (`secret`) and previous (`previousSecret`) signing keys
 * - Enforces optional anti-replay tolerance (official recommendation: 300s / 5 minutes)
 * - Uses literal `whsec_*` key over raw request bytes (`<t>.<rawBodyBytes>`)
 */
export function verifyContaAzulWebhookSignature(params: {
  rawBody: string | Buffer;
  signatureHeader: string | undefined | null;
  secret: string;
  previousSecret?: string;
  maxAgeSeconds?: number;
  nowMs?: number;
}): {
  valid: boolean;
  reason?: string;
  timestampSec?: number;
  matchedSecret?: "primary" | "previous";
} {
  if (!params.signatureHeader || !params.signatureHeader.trim()) {
    return { valid: false, reason: "Missing X-CA-Signature-256 header." };
  }

  let tRaw = "";
  const v1List: string[] = [];

  for (const part of params.signatureHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key === "t" && !tRaw) {
      tRaw = val;
    } else if (key === "v1" && val.length > 0) {
      v1List.push(val.toLowerCase());
    }
  }

  if (!tRaw || v1List.length === 0) {
    return {
      valid: false,
      reason: "Malformed X-CA-Signature-256 header (expected t=<unix>,v1=<hex64>).",
    };
  }

  const timestampSec = Number(tRaw);
  if (!Number.isInteger(timestampSec) || timestampSec <= 0) {
    return { valid: false, reason: "Invalid integer timestamp 't' in X-CA-Signature-256." };
  }

  const maxAgeSec = params.maxAgeSeconds ?? 300;
  if (maxAgeSec > 0) {
    const nowSec = (params.nowMs ?? Date.now()) / 1000;
    const deltaSec = Math.abs(nowSec - timestampSec);
    if (deltaSec > maxAgeSec) {
      return {
        valid: false,
        timestampSec,
        reason: `Webhook timestamp outside ±${maxAgeSec}s replay window (${Math.round(deltaSec)}s delta).`,
      };
    }
  }

  const rawBuf = Buffer.isBuffer(params.rawBody)
    ? params.rawBody
    : Buffer.from(params.rawBody, "utf8");
  const signedPayload = Buffer.concat([Buffer.from(`${tRaw}.`, "utf8"), rawBuf]);

  const candidates: Array<{ label: "primary" | "previous"; secret: string }> = [
    { label: "primary", secret: params.secret },
  ];
  if (params.previousSecret && params.previousSecret.trim().length > 0) {
    candidates.push({ label: "previous", secret: params.previousSecret });
  }

  for (const candidate of candidates) {
    const expected = crypto
      .createHmac("sha256", candidate.secret)
      .update(signedPayload)
      .digest("hex");
    for (const providedV1 of v1List) {
      if (timingSafeStringEqual(expected, providedV1)) {
        return {
          valid: true,
          timestampSec,
          matchedSecret: candidate.label,
        };
      }
    }
  }

  return {
    valid: false,
    timestampSec,
    reason: "HMAC-SHA256 v1 signature mismatch.",
  };
}

const OPENBOT_DELIVERY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

export function isValidOpenBotDeliveryId(value: string): boolean {
  return OPENBOT_DELIVERY_ID_RE.test(value);
}

/**
 * Signs an outgoing OpenBot Webhook Routine request per OpenBot's documented format:
 * - Headers: X-OpenBot-Timestamp, X-OpenBot-Delivery-Id, X-OpenBot-Signature (`sha256=<hex>`)
 * - Signed bytes: `<timestamp>.<deliveryId>.<rawBodyBytes>`
 * - HMAC key: routine signing secret as literal UTF-8 text (e.g. `whsec_...`)
 */
export function signOpenBotWebhook(params: {
  rawBody: string | Buffer;
  deliveryId: string;
  secret: string;
  timestampSec?: number;
}): {
  timestamp: string;
  deliveryId: string;
  signatureHeader: string;
  signatureHex: string;
} {
  if (!isValidOpenBotDeliveryId(params.deliveryId)) {
    throw new Error(
      "Invalid OpenBot deliveryId: must be 1..256 ASCII chars [A-Za-z0-9._:-] starting with a letter or digit."
    );
  }
  const timestamp = String(params.timestampSec ?? Math.floor(Date.now() / 1000));
  const rawBuf = Buffer.isBuffer(params.rawBody)
    ? params.rawBody
    : Buffer.from(params.rawBody, "utf8");
  const signedPayload = Buffer.concat([
    Buffer.from(`${timestamp}.${params.deliveryId}.`, "utf8"),
    rawBuf,
  ]);
  const signatureHex = crypto
    .createHmac("sha256", params.secret)
    .update(signedPayload)
    .digest("hex");

  return {
    timestamp,
    deliveryId: params.deliveryId,
    signatureHeader: `sha256=${signatureHex}`,
    signatureHex,
  };
}

/**
 * Timing-safe verification of OpenBot webhook headers (`X-OpenBot-Timestamp`,
 * `X-OpenBot-Delivery-Id`, `X-OpenBot-Signature`) with ±300s default replay window.
 */
export function verifyOpenBotWebhookSignature(params: {
  rawBody: string | Buffer;
  timestamp: string | undefined | null;
  deliveryId: string | undefined | null;
  signatureHeader: string | undefined | null;
  secret: string;
  maxAgeSeconds?: number;
  nowMs?: number;
}): { valid: boolean; reason?: string; timestampSec?: number } {
  const tsRaw = (params.timestamp ?? "").trim();
  const deliveryId = (params.deliveryId ?? "").trim();
  const sigHeader = (params.signatureHeader ?? "").trim();

  if (!tsRaw || !deliveryId || !sigHeader) {
    return {
      valid: false,
      reason: "Missing required OpenBot signature headers (X-OpenBot-Timestamp, X-OpenBot-Delivery-Id, X-OpenBot-Signature).",
    };
  }
  if (!isValidOpenBotDeliveryId(deliveryId)) {
    return { valid: false, reason: "Invalid X-OpenBot-Delivery-Id format." };
  }
  if (!sigHeader.startsWith("sha256=")) {
    return { valid: false, reason: "X-OpenBot-Signature must start with 'sha256='." };
  }

  const timestampSec = Number(tsRaw);
  if (!Number.isInteger(timestampSec) || timestampSec <= 0) {
    return { valid: false, reason: "Invalid integer X-OpenBot-Timestamp." };
  }

  const maxAgeSec = params.maxAgeSeconds ?? 300;
  if (maxAgeSec > 0) {
    const nowSec = (params.nowMs ?? Date.now()) / 1000;
    const deltaSec = Math.abs(nowSec - timestampSec);
    if (deltaSec > maxAgeSec) {
      return {
        valid: false,
        timestampSec,
        reason: `OpenBot timestamp outside ±${maxAgeSec}s replay window (${Math.round(deltaSec)}s delta).`,
      };
    }
  }

  const expected = signOpenBotWebhook({
    rawBody: params.rawBody,
    deliveryId,
    secret: params.secret,
    timestampSec,
  });

  const valid = timingSafeStringEqual(expected.signatureHeader, sigHeader.toLowerCase());
  return valid
    ? { valid: true, timestampSec }
    : { valid: false, timestampSec, reason: "OpenBot HMAC-SHA256 signature mismatch." };
}

/**
 * Signs a Standard Webhooks v1 request (`webhook-id`, `webhook-timestamp`,
 * `webhook-signature: v1,<base64>`), which OpenBot webhook routines also accept.
 */
export function signStandardWebhook(params: {
  rawBody: string | Buffer;
  webhookId: string;
  secret: string;
  timestampSec?: number;
}): {
  webhookId: string;
  webhookTimestamp: string;
  webhookSignature: string;
} {
  if (!isValidOpenBotDeliveryId(params.webhookId)) {
    throw new Error(
      "Invalid Standard Webhooks webhookId: must be 1..256 ASCII chars [A-Za-z0-9._:-] starting with a letter or digit."
    );
  }
  const webhookTimestamp = String(params.timestampSec ?? Math.floor(Date.now() / 1000));
  const rawBuf = Buffer.isBuffer(params.rawBody)
    ? params.rawBody
    : Buffer.from(params.rawBody, "utf8");
  const signedPayload = Buffer.concat([
    Buffer.from(`${params.webhookId}.${webhookTimestamp}.`, "utf8"),
    rawBuf,
  ]);
  const keyBytes = params.secret.startsWith("whsec_")
    ? Buffer.from(params.secret.slice(6), "base64")
    : Buffer.from(params.secret, "utf8");
  const digestB64 = crypto
    .createHmac("sha256", keyBytes)
    .update(signedPayload)
    .digest("base64");

  return {
    webhookId: params.webhookId,
    webhookTimestamp,
    webhookSignature: `v1,${digestB64}`,
  };
}

const AGENTES_CHAT_SECRET_RE = /^\S{8,512}$/;

/**
 * Validates an agentes.chat Routine Hook signing secret per ADR 0106:
 * 8..512 non-whitespace characters.
 */
export function isValidAgentesChatWebhookSecret(secret: string): boolean {
  return AGENTES_CHAT_SECRET_RE.test(secret);
}

/**
 * Signs an outgoing agentes.chat Routine Hook request (ADR 0106):
 * - Header: `X-Agentes-Signature: sha256=<lowercase-hex>` (also compatible with `X-Hub-Signature-256`)
 * - Signed bytes: raw UTF-8 HTTP request body directly (no timestamp prefix)
 * - Algorithm: HMAC-SHA256
 */
export function signAgentesChatWebhook(params: {
  rawBody: string | Buffer;
  secret: string;
}): {
  signatureHeader: string;
  signatureHex: string;
  algorithm: "hmac-sha256";
} {
  if (!isValidAgentesChatWebhookSecret(params.secret)) {
    throw new Error(
      "Invalid agentes.chat webhook secret: expected 8..512 non-whitespace characters."
    );
  }
  const rawBuf = Buffer.isBuffer(params.rawBody)
    ? params.rawBody
    : Buffer.from(params.rawBody, "utf8");
  const signatureHex = crypto
    .createHmac("sha256", params.secret)
    .update(rawBuf)
    .digest("hex");

  return {
    signatureHeader: `sha256=${signatureHex}`,
    signatureHex,
    algorithm: "hmac-sha256",
  };
}

/**
 * Timing-safe verification of agentes.chat `X-Agentes-Signature` / `X-Hub-Signature-256`
 * (`sha256=<hex>`) over raw request body bytes.
 */
export function verifyAgentesChatWebhookSignature(params: {
  rawBody: string | Buffer;
  signatureHeader: string | undefined | null;
  secret: string;
}): { valid: boolean; reason?: string } {
  const sigHeader = (params.signatureHeader ?? "").trim();
  if (!sigHeader) {
    return { valid: false, reason: "Missing X-Agentes-Signature header." };
  }
  if (!sigHeader.toLowerCase().startsWith("sha256=")) {
    return { valid: false, reason: "X-Agentes-Signature must start with 'sha256='." };
  }
  const providedHex = sigHeader.slice(7).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return { valid: false, reason: "X-Agentes-Signature must contain a 64-char hex digest." };
  }
  if (!isValidAgentesChatWebhookSecret(params.secret)) {
    return { valid: false, reason: "Invalid agentes.chat webhook secret format." };
  }
  const expected = signAgentesChatWebhook({
    rawBody: params.rawBody,
    secret: params.secret,
  });
  const valid = timingSafeStringEqual(expected.signatureHex, providedHex);
  return valid
    ? { valid: true }
    : { valid: false, reason: "agentes.chat HMAC-SHA256 signature mismatch." };
}
