// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import type { GhostHostUiContribution } from '@cindy/plugin-protocol';

import { PluginUiProvider, PluginUiSlot } from '@/cindy-brain/PluginUiContributions';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { MekaReviewSubmitDialogHost } from '@/features/meka-review/MekaReviewSubmitDialogHost';
import zhCN from '@/i18n/locales/zh-CN/common.json';
import {
  __resetGlobalTabsForTest, addGlobalPluginTab, findGlobalTabByInstance, getActiveGlobalTabId, getGlobalTabs,
} from '@/features/right-sidebar/globalTabs';
import { __resetTabGroupsForTest, getTabGroup } from '@/features/right-sidebar/tabGroups';
import type { Session } from '@/lib/ccAgent.types';
import { declaredSessionHeaderActions, type InstalledGhost } from '../../../../shared/ghost';
import { installedGhostStoragePart, isMekaWorkspaceGhostId } from '../../../../shared/pluginIdentity';
import { SessionContentHeader } from '../SessionContentHeader';

const installed = vi.hoisted(() => ({ ghosts: [] as InstalledGhost[] }));
const collab = vi.hoisted(() => ({ access: { accessMode: 'off', available: false } }));
const openMekaReviewDialog = vi.hoisted(() => vi.fn());
vi.mock('@/cindy-brain/useInstalledGhosts', () => ({ useInstalledGhosts: () => installed.ghosts,
  readInstalledGhostsSnapshot: () => installed.ghosts }));
vi.mock('@/contexts/AuthContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/contexts/AuthContext')>(),
  useAuth: () => ({ dataOwnerId: 'review-account' }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: translate }),
}));
vi.mock('@/features/meka-review/openMekaReviewDialog', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/meka-review/openMekaReviewDialog')>();
  return { ...original, openMekaReviewDialog: (target: Parameters<typeof original.openMekaReviewDialog>[0]) => {
    openMekaReviewDialog(target);
    original.openMekaReviewDialog(target);
  } };
});
vi.mock('@/features/meka-review/MekaReviewSubmitDialog', () => ({
  MekaReviewSubmitDialog: ({ open, sessionId, deviceId }: { open: boolean; sessionId: string | null; deviceId?: string }) =>
    open ? <div role="dialog" data-device-id={deviceId}>{sessionId}</div> : null,
}));
vi.mock('@/hooks/useCCSessions', () => ({ useCCSessions: () => ({ sessions: [] }) }));
vi.mock('@/hooks/useSessionRunningStatus', () => ({ useSessionRunningStatus: () => ({ runningSessionIds: new Set() }) }));
vi.mock('@/hooks/useProjectPickerOptions', () => ({ useProjectPickerOptions: () => [] }));
vi.mock('@/features/scheduler/lib/scheduleSessionBinding', () => ({
  useSessionBoundSchedules: () => [],
  useActiveFollowUpSessions: () => new Set(),
}));
vi.mock('../hooks/useProjectInfo', () => ({
  useAllProjectInfo: () => ({ local: undefined, remote: new Map() }),
  useProjectInfo: () => undefined,
}));
vi.mock('../hooks/useSessionLifecycleActions', () => ({ useSessionLifecycleActions: () => ({}) }));
vi.mock('../hooks/useMarkSessionsRead', () => ({ useMarkSessionsRead: () => vi.fn() }));
vi.mock('../useMekaSessionScope', () => ({ useMekaSessionScope: () => null, buildMekaRoleEditorRoute: () => '/role' }));
vi.mock('../SessionDeviceIndicator', () => ({ SessionDeviceIndicator: () => null }));
vi.mock('../GitContextBadge', () => ({ GitContextBadge: () => <span>Git context</span> }));
vi.mock('@/features/session-collab/SessionCollabHostProvider', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/session-collab/SessionCollabHostProvider')>(),
  useSessionCollabAccess: () => collab.access,
}));

beforeEach(() => setDataOwnerGeneration('review-account'));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  openMekaReviewDialog.mockClear();
  installed.ghosts = [];
  collab.access = { accessMode: 'off', available: false };
  __resetGlobalTabsForTest();
  __resetTabGroupsForTest();
  window.localStorage.clear();
  setDataOwnerGeneration(null);
});

function plugin(id: string, title: string): InstalledGhost {
  const meka = isMekaWorkspaceGhostId(id);
  const tool = meka ? 'auto_review_open' : 'run';
  const contribution = {
    id: 'review', title, position: 'session.header', kind: 'button', tool,
    contexts: meka ? ['local', 'shared-guest'] : ['local', 'psb-remote', 'shared-guest'],
  } satisfies GhostHostUiContribution;
  const manifest = {
    schemaVersion: 3, id, name: title, kind: 'chip', entry: 'main.js', version: '1',
    tools: [{ name: tool, description: 'Review' }],
    mcpApps: { ui: { resources: [], tools: { [tool]: { visibility: ['app'] } } },
      host: { contributions: [contribution] } },
  } satisfies InstalledGhost['manifest'];
  return {
    manifest, enabled: true, dir: '/fixture/' + id, approval: { state: 'approved', revision: 'fixture' },
    approvedSessionHeaderActions: declaredSessionHeaderActions(manifest).map(({ stamp }) => stamp),
  };
}

function ordinarySession(): Session {
  return {
    id: 'ordinary', userId: 'fixture-user', title: 'Ordinary', status: 'active',
    workspaceKind: 'dialogue', workingDir: null, extraDirs: [], agentKind: 'cc',
    model: 'fixture-model', effort: 'medium', permissionMode: 'default', sdkSessionId: null,
    totalTokenUsage: 0, totalCostUsd: 0, contextTokens: 0, contextWindow: 0, fastMode: false,
    clearedAt: null, pinnedAt: null, userSendAt: null,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
}

const scene = (session: Session, readOnly = false) => <MemoryRouter><ConfirmDialogProvider>
  <PluginUiProvider><SessionContentHeader session={session} readOnly={readOnly} /></PluginUiProvider>
  <MekaReviewSubmitDialogHost />
</ConfirmDialogProvider></MemoryRouter>;

const localMeka = () => ({ ...ordinarySession(), id: 'meka', mekaProjectId: 'fixture-project', mekaRoleId: 'fixture-role' });
const headerLabels: Record<string, string> = {
  'mekaReviewSubmit.manualSubmit': zhCN.mekaReviewSubmit.manualSubmit,
  'mekaReviewSubmit.reviewBoard': zhCN.mekaReviewSubmit.reviewBoard,
  'remoteWorkspace.admin.mekaManagementTitle': zhCN.remoteWorkspace.admin.mekaManagementTitle,
};
const translate = (key: string) => headerLabels[key] ?? key;
const reviewButtonName = { name: '手动提交' };
const boardButtonName = { name: '提审看板' };
const adminButtonName = { name: '工作区管理' };

function boardPlugin(id: string): InstalledGhost {
  const ghost = plugin(id, 'Meka Workspace');
  return { ...ghost, manifest: { ...ghost.manifest, panel: { position: 'left', html: 'panel.html' } } };
}

it.each(['meka-workspace', 'meka-dev-meka-workspace-bd4f8b50'])('opens %s in the left tabs from the button preceding review', async id => {
  const ghost = boardPlugin(id);
  const instanceId = installedGhostStoragePart(ghost);
  installed.ghosts = [ghost];
  const availability = vi.fn().mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  render(scene(localMeka()));
  const board = await screen.findByRole('button', boardButtonName);
  expect(board.nextElementSibling).toBe(screen.getByRole('button', reviewButtonName));

  fireEvent.click(board);
  const tab = findGlobalTabByInstance(instanceId)!;
  expect(tab.state).toEqual({ instanceId, view: 'panel' });
  expect(getTabGroup(tab.id)).toBe('left');
  await waitFor(() => expect(getActiveGlobalTabId()).toBe(tab.id));
  expect(openMekaReviewDialog).not.toHaveBeenCalled();
});

it('selects the approved release board when both versions exist and reuses its tab', async () => {
  const release = boardPlugin('meka-workspace');
  const local = boardPlugin('meka-dev-meka-workspace-bd4f8b50');
  installed.ghosts = [local, release];
  const instanceId = installedGhostStoragePart(release);
  const existing = addGlobalPluginTab(instanceId, { ghost: release, view: 'panel', groupId: 'right' })!;
  const availability = vi.fn().mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  render(scene(localMeka()));
  fireEvent.click(await screen.findByRole('button', boardButtonName));
  await waitFor(() => expect(getActiveGlobalTabId()).toBe(existing.id));
  expect(getGlobalTabs()).toEqual([existing]);
  expect(getTabGroup(existing.id)).toBe('left');
});

it('keeps shared review available without offering the local board', async () => {
  installed.ghosts = [boardPlugin('meka-workspace')];
  collab.access = { accessMode: 'free', available: true };
  const availability = vi.fn().mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  render(scene(guestSession()));
  await screen.findByRole('button', reviewButtonName);
  expect(screen.queryByRole('button', boardButtonName)).toBeNull();
});

it('hides the shortcut for disabled, unapproved, or panel-less workspace plugins', async () => {
  installed.ghosts = [
    { ...boardPlugin('meka-workspace'), enabled: false },
    { ...boardPlugin('meka-dev-meka-workspace-bd4f8b50'), approval: { state: 'legacy-unapproved' } },
    plugin('meka-dev-meka-workspace-ba123456', 'Workspace without a board'),
  ];
  const availability = vi.fn().mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  render(scene(localMeka()));
  await screen.findByRole('button', reviewButtonName);
  expect(screen.queryByRole('button', boardButtonName)).toBeNull();
});

it.each([
  ['ordinary', ordinarySession], ['Meka', localMeka],
  ['archived', (): Session => ({ ...ordinarySession(), status: 'archived' })],
  ['shared with collaboration off', guestSession],
  ['device mirror', (): Session => ({ ...ordinarySession(), deviceLinkDeviceId: 'linked-device' })],
] as const)(
  'opens standalone diagnostics from the %s session menu when review is unavailable', async (_kind, makeSession) => {
    const session = makeSession();
    collab.access = { accessMode: 'off', available: true };
    const availability = vi.fn().mockResolvedValue({ available: false });
    const diagnose = vi.fn(() => new Promise(() => undefined));
    const cancel = vi.fn().mockResolvedValue({ cancelled: true });
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, diagnose, cancel, onOpenRequested: () => () => {} } });
    render(scene(session));
    const more = screen.getByRole('button', { name: 'ccAgent.sessionHeader.moreActions' });
    fireEvent.keyDown(more, { key: 'Enter' });
    const item = screen.getByRole('menuitem', { name: 'mekaReviewSubmit.diagTitle' });
    await act(async () => { fireEvent.click(item); });
    expect(availability).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'mekaReviewSubmit.diagTitle' }).classList.contains('z-modal-nested')).toBe(false);
    expect(diagnose).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id, deviceId: session.deviceLinkDeviceId,
      requestId: expect.any(String), includeLogs: !session.deviceLinkDeviceId });
  },
);

it.each([
  ['ordinary local folder', (): Session => ({ ...ordinarySession(), workspaceKind: 'project', workingDir: '/project' })],
  ['ordinary chat', ordinarySession],
  ['local Meka', localMeka],
  ['legacy local Meka', (): Session => ({ ...ordinarySession(), mekaRole: 'programmer' })],
  ['PSB workspace', () => ({ ...ordinarySession(), remoteHostId: 'psb:fixture' })],
  ['MCPR project', () => ({ ...ordinarySession(), remoteHostId: 'mcpr:fixture' })],
  ['shared guest', guestSession],
] as const)('opens one native review dialog for %s without any installed plugin', async (_kind, makeSession) => {
  const availability = vi.fn().mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const session: Session = makeSession();
  const deviceId = session.deviceLinkDeviceId;
  const target = { sessionId: session.id, ...(deviceId && { deviceId }) };
  render(scene(session));
  const buttons = await screen.findAllByRole('button', reviewButtonName);
  expect(buttons).toHaveLength(1);
  expect(screen.queryByRole('button', boardButtonName)).toBeNull();
  expect(availability).not.toHaveBeenCalled();
  fireEvent.click(buttons[0]);
  expect(openMekaReviewDialog).toHaveBeenCalledExactlyOnceWith(target);
  expect(screen.getByRole('dialog').textContent).toBe(session.id);
  expect(screen.getByRole('dialog').getAttribute('data-device-id')).toBe(deviceId ?? null);
});


it('keeps the three native entries together before Git and plugin controls', () => {
  installed.ghosts = [boardPlugin('meka-workspace'), plugin('fixture-mr', 'MR'), plugin('fixture-pr', 'PR')];
  vi.stubGlobal('electronAPI', { maker: { onPluginUiState: () => () => {} } });
  render(scene(localMeka()));

  const admin = screen.getByRole('button', adminButtonName);
  const board = screen.getByRole('button', boardButtonName);
  const manual = screen.getByRole('button', reviewButtonName);
  const git = screen.getByText('Git context');
  expect(admin.nextElementSibling).toBe(board);
  expect(board.nextElementSibling).toBe(manual);
  expect(manual.compareDocumentPosition(git)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  for (const name of ['MR', 'PR']) {
    expect(git.compareDocumentPosition(screen.getByRole('button', { name }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  }
});

it('keeps other controls while choosing the three native entries by session state', () => {
  installed.ghosts = [boardPlugin('meka-workspace'), plugin('meka-p4', 'Manual review'), plugin('fixture-tool', 'Other tool')];
  const availability = vi.fn();
  vi.stubGlobal('electronAPI', { maker: { onPluginUiState: () => () => {} },
    mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const ordinary = ordinarySession();
  const view = render(scene(ordinary));
  const entries = () => [adminButtonName, boardButtonName, reviewButtonName]
    .map(name => Boolean(screen.queryByRole('button', name)));
  expect(entries()).toEqual([true, true, true]);
  expect(screen.getByRole('button', { name: 'Manual review' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Other tool' })).toBeTruthy();
  fireEvent.doubleClick(screen.getByText(ordinary.title!));
  expect(entries()).toEqual([false, false, false]);
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(entries()).toEqual([true, true, true]);
  view.rerender(scene(ordinary, true));
  expect(entries()).toEqual([false, false, false]);
  expect(screen.queryByRole('button', { name: 'ccAgent.sessionHeader.moreActions' })).toBeNull();
  view.rerender(scene({ ...ordinary, status: 'archived' }));
  expect(entries()).toEqual([true, true, false]);
  view.rerender(scene({ ...ordinary, remoteHostId: 'mcpr:project' }));
  expect(entries()).toEqual([true, true, true]);
  view.rerender(scene({ ...ordinary, deviceLinkDeviceId: 'linked-device' }));
  expect(entries()).toEqual([false, false, false]);
  expect(availability).not.toHaveBeenCalled();
});

it('keeps the legacy plugin action when the slot has no native open callback', async () => {
  installed.ghosts = [plugin('meka-workspace', 'Workspace review')];
  const invoke = vi.fn(async (_sessionId: string | null, _request: { op: string }) => ({}));
  vi.stubGlobal('electronAPI', { maker: { mcpApps: invoke, onPluginUiState: () => () => {} } });
  render(<PluginUiProvider>
    <PluginUiSlot position="session.header" sessionId="meka" mekaReviewSessionEligible />
  </PluginUiProvider>);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Workspace review' })));
  expect(invoke).toHaveBeenCalledWith('meka', expect.objectContaining({ op: 'plugin-action', id: 'review' }));
  expect(openMekaReviewDialog).not.toHaveBeenCalled();
});

it('keeps one native button when development and released workspace plugins are installed', async () => {
  installed.ghosts = [plugin('meka-dev-meka-workspace-bd4f8b50', 'Workspace review')];
  const invoke = vi.fn(async (_sessionId: string | null, _request: { op: string }) => ({}));
  const availability = vi.fn().mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { maker: { mcpApps: invoke, onPluginUiState: () => () => {} },
    mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const session = localMeka();
  const view = render(scene(session));

  const reviewButtons = () => screen.getAllByRole('button', { name: /Workspace review|手动提交/ });
  await screen.findByRole('button', reviewButtonName);
  expect(reviewButtons()).toHaveLength(1);
  installed.ghosts = [...installed.ghosts, plugin('meka-workspace', 'Workspace review')];
  view.rerender(scene(session));
  expect(reviewButtons()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', reviewButtonName));
  expect(openMekaReviewDialog).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id });
  expect(invoke.mock.calls.filter(([, request]) => request.op === 'plugin-action')).toHaveLength(0);
});

it.each([localMeka, guestSession])('keeps review available in either plan mode', (makeSession) => {
  const session = makeSession();
  const view = render(scene({ ...session, planModeEnabled: true }));
  expect(screen.getByRole('button', reviewButtonName)).toBeTruthy();
  view.rerender(scene({ ...session, permissionMode: 'plan' }));
  expect(screen.getByRole('button', reviewButtonName)).toBeTruthy();
});

it('opens an explicit panel target without a mounted session header', () => {
  let receive: ((payload: { sessionId: string; source: string }) => void) | undefined;
  const unsubscribe = vi.fn();
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { onOpenRequested: (listener: typeof receive) => {
    receive = listener;
    return unsubscribe;
  } } });
  const view = render(<MekaReviewSubmitDialogHost />);
  expect(receive).toBeDefined();
  act(() => receive?.({ sessionId: 'panel-target', source: 'plugin_panel' }));
  expect(screen.getByRole('dialog').textContent).toBe('panel-target');
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

function guestSession(): Session {
  return {
    ...ordinarySession(), id: 'shared-a',
    deviceLinkDeviceId: sharedTaskHostPeer('fixture', 'fixture-device'),
    deviceLinkConnectionStatus: 'connected',
  };
}

it.each(['connected', 'disconnected'] as const)('opens shared review with collaboration off when %s', status => {
  installed.ghosts = [boardPlugin('meka-workspace')];
  collab.access = { accessMode: 'off', available: true };
  const availability = vi.fn();
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const session = { ...guestSession(), deviceLinkConnectionStatus: status };
  render(scene(session));
  expect(screen.queryByRole('button', adminButtonName)).toBeNull();
  expect(screen.queryByRole('button', boardButtonName)).toBeNull();
  fireEvent.click(screen.getByRole('button', reviewButtonName));
  expect(openMekaReviewDialog).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id, deviceId: session.deviceLinkDeviceId });
  expect(availability).not.toHaveBeenCalled();
});
