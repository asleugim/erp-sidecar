import crypto from "node:crypto";
import type {
  UpstreamHttpResponse,
  UpstreamTransport,
} from "../core/oauth-manager.js";

interface OlistTokenState {
  accessToken: string;
  refreshToken: string;
  usedRefreshTokens: Set<string>;
}

export interface OlistSandboxOptions {
  clientId: string;
  clientSecret: string;
  rateLimitPerMinute: number;
}

/**
 * Built-in local Olist ERP API v3 (formerly Tiny ERP) Sandbox / Mock Server.
 *
 * Faithfully reproduces Olist ERP API v3 contracts from api-docs.erp.olist.com:
 * - OAuth 2.0 (Keycloak-style) token endpoint accepting client_id/client_secret in form body
 *   with 4h access_token and rotating 24h refresh_token
 * - Per-minute rate limit headers: X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset
 * - Offset pagination (`?limit=100&offset=0`) returning `{ itens, paginacao: { limit, offset, total } }`
 * - Seeded Brazilian e-commerce catalog (`/produtos`, `/pedidos`, `/contatos`, `/notas`, `/info`, `/depositos`, `/estoque`)
 */
export class OlistSandboxServer implements UpstreamTransport {
  private readonly tokens = new Map<string, OlistTokenState>();
  private readonly requestTimestamps: number[] = [];

  private products: Array<Record<string, unknown>> = [];
  private contacts: Array<Record<string, unknown>> = [];
  private orders: Array<Record<string, unknown>> = [];
  private invoices: Array<Record<string, unknown>> = [];
  private deposits: Array<Record<string, unknown>> = [];

  constructor(private readonly options: OlistSandboxOptions) {
    this.seedData();
  }

  private seedData(): void {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

    this.products = [
      {
        id: 7001,
        sku: "OLIST-CAF-01",
        descricao: "Cafeteira Italiana Inox 6 Xicaras",
        tipo: "S",
        situacao: "A",
        unidade: "UN",
        ncm: "73239300",
        precos: { preco: 189.9, precoPromocional: 169.9 },
        saldo: 18,
      },
      {
        id: 7002,
        sku: "OLIST-GRA-02",
        descricao: "Cafe Especial Torra Media 1kg",
        tipo: "S",
        situacao: "A",
        unidade: "KG",
        ncm: "09012100",
        precos: { preco: 94.5, precoPromocional: 0 },
        saldo: 5,
      },
      {
        id: 7003,
        sku: "OLIST-KIT-03",
        descricao: "Kit Barista Iniciante (sem NCM cadastrado)",
        tipo: "K",
        situacao: "A",
        unidade: "UN",
        ncm: "",
        precos: { preco: 320.0, precoPromocional: 0 },
        saldo: 3,
      },
    ];

    this.contacts = [
      {
        id: 8001,
        nome: "Ana Costa E-commerce ME",
        cpfCnpj: "11222333000181",
        email: "ana.costa@example.com",
        telefone: "(41) 99999-1111",
        situacao: "A",
      },
    ];

    this.orders = [
      {
        id: 9001,
        numeroPedido: 50021,
        dataCriacao: today,
        situacao: 6, // Enviado
        situacaoDescricao: "Enviado",
        valor: "284.40",
        cliente: {
          id: 8001,
          nome: "Ana Costa E-commerce ME",
          cpfCnpj: "11222333000181",
        },
        transportador: {
          codigoRastreamento: "OL987654321BR",
        },
        itens: [
          { produto: { id: 7001, sku: "OLIST-CAF-01", ncm: "73239300" }, quantidade: 1, valorUnitario: 189.9 },
          { produto: { id: 7002, sku: "OLIST-GRA-02", ncm: "09012100" }, quantidade: 1, valorUnitario: 94.5 },
        ],
      },
      {
        id: 9002,
        numeroPedido: 50022,
        dataCriacao: yesterday,
        situacao: 0, // Aberto
        situacaoDescricao: "Em aberto",
        valor: "320.00",
        cliente: {
          id: 8001,
          nome: "Ana Costa E-commerce ME",
          cpfCnpj: "11222333000181",
        },
        transportador: {},
      },
    ];

    this.invoices = [
      {
        id: 9501,
        numero: "001234",
        serie: "1",
        chaveAcesso: "41261218552346000168550010000012341000012345",
        situacao: "Autorizada",
        idPedido: 9001,
        valor: 284.4,
        dataEmissao: `${today} 11:30:00`,
        linkDanfe: "https://sandbox.erp-sidecar.local/olist/danfe/001234.pdf",
      },
    ];

    this.deposits = [
      { id: 1, nome: "Deposito Curitiba Matriz", padrao: true },
    ];
  }

  invalidateAccessTokens(): void {
    for (const token of this.tokens.values()) {
      token.accessToken = `olist_revoked_${crypto.randomBytes(6).toString("hex")}`;
    }
  }

  async request(req: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  }): Promise<UpstreamHttpResponse> {
    const method = req.method.toUpperCase();
    const url = new URL(
      req.path.startsWith("/") ? req.path : `/${req.path}`,
      "http://olist-sandbox.local"
    );
    const pathname = url.pathname.replace(/^\/public-api\/v3/, "");
    const headers = normalizeHeaders(req.headers);

    if (
      (pathname === "/oauth/token" || pathname.endsWith("/openid-connect/token")) &&
      method === "POST"
    ) {
      return this.handleOAuthToken(req.body ?? "");
    }

    // Per-minute account rate limit + official X-RateLimit-* headers
    const now = Date.now();
    const oneMinAgo = now - 60_000;
    while (this.requestTimestamps.length > 0 && (this.requestTimestamps[0] ?? 0) <= oneMinAgo) {
      this.requestTimestamps.shift();
    }

    const limit = this.options.rateLimitPerMinute;
    const remaining = Math.max(0, limit - this.requestTimestamps.length - 1);
    const resetSec =
      this.requestTimestamps.length > 0
        ? Math.max(1, Math.ceil(((this.requestTimestamps[0] ?? now) + 60_000 - now) / 1000))
        : 60;

    const rateHeaders = {
      "x-ratelimit-limit": String(limit),
      "x-ratelimit-remaining": String(remaining),
      "x-ratelimit-reset": String(resetSec),
    };

    if (this.requestTimestamps.length >= limit) {
      return jsonResponse(
        429,
        {
          mensagem: "Limite de requisicoes por minuto atingido (Sandbox Olist ERP v3).",
        },
        { ...rateHeaders, "retry-after": String(resetSec) }
      );
    }
    this.requestTimestamps.push(now);

    const auth = headers["authorization"] ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!bearer || !this.isValidAccessToken(bearer)) {
      return jsonResponse(
        401,
        { mensagem: "Token de acesso invalido ou expirado (Sandbox Olist ERP v3)." },
        rateHeaders
      );
    }

    if (pathname === "/info" && method === "GET") {
      return jsonResponse(
        200,
        {
          id: "olist-sandbox-company-001",
          razaoSocial: "Loja Sandbox Olist ERP Ltda",
          cnpj: "00000000000191",
          email: "sandbox@olist-erp.local",
        },
        rateHeaders
      );
    }

    if (pathname === "/depositos" && method === "GET") {
      return jsonResponse(200, this.deposits, rateHeaders);
    }

    if (pathname === "/produtos" && method === "GET") {
      return jsonResponse(200, paginateOlist(this.products, url.searchParams), rateHeaders);
    }

    if (pathname === "/estoque" && method === "GET") {
      const items = this.products.map((p) => ({
        id: p.id,
        sku: p.sku,
        saldo: p.saldo ?? 0,
      }));
      return jsonResponse(200, paginateOlist(items, url.searchParams), rateHeaders);
    }

    if (pathname === "/contatos" && method === "GET") {
      return jsonResponse(200, paginateOlist(this.contacts, url.searchParams), rateHeaders);
    }

    if (pathname === "/pedidos" && method === "GET") {
      return jsonResponse(200, paginateOlist(this.orders, url.searchParams), rateHeaders);
    }

    if (pathname === "/notas" && method === "GET") {
      return jsonResponse(200, paginateOlist(this.invoices, url.searchParams), rateHeaders);
    }

    return jsonResponse(
      404,
      { mensagem: `Olist sandbox endpoint ${method} ${pathname} not mocked.` },
      rateHeaders
    );
  }

  private handleOAuthToken(rawBody: string): UpstreamHttpResponse {
    const params = new URLSearchParams(rawBody);
    const clientId = params.get("client_id");
    const clientSecret = params.get("client_secret");
    const grantType = params.get("grant_type");

    if (clientId !== this.options.clientId || clientSecret !== this.options.clientSecret) {
      return jsonResponse(401, {
        error: "unauthorized_client",
        error_description: "Invalid client_id or client_secret in form body (Olist Sandbox).",
      });
    }

    if (grantType === "authorization_code") {
      const code = params.get("code") ?? "default";
      const accessToken = `olist_access_${crypto.randomBytes(12).toString("hex")}`;
      const refreshToken = `olist_refresh_${crypto.randomBytes(12).toString("hex")}`;
      this.tokens.set(code, {
        accessToken,
        refreshToken,
        usedRefreshTokens: new Set(),
      });
      return jsonResponse(200, {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: 14400, // 4 hours
        refresh_expires_in: 86400, // 1 day
        token_type: "Bearer",
        scope: "openid",
      });
    }

    if (grantType === "refresh_token") {
      const refreshToken = params.get("refresh_token") ?? "";
      for (const state of this.tokens.values()) {
        if (state.usedRefreshTokens.has(refreshToken)) {
          return jsonResponse(400, {
            error: "invalid_grant",
            error_description: "Olist refresh_token already rotated.",
          });
        }
        if (state.refreshToken === refreshToken) {
          state.usedRefreshTokens.add(refreshToken);
          state.accessToken = `olist_access_${crypto.randomBytes(12).toString("hex")}`;
          state.refreshToken = `olist_refresh_${crypto.randomBytes(12).toString("hex")}`;
          return jsonResponse(200, {
            access_token: state.accessToken,
            refresh_token: state.refreshToken,
            expires_in: 14400,
            refresh_expires_in: 86400,
            token_type: "Bearer",
            scope: "openid",
          });
        }
      }

      return jsonResponse(400, {
        error: "invalid_grant",
        error_description: "Unknown Olist refresh_token.",
      });
    }

    return jsonResponse(400, {
      error: "unsupported_grant_type",
      error_description: `Unsupported grant_type: ${grantType}`,
    });
  }

  private isValidAccessToken(token: string): boolean {
    for (const state of this.tokens.values()) {
      if (state.accessToken === token) return true;
    }
    return false;
  }
}

function normalizeHeaders(headers?: Record<string, string>): Record<string, string> {
  const normalized: Record<string, string> = {};
  if (!headers) return normalized;
  for (const [k, v] of Object.entries(headers)) {
    normalized[k.toLowerCase()] = v;
  }
  return normalized;
}

function paginateOlist<T>(items: T[], params: URLSearchParams): {
  itens: T[];
  paginacao: { limit: number; offset: number; total: number };
} {
  const limit = Math.min(100, Math.max(1, Number(params.get("limit") ?? 100)));
  const offset = Math.max(0, Number(params.get("offset") ?? 0));
  return {
    itens: items.slice(offset, offset + limit),
    paginacao: {
      limit,
      offset,
      total: items.length,
    },
  };
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {}
): UpstreamHttpResponse {
  return {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
    body: body === null ? "" : JSON.stringify(body),
  };
}
