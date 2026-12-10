// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/cindy-brain/useInstalledGhosts', () => ({ useInstalledGhosts: () => [] }));
vi.mock('@/features/bots/botStore', () => ({ useBotProfiles: () => [] }));
vi.mock('@/features/bots/botSessionOwners', () => ({ findBotProfileForSession: () => undefined }));
vi.mock('@/lib/sessionsStore', () => ({
  sessionsStore: { subscribe: () => () => undefined, findById: () => null },
}));
vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  useRemoteProjectSessions: () => [],
}));
vi.mock('@/features/cc-agent/lib/remoteSessionWriteGuard', () => ({
  isRemoteSessionWriteBlocked: () => false,
}));

import { useTabCreationMenu } from '../useTabCreationMenu';
import {
  REMOTE_WORKSPACE_ADMIN_TAB_KIND,
  __resetGlobalTabsForTest,
  addGlobalPluginTab,
  findRemoteWorkspaceAdminTab,
} from '../../globalTabs';
import { __resetTabGroupsForTest, getTabGroup } from '../../tabGroups';
import { _resetSidebarCommandsForTests, onRequestRightSidebarVisibility } from '../sidebarCommands';

beforeEach(() => {
  localStorage.clear();
  __resetGlobalTabsForTest();
  __resetTabGroupsForTest();
  _resetSidebarCommandsForTests();
});

function mountMenu() {
  const onSelect = vi.fn();
  const onGlobalTabSelected = vi.fn();
  const hook = renderHook(() =>
    useTabCreationMenu({
      sessionId: 'session-1',
      subagentsAvailable: false,
      onSelect,
    }),
  );
  return { ...hook, onSelect, onGlobalTabSelected };
}

describe('right sidebar remote-workspace admin tab entry', () => {
  it('opens the single global tab through the shared entry and keeps the clicked group', () => {
    const { result, onSelect, onGlobalTabSelected } = mountMenu();

    act(() => {
      result.current.select(REMOTE_WORKSPACE_ADMIN_TAB_KIND, {
        groupId: 'left',
        onGlobalTabSelected,
      });
    });

    const tab = findRemoteWorkspaceAdminTab();
    expect(tab).not.toBeNull();
    expect(getTabGroup(tab!.id)).toBe('left');
    expect(onGlobalTabSelected).toHaveBeenCalledWith(tab!.id, false);
    act(() => {
      result.current.select(REMOTE_WORKSPACE_ADMIN_TAB_KIND, {
        groupId: 'left',
        onGlobalTabSelected,
      });
    });
    expect(findRemoteWorkspaceAdminTab()!.id).toBe(tab!.id);
    expect(onGlobalTabSelected).toHaveBeenLastCalledWith(tab!.id, true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('decides the right-dock reveal from the final group, not the preferred plugin group', () => {
    addGlobalPluginTab('plugin-instance');
    const requests: Array<{ visibility: string; sessionId?: string }> = [];
    onRequestRightSidebarVisibility((visibility, opts) => {
      requests.push({ visibility, sessionId: opts.sessionId });
    });
    const { result } = mountMenu();

    act(() => {
      result.current.select(REMOTE_WORKSPACE_ADMIN_TAB_KIND, { groupId: 'left' });
    });
    expect(getTabGroup(findRemoteWorkspaceAdminTab()!.id)).toBe('left');
    expect(requests).toEqual([]);
  });

  it('reveals the right dock only when the final group is the collapsible right column', () => {
    addGlobalPluginTab('plugin-instance');
    const requests: Array<{ visibility: string; sessionId?: string; userInitiated?: boolean }> = [];
    onRequestRightSidebarVisibility((visibility, opts) => {
      requests.push({ visibility, sessionId: opts.sessionId, userInitiated: opts.userInitiated });
    });
    const { result } = mountMenu();

    act(() => {
      result.current.select(REMOTE_WORKSPACE_ADMIN_TAB_KIND);
    });
    expect(getTabGroup(findRemoteWorkspaceAdminTab()!.id)).toBe('right');
    expect(requests).toEqual([{ visibility: 'open', sessionId: 'session-1', userInitiated: true }]);
  });

  it('moves an already-open tab to the clicked group without revealing the other dock', () => {
    addGlobalPluginTab('plugin-instance');
    const requests: string[] = [];
    onRequestRightSidebarVisibility((visibility) => requests.push(visibility));
    const { result } = mountMenu();

    act(() => {
      result.current.select(REMOTE_WORKSPACE_ADMIN_TAB_KIND, { groupId: 'right' });
    });
    expect(requests).toEqual(['open']);
    act(() => {
      result.current.select(REMOTE_WORKSPACE_ADMIN_TAB_KIND, { groupId: 'left' });
    });
    expect(getTabGroup(findRemoteWorkspaceAdminTab()!.id)).toBe('left');
    expect(requests).toEqual(['open']);
  });
});
