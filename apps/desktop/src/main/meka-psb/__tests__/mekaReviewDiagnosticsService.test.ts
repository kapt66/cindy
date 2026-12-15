import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { formatMekaReviewDiagnosticsForAgent, formatMekaReviewDiagnosticsForChat } from '../../../shared/meka-review-diagnostics.js';
import type { MekaReviewScopeTranscript } from '../../../shared/meka-review-diagnostics.js';
import type { HostDiagnosticsCoreDeps } from '../../diagnostics/hostDiagnosticsCore.js';
import { collectMekaReviewDiagnostics } from '../mekaReviewDiagnosticsService.js';
import { recordMekaReviewEvent } from '../mekaReviewEventRing.js';
import type { MekaManagedAutomationHealth } from '../../../shared/meka-managed-automation.js';

const event = { ts: '2026-12-10T08:00:00Z', source: 'shared-proxy', action: 'scan', ok: false, timedOut: true };
const mainLogTime = '2026-12-10T08:00:00.000+08:00';
const mainLogWarning = '[' + mainLogTime + '] [WARN ] ';

function hostDiagnosticsFor(directory: string): HostDiagnosticsCoreDeps {
  return {
    runtime: 'desktop', getAppVersion: () => 'test', getLogDir: () => directory, getCurrentMainLogPath: () => '',
    getMainLogHealth: () => { throw new Error('unexpected log health lookup'); }, listInstalledGhosts: () => [], getNodeDiagnostics: () => null,
  };
}

describe('Meka review diagnostics', () => {
  it.each([
    ['free', true, false], ['exclusive', true, false], ['read', true, true],
    ['unrecognized', true, true], ['exclusive', false, true],
  ] as const)('checks shared review permission in %s mode with authorized=%s', async (collabAccessMode, authorized, blocked) => {
    const report = await collectMekaReviewDiagnostics({ sessionId: 'shared-review-mode' }, {
      environment: () => ({ collabAccessMode, authorized }),
      sessionAndRepos: () => ({ eligible: true, canStartReview: true }),
    }, { scope: 'shared_guest' });
    expect(report.bottlenecks.some(row => row.code === 'SHARED_REVIEW_NOT_FREE' && row.severity === 'critical')).toBe(blocked);
  });

  it('reports a failed local check with only its own failure detail and reserves paused for a manual stop', async () => {
    const runtimeError = { ts: event.ts, source: 'meka-p4', action: 'local_check', ok: false, errorCode: 'P4_FAILED' };
    const failed = { id: 'run-1', pipelineStage: 'local_check_failed', localCheckStopKind: 'runtime_error',
      localCheckFailureDetail: '无法读取送审文件。', pauseReason: '旧提示', paused: true };
    const recentEvents = () => [
      { ...runtimeError, reviewRunId: 'run-2', message: 'Other review details' },
      { ...runtimeError, reviewRunId: 'run-1', message: 'Shelf bytes differ for selected file' },
    ];
    const report = await collectMekaReviewDiagnostics({}, { psbRuns: () => ({ runs: [failed] }), recentEvents });
    expect(report.bottlenecks).toContainEqual(expect.objectContaining({ code: 'LOCAL_CHECK_FAILED', title: '本地初检执行失败',
      evidence: '无法读取送审文件。 · Shelf bytes differ for selected file' }));
    expect(report.bottlenecks.some(item => item.code === 'RUN_PAUSED')).toBe(false);
    const paused = await collectMekaReviewDiagnostics({}, { psbRuns: () => ({ runs: [
      { ...failed, localCheckStopKind: 'manual_stop', pipelineStage: 'pending_local_check' },
    ] }) });
    expect(paused.bottlenecks.map(item => item.code)).toContain('RUN_PAUSED');
    expect(paused.bottlenecks.map(item => item.code)).not.toContain('LOCAL_CHECK_FAILED');
  });

  it('projects managed automation, connectivity and the three plugin versions for shared reports', async () => {
    const managedAutomation = vi.fn((): MekaManagedAutomationHealth => ({
      status: 'unhealthy', scheduleId: 'schedule-1', name: 'Automatic local check', presetVersion: 1, expectedPresetVersion: 1,
      issues: ['TRIGGER_MISMATCH', 'RECENT_RUN_FAILURES', 'FUTURE_ISSUE', 'constructor'] as MekaManagedAutomationHealth['issues'],
      model: { agentKind: 'codex', model: 'private-model', providerId: 'private-provider', source: 'plugin', modelGroup: 'private-model-group',
        valid: false, warning: '所选模型组不可用。', warningCode: 'model-group-unavailable' },
      eventSource: { plugin: 'private-install', state: 'listening', subscribed: false },
      reconcileWarning: 'Review setup failed in C:\\Users\\hidden-user\\work; glpat-AbCd12_efGh34-Ij',
      consecutiveFailures: 2, pendingEvents: 3, recentRuns: [
        { id: 'private-schedule-run', sessionId: 'private-session', status: 'failed', firedAt: 1, errorMsg: 'P4PASSWD=private-token' },
      ],
    }));
    const mcprAndGit = vi.fn(() => ({ mcpr: 'unavailable' as const, gitlab: 'auth_required' as const }));
    const deps = { managedAutomation, mcprAndGit, environment: () => ({ loggedIn: false }), homeDir: 'C:\\Users\\hidden-user',
      p4Cli: () => ({ found: true, version: 'Rev. P4/NTX64/2026.1/12345', P4PORT: 'private-perforce',
        error: 'P4CLIENT="private client"; P4USER=private-p4user; P4PORT=ssl:private-host:1666; hidden-user C:\\Users\\hidden-user\\work' }),
      pluginRuntime: () => ({ plugins: [
        { id: 'meka-workspace', instanceId: 'private-instance', version: '0.6.6', enabled: true },
        { id: 'meka-p4', version: '1.2.13' }, { id: 'mcpr-project-manager', version: '1.2.3' },
        { id: 'private-plugin', version: '1.0.0' },
      ] }),
    };
    const report = await collectMekaReviewDiagnostics({}, deps);
    expect(report.sections.managedAutomation?.data?.recentRuns[0]?.errorMsg).toBe('<redacted:credential>');
    expect(report.sections.managedAutomation?.data?.reconcileWarning).toBe('Review setup failed in <path>; <redacted:gitlab-token>');
    expect(report.sections.managedAutomation?.data?.recoveryAction).toBeNull();
    expect(report.sections.managedAutomation?.data?.model).toMatchObject({ source: 'plugin', modelGroup: 'private-model-group' });
    expect(formatMekaReviewDiagnosticsForChat(report)).toContain('private-model-group');
    expect(report.sections.mcprAndGit?.data).toEqual({ mcpr: 'unavailable', gitlab: 'auth_required' });
    expect(report.bottlenecks.map(({ code, recoveryAction }) => [code, recoveryAction?.kind])).toEqual([
      ['PSB_AUTH_REQUIRED', 'relogin'], ['TRIGGER_MISMATCH', 'retry_diagnostics'], ['RECENT_RUN_FAILURES', 'open_automation_runs'],
      ['MCPR_OFFLINE', 'retry_diagnostics'], ['GITLAB_AUTH_REQUIRED', 'open_plugin_settings'],
    ]);
    expect(report.markdown).not.toContain('private-token');
    const guest = await collectMekaReviewDiagnostics({}, deps, { scope: 'shared_guest' });
    expect(guest.sections.managedAutomation?.data).toMatchObject({ status: 'unhealthy', scheduleId: null,
      pendingEvents: 3, eventSource: { subscribed: false }, recentRuns: [{ status: 'failed', errorMsg: '<redacted:credential>' }] });
    expect(guest.sections.managedAutomation?.data).not.toHaveProperty('reconcileWarning');
    expect(guest.sections.managedAutomation?.data).not.toHaveProperty('recoveryAction');
    expect(guest.sections.managedAutomation?.data?.model).toEqual({ agentKind: '', model: null, providerId: null,
      source: 'plugin', valid: false, warning: '所选模型组不可用。', warningCode: 'model-group-unavailable' });
    expect(guest.sections.mcprAndGit?.data).toEqual({ mcpr: 'unavailable', gitlab: 'auth_required' });
    expect(guest.sections.p4Cli.data).toMatchObject({ version: 'Rev. P4/NTX64/2026.1/12345', error: expect.stringContaining('<redacted:p4-env>') });
    expect(guest.sections.pluginRuntime.data?.plugins).toEqual([
      { id: 'meka-workspace', version: '0.6.6', enabled: true },
      { id: 'meka-p4', version: '1.2.13' }, { id: 'mcpr-project-manager', version: '1.2.3' },
    ]);
    expect(JSON.stringify(guest)).not.toMatch(/private|hidden-user|P4(?:USER|CLIENT|PORT)|schedule-1|Automatic local check/u);
    expect(guest.bottlenecks.map(item => item.code)).not.toContain('PLUGIN_DUPLICATE_INSTALL');
    expect(guest.bottlenecks.every(item => item.recoveryAction === undefined)).toBe(true);
    expect(managedAutomation).toHaveBeenCalledTimes(2);
    expect(mcprAndGit).toHaveBeenCalledTimes(2);
    const modelFailure = await collectMekaReviewDiagnostics({}, {
      managedAutomation: () => ({ ...managedAutomation(), status: 'disabled', issues: ['MODEL_UNAVAILABLE'] }),
    });
    expect(modelFailure.sections.managedAutomation?.data?.recoveryAction).toEqual({ kind: 'open_plugin_settings' });
    expect(modelFailure.bottlenecks).toContainEqual(expect.objectContaining({ code: 'MODEL_UNAVAILABLE', evidence: '所选模型组不可用。',
      recoveryAction: expect.objectContaining({ kind: 'open_plugin_settings' }) }));
    expect(modelFailure.bottlenecks).toContainEqual(expect.objectContaining({ code: 'AUTOMATION_DISABLED',
      recoveryAction: expect.objectContaining({ kind: 'open_plugin_settings' }) }));
    const pending = await collectMekaReviewDiagnostics({}, {
      managedAutomation: () => ({ ...managedAutomation(), issues: [], recoveryAction: null, reconcileWarning: undefined,
        model: { ...managedAutomation().model!, warningCode: 'remote-model-probe-pending', warning: '设备暂时离线。' } }),
    });
    expect(pending.bottlenecks).toContainEqual(expect.objectContaining({ code: 'MODEL_PROBE_PENDING', evidence: '设备暂时离线。' }));
    expect(pending.bottlenecks.some(entry => entry.code === 'MODEL_UNAVAILABLE' || entry.recoveryAction)).toBe(false);
    const restoreFailure = await collectMekaReviewDiagnostics({}, {
      managedAutomation: () => ({ ...managedAutomation(), issues: [], recoveryAction: null }),
    });
    expect(restoreFailure.bottlenecks).toContainEqual(expect.objectContaining({ code: 'AUTOMATION_RECONCILE_FAILED',
      evidence: 'Review setup failed in <path>; <redacted:gitlab-token>', recoveryAction: expect.objectContaining({ kind: 'retry_diagnostics' }) }));
  });

  it.each(['remote_workspace', 'remote_project'] as const)('keeps %s in the session summary without diagnosing local P4', async reviewScope => {
    const report = await collectMekaReviewDiagnostics({ sessionId: 'remote-session' }, {
      sessionAndRepos: () => ({ session: { sessionId: 'remote-session', eligible: true, reviewScope },
        candidates: [{ sessionId: 'remote-session', targetType: 'psb_remote_git' }] }),
      p4Cli: () => ({ found: false }),
    });
    expect(report.sections.sessionAndRepos.data).toMatchObject({ reviewScope });
    expect(report.bottlenecks.map(item => item.code)).not.toContain('P4_CLI_NOT_FOUND');
  });

  it('collects in parallel and returns other sections when a collector throws or ignores cancellation', async () => {
    vi.useFakeTimers();
    try {
      const pluginRuntime = vi.fn(() => ({ installed: true }));
      let p4Signal: AbortSignal | undefined;
      const pending = collectMekaReviewDiagnostics({}, {
        environment: () => { throw new Error('P4PASSWD=test-secret'); },
        p4Cli: (_, signal) => { p4Signal = signal; return new Promise(() => undefined); },
        pluginRuntime,
      });
      await vi.advanceTimersByTimeAsync(1);
      expect(pluginRuntime).toHaveBeenCalledOnce();
      expect(p4Signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(2_999);
      const report = await pending;
      expect(p4Signal?.aborted).toBe(true);
      expect(report.totalDurationMs).toBe(3000);
      expect(report.timedOut).toBe(true);
      expect(report.sections.environment).toMatchObject({ status: 'error', error: 'P4PASSWD=[redacted]', errorDetails: { stage: 'diagnose' } });
      expect(report.sections.p4Cli.status).toBe('timeout');
      expect(report.sections.pluginRuntime.status).toBe('ok');
      expect(report.sections.hostLogs.status).toBe('skipped');
      expect(report.markdown).not.toContain('test-secret');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps only requested-session guest metadata and never calls the host-log collector', async () => {
    const hostLogs = vi.fn(() => ({ lines: ['private log'], truncated: false }));
    const report = await collectMekaReviewDiagnostics({ sessionId: 'current', includeLogs: true }, {
      environment: () => ({ collabAccessMode: 'view', accountEmail: 'hidden-email@example.org' }),
      sessionAndRepos: () => ({ sessionId: 'current', reason: 'private reason', warnings: ['private warning'], candidates: [
        { sessionId: 'current', repoKind: 'p4', canonicalDir: 'C:\\private\\work', displayName: 'private repo', changedFiles: [
          { path: 'private path', content: 'private content', conflict: true, lockedBy: 'private owner', changelist: '123' },
        ] }, { sessionId: 'other', repoKind: 'git_root' }, { repoKind: 'git_submodule' },
      ] }),
      p4Cli: () => ({ found: true, executablePath: 'C:\\private\\p4.exe', P4USER: 'private user', P4CLIENT: 'private client' }),
      recentEvents: () => [{ ...event, sessionId: 'current', traceId: 'mk-a1b2c3d4e5f60718', message: 'private detail' },
        { ...event, sessionId: 'current', traceId: 'private-malformed' }, { ...event, sessionId: 'other', traceId: 'mk-a1b2c3d4e5f60719' }],
      hostLogs,
      pluginRuntime: () => ({ installed: true, snapshot: { activeRuns: [{ runId: 'private plugin run' }] } }),
      psbRuns: () => ({ runs: [{ runId: 'current-run', originSessionId: 'current', paused: true, pauseReason: 'private pause' },
        { runId: 'other-run', originSessionId: 'other' }, { runId: 'unscoped-run' }] }),
    }, { scope: 'shared_guest' });
    expect(hostLogs).not.toHaveBeenCalled();
    expect(report.sections.p4Cli.data).toEqual({ found: true });
    expect(report.sections.sessionAndRepos.data?.candidates).toEqual([expect.objectContaining({ repoKind: 'p4', conflictCount: 1, lockedCount: 1 })]);
    expect(report.sections.recentEvents.data?.map(entry => entry.traceId)).toEqual(['mk-a1b2c3d4e5f60718', undefined]);
    expect(report.sections.psbRuns.data?.runs).toEqual([{ runId: 'current-run', paused: true }]);
    expect(JSON.stringify(report)).not.toMatch(/hidden-email|private|other-run|unscoped-run/u);
    expect(report.bottlenecks.map(item => item.code)).toContain('SHARED_REVIEW_NOT_FREE');
    const approved = await collectMekaReviewDiagnostics({ includeLogs: true }, { hostLogs }, {
      scope: 'shared_guest', allowGuestHostLogs: true,
    });
    expect(hostLogs).toHaveBeenCalledOnce();
    expect(approved.sections.hostLogs.data).toEqual({ lines: ['private log'], truncated: false });
  });

  it('warns about affected files with a bounded sample of safe relative paths and no lock identities', async () => {
    const sessionId = 'blocked-files';
    const report = await collectMekaReviewDiagnostics({ sessionId }, {
      sessionAndRepos: () => ({ sessionId, eligible: true, candidates: [{ targetType: 'local_p4', sessionId, changedFiles: [
        { path: 'game/resolve.ts', conflict: true },
        { path: 'game/locked.ts', lockedBy: 'private-lock-holder' },
        { path: 'C:\\Workspace\\absolute-win.ts', conflict: true },
        { path: '/Users/host/absolute-posix.ts', lockedBy: 'private-lock-holder' },
        { path: '../absolute-traversal.ts', unresolved: true },
        ...Array.from({ length: 12 }, (_, n) => ({ path: 'game/file-' + n + '.ts', otherLock: true })),
      ] }] }),
    });
    const finding = report.bottlenecks.find(row => row.code === 'REPO_FILES_BLOCKED');
    expect(finding).toMatchObject({ severity: 'warning', evidence: expect.stringContaining('只有选中这些文件') });
    const repos = report.sections.sessionAndRepos.data?.candidates as Array<{ blockedFileSamples: unknown[] }>;
    expect(repos[0].blockedFileSamples).toHaveLength(10);
    expect(repos[0].blockedFileSamples.slice(0, 2)).toEqual([
      { path: 'game/resolve.ts', unresolved: true, otherLock: false },
      { path: 'game/locked.ts', unresolved: false, otherLock: true },
    ]);
    expect(report.markdown).toContain('game/resolve.ts');
    expect(JSON.stringify(report)).not.toMatch(/private-lock-holder|absolute-(?:win|posix|traversal)|C:\\|\/Users\/host/u);
  });

  it('includes warnings and stage timings from the same diagnostic snapshot', async () => {
    const sessionId = 'scan-timings';
    const warning = '[psb_resolve] PSB 仓库查询超时，请重试。';
    const report = await collectMekaReviewDiagnostics({ sessionId }, {
      sessionAndRepos: async () => {
        await Promise.resolve();
        recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'ipc', action: 'psb_resolve', sessionId, durationMs: 4_000,
          ok: false, errorCode: 'MEKA_REVIEW_TIMEOUT', message: warning });
        return { status: 'partial', data: { sessionId, warnings: [warning] } };
      },
    });
    expect(report.sections.sessionAndRepos).toMatchObject({ status: 'partial', data: { warnings: [warning] } });
    expect(report.sections.recentEvents.data).toContainEqual(expect.objectContaining({ action: 'psb_resolve', durationMs: 4_000,
      errorCode: 'MEKA_REVIEW_TIMEOUT' }));
  });

  it('lets both PSB collectors finish within five seconds', async () => {
    vi.useFakeTimers();
    try {
      const pending = collectMekaReviewDiagnostics({}, {
        environment: async () => {
          await new Promise(resolve => setTimeout(resolve, 4_900));
          return { psb: { reachable: true } };
        },
        psbRuns: async () => {
          await new Promise(resolve => setTimeout(resolve, 4_900));
          return { reachable: true, runs: [] };
        },
      });
      await vi.advanceTimersByTimeAsync(4_900);
      await expect(pending).resolves.toMatchObject({ timedOut: false, sections: {
        environment: { status: 'ok', durationMs: 4_900 }, psbRuns: { status: 'ok', durationMs: 4_900 },
      } });
    } finally { vi.useRealTimers(); }
  });

  it.each(['timeout', 'error'] as const)('warns about a health check %s when PSB still returns review data', async status => {
    vi.useFakeTimers();
    try {
      const pending = collectMekaReviewDiagnostics({ sessionId: 'psb-health-' + status }, {
        environment: async () => {
          if (status === 'error') throw new Error('Health check failed');
          return new Promise(() => {});
        },
        psbRuns: () => ({ reachable: true, authenticated: true, runs: [] }),
      });
      await vi.advanceTimersByTimeAsync(5_000);
      const report = await pending;
      expect(report.sections.environment).toMatchObject({ status, ...(status === 'timeout' && { durationMs: 5_000 }) });
      expect(report.bottlenecks).toEqual([expect.objectContaining({ severity: 'warning', code: 'PSB_HEALTH_CHECK_INCOMPLETE',
        evidence: expect.stringContaining(status === 'timeout' ? '健康检查响应较慢' : '健康检查未能确认服务状态') })]);
    } finally { vi.useRealTimers(); }
  });

  it('keeps the critical connectivity finding when neither PSB collector responds', async () => {
    vi.useFakeTimers();
    try {
      const pending = collectMekaReviewDiagnostics({ sessionId: 'psb-probes-timeout' }, {
        environment: () => new Promise(() => {}), psbRuns: () => new Promise(() => {}),
      });
      await vi.advanceTimersByTimeAsync(5_000);
      const report = await pending;
      expect(report.sections.psbRuns).toMatchObject({ status: 'timeout', durationMs: 5_000 });
      expect(report.bottlenecks).toEqual([expect.objectContaining({ severity: 'critical', code: 'PSB_UNREACHABLE' })]);
    } finally { vi.useRealTimers(); }
  });

  it.each([false, true])('counts only timeouts before diagnostics (historical timeout: %s)', async historical => {
    vi.useFakeTimers();
    try {
      const sessionId = 'probe-timeouts-' + String(historical);
      const timeoutEvent = { source: 'ipc' as const, sessionId, ok: false };
      if (historical) recordMekaReviewEvent({ ...timeoutEvent, ts: new Date(Date.now() - 1).toISOString(),
        action: 'list-candidates', errorCode: 'MEKA_REVIEW_TIMEOUT' });
      const pending = collectMekaReviewDiagnostics({ sessionId }, {
        environment: async () => {
          recordMekaReviewEvent({ ...timeoutEvent, ts: new Date().toISOString(), action: 'psb-health', timedOut: true });
          return { status: 'timeout', data: null };
        },
        sessionAndRepos: async () => {
          await new Promise(resolve => setTimeout(resolve, 100));
          recordMekaReviewEvent({ ...timeoutEvent, ts: new Date().toISOString(), action: 'mcpr_scan', errorCode: 'MEKA_REVIEW_TIMEOUT' });
          return { sessionId, eligible: true, candidates: [] };
        },
      });
      await vi.advanceTimersByTimeAsync(100);
      const report = await pending;
      expect(report.sections.recentEvents.data?.map(row => row.action)).toEqual([
        'mcpr_scan', 'psb-health', ...(historical ? ['list-candidates'] : []),
      ]);
      expect(report.bottlenecks.filter(row => row.code === 'IPC_TIMEOUT')).toEqual(historical
        ? [expect.objectContaining({ severity: 'warning', evidence: '1 次提审操作未能及时完成。' })] : []);
    } finally { vi.useRealTimers(); }
  });

  it('caps an unresponsive session and repository collector at eight seconds', async () => {
    vi.useFakeTimers();
    try {
      const pending = collectMekaReviewDiagnostics({}, { sessionAndRepos: () => new Promise(() => {}) });
      await vi.advanceTimersByTimeAsync(8_000);
      await expect(pending).resolves.toMatchObject({ timedOut: true, totalDurationMs: 8_000, sections: {
        sessionAndRepos: { status: 'timeout', durationMs: 8_000, data: null },
      } });
    } finally { vi.useRealTimers(); }
  });

  it('includes scoped transcripts in Markdown and JSON and leaves the agent summary free of prompt content', async () => {
    const record: MekaReviewScopeTranscript = {
      ts: event.ts, sessionId: 'current', jiraKey: 'SAGA-101', analysisHint: 'Focused review',
      mode: 'tool-loop', status: 'EMPTY', durationMs: 4, inRepos: 1, inFiles: 1, outRepos: 0, outFiles: 0,
      systemPrompt: 'Full system instructions', userPrompt: 'Full user instructions', routeSkips: [], turns: [], result: { repos: [] },
    };
    const aiScopeAnalysis = vi.fn(() => [record, { ...record, sessionId: 'other', userPrompt: 'Other session prompt' }]);
    const report = await collectMekaReviewDiagnostics({ sessionId: 'current' }, { aiScopeAnalysis }, { scope: 'shared_guest' });
    expect(report.sections.aiScopeAnalysis?.data).toEqual([record]);
    expect(report.markdown).toContain('## aiScopeAnalysis');
    expect(report.markdown).toContain('Full user instructions');
    expect(JSON.parse(JSON.stringify(report)).sections.aiScopeAnalysis.data).toEqual([record]);
    expect(JSON.stringify(report)).not.toContain('Other session prompt');
    expect(formatMekaReviewDiagnosticsForAgent(report)).not.toContain('Full system instructions');
    const unscoped = await collectMekaReviewDiagnostics({}, { aiScopeAnalysis }, { scope: 'shared_guest' });
    expect(unscoped.sections.aiScopeAnalysis).toBeUndefined();
    const compact = await collectMekaReviewDiagnostics({ sessionId: 'current' }, { aiScopeAnalysis }, { compact: true });
    expect(compact.sections).not.toHaveProperty('aiScopeAnalysis');
    expect(compact.markdown).toBe('');
    expect(JSON.stringify(compact)).not.toContain('Full user instructions');
    expect(aiScopeAnalysis).toHaveBeenCalledOnce();
  });

  it('redacts host paths from every guest transcript field while preserving surrounding context', async () => {
    const windows = 'C:\\Workspace\\Private Checkout\\game.ts';
    const unix = '/Users/fixture/private/game.ts';
    const unc = '\\\\fixture\\share\\private\\game.ts';
    const homeDir = '/Volumes/fixture-home';
    const record: MekaReviewScopeTranscript = {
      ts: event.ts, sessionId: 'current', jiraKey: 'SAGA-101', analysisHint: 'Read ' + unix + '\nKeep this line',
      mode: 'tool-loop', status: 'OK', durationMs: 4, inRepos: 1, inFiles: 1, outRepos: 1, outFiles: 1,
      systemPrompt: 'Review changed files.', userPrompt: JSON.stringify({ targetKey: 'local_p4:' + windows }), routeSkips: [],
      turns: [{ round: 1, durationMs: 2, mode: 'tool-loop', thinking: 'Check ' + unc,
        toolCalls: [{ name: 'read_diff', arguments: JSON.stringify({ targetKey: windows, path: 'src/game.ts' }) }],
        toolResults: [{ name: 'read_diff', ok: true, content: 'file://' + unix + '\n+ ordinary diff text' }] }],
      result: { repos: [{ repoKey: 'p4:GAME', selectedPaths: [unix], summary: 'Review game', detail: 'File: ' + homeDir + '/game.ts' }] },
    };
    const report = await collectMekaReviewDiagnostics({ sessionId: 'current' }, { aiScopeAnalysis: () => [record], homeDir }, { scope: 'shared_guest' });
    const [projected] = report.sections.aiScopeAnalysis!.data!;
    expect(projected).toMatchObject({ analysisHint: 'Read <path>\nKeep this line', userPrompt: '{"targetKey":"local_p4:<path>"}',
      turns: [{ thinking: 'Check <path>', toolCalls: [{ arguments: '{"targetKey":"<path>","path":"src/game.ts"}' }],
        toolResults: [{ content: '<path>\n+ ordinary diff text' }] }],
      result: { repos: [{ selectedPaths: ['<path>'], detail: 'File: <path>' }] },
    });
    for (const content of [JSON.stringify(report), report.markdown]) {
      expect(content).toContain('<path>');
      expect(content).not.toMatch(/Workspace|Private Checkout|\/Users\/|fixture-home|share\\/u);
    }
    const local = await collectMekaReviewDiagnostics({ sessionId: 'current' }, { aiScopeAnalysis: () => [record], homeDir });
    expect(local.sections.aiScopeAnalysis?.data).toEqual([record]);
  });

  it('ranks actionable bottlenecks and identifies the real manual approval stage', async () => {
    const report = await collectMekaReviewDiagnostics({}, {
      environment: () => ({ psb: { authenticated: false, reachable: false } }),
      sessionAndRepos: () => ({ candidates: [{ targetType: 'local_p4', vcsState: 'scanning' }] }),
      p4Cli: () => ({ found: false }),
      recentEvents: () => [{ ...event, ts: new Date(Date.now() - 1000).toISOString() }],
      psbRuns: () => ({ runs: [{ pipelineStage: 'waiting_human_approval', riskLevel: 'low', autoMerge: false,
        leaseToken: 'test-token', activeLease: { kind: 'repair', leaseToken: 'test-token' }, diff: 'test-diff' }] }),
    });
    expect(report.bottlenecks.map(item => [item.severity, item.code])).toEqual([
      ['critical', 'PSB_AUTH_REQUIRED'], ['critical', 'P4_CLI_NOT_FOUND'],
      ['warning', 'REPO_SCANNING'], ['warning', 'IPC_TIMEOUT'], ['info', 'RUN_AWAITING_MANUAL_REVIEW'],
    ]);
    expect(JSON.stringify(report)).not.toMatch(/test-token|test-diff/u);
  });

  it('counts only non-cancelled timeouts in the fifteen minutes before collection starts', async () => {
    const now = Date.now();
    const entry = (offset: number, cancelled = false) => ({ ...event, ts: new Date(now + offset).toISOString(), cancelled });
    vi.useFakeTimers({ now });
    try {
      const report = await collectMekaReviewDiagnostics({}, {
        recentEvents: () => [entry(-900_001), entry(-900_000), entry(-500, true), entry(-1), entry(0)],
      });
      expect(report.bottlenecks.find(row => row.code === 'IPC_TIMEOUT')).toMatchObject({
        severity: 'warning', evidence: '2 次提审操作未能及时完成。',
      });
    } finally { vi.useRealTimers(); }
  });

  it('shows the PSB origin without credentials in the rendered diagnostics', async () => {
    const report = await collectMekaReviewDiagnostics({}, {
      environment: () => ({ psb: { host: 'https://secret-user:secret-pass@mekabot-test.meka.pawdy.fun?token=secret-token' } }),
    });
    expect(report.sections.environment.data?.psb).toMatchObject({ host: expect.stringContaining('https://mekabot-test.meka.pawdy.fun') });
    expect(report.markdown).not.toMatch(/secret-|http<path>/u);
  });

  it('reads dated host logs with a format sentinel and projects only review metadata', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'meka-review-diagnostics-'));
    try {
      const time = mainLogTime;
      const header = mainLogWarning;
      const info = '[' + time + '] [INFO ] ';
      const core = hostDiagnosticsFor(directory);
      await mkdir(path.join(directory, 'sessions'));
      await writeFile(path.join(directory, 'agent-2026-12-10.ndjson'), 'private agent log');
      await writeFile(path.join(directory, 'main-2026-12-10.log'), [
        header + '[logger] #cindy-log-format:2',
        header + '[meka-p4] scan timed out stage=p4_scan errorCode=P4_TIMEOUT HTTP 503 durationMs=102 path: [\'localCandidates\', 0, \'targetKey\'] in private workspace',
        info + '[brain] Meka PSB test host override enabled for local testing',
        header + '[brain] operation failed Cookie: secret-cookie',
        info + '[device-link:ipc-diagnostics] transport summary {',
        '   code: \'LINK_NOT_OPEN\',', '   elapsedMs: 52,', '   payload: \'private chat\',', ' }',
        header + '[meka-review-submit] review request failed token=secret-token D:\\Projects\\private-file',
        ' ' + header + '[meka-p4] private continuation', header + '[renderer-console] private console',
        ...Array.from({ length: 100 }, () => info + '[brain] idle state refreshed'),
        'invalid record boundary', header + '[meka-p4] failed after violation', '',
      ].join('\n'));
      const result = await collectMekaReviewDiagnostics({ includeLogs: true }, { hostDiagnostics: core, pluginRuntime: () => ({}) });
      expect(result.sections.hostLogs.data).toEqual({ lines: [
        time + ' WARN meka-p4 scan timed out stage=p4_scan errorCode=P4_TIMEOUT HTTP 503 durationMs=102 path=localCandidates.0.targetKey',
        time + ' INFO brain Meka PSB test host override enabled for local testing',
        time + ' WARN brain failed',
        time + ' INFO device-link:ipc-diagnostics transport summary code=LINK_NOT_OPEN elapsedMs=52',
        time + ' WARN meka-review-submit review request failed',
      ], truncated: true });
      expect(result.markdown).not.toMatch(/private|secret-|idle state refreshed|after violation/u);
      await writeFile(path.join(directory, 'main-2026-12-10.log'), header + '[meka-p4] scan timed out\n');
      const legacy = await collectMekaReviewDiagnostics({ includeLogs: true }, { hostDiagnostics: core, pluginRuntime: () => ({}) });
      expect(legacy.sections.hostLogs.status).toBe('unavailable');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('preserves core review logs in file order despite 200 device-link records', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'meka-review-diagnostics-'));
    try {
      const header = (level: string, scope: string) => '[' + mainLogTime + '] [' + level + '] [' + scope + '] ';
      const file = [mainLogWarning + '[logger] #cindy-log-format:2'];
      const review = Array.from({ length: 65 }, (_, index) => 'review request failed durationMs=' + index);
      const selected: string[] = [];
      const addReview = (message: string) => {
        file.push(header('WARN ', 'meka-review-submit') + message);
        selected.push(mainLogTime + ' WARN meka-review-submit ' + message);
      };
      review.slice(0, -1).forEach(addReview);
      for (let i = 0; i < 100; i++) {
        if (i === 95) addReview(review[64]);
        const scope = i % 2 ? 'device-link' : 'device-link:ipc-diagnostics';
        const info = 'transport summary elapsedMs=' + (1_000 + i);
        file.push(header('INFO ', scope) + info, header('DEBUG', scope) + 'transport summary elapsedMs=9999');
        if (i >= 85) selected.push(mainLogTime + ' INFO ' + scope + ' ' + info);
      }
      await writeFile(path.join(directory, 'main-2026-12-10.log'), file.join('\n') + '\n');
      const report = await collectMekaReviewDiagnostics({ includeLogs: true }, { hostDiagnostics: hostDiagnosticsFor(directory) });
      expect(selected).toHaveLength(80);
      expect(report.sections.hostLogs.data).toEqual({ lines: selected, truncated: true });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(['formatted', 'without sentinel', 'oversized'] as const)('bounds diagnostic tail reads for a large %s log', async (format) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'meka-review-large-log-'));
    try {
      const handle = await open(path.join(directory, 'main-2026-12-10.log'), 'w');
      try {
        const firstRecord = format === 'without sentinel' ? '[meka-p4] scan started' : '[logger] #cindy-log-format:2';
        await handle.writeFile(mainLogWarning + firstRecord + '\n');
        if (format === 'oversized') {
          await handle.truncate(256 * 1024 * 1024 + 1);
        } else {
          const fragment = mainLogWarning + '[meka-p4] scan timed out durationMs=999\n';
          const records = [
            'unframed text at the tail boundary',
            ...Array.from({ length: 81 }, (_, index) => mainLogWarning + '[meka-p4] scan timed out durationMs=' + index
              + ' token=secret-token D:\Projects\private-file'),
            mainLogWarning + '[renderer-console] scan timed out durationMs=998',
            '',
          ].join('\n');
          const padding = 'x'.repeat(512 * 1024 - Buffer.byteLength(fragment + '\n' + records));
          const suffix = ' ' + fragment + padding + '\n' + records;
          await handle.write(suffix, 9 * 1024 * 1024);
        }
      } finally {
        await handle.close();
      }
      const result = await collectMekaReviewDiagnostics({ includeLogs: true }, {
        hostDiagnostics: hostDiagnosticsFor(directory), pluginRuntime: () => ({}),
      });
      const logs = result.sections.hostLogs;
      if (format === 'formatted') {
        expect(logs).toMatchObject({ status: 'ok', data: { truncated: true, lines: Array.from({ length: 80 }, (_, index) =>
          mainLogTime + ' WARN meka-p4 scan timed out durationMs=' + (index + 1)) } });
        expect(result.markdown).not.toMatch(/secret-token|private-file|renderer-console|durationMs=99[89]/u);
      } else if (format === 'oversized') {
        expect(logs).toMatchObject({ status: 'partial', data: { lines: [], truncated: true }, error: 'Cindy 日志文件过大，已保留可读取的近期记录。' });
      } else {
        expect(logs.status).toBe('unavailable');
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps the agent result under 48 KB without splitting Unicode characters', async () => {
    const report = await collectMekaReviewDiagnostics({}, {});
    report.sections.hostLogs.data = { lines: ['诊断🛠"'.repeat(40_000)], truncated: false };
    const markdown = formatMekaReviewDiagnosticsForAgent(report);
    const { schemaVersion, scope, timedOut, bottlenecks } = report;
    expect(Buffer.byteLength(JSON.stringify({ schemaVersion, scope, timedOut, bottlenecks, markdown }))).toBeLessThanOrEqual(48_000);
    expect(markdown).toContain('诊断内容已截断');
    expect(markdown).not.toContain('\ufffd');
  });

  it('keeps priority diagnostics in the chat summary and truncates logs without revealing AI scope analysis', async () => {
    const report = await collectMekaReviewDiagnostics({}, { p4Cli: () => ({ version: 'priority fixture' }) });
    report.markdown = 'private-rendered-report';
    report.sections.aiScopeAnalysis = { status: 'error', durationMs: 0, data: null, error: 'private-analysis' };
    report.sections.hostLogs.data = { lines: ['🛠'.repeat(12_000)], truncated: false };
    const summary = formatMekaReviewDiagnosticsForChat(report);
    expect(summary.length).toBeLessThanOrEqual(12_000);
    expect(summary).toContain('priority fixture');
    expect(summary).toContain('诊断内容已截断');
    expect(summary).toMatch(/\n~~~~\n\n（诊断内容已截断）$/u);
    expect(summary.match(/^~~~~$/gmu)?.length).toBe(summary.match(/^~~~~json$/gmu)?.length);
    expect(summary).not.toMatch(/private-|aiScopeAnalysis|[\uD800-\uDFFF]/u);
  });

  it('drops a fence opening at the cutoff when the matching close will not fit', async () => {
    const report = await collectMekaReviewDiagnostics({}, {});
    report.bottlenecks = [{ severity: 'warning', code: 'fixture', title: 'Fixture', evidence: '', suggestion: '' }];
    report.sections.hostLogs.data = { lines: ['sample'], truncated: false };
    const opening = formatMekaReviewDiagnosticsForChat(report).indexOf('~~~~json');
    expect(opening).toBeGreaterThan(0);
    const suffix = '\n\n（诊断内容已截断）';
    report.bottlenecks[0].evidence = 'x'.repeat(12_000 - suffix.length - '~~~~json'.length - opening);

    const markdown = formatMekaReviewDiagnosticsForChat(report);
    expect(markdown.length).toBeLessThanOrEqual(12_000);
    expect(markdown).toMatch(/（诊断内容已截断）$/u);
    expect(markdown).not.toContain('~~~~');
  });
});
