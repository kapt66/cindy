import { describe, expect, it, vi } from 'vitest';

import { createGhostExecutorSlot } from '../ghostExecutorSlot';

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
    const result = await slot.handle('caller-plugin', requested('meka-p4', 'p4_submit'), { sessionId: 's1' });
    expect(result).toEqual({ ok: true, result: { submitted: true } });
    expect(run).toHaveBeenCalledWith(
      'caller-plugin',
      { ghostId: 'meka-p4', tool: 'p4_submit', args: { file: 'a.cs' } },
      { sessionId: 's1' },
    );
  });

  it('refuses undeclared tools, self-calls, unavailable targets and bad payloads', async () => {
    const { slot, run } = fixture();
    expect((await slot.handle('caller-plugin', requested('meka-p4', 'p4_delete'))).errorCode).toBe(
      'PERMISSION_DENIED',
    );
    expect((await slot.handle('caller-plugin', requested('caller-plugin', 'p4_submit'))).errorCode).toBe(
      'PERMISSION_DENIED',
    );
    expect((await slot.handle('caller-plugin', requested('other-plugin', 'p4_submit'))).errorCode).toBe(
      'PERMISSION_DENIED',
    );
    expect((await slot.handle('caller-plugin', { type: 'executor-request', ghostId: '../x', tool: 'a' })).errorCode).toBe(
      'INVALID_PARAMS',
    );
    expect(await slot.handle('caller-plugin', { ...requested('meka-p4', 'p4_submit'), approvalId: 'expired' }))
      .toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses a disabled target and a second-level call', async () => {
    const { slot } = fixture({ available: () => false });
    expect((await slot.handle('caller-plugin', requested('meka-p4', 'p4_submit'))).errorCode).toBe(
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
    const first = nested.handle('caller-plugin', requested('meka-p4', 'p4_submit'));
    // 目标插件正在跑：它再发起执行器调用会被深度锁拒绝。
    expect((await nested.handle('meka-p4', requested('caller-plugin', 'submit'))).errorCode).toBe(
      'DEPTH_EXCEEDED',
    );
    release({ ok: true });
    expect((await first).ok).toBe(true);
  });
});
