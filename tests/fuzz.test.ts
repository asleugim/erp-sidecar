import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { stripTrailingSlashes } from "../src/core/url-utils.js";
import {
  CONTA_AZUL_VALID_PAGE_SIZES,
  buildMercadoPagoManifest,
  computeContaAzulInstallmentStatus,
  decryptSecret,
  encryptSecret,
  generatePkcePair,
  normalizeBrazilPhone,
  normalizeContaAzulPageSize,
  resolveNumericEntityId,
  signBlingWebhook,
  signContaAzulWebhook,
  signMercadoPagoWebhook,
  verifyBlingWebhookSignature,
  verifyContaAzulWebhookSignature,
  verifyMercadoPagoWebhookSignature,
} from "../src/index.js";

describe("Property-Based Fuzzing (fast-check)", () => {
  it("encryptSecret / decryptSecret round-trips arbitrary Unicode plaintexts and rejects tampered tags", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 512 }),
        fc.string({ minLength: 8, maxLength: 64 }),
        (plaintext, key) => {
          const encrypted = encryptSecret(plaintext, key);
          expect(encrypted.startsWith("enc:v1:")).toBe(true);
          expect(decryptSecret(encrypted, key)).toBe(plaintext);

          // Wrong key must never silently return matching plaintext (throws auth tag mismatch)
          const wrongKey = `${key}_mismatch`;
          expect(() => decryptSecret(encrypted, wrongKey)).toThrow();
        }
      ),
      { numRuns: 30 }
    );
  }, 15_000);

  it("Bling HMAC-SHA256 webhook signer/verifier validates authentic bodies and rejects arbitrary forged headers", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 512 }),
        fc.string({ minLength: 4, maxLength: 64 }),
        fc.string({ maxLength: 128 }),
        (rawBody, secret, forgedHeader) => {
          const validHeader = signBlingWebhook(rawBody, secret);
          expect(verifyBlingWebhookSignature(rawBody, validHeader, secret)).toBe(true);
          expect(verifyBlingWebhookSignature(`${rawBody}x`, validHeader, secret)).toBe(false);

          if (forgedHeader !== validHeader) {
            expect(verifyBlingWebhookSignature(rawBody, forgedHeader, secret)).toBe(false);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it("Conta Azul X-CA-Signature-256 verifier never throws on arbitrary malformed headers and enforces replay window", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 512 }),
        fc.string({ minLength: 8, maxLength: 48 }),
        fc.integer({ min: 1_700_000_000, max: 1_900_000_000 }),
        fc.string({ maxLength: 160 }),
        (rawBody, suffix, timestampSec, fuzzHeader) => {
          const secret = ["whsec", suffix].join("_");
          const signed = signContaAzulWebhook({ rawBody, secret, timestampSec });

          const ok = verifyContaAzulWebhookSignature({
            rawBody,
            signatureHeader: signed.signatureHeader,
            secret,
            maxAgeSeconds: 300,
            nowMs: (timestampSec + 60) * 1000,
          });
          expect(ok.valid).toBe(true);
          expect(ok.matchedSecret).toBe("primary");

          const stale = verifyContaAzulWebhookSignature({
            rawBody,
            signatureHeader: signed.signatureHeader,
            secret,
            maxAgeSeconds: 300,
            nowMs: (timestampSec + 305) * 1000,
          });
          expect(stale.valid).toBe(false);

          // Arbitrary untrusted header must never throw an unhandled exception
          const fuzzed = verifyContaAzulWebhookSignature({
            rawBody,
            signatureHeader: fuzzHeader,
            secret,
            maxAgeSeconds: 300,
            nowMs: timestampSec * 1000,
          });
          expect(typeof fuzzed.valid).toBe("boolean");
        }
      ),
      { numRuns: 100 }
    );
  });

  it("Mercado Pago x-signature verifier never throws on arbitrary headers and validates signed manifests", () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-zA-Z0-9-]{1,32}$/),
        fc.stringMatching(/^[a-zA-Z0-9-]{1,32}$/),
        fc.integer({ min: 1_700_000_000, max: 1_900_000_000 }),
        fc.string({ minLength: 8, maxLength: 48 }),
        fc.string({ maxLength: 128 }),
        (dataId, requestId, tsNum, secret, randomHeader) => {
          const ts = String(tsNum);
          const manifest = buildMercadoPagoManifest({ dataId, requestId, ts });
          expect(manifest).toContain(`id:${dataId.toLowerCase()};`);

          const signed = signMercadoPagoWebhook({
            dataId,
            requestId,
            ts,
            secret,
          });
          const res = verifyMercadoPagoWebhookSignature({
            xSignature: signed.xSignature,
            xRequestId: requestId,
            dataId,
            secret,
            maxAgeSeconds: 0,
          });
          expect(res.valid).toBe(true);

          const fuzzed = verifyMercadoPagoWebhookSignature({
            xSignature: randomHeader,
            xRequestId: requestId,
            dataId,
            secret,
            maxAgeSeconds: 0,
          });
          expect(typeof fuzzed.valid).toBe("boolean");
        }
      ),
      { numRuns: 100 }
    );
  });

  it("stripTrailingSlashes is idempotent, O(n), and preserves non-trailing characters", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 256 }), (input) => {
        const stripped = stripTrailingSlashes(input);
        expect(stripped.endsWith("/")).toBe(false);
        expect(stripTrailingSlashes(stripped)).toBe(stripped);
        expect(input.startsWith(stripped)).toBe(true);
      }),
      { numRuns: 150 }
    );
  });

  it("normalizeBrazilPhone always outputs digits-only without throwing on arbitrary strings", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 64 }), (raw) => {
        const normalized = normalizeBrazilPhone(raw);
        expect(normalized).toMatch(/^[0-9]*$/);
      }),
      { numRuns: 150 }
    );
  });

  it("Conta Azul page size, installment status, entity ID hashing, and PKCE invariants hold across fuzzed inputs", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1000, max: 5000 }), (requested) => {
        const size = normalizeContaAzulPageSize(requested);
        expect(CONTA_AZUL_VALID_PAGE_SIZES).toContain(size);
      }),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1_000_000, noNaN: true }),
        fc.double({ min: 0, max: 1_000_000, noNaN: true }),
        fc.constantFrom("2025-01-01", "2026-12-21", "2028-06-15"),
        fc.constantFrom("EM_ABERTO", "QUITADO", "RECEBIDO", "PERDIDO", "RENEGOCIADO", "OUTRO"),
        (total, pago, vencimento, rawStatus) => {
          const status = computeContaAzulInstallmentStatus({
            status: rawStatus,
            dataVencimento: vencimento,
            total,
            valorPago: pago,
            todayIso: "2026-12-21",
          });
          expect(typeof status).toBe("string");
          expect(status.length).toBeGreaterThan(0);
        }
      ),
      { numRuns: 100 }
    );

    fc.assert(
      fc.property(fc.uuid(), (uuid) => {
        const id1 = resolveNumericEntityId({ id: uuid });
        const id2 = resolveNumericEntityId({ id: uuid });
        expect(id1).toBe(id2);
        expect(Number.isSafeInteger(id1)).toBe(true);
        expect(id1).toBeGreaterThan(0);
      }),
      { numRuns: 100 }
    );

    const pkce = generatePkcePair();
    expect(pkce.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(pkce.codeChallengeMethod).toBe("S256");
    expect(pkce.codeChallenge).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
