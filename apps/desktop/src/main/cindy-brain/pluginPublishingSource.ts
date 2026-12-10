import { hasDeliveryNamespace, isOrganizationPluginNamespace } from '../../shared/pluginIdentity.js';
import type { InstalledGhost } from '../../shared/ghost.js';
import type { PluginMarketAuthorizationLookup, PluginMarketInstallationRecord } from '../plugin-market/ledger.js';
import type { PluginInstanceRecord, PluginInstanceReceiptFact } from './pluginInstanceRegistry.js';

export type ChannelMarketLookupReader = () => PluginMarketAuthorizationLookup;

export function projectPluginPublishingSource(
  record: PluginInstanceRecord,
  receipt: PluginInstanceReceiptFact | null | undefined,
  lookup: PluginMarketAuthorizationLookup,
  readChannelMarket?: ChannelMarketLookupReader,
): NonNullable<InstalledGhost['publishingSource']> {
  const unavailable = { kind: 'unavailable' } as const;
  if (!record.active || record.namespaceState !== 'confirmed' || isOrganizationPluginNamespace(record.namespace) ||
    !receipt || !receipt.hasNamespace || receipt.namespace !== record.namespace || receipt.ghostId !== record.ghostId ||
    receipt.revision !== record.receiptRevision || receipt.packageSha256 !== record.packageSha256 ||
    lookup.kind === 'invalid') return unavailable;
  const localSource = (): NonNullable<InstalledGhost['publishingSource']> =>
    record.source === 'manual' || record.source === 'agent-forge'
      ? { kind: 'local', source: record.source } : unavailable;
  const market = lookup.kind === 'found' ? lookup.record : null;
  if (market) {
    if (market.scope !== 'public' || market.organizationId !== null) return unavailable;
    if (market.installed && market.source !== 'market' && market.source !== 'legacy-adopted') return unavailable;
    if (record.source === 'manual' || record.source === 'agent-forge') return localSource();
    if (record.source === 'market' && market.installed && market.namespace === null &&
      market.pluginId === record.pluginId && market.sha256 === receipt.packageSha256)
      return { kind: 'public-market', pluginId: market.pluginId };
    return unavailable;
  }
  if (record.namespace !== null || record.source !== 'manual') return localSource();
  if (!readChannelMarket) return localSource();
  let channelLookup: PluginMarketAuthorizationLookup;
  try {
    channelLookup = readChannelMarket();
  } catch {
    return unavailable;
  }
  if (channelLookup.kind === 'invalid') return unavailable;
  const channelMarket = channelLookup.kind === 'found' ? channelLookup.record : null;
  if (!channelMarket) return localSource();
  const pluginId = channelMarketPluginId(record, receipt, channelMarket);
  return pluginId === null ? unavailable : { kind: 'public-market', pluginId, channel: 'meka' };
}

function channelMarketPluginId(
  record: PluginInstanceRecord,
  receipt: PluginInstanceReceiptFact,
  market: PluginMarketInstallationRecord,
): string | null {
  if (market.installed !== true || market.source !== 'market') return null;
  if (market.ghostId !== record.ghostId) return null;
  if (market.scope === 'organization') return null;
  if (market.scope === 'public' && market.organizationId !== null) return null;
  if (hasDeliveryNamespace(market) && market.namespace !== null) return null;
  if (!market.pluginId || !receipt.packageSha256) return null;
  if (market.sha256 !== receipt.packageSha256) return null;
  if (record.pluginId !== null && record.pluginId !== market.pluginId) return null;
  return market.pluginId;
}

export function projectPluginInstallationSource(
  record: PluginInstanceRecord, receipt: PluginInstanceReceiptFact | null | undefined,
  lookup: PluginMarketAuthorizationLookup,
): NonNullable<InstalledGhost['installationSource']> {
  const unknown = { kind: 'unknown' } as const;
  if (!record.active || record.namespaceState !== 'confirmed' || !receipt || !receipt.hasNamespace ||
      receipt.namespace !== record.namespace || receipt.ghostId !== record.ghostId ||
      receipt.revision !== record.receiptRevision || !receipt.packageSha256 || receipt.packageSha256 !== record.packageSha256) return unknown;
  if (record.namespace === 'local' || record.source === 'manual' || record.source === 'agent-forge' ||
      receipt.installOrigin === 'manual' || receipt.installOrigin === 'agent-forge') return { kind: 'local' };
  if (record.source !== 'market' || lookup.kind !== 'found') return unknown;
  const market = lookup.record;
  if (!market.installed || market.ghostId !== record.ghostId || market.namespace !== record.namespace ||
      (record.pluginId !== null && record.pluginId !== market.pluginId)) return unknown;
  if (market.source === 'git-market' || market.source === 'local-market')
    return market.sourceKey ? { kind: 'third-party' } : unknown;
  if (!['market', 'legacy-adopted'].includes(market.source) || market.sha256 !== receipt.packageSha256) return unknown;
  if (isOrganizationPluginNamespace(record.namespace)) return market.scope === 'organization' && market.organizationId
    ? { kind: 'organization', namespace: record.namespace! } : unknown;
  return record.namespace === null && market.scope === 'public' && market.organizationId === null && record.pluginId === market.pluginId
    ? { kind: 'market' } : unknown;
}

export function projectPluginDefaultSidebarPlacement(
  record: PluginInstanceRecord, receipt: PluginInstanceReceiptFact | null | undefined,
  lookup: PluginMarketAuthorizationLookup, isSuppressed: (pluginId: string) => boolean,
): InstalledGhost['defaultSidebarPlacement'] {
  if (projectPluginInstallationSource(record, receipt, lookup).kind !== 'organization' ||
      lookup.kind !== 'found' || lookup.record.defaultInstall !== true ||
      isSuppressed(lookup.record.pluginId)) return undefined;
  return 'top';
}

export function projectPluginOrganizationAdopted(
  record: PluginInstanceRecord, receipt: PluginInstanceReceiptFact | null | undefined,
  lookup: PluginMarketAuthorizationLookup,
): InstalledGhost['organizationAdopted'] {
  return projectPluginPublishingSource(record, receipt, lookup).kind === 'public-market' &&
    lookup.kind === 'found' && lookup.record.organizationAdopted === true ? true : undefined;
}
