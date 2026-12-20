import type { MetricsRegistry } from "../core/metrics.js";
import type { BlingGatewayProxy } from "../core/proxy.js";
import type { BlingWebhookPayload } from "../core/webhook-hub.js";
import type { StorageAdapter } from "../storage/types.js";

export type SyncResource = "products" | "contacts" | "orders" | "invoices" | "all";

export interface SyncExecutionReport {
  tenantId: string;
  resource: SyncResource;
  startedAt: number;
  finishedAt: number;
  synced: {
    products: number;
    contacts: number;
    orders: number;
    invoices: number;
  };
  errors: string[];
}

interface BlingListResponse {
  data?: Array<Record<string, unknown>>;
}

/**
 * Incremental SQL/BI Sync Engine powered by the Gateway Proxy itself.
 *
 * All API calls flow through the exact same per-tenant 2.5 req/s queue and OAuth2 lock,
 * while incoming webhooks keep local SQLite tables & BI views updated in real time.
 */
export class BlingSyncEngine {
  private timer: NodeJS.Timeout | null = null;
  private readonly runningTenants = new Set<string>();

  constructor(
    private readonly proxy: BlingGatewayProxy,
    private readonly store: StorageAdapter,
    private readonly metrics: MetricsRegistry
  ) {}

  startSchedule(intervalMinutes: number, tenantId = "default"): void {
    if (intervalMinutes <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      void this.syncAll(tenantId, "all").catch(() => {});
    }, intervalMinutes * 60 * 1000);
    this.timer.unref?.();
  }

  stopSchedule(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async syncAll(
    tenantId = "default",
    resource: SyncResource = "all",
    maxPagesPerResource = 25
  ): Promise<SyncExecutionReport> {
    if (this.runningTenants.has(tenantId)) {
      throw new Error(`A sync run is already in progress for tenant "${tenantId}".`);
    }

    this.runningTenants.add(tenantId);
    this.metrics.inc("syncRunsTotal");

    const runId = await this.store.startSyncRun(tenantId, resource);
    const startedAt = Date.now();
    const synced = { products: 0, contacts: 0, orders: 0, invoices: 0 };
    const errors: string[] = [];

    try {
      if (resource === "all" || resource === "products") {
        try {
          synced.products = await this.syncProducts(tenantId, maxPagesPerResource);
        } catch (err) {
          errors.push(`products: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (resource === "all" || resource === "contacts") {
        try {
          synced.contacts = await this.syncContacts(tenantId, maxPagesPerResource);
        } catch (err) {
          errors.push(`contacts: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (resource === "all" || resource === "orders") {
        try {
          synced.orders = await this.syncOrders(tenantId, maxPagesPerResource);
        } catch (err) {
          errors.push(`orders: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (resource === "all" || resource === "invoices") {
        try {
          synced.invoices = await this.syncInvoices(tenantId, maxPagesPerResource);
        } catch (err) {
          errors.push(`invoices: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const totalItems =
        synced.products + synced.contacts + synced.orders + synced.invoices;

      await this.store.finishSyncRun(
        runId,
        errors.length === 0 ? "completed" : "failed",
        totalItems,
        errors.length > 0 ? errors.join(" | ") : undefined
      );

      return {
        tenantId,
        resource,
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
   * Real-time handler connected to WebhookHub so verified Bling events immediately
   * update the local SQL mirror without waiting for scheduled polling.
   */
  async applyWebhookEvent(tenantId: string, payload: BlingWebhookPayload): Promise<void> {
    const event = payload.event.toLowerCase();
    const data = payload.data;
    if (!data || typeof data !== "object") return;

    if (event.startsWith("product.") || event.startsWith("produto.")) {
      await this.upsertProductFromApi(tenantId, data);
      this.metrics.inc("syncItemsUpserted");
      return;
    }

    if (event.startsWith("stock.") || event.startsWith("estoque.")) {
      const produtoObj = data.produto as Record<string, unknown> | undefined;
      const productId = Number(produtoObj?.id ?? data.produtoId ?? data.id ?? 0);
      const saldo = Number(
        data.saldoFisicoTotal ?? data.saldoVirtualTotal ?? data.saldo ?? NaN
      );
      if (productId > 0 && !Number.isNaN(saldo)) {
        await this.store.updateProductStock(tenantId, productId, saldo);
        this.metrics.inc("syncItemsUpserted");
      }
      return;
    }

    if (event.startsWith("order.") || event.startsWith("pedido.")) {
      await this.upsertOrderFromApi(tenantId, data);
      this.metrics.inc("syncItemsUpserted");
      return;
    }

    if (event.startsWith("contact.") || event.startsWith("contato.")) {
      await this.upsertContactFromApi(tenantId, data);
      this.metrics.inc("syncItemsUpserted");
      return;
    }

    if (event.startsWith("invoice.") || event.startsWith("nfe.")) {
      await this.upsertInvoiceFromApi(tenantId, data);
      this.metrics.inc("syncItemsUpserted");
    }
  }

  private async fetchPaginated(
    tenantId: string,
    endpoint: string,
    maxPages: number
  ): Promise<Array<Record<string, unknown>>> {
    const items: Array<Record<string, unknown>> = [];
    const pageSize = 100;

    for (let page = 1; page <= maxPages; page++) {
      const result = await this.proxy.forward({
        tenantId,
        method: "GET",
        pathWithQuery: `${endpoint}?pagina=${page}&limite=${pageSize}`,
        bypassCache: true,
      });

      if (result.status < 200 || result.status >= 300) {
        throw new Error(`Upstream ${endpoint} returned HTTP ${result.status}`);
      }

      const parsed = JSON.parse(result.body) as BlingListResponse;
      const batch = Array.isArray(parsed.data) ? parsed.data : [];
      items.push(...batch);

      if (batch.length < pageSize) {
        break;
      }
    }

    return items;
  }

  private async syncProducts(tenantId: string, maxPages: number): Promise<number> {
    const items = await this.fetchPaginated(tenantId, "/produtos", maxPages);
    for (const item of items) {
      await this.upsertProductFromApi(tenantId, item);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async syncContacts(tenantId: string, maxPages: number): Promise<number> {
    const items = await this.fetchPaginated(tenantId, "/contatos", maxPages);
    for (const item of items) {
      await this.upsertContactFromApi(tenantId, item);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async syncOrders(tenantId: string, maxPages: number): Promise<number> {
    const items = await this.fetchPaginated(tenantId, "/pedidos/vendas", maxPages);
    for (const item of items) {
      await this.upsertOrderFromApi(tenantId, item);
    }
    this.metrics.inc("syncItemsUpserted", items.length);
    return items.length;
  }

  private async syncInvoices(tenantId: string, maxPages: number): Promise<number> {
    const items = await this.fetchPaginated(tenantId, "/nfe", maxPages);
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
    const id = Number(raw.id ?? 0);
    if (!id) return;

    const estoque = raw.estoque as Record<string, unknown> | undefined;
    const saldo = Number(
      estoque?.saldoVirtualTotal ??
        estoque?.saldoFisicoTotal ??
        raw.estoqueSaldo ??
        raw.saldo ??
        0
    );

    await this.store.upsertProduct({
      tenantId,
      id,
      codigo: String(raw.codigo ?? ""),
      nome: String(raw.nome ?? raw.descricao ?? ""),
      preco: Number(raw.preco ?? 0),
      estoqueSaldo: Number.isNaN(saldo) ? 0 : saldo,
      situacao: String(raw.situacao ?? "A"),
      tipo: String(raw.tipo ?? "P"),
      rawJson: JSON.stringify(raw),
      syncedAt: Date.now(),
    });
  }

  private async upsertContactFromApi(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<void> {
    const id = Number(raw.id ?? 0);
    if (!id) return;

    await this.store.upsertContact({
      tenantId,
      id,
      nome: String(raw.nome ?? ""),
      numeroDocumento: String(raw.numeroDocumento ?? ""),
      email: String(raw.email ?? ""),
      telefone: String(raw.telefone ?? raw.celular ?? ""),
      situacao: String(raw.situacao ?? "A"),
      rawJson: JSON.stringify(raw),
      syncedAt: Date.now(),
    });
  }

  private async upsertOrderFromApi(
    tenantId: string,
    raw: Record<string, unknown>
  ): Promise<void> {
    const id = Number(raw.id ?? 0);
    if (!id) return;

    const contato = raw.contato as Record<string, unknown> | undefined;
    const situacao = raw.situacao as Record<string, unknown> | undefined;
    const transporte = raw.transporte as Record<string, unknown> | undefined;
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

    await this.store.upsertOrder({
      tenantId,
      id,
      numero: String(raw.numero ?? ""),
      dataPedido: String(raw.data ?? raw.dataPedido ?? ""),
      contatoId: contato?.id ? Number(contato.id) : null,
      contatoNome: String(contato?.nome ?? ""),
      contatoDocumento: String(contato?.numeroDocumento ?? ""),
      situacaoId: situacao?.id ? Number(situacao.id) : null,
      situacaoValor: String(situacao?.valor ?? situacao?.nome ?? raw.situacaoValor ?? ""),
      total: Number(raw.total ?? raw.totalProdutos ?? 0),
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
    const id = Number(raw.id ?? 0);
    if (!id) return;

    const pedido = raw.pedido as Record<string, unknown> | undefined;
    await this.store.upsertInvoice({
      tenantId,
      id,
      numero: String(raw.numero ?? ""),
      serie: String(raw.serie ?? "1"),
      chaveAcesso: String(raw.chaveAcesso ?? ""),
      situacao: String(raw.situacao ?? ""),
      pedidoId: pedido?.id ? Number(pedido.id) : raw.pedidoId ? Number(raw.pedidoId) : null,
      valorNota: Number(raw.valorNota ?? raw.valor ?? 0),
      dataEmissao: String(raw.dataEmissao ?? ""),
      linkDanfe: String(raw.linkDanfe ?? ""),
      rawJson: JSON.stringify(raw),
      syncedAt: Date.now(),
    });
  }
}
