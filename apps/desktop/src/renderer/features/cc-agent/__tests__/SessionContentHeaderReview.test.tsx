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
const translate = vi.hoisted(() => (key: string) => key);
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
vi.mock('../hooks/useProjectInfo', () => ({ useAllProjectInfo: () => ({ local: undefined, remote: new Map() }) }));
vi.mock('../hooks/useSessionLifecycleActions', () => ({ useSessionLifecycleActions: () => ({}) }));
vi.mock('../hooks/useMarkSessionsRead', () => ({ useMarkSessionsRead: () => vi.fn() }));
vi.mock('../useMekaSessionScope', () => ({ useMekaSessionScope: () => null, buildMekaRoleEditorRoute: () => '/role' }));
vi.mock('../SessionDeviceIndicator', () => ({ SessionDeviceIndicator: () => null }));
vi.mock('../GitContextBadge', () => ({ GitContextBadge: () => null }));
vi.mock('@/features/remote-workspace/admin/RemoteWorkspaceAdminButton', () => ({ RemoteWorkspaceAdminButton: () => null }));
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
const reviewButtonName = { name: 'mekaReviewSubmit.title' };
const boardButtonName = { name: 'mekaReviewSubmit.reviewBoard' };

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

it.each([['Meka', localMeka], ['shared guest', guestSession]] as const)(
  'opens standalone diagnostics from the %s session menu when review is unavailable', async (_kind, makeSession) => {
    const session = makeSession();
    collab.access = { accessMode: 'exclusive', available: true };
    const availability = vi.fn().mockResolvedValue({ available: false });
    const diagnose = vi.fn(() => new Promise(() => undefined));
    const cancel = vi.fn().mockResolvedValue({ cancelled: true });
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, diagnose, cancel, onOpenRequested: () => () => {} } });
    render(scene(session));
    const more = screen.getByRole('button', { name: 'ccAgent.sessionHeader.moreActions' });
    fireEvent.keyDown(more, { key: 'Enter' });
    const item = screen.getByRole('menuitem', { name: 'mekaReviewSubmit.diagTitle' });
    await act(async () => { fireEvent.click(item); });
    expect(screen.queryByRole('button', reviewButtonName)).toBeNull();
    expect(screen.getByRole('dialog', { name: 'mekaReviewSubmit.diagTitle' }).classList.contains('z-modal-nested')).toBe(false);
    expect(diagnose).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id, deviceId: session.deviceLinkDeviceId,
      requestId: expect.any(String), includeLogs: !session.deviceLinkDeviceId });
  },
);

it('hides review diagnostics in the menu when the shared session is off', () => {
  collab.access = { accessMode: 'off', available: true };
  render(scene(guestSession()));
  fireEvent.keyDown(screen.getByRole('button', { name: 'ccAgent.sessionHeader.moreActions' }), { key: 'Enter' });
  expect(screen.getByRole('menu')).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'mekaReviewSubmit.diagTitle' })).toBeNull();
});

it.each([
  ['local Meka', localMeka],
  ['legacy local Meka', (): Session => ({ ...ordinarySession(), mekaRole: 'programmer' })],
  ['PSB workspace', () => ({ ...ordinarySession(), remoteHostId: 'psb:fixture' })],
  ['MCPR project', () => ({ ...ordinarySession(), remoteHostId: 'mcpr:fixture' })],
  ['shared guest', guestSession],
] as const)('opens one native review dialog for a %s session without any installed plugin', async (_kind, makeSession) => {
  const availability = vi.fn().mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const session: Session = makeSession();
  const deviceId = session.deviceLinkDeviceId;
  const target = { sessionId: session.id, ...(deviceId && { deviceId }) };
  render(scene(session));
  const buttons = await screen.findAllByRole('button', reviewButtonName);
  expect(buttons).toHaveLength(1);
  expect(screen.queryByRole('button', boardButtonName)).toBeNull();
  expect(availability).toHaveBeenCalledExactlyOnceWith(target);
  fireEvent.click(buttons[0]);
  expect(openMekaReviewDialog).toHaveBeenCalledExactlyOnceWith(target);
  expect(screen.getByRole('dialog').textContent).toBe(session.id);
  expect(screen.getByRole('dialog').getAttribute('data-device-id')).toBe(deviceId ?? null);
});

it('leaves unrelated controls available for ineligible sessions and skips the review availability request', () => {
  installed.ghosts = [plugin('meka-workspace', 'Workspace review'), plugin('meka-p4', 'Manual review'), plugin('fixture-tool', 'Other tool')];
  const invoke = vi.fn(async (_sessionId: string | null, _request: { op: string }) => ({}));
  const availability = vi.fn().mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { maker: { mcpApps: invoke, onPluginUiState: () => () => {} },
    mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const ordinary = ordinarySession();
  const meka = localMeka();
  const view = render(scene(ordinary));
  const review = () => screen.queryByRole('button', { name: /Workspace review|mekaReviewSubmit.title/ });
  const otherControls = () => {
    expect(screen.getByRole('button', { name: 'Manual review' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Other tool' })).toBeTruthy();
  };
  expect(review()).toBeNull();
  otherControls();
  view.rerender(scene(meka, true));
  expect(review()).toBeNull();
  otherControls();
  view.rerender(scene({ ...meka, status: 'archived' }));
  expect(review()).toBeNull();
  otherControls();
  view.rerender(scene({ ...meka, status: 'deleted' }));
  expect(review()).toBeNull();
  view.rerender(scene({ ...ordinary, remoteHostId: 'psb:   ' }));
  expect(review()).toBeNull();
  view.rerender(scene({ ...meka, remoteHostId: 'ssh:fixture' }));
  expect(review()).toBeNull();
  view.rerender(scene({ ...meka, deviceLinkDeviceId: 'linked-device' }));
  expect(review()).toBeNull();
  expect(availability).not.toHaveBeenCalled();
  expect(invoke.mock.calls.filter(([, request]) => request.op === 'plugin-action')).toHaveLength(0);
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

  const reviewButtons = () => screen.getAllByRole('button', { name: /Workspace review|mekaReviewSubmit.title/ });
  await screen.findByRole('button', reviewButtonName);
  expect(reviewButtons()).toHaveLength(1);
  installed.ghosts = [...installed.ghosts, plugin('meka-workspace', 'Workspace review')];
  view.rerender(scene(session));
  expect(reviewButtons()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', reviewButtonName));
  expect(openMekaReviewDialog).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id });
  expect(invoke.mock.calls.filter(([, request]) => request.op === 'plugin-action')).toHaveLength(0);
});

it.each([localMeka, guestSession])('hides review throughout either plan mode encoding and rechecks on exit', async (makeSession) => {
  installed.ghosts = [plugin('meka-workspace', 'Workspace review')];
  const availability = vi.fn().mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const session = makeSession();
  const view = render(scene(session));
  await screen.findByRole('button', reviewButtonName);
  view.rerender(scene({ ...session, planModeEnabled: true }));
  expect(screen.queryByRole('button', { name: /Workspace review|mekaReviewSubmit.title/ })).toBeNull();
  view.rerender(scene({ ...session, permissionMode: 'plan' }));
  expect(screen.queryByRole('button', { name: /Workspace review|mekaReviewSubmit.title/ })).toBeNull();
  expect(availability).toHaveBeenCalledTimes(1);
  view.rerender(scene(session));
  await screen.findByRole('button', reviewButtonName);
  expect(availability).toHaveBeenCalledTimes(2);
});

it('rechecks local availability after login, workspace, Meka binding, host and session changes', async () => {
  setDataOwnerGeneration(null);
  const availability = vi.fn().mockResolvedValueOnce({ available: false }).mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const session = localMeka();
  const view = render(scene(session));
  expect(availability).not.toHaveBeenCalled();
  await act(async () => setDataOwnerGeneration('review-account'));
  expect(availability).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id });
  expect(screen.queryByRole('button', reviewButtonName)).toBeNull();

  const workspace = { ...session, workingDir: '/fixture/workspace' };
  await act(async () => view.rerender(scene(workspace)));
  expect(availability).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', reviewButtonName)).toBeTruthy();
  const rebound = { ...workspace, mekaProjectId: 'other-project' };
  await act(async () => view.rerender(scene(rebound)));
  expect(availability).toHaveBeenCalledTimes(3);
  const roleChanged: Session = { ...rebound, mekaRole: 'programmer' };
  await act(async () => view.rerender(scene(roleChanged)));
  expect(availability).toHaveBeenCalledTimes(4);
  const remote = { ...roleChanged, remoteHostId: 'mcpr:project' };
  await act(async () => view.rerender(scene(remote)));
  expect(availability).toHaveBeenCalledTimes(5);
  await act(async () => view.rerender(scene({ ...remote, id: 'other-session' })));
  expect(availability).toHaveBeenCalledTimes(6);
  expect(availability).toHaveBeenLastCalledWith({ sessionId: 'other-session' });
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

it('rechecks guest review availability as soon as collaboration switches to free and opens the native dialog', async () => {
  setDataOwnerGeneration('guest-account', 100);
  const session = guestSession();
  const availability = vi.fn().mockResolvedValueOnce({ available: false })
    .mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const view = render(scene(session));
  expect(availability).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'mekaReviewSubmit.title' })).toBeNull();
  collab.access = { accessMode: 'off', available: true };
  view.rerender(scene(session));
  expect(availability).toHaveBeenCalledTimes(1);
  view.rerender(scene(session, true));
  collab.access = { accessMode: 'free', available: false };
  view.rerender(scene(session, true));
  expect(availability).toHaveBeenCalledTimes(1);
  view.rerender(scene(session));
  expect(availability).toHaveBeenCalledTimes(2);
  const target = { sessionId: session.id, deviceId: session.deviceLinkDeviceId };
  expect(availability).toHaveBeenLastCalledWith(target);
  const button = await screen.findByRole('button', { name: 'mekaReviewSubmit.title' });
  fireEvent.click(button);
  expect(openMekaReviewDialog).toHaveBeenCalledExactlyOnceWith(target);
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('refreshes a temporarily unavailable guest review and ignores late results on a mode change', async () => {
  setDataOwnerGeneration('guest-account', 200);
  collab.access = { accessMode: 'free', available: true };
  const session = guestSession();
  const availability = vi.fn().mockRejectedValueOnce(new Error('Link temporarily unavailable'))
    .mockResolvedValueOnce({ available: true });
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability, onOpenRequested: () => () => {} } });
  const view = render(scene(session));
  expect(screen.queryByRole('button', { name: 'mekaReviewSubmit.title' })).toBeNull();
  await act(async () => window.dispatchEvent(new Event('cindy:shared-task-membership-changed')));
  expect(screen.getByRole('button', { name: 'mekaReviewSubmit.title' })).toBeTruthy();

  let complete: ((result: { available: boolean }) => void) | undefined;
  availability.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  act(() => window.dispatchEvent(new Event('focus')));
  expect(complete).toBeDefined();
  collab.access = { accessMode: 'exclusive', available: true };
  view.rerender(scene(session));
  await act(async () => complete?.({ available: true }));
  expect(screen.queryByRole('button', { name: 'mekaReviewSubmit.title' })).toBeNull();
});

it('recovers guest review immediately when the scoped relay connects before the main relay', async () => {
  type LinkState = { status: 'connecting' | 'online'; sharedTaskRelayOnline?: boolean };
  let receive: ((state: LinkState) => void) | undefined;
  const unsubscribe = vi.fn();
  const availability = vi.fn().mockResolvedValueOnce({ available: false }).mockResolvedValue({ available: true });
  vi.stubGlobal('electronAPI', {
    mekaReviewSubmit: { availability, onOpenRequested: () => () => {} },
    deviceLink: { onStatusChanged: (listener: typeof receive) => { receive = listener; return unsubscribe; } },
  });
  const view = render(scene(guestSession()));
  expect(receive).toBeDefined();
  await act(async () => receive?.({ status: 'connecting', sharedTaskRelayOnline: true }));
  expect(availability).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', reviewButtonName)).toBeTruthy();
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});
