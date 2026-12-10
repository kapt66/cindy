import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import type { PsbTunnelMode } from '../../shared/psb-remote-workspace.js';
import { getNegotiatedTunnelBundleVersion } from './cc-mgr-bundle-negotiation.js';
import {
  mcprExec,
  openMcprTunnel,
  type McprExecRequest,
  type McprExecResult,
} from './mcpr-tunnel.js';
import { openPsbAgentTunnel } from './psb-agent-tunnel.js';
import {
  classifyRemoteSessionTransport,
  resolveRemoteTransportCapabilities,
  type RemoteAgentKind,
} from './remote-session-routing.js';

export type RemoteTunnelMode = PsbTunnelMode;

interface MekaRemoteTunnelOptions {
  bundleVersion?: string;
  signal?: AbortSignal;
}

export type RemoteTunnelOpener = (
  remoteHostId: string,
  mode: RemoteTunnelMode,
  opts?: MekaRemoteTunnelOptions,
) => Promise<ExecStreamHandle>;

export function remoteTunnelModeForAgent(
  remoteHostId: string | null | undefined,
  agentKind: RemoteAgentKind,
): RemoteTunnelMode | null {
  return resolveRemoteTransportCapabilities(remoteHostId).tunnelModeByAgent?.[agentKind] ?? null;
}

export async function openRemoteTunnel(
  remoteHostId: string,
  mode: RemoteTunnelMode,
  opts?: MekaRemoteTunnelOptions,
): Promise<ExecStreamHandle> {
  const bundleVersion = opts?.bundleVersion ??
    (mode === 'codex-appserver' ? getNegotiatedTunnelBundleVersion(remoteHostId) : undefined);
  const signal = opts?.signal;
  const openOptions = { ...(bundleVersion ? { bundleVersion } : {}), ...(signal ? { signal } : {}) };
  switch (classifyRemoteSessionTransport(remoteHostId)) {
    case 'mcpr':
      return openMcprTunnel(remoteHostId, { mode, ...openOptions });
    case 'psb':
      return bundleVersion || signal
        ? openPsbAgentTunnel(remoteHostId, mode, openOptions)
        : openPsbAgentTunnel(remoteHostId, mode);
    default:
      throw new Error(
        `[REMOTE_TUNNEL_INVALID] ${JSON.stringify(remoteHostId)} is not a tunnel transport (mode=${mode})`,
      );
  }
}

export async function remoteTunnelExec(
  remoteHostId: string,
  request: McprExecRequest,
  deps: {
    openStream?: (remoteHostId: string) => Promise<ExecStreamHandle>;
    signal?: AbortSignal;
  } = {},
): Promise<McprExecResult> {
  return mcprExec(remoteHostId, request, {
    ...deps,
    openStream:
      deps.openStream
      ?? ((hostId: string) => openRemoteTunnel(hostId, 'exec', deps.signal ? { signal: deps.signal } : undefined)),
  });
}
