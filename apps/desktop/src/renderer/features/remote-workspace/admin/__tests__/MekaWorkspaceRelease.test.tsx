// @vitest-environment jsdom

/**
 * 测试价值
 * - 真实页头、确认和共享任务：检查写回执、进度、确认、作用域及恢复控件。
 * - 退化输入：取消、200、202、残留、未知、权限代次改变和半途隐藏。
 * - tier：unit（jsdom，宿主回执用 Promise 控时，无真实等待）。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import i18n, { i18nReady } from '@/i18n';
import { toast } from '@/lib/toast';
import type {
  MekaWorkspaceReleaseResource, MekaWorkspaceReleaseRun, ReadMekaWorkspaceReleaseResult,
  ReleaseMekaWorkspaceWithTeardownResult,
} from '../../../../../shared/meka-workspace-release';
import type { PsbWorkspaceAdminContext } from '../../../../../shared/psb-workspace-admin';
import { RemoteWorkspaceAdminActions } from '../RemoteWorkspaceAdminActions';

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const expected = { personId: 'person-a', occupiedAt: 123 };
const occupancy = { ...expected, isMine: true, canRelease: true, name: 'Occupant' };
const vacant = { personId: null, occupiedAt: null, isMine: false, canRelease: false, name: '' };
const resource: MekaWorkspaceReleaseResource = {
  kind: 'desktop-session', kindZh: 'private-debug-text', state: 'unknown', count: 1, reasonZh: 'private-debug-text',
};
const context: PsbWorkspaceAdminContext = {
  workspaceId: 'workspace-a', directoryName: 'workspace-a', title: 'Example', templateTitle: null,
  clientName: 'PC', clientOnline: true, state: 'ready', desktopSession: 'running', reasonCode: null,
  lastErrorZh: null, source: 'last-used', viewerSessionId: null, stale: false,
  occupancy: {
    occupied: true, byMe: true, personName: 'Occupant',
    mekaTransferSnapshot: { expectedPersonId: expected.personId, expectedOccupiedAt: expected.occupiedAt },
  },
};

const snapshot = {
  kind: 'ready', workspaceId: 'workspace-a', occupancy, release: null, residuals: [],
  canRetry: false, confirmationId: 'confirm-a',
} as const;

const pending = {
  kind: 'accepted', workspaceId: 'workspace-a', releaseId: 'run-a', mode: 'release', attached: false,
  resources: [{ ...resource, state: 'pending' }],
} as const;
const originalOwner = getDataOwnerGeneration();

function run(state: MekaWorkspaceReleaseRun['state']): MekaWorkspaceReleaseRun {
  return {
    workspaceId: 'workspace-a', releaseId: 'run-a', mode: 'release', state,
    phase: 'P4', phaseZh: 'Verify', startedAt: 1, heartbeatAt: 2, elapsedMs: 1,
    finishedAt: state === 'running' ? null : 3, resources: [resource],
    residualCount: state === 'succeeded-with-residuals' ? 1 : 0,
    actorName: 'Occupant', clientOnline: true, errorZh: null,
  };
}

async function fixture(options: { supported?: boolean } = {}) {
  await i18nReady;
  const read = vi.fn().mockResolvedValue(snapshot);
  const write = vi.fn();
  const legacy = vi.fn();
  const occupy = vi.fn();
  const openWeb = vi.fn();
  const onChanged = vi.fn();
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminContext: vi.fn(), onAdminContextChanged: vi.fn(), adminStreamStart: vi.fn(),
    adminStreamStop: vi.fn(), adminStreamStatus: vi.fn(), onAdminStreamEvent: vi.fn(),
    occupyWorkspace: occupy, releaseWorkspace: legacy, openWebWorkspace: openWeb,
    ...(options.supported === false ? {} : {
      readMekaWorkspaceRelease: read, releaseMekaWorkspaceWithTeardown: write,
    }),
  } });
  const component = (value: PsbWorkspaceAdminContext, visible = true) => (
    <ConfirmDialogProvider>
      <RemoteWorkspaceAdminActions context={value} visible={visible} onChanged={onChanged} />
    </ConfirmDialogProvider>
  );
  const result = render(component(context));
  return { read, write, legacy, occupy, openWeb, onChanged,
    change: (value: PsbWorkspaceAdminContext, visible = true) => result.rerender(component(value, visible)) };
}

function button(key: string, root = document.body) {
  return within(root).getByRole('button', { name: i18n.t(key) });
}

async function confirmRelease() {
  fireEvent.click(button('remoteWorkspace.admin.actionRelease'));
  return screen.findByRole('alertdialog');
}

afterEach(() => {
  cleanup();
  setDataOwnerGeneration(originalOwner.dataOwnerId, originalOwner.generation);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('names losses, cancels without writing, and only after the opened task receives a settled reply refreshes and auto-closes', async () => {
  const { read, write, legacy, onChanged } = await fixture();
  const receipt = Promise.withResolvers<ReleaseMekaWorkspaceWithTeardownResult>();
  write.mockImplementation(() => {
    expect(screen.getByRole('dialog')).toBeTruthy();
    return receipt.promise;
  });
  const confirmation = await confirmRelease();
  expect(within(confirmation).getByText(i18n.t('mekaWorkspaceRelease.loss.desktop-session'))).toBeTruthy();
  expect(within(confirmation).getByText(i18n.t('mekaWorkspaceRelease.loss.share'))).toBeTruthy();
  expect(read).toHaveBeenCalledExactlyOnceWith({ workspaceId: context.workspaceId });
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(button('commonUi.confirmDialog.cancel', confirmation));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', await confirmRelease()));
  const execution = await screen.findByRole('dialog');
  await within(execution).findByText(i18n.t('mekaWorkspaceRelease.running'));
  expect(onChanged).not.toHaveBeenCalled();
  expect(write).toHaveBeenCalledExactlyOnceWith({ workspaceId: context.workspaceId, expected, confirmationId: 'confirm-a' });
  await act(async () => receipt.resolve({
    kind: 'settled', workspaceId: context.workspaceId, occupancy: vacant, release: null, residuals: [],
  }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(legacy).not.toHaveBeenCalled();
});

it('observes the exact accepted release, closes without cancelling, and reopens the same release before a scoped residual retry', async () => {
  const { read, write, change, onChanged } = await fixture();
  const accepted = Promise.withResolvers<ReleaseMekaWorkspaceWithTeardownResult>();
  const watched = Promise.withResolvers<ReadMekaWorkspaceReleaseResult>();
  write.mockReturnValueOnce(accepted.promise).mockResolvedValueOnce({ kind: 'rejected', reason: { code: 'CLIENT_OFFLINE' } });
  read.mockResolvedValueOnce(snapshot).mockReturnValueOnce(watched.promise);
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', await confirmRelease()));
  const execution = await screen.findByRole('dialog');
  expect((button('mekaWorkspaceExecution.terminate', execution) as HTMLButtonElement).disabled).toBe(true);
  expect(within(execution).getByText(i18n.t('mekaWorkspaceRelease.running'))).toBeTruthy();
  expect(within(execution).queryByText(i18n.t('mekaWorkspaceRelease.finished'))).toBeNull();
  expect(onChanged).not.toHaveBeenCalled();
  fireEvent.click(button('mekaWorkspaceExecution.close', execution));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await act(async () => accepted.resolve(pending));
  expect(read).toHaveBeenLastCalledWith({ workspaceId: context.workspaceId, expectedReleaseId: 'run-a' });
  expect(screen.queryByRole('dialog')).toBeNull();
  const residual = { ...snapshot, occupancy: vacant, release: run('succeeded-with-residuals'),
    residuals: [resource], canRetry: true, confirmationId: 'confirm-b' };
  read.mockResolvedValueOnce(residual);
  const reopen = button('mekaWorkspaceRelease.progress') as HTMLButtonElement;
  expect(reopen.disabled).toBe(false);
  expect(reopen.getAttribute('aria-busy')).toBe('true');
  fireEvent.click(reopen);
  expect(await screen.findByRole('dialog')).toBeTruthy();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
  await act(async () => watched.resolve(residual));
  const terminal = await screen.findByText(i18n.t('mekaWorkspaceRelease.partial'));
  expect(terminal).toBeTruthy();
  expect(screen.getByText(i18n.t('mekaWorkspaceRelease.resourceState.unknown'))).toBeTruthy();
  expect(screen.queryByText('private-debug-text')).toBeNull();
  expect(read.mock.calls.slice(1)).toEqual([
    [{ workspaceId: context.workspaceId, expectedReleaseId: 'run-a' }],
  ]);
  expect(write).toHaveBeenCalledTimes(1);
  change({ ...context, clientOnline: false, occupancy: { occupied: false, byMe: false, personName: '' } });
  fireEvent.click(button('mekaWorkspaceRelease.retry'));
  const retry = await screen.findByRole('alertdialog');
  expect(within(retry).getByText(i18n.t('mekaWorkspaceRelease.offlineWarning'))).toBeTruthy();
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', retry));
  await screen.findByText(i18n.t('remoteWorkspace.error.clientOffline'));
  expect(write).toHaveBeenLastCalledWith({ workspaceId: context.workspaceId,
    expected: { personId: null, occupiedAt: null }, confirmationId: 'confirm-b' });
});

it('pauses reads on a hidden tab and resumes the same run without another release request', async () => {
  const { read, write, change } = await fixture();
  const hiddenReply = Promise.withResolvers<ReadMekaWorkspaceReleaseResult>();
  const terminal = Promise.withResolvers<ReadMekaWorkspaceReleaseResult>();
  write.mockResolvedValue(pending);
  read.mockResolvedValueOnce(snapshot).mockReturnValueOnce(hiddenReply.promise).mockReturnValueOnce(terminal.promise);
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', await confirmRelease()));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  change(context, false);
  await act(async () => hiddenReply.resolve({ ...snapshot, release: run('running') }));
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('dialog')).toBeNull();
  change(context);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(read.mock.calls.slice(1)).toEqual(Array(2).fill([{
    workspaceId: context.workspaceId, expectedReleaseId: 'run-a',
  }]));
  expect(write).toHaveBeenCalledTimes(1);
  await act(async () => terminal.resolve({
    ...snapshot, occupancy: vacant, release: { ...run('succeeded'), resources: [] },
  }));
});

it('resumes a failed read only on request and never turns the refresh into a write', async () => {
  const { read, write } = await fixture();
  const followup = Promise.withResolvers<ReadMekaWorkspaceReleaseResult>();
  write.mockResolvedValue(pending);
  read.mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error('private debug'))
    .mockReturnValueOnce(followup.promise);
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', await confirmRelease()));
  await screen.findByText(i18n.t('mekaWorkspaceRelease.observationPaused'));
  const refresh = button('remoteWorkspace.dialog.refresh');
  act(() => { fireEvent.click(refresh); fireEvent.click(refresh); });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(read).toHaveBeenLastCalledWith({ workspaceId: context.workspaceId, expectedReleaseId: 'run-a' });
  expect(write).toHaveBeenCalledTimes(1);
  await act(async () => followup.resolve({ ...snapshot, release: { ...run('running'), releaseId: 'other' } }));
  await screen.findByText(i18n.t('mekaWorkspaceRelease.changed'));
  expect(screen.queryByRole('button', { name: i18n.t('mekaWorkspaceRelease.retry') })).toBeNull();
});

it('drops late replies across account changes and leaves unknown results open without a replay option', async () => {
  const { write, read, legacy, onChanged } = await fixture();
  const oldReceipt = Promise.withResolvers<ReleaseMekaWorkspaceWithTeardownResult>();
  write.mockReturnValueOnce(oldReceipt.promise).mockRejectedValueOnce(new Error('private failure'));
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', await confirmRelease()));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  act(() => setDataOwnerGeneration('meka-release-test-next-owner'));
  await act(async () => oldReceipt.resolve(pending));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  expect(onChanged).not.toHaveBeenCalled();
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', await confirmRelease()));
  const failure = await screen.findByText(i18n.t('mekaWorkspaceRelease.unknown'));
  expect(failure).toBeTruthy();
  expect(screen.queryByRole('button', { name: i18n.t('mekaWorkspaceRelease.retry') })).toBeNull();
  expect(screen.queryByText('private failure')).toBeNull();
  expect(write).toHaveBeenCalledTimes(2);
  expect(legacy).not.toHaveBeenCalled();
});

it('does not write if the observed occupancy changes while confirmation is open', async () => {
  const { change, write, onChanged } = await fixture();
  const confirmation = await confirmRelease();
  change({ ...context, occupancy: { ...context.occupancy,
    mekaTransferSnapshot: { expectedPersonId: expected.personId, expectedOccupiedAt: 456 } } });
  await act(async () => fireEvent.click(button('mekaWorkspaceRelease.confirmAction', confirmation)));
  expect(write).not.toHaveBeenCalled();
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledWith(i18n.t('mekaWorkspaceRelease.changed'));
});

it('says why an old bridge cannot release, without invoking the old write', async () => {
  const { legacy, read } = await fixture({ supported: false });
  fireEvent.click(button('remoteWorkspace.admin.actionRelease'));
  expect(toast.error).toHaveBeenCalledWith(i18n.t('mekaWorkspaceRelease.desktopUnsupported'));
  expect(legacy).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it('shows typed blocked resources rather than a generic toast or raw diagnostics', async () => {
  const { write } = await fixture();
  write.mockResolvedValue({ kind: 'rejected', reason: {
    code: 'RELEASE_BLOCKED', resources: [resource], phase: 'P4', releaseId: 'run-a', reasonZh: 'private-debug-text',
  } });
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', await confirmRelease()));
  const execution = await screen.findByRole('dialog');
  expect(await within(execution).findByText(i18n.t('mekaWorkspaceRelease.blocked'))).toBeTruthy();
  expect(within(execution).queryByText('private-debug-text')).toBeNull();
  expect(within(execution).queryByRole('button', { name: i18n.t('mekaWorkspaceRelease.retry') })).toBeNull();
  expect(toast.error).not.toHaveBeenCalled();
});
