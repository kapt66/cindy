import { remoteSessionHostOwnsCwd } from './remote-session-routing.js';

export function resolveRemoteCcTunnelStartParams<T extends Record<string, unknown>>(
  remoteHostId: string,
  startParams: T,
): T {
  if (!remoteSessionHostOwnsCwd(remoteHostId)) return startParams;
  return { ...startParams, cwd: '.' };
}
