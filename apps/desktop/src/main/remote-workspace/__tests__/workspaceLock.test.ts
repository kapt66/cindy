import { describe, expect, it } from 'vitest';

import {
  psbIpcCodeForFailure,
  type PsbRemoteWorkspace,
  type PsbSessionStatusResult,
} from '../../../shared/psb-remote-workspace';
import { PsbClientError } from '../psbClient';
import {
  PSB_WORKSPACE_LOCK_TTL_MS,
  createPsbWorkspaceLock,
  psbWorkspaceLockFailure,
  psbWorkspaceLockFailureError,
} from '../workspaceLock';

const WORKSPACE_ID = 'ws-saga2';

function workspaceRow(overrides: Partial<PsbRemoteWorkspace> = {}): PsbRemoteWorkspace {
  return {
    id: WORKSPACE_ID,
    title: 'saga2_project',
    note: '',
    clientId: 'client-pack',
    clientName: '打包机',
    clientOnline: true,
    clientPlatform: 'win32',
    state: 'ready',
    templateKey: 'saga2',
    templateTitle: 'Saga2',
    directoryName: 'saga2_project-2',
    clientPath: 'D:\\psb\\saga2_project-2',
    occupancy: { occupied: false, byMe: false, personId: null, personName: '', occupiedAt: null },
    usable: true,
    unusableReason: null,
    sessionCount: 0,
    webUrl: null,
    sessionsWebUrl: null,
    ...overrides,
  };
}

function occupiedByMe(): PsbRemoteWorkspace {
  return workspaceRow({
    occupancy: { occupied: true, byMe: true, personId: '7', personName: '我', occupiedAt: 1 },
  });
}

function occupiedByOther(name = '张三'): PsbRemoteWorkspace {
  return workspaceRow({
    occupancy: { occupied: true, byMe: false, personId: '9', personName: name, occupiedAt: 2 },
  });
}

interface HarnessOptions {
  workspaces?: () => Promise<PsbRemoteWorkspace[]>;
  occupy?: (workspaceId: string) => Promise<PsbRemoteWorkspace>;
  /** 发送前闸门读会话行（缺省 = 会话属于 `WORKSPACE_ID`，工作区按 `workspaces` 或默认空闲行）。 */
  session?: NonNullable<Parameters<typeof createPsbWorkspaceLock>[0]['readSession']>;
  now?: () => number;
}

function sessionStatus(
  psbSessionId: string,
  workspace: PsbRemoteWorkspace,
): PsbSessionStatusResult {
  return {
    session: {
      id: psbSessionId,
      workspaceId: workspace.id,
      clientId: 'client-pack',
      title: '用户任务',
      agentKind: 'pi',
      status: 'running',
      statusMessage: null,
      createdAt: '2026-11-26T01:00:00.000Z',
      updatedAt: '2026-11-26T01:00:00.000Z',
      createdBy: { personId: '7', personName: '我', source: 'cindy' },
      webUrl: null,
    },
    workspace,
  };
}

function createHarness(options: HarnessOptions = {}) {
  const counts = { list: 0, occupy: 0, session: 0 };
  let clock = 0;
  const lock = createPsbWorkspaceLock(
    {
      listWorkspaces: async () => {
        counts.list += 1;
        return options.workspaces ? options.workspaces() : [workspaceRow()];
      },
      occupyWorkspace: async (workspaceId) => {
        counts.occupy += 1;
        return {
          workspace: options.occupy ? await options.occupy(workspaceId) : occupiedByMe(),
          vcs: null,
        };
      },
      readSession: async (psbSessionId) => {
        counts.session += 1;
        if (options.session) return options.session(psbSessionId);
        return sessionStatus(psbSessionId, workspaceRow());
      },
    },
    { now: options.now ?? (() => clock) },
  );
  return {
    lock,
    counts,
    advance(ms: number) {
      clock += ms;
    },
  };
}

function psbFailure(code: string, message: string | null = null): PsbClientError {
  return new PsbClientError({ code, messageKey: 'remoteWorkspace.error.unknown', message }, null);
}

describe('占用闸门：状态机', () => {
  it('未被占用（缺省）→ occupy-required，且**不发任何占用请求**（占用必须由用户确认）', async () => {
    const harness = createHarness();

    expect(await harness.lock.ensure(WORKSPACE_ID)).toEqual({ ok: false, reason: 'occupy-required' });
    expect(harness.counts).toEqual({ list: 1, occupy: 0, session: 0 });
    expect(await harness.lock.ensure(WORKSPACE_ID)).toEqual({ ok: false, reason: 'occupy-required' });
    expect(harness.counts).toEqual({ list: 2, occupy: 0, session: 0 });
  });

  it('显式 allowAutoOccupy（用户已确认的占用 / 选择流程）→ 占用一次后放行；乐观有效期内不再请求', async () => {
    const harness = createHarness();

    expect(await harness.lock.ensure(WORKSPACE_ID, { allowAutoOccupy: true })).toEqual({
      ok: true,
    });
    expect(harness.counts).toEqual({ list: 1, occupy: 1, session: 0 });

    expect(await harness.lock.ensure(WORKSPACE_ID)).toEqual({ ok: true });
    expect(harness.counts).toEqual({ list: 1, occupy: 1, session: 0 });

    harness.advance(PSB_WORKSPACE_LOCK_TTL_MS + 1);
    expect(await harness.lock.ensure(WORKSPACE_ID, { allowAutoOccupy: true })).toEqual({
      ok: true,
    });
    expect(harness.counts.list).toBe(2);
  });

  it('已由自己占用 → 放行，且不再调用 occupy', async () => {
    const harness = createHarness({ workspaces: async () => [occupiedByMe()] });

    expect(await harness.lock.ensure(WORKSPACE_ID)).toEqual({ ok: true });
    expect(harness.counts).toEqual({ list: 1, occupy: 0, session: 0 });
  });

  it('被他人占用 → occupied-by-other + 占用人名，且不尝试占用', async () => {
    const harness = createHarness({ workspaces: async () => [occupiedByOther('李四')] });

    expect(await harness.lock.ensure(WORKSPACE_ID)).toEqual({
      ok: false,
      reason: 'occupied-by-other',
      personName: '李四',
    });
    expect(harness.counts.occupy).toBe(0);
  });

  it('客户端离线 / 工作区未就绪 / 工作区不可见 → 各自的 reason（不尝试占用）', async () => {
    const offline = createHarness({ workspaces: async () => [workspaceRow({ clientOnline: false })] });
    expect(await offline.lock.ensure(WORKSPACE_ID)).toEqual({ ok: false, reason: 'offline' });
    expect(offline.counts.occupy).toBe(0);

    const provisioning = createHarness({
      workspaces: async () => [workspaceRow({ state: 'provisioning' })],
    });
    expect(await provisioning.lock.ensure(WORKSPACE_ID)).toEqual({
      ok: false,
      reason: 'workspace-unavailable',
      missing: false,
      state: 'provisioning',
    });

    const gone = createHarness({ workspaces: async () => [] });
    expect(await gone.lock.ensure(WORKSPACE_ID)).toEqual({
      ok: false,
      reason: 'workspace-unavailable',
      missing: true,
      state: null,
    });
  });

  it('显式占用时被他人抢先 → 仍按 occupied-by-other 回报（人名来自 PSB 失败原文）', async () => {
    const harness = createHarness({
      occupy: async () => {
        throw psbFailure('WORKSPACE_OCCUPIED_BY_OTHER', '王五');
      },
    });

    expect(await harness.lock.ensure(WORKSPACE_ID, { allowAutoOccupy: true })).toEqual({
      ok: false,
      reason: 'occupied-by-other',
      personName: '王五',
    });
  });

  it('失败不缓存：占用被释放后，下一次显式 ensure 立刻重新占用', async () => {
    let workspaces = [occupiedByOther('张三')];
    const harness = createHarness({ workspaces: async () => workspaces });

    expect(await harness.lock.ensure(WORKSPACE_ID, { allowAutoOccupy: true })).toMatchObject({
      ok: false,
      reason: 'occupied-by-other',
    });
    workspaces = [workspaceRow()];
    expect(await harness.lock.ensure(WORKSPACE_ID, { allowAutoOccupy: true })).toEqual({
      ok: true,
    });
    expect(harness.counts.occupy).toBe(1);
  });

  it('网络失败原样抛出，不静默当成「可以写」', async () => {
    const harness = createHarness({
      workspaces: async () => {
        throw psbFailure('PSB_UNREACHABLE', '连不上 PSB');
      },
    });

    await expect(harness.lock.ensure(WORKSPACE_ID)).rejects.toMatchObject({
      failure: { code: 'PSB_UNREACHABLE' },
    });
  });

  it('PSB 的权威 usable/unusableReason 被采信（不是只看在线 + state）', async () => {
    const occupied = createHarness({
      workspaces: async () => [
        workspaceRow({
          usable: false,
          unusableReason: 'occupied-by-other',
          occupancy: {
            occupied: true,
            byMe: false,
            personId: '9',
            personName: '李四',
            occupiedAt: 2,
          },
        }),
      ],
    });
    expect(await occupied.lock.ensure(WORKSPACE_ID)).toEqual({
      ok: false,
      reason: 'occupied-by-other',
      personName: '李四',
    });

    const offline = createHarness({
      workspaces: async () => [
        workspaceRow({ usable: false, unusableReason: 'client-offline' }),
      ],
    });
    expect(await offline.lock.ensure(WORKSPACE_ID)).toEqual({ ok: false, reason: 'offline' });

    const notReady = createHarness({
      workspaces: async () => [
        workspaceRow({ usable: false, unusableReason: 'workspace-not-ready' }),
      ],
    });
    expect(await notReady.lock.ensure(WORKSPACE_ID)).toMatchObject({
      ok: false,
      reason: 'workspace-unavailable',
      missing: false,
    });
  });

  it('agent-unsupported 只否定「开新会话」：工作区级写入口（占用闸门）不被无关原因锁死', async () => {
    const harness = createHarness({
      workspaces: async () => [
        workspaceRow({ usable: false, unusableReason: 'agent-unsupported' }),
      ],
    });
    expect(await harness.lock.ensure(WORKSPACE_ID, { allowAutoOccupy: true })).toEqual({
      ok: true,
    });
    expect(harness.counts.occupy).toBe(1);
  });

  it('调用方给出新鲜快照 → 不读列表（发送路径少一次请求）', async () => {
    const harness = createHarness({ workspaces: async () => [occupiedByMe()] });

    expect(await harness.lock.ensure(WORKSPACE_ID, { snapshot: occupiedByMe() })).toEqual({
      ok: true,
    });
    expect(harness.counts).toEqual({ list: 0, occupy: 0, session: 0 });
  });

  it('释放后失效缓存：下一次 ensure 重新确认', async () => {
    const harness = createHarness();
    await harness.lock.ensure(WORKSPACE_ID, { allowAutoOccupy: true });
    expect(harness.counts.list).toBe(1);

    harness.lock.invalidate(WORKSPACE_ID);
    await harness.lock.ensure(WORKSPACE_ID, { allowAutoOccupy: true });
    expect(harness.counts.list).toBe(2);
  });
});

describe('占用闸门：发送前（按 PSB 会话）', () => {
  it('首次读一次会话行（自带工作区快照）→ 未占用时 occupy-required，不自动占用；TTL 内再发送零请求', async () => {
    const harness = createHarness();

    expect(await harness.lock.ensureForSession('psb-1')).toEqual({
      ok: false,
      reason: 'occupy-required',
    });
    expect(harness.counts).toEqual({ list: 0, occupy: 0, session: 1 });

    expect(await harness.lock.ensureForSession('psb-1')).toEqual({
      ok: false,
      reason: 'occupy-required',
    });
    expect(harness.counts).toEqual({ list: 0, occupy: 0, session: 2 });
  });

  it('会话行显示工作区已被他人占用 → occupied-by-other（人名来自快照），不尝试占用', async () => {
    const harness = createHarness({
      session: async (psbSessionId) => sessionStatus(psbSessionId, occupiedByOther('李四')),
    });

    expect(await harness.lock.ensureForSession('psb-1')).toEqual({
      ok: false,
      reason: 'occupied-by-other',
      personName: '李四',
    });
    expect(harness.counts.occupy).toBe(0);
  });

  it('会话行读不到（已被清理）→ 原样抛出，不静默放行', async () => {
    const harness = createHarness({
      session: async () => {
        throw psbFailure('NOT_FOUND', '会话不存在');
      },
    });

    await expect(harness.lock.ensureForSession('psb-1')).rejects.toMatchObject({
      failure: { code: 'NOT_FOUND' },
    });
  });
});

describe('占用闸门：发送路径的权威校验（requireAuthoritative）', () => {
  it.each([{ workspaceId: 'proj:project-1' }, { remoteProjectId: 'project-1' }])(
    'bypasses the shared-workspace lock only for authoritative project session metadata', async metadata => {
      const harness = createHarness({
        session: async id => {
          const status = sessionStatus(id, workspaceRow());
          return id === 'personal' ? { session: { ...status.session, ...metadata }, workspace: null } : status;
        },
      });
      const options = { requireAuthoritative: true, allowAutoOccupy: false };
      await expect(harness.lock.ensureForSession('personal', options)).resolves.toEqual({ ok: true });
      await expect(harness.lock.ensureForSession('shared', options)).resolves.toEqual({ ok: false, reason: 'occupy-required' });
      expect(harness.counts).toEqual({ session: 2, list: 0, occupy: 0 });
    },
  );
  it('权威路径每次都读 PSB 会话行，乐观缓存不再是放行依据', async () => {
    const harness = createHarness({
      session: async (psbSessionId) => sessionStatus(psbSessionId, occupiedByMe()),
    });

    expect(await harness.lock.ensureForSession('psb-1', { requireAuthoritative: true })).toEqual({
      ok: true,
    });
    expect(await harness.lock.ensureForSession('psb-1', { requireAuthoritative: true })).toEqual({
      ok: true,
    });
    expect(harness.counts).toEqual({ list: 0, occupy: 0, session: 2 });

    expect(await harness.lock.ensureForSession('psb-1')).toEqual({ ok: true });
    expect(harness.counts.session).toBe(2);
  });

  it('缓存过「是我的」但权威读为他人占用 → 拒绝，并清掉乐观缓存（下一条不可拿旧态放行）', async () => {
    let workspace = occupiedByMe();
    const harness = createHarness({
      session: async (psbSessionId) => sessionStatus(psbSessionId, workspace),
    });

    expect(await harness.lock.ensureForSession('psb-1')).toEqual({ ok: true });
    expect(await harness.lock.ensureForSession('psb-1')).toEqual({ ok: true });
    expect(harness.counts.session).toBe(1);

    workspace = occupiedByOther('李四');
    expect(await harness.lock.ensureForSession('psb-1', { requireAuthoritative: true })).toEqual({
      ok: false,
      reason: 'occupied-by-other',
      personName: '李四',
    });
    expect(await harness.lock.ensureForSession('psb-1')).toEqual({
      ok: false,
      reason: 'occupied-by-other',
      personName: '李四',
    });
    expect(harness.counts.session).toBe(3);
  });

  it('权威读为无人占用（被交接回空闲）→ occupy-required 且不占用；用户显式确认后才占用并放行', async () => {
    let workspace = workspaceRow();
    const harness = createHarness({
      session: async (psbSessionId) => sessionStatus(psbSessionId, workspace),
      occupy: async () => {
        workspace = occupiedByMe();
        return workspace;
      },
    });

    expect(await harness.lock.ensureForSession('psb-1', { requireAuthoritative: true })).toEqual({
      ok: false,
      reason: 'occupy-required',
    });
    expect(harness.counts).toEqual({ list: 0, occupy: 0, session: 1 });

    expect(await harness.lock.ensureForSession('psb-1', { allowAutoOccupy: true })).toEqual({
      ok: true,
    });
    expect(harness.counts).toEqual({ list: 0, occupy: 1, session: 2 });

    expect(await harness.lock.ensureForSession('psb-1', { requireAuthoritative: true })).toEqual({
      ok: true,
    });
    expect(harness.counts).toEqual({ list: 0, occupy: 1, session: 3 });
  });

  it('权威读失败（网络 / 鉴权）→ 抛出，不 fail-open、也不留成功缓存', async () => {
    const harness = createHarness({
      session: async () => {
        throw psbFailure('PSB_UNREACHABLE', '连不上 PSB');
      },
    });

    await expect(
      harness.lock.ensureForSession('psb-1', { requireAuthoritative: true }),
    ).rejects.toMatchObject({ failure: { code: 'PSB_UNREACHABLE' } });
    await expect(
      harness.lock.ensureForSession('psb-1', { requireAuthoritative: true }),
    ).rejects.toMatchObject({ failure: { code: 'PSB_UNREACHABLE' } });
    expect(harness.counts).toEqual({ list: 0, occupy: 0, session: 2 });
  });
});

describe('占用闸门：失败 → PSB_* 文案码', () => {
  it('工作区空闲且不允许自动占用 → PSB_WORKSPACE_NOT_OCCUPIED（带「需要先占用」文案键）', () => {
    const failure = psbWorkspaceLockFailureError({ ok: false, reason: 'occupy-required' }).failure;

    expect(failure).toMatchObject({
      code: 'WORKSPACE_NOT_OCCUPIED',
      messageKey: 'remoteWorkspace.error.occupyRequired',
      message: null,
    });
    expect(psbIpcCodeForFailure(failure)).toBe('PSB_WORKSPACE_NOT_OCCUPIED');
  });

  it('三种可行动失败各自映射到不同的 IPC 码（下一步不同，不能糊成一个）', () => {
    expect(
      psbIpcCodeForFailure(
        psbWorkspaceLockFailureError({
          ok: false,
          reason: 'occupied-by-other',
          personName: '张三',
        }).failure,
      ),
    ).toBe('PSB_WORKSPACE_OCCUPIED_BY_OTHER');
    expect(
      psbIpcCodeForFailure(psbWorkspaceLockFailureError({ ok: false, reason: 'offline' }).failure),
    ).toBe('PSB_CLIENT_OFFLINE');
    expect(
      psbIpcCodeForFailure(
        psbWorkspaceLockFailureError({
          ok: false,
          reason: 'workspace-unavailable',
          missing: false,
          state: 'provisioning',
        }).failure,
      ),
    ).toBe('PSB_WORKSPACE_NOT_READY');
    expect(
      psbIpcCodeForFailure(
        psbWorkspaceLockFailureError({
          ok: false,
          reason: 'workspace-unavailable',
          missing: true,
          state: null,
        }).failure,
      ),
    ).toBe('PSB_NOT_FOUND');
  });

  it('被他人占用的失败 message 只放占用人名（渲染层回填 {{name}}），成功结果不产生异常', () => {
    const failure = psbWorkspaceLockFailureError({
      ok: false,
      reason: 'occupied-by-other',
      personName: '张三',
    }).failure;

    expect(failure).toMatchObject({
      code: 'WORKSPACE_OCCUPIED_BY_OTHER',
      messageKey: 'remoteWorkspace.error.occupiedByOther',
      message: '张三',
    });
    expect(psbWorkspaceLockFailure({ ok: true })).toBeNull();
  });
});
