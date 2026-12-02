import { describe, expect, it, vi } from 'vitest';

import { createGhostExecutorSlot } from '../ghostExecutorSlot';
import {
  MekaSubmitApproval, bindMekaExecutorDispatch, runMekaApprovedExecutor, takeMekaExecutorConfirmation,
} from '../mekaSubmitApproval';

/**
 * 测试价值
 * - 生产入口与可观察结果：`executor-request` 的授权面——只有调用方 manifest 声明过的
 *   (目标, 工具) 才能被执行；自调用、未声明、目标不可用、深度 2 全部拒绝。
 * - Bug／规则依据：插件→插件代调是插件基座新增能力，授权必须窄到"声明过的目标工具"，
 *   否则任何插件都能借执行器越权写别人的东西（`submit-flow-v3-plan.md` §P3）。
 * - 现有覆盖缺口：此前没有执行器调用这一层。
 * - 最小失败输入：未声明目标 / 目标停用 / 自调用 / 目标再发起调用。
 * - tier:unit。
 */
describe('ghostExecutorSlot', () => {
  const requested = (target: string, tool: string) => ({
    type: 'executor-request',
    ghostId: target,
    tool,
    args: { file: 'a.cs' },
  });

  function fixture(overrides: {
    declared?: Array<{ ghostId: string; tools: string[] }>;
    available?: (ghostId: string) => boolean;
  } = {}) {
    const run = vi.fn(async () => ({ ok: true, result: { submitted: true } }));
    const slot = createGhostExecutorSlot({
      declared: () => overrides.declared ?? [{ ghostId: 'meka-p4', tools: ['p4_submit'] }],
      available: overrides.available ?? ((ghostId) => ghostId === 'meka-p4'),
      run,
    });
    return { slot, run };
  }

  it('runs only declared target tools through the injected full chain', async () => {
    const { slot, run } = fixture();
    const result = await slot.handle('meka-submit', requested('meka-p4', 'p4_submit'), { sessionId: 's1' });
    expect(result).toEqual({ ok: true, result: { submitted: true } });
    expect(run).toHaveBeenCalledWith(
      'meka-submit',
      { ghostId: 'meka-p4', tool: 'p4_submit', args: { file: 'a.cs' } },
      { sessionId: 's1' },
    );
  });

  it('refuses undeclared tools, self-calls, unavailable targets and bad payloads', async () => {
    const { slot, run } = fixture();
    expect((await slot.handle('meka-submit', requested('meka-p4', 'p4_delete'))).errorCode).toBe(
      'PERMISSION_DENIED',
    );
    expect((await slot.handle('meka-submit', requested('meka-submit', 'p4_submit'))).errorCode).toBe(
      'PERMISSION_DENIED',
    );
    expect((await slot.handle('meka-submit', requested('other-plugin', 'p4_submit'))).errorCode).toBe(
      'PERMISSION_DENIED',
    );
    expect((await slot.handle('meka-submit', { type: 'executor-request', ghostId: '../x', tool: 'a' })).errorCode).toBe(
      'INVALID_PARAMS',
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses a disabled target and a second-level call', async () => {
    const { slot, run } = fixture({ available: () => false });
    expect((await slot.handle('meka-submit', requested('meka-p4', 'p4_submit'))).errorCode).toBe(
      'TARGET_UNAVAILABLE',
    );

    let release: (value: Record<string, unknown>) => void = () => undefined;
    const slowRun = vi.fn(
      () => new Promise<Record<string, unknown>>((resolve) => {
        release = resolve;
      }),
    );
    const nested = createGhostExecutorSlot({
      declared: () => [{ ghostId: 'meka-p4', tools: ['p4_submit'] }],
      available: () => true,
      run: slowRun,
    });
    const first = nested.handle('meka-submit', requested('meka-p4', 'p4_submit'));
    // 目标插件正在跑：它再发起执行器调用会被深度锁拒绝。
    expect((await nested.handle('meka-p4', requested('meka-submit', 'submit'))).errorCode).toBe(
      'DEPTH_EXCEEDED',
    );
    release({ ok: true });
    expect((await first).ok).toBe(true);
  });
});

describe('Meka submit batch (unit): an approved card grants exactly the planned writes', () => {
  const mekaRunId = 'run-batch-00000001';
  const mekaCaller = '_root__meka-submit';
  const mekaPlan = [
    { targetId: 't1', ghostId: 'meka-p4', tool: 'p4_submit', args: { mode: 'review', files: ['//depot/game.cs'] } },
    { targetId: 't2', ghostId: 'mcpr-project-manager', tool: 'call_tool',
      args: { name: 'git_submit', args: { instanceId: 'project-1', paths: ['src/main.ts'], type: 'fix' } } },
  ];

  function mekaFixture(mekaSourceEligible = (_ghostId: string) => true) {
    let now = 10_000;
    let current = true;
    const confirm = vi.fn(async () => true);
    const service = new MekaSubmitApproval({
      resolveTarget: (id) => ({ instanceId: '_root__' + id, receipt: 'verified-' + id }),
      mekaSourceEligible,
      confirm,
      now: () => now,
    });
    const action = (actionId = 'm48a3089f:cx') => service.noteMekaAction({
      callId: 'card-1', actionId, runId: mekaRunId, ghostId: mekaCaller,
      sessionId: 'session-1', isCurrent: () => current,
    });
    const approve = (overrides = {}) => service.approve(mekaCaller, {
      callId: 'card-1', runId: mekaRunId, revision: 'exact-plan', summary: 'Selected repositories', entries: mekaPlan,
      ...overrides,
    }, () => current);
    const noConfirm = vi.fn(async () => false);
    const result = vi.fn(async (ghostId: string): Promise<Record<string, unknown>> => ghostId === 'meka-p4'
      ? { ok: true, result: { status: 'submitted', reviewId: 4, reviewUrl: 'https://review.test/4' } }
      : { ok: true, result: { operation: 'git_submit', result: {
        status: 'submitted', mergeRequest: { url: 'https://git.test/mr/1' },
      } } });
    let count = 0;
    const slot = createGhostExecutorSlot({
      mekaBatch: service, declared: () => mekaPlan.map(entry => ({ ghostId: entry.ghostId, tools: [entry.tool] })),
      available: () => true,
      run: async (_caller, request, context) => {
        const callId = 'write-' + (++count);
        const instance = '_root__' + request.ghostId;
        const invoke = async () => {
          if (!bindMekaExecutorDispatch(callId, instance, context.sessionId, request.tool, request.args, () => true)) return { ok: false };
          const decision = takeMekaExecutorConfirmation(instance, callId);
          if (!(decision ?? await noConfirm())) return { ok: false, errorCode: 'DECLINED' };
          expect(takeMekaExecutorConfirmation(instance, callId)).toBe(false);
          return result(request.ghostId);
        };
        return context.mekaBinding ? runMekaApprovedExecutor(context.mekaBinding, invoke) : invoke();
      },
    });
    const execute = (approvalId: unknown, index: number, overrides = {}) => slot.handle(mekaCaller, {
      type: 'executor-request', ...mekaPlan[index], callId: 'card-1', approvalId, ...overrides,
    });
    return { action, approve, confirm, execute, noConfirm, result, service, invalidate: () => { current = false; },
      expire: () => { now += 16 * 60_000; } };
  }

  it('shows the exact plan once, dispatches both targets in order and rejects replay', async () => {
    const meka = mekaFixture();
    meka.action();
    const approved = await meka.approve();
    expect(approved.ok).toBe(true);
    expect(meka.confirm).toHaveBeenCalledOnce();
    expect(meka.confirm).toHaveBeenCalledWith(mekaCaller, expect.stringMatching(/\/\/depot\/game\.cs[\s\S]+project-1[\s\S]+src\/main\.ts/));
    expect((await meka.execute(approved.approvalId, 0)).ok).toBe(true);
    expect((await meka.execute(approved.approvalId, 1)).ok).toBe(true);
    expect(await meka.execute(approved.approvalId, 0)).toMatchObject({ ok: false });
    expect(meka.result.mock.calls).toEqual([['meka-p4'], ['mcpr-project-manager']]);
    expect(meka.noConfirm).not.toHaveBeenCalled();
  });

  it('allows a direct approve through native confirmation, without a recorded card click', async () => {
    const meka = mekaFixture();
    expect((await meka.approve()).ok).toBe(true);
    expect(meka.confirm).toHaveBeenCalledOnce();
    expect(meka.result).not.toHaveBeenCalled();

    const meka2 = mekaFixture();
    meka2.confirm.mockResolvedValueOnce(false);
    expect(await meka2.approve()).toMatchObject({ ok: false, errorCode: 'MEKA_BATCH_NOT_CONFIRMED' });
    expect((await meka2.execute('forged', 0)).ok).toBe(false);
    expect(await meka2.execute(undefined, 0, { targetId: undefined, confirmed: true }))
      .toMatchObject({ ok: false, errorCode: 'DECLINED' });
    expect(meka2.noConfirm).toHaveBeenCalledOnce();
    expect(meka2.result).not.toHaveBeenCalled();
  });

  it('distinguishes an explicitly ineligible source from an enabled local source', async () => {
    const mekaDevInstance = '_root__meka-dev-meka-submit-fixture';
    const meka = mekaFixture((instanceId) => instanceId === mekaCaller);
    const mekaPayload = {
      callId: 'card-1', runId: mekaRunId, revision: 'exact-plan', summary: 'Selected repositories', entries: mekaPlan,
    };
    expect(await meka.service.approve(mekaDevInstance, mekaPayload, () => true))
      .toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
    expect(await meka.approve()).toMatchObject({ ok: true });
    expect(meka.confirm).toHaveBeenCalledOnce();
    expect(meka.result).not.toHaveBeenCalled();
  });

  it('does not approve a revisioned gesture with an unrelated plan revision or another run', async () => {
    const meka = mekaFixture();
    const mekaRevision = '0123456789abcdef';
    meka.action('m48a3089f:cx:' + mekaRevision);
    expect((await meka.approve()).ok).toBe(false);
    expect((await meka.approve({ revision: mekaRevision, runId: 'run-other-00000001' })).ok).toBe(false);
    expect(meka.confirm).not.toHaveBeenCalled();
    const approval = meka.approve({ revision: mekaRevision });
    expect((await meka.approve({ revision: mekaRevision })).ok).toBe(false);
    expect((await approval).ok).toBe(true);
    expect(meka.confirm).toHaveBeenCalledOnce();
  });

  it.each(['changed args', 'out of order', 'stale owner', 'expiry'])('rejects %s before dispatch', async (reason) => {
    const meka = mekaFixture();
    meka.action();
    const { approvalId } = await meka.approve();
    if (reason === 'stale owner') meka.invalidate();
    if (reason === 'expiry') meka.expire();
    const overrides = reason === 'changed args' ? { args: { mode: 'review', files: ['//depot/other.cs'] } } : {};
    expect((await meka.execute(approvalId, reason === 'out of order' ? 1 : 0, overrides)).ok).toBe(false);
    expect(meka.result).not.toHaveBeenCalled();
  });

  it('does not dispatch a different nested Git path or revive the batch with the original path', async () => {
    const meka = mekaFixture();
    meka.action();
    const { approvalId } = await meka.approve();
    expect((await meka.execute(approvalId, 0)).ok).toBe(true);
    const git = mekaPlan[1].args;
    expect(await meka.execute(approvalId, 1, {
      args: { ...git, args: { ...git.args, paths: ['src/different.ts'] } },
    })).toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
    expect((await meka.execute(approvalId, 1)).ok).toBe(false);
    expect(meka.result.mock.calls).toEqual([['meka-p4']]);
  });

  it('stops on an unknown write outcome and rejects broad refresh before confirmation', async () => {
    const meka = mekaFixture();
    meka.action();
    expect(await meka.approve({ entries: [{ ...mekaPlan[1], args: {
      name: 'git_submit', args: { instanceId: 'project-1', paths: ['submodule'], refreshSubmodules: true },
    } }] })).toMatchObject({ ok: false, errorCode: 'MEKA_BATCH_TARGET_UNSUPPORTED' });
    expect(meka.confirm).not.toHaveBeenCalled();
    const { approvalId } = await meka.approve();
    meka.result.mockResolvedValueOnce({ ok: false, errorCode: 'TIMEOUT' });
    expect(await meka.execute(approvalId, 0)).toMatchObject({ ok: false, errorCode: 'TIMEOUT' });
    expect((await meka.execute(approvalId, 1)).ok).toBe(false);
    expect(meka.result).toHaveBeenCalledOnce();
  });

  it('rejects executor args that the confirmation plan does not display', async () => {
    const meka = mekaFixture();
    meka.action();
    expect(await meka.approve({ entries: [{
      ...mekaPlan[0], args: { ...mekaPlan[0].args, reviewers: ['someone@xd.com'] },
    }] })).toMatchObject({ ok: false, errorCode: 'MEKA_BATCH_TARGET_UNSUPPORTED' });
    expect(await meka.approve({ entries: [{
      ...mekaPlan[1],
      args: { name: 'git_submit', args: { ...mekaPlan[1].args.args, draftOnPendingDependencies: false } },
    }] })).toMatchObject({ ok: false, errorCode: 'MEKA_BATCH_TARGET_UNSUPPORTED' });
    expect(meka.confirm).not.toHaveBeenCalled();
    expect(meka.result).not.toHaveBeenCalled();
  });

  it('shows the commit message in the plan it will execute', async () => {
    const meka = mekaFixture();
    meka.action();
    const message = 'SAGA-30 技能编辑器音频分组';
    expect((await meka.approve({ entries: [{
      ...mekaPlan[0], args: { ...mekaPlan[0].args, message },
    }] })).ok).toBe(true);
    expect(meka.confirm).toHaveBeenCalledWith(mekaCaller, expect.stringContaining(message));
  });
});
