// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { readSharedTaskMekaReviewRequest, SHARED_TASK_MEKA_REVIEW_OP, sharedTaskHostPeer } from '@cindy/device-link';
import type { GhostHostUiContribution } from '@cindy/plugin-protocol';

import { PluginUiProvider } from '@/cindy-brain/PluginUiContributions';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import { createSharedMekaReview } from '../../../../main/mcp-apps/sharedMekaReview';
import { declaredSessionHeaderActions, type InstalledGhost } from '../../../../shared/ghost';
import { SessionContentHeader } from '../SessionContentHeader';

const installed = vi.hoisted(() => ({ ghosts: [] as InstalledGhost[] }));
const collab = vi.hoisted(() => ({ access: { accessMode: 'off', available: false } }));
vi.mock('@/cindy-brain/useInstalledGhosts', () => ({ useInstalledGhosts: () => installed.ghosts }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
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
  collab.access = { accessMode: 'off', available: false };
  setDataOwnerGeneration(null);
});

function plugin(id: string, title: string): InstalledGhost {
  const contribution = {
    id: 'review', title, position: 'session.header', kind: 'button', tool: 'run',
    contexts: ['local', 'psb-remote', 'shared-guest'],
  } satisfies GhostHostUiContribution;
  const manifest = {
    schemaVersion: 3, id, name: title, kind: 'chip', entry: 'main.js', version: '1',
    tools: [{ name: 'run', description: 'Review' }],
    mcpApps: { ui: { resources: [], tools: { run: { visibility: ['app'] } } },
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

it('uses only active writable local Meka sessions for the review control and sends the current session ID', async () => {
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
  view.rerender(scene({ ...ordinary, remoteHostId: 'psb:ordinary' }));
  expect(review()).toBeNull();
  view.rerender(scene({ ...meka, remoteHostId: 'psb:fixture' }));
  expect(review()).toBeNull();
  otherControls();
  view.rerender(scene({ ...meka, deviceLinkDeviceId: sharedTaskHostPeer('fixture', 'fixture-device') }));
  expect(review()).toBeNull();
  otherControls();

  const actions = () => invoke.mock.calls.filter(([, request]) => request.op === 'plugin-action');
  expect(actions()).toHaveLength(0);
  view.rerender(scene(meka));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Workspace review' })));
  view.rerender(scene({ ...meka, status: 'archived' }));
  expect(review()).toBeNull();
  view.rerender(scene(legacy));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Workspace review' })));
  expect(actions()).toEqual([
    ['meka', expect.objectContaining({ instanceId: 'meka-workspace', id: 'review' })],
    ['legacy', expect.objectContaining({ instanceId: 'meka-workspace', id: 'review' })],
  ]);
});

function guestSession(): Session {
  return {
    ...ordinarySession(), id: 'shared-a',
    deviceLinkDeviceId: sharedTaskHostPeer('fixture', 'fixture-device'),
    deviceLinkConnectionStatus: 'connected',
  };
}

it('uses the host form and its single-use token without installing the plugin on the guest', async () => {
  installed.ghosts = [plugin('meka-p4', 'Manual review')];
  setDataOwnerGeneration('guest-account', 100);
  const session = guestSession();
  let authorized = false;
  const execute = vi.fn(async () => 'run-fixture');
  const registryEntry = {};
  const host = createSharedMekaReview({
    read: async (sessionId, current) => current() ? {
      sessionId, instanceId: 'host-plugin-instance', approvalRevision: 'host-approval', title: 'Host review',
      sessionRevision: 'host-row', instance: registryEntry,
    } : null,
    execute,
  });
  const invoke = vi.fn(async (sessionId: string, input: Record<string, unknown>) => {
    if (input.op !== SHARED_TASK_MEKA_REVIEW_OP) return {};
    const { deviceId, ...raw } = input;
    expect(deviceId).toBe(session.deviceLinkDeviceId);
    const request = readSharedTaskMekaReviewRequest(raw);
    if (!request) throw new Error('Invalid review request');
    return host({ peer: 'guest-peer', sessionId, sharedTaskId: 'fixture', memberId: 'guest-member',
      accountId: 'guest-account', isCurrent: () => authorized }, request);
  });
  vi.stubGlobal('electronAPI', { maker: { mcpApps: invoke, onPluginUiState: () => () => {} } });
  collab.access = { accessMode: 'exclusive', available: true };
  const view = render(scene(session));
  const button = () => screen.queryByRole('button', { name: 'Host review' });
  const requests = (action: string) => invoke.mock.calls.filter(([, packet]) => packet.action === action);
  expect(button()).toBeNull();
  collab.access = { accessMode: 'free', available: true };
  view.rerender(scene(session, true));
  expect(requests('availability')).toHaveLength(0);
  await act(async () => view.rerender(scene(session)));
  expect(button()).toBeNull();
  authorized = true;
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(button()).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Manual review' })).toBeTruthy();
  await act(async () => fireEvent.click(button()!));
  expect(screen.getByRole('alertdialog', { name: 'Host review' })).toBeTruthy();
  expect((screen.getByLabelText('JiraKey') as HTMLInputElement).maxLength).toBe(64);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'commonUi.confirmDialog.cancel' })));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(requests('submit')).toHaveLength(0);
  await act(async () => fireEvent.click(button()!));
  fireEvent.change(screen.getByLabelText('JiraKey'), { target: { value: 'fixture-123' } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '发起提审' })));
  expect(requests('submit')).toEqual([[session.id, expect.objectContaining({
    op: SHARED_TASK_MEKA_REVIEW_OP, deviceId: session.deviceLinkDeviceId,
    token: expect.stringMatching(/^[a-f0-9]{64}$/u), jiraKey: 'FIXTURE-123',
  })]]);
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ instanceId: 'host-plugin-instance' }),
    'FIXTURE-123', expect.objectContaining({ memberId: 'guest-member' }), expect.any(Function), expect.any(AbortSignal),
  );
  expect(screen.getByText('run-fixture')).toBeTruthy();
});

it('discards stale host responses when the task, mode, permission, connection or account changes', async () => {
  installed.ghosts = [];
  setDataOwnerGeneration('guest-account', 200);
  collab.access = { accessMode: 'free', available: true };
  const session = guestSession();
  let available = true;
  let finish: ((value: unknown) => void) | undefined;
  let deferredAction = '';
  const details = { token: 'a'.repeat(64), form: { title: 'Host form', submitText: 'Start review', label: 'Issue key', maxLength: 32 } };
  const invoke = vi.fn(async (_sessionId: string, packet: { action?: string }) => {
    if (packet.action === deferredAction) return new Promise(resolve => { finish = resolve; });
    if (packet.action === 'availability') return { available, ...(available && { title: 'Host review' }) };
    if (packet.action === 'open') return details;
    return { registered: true, runId: 'run-current' };
  });
  vi.stubGlobal('electronAPI', { maker: { mcpApps: invoke } });
  const view = render(scene(session));
  const button = () => screen.queryByRole('button', { name: 'Host review' });
  await screen.findByRole('button', { name: 'Host review' });
  deferredAction = 'open';
  fireEvent.click(button()!);
  view.rerender(scene({ ...session, id: 'shared-b' }));
  await act(async () => finish?.(details));
  expect(screen.queryByRole('alertdialog')).toBeNull();

  const open = async () => {
    deferredAction = '';
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Host review' })));
    expect(screen.getByRole('alertdialog', { name: 'Host form' })).toBeTruthy();
  };
  await open();
  collab.access = { accessMode: 'exclusive', available: true };
  view.rerender(scene(session));
  expect(button()).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  collab.access = { accessMode: 'free', available: true };
  await act(async () => view.rerender(scene(session)));
  await open();
  available = false;
  await act(async () => window.dispatchEvent(new Event('cindy:shared-task-membership-changed')));
  expect(button()).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  available = true;
  await act(async () => window.dispatchEvent(new Event('focus')));
  await open();
  view.rerender(scene({ ...session, deviceLinkConnectionStatus: 'disconnected' }));
  expect(button()).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await act(async () => view.rerender(scene(session)));
  await open();
  deferredAction = 'submit';
  fireEvent.change(screen.getByLabelText('Issue key'), { target: { value: 'FIXTURE-124' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start review' }));
  await act(async () => {
    setDataOwnerGeneration('another-guest', 201);
    finish?.({ registered: true, runId: 'run-stale' });
  });
  expect(screen.queryByText('run-stale')).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
});
