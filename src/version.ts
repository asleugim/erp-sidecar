/**
 * Single source of truth for the runtime version across HTTP endpoints,
 * CLI banner, MCP serverInfo, User-Agent headers, and Dashboard UI.
 * Verified against package.json and server.json in Vitest.
 */
export const APP_VERSION = "0.10.0";

const [major = "0", minor = "0"] = APP_VERSION.split(".");
export const APP_MINOR_LABEL = `v${major}.${minor}`;
export const APP_USER_AGENT = `erp-sidecar/${APP_VERSION}`;
