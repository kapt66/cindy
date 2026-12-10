// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import type { GhostHostUiContribution } from '@cindy/plugin-protocol';

import { PluginUiProvider, PluginUiSlot } from '@/cindy-brain/PluginUiContributions';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { MekaReviewSubmitDialogHost } from '@/features/meka-review/MekaReviewSubmitDialogHost';
import type { Session } from '@/lib/ccAgent.types';
import { declaredSessionHeaderActions, type InstalledGhost } from '../../../../shared/ghost';
import { isMekaWorkspaceGhostId } from '../../../../shared/pluginIdentity';
import { SessionContentHeader } from '../SessionContentHeader';

const installed = vi.hoisted(() => ({ ghosts: [] as InstalledGhost[] }));
const collab = vi.hoisted(() => ({ access: { accessMode: 'off', available: false } }));
const translate = vi.hoisted(() => (key: string) => key);
const openMekaReviewDialog = vi.hoisted(() => vi.fn());
vi.mock('@/cindy-brain/useInstalledGhosts', () => ({ useInstalledGhosts: () => installed.ghosts }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: translate }),
}));
vi.mock('@/features/meka-review/openMekaReviewDialog', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/meka-review/openMekaReviewDialog')>(),
  openMekaReviewDialog,
}));
vi.mock('@/features/meka-review/MekaReviewSubmitDialog', () => ({
  MekaReviewSubmitDialog: ({ open, sessionId }: { open: boolean; sessionId: string | null }) =>
    open ? <div role="dialog">{sessionId}</div> : null,
}));
vi.mock('@/hooks/useCCSessions', () => ({ useCCSessions: () => ({ sessions: [] }) }));
vi.mock('@/hooks/useSessionRunningStatus', () => ({ useSessionRunningStatus: () => ({ runningSessionIds: new Set() }) }));
vi.mock('@/hooks/useProjectPickerOptions', () => ({ useProjectPickerOptions: () => [] }));
vi.mock('@/features/scheduler/lib/scheduleSessionBinding', () => ({
  useSessionBoundSchedules: () => [],
  useActiveFollowUpSessions: () => new Set(),
}));
vi.mock('../hooks/useProjectInfo', () => ({ useAllProjectInfo: () => ({ local: undefined, remote: undefined }) }));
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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  openMekaReviewDialog.mockClear();
  installed.ghosts = [];
  collab.access = { accessMode: 'off', available: false };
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
</ConfirmDialogProvider></MemoryRouter>;

it('opens the native review dialog synchronously from active writable local Meka and PSB headers', () => {
  installed.ghosts = [plugin('meka-workspace', 'Workspace review'), plugin('meka-p4', 'Manual review'), plugin('fixture-tool', 'Other tool')];
  const invoke = vi.fn(async (_sessionId: string | null, _request: { op: string }) => ({}));
  vi.stubGlobal('electronAPI', { maker: { mcpApps: invoke, onPluginUiState: () => () => {} } });
  const ordinary = ordinarySession();
  const meka = { ...ordinary, id: 'meka', mekaProjectId: 'fixture-project', mekaRoleId: 'fixture-role' };
  const legacy: Session = { ...ordinary, id: 'legacy', mekaRole: 'programmer' };
  const view = render(scene(ordinary));
  const review = () => screen.queryByRole('button', { name: 'Workspace review' });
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
  view.rerender(scene({ ...meka, deviceLinkDeviceId: sharedTaskHostPeer('fixture', 'fixture-device') }));
  expect(review()).toBeNull();
  otherControls();

  for (const eligible of [meka, { ...ordinary, id: 'psb-session', remoteHostId: 'psb:fixture' }, legacy]) {
    view.rerender(scene(eligible));
    otherControls();
    fireEvent.click(screen.getByRole('button', { name: 'Workspace review' }));
    expect(openMekaReviewDialog).toHaveBeenLastCalledWith({ sessionId: eligible.id });
  }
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

it('intercepts the development workspace review immediately and deduplicates it with the released plugin', () => {
  installed.ghosts = [plugin('meka-dev-meka-workspace-bd4f8b50', 'Workspace review')];
  const invoke = vi.fn(async (_sessionId: string | null, _request: { op: string }) => ({}));
  vi.stubGlobal('electronAPI', { maker: { mcpApps: invoke, onPluginUiState: () => () => {} } });
  const session = { ...ordinarySession(), mekaProjectId: 'fixture-project', mekaRoleId: 'fixture-role' };
  const view = render(scene(session));

  fireEvent.click(screen.getByRole('button', { name: 'Workspace review' }));
  expect(openMekaReviewDialog).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id });
  expect(invoke.mock.calls.filter(([, request]) => request.op === 'plugin-action')).toHaveLength(0);
  installed.ghosts = [...installed.ghosts, plugin('meka-workspace', 'Workspace review')];
  view.rerender(scene(session));
  expect(screen.getAllByRole('button', { name: 'Workspace review' })).toHaveLength(1);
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
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability } });
  const view = render(scene(session));
  expect(availability).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'mekaReviewSubmit.title' })).toBeNull();
  collab.access = { accessMode: 'exclusive', available: true };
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
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability } });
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
