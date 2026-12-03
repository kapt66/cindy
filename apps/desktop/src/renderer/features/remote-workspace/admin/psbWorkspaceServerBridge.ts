/**
 * 「远程工作区 › 服务器管理」的渲染层窄桥。
 *
 * task-5 已在 `psbWorkspaceAdminBridge.ts` 里把三条服务器方法挂到管理桥上；这里只做
 * **完整性判定**：三条方法缺任意一条就整组不可用，页面降级成「此版本暂不支持服务器管理」，
 * 而不是「状态能读、动作没有」的半可用面板。
 */

import {
  tryGetPsbWorkspaceAdminBridge,
  workspaceAdminHasServerBridge,
  type PsbWorkspaceAdminBridge,
} from './psbWorkspaceAdminBridge';

export type PsbWorkspaceServerBridge = PsbWorkspaceAdminBridge &
  Required<Pick<PsbWorkspaceAdminBridge, 'serverStatus' | 'serverAction' | 'serverOperation'>>;

export function tryGetPsbWorkspaceServerBridge(): PsbWorkspaceServerBridge | null {
  const bridge = tryGetPsbWorkspaceAdminBridge();
  return bridge && workspaceAdminHasServerBridge(bridge) ? bridge : null;
}
