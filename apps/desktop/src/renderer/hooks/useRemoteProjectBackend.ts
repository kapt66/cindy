import { useEffect, useSyncExternalStore } from 'react';
import type { MekaP4Settings } from '../../shared/meka-settings';
import { DEFAULT_REMOTE_PROJECT_BACKEND, type RemoteProjectBackend } from '../../shared/remoteProjectBackend';

type BackendSnapshot = {
  backend: RemoteProjectBackend;
  source: MekaP4Settings['remoteProjectBackendSource'];
  loaded: boolean;
};

const initial: BackendSnapshot = { backend: DEFAULT_REMOTE_PROJECT_BACKEND, source: 'default', loaded: false };
const listeners = new Set<() => void>();
let api: Window['electronAPI']['mekaSettings'] | undefined;
let snapshot = initial;
let reading = false;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot() {
  return api === window.electronAPI?.mekaSettings ? snapshot : initial;
}

function publish(settings: MekaP4Settings, currentApi: typeof api) {
  if (currentApi !== api) return;
  snapshot = {
    backend: settings.remoteProjectBackend ?? DEFAULT_REMOTE_PROJECT_BACKEND,
    source: settings.remoteProjectBackendSource ?? 'default',
    loaded: true,
  };
  for (const listener of listeners) listener();
}

async function setBackend(next: RemoteProjectBackend): Promise<MekaP4Settings> {
  const currentApi = window.electronAPI.mekaSettings;
  const settings = await currentApi.setRemoteProjectBackend(next);
  publish(settings, currentApi);
  return settings;
}

export function useRemoteProjectBackend() {
  const state = useSyncExternalStore(subscribe, getSnapshot, () => initial);
  useEffect(() => {
    const currentApi = window.electronAPI?.mekaSettings;
    if (api !== currentApi) {
      api = currentApi;
      snapshot = initial;
      reading = false;
    }
    if (!currentApi?.getP4 || reading || snapshot.loaded) return;
    reading = true;
    void currentApi.getP4().then((settings) => {
      if (api === currentApi && !snapshot.loaded) publish(settings, currentApi);
    }).catch(() => {}).finally(() => {
      if (api === currentApi) reading = false;
    });
  }, []);
  return { ...state, setBackend };
}
