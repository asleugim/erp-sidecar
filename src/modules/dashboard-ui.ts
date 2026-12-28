import type { ErpProviderId } from "../config.js";
import { APP_MINOR_LABEL } from "../version.js";

export interface DashboardUiOptions {
  provider: ErpProviderId;
  mode: "sandbox" | "live";
  storageDriver: "sqlite" | "postgres";
  requiresAdminKey: boolean;
}

/**
 * Renders a zero-dependency, self-contained developer observability, BI, Finance & RTC console
 * served at GET /_sidecar/ui. Works offline/in Docker with no external CDN calls.
 */
export function renderDashboardHtml(options: DashboardUiOptions): string {
  const providerLabel = options.provider;
  const modeLabel = options.mode;
  const driverLabel = options.storageDriver === "postgres" ? "postgresql" : "sqlite";
  const isContaAzul = options.provider === "conta-azul-v2";
  const isBling = options.provider === "bling-v3";
  const defaultProxyPath = isContaAzul
    ? "/v1/pessoas?pagina=1&tamanho_pagina=10"
    : options.provider === "olist-v3"
      ? "/v3/produtos?limit=10&offset=0"
      : "/v3/produtos?pagina=1&limite=10";
  const defaultOrderSample = isContaAzul
    ? "2046"
    : options.provider === "olist-v3"
      ? "50021"
      : "10042";
  const defaultStockSample = isContaAzul
    ? "CA-ERP-001"
    : options.provider === "olist-v3"
      ? "OLIST-CAF-01"
      : "cafeteira";

  return `<!DOCTYPE html>
<html lang="pt-BR" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ERP Sidecar — Console Operacional, BI, Webhooks &amp; MCP</title>
  <style>
    :root {
      --bg: #09090b;
      --rail: #0c0c0f;
      --surface: #111115;
      --surface-subtle: #15151a;
      --surface-hover: #1b1b22;
      --surface-active: #1f1f27;
      --border: #23232b;
      --border-strong: #343440;
      --text: #f4f4f6;
      --text-secondary: #a1a1ad;
      --text-muted: #71717d;
      --accent: #3b82f6;
      --accent-soft: rgba(59, 130, 246, 0.13);
      --accent-border: rgba(59, 130, 246, 0.35);
      --btn-primary-bg: #f4f4f6;
      --btn-primary-fg: #09090b;
      --btn-primary-hover: #e2e2e8;
      --ok: #22c55e;
      --ok-soft: rgba(34, 197, 94, 0.1);
      --ok-border: rgba(34, 197, 94, 0.28);
      --warn: #eab308;
      --warn-soft: rgba(234, 179, 8, 0.1);
      --warn-border: rgba(234, 179, 8, 0.3);
      --danger: #ef4444;
      --danger-soft: rgba(239, 68, 68, 0.1);
      --danger-border: rgba(239, 68, 68, 0.3);
      --code-bg: #0b0b0e;
      --shadow-overlay: 0 24px 64px rgba(0, 0, 0, 0.65);
      --radius: 6px;
      --radius-lg: 8px;
      --mono: ui-monospace, "JetBrains Mono", "Cascadia Code", SFMono-Regular, Menlo, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    }

    html[data-theme="light"] {
      --bg: #f6f7f9;
      --rail: #ffffff;
      --surface: #ffffff;
      --surface-subtle: #f9fafb;
      --surface-hover: #f2f4f7;
      --surface-active: #eef2f8;
      --border: #e4e7ec;
      --border-strong: #cfd5df;
      --text: #101828;
      --text-secondary: #475467;
      --text-muted: #667085;
      --accent: #2563eb;
      --accent-soft: rgba(37, 99, 235, 0.08);
      --accent-border: rgba(37, 99, 235, 0.28);
      --btn-primary-bg: #101828;
      --btn-primary-fg: #ffffff;
      --btn-primary-hover: #1d2939;
      --ok: #15803d;
      --ok-soft: rgba(21, 128, 61, 0.08);
      --ok-border: rgba(21, 128, 61, 0.24);
      --warn: #a16207;
      --warn-soft: rgba(161, 98, 7, 0.09);
      --warn-border: rgba(161, 98, 7, 0.25);
      --danger: #dc2626;
      --danger-soft: rgba(220, 38, 38, 0.08);
      --danger-border: rgba(220, 38, 38, 0.25);
      --code-bg: #f4f5f7;
      --shadow-overlay: 0 20px 48px rgba(16, 24, 40, 0.16);
    }

    *, *::before, *::after { box-sizing: border-box; }

    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      font-size: 13px;
      line-height: 1.48;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }

    /* Accessible keyboard-only focus (no yellow box on mouse clicks) */
    :focus { outline: none; }
    :focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }

    /* Scrollbars */
    ::-webkit-scrollbar { width: 7px; height: 7px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 4px; }

    /* Shell */
    .shell {
      display: grid;
      grid-template-columns: 244px minmax(0, 1fr);
      min-height: 100vh;
    }

    /* Sidebar Rail */
    aside.sidebar {
      background: var(--rail);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      position: sticky;
      top: 0;
      height: 100vh;
      overflow-y: auto;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 13px 14px;
      border-bottom: 1px solid var(--border);
    }

    .brand-mark {
      width: 26px;
      height: 26px;
      border-radius: 6px;
      background: var(--text);
      color: var(--bg);
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .brand-meta { min-width: 0; flex: 1; }
    .brand-title-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .brand-meta h1 {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: -0.015em;
      line-height: 1.2;
    }
    .version-chip {
      font-family: var(--mono);
      font-size: 10px;
      color: var(--text-muted);
      background: var(--surface-subtle);
      border: 1px solid var(--border);
      padding: 1px 5px;
      border-radius: 4px;
    }
    .brand-sub {
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--text-muted);
      margin-top: 2px;
      display: flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .env-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 7px 14px;
      border-bottom: 1px solid var(--border);
      background: var(--surface-subtle);
    }

    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-family: var(--mono);
      font-size: 10.5px;
      font-weight: 500;
      color: var(--text-secondary);
    }

    .dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--text-muted);
      flex-shrink: 0;
    }
    .dot.ok { background: var(--ok); }
    .dot.warn { background: var(--warn); }
    .dot.danger { background: var(--danger); }
    .dot.accent { background: var(--accent); }

    .cmd-trigger-wrap {
      padding: 10px 10px 4px;
    }

    .cmd-trigger {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 9px;
      border-radius: var(--radius);
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text-muted);
      font-size: 12px;
      font-weight: 400;
      cursor: pointer;
    }
    .cmd-trigger:hover {
      background: var(--surface-hover);
      border-color: var(--border-strong);
      color: var(--text-secondary);
    }
    .cmd-trigger-left {
      display: inline-flex;
      align-items: center;
      gap: 7px;
    }
    .kbd {
      font-family: var(--mono);
      font-size: 10px;
      line-height: 1;
      padding: 2px 5px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--surface-subtle);
      color: var(--text-muted);
    }

    nav.side-nav {
      padding: 8px 8px 12px;
      flex: 1;
    }

    .nav-group { margin-bottom: 12px; }
    .nav-group:last-child { margin-bottom: 0; }

    .nav-group-label {
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-muted);
      padding: 4px 10px 5px;
    }

    /* Controls base */
    input, select, button {
      font-family: inherit;
      font-size: 12.5px;
      border-radius: var(--radius);
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      padding: 6px 10px;
      line-height: 1.35;
    }

    input:focus, select:focus {
      border-color: var(--accent);
    }

    input::placeholder { color: var(--text-muted); }

    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      cursor: pointer;
      font-weight: 500;
      white-space: nowrap;
      transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease, opacity 0.12s ease;
    }

    button:hover:not(:disabled) {
      background: var(--surface-hover);
      border-color: var(--border-strong);
    }

    button:active:not(:disabled) { opacity: 0.88; }
    button:disabled { opacity: 0.55; cursor: not-allowed; }

    button.primary {
      background: var(--btn-primary-bg);
      color: var(--btn-primary-fg);
      border-color: transparent;
      font-weight: 600;
    }
    button.primary:hover:not(:disabled) {
      background: var(--btn-primary-hover);
      border-color: transparent;
    }

    button.accent {
      background: var(--accent);
      color: #ffffff;
      border-color: transparent;
      font-weight: 600;
    }
    button.accent:hover:not(:disabled) {
      filter: brightness(1.08);
      border-color: transparent;
    }

    button.ghost {
      background: transparent;
      border-color: transparent;
      color: var(--text-secondary);
      padding: 5px 8px;
    }
    button.ghost:hover:not(:disabled) {
      background: var(--surface-hover);
      color: var(--text);
      border-color: transparent;
    }

    button.small {
      padding: 4px 9px;
      font-size: 11.5px;
    }

    /* Sidebar nav buttons explicitly left-aligned AFTER base button rule */
    .tab-btn {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: flex-start;
      gap: 9px;
      padding: 6.5px 10px;
      margin-bottom: 2px;
      border: 1px solid transparent;
      border-radius: var(--radius);
      background: transparent;
      color: var(--text-secondary);
      font-size: 12.5px;
      font-weight: 500;
      text-align: left;
      position: relative;
    }

    .tab-btn svg {
      width: 14px;
      height: 14px;
      flex-shrink: 0;
      opacity: 0.72;
    }

    .tab-btn:hover {
      background: var(--surface-hover);
      border-color: transparent;
      color: var(--text);
    }

    .tab-btn.active {
      background: var(--surface-active);
      border-color: var(--border);
      color: var(--text);
      font-weight: 600;
    }

    .tab-btn.active::before {
      content: "";
      position: absolute;
      left: -1px;
      top: 5px;
      bottom: 5px;
      width: 2.5px;
      border-radius: 2px;
      background: var(--accent);
    }

    .tab-btn.active svg { opacity: 1; color: var(--accent); }

    .nav-count {
      margin-left: auto;
      font-family: var(--mono);
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--surface-subtle);
      border: 1px solid var(--border);
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
    }
    .nav-count.warn { color: var(--warn); border-color: var(--warn-border); background: var(--warn-soft); }
    .nav-count.danger { color: var(--danger); border-color: var(--danger-border); background: var(--danger-soft); }
    .nav-count.accent { color: var(--accent); border-color: var(--accent-border); background: var(--accent-soft); }
    .nav-count.empty-zero { display: none; }

    .sidebar-foot {
      border-top: 1px solid var(--border);
      padding: 11px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      background: var(--rail);
    }

    .field-compact {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }

    .field-compact label {
      font-size: 10px;
      font-weight: 600;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .field-compact input {
      padding: 5px 8px;
      font-size: 12px;
    }

    .sidebar-toggles {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 2px;
      font-size: 11.5px;
      color: var(--text-secondary);
    }

    .toggle-check {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      user-select: none;
    }

    .toggle-check input[type="checkbox"] {
      width: 13px;
      height: 13px;
      margin: 0;
      padding: 0;
      accent-color: var(--accent);
    }

    /* Main Workspace */
    .workspace {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 100vh;
    }

    header.topbar {
      height: 48px;
      padding: 0 20px;
      border-bottom: 1px solid var(--border);
      background: var(--bg);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      position: sticky;
      top: 0;
      z-index: 20;
    }

    .crumb {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 13px;
      min-width: 0;
    }
    .crumb-root {
      color: var(--text-muted);
      font-family: var(--mono);
      font-size: 11.5px;
    }
    .crumb-sep { color: var(--border-strong); }
    .crumb-current {
      font-weight: 600;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .last-sync-pill {
      margin-left: 6px;
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--text-muted);
      padding: 2px 7px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--surface);
      white-space: nowrap;
    }

    .cmd-strip {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .v-divider {
      width: 1px;
      height: 18px;
      background: var(--border);
      margin: 0 2px;
    }

    main.content {
      padding: 16px 20px 24px;
      max-width: 1400px;
      width: 100%;
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .auth-banner {
      display: none;
      padding: 10px 14px;
      border-radius: var(--radius);
      border: 1px solid var(--warn-border);
      background: var(--warn-soft);
      color: var(--warn);
      font-size: 12.5px;
    }

    /* Unified Telemetry Strip */
    .telemetry-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      overflow: hidden;
    }

    .metric-cell {
      padding: 12px 15px;
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .metric-cell:last-child { border-right: none; }

    .metric-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11px;
      font-weight: 500;
      color: var(--text-muted);
    }

    .metric-tag {
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--text-secondary);
    }

    .metric-value {
      font-family: var(--mono);
      font-size: 19px;
      font-weight: 600;
      letter-spacing: -0.025em;
      font-variant-numeric: tabular-nums;
      color: var(--text);
      line-height: 1.2;
    }

    .metric-sub {
      margin-top: auto;
      font-size: 11px;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .meter {
      width: 100%;
      height: 3px;
      background: var(--border);
      border-radius: 2px;
      overflow: hidden;
      margin: 2px 0;
    }
    .meter > span {
      display: block;
      height: 100%;
      width: 0%;
      background: var(--ok);
      transition: width 0.25s ease;
    }

    /* Panels & Boxes */
    .panel { display: none; }
    .panel.active { display: flex; flex-direction: column; gap: 14px; }

    .split {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
      align-items: start;
    }

    .split-wide {
      display: grid;
      grid-template-columns: 1.18fr 0.82fr;
      gap: 14px;
      align-items: start;
    }

    .box {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      overflow: hidden;
      min-width: 0;
    }

    .box-header {
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      background: var(--surface-subtle);
    }

    .box-title {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .box-subtitle {
      font-family: var(--mono);
      font-size: 10.5px;
      color: var(--text-muted);
      font-weight: 400;
    }

    .box-body { padding: 13px 14px; }
    .box-body.flush { padding: 0; }

    /* Inline Revenue Bar Chart (pure crisp SVG) */
    .chart-stage {
      padding: 12px 14px 8px;
      border-bottom: 1px solid var(--border);
      background: var(--surface);
    }
    .chart-caption {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--text-muted);
      margin-bottom: 6px;
    }
    .chart-svg {
      width: 100%;
      height: 92px;
      display: block;
    }

    /* Stock Mini Bar */
    .stock-bar-cell {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      justify-content: flex-end;
    }
    .stock-mini-track {
      width: 44px;
      height: 4px;
      background: var(--border);
      border-radius: 2px;
      overflow: hidden;
    }
    .stock-mini-fill {
      height: 100%;
      border-radius: 2px;
    }

    /* Tables */
    .table-wrap { overflow-x: auto; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    th, td {
      text-align: left;
      padding: 7.5px 12px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    tbody tr:last-child td { border-bottom: none; }
    tbody tr:hover { background: var(--surface-hover); }
    th {
      font-size: 10px;
      font-weight: 600;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.045em;
      background: var(--surface);
      white-space: nowrap;
    }
    .mono { font-family: var(--mono); }
    td.mono, td.num { white-space: nowrap; }
    .num { text-align: right; font-family: var(--mono); }

    /* Status Tags */
    .tag {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 7px;
      border-radius: 4px;
      font-family: var(--mono);
      font-size: 10.5px;
      font-weight: 500;
      border: 1px solid var(--border);
      background: var(--surface-subtle);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .tag::before {
      content: "";
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: currentColor;
    }
    .tag.ok { color: var(--ok); background: var(--ok-soft); border-color: var(--ok-border); }
    .tag.warn { color: var(--warn); background: var(--warn-soft); border-color: var(--warn-border); }
    .tag.danger { color: var(--danger); background: var(--danger-soft); border-color: var(--danger-border); }
    .tag.accent { color: var(--accent); background: var(--accent-soft); border-color: var(--accent-border); }

    .summary-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      padding: 8.5px 14px;
      border-bottom: 1px solid var(--border);
      font-size: 11.5px;
      color: var(--text-secondary);
      background: var(--surface);
    }
    .summary-strip strong {
      color: var(--text);
      font-family: var(--mono);
      font-weight: 600;
    }

    /* Form Layouts */
    .form-row {
      display: flex;
      flex-wrap: nowrap;
      gap: 8px;
      align-items: center;
      margin-bottom: 10px;
    }
    .form-row.wrap { flex-wrap: wrap; }
    .form-row:last-child { margin-bottom: 0; }
    .form-row > input, .form-row > select { min-width: 0; }

    .form-grid-rtc {
      display: grid;
      grid-template-columns: 112px 1fr 1fr auto;
      gap: 8px;
      align-items: center;
      margin-bottom: 10px;
    }

    .form-grid-ca {
      display: grid;
      grid-template-columns: 112px 1fr;
      gap: 8px;
      align-items: center;
      margin-bottom: 8px;
    }
    .form-grid-ca-row2 {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 8px;
      align-items: center;
      margin-bottom: 10px;
    }

    .search-inline {
      width: 180px;
      padding: 4px 8px;
      font-size: 11.5px;
    }

    .empty {
      color: var(--text-muted);
      font-size: 12px;
      padding: 18px 14px;
    }

    /* Proxy Response Meta Bar */
    .meta-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 7px 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface-subtle);
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-secondary);
      margin-bottom: 8px;
    }
    .meta-bar .spacer { margin-left: auto; }

    /* Structured Result Cards */
    .kv-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
      gap: 8px;
      margin-bottom: 10px;
    }
    .kv-grid.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .kv-grid.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .kv-grid.cols-3-wide { grid-template-columns: 1.3fr 1fr 1fr; }
    .kv-grid.cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }

    .kv-item {
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface-subtle);
      min-width: 0;
    }
    .kv-label {
      font-size: 10px;
      font-weight: 600;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .kv-val {
      font-family: var(--mono);
      font-size: 13.5px;
      font-weight: 600;
      color: var(--text);
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .reply-box {
      padding: 9px 11px;
      border: 1px solid var(--border);
      border-left: 2.5px solid var(--ok);
      border-radius: var(--radius);
      background: var(--code-bg);
      font-family: var(--mono);
      font-size: 11.5px;
      color: var(--text);
      margin-bottom: 8px;
      word-break: break-word;
    }

    .msg-item {
      padding: 9px 14px;
      border-bottom: 1px solid var(--border);
    }
    .msg-item:last-child { border-bottom: none; }
    .msg-item:hover { background: var(--surface-hover); }
    .msg-head {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 4px;
      font-size: 11px;
      color: var(--text-muted);
    }
    .msg-body {
      font-size: 12px;
      color: var(--text);
      line-height: 1.45;
      word-break: break-word;
    }

    .question-item {
      padding: 11px 14px;
      border-bottom: 1px solid var(--border);
    }
    .question-item:last-child { border-bottom: none; }
    .question-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11px;
      color: var(--text-muted);
      margin-bottom: 5px;
    }
    .question-text {
      font-size: 12.5px;
      color: var(--text);
      margin-bottom: 8px;
    }

    .callout-info {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 10px 14px;
      border: 1px solid var(--accent-border);
      background: var(--accent-soft);
      border-radius: var(--radius-lg);
      font-size: 12px;
      color: var(--text);
    }
    .callout-info code {
      font-family: var(--mono);
      font-size: 11.5px;
      background: var(--surface);
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--border);
    }

    details.raw-json { margin-top: 6px; }
    details.raw-json summary {
      cursor: pointer;
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-muted);
      user-select: none;
      padding: 3px 0;
    }
    details.raw-json summary:hover { color: var(--text-secondary); }

    pre {
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 10px 12px;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: var(--mono);
      font-size: 11px;
      line-height: 1.5;
      color: var(--text-secondary);
      margin: 6px 0 0;
      max-height: 240px;
    }

    .code-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 6px;
      font-size: 11.5px;
      color: var(--text-secondary);
    }

    .tool-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(245px, 1fr));
      gap: 8px;
      margin-top: 10px;
    }
    .tool-chip {
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface-subtle);
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .tool-chip-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .tool-chip-name {
      font-family: var(--mono);
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text);
    }
    .tool-chip-cat {
      font-family: var(--mono);
      font-size: 9.5px;
      padding: 1px 5px;
      border-radius: 3px;
      border: 1px solid var(--border);
      color: var(--text-muted);
      text-transform: uppercase;
    }
    .tool-chip-desc {
      font-size: 11px;
      color: var(--text-muted);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .copy-mini {
      padding: 2px 6px;
      font-size: 10.5px;
      font-family: var(--mono);
    }

    /* Command Palette Modal (Cmd/Ctrl+K) */
    .cmdk-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.56);
      backdrop-filter: blur(2px);
      display: none;
      align-items: flex-start;
      justify-content: center;
      padding-top: 12vh;
      z-index: 100;
    }
    .cmdk-backdrop.open { display: flex; }
    .cmdk-dialog {
      width: 100%;
      max-width: 520px;
      background: var(--surface);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-lg);
      box-shadow: var(--shadow-overlay);
      overflow: hidden;
    }
    .cmdk-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
    }
    .cmdk-head input {
      flex: 1;
      border: none;
      background: transparent;
      padding: 4px 0;
      font-size: 13.5px;
    }
    .cmdk-head input:focus { outline: none; }
    .cmdk-list {
      max-height: 320px;
      overflow-y: auto;
      padding: 6px;
    }
    .cmdk-item {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 7px 10px;
      border: 1px solid transparent;
      border-radius: var(--radius);
      background: transparent;
      color: var(--text-secondary);
      text-align: left;
      font-size: 12.5px;
    }
    .cmdk-item:hover, .cmdk-item.selected {
      background: var(--surface-active);
      border-color: var(--border);
      color: var(--text);
    }
    .cmdk-item-group {
      font-family: var(--mono);
      font-size: 10px;
      color: var(--text-muted);
    }

    /* Status Toast & Footer */
    .statusbar {
      position: fixed;
      right: 18px;
      bottom: 16px;
      max-width: 460px;
      padding: 8px 12px;
      border-radius: var(--radius);
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--text);
      font-family: var(--mono);
      font-size: 11.5px;
      display: none;
      align-items: center;
      gap: 8px;
      z-index: 60;
      box-shadow: var(--shadow-overlay);
    }
    .statusbar.visible { display: inline-flex; }
    .statusbar.error { border-color: var(--danger-border); color: var(--danger); }

    footer.legal {
      margin-top: auto;
      padding: 12px 20px 16px;
      border-top: 1px solid var(--border);
      font-size: 11px;
      color: var(--text-muted);
      line-height: 1.55;
    }
    footer.legal a {
      color: var(--text-secondary);
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    footer.legal a:hover { color: var(--text); }
    footer.legal code { font-family: var(--mono); font-size: 10.5px; }

    @media (max-width: 1080px) {
      .telemetry-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .metric-cell:nth-child(2) { border-right: none; }
      .metric-cell:nth-child(1), .metric-cell:nth-child(2) { border-bottom: 1px solid var(--border); }
      .split, .split-wide { grid-template-columns: 1fr; }
      .form-grid-rtc, .form-grid-ca { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }

    @media (max-width: 820px) {
      .shell { grid-template-columns: 1fr; }
      aside.sidebar { position: static; height: auto; border-right: none; border-bottom: 1px solid var(--border); }
      header.topbar { height: auto; padding: 10px 14px; flex-wrap: wrap; }
    }
  </style>
</head>
<body>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8">
            <rect x="2" y="3" width="5" height="10" rx="1"></rect>
            <rect x="9" y="3" width="5" height="10" rx="1"></rect>
            <path d="M7 8h2"></path>
          </svg>
        </div>
        <div class="brand-meta">
          <div class="brand-title-row">
            <h1>ERP Sidecar</h1>
            <span class="version-chip">${APP_MINOR_LABEL}</span>
          </div>
          <div class="brand-sub">
            <span>${providerLabel}</span>
            <span>·</span>
            <span>${driverLabel}</span>
          </div>
        </div>
      </div>

      <div class="env-bar">
        <span class="status-pill" id="modePill">
          <span class="dot ${options.mode === "live" ? "ok" : "warn"}"></span>
          <span>${modeLabel}</span>
        </span>
        <span class="status-pill" id="cbBadge">
          <span class="dot ok" id="cbDot"></span>
          <span id="cbText">circuit: ok</span>
        </span>
      </div>

      <div class="cmd-trigger-wrap">
        <button id="btnOpenCmdk" class="cmd-trigger" type="button" title="Abrir paleta de comandos (Ctrl+K)">
          <span class="cmd-trigger-left">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>
            <span>Comandos...</span>
          </span>
          <span class="kbd">Ctrl K</span>
        </button>
      </div>

      <nav class="side-nav" aria-label="Navegação principal">
        <div class="nav-group">
          <div class="nav-group-label">Observabilidade</div>
          <button class="tab-btn active" data-tab="bi" data-title="Visão Geral, BI Local &amp; Proxy">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 13h12M4 10V7m4 3V4m4 6V6"/></svg>
            <span>Visão Geral &amp; BI</span>
            <span class="nav-count warn empty-zero" id="navLowStockCount">0</span>
          </button>
          <button class="tab-btn" data-tab="webhooks" data-title="Webhooks &amp; Dead-Letter Queue">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="4" cy="11" r="2"/><circle cx="12" cy="11" r="2"/><circle cx="8" cy="4" r="2"/><path d="M5.2 9.3L7 6M10.8 9.3L9 6"/></svg>
            <span>Webhooks &amp; DLQ</span>
            <span class="nav-count danger empty-zero" id="navDlqCount">0</span>
          </button>
        </div>

        <div class="nav-group">
          <div class="nav-group-label">ERPs &amp; Canais</div>
          <button class="tab-btn" data-tab="ca" data-title="Conta Azul API v2 — Financeiro &amp; NFS-e">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M5 7h6M5 10h3.5"/></svg>
            <span>Conta Azul v2</span>
            <span class="nav-count accent ${isContaAzul ? "" : "empty-zero"}" id="navCaBadge">${isContaAzul ? "ativo" : "0"}</span>
          </button>
          <button class="tab-btn" data-tab="ml" data-title="Mercado Livre — Stock Drift &amp; Q&amp;A">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 5.5L8 2.5l5.5 3v5L8 13.5l-5.5-3v-5z"/><path d="M2.5 5.5L8 8.5l5.5-3M8 8.5v5"/></svg>
            <span>Mercado Livre</span>
            <span class="nav-count danger empty-zero" id="navMlDriftCount">0</span>
          </button>
          <button class="tab-btn" data-tab="mp" data-title="Mercado Pago &amp; Conciliação PIX">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3.5" width="12" height="9" rx="1.5"/><path d="M2 6.5h12M5 9.5h3"/></svg>
            <span>Mercado Pago</span>
          </button>
          <button class="tab-btn" data-tab="pix" data-title="Pix Bacen v2.11.0 — Multi-PSP, mTLS &amp; Split Tributário">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 2l5.5 6L8 14 2.5 8 8 2z"/><path d="M5.5 8h5"/></svg>
            <span>Pix Bacen · v2.11</span>
            <span class="nav-count accent empty-zero" id="navPixCount">0</span>
          </button>
          <button class="tab-btn" data-tab="evo" data-title="WhatsApp (Evolution API v2)">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 12.5l.8-2.6A5.2 5.2 0 118 13.2a5.2 5.2 0 01-2.5-.6L3 12.5z"/></svg>
            <span>WhatsApp · Evolution</span>
          </button>
        </div>

        <div class="nav-group">
          <div class="nav-group-label">Fiscal &amp; Atendimento</div>
          <button class="tab-btn" data-tab="rtc" data-title="Reforma Tributária (RTC — LC 214/2025)">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 2.5h6l2.5 2.5v8.5H4v-11z"/><path d="M6.5 7.5h3.5M6.5 10h3.5"/></svg>
            <span>Reforma Tributária</span>
          </button>
          <button class="tab-btn" data-tab="assist" data-title="Pós-Venda (Lookup Zero-Quota)">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>
            <span>Pós-Venda / Lookup</span>
          </button>
        </div>

        <div class="nav-group">
          <div class="nav-group-label">Desenvolvedor</div>
          <button class="tab-btn" data-tab="mcp" data-title="MCP Nativo &amp; Métricas Prometheus">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5 5L2 8l3 3M11 5l3 3-3 3M9 3.5l-2 9"/></svg>
            <span>MCP &amp; Integrações</span>
            <span class="nav-count" id="navMcpCount">37</span>
          </button>
          <button class="tab-btn" data-tab="openbot" data-title="OpenBot — Webhook Routines, MCP &amp; Skill">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2.5" y="3.5" width="11" height="9" rx="2"/><circle cx="6" cy="8" r="1"/><circle cx="10" cy="8" r="1"/><path d="M8 1.5v2"/></svg>
            <span>OpenBot</span>
            <span class="nav-count accent empty-zero" id="navOpenbotBadge">0</span>
          </button>
          <button class="tab-btn" data-tab="agenteschat" data-title="agentes.chat — Routine Hooks, Custom MCP &amp; Skill">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.5L3 14v-2.5h-.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z"/><circle cx="6" cy="7.5" r=".7"/><circle cx="10" cy="7.5" r=".7"/></svg>
            <span>agentes.chat</span>
            <span class="nav-count accent empty-zero" id="navAgentesChatBadge">0</span>
          </button>
        </div>
      </nav>

      <div class="sidebar-foot">
        <div class="field-compact">
          <label for="tenantInput">Tenant</label>
          <input id="tenantInput" value="default" class="mono" />
        </div>
        <div class="field-compact">
          <label for="adminKeyInput">${options.requiresAdminKey ? "X-Sidecar-Key (obrigatório)" : "Admin Key (opcional)"}</label>
          <input id="adminKeyInput" type="password" placeholder="${options.requiresAdminKey ? "Informe a chave..." : "X-Sidecar-Key"}" class="mono" />
        </div>
        <div class="sidebar-toggles">
          <label class="toggle-check">
            <input id="autoRefresh" type="checkbox" checked />
            <span>Auto 5s</span>
          </label>
          <button id="themeToggle" class="ghost small" type="button" title="Alternar tema (tecla T)">Tema claro</button>
        </div>
      </div>
    </aside>

    <div class="workspace">
      <header class="topbar">
        <div class="crumb">
          <span class="crumb-root">/${options.provider}</span>
          <span class="crumb-sep">/</span>
          <span class="crumb-current" id="crumbTitle">Visão Geral, BI Local &amp; Proxy</span>
          <span class="last-sync-pill" id="lastSyncPill">sync: --:--:--</span>
        </div>

        <div class="cmd-strip">
          <button id="btnSync" class="primary small" type="button">Sync SQL/BI</button>
          ${isBling ? `<button id="btnHomologate" class="small" type="button">Homologar (5 passos)</button>` : ""}
          ${isContaAzul ? `<button id="btnOpenCaFin" class="small" type="button">Financeiro CA</button>` : ""}
          <button id="btnRefreshOauth" class="small" type="button">Refresh OAuth2</button>
          ${
            options.mode === "sandbox"
              ? `<button id="btnSimWebhook" class="small" type="button">Simular Webhook</button>`
              : ""
          }
          <span class="v-divider" aria-hidden="true"></span>
          <button id="refreshBtn" class="ghost small" type="button" title="Atualizar (tecla R)">Atualizar</button>
        </div>
      </header>

      <main class="content">
        <div id="authBanner" class="auth-banner">
          Este servidor exige <code>SIDECAR_ADMIN_KEY</code>. Informe a chave na barra lateral e clique em <strong>Atualizar</strong>.
        </div>

        <section class="telemetry-strip" aria-label="Métricas em tempo real">
          <div class="metric-cell">
            <div class="metric-head">
              <span>Cota Diária &amp; Fila</span>
              <span class="metric-tag" id="rpsLabel">-- req/s</span>
            </div>
            <div class="metric-value" id="kpiQuota">0 / 120.000</div>
            <div class="meter"><span id="quotaBar"></span></div>
            <div class="metric-sub" id="kpiQueue">Fila: 0 · Erros janela: 0</div>
          </div>

          <div class="metric-cell">
            <div class="metric-head">
              <span>Cache GET &amp; Resiliência</span>
              <span class="metric-tag" id="kpiCacheEntries">0 itens</span>
            </div>
            <div class="metric-value" id="kpiCacheRate">0.0%</div>
            <div class="meter"><span id="cacheBar" style="background:var(--accent);"></span></div>
            <div class="metric-sub" id="kpiProxyStats">Upstream: 0 · 429: 0 · 401: 0</div>
          </div>

          <div class="metric-cell">
            <div class="metric-head">
              <span>BI Local (0 chamadas API)</span>
              <span class="metric-tag" id="kpiLowStockBadge">0 alerta(s)</span>
            </div>
            <div class="metric-value" id="kpiRevenue">R$ 0,00</div>
            <div class="metric-sub" id="kpiBiSub">Ticket: R$ 0,00 · 0 pedidos · 0 SKUs</div>
          </div>

          <div class="metric-cell">
            <div class="metric-head">
              <span>Webhooks, DLQ &amp; OAuth2</span>
              <span class="metric-tag" id="kpiOauthCount">0 token(s)</span>
            </div>
            <div class="metric-value" id="kpiDlq">0 na DLQ</div>
            <div class="metric-sub" id="kpiWebhookSub">Recebidos: 0 · Dedup: 0 · Fan-out: 0</div>
          </div>
        </section>

        <!-- TAB: VISÃO GERAL & BI -->
        <section id="tab-bi" class="panel active">
          <div class="split">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Vendas Diárias <span class="box-subtitle">vw_sales_daily</span></div>
                <span class="box-subtitle" id="salesChartPeak"></span>
              </div>
              <div class="chart-stage" id="salesChartWrap" style="display:none;"></div>
              <div class="box-body flush">
                <div id="salesTableWrap" class="empty">Carregando...</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Estoque Baixo <span class="box-subtitle">&lt;= 10 un.</span></div>
                <button class="ghost small" type="button" onclick="activateTab('ml')">Ver Drift ML →</button>
              </div>
              <div class="box-body flush">
                <div id="lowStockTableWrap" class="empty">Carregando...</div>
              </div>
            </div>
          </div>

          <div class="split">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Pedidos Sincronizados <span class="box-subtitle">sync_orders</span></div>
                <input id="ordersFilterInput" class="search-inline" placeholder="Filtrar nº ou cliente..." />
              </div>
              <div class="box-body flush">
                <div id="recentOrdersWrap" class="empty">Carregando...</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Inspetor de Proxy ao Vivo <span class="box-subtitle">rate-limit + cache GET</span></div>
                <span class="box-subtitle" id="proxyProbeHint">${isContaAzul ? "/v1/*" : "/v3/*"}</span>
              </div>
              <div class="box-body">
                <div class="form-row">
                  <input id="proxyProbePath" class="mono" value="${defaultProxyPath}" style="flex:1;" />
                  <button id="btnProxyProbe" class="primary small" type="button">Executar GET</button>
                  <button id="btnProxyProbeBypass" class="small" type="button" title="Forçar MISS no cache">No-Cache</button>
                </div>
                <div id="proxyProbeMeta" class="meta-bar" style="display:none;"></div>
                <pre id="proxyProbeOut">Execute um GET acima para observar latência real, status x-sidecar-cache (HIT/MISS) e fila por tenant.</pre>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: CONTA AZUL V2 -->
        <section id="tab-ca" class="panel">
          ${
            !isContaAzul
              ? `<div class="callout-info">
                   <div>
                     <strong>Modo ativo:</strong> <code>${providerLabel}</code>. Para operar o Financeiro síncrono (201), NFS-e fatiada (&le;15d) e Webhooks <code>X-CA-Signature-256</code> da Conta Azul v2, inicie com:
                     <code>npx -y erp-sidecar start --provider conta-azul-v2 --mode sandbox</code>
                   </div>
                   <button class="small" type="button" onclick="copyText('npx -y erp-sidecar start --provider conta-azul-v2 --mode sandbox', this)">Copiar comando</button>
                 </div>`
              : ""
          }
          <div class="split-wide">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Contas &amp; Parcelas <span class="box-subtitle">api-v2.contaazul.com</span></div>
                <div class="cmd-strip">
                  <button id="btnCaLoadFin" class="primary small" type="button">Atualizar</button>
                  ${
                    options.mode === "sandbox" && isContaAzul
                      ? `<button id="btnCaSimWh" class="small" type="button">Simular X-CA-Signature</button>`
                      : ""
                  }
                </div>
              </div>
              <div class="box-body flush">
                <div id="caFinWrap" class="empty">Clique em <strong>Atualizar</strong> para consultar contas bancárias (<code>conciliacoes_pendentes</code>), contas a receber/pagar e status derivados (<code>ATRASADO</code> / <code>RECEBIDO_PARCIAL</code>).</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Lançamento Síncrono &amp; NFS-e <span class="box-subtitle">pós-18/10/2026</span></div>
              </div>
              <div class="box-body">
                <div class="code-head"><strong>1. Novo lançamento financeiro (POST 201 direto, sem protocolo)</strong></div>
                <div class="form-grid-ca">
                  <select id="caEntryKind">
                    <option value="receivable">A Receber</option>
                    <option value="payable">A Pagar</option>
                  </select>
                  <input id="caEntryDesc" value="Mensalidade BPO Financeiro" placeholder="Descrição do lançamento" />
                </div>
                <div class="form-grid-ca-row2">
                  <input id="caEntryVal" type="number" step="0.01" value="1250.00" placeholder="Valor R$" class="mono" />
                  <button id="btnCaCreateEntry" class="primary small" type="button">Criar lançamento (201)</button>
                </div>

                <div class="code-head" style="margin-top:12px;"><strong>2. Consultar NFS-e com fatiamento automático (&le;15 dias/bloco)</strong></div>
                <div class="form-row">
                  <input id="caNfseFrom" class="mono" value="2026-11-01" style="flex:1;" />
                  <input id="caNfseTo" class="mono" value="2026-12-16" style="flex:1;" />
                  <button id="btnCaNfse" class="small" type="button">Buscar NFS-e</button>
                </div>
                <div id="caActionSummary"></div>
                <details class="raw-json" id="caJsonDetails">
                  <summary>Resposta JSON</summary>
                  <pre id="caActionOut">Crie um lançamento ou consulte NFS-e em um período >15 dias para ver o fatiamento automático.</pre>
                </details>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: MERCADO LIVRE -->
        <section id="tab-ml" class="panel">
          <div class="split-wide">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Stock &amp; Price Drift <span class="box-subtitle">vw_ml_stock_drift</span></div>
                <div class="cmd-strip">
                  <button id="btnMlSync" class="primary small" type="button">Sincronizar ML</button>
                  <button id="btnMlSyncStock" class="small" type="button">ERP → ML</button>
                  <button id="btnMlRefresh" class="ghost small" type="button">Atualizar</button>
                </div>
              </div>
              <div class="box-body flush">
                <div id="mlDriftWrap" class="empty">Clique em "Sincronizar ML" para cruzar anúncios MLB com o estoque real do ERP e detectar risco de oversell.</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Perguntas Pré-Venda <span class="box-subtitle">estoque real ERP</span></div>
              </div>
              <div class="box-body flush">
                <div id="mlQuestionsWrap" class="empty">Nenhuma pergunta carregada ainda.</div>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: MERCADO PAGO -->
        <section id="tab-mp" class="panel">
          <div class="split-wide">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Conciliação Financeira <span class="box-subtitle">vw_payment_reconciliation</span></div>
                <div class="cmd-strip">
                  <button id="btnMpSync" class="primary small" type="button">Sincronizar MP</button>
                  <button id="btnMpRecon" class="ghost small" type="button">Atualizar</button>
                </div>
              </div>
              <div class="box-body flush">
                <div id="mpReconWrap" class="empty">Clique em "Sincronizar MP" para cruzar pedidos do ERP com pagamentos recebidos e taxas do gateway.</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Cobrança PIX <span class="box-subtitle">X-Idempotency-Key</span></div>
              </div>
              <div class="box-body">
                <div class="form-row">
                  <input id="mpPixOrder" placeholder="Nº Pedido (external_reference)" value="${defaultOrderSample}" style="flex:1;" />
                  <input id="mpPixAmount" type="number" step="0.01" placeholder="Valor R$" value="249.90" style="width:110px;" />
                </div>
                <div class="form-row">
                  <input id="mpPixEmail" placeholder="E-mail do pagador" value="financeiro@cliente.com.br" style="flex:1;" />
                  <button id="btnMpPix" class="primary" type="button">Gerar PIX</button>
                </div>
                <div id="mpPixSummary"></div>
                <details class="raw-json" id="mpJsonDetails">
                  <summary>Resposta JSON</summary>
                  <pre id="mpPixOut">Preencha valor e e-mail do pagador para gerar um PIX vinculado ao pedido.</pre>
                </details>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: PIX BACEN v2.11.0 -->
        <section id="tab-pix" class="panel">
          <div class="split-wide">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Cobranças Pix Padrão Bacen <span class="box-subtitle">bacen/pix-api v2.11.0 · pix_charges</span></div>
                <div class="cmd-strip">
                  <button id="btnPixMedCheck" class="ghost small" type="button">Consultar MED</button>
                  <button id="btnPixRefresh" class="ghost small" type="button">Atualizar</button>
                </div>
              </div>
              <div class="box-body flush">
                <div id="pixStatusStrip"></div>
                <div id="pixChargesWrap" class="empty">Nenhuma cobrança Pix Bacen gerada ainda. Crie uma cobrança <code>/cob</code> ou <code>/cobv</code> ao lado para testar EMVCo BR Code e Split Tributário (CBS/IBS).</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Emitir Cobrança Pix <span class="box-subtitle">mTLS + Split Tributário RTC</span></div>
              </div>
              <div class="box-body">
                <div class="form-row">
                  <select id="pixKind" style="width:120px;">
                    <option value="cob">/cob (Imediata)</option>
                    <option value="cobv">/cobv (Venc.)</option>
                  </select>
                  <input id="pixOrderNum" value="${defaultOrderSample}" placeholder="Nº Pedido ERP" class="mono" style="flex:1;" />
                  <input id="pixValor" type="number" step="0.01" value="500.00" placeholder="Valor R$" class="mono" style="width:110px;" />
                </div>
                <div class="form-row">
                  <input id="pixDebtorName" value="Empresa Exemplo Ltda" placeholder="Nome do devedor" style="flex:1;" />
                  <input id="pixDebtorDoc" value="12ABC345000199" placeholder="CPF ou CNPJ (alfanumérico)" class="mono" style="width:170px;" />
                </div>
                <div class="form-row">
                  <label class="toggle-check" style="font-size:12px;">
                    <input id="pixAutoTaxSplit" type="checkbox" checked />
                    <span>Split Tributário v2.11 (CBS + IBS via RTC)</span>
                  </label>
                  <button id="btnPixCreate" class="primary small" type="button" style="margin-left:auto;">Gerar Cobrança Pix</button>
                </div>
                <div id="pixCreateSummary"></div>
                <details class="raw-json" id="pixJsonDetails">
                  <summary>Resposta JSON (OpenAPI Bacen v2.11.0)</summary>
                  <pre id="pixOut">Gere uma cobrança Pix imediata (/cob) ou com vencimento (/cobv) para visualizar o EMVCo BR Code (CRC16-CCITT), tributo.cbs/ibs e valorLiquidoEstimado.</pre>
                </details>
              </div>
            </div>
          </div>

          <!-- SUB-VIEW: PIX AUTOMÁTICO (/rec, /cobr, /lotecobv & MED) -->
          <div id="pixAutomaticoSubView" class="split-wide" style="margin-top:14px;">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Pix Automático — Recorrências &amp; Cobranças <span class="box-subtitle">/rec · /solicrec · /cobr · pix_recurrences</span></div>
                <div class="cmd-strip">
                  <button id="btnPixAutoRefresh" class="ghost small" type="button">Atualizar</button>
                </div>
              </div>
              <div class="box-body flush">
                <div id="pixRecurrencesWrap" class="empty">Nenhuma recorrência Pix Automático cadastrada ainda. Crie uma recorrência <code>/rec</code> ao lado e agende cobranças <code>/cobr</code>.</div>
                <div id="pixRecurringChargesWrap"></div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Pix Automático <span class="box-subtitle">POST /rec · PUT /cobr/{txid}</span></div>
              </div>
              <div class="box-body">
                <div class="form-row">
                  <input id="pixRecContract" value="ASSINATURA-ERP-01" placeholder="Contrato (max 35)" class="mono" style="flex:1;" />
                  <select id="pixRecPeriod" style="width:125px;">
                    <option value="MENSAL">MENSAL</option>
                    <option value="SEMANAL">SEMANAL</option>
                    <option value="TRIMESTRAL">TRIMESTRAL</option>
                    <option value="SEMESTRAL">SEMESTRAL</option>
                    <option value="ANUAL">ANUAL</option>
                  </select>
                  <select id="pixRecRetry" style="width:155px;">
                    <option value="PERMITE_3R_7D">PERMITE_3R_7D</option>
                    <option value="NAO_PERMITE">NAO_PERMITE</option>
                  </select>
                </div>
                <div class="form-row">
                  <input id="pixRecAmount" type="number" step="0.01" value="199.90" placeholder="Valor R$" class="mono" style="width:110px;" />
                  <input id="pixRecConvenio" value="CONV-SAAS-001" placeholder="Convênio (opcional)" class="mono" style="flex:1;" />
                  <button id="btnPixRecCreate" class="primary small" type="button">Criar /rec</button>
                </div>
                <div class="form-row">
                  <input id="pixCobRIdRec" placeholder="idRec (29 chars) para agendar /cobr" class="mono" style="flex:1;" />
                  <button id="btnPixCobRSchedule" class="small" type="button">Agendar /cobr</button>
                </div>
                <details class="raw-json" id="pixAutoJsonDetails">
                  <summary>Resposta JSON (Pix Automático / MED)</summary>
                  <pre id="pixAutoOut">Crie uma recorrência (/rec), agende uma cobrança recorrente (/cobr) ou consulte alertas MED (?finalidadeMED=true).</pre>
                </details>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: EVOLUTION API -->
        <section id="tab-evo" class="panel">
          <div class="split">
            <div class="box">
              <div class="box-header">
                <div class="box-title">WhatsApp Transacional &amp; Bot Pós-Venda <span class="box-subtitle">Evolution API v2</span></div>
                <button id="btnEvoRefresh" class="ghost small" type="button">Atualizar</button>
              </div>
              <div class="box-body">
                <div class="form-row">
                  <input id="evoOrderNum" value="${defaultOrderSample}" placeholder="Nº Pedido (ex: ${defaultOrderSample})" style="flex:1;" />
                  <button id="btnEvoNotify" class="primary" type="button">Notificar Pedido</button>
                </div>
                <div class="form-row">
                  <input id="evoSimText" value="Qual o rastreio do pedido ${defaultOrderSample}?" placeholder="Simular msg cliente" style="flex:1;" />
                  <button id="btnEvoSimIn" type="button">Simular Webhook @lid</button>
                </div>
                <div id="evoSummary"></div>
                <details class="raw-json" id="evoJsonDetails">
                  <summary>Payload JSON</summary>
                  <pre id="evoOut">Envie uma atualização de pedido ou simule uma mensagem recebida (resolução @lid → remoteJidAlt).</pre>
                </details>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Histórico de Mensagens <span class="box-subtitle">whatsapp_messages</span></div>
              </div>
              <div class="box-body flush">
                <div id="evoMsgsWrap" class="empty">Nenhuma mensagem registrada ainda.</div>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: REFORMA TRIBUTÁRIA -->
        <section id="tab-rtc" class="panel">
          <div class="split">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Auditoria Fiscal de NCM <span class="box-subtitle">Catálogo ERP × RFB</span></div>
                <button id="btnRtcAudit" class="primary small" type="button">Auditar NCMs</button>
              </div>
              <div class="box-body flush">
                <div id="rtcAuditWrap" class="empty">Clique em "Auditar NCMs" para verificar produtos sem NCM ou pendentes de validação oficial RFB.</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Simulador IBS / CBS <span class="box-subtitle">LC 214/2025</span></div>
              </div>
              <div class="box-body">
                <div class="form-grid-rtc">
                  <input id="rtcOrderNum" value="${defaultOrderSample}" placeholder="Pedido" class="mono" />
                  <select id="rtcRegime">
                    <option value="regime-regular">Regime Regular</option>
                    <option value="simples-nacional">Simples Nacional</option>
                  </select>
                  <select id="rtcYear">
                    <option value="2026-12-20T10:00:00-03:00">2026 (Transição)</option>
                    <option value="2027-03-10T10:00:00-03:00">2027 (Nominais)</option>
                  </select>
                  <button id="btnRtcSim" class="primary" type="button">Simular</button>
                </div>
                <div id="rtcSimSummary"></div>
                <details class="raw-json" id="rtcJsonDetails">
                  <summary>Payload JSON completo</summary>
                  <pre id="rtcSimOut">Informe um pedido sincronizado (ou deixe vazio para simular NCM 85167100) e clique em "Simular".</pre>
                </details>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: PÓS-VENDA -->
        <section id="tab-assist" class="panel">
          <div class="split">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Consulta Pós-Venda <span class="box-subtitle">status, rastreio &amp; NF-e</span></div>
              </div>
              <div class="box-body">
                <div class="form-row">
                  <input id="orderNumero" value="${defaultOrderSample}" placeholder="Nº Pedido (ex: ${defaultOrderSample})" style="flex:1;" />
                  <input id="orderDoc" placeholder="CPF/CNPJ (opcional)" style="flex:1;" />
                  <button id="btnOrderLookup" class="primary" type="button">Consultar</button>
                </div>
                <div id="orderLookupCards"></div>
                <details class="raw-json" id="orderLookupDetails">
                  <summary>Resposta JSON</summary>
                  <pre id="orderLookupOut">Informe um número de pedido ou CPF/CNPJ para testar (0 chamadas upstream).</pre>
                </details>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Consulta de Estoque &amp; Preço <span class="box-subtitle">espelho SQL local</span></div>
              </div>
              <div class="box-body">
                <div class="form-row">
                  <input id="stockQuery" value="${defaultStockSample}" placeholder="SKU ou nome (ex: ${defaultStockSample})" style="flex:1;" />
                  <button id="btnStockLookup" class="primary" type="button">Buscar</button>
                </div>
                <div id="stockLookupCards"></div>
                <details class="raw-json" id="stockLookupDetails">
                  <summary>Resposta JSON</summary>
                  <pre id="stockLookupOut">Digite um nome ou SKU para consultar o espelho local.</pre>
                </details>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: WEBHOOKS & DLQ -->
        <section id="tab-webhooks" class="panel">
          <div class="split">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Dead-Letter Queue <span class="box-subtitle">falhas de fan-out</span></div>
              </div>
              <div class="box-body flush">
                <div id="dlqTableWrap" class="empty">Carregando...</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Webhooks Validados <span class="box-subtitle">HMAC + dedup</span></div>
              </div>
              <div class="box-body flush">
                <div id="eventsTableWrap" class="empty">Carregando...</div>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: MCP & INTEGRAÇÕES -->
        <section id="tab-mcp" class="panel">
          <div class="split">
            <div class="box">
              <div class="box-header">
                <div class="box-title">MCP Nativo via stdio <span class="box-subtitle">Claude / Grok Build / Antigravity</span></div>
                <button class="ghost small" type="button" onclick="copyPre('mcpStdioSnippet', this)">Copiar</button>
              </div>
              <div class="box-body">
                <div class="code-head">Adicione ao arquivo de configuração MCP do seu cliente:</div>
                <pre id="mcpStdioSnippet">{
  "mcpServers": {
    "erp-sidecar": {
      "command": "npx",
      "args": ["-y", "erp-sidecar", "mcp", "--provider", "${options.provider}", "--mode", "${options.mode}"]
    }
  }
}</pre>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">MCP Streamable HTTP &amp; Prometheus</div>
                <div class="cmd-strip">
                  <button id="btnMcpTestCall" class="small" type="button">Testar erp_bi_summary</button>
                  <button class="ghost small" type="button" onclick="copyPre('mcpHttpSnippet', this)">Copiar</button>
                </div>
              </div>
              <div class="box-body">
                <div class="code-head">
                  <span>Endpoint JSON-RPC 2.0 ativo:</span>
                  <a href="/_sidecar/metrics?format=prometheus" target="_blank" rel="noreferrer" class="mono" style="color:var(--accent);font-size:11px;text-decoration:none;">/_sidecar/metrics?format=prometheus ↗</a>
                </div>
                <pre id="mcpHttpSnippet">POST /_sidecar/mcp
Content-Type: application/json

{"jsonrpc":"2.0","id":1,"method":"tools/list"}</pre>
              </div>
            </div>
          </div>

          <div class="box">
            <div class="box-header">
              <div class="box-title">Codex CLI <span class="box-subtitle">~/.codex/config.toml · codex mcp add</span></div>
              <div class="cmd-strip">
                <button class="ghost small" type="button" onclick="copyPre('mcpCodexTomlSnippet', this)">Copiar TOML</button>
              </div>
            </div>
            <div class="box-body">
              <div class="code-head">
                <span>Adicione ao <code>~/.codex/config.toml</code> (ou rode <code>npx -y erp-sidecar codex-config</code>):</span>
              </div>
              <pre id="mcpCodexTomlSnippet">[mcp_servers.erp-sidecar]
command = "npx"
args = ["-y", "erp-sidecar", "mcp", "--provider", "${options.provider}", "--mode", "${options.mode}"]

[mcp_servers.erp-sidecar.env]
ERP_PROVIDER = "${options.provider}"
GATEWAY_MODE = "${options.mode}"</pre>
            </div>
          </div>

          <div class="box">
            <div class="box-header">
              <div class="box-title">MCP Prompts &amp; Write Approval Gate <span class="box-subtitle" id="mcpApprovalsMeta">Human-in-the-Loop · prompts/list</span></div>
              <div class="cmd-strip">
                <button id="btnLoadMcpApprovals" class="small" type="button">Atualizar Aprovações</button>
              </div>
            </div>
            <div class="box-body">
              <div id="mcpPromptsWrap" class="empty" style="padding:4px 0;">Carregando prompts MCP...</div>
              <div id="mcpApprovalsWrap" class="empty" style="margin-top:10px;padding:4px 0;">Carregando fila de aprovações MCP...</div>
            </div>
          </div>

          <div class="box">
            <div class="box-header">
              <div class="box-title">Ferramentas MCP Registradas <span class="box-subtitle" id="mcpToolsMeta">POST /_sidecar/mcp</span></div>
              <div class="cmd-strip">
                <input id="mcpFilterInput" class="search-inline" placeholder="Filtrar tools MCP..." />
                <button id="btnLoadMcpTools" class="small" type="button">Recarregar</button>
              </div>
            </div>
            <div class="box-body">
              <div id="mcpToolsWrap" class="empty" style="padding:4px 0;">Carregando ferramentas MCP...</div>
            </div>
          </div>
        </section>

        <!-- TAB: OPENBOT -->
        <section id="tab-openbot" class="panel">
          <div class="split-wide">
            <div class="box">
              <div class="box-header">
                <div class="box-title">OpenBot Webhook Routines <span class="box-subtitle">X-OpenBot-Signature (HMAC-SHA256)</span></div>
                <div class="cmd-strip">
                  <button id="btnObDigest" class="primary small" type="button">Enviar Digest Operacional</button>
                  <button id="btnObRefresh" class="ghost small" type="button">Atualizar</button>
                </div>
              </div>
              <div class="box-body">
                <div id="obStatusStrip"></div>
                <div class="form-row" style="margin-top:10px;">
                  <select id="obEventPreset" style="width:190px;">
                    <option value="erp.ops.alert">erp.ops.alert</option>
                    <option value="erp.pix.med_alert">erp.pix.med_alert</option>
                    <option value="erp.stock.updated">erp.stock.updated</option>
                    <option value="erp.order.created">erp.order.created</option>
                    <option value="erp.ops.digest">erp.ops.digest</option>
                  </select>
                  <input id="obDeliveryId" class="mono" placeholder="Delivery ID (opcional — testa dedup)" style="flex:1;" />
                  <button id="btnObSend" class="small" type="button">Disparar Evento</button>
                </div>
                <div id="obDispatchSummary"></div>
                <details class="raw-json" id="obJsonDetails">
                  <summary>Resposta JSON</summary>
                  <pre id="obOut">Envie um evento assinado ou um digest operacional (0 chamadas na API do ERP) para testar sua Webhook Routine do OpenBot.</pre>
                </details>
              </div>
              <div class="box-header" style="border-top:1px solid var(--border);">
                <div class="box-title">Histórico de Entregas <span class="box-subtitle">openbot_deliveries</span></div>
              </div>
              <div class="box-body flush">
                <div id="obDeliveriesWrap" class="empty">Nenhuma entrega registrada ainda.</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Setup Rápido no OpenBot <span class="box-subtitle">MCP + Agent Skill + Filtros</span></div>
                <button class="ghost small" type="button" onclick="copyPre('obMcpSnippet', this)">Copiar MCP</button>
              </div>
              <div class="box-body">
                <div class="code-head"><strong>1. Servidor MCP (stdio ou Streamable HTTP)</strong></div>
                <pre id="obMcpSnippet">Carregando configuração do OpenBot...</pre>

                <div class="code-head" style="margin-top:12px;">
                  <strong>2. Agent Skill compartilhada (todos os provedores OpenBot)</strong>
                  <button class="ghost small" type="button" onclick="copyPre('obSkillSnippet', this)">Copiar</button>
                </div>
                <pre id="obSkillSnippet">mkdir -p ~/.agents/skills/erp-sidecar
cp integrations/openbot/skills/erp-sidecar/SKILL.md ~/.agents/skills/erp-sidecar/SKILL.md</pre>

                <div class="code-head" style="margin-top:12px;"><strong>3. Filtros JSON Pointer para Webhook Routines</strong></div>
                <div id="obRecipesWrap" class="empty" style="padding:6px 0;">Carregando receitas...</div>
              </div>
            </div>
          </div>
        </section>

        <!-- TAB: AGENTES.CHAT -->
        <section id="tab-agenteschat" class="panel">
          <div class="split-wide">
            <div class="box">
              <div class="box-header">
                <div class="box-title">agentes.chat Routine Hooks <span class="box-subtitle">ADR 0106 · Idempotency-Key &amp; X-Agentes-Signature</span></div>
                <div class="cmd-strip">
                  <button id="btnAcDigest" class="primary small" type="button">Enviar Digest Operacional</button>
                  <button id="btnAcRefresh" class="ghost small" type="button">Atualizar</button>
                </div>
              </div>
              <div class="box-body">
                <div id="acStatusStrip"></div>
                <div class="form-row" style="margin-top:10px;">
                  <select id="acEventPreset" style="width:190px;">
                    <option value="erp.ops.alert">erp.ops.alert</option>
                    <option value="erp.pix.received">erp.pix.received</option>
                    <option value="erp.stock.updated">erp.stock.updated</option>
                    <option value="erp.order.created">erp.order.created</option>
                    <option value="erp.ops.digest">erp.ops.digest</option>
                  </select>
                  <input id="acIdempotencyKey" class="mono" placeholder="Idempotency-Key (opcional — dedup 24h)" style="flex:1;" />
                  <button id="btnAcSend" class="small" type="button">Disparar Evento</button>
                </div>
                <div id="acDispatchSummary"></div>
                <details class="raw-json" id="acJsonDetails">
                  <summary>Resposta JSON</summary>
                  <pre id="acOut">Envie um evento ou um digest operacional (0 chamadas na API do ERP) para testar sua Routine Hook do agentes.chat.</pre>
                </details>
              </div>
              <div class="box-header" style="border-top:1px solid var(--border);">
                <div class="box-title">Histórico de Entregas <span class="box-subtitle">agentes_chat_deliveries</span></div>
              </div>
              <div class="box-body flush">
                <div id="acDeliveriesWrap" class="empty">Nenhuma entrega registrada ainda.</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Setup Rápido no agentes.chat <span class="box-subtitle">Custom MCP (ADR 0186) + Skill URL + Aprovações</span></div>
                <button class="ghost small" type="button" onclick="copyPre('acMcpSnippet', this)">Copiar MCP</button>
              </div>
              <div class="box-body">
                <div class="code-head"><strong>1. Custom MCP Connector (Settings &rarr; Connectors &rarr; Add Custom MCP)</strong></div>
                <pre id="acMcpSnippet">Carregando configuração do agentes.chat...</pre>

                <div class="code-head" style="margin-top:12px;">
                  <strong>2. Importar Skill por URL (Settings &rarr; Skills &rarr; Import from URL)</strong>
                  <button class="ghost small" type="button" onclick="copyPre('acSkillSnippet', this)">Copiar URL</button>
                </div>
                <pre id="acSkillSnippet">https://raw.githubusercontent.com/asleugim/erp-sidecar/main/integrations/agentes-chat/skills/erp-sidecar/SKILL.md</pre>

                <div class="code-head" style="margin-top:12px;"><strong>3. Receitas de Canais &amp; Group Calls By (ADR 0106)</strong></div>
                <div id="acRecipesWrap" class="empty" style="padding:6px 0;">Carregando receitas...</div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer class="legal">
        <strong>Aviso Legal / Legal Notice:</strong> O <strong>ERP Sidecar</strong> é um projeto independente, open source (MIT) e <strong>NÃO OFICIAL</strong>.
        <a href="https://www.bling.com.br/" target="_blank" rel="noreferrer">Bling</a> pertence à
        <a href="https://www.econodata.com.br/consulta-empresa/02351877001124-lwsa-sa" target="_blank" rel="noreferrer">LWSA S/A</a> (CNPJ <code>02.351.877/0011-24</code>);
        <a href="https://erp.olist.com/" target="_blank" rel="noreferrer">Olist ERP</a> (antigo Tiny) à <strong>Olist Serviços Digitais LTDA</strong> (CNPJ <code>18.552.346/0001-68</code>);
        <a href="https://contaazul.com/" target="_blank" rel="noreferrer">Conta Azul</a> à <strong>Conta Azul Software Ltda.</strong> (CNPJ <code>05.206.246/0001-38</code>) e <strong>Contaazul Instituição de Pagamento Ltda.</strong> (CNPJ <code>47.381.104/0001-57</code>);
        <a href="https://www.mercadopago.com.br/" target="_blank" rel="noreferrer">Mercado Pago</a> à <strong>Mercado Pago Instituição de Pagamento Ltda.</strong> (CNPJ <code>10.573.521/0001-91</code>);
        <a href="https://www.mercadolivre.com.br/" target="_blank" rel="noreferrer">Mercado Livre</a> é operado no Brasil pela <strong>Ebazar.com.br Ltda.</strong> (CNPJ <code>03.007.331/0001-41</code>).
        Integrações opcionais via HTTP/protocolos abertos com <a href="https://docs.evolutionfoundation.com.br/" target="_blank" rel="noreferrer">Evolution API</a> (Apache 2.0), APIs MIT da <a href="https://github.com/ReceitaFederal" target="_blank" rel="noreferrer">Receita Federal do Brasil</a>, especificação pública <a href="https://github.com/bacen/pix-api" target="_blank" rel="noreferrer">API Pix do Banco Central do Brasil</a> (Apache 2.0), <a href="https://github.com/openbot-hub/openbot" target="_blank" rel="noreferrer">OpenBot</a> e <a href="https://github.com/agentes-chat/agentes-chat" target="_blank" rel="noreferrer">agentes.chat</a> (MCP &amp; Webhooks). Sem vínculo oficial, atuação como instituição de pagamento ou direitos sobre marcas de terceiros.
      </footer>
    </div>
  </div>

  <!-- Command Palette (Ctrl+K / Cmd+K) -->
  <div id="cmdkBackdrop" class="cmdk-backdrop" role="dialog" aria-modal="true" aria-label="Paleta de Comandos">
    <div class="cmdk-dialog">
      <div class="cmdk-head">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" style="color:var(--text-muted);"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>
        <input id="cmdkInput" placeholder="Ir para painel ou executar ação..." autocomplete="off" />
        <span class="kbd">ESC</span>
      </div>
      <div id="cmdkList" class="cmdk-list"></div>
    </div>
  </div>

  <div id="toast" class="statusbar" role="status" aria-live="polite"></div>

  <script>
    const ACTIVE_PROVIDER = ${JSON.stringify(options.provider)};
    const ACTIVE_MODE = ${JSON.stringify(options.mode)};
    const $ = (id) => document.getElementById(id);
    const keyInput = $("adminKeyInput");
    const tenantInput = $("tenantInput");
    const toastEl = $("toast");
    let toastTimer = null;
    let cachedOrders = [];
    let cachedMcpTools = [];

    // Theme persistence
    const savedTheme = localStorage.getItem("erp_sidecar_theme") || "dark";
    function applyTheme(theme) {
      document.documentElement.setAttribute("data-theme", theme);
      $("themeToggle").textContent = theme === "light" ? "Tema escuro" : "Tema claro";
      localStorage.setItem("erp_sidecar_theme", theme);
    }
    applyTheme(savedTheme);
    $("themeToggle").addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      applyTheme(next);
    });

    const savedKey = sessionStorage.getItem("erp_sidecar_admin_key");
    if (savedKey) keyInput.value = savedKey;
    keyInput.addEventListener("change", () => {
      sessionStorage.setItem("erp_sidecar_admin_key", keyInput.value.trim());
    });

    function esc(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function fmtMoney(val) {
      return Number(val || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    }

    function showToast(msg, isError = false) {
      const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
      toastEl.innerHTML = "<span class='dot " + (isError ? "danger" : "ok") + "'></span><span>" + esc(msg) + "</span><span style='color:var(--text-muted);'>" + ts + "</span>";
      toastEl.className = isError ? "statusbar visible error" : "statusbar visible";
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastEl.classList.remove("visible"); }, 4200);
    }

    window.copyText = async function(text, btn) {
      try {
        await navigator.clipboard.writeText(String(text || ""));
        if (btn) {
          const orig = btn.textContent;
          btn.textContent = "Copiado";
          setTimeout(() => { btn.textContent = orig; }, 1300);
        } else {
          showToast("Copiado para a área de transferência.");
        }
      } catch {
        showToast("Não foi possível copiar para a área de transferência.", true);
      }
    };

    window.copyPre = async function(preId, btn) {
      await window.copyText(($(preId) && $(preId).textContent) || "", btn);
    };

    function apiHeaders(extra = {}) {
      const headers = { "X-Tenant-Id": tenantInput.value.trim() || "default", ...extra };
      const key = keyInput.value.trim();
      if (key) headers["X-Sidecar-Key"] = key;
      return headers;
    }

    async function apiFetch(path, init = {}) {
      const res = await fetch(path, {
        ...init,
        headers: apiHeaders(init.headers || {}),
      });
      if (res.status === 401) {
        $("authBanner").style.display = "block";
        throw new Error("Unauthorized (401): informe SIDECAR_ADMIN_KEY.");
      }
      $("authBanner").style.display = "none";
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || ("HTTP " + res.status));
      return data;
    }

    function setNavCount(id, value) {
      const el = $(id);
      if (!el) return;
      const num = Number(value || 0);
      el.textContent = String(num);
      el.classList.toggle("empty-zero", num <= 0);
    }

    async function refreshAll() {
      try {
        const [metrics, bi, lowStock, ordersRes, dlq, events, oauth] = await Promise.all([
          apiFetch("/_sidecar/metrics"),
          apiFetch("/_sidecar/bi/summary"),
          apiFetch("/_sidecar/bi/low-stock?threshold=10"),
          apiFetch("/_sidecar/bi/orders?limit=15"),
          apiFetch("/_sidecar/webhooks/dlq"),
          apiFetch("/_sidecar/webhooks/events?limit=20"),
          apiFetch("/_sidecar/oauth/status"),
        ]);

        const nowTime = new Date().toLocaleTimeString("pt-BR", { hour12: false });
        $("lastSyncPill").textContent = "sync: " + nowTime;

        const rl = metrics.tenantRateLimit || {};
        const used = Number(rl.dailyUsed || 0);
        const limit = Number(rl.dailyLimit || 120000);
        const pct = Math.min(100, (used / Math.max(limit, 1)) * 100);
        $("kpiQuota").textContent = used.toLocaleString("pt-BR") + " / " + limit.toLocaleString("pt-BR");
        const bar = $("quotaBar");
        bar.style.width = Math.max(pct, used > 0 ? 1.5 : 0).toFixed(2) + "%";
        bar.style.background = pct > 85 ? "var(--danger)" : pct > 60 ? "var(--warn)" : "var(--ok)";
        $("rpsLabel").textContent = (rl.rpsLimit || 2.5) + " req/s";
        $("kpiQueue").textContent = "Fila: " + (rl.queueDepth || 0) + " · Erros janela: " + (rl.recentErrorsInWindow || 0);

        $("cbText").textContent = rl.circuitOpen ? "circuit: open" : "circuit: ok";
        $("cbDot").className = rl.circuitOpen ? "dot danger" : "dot ok";

        const c = metrics.counters || {};
        const cachePct = (metrics.cacheHitRate || 0) * 100;
        $("kpiCacheRate").textContent = cachePct.toFixed(1) + "%";
        $("cacheBar").style.width = cachePct.toFixed(1) + "%";
        $("kpiCacheEntries").textContent = (metrics.cacheEntries || 0) + " itens";
        $("kpiProxyStats").textContent =
          "Upstream: " + (c.proxyUpstreamCalls || 0) +
          " · 429: " + (c.proxy429Retries || 0) +
          " · 401: " + (c.proxy401Refreshes || 0);

        $("kpiRevenue").textContent = fmtMoney(bi.revenueTotal);
        $("kpiLowStockBadge").textContent = (bi.lowStockCount || 0) + " alerta(s)";
        setNavCount("navLowStockCount", bi.lowStockCount || 0);
        $("kpiBiSub").textContent =
          "Ticket: " + fmtMoney(bi.averageTicket) +
          " · " + ((bi.counts && bi.counts.orders) || 0) + " pedidos · " +
          ((bi.counts && bi.counts.products) || 0) + " SKUs";

        const failedDlq = (dlq.items || []).filter((i) => i.status === "failed");
        $("kpiDlq").textContent = failedDlq.length + " na DLQ";
        setNavCount("navDlqCount", failedDlq.length);
        $("kpiOauthCount").textContent = (oauth.tokens || []).length + " token(s)";
        $("kpiWebhookSub").textContent =
          "Recebidos: " + (c.webhooksReceived || 0) +
          " · Dedup: " + (c.webhooksDeduplicated || 0) +
          " · Fan-out: " + (c.webhooksFanoutSucceeded || 0);

        renderSalesChart(bi.recentDailySales || []);
        renderSalesTable(bi.recentDailySales || []);
        renderLowStockTable(lowStock.items || []);
        cachedOrders = ordersRes.orders || [];
        renderRecentOrders();
        renderDlqTable(dlq.items || []);
        renderEventsTable(events.events || []);
      } catch (err) {
        showToast(err.message, true);
      }
    }

    function renderSalesChart(rows) {
      const wrap = $("salesChartWrap");
      if (!rows.length) {
        wrap.style.display = "none";
        $("salesChartPeak").textContent = "";
        return;
      }
      const ordered = rows.slice(0, 12).reverse();
      const maxRev = Math.max(...ordered.map((r) => Number(r.gross_revenue || 0)), 1);
      $("salesChartPeak").textContent = "Pico: " + fmtMoney(maxRev);

      const width = 460;
      const height = 84;
      const padBottom = 18;
      const plotH = height - padBottom - 8;
      const slotW = width / Math.max(ordered.length, 1);
      const barW = Math.min(44, Math.max(12, slotW * 0.56));

      const gridLines = [0.25, 0.5, 0.75, 1].map((frac) => {
        const y = (8 + plotH * (1 - frac)).toFixed(1);
        return "<line x1='0' y1='" + y + "' x2='" + width + "' y2='" + y + "' stroke='var(--border)' stroke-width='0.75' stroke-dasharray='2,3' />";
      }).join("");

      const bars = ordered.map((r, idx) => {
        const val = Number(r.gross_revenue || 0);
        const h = Math.max(4, (val / maxRev) * plotH);
        const x = (idx * slotW + (slotW - barW) / 2).toFixed(1);
        const y = (8 + plotH - h).toFixed(1);
        const label = String(r.day || "").slice(5);
        const cx = (idx * slotW + slotW / 2).toFixed(1);
        const isLast = idx === ordered.length - 1;
        return "<g>" +
          "<rect x='" + x + "' y='" + y + "' width='" + barW.toFixed(1) + "' height='" + h.toFixed(1) + "' rx='2.5' fill='" + (isLast ? "var(--accent)" : "var(--border-strong)") + "'>" +
          "<title>" + esc(r.day) + ": " + esc(fmtMoney(val)) + " (" + esc(r.orders_count) + " pedidos)</title></rect>" +
          "<text x='" + cx + "' y='" + (height - 3) + "' text-anchor='middle' fill='var(--text-muted)' font-size='9.5' font-family='var(--mono)'>" + esc(label) + "</text>" +
          "</g>";
      }).join("");

      wrap.style.display = "block";
      wrap.innerHTML =
        "<div class='chart-caption'><span>Receita bruta diária (BRL)</span><span class='mono'>" + ordered.length + " dia(s)</span></div>" +
        "<svg class='chart-svg' viewBox='0 0 " + width + " " + height + "' preserveAspectRatio='none'>" +
        gridLines + bars + "</svg>";
    }

    function renderSalesTable(rows) {
      if (!rows.length) {
        $("salesTableWrap").innerHTML = '<div class="empty">Nenhum pedido sincronizado ainda. Clique em <strong>Sync SQL/BI</strong> na barra superior.</div>';
        return;
      }
      $("salesTableWrap").innerHTML =
        "<div class='table-wrap'><table><thead><tr><th>Dia</th><th class='num'>Pedidos</th><th class='num'>Faturamento</th><th class='num'>Ticket Médio</th></tr></thead><tbody>" +
        rows.map((r) =>
          "<tr><td class='mono'>" + esc(r.day) + "</td><td class='num'>" + esc(r.orders_count) +
          "</td><td class='num'>" + esc(fmtMoney(r.gross_revenue)) + "</td><td class='num'>" + esc(fmtMoney(r.avg_ticket)) + "</td></tr>"
        ).join("") + "</tbody></table></div>";
    }

    function renderLowStockTable(items) {
      if (!items.length) {
        $("lowStockTableWrap").innerHTML = '<div class="empty">Nenhum produto abaixo do limite de estoque (&le; 10 un.).</div>';
        return;
      }
      $("lowStockTableWrap").innerHTML =
        "<div class='table-wrap'><table><thead><tr><th>SKU</th><th>Produto</th><th class='num'>Preço</th><th class='num'>Saldo</th></tr></thead><tbody>" +
        items.map((p) => {
          const qty = Number(p.estoque_saldo || 0);
          const pct = Math.min(100, Math.max(8, (qty / 10) * 100));
          const sev = qty <= 2 ? "danger" : "warn";
          const fill = qty <= 2 ? "var(--danger)" : "var(--warn)";
          return "<tr><td class='mono'>" + esc(p.codigo) + "</td><td>" + esc(p.nome) +
            "</td><td class='num'>" + esc(fmtMoney(p.preco)) +
            "</td><td class='num'><div class='stock-bar-cell'>" +
            "<span class='stock-mini-track'><span class='stock-mini-fill' style='width:" + pct + "%;background:" + fill + ";display:block;'></span></span>" +
            "<span class='tag " + sev + "'>" + esc(qty) + " un.</span></div></td></tr>";
        }).join("") + "</tbody></table></div>";
    }

    function renderRecentOrders() {
      const q = ($("ordersFilterInput").value || "").trim().toLowerCase();
      const rows = q
        ? cachedOrders.filter((o) =>
            String(o.order_number || o.numero || "").toLowerCase().includes(q) ||
            String(o.contato_nome || "").toLowerCase().includes(q) ||
            String(o.situacao_valor || "").toLowerCase().includes(q)
          )
        : cachedOrders;

      if (!rows.length) {
        $("recentOrdersWrap").innerHTML = '<div class="empty">Nenhum pedido encontrado no espelho local.</div>';
        return;
      }
      $("recentOrdersWrap").innerHTML =
        "<div class='table-wrap'><table><thead><tr><th class='mono'>Pedido</th><th>Cliente</th><th>Status</th><th class='num'>Total</th></tr></thead><tbody>" +
        rows.slice(0, 8).map((o) => {
          const num = o.order_number || o.numero || "-";
          const st = String(o.situacao_valor || "Aberto");
          const lower = st.toLowerCase();
          const cls = lower.includes("aprov") || lower.includes("envi") || lower.includes("atend") ? "ok" : (lower.includes("cancel") ? "danger" : "warn");
          const trackSub = o.codigo_rastreamento
            ? "<div class='mono' style='font-size:10.5px;color:var(--text-muted);margin-top:2px;'>" + esc(o.codigo_rastreamento) + "</div>"
            : (o.nfe_numero ? "<div class='mono' style='font-size:10.5px;color:var(--text-muted);margin-top:2px;'>NF " + esc(o.nfe_numero) + "</div>" : "");
          return "<tr><td class='mono'>#" + esc(num) + trackSub + "</td><td>" + esc(o.contato_nome || "-") +
            "</td><td><span class='tag " + cls + "'>" + esc(st) + "</span></td><td class='num'>" + esc(fmtMoney(o.total)) + "</td></tr>";
        }).join("") + "</tbody></table></div>";
    }
    $("ordersFilterInput").addEventListener("input", renderRecentOrders);

    async function runProxyProbe(bypassCache) {
      const rawPath = ($("proxyProbePath").value || "").trim();
      if (!rawPath.startsWith("/")) {
        showToast("Informe um caminho relativo começando com /.", true);
        return;
      }
      const metaEl = $("proxyProbeMeta");
      const outEl = $("proxyProbeOut");
      const t0 = performance.now();
      try {
        const headers = apiHeaders(bypassCache ? { "X-Bypass-Cache": "true" } : {});
        const res = await fetch(rawPath, { method: "GET", headers });
        const elapsed = Math.round(performance.now() - t0);
        const text = await res.text();
        const cacheHdr = res.headers.get("x-sidecar-cache") || "-";
        const queueHdr = res.headers.get("x-sidecar-queue-wait-ms") || "0";
        const statusCls = res.ok ? "ok" : (res.status === 429 ? "warn" : "danger");
        const cacheCls = cacheHdr === "HIT" ? "ok" : (cacheHdr === "MISS" ? "accent" : "warn");
        metaEl.style.display = "flex";
        metaEl.innerHTML =
          "<span class='tag " + statusCls + "'>HTTP " + res.status + "</span>" +
          "<span class='tag " + cacheCls + "'>CACHE " + esc(cacheHdr) + "</span>" +
          "<span>Fila: " + esc(queueHdr) + "ms</span>" +
          "<span>Latência: " + elapsed + "ms</span>" +
          "<button class='ghost copy-mini spacer' type='button' data-target='proxyProbeOut' onclick='copyPre(this.dataset.target, this)'>Copiar</button>";
        try {
          outEl.textContent = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          outEl.textContent = text;
        }
        await refreshAll();
      } catch (err) {
        metaEl.style.display = "none";
        outEl.textContent = "Erro: " + err.message;
      }
    }
    $("btnProxyProbe").addEventListener("click", () => runProxyProbe(false));
    $("btnProxyProbeBypass").addEventListener("click", () => runProxyProbe(true));

    function renderDlqTable(items) {
      if (!items.length) {
        $("dlqTableWrap").innerHTML = '<div class="empty">Nenhuma entrega na Dead-Letter Queue.</div>';
        return;
      }
      $("dlqTableWrap").innerHTML =
        "<div class='table-wrap'><table><thead><tr><th class='mono'>ID</th><th>Destino</th><th>Status</th><th>Erro</th><th>Ação</th></tr></thead><tbody>" +
        items.map((d) =>
          "<tr><td class='mono'>#" + esc(d.id) + "</td><td class='mono'>" + esc(d.targetUrl) +
          "</td><td><span class='tag " + (d.status === "failed" ? "danger" : "ok") + "'>" + esc(d.status) +
          "</span></td><td>" + esc(d.lastError || "-") + "</td><td>" +
          (d.status === "failed" ? "<button class='small' onclick='replayDlq(" + Number(d.id) + ")'>Replay</button>" : "-") +
          "</td></tr>"
        ).join("") + "</tbody></table></div>";
    }

    function renderEventsTable(events) {
      if (!events.length) {
        $("eventsTableWrap").innerHTML = '<div class="empty">Nenhum webhook recebido ainda.</div>';
        return;
      }
      $("eventsTableWrap").innerHTML =
        "<div class='table-wrap'><table><thead><tr><th>Evento</th><th class='mono'>Event ID</th><th class='mono'>Recebido</th></tr></thead><tbody>" +
        events.map((e) =>
          "<tr><td class='mono'>" + esc(e.event) + "</td><td class='mono'>" + esc(String(e.eventId).slice(0, 18)) +
          "</td><td class='mono'>" + esc(new Date(e.receivedAt).toLocaleString("pt-BR")) + "</td></tr>"
        ).join("") + "</tbody></table></div>";
    }

    window.replayDlq = async function(id) {
      try {
        showToast("Reenviando DLQ #" + id + "...");
        const res = await apiFetch("/_sidecar/webhooks/dlq/" + id + "/replay", { method: "POST" });
        showToast(res.ok ? "DLQ #" + id + " reenviado com sucesso." : "Falha no replay #" + id, !res.ok);
        await refreshAll();
      } catch (err) { showToast(err.message, true); }
    };

    // Conta Azul v2 Finance & NFS-e Panel
    async function loadContaAzulFinancial() {
      try {
        const r = await apiFetch("/_sidecar/conta-azul/financial-summary");
        const accounts = r.accounts || [];
        const recs = (r.receivables && r.receivables.items) || [];
        const pays = (r.payables && r.payables.items) || [];
        const badgeEl = $("navCaBadge");
        if (badgeEl && r.receivables && r.receivables.overdueCount > 0) {
          badgeEl.textContent = r.receivables.overdueCount + " atras.";
          badgeEl.className = "nav-count danger";
        }
        $("caFinWrap").innerHTML =
          "<div class='summary-strip'>" +
          "<span>Conciliações pendentes: <strong style='color:" + (r.totalPendingReconciliations > 0 ? "var(--warn)" : "var(--ok)") + ";'>" + esc(r.totalPendingReconciliations) + "</strong></span>" +
          "<span>A receber aberto: <strong>" + esc(fmtMoney(r.receivables && r.receivables.totalOpen)) + "</strong></span>" +
          "<span>Em atraso: <strong style='color:" + ((r.receivables && r.receivables.overdueCount > 0) ? "var(--danger)" : "var(--ok)") + ";'>" + esc((r.receivables && r.receivables.overdueCount) || 0) + " (" + esc(fmtMoney(r.receivables && r.receivables.overdueTotal)) + ")</strong></span>" +
          "<span>A pagar aberto: <strong>" + esc(fmtMoney(r.payables && r.payables.totalOpen)) + "</strong></span>" +
          "</div>" +
          "<div class='table-wrap'><table><thead><tr><th>Conta Financeira</th><th class='mono'>Banco</th><th class='num'>Saldo</th><th class='num'>Conciliações</th></tr></thead><tbody>" +
          accounts.map((a) =>
            "<tr><td>" + esc(a.nome) + "</td><td class='mono'>" + esc(a.banco) +
            "</td><td class='num'>" + esc(a.saldoAtual != null ? fmtMoney(a.saldoAtual) : "-") +
            "</td><td class='num'><span class='tag " + (a.conciliacoesPendentes > 0 ? "warn" : "ok") + "'>" +
            esc(a.conciliacoesPendentes != null ? a.conciliacoesPendentes + " pend." : "n/d") + "</span></td></tr>"
          ).join("") + "</tbody></table></div>" +
          "<div class='table-wrap' style='border-top:1px solid var(--border);'><table><thead><tr><th>Lançamento (Receber / Pagar)</th><th class='mono'>Vencimento</th><th class='num'>Em Aberto</th><th>Status Calculado</th></tr></thead><tbody>" +
          [...recs.map((x) => ({ ...x, _side: "RECEBER" })), ...pays.map((x) => ({ ...x, _side: "PAGAR" }))].map((p) => {
            const st = String(p.status_calculado || p.status || "PENDENTE");
            const cls = st === "QUITADO" ? "ok" : (st === "ATRASADO" || st === "PERDIDO" ? "danger" : "warn");
            return "<tr><td><span class='mono' style='color:var(--text-muted);margin-right:6px;'>[" + p._side + "]</span>" + esc(p.descricao || "-") +
              "</td><td class='mono'>" + esc(p.data_vencimento || "-") +
              "</td><td class='num'>" + esc(fmtMoney(p.nao_pago ?? p.total)) +
              "</td><td><span class='tag " + cls + "'>" + esc(st) + "</span></td></tr>";
          }).join("") + "</tbody></table></div>";
      } catch (err) {
        $("caFinWrap").innerHTML = "<div class='empty'>Erro ao consultar Financeiro Conta Azul: " + esc(err.message) + "</div>";
      }
    }

    $("btnCaLoadFin").addEventListener("click", loadContaAzulFinancial);
    const btnOpenCaFin = $("btnOpenCaFin");
    if (btnOpenCaFin) btnOpenCaFin.addEventListener("click", () => activateTab("ca"));

    const btnCaSimWh = $("btnCaSimWh");
    if (btnCaSimWh) {
      btnCaSimWh.addEventListener("click", async () => {
        try {
          showToast("Disparando parcela.atualizada (X-CA-Signature-256)...");
          const res = await apiFetch("/_sidecar/sandbox/emit-webhook", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              tipo: "parcela.atualizada",
              includePreviousSecret: true,
              dados: {
                id: "3c9f2a71-5b4e-4d8a-9f1c-2e7b6a0d4c58",
                versao: 2,
                status: "PENDENTE",
                valor_pago: 400,
                nao_pago: 538.9,
                valor_composicao: { valor_bruto: 938.9, valor_liquido: 938.9 },
              },
            }),
          });
          const r = res.result || {};
          $("caActionSummary").innerHTML =
            "<div class='kv-grid cols-3'>" +
            "<div class='kv-item'><div class='kv-label'>Evento HMAC</div><div class='kv-val'>" + esc(r.event || "parcela.atualizada") + "</div></div>" +
            "<div class='kv-item'><div class='kv-label'>Status Derivado</div><div class='kv-val'>" + esc(r.derivedStatus || "-") + "</div></div>" +
            "<div class='kv-item'><div class='kv-label'>Tenant</div><div class='kv-val'>" + esc(r.resolvedTenantId || "default") + "</div></div>" +
            "</div>";
          $("caActionOut").textContent = JSON.stringify(res, null, 2);
          $("caJsonDetails").open = false;
          showToast("Webhook X-CA-Signature-256 processado (" + (r.derivedStatus || "OK") + ").");
          await refreshAll();
        } catch (err) { showToast(err.message, true); }
      });
    }

    $("btnCaCreateEntry").addEventListener("click", async () => {
      try {
        const kind = $("caEntryKind").value;
        const descricao = $("caEntryDesc").value.trim() || "Lançamento ERP Sidecar";
        const valor = Number($("caEntryVal").value || 100);
        const res = await apiFetch("/_sidecar/conta-azul/financial-entry", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind, payload: { descricao, valor } }),
        });
        const d = res.data || {};
        const parcels = (d.condicao_pagamento && d.condicao_pagamento.parcelas) || [];
        $("caActionSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>HTTP Síncrono</div><div class='kv-val'>" + esc(res.status || 201) + " Created</div></div>" +
          "<div class='kv-item'><div class='kv-label'>UUID Criado</div><div class='kv-val'>" + esc(String(d.id || "-").slice(0, 13)) + "…</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Parcelas</div><div class='kv-val'>" + esc(parcels.length) + " gerada(s)</div></div>" +
          "</div>";
        $("caActionOut").textContent = JSON.stringify(res, null, 2);
        $("caJsonDetails").open = false;
        showToast("Lançamento síncrono criado (HTTP 201, sem protocolo).");
        await loadContaAzulFinancial();
      } catch (err) {
        $("caActionSummary").innerHTML = "";
        $("caActionOut").textContent = "Erro: " + err.message;
        $("caJsonDetails").open = true;
      }
    });

    $("btnCaNfse").addEventListener("click", async () => {
      try {
        const from = $("caNfseFrom").value.trim();
        const to = $("caNfseTo").value.trim();
        const r = await apiFetch(
          "/_sidecar/conta-azul/nfse?data_competencia_de=" + encodeURIComponent(from) +
          "&data_competencia_ate=" + encodeURIComponent(to)
        );
        $("caActionSummary").innerHTML =
          "<div class='kv-grid cols-3-wide'>" +
          "<div class='kv-item'><div class='kv-label'>Janela Solicitada</div><div class='kv-val' style='font-size:12px;'>" + esc(from.slice(5) + " → " + to.slice(5)) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Blocos &le;15d</div><div class='kv-val'>" + esc(r.chunksExecuted) + " chunk(s)</div></div>" +
          "<div class='kv-item'><div class='kv-label'>NFS-e</div><div class='kv-val'>" + esc(r.count) + " nota(s)</div></div>" +
          "</div>";
        $("caActionOut").textContent = JSON.stringify(r, null, 2);
        $("caJsonDetails").open = false;
        showToast("NFS-e consultada em " + r.chunksExecuted + " bloco(s) de ≤15 dias.");
      } catch (err) {
        $("caActionSummary").innerHTML = "";
        $("caActionOut").textContent = "Erro: " + err.message;
        $("caJsonDetails").open = true;
      }
    });

    window.activateTab = function(tabName) {
      const btn = document.querySelector('.tab-btn[data-tab="' + tabName + '"]');
      if (!btn) return;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $("tab-" + tabName).classList.add("active");
      $("crumbTitle").textContent = btn.dataset.title || btn.textContent.trim();

      if (tabName === "ca" && ACTIVE_PROVIDER === "conta-azul-v2") loadContaAzulFinancial();
      if (tabName === "ml") loadMlPanel();
      if (tabName === "mp") loadMpReconciliation();
      if (tabName === "pix") loadPixPanel();
      if (tabName === "evo") loadEvoMessages();
      if (tabName === "mcp" && !window.__mcpToolsLoaded) loadMcpTools();
      if (tabName === "openbot") loadOpenBotPanel();
      if (tabName === "agenteschat") loadAgentesChatPanel();
    };

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => window.activateTab(btn.dataset.tab));
    });

    // Command Palette (Ctrl+K / Cmd+K)
    const cmdkBackdrop = $("cmdkBackdrop");
    const cmdkInput = $("cmdkInput");
    const cmdkList = $("cmdkList");
    let cmdkIndex = 0;

    const cmdkActions = [
      { label: "Visão Geral & BI Local", group: "Painel · 1", run: () => activateTab("bi") },
      { label: "Webhooks & Dead-Letter Queue", group: "Painel · 2", run: () => activateTab("webhooks") },
      { label: "Conta Azul API v2 — Financeiro & NFS-e", group: "Painel · 3", run: () => activateTab("ca") },
      { label: "Mercado Livre — Stock Drift & Q&A", group: "Painel · 4", run: () => activateTab("ml") },
      { label: "Mercado Pago — Conciliação & PIX", group: "Painel · 5", run: () => activateTab("mp") },
      { label: "Pix Bacen v2.11.0 — Multi-PSP, mTLS & Split Tributário", group: "Painel · P", run: () => activateTab("pix") },
      { label: "WhatsApp · Evolution API v2", group: "Painel · 6", run: () => activateTab("evo") },
      { label: "Reforma Tributária — Auditoria NCM & IBS/CBS", group: "Painel · 7", run: () => activateTab("rtc") },
      { label: "Pós-Venda / Lookup Zero-Quota", group: "Painel · 8", run: () => activateTab("assist") },
      { label: "MCP Nativo & Métricas Prometheus", group: "Painel · 9", run: () => activateTab("mcp") },
      { label: "OpenBot — Webhook Routines, MCP & Skill", group: "Painel · 0", run: () => activateTab("openbot") },
      { label: "Enviar Digest Operacional para OpenBot", group: "Ação", run: () => { activateTab("openbot"); $("btnObDigest").click(); } },
      { label: "agentes.chat — Routine Hooks, Custom MCP & Skill", group: "Painel · A", run: () => activateTab("agenteschat") },
      { label: "Enviar Digest Operacional para agentes.chat", group: "Ação", run: () => { activateTab("agenteschat"); $("btnAcDigest").click(); } },
      { label: "Executar Sync SQL/BI agora", group: "Ação", run: () => $("btnSync").click() },
      { label: "Renovar Token OAuth2 (Single-Flight Lock)", group: "Ação", run: () => $("btnRefreshOauth").click() },
      { label: "Auditar NCMs do Catálogo (RTC)", group: "Ação", run: () => { activateTab("rtc"); $("btnRtcAudit").click(); } },
      { label: "Alternar Tema Claro / Escuro", group: "Aparência · T", run: () => $("themeToggle").click() },
    ];

    function getFilteredCmds() {
      const q = (cmdkInput.value || "").trim().toLowerCase();
      return q ? cmdkActions.filter((a) => (a.label + " " + a.group).toLowerCase().includes(q)) : cmdkActions;
    }

    function renderCmdk() {
      const list = getFilteredCmds();
      cmdkIndex = Math.min(cmdkIndex, Math.max(0, list.length - 1));
      if (!list.length) {
        cmdkList.innerHTML = "<div class='empty' style='padding:12px;'>Nenhum comando encontrado.</div>";
        return;
      }
      cmdkList.innerHTML = list.map((item, i) =>
        "<button type='button' class='cmdk-item" + (i === cmdkIndex ? " selected" : "") + "' data-idx='" + i + "'>" +
        "<span>" + esc(item.label) + "</span>" +
        "<span class='cmdk-item-group'>" + esc(item.group) + "</span></button>"
      ).join("");
      cmdkList.querySelectorAll(".cmdk-item").forEach((el) => {
        el.addEventListener("click", () => {
          const item = list[Number(el.dataset.idx)];
          closeCmdk();
          if (item) item.run();
        });
      });
    }

    function openCmdk() {
      cmdkInput.value = "";
      cmdkIndex = 0;
      cmdkBackdrop.classList.add("open");
      renderCmdk();
      cmdkInput.focus();
    }
    function closeCmdk() { cmdkBackdrop.classList.remove("open"); }

    $("btnOpenCmdk").addEventListener("click", openCmdk);
    cmdkBackdrop.addEventListener("click", (e) => { if (e.target === cmdkBackdrop) closeCmdk(); });
    cmdkInput.addEventListener("input", () => { cmdkIndex = 0; renderCmdk(); });
    cmdkInput.addEventListener("keydown", (e) => {
      const list = getFilteredCmds();
      if (e.key === "Escape") { closeCmdk(); return; }
      if (e.key === "ArrowDown") { e.preventDefault(); cmdkIndex = (cmdkIndex + 1) % Math.max(1, list.length); renderCmdk(); }
      if (e.key === "ArrowUp") { e.preventDefault(); cmdkIndex = (cmdkIndex - 1 + Math.max(1, list.length)) % Math.max(1, list.length); renderCmdk(); }
      if (e.key === "Enter" && list[cmdkIndex]) { e.preventDefault(); const it = list[cmdkIndex]; closeCmdk(); it.run(); }
    });

    // Global shortcuts: Ctrl/Cmd+K palette, 1-9/0/P tabs, R refresh, T theme
    const tabOrder = ["bi", "webhooks", "ca", "ml", "mp", "evo", "rtc", "assist", "mcp", "openbot"];
    document.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (cmdkBackdrop.classList.contains("open")) closeCmdk();
        else openCmdk();
        return;
      }
      if (e.key === "Escape" && cmdkBackdrop.classList.contains("open")) {
        closeCmdk();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "r" || e.key === "R") {
        refreshAll();
        showToast("Métricas atualizadas.");
      } else if (e.key === "t" || e.key === "T") {
        $("themeToggle").click();
      } else if (e.key === "p" || e.key === "P") {
        window.activateTab("pix");
      } else if (e.key === "a" || e.key === "A") {
        window.activateTab("agenteschat");
      } else if (e.key >= "1" && e.key <= "9") {
        window.activateTab(tabOrder[Number(e.key) - 1]);
      } else if (e.key === "0") {
        window.activateTab("openbot");
      }
    });

    $("refreshBtn").addEventListener("click", () => {
      refreshAll();
      showToast("Atualizado.");
    });

    $("btnSync").addEventListener("click", async () => {
      try {
        showToast("Sincronizando SQL/BI...");
        const r = await apiFetch("/_sidecar/sync/run", { method: "POST" });
        showToast("Sync concluído: " + r.synced.products + " produtos, " + r.synced.orders + " pedidos.");
        await refreshAll();
      } catch (err) { showToast(err.message, true); }
    });

    const btnHomologate = $("btnHomologate");
    if (btnHomologate) {
      btnHomologate.addEventListener("click", async () => {
        try {
          showToast("Executando homologação (5 passos)...");
          const r = await apiFetch("/_sidecar/homologate/run", { method: "POST" });
          showToast(r.success ? "Homologação 5/5 aprovada." : "Homologação falhou: " + r.error, !r.success);
          await refreshAll();
        } catch (err) { showToast(err.message, true); }
      });
    }

    $("btnRefreshOauth").addEventListener("click", async () => {
      try {
        showToast("Renovando token OAuth2 com lock...");
        const r = await apiFetch("/_sidecar/oauth/refresh", { method: "POST" });
        showToast("Token renovado. Expira às " + new Date(r.expiresAt).toLocaleTimeString("pt-BR"));
        await refreshAll();
      } catch (err) { showToast(err.message, true); }
    });

    const simBtn = $("btnSimWebhook");
    if (simBtn) {
      simBtn.addEventListener("click", async () => {
        try {
          if (ACTIVE_PROVIDER === "conta-azul-v2") {
            showToast("Disparando parcela.atualizada (X-CA-Signature-256)...");
            const r = await apiFetch("/_sidecar/sandbox/emit-webhook", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ tipo: "parcela.atualizada", includePreviousSecret: true }),
            });
            showToast("Webhook Conta Azul validado (" + ((r.result && r.result.derivedStatus) || "OK") + ").");
            await refreshAll();
            return;
          }
          const randStock = Math.floor(Math.random() * 9) + 1;
          showToast("Disparando stock.updated (saldo=" + randStock + ")...");
          await apiFetch("/_sidecar/sandbox/emit-webhook", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ event: "stock.updated", data: { produto: { id: 1001 }, saldoFisicoTotal: randStock } }),
          });
          showToast("Webhook assinado processado: produto #1001 → saldo " + randStock + ".");
          await refreshAll();
        } catch (err) { showToast(err.message, true); }
      });
    }

    $("btnOrderLookup").addEventListener("click", async () => {
      try {
        const qs = new URLSearchParams();
        if ($("orderNumero").value.trim()) qs.set("numero", $("orderNumero").value.trim());
        if ($("orderDoc").value.trim()) qs.set("documento", $("orderDoc").value.trim());
        const data = await apiFetch("/_sidecar/assist/order-status?" + qs.toString());
        const orders = data.orders || [];
        if (orders.length) {
          $("orderLookupCards").innerHTML = orders.map((o) =>
            "<div class='kv-grid cols-3'>" +
            "<div class='kv-item'><div class='kv-label'>Pedido</div><div class='kv-val'>#" + esc(o.numero) + "</div></div>" +
            "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(o.status) + "</div></div>" +
            "<div class='kv-item'><div class='kv-label'>Total</div><div class='kv-val'>" + esc(fmtMoney(o.total)) + "</div></div>" +
            "</div>" +
            (o.summaryPtBr ? "<div class='reply-box'>" + esc(o.summaryPtBr) + "</div>" : "")
          ).join("");
        } else {
          $("orderLookupCards").innerHTML = "<div class='empty' style='padding:8px 0;'>Nenhum pedido encontrado para esse filtro.</div>";
        }
        $("orderLookupOut").textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        $("orderLookupCards").innerHTML = "";
        $("orderLookupOut").textContent = "Erro: " + err.message;
        $("orderLookupDetails").open = true;
      }
    });

    $("btnStockLookup").addEventListener("click", async () => {
      try {
        const q = $("stockQuery").value.trim();
        const data = await apiFetch("/_sidecar/assist/product-stock?query=" + encodeURIComponent(q));
        const products = data.products || [];
        if (products.length) {
          $("stockLookupCards").innerHTML =
            "<div class='table-wrap' style='border:1px solid var(--border);border-radius:var(--radius);margin-bottom:8px;'><table><thead><tr><th class='mono'>SKU</th><th>Produto</th><th class='num'>Preço</th><th class='num'>Saldo</th></tr></thead><tbody>" +
            products.map((p) =>
              "<tr><td class='mono'>" + esc(p.codigo) + "</td><td>" + esc(p.nome) +
              "</td><td class='num'>" + esc(fmtMoney(p.preco)) + "</td><td class='num'><span class='tag " + (p.available ? "ok" : "danger") + "'>" + esc(p.estoqueSaldo) + " un.</span></td></tr>"
            ).join("") + "</tbody></table></div>";
        } else {
          $("stockLookupCards").innerHTML = "<div class='empty' style='padding:8px 0;'>Nenhum produto encontrado.</div>";
        }
        $("stockLookupOut").textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        $("stockLookupCards").innerHTML = "";
        $("stockLookupOut").textContent = "Erro: " + err.message;
        $("stockLookupDetails").open = true;
      }
    });

    $("btnRtcAudit").addEventListener("click", async () => {
      try {
        showToast("Auditando NCMs do catálogo...");
        const r = await apiFetch("/_sidecar/rtc/audit-catalog");
        $("rtcAuditWrap").innerHTML =
          "<div class='summary-strip'>" +
          "<span>Motor: <strong>" + esc(r.engine) + "</strong></span>" +
          "<span>Prontidão: <strong>" + esc(r.readinessPercent) + "%</strong> (" + esc(r.readyCount) + "/" + esc(r.totalProducts) + ")</span>" +
          "<span>Pendências: <strong style='color:" + (r.issuesCount > 0 ? "var(--danger)" : "var(--ok)") + ";'>" + esc(r.issuesCount) + "</strong></span>" +
          "</div>" +
          "<div class='table-wrap'><table><thead><tr><th>SKU</th><th>Produto</th><th class='mono'>NCM</th><th>Status</th></tr></thead><tbody>" +
          (r.items || []).map((i) =>
            "<tr><td class='mono'>" + esc(i.sku) + "</td><td>" + esc(i.name) +
            "</td><td class='mono'>" + esc(i.ncm || "-") + "</td><td><span class='tag " +
            (i.status === "VALID_OFFICIAL" || i.status === "SYNTAX_OK_LOCAL" ? "ok" : "danger") +
            "'>" + esc(i.status) + "</span></td></tr>"
          ).join("") + "</tbody></table></div>";
        showToast("Auditoria RTC concluída: " + r.issuesCount + " pendência(s).");
      } catch (err) { showToast(err.message, true); }
    });

    $("btnRtcSim").addEventListener("click", async () => {
      try {
        const orderNumber = $("rtcOrderNum").value.trim();
        const regime = $("rtcRegime").value;
        const dhFatoGerador = $("rtcYear").value;
        const body = orderNumber
          ? { orderNumber, regime, dhFatoGerador }
          : { regime, dhFatoGerador, itens: [{ numero: 1, ncm: "85167100", baseCalculo: 500 }] };
        const data = await apiFetch("/_sidecar/rtc/simulate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const tot =
          (data.result && data.result.total && data.result.total.tribCalc && data.result.total.tribCalc.IBSCBSTot) ||
          (data.calculation && data.calculation.total && data.calculation.total.IBSCBSTot) ||
          {};
        const vbc = Number(tot.vBCIBSCBS || 0);
        const vIbs = Number((tot.gIBS && tot.gIBS.vIBS) || 0);
        const vCbs = Number((tot.gCBS && tot.gCBS.vCBS) || 0);
        const eff = vbc > 0 ? (((vIbs + vCbs) / vbc) * 100).toFixed(2) + "%" : "0.00%";
        $("rtcSimSummary").innerHTML =
          "<div class='kv-grid cols-2'>" +
          "<div class='kv-item'><div class='kv-label'>Base de Cálculo (vBC)</div><div class='kv-val'>" + esc(fmtMoney(vbc)) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Carga Efetiva (IBS + CBS)</div><div class='kv-val'>" + esc(eff) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>IBS Total (UF + Mun)</div><div class='kv-val'>" + esc(fmtMoney(vIbs)) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>CBS Total (Federal)</div><div class='kv-val'>" + esc(fmtMoney(vCbs)) + "</div></div>" +
          "</div>";
        $("rtcSimOut").textContent = JSON.stringify(data, null, 2);
        $("rtcJsonDetails").open = false;
        showToast("Simulação IBS/CBS concluída (" + (data.engine || "rtc") + ").");
      } catch (err) {
        $("rtcSimSummary").innerHTML = "";
        $("rtcSimOut").textContent = "Erro: " + err.message;
        $("rtcJsonDetails").open = true;
      }
    });

    async function loadMpReconciliation() {
      try {
        const r = await apiFetch("/_sidecar/mercadopago/reconciliation");
        const s = r.summary || {};
        const rows = r.rows || [];
        $("mpReconWrap").innerHTML =
          "<div class='summary-strip'>" +
          "<span>Modo: <strong>" + esc(r.mode) + "</strong></span>" +
          "<span>Pagos: <strong style='color:var(--ok);'>" + esc(s.matchedPaid || 0) + "</strong></span>" +
          "<span>Pendentes: <strong style='color:var(--warn);'>" + esc(s.paymentPending || 0) + "</strong></span>" +
          "<span>Líquido: <strong>" + esc(fmtMoney(s.totalNetReceived)) + "</strong></span>" +
          "<span>Taxas MP: <strong>" + esc(fmtMoney(s.totalGatewayFees)) + "</strong></span>" +
          "</div>" +
          (rows.length
            ? "<div class='table-wrap'><table><thead><tr><th class='mono'>Pedido</th><th class='num'>ERP</th><th class='num'>Pago MP</th><th class='num'>Taxa</th><th>Status</th></tr></thead><tbody>" +
              rows.map((row) =>
                "<tr><td class='mono'>#" + esc(row.order_number) + "</td><td class='num'>" + esc(fmtMoney(row.order_total)) +
                "</td><td class='num'>" + esc(fmtMoney(row.paid_amount)) + "</td><td class='num'>" + esc(fmtMoney(row.gateway_fee_amount)) +
                "</td><td><span class='tag " + (row.reconciliation_status === "MATCHED_PAID" ? "ok" : "warn") + "'>" +
                esc(row.reconciliation_status) + "</span></td></tr>"
              ).join("") + "</tbody></table></div>"
            : '<div class="empty">Nenhum pedido sincronizado para conciliar.</div>');
      } catch (err) { showToast(err.message, true); }
    }

    $("btnMpSync").addEventListener("click", async () => {
      try {
        showToast("Sincronizando pagamentos Mercado Pago...");
        const r = await apiFetch("/_sidecar/mercadopago/sync", { method: "POST" });
        showToast("Mercado Pago sincronizado: " + r.syncedCount + " pagamento(s).");
        await loadMpReconciliation();
      } catch (err) { showToast(err.message, true); }
    });
    $("btnMpRecon").addEventListener("click", loadMpReconciliation);

    $("btnMpPix").addEventListener("click", async () => {
      try {
        const amount = Number($("mpPixAmount").value || 100);
        const email = $("mpPixEmail").value.trim() || "cliente@example.com";
        const extRef = $("mpPixOrder").value.trim() || undefined;
        const res = await apiFetch("/_sidecar/mercadopago/pix", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transactionAmount: amount, payerEmail: email, externalReference: extRef }),
        });
        const pixCode = res.qrCode || (res.pointOfInteraction && res.pointOfInteraction.transactionData && res.pointOfInteraction.transactionData.qrCode) || "";
        $("mpPixSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>ID Pagamento</div><div class='kv-val'>" + esc(res.id || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(res.status || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Valor</div><div class='kv-val'>" + esc(fmtMoney(res.transactionAmount || amount)) + "</div></div>" +
          "</div>" +
          (pixCode ? "<div class='reply-box' style='display:flex;align-items:center;justify-content:space-between;gap:8px;'><span style='overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>" + esc(pixCode) + "</span><button class='small copy-mini' type='button' onclick='copyText(" + JSON.stringify(pixCode) + ", this)'>Copiar PIX</button></div>" : "");
        $("mpPixOut").textContent = JSON.stringify(res, null, 2);
        $("mpJsonDetails").open = false;
        await loadMpReconciliation();
      } catch (err) {
        $("mpPixSummary").innerHTML = "";
        $("mpPixOut").textContent = "Erro: " + err.message;
        $("mpJsonDetails").open = true;
      }
    });

    async function loadMlPanel() {
      try {
        const [drift, qRes] = await Promise.all([
          apiFetch("/_sidecar/mercadolivre/stock-drift"),
          apiFetch("/_sidecar/mercadolivre/questions?status=UNANSWERED"),
        ]);
        const s = drift.summary || {};
        const rows = drift.rows || [];
        setNavCount("navMlDriftCount", s.oversellRisk || 0);

        if (!rows.length) {
          $("mlDriftWrap").innerHTML = '<div class="empty">Nenhum anúncio ML sincronizado. Clique em <strong>Sincronizar ML</strong>.</div>';
        } else {
          $("mlDriftWrap").innerHTML =
            "<div class='summary-strip'>" +
            "<span>Modo: <strong>" + esc(drift.mode) + "</strong></span>" +
            "<span>Oversell: <strong style='color:var(--danger);'>" + esc(s.oversellRisk || 0) + "</strong></span>" +
            "<span>Preço diverg.: <strong style='color:var(--warn);'>" + esc(s.priceMismatch || 0) + "</strong></span>" +
            "<span>Em sync: <strong style='color:var(--ok);'>" + esc(s.inSync || 0) + "</strong></span>" +
            "</div>" +
            "<div class='table-wrap'><table><thead><tr><th class='mono'>Anúncio</th><th class='mono'>SKU</th><th class='num'>ML</th><th class='num'>ERP</th><th>Status</th></tr></thead><tbody>" +
            rows.map((r) => {
              const cls = r.drift_status === "IN_SYNC" ? "ok" : (r.drift_status === "OVERSELL_RISK" ? "danger" : "warn");
              return "<tr><td class='mono'>" + esc(r.ml_item_id) + "</td><td class='mono'>" + esc(r.sku || "-") +
                "</td><td class='num'>" + esc(r.ml_stock) + "</td><td class='num'>" + esc(r.erp_product_id != null ? r.erp_stock : "-") +
                "</td><td><span class='tag " + cls + "'>" + esc(r.drift_status) + "</span></td></tr>";
            }).join("") + "</tbody></table></div>";
        }

        const qs = qRes.questions || [];
        if (!qs.length) {
          $("mlQuestionsWrap").innerHTML = '<div class="empty">Nenhuma pergunta pendente (UNANSWERED).</div>';
        } else {
          $("mlQuestionsWrap").innerHTML = qs.map((q) => {
            const safeId = esc(q.id);
            return "<div class='question-item'>" +
              "<div class='question-meta'>" +
              "<span><strong class='mono' style='color:var(--text);'>" + esc(q.itemId) + "</strong> · " + esc(q.sku || "sem SKU") + "</span>" +
              "<span class='mono'>ERP: " + esc(q.erpStock != null ? q.erpStock + " un." : "N/A") + " · " + esc(q.erpPrice != null ? fmtMoney(q.erpPrice) : "N/A") + "</span>" +
              "</div>" +
              "<div class='question-text'>" + esc(q.text) + "</div>" +
              "<div class='form-row'>" +
              "<input id='ml-ans-" + safeId + "' placeholder='Responder comprador...' style='flex:1;' />" +
              "<button class='small primary' type='button' data-qid='" + safeId + "' onclick='answerMlQuestion(this.dataset.qid)'>Responder</button>" +
              "</div></div>";
          }).join("");
        }
      } catch (err) { showToast(err.message, true); }
    }

    window.answerMlQuestion = async function(qId) {
      try {
        const input = $("ml-ans-" + qId);
        const text = input ? input.value.trim() : "";
        if (!text) { showToast("Digite o texto da resposta antes de enviar.", true); return; }
        showToast("Enviando resposta para pergunta #" + qId + "...");
        await apiFetch("/_sidecar/mercadolivre/questions/" + encodeURIComponent(qId) + "/answer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        showToast("Pergunta #" + qId + " respondida.");
        await loadMlPanel();
      } catch (err) { showToast(err.message, true); }
    };

    $("btnMlSync").addEventListener("click", async () => {
      try {
        showToast("Sincronizando Mercado Livre...");
        const r = await apiFetch("/_sidecar/mercadolivre/sync", { method: "POST" });
        showToast("ML sincronizado: " + r.itemsSynced + " anúncios, " + r.questionsSynced + " perguntas.");
        await loadMlPanel();
      } catch (err) { showToast(err.message, true); }
    });

    $("btnMlSyncStock").addEventListener("click", async () => {
      try {
        showToast("Sincronizando estoque ERP → ML...");
        const r = await apiFetch("/_sidecar/mercadolivre/sync-stock", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        showToast("Estoque atualizado em " + r.updatedCount + " anúncio(s) no ML.");
        await loadMlPanel();
      } catch (err) { showToast(err.message, true); }
    });
    $("btnMlRefresh").addEventListener("click", loadMlPanel);

    async function loadEvoMessages() {
      try {
        const [st, msgs] = await Promise.all([
          apiFetch("/_sidecar/evolution/status"),
          apiFetch("/_sidecar/evolution/messages?limit=25"),
        ]);
        const list = msgs.messages || [];
        const evoState = st.state || st.connectionState || (st.connected ? "open" : (st.mode === "sandbox" ? "open" : "close"));
        const isEvoConnected = st.connected === true || evoState === "open";
        const header =
          "<div class='summary-strip'>" +
          "<span>Modo: <strong>" + esc(st.mode) + "</strong></span>" +
          "<span>Instância: <strong>" + esc(st.instance) + "</strong></span>" +
          "<span>Estado: <strong style='color:" + (isEvoConnected ? "var(--ok)" : "var(--warn)") + ";'>" + esc(evoState) + "</strong></span>" +
          "</div>";
        if (!list.length) {
          $("evoMsgsWrap").innerHTML = header + '<div class="empty">Nenhuma mensagem registrada ainda.</div>';
          return;
        }
        $("evoMsgsWrap").innerHTML =
          header +
          list.map((m) =>
            "<div class='msg-item'>" +
            "<div class='msg-head'>" +
            "<span class='tag " + (m.direction === "inbound" ? "warn" : "ok") + "'>" + esc(m.direction) + "</span>" +
            "<span class='mono' style='color:var(--text);'>" + esc(m.phone) + "</span>" +
            "<span class='mono'>" + esc(m.eventType) + "</span>" +
            "</div>" +
            "<div class='msg-body'>" + esc(String(m.messageText || "")) + "</div>" +
            "</div>"
          ).join("");
      } catch (err) { showToast(err.message, true); }
    }

    $("btnEvoNotify").addEventListener("click", async () => {
      try {
        const orderNumber = $("evoOrderNum").value.trim() || "${defaultOrderSample}";
        showToast("Notificando pedido #" + orderNumber + " via WhatsApp...");
        const res = await apiFetch("/_sidecar/evolution/notify-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderNumber, force: true }),
        });
        $("evoSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>Pedido</div><div class='kv-val'>#" + esc(orderNumber) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Destino</div><div class='kv-val'>" + esc(res.phone || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(res.sent ? "ENVIADO" : (res.reason || "OK")) + "</div></div>" +
          "</div>";
        $("evoOut").textContent = JSON.stringify(res, null, 2);
        $("evoJsonDetails").open = false;
        await loadEvoMessages();
      } catch (err) {
        $("evoSummary").innerHTML = "";
        $("evoOut").textContent = "Erro: " + err.message;
        $("evoJsonDetails").open = true;
      }
    });

    $("btnEvoSimIn").addEventListener("click", async () => {
      try {
        const text = $("evoSimText").value.trim() || "Qual o rastreio do pedido ${defaultOrderSample}?";
        showToast("Simulando webhook Evolution API (@lid)...");
        const res = await apiFetch("/_sidecar/evolution/sandbox/simulate-inbound", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, useLid: true }),
        });
        const r = res.result || {};
        $("evoSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>Resolução JID</div><div class='kv-val'>" + (r.resolvedFromLid ? "@lid → PN" : "direto") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Telefone</div><div class='kv-val'>" + esc(r.phone || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Auto-Reply</div><div class='kv-val'>" + (r.autoReplied ? "ENVIADA" : "N/A") + "</div></div>" +
          "</div>" +
          (r.replyText ? "<div class='reply-box'>" + esc(r.replyText) + "</div>" : "");
        $("evoOut").textContent = JSON.stringify(res, null, 2);
        $("evoJsonDetails").open = false;
        await loadEvoMessages();
        await refreshAll();
      } catch (err) {
        $("evoSummary").innerHTML = "";
        $("evoOut").textContent = "Erro: " + err.message;
        $("evoJsonDetails").open = true;
      }
    });
    $("btnEvoRefresh").addEventListener("click", loadEvoMessages);

    function classifyMcpTool(name) {
      if (name.startsWith("erp_agentes_chat_")) return "agentes.chat";
      if (name.startsWith("erp_openbot_")) return "OpenBot";
      if (name.startsWith("erp_pix_")) return "Pix Bacen";
      if (name.startsWith("erp_ca_")) return "Conta Azul";
      if (name.startsWith("erp_ml_")) return "ML";
      if (name.startsWith("erp_mp_")) return "MP";
      if (name.startsWith("erp_whatsapp_")) return "WhatsApp";
      if (name.startsWith("erp_rtc_")) return "RTC";
      return "Core";
    }

    function renderMcpTools() {
      const q = ($("mcpFilterInput").value || "").trim().toLowerCase();
      const filtered = q
        ? cachedMcpTools.filter((t) => (t.name + " " + (t.description || "")).toLowerCase().includes(q))
        : cachedMcpTools;
      $("mcpToolsMeta").textContent = filtered.length + " de " + cachedMcpTools.length + " ferramentas";
      if (!filtered.length) {
        $("mcpToolsWrap").innerHTML = "<div class='empty' style='padding:6px 0;'>Nenhuma ferramenta MCP corresponde ao filtro.</div>";
        return;
      }
      $("mcpToolsWrap").innerHTML =
        "<div class='tool-list'>" +
        filtered.map((t) =>
          "<div class='tool-chip'>" +
          "<div class='tool-chip-head'><span class='tool-chip-name'>" + esc(t.name) +
          "</span><span class='tool-chip-cat'>" + esc(classifyMcpTool(t.name)) + "</span></div>" +
          "<div class='tool-chip-desc'>" + esc(t.description || "") + "</div></div>"
        ).join("") + "</div>";
    }
    $("mcpFilterInput").addEventListener("input", renderMcpTools);

    async function loadMcpApprovals() {
      try {
        const [promptsRes, approvalsRes] = await Promise.all([
          apiFetch("/_sidecar/mcp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "prompts/list" }),
          }),
          apiFetch("/_sidecar/mcp/approvals?limit=25"),
        ]);
        const prompts = (promptsRes.result && promptsRes.result.prompts) || [];
        $("mcpPromptsWrap").innerHTML = prompts.length
          ? "<div class='tool-list'>" +
            prompts.map((p) =>
              "<div class='tool-chip'>" +
              "<div class='tool-chip-head'><span class='tool-chip-name'>" + esc(p.name) +
              "</span><span class='tool-chip-cat'>MCP Prompt</span></div>" +
              "<div class='tool-chip-desc'>" + esc(p.description || "") + "</div></div>"
            ).join("") + "</div>"
          : "<div class='empty' style='padding:4px 0;'>Nenhum prompt MCP registrado.</div>";

        const gate = approvalsRes.writeApprovalGate || {};
        $("mcpApprovalsMeta").textContent =
          "Gate: " + (gate.enabled ? "ATIVO (TTL " + (gate.ttlSec || 900) + "s · min R$ " + (gate.minBrl || 0) + ")" : "DESLIGADO (SIDECAR_MCP_REQUIRE_APPROVAL_FOR_WRITES=false)");
        const list = approvalsRes.approvals || [];
        if (!list.length) {
          $("mcpApprovalsWrap").innerHTML = "<div class='empty' style='padding:4px 0;'>Nenhuma solicitação de aprovação MCP pendente ou registrada.</div>";
          return;
        }
        $("mcpApprovalsWrap").innerHTML =
          "<div class='tool-list'>" +
          list.map((a) => {
            const actions = a.status === "pending"
              ? "<div class='cmd-strip' style='margin-top:6px;'>" +
                "<button class='primary small' type='button' onclick='decideMcpApproval(" + JSON.stringify(a.id) + ", true)'>Aprovar &amp; Executar</button>" +
                "<button class='ghost small' type='button' onclick='decideMcpApproval(" + JSON.stringify(a.id) + ", false)'>Rejeitar</button>" +
                "</div>"
              : "";
            return "<div class='tool-chip'>" +
              "<div class='tool-chip-head'><span class='tool-chip-name'>" + esc(a.toolName) + " · " + esc(a.id) +
              "</span><span class='tool-chip-cat'>" + esc(a.status) + "</span></div>" +
              "<div class='tool-chip-desc'>Tenant: <code>" + esc(a.tenantId) + "</code> · Digest: <code>" + esc((a.argsDigest || "").slice(0, 22)) + "…</code>" +
              (a.amountBrl !== null && a.amountBrl !== undefined ? " · R$ " + esc(a.amountBrl) : "") + "</div>" +
              actions + "</div>";
          }).join("") + "</div>";
      } catch (err) {
        $("mcpApprovalsWrap").innerHTML = "<div class='empty'>Erro ao carregar aprovações MCP: " + esc(err.message) + "</div>";
      }
    }
    window.decideMcpApproval = async function(id, approve) {
      try {
        const endpoint = "/_sidecar/mcp/approvals/" + encodeURIComponent(id) + (approve ? "/approve" : "/reject");
        await apiFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actor: "dashboard-ui" }),
        });
        showToast(approve ? "Ação MCP aprovada e executada." : "Ação MCP rejeitada.");
        await loadMcpApprovals();
      } catch (err) { showToast(err.message, true); }
    };
    $("btnLoadMcpApprovals").addEventListener("click", loadMcpApprovals);

    async function loadMcpTools() {
      try {
        const res = await apiFetch("/_sidecar/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        cachedMcpTools = (res.result && res.result.tools) || [];
        window.__mcpToolsLoaded = true;
        $("navMcpCount").textContent = String(cachedMcpTools.length);
        renderMcpTools();
        void loadMcpApprovals();
      } catch (err) {
        $("mcpToolsWrap").innerHTML = "<div class='empty'>Erro ao listar tools MCP: " + esc(err.message) + "</div>";
      }
    }
    $("btnLoadMcpTools").addEventListener("click", loadMcpTools);
    $("btnMcpTestCall").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/_sidecar/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "erp_bi_summary", arguments: {} } }),
        });
        $("mcpHttpSnippet").textContent = JSON.stringify(res, null, 2);
        showToast("JSON-RPC erp_bi_summary executado com sucesso.");
      } catch (err) { showToast(err.message, true); }
    });

    async function loadOpenBotPanel() {
      try {
        const [st, cfg, evs] = await Promise.all([
          apiFetch("/_sidecar/openbot/status"),
          apiFetch("/_sidecar/openbot/config"),
          apiFetch("/_sidecar/openbot/events?limit=25"),
        ]);
        const sum = st.deliveriesSummary || {};
        setNavCount("navOpenbotBadge", sum.total || 0);
        $("obStatusStrip").innerHTML =
          "<div class='kv-grid cols-4'>" +
          "<div class='kv-item'><div class='kv-label'>Modo</div><div class='kv-val'>" + esc(st.mode || "sandbox") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Assinatura</div><div class='kv-val'>" + esc(st.authMode || "hmac") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Auto-Forward</div><div class='kv-val'>" + (st.autoForward ? "ON" : "OFF") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Entregas</div><div class='kv-val'>" + esc(sum.total || 0) + " (" + esc(sum.failed || 0) + " falha)</div></div>" +
          "</div>";

        $("obMcpSnippet").textContent = JSON.stringify(
          { stdio: cfg.mcpStdio, http: cfg.mcpStreamableHttp },
          null,
          2
        );

        const recipes = (cfg.webhookRoutines && cfg.webhookRoutines.recipes) || [];
        $("obRecipesWrap").innerHTML = recipes.length
          ? "<div class='tool-list'>" +
            recipes.map((rc) =>
              "<div class='tool-chip'>" +
              "<div class='tool-chip-head'><span class='tool-chip-name'>" + esc(rc.eventType) +
              "</span><span class='tool-chip-cat'>" + esc(rc.title) + "</span></div>" +
              "<div class='tool-chip-desc'>" +
              (rc.filters || []).map((f) => "<code>" + esc(f.pointer) + " = " + esc(JSON.stringify(f.value)) + "</code>").join(" · ") +
              "</div></div>"
            ).join("") + "</div>"
          : "<div class='empty' style='padding:4px 0;'>Nenhuma receita disponível.</div>";

        const deliveries = evs.deliveries || [];
        if (!deliveries.length) {
          $("obDeliveriesWrap").innerHTML = '<div class="empty">Nenhuma entrega registrada ainda. Clique em <strong>Enviar Digest Operacional</strong> ou <strong>Disparar Evento</strong>.</div>';
        } else {
          $("obDeliveriesWrap").innerHTML =
            "<div class='table-wrap'><table><thead><tr><th class='mono'>Delivery ID</th><th class='mono'>Event Type</th><th class='num'>HTTP</th><th>Status</th><th>Ação</th></tr></thead><tbody>" +
            deliveries.map((d) => {
              const cls = d.status === "accepted" || d.status === "simulated" ? "ok" : (d.status === "duplicate" ? "accent" : "danger");
              const safeId = esc(d.deliveryId);
              return "<tr><td class='mono'>" + esc(d.deliveryId.slice(0, 22)) + "</td><td class='mono'>" + esc(d.eventType) +
                "</td><td class='num'>" + esc(d.httpStatus) + "</td><td><span class='tag " + cls + "'>" + esc(d.status) +
                "</span></td><td><button class='small' type='button' data-did='" + safeId + "' onclick='retryOpenBotDelivery(this.dataset.did)'>Reenviar</button></td></tr>";
            }).join("") + "</tbody></table></div>";
        }
      } catch (err) { showToast(err.message, true); }
    }

    window.retryOpenBotDelivery = async function(deliveryId) {
      try {
        showToast("Reenviando delivery " + deliveryId + " com mesmo ID e novo timestamp...");
        const res = await apiFetch("/_sidecar/openbot/deliveries/" + encodeURIComponent(deliveryId) + "/retry", {
          method: "POST",
        });
        $("obOut").textContent = JSON.stringify(res, null, 2);
        showToast("Retry concluído: " + res.status + " (HTTP " + res.httpStatus + ").");
        await loadOpenBotPanel();
      } catch (err) { showToast(err.message, true); }
    };

    $("btnObRefresh").addEventListener("click", loadOpenBotPanel);

    $("btnObSend").addEventListener("click", async () => {
      try {
        const type = $("obEventPreset").value;
        const deliveryId = $("obDeliveryId").value.trim() || undefined;
        showToast("Assinando e enviando " + type + " para OpenBot...");
        const res = await apiFetch("/_sidecar/openbot/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type,
            deliveryId,
            data: { provider: ACTIVE_PROVIDER, source: "erp-sidecar-ui", sampleOrder: "${defaultOrderSample}" },
          }),
        });
        $("obDispatchSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>Delivery ID</div><div class='kv-val'>" + esc(res.deliveryId.slice(0, 18)) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(res.status) + " (" + esc(res.httpStatus) + ")</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Assinatura</div><div class='kv-val'>" + esc(res.signaturePreview || "-") + "</div></div>" +
          "</div>";
        $("obOut").textContent = JSON.stringify(res, null, 2);
        $("obJsonDetails").open = false;
        showToast("Evento OpenBot processado: " + res.status + " (HTTP " + res.httpStatus + ").");
        await loadOpenBotPanel();
      } catch (err) {
        $("obDispatchSummary").innerHTML = "";
        $("obOut").textContent = "Erro: " + err.message;
        $("obJsonDetails").open = true;
        showToast(err.message, true);
      }
    });

    async function loadAgentesChatPanel() {
      try {
        const [st, cfg, evs] = await Promise.all([
          apiFetch("/_sidecar/agentes-chat/status"),
          apiFetch("/_sidecar/agentes-chat/config"),
          apiFetch("/_sidecar/agentes-chat/deliveries?limit=25"),
        ]);
        const sum = st.deliveriesSummary || {};
        setNavCount("navAgentesChatBadge", sum.total || 0);
        $("acStatusStrip").innerHTML =
          "<div class='kv-grid cols-4'>" +
          "<div class='kv-item'><div class='kv-label'>Modo</div><div class='kv-val'>" + esc(st.mode || "sandbox") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>HMAC</div><div class='kv-val'>" + (st.signed ? "X-Agentes-Signature" : "Token URL") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Group By</div><div class='kv-val'>" + esc(st.groupBy || "tenantId") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Entregas</div><div class='kv-val'>" + esc(sum.total || 0) + " (" + esc(sum.failed || 0) + " falha)</div></div>" +
          "</div>";

        const conn = cfg.customMcpConnector || {};
        $("acMcpSnippet").textContent = JSON.stringify(
          {
            name: conn.name,
            transport: conn.transport,
            url: conn.url,
            auth: conn.authOptions,
          },
          null,
          2
        );
        if (cfg.skillImport && cfg.skillImport.importUrl) {
          $("acSkillSnippet").textContent = cfg.skillImport.importUrl;
        }

        const recipes = (cfg.routineHooks && cfg.routineHooks.recipes) || [];
        $("acRecipesWrap").innerHTML = recipes.length
          ? "<div class='tool-list'>" +
            recipes.map((rc) =>
              "<div class='tool-chip'>" +
              "<div class='tool-chip-head'><span class='tool-chip-name'>" + esc(rc.eventType) +
              "</span><span class='tool-chip-cat'>" + esc(rc.title) + "</span></div>" +
              "<div class='tool-chip-desc'><code>groupBy: " + esc(rc.groupBy || "tenantId") + "</code> · " +
              esc(rc.suggestedPrompt || "") + "</div></div>"
            ).join("") + "</div>"
          : "<div class='empty' style='padding:4px 0;'>Nenhuma receita disponível.</div>";

        const deliveries = evs.deliveries || [];
        if (!deliveries.length) {
          $("acDeliveriesWrap").innerHTML = '<div class="empty">Nenhuma entrega registrada ainda. Clique em <strong>Enviar Digest Operacional</strong> ou <strong>Disparar Evento</strong>.</div>';
        } else {
          $("acDeliveriesWrap").innerHTML =
            "<div class='table-wrap'><table><thead><tr><th class='mono'>Idempotency-Key</th><th class='mono'>Evento</th><th class='mono'>Run ID</th><th>Status</th><th>Ação</th></tr></thead><tbody>" +
            deliveries.map((d) => {
              const cls = d.status === "accepted" || d.status === "simulated" ? "ok" : (d.status === "duplicate" ? "accent" : "danger");
              const safeKey = esc(d.idempotencyKey);
              return "<tr><td class='mono'>" + esc(d.idempotencyKey.slice(0, 20)) + "</td><td class='mono'>" + esc(d.eventType) +
                "</td><td class='mono'>" + esc(d.runId ? d.runId.slice(0, 18) : "-") + "</td><td><span class='tag " + cls + "'>" + esc(d.status) +
                "</span></td><td><button class='small' type='button' data-ikey='" + safeKey + "' onclick='retryAgentesChatDelivery(this.dataset.ikey)'>Reenviar</button></td></tr>";
            }).join("") + "</tbody></table></div>";
        }
      } catch (err) { showToast(err.message, true); }
    }

    window.retryAgentesChatDelivery = async function(idempotencyKey) {
      try {
        showToast("Reenviando entrega " + idempotencyKey + " preservando Idempotency-Key...");
        const res = await apiFetch("/_sidecar/agentes-chat/deliveries/" + encodeURIComponent(idempotencyKey) + "/retry", {
          method: "POST",
        });
        $("acOut").textContent = JSON.stringify(res, null, 2);
        showToast("Retry concluído: " + res.status + " (HTTP " + res.httpStatus + ").");
        await loadAgentesChatPanel();
      } catch (err) { showToast(err.message, true); }
    };

    $("btnAcRefresh").addEventListener("click", loadAgentesChatPanel);

    $("btnAcSend").addEventListener("click", async () => {
      try {
        const event = $("acEventPreset").value;
        const idempotencyKey = $("acIdempotencyKey").value.trim() || undefined;
        showToast("Enviando " + event + " para agentes.chat...");
        const res = await apiFetch("/_sidecar/agentes-chat/events", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event,
            idempotencyKey,
            data: { provider: ACTIVE_PROVIDER, source: "erp-sidecar-ui", sampleOrder: "${defaultOrderSample}" },
          }),
        });
        $("acDispatchSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>Idempotency-Key</div><div class='kv-val'>" + esc(res.idempotencyKey.slice(0, 18)) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(res.status) + " (" + esc(res.httpStatus) + ")</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Run ID</div><div class='kv-val'>" + esc(res.runId || "duplicate") + "</div></div>" +
          "</div>";
        $("acOut").textContent = JSON.stringify(res, null, 2);
        $("acJsonDetails").open = false;
        showToast("Evento agentes.chat processado: " + res.status + " (HTTP " + res.httpStatus + ").");
        await loadAgentesChatPanel();
      } catch (err) {
        $("acDispatchSummary").innerHTML = "";
        $("acOut").textContent = "Erro: " + err.message;
        $("acJsonDetails").open = true;
        showToast(err.message, true);
      }
    });

    $("btnAcDigest").addEventListener("click", async () => {
      try {
        showToast("Montando digest operacional zero-quota para agentes.chat...");
        const res = await apiFetch("/_sidecar/agentes-chat/digest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const d = res.delivery || {};
        const dig = res.digest || {};
        $("acDispatchSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>Evento</div><div class='kv-val'>" + esc(d.eventType || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Severidade</div><div class='kv-val'>" + esc(dig.severity || "-") + " · " + esc(dig.alertKind || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(d.status || "-") + " (" + esc(d.httpStatus || 0) + ")</div></div>" +
          "</div>";
        $("acOut").textContent = JSON.stringify(res, null, 2);
        $("acJsonDetails").open = false;
        showToast("Digest enviado ao agentes.chat (" + (dig.severity || "info") + ").");
        await loadAgentesChatPanel();
      } catch (err) {
        $("acDispatchSummary").innerHTML = "";
        $("acOut").textContent = "Erro: " + err.message;
        $("acJsonDetails").open = true;
        showToast(err.message, true);
      }
    });

    $("btnObDigest").addEventListener("click", async () => {
      try {
        showToast("Montando digest operacional zero-quota para OpenBot...");
        const res = await apiFetch("/_sidecar/openbot/dispatch-digest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const d = res.delivery || {};
        const dig = res.digest || {};
        $("obDispatchSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>Evento</div><div class='kv-val'>" + esc(d.eventType || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Severidade</div><div class='kv-val'>" + esc(dig.severity || "-") + " · " + esc(dig.alertKind || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(d.status || "-") + " (" + esc(d.httpStatus || 0) + ")</div></div>" +
          "</div>";
        $("obOut").textContent = JSON.stringify(res, null, 2);
        $("obJsonDetails").open = false;
        showToast("Digest enviado ao OpenBot (" + (dig.severity || "info") + ").");
        await loadOpenBotPanel();
      } catch (err) {
        $("obDispatchSummary").innerHTML = "";
        $("obOut").textContent = "Erro: " + err.message;
        $("obJsonDetails").open = true;
        showToast(err.message, true);
      }
    });

    async function loadAgentesChatPanel() {
      try {
        const [st, cfg, evs] = await Promise.all([
          apiFetch("/_sidecar/agentes-chat/status"),
          apiFetch("/_sidecar/agentes-chat/config"),
          apiFetch("/_sidecar/agentes-chat/deliveries?limit=25"),
        ]);
        const sum = st.deliveriesSummary || {};
        setNavCount("navAgentesChatBadge", sum.total || 0);
        $("acStatusStrip").innerHTML =
          "<div class='kv-grid cols-4'>" +
          "<div class='kv-item'><div class='kv-label'>Modo</div><div class='kv-val'>" + esc(st.mode || "sandbox") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>HMAC</div><div class='kv-val'>" + (st.signed ? "X-Agentes-Signature" : "Token URL") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Group By</div><div class='kv-val'>" + esc(st.groupBy || "tenantId") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Entregas</div><div class='kv-val'>" + esc(sum.total || 0) + " (" + esc(sum.failed || 0) + " falha)</div></div>" +
          "</div>";

        const conn = cfg.customMcpConnector || {};
        $("acMcpSnippet").textContent = JSON.stringify(
          {
            name: conn.name,
            transport: conn.transport,
            url: conn.url,
            auth: conn.authOptions,
          },
          null,
          2
        );
        if (cfg.skillImport && cfg.skillImport.importUrl) {
          $("acSkillSnippet").textContent = cfg.skillImport.importUrl;
        }

        const recipes = (cfg.routineHooks && cfg.routineHooks.recipes) || [];
        $("acRecipesWrap").innerHTML = recipes.length
          ? "<div class='tool-list'>" +
            recipes.map((rc) =>
              "<div class='tool-chip'>" +
              "<div class='tool-chip-head'><span class='tool-chip-name'>" + esc(rc.eventType) +
              "</span><span class='tool-chip-cat'>" + esc(rc.title) + "</span></div>" +
              "<div class='tool-chip-desc'><code>groupBy: " + esc(rc.groupBy || "tenantId") + "</code> · " +
              esc(rc.suggestedPrompt || "") + "</div></div>"
            ).join("") + "</div>"
          : "<div class='empty' style='padding:4px 0;'>Nenhuma receita disponível.</div>";

        const deliveries = evs.deliveries || [];
        if (!deliveries.length) {
          $("acDeliveriesWrap").innerHTML = '<div class="empty">Nenhuma entrega registrada ainda. Clique em <strong>Enviar Digest Operacional</strong> ou <strong>Disparar Evento</strong>.</div>';
        } else {
          $("acDeliveriesWrap").innerHTML =
            "<div class='table-wrap'><table><thead><tr><th class='mono'>Idempotency-Key</th><th class='mono'>Evento</th><th class='mono'>Run ID</th><th>Status</th><th>Ação</th></tr></thead><tbody>" +
            deliveries.map((d) => {
              const cls = d.status === "accepted" || d.status === "simulated" ? "ok" : (d.status === "duplicate" ? "accent" : "danger");
              const safeKey = esc(d.idempotencyKey);
              return "<tr><td class='mono'>" + esc(d.idempotencyKey.slice(0, 20)) + "</td><td class='mono'>" + esc(d.eventType) +
                "</td><td class='mono'>" + esc(d.runId ? d.runId.slice(0, 18) : "-") + "</td><td><span class='tag " + cls + "'>" + esc(d.status) +
                "</span></td><td><button class='small' type='button' data-ikey='" + safeKey + "' onclick='retryAgentesChatDelivery(this.dataset.ikey)'>Reenviar</button></td></tr>";
            }).join("") + "</tbody></table></div>";
        }
      } catch (err) { showToast(err.message, true); }
    }

    window.retryAgentesChatDelivery = async function(idempotencyKey) {
      try {
        showToast("Reenviando entrega " + idempotencyKey + " preservando Idempotency-Key...");
        const res = await apiFetch("/_sidecar/agentes-chat/deliveries/" + encodeURIComponent(idempotencyKey) + "/retry", {
          method: "POST",
        });
        $("acOut").textContent = JSON.stringify(res, null, 2);
        showToast("Retry concluído: " + res.status + " (HTTP " + res.httpStatus + ").");
        await loadAgentesChatPanel();
      } catch (err) { showToast(err.message, true); }
    };

    $("btnAcRefresh").addEventListener("click", loadAgentesChatPanel);

    $("btnAcSend").addEventListener("click", async () => {
      try {
        const event = $("acEventPreset").value;
        const idempotencyKey = $("acIdempotencyKey").value.trim() || undefined;
        showToast("Enviando " + event + " para agentes.chat...");
        const res = await apiFetch("/_sidecar/agentes-chat/events", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event,
            idempotencyKey,
            data: { provider: ACTIVE_PROVIDER, source: "erp-sidecar-ui", sampleOrder: "${defaultOrderSample}" },
          }),
        });
        $("acDispatchSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>Idempotency-Key</div><div class='kv-val'>" + esc(res.idempotencyKey.slice(0, 18)) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(res.status) + " (" + esc(res.httpStatus) + ")</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Run ID</div><div class='kv-val'>" + esc(res.runId || "duplicate") + "</div></div>" +
          "</div>";
        $("acOut").textContent = JSON.stringify(res, null, 2);
        $("acJsonDetails").open = false;
        showToast("Evento agentes.chat processado: " + res.status + " (HTTP " + res.httpStatus + ").");
        await loadAgentesChatPanel();
      } catch (err) {
        $("acDispatchSummary").innerHTML = "";
        $("acOut").textContent = "Erro: " + err.message;
        $("acJsonDetails").open = true;
        showToast(err.message, true);
      }
    });

    $("btnAcDigest").addEventListener("click", async () => {
      try {
        showToast("Montando digest operacional zero-quota para agentes.chat...");
        const res = await apiFetch("/_sidecar/agentes-chat/digest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const d = res.delivery || {};
        const dig = res.digest || {};
        $("acDispatchSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>Evento</div><div class='kv-val'>" + esc(d.eventType || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Severidade</div><div class='kv-val'>" + esc(dig.severity || "-") + " · " + esc(dig.alertKind || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(d.status || "-") + " (" + esc(d.httpStatus || 0) + ")</div></div>" +
          "</div>";
        $("acOut").textContent = JSON.stringify(res, null, 2);
        $("acJsonDetails").open = false;
        showToast("Digest enviado ao agentes.chat (" + (dig.severity || "info") + ").");
        await loadAgentesChatPanel();
      } catch (err) {
        $("acDispatchSummary").innerHTML = "";
        $("acOut").textContent = "Erro: " + err.message;
        $("acJsonDetails").open = true;
        showToast(err.message, true);
      }
    });

    async function loadPixPanel() {
      try {
        const [st, listRes, recRes, cobrRes] = await Promise.all([
          apiFetch("/_sidecar/pix/status"),
          apiFetch("/_sidecar/pix/charges?limit=25"),
          apiFetch("/_sidecar/pix/rec?limit=20"),
          apiFetch("/_sidecar/pix/cobr?limit=20"),
        ]);
        const charges = listRes.charges || [];
        const recs = recRes.recurrences || [];
        const cobrs = cobrRes.charges || [];
        setNavCount("navPixCount", charges.length + recs.length);
        $("pixStatusStrip").innerHTML =
          "<div class='summary-strip'>" +
          "<span>Spec: <strong>v" + esc(st.specVersion || "2.11.0") + "</strong></span>" +
          "<span>PSP: <strong>" + esc(st.psp || "generic-bacen") + "</strong> (" + esc(st.supportedPspsCount || 13) + " presets)</span>" +
          "<span>Modo: <strong>" + esc(st.mode || "sandbox") + "</strong></span>" +
          "<span>mTLS: <strong>" + (st.hasMtlsCertificate ? "ATIVO" : "sandbox") + "</strong></span>" +
          "<span>Pix Automático: <strong style='color:var(--ok);'>ON</strong></span>" +
          "<span>Split Tributário: <strong style='color:var(--ok);'>ON</strong></span>" +
          "</div>";

        if (!charges.length) {
          $("pixChargesWrap").innerHTML = '<div class="empty">Nenhuma cobrança Pix Bacen gerada ainda.</div>';
        } else {
          $("pixChargesWrap").innerHTML =
            "<div class='table-wrap'><table><thead><tr><th class='mono'>TXID</th><th>Tipo</th><th class='num'>Bruto</th><th class='num'>Split (CBS+IBS)</th><th class='num'>Líquido</th><th>Status</th><th>Ação</th></tr></thead><tbody>" +
            charges.map((ch) => {
              const split = Number(ch.cbsAmount || 0) + Number(ch.ibsAmount || 0);
              const cls = ch.status === "CONCLUIDA" || ch.status === "CONCLUIDA_POR_OUTRO_ARRANJO" ? "ok" : (ch.status === "ATIVA" ? "accent" : "warn");
              const safeTx = esc(ch.txid);
              const payBtn = st.mode === "sandbox" && ch.status === "ATIVA"
                ? "<button class='small primary' type='button' data-txid='" + safeTx + "' onclick='simulateSandboxPixPayment(this.dataset.txid)'>Simular Pago</button>"
                : "<span class='mono' style='color:var(--text-muted);'>" + esc(ch.endToEndId ? ch.endToEndId.slice(0, 12) + "…" : "-") + "</span>";
              return "<tr><td class='mono'>" + esc(ch.txid.slice(0, 16)) + "…</td><td class='mono'>" + esc(ch.kind) +
                "</td><td class='num'>" + esc(fmtMoney(ch.amount)) + "</td><td class='num'>" + esc(fmtMoney(split)) +
                "</td><td class='num'>" + esc(fmtMoney(ch.estimatedNetAmount)) +
                "</td><td><span class='tag " + cls + "'>" + esc(ch.status) + "</span></td><td>" + payBtn + "</td></tr>";
            }).join("") + "</tbody></table></div>";
        }

        if (!recs.length) {
          $("pixRecurrencesWrap").innerHTML = '<div class="empty">Nenhuma recorrência Pix Automático cadastrada ainda.</div>';
        } else {
          if (!$("pixCobRIdRec").value && recs[0] && recs[0].idRec) {
            $("pixCobRIdRec").value = recs[0].idRec;
          }
          $("pixRecurrencesWrap").innerHTML =
            "<div class='table-wrap'><table><thead><tr><th class='mono'>idRec</th><th>Contrato</th><th>Período</th><th>Retentativa</th><th class='num'>Valor</th><th>Status</th></tr></thead><tbody>" +
            recs.map((r) => {
              const cls = r.status === "APROVADA" ? "ok" : (r.status === "CRIADA" ? "accent" : "warn");
              const amt = r.fixedAmount != null ? fmtMoney(r.fixedAmount) : (r.minAmount != null ? "≥ " + fmtMoney(r.minAmount) : "Variável");
              return "<tr><td class='mono'>" + esc(r.idRec.slice(0, 18)) + "…</td><td>" + esc(r.contractId) +
                "</td><td class='mono'>" + esc(r.periodicidade) + "</td><td class='mono'>" + esc(r.retryPolicy) +
                "</td><td class='num'>" + esc(amt) + "</td><td><span class='tag " + cls + "'>" + esc(r.status) + "</span></td></tr>";
            }).join("") + "</tbody></table></div>";
        }

        if (!cobrs.length) {
          $("pixRecurringChargesWrap").innerHTML = "";
        } else {
          $("pixRecurringChargesWrap").innerHTML =
            "<div class='table-wrap' style='border-top:1px solid var(--border);'><table><thead><tr><th class='mono'>CobR TXID</th><th>Vencimento</th><th class='num'>Bruto</th><th class='num'>Líquido</th><th class='num'>Tentativas</th><th>Status</th></tr></thead><tbody>" +
            cobrs.map((rc) => {
              const cls = rc.status === "CONCLUIDA" ? "ok" : (rc.status === "ATIVA" ? "accent" : "warn");
              return "<tr><td class='mono'>" + esc(rc.txid.slice(0, 16)) + "…</td><td class='mono'>" + esc(rc.dueDate) +
                "</td><td class='num'>" + esc(fmtMoney(rc.amount)) + "</td><td class='num'>" + esc(fmtMoney(rc.estimatedNetAmount)) +
                "</td><td class='num'>" + esc(rc.attemptsCount || 0) + "</td><td><span class='tag " + cls + "'>" + esc(rc.status) + "</span></td></tr>";
            }).join("") + "</tbody></table></div>";
        }
      } catch (err) { showToast(err.message, true); }
    }

    window.simulateSandboxPixPayment = async function(txid) {
      try {
        showToast("Liquidando Pix " + txid.slice(0, 12) + "… no sandbox Bacen...");
        const res = await apiFetch("/_sidecar/pix/sandbox/simulate-payment", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txid }),
        });
        $("pixOut").textContent = JSON.stringify(res, null, 2);
        showToast("Pix liquidado! e2eId=" + res.endToEndId.slice(0, 16) + "… · Líquido R$ " + res.valorLiquido);
        await loadPixPanel();
      } catch (err) { showToast(err.message, true); }
    };

    $("btnPixRefresh").addEventListener("click", loadPixPanel);
    $("btnPixAutoRefresh").addEventListener("click", loadPixPanel);

    $("btnPixMedCheck").addEventListener("click", async () => {
      try {
        showToast("Consultando Pix com finalidadeMED=true...");
        const res = await apiFetch("/_sidecar/pix/received?finalidadeMED=true&limit=25");
        $("pixAutoOut").textContent = JSON.stringify(res, null, 2);
        $("pixAutoJsonDetails").open = true;
        showToast("Consulta MED concluída: " + (res.pix ? res.pix.length : 0) + " registro(s).");
      } catch (err) { showToast(err.message, true); }
    });

    $("btnPixRecCreate").addEventListener("click", async () => {
      try {
        const contrato = $("pixRecContract").value.trim() || "ASSINATURA-ERP-01";
        const periodicidade = $("pixRecPeriod").value;
        const politicaRetentativa = $("pixRecRetry").value;
        const valorRec = Number($("pixRecAmount").value || 199.9);
        const convenio = $("pixRecConvenio").value.trim() || undefined;
        const nome = $("pixDebtorName").value.trim() || "Empresa Exemplo Ltda";
        const docRaw = $("pixDebtorDoc").value.trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
        const devedor = docRaw.length === 11 ? { nome, cpf: docRaw } : { nome, cnpj: docRaw || "12ABC345000199" };
        const startDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

        showToast("Criando recorrência Pix Automático (/rec)...");
        const res = await apiFetch("/_sidecar/pix/rec", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            vinculo: { contrato, objeto: "Assinatura mensal ERP", devedor },
            calendario: { dataInicial: startDate, periodicidade },
            valor: { valorRec },
            ...(convenio ? { recebedor: { convenio } } : {}),
            politicaRetentativa,
          }),
        });
        $("pixCobRIdRec").value = res.idRec || "";
        $("pixAutoOut").textContent = JSON.stringify(res, null, 2);
        $("pixAutoJsonDetails").open = true;
        showToast("Recorrência criada: " + (res.idRec || "").slice(0, 18) + "…");
        await loadPixPanel();
      } catch (err) {
        $("pixAutoOut").textContent = "Erro: " + err.message;
        $("pixAutoJsonDetails").open = true;
        showToast(err.message, true);
      }
    });

    $("btnPixCobRSchedule").addEventListener("click", async () => {
      try {
        const idRec = $("pixCobRIdRec").value.trim();
        if (!idRec) {
          showToast("Crie ou informe um idRec antes de agendar /cobr.", true);
          return;
        }
        const valor = Number($("pixRecAmount").value || 199.9);
        const dueDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
        const autoTaxSplit = $("pixAutoTaxSplit").checked;
        showToast("Agendando cobrança recorrente (/cobr)...");
        const res = await apiFetch("/_sidecar/pix/cobr", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            idRec,
            valor,
            dataDeVencimento: dueDate,
            ajusteDiaUtil: true,
            recebedor: { agencia: "0001", conta: "12345678", tipoConta: "CORRENTE" },
            autoTaxSplit,
          }),
        });
        $("pixAutoOut").textContent = JSON.stringify(res, null, 2);
        $("pixAutoJsonDetails").open = true;
        showToast("Cobrança recorrente agendada (txid " + (res.txid || "").slice(0, 14) + "…).");
        await loadPixPanel();
      } catch (err) {
        $("pixAutoOut").textContent = "Erro: " + err.message;
        $("pixAutoJsonDetails").open = true;
        showToast(err.message, true);
      }
    });

    $("btnPixCreate").addEventListener("click", async () => {
      try {
        const kind = $("pixKind").value;
        const valor = Number($("pixValor").value || 100);
        const orderNumber = $("pixOrderNum").value.trim() || undefined;
        const nome = $("pixDebtorName").value.trim() || "Cliente Exemplo";
        const docRaw = $("pixDebtorDoc").value.trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
        const autoTaxSplit = $("pixAutoTaxSplit").checked;
        const devedor = docRaw.length === 11 ? { nome, cpf: docRaw } : { nome, cnpj: docRaw || "12ABC345000199" };

        const endpoint = kind === "cobv" ? "/_sidecar/pix/cobv" : "/_sidecar/pix/cob";
        const dueDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
        const payload = kind === "cobv"
          ? { valor, orderNumber, dataDeVencimento: dueDate, devedor, autoTaxSplit }
          : { valor, orderNumber, devedor, autoTaxSplit };

        showToast("Emitindo cobrança Pix Bacen (" + kind + ")...");
        const res = await apiFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const brCode = res.pixCopiaECola || "";
        const ch = res.charge || {};
        $("pixCreateSummary").innerHTML =
          "<div class='kv-grid cols-3'>" +
          "<div class='kv-item'><div class='kv-label'>Valor Bruto</div><div class='kv-val'>" + esc(fmtMoney(ch.amount || valor)) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Split (CBS + IBS)</div><div class='kv-val'>" + esc(fmtMoney(Number(ch.cbsAmount || 0) + Number(ch.ibsAmount || 0))) + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Líquido Estimado</div><div class='kv-val'>" + esc(fmtMoney(ch.estimatedNetAmount || valor)) + "</div></div>" +
          "</div>" +
          (brCode ? "<div class='reply-box' style='display:flex;align-items:center;justify-content:space-between;gap:8px;'><span style='overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>" + esc(brCode) + "</span><button class='small copy-mini' type='button' onclick='copyText(" + JSON.stringify(brCode) + ", this)'>Copiar BR Code</button></div>" : "");
        $("pixOut").textContent = JSON.stringify(res, null, 2);
        $("pixJsonDetails").open = false;
        showToast("Cobrança Pix emitida (txid " + res.txid.slice(0, 14) + "…).");
        await loadPixPanel();
      } catch (err) {
        $("pixCreateSummary").innerHTML = "";
        $("pixOut").textContent = "Erro: " + err.message;
        $("pixJsonDetails").open = true;
        showToast(err.message, true);
      }
    });

    refreshAll();
    setInterval(() => {
      if ($("autoRefresh").checked) refreshAll();
    }, 5000);
  </script>
</body>
</html>`;
}
