import { describe, expect, it, vi } from 'vitest';

import {
  buildPsbRemoteHostId,
  psbSessionInputAllowed,
  psbSessionNeedsRebind,
  type PsbCreateSessionRequest,
  type PsbRemoteFailure,
  type PsbRemoteSession,
  type PsbRemoteWorkspace,
  type PsbSessionsReboundEvent,
  type PsbSessionStatusResult,
} from '../../../shared/psb-remote-workspace';
import {
  createPsbSessionRebindCoordinator,
  deriveRebindRequestId,
  type PsbRebindCreateOutcome,
  type PsbRebindRemoteLookup,
  type PsbSessionRebindDeps,
  type PsbSessionRebindRow,
} from '../sessionRebind';

const WORKSPACE_ID = 'ws-1';

function makeWorkspace(overrides: Partial<PsbRemoteWorkspace> = {}): PsbRemoteWorkspace {
  return {
    id: WORKSPACE_ID,
    title: '远程工作区',
    note: '',
    clientId: 'client-1',
    clientName: '远端机器',
    clientOnline: true,
    clientPlatform: 'win32',
    state: 'ready',
    templateKey: null,
    templateTitle: null,
    directoryName: 'demo',
    clientPath: 'C:\\remote\\demo',
    occupancy: {
      occupied: false,
      byMe: false,
      personId: null,
      personName: '',
      occupiedAt: null,
    },
    usable: true,
    unusableReason: null,
    sessionCount: 1,
    webUrl: null,
    sessionsWebUrl: null,
    ...overrides,
  };
}

function makeSession(overrides: Partial<PsbRemoteSession> = {}): PsbRemoteSession {
  return {
    id: 'old',
    workspaceId: WORKSPACE_ID,
    clientId: 'client-1',
    title: null,
    agentKind: 'claude-code',
    status: 'running',
    statusMessage: null,
    createdAt: '2026-11-26T00:00:00.000Z',
    updatedAt: '2026-11-26T00:00:00.000Z',
    createdBy: { personId: null, personName: '我', source: 'cindy' },
    webUrl: null,
    ...overrides,
  };
}

function makeRow(overrides: Partial<PsbSessionRebindRow> = {}): PsbSessionRebindRow {
  return {
    remoteHostId: buildPsbRemoteHostId('old'),
    agentKind: 'cc',
    title: '修一下登录',
    sdkSessionId: 'sdk-old',
    workspaceId: null,
    ...overrides,
  };
}

const closedByOther: PsbRemoteFailure = {
  code: 'WORKSPACE_OCCUPIED_BY_OTHER',
  messageKey: 'remoteWorkspace.error.occupiedByOther',
  message: '小王',
};

const clientOffline: PsbRemoteFailure = {
  code: 'CLIENT_OFFLINE',
  messageKey: 'remoteWorkspace.error.clientOffline',
  message: 'offline',
};

interface Harness {
  readonly deps: PsbSessionRebindDeps;
  readonly createCalls: PsbCreateSessionRequest[];
  readonly persistCalls: Array<Parameters<PsbSessionRebindDeps['persistRebind']>[0]>;
  readonly stopCalls: string[];
  readonly emitted: PsbSessionsReboundEvent[];
  readonly remoteReads: string[];
  readonly listCalls: { count: number };
  row: PsbSessionRebindRow | null;
  lookup: PsbRebindRemoteLookup;
  workspaces: PsbRemoteWorkspace[];
  running: boolean;
  listFailure: PsbRemoteFailure | null;
  createOutcome: PsbRebindCreateOutcome | null;
  createDeferred: Promise<void> | null;
  persistFailure: Error | null;
  persistResult: 'persisted' | 'conflict';
  persistSideEffect: (() => void) | null;
}

function makeHarness(overrides: Partial<Harness> = {}): Harness {
  const h: Harness = {
    deps: undefined as unknown as PsbSessionRebindDeps,
    createCalls: [],
    persistCalls: [],
    stopCalls: [],
    emitted: [],
    remoteReads: [],
    listCalls: { count: 0 },
    row: makeRow(),
    lookup: { kind: 'found', result: { session: makeSession(), workspace: makeWorkspace() } },
    workspaces: [makeWorkspace()],
    running: false,
    listFailure: null,
    createOutcome: null,
    createDeferred: null,
    persistFailure: null,
    persistResult: 'persisted',
    persistSideEffect: null,
    ...overrides,
  };
  const deps: PsbSessionRebindDeps = {
    log: { info: vi.fn(), warn: vi.fn() },
    readSessionRow: async () => h.row,
    isTurnRunning: () => h.running,
    readRemoteSession: async (psbSessionId) => {
      h.remoteReads.push(psbSessionId);
      return h.lookup;
    },
    listWorkspaces: async () => {
      h.listCalls.count += 1;
      return h.listFailure
        ? { kind: 'failed', failure: h.listFailure }
        : { kind: 'listed', workspaces: h.workspaces };
    },
    createRemoteSession: async (input) => {
      h.createCalls.push(input);
      if (h.createDeferred) await h.createDeferred;
      if (h.createOutcome) return h.createOutcome;
      return {
        kind: 'created',
        result: {
          session: makeSession({ id: `new-${h.createCalls.length}`, workspaceId: input.workspaceId }),
          workspace: makeWorkspace(),
        },
      };
    },
    persistRebind: async (input) => {
      h.persistCalls.push(input);
      h.persistSideEffect?.();
      if (h.persistFailure) throw h.persistFailure;
      return h.persistResult;
    },
    stopRemoteSession: async (psbSessionId) => {
      h.stopCalls.push(psbSessionId);
    },
    emitRebound: (event) => {
      h.emitted.push(event);
    },
  };
  (h as { deps: PsbSessionRebindDeps }).deps = deps;
  return h;
}

describe('psb 会话发送前重建（决策矩阵）', () => {
  it('终态 ⇒ 在同一工作区新建一条会话并把本地任务重绑过去', async () => {
    const h = makeHarness({
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace: makeWorkspace() },
      },
    });
    const coordinator = createPsbSessionRebindCoordinator(h.deps);

    const outcome = await coordinator.prepareForSend('local-1');

    expect(outcome).toEqual({
      previousRemoteHostId: 'psb:old',
      remoteHostId: 'psb:new-1',
    });
    expect(h.createCalls).toHaveLength(1);
    expect(h.createCalls[0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      agentKind: 'claude-code',
      title: '修一下登录',
    });
    expect(h.createCalls[0]?.clientRequestId).toMatch(/^psb-rebind-[0-9a-f]{32}$/);
    expect(h.persistCalls).toEqual([
      {
        sessionId: 'local-1',
        previousRemoteHostId: 'psb:old',
        remoteHostId: 'psb:new-1',
        workspaceId: WORKSPACE_ID,
        clearNativeSession: true,
      },
    ]);
    expect(h.emitted).toEqual([
      { localSessionId: 'local-1', previousRemoteHostId: 'psb:old', remoteHostId: 'psb:new-1' },
    ]);
    expect(h.stopCalls).toEqual([]);
  });

  it('重建时透传脱敏后的 providerId 与 model，并丢弃疑似密钥值', async () => {
    const h = makeHarness({
      row: makeRow({ providerId: ' xd ', model: 'claude-opus-4-6' }),
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace: makeWorkspace() },
      },
    });
    await createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1');
    expect(h.createCalls[0]).toMatchObject({ providerId: 'xd', model: 'claude-opus-4-6' });

    const secretHarness = makeHarness({
      row: makeRow({ providerId: 'sk-1234567890abcdef', model: 'invalid model' }),
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace: makeWorkspace() },
      },
    });
    await createPsbSessionRebindCoordinator(secretHarness.deps).prepareForSend('local-1');
    expect(secretHarness.createCalls[0]).not.toHaveProperty('providerId');
    expect(secretHarness.createCalls[0]).not.toHaveProperty('model');
  });

  it('失败态同样重建（failed 与 stopped 是同一类终态）', async () => {
    const h = makeHarness({
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'failed' }), workspace: makeWorkspace() },
      },
    });
    await expect(createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1')).resolves.toEqual({
      previousRemoteHostId: 'psb:old',
      remoteHostId: 'psb:new-1',
    });
  });

  it('会话还活着 ⇒ 不重建、不打扰 PSB 以外的东西', async () => {
    const h = makeHarness();
    await expect(
      createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1'),
    ).resolves.toBeNull();
    expect(h.createCalls).toEqual([]);
    expect(h.persistCalls).toEqual([]);
    expect(h.emitted).toEqual([]);
  });

  it('会话活着但 DB agentKind 已切换 ⇒ 使用带 agentKind 的幂等键重建并在持久化后停止旧会话', async () => {
    const h = makeHarness({
      row: makeRow({ agentKind: 'codex' }),
      lookup: {
        kind: 'found',
        result: { session: makeSession({ agentKind: 'claude-code', status: 'running' }), workspace: makeWorkspace() },
      },
    });
    await expect(
      createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1'),
    ).resolves.toEqual({
      previousRemoteHostId: 'psb:old',
      remoteHostId: 'psb:new-1',
    });
    expect(h.createCalls).toHaveLength(1);
    expect(h.createCalls[0]?.agentKind).toBe('codex');
    expect(h.createCalls[0]?.clientRequestId).toBe(deriveRebindRequestId('local-1', 'old', 'codex'));
    expect(h.createCalls[0]?.clientRequestId).not.toBe(deriveRebindRequestId('local-1', 'old'));
    expect(h.stopCalls).toEqual(['old']);
  });

  it('agentKindMismatch 且 sdkSessionId 为空 ⇒ clearNativeSession 为 false，避免重复 handoff 遮蔽 agent_switch', async () => {
    const h = makeHarness({
      row: makeRow({ agentKind: 'codex', sdkSessionId: null }),
      lookup: {
        kind: 'found',
        result: { session: makeSession({ agentKind: 'claude-code', status: 'running' }), workspace: makeWorkspace() },
      },
    });
    await expect(
      createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1'),
    ).resolves.toEqual({
      previousRemoteHostId: 'psb:old',
      remoteHostId: 'psb:new-1',
    });
    expect(h.persistCalls[0]?.clearNativeSession).toBe(false);
    expect(h.stopCalls).toEqual(['old']);
  });

  it('agentKindMismatch 持久化冲突 ⇒ 仅回收新会话，绝不误停旧会话', async () => {
    const h = makeHarness({
      row: makeRow({ agentKind: 'codex', sdkSessionId: null }),
      lookup: {
        kind: 'found',
        result: { session: makeSession({ agentKind: 'claude-code', status: 'running' }), workspace: makeWorkspace() },
      },
      persistResult: 'conflict',
      persistSideEffect: () => {
        h.row = makeRow({ agentKind: 'codex', remoteHostId: 'psb:winner' });
      },
    });
    await expect(
      createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1'),
    ).resolves.toEqual({
      previousRemoteHostId: 'psb:old',
      remoteHostId: 'psb:winner',
    });
    expect(h.stopCalls).toEqual(['new-1']);
  });

  it('不是 psb 会话（本地 / SSH / MCPRouter）⇒ 完全不碰 PSB', async () => {
    for (const remoteHostId of [null, 'ssh-host-1', 'mcpr:instance-1']) {
      const h = makeHarness({ row: makeRow({ remoteHostId }) });
      await expect(
        createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1'),
      ).resolves.toBeNull();
      expect(h.remoteReads, `remoteHostId=${String(remoteHostId)}`).toEqual([]);
    }
  });

  it('有回合在跑 ⇒ 绝不重建（也不读 PSB，不关运行时）', async () => {
    const h = makeHarness({
      running: true,
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace: makeWorkspace() },
      },
    });
    await expect(
      createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1'),
    ).resolves.toBeNull();
    expect(h.remoteReads).toEqual([]);
    expect(h.createCalls).toEqual([]);
  });

  it('并发两次发送只建一条新 PSB 会话，两边拿到同一个新身份', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = makeHarness({
      createDeferred: gate,
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace: makeWorkspace() },
      },
    });
    const coordinator = createPsbSessionRebindCoordinator(h.deps);

    const first = coordinator.prepareForSend('local-1');
    const second = coordinator.prepareForSend('local-1');
    release();
    const [a, b] = await Promise.all([first, second]);

    expect(h.createCalls).toHaveLength(1);
    expect(h.persistCalls).toHaveLength(1);
    expect(a).toEqual({ previousRemoteHostId: 'psb:old', remoteHostId: 'psb:new-1' });
    expect(b).toEqual(a);
  });

  it.each([
    ['被他人占用', makeWorkspace({
      occupancy: {
        occupied: true,
        byMe: false,
        personId: '2',
        personName: '小王',
        occupiedAt: 1,
      },
    }), 'PSB_WORKSPACE_OCCUPIED_BY_OTHER'],
    ['客户端离线', makeWorkspace({ clientOnline: false }), 'PSB_CLIENT_OFFLINE'],
    ['工作区未就绪', makeWorkspace({ state: 'provisioning' }), 'PSB_WORKSPACE_NOT_READY'],
  ])('%s ⇒ 不重建、抛可行动失败码', async (_label, workspace, expectedCode) => {
    const h = makeHarness({
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace },
      },
    });
    const coordinator = createPsbSessionRebindCoordinator(h.deps);

    await expect(coordinator.prepareForSend('local-1')).rejects.toMatchObject({
      code: expectedCode,
    });
    expect(h.createCalls).toEqual([]);
    expect(h.persistCalls).toEqual([]);
    expect(h.emitted).toEqual([]);
  });

  it('旧会话已不存在且没有工作区线索 ⇒ 报 PSB_NOT_FOUND，不猜工作区', async () => {
    const h = makeHarness({ lookup: { kind: 'missing' } });
    await expect(
      createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1'),
    ).rejects.toMatchObject({ code: 'PSB_NOT_FOUND' });
    expect(h.createCalls).toEqual([]);
  });

  it('重绑去重键确定：同一个旧身份的重试复用同一个 clientRequestId（PSB 只建一条会话）', async () => {
    const h = makeHarness({
      createOutcome: { kind: 'failed', failure: clientOffline },
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace: makeWorkspace() },
      },
    });
    const coordinator = createPsbSessionRebindCoordinator(h.deps);

    await expect(coordinator.prepareForSend('local-1')).rejects.toMatchObject({
      code: 'PSB_CLIENT_OFFLINE',
    });
    h.createOutcome = null;
    await expect(coordinator.prepareForSend('local-1')).resolves.toMatchObject({
      previousRemoteHostId: 'psb:old',
    });

    expect(h.createCalls).toHaveLength(2);
    expect(h.createCalls[0]?.clientRequestId).toBe(h.createCalls[1]?.clientRequestId);
    expect(h.createCalls[0]?.clientRequestId).not.toBe(
      deriveRebindRequestId('local-1', 'another-psb-session'),
    );
  });

  it('PSB 说客户端缺这个 Agent 的运行时（usable=false / agent-unsupported）⇒ 不重建、给升级码', async () => {
    const h = makeHarness({
      lookup: {
        kind: 'found',
        result: {
          session: makeSession({ status: 'stopped' }),
          workspace: makeWorkspace({ usable: false, unusableReason: 'agent-unsupported' }),
        },
      },
    });

    await expect(
      createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1'),
    ).rejects.toMatchObject({ code: 'PSB_AGENT_UNSUPPORTED' });
    expect(h.createCalls).toEqual([]);
    expect(h.persistCalls).toEqual([]);
  });

  it('新建失败 ⇒ 不重绑；下一次发送可以重试成功', async () => {
    const h = makeHarness({
      createOutcome: { kind: 'failed', failure: clientOffline },
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace: makeWorkspace() },
      },
    });
    const coordinator = createPsbSessionRebindCoordinator(h.deps);

    await expect(coordinator.prepareForSend('local-1')).rejects.toMatchObject({
      code: 'PSB_CLIENT_OFFLINE',
    });
    expect(h.persistCalls).toEqual([]);
    expect(h.emitted).toEqual([]);

    h.createOutcome = null;
    await expect(coordinator.prepareForSend('local-1')).resolves.toEqual({
      previousRemoteHostId: 'psb:old',
      remoteHostId: 'psb:new-2',
    });
    expect(h.createCalls).toHaveLength(2);
    expect(h.persistCalls).toHaveLength(1);
  });

  it('落库失败 ⇒ 回收刚建的 PSB 会话、不广播、下一条消息可再试', async () => {
    const h = makeHarness({
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace: makeWorkspace() },
      },
      persistFailure: new Error('db is locked'),
    });
    const coordinator = createPsbSessionRebindCoordinator(h.deps);

    await expect(coordinator.prepareForSend('local-1')).rejects.toMatchObject({
      code: 'INTERNAL',
    });
    expect(h.stopCalls).toEqual(['new-1']);
    expect(h.emitted).toEqual([]);

    h.persistFailure = null;
    await expect(coordinator.prepareForSend('local-1')).resolves.toEqual({
      previousRemoteHostId: 'psb:old',
      remoteHostId: 'psb:new-2',
    });
  });

  it('落库期发现别人已改过这一行 ⇒ 按库里的现值继续（回滚自己那条）', async () => {
    const h = makeHarness({
      lookup: {
        kind: 'found',
        result: { session: makeSession({ status: 'stopped' }), workspace: makeWorkspace() },
      },
      persistResult: 'conflict',
      persistSideEffect: () => {
        h.row = makeRow({ remoteHostId: 'psb:winner' });
      },
    });

    await expect(
      createPsbSessionRebindCoordinator(h.deps).prepareForSend('local-1'),
    ).resolves.toEqual({ previousRemoteHostId: 'psb:old', remoteHostId: 'psb:winner' });
    expect(h.stopCalls).toEqual(['new-1']);
  });
});

describe('共享判据（main / renderer 同一份）', () => {
  it('psbSessionNeedsRebind 只在已知终态时为 true', () => {
    expect(psbSessionNeedsRebind('stopped')).toBe(true);
    expect(psbSessionNeedsRebind('failed')).toBe(true);
    for (const live of ['starting', 'running', 'idle'] as const) {
      expect(psbSessionNeedsRebind(live)).toBe(false);
    }
    expect(psbSessionNeedsRebind(null)).toBe(false);
    expect(psbSessionNeedsRebind(undefined)).toBe(false);
  });

  it('终态不再阻断输入；真正阻断只剩占用 / 离线 / 未就绪', () => {
    const onlineWorkspace = {
      state: 'ready' as const,
      clientOnline: true,
      occupancy: makeWorkspace().occupancy,
      usable: true,
      unusableReason: null,
    };
    expect(
      psbSessionInputAllowed({
        session: makeSession({ status: 'stopped' }),
        workspace: onlineWorkspace,
      }),
    ).toEqual({ allowed: true, reason: null });

    expect(
      psbSessionInputAllowed({
        session: makeSession({ status: 'running' }),
        workspace: {
          ...onlineWorkspace,
          occupancy: { occupied: true, byMe: false, personId: '2', personName: '小王', occupiedAt: 1 },
        },
      }),
    ).toEqual({ allowed: false, reason: 'remoteWorkspace.error.workspaceOccupied' });
    expect(
      psbSessionInputAllowed({
        session: makeSession({ status: 'stopped' }),
        workspace: { ...onlineWorkspace, clientOnline: false },
      }),
    ).toEqual({ allowed: false, reason: 'remoteWorkspace.error.clientOffline' });
    expect(
      psbSessionInputAllowed({
        session: makeSession({ status: 'stopped' }),
        workspace: { ...onlineWorkspace, state: 'provisioning' },
      }),
    ).toEqual({ allowed: false, reason: 'remoteWorkspace.input.workspaceNotReady' });
  });
});
