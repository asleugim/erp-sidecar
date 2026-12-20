import { blingV3Preset } from "./bling-v3.js";
import { mercadoLivrePreset } from "./mercado-livre.js";
import { olistV3Preset } from "./olist-v3.js";
import type { ErpProviderPreset } from "./types.js";

export { blingV3Preset } from "./bling-v3.js";
export {
  mercadoLivrePreset,
  mercadoLivreTopicToPrefixes,
} from "./mercado-livre.js";
export { olistV3Preset, olistWebhookEventToPrefixes } from "./olist-v3.js";
export type { ErpProviderPreset } from "./types.js";

const registry = new Map<string, ErpProviderPreset>([
  [blingV3Preset.id, blingV3Preset],
  [olistV3Preset.id, olistV3Preset],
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
