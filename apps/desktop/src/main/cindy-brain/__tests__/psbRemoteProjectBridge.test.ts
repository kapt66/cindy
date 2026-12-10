import { expect, it, vi } from 'vitest';
import { PSB_REMOTE_PROJECT_ACTIONS } from '../../../shared/mcpr-plugin-capability.js';
import { createPsbRemoteProjectBridge } from '../psbRemoteProjectBridge.js';
import { PsbClientError } from '../../remote-workspace/psbClient.js';

function fixture() {
  const project = { id: 'project-1', name: 'Project', state: 'ready', clientOnline: true };
  const remoteProjects = {
    listRemoteProjectTemplates: vi.fn(async () => [{ id: 'template-1', name: 'Template' }]), listProjects: vi.fn(async () => [project]), getProject: vi.fn(async () => project),
    createProject: vi.fn(async () => project), deleteProject: vi.fn(async () => ({ deleted: true })), projectVcs: vi.fn(async () => ({ files: [] })), projectVcsCheck: vi.fn(async () => ({ accepted: true })), projectVcsRepository: vi.fn(async () => ({ files: [] })), projectVcsRevert: vi.fn(async () => ({ accepted: true })), getProjectRuntimeContract: vi.fn(async () => null), startProjectBuild: vi.fn(async () => ({ id: 'build-1' })), getProjectBuild: vi.fn(async () => ({ id: 'build-1' })), cancelProjectBuild: vi.fn(async () => ({ cancelled: true })), listProjectBuildEvents: vi.fn(async () => ({ events: [] })), downloadProjectBuildArtifact: vi.fn(async () => ({ bytes: [] })), projectServer: vi.fn(async () => ({ state: 'stopped' })), projectServerAction: vi.fn(async () => ({ accepted: true })), listProjectAgentSessions: vi.fn(async () => []), createProjectAgentSession: vi.fn(async () => ({ session: { id: 'session-1' }, project })),
  };
  let current = true;
  const bridge = createPsbRemoteProjectBridge({ getService: () => ({ status: () => ({ ready: true, host: 'psb.example.invalid', reasonKey: null }), remoteProjects }), getBackend: async () => 'psb', captureScope: () => ({ generation: 1, isCurrent: () => current }), confirm: vi.fn(async () => true) });
  return { bridge, remoteProjects, invalidate: () => { current = false; }, request: (action: string, input?: Record<string, unknown>) => bridge.run({ action, input }, () => true, 'mcpr-project-manager') };
}

it('routes the lightweight project action contract', async () => {
  const f = fixture();
  for (const action of PSB_REMOTE_PROJECT_ACTIONS) await expect(f.request(action, { projectId: 'project-1', taskId: 'build-1', file: 'app.zip', action: 'diff' })).resolves.toMatchObject({ ok: true, action });
  expect(f.remoteProjects.listProjects).toHaveBeenCalled();
});
it('allocates a project worker target without occupancy', async () => {
  const f = fixture();
  await expect(f.request('worker.target', { projectId: 'project-1' })).resolves.toMatchObject({ ok: true, output: { remoteHostId: 'psb-project:project-1' } });
  expect(f.remoteProjects.getProject).toHaveBeenCalledWith('project-1');
});
it('confirms creation and rejects old occupancy actions', async () => {
  const f = fixture();
  await expect(f.request('projects.create', { templateProjectId: 'template-1' })).resolves.toMatchObject({ ok: true });
  await expect(f.request('workspaces.occupy', { projectId: 'project-1' })).resolves.toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
});
it('drops stale scope replies', async () => {
  const f = fixture(); f.invalidate();
  await expect(f.request('projects.list')).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
});

it.each(['PROJECT_HAS_UNCOMMITTED_CHANGES', 'PROJECT_FORBIDDEN', 'PROJECT_SESSION_ACTIVE', 'AUTH_REQUIRED'])('preserves %s without exposing server diagnostics', async code => {
  const f = fixture();
  f.remoteProjects.deleteProject.mockRejectedValueOnce(new PsbClientError({
    code, message: 'Bearer private', messageKey: 'remoteWorkspace.error.unknown',
  }, 409, code, undefined, {
    dirtyRepoCount: 1, uncommittedFileCount: 2, unpushedCommitCount: 3,
    repos: [{ path: 'modules/app', workspaceRoot: '/srv/private' }], token: 'secret',
  }));
  const reply = await f.request('projects.delete', { projectId: 'project-1' });
  expect(reply).toMatchObject({ ok: false, code, details: {
    dirtyRepoCount: 1, uncommittedFileCount: 2, unpushedCommitCount: 3, repos: [{ path: 'modules/app' }],
  } });
  expect(JSON.stringify(reply)).not.toMatch(/private|secret/);
});

it('injects the Git action and strips project paths while retaining repository-relative paths', async () => {
  const f = fixture();
  const project = { id: 'project-1', name: 'Project', state: 'ready', clientOnline: true,
    path: '/srv/node/checkout', workspaceRoot: 'C:\\workspace', clientHome: '/home/private' };
  f.remoteProjects.listProjects.mockResolvedValueOnce([project]);
  f.remoteProjects.projectVcsRepository.mockResolvedValueOnce({ files: [], project, path: 'docs/readme.md' } as { files: never[] });
  const listed = await f.request('projects.list');
  expect(JSON.stringify(listed)).not.toMatch(/checkout|workspaceRoot|clientHome/);
  const diff = await f.request('git.diff', { projectId: 'project-1', instanceId: 'project-1', path: 'docs/readme.md' });
  expect(f.remoteProjects.projectVcsRepository).toHaveBeenCalledExactlyOnceWith('project-1', { action: 'diff', path: 'docs/readme.md' });
  expect(diff).toMatchObject({ ok: true, output: { path: 'docs/readme.md' } });
  expect(JSON.stringify(diff)).not.toMatch(/checkout|workspaceRoot|clientHome/);
});

it.each([
  ['builds.get', { taskId: {} }], ['builds.cancel', { taskId: 'a..b' }],
  ['builds.events', { taskId: 't/1' }], ['builds.artifact', { taskId: 't1', file: '../app.exe' }],
  ['builds.artifact', { taskId: 't1', file: 'C:\\app.exe' }],
])('rejects invalid %s inputs before dispatch', async (action, input) => {
  const f = fixture();
  await expect(f.request(action, { projectId: 'project-1', ...input })).resolves.toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  expect(f.remoteProjects.getProjectBuild).not.toHaveBeenCalled();
  expect(f.remoteProjects.cancelProjectBuild).not.toHaveBeenCalled();
  expect(f.remoteProjects.listProjectBuildEvents).not.toHaveBeenCalled();
  expect(f.remoteProjects.downloadProjectBuildArtifact).not.toHaveBeenCalled();
});
