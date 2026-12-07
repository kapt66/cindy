/**
 * Local per-model price lookup for plugin-provided ACP engines (`acp-plugin:*`).
 *
 * Prices live in `plugin-engine-prefs.json` alongside each engine's other Settings choices
 * (display name, hidden/suspended, disabled models, reasoning defaults) so ordinary provider
 * price overrides and cross-device catalogues remain untouched.
 */
import { acpHarnessKeyFromProviderId } from '@cindy/maker-core';
import {
  pluginEngineHostProviderIdFromProviderId,
  pluginEngineKeyFromProviderId,
  type PluginEngineModelPrice,
} from '../../shared/pluginEngines.js';
import type { ModelPriceQuote } from '../../shared/regionalMoney.js';
import { readPluginEnginePrefs, type PluginEnginePrefs } from '../maker-host/plugin-engine-prefs-store.js';
import { normalizeModelIdForPricing } from './turnCostCalculator.js';

function lookupModelPrice(
  prices: PluginEnginePrefs['modelPrices'],
  rawModel: string,
  normalizedModel: string,
): PluginEngineModelPrice | undefined {
  if (!prices) return undefined;
  if (Object.prototype.hasOwnProperty.call(prices, rawModel)) return prices[rawModel];
  for (const [id, price] of Object.entries(prices)) {
    if (price && normalizeModelIdForPricing(id) === normalizedModel) return price;
  }
  return undefined;
}

function safeReadPrefs(
  readPrefs: (key: string) => PluginEnginePrefs,
  key: string,
): PluginEnginePrefs | undefined {
  try {
    return readPrefs(key);
  } catch {
    return undefined;
  }
}

/**
 * Resolves the user's configured local price quote for a plugin engine model.
 * Taken-out account providers (`acp-plugin:<key>~<suffix>`) check their own saved prices first
 * and fall back to the base engine's saved prices. Host-routed plugin engines (`…@<hostProvider>`)
 * defer to the host provider's pricing instead.
 */
export function resolvePluginEngineModelPrice(
  providerId: string | null | undefined,
  modelId: string,
  readPrefs: (key: string) => PluginEnginePrefs = readPluginEnginePrefs,
): ModelPriceQuote | undefined {
  const trimmedProvider = providerId?.trim();
  const trimmedModel = modelId.trim();
  if (!trimmedProvider || !trimmedModel) return undefined;
  if (pluginEngineHostProviderIdFromProviderId(trimmedProvider)) return undefined;
  const engineKey = pluginEngineKeyFromProviderId(trimmedProvider);
  if (!engineKey) return undefined;
  const normalizedModel = normalizeModelIdForPricing(trimmedModel);
  const baseKey = acpHarnessKeyFromProviderId(trimmedProvider);
  const saved =
    lookupModelPrice(safeReadPrefs(readPrefs, engineKey)?.modelPrices, trimmedModel, normalizedModel) ??
    (baseKey && baseKey !== engineKey
      ? lookupModelPrice(safeReadPrefs(readPrefs, baseKey)?.modelPrices, trimmedModel, normalizedModel)
      : undefined);
  if (!saved) return undefined;
  return {
    providerId: trimmedProvider,
    modelId: normalizedModel,
    currency: saved.currency,
    source: 'user-override',
    approximate: true,
    inputPerMtok: saved.inputPerMtok,
    outputPerMtok: saved.outputPerMtok,
    ...(saved.cacheReadPerMtok != null ? { cacheReadPerMtok: saved.cacheReadPerMtok } : {}),
    ...(saved.cacheCreatePerMtok != null ? { cacheCreatePerMtok: saved.cacheCreatePerMtok } : {}),
  };
}
