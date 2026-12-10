// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import '@/features/right-sidebar/plugins/remote-workspace-admin';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  REMOTE_WORKSPACE_ADMIN_TAB_ID,
  __resetGlobalTabsForTest,
  addGlobalPluginTab,
  findRemoteWorkspaceAdminTab,
  getActiveGlobalTabId,
  getGlobalTabs,
} from '@/features/right-sidebar/globalTabs';
import { getTabKind, listTabKindMenuMetas } from '@/features/right-sidebar/registry';
import type { TabKindId } from '@/features/right-sidebar/types';
import { useTabCreationMenu } from '@/features/right-sidebar/lib/useTabCreationMenu';
import { __resetTabGroupsForTest, getTabGroup, setTabGroup } from '@/features/right-sidebar/tabGroups';
import type { MekaWorkspaceReviewReadBridge } from '../../../../../shared/meka-workspace-review';
import type { MekaWorkspaceServerStartRequest, MekaWorkspaceServerStartView } from '../../../../../shared/meka-workspace-server-start';

const m = vi.hoisted(() => ({ rows: new Map<string, { remoteHostId?: string | null }>() }));
const mekaLocalSession = {
  id: 'local-review-session',
  workingDir: 'C:/projects/checkout',
  workspaceKind: 'project',
  mekaProjectId: 'project-a',
  mekaRoleId: 'role-a',
};

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/cindy-brain/useInstalledGhosts', () => ({ useInstalledGhosts: () => [] }));
vi.mock('@/hooks/useCCSessions', () => ({ useCCSessions: () => ({ sessions: [mekaLocalSession] }) }));
vi.mock('../RemoteWorkspaceAdminPanel', () => ({
  RemoteWorkspaceAdminPanel: () => <p>PSB management surface</p>,
}));
vi.mock('@/features/bots/botStore', () => ({
  useBotProfiles: () => [],
  canonicalBotSessionId: () => undefined,
}));
vi.mock('@/lib/sessionsStore', () => ({
  sessionsStore: {
    subscribe: () => () => {},
    findById: (id: string) => m.rows.get(id) ?? null,
  },
}));
vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  getSessionDeviceId: () => null,
  useRemoteProjectSessions: () => [],
}));

function MenuProbe({
  sessionId,
  onSelect,
  groupId,
}: {
  sessionId: string;
  onSelect: (kind: TabKindId) => void;
  groupId?: 'left' | 'right' | 'top' | 'bottom';
}) {
  const menu = useTabCreationMenu({ sessionId, subagentsAvailable: false, onSelect });
  return (
    <>
      {menu.items.map((item) => (
        <button
          key={item.kind}
          type="button"
          data-kind={item.kind}
          data-already-open={item.alreadyOpen ? 'true' : 'false'}
          disabled={item.disabled}
          onClick={() => menu.select(item.kind, { groupId })}
        >
          {item.labelKey}
        </button>
      ))}
    </>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  m.rows = new Map();
  __resetGlobalTabsForTest();
  __resetTabGroupsForTest();
  setDataOwnerGeneration('owner-a', 1);
});

afterEach(() => {
  __resetGlobalTabsForTest();
  __resetTabGroupsForTest();
  window.localStorage.clear();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('registers one remote workspace tab kind and retires the old stream kind', () => {
  const metas = listTabKindMenuMetas().filter((meta) => meta.kind.startsWith('remote-workspace'));
  expect(metas.map((meta) => meta.kind)).toEqual(['remote-workspace-admin']);
  expect(metas[0]).toMatchObject({ enabled: true, singleton: true });
  const plugin = getTabKind('remote-workspace-admin');
  expect(plugin?.menu.hiddenFromMenu).toBeFalsy();
  expect(getTabKind('remote-workspace-stream' as TabKindId)).toBeNull();
});

it('opens and focuses the one global tab instead of adding a per-task tab', () => {
  const onSelect = vi.fn();
  render(<MenuProbe sessionId="local-1" onSelect={onSelect} />);
  const item = () =>
    screen.getByRole('button', { name: 'remoteWorkspace.admin.mekaManagementTitle' }) as HTMLButtonElement;
  expect(item().disabled).toBe(false);
  expect(item().dataset.alreadyOpen).toBe('false');

  fireEvent.click(item());
  expect(findRemoteWorkspaceAdminTab()?.id).toBe(REMOTE_WORKSPACE_ADMIN_TAB_ID);
  expect(getActiveGlobalTabId()).toBe(REMOTE_WORKSPACE_ADMIN_TAB_ID);
  expect(onSelect).not.toHaveBeenCalled();

  fireEvent.click(item());
  expect(getGlobalTabs().filter((tab) => tab.kind === 'remote-workspace-admin')).toHaveLength(1);
  expect(onSelect).not.toHaveBeenCalled();
});

it('allows opening the page with no task open and keeps it in the requesting tab group', () => {
  const onSelect = vi.fn();
  render(<MenuProbe sessionId="" onSelect={onSelect} groupId="left" />);
  const item = screen.getByRole('button', { name: 'remoteWorkspace.admin.mekaManagementTitle' }) as HTMLButtonElement;
  expect(item.disabled).toBe(false);
  fireEvent.click(item);
  expect(findRemoteWorkspaceAdminTab()?.id).toBe(REMOTE_WORKSPACE_ADMIN_TAB_ID);
  expect(getTabGroup(REMOTE_WORKSPACE_ADMIN_TAB_ID)).toBe('left');
  expect(onSelect).not.toHaveBeenCalled();
});

it('falls back to the plugin window group when the menu does not say which bar it was', () => {
  const plugin = addGlobalPluginTab('alpha')!;
  setTabGroup(plugin.id, 'bottom');
  const onSelect = vi.fn();
  render(<MenuProbe sessionId="local-1" onSelect={onSelect} />);
  fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.admin.mekaManagementTitle' }));
  expect(getTabGroup(REMOTE_WORKSPACE_ADMIN_TAB_ID)).toBe('bottom');
  expect(onSelect).not.toHaveBeenCalled();
});

function mekaLocalManagementTab() {
  const mekaPlugin = getTabKind('remote-workspace-admin')!;
  const MekaManagementTabBody = mekaPlugin.TabBody;
  const mekaBodyProps = {
    state: mekaPlugin.defaultState(),
    ctx: {
      tabId: REMOTE_WORKSPACE_ADMIN_TAB_ID,
      sessionId: mekaLocalSession.id,
      workdir: mekaLocalSession.workingDir,
      remoteHostId: null,
      deviceLinkDeviceId: null,
      patchState: vi.fn(),
      onVisibilityChange: vi.fn(),
      setCloseInterceptor: () => () => {},
    },
  };
  return { MekaManagementTabBody, mekaBodyProps };
}

it('opens real local review from the registered Meka management tab and only sends the session identity', async () => {
  const mekaRead = vi.fn<MekaWorkspaceReviewReadBridge['read']>(async (request) =>
    request.kind === 'jira'
      ? { kind: 'jira', issues: [{ key: 'SAGA-230', summary: 'Window' }] }
      : request.kind === 'p4-revision'
        ? {
          kind: 'p4-preview', canApply: false, reviewId: 456, reviewVersion: 4, shelfChange: 9001, depot: '//fixture/main',
          files: [{ depotFile: '//fixture/main/review.txt', action: 'edit' }],
        }
      : { kind: 'links', tracked: true, links: [
          { id: 'meka-p4-link', kind: 'p4', repoKey: 'p4:saga', title: 'P4 changes', reviewId: 456, shelfRevision: null, depot: null },
          { id: 'meka-git-link', kind: 'git', repoKey: 'gitlab:host/saga', title: 'Git changes', iid: 42, baseSha: null, headSha: null },
        ] });
  vi.stubGlobal('electronAPI', { mekaWorkspaceReview: { read: mekaRead, cancel: vi.fn(async () => {}) } });
  const { MekaManagementTabBody, mekaBodyProps } = mekaLocalManagementTab();
  const mekaView = render(<MekaManagementTabBody {...mekaBodyProps} />);
  fireEvent.click(screen.getByRole('tab', { name: 'remoteWorkspace.admin.categories.mekaLocalReview' }));
  expect(screen.getByText('mekaWorkspaceReview.chooseIssue')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'mekaWorkspaceReview.preview' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'mekaWorkspaceReview.apply' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceReview.findJira' }));
  expect(mekaRead).not.toHaveBeenCalled();

  vi.useFakeTimers();
  const mekaInput = screen.getByRole('combobox');
  fireEvent.change(mekaInput, { target: { value: 'SAGA' } });
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  vi.useRealTimers();
  fireEvent.click(screen.getByRole('option', { name: /SAGA-230/ }));

  const mekaP4 = await screen.findByRole('radio', { name: /P4 changes/ });
  expect(screen.queryByRole('button', { name: 'mekaWorkspaceReview.preview' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /Git changes/ }));
  expect(mekaRead.mock.calls).toEqual([
    [{ kind: 'jira', sessionId: mekaLocalSession.id, query: 'SAGA', requestId: expect.any(String) }],
    [{ kind: 'links', sessionId: mekaLocalSession.id, jiraKey: 'SAGA-230', requestId: expect.any(String) }],
  ]);
  expect(screen.getByRole('status').textContent).toBe('mekaWorkspaceReview.unsupported');
  expect(screen.queryByRole('button', { name: 'mekaWorkspaceReview.preview' })).toBeNull();
  fireEvent.click(mekaP4);
  const mekaPreview = screen.getByRole('button', { name: 'mekaWorkspaceReview.preview' });
  expect(mekaPreview).toHaveProperty('disabled', false);
  fireEvent.click(mekaPreview);
  expect(await screen.findByText('mekaWorkspaceReview.readOnlyPreview')).toBeTruthy();
  expect(mekaRead.mock.lastCall?.[0]).toEqual({
    kind: 'p4-revision', sessionId: mekaLocalSession.id, jiraKey: 'SAGA-230', linkId: 'meka-p4-link', requestId: expect.any(String),
  });
  expect(screen.queryByRole('button', { name: 'mekaWorkspaceReview.apply' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'mekaWorkspaceReview.cleanup' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceReview.findJira' }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  mekaView.rerender(<MekaManagementTabBody {...mekaBodyProps} active={false} />);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('reads local server status only on the visible local overview without starting anything', async () => {
  const mekaServerCall = vi.fn<(request: MekaWorkspaceServerStartRequest) => Promise<MekaWorkspaceServerStartView>>()
    .mockResolvedValueOnce({ status: 'plugin-unsupported' })
    .mockResolvedValueOnce({ status: 'ready', instanceId: 'meka-bound-record' });
  vi.stubGlobal('electronAPI', { mekaWorkspaceServerStart: mekaServerCall });
  const { MekaManagementTabBody, mekaBodyProps } = mekaLocalManagementTab();
  const mekaServerButton = () => screen.queryByRole('button', { name: 'mekaWorkspaceServerStart.action' });
  const mekaView = render(<MekaManagementTabBody {...mekaBodyProps} shellVisible={false} />);
  expect(mekaServerButton()).toBeNull();
  expect(mekaServerCall).not.toHaveBeenCalled();

  await act(async () => { mekaView.rerender(<MekaManagementTabBody {...mekaBodyProps} />); });
  expect(mekaServerButton()).toHaveProperty('disabled', true);
  expect(screen.getByRole('status').textContent).toBe('mekaWorkspaceServerStart.plugin-unsupported');
  fireEvent.click(screen.getByRole('tab', { name: 'remoteWorkspace.admin.categories.versionControl' }));
  expect(mekaServerButton()).toBeNull();
  expect(mekaServerCall).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: 'remoteWorkspace.admin.categories.mekaOverview' }));
  });
  expect(mekaServerButton()).toHaveProperty('disabled', false);
  mekaView.rerender(
    <MekaManagementTabBody {...mekaBodyProps} ctx={{ ...mekaBodyProps.ctx, remoteHostId: 'psb:preview-workspace' }} />,
  );
  expect(screen.getByText('PSB management surface')).toBeTruthy();
  expect(mekaServerButton()).toBeNull();
  const mekaExpected = { sessionId: mekaLocalSession.id, projectId: mekaLocalSession.mekaProjectId, action: 'read' };
  expect(mekaServerCall.mock.calls).toEqual([[mekaExpected], [mekaExpected]]);
});
