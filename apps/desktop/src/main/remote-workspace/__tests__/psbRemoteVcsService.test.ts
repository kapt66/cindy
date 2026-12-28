import { describe, expect, it, vi } from 'vitest';

import type { AuthState } from '../../authManager';
import { beginAppSessionBoundary } from '../../appSessionState';
import { createPsbRemoteService } from '../index';
import { PsbClientError } from '../psbClient';

const AUTH_STATE = {
  isAuthenticated: true,
  user: { id: 'membership-1', membershipKind: 'org', orgSlug: 'xd' },
} as unknown as AuthState;

function workspaceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ws-1',
    title: 'saga2_project',
    clientId: 'client-pack',
    clientName: '打包机',
    clientOnline: true,
    clientPlatform: 'win32',
    state: 'ready',
    templateKey: 'saga2',
    templateTitle: 'Saga2',
    directoryName: 'saga2_project-2',
    clientPath: 'D:/psb/saga2_project-2',
    occupancy: { occupied: true, byMe: true, personId: '7', personName: '我', occupiedAt: 1 },
    usable: true,
    unusableReason: null,
    sessionCount: 0,
    webUrl: null,
    sessionsWebUrl: null,
    ...overrides,
  };
}

const ADVISORY_VCS = {
  code: 'WORKSPACE_VCS_DIRTY',
  advisory: true,
  messageZh: '检测到未提交修改（2 个检出）',
  dirty: true,
  projects: [{ projectId: 1, pathInWorkspace: '.', kind: 'p4', changes: 3 }],
  actions: [
    {
      kind: 'inspect-vcs',
      method: 'GET',
      path: '/api/cindy/remote/workspaces/ws-1/vcs',
      descriptionZh: '查看未提交修改详情',
    },
    {
      kind: 'clean-workspace',
      method: 'POST',
      path: '/api/cindy/remote/workspaces/ws-1/vcs/revert',
      body: { projectIds: [1], confirm: 'revert' },
      descriptionZh: '一键清理',
    },
    { kind: 'continue', descriptionZh: '忽略提示，继续使用工作区' },
  ],
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface Harness {
  readonly service: ReturnType<typeof createPsbRemoteService>;
  readonly calls: { url: string; method: string; body: string | null }[];
  readonly emitted: unknown[];
  readonly cleared: unknown[];
}

function createHarness(
  responses: Array<(input: { url: string; method: string }) => Response>,
): Harness {
  const calls: Harness['calls'] = [];
  const emitted: unknown[] = [];
  const cleared: unknown[] = [];
  let index = 0;
  const service = createPsbRemoteService({
    getAuthState: () => AUTH_STATE,
    getConnectionTokenProvider: () => ({
      getToken: async () => 'token-1',
      invalidate: () => undefined,
    }),
    fetch: async (url, init) => {
      const method = init.method ?? 'GET';
      calls.push({
        url,
        method,
        body: typeof init.body === 'string' ? init.body : null,
      });
      const next = responses[Math.min(index, responses.length - 1)];
      index += 1;
      return next({ url, method });
    },
    createHttpAgent: async () => undefined,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    emitWorkspaceChanged: vi.fn(),
    emitWorkspaceVcsNotice: (event) => {
      if (event.notice) emitted.push(event);
      else cleared.push(event);
    },
  });
  return { service, calls, emitted, cleared };
}

describe('占用 / 释放的 advisory（0.1.180 主路径）', () => {
  it('占用成功响应里的 data.vcs 被解析、缓存并广播为 advisory（非错误）', async () => {
    const harness = createHarness([
      () => jsonResponse(200, { data: { workspace: workspaceRow(), vcs: ADVISORY_VCS } }),
    ]);

    const workspace = await harness.service.occupyWorkspace('ws-1');

    expect(workspace.id).toBe('ws-1');
    expect(harness.calls[0]).toMatchObject({
      url: expect.stringContaining('/api/cindy/remote/workspaces/ws-1/occupy'),
      method: 'POST',
    });
    expect(harness.emitted).toHaveLength(1);
    expect(harness.emitted[0]).toMatchObject({
      workspaceId: 'ws-1',
      operation: 'occupy',
      notice: { code: 'WORKSPACE_VCS_DIRTY', advisory: true, dirty: true },
    });
    expect(harness.service.readWorkspaceVcsNotice('ws-1')).toMatchObject({
      advisory: true,
      dirty: true,
    });
  });

  it('释放成功且没有 advisory → 广播 notice:null（提示条撤掉）', async () => {
    const harness = createHarness([
      () => jsonResponse(200, { data: { workspace: workspaceRow(), vcs: ADVISORY_VCS } }),
      () => jsonResponse(200, { data: { workspace: workspaceRow() } }),
    ]);

    await harness.service.occupyWorkspace('ws-1');
    await harness.service.releaseWorkspace('ws-1');

    expect(harness.calls[1]).toMatchObject({ method: 'DELETE' });
    expect(harness.cleared).toEqual([
      { workspaceId: 'ws-1', operation: 'occupy', notice: null },
    ]);
    expect(harness.service.readWorkspaceVcsNotice('ws-1')).toBeNull();
  });

  it('显式允许的占用（ensureWorkspaceLocked + allowAutoOccupy）同样把 advisory 广播出去（operation=ensure）', async () => {
    const harness = createHarness([
      () => jsonResponse(200, { data: { workspaces: [workspaceRow({ occupancy: { occupied: false, byMe: false, personId: null, personName: '', occupiedAt: null } })] } }),
      () => jsonResponse(200, { data: { workspace: workspaceRow(), vcs: ADVISORY_VCS } }),
    ]);

    await harness.service.ensureWorkspaceLocked('ws-1', { allowAutoOccupy: true });

    expect(harness.emitted).toHaveLength(1);
    expect(harness.emitted[0]).toMatchObject({ operation: 'ensure', notice: { advisory: true } });
  });

  it('隐式写路径（缺省 ensureWorkspaceLocked）在空闲工作区上不占用：0 次 occupy 请求 + OCCUPY_REQUIRED', async () => {
    const harness = createHarness([
      () => jsonResponse(200, { data: { workspaces: [workspaceRow({ occupancy: { occupied: false, byMe: false, personId: null, personName: '', occupiedAt: null } })] } }),
    ]);

    const error = await harness.service.ensureWorkspaceLocked('ws-1').catch((cause: unknown) => cause);

    expect((error as PsbClientError).failure).toMatchObject({
      code: 'WORKSPACE_NOT_OCCUPIED',
      messageKey: 'remoteWorkspace.error.occupyRequired',
    });
    expect(harness.calls).toHaveLength(1);
    expect(harness.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });
});

describe('旧版 409（兼容路径）', () => {
  it('占用被 409 WORKSPACE_VCS_DIRTY 拒绝时仍缓存并广播错误形态，且照常抛错', async () => {
    const harness = createHarness([
      () =>
        jsonResponse(409, {
          error: {
            code: 'WORKSPACE_VCS_DIRTY',
            message: '',
            details: { vcs: { ...ADVISORY_VCS, advisory: false } },
          },
        }),
    ]);

    const error = await harness.service.occupyWorkspace('ws-1').catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(PsbClientError);
    expect((error as PsbClientError).failure).toMatchObject({
      code: 'WORKSPACE_VCS_DIRTY',
      messageKey: 'remoteWorkspace.vcs.dirty',
      message: '检测到未提交修改（2 个检出）',
    });
    expect(harness.emitted[0]).toMatchObject({
      workspaceId: 'ws-1',
      operation: 'occupy',
      notice: { advisory: false, dirty: true },
    });
  });

  it('旧版通知不能按 revert-then-release 发出覆盖命令，即使带 confirm', async () => {
    const harness = createHarness([
      () =>
        jsonResponse(409, {
          error: {
            code: 'WORKSPACE_VCS_DIRTY',
            message: '',
            details: {
              vcs: {
                ...ADVISORY_VCS,
                advisory: false,
                actions: [
                  {
                    kind: 'revert-then-release',
                    method: 'DELETE',
                    path: '/api/cindy/remote/workspaces/ws-1/occupy',
                    body: { revert: true },
                  },
                  {
                    kind: 'retry',
                    method: 'POST',
                    path: '/api/cindy/remote/workspaces/ws-1/vcs/check',
                  },
                ],
              },
            },
          },
        }),
      () => jsonResponse(200, { data: { workspace: workspaceRow() } }),
    ]);

    await harness.service.occupyWorkspace('ws-1').catch(() => undefined);
    await expect(harness.service.runWorkspaceVcsAction({
      workspaceId: 'ws-1',
      kind: 'revert-then-release',
      confirm: true,
    })).rejects.toMatchObject({ code: 'PSB_WORKSPACE_VCS_UNSUPPORTED' });
    expect(harness.calls).toHaveLength(1);
  });
});

describe('runWorkspaceVcsAction：只传 kind，路径由服务端 notice 决定', () => {
  it('旧的一键清理即使已确认也不发请求，保留可读取的通知', async () => {
    const harness = createHarness([
      () => jsonResponse(200, { data: { workspace: workspaceRow(), vcs: ADVISORY_VCS } }),
    ]);
    await harness.service.occupyWorkspace('ws-1');
    const callsBefore = harness.calls.length;
    await expect(harness.service.runWorkspaceVcsAction({
      workspaceId: 'ws-1', kind: 'clean-workspace', confirm: true,
    })).rejects.toMatchObject({ code: 'PSB_WORKSPACE_VCS_UNSUPPORTED' });
    expect(harness.calls).toHaveLength(callsBefore);
    expect(harness.service.readWorkspaceVcsNotice('ws-1')).not.toBeNull();
  });

  it('continue 不发请求，只清 main 缓存并广播 notice:null（幂等）', async () => {
    const harness = createHarness([
      () => jsonResponse(200, { data: { workspace: workspaceRow(), vcs: ADVISORY_VCS } }),
    ]);
    await harness.service.occupyWorkspace('ws-1');
    const callsBefore = harness.calls.length;

    const result = await harness.service.runWorkspaceVcsAction({
      workspaceId: 'ws-1',
      kind: 'continue',
    });

    expect(result).toMatchObject({ kind: 'continue', accepted: false, operationId: null });
    expect(harness.calls).toHaveLength(callsBefore);
    expect(harness.service.readWorkspaceVcsNotice('ws-1')).toBeNull();
    expect(harness.cleared).toHaveLength(1);

    await expect(
      harness.service.runWorkspaceVcsAction({ workspaceId: 'ws-1', kind: 'continue' }),
    ).resolves.toMatchObject({ kind: 'continue' });
    expect(harness.calls).toHaveLength(callsBefore);
    expect(harness.cleared).toHaveLength(1);
  });

  it('inspect-vcs 返回详情并保留提示（用户看完还可能清理）', async () => {
    const harness = createHarness([
      () => jsonResponse(200, { data: { workspace: workspaceRow(), vcs: ADVISORY_VCS } }),
      () => jsonResponse(200, { data: { changes: 3, branch: 'main' } }),
    ]);
    await harness.service.occupyWorkspace('ws-1');

    const result = await harness.service.runWorkspaceVcsAction({
      workspaceId: 'ws-1',
      kind: 'inspect-vcs',
    });

    expect(harness.calls[1]).toMatchObject({
      method: 'GET',
      url: expect.stringContaining('/api/cindy/remote/workspaces/ws-1/vcs'),
    });
    expect(result.data).toEqual({ changes: 3, branch: 'main' });
    expect(harness.service.readWorkspaceVcsNotice('ws-1')).not.toBeNull();
  });
});

describe('PSB 会话工作区上下文缓存与冷启动单飞解析', () => {
  function sessionRow(id: string, workspaceId: string) {
    return {
      id,
      workspaceId,
      clientId: 'client-pack',
      title: null,
      agentKind: 'claude-code',
      status: 'running',
      statusMessage: null,
      createdAt: '2026-12-22T00:00:00Z',
      updatedAt: '2026-12-22T00:00:00Z',
      createdBy: { personId: '7', personName: '我', source: 'cindy' },
      webUrl: null,
    };
  }

  it('冷启动并发 resolvePsbWorkspaceContext 单飞去重并回填内存缓存，会话失效后清理', async () => {
    let releaseSession!: (res: Response) => void;
    const pendingSession = new Promise<Response>((resolve) => {
      releaseSession = resolve;
    });
    const fetchCalls: { url: string; method: string }[] = [];
    const service = createPsbRemoteService({
      getAuthState: () => AUTH_STATE,
      getConnectionTokenProvider: () => ({
        getToken: async () => 'token-1',
        invalidate: () => undefined,
      }),
      fetch: async (url, init) => {
        fetchCalls.push({ url, method: init.method ?? 'GET' });
        if (url.includes('/sessions/psb-cold')) return pendingSession;
        if (url.endsWith('/api/cindy/remote/workspaces')) {
          return jsonResponse(200, {
            data: {
              workspaces: [
                workspaceRow({ id: 'ws-1', isolationMode: 'isolated', ephemeral: true }),
              ],
            },
          });
        }
        return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
      },
      createHttpAgent: async () => undefined,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      emitWorkspaceChanged: vi.fn(),
      emitWorkspaceVcsNotice: vi.fn(),
    });

    expect(service.readPsbWorkspaceContext('psb-cold')).toBeNull();
    const first = service.resolvePsbWorkspaceContext('psb-cold');
    const second = service.resolvePsbWorkspaceContext('psb-cold');
    await vi.waitFor(() => {
      expect(fetchCalls).toHaveLength(1);
    });

    releaseSession(jsonResponse(200, { data: { session: sessionRow('psb-cold', 'ws-1') } }));
    const [ctxA, ctxB] = await Promise.all([first, second]);
    expect(ctxA).toEqual({ workspaceId: 'ws-1', isolationMode: 'isolated', ephemeral: true });
    expect(ctxB).toEqual(ctxA);
    expect(fetchCalls).toHaveLength(2);
    expect(service.readPsbWorkspaceContext('psb-cold')).toEqual(ctxA);
    await expect(service.resolvePsbWorkspaceContext('psb-cold')).resolves.toEqual(ctxA);
    expect(fetchCalls).toHaveLength(2);

    const endBoundary = beginAppSessionBoundary();
    endBoundary();
    expect(service.readPsbWorkspaceContext('psb-cold')).toBeNull();
    service.dispose();
  });

  it('listWorkspaces 刷新已缓存会话的隔离属性，且失效前在途解析不会回填污染', async () => {
    let releaseStale!: (res: Response) => void;
    const staleSession = new Promise<Response>((resolve) => {
      releaseStale = resolve;
    });
    let listCall = 0;
    const service = createPsbRemoteService({
      getAuthState: () => AUTH_STATE,
      getConnectionTokenProvider: () => ({
        getToken: async () => 'token-1',
        invalidate: () => undefined,
      }),
      fetch: async (url) => {
        if (url.includes('/sessions/psb-1')) {
          return jsonResponse(200, { data: { session: sessionRow('psb-1', 'ws-1') } });
        }
        if (url.includes('/sessions/psb-stale')) return staleSession;
        if (url.endsWith('/api/cindy/remote/workspaces')) {
          listCall += 1;
          return jsonResponse(200, {
            data: {
              workspaces: [
                workspaceRow({
                  id: 'ws-1',
                  isolationMode: listCall === 1 ? 'legacy' : 'isolated',
                  ephemeral: listCall !== 1,
                }),
              ],
            },
          });
        }
        return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
      },
      createHttpAgent: async () => undefined,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      emitWorkspaceChanged: vi.fn(),
      emitWorkspaceVcsNotice: vi.fn(),
    });

    await service.sessionStatus('psb-1');
    expect(service.readPsbWorkspaceContext('psb-1')).toEqual({
      workspaceId: 'ws-1',
      isolationMode: 'legacy',
      ephemeral: false,
    });

    await service.listWorkspaces();
    expect(service.readPsbWorkspaceContext('psb-1')).toEqual({
      workspaceId: 'ws-1',
      isolationMode: 'isolated',
      ephemeral: true,
    });

    const stalePromise = service.resolvePsbWorkspaceContext('psb-stale');
    const endBoundary = beginAppSessionBoundary();
    endBoundary();
    releaseStale(jsonResponse(200, { data: { session: sessionRow('psb-stale', 'ws-1') } }));
    await expect(stalePromise).resolves.toBeNull();
    expect(service.readPsbWorkspaceContext('psb-stale')).toBeNull();
    service.dispose();
  });

  it('createSession 回填上下文并透传新增薄客户端方法', async () => {
    const fetchCalls: { url: string; method: string }[] = [];
    const service = createPsbRemoteService({
      getAuthState: () => AUTH_STATE,
      getConnectionTokenProvider: () => ({
        getToken: async () => 'token-1',
        invalidate: () => undefined,
      }),
      fetch: async (url, init) => {
        fetchCalls.push({ url, method: init.method ?? 'GET' });
        if (url.endsWith('/api/cindy/remote/workspaces')) {
          return jsonResponse(200, {
            data: {
              workspaces: [workspaceRow({ id: 'ws-1', isolationMode: 'isolated', ephemeral: true })],
            },
          });
        }
        if (url.endsWith('/api/cindy/remote/workspaces/ws-1/sessions')) {
          return jsonResponse(201, { data: { session: sessionRow('psb-new', 'ws-1') } });
        }
        if (url.endsWith('/api/cindy/remote/workspaces/ws-1/vcs/p4-query')) {
          return jsonResponse(200, {
            data: {
              p4Port: 'p4.example:1666',
              workspaceId: 'ws-1',
              workspaceTitle: 'saga2',
              isolationMode: 'isolated',
              ephemeral: true,
              depotRoot: '//saga2/main',
              pathInWorkspace: '.',
              effectiveP4Revision: '@100',
              lastSyncedAt: 1000,
              stdout: 'ok',
            },
          });
        }
        return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
      },
      createHttpAgent: async () => undefined,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      emitWorkspaceChanged: vi.fn(),
      emitWorkspaceVcsNotice: vi.fn(),
    });

    await service.createSession({
      workspaceId: 'ws-1',
      agentKind: 'claude-code',
      clientRequestId: 'req-1',
    });
    expect(service.readPsbWorkspaceContext('psb-new')).toEqual({
      workspaceId: 'ws-1',
      isolationMode: 'isolated',
      ephemeral: true,
    });
    const queryResult = await service.mekaWorkspaceP4Query('ws-1', { action: 'info' });
    expect(queryResult).toMatchObject({ ok: true, action: 'info', depotRoot: '//saga2/main' });
    service.dispose();
  });

  it('silently clears cached vcsNotices on app session invalidation without broadcasting to the next owner', async () => {
    const harness = createHarness([
      () => jsonResponse(200, { data: { workspace: workspaceRow(), vcs: ADVISORY_VCS } }),
    ]);
    await harness.service.occupyWorkspace('ws-1');
    expect(harness.service.readWorkspaceVcsNotice('ws-1')).toMatchObject({ code: 'WORKSPACE_VCS_DIRTY' });
    expect(harness.emitted).toHaveLength(1);
    expect(harness.cleared).toHaveLength(0);

    const releaseBoundary = beginAppSessionBoundary();
    try {
      expect(harness.service.readWorkspaceVcsNotice('ws-1')).toBeNull();
      expect(harness.emitted).toHaveLength(1);
      expect(harness.cleared).toHaveLength(0);
    } finally {
      releaseBoundary();
      harness.service.dispose();
    }
  });
});
