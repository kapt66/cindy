/**
 * psbClient 的服务器管理与 VCS 新动作桥接测试。
 *
 * 测试价值
 * - 生产入口与可观察结果：`createPsbApi(deps)` 是 main 访问 PSB 的唯一出口。这里验证
 *   `workspaceServerStatus/Action/Operation` 与 VCS `fetch/push/readFileDiff` 经真实解析器后
 *   返回给 IPC 的形状；失败可观察结果是 `rejected` / `unsupported` / `unavailable`。
 * - Bug／规则依据：`docs/dev-rules/psb-remote-session-transport.md` §4（旧端 404/405 降级、
 *   写不重放、token 只重签一次）；PSB `remote-workspace-server.ts` / `remote-workspace-vcs.ts`
 *   的动作闭集与 confirm 规则。
 * - 最小失败输入：旧 PSB 404、403 未占用、push 未确认、diff 操作 failed。
 * - 日志覆盖缺口：此前没有读口。验证无选择只取清单、选中读取、越界响应拒绝、账号变化不交付旧正文。
 * - tier：unit（假 fetch，无真实网络/Electron）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthState } from '../../authManager';
import { createPsbApi, PsbClientError } from '../psbClient';
import { PSB_HTTP_MAX_RESPONSE_BYTES } from '../psbClient';
import { readMekaWorkspaceServerLogsRequest, readMekaWorkspaceServerLogsResult } from '../../../shared/psb-workspace-server';
import type { PsbConnectionTokenPort } from '../psbAuth';

const AUTH_STATE = {
  isAuthenticated: true,
  dataOwnerId: 'owner-1',
  ownerGeneration: 1,
  user: { id: 'membership-1', membershipKind: 'org', orgSlug: 'xd' },
} as unknown as AuthState;

const LOGGER = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };

/**
 * 每个用例都从干净的计时器/全局桩开始。
 *
 * 2026-12-03 全量 `test:unit:related`（8 worker）下这个文件偶发把旧 PSB 404 判成
 * `readFailed`：同文件单跑必过，只有满载时出现。这里的阻塞/退避/轮询都由计时器驱动，
 * 相邻用例或同 worker 的其他文件一旦留下 fake timer / 全局 fetch 桩，404 分支就可能
 * 走到另一条 catch。显式恢复而不是依赖 Vitest 的默认隔离，保证顺序无关。
 */
beforeEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeTokens(): PsbConnectionTokenPort {
  return { getToken: async () => 'token-1', invalidate: () => {} };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeApi(fetchImpl: (input: string, init: RequestInit) => Promise<Response>) {
  return createPsbApi({
    fetch: fetchImpl,
    getAuthState: () => AUTH_STATE,
    tokens: makeTokens(),
    logger: LOGGER,
  });
}

const STATUS = {
  supported: true,
  state: 'stopped',
  checkout: { projectId: 2, name: 'saga2_server', relPath: 'saga2_server', path: '/w/saga2_server', head: 'a1b2c3d' },
  config: { agentPort: 10000, redis: { host: '127.0.0.1', port: 13000, password: null }, datapath: '/w/saga2_json', group: 'online-ws-1' },
  build: null,
  runtime: null,
  unity: null,
  reasonZh: null,
} as const;

describe('psbClient 服务器管理', () => {
  it('rejects missing or stale log generations before issuing a token or HTTP request', async () => {
    const mekaFetch = vi.fn();
    const mekaTokens = { getToken: vi.fn(), invalidate: vi.fn() };
    const api = createPsbApi({
      fetch: mekaFetch, getAuthState: () => ({ ...AUTH_STATE, ownerGeneration: 2 }), tokens: mekaTokens, logger: LOGGER,
    });
    // @ts-expect-error A stale preload can omit this required generation.
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1' })).rejects.toThrow('INVALID_PARAMS');
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1 }))
      .resolves.toEqual({ kind: 'failed', reason: 'auth' });
    expect(mekaTokens.getToken).not.toHaveBeenCalled();
    expect(mekaFetch).not.toHaveBeenCalled();
  });

  it.each([['1agent', false], ['Zagent', false], ['a'.repeat(64), true], ['a'.repeat(65), false]])(
    'matches the PSB service grammar for request and directory name %s',
    (mekaService, mekaValid) => {
      expect(Boolean(readMekaWorkspaceServerLogsRequest({
        workspaceId: 'ws-1', ownerGeneration: 1, service: mekaService,
      }))).toBe(mekaValid);
      expect(Boolean(readMekaWorkspaceServerLogsResult({ supported: true, services: [mekaService], selected: null }))).toBe(mekaValid);
    },
  );

  it('cancels a chunked reply as soon as it crosses the response budget', async () => {
    const mekaCancel = vi.fn();
    const mekaBlock = new Uint8Array(PSB_HTTP_MAX_RESPONSE_BYTES / 2);
    let mekaPulls = 0;
    const mekaBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        mekaPulls++;
        if (mekaPulls <= 8) controller.enqueue(mekaBlock);
        else controller.close();
      },
      cancel: mekaCancel,
    }, { highWaterMark: 0 });
    const api = makeApi(async () => new Response(mekaBody));
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1 }))
      .resolves.toEqual({ kind: 'failed', reason: 'invalid' });
    expect(mekaCancel).toHaveBeenCalledOnce();
    expect(mekaPulls).toBe(3);
  });

  it('reads only one workspace and selected service using the signed Cindy endpoint', async () => {
    const services = ['zbmaker', 'zagent', 'zplatform'];
    const waiting = { service: 'zagent', lines: [], state: 'waiting', truncated: false };
    const fetch = vi.fn(async (input: string) => jsonResponse(200, {
      data: { supported: true, services, selected: new URL(input).search ? waiting : null },
    }));
    const api = makeApi(fetch);
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1 })).resolves.toEqual({ kind: 'ready', services, selected: null });
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1, service: 'zagent' })).resolves.toEqual({ kind: 'ready', services, selected: waiting });
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname + new URL(url).search)).toEqual([
      '/api/cindy/remote/workspaces/ws-1/server/logs',
      '/api/cindy/remote/workspaces/ws-1/server/logs?service=zagent',
    ]);
    expect(fetch).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
      method: 'GET', redirect: 'error', headers: expect.objectContaining({ authorization: 'Bearer token-1' }),
    }));
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1, service: '../zagent.log' })).rejects.toThrow('INVALID_PARAMS');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [404, { error: { code: 'NOT_FOUND', message: 'No route for GET /api/cindy/remote/workspaces/ws-1/server/logs.' } }, { kind: 'unsupported' }],
    [404, { error: { code: 'NOT_FOUND', message: 'Workspace not found' } }, { kind: 'failed', reason: 'not-found' }],
    [404, { error: { code: 'NOT_FOUND', message: 'No route for GET /api/cindy/remote/workspaces/other/server/logs.' } }, { kind: 'failed', reason: 'not-found' }],
    [404, { error: { code: 'NOT_FOUND', message: '工作区不存在，或已经被删除。' } }, { kind: 'failed', reason: 'not-found' }],
    [404, { statusCode: 404, error: 'Not Found', message: 'Route not found' }, { kind: 'unsupported' }],
    [404, undefined, { kind: 'unsupported' }],
    [400, { error: { code: 'BAD_REQUEST', message: '未知的服务器进程。' } }, { kind: 'failed', reason: 'unknown-service' }],
    [400, { error: { code: 'UNKNOWN_SERVICE' } }, { kind: 'failed', reason: 'unknown-service' }],
    [403, { error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。' } }, { kind: 'unsupported' }],
    [403, { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。' }, { kind: 'failed', reason: 'forbidden' }],
    [403, { error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。 ' } }, { kind: 'failed', reason: 'forbidden' }],
    [403, { error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。', details: { code: 'WORKSPACE_NOT_OCCUPIED' } } }, { kind: 'failed', reason: 'not-occupied' }],
    [403, { error: { code: 'FORBIDDEN', message: 'sensitive server error body' } }, { kind: 'failed', reason: 'forbidden' }],
    [409, { error: { code: 'CLIENT_OFFLINE' } }, { kind: 'failed', reason: 'unavailable' }],
    [403, { error: { code: 'FORBIDDEN', details: { code: 'WORKSPACE_NOT_OCCUPIED' } } }, { kind: 'failed', reason: 'not-occupied' }],
    [409, { error: { code: 'WORKSPACE_OCCUPIED_BY_OTHER' } }, { kind: 'failed', reason: 'forbidden' }],
    [409, { error: { code: 'CONFLICT', details: { code: 'RELEASE_IN_PROGRESS' } } }, { kind: 'failed', reason: 'forbidden' }],
    [409, { error: { code: 'CONFLICT' } }, { kind: 'failed', reason: 'unavailable' }],
    [200, { data: { supported: false, services: [], selected: null } }, { kind: 'unsupported' }],
  ])('classifies the log response %s without returning remote errors as log lines', async (status, body, expected) => {
    const api = makeApi(async () => body === undefined ? new Response(null, { status }) : jsonResponse(status, body));
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1 })).resolves.toEqual(expected);
  });

  it('matches the PSB route-miss message for a selected-service URL', async () => {
    const api = makeApi(async () => jsonResponse(404, {
      error: { code: 'NOT_FOUND', message: 'No route for GET /api/cindy/remote/workspaces/ws-1/server/logs?service=zagent.' },
    }));
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1, service: 'zagent' }))
      .resolves.toEqual({ kind: 'unsupported' });
  });

  it.each([
    { service: 'zplatform', lines: ['other service'], state: 'ready', truncated: false },
    { service: 'zagent', lines: Array.from({ length: 121 }, () => 'line'), state: 'ready', truncated: true },
    { service: 'zagent', lines: ['😀'.repeat(1025)], state: 'ready', truncated: false },
    { service: 'zagent', lines: ['unexpected data'], state: 'waiting', truncated: false },
  ])('rejects a mismatched or out-of-contract selected log snapshot', async (selected) => {
    const api = makeApi(async () => jsonResponse(200, { data: { supported: true, services: ['zagent', 'zplatform'], selected } }));
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1, service: 'zagent' })).resolves.toEqual({ kind: 'failed', reason: 'invalid' });
  });

  it('coalesces concurrent reads and drops log content when the signed-in owner changes', async () => {
    let auth = { ...AUTH_STATE, ownerGeneration: 1 };
    const response = Promise.withResolvers<Response>();
    const dispatched = Promise.withResolvers<void>();
    const fetch = vi.fn(() => { dispatched.resolve(); return response.promise; });
    const api = createPsbApi({ fetch, getAuthState: () => auth, tokens: makeTokens(), logger: LOGGER });
    const input = { workspaceId: 'ws-1', service: 'zagent', ownerGeneration: 1 };
    const first = api.mekaWorkspaceServerLogs(input);
    const duplicate = api.mekaWorkspaceServerLogs(input);
    await dispatched.promise;
    auth = { ...auth, ownerGeneration: 2 };
    response.resolve(jsonResponse(200, { data: { supported: true, services: ['zagent'], selected: {
      service: 'zagent', lines: ['previous owner output'], state: 'ready', truncated: false,
    } } }));
    await expect(Promise.all([first, duplicate])).resolves.toEqual([
      { kind: 'failed', reason: 'auth' }, { kind: 'failed', reason: 'auth' },
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('honours Retry-After for the same workspace across directory and selected-service requests', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const limited = new Response('{}', { status: 429, headers: { 'Retry-After': '45' } });
    const fetch = vi.fn(async () => jsonResponse(200, { data: { supported: false, services: [], selected: null } }))
      .mockResolvedValueOnce(limited);
    const api = makeApi(fetch);
    const expected = { kind: 'failed', reason: 'rate-limited', retryAt: now + 45_000 };
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1 })).resolves.toEqual(expected);
    await vi.advanceTimersByTimeAsync(44_999);
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1, service: 'zagent' })).resolves.toEqual(expected);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1 })).resolves.toEqual({ kind: 'unsupported' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not invalidate or reissue a new account token when an old log request returns 401 late', async () => {
    let auth = { ...AUTH_STATE, ownerGeneration: 1 };
    const old = Promise.withResolvers<Response>();
    const dispatched = Promise.withResolvers<void>();
    const tokens: PsbConnectionTokenPort = {
      getToken: vi.fn(async ({ membershipId }) => `token-${membershipId}`), invalidate: vi.fn(),
    };
    const fetch = vi.fn(async (_input: string, init: RequestInit) => {
      if (new Headers(init.headers).get('authorization') === 'Bearer token-membership-1') {
        dispatched.resolve();
        return old.promise;
      }
      return jsonResponse(200, { data: { supported: true, services: ['zagent'], selected: null } });
    });
    const api = createPsbApi({ fetch, getAuthState: () => auth, tokens, logger: LOGGER });
    const pending = api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1 });
    await dispatched.promise;
    auth = { ...auth, dataOwnerId: 'owner-2', ownerGeneration: 2, user: { ...auth.user!, id: 'membership-2' } };
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 2 })).resolves.toEqual({ kind: 'ready', services: ['zagent'], selected: null });
    old.resolve(jsonResponse(401, { error: { code: 'AUTH_EXPIRED' } }));
    await expect(pending).resolves.toEqual({ kind: 'failed', reason: 'auth' });
    expect(tokens.invalidate).not.toHaveBeenCalled();
    expect(tokens.getToken).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reissues the current account token once when the current log request returns 401', async () => {
    const fetch = vi.fn(async () => jsonResponse(200, { data: { supported: true, services: ['zagent'], selected: null } }))
      .mockResolvedValueOnce(jsonResponse(401, { error: { code: 'AUTH_EXPIRED' } }));
    const tokens = { getToken: vi.fn(async () => 'token'), invalidate: vi.fn() };
    const api = createPsbApi({ fetch, getAuthState: () => AUTH_STATE, tokens, logger: LOGGER });
    await expect(api.mekaWorkspaceServerLogs({ workspaceId: 'ws-1', ownerGeneration: 1 })).resolves.toEqual({ kind: 'ready', services: ['zagent'], selected: null });
    expect(tokens.invalidate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ membershipId: 'membership-1' }));
    expect(tokens.getToken).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('读状态：接受 `{status}` 外壳；旧 PSB 404 → unsupported；网络失败 → unavailable', async () => {
    const ok = makeApi(async () => jsonResponse(200, { data: { status: STATUS } }));
    await expect(ok.workspaceServerStatus('ws-1')).resolves.toEqual({ kind: 'ready', status: STATUS });

    const old = makeApi(async () => jsonResponse(404, { error: { code: 'NOT_FOUND', message: '没有这个接口' } }));
    await expect(old.workspaceServerStatus('ws-1')).resolves.toEqual({ kind: 'unsupported' });

    const down = makeApi(async () => { throw new Error('offline'); });
    await expect(down.workspaceServerStatus('ws-1')).resolves.toEqual({ kind: 'unavailable' });
  });

  it('读状态：旧 PSB 白名单 403 归 unsupported；30s 预算内 20.5s 返回仍拿到 ready', async () => {
    const old = makeApi(async () => jsonResponse(403, {
      error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。' },
    }));
    await expect(old.workspaceServerStatus('ws-1')).resolves.toEqual({ kind: 'unsupported' });
    const old405 = makeApi(async () => jsonResponse(405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'x' } }));
    await expect(old405.workspaceServerStatus('ws-1')).resolves.toEqual({ kind: 'unsupported' });

    vi.useFakeTimers();
    try {
      const slow = makeApi(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20_500));
        return jsonResponse(200, { data: STATUS });
      });
      const pending = slow.workspaceServerStatus('ws-1');
      await vi.advanceTimersByTimeAsync(21_000);
      await expect(pending).resolves.toEqual({ kind: 'ready', status: STATUS });
    } finally {
      vi.useRealTimers();
    }
  });

  it('读状态：鉴权/权限失败照常抛，不画成「没有服务器」', async () => {
    const api = makeApi(async () => jsonResponse(401, { error: { code: 'AUTH_EXPIRED', message: 'expired' } }));
    await expect(api.workspaceServerStatus('ws-1')).rejects.toBeInstanceOf(PsbClientError);
  });

  it('动作：202 reference 只映射成 accepted；403 未占用映射成可行动 rejected；不发第二次写', async () => {
    const fetch = vi.fn(async (input: string, init: RequestInit) => {
      void input;
      expect(init.method).toBe('POST');
      expect(init.body).toBe(JSON.stringify({
        action: 'configure',
        config: STATUS.config,
      }));
      return jsonResponse(202, { data: { operationId: 'op-1' } });
    });
    const api = makeApi(fetch);
    await expect(api.workspaceServerAction({
      workspaceId: 'ws-1', action: 'configure', config: STATUS.config,
    })).resolves.toEqual({ kind: 'accepted', operationId: 'op-1' });
    expect(fetch).toHaveBeenCalledTimes(1);

    const denied = makeApi(async () => jsonResponse(403, {
      error: {
        code: 'WORKSPACE_NOT_OCCUPIED',
        message: '先占用这个工作区',
        details: { workspaceId: 'ws-1', code: 'WORKSPACE_NOT_OCCUPIED' },
      },
    }));
    await expect(denied.workspaceServerAction({ workspaceId: 'ws-1', action: 'start' }))
      .resolves.toEqual({
        kind: 'rejected', code: 'WORKSPACE_NOT_OCCUPIED', message: '先占用这个工作区',
      });
  });

  it('accepted/operation echo 不一致时不当成本次成功', async () => {
    const badAction = makeApi(async () => jsonResponse(202, {
      data: { workspaceId: 'other-ws', action: 'build', operationId: 'op-1' },
    }));
    await expect(badAction.workspaceServerAction({ workspaceId: 'ws-1', action: 'build' }))
      .resolves.toEqual({ kind: 'unavailable' });

    const badOperation = makeApi(async () => jsonResponse(200, {
      data: {
        operationId: 'other-op', state: 'succeeded', progress: null, progressEvents: [],
        result: null, errorCode: null, errorZh: null,
      },
    }));
    await expect(badOperation.workspaceServerOperation({ workspaceId: 'ws-1', operationId: 'op-1' }))
      .resolves.toEqual({ kind: 'unavailable' });
  });

  it('configure：group 为空/缺省时不补 group；密码空串原样保留、null 仍表示清空', async () => {
    const bodies: unknown[] = [];
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return jsonResponse(202, { data: { operationId: 'op-config' } });
    });
    const api = makeApi(fetch);
    await expect(api.workspaceServerAction({
      workspaceId: 'ws-1',
      action: 'configure',
      config: {
        agentPort: 10000,
        redis: { host: '127.0.0.1', port: 13000, password: '' },
        datapath: null,
        group: '',
      },
    })).resolves.toEqual({ kind: 'accepted', operationId: 'op-config' });
    await expect(api.workspaceServerAction({
      workspaceId: 'ws-1',
      action: 'configure',
      config: {
        agentPort: 10000,
        redis: { host: '127.0.0.1', port: 13000, password: null },
        datapath: null,
      },
    })).resolves.toEqual({ kind: 'accepted', operationId: 'op-config' });
    expect(bodies).toEqual([
      {
        action: 'configure',
        config: {
          agentPort: 10000,
          redis: { host: '127.0.0.1', port: 13000, password: '' },
          datapath: null,
        },
      },
      {
        action: 'configure',
        config: {
          agentPort: 10000,
          redis: { host: '127.0.0.1', port: 13000, password: null },
          datapath: null,
        },
      },
    ]);
  });

  it('动作：旧 PSB 404 降级为 unsupported；不把坏回包当成成功', async () => {
    const old = makeApi(async () => jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'x' } }));
    await expect(old.workspaceServerAction({ workspaceId: 'ws-1', action: 'build' }))
      .resolves.toEqual({ kind: 'unsupported' });

    const broken = makeApi(async () => jsonResponse(202, { data: { operationId: '../x' } }));
    await expect(broken.workspaceServerAction({ workspaceId: 'ws-1', action: 'build' }))
      .resolves.toEqual({ kind: 'unavailable' });
  });

  it('操作轮询：曾成功读状态后 404 归 unavailable（操作过期），未成功过才归 unsupported', async () => {
    const api = makeApi(vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: STATUS }))
      .mockResolvedValueOnce(jsonResponse(404, { error: { code: 'NOT_FOUND', message: '操作不存在' } })));
    await expect(api.workspaceServerStatus('ws-1')).resolves.toMatchObject({ kind: 'ready' });
    await expect(api.workspaceServerOperation({ workspaceId: 'ws-1', operationId: 'op-1' }))
      .resolves.toEqual({ kind: 'unavailable' });

    const cold = makeApi(async () => jsonResponse(404, { error: { code: 'NOT_FOUND', message: '没有这个接口' } }));
    await expect(cold.workspaceServerOperation({ workspaceId: 'ws-1', operationId: 'op-1' }))
      .resolves.toEqual({ kind: 'unsupported' });
  });

  it('操作轮询：读进度/终态；旧 PSB 404 → unsupported', async () => {
    const view = {
      operationId: 'op-1', state: 'running',
      progress: { step: 'build', percent: 30, text: '编译中' },
      progressEvents: [{ at: 1, step: 'build', percent: 30, text: '编译中' }],
      result: null, errorCode: null, errorZh: null,
    };
    const api = makeApi(async () => jsonResponse(200, { data: view }));
    await expect(api.workspaceServerOperation({ workspaceId: 'ws-1', operationId: 'op-1' }))
      .resolves.toEqual({ kind: 'operation', view });

    const old = makeApi(async () => jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'x' } }));
    await expect(old.workspaceServerOperation({ workspaceId: 'ws-1', operationId: 'op-1' }))
      .resolves.toEqual({ kind: 'unsupported' });
  });
});

describe('psbClient VCS fetch/push/diff', () => {
  it('fetch 走 `/vcs/actions`，202 后轮询到终态；push 带 confirm:true', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const operation = (action: 'fetch' | 'push', ok = true) => jsonResponse(200, {
      data: {
        operationId: 'op-' + action, state: ok ? 'succeeded' : 'failed', progress: null, progressEvents: [],
        result: ok ? {
          action,
          // 真实 PSB 形状：repositoryId/ok/affected 在嵌套 outcome，顶层没有 repositoryId。
          outcome: {
            repositoryId: 'git:saga2_server', kind: 'git', action, ok: true,
            affected: 2, resultZh: '获取完成',
          },
        } : null,
        errorCode: ok ? null : 'FETCH_FAILED', errorZh: ok ? null : '认证失败',
      },
    });
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, {
        data: {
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
        },
      }))
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'fetch', operationId: 'op-fetch', attached: false },
      }))
      .mockResolvedValueOnce(operation('fetch'))
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'push', operationId: 'op-push', attached: false },
      }))
      .mockResolvedValueOnce(operation('push'));
    const api = makeApi(fetch);
    await expect(api.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'readCatalogue',
    })).resolves.toMatchObject({ kind: 'catalogue' });
    await expect(api.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'fetch', repositoryId: 'git:saga2_server',
    })).resolves.toEqual({
      kind: 'accepted', operationId: 'op-fetch', resultZh: '获取完成', errorZh: null, affected: 2,
    });
    await expect(api.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'push', repositoryId: 'git:saga2_server', confirm: true,
    })).resolves.toEqual({
      kind: 'accepted', operationId: 'op-push', resultZh: '获取完成', errorZh: null, affected: 2,
    });
    calls.push(...fetch.mock.calls
      .filter(([, init]) => init.method === 'POST')
      .map(([url, init]) => ({ url, body: JSON.parse(String(init.body)) })));
    expect(calls[0]?.url).toContain('/vcs/actions');
    expect(calls[0]?.body).toEqual({ repositoryId: 'git:saga2_server', action: 'fetch' });
    expect(calls[1]?.body).toEqual({ repositoryId: 'git:saga2_server', action: 'push', confirm: true });
  });

  it('仓库同步 202 后终态失败 → rejected；旧 PSB 403 → mekaReadUnsupported；超时 → unknown', async () => {
    const catalogue = {
      workspaceId: 'ws-1', readMode: 'catalog', singleRepositorySnapshot: true, status: 'ready',
      repositories: [{
        id: 'git:saga2_server', kind: 'git', label: 'saga2_server', relPath: 'saga2_server', state: 'ok',
      }],
      filesSupported: true, verifiedGitRevert: true,
    };
    const run = async (options: {
      readonly submitStatus?: number;
      readonly state?: 'failed' | 'running' | 'succeeded';
      readonly userFailure?: boolean;
    } = {}) => {
      const fetch = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, { data: catalogue }))
        .mockResolvedValueOnce(options.submitStatus === 403
          ? jsonResponse(403, { error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。' } })
          : jsonResponse(202, {
            data: { workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'fetch', operationId: 'op-fetch' },
          }))
        .mockResolvedValue(jsonResponse(200, {
          data: {
            operationId: 'op-fetch', state: options.state ?? 'failed', progress: null, progressEvents: [],
            result: options.userFailure ? {
              action: 'fetch',
              outcome: {
                repositoryId: 'git:saga2_server', kind: 'git', action: 'fetch',
                ok: false, affected: 0, resultZh: '远端认证失败',
              },
            } : null,
            errorCode: options.state === 'running' || options.userFailure ? null : 'FETCH_FAILED',
            errorZh: options.state === 'running' || options.userFailure ? null : '认证失败',
          },
        }));
      const api = makeApi(fetch);
      await expect(api.mekaWorkspaceVcs({ workspaceId: 'ws-1', action: 'readCatalogue' }))
        .resolves.toMatchObject({ kind: 'catalogue' });
      return api.mekaWorkspaceVcs({
        workspaceId: 'ws-1', action: 'fetch', repositoryId: 'git:saga2_server',
      });
    };

    await expect(run()).resolves.toEqual({ kind: 'rejected', errorZh: '认证失败' });
    await expect(run({ userFailure: true, state: 'succeeded' })).resolves.toEqual({
      kind: 'rejected', resultZh: '远端认证失败', errorZh: null, affected: 0,
    });
    await expect(run({ submitStatus: 403 })).resolves.toEqual({ kind: 'mekaReadUnsupported' });

    vi.useFakeTimers();
    try {
      const pending = run({ state: 'running' });
      await vi.advanceTimersByTimeAsync(321_000);
      await expect(pending).resolves.toEqual({ kind: 'unknown' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('capability 未知时放行给 PSB server；明确不含才本地拒绝；P4 只允许 pull', async () => {
    const workspaceId = 'ws-1';
    const run = async (
      kind: 'git' | 'p4',
      syncActions: readonly ('fetch' | 'pull' | 'push')[] | undefined,
      action: 'fetch' | 'pull' | 'push',
    ) => {
      const repositoryId = `${kind}:saga2_server`;
      const catalogue = {
        workspaceId,
        readMode: 'catalog',
        singleRepositorySnapshot: true,
        status: 'ready',
        repositories: [{
          id: repositoryId, kind, label: 'saga2_server', relPath: 'saga2_server', state: 'ok',
        }],
        filesSupported: true,
        verifiedGitRevert: true,
        ...(syncActions === undefined ? {} : { repositorySyncActions: syncActions }),
      };
      const posts: unknown[] = [];
      const fetch = vi.fn()
        .mockResolvedValueOnce(jsonResponse(200, { data: catalogue }))
        .mockImplementation(async (_url: string, init: RequestInit) => {
          if (init.method === 'GET') {
            return jsonResponse(200, {
              data: {
                operationId: 'op-1', state: 'succeeded', progress: null, progressEvents: [],
                result: {
                  action,
                  outcome: {
                    repositoryId, kind, action, ok: true, affected: 0, resultZh: '同步完成',
                  },
                },
                errorCode: null, errorZh: null,
              },
            });
          }
          posts.push(JSON.parse(String(init.body)));
          return jsonResponse(202, {
            data: { workspaceId, repositoryId, action, operationId: 'op-1', attached: false },
          });
        });
      const api = makeApi(fetch);
      await expect(api.mekaWorkspaceVcs({ workspaceId, action: 'readCatalogue' }))
        .resolves.toMatchObject({ kind: 'catalogue' });
      const request = action === 'push'
        ? { workspaceId, repositoryId, action, confirm: true }
        : { workspaceId, repositoryId, action };
      return { result: await api.mekaWorkspaceVcs(request as never), posts };
    };

    for (const action of ['fetch', 'pull', 'push'] as const) {
      const { result, posts } = await run('git', undefined, action);
      expect(result).toMatchObject({ kind: 'accepted', operationId: 'op-1' });
      expect(posts).toHaveLength(1);
    }
    const p4Pull = await run('p4', undefined, 'pull');
    expect(p4Pull.result).toMatchObject({ kind: 'accepted', operationId: 'op-1' });
    expect(p4Pull.posts).toHaveLength(1);
    for (const action of ['fetch', 'push'] as const) {
      const p4 = await run('p4', undefined, action);
      expect(p4.result).toEqual({ kind: 'rejected' });
      expect(p4.posts).toHaveLength(0);
    }
    const explicitMiss = await run('git', ['pull'], 'fetch');
    expect(explicitMiss.result).toEqual({ kind: 'rejected' });
    expect(explicitMiss.posts).toHaveLength(0);
    const explicitPull = await run('git', ['pull'], 'pull');
    expect(explicitPull.result).toMatchObject({ kind: 'accepted', operationId: 'op-1' });
    expect(explicitPull.posts).toHaveLength(1);
    const explicitFetch = await run('git', ['fetch'], 'fetch');
    expect(explicitFetch.result).toMatchObject({ kind: 'accepted', operationId: 'op-1' });
    expect(explicitFetch.posts).toHaveLength(1);
  });

  it('rescan：全仓/单仓、202 轮询扫描终态、旧端 403/404 降级、失败可见', async () => {
    const run = async (request: { repositoryId?: string }, options: {
      readonly submitStatus?: number;
      readonly state?: 'succeeded' | 'failed';
    } = {}) => {
      const bodies: unknown[] = [];
      const fetch = vi.fn(async (_url: string, init: RequestInit) => {
        if (init.method === 'POST') {
          bodies.push(JSON.parse(String(init.body)));
          if (options.submitStatus === 403 || options.submitStatus === 404) {
            return jsonResponse(options.submitStatus, {
              error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。' },
            });
          }
          return jsonResponse(options.submitStatus ?? 202, {
            data: {
              workspaceId: 'ws-1', repositoryId: request.repositoryId ?? null, action: 'rescan',
              operationId: 'op-rescan', attached: false,
            },
          });
        }
        return jsonResponse(200, {
          data: {
            operationId: 'op-rescan', state: options.state ?? 'succeeded', progress: null, progressEvents: [],
            result: {
              action: 'scan',
              scan: {
                repositoryId: request.repositoryId ?? 'git:root', scannedAt: '2026-12-04T02:00:00Z',
                total: 7, truncated: false, changes: [], filesSupported: true, verifiedGitRevert: true,
              },
            },
            errorCode: options.state === 'failed' ? 'SCAN_FAILED' : null,
            errorZh: options.state === 'failed' ? '扫描失败' : null,
          },
        });
      });
      const api = makeApi(fetch);
      const result = await api.mekaWorkspaceVcs({
        workspaceId: 'ws-1', action: 'rescan', ...(request.repositoryId ? { repositoryId: request.repositoryId } : {}),
      });
      return { result, bodies };
    };

    const all = await run({});
    expect(all.result).toEqual({ kind: 'accepted', operationId: 'op-rescan', affected: 7 });
    expect(all.bodies).toEqual([{ action: 'rescan' }]);

    const one = await run({ repositoryId: 'git:saga2_server' });
    expect(one.result).toMatchObject({ kind: 'accepted', operationId: 'op-rescan', affected: 7 });
    expect(one.bodies).toEqual([{ action: 'rescan', repositoryId: 'git:saga2_server' }]);

    // 兼容代理/旧网关把 202 折成 200 的情况；只要回执带 operationId 仍轮询到终态。
    const http200 = await run({}, { submitStatus: 200 });
    expect(http200.result).toMatchObject({ kind: 'accepted', operationId: 'op-rescan', affected: 7 });

    await expect(run({}, { submitStatus: 403 })).resolves.toMatchObject({ result: { kind: 'mekaReadUnsupported' } });
    await expect(run({}, { submitStatus: 404 })).resolves.toMatchObject({ result: { kind: 'mekaReadUnsupported' } });
    await expect(run({}, { state: 'failed' })).resolves.toMatchObject({
      result: { kind: 'rejected', errorZh: '扫描失败' },
    });
  });

  it('deleteFile：confirm/expected 原样下发、轮询逐路径证词；失败/旧端/echo 错都可见', async () => {
    const run = async (options: {
      readonly outcomeOk?: boolean;
      readonly submitStatus?: number;
      readonly submitCode?: string;
      readonly operationId?: string;
    } = {}) => {
      const bodies: unknown[] = [];
      const fetch = vi.fn(async (_url: string, init: RequestInit) => {
        if (init.method === 'POST') {
          bodies.push(JSON.parse(String(init.body)));
          if (options.submitStatus === 403 || options.submitStatus === 404) {
            return jsonResponse(options.submitStatus, {
              error: {
                code: options.submitCode ?? 'FORBIDDEN',
                message: options.submitCode === 'WORKSPACE_NOT_OCCUPIED'
                  ? '先占用这个工作区' : '这个 Cindy 身份不能访问该接口。',
                ...(options.submitCode === 'WORKSPACE_NOT_OCCUPIED'
                  ? { details: { workspaceId: 'ws-1', code: 'WORKSPACE_NOT_OCCUPIED' } } : {}),
              },
            });
          }
          return jsonResponse(202, {
            data: {
              workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'delete',
              operationId: options.operationId ?? 'op-delete', attached: false,
            },
          });
        }
        return jsonResponse(200, {
          data: {
            operationId: 'op-delete', state: 'succeeded', progress: null, progressEvents: [],
            result: {
              action: 'delete', repositoryId: 'git:saga2_server', kind: 'git',
              resultZh: options.outcomeOk === false ? '文件已变化，未移除' : '已移除文件',
              outcomes: [{
                path: 'src/new.ts', ok: options.outcomeOk !== false,
                ...(options.outcomeOk === false ? { errorZh: '文件已被修改，请重新检查' } : {}),
              }],
            },
            errorCode: null, errorZh: null,
          },
        });
      });
      const api = makeApi(fetch);
      const result = await api.mekaWorkspaceVcs({
        workspaceId: 'ws-1', action: 'deleteFile', repositoryId: 'git:saga2_server',
        path: 'src/new.ts', expectedAction: 'untracked', expectedCode: '??',
      });
      return { result, bodies };
    };

    const ok = await run();
    expect(ok.result).toEqual({
      kind: 'accepted', operationId: 'op-delete', resultZh: '已移除文件', errorZh: null, affected: 1,
    });
    expect(ok.bodies).toEqual([{
      repositoryId: 'git:saga2_server', action: 'delete', paths: ['src/new.ts'],
      expected: [{ path: 'src/new.ts', action: 'untracked', code: '??' }], confirm: true,
    }]);

    await expect(run({ outcomeOk: false })).resolves.toMatchObject({
      result: {
        kind: 'rejected', resultZh: '文件已变化，未移除',
        errorZh: '文件已被修改，请重新检查', affected: 0,
      },
    });
    await expect(run({ submitStatus: 403 })).resolves.toMatchObject({ result: { kind: 'mekaReadUnsupported' } });
    await expect(run({ submitStatus: 403, submitCode: 'WORKSPACE_NOT_OCCUPIED' }))
      .resolves.toMatchObject({ result: { kind: 'rejected', errorZh: '先占用这个工作区' } });
    await expect(run({ submitStatus: 404 })).resolves.toMatchObject({ result: { kind: 'mekaReadUnsupported' } });
    await expect(run({ operationId: 'other-op' })).resolves.toMatchObject({ result: { kind: 'unknown' } });
  });

  it('push 缺 confirm 在共享校验层就被拒，一条请求都不发', async () => {
    const fetch = vi.fn(async () => jsonResponse(202, {}));
    const api = makeApi(fetch);
    await expect(api.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'push', repositoryId: 'git:saga2_server',
    } as never)).resolves.toEqual({ kind: 'rejected' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('diff 先 POST 再轮询，成功拿到文本；failed 终态映射 readFailed', async () => {
    const success = makeApi(vi.fn()
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'diff', operationId: 'op-diff' },
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        data: {
          operationId: 'op-diff', state: 'succeeded', progress: null, progressEvents: [],
          result: {
            action: 'diff', repositoryId: 'git:saga2_server', kind: 'git', resultZh: 'ok',
            diff: { path: 'src/a.ts', text: ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n'),
              truncated: false, binary: false, lines: 4 },
          },
          errorCode: null, errorZh: null,
        },
      })));
    await expect(success.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/a.ts',
    })).resolves.toMatchObject({
      kind: 'fileDiff', workspaceId: 'ws-1', repositoryId: 'git:saga2_server', path: 'src/a.ts',
      diff: { path: 'src/a.ts', binary: false, truncated: false, lines: 4 },
    });

    const failed = makeApi(vi.fn()
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'diff', operationId: 'op-diff' },
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        data: {
          operationId: 'op-diff', state: 'failed', progress: null, progressEvents: [],
          result: null, errorCode: 'INTERNAL', errorZh: '读不到文件',
        },
      })));
    await expect(failed.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/a.ts',
    })).resolves.toEqual({ kind: 'readFailed' });
  });

  it('旧 PSB 白名单 403：diff 提交/轮询都快速降级 mekaReadUnsupported', async () => {
    const submit = makeApi(async () => jsonResponse(403, {
      error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。' },
    }));
    await expect(submit.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/a.ts',
    })).resolves.toEqual({ kind: 'mekaReadUnsupported' });

    const poll = makeApi(vi.fn()
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'diff', operationId: 'op-diff' },
      }))
      .mockResolvedValueOnce(jsonResponse(403, {
        error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。' },
      })));
    await expect(poll.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/a.ts',
    })).resolves.toEqual({ kind: 'mekaReadUnsupported' });
  });

  it('catalogue 明确没有 fileDiff 时 main 不再发 diff POST', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(jsonResponse(200, {
      data: {
        workspaceId: 'ws-1', readMode: 'catalog', singleRepositorySnapshot: true, status: 'ready',
        repositories: [{
          id: 'git:saga2_server', kind: 'git', label: 'saga2_server', relPath: 'saga2_server', state: 'ok',
        }],
        filesSupported: true, verifiedGitRevert: true,
      },
    }));
    const api = makeApi(fetch);
    await expect(api.mekaWorkspaceVcs({ workspaceId: 'ws-1', action: 'readCatalogue' }))
      .resolves.toMatchObject({ kind: 'catalogue' });
    await expect(api.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/a.ts',
    })).resolves.toEqual({ kind: 'mekaReadUnsupported' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('旧 PSB 没有 diff 受理口 / operations 读口：快速降级 mekaReadUnsupported，不轮询到超时', async () => {
    const submit404 = makeApi(async () => jsonResponse(404, {
      error: { code: 'NOT_FOUND', message: '没有这个接口' },
    }));
    await expect(submit404.mekaWorkspaceVcs({
      workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/a.ts',
    })).resolves.toEqual({ kind: 'mekaReadUnsupported' });

    const poll404 = makeApi(vi.fn()
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'diff', operationId: 'op-diff' },
      }))
      .mockResolvedValueOnce(jsonResponse(404, {
        error: { code: 'NOT_FOUND', message: '没有这个接口' },
      })));
    vi.useFakeTimers();
    try {
      const pending = poll404.mekaWorkspaceVcs({
        workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/a.ts',
      });
      await vi.advanceTimersByTimeAsync(1_000);
      // 202 受理已证明 operations 读口存在；之后的 404 = 操作过期/PSB 重启，不是「旧端不支持」。
      await expect(pending).resolves.toEqual({ kind: 'readFailed' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('同一 workspace 只保留最新 diff 轮询：切文件会取消上一条，旧请求不再打 PSB', async () => {
    let pollsA = 0;
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { paths: string[] };
        const path = body.paths[0]!;
        return jsonResponse(202, {
          data: {
            workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'diff',
            operationId: path === 'src/a.ts' ? 'op-a' : 'op-b', attached: false,
          },
        });
      }
      if (url.endsWith('/op-a')) {
        pollsA += 1;
        return jsonResponse(200, {
          data: {
            operationId: 'op-a', state: 'running', progress: null, progressEvents: [],
            result: null, errorCode: null, errorZh: null,
          },
        });
      }
      return jsonResponse(200, {
        data: {
          operationId: 'op-b', state: 'succeeded', progress: null, progressEvents: [],
          result: {
            action: 'diff', repositoryId: 'git:saga2_server', kind: 'git', resultZh: 'ok',
            diff: {
              path: 'src/b.ts', text: '--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-a\n+b',
              truncated: false, binary: false, lines: 4,
            },
          },
          errorCode: null, errorZh: null,
        },
      });
    });
    const api = makeApi(fetch);
    vi.useFakeTimers();
    try {
      const a = api.mekaWorkspaceVcs({
        workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/a.ts',
      });
      await vi.advanceTimersByTimeAsync(0);
      const pollsBeforeB = pollsA;
      const b = api.mekaWorkspaceVcs({
        workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/b.ts',
      });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(a).resolves.toEqual({ kind: 'unavailable' });
      await expect(b).resolves.toMatchObject({ kind: 'fileDiff', path: 'src/b.ts' });
      expect(pollsA).toBe(pollsBeforeB);
    } finally {
      vi.useRealTimers();
    }
  });

  it('diff 轮询到预算耗尽返回 unavailable，且只发过一次 POST（不重放写）', async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn()
        .mockResolvedValueOnce(jsonResponse(202, {
          data: { workspaceId: 'ws-1', repositoryId: 'git:saga2_server', action: 'diff', operationId: 'op-diff' },
        }))
        .mockResolvedValue(jsonResponse(200, {
          data: {
            operationId: 'op-diff', state: 'running', progress: null, progressEvents: [],
            result: null, errorCode: null, errorZh: null,
          },
        }));
      const api = makeApi(fetch);
      const pending = api.mekaWorkspaceVcs({
        workspaceId: 'ws-1', action: 'readFileDiff', repositoryId: 'git:saga2_server', path: 'src/a.ts',
      });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(66_000);
      await expect(pending).resolves.toEqual({ kind: 'unavailable' });
      const posts = fetch.mock.calls.filter(([, init]) => init.method === 'POST');
      expect(posts).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
