/**
 * 测试价值
 * - 生产入口与可观察结果：真实 `registerPsbRemoteIpc` / `createPsbApi` 经本机 HTTP 测试端点，
 *   检查哪些确认到达服务端，以及渲染端能读到的状态与业务失败。
 * - Bug／规则依据：原 DELETE 无法确认收尾；§4.2 要求同一身份、锁和释放轮次，且 202 不等于完成。
 * - 现有覆盖缺口：这些入口此前没有占用生命周期读口、确认写口，也没有 HTTP 回执对应性验证。
 * - 最小失败输入：异工作区轮次、过期的锁时刻、缺路由 404、409 业务拒绝、断开 POST 应答。
 * - tier：unit（本机临时端口、Electron 替身，不访问现有部署、没有真实等待）。
 * - 实测耗时：7 条用例 436ms；与接线 guard 同跑总计 2.12s。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager';
import { getMekaRemoteCommandSpec, MEKA_REMOTE_TASK_ROUTES } from '../../../shared/meka-remote-tasks';
import { createMekaTaskClient } from '../mekaTaskClient';
import { MEKA_WORKSPACE_RELEASE_CHANNELS } from '../../../shared/meka-workspace-release';
import { MEKA_REMOTE_TASK_CHANNELS, PSB_CINDY_ROUTES, PSB_REMOTE_CHANNELS } from '../../../shared/psb-remote-workspace';
import { registerPsbRemoteIpc } from '../ipc';
import type { PsbRemoteService } from '../index';
import { createPsbApi } from '../psbClient';

const handlers = vi.hoisted(() => new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, payload: unknown) => Promise<unknown>) => {
    handlers.set(channel, handler);
  } },
  shell: {},
}));
vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: (event: unknown) => {
    if (event !== 'trusted') throw new Error('untrusted renderer');
  },
}));
vi.mock('../index.js', () => ({ getPsbRemoteService: vi.fn() }));
vi.mock('../adminRuntime.js', () => ({ getPsbWorkspaceAdminService: vi.fn() }));
vi.mock('../streamCaptureRuntime.js', () => ({ updatePsbStreamCapture: vi.fn() }));
vi.mock('../../maker-host/psb-workspace-session-release.js', () => ({
  listPendingWorkspaceReleases: vi.fn(),
  onPendingWorkspaceReleasesChanged: vi.fn(),
  releasePsbWorkspaceForSession: vi.fn(),
  retryPendingWorkspaceReleases: vi.fn(),
}));

const workspaceId = 'workspace-1';
const expected = { personId: '12', occupiedAt: 110 };
const occupied = { ...expected, name: 'A', canRelease: true, isMine: true };
const free = { personId: null, occupiedAt: null, name: '', canRelease: false, isMine: false };
const resource = { kind: 'desktop-session', kindZh: '桌面', state: 'pending', count: 1, resourceIds: ['internal-id'] };
const running = {
  workspaceId, releaseId: 'run-1', mode: 'release', state: 'running', phase: 'P1', phaseZh: '关闭桌面',
  actorName: 'A', clientOnline: true, startedAt: 111, heartbeatAt: 112, finishedAt: null,
  elapsedMs: 1, residualCount: 0, resources: [resource], errorZh: null,
};
const succeeded = { ...running, state: 'succeeded', phase: 'P8', finishedAt: 113, resources: [] };
const occupancyPath = PSB_CINDY_ROUTES.mekaWorkspaceOccupancy(workspaceId);
const releasePath = PSB_CINDY_ROUTES.mekaWorkspaceRelease(workspaceId);
const legacyPath = PSB_CINDY_ROUTES.occupy(workspaceId);
const auth = {
  isAuthenticated: true, dataOwnerId: 'test-owner', ownerGeneration: 1,
  user: { id: 'test-member', membershipKind: 'org', orgSlug: 'xd' },
} as unknown as AuthState;

type SeenRequest = { method: string | undefined; path: string | undefined; authorization: string | undefined; body: unknown };
type Reply = (request: SeenRequest, response: ServerResponse) => void;
let origin: string;
let seen: SeenRequest[];
let read: Reply;
let write: Reply;
let legacy: Reply;
let authState: AuthState;

function mekaReleaseReply(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function mekaReleaseConflict(response: ServerResponse, code: string, details: Record<string, unknown>) {
  mekaReleaseReply(response, 409, { error: { code, message: 'raw network stack\nsecret', details: { code, workspaceId, ...details } } });
}

function mekaReleaseSnapshot(occupancy = occupied, release: unknown = null) {
  return { data: { workspaceId, occupancy, release, residuals: [], canRetry: true } };
}

async function mekaTestRequest(request: IncomingMessage, response: ServerResponse) {
  let body = '';
  for await (const chunk of request) body += String(chunk);
  const entry = {
    method: request.method, path: request.url, authorization: request.headers.authorization,
    body: body ? JSON.parse(body) as unknown : null,
  };
  seen.push(entry);
  if (entry.method === 'GET' && entry.path === occupancyPath) read(entry, response);
  else if (entry.method === 'POST' && entry.path === MEKA_REMOTE_TASK_ROUTES.dispatch) {
    const commandId = 'workspace.release';
    mekaReleaseReply(response, 202, { data: { attached: false, task: {
      ...getMekaRemoteCommandSpec(commandId), taskId: 'task-1', commandId, workspaceId, clientId: 'client-1',
      slotKey: 'release', state: 'running', progress: null, result: null, errorCode: null, errorZh: null,
      cancelDisabledReasonZh: 'Release is running', exitCode: null, createdAt: 1, startedAt: 2,
      cancelRequestedAt: null, finishedAt: null, lastLogSeq: 0, logsTruncated: false,
      requestedBy: null, requestedByPersonId: null,
    } } });
  }
  else if (entry.method === 'POST' && entry.path === releasePath) write(entry, response);
  else if (entry.method === 'DELETE' && entry.path === legacyPath) legacy(entry, response);
  else mekaReleaseReply(response, 404, { error: { code: 'NOT_FOUND', message: 'missing fixture route' } });
}

const server = createServer((request, response) => {
  void mekaTestRequest(request, response).catch(() => response.destroy());
});

function mekaReleaseInvoke(channel: string, payload: unknown, event = 'trusted') {
  const invoke = handlers.get(channel);
  if (!invoke) throw new Error(`Unregistered channel: ${channel}`);
  return invoke(event, payload);
}

async function mekaReleaseConfirmation() {
  const snapshot = await mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, { workspaceId });
  expect(snapshot).toMatchObject({ kind: 'ready', occupancy: occupied, confirmationId: expect.any(String) });
  return { workspaceId, expected, confirmationId: (snapshot as { confirmationId: string }).confirmationId };
}

describe('Meka confirmed PSB release through the trusted Main IPC', () => {
  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    seen = [];
    authState = auth;
    read = (_request, response) => mekaReleaseReply(response, 200, mekaReleaseSnapshot());
    write = (_request, response) => mekaReleaseReply(response, 200, { data: { workspaceId, occupancy: free, release: succeeded } });
    legacy = (_request, response) => mekaReleaseConflict(response, 'RELEASE_CONFIRM_REQUIRED', {});
    handlers.clear();
    const api = createPsbApi({
      getAuthState: () => authState,
      tokens: { getToken: async () => 'test-connection-token', invalidate: () => {} },
      fetch: (url, options) => fetch(origin + new URL(url).pathname, options),
      logger: { debug: () => {}, info: () => {}, warn: () => {} },
    });
    const mekaTaskClient = createMekaTaskClient({
      getScope: () => 'test-owner',
      getToken: async () => ({ ok: true, token: 'test-connection-token', audience: 'fixture' }),
      invalidateToken: () => {},
      prepareMekaDispatch: api.prepareMekaDispatch,
      fetch: (url, options) => fetch(origin + new URL(url).pathname, options),
    });
    registerPsbRemoteIpc(() => ({
      mekaTaskClient,
      readMekaWorkspaceRelease: api.readMekaWorkspaceRelease,
      releaseMekaWorkspaceWithTeardown: api.releaseMekaWorkspaceWithTeardown,
      releaseWorkspace: async (id: string) => (await api.releaseWorkspace(id)).workspace,
    } as unknown as PsbRemoteService));
  });

  it('requires a fresh Main confirmation for unified release and supports a separately confirmed residual retry', async () => {
    const mekaDispatch = (payload: unknown) => mekaReleaseInvoke(MEKA_REMOTE_TASK_CHANNELS.DISPATCH, {
      commandId: 'workspace.release', workspaceId, clientId: 'client-1', confirm: true, payload,
    });
    const mekaWrites = () => seen.filter((entry) => entry.path === MEKA_REMOTE_TASK_ROUTES.dispatch);
    await expect(mekaDispatch({ expected })).rejects.toThrow('MEKA_TASK_CONFIRMATION_STALE');
    const expired = await mekaReleaseConfirmation();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300_001);
    try {
      await expect(mekaDispatch({ expected, confirmationId: expired.confirmationId })).rejects.toThrow('MEKA_TASK_CONFIRMATION_STALE');
    } finally {
      clock.mockRestore();
    }
    const { confirmationId } = await mekaReleaseConfirmation();
    await expect(mekaDispatch({ expected: { personId: null, occupiedAt: null }, confirmationId }))
      .rejects.toThrow('MEKA_TASK_CONFIRMATION_STALE');
    const readUnchanged = read;
    read = (_request, response) => mekaReleaseReply(response, 200, { data: {
      ...mekaReleaseSnapshot().data, residuals: [resource],
    } });
    await expect(mekaDispatch({ expected, confirmationId })).rejects.toThrow('MEKA_TASK_CONFIRMATION_STALE');
    read = readUnchanged;
    expect(mekaWrites()).toHaveLength(0);
    const outcomes = await Promise.allSettled([
      mekaDispatch({ expected, confirmationId }), mekaDispatch({ expected, confirmationId }),
    ]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(mekaDispatch({ expected, confirmationId })).rejects.toThrow('MEKA_TASK_CONFIRMATION_STALE');
    expect(mekaWrites()).toHaveLength(1);
    expect(mekaWrites()[0].body).toEqual({
      commandId: 'workspace.release', workspaceId, clientId: 'client-1', confirm: true, payload: { expected },
    });

    read = (_request, response) => mekaReleaseReply(response, 200, { data: {
      workspaceId, occupancy: free, release: { ...succeeded, state: 'succeeded-with-residuals', residualCount: 1 },
      residuals: [{ ...resource, state: 'unknown' }], canRetry: true,
    } });
    const fresh = await mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, { workspaceId }) as { confirmationId: string };
    expect(fresh.confirmationId).toEqual(expect.any(String));
    expect(fresh.confirmationId).not.toBe(confirmationId);
    const vacancy = { personId: null, occupiedAt: null };
    await expect(mekaDispatch({ expected: vacancy, confirmationId: fresh.confirmationId })).resolves.toMatchObject({
      task: { commandId: 'workspace.release' },
    });
    expect(mekaWrites()[1].body).toMatchObject({ payload: { expected: vacancy } });
  });

  it('reads without writing and sends only the host constant plus the original lock once', async () => {
    const input = await mekaReleaseConfirmation();
    expect(seen).toEqual([{ method: 'GET', path: occupancyPath, authorization: 'Bearer test-connection-token', body: null }]);
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, { ...input, confirm: true }))
      .rejects.toThrow('INVALID_PARAMS');
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, input, 'untrusted')).rejects.toThrow('untrusted renderer');
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, input)).resolves.toMatchObject({
      kind: 'settled', occupancy: free, release: { releaseId: 'run-1', state: 'succeeded' },
    });
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, input)).resolves.toEqual({
      kind: 'rejected', reason: { code: 'STALE_CONFIRMATION' },
    });
    expect(seen.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
      { method: 'GET', path: occupancyPath, body: null },
      { method: 'GET', path: occupancyPath, body: null },
      { method: 'POST', path: releasePath, body: { confirm: 'release-with-teardown', expected } },
    ]);
  });

  it('treats a 202 as accepted and only returns the requested release progress', async () => {
    const input = await mekaReleaseConfirmation();
    write = (_request, response) => mekaReleaseReply(response, 202, {
      data: { workspaceId, releaseId: 'run-1', attached: true, state: 'releasing', mode: 'release', resources: [resource] },
    });
    const result = await mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, input);
    expect(result).toMatchObject({ kind: 'accepted', releaseId: 'run-1', attached: true, resources: [{ kind: 'desktop-session' }] });
    expect(JSON.stringify(result)).not.toContain('internal-id');
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, { workspaceId })).resolves.toEqual({
      kind: 'rejected', reason: { code: 'RELEASE_CHANGED' },
    });
    const poll = { workspaceId, expectedReleaseId: 'run-1' };
    read = (_request, response) => mekaReleaseReply(response, 200, mekaReleaseSnapshot(occupied, running));
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, poll)).resolves.toMatchObject({
      kind: 'ready', confirmationId: null, release: { releaseId: 'run-1', state: 'running' },
    });
    read = (_request, response) => mekaReleaseReply(response, 200, mekaReleaseSnapshot(occupied, { ...running, releaseId: 'run-2' }));
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, poll)).resolves.toEqual({
      kind: 'rejected', reason: { code: 'RELEASE_CHANGED' },
    });
    read = (_request, response) => mekaReleaseReply(response, 200, mekaReleaseSnapshot(occupied, { ...running, workspaceId: 'foreign' }));
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, poll)).resolves.toEqual({
      kind: 'rejected', reason: { code: 'INVALID_RESPONSE' },
    });
    read = (_request, response) => mekaReleaseReply(response, 200, {
      data: { workspaceId, occupancy: free, release: succeeded, residuals: [], canRetry: false },
    });
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, poll)).resolves.toMatchObject({
      kind: 'ready', occupancy: free, release: { state: 'succeeded' },
    });
    expect(seen.filter((request) => request.method !== 'GET')).toHaveLength(1);
  });

  it('rejects a switched account, a newer lock for the same person and a replaced release before POST', async () => {
    const original = await mekaReleaseConfirmation();
    authState = { ...auth, dataOwnerId: 'different-owner', ownerGeneration: 2 };
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, original)).resolves.toMatchObject({
      kind: 'rejected', reason: { code: 'STALE_CONFIRMATION' },
    });
    authState = auth;
    read = (_request, response) => mekaReleaseReply(response, 200, mekaReleaseSnapshot({ ...occupied, occupiedAt: 120 }));
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, original)).resolves.toMatchObject({
      kind: 'rejected', reason: { code: 'OCCUPANCY_CHANGED', occupancy: { occupiedAt: 120 } },
    });
    read = (_request, response) => mekaReleaseReply(response, 200, mekaReleaseSnapshot(occupied, succeeded));
    const retry = await mekaReleaseConfirmation();
    read = (_request, response) => mekaReleaseReply(response, 200, mekaReleaseSnapshot(occupied, { ...succeeded, releaseId: 'run-2' }));
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, retry)).resolves.toMatchObject({
      kind: 'rejected', reason: { code: 'RELEASE_CHANGED' },
    });
    expect(seen.every((request) => request.method === 'GET')).toBe(true);
  });

  it('preserves typed known conflicts, not transport text, and never downgrades a confirmed request', async () => {
    const input = await mekaReleaseConfirmation();
    write = (_request, response) => mekaReleaseConflict(response, 'RELEASE_BLOCKED', {
      releaseId: 'run-1', phase: 'P5', reasonZh: '桌面未能停止', resources: [resource],
    });
    const blocked = await mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, input);
    expect(blocked).toMatchObject({
      kind: 'rejected', reason: { code: 'RELEASE_BLOCKED', reasonZh: '桌面未能停止', releaseId: 'run-1' },
    });
    expect(JSON.stringify(blocked)).not.toMatch(/secret|internal-id/);
    const next = await mekaReleaseConfirmation();
    write = (_request, response) => mekaReleaseReply(response, 404, {
      error: { code: 'NOT_FOUND', message: `No route for POST ${releasePath}.` },
    });
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, next)).resolves.toEqual({ kind: 'unsupported' });
    expect(seen.filter((request) => request.method === 'DELETE')).toHaveLength(0);
  });

  it('recognizes exact legacy route absence but not workspace absence; legacy remains DELETE without confirmation', async () => {
    read = (_request, response) => mekaReleaseReply(response, 404, {
      error: { code: 'NOT_FOUND', message: `No route for GET ${occupancyPath}.` },
    });
    const input = { workspaceId };
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, input)).resolves.toEqual({ kind: 'unsupported' });
    read = (_request, response) => mekaReleaseReply(response, 404, {
      error: { code: 'NOT_FOUND', message: 'Workspace not found' },
    });
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, input)).resolves.toEqual({
      kind: 'rejected', reason: { code: 'NOT_FOUND' },
    });
    await expect(mekaReleaseInvoke(PSB_REMOTE_CHANNELS.RELEASE_WORKSPACE, input))
      .rejects.toThrow(/PRECONDITION_FAILED.*RELEASE_CONFIRM_REQUIRED/);
    expect(seen.at(-1)).toMatchObject({ method: 'DELETE', path: legacyPath, body: null });
  });

  it.each(['lost receipt', 'foreign receipt'])('does not replay POST after a %s', async (scenario) => {
    const input = await mekaReleaseConfirmation();
    write = (_request, response) => {
      if (scenario === 'lost receipt') response.destroy();
      else mekaReleaseReply(response, 202, { data: {
        workspaceId: 'foreign', releaseId: 'run-1', attached: false, state: 'releasing', mode: 'release', resources: [],
      } });
    };
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, input)).resolves.toEqual({ kind: 'unknown' });
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, { workspaceId })).resolves.toEqual({
      kind: 'rejected', reason: { code: 'OUTCOME_UNKNOWN' },
    });
    await expect(mekaReleaseInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, input)).resolves.toMatchObject({
      kind: 'rejected', reason: { code: 'STALE_CONFIRMATION' },
    });
    expect(seen.filter((request) => request.method !== 'GET')).toHaveLength(1);
  });
});
