import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { requestLogContext, shouldLog } from "../src/core/request-log-context.js";
import { createSidecarApp, type SidecarRuntime } from "../src/server.js";

const runtimes: SidecarRuntime[] = [];
function runtime(level: "debug" | "info" | "warn" | "error") {
  const rt = createSidecarApp(loadConfig({}, {
    gatewayMode: "sandbox", databasePath: ":memory:", logFormat: "json", logLevel: level,
  }));
  runtimes.push(rt);
  return rt;
}
afterEach(async () => {
  vi.restoreAllMocks();
  while (runtimes.length) await runtimes.pop()?.close();
});

describe("request log correlation", () => {
  const trace = "1234567890abcdef1234567890abcdef";
  const parent = `00-${trace}-1234567890abcdef-01`;

  it("uses the incoming trace ID and creates a local span ID", () => {
    const first = requestLogContext(parent);
    const second = requestLogContext(parent);
    expect(first.traceId).toBe(trace);
    expect(first.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(first.spanId).not.toBe(second.spanId);
  });

  it.each([
    undefined, "secret", `00-${"0".repeat(32)}-1234567890abcdef-01`,
    `00-${trace}-${"0".repeat(16)}-01`, parent + "secret", parent.toUpperCase(),
    `ff-${trace}-1234567890abcdef-01`,
  ])("rejects malformed or unsupported traceparent %s", (value) => {
    const context = requestLogContext(value);
    expect(context.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(context.traceId).not.toBe(trace);
    expect(context.spanId).toMatch(/^[0-9a-f]{16}$/);
  });

  it("filters console access logs by severity and preserves correlation", async () => {
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    const rt = runtime("warn");
    const headers = { traceparent: parent, "x-request-id": "test-request" };
    await rt.app.request("/_sidecar/health", { headers });
    expect(logs).not.toHaveBeenCalled();
    await rt.app.request("/missing/private-token?secret=hidden", { headers });
    expect(logs).toHaveBeenCalledTimes(1);
    const line = String(logs.mock.calls[0]?.[0]);
    const entry = JSON.parse(line);
    expect(entry).toMatchObject({ level: "warn", traceId: trace, requestId: "test-request", path: "[unmatched]" });
    expect(entry.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(line).not.toContain("private-token");
    expect(line).not.toContain("hidden");
  });

  it("correlates sanitized errors with access logs", async () => {
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const rt = runtime("info");
    rt.app.get("/test/:id", () => { throw new Error("private-error"); });
    expect((await rt.app.request("/test/private-id", { headers: { traceparent: parent } })).status).toBe(500);
    const access = JSON.parse(String(logs.mock.calls.at(-1)?.[0]));
    const error = JSON.parse(String(errors.mock.calls[0]?.[0]));
    expect(error).toMatchObject({ traceId: trace, spanId: access.spanId, requestId: access.requestId, error: "Error" });
    expect(JSON.stringify([access, error])).not.toContain("private-error");
    expect(JSON.stringify([access, error])).not.toContain("private-id");
  });

  it("validates log levels and orders them", () => {
    expect(loadConfig({ LOG_LEVEL: "warn" }).logLevel).toBe("warn");
    expect(() => loadConfig({ LOG_LEVEL: "invalid" })).toThrow();
    expect(shouldLog("info", "warn")).toBe(false);
    expect(shouldLog("error", "warn")).toBe(true);
    expect(shouldLog("debug", "debug")).toBe(true);
  });
});
