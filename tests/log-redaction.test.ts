import { describe, expect, it, vi, afterEach } from "vitest";
import { redactLogString, redactLogValue } from "../src/core/log-redaction.js";
import { loadConfig } from "../src/config.js";
import { createSidecarApp } from "../src/server.js";

afterEach(() => vi.restoreAllMocks());

describe("log redaction", () => {
  it("masks nested credentials and Brazilian documents without changing input", () => {
    const input = {
      headers: { Authorization: "Bearer secret", "X-API-Key": "private-key" },
      mtlsPassphrase: "private-pass", webhook_secret: "private-hook",
      data: ["123.456.789-01", "12.345.678/0001-90", "12345678901", "12345678000190"],
      requestId: "req-42",
    };
    const result = JSON.stringify(redactLogValue(input));
    for (const secret of ["Bearer secret", "private-key", "private-pass", "private-hook",
      "123.456.789-01", "12.345.678/0001-90", "12345678901", "12345678000190"]) {
      expect(result).not.toContain(secret);
    }
    expect(result).toContain("req-42");
    expect(input.mtlsPassphrase).toBe("private-pass");
  });

  it("masks credentials in text and URLs", () => {
    const result = redactLogString("Bearer abc.def https://user:pass@example.org/?access_token=secret&ok=1 password=hidden");
    expect(result).not.toMatch(/abc\.def|user:pass|secret|hidden/);
    expect(result).toContain("example.org");
  });

  it("suppresses errors, cycles and getters without invoking them", () => {
    const getter = vi.fn(() => "secret");
    const input: Record<string, unknown> = { error: new Error("secret") };
    Object.defineProperty(input, "unsafe", { get: getter, enumerable: true });
    input.self = input;
    expect(JSON.stringify(redactLogValue(input))).not.toContain("secret");
    expect(getter).not.toHaveBeenCalled();
  });

  it("preserves absent optional fields and skips non-enumerable properties", () => {
    const getter = vi.fn(() => "hidden-secret");
    const input = { requestId: "req-1", tenantId: undefined };
    Object.defineProperty(input, "hidden", { get: getter, enumerable: false });
    const result = redactLogValue(input) as Record<string, unknown>;
    expect(result.tenantId).toBeUndefined();
    expect(JSON.stringify(result)).toBe('{"requestId":"req-1"}');
    expect(result).not.toHaveProperty("hidden");
    expect(getter).not.toHaveBeenCalled();
  });

  it("redacts request identifiers before delivering access logs", async () => {
    const entries: unknown[] = [];
    const rt = createSidecarApp(loadConfig({}, {
      gatewayMode: "sandbox", databasePath: ":memory:", logFormat: "silent",
    }), { onAccessLog: entry => entries.push(entry) });
    try {
      await rt.app.request("/_sidecar/health", { headers: { "x-request-id": "12345678901" } });
      expect(JSON.stringify(entries)).not.toContain("12345678901");
      expect(JSON.stringify(entries)).toContain("[REDACTED]");
    } finally {
      await rt.close();
    }
  });
});
