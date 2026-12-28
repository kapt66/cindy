import { describe, expect, it } from 'vitest';

import {
  PSB_WORKSPACE_VCS_NOTICE_LIMIT,
  createWorkspaceVcsNoticeCache,
  isAllowedWorkspaceVcsActionPath,
  sanitizeWorkspaceVcsActionBody,
  sanitizeWorkspaceVcsNotice,
} from '../vcsNotice';
import { isAllowedPsbRemoteActionPath } from '../psbClient';

const WORKSPACE_ID = 'ws-1';

function advisory(overrides: Record<string, unknown> = {}) {
  return {
    code: 'WORKSPACE_VCS_DIRTY',
    advisory: true,
    messageZh: '检测到未提交修改（2 个检出）',
    dirty: true,
    projects: [{ projectId: 1, pathInWorkspace: '.', kind: 'p4', changes: 3 }],
    actions: [
      {
        kind: 'inspect-vcs',
        method: 'GET',
        path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs`,
        descriptionZh: '查看未提交修改详情',
      },
      {
        kind: 'clean-workspace',
        method: 'POST',
        path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/revert`,
        body: { projectIds: [1], confirm: 'revert' },
        descriptionZh: '一键清理',
      },
      { kind: 'continue', descriptionZh: '忽略提示，继续使用工作区' },
    ],
    ...overrides,
  };
}

describe('sanitizeWorkspaceVcsNotice：把服务端 actions 收敛成可安全执行的集合', () => {
  it('合法 action 原样保留（0.1.180 advisory：inspect / clean / continue）', () => {
    const notice = sanitizeWorkspaceVcsNotice(WORKSPACE_ID, advisory(), 'occupy');

    expect(notice).not.toBeNull();
    expect(notice?.advisory).toBe(true);
    expect(notice?.actions.map((action) => action.kind)).toEqual([
      'inspect-vcs',
      'clean-workspace',
      'continue',
    ]);
    const clean = notice?.actions.find((action) => action.kind === 'clean-workspace');
    expect(clean).toMatchObject({
      method: 'POST',
      path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/revert`,
      body: { projectIds: [1], confirm: 'revert' },
    });
  });

  it('跨工作区的 action 被丢弃（不能借一个工作区的提示去改另一个）', () => {
    const notice = sanitizeWorkspaceVcsNotice(WORKSPACE_ID, {
      ...advisory(),
      actions: [
        {
          kind: 'clean-workspace',
          method: 'POST',
          path: '/api/cindy/remote/workspaces/ws-other/vcs/revert',
        },
        {
          kind: 'inspect-vcs',
          method: 'GET',
          path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs`,
        },
      ],
    }, 'occupy');

    expect(notice?.actions.map((action) => action.kind)).toEqual(['inspect-vcs']);
  });

  it('绝对 URL / 协议相对 / .. / force 查询参数一律拒绝', () => {
    for (const path of [
      'https://evil.example/api/cindy/remote/workspaces/ws-1/vcs',
      '//evil.example/api/cindy/remote/workspaces/ws-1/vcs',
      '/api/cindy/remote/workspaces/ws-1/../ws-2/vcs',
      '/api/cindy/remote/workspaces/ws-1/occupy?force=1',
      '/api/cindy/remote/workspaces/ws-1/vcs?x=1&force=true',
      '/api/cindy/remote/workspaces/ws-1\\vcs',
    ]) {
      expect(isAllowedWorkspaceVcsActionPath(WORKSPACE_ID, path), path).toBe(false);
    }
    expect(isAllowedWorkspaceVcsActionPath(WORKSPACE_ID, `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs`)).toBe(true);
    expect(
      isAllowedWorkspaceVcsActionPath(WORKSPACE_ID, `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/revert?retry=2`),
    ).toBe(true);
  });

  it('encoded dot 段（%2e%2e / %2E%2E）被拒绝（字面 .. 不是唯一形态）', () => {
    for (const path of [
      `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/%2e%2e/%2e%2e/evil`,
      `/api/cindy/remote/workspaces/${WORKSPACE_ID}/%2E%2E/occupy`,
      `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/..%2foccupy`,
    ]) {
      expect(isAllowedWorkspaceVcsActionPath(WORKSPACE_ID, path), path).toBe(false);
    }
  });

  it('kind / method 不匹配整条丢弃（服务端形状只用于确认，不用于决定目标）', () => {
    const cases: Array<{ kind: string; method: string; path: string }> = [
      { kind: 'inspect-vcs', method: 'POST', path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs` },
      { kind: 'clean-workspace', method: 'GET', path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/revert` },
      { kind: 'clean-workspace', method: 'DELETE', path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/revert` },
      { kind: 'revert-then-release', method: 'POST', path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/occupy` },
      { kind: 'retry', method: 'DELETE', path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/occupy` },
      { kind: 'retry', method: 'POST', path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/check` },
    ];
    for (const item of cases) {
      const notice = sanitizeWorkspaceVcsNotice(
        WORKSPACE_ID,
        { ...advisory(), actions: [item] },
        'occupy',
      );
      expect(notice?.actions, `${item.kind}/${item.method}`).toEqual([]);
    }
  });

  it('retry 的重试方向由产生 notice 的入口决定（occupy → POST，release → DELETE）', () => {
    const action = {
      kind: 'retry',
      method: 'DELETE',
      path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/occupy`,
    };
    expect(
      sanitizeWorkspaceVcsNotice(WORKSPACE_ID, { ...advisory(), actions: [action] }, 'release')
        ?.actions,
    ).toMatchObject([{ kind: 'retry', method: 'DELETE' }]);
    expect(
      sanitizeWorkspaceVcsNotice(WORKSPACE_ID, { ...advisory(), actions: [action] }, 'occupy')
        ?.actions,
    ).toEqual([]);
  });

  it('执行目标用本地拼的固定路径（服务端给的同类 action 不能被替换成别的合法子路径）', () => {
    const notice = sanitizeWorkspaceVcsNotice(WORKSPACE_ID, {
      ...advisory(),
      actions: [
        {
          kind: 'inspect-vcs',
          method: 'GET',
          path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/sessions`,
        },
      ],
    }, 'occupy');
    expect(notice?.actions).toEqual([]);
  });


  it('body 只接受 revert / projectIds / confirm；多余键整条 action 丢弃', () => {
    expect(sanitizeWorkspaceVcsActionBody(undefined)).toBeUndefined();
    expect(sanitizeWorkspaceVcsActionBody({ projectIds: [1], confirm: 'revert' })).toEqual({
      projectIds: [1],
      confirm: 'revert',
    });
    expect(sanitizeWorkspaceVcsActionBody({ force: true })).toBeNull();
    expect(sanitizeWorkspaceVcsActionBody({ revert: 'yes' })).toBeNull();
    expect(sanitizeWorkspaceVcsActionBody({ projectIds: 'all' })).toBeNull();
    expect(sanitizeWorkspaceVcsActionBody({ projectIds: [{}] })).toBeNull();

    const notice = sanitizeWorkspaceVcsNotice(WORKSPACE_ID, {
      ...advisory(),
      actions: [
        {
          kind: 'clean-workspace',
          method: 'POST',
          path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/revert`,
          body: { projectIds: [1], force: true },
        },
      ],
    }, 'occupy');
    expect(notice?.actions).toEqual([]);
  });

  it('continue 带 method/path/body 时整条丢弃（它必须不发请求）', () => {
    const notice = sanitizeWorkspaceVcsNotice(WORKSPACE_ID, {
      ...advisory(),
      actions: [
        {
          kind: 'continue',
          method: 'POST',
          path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/continue`,
        },
      ],
    }, 'occupy');
    expect(notice?.actions).toEqual([]);
  });
});

describe('createWorkspaceVcsNoticeCache：有界 + 清除', () => {
  it('按 workspaceId 读回，并记住产生入口', () => {
    const cache = createWorkspaceVcsNoticeCache();
    expect(cache.remember(WORKSPACE_ID, advisory(), 'occupy')).toBe(true);

    expect(cache.read(WORKSPACE_ID)).toMatchObject({ code: 'WORKSPACE_VCS_DIRTY' });
    expect(cache.readEntry(WORKSPACE_ID)?.operation).toBe('occupy');
    expect(cache.findAction(WORKSPACE_ID, 'clean-workspace')).toMatchObject({
      path: `/api/cindy/remote/workspaces/${WORKSPACE_ID}/vcs/revert`,
    });
    expect(cache.findAction(WORKSPACE_ID, 'continue')?.method).toBeUndefined();
    expect(cache.findAction(WORKSPACE_ID, 'retry')).toBeNull();
  });

  it('不合法载荷不写入（调用方按普通失败处理）', () => {
    const cache = createWorkspaceVcsNoticeCache();
    expect(cache.remember(WORKSPACE_ID, { code: 'NOPE' }, 'occupy')).toBe(false);
    expect(cache.read(WORKSPACE_ID)).toBeNull();
  });

  it('超过上限时淘汰最久未用的条目（≤32）', () => {
    const cache = createWorkspaceVcsNoticeCache();
    for (let index = 0; index <= PSB_WORKSPACE_VCS_NOTICE_LIMIT; index += 1) {
      cache.remember(`ws-${index}`, advisory(), 'ensure');
    }
    expect(cache.size()).toBe(PSB_WORKSPACE_VCS_NOTICE_LIMIT);
    expect(cache.read('ws-0')).toBeNull();
    expect(cache.read(`ws-${PSB_WORKSPACE_VCS_NOTICE_LIMIT}`)).not.toBeNull();
  });

  it('clear 幂等并真正释放条目（成功占用 / 释放后不再提示）', () => {
    const cache = createWorkspaceVcsNoticeCache();
    cache.remember(WORKSPACE_ID, advisory(), 'release');
    expect(cache.clear(WORKSPACE_ID)).toBe(true);
    expect(cache.clear(WORKSPACE_ID)).toBe(false);
    expect(cache.read(WORKSPACE_ID)).toBeNull();
  });

  it('clearAll 静默清空全部条目用于切号隔离', () => {
    const cache = createWorkspaceVcsNoticeCache();
    cache.remember('ws-a', advisory(), 'occupy');
    cache.remember('ws-b', advisory(), 'ensure');
    expect(cache.size()).toBe(2);
    cache.clearAll();
    expect(cache.size()).toBe(0);
    expect(cache.read('ws-a')).toBeNull();
    expect(cache.read('ws-b')).toBeNull();
  });
});

describe('isAllowedPsbRemoteActionPath：拼 URL 前的第二道兜底', () => {
  it('只放行 Cindy 命名空间的相对路径', () => {
    expect(isAllowedPsbRemoteActionPath('/api/cindy/remote/workspaces/ws-1/vcs')).toBe(true);
    expect(isAllowedPsbRemoteActionPath('/api/remote/workspaces/ws-1/vcs')).toBe(false);
    expect(isAllowedPsbRemoteActionPath('http://127.0.0.1/api/cindy/remote/workspaces/ws-1/vcs')).toBe(false);
    expect(isAllowedPsbRemoteActionPath('/api/cindy/remote/workspaces/ws-1/../x')).toBe(false);
    expect(isAllowedPsbRemoteActionPath('/api/cindy/remote/workspaces/ws-1/vcs\nX-Injected: 1')).toBe(false);
  });
});
