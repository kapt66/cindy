import {
  REMOTE_WORKSPACE_ADMIN_TAB_ID,
  addRemoteWorkspaceAdminTab,
  findRemoteWorkspaceAdminTab,
  preferredRemoteWorkspaceAdminGroup,
  setActiveGlobalTabId,
} from '@/features/right-sidebar/globalTabs';
import { requestRightSidebarVisibility } from '@/features/right-sidebar/lib/sidebarCommands';
import { getTabGroupAssignments } from '@/features/right-sidebar/tabGroups';
import type { TabGroupId } from '@/features/right-sidebar/tabGroups';

export interface OpenRemoteWorkspaceAdminTabInput {
  readonly sessionId?: string | null;
  readonly userInitiated?: boolean;
  readonly targetGroup?: TabGroupId;
}

export function openRemoteWorkspaceAdminTab(input: OpenRemoteWorkspaceAdminTabInput = {}): void {
  const existing = findRemoteWorkspaceAdminTab();
  const preferred = preferredRemoteWorkspaceAdminGroup();
  const targetGroup: TabGroupId =
    input.targetGroup ??
    (existing ? (getTabGroupAssignments()[existing.id] ?? preferred) : preferred);
  addRemoteWorkspaceAdminTab({ groupId: targetGroup });
  setActiveGlobalTabId(REMOTE_WORKSPACE_ADMIN_TAB_ID);
  if (targetGroup !== 'right') return;
  requestRightSidebarVisibility('open', {
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    userInitiated: input.userInitiated !== false,
  });
}
