import type { StorageAdapter } from "../storage/types.js";

export interface SanitizedOrderStatus {
  orderNumber: string;
  orderDate: string;
  customerName: string;
  status: string;
  total: number;
  trackingCode: string | null;
  invoice: {
    number: string | null;
    accessKey: string | null;
    danfeUrl: string | null;
  };
  friendlySummaryPtBr: string;
}

export interface SanitizedProductStock {
  id: number;
  sku: string;
  name: string;
  price: number;
  availableStock: number;
  inStock: boolean;
}

/**
 * Customer-support / WhatsApp / n8n / AI-Agent lookup layer.
 *
 * Reads directly from the synced SQL mirror (0 Bling API requests!) and returns
 * clean, sanitized responses ready for bots without exposing raw ERP fields.
 */
export class AssistService {
  constructor(private readonly store: StorageAdapter) {}

  async lookupOrderStatus(
    tenantId: string,
    params: { numero?: string; documento?: string }
  ): Promise<SanitizedOrderStatus[]> {
    if (!params.numero && !params.documento) {
      return [];
    }

    const rows = await this.store.searchOrders(tenantId, {
      numero: params.numero,
      documento: params.documento,
      limit: 10,
    });

    return rows.map((row) => {
      const orderNumber = String(row.order_number ?? "");
      const status = String(row.situacao_valor ?? "Em processamento");
      const trackingCode = row.codigo_rastreamento
        ? String(row.codigo_rastreamento)
        : null;
      const nfeNumber = row.nfe_numero ? String(row.nfe_numero) : null;
      const nfeKey = row.nfe_chave ? String(row.nfe_chave) : null;
      const danfeUrl = row.link_danfe ? String(row.link_danfe) : null;
      const total = Number(row.total ?? 0);

      const parts = [
        `Pedido #${orderNumber}: status "${status}"`,
        `valor R$ ${total.toFixed(2).replace(".", ",")}`,
      ];
      if (trackingCode) parts.push(`rastreio ${trackingCode}`);
      if (nfeNumber) parts.push(`NF-e ${nfeNumber}`);

      return {
        orderNumber,
        orderDate: String(row.data_pedido ?? ""),
        customerName: maskCustomerName(String(row.contato_nome ?? "")),
        status,
        total,
        trackingCode,
        invoice: {
          number: nfeNumber,
          accessKey: nfeKey,
          danfeUrl,
        },
        friendlySummaryPtBr: `${parts.join(" | ")}.`,
      };
    });
  }

  async lookupProductStock(
    tenantId: string,
    query: string,
    limit = 10
  ): Promise<SanitizedProductStock[]> {
    if (!query.trim()) return [];
    const rows = await this.store.searchProducts(tenantId, query, limit);
    return rows.map((row) => {
      const stock = Number(row.estoque_saldo ?? 0);
      return {
        id: Number(row.id),
        sku: String(row.codigo ?? ""),
        name: String(row.nome ?? ""),
        price: Number(row.preco ?? 0),
        availableStock: stock,
        inStock: stock > 0,
      };
    });
  }
}

function maskCustomerName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts[0]} ${parts[parts.length - 1]?.[0] ?? ""}.`;
}
