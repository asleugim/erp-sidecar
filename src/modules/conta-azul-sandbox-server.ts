import crypto from "node:crypto";
import type {
  UpstreamHttpResponse,
  UpstreamTransport,
} from "../core/oauth-manager.js";
import { CONTA_AZUL_VALID_PAGE_SIZES } from "../providers/conta-azul-v2.js";
import { signContaAzulWebhook } from "../storage/crypto.js";

interface ContaAzulTokenState {
  accessToken: string;
  refreshToken: string;
  usedRefreshTokens: Set<string>;
  revoked: boolean;
}

export interface ContaAzulSandboxOptions {
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  webhookPreviousSecret?: string;
  rateLimitRps?: number;
  rateLimitPerMinute?: number;
}

const VALID_PAGE_SIZE_SET = new Set<number>(CONTA_AZUL_VALID_PAGE_SIZES);

/**
 * Built-in local Conta Azul API v2 (`https://api-v2.contaazul.com`) Sandbox / Mock Server.
 *
 * Conta Azul does not provide an isolated API sandbox environment (only a 30-day dev ERP account).
 * This in-memory server faithfully reproduces the latest 2026 Conta Azul v2 contracts from
 * `developers.contaazul.com`:
 * - OAuth 2.0 `POST /oauth/token` with HTTP Basic Auth, 1h `access_token`, rotating 2y `refresh_token`,
 *   and structured `400 invalid_grant` errors with `error_subtype` (`access_revoked`, `invalid_refresh_token`, `invalid_client`)
 * - Programmatic connection revocation `DELETE /oauth/connections/{id_empresa}` (idempotent 204)
 * - Rate limit enforcement (10 req/s & 600 req/min) returning `429` with `Retry-After` + `too_many_requests`
 * - Mixed JSON list envelopes: `{ items }` for `/v1/pessoas` & `/v1/produtos`; `{ itens }` for `/v1/venda/busca`,
 *   `/v1/notas-fiscais`, `/v1/notas-fiscais-servico`, `/v1/servicos`, and `/v1/financeiro/*`
 * - Strict enum `tamanho_pagina` (`10 | 20 | 50 | 100`) on `/v1/venda/busca` & `/v1/notas-fiscais-servico`
 * - Strict 15-day max window on `GET /v1/notas-fiscais-servico` & 365-day max window on financial searches
 * - Synchronous `201 Created` on `POST /v1/financeiro/contas-a-pagar` & `contas-a-receber` (post-18/10/2026 contract)
 * - `conciliacoes_pendentes` on `GET /v1/financeiro/contas-financeiras`
 * - Signed `X-CA-Signature-256` webhook generator (supports dual-`v1` rotation & `id_empresa: 0` test events)
 */
export class ContaAzulSandboxServer implements UpstreamTransport {
  private readonly tokens = new Map<string, ContaAzulTokenState>();
  private readonly secondTimestamps: number[] = [];
  private readonly minuteTimestamps: number[] = [];

  readonly companyId = "123456";
  private products: Array<Record<string, unknown>> = [];
  private services: Array<Record<string, unknown>> = [];
  private people: Array<Record<string, unknown>> = [];
  private sales: Array<Record<string, unknown>> = [];
  private invoicesNfe: Array<Record<string, unknown>> = [];
  private invoicesNfse: Array<Record<string, unknown>> = [];
  private financialAccounts: Array<Record<string, unknown>> = [];
  private receivables: Array<Record<string, unknown>> = [];
  private payables: Array<Record<string, unknown>> = [];
  private categories: Array<Record<string, unknown>> = [];
  private costCenters: Array<Record<string, unknown>> = [];
  private contracts: Array<Record<string, unknown>> = [];
  private charges: Array<Record<string, unknown>> = [];
  private baixas: Array<Record<string, unknown>> = [];
  private accountBalances = new Map<string, number>();
  private productNcms = new Map<string, string>();
  private nextSaleNumber = 2048;

  constructor(private readonly options: ContaAzulSandboxOptions) {
    this.seedData();
  }

  private seedData(): void {
    const nowIso = new Date().toISOString().slice(0, 19);
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);

    this.people = [
      {
        id: "6f1d2c3b-8a4e-4f5a-9b6c-7d8e9f0a1b2c",
        id_legado: 4001,
        codigo: "CLI-1042",
        nome: "Exemplo Comercio e Servicos Ltda",
        nome_empresa: "Exemplo Comercio",
        documento: "11222333000181",
        tipo_pessoa: "Jurídica",
        email: "financeiro@exemplo-ca.com.br",
        telefone: "47999887766",
        perfis: [{ tipo_perfil: "Cliente" }],
        ativo: true,
        data_criacao: `${yesterday}T09:00:00`,
        data_alteracao: nowIso,
      },
      {
        id: "7a2e3d4c-9b5f-4e6b-8c7d-8e9f0a1b2c3d",
        id_legado: 4002,
        codigo: "FOR-2001",
        nome: "Distribuidora Sul Insumos Ltda",
        nome_empresa: "Distribuidora Sul",
        documento: "22333444000155",
        tipo_pessoa: "Jurídica",
        email: "vendas@distsul.com.br",
        telefone: "47988776655",
        perfis: [{ tipo_perfil: "Fornecedor" }],
        ativo: true,
        data_criacao: `${yesterday}T10:00:00`,
        data_alteracao: nowIso,
      },
    ];

    this.products = [
      {
        id: "0d4d34e3-5a1e-4d8b-8ed6-e0874ef1ccb8",
        id_legado: 37561,
        codigo: "CA-ERP-001",
        nome: "Leitor de Codigo de Barras USB 2D",
        ean: "7891234567893",
        valor_venda: 249.9,
        custo_medio: 135.0,
        saldo: 24,
        estoque_minimo: 10,
        estoque_maximo: 200,
        nivel_estoque: "PADRAO",
        status: "ATIVO",
        integracao_ecommerce_ativada: true,
      },
      {
        id: "1e5e45f4-6b2f-4e9c-9fe7-f1985fg2ddc9",
        id_legado: 37562,
        codigo: "CA-ERP-002",
        nome: "Impressora Termica NFe/Cupom 80mm",
        ean: "7891234567894",
        valor_venda: 689.0,
        custo_medio: 420.0,
        saldo: 4,
        estoque_minimo: 5,
        estoque_maximo: 50,
        nivel_estoque: "MINIMO",
        status: "ATIVO",
        integracao_ecommerce_ativada: true,
      },
      {
        id: "2f6f5605-7c30-4fa0-a0f8-02a96003eed0",
        id_legado: 37563,
        codigo: "CA-ERP-003",
        nome: "Bobina Termica 80mm Caixa 30un (sem NCM)",
        ean: "",
        valor_venda: 129.9,
        custo_medio: 72.0,
        saldo: 2,
        estoque_minimo: 10,
        estoque_maximo: 100,
        nivel_estoque: "MINIMO",
        status: "ATIVO",
        integracao_ecommerce_ativada: false,
      },
    ];
    this.productNcms.set("0d4d34e3-5a1e-4d8b-8ed6-e0874ef1ccb8", "84716090");
    this.productNcms.set("1e5e45f4-6b2f-4e9c-9fe7-f1985fg2ddc9", "84433299");
    this.productNcms.set("2f6f5605-7c30-4fa0-a0f8-02a96003eed0", "");

    this.services = [
      {
        id: "e7090261-9978-4d37-86f8-0800851da683",
        id_servico: 73233,
        codigo: "SERV-BPO-01",
        descricao: "Consultoria BPO Financeiro Mensal",
        codigo_cnae: "6920602",
        lei_116: "17.19",
        custo: 450,
        preco: 1500,
        status: "ATIVO",
        tipo_servico: "PRESTADO",
      },
    ];

    this.sales = [
      {
        id: "123e4567-e89b-12d3-a456-426614174000",
        id_legado: 88001,
        numero: 2046,
        data: today,
        criado_em: `${today}T10:15:00`,
        data_alteracao: nowIso,
        tipo: "PRODUTO",
        situacao: { nome: "APROVADO", descricao: "Aprovado" },
        total: 938.9,
        cliente: {
          id: "6f1d2c3b-8a4e-4f5a-9b6c-7d8e9f0a1b2c",
          nome: "Exemplo Comercio e Servicos Ltda",
          documento: "11222333000181",
          email: "financeiro@exemplo-ca.com.br",
          telefone: "47999887766",
        },
        itens: [
          { id_produto: "0d4d34e3-5a1e-4d8b-8ed6-e0874ef1ccb8", sku: "CA-ERP-001", ncm: "84716090", quantidade: 1, valor: 249.9 },
          { id_produto: "1e5e45f4-6b2f-4e9c-9fe7-f1985fg2ddc9", sku: "CA-ERP-002", ncm: "84433299", quantidade: 1, valor: 689.0 },
        ],
      },
      {
        id: "223e4567-e89b-12d3-a456-426614174001",
        id_legado: 88002,
        numero: 2047,
        data: yesterday,
        criado_em: `${yesterday}T14:20:00`,
        data_alteracao: `${yesterday}T14:25:00`,
        tipo: "SERVICO",
        situacao: { nome: "EM_ANDAMENTO", descricao: "Em andamento" },
        total: 1500.0,
        cliente: {
          id: "6f1d2c3b-8a4e-4f5a-9b6c-7d8e9f0a1b2c",
          nome: "Exemplo Comercio e Servicos Ltda",
          documento: "11222333000181",
          email: "financeiro@exemplo-ca.com.br",
          telefone: "47999887766",
        },
      },
    ];

    // Official GET /v1/notas-fiscais returns ONLY 5 fields (no id, no valor_total, no id_venda!)
    this.invoicesNfe = [
      {
        numero_nota: 12046,
        chave_acesso: "42261205206246000138550010000120461000120469",
        nome_destinatario: "Exemplo Comercio e Servicos Ltda",
        status: "EMITIDA",
        data_emissao: `${today}T11:00:00Z`,
      },
    ];

    this.invoicesNfse = [
      {
        id: "550e8400-e29b-41d4-a716-446655440099",
        numero_nfse: 315,
        numero_rps: 315,
        numero_venda: "2047",
        id_venda: "223e4567-e89b-12d3-a456-426614174001",
        data_competencia: yesterday,
        documento_cliente: "11222333000181",
        nome_cliente: "Exemplo Comercio e Servicos Ltda",
        codigo_cnae: "6920-6/02",
        cidade_emissao: { nome: "Joinville", estado: "SC" },
        status: "EMITIDA",
      },
    ];

    // Official GET /v1/financeiro/contas-financeiras does NOT return `saldo_atual`
    // (current balance is served by GET /v1/financeiro/contas-financeiras/{id}/saldo-atual)
    this.financialAccounts = [
      {
        id: "a4b7c2d9-1e3f-4c6a-8b5d-9e0f1a2b3c4d",
        nome: "Conta PJ Conta Azul",
        banco: "CONTAAZUL_IP",
        codigo_banco: 0,
        tipo: "CONTA_CORRENTE",
        ativo: true,
        conta_padrao: true,
        possui_config_boleto_bancario: true,
        conciliacoes_pendentes: 3,
        agencia: "0001",
        numero: "10042",
      },
      {
        id: "b5c8d3e0-2f4a-4d7b-9c6e-0f1a2b3c4d5e",
        nome: "Banco Inter Empresarial",
        banco: "INTER",
        codigo_banco: 77,
        tipo: "CONTA_CORRENTE",
        ativo: true,
        conta_padrao: false,
        possui_config_boleto_bancario: false,
        conciliacoes_pendentes: 0,
        agencia: "0001",
        numero: "20084",
      },
    ];
    this.accountBalances.set("a4b7c2d9-1e3f-4c6a-8b5d-9e0f1a2b3c4d", 48250.75);
    this.accountBalances.set("b5c8d3e0-2f4a-4d7b-9c6e-0f1a2b3c4d5e", 19400.0);

    this.categories = [
      { id: "0f1e2d3c-4b5a-4968-8776-655443322110", nome: "Vendas de Produtos", tipo: "RECEITA" },
      { id: "1f2e3d4c-5b6a-4968-8776-655443322111", nome: "Servicos Recorrentes", tipo: "RECEITA" },
      { id: "2f3e4d5c-6b7a-4968-8776-655443322112", nome: "Fornecedores / Estoque", tipo: "DESPESA" },
    ];

    this.costCenters = [
      { id: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a", nome: "Operacoes Comerciais", ativo: true },
      { id: "8c7b6a5f-4e3d-4c2b-9a1f-0e9d8c7b6a5f", nome: "BPO & Consultoria", ativo: true },
    ];

    // Official GET /v1/financeiro/contas-a-receber returns English `status` (`PENDING`, `OVERDUE`,
    // `ACQUITTED`, `PARTIAL`), `status_traduzido`, `pago` (NOT `valor_pago`), and NO `valor_composicao`.
    this.receivables = [
      {
        id: "3c9f2a71-5b4e-4d8a-9f1c-2e7b6a0d4c58",
        status: "PENDING",
        status_traduzido: "PENDENTE",
        descricao: "Venda #2046 - Equipamentos PDV",
        data_vencimento: nextWeek,
        data_competencia: today,
        pago: 0,
        nao_pago: 938.9,
        total: 938.9,
        cliente: {
          id: "6f1d2c3b-8a4e-4f5a-9b6c-7d8e9f0a1b2c",
          nome: "Exemplo Comercio e Servicos Ltda",
        },
        categorias: [{ id: "0f1e2d3c-4b5a-4968-8776-655443322110", nome: "Vendas de Produtos" }],
      },
      {
        id: "4d0a3b82-6c5f-4e9b-a02d-3f8c7b1e5d69",
        status: "OVERDUE",
        status_traduzido: "ATRASADO",
        descricao: "Mensalidade BPO Financeiro (Em atraso)",
        data_vencimento: fiveDaysAgo,
        data_competencia: fiveDaysAgo,
        pago: 0,
        nao_pago: 1500.0,
        total: 1500.0,
        cliente: {
          id: "6f1d2c3b-8a4e-4f5a-9b6c-7d8e9f0a1b2c",
          nome: "Exemplo Comercio e Servicos Ltda",
        },
        categorias: [{ id: "1f2e3d4c-5b6a-4968-8776-655443322111", nome: "Servicos Recorrentes" }],
      },
      {
        id: "77aa11bb-22cc-4dd3-8ee4-55ff66001122",
        status: "ACQUITTED",
        status_traduzido: "QUITADO",
        descricao: "Setup Inicial ERP (Quitado)",
        data_vencimento: yesterday,
        data_competencia: yesterday,
        pago: 800.0,
        nao_pago: 0,
        total: 800.0,
        cliente: {
          id: "6f1d2c3b-8a4e-4f5a-9b6c-7d8e9f0a1b2c",
          nome: "Exemplo Comercio e Servicos Ltda",
        },
        categorias: [{ id: "1f2e3d4c-5b6a-4968-8776-655443322111", nome: "Servicos Recorrentes" }],
      },
    ];

    this.payables = [
      {
        id: "5e1b4c93-7d60-4fa0-b13e-4a9d8c2f6e7a",
        status: "PENDING",
        status_traduzido: "PENDENTE",
        descricao: "Reposicao de Estoque - Distribuidora Sul",
        data_vencimento: nextWeek,
        data_competencia: today,
        pago: 0,
        nao_pago: 2850.0,
        total: 2850.0,
        fornecedor: {
          id: "7a2e3d4c-9b5f-4e6b-8c7d-8e9f0a1b2c3d",
          nome: "Distribuidora Sul Insumos Ltda",
        },
        categorias: [{ id: "2f3e4d5c-6b7a-4968-8776-655443322112", nome: "Fornecedores / Estoque" }],
      },
    ];

    this.charges = [
      {
        id: "c0b4a9c1-1234-4567-89ab-cdef01234567",
        status: "REGISTRADO",
        url: "https://sandbox.contaazul.local/cobrancas/c0b4a9c1-1234-4567-89ab-cdef01234567",
        linha_digitavel: "23793381286008301234567890123401234567890123456",
        codigo_barras: "23791123456789012345678901234567890123456789",
        pix_copia_e_cola:
          "00020126580014br.gov.bcb.pix0136c0b4a9c1-1234-4567-89ab-cdef012345675204000053039865406938.905802BR5913CONTA AZUL6009JOINVILLE62070503***6304ABCD",
      },
    ];

    this.contracts = [
      {
        id: "6f2c5da4-8e71-40b1-c24f-5bae9d307f8b",
        numero: 101,
        status: "ATIVO",
        tipo_pagamento: "BOLETO_BANCARIO",
        total: 1500.0,
        cliente: {
          id: "6f1d2c3b-8a4e-4f5a-9b6c-7d8e9f0a1b2c",
          nome: "Exemplo Comercio e Servicos Ltda",
        },
      },
    ];
  }

  /**
   * Generates a signed Conta Azul webhook delivery using `X-CA-Signature-256`.
   * Supports testing dual-`v1` secret rotation and `id_empresa: 0` portal test events.
   */
  createSignedWebhook(params: {
    tipo: string;
    idNotificacao?: string;
    idEmpresa?: number;
    ocorridoEm?: string;
    dados: Record<string, unknown>;
    timestampSec?: number;
    includePreviousSecret?: boolean;
  }): {
    rawBody: string;
    signatureHeader: string;
    eventIdHeader: string;
  } {
    const idNotificacao = params.idNotificacao ?? crypto.randomUUID();
    const payload = {
      versao: "v1",
      id_notificacao: idNotificacao,
      tipo: params.tipo,
      id_empresa: params.idEmpresa ?? Number(this.companyId),
      ocorrido_em: params.ocorridoEm ?? new Date().toISOString().replace("Z", "-03:00"),
      dados: params.dados,
    };
    const rawBody = JSON.stringify(payload);
    const signed = signContaAzulWebhook({
      rawBody,
      secret: this.options.webhookSecret,
      previousSecret: params.includePreviousSecret
        ? this.options.webhookPreviousSecret
        : undefined,
      timestampSec: params.timestampSec,
    });
    return {
      rawBody,
      signatureHeader: signed.signatureHeader,
      eventIdHeader: idNotificacao,
    };
  }

  invalidateAccessTokens(): void {
    for (const token of this.tokens.values()) {
      token.accessToken = `ca_expired_${crypto.randomBytes(6).toString("hex")}`;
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
      "http://contaazul-sandbox.local"
    );
    const pathname = url.pathname;
    const headers = normalizeHeaders(req.headers);
    const bodyStr =
      req.body instanceof Uint8Array
        ? Buffer.from(req.body).toString("utf8")
        : (req.body ?? "");

    if (pathname === "/oauth/token" && method === "POST") {
      return this.handleOAuthToken(headers, bodyStr);
    }

    // Official Conta Azul rate limits: 10 req/s & 600 req/min per connected company
    const now = Date.now();
    const oneSecAgo = now - 1000;
    const oneMinAgo = now - 60_000;
    while (this.secondTimestamps.length > 0 && (this.secondTimestamps[0] ?? 0) <= oneSecAgo) {
      this.secondTimestamps.shift();
    }
    while (this.minuteTimestamps.length > 0 && (this.minuteTimestamps[0] ?? 0) <= oneMinAgo) {
      this.minuteTimestamps.shift();
    }

    const rpsLimit = this.options.rateLimitRps ?? 10;
    const rpmLimit = this.options.rateLimitPerMinute ?? Math.max(600, Math.round(rpsLimit * 60));

    if (this.secondTimestamps.length >= rpsLimit) {
      return jsonResponse(
        429,
        {
          error: "too_many_requests",
          error_description: `Limite de requisicoes excedido: ate ${rpsLimit} por segundo por conta conectada. Aguarde e tente novamente.`,
        },
        { "retry-after": "1" }
      );
    }

    if (this.minuteTimestamps.length >= rpmLimit) {
      return jsonResponse(
        429,
        {
          error: "too_many_requests",
          error_description: `Limite de requisicoes excedido: ate ${rpmLimit} por minuto por conta conectada. Aguarde e tente novamente.`,
        },
        { "retry-after": "60" }
      );
    }

    this.secondTimestamps.push(now);
    this.minuteTimestamps.push(now);

    const auth = headers["authorization"] ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const tokenState = this.findTokenByAccess(bearer);
    if (!bearer || !tokenState) {
      return jsonResponse(401, {
        error: "invalid_token",
        error_description: "O access token fornecido e invalido ou expirou.",
      });
    }

    // Programmatic revocation: DELETE /oauth/connections/{id_empresa}
    if (pathname.startsWith("/oauth/connections/") && method === "DELETE") {
      const targetId = decodeURIComponent(pathname.slice("/oauth/connections/".length));
      if (targetId !== this.companyId) {
        return jsonResponse(404, {
          error: "Nao existe conexao ativa entre sua aplicacao e a empresa informada.",
        });
      }
      // Idempotent 204: invalidates refresh_token immediately, access_token remains valid until expiry
      tokenState.revoked = true;
      return {
        status: 204,
        headers: {},
        body: "",
      };
    }

    // Connected company discovery
    if (pathname === "/v1/pessoas/conta-conectada" && method === "GET") {
      return jsonResponse(200, {
        id_empresa: this.companyId,
        documento: "05206246000138",
        razao_social: "Empresa Sandbox Conta Azul Ltda",
        nome_fantasia: "Conta Azul Sandbox",
        email: "sandbox@contaazul.local",
        telefone: "47999999999",
        data_fundacao: "2012-01-01",
      });
    }

    // Pessoas (`{ items: [...] }`)
    if (pathname === "/v1/pessoas" && method === "GET") {
      const paged = paginateContaAzul(this.people, url.searchParams);
      return jsonResponse(200, {
        items: paged.slice,
        totalItems: this.people.length,
      });
    }
    if (pathname === "/v1/pessoas" && method === "POST") {
      const body = parseJson(bodyStr);
      const created = {
        id: crypto.randomUUID(),
        id_legado: 4000 + this.people.length + 1,
        ativo: true,
        ...body,
        data_criacao: new Date().toISOString().slice(0, 19),
        data_alteracao: new Date().toISOString().slice(0, 19),
      };
      this.people.push(created);
      return jsonResponse(201, created);
    }

    // Produtos (`{ items: [...] }`)
    if (pathname === "/v1/produtos" && method === "GET") {
      const paged = paginateContaAzul(this.products, url.searchParams);
      return jsonResponse(200, {
        items: paged.slice,
        totalItems: this.products.length,
      });
    }
    // Produto detalhe (`GET /v1/produtos/{id}`) returns top-level detail with `fiscal.ncm.codigo` & `codigo_sku`
    const prodDetailMatch = pathname.match(/^\/v1\/produtos\/([^/]+)$/);
    if (prodDetailMatch && method === "GET") {
      const targetId = decodeURIComponent(prodDetailMatch[1] ?? "");
      const found = this.products.find((p) => String(p.id) === targetId);
      if (!found) {
        return jsonResponse(404, { error: "Produto nao encontrado." });
      }
      const ncmCode = this.productNcms.get(String(found.id)) ?? "";
      return jsonResponse(200, {
        id: found.id,
        nome: found.nome,
        codigo_sku: found.codigo,
        codigo_ean: found.ean,
        ativo: found.status !== "INATIVO",
        estoque: {
          valor_venda: found.valor_venda,
          custo_medio: found.custo_medio,
          quantidade_disponivel: found.saldo,
          quantidade_total: found.saldo,
          quantidade_reservada: 0,
        },
        fiscal: ncmCode
          ? {
              ncm: { id: 1, codigo: ncmCode, descricao: `NCM ${ncmCode}` },
              origem: "NACIONAL",
            }
          : { origem: "NACIONAL" },
      });
    }
    if (pathname === "/v1/produtos" && method === "POST") {
      const body = parseJson(bodyStr);
      const created = {
        id: crypto.randomUUID(),
        id_legado: 37600 + this.products.length + 1,
        status: "ATIVO",
        ...body,
      };
      this.products.push(created);
      return jsonResponse(201, created);
    }

    // Servicos (`{ itens, paginacao }`)
    if (pathname === "/v1/servicos" && method === "GET") {
      const paged = paginateContaAzul(this.services, url.searchParams);
      return jsonResponse(200, {
        itens: paged.slice,
        paginacao: paged.paginacao,
      });
    }

    // Vendas (`GET /v1/venda/busca` enforces enum tamanho_pagina: 10|20|50|100!)
    if (pathname === "/v1/venda/busca" && method === "GET") {
      const rawSize = url.searchParams.get("tamanho_pagina");
      if (rawSize !== null && !VALID_PAGE_SIZE_SET.has(Number(rawSize))) {
        return jsonResponse(400, {
          error: `Parametro tamanho_pagina invalido (${rawSize}). Valores validos: 10, 20, 50, 100.`,
        });
      }
      const paged = paginateContaAzul(this.sales, url.searchParams);
      const total = this.sales.reduce((acc, s) => acc + Number(s.total ?? 0), 0);
      return jsonResponse(200, {
        totais: { total, aprovado: total, cancelado: 0, esperando_aprovacao: 0 },
        quantidades: { total: this.sales.length, aprovado: this.sales.length, cancelado: 0, esperando_aprovacao: 0 },
        total_itens: this.sales.length,
        itens: paged.slice,
      });
    }
    if (pathname === "/v1/venda/proximo-numero" && method === "GET") {
      return jsonResponse(200, { proximo_numero: this.nextSaleNumber });
    }
    if (pathname === "/v1/venda" && method === "POST") {
      const body = parseJson(bodyStr);
      const created = {
        id: crypto.randomUUID(),
        numero: this.nextSaleNumber++,
        data: new Date().toISOString().slice(0, 10),
        ...body,
      };
      this.sales.push(created);
      return jsonResponse(201, created);
    }

    // Notas Fiscais NF-e (`data_inicial` & `data_final` required)
    if (pathname === "/v1/notas-fiscais" && method === "GET") {
      const dIni = url.searchParams.get("data_inicial");
      const dFim = url.searchParams.get("data_final");
      if (!dIni || !dFim) {
        return jsonResponse(400, {
          error: "Os parametros data_inicial e data_final (YYYY-MM-DD) sao obrigatorios.",
        });
      }
      const paged = paginateContaAzul(this.invoicesNfe, url.searchParams);
      return jsonResponse(200, {
        itens: paged.slice,
        paginacao: paged.paginacao,
      });
    }

    // NF-e binary download by 44-digit access key (`GET /v1/notas-fiscais/{chave}`)
    const nfeKeyMatch = pathname.match(/^\/v1\/notas-fiscais\/(\d{44})$/);
    if (nfeKeyMatch && method === "GET") {
      const key = nfeKeyMatch[1] ?? "";
      const found = this.invoicesNfe.find((n) => String(n.chave_acesso) === key);
      if (!found) {
        return jsonResponse(404, { error: "Nota fiscal nao encontrada para a chave informada." });
      }
      if (found.status === "CORRIGIDA_SUCESSO") {
        // ZIP magic bytes PK\x03\x04
        const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
        return {
          status: 200,
          headers: { "content-type": "application/zip" },
          body: "",
          bodyBytes: zipBytes,
        };
      }
      return {
        status: 200,
        headers: { "content-type": "application/xml; charset=utf-8" },
        body: `<?xml version="1.0" encoding="UTF-8"?><nfeProc><NFe><infNFe Id="NFe${key}"><ide><nNF>${String(found.numero_nota)}</nNF></ide></infNFe></NFe></nfeProc>`,
      };
    }

    // Notas Fiscais de Servico NFS-e (`data_competencia_de` & `data_competencia_ate` required, max 15 days!)
    if (pathname === "/v1/notas-fiscais-servico" && method === "GET") {
      const rawSize = url.searchParams.get("tamanho_pagina");
      if (rawSize !== null && !VALID_PAGE_SIZE_SET.has(Number(rawSize))) {
        return jsonResponse(400, {
          error: `Parametro tamanho_pagina invalido (${rawSize}). Valores validos: 10, 20, 50, 100.`,
        });
      }
      const dDe = url.searchParams.get("data_competencia_de");
      const dAte = url.searchParams.get("data_competencia_ate");
      if (!dDe || !dAte) {
        return jsonResponse(400, {
          error: "Os parametros data_competencia_de e data_competencia_ate sao obrigatorios.",
        });
      }
      const spanDays = diffCalendarDays(dDe, dAte);
      if (spanDays === null || spanDays < 0 || spanDays > 15) {
        return jsonResponse(400, {
          error: `Intervalo de data_competencia_de/data_competencia_ate excede o limite maximo de 15 dias (${spanDays ?? "invalido"} dias).`,
        });
      }
      const paged = paginateContaAzul(this.invoicesNfse, url.searchParams);
      return jsonResponse(200, {
        itens: paged.slice,
        paginacao: paged.paginacao,
      });
    }

    // Financeiro: Contas Financeiras (with `conciliacoes_pendentes`!)
    if (
      (pathname === "/v1/financeiro/contas-financeiras" || pathname === "/v1/conta-financeira") &&
      method === "GET"
    ) {
      const paged = paginateContaAzul(this.financialAccounts, url.searchParams);
      return jsonResponse(200, {
        itens: paged.slice,
        itens_totais: this.financialAccounts.length,
      });
    }
    const balanceMatch = pathname.match(
      /^\/v1\/(?:financeiro\/contas-financeiras|conta-financeira)\/([^/]+)\/saldo-atual$/
    );
    if (balanceMatch && method === "GET") {
      const id = balanceMatch[1] ?? "";
      const acc = this.financialAccounts.find((a) => a.id === id);
      if (!acc) return jsonResponse(404, { error: "Conta financeira nao encontrada." });
      return jsonResponse(200, { saldo_atual: this.accountBalances.get(id) ?? 0 });
    }

    // Cobrancas (`GET /v1/financeiro/cobrancas/{id}`, `POST /v1/financeiro/cobrancas`, `GET .../imprimir`)
    const chargePdfMatch = pathname.match(/^\/v1\/financeiro\/cobrancas\/([^/]+)\/imprimir$/);
    if (chargePdfMatch && method === "GET") {
      const id = decodeURIComponent(chargePdfMatch[1] ?? "");
      const found = this.charges.find((ch) => String(ch.id) === id);
      if (!found) return jsonResponse(404, { error: "Cobranca nao encontrada." });
      const pdfBytes = new Uint8Array([
        ...Buffer.from("%PDF-1.4\n", "ascii"),
        0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a,
        ...Buffer.from(`% Conta Azul Boleto ${id}\n%%EOF\n`, "ascii"),
      ]);
      return {
        status: 200,
        headers: { "content-type": "application/pdf" },
        body: "",
        bodyBytes: pdfBytes,
      };
    }
    const chargeGetMatch = pathname.match(
      /^\/v1\/financeiro\/(?:cobrancas|eventos-financeiros\/contas-a-receber\/cobranca)\/([^/]+)$/
    );
    if (chargeGetMatch && method === "GET") {
      const id = decodeURIComponent(chargeGetMatch[1] ?? "");
      const found = this.charges.find((ch) => String(ch.id) === id);
      if (!found) return jsonResponse(404, { error: "Cobranca nao encontrada." });
      return jsonResponse(200, found);
    }
    if (pathname === "/v1/financeiro/cobrancas" && method === "POST") {
      const body = parseJson(bodyStr);
      const id = crypto.randomUUID();
      const tipo = String(body.tipo ?? "PIX_COBRANCA").toUpperCase();
      const created: Record<string, unknown> = {
        id,
        status: "REGISTRADO",
        url: `https://sandbox.contaazul.local/cobrancas/${id}`,
        ...(tipo === "BOLETO"
          ? {
              linha_digitavel: "23793381286008301234567890123401234567890123456",
              codigo_barras: "23791123456789012345678901234567890123456789",
            }
          : {}),
        ...(tipo === "PIX_COBRANCA" || tipo === "BOLETO"
          ? {
              pix_copia_e_cola: `00020126580014br.gov.bcb.pix0136${id}5204000053039865802BR5913CONTA AZUL6009JOINVILLE62070503***6304EF01`,
            }
          : {}),
        ...body,
      };
      this.charges.push(created);
      return jsonResponse(201, created);
    }

    // Baixas (`POST /v1/financeiro/baixas`)
    if (pathname === "/v1/financeiro/baixas" && method === "POST") {
      const body = parseJson(bodyStr);
      const created = {
        id: crypto.randomUUID(),
        versao: 1,
        ...body,
      };
      this.baixas.push(created);
      return jsonResponse(201, created);
    }

    // Financeiro: Contas a Receber & Contas a Pagar (GET requires >=1 date range <= 365 days)
    if (
      (pathname === "/v1/financeiro/contas-a-receber" ||
        pathname === "/v1/financeiro/eventos-financeiros/contas-a-receber/buscar") &&
      method === "GET"
    ) {
      const dateErr = validateFinanceDateParams(url.searchParams);
      if (dateErr) return jsonResponse(400, { error: dateErr });
      const idsClientes = collectMultiParam(url.searchParams, "ids_clientes");
      const filtered =
        idsClientes.length > 0
          ? this.receivables.filter((r) => {
              const cli = r.cliente as Record<string, unknown> | undefined;
              return idsClientes.includes(String(cli?.id ?? ""));
            })
          : this.receivables;
      const paged = paginateContaAzul(filtered, url.searchParams);
      const totalTodos = filtered.reduce((acc, r) => acc + Number(r.total ?? 0), 0);
      const totalPago = filtered.reduce((acc, r) => acc + Number(r.pago ?? 0), 0);
      const totalAberto = filtered.reduce((acc, r) => acc + Number(r.nao_pago ?? 0), 0);
      return jsonResponse(200, {
        itens: paged.slice,
        itens_totais: filtered.length,
        totais: {
          todos: totalTodos,
          pago: { valor: totalPago },
          aberto: { valor: totalAberto },
        },
      });
    }

    if (
      (pathname === "/v1/financeiro/contas-a-pagar" ||
        pathname === "/v1/financeiro/eventos-financeiros/contas-a-pagar/buscar") &&
      method === "GET"
    ) {
      const dateErr = validateFinanceDateParams(url.searchParams);
      if (dateErr) return jsonResponse(400, { error: dateErr });
      const idsFornecedores = collectMultiParam(url.searchParams, "ids_fornecedores");
      const filtered =
        idsFornecedores.length > 0
          ? this.payables.filter((p) => {
              const forn = p.fornecedor as Record<string, unknown> | undefined;
              return idsFornecedores.includes(String(forn?.id ?? ""));
            })
          : this.payables;
      const paged = paginateContaAzul(filtered, url.searchParams);
      const totalTodos = filtered.reduce((acc, r) => acc + Number(r.total ?? 0), 0);
      const totalPago = filtered.reduce((acc, r) => acc + Number(r.pago ?? 0), 0);
      const totalAberto = filtered.reduce((acc, r) => acc + Number(r.nao_pago ?? 0), 0);
      return jsonResponse(200, {
        itens: paged.slice,
        itens_totais: filtered.length,
        totais: {
          todos: totalTodos,
          pago: { valor: totalPago },
          aberto: { valor: totalAberto },
        },
      });
    }

    // Financeiro: Synchronous POST creation (post-18/10/2026 contract -> 201 directly with `id` + `parcelas`, no protocol!)
    if (
      (pathname === "/v1/financeiro/contas-a-receber" ||
        pathname === "/v1/financeiro/eventos-financeiros/contas-a-receber") &&
      method === "POST"
    ) {
      const body = parseJson(bodyStr);
      if (!body.descricao || !body.valor) {
        return jsonResponse(400, { error: "Campos obrigatorios ausentes: descricao e valor." });
      }
      const createdId = crypto.randomUUID();
      const parcelId = crypto.randomUUID();
      const created = {
        id: createdId,
        versao: 1,
        status: "PENDENTE",
        descricao: String(body.descricao),
        valor: Number(body.valor),
        total: Number(body.valor),
        nao_pago: Number(body.valor),
        valor_pago: 0,
        data_vencimento: String(body.data_vencimento ?? new Date().toISOString().slice(0, 10)),
        condicao_pagamento: {
          parcelas: [
            {
              id: parcelId,
              indice: 1,
              valor: Number(body.valor),
              data_vencimento: String(body.data_vencimento ?? new Date().toISOString().slice(0, 10)),
              status: "PENDENTE",
            },
          ],
        },
      };
      this.receivables.push(created);
      return jsonResponse(201, created);
    }

    if (
      (pathname === "/v1/financeiro/contas-a-pagar" ||
        pathname === "/v1/financeiro/eventos-financeiros/contas-a-pagar") &&
      method === "POST"
    ) {
      const body = parseJson(bodyStr);
      if (!body.descricao || !body.valor) {
        return jsonResponse(400, { error: "Campos obrigatorios ausentes: descricao e valor." });
      }
      const createdId = crypto.randomUUID();
      const parcelId = crypto.randomUUID();
      const created = {
        id: createdId,
        versao: 1,
        status: "PENDENTE",
        descricao: String(body.descricao),
        valor: Number(body.valor),
        total: Number(body.valor),
        nao_pago: Number(body.valor),
        valor_pago: 0,
        data_vencimento: String(body.data_vencimento ?? new Date().toISOString().slice(0, 10)),
        condicao_pagamento: {
          parcelas: [
            {
              id: parcelId,
              indice: 1,
              valor: Number(body.valor),
              data_vencimento: String(body.data_vencimento ?? new Date().toISOString().slice(0, 10)),
              status: "PENDENTE",
            },
          ],
        },
      };
      this.payables.push(created);
      return jsonResponse(201, created);
    }

    // Deprecated Protocol API (removed 18/10/2026) -> returns 410 Gone with migration guidance
    if (pathname.startsWith("/v1/protocolo/")) {
      return jsonResponse(410, {
        error: "A API de Protocolos foi descontinuada em 18/10/2026. Leia o id diretamente na resposta 201 do POST /v1/financeiro/contas-a-pagar ou contas-a-receber.",
      });
    }

    if (
      (pathname === "/v1/financeiro/categorias" || pathname === "/v1/categorias") &&
      method === "GET"
    ) {
      return jsonResponse(200, { itens: this.categories, itens_totais: this.categories.length });
    }

    if (
      (pathname === "/v1/financeiro/centros-de-custo" || pathname === "/v1/centro-de-custo") &&
      method === "GET"
    ) {
      return jsonResponse(200, { itens: this.costCenters, itens_totais: this.costCenters.length });
    }

    if (pathname === "/v1/contratos" && method === "GET") {
      return jsonResponse(200, { itens: this.contracts, itens_totais: this.contracts.length });
    }

    if (pathname === "/v1/financeiro/eventos-financeiros/alteracoes" && method === "GET") {
      if (!url.searchParams.get("data_inicio") || !url.searchParams.get("data_fim")) {
        return jsonResponse(400, { error: "Parametros obrigatorios: data_inicio e data_fim." });
      }
      const ids = [...this.receivables, ...this.payables].map((x) => ({ id: x.id }));
      return jsonResponse(200, { itens: ids, itens_totais: ids.length });
    }

    return jsonResponse(404, {
      error: `Conta Azul sandbox endpoint ${method} ${pathname} not mocked.`,
    });
  }

  markNfeCorrected(chaveAcesso: string): void {
    const found = this.invoicesNfe.find((n) => String(n.chave_acesso) === chaveAcesso);
    if (found) {
      found.status = "CORRIGIDA_SUCESSO";
    }
  }

  private handleOAuthToken(
    headers: Record<string, string>,
    rawBody: string
  ): UpstreamHttpResponse {
    const auth = headers["authorization"] ?? "";
    if (!auth.startsWith("Basic ")) {
      return jsonResponse(400, {
        error: "invalid_grant",
        error_subtype: "invalid_client",
        error_description: "O cabecalho Authorization: Basic esta ausente ou malformado.",
      });
    }

    const decoded = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
    const expected = `${this.options.clientId}:${this.options.clientSecret}`;
    if (decoded !== expected) {
      return jsonResponse(400, {
        error: "invalid_grant",
        error_subtype: "invalid_client",
        error_description: "Credenciais Basic Base64(client_id:client_secret) invalidas.",
      });
    }

    const params = new URLSearchParams(rawBody);
    const grantType = params.get("grant_type");

    if (grantType === "authorization_code") {
      const code = params.get("code") ?? "default";
      const accessToken = `ca_access_${crypto.randomBytes(12).toString("hex")}`;
      const refreshToken = `ca_refresh_${crypto.randomBytes(12).toString("hex")}`;
      this.tokens.set(code, {
        accessToken,
        refreshToken,
        usedRefreshTokens: new Set(),
        revoked: false,
      });
      return jsonResponse(200, {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: 3600,
        token_type: "Bearer",
      });
    }

    if (grantType === "refresh_token") {
      const refreshToken = params.get("refresh_token") ?? "";
      for (const state of this.tokens.values()) {
        if (state.refreshToken === refreshToken || state.usedRefreshTokens.has(refreshToken)) {
          if (state.revoked) {
            return jsonResponse(400, {
              error: "invalid_grant",
              error_subtype: "access_revoked",
              error_description:
                "O acesso desta empresa a sua aplicacao foi revogado. Inicie um novo fluxo de autorizacao em /oauth/authorize.",
            });
          }
          if (state.usedRefreshTokens.has(refreshToken)) {
            return jsonResponse(400, {
              error: "invalid_grant",
              error_subtype: "invalid_refresh_token",
              error_description: "O refresh_token ja foi utilizado e substituido.",
            });
          }
          state.usedRefreshTokens.add(refreshToken);
          state.accessToken = `ca_access_${crypto.randomBytes(12).toString("hex")}`;
          state.refreshToken = `ca_refresh_${crypto.randomBytes(12).toString("hex")}`;
          return jsonResponse(200, {
            access_token: state.accessToken,
            refresh_token: state.refreshToken,
            expires_in: 3600,
            token_type: "Bearer",
          });
        }
      }

      return jsonResponse(400, {
        error: "invalid_grant",
        error_subtype: "invalid_refresh_token",
        error_description: "O refresh_token informado nao existe ou expirou.",
      });
    }

    return jsonResponse(400, {
      error: "unsupported_grant_type",
      error_description: `Unsupported grant_type: ${grantType}`,
    });
  }

  private findTokenByAccess(token: string): ContaAzulTokenState | undefined {
    for (const state of this.tokens.values()) {
      if (state.accessToken === token) return state;
    }
    return undefined;
  }
}

function normalizeHeaders(headers?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = v;
  }
  return out;
}

function parseJson(raw?: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function paginateContaAzul<T>(
  list: T[],
  params: URLSearchParams
): {
  slice: T[];
  paginacao: {
    pagina_atual: number;
    tamanho_pagina: number;
    total_itens: number;
    total_paginas: number;
  };
} {
  const pagina = Math.max(1, Number(params.get("pagina") ?? 1));
  const tamanho = Math.min(100, Math.max(1, Number(params.get("tamanho_pagina") ?? 100)));
  const start = (pagina - 1) * tamanho;
  return {
    slice: list.slice(start, start + tamanho),
    paginacao: {
      pagina_atual: pagina,
      tamanho_pagina: tamanho,
      total_itens: list.length,
      total_paginas: Math.max(1, Math.ceil(list.length / tamanho)),
    },
  };
}

function diffCalendarDays(startStr: string, endStr: string): number | null {
  const startMs = Date.parse(startStr.replace(" ", "T"));
  const endMs = Date.parse(endStr.replace(" ", "T"));
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;
  return Math.ceil((endMs - startMs) / 86_400_000);
}

function validateFinanceDateParams(params: URLSearchParams): string | null {
  const primaryPairs: Array<[string, string]> = [
    ["data_vencimento_de", "data_vencimento_ate"],
    ["data_criacao_de", "data_criacao_ate"],
    ["data_alteracao_de", "data_alteracao_ate"],
  ];
  const secondaryPairs: Array<[string, string]> = [
    ["data_competencia_de", "data_competencia_ate"],
    ["data_pagamento_de", "data_pagamento_ate"],
  ];

  let hasPrimary = false;
  for (const [a, b] of [...primaryPairs, ...secondaryPairs]) {
    const va = params.get(a);
    const vb = params.get(b);
    if (va && !vb) return `Parametro ${a} exige ${b}.`;
    if (vb && !va) return `Parametro ${b} exige ${a}.`;
    if (va && vb) {
      const diff = diffCalendarDays(va, vb);
      if (diff === null || diff < 0) return `Intervalo invalido entre ${a} e ${b}.`;
      if (diff > 365) return `Intervalo entre ${a} e ${b} (${diff} dias) excede o maximo de 365 dias.`;
      if (primaryPairs.some(([pa]) => pa === a)) hasPrimary = true;
    }
  }
  if (!hasPrimary) {
    return "E obrigatorio informar ao menos um intervalo completo: data_vencimento_de/ate, data_criacao_de/ate ou data_alteracao_de/ate.";
  }
  return null;
}

function collectMultiParam(params: URLSearchParams, name: string): string[] {
  const values: string[] = [];
  for (const raw of params.getAll(name)) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed) values.push(trimmed);
    }
  }
  return values;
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
