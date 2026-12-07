import {
  tryGetPsbWorkspaceAdminBridge,
  workspaceAdminHasServerBridge,
  type PsbWorkspaceAdminBridge,
} from './psbWorkspaceAdminBridge';

export type PsbWorkspaceServerBridge = PsbWorkspaceAdminBridge &
  Required<Pick<PsbWorkspaceAdminBridge, 'serverStatus'>>;

export function tryGetPsbWorkspaceServerBridge(): PsbWorkspaceServerBridge | null {
  const bridge = tryGetPsbWorkspaceAdminBridge();
  return bridge && workspaceAdminHasServerBridge(bridge) ? bridge : null;
}
