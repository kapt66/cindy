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
  MekaWorkspaceReleaseResource,
} from '../../../../../shared/meka-workspace-release';
import type { PsbWorkspaceAdminContext } from '../../../../../shared/psb-workspace-admin';
import { MekaRemoteTaskProvider } from '../../operations/MekaRemoteTaskProvider';
import { createMekaRemoteTaskFixture, mekaTaskRecord } from '../../operations/__tests__/mekaRemoteTaskFixture';
import { RemoteWorkspaceAdminActions } from '../RemoteWorkspaceAdminActions';

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const expected = { personId: 'person-a', occupiedAt: 123 };
const occupancy = { ...expected, isMine: true, canRelease: true, name: 'Occupant' };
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
  kind: 'ready', workspaceId: 'workspace-a', occupancy, release: null, residuals: [resource],
  canRetry: false, confirmationId: 'confirm-a',
} as const;

const originalOwner = getDataOwnerGeneration();

async function fixture(options: { supported?: boolean } = {}) {
  await i18nReady;
  const read = vi.fn().mockResolvedValue(snapshot);
  const tasks = createMekaRemoteTaskFixture();
  const write = tasks.bridge.mekaTaskDispatch.mockImplementation(async (input) =>
    ({ task: mekaTaskRecord(input), attached: false }));
  const legacy = vi.fn();
  const occupy = vi.fn();
  const openWeb = vi.fn();
  const onChanged = vi.fn();
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminContext: vi.fn(), onAdminContextChanged: vi.fn(), adminStreamStart: vi.fn(),
    adminStreamStop: vi.fn(), adminStreamStatus: vi.fn(), onAdminStreamEvent: vi.fn(),
    occupyWorkspace: occupy, releaseWorkspace: legacy, openWebWorkspace: openWeb,
    ...(options.supported === false ? {} : { ...tasks.bridge, readMekaWorkspaceRelease: read }),
  } });
  const component = (value: PsbWorkspaceAdminContext, visible = true) => (
    <ConfirmDialogProvider>
      <MekaRemoteTaskProvider workspaceId={value.workspaceId} clientId="client-a" visible={visible}>
        <RemoteWorkspaceAdminActions context={value} visible={visible} onChanged={onChanged} />
      </MekaRemoteTaskProvider>
    </ConfirmDialogProvider>
  );
  const result = render(component(context));
  return { read, write, tasks, legacy, occupy, openWeb, onChanged,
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


it('lists affected resources, requires confirmation and dispatches the exact occupancy once', async () => {
  const { write, legacy, tasks, onChanged } = await fixture();
  let confirmation = await confirmRelease();
  expect(within(confirmation).getByText(i18n.t('mekaWorkspaceRelease.loss.desktop-session'))).toBeTruthy();
  expect(confirmation.textContent).not.toContain('private-debug-text');
  fireEvent.keyDown(confirmation, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(write).not.toHaveBeenCalled();
  confirmation = await confirmRelease();
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', confirmation));
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith({
    commandId: 'workspace.release', workspaceId: context.workspaceId, clientId: 'client-a',
    payload: { expected, confirmationId: snapshot.confirmationId }, confirm: true,
  }));
  fireEvent.click(button('mekaRemoteTask.closeBackground', dialog));
  expect(tasks.bridge.mekaTaskCancel).not.toHaveBeenCalled();
  fireEvent.click(button('mekaWorkspaceRelease.progress'));
  const task = mekaTaskRecord(write.mock.calls[0][0], { state: 'failed', errorZh: 'Desktop cleanup needs attention' });
  await act(async () => tasks.push({ workspaceId: context.workspaceId, type: 'task.settled', task }));
  expect((await screen.findByRole('alert')).textContent).toBe('Desktop cleanup needs attention');
  expect(write).toHaveBeenCalledTimes(1);
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(legacy).not.toHaveBeenCalled();
});

it('does not write if the observed occupancy changes while confirmation is open', async () => {
  const { change, write } = await fixture();
  const confirmation = await confirmRelease();
  change({ ...context, occupancy: { ...context.occupancy, mekaTransferSnapshot: {
    expectedPersonId: expected.personId, expectedOccupiedAt: expected.occupiedAt + 1,
  } } });
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', confirmation));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(write).not.toHaveBeenCalled();
});

it('drops late terminal events after an account change', async () => {
  const { write, tasks, onChanged } = await fixture();
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', await confirmRelease()));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  await act(async () => setDataOwnerGeneration('new-user', originalOwner.generation + 1));
  act(() => tasks.push({ workspaceId: context.workspaceId, type: 'task.settled',
    task: mekaTaskRecord(write.mock.calls[0][0], { state: 'succeeded' }) }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(onChanged).not.toHaveBeenCalled();
});

it('disables release when the unified bridge is unavailable', async () => {
  const { legacy, write } = await fixture({ supported: false });
  expect(button('remoteWorkspace.admin.actionRelease')).toHaveProperty('disabled', true);
  expect(legacy).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it('offers a newly confirmed retry after PSB clears occupancy but reports residual resources', async () => {
  const { write, tasks, read, change } = await fixture();
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', await confirmRelease()));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  const task = mekaTaskRecord(write.mock.calls[0][0], {
    state: 'failed', errorCode: 'RELEASE_RESIDUALS', result: { residuals: [resource] },
  });
  const expected = { personId: null, occupiedAt: null };
  read.mockResolvedValueOnce({ ...snapshot, occupancy: { ...expected, canRelease: false, isMine: false, name: '' },
    confirmationId: 'confirm-retry', canRetry: true });
  change({ ...context, occupancy: { occupied: false, byMe: false, personName: '' } });
  await act(async () => tasks.push({ workspaceId: context.workspaceId, type: 'task.settled', task }));
  fireEvent.click(button('mekaWorkspaceRelease.retry', screen.getByRole('dialog')));
  const confirmed = await screen.findByRole('alertdialog');
  expect(write).toHaveBeenCalledOnce();
  write.mockImplementationOnce(async (input) => ({ task: mekaTaskRecord(input, { taskId: 'retry-task' }), attached: false }));
  fireEvent.click(button('mekaWorkspaceRelease.confirmAction', confirmed));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(write.mock.lastCall?.[0]).toMatchObject({
    commandId: 'workspace.release', payload: { expected, confirmationId: 'confirm-retry' }, confirm: true,
  });
});
