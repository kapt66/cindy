// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { MekaWorkspaceServerStartRequest, MekaWorkspaceServerStartView } from '../../../../../shared/meka-workspace-server-start';
import { MekaWorkspaceServerStart } from '../MekaWorkspaceServerStart';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const target = { sessionId: 'session-one', projectId: 'project-one', directory: '/tmp/meka' };
const mekaAction = 'mekaWorkspaceServerStart.action';
const mekaRefresh = 'remoteWorkspace.dialog.refresh';
const mekaClose = 'mekaWorkspaceExecution.close';

afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null);
  vi.unstubAllGlobals();
});

function mekaDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function mekaStartButton() {
  const button = await screen.findByRole('button', { name: mekaAction }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
}

it('reads silently and reopens the same bound startup until its confirmed success closes the window', async () => {
  const pending = mekaDeferred<MekaWorkspaceServerStartView>();
  const call = vi.fn(async (request: MekaWorkspaceServerStartRequest) =>
    request.action === 'read' ? { status: 'ready' as const, instanceId: 'instance-one' } : pending.promise);
  vi.stubGlobal('electronAPI', { mekaWorkspaceServerStart: call });
  render(<MekaWorkspaceServerStart target={target} visible />);
  const button = await mekaStartButton();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  act(() => { button.click(); button.click(); });
  const dialog = await screen.findByRole('dialog', { name: mekaAction });
  expect(within(dialog).getByRole('button', { name: 'mekaWorkspaceExecution.terminate' }).hasAttribute('disabled')).toBe(true);
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  fireEvent.click(within(dialog).getByRole('button', { name: mekaClose }));
  expect(button.getAttribute('aria-busy')).toBe('true');
  fireEvent.click(button);
  expect(await screen.findByRole('dialog', { name: mekaAction })).toBeTruthy();
  expect(call.mock.calls.map(([request]) => request)).toEqual([
    { sessionId: 'session-one', projectId: 'project-one', action: 'read' },
    { sessionId: 'session-one', projectId: 'project-one', action: 'start', expectedInstanceId: 'instance-one' },
  ]);
  await act(async () => pending.resolve({ status: 'running', instanceId: 'instance-one' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(button.disabled).toBe(true);
});

it('refreshes the selected instance, starts only that instance and remembers selection by project', async () => {
  const candidates = [
    { id: 'instance-A', label: 'SAGA2 · team/main-server', available: true },
    { id: 'instance-B', label: 'SAGA2 · team/test-server', available: true },
  ];
  const selectedRead = mekaDeferred<MekaWorkspaceServerStartView>();
  const call = vi.fn(async (request: MekaWorkspaceServerStartRequest): Promise<MekaWorkspaceServerStartView> => {
    const instanceId = request.targetInstanceId ?? 'instance-A';
    if (request.action === 'read' && instanceId === 'instance-B') return selectedRead.promise;
    return { status: request.action === 'read' ? 'ready' : 'running', instanceId, selectedInstanceId: instanceId, candidates };
  });
  vi.stubGlobal('electronAPI', { mekaWorkspaceServerStart: call });
  const multiTarget = { ...target, projectId: 'multi-instance-project' };
  const original = render(<MekaWorkspaceServerStart target={multiTarget} visible />);
  const button = await mekaStartButton();
  const choice = screen.getByRole('combobox', { name: 'mekaWorkspaceServerStart.selectInstance' }) as HTMLSelectElement;
  expect(choice.value).toBe('instance-A');
  expect(within(choice).getByRole('option', { name: candidates[1].label })).toBeTruthy();
  fireEvent.change(choice, { target: { value: 'instance-B' } });
  await waitFor(() => expect(button.disabled).toBe(true));
  expect(call).toHaveBeenLastCalledWith({ sessionId: target.sessionId, projectId: multiTarget.projectId, action: 'read', targetInstanceId: 'instance-B' });
  await act(async () => selectedRead.resolve({ status: 'ready', instanceId: 'instance-B', selectedInstanceId: 'instance-B', candidates }));
  await mekaStartButton();
  expect(choice.value).toBe('instance-B');
  fireEvent.click(button);
  await waitFor(() => expect(call).toHaveBeenLastCalledWith({
    sessionId: target.sessionId, projectId: multiTarget.projectId, action: 'start',
    targetInstanceId: 'instance-B', expectedInstanceId: 'instance-B',
  }));
  original.unmount();
  render(<MekaWorkspaceServerStart target={{ ...multiTarget, sessionId: 'another-task' }} visible />);
  await mekaStartButton();
  expect(call).toHaveBeenLastCalledWith({ sessionId: 'another-task', projectId: multiTarget.projectId, action: 'read', targetInstanceId: 'instance-B' });
});

it.each([
  [{ status: 'needs-configuration', instanceId: 'instance-one' }, 'needs-configuration'],
  [{ status: 'running', instanceId: 'wrong-instance' }, 'unconfirmed'],
] as const)('retains the truthful %s receipt and requires a silent refresh before another start', async (result, status) => {
  const call = vi.fn(async (request: MekaWorkspaceServerStartRequest) =>
    request.action === 'read' ? { status: 'ready' as const, instanceId: 'instance-one' } : result);
  vi.stubGlobal('electronAPI', { mekaWorkspaceServerStart: call });
  render(<MekaWorkspaceServerStart target={target} visible />);
  const button = await mekaStartButton();
  fireEvent.click(button);
  const dialog = await screen.findByRole('dialog');
  const message = 'mekaWorkspaceServerStart.' + status;
  await waitFor(() => expect(within(dialog).getByRole('status').textContent).toBe(message));
  expect(within(dialog).getByRole('list', { name: 'mekaWorkspaceExecution.logs' }).textContent).toContain(message);
  fireEvent.click(within(dialog).getByRole('button', { name: mekaClose }));
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: mekaRefresh }));
  await mekaStartButton();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(call.mock.calls.filter(([request]) => request.action === 'start')).toHaveLength(1);
});

it('does not let an old owner startup complete in the next owner scope', async () => {
  const old = mekaDeferred<MekaWorkspaceServerStartView>();
  let instanceId = 'instance-one';
  const call = vi.fn(async (request: MekaWorkspaceServerStartRequest) =>
    request.action === 'read' ? { status: 'ready' as const, instanceId } : old.promise);
  vi.stubGlobal('electronAPI', { mekaWorkspaceServerStart: call });
  render(<MekaWorkspaceServerStart target={target} visible />);
  fireEvent.click(await mekaStartButton());
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  instanceId = 'instance-two';
  act(() => setDataOwnerGeneration('new-account'));
  const button = await mekaStartButton();
  await act(async () => old.resolve({ status: 'unconfirmed', instanceId: 'instance-one' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(button.disabled).toBe(false);
  expect(call.mock.calls.map(([request]) => request.action)).toEqual(['read', 'start', 'read']);
});
