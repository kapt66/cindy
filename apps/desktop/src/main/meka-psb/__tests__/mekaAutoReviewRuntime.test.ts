import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, type MekaAutoReviewSettings } from '../../../shared/meka-automation-readiness.js';
import type { AuthState } from '../../authManager.js';
import * as confirmations from '../../mcp-integrations/mekaReviewConfirmationStore.js';
import * as client from '../mekaAutoReviewPsbClient.js';
import { getMekaAutoReviewRuntimeSnapshot, startMekaAutoReviewRuntime } from '../mekaAutoReviewRuntime.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../../logger.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../logger.js')>();
  return { ...original, createLogger: (scope: string) => scope === 'mekaAutoReviewScheduler' ? { warn } : original.createLogger(scope) };
});

const origin = 'https://psb.example.test';
const execution = { engine: 'pi', providerId: 'byok', model: 'selected-model', reasoningEffort: undefined,
  fastMode: undefined, agentDeviceId: null } as const;
const json = (data: unknown) => Response.json({ data });
const ok = () => new Response(null, { status: 204 });
const unavailable = (code: string, message: string) => Response.json({ error: { code, message } }, { status: 500 });

function fixture(enabled = true) {
  let settings = { ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, enabled };
  let generation = 1;
  let blocked = false;
  const listeners = { scope: new Set<() => void>(), settings: new Set<() => void>(), routes: new Set<() => void>() };
  const subscribe = (key: keyof typeof listeners) => (listener: () => void) => {
    listeners[key].add(listener);
    return () => { listeners[key].delete(listener); };
  };
  const notify = (key: keyof typeof listeners) => { for (const listener of listeners[key]) listener(); };
  const fetch = vi.fn<typeof globalThis.fetch>(async () => json([]));
  const setActiveSlots = vi.fn();
  const resolve = vi.fn(async (_settings: MekaAutoReviewSettings, _signal: AbortSignal) => execution);
  const getAuthState = vi.fn(() => ({
    mode: 'cloud', isAuthenticated: true, dataOwnerId: `owner-${generation}`, ownerGeneration: generation,
    deviceId: 'device-1', user: { id: `member-${generation}`, orgSlug: 'org', membershipKind: 'org' },
  }) as AuthState);
  const readiness = {
    readSettings: () => settings,
    getStatusSnapshot: () => ({ settings: { ...settings, preferredEngine: 'pi' as const }, lastReportedAt: 9,
      lastSyncOk: false, lastError: 'network' as const, lastErrorDetail: 'EAI_AGAIN', availableEngines: ['pi'] }),
    setActiveSlots,
    subscribeSettingsChange: subscribe('settings'),
  };
  function start() {
    return startMekaAutoReviewRuntime({
      psbAccess: { getAuthState, getPsbOrigin: () => origin, isOwnerTransitioning: () => blocked,
        tokens: { getToken: async () => 'test-bearer', invalidate: () => {} }, fetch },
      readiness,
      maker: { createSession: async () => { throw new Error('Unexpected session start'); }, closeSession: vi.fn() },
      onSilentStopSettled: () => () => {},
      isScopeBlocked: () => blocked,
      subscribeScopeChange: subscribe('scope'), subscribeRouteChanges: subscribe('routes'), resolveAutoReviewExecution: resolve,
    });
  }
  return { start, fetch, resolve, getAuthState, setActiveSlots, listeners,
    patch(patch: Partial<MekaAutoReviewSettings>) { settings = { ...settings, ...patch }; notify('settings'); },
    setBlocked(next: boolean) { blocked = next; notify('scope'); },
    switchAccount() { generation++; notify('scope'); },
    refreshRoute() { notify('routes'); },
  };
}

beforeEach(() => { vi.useFakeTimers(); warn.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.clearAllTimers(); vi.useRealTimers(); });

it('waits for opt-in, account authority and an admitted route before polling', async () => {
  const f = fixture(false);
  const runtime = f.start();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.resolve).not.toHaveBeenCalled();
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ enabled: false, running: false, reason: 'disabled',
    schedulerState: 'disabled', lastPollAt: null, lastSchedulerError: null });
  f.setBlocked(true);
  f.getAuthState.mockClear();
  f.patch({ enabled: true });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.getAuthState).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
  f.resolve.mockRejectedValueOnce(new Error('Selected provider unavailable'));
  f.setBlocked(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ reason: 'route_unavailable', ready: false });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.fetch).toHaveBeenCalledTimes(1);
  expect(getMekaAutoReviewRuntimeSnapshot()).toEqual({ enabled: true, ready: true, running: true, reason: null,
    preferredEngine: 'pi', modelLabel: 'selected-model', activeSlots: 0, maxConcurrency: 2,
    schedulerState: 'idle', lastPollAt: Date.now(), lastSchedulerError: null,
    lastReportedAt: 9, lastSyncOk: false, lastError: 'network', lastErrorDetail: 'EAI_AGAIN' });
  await runtime.stop();
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ running: false, reason: 'stopped' });
});

it('logs the first claimable failure and changed reasons while identical warnings are throttled', async ({ onTestFinished }) => {
  const f = fixture();
  f.fetch.mockImplementation(async () => unavailable('QUEUE_FAILED', 'Queue database unavailable for test-bearer'));
  const runtime = f.start();
  onTestFinished(() => runtime.stop());
  await vi.advanceTimersByTimeAsync(0);
  const firstError = 'PSB automation request failed · HTTP 500 · QUEUE_FAILED · Queue database unavailable for [redacted]';
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'error', activeSlots: 0, maxConcurrency: 2,
    lastPollAt: Date.now(), lastSchedulerError: firstError });
  expect(warn).toHaveBeenCalledExactlyOnceWith(`Could not scan automatic review runs · ${firstError}`);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(getMekaAutoReviewRuntimeSnapshot().lastPollAt).toBe(Date.now());
  expect(warn).toHaveBeenCalledTimes(1);

  f.fetch.mockResolvedValueOnce(unavailable('QUEUE_TIMEOUT', 'Queue timed out'));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(warn).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('HTTP 500 · QUEUE_TIMEOUT · Queue timed out'));
  expect(getMekaAutoReviewRuntimeSnapshot().lastSchedulerError).toContain('QUEUE_TIMEOUT');

  f.fetch.mockResolvedValueOnce(json([]));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'idle', lastPollAt: Date.now(), lastSchedulerError: null });
});

it('exposes claim failures and clears the error on the next successful poll', async ({ onTestFinished }) => {
  const f = fixture();
  f.fetch.mockResolvedValueOnce(json([{ runId: 'run-review', step: 'review', revision: 1 }]))
    .mockResolvedValueOnce(unavailable('CLAIM_FAILED', 'Lease store unavailable'));
  const runtime = f.start();
  onTestFinished(() => runtime.stop());
  await vi.advanceTimersByTimeAsync(0);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'error', activeSlots: 0,
    lastSchedulerError: expect.stringContaining('HTTP 500 · CLAIM_FAILED · Lease store unavailable') });
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Could not claim automatic review run'));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'idle', lastSchedulerError: null });
});

it.each([
  ['BASE_UNAVAILABLE', '没有在线且已就绪的热母版'],
  ['AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED', '节点上的自动审查工作区已达到上限'],
])('exposes %s until workspace preparation succeeds after cooldown', async (failureCode, message) => {
  const f = fixture();
  const queued = () => json([{ runId: 'run-update', step: 'update_submission', revision: 1 }]);
  const leaseToken = 'test-lease-token';
  const claimed = () => json({ lease: { leaseToken }, run: { id: 'run-update', jiraKey: 'TEST-1', targetType: 'local_p4',
    reviewId: '24', requestedReviewers: ['reviewer@example.test'] } });
  const recovered = Promise.withResolvers<Response>();
  f.fetch.mockResolvedValueOnce(queued()).mockResolvedValueOnce(claimed())
    .mockResolvedValueOnce(Response.json({ error: { code: 'CONFLICT', details: { code: failureCode },
      message: `${message} test-bearer ${leaseToken}` } }, { status: 409 }))
    .mockResolvedValueOnce(json({ workspaceDisposition: 'release' })).mockResolvedValueOnce(json([]))
    .mockResolvedValueOnce(queued()).mockResolvedValueOnce(claimed()).mockReturnValueOnce(recovered.promise)
    .mockResolvedValueOnce(json({ outcome: 'no_changes' })).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
  const runtime = f.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    const detail = `PSB automation request failed · HTTP 409 · ${failureCode} · CONFLICT · ${message} [redacted] [redacted]`;
    expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'error', activeSlots: 0, lastSchedulerError: detail });
    expect(warn).toHaveBeenCalledExactlyOnceWith(`Automatic review workspace temporarily unavailable · ${detail}`);
    const calls = f.fetch.mock.calls;
    expect(calls.slice(3).map(([url]) => new URL(String(url)).pathname.split('/run-update/').at(-1)))
      .toEqual(['automation/fallback']);
    expect(JSON.parse(String(calls[3][1]?.body))).toMatchObject({ failureCode, transientInfra: true, errorMessage: detail });

    await vi.advanceTimersByTimeAsync(29_999);
    expect(f.fetch).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.fetch).toHaveBeenCalledTimes(5);
    expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'error', activeSlots: 0, lastSchedulerError: detail });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.fetch).toHaveBeenCalledTimes(8);
    expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'error', activeSlots: 1, lastSchedulerError: detail });
    recovered.resolve(json({ workspaceId: 'workspace-id', workingDir: '/isolated' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'idle', activeSlots: 0, lastSchedulerError: null });
  } finally {
    recovered.resolve(json({ workspaceId: 'workspace-id', workingDir: '/isolated' }));
    await runtime.stop();
  }
});

it('reports scheduling-loop exceptions even before a PSB poll has started', async ({ onTestFinished }) => {
  const f = fixture();
  vi.spyOn(client, 'createMekaAutoReviewPsbPort').mockImplementationOnce(() => {
    throw new Error('Invalid scheduler configuration');
  });
  const runtime = f.start();
  onTestFinished(() => runtime.stop());
  await vi.advanceTimersByTimeAsync(0);
  const detail = 'Could not read automatic review scheduling state · Invalid scheduler configuration';
  expect(warn).toHaveBeenCalledExactlyOnceWith(detail);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'error', lastPollAt: null, lastSchedulerError: detail });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'idle', lastPollAt: Date.now(), lastSchedulerError: null });
});

it('does not expose a late poll failure from the preceding account', async ({ onTestFinished }) => {
  const f = fixture();
  const poll = Promise.withResolvers<Response>();
  f.fetch.mockReturnValueOnce(poll.promise);
  const runtime = f.start();
  onTestFinished(() => runtime.stop());
  await vi.advanceTimersByTimeAsync(0);
  f.switchAccount();
  await vi.advanceTimersByTimeAsync(0);
  poll.resolve(unavailable('OLD_QUEUE_FAILED', 'Previous account queue unavailable'));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.fetch).toHaveBeenCalledTimes(2);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'idle', lastSchedulerError: null });
});

it('reuses the port across scans and replaces it after account invalidation', async () => {
  const f = fixture();
  const port = vi.spyOn(client, 'createMekaAutoReviewPsbPort');
  const runtime = f.start();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(port).toHaveBeenCalledTimes(1);
  expect(f.fetch).toHaveBeenCalledTimes(3);
  f.patch({ maxConcurrency: 3 });
  f.refreshRoute();
  await vi.advanceTimersByTimeAsync(0);
  expect(port).toHaveBeenCalledTimes(1);
  f.switchAccount();
  await vi.advanceTimersByTimeAsync(0);
  expect(port).toHaveBeenCalledTimes(2);
  expect(port.mock.calls[0][0].scope.key).not.toBe(port.mock.calls[1][0].scope.key);
  f.setBlocked(true);
  f.setBlocked(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(port).toHaveBeenCalledTimes(3);
  expect(port.mock.calls[2][0].scope.key).toBe(port.mock.calls[1][0].scope.key);
  await runtime.stop();
});

it('keeps the issued confirmation and in-flight writeback through successful route revalidation', async () => {
  const f = fixture();
  f.patch({ maxConcurrency: 1 });
  const revalidation = Promise.withResolvers<typeof execution>();
  const writeback = Promise.withResolvers<Response>();
  f.resolve.mockResolvedValueOnce(execution).mockReturnValueOnce(revalidation.promise);
  const store = confirmations.createMekaReviewConfirmationStore();
  const issueConfirmation = store.issueAutomationConfirmation;
  const reset = vi.spyOn(store, 'reset');
  const issue = vi.spyOn(store, 'issueAutomationConfirmation').mockImplementationOnce((target, options) => {
    const token = issueConfirmation(target, options);
    reset.mockClear();
    f.refreshRoute();
    return token;
  });
  const claim = vi.spyOn(store, 'claim');
  const consume = vi.spyOn(store, 'consume');
  vi.spyOn(confirmations, 'createMekaReviewConfirmationStore').mockReturnValue(store);
  const port = vi.spyOn(client, 'createMekaAutoReviewPsbPort');
  const leaseToken = 'test-lease-token';
  f.fetch.mockResolvedValueOnce(json([{ runId: 'run-update', step: 'update_submission', revision: 1 }]))
    .mockResolvedValueOnce(json({ lease: { leaseToken }, run: { id: 'run-update', jiraKey: 'TEST-1', targetType: 'local_p4',
      reviewId: '24', requestedReviewers: ['reviewer@example.test'] } }))
    .mockResolvedValueOnce(json({ workspaceId: 'workspace-id', workingDir: '/isolated' }))
    .mockReturnValueOnce(writeback.promise).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
  const runtime = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(reset).not.toHaveBeenCalled();
  expect(f.resolve).toHaveBeenCalledTimes(2);
  expect(runtime.hasActiveWork()).toBe(true);
  const token = issue.mock.results[0].value as string;
  const writebackId = createHash('sha256').update(token).digest('hex');
  expect(port).toHaveBeenCalledTimes(1);
  expect(claim).toHaveBeenCalledExactlyOnceWith(token, expect.objectContaining({ dataOwnerId: 'owner-1', sessionId: 'workspace-id' }),
    { jiraKey: 'TEST-1', reviewers: ['reviewer@example.test'] }, false);
  expect(consume).toHaveBeenCalledExactlyOnceWith(claim.mock.results[0].value, false);
  expect(consume).toHaveReturnedWith(true);
  const signal = f.fetch.mock.calls[3][1]?.signal;
  expect(signal?.aborted).toBe(false);
  revalidation.resolve(execution);
  await vi.advanceTimersByTimeAsync(0);
  expect(signal?.aborted).toBe(false);
  expect(reset).not.toHaveBeenCalled();
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ ready: true, schedulerState: 'running', activeSlots: 1, maxConcurrency: 1 });
  writeback.resolve(json({ outcome: 'no_changes', writebackId }));
  await vi.advanceTimersByTimeAsync(0);
  const calls = f.fetch.mock.calls.map(([url, init]) => [new URL(String(url)).pathname.split('/run-update/').at(-1), init?.body]);
  expect(calls.map(([path]) => path)).toEqual(['/api/auto-review/automation/claimable', 'claim', 'workspace/prepare',
    'workspace/writeback', 'automation/submission-updated', 'workspace/release', 'release']);
  expect(JSON.parse(String(calls[3][1]))).toMatchObject({ leaseToken, writebackId });
  expect(String(calls[3][1])).not.toContain(token);
  expect(f.setActiveSlots.mock.calls).toEqual([[1], [0]]);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'idle', activeSlots: 0, maxConcurrency: 1 });
  await runtime.stop();
});

it('revokes the admission and aborts claimed work after route revalidation fails', async () => {
  const f = fixture();
  f.patch({ maxConcurrency: 1 });
  const revalidation = Promise.withResolvers<typeof execution>();
  f.resolve.mockResolvedValueOnce(execution).mockReturnValueOnce(revalidation.promise);
  const store = confirmations.createMekaReviewConfirmationStore();
  const reset = vi.spyOn(store, 'reset');
  vi.spyOn(confirmations, 'createMekaReviewConfirmationStore').mockReturnValue(store);
  f.fetch.mockResolvedValueOnce(json([{ runId: 'run-review', step: 'review', revision: 1 }]))
    .mockResolvedValueOnce(json({ run: { id: 'run-review' }, lease: { leaseToken: 'test-lease' } }))
    .mockImplementationOnce(async (_url, init) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    }))
    .mockResolvedValueOnce(json({ workspaceDisposition: 'release' })).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
  const runtime = f.start();
  await vi.advanceTimersByTimeAsync(0);
  const signal = f.fetch.mock.calls[2][1]?.signal;
  reset.mockClear();
  f.refreshRoute();
  await vi.advanceTimersByTimeAsync(0);
  expect(signal?.aborted).toBe(false);
  expect(reset).not.toHaveBeenCalled();
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ ready: true, activeSlots: 1 });

  revalidation.reject(new Error('Selected provider unavailable'));
  await vi.advanceTimersByTimeAsync(0);
  expect(signal?.aborted).toBe(true);
  expect(reset).toHaveBeenCalledTimes(1);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ ready: false, reason: 'route_unavailable', activeSlots: 0 });
  expect(f.fetch.mock.calls.map(([url]) => new URL(String(url)).pathname.split('/run-review/').at(-1))).toEqual([
    '/api/auto-review/automation/claimable', 'claim', 'workspace/prepare', 'automation/fallback', 'workspace/release', 'release',
  ]);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ ready: true });
  await runtime.stop();
});

it.each(['disable', 'stop'] as const)('drains claimed work on %s and releases its lease', async action => {
  const f = fixture();
  f.fetch.mockResolvedValueOnce(json([{ runId: 'run-review', step: 'review', revision: 1 }]))
    .mockResolvedValueOnce(json({ run: { id: 'run-review' }, lease: { leaseToken: 'test-lease' } }))
    .mockImplementationOnce(async (_url, init) => new Promise((_, reject) => {
      const signal = init?.signal ?? new AbortController().signal;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }))
    .mockResolvedValueOnce(json({ workspaceDisposition: 'release' })).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
  const runtime = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(runtime.hasActiveWork()).toBe(true);
  expect(getMekaAutoReviewRuntimeSnapshot().activeSlots).toBe(1);
  if (action === 'disable') f.patch({ enabled: false });
  else await runtime.stop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.fetch.mock.calls.map(([url]) => new URL(String(url)).pathname.split('/run-review/').at(-1))).toEqual([
    '/api/auto-review/automation/claimable', 'claim', 'workspace/prepare', 'automation/fallback', 'workspace/release', 'release',
  ]);
  expect(f.setActiveSlots.mock.calls).toEqual([[1], [0]]);
  expect(runtime.hasActiveWork()).toBe(false);
  await runtime.stop();
  expect(Object.values(f.listeners).every(listeners => listeners.size === 0)).toBe(true);
});
