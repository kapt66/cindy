import type { AgentKind } from '@cindy/model-providers';

import { MCPR_REMOTE_HOST_PREFIX } from '../../shared/meka-router';
import { PSB_REMOTE_HOST_PREFIX } from '../../shared/psb-remote-workspace';

const SSH_REMOTE_HOST_BRAND: unique symbol = Symbol('cindy.sshRemoteHostId');

export type SshRemoteHostId = string & { readonly [SSH_REMOTE_HOST_BRAND]: true };

export function asSshRemoteHostId(
  remoteHostId: string | null | undefined,
): SshRemoteHostId | null {
  if (!remoteHostId) return null;
  if (
    remoteHostId.startsWith(MCPR_REMOTE_HOST_PREFIX) ||
    remoteHostId.startsWith(PSB_REMOTE_HOST_PREFIX)
  ) {
    return null;
  }
  return remoteHostId as SshRemoteHostId;
}

export function resolveRemoteCodexModelHostId(input: {
  remoteHostId?: string | null;
  agentKind?: AgentKind | null;
  deviceLinkDeviceId?: string | null;
}): SshRemoteHostId | null {
  const { remoteHostId, agentKind, deviceLinkDeviceId } = input;
  if (agentKind !== 'codex') return null;
  if (deviceLinkDeviceId) return null;
  return asSshRemoteHostId(remoteHostId);
}

export function resolveSshCodexCatalogHostId(input: {
  remoteHostId?: string | null;
  deviceLinkDeviceId?: string | null;
}): SshRemoteHostId | null {
  if (input.deviceLinkDeviceId) return null;
  return asSshRemoteHostId(input.remoteHostId);
}
