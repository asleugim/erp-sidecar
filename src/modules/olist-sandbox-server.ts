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
  tenantCredentials?: Record<string, { clientId: string; clientSecret: string }>;
}

interface SeededOlistProduct {
  id: number;
  sku: string;
  descricao: string;
  tipo: string;
  situacao: string;
  unidade: string;
  ncm: string;
  precos: { preco: number; precoPromocional: number };
  saldo: number;
  reservado: number;
  localizacao: string;
}

/**
 * Built-in local Olist ERP API v3 (formerly Tiny ERP) Sandbox / Mock Server.
 *
 * Faithfully reproduces Olist ERP API v3.1.27 contracts from `api-docs.erp.olist.com`:
 * - OAuth 2.0 (Keycloak-style) token endpoint accepting client_id/client_secret in form body
 *   with 4h access_token and rotating 24h refresh_token (plus optional per-tenant private apps)
 * - Per-minute rate limit headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`
 * - Offset pagination (`?limit=100&offset=0`) returning `{ itens, paginacao: { limit, offset, total } }`
 * - Real OpenAPI v3.1.27 schemas:
 *   - `GET /info` returning `cpfCnpj` (no `id`/`cnpj`)
 *   - `GET /produtos` omitting stock balances & NCM (`estoque: { localizacao }` only),
 *     `GET /produtos/{id}` returning full detail (`ncm`, `estoque.quantidade`),
 *     and `GET /estoque` returning consolidated `{ idProduto, sku, nome, saldo, reservado, disponivel, depositos }`
 *   - `GET /contatos` using `situacao: "B"` (regular Active)
 *   - `GET /pedidos` using numeric `situacao` (`0..10`) without `situacaoDescricao` + `dataLimiteDespacho` (v3.1.20)
 *   - `GET /notas` using numeric `situacao` (`1..10`, `6=Autorizada`) + `origem: { id, tipo: "venda" }`
 *   - `GET /notas/{id}/comprovante?format=pdf|html|png` & `GET /notas/{id}/xml`
 *   - `GET /contas-pagar`, `GET /contas-receber`, and `GET /caixa/saldos` (v3.1.26)
 */
export class OlistSandboxServer implements UpstreamTransport {
  private readonly tokens = new Map<string, OlistTokenState>();
  private readonly requestTimestamps: number[] = [];

  private products: SeededOlistProduct[] = [];
  private contacts: Array<Record<string, unknown>> = [];
  private orders: Array<Record<string, unknown>> = [];
  private invoices: Array<Record<string, unknown>> = [];
  private payables: Array<Record<string, unknown>> = [];
  private receivables: Array<Record<string, unknown>> = [];
  private deposits: Array<Record<string, unknown>> = [];

  constructor(private readonly options: OlistSandboxOptions) {
    this.seedData();
  }

  private seedData(): void {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);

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
        saldo: 20,
        reservado: 2,
        localizacao: "A-01-02",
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
        reservado: 0,
        localizacao: "A-02-01",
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
        reservado: 0,
        localizacao: "B-01-01",
      },
    ];

    this.contacts = [
      {
        id: 8001,
        nome: "Ana Costa E-commerce ME",
        cpfCnpj: "11222333000181",
        email: "ana.costa@example.com",
        telefone: "(41) 99999-1111",
        situacao: "B", // Official Olist v3 code for regular Active contact
      },
    ];

    this.orders = [
      {
        id: 9001,
        numeroPedido: 50021,
        dataCriacao: today,
        dataLimiteDespacho: tomorrow,
        situacao: 5, // Official Olist v3: 5 = Enviada (6 = Entregue)
        valor: "284.40",
        valorTotalPedido: 284.4,
        cliente: {
          id: 8001,
          nome: "Ana Costa E-commerce ME",
          cpfCnpj: "11222333000181",
        },
        transportador: {
          codigoRastreamento: "OL987654321BR",
        },
        itens: [
          {
            produto: { id: 7001, sku: "OLIST-CAF-01", ncm: "73239300" },
            quantidade: 1,
            valorUnitario: 189.9,
          },
          {
            produto: { id: 7002, sku: "OLIST-GRA-02", ncm: "09012100" },
            quantidade: 1,
            valorUnitario: 94.5,
          },
        ],
      },
      {
        id: 9002,
        numeroPedido: 50022,
        dataCriacao: yesterday,
        dataLimiteDespacho: today,
        situacao: 0, // Official Olist v3: 0 = Aberta
        valor: "320.00",
        valorTotalPedido: 320.0,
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
        situacao: 6, // Official Olist v3: 6 = Autorizada (NOT Bling's 5!)
        origem: { id: 9001, tipo: "venda" },
        valor: 284.4,
        dataEmissao: `${today} 11:30:00`,
      },
    ];

    this.receivables = [
      {
        id: 9801,
        situacao: "aberto",
        data: today,
        dataVencimento: nextWeek,
        valor: 284.4,
        saldo: 284.4,
        historico: "Pedido Olist #50021 - Ana Costa E-commerce ME",
        cliente: { id: 8001, nome: "Ana Costa E-commerce ME" },
      },
    ];

    this.payables = [
      {
        id: 9901,
        situacao: "aberto",
        data: yesterday,
        dataVencimento: nextWeek,
        valor: 145.0,
        saldo: 145.0,
        historico: "Fornecedor Graos Especiais Ltda",
        cliente: { id: 8002, nome: "Fornecedor Graos Especiais Ltda" },
      },
    ];

    this.deposits = [{ id: 1, nome: "Deposito Curitiba Matriz", padrao: true }];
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
    body?: string | Uint8Array;
  }): Promise<UpstreamHttpResponse> {
    const method = req.method.toUpperCase();
    const url = new URL(
      req.path.startsWith("/") ? req.path : `/${req.path}`,
      "http://olist-sandbox.local"
    );
    const pathname = url.pathname.replace(/^\/public-api\/v3/, "");
    const headers = normalizeHeaders(req.headers);
    const rawBodyStr =
      req.body instanceof Uint8Array
        ? Buffer.from(req.body).toString("utf8")
        : (req.body ?? "");

    if (
      (pathname === "/oauth/token" || pathname.endsWith("/openid-connect/token")) &&
      method === "POST"
    ) {
      return this.handleOAuthToken(rawBodyStr);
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

    // Official ObterInfoContaModelResponse (returns cpfCnpj, NO id/cnpj!)
    if (pathname === "/info" && method === "GET") {
      return jsonResponse(
        200,
        {
          razaoSocial: "Loja Sandbox Olist ERP Ltda",
          cpfCnpj: "00000000000191",
          fantasia: "Loja Sandbox Olist",
          email: "sandbox@olist-erp.local",
          regimeTributario: 1,
        },
        rateHeaders
      );
    }

    if (pathname === "/depositos" && method === "GET") {
      return jsonResponse(200, this.deposits, rateHeaders);
    }

    // Official ListagemProdutosResponseModel: omits saldo & ncm (only estoque.localizacao)
    if (pathname === "/produtos" && method === "GET") {
      const listView = this.products.map((p) => ({
        id: p.id,
        sku: p.sku,
        descricao: p.descricao,
        tipo: p.tipo,
        situacao: p.situacao,
        unidade: p.unidade,
        precos: p.precos,
        estoque: { localizacao: p.localizacao },
      }));
      return jsonResponse(200, paginateOlist(listView, url.searchParams), rateHeaders);
    }

    // Official ObterProdutoModelResponse: includes ncm & estoque.quantidade
    const prodDetailMatch = pathname.match(/^\/produtos\/(\d+)$/);
    if (prodDetailMatch && method === "GET") {
      const targetId = Number(prodDetailMatch[1]);
      const found = this.products.find((p) => p.id === targetId);
      if (!found) {
        return jsonResponse(404, { mensagem: "Produto nao encontrado." }, rateHeaders);
      }
      return jsonResponse(
        200,
        {
          id: found.id,
          sku: found.sku,
          descricao: found.descricao,
          tipo: found.tipo,
          situacao: found.situacao,
          unidade: found.unidade,
          ncm: found.ncm,
          precos: found.precos,
          estoque: {
            quantidade: found.saldo,
            localizacao: found.localizacao,
          },
        },
        rateHeaders
      );
    }

    // Official ListagemEstoqueItemResponseModel (`GET /estoque`)
    if (pathname === "/estoque" && method === "GET") {
      const items = this.products.map((p) => ({
        idProduto: p.id,
        sku: p.sku,
        nome: p.descricao,
        saldo: p.saldo,
        reservado: p.reservado,
        disponivel: Math.max(0, p.saldo - p.reservado),
        localizacao: p.localizacao,
        depositos: [{ id: 1, nome: "Deposito Curitiba Matriz", saldo: p.saldo }],
      }));
      return jsonResponse(200, paginateOlist(items, url.searchParams), rateHeaders);
    }

    if (pathname === "/contatos" && method === "GET") {
      return jsonResponse(200, paginateOlist(this.contacts, url.searchParams), rateHeaders);
    }

    if (pathname === "/pedidos" && method === "GET") {
      return jsonResponse(200, paginateOlist(this.orders, url.searchParams), rateHeaders);
    }

    const orderDetailMatch = pathname.match(/^\/pedidos\/(\d+)$/);
    if (orderDetailMatch && method === "GET") {
      const found = this.orders.find((o) => Number(o.id) === Number(orderDetailMatch[1]));
      if (!found) {
        return jsonResponse(404, { mensagem: "Pedido nao encontrado." }, rateHeaders);
      }
      return jsonResponse(200, found, rateHeaders);
    }

    if (pathname === "/notas" && method === "GET") {
      return jsonResponse(200, paginateOlist(this.invoices, url.searchParams), rateHeaders);
    }

    const notaCompMatch = pathname.match(/^\/notas\/(\d+)\/comprovante$/);
    if (notaCompMatch && method === "GET") {
      const found = this.invoices.find((n) => Number(n.id) === Number(notaCompMatch[1]));
      if (!found) {
        return jsonResponse(404, { mensagem: "Nota fiscal nao encontrada." }, rateHeaders);
      }
      const fmt = (url.searchParams.get("format") ?? "pdf").toLowerCase();
      if (fmt === "html") {
        return {
          status: 200,
          headers: { ...rateHeaders, "content-type": "text/html; charset=utf-8" },
          body: `<html><body><h1>DANFE Olist #${String(found.numero)}</h1></body></html>`,
        };
      }
      if (fmt === "png") {
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        return {
          status: 200,
          headers: { ...rateHeaders, "content-type": "image/png" },
          body: "",
          bodyBytes: pngBytes,
        };
      }
      const pdfBytes = new Uint8Array([
        ...Buffer.from("%PDF-1.4\n", "ascii"),
        0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a,
        ...Buffer.from(`% Olist DANFE #${String(found.numero)}\n%%EOF\n`, "ascii"),
      ]);
      return {
        status: 200,
        headers: { ...rateHeaders, "content-type": "application/pdf" },
        body: "",
        bodyBytes: pdfBytes,
      };
    }

    const notaXmlMatch = pathname.match(/^\/notas\/(\d+)\/xml$/);
    if (notaXmlMatch && method === "GET") {
      const found = this.invoices.find((n) => Number(n.id) === Number(notaXmlMatch[1]));
      if (!found) {
        return jsonResponse(404, { mensagem: "Nota fiscal nao encontrada." }, rateHeaders);
      }
      return {
        status: 200,
        headers: { ...rateHeaders, "content-type": "application/xml; charset=utf-8" },
        body: `<?xml version="1.0" encoding="UTF-8"?><nfeProc><NFe><infNFe Id="NFe${String(found.chaveAcesso)}"><ide><nNF>${String(found.numero)}</nNF></ide></infNFe></NFe></nfeProc>`,
      };
    }

    if (pathname === "/contas-pagar" && method === "GET") {
      return jsonResponse(200, paginateOlist(this.payables, url.searchParams), rateHeaders);
    }

    if (pathname === "/contas-receber" && method === "GET") {
      return jsonResponse(200, paginateOlist(this.receivables, url.searchParams), rateHeaders);
    }

    // Official v3.1.26 GET /caixa/saldos
    if (pathname === "/caixa/saldos" && method === "GET") {
      const dIni = url.searchParams.get("dataInicial");
      const dFim = url.searchParams.get("dataFinal");
      if ((dIni && !dFim) || (!dIni && dFim)) {
        return jsonResponse(
          400,
          { mensagem: "dataInicial e dataFinal devem ser informadas juntas." },
          rateHeaders
        );
      }
      return jsonResponse(
        200,
        {
          dataInicial: dIni ?? new Date().toISOString().slice(0, 10),
          dataFinal: dFim ?? new Date().toISOString().slice(0, 10),
          saldoInicial: 15000.0,
          totalEntradas: 4284.4,
          totalSaidas: 1145.0,
          saldoFinal: 18139.4,
          contas: [
            { id: 1, nome: "Caixa Principal Olist", saldoInicial: 15000.0, saldoFinal: 18139.4 },
          ],
        },
        rateHeaders
      );
    }

    return jsonResponse(
      404,
      { mensagem: `Olist sandbox endpoint ${method} ${pathname} not mocked.` },
      rateHeaders
    );
  }

  private isValidClientCredentials(clientId: string | null, clientSecret: string | null): boolean {
    if (!clientId || !clientSecret) return false;
    if (clientId === this.options.clientId && clientSecret === this.options.clientSecret) {
      return true;
    }
    if (this.options.tenantCredentials) {
      for (const creds of Object.values(this.options.tenantCredentials)) {
        if (creds.clientId === clientId && creds.clientSecret === clientSecret) {
          return true;
        }
      }
    }
    return false;
  }

  private handleOAuthToken(rawBody: string): UpstreamHttpResponse {
    const params = new URLSearchParams(rawBody);
    const clientId = params.get("client_id");
    const clientSecret = params.get("client_secret");
    const grantType = params.get("grant_type");

    if (!this.isValidClientCredentials(clientId, clientSecret)) {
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

function paginateOlist(
  items: Array<Record<string, unknown>>,
  params: URLSearchParams
): {
  itens: Array<Record<string, unknown>>;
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
    body: JSON.stringify(body),
  };
}
