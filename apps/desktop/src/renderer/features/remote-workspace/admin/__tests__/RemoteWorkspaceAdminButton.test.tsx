// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';

import i18n from '@/i18n';
import {
  REMOTE_WORKSPACE_ADMIN_TAB_ID,
  __resetGlobalTabsForTest,
  addGlobalPluginTab,
  addRemoteWorkspaceAdminTab,
  findRemoteWorkspaceAdminTab,
  getActiveGlobalTabId,
  getGlobalTabs,
} from '@/features/right-sidebar/globalTabs';
import {
  _resetSidebarCommandsForTests,
  onRequestRightSidebarVisibility,
  type SidebarVisibilityRequest,
  type SidebarVisibilityRequestOptions,
} from '@/features/right-sidebar/lib/sidebarCommands';
import { __resetTabGroupsForTest, getTabGroup, setTabGroup } from '@/features/right-sidebar/tabGroups';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { RemoteWorkspaceAdminButton } from '../RemoteWorkspaceAdminButton';
import { MekaLocalWorkspaceManagement } from '../MekaLocalWorkspaceManagement';
import type { MekaWorkspaceManagementSession } from '../mekaWorkspaceManagementTarget';

let visibilityRequests: Array<[SidebarVisibilityRequest, SidebarVisibilityRequestOptions]>;
let unsubscribe: () => void;

beforeEach(async () => {
  window.localStorage.clear();
  __resetGlobalTabsForTest();
  __resetTabGroupsForTest();
  _resetSidebarCommandsForTests();
  setDataOwnerGeneration('owner-a', 1);
  visibilityRequests = [];
  unsubscribe = onRequestRightSidebarVisibility((visibility, opts) => {
    visibilityRequests.push([visibility, opts]);
  });
  await i18n.changeLanguage('en');
});

afterEach(() => {
  unsubscribe?.();
  _resetSidebarCommandsForTests();
  __resetGlobalTabsForTest();
  __resetTabGroupsForTest();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderButton() {
  render(<RemoteWorkspaceAdminButton sessionId="local-1" />);
  return screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.mekaManagementTitle') });
}

it('opens the global admin tab as a titled title-bar button', () => {
  const action = renderButton();
  expect(action.textContent).toContain(i18n.t('remoteWorkspace.admin.mekaManagementTitle'));
  expect((action.style as CSSStyleDeclaration & { WebkitAppRegion?: string }).WebkitAppRegion).toBe(
    'no-drag',
  );

  fireEvent.click(action);
  expect(findRemoteWorkspaceAdminTab()?.id).toBe(REMOTE_WORKSPACE_ADMIN_TAB_ID);
  expect(getActiveGlobalTabId()).toBe(REMOTE_WORKSPACE_ADMIN_TAB_ID);
});

it('opens the same management tab for local and remote tasks with or without a workspace', () => {
  const mekaSession: MekaWorkspaceManagementSession = {
    id: 'local-1',
    workingDir: 'C:/projects/checkout',
    workspaceKind: 'project',
    mekaProjectId: 'project-a',
    mekaRoleId: 'role-a',
  };
  const view = render(<RemoteWorkspaceAdminButton sessionId="local-1" session={mekaSession} />);
  for (const target of [
    mekaSession,
    { ...mekaSession, remoteHostId: 'psb:workspace' },
    { ...mekaSession, remoteHostId: 'mcpr:remote-1' },
    { ...mekaSession, remoteHostId: 'ssh-host' },
    { ...mekaSession, workingDir: '/mcpr/remote-1' },
    { ...mekaSession, workspaceKind: 'dialogue', workingDir: null },
  ]) {
    view.rerender(<RemoteWorkspaceAdminButton sessionId={target.id} session={target} />);
    fireEvent.click(screen.getByRole('button'));
    expect(getGlobalTabs().filter((tab) => tab.kind === 'remote-workspace-admin')).toHaveLength(1);
  }
});

it('shows only project-bound MCPRouter instances in the local overview, and switches to injected local content', async () => {
  const getProjectBindings = vi.fn(async () => ['bound-1']);
  const listInstances = vi.fn(async () => [
    { id: 'bound-1', instanceId: 'Bound runner', projectName: 'Router project' },
    { id: 'unbound-2', instanceId: 'Unbound runner' },
  ]);
  vi.stubGlobal('electronAPI', {
    mekaSettings: { router: { getProjectBindings, listInstances, get: vi.fn(async () => ({ configured: true })) } },
  });
  const mekaTarget = { sessionId: 'local-1', directory: 'C:/projects/checkout', projectId: 'project-a' };
  const mekaReview = vi.fn(() => <p>Local review content</p>);
  render(<MekaLocalWorkspaceManagement visible target={mekaTarget} renderMekaLocalReview={mekaReview} />);
  expect(screen.getByRole('heading').textContent).toBe(mekaTarget.directory);
  expect(await screen.findByText('Router project · Bound runner')).toBeTruthy();
  expect(screen.queryByText('Unbound runner')).toBeNull();
  expect(getProjectBindings).toHaveBeenCalledExactlyOnceWith('project-a');
  expect(listInstances).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.mekaLocalReview') }));
  expect(screen.getByRole('tabpanel').textContent).toContain('Local review content');
  expect(mekaReview).toHaveBeenCalledWith({ target: mekaTarget, visible: true });
});

it('lands in the same tab group as the plugin windows and does not pop the right dock', () => {
  const action = renderButton();
  fireEvent.click(action);
  expect(getTabGroup(REMOTE_WORKSPACE_ADMIN_TAB_ID)).toBe('left');
  expect(visibilityRequests).toHaveLength(0);

  cleanup();
  window.localStorage.clear();
  __resetGlobalTabsForTest();
  __resetTabGroupsForTest();
  const plugin = addGlobalPluginTab('alpha')!;
  setTabGroup(plugin.id, 'top');
  fireEvent.click(renderButton());
  expect(getTabGroup(REMOTE_WORKSPACE_ADMIN_TAB_ID)).toBe('top');
  expect(visibilityRequests).toHaveLength(0);
});

it('asks for the right dock only when the tab really lives in the right group', () => {
  addGlobalPluginTab('alpha');
  fireEvent.click(renderButton());
  expect(getTabGroup(REMOTE_WORKSPACE_ADMIN_TAB_ID)).toBe('right');
  expect(visibilityRequests).toEqual([['open', { sessionId: 'local-1', userInitiated: true }]]);
});

it('focuses the existing page without moving it back to the default group', () => {
  const action = renderButton();
  fireEvent.click(action);
  setTabGroup(REMOTE_WORKSPACE_ADMIN_TAB_ID, 'bottom');
  fireEvent.click(action);
  expect(getGlobalTabs().filter((tab) => tab.kind === 'remote-workspace-admin')).toHaveLength(1);
  expect(getTabGroup(REMOTE_WORKSPACE_ADMIN_TAB_ID)).toBe('bottom');
  expect(getActiveGlobalTabId()).toBe(REMOTE_WORKSPACE_ADMIN_TAB_ID);
  expect(visibilityRequests).toHaveLength(0);
});

it('moves an unplaced legacy admin tab out of the right dock on the next open', () => {
  addRemoteWorkspaceAdminTab();
  expect(getTabGroup(REMOTE_WORKSPACE_ADMIN_TAB_ID)).toBe('right');
  fireEvent.click(renderButton());
  expect(getTabGroup(REMOTE_WORKSPACE_ADMIN_TAB_ID)).toBe('left');
  expect(getGlobalTabs().filter((tab) => tab.kind === 'remote-workspace-admin')).toHaveLength(1);
});

it.each([
  ['task not resolved yet', null, undefined],
  ['blank task ID', ' ', undefined],
  ['device mirror', 'local-1', 'another-device'],
  ['shared guest', 'local-1', sharedTaskHostPeer('shared', 'host')],
])('stays hidden for %s', (_name, sessionId, deviceLinkDeviceId) => {
  render(<RemoteWorkspaceAdminButton sessionId={sessionId} session={{ deviceLinkDeviceId }} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(getGlobalTabs()).toHaveLength(0);
  expect(visibilityRequests).toHaveLength(0);
});

it('hides the management entry when the account signs out', () => {
  renderButton();
  act(() => setDataOwnerGeneration(null));
  expect(screen.queryByRole('button')).toBeNull();
});
