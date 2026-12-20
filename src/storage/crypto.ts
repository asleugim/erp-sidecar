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
