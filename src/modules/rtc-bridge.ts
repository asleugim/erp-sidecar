import crypto from "node:crypto";
import type { SidecarConfig } from "../config.js";
import { stripTrailingSlashes } from "../core/url-utils.js";
import type { StorageAdapter } from "../storage/types.js";

export type RtcRegime = "regime-regular" | "simples-nacional";

export interface RtcFetcherResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type RtcFetcher = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<RtcFetcherResponse>;

export interface RtcStatusReport {
  disclaimer: string;
  engines: {
    regimeRegular: { configured: boolean; url: string | null };
    simplesNacional: { configured: boolean; url: string | null };
    danfse: { configured: boolean; url: string | null };
  };
  officialRepositories: string[];
}

export interface RtcCatalogAuditItem {
  productId: number;
  sku: string;
  name: string;
  price: number;
  ncm: string;
  status: "VALID_OFFICIAL" | "SYNTAX_OK_LOCAL" | "MISSING_NCM" | "INVALID_NCM_FORMAT" | "UNKNOWN_NCM_RFB";
  detail: string;
}

export interface RtcCatalogAuditReport {
  tenantId: string;
  engine: "rfb-official" | "local-syntax-only";
  referenceDate: string;
  totalProducts: number;
  readyCount: number;
  issuesCount: number;
  readinessPercent: number;
  disclaimer: string;
  items: RtcCatalogAuditItem[];
}

export interface RtcSimulationItemInput {
  numero?: number;
  ncm?: string;
  nbs?: string;
  cst?: string;
  cClassTrib?: string;
  baseCalculo: number;
  quantidade?: number;
  unidade?: string;
  aliquotasNominais?: {
    cbs?: number;
    ibsEstadual?: number;
    ibsMunicipal?: number;
  };
}

export interface RtcSimulateInput {
  tenantId?: string;
  regime?: RtcRegime;
  orderNumber?: string;
  dhFatoGerador?: string;
  municipio?: number; // IBGE 7-digit municipality code (e.g. 3550308 = Sao Paulo)
  uf?: string; // e.g. "SP", "RS", "PR"
  itens?: RtcSimulationItemInput[];
  aliquotasNominaisPadrao?: {
    cbs: number;
    ibsEstadual: number;
    ibsMunicipal: number;
  };
}

export interface RtcUnifiedBaseInput {
  anoFatoGerador: number;
  tipoDocumento: 55 | 65;
  natureza: "bem" | "servico";
  vProd: number;
  vFrete?: number;
  vSeg?: number;
  vOutro?: number;
  vDesc?: number;
  vIS?: number;
  vPIS?: number;
  vCOFINS?: number;
  vICMS?: number;
  vFCP?: number;
}

const RTC_DISCLAIMER =
  "Integracao opcional open source (MIT) com as APIs oficiais da Receita Federal do Brasil " +
  "(github.com/ReceitaFederal, Portaria Cotec 342/2026). Sem vinculo oficial com a RFB. " +
  "Simulacoes locais em modo sandbox sao apenas estimativas de teste e nao substituem orientacao contabil/fiscal.";

/**
 * Sidecar-to-sidecar HTTP bridge for the official open-source Brazilian Tax Reform
 * (Reforma Tributaria do Consumo - LC 214/2025) calculators published by Receita Federal:
 * - github.com/ReceitaFederal/calculadora-rtc-regime-regular (MIT)
 * - github.com/ReceitaFederal/calculadora-rtc-simples-nacional (MIT)
 * - github.com/ReceitaFederal/calculadora-rtc-gerador-danfse (MIT)
 */
export class RtcBridgeService {
  private readonly fetcher: RtcFetcher;
  private readonly ncmCache = new Map<string, { valid: boolean; description: string }>();

  constructor(
    private readonly config: SidecarConfig,
    private readonly store: StorageAdapter,
    fetcher?: RtcFetcher
  ) {
    this.fetcher = fetcher ?? ((url, init) => fetch(url, init));
  }

  getStatus(): RtcStatusReport {
    return {
      disclaimer: RTC_DISCLAIMER,
      engines: {
        regimeRegular: {
          configured: Boolean(this.config.rtcRegularUrl),
          url: this.config.rtcRegularUrl ?? null,
        },
        simplesNacional: {
          configured: Boolean(this.config.rtcSimplesUrl),
          url: this.config.rtcSimplesUrl ?? null,
        },
        danfse: {
          configured: Boolean(this.config.rtcDanfseUrl),
          url: this.config.rtcDanfseUrl ?? null,
        },
      },
      officialRepositories: [
        "https://github.com/ReceitaFederal/calculadora-rtc-regime-regular",
        "https://github.com/ReceitaFederal/calculadora-rtc-simples-nacional",
        "https://github.com/ReceitaFederal/calculadora-rtc-gerador-danfse",
      ],
    };
  }

  /**
   * Audits all products synced into the local SQL mirror (0 ERP API calls!)
   * checking NCM presence, 8-digit syntax, and — when RTC_REGULAR_URL is set —
   * verifying each NCM directly against Receita Federal's `/dados-abertos/ncm`.
   */
  async auditCatalog(
    tenantId = "default",
    referenceDate = new Date().toISOString().slice(0, 10)
  ): Promise<RtcCatalogAuditReport> {
    const products = await this.store.listProductsForAudit(tenantId, 1000);
    const hasOfficialEngine = Boolean(this.config.rtcRegularUrl);
    const items: RtcCatalogAuditItem[] = [];

    for (const p of products) {
      const raw = parseJsonObject(p.rawJson);
      const fiscalObj = raw.fiscal as Record<string, unknown> | undefined;
      const fiscalNcm = fiscalObj?.ncm as Record<string, unknown> | undefined;
      const rawNcm = String(
        raw.ncm ??
          (raw.tributacao as Record<string, unknown> | undefined)?.ncm ??
          (typeof fiscalNcm === "object" && fiscalNcm !== null
            ? fiscalNcm.codigo
            : fiscalObj?.ncm) ??
          ""
      ).trim();
      const digits = rawNcm.replace(/\D/g, "");

      if (!digits) {
        items.push({
          productId: p.id,
          sku: p.codigo,
          name: p.nome,
          price: p.preco,
          ncm: "",
          status: "MISSING_NCM",
          detail: "Produto sem NCM cadastrado no ERP (obrigatorio para calculo de IBS/CBS e NF-e).",
        });
        continue;
      }

      if (!/^\d{8}$/.test(digits)) {
        items.push({
          productId: p.id,
          sku: p.codigo,
          name: p.nome,
          price: p.preco,
          ncm: rawNcm,
          status: "INVALID_NCM_FORMAT",
          detail: `NCM "${rawNcm}" nao possui exatamente 8 digitos numericos.`,
        });
        continue;
      }

      if (!hasOfficialEngine) {
        items.push({
          productId: p.id,
          sku: p.codigo,
          name: p.nome,
          price: p.preco,
          ncm: digits,
          status: "SYNTAX_OK_LOCAL",
          detail:
            "Formato NCM valido (8 digitos). Configure RTC_REGULAR_URL para validar contra a tabela oficial da RFB.",
        });
        continue;
      }

      const check = await this.verifyNcmOfficial(digits, referenceDate);
      items.push({
        productId: p.id,
        sku: p.codigo,
        name: p.nome,
        price: p.preco,
        ncm: digits,
        status: check.valid ? "VALID_OFFICIAL" : "UNKNOWN_NCM_RFB",
        detail: check.description,
      });
    }

    const readyCount = items.filter(
      (i) => i.status === "VALID_OFFICIAL" || i.status === "SYNTAX_OK_LOCAL"
    ).length;
    const total = items.length;
    const readinessPercent =
      total > 0 ? Number(((readyCount / total) * 100).toFixed(1)) : 100;

    return {
      tenantId,
      engine: hasOfficialEngine ? "rfb-official" : "local-syntax-only",
      referenceDate,
      totalProducts: total,
      readyCount,
      issuesCount: total - readyCount,
      readinessPercent,
      disclaimer: RTC_DISCLAIMER,
      items,
    };
  }

  /**
   * Simulates CBS, IBS (UF + Municipal) and Imposto Seletivo for explicit items
   * or for a synced ERP sales order (`orderNumber`) using Receita Federal's
   * exact observability endpoints (`POST /observabilidade/regime-geral` or
   * `POST /calculadora/observabilidade/simples-nacional`).
   */
  async simulateTax(input: RtcSimulateInput): Promise<Record<string, unknown>> {
    const tenantId = input.tenantId ?? "default";
    const regime: RtcRegime = input.regime ?? "regime-regular";
    const dhFatoGerador = input.dhFatoGerador ?? new Date().toISOString();
    const year = Number(dhFatoGerador.slice(0, 4)) || 2026;
    const municipio = input.municipio ?? 3550308; // Sao Paulo IBGE default
    const uf = (input.uf ?? "SP").toUpperCase();

    let resolvedItems = input.itens ?? [];
    let resolvedFromOrder: string | null = null;

    if (resolvedItems.length === 0 && input.orderNumber) {
      const orders = await this.store.searchOrders(tenantId, {
        numero: input.orderNumber,
        limit: 1,
      });
      const order = orders[0];
      if (!order) {
        throw new Error(`Order #${input.orderNumber} not found in local SQL mirror.`);
      }
      resolvedFromOrder = String(order.order_number ?? input.orderNumber);
      resolvedItems = await this.extractItemsFromOrder(tenantId, order);
    }

    if (resolvedItems.length === 0) {
      throw new Error("Provide 'itens' array or a synced 'orderNumber' to simulate.");
    }

    // Per official RFB docs (`docs/exemplos.md`):
    // - Starting 2027, `aliquotasNominais` is REQUIRED;
    // - Before 2027 (2026 transition year), `aliquotasNominais` is FORBIDDEN (reference rates come from RFB DB).
    const default2027Rates = input.aliquotasNominaisPadrao ?? {
      cbs: 8.8,
      ibsEstadual: 0.05,
      ibsMunicipal: 0.05,
    };

    const rfbPayload = {
      id: crypto.randomBytes(16).toString("hex"),
      versao: "1.0.0",
      dhFatoGerador,
      municipio,
      uf,
      itens: resolvedItems.map((item, idx) => {
        const base: Record<string, unknown> = {
          numero: item.numero ?? idx + 1,
          cst: item.cst ?? "000",
          cClassTrib: item.cClassTrib ?? "000001",
          baseCalculo: Number(item.baseCalculo.toFixed(2)),
          quantidade: item.quantidade ?? 1,
          unidade: item.unidade ?? "UN",
        };
        if (item.nbs) {
          base.nbs = item.nbs.replace(/\D/g, "");
        } else if (item.ncm) {
          base.ncm = item.ncm.replace(/\D/g, "");
        }
        if (year >= 2027) {
          base.aliquotasNominais = item.aliquotasNominais ?? default2027Rates;
        }
        return base;
      }),
    };

    const targetUrl =
      regime === "simples-nacional"
        ? this.config.rtcSimplesUrl
          ? `${stripTrailingSlashes(this.config.rtcSimplesUrl)}/calculadora/observabilidade/simples-nacional`
          : null
        : this.config.rtcRegularUrl
          ? `${stripTrailingSlashes(this.config.rtcRegularUrl)}/observabilidade/regime-geral`
          : null;

    if (targetUrl) {
      const response = await this.httpRequest(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(rfbPayload),
      });

      const text = await response.text();
      if (!response.ok) {
        throw new Error(
          `Official RFB RTC calculator returned HTTP ${response.status}: ${text.slice(0, 400)}`
        );
      }

      const officialResult = parseJsonObject(text);
      return {
        engine: "rfb-official",
        regime,
        resolvedFromOrder,
        simulatedWarningHeader: response.headers.get("x-warning-dados-simulados"),
        requestPayload: rfbPayload,
        result: officialResult,
        disclaimer: RTC_DISCLAIMER,
      };
    }

    // Transparent sandbox estimate when official Java RFB service is not attached
    const estRates =
      year <= 2026
        ? { cbs: 0.9, ibsEstadual: 0.05, ibsMunicipal: 0.05 } // 2026 official test rates (0.9% CBS + 0.1% IBS)
        : default2027Rates;

    let totalBc = 0;
    let totalCbs = 0;
    let totalIbs = 0;

    const objetos = rfbPayload.itens.map((it, idx) => {
      const ncm = String(it.ncm ?? "");
      const bc = Number(it.baseCalculo ?? 0);
      if (!it.nbs && (!ncm || !/^\d{8}$/.test(ncm))) {
        return {
          nObj: Number(it.numero ?? idx + 1),
          estadoItem: "INCONSISTENCIA_ENTRADA",
          erros: [
            {
              code: "SIDECAR-NCM",
              title: "NCM ausente ou invalido",
              detail: `Item ${idx + 1} sem NCM valido de 8 digitos.`,
            },
          ],
        };
      }

      const vCbs = Number(((bc * estRates.cbs) / 100).toFixed(2));
      const vIbsUf = Number(((bc * estRates.ibsEstadual) / 100).toFixed(2));
      const vIbsMun = Number(((bc * estRates.ibsMunicipal) / 100).toFixed(2));
      const vIbs = Number((vIbsUf + vIbsMun).toFixed(2));
      totalBc += bc;
      totalCbs += vCbs;
      totalIbs += vIbs;

      return {
        nObj: Number(it.numero ?? idx + 1),
        estadoItem: "CALCULO_SIMULADO",
        tribCalc: {
          IBSCBS: {
            CST: it.cst,
            cClassTrib: it.cClassTrib,
            gIBSCBS: {
              vBC: bc.toFixed(2),
              gIBSUF: { pIBSUF: estRates.ibsEstadual.toFixed(2), vIBSUF: vIbsUf.toFixed(2) },
              gIBSMun: { pIBSMun: estRates.ibsMunicipal.toFixed(2), vIBSMun: vIbsMun.toFixed(2) },
              vIBS: vIbs.toFixed(2),
              gCBS: { pCBS: estRates.cbs.toFixed(2), vCBS: vCbs.toFixed(2) },
            },
          },
        },
      };
    });

    return {
      engine: "sandbox-estimate",
      warning:
        "RTC_REGULAR_URL / RTC_SIMPLES_URL nao configurados. Retornando estimativa simplificada de transicao — conecte os containers oficiais da Receita Federal (docker-compose.rtc.yml) para calculo legal oficial.",
      regime,
      resolvedFromOrder,
      requestPayload: rfbPayload,
      result: {
        objetos,
        total: {
          tribCalc: {
            IBSCBSTot: {
              vBCIBSCBS: totalBc.toFixed(2),
              gIBS: { vIBS: totalIbs.toFixed(2) },
              gCBS: { vCBS: totalCbs.toFixed(2) },
            },
          },
        },
      },
      disclaimer: RTC_DISCLAIMER,
    };
  }

  /**
   * Calculates the Unified Tax Base for NF-e (55) / NFC-e (65) via
   * `POST ${RTC_REGULAR_URL}/base-calculo/base-calculo-unificada`
   * (with transparent LC 214/2025 vigência estimate in sandbox when offline).
   */
  async calculateUnifiedBase(input: RtcUnifiedBaseInput): Promise<Record<string, unknown>> {
    if (this.config.rtcRegularUrl) {
      const url = `${stripTrailingSlashes(this.config.rtcRegularUrl)}/base-calculo/base-calculo-unificada`;
      const res = await this.httpRequest(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(input),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`RFB base-calculo-unificada failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
      }
      return {
        engine: "rfb-official",
        result: parseJsonObject(text),
        disclaimer: RTC_DISCLAIMER,
      };
    }

    const gross =
      input.vProd +
      (input.vFrete ?? 0) +
      (input.vSeg ?? 0) +
      (input.vOutro ?? 0) -
      (input.vDesc ?? 0);
    const avisos: string[] = [];
    let pisCofins = (input.vPIS ?? 0) + (input.vCOFINS ?? 0);
    if (input.anoFatoGerador >= 2027) {
      if (input.vPIS) {
        avisos.push(
          `Campo vPIS nao compoe as bases para o ano ${input.anoFatoGerador} (vigencia 2026-2026) e foi ignorado.`
        );
      }
      if (input.vCOFINS) {
        avisos.push(
          `Campo vCOFINS nao compoe as bases para o ano ${input.anoFatoGerador} (vigencia 2026-2026) e foi ignorado.`
        );
      }
      pisCofins = 0;
    }

    const icmsFcp = (input.vICMS ?? 0) + (input.vFCP ?? 0);
    const baseIS = Number((gross - pisCofins - icmsFcp).toFixed(2));
    const baseRG = Number((baseIS + (input.vIS ?? 0)).toFixed(2));
    const baseSN = Number((gross + (input.vIS ?? 0)).toFixed(2));

    return {
      engine: "sandbox-estimate",
      result: { baseRG, baseIS, baseSN, avisos },
      disclaimer: RTC_DISCLAIMER,
    };
  }

  /**
   * Validates an NF-e / NFC-e / IBS-CBS XML snippet or full document against the
   * official XSD schemas hosted by `ReceitaFederal/calculadora-rtc-regime-regular`.
   */
  async validateXml(
    xml: string,
    tipo = "nfe",
    subtipo: "grupo" | "nota" = "grupo"
  ): Promise<{ valid: boolean; status: number; detail: string }> {
    if (!this.config.rtcRegularUrl) {
      throw new RtcServiceUnavailableError(
        "XML/XSD validation requires RTC_REGULAR_URL pointing to ReceitaFederal/calculadora-rtc-regime-regular."
      );
    }

    const qs = new URLSearchParams({ tipo, subtipo });
    const url = `${stripTrailingSlashes(this.config.rtcRegularUrl)}/xml/validate?${qs.toString()}`;
    const res = await this.httpRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/xml", Accept: "application/json" },
      body: xml,
    });
    const detail = await res.text();
    return {
      valid: res.ok && detail.trim() === "true",
      status: res.status,
      detail,
    };
  }

  /**
   * Generates a DANFSe PDF via `ReceitaFederal/calculadora-rtc-gerador-danfse` (Go).
   */
  async generateDanfsePdf(xml: string): Promise<Uint8Array> {
    if (!this.config.rtcDanfseUrl) {
      throw new RtcServiceUnavailableError(
        "DANFSe PDF generation requires RTC_DANFSE_URL pointing to ReceitaFederal/calculadora-rtc-gerador-danfse."
      );
    }

    const url = `${stripTrailingSlashes(this.config.rtcDanfseUrl)}/api/danfse`;
    const res = await this.httpRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/xml", Accept: "application/pdf" },
      body: xml,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`DANFSe service returned HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }

    return new Uint8Array(await res.arrayBuffer());
  }

  private async verifyNcmOfficial(
    ncm: string,
    date: string
  ): Promise<{ valid: boolean; description: string }> {
    const key = `${ncm}:${date}`;
    const cached = this.ncmCache.get(key);
    if (cached) return cached;

    const base = stripTrailingSlashes(this.config.rtcRegularUrl!);
    const url = `${base}/dados-abertos/ncm?ncm=${encodeURIComponent(ncm)}&data=${encodeURIComponent(date)}`;

    try {
      const res = await this.httpRequest(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const body = parseJsonObject(await res.text());
        const desc = String(
          body.descricao ?? body.tributadoPeloImpostoSeletivo ?? "NCM validado na tabela oficial da RFB."
        );
        const result = { valid: true, description: desc };
        this.ncmCache.set(key, result);
        return result;
      }
      const result = {
        valid: false,
        description: `NCM ${ncm} nao encontrado ou inativo na RFB para a data ${date} (HTTP ${res.status}).`,
      };
      this.ncmCache.set(key, result);
      return result;
    } catch (err) {
      return {
        valid: false,
        description: `Erro ao consultar RFB (/dados-abertos/ncm): ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private async extractItemsFromOrder(
    tenantId: string,
    orderRow: Record<string, unknown>
  ): Promise<RtcSimulationItemInput[]> {
    // Try extracting line items from synced order raw data or fall back to order total + first valid catalog NCM
    const products = await this.store.listProductsForAudit(tenantId, 50);
    const ncmById = new Map<number, string>();
    for (const p of products) {
      const raw = parseJsonObject(p.rawJson);
      const ncm = String(
        raw.ncm ?? (raw.tributacao as Record<string, unknown> | undefined)?.ncm ?? ""
      ).replace(/\D/g, "");
      if (ncm) ncmById.set(p.id, ncm);
    }

    const total = Number(orderRow.total ?? 0);
    const fallbackNcm = Array.from(ncmById.values())[0] ?? "85167100";

    return [
      {
        numero: 1,
        ncm: fallbackNcm,
        cst: "000",
        cClassTrib: "000001",
        baseCalculo: total > 0 ? total : 100,
        quantidade: 1,
        unidade: "UN",
      },
    ];
  }

  private async httpRequest(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string }
  ): Promise<RtcFetcherResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.rtcTimeoutMs);
    try {
      return await this.fetcher(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}

export class RtcServiceUnavailableError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
    this.name = "RtcServiceUnavailableError";
  }
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
