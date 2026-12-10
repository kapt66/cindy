import { describe, expect, it, vi } from 'vitest';
import type { McprCallRequest, McprCallResponse } from '../../../shared/mcpr-plugin-capability.js';
import { createMcprReviewProvider } from '../mcprReviewProvider.js';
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
          { path: childPath, url: 'git@git.example:team/game-module.git', initialized: true, detached: true },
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
        rootCheckout: false, vcsState: 'ready', detachedHead: true, changedFiles: [{ path: 'new.ts', action: 'add' }],
      },
      { targetKey: 'mcpr:instance-1#modules/broken', vcsState: 'error', scanError: '无法读取远程仓库改动', changedFiles: [] },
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

  it('translates a session-open blocker and stops before publishing the parent', async () => {
    const { provider, callPluginCapability } = fixture(request => ok(request, {
      status: 'blocked', reason: 'session-open', message: 'Internal status detail', retryable: true,
    }));
    await expect(provider.publishReview([rootItem, { ...rootItem, submodulePath: childPath }]))
      .rejects.toThrow('请先结束该远程项目上的活跃 Worker 后再提审');
    expect(callPluginCapability).toHaveBeenCalledTimes(1);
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
