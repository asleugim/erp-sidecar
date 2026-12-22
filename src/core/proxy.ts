import type { SidecarConfig } from "../config.js";
import type { MetricsRegistry } from "./metrics.js";
import type {
  OAuthManager,
  UpstreamHttpResponse,
  UpstreamTransport,
} from "./oauth-manager.js";
import { sleep, type TenantRateLimiter } from "./rate-limiter.js";
import type { ResponseCache } from "./response-cache.js";
import { stripTrailingSlashes } from "./url-utils.js";

export class UpstreamTimeoutError extends Error {
  readonly status = 504;
  readonly timeoutMs: number;
  readonly url: string;

  constructor(url: string, timeoutMs: number) {
    super(`Upstream ERP request timed out after ${timeoutMs}ms (${url}).`);
    this.name = "UpstreamTimeoutError";
    this.timeoutMs = timeoutMs;
    this.url = url;
  }
}

export class LiveUpstreamTransport implements UpstreamTransport {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = 30_000) {
    this.baseUrl = stripTrailingSlashes(baseUrl);
    this.timeoutMs = Math.max(100, timeoutMs);
  }

  async request(req: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
  }): Promise<UpstreamHttpResponse> {
    const normalizedPath = req.path.startsWith("/") ? req.path : `/${req.path}`;
    const url = `${this.baseUrl}${normalizedPath}`;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);
    timer.unref?.();

    try {
      const fetchBody: string | Buffer | undefined =
        req.body !== undefined && req.method !== "GET" && req.method !== "HEAD"
          ? req.body instanceof Uint8Array
            ? Buffer.from(req.body)
            : req.body
          : undefined;
      const response = await fetch(url, {
        method: req.method,
        headers: req.headers,
        body: fetchBody,
        signal: controller.signal,
      });

      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });

      const contentType = headers["content-type"] ?? "";
      if (isBinaryContentType(contentType)) {
        const bodyBytes = new Uint8Array(await response.arrayBuffer());
        return {
          status: response.status,
          headers,
          body: "",
          bodyBytes,
        };
      }

      const body = await response.text();
      return {
        status: response.status,
        headers,
        body,
      };
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error &&
          (err.name === "AbortError" || err.name === "TimeoutError"))
      ) {
        const sanitizedUrl = url.split("?")[0] ?? url;
        throw new UpstreamTimeoutError(sanitizedUrl, this.timeoutMs);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface ProxyRequestInput {
  tenantId: string;
  method: string;
  pathWithQuery: string; // e.g. "/produtos?pagina=1"
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  bypassCache?: boolean;
  maxRetries?: number;
}

export interface ProxyResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  bodyBytes?: Uint8Array;
  cacheStatus: "HIT" | "MISS" | "BYPASS";
  queueWaitMs: number;
  attempts: number;
}

const PASS_THROUGH_REQUEST_HEADERS = [
  "accept",
  "content-type",
  "enable-jwt",
  "x-bling-homologacao",
  "idempotency-key",
];

const PASS_THROUGH_RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "content-length",
  "x-bling-homologacao",
  "retry-after",
  "x-ratelimit-remaining",
  "x-ratelimit-limit",
  "x-ratelimit-reset",
];

export class BlingDateRangeError extends Error {
  readonly status = 400;
  readonly fieldPair: [string, string];

  constructor(startParam: string, endParam: string, daysSpan: number) {
    super(
      `Date filter range (${startParam} -> ${endParam}) spans ${daysSpan} days, exceeding Bling API v3 official maximum of 365 days (1 year).`
    );
    this.name = "BlingDateRangeError";
    this.fieldPair = [startParam, endParam];
  }

  toBlingErrorResponse(): Record<string, unknown> {
    return {
      error: {
        type: "BAD_REQUEST",
        message: "Intervalo de datas superior a 1 ano bloqueado preventivamente pelo ERP Sidecar.",
        description: this.message,
        fields: [
          {
            code: 400,
            msg: "Requests GET com filtros por periodo superiores a 1 ano retornam HTTP 400 na API v3 do Bling.",
            element: `${this.fieldPair[0]},${this.fieldPair[1]}`,
          },
        ],
      },
    };
  }
}

const MAX_BLING_DATE_RANGE_DAYS = 365;
const MAX_CONTAAZUL_NFSE_RANGE_DAYS = 15;

export class ContaAzulDateRangeError extends Error {
  readonly status = 400;
  readonly fieldPair: [string, string];
  readonly maxDays: number;
  private readonly customError?: string;

  constructor(
    startParam: string,
    endParam: string,
    daysSpan: number,
    maxDays: number,
    customError?: string
  ) {
    super(
      customError ??
        `Conta Azul date filter range (${startParam} -> ${endParam}) spans ${daysSpan} days, exceeding the official maximum of ${maxDays} days.`
    );
    this.name = "ContaAzulDateRangeError";
    this.fieldPair = [startParam, endParam];
    this.maxDays = maxDays;
    this.customError = customError;
  }

  toContaAzulErrorResponse(): Record<string, unknown> {
    return {
      error:
        this.customError ??
        `Intervalo de datas (${this.fieldPair[0]} -> ${this.fieldPair[1]}) superior ao limite oficial de ${this.maxDays} dias da Conta Azul, bloqueado preventivamente pelo ERP Sidecar.`,
    };
  }
}

export class OlistDateRangeError extends Error {
  readonly status = 400;
  readonly fieldPair: [string, string];

  constructor(startParam: string, endParam: string, message: string) {
    super(message);
    this.name = "OlistDateRangeError";
    this.fieldPair = [startParam, endParam];
  }

  toOlistErrorResponse(): Record<string, unknown> {
    return {
      mensagem: this.message,
      detalhes: [{ campo: this.fieldPair.join(","), mensagem: this.message }],
    };
  }
}

/**
 * Pre-flight guard for Olist ERP API v3 documented date-range rules:
 * - `GET /caixa/saldos` (v3.1.26): requires `dataInicial` & `dataFinal` paired and non-inverted.
 */
export function validateOlistDateRangeParams(pathWithQuery: string): void {
  const queryIndex = pathWithQuery.indexOf("?");
  const pathname = (queryIndex === -1 ? pathWithQuery : pathWithQuery.slice(0, queryIndex)).replace(
    /^\/public-api\/v3/,
    ""
  );
  if (pathname !== "/caixa/saldos") return;

  const params = new URLSearchParams(queryIndex === -1 ? "" : pathWithQuery.slice(queryIndex + 1));
  const startRaw = params.get("dataInicial");
  const endRaw = params.get("dataFinal");
  if ((startRaw && !endRaw) || (!startRaw && endRaw)) {
    throw new OlistDateRangeError(
      "dataInicial",
      "dataFinal",
      "Olist GET /caixa/saldos exige dataInicial e dataFinal informadas juntas (YYYY-MM-DD)."
    );
  }
  if (startRaw && endRaw) {
    const startMs = Date.parse(startRaw.replace(" ", "T"));
    const endMs = Date.parse(endRaw.replace(" ", "T"));
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs < startMs) {
      throw new OlistDateRangeError(
        "dataInicial",
        "dataFinal",
        `Olist GET /caixa/saldos: dataFinal (${endRaw}) nao pode ser anterior a dataInicial (${startRaw}).`
      );
    }
  }
}

/**
 * Pre-flight guard for Conta Azul API v2 documented date-range limits:
 * - `GET /v1/notas-fiscais-servico`: `data_competencia_de`/`data_competencia_ate` paired, non-inverted, <= 15 days
 * - `GET /v1/notas-fiscais`: `data_inicial`/`data_final` non-inverted
 * - `GET /v1/financeiro/contas-a-pagar` & `contas-a-receber`:
 *   - every `*_de`/`*_ate` pair must be complete, non-inverted, and <= 365 days
 *   - at least one primary pair (`data_vencimento_*`, `data_criacao_*`, or `data_alteracao_*`) is required
 */
export function validateContaAzulDateRangeParams(pathWithQuery: string): void {
  const queryIndex = pathWithQuery.indexOf("?");
  const pathname = queryIndex === -1 ? pathWithQuery : pathWithQuery.slice(0, queryIndex);
  const params = new URLSearchParams(queryIndex === -1 ? "" : pathWithQuery.slice(queryIndex + 1));

  const validatePair = (startKey: string, endKey: string, maxDays: number): boolean => {
    const startRaw = params.get(startKey);
    const endRaw = params.get(endKey);
    if (!startRaw && !endRaw) return false;
    if (!startRaw || !endRaw) {
      throw new ContaAzulDateRangeError(
        startKey,
        endKey,
        0,
        maxDays,
        `Conta Azul exige o par completo ${startKey} e ${endKey} (informar apenas um deles retorna HTTP 400).`
      );
    }
    const startMs = Date.parse(startRaw.replace(" ", "T"));
    const endMs = Date.parse(endRaw.replace(" ", "T"));
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
      if (endMs < startMs) {
        throw new ContaAzulDateRangeError(
          startKey,
          endKey,
          0,
          maxDays,
          `Intervalo invertido em Conta Azul: ${endKey} (${endRaw}) nao pode ser anterior a ${startKey} (${startRaw}).`
        );
      }
      const diffDays = Math.ceil((endMs - startMs) / 86_400_000);
      if (diffDays > maxDays) {
        throw new ContaAzulDateRangeError(startKey, endKey, diffDays, maxDays);
      }
    }
    return true;
  };

  if (pathname === "/v1/notas-fiscais-servico") {
    validatePair("data_competencia_de", "data_competencia_ate", MAX_CONTAAZUL_NFSE_RANGE_DAYS);
    return;
  }

  if (pathname === "/v1/notas-fiscais") {
    const startRaw = params.get("data_inicial");
    const endRaw = params.get("data_final");
    if (startRaw && endRaw) {
      const startMs = Date.parse(startRaw.replace(" ", "T"));
      const endMs = Date.parse(endRaw.replace(" ", "T"));
      if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs < startMs) {
        throw new ContaAzulDateRangeError(
          "data_inicial",
          "data_final",
          0,
          MAX_BLING_DATE_RANGE_DAYS,
          `Intervalo invertido em Conta Azul /v1/notas-fiscais: data_final (${endRaw}) anterior a data_inicial (${startRaw}).`
        );
      }
    }
    return;
  }

  if (pathname.startsWith("/v1/financeiro/")) {
    const checkedRoots = new Set<string>();
    for (const key of params.keys()) {
      if (key.endsWith("_de")) {
        checkedRoots.add(key.slice(0, -"_de".length));
      } else if (key.endsWith("_ate")) {
        checkedRoots.add(key.slice(0, -"_ate".length));
      }
    }
    for (const root of checkedRoots) {
      if (root.startsWith("data_")) {
        validatePair(`${root}_de`, `${root}_ate`, MAX_BLING_DATE_RANGE_DAYS);
      }
    }

    const isPayableOrReceivableSearch =
      pathname === "/v1/financeiro/contas-a-receber" ||
      pathname === "/v1/financeiro/contas-a-pagar" ||
      pathname === "/v1/financeiro/eventos-financeiros/contas-a-receber/buscar" ||
      pathname === "/v1/financeiro/eventos-financeiros/contas-a-pagar/buscar";

    if (isPayableOrReceivableSearch) {
      const hasPrimaryPair =
        (Boolean(params.get("data_vencimento_de")) && Boolean(params.get("data_vencimento_ate"))) ||
        (Boolean(params.get("data_criacao_de")) && Boolean(params.get("data_criacao_ate"))) ||
        (Boolean(params.get("data_alteracao_de")) && Boolean(params.get("data_alteracao_ate")));
      if (!hasPrimaryPair) {
        throw new ContaAzulDateRangeError(
          "data_vencimento_de",
          "data_vencimento_ate",
          0,
          MAX_BLING_DATE_RANGE_DAYS,
          "Conta Azul exige ao menos um intervalo completo entre data_vencimento, data_criacao ou data_alteracao (data_competencia e data_pagamento nao bastam sozinhos)."
        );
      }
    }
  }
}

/**
 * Validates Bling API v3 official date-range limit (`developer.bling.com.br/limites`):
 * Any GET request with `*Inicial` / `*Final` filters spanning > 1 year returns HTTP 400.
 * Catching this pre-flight avoids burning rate-limit quota and IP-ban error counters.
 */
export function validateBlingDateRangeParams(pathWithQuery: string): void {
  const queryIndex = pathWithQuery.indexOf("?");
  if (queryIndex === -1) return;

  const params = new URLSearchParams(pathWithQuery.slice(queryIndex + 1));
  const checkPair = (startKey: string, endKey: string): void => {
    const startRaw = params.get(startKey);
    const endRaw = params.get(endKey);
    if (!startRaw || !endRaw) return;

    const startMs = Date.parse(startRaw.replace(" ", "T"));
    const endMs = Date.parse(endRaw.replace(" ", "T"));
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) return;

    const diffDays = Math.ceil(Math.abs(endMs - startMs) / 86_400_000);
    if (diffDays > MAX_BLING_DATE_RANGE_DAYS) {
      throw new BlingDateRangeError(startKey, endKey, diffDays);
    }
  };

  for (const key of params.keys()) {
    if (key.endsWith("Inicial")) {
      checkPair(key, `${key.slice(0, -"Inicial".length)}Final`);
    } else if (key.endsWith("Inicio")) {
      checkPair(key, `${key.slice(0, -"Inicio".length)}Fim`);
    }
  }
}

/**
 * Smart Reverse Proxy for Bling API v3:
 * - Injects centralized OAuth2 Bearer tokens per tenant
 * - Serializes requests through per-tenant FIFO pacing queue (default 2.5 req/s)
 * - Serves GET cache hits without consuming Bling API quota
 * - Automatically retries 401 (with single-flight token refresh) and 429/5xx (exponential backoff + jitter)
 */
export class BlingGatewayProxy {
  constructor(
    private readonly config: SidecarConfig,
    private readonly oauth: OAuthManager,
    private readonly rateLimiter: TenantRateLimiter,
    private readonly cache: ResponseCache,
    private readonly metrics: MetricsRegistry,
    private readonly transport: UpstreamTransport
  ) {}

  async forward(input: ProxyRequestInput): Promise<ProxyResult> {
    this.metrics.inc("proxyRequestsTotal");

    const method = input.method.toUpperCase();

    // Pre-flight guard for official ERP date-range limits (saves quota on guaranteed HTTP 400s)
    if (method === "GET" && this.config.validateDateRangeLimit) {
      if (this.config.erpProvider === "bling-v3") {
        validateBlingDateRangeParams(input.pathWithQuery);
      } else if (this.config.erpProvider === "conta-azul-v2") {
        validateContaAzulDateRangeParams(input.pathWithQuery);
      } else if (this.config.erpProvider === "olist-v3") {
        validateOlistDateRangeParams(input.pathWithQuery);
      }
    }

    const isCacheableGet = method === "GET" && this.cache.isEnabled && !input.bypassCache;

    if (isCacheableGet) {
      const cached = this.cache.get(input.tenantId, input.pathWithQuery);
      if (cached) {
        this.metrics.inc("proxyCacheHits");
        return {
          status: cached.status,
          headers: {
            "content-type": cached.contentType,
            "x-sidecar-cache": "HIT",
            "x-sidecar-tenant": input.tenantId,
            "x-sidecar-mode": this.config.gatewayMode,
            "x-sidecar-queue-wait-ms": "0",
          },
          body: cached.body,
          cacheStatus: "HIT",
          queueWaitMs: 0,
          attempts: 0,
        };
      }
      this.metrics.inc("proxyCacheMisses");
    }

    const maxRetries = input.maxRetries ?? 3;
    let totalQueueWaitMs = 0;
    let attempts = 0;
    let didForceRefresh401 = false;

    while (true) {
      attempts += 1;
      const accessToken = await this.oauth.getValidAccessToken(input.tenantId, {
        forceRefresh: false,
      });

      const { waitMs } = await this.rateLimiter.acquireApiSlot(input.tenantId);
      totalQueueWaitMs += waitMs;

      const forwardHeaders: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      };

      if (this.config.erpProvider === "bling-v3" && this.config.blingEnableJwt) {
        // Mandatory per developer.bling.com.br/migracao-jwt on every API call
        forwardHeaders["enable-jwt"] = "1";
      }

      if (input.headers) {
        for (const [k, v] of Object.entries(input.headers)) {
          const lower = k.toLowerCase();
          if (PASS_THROUGH_REQUEST_HEADERS.includes(lower) && v) {
            forwardHeaders[lower] = v;
          }
        }
      }

      this.metrics.inc("proxyUpstreamCalls");
      let upstream: UpstreamHttpResponse;
      try {
        upstream = await this.transport.request({
          method,
          path: input.pathWithQuery,
          headers: forwardHeaders,
          body: input.body,
        });
      } catch (err) {
        if (err instanceof UpstreamTimeoutError) {
          this.rateLimiter.recordUpstreamError(input.tenantId);
          this.metrics.inc("proxyErrorsTotal");
          this.metrics.inc("proxyTimeoutsTotal");
        }
        throw err;
      }

      // Proactively respect dynamic upstream rate-limit headers (e.g. Olist X-RateLimit-Remaining: 0)
      this.rateLimiter.recordUpstreamRateLimitHeaders(
        input.tenantId,
        upstream.headers["x-ratelimit-remaining"],
        upstream.headers["x-ratelimit-reset"],
        this.config.proxyMaxRetryAfterSec
      );

      // Handle 401 Unauthorized once via single-flight refresh lock.
      // Do NOT trigger a futile refresh loop when Bling signals an inactive company or missing scope
      // (which would waste /oauth/token quota and risk the 1h IP ban).
      if (
        upstream.status === 401 &&
        !didForceRefresh401 &&
        !isNonRefreshableBling401(upstream.body)
      ) {
        didForceRefresh401 = true;
        this.metrics.inc("proxy401Refreshes");
        await this.oauth.getValidAccessToken(input.tenantId, { forceRefresh: true });
        continue;
      }

      const rateLimitPeriod =
        upstream.status === 429 ? detectBlingRateLimitPeriod(upstream.body) : null;
      const isDailyQuotaExhausted = rateLimitPeriod === "day";
      const retryAfterSec = Number(upstream.headers["retry-after"]);
      const retryAfterExceedsCap =
        !Number.isNaN(retryAfterSec) && retryAfterSec > this.config.proxyMaxRetryAfterSec;

      // Per Conta Azul commonmistakes.md (and HTTP idempotency best practices):
      // 504 (and 502/503) on POST/PUT/PATCH may have already completed upstream — NEVER auto-retry
      // non-idempotent mutations (avoids duplicate financial entries / payments).
      const isIdempotentRead = method === "GET" || method === "HEAD" || method === "OPTIONS";
      const isRetryable =
        (upstream.status === 429 && !isDailyQuotaExhausted && !retryAfterExceedsCap) ||
        (isIdempotentRead &&
          (upstream.status === 502 || upstream.status === 503 || upstream.status === 504));

      if (upstream.status >= 400) {
        this.rateLimiter.recordUpstreamError(input.tenantId);
      }

      if (isRetryable && attempts <= maxRetries) {
        if (upstream.status === 429) {
          this.metrics.inc("proxy429Retries");
        }
        const baseDelayMs =
          !Number.isNaN(retryAfterSec) && retryAfterSec > 0
            ? retryAfterSec * 1000
            : Math.min(8000, 400 * 2 ** (attempts - 1));
        const jitterMs = Math.floor(Math.random() * 150);
        await sleep(baseDelayMs + jitterMs);
        continue;
      }

      if (upstream.status >= 400) {
        this.metrics.inc("proxyErrorsTotal");
      }

      const outHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(upstream.headers)) {
        if (PASS_THROUGH_RESPONSE_HEADERS.includes(k.toLowerCase())) {
          outHeaders[k.toLowerCase()] = v;
        }
      }

      const contentType = outHeaders["content-type"] ?? "application/json; charset=utf-8";
      outHeaders["content-type"] = contentType;
      outHeaders["x-sidecar-cache"] = isCacheableGet ? "MISS" : "BYPASS";
      outHeaders["x-sidecar-tenant"] = input.tenantId;
      outHeaders["x-sidecar-mode"] = this.config.gatewayMode;
      outHeaders["x-sidecar-queue-wait-ms"] = String(totalQueueWaitMs);
      outHeaders["x-sidecar-attempts"] = String(attempts);
      if (rateLimitPeriod) {
        outHeaders["x-sidecar-rate-limit-period"] = rateLimitPeriod;
      }

      if (
        isCacheableGet &&
        !upstream.bodyBytes &&
        upstream.status >= 200 &&
        upstream.status < 300
      ) {
        this.cache.set(input.tenantId, input.pathWithQuery, {
          status: upstream.status,
          contentType,
          body: upstream.body,
        });
      } else if (method !== "GET" && upstream.status >= 200 && upstream.status < 300) {
        // Write operations invalidate cached GETs for the mutated resource prefix
        const pathname = input.pathWithQuery.split("?")[0] ?? "/";
        const segments = pathname.split("/").filter(Boolean);
        if (segments.length > 0) {
          const prefix =
            segments[0] === "v1" && segments[1]
              ? `/${segments[0]}/${segments[1]}`
              : `/${segments[0]}`;
          this.cache.invalidateByResource(input.tenantId, prefix);
        }
      }

      return {
        status: upstream.status,
        headers: outHeaders,
        body: upstream.body,
        ...(upstream.bodyBytes ? { bodyBytes: upstream.bodyBytes } : {}),
        cacheStatus: isCacheableGet ? "MISS" : "BYPASS",
        queueWaitMs: totalQueueWaitMs,
        attempts,
      };
    }
  }
}

export function isBinaryContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (!lower) return false;
  return (
    lower === "application/pdf" ||
    lower === "application/zip" ||
    lower === "application/octet-stream" ||
    lower === "application/gzip" ||
    lower.startsWith("image/") ||
    lower.startsWith("audio/") ||
    lower.startsWith("video/") ||
    lower.startsWith("font/") ||
    lower.startsWith("multipart/")
  );
}

export function detectBlingRateLimitPeriod(body: string): "day" | "second" | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as {
      error?: { period?: unknown; type?: unknown; description?: unknown; message?: unknown };
    };
    const period = parsed?.error?.period;
    if (typeof period === "string") {
      const lower = period.toLowerCase();
      if (lower === "day" || lower === "daily") return "day";
      if (lower === "second" || lower === "per_second") return "second";
    }
    const text = `${String(parsed?.error?.message ?? "")} ${String(parsed?.error?.description ?? "")}`.toLowerCase();
    if (text.includes("limite diário") || text.includes("limite diario") || text.includes("120.000") || text.includes("por dia")) {
      return "day";
    }
  } catch {
    // non-JSON 429 body
  }
  return null;
}

export function isNonRefreshableBling401(body: string): boolean {
  if (!body) return false;
  try {
    const parsed = JSON.parse(body) as {
      error?:
        | string
        | {
            type?: unknown;
            message?: unknown;
            description?: unknown;
          };
    };
    if (typeof parsed.error === "string") {
      const lower = parsed.error.toLowerCase();
      return lower === "insufficient_scope" || lower === "app_inativo";
    }
    if (parsed.error && typeof parsed.error === "object") {
      const errType = String(parsed.error.type ?? "").toUpperCase();
      const desc = `${String(parsed.error.message ?? "")} ${String(parsed.error.description ?? "")}`.toLowerCase();
      if (errType === "UNAUTHORIZED_ERROR" || errType === "INSUFFICIENT_SCOPE") {
        return true;
      }
      if (desc.includes("empresa inativa") || desc.includes("app inativo")) {
        return true;
      }
    }
  } catch {
    // non-JSON 401 body
  }
  return false;
}
