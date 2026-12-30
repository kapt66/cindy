import { describe, expect, it, vi } from 'vitest';

import type { AuthState } from '../../authManager';
import { createIpcError } from '../../../shared/ipc-errors';
import {
  PSB_FAILURE_DESCRIPTORS,
  psbBannerMessageKeyForIpcCode,
  psbFailureMessageKeyForIpcCode,
  psbIpcCodeForFailure,
  psbRemoteFailureFromIpcError,
  type PsbFailureDescriptor,
} from '../../../shared/psb-remote-workspace';
import {
  createPsbApi,
  PsbClientError,
  PSB_HTTP_MAX_RESPONSE_BYTES,
  psbMessageKeyForErrorCode,
  readWorkspaceWebUrl,
} from '../psbClient';
import type { PsbConnectionTokenPort } from '../psbAuth';

const AUTH_STATE = {
  isAuthenticated: true,
  dataOwnerId: 'owner-1',
  user: { id: 'membership-1', membershipKind: 'org', orgSlug: 'xd' },
} as unknown as AuthState;

const LOGGER = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };

interface TokenHarness {
  readonly port: PsbConnectionTokenPort;
  readonly tokenCalls: number[];
  readonly invalidated: number[];
}

function makeTokens(): TokenHarness {
  const tokenCalls: number[] = [];
  const invalidated: number[] = [];
  return {
    port: {
      getToken: async () => {
        tokenCalls.push(tokenCalls.length + 1);
        return `token-${tokenCalls.length}`;
      },
      invalidate: () => {
        invalidated.push(invalidated.length + 1);
      },
    },
    tokenCalls,
    invalidated,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeApi(
  fetchImpl: (input: string, init: RequestInit) => Promise<Response>,
  tokens: PsbConnectionTokenPort,
  overrides: Partial<Parameters<typeof createPsbApi>[0]> = {},
) {
  return createPsbApi({
    fetch: fetchImpl,
    getAuthState: () => AUTH_STATE,
    tokens,
    logger: LOGGER,
    ...overrides,
  });
}

describe('Meka workspace note', () => {
  it('sends occupied note only when non-empty after trim, keeping the legacy body otherwise', async () => {
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>(async () =>
      jsonResponse(200, { data: { id: 'ws-1', note: '夜班交接' } }));
    const api = makeApi(fetch, makeTokens().port);
    await api.occupyWorkspace('ws-1');
    expect(fetch.mock.calls[0]?.[1].body).toBeUndefined();
    await api.occupyWorkspace('ws-1', '  夜班交接  ');
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1].body))).toEqual({ note: '夜班交接' });
    await api.occupyWorkspace('ws-1', '   ');
    expect(fetch.mock.calls[2]?.[1].body).toBeUndefined();
  });

  it('PATCHes the note, maps old routes to unsupported and rejects invalid without success', async () => {
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(200, { data: { id: 'ws-1', note: '新备注' } }))
      .mockResolvedValueOnce(jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'x' } }))
      .mockResolvedValueOnce(jsonResponse(400, {
        error: { code: 'BAD_REQUEST', message: 'note too long', details: { code: 'BAD_REQUEST' } },
      }))
      .mockResolvedValueOnce(jsonResponse(403, {
        error: { code: 'FORBIDDEN', message: 'not occupied', details: { code: 'WORKSPACE_NOT_OCCUPIED' } },
      }));
    const api = makeApi(fetch, makeTokens().port);
    await expect(api.updateWorkspaceNote({ workspaceId: 'ws-1', note: '新备注' }))
      .resolves.toMatchObject({ kind: 'updated', workspace: { id: 'ws-1', note: '新备注' } });
    expect(fetch.mock.calls[0]?.[1].method).toBe('PATCH');
    expect(new URL(fetch.mock.calls[0]![0]).pathname).toMatch(/\/api\/cindy\/remote\/workspaces\/ws-1\/note$/);
    expect(fetch.mock.calls[0]?.[1].body).toBe(JSON.stringify({ note: '新备注' }));
    await expect(api.updateWorkspaceNote({ workspaceId: 'ws-1', note: 'x' }))
      .resolves.toEqual({ kind: 'unsupported' });
    await expect(api.updateWorkspaceNote({ workspaceId: 'ws-1', note: 'x' }))
      .resolves.toEqual({ kind: 'rejected', reason: 'invalid' });
    await expect(api.updateWorkspaceNote({ workspaceId: 'ws-1', note: 'x' }))
      .resolves.toEqual({ kind: 'rejected', reason: 'not-occupied' });
  });
});

describe('Unity PlayMode', () => {
  const view = (action: 'status' | 'start' | 'stop') => ({
    workspaceId: 'ws-1', operationId: 'op-1', action,
    state: action === 'status' ? 'playing' : action === 'start' ? 'started' : 'stopped',
    isPlaying: action !== 'stop', projectPath: 'D:\\ws\\unity', reasonZh: 'ok',
    durationMs: 12, changed: action !== 'status', reportedAt: 1_795_000_000_000,
  });

  it('sends the exact action body and parses known states', async () => {
    for (const action of ['status', 'start', 'stop'] as const) {
      const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>(async () =>
        jsonResponse(200, { data: view(action) }));
      const api = makeApi(fetch, makeTokens().port);
      await expect(api.unityPlaymode({ workspaceId: 'ws-1', action }))
        .resolves.toMatchObject({ kind: 'completed', action, state: view(action).state, isPlaying: view(action).isPlaying });
      expect(fetch.mock.calls[0]?.[1].body).toBe(JSON.stringify({ action }));
      expect(fetch.mock.calls[0]?.[1].method).toBe('POST');
    }
  });

  it('maps old routes / 403 / 409 / malformed states without fake success', async () => {
    const old = makeApi(async () => jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'x' } }), makeTokens().port);
    await expect(old.unityPlaymode({ workspaceId: 'ws-1', action: 'status' }))
      .resolves.toMatchObject({ kind: 'unsupported', state: null });
    const forbidden = makeApi(async () => jsonResponse(403, {
      error: { code: 'FORBIDDEN', message: 'not allowed', details: { code: 'WORKSPACE_OCCUPIED_BY_OTHER' } },
    }), makeTokens().port);
    await expect(forbidden.unityPlaymode({ workspaceId: 'ws-1', action: 'start' }))
      .resolves.toMatchObject({ kind: 'rejected', failureCode: 'WORKSPACE_OCCUPIED_BY_OTHER', state: null });
    const busy = makeApi(async () => jsonResponse(409, {
      error: { code: 'CONFLICT', message: 'busy', details: { code: 'UNITY_PLAYMODE_BUSY' } },
    }), makeTokens().port);
    await expect(busy.unityPlaymode({ workspaceId: 'ws-1', action: 'stop' }))
      .resolves.toMatchObject({ kind: 'rejected', failureCode: 'UNITY_PLAYMODE_BUSY' });
    const malformed = makeApi(async () => jsonResponse(200, {
      data: { ...view('start'), state: 'future-state' },
    }), makeTokens().port);
    await expect(malformed.unityPlaymode({ workspaceId: 'ws-1', action: 'start' }))
      .resolves.toMatchObject({ kind: 'unavailable', state: null });
    const network = makeApi(async () => { throw new Error('lost'); }, makeTokens().port);
    await expect(network.unityPlaymode({ workspaceId: 'ws-1', action: 'status' }))
      .resolves.toMatchObject({ kind: 'unavailable' });
    const timeout = makeApi((_url, init) => new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }), makeTokens().port, { timeoutMs: 10 });
    await expect(timeout.unityPlaymode({ workspaceId: 'ws-1', action: 'status' }))
      .resolves.toMatchObject({ kind: 'unavailable' });
  });
});

describe('Meka occupancy transfer', () => {
  const input = {
    workspaceId: 'workspace-1', expectedPersonId: '12', expectedOccupiedAt: 100, recipientId: '24',
  };

  it('projects only the safe candidate fields and commits the selected stable id once', async () => {
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(200, {
        data: { recipients: [{ personId: '24', name: '同事', email: 'not-for-renderer' }] },
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        data: { workspaceId: 'workspace-1', occupancy: { personId: '24', occupiedAt: 101 } },
      }));
    const api = makeApi(fetch, makeTokens().port);
    await expect(api.mekaWorkspaceTransferRecipients(input.workspaceId)).resolves.toEqual([
      { personId: '24', name: '同事' },
    ]);
    await expect(api.mekaTransferWorkspace(input)).resolves.toEqual({ kind: 'transferred' });
    expect(fetch.mock.calls[1]?.[1].body).toBe(JSON.stringify({
      expectedPersonId: '12', expectedOccupiedAt: 100, recipientId: '24',
    }));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('maps force transfer detail codes to actionable reasons and sends force once', async () => {
    const cases = [
      ['FORCE_TRANSFER_UNAVAILABLE', 'unsupported'],
      ['FORCE_TRANSFER_TEARDOWN_FAILED', 'release-failed'],
      ['FORCE_TRANSFER_IN_PROGRESS', 'force-in-progress'],
      ['OCCUPANCY_CHANGED', 'occupancy-changed'],
    ] as const;
    for (const [detailsCode, reason] of cases) {
      const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>(async () => jsonResponse(409, {
        error: { code: 'CONFLICT', message: 'force failed', details: { code: detailsCode, stage: 'teardown' } },
      }));
      const api = makeApi(fetch, makeTokens().port);
      await expect(api.mekaTransferWorkspace({ ...input, force: true }))
        .resolves.toEqual({ kind: 'rejected', reason });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]?.[1].body).toBe(JSON.stringify({
        expectedPersonId: '12', expectedOccupiedAt: 100, recipientId: '24', force: true,
      }));
    }
    const forbidden = makeApi(async () => jsonResponse(403, {
      error: { code: 'FORBIDDEN', message: 'not allowed', details: { code: 'FORBIDDEN' } },
    }), makeTokens().port);
    await expect(forbidden.mekaTransferWorkspace({ ...input, force: true }))
      .resolves.toEqual({ kind: 'rejected', reason: 'forbidden' });
  });

  it('does not retry a network failure or accept a receipt for another recipient', async () => {
    const failed = vi.fn(async () => { throw new Error('lost response'); });
    const api = makeApi(failed, makeTokens().port);
    await expect(api.mekaTransferWorkspace(input)).resolves.toEqual({ kind: 'pending' });
    expect(failed).toHaveBeenCalledTimes(1);
    const wrongReceipt = makeApi(async () => jsonResponse(200, {
      data: { workspaceId: input.workspaceId, occupancy: { personId: '25', occupiedAt: 101 } },
    }), makeTokens().port);
    await expect(wrongReceipt.mekaTransferWorkspace(input)).resolves.toEqual({ kind: 'pending' });
  });

  it('blocks unknown transfers across client recreation until a fresh changed occupancy, scoped to the owner', async () => {
    const mekaTransferAttempts = new Map();
    let mekaAuth = AUTH_STATE;
    const getAuthState = () => mekaAuth;
    const mekaRow = (occupiedAt: number) => jsonResponse(200, {
      data: { workspaces: [{ id: input.workspaceId, occupancy: { occupied: true, personId: '12', occupiedAt } }] },
    });
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockRejectedValueOnce(new Error('lost response'))
      .mockRejectedValueOnce(new Error('refresh failed'))
      .mockResolvedValueOnce(mekaRow(100))
      .mockResolvedValueOnce(jsonResponse(200, { data: { recipients: [] } }))
      .mockResolvedValueOnce(mekaRow(101));
    const makeMekaClient = () => makeApi(fetch, makeTokens().port, { mekaTransferAttempts, getAuthState });
    await expect(makeMekaClient().mekaTransferWorkspace(input)).resolves.toEqual({ kind: 'pending' });
    const mekaReopened = makeMekaClient();
    await expect(mekaReopened.mekaWorkspaceTransferRecipients(input.workspaceId)).resolves.toEqual({ kind: 'pending' });
    await expect(mekaReopened.mekaWorkspaceTransferRecipients(input.workspaceId, true)).resolves.toEqual({ kind: 'pending' });
    await expect(mekaReopened.mekaWorkspaceTransferRecipients(input.workspaceId, true)).resolves.toEqual({ kind: 'pending' });
    await expect(mekaReopened.mekaTransferWorkspace(input)).resolves.toEqual({ kind: 'pending' });
    mekaAuth = { ...AUTH_STATE, dataOwnerId: 'owner-2' };
    await expect(mekaReopened.mekaWorkspaceTransferRecipients(input.workspaceId)).resolves.toEqual([]);
    mekaAuth = AUTH_STATE;
    await expect(mekaReopened.mekaWorkspaceTransferRecipients(input.workspaceId, true)).resolves.toEqual({ kind: 'meka-cleared' });
    await expect(mekaReopened.mekaTransferWorkspace(input)).resolves.toEqual({ kind: 'rejected', reason: 'occupancy-changed' });
    expect(fetch.mock.calls.filter(([, request]) => request.method === 'POST')).toHaveLength(1);
  });

  it('does not clear another auth generation with a late occupancy read', async () => {
    let mekaAuth = AUTH_STATE;
    let mekaRespond: (response: Response) => void = () => {};
    let mekaStarted: () => void = () => {};
    const mekaReadStarted = new Promise<void>((resolve) => { mekaStarted = resolve; });
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockRejectedValueOnce(new Error('lost response'))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => {
        mekaRespond = resolve;
        mekaStarted();
      }));
    const api = makeApi(fetch, makeTokens().port, { getAuthState: () => mekaAuth });
    await expect(api.mekaTransferWorkspace(input)).resolves.toEqual({ kind: 'pending' });
    const mekaRead = api.mekaWorkspaceTransferRecipients(input.workspaceId, true);
    await mekaReadStarted;
    mekaAuth = { ...AUTH_STATE, dataOwnerId: 'owner-2' };
    mekaRespond(jsonResponse(200, {
      data: { workspaces: [{ id: input.workspaceId, occupancy: { occupied: false, personId: null, occupiedAt: null } }] },
    }));
    await expect(mekaRead).resolves.toEqual({ kind: 'pending' });
    mekaAuth = AUTH_STATE;
    await expect(api.mekaTransferWorkspace(input)).resolves.toEqual({ kind: 'pending' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('Meka VCS execution', () => {
  const workspaceId = 'ws-run';
  const executionId = '99999999-9999-4999-8999-999999999999';
  const confirmationToken = 'x'.repeat(43);
  const repositoryId = 'git:.';
  const catalogueInput = { workspaceId, action: 'readCatalogue' } as const;
  const prepare = { workspaceId, action: 'prepareVcsExecution', intent: { action: 'pull-all' } } as const;
  const read = { workspaceId, action: 'readVcsExecution', executionId } as const;
  const cancel = { workspaceId, action: 'cancelVcsExecution', executionId } as const;
  const row = { repositoryId, kind: 'git', state: 'pending' };
  const p4 = { repositoryId: 'p4:fixture://depot/sub', kind: 'p4', state: 'pending' };
  const skipped = { ...p4, state: 'skipped', reason: 'cancel-requested' };
  const rows = [row, p4];
  const repositories = rows.map((item) => ({ id: item.repositoryId, kind: item.kind, label: item.repositoryId,
    relPath: item.kind === 'git' ? '.' : 'sub', state: 'ok' }));
  const directory = { workspaceId, readMode: 'catalog', singleRepositorySnapshot: true, status: 'ready', repositories,
    mekaVcsBatchExecutionActions: ['pull-all', 'reset-all'] };
  const envelope = (data: unknown, status = 200) => jsonResponse(status, { data });
  const lease = (occupiedAt = 123) => envelope({ workspaces: [{ id: workspaceId, clientId: 'peer', clientOnline: true,
    state: 'ready', occupancy: { occupied: true, byMe: true, personId: '12', occupiedAt } }] });
  const head = 'a'.repeat(40);
  const sameTree = { repositoryId, kind: 'git', state: 'unchanged', version: { kind: 'git', head, targetOid: head }, files: [] };
  const gitUpdate = { ...sameTree, state: 'ready', version: { ...sameTree.version, targetOid: 'b'.repeat(40) },
    files: [{ relativePath: 'src/File with space.txt', effect: 'delete' }] };
  const p4Update = { repositoryId: p4.repositoryId, kind: 'p4', state: 'ready',
    version: { kind: 'p4-sync', upperChange: '200' },
    files: [{ relativePath: 'Config/file.txt', effect: 'sync-file', haveRevision: '6', targetRevision: '7' }] };
  const gitReset = { ...sameTree, state: 'ready',
    files: [{ relativePath: 'src/File with space.txt', effect: 'discard-worktree' }] };
  const p4Reset = { ...p4Update, version: { kind: 'p4-default-edit-revert' },
    files: [{ relativePath: 'Config/file.txt', effect: 'discard-default-edit', haveRevision: '6', targetRevision: '6' }] };
  const plan = (fields: Record<string, unknown> = {}) => envelope({
    workspaceId, confirmationToken, expiresAt: Date.now() + 60_000, action: 'pull-all', state: 'confirmable',
    rows: [gitUpdate, p4Update], ...fields,
  });
  const view = (fields: Record<string, unknown> = {}, status = 200) => envelope({
    workspaceId, executionId, action: 'pull-all', state: 'running', rows, logLines: [], logsTruncated: false, ...fields,
  }, status);
  const log = (sequence: number) => ({ sequence, repositoryId, code: 'proof-verified', text: '已复核操作目标与确认依据。' });
  const ready = () => vi.fn().mockResolvedValueOnce(envelope(directory)).mockResolvedValueOnce(lease()).mockResolvedValueOnce(plan());
  const getConfirmation = async (api: ReturnType<typeof makeApi>) => {
    await api.mekaWorkspaceVcs(catalogueInput);
    const result = await api.mekaWorkspaceVcs(prepare);
    expect(result).toMatchObject({ kind: 'mekaVcsExecutionPlan', action: 'pull-all', rows,
      batchImpact: { state: 'confirmable', rows: [gitUpdate, p4Update] } });
    expect(result).not.toHaveProperty('confirmationToken');
    if (result.kind !== 'mekaVcsExecutionPlan' || !result.confirmationId) throw new Error('missing plan');
    return { workspaceId, action: 'submitVcsExecution', confirmationId: result.confirmationId } as const;
  };

  it('requires explicit complete batch capability, not old flags, mixed action lists or partial directories', async () => {
    const { mekaVcsBatchExecutionActions: _batch, ...legacy } = directory;
    const fetch = vi.fn()
      .mockResolvedValueOnce(envelope({ mekaVcsExecutions: true, repositoryManagement: { repositories } }))
      .mockResolvedValueOnce(envelope({ ...directory, partial: true }))
      .mockResolvedValueOnce(envelope({ ...legacy, mekaVcsExecutions: true, mekaVcsExecutionActions: ['pull-all', 'reset-all'] }))
      .mockResolvedValueOnce(envelope({ ...directory, mekaVcsBatchExecutionActions: ['pull-all', 'restore-file'] }))
      .mockResolvedValueOnce(envelope({ ...directory, repositories: [repositories[0], { ...repositories[1], relPath: 'C:/private' }] }));
    const api = makeApi(fetch, makeTokens().port);
    for (const _case of [1, 2, 3, 4, 5]) {
      const result = await api.mekaWorkspaceVcs(catalogueInput);
      expect(result).not.toHaveProperty('mekaVcsExecutions');
      expect(result).not.toHaveProperty('mekaVcsBatchExecutionActions');
      await expect(api.mekaWorkspaceVcs(prepare)).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs({ ...prepare, intent: { action: 'reset-all' } })).resolves.toEqual({ kind: 'unavailable' });
    }
    await expect(api.mekaWorkspaceVcs({ ...prepare, intent: { action: 'restore-file', repositoryId, proofId: 'p'.repeat(32) } }))
      .resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs({ workspaceId: 'ws-without-capability', action: 'pull', repositoryId }))
      .resolves.toEqual({ kind: 'rejected' });
    expect(fetch.mock.calls.map(([url, init]) => [new URL(url).search, init.method])).toEqual([
      ['?catalog=1', 'GET'], ['?catalog=1', 'GET'], ['?catalog=1', 'GET'], ['?catalog=1', 'GET'], ['?catalog=1', 'GET'],
    ]);
  });

  it('projects each original reset file and fixed version, takes only the original remote expiry, and reads the accepted reset ID', async () => {
    const expiresAt = Date.now() + 24_000;
    const fetch = vi.fn().mockResolvedValueOnce(envelope(directory)).mockResolvedValueOnce(lease())
      .mockResolvedValueOnce(plan({ action: 'reset-all', rows: [gitReset, p4Reset], expiresAt }))
      .mockResolvedValueOnce(lease()).mockResolvedValueOnce(view({ action: 'reset-all' }, 202))
      .mockResolvedValueOnce(view({ action: 'reset-all', state: 'succeeded',
        rows: rows.map((item) => ({ ...item, state: 'succeeded' })) }));
    const api = makeApi(fetch, makeTokens().port);
    expect(await api.mekaWorkspaceVcs(catalogueInput)).toHaveProperty('mekaVcsBatchExecutionActions', ['pull-all', 'reset-all']);
    const prepared = await api.mekaWorkspaceVcs({ ...prepare, intent: { action: 'reset-all' } });
    expect(prepared).toEqual({ kind: 'mekaVcsExecutionPlan', workspaceId, action: 'reset-all',
      rows, batchImpact: { state: 'confirmable', rows: [gitReset, p4Reset] },
      confirmationId: expect.any(String), expiresAt });
    if (prepared.kind !== 'mekaVcsExecutionPlan' || !prepared.confirmationId) throw new Error('missing reset plan');
    const submit = { workspaceId, action: 'submitVcsExecution', confirmationId: prepared.confirmationId } as const;
    await expect(api.mekaWorkspaceVcs(submit)).resolves.toMatchObject({ kind: 'mekaVcsExecutionAccepted', action: 'reset-all', executionId });
    await expect(api.mekaWorkspaceVcs(read)).resolves.toMatchObject({ kind: 'mekaVcsExecutionStatus', action: 'reset-all', state: 'succeeded' });
    await expect(api.mekaWorkspaceVcs(submit)).resolves.toEqual({ kind: 'stale' });
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST').map(([, init]) => JSON.parse(init.body)))
      .toEqual([{ action: 'reset-all' }, { confirmationToken }]);
  });

  it.each(['blocked', 'unchanged'] as const)('keeps a valid %s strict reply readable without minting a local confirmation', async (state) => {
    const gitOther = { id: 'git:sub', kind: 'git', relPath: 'sub', label: 'sub', state: 'ok' };
    const impact = state === 'blocked'
      ? [gitUpdate, { repositoryId: p4.repositoryId, kind: 'p4', state: 'blocked', reason: 'incomplete' }]
      : [sameTree, { ...sameTree, repositoryId: gitOther.id }];
    const fetch = vi.fn().mockResolvedValueOnce(envelope(state === 'blocked' ? directory : { ...directory, repositories: [repositories[0], gitOther] }))
      .mockResolvedValueOnce(lease())
      .mockResolvedValueOnce(plan({ state, rows: impact, confirmationToken: null, expiresAt: null }));
    const api = makeApi(fetch, makeTokens().port);
    await api.mekaWorkspaceVcs(catalogueInput);
    await expect(api.mekaWorkspaceVcs(prepare)).resolves.toMatchObject({
      kind: 'mekaVcsExecutionPlan', confirmationId: null, expiresAt: null, batchImpact: { state, rows: impact },
    });
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  it('rejects an entire confirmable plan rather than dropping absent repositories, unsafe or mismatched file impacts', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(envelope(directory));
    const api = makeApi(fetch, makeTokens().port);
    await api.mekaWorkspaceVcs(catalogueInput);
    const withFiles = (...files: unknown[]) => [{ ...gitUpdate, files }, p4Update];
    const invalid = [
      { state: undefined, rows },
      { rows: [gitUpdate] },
      { rows: [gitUpdate, { ...p4Update, repositoryId }] },
      { rows: [gitUpdate, { ...p4Update, kind: 'git' }] },
      { rows: withFiles({ relativePath: 'C:/host/private.txt', effect: 'delete' }) },
      { rows: withFiles({ relativePath: 'sub/Config/file.txt', effect: 'delete' }) },
      { rows: withFiles(...gitUpdate.files, { relativePath: 'SRC/File with space.txt', effect: 'modify' }) },
      { rows: withFiles({ relativePath: 'src/safe.txt', effect: 'discard-worktree' }) },
      { rows: withFiles({ relativePath: 'src/safe.txt', effect: 'delete', truncated: true }) },
      { rows: [gitUpdate, { ...p4Update, files: [{ ...p4Update.files[0], targetRevision: '6' }] }] },
      { rows: [gitUpdate, { repositoryId: p4.repositoryId, kind: 'p4', state: 'blocked', reason: 'incomplete' }] },
      { state: 'blocked', rows: [gitUpdate, { repositoryId: p4.repositoryId, kind: 'p4', state: 'blocked', reason: 'incomplete' }] },
    ];
    for (const fields of invalid) {
      fetch.mockResolvedValueOnce(lease()).mockResolvedValueOnce(plan(fields));
      await expect(api.mekaWorkspaceVcs(prepare)).resolves.toEqual({ kind: 'unavailable' });
    }
    expect(fetch.mock.calls.filter(([url, init]) => init.method === 'POST' && new URL(url).pathname.endsWith('/executions')))
      .toHaveLength(0);
  });

  it('uses one local handle, projects real progress and cursor delta, and waits for a verified GET to stop', async () => {
    vi.useFakeTimers();
    try {
      const started = [{ ...row, state: 'dispatched', progress: { phase: 'fetch', percent: 42 } }, p4];
      const fetch = ready().mockResolvedValueOnce(lease()).mockResolvedValueOnce(view({}, 202))
        .mockResolvedValueOnce(view({ rows: started, logLines: [log(1)] }))
        .mockResolvedValueOnce(lease())
        .mockResolvedValueOnce(view({ state: 'stopping', rows: started, logLines: [log(1)] }))
        .mockResolvedValueOnce(view({ state: 'stopping', rows: started }))
        .mockResolvedValueOnce(view({ state: 'cancelled', rows: [{ ...row, state: 'cancelled' }, skipped] }));
      const api = makeApi(fetch, makeTokens().port);
      const submit = await getConfirmation(api);
      const inFlight = api.mekaWorkspaceVcs(submit);
      await expect(api.mekaWorkspaceVcs(submit)).resolves.toEqual({ kind: 'unknown' });
      await expect(inFlight).resolves.toMatchObject({ kind: 'mekaVcsExecutionAccepted', executionId, state: 'running' });
      await expect(api.mekaWorkspaceVcs({ ...read, executionId: '11111111-1111-4111-8111-111111111111' }))
        .resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs({ ...read, after: 1 })).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs(cancel)).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs(read)).resolves.toMatchObject({
        kind: 'mekaVcsExecutionStatus', rows: started, canCancel: true, nextAfter: 1,
        logLines: [{ sequence: 1, repositoryId, code: 'proof-verified' }],
      });
      const first = api.mekaWorkspaceVcs(cancel);
      const second = api.mekaWorkspaceVcs(cancel);
      for (const stopping of [first, second]) {
        await expect(stopping).resolves.toEqual({ kind: 'mekaVcsExecutionCancelRequested', workspaceId, executionId });
      }
      await expect(api.mekaWorkspaceVcs(prepare)).resolves.toEqual({ kind: 'unknown' });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(api.mekaWorkspaceVcs({ ...read, after: 1 })).resolves.toMatchObject({
        state: 'stopping', nextAfter: 1, logLines: [], cancelRequested: true, canCancel: false,
      });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(api.mekaWorkspaceVcs({ ...read, after: 1 })).resolves.toMatchObject({ state: 'cancelled' });
      await expect(api.mekaWorkspaceVcs(submit)).resolves.toEqual({ kind: 'stale' });
      const writes = fetch.mock.calls.filter(([, init]) => init.method === 'POST');
      expect(writes.map(([url, init]) => [new URL(url).pathname.split('/').at(-1), new URL(url).search,
        init.body, init.redirect])).toEqual([
        ['prepare', '', JSON.stringify({ action: 'pull-all' }), 'error'],
        ['executions', '', JSON.stringify({ confirmationToken }), 'error'],
        ['cancel', '', undefined, 'error'],
      ]);
      expect(fetch.mock.calls.slice(-2).map(([url]) => new URL(url).search)).toEqual(['?after=1', '?after=1']);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['expired', 'other-workspace', 'other-owner', 'changed-lease', 'revoked-directory', 'extra-token'] as const)(
    'does not submit confirmation outside its exact scope (%s)', async (failure) => {
      vi.useFakeTimers();
      try {
        let auth = AUTH_STATE;
        const fetch = ready().mockResolvedValueOnce(lease(456));
        const api = makeApi(fetch, makeTokens().port, { getAuthState: () => auth });
        const submit = await getConfirmation(api);
        if (failure === 'expired') await vi.advanceTimersByTimeAsync(60_000);
        if (failure === 'other-owner') auth = { ...auth, ownerGeneration: (auth.ownerGeneration ?? 0) + 1 };
        if (failure === 'revoked-directory') {
          fetch.mockReset().mockResolvedValueOnce(envelope({ ...directory, mekaVcsBatchExecutionActions: [] }))
            .mockResolvedValueOnce(envelope(directory));
          await api.mekaWorkspaceVcs(catalogueInput);
          await api.mekaWorkspaceVcs(catalogueInput);
        }
        const request = failure === 'other-workspace' ? { ...submit, workspaceId: 'other' }
          : failure === 'extra-token' ? { ...submit, confirmationToken } : submit;
        const expected = failure === 'extra-token' ? 'rejected'
          : failure === 'expired' || failure === 'changed-lease' || failure === 'revoked-directory' ? 'stale' : 'unavailable';
        await expect(api.mekaWorkspaceVcs(request)).resolves.toEqual({ kind: expected });
        expect(fetch.mock.calls.filter(([url, init]) => init.method === 'POST' &&
          new URL(url).pathname.endsWith('/executions'))).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('keeps a lost acceptance frozen without repost, guessing a receipt, or re-preparing after an account generation change', async () => {
    let auth = AUTH_STATE;
    const fetch = ready().mockResolvedValueOnce(lease()).mockRejectedValueOnce(new Error('acceptance lost'))
      .mockResolvedValueOnce(envelope(directory));
    const api = makeApi(fetch, makeTokens().port, { getAuthState: () => auth });
    const submit = await getConfirmation(api);
    await expect(api.mekaWorkspaceVcs(submit)).resolves.toEqual({ kind: 'unknown' });
    await expect(api.mekaWorkspaceVcs(submit)).resolves.toEqual({ kind: 'unknown' });
    await expect(api.mekaWorkspaceVcs(read)).resolves.toEqual({ kind: 'unavailable' });
    auth = { ...auth, ownerGeneration: (auth.ownerGeneration ?? 0) + 1 };
    await api.mekaWorkspaceVcs(catalogueInput);
    await expect(api.mekaWorkspaceVcs(prepare)).resolves.toEqual({ kind: 'unknown' });
    expect(fetch.mock.calls.filter(([url, init]) => init.method === 'POST' && new URL(url).pathname.endsWith('/executions')))
      .toHaveLength(1);
  });

  it('does not attach an apparent 202 for another action to the original strict confirmation', async () => {
    const fetch = ready().mockResolvedValueOnce(lease()).mockResolvedValueOnce(view({ action: 'reset-all' }, 202));
    const api = makeApi(fetch, makeTokens().port);
    const submit = await getConfirmation(api);
    await expect(api.mekaWorkspaceVcs(submit)).resolves.toEqual({ kind: 'unknown' });
    await expect(api.mekaWorkspaceVcs(read)).resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs(submit)).resolves.toEqual({ kind: 'unknown' });
    expect(fetch.mock.calls.filter(([url, init]) => init.method === 'POST' && new URL(url).pathname.endsWith('/executions')))
      .toHaveLength(1);
  });

  it('accepts a marked bounded log gap, but not an unmarked gap, wrong repository or false terminal', async () => {
    vi.useFakeTimers();
    try {
      const window = Array.from({ length: 32 }, (_, index) => log(index + 9));
      const fetch = ready().mockResolvedValueOnce(lease()).mockResolvedValueOnce(view({}, 202))
        .mockResolvedValueOnce(view({ logLines: window, logsTruncated: true }))
        .mockResolvedValueOnce(view({ logLines: [log(42)] }))
        .mockResolvedValueOnce(view({ logLines: [{ ...log(41), repositoryId: 'git:unknown' }] }))
        .mockResolvedValueOnce(view({ logLines: [{ ...log(41), text: 'raw\noutput' }] }))
        .mockResolvedValueOnce(view({ state: 'succeeded' }));
      const api = makeApi(fetch, makeTokens().port);
      const submit = await getConfirmation(api);
      await api.mekaWorkspaceVcs(submit);
      const result = await api.mekaWorkspaceVcs(read);
      expect(result).toMatchObject({ kind: 'mekaVcsExecutionStatus', logsTruncated: true, nextAfter: 40 });
      expect(result).not.toHaveProperty('logLines.0.text');
      for (const _failure of [1, 2, 3, 4]) {
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(api.mekaWorkspaceVcs({ ...read, after: 40 })).resolves.toEqual({ kind: 'unknown' });
        await expect(api.mekaWorkspaceVcs(submit)).resolves.toEqual({ kind: 'unknown' });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['lost', 'premature terminal'] as const)('does not replay a %s cancel response or unlock before a known GET', async (mode) => {
    const terminal = view({ state: 'cancelled', rows: [{ ...row, state: 'cancelled' }, skipped] });
    const fetch = ready().mockResolvedValueOnce(lease()).mockResolvedValueOnce(view({}, 202))
      .mockResolvedValueOnce(view()).mockResolvedValueOnce(lease());
    if (mode === 'lost') fetch.mockRejectedValueOnce(new Error('stop response lost'));
    else fetch.mockResolvedValueOnce(terminal);
    const api = makeApi(fetch, makeTokens().port);
    const submit = await getConfirmation(api);
    await api.mekaWorkspaceVcs(submit);
    await api.mekaWorkspaceVcs(read);
    await expect(api.mekaWorkspaceVcs(cancel)).resolves.toEqual({ kind: 'unknown' });
    await expect(api.mekaWorkspaceVcs(cancel)).resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs(submit)).resolves.toEqual({ kind: 'unknown' });
    expect(fetch.mock.calls.filter(([url, init]) => init.method === 'POST' && new URL(url).pathname.endsWith('/cancel')))
      .toHaveLength(1);
  });

  describe('managed single-file restore', () => {
    const remoteProof = '00000000-0000-4000-8000-000000000000';
    const repositoryRead = { workspaceId, repositoryId, action: 'readRepository' } as const;
    const selected = { path: 'src/Changed File.txt', action: 'modified', code: '.M', kind: 'file' } as const;
    const another = { ...selected, path: 'src/other.txt' };
    const scannedAt = '2026-12-03T00:00:00Z';
    const prefix = { workspaceId, repositoryId, action: 'prepareRevert', managed: true } as const;
    const probe = { ...prefix, snapshot: { scannedAt, changes: [selected] } };
    const { mekaVcsBatchExecutionActions: _batch, ...restoreDirectory } = directory;
    const advertised = { ...restoreDirectory, filesSupported: true, verifiedGitRevert: true,
      mekaVcsExecutionActions: ['restore-file'] };
    const snapshot = { workspaceId, repositoryId, status: 'ready', readMode: 'repository', mekaGitRevertContentProof: true,
      snapshot: { repositoryId, scannedAt, total: 2, truncated: false, changes: [selected, another] } };
    const prepareRestore = (proofId: string, repo = repositoryId) => ({
      workspaceId, action: 'prepareVcsExecution', intent: { action: 'restore-file', repositoryId: repo, proofId },
    } as const);
    const target = { repositoryId, relativePath: selected.path };
    const restorePlan = (fields: Record<string, unknown> = {}) => envelope({
      workspaceId, confirmationToken, expiresAt: Date.now() + 120_000, action: 'restore-file', rows: [row], target, ...fields,
    });
    const readProof = async (api: ReturnType<typeof makeApi>) => {
      await expect(api.mekaWorkspaceVcs(catalogueInput)).resolves.toMatchObject({ mekaVcsExecutionActions: ['restore-file'] });
      await api.mekaWorkspaceVcs(repositoryRead);
      const result = await api.mekaWorkspaceVcs(probe);
      if (result.kind !== 'prepared') throw new Error('missing local proof');
      expect(result.proofId).not.toBe(remoteProof);
      return result.proofId;
    };
    const setupProof = () => vi.fn().mockResolvedValueOnce(envelope(advertised))
      .mockResolvedValueOnce(envelope(snapshot)).mockResolvedValueOnce(lease())
      .mockResolvedValueOnce(envelope({ workspaceId, repositoryId, proofId: remoteProof }));

    it('treats explicit actions as authoritative and never sends old proof or pull for unsupported or malformed capabilities', async () => {
      const old = { ...restoreDirectory, filesSupported: true, verifiedGitRevert: true, mekaVcsExecutions: true };
      const fetch = vi.fn().mockResolvedValueOnce(envelope(old))
        .mockResolvedValueOnce(envelope({ ...advertised, mekaVcsExecutionActions: ['restore-file', 'invalid'] }))
        .mockResolvedValueOnce(envelope(advertised));
      const api = makeApi(fetch, makeTokens().port);
      expect(await api.mekaWorkspaceVcs(catalogueInput)).not.toHaveProperty('mekaVcsBatchExecutionActions');
      await expect(api.mekaWorkspaceVcs(probe)).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs(prepareRestore(remoteProof))).resolves.toEqual({ kind: 'unavailable' });
      const invalid = await api.mekaWorkspaceVcs(catalogueInput);
      expect(invalid).toMatchObject({ mekaVcsExecutionActions: [] });
      expect(invalid).not.toHaveProperty('mekaVcsExecutions');
      const modern = await api.mekaWorkspaceVcs(catalogueInput);
      expect(modern).toMatchObject({ mekaVcsExecutionActions: ['restore-file'] });
      expect(modern).not.toHaveProperty('mekaVcsExecutions');
      await expect(api.mekaWorkspaceVcs(prepare)).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs({ ...probe, managed: undefined })).resolves.toEqual({ kind: 'gitRevertUnavailable' });
      expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
    });

    it('uses only the exact selected cached change, hides the PSB proof, and starts the one-file plan only after confirmation', async () => {
      const fetch = setupProof().mockResolvedValueOnce(lease()).mockResolvedValueOnce(restorePlan())
        .mockResolvedValueOnce(lease()).mockResolvedValueOnce(view({ action: 'restore-file', rows: [row] }, 202))
        .mockResolvedValueOnce(view({ action: 'restore-file', rows: [{ ...row, state: 'succeeded' }], state: 'succeeded' }));
      const api = makeApi(fetch, makeTokens().port);
      const localProof = await readProof(api);
      await expect(api.mekaWorkspaceVcs(prepareRestore(remoteProof))).resolves.toEqual({ kind: 'stale' });
      await expect(api.mekaWorkspaceVcs(prepareRestore(localProof, 'git:other'))).resolves.toEqual({ kind: 'stale' });
      const materialized = await api.mekaWorkspaceVcs(prepareRestore(localProof));
      expect(materialized).toMatchObject({ kind: 'mekaVcsExecutionPlan', action: 'restore-file', rows: [row], target });
      expect(materialized).not.toHaveProperty('confirmationToken');
      if (materialized.kind !== 'mekaVcsExecutionPlan' || !materialized.confirmationId) throw new Error('missing confirmation');
      const submitted = { workspaceId, action: 'submitVcsExecution', confirmationId: materialized.confirmationId } as const;
      await expect(api.mekaWorkspaceVcs({ ...probe, action: 'revert', proofId: localProof }))
        .resolves.toEqual({ kind: 'gitRevertUnavailable' });
      const before = fetch.mock.calls.filter(([, init]) => init.method === 'POST');
      expect(before.map(([url, init]) => [new URL(url).pathname.split('/').at(-1), JSON.parse(init.body)])).toEqual([
        ['files', { repositoryId, action: 'meka-preview-git-revert', paths: [selected.path],
          expected: [{ path: selected.path, action: selected.action, code: selected.code }] }],
        ['prepare', { repositoryId, action: 'restore-file', proofId: remoteProof }],
      ]);
      await expect(api.mekaWorkspaceVcs(submitted)).resolves.toMatchObject({
        kind: 'mekaVcsExecutionAccepted', action: 'restore-file', executionId,
      });
      expect(JSON.parse(fetch.mock.calls.filter(([, init]) => init.method === 'POST').at(-1)?.[1].body))
        .toEqual({ confirmationToken });
      await expect(api.mekaWorkspaceVcs(read)).resolves.toMatchObject({ kind: 'mekaVcsExecutionStatus', action: 'restore-file', state: 'succeeded' });
      await expect(api.mekaWorkspaceVcs(submitted)).resolves.toEqual({ kind: 'stale' });
    });

    it('does not probe an absent, fabricated, noncanonical, or multi-file snapshot selection', async () => {
      const fetch = vi.fn().mockResolvedValueOnce(envelope(advertised)).mockResolvedValueOnce(envelope(snapshot));
      const api = makeApi(fetch, makeTokens().port);
      await api.mekaWorkspaceVcs(catalogueInput);
      await expect(api.mekaWorkspaceVcs(probe)).resolves.toEqual({ kind: 'stale' });
      await api.mekaWorkspaceVcs(repositoryRead);
      for (const changes of [[{ ...selected, code: 'MM' }], [{ ...selected, path: 'src/../other.txt' }], [selected, another]]) {
        await expect(api.mekaWorkspaceVcs({ ...probe, snapshot: { scannedAt, changes } })).resolves.toEqual({ kind: 'stale' });
      }
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it.each([
      undefined, { repositoryId, relativePath: 'src/other.txt' }, { repositoryId, relativePath: 'src//Changed File.txt' },
      { repositoryId, relativePath: '../outside.txt' }, { repositoryId: 'git:other', relativePath: selected.path },
    ])('cannot confirm a missing, mismatched or unsafe PSB target (%j)', async (serverTarget) => {
      const fetch = setupProof().mockResolvedValueOnce(lease()).mockResolvedValueOnce(restorePlan({ target: serverTarget }));
      const api = makeApi(fetch, makeTokens().port);
      const proof = await readProof(api);
      await expect(api.mekaWorkspaceVcs(prepareRestore(proof))).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs(prepareRestore(proof))).resolves.toEqual({ kind: 'stale' });
      expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(2);
    });

    it.each(['expiry', 'revocation', 'lease-change', 'new-snapshot', 'owner-change'] as const)('invalidates an already offered managed plan on %s', async (mode) => {
      vi.useFakeTimers();
      try {
        let auth = AUTH_STATE;
        const fetch = setupProof().mockResolvedValueOnce(lease()).mockResolvedValueOnce(restorePlan());
        const api = makeApi(fetch, makeTokens().port, { getAuthState: () => auth });
        const proof = await readProof(api);
        const result = await api.mekaWorkspaceVcs(prepareRestore(proof));
        if (result.kind !== 'mekaVcsExecutionPlan' || !result.confirmationId) throw new Error('missing confirmation');
        if (mode === 'expiry') await vi.advanceTimersByTimeAsync(60_000);
        if (mode === 'revocation') {
          fetch.mockResolvedValueOnce(envelope({ ...advertised, mekaVcsExecutionActions: [] }));
          await api.mekaWorkspaceVcs(catalogueInput);
        }
        if (mode === 'lease-change') fetch.mockResolvedValueOnce(lease(456));
        if (mode === 'owner-change') {
          auth = { ...auth, ownerGeneration: (auth.ownerGeneration ?? 0) + 1 };
          fetch.mockResolvedValueOnce(envelope(advertised));
          await api.mekaWorkspaceVcs(catalogueInput);
        }
        if (mode === 'new-snapshot') {
          fetch.mockResolvedValueOnce(envelope(snapshot));
          await api.mekaWorkspaceVcs(repositoryRead);
        }
        await expect(api.mekaWorkspaceVcs({ workspaceId, action: 'submitVcsExecution', confirmationId: result.confirmationId }))
          .resolves.toEqual({ kind: mode === 'revocation' ? 'unavailable' : 'stale' });
        await expect(api.mekaWorkspaceVcs({ ...probe, action: 'revert', proofId: proof }))
          .resolves.toEqual({ kind: 'gitRevertUnavailable' });
        expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('Meka repository revisions and verified branch switch', () => {
  const workspaceId = 'ws-branch';
  const repositoryId = 'git:child&src';
  const base = { workspaceId, repositoryId };
  const head = 'a'.repeat(40);
  const targetOid = 'b'.repeat(40);
  const operationId = 'c'.repeat(48);
  const nextCursor = 'f'.repeat(32);
  const revisions = { id: head, title: 'real commit', author: 'author', committedAt: '2026-12-01T00:00:00Z' };
  const branch = { name: 'other', ref: 'refs/heads/other', oid: targetOid };
  const switchInput = { ...base, action: 'switchGitBranch', expectedHead: head,
    expectedBranch: 'main', targetRef: branch.ref, targetOid } as const;
  const receiptInput = { ...base, action: 'readGitBranchSwitchReceipt', operationId } as const;
  const cancelInput = { ...base, action: 'cancelGitBranchSwitch', operationId } as const;
  const branchInput = { ...base, action: 'readGitBranches' } as const;
  const catalogueInput = { workspaceId, action: 'readCatalogue' } as const;
  const repositories = [
    { id: repositoryId, kind: 'git', label: 'child', relPath: 'child', state: 'ok' },
    { id: 'p4', kind: 'p4', label: 'main', relPath: '.', state: 'ok' },
  ];
  const readyCatalogue = { workspaceId, status: 'ready', readMode: 'catalog', singleRepositorySnapshot: true,
    repositoryRevisions: true, verifiedGitBranchSwitch: true, repositories };
  const gitBranches = { ...base, view: 'branches', status: 'ready', head: revisions, branch: 'main',
    branches: [branch], truncated: true };
  const owned = (occupiedAt = 123) => ({ workspaces: [{
    id: workspaceId, clientId: 'peer-1', clientOnline: true, state: 'ready',
    occupancy: { occupied: true, byMe: true, personId: '12', occupiedAt },
  }] });
  const envelope = (data: unknown, status = 200) => jsonResponse(status, { data });
  const scopeVerified = { sequence: 1, code: 'scope-verified', text: '执行端已核验工作区写入权限。' };
  const checkoutReady = { sequence: 2, code: 'checkout-ready', text: '执行端已通过写前检查，正在确认切换许可。' };
  const resultObserved = { sequence: 3, code: 'result-observed', text: '执行端已完成仓库现况复核。' };
  const branchReceipt = (fields: Record<string, unknown>) => envelope({
    ...base, operationId, status: 'pending', cancelRequested: false, events: [], ...fields,
  });
  const branchFetch = () => vi.fn().mockResolvedValueOnce(envelope(readyCatalogue))
    .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope(gitBranches))
    .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope({ ...base, operationId }, 202));
  const startBranch = async (api: ReturnType<typeof makeApi>) => {
    await api.mekaWorkspaceVcs(catalogueInput);
    await api.mekaWorkspaceVcs(branchInput);
    await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ ...base, kind: 'gitBranchSwitchAccepted', operationId });
  };

  it('does not send incompatible or unbound queries even if an old catalogue advertises flags', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(envelope({
      repositoryRevisions: true, verifiedGitBranchSwitch: true, repositoryManagement: { repositories },
    })).mockResolvedValueOnce(envelope(readyCatalogue));
    const api = makeApi(fetch, makeTokens().port);
    await api.mekaWorkspaceVcs(catalogueInput);
    await expect(api.mekaWorkspaceVcs(branchInput)).resolves.toEqual({ kind: 'unavailable' });
    await api.mekaWorkspaceVcs(catalogueInput);
    await expect(api.mekaWorkspaceVcs({ ...branchInput, repositoryId: 'p4' })).resolves.toEqual({ kind: 'mekaReadUnsupported' });
    await expect(api.mekaWorkspaceVcs({ ...base, action: 'readRevisionHistory', cursor: nextCursor }))
      .resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs(receiptInput)).resolves.toEqual({ kind: 'unavailable' });
    expect(fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?catalog=1', '?catalog=1']);
  });

  it('coalesces exact revision reads and binds a real paginated cursor to the current repository and generation', async () => {
    const entries = Array.from({ length: 20 }, (_, index) => ({
      ...revisions, id: index.toString(16).padStart(40, '0'),
    }));
    const history = { ...base, action: 'readRevisionHistory' } as const;
    const p4Summary = { ...base, repositoryId: 'p4', action: 'readRevisionSummary' } as const;
    let auth = AUTH_STATE;
    const fetch = vi.fn()
      .mockResolvedValueOnce(envelope(readyCatalogue))
      .mockResolvedValueOnce(envelope({ ...base, status: 'ready', view: 'history', entries, nextCursor }))
      .mockResolvedValueOnce(envelope({ ...base, status: 'ready', view: 'history', entries: [], truncated: true }))
      .mockResolvedValueOnce(envelope({ ...base, repositoryId: 'p4', status: 'ready', view: 'summary',
        head: { ...revisions, id: '145' }, observedAt: revisions.committedAt, coverage: 'p4-have-latest' }))
      .mockResolvedValueOnce(envelope({ ...base, status: 'timeout', view: 'summary' }))
      .mockResolvedValueOnce(envelope({ ...base, status: 'ready', view: 'summary', head: revisions, repositoryId: 'wrong' }));
    const api = makeApi(fetch, makeTokens().port, { getAuthState: () => auth });
    await api.mekaWorkspaceVcs(catalogueInput);
    const first = api.mekaWorkspaceVcs(history);
    const second = api.mekaWorkspaceVcs(history);
    await expect(api.mekaWorkspaceVcs(p4Summary)).resolves.toEqual({ kind: 'unavailable' });
    const expected = { ...base, kind: 'revisionHistory', entries, nextCursor };
    await expect(first).resolves.toEqual(expected);
    await expect(second).resolves.toEqual(expected);
    await expect(api.mekaWorkspaceVcs({ ...history, repositoryId: 'p4', cursor: nextCursor }))
      .resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs({ ...history, cursor: nextCursor })).resolves.toEqual({
      ...base, kind: 'revisionHistory', entries: [], truncated: true,
    });
    await expect(api.mekaWorkspaceVcs(p4Summary)).resolves.toMatchObject({
      kind: 'revisionSummary', coverage: 'p4-have-latest', head: { id: '145' },
    });
    const gitSummary = { ...base, action: 'readRevisionSummary' } as const;
    await expect(api.mekaWorkspaceVcs(gitSummary)).resolves.toEqual({ kind: 'mekaReadTimeout' });
    await expect(api.mekaWorkspaceVcs(gitSummary)).resolves.toEqual({ kind: 'readFailed' });
    auth = { ...auth, ownerGeneration: (auth.ownerGeneration ?? 0) + 1 };
    await expect(api.mekaWorkspaceVcs({ ...history, cursor: nextCursor })).resolves.toEqual({ kind: 'unavailable' });
    expect(fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual([
      '?catalog=1', '?repositoryId=git%3Achild%26src&view=history',
      '?repositoryId=git%3Achild%26src&view=history&cursor=' + nextCursor,
      '?repositoryId=p4&view=summary', '?repositoryId=git%3Achild%26src&view=summary',
      '?repositoryId=git%3Achild%26src&view=summary',
    ]);
  });

  it('uses the exact displayed candidates and compares the current occupation before dispatch', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(envelope(readyCatalogue))
      .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope(gitBranches))
      .mockResolvedValueOnce(envelope(owned(456)));
    const api = makeApi(fetch, makeTokens().port);
    await api.mekaWorkspaceVcs(catalogueInput);
    await expect(api.mekaWorkspaceVcs(branchInput)).resolves.toMatchObject({
      kind: 'gitBranches', head, branch: 'main', canSwitch: true, truncated: true,
    });
    await expect(api.mekaWorkspaceVcs({ ...switchInput, targetOid: head })).resolves.toEqual({ kind: 'stale' });
    await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'stale' });
    expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
    expect(new URL(fetch.mock.calls[3]?.[0]).search).toBe('?clientId=peer-1');
  });

  it('distinguishes a proven stale server offer from uncertain dispatch, and requires a new candidate read', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(envelope(readyCatalogue))
      .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope(gitBranches))
      .mockResolvedValueOnce(envelope(owned()))
      .mockResolvedValueOnce(jsonResponse(409, { error: { code: 'CONFLICT', details: { code: 'STALE_BRANCH_SELECTION' } } }))
      .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope(gitBranches));
    const api = makeApi(fetch, makeTokens().port);
    await api.mekaWorkspaceVcs(catalogueInput);
    await api.mekaWorkspaceVcs(branchInput);
    await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'stale' });
    await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'stale' });
    await expect(api.mekaWorkspaceVcs(branchInput)).resolves.toMatchObject({ kind: 'gitBranches', canSwitch: true });
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  it.each([200, 401, 'lost response'] as const)('keeps a dispatched but unverified write locked (%s)', async (failure) => {
    const fetch = vi.fn().mockResolvedValueOnce(envelope(readyCatalogue))
      .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope(gitBranches))
      .mockResolvedValueOnce(envelope(owned()));
    if (failure === 'lost response') fetch.mockRejectedValueOnce(new Error('no acknowledgement'));
    else fetch.mockResolvedValueOnce(failure === 401
      ? jsonResponse(401, { error: { code: 'AUTH_INVALID' } })
      : envelope({ ...base, operationId }, failure));
    fetch.mockResolvedValueOnce(envelope(gitBranches));
    const api = makeApi(fetch, makeTokens().port);
    await api.mekaWorkspaceVcs(catalogueInput);
    await api.mekaWorkspaceVcs(branchInput);
    const original = api.mekaWorkspaceVcs(switchInput);
    await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'unknown' });
    await expect(original).resolves.toEqual({ kind: 'unknown' });
    await expect(api.mekaWorkspaceVcs(receiptInput)).resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs(branchInput)).resolves.toMatchObject({ kind: 'gitBranches', canSwitch: false });
    await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'unknown' });
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  it('accepts only 202, and a wrong, missing or nonterminal receipt never unlocks a second confirmation', async () => {
    vi.useFakeTimers();
    try {
      const receipt = (fields: Record<string, unknown>, status = 200) => envelope({ ...base, operationId, ...fields }, status);
      const fetch = vi.fn().mockResolvedValueOnce(envelope(readyCatalogue))
        .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope(gitBranches))
        .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope({ ...base, operationId }, 202))
        .mockResolvedValueOnce(receipt({ status: 'pending' }))
        .mockResolvedValueOnce(receipt({}, 404))
        .mockResolvedValueOnce(receipt({ status: 'unknown', code: 'TIMEOUT' }))
        .mockResolvedValueOnce(receipt({ status: 'succeeded', head, branch: 'other' }))
        .mockResolvedValueOnce(receipt({ status: 'succeeded', head: targetOid, branch: 'other' }))
        .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope(gitBranches));
      const api = makeApi(fetch, makeTokens().port);
      await api.mekaWorkspaceVcs(catalogueInput);
      await api.mekaWorkspaceVcs(branchInput);
      await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ ...base, kind: 'gitBranchSwitchAccepted', operationId });
      await expect(api.mekaWorkspaceVcs({ ...receiptInput, operationId: 'd'.repeat(48) }))
        .resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs({ ...receiptInput, repositoryId: 'p4' })).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs(receiptInput)).resolves.toMatchObject({ kind: 'gitBranchSwitchReceipt', status: 'pending' });
      await expect(api.mekaWorkspaceVcs(cancelInput)).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs(receiptInput)).resolves.toEqual({ kind: 'unavailable' });
      for (const result of [{ kind: 'unknown' }, { kind: 'gitBranchSwitchReceipt', status: 'unknown' }, { kind: 'unknown' }]) {
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(api.mekaWorkspaceVcs(receiptInput)).resolves.toMatchObject(result);
        await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'unknown' });
      }
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(api.mekaWorkspaceVcs(receiptInput)).resolves.toMatchObject({ kind: 'gitBranchSwitchReceipt', status: 'succeeded' });
      await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'stale' });
      await expect(api.mekaWorkspaceVcs(branchInput)).resolves.toMatchObject({ kind: 'gitBranches', canSwitch: true });
      const requests = fetch.mock.calls.filter(([, init]) => init.method === 'POST');
      expect(requests).toHaveLength(1);
      expect(JSON.parse(requests[0]?.[1].body)).toEqual({
        repositoryId, expectedHead: head, expectedBranch: 'main', targetRef: branch.ref, targetOid,
      });
      expect(new URL(requests[0]?.[0]).pathname).toMatch(/\/vcs\/branch-switch$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ships only exact indexed PSB events, requests an observed stop once, and leaves a local PSB cancel unknown', async () => {
    vi.useFakeTimers();
    try {
      const fetch = branchFetch()
        .mockResolvedValueOnce(branchReceipt({ events: [scopeVerified] }))
        .mockResolvedValueOnce(branchReceipt({ events: [checkoutReady] }))
        .mockResolvedValueOnce(branchReceipt({ status: 'unknown', cancelRequested: true, events: [scopeVerified, checkoutReady] }))
        .mockResolvedValueOnce(branchReceipt({ status: 'unknown', cancelRequested: true }));
      const api = makeApi(fetch, makeTokens().port);
      await startBranch(api);
      await expect(api.mekaWorkspaceVcs(cancelInput)).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs({ ...receiptInput, after: 1 })).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs(receiptInput)).resolves.toEqual({
        ...base, kind: 'gitBranchSwitchReceipt', operationId, status: 'pending',
        events: [{ sequence: 1, code: 'scope-verified' }], nextAfter: 1, cancelRequested: false, canCancel: true,
      });
      await vi.advanceTimersByTimeAsync(1000);
      await expect(api.mekaWorkspaceVcs({ ...receiptInput, after: 1 })).resolves.toMatchObject({
        status: 'pending', events: [{ sequence: 2, code: 'checkout-ready' }], nextAfter: 2,
      });
      await expect(api.mekaWorkspaceVcs({ ...cancelInput, operationId: 'd'.repeat(48) }))
        .resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs({ ...cancelInput, repositoryId: 'p4' })).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs({ ...cancelInput, workspaceId: 'other' })).resolves.toEqual({ kind: 'unavailable' });
      const firstStop = api.mekaWorkspaceVcs(cancelInput);
      const duplicateStop = api.mekaWorkspaceVcs(cancelInput);
      const stopAcknowledgement = { ...base, operationId, kind: 'gitBranchSwitchCancelRequested' };
      await expect(firstStop).resolves.toEqual(stopAcknowledgement);
      await expect(duplicateStop).resolves.toEqual(stopAcknowledgement);
      await expect(api.mekaWorkspaceVcs(cancelInput)).resolves.toEqual({ kind: 'unavailable' });
      await vi.advanceTimersByTimeAsync(1000);
      await expect(api.mekaWorkspaceVcs({ ...receiptInput, after: 2 })).resolves.toMatchObject({
        kind: 'gitBranchSwitchReceipt', status: 'unknown', events: [], nextAfter: 2, cancelRequested: true, canCancel: false,
      });
      await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'unknown' });
      expect(fetch.mock.calls.slice(5).map(([url, init]) => [new URL(url).pathname.split('/').at(-1), new URL(url).search, init.method]))
        .toEqual([
          [operationId, '?repositoryId=git%3Achild%26src', 'GET'],
          [operationId, '?repositoryId=git%3Achild%26src&after=1', 'GET'],
          ['cancel', '?repositoryId=git%3Achild%26src', 'POST'],
          [operationId, '?repositoryId=git%3Achild%26src&after=2', 'GET'],
        ]);
      expect(fetch.mock.calls[7]?.[1].body).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains cancel-requested through a late pending GET and only unlocks on a verified terminal GET', async () => {
    vi.useFakeTimers();
    try {
      let resolveRead!: (response: Response) => void;
      const lateRead = new Promise<Response>((resolve) => { resolveRead = resolve; });
      const fetch = branchFetch()
        .mockResolvedValueOnce(branchReceipt({ events: [scopeVerified] }))
        .mockReturnValueOnce(lateRead)
        .mockResolvedValueOnce(branchReceipt({ events: [scopeVerified], cancelRequested: true }))
        .mockResolvedValueOnce(branchReceipt({ status: 'succeeded', head: targetOid, branch: 'other',
          events: [checkoutReady, resultObserved], cancelRequested: true }));
      const api = makeApi(fetch, makeTokens().port);
      await startBranch(api);
      await api.mekaWorkspaceVcs(receiptInput);
      await vi.advanceTimersByTimeAsync(1000);
      const reading = api.mekaWorkspaceVcs({ ...receiptInput, after: 1 });
      await vi.advanceTimersByTimeAsync(0);
      await expect(api.mekaWorkspaceVcs(cancelInput)).resolves.toMatchObject({ kind: 'gitBranchSwitchCancelRequested' });
      resolveRead(branchReceipt({}));
      await expect(reading).resolves.toMatchObject({ status: 'pending', nextAfter: 1, cancelRequested: true });
      await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'unknown' });
      await vi.advanceTimersByTimeAsync(1000);
      await expect(api.mekaWorkspaceVcs({ ...receiptInput, after: 1 })).resolves.toMatchObject({
        status: 'succeeded', events: [{ sequence: 2, code: 'checkout-ready' }, { sequence: 3, code: 'result-observed' }],
        nextAfter: 3, cancelRequested: true,
      });
      await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'stale' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry a lost stop or attach bad-log terminal receipts to an observed execution', async () => {
    vi.useFakeTimers();
    try {
      const fixtures = [
        { operationId: 'd'.repeat(48), events: [checkoutReady] },
        { workspaceId: 'other', events: [checkoutReady] },
        { repositoryId: 'p4', events: [checkoutReady] },
        { events: [{ ...checkoutReady, text: 'private\nraw output' }] },
        { events: [{ ...checkoutReady, code: 'not-a-known-code' }] },
        { events: [resultObserved, checkoutReady] },
        { events: [
          checkoutReady, resultObserved, { ...checkoutReady, sequence: 4 }, { ...resultObserved, sequence: 5 },
        ] },
        { events: [{ ...scopeVerified, sequence: 2 }] },
      ];
      const fetch = branchFetch().mockResolvedValueOnce(branchReceipt({ events: [scopeVerified] }))
        .mockRejectedValueOnce(new Error('stop ack lost'));
      for (const fields of fixtures) {
        fetch.mockResolvedValueOnce(branchReceipt({ ...fields, status: 'succeeded', head: targetOid, branch: 'other' }));
      }
      const api = makeApi(fetch, makeTokens().port);
      await startBranch(api);
      await api.mekaWorkspaceVcs(receiptInput);
      await expect(api.mekaWorkspaceVcs(cancelInput)).resolves.toEqual({ kind: 'unknown' });
      await expect(api.mekaWorkspaceVcs(cancelInput)).resolves.toEqual({ kind: 'unavailable' });
      for (const _fixture of fixtures) {
        await vi.advanceTimersByTimeAsync(1000);
        await expect(api.mekaWorkspaceVcs({ ...receiptInput, after: 1 })).resolves.toEqual({ kind: 'unknown' });
        await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'unknown' });
        await expect(api.mekaWorkspaceVcs({ ...receiptInput, after: 2 })).resolves.toEqual({ kind: 'unavailable' });
      }
      expect(fetch.mock.calls.filter(([url, init]) => init.method === 'POST' && new URL(url).pathname.endsWith('/cancel')))
        .toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a late receipt after an owner generation change without handing its known ID to that generation', async () => {
    let auth = AUTH_STATE;
    let resolveRead!: (response: Response) => void;
    let sent!: () => void;
    const dispatched = new Promise<void>((resolve) => { sent = resolve; });
    const fetch = branchFetch().mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRead = resolve; sent(); }));
    const api = makeApi(fetch, makeTokens().port, { getAuthState: () => auth });
    await startBranch(api);
    const observed = api.mekaWorkspaceVcs(receiptInput);
    await dispatched;
    auth = { ...auth, ownerGeneration: (auth.ownerGeneration ?? 0) + 1 };
    resolveRead(branchReceipt({ status: 'succeeded', head: targetOid, branch: 'other', events: [scopeVerified] }));
    await expect(observed).resolves.toEqual({ kind: 'unknown' });
    await expect(api.mekaWorkspaceVcs(receiptInput)).resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs(cancelInput)).resolves.toEqual({ kind: 'unavailable' });
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('preserves a detached Git head and omitted author, but rejects a missing PSB observation stamp or a null author', async () => {
    const summary = { ...base, status: 'ready', view: 'summary', branch: null, observedAt: revisions.committedAt,
      head: { id: head, title: '', committedAt: revisions.committedAt } };
    const fetch = vi.fn().mockResolvedValueOnce(envelope(readyCatalogue))
      .mockResolvedValueOnce(envelope(summary))
      .mockResolvedValueOnce(envelope({ ...summary, observedAt: undefined }))
      .mockResolvedValueOnce(envelope({ ...summary, head: { ...summary.head, author: null } }));
    const api = makeApi(fetch, makeTokens().port);
    await api.mekaWorkspaceVcs(catalogueInput);
    const input = { ...base, action: 'readRevisionSummary' } as const;
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({
      ...base, kind: 'revisionSummary', branch: null, observedAt: summary.observedAt, head: summary.head,
    });
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({ kind: 'readFailed' });
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({ kind: 'readFailed' });
  });

  it('does not extend a confirmation across an equivalent catalogue renewal or after the 60-second deadline', async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn().mockResolvedValueOnce(envelope(readyCatalogue))
        .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope(gitBranches))
        .mockResolvedValueOnce(envelope(readyCatalogue));
      const api = makeApi(fetch, makeTokens().port);
      await api.mekaWorkspaceVcs(catalogueInput);
      await api.mekaWorkspaceVcs(branchInput);
      await vi.advanceTimersByTimeAsync(59_000);
      await api.mekaWorkspaceVcs(catalogueInput);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'stale' });
      expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'GET', 'GET', 'GET']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts a lost 202 at the HTTP budget and never releases the reservation to another owner', async () => {
    vi.useFakeTimers();
    try {
      let auth = AUTH_STATE;
      let signal: AbortSignal | null | undefined;
      const fetch = vi.fn().mockResolvedValueOnce(envelope(readyCatalogue))
        .mockResolvedValueOnce(envelope(owned())).mockResolvedValueOnce(envelope(gitBranches))
        .mockResolvedValueOnce(envelope(owned()))
        .mockImplementationOnce((_url, init: RequestInit) => {
          signal = init.signal;
          return new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('HTTP timeout')), { once: true });
          });
        }).mockResolvedValueOnce(envelope(readyCatalogue)).mockResolvedValueOnce(envelope(gitBranches));
      const api = makeApi(fetch, makeTokens().port, { getAuthState: () => auth });
      await api.mekaWorkspaceVcs(catalogueInput);
      await api.mekaWorkspaceVcs(branchInput);
      const original = api.mekaWorkspaceVcs(switchInput);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal?.aborted).toBe(true);
      await expect(original).resolves.toEqual({ kind: 'unknown' });
      auth = { ...AUTH_STATE, dataOwnerId: 'other-owner' };
      await api.mekaWorkspaceVcs(catalogueInput);
      await expect(api.mekaWorkspaceVcs(branchInput)).resolves.toMatchObject({ kind: 'gitBranches', canSwitch: false });
      await expect(api.mekaWorkspaceVcs(receiptInput)).resolves.toEqual({ kind: 'unavailable' });
      await expect(api.mekaWorkspaceVcs(switchInput)).resolves.toEqual({ kind: 'unknown' });
      expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Meka workspace VCS', () => {
  const repo = { id: 'p4:client:depot', label: '//depot/game', relPath: '.', kind: 'p4', state: 'ok' };
  const change = { path: 'tracked.txt', action: 'edit' as const, code: 'edit', kind: 'file' as const };
  const scannedAt = '2026-12-02T02:00:00Z';

  it('keeps the legacy cached catalogue without sending a repository request or falling back to a workspace scan', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: {
        repositoryManagement: { repositories: [repo], changes: [change], scanState: 'ok' },
      } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: {
        neverChecked: true, repositoryManagement: { repositories: [], scanState: 'idle' },
      } }));
    const api = makeApi(fetch, makeTokens().port);
    const workspaceId = 'ws-1';
    const catalogue = await api.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
    expect(catalogue).toEqual({ kind: 'catalogue', singleRepositorySnapshot: false,
      verifiedGitRevert: false, filesSupported: false, repositories: [{
      id: repo.id, label: repo.label, kind: 'p4', relPath: '.', rootCheckout: true, available: true,
    }] });
    await expect(api.mekaWorkspaceVcs({ action: 'readRepository', workspaceId, repositoryId: repo.id }))
      .resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId: 'cold' }))
      .resolves.toEqual({ kind: 'readFailed' });
    expect(fetch.mock.calls.map(([url, init]) => [new URL(url).pathname, new URL(url).search, init.method])).toEqual([
      ['/api/cindy/remote/workspaces/ws-1/vcs', '?catalog=1', 'GET'],
      ['/api/cindy/remote/workspaces/cold/vcs', '?catalog=1', 'GET'],
    ]);
  });

  it('requires a matching ready catalogue and accepts only the exact strict repository receipt', async () => {
    const workspaceId = 'ws-1';
    const repositoryId = 'git:project/a&b';
    const input = { action: 'readRepository', workspaceId, repositoryId } as const;
    const catalogue = {
      workspaceId, readMode: 'catalog', singleRepositorySnapshot: true, status: 'ready',
      repositories: [{ ...repo, id: repositoryId, kind: 'git' }],
      filesSupported: true, verifiedGitRevert: true, partial: true,
    };
    const receipt = { workspaceId, repositoryId, readMode: 'repository', status: 'ready',
      snapshot: { repositoryId, changes: [change], total: 1, truncated: false, scannedAt },
      mekaGitRevertContentProof: true };
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: { ...catalogue, workspaceId: 'wrong-workspace' } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: catalogue }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { ...receipt, readMode: 'snapshot' } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { ...receipt, repositoryId: 'git:other' } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { ...receipt, snapshot: { ...receipt.snapshot, repositoryId: 'git:other' } } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { ...receipt, status: 'timeout' } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: receipt }));
    let auth = { ...AUTH_STATE, ownerGeneration: 1 };
    const api = makeApi(fetch, makeTokens().port, { getAuthState: () => auth });
    const readCatalogue = () => api.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({ kind: 'unavailable' });
    await expect(readCatalogue()).resolves.toEqual({ kind: 'readFailed' });
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({ kind: 'unavailable' });
    await expect(readCatalogue()).resolves.toMatchObject({ kind: 'catalogue', singleRepositorySnapshot: true, partial: true });
    await expect(api.mekaWorkspaceVcs({ ...input, repositoryId: 'git:outside' })).resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({ kind: 'readFailed' });
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({ kind: 'readFailed' });
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({ kind: 'readFailed' });
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({ kind: 'mekaReadTimeout' });
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({
      kind: 'repository', workspaceId, snapshot: receipt.snapshot,
      mekaGitRevertContentProof: true, filesSupported: true, verifiedGitRevert: true,
    });
    auth = { ...auth, ownerGeneration: auth.ownerGeneration + 1 };
    await expect(api.mekaWorkspaceVcs(input)).resolves.toEqual({ kind: 'unavailable' });
    expect(fetch.mock.calls.map(([url, init]) => [new URL(url).search, init.method])).toEqual([
      ['?catalog=1', 'GET'], ['?catalog=1', 'GET'],
      ...Array.from({ length: 5 }, () => ['?snapshot=1&repositoryId=git%3Aproject%2Fa%26b', 'GET']),
    ]);
  });

  it('negotiates P4 opened-only without falling back and rejects missing or mismatched coverage', async () => {
    const workspaceId = 'ws-1';
    const repositoryId = 'p4:client:depot/game&lib';
    const request = { action: 'readRepository', workspaceId, repositoryId } as const;
    const directory = {
      workspaceId, readMode: 'catalog', singleRepositorySnapshot: true, status: 'ready',
      repositories: [{ ...repo, id: repositoryId }], filesSupported: true, verifiedGitRevert: true,
    };
    const snapshot = { repositoryId, scannedAt, changes: [], total: 0, truncated: false };
    const reply = (coverage?: string) => jsonResponse(200, { data: {
      workspaceId, repositoryId, readMode: 'repository', status: 'ready', mekaGitRevertContentProof: true,
      snapshot: { ...snapshot, ...(coverage ? { coverage } : {}) },
    } });
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: directory }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { ...directory, p4OpenedOnly: true } }))
      .mockResolvedValueOnce(reply())
      .mockResolvedValueOnce(reply('complete'))
      .mockResolvedValueOnce(reply('opened-only'));
    const api = makeApi(fetch, makeTokens().port);
    const readCatalogue = () => api.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
    await expect(readCatalogue()).resolves.not.toHaveProperty('p4OpenedOnly');
    await expect(api.mekaWorkspaceVcs(request)).resolves.toEqual({ kind: 'mekaReadUnsupported' });
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(readCatalogue()).resolves.toMatchObject({ p4OpenedOnly: true });
    await expect(api.mekaWorkspaceVcs(request)).resolves.toEqual({ kind: 'readFailed' });
    await expect(api.mekaWorkspaceVcs(request)).resolves.toEqual({ kind: 'readFailed' });
    await expect(api.mekaWorkspaceVcs(request)).resolves.toEqual({
      kind: 'repository', workspaceId, snapshot: { ...snapshot, coverage: 'opened-only' },
      filesSupported: false, verifiedGitRevert: false, mekaGitRevertContentProof: false,
    });
    expect(fetch.mock.calls.map(([url]) => new URL(url).search)).toEqual([
      '?catalog=1', '?catalog=1',
      ...Array.from({ length: 3 }, () => '?snapshot=1&repositoryId=p4%3Aclient%3Adepot%2Fgame%26lib&coverage=opened-only'),
    ]);
  });

  it('invalidates in-flight P4 reads when coverage is revoked without invalidating Git in the same scope', async () => {
    const workspaceId = 'ws-1';
    const git = { ...repo, id: 'git:game', kind: 'git' };
    const startedP4 = Promise.withResolvers<void>();
    const startedGit = Promise.withResolvers<void>();
    const pendingP4 = Promise.withResolvers<Response>();
    const pendingGit = Promise.withResolvers<Response>();
    let p4OpenedOnly = true;
    const fetch = vi.fn(async (url: string) => {
      const query = new URL(url).searchParams;
      if (query.has('catalog')) return jsonResponse(200, { data: {
        workspaceId, readMode: 'catalog', status: 'ready', singleRepositorySnapshot: true,
        repositories: [repo, git], ...(p4OpenedOnly ? { p4OpenedOnly: true } : {}),
      } });
      if (query.get('repositoryId') === repo.id) {
        startedP4.resolve();
        return pendingP4.promise;
      }
      startedGit.resolve();
      return pendingGit.promise;
    });
    const api = makeApi(fetch, makeTokens().port);
    const readCatalogue = () => api.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
    const readRepository = (repositoryId: string) =>
      api.mekaWorkspaceVcs({ action: 'readRepository', workspaceId, repositoryId });
    const reply = (repositoryId: string, coverage?: 'opened-only') => jsonResponse(200, { data: {
      workspaceId, readMode: 'repository', status: 'ready', repositoryId,
      snapshot: { repositoryId, scannedAt, changes: [change], total: 1, truncated: false, coverage },
    } });
    await readCatalogue();
    const p4 = readRepository(repo.id);
    const gitRead = readRepository(git.id);
    await Promise.all([startedP4.promise, startedGit.promise]);
    p4OpenedOnly = false;
    await readCatalogue();
    await expect(readRepository(repo.id)).resolves.toEqual({ kind: 'mekaReadUnsupported' });
    p4OpenedOnly = true;
    await readCatalogue();
    pendingP4.resolve(reply(repo.id, 'opened-only'));
    pendingGit.resolve(reply(git.id));
    await expect(p4).resolves.toEqual({ kind: 'readFailed' });
    await expect(gitRead).resolves.toMatchObject({ kind: 'repository', snapshot: { repositoryId: git.id } });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('keeps a pending repository after an equivalent directory renews its TTL, but rejects actual expiry or revocation', async () => {
    const workspaceId = 'ws-1';
    const catalogueRequest = { action: 'readCatalogue', workspaceId } as const;
    const repositoryRequest = { action: 'readRepository', workspaceId, repositoryId: repo.id } as const;
    const directory = (repositories: readonly unknown[]) => jsonResponse(200, { data: {
      workspaceId, readMode: 'catalog', singleRepositorySnapshot: true, status: 'ready',
      filesSupported: true, verifiedGitRevert: true, p4OpenedOnly: true, repositories,
    } });
    const detail = () => jsonResponse(200, { data: {
      workspaceId, readMode: 'repository', repositoryId: repo.id, status: 'ready',
      snapshot: { repositoryId: repo.id, changes: [change], total: 1, truncated: false, scannedAt, coverage: 'opened-only' },
    } });
    function mekaExchange() {
      let markSent: () => void = () => undefined;
      let receive: (result: Response) => void = () => undefined;
      const sent = new Promise<void>((resolve) => { markSent = resolve; });
      const response = new Promise<Response>((resolve) => { receive = resolve; });
      return {
        sent, finish: receive,
        reply: () => { markSent(); return response; },
      };
    }
    const firstRepository = mekaExchange();
    const secondDirectory = mekaExchange();
    const expiringRepository = mekaExchange();
    const removedRepository = mekaExchange();
    const fetch = vi.fn<(_url: string, _init: RequestInit) => Promise<Response>>()
      .mockImplementationOnce(async () => directory([repo]))
      .mockImplementationOnce(firstRepository.reply)
      .mockImplementationOnce(secondDirectory.reply)
      .mockImplementationOnce(expiringRepository.reply)
      .mockImplementationOnce(async () => directory([repo]))
      .mockImplementationOnce(removedRepository.reply)
      .mockImplementationOnce(async () => directory([{ ...repo, state: 'unavailable' }]))
      .mockImplementationOnce(async () => directory([repo]));
    const api = makeApi(fetch, makeTokens().port);
    const startedAt = Date.now();
    const originalExpiry = startedAt + 5 * 60_000;
    const renewedAt = originalExpiry - 1_000;
    const renewedExpiry = renewedAt + 5 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
    try {
      await api.mekaWorkspaceVcs(catalogueRequest);
      clock.mockReturnValue(originalExpiry - 2_000);
      const firstPanel = api.mekaWorkspaceVcs(repositoryRequest);
      await firstRepository.sent;
      const secondPanelDirectory = api.mekaWorkspaceVcs(catalogueRequest);
      await secondDirectory.sent;
      const duringDirectory = api.mekaWorkspaceVcs(repositoryRequest);
      clock.mockReturnValue(renewedAt);
      secondDirectory.finish(directory([{ ...repo, label: 'Renamed' }, { ...repo, id: 'git:extra', kind: 'git' }]));
      await expect(secondPanelDirectory).resolves.toMatchObject({ kind: 'catalogue' });
      clock.mockReturnValue(originalExpiry + 1);
      const afterDirectory = api.mekaWorkspaceVcs(repositoryRequest);
      firstRepository.finish(detail());
      for (const pending of [firstPanel, duringDirectory, afterDirectory]) {
        await expect(pending).resolves.toMatchObject({ kind: 'repository', snapshot: { changes: [change] } });
      }
      expect(fetch).toHaveBeenCalledTimes(3);

      clock.mockReturnValue(renewedExpiry - 1);
      const expiring = api.mekaWorkspaceVcs(repositoryRequest);
      await expiringRepository.sent;
      clock.mockReturnValue(renewedExpiry);
      expiringRepository.finish(detail());
      await expect(expiring).resolves.toEqual({ kind: 'readFailed' });
      await expect(api.mekaWorkspaceVcs(repositoryRequest)).resolves.toEqual({ kind: 'unavailable' });

      await api.mekaWorkspaceVcs(catalogueRequest);
      const previousBinding = api.mekaWorkspaceVcs(repositoryRequest);
      await removedRepository.sent;
      await api.mekaWorkspaceVcs(catalogueRequest);
      await expect(api.mekaWorkspaceVcs(repositoryRequest)).resolves.toEqual({ kind: 'unavailable' });
      await api.mekaWorkspaceVcs(catalogueRequest);
      removedRepository.finish(detail());
      await expect(previousBinding).resolves.toEqual({ kind: 'readFailed' });
      expect(fetch).toHaveBeenCalledTimes(8);
    } finally {
      clock.mockRestore();
    }
  });

  it('coalesces matching live reads, isolates targets and drops a reply after identity changes', async () => {
    let auth = AUTH_STATE;
    let reply: (response: Response) => void = () => undefined;
    let started: () => void = () => undefined;
    const sent = new Promise<void>((resolve) => { started = resolve; });
    const fetch = vi.fn<(_url: string, _init: RequestInit) => Promise<Response>>()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { reply = resolve; started(); }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { checkouts: [], neverChecked: true } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { workspaceId: 'ws-2', status: 'ready',
        repositories: [repo], snapshots: [{ repositoryId: repo.id, changes: [change], scannedAt, truncated: false, total: 1 }],
      } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { workspaceId: 'ws-1', status: 'unsupported' } }));
    const api = makeApi(fetch, makeTokens().port, { getAuthState: () => auth });
    const request = { action: 'read', workspaceId: 'ws-1' } as const;
    const first = api.mekaWorkspaceVcs(request);
    const duplicate = api.mekaWorkspaceVcs(request);
    await sent;
    await expect(api.mekaWorkspaceVcs({ ...request, workspaceId: 'ws-2' })).resolves.toEqual({ kind: 'unavailable' });
    await expect(api.mekaWorkspaceVcs({ ...request, workspaceId: 'ws-2' })).resolves.toMatchObject({
      kind: 'snapshot', snapshot: { snapshots: [{ changes: [change] }] },
    });
    auth = { ...AUTH_STATE, dataOwnerId: 'owner-2' };
    reply(jsonResponse(200, { data: { workspaceId: 'ws-1', status: 'unsupported' } }));
    for (const read of [first, duplicate]) await expect(read).resolves.toEqual({ kind: 'readFailed' });
    await expect(api.mekaWorkspaceVcs(request)).resolves.toEqual({ kind: 'unavailable' });
    expect(fetch.mock.calls.map(([url, init]) => [new URL(url).pathname, new URL(url).search, init.method])).toEqual([
      ['/api/cindy/remote/workspaces/ws-1/vcs', '?snapshot=1', 'GET'],
      ['/api/cindy/remote/workspaces/ws-2/vcs', '?snapshot=1', 'GET'],
      ['/api/cindy/remote/workspaces/ws-2/vcs', '?snapshot=1', 'GET'],
      ['/api/cindy/remote/workspaces/ws-1/vcs', '?snapshot=1', 'GET'],
    ]);
  });

  it('does not dispatch P4 restores, even if an opaque receipt is supplied', async () => {
    const fetch = vi.fn();
    const api = makeApi(fetch, makeTokens().port);
    const request = { workspaceId: 'ws-1', repositoryId: repo.id, action: 'revert' as const,
      snapshot: { scannedAt, changes: [change] } };

    await expect(api.mekaWorkspaceVcs({ ...request, proofId: '00000000-0000-4000-8000-000000000000' }))
      .resolves.toEqual({ kind: 'gitRevertUnavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not classify an ambiguous write as rejected or attempt it twice', async () => {
    const fetch = vi.fn(async () => { throw new Error('response lost'); });
    const api = makeApi(fetch, makeTokens().port);
    await expect(api.mekaWorkspaceVcs({
      workspaceId: 'ws-1', repositoryId: 'git:sub', action: 'revert',
      snapshot: { scannedAt, changes: [change] }, proofId: '00000000-0000-4000-8000-000000000000',
    }))
      .resolves.toEqual({ kind: 'unknown' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: 408, body: { error: { code: 'WORKSPACE_OCCUPIED_BY_OTHER', message: 'Timeout', details: { workspaceId: 'ws-1' } } }, kind: 'unknown' },
    { status: 401, body: '<html>Gateway</html>', kind: 'unknown' },
    { status: 403, body: { error: { code: 'FORBIDDEN', message: 'Gateway' } }, kind: 'unknown' },
    { status: 409, body: { error: { code: 'WORKSPACE_OCCUPIED_BY_OTHER', message: 'Occupied', details: { workspaceId: 'ws-1' } } }, kind: 'rejected' },
    { status: 401, body: { error: { code: 'AUTH_EXPIRED', message: 'Expired' } }, kind: 'rejected' },
  ])('classifies the VCS HTTP $status receipt as $kind without replaying', async ({ status, body, kind }) => {
    const fetch = vi.fn(async () => typeof body === 'string'
      ? new Response(body, { status })
      : jsonResponse(status, body));
    const api = makeApi(fetch, makeTokens().port);
    await expect(api.mekaWorkspaceVcs({
      workspaceId: 'ws-1', repositoryId: 'git:sub', action: 'revert',
      snapshot: { scannedAt, changes: [change] }, proofId: '00000000-0000-4000-8000-000000000000',
    }))
      .resolves.toEqual({ kind });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('capability unknown（旧服务端没有 repositorySyncActions）时 pull 仍发到 /vcs/actions', async () => {
    const workspaceId = 'ws-1';
    const repositoryId = 'git:sub';
    const gitRepo = { ...repo, id: repositoryId, kind: 'git', label: 'sub', relPath: 'sub' };
    const accepted = () => jsonResponse(202, { data: {
      workspaceId, repositoryId, action: 'pull', operationId: 'op-pull', attached: false,
    } });
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: {
        workspaceId, status: 'ready', readMode: 'catalog', singleRepositorySnapshot: true,
        repositories: [gitRepo], repositoryRevisions: true, verifiedGitBranchSwitch: true,
      } }))
      .mockResolvedValueOnce(accepted())
      .mockResolvedValueOnce(jsonResponse(200, { data: {
        operationId: 'op-pull', state: 'succeeded', progress: null, progressEvents: [],
        result: {
          action: 'pull',
          outcome: { repositoryId, kind: 'git', action: 'pull', ok: true, affected: 0, resultZh: '拉取完成' },
        },
        errorCode: null, errorZh: null,
      } }));
    const api = makeApi(fetch, makeTokens().port);
    const pull = { workspaceId, repositoryId, action: 'pull' } as const;
    await expect(api.mekaWorkspaceVcs({ workspaceId, action: 'readCatalogue' }))
      .resolves.toMatchObject({ kind: 'catalogue', singleRepositorySnapshot: true });
    await expect(api.mekaWorkspaceVcs(pull)).resolves.toMatchObject({
      kind: 'accepted', operationId: 'op-pull', resultZh: '拉取完成', affected: 0,
    });
    expect(fetch.mock.calls.map(([url, init]) => [
      new URL(url).pathname + new URL(url).search, init.method,
    ])).toEqual([
      ['/api/cindy/remote/workspaces/ws-1/vcs?catalog=1', 'GET'],
      ['/api/cindy/remote/workspaces/ws-1/vcs/actions', 'POST'],
      ['/api/cindy/remote/workspaces/ws-1/vcs/operations/op-pull', 'GET'],
    ]);
  });

  it('does not adopt the old operation ID when a legacy PSB attaches a proof confirmation', async () => {
    const fetch = vi.fn(async () => jsonResponse(202, { data: {
      workspaceId: 'ws-1', repositoryId: 'git:sub', action: 'meka-apply-git-revert',
      operationId: 'other-confirmation', attached: true,
    } }));
    const api = makeApi(fetch, makeTokens().port);
    await expect(api.mekaWorkspaceVcs({
      action: 'revert', workspaceId: 'ws-1', repositoryId: 'git:sub', snapshot: { scannedAt, changes: [change] },
      proofId: '00000000-0000-4000-8000-000000000000',
    })).resolves.toEqual({ kind: 'unknown' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { id: 'git:game', relPath: 'game', rootCheckout: true },
    { id: 'git:game/sub', relPath: 'game/sub', rootCheckout: false },
  ])('rejects Git revert for $id before posting even with a matching snapshot', async (target) => {
    const fetch = vi.fn();
    const api = makeApi(fetch, makeTokens().port);
    await expect(api.mekaWorkspaceVcs({
      action: 'revert',
      workspaceId: 'ws-1',
      repositoryId: target.id,
      snapshot: { scannedAt, changes: [change] },
    })).resolves.toEqual({ kind: 'gitRevertUnavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('takes a read-only confirmation receipt and posts only the separate proof-bound write', async () => {
    const repository = { id: 'git:sub', label: 'sub', relPath: 'sub', kind: 'git', state: 'ok' };
    const proofId = '00000000-0000-4000-8000-000000000000';
    const fetch = vi.fn<(_url: string, _init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(200, { data: { workspaceId: 'ws-1', repositoryId: repository.id, proofId } }))
      .mockResolvedValueOnce(jsonResponse(202, { data: {
        workspaceId: 'ws-1', repositoryId: repository.id, action: 'meka-apply-git-revert', operationId: 'op-1',
      } }));
    const api = makeApi(fetch, makeTokens().port);
    const target = { workspaceId: 'ws-1', repositoryId: repository.id, snapshot: { scannedAt, changes: [change] } };
    await expect(api.mekaWorkspaceVcs({ ...target, action: 'prepareRevert' })).resolves.toEqual({ kind: 'prepared', proofId });
    await expect(api.mekaWorkspaceVcs({ ...target, action: 'revert', proofId }))
      .resolves.toEqual({ kind: 'accepted', operationId: 'op-1' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1]![1].body as string)).toMatchObject({
      action: 'meka-apply-git-revert', paths: [change.path], confirm: true, mekaProofId: proofId,
    });
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).action).toBe('meka-preview-git-revert');
  });

  it.each([
    { receiptWorkspace: 'ws-1', kind: 'rejected' },
    { receiptWorkspace: 'other-workspace', kind: 'unknown' },
  ])('classifies a proof restore busy receipt from $receiptWorkspace as $kind without resending', async ({ receiptWorkspace, kind }) => {
    const fetch = vi.fn(async () => jsonResponse(409, { error: {
      code: 'CONFLICT', message: 'Another restore is in flight.',
      details: { code: 'OPERATION_BUSY', workspaceId: receiptWorkspace },
    } }));
    const api = makeApi(fetch, makeTokens().port);
    await expect(api.mekaWorkspaceVcs({
      action: 'revert', workspaceId: 'ws-1', repositoryId: 'git:sub', snapshot: { scannedAt, changes: [change] },
      proofId: '00000000-0000-4000-8000-000000000000',
    })).resolves.toEqual({ kind });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('psbClient 请求外壳与错误映射', () => {
  it('解析 { data } 外壳里的工作区行，并丢弃没有 id 的行', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(200, {
          data: {
            workspaces: [
              { id: 'ws-1', title: 'SAGA2 设计', clientName: '设计机-01', state: 'ready' },
              { title: '缺 id 的行' },
            ],
          },
        }),
      tokens.port,
    );

    const workspaces = await api.listWorkspaces();

    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({ id: 'ws-1', title: 'SAGA2 设计', clientName: '设计机-01' });
  });

  it('响应缺少 { data } 外壳时判协议错，不静默回落默认值（2026-11-26 联调事故）', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () => jsonResponse(200, { capability: true, active: false, encoder: 'h264' }),
      tokens.port,
    );

    const error = await api.getStreamStatus('session-1').catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(PsbClientError);
    expect((error as PsbClientError).failure.code).toBe('PSB_PROTOCOL');
    expect(LOGGER.warn).toHaveBeenCalledWith(
      'psb response is missing the data envelope',
      expect.objectContaining({ label: 'stream-status' }),
    );
  });

  it('响应体超过上限时按协议错拒绝（不是网络失败，也不重试）', async () => {
    const tokens = makeTokens();
    let calls = 0;
    const api = makeApi(async () => {
      calls += 1;
      return jsonResponse(200, {
        data: { workspaces: [] },
        padding: 'x'.repeat(PSB_HTTP_MAX_RESPONSE_BYTES + 16),
      });
    }, tokens.port);

    const error = await api.listWorkspaces().catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(PsbClientError);
    expect((error as PsbClientError).failure.code).toBe('PSB_PROTOCOL');
    expect(calls).toBe(1);
    expect(tokens.invalidated).toHaveLength(0);
    expect(LOGGER.warn).toHaveBeenCalledWith(
      'psb response exceeded the size limit',
      expect.objectContaining({ label: 'list-workspaces', limit: PSB_HTTP_MAX_RESPONSE_BYTES }),
    );
  });

  it('透传 stream/status 的 reasonCode / desktopSession；缺字段回退 null（旧服务端兼容）', async () => {
    const tokens = makeTokens();
    let body: unknown = {
      data: {
        capability: true,
        active: false,
        width: 2560,
        height: 1440,
        fps: 60,
        encoder: null,
        lastErrorZh: '该工作区没有正在运行的桌面会话，请先到 PSB 网页「远程控制」页签启动。',
        desktopSession: 'none',
        reasonCode: 'NO_DESKTOP_SESSION',
      },
    };
    const api = makeApi(async () => jsonResponse(200, body), tokens.port);

    expect(await api.getStreamStatus('session-1')).toMatchObject({
      capability: true,
      active: false,
      desktopSession: 'none',
      reasonCode: 'NO_DESKTOP_SESSION',
    });

    body = { data: { capability: true, active: true, encoder: 'h264', lastErrorZh: null } };
    expect(await api.getStreamStatus('session-2')).toMatchObject({
      capability: true,
      active: true,
      desktopSession: null,
      reasonCode: null,
    });
  });

  it('401 AUTH_INVALID 只重签一次，第二次请求改用新 token', async () => {
    const tokens = makeTokens();
    const authorizationHeaders: string[] = [];
    const api = makeApi(async (_input, init) => {
      authorizationHeaders.push(String((init.headers as Record<string, string>)['authorization']));
      if (authorizationHeaders.length === 1) {
        return jsonResponse(401, { error: { code: 'AUTH_INVALID', message: 'expired' } });
      }
      return jsonResponse(200, { data: { workspaces: [] } });
    }, tokens.port);

    await api.listWorkspaces();

    expect(authorizationHeaders).toEqual(['Bearer token-1', 'Bearer token-2']);
    expect(tokens.invalidated).toHaveLength(1);
  });

  it('401 在重签后仍失败就停：不再循环签发', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () => jsonResponse(401, { error: { code: 'AUTH_INVALID', message: 'nope' } }),
      tokens.port,
    );

    const error = await api.listWorkspaces().catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(PsbClientError);
    expect((error as PsbClientError).status).toBe(401);
    expect((error as PsbClientError).failure).toEqual({
      code: 'AUTH_INVALID',
      messageKey: 'remoteWorkspace.error.authExpired',
      message: 'nope',
    });
    expect(tokens.tokenCalls).toHaveLength(2);
  });

  it('403 IDENTITY_NOT_LINKED 不是「token 坏了」，不重签', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(403, { error: { code: 'IDENTITY_NOT_LINKED', message: '通讯录无人' } }),
      tokens.port,
    );

    const error = (await api.listWorkspaces().catch((cause: unknown) => cause)) as PsbClientError;

    expect(tokens.tokenCalls).toHaveLength(1);
    expect(tokens.invalidated).toHaveLength(0);
    expect(error.failure).toMatchObject({
      code: 'IDENTITY_NOT_LINKED',
      messageKey: 'remoteWorkspace.error.identityNotLinked',
    });
  });

  it('409 占用冲突保留占用人名，供文案插值', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(409, {
          error: {
            code: 'WORKSPACE_OCCUPIED_BY_OTHER',
            message: '这个工作区正被「张三」占用。',
            details: { workspaceId: 'ws-1', name: '张三', occupiedAt: 1 },
          },
        }),
      tokens.port,
    );

    const error = (await api.occupyWorkspace('ws-1').catch((cause: unknown) => cause)) as PsbClientError;

    expect(error.status).toBe(409);
    expect(error.failure).toEqual({
      code: 'WORKSPACE_OCCUPIED_BY_OTHER',
      messageKey: 'remoteWorkspace.error.occupiedByOther',
      message: '张三',
    });
  });

  it('网络层失败收敛成 PSB_UNREACHABLE（与业务失败分开）', async () => {
    const tokens = makeTokens();
    const api = makeApi(async () => {
      throw new TypeError('fetch failed');
    }, tokens.port);

    const error = (await api.listClients().catch((cause: unknown) => cause)) as PsbClientError;

    expect(error).toBeInstanceOf(PsbClientError);
    expect(error.status).toBeNull();
    expect(error.failure).toEqual({
      code: 'PSB_UNREACHABLE',
      messageKey: 'remoteWorkspace.error.unreachable',
      message: 'fetch failed',
    });
  });
});

describe('PSB 失败形状 ↔ IPC 失败码', () => {
  it('失败形状映射成 PSB_ 命名空间码，渲染层能反查回文案键（占用/离线/鉴权各归各）', () => {
    const cases = [
      [
        { code: 'WORKSPACE_OCCUPIED_BY_OTHER', messageKey: 'remoteWorkspace.error.occupiedByOther', message: '张三' },
        'PSB_WORKSPACE_OCCUPIED_BY_OTHER',
        'remoteWorkspace.error.occupiedByOther',
      ],
      [
        { code: 'CLIENT_OFFLINE', messageKey: 'remoteWorkspace.error.clientOffline', message: null },
        'PSB_CLIENT_OFFLINE',
        'remoteWorkspace.error.clientOffline',
      ],
      [
        { code: 'AUTH_REQUIRED', messageKey: 'remoteWorkspace.status.needOrg', message: null },
        'PSB_ORG_REQUIRED',
        'remoteWorkspace.error.orgRequired',
      ],
      [
        { code: 'AUTH_REQUIRED', messageKey: 'remoteWorkspace.status.needLogin', message: null },
        'PSB_AUTH_REQUIRED',
        'remoteWorkspace.error.auth',
      ],
      [
        { code: 'PSB_UNREACHABLE', messageKey: 'remoteWorkspace.error.unreachable', message: 'fetch failed' },
        'PSB_UNREACHABLE',
        'remoteWorkspace.error.unreachable',
      ],
    ] as const;

    for (const [failure, expectedCode, expectedKey] of cases) {
      expect(psbIpcCodeForFailure(failure)).toBe(expectedCode);
      expect(psbFailureMessageKeyForIpcCode(expectedCode)).toBe(expectedKey);
    }
  });

  it('错误横幅文案键走共享表：被他人占用用无名字兜底键，其它码与操作失败表一致', () => {
    expect(psbBannerMessageKeyForIpcCode('PSB_WORKSPACE_OCCUPIED_BY_OTHER')).toBe(
      'remoteWorkspace.error.workspaceOccupied',
    );
    for (const code of [
      'PSB_AUTH_REQUIRED',
      'PSB_CLIENT_OFFLINE',
      'PSB_WORKSPACE_NOT_READY',
      'PSB_NOT_FOUND',
      'PSB_UNREACHABLE',
      'PSB_STREAM_NOT_ACTIVE',
    ]) {
      expect(psbBannerMessageKeyForIpcCode(code)).toBe(psbFailureMessageKeyForIpcCode(code));
    }
    expect(psbBannerMessageKeyForIpcCode('PSB_SOMETHING_NEW')).toBeNull();
  });

  it('PSB 原始码 → 文案键由共享单表派生（客户端不再手写 switch / 字面键）', () => {
    for (const [ipcCode, rawDescriptor] of Object.entries(PSB_FAILURE_DESCRIPTORS)) {
      const descriptor = rawDescriptor as PsbFailureDescriptor;
      if (descriptor.state !== null || descriptor.whenMessageKey !== undefined) continue;
      expect(psbMessageKeyForErrorCode(descriptor.psbCode), `${ipcCode} 的 PSB 码没映射`).toBe(
        descriptor.messageKey,
      );
      for (const alias of descriptor.alsoPsbCodes ?? []) {
        expect(psbMessageKeyForErrorCode(alias), `${ipcCode} 的别名 ${alias} 没映射`).toBe(
          descriptor.messageKey,
        );
      }
    }
    expect(psbMessageKeyForErrorCode('NOT_A_PSB_CODE')).toBe('remoteWorkspace.error.unknown');
  });

  it('渲染层从 IPC 错误里取回失败形状；不是 PSB 码的失败返回 null', () => {
    const fromRenderer = new Error('[PSB_WORKSPACE_OCCUPIED_BY_OTHER] 张三');
    expect(psbRemoteFailureFromIpcError(fromRenderer)).toEqual({
      code: 'PSB_WORKSPACE_OCCUPIED_BY_OTHER',
      messageKey: 'remoteWorkspace.error.occupiedByOther',
      message: '张三',
    });

    const local = createIpcError('INVALID_PARAMS', 'payload must be an object');
    expect(psbRemoteFailureFromIpcError(local)).toBeNull();
    expect(psbRemoteFailureFromIpcError(new Error('boom'))).toBeNull();
  });

  it('协议错 / 未知码不给 PSB 失败码（落通用 INTERNAL），避免把技术失败当用户可行动原因', () => {
    expect(
      psbIpcCodeForFailure({ code: 'PSB_PROTOCOL', messageKey: 'remoteWorkspace.error.unknown', message: null }),
    ).toBeNull();
    expect(
      psbIpcCodeForFailure({ code: 'PSB_UNKNOWN', messageKey: 'remoteWorkspace.error.unknown', message: 'x' }),
    ).toBeNull();
  });
});

describe('工作区网页地址：列表口优先、单行仅兜底（2026-11-26 真机事故）', () => {
  function routingFetch(routes: { list?: () => Response; single?: () => Response }): {
    fetchImpl: (input: string, init: RequestInit) => Promise<Response>;
    calls: string[];
  } {
    const calls: string[] = [];
    const fetchImpl = async (input: string): Promise<Response> => {
      const isList = new URL(input).pathname.endsWith('/workspaces');
      calls.push(isList ? 'list' : 'single');
      const handler = isList ? routes.list : routes.single;
      if (!handler) throw new TypeError(`unexpected PSB route in test: ${input}`);
      return handler();
    };
    return { fetchImpl, calls };
  }

  const WORKSPACE_ROW = {
    id: 'ws-saga2',
    title: 'saga2_project',
    state: 'ready',
    webUrl: 'https://mekabot-test.meka.pawdy.fun/remote/workspaces/ws-saga2',
    sessionsWebUrl: 'https://mekabot-test.meka.pawdy.fun/remote/workspaces/ws-saga2/sessions',
  };

  it('列表里有该工作区 → 用列表行的 webUrl 且不请求单行口', async () => {
    const tokens = makeTokens();
    const routing = routingFetch({
      list: () => jsonResponse(200, { data: { workspaces: [WORKSPACE_ROW] } }),
      single: () =>
        jsonResponse(403, { error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。' } }),
    });

    const url = await readWorkspaceWebUrl(makeApi(routing.fetchImpl, tokens.port), 'ws-saga2');

    expect(url).toBe(WORKSPACE_ROW.webUrl);
    expect(routing.calls).toEqual(['list']);
  });

  it('单行口 403/404/405 都按「读口没有答案」→ null，不抛出误导文案', async () => {
    for (const status of [403, 404, 405]) {
      const tokens = makeTokens();
      const routing = routingFetch({
        list: () => jsonResponse(200, { data: { workspaces: [] } }),
        single: () =>
          jsonResponse(status, {
            error: { code: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', message: '不可用' },
          }),
      });

      const url = await readWorkspaceWebUrl(makeApi(routing.fetchImpl, tokens.port), 'ws-gone');

      expect(url, `单行 ${status} 时应返回 null`).toBeNull();
      expect(routing.calls).toEqual(['list', 'single']);
    }
  });

  it('列表里没有这条工作区、单行口仍能答（旧服务端）→ 用单行行的 webUrl', async () => {
    const tokens = makeTokens();
    const routing = routingFetch({
      list: () => jsonResponse(200, { data: { workspaces: [] } }),
      single: () => jsonResponse(200, { data: { workspace: WORKSPACE_ROW } }),
    });

    const url = await readWorkspaceWebUrl(makeApi(routing.fetchImpl, tokens.port), 'ws-saga2');

    expect(url).toBe(WORKSPACE_ROW.webUrl);
    expect(routing.calls).toEqual(['list', 'single']);
  });

  it('列表行存在但没带 webUrl → null（PSB 没给地址就是没有，不兜底单行）', async () => {
    const tokens = makeTokens();
    const routing = routingFetch({
      list: () => jsonResponse(200, { data: { workspaces: [{ ...WORKSPACE_ROW, webUrl: null }] } }),
    });

    expect(await readWorkspaceWebUrl(makeApi(routing.fetchImpl, tokens.port), 'ws-saga2')).toBeNull();
    expect(routing.calls).toEqual(['list']);
  });

  it('列表鉴权失败仍明确报错（未登录 0 次请求；通讯录未关联不发单行请求）', async () => {
    const tokens = makeTokens();
    const signedOutRouting = routingFetch({ list: () => jsonResponse(200, { data: { workspaces: [] } }) });
    const signedOutApi = createPsbApi({
      fetch: signedOutRouting.fetchImpl,
      getAuthState: () => ({ isAuthenticated: false, user: null }) as unknown as AuthState,
      tokens: tokens.port,
      logger: LOGGER,
    });
    await expect(readWorkspaceWebUrl(signedOutApi, 'ws-1')).rejects.toMatchObject({
      failure: { code: 'AUTH_REQUIRED' },
    });
    expect(signedOutRouting.calls).toEqual([]);

    const notLinkedRouting = routingFetch({
      list: () =>
        jsonResponse(403, { error: { code: 'IDENTITY_NOT_LINKED', message: '通讯录无人' } }),
    });
    await expect(
      readWorkspaceWebUrl(makeApi(notLinkedRouting.fetchImpl, tokens.port), 'ws-1'),
    ).rejects.toMatchObject({ failure: { code: 'IDENTITY_NOT_LINKED' } });
    expect(notLinkedRouting.calls).toEqual(['list']);
  });

  it('网络失败仍明确报错，不静默变成「找不到工作区」', async () => {
    const tokens = makeTokens();
    const api = makeApi(async () => {
      throw new TypeError('fetch failed');
    }, tokens.port);

    await expect(readWorkspaceWebUrl(api, 'ws-1')).rejects.toMatchObject({
      failure: { code: 'PSB_UNREACHABLE' },
    });
  });
});

describe('工作区级串流订阅（stream/subscribe）与 purpose', () => {
  function sessionRowJson(): Record<string, unknown> {
    return {
      id: 'psb-session-1',
      workspaceId: 'ws-1',
      clientId: 'client-1',
      title: '用户任务',
      agentKind: 'pi',
      status: 'running',
      createdAt: '2026-11-26T00:00:00.000Z',
      updatedAt: '2026-11-26T00:00:00.000Z',
      createdBy: { personId: '7', personName: '我', source: 'cindy' },
    };
  }

  it('POST 工作区级订阅端点并解析桌面访问会话 id（不创建 Agent 会话）', async () => {
    const tokens = makeTokens();
    const requests: Array<{ url: string; method: string }> = [];
    const api = makeApi(async (input, init) => {
      requests.push({ url: input, method: String(init.method) });
      return jsonResponse(200, {
        data: {
          workspaceId: 'ws-1',
          sessionId: 'desktop-session-1',
          streamPath: '/api/cindy/remote/sessions/desktop-session-1/stream?subscriberId=u4',
          subscriberId: 'u4',
        },
      });
    }, tokens.port);

    const subscription = await api.subscribeWorkspaceStream('ws-1');

    expect(requests).toEqual([
      {
        url: expect.stringMatching(/\/api\/cindy\/remote\/workspaces\/ws-1\/stream\/subscribe$/),
        method: 'POST',
      },
    ]);
    expect(subscription).toEqual({
      sessionId: 'desktop-session-1',
      streamPath: '/api/cindy/remote/sessions/desktop-session-1/stream?subscriberId=u4',
      subscriberId: 'u4',
      expiresAt: null,
    });
  });

  it('订阅响应缺 sessionId → 协议错（不能拿空 id 去开观看端）', async () => {
    const tokens = makeTokens();
    const api = makeApi(async () => jsonResponse(200, { data: { workspaceId: 'ws-1' } }), tokens.port);

    const error = await api
      .subscribeWorkspaceStream('ws-1')
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(PsbClientError);
    expect((error as PsbClientError).failure.code).toBe('PSB_PROTOCOL');
  });

  it('409 NO_RUNNING_SESSION 保留 PSB 可读原因并带上 details.state（调用方转成可行动文案）', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(409, {
          error: {
            code: 'NO_RUNNING_SESSION',
            message: '该工作区还没有运行中的桌面访问会话，请先在 PSB 网页启动远程桌面。',
            details: { code: 'NO_RUNNING_SESSION', state: 'none' },
          },
        }),
      tokens.port,
    );

    const error = (await api
      .subscribeWorkspaceStream('ws-1')
      .catch((cause: unknown) => cause)) as PsbClientError;

    expect(error).toBeInstanceOf(PsbClientError);
    expect(error.status).toBe(409);
    expect(error.failure.code).toBe('PSB_STREAM_NO_RUNNING_SESSION');
    expect(error.failure.streamAccessState).toBe('none');
    expect(error.failure.message).toContain('启动远程桌面');
  });

  it('createSession 省略 purpose 时不带该字段；purpose=internal 时原样带出', async () => {
    const tokens = makeTokens();
    const bodies: Array<Record<string, unknown>> = [];
    const api = makeApi(async (input, init) => {
      if (String(init.method) === 'POST') {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse(200, { data: sessionRowJson() });
      }
      return jsonResponse(200, { data: { workspaces: [{ id: 'ws-1' }] } });
    }, tokens.port);

    await api.createSession({
      workspaceId: 'ws-1',
      agentKind: 'pi',
      clientRequestId: 'req-user-task',
    });
    await api.createSession({
      workspaceId: 'ws-1',
      agentKind: 'pi',
      title: 'Cindy 观看端 · 内部串流订阅',
      purpose: 'internal',
      clientRequestId: 'req-internal',
    });

    expect(bodies[0]).not.toHaveProperty('purpose');
    expect(bodies[1]).toMatchObject({
      purpose: 'internal',
      title: 'Cindy 观看端 · 内部串流订阅',
    });
  });

  it('createSession forwards sanitized providerId/model and retries without them on legacy 400 unknownKeys', async () => {
    const tokens = makeTokens();
    const bodies: Array<Record<string, unknown>> = [];
    let postAttempt = 0;
    const api = makeApi(async (_input, init) => {
      if (String(init.method) === 'POST') {
        postAttempt += 1;
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        if (postAttempt === 2) {
          return jsonResponse(400, {
            error: {
              code: 'BAD_REQUEST',
              message: '不认识的字段：providerId、model。',
              details: { unknownKeys: ['providerId', 'model'] },
            },
          });
        }
        return jsonResponse(200, { data: sessionRowJson() });
      }
      return jsonResponse(200, { data: { workspaces: [{ id: 'ws-1' }] } });
    }, tokens.port);

    await api.createSession({
      workspaceId: 'ws-1',
      agentKind: 'codex',
      clientRequestId: 'req-meta-ok',
      providerId: ' openai ',
      model: 'gpt-5.4',
    });
    expect(bodies[0]).toMatchObject({ providerId: 'openai', model: 'gpt-5.4' });

    await api.createSession({
      workspaceId: 'ws-1',
      agentKind: 'codex',
      clientRequestId: 'req-meta-legacy',
      providerId: 'openai',
      model: 'gpt-5.4',
    });
    expect(bodies[1]).toMatchObject({
      clientRequestId: 'req-meta-legacy',
      providerId: 'openai',
      model: 'gpt-5.4',
    });
    expect(bodies[2]).toMatchObject({ clientRequestId: 'req-meta-legacy' });
    expect(bodies[2]).not.toHaveProperty('providerId');
    expect(bodies[2]).not.toHaveProperty('model');

    await api.createSession({
      workspaceId: 'ws-1',
      agentKind: 'pi',
      clientRequestId: 'req-meta-secret',
      providerId: 'sk-1234567890abcdef',
      model: 'bad model with space',
    });
    expect(bodies[3]).not.toHaveProperty('providerId');
    expect(bodies[3]).not.toHaveProperty('model');

    await api.createSession({
      workspaceId: 'ws-1',
      agentKind: 'codex',
      clientRequestId: 'req-meta-prefixed-secret',
      providerId: 'openai/sk-1234567890abcdef',
      model: 'prefix:ghp_1234567890abcd',
    });
    expect(bodies[4]).not.toHaveProperty('providerId');
    expect(bodies[4]).not.toHaveProperty('model');

    await api.createSession({
      workspaceId: 'ws-1',
      agentKind: 'codex',
      clientRequestId: 'req-meta-eq-secret',
      providerId: 'k=AIzaSy1234567890abcdef',
      model: 'openai/gpt-5.4',
    });
    expect(bodies[5]).not.toHaveProperty('providerId');
    expect(bodies[5]).toMatchObject({ model: 'openai/gpt-5.4' });
  });

  it('createSession does not retry when 400 rejects a non-metadata unknown key', async () => {
    const tokens = makeTokens();
    let posts = 0;
    const api = makeApi(async (_input, init) => {
      if (String(init.method) === 'POST') {
        posts += 1;
        return jsonResponse(400, {
          error: {
            code: 'BAD_REQUEST',
            message: '不认识的字段：providerId、bogus。',
            details: { unknownKeys: ['providerId', 'bogus'] },
          },
        });
      }
      return jsonResponse(200, { data: { workspaces: [{ id: 'ws-1' }] } });
    }, tokens.port);

    await expect(
      api.createSession({
        workspaceId: 'ws-1',
        agentKind: 'codex',
        clientRequestId: 'req-other-400',
        providerId: 'openai',
        model: 'gpt-5.4',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(posts).toBe(1);
  });
});

describe('订阅串流 409 NO_RUNNING_SESSION：state → 可行动失败码', () => {
  const STATE_CASES: ReadonlyArray<{
    readonly state: string | null;
    readonly ipcCode: string;
    readonly messageKey: string;
  }> = [
    {
      state: 'none',
      ipcCode: 'PSB_STREAM_NO_RUNNING_SESSION',
      messageKey: 'remoteWorkspace.admin.streamAccessNone',
    },
    {
      state: 'stopped',
      ipcCode: 'PSB_STREAM_NO_RUNNING_SESSION',
      messageKey: 'remoteWorkspace.admin.streamAccessNone',
    },
    {
      state: 'failed',
      ipcCode: 'PSB_STREAM_NO_RUNNING_SESSION',
      messageKey: 'remoteWorkspace.admin.streamAccessNone',
    },
    {
      state: 'starting',
      ipcCode: 'PSB_STREAM_ACCESS_STARTING',
      messageKey: 'remoteWorkspace.admin.streamAccessStarting',
    },
    {
      state: 'stopping',
      ipcCode: 'PSB_STREAM_ACCESS_STOPPING',
      messageKey: 'remoteWorkspace.admin.streamAccessStopping',
    },
    { state: null, ipcCode: 'PSB_STREAM_NO_RUNNING_SESSION', messageKey: 'remoteWorkspace.admin.streamAccessNone' },
    {
      state: 'weird-future-state',
      ipcCode: 'PSB_STREAM_NO_RUNNING_SESSION',
      messageKey: 'remoteWorkspace.admin.streamAccessNone',
    },
  ];

  it.each(STATE_CASES)(
    'details.state=$state → $ipcCode（main 失败形状带 state，渲染层按码选文案）',
    async ({ state, ipcCode, messageKey }) => {
      const tokens = makeTokens();
      const api = makeApi(
        async () =>
          jsonResponse(409, {
            error: {
              code: 'NO_RUNNING_SESSION',
              message: '该工作区还没有运行中的桌面访问会话，请先在 PSB 网页启动远程桌面。',
              details: { code: 'NO_RUNNING_SESSION', workspaceId: 'ws-1', state },
            },
          }),
        tokens.port,
      );

      const error = (await api
        .subscribeWorkspaceStream('ws-1')
        .catch((cause: unknown) => cause)) as PsbClientError;
      const failure = error.failure;

      expect(failure.code).toBe('PSB_STREAM_NO_RUNNING_SESSION');
      expect(failure.messageKey).toBe(messageKey);
      expect(failure.message).toContain('启动远程桌面');
      expect(psbIpcCodeForFailure(failure)).toBe(ipcCode);
    },
  );

  it('平铺失败外壳（{ code, message, details }）同样解析（PSB 0.1.180 的另一形态）', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(409, {
          code: 'NO_RUNNING_SESSION',
          message: '工作区访问正在启动（Unity 还没就绪），请稍等再试。',
          details: { code: 'NO_RUNNING_SESSION', state: 'starting' },
        }),
      tokens.port,
    );

    const error = (await api
      .subscribeWorkspaceStream('ws-1')
      .catch((cause: unknown) => cause)) as PsbClientError;

    expect(error.failure.streamAccessState).toBe('starting');
    expect(error.failure.message).toContain('请稍等再试');
    expect(psbIpcCodeForFailure(error.failure)).toBe('PSB_STREAM_ACCESS_STARTING');
  });

  it('其它 409 不被误标成「没有运行中的访问」', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(409, {
          error: {
            code: 'WORKSPACE_OCCUPIED_BY_OTHER',
            message: '张三',
            details: { name: '张三' },
          },
        }),
      tokens.port,
    );

    const error = (await api
      .subscribeWorkspaceStream('ws-1')
      .catch((cause: unknown) => cause)) as PsbClientError;

    expect(error.failure.code).toBe('WORKSPACE_OCCUPIED_BY_OTHER');
    expect(error.failure.streamAccessState).toBeUndefined();
    expect(psbIpcCodeForFailure(error.failure)).toBe('PSB_WORKSPACE_OCCUPIED_BY_OTHER');
  });
});

function recordingFetch(respond: (input: string, init: RequestInit) => Response): {
  fetchImpl: (input: string, init: RequestInit) => Promise<Response>;
  requests: Array<{ url: string; method: string }>;
} {
  const requests: Array<{ url: string; method: string }> = [];
  return {
    requests,
    fetchImpl: async (input, init) => {
      requests.push({ url: input, method: String(init.method) });
      return respond(input, init);
    },
  };
}

const ACCESS_POLL_FAST = { attempts: 6, intervalMs: 0, totalMs: 500 };

describe('startWorkspaceAccess / readWorkspaceAccess：202/200 两种真实外壳', () => {
  it('202（开始启动）→ state=starting、sessionId、attached=false、access.state=starting', async () => {
    const tokens = makeTokens();
    const { fetchImpl, requests } = recordingFetch(() =>
      jsonResponse(202, {
        data: {
          access: {
            state: 'starting',
            session: { id: 'desktop-9', state: 'starting', display: 90 },
          },
          state: 'starting',
          sessionId: 'desktop-9',
          attached: false,
        },
      }),
    );
    const api = makeApi(fetchImpl, tokens.port);

    const result = await api.startWorkspaceAccess('ws-1');

    expect(result).toEqual({
      state: 'starting',
      sessionId: 'desktop-9',
      attached: false,
      access: { state: 'starting' },
    });
    expect(requests).toEqual([
      {
        url: expect.stringMatching(/\/api\/cindy\/remote\/workspaces\/ws-1\/access\/start$/),
        method: 'POST',
      },
    ]);
  });

  it('200（已在 running，幂等 attach）→ state=running、attached=true', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(200, {
          data: {
            access: { state: 'running', session: { id: 'desktop-9', state: 'running' } },
            state: 'running',
            sessionId: 'desktop-9',
            attached: true,
          },
        }),
      tokens.port,
    );

    await expect(api.startWorkspaceAccess('ws-1')).resolves.toEqual({
      state: 'running',
      sessionId: 'desktop-9',
      attached: true,
      access: { state: 'running' },
    });
  });

  it('GET …/access 读 data.access.state；未知状态词归一 null（不猜成某个已知状态）', async () => {
    const tokens = makeTokens();
    const known = makeApi(
      async () => jsonResponse(200, { data: { access: { state: 'stopping' }, state: 'stopping' } }),
      tokens.port,
    );
    await expect(known.readWorkspaceAccess('ws-1')).resolves.toBe('stopping');

    const unknown = makeApi(
      async () => jsonResponse(200, { data: { access: { state: 'brand-new-state' } } }),
      tokens.port,
    );
    await expect(unknown.readWorkspaceAccess('ws-1')).resolves.toBeNull();
  });

  it('403 WORKSPACE_NOT_OCCUPIED：码 + 可行动文案键 + error.message 可读原文（REST）', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(403, {
          error: {
            code: 'WORKSPACE_NOT_OCCUPIED',
            message: '先占用工作区再启动访问。',
            details: {
              code: 'WORKSPACE_NOT_OCCUPIED',
              workspaceId: 'ws-1',
              occupancy: { occupied: false, byMe: false, personId: null, personName: '' },
              occupiedByName: null,
              action: 'access-start',
            },
          },
        }),
      tokens.port,
    );

    const error = (await api.startWorkspaceAccess('ws-1').catch((cause: unknown) => cause)) as PsbClientError;

    expect(error.failure.code).toBe('WORKSPACE_NOT_OCCUPIED');
    expect(error.failure.messageKey).toBe('remoteWorkspace.error.occupyRequired');
    expect(error.failure.message).toBe('先占用工作区再启动访问。');
    expect(psbIpcCodeForFailure(error.failure)).toBe('PSB_WORKSPACE_NOT_OCCUPIED');
  });

  it('外层泛化码 + details.code 业务码：提升为业务码（不让用户看到 FORBIDDEN）', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(403, {
          error: {
            code: 'FORBIDDEN',
            message: '先占用工作区再启动访问。',
            details: { code: 'WORKSPACE_NOT_OCCUPIED' },
          },
        }),
      tokens.port,
    );

    const error = (await api.startWorkspaceAccess('ws-1').catch((cause: unknown) => cause)) as PsbClientError;

    expect(error.failure.code).toBe('WORKSPACE_NOT_OCCUPIED');
    expect(error.failure.messageKey).toBe('remoteWorkspace.error.occupyRequired');
  });

  it('409 被他人占用：码 + 占用人名（details.occupiedByName）', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(409, {
          error: {
            code: 'WORKSPACE_OCCUPIED_BY_OTHER',
            message: '工作区已被李四占用。',
            details: {
              code: 'WORKSPACE_OCCUPIED_BY_OTHER',
              workspaceId: 'ws-1',
              occupancy: { occupied: true, byMe: false, personId: '8', personName: '李四' },
              occupiedByName: '李四',
              action: 'access-start',
            },
          },
        }),
      tokens.port,
    );

    const error = (await api.startWorkspaceAccess('ws-1').catch((cause: unknown) => cause)) as PsbClientError;

    expect(error.failure.code).toBe('WORKSPACE_OCCUPIED_BY_OTHER');
    expect(error.failure.messageKey).toBe('remoteWorkspace.error.occupiedByOther');
    expect(error.failure.message).toBe('李四');
  });

  it('隧道名额已满（TOO_MANY_TUNNELS）→ 专用可行动码与文案键', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () =>
        jsonResponse(409, {
          error: { code: 'TOO_MANY_TUNNELS', message: '隧道数量已达上限。' },
        }),
      tokens.port,
    );

    const error = (await api
      .subscribeWorkspaceStream('ws-1')
      .catch((cause: unknown) => cause)) as PsbClientError;

    expect(error.failure.code).toBe('TOO_MANY_TUNNELS');
    expect(error.failure.messageKey).toBe('remoteWorkspace.error.tooManyTunnels');
    expect(psbIpcCodeForFailure(error.failure)).toBe('PSB_TOO_MANY_TUNNELS');
    expect(psbFailureMessageKeyForIpcCode('PSB_TOO_MANY_TUNNELS')).toBe(
      'remoteWorkspace.error.tooManyTunnels',
    );
  });
});

describe('ensureWorkspaceAccess：读 access → 终态才 start → 轮询到 running', () => {
  it('reuses the access read for a real zero viewer count and does not infer missing counts', async () => {
    const tokens = makeTokens();
    const { fetchImpl, requests } = recordingFetch((url) =>
      jsonResponse(200, { data: url.includes('ws-1')
        ? { state: 'running', stream: { subscribers: 0 } }
        : { state: 'running', stream: {} } }),
    );
    const api = makeApi(fetchImpl, tokens.port);
    const [access, count] = await Promise.all([
      api.readWorkspaceAccess('ws-1'), api.readMekaWorkspaceViewerCount('ws-1'),
    ]);
    expect(access).toBe('running');
    expect(count).toBe(0);
    expect(await api.readMekaWorkspaceViewerCount('ws-1')).toBe(0);
    expect(await api.readMekaWorkspaceViewerCount('ws-2')).toBeNull();
    expect(requests.map((request) => [request.method, new URL(request.url).pathname])).toEqual([
      ['GET', '/api/cindy/remote/workspaces/ws-1/access'],
      ['GET', '/api/cindy/remote/workspaces/ws-2/access'],
    ]);
  });

  it('running：直接返回，不 POST（重复点「启动」不会重复拉起）', async () => {
    const tokens = makeTokens();
    const { fetchImpl, requests } = recordingFetch(() =>
      jsonResponse(200, { data: { access: { state: 'running' } } }),
    );
    const api = makeApi(fetchImpl, tokens.port, { accessPoll: ACCESS_POLL_FAST });

    const outcome = await api.ensureWorkspaceAccess('ws-1');

    expect(outcome).toEqual({ ok: true, state: 'running', startedByThisCall: false });
    expect(requests.map((entry) => entry.method)).toEqual(['GET']);
  });

  it('starting：只轮询（不重复 POST），到 running 即返回', async () => {
    const tokens = makeTokens();
    let reads = 0;
    const { fetchImpl, requests } = recordingFetch(() => {
      reads += 1;
      return jsonResponse(200, { data: { access: { state: reads >= 2 ? 'running' : 'starting' } } });
    });
    const api = makeApi(fetchImpl, tokens.port, { accessPoll: ACCESS_POLL_FAST });

    const outcome = await api.ensureWorkspaceAccess('ws-1');

    expect(outcome).toEqual({ ok: true, state: 'running', startedByThisCall: false });
    expect(requests.map((entry) => entry.method)).toEqual(['GET', 'GET']);
  });

  it('stopping：等它落定（终态）再 POST start，再轮询到 running', async () => {
    const tokens = makeTokens();
    const { fetchImpl, requests } = recordingFetch((_input, init) => {
      const method = String(init.method);
      const readCount = requests.filter((entry) => entry.method === 'GET').length;
      if (method === 'POST') return jsonResponse(202, { data: { access: { state: 'starting' } } });
      if (readCount === 1) return jsonResponse(200, { data: { access: { state: 'stopping' } } });
      if (readCount === 2) return jsonResponse(200, { data: { access: { state: 'none' } } });
      return jsonResponse(200, { data: { access: { state: 'running' } } });
    });
    const api = makeApi(fetchImpl, tokens.port, { accessPoll: ACCESS_POLL_FAST });

    const outcome = await api.ensureWorkspaceAccess('ws-1');

    expect(outcome).toEqual({ ok: true, state: 'running', startedByThisCall: true });
    expect(requests.map((entry) => entry.method)).toEqual(['GET', 'GET', 'POST', 'GET']);
    expect(requests[2]?.url).toMatch(/\/api\/cindy\/remote\/workspaces\/ws-1\/access\/start$/);
  });

  it('none（终态）：POST start 一次 → 轮询到 running', async () => {
    const tokens = makeTokens();
    let reads = 0;
    const { fetchImpl, requests } = recordingFetch((_input, init) => {
      if (String(init.method) === 'POST') {
        return jsonResponse(202, {
          data: { access: { state: 'starting' }, state: 'starting', attached: false },
        });
      }
      reads += 1;
      if (reads === 1) return jsonResponse(200, { data: { access: { state: 'none' } } });
      return jsonResponse(200, {
        data: { access: { state: reads >= 3 ? 'running' : 'starting' } },
      });
    });
    const api = makeApi(fetchImpl, tokens.port, { accessPoll: ACCESS_POLL_FAST });

    const outcome = await api.ensureWorkspaceAccess('ws-1');

    expect(outcome).toEqual({ ok: true, state: 'running', startedByThisCall: true });
    expect(requests.map((entry) => entry.method)).toEqual(['GET', 'POST', 'GET', 'GET']);
  });

  it('POST 200 running（幂等 attach）：立即 ok，不再轮询', async () => {
    const tokens = makeTokens();
    const { fetchImpl, requests } = recordingFetch((_input, init) =>
      String(init.method) === 'POST'
        ? jsonResponse(200, { data: { access: { state: 'running' }, attached: true } })
        : jsonResponse(200, { data: { access: { state: 'stopped' } } }),
    );
    const api = makeApi(fetchImpl, tokens.port, { accessPoll: ACCESS_POLL_FAST });

    await expect(api.ensureWorkspaceAccess('ws-1')).resolves.toEqual({
      ok: true,
      state: 'running',
      startedByThisCall: true,
    });
    expect(requests.map((entry) => entry.method)).toEqual(['GET', 'POST']);
  });

  it('403 WORKSPACE_NOT_OCCUPIED → not-occupied（供上层弹确认占用），不轮询', async () => {
    const tokens = makeTokens();
    const { fetchImpl, requests } = recordingFetch((_input, init) =>
      String(init.method) === 'POST'
        ? jsonResponse(403, {
            error: { code: 'WORKSPACE_NOT_OCCUPIED', message: '先占用工作区再启动访问。' },
          })
        : jsonResponse(200, { data: { access: { state: 'none' } } }),
    );
    const api = makeApi(fetchImpl, tokens.port, { accessPoll: ACCESS_POLL_FAST });

    const outcome = await api.ensureWorkspaceAccess('ws-1');

    expect(outcome).toMatchObject({
      ok: false,
      reason: 'not-occupied',
      failure: { code: 'WORKSPACE_NOT_OCCUPIED' },
    });
    expect(requests).toHaveLength(2);
  });

  it.each([
    ['structured', { code: 'CONFLICT', details: { code: 'UNITY_VERSION_UNSET' }, message: '/private/settings' }, 'UNITY_VERSION_UNSET'],
    ['legacy', { code: 'CONFLICT', message: '还没有配置 Unity 编辑器版本：请到「远程工作区 › 通用配置」填写版本（如 6000.3.18f1），会话才能启动。' }, 'UNITY_VERSION_UNSET'],
    ['unknown', { code: 'CONFLICT', message: 'Unity Editor /private/settings' }, 'CONFLICT'],
  ] as const)('classifies %s access/start 409 without polling again', async (_kind, error, code) => {
    const tokens = makeTokens();
    const { fetchImpl, requests } = recordingFetch((_input, init) =>
      String(init.method) === 'POST'
        ? jsonResponse(409, { error })
        : jsonResponse(200, { data: { access: { state: 'none' } } }),
    );
    const api = makeApi(fetchImpl, tokens.port, { accessPoll: ACCESS_POLL_FAST });
    await expect(api.ensureWorkspaceAccess('ws-1')).resolves.toMatchObject({
      ok: false,
      reason: 'failed',
      failure: code === 'UNITY_VERSION_UNSET' ? { code, message: null } : { code },
    });
    expect(requests.map((entry) => entry.method)).toEqual(['GET', 'POST']);
  });

  it('409 被他人占用 → occupied-by-other（带占用人名）', async () => {
    const tokens = makeTokens();
    const { fetchImpl } = recordingFetch((_input, init) =>
      String(init.method) === 'POST'
        ? jsonResponse(409, {
            error: {
              code: 'WORKSPACE_OCCUPIED_BY_OTHER',
              message: '工作区已被李四占用。',
              details: { occupiedByName: '李四' },
            },
          })
        : jsonResponse(200, { data: { access: { state: 'none' } } }),
    );
    const api = makeApi(fetchImpl, tokens.port, { accessPoll: ACCESS_POLL_FAST });

    const outcome = await api.ensureWorkspaceAccess('ws-1');

    expect(outcome).toMatchObject({
      ok: false,
      reason: 'occupied-by-other',
      failure: { code: 'WORKSPACE_OCCUPIED_BY_OTHER', message: '李四' },
    });
  });

  it('旧 PSB：POST 404 / GET 404 → unsupported（调用方退回直接订阅）', async () => {
    const tokens = makeTokens();
    const postMissing = makeApi(
      recordingFetch((_input, init) =>
        String(init.method) === 'POST'
          ? jsonResponse(404, { error: { code: 'NOT_FOUND', message: '接口不存在' } })
          : jsonResponse(200, { data: { access: { state: 'none' } } }),
      ).fetchImpl,
      tokens.port,
      { accessPoll: ACCESS_POLL_FAST },
    );
    await expect(postMissing.ensureWorkspaceAccess('ws-1')).resolves.toEqual({
      ok: false,
      reason: 'unsupported',
      failure: null,
    });

    const getMissing = makeApi(
      async () => jsonResponse(404, { error: { code: 'NOT_FOUND', message: '接口不存在' } }),
      tokens.port,
      { accessPoll: ACCESS_POLL_FAST },
    );
    await expect(getMissing.ensureWorkspaceAccess('ws-1')).resolves.toEqual({
      ok: false,
      reason: 'unsupported',
      failure: null,
    });
  });

  it('预算用尽仍在 starting → timeout，且失败码是「正在启动」那一档（等到就绪再重试）', async () => {
    const tokens = makeTokens();
    const { fetchImpl } = recordingFetch((_input, init) =>
      String(init.method) === 'POST'
        ? jsonResponse(202, { data: { access: { state: 'starting' } } })
        : jsonResponse(200, { data: { access: { state: 'starting' } } }),
    );
    const api = makeApi(fetchImpl, tokens.port, {
      accessPoll: { attempts: 3, intervalMs: 0, totalMs: 500 },
    });

    const outcome = await api.ensureWorkspaceAccess('ws-1');

    expect(outcome).toMatchObject({
      ok: false,
      reason: 'timeout',
      failure: {
        code: 'PSB_STREAM_ACCESS_STARTING',
        messageKey: 'remoteWorkspace.admin.streamAccessStarting',
        streamAccessState: 'starting',
      },
    });
    if (outcome.ok || !outcome.failure) throw new Error('expected a timeout failure');
    expect(psbIpcCodeForFailure(outcome.failure)).toBe('PSB_STREAM_ACCESS_STARTING');
  });

  it('总预算是 deadline：单次请求超时被压到剩余预算内（不会卡满默认 20s）', async () => {
    const tokens = makeTokens();
    const requests: string[] = [];
    const api = makeApi(
      async (input, init) => {
        requests.push(input);
        return await new Promise<Response>((_resolve, reject) => {
          const signal = init.signal as AbortSignal | undefined;
          const onAbort = () => reject(new Error('aborted'));
          if (signal?.aborted) onAbort();
          else signal?.addEventListener('abort', onAbort, { once: true });
        });
      },
      tokens.port,
      { accessPoll: { attempts: 5, intervalMs: 0, totalMs: 30 }, timeoutMs: 20_000 },
    );

    const startedAt = Date.now();
    const outcome = await api.ensureWorkspaceAccess('ws-1');
    const elapsed = Date.now() - startedAt;

    expect(outcome).toMatchObject({ ok: false, reason: 'failed' });
    expect(elapsed).toBeLessThan(1_000);
    expect(requests).toHaveLength(1);
  });
});

describe('resolvePsbUrl 与 readArray：外部路径与列表契约的安全边界', () => {
  it('action 路径的 encoded dot（%2e%2e）在发请求前被拒绝（INVALID_PARAMS）', async () => {
    const tokens = makeTokens();
    const calls: string[] = [];
    const api = makeApi(async (input) => {
      calls.push(input);
      return jsonResponse(200, { data: null });
    }, tokens.port);

    for (const path of [
      '/api/cindy/remote/workspaces/ws-1/%2e%2e/%2e%2e/evil',
      '/api/cindy/remote/workspaces/ws-1/../evil',
    ]) {
      const error = await api
        .runRemoteAction({ method: 'GET', path })
        .catch((cause: unknown) => cause);
      expect((error as { code?: string }).code).toBe('INVALID_PARAMS');
    }
    expect(calls).toEqual([]);
  });

  it('列表响应缺键是协议错，而不是静默的空列表（2026-11-26 联调事故类）', async () => {
    const tokens = makeTokens();
    const api = makeApi(
      async () => jsonResponse(200, { data: { items: [] } }),
      tokens.port,
    );

    const error = await api.listWorkspaces().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(PsbClientError);
    expect((error as PsbClientError).failure.code).toBe('PSB_PROTOCOL');
    const empty = makeApi(async () => jsonResponse(200, { data: { workspaces: [] } }), tokens.port);
    await expect(empty.listWorkspaces()).resolves.toEqual([]);
  });

  it('createSession 先读工作区再建会话：读失败 → 一个 POST 都不发（不产生孤儿会话）', async () => {
    const tokens = makeTokens();
    const methods: string[] = [];
    const api = makeApi(async (_input, init) => {
      methods.push(String(init.method));
      return jsonResponse(200, { data: { items: [] } });
    }, tokens.port);

    const error = await api
      .createSession({ workspaceId: 'ws-1', agentKind: 'pi', clientRequestId: 'req-1' })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(PsbClientError);
    expect((error as PsbClientError).failure.code).toBe('PSB_PROTOCOL');
    expect(methods).toEqual(['GET']);
  });

  it('getSession 的真实请求数是 2（会话行 + 工作区列表，PSB 没有单工作区读口）', async () => {
    const tokens = makeTokens();
    const requests: Array<{ url: string; method: string }> = [];
    const api = makeApi(async (input, init) => {
      requests.push({ url: input, method: String(init.method) });
      if (String(init.method) === 'GET' && input.includes('/sessions/psb-1')) {
        return jsonResponse(200, {
          data: { id: 'psb-1', workspaceId: 'ws-1', agentKind: 'pi', status: 'running' },
        });
      }
      return jsonResponse(200, {
        data: {
          workspaces: [{ id: 'ws-1', title: 'saga2', state: 'ready', clientOnline: true }],
        },
      });
    }, tokens.port);

    const result = await api.getSession('psb-1');

    expect(result.workspace.id).toBe('ws-1');
    expect(requests).toHaveLength(2);
    expect(requests[0]?.url).toContain('/sessions/psb-1');
    expect(requests[1]?.url).toMatch(/\/api\/cindy\/remote\/workspaces$/);
  });

  it('createSession 成功时返回创建前读到的工作区快照（列表先于 POST）', async () => {
    const tokens = makeTokens();
    const methods: string[] = [];
    const api = makeApi(async (_input, init) => {
      const method = String(init.method);
      methods.push(method);
      if (method === 'GET') {
        return jsonResponse(200, {
          data: {
            workspaces: [
              { id: 'ws-1', title: 'saga2', state: 'ready', clientOnline: true, usable: true },
            ],
          },
        });
      }
      return jsonResponse(200, {
        data: {
          id: 'psb-1',
          workspaceId: 'ws-1',
          agentKind: 'pi',
          status: 'starting',
        },
      });
    }, tokens.port);

    const result = await api.createSession({
      workspaceId: 'ws-1',
      agentKind: 'pi',
      clientRequestId: 'req-1',
    });

    expect(methods).toEqual(['GET', 'POST']);
    expect(result.session.id).toBe('psb-1');
    expect(result.workspace.id).toBe('ws-1');
  });

  it('createWorkspace 同时兼容直接返回工作区行与 workspace 包装形态，缺 id 仍报协议错', async () => {
    const tokens = makeTokens();
    const request = { clientId: 'client-1', templateKey: 'p4-1' };
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(201, {
        data: { id: 'ws-direct', title: 'saga2', state: 'planned', clientId: 'client-1', templateKey: 'p4-1' },
      }))
      .mockResolvedValueOnce(jsonResponse(201, {
        data: {
          workspace: { id: 'ws-wrapped', title: 'saga2', state: 'ready', clientId: 'client-1', templateKey: 'p4-1' },
        },
      }))
      .mockResolvedValueOnce(jsonResponse(201, { data: {} }));
    const api = makeApi(fetch, tokens.port);

    await expect(api.createWorkspace(request)).resolves.toMatchObject({
      id: 'ws-direct',
      title: 'saga2',
      state: 'planned',
      clientId: 'client-1',
      templateKey: 'p4-1',
    });
    await expect(api.createWorkspace(request)).resolves.toMatchObject({
      id: 'ws-wrapped',
      title: 'saga2',
      state: 'ready',
      clientId: 'client-1',
      templateKey: 'p4-1',
    });
    const invalid = await api.createWorkspace(request).catch((cause: unknown) => cause);
    expect(invalid).toBeInstanceOf(PsbClientError);
    expect((invalid as PsbClientError).failure.code).toBe('PSB_PROTOCOL');
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('本地↔远程一致薄客户端（p4-query / sync / p4 file action / agent diff）', () => {
  it('mekaWorkspaceP4Query 正常解析 info 与 changes，404 给升级提示且 403/409 保留服务端原话', async () => {
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(200, {
        data: {
          p4Port: 'p4.example:1666',
          workspaceId: 'ws-1',
          workspaceTitle: 'SAGA2',
          isolationMode: 'isolated',
          ephemeral: true,
          depotRoot: '//saga2/main',
          pathInWorkspace: '.',
          effectiveP4Revision: '@42',
          lastSyncedAt: 1_795_000_000_000,
          stdout: 'Depot root: //saga2/main',
        },
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        data: { stdout: 'Change 42', changes: [{ changelist: 42 }], truncated: false },
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        data: {
          action: 'describe',
          workspaceId: 'ws-1',
          depotRoot: '//saga2/main',
          pathInWorkspace: 'game',
          stdout: 'Change 42 by alice@ws',
          truncated: false,
          describe: {
            changelist: 42,
            user: 'alice',
            client: 'ws-seed',
            time: 1_795_000_000,
            status: 'submitted',
            description: 'fix login',
            affectedFiles: [{ depotFile: '//saga2/main/game/a.cs', action: 'edit' }],
            diffFiltered: true,
          },
        },
      }))
      .mockResolvedValueOnce(jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'not found' } }))
      .mockResolvedValueOnce(jsonResponse(403, {
        error: { code: 'CHANGELIST_OUTSIDE_WORKSPACE_DEPOT', message: 'CL 999 不在当前工作区 depot 内' },
      }))
      .mockResolvedValueOnce(jsonResponse(409, {
        error: { code: 'UNSUPPORTED', message: '当前工作区未配置合法 depot 根' },
      }));
    const api = makeApi(fetch, makeTokens().port);

    await expect(api.mekaWorkspaceP4Query('ws-1', { action: 'info' })).resolves.toMatchObject({
      ok: true,
      action: 'info',
      workspaceId: 'ws-1',
      isolationMode: 'isolated',
      ephemeral: true,
      depotRoot: '//saga2/main',
      effectiveP4Revision: '@42',
    });
    await expect(api.mekaWorkspaceP4Query('ws-1', { action: 'changes', limit: 10 })).resolves.toMatchObject({
      ok: true,
      action: 'changes',
      stdout: 'Change 42',
      changes: [{ changelist: 42 }],
    });
    await expect(api.mekaWorkspaceP4Query('ws-1', { action: 'describe', changelist: 42, diff: true })).resolves.toMatchObject({
      ok: true,
      action: 'describe',
      depotRoot: '//saga2/main',
      pathInWorkspace: 'game',
      stdout: 'Change 42 by alice@ws',
      truncated: false,
      changelist: 42,
      user: 'alice',
      client: 'ws-seed',
      time: 1_795_000_000,
      status: 'submitted',
      description: 'fix login',
      affectedFiles: [{ depotFile: '//saga2/main/game/a.cs', action: 'edit' }],
      diffFiltered: true,
      describe: {
        changelist: 42,
        user: 'alice',
        client: 'ws-seed',
        time: 1_795_000_000,
        status: 'submitted',
        description: 'fix login',
        affectedFiles: [{ depotFile: '//saga2/main/game/a.cs', action: 'edit' }],
        diffFiltered: true,
      },
    });
    await expect(api.mekaWorkspaceP4Query('ws-1', { action: 'info' })).resolves.toMatchObject({
      ok: false,
      code: 'UNSUPPORTED',
      unsupported: true,
      message: expect.stringContaining('升级 PSB 服务端'),
    });
    await expect(api.mekaWorkspaceP4Query('ws-1', { action: 'describe', changelist: 999 })).resolves.toMatchObject({
      ok: false,
      code: 'CHANGELIST_OUTSIDE_WORKSPACE_DEPOT',
      message: 'CL 999 不在当前工作区 depot 内',
    });
    await expect(api.mekaWorkspaceP4Query('ws-1', { action: 'info' })).resolves.toMatchObject({
      ok: false,
      code: 'UNSUPPORTED',
      unsupported: true,
      message: '当前工作区未配置合法 depot 根',
    });
  });

  it('mekaWorkspaceSync 仅在 202 alreadySyncing 时附着等待，遇 409 WORKSPACE_SYNCING 拒绝误附着', async () => {
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', operationId: 'sync-1', syncState: 'syncing', alreadySyncing: true },
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        data: {
          operationId: 'sync-1',
          workspaceId: 'ws-1',
          kind: 'ephemeral-workspace.sync',
          state: 'succeeded',
          result: {
            syncState: 'synced',
            effectiveP4Revision: '@55',
            effectiveGitRevisions: { sub: 'abc123' },
            summaryZh: '同步完成',
            gitResults: [{ repositoryPath: 'sub', mode: 'fetch', remoteHead: 'def456', fastForwarded: false }],
          },
        },
      }))
      .mockResolvedValueOnce(jsonResponse(409, {
        error: {
          code: 'WORKSPACE_SYNCING',
          message: '正在同步',
          details: { code: 'WORKSPACE_SYNCING', syncOperationId: 'sync-2' },
        },
      }))
      .mockResolvedValueOnce(jsonResponse(409, {
        error: {
          code: 'WORKSPACE_SYNCING',
          message: '',
        },
      }));
    const api = makeApi(fetch, makeTokens().port);

    await expect(api.mekaWorkspaceSync('ws-1', {
      scope: 'git',
      gitMode: 'fetch',
      callerAgentSessionId: 'sess-1',
    })).resolves.toMatchObject({
      ok: true,
      inProgress: false,
      operationId: 'sync-1',
      syncState: 'synced',
      effectiveP4Revision: '@55',
      effectiveGitRevisions: { sub: 'abc123' },
      gitResults: [{ repositoryPath: 'sub', mode: 'fetch', remoteHead: 'def456', fastForwarded: false }],
    });

    await expect(api.mekaWorkspaceSync('ws-1', { scope: 'p4' })).resolves.toEqual({
      ok: false,
      code: 'WORKSPACE_SYNCING',
      status: 409,
      operationId: 'sync-2',
      message: '正在同步',
    });

    await expect(api.mekaWorkspaceSync('ws-1', { scope: 'p4' })).resolves.toEqual({
      ok: false,
      code: 'WORKSPACE_SYNCING',
      status: 409,
      message: '工作区当前已有其他范围的同步正在执行，请等待完成后重试。',
    });

    expect(fetch).toHaveBeenCalledTimes(4);
    expect(fetch.mock.calls.some(([url]) => url.includes('sync-2'))).toBe(false);
  });

  it('mekaWorkspaceSync 在 waitBudgetMs 到期时返回结构化 inProgress，且老 PSB 404 返回清晰升级指引', async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
        .mockImplementationOnce(async () => jsonResponse(202, {
          data: { workspaceId: 'ws-1', operationId: 'sync-long', syncState: 'syncing' },
        }))
        .mockImplementation(async () => jsonResponse(200, {
          data: {
            operationId: 'sync-long',
            state: 'running',
            progress: {
              phase: 'p4',
              syncedFiles: 12,
              totalFiles: 50,
              syncedBytes: 1024,
              totalBytes: 4096,
              step: '正在拉取 P4 差异文件',
            },
          },
        }));
      const api = makeApi(fetch, makeTokens().port);
      const pending = api.mekaWorkspaceSync('ws-1', { scope: 'all' }, undefined, { waitBudgetMs: 600 });
      await vi.advanceTimersByTimeAsync(650);
      await expect(pending).resolves.toEqual({
        ok: true,
        inProgress: true,
        operationId: 'sync-long',
        phase: 'p4',
        syncedFileCount: 12,
        totalFiles: 50,
        syncedBytes: 1024,
        totalBytes: 4096,
        messageZh: '正在拉取 P4 差异文件',
      });
    } finally {
      vi.useRealTimers();
    }

    const oldPostFetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'not found' } }));
    const oldPostApi = makeApi(oldPostFetch, makeTokens().port);
    await expect(oldPostApi.mekaWorkspaceSync('ws-1', { scope: 'p4' })).resolves.toMatchObject({
      ok: false,
      code: 'UNSUPPORTED',
      unsupported: true,
      message: expect.stringContaining('升级 PSB 服务端'),
    });

    const oldPollFetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', operationId: 'sync-old', syncState: 'syncing' },
      }))
      .mockResolvedValueOnce(jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'not found' } }));
    const oldPollApi = makeApi(oldPollFetch, makeTokens().port);
    await expect(oldPollApi.mekaWorkspaceSync('ws-1', { scope: 'p4' })).resolves.toMatchObject({
      ok: false,
      code: 'UNSUPPORTED',
      unsupported: true,
      operationId: 'sync-old',
      message: expect.stringContaining('升级 PSB 服务端'),
    });
  });

  it('mekaWorkspaceSync 在轮询 sleep 期间响应 AbortSignal 立即中止', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
        .mockResolvedValueOnce(jsonResponse(202, {
          data: { workspaceId: 'ws-1', operationId: 'sync-abort', syncState: 'syncing' },
        }))
        .mockResolvedValueOnce(jsonResponse(200, {
          data: { operationId: 'sync-abort', state: 'running' },
        }));
      const api = makeApi(fetch, makeTokens().port);
      const pending = api.mekaWorkspaceSync('ws-1', { scope: 'all' }, controller.signal, { waitBudgetMs: 30_000 });
      const aborted = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(2);
      controller.abort();
      await aborted;
    } finally {
      vi.useRealTimers();
    }
  });

  it('mekaWorkspaceP4FileAction 精确返回 outcomes[]，区分成功、部分失败 STALE 与 409 UNSUPPORTED', async () => {
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', repositoryId: 'p4:main', action: 'revert', operationId: 'op-ok' },
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        data: {
          operationId: 'op-ok',
          state: 'succeeded',
          progressEvents: [],
          result: {
            action: 'revert',
            repositoryId: 'p4:main',
            resultZh: '已还原 1 个文件',
            outcomes: [{ path: 'src/a.cs', ok: true }],
          },
        },
      }))
      .mockResolvedValueOnce(jsonResponse(202, {
        data: { workspaceId: 'ws-1', repositoryId: 'p4:main', action: 'delete', operationId: 'op-stale' },
      }))
      .mockResolvedValueOnce(jsonResponse(200, {
        data: {
          operationId: 'op-stale',
          state: 'succeeded',
          progressEvents: [],
          result: {
            action: 'delete',
            repositoryId: 'p4:main',
            stale: true,
            resultZh: '部分文件已变化',
            outcomes: [
              { path: 'src/a.cs', ok: true },
              { path: 'src/b.cs', ok: false, code: 'STALE', errorZh: '文件已变化' },
            ],
          },
        },
      }))
      .mockResolvedValueOnce(jsonResponse(409, {
        error: { code: 'UNSUPPORTED', message: '请升级远程节点以支持隔离 P4 文件还原' },
      }));
    const api = makeApi(fetch, makeTokens().port);

    await expect(api.mekaWorkspaceP4FileAction('ws-1', {
      repositoryId: 'p4:main',
      action: 'revert',
      paths: ['src/a.cs'],
      confirm: true,
    })).resolves.toEqual({
      ok: true,
      operationId: 'op-ok',
      action: 'revert',
      repositoryId: 'p4:main',
      outcomes: [{ path: 'src/a.cs', ok: true }],
      resultZh: '已还原 1 个文件',
    });

    await expect(api.mekaWorkspaceP4FileAction('ws-1', {
      repositoryId: 'p4:main',
      action: 'delete',
      paths: ['src/a.cs', 'src/b.cs'],
      confirm: true,
    })).resolves.toMatchObject({
      ok: false,
      code: 'STALE',
      stale: true,
      outcomes: [
        { path: 'src/a.cs', ok: true },
        { path: 'src/b.cs', ok: false, code: 'STALE', errorZh: '文件已变化' },
      ],
    });

    await expect(api.mekaWorkspaceP4FileAction('ws-1', {
      repositoryId: 'p4:main',
      action: 'revert',
      paths: ['src/a.cs'],
      confirm: true,
    })).resolves.toMatchObject({
      ok: false,
      code: 'UNSUPPORTED',
      unsupported: true,
      message: '请升级远程节点以支持隔离 P4 文件还原',
    });
  });

  it('mekaWorkspaceAgentFileDiff 与 UI diff 并发互不 abort', async () => {
    let releaseUiPoll!: (res: Response) => void;
    const uiPollPromise = new Promise<Response>((resolve) => {
      releaseUiPoll = resolve;
    });
    const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>(async (url, init) => {
      if (url.endsWith('/vcs/files') && init.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as { paths: string[] };
        const filePath = parsed.paths[0];
        return jsonResponse(202, {
          data: {
            workspaceId: 'ws-1',
            repositoryId: 'p4:main',
            action: 'diff',
            operationId: filePath === 'ui.cs' ? 'op-ui' : 'op-agent',
          },
        });
      }
      if (url.endsWith('/vcs/operations/op-ui')) {
        return uiPollPromise;
      }
      if (url.endsWith('/vcs/operations/op-agent')) {
        return jsonResponse(200, {
          data: {
            operationId: 'op-agent',
            state: 'succeeded',
            progressEvents: [],
            result: {
              action: 'diff',
              repositoryId: 'p4:main',
              diff: { path: 'agent.cs', text: '+agent', truncated: false, binary: false, lines: 1 },
            },
          },
        });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
    });
    const api = makeApi(fetch, makeTokens().port);

    const uiPromise = api.mekaWorkspaceVcs({
      workspaceId: 'ws-1',
      action: 'readFileDiff',
      repositoryId: 'p4:main',
      path: 'ui.cs',
    });
    const agentResult = await api.mekaWorkspaceAgentFileDiff('ws-1', {
      repositoryId: 'p4:main',
      path: 'agent.cs',
    });
    expect(agentResult).toEqual({
      kind: 'fileDiff',
      workspaceId: 'ws-1',
      repositoryId: 'p4:main',
      path: 'agent.cs',
      diff: { path: 'agent.cs', text: '+agent', truncated: false, binary: false, lines: 1 },
    });

    const uiSubmitCall = fetch.mock.calls.find(([url, init]) =>
      url.endsWith('/vcs/operations/op-ui') || (url.endsWith('/vcs/files') && String(init.body).includes('ui.cs')));
    expect(uiSubmitCall?.[1].signal?.aborted).toBe(false);

    releaseUiPoll(jsonResponse(200, {
      data: {
        operationId: 'op-ui',
        state: 'succeeded',
        progressEvents: [],
        result: {
          action: 'diff',
          repositoryId: 'p4:main',
          diff: { path: 'ui.cs', text: '+ui', truncated: false, binary: false, lines: 1 },
        },
      },
    }));
    await expect(uiPromise).resolves.toEqual({
      kind: 'fileDiff',
      workspaceId: 'ws-1',
      repositoryId: 'p4:main',
      path: 'ui.cs',
      diff: { path: 'ui.cs', text: '+ui', truncated: false, binary: false, lines: 1 },
    });
  });

  it('mekaWorkspaceAgentFileDiff 在 404 时返回 mekaReadUnsupported，且响应 AbortSignal 中止', async () => {
    const notFoundFetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'not found' } }));
    const notFoundApi = makeApi(notFoundFetch, makeTokens().port);
    await expect(notFoundApi.mekaWorkspaceAgentFileDiff('ws-1', {
      repositoryId: 'p4:main',
      path: 'agent.cs',
    })).resolves.toEqual({ kind: 'mekaReadUnsupported' });

    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const abortFetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
        .mockResolvedValueOnce(jsonResponse(202, {
          data: { workspaceId: 'ws-1', repositoryId: 'p4:main', action: 'diff', operationId: 'op-a' },
        }))
        .mockResolvedValueOnce(jsonResponse(200, {
          data: { operationId: 'op-a', state: 'running', progressEvents: [] },
        }));
      const abortApi = makeApi(abortFetch, makeTokens().port);
      const pending = abortApi.mekaWorkspaceAgentFileDiff('ws-1', {
        repositoryId: 'p4:main',
        path: 'agent.cs',
      }, controller.signal);
      const aborted = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(0);
      expect(abortFetch).toHaveBeenCalledTimes(2);
      controller.abort();
      await aborted;
    } finally {
      vi.useRealTimers();
    }
  });
});
