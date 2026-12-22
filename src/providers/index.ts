import { blingV3Preset } from "./bling-v3.js";
import { contaAzulV2Preset } from "./conta-azul-v2.js";
import { mercadoLivrePreset } from "./mercado-livre.js";
import { olistV3Preset } from "./olist-v3.js";
import type { ErpProviderPreset } from "./types.js";

export { blingV3Preset } from "./bling-v3.js";
export {
  CONTA_AZUL_VALID_PAGE_SIZES,
  computeContaAzulInstallmentStatus,
  contaAzulV2Preset,
  contaAzulWebhookEventToPrefixes,
  getBrasiliaDateIso,
  normalizeContaAzulPageSize,
  normalizeContaAzulStatus,
  type ContaAzulPageSize,
} from "./conta-azul-v2.js";
export {
  mercadoLivrePreset,
  mercadoLivreTopicToPrefixes,
} from "./mercado-livre.js";
export {
  OLIST_INVOICE_STATUS_MAP,
  OLIST_ORDER_STATUS_MAP,
  normalizeOlistInvoiceStatus,
  normalizeOlistOrderStatus,
  olistV3Preset,
  olistWebhookEventToPrefixes,
} from "./olist-v3.js";
export type { ErpProviderPreset } from "./types.js";

const registry = new Map<string, ErpProviderPreset>([
  [blingV3Preset.id, blingV3Preset],
  [olistV3Preset.id, olistV3Preset],
  [contaAzulV2Preset.id, contaAzulV2Preset],
  [mercadoLivrePreset.id, mercadoLivrePreset],
]);

export function getProviderPreset(id: string): ErpProviderPreset | undefined {
  return registry.get(id);
}

export function listProviderPresets(): ErpProviderPreset[] {
  return Array.from(registry.values());
}

export function registerProviderPreset(preset: ErpProviderPreset): void {
  registry.set(preset.id, preset);
}
