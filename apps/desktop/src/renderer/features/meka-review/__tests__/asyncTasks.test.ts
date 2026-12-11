import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMekaReviewAsyncTasks, REPO_RECONCILE_TIMEOUT_MS, REPO_SCAN_TIMEOUT_MS, TASK_TIMEOUT_MS } from '../asyncTasks';

const pending = (_requestId: string) => new Promise<string>(() => undefined);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Meka review request lifecycle', () => {
  it('allows AI analysis up to 90 seconds', () => {
    expect(TASK_TIMEOUT_MS.aiAnalyze).toBe(90_000);
  });

  it('gives approval requests time for the host decision and operation', () => {
    expect(TASK_TIMEOUT_MS.approveListAddableRepos).toBe(95_000);
    expect(TASK_TIMEOUT_MS.approveAddRepo).toBe(95_000);
    expect(TASK_TIMEOUT_MS.approveSubmit).toBe(135_000);
  });

  it.each(Object.entries(TASK_TIMEOUT_MS))('aborts %s at its request deadline even when IPC never settles', async (name, timeout) => {
    const slot = name as keyof typeof TASK_TIMEOUT_MS;
    const cancel = vi.fn(async (_requestId: string) => undefined);
    const request = vi.fn(pending);
    const task = createMekaReviewAsyncTasks(cancel);
    let signal: AbortSignal | undefined;
    const startedAt = Date.now();
    const run = task.run(slot, (context) => {
      signal = context.signal;
      return context.request(request);
    });
    expect(task.getSnapshot()[slot]).toEqual({ status: 'loading', startedAt });
    await vi.advanceTimersByTimeAsync(timeout - 1);
    expect(task.hasAnyLoading()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(signal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(request.mock.calls[0][0]);
    expect(task.getSnapshot()[slot]).toEqual({ status: 'timeout' });
    expect(task.hasAnyLoading()).toBe(false);
  });

  it('keeps scan, reconcile, and retry independent across repositories', async () => {
    expect(REPO_SCAN_TIMEOUT_MS).toBe(15_000);
    expect(REPO_RECONCILE_TIMEOUT_MS).toBe(90_000);
    const cancel = vi.fn(async (_requestId: string) => undefined);
    const task = createMekaReviewAsyncTasks(cancel);
    const scan = vi.fn(pending);
    const reconcile = vi.fn(pending);
    const scanRun = task.run('repoScan:game', ({ request }) => request(scan));
    const reconcileRun = task.run('repoReconcile:tools', ({ request }) => request(reconcile));
    await vi.advanceTimersByTimeAsync(REPO_SCAN_TIMEOUT_MS - 1);
    expect(task.getSnapshot()['repoScan:game']?.status).toBe('loading');
    expect(task.getSnapshot()['repoReconcile:tools']?.status).toBe('loading');
    await vi.advanceTimersByTimeAsync(1);
    await scanRun;
    expect(cancel).toHaveBeenCalledExactlyOnceWith(scan.mock.calls[0][0]);
    expect(task.getSnapshot()['repoScan:game']?.status).toBe('timeout');
    expect(task.hasAnyLoading()).toBe(true);
    const retryStartedAt = Date.now();
    const retry = task.run('repoScan:game', ({ request }) => request(async () => 'ready'));
    expect(task.getSnapshot()['repoScan:game']).toEqual({ status: 'loading', startedAt: retryStartedAt, previousFailure: { status: 'timeout' } });
    await retry;
    expect(task.getSnapshot()['repoScan:game']).toEqual({ status: 'success' });
    await vi.advanceTimersByTimeAsync(REPO_RECONCILE_TIMEOUT_MS - REPO_SCAN_TIMEOUT_MS - 1);
    expect(task.getSnapshot()['repoReconcile:tools']?.status).toBe('loading');
    await vi.advanceTimersByTimeAsync(1);
    await reconcileRun;
    expect(task.getSnapshot()['repoReconcile:tools']?.status).toBe('timeout');
    expect(cancel).toHaveBeenLastCalledWith(reconcile.mock.calls[0][0]);
    expect(task.hasAnyLoading()).toBe(false);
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
    const scan = vi.fn(pending);
    const active = [
      task.run('fileDiff', ({ request }) => request(diff)),
      task.run('reviewers', ({ request }) => request(reviewers)),
      task.run('repoScan:closing', ({ request }) => request(scan)),
    ];
    task.cancelAll();
    await Promise.all(active);
    expect(cancel.mock.calls.flat()).toEqual([oldRequest.mock.calls[0][0], reviewers.mock.calls[0][0], diff.mock.calls[0][0], scan.mock.calls[0][0]]);
    expect(Object.values(task.getSnapshot()).every((state) => state?.status === 'idle' && !('startedAt' in state))).toBe(true);
    expect(task.hasAnyLoading()).toBe(false);
  });
});
