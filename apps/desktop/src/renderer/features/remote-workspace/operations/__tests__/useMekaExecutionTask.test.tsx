// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { Button } from '@/components/ui/button';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import i18n, { i18nReady } from '@/i18n';
import {
  useMekaExecutionTask,
  type MekaExecutionTaskOptions,
  type MekaExecutionTaskResult,
  type MekaExecutionTaskRun,
} from '../useMekaExecutionTask';

function taskReceipt() {
  let resolve!: (value: MekaExecutionTaskResult) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<MekaExecutionTaskResult>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

interface FixtureProps extends Partial<MekaExecutionTaskOptions> {
  readonly run: MekaExecutionTaskRun;
  readonly repeat?: MekaExecutionTaskRun;
}

function Fixture({ run, repeat, ...options }: FixtureProps) {
  const opener = useRef<HTMLButtonElement>(null);
  const task = useMekaExecutionTask({
    scopeKey: 'ws-a', title: 'Execute workspace action', presentation: 'dialog',
    restoreFocusTarget: () => opener.current,
    ...options,
  });
  const presentation = options.presentation ?? 'dialog';
  return <>
    <Button ref={opener} loading={task.busy} allowWhileLoading={presentation === 'dialog'} onClick={() => {
      void task.trigger(run);
      if (repeat) void task.trigger(repeat);
    }}>Workspace action</Button>
    <button type="button">Unrelated page control</button>
    {task.dialog}
  </>;
}

function executeButton() {
  return screen.getByRole('button', { name: 'Workspace action' });
}

function dialogButton(key: string) {
  return within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t(key) });
}

afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null);
});

it.each(['silent', 'dialog'] as const)('uses one synchronous running slot with %s presentation', async (presentation) => {
  await i18nReady;
  const receipt = taskReceipt();
  const run = vi.fn(() => {
    if (presentation === 'dialog') expect(screen.queryByRole('dialog')).not.toBeNull();
    return receipt.promise;
  });
  const repeated = vi.fn(async () => ({ outcome: 'succeeded' as const }));
  render(<Fixture run={run} repeat={repeated} presentation={presentation} autoCloseOnSuccess />);
  fireEvent.click(executeButton());
  await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  expect(repeated).not.toHaveBeenCalled();
  const opener = screen.getByText('Workspace action').closest('button')!;
  expect(opener.getAttribute('aria-busy')).toBe('true');
  expect(opener.disabled).toBe(presentation === 'silent');
  if (presentation === 'silent') expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => receipt.resolve({ outcome: 'succeeded' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(executeButton().hasAttribute('aria-busy')).toBe(false);
});

it('closes without stopping, reopens the same task with actual progress, and logs a safe unknown result', async () => {
  await i18nReady;
  const receipt = taskReceipt();
  const run = vi.fn<MekaExecutionTaskRun>(({ report }) => {
    report({ log: 'Verified checkout', rows: [{ id: 'verify', stage: 'Checking revision' }],
      progress: { value: 1, total: 3, label: 'Verified files' } });
    return receipt.promise;
  });
  const cancel = vi.fn();
  render(<Fixture run={run} cancel={{ request: cancel }} />);
  executeButton().focus();
  fireEvent.click(executeButton());
  expect(screen.getByRole('progressbar', { name: 'Verified files' })).toBeTruthy();
  expect(screen.getByText('Verified checkout')).toBeTruthy();
  fireEvent.keyDown(dialogButton('mekaWorkspaceExecution.close'), { key: 'Escape' });
  await waitFor(() => expect(document.activeElement).toBe(executeButton()));
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(executeButton());
  expect(screen.getByText('Verified checkout')).toBeTruthy();
  expect(run).toHaveBeenCalledTimes(1);
  fireEvent.click(dialogButton('mekaWorkspaceExecution.close'));
  await act(async () => receipt.reject(new Error('private-credential-and-local-path')));
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.getByText(i18n.t('mekaWorkspaceReview.actionFailed'))).toBeTruthy();
  expect(screen.getByText('Verified checkout')).toBeTruthy();
  expect(screen.queryByText('private-credential-and-local-path')).toBeNull();
  expect(within(screen.getByRole('dialog')).getAllByRole('button')).toEqual([
    dialogButton('mekaWorkspaceExecution.close'),
  ]);
});

it('disables unsupported termination and only requests supported termination once until an actual receipt', async () => {
  await i18nReady;
  const receipt = taskReceipt();
  const run: MekaExecutionTaskRun = () => receipt.promise;
  const view = render(<Fixture run={run} cancel={{ disabledReason: 'No safe stop command for this operation' }} />);
  fireEvent.click(executeButton());
  expect((dialogButton('mekaWorkspaceExecution.terminate') as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('No safe stop command for this operation')).toBeTruthy();
  const request = vi.fn(async () => undefined);
  view.rerender(<Fixture run={run} cancel={{ request }} />);
  const stop = dialogButton('mekaWorkspaceExecution.terminate');
  fireEvent.click(stop);
  fireEvent.click(stop);
  expect(request).toHaveBeenCalledTimes(1);
  expect(dialogButton('mekaWorkspaceExecution.terminating')).toBeTruthy();
  expect(screen.getByText('Workspace action').closest('button')?.getAttribute('aria-busy')).toBe('true');
  await act(async () => receipt.resolve({ outcome: 'cancelled', message: 'Cancellation acknowledged' }));
  expect(screen.getByText('Cancellation acknowledged')).toBeTruthy();
  expect(within(screen.getByRole('dialog')).getAllByRole('button')).toHaveLength(1);
});

it('does not claim that a rejected stop request completed the operation or expose its error', async () => {
  await i18nReady;
  const receipt = taskReceipt();
  const request = vi.fn(async () => { throw new Error('secret from cancellation transport'); });
  render(<Fixture run={() => receipt.promise} cancel={{ request }} />);
  fireEvent.click(executeButton());
  await act(async () => fireEvent.click(dialogButton('mekaWorkspaceExecution.terminate')));
  expect((dialogButton('mekaWorkspaceExecution.terminate') as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText('secret from cancellation transport')).toBeNull();
  expect(screen.getByText('Workspace action').closest('button')?.getAttribute('aria-busy')).toBe('true');
  await act(async () => receipt.resolve({ outcome: 'succeeded', message: 'Completed despite stop request' }));
  expect(screen.getByText('Completed despite stop request')).toBeTruthy();
});

it('keeps a hidden running slot without opening, dropping, or cancelling another scope’s task', async () => {
  await i18nReady;
  const first = taskReceipt();
  const second = taskReceipt();
  const runFirst = vi.fn<MekaExecutionTaskRun>(({ report }) => {
    report({ log: 'only workspace A' });
    return first.promise;
  });
  const runSecond = vi.fn<MekaExecutionTaskRun>(({ report }) => {
    report({ log: 'only workspace B' });
    return second.promise;
  });
  const cancel = vi.fn();
  const view = render(<Fixture run={runFirst} cancel={{ request: cancel }} />);
  fireEvent.click(executeButton());
  view.rerender(<Fixture run={runFirst} visible={false} cancel={{ request: cancel }} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  view.rerender(<Fixture run={runFirst} cancel={{ request: cancel }} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(executeButton());
  expect(screen.getByText('only workspace A')).toBeTruthy();
  expect(runFirst).toHaveBeenCalledTimes(1);
  view.rerender(<Fixture run={runSecond} scopeKey="ws-b" cancel={{ request: cancel }} />);
  const unrelated = screen.getByRole('button', { name: 'Unrelated page control' });
  unrelated.focus();
  await waitFor(() => expect(document.activeElement).toBe(unrelated));
  fireEvent.click(executeButton());
  await act(async () => first.resolve({ outcome: 'failed', message: 'private result from A' }));
  expect(screen.getByText('only workspace B')).toBeTruthy();
  expect(screen.queryByText('only workspace A')).toBeNull();
  expect(screen.queryByText('private result from A')).toBeNull();
  expect(cancel).not.toHaveBeenCalled();
  await act(async () => second.resolve({ outcome: 'succeeded' }));
});

it.each([
  { visibility: 'panel', outcome: 'failed' },
  { visibility: 'document', outcome: 'unknown' },
] as const)('restores $outcome receipt and logs after the $visibility becomes visible again', async ({ visibility, outcome }) => {
  await i18nReady;
  const receipt = taskReceipt();
  const run = vi.fn<MekaExecutionTaskRun>(({ report }) => {
    report({ log: 'Release step acknowledged' });
    return receipt.promise;
  });
  const details = <p>Workspace-specific next step</p>;
  const view = render(<Fixture run={run} details={details} />);
  fireEvent.click(executeButton());
  fireEvent.click(dialogButton('mekaWorkspaceExecution.close'));
  const unrelated = screen.getByRole('button', { name: 'Unrelated page control' });
  await waitFor(() => expect(document.activeElement).toBe(executeButton()));
  unrelated.focus();
  const documentVisibility = visibility === 'document'
    ? vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    : undefined;
  try {
    if (documentVisibility) act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    else view.rerender(<Fixture run={run} details={details} visible={false} />);
    await act(async () => receipt.resolve({ outcome, message: 'Release needs attention' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Release step acknowledged')).toBeNull();
    expect(document.activeElement).toBe(unrelated);
    if (documentVisibility) {
      documentVisibility.mockReturnValue('visible');
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    } else view.rerender(<Fixture run={run} details={details} />);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Release needs attention')).toBeTruthy();
    expect(dialog.getByText('Release step acknowledged')).toBeTruthy();
    expect(dialog.getByText('Workspace-specific next step')).toBeTruthy();
    expect(run).toHaveBeenCalledTimes(1);
    fireEvent.click(dialogButton('mekaWorkspaceExecution.close'));
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally {
    documentVisibility?.mockRestore();
  }
});

it('does not reopen a retained hidden receipt or its details under another account at the same scope', async () => {
  await i18nReady;
  const receipt = taskReceipt();
  const firstRun: MekaExecutionTaskRun = ({ report }) => {
    report({ log: 'Previous account log' });
    return receipt.promise;
  };
  const details = <p>Previous account details</p>;
  const view = render(<Fixture run={firstRun} details={details} />);
  fireEvent.click(executeButton());
  view.rerender(<Fixture run={firstRun} details={details} visible={false} />);
  await act(async () => receipt.resolve({ outcome: 'failed', message: 'Previous account receipt' }));
  act(() => setDataOwnerGeneration('other-account'));
  const unrelated = screen.getByRole('button', { name: 'Unrelated page control' });
  unrelated.focus();
  const currentReceipt = taskReceipt();
  const currentRun = () => currentReceipt.promise;
  view.rerender(<Fixture run={currentRun} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(unrelated);
  fireEvent.click(executeButton());
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.queryByText('Previous account receipt')).toBeNull();
  expect(screen.queryByText('Previous account log')).toBeNull();
  expect(screen.queryByText('Previous account details')).toBeNull();
  await act(async () => currentReceipt.resolve({ outcome: 'succeeded' }));
});

it('isolates owner generations and retains only the bounded tail of trusted logs', async () => {
  await i18nReady;
  const first = taskReceipt();
  const runFirst = vi.fn<MekaExecutionTaskRun>(({ report }) => {
    for (let index = 1; index <= 220; index++) report({ log: `log entry ${index}` });
    report({ log: 'x'.repeat(2050) });
    return first.promise;
  });
  render(<Fixture run={runFirst} />);
  fireEvent.click(executeButton());
  const log = screen.getByRole('list', { name: i18n.t('mekaWorkspaceExecution.logs') });
  expect(log.children).toHaveLength(200);
  expect(log.firstElementChild?.textContent).toBe('log entry 22');
  expect(log.lastElementChild?.textContent).toHaveLength(2048);
  expect(screen.getByText(i18n.t('mekaWorkspaceExecution.logsTruncated'))).toBeTruthy();
  act(() => setDataOwnerGeneration('other-account'));
  await act(async () => first.resolve({ outcome: 'unknown', message: 'previous account result' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('previous account result')).toBeNull();
  expect(executeButton().hasAttribute('aria-busy')).toBe(false);
});
