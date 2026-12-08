import {
  DEFAULT_REMOTE_PROJECT_BACKEND,
  REMOTE_PROJECT_BACKEND_ENV,
  type RemoteProjectBackend,
} from '../../shared/remoteProjectBackend.js';
import type { MekaP4Settings } from '../../shared/meka-settings.js';

export function isRemoteProjectBackend(value: unknown): value is RemoteProjectBackend {
  return value === 'psb' || value === 'mcpr';
}

export function resolveRemoteProjectBackend(
  configured: unknown,
  env: NodeJS.ProcessEnv = process.env,
): Pick<MekaP4Settings, 'remoteProjectBackend' | 'remoteProjectBackendSource'> {
  const override = env[REMOTE_PROJECT_BACKEND_ENV];
  if (isRemoteProjectBackend(override)) return { remoteProjectBackend: override, remoteProjectBackendSource: 'env' };
  if (isRemoteProjectBackend(configured)) return { remoteProjectBackend: configured, remoteProjectBackendSource: 'config' };
  return { remoteProjectBackend: DEFAULT_REMOTE_PROJECT_BACKEND, remoteProjectBackendSource: 'default' };
}
