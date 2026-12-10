import { MCPR_REMOTE_HOST_PREFIX } from '../../shared/meka-router.js';
import {
  PSB_REMOTE_HOST_PREFIX,
  psbTunnelModeForAgent,
  type PsbTunnelMode,
} from '../../shared/psb-remote-workspace.js';

export type RemoteSessionTransport = 'local' | 'ssh' | 'mcpr' | 'psb';

export type RemoteAgentKind = 'claude-code' | 'codex' | 'pi';

export const REMOTE_AGENT_KINDS: readonly RemoteAgentKind[] = ['claude-code', 'codex', 'pi'];

export type RemoteTunnelMode = PsbTunnelMode;

export type RemoteFileOpsMode =
  | 'local'
  | 'ssh'
  | 'tunnel-exec';

export type RemoteCodexCredentialMode = 'gateway-key';

export type RemoteTransportTag = 'LOCAL' | 'SSH' | 'MCPR' | 'PSB';

export interface RemoteTransportCapabilities {
  readonly transport: RemoteSessionTransport;
  readonly tag: RemoteTransportTag;
  readonly ownsCwd: boolean;
  readonly tunnelModeByAgent: Readonly<Record<RemoteAgentKind, RemoteTunnelMode>> | null;
  readonly fileOpsMode: RemoteFileOpsMode;
  readonly codexCredentialMode: RemoteCodexCredentialMode | undefined;
}

const TUNNEL_MODES_BY_AGENT: Readonly<Record<RemoteAgentKind, RemoteTunnelMode>> =
  Object.freeze({
    'claude-code': psbTunnelModeForAgent('claude-code'),
    codex: psbTunnelModeForAgent('codex'),
    pi: psbTunnelModeForAgent('pi'),
  });

const LOCAL_CAPABILITIES: RemoteTransportCapabilities = Object.freeze({
  transport: 'local',
  tag: 'LOCAL',
  ownsCwd: false,
  tunnelModeByAgent: null,
  fileOpsMode: 'local',
  codexCredentialMode: undefined,
});

const SSH_CAPABILITIES: RemoteTransportCapabilities = Object.freeze({
  transport: 'ssh',
  tag: 'SSH',
  ownsCwd: false,
  tunnelModeByAgent: null,
  fileOpsMode: 'ssh',
  codexCredentialMode: undefined,
});

const MCPR_CAPABILITIES: RemoteTransportCapabilities = Object.freeze({
  transport: 'mcpr',
  tag: 'MCPR',
  ownsCwd: false,
  tunnelModeByAgent: TUNNEL_MODES_BY_AGENT,
  fileOpsMode: 'tunnel-exec',
  codexCredentialMode: 'gateway-key',
});

const PSB_CAPABILITIES: RemoteTransportCapabilities = Object.freeze({
  transport: 'psb',
  tag: 'PSB',
  ownsCwd: true,
  tunnelModeByAgent: TUNNEL_MODES_BY_AGENT,
  fileOpsMode: 'tunnel-exec',
  codexCredentialMode: 'gateway-key',
});

const CAPABILITIES_BY_TRANSPORT: Readonly<
  Record<RemoteSessionTransport, RemoteTransportCapabilities>
> = Object.freeze({
  local: LOCAL_CAPABILITIES,
  ssh: SSH_CAPABILITIES,
  mcpr: MCPR_CAPABILITIES,
  psb: PSB_CAPABILITIES,
});

export function classifyRemoteSessionTransport(
  remoteHostId: string | null | undefined,
): RemoteSessionTransport {
  if (!remoteHostId) return 'local';
  if (remoteHostId.startsWith(PSB_REMOTE_HOST_PREFIX)) return 'psb';
  if (remoteHostId.startsWith(MCPR_REMOTE_HOST_PREFIX)) return 'mcpr';
  return 'ssh';
}

export function resolveRemoteTransportCapabilities(
  remoteHostId: string | null | undefined,
): RemoteTransportCapabilities {
  return CAPABILITIES_BY_TRANSPORT[classifyRemoteSessionTransport(remoteHostId)];
}

export function remoteSessionHostOwnsCwd(
  remoteHostId: string | null | undefined,
): boolean {
  return resolveRemoteTransportCapabilities(remoteHostId).ownsCwd;
}

export function isTunnelRemoteSessionTransport(
  remoteHostId: string | null | undefined,
): boolean {
  return resolveRemoteTransportCapabilities(remoteHostId).tunnelModeByAgent !== null;
}

export function resolveRemoteCodexCredentialMode(
  remoteHostId: string,
): RemoteCodexCredentialMode | undefined {
  return resolveRemoteTransportCapabilities(remoteHostId).codexCredentialMode;
}

export function remoteTransportErrorCode(
  remoteHostId: string | null | undefined,
  code: string,
): string {
  const { tag } = resolveRemoteTransportCapabilities(remoteHostId);
  const prefix = tag === 'PSB' || tag === 'MCPR' ? tag : 'REMOTE';
  return `[${prefix}_${code}]`;
}
