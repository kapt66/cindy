import { useSyncExternalStore } from 'react';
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
  let pendingRead: Promise<MekaP4Settings> | undefined;
  let writes = Promise.resolve();

  function publish(next: SettingsSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function accept(settings: MekaP4Settings) {
    revision++;
    pendingRead = undefined;
    publish({ settings });
  }

  function refresh() {
    if (!api) return Promise.reject(new Error('Meka paths are unavailable'));
    if (pendingRead) return pendingRead;
    const startedAt = revision;
    const read = Promise.resolve().then(() => api.getP4()).then(settings => {
      if (startedAt === revision) publish({ settings });
      return settings;
    }).finally(() => {
      if (pendingRead === read) pendingRead = undefined;
    });
    pendingRead = read;
    return read;
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1 && api) {
      unsubscribeChange = api.onP4Changed?.(accept);
      const startedAt = revision;
      void refresh().catch(loadError => {
        if (startedAt === revision) publish({ ...snapshot, loadError });
      });
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        unsubscribeChange?.();
        unsubscribeChange = undefined;
        revision++;
        pendingRead = undefined;
      }
    };
  }

  function write(change: (api: SettingsApi) => Promise<MekaP4Settings>) {
    const result = writes.then(async () => {
      if (!api) throw new Error('Meka paths are unavailable');
      const startedAt = revision;
      const settings = await change(api);
      if (startedAt === revision) accept(settings);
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
