import crypto from "node:crypto";
import type { ErpProviderId } from "../config.js";
import type { MetricsRegistry } from "../core/metrics.js";
import type { BlingGatewayProxy } from "../core/proxy.js";
import type { BlingWebhookPayload } from "../core/webhook-hub.js";
import {
  blingV3Preset,
  getProviderPreset,
  type ErpProviderPreset,
} from "../providers/index.js";
import type { StorageAdapter } from "../storage/types.js";

export type SyncResource =
  | "products"
  | "contacts"
  | "orders"
  | "invoices"
  | "accounts_payable"
  | "accounts_receivable"
  | "all";
export type SyncMode = "full" | "incremental";

export interface SyncOptions {
  mode?: SyncMode;
  since?: string; // ISO date/datetime (e.g. "2026-12-01" or "2026-12-01 00:00:00")
  maxPagesPerResource?: number;
  /** Bling v3: also sync `/nfce` (model 65) alongside `/nfe` (model 55). Default: true. */
  includeNfce?: boolean;
  /** Bling v359+: explicit lookback days for full `/nfe` & `/nfce` syncs (API defaults to last 30 days when omitted). */
  fullHistoryDays?: number;
  /** Opt-in detail enrichment (`/produtos/{id}`, `/pedidos/vendas/{id}`, `/nfe/{id}`) for missing NCM/tracking/DANFE. */
  hydrateDetails?: boolean;
  /** Max records to hydrate per resource when `hydrateDetails: true` (default: 50). */
  hydrateLimit?: number;
  /** Bling `/contas/receber` `tipoFiltroData`: E=Emissao, V=Vencimento, R=Recebimento. */
  receivableDateFilterType?: "E" | "V" | "R";
}

export interface SyncExecutionReport {
  tenantId: string;
  resource: SyncResource;
  mode: SyncMode;
  sinceApplied: string | null;
  startedAt: number;
  finishedAt: number;
  synced: {
    products: number;
    contacts: number;
    orders: number;
    invoices: number;
    accountsPayable: number;
    accountsReceivable: number;
  };
  errors: string[];
  warnings?: string[];
}

export interface BlingModuleStatusEntry {
  id: number;
  nome: string;
  idHerdado?: number;
  cor?: string;
  moduloId: number;
  moduloNome: string;
}

export interface BlingModuleStatusesResult {
  tenantId: string;
  cached: boolean;
  fetchedAt: string;
  modules: Array<{ id: number; nome: string; descricao: string; situacoes: BlingModuleStatusEntry[] }>;
  statusesById: Record<string, BlingModuleStatusEntry>;
}

const BLING_NFE_STATUS_MAP: Record<number, string> = {
  1: "Pendente",
  2: "Cancelada",
  3: "Aguardando recibo",
  4: "Rejeitada",
  5: "Autorizada",
  6: "Emitida DANFE",
  7: "Registrada",
  8: "Aguardando protocolo",
  9: "Denegada",
  10: "Consulta situacao",
  11: "Bloqueada",
};

export function normalizeBlingInvoiceStatus(raw: unknown): string {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    return BLING_NFE_STATUS_MAP[raw] ?? String(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const code = Number(trimmed);
      return BLING_NFE_STATUS_MAP[code] ?? trimmed;
    }
    return trimmed;
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.descricao === "string" && obj.descricao.trim()) return obj.descricao.trim();
    if (typeof obj.nome === "string" && obj.nome.trim()) return obj.nome.trim();
    if (obj.valor !== undefined) return normalizeBlingInvoiceStatus(obj.valor);
    if (obj.id !== undefined) return normalizeBlingInvoiceStatus(obj.id);
  }
  return "";
}

/**
 * Splits a date interval into chunks of at most `maxDays` days.
 * Used for Bling v3 (<=360d), Conta Azul financial endpoints (<=365d),
 * and Conta Azul NFS-e (`GET /v1/notas-fiscais-servico`, strict <=15d max window).
 */
export function splitDateRangeIntoChunks(
  startIso: string,
  endIso: string,
  maxDays = 360
): Array<{ start: string; end: string }> {
  const startMs = Date.parse(startIso.replace(" ", "T"));
  const endMs = Date.parse(endIso.replace(" ", "T"));
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs >= endMs) {
    return [{ start: startIso, end: endIso }];
  }

  const safeDays = Math.max(1, Math.floor(maxDays));
  const maxChunkMs = safeDays * 86_400_000;
  const chunks: Array<{ start: string; end: string }> = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const next = Math.min(endMs, cursor + maxChunkMs);
    chunks.push({
      start: formatBlingDateTime(cursor),
      end: formatBlingDateTime(next),
    });
    cursor = next + 1000;
  }
  return chunks;
}

/**
 * Splits a date interval into <= 360-day chunks so Bling API v3's strict 1-year
 * period filter limit (`developer.bling.com.br/limites`) is never exceeded.
 */
export function splitDateRangeIntoYearlyChunks(
  startIso: string,
  endIso: string
): Array<{ start: string; end: string }> {
  return splitDateRangeIntoChunks(startIso, endIso, 360);
}

function formatBlingDateTime(epochMs: number): string {
  return new Date(epochMs).toISOString().replace("T", " ").slice(0, 19);
}

function formatContaAzulDateTime(epochMs: number): string {
  // Conta Azul expects ISO 8601 without timezone in America/Sao_Paulo (GMT-3)
  return new Date(epochMs - 3 * 3600 * 1000).toISOString().slice(0, 19);
}

function formatBlingDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/**
 * Derives a deterministic positive safe integer ID for mirror storage.
 * - Bling / Olist already provide numeric IDs
 * - Conta Azul v2 uses UUID strings (plus optional numeric `id_legado`),
 *   so we prefer `id_legado` when present and fall back to a stable 48-bit hash
 *   while preserving the original UUID inside `rawJson`.
 */
export function resolveNumericEntityId(raw: Record<string, unknown>): number {
  const direct = Number(raw.id);
  if (Number.isSafeInteger(direct) && direct > 0) {
    return direct;
  }
  const legacy = Number(raw.id_legado ?? raw.id_servico);
  if (Number.isSafeInteger(legacy) && legacy > 0) {
    return legacy;
  }
  const seed = String(
    raw.id ?? raw.chave_acesso ?? raw.numero_nota ?? raw.numero_nfse ?? raw.codigo ?? ""
  ).trim();
  if (!seed) return 0;
  const hex = crypto.createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 12);
  const parsed = Number.parseInt(hex, 16);
  return (parsed % 900_000_000_000) + 1;
}

interface ErpListResponse {
  data?: Array<Record<string, unknown>>;
  itens?: Array<Record<string, unknown>>;
  items?: Array<Record<string, unknown>>;
  totalItems?: number;
  total_itens?: number;
  itens_totais?: number;
  paginacao?: {
    limit?: number;
    offset?: number;
    total?: number;
    total_itens?: number;
    total_paginas?: number;
  };
}

/**
 * Incremental SQL/BI Sync Engine powered by the Gateway Proxy itself.
 *
 * Supports:
 * - Bling ERP API v3 (`pagina`/`limite` -> `{ data }`)
 * - Olist ERP API v3 / Tiny (`limit`/`offset` -> `{ itens, paginacao }`)
 * - Conta Azul API v2 (`pagina`/`tamanho_pagina` -> `{ items }` or `{ itens }`)
 */
export class BlingSyncEngine {
  private timer: NodeJS.Timeout | null = null;
  private readonly runningTenants = new Set<string>();
  private readonly preset: ErpProviderPreset;
  private readonly statusCache = new Map<
    string,
    { expiresAt: number; result: BlingModuleStatusesResult }
  >();
  private static readonly STATUS_CACHE_TTL_MS = 10 * 60 * 1000;

  constructor(
    private readonly proxy: BlingGatewayProxy,
    private readonly store: StorageAdapter,
    private readonly metrics: MetricsRegistry,
    providerId: ErpProviderId = "bling-v3"
  ) {
    this.preset = getProviderPreset(providerId) ?? blingV3Preset;
  }

  startSchedule(intervalMinutes: number, tenantId = "default"): void {
    if (intervalMinutes <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      void this.syncAll(tenantId, "all", { mode: "incremental" }).catch(() => {});
    }, intervalMinutes * 60 * 1000);
    this.timer.unref?.();
  }

  stopSchedule(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Fetches company info (`/empresas/me/dados-basicos` on Bling, `/info` on Olist,
   * or `/v1/pessoas/conta-conectada` on Conta Azul) and persists the companyId -> tenantId
   * binding for multi-tenant webhook auto-routing.
   */
  async discoverCompanyBinding(tenantId = "default"): Promise<string | null> {
    try {
      const res = await this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: this.preset.endpoints.companyInfo,
      });
      if (res.status < 200 || res.status >= 300) return null;
      const parsed = JSON.parse(res.body) as {
        id?: string | number;
        id_empresa?: string | number;
        cnpj?: string;
        documento?: string;
        data?: Record<string, unknown>;
      };
      const companyId = String(
        parsed.id_empresa ??
          parsed.data?.id ??
          parsed.data?.companyId ??
          parsed.id ??
          parsed.cnpj ??
          parsed.documento ??
          ""
      ).trim();
      if (companyId) {
        await this.store.mapCompanyToTenant(companyId, tenantId);
        return companyId;
      }
      return null;
    } catch {
      return null;
    }
  }

  async syncAll(
    tenantId = "default",
    resource: SyncResource = "all",
    optionsOrMaxPages: number | SyncOptions = {}
  ): Promise<SyncExecutionReport> {
    if (this.runningTenants.has(tenantId)) {
      throw new Error(`A sync run is already in progress for tenant "${tenantId}".`);
    }

    const options: SyncOptions =
      typeof optionsOrMaxPages === "number"
        ? { maxPagesPerResource: optionsOrMaxPages }
        : optionsOrMaxPages;

    const maxPagesPerResource = options.maxPagesPerResource ?? 25;
    const requestedMode: SyncMode = options.mode ?? "full";

    let sinceEpochMs: number | null = null;
    if (options.since) {
      const parsed = Date.parse(options.since.replace(" ", "T"));
      if (!Number.isNaN(parsed)) sinceEpochMs = parsed;
    } else if (requestedMode === "incremental") {
      const last = await this.store.getLastCompletedSyncAt(tenantId, resource);
      // 5-minute safety overlap to avoid missing edge updates
      if (last !== null) sinceEpochMs = Math.max(0, last - 5 * 60_000);
    }

    const effectiveMode: SyncMode = sinceEpochMs !== null ? "incremental" : "full";
    const sinceApplied =
      sinceEpochMs !== null ? formatBlingDateTime(sinceEpochMs) : null;

    this.runningTenants.add(tenantId);
    this.metrics.inc("syncRunsTotal");

    const runId = await this.store.startSyncRun(tenantId, resource);
    const startedAt = Date.now();
    const synced = {
      products: 0,
      contacts: 0,
      orders: 0,
      invoices: 0,
      accountsPayable: 0,
      accountsReceivable: 0,
    };
    const errors: string[] = [];
    const warnings: string[] = [];
    const hydrateDetails = Boolean(options.hydrateDetails);
    const hydrateLimit = Math.max(1, Math.min(500, options.hydrateLimit ?? 50));

    try {
      // Best-effort companyId discovery for multi-tenant webhook auto-routing
      await this.discoverCompanyBinding(tenantId);

      if (resource === "all" || resource === "products") {
        try {
          synced.products = await this.syncProducts(
            tenantId,
            maxPagesPerResource,
            sinceEpochMs,
            hydrateDetails,
            hydrateLimit
          );
        } catch (err) {
          errors.push(`products: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (resource === "all" || resource === "contacts") {
        try {
          synced.contacts = await this.syncContacts(
            tenantId,
            maxPagesPerResource,
            sinceEpochMs
          );
        } catch (err) {
          errors.push(`contacts: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (resource === "all" || resource === "orders") {
        try {
          synced.orders = await this.syncOrders(
            tenantId,
            maxPagesPerResource,
            sinceEpochMs,
            hydrateDetails,
            hydrateLimit
          );
        } catch (err) {
          errors.push(`orders: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (resource === "all" || resource === "invoices") {
        try {
          if (
            this.preset.id === "bling-v3" &&
            sinceEpochMs === null &&
            !options.fullHistoryDays
          ) {
            warnings.push(
              "Bling v359+ GET /nfe defaults to the last 30 days when dataEmissaoInicial/Final are omitted. Pass fullHistoryDays (e.g. 365) or since for older fiscal history."
            );
          }
          synced.invoices = await this.syncInvoices(
            tenantId,
            maxPagesPerResource,
            sinceEpochMs,
            {
              includeNfce: options.includeNfce !== false,
              fullHistoryDays: options.fullHistoryDays,
              hydrateDetails,
              hydrateLimit,
            }
          );
        } catch (err) {
          errors.push(`invoices: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (resource === "all" || resource === "accounts_payable") {
        if (this.preset.endpoints.accountsPayable) {
          try {
            synced.accountsPayable = await this.syncAccountsPayable(
              tenantId,
              maxPagesPerResource,
              sinceEpochMs
            );
          } catch (err) {
            errors.push(
              `accounts_payable: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        } else if (resource === "accounts_payable") {
          errors.push(
            `accounts_payable: Provider "${this.preset.id}" does not define an accounts_payable sync endpoint.`
          );
        }
      }

      if (resource === "all" || resource === "accounts_receivable") {
        if (this.preset.endpoints.accountsReceivable) {
          try {
            synced.accountsReceivable = await this.syncAccountsReceivable(
              tenantId,
              maxPagesPerResource,
              sinceEpochMs,
              options.receivableDateFilterType
            );
          } catch (err) {
            errors.push(
              `accounts_receivable: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        } else if (resource === "accounts_receivable") {
          errors.push(
            `accounts_receivable: Provider "${this.preset.id}" does not define an accounts_receivable sync endpoint.`
          );
        }
      }

      const totalItems =
        synced.products +
        synced.contacts +
        synced.orders +
        synced.invoices +
        synced.accountsPayable +
        synced.accountsReceivable;

      await this.store.finishSyncRun(
        runId,
        errors.length === 0 ? "completed" : "failed",
        totalItems,
        errors.length > 0 ? errors.join(" | ") : undefined
      );

      return {
        tenantId,
        resource,
        mode: effectiveMode,
        sinceApplied,
        startedAt,
        finishedAt: Date.now(),
        synced,
        errors,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    } finally {
      this.runningTenants.delete(tenantId);
    }
  }

  /**
   * Real-time handler connected to WebhookHub covering all 7 official Bling v3 resources:
   * - order.{created,updated,deleted}
   * - product.{created,updated,deleted}
   * - stock.{created,updated,deleted} (and legacy stock.changed)
   * - virtual_stock.updated (including vinculoComplexo >200 components resync trigger)
   * - product_supplier.{created,updated,deleted}
   * - invoice.{created,updated,deleted} (NF-e)
   * - consumer_invoice.{created,updated,deleted} (NFC-e)
   */
  async applyWebhookEvent(tenantId: string, payload: BlingWebhookPayload): Promise<void> {
    const event = payload.event.toLowerCase();
    const isDeleted = event.endsWith(".deleted");
    const data = payload.data;
    if (!data || typeof data !== "object") return;

    if (event.startsWith("product_supplier.")) {
      // Cache already invalidated by WebhookHub; no dedicated mirror table yet
      return;
    }

    if (event.startsWith("product.") || event.startsWith("produto.")) {
      const id = Number(data.id ?? 0);
      if (isDeleted && id > 0) {
        await this.store.deleteProduct(tenantId, id);
      } else {
        await this.upsertProductFromApi(tenantId, data);
      }
      this.metrics.inc("syncItemsUpserted");
      return;
    }

    if (
      event.startsWith("virtual_stock.") ||
      event.startsWith("stock.") ||
      event.startsWith("estoque.")
    ) {
      const produtoObj = data.produto as Record<string, unknown> | undefined;
      const productId = Number(produtoObj?.id ?? data.produtoId ?? data.id ?? 0);
      // Bling v359 (2026-12-16) added `produto.codigo` (SKU) to stock/virtual_stock webhooks
      const productSku =
        typeof produtoObj?.codigo === "string" && produtoObj.codigo.trim()
          ? produtoObj.codigo.trim()
          : undefined;
      const saldo = Number(
        data.saldoVirtualTotal ?? data.saldoFisicoTotal ?? data.saldo ?? NaN
      );
      if (productId > 0 && !Number.isNaN(saldo)) {
        await this.store.updateProductStock(tenantId, productId, saldo, productSku);
        this.metrics.inc("syncItemsUpserted");
      }

      // Official Bling rule: vinculoComplexo=true means >200 composite components updated
      // and balances must be fetched from the API.
      if (data.vinculoComplexo === true && !this.runningTenants.has(tenantId)) {
        void this.syncAll(tenantId, "products", { mode: "full" }).catch(() => {});
      }
      return;
    }

    if (event.startsWith("order.") || event.startsWith("pedido.")) {
      const id = Number(data.id ?? 0);
      if (isDeleted && id > 0) {
        await this.store.deleteOrder(tenantId, id);
      } else {
        await this.upsertOrderFromApi(tenantId, data);
      }
      this.metrics.inc("syncItemsUpserted");
      return;
    }

    if (event.startsWith("contact.") || event.startsWith("contato.") || event.startsWith("pessoa.")) {
      if (isDeleted || event.endsWith(".excluida")) {
        const id = resolveNumericEntityId(data);
        if (id > 0) {
          await this.store.upsertContact({
            tenantId,
            id,
            nome: String(data.nome ?? ""),
            numeroDocumento: String(data.documento ?? data.numeroDocumento ?? ""),
            email: String(data.email ?? ""),
            telefone: String(data.telefone ?? ""),
            situacao: "E",
            rawJson: JSON.stringify({ ...data, excluded: true }),
            syncedAt: Date.now(),
          });
          this.metrics.inc("syncItemsUpserted");
        }
        return;
      }
      await this.upsertContactFromApi(tenantId, data);
      this.metrics.inc("syncItemsUpserted");
      return;
    }

    if (event.startsWith("parcela.")) {
      // Financial installment webhooks invalidate /v1/financeiro cache via WebhookHub
      // and carry derived status in `data.status_calculado`.
      return;
    }

    if (
      event.startsWith("consumer_invoice.") ||
      event.startsWith("invoice.") ||
      event.startsWith("nfe.") ||
      event.startsWith("nfce.")
    ) {
      const id = Number(data.id ?? 0);
      const model =
        event.startsWith("consumer_invoice.") || event.startsWith("nfce.") ? "65" : "55";
      if (isDeleted && id > 0) {
        await this.store.deleteInvoice(tenantId, id);
      } else {
        await this.upsertInvoiceFromApi(tenantId, data, model);
      }
      this.metrics.inc("syncItemsUpserted");
    }
  }

  /**
   * Discovers account-specific Bling status definitions via
   * `GET /situacoes/modulos` and `GET /situacoes/modulos/{idModuloSistema}`
   * (cached per tenant for 10 minutes).
   */
  async getBlingModuleStatuses(
    tenantId = "default",
    options: { modulo?: string; refresh?: boolean } = {}
  ): Promise<BlingModuleStatusesResult> {
    if (this.preset.id !== "bling-v3") {
      throw new Error(
        `Dynamic module status discovery (/situacoes/modulos) is only supported for provider "bling-v3" (active: "${this.preset.id}").`
      );
    }

    const cachedEntry = this.statusCache.get(tenantId);
    const now = Date.now();
    if (!options.refresh && cachedEntry && cachedEntry.expiresAt > now) {
      const filtered = filterModuleStatuses(cachedEntry.result, options.modulo);
      return { ...filtered, cached: true };
    }

    const modRes = await this.proxy.forward({
      tenantId,
      method: "GET",
      pathWithQuery: "/situacoes/modulos",
    });
    if (modRes.status < 200 || modRes.status >= 300) {
      throw new Error(`GET /situacoes/modulos failed with HTTP ${modRes.status}`);
    }

    const parsedMods = JSON.parse(modRes.body) as {
      data?: Array<{ id?: number; nome?: string; descricao?: string }>;
    };
    const rawModules = Array.isArray(parsedMods.data) ? parsedMods.data : [];

    const modules: BlingModuleStatusesResult["modules"] = [];
    const statusesById: Record<string, BlingModuleStatusEntry> = {};

    for (const mod of rawModules) {
      const modId = Number(mod.id ?? 0);
      if (!modId) continue;
      const modNome = String(mod.nome ?? mod.descricao ?? `Modulo ${modId}`);
      const modDesc = String(mod.descricao ?? modNome);

      const sitRes = await this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: `/situacoes/modulos/${modId}`,
      });

      const situacoes: BlingModuleStatusEntry[] = [];
      if (sitRes.status >= 200 && sitRes.status < 300) {
        const parsedSit = JSON.parse(sitRes.body) as {
          data?: Array<{ id?: number; nome?: string; idHerdado?: number; cor?: string }>;
        };
        for (const s of Array.isArray(parsedSit.data) ? parsedSit.data : []) {
          const sId = Number(s.id ?? 0);
          if (!sId) continue;
          const entry: BlingModuleStatusEntry = {
            id: sId,
            nome: String(s.nome ?? ""),
            ...(typeof s.idHerdado === "number" ? { idHerdado: s.idHerdado } : {}),
            ...(typeof s.cor === "string" && s.cor ? { cor: s.cor } : {}),
            moduloId: modId,
            moduloNome: modNome,
          };
          situacoes.push(entry);
          statusesById[String(sId)] = entry;
        }
      }

      modules.push({ id: modId, nome: modNome, descricao: modDesc, situacoes });
    }

    const fullResult: BlingModuleStatusesResult = {
      tenantId,
      cached: false,
      fetchedAt: new Date(now).toISOString(),
      modules,
      statusesById,
    };

    this.statusCache.set(tenantId, {
      expiresAt: now + BlingSyncEngine.STATUS_CACHE_TTL_MS,
      result: fullResult,
    });

    return filterModuleStatuses(fullResult, options.modulo);
  }

  /**
   * Downloads an NF-e DANFE (PDF) or XML directly by 44-digit access key via
   * Bling v341+ `GET /nfe/documento/{chaveAcesso}?formato=pdf|xml`.
   */
  async downloadNfeDocument(
    tenantId = "default",
    chaveAcesso: string,
    formato: "pdf" | "xml" = "pdf"
  ): Promise<{
    status: number;
    chaveAcesso: string;
    formato: "pdf" | "xml";
    contentType: string;
    body: string;
    bodyBytes?: Uint8Array;
  }> {
    if (this.preset.id !== "bling-v3") {
      throw new Error(
        `NF-e document download by access key is only supported for provider "bling-v3" (active: "${this.preset.id}").`
      );
    }
    const cleanKey = chaveAcesso.replace(/\D/g, "");
    if (!/^\d{44}$/.test(cleanKey)) {
      throw new Error("Invalid NF-e access key (chaveAcesso): expected exactly 44 numeric digits.");
    }

    const res = await this.proxy.forward({
      tenantId,
      method: "GET",
      pathWithQuery: `/nfe/documento/${encodeURIComponent(cleanKey)}?formato=${formato}`,
      headers: {
        accept: formato === "pdf" ? "application/pdf" : "application/xml",
      },
      bypassCache: true,
    });

    return {
      status: res.status,
      chaveAcesso: cleanKey,
      formato,
      contentType:
        res.headers["content-type"] ??
        (formato === "pdf" ? "application/pdf" : "application/xml; charset=utf-8"),
      body: res.body,
      ...(res.bodyBytes ? { bodyBytes: res.bodyBytes } : {}),
    };
  }

  private getCachedStatusName(tenantId: string, situacaoId: number | null): string | null {
    if (!situacaoId) return null;
    const cached = this.statusCache.get(tenantId);
    if (!cached) return null;
    return cached.result.statusesById[String(situacaoId)]?.nome ?? null;
  }

  private async fetchPaginated(
    tenantId: string,
    endpoint: string,
    maxPages: number,
    extraQuery: Record<string, string> = {}
  ): Promise<Array<Record<string, unknown>>> {
    const items: Array<Record<string, unknown>> = [];
    const pageSize = 100;

    for (let page = 1; page <= maxPages; page++) {
      const paginationParams: Record<string, string> =
        this.preset.paginationStyle === "offset"
          ? { limit: String(pageSize), offset: String((page - 1) * pageSize) }
          : this.preset.id === "conta-azul-v2"
            ? { pagina: String(page), tamanho_pagina: String(pageSize) }
            : { pagina: String(page), limite: String(pageSize) };

      const qs = new URLSearchParams({
        ...paginationParams,
        ...extraQuery,
      });

      const result = await this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: `${endpoint}?${qs.toString()}`,
        bypassCache: true,
      });

      if (result.status < 200 || result.status >= 300) {
        throw new Error(`Upstream ${endpoint} returned HTTP ${result.status}`);
      }

      const parsed = JSON.parse(result.body) as ErpListResponse;
      const batch = Array.isArray(parsed.data)
        ? parsed.data
        : Array.isArray(parsed.itens)
          ? parsed.itens
          : Array.isArray(parsed.items)
            ? parsed.items
            : [];
      items.push(...batch);

      if (batch.length < pageSize) {
        break;
      }
      const knownTotal =
        parsed.paginacao?.total ??
        parsed.paginacao?.total_itens ??
        parsed.totalItems ??
        parsed.total_itens ??
        parsed.itens_totais;
      if (knownTotal !== undefined && items.length >= Number(knownTotal)) {
        break;
      }
    }

    return items;
  }

  private async fetchByDateChunks(
    tenantId: string,
    endpoint: string,
    maxPages: number,
    sinceEpochMs: number | null,
    startParam: string,
    endParam: string | null,
    dateOnly = false,
    extraQuery: Record<string, string> = {}
  ): Promise<Array<Record<string, unknown>>> {
    if (sinceEpochMs === null) {
      return this.fetchPaginated(tenantId, endpoint, maxPages, extraQuery);
    }

    const isContaAzul = this.preset.id === "conta-azul-v2";
    const startStr = dateOnly
      ? formatBlingDate(sinceEpochMs)
      : isContaAzul
        ? formatContaAzulDateTime(sinceEpochMs)
        : formatBlingDateTime(sinceEpochMs);

    if (!endParam) {
      // Olist endpoints like /produtos?dataAlteracao=YYYY-MM-DD HH:mm:ss take a single lower-bound param
      return this.fetchPaginated(tenantId, endpoint, maxPages, {
        ...extraQuery,
        [startParam]: startStr,
      });
    }

    const endStr = dateOnly
      ? formatBlingDate(Date.now())
      : isContaAzul
        ? formatContaAzulDateTime(Date.now())
        : formatBlingDateTime(Date.now());

    const chunks = splitDateRangeIntoYearlyChunks(startStr, endStr);
    const all: Array<Record<string, unknown>> = [];
    for (const chunk of chunks) {
      const chunkStart = dateOnly
        ? chunk.start.slice(0, 10)
        : isContaAzul
          ? chunk.start.replace(" ", "T")
          : chunk.start;
      const chunkEnd = dateOnly
        ? chunk.end.slice(0, 10)
        : isContaAzul
          ? chunk.end.replace(" ", "T")
          : chunk.end;
      const batch = await this.fetchPaginated(tenantId, endpoint, maxPages, {
        ...extraQuery,
        [startParam]: chunkStart,
        [endParam]: chunkEnd,
      });
      all.push(...batch);
    }
    return all;
  }

  private async fetchDetailObject(
    tenantId: string,
    path: string
  ): Promise<Record<string, unknown> | null> {
    try {
      const res = await this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: path,
      });
      if (res.status < 200 || res.status >= 300) return null;
      const parsed = JSON.parse(res.body) as { data?: Record<string, unknown> };
      return parsed.data && typeof parsed.data === "object" ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private async syncProducts(
    tenantId: string,
    maxPages: number,
    sinceEpochMs: number | null,
    hydrateDetails = false,
    hydrateLimit = 50
  ): Promise<number> {
    const isOlist = this.preset.id === "olist-v3";
    const isContaAzul = this.preset.id === "conta-azul-v2";
    const items = await this.fetchByDateChunks(
      tenantId,
      this.preset.endpoints.products,
      maxPages,
      sinceEpochMs,
      isOlist ? "dataAlteracao" : isContaAzul ? "data_alteracao_de" : "dataAlteracaoInicial",
      isOlist ? null : isContaAzul ? "data_alteracao_ate" : "dataAlteracaoFinal",
      false
    );
    let hydrated = 0;
    for (const item of items) {
      let enriched = item;
      const hasNcm = Boolean(
        item.ncm || (item.tributacao as Record<string, unknown> | undefined)?.ncm
      );
      if (
        hydrateDetails &&
        this.preset.id === "bling-v3" &&
        !hasNcm &&
        hydrated < hydrateLimit
      ) {
        const id = resolveNumericEntityId(item);
        if (id > 0) {
          const detail = await this.fetchDetailObject(tenantId, `/produtos/${id}`);
          if (detail) {
            enriched = { ...item, ...detail };
            hydrated += 1;
          }
        }
      }
      await this.upsertProductFromApi(tenantId, enriched);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async syncContacts(
    tenantId: string,
    maxPages: number,
    sinceEpochMs: number | null
  ): Promise<number> {
    const isOlist = this.preset.id === "olist-v3";
    const isContaAzul = this.preset.id === "conta-azul-v2";
    const items = await this.fetchByDateChunks(
      tenantId,
      this.preset.endpoints.contacts,
      maxPages,
      sinceEpochMs,
      isOlist ? "dataAtualizacao" : isContaAzul ? "data_alteracao_de" : "dataAlteracaoInicial",
      isOlist ? null : isContaAzul ? "data_alteracao_ate" : "dataAlteracaoFinal",
      false
    );
    for (const item of items) {
      await this.upsertContactFromApi(tenantId, item);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async syncOrders(
    tenantId: string,
    maxPages: number,
    sinceEpochMs: number | null,
    hydrateDetails = false,
    hydrateLimit = 50
  ): Promise<number> {
    const isOlist = this.preset.id === "olist-v3";
    const isContaAzul = this.preset.id === "conta-azul-v2";
    // Per official Bling OpenAPI 3.0, /pedidos/vendas `dataAlteracaoInicial`/`Final` are `datetime` (`YYYY-MM-DD HH:mm:ss`)
    const items = await this.fetchByDateChunks(
      tenantId,
      this.preset.endpoints.orders,
      maxPages,
      sinceEpochMs,
      isOlist ? "dataAtualizacao" : isContaAzul ? "data_alteracao_de" : "dataAlteracaoInicial",
      isOlist ? null : isContaAzul ? "data_alteracao_ate" : "dataAlteracaoFinal",
      isOlist
    );
    let hydrated = 0;
    for (const item of items) {
      let enriched = item;
      const missingEnriched = !item.transporte && !item.notaFiscal;
      if (
        hydrateDetails &&
        this.preset.id === "bling-v3" &&
        missingEnriched &&
        hydrated < hydrateLimit
      ) {
        const id = resolveNumericEntityId(item);
        if (id > 0) {
          const detail = await this.fetchDetailObject(tenantId, `/pedidos/vendas/${id}`);
          if (detail) {
            enriched = { ...item, ...detail };
            hydrated += 1;
          }
        }
      }
      await this.upsertOrderFromApi(tenantId, enriched);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async syncInvoices(
    tenantId: string,
    maxPages: number,
    sinceEpochMs: number | null,
    opts: {
      includeNfce?: boolean;
      fullHistoryDays?: number;
      hydrateDetails?: boolean;
      hydrateLimit?: number;
    } = {}
  ): Promise<number> {
    const isOlist = this.preset.id === "olist-v3";
    const isContaAzul = this.preset.id === "conta-azul-v2";
    // Conta Azul GET /v1/notas-fiscais strictly requires data_inicial & data_final (YYYY-MM-DD).
    // Bling v359+ GET /nfe defaults to last 30 days unless dataEmissaoInicial/Final are passed.
    const effectiveSince =
      isContaAzul && sinceEpochMs === null
        ? Date.now() - 360 * 86_400_000
        : this.preset.id === "bling-v3" &&
            sinceEpochMs === null &&
            opts.fullHistoryDays &&
            opts.fullHistoryDays > 0
          ? Date.now() - opts.fullHistoryDays * 86_400_000
          : sinceEpochMs;
    const items = await this.fetchByDateChunks(
      tenantId,
      this.preset.endpoints.invoices,
      maxPages,
      effectiveSince,
      isOlist ? "dataInicial" : isContaAzul ? "data_inicial" : "dataEmissaoInicial",
      isOlist ? "dataFinal" : isContaAzul ? "data_final" : "dataEmissaoFinal",
      isOlist || isContaAzul
    );
    let hydrated = 0;
    const hydrateLimit = opts.hydrateLimit ?? 50;
    for (const item of items) {
      let enriched = item;
      if (
        opts.hydrateDetails &&
        this.preset.id === "bling-v3" &&
        !item.linkDanfe &&
        hydrated < hydrateLimit
      ) {
        const id = resolveNumericEntityId(item);
        if (id > 0) {
          const detail = await this.fetchDetailObject(tenantId, `/nfe/${id}`);
          if (detail) {
            enriched = { ...item, ...detail };
            hydrated += 1;
          }
        }
      }
      await this.upsertInvoiceFromApi(tenantId, enriched, "55");
    }

    let nfceCount = 0;
    if (this.preset.id === "bling-v3" && opts.includeNfce !== false) {
      try {
        const nfceItems = await this.fetchByDateChunks(
          tenantId,
          "/nfce",
          maxPages,
          effectiveSince,
          "dataEmissaoInicial",
          "dataEmissaoFinal",
          false
        );
        for (const item of nfceItems) {
          await this.upsertInvoiceFromApi(tenantId, item, "65");
        }
        nfceCount = nfceItems.length;
      } catch (err) {
        // Gracefully ignore 403/404 if account does not have NFC-e scope or module enabled
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("HTTP 403") && !msg.includes("HTTP 404")) {
          throw err;
        }
      }
    }

    const total = items.length + nfceCount;
    this.metrics.inc("syncItemsUpserted", total);
    return total;
  }

  private async upsertProductFromApi(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<void> {
    const id = resolveNumericEntityId(raw);
    if (!id) return;

    const estoque = raw.estoque as Record<string, unknown> | undefined;
    const precos = raw.precos as Record<string, unknown> | undefined;
    const hasStockField =
      (estoque !== undefined &&
        (estoque.saldoVirtualTotal !== undefined ||
          estoque.saldoFisicoTotal !== undefined)) ||
      raw.estoqueSaldo !== undefined ||
      raw.saldo !== undefined ||
      raw.saldoVirtualTotal !== undefined ||
      raw.saldoFisicoTotal !== undefined;

    const saldo = hasStockField
      ? Number(
          estoque?.saldoVirtualTotal ??
            estoque?.saldoFisicoTotal ??
            raw.estoqueSaldo ??
            raw.saldoVirtualTotal ??
            raw.saldoFisicoTotal ??
            raw.saldo ??
            0
        )
      : 0;
    const preco = Number(
      raw.valor_venda ?? raw.preco ?? precos?.preco ?? precos?.precoPromocional ?? 0
    );
    const rawStatus = String(raw.status ?? raw.situacao ?? "A").toUpperCase();
    const situacao =
      rawStatus === "INATIVO" ? "I" : rawStatus === "ATIVO" ? "A" : String(raw.situacao ?? "A");

    await this.store.upsertProduct(
      {
        tenantId,
        id,
        codigo: String(raw.codigo ?? raw.sku ?? ""),
        nome: String(raw.nome ?? raw.descricao ?? ""),
        preco: Number.isNaN(preco) ? 0 : preco,
        estoqueSaldo: Number.isNaN(saldo) ? 0 : saldo,
        situacao,
        tipo: String(raw.tipo ?? "P"),
        rawJson: JSON.stringify(raw),
        syncedAt: Date.now(),
      },
      { preserveExistingStock: !hasStockField }
    );
  }

  private async upsertContactFromApi(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<void> {
    const id = resolveNumericEntityId(raw);
    if (!id) return;

    const situacao =
      typeof raw.ativo === "boolean"
        ? raw.ativo
          ? "A"
          : "I"
        : String(raw.situacao ?? "A");

    await this.store.upsertContact({
      tenantId,
      id,
      nome: String(raw.nome ?? raw.nome_empresa ?? ""),
      numeroDocumento: String(raw.documento ?? raw.numeroDocumento ?? raw.cpfCnpj ?? ""),
      email: String(raw.email ?? ""),
      telefone: String(raw.telefone ?? raw.celular ?? ""),
      situacao,
      rawJson: JSON.stringify(raw),
      syncedAt: Date.now(),
    });
  }

  private async upsertOrderFromApi(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<void> {
    const id = resolveNumericEntityId(raw);
    if (!id) return;

    const contato = (raw.contato ?? raw.cliente) as Record<string, unknown> | undefined;
    const situacaoObj =
      typeof raw.situacao === "object" && raw.situacao !== null
        ? (raw.situacao as Record<string, unknown>)
        : undefined;
    const transporte = (raw.transporte ?? raw.transportador) as
      | Record<string, unknown>
      | undefined;
    const volumes = Array.isArray(transporte?.volumes)
      ? (transporte.volumes as Array<Record<string, unknown>>)
      : [];
    const notaFiscal = raw.notaFiscal as Record<string, unknown> | undefined;

    const tracking = String(
      volumes[0]?.codigoRastreamento ??
        transporte?.codigoRastreamento ??
        raw.codigoRastreamento ??
        ""
    );

    const situacaoId = situacaoObj?.id
      ? Number(situacaoObj.id)
      : typeof raw.situacao === "number"
        ? raw.situacao
        : null;

    const cachedStatusName = this.getCachedStatusName(tenantId, situacaoId);
    const rawSituacaoVal =
      situacaoObj?.descricao ??
      situacaoObj?.nome ??
      (typeof situacaoObj?.valor === "string" && situacaoObj.valor.trim()
        ? situacaoObj.valor
        : undefined) ??
      raw.situacaoValor ??
      raw.situacaoDescricao ??
      cachedStatusName ??
      (typeof raw.situacao === "string" ? raw.situacao : undefined);
    const situacaoValor = rawSituacaoVal !== undefined && rawSituacaoVal !== null
      ? String(rawSituacaoVal)
      : "";

    const total = Number(raw.total ?? raw.valor ?? raw.totalProdutos ?? 0);
    const contatoNumericId = contato ? resolveNumericEntityId(contato) : 0;

    await this.store.upsertOrder({
      tenantId,
      id,
      numero: String(raw.numero ?? raw.numeroPedido ?? ""),
      dataPedido: String(raw.data ?? raw.dataPedido ?? raw.dataCriacao ?? raw.criado_em ?? ""),
      contatoId: contatoNumericId > 0 ? contatoNumericId : null,
      contatoNome: String(contato?.nome ?? ""),
      contatoDocumento: String(
        contato?.documento ?? contato?.numeroDocumento ?? contato?.cpfCnpj ?? ""
      ),
      situacaoId,
      situacaoValor,
      total: Number.isNaN(total) ? 0 : total,
      codigoRastreamento: tracking,
      nfeChave: String(notaFiscal?.chaveAcesso ?? ""),
      nfeNumero: String(notaFiscal?.numero ?? ""),
      rawJson: JSON.stringify(raw),
      syncedAt: Date.now(),
    });
  }

  private async upsertInvoiceFromApi(
    tenantId: string,
    raw: Record<string, unknown>,
    model: "55" | "65" = "55"
  ): Promise<void> {
    const id = resolveNumericEntityId(raw);
    if (!id) return;

    const pedido = raw.pedido as Record<string, unknown> | undefined;
    const pedidoNumericId = pedido?.id
      ? resolveNumericEntityId(pedido)
      : raw.pedidoId
        ? Number(raw.pedidoId)
        : raw.idPedido
          ? Number(raw.idPedido)
          : raw.id_venda
            ? resolveNumericEntityId({ id: raw.id_venda })
            : 0;

    const rawWithModel =
      raw._modelo !== undefined ? raw : { ...raw, _modelo: model };

    await this.store.upsertInvoice({
      tenantId,
      id,
      numero: String(raw.numero_nota ?? raw.numero_nfse ?? raw.numero ?? ""),
      serie: String(raw.serie ?? ""),
      chaveAcesso: String(raw.chave_acesso ?? raw.chaveAcesso ?? ""),
      situacao: normalizeBlingInvoiceStatus(raw.status ?? raw.situacao ?? ""),
      pedidoId: Number.isSafeInteger(pedidoNumericId) && pedidoNumericId > 0 ? pedidoNumericId : null,
      valorNota: Number(raw.valor_total ?? raw.valorNota ?? raw.valor ?? 0),
      dataEmissao: String(raw.data_emissao ?? raw.data_competencia ?? raw.dataEmissao ?? ""),
      linkDanfe: String(raw.linkDanfe ?? ""),
      rawJson: JSON.stringify(rawWithModel),
      syncedAt: Date.now(),
    });
  }

  private async syncAccountsPayable(
    tenantId: string,
    maxPages: number,
    sinceEpochMs: number | null
  ): Promise<number> {
    const endpoint = this.preset.endpoints.accountsPayable;
    if (!endpoint) return 0;
    // Per official Bling OpenAPI 3.0, GET /contas/pagar uses dataVencimentoInicial/Final
    // (NOT dataInicial/dataFinal, which do not exist on /contas/pagar!)
    const isBling = this.preset.id === "bling-v3";
    const items = await this.fetchByDateChunks(
      tenantId,
      endpoint,
      maxPages,
      sinceEpochMs,
      isBling ? "dataVencimentoInicial" : "dataInicial",
      isBling ? "dataVencimentoFinal" : "dataFinal",
      true
    );
    for (const item of items) {
      await this.upsertAccountPayableFromApi(tenantId, item);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async syncAccountsReceivable(
    tenantId: string,
    maxPages: number,
    sinceEpochMs: number | null,
    dateFilterType?: "E" | "V" | "R"
  ): Promise<number> {
    const endpoint = this.preset.endpoints.accountsReceivable;
    if (!endpoint) return 0;
    const extraQuery: Record<string, string> = {};
    if (this.preset.id === "bling-v3" && dateFilterType) {
      extraQuery.tipoFiltroData = dateFilterType;
    }
    const items = await this.fetchByDateChunks(
      tenantId,
      endpoint,
      maxPages,
      sinceEpochMs,
      "dataInicial",
      "dataFinal",
      true,
      extraQuery
    );
    for (const item of items) {
      await this.upsertAccountReceivableFromApi(tenantId, item);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async upsertAccountPayableFromApi(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<void> {
    const record = toSyncedAccountRecord(tenantId, raw);
    if (!record) return;
    await this.store.upsertAccountPayable(record);
  }

  private async upsertAccountReceivableFromApi(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<void> {
    const record = toSyncedAccountRecord(tenantId, raw);
    if (!record) return;
    await this.store.upsertAccountReceivable(record);
  }
}

function normalizeAccountStatus(raw: unknown): string {
  if (typeof raw === "object" && raw !== null) {
    const obj = raw as Record<string, unknown>;
    return String(obj.descricao ?? obj.valor ?? obj.nome ?? obj.id ?? "");
  }
  if (typeof raw === "number") {
    const map: Record<number, string> = {
      1: "Em aberto",
      2: "Pago",
      3: "Parcialmente pago",
      4: "Devolvido",
      5: "Cancelado",
    };
    return map[raw] ?? String(raw);
  }
  return String(raw ?? "");
}

function toSyncedAccountRecord(tenantId: string, raw: Record<string, unknown>) {
  const id = resolveNumericEntityId(raw);
  if (!id) return null;

  const contato = (raw.contato ?? raw.fornecedor ?? raw.cliente) as
    | Record<string, unknown>
    | undefined;
  const formaPagamento = raw.formaPagamento as Record<string, unknown> | undefined;
  const categoria = raw.categoria as Record<string, unknown> | undefined;

  const contatoId = contato ? resolveNumericEntityId(contato) : 0;
  const formaPagamentoId = formaPagamento
    ? resolveNumericEntityId(formaPagamento)
    : Number(raw.formaPagamentoId ?? raw.forma_pagamento_id ?? 0);
  const categoriaId = categoria
    ? resolveNumericEntityId(categoria)
    : Number(raw.categoriaId ?? raw.categoria_id ?? 0);

  const valor = Number(raw.valor ?? raw.valorOriginal ?? 0);
  const saldo =
    raw.saldo !== undefined && raw.saldo !== null ? Number(raw.saldo) : valor;

  return {
    tenantId,
    id,
    contatoId: contatoId > 0 ? contatoId : null,
    contatoNome: String(contato?.nome ?? raw.contatoNome ?? raw.contato_nome ?? ""),
    situacao: normalizeAccountStatus(raw.situacao ?? raw.status ?? ""),
    vencimento: String(
      raw.vencimento ?? raw.dataVencimento ?? raw.data_vencimento ?? ""
    ),
    dataEmissao: String(
      raw.dataEmissao ?? raw.data_emissao ?? raw.dataCompetencia ?? ""
    ),
    valor: Number.isNaN(valor) ? 0 : valor,
    saldo: Number.isNaN(saldo) ? 0 : saldo,
    historico: String(raw.historico ?? raw.descricao ?? raw.observacoes ?? ""),
    formaPagamentoId:
      Number.isSafeInteger(formaPagamentoId) && formaPagamentoId > 0
        ? formaPagamentoId
        : null,
    categoriaId:
      Number.isSafeInteger(categoriaId) && categoriaId > 0 ? categoriaId : null,
    rawJson: JSON.stringify(raw),
    syncedAt: Date.now(),
  };
}

function filterModuleStatuses(
  full: BlingModuleStatusesResult,
  modulo?: string
): BlingModuleStatusesResult {
  const query = (modulo ?? "").trim().toLowerCase();
  if (!query) return full;
  const filteredModules = full.modules.filter(
    (m) =>
      m.nome.toLowerCase().includes(query) ||
      m.descricao.toLowerCase().includes(query) ||
      String(m.id) === query
  );
  const statusesById: Record<string, BlingModuleStatusEntry> = {};
  for (const m of filteredModules) {
    for (const s of m.situacoes) {
      statusesById[String(s.id)] = s;
    }
  }
  return {
    ...full,
    modules: filteredModules,
    statusesById,
  };
}

