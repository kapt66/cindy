import { parsePsbRemoteHostId } from './psb-remote-workspace.js';

export type MekaRouterUnavailableReason =
  | 'account-transition' | 'owner-claim-pending' | 'files-pending' | 'legacy-reconnect-required';

export interface MekaRouterSettingsView {
  configured: boolean;
  connectionUnavailable?: MekaRouterUnavailableReason;
  routerUrl: string | null;
  defaultRouterUrl: string;
  routerUsername: string | null;
  mekaDesignConfigured: boolean;
  mekaDesignUrl: string | null;
  mekaDesignConflict: boolean;
  mekaDesignConflictId: string | null;
}

export interface MekaRouterTool {
  name: string;
  description?: string;
}

export interface MekaRouterRoute {
  id: string;
  toolName: string;
  endpoint: string;
  clientName: string | null;
  clientDescription: string | null;
  enabled: boolean;
}

export interface MekaRouterTemplate {
  id: string;
  name: string;
  description: string | null;
}

export interface MekaRouterInstance {
  id: string;
  instanceId: string;
  projectId: string | null;
  projectName: string;
  projectDescription: string | null;
  agentType: string;
  agentMode: string;
  status: string | null;
  workspaceRef: string | null;
  supported: boolean;
  available: boolean;
  remoteHostId: string;
  workingDir: string;
  capabilities?: {
    hostEgress?: boolean;
    codexExecServer?: boolean;
  };
}

export const ROUTER_INSTANCE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

export const MCPR_REMOTE_HOST_PREFIX = 'mcpr:';

export function buildMcprRemoteHostId(instanceId: string): string {
  return `${MCPR_REMOTE_HOST_PREFIX}${instanceId}`;
}

export function parseMcprRemoteHostId(value: string | null | undefined): string | null {
  if (!value?.startsWith(MCPR_REMOTE_HOST_PREFIX)) return null;
  const id = value.slice(MCPR_REMOTE_HOST_PREFIX.length);
  return id ? id : null;
}

export function isPluginEngineRemoteHostId(remoteHostId: string | null | undefined): boolean {
  return parseMcprRemoteHostId(remoteHostId) !== null || parsePsbRemoteHostId(remoteHostId) !== null;
}

const COMBINABLE_AGENT_DEVICE_REMOTE_KINDS = new Set(['acp', 'claude-code', 'cc', 'pi', 'codex']);

export function canCombineAgentDeviceWithRemoteHost(
  agentKind: string | null | undefined,
  remoteHostId: string | null | undefined,
): boolean {
  return typeof agentKind === 'string'
    && COMBINABLE_AGENT_DEVICE_REMOTE_KINDS.has(agentKind)
    && isPluginEngineRemoteHostId(remoteHostId);
}

export function isAgentRunningOnOtherDevice(
  agentKind: string | null | undefined,
  agentDeviceId: string | null | undefined,
  remoteHostId: string | null | undefined,
): boolean {
  return Boolean(agentDeviceId)
    && (!remoteHostId || canCombineAgentDeviceWithRemoteHost(agentKind, remoteHostId));
}

export function isMekaRouterInstanceAvailable(status: string | null | undefined): boolean {
  return status === 'running' || status === 'ready' || status === 'online';
}
