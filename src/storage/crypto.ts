import crypto from "node:crypto";

const ENCRYPTED_PREFIX = "enc:v1:";

function deriveAesKey(secret: string): Buffer {
  return crypto.createHash("sha256").update(secret, "utf8").digest();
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
