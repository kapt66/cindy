import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { MekaRouterInstance } from '../../../shared/meka-router';
import { readMekaWorkspaceBindings } from '../../../shared/meka-workspace-bindings';
import { createMekaLocalWorkspaceVcsReader } from '../mekaLocalWorkspaceVcs';

const directory = path.resolve('fixture-workspace');
const target = { directory, projectId: 'local-project' };
const bound: MekaRouterInstance = {
  id: 'stable-bound', instanceId: 'Test runner', projectId: 'mcpr-project', projectName: 'MCPRouter',
  projectDescription: null, available: true, supported: true, agentType: 'codex', agentMode: 'remote',
  status: 'ready', workspaceRef: null, remoteHostId: 'mcpr:stable-bound', workingDir: '/mcpr/stable-bound',
};
const parent = 'a'.repeat(40);
const indexed = 'b'.repeat(40);
const normalModules = [
  { path: 'vendor/sub', initialized: true, indexCommitSha: indexed },
  { path: 'vendor/unready', initialized: false, indexCommitSha: indexed },
];
const gitPreview = (instanceId: string, scope?: string, entries = normalModules) => ({
  mekaExactScope: scope ?? '.', mekaTotal: 0, instance: { id: instanceId }, changes: [], commitSha: scope ? indexed : parent,
  ...(scope ? { mekaParentCommitSha: parent } : { mekaSubmoduleCatalogue: { gitlinksVerified: true, entries, truncated: false } }),
});
const makeDeps = () => ({
  resolve: vi.fn(async () => target as typeof target | null),
  readBindings: vi.fn(async () => readMekaWorkspaceBindings({
    getProjectBindings: async () => [bound.id],
    get: async () => ({ configured: true }),
    listInstances: async () => [{ ...bound, id: 'foreign', instanceId: bound.id }, bound],
  }, target.projectId)),
  readP4: vi.fn<(id: string, dir: string) => Promise<unknown>>(async () => ({
    mekaWorkspaceDirectory: directory,
    staged: [],
    unstaged: [{ path: path.join(directory, 'src', 'example.txt'), action: 'edit' }],
  })),
  readRouterRevision: vi.fn<(projectId: string, instanceId?: string) => Promise<string | null>>(async () => 'router-revision'),
  readGit: vi.fn<Parameters<typeof createMekaLocalWorkspaceVcsReader>[0]['readGit']>(
    async (_project, instanceId, scope) => gitPreview(instanceId, scope),
  ),
});

it('reads only the trusted local directory and the stable bound Git root and initialized submodule', async () => {
  const deps = makeDeps();
  const result = await createMekaLocalWorkspaceVcsReader(deps)('task', () => true);
  expect(deps.readP4).toHaveBeenCalledExactlyOnceWith('task', directory);
  expect(deps.readGit.mock.calls).toEqual([
    [target.projectId, bound.id, undefined],
    [target.projectId, bound.id, 'vendor/sub'],
  ]);
  if (result.kind !== 'snapshot') throw new Error('Expected status snapshot');
  const { repositories, snapshots } = result.snapshot;
  expect(repositories.map(({ relPath, available }) => [relPath, available])).toEqual([
    ['.', true], ['.', true], ['vendor/sub', true], ['vendor/unready', false],
  ]);
  expect(snapshots[0]?.changes).toEqual([{ path: 'src/example.txt', action: 'edit', code: 'edit' }]);
  expect(snapshots[2]).toMatchObject({ scannedAt: expect.any(String), total: 0, changes: [] });
  expect(snapshots[3]).toMatchObject({ scannedAt: null, total: 0, changes: [] });
  expect(snapshots[1]).toMatchObject({ total: 0, truncated: true });
  expect(result.gitCatalogueLimited).toBe(true);
  expect(result.snapshot).toMatchObject({ filesSupported: false, verifiedGitRevert: false });
});

it('does not dispatch for a remote/unknown task or choose one visible instance from an ambiguous binding', async () => {
  const deps = makeDeps();
  const read = createMekaLocalWorkspaceVcsReader(deps);
  deps.resolve.mockResolvedValueOnce(null);
  expect(await read('foreign-task', () => true)).toEqual({ kind: 'unavailable' });
  expect(deps.readP4).not.toHaveBeenCalled();
  expect(deps.readBindings).not.toHaveBeenCalled();
  deps.readBindings.mockResolvedValueOnce({ status: 'bound', ids: new Set([bound.id, 'second']), instances: [bound] });
  expect(await read('task', () => true)).toMatchObject({ kind: 'snapshot', snapshot: {
    repositories: [{ kind: 'p4', available: true }, { kind: 'git', available: false }],
  } });
  expect(deps.readGit).not.toHaveBeenCalled();
});

it('does not turn old P4 or fallback parent Git responses into a clean status', async () => {
  const deps = makeDeps();
  deps.readP4.mockResolvedValue({ p4RootPath: directory, staged: [], unstaged: [] });
  deps.readGit.mockImplementation(async (_project, id, scope) => scope
    ? gitPreview(id) : { ...gitPreview(id), mekaExactScope: 'not-the-root' });
  expect(await createMekaLocalWorkspaceVcsReader(deps)('task', () => true)).toEqual({ kind: 'unavailable' });
  expect(deps.readGit).toHaveBeenCalledExactlyOnceWith(target.projectId, bound.id, undefined);
});

it('reads at most eight exact submodule paths and reports a limited catalogue', async () => {
  const deps = makeDeps();
  const entries = Array.from({ length: 12 }, (_, index) => ({ path: `vendor/sub-${index}`, initialized: true, indexCommitSha: indexed }));
  deps.readGit.mockImplementation(async (_project, id, scope) => gitPreview(id, scope, entries));
  const result = await createMekaLocalWorkspaceVcsReader(deps)('task', () => true);
  expect(deps.readGit).toHaveBeenCalledTimes(9);
  expect(result).toMatchObject({ kind: 'snapshot', gitCatalogueLimited: true });
  if (result.kind !== 'snapshot') throw new Error('Expected snapshot');
  expect(result.snapshot.repositories.filter(repo => repo.kind === 'git' && !repo.available)).toHaveLength(4);
});

it.each([
  { staged: false, code: ' M', sameParent: true, total: 1 },
  { staged: true, code: 'MM', sameParent: true, total: 1 },
  { staged: true, code: 'M ', sameParent: false, total: 1 },
])('reports one root pointer change with code $code from exact parent/child results', async ({ staged, code, sameParent, total }) => {
  const deps = makeDeps();
  const scopePath = normalModules[0]!.path;
  deps.readGit.mockImplementation(async (_project, id, scope) => {
    const base = gitPreview(id, scope, [normalModules[0]!]);
    if (scope) return { ...base, commitSha: 'c'.repeat(40), mekaParentCommitSha: sameParent ? parent : 'd'.repeat(40) };
    return staged ? {
      ...base, mekaTotal: 1,
      changes: [{ path: scopePath, indexStatus: 'M', worktreeStatus: ' ', kind: 'modified' }],
    } : base;
  });
  const result = await createMekaLocalWorkspaceVcsReader(deps)('task', () => true);
  if (result.kind !== 'snapshot') throw new Error('Expected snapshot');
  expect(result.snapshot.snapshots[1]).toMatchObject({
    total, truncated: !sameParent, changes: [expect.objectContaining({
      path: scopePath, code, action: code === 'MM' ? 'mekaStagedModified' : staged ? 'staged' : 'modified',
    })],
  });
  expect(result.snapshot.repositories[2]?.available).toBe(sameParent);
  expect(result.snapshot.snapshots[0]?.changes).toHaveLength(1);
});

it.each([null, 'new-router-revision'])('drops Git but retains local P4 when the in-flight Router revision changes to %s', async (next) => {
  const deps = makeDeps();
  const entered = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<unknown>();
  deps.readGit.mockImplementationOnce(async () => { entered.resolve(); return receipt.promise; });
  const read = createMekaLocalWorkspaceVcsReader(deps)('task', () => true);
  await entered.promise;
  deps.readRouterRevision.mockResolvedValue(next);
  receipt.resolve(gitPreview(bound.id));
  expect(await read).toMatchObject({ kind: 'snapshot', snapshot: {
    repositories: [{ kind: 'p4', available: true }, { kind: 'git', available: false }],
  } });
  expect(deps.readGit).toHaveBeenCalledTimes(1);
});

it.each([
  { provider: undefined, coverage: 'opened-only', truncated: true },
  { provider: 'partial', coverage: 'partial', truncated: true },
  { provider: 'complete', coverage: 'complete', truncated: false },
])('distinguishes an empty P4 result with $coverage coverage from a complete scan', async ({ provider, coverage, truncated }) => {
  const deps = makeDeps();
  deps.readP4.mockResolvedValue({ mekaWorkspaceDirectory: directory, staged: [], unstaged: [], mekaCoverage: provider });
  expect(await createMekaLocalWorkspaceVcsReader(deps)('task', () => true)).toMatchObject({
    kind: 'snapshot', p4Coverage: coverage, snapshot: { snapshots: [
      expect.objectContaining({ repositoryId: 'meka-local-p4', total: 0, truncated }),
      expect.anything(), expect.anything(), expect.anything(),
    ] },
  });
});

it('drops a pending snapshot when the current task has changed project or directory', async () => {
  const deps = makeDeps();
  deps.resolve.mockResolvedValueOnce(target).mockResolvedValueOnce({ ...target, directory: path.dirname(directory) });
  expect(await createMekaLocalWorkspaceVcsReader(deps)('task', () => true)).toEqual({ kind: 'unavailable' });
});
