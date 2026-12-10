import { afterEach, describe, expect, it, vi } from 'vitest';

import type { NewMakerDraftPsbTarget } from '@/state/newMakerDraft';

import type { PsbRemoteBridge } from '../../bridge';
import { resetPsbPendingReleasesForTest } from '../psbPendingReleaseLedger';
import {
  createPsbSessionGate,
  releasePsbDraftTarget,
  type PsbDraftSession,
} from '../psbDraftSession';
import { deferred } from '../../__tests__/psbTestFixtures';

const TARGET: NewMakerDraftPsbTarget = {
  workspaceId: 'ws-1',
  clientId: 'client-1',
  clientName: '打包机',
  workspaceTitle: 'saga2_project',
  directoryName: 'saga2_project',
};

function createBridge(overrides: Partial<PsbRemoteBridge>): PsbRemoteBridge {
  return {
    createSession: async () => {
      throw new Error('unused');
    },
    stopSession: async () => undefined,
    releaseWorkspace: async () => {
      throw new Error('unused');
    },
    ...overrides,
  } as unknown as PsbRemoteBridge;
}

function ensureInput(overrides: {
  bridge: PsbRemoteBridge;
  onSessionCreated?: (sessionId: string) => boolean;
  isCurrentTarget?: () => boolean;
}) {
  return {
    target: TARGET,
    agentKind: 'pi' as const,
    title: null,
    getBridge: () => overrides.bridge,
    isCurrentTarget: overrides.isCurrentTarget ?? (() => true),
    onSessionCreated: overrides.onSessionCreated ?? (() => true),
  };
}

afterEach(() => {
  vi.useRealTimers();
  resetPsbPendingReleasesForTest();
});

describe('createPsbSessionGate', () => {
  it('opens a personal project session without workspace creation, occupancy or release calls', async () => {
    const createSession = vi.fn();
    const stopSession = vi.fn().mockResolvedValue(undefined);
    const releaseWorkspace = vi.fn();
    const bridge = createBridge({ createSession, stopSession, releaseWorkspace });
    const target = { ...TARGET, workspaceId: 'proj:personal-git' };
    const createProjectAgentSession = vi.fn().mockResolvedValue({ session: { id: 'psb-1' } });
    const result = await createPsbSessionGate().ensure({
      ...ensureInput({ bridge }), target, projectBridge: { createProjectAgentSession },
    });
    expect(result).toEqual({
      ok: true, session: { sessionId: 'psb-1', remoteHostId: 'psb:psb-1', workingDir: '/psb-project/personal-git' },
    });
    expect(createProjectAgentSession).toHaveBeenCalledWith('personal-git', expect.objectContaining({ agentKind: 'pi' }));
    expect(createSession).not.toHaveBeenCalled();
    releasePsbDraftTarget({ ...target, sessionId: 'psb-1' }, { getBridge: () => bridge });
    expect(stopSession).toHaveBeenCalledWith({ sessionId: 'psb-1' });
    expect(releaseWorkspace).not.toHaveBeenCalled();
  });

  it('并发 ensure 共享同一次 createSession（双击不会建出两条 PSB 会话）', async () => {
    const pending = deferred<{ session: PsbDraftSession }>();
    const createSession = vi.fn(() => pending.promise);
    const bridge = createBridge({ createSession: createSession as never });
    const gate = createPsbSessionGate();
    const input = ensureInput({ bridge });
    const first = gate.ensure(input);
    const second = gate.ensure(input);
    pending.resolve({ session: { id: 'psb-1' } as never });
    const [a, b] = await Promise.all([first, second]);
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
  });

  it('reset() 之后旧请求的 finally 不会清掉新请求的在途句柄', async () => {
    const firstPending = deferred<{ session: PsbDraftSession }>();
    const secondPending = deferred<{ session: PsbDraftSession }>();
    let call = 0;
    const createSession = vi.fn(() => {
      call += 1;
      return call === 1 ? firstPending.promise : secondPending.promise;
    });
    const bridge = createBridge({ createSession: createSession as never });
    const gate = createPsbSessionGate();
    const input = ensureInput({ bridge });

    const stale = gate.ensure(input);
    gate.reset();
    const fresh = gate.ensure(input);
    const concurrent = gate.ensure(input);
    firstPending.reject(new Error('stale request failed'));
    await expect(stale).resolves.toMatchObject({ ok: false });

    expect(createSession).toHaveBeenCalledTimes(2);
    secondPending.resolve({ session: { id: 'psb-2' } as never });
    const [f, c] = await Promise.all([fresh, concurrent]);
    expect(f.ok).toBe(true);
    expect(c.ok).toBe(true);
  });

  it('回调拒绝采纳时停掉孤儿会话，并保留去重键让重试拿回同一条（不再建第二条）', async () => {
    const createSession = vi.fn(async () => ({ session: { id: 'psb-1' } }));
    const stopSession = vi.fn(async () => undefined);
    const bridge = createBridge({
      createSession: createSession as never,
      stopSession: stopSession as never,
    });
    const gate = createPsbSessionGate();
    const rejected = await gate.ensure(
      ensureInput({ bridge, onSessionCreated: () => false }),
    );
    expect(rejected).toEqual({ ok: false, reason: 'stale' });
    await vi.waitFor(() => expect(stopSession).toHaveBeenCalledWith({ sessionId: 'psb-1' }));

    const adopted = await gate.ensure(ensureInput({ bridge }));
    expect(adopted.ok).toBe(true);
    expect(createSession).toHaveBeenCalledTimes(2);
    const firstRequest = (createSession.mock.calls[0] as unknown[])[0] as {
      clientRequestId: string;
    };
    const secondRequest = (createSession.mock.calls[1] as unknown[])[0] as {
      clientRequestId: string;
    };
    expect(secondRequest.clientRequestId).toBe(firstRequest.clientRequestId);
  });

  it('目标在等待期间被换掉：停掉刚建出的会话，去重键保留给重试', async () => {
    const createSession = vi.fn(async () => ({ session: { id: 'psb-9' } }));
    const stopSession = vi.fn(async () => undefined);
    const bridge = createBridge({
      createSession: createSession as never,
      stopSession: stopSession as never,
    });
    const gate = createPsbSessionGate();
    const result = await gate.ensure(
      ensureInput({ bridge, isCurrentTarget: () => false }),
    );
    expect(result).toEqual({ ok: false, reason: 'stale' });
    await vi.waitFor(() => expect(stopSession).toHaveBeenCalledWith({ sessionId: 'psb-9' }));
  });

  it('已建出会话的目标直接复用，不再请求 PSB', async () => {
    const createSession = vi.fn();
    const bridge = createBridge({ createSession: createSession as never });
    const gate = createPsbSessionGate();
    const input = ensureInput({ bridge });
    const result = await gate.ensure({
      ...input,
      target: { ...TARGET, sessionId: 'psb-existing' },
    });
    expect(result).toMatchObject({ ok: true, session: { sessionId: 'psb-existing' } });
    expect(createSession).not.toHaveBeenCalled();
  });

  it('占用待确认：用户确认后重试同一次建会话（同一去重键）；取消则不建、不静默占用', async () => {
    const { registerPsbOccupyWorkspaceConfirmationResolver } = await import(
      '../../occupyRequired'
    );
    const occupyRequired = () =>
      new Error(
        "Error invoking remote method 'maker:remote-workspace:create-session': Error: [PSB_WORKSPACE_NOT_OCCUPIED] 空闲",
      );

    const unregisterDeclined = registerPsbOccupyWorkspaceConfirmationResolver(
      async () => ({ status: 'declined' }),
    );
    const declinedCreate = vi.fn(async () => {
      throw occupyRequired();
    });
    const declined = await createPsbSessionGate().ensure(
      ensureInput({ bridge: createBridge({ createSession: declinedCreate as never }) }),
    );
    expect(declined).toMatchObject({ ok: false, reason: 'failed' });
    expect(declinedCreate).toHaveBeenCalledOnce();
    unregisterDeclined();

    const requested: { workspaceId: string; workspaceName: string }[] = [];
    const unregisterAccepted = registerPsbOccupyWorkspaceConfirmationResolver(async (input) => {
      requested.push(input);
      return { status: 'occupied' };
    });
    const acceptedCreate = vi
      .fn()
      .mockRejectedValueOnce(occupyRequired())
      .mockResolvedValueOnce({ session: { id: 'psb-1' } });
    const accepted = await createPsbSessionGate().ensure(
      ensureInput({ bridge: createBridge({ createSession: acceptedCreate as never }) }),
    );
    expect(accepted).toMatchObject({ ok: true, session: { sessionId: 'psb-1' } });
    expect(acceptedCreate).toHaveBeenCalledTimes(2);
    const firstRequest = (acceptedCreate.mock.calls[0] as unknown[])[0] as {
      clientRequestId: string;
    };
    const secondRequest = (acceptedCreate.mock.calls[1] as unknown[])[0] as {
      clientRequestId: string;
    };
    expect(secondRequest.clientRequestId).toBe(firstRequest.clientRequestId);
    expect(requested).toEqual([{ workspaceId: 'ws-1', workspaceName: 'saga2_project' }]);
    unregisterAccepted();
  });
});

describe('releasePsbDraftTarget', () => {
  it('先 stop 会话、等它落地后才 release 工作区（锁不会因并发而留下）', async () => {
    const order: string[] = [];
    const stopPending = deferred<void>();
    const bridge = createBridge({
      stopSession: (async () => {
        order.push('stop:start');
        await stopPending.promise;
        order.push('stop:done');
      }) as never,
      releaseWorkspace: (async () => {
        order.push('release');
        return { workspace: {} as never };
      }) as never,
    });
    releasePsbDraftTarget({ workspaceId: 'ws-1', sessionId: 'psb-1' }, { getBridge: () => bridge });
    await Promise.resolve();
    expect(order).toEqual(['stop:start']);
    stopPending.resolve();
    await vi.waitFor(() => expect(order).toEqual(['stop:start', 'stop:done', 'release']));
  });

  it('没有建过 PSB 会话时只释放占用', async () => {
    const order: string[] = [];
    const bridge = createBridge({
      releaseWorkspace: (async () => {
        order.push('release');
        return { workspace: {} as never };
      }) as never,
    });
    releasePsbDraftTarget({ workspaceId: 'ws-2', sessionId: null }, { getBridge: () => bridge });
    await vi.waitFor(() => expect(order).toEqual(['release']));
  });

  it('stop 超时后仍会 release（远端可能已在收尸，不能把离开也拖住）', async () => {
    vi.useFakeTimers();
    const releaseWorkspace = vi.fn(async () => ({ workspace: {} as never }));
    const bridge = createBridge({
      stopSession: (() => new Promise<void>(() => undefined)) as never,
      releaseWorkspace: releaseWorkspace as never,
    });
    releasePsbDraftTarget({ workspaceId: 'ws-3', sessionId: 'psb-3' }, { getBridge: () => bridge });
    await vi.advanceTimersByTimeAsync(3000);
    expect(releaseWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-3' });
  });

  it('release 失败不再只写日志：记进待释放账本，可被显式重试', async () => {
    const releaseWorkspace = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('远端忙'), { code: 'PSB_UNREACHABLE' }),
      )
      .mockResolvedValueOnce({ workspace: {} as never });
    const bridge = createBridge({
      stopSession: async () => undefined,
      releaseWorkspace: releaseWorkspace as never,
    });
    const { listPsbPendingReleases, retryPsbPendingReleases } = await import(
      '../psbPendingReleaseLedger'
    );
    releasePsbDraftTarget({ workspaceId: 'ws-4', sessionId: null }, { getBridge: () => bridge });
    await vi.waitFor(() => expect(listPsbPendingReleases()).toHaveLength(1));
    const [entry] = listPsbPendingReleases();
    expect(entry).toMatchObject({ workspaceId: 'ws-4', attempts: 1 });
    expect(entry?.failure.code).toBe('PSB_UNREACHABLE');

    await retryPsbPendingReleases(() => bridge);
    expect(releaseWorkspace).toHaveBeenCalledTimes(2);
    expect(listPsbPendingReleases()).toHaveLength(0);
  });
});
