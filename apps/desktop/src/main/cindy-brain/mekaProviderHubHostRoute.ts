import { parsePluginInstanceId } from '../../shared/pluginIdentity.js';
import { createLogger } from '../logger.js';
import { verifyInstalledMarketManifest, type InstalledMarketManifestIdentity } from '../plugin-market/installedManifestIdentity.js';
import type { MarketInstallationLookup } from './connectionAudienceResolver.js';
import type { GhostInstallReceipt } from './ghostInstallReceipt.js';
import { mekaDevRuntimeId } from './mekaDevRuntimeId.js';
import {
  handleMekaProviderHubHostRequest,
  type MekaProviderHubAuthorization,
  type MekaProviderHubSlotDeps,
} from './mekaProviderHubSlot.js';

export const MEKA_PROVIDER_HUB_PLUGIN_ID = 'meka-provider-hub' as const;
const MEKA_PROVIDER_HUB_DEV_RUNTIME_ID = mekaDevRuntimeId(MEKA_PROVIDER_HUB_PLUGIN_ID);
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const log = createLogger('meka-provider-hub-route');

export interface MekaProviderHubDevPackageIdentity {
  pluginId: string;
  packageSha256: string;
}

function rejectAuthorization(reason: string, ghostId: string): null {
  log.warn('Meka Provider Hub host authorization rejected', { reason, ghostId });
  return null;
}

export function approvedMekaProviderHubSource(input: {
  instance: string;
  receipt: GhostInstallReceipt;
  installed: InstalledMarketManifestIdentity;
  market: MarketInstallationLookup;
  developmentPackageIdentity?: MekaProviderHubDevPackageIdentity | null;
}): MekaProviderHubAuthorization | null {
  const { instance, receipt, installed, market, developmentPackageIdentity } = input;
  const identity = parsePluginInstanceId(instance);
  if (!identity || identity.namespace !== null) {
    return rejectAuthorization('invalid-instance-identity', instance);
  }
  if (receipt.namespace != null) {
    return rejectAuthorization('receipt-namespace-present', identity.ghostId);
  }
  if (!receipt.enabled) {
    return rejectAuthorization('receipt-disabled', identity.ghostId);
  }
  if (receipt.manifest.mekaProviderHub !== true || installed.manifest.mekaProviderHub !== true) {
    return rejectAuthorization('capability-not-declared', identity.ghostId);
  }
  if (receipt.manifest.id !== identity.ghostId || installed.manifest.id !== identity.ghostId) {
    return rejectAuthorization('manifest-id-mismatch', identity.ghostId);
  }
  if (!SHA256_HEX_RE.test(receipt.packageSha256 ?? '')) {
    return rejectAuthorization('receipt-package-sha-invalid', identity.ghostId);
  }
  if (identity.ghostId !== MEKA_PROVIDER_HUB_PLUGIN_ID && identity.ghostId !== MEKA_PROVIDER_HUB_DEV_RUNTIME_ID) {
    return rejectAuthorization('ghost-id-not-allowed', identity.ghostId);
  }

  if (developmentPackageIdentity) {
    if (identity.ghostId !== MEKA_PROVIDER_HUB_DEV_RUNTIME_ID) {
      return rejectAuthorization('dev-runtime-id-mismatch', identity.ghostId);
    }
    if (developmentPackageIdentity.pluginId !== MEKA_PROVIDER_HUB_PLUGIN_ID) {
      return rejectAuthorization('dev-plugin-id-mismatch', identity.ghostId);
    }
    if (!SHA256_HEX_RE.test(developmentPackageIdentity.packageSha256)) {
      return rejectAuthorization('dev-package-sha-invalid', identity.ghostId);
    }
    return { id: MEKA_PROVIDER_HUB_PLUGIN_ID, revision: receipt.revision };
  }

  if (identity.ghostId !== MEKA_PROVIDER_HUB_PLUGIN_ID) {
    return rejectAuthorization('dev-identity-missing', identity.ghostId);
  }

  if (
    market.kind !== 'found'
    || !market.record.installed
    || market.record.ghostId !== MEKA_PROVIDER_HUB_PLUGIN_ID
    || market.record.source !== 'market'
    || market.record.namespace != null
    || market.record.sha256 !== receipt.packageSha256
    || !verifyInstalledMarketManifest(market.record, installed)
  ) {
    return rejectAuthorization('market-verification-failed', identity.ghostId);
  }

  return { id: MEKA_PROVIDER_HUB_PLUGIN_ID, revision: receipt.revision };
}

export function readApprovedMekaProviderHubPlugin(
  instance: string,
  ports: {
    target(instance: string): {
      dir: string;
      enabled: boolean;
      namespace?: string | null;
      manifest: { id: string; mekaProviderHub?: true };
      approval: { revision: string };
    } | null | undefined;
    receipt(instance: string, revision: string): GhostInstallReceipt | null;
    installed(directory: string): InstalledMarketManifestIdentity | null;
    market(id: string): MarketInstallationLookup;
    developmentPackageIdentity(instance: string): MekaProviderHubDevPackageIdentity | null;
  },
): MekaProviderHubAuthorization | null {
  const target = ports.target(instance);
  if (!target?.enabled || target.manifest.mekaProviderHub !== true || target.namespace != null) {
    return rejectAuthorization('target-not-eligible', instance);
  }
  const receipt = ports.receipt(instance, target.approval.revision);
  const installed = receipt ? ports.installed(target.dir) : null;
  if (!receipt || receipt.revision !== target.approval.revision || !installed) {
    return rejectAuthorization('receipt-or-installed-missing', instance);
  }
  return approvedMekaProviderHubSource({
    instance,
    receipt,
    installed,
    market: ports.market(target.manifest.id),
    developmentPackageIdentity: ports.developmentPackageIdentity(instance),
  });
}

export function handleMekaProviderHubElectronRequest(
  sender: { isDestroyed(): boolean; id: number },
  instance: string,
  payload: unknown,
  resolveSender: (id: number) => string | undefined | null,
  route: (instance: string, payload: unknown, current: () => boolean) => Promise<unknown>,
): Promise<unknown> {
  return route(instance, payload, () => !sender.isDestroyed() && resolveSender(sender.id) === instance);
}

export interface MekaProviderHubHostRouteDeps extends Omit<MekaProviderHubSlotDeps, 'authorize'> {
  approvedPlugin(instance: string): MekaProviderHubAuthorization | null;
  current(): boolean;
}

export function dispatchMekaProviderHubHostRequest(
  deps: MekaProviderHubHostRouteDeps,
  instance: string,
  payload: unknown,
) {
  return handleMekaProviderHubHostRequest(
    {
      authorize: (id) => (deps.current() ? deps.approvedPlugin(id) : null),
      getCapabilities: deps.getCapabilities,
      listDevicesAndProviders: deps.listDevicesAndProviders,
      getHubState: deps.getHubState,
      setHubEnabled: deps.setHubEnabled,
      setShareQuotaEnabled: deps.setShareQuotaEnabled,
      setProviderShare: deps.setProviderShare,
      removeSource: deps.removeSource,
      syncNow: deps.syncNow,
      openPsbConsole: deps.openPsbConsole,
      openDeviceLinkSettings: deps.openDeviceLinkSettings,
      openOrgSignIn: deps.openOrgSignIn,
    },
    instance,
    payload,
  );
}
