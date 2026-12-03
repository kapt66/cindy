/**
 * 服务器管理页面使用的共享契约别名。
 *
 * 字段正本在 `apps/desktop/src/shared/psb-workspace-server.ts`（task-5 已落地）；这里只把
 * 页面用到的名字收窄成短别名，避免组件里出现一长串 `PsbWorkspaceServer*`。**不要再在这里
 * 复制一份 DTO 或解析器**：主进程已经用 `readPsbWorkspaceServer*` 校验过，渲染层只消费
 * 归一化后的共享形状。
 */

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

/** 操作已终态（`queued` / `running` 还会继续轮询）。 */
export function isWorkspaceServerTerminal(state: PsbWorkspaceServerOperation['state']): boolean {
  return state === 'succeeded' || state === 'failed' || state === 'cancelled';
}

/** 现场状态是否可保存配置（停止 / 尚未配置都算「没有在跑」）。 */
export function workspaceServerConfigurable(state: PsbWorkspaceServerState): boolean {
  return state === 'stopped' || state === 'not-configured';
}
