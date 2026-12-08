export const MEKA_WORKSPACE_SERVER_START_CHANNEL = 'meka-workspace-server:start-control';

export type MekaWorkspaceServerStartStatus =
  | 'ready' | 'busy' | 'running' | 'unavailable' | 'plugin-missing' | 'plugin-unsupported'
  | 'unbound' | 'ambiguous-binding' | 'needs-configuration' | 'no-programs' | 'unconfirmed';

export type MekaWorkspaceServerStartRequest = {
  readonly sessionId: string;
  readonly projectId: string;
  readonly targetInstanceId?: string;
} & ({ readonly action: 'read' } | { readonly action: 'start'; readonly expectedInstanceId: string });

export interface MekaWorkspaceServerStartView {
  readonly status: MekaWorkspaceServerStartStatus;
  readonly instanceId?: string;
  readonly candidates?: readonly { readonly id: string; readonly label: string; readonly available: boolean }[];
  readonly selectedInstanceId?: string;
}
