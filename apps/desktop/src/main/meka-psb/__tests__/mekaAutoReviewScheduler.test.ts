import type { AgentEvent, CreateSessionOptions, SessionStatus } from '@cindy/maker-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, type MekaAutoReviewSettings } from '../../../shared/meka-automation-readiness.js';
import { createMekaReviewConfirmationStore, targetScopeHash } from '../../mcp-integrations/mekaReviewConfirmationStore.js';
import { MekaAutoReviewPsbHttpError } from '../mekaAutoReviewPsbClient.js';
import { isRetryableHeartbeatError, isRetryablePsbError } from '../mekaAutoReviewRecovery.js';
import {
  startMekaAutoReviewScheduler,
  type MekaAutoReviewHeartbeatResult,
  type MekaAutoReviewPsbPort,
  type MekaAutoReviewRun,
  type MekaAutoReviewSchedulerDeps,
  type MekaAutoReviewWorkspace,
} from '../mekaAutoReviewScheduler.js';

const SCAN_MS = 10_000;
const HEARTBEAT_MS = 15_000;
const HEARTBEAT_RETRY_MS = 2_000;
const DONE: AgentEvent = { type: 'done', data: {}, source: 'codex' };

function step(runId: string, action: 'pending_review' | 'pending_fix' = 'pending_review'): MekaAutoReviewRun {
  return { runId, action };
}

function setup() {
  let settings = { ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, enabled: true };
  let onChange: () => void = () => {};
  let accountKey = 'scope-1';
  let nextAttempt = 0;
  const runs = new Map<string, MekaAutoReviewRun>();
  const workspaces = new Map<string, MekaAutoReviewWorkspace>();
  const confirmationStore = createMekaReviewConfirmationStore();
  const publishTarget = {
    vcsKind: 'p4_review', scope: { updateReviewId: '123', workspacePath: '/psb-remote/test' },
    dataOwnerId: 'member-1', sessionId: 'submit-session',
  } as const;
  const psb = {
    listClaimable: vi.fn<MekaAutoReviewPsbPort['listClaimable']>(async () =>
      [...runs.values()].map(({ runId, action }) => ({ runId, action }))),
    claim: vi.fn<MekaAutoReviewPsbPort['claim']>(async ({ runId }) => {
      const run = runs.get(runId);
      return run ? { run, lease: { token: 'lease-' + runId, attemptId: 'attempt-' + ++nextAttempt } } : null;
    }),
    heartbeat: vi.fn<MekaAutoReviewPsbPort['heartbeat']>(async () => ({ owned: true })),
    prepareWorkspace: vi.fn<MekaAutoReviewPsbPort['prepareWorkspace']>(async run => {
      const workspace = workspaces.get(run.runId) ?? {
        workspaceId: 'space-' + run.runId,
        psbRemoteHostId: 'psb:session-' + run.runId,
        workingDir: '/psb-remote/test',
        confirmationTarget: publishTarget,
      };
      workspaces.set(run.runId, workspace);
      return workspace;
    }),
    issueMcpToken: vi.fn<MekaAutoReviewPsbPort['issueMcpToken']>(async () =>
      ({ mcpServer: { url: 'https://psb.example.test/api/auto-review/mcp', bearerToken: 'test-scoped-token' },
        systemPrompt: 'PSB system prompt', turnPrompt: 'PSB turn prompt' })),
    readAttemptResult: vi.fn<MekaAutoReviewPsbPort['readAttemptResult']>(async run => {
      runs.delete(run.runId);
      return { reported: true, workspaceDisposition: 'release' };
    }),
    reportFallbackFailure: vi.fn<MekaAutoReviewPsbPort['reportFallbackFailure']>(async run => {
      runs.delete(run.runId);
      return 'release';
    }),
    reportPublishResult: vi.fn<MekaAutoReviewPsbPort['reportPublishResult']>(async run => { runs.delete(run.runId); }),
    releaseWorkspace: vi.fn<MekaAutoReviewPsbPort['releaseWorkspace']>(async run => { workspaces.delete(run.runId); }),
    releaseLease: vi.fn<MekaAutoReviewPsbPort['releaseLease']>(async () => {}),
  };
  const liveHeartbeat = vi.fn<MekaAutoReviewPsbPort['heartbeat']>(async () => ({ owned: true }));
  const onSend = vi.fn<(emit: (event: AgentEvent) => void) => void>(emit => emit(DONE));
  const createSession = vi.fn(async (input: CreateSessionOptions) => {
    const listeners = new Set<(event: AgentEvent) => void>();
    return {
      id: input.id!,
      send: vi.fn(async (_prompt: string) => {
        onSend(event => { for (const listener of listeners) listener(event); });
        return { accepted: true } as const;
      }),
      abort: vi.fn(async () => {}),
      getStatus: (): SessionStatus => 'active',
      onEvent(listener: (event: AgentEvent) => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      onStatusChange: () => () => {},
    };
  });
  const closeSession = vi.fn(async () => {});
  const unsubscribe = vi.fn();
  const deps = {
    readSettings: () => settings,
    readAccountScope: () => accountKey ? { key: accountKey, dataOwnerId: 'member-1', psb: {
      ...psb, heartbeat: (...args) => (args[3] || args[4] ? liveHeartbeat : psb.heartbeat)(...args),
    } } : null,
    subscribeChanges(listener: () => void) {
      onChange = listener;
      return unsubscribe;
    },
    resolveSessionExecution: vi.fn<MekaAutoReviewSchedulerDeps['resolveSessionExecution']>(() =>
      ({ engine: 'codex', model: 'chosen-model', reasoningEffort: 'high' })),
    sessionRunnerDeps: {
      maker: { createSession, closeSession },
      resolveExecution: () => ({ model: 'default-model', effort: 'low' as const, providerId: 'fixture-provider' }),
      onSilentStopSettled: () => () => {},
      log: { warn: vi.fn() },
    },
    confirmations: { issueAutomationConfirmation: vi.fn(confirmationStore.issueAutomationConfirmation) },
    publishViaUnifiedMekaSubmit: vi.fn<MekaAutoReviewSchedulerDeps['publishViaUnifiedMekaSubmit']>(async () => ({ kind: 'success', revision: '2' })),
    onActiveSlotsChanged: vi.fn(),
  } satisfies MekaAutoReviewSchedulerDeps;
  return {
    deps, psb, liveHeartbeat, runs, workspaces, onSend, createSession, closeSession, unsubscribe, confirmationStore, publishTarget,
    start: () => startMekaAutoReviewScheduler(deps),
    addRun(run: MekaAutoReviewRun) { runs.set(run.runId, run); },
    settingsChanged(patch: Partial<MekaAutoReviewSettings>) { settings = { ...settings, ...patch }; onChange(); },
    signedOut() { accountKey = ''; onChange(); },
  };
}

beforeEach(() => vi.useFakeTimers());

it('publishes the session lifecycle and renews live activity on changes or after five seconds', async ({ onTestFinished }) => {
  const f = setup();
  const onSessionChanged = vi.fn();
  let emit: ((event: AgentEvent) => void) | undefined;
  f.onSend.mockImplementationOnce(listener => { emit = listener; });
  f.addRun(step('live-run'));
  const scheduler = startMekaAutoReviewScheduler({ ...f.deps, onSessionChanged });
  onTestFinished(() => scheduler.stop());
  await vi.advanceTimersByTimeAsync(1);
  expect(onSessionChanged.mock.calls[0]).toEqual(['scope-1', 'live-run', expect.objectContaining({
    model: 'chosen-model', status: 'running', subAction: '等待模型输出',
  }), 'created']);
  const activity = () => f.liveHeartbeat.mock.calls.flatMap(call => call[4] ? [call[4]] : []);
  expect(activity().map(item => item.liveDetail)).toEqual(['Codex · 等待模型输出']);
  f.liveHeartbeat.mockRejectedValueOnce(new Error('optional activity update unavailable'));
  const thinking: AgentEvent = { type: 'thinking', data: {} };
  emit!(thinking);
  await vi.advanceTimersByTimeAsync(1);
  emit!(thinking);
  expect(activity()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(5_000);
  const now = Date.now();
  emit!(thinking);
  expect(activity()).toHaveLength(3);
  expect(activity().at(-1)).toEqual({ liveDetail: 'Codex · 分析代码与规则中', liveActivityAt: Math.floor(now / 1_000) });
  emit!(DONE);
  await vi.advanceTimersByTimeAsync(0);
  expect(onSessionChanged.mock.lastCall).toEqual(['scope-1', 'live-run', expect.objectContaining({
    model: 'chosen-model', status: 'completed', subAction: '分析代码与规则中', lastActiveAt: now,
  }), 'finished']);
});

it('omits unsanitized model secrets from persisted session entries', async ({ onTestFinished }) => {
  const f = setup();
  const onSessionChanged = vi.fn();
  f.deps.resolveSessionExecution.mockReturnValueOnce({ engine: 'pi', model: 'sk-1234567890abcdef' });
  f.addRun(step('secret-model-run'));
  const scheduler = startMekaAutoReviewScheduler({ ...f.deps, onSessionChanged });
  onTestFinished(() => scheduler.stop());
  await vi.advanceTimersByTimeAsync(0);
  const created = onSessionChanged.mock.calls.find(call => call[3] === 'created')?.[2];
  expect(created).toBeDefined();
  expect(created).not.toHaveProperty('model');
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it('scans on a timer, caps concurrent claims at default five and suppresses duplicate run IDs across scans', async () => {
  const f = setup();
  f.onSend.mockImplementation(() => {});
  f.addRun(step('first'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.claim).toHaveBeenCalledTimes(1);
  for (const runId of ['second', 'third', 'fourth', 'fifth', 'sixth']) f.addRun(step(runId));
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(f.psb.listClaimable).toHaveBeenCalledTimes(2);
  expect(f.psb.claim.mock.calls.map(([run]) => run.runId)).toEqual(['first', 'second', 'third', 'fourth', 'fifth']);
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(f.psb.claim).toHaveBeenCalledTimes(5);
  expect(f.deps.onActiveSlotsChanged.mock.calls).toEqual([[1], [2], [3], [4], [5]]);
  await scheduler.stop();
  expect(f.deps.onActiveSlotsChanged.mock.calls).toEqual([[1], [2], [3], [4], [5], [4], [3], [2], [1], [0]]);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(5);
});

it('skips scans while disabled or signed out and clamps concurrency to eight', async () => {
  const f = setup();
  f.settingsChanged({ enabled: false, maxConcurrency: 12 });
  f.onSend.mockImplementation(() => {});
  for (let index = 0; index < 9; index++) f.addRun(step(String(index)));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(f.psb.listClaimable).not.toHaveBeenCalled();
  f.settingsChanged({ enabled: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.claim).toHaveBeenCalledTimes(8);
  f.signedOut();
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(f.psb.listClaimable).toHaveBeenCalledTimes(1);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(8);
  await scheduler.stop();
});

it.each([
  [409, 'BASE_UNAVAILABLE', 'BASE_UNAVAILABLE'],
  [503, 'EXECUTOR_UNAVAILABLE', 'EXECUTOR_UNAVAILABLE'],
  [503, undefined, 'HTTP_503'],
] as const)('backs off workspace preparation HTTP %i (%s) and reports %s', async (status, code, failureCode) => {
  const f = setup();
  const run = step('first');
  f.addRun(run);
  const detail = `HTTP ${status} · Node temporarily unavailable`;
  f.psb.prepareWorkspace.mockRejectedValueOnce(new MekaAutoReviewPsbHttpError(status, code, detail));
  f.psb.reportFallbackFailure.mockResolvedValueOnce('release');
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledExactlyOnceWith(run, { token: 'lease-first', attemptId: 'attempt-1' }, {
    reason: 'prepare_workspace_failed', failureCode, transientInfra: true,
    errorMessage: `准备审查工作区失败 · ${detail} · 等待审查节点恢复或释放占用的工作区后重试`,
  }, expect.any(AbortSignal));
  expect(f.psb.releaseLease).not.toHaveBeenCalled();
  expect(f.psb.releaseWorkspace).not.toHaveBeenCalled();
  expect(f.createSession).not.toHaveBeenCalled();

  f.addRun(step('second'));
  for (let elapsed = 0; elapsed < 29; elapsed++) {
    f.settingsChanged({});
    await vi.advanceTimersByTimeAsync(1_000);
  }
  expect(f.psb.listClaimable).toHaveBeenCalledTimes(1);
  expect(f.psb.claim).toHaveBeenCalledTimes(1);
  expect(scheduler.getWorkspaceError('scope-1')).toContain(detail);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.psb.claim.mock.calls.map(([candidate]) => candidate.runId)).toEqual(['first', 'first']);
  expect(f.createSession).toHaveBeenCalledTimes(1);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  expect(scheduler.getWorkspaceError('scope-1')).toBeNull();
  await scheduler.stop();
});

it('releases the lease directly when PSB cannot acknowledge an infrastructure fallback', async () => {
  const f = setup();
  f.addRun(step('first'));
  f.psb.prepareWorkspace.mockRejectedValueOnce(new MekaAutoReviewPsbHttpError(503, undefined, 'HTTP 503'));
  f.psb.reportFallbackFailure.mockRejectedValue(new MekaAutoReviewPsbHttpError(503, undefined, 'HTTP 503'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(23_000);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledTimes(6);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  expect(f.psb.claim).toHaveBeenCalledTimes(1);
  await scheduler.stop();
});

it('renews at 15 seconds, avoids overlapping renewals and aborts if the lease is lost', async () => {
  const f = setup();
  const renewal = Promise.withResolvers<MekaAutoReviewHeartbeatResult>();
  f.psb.heartbeat.mockReturnValueOnce(renewal.promise);
  f.onSend.mockImplementation(() => {});
  f.addRun(step('review'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(14_999);
  expect(f.psb.heartbeat).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(f.psb.heartbeat).toHaveBeenCalledTimes(1);
  expect(f.psb.heartbeat.mock.calls[0].slice(0, 2)).toEqual([
    step('review'), { token: 'lease-review', attemptId: 'attempt-1' },
  ]);
  f.psb.readAttemptResult.mockResolvedValueOnce({ reported: false });
  renewal.resolve({ owned: false, superseded: false, code: 'LEASE_LOST' });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledWith(
    step('review'), expect.anything(), { reason: 'lease_lost' }, expect.any(AbortSignal),
    { engine: 'codex', model: 'chosen-model' },
  );
  expect(f.closeSession).toHaveBeenCalledTimes(1);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.psb.heartbeat).toHaveBeenCalledTimes(1);
  await scheduler.stop();
});

it('retries one transient renewal failure without aborting and starts fresh on the next heartbeat', async () => {
  const f = setup();
  f.addRun(step('review'));
  f.onSend.mockImplementation(() => {});
  f.psb.heartbeat.mockRejectedValueOnce(new Error('Network disconnected'))
    .mockResolvedValueOnce({ owned: true })
    .mockRejectedValueOnce(new DOMException('Renewal timed out', 'TimeoutError'))
    .mockResolvedValueOnce({ owned: true });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS + HEARTBEAT_RETRY_MS - 1);
  expect(f.psb.heartbeat).toHaveBeenCalledTimes(1);
  expect(f.psb.prepareWorkspace.mock.calls[0][2].aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.psb.heartbeat).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS + HEARTBEAT_RETRY_MS);
  expect(f.psb.heartbeat).toHaveBeenCalledTimes(4);
  expect(f.closeSession).not.toHaveBeenCalled();
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await scheduler.stop();
});

it.each(['retry exhaustion', 'retry denied', 'first renewal denied'] as const)('aborts with lease_lost after %s', async outcome => {
  const f = setup();
  f.addRun(step('review'));
  f.onSend.mockImplementation(() => {});
  f.psb.readAttemptResult.mockResolvedValue({ reported: false });
  if (outcome === 'first renewal denied') {
    f.psb.heartbeat.mockResolvedValueOnce({ owned: false, superseded: false, code: 'LEASE_LOST' });
  } else {
    f.psb.heartbeat.mockRejectedValueOnce(new Error('Network disconnected'));
    if (outcome === 'retry denied') f.psb.heartbeat.mockResolvedValueOnce({ owned: false, superseded: false, code: 'LEASE_LOST' });
    else f.psb.heartbeat.mockRejectedValue(new Error('Network still disconnected'));
  }
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  const signal = f.psb.prepareWorkspace.mock.calls[0][2];
  if (outcome !== 'first renewal denied') {
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(outcome === 'retry exhaustion' ? 44_000 : HEARTBEAT_RETRY_MS);
  }
  expect(signal.aborted).toBe(true);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledExactlyOnceWith(
    step('review'), expect.anything(), {
      reason: 'lease_lost', ...(outcome !== 'first renewal denied' && {
        errorMessage: outcome === 'retry exhaustion' ? 'Network still disconnected' : 'Network disconnected',
      }),
    }, expect.any(AbortSignal), { engine: 'codex', model: 'chosen-model' },
  );
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(HEARTBEAT_RETRY_MS);
  expect(f.psb.heartbeat).toHaveBeenCalledTimes(outcome === 'retry exhaustion' ? 6 : outcome === 'retry denied' ? 2 : 1);
  await scheduler.stop();
});

it.each(['completion', 'stop'] as const)('cancels a scheduled lease retry on %s', async event => {
  const f = setup();
  f.addRun(step('review'));
  let finishSession = () => {};
  f.onSend.mockImplementation(emit => { finishSession = () => emit(DONE); });
  f.psb.heartbeat.mockRejectedValueOnce(new Error('Network disconnected'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  const renewalSignal = f.psb.heartbeat.mock.calls[0][2];
  expect(renewalSignal.aborted).toBe(false);
  if (event === 'completion') finishSession();
  else await scheduler.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(renewalSignal.aborted).toBe(true);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(HEARTBEAT_RETRY_MS);
  expect(f.psb.heartbeat).toHaveBeenCalledTimes(1);
  await scheduler.stop();
});

it.each([true, false])('passes the selected ACP provider and fast mode %s into the session', async fastMode => {
  const f = setup();
  f.addRun(step('review'));
  f.deps.resolveSessionExecution.mockResolvedValue({
    engine: 'acp', model: 'chosen-model', providerId: 'acp-plugin:foo:bar', reasoningEffort: 'high', fastMode,
  });
  f.deps.sessionRunnerDeps.resolveExecution = () => ({
    model: 'default-model', effort: 'low', providerId: 'fixture-provider', fastMode: !fastMode,
  });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    agentKind: 'acp', model: 'chosen-model', providerId: 'acp-plugin:foo:bar', effort: 'high', fastMode,
  }), expect.any(AbortSignal));
  await scheduler.stop();
});

it.each([
  { engine: 'acp', selected: 'selected-device', expected: 'selected-device' },
  { engine: 'acp', selected: null, expected: undefined },
  { engine: 'acp', selected: undefined, expected: 'default-device' },
  { engine: 'codex', selected: 'selected-device', expected: undefined },
] as const)('starts a $engine session with device $expected for selection $selected', async ({ engine, selected, expected }) => {
  const f = setup();
  f.addRun(step('review'));
  f.deps.resolveSessionExecution.mockResolvedValue({ engine, agentDeviceId: selected });
  f.deps.sessionRunnerDeps.resolveExecution = () => ({
    model: 'default-model', effort: 'low', providerId: 'acp-plugin:foo:bar', agentDeviceId: 'default-device',
  });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.createSession).toHaveBeenCalledOnce();
  const [input] = f.createSession.mock.calls[0];
  expect(input).toMatchObject({ agentKind: engine, remoteHostId: 'psb:session-review' });
  expect(input.agentDeviceId).toBe(expected);
  await scheduler.stop();
});

it('passes the PSB title and round to each fresh session, then updates the existing submission through the shared entry', async () => {
  const f = setup();
  const first = step('run');
  const fix = step('run', 'pending_fix');
  const publish = { runId: 'run', action: 'updating_submission', jiraKey: 'TEST-42', reviewers: ['reviewer@example.test'] } as const;
  const resolveLaunch = f.psb.issueMcpToken.getMockImplementation()!;
  f.psb.issueMcpToken.mockImplementation(async (...args) => {
    const [, phase, attemptId] = args;
    const round = attemptId === 'attempt-3' ? 2 : 1;
    return { ...await resolveLaunch(...args), round, submissionTitle: 'TEST-42 修复提交单\n调整空值处理',
      liveStep: phase === 'fix' ? 'ai_fixing' : round === 1 ? 'ai_first_review' : 'ai_re_review' };
  });
  f.addRun(first);
  for (const next of [fix, first, publish]) {
    f.psb.readAttemptResult.mockImplementationOnce(async () => {
      f.addRun(next);
      return { reported: true, workspaceDisposition: 'retain' };
    });
  }
  f.deps.publishViaUnifiedMekaSubmit.mockImplementationOnce(async ({ confirmationToken }) => {
    const binding = { ...f.publishTarget, targetScopeHash: targetScopeHash(f.publishTarget) };
    const target = { jiraKey: publish.jiraKey, reviewers: [...publish.reviewers] };
    const claim = f.confirmationStore.claim(confirmationToken, binding, target, false);
    expect(claim).toBeDefined();
    expect(f.confirmationStore.consume(claim!, false)).toBe(true);
    expect(f.confirmationStore.claim(confirmationToken, binding, target, false)).toBeUndefined();
    return { kind: 'success', revision: '2' };
  });
  const scheduler = f.start();
  const workspace = await vi.advanceTimersByTimeAsync(0).then(() => f.workspaces.get('run'));
  await vi.advanceTimersByTimeAsync(100);
  const sessions = f.createSession.mock.calls.map(([input]) => input);
  expect(sessions).toHaveLength(3);
  expect(new Set(sessions.map(input => input.id)).size).toBe(3);
  expect(sessions.map(input => input.title)).toEqual([
    'Meka自动化审查(1)：TEST-42 修复提交单 调整空值处理',
    'Meka自动化修改(1)：TEST-42 修复提交单 调整空值处理',
    'Meka自动化审查(2)：TEST-42 修复提交单 调整空值处理',
  ]);
  for (const input of sessions) {
    expect(input).toMatchObject({ agentKind: 'codex', model: 'chosen-model', effort: 'high', remoteHostId: 'psb:session-run',
      userPrompt: 'PSB system prompt' });
    expect(f.closeSession).toHaveBeenCalledWith(input.id);
  }
  expect(f.psb.issueMcpToken.mock.calls.map(([, phase, attemptId]) => [phase, attemptId])).toEqual([
    ['review', 'attempt-1'], ['fix', 'attempt-2'], ['review', 'attempt-3'],
  ]);
  expect(f.deps.resolveSessionExecution).toHaveBeenCalledTimes(3);
  expect(workspace).toBeDefined();
  expect(f.deps.confirmations.issueAutomationConfirmation).toHaveBeenCalledWith(f.publishTarget, {
    runId: publish.runId, jiraKey: publish.jiraKey, reviewers: publish.reviewers,
  });
  expect(f.deps.publishViaUnifiedMekaSubmit).toHaveBeenCalledExactlyOnceWith({
    run: publish, workspace, confirmationToken: expect.any(String), signal: expect.any(AbortSignal),
  });
  expect(f.psb.reportPublishResult).toHaveBeenCalledWith(
    publish, expect.anything(), { kind: 'success', revision: '2' }, expect.any(AbortSignal),
  );
  expect(f.liveHeartbeat.mock.calls.flatMap(([, , , step, activity]) => activity ? [] : [step])).toEqual([
    'starting_session', 'ai_first_review', 'starting_session', 'ai_fixing', 'starting_session', 'ai_re_review', 'writing_back', 'updating_submission',
  ]);
  expect(f.psb.releaseWorkspace).toHaveBeenCalledExactlyOnceWith(publish, expect.anything(), workspace, expect.any(AbortSignal));
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(4);
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await scheduler.stop();
});

it.each(['missing_report', 'timeout', 'crashed'] as const)('records %s when the session did not report to PSB', async reason => {
  const f = setup();
  f.addRun(step('failed'));
  f.psb.readAttemptResult.mockResolvedValue({ reported: false });
  if (reason === 'timeout') f.onSend.mockImplementation(emit => {
    setTimeout(() => emit({ type: 'thinking', data: { text: 'Progress' } }), 4 * 60_000);
    setTimeout(() => emit({ type: 'thinking', data: { text: 'Progress' } }), 8 * 60_000);
    setTimeout(() => emit({ type: 'thinking', data: { text: 'Progress' } }), 12 * 60_000);
  });
  if (reason === 'crashed') f.onSend.mockImplementation(() => { throw new Error('Agent crashed'); });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(reason === 'timeout' ? 15 * 60_000 : 0);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledExactlyOnceWith(
    step('failed'), expect.anything(), { reason, errorMessage: expect.stringContaining(
      reason === 'crashed' ? 'Agent crashed' : reason === 'timeout' ? '超过 15 分钟' : '尚未收到结果',
    ) }, expect.any(AbortSignal), { engine: 'codex', model: 'chosen-model' },
  );
  expect(f.closeSession).toHaveBeenCalledTimes(1);
  expect(f.psb.releaseWorkspace).toHaveBeenCalledTimes(1);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  await scheduler.stop();
});

it.each(['prepareWorkspace', 'issueMcpToken'] as const)('logs and reports a redacted %s failure', async method => {
  const f = setup();
  const run = step('failed');
  f.addRun(run);
  f.psb[method].mockRejectedValueOnce(Object.assign(new Error('Request rejected lease-failed'), { code: 'EACCES' }));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.deps.sessionRunnerDeps.log.warn).toHaveBeenCalledWith('Automatic review step failed · EACCES · Request rejected [redacted]');
  if (method === 'issueMcpToken') {
    expect(f.psb.reportFallbackFailure).toHaveBeenCalledExactlyOnceWith(run, expect.anything(), {
      reason: 'crashed', errorMessage: expect.stringContaining('EACCES · Request rejected [redacted] · 检查服务连接和本次执行记录后重试'),
    }, expect.any(AbortSignal), { engine: 'codex', model: 'chosen-model' });
  } else {
    expect(f.psb.reportFallbackFailure).toHaveBeenCalledExactlyOnceWith(run, expect.anything(), {
      reason: 'crashed', errorMessage: expect.stringContaining('EACCES · Request rejected [redacted] · 检查服务连接和本次执行记录后重试'),
    }, expect.any(AbortSignal));
  }
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  await scheduler.stop();
});

it('retries a temporary PSB failure before releasing the prepared workspace and lease', async () => {
  const f = setup();
  const run = step('failed', 'pending_fix');
  const failure = new Error('PSB unreachable for lease-failed');
  f.addRun(run);
  f.psb.readAttemptResult.mockResolvedValue({ reported: false });
  f.psb.reportFallbackFailure.mockRejectedValue(failure);
  f.psb.releaseWorkspace.mockRejectedValue(failure);
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(26_000);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledTimes(6);
  expect(f.psb.releaseWorkspace).toHaveBeenCalledTimes(3);
  expect(f.psb.releaseWorkspace).toHaveBeenLastCalledWith(run, expect.anything(), f.workspaces.get(run.runId), expect.any(AbortSignal));
  expect(f.psb.releaseWorkspace.mock.invocationCallOrder[0]).toBeGreaterThan(f.psb.reportFallbackFailure.mock.invocationCallOrder[5]);
  expect(f.psb.releaseLease.mock.invocationCallOrder[0]).toBeGreaterThan(f.psb.releaseWorkspace.mock.invocationCallOrder[0]);
  expect(f.deps.sessionRunnerDeps.log.warn).toHaveBeenCalledWith('Could not release automatic review workspace · PSB unreachable for [redacted]');
  await scheduler.stop();
});

it('releases the workspace when PSB reports a terminal review result', async () => {
  const f = setup();
  f.addRun(step('passed'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.releaseWorkspace).toHaveBeenCalledTimes(1);
  expect(f.closeSession.mock.invocationCallOrder[0]).toBeLessThan(f.psb.releaseWorkspace.mock.invocationCallOrder[0]);
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await scheduler.stop();
});

it('starts the session even when optional heartbeat fails and tells the agent how much context was omitted', async () => {
  const f = setup();
  f.addRun(step('review'));
  f.workspaces.set('review', { workspaceId: 'space-review', psbRemoteHostId: 'psb:session-review', workingDir: '/psb-remote/test',
    includedContextCount: 3, omittedContextCount: 2 });
  f.liveHeartbeat.mockRejectedValueOnce(new Error('Optional field unavailable'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.liveHeartbeat).toHaveBeenCalledWith(
    step('review'), expect.anything(), expect.any(AbortSignal), 'starting_session', undefined, { engine: 'codex', model: 'chosen-model' },
  );
  const session = await f.createSession.mock.results[0].value;
  expect(session.send).toHaveBeenCalledWith(expect.stringContaining('contains 3 related submissions as read-only reference. 2 were omitted'), expect.anything());
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await scheduler.stop();
});

it.each(['no_changes', 'baseline_drift', 'exclusive_lock', 'failure'] as const)('reports the %s publish receipt and releases the temporary workspace', async kind => {
  const f = setup();
  const run = { runId: 'publish', action: 'updating_submission', jiraKey: 'TEST-42', reviewers: ['reviewer@example.test'] } as const;
  f.addRun(run);
  f.deps.publishViaUnifiedMekaSubmit.mockResolvedValue({ kind });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.reportPublishResult).toHaveBeenCalledExactlyOnceWith(run, expect.anything(), { kind }, expect.any(AbortSignal));
  expect(f.psb.releaseWorkspace).toHaveBeenCalledTimes(1);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  expect(f.createSession).not.toHaveBeenCalled();
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await scheduler.stop();
});

it.each(['disable', 'stop'] as const)('aborts and drains an in-flight attempt on %s', async method => {
  const f = setup();
  f.addRun(step('in-flight'));
  f.onSend.mockImplementation(() => {});
  f.psb.readAttemptResult.mockResolvedValue({ reported: false });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  const signal = f.psb.prepareWorkspace.mock.calls[0][2];
  if (method === 'disable') f.settingsChanged({ enabled: false });
  else await scheduler.stop();
  expect(signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledWith(
    step('in-flight'), expect.anything(), { reason: 'aborted' }, expect.any(AbortSignal), { engine: 'codex', model: 'chosen-model' },
  );
  expect(f.psb.reportFallbackFailure.mock.calls[0][3].aborted).toBe(false);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  expect(f.psb.heartbeat).not.toHaveBeenCalled();
  expect(f.deps.onActiveSlotsChanged.mock.calls).toEqual([[1], [0]]);
  await scheduler.stop();
  expect(f.unsubscribe).toHaveBeenCalledTimes(1);
});

it('cleans up a claim that succeeds during stop without preparing its workspace', async () => {
  const f = setup();
  const pending = Promise.withResolvers<Awaited<ReturnType<MekaAutoReviewPsbPort['claim']>>>();
  const run = step('late');
  f.addRun(run);
  f.psb.claim.mockReturnValueOnce(pending.promise);
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  const stopped = scheduler.stop();
  expect(f.psb.claim.mock.calls[0][1].aborted).toBe(true);
  const lease = { token: 'late-lease', attemptId: 'late-attempt' };
  pending.resolve({ run, lease });
  await stopped;
  expect(f.psb.prepareWorkspace).not.toHaveBeenCalled();
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledWith(run, lease, { reason: 'aborted' }, expect.any(AbortSignal));
  expect(f.psb.releaseLease).toHaveBeenCalledWith(run, lease, expect.any(AbortSignal));
});

it('retries a publish receipt without publishing twice and preserves it for fallback reconciliation', async () => {
  const f = setup();
  const run = { runId: 'publish', action: 'updating_submission', jiraKey: 'TEST-42', reviewers: ['reviewer@example.test'] } as const;
  f.addRun(run);
  f.psb.reportPublishResult.mockRejectedValue(new Error('PSB disconnected'));
  f.psb.reportFallbackFailure.mockResolvedValueOnce('retain');
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(23_000);
  expect(f.deps.publishViaUnifiedMekaSubmit).toHaveBeenCalledTimes(1);
  expect(f.psb.reportPublishResult).toHaveBeenCalledTimes(6);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledWith(
    run, expect.anything(), { reason: 'publish_report_failed', failureCode: 'psb_unavailable', transientInfra: true,
      errorMessage: expect.stringContaining('PSB disconnected'),
      receipt: { kind: 'success', revision: '2' } }, expect.any(AbortSignal),
  );
  expect(f.psb.releaseWorkspace).not.toHaveBeenCalled();
  expect(f.psb.releaseLease).not.toHaveBeenCalled();
  await scheduler.stop();
});

it('keeps a writeback sandbox when publication disconnects and PSB cannot acknowledge fallback', async () => {
  const f = setup();
  const run = { runId: 'publish', action: 'updating_submission', jiraKey: 'TEST-42', reviewers: ['reviewer@example.test'] } as const;
  f.addRun(run);
  f.deps.publishViaUnifiedMekaSubmit.mockRejectedValueOnce(new Error('Connection reset'));
  f.psb.reportFallbackFailure.mockRejectedValue(new MekaAutoReviewPsbHttpError(503, undefined, 'HTTP 503'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(23_000);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledTimes(6);
  expect(f.psb.reportFallbackFailure).toHaveBeenLastCalledWith(run, expect.anything(), expect.objectContaining({
    failureCode: 'psb_unavailable', transientInfra: true,
  }), expect.any(AbortSignal));
  expect(f.psb.releaseWorkspace).not.toHaveBeenCalled();
  expect(f.psb.releaseLease).toHaveBeenCalledOnce();
  await scheduler.stop();
});

it.each(['readAttemptResult', 'reportPublishResult'] as const)('recovers %s after 15 seconds of HTTP 503 without re-executing work', async method => {
  const f = setup();
  const run = method === 'readAttemptResult' ? step('review')
    : { runId: 'publish', action: 'updating_submission', jiraKey: 'TEST-42', reviewers: ['reviewer@example.test'] } as const;
  f.addRun(run);
  for (let attempt = 0; attempt < 4; attempt++) {
    f.psb[method].mockRejectedValueOnce(new MekaAutoReviewPsbHttpError(503, undefined, 'HTTP 503'));
  }
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(14_999);
  expect(f.psb[method]).toHaveBeenCalledTimes(4);
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.psb[method]).toHaveBeenCalledTimes(5);
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  expect(f.psb.claim).toHaveBeenCalledOnce();
  expect(f.createSession).toHaveBeenCalledTimes(method === 'readAttemptResult' ? 1 : 0);
  expect(f.deps.publishViaUnifiedMekaSubmit).toHaveBeenCalledTimes(method === 'reportPublishResult' ? 1 : 0);
  await scheduler.stop();
});

it('does not retry a result check or status write rejected with HTTP 409', async () => {
  const f = setup();
  f.addRun(step('review'));
  const conflict = new MekaAutoReviewPsbHttpError(409, undefined, 'HTTP 409');
  f.psb.readAttemptResult.mockRejectedValueOnce(conflict);
  f.psb.reportFallbackFailure.mockImplementationOnce(async run => {
    f.runs.delete(run.runId);
    throw conflict;
  });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(25_000);
  expect(f.psb.readAttemptResult).toHaveBeenCalledOnce();
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledOnce();
  await scheduler.stop();
});

it('releases the occupied slot after a hung session close reaches its deadline', async () => {
  const f = setup();
  f.addRun(step('review'));
  f.closeSession.mockReturnValueOnce(new Promise(() => {}));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(9_999);
  expect(f.deps.onActiveSlotsChanged.mock.calls).toEqual([[1]]);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.deps.onActiveSlotsChanged.mock.calls).toEqual([[1], [0]]);
  expect(f.psb.releaseLease).toHaveBeenCalledOnce();
  await scheduler.stop();
});

it('starts an immediate renewal after network recovery during a lease backoff', async () => {
  const f = setup();
  f.addRun(step('review'));
  f.onSend.mockImplementation(() => {});
  f.psb.heartbeat.mockRejectedValueOnce(new Error('Network disconnected'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  expect(f.psb.heartbeat).toHaveBeenCalledOnce();
  scheduler.recover();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.heartbeat).toHaveBeenCalledTimes(2);
  expect(f.psb.prepareWorkspace.mock.calls[0][2].aborted).toBe(false);
  await scheduler.stop();
});

it.each(['cooldown', 'recovery signal'] as const)('preserves the queue during a quota circuit and resumes after %s', async recovery => {
  const f = setup();
  f.settingsChanged({ maxConcurrency: 1 });
  f.addRun(step('quota'));
  f.addRun(step('queued'));
  f.psb.readAttemptResult.mockResolvedValueOnce({ reported: false });
  f.onSend.mockImplementationOnce(emit => emit({
    type: 'error', source: 'codex', data: { message: 'Request rejected', errorStatus: 429, codexErrorInfo: 'usageLimitExceeded', isTerminal: true },
  }));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledExactlyOnceWith(step('quota'), expect.anything(), {
    reason: 'crashed', failureCode: 'quota_exhausted', keepPending: true,
    errorMessage: expect.stringContaining('补充额度或更换模型'),
  }, expect.any(AbortSignal), { engine: 'codex', model: 'chosen-model' });
  expect(f.psb.claim).toHaveBeenCalledOnce();
  expect(scheduler.getWorkspaceError('scope-1')).toContain('模型余额或额度不足');
  if (recovery === 'recovery signal') scheduler.recover({ model: true });
  await vi.advanceTimersByTimeAsync(2);
  expect(f.psb.claim).toHaveBeenCalledTimes(2);
  expect(f.psb.claim).toHaveBeenLastCalledWith(step('queued'), expect.any(AbortSignal));
  expect(scheduler.getWorkspaceError('scope-1')).toBeNull();
  await scheduler.stop();
});

it('reports a rate limit as transient and deprioritizes that model on the next grouped attempt', async () => {
  const f = setup();
  f.settingsChanged({ maxConcurrency: 1, modelSelection: { modelGroup: 'group' } });
  f.addRun(step('limited'));
  f.psb.readAttemptResult.mockResolvedValueOnce({ reported: false });
  f.onSend.mockImplementationOnce(emit => emit({
    type: 'error', source: 'codex', data: { message: 'Too many requests', errorStatus: 429, isTerminal: true },
  }));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledWith(step('limited'), expect.anything(), {
    reason: 'crashed', failureCode: 'rate_limited', transientInfra: true, errorMessage: expect.stringContaining('模型服务已限流'),
  }, expect.any(AbortSignal), { engine: 'codex', model: 'chosen-model' });
  f.addRun(step('retry'));
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(f.deps.resolveSessionExecution).toHaveBeenLastCalledWith(expect.anything(), expect.any(AbortSignal),
    new Set([JSON.stringify(['codex', undefined, 'chosen-model', null])]));
  expect(scheduler.getWorkspaceError('scope-1')).toBeNull();
  await scheduler.stop();
});

it('aborts after five minutes without events and returns the slot with a transient fallback', async () => {
  const f = setup();
  f.addRun(step('silent'));
  f.onSend.mockImplementation(() => {});
  f.psb.readAttemptResult.mockResolvedValueOnce({ reported: false });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(299_999);
  expect(f.closeSession).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.deps.onActiveSlotsChanged.mock.calls).toEqual([[1], [0]]);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledExactlyOnceWith(step('silent'), expect.anything(), {
    reason: 'timeout', failureCode: 'no_output_timeout', transientInfra: true, errorMessage: expect.stringContaining('连续 5 分钟无输出'),
  }, expect.any(AbortSignal), { engine: 'codex', model: 'chosen-model' });
  await scheduler.stop();
});

it('reports remote_runtime_unavailable without transientInfra or model circuit break when Pi startup fails on PSB 1011', async () => {
  const f = setup();
  f.addRun(step('bundle'));
  f.psb.readAttemptResult.mockResolvedValueOnce({ reported: false });
  f.createSession.mockRejectedValueOnce(new Error(
    'pi process exited (code=null, signal=null): execStream failed: [PSB_TUNNEL_UNREACHABLE] tunnel closed (1011): [PSB_AT_BUNDLE_UNAVAILABLE] CDN 请求失败: fetch failed (timeout)',
  ));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledExactlyOnceWith(step('bundle'), expect.anything(), {
    reason: 'crashed',
    failureCode: 'remote_runtime_unavailable',
    errorMessage: expect.stringMatching(/远端审查节点的 AI 运行时准备失败.*\[PSB_AT_BUNDLE_UNAVAILABLE\].*切换其他引擎后重试/),
  }, expect.any(AbortSignal), { engine: 'codex', model: 'chosen-model' });
  expect(f.psb.reportFallbackFailure.mock.calls[0]?.[2]).not.toHaveProperty('transientInfra');
  expect(f.psb.reportFallbackFailure.mock.calls[0]?.[2]).not.toHaveProperty('keepPending');
  expect(scheduler.getWorkspaceError('scope-1')).toBeNull();
  await scheduler.stop();
});

it('tracks resolved default-route providerId and model across token, heartbeats and fallback', async () => {
  const f = setup();
  f.deps.resolveSessionExecution.mockReturnValueOnce({ engine: 'pi' });
  f.deps.sessionRunnerDeps.resolveExecution = () => ({ model: 'default-pi-model', effort: 'low' as const, providerId: 'anthropic' });
  f.onSend.mockImplementation(() => {});
  f.psb.readAttemptResult.mockResolvedValueOnce({ reported: false });
  f.addRun(step('default-route'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  expect(f.psb.issueMcpToken).toHaveBeenCalledWith(
    step('default-route'), 'review', 'attempt-1', expect.anything(), expect.any(AbortSignal),
    { engine: 'pi' },
  );
  const resolvedMeta = { engine: 'pi', providerId: 'anthropic', model: 'default-pi-model' };
  expect(f.liveHeartbeat.mock.calls.some(call => call[3] === 'starting_session' && call[5]?.engine === 'pi' && !call[5]?.model)).toBe(true);
  expect(f.liveHeartbeat.mock.calls.some(call => call[4] && call[5]?.providerId === 'anthropic' && call[5]?.model === 'default-pi-model')).toBe(true);
  expect(f.psb.heartbeat).toHaveBeenCalledWith(
    step('default-route'), expect.anything(), expect.any(AbortSignal), undefined, undefined, resolvedMeta,
  );
  f.settingsChanged({ enabled: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledWith(
    step('default-route'), expect.anything(), { reason: 'aborted' }, expect.any(AbortSignal), resolvedMeta,
  );
  await scheduler.stop();
});

it('reports resolved default-route metadata when createSession throws before onSessionCreated', async () => {
  const f = setup();
  f.deps.resolveSessionExecution.mockReturnValueOnce({ engine: 'claude-code' });
  f.deps.sessionRunnerDeps.resolveExecution = () => ({ model: 'claude-opus-4-6', effort: 'low' as const, providerId: 'anthropic' });
  f.createSession.mockRejectedValueOnce(new Error('sandbox unavailable'));
  f.psb.readAttemptResult.mockResolvedValueOnce({ reported: false });
  f.addRun(step('create-failed'));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.issueMcpToken).toHaveBeenCalledWith(
    step('create-failed'), 'review', 'attempt-1', expect.anything(), expect.any(AbortSignal),
    { engine: 'claude-code' },
  );
  expect(f.psb.reportFallbackFailure).toHaveBeenCalledWith(
    step('create-failed'), expect.anything(), expect.objectContaining({ reason: 'crashed' }), expect.any(AbortSignal),
    { engine: 'claude-code', providerId: 'anthropic', model: 'claude-opus-4-6' },
  );
  await scheduler.stop();
});

it('releases workspace and lease without reporting crashed when issueMcpToken returns HTTP 409', async () => {
  const f = setup();
  const run = step('conflict');
  f.addRun(run);
  f.psb.issueMcpToken.mockRejectedValueOnce(new MekaAutoReviewPsbHttpError(
    409, 'INVALID_STATE', 'HTTP 409 · INVALID_STATE · run paused lease-conflict', 'run paused',
  ));
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  expect(f.psb.releaseWorkspace).toHaveBeenCalledExactlyOnceWith(run, expect.anything(), f.workspaces.get(run.runId) ?? expect.objectContaining({ workspaceId: 'space-conflict' }), expect.any(AbortSignal));
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  expect(f.psb.listClaimable).toHaveBeenCalledTimes(1);
  expect(f.createSession).not.toHaveBeenCalled();
  expect(f.deps.sessionRunnerDeps.log.warn).toHaveBeenCalledWith(
    'Automatic review token rejected with HTTP 409 · PSB automation request failed · HTTP 409 · INVALID_STATE · run paused [redacted]',
  );
  await scheduler.stop();
});

it('cools down per-runId HTTP 409 conflicts (30s then 60s), clears on token success, and clears when leaving the queue', async () => {
  const f = setup();
  const conflict = () => new MekaAutoReviewPsbHttpError(
    409, 'INVALID_STATE', 'HTTP 409 · INVALID_STATE · run paused', 'run paused',
  );
  const run = step('conflict-cooldown');
  f.addRun(run);
  f.psb.issueMcpToken
    .mockRejectedValueOnce(conflict())
    .mockRejectedValueOnce(conflict());
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.claim).toHaveBeenCalledTimes(1);
  expect(f.psb.prepareWorkspace).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(29_999);
  expect(f.psb.claim).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.psb.claim).toHaveBeenCalledTimes(2);
  expect(f.psb.prepareWorkspace).toHaveBeenCalledTimes(2);

  await vi.advanceTimersByTimeAsync(59_999);
  expect(f.psb.claim).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.psb.claim).toHaveBeenCalledTimes(3);
  expect(f.psb.issueMcpToken).toHaveBeenCalledTimes(3);

  f.addRun(run);
  f.psb.issueMcpToken.mockRejectedValueOnce(conflict());
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(f.psb.claim).toHaveBeenCalledTimes(4);

  await vi.advanceTimersByTimeAsync(29_999);
  expect(f.psb.claim).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.psb.claim).toHaveBeenCalledTimes(5);

  f.addRun(run);
  f.psb.issueMcpToken.mockRejectedValueOnce(conflict());
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(f.psb.claim).toHaveBeenCalledTimes(6);

  f.runs.delete(run.runId);
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  f.addRun(run);
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(f.psb.claim).toHaveBeenCalledTimes(7);
  await scheduler.stop();
});

it('notifies server reachability after successful listClaimable and claim calls without breaking on listener errors', async () => {
  const f = setup();
  const onServerReachable = vi.fn()
    .mockImplementationOnce(() => { throw new Error('listener boom'); })
    .mockImplementation(() => {});
  const run = step('reachable');
  f.addRun(run);
  const scheduler = startMekaAutoReviewScheduler({ ...f.deps, onServerReachable });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.listClaimable).toHaveBeenCalledTimes(2);
  expect(f.psb.claim).toHaveBeenCalledTimes(1);
  expect(onServerReachable).toHaveBeenCalledTimes(3);
  expect(f.deps.sessionRunnerDeps.log.warn).toHaveBeenCalledWith('Could not notify PSB reachability · listener boom');
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await scheduler.stop();
});

it('forwards resolved prepareRuntime on review/fix once without drifting, omits agentKind for acp and skips it for publish', async () => {
  const f = setup();
  const reviewRun = step('prep-claude');
  const acpRun = step('prep-acp', 'pending_fix');
  const publishRun = { runId: 'prep-publish', action: 'updating_submission', jiraKey: 'TEST-42', reviewers: ['reviewer@example.test'] } as const;
  f.deps.resolveSessionExecution
    .mockReturnValueOnce({ engine: 'claude-code', providerId: 'anthropic', model: 'claude-opus-4-6' })
    .mockReturnValueOnce({ engine: 'acp', providerId: 'acp-plugin:fixture:agy', model: 'agy-model' });
  f.addRun(reviewRun);
  f.addRun(acpRun);
  f.addRun(publishRun);
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.deps.resolveSessionExecution).toHaveBeenCalledTimes(2);
  expect(f.psb.prepareWorkspace).toHaveBeenCalledTimes(3);
  expect(f.psb.prepareWorkspace.mock.calls).toEqual(expect.arrayContaining([
    [reviewRun, expect.anything(), expect.any(AbortSignal), {
      agentKind: 'claude-code', providerId: 'anthropic', model: 'claude-opus-4-6',
    }],
    [acpRun, expect.anything(), expect.any(AbortSignal), {
      providerId: 'acp-plugin:fixture:agy', model: 'agy-model',
    }],
    [publishRun, expect.anything(), expect.any(AbortSignal)],
  ]));
  await scheduler.stop();
});

it.each([429, 500, 401, 409] as const)('retries heartbeat HTTP %i without aborting the running session', async status => {
  expect(isRetryableHeartbeatError(new MekaAutoReviewPsbHttpError(status, undefined, `HTTP ${status}`))).toBe(true);
  if (status === 429 || status === 500) {
    expect(isRetryablePsbError(new MekaAutoReviewPsbHttpError(status, undefined, `HTTP ${status}`))).toBe(true);
  }
  const f = setup();
  f.addRun(step('retry-status'));
  f.onSend.mockImplementation(() => {});
  f.psb.heartbeat
    .mockRejectedValueOnce(new MekaAutoReviewPsbHttpError(status, undefined, `HTTP ${status}`))
    .mockResolvedValueOnce({ owned: true });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  expect(f.psb.prepareWorkspace.mock.calls[0][2].aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(HEARTBEAT_RETRY_MS);
  expect(f.psb.heartbeat).toHaveBeenCalledTimes(2);
  expect(f.psb.prepareWorkspace.mock.calls[0][2].aborted).toBe(false);
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await scheduler.stop();
});

it.each(['renewLease', 'sendActivity'] as const)('stops cleanly as superseded without fault, fallback, or circuit break via %s', async source => {
  const f = setup();
  const onSessionChanged = vi.fn();
  let emit: ((event: AgentEvent) => void) | undefined;
  f.onSend.mockImplementationOnce(listener => { emit = listener; });
  f.addRun(step('superseded-run'));
  f.psb.readAttemptResult.mockResolvedValue({ reported: false });
  if (source === 'renewLease') {
    f.psb.heartbeat.mockResolvedValueOnce({ owned: false, superseded: true, code: 'LEASE_SUPERSEDED', reason: 'upstream_updated' });
  } else {
    f.liveHeartbeat.mockImplementation(async (_run, _lease, _signal, _step, activity) => activity
      ? { owned: false, superseded: true, code: 'LEASE_SUPERSEDED', reason: 'manual_cancel' }
      : { owned: true });
  }
  const scheduler = startMekaAutoReviewScheduler({ ...f.deps, onSessionChanged });
  await vi.advanceTimersByTimeAsync(source === 'renewLease' ? HEARTBEAT_MS : 1);
  if (source === 'sendActivity') {
    emit?.({ type: 'thinking', data: {} });
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  expect(f.psb.releaseLease).not.toHaveBeenCalled();
  expect(scheduler.getWorkspaceError('scope-1')).toBeNull();
  const finished = onSessionChanged.mock.calls.find(call => call[3] === 'finished');
  expect(finished?.[2]).toMatchObject({
    status: 'superseded',
    subAction: source === 'renewLease' ? '已被新提交取代' : '已取消',
  });
  await scheduler.stop();
});

it('does not hard-abort updating_submission when heartbeat loses ownership or exhausts retries', async () => {
  const f = setup();
  const run = { runId: 'publish-cas', action: 'updating_submission', jiraKey: 'TEST-42', reviewers: ['reviewer@example.test'] } as const;
  const finishPublish = Promise.withResolvers<{ kind: 'baseline_drift' }>();
  let publishSignal: AbortSignal | undefined;
  f.addRun(run);
  f.deps.publishViaUnifiedMekaSubmit.mockImplementationOnce(async ({ signal }) => {
    publishSignal = signal;
    return finishPublish.promise;
  });
  f.psb.heartbeat.mockResolvedValueOnce({ owned: false, superseded: true, code: 'LEASE_SUPERSEDED', reason: 'upstream_updated' });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  expect(publishSignal?.aborted).toBe(false);
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  finishPublish.resolve({ kind: 'baseline_drift' });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.reportPublishResult).toHaveBeenCalledExactlyOnceWith(run, expect.anything(), { kind: 'baseline_drift' }, expect.any(AbortSignal));
  expect(f.psb.releaseWorkspace).toHaveBeenCalledTimes(1);
  await scheduler.stop();
});

it('backs off a poisoned invalid-claim runId without blocking healthy runs and clears on recovery', async () => {
  const f = setup();
  const bad = step('poisoned-run');
  const healthy = step('healthy-run');
  f.addRun(bad);
  f.addRun(healthy);
  let badClaims = 0;
  let healthyClaims = 0;
  let badFixed = false;
  f.psb.claim.mockImplementation(async ({ runId }) => {
    if (runId === bad.runId) {
      badClaims++;
      if (!badFixed) throw new Error('Invalid PSB automation claim · bad metadata');
      f.runs.delete(bad.runId);
      return null;
    }
    healthyClaims++;
    const run = f.runs.get(runId);
    return run ? { run, lease: { token: 'lease-' + runId, attemptId: 'attempt-h-' + healthyClaims } } : null;
  });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(badClaims).toBe(1);
  expect(healthyClaims).toBe(1);
  expect(f.createSession).toHaveBeenCalledTimes(1);
  expect(scheduler.getWorkspaceError('scope-1')).toBeNull();

  f.addRun(healthy);
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(badClaims).toBe(1);
  expect(healthyClaims).toBe(2);

  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(badClaims).toBe(2);

  await vi.advanceTimersByTimeAsync(20_000);
  expect(badClaims).toBe(2);
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(badClaims).toBe(3);

  await vi.advanceTimersByTimeAsync(50_000);
  expect(badClaims).toBe(3);
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(badClaims).toBe(4);

  await vi.advanceTimersByTimeAsync(110_000);
  expect(badClaims).toBe(4);
  badFixed = true;
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(badClaims).toBe(5);

  f.addRun(bad);
  badFixed = false;
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(badClaims).toBe(6);
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(badClaims).toBe(6);
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(badClaims).toBe(7);
  await scheduler.stop();
});

it.each([409, 422] as const)('exits gracefully on HTTP %i CONFLICT_SYNC_BLOCKED without fallback crash report or workspace backoff', async status => {
  const f = setup();
  const blocked = { runId: `sync-blocked-${status}`, action: 'pending_fix' as const, taskKind: 'conflict_sync' as const };
  const healthy = step(`healthy-after-${status}`);
  f.addRun(blocked);
  f.addRun(healthy);
  f.psb.prepareWorkspace.mockImplementation(async (run) => {
    if (run.runId === blocked.runId) {
      throw new MekaAutoReviewPsbHttpError(status, 'CONFLICT_SYNC_BLOCKED', 'Unity binary asset conflict', 'Unity binary asset conflict (HTTP ' + status + ')');
    }
    return { workspaceId: 'ws-' + run.runId, psbRemoteHostId: 'psb:ws-' + run.runId, workingDir: '/sandbox' };
  });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  expect(f.psb.releaseWorkspace.mock.calls.map(([run]) => run.runId)).not.toContain(blocked.runId);
  expect(f.psb.releaseLease.mock.calls.map(([run]) => run.runId)).not.toContain(blocked.runId);
  expect(f.deps.sessionRunnerDeps.log.warn).toHaveBeenCalledWith(expect.stringContaining('Automatic conflict sync blocked by server during workspace prepare'));
  expect(f.deps.sessionRunnerDeps.log.warn).toHaveBeenCalledWith(expect.stringContaining('Unity binary asset conflict'));
  expect(scheduler.getWorkspaceError('scope-1')).toBeNull();
  expect(f.createSession).toHaveBeenCalledTimes(1);
  await scheduler.stop();
});

it('backs off a runId whose claim returns HTTP 409 CAPABILITY_REQUIRED without blocking healthy runs', async () => {
  const f = setup();
  const incompatible = { runId: 'cap-blocked', action: 'pending_fix' as const, taskKind: 'conflict_sync' as const };
  const healthy = step('healthy-cap');
  f.addRun(incompatible);
  f.addRun(healthy);
  let blockedClaims = 0;
  let healthyClaims = 0;
  f.psb.claim.mockImplementation(async ({ runId }) => {
    if (runId === incompatible.runId) {
      blockedClaims++;
      throw new MekaAutoReviewPsbHttpError(409, 'CAPABILITY_REQUIRED', 'Client upgrade required', 'Client upgrade required (HTTP 409 CAPABILITY_REQUIRED)');
    }
    healthyClaims++;
    const run = f.runs.get(runId);
    return run ? { run, lease: { token: 'lease-' + runId, attemptId: 'attempt-cap-' + healthyClaims } } : null;
  });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(blockedClaims).toBe(1);
  expect(healthyClaims).toBe(1);
  expect(f.createSession).toHaveBeenCalledTimes(1);

  f.addRun(healthy);
  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(blockedClaims).toBe(1);
  expect(healthyClaims).toBe(2);

  await vi.advanceTimersByTimeAsync(SCAN_MS);
  expect(blockedClaims).toBe(2);
  await scheduler.stop();
});

it('separates AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED into capacityBackoff (15s -> 30s -> 60s) without fallback failure', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const f = setup();
  const run = step('quota-run');
  f.addRun(run);
  let attempts = 0;
  f.psb.prepareWorkspace.mockImplementation(async (current) => {
    attempts++;
    if (attempts <= 3) {
      throw new MekaAutoReviewPsbHttpError(
        409,
        'AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED',
        'Quota full',
        '审查节点工作区已满 (HTTP 409 AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED)',
      );
    }
    return { workspaceId: 'ws-' + current.runId, psbRemoteHostId: 'psb:ws-' + current.runId, workingDir: '/sandbox' };
  });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(attempts).toBe(1);
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  expect(f.psb.releaseWorkspace).not.toHaveBeenCalled();
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(1);
  expect(scheduler.getWorkspaceError('scope-1')).toBeNull();
  expect(scheduler.getCapacityNotice('scope-1')).toContain('审查节点工作区已满');

  await vi.advanceTimersByTimeAsync(10_000);
  expect(attempts).toBe(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(attempts).toBe(2);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(2);

  await vi.advanceTimersByTimeAsync(20_000);
  expect(attempts).toBe(2);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(attempts).toBe(3);
  expect(f.psb.releaseLease).toHaveBeenCalledTimes(3);

  await vi.advanceTimersByTimeAsync(50_000);
  expect(attempts).toBe(3);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(attempts).toBe(4);
  expect(scheduler.getCapacityNotice('scope-1')).toBeNull();
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await scheduler.stop();
  vi.restoreAllMocks();
});

it('immediately clears capacityBackoff retry delay and rescans when an active workspace task finishes', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const f = setup();
  const activeRun = step('active-run');
  const waitingRun = step('waiting-run');
  f.addRun(activeRun);
  f.addRun(waitingRun);
  const finishActive = Promise.withResolvers<void>();
  let waitingAttempts = 0;
  f.psb.prepareWorkspace.mockImplementation(async (run) => {
    if (run.runId === waitingRun.runId) {
      waitingAttempts++;
      if (waitingAttempts === 1) {
        throw new MekaAutoReviewPsbHttpError(
          409,
          'AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED',
          'Quota full',
          '工作区已满',
        );
      }
    }
    return { workspaceId: 'ws-' + run.runId, psbRemoteHostId: 'psb:ws-' + run.runId, workingDir: '/sandbox' };
  });
  f.onSend.mockImplementationOnce(emit => {
    void finishActive.promise.then(() => emit(DONE));
  });
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(waitingAttempts).toBe(1);
  expect(scheduler.getCapacityNotice('scope-1')).toContain('工作区已满');

  f.addRun(waitingRun);
  finishActive.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(waitingAttempts).toBe(2);
  expect(scheduler.getCapacityNotice('scope-1')).toBeNull();
  expect(f.psb.reportFallbackFailure).not.toHaveBeenCalled();
  await scheduler.stop();
  vi.restoreAllMocks();
});

it('clears sticky workspaceBackoff when queue empties after retryAt, but preserves it when queued runs are skipped', async () => {
  const f = setup();
  const broken = step('broken-run');
  f.addRun(broken);
  f.psb.prepareWorkspace.mockRejectedValueOnce(new MekaAutoReviewPsbHttpError(503, 'EXECUTOR_UNAVAILABLE', 'HTTP 503 · EXECUTOR_UNAVAILABLE · down'));
  f.psb.reportFallbackFailure.mockResolvedValueOnce('release');
  const scheduler = f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(scheduler.getWorkspaceError('scope-1')).toContain('EXECUTOR_UNAVAILABLE');

  f.psb.claim.mockImplementationOnce(async () => { throw new Error('Invalid PSB automation claim · bad'); });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(scheduler.getWorkspaceError('scope-1')).toContain('EXECUTOR_UNAVAILABLE');

  await vi.advanceTimersByTimeAsync(10_000);
  expect(scheduler.getWorkspaceError('scope-1')).toContain('EXECUTOR_UNAVAILABLE');

  f.runs.delete(broken.runId);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(scheduler.getWorkspaceError('scope-1')).toBeNull();
  await scheduler.stop();
});
