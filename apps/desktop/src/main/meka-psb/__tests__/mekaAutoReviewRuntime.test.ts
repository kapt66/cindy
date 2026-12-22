import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Scheduler } from '@cindy/maker-scheduler';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, type MekaAutoReviewSettings } from '../../../shared/meka-automation-readiness.js';
import type { AuthState } from '../../authManager.js';
import { createBetterSqliteDatabase } from '../../localDb/betterSqliteFactory.js';
import { messageCreateToRow } from '../../localDb/mapper.js';
import { runMigrationReplay } from '../../localDb/migrationRunner.js';
import * as localDbSchema from '../../localDb/schema.js';
import * as confirmations from '../../mcp-integrations/mekaReviewConfirmationStore.js';
import { publicSchedule } from '../../scheduler-host/scheduleUnread.js';
import { DrizzleScheduleStorage as CoreDrizzleScheduleStorage, type SchedulerDrizzleDb } from '../../scheduler-host/storage.js';
import * as client from '../mekaAutoReviewPsbClient.js';
import { getMekaAutoReviewRuntimeSnapshot, nudgeMekaAutoReviewScheduler, startMekaAutoReviewRuntime, subscribeMekaAutoReviewStatus, toMekaAutoReviewPanelReadinessUpdate } from '../mekaAutoReviewRuntime.js';
import {
  MEKA_AUTO_REVIEW_INTERRUPTED_ERROR,
  MEKA_AUTO_REVIEW_SCHEDULE_ID,
  MEKA_AUTO_REVIEW_SCHEDULE_NAME,
  createMekaAutoReviewSessionsStore,
  ensureMekaAutoReviewSchedule,
  reconcileInterruptedMekaAutoReviewRuns,
  registerMekaAutoReviewSession,
} from '../mekaAutoReviewSessionsCore.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../../logger.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../logger.js')>();
  return { ...original, createLogger: (scope: string) => scope === 'mekaAutoReviewScheduler' ? { warn } : original.createLogger(scope) };
});

const origin = 'https://psb.example.test';
const execution: { engine: 'claude-code' | 'codex' | 'pi' | 'acp'; providerId: string; model: string; reasoningEffort: undefined; fastMode: undefined; agentDeviceId: null } = { engine: 'pi', providerId: 'byok', model: 'selected-model', reasoningEffort: undefined,
  fastMode: undefined, agentDeviceId: null };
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
  function start(overrides: Partial<Parameters<typeof startMekaAutoReviewRuntime>[0]> = {}) {
    return startMekaAutoReviewRuntime({
      psbAccess: { getAuthState, getPsbOrigin: () => origin, isOwnerTransitioning: () => blocked,
        tokens: { getToken: async () => 'test-bearer', invalidate: () => {} },
        fetch: async (...args) => String(args[0]).endsWith('/heartbeat') ? ok() : fetch(...args) },
      readiness,
      maker: { createSession: async () => { throw new Error('Unexpected session start'); }, closeSession: vi.fn() },
      onSilentStopSettled: () => () => {},
      isScopeBlocked: () => blocked,
      subscribeScopeChange: subscribe('scope'), subscribeRouteChanges: subscribe('routes'), resolveAutoReviewExecution: resolve,
      ...overrides,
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

it('marks the session as scheduler, wires the live stream, then broadcasts creation', async () => {
  const session = { id: 'auto-review' };
  const backfillSource = vi.fn(async () => true);
  const wireSession = vi.fn();
  const emitSessionCreated = vi.fn();
  const isCurrent = vi.fn(() => true);
  const deps = { backfillSource, wireSession, emitSessionCreated, isCurrent };
  await registerMekaAutoReviewSession(session, deps);
  expect(backfillSource).toHaveBeenCalledExactlyOnceWith(session.id, 'scheduler');
  expect(wireSession).toHaveBeenCalledExactlyOnceWith(session);
  expect(emitSessionCreated).toHaveBeenCalledExactlyOnceWith(session.id);
  expect(backfillSource).toHaveBeenCalledBefore(wireSession);
  expect(wireSession).toHaveBeenCalledBefore(emitSessionCreated);
  isCurrent.mockReturnValueOnce(true).mockReturnValueOnce(false);
  await expect(registerMekaAutoReviewSession(session, deps)).rejects.toThrow('changed during registration');
  expect(wireSession).toHaveBeenCalledOnce();
  expect(emitSessionCreated).toHaveBeenCalledOnce();
});

it('restores the latest 100 review runs and opens historical conversations only for their account', async ({ onTestFinished }) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'meka-auto-review-sessions-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const f = fixture(false);
  const readSessionHistoryScope = () => {
    const ownerScope = f.getAuthState().dataOwnerId!;
    return { ownerScope, filePath: path.join(directory, ownerScope + '.json') };
  };
  const log = vi.fn();
  const store = createMekaAutoReviewSessionsStore(readSessionHistoryScope, log);
  const previous = { sessionId: 'review-first', phase: 'review', round: 0, title: 'AI 首审', engine: 'pi',
    status: 'completed', startedAt: 1, lastActiveAt: 2, subAction: '生成回复中' } as const;
  store.record('old-run', previous, false);
  for (let i = 0; i < 99; i++) store.record('run-' + i, { ...previous, sessionId: 'session-' + i }, false);
  store.record('run', previous, false);
  const latest = { ...previous, sessionId: 'review-fix', phase: 'fix', round: 1, lastActiveAt: 3,
    title: 'Meka自动化修改(1)：DEMO-51 ' + '详细提审标题'.repeat(100) } as const;
  store.record('run', latest, true);
  const openSession = vi.fn(async (id: string, current: () => boolean) => {
    if (!current()) return 'permission_denied' as const;
    return id === latest.sessionId ? 'not_found' as const : 'opened' as const;
  });
  const runtime = f.start({ readSessionHistoryScope, openSession });
  onTestFinished(() => runtime.stop());
  const signal = new AbortController().signal;
  const sessions = getMekaAutoReviewRuntimeSnapshot().sessionsByRunId!;
  expect(Object.keys(sessions)).toHaveLength(100);
  expect(sessions['old-run']).toBeUndefined();
  expect(sessions.run).toEqual({ latest, history: [latest, previous] });
  expect(sessions.run.history).toHaveLength(2);
  await expect(runtime.openSession(previous.sessionId, signal, () => true)).resolves.toBe('opened');
  await expect(runtime.openSession(latest.sessionId, signal, () => true)).resolves.toBe('not_found');
  await expect(runtime.openSession(latest.sessionId, signal, () => false)).resolves.toBe('permission_denied');
  f.switchAccount();
  expect(getMekaAutoReviewRuntimeSnapshot().sessionsByRunId).toEqual({});
  await expect(runtime.openSession(previous.sessionId, signal, () => true)).resolves.toBe('permission_denied');
  expect(openSession).toHaveBeenCalledTimes(2);
  expect(log).not.toHaveBeenCalled();
});

it('restores old histories with the latest session first and keeps the newest 32 unique sessions', async ({ onTestFinished }) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'meka-auto-review-history-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'history.json');
  const scope = () => ({ ownerScope: 'owner-1', filePath });
  const entry = (round: number) => ({
    sessionId: 'session-' + round, phase: 'review' as const, round, title: 'AI 复查', engine: 'pi',
    status: 'completed' as const, startedAt: round, lastActiveAt: round, subAction: '整理审查结论中',
  });
  const legacyHistory = [entry(39), ...Array.from({ length: 39 }, (_, index) => entry(39 - index))];
  await writeFile(filePath, JSON.stringify({ run: { latest: entry(40), history: legacyHistory } }));
  const warn = vi.fn();
  const store = createMekaAutoReviewSessionsStore(scope, warn);
  const rounds = (first: number) => Array.from({ length: 32 }, (_, index) => first - index);
  expect(store.read().run.history.map(item => item.round)).toEqual(rounds(40));
  expect(store.owns('session-8')).toBe(false);

  store.record('run', entry(41), false);
  const latest = { ...entry(41), lastActiveAt: 42, subAction: '分析代码与规则中' };
  store.record('run', latest, true);
  const restored = createMekaAutoReviewSessionsStore(scope, warn).read().run;
  expect(restored.latest).toEqual(latest);
  expect(restored.history[0]).toEqual(latest);
  expect(restored.history.map(item => item.round)).toEqual(rounds(41));
  expect(warn).not.toHaveBeenCalled();
});

it('nudges the admitted queue and pushes the occupied and released slot snapshots before the polling interval', async ({ onTestFinished }) => {
  const f = fixture();
  const runtime = f.start();
  await vi.advanceTimersByTimeAsync(0);
  const status = vi.fn();
  const unsubscribe = subscribeMekaAutoReviewStatus(status);
  onTestFinished(async () => { unsubscribe(); await runtime.stop(); });
  f.fetch.mockResolvedValueOnce(json([{ runId: 'queued-review', step: 'review', revision: 1 }]))
    .mockResolvedValueOnce(json({ run: { id: 'queued-review' }, lease: { leaseToken: 'fixture-lease' } }))
    .mockResolvedValueOnce(unavailable('NODE_OFFLINE', 'Node offline'))
    .mockResolvedValueOnce(json({ workspaceDisposition: 'release' }));
  nudgeMekaAutoReviewScheduler();
  await vi.advanceTimersByTimeAsync(1);
  expect(status.mock.calls.map(([snapshot]) => snapshot.activeSlots)).toEqual([1, 0]);
  expect(f.fetch.mock.calls.some(([url]) => String(url).endsWith('/queued-review/claim'))).toBe(true);
});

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
    preferredEngine: 'pi', modelLabel: 'selected-model', activeSlots: 0, maxConcurrency: 5,
    schedulerState: 'idle', lastPollAt: Date.now(), lastSchedulerError: null, capacityNotice: null,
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
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'error', activeSlots: 0, maxConcurrency: 5,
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

it('exposes BASE_UNAVAILABLE until workspace preparation succeeds and clears when the queue empties after cooldown', async () => {
  const f = fixture();
  const queued = () => json([{ runId: 'run-update', step: 'update_submission', revision: 1 }]);
  const leaseToken = 'test-lease-token';
  const claimed = () => json({ lease: { leaseToken }, run: { id: 'run-update', jiraKey: 'TEST-1', targetType: 'local_p4',
    reviewId: '24', requestedReviewers: ['reviewer@example.test'] } });
  const recovered = Promise.withResolvers<Response>();
  const failureCode = 'BASE_UNAVAILABLE';
  const message = '没有在线且已就绪的热母版';
  f.fetch.mockResolvedValueOnce(queued()).mockResolvedValueOnce(claimed())
    .mockResolvedValueOnce(Response.json({ error: { code: 'CONFLICT', details: { code: failureCode },
      message: `${message} test-bearer ${leaseToken}` } }, { status: 409 }))
    .mockResolvedValueOnce(json({ workspaceDisposition: 'release' }))
    .mockResolvedValueOnce(queued()).mockResolvedValueOnce(claimed()).mockReturnValueOnce(recovered.promise)
    .mockResolvedValueOnce(json({ outcome: 'no_changes' })).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
  const runtime = f.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    const detail = `PSB automation request failed · HTTP 409 · ${failureCode} · CONFLICT · ${message} [redacted] [redacted]`;
    expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'error', activeSlots: 0, lastSchedulerError: detail, capacityNotice: null });
    expect(warn).toHaveBeenCalledExactlyOnceWith(`Automatic review workspace temporarily unavailable · ${detail}`);
    const calls = f.fetch.mock.calls;
    expect(calls.slice(3).map(([url]) => new URL(String(url)).pathname.split('/run-update/').at(-1)))
      .toEqual(['automation/fallback']);
    expect(JSON.parse(String(calls[3][1]?.body))).toMatchObject({ failureCode, transientInfra: true,
      errorMessage: `准备审查工作区失败 · ${message} [redacted] [redacted] (HTTP 409 ${failureCode}) · 等待审查节点恢复或释放占用的工作区后重试` });

    await vi.advanceTimersByTimeAsync(29_999);
    expect(f.fetch).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.fetch).toHaveBeenCalledTimes(7);
    expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'error', activeSlots: 1, lastSchedulerError: detail });
    recovered.resolve(json({ workspaceId: 'workspace-id', workingDir: '/isolated' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'idle', activeSlots: 0, lastSchedulerError: null });
  } finally {
    recovered.resolve(json({ workspaceId: 'workspace-id', workingDir: '/isolated' }));
    await runtime.stop();
  }
});

it('tracks AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED via capacityNotice without error state and pushes enter/exit transitions', async ({ onTestFinished }) => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const f = fixture();
  const status = vi.fn();
  const unsubscribe = subscribeMekaAutoReviewStatus(status);
  const queued = () => json([{ runId: 'run-quota', step: 'update_submission', revision: 1 }]);
  const leaseToken = 'test-lease-token';
  const claimed = () => json({ lease: { leaseToken }, run: { id: 'run-quota', jiraKey: 'TEST-2', targetType: 'local_p4',
    reviewId: '25', requestedReviewers: ['reviewer@example.test'] } });
  const quotaMessage = '节点上的自动审查工作区已达到上限';
  f.fetch
    .mockResolvedValueOnce(queued()).mockResolvedValueOnce(claimed())
    .mockResolvedValueOnce(Response.json({ error: { code: 'CONFLICT', details: { code: 'AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED' },
      message: `${quotaMessage} test-bearer ${leaseToken}` } }, { status: 409 }))
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(json([]));
  const runtime = f.start();
  onTestFinished(async () => { unsubscribe(); await runtime.stop(); vi.restoreAllMocks(); });

  await vi.advanceTimersByTimeAsync(0);
  const snap = getMekaAutoReviewRuntimeSnapshot();
  expect(snap).toMatchObject({ schedulerState: 'idle', activeSlots: 0, lastSchedulerError: null });
  expect(snap.capacityNotice).toContain(quotaMessage);
  expect(snap.capacityNotice).not.toContain(leaseToken);
  expect(f.fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    '/api/auto-review/automation/claimable',
    '/api/auto-review/runs/run-quota/claim',
    '/api/auto-review/runs/run-quota/workspace/prepare',
    '/api/auto-review/runs/run-quota/release',
  ]);
  const entered = status.mock.calls.map(([s]) => toMekaAutoReviewPanelReadinessUpdate(s)).find(u => u.capacityNotice?.includes(quotaMessage));
  expect(entered).toMatchObject({ lastSchedulerError: null });
  expect(['running', 'idle']).toContain(entered?.schedulerState);

  await vi.advanceTimersByTimeAsync(19_999);
  expect(f.fetch).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.fetch).toHaveBeenCalledTimes(5);
  expect(getMekaAutoReviewRuntimeSnapshot()).toMatchObject({ schedulerState: 'idle', lastSchedulerError: null, capacityNotice: null });
  expect(toMekaAutoReviewPanelReadinessUpdate(status.mock.lastCall![0])).toMatchObject({
    schedulerState: 'idle', lastSchedulerError: null, capacityNotice: null,
  });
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
  const writebackId = createHash('sha256').update(JSON.stringify(['run-update', 1, 0, 'writeback'])).digest('hex');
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
    'workspace/writeback', 'automation/submission-updated', 'workspace/release', 'release', '/api/auto-review/automation/claimable']);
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
  f.resolve.mockResolvedValueOnce(execution).mockResolvedValueOnce(execution).mockReturnValueOnce(revalidation.promise);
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

it('upserts a public manual schedule, records schedule_runs lifecycle, writes one initial user message, and reconciles interrupted runs in SQLite', async ({ onTestFinished }) => {
  const sqlite = createBetterSqliteDatabase(':memory:');
  onTestFinished(() => { sqlite.close(); });
  sqlite.pragma('foreign_keys = ON');
  const desktopRoot = path.resolve(import.meta.dirname, '../../../..');
  const vecFilename = process.platform === 'win32' ? 'vec0.dll' : process.platform === 'darwin' ? 'vec0.dylib' : 'vec0.so';
  sqlite.loadExtension(path.join(desktopRoot, 'native', 'sqlite-vec', `${process.platform}-${process.arch}`, vecFilename));
  runMigrationReplay(sqlite, { drizzleDir: path.join(desktopRoot, 'drizzle') });
  const db = drizzle(sqlite, { schema: localDbSchema }) as unknown as SchedulerDrizzleDb;
  const storage = new CoreDrizzleScheduleStorage(() => db, () => {});

  const insertSession = async (id: string, title: string, createdAt: number) => {
    await db.insert(localDbSchema.sessions).values({
      id,
      title,
      workingDir: '/psb-remote/review',
      agentKind: 'codex',
      source: 'desktop',
      status: 'active',
      createdAt,
      updatedAt: createdAt,
    });
  };

  const first = await ensureMekaAutoReviewSchedule(storage, { agentKind: 'codex', now: 1_000, lastFiredAt: 1_000 });
  const second = await ensureMekaAutoReviewSchedule(storage, { agentKind: 'pi', now: 2_000, lastFiredAt: 2_000 });
  expect(first.id).toBe(MEKA_AUTO_REVIEW_SCHEDULE_ID);
  expect(second.id).toBe(MEKA_AUTO_REVIEW_SCHEDULE_ID);
  expect(await storage.list()).toHaveLength(1);
  expect(second).toMatchObject({
    id: MEKA_AUTO_REVIEW_SCHEDULE_ID,
    name: MEKA_AUTO_REVIEW_SCHEDULE_NAME,
    source: 'user',
    manual: true,
    recurring: false,
    nextFireAt: undefined,
    status: 'active',
    agentKind: 'pi',
    lastFiredAt: 2_000,
  });
  const visible = await db.select({ id: localDbSchema.schedules.id }).from(localDbSchema.schedules).where(publicSchedule);
  expect(visible.map(row => row.id)).toEqual([MEKA_AUTO_REVIEW_SCHEDULE_ID]);

  const runnerFire = vi.fn(async () => ({ sessionId: 'unexpected' }));
  const scheduler = new Scheduler({
    storage,
    runner: { fire: runnerFire },
    tickIntervalMs: 1_000,
  });
  await scheduler.start();
  onTestFinished(() => scheduler.stop());
  await vi.advanceTimersByTimeAsync(10_000);
  expect(runnerFire).not.toHaveBeenCalled();
  expect((await storage.get(MEKA_AUTO_REVIEW_SCHEDULE_ID))?.nextFireAt).toBeUndefined();

  const sessionTitle = 'Meka自动化审查(1)：DEMO-1 审查技能编辑器与提示文案';
  await insertSession('sess-ok', sessionTitle, 3_000);
  const broadcastScheduleChanged = vi.fn();
  const wireSession = vi.fn();
  const emitSessionCreated = vi.fn();
  const writeInitialUserMessage = vi.fn(async (input) => {
    await db.insert(localDbSchema.messages).values(messageCreateToRow(
      'msg-1',
      input.sessionId,
      {
        clientId: input.clientId,
        role: 'user',
        content: input.content,
        agentMeta: {
          origin: {
            kind: 'scheduler',
            scheduleId: input.scheduleId,
            scheduleName: input.scheduleName,
            runId: input.scheduleRunId,
          },
        },
        createdAt: 3_000,
      },
      3_000,
    ));
  });
  const handleOk = await registerMekaAutoReviewSession({ id: 'sess-ok' }, {
    isCurrent: () => true,
    isDbCurrent: () => true,
    turnPrompt: '请审查 CL 12345 的核心改动。',
    agentKind: 'codex',
    startedAt: 3_000,
    createRunId: () => 'run-ok',
    createMessageClientId: () => 'client-msg-1',
    scheduleStorage: storage,
    writeInitialUserMessage,
    broadcastScheduleChanged,
    async backfillSource(sessionId, source) {
      await db.update(localDbSchema.sessions).set({ source }).where(eq(localDbSchema.sessions.id, sessionId));
      return true;
    },
    wireSession,
    emitSessionCreated,
  });
  expect(handleOk.scheduleRunId).toBe('run-ok');
  expect(writeInitialUserMessage).toHaveBeenCalledOnce();
  expect(writeInitialUserMessage).toHaveBeenCalledBefore(wireSession);
  expect(wireSession).toHaveBeenCalledBefore(emitSessionCreated);
  expect(broadcastScheduleChanged).toHaveBeenCalledWith(MEKA_AUTO_REVIEW_SCHEDULE_ID);

  const userMessages = await db.select().from(localDbSchema.messages).where(eq(localDbSchema.messages.sessionId, 'sess-ok'));
  expect(userMessages).toHaveLength(1);
  expect(userMessages[0]).toMatchObject({ role: 'user', content: '请审查 CL 12345 的核心改动。' });
  expect(JSON.parse(userMessages[0].agentMeta!)).toEqual({
    origin: {
      kind: 'scheduler',
      scheduleId: MEKA_AUTO_REVIEW_SCHEDULE_ID,
      scheduleName: MEKA_AUTO_REVIEW_SCHEDULE_NAME,
      runId: 'run-ok',
    },
  });

  const runningRuns = await storage.listRuns(MEKA_AUTO_REVIEW_SCHEDULE_ID);
  expect(runningRuns[0]).toMatchObject({
    id: 'run-ok',
    scheduleId: MEKA_AUTO_REVIEW_SCHEDULE_ID,
    sessionId: 'sess-ok',
    status: 'running',
    triggerSource: 'meka-auto-review',
  });
  const linkedRuns = await db.select({ title: localDbSchema.sessions.title }).from(localDbSchema.scheduleRuns)
    .innerJoin(localDbSchema.sessions, eq(localDbSchema.scheduleRuns.sessionId, localDbSchema.sessions.id))
    .where(eq(localDbSchema.scheduleRuns.id, 'run-ok'));
  expect(linkedRuns).toEqual([{ title: sessionTitle }]);
  const sidebarRuns = await storage.listSidebarIndexRuns({ compact: true });
  expect(sidebarRuns.some(item => item.scheduleId === MEKA_AUTO_REVIEW_SCHEDULE_ID && item.sessionId === 'sess-ok')).toBe(true);

  await handleOk.finishRun?.({ status: 'success', finishedAt: 4_000, resultText: '审查完成，无阻断问题。' });
  expect((await storage.listRuns(MEKA_AUTO_REVIEW_SCHEDULE_ID))[0]).toMatchObject({
    id: 'run-ok',
    status: 'success',
    finishedAt: 4_000,
    resultText: '审查完成，无阻断问题。',
  });
  expect((await storage.get(MEKA_AUTO_REVIEW_SCHEDULE_ID))?.lastFinishedAt).toBe(4_000);

  await insertSession('sess-fail', 'AI 修改（第 1 轮）· DEMO-2', 5_000);
  const handleFail = await registerMekaAutoReviewSession({ id: 'sess-fail' }, {
    isCurrent: () => true,
    isDbCurrent: () => true,
    turnPrompt: '修复空指针问题。',
    agentKind: 'codex',
    startedAt: 5_000,
    createRunId: () => 'run-fail',
    scheduleStorage: storage,
    broadcastScheduleChanged,
    async backfillSource(sessionId, source) {
      await db.update(localDbSchema.sessions).set({ source }).where(eq(localDbSchema.sessions.id, sessionId));
      return true;
    },
    wireSession,
    emitSessionCreated,
  });
  await handleFail.finishRun?.({ status: 'failed', finishedAt: 5_500, errorMsg: 'PSB 回报超时。' });
  expect((await storage.listRuns(MEKA_AUTO_REVIEW_SCHEDULE_ID)).find(r => r.id === 'run-fail')).toMatchObject({
    status: 'failed',
    finishedAt: 5_500,
    errorMsg: 'PSB 回报超时。',
  });

  await insertSession('sess-abort', 'AI 复查（第 1 轮）· DEMO-3', 6_000);
  const handleAbort = await registerMekaAutoReviewSession({ id: 'sess-abort' }, {
    isCurrent: () => true,
    isDbCurrent: () => true,
    turnPrompt: '复查修复结果。',
    agentKind: 'codex',
    startedAt: 6_000,
    createRunId: () => 'run-abort',
    scheduleStorage: storage,
    broadcastScheduleChanged,
    async backfillSource(sessionId, source) {
      await db.update(localDbSchema.sessions).set({ source }).where(eq(localDbSchema.sessions.id, sessionId));
      return true;
    },
    wireSession,
    emitSessionCreated,
  });
  await handleAbort.finishRun?.({ status: 'aborted', finishedAt: 6_500, errorMsg: '自动审查会话已取消。' });
  expect((await storage.listRuns(MEKA_AUTO_REVIEW_SCHEDULE_ID)).find(r => r.id === 'run-abort')).toMatchObject({
    status: 'aborted',
    finishedAt: 6_500,
    errorMsg: '自动审查会话已取消。',
  });

  await insertSession('sess-stale', 'AI 首审 · DEMO-4', 7_000);
  await insertSession('sess-live', 'AI 首审 · DEMO-5', 7_100);
  await storage.insertRun({
    id: 'run-stale',
    scheduleId: MEKA_AUTO_REVIEW_SCHEDULE_ID,
    sessionId: 'sess-stale',
    firedAt: 7_000,
    heartbeatAt: 7_000,
    status: 'running',
    triggerSource: 'meka-auto-review',
  });
  await storage.insertRun({
    id: 'run-live',
    scheduleId: MEKA_AUTO_REVIEW_SCHEDULE_ID,
    sessionId: 'sess-live',
    firedAt: 7_100,
    heartbeatAt: 7_100,
    status: 'running',
    triggerSource: 'meka-auto-review',
  });
  const interruptedCount = await reconcileInterruptedMekaAutoReviewRuns({
    storage,
    activeSessionIds: new Set(['sess-live']),
    now: 8_000,
    broadcastScheduleChanged,
  });
  expect(interruptedCount).toBe(1);
  const afterReconcile = await storage.listRuns(MEKA_AUTO_REVIEW_SCHEDULE_ID);
  expect(afterReconcile.find(r => r.id === 'run-stale')).toMatchObject({
    status: 'interrupted',
    finishedAt: 8_000,
    errorMsg: MEKA_AUTO_REVIEW_INTERRUPTED_ERROR,
  });
  expect(afterReconcile.find(r => r.id === 'run-live')?.status).toBe('running');
});

it('reconciles residual running schedule_runs on runtime startup and account switch', async ({ onTestFinished }) => {
  const f = fixture(false);
  const reconcileInterruptedScheduleRuns = vi.fn(async () => true);
  const runtime = f.start({ reconcileInterruptedScheduleRuns });
  onTestFinished(() => runtime.stop());
  await vi.advanceTimersByTimeAsync(0);
  expect(reconcileInterruptedScheduleRuns).toHaveBeenCalledTimes(1);
  f.patch({ enabled: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(reconcileInterruptedScheduleRuns).toHaveBeenCalledTimes(1);
  f.switchAccount();
  await vi.advanceTimersByTimeAsync(0);
  expect(reconcileInterruptedScheduleRuns).toHaveBeenCalledTimes(2);
});

it('loads legacy session history without model and backfills missing models safely with atomic persistence', async ({ onTestFinished }) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'meka-auto-review-model-backfill-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'sessions.json');
  const scope = () => ({ ownerScope: 'owner-1', filePath });
  const base = { phase: 'review' as const, round: 0, title: 'AI 首审', status: 'completed' as const,
    startedAt: 1, lastActiveAt: 2, subAction: '整理审查结论中' };
  const claudeMissing = { ...base, sessionId: 'sess-claude', engine: 'claude-code' };
  const codexDefault = { ...base, sessionId: 'sess-codex', engine: 'codex' };
  const piLatest = { ...base, sessionId: 'sess-pi-latest', engine: 'pi', model: 'pi-already-set' };
  const piHistory = { ...base, sessionId: 'sess-pi-old', engine: 'pi' };
  const acpSecret = { ...base, sessionId: 'sess-acp-secret', engine: 'acp' };
  await writeFile(filePath, JSON.stringify({
    'run-a': { latest: claudeMissing, history: [claudeMissing, codexDefault] },
    'run-b': { latest: piLatest, history: [piLatest, piHistory, acpSecret] },
  }));
  const warnFn = vi.fn();
  const store = createMekaAutoReviewSessionsStore(scope, warnFn);
  expect(store.missingModelSessionIds()).toEqual(['sess-claude', 'sess-codex', 'sess-pi-old', 'sess-acp-secret']);
  expect(store.backfillModels({
    'sess-claude': 'claude-sonnet-4-6',
    'sess-codex': 'claude-sonnet-4-6',
    'sess-pi-old': 'gpt-5-codex',
    'sess-acp-secret': 'sk-1234567890abcdef',
  })).toBe(true);
  expect(store.backfillModels({ 'sess-codex': 'claude-sonnet-4-6', 'sess-acp-secret': 'sk-1234567890abcdef' })).toBe(false);
  const reloaded = createMekaAutoReviewSessionsStore(scope, warnFn).read();
  expect(reloaded['run-a'].latest.model).toBe('claude-sonnet-4-6');
  expect(reloaded['run-a'].history[0].model).toBe('claude-sonnet-4-6');
  expect(reloaded['run-a'].history[1]).not.toHaveProperty('model');
  expect(reloaded['run-b'].latest.model).toBe('pi-already-set');
  expect(reloaded['run-b'].history[1].model).toBe('gpt-5-codex');
  expect(reloaded['run-b'].history[2]).not.toHaveProperty('model');
  expect(warnFn).not.toHaveBeenCalled();
});

it('backfills session models once per ownerScope, pushes only on changes, guards account switches and retries after failure', async ({ onTestFinished }) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'meka-auto-review-runtime-backfill-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const f = fixture(false);
  const fileFor = (ownerScope: string) => path.join(directory, ownerScope + '.json');
  const readSessionHistoryScope = () => {
    const ownerScope = f.getAuthState().dataOwnerId!;
    return { ownerScope, filePath: fileFor(ownerScope) };
  };
  const legacy = (sessionId: string, engine: string) => ({
    sessionId, phase: 'review' as const, round: 0, title: 'AI 首审', engine,
    status: 'completed' as const, startedAt: 1, lastActiveAt: 2, subAction: '完成',
  });
  await writeFile(fileFor('owner-1'), JSON.stringify({
    'run-1': { latest: legacy('sess-1', 'codex'), history: [legacy('sess-1', 'codex')] },
  }));
  await writeFile(fileFor('owner-2'), JSON.stringify({
    'run-2': { latest: legacy('sess-2', 'pi'), history: [legacy('sess-2', 'pi')] },
  }));
  const onSessionOverviewChanged = vi.fn();
  let resolveOwner1: ((value: Record<string, string> | null) => void) | undefined;
  const readSessionModels = vi.fn(async (sessionIds: readonly string[], isCurrent: () => boolean) => {
    if (sessionIds.includes('sess-1')) {
      return new Promise<Record<string, string> | null>(resolve => { resolveOwner1 = resolve; });
    }
    return isCurrent() ? { 'sess-2': 'gemini-2.5-pro' } : null;
  });
  const runtime = f.start({ readSessionHistoryScope, readSessionModels, onSessionOverviewChanged });
  onTestFinished(() => runtime.stop());
  await vi.advanceTimersByTimeAsync(0);
  expect(readSessionModels).toHaveBeenCalledTimes(1);
  expect(readSessionModels).toHaveBeenCalledWith(['sess-1'], expect.any(Function));
  f.patch({ enabled: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(readSessionModels).toHaveBeenCalledTimes(1);
  f.switchAccount();
  await vi.advanceTimersByTimeAsync(0);
  expect(readSessionModels).toHaveBeenCalledTimes(2);
  expect(onSessionOverviewChanged).toHaveBeenCalledTimes(1);
  expect(onSessionOverviewChanged.mock.calls[0]![0].sessionsByRunId?.['run-2']?.latest.model).toBe('gemini-2.5-pro');
  resolveOwner1?.({ 'sess-1': 'o3' });
  await vi.advanceTimersByTimeAsync(0);
  expect(onSessionOverviewChanged).toHaveBeenCalledTimes(1);
  expect(getMekaAutoReviewRuntimeSnapshot().sessionsByRunId?.['run-2']?.latest.model).toBe('gemini-2.5-pro');
  expect(getMekaAutoReviewRuntimeSnapshot().sessionsByRunId?.['run-1']).toBeUndefined();

  await runtime.stop();
  await writeFile(fileFor('owner-3'), JSON.stringify({
    'run-3': { latest: legacy('sess-3', 'pi'), history: [legacy('sess-3', 'pi')] },
  }));
  const fRetry = fixture(false);
  fRetry.switchAccount();
  fRetry.switchAccount();
  const retryRead = vi.fn<NonNullable<Parameters<typeof startMekaAutoReviewRuntime>[0]['readSessionModels']>>()
    .mockRejectedValueOnce(new Error('db busy'))
    .mockResolvedValueOnce({});
  const retryPush = vi.fn();
  const retryRuntime = fRetry.start({
    readSessionHistoryScope: () => {
      const ownerScope = fRetry.getAuthState().dataOwnerId!;
      return { ownerScope, filePath: fileFor(ownerScope) };
    },
    readSessionModels: retryRead,
    onSessionOverviewChanged: retryPush,
  });
  onTestFinished(() => retryRuntime.stop());
  await vi.advanceTimersByTimeAsync(0);
  expect(retryRead).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not backfill automatic review session models'));
  fRetry.refreshRoute();
  await vi.advanceTimersByTimeAsync(0);
  expect(retryRead).toHaveBeenCalledTimes(2);
  expect(retryPush).not.toHaveBeenCalled();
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

it('pushes deduplicated panel readiness updates when enabled, engine, model, or route readiness changes', async ({ onTestFinished }) => {
  const f = fixture(false);
  const status = vi.fn();
  const unsubscribe = subscribeMekaAutoReviewStatus(status);
  const runtime = f.start();
  onTestFinished(async () => { unsubscribe(); await runtime.stop(); });

  await vi.advanceTimersByTimeAsync(0);
  expect(status).toHaveBeenCalledTimes(1);
  expect(toMekaAutoReviewPanelReadinessUpdate(status.mock.calls[0]![0])).toEqual({
    enabled: false,
    reason: 'disabled',
    lastSyncOk: false,
    preferredEngine: 'claude-code',
    modelLabel: null,
    activeSlots: 0,
    maxConcurrency: 5,
    schedulerState: 'disabled',
    lastSchedulerError: null,
    capacityNotice: null,
  });

  f.patch({ enabled: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(status.mock.calls.slice(1).map(([snapshot]) => toMekaAutoReviewPanelReadinessUpdate(snapshot))).toEqual([
    expect.objectContaining({ enabled: true, reason: 'route_checking', preferredEngine: 'claude-code', modelLabel: null }),
    expect.objectContaining({ enabled: true, routeReady: true, reason: null, preferredEngine: 'pi', modelLabel: 'selected-model' }),
  ]);
  expect(status.mock.calls[1]![0]).not.toBeUndefined();
  expect(toMekaAutoReviewPanelReadinessUpdate(status.mock.calls[1]![0])).not.toHaveProperty('routeReady');

  f.resolve.mockResolvedValueOnce({ ...execution, engine: 'claude-code', model: 'claude-opus-4-6' });
  f.patch({ preferredEngine: 'claude-code', modelSelection: { model: 'claude-opus-4-6' } });
  await vi.advanceTimersByTimeAsync(0);
  expect(toMekaAutoReviewPanelReadinessUpdate(status.mock.lastCall![0])).toMatchObject({
    enabled: true, routeReady: true, reason: null, preferredEngine: 'claude-code', modelLabel: 'claude-opus-4-6',
  });

  f.resolve.mockRejectedValueOnce(new Error('Provider offline'));
  f.refreshRoute();
  await vi.advanceTimersByTimeAsync(0);
  expect(toMekaAutoReviewPanelReadinessUpdate(status.mock.lastCall![0])).toMatchObject({
    enabled: true, routeReady: false, reason: 'route_unavailable', preferredEngine: 'claude-code', modelLabel: 'claude-opus-4-6',
  });

  const countBeforeNoop = status.mock.calls.length;
  f.patch({ enabled: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(status.mock.calls.length).toBe(countBeforeNoop + 1);
  expect(toMekaAutoReviewPanelReadinessUpdate(status.mock.lastCall![0])).toMatchObject({
    enabled: false, reason: 'disabled', preferredEngine: 'claude-code', modelLabel: 'claude-opus-4-6',
  });
  expect(toMekaAutoReviewPanelReadinessUpdate(status.mock.lastCall![0])).not.toHaveProperty('routeReady');
});

it('derives preferredEngine from modelSelection.agentKind during route_checking and while disabled without emitting routeReady', async ({ onTestFinished }) => {
  const f = fixture(false);
  const status = vi.fn();
  const unsubscribe = subscribeMekaAutoReviewStatus(status);
  const runtime = f.start();
  onTestFinished(async () => { unsubscribe(); await runtime.stop(); });

  await vi.advanceTimersByTimeAsync(0);
  f.patch({ enabled: false, preferredEngine: 'claude-code', modelSelection: { agentKind: 'codex', model: 'gpt-5.4' } });
  await vi.advanceTimersByTimeAsync(0);
  const disabledUpdate = toMekaAutoReviewPanelReadinessUpdate(status.mock.lastCall![0]);
  expect(disabledUpdate).toMatchObject({ enabled: false, reason: 'disabled', preferredEngine: 'codex', modelLabel: 'gpt-5.4' });
  expect(disabledUpdate).not.toHaveProperty('routeReady');

  const countBeforeCheck = status.mock.calls.length;
  f.resolve.mockImplementationOnce(() => new Promise(() => {}));
  f.patch({ enabled: true, preferredEngine: 'claude-code', modelSelection: { agentKind: 'codex', model: 'gpt-5.4' } });
  await vi.advanceTimersByTimeAsync(0);
  const checkingSnapshot = status.mock.calls[countBeforeCheck]![0];
  const checkingUpdate = toMekaAutoReviewPanelReadinessUpdate(checkingSnapshot);
  expect(checkingUpdate).toMatchObject({ enabled: true, reason: 'route_checking', preferredEngine: 'codex', modelLabel: 'gpt-5.4' });
  expect(checkingUpdate).not.toHaveProperty('routeReady');

  f.patch({ enabled: false, preferredEngine: 'codex', modelSelection: { agentKind: 'cc', model: 'claude-opus-4-6' } });
  await vi.advanceTimersByTimeAsync(0);
  const ccDisabledUpdate = toMekaAutoReviewPanelReadinessUpdate(status.mock.lastCall![0]);
  expect(ccDisabledUpdate).toMatchObject({ enabled: false, reason: 'disabled', preferredEngine: 'claude-code', modelLabel: 'claude-opus-4-6' });
  expect(ccDisabledUpdate).not.toHaveProperty('routeReady');
});

it('omits leading whitespace in the writeback commit message when jiraKey is empty', async () => {
  const f = fixture();
  const leaseToken = 'test-lease-token';
  const writebackId = createHash('sha256').update(JSON.stringify(['run-empty-meta', 1, 0, 'writeback'])).digest('hex');
  f.fetch
    .mockResolvedValueOnce(json([{ runId: 'run-empty-meta', step: 'update_submission', revision: 1 }]))
    .mockResolvedValueOnce(json({ lease: { leaseToken }, run: { id: 'run-empty-meta', jiraKey: '', targetType: 'local_p4', reviewId: '427' } }))
    .mockResolvedValueOnce(json({ workspaceId: 'workspace-empty', workingDir: '/isolated' }))
    .mockResolvedValueOnce(json({ outcome: 'no_changes', writebackId }))
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(ok());
  const runtime = f.start();
  await vi.advanceTimersByTimeAsync(0);
  const writebackCall = f.fetch.mock.calls.find(([url]) => String(url).endsWith('/workspace/writeback'));
  expect(JSON.parse(String(writebackCall?.[1]?.body))).toMatchObject({ message: 'Apply AI review fixes' });
  await runtime.stop();
});

it.each([
  { jiraKey: '', expected: 'Sync target branch and resolve conflicts' },
  { jiraKey: 'SAGA-42', expected: 'SAGA-42 Sync target branch and resolve conflicts' },
])('uses conflict_sync writeback commit message for jiraKey="$jiraKey"', async ({ jiraKey, expected }) => {
  const f = fixture();
  const leaseToken = 'test-lease-token';
  const writebackId = createHash('sha256').update(JSON.stringify(['run-sync-msg', 1, 0, 'writeback'])).digest('hex');
  f.fetch
    .mockResolvedValueOnce(json([{ runId: 'run-sync-msg', step: 'update_submission', revision: 1, taskKind: 'conflict_sync' }]))
    .mockResolvedValueOnce(json({ lease: { leaseToken }, run: { id: 'run-sync-msg', taskKind: 'conflict_sync', jiraKey, targetType: 'local_p4', reviewId: '428' } }))
    .mockResolvedValueOnce(json({ workspaceId: 'workspace-sync', workingDir: '/isolated' }))
    .mockResolvedValueOnce(json({ outcome: 'no_changes', writebackId }))
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(ok());
  const runtime = f.start();
  await vi.advanceTimersByTimeAsync(0);
  const writebackCall = f.fetch.mock.calls.find(([url]) => String(url).endsWith('/workspace/writeback'));
  expect(JSON.parse(String(writebackCall?.[1]?.body))).toMatchObject({ message: expected });
  await runtime.stop();
});
