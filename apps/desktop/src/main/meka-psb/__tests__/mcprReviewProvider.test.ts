import { describe, expect, it, vi } from 'vitest';
import type { McprCallRequest, McprCallResponse } from '../../../shared/mcpr-plugin-capability.js';
import { createMcprReviewProvider, readMekaReviewSubmittedReview } from '../mcprReviewProvider.js';
import type { RemoteProjectReviewPublishItem } from '../remoteProjectReviewProvider.js';

const instanceId = 'instance-1';
const childPath = 'modules/game';
const childTarget = 'mcpr:instance-1#modules/game';
const rootSha = 'a'.repeat(40);
const childSha = 'b'.repeat(40);
const instance = { id: instanceId, name: 'Game workspace', projectId: 'project-1', status: 'ready', gitRef: 'develop' };
const rootItem: RemoteProjectReviewPublishItem = {
  remoteProjectId: instanceId, selectedPaths: ['game.ts', childPath], submitTitle: 'GAME-12 Update gameplay',
  description: '- Update gameplay\n- Refresh the module reference', type: 'feat', branch: 'cindy-meka/feat/game-12',
};

function fixture(handler: (request: McprCallRequest) => McprCallResponse | Promise<McprCallResponse>) {
  const callPluginCapability = vi.fn(async (request: McprCallRequest) => handler(request));
  const provider = createMcprReviewProvider({ callPluginCapability });
  return { callPluginCapability, provider };
}

function ok(request: McprCallRequest, output: unknown): McprCallResponse {
  return { ok: true, contractVersion: 1, route: request.route, output };
}

const p4Marker = { kind: 'p4', changelistId: '6612134' };
const swarmReviewUrl = 'https://p4swarm.xindong.com/reviews/42';

describe('submitted review metadata', () => {
  it('projects approved Swarm URLs and preserves valid P4 and Git metadata', () => {
    const p4 = { ...p4Marker, reviewId: '42', shelfRevision: 'a'.repeat(64), jiraKey: 'GAME-42', submittedAt: 1796970146890 };
    expect(readMekaReviewSubmittedReview({ ...p4, reviewUrl: swarmReviewUrl + '/?token=fixture#secret',
      canonicalDir: '/private/workspace', p4Client: 'private-client' })).toEqual({ ...p4, reviewUrl: swarmReviewUrl });
    const git = { branch: 'feature/game-42', commitSha: rootSha, jiraKey: 'GAME-42' };
    expect(readMekaReviewSubmittedReview(git)).toEqual(git);
    expect(readMekaReviewSubmittedReview({ ...git, kind: 'git' })).toEqual({ ...git, kind: 'git' });
    expect(readMekaReviewSubmittedReview({ ...git, kind: 'other' })).toBeUndefined();
    expect(readMekaReviewSubmittedReview({ ...git, jiraKey: '/private/workspace' })).toEqual({ branch: git.branch, commitSha: rootSha });
  });

  it.each([0, 1, '0', '01', '-1', '1.5', '9007199254740992', '1e3', '1\n', '/private/workspace', undefined])(
    'rejects a P4 marker with changelist %s', changelistId => {
      expect(readMekaReviewSubmittedReview({ ...p4Marker, changelistId })).toBeUndefined();
    },
  );

  it.each([
    'http://p4swarm.xindong.com/reviews/42', 'file:///C:/Workspace/game', 'javascript:alert(42)',
    'https://user:fixture@p4swarm.xindong.com/reviews/42', 'https://@p4swarm.xindong.com/reviews/42',
    'https://p4swarm.xindong.com.example.test/reviews/42', 'https://p4swarm.xindong.com/redirect/reviews/42',
    'https://p4swarm.xindong.com/private/../reviews/42', 'https://p4swarm.xindong.com/reviews/%34%32',
    'https://p4swarm.xindong.com/reviews/0', 'https://p4swarm.xindong.com/reviews/9007199254740992',
    'https://p4swarm.xindong.com/reviews/43', 'C:\\Workspace\\game', '/Users/host/game', '//p4swarm.xindong.com/reviews/42',
  ])('strips unsafe or mismatched Swarm URL %s', reviewUrl => {
    expect(readMekaReviewSubmittedReview({ ...p4Marker, reviewId: '42', reviewUrl })).toEqual({ ...p4Marker, reviewId: '42' });
  });

  it.each([0, -1, 1.5, '123', Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])('strips invalid optional metadata with timestamp %s', submittedAt => {
    expect(readMekaReviewSubmittedReview({ ...p4Marker, reviewId: '01', shelfRevision: 'C:\\Workspace\\game',
      jiraKey: '/Users/host/game', submittedAt })).toEqual(p4Marker);
  });
});

describe('MCPRouter remote project review provider', () => {
  it('lists ready roots with one account capability call and no Git scans', async () => {
    const { provider, callPluginCapability } = fixture(request => ok(request, {
      instances: [instance, { ...instance, id: 'provisioning', status: 'provisioning' },
        { ...instance, id: 'known-origin', repoUrl: 'https://git.example/team/game.git' }],
    }));

    await expect(provider.listAddableRoots()).resolves.toEqual([
      { remoteProjectId: instanceId, displayName: 'Game workspace', repoKey: 'mcpr:instance-1', branch: 'develop' },
      { remoteProjectId: 'known-origin', displayName: 'Game workspace', repoKey: 'gitlab:team/game', branch: 'develop' },
    ]);
    expect(callPluginCapability).toHaveBeenCalledExactlyOnceWith({
      route: 'project-instances.list', input: {}, scope: 'account', contractVersion: 1,
    });
  });

  it('scans the root and initialized submodules concurrently and isolates a failed child', async () => {
    const policy = { branchPrefix: 'cindy-meka', allowedTypes: ['feat', 'fix'], targetBranch: 'main' };
    let pendingPreviews = 0;
    let peakPreviews = 0;
    const { provider, callPluginCapability } = fixture(async request => {
      if (request.route === 'git.submit.status') return ok(request, {
        policy, current: { branch: 'develop', detached: false },
        submodules: [
          { path: childPath, url: 'git@git.example:team/game-module.git', initialized: true, detached: true, targetBranch: 'module-main' },
          { path: 'modules/broken', url: 'ssh://git@git.example/team/broken.git', initialized: true },
          { path: 'modules/missing', url: 'https://git.example/team/missing.git', initialized: false },
        ],
      });
      expect(request.route).toBe('git.preview');
      pendingPreviews++;
      peakPreviews = Math.max(peakPreviews, pendingPreviews);
      await Promise.resolve();
      pendingPreviews--;
      const { submodulePath } = request.input as { submodulePath?: string };
      if (submodulePath === 'modules/broken') throw new Error('raw response with token');
      return submodulePath
        ? ok(request, { changes: [{ path: 'new.ts', indexStatus: '?', worktreeStatus: '?', kind: 'untracked' }] })
        : ok(request, { instance, behind: 2, activeTurnCount: 1, changes: [
          { path: 'game.ts', kind: 'conflicted', indexStatus: 'U', worktreeStatus: 'U' },
          { path: 'removed.ts', kind: 'deleted' },
          { path: 'renamed.ts', originalPath: 'old.ts', kind: 'renamed' },
        ] });
    });

    const scan = await provider.scanProjectRepos(instanceId);
    expect(scan.policy).toEqual(policy);
    expect(scan.candidates).toMatchObject([
      {
        targetType: 'mcpr_remote_git', targetKey: 'mcpr:instance-1', repoKey: 'mcpr:instance-1',
        displayName: 'Game workspace', repoKind: 'git_root', rootCheckout: true, vcsState: 'ready',
        branch: 'develop', targetBranch: 'main', detachedHead: false, behindCount: 2, workspaceBusy: true, hasChanges: true,
        changedFiles: [
          { path: 'game.ts', action: 'edit', conflict: true }, { path: 'removed.ts', action: 'delete' },
          { path: 'old.ts', action: 'delete', movedFile: 'renamed.ts' }, { path: 'renamed.ts', action: 'add', movedFile: 'old.ts' },
        ],
      },
      {
        targetKey: childTarget, repoKey: 'gitlab:team/game-module', repoKind: 'git_submodule',
        rootCheckout: false, vcsState: 'ready', detachedHead: true, targetBranch: 'module-main',
        changedFiles: [{ path: 'new.ts', action: 'add' }],
      },
      { targetKey: 'mcpr:instance-1#modules/broken', vcsState: 'error', scanError: expect.any(String), scanErrorDetails: { layer: 'mcpr_gateway' }, changedFiles: [] },
      { targetKey: 'mcpr:instance-1#modules/missing', vcsState: 'uninitialized', changedFiles: [] },
    ]);
    expect(peakPreviews).toBe(3);
    expect(callPluginCapability.mock.calls.map(([request]) => [request.route, request.scope, request.input])).toEqual([
      ['git.submit.status', 'selected-instance', { instanceId }],
      ['git.preview', 'selected-instance', { instanceId }],
      ['git.preview', 'selected-instance', { instanceId, submodulePath: childPath }],
      ['git.preview', 'selected-instance', { instanceId, submodulePath: 'modules/broken' }],
    ]);
  });

  it.each([true, false])('validates submitted review metadata and annotates both rename paths (exact: %s)', async requireExactScope => {
    const branch = 'cindy-meka/feature/game-42';
    const mergeRequestUrl = 'https://git.example/team/game/-/merge_requests/42';
    const review = { branch, targetBranch: 'develop', commitSha: childSha.toUpperCase(), submittedAt: 1796970146890 };
    const invalidReviews = [
      { ...review, branch: '' }, { ...review, branch: 'refs/../secret' }, { ...review, branch: '/home/private' },
      { ...review, branch: 'a\nb' }, { ...review, branch: 'feature/.bad.lock' }, { ...review, commitSha: 'invalid' },
    ];
    const changes = [
      { path: 'renamed.ts', originalPath: 'old.ts', kind: 'renamed',
        submittedReview: { ...review, mergeRequestUrl: mergeRequestUrl + '?token=hidden#anchor', canonicalDir: '/private/workspace' } },
      { path: 'edited.ts', kind: 'modified', submittedReview: { ...review, targetBranch: 'branch with space',
        mergeRequestUrl: 'https://user:secret@git.example/team/game/-/merge_requests/42', mergeRequestIid: '42', submittedAt: -1 } },
      { path: 'deleted.ts', kind: 'deleted', submittedReview: { ...review, mergeRequestIid: '0',
        mergeRequestUrl: 'http://git.example/team/game/-/merge_requests/42', submittedAt: 1.5 } },
      ...invalidReviews.map((submittedReview, index) => ({ path: 'invalid-' + index, kind: 'modified', submittedReview })),
      { path: 'p4.ts', kind: 'modified', submittedReview: p4Marker },
      { path: 'legacy.ts', kind: 'modified' },
    ];
    const { provider } = fixture(request => ok(request, request.route === 'git.submit.status' ? {} :
      { instance, changes, mekaExactScope: '.', mekaTotal: changes.length }));
    const { candidates: [root] } = await provider.scanProjectRepos(instanceId, { requireExactScope });
    const expectedReview = { ...review, commitSha: childSha, mergeRequestUrl, mergeRequestIid: '42' };
    expect(root.changedFiles.slice(0, 4)).toEqual([
      { path: 'old.ts', action: 'delete', movedFile: 'renamed.ts', submittedReview: expectedReview },
      { path: 'renamed.ts', action: 'add', movedFile: 'old.ts', submittedReview: expectedReview },
      { path: 'edited.ts', action: 'edit', submittedReview: { branch, commitSha: childSha, mergeRequestIid: '42' } },
      { path: 'deleted.ts', action: 'delete', submittedReview: { branch, targetBranch: 'develop', commitSha: childSha } },
    ]);
    expect(root.changedFiles.slice(4).every(file => !('submittedReview' in file))).toBe(true);
  });

  it('reads a single file diff at root and submodule scopes', async () => {
    const { provider, callPluginCapability } = fixture(request => ok(request, { path: 'game.ts', diff: '+changed\n' }));
    await expect(provider.readFileDiff(instanceId, 'game.ts')).resolves.toEqual({ diff: '+changed\n' });
    await expect(provider.readFileDiff(instanceId, 'game.ts', childPath)).resolves.toEqual({ diff: '+changed\n' });
    expect(callPluginCapability.mock.calls.map(([request]) => [request.route, request.scope, request.input])).toEqual([
      ['git.diff', 'selected-instance', { instanceId, path: 'game.ts' }],
      ['git.diff', 'selected-instance', { instanceId, path: 'game.ts', submodulePath: childPath }],
    ]);
  });

  it('bounds UTF-8 diff content, recognizes binary and rejects invalid paths before calling the router', async () => {
    const { provider, callPluginCapability } = fixture(request => {
      const { path } = request.input as { path: string };
      return ok(request, { path, diff: path === 'asset.png' ? 'GIT binary patch\nliteral 123\n' : 'x' + '🙂'.repeat(16384) });
    });
    await expect(provider.readFileDiff(instanceId, 'asset.png')).resolves.toEqual({ diff: '', binary: true });
    await expect(provider.readFileDiff(instanceId, 'large.txt')).resolves.toEqual({ diff: 'x' + '🙂'.repeat(16383), truncated: true });
    await expect(provider.readFileDiff(instanceId, '../outside')).rejects.toThrow('远程仓库文件路径无效');
    await expect(provider.readFileDiff(instanceId, 'game.ts', '../outside')).rejects.toThrow('远程仓库文件路径无效');
    await expect(provider.readFileDiff(instanceId, ' game.ts')).rejects.toThrow('远程仓库文件路径无效');
    await expect(provider.readFileDiff(instanceId, '*.ts')).rejects.toThrow('远程仓库文件路径无效');
    expect(callPluginCapability).toHaveBeenCalledTimes(2);
  });

  it('publishes exact paths child first, retains the multiline MR body, and parses the matching receipt', async () => {
    const root = { branch: 'feature/game', targetBranch: 'main', commitSha: rootSha,
      mergeRequest: { created: true, url: 'https://git.example/team/game/-/merge_requests/81' } };
    const child = { path: childPath, branch: 'feature/module', targetBranch: 'module-main', commitSha: childSha,
      mergeRequest: { created: true, url: 'https://git.example/team/game-module/-/merge_requests/42?query=discarded' } };
    const { provider, callPluginCapability } = fixture(request => ok(request, {
      status: 'submitted', ...root, ...((request.input as { submodulePath?: string }).submodulePath ? { submodule: child } : {}),
    }));
    const descriptionPrefix = '- Child change\n- ';
    const descriptionTail = 'x'.repeat(999 - descriptionPrefix.length);
    const description = descriptionPrefix.replace('\n', '\r\n') + descriptionTail + '🙂';
    const receipts = await provider.publishReview([rootItem, {
      ...rootItem, submodulePath: childPath, submoduleTargetBranch: 'module-main',
      selectedPaths: ['new.ts', 'old.ts'], submitTitle: 'T'.repeat(254) + '🙂', description, message: 'Update module',
    }]);

    expect(callPluginCapability.mock.calls.map(([request]) => [request.route, request.scope, request.input])).toEqual([
      ['git.submit', 'selected-instance', {
        instanceId, submodulePath: childPath, submoduleTargetBranch: 'module-main', paths: ['new.ts', 'old.ts'],
        requireExactScope: true, title: 'T'.repeat(254), description: descriptionPrefix + descriptionTail,
        message: 'Update module', type: 'feat', branch: 'cindy-meka/feat/game-12',
      }],
      ['git.submit', 'selected-instance', {
        instanceId, paths: ['game.ts', childPath], requireExactScope: true, title: rootItem.submitTitle,
        description: rootItem.description, message: rootItem.submitTitle, type: 'feat', branch: 'cindy-meka/feat/game-12',
        submoduleGitlinks: { [childPath]: childSha },
      }],
    ]);
    expect(receipts).toEqual([
      { remoteProjectId: instanceId, submodulePath: childPath, repoKey: 'gitlab:team/game-module', mergeRequestIid: 42,
        mergeRequestUrl: 'https://git.example/team/game-module/-/merge_requests/42', sourceBranch: 'feature/module',
        targetBranch: 'module-main', commitSha: childSha },
      { remoteProjectId: instanceId, repoKey: 'gitlab:team/game', mergeRequestIid: 81,
        mergeRequestUrl: 'https://git.example/team/game/-/merge_requests/81', sourceBranch: 'feature/game',
        targetBranch: 'main', commitSha: rootSha },
    ]);
  });

  it('sends only selected gitlinks from the same instance using paths relative to each parent', async () => {
    const nestedPath = childPath + '/vendor/lib';
    const { provider, callPluginCapability } = fixture(request => {
      const { submodulePath } = request.input as { submodulePath?: string };
      const root = { branch: 'feature/game', targetBranch: 'main', commitSha: rootSha,
        mergeRequest: { url: 'https://git.example/team/game/-/merge_requests/81' } };
      return ok(request, { status: 'submitted', ...root, ...(submodulePath ? {
        submodule: { ...root, path: submodulePath, commitSha: childSha.toUpperCase() },
      } : {}) });
    });
    await provider.publishReview([
      { ...rootItem, selectedPaths: ['game.ts'] },
      { ...rootItem, remoteProjectId: 'another-instance' },
      { ...rootItem, submodulePath: childPath, submoduleTargetBranch: 'main', selectedPaths: ['vendor/lib'] },
      { ...rootItem, submodulePath: nestedPath, submoduleTargetBranch: 'main', selectedPaths: ['lib.ts'] },
    ]);
    const [nested, child, root, otherRoot] = callPluginCapability.mock.calls.map(([request]) => request.input);
    expect(nested).toMatchObject({ submodulePath: nestedPath });
    expect(nested).not.toHaveProperty('submoduleGitlinks');
    expect(child).toMatchObject({ submodulePath: childPath, submoduleGitlinks: { 'vendor/lib': childSha } });
    expect(root).not.toHaveProperty('submoduleGitlinks');
    expect(otherRoot).not.toHaveProperty('submoduleGitlinks');
  });

  it('translates a session-open blocker and stops before publishing the parent', async () => {
    const { provider, callPluginCapability } = fixture(request => ok(request, {
      status: 'blocked', reason: 'session-open', message: 'Internal status detail', retryable: true,
    }));
    await expect(provider.publishReview([rootItem, { ...rootItem, submodulePath: childPath, submoduleTargetBranch: 'module-main' }]))
      .rejects.toMatchObject({ details: { suggestedActions: ['请先结束该远程项目上的活跃 Worker 后再提审'] } });
    expect(callPluginCapability).toHaveBeenCalledTimes(1);
  });

  it.each([
    { current: { branch: 'develop' }, allowedTypes: ['fix', 'feature'], expectedType: 'feature' },
    { current: { detached: true, branch: 'cindy-meka/feature/old' }, allowedTypes: ['fix'], expectedType: 'fix' },
    { current: {}, allowedTypes: [], expectedType: 'feature' },
    { current: { branch: 'cindy-meka/feature/game-12' }, allowedTypes: ['feature'], expectedType: 'feature' },
  ])('uses the checkout and allowed types when publishing from $current', async ({ current, allowedTypes, expectedType }) => {
    const branch = 'cindy-meka/feature/game-12';
    const { provider, callPluginCapability } = fixture(request => ok(request, request.route === 'git.submit.status'
      ? { policy: { branchPrefix: 'cindy-meka', allowedTypes }, current }
      : { status: 'submitted', branch, targetBranch: 'main', commitSha: rootSha,
        mergeRequest: { url: 'https://git.example/team/game/-/merge_requests/81' } }));
    await provider.publishReview([{ ...rootItem, type: undefined, branch: undefined }]);
    expect(callPluginCapability.mock.calls.map(([request]) => request.route)).toEqual(['git.submit.status', 'git.submit']);
    const input = callPluginCapability.mock.lastCall![0].input;
    expect(input).not.toHaveProperty('branch');
    expect(input).toHaveProperty('type', expectedType);
  });

  it('uses the submodule target policy and lets the runtime resolve an unreported child target', async () => {
    const secondPath = 'modules/other';
    const { provider, callPluginCapability } = fixture(request => {
      if (request.route === 'git.submit.status') return ok(request, {
        policy: { allowedTypes: ['feature'], targetBranch: 'root-main' },
        submodules: [
          { path: childPath, branch: 'child-work', policy: { targetBranch: 'child-stable' } },
          { path: secondPath, branch: 'other-work' },
        ],
      });
      const { submodulePath: path } = request.input as { submodulePath: string };
      return ok(request, { status: 'submitted', submodule: { path, branch: 'cindy-meka/feature/game-12',
        targetBranch: path === childPath ? 'child-stable' : 'other-main', commitSha: childSha,
        mergeRequest: { url: 'https://git.example/team/game-module/-/merge_requests/42' } } });
    });
    await provider.publishReview([childPath, secondPath].map(submodulePath => ({
      ...rootItem, type: undefined, branch: undefined, submodulePath,
    })));
    expect(callPluginCapability.mock.calls.map(([request]) => request.route)).toEqual(['git.submit.status', 'git.submit', 'git.submit']);
    expect(callPluginCapability.mock.calls[1][0].input).toMatchObject({ type: 'feature', submoduleTargetBranch: 'child-stable' });
    expect(callPluginCapability.mock.lastCall![0].input).not.toHaveProperty('submoduleTargetBranch');
  });

  it('retains the capability error and diagnostics after redacting the authorization value', async () => {
    const { provider } = fixture(request => ok(request, {
      status: 'blocked', error: { code: 'branch-required', message: 'Missing Jira key for src/game.ts\nAuthorization: Bearer private-value',
        details: { remoteNotices: ['remote: Jira key required'], stderrTail: 'hook declined', exitCode: 1, conflictingPaths: ['src/game.ts'] } },
    }));
    await expect(provider.publishReview([rootItem])).rejects.toMatchObject({
      details: { code: 'branch-required', summary: 'Missing Jira key for src/game.ts\nAuthorization: [redacted]',
        cause: { exitCode: 1, remoteNotices: ['remote: Jira key required'], stderrTail: 'hook declined', conflictingPaths: ['src/game.ts'] },
        suggestedActions: ['当前分支不是提审分支，请指定提交类型或提审分支'] },
    });
  });

  it('calls the instance-scoped compare, fetch, range diff, and execution routes', async () => {
    const { provider, callPluginCapability } = fixture(request => ok(request, request.route.startsWith('git.exec.') ? { executed: true } : {}));
    const selection = { instanceId, submodulePath: childPath };
    await provider.compare({ ...selection, targetBranch: 'release' });
    await provider.fetch(selection);
    await provider.diff({ ...selection, baseRef: 'release', headRef: 'HEAD', mode: 'stat' });
    await provider.execRead({ ...selection, subcommand: 'status', args: ['--short'] });
    await provider.execWrite({ ...selection, subcommand: 'fetch' });
    expect(callPluginCapability.mock.calls.map(([request]) => [request.route, request.scope, request.input])).toEqual([
      ['git.compare', 'selected-instance', { ...selection, targetBranch: 'release' }],
      ['git.fetch', 'selected-instance', selection],
      ['git.diff', 'selected-instance', { ...selection, baseRef: 'release', headRef: 'HEAD', mode: 'stat' }],
      ['git.exec.read', 'selected-instance', { ...selection, subcommand: 'status', args: ['--short'] }],
      ['git.exec.write', 'selected-instance', { ...selection, subcommand: 'fetch' }],
    ]);
  });

  it.each(['read', 'write'] as const)('returns the complete Git %s execution result for a non-zero exit', async access => {
    const result = { executed: true, ok: false, exitCode: 1, signal: null, timedOut: false, stdout: 'a'.repeat(16_000),
      stderr: 'b'.repeat(16_000), stdoutTruncated: false, stderrTruncated: true, durationMs: 342, scope: 'working-copy', subcommand: 'reset' };
    const { provider, callPluginCapability } = fixture(request => ok(request, result));
    const input = { instanceId, subcommand: 'reset', args: ['--hard'] };
    await expect(access === 'write' ? provider.execWrite({ ...input, confirmedDestructive: true }) : provider.execRead(input)).resolves.toEqual(result);
    expect(callPluginCapability.mock.lastCall?.[0].input).toEqual(access === 'write' ? { ...input, confirmedDestructive: true } : input);
  });

  it('preserves the top-level diagnostics from a rejected GitLab push', async () => {
    const { provider } = fixture(request => ok(request, {
      status: 'blocked', reason: 'push-denied', message: 'GitLab rejected the push',
      diagnostics: { remoteNotices: ['remote: Jira key is required'], rawPushStderrTail: 'pre-receive hook declined' },
    }));
    await expect(provider.publishReview([rootItem])).rejects.toMatchObject({ details: { code: 'push-denied',
      cause: { remoteNotices: ['remote: Jira key is required'], stderrTail: 'pre-receive hook declined' } } });
  });

  it('forwards validated review metadata to git.submit', async () => {
    const metadata = { jiraKey: 'GAME-12', jiraTitle: 'Gameplay 50% | map=a,b --- title', summary: 'Update 50% | map=a,b --- game',
      reviewers: ['reviewer+tags@example.test'] };
    const { provider, callPluginCapability } = fixture(request => ok(request, {
      status: 'blocked', reason: 'push-denied', message: 'GitLab rejected the push',
    }));
    const body = 'Body 50% | map=a,b --- text\nSecond line.';
    const description = body + '\n' + '界'.repeat(999 - body.length);
    await expect(provider.publishReview([{ ...rootItem, ...metadata, description }])).rejects.toMatchObject({ details: { code: 'push-denied' } });
    expect(callPluginCapability.mock.lastCall?.[0].input).toMatchObject({ ...metadata, description });
    expect(callPluginCapability.mock.lastCall?.[0].input).not.toHaveProperty('authorEmail');
    callPluginCapability.mockClear();
    await expect(provider.publishReview([{ ...rootItem, ...metadata, description: description + '更新' }])).rejects.toMatchObject({
      details: { code: 'MCPR_REVIEW_DESCRIPTION_TOO_LONG', stage: 'preflight' },
    });
    expect(callPluginCapability).not.toHaveBeenCalled();
  });

  it('reads nested preview and diff failures, including the safe session-open message signature', async () => {
    const { provider } = fixture(request => {
      if (request.route === 'git.submit.status') return ok(request, { current: { branch: 'develop' } });
      if (request.route === 'git.preview') return ok(request, { ok: false, blocked: { reason: 'submodule-dirty' } });
      return ok(request, { blocked: { message: 'Close the active Cindy remote task before continuing at C:/private/path' } });
    });
    const { candidates } = await provider.scanProjectRepos(instanceId);
    expect(candidates[0]).toMatchObject({ vcsState: 'error', scanError: expect.stringContaining('submodule-dirty') });
    await expect(provider.readFileDiff(instanceId, 'game.ts')).rejects.toMatchObject({ message: expect.stringContaining('C:/private/path'), details: { suggestedActions: ['请先结束该远程项目上的活跃 Worker 后再提审'] } });
  });

  it('validates every selected scope before publishing and refuses to use a parent MR as a child receipt', async () => {
    const { provider, callPluginCapability } = fixture(request => ok(request, {
      status: 'submitted', branch: 'feat/game', targetBranch: 'main', commitSha: rootSha,
      mergeRequest: { created: true, url: 'https://git.example/team/game/-/merge_requests/81' },
    }));
    await expect(provider.publishReview([{ ...rootItem, submodulePath: childPath }, { ...rootItem, selectedPaths: [] }]))
      .rejects.toThrow('每个远程仓库须选择 1 至 128 个文件');
    expect(callPluginCapability).not.toHaveBeenCalled();
    await expect(provider.publishReview([{ ...rootItem, submodulePath: childPath }]))
      .rejects.toThrow('未返回可核验的 GitLab 合并请求');
  });
});

const originalMr = 'https://git.example/team/game/-/merge_requests/81';
const originalBranch = 'cindy-meka/feat/game-12';
const appendItem = { ...rootItem, existingBranch: originalBranch, expectedMergeRequestUrl: originalMr };
const appendReceipt = {
  status: 'submitted', branch: originalBranch, targetBranch: 'main', baseSha: rootSha,
  committed: true, pushed: true, commitSha: childSha, mergeRequest: { created: false, iid: 81, url: originalMr },
};

it('appends exact paths to the original branch and verifies the original MR and new commit', async () => {
  const { provider, callPluginCapability } = fixture(request => ok(request, appendReceipt));
  await expect(provider.publishReview([appendItem])).resolves.toMatchObject([{
    mergeRequestUrl: originalMr, mergeRequestIid: 81, sourceBranch: originalBranch, commitSha: childSha,
  }]);
  expect(callPluginCapability).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ route: 'git.submit', input: {
    instanceId, paths: rootItem.selectedPaths, requireExactScope: true, branch: originalBranch, expectedMergeRequestUrl: originalMr,
    title: rootItem.submitTitle, description: rootItem.description, message: rootItem.submitTitle,
  } }));
  expect(callPluginCapability.mock.lastCall?.[0].input).not.toHaveProperty('type');
});

it.each([true, false, undefined])('negotiates the expected append SHA when support is %s', async expectedAppendSha => {
  const { provider, callPluginCapability } = fixture(request => ok(request, request.route === 'git.submit.status'
    ? { capabilities: { expectedAppendSha } } : appendReceipt));
  await expect(provider.publishReview([{ ...appendItem, expectedAppendSha: rootSha }])).resolves.toMatchObject([{ commitSha: childSha }]);
  expect(callPluginCapability.mock.calls.map(([request]) => request.route)).toEqual(['git.submit.status', 'git.submit']);
  const input = callPluginCapability.mock.lastCall?.[0].input;
  expect(input).toMatchObject({ branch: originalBranch, expectedMergeRequestUrl: originalMr });
  if (expectedAppendSha) expect(input).toHaveProperty('expectedAppendSha', rootSha);
  else expect(input).not.toHaveProperty('expectedAppendSha');
});

it('does not send an invalid SHA or query support for it', async () => {
  const { provider, callPluginCapability } = fixture(request => ok(request, appendReceipt));
  await provider.publishReview([{ ...appendItem, expectedAppendSha: rootSha.toUpperCase() }]);
  expect(callPluginCapability).toHaveBeenCalledOnce();
  expect(callPluginCapability.mock.lastCall?.[0].input).not.toHaveProperty('expectedAppendSha');
});

it('reports a source branch change with a retryable message', async () => {
  const { provider } = fixture(request => ok(request, request.route === 'git.submit.status'
    ? { capabilities: { expectedAppendSha: true } } : { status: 'blocked', reason: 'remote-ahead' }));
  await expect(provider.publishReview([{ ...appendItem, expectedAppendSha: rootSha }])).rejects.toThrow('请同步分支后重新提审');
});

it('uses the PSB-bound MR URL when MCPRouter confirms an append but omits the URL', async () => {
  const { provider } = fixture(request => ok(request, { ...appendReceipt, mergeRequest: { created: false } }));
  await expect(provider.publishReview([appendItem])).resolves.toMatchObject([{
    mergeRequestUrl: originalMr, mergeRequestIid: 81, sourceBranch: originalBranch, commitSha: childSha,
  }]);
  await expect(provider.publishReview([rootItem])).rejects.toThrow('未返回可核验的 GitLab 合并请求');
});

it.each([
  [{ mergeRequest: { url: originalMr.replace('/81', '/82') } }, '与原合并请求不匹配'],
  [{ mergeRequest: { url: originalMr.replace('team/game', 'team/other') } }, '与原合并请求不匹配'],
  [{ mergeRequest: { url: originalMr, iid: 82 } }, '与原合并请求不匹配'],
  [{ mergeRequest: { url: originalMr, created: true } }, '与原合并请求不匹配'],
  [{ branch: 'cindy-meka/feat/other' }, '与原合并请求不匹配'],
  [{ commitSha: rootSha }, '未确认原合并请求源分支的新提交'],
  [{ committed: false }, '未确认原合并请求源分支的新提交'],
  [{ mergeRequest: { created: true } }, '未返回可核验的 GitLab 合并请求'],
  [{ mergeRequest: { created: false, url: null } }, '未返回可核验的 GitLab 合并请求'],
  [{ mergeRequest: { created: false, iid: 82 } }, '与原合并请求不匹配'],
  [{ mergeRequest: { created: false }, branch: 'cindy-meka/feat/other' }, '与原合并请求不匹配'],
  [{ mergeRequest: { created: false }, commitSha: rootSha }, '未确认原合并请求源分支的新提交'],
])('rejects an unverifiable append receipt (%j)', async (patch, expected) => {
  const { provider } = fixture(request => ok(request, { ...appendReceipt, ...patch }));
  await expect(provider.publishReview([appendItem])).rejects.toThrow(expected);
});

it('rejects incomplete and unsafe append requests before contacting MCPRouter', async () => {
  const { provider, callPluginCapability } = fixture(request => ok(request, appendReceipt));
  await expect(provider.publishReview([{ ...appendItem, existingBranch: undefined }])).rejects.toThrow('请同时提供');
  await expect(provider.publishReview([{ ...appendItem, expectedMergeRequestUrl: originalMr + '?secret=hidden' }]))
    .rejects.toThrow('原合并请求链接无效');
  expect(callPluginCapability).not.toHaveBeenCalled();
});

it('verifies the submodule MR receipt for an append before publishing its parent', async () => {
  const childMr = 'https://git.example/team/game-module/-/merge_requests/42';
  const childBranch = 'cindy-meka/feat/module-12';
  const { provider, callPluginCapability } = fixture(request => {
    const scope = request.input as { submodulePath?: string };
    return ok(request, scope.submodulePath ? {
      ...appendReceipt, branch: childBranch, mergeRequest: { created: false },
      submodule: { path: childPath, branch: childBranch, targetBranch: 'module-main', commitSha: childSha,
        mergeRequest: { created: false, iid: 42, url: childMr } },
    } : appendReceipt);
  });
  await expect(provider.publishReview([appendItem, { ...appendItem, branch: undefined, submodulePath: childPath,
    submoduleTargetBranch: 'module-main', existingBranch: childBranch, expectedMergeRequestUrl: childMr, selectedPaths: ['new.ts'],
  }])).resolves.toMatchObject([{ submodulePath: childPath, mergeRequestIid: 42 }, { mergeRequestIid: 81 }]);
  expect(callPluginCapability.mock.calls.map(([request]) => request.input)).toMatchObject([
    { submodulePath: childPath, branch: childBranch, expectedMergeRequestUrl: childMr },
    { branch: originalBranch, expectedMergeRequestUrl: originalMr },
  ]);
});
