import { describe, expect, it, vi } from 'vitest';

import { createGhostExecutorSlot } from '../ghostExecutorSlot';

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
