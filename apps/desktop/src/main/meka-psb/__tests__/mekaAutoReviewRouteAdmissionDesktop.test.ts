import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderShareReceived } from '@cindy/device-link';
import { PLUGIN_ENGINES_PUSH } from '../../../shared/pluginEngines.js';

const state = vi.hoisted(() => ({
  onlinePeers: new Set<string>(),
  shares: new Map<string, ProviderShareReceived>(),
  shareReceivedListeners: new Set<(changed: boolean) => void>(),
  shareCatalogListeners: new Set<(deviceId: string) => void>(),
  remotePushListeners: new Set<(deviceId: string, channel: string) => void>(),
}));

vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => 'owner',
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../cindy-brain/pluginHarnesses.js', () => ({
  getPluginHarnessRegistry: () => ({ onChange: () => () => {} }),
}));
vi.mock('../../device-link/index.js', () => ({
  isDeviceLinkPeerOnline: (deviceId: string) => state.onlinePeers.has(deviceId),
  onRemotePushChannel: (listener: (deviceId: string, channel: string) => void) => {
    state.remotePushListeners.add(listener);
    return () => { state.remotePushListeners.delete(listener); };
  },
}));
vi.mock('../../device-link/agentNetRuntime.js', () => ({
  onAgentNetDirectoryChange: () => () => {},
  onAgentNetPathChange: () => () => {},
}));
vi.mock('../../device-link/providerShareGuest.js', () => ({
  findReceivedShare: (shareId: string) => state.shares.get(shareId) ?? null,
  parseProviderShareAgentDeviceId: (deviceId: string) => (deviceId.startsWith('share:') ? deviceId.slice(6) || null : null),
  onProviderShareReceivedChanged: (listener: (changed: boolean) => void) => {
    state.shareReceivedListeners.add(listener);
    return () => { state.shareReceivedListeners.delete(listener); };
  },
  onReceivedShareCatalogChanged: (listener: (deviceId: string) => void) => {
    state.shareCatalogListeners.add(listener);
    return () => { state.shareCatalogListeners.delete(listener); };
  },
}));
vi.mock('../../im/shared/apiKey.js', () => ({ readXdGatewayApiKey: () => null }));
vi.mock('../../maker-host/active-catalog.js', () => ({ onActiveCatalogChanged: () => () => {} }));
vi.mock('../../maker-host/createDesktopProviderService.js', () => ({
  getDesktopProviderService: () => ({ listProviders: () => [] }),
}));
vi.mock('../../maker-host/model-disable-store.js', () => ({
  onProviderDisableChange: () => () => {},
  readModelDisableOverrides: () => ({}),
}));
vi.mock('../../maker-host/provider-route.js', () => ({ hasCustomProviderKey: () => false }));
vi.mock('../../maker-ipc/pluginEnginesIpc.js', () => ({ listPluginEngineViews: () => [] }));
vi.mock('../../maker-ipc/pluginTaskDefaultRoute.js', () => ({ auxiliaryChainSessionCandidates: () => [] }));
vi.mock('../../model-groups/store.js', () => ({
  onModelGroupsStoredChanged: () => () => {},
  readModelGroupsConfigForSelected: () => ({ routes: [] }),
}));
vi.mock('../../remote-agent/controller/deviceCatalog.desktop.js', () => ({
  readRemotePluginEngines: async () => [],
}));
vi.mock('../../utility-model/auxiliary-model-settings-store.js', () => ({
  getAuxiliaryModelSettingsStore: () => ({ onChanged: () => () => {} }),
}));
vi.mock('../../utility-model/resolveAuxiliaryModelChain.js', () => ({
  getEffectiveAuxiliaryModelRefs: () => [],
}));

import {
  getAutoReviewRemoteDeviceAvailability,
  subscribeAutoReviewRouteChanges,
} from '../mekaAutoReviewRouteAdmission.js';

function makeShare(overrides: Partial<ProviderShareReceived> = {}): ProviderShareReceived {
  return {
    shareId: 'share-1',
    memberId: 'member-1',
    providerId: 'acp-plugin:antigravity:agy',
    providerLabel: 'Antigravity',
    hostDeviceId: 'host-peer',
    deviceName: 'Teammate Mac',
    owner: { displayName: 'Alice', avatarUrl: null, region: 'cn' },
    status: 'active',
    hostOnline: true,
    hostCapable: true,
    ...overrides,
  };
}

beforeEach(() => {
  state.onlinePeers.clear();
  state.shares.clear();
  state.shareReceivedListeners.clear();
  state.shareCatalogListeners.clear();
  state.remotePushListeners.clear();
});

describe('getAutoReviewRemoteDeviceAvailability', () => {
  it('checks received share status, online state, and capability for share:<id> devices', () => {
    expect(getAutoReviewRemoteDeviceAvailability('share:')).toBe('unavailable');
    expect(getAutoReviewRemoteDeviceAvailability('share:share-1')).toBe('unavailable');

    state.shares.set('share-1', makeShare());
    expect(getAutoReviewRemoteDeviceAvailability('share:share-1')).toBe('online');

    state.shares.set('share-1', makeShare({ hostOnline: false, hostCapable: false }));
    expect(getAutoReviewRemoteDeviceAvailability('share:share-1')).toBe('offline');

    state.shares.set('share-1', makeShare({ hostOnline: true, hostDeviceOnline: false, standbyOnline: true }));
    expect(getAutoReviewRemoteDeviceAvailability('share:share-1')).toBe('offline');

    state.shares.set('share-1', makeShare({ hostOnline: true, hostCapable: false }));
    expect(getAutoReviewRemoteDeviceAvailability('share:share-1')).toBe('unavailable');

    state.shares.set('share-1', makeShare({ status: 'paused' }));
    expect(getAutoReviewRemoteDeviceAvailability('share:share-1')).toBe('unavailable');
  });

  it('delegates non-shared device availability to device-link peer presence', () => {
    expect(getAutoReviewRemoteDeviceAvailability('own-peer')).toBe('offline');
    state.onlinePeers.add('own-peer');
    expect(getAutoReviewRemoteDeviceAvailability('own-peer')).toBe('online');
  });
});

describe('subscribeAutoReviewRouteChanges', () => {
  it('subscribes to provider share received, share catalog, and plugin engine push changes', () => {
    const events: Array<'model' | 'device'> = [];
    const unsubscribe = subscribeAutoReviewRouteChanges(source => events.push(source));

    for (const listener of state.shareReceivedListeners) listener(false);
    expect(events).toEqual([]);

    for (const listener of state.shareReceivedListeners) listener(true);
    for (const listener of state.shareCatalogListeners) listener('share:share-1');
    for (const listener of state.remotePushListeners) listener('own-peer', PLUGIN_ENGINES_PUSH.CHANGED);
    expect(events).toEqual(['model', 'model', 'model']);

    unsubscribe();
    expect(state.shareReceivedListeners.size).toBe(0);
    expect(state.shareCatalogListeners.size).toBe(0);
    expect(state.remotePushListeners.size).toBe(0);
  });
});
