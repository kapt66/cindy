import { DEFAULT_REMOTE_PROJECT_BACKEND } from '../../shared/remoteProjectBackend';
import { useMekaP4Settings } from './useMekaP4Settings';

export function useRemoteProjectBackend() {
  const { settings, setRemoteProjectBackend } = useMekaP4Settings();
  return {
    backend: settings?.remoteProjectBackend ?? DEFAULT_REMOTE_PROJECT_BACKEND,
    source: settings?.remoteProjectBackendSource ?? 'default',
    loaded: settings !== null,
    readOnlyBecauseFutureSchema: settings?.readOnlyBecauseFutureSchema ?? false,
    setBackend: setRemoteProjectBackend,
  };
}
