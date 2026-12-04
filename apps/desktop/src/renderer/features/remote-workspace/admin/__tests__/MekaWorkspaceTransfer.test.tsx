// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { MekaWorkspaceTransferResult, PsbWorkspaceAdminContext } from '../../../../../shared/psb-workspace-admin';
import { MekaWorkspaceTransfer } from '../MekaWorkspaceTransfer';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key.replace('mekaWorkspaceTransfer.', '') }),
}));

const context: PsbWorkspaceAdminContext = {
  workspaceId: 'workspace-1', clientName: 'PC', clientOnline: true, title: 'Workspace',
  directoryName: 'Workspace', templateTitle: null, state: 'ready', desktopSession: 'none',
  reasonCode: null, lastErrorZh: null, source: 'last-used', viewerSessionId: null, stale: false,
  occupancy: {
    occupied: true, byMe: true, personName: 'Owner',
    mekaTransferSnapshot: { expectedPersonId: '12', expectedOccupiedAt: 100 },
  },
};

afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null);
  vi.unstubAllGlobals();
});

it('filters and selects a specific same-name recipient by keyboard, then requires confirmation and does not replay an unconfirmed transfer', async () => {
  const candidates = vi.fn().mockResolvedValueOnce([
    { personId: '24', name: 'Same name' },
    { personId: '42', name: 'Same name' },
  ]).mockResolvedValueOnce({ kind: 'pending' })
    .mockResolvedValueOnce({ kind: 'pending' })
    .mockResolvedValueOnce({ kind: 'meka-cleared' });
  const transfer = vi.fn(async () => ({ kind: 'pending' as const }));
  const refresh = vi.fn();
  vi.stubGlobal('electronAPI', {
    psbRemote: { adminMekaTransferRecipients: candidates, adminMekaTransferOccupancy: transfer },
  });
  const mekaMounted = render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);

  fireEvent.click(screen.getByRole('button', { name: 'action' }));
  await screen.findAllByRole('option');
  const input = screen.getByRole('combobox');
  fireEvent.change(input, { target: { value: '42' } });
  expect(screen.getAllByRole('option')).toHaveLength(1);
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(transfer).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'confirm' }));

  const execution = await screen.findByRole('dialog', { name: 'title' });
  await waitFor(() => expect(within(execution).getByRole('status').textContent).toBe('pending'));
  expect(within(execution).getByRole('list', { name: 'mekaWorkspaceExecution.logs' }).textContent).toContain('pending');
  expect(candidates).toHaveBeenCalledTimes(1);
  expect(transfer).toHaveBeenCalledExactlyOnceWith({
    workspaceId: 'workspace-1', expectedPersonId: '12', expectedOccupiedAt: 100, recipientId: '42',
  });
  fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' }));
  mekaMounted.unmount();
  render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);
  fireEvent.click(screen.getByRole('button', { name: 'action' }));
  await screen.findByText('pending');
  expect(screen.queryByRole('button', { name: 'confirm' })).toBeNull();
  expect(transfer).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'refresh' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'confirm' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'refresh' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(refresh).toHaveBeenCalledTimes(2);
});

const mekaRecipient = { personId: '42', name: 'Recipient' };

async function mekaChooseRecipient() {
  fireEvent.click(screen.getByRole('button', { name: 'action' }));
  const option = await screen.findByRole('option');
  expect(option.textContent).toContain(mekaRecipient.name);
  fireEvent.click(option);
  return screen.getByRole('button', { name: 'confirm' });
}

it('hands off a confirmed recipient to one execution window, reopens the running task and refreshes on success', async () => {
  let resolve!: (result: MekaWorkspaceTransferResult) => void;
  const inFlight = new Promise<MekaWorkspaceTransferResult>((done) => { resolve = done; });
  const transfer = vi.fn(() => inFlight);
  const candidates = vi.fn(async () => [mekaRecipient]);
  const refresh = vi.fn();
  vi.stubGlobal('electronAPI', {
    psbRemote: { adminMekaTransferRecipients: candidates, adminMekaTransferOccupancy: transfer },
  });
  render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);
  const confirm = await mekaChooseRecipient();
  act(() => { confirm.click(); confirm.click(); });
  await waitFor(() => expect(transfer).toHaveBeenCalledTimes(1));
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' }));
  const opener = screen.getByRole('button', { name: 'action' });
  expect(opener.getAttribute('aria-busy')).toBe('true');
  fireEvent.click(opener);
  expect(await screen.findByRole('dialog')).toBeTruthy();
  expect(transfer).toHaveBeenCalledTimes(1);
  expect(candidates).toHaveBeenCalledTimes(1);
  await act(async () => resolve({ kind: 'transferred' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('shows the rejected receipt without refreshing or retrying the write', async () => {
  const transfer = vi.fn(async () => ({ kind: 'rejected', reason: 'busy' }));
  const refresh = vi.fn();
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminMekaTransferRecipients: vi.fn(async () => [mekaRecipient]), adminMekaTransferOccupancy: transfer,
  } });
  render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);
  fireEvent.click(await mekaChooseRecipient());
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(within(dialog).getByRole('status').textContent).toBe('busy'));
  expect(within(dialog).getByRole('list', { name: 'mekaWorkspaceExecution.logs' }).textContent).toContain('busy');
  expect(refresh).not.toHaveBeenCalled();
  expect(transfer).toHaveBeenCalledTimes(1);
});

async function mekaBusyForcePrompt() {
  const confirm = await mekaChooseRecipient();
  fireEvent.click(confirm);
  const execution = await screen.findByRole('dialog', { name: 'title' });
  const alert = await within(execution).findByRole('alertdialog');
  return { execution, alert };
}

it('offers an inline force confirmation after busy, focuses it, and sends force only once', async () => {
  const transfer = vi.fn()
    .mockResolvedValueOnce({ kind: 'rejected' as const, reason: 'busy' as const })
    .mockResolvedValueOnce({ kind: 'transferred' as const });
  const refresh = vi.fn();
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminMekaTransferRecipients: vi.fn(async () => [mekaRecipient]),
    adminMekaTransferOccupancy: transfer,
  } });
  render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);
  const { execution, alert } = await mekaBusyForcePrompt();
  const force = within(alert).getByRole('button', { name: 'forceConfirm' });
  await waitFor(() => expect(document.activeElement).toBe(force));
  expect(within(execution).getByRole('button', { name: 'mekaWorkspaceExecution.close' })).toBeTruthy();
  act(() => { force.click(); force.click(); });
  await waitFor(() => expect(transfer).toHaveBeenCalledTimes(2));
  expect(transfer.mock.calls[1]?.[0]).toEqual({
    workspaceId: 'workspace-1', expectedPersonId: '12', expectedOccupiedAt: 100,
    recipientId: '42', force: true,
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('cancels the inline force confirmation without sending a second transfer', async () => {
  const transfer = vi.fn(async () => ({ kind: 'rejected' as const, reason: 'busy' as const }));
  const refresh = vi.fn();
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminMekaTransferRecipients: vi.fn(async () => [mekaRecipient]), adminMekaTransferOccupancy: transfer,
  } });
  render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);
  const { execution, alert } = await mekaBusyForcePrompt();
  fireEvent.click(within(alert).getByRole('button', { name: 'cancel' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(execution).toBeTruthy();
  expect(transfer).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
});

it('Esc cancels the force confirmation without closing the execution window or sending', async () => {
  const transfer = vi.fn(async () => ({ kind: 'rejected' as const, reason: 'busy' as const }));
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminMekaTransferRecipients: vi.fn(async () => [mekaRecipient]), adminMekaTransferOccupancy: transfer,
  } });
  render(<MekaWorkspaceTransfer context={context} onRefresh={vi.fn()} />);
  const { alert } = await mekaBusyForcePrompt();
  fireEvent.keyDown(alert, { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('dialog', { name: 'title' })).toBeTruthy();
  expect(transfer).toHaveBeenCalledTimes(1);
});

it('does not send force if the occupancy changed after the busy confirmation', async () => {
  const transfer = vi.fn(async () => ({ kind: 'rejected' as const, reason: 'busy' as const }));
  const refresh = vi.fn();
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminMekaTransferRecipients: vi.fn(async () => [mekaRecipient]), adminMekaTransferOccupancy: transfer,
  } });
  const rendered = render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);
  const { alert } = await mekaBusyForcePrompt();
  rendered.rerender(<MekaWorkspaceTransfer context={{ ...context, occupancy: {
    ...context.occupancy, mekaTransferSnapshot: { expectedPersonId: '12', expectedOccupiedAt: 101 },
  } }} onRefresh={refresh} />);
  fireEvent.click(within(alert).getByRole('button', { name: 'forceConfirm' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('forceCas'));
  expect(transfer).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('shows a force failure honestly without refreshing or reporting success', async () => {
  const transfer = vi.fn()
    .mockResolvedValueOnce({ kind: 'rejected' as const, reason: 'busy' as const })
    .mockResolvedValueOnce({ kind: 'rejected' as const, reason: 'busy' as const });
  const refresh = vi.fn();
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminMekaTransferRecipients: vi.fn(async () => [mekaRecipient]), adminMekaTransferOccupancy: transfer,
  } });
  render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);
  const { alert } = await mekaBusyForcePrompt();
  fireEvent.click(within(alert).getByRole('button', { name: 'forceConfirm' }));
  await waitFor(() => expect(transfer).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('forceBusy'));
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('button', { name: 'mekaWorkspaceExecution.close' })).toBeTruthy();
});

it('refreshes a confirmed transfer even when the document is hidden at settlement', async () => {
  let resolve!: (result: MekaWorkspaceTransferResult) => void;
  const transfer = vi.fn(() => new Promise<MekaWorkspaceTransferResult>((done) => { resolve = done; }));
  const refresh = vi.fn();
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminMekaTransferRecipients: vi.fn(async () => [mekaRecipient]), adminMekaTransferOccupancy: transfer,
  } });
  render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);
  fireEvent.click(await mekaChooseRecipient());
  await waitFor(() => expect(transfer).toHaveBeenCalledTimes(1));
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  try {
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => resolve({ kind: 'transferred' }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally {
    visibility.mockRestore();
  }
});

it('does not refresh a newly selected account from an in-flight old-owner transfer', async () => {
  let resolve!: (result: MekaWorkspaceTransferResult) => void;
  const transfer = vi.fn(() => new Promise<MekaWorkspaceTransferResult>((done) => { resolve = done; }));
  const oldRefresh = vi.fn();
  const newRefresh = vi.fn();
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminMekaTransferRecipients: vi.fn(async () => [mekaRecipient]), adminMekaTransferOccupancy: transfer,
  } });
  const mounted = render(<MekaWorkspaceTransfer context={context} onRefresh={oldRefresh} />);
  fireEvent.click(await mekaChooseRecipient());
  await waitFor(() => expect(transfer).toHaveBeenCalledTimes(1));
  act(() => setDataOwnerGeneration('another-account'));
  mounted.rerender(<MekaWorkspaceTransfer context={{ ...context }} onRefresh={newRefresh} />);
  await act(async () => resolve({ kind: 'transferred' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: 'action' }).getAttribute('aria-busy')).not.toBe('true');
  expect(oldRefresh).not.toHaveBeenCalled();
  expect(newRefresh).not.toHaveBeenCalled();
});

it('discards a stale confirmation and ignores old recipient reads after changing accounts', async () => {
  let oldRecipients!: (items: typeof mekaRecipient[]) => void;
  const candidates = vi.fn().mockResolvedValueOnce([mekaRecipient]).mockImplementationOnce(() =>
    new Promise((resolve) => { oldRecipients = resolve; }));
  const transfer = vi.fn();
  const refresh = vi.fn();
  vi.stubGlobal('electronAPI', {
    psbRemote: { adminMekaTransferRecipients: candidates, adminMekaTransferOccupancy: transfer },
  });
  const rendered = render(<MekaWorkspaceTransfer context={context} onRefresh={refresh} />);
  const confirm = await mekaChooseRecipient();
  const changed = { ...context, occupancy: { ...context.occupancy, mekaTransferSnapshot: {
    expectedPersonId: '12', expectedOccupiedAt: 101,
  } } };
  rendered.rerender(<MekaWorkspaceTransfer context={changed} onRefresh={refresh} />);
  fireEvent.click(confirm);
  expect(await screen.findByText('changed')).toBeTruthy();
  expect(transfer).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'action' }));
  act(() => setDataOwnerGeneration('another-account'));
  await act(async () => oldRecipients([mekaRecipient]));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: 'action' })).toBeNull();
  expect(transfer).not.toHaveBeenCalled();
});

it('does not expose a transfer action when the server has not advertised support', () => {
  const candidates = vi.fn();
  vi.stubGlobal('electronAPI', {
    psbRemote: { adminMekaTransferRecipients: candidates, adminMekaTransferOccupancy: vi.fn() },
  });
  render(<MekaWorkspaceTransfer context={{ ...context, occupancy: {
    occupied: true, byMe: true, personName: 'Owner',
  } }} onRefresh={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'action' })).toBeNull();
  expect(candidates).not.toHaveBeenCalled();
});
