// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PsbRemoteProjectPicker } from '../PsbRemoteProjectPicker';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

const confirm = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, data?: { name?: string; used?: number; limit?: number; repos?: string }) => {
    if (data?.name) return `${key} ${data.name}`;
    if (data?.repos) return `${key} ${data.repos}`;
    return data?.used === undefined ? key : `${key} ${data.used}/${data.limit}`;
  } }),
}));

const project = { id: 'project-a', name: 'Personal Git', state: 'ready' };
const dirty = { code: 'PROJECT_HAS_UNCOMMITTED_CHANGES', details: { uncommittedFileCount: 2, unpushedCommitCount: 1 } };

function setup() {
  const psbRemote = {
    listProjects: vi.fn().mockResolvedValue([project]),
    listRemoteProjectTemplates: vi.fn().mockResolvedValue([{ projectId: 42, name: 'Game server', defaultBranch: 'main' }]),
    createProject: vi.fn().mockResolvedValue({ ...project, id: 'new-project' }),
    deleteProject: vi.fn().mockRejectedValueOnce(dirty).mockResolvedValueOnce(null),
  };
  vi.stubGlobal('electronAPI', { psbRemote });
  const onSelect = vi.fn();
  render(<PsbRemoteProjectPicker open onSelect={onSelect} />);
  return { psbRemote, onSelect };
}

afterEach(() => {
  cleanup();
  confirm.mockReset();
  vi.unstubAllGlobals();
  setDataOwnerGeneration(null);
});

it.each([
  ['quotaExceeded', { code: 'CONFLICT', details: { code: 'PROJECT_QUOTA_EXCEEDED' } }, true],
  ['nameConflict', { ok: false, error: { code: 'PSB_PROJECT_NAME_CONFLICT' } }, false],
])('shows the translated %s error when creating a project', async (key, error, rejects) => {
  const { psbRemote, onSelect } = setup();
  if (rejects) psbRemote.createProject.mockRejectedValueOnce(error);
  else psbRemote.createProject.mockResolvedValueOnce(error);
  fireEvent.click(await screen.findByRole('button', { name: 'newChat.remoteProject.create' }));
  fireEvent.change(screen.getByLabelText('newChat.remoteProject.template'), { target: { value: '42' } });
  fireEvent.click(screen.getByRole('button', { name: 'newChat.remoteProject.create' }));
  expect((await screen.findByRole('alert')).textContent).toBe(`newChat.remoteProject.${key}`);
  expect(onSelect).not.toHaveBeenCalled();
});

it('localizes the active-session error returned by Electron and preserves the project', async () => {
  const { psbRemote } = setup();
  confirm.mockResolvedValueOnce(true);
  psbRemote.deleteProject.mockReset().mockRejectedValueOnce(new Error(
    "Error invoking remote method 'psb-remote:project-delete': Error: [INTERNAL] PROJECT_SESSION_ACTIVE",
  ));
  fireEvent.click(await screen.findByRole('button', { name: 'newChat.remoteProject.deleteNamed Personal Git' }));
  expect((await screen.findByRole('alert')).textContent).toBe('newChat.remoteProject.sessionActive');
  expect(screen.getByRole('button', { name: 'Personal Git' })).toBeTruthy();
  expect(psbRemote.deleteProject).toHaveBeenCalledOnce();
});

it('shows redacted unverified repository labels even when known dirty counts are zero', async () => {
  confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const { psbRemote } = setup();
  psbRemote.deleteProject.mockReset().mockResolvedValueOnce({
    ok: false, code: 'PROJECT_HAS_UNCOMMITTED_CHANGES',
    details: { dirtyRepoCount: 0, uncommittedFileCount: 0, unpushedCommitCount: 0,
      repos: [], unverifiedRepos: [null, 'modules/api'] },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'newChat.remoteProject.deleteNamed Personal Git' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  expect(confirm.mock.calls[1][0].description).toBe(
    'newChat.remoteProject.unverifiedDetails newChat.remoteProject.mainRepo · modules/api',
  );
  expect(psbRemote.deleteProject).toHaveBeenCalledOnce();
});

it('shows quota from the list response and disables submit if refresh reaches the limit', async () => {
  const { psbRemote } = setup();
  const quota = { used: 1, limit: 2 };
  psbRemote.listProjects.mockResolvedValueOnce({ projects: [project], quota });
  // Refresh supplies the latest authoritative quota while the form stays open.
  await screen.findByRole('button', { name: 'Personal Git' });
  fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.dialog.refresh' }));
  await screen.findByText('newChat.remoteProject.quotaUsage 1/2');
  fireEvent.click(screen.getByRole('button', { name: 'newChat.remoteProject.create' }));
  fireEvent.change(screen.getByLabelText('newChat.remoteProject.template'), { target: { value: '42' } });
  psbRemote.listProjects.mockResolvedValueOnce({ projects: [project], quota: { used: 2, limit: 2 } });
  fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.dialog.refresh' }));
  await screen.findByText('newChat.remoteProject.quotaUsage 2/2');
  expect(screen.getByText('newChat.remoteProject.quotaExceeded')).toBeTruthy();
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'newChat.remoteProject.create' });
  expect(submit.disabled).toBe(true);
  fireEvent.click(submit);
  expect(psbRemote.createProject).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'logic.confirm.cancel' }));
  expect(screen.queryByLabelText('newChat.remoteProject.template')).toBeNull();
});

it('uses quota from the template response when the list has no quota', async () => {
  const { psbRemote } = setup();
  psbRemote.listRemoteProjectTemplates.mockResolvedValueOnce({
    templates: [{ projectId: 42, name: 'Game server' }], quota: { used: 0, limit: 0 },
  });
  await screen.findByRole('button', { name: 'Personal Git' });
  fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.dialog.refresh' }));
  await screen.findByText('newChat.remoteProject.quotaUsage 0/0');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'newChat.remoteProject.create' }).disabled).toBe(true);
});

it('starts with a clean form and no stale error after switching accounts', async () => {
  setDataOwnerGeneration('account-a');
  const { psbRemote } = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'newChat.remoteProject.create' }));
  fireEvent.change(screen.getByLabelText('newChat.remoteProject.template'), { target: { value: '42' } });
  fireEvent.change(screen.getByLabelText('newChat.remoteProject.name'), { target: { value: 'private-project' } });
  fireEvent.change(screen.getByLabelText('newChat.remoteProject.branch'), { target: { value: 'private-branch' } });
  psbRemote.createProject.mockRejectedValueOnce({ code: 'PROJECT_NAME_CONFLICT' });
  fireEvent.click(screen.getByRole('button', { name: 'newChat.remoteProject.create' }));
  await screen.findByRole('alert');
  psbRemote.listProjects.mockResolvedValueOnce([]);
  act(() => setDataOwnerGeneration('account-b'));
  await screen.findByText('newChat.remoteProject.empty');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByLabelText('newChat.remoteProject.template')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'newChat.remoteProject.create' }));
  for (const key of ['template', 'name', 'branch']) {
    expect(screen.getByLabelText<HTMLInputElement>(`newChat.remoteProject.${key}`).value).toBe('');
  }
});

it('aborts the pending dirty confirmation on account switch and never forces the deletion', async () => {
  setDataOwnerGeneration('account-a');
  let answer!: (accepted: boolean) => void;
  confirm.mockResolvedValueOnce(true).mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
  const { psbRemote } = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'newChat.remoteProject.deleteNamed Personal Git' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  const signal = confirm.mock.calls[1][1] as AbortSignal;
  act(() => setDataOwnerGeneration('account-b'));
  expect(signal.aborted).toBe(true);
  await act(async () => answer(true));
  expect(psbRemote.deleteProject).toHaveBeenCalledExactlyOnceWith('project-a');
});

it('selects an existing project and creates a project using the PSB template project id', async () => {
  const { psbRemote, onSelect } = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'Personal Git' }));
  expect(onSelect).toHaveBeenCalledWith(project);
  fireEvent.click(screen.getByRole('button', { name: 'newChat.remoteProject.create' }));
  fireEvent.change(screen.getByLabelText('newChat.remoteProject.template'), { target: { value: '42' } });
  fireEvent.change(screen.getByLabelText('newChat.remoteProject.name'), { target: { value: 'game-fix' } });
  fireEvent.change(screen.getByLabelText('newChat.remoteProject.branch'), { target: { value: 'dev' } });
  fireEvent.click(screen.getByRole('button', { name: 'newChat.remoteProject.create' }));
  await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'new-project' })));
  expect(psbRemote.createProject).toHaveBeenCalledWith({ templateProjectId: 42, name: 'game-fix', branch: 'dev' });
});

it.each([false, true])('only sends confirmDirty when the second confirmation returns %s', async (acceptDirty) => {
  confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(acceptDirty);
  const { psbRemote } = setup();
  fireEvent.click(await screen.findByRole('button', { name: 'newChat.remoteProject.deleteNamed Personal Git' }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  expect(confirm).toHaveBeenLastCalledWith(
    expect.objectContaining({ description: 'newChat.remoteProject.dirtyCounts' }),
    expect.any(AbortSignal),
  );
  expect(psbRemote.deleteProject).toHaveBeenNthCalledWith(1, 'project-a');
  if (acceptDirty) {
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Personal Git' })).toBeNull());
    expect(psbRemote.deleteProject).toHaveBeenNthCalledWith(2, 'project-a', true);
  } else {
    await waitFor(() => expect((screen.getByRole('button', { name: 'Personal Git' }) as HTMLButtonElement).disabled).toBe(false));
    expect(psbRemote.deleteProject).toHaveBeenCalledOnce();
  }
});
