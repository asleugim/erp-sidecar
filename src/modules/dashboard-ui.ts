import type { ErpProviderId } from "../config.js";

export interface DashboardUiOptions {
  provider: ErpProviderId;
  mode: "sandbox" | "live";
  storageDriver: "sqlite" | "postgres";
  requiresAdminKey: boolean;
}

/**
 * Renders a zero-dependency, self-contained developer observability, BI & RTC console
 * served at GET /_sidecar/ui. Works offline/in Docker with no external CDN calls.
 */
export function renderDashboardHtml(options: DashboardUiOptions): string {
  const providerLabel = options.provider;
  const modeLabel = options.mode;
  const driverLabel = options.storageDriver === "postgres" ? "postgresql" : "sqlite";

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ERP Sidecar — Observabilidade, BI, DLQ &amp; MCP</title>
  <style>
    :root {
      --bg: #09090b;
      --rail: #0d0d10;
      --surface: #111114;
      --surface-subtle: #16161a;
      --surface-hover: #1c1c21;
      --border: #222228;
      --border-strong: #32323c;
      --text: #f4f4f5;
      --text-secondary: #a1a1aa;
      --text-muted: #71717a;
      --btn-primary-bg: #f4f4f5;
      --btn-primary-fg: #09090b;
      --btn-primary-hover: #e4e4e7;
      --ok: #22c55e;
      --ok-soft: rgba(34, 197, 94, 0.1);
      --warn: #eab308;
      --warn-soft: rgba(234, 179, 8, 0.1);
      --danger: #ef4444;
      --danger-soft: rgba(239, 68, 68, 0.1);
      --info: #a1a1aa;
      --code-bg: #0a0a0c;
      --radius: 6px;
      --mono: ui-monospace, "JetBrains Mono", "Cascadia Code", SFMono-Regular, Menlo, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    }

    html[data-theme="light"] {
      --bg: #fafafa;
      --rail: #f4f4f5;
      --surface: #ffffff;
      --surface-subtle: #f8f8fa;
      --surface-hover: #f1f1f4;
      --border: #e4e4e7;
      --border-strong: #d4d4d8;
      --text: #18181b;
      --text-secondary: #52525b;
      --text-muted: #71717a;
      --btn-primary-bg: #18181b;
      --btn-primary-fg: #fafafa;
      --btn-primary-hover: #27272a;
      --ok: #15803d;
      --ok-soft: rgba(21, 128, 61, 0.08);
      --warn: #a16207;
      --warn-soft: rgba(161, 98, 7, 0.09);
      --danger: #dc2626;
      --danger-soft: rgba(220, 38, 38, 0.08);
      --info: #52525b;
      --code-bg: #f4f4f5;
    }

    *, *::before, *::after { box-sizing: border-box; }

    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      font-size: 13px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    /* App Shell */
    .shell {
      display: grid;
      grid-template-columns: 236px 1fr;
      min-height: 100vh;
    }

    /* Sidebar */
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
      padding: 14px 16px;
      border-bottom: 1px solid var(--border);
    }

    .brand-mark {
      width: 24px;
      height: 24px;
      border-radius: 5px;
      background: var(--text);
      color: var(--bg);
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .brand-meta {
      min-width: 0;
      flex: 1;
    }

    .brand-meta h1 {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: -0.015em;
      line-height: 1.2;
    }

    .brand-sub {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-muted);
      margin-top: 2px;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .env-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 16px;
      border-bottom: 1px solid var(--border);
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-secondary);
      background: var(--surface);
    }

    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-family: var(--mono);
      font-size: 11px;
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

    nav.side-nav {
      padding: 10px 8px;
      flex: 1;
    }

    .nav-group {
      margin-bottom: 14px;
    }

    .nav-group-label {
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-muted);
      padding: 4px 10px 6px;
    }

    .tab-btn {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 7px 10px;
      margin-bottom: 2px;
      border: 1px solid transparent;
      border-radius: var(--radius);
      background: transparent;
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      transition: background 0.12s, color 0.12s, border-color 0.12s;
    }

    .tab-btn svg {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
      opacity: 0.72;
    }

    .tab-btn:hover {
      background: var(--surface-hover);
      color: var(--text);
    }

    .tab-btn.active {
      background: var(--surface);
      border-color: var(--border);
      color: var(--text);
      font-weight: 600;
    }

    .tab-btn.active svg {
      opacity: 1;
    }

    .nav-count {
      margin-left: auto;
      font-family: var(--mono);
      font-size: 10.5px;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--surface-subtle);
      border: 1px solid var(--border);
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
    }
    .nav-count.warn { color: var(--warn); border-color: rgba(234, 179, 8, 0.35); background: var(--warn-soft); }
    .nav-count.danger { color: var(--danger); border-color: rgba(239, 68, 68, 0.35); background: var(--danger-soft); }
    .nav-count.empty-zero { display: none; }

    .sidebar-foot {
      border-top: 1px solid var(--border);
      padding: 12px;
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
      font-size: 10.5px;
      font-weight: 500;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    .sidebar-toggles {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 4px;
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
      accent-color: var(--text);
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
      gap: 8px;
      font-size: 13px;
      min-width: 0;
    }

    .crumb-root {
      color: var(--text-muted);
      font-family: var(--mono);
      font-size: 12px;
    }

    .crumb-sep {
      color: var(--border-strong);
    }

    .crumb-current {
      font-weight: 600;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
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

    /* Inputs & Buttons */
    input, select, button {
      font-family: inherit;
      font-size: 12.5px;
      border-radius: var(--radius);
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      padding: 6px 10px;
      line-height: 1.3;
    }

    input:focus, select:focus {
      outline: none;
      border-color: var(--border-strong);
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
      transition: background 0.12s, border-color 0.12s, opacity 0.12s;
    }

    button:hover {
      background: var(--surface-hover);
      border-color: var(--border-strong);
    }

    button:active { opacity: 0.85; }

    button.primary {
      background: var(--btn-primary-bg);
      color: var(--btn-primary-fg);
      border-color: transparent;
      font-weight: 600;
    }

    button.primary:hover {
      background: var(--btn-primary-hover);
      border-color: transparent;
    }

    button.ghost {
      background: transparent;
      border-color: transparent;
      color: var(--text-secondary);
      padding: 5px 8px;
    }

    button.ghost:hover {
      background: var(--surface-hover);
      color: var(--text);
      border-color: transparent;
    }

    button.small {
      padding: 4px 8px;
      font-size: 11.5px;
    }

    /* Content */
    main.content {
      padding: 18px 22px 28px;
      max-width: 1360px;
      width: 100%;
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    .auth-banner {
      display: none;
      padding: 10px 14px;
      border-radius: var(--radius);
      border: 1px solid rgba(234, 179, 8, 0.35);
      background: var(--warn-soft);
      color: var(--warn);
      font-size: 12.5px;
    }

    /* Unified Telemetry Strip (4 connected cells instead of floating cards) */
    .telemetry-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
    }

    .metric-cell {
      padding: 13px 16px;
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 5px;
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
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.025em;
      font-variant-numeric: tabular-nums;
      color: var(--text);
      line-height: 1.2;
    }

    .metric-sub {
      margin-top: auto;
      font-size: 11.5px;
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

    /* Panels & Surface Boxes */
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
      grid-template-columns: 1.15fr 0.85fr;
      gap: 14px;
      align-items: start;
    }

    .box {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
      min-width: 0;
    }

    .box-header {
      padding: 11px 15px;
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
      font-size: 11px;
      color: var(--text-muted);
      font-weight: 400;
    }

    .box-body {
      padding: 14px 15px;
    }

    .box-body.flush {
      padding: 0;
    }

    /* Tables */
    .table-wrap {
      overflow-x: auto;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
      font-variant-numeric: tabular-nums;
    }

    th, td {
      text-align: left;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }

    tbody tr:last-child td { border-bottom: none; }
    tbody tr:hover { background: var(--surface-hover); }

    th {
      font-size: 10.5px;
      font-weight: 500;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      background: var(--surface);
      white-space: nowrap;
    }

    .mono { font-family: var(--mono); }
    td.mono, td.num { white-space: nowrap; }
    .num { text-align: right; font-family: var(--mono); }

    /* Compact Status Badges (Square-ish, flat, zero neon pill glow) */
    .tag {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 7px;
      border-radius: 4px;
      font-family: var(--mono);
      font-size: 11px;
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
    .tag.ok { color: var(--ok); background: var(--ok-soft); border-color: rgba(34, 197, 94, 0.25); }
    .tag.warn { color: var(--warn); background: var(--warn-soft); border-color: rgba(234, 179, 8, 0.28); }
    .tag.danger { color: var(--danger); background: var(--danger-soft); border-color: rgba(239, 68, 68, 0.28); }

    .summary-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      padding: 9px 14px;
      border-bottom: 1px solid var(--border);
      font-size: 12px;
      color: var(--text-secondary);
      background: var(--surface);
    }

    .summary-strip strong {
      color: var(--text);
      font-family: var(--mono);
      font-weight: 600;
    }

    .form-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
      margin-bottom: 12px;
    }
    .form-row:last-child { margin-bottom: 0; }

    .empty {
      color: var(--text-muted);
      font-size: 12.5px;
      padding: 20px 15px;
    }

    /* Structured Result Cards (RTC / Evolution / PIX) */
    .kv-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
      gap: 8px;
      margin-bottom: 10px;
    }
    .kv-grid.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .kv-grid.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }

    .msg-item {
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
    }
    .msg-item:last-child { border-bottom: none; }
    .msg-item:hover { background: var(--surface-hover); }
    .msg-head {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 5px;
      font-size: 11.5px;
      color: var(--text-muted);
    }
    .msg-body {
      font-size: 12.5px;
      color: var(--text);
      line-height: 1.45;
      word-break: break-word;
    }

    .kv-item {
      padding: 9px 11px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface-subtle);
    }

    .kv-label {
      font-size: 10.5px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    .kv-val {
      font-family: var(--mono);
      font-size: 14px;
      font-weight: 600;
      color: var(--text);
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }

    .reply-box {
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-left: 2px solid var(--ok);
      border-radius: var(--radius);
      background: var(--code-bg);
      font-family: var(--mono);
      font-size: 12px;
      color: var(--text);
      margin-bottom: 10px;
    }

    .question-item {
      padding: 12px 15px;
      border-bottom: 1px solid var(--border);
    }
    .question-item:last-child { border-bottom: none; }
    .question-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11.5px;
      color: var(--text-muted);
      margin-bottom: 6px;
    }
    .question-text {
      font-size: 13px;
      color: var(--text);
      margin-bottom: 10px;
    }

    details.raw-json {
      margin-top: 8px;
    }
    details.raw-json summary {
      cursor: pointer;
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-muted);
      user-select: none;
      padding: 4px 0;
    }
    details.raw-json summary:hover { color: var(--text-secondary); }

    pre {
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 11px 13px;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: var(--mono);
      font-size: 11.5px;
      line-height: 1.5;
      color: var(--text-secondary);
      margin: 6px 0 0;
      max-height: 300px;
    }

    .code-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 6px;
      font-size: 12px;
      color: var(--text-secondary);
    }

    .tool-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
      gap: 8px;
      margin-top: 10px;
    }

    .tool-chip {
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface-subtle);
    }

    .tool-chip-name {
      font-family: var(--mono);
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text);
    }

    .tool-chip-desc {
      font-size: 11px;
      color: var(--text-muted);
      margin-top: 3px;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    /* Status Bar & Footer */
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
      z-index: 50;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    }
    .statusbar.visible { display: inline-flex; }
    .statusbar.error { border-color: rgba(239, 68, 68, 0.5); color: var(--danger); }

    footer.legal {
      margin-top: auto;
      padding: 14px 22px 18px;
      border-top: 1px solid var(--border);
      font-size: 11px;
      color: var(--text-muted);
      line-height: 1.6;
    }
    footer.legal a {
      color: var(--text-secondary);
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    footer.legal a:hover { color: var(--text); }
    footer.legal code {
      font-family: var(--mono);
      font-size: 10.5px;
    }

    @media (max-width: 1040px) {
      .telemetry-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .metric-cell:nth-child(2) { border-right: none; }
      .metric-cell:nth-child(1), .metric-cell:nth-child(2) { border-bottom: 1px solid var(--border); }
      .split, .split-wide { grid-template-columns: 1fr; }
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
          <h1>ERP Sidecar</h1>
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

      <nav class="side-nav" aria-label="Navegação principal">
        <div class="nav-group">
          <div class="nav-group-label">Observabilidade</div>
          <button class="tab-btn active" data-tab="bi" data-title="Visão Geral &amp; BI Local">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 13h12M4 10V7m4 3V4m4 6V6"/></svg>
            <span>BI &amp; Estoque</span>
            <span class="nav-count warn empty-zero" id="navLowStockCount">0</span>
          </button>
          <button class="tab-btn" data-tab="webhooks" data-title="Webhooks &amp; Dead-Letter Queue">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="4" cy="11" r="2"/><circle cx="12" cy="11" r="2"/><circle cx="8" cy="4" r="2"/><path d="M5.2 9.3L7 6M10.8 9.3L9 6"/></svg>
            <span>Webhooks &amp; DLQ</span>
            <span class="nav-count danger empty-zero" id="navDlqCount">0</span>
          </button>
        </div>

        <div class="nav-group">
          <div class="nav-group-label">Canais &amp; Operações</div>
          <button class="tab-btn" data-tab="ml" data-title="Mercado Livre — Stock Drift &amp; Q&amp;A">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 5.5L8 2.5l5.5 3v5L8 13.5l-5.5-3v-5z"/><path d="M2.5 5.5L8 8.5l5.5-3M8 8.5v5"/></svg>
            <span>Mercado Livre</span>
            <span class="nav-count danger empty-zero" id="navMlDriftCount">0</span>
          </button>
          <button class="tab-btn" data-tab="mp" data-title="Mercado Pago &amp; Conciliação PIX">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3.5" width="12" height="9" rx="1.5"/><path d="M2 6.5h12M5 9.5h3"/></svg>
            <span>Mercado Pago</span>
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
            <span class="nav-count" id="navMcpCount">23</span>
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
          <button id="themeToggle" class="ghost small" type="button" title="Alternar tema claro/escuro">Tema claro</button>
        </div>
      </div>
    </aside>

    <div class="workspace">
      <header class="topbar">
        <div class="crumb">
          <span class="crumb-root">/${options.provider}</span>
          <span class="crumb-sep">/</span>
          <span class="crumb-current" id="crumbTitle">Visão Geral &amp; BI Local</span>
        </div>

        <div class="cmd-strip">
          <button id="btnSync" class="primary small">Sync SQL/BI</button>
          <button id="btnHomologate" class="small">Homologar (5 passos)</button>
          <button id="btnRefreshOauth" class="small">Refresh OAuth2</button>
          ${
            options.mode === "sandbox"
              ? `<button id="btnSimWebhook" class="small">Simular Webhook</button>`
              : ""
          }
          <span class="v-divider" aria-hidden="true"></span>
          <button id="refreshBtn" class="ghost small" title="Atualizar (tecla R)">Atualizar</button>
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
              <span class="metric-tag" id="rpsLabel">2.5 req/s</span>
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

        <!-- TAB: BI -->
        <section id="tab-bi" class="panel active">
          <div class="split">
            <div class="box">
              <div class="box-header">
                <div class="box-title">Vendas Diárias <span class="box-subtitle">vw_sales_daily</span></div>
              </div>
              <div class="box-body flush">
                <div id="salesTableWrap" class="empty">Carregando...</div>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Estoque Baixo <span class="box-subtitle">&lt;= 10 un.</span></div>
              </div>
              <div class="box-body flush">
                <div id="lowStockTableWrap" class="empty">Carregando...</div>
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
                  <button id="btnMlSync" class="primary small">Sincronizar ML</button>
                  <button id="btnMlSyncStock" class="small">ERP → ML</button>
                  <button id="btnMlRefresh" class="ghost small">Atualizar</button>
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
                  <button id="btnMpSync" class="primary small">Sincronizar MP</button>
                  <button id="btnMpRecon" class="ghost small">Atualizar</button>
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
                  <input id="mpPixOrder" placeholder="Nº Pedido (external_reference)" style="flex:1;min-width:130px;" />
                  <input id="mpPixAmount" type="number" step="0.01" placeholder="Valor R$" style="width:105px;" />
                </div>
                <div class="form-row">
                  <input id="mpPixEmail" placeholder="E-mail do pagador" style="flex:1;" />
                  <button id="btnMpPix" class="primary">Gerar PIX</button>
                </div>
                <div id="mpPixSummary"></div>
                <details class="raw-json" open>
                  <summary>Resposta JSON</summary>
                  <pre id="mpPixOut">Preencha valor e e-mail do pagador para gerar um PIX vinculado ao pedido.</pre>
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
                <button id="btnEvoRefresh" class="ghost small">Atualizar</button>
              </div>
              <div class="box-body">
                <div class="form-row">
                  <input id="evoOrderNum" placeholder="Nº Pedido (ex: 10042)" style="flex:1;" />
                  <button id="btnEvoNotify" class="primary">Notificar Pedido</button>
                </div>
                <div class="form-row">
                  <input id="evoSimText" placeholder="Simular msg cliente (ex: pedido 10042)" style="flex:1;" />
                  <button id="btnEvoSimIn">Simular Webhook @lid</button>
                </div>
                <div id="evoSummary"></div>
                <details class="raw-json" id="evoJsonDetails" open>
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
                <button id="btnRtcAudit" class="primary small">Auditar NCMs</button>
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
                <div class="form-row">
                  <input id="rtcOrderNum" placeholder="Nº Pedido (ex: 10042)" style="width:155px;" />
                  <select id="rtcRegime">
                    <option value="regime-regular">Regime Regular</option>
                    <option value="simples-nacional">Simples Nacional</option>
                  </select>
                  <select id="rtcYear">
                    <option value="2026-12-20T10:00:00-03:00">2026 (Transição)</option>
                    <option value="2027-03-10T10:00:00-03:00">2027 (Nominais)</option>
                  </select>
                  <button id="btnRtcSim" class="primary">Simular IBS/CBS</button>
                </div>
                <div id="rtcSimSummary"></div>
                <details class="raw-json" id="rtcJsonDetails" open>
                  <summary>Payload JSON completo</summary>
                  <pre id="rtcSimOut">Informe um pedido sincronizado (ou deixe vazio para simular NCM 85167100) e clique em "Simular IBS/CBS".</pre>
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
                  <input id="orderNumero" placeholder="Nº Pedido (ex: 10042)" style="flex:1;" />
                  <input id="orderDoc" placeholder="CPF/CNPJ (opcional)" style="flex:1;" />
                  <button id="btnOrderLookup" class="primary">Consultar</button>
                </div>
                <pre id="orderLookupOut">Informe um número de pedido ou CPF/CNPJ para testar (0 chamadas upstream).</pre>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">Consulta de Estoque &amp; Preço <span class="box-subtitle">espelho SQL local</span></div>
              </div>
              <div class="box-body">
                <div class="form-row">
                  <input id="stockQuery" placeholder="SKU ou nome (ex: cafeteira)" style="flex:1;" />
                  <button id="btnStockLookup" class="primary">Buscar</button>
                </div>
                <pre id="stockLookupOut">Digite um nome ou SKU para consultar o espelho local.</pre>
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
                <div class="box-title">MCP Nativo via stdio <span class="box-subtitle">Claude / Cursor / Antigravity</span></div>
                <button class="ghost small" type="button" onclick="copyPre('mcpStdioSnippet', this)">Copiar</button>
              </div>
              <div class="box-body">
                <div class="code-head">Adicione ao arquivo de configuração MCP do seu cliente:</div>
                <pre id="mcpStdioSnippet">{
  "mcpServers": {
    "erp-sidecar": {
      "command": "npx",
      "args": ["-y", "erp-sidecar", "mcp", "--mode", "${options.mode}"]
    }
  }
}</pre>
              </div>
            </div>

            <div class="box">
              <div class="box-header">
                <div class="box-title">MCP Streamable HTTP &amp; Prometheus</div>
                <button class="ghost small" type="button" onclick="copyPre('mcpHttpSnippet', this)">Copiar</button>
              </div>
              <div class="box-body">
                <div class="code-head">
                  <span>Endpoint JSON-RPC 2.0 ativo:</span>
                  <a href="/_sidecar/metrics?format=prometheus" target="_blank" rel="noreferrer" class="mono" style="color:var(--text-secondary);font-size:11px;">/_sidecar/metrics?format=prometheus ↗</a>
                </div>
                <pre id="mcpHttpSnippet">POST /_sidecar/mcp
Content-Type: application/json

{"jsonrpc":"2.0","id":1,"method":"tools/list"}</pre>
              </div>
            </div>
          </div>

          <div class="box">
            <div class="box-header">
              <div class="box-title">Ferramentas MCP Registradas <span class="box-subtitle" id="mcpToolsMeta">POST /_sidecar/mcp</span></div>
              <button id="btnLoadMcpTools" class="small" type="button">Inspecionar tools/list</button>
            </div>
            <div class="box-body">
              <div id="mcpToolsWrap" class="empty" style="padding:4px 0;">Clique em "Inspecionar tools/list" para consultar ao vivo as ferramentas MCP expostas por este servidor.</div>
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
        Integrações opcionais via HTTP com <a href="https://docs.evolutionfoundation.com.br/" target="_blank" rel="noreferrer">Evolution API</a> (Apache 2.0) e APIs MIT da <a href="https://github.com/ReceitaFederal" target="_blank" rel="noreferrer">Receita Federal do Brasil</a>. Sem vínculo oficial ou direitos sobre marcas de terceiros.
      </footer>
    </div>
  </div>

  <div id="toast" class="statusbar" role="status" aria-live="polite"></div>

  <script>
    const $ = (id) => document.getElementById(id);
    const keyInput = $("adminKeyInput");
    const tenantInput = $("tenantInput");
    const toastEl = $("toast");
    let toastTimer = null;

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
      toastTimer = setTimeout(() => { toastEl.classList.remove("visible"); }, 4500);
    }

    window.copyPre = async function(preId, btn) {
      try {
        const text = $(preId).textContent || "";
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = "Copiado";
        setTimeout(() => { btn.textContent = orig; }, 1400);
      } catch {
        showToast("Não foi possível copiar para a área de transferência.", true);
      }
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
        const [metrics, bi, lowStock, dlq, events, oauth] = await Promise.all([
          apiFetch("/_sidecar/metrics"),
          apiFetch("/_sidecar/bi/summary"),
          apiFetch("/_sidecar/bi/low-stock?threshold=10"),
          apiFetch("/_sidecar/webhooks/dlq"),
          apiFetch("/_sidecar/webhooks/events?limit=20"),
          apiFetch("/_sidecar/oauth/status"),
        ]);

        const rl = metrics.tenantRateLimit || {};
        const used = Number(rl.dailyUsed || 0);
        const limit = Number(rl.dailyLimit || 120000);
        const pct = Math.min(100, (used / Math.max(limit, 1)) * 100);
        $("kpiQuota").textContent = used.toLocaleString("pt-BR") + " / " + limit.toLocaleString("pt-BR");
        const bar = $("quotaBar");
        bar.style.width = pct.toFixed(2) + "%";
        bar.style.background = pct > 85 ? "var(--danger)" : pct > 60 ? "var(--warn)" : "var(--ok)";
        $("rpsLabel").textContent = (rl.rpsLimit || 2.5) + " req/s";
        $("kpiQueue").textContent = "Fila: " + (rl.queueDepth || 0) + " · Erros janela: " + (rl.recentErrorsInWindow || 0);

        $("cbText").textContent = rl.circuitOpen ? "circuit: open" : "circuit: ok";
        $("cbDot").className = rl.circuitOpen ? "dot danger" : "dot ok";

        const c = metrics.counters || {};
        $("kpiCacheRate").textContent = ((metrics.cacheHitRate || 0) * 100).toFixed(1) + "%";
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

        renderSalesTable(bi.recentDailySales || []);
        renderLowStockTable(lowStock.items || []);
        renderDlqTable(dlq.items || []);
        renderEventsTable(events.events || []);
      } catch (err) {
        showToast(err.message, true);
      }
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
        $("lowStockTableWrap").innerHTML = '<div class="empty">Nenhum produto abaixo do limite de estoque.</div>';
        return;
      }
      $("lowStockTableWrap").innerHTML =
        "<div class='table-wrap'><table><thead><tr><th>SKU</th><th>Produto</th><th class='num'>Preço</th><th class='num'>Saldo</th></tr></thead><tbody>" +
        items.map((p) =>
          "<tr><td class='mono'>" + esc(p.codigo) + "</td><td>" + esc(p.nome) +
          "</td><td class='num'>" + esc(fmtMoney(p.preco)) + "</td><td class='num'><span class='tag " +
          (Number(p.estoque_saldo) <= 2 ? "danger" : "warn") + "'>" + esc(p.estoque_saldo) + " un.</span></td></tr>"
        ).join("") + "</tbody></table></div>";
    }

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
      } catch (err) {
        showToast(err.message, true);
      }
    };

    function activateTab(tabName) {
      const btn = document.querySelector('.tab-btn[data-tab="' + tabName + '"]');
      if (!btn) return;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $("tab-" + tabName).classList.add("active");
      $("crumbTitle").textContent = btn.dataset.title || btn.textContent.trim();

      if (tabName === "ml") loadMlPanel();
      if (tabName === "mp") loadMpReconciliation();
      if (tabName === "evo") loadEvoMessages();
      if (tabName === "mcp" && !window.__mcpToolsLoaded) loadMcpTools();
    }

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => activateTab(btn.dataset.tab));
    });

    // Keyboard shortcuts: 1-8 switch tabs, R refreshes
    const tabOrder = ["bi", "webhooks", "ml", "mp", "evo", "rtc", "assist", "mcp"];
    document.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "r" || e.key === "R") {
        refreshAll();
        showToast("Métricas atualizadas.");
      } else if (e.key >= "1" && e.key <= "8") {
        activateTab(tabOrder[Number(e.key) - 1]);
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

    $("btnHomologate").addEventListener("click", async () => {
      try {
        showToast("Executando homologação (5 passos)...");
        const r = await apiFetch("/_sidecar/homologate/run", { method: "POST" });
        showToast(r.success ? "Homologação 5/5 aprovada." : "Homologação falhou: " + r.error, !r.success);
        await refreshAll();
      } catch (err) { showToast(err.message, true); }
    });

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
        $("orderLookupOut").textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        $("orderLookupOut").textContent = "Erro: " + err.message;
      }
    });

    $("btnStockLookup").addEventListener("click", async () => {
      try {
        const q = $("stockQuery").value.trim();
        const data = await apiFetch("/_sidecar/assist/product-stock?query=" + encodeURIComponent(q));
        $("stockLookupOut").textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        $("stockLookupOut").textContent = "Erro: " + err.message;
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
      } catch (err) {
        showToast(err.message, true);
      }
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
      } catch (err) {
        showToast(err.message, true);
      }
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
        $("mpPixSummary").innerHTML =
          "<div class='kv-grid'>" +
          "<div class='kv-item'><div class='kv-label'>ID Pagamento</div><div class='kv-val'>" + esc(res.id || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Status</div><div class='kv-val'>" + esc(res.status || "-") + "</div></div>" +
          "<div class='kv-item'><div class='kv-label'>Valor</div><div class='kv-val'>" + esc(fmtMoney(res.transactionAmount || amount)) + "</div></div>" +
          "</div>";
        $("mpPixOut").textContent = JSON.stringify(res, null, 2);
        await loadMpReconciliation();
      } catch (err) {
        $("mpPixSummary").innerHTML = "";
        $("mpPixOut").textContent = "Erro: " + err.message;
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
              "<button class='small primary' data-qid='" + safeId + "' onclick='answerMlQuestion(this.dataset.qid)'>Responder</button>" +
              "</div></div>";
          }).join("");
        }
      } catch (err) {
        showToast(err.message, true);
      }
    }

    window.answerMlQuestion = async function(qId) {
      try {
        const input = $("ml-ans-" + qId);
        const text = input ? input.value.trim() : "";
        if (!text) {
          showToast("Digite o texto da resposta antes de enviar.", true);
          return;
        }
        showToast("Enviando resposta para pergunta #" + qId + "...");
        await apiFetch("/_sidecar/mercadolivre/questions/" + encodeURIComponent(qId) + "/answer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        showToast("Pergunta #" + qId + " respondida.");
        await loadMlPanel();
      } catch (err) {
        showToast(err.message, true);
      }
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
        const header =
          "<div class='summary-strip'>" +
          "<span>Modo: <strong>" + esc(st.mode) + "</strong></span>" +
          "<span>Instância: <strong class='mono'>" + esc(st.instance) + "</strong></span>" +
          "<span>Estado: <strong style='color:var(--ok);'>" + esc(st.connectionState) + "</strong></span>" +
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
        const orderNumber = $("evoOrderNum").value.trim() || "10042";
        showToast("Notificando pedido #" + orderNumber + " via WhatsApp...");
        const res = await apiFetch("/_sidecar/evolution/notify-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderNumber, force: true }),
        });
        $("evoSummary").innerHTML =
          "<div class='kv-grid'>" +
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
        const text = $("evoSimText").value.trim() || "Qual o rastreio do pedido 10042?";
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

    async function loadMcpTools() {
      try {
        const res = await apiFetch("/_sidecar/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        const tools = (res.result && res.result.tools) || [];
        window.__mcpToolsLoaded = true;
        $("navMcpCount").textContent = String(tools.length);
        $("mcpToolsMeta").textContent = tools.length + " ferramentas ativas";
        $("mcpToolsWrap").innerHTML =
          "<div class='tool-list'>" +
          tools.map((t) =>
            "<div class='tool-chip'><div class='tool-chip-name'>" + esc(t.name) +
            "</div><div class='tool-chip-desc'>" + esc(t.description || "") + "</div></div>"
          ).join("") + "</div>";
      } catch (err) {
        $("mcpToolsWrap").innerHTML = "<div class='empty'>Erro ao listar tools MCP: " + esc(err.message) + "</div>";
      }
    }

    $("btnLoadMcpTools").addEventListener("click", loadMcpTools);

    refreshAll();
    setInterval(() => {
      if ($("autoRefresh").checked) refreshAll();
    }, 5000);
  </script>
</body>
</html>`;
}
