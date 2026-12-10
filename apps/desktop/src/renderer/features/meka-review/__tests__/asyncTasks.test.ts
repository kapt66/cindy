import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMekaReviewAsyncTasks, REMOTE_SCAN_BUDGET_MS, TASK_TIMEOUT_MS, type TaskSlot } from '../asyncTasks';

const pending = (_requestId: string) => new Promise<string>(() => undefined);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Meka review request lifecycle', () => {
  it.each(Object.entries(TASK_TIMEOUT_MS))('aborts %s at its request deadline even when IPC never settles', async (name, timeout) => {
    const slot = name as TaskSlot;
    const cancel = vi.fn(async (_requestId: string) => undefined);
    const request = vi.fn(pending);
    const task = createMekaReviewAsyncTasks(cancel);
    let signal: AbortSignal | undefined;
    const run = task.run(slot, (context) => {
      signal = context.signal;
      return context.request(request);
    });
    expect(task.getSnapshot()[slot].status).toBe('loading');
    await vi.advanceTimersByTimeAsync(timeout - 1);
    expect(task.hasAnyLoading()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(signal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(request.mock.calls[0][0]);
    expect(task.getSnapshot()[slot].status).toBe('timeout');
    expect(task.hasAnyLoading()).toBe(false);
  });

  it('applies the overall remote scan budget across separate calls', async () => {
    const cancel = vi.fn(async (_requestId: string) => undefined);
    const task = createMekaReviewAsyncTasks(cancel);
    const first = vi.fn(async (_requestId: string) => 'scanning');
    const second = vi.fn(pending);
    const run = task.run('repos', async ({ request, delay, setPhase }) => {
      await request(first);
      setPhase('remote_vcs_poll');
      await delay(20_000);
      return request(second);
    });
    await vi.advanceTimersByTimeAsync(REMOTE_SCAN_BUDGET_MS - 1);
    expect(task.getSnapshot().repos).toEqual({ status: 'loading', phase: 'remote_vcs_poll' });
    expect(second.mock.calls[0][0]).not.toBe(first.mock.calls[0][0]);
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(cancel).toHaveBeenCalledExactlyOnceWith(second.mock.calls[0][0]);
    expect(task.getSnapshot().repos).toEqual({ status: 'timeout', phase: 'remote_vcs_poll' });
  });

  it('suppresses late responses after replacement and resets all active slots on close', async () => {
    const cancel = vi.fn(async (_requestId: string) => undefined);
    const task = createMekaReviewAsyncTasks(cancel);
    const onSuccess = vi.fn();
    let respond!: (text: string) => void;
    const oldRequest = vi.fn((_requestId: string) => new Promise<string>((resolve) => { respond = resolve; }));
    const old = task.run('jiraSearch', ({ request }) => request(oldRequest), onSuccess);
    await task.run('jiraSearch', ({ request }) => request(async () => 'new'), onSuccess);
    respond('stale');
    await old;
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('new');
    expect(cancel).toHaveBeenCalledExactlyOnceWith(oldRequest.mock.calls[0][0]);

    const diff = vi.fn(pending);
    const reviewers = vi.fn(pending);
    const active = [
      task.run('fileDiff', ({ request }) => request(diff)),
      task.run('reviewers', ({ request }) => request(reviewers)),
    ];
    task.cancelAll();
    await Promise.all(active);
    expect(cancel.mock.calls.flat()).toEqual([oldRequest.mock.calls[0][0], reviewers.mock.calls[0][0], diff.mock.calls[0][0]]);
    expect(Object.values(task.getSnapshot()).every(({ status }) => status === 'idle')).toBe(true);
    expect(task.hasAnyLoading()).toBe(false);
  });
});
