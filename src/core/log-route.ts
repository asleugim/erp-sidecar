import type { Context } from "hono";
import { matchedRoutes } from "hono/route";

/** Use the registered route template, never a caller-controlled path segment. */
export function accessLogRoute(c: Context): string {
  const routes = matchedRoutes(c);
  for (let i = routes.length - 1; i >= 0; i--) {
    const path = routes[i]?.path;
    if (path && path !== "*" && path !== "/*") return path;
  }
  return "[unmatched]";
}

/** Exception messages can contain credentials, URLs or customer data. */
export function logErrorKind(error: unknown): string {
  if (error instanceof TypeError) return "TypeError";
  if (error instanceof RangeError) return "RangeError";
  if (error instanceof SyntaxError) return "SyntaxError";
  if (error instanceof Error) return "Error";
  return "NonError";
}
