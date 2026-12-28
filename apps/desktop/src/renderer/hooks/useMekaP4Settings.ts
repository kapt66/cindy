import { useSyncExternalStore } from 'react';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  isDataOwnerPushCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import type { DataOwnerPushStamp } from '../../shared/dataOwnerPush';
import type { MekaP4Settings } from '../../shared/meka-settings';
import type { RemoteProjectBackend } from '../../shared/remoteProjectBackend';

type SettingsApi = Window['electronAPI']['mekaSettings'];
type SettingsSnapshot = { settings: MekaP4Settings | null; loadError?: unknown };

const initial: SettingsSnapshot = { settings: null };
const getInitialSnapshot = () => initial;

function createStore(api?: SettingsApi) {
  const listeners = new Set<() => void>();
  let snapshot = initial;
  let revision = 0;
  let unsubscribeChange: (() => void) | undefined;
  let unsubscribeOwner: (() => void) | undefined;
  let pendingRead: Promise<MekaP4Settings> | undefined;
  let writes = Promise.resolve();

  function publish(next: SettingsSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function accept(settings: MekaP4Settings, ownerStamp?: DataOwnerPushStamp) {
    if (!isDataOwnerPushCurrent(ownerStamp)) return;
    revision++;
    pendingRead = undefined;
    publish({ settings });
  }

  function refresh() {
    if (!api) return Promise.reject(new Error('Meka paths are unavailable'));
    if (pendingRead) return pendingRead;
    const startedAt = revision;
    const owner = getDataOwnerGeneration();
    const read = Promise.resolve().then(() => api.getP4()).then(settings => {
      if (startedAt === revision && isDataOwnerGenerationCurrent(owner)) publish({ settings });
      return settings;
    }).finally(() => {
      if (pendingRead === read) pendingRead = undefined;
    });
    pendingRead = read;
    return read;
  }

  function startRefresh() {
    const startedAt = revision;
    const owner = getDataOwnerGeneration();
    void refresh().catch(loadError => {
      if (startedAt === revision && isDataOwnerGenerationCurrent(owner)) {
        publish({ ...snapshot, loadError });
      }
    });
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1 && api) {
      unsubscribeChange = api.onP4Changed?.(accept);
      unsubscribeOwner = subscribeDataOwnerGeneration(() => {
        revision++;
        pendingRead = undefined;
        publish(initial);
        if (listeners.size > 0 && getDataOwnerGeneration().dataOwnerId !== null) {
          startRefresh();
        }
      });
      startRefresh();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        unsubscribeChange?.();
        unsubscribeChange = undefined;
        unsubscribeOwner?.();
        unsubscribeOwner = undefined;
        revision++;
        pendingRead = undefined;
        snapshot = initial;
      }
    };
  }

  function write(change: (api: SettingsApi) => Promise<MekaP4Settings>) {
    const owner = getDataOwnerGeneration();
    const result = writes.then(async () => {
      if (!api) throw new Error('Meka paths are unavailable');
      if (!isDataOwnerGenerationCurrent(owner)) throw new Error('Account changed');
      const startedAt = revision;
      const settings = await change(api);
      if (startedAt === revision && isDataOwnerGenerationCurrent(owner)) accept(settings);
      return settings;
    });
    writes = result.then(() => undefined, () => undefined);
    return result;
  }

  return {
    subscribe,
    getSnapshot: () => snapshot,
    refresh,
    setP4Root: (directoryPath: string) => write(api => api.setP4Root(directoryPath)),
    setLocalServerPath: (directoryPath: string | null) => write(api => api.setLocalServerPath(directoryPath)),
    setRevertP4AfterShelve: (enabled: boolean) => write(api => api.setRevertP4AfterShelve(enabled)),
    setRemoteProjectBackend: (backend: RemoteProjectBackend) => write(api => api.setRemoteProjectBackend(backend)),
  };
}

const stores = new WeakMap<SettingsApi, ReturnType<typeof createStore>>();
const unavailableStore = createStore();

function getStore(api: SettingsApi | undefined) {
  if (!api?.getP4) return unavailableStore;
  let store = stores.get(api);
  if (!store) {
    store = createStore(api);
    stores.set(api, store);
  }
  return store;
}

export function useMekaP4Settings() {
  const { subscribe, getSnapshot, ...actions } = getStore(window.electronAPI?.mekaSettings);
  const state = useSyncExternalStore(subscribe, getSnapshot, getInitialSnapshot);
  return { ...state, ...actions };
}
