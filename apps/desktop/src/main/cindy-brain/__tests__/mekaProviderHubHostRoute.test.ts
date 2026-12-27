import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { InstalledMarketManifestIdentity } from '../../plugin-market/installedManifestIdentity.js';
import type { GhostInstallReceipt } from '../ghostInstallReceipt.js';
import { mekaDevRuntimeId } from '../mekaDevRuntimeId.js';
import {
  approvedMekaProviderHubSource,
  dispatchMekaProviderHubHostRequest,
} from '../mekaProviderHubHostRoute.js';

const VALID_SHA = 'a'.repeat(64);
const MANIFEST_JSON = JSON.stringify({
  schemaVersion: 3,
  id: 'meka-provider-hub',
  name: 'Meka Provider Hub',
  version: '0.1.0',
  minCindyVersion: '0.1.0',
  entry: 'main.js',
  mekaProviderHub: true,
});
const MANIFEST_SHA = createHash('sha256').update(MANIFEST_JSON).digest('hex');

function makeReceipt(overrides: Partial<GhostInstallReceipt> = {}): GhostInstallReceipt {
  return {
    instanceId: 'meka-provider-hub',
    revision: 'rev-1',
    enabled: true,
    namespace: null,
    packageSha256: VALID_SHA,
    manifest: {
      id: 'meka-provider-hub',
      mekaProviderHub: true,
    } as GhostInstallReceipt['manifest'],
    ...overrides,
  } as GhostInstallReceipt;
}

function makeInstalled(overrides: Partial<InstalledMarketManifestIdentity> = {}): InstalledMarketManifestIdentity {
  return {
    rawManifestSha256: MANIFEST_SHA,
    legacyManifestDigest: MANIFEST_SHA,
    legacyManifestDigests: [MANIFEST_SHA],
    manifest: {
      id: 'meka-provider-hub',
      version: '0.1.0',
      mekaProviderHub: true,
    } as InstalledMarketManifestIdentity['manifest'],
    ...overrides,
  };
}

describe('approvedMekaProviderHubSource strict market and dev authorization', () => {
  it('approves verified market install without network/connection slot', () => {
    const auth = approvedMekaProviderHubSource({
      instance: 'meka-provider-hub',
      receipt: makeReceipt(),
      installed: makeInstalled(),
      market: {
        kind: 'found',
        record: {
          ghostId: 'meka-provider-hub',
          namespace: null,
          installed: true,
          source: 'market',
          sha256: VALID_SHA,
          rawManifestSha256: MANIFEST_SHA,
          version: '0.1.0',
        } as never,
      },
      developmentPackageIdentity: null,
    });
    expect(auth).toEqual({ id: 'meka-provider-hub', revision: 'rev-1' });
  });

  it('approves registered dev plugin when content fingerprint differs from zip sha256 and rejects invalid dev identity', () => {
    const devRuntimeId = mekaDevRuntimeId('meka-provider-hub');
    const contentFingerprintSha = 'b'.repeat(64);
    const auth = approvedMekaProviderHubSource({
      instance: devRuntimeId,
      receipt: makeReceipt({
        packageSha256: VALID_SHA,
        manifest: { id: devRuntimeId, mekaProviderHub: true } as GhostInstallReceipt['manifest'],
      }),
      installed: makeInstalled({
        manifest: { id: devRuntimeId, version: '0.1.0', mekaProviderHub: true } as InstalledMarketManifestIdentity['manifest'],
      }),
      market: { kind: 'absent' },
      developmentPackageIdentity: {
        pluginId: 'meka-provider-hub',
        packageSha256: contentFingerprintSha,
      },
    });
    expect(auth).toEqual({ id: 'meka-provider-hub', revision: 'rev-1' });

    const nonDevRuntimeWithDevIdentity = approvedMekaProviderHubSource({
      instance: 'meka-provider-hub',
      receipt: makeReceipt(),
      installed: makeInstalled(),
      market: { kind: 'absent' },
      developmentPackageIdentity: {
        pluginId: 'meka-provider-hub',
        packageSha256: contentFingerprintSha,
      },
    });
    expect(nonDevRuntimeWithDevIdentity).toBeNull();

    const spoofedRuntime = approvedMekaProviderHubSource({
      instance: 'dev-spoof-plugin',
      receipt: makeReceipt({
        manifest: { id: 'dev-spoof-plugin', mekaProviderHub: true } as GhostInstallReceipt['manifest'],
      }),
      installed: makeInstalled({
        manifest: { id: 'dev-spoof-plugin', version: '0.1.0', mekaProviderHub: true } as InstalledMarketManifestIdentity['manifest'],
      }),
      market: { kind: 'absent' },
      developmentPackageIdentity: {
        pluginId: 'meka-provider-hub',
        packageSha256: contentFingerprintSha,
      },
    });
    expect(spoofedRuntime).toBeNull();

    const wrongPluginId = approvedMekaProviderHubSource({
      instance: devRuntimeId,
      receipt: makeReceipt({
        manifest: { id: devRuntimeId, mekaProviderHub: true } as GhostInstallReceipt['manifest'],
      }),
      installed: makeInstalled({
        manifest: { id: devRuntimeId, version: '0.1.0', mekaProviderHub: true } as InstalledMarketManifestIdentity['manifest'],
      }),
      market: { kind: 'absent' },
      developmentPackageIdentity: {
        pluginId: 'other-plugin',
        packageSha256: contentFingerprintSha,
      },
    });
    expect(wrongPluginId).toBeNull();

    const invalidDevSha = approvedMekaProviderHubSource({
      instance: devRuntimeId,
      receipt: makeReceipt({
        manifest: { id: devRuntimeId, mekaProviderHub: true } as GhostInstallReceipt['manifest'],
      }),
      installed: makeInstalled({
        manifest: { id: devRuntimeId, version: '0.1.0', mekaProviderHub: true } as InstalledMarketManifestIdentity['manifest'],
      }),
      market: { kind: 'absent' },
      developmentPackageIdentity: {
        pluginId: 'meka-provider-hub',
        packageSha256: 'not-a-valid-sha256',
      },
    });
    expect(invalidDevSha).toBeNull();

    const unregisteredDevRuntime = approvedMekaProviderHubSource({
      instance: devRuntimeId,
      receipt: makeReceipt({
        manifest: { id: devRuntimeId, mekaProviderHub: true } as GhostInstallReceipt['manifest'],
      }),
      installed: makeInstalled({
        manifest: { id: devRuntimeId, version: '0.1.0', mekaProviderHub: true } as InstalledMarketManifestIdentity['manifest'],
      }),
      market: { kind: 'absent' },
      developmentPackageIdentity: null,
    });
    expect(unregisteredDevRuntime).toBeNull();
  });

  it('rejects spoofed pluginId, mismatched market sha256, local non-market install, and missing capability', () => {
    expect(approvedMekaProviderHubSource({
      instance: 'other-plugin',
      receipt: makeReceipt({ manifest: { id: 'other-plugin', mekaProviderHub: true } as GhostInstallReceipt['manifest'] }),
      installed: makeInstalled({ manifest: { id: 'other-plugin', version: '0.1.0', mekaProviderHub: true } as InstalledMarketManifestIdentity['manifest'] }),
      market: { kind: 'absent' },
      developmentPackageIdentity: null,
    })).toBeNull();

    expect(approvedMekaProviderHubSource({
      instance: 'meka-provider-hub',
      receipt: makeReceipt(),
      installed: makeInstalled(),
      market: {
        kind: 'found',
        record: {
          ghostId: 'meka-provider-hub',
          namespace: null,
          installed: true,
          source: 'market',
          sha256: 'c'.repeat(64),
          rawManifestSha256: MANIFEST_SHA,
          version: '0.1.0',
        } as never,
      },
      developmentPackageIdentity: null,
    })).toBeNull();

    expect(approvedMekaProviderHubSource({
      instance: 'meka-provider-hub',
      receipt: makeReceipt(),
      installed: makeInstalled(),
      market: {
        kind: 'found',
        record: {
          ghostId: 'meka-provider-hub',
          namespace: null,
          installed: true,
          source: 'local',
          sha256: VALID_SHA,
          manifestSha256: MANIFEST_SHA,
          version: '0.1.0',
        } as never,
      },
      developmentPackageIdentity: null,
    })).toBeNull();

    expect(approvedMekaProviderHubSource({
      instance: 'meka-provider-hub',
      receipt: makeReceipt({ manifest: { id: 'meka-provider-hub' } as GhostInstallReceipt['manifest'] }),
      installed: makeInstalled(),
      market: { kind: 'absent' },
      developmentPackageIdentity: null,
    })).toBeNull();
  });

  it('dispatches all 9 plugin actions and rejects unauthorized or invalid requests', async () => {
    const deps = {
      approvedPlugin: vi.fn(() => ({ id: 'meka-provider-hub' as const, revision: 'rev-1' })),
      current: vi.fn(() => true),
      getCapabilities: vi.fn(() => ({
        hostSupported: true as const,
        version: 1 as const,
        supportsRemoteDevices: true as const,
        psbConsoleUrl: 'https://psb.example.test/cindy-meka/supply/shared',
        orgSignedIn: true,
        deviceLinkReady: true,
        deviceLinkIssues: [],
      })),
      listDevicesAndProviders: vi.fn(async () => ({ hubEnabled: true, shareQuotaEnabled: true, lastSyncAt: 1, lastSyncError: null, devices: [] })),
      getHubState: vi.fn(() => ({
        hubEnabled: true,
        shareQuotaEnabled: true,
        syncing: false,
        lastSyncAt: 1,
        lastSyncError: null,
        activeSourceCount: 1,
        pendingInviteCount: 0,
        psbConsoleUrl: 'https://psb.example.test/cindy-meka/supply/shared',
      })),
      setHubEnabled: vi.fn(async (enabled: boolean) => ({ hubEnabled: enabled })),
      setShareQuotaEnabled: vi.fn(async (enabled: boolean) => ({ shareQuotaEnabled: enabled })),
      setProviderShare: vi.fn(async (input: { hostDeviceId: string; localProviderId: string; enabled: boolean }) => ({
        hostDeviceId: input.hostDeviceId,
        localProviderId: input.localProviderId,
        shareEnabled: input.enabled,
        sourceId: 'mhs_1',
      })),
      removeSource: vi.fn(async (sourceId: string) => ({ sourceId, deleted: true as const })),
      syncNow: vi.fn(async () => ({ hubEnabled: true, lastSyncAt: 2, lastSyncError: null, devices: [] })),
      openPsbConsole: vi.fn(async () => ({ opened: true as const, url: 'https://psb.example.test/cindy-meka/supply/shared' })),
      openDeviceLinkSettings: vi.fn(() => ({ opened: true as const })),
      openOrgSignIn: vi.fn(() => ({ opened: true as const })),
    };

    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'capabilities' }))
      .toMatchObject({ ok: true, data: { hostSupported: true, version: 1 } });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'list_devices_and_providers' }))
      .toMatchObject({ ok: true, data: { hubEnabled: true } });
    expect(deps.listDevicesAndProviders).toHaveBeenLastCalledWith(undefined);
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', {
      kind: 'meka-provider-hub',
      action: 'list_devices_and_providers',
      payload: { passive: true },
    })).toMatchObject({ ok: true, data: { hubEnabled: true } });
    expect(deps.listDevicesAndProviders).toHaveBeenLastCalledWith({ passive: true });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'get_hub_state' }))
      .toMatchObject({ ok: true, data: { activeSourceCount: 1 } });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'set_hub_enabled', payload: { enabled: true } }))
      .toEqual({ ok: true, data: { hubEnabled: true } });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'set_share_quota_enabled', payload: { enabled: false } }))
      .toEqual({ ok: true, data: { shareQuotaEnabled: false } });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'set_share_quota_enabled', payload: { enabled: 'yes' } }))
      .toMatchObject({ ok: false, code: 'INVALID_PARAMS' });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', {
      kind: 'meka-provider-hub',
      action: 'set_provider_share',
      payload: { hostDeviceId: 'dev-1', localProviderId: 'anthropic', enabled: true },
    })).toEqual({ ok: true, data: { hostDeviceId: 'dev-1', localProviderId: 'anthropic', shareEnabled: true, sourceId: 'mhs_1' } });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', {
      kind: 'meka-provider-hub',
      action: 'remove_source',
      payload: { sourceId: 'mhs_1' },
    })).toEqual({ ok: true, data: { sourceId: 'mhs_1', deleted: true } });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'sync_now' }))
      .toMatchObject({ ok: true, data: { lastSyncAt: 2 } });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'open_psb_console' }))
      .toMatchObject({ ok: true, data: { opened: true } });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'open_device_link_settings' }))
      .toEqual({ ok: true, data: { opened: true } });
    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'open_org_signin' }))
      .toEqual({ ok: true, data: { opened: true } });

    expect(await dispatchMekaProviderHubHostRequest(deps, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'unknown' }))
      .toMatchObject({ ok: false, code: 'UNKNOWN_ACTION' });
    expect(await dispatchMekaProviderHubHostRequest({ ...deps, approvedPlugin: () => null }, 'meka-provider-hub', { kind: 'meka-provider-hub', action: 'capabilities' }))
      .toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  });
});
