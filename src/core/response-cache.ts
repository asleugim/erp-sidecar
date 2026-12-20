export interface CachedResponse {
  status: number;
  contentType: string;
  body: string;
  expiresAt: number;
  resourcePrefix: string;
}

/**
 * In-memory TTL GET response cache scoped by tenant + request path.
 * Supports automatic invalidation by Bling resource prefix when webhooks arrive.
 */
export class ResponseCache {
  private readonly store = new Map<string, CachedResponse>();

  constructor(
    private readonly defaultTtlSeconds: number,
    private readonly maxEntries: number
  ) {}

  get isEnabled(): boolean {
    return this.defaultTtlSeconds > 0;
  }

  private buildKey(tenantId: string, pathWithQuery: string): string {
    return `${tenantId}::${pathWithQuery}`;
  }

  get(tenantId: string, pathWithQuery: string): CachedResponse | null {
    if (!this.isEnabled) return null;

    const key = this.buildKey(tenantId, pathWithQuery);
    const entry = this.store.get(key);
    if (!entry) return null;

    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }

    // Refresh recency for LRU-like eviction
    this.store.delete(key);
    this.store.set(key, entry);
    return entry;
  }

  set(
    tenantId: string,
    pathWithQuery: string,
    entry: Omit<CachedResponse, "expiresAt" | "resourcePrefix">,
    ttlSeconds = this.defaultTtlSeconds
  ): void {
    if (ttlSeconds <= 0) return;

    const key = this.buildKey(tenantId, pathWithQuery);
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) {
        this.store.delete(oldestKey);
      }
    }

    const pathname = pathWithQuery.split("?")[0] ?? pathWithQuery;
    const segments = pathname.split("/").filter(Boolean);
    const resourcePrefix = `/${segments[0] ?? ""}`;

    this.store.set(key, {
      ...entry,
      expiresAt: Date.now() + ttlSeconds * 1000,
      resourcePrefix,
    });
  }

  /**
   * Invalidates cached GET responses for a tenant and resource prefix (e.g. "/produtos").
   */
  invalidateByResource(tenantId: string, resourcePrefix: string): number {
    let removed = 0;
    const tenantPrefix = `${tenantId}::`;
    for (const [key, value] of this.store.entries()) {
      if (
        key.startsWith(tenantPrefix) &&
        (resourcePrefix === "*" || value.resourcePrefix === resourcePrefix)
      ) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  size(): number {
    return this.store.size;
  }
}

/**
 * Maps all 7 official Bling API v3 webhook resource names to affected REST path prefixes:
 * - order, product, stock, virtual_stock, product_supplier, invoice, consumer_invoice
 */
export function webhookEventToResourcePrefixes(eventName: string): string[] {
  const lower = eventName.toLowerCase();
  if (lower.startsWith("product_supplier")) {
    return ["/produtos", "/fornecedores"];
  }
  if (lower.startsWith("product") || lower.startsWith("produto")) {
    return ["/produtos", "/estoques"];
  }
  if (
    lower.startsWith("virtual_stock") ||
    lower.startsWith("stock") ||
    lower.startsWith("estoque")
  ) {
    return ["/estoques", "/produtos"];
  }
  if (lower.startsWith("order") || lower.startsWith("pedido")) {
    return ["/pedidos"];
  }
  if (lower.startsWith("contact") || lower.startsWith("contato")) {
    return ["/contatos"];
  }
  if (lower.startsWith("consumer_invoice") || lower.startsWith("nfce")) {
    return ["/nfce", "/pedidos"];
  }
  if (lower.startsWith("invoice") || lower.startsWith("nfe")) {
    return ["/nfe", "/pedidos"];
  }
  return ["*"];
}
