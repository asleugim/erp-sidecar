import crypto from "node:crypto";
import type { ErpProviderId } from "../config.js";
import type { MetricsRegistry } from "../core/metrics.js";
import type { BlingGatewayProxy } from "../core/proxy.js";
import type { BlingWebhookPayload } from "../core/webhook-hub.js";
import {
  computeContaAzulInstallmentStatus,
  getBrasiliaDateIso,
} from "../providers/conta-azul-v2.js";
import {
  blingV3Preset,
  getProviderPreset,
  type ErpProviderPreset,
} from "../providers/index.js";
import {
  normalizeOlistInvoiceStatus,
  normalizeOlistOrderStatus,
} from "../providers/olist-v3.js";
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

function formatOlistDateTime(epochMs: number): string {
  // Olist ERP API v3 expects `YYYY-MM-DD HH:mm:ss` in America/Sao_Paulo (GMT-3)
  return new Date(epochMs - 3 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 19);
}

function formatBlingDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/**
 * Derives a deterministic positive safe integer ID for mirror storage.
 * - Bling / Olist already provide numeric IDs (`raw.id`)
 * - Conta Azul v2 uses UUID strings as canonical identity across REST lists,
 *   REST details, webhooks (`pessoa.*`, `parcela.*`), and nested references
 *   (`cliente.id`, `fornecedor.id`). Always hash canonical string `raw.id` BEFORE
 *   checking `id_legado` so REST lists, details, webhooks, and SQL JOINs map to
 *   the exact same deterministic numeric ID (preserving UUID + `id_legado` in `rawJson`).
 */
export function resolveNumericEntityId(raw: Record<string, unknown>): number {
  const rawId = raw.id;
  if (typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId > 0) {
    return rawId;
  }
  if (typeof rawId === "string") {
    const trimmed = rawId.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsedNum = Number(trimmed);
      if (Number.isSafeInteger(parsedNum) && parsedNum > 0) {
        return parsedNum;
      }
    }
    if (trimmed.length > 0) {
      const hex = crypto.createHash("sha256").update(trimmed, "utf8").digest("hex").slice(0, 12);
      const parsed = Number.parseInt(hex, 16);
      return (parsed % 900_000_000_000) + 1;
    }
  }
  const legacy = Number(raw.id_legado ?? raw.id_servico);
  if (Number.isSafeInteger(legacy) && legacy > 0) {
    return legacy;
  }
  const seed = String(
    raw.chave_acesso ?? raw.numero_nota ?? raw.numero_nfse ?? raw.codigo ?? ""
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
        cpfCnpj?: string;
        cnpj?: string;
        documento?: string;
        data?: Record<string, unknown>;
      };
      const companyId = String(
        parsed.id_empresa ??
          parsed.data?.id ??
          parsed.data?.companyId ??
          parsed.id ??
          parsed.cpfCnpj ??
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

    if (event === "product.price_updated") {
      const productId =
        resolveNumericEntityId(data) ||
        Number(data.idProduto ?? data.id_produto ?? 0);
      const rawPrice = data.preco_atual ?? data.preco ?? data.preco_promocional_atual;
      const preco = Number(rawPrice ?? NaN);
      if (productId > 0 && Number.isFinite(preco)) {
        await this.store.updateProductPrice(tenantId, productId, preco);
        this.metrics.inc("syncItemsUpserted");
      }
      return;
    }

    if (event === "order.tracking_updated") {
      const orderId = Number(
        data.id_origem ?? data.idPedido ?? data.id_pedido ?? data.pedido_id ?? data.id ?? 0
      );
      const tracking = String(
        data.codigo_rastreamento ?? data.codigoRastreamento ?? ""
      ).trim();
      if (orderId > 0 && tracking) {
        await this.store.updateOrderTracking(tenantId, orderId, tracking);
        this.metrics.inc("syncItemsUpserted");
      }
      return;
    }

    if (event.startsWith("product.") || event.startsWith("produto.")) {
      const id = resolveNumericEntityId(data);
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
      const productId = Number(
        produtoObj?.id ?? data.idProduto ?? data.produtoId ?? data.id ?? 0
      );
      // Bling v359 (2026-12-16) added `produto.codigo` (SKU) to stock/virtual_stock webhooks;
      // Olist `atualizacao_estoque` sends `sku` directly on each item.
      const rawSku = produtoObj?.codigo ?? data.sku ?? data.codigo;
      const productSku =
        typeof rawSku === "string" && rawSku.trim() ? rawSku.trim() : undefined;
      const saldo = Number(
        data.disponivel ??
          data.saldoVirtualTotal ??
          data.saldoFisicoTotal ??
          data.saldo ??
          NaN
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
      const id = resolveNumericEntityId(data);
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
      // Conta Azul financial installment webhooks (`parcela.criada`, `parcela.atualizada`, `parcela.excluida`).
      // Route into `sync_accounts_payable` (DESPESA) or `sync_accounts_receivable` (RECEITA).
      const evento = data.evento as Record<string, unknown> | undefined;
      const tipo = String(evento?.tipo ?? data.tipo ?? "").toUpperCase();
      const isPayable = tipo === "DESPESA" || tipo === "PAGAR";
      const id = resolveNumericEntityId(data);

      if (event.endsWith(".excluida") || isDeleted) {
        if (id > 0) {
          // Idempotent delete by parcel ID (Conta Azul docs note parcela.excluida can arrive twice)
          if (isPayable) {
            await this.store.deleteAccountPayable(tenantId, id);
          } else {
            await this.store.deleteAccountReceivable(tenantId, id);
          }
          this.metrics.inc("syncItemsUpserted");
        }
        return;
      }

      const enriched: Record<string, unknown> = {
        ...data,
        status_calculado:
          typeof data.status_calculado === "string" && data.status_calculado
            ? data.status_calculado
            : computeContaAzulInstallmentStatus(data),
      };
      if (isPayable) {
        await this.upsertAccountPayableFromApi(tenantId, enriched);
      } else {
        await this.upsertAccountReceivableFromApi(tenantId, enriched);
      }
      this.metrics.inc("syncItemsUpserted");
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
    const isOlist = this.preset.id === "olist-v3";
    const startStr = dateOnly
      ? isContaAzul || isOlist
        ? getBrasiliaDateIso(sinceEpochMs)
        : formatBlingDate(sinceEpochMs)
      : isContaAzul
        ? formatContaAzulDateTime(sinceEpochMs)
        : isOlist
          ? formatOlistDateTime(sinceEpochMs)
          : formatBlingDateTime(sinceEpochMs);

    if (!endParam) {
      // Olist endpoints like /produtos?dataAlteracao=YYYY-MM-DD HH:mm:ss take a single lower-bound param (BRT)
      return this.fetchPaginated(tenantId, endpoint, maxPages, {
        ...extraQuery,
        [startParam]: startStr,
      });
    }

    const endStr = dateOnly
      ? isContaAzul || isOlist
        ? getBrasiliaDateIso(Date.now())
        : formatBlingDate(Date.now())
      : isContaAzul
        ? formatContaAzulDateTime(Date.now())
        : isOlist
          ? formatOlistDateTime(Date.now())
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
      const parsed = JSON.parse(res.body) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)) {
          return parsed.data as Record<string, unknown>;
        }
        return parsed;
      }
      return null;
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
      const fiscalObj = item.fiscal as Record<string, unknown> | undefined;
      const fiscalNcm = fiscalObj?.ncm as Record<string, unknown> | undefined;
      const hasNcm = Boolean(
        item.ncm ||
          (item.tributacao as Record<string, unknown> | undefined)?.ncm ||
          fiscalNcm?.codigo
      );
      if (hydrateDetails && !hasNcm && hydrated < hydrateLimit) {
        if (this.preset.id === "bling-v3") {
          const id = resolveNumericEntityId(item);
          if (id > 0) {
            const detail = await this.fetchDetailObject(tenantId, `/produtos/${id}`);
            if (detail) {
              enriched = { ...item, ...detail };
              hydrated += 1;
            }
          }
        } else if (isOlist) {
          const id = resolveNumericEntityId(item);
          if (id > 0) {
            const detail = await this.fetchDetailObject(tenantId, `/produtos/${id}`);
            if (detail) {
              enriched = { ...item, ...detail };
              hydrated += 1;
            }
          }
        } else if (isContaAzul && typeof item.id === "string" && item.id.trim()) {
          const detail = await this.fetchDetailObject(
            tenantId,
            `/v1/produtos/${encodeURIComponent(item.id.trim())}`
          );
          if (detail) {
            enriched = { ...item, ...detail };
            hydrated += 1;
          }
        }
      }
      await this.upsertProductFromApi(tenantId, enriched);
    }

    // Olist ERP API v3 `GET /produtos` omits real stock balances (`estoque: { localizacao }` only).
    // Fetch consolidated stock balances from `GET /estoque` (`idProduto`, `disponivel`, `saldo`).
    if (isOlist) {
      try {
        const stockItems = await this.fetchByDateChunks(
          tenantId,
          "/estoque",
          maxPages,
          sinceEpochMs,
          "dataAlteracao",
          null,
          false
        );
        for (const stock of stockItems) {
          const productId = Number(stock.idProduto ?? stock.id ?? 0);
          const saldo = Number(stock.disponivel ?? stock.saldo ?? NaN);
          const sku = typeof stock.sku === "string" ? stock.sku : undefined;
          if (productId > 0 && Number.isFinite(saldo)) {
            await this.store.updateProductStock(tenantId, productId, saldo, sku);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("HTTP 403") && !msg.includes("HTTP 404")) {
          throw err;
        }
      }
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
    // Per official Bling OpenAPI 3.0 & Olist API v3, both use datetime (`YYYY-MM-DD HH:mm:ss`)
    const items = await this.fetchByDateChunks(
      tenantId,
      this.preset.endpoints.orders,
      maxPages,
      sinceEpochMs,
      isOlist ? "dataAtualizacao" : isContaAzul ? "data_alteracao_de" : "dataAlteracaoInicial",
      isOlist ? null : isContaAzul ? "data_alteracao_ate" : "dataAlteracaoFinal",
      false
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

    const estoque =
      raw.estoque && typeof raw.estoque === "object"
        ? (raw.estoque as Record<string, unknown>)
        : undefined;
    const precos = raw.precos as Record<string, unknown> | undefined;
    const hasStockField =
      (estoque !== undefined &&
        (estoque.saldoVirtualTotal !== undefined ||
          estoque.saldoFisicoTotal !== undefined ||
          estoque.quantidade_disponivel !== undefined ||
          estoque.quantidade_total !== undefined ||
          estoque.quantidade !== undefined)) ||
      typeof raw.estoque === "number" ||
      raw.estoqueSaldo !== undefined ||
      raw.disponivel !== undefined ||
      raw.saldo !== undefined ||
      raw.saldoVirtualTotal !== undefined ||
      raw.saldoFisicoTotal !== undefined;

    const saldo = hasStockField
      ? Number(
          estoque?.saldoVirtualTotal ??
            estoque?.saldoFisicoTotal ??
            estoque?.quantidade_disponivel ??
            estoque?.quantidade_total ??
            estoque?.quantidade ??
            (typeof raw.estoque === "number" ? raw.estoque : undefined) ??
            raw.estoqueSaldo ??
            raw.disponivel ??
            raw.saldoVirtualTotal ??
            raw.saldoFisicoTotal ??
            raw.saldo ??
            0
        )
      : 0;
    const preco = Number(
      raw.valor_venda ??
        estoque?.valor_venda ??
        raw.preco_atual ??
        raw.preco ??
        precos?.preco ??
        precos?.precoPromocional ??
        0
    );
    const rawStatus =
      typeof raw.ativo === "boolean"
        ? raw.ativo
          ? "ATIVO"
          : "INATIVO"
        : String(raw.status ?? raw.situacao ?? "A").toUpperCase();
    const situacao =
      rawStatus === "INATIVO" ? "I" : rawStatus === "ATIVO" ? "A" : String(raw.situacao ?? "A");

    await this.store.upsertProduct(
      {
        tenantId,
        id,
        codigo: String(raw.codigo ?? raw.codigo_sku ?? raw.sku ?? ""),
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

    const rawSituacao = String(raw.situacao ?? "A").toUpperCase();
    // Olist ERP uses "B" for regular Active contacts ("A" = Active with system access)
    const situacao =
      typeof raw.ativo === "boolean"
        ? raw.ativo
          ? "A"
          : "I"
        : this.preset.id === "olist-v3" && rawSituacao === "B"
          ? "A"
          : String(raw.situacao ?? "A");

    const rawDoc = String(
      raw.documento ?? raw.numeroDocumento ?? raw.cpfCnpj ?? raw.cpf_cnpj ?? ""
    );
    // Conta Azul webhooks send punctuation-formatted CPF/CNPJ; normalize digits when formatted
    const normalizedDoc =
      this.preset.id === "conta-azul-v2" && /[.\-/]/.test(rawDoc)
        ? rawDoc.replace(/\D/g, "")
        : rawDoc;

    await this.store.upsertContact({
      tenantId,
      id,
      nome: String(raw.nome ?? raw.nome_empresa ?? ""),
      numeroDocumento: normalizedDoc,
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
    const rastreamento = raw.rastreamento as Record<string, unknown> | undefined;
    const volumes = Array.isArray(transporte?.volumes)
      ? (transporte.volumes as Array<Record<string, unknown>>)
      : [];
    const notaFiscal = (raw.notaFiscal ?? raw.nota_fiscal) as
      | Record<string, unknown>
      | undefined;

    const tracking = String(
      volumes[0]?.codigoRastreamento ??
        transporte?.codigoRastreamento ??
        rastreamento?.codigo ??
        raw.codigoRastreamento ??
        raw.codigo_rastreamento ??
        ""
    );

    const situacaoId = situacaoObj?.id
      ? Number(situacaoObj.id)
      : typeof raw.situacao === "number"
        ? raw.situacao
        : typeof raw.situacao_atual === "number"
          ? raw.situacao_atual
          : null;

    const cachedStatusName = this.getCachedStatusName(tenantId, situacaoId);
    const olistStatusName =
      this.preset.id === "olist-v3"
        ? normalizeOlistOrderStatus(raw.situacao_atual ?? raw.situacao)
        : undefined;
    const rawSituacaoVal =
      situacaoObj?.descricao ??
      situacaoObj?.nome ??
      (typeof situacaoObj?.valor === "string" && situacaoObj.valor.trim()
        ? situacaoObj.valor
        : undefined) ??
      raw.situacaoValor ??
      raw.situacaoDescricao ??
      (typeof raw.situacao_atual === "string" && raw.situacao_atual.trim()
        ? raw.situacao_atual
        : undefined) ??
      (olistStatusName && olistStatusName.trim() ? olistStatusName : undefined) ??
      cachedStatusName ??
      (typeof raw.situacao === "string" ? raw.situacao : undefined);
    const situacaoValor =
      rawSituacaoVal !== undefined && rawSituacaoVal !== null ? String(rawSituacaoVal) : "";

    const total = Number(
      raw.valorTotalPedido ??
        raw.valor_total ??
        raw.total ??
        raw.valor ??
        raw.valorTotalProdutos ??
        raw.totalProdutos ??
        0
    );
    const contatoNumericId = contato ? resolveNumericEntityId(contato) : 0;

    await this.store.upsertOrder({
      tenantId,
      id,
      numero: String(raw.numero ?? raw.numeroPedido ?? raw.numero_pedido ?? ""),
      dataPedido: String(raw.data ?? raw.dataPedido ?? raw.dataCriacao ?? raw.criado_em ?? ""),
      contatoId: contatoNumericId > 0 ? contatoNumericId : null,
      contatoNome: String(contato?.nome ?? ""),
      contatoDocumento: String(
        contato?.documento ??
          contato?.numeroDocumento ??
          contato?.cpfCnpj ??
          contato?.cpf_cnpj ??
          ""
      ),
      situacaoId,
      situacaoValor,
      total: Number.isNaN(total) ? 0 : total,
      codigoRastreamento: tracking,
      nfeChave: String(notaFiscal?.chaveAcesso ?? notaFiscal?.chave_acesso ?? ""),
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
    const origem = raw.origem as Record<string, unknown> | undefined;
    const origemPedidoId =
      origem &&
      (origem.tipo === undefined || String(origem.tipo).toLowerCase() === "venda") &&
      origem.id !== undefined
        ? resolveNumericEntityId({ id: origem.id })
        : 0;
    const pedidoNumericId = pedido?.id
      ? resolveNumericEntityId(pedido)
      : raw.pedidoId
        ? Number(raw.pedidoId)
        : raw.pedido_id
          ? Number(raw.pedido_id)
          : raw.idPedido
            ? Number(raw.idPedido)
            : origemPedidoId > 0
              ? origemPedidoId
              : raw.id_venda
                ? resolveNumericEntityId({ id: raw.id_venda })
                : 0;

    const rawWithModel =
      raw._modelo !== undefined ? raw : { ...raw, _modelo: model };

    const normalizedInvoiceStatus =
      this.preset.id === "olist-v3"
        ? normalizeOlistInvoiceStatus(raw.situacao ?? raw.status ?? "")
        : normalizeBlingInvoiceStatus(raw.status ?? raw.situacao ?? "");

    await this.store.upsertInvoice({
      tenantId,
      id,
      numero: String(raw.numero_nota ?? raw.numero_nfse ?? raw.numero ?? ""),
      serie: String(raw.serie ?? ""),
      chaveAcesso: String(raw.chave_acesso ?? raw.chaveAcesso ?? ""),
      situacao: normalizedInvoiceStatus,
      pedidoId:
        Number.isSafeInteger(pedidoNumericId) && pedidoNumericId > 0 ? pedidoNumericId : null,
      valorNota: Number(raw.valor_total ?? raw.valorNota ?? raw.valor ?? 0),
      dataEmissao: String(raw.data_emissao ?? raw.data_competencia ?? raw.dataEmissao ?? ""),
      linkDanfe: String(raw.danfe_url ?? raw.linkDanfe ?? ""),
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

    if (this.preset.id === "conta-azul-v2") {
      const items = await this.fetchContaAzulFinancialPages(
        tenantId,
        endpoint,
        maxPages,
        sinceEpochMs
      );
      for (const item of items) {
        await this.upsertAccountPayableFromApi(tenantId, {
          ...item,
          status_calculado: computeContaAzulInstallmentStatus(item),
        });
      }
      this.metrics.inc("syncItemsUpserted", items.length);
      return items.length;
    }

    if (this.preset.id === "olist-v3") {
      // Olist GET /contas-pagar filters by dataInicialVencimento / dataFinalVencimento (YYYY-MM-DD)
      const items = await this.fetchByDateChunks(
        tenantId,
        endpoint,
        maxPages,
        sinceEpochMs,
        "dataInicialVencimento",
        "dataFinalVencimento",
        true
      );
      for (const item of items) {
        await this.upsertAccountPayableFromApi(tenantId, item);
      }
      this.metrics.inc("syncItemsUpserted", items.length);
      return items.length;
    }

    // Per official Bling OpenAPI 3.0, GET /contas/pagar uses dataVencimentoInicial/Final
    // (NOT dataInicial/dataFinal, which do not exist on /contas/pagar!)
    const items = await this.fetchByDateChunks(
      tenantId,
      endpoint,
      maxPages,
      sinceEpochMs,
      "dataVencimentoInicial",
      "dataVencimentoFinal",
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

    if (this.preset.id === "conta-azul-v2") {
      const items = await this.fetchContaAzulFinancialPages(
        tenantId,
        endpoint,
        maxPages,
        sinceEpochMs
      );
      for (const item of items) {
        await this.upsertAccountReceivableFromApi(tenantId, {
          ...item,
          status_calculado: computeContaAzulInstallmentStatus(item),
        });
      }
      this.metrics.inc("syncItemsUpserted", items.length);
      return items.length;
    }

    if (this.preset.id === "olist-v3") {
      // Olist GET /contas-receber supports `dataAtualizacao` (BRT datetime) for incremental
      // and `dataInicialVencimento`/`dataFinalVencimento` (or unfiltered) for full sync.
      const items =
        sinceEpochMs !== null
          ? await this.fetchByDateChunks(
              tenantId,
              endpoint,
              maxPages,
              sinceEpochMs,
              "dataAtualizacao",
              null,
              false
            )
          : await this.fetchPaginated(tenantId, endpoint, maxPages);
      for (const item of items) {
        await this.upsertAccountReceivableFromApi(tenantId, item);
      }
      this.metrics.inc("syncItemsUpserted", items.length);
      return items.length;
    }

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

  /**
   * Conta Azul `GET /v1/financeiro/contas-a-pagar` and `contas-a-receber` strictly require
   * at least one complete date pair (`data_vencimento_*`, `data_criacao_*`, or `data_alteracao_*`)
   * spanning <= 365 days.
   */
  private async fetchContaAzulFinancialPages(
    tenantId: string,
    endpoint: string,
    maxPages: number,
    sinceEpochMs: number | null
  ): Promise<Array<Record<string, unknown>>> {
    if (sinceEpochMs !== null) {
      return this.fetchByDateChunks(
        tenantId,
        endpoint,
        maxPages,
        sinceEpochMs,
        "data_alteracao_de",
        "data_alteracao_ate",
        false
      );
    }
    // Full sync: query a safe 360-day due-date window (-180d .. +180d in BRT)
    const fromDay = getBrasiliaDateIso(Date.now() - 180 * 86_400_000);
    const toDay = getBrasiliaDateIso(Date.now() + 180 * 86_400_000);
    return this.fetchPaginated(tenantId, endpoint, maxPages, {
      data_vencimento_de: fromDay,
      data_vencimento_ate: toDay,
    });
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
  const categorias = Array.isArray(raw.categorias)
    ? (raw.categorias as Array<Record<string, unknown>>)
    : [];
  const evento = raw.evento as Record<string, unknown> | undefined;
  const rateio = Array.isArray(evento?.rateio)
    ? (evento.rateio as Array<Record<string, unknown>>)
    : [];
  const valorComposicao = raw.valor_composicao as Record<string, unknown> | undefined;

  const contatoId = contato ? resolveNumericEntityId(contato) : 0;
  const formaPagamentoId = formaPagamento
    ? resolveNumericEntityId(formaPagamento)
    : Number(raw.formaPagamentoId ?? raw.forma_pagamento_id ?? 0);
  const firstCategoriaObj = categoria ?? categorias[0];
  const categoriaId = firstCategoriaObj
    ? resolveNumericEntityId(firstCategoriaObj)
    : rateio[0]?.id_categoria
      ? resolveNumericEntityId({ id: rateio[0].id_categoria })
      : Number(raw.categoriaId ?? raw.categoria_id ?? 0);

  const valor = Number(
    raw.valor ??
      raw.valorOriginal ??
      raw.total ??
      valorComposicao?.valor_liquido ??
      valorComposicao?.valor_bruto ??
      0
  );
  const saldo =
    raw.saldo !== undefined && raw.saldo !== null
      ? Number(raw.saldo)
      : raw.nao_pago !== undefined && raw.nao_pago !== null
        ? Number(raw.nao_pago)
        : valor;

  return {
    tenantId,
    id,
    contatoId: contatoId > 0 ? contatoId : null,
    contatoNome: String(contato?.nome ?? raw.contatoNome ?? raw.contato_nome ?? ""),
    situacao: normalizeAccountStatus(
      raw.status_calculado ?? raw.situacao ?? raw.status_traduzido ?? raw.status ?? ""
    ),
    vencimento: String(
      raw.vencimento ?? raw.dataVencimento ?? raw.data_vencimento ?? ""
    ),
    dataEmissao: String(
      raw.dataEmissao ??
        raw.data_emissao ??
        raw.dataCompetencia ??
        raw.data_competencia ??
        evento?.data_competencia ??
        raw.data ??
        ""
    ),
    valor: Number.isNaN(valor) ? 0 : valor,
    saldo: Number.isNaN(saldo) ? 0 : saldo,
    historico: String(raw.historico ?? raw.descricao ?? raw.observacoes ?? raw.nota ?? ""),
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

