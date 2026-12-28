import { randomBytes } from "node:crypto";

export type LogLevel = "debug" | "info" | "warn" | "error";

const severity: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export function shouldLog(level: LogLevel, minimum: LogLevel): boolean {
  return severity[level] >= severity[minimum];
}

function randomId(bytes: number): string {
  let id: string;
  do {
    id = randomBytes(bytes).toString("hex");
  } while (/^0+$/.test(id));
  return id;
}

/**
 * Correlate request logs with a valid W3C version 00 traceparent.
 * The span ID identifies this local request, not the incoming parent span.
 * This helper does not export spans or establish an OpenTelemetry provider.
 */
export function requestLogContext(traceparent: string | undefined): {
  traceId: string;
  spanId: string;
} {
  const match = traceparent?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/);
  const traceId = match && !/^0+$/.test(match[1]!) && !/^0+$/.test(match[2]!)
    ? match[1]!
    : randomId(16);
  return { traceId, spanId: randomId(8) };
}
