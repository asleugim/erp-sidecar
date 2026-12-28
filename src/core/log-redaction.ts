const REDACTED = "[REDACTED]";
const sensitiveKey = /(?:password|passwd|passphrase|secret|token|apikey|authorization|cookie|credential|privatekey|cpf|cnpj)/i;

/** Mask common credential and Brazilian document formats in log strings. */
export function redactLogString(value: string): string {
  return value
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi, "$1 [REDACTED]")
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/\b(password|passwd|passphrase|client_secret|api_key|webhook_secret|access_token|refresh_token)\s*[:=]\s*[^\s,;&]+/gi, "$1=[REDACTED]")
    .replace(/([?&](?:access_token|refresh_token|client_secret|api_key|apikey|password|token)=)[^&#\s]*/gi, "$1[REDACTED]")
    .replace(/\b(?:\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2})\b/g, REDACTED)
    .replace(/\b(?:\d{14}|\d{11})\b/g, REDACTED);
}

/**
 * Sanitize structured log data without mutating its source. Unknown objects,
 * accessors, cycles and excessive depth are suppressed rather than inspected.
 */
export function redactLogValue(value: unknown): unknown {
  const seen = new WeakSet<object>();
  function visit(item: unknown, depth: number): unknown {
    if (item === undefined) return item;
    if (typeof item === "string") return redactLogString(item);
    if (item === null || typeof item === "boolean" || typeof item === "number") return item;
    if (typeof item !== "object" || depth > 12 || seen.has(item)) return REDACTED;
    if (item instanceof Error) return REDACTED;
    const prototype = Object.getPrototypeOf(item);
    if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) return REDACTED;
    seen.add(item);
    if (Array.isArray(item)) {
      const descriptors = Object.getOwnPropertyDescriptors(item);
      return Array.from({ length: item.length }, (_, i) => {
        const descriptor = descriptors[String(i)];
        return descriptor && "value" in descriptor ? visit(descriptor.value, depth + 1) : REDACTED;
      });
    }
    const result: Record<string, unknown> = {};
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(item))) {
      if (!descriptor.enumerable) continue;
      const normalized = key.replace(/[^a-z0-9]/gi, "");
      const sanitized = sensitiveKey.test(normalized) || !("value" in descriptor)
        ? REDACTED
        : visit(descriptor.value, depth + 1);
      Object.defineProperty(result, key, {
        value: sanitized, enumerable: true, writable: true, configurable: true,
      });
    }
    return result;
  }
  return visit(value, 0);
}
