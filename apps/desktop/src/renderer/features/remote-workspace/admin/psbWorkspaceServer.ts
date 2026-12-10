export {
  PSB_WORKSPACE_SERVER_ACTIONS as WORKSPACE_SERVER_ACTIONS,
  PSB_WORKSPACE_SERVER_STATES as WORKSPACE_SERVER_STATES,
} from '../../../../shared/psb-workspace-server';

export type {
  PsbWorkspaceServerAction as WorkspaceServerAction,
  PsbWorkspaceServerConfig as WorkspaceServerConfigInput,
  PsbWorkspaceServerOperation as WorkspaceServerOperation,
  PsbWorkspaceServerState as WorkspaceServerState,
  PsbWorkspaceServerStatus as WorkspaceServerStatus,
} from '../../../../shared/psb-workspace-server';

import type {
  PsbWorkspaceServerOperation,
  PsbWorkspaceServerState,
} from '../../../../shared/psb-workspace-server';

export function isWorkspaceServerTerminal(state: PsbWorkspaceServerOperation['state']): boolean {
  return state === 'succeeded' || state === 'failed' || state === 'cancelled';
}

export function workspaceServerConfigurable(state: PsbWorkspaceServerState): boolean {
  return state === 'stopped' || state === 'not-configured';
}
