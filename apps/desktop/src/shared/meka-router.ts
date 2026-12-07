export interface MekaRouterSettingsView {
  configured: boolean;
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
  /** Stable API record id; the only value allowed inside `mcpr:<id>`. */
  id: string;
  /** MCPRouter agent instance/display name; never use as transport identity. */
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
  /**
   * Remote-runtime capability advertisement (additive, 2026-12-04).
   *
   * `hostEgress` means the MCPRouter runtime can carry `mode=host-egress`, which is
   * required for a **remote Codex subscription-OAuth** route (the token stays on the
   * controlling desktop). Missing / `false` = unsupported; the model picker must not
   * offer OAuth sources there. Older servers omit the field entirely.
   */
  capabilities?: {
    hostEgress?: boolean;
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

/**
 * 只有插件引擎（`acp`，如 Antigravity）对接 MCPRouter 远端工作区（`mcpr:`）时，才允许同时持有
 * `agentDeviceId`（运行插件引擎的另一台电脑/分享）与 `remoteHostId`（文件与命令落地的 MCPR 实例）。
 * 其它引擎以及 SSH / PSB 远端仍保持两者互斥。
 */
export function canCombineAgentDeviceWithRemoteHost(
  agentKind: string | null | undefined,
  remoteHostId: string | null | undefined,
): boolean {
  return agentKind === 'acp' && parseMcprRemoteHostId(remoteHostId) !== null;
}

export function isMekaRouterInstanceAvailable(status: string | null | undefined): boolean {
  return status === 'running' || status === 'ready' || status === 'online';
}
