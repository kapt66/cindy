import { getAuthState, onAuthStateChange } from '../authManager.js';
import { getActiveCatalog, notifyMekaManagedProviderChanged, readMekaProviderGate, setMekaProviderGateListener } from './active-catalog.js';
import { isMekaManagedProvider, setMekaSub2ApiCatalogIncluded } from './meka-model-provider.js';
import { isAppSessionBoundaryPending, onAppSessionInvalidated } from '../appSessionState.js';
import { getConnectionTokenProvider } from '../cindy-brain/index.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import type { MekaPsbModelAccessDeps } from '../meka-psb/mekaPsbModelAccess.js';
import { deriveModelsDiscoveryUrl } from './generic-oauth.desktop.js';
import { createLogger } from '../logger.js';
import {
  createMekaModelSupplyService, type MekaModelSupplyService,
} from './meka-model-supply.js';

const mekaPsbModelDeps: MekaPsbModelAccessDeps = {
  getAuthState,
  getPsbOrigin: () => resolvePsbEndpoint().origin,
  isOwnerTransitioning: isAppSessionBoundaryPending,
  tokens: {
    getToken: input => getConnectionTokenProvider().getToken(input),
    invalidate: input => getConnectionTokenProvider().invalidate(input),
  },
  fetch: (input, init) => globalThis.fetch(input, init),
};

export const MEKA_SUB2API_SUPPLY_ENABLED = false;

let mekaSupply: MekaModelSupplyService | undefined;
let disposeMekaSupplyLifecycle: (() => void) | undefined;
const mekaSupplyLog = createLogger('meka-model-supply');

export function getMekaModelSupplyService(): MekaModelSupplyService {
  setMekaSub2ApiCatalogIncluded(MEKA_SUB2API_SUPPLY_ENABLED);
  if (!mekaSupply) {
    mekaSupply = createMekaModelSupplyService({
      ...mekaPsbModelDeps, deriveModelsUrl: baseUrl => deriveModelsDiscoveryUrl(baseUrl),
      readMekaProviderGate, onMekaChanged: notifyMekaManagedProviderChanged,
      onMekaDiagnostic: diagnostic => {
        if (diagnostic.event === 'failed') {
          mekaSupplyLog.warn('Meka model supply failed', diagnostic);
        } else {
          mekaSupplyLog.debug('Meka model supply', diagnostic);
        }
      },
    });
  }
  return mekaSupply;
}

export function startMekaSupplyLifecycle(): void {
  setMekaSub2ApiCatalogIncluded(MEKA_SUB2API_SUPPLY_ENABLED);
  if (!MEKA_SUB2API_SUPPLY_ENABLED) return;
  if (disposeMekaSupplyLifecycle) return;
  const service = getMekaModelSupplyService();
  let mekaReconcileQueued = false;
  const reconcileMekaScope = () => {
    if (mekaReconcileQueued) return;
    mekaReconcileQueued = true;
    queueMicrotask(() => {
      mekaReconcileQueued = false;
      if (disposeMekaSupplyLifecycle) service.syncScope();
    });
  };
  setMekaProviderGateListener(reconcileMekaScope);
  const removeMekaAuthListener = onAuthStateChange(() => service.syncScope());
  const removeMekaInvalidationListener = onAppSessionInvalidated(() => {
    service.clear();
    notifyMekaManagedProviderChanged();
    reconcileMekaScope();
  });
  disposeMekaSupplyLifecycle = () => {
    removeMekaAuthListener();
    removeMekaInvalidationListener();
    setMekaProviderGateListener(undefined);
    service.setMekaBackgroundEnabled(false);
  };
  service.setMekaBackgroundEnabled(true);
}

export function stopMekaSupplyLifecycle(): void {
  disposeMekaSupplyLifecycle?.();
  disposeMekaSupplyLifecycle = undefined;
}

export const MEKA_MODELS_FOREGROUND_REFRESH_INTERVAL_MS = 5 * 60_000;

export function reconcileMekaSupplyAfterResume(): void {
  if (!disposeMekaSupplyLifecycle || !mekaSupply) return;
  mekaSupply.syncScope();
  mekaSupply.recoverIfUnavailable();
}

export function reconcileMekaSupplyOnFocus(): void {
  if (!disposeMekaSupplyLifecycle || !mekaSupply) return;
  mekaSupply.syncScope();
  mekaSupply.recoverIfUnavailable();
  void mekaSupply.refreshModelsIfStale(MEKA_MODELS_FOREGROUND_REFRESH_INTERVAL_MS);
}

export function reconcileMekaSupplyOnNetworkRestored(): void {
  if (!disposeMekaSupplyLifecycle || !mekaSupply) return;
  mekaSupply.syncScope();
  mekaSupply.recoverOnNetworkRestored();
}

export async function refreshMekaManagedModels(): Promise<void> {
  if (!disposeMekaSupplyLifecycle || !getActiveCatalog().providers.some(isMekaManagedProvider)) {
    mekaSupplyLog.debug('Meka model supply', {
      phase: 'identity', event: 'blocked',
      reason: !disposeMekaSupplyLifecycle ? 'lifecycle-inactive' : 'source-unmounted',
    });
    throw new Error('Cindy Meka model supply is unavailable.');
  }
  const result = await getMekaModelSupplyService().refreshModels();
  if (result.state === 'unavailable') {
    throw new Error(`Cindy Meka model list refresh failed (${result.stage}/${result.reason}).`);
  }
}

export async function activateMekaManagedProvider(): Promise<'ready' | 'empty' | 'unavailable'> {
  if (!disposeMekaSupplyLifecycle || !getActiveCatalog().providers.some(isMekaManagedProvider)) {
    mekaSupplyLog.debug('Meka model supply', {
      phase: 'identity', event: 'blocked',
      reason: !disposeMekaSupplyLifecycle ? 'lifecycle-inactive' : 'source-unmounted',
    });
    return 'unavailable';
  }
  const service = getMekaModelSupplyService();
  const result = await service.refresh();
  if (result.state !== 'ready') return result.state;
  const provider = getActiveCatalog().providers.find(isMekaManagedProvider);
  return !provider ? 'unavailable' : provider.models.codex?.length ? 'ready' : 'empty';
}
