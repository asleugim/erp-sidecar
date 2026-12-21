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

    try {
      // Best-effort companyId discovery for multi-tenant webhook auto-routing
      await this.discoverCompanyBinding(tenantId);

      if (resource === "all" || resource === "products") {
        try {
          synced.products = await this.syncProducts(
            tenantId,
            maxPagesPerResource,
            sinceEpochMs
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
            sinceEpochMs
          );
        } catch (err) {
          errors.push(`orders: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (resource === "all" || resource === "invoices") {
        try {
          synced.invoices = await this.syncInvoices(
            tenantId,
            maxPagesPerResource,
            sinceEpochMs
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
              sinceEpochMs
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
      const saldo = Number(
        data.saldoVirtualTotal ?? data.saldoFisicoTotal ?? data.saldo ?? NaN
      );
      if (productId > 0 && !Number.isNaN(saldo)) {
        await this.store.updateProductStock(tenantId, productId, saldo);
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
      if (isDeleted && id > 0) {
        await this.store.deleteInvoice(tenantId, id);
      } else {
        await this.upsertInvoiceFromApi(tenantId, data);
      }
      this.metrics.inc("syncItemsUpserted");
    }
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
    dateOnly = false
  ): Promise<Array<Record<string, unknown>>> {
    if (sinceEpochMs === null) {
      return this.fetchPaginated(tenantId, endpoint, maxPages);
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
        [startParam]: chunkStart,
        [endParam]: chunkEnd,
      });
      all.push(...batch);
    }
    return all;
  }

  private async syncProducts(
    tenantId: string,
    maxPages: number,
    sinceEpochMs: number | null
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
    for (const item of items) {
      await this.upsertProductFromApi(tenantId, item);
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
    sinceEpochMs: number | null
  ): Promise<number> {
    const isOlist = this.preset.id === "olist-v3";
    const isContaAzul = this.preset.id === "conta-azul-v2";
    const items = await this.fetchByDateChunks(
      tenantId,
      this.preset.endpoints.orders,
      maxPages,
      sinceEpochMs,
      isOlist ? "dataAtualizacao" : isContaAzul ? "data_alteracao_de" : "dataAlteracaoInicial",
      isOlist ? null : isContaAzul ? "data_alteracao_ate" : "dataAlteracaoFinal",
      !isContaAzul
    );
    for (const item of items) {
      await this.upsertOrderFromApi(tenantId, item);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async syncInvoices(
    tenantId: string,
    maxPages: number,
    sinceEpochMs: number | null
  ): Promise<number> {
    const isOlist = this.preset.id === "olist-v3";
    const isContaAzul = this.preset.id === "conta-azul-v2";
    // Conta Azul GET /v1/notas-fiscais strictly requires data_inicial & data_final (YYYY-MM-DD)
    const effectiveSince =
      isContaAzul && sinceEpochMs === null
        ? Date.now() - 360 * 86_400_000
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
    for (const item of items) {
      await this.upsertInvoiceFromApi(tenantId, item);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async upsertProductFromApi(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<void> {
    const id = resolveNumericEntityId(raw);
    if (!id) return;

    const estoque = raw.estoque as Record<string, unknown> | undefined;
    const precos = raw.precos as Record<string, unknown> | undefined;
    const saldo = Number(
      estoque?.saldoVirtualTotal ??
        estoque?.saldoFisicoTotal ??
        raw.estoqueSaldo ??
        raw.saldo ??
        0
    );
    const preco = Number(
      raw.valor_venda ?? raw.preco ?? precos?.preco ?? precos?.precoPromocional ?? 0
    );
    const rawStatus = String(raw.status ?? raw.situacao ?? "A").toUpperCase();
    const situacao =
      rawStatus === "INATIVO" ? "I" : rawStatus === "ATIVO" ? "A" : String(raw.situacao ?? "A");

    await this.store.upsertProduct({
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
    });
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

    const situacaoValor = String(
      situacaoObj?.descricao ??
        situacaoObj?.valor ??
        situacaoObj?.nome ??
        raw.situacaoValor ??
        raw.situacaoDescricao ??
        (typeof raw.situacao === "string" || typeof raw.situacao === "number"
          ? String(raw.situacao)
          : "")
    );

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
    raw: Record<string, unknown>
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

    await this.store.upsertInvoice({
      tenantId,
      id,
      numero: String(raw.numero_nota ?? raw.numero_nfse ?? raw.numero ?? ""),
      serie: String(raw.serie ?? "1"),
      chaveAcesso: String(raw.chave_acesso ?? raw.chaveAcesso ?? ""),
      situacao: String(raw.status ?? raw.situacao ?? ""),
      pedidoId: Number.isSafeInteger(pedidoNumericId) && pedidoNumericId > 0 ? pedidoNumericId : null,
      valorNota: Number(raw.valor_total ?? raw.valorNota ?? raw.valor ?? 0),
      dataEmissao: String(raw.data_emissao ?? raw.data_competencia ?? raw.dataEmissao ?? ""),
      linkDanfe: String(raw.linkDanfe ?? ""),
      rawJson: JSON.stringify(raw),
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
    const items = await this.fetchByDateChunks(
      tenantId,
      endpoint,
      maxPages,
      sinceEpochMs,
      "dataInicial",
      "dataFinal",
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
    sinceEpochMs: number | null
  ): Promise<number> {
    const endpoint = this.preset.endpoints.accountsReceivable;
    if (!endpoint) return 0;
    const items = await this.fetchByDateChunks(
      tenantId,
      endpoint,
      maxPages,
      sinceEpochMs,
      "dataInicial",
      "dataFinal",
      true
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

