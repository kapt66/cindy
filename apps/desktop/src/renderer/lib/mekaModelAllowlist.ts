import {
  getModel,
  isModelSelectableForNewRoute,
  resolveStoredModelEntry,
  unifiedModelEntries,
  type AgentKind,
  type CatalogModel,
  type ProviderView,
  type UnifiedModelEntry,
} from '@cindy/model-providers';
import { parseProviderShareFavoriteSource } from '@cindy/device-link';
import type { MekaModelFilterSelection } from '../../shared/meka-model-filter';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare';

type MekaPickerCandidate = Pick<CatalogModel, 'id' | 'selectedInterface'>;
type MekaProviderIdentity = Pick<ProviderView, 'id' | 'auth' | 'subscriptionPool'>;
type MekaFilterCategory = keyof MekaModelFilterSelection;

export interface MekaPickerContainsContext {
  deviceId?: string | null;
  mekaProviderHubShared?: boolean;
}

export type MekaPickerContains = (
  providerId: string,
  model: MekaPickerCandidate,
  agent: AgentKind,
  context?: MekaPickerContainsContext,
) => boolean;

export function isMekaModelAllowlistExempt(context?: MekaPickerContainsContext): boolean {
  if (!context) return false;
  return context.mekaProviderHubShared === true || isProviderShareAgentDeviceId(context.deviceId);
}

const MEKA_MANAGED_PROVIDER_ID = 'meka';
const MEKA_CODEX_BYOK_PREFIX = 'byok-openai-codex/';
const MEKA_CODEX_PROVIDER_IDS = new Set(['openai', 'openai-codex', 'byok-openai-codex']);

function mekaAddIdVariants(ids: Set<string>, id: string): void {
  ids.add(id);
  if (id.startsWith('chatgpt/')) ids.add(id.slice('chatgpt/'.length));
  if (id.startsWith(MEKA_CODEX_BYOK_PREFIX)) ids.add(id.slice(MEKA_CODEX_BYOK_PREFIX.length));
}

function mekaModelIdentity(model: MekaPickerCandidate): {
  readonly governance: readonly string[];
  readonly matching: readonly string[];
} {
  const governance = new Set<string>();
  mekaAddIdVariants(governance, model.id);
  const wire = model.selectedInterface?.wireModelId;
  const matching = new Set<string>();
  if (wire) {
    mekaAddIdVariants(governance, wire);
    mekaAddIdVariants(matching, wire);
  } else {
    mekaAddIdVariants(matching, model.id);
  }
  return { governance: [...governance], matching: [...matching] };
}

function mekaIsCodexSubscriptionProvider(provider: MekaProviderIdentity): boolean {
  return (
    MEKA_CODEX_PROVIDER_IDS.has(provider.id) ||
    provider.auth?.native === 'codex' ||
    provider.subscriptionPool === 'openai'
  );
}

function mekaGovernedCategory(
  provider: MekaProviderIdentity,
  governanceIds: readonly string[],
): MekaFilterCategory | null {
  if (provider.id === MEKA_MANAGED_PROVIDER_ID) return null;
  if (governanceIds.some((id) => id.startsWith(MEKA_CODEX_BYOK_PREFIX))) {
    return 'openai-codex';
  }
  if (provider.id === 'xd') return 'xd';
  return mekaIsCodexSubscriptionProvider(provider) ? 'openai-codex' : null;
}

function mekaAllowedIds(ids: readonly string[]): Set<string> {
  const allowed = new Set<string>();
  for (const id of ids) mekaAddIdVariants(allowed, id);
  return allowed;
}

export function resolveMekaPickerAllowlist(
  selection: MekaModelFilterSelection | null | undefined,
  options: Parameters<typeof unifiedModelEntries>[0] & {
    isDisabled?: (provider: ProviderView, modelId: string, agent: AgentKind) => boolean;
    isHiddenProvider?: (providerId: string) => boolean;
  },
): MekaPickerContains | null {
  const allowed: Record<MekaFilterCategory, Set<string> | null> = {
    xd: selection?.xd?.length ? mekaAllowedIds(selection.xd) : null,
    'openai-codex': selection?.['openai-codex']?.length
      ? mekaAllowedIds(selection['openai-codex'])
      : null,
  };
  if (!allowed.xd && !allowed['openai-codex']) return null;
  const providers = new Map(options.providers.map((provider) => [provider.id, provider]));
  const matched: Record<MekaFilterCategory, Set<string>> = {
    xd: new Set<string>(),
    'openai-codex': new Set<string>(),
  };
  const entries = unifiedModelEntries({
    ...options,
    keepModel: undefined,
    includePaymentRequired: false,
  });
  for (const entry of entries) {
    const provider = providers.get(entry.providerId);
    if (!provider?.connected || provider.suspended || options.isHiddenProvider?.(provider.id))
      continue;
    for (const agent of entry.candidates) {
      const wireId = entry.capabilities[agent]?.wireModelId;
      if (
        !wireId ||
        provider.routing?.[agent]?.disabled ||
        options.isDisabled?.(provider, wireId, agent)
      )
        continue;
      const model = getModel(provider, wireId, agent);
      if (!model) continue;
      const identity = mekaModelIdentity(model);
      const category = mekaGovernedCategory(provider, identity.governance);
      const allowedIds = category ? allowed[category] : null;
      if (!category || !allowedIds) continue;
      if (
        isModelSelectableForNewRoute(model, { userProvider: provider.source === 'user' }) &&
        identity.matching.some((id) => allowedIds.has(id))
      ) {
        matched[category].add(provider.id);
      }
    }
  }
  if (!matched.xd.size && !matched['openai-codex'].size) return null;
  const contains: MekaPickerContains = (providerId, model, _agent, context) => {
    if (isMekaModelAllowlistExempt(context)) return true;
    const provider = providers.get(providerId);
    if (!provider) return true;
    const identity = mekaModelIdentity(model);
    const category = mekaGovernedCategory(provider, identity.governance);
    if (!category) return true;
    const allowedIds = allowed[category];
    if (!allowedIds || !matched[category].has(providerId)) return true;
    return identity.matching.some((id) => allowedIds.has(id));
  };
  return contains;
}

export function mekaFavoriteHasCandidate(
  entries: readonly UnifiedModelEntry[],
  providers: readonly ProviderView[],
  contains: MekaPickerContains,
  providerId: string,
  modelId: string,
  agent: AgentKind,
  context?: MekaPickerContainsContext,
): boolean {
  if (isMekaModelAllowlistExempt(context) || parseProviderShareFavoriteSource(providerId) !== null) {
    return true;
  }
  const provider = providers.find((item) => item.id === providerId);
  if (!provider) return true;
  const stored = provider.models[agent]?.find(
    (model) => model.id === modelId || model.selectedInterface?.wireModelId === modelId,
  );
  const governance = new Set<string>();
  mekaAddIdVariants(governance, stored?.id ?? modelId);
  if (stored?.selectedInterface?.wireModelId) {
    mekaAddIdVariants(governance, stored.selectedInterface.wireModelId);
  }
  if (mekaGovernedCategory(provider, [...governance]) === null) return true;
  if (stored) return contains(providerId, stored, agent, context);
  const entry = resolveStoredModelEntry(entries, providerId, modelId);
  const member =
    entry?.aliasEntries && resolveStoredModelEntry(entry.aliasEntries, providerId, modelId);
  return (member || entry)?.candidates.includes(agent) ?? false;
}
