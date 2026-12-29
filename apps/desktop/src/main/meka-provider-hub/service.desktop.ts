import { BrowserWindow } from 'electron';
import {
  MEKA_PROVIDER_HUB_IPC,
  type MekaHubMembershipState,
  type MekaProviderHubCapabilitiesData,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubDeviceLinkIssue,
} from '../../shared/mekaProviderHub.js';
import {
  getActiveDataOwnerPushStamp,
  isAppSessionBoundaryPending,
  onAppSessionInvalidated,
  onAppSessionStable,
} from '../appSessionState.js';
import { isTrustedAppRendererWindow } from '../security/trustedAppRenderer.js';
import { getActiveAuthRealm, getAuthState, getDeviceId, onAuthStateChange } from '../authManager.js';
import { getConnectionTokenProvider } from '../cindy-brain/index.js';
import { deviceName } from '../device-link/deviceName.js';
import { getDeviceLinkStatus, remoteInvoke } from '../device-link/index.js';
import { defaultDeps as deviceDirectoryDeps, handleListDevices } from '../device-link/ipc.js';
import {
  getConfirmedReceivedShareIds,
  getReceivedShares,
  onProviderShareReceivedChanged,
  refreshReceivedShares,
  sendProviderShareRequest,
} from '../device-link/providerShareGuest.js';
import {
  getProviderShareHostCompleteSnapshot,
  getProviderShareHostSnapshot,
  onProviderShareHostChanged,
  refreshProviderShareHost,
} from '../device-link/providerShareHost.js';
import { setProviderShareMemberReadyFence } from '../device-link/providerShareMemberReady.js';
import {
  createSilentProviderShareLink,
  getLocalProviderShareMemberNotes,
  notifyProviderShareMemberReady,
  revokeLocalProviderShareLink,
  setLocalProviderShareMember,
  setLocalProviderShareMemberNote,
} from '../device-link/providerShareRuntime.js';
import { readProviderShareQuota } from '../device-link/providerShareQuota.js';
import { providerShareVisibility } from '../device-link/providerShareVisibility.js';
import { remoteModelAccess } from '../device-link/remoteModelAccess.js';
import { onDeviceLinkSettingChanged, readDeviceLinkSettings } from '../device-link/settings-store.desktop.js';
import { createLogger } from '../logger.js';
import { notifyMekaManagedProviderChanged, onActiveCatalogChanged } from '../maker-host/active-catalog.js';
import { getDesktopProviderService } from '../maker-host/createDesktopProviderService.js';
import { setMekaProviderHubCatalogConnectedReader } from '../maker-host/meka-model-provider.js';
import { onProviderDisableChange } from '../maker-host/model-disable-store.js';
import { onPluginHarnessModelsChanged } from '../maker-host/pluginEngineModelCache.js';
import { setPluginEngineRemoteUse } from '../maker-host/pluginEngineRemoteUse.js';
import {
  isRemoteProviderInvocationAllowed,
  setRemoteProviderInvocationEnabled,
} from '../maker-host/remote-provider-access-store.js';
import { listPluginEngineViewsWithDetails, onPluginEnginesChanged } from '../maker-ipc/pluginEnginesIpc.js';
import type { MekaPsbModelAccessDeps } from '../meka-psb/mekaPsbModelAccess.js';
import { captureProviderManagementScope } from '../provider-group/managementScope.js';
import { readProviderGroup } from '../provider-group/store.js';
import { resolvePsbConnectionIdentity } from '../remote-workspace/psbAuth.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import { createMekaProviderHubConsumerEngine } from './consumerEngine.js';
import { createPendingJoinFenceEngine } from './pendingJoinFence.js';
import { createMekaProviderHubPsbClient } from './psbClient.js';
import {
  createMekaHubAutoSyncScheduler,
  createSharerReconciler,
  MEKA_HUB_AUTO_SYNC_DEFAULT_DEBOUNCE_MS,
  type MekaProviderHubSharerStateSnapshot,
} from './sharerReconciler.js';
import { desktopMekaProviderHubStateStore } from './stateStore.js';

const log = createLogger('meka-provider-hub');
const BACKGROUND_SYNC_INTERVAL_MS = 30_000;
const RECEIVED_SHARE_CONSUMER_REFRESH_DEBOUNCE_MS = 1_000;
const RECEIVED_SHARE_CONSUMER_REFRESH_COOLDOWN_MS = 5_000;
const ELIGIBLE_RECEIVED_REFRESH_STATES = new Set<MekaHubMembershipState>([
  'unpaired',
  'need_invite',
  'invite_issued',
  'guest_joined',
  'manual_conflict',
  'removed',
]);

function computeReceivedSharesFingerprint(): string {
  return getReceivedShares()
    .map((s) => `${s.shareId}:${s.memberId}:${s.hostDeviceId}:${s.providerId}`)
    .sort()
    .join('|');
}

function hasEligibleCatalogCandidate(snapshot: MekaProviderHubCatalogSnapshot): boolean {
  return snapshot.sharedSources.some(
    (source) =>
      source.bindMode === 'share'
      && source.sourceStatus !== 'closed'
      && ELIGIBLE_RECEIVED_REFRESH_STATES.has(source.membershipState)
      && source.models.some((model) => model.effectiveStatus === 'open'),
  );
}

const psbDeps: MekaPsbModelAccessDeps = {
  getAuthState,
  getPsbOrigin: () => resolvePsbEndpoint().origin,
  isOwnerTransitioning: isAppSessionBoundaryPending,
  tokens: {
    getToken: (input) => getConnectionTokenProvider().getToken(input),
    invalidate: (input) => getConnectionTokenProvider().invalidate(input),
  },
  fetch: (input, init) => globalThis.fetch(input, init),
};

function broadcastCatalogChanged(snapshot: MekaProviderHubCatalogSnapshot): void {
  const ownerStamp = getActiveDataOwnerPushStamp();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!isTrustedAppRendererWindow(win)) continue;
    try {
      win.webContents.send(MEKA_PROVIDER_HUB_IPC.CATALOG_CHANGED, snapshot, ownerStamp);
    } catch {
    }
  }
}

function readAuthScope(): { dataOwnerId: string; authRealm: 'cn' | 'global'; deviceId: string | null } | null {
  const auth = getAuthState();
  if (!auth.isAuthenticated || !auth.dataOwnerId || auth.ownerBoundaryPending || isAppSessionBoundaryPending()) {
    return null;
  }
  const identity = resolvePsbConnectionIdentity(auth);
  if (identity.kind !== 'ready') return null;
  const authRealm = getActiveAuthRealm() === 'global' ? 'global' : 'cn';
  return {
    dataOwnerId: auth.dataOwnerId,
    authRealm,
    deviceId: getDeviceId() ?? null,
  };
}

function resolvePsbConsoleUrl(): string | null {
  try {
    const origin = resolvePsbEndpoint().origin;
    if (!origin) return null;
    return `${origin.replace(/\/+$/, '')}/cindy-meka/supply/shared`;
  } catch {
    return null;
  }
}

export interface MekaProviderHubDesktopService {
  getCapabilities(): MekaProviderHubCapabilitiesData;
  getPsbConsoleUrl(): string | null;
  getCatalog(): MekaProviderHubCatalogSnapshot;
  refreshCatalog(): Promise<MekaProviderHubCatalogSnapshot>;
  listDevicesAndProviders(
    options?: { passive?: boolean },
  ): ReturnType<ReturnType<typeof createSharerReconciler>['listDevicesAndProviders']>;
  getHubState(): ReturnType<ReturnType<typeof createSharerReconciler>['getHubState']>;
  setHubEnabled(enabled: boolean): Promise<{ hubEnabled: boolean }>;
  setShareQuotaEnabled(enabled: boolean): Promise<{ shareQuotaEnabled: boolean }>;
  setProviderShare(input: { hostDeviceId: string; localProviderId: string; enabled: boolean }): ReturnType<ReturnType<typeof createSharerReconciler>['setProviderShare']>;
  removeSource(sourceId: string): Promise<{ sourceId: string; deleted: true }>;
  syncNow(): ReturnType<ReturnType<typeof createSharerReconciler>['syncNow']>;
  scheduleAutoSync(reason: string, delayMs?: number, options?: { resetBackoff?: boolean }): void;
  cancelAutoSync(): void;
  onHubStateChanged(listener: (state: MekaProviderHubSharerStateSnapshot) => void): () => void;
  notifyHubStateChanged(): void;
  tickBackground(): Promise<void>;
  clearSession(): void;
}

let singleton: MekaProviderHubDesktopService | null = null;
let disposeLifecycle: (() => void) | null = null;

function createDesktopService(): MekaProviderHubDesktopService {
  const fence = createPendingJoinFenceEngine(desktopMekaProviderHubStateStore);
  setProviderShareMemberReadyFence(fence.isMemberAllowedByFence);

  const psb = createMekaProviderHubPsbClient(psbDeps);

  const consumer = createMekaProviderHubConsumerEngine({
    psb,
    getAuthScope: readAuthScope,
    sendSilentShareRequest: (link) => sendProviderShareRequest(link, { silent: true }),
    getReceivedShares,
    refreshReceivedShares,
    isReceivedSharesConfirmed: () => getConfirmedReceivedShareIds() !== null,
    onCatalogChanged(snapshot) {
      notifyMekaManagedProviderChanged();
      broadcastCatalogChanged(snapshot);
    },
    warn: (message, meta) => log.warn(message, meta),
  });

  setMekaProviderHubCatalogConnectedReader(() => consumer.hasReadyCatalog());

  let autoSync: ReturnType<typeof createMekaHubAutoSyncScheduler> | null = null;

  const sharer = createSharerReconciler({
    statePort: desktopMekaProviderHubStateStore,
    fence,
    psb,
    getAuthScope: () => {
      const scope = readAuthScope();
      return scope ? { dataOwnerId: scope.dataOwnerId, authRealm: scope.authRealm } : null;
    },
    getLocalDevice: () => {
      const deviceId = getDeviceId();
      if (!deviceId) return null;
      return {
        deviceId,
        deviceName: deviceName(),
        remoteControlReady: readDeviceLinkSettings().remoteControlEnabled === true,
      };
    },
    listLocalProviders: async () => {
      const providers = await getDesktopProviderService().listProviders({ allowSideEffects: false });
      return providers.map((provider) => ({
        ...provider,
        remoteInvocationEnabled: isRemoteProviderInvocationAllowed(provider.id),
      }));
    },
    listLocalPluginEngines: () => listPluginEngineViewsWithDetails(),
    isLocalProviderGroup: (providerId) => Boolean(readProviderGroup(providerId)),
    enableLocalRemoteInvocation: (providerId) => setRemoteProviderInvocationEnabled(providerId, true),
    enableLocalPluginEngineRemoteUse: async (key) => {
      await setPluginEngineRemoteUse(key, true);
    },
    listRemoteDevices: async () => (await handleListDevices(deviceDirectoryDeps())).devices,
    hasGroupThirdPartyShare: (providerId) => {
      const group = readProviderGroup(providerId);
      return Boolean(group?.members.some((member) => member.kind === 'share'));
    },
    remoteInvoke: (deviceId, channel, args, options) => remoteInvoke(deviceId, channel, args, options),
    readLocalProviderQuota: (providerId) => readProviderShareQuota(providerId),
    localShare: {
      getOwnedSnapshot: () => getProviderShareHostSnapshot(),
      getCompleteOwnedSnapshot: () => getProviderShareHostCompleteSnapshot(),
      refreshHost: (reason) => refreshProviderShareHost(reason),
      createSilentLink: (providerId) => createSilentProviderShareLink(providerId, captureProviderManagementScope()),
      revokeLink: (linkId) => revokeLocalProviderShareLink(linkId, captureProviderManagementScope()),
      setMember: (memberId, status) => setLocalProviderShareMember(memberId, status, captureProviderManagementScope()),
      setModelAccess: async (providerId, models, memberId) => {
        const assertCurrent = captureProviderManagementScope();
        await remoteModelAccess.set(providerId, models, memberId, assertCurrent);
      },
      setQuotaVisibility: async (providerId, quota) => {
        const assertCurrent = captureProviderManagementScope();
        await providerShareVisibility.set(providerId, { quota }, assertCurrent);
      },
      getMemberNotes: () => getLocalProviderShareMemberNotes(),
      setMemberNote: (memberId, note) =>
        setLocalProviderShareMemberNote(memberId, note, captureProviderManagementScope()),
      notifyMemberReady: (providerId) => notifyProviderShareMemberReady(providerId),
    },
    onAutoSyncRequested: (reason) => {
      autoSync?.schedule(reason, 0);
    },
    warn: (message, meta) => log.warn(message, meta),
  });

  const scheduler = createMekaHubAutoSyncScheduler({
    canSync: () => {
      if (!readAuthScope()) return false;
      const state = desktopMekaProviderHubStateStore.read();
      return Boolean(state?.hubEnabled || (state && Object.keys(state.pendingInvites).length > 0));
    },
    runSync: async () => {
      await sharer.syncNow();
    },
    onSyncError: (error, retryDelayMs, reason) => {
      log.warn('Meka Provider Hub auto sync failed; scheduling retry', {
        reason,
        retryDelayMs,
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });
  autoSync = scheduler;

  function getCapabilities(): MekaProviderHubCapabilitiesData {
    const auth = getAuthState();
    const identity = resolvePsbConnectionIdentity(auth);
    const orgSignedIn = auth.isAuthenticated && Boolean(auth.dataOwnerId) && identity.kind === 'ready';
    const remoteControlEnabled = readDeviceLinkSettings().remoteControlEnabled === true;
    const linkStatus = getDeviceLinkStatus();
    const deviceLinkReady = remoteControlEnabled && linkStatus === 'online';
    const deviceLinkIssues: MekaProviderHubDeviceLinkIssue[] = [];
    if (!orgSignedIn) {
      deviceLinkIssues.push({
        code: 'ORG_SIGNIN_REQUIRED',
        message: '请先登录 Cindy Meka 组织账号',
        fixAction: 'open_org_signin',
      });
    }
    if (!remoteControlEnabled) {
      deviceLinkIssues.push({
        code: 'REMOTE_CONTROL_DISABLED',
        message: '设备互联远程控制未开启，请先前往设备互联设置开启',
        fixAction: 'open_device_link_settings',
      });
    } else if (linkStatus !== 'online') {
      deviceLinkIssues.push({
        code: 'DEVICE_LINK_OFFLINE',
        message: '设备互联当前未在线，请检查网络连接或设备互联设置',
        fixAction: 'open_device_link_settings',
      });
    }
    return {
      hostSupported: true,
      version: 1,
      supportsRemoteDevices: true,
      psbConsoleUrl: resolvePsbConsoleUrl(),
      orgSignedIn,
      deviceLinkReady,
      deviceLinkIssues,
    };
  }

  async function tickBackground(): Promise<void> {
    if (!readAuthScope()) return;
    await consumer.refresh().catch((error: unknown) => {
      log.warn('Meka Provider Hub consumer refresh failed', { error: String(error) });
    });
    const state = desktopMekaProviderHubStateStore.read();
    if (state?.hubEnabled || (state && Object.keys(state.pendingInvites).length > 0)) {
      await sharer.syncNow().then(() => {
        scheduler.noteSyncSucceeded();
      }).catch((error: unknown) => {
        log.warn('Meka Provider Hub sharer reconcile failed', { error: String(error) });
      });
    } else {
      await fence.observeOwnedShares(getProviderShareHostSnapshot()).catch(() => undefined);
    }
  }

  return {
    getCapabilities,
    getPsbConsoleUrl: resolvePsbConsoleUrl,
    getCatalog: () => consumer.getCatalog(),
    refreshCatalog: () => consumer.refresh(),
    listDevicesAndProviders: (options) => sharer.listDevicesAndProviders(options),
    getHubState: () => sharer.getHubState(resolvePsbConsoleUrl()),
    setHubEnabled: (enabled) => sharer.setHubEnabled(enabled),
    setShareQuotaEnabled: (enabled) => sharer.setShareQuotaEnabled(enabled),
    setProviderShare: (input) => sharer.setProviderShare(input),
    removeSource: (sourceId) => sharer.removeSource(sourceId),
    syncNow: async () => {
      const result = await sharer.syncNow();
      scheduler.noteSyncSucceeded();
      return result;
    },
    scheduleAutoSync: (reason, delayMs = MEKA_HUB_AUTO_SYNC_DEFAULT_DEBOUNCE_MS, options) => {
      scheduler.schedule(reason, delayMs, options);
    },
    cancelAutoSync: () => {
      scheduler.cancelPending();
    },
    onHubStateChanged: (listener) => sharer.onStateChanged(listener),
    notifyHubStateChanged: () => {
      sharer.notifyStateChanged();
    },
    tickBackground,
    clearSession: () => {
      scheduler.cancelPending();
      scheduler.resetBackoff();
      consumer.clear();
      sharer.clear();
    },
  };
}

export function getMekaProviderHubService(): MekaProviderHubDesktopService {
  if (!singleton) {
    singleton = createDesktopService();
  }
  return singleton;
}

export function onMekaProviderHubStateChanged(
  listener: (state: MekaProviderHubSharerStateSnapshot) => void,
): () => void {
  return getMekaProviderHubService().onHubStateChanged(listener);
}

export function startMekaProviderHubLifecycle(): void {
  if (disposeLifecycle) return;
  const service = getMekaProviderHubService();
  const scopeKeyOf = () => {
    const scope = readAuthScope();
    return scope ? `${scope.authRealm}:${scope.dataOwnerId}` : null;
  };
  let lastScopeKey = scopeKeyOf();
  let lastReceivedFingerprint = computeReceivedSharesFingerprint();
  let lastReceivedRefreshAt = -Infinity;
  let receivedRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  const clearReceivedRefreshTimer = () => {
    if (receivedRefreshTimer) {
      clearTimeout(receivedRefreshTimer);
      receivedRefreshTimer = null;
    }
  };
  const timer = setInterval(() => {
    void service.tickBackground();
  }, BACKGROUND_SYNC_INTERVAL_MS);
  timer.unref?.();

  const stopAuth = onAuthStateChange(() => {
    const nextScopeKey = scopeKeyOf();
    if (!nextScopeKey || nextScopeKey !== lastScopeKey) {
      lastScopeKey = nextScopeKey;
      clearReceivedRefreshTimer();
      lastReceivedFingerprint = computeReceivedSharesFingerprint();
      service.clearSession();
    }
    if (nextScopeKey) {
      void service.tickBackground();
    }
  });
  const stopInvalidation = onAppSessionInvalidated(() => {
    lastScopeKey = scopeKeyOf();
    clearReceivedRefreshTimer();
    lastReceivedFingerprint = computeReceivedSharesFingerprint();
    service.clearSession();
  });
  const stopStable = onAppSessionStable(() => {
    lastScopeKey = scopeKeyOf();
    void service.tickBackground();
  });
  const stopHostSnapshot = onProviderShareHostChanged(() => {
    const state = desktopMekaProviderHubStateStore.read();
    if (state?.hubEnabled || (state && Object.keys(state.pendingInvites).length > 0)) {
      service.scheduleAutoSync('share-host');
    }
  });
  const stopReceivedShares = onProviderShareReceivedChanged((changed) => {
    if (!changed) return;
    const nextFingerprint = computeReceivedSharesFingerprint();
    if (nextFingerprint === lastReceivedFingerprint) return;
    lastReceivedFingerprint = nextFingerprint;
    if (!readAuthScope()) return;
    if (!hasEligibleCatalogCandidate(service.getCatalog())) return;
    if (receivedRefreshTimer) return;
    const elapsedMs = Date.now() - lastReceivedRefreshAt;
    const delayMs = Math.max(
      RECEIVED_SHARE_CONSUMER_REFRESH_DEBOUNCE_MS,
      RECEIVED_SHARE_CONSUMER_REFRESH_COOLDOWN_MS - elapsedMs,
    );
    receivedRefreshTimer = setTimeout(() => {
      receivedRefreshTimer = null;
      lastReceivedRefreshAt = Date.now();
      if (!readAuthScope()) return;
      void service.refreshCatalog().catch((error: unknown) => {
        log.warn('Meka Provider Hub consumer refresh failed after received shares changed', {
          error: String(error),
        });
      });
    }, delayMs);
    receivedRefreshTimer.unref?.();
  });
  const stopActiveCatalog = onActiveCatalogChanged(() => {
    service.scheduleAutoSync('local-catalog');
  });
  const stopProviderDisable = onProviderDisableChange(() => {
    service.scheduleAutoSync('provider-disable');
  });
  const stopPluginEngines = onPluginEnginesChanged(() => {
    service.scheduleAutoSync('plugin-engines');
  });
  const stopPluginHarnessModels = onPluginHarnessModelsChanged(() => {
    service.scheduleAutoSync('plugin-engines');
  });
  const stopDeviceLinkSettings = onDeviceLinkSettingChanged(() => {
    service.notifyHubStateChanged();
    service.scheduleAutoSync('device-link-settings');
  });

  disposeLifecycle = () => {
    clearInterval(timer);
    clearReceivedRefreshTimer();
    service.cancelAutoSync();
    stopAuth();
    stopInvalidation();
    stopStable();
    stopHostSnapshot();
    stopReceivedShares();
    stopActiveCatalog();
    stopProviderDisable();
    stopPluginEngines();
    stopPluginHarnessModels();
    stopDeviceLinkSettings();
  };
  void service.tickBackground();
}

export function stopMekaProviderHubLifecycle(): void {
  disposeLifecycle?.();
  disposeLifecycle = null;
}

export function reconcileMekaProviderHubOnFocus(): void {
  if (!disposeLifecycle) return;
  void getMekaProviderHubService().tickBackground();
}

export function reconcileMekaProviderHubOnNetworkRestored(): void {
  if (!disposeLifecycle) return;
  const service = getMekaProviderHubService();
  service.scheduleAutoSync('network-restored', MEKA_HUB_AUTO_SYNC_DEFAULT_DEBOUNCE_MS, {
    resetBackoff: true,
  });
  void service.refreshCatalog().catch((error: unknown) => {
    log.warn('Meka Provider Hub consumer refresh failed after network restored', {
      error: String(error),
    });
  });
}
