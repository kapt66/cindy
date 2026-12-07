// @vitest-environment jsdom
/**
 * Production Provider, command hook and execution window. Wave 3B requires a close to
 * leave the task running, and a reopened task to resume its own log and termination.
 * Shared reducer tests cannot catch a lost preload listener or an extra IPC from a button.
 * Minimal inputs: one active snapshot, one reconnect, and one late terminal reply.
 * Tier: unit (jsdom, in-process preload fixture).
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import i18n, { i18nReady } from '@/i18n';
import { toast } from '@/lib/toast';
import type { MekaRemoteTaskDispatchInput, MekaRemoteTaskRecord } from '../../../../../shared/meka-remote-tasks';
import type { PsbRemoteBridge } from '../../bridge';
import { MekaRemoteCommandButton } from '../MekaRemoteCommandButton';
import { MekaRemoteTaskProvider } from '../MekaRemoteTaskProvider';
import { createMekaRemoteTaskFixture, mekaTaskRecord } from './mekaRemoteTaskFixture';

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const mekaInput = { workspaceId: 'alpha', clientId: 'machine', commandId: 'session.start' } as const;
const mekaShortInput = { ...mekaInput, commandId: 'workspace.unity.playmode', targetKey: 'start' } as const;
const mekaLog = { seq: 2, ts: 10, stream: 'stdout', text: 'PSB prepared the desktop' } as const;

async function mekaSetup() {
  await i18nReady;
  await i18n.changeLanguage('en');
  const fixture = createMekaRemoteTaskFixture();
  const onSettled = vi.fn();
  const view = (workspaceId = 'alpha') => (
    <ConfirmDialogProvider>
      <MekaRemoteTaskProvider workspaceId={workspaceId} clientId="machine" bridge={fixture.bridge as unknown as PsbRemoteBridge}>
        <MekaRemoteCommandButton command={{ commandId: mekaInput.commandId }}
          options={{ title: 'Desktop task', autoCloseOnSuccess: true, onSettled }} />
        <MekaRemoteCommandButton command={mekaShortInput}
          options={{ title: 'Play mode' }} />
      </MekaRemoteTaskProvider>
    </ConfirmDialogProvider>
  );
  return { fixture, onSettled, view };
}
function mekaButton(key: string, root = document.body) {
  return within(root).getByRole('button', { name: i18n.t(key) });
}

it('restores an active snapshot, reconnects without failure, and cancels the reopened task once', async () => {
  const { fixture, view } = await mekaSetup();
  const running = mekaTaskRecord(mekaInput, { lastLogSeq: 2 });
  fixture.bridge.mekaTaskSubscribe.mockImplementation(async () => {
    fixture.push({ type: 'task.snapshot', workspaceId: 'alpha', tasks: [running] });
  });
  fixture.bridge.mekaTaskLogs.mockResolvedValue({ taskId: running.taskId, nextSeq: 2,
    truncated: true, state: 'running', entries: [mekaLog] });
  const cancel = Promise.withResolvers<MekaRemoteTaskRecord>();
  fixture.bridge.mekaTaskCancel.mockReturnValue(cancel.promise);
  const mounted = render(view());
  expect(mekaButton('Desktop task').getAttribute('aria-busy')).toBe('true');
  fireEvent.click(mekaButton('Desktop task'));
  let dialog = await screen.findByRole('dialog', { name: 'Desktop task' });
  expect(await within(dialog).findByText(mekaLog.text)).toBeTruthy();
  expect(fixture.bridge.mekaTaskLogs).toHaveBeenCalledWith({ taskId: running.taskId, afterSeq: 0 });
  act(() => fixture.push({ workspaceId: 'alpha', type: 'connectionState', connectionState: 'reconnecting' }));
  expect(within(dialog).getByText(i18n.t('mekaRemoteTask.reconnecting'))).toBeTruthy();
  expect(within(dialog).getByText(i18n.t('mekaRemoteTask.state.running'))).toBeTruthy();
  fireEvent.click(mekaButton('mekaRemoteTask.closeBackground', dialog));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fixture.bridge.mekaTaskCancel).not.toHaveBeenCalled();
  fireEvent.click(mekaButton('Desktop task'));
  dialog = screen.getByRole('dialog');
  expect(within(dialog).getAllByText(mekaLog.text)).toHaveLength(1);
  fireEvent.click(mekaButton('mekaRemoteTask.terminate', dialog));
  const stopping = mekaButton('mekaWorkspaceExecution.terminating', dialog);
  fireEvent.click(stopping);
  expect(stopping).toHaveProperty('disabled', true);
  expect(fixture.bridge.mekaTaskCancel).toHaveBeenCalledExactlyOnceWith({ taskId: running.taskId });
  await act(async () => cancel.resolve({ ...running, state: 'cancelling' }));
  act(() => fixture.push({ type: 'task.settled', workspaceId: 'alpha',
    task: { ...running, state: 'cancelled', finishedAt: 4, result: { summary: 'Stopped by PSB' } } }));
  expect(within(dialog).getByText(/Stopped by PSB/)).toBeTruthy();
  expect(fixture.bridge.mekaTaskDispatch).not.toHaveBeenCalled();
  expect(mekaButton('mekaWorkspaceExecution.close', dialog)).toBeTruthy();
  mounted.unmount();
  await waitFor(() => expect(fixture.bridge.mekaTaskUnsubscribe).toHaveBeenCalledWith(
    fixture.bridge.mekaTaskSubscribe.mock.calls[0][0],
  ));
});

it('dispatches a short command once and reports the terminal result without opening a window', async () => {
  const { fixture, view } = await mekaSetup();
  fixture.bridge.mekaTaskDispatch.mockImplementation(async (input) => ({ task: mekaTaskRecord(input), attached: false }));
  render(view());
  const button = mekaButton('Play mode');
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fixture.bridge.mekaTaskDispatch).toHaveBeenCalledTimes(1);
  await act(async () => fixture.push({ workspaceId: 'alpha', type: 'task.settled',
    task: mekaTaskRecord(mekaShortInput, { state: 'succeeded' }) }));
  expect(button.getAttribute('aria-busy')).not.toBe('true');
  expect(toast.success).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps failures visible and discards a terminal event after the workspace changes', async () => {
  const { fixture, onSettled, view } = await mekaSetup();
  fixture.bridge.mekaTaskDispatch.mockImplementation(async (input: MekaRemoteTaskDispatchInput) => ({
    task: mekaTaskRecord(input), attached: false,
  }));
  const mounted = render(view());
  await act(async () => fireEvent.click(mekaButton('Desktop task')));
  const task = mekaTaskRecord(mekaInput, { state: 'failed', errorZh: 'PSB rejected desktop startup' });
  await act(async () => fixture.push({ workspaceId: 'alpha', type: 'task.settled', task }));
  expect((await screen.findByRole('alert')).textContent).toBe('PSB rejected desktop startup');
  expect(onSettled).toHaveBeenCalledOnce();
  mounted.rerender(view('beta'));
  act(() => fixture.push({ workspaceId: 'alpha', type: 'task.settled', task }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(onSettled).toHaveBeenCalledOnce();
});

it('keeps a missing task open on reconnect, reads detail once, and settles the pending command', async () => {
  const { fixture, onSettled, view } = await mekaSetup();
  const running = mekaTaskRecord(mekaInput);
  fixture.bridge.mekaTaskDispatch.mockResolvedValue({ task: running, attached: false });
  const detail = Promise.withResolvers<MekaRemoteTaskRecord>();
  fixture.bridge.mekaTaskDetail.mockReturnValueOnce(detail.promise);
  render(view());
  await act(async () => fireEvent.click(mekaButton('Desktop task')));
  const dialog = screen.getByRole('dialog');
  await act(async () => {
    fixture.push({ workspaceId: 'alpha', type: 'connectionState', connectionState: 'reconnecting' });
    fixture.push({ workspaceId: 'alpha', type: 'task.snapshot', tasks: [] });
    fixture.push({ workspaceId: 'alpha', type: 'task.snapshot', tasks: [] });
  });
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(within(dialog).getByText(i18n.t('mekaRemoteTask.state.running'))).toBeTruthy();
  expect(fixture.bridge.mekaTaskDetail).toHaveBeenCalledExactlyOnceWith({ taskId: running.taskId });
  const terminal = mekaTaskRecord(mekaInput, { state: 'failed', errorZh: 'Server-confirmed failure', lastLogSeq: 2 });
  await act(async () => detail.resolve(terminal));
  expect(within(dialog).getByRole('alert').textContent).toBe('Server-confirmed failure');
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(terminal);
  expect(fixture.bridge.mekaTaskLogs).not.toHaveBeenCalled();
  fixture.bridge.mekaTaskLogs.mockResolvedValueOnce({
    taskId: running.taskId, entries: [mekaLog], nextSeq: 2, truncated: true, state: 'failed',
  });
  await act(async () => fixture.push({ workspaceId: 'alpha', type: 'connectionState', connectionState: 'connected' }));
  expect(within(dialog).getByText(mekaLog.text)).toBeTruthy();
  fireEvent.click(mekaButton('mekaWorkspaceExecution.close', dialog));
  expect(mekaButton('Desktop task').hasAttribute('aria-busy')).toBe(false);
});

it('renders localized transport errors from the Main task IPC', async () => {
  const { fixture, view } = await mekaSetup();
  fixture.bridge.mekaTaskDispatch.mockRejectedValueOnce(
    new Error("Error invoking remote method: Error: [PRECONDITION_FAILED] MEKA_TASK_CONFIRMATION_STALE"),
  );
  render(view());
  await act(async () => fireEvent.click(mekaButton('Desktop task')));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('The confirmation expired or the workspace changed. Review and confirm the action again.');
});
