/**
 * VCS 同步与文件差异的共享契约测试（2026-12-03）。
 *
 * 测试价值
 * - 生产入口与可观察结果：main 的 `readMekaVcsRequest` 决定 fetch/push/readFileDiff 是否被受理；
 *   `parseMekaVcsRepositorySnapshot` 决定「落后条数」是否有真实数字；`parseMekaVcsFileDiffOperationResult`
 *   决定右侧 Diff 面板是否拿到内容。错一处就是「按钮点了没反应 / 计数编 0 / 面板空白」。
 * - Bug／规则依据：PSB `remote-workspace-vcs.ts` 的 action 闭集、push 必须 confirm、ahead/behind
 *   缺省不补 0、diff 只接受单个安全相对路径。
 * - 最小失败输入：push 缺 confirm、diff 路径 `../x`、ahead 为字符串、diff 结果路径不一致。
 * - tier：unit（纯函数）。
 */

import { describe, expect, it } from 'vitest';

import {
  mekaVcsRepositoryView,
  parseMekaVcsCatalogue,
  parseMekaVcsFileDiffOperationResult,
  parseMekaVcsRepositorySnapshot,
  readMekaVcsRequest,
} from '../meka-workspace-vcs';

describe('VCS 请求闭集（fetch/push/readFileDiff）', () => {
  it('fetch 与 pull 不带 confirm；push 必须 confirm:true', () => {
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'fetch',
    })).toEqual({ workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'fetch' });
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'pull',
    })).toEqual({ workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'pull' });
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'push', confirm: true,
    })).toEqual({ workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'push', confirm: true });
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'push',
    })).toBeNull();
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'fetch', confirm: true,
    })).toBeNull();
  });

  it('rescan 可省略仓库（全仓重新发现），带仓库时归一化；不接受多余字段', () => {
    expect(readMekaVcsRequest({ workspaceId: 'ws-1', action: 'rescan' })).toEqual({
      workspaceId: 'ws-1', action: 'rescan',
    });
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', action: 'rescan', repositoryId: 'git:repo',
    })).toEqual({ workspaceId: 'ws-1', action: 'rescan', repositoryId: 'git:repo' });
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', action: 'rescan', repositoryId: 'git:repo', confirm: true,
    })).toBeNull();
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', action: 'rescan', repositoryId: '',
    })).toBeNull();
  });

  it('deleteFile 只接受单文件 + 用户看到的那一行动作；拒绝多余字段/坏路径', () => {
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'deleteFile',
      path: 'src/new.ts', expectedAction: 'untracked', expectedCode: '??',
    })).toEqual({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'deleteFile',
      path: 'src/new.ts', expectedAction: 'untracked', expectedCode: '??',
    });
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'deleteFile',
      path: 'src/new.ts', expectedAction: 'untracked',
    })).not.toBeNull();
    for (const bad of [
      { expectedAction: 'unknown' },
      { path: '../x' },
      { path: '.git/config' },
      { expectedCode: '' },
      { confirm: true },
    ]) {
      expect(readMekaVcsRequest({
        workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'deleteFile',
        path: 'src/new.ts', expectedAction: 'untracked', ...bad,
      })).toBeNull();
    }
  });

  it('readFileDiff 只接受仓库相对安全路径（拒绝绝对路径、反斜杠与 .. 段）', () => {
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'readFileDiff', path: 'src/a.ts',
    })).toEqual({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'readFileDiff', path: 'src/a.ts',
    });
    for (const path of [
      '/etc/passwd', 'C:\\x', '../x', 'a/../../b', 'a\\b', '',
      '.git/config', '.psb/x', 'psb-share/x', 'CON', 'a./b', 'a /b', 'a:b',
      Array.from({ length: 65 }, (_, index) => `d${index}`).join('/'),
    ]) {
      expect(readMekaVcsRequest({
        workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'readFileDiff', path,
      })).toBeNull();
    }
    // P4 特有的 # @ % * / ... 额外拒绝；Git 文件名允许它们。
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'p4:repo', action: 'readFileDiff', path: 'src/a#b.ts',
    })).toBeNull();
    expect(readMekaVcsRequest({
      workspaceId: 'ws-1', repositoryId: 'git:repo', action: 'readFileDiff', path: 'src/a#b.ts',
    })).not.toBeNull();
  });
});

const CATALOGUE_BODY = {
  workspaceId: 'ws-1',
  readMode: 'catalog',
  singleRepositorySnapshot: true,
  status: 'ready',
  repositories: [{
    id: 'git:saga2_server', kind: 'git', label: 'saga2_server', relPath: 'saga2_server',
    state: 'ok', rootCheckout: true,
  }],
  filesSupported: true,
  verifiedGitRevert: true,
  repositorySyncActions: ['fetch', 'pull', 'push'],
  fileDiff: true,
  aheadBehind: true,
} as const;

describe('VCS 能力标志与 ahead/behind', () => {
  it('目录透传同步能力 / diff / ahead-behind；旧 PSB 缺省不伪造', () => {
    expect(parseMekaVcsCatalogue(CATALOGUE_BODY, 'ws-1')).toMatchObject({
      kind: 'catalogue',
      repositorySyncActions: ['fetch', 'pull', 'push'],
      fileDiff: true,
      aheadBehind: true,
    });
    const { repositorySyncActions: _a, fileDiff: _b, aheadBehind: _c, ...old } = CATALOGUE_BODY;
    expect(parseMekaVcsCatalogue(old, 'ws-1')).toMatchObject({ kind: 'catalogue' });
    expect(parseMekaVcsCatalogue(old, 'ws-1')).not.toHaveProperty('repositorySyncActions');
    expect(parseMekaVcsCatalogue({
      ...CATALOGUE_BODY, repositorySyncActions: ['fetch', 'fetch'],
    }, 'ws-1')).toBeNull();
  });

  it('partial 目录仍保留客户端能力标志（大工作区不误报版本/分支不可用）', () => {
    expect(parseMekaVcsCatalogue({
      workspaceId: 'ws-1', readMode: 'catalog', singleRepositorySnapshot: true, status: 'ready',
      partial: true,
      repositories: [{
        id: 'git:repo', kind: 'git', label: 'repo', relPath: 'repo', state: 'ok',
      }],
      filesSupported: true, verifiedGitRevert: true,
      repositoryRevisions: true, verifiedGitBranchSwitch: true,
      repositorySyncActions: ['fetch', 'pull', 'push'], fileDiff: true, aheadBehind: true,
    }, 'ws-1')).toMatchObject({
      kind: 'catalogue', partial: true,
      repositoryRevisions: true, verifiedGitBranchSwitch: true,
      repositorySyncActions: ['fetch', 'pull', 'push'], fileDiff: true, aheadBehind: true,
    });
  });

  it('仓库快照带 ahead/behind/upstream；坏值整条拒绝，不把字符串画成数字', () => {
    const body = {
      workspaceId: 'ws-1', repositoryId: 'git:saga2_server', readMode: 'repository', status: 'ready',
      snapshot: {
        repositoryId: 'git:saga2_server', scannedAt: '2026-12-03T12:00:00Z', total: 0,
        truncated: false, changes: [], ahead: 2, behind: 3, upstream: 'origin/main',
      },
    };
    expect(parseMekaVcsRepositorySnapshot(body, 'ws-1', 'git:saga2_server', {
      filesSupported: true, verifiedGitRevert: true,
    })).toMatchObject({
      kind: 'repository',
      snapshot: { ahead: 2, behind: 3, upstream: 'origin/main' },
    });
    expect(parseMekaVcsRepositorySnapshot({
      ...body,
      snapshot: { ...body.snapshot, behind: '3' },
    }, 'ws-1', 'git:saga2_server', {
      filesSupported: true, verifiedGitRevert: true,
    })).toBeNull();
    expect(parseMekaVcsRepositorySnapshot({
      ...body,
      snapshot: { ...body.snapshot, ahead: null, behind: null, upstream: null },
    }, 'ws-1', 'git:saga2_server', {
      filesSupported: true, verifiedGitRevert: true,
    })).toMatchObject({ snapshot: { ahead: null, behind: null, upstream: null } });
  });

  it('P4 的 behind 来自单仓 readRepository 的 snapshot（opened-only 不在 snapshots[]）', () => {
    const repositoryId = 'p4:saga2_project';
    const parsed = parseMekaVcsRepositorySnapshot({
      workspaceId: 'ws-1',
      repositoryId,
      readMode: 'repository',
      status: 'ready',
      snapshot: {
        repositoryId, coverage: 'opened-only', scannedAt: '2026-12-03T12:00:00Z', total: 0,
        truncated: false, changes: [], ahead: null, behind: 7, upstream: null,
      },
    }, 'ws-1', repositoryId, { filesSupported: true, verifiedGitRevert: true }, 'opened-only');
    expect(parsed).toMatchObject({
      kind: 'repository', snapshot: { coverage: 'opened-only', behind: 7 },
    });
    if (parsed?.kind !== 'repository') throw new Error('expected repository');
    const view = mekaVcsRepositoryView({
      repositories: [{
        id: repositoryId, kind: 'p4', label: 'saga2_project', relPath: '.',
        rootCheckout: true, available: true,
      }],
      filesSupported: true,
      verifiedGitRevert: true,
    }, parsed.snapshot);
    // 页面按钮读的是当前视图（不是 snapshots[]），所以字段必须在这里透出来；
    // 仓库行也要能读到同一份判断，避免「视图有数字、行上没有」。
    expect(view.behind).toBe(7);
    expect(view.ahead).toBeNull();
    expect(view.upstream).toBeNull();
    expect(view.repositories[0]?.behind).toBe(7);
  });

  it('旧服务端没有 ahead/behind：保持缺省（UI 不显示数字），绝不补 0', () => {
    const parsed = parseMekaVcsRepositorySnapshot({
      workspaceId: 'ws-1',
      repositoryId: 'git:saga2_server',
      readMode: 'repository',
      status: 'ready',
      snapshot: {
        repositoryId: 'git:saga2_server', scannedAt: '2026-12-03T12:00:00Z', total: 0,
        truncated: false, changes: [],
      },
    }, 'ws-1', 'git:saga2_server', { filesSupported: true, verifiedGitRevert: true });
    if (parsed?.kind !== 'repository') throw new Error('expected repository');
    expect(parsed.snapshot).not.toHaveProperty('behind');
    expect(parsed.snapshot).not.toHaveProperty('ahead');
    // 同一份响应里 coverage 与 behind 可以共存；旧服务端两者都缺省时也合法。
    const openedOnly = parseMekaVcsRepositorySnapshot({
      workspaceId: 'ws-1',
      repositoryId: 'git:saga2_server',
      readMode: 'repository',
      status: 'ready',
      snapshot: {
        repositoryId: 'git:saga2_server', coverage: 'opened-only',
        scannedAt: '2026-12-03T12:00:00Z', total: 0, truncated: false, changes: [], behind: 4,
      },
    }, 'ws-1', 'git:saga2_server', { filesSupported: true, verifiedGitRevert: true });
    expect(openedOnly).toMatchObject({
      kind: 'repository', snapshot: { coverage: 'opened-only', behind: 4 },
    });
    const view = mekaVcsRepositoryView({
      repositories: [{
        id: 'git:saga2_server', kind: 'git', label: 'saga2_server', relPath: 'saga2_server',
        rootCheckout: true, available: true,
      }],
      filesSupported: true,
      verifiedGitRevert: true,
    }, parsed.snapshot);
    expect(view.behind).toBeUndefined();
    expect(view.repositories[0]?.behind).toBeUndefined();
  });
});

describe('VCS 文件差异结果', () => {
  const input = { workspaceId: 'ws-1', repositoryId: 'git:saga2_server', path: 'src/a.ts' };
  const result = {
    action: 'diff', repositoryId: 'git:saga2_server', kind: 'git', resultZh: 'ok',
    diff: {
      path: 'src/a.ts', text: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b',
      truncated: false, binary: false, lines: 4,
    },
  } as const;

  it('解析成功的 diff 并保留文本/截断/二进制/行数', () => {
    expect(parseMekaVcsFileDiffOperationResult(result, input)).toEqual({
      kind: 'fileDiff',
      workspaceId: 'ws-1',
      repositoryId: 'git:saga2_server',
      path: 'src/a.ts',
      diff: result.diff,
    });
  });

  it('拒绝路径不一致、坏形状与失败结果；二进制不得带文本', () => {
    expect(parseMekaVcsFileDiffOperationResult({
      ...result, diff: { ...result.diff, path: 'src/b.ts' },
    }, input)).toBeNull();
    expect(parseMekaVcsFileDiffOperationResult({
      ...result, diff: { ...result.diff, binary: true },
    }, input)).toBeNull();
    expect(parseMekaVcsFileDiffOperationResult({
      ...result, errorZh: '失败',
    }, input)).toBeNull();
    expect(parseMekaVcsFileDiffOperationResult({
      ...result, action: 'stage',
    }, input)).toBeNull();
  });
});
