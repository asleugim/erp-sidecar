import crypto from "node:crypto";
import type {
  UpstreamHttpResponse,
  UpstreamTransport,
} from "../core/oauth-manager.js";
import { signBlingWebhook } from "../storage/crypto.js";

interface SandboxTokenState {
  accessToken: string;
  refreshToken: string;
  usedRefreshTokens: Set<string>;
}

interface HomologationState {
  expectedStep: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "DONE";
  expectedHeader: string | null;
  productId: number | null;
  productPayload: Record<string, unknown> | null;
  startedAt: number | null;
  lastStepAt: number | null;
  simulated401Fired: boolean;
}

export interface BlingSandboxOptions {
  clientId: string;
  clientSecret: string;
  rateLimitRps: number;
  /** Official Bling homologation revokes access_token once mid-flow to test refresh_token handling. */
  simulateHomologation401?: boolean;
}

/**
 * Built-in local Bling API v3 Sandbox / Mock Server.
 *
 * Faithfully reproduces Bling v3 behavior for local development & automated tests:
 * - OAuth2 /oauth/token with Basic Auth and single-use rotating refresh_tokens
 * - Per-second rate limit simulation returning authentic 429 Too Many Requests
 * - Seeded Brazilian e-commerce catalog (produtos, pedidos/vendas, contatos, nfe, estoques)
 * - Stateful 5-step homologation flow (/homologacao/produtos + x-bling-homologacao header)
 * - Signed webhook payload generator (X-Bling-Signature-256: sha256=...)
 */
export class BlingSandboxServer implements UpstreamTransport {
  private readonly tokens = new Map<string, SandboxTokenState>();
  private readonly requestTimestamps: number[] = [];
  private homologation: HomologationState = {
    expectedStep: "GET",
    expectedHeader: null,
    productId: null,
    productPayload: null,
    startedAt: null,
    lastStepAt: null,
    simulated401Fired: false,
  };

  private products: Array<Record<string, unknown>> = [];
  private contacts: Array<Record<string, unknown>> = [];
  private orders: Array<Record<string, unknown>> = [];
  private invoices: Array<Record<string, unknown>> = [];
  private consumerInvoices: Array<Record<string, unknown>> = [];
  private deposits: Array<Record<string, unknown>> = [];
  private accountsPayable: Array<Record<string, unknown>> = [];
  private accountsReceivable: Array<Record<string, unknown>> = [];
  private modules: Array<{
    id: number;
    nome: string;
    descricao: string;
    situacoes: Array<{ id: number; nome: string; idHerdado: number; cor: string }>;
  }> = [];
  private nextId = 5000;
  public lastTokenRequestHeaders: Record<string, string> = {};
  public lastApiRequestHeaders: Record<string, string> = {};
  public lastRequestedQueryByPath = new Map<string, string>();

  constructor(private readonly options: BlingSandboxOptions) {
    this.seedData();
  }

  private seedData(): void {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

    this.products = [
      {
        id: 1001,
        codigo: "SKU-CAF-001",
        nome: "Cafeteira Espresso Inox 220V",
        ncm: "85167100",
        preco: 589.9,
        tipo: "P",
        situacao: "A",
        estoque: { saldoFisicoTotal: 14, saldoVirtualTotal: 14 },
      },
      {
        id: 1002,
        codigo: "SKU-MOE-002",
        nome: "Moedor de Cafe Eletrico Ceramic",
        ncm: "85094090",
        preco: 249.5,
        tipo: "P",
        situacao: "A",
        estoque: { saldoFisicoTotal: 4, saldoVirtualTotal: 4 },
      },
      {
        id: 1003,
        codigo: "SKU-XIC-003",
        nome: "Jogo 6 Xicaras Porcelana Barista",
        ncm: "69111090",
        preco: 139.0,
        tipo: "P",
        situacao: "A",
        estoque: { saldoFisicoTotal: 2, saldoVirtualTotal: 2 },
      },
      {
        id: 1004,
        codigo: "SKU-FIL-004",
        nome: "Filtro Permanente Aco Inox V60",
        ncm: "", // Intentionally blank to demonstrate RTC NCM Catalog Audit!
        preco: 64.9,
        tipo: "P",
        situacao: "A",
        estoque: { saldoFisicoTotal: 52, saldoVirtualTotal: 52 },
      },
    ];

    this.contacts = [
      {
        id: 2001,
        nome: "Maria Silva Comercio Ltda",
        numeroDocumento: "12345678901",
        email: "maria.silva@example.com",
        telefone: "(11) 99999-0001",
        situacao: "A",
      },
      {
        id: 2002,
        nome: "Joao Pereira",
        numeroDocumento: "98765432100",
        email: "joao.pereira@example.com",
        telefone: "(21) 98888-0002",
        situacao: "A",
      },
    ];

    this.orders = [
      {
        id: 3001,
        numero: "10042",
        data: today,
        total: 839.4,
        contato: {
          id: 2001,
          nome: "Maria Silva Comercio Ltda",
          numeroDocumento: "12345678901",
        },
        situacao: { id: 9, valor: "Atendido / Enviado" },
        transporte: {
          volumes: [{ codigoRastreamento: "BR123456789BR" }],
        },
        notaFiscal: {
          id: 4001,
          numero: "000842",
          chaveAcesso: "35261202351877001124550010000008421000008421",
        },
      },
      {
        id: 3002,
        numero: "10043",
        data: yesterday,
        total: 249.5,
        contato: {
          id: 2002,
          nome: "Joao Pereira",
          numeroDocumento: "98765432100",
        },
        situacao: { id: 6, valor: "Em aberto" },
        transporte: {
          volumes: [],
        },
        notaFiscal: null,
      },
    ];

    this.invoices = [
      {
        id: 4001,
        numero: "000842",
        serie: "1",
        chaveAcesso: "35261202351877001124550010000008421000008421",
        situacao: 5, // Bling API v3 integer status: 5 = Autorizada
        pedido: { id: 3001 },
        valorNota: 839.4,
        dataEmissao: `${today} 10:15:00`,
        linkDanfe: "https://sandbox.erp-sidecar.local/danfe/000842.pdf",
      },
    ];

    this.consumerInvoices = [
      {
        id: 4501,
        numero: "001205",
        serie: "1",
        chaveAcesso: "35261202351877001124650010000012051000012059",
        situacao: 6, // 6 = Emitida DANFE
        valorNota: 139.0,
        dataEmissao: `${today} 14:20:00`,
        linkDanfe: "https://sandbox.erp-sidecar.local/danfce/001205.pdf",
      },
    ];

    this.modules = [
      {
        id: 98310,
        nome: "Vendas",
        descricao: "Pedidos de Venda",
        situacoes: [
          { id: 6, nome: "Em aberto", idHerdado: 0, cor: "#E9DC40" },
          { id: 9, nome: "Atendido", idHerdado: 1, cor: "#3FB57A" },
          { id: 12, nome: "Cancelado", idHerdado: 2, cor: "#DD6F77" },
          { id: 15, nome: "Em andamento", idHerdado: 3, cor: "#4B9EFF" },
        ],
      },
      {
        id: 98311,
        nome: "Estoque",
        descricao: "Controle de Estoque",
        situacoes: [
          { id: 21, nome: "Lancado", idHerdado: 1, cor: "#3FB57A" },
        ],
      },
    ];

    this.deposits = [
      { id: 1, descricao: "Deposito Principal SP", situacao: 1, padrao: true },
      { id: 2, descricao: "Fulfillment Sul", situacao: 1, padrao: false },
    ];

    // Seeded financial entries spanning 3 distinct days:
    // - yesterday: inflow only (receivable #6002)
    // - today:     both inflow (receivable #6001) & outflow (payable #7001)
    // - tomorrow:  outflow only (payable #7002)
    this.accountsReceivable = [
      {
        id: 6001,
        situacao: 2, // Pago / Recebido
        vencimento: today,
        dataEmissao: today,
        valor: 839.4,
        saldo: 0,
        historico: "Recebimento Pedido #10042 - PIX",
        contato: { id: 2001, nome: "Maria Silva Comercio Ltda" },
        formaPagamento: { id: 101 },
        categoria: { id: 201 },
      },
      {
        id: 6002,
        situacao: 1, // Em aberto
        vencimento: yesterday,
        dataEmissao: yesterday,
        valor: 249.5,
        saldo: 249.5,
        historico: "Fatura Pedido #10043 - Boleto",
        contato: { id: 2002, nome: "Joao Pereira" },
        formaPagamento: { id: 102 },
        categoria: { id: 201 },
      },
    ];

    this.accountsPayable = [
      {
        id: 7001,
        situacao: 2, // Pago
        vencimento: today,
        dataEmissao: yesterday,
        valor: 420.0,
        saldo: 0,
        historico: "Compra lote cafeteiras NF 5120",
        contato: { id: 2003, nome: "Torrefacao Paulista Ltda" },
        formaPagamento: { id: 101 },
        categoria: { id: 301 },
      },
      {
        id: 7002,
        situacao: 1, // Em aberto
        vencimento: tomorrow,
        dataEmissao: today,
        valor: 185.75,
        saldo: 185.75,
        historico: "Frete coleta semanal e-commerce",
        contato: { id: 2004, nome: "Transportadora Expresso Sul Ltda" },
        formaPagamento: { id: 103 },
        categoria: { id: 302 },
      },
    ];
  }

  /**
   * Builds a signed Bling v3 webhook payload & header for local testing.
   */
  createSignedWebhook(input: {
    event: string;
    data: Record<string, unknown>;
    eventId?: string;
    companyId?: string;
    date?: string;
  }): { rawBody: string; signatureHeader: string } {
    const payload = {
      eventId: input.eventId ?? crypto.randomUUID(),
      date: input.date ?? new Date().toISOString(),
      version: "v1",
      event: input.event,
      companyId: input.companyId ?? "sandbox-company-001",
      data: input.data,
    };
    const rawBody = JSON.stringify(payload);
    const signatureHeader = signBlingWebhook(rawBody, this.options.clientSecret);
    return { rawBody, signatureHeader };
  }

  /**
   * Forces current sandbox access token to be treated as invalid so callers can test 401 refresh flow.
   */
  invalidateAccessTokens(): void {
    for (const token of this.tokens.values()) {
      token.accessToken = `revoked-${crypto.randomBytes(8).toString("hex")}`;
    }
  }

  resetHomologation(): void {
    this.homologation = {
      expectedStep: "GET",
      expectedHeader: null,
      productId: null,
      productPayload: null,
      startedAt: null,
      lastStepAt: null,
      simulated401Fired: false,
    };
  }

  async request(req: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
  }): Promise<UpstreamHttpResponse> {
    const method = req.method.toUpperCase();
    const url = new URL(req.path.startsWith("/") ? req.path : `/${req.path}`, "http://sandbox.local");
    const pathname = url.pathname.replace(/^\/Api\/v3/, "");
    const headers = normalizeHeaders(req.headers);
    const bodyStr =
      typeof req.body === "string"
        ? req.body
        : req.body instanceof Uint8Array
          ? Buffer.from(req.body).toString("utf8")
          : "";

    if (pathname === "/oauth/token" && method === "POST") {
      this.lastTokenRequestHeaders = { ...headers };
      return this.handleOAuthToken(headers, bodyStr);
    }

    if (pathname === "/oauth/revoke" && method === "POST") {
      return this.handleOAuthRevoke(headers, bodyStr);
    }

    this.lastApiRequestHeaders = { ...headers };
    this.lastRequestedQueryByPath.set(pathname, url.search);

    // Check simulated upstream rate limit (e.g. Bling's 3 req/s)
    const now = Date.now();
    const oneSecondAgo = now - 1000;
    while (this.requestTimestamps.length > 0 && (this.requestTimestamps[0] ?? 0) <= oneSecondAgo) {
      this.requestTimestamps.shift();
    }
    if (this.requestTimestamps.length >= this.options.rateLimitRps) {
      return jsonResponse(
        429,
        {
          error: {
            type: "TOO_MANY_REQUESTS",
            message: "Limite de requisicoes por segundo atingido (Sandbox Bling v3).",
            description: "Respeite o limite de 3 requisicoes por segundo por conta.",
          },
        },
        { "retry-after": "1" }
      );
    }
    this.requestTimestamps.push(now);

    // Validate Bearer token
    const auth = headers["authorization"] ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!bearer || !this.isValidAccessToken(bearer)) {
      return jsonResponse(401, {
        error: {
          type: "UNAUTHENTICATED",
          message: "Token de acesso invalido ou expirado (Sandbox).",
          description: "Utilize o refresh_token em /Api/v3/oauth/token para obter um novo token.",
        },
      });
    }

    // Company basic info (used for multi-tenant companyId -> tenantId webhook auto-routing)
    if (pathname === "/empresas/me/dados-basicos" && method === "GET") {
      return jsonResponse(200, {
        data: {
          id: "sandbox-company-001",
          nome: "Empresa Sandbox ERP Sidecar Ltda",
          cnpj: "00000000000191",
          email: "sandbox@erp-sidecar.local",
        },
      });
    }

    // Deposits (Warehouses)
    if (pathname === "/depositos" && method === "GET") {
      return jsonResponse(200, { data: paginate(this.deposits, url.searchParams) });
    }

    // Homologation state machine (/homologacao/produtos)
    if (pathname.startsWith("/homologacao/produtos")) {
      return this.handleHomologation(method, pathname, headers, bodyStr);
    }

    // Dynamic status modules (/situacoes/modulos & /situacoes/modulos/:id)
    if (pathname === "/situacoes/modulos" && method === "GET") {
      return jsonResponse(200, {
        data: this.modules.map((m) => ({ id: m.id, nome: m.nome, descricao: m.descricao })),
      });
    }
    const modSitMatch = pathname.match(/^\/situacoes\/modulos\/(\d+)$/);
    if (modSitMatch && method === "GET") {
      const modId = Number(modSitMatch[1]);
      const foundMod = this.modules.find((m) => m.id === modId);
      return foundMod
        ? jsonResponse(200, { data: foundMod.situacoes })
        : jsonResponse(404, { error: { type: "RESOURCE_NOT_FOUND", message: "Modulo nao encontrado" } });
    }

    // Products
    if (pathname === "/produtos" && method === "GET") {
      return jsonResponse(200, { data: paginate(this.products, url.searchParams) });
    }
    if (pathname === "/produtos" && method === "POST") {
      const payload = parseJsonSafe(bodyStr);
      const id = ++this.nextId;
      const created = {
        id,
        codigo: String(payload.codigo ?? `SKU-${id}`),
        nome: String(payload.nome ?? "Produto Sandbox"),
        preco: Number(payload.preco ?? 0),
        tipo: String(payload.tipo ?? "P"),
        situacao: String(payload.situacao ?? "A"),
        estoque: { saldoFisicoTotal: 0, saldoVirtualTotal: 0 },
      };
      this.products.push(created);
      return jsonResponse(201, { data: { id } });
    }
    const prodMatch = pathname.match(/^\/produtos\/(\d+)$/);
    if (prodMatch && method === "GET") {
      const id = Number(prodMatch[1]);
      const found = this.products.find((p) => Number(p.id) === id);
      return found
        ? jsonResponse(200, {
            data: {
              ...found,
              tributacao: { ncm: String(found.ncm ?? "") },
            },
          })
        : jsonResponse(404, { error: { type: "RESOURCE_NOT_FOUND", message: "Produto nao encontrado" } });
    }
    if (prodMatch && method === "PATCH") {
      const id = Number(prodMatch[1]);
      const found = this.products.find((p) => Number(p.id) === id);
      if (!found) {
        return jsonResponse(404, { error: { type: "RESOURCE_NOT_FOUND", message: "Produto nao encontrado" } });
      }
      const patch = parseJsonSafe(bodyStr);
      Object.assign(found, patch);
      return jsonResponse(200, { data: { id } });
    }

    // Contacts
    if (pathname === "/contatos" && method === "GET") {
      return jsonResponse(200, { data: paginate(this.contacts, url.searchParams) });
    }

    // Sales Orders
    if (pathname === "/pedidos/vendas" && method === "GET") {
      return jsonResponse(200, { data: paginate(this.orders, url.searchParams) });
    }
    const orderMatch = pathname.match(/^\/pedidos\/vendas\/(\d+)$/);
    if (orderMatch && method === "GET") {
      const id = Number(orderMatch[1]);
      const found = this.orders.find((o) => Number(o.id) === id);
      return found
        ? jsonResponse(200, { data: found })
        : jsonResponse(404, { error: { type: "RESOURCE_NOT_FOUND", message: "Pedido nao encontrado" } });
    }

    // Stock balances
    if (pathname === "/estoques/saldos" && method === "GET") {
      const data = this.products.map((p) => {
        const est = (p.estoque as Record<string, unknown> | undefined) ?? {};
        return {
          produto: { id: p.id },
          saldoFisicoTotal: est.saldoFisicoTotal ?? 0,
          saldoVirtualTotal: est.saldoVirtualTotal ?? 0,
        };
      });
      return jsonResponse(200, { data });
    }

    // Invoices (NF-e & NFC-e) + NF-e document download by chaveAcesso (v341+)
    const nfeDocMatch = pathname.match(/^\/nfe\/documento\/(\d{44})$/);
    if (nfeDocMatch && method === "GET") {
      const chave = nfeDocMatch[1]!;
      const formato = (url.searchParams.get("formato") ?? "pdf").toLowerCase();
      if (formato === "xml") {
        return {
          status: 200,
          headers: {
            "content-type": "application/xml; charset=utf-8",
            "content-disposition": `attachment; filename="nfe-${chave}.xml"`,
          },
          body: `<?xml version="1.0" encoding="UTF-8"?><nfeProc><NFe><infNFe Id="NFe${chave}"/></NFe></nfeProc>`,
        };
      }
      const pdfBytes = new Uint8Array([
        0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a,
        0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a,
        ...Buffer.from(`% Sandbox DANFE ${chave}\n%%EOF\n`, "utf8"),
      ]);
      return {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-disposition": `attachment; filename="danfe-${chave}.pdf"`,
        },
        body: "",
        bodyBytes: pdfBytes,
      };
    }

    if (pathname === "/nfe" && method === "GET") {
      return jsonResponse(200, { data: paginate(this.invoices, url.searchParams) });
    }

    if (pathname === "/nfce" && method === "GET") {
      return jsonResponse(200, { data: paginate(this.consumerInvoices, url.searchParams) });
    }

    // Financial attachments (Bling v359 multipart/form-data binary uploads)
    const anexosMatch = pathname.match(/^\/contas\/(pagar|receber)\/(\d+)\/anexos$/);
    if (anexosMatch && method === "POST") {
      const receivedBytes =
        req.body instanceof Uint8Array
          ? req.body.byteLength
          : typeof req.body === "string"
            ? Buffer.byteLength(req.body, "utf8")
            : 0;
      return jsonResponse(201, {
        data: {
          tipo: anexosMatch[1],
          contaId: Number(anexosMatch[2]),
          contentType: headers["content-type"] ?? "",
          receivedBytes,
          binaryPreserved: req.body instanceof Uint8Array,
        },
      });
    }

    // Accounts Payable (/contas/pagar)
    if (pathname === "/contas/pagar" && method === "GET") {
      return jsonResponse(200, { data: paginate(this.accountsPayable, url.searchParams) });
    }
    const payableMatch = pathname.match(/^\/contas\/pagar\/(\d+)$/);
    if (payableMatch && method === "GET") {
      const id = Number(payableMatch[1]);
      const found = this.accountsPayable.find((c) => Number(c.id) === id);
      return found
        ? jsonResponse(200, { data: found })
        : jsonResponse(404, { error: { type: "RESOURCE_NOT_FOUND", message: "Conta a pagar nao encontrada" } });
    }

    // Accounts Receivable (/contas/receber)
    if (pathname === "/contas/receber" && method === "GET") {
      return jsonResponse(200, { data: paginate(this.accountsReceivable, url.searchParams) });
    }
    const receivableMatch = pathname.match(/^\/contas\/receber\/(\d+)$/);
    if (receivableMatch && method === "GET") {
      const id = Number(receivableMatch[1]);
      const found = this.accountsReceivable.find((c) => Number(c.id) === id);
      return found
        ? jsonResponse(200, { data: found })
        : jsonResponse(404, { error: { type: "RESOURCE_NOT_FOUND", message: "Conta a receber nao encontrada" } });
    }

    return jsonResponse(404, {
      error: {
        type: "ENDPOINT_NOT_FOUND",
        message: `Sandbox endpoint ${method} ${pathname} not mocked yet.`,
      },
    });
  }

  private handleOAuthToken(
    headers: Record<string, string>,
    rawBody: string
  ): UpstreamHttpResponse {
    const expectedBasic = `Basic ${Buffer.from(
      `${this.options.clientId}:${this.options.clientSecret}`,
      "utf8"
    ).toString("base64")}`;

    if (headers["authorization"] !== expectedBasic) {
      return jsonResponse(401, {
        error: "invalid_client",
        error_description: "Basic Auth client_id/client_secret mismatch (Sandbox).",
      });
    }

    const params = new URLSearchParams(rawBody);
    const grantType = params.get("grant_type");
    const jwtRequested = headers["enable-jwt"] === "1";

    const makeToken = (kind: "access" | "refresh"): string => {
      if (!jwtRequested) {
        return `sbx_${kind}_${crypto.randomBytes(12).toString("hex")}`;
      }
      const hdr = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
      const pl = Buffer.from(
        JSON.stringify({
          iss: "https://api.bling.com.br",
          typ: kind,
          jti: crypto.randomBytes(16).toString("hex"),
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + (kind === "access" ? 21600 : 2592000),
        })
      ).toString("base64url");
      const sig = crypto.randomBytes(32).toString("base64url");
      return `${hdr}.${pl}.${sig}`;
    };

    if (grantType === "authorization_code") {
      const code = params.get("code") ?? "default";
      const accessToken = makeToken("access");
      const refreshToken = makeToken("refresh");
      this.tokens.set(code, {
        accessToken,
        refreshToken,
        usedRefreshTokens: new Set(),
      });
      return jsonResponse(200, {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: 21600,
        token_type: "Bearer",
        scope: "produtos pedidos contatos estoques nfe",
      });
    }

    if (grantType === "refresh_token") {
      const refreshToken = params.get("refresh_token") ?? "";
      for (const state of this.tokens.values()) {
        if (state.usedRefreshTokens.has(refreshToken)) {
          return jsonResponse(400, {
            error: "invalid_grant",
            error_description:
              "Refresh token already rotated/consumed! Concurrent refresh without lock detected.",
          });
        }
        if (state.refreshToken === refreshToken) {
          state.usedRefreshTokens.add(refreshToken);
          state.accessToken = makeToken("access");
          state.refreshToken = makeToken("refresh");
          return jsonResponse(200, {
            access_token: state.accessToken,
            refresh_token: state.refreshToken,
            expires_in: 21600,
            token_type: "Bearer",
            scope: "produtos pedidos contatos estoques nfe",
          });
        }
      }

      return jsonResponse(400, {
        error: "invalid_grant",
        error_description: "Unknown refresh_token (Sandbox).",
      });
    }

    return jsonResponse(400, {
      error: "unsupported_grant_type",
      error_description: `Unsupported grant_type: ${grantType}`,
    });
  }

  private handleOAuthRevoke(
    headers: Record<string, string>,
    rawBody: string
  ): UpstreamHttpResponse {
    const expectedBasic = `Basic ${Buffer.from(
      `${this.options.clientId}:${this.options.clientSecret}`,
      "utf8"
    ).toString("base64")}`;

    if (headers["authorization"] !== expectedBasic) {
      return jsonResponse(401, {
        error: "invalid_client",
        error_description: "Basic Auth client_id/client_secret mismatch (Sandbox).",
      });
    }

    const params = new URLSearchParams(rawBody);
    const token = params.get("token") ?? "";
    for (const [key, state] of this.tokens.entries()) {
      if (state.accessToken === token || state.refreshToken === token) {
        this.tokens.delete(key);
        return jsonResponse(200, {
          revoked: true,
          token_type_hint: params.get("token_type_hint") ?? "refresh_token",
          revoke_action: params.get("revoke_action") ?? null,
          revoke_target: params.get("revoke_target") ?? null,
        });
      }
    }

    // RFC 7009 revocation is idempotent (HTTP 200 even if token is already invalid)
    return jsonResponse(200, { revoked: true });
  }

  private handleHomologation(
    method: string,
    pathname: string,
    headers: Record<string, string>,
    rawBody?: string
  ): UpstreamHttpResponse {
    const incomingHash = headers["x-bling-homologacao"];
    const nextHash = () =>
      crypto
        .createHash("sha256")
        .update(`${Date.now()}-${Math.random()}`)
        .digest("base64");

    // Step 1: GET /homologacao/produtos
    if (method === "GET" && pathname === "/homologacao/produtos") {
      const hash = nextHash();
      const now = Date.now();
      const samplePayload = {
        nome: "Copo Termico ERP Sidecar",
        preco: 89.9,
        codigo: "HOMOLOG-001",
      };
      this.homologation = {
        expectedStep: "POST",
        expectedHeader: hash,
        productId: null,
        productPayload: samplePayload,
        startedAt: now,
        lastStepAt: now,
        simulated401Fired: false,
      };
      return jsonResponse(200, { data: samplePayload }, { "x-bling-homologacao": hash });
    }

    // Official Bling homologation time limits: <= 10s total, <= 2s between requests
    const now = Date.now();
    if (this.homologation.startedAt && now - this.homologation.startedAt > 10_000) {
      return jsonResponse(400, {
        error: {
          type: "BAD_REQUEST",
          message: "Tempo limite total de 10 segundos da homologacao excedido.",
          description: "Reinicie o fluxo a partir de GET /homologacao/produtos.",
        },
      });
    }
    if (this.homologation.lastStepAt && now - this.homologation.lastStepAt > 2_000) {
      return jsonResponse(400, {
        error: {
          type: "BAD_REQUEST",
          message: "Intervalo maximo de 2 segundos entre requisicoes da homologacao excedido.",
          description: "Revise o pacing entre etapas e reinicie o fluxo.",
        },
      });
    }

    // All subsequent steps require matching x-bling-homologacao header
    if (!incomingHash || incomingHash !== this.homologation.expectedHeader) {
      return jsonResponse(400, {
        error: {
          type: "BAD_REQUEST",
          message:
            "Header x-bling-homologacao ausente ou divergente da etapa anterior.",
          description: "Informe o hash x-bling-homologacao retornado na resposta anterior.",
        },
      });
    }

    // Step 2: POST /homologacao/produtos
    if (
      method === "POST" &&
      pathname === "/homologacao/produtos" &&
      this.homologation.expectedStep === "POST"
    ) {
      const hash = nextHash();
      const id = ++this.nextId;
      this.homologation.expectedStep = "PUT";
      this.homologation.expectedHeader = hash;
      this.homologation.productId = id;
      this.homologation.productPayload = parseJsonSafe(rawBody);
      this.homologation.lastStepAt = now;
      return jsonResponse(
        201,
        { data: { id, ...this.homologation.productPayload } },
        { "x-bling-homologacao": hash }
      );
    }

    // Step 3: PUT /homologacao/produtos/:id
    // Official Bling homologation revokes access_token once mid-flow to validate refresh_token usage!
    if (
      method === "PUT" &&
      pathname === `/homologacao/produtos/${this.homologation.productId}` &&
      this.homologation.expectedStep === "PUT"
    ) {
      if (
        this.options.simulateHomologation401 !== false &&
        !this.homologation.simulated401Fired
      ) {
        this.homologation.simulated401Fired = true;
        this.invalidateAccessTokens();
        return jsonResponse(401, {
          error: {
            type: "UNAUTHENTICATED",
            message:
              "Access token invalidado propositalmente durante a homologacao (Sandbox). Renove com refresh_token.",
            description: "Conforme developer.bling.com.br/homologacao, utilize o refresh_token e repita o passo.",
          },
        });
      }

      const body = parseJsonSafe(rawBody);
      if (body.nome !== "Copo" && body.descricao !== "Copo") {
        return jsonResponse(400, {
          error: {
            type: "VALIDATION_ERROR",
            message: 'Passo 3 da homologacao exige alteracao do nome/descricao para "Copo".',
            description: 'Envie nome: "Copo" (ou descricao: "Copo") no PUT.',
          },
        });
      }

      const hash = nextHash();
      this.homologation.expectedStep = "PATCH";
      this.homologation.expectedHeader = hash;
      this.homologation.lastStepAt = now;
      return jsonResponse(204, null, { "x-bling-homologacao": hash });
    }

    // Step 4: PATCH /homologacao/produtos/:id/situacoes
    if (
      method === "PATCH" &&
      pathname === `/homologacao/produtos/${this.homologation.productId}/situacoes` &&
      this.homologation.expectedStep === "PATCH"
    ) {
      const hash = nextHash();
      this.homologation.expectedStep = "DELETE";
      this.homologation.expectedHeader = hash;
      this.homologation.lastStepAt = now;
      return jsonResponse(204, null, { "x-bling-homologacao": hash });
    }

    // Step 5: DELETE /homologacao/produtos/:id
    if (
      method === "DELETE" &&
      pathname === `/homologacao/produtos/${this.homologation.productId}` &&
      this.homologation.expectedStep === "DELETE"
    ) {
      const hash = nextHash();
      this.homologation.expectedStep = "DONE";
      this.homologation.expectedHeader = hash;
      this.homologation.lastStepAt = now;
      return jsonResponse(204, null, { "x-bling-homologacao": hash });
    }

    return jsonResponse(400, {
      error: {
        type: "HOMOLOGATION_STEP_OUT_OF_ORDER",
        message: `Expected step ${this.homologation.expectedStep}, received ${method} ${pathname}`,
      },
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

function paginate<T>(items: T[], params: URLSearchParams): T[] {
  const page = Math.max(1, Number(params.get("pagina") ?? 1));
  const limit = Math.min(100, Math.max(1, Number(params.get("limite") ?? 100)));
  const start = (page - 1) * limit;
  return items.slice(start, start + limit);
}

function parseJsonSafe(raw?: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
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
