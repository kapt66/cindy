import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash, webcrypto } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGhostPageBridge } from '../../../shared/ghostPageBridge.js';
import { handleMekaP4ElectronRequest, mekaReviewStartSession, readApprovedMekaP4Plugin, dispatchMekaP4HostRequest, collectCandidateWorkspaces, scanCandidateChanges, publishNativeP4Review, isMekaNativeReviewOrigin, isMekaP4ReviewOrigin, invalidateMekaP4SubmittedReview, readMekaP4SwarmReviewState, type MekaP4HostRouteDeps, type MekaP4Run } from '../mekaP4HostRoute.js';
import { findActiveP4SubmittedReviews, recordP4SubmittedReview, type ExecP4, type P4Record } from '../../meka-p4-host/index.js';
import { snapshotWritableRoots, withReviewJournal, type ReviewReceipt } from '../../meka-p4-host/p4ReviewJournal.js';
import { P4CliDiagnostic } from '../../meka-p4-host/p4CliDiscovery.js';
import { createMcprReviewProvider } from '../../meka-psb/mcprReviewProvider.js';
import { listMekaReviewEvents } from '../../meka-psb/mekaReviewEventRing.js';
import { createGhostInstallReceipt, GhostInstallReceiptStore } from '../ghostInstallReceipt.js';
import { validateGhostManifest } from '../../../shared/ghost.js';
import { installedMarketManifestIdentity } from '../../plugin-market/installedManifestIdentity.js';
import { readInstalledGhostManifestSnapshot } from '../../installedGhostManifest.js';
import { PluginMarketLedger } from '../../plugin-market/ledger.js';
import { loadConnectionAudienceResolver } from '../connectionAudienceResolver.js';
import { MEKA_MANAGED_AUTOMATION_ACTIONS } from '../../../shared/meka-managed-automation.js';
import { readMcprHeadFileSize } from '../mekaReviewGitChecks.js';

let directory: string;
beforeEach(async () => { directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'meka-p4-route-'))); });
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }); });

function fixture(overrides: Partial<MekaP4HostRouteDeps> = {}) {
  const execP4 = vi.fn<ExecP4>(async ([cmd], { directory: root }): Promise<P4Record[]> =>
    cmd === 'info' ? [{ clientName: 'client', userName: 'user', clientRoot: root }] : []);
  const runs = vi.fn(async () => []);
  const session = vi.fn(async () => ({ workingDir: directory, status: 'active', remoteHostId: null, workspaceKind: 'meka' }));
  const deps: MekaP4HostRouteDeps = {
    current: () => true, approvedPlugin: () => ({ id: 'meka-workspace', revision: 'receipt-1' }),
    focusedSession: () => 'focused', callSession: (instance, callId) => instance === 'verified-instance' && callId === 'live' ? 'task-1' : undefined,
    session, runs, policy: vi.fn(), journalDirectory: path.join(directory, 'unused'), execP4,
    deviceId: () => 'desktop-device', reviewAccountEmail: () => 'local@example.test',
    orcaCandidateMembers: async () => [], ...overrides,
  };
  const send = vi.fn(async payload => dispatchMekaP4HostRequest(deps, 'verified-instance', payload));
  const bridge = createGhostPageBridge({ ping: async () => ({ ok: true, id: 'verified-instance' }), send }).api;
  return { bridge, send, execP4, runs, session, deps };
}
it('returns the person picker result through the workspace host request and rejects an unrelated task', async () => {
  const person = { email: 'alice@example.test', name: 'Alice' };
  const pickPerson = vi.fn(async () => ({ cancelled: false, person, people: [person] }));
  const h = fixture({ pickPerson });
  const request = { kind: 'meka-p4', action: 'pick_person', mode: 'single', title: 'Reassign' };
  await expect(h.bridge.request(request)).resolves.toEqual({ ok: true, result: { cancelled: false, person, people: [person] } });
  expect(pickPerson).toHaveBeenCalledExactlyOnceWith({ mode: 'single', title: 'Reassign', sessionId: 'focused' }, expect.any(AbortSignal));
  await expect(h.bridge.request({ ...request, sessionId: 'unrelated' })).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(pickPerson).toHaveBeenCalledOnce();
});

it('forwards supported picker disciplines and rejects unknown ones', async () => {
  const pickPerson = vi.fn(async () => ({ cancelled: true, person: null, people: [] }));
  const { bridge } = fixture({ pickPerson });
  const request = { kind: 'meka-p4', action: 'pick_person' };
  for (const discipline of ['program', 'all']) {
    await expect(bridge.request({ ...request, discipline })).resolves.toMatchObject({ ok: true });
    expect(pickPerson).toHaveBeenLastCalledWith({ discipline, sessionId: 'focused' }, expect.any(AbortSignal));
  }
  await expect(bridge.request({ ...request, discipline: 'other' })).resolves.toMatchObject({ code: 'INVALID_REQUEST' });
  expect(pickPerson).toHaveBeenCalledTimes(2);
});

describe('Meka review action confirmation', () => {
  const options = { reviewTitle: 'Engine update', title: 'Merge review', description: 'Review the impact.',
    confirmLabel: 'Merge now', jiraKey: 'APP-42' };
  const request = { kind: 'meka-p4', action: 'confirm_review_action', reviewAction: 'force_merge', ...options };
  const submitTarget = { runId: 'run-1', expectedRevision: 2 };

  it.each(['cancel', 'escalate_to_program_intervention', 'force_merge', 'approve_high_risk', 'reject_high_risk', 'retry_merge'])(
    'advertises and forwards the approved workspace action %s', async reviewAction => {
      const result = { cancelled: false as const, reason: 'Reviewed', confirmDetachGroup: true };
      const confirmReviewAction = vi.fn(async () => result);
      const { bridge } = fixture({ confirmReviewAction });
      await expect(bridge.request({ kind: 'meka-p4', action: 'capabilities' })).resolves.toEqual({
        ok: true, result: { actions: ['confirm_review_action'] },
      });
      const target = reviewAction === 'cancel' ? { submitTarget } : {};
      await expect(bridge.request({ ...request, reviewAction, ...target })).resolves.toEqual({ ok: true, result });
      expect(confirmReviewAction).toHaveBeenCalledExactlyOnceWith({ ...options, reviewAction, ...target, sessionId: 'focused' }, expect.any(AbortSignal));
    });

  it('forwards merge defaults and the selected merge options without collapsing false or empty values', async () => {
    const mergeOptionsEditor = { provider: 'p4', defaultDescription: 'Original', defaultCleanupPendingChangelist: false,
      defaultJobs: ['JOB-10'], defaultFixStatus: 'closed' };
    const result = { cancelled: false as const, mergeOptions: {
      p4: { cleanupPendingChangelist: false, commitDescription: '', jobs: [], fixStatus: '' },
    } };
    const confirmReviewAction = vi.fn(async () => result);
    const { bridge } = fixture({ confirmReviewAction });
    await expect(bridge.request({ ...request, mergeOptionsEditor })).resolves.toEqual({ ok: true, result });
    expect(confirmReviewAction).toHaveBeenCalledExactlyOnceWith({
      ...options, reviewAction: 'force_merge', mergeOptionsEditor, sessionId: 'focused',
    }, expect.any(AbortSignal));
  });

  it.each([true, false])('accepts the legacy option %s when cancellation has a submit target', async defaultChecked => {
    const upstreamCloseOption = { defaultChecked, targetType: 'local_p4', reviewRef: '#42' };
    const result = { cancelled: false as const, closeUpstreamReview: true as const };
    const confirmReviewAction = vi.fn(async () => result);
    const { bridge } = fixture({ confirmReviewAction });
    await expect(bridge.request({ ...request, reviewAction: 'cancel', upstreamCloseOption, submitTarget })).resolves.toEqual({ ok: true, result });
    expect(confirmReviewAction).toHaveBeenCalledExactlyOnceWith({
      ...options, reviewAction: 'cancel', upstreamCloseOption, submitTarget, sessionId: 'focused',
    }, expect.any(AbortSignal));
  });

  it('rejects a legacy cancel confirmation without a submit target', async () => {
    const confirmReviewAction = vi.fn(async () => ({ cancelled: true as const }));
    const { bridge } = fixture({ confirmReviewAction });
    await expect(bridge.request({ ...request, reviewAction: 'cancel' })).resolves.toMatchObject({
      ok: false, code: 'MEKA_REVIEW_UNAVAILABLE', message: expect.stringContaining('请更新提审看板插件'),
    });
    expect(confirmReviewAction).not.toHaveBeenCalled();
  });

  it('rejects malformed upstream close options and options offered for a non-cancel action', async () => {
    const confirmReviewAction = vi.fn(async () => ({ cancelled: true as const }));
    const { bridge } = fixture({ confirmReviewAction });
    const option = { defaultChecked: true };
    for (const input of [
      { ...request, upstreamCloseOption: option },
      ...[{ defaultChecked: 'true' }, { targetType: 'unknown' }, { reviewRef: 'a'.repeat(257) },
        { reviewRef: 'bad\nref' }, { unknown: true }].map(fields => ({
        ...request, reviewAction: 'cancel', upstreamCloseOption: { ...option, ...fields },
      })),
    ]) await expect(bridge.request(input)).resolves.toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
    expect(confirmReviewAction).not.toHaveBeenCalled();
  });

  it.each([
    { provider: 'other' },
    { defaultDescription: 'x'.repeat(16_385) },
    { defaultFixStatus: 'x'.repeat(65) },
    { defaultJobs: ['x'.repeat(129)] },
    { defaultJobs: Array.from({ length: 21 }, (_, index) => 'JOB-' + index) },
    { defaultRemoveSourceBranch: 'false' },
    { defaultSquash: 0 },
    { unexpected: true },
  ])('rejects malformed merge editor settings before opening the dialog', async fields => {
    const confirmReviewAction = vi.fn(async () => ({ cancelled: true as const }));
    const { bridge } = fixture({ confirmReviewAction });
    await expect(bridge.request({ ...request, mergeOptionsEditor: { provider: 'gitlab', ...fields } }))
      .resolves.toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
    expect(confirmReviewAction).not.toHaveBeenCalled();
  });

  it('validates the merge preview target and bounds the reason at 512 characters', async () => {
    const confirmReviewAction = vi.fn(async () => ({ cancelled: true as const }));
    const { bridge } = fixture({ confirmReviewAction });
    const mergePreviewTarget = { runId: 'run-42', expectedRevision: 2, psbOrigin: 'https://psb.example.invalid' };
    const reason = { visible: true, required: false, maxLength: 512 };
    await expect(bridge.request({ ...request, mergePreviewTarget, reason })).resolves.toMatchObject({ ok: true });
    for (const invalid of [{ reviewAction: 'cancel' }, { reason: { ...reason, maxLength: 513 } },
      { mergePreviewTarget: { ...mergePreviewTarget, expectedRevision: 0 } }]) {
      await expect(bridge.request({ ...request, mergePreviewTarget, reason, ...invalid })).resolves.toMatchObject({ code: 'INVALID_REQUEST' });
    }
    expect(confirmReviewAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mergePreviewTarget, reason }), expect.any(AbortSignal));
  });

  it('rejects LLM, mismatched task, foreign plugin, shared relay, and unexpected fields', async () => {
    const confirmReviewAction = vi.fn(async () => ({ cancelled: true as const }));
    const { bridge, deps } = fixture({ confirmReviewAction });
    for (const extra of [{ callId: 'live' }, { sessionId: 'elsewhere' }]) {
      await expect(bridge.request({ ...request, ...extra })).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    }
    await expect(bridge.request({ ...request, detachConfirm: { required: true, label: 'Merge separately', unexpected: true } }))
      .resolves.toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
    await expect(fixture({ confirmReviewAction, nativeReviewCapability: true }).bridge.request(request))
      .resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    deps.approvedPlugin = () => ({ id: 'meka-p4', revision: 'receipt-1' });
    await expect(bridge.request(request)).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(confirmReviewAction).not.toHaveBeenCalled();
  });

  it('discards a confirmation when its approval or account expires', async () => {
    let current = true;
    const h = fixture({ current: () => current, confirmReviewAction: async () => {
      current = false;
      return { cancelled: false };
    } });
    await expect(h.bridge.request(request)).resolves.toEqual({ ok: true, result: { cancelled: true } });
  });
});

describe('Meka workspace diagnostics routing', () => {
  it('uses the focused task and forwards a projected plugin snapshot to the host collector', async () => {
    const result = { schemaVersion: 1 as const, scope: 'local' as const, timedOut: false, bottlenecks: [], sections: {}, markdown: 'diagnostics' };
    const diagnoseReview = vi.fn(async () => result);
    const h = fixture({ diagnoseReview });
    const request = { kind: 'meka-p4', action: 'diagnose_review', runId: 'run-1', includeLogs: true,
      pluginSnapshot: { polling: { active: true, lastTickAt: '2026-12-10T00:00:00Z' }, leaseToken: 'private' } };
    expect(await h.bridge.request(request)).toEqual({ ok: true, result });
    expect(diagnoseReview).toHaveBeenCalledExactlyOnceWith({ sessionId: 'focused', runId: 'run-1', includeLogs: true },
      { polling: { active: true, lastTickAt: '2026-12-10T00:00:00Z' } });
    expect(await h.bridge.request({ ...request, sessionId: 'other-session' })).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(diagnoseReview).toHaveBeenCalledTimes(1);
  });

  it('opens the diagnostics dialog and acknowledges only a pending plugin snapshot reply', async () => {
    const requestId = '37c963f8-450b-4264-8e4a-82493f0de2fc';
    const openReviewDiagnostics = vi.fn(() => true);
    const acceptDiagnosticsSnapshot = vi.fn((id: string) => id === requestId);
    const h = fixture({ openReviewDiagnostics, acceptDiagnosticsSnapshot });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'open_review_diagnostics' })).toEqual({ ok: true, result: { opened: true } });
    expect(openReviewDiagnostics).toHaveBeenCalledExactlyOnceWith('focused');
    const response = { kind: 'meka-p4', action: 'diagnostics_snapshot_reply', requestId, pluginSnapshot: { pluginVersion: '1.2' } };
    expect(await h.bridge.request(response)).toEqual({ ok: true, result: { accepted: true } });
    expect(await h.bridge.request({ ...response, requestId: 'cf269eeb-43ba-4a42-8c68-10af5f0767dd' })).toMatchObject({ code: 'PERMISSION_DENIED' });
    h.deps.approvedPlugin = () => ({ id: 'meka-p4', revision: 'receipt-1' });
    expect(await h.bridge.request(response)).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(acceptDiagnosticsSnapshot).toHaveBeenCalledTimes(2);
  });
});

describe('Meka managed automation routing', () => {
  const request = { kind: 'meka-p4', managedKey: 'local_check' };
  const reply = { opened: true, scheduleId: 'schedule-1' };

  it('advertises the approved capability and allows inspection without consuming a panel gesture', async () => {
    const managedAutomation = vi.fn(async () => reply);
    const consumeManagedAutomationGesture = vi.fn(() => false);
    const h = fixture({ managedAutomation, localCheckExecution: async () => ({ executions: [] }),
      consumeManagedAutomationGesture, canManageAutomation: () => true });
    await expect(h.bridge.request({ kind: 'meka-p4', action: 'capabilities' })).resolves.toEqual({
      ok: true, result: { actions: MEKA_MANAGED_AUTOMATION_ACTIONS },
    });
    await expect(h.bridge.request({ ...request, action: 'inspect_managed_automation', callId: 'live' })).resolves.toMatchObject({ ok: true });
    expect(consumeManagedAutomationGesture).not.toHaveBeenCalled();
    expect(managedAutomation).toHaveBeenCalledExactlyOnceWith('verified-instance',
      { managedKey: 'local_check', action: 'inspect_managed_automation' }, expect.any(Function));
  });

  it('allows readback without a gesture and requires a verified panel gesture to open or stop a check', async () => {
    const localCheckExecution = vi.fn(async () => ({ executions: [] }));
    const gesture = vi.fn(() => true);
    const h = fixture({ localCheckExecution, consumeManagedAutomationGesture: gesture, canManageAutomation: () => true });
    await expect(h.bridge.request({ ...request, action: 'list_local_check_executions' }))
      .resolves.toEqual({ ok: true, result: { executions: [] } });
    expect(gesture).not.toHaveBeenCalled();
    const commands = [{ action: 'open_local_check_session', sessionId: 'scheduled' },
      { action: 'stop_local_check_session', sessionId: 'scheduled', reviewRunId: 'run-1' }];
    for (const command of commands) {
      await expect(h.bridge.request({ ...request, ...command, callId: 'live' })).resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
      gesture.mockReturnValueOnce(false);
      await expect(h.bridge.request({ ...request, ...command })).resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
      await expect(h.bridge.request({ ...request, ...command })).resolves.toMatchObject({ ok: true });
    }
    expect(localCheckExecution).toHaveBeenCalledTimes(3);
  });

  it('rejects writes from LLM calls, requires a trusted gesture and rejects unknown managed keys', async () => {
    const managedAutomation = vi.fn(async () => reply);
    const gesture = vi.fn(() => false).mockReturnValueOnce(true);
    const h = fixture({ managedAutomation, consumeManagedAutomationGesture: gesture, canManageAutomation: () => true });
    const actions = [{ action: 'ensure_managed_automation', syncDefaultModel: true },
      { action: 'toggle_managed_automation', enabled: true }, { action: 'open_managed_automation_runs' }];
    for (const action of actions) {
      await expect(h.bridge.request({ ...request, ...action, callId: 'live' })).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    }
    await expect(h.bridge.request({ ...request, ...actions[0], managedKey: 'other' })).resolves.toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
    expect(gesture).not.toHaveBeenCalled();
    await expect(h.bridge.request({ ...request, ...actions[2] })).resolves.toEqual({ ok: true, result: reply });
    await expect(h.bridge.request({ ...request, ...actions[0] })).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(managedAutomation).toHaveBeenCalledOnce();
  });

  it.each(['open_plugin_settings', 'open_model_settings'] as const)('requires a fresh panel gesture for %s', async action => {
    const managedAutomation = vi.fn(async () => ({ opened: true }));
    const gesture = vi.fn(() => false).mockReturnValueOnce(true);
    const h = fixture({ managedAutomation, consumeManagedAutomationGesture: gesture, canManageAutomation: () => true });
    await expect(h.bridge.request({ ...request, action, callId: 'live' })).resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(gesture).not.toHaveBeenCalled();
    await expect(h.bridge.request({ ...request, action })).resolves.toEqual({ ok: true, result: { opened: true } });
    await expect(h.bridge.request({ ...request, action })).resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(managedAutomation).toHaveBeenCalledExactlyOnceWith('verified-instance',
      { managedKey: 'local_check', action }, expect.any(Function));
  });

  it.each([['meka-p4', true], ['meka-workspace', false]] as const)('rejects missing plugin authority or its own event declaration (%s, %s)', async (id, declared) => {
    const managedAutomation = vi.fn(async () => reply);
    const h = fixture({ managedAutomation, approvedPlugin: () => ({ id, revision: 'receipt' }), canManageAutomation: () => declared });
    await expect(h.bridge.request({ kind: 'meka-p4', action: 'capabilities' })).resolves.toMatchObject({ ok: true, result: { actions: [] } });
    await expect(h.bridge.request({ ...request, action: 'inspect_managed_automation' })).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(managedAutomation).not.toHaveBeenCalled();
  });

  it('keeps an unexpected scheduler failure in the diagnostic ring without exposing credentials', async () => {
    const managedAutomation = vi.fn(async () => { throw new Error('Invalid cron expression; Authorization: Bearer fixture-token'); });
    const h = fixture({ managedAutomation, canManageAutomation: () => true, consumeManagedAutomationGesture: () => true });
    await expect(h.bridge.request({ ...request, action: 'ensure_managed_automation' })).resolves.toMatchObject({
      ok: false, code: 'MEKA_REVIEW_UNAVAILABLE', message: expect.stringContaining('Invalid cron expression'),
      details: { stage: 'diagnose', summary: 'Invalid cron expression; Authorization: [redacted]' },
    });
    const event = listMekaReviewEvents().find(entry => entry.action === 'ensure_managed_automation');
    expect(event).toMatchObject({ ok: false, errorCode: 'MEKA_REVIEW_UNAVAILABLE',
      message: 'Invalid cron expression; <redacted:credential>' });
  });
});

it('advertises and delivers global toasts only for approved workspace panel requests', async () => {
  const showToast = vi.fn(() => true);
  const consumeManagedAutomationGesture = vi.fn(() => false);
  const h = fixture({ showToast, consumeManagedAutomationGesture });
  await expect(h.bridge.request({ kind: 'meka-p4', action: 'capabilities' })).resolves.toEqual({
    ok: true, result: { actions: ['show_toast'] },
  });
  const request = { kind: 'meka-p4', action: 'show_toast', message: '自动初检已启用', variant: 'success' };
  await expect(h.bridge.request(request)).resolves.toEqual({ ok: true, result: { shown: true } });
  await expect(h.bridge.request({ ...request, callId: 'live' })).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  await expect(h.bridge.request({ ...request, message: 'x'.repeat(201) })).resolves.toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
  await expect(h.bridge.request({ ...request, variant: 'loading' })).resolves.toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
  h.deps.approvedPlugin = () => ({ id: 'meka-p4', revision: 'receipt-1' });
  await expect(h.bridge.request(request)).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(showToast).toHaveBeenCalledExactlyOnceWith({ message: request.message, variant: 'success' });
  expect(consumeManagedAutomationGesture).not.toHaveBeenCalled();
});

describe('Meka workspace candidate discovery and scan', () => {
  const collect = (sessionId: string) => ({ kind: 'meka-p4', action: 'collect_candidate_workspaces', sessionId });
  const scan = (sessionId: string, directories: string[]) => ({ kind: 'meka-p4', action: 'scan_candidate_changes', sessionId, directories });
  type Session = Awaited<ReturnType<MekaP4HostRouteDeps['session']>>;
  const local = (workingDir: string, title?: string): Session => ({ status: 'active', workingDir, title, workspaceKind: 'meka' });

  it.each(['meka-p4', 'unrelated'])('denies candidate actions to %s before reading account data', async id => {
    const orcaCandidateMembers = vi.fn();
    const h = fixture({ approvedPlugin: () => ({ id, revision: 'receipt' }), orcaCandidateMembers });
    for (const request of [collect('lead'), scan('lead', [directory])]) {
      expect(await h.bridge.request(request)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    }
    expect(h.session).not.toHaveBeenCalled();
    expect(orcaCandidateMembers).not.toHaveBeenCalled();
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it('merges same-team local candidates from either the Lead or a Worker', async () => {
    const siblingDir = path.join(directory, 'second project');
    await mkdir(siblingDir);
    const originAlias = process.platform === 'win32' ? directory.toUpperCase() : path.join(directory, '.');
    const referrals = new Map<string, Session>([
      ['lead', local(directory, 'Lead task')],
      ['worker', local(originAlias, 'Worker task')],
      ['sibling', { ...local(siblingDir), status: 'archived', workingDir: siblingDir }],
      ['psb', { status: 'active', workingDir: null, remoteHostId: 'psb:remote-1' }],
      ['psb-peer', { status: 'active', workingDir: directory, remoteHostId: 'psb:remote-2' }],
      ['shared', { status: 'active', workingDir: siblingDir, remoteHostId: 'psb:shared-remote', deviceLinkDeviceId: 'shared-peer' }],
      ['ssh', { status: 'active', workingDir: siblingDir, remoteHostId: 'ssh:other' }],
      ['device-worker', local(siblingDir)],
      ['deleted', { status: 'deleted', workingDir: siblingDir }],
      ['unrelated', local(directory)],
    ]);
    const session = vi.fn(async id => referrals.get(id) ?? null);
    const orcaCandidateMembers = vi.fn(async () => [
      { sessionId: 'lead' },
      { sessionId: 'worker', workerLabel: 'Developer' },
      { sessionId: 'sibling' },
      { sessionId: 'psb', workerLabel: 'Remote' },
      { sessionId: 'psb-peer', executionDeviceId: 'other-device' },
      { sessionId: 'shared' }, { sessionId: 'ssh' }, { sessionId: 'deleted' }, { sessionId: 'missing' },
      { sessionId: 'device-worker', executionDeviceId: 'other-device' },
    ]);
    const psbSessionStatus = vi.fn();
    let focused = 'lead';
    const h = fixture({ session, orcaCandidateMembers, psbSessionStatus, focusedSession: () => focused });
    const sibling = { sourceKind: 'orca_worker', sessionId: 'sibling', sourceSessionIds: ['sibling'], canonicalDir: siblingDir };
    expect(await h.bridge.request(collect('lead'))).toEqual({ ok: true, result: {
      originSessionId: 'lead', deviceId: 'desktop-device', originScope: { kind: 'local_session' },
      localCandidates: [{ sourceKind: 'main_session', sessionId: 'lead', sourceSessionIds: ['lead', 'worker'],
        canonicalDir: directory, title: 'Lead task' }, sibling],
      linkedRemoteWorkspaces: [], linkedRemoteProjects: [],
    } });
    focused = 'worker';
    expect(await h.bridge.request(collect('worker'))).toEqual({ ok: true, result: {
      originSessionId: 'worker', deviceId: 'desktop-device', originScope: { kind: 'local_session' },
      localCandidates: [{ sourceKind: 'main_session', sessionId: 'worker', sourceSessionIds: ['worker', 'lead'],
        canonicalDir: directory, title: 'Worker task', workerLabel: 'Developer' }, sibling],
      linkedRemoteWorkspaces: [], linkedRemoteProjects: [],
    } });
    expect(orcaCandidateMembers.mock.calls).toEqual([['lead'], ['worker']]);
    expect(psbSessionStatus.mock.calls).toEqual([['remote-1'], ['remote-1']]);
    expect(session).not.toHaveBeenCalledWith('unrelated');
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it('finds lightweight Orca worker projects in a remote-only lookup and merges worker sources', async () => {
    const sessions = new Map<string, Session>([
      ['lead', local(directory)],
      ['worker', { status: 'active', workingDir: null, remoteHostId: 'psb:upstream', title: 'Feature' }],
      ['duplicate', { status: 'active', workingDir: null, remoteHostId: 'psb-project:personal' }],
      ['workspace', { status: 'active', workingDir: null, remoteHostId: 'psb:heavy' }],
      ['direct', { status: 'active', workingDir: null, remoteHostId: 'psb-project:other' }],
      ['mcpr', { status: 'active', workingDir: null, remoteHostId: 'mcpr:instance-1' }],
      ['shared', { status: 'active', workingDir: null, remoteHostId: 'psb-project:private', deviceLinkDeviceId: 'peer' }],
      ['remote-peer', { status: 'active', workingDir: null, remoteHostId: 'psb-project:peer' }],
    ]);
    const psbSessionStatus = vi.fn(async (id: string) => id === 'upstream'
      ? { session: { id, workspaceId: 'proj:personal' } }
      : { session: { id, workspaceId: 'workspace' }, workspace: { id: 'workspace' } });
    const { deps } = fixture({ session: async id => sessions.get(id) ?? null, psbSessionStatus,
      orcaCandidateMembers: async () => [
        { sessionId: 'worker', workerLabel: 'Implementer' }, { sessionId: 'duplicate' }, { sessionId: 'workspace' },
        { sessionId: 'direct' }, { sessionId: 'mcpr' }, { sessionId: 'shared' }, { sessionId: 'remote-peer', executionDeviceId: 'another-device' },
      ] });
    await expect(collectCandidateWorkspaces(deps, 'lead', () => {}, true, true, false)).resolves.toMatchObject({
      localCandidates: [], linkedRemoteWorkspaces: [], linkedRemoteProjects: [
        { remoteProjectId: 'personal', sourceKind: 'orca_worker', sessionId: 'worker', psbSessionId: 'upstream',
          sourceSessionIds: ['worker', 'duplicate'], title: 'Feature', workerLabel: 'Implementer' },
        { remoteProjectId: 'other', sourceKind: 'orca_worker', sessionId: 'direct', sourceSessionIds: ['direct'] },
      ], linkedMcprProjects: [{ remoteProjectId: 'instance-1', sourceKind: 'orca_worker', sessionId: 'mcpr', sourceSessionIds: ['mcpr'] }],
    });
    expect(psbSessionStatus.mock.calls).toEqual([['upstream'], ['heavy']]);
    psbSessionStatus.mockClear();
    await expect(collectCandidateWorkspaces(deps, 'lead', () => {}, false, true)).resolves.toMatchObject({
      localCandidates: [{ sessionId: 'lead' }], linkedRemoteProjects: [],
    });
    expect(psbSessionStatus).not.toHaveBeenCalled();
  });

  it('uses an independent MCPR project as the sole origin without checking P4 or its Orca team', async () => {
    const orcaCandidateMembers = vi.fn();
    const psbSessionStatus = vi.fn();
    const { deps } = fixture({ orcaCandidateMembers, psbSessionStatus,
      session: async () => ({ status: 'active', workingDir: directory, remoteHostId: 'mcpr:instance-1' }) });
    await expect(collectCandidateWorkspaces(deps, 'focused', () => {}, true, true)).resolves.toMatchObject({
      originScope: { kind: 'remote_mcpr_project', remoteProjectId: 'instance-1' }, localCandidates: [], linkedRemoteWorkspaces: [], linkedRemoteProjects: [],
    });
    expect(orcaCandidateMembers).not.toHaveBeenCalled();
    expect(psbSessionStatus).not.toHaveBeenCalled();
  });

  it('does not expand an absent, deleted, or Device Link origin into a team', async () => {
    const orcaCandidateMembers = vi.fn();
    let focused = '';
    const h = fixture({ orcaCandidateMembers, focusedSession: () => focused, session: async id => {
      if (id === 'shared') return { ...local(directory)!, deviceLinkDeviceId: 'shared-peer' };
      if (id === 'deleted') return { ...local(directory)!, status: 'deleted' };
      if (id === 'ordinary') return { status: 'active', workingDir: directory };
      if (id === 'psb') return { ...local(directory)!, remoteHostId: 'psb:upstream' };
      return null;
    } });
    for (const id of ['missing', 'shared', 'deleted', 'ordinary']) {
      focused = id;
      expect(await h.bridge.request(collect(id))).toMatchObject({ code: 'PERMISSION_DENIED' });
      expect(await h.bridge.request(scan(id, [directory]))).toMatchObject({ code: 'PERMISSION_DENIED' });
    }
    expect(orcaCandidateMembers).not.toHaveBeenCalled();
  });

  it.each([
    { workspaceId: 'workspace', kind: 'remote_workspace', linked: [{ psbSessionId: 'upstream', workspaceId: 'workspace', sessionId: 'focused' }] },
    { workspaceId: 'proj:personal', kind: 'remote_project', linked: [] },
  ])('collects only the bound repositories for $kind', async ({ workspaceId, kind, linked }) => {
    const psbSessionStatus = vi.fn(async (id: string) => ({ session: { id, workspaceId }, workspace: { id: workspaceId } }));
    const orcaCandidateMembers = vi.fn(async () => [{ sessionId: 'local-worker' }]);
    const h = fixture({ psbSessionStatus, orcaCandidateMembers, session: async () => ({
      status: 'active', workingDir: directory, remoteHostId: 'psb:upstream',
    }) });
    await expect(h.bridge.request(collect('focused'))).resolves.toMatchObject({ ok: true, result: {
      originScope: { kind }, localCandidates: [], linkedRemoteWorkspaces: linked,
    } });
    expect(psbSessionStatus).toHaveBeenCalledExactlyOnceWith('upstream');
    expect(orcaCandidateMembers).not.toHaveBeenCalled();
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it.each(['psb:', 'psb: ', 'psb:remote\r\n', 'mcpr:', 'mcpr:bad/path', 'mcpr:bad id', 'ssh:host'])(
    'rejects an invalid remote review origin %s', remoteHostId => {
      expect(isMekaNativeReviewOrigin({ status: 'active', workingDir: null, remoteHostId })).toBe(false);
    },
  );

  it.each(['psb:remote-1', 'mcpr:instance-1'])('accepts a supported remote review origin %s only on the host', remoteHostId => {
    const session = { status: 'active', workingDir: null, remoteHostId };
    expect(isMekaNativeReviewOrigin(session)).toBe(true);
    expect(isMekaNativeReviewOrigin({ ...session, deviceLinkDeviceId: 'guest' })).toBe(false);
    expect(isMekaNativeReviewOrigin({ ...session, executionDeviceId: 'executor' })).toBe(false);
  });

  it('fails closed for a mismatched PSB binding', async () => {
    const remoteHostId = 'psb:upstream';
    const { deps } = fixture({ session: async () => ({ ...local(directory)!, remoteHostId }),
      psbSessionStatus: async () => ({ session: { id: 'unrelated', workspaceId: 'workspace' }, workspace: { id: 'workspace' } }) });
    await expect(collectCandidateWorkspaces(deps, 'focused', () => {}, true, true))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
  });

  it('rebuilds the directory allowlist and rejects the entire batch before launching P4', async () => {
    const project = path.join(directory, 'project');
    const worker = path.join(directory, 'worker');
    const outside = path.join(directory, 'outside');
    await Promise.all([mkdir(project), mkdir(worker), mkdir(outside)]);
    const link = path.join(project, 'junction');
    await symlink(outside, link, 'junction');
    const orcaCandidateMembers = vi.fn().mockResolvedValueOnce([{ sessionId: 'worker' }]).mockResolvedValue([]);
    const h = fixture({ orcaCandidateMembers, focusedSession: () => 'lead', session: async id => local(id === 'worker' ? worker : project) });
    expect(await h.bridge.request(collect('lead'))).toMatchObject({ ok: true, result: {
      localCandidates: [{ canonicalDir: project }, { canonicalDir: worker }],
    } });
    for (const forbidden of [worker, outside, link, 'project']) {
      expect(await h.bridge.request(scan('lead', [project, forbidden]))).toMatchObject({ code: 'PERMISSION_DENIED' });
    }
    expect(orcaCandidateMembers).toHaveBeenCalledTimes(5);
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it('reports dirty, clean and failed roots independently using only read commands', async () => {
    const clean = path.join(directory, 'clean');
    const failed = path.join(directory, 'unmapped');
    const dirty = path.join(directory, 'dirty');
    await Promise.all([mkdir(clean), mkdir(failed), mkdir(dirty)]);
    await writeFile(path.join(dirty, 'new.uasset'), 'asset');
    await writeFile(path.join(dirty, 'note.txt'), 'changed');
    const execP4 = vi.fn<ExecP4>(async ([command, flag], { directory: root }): Promise<P4Record[]> => {
      if (root === failed) throw new P4CliDiagnostic('P4 fstat: workspace does not match the P4 client view');
      if (command === 'info') return [{ clientName: 'client', userName: 'user', clientRoot: root }];
      if (command === 'fstat' && flag === '-Rs' && root === dirty) return [{ depotFile: '//depot/new.uasset' }];
      if (command === 'fstat' && root === dirty) return [
        { clientFile: path.join(root, 'new.uasset'), depotFile: '//depot/new.uasset', action: 'move/add', type: 'binary',
          change: '42', movedFile: '//depot/gone.uasset', unresolved: '1', otherLock0: 'other@client' },
        { clientFile: path.join(root, 'gone.uasset'), depotFile: '//depot/gone.uasset', action: 'move/delete', type: 'binary',
          change: '42', movedFile: '//depot/new.uasset' },
      ];
      if (command === 'reconcile' && root === dirty) return [
        { clientFile: 'note.txt', depotFile: '//depot/note.txt', action: 'edit', type: 'text' },
        { clientFile: 'extra.txt', action: 'add', type: 'text' },
        { clientFile: 'missing.txt', action: 'delete', type: 'text' },
      ];
      if (command === 'fstat' || command === 'reconcile') return [];
      throw new Error('Unexpected P4 command');
    });
    const h = fixture({ execP4, focusedSession: () => 'lead', session: async id => local(id === 'lead' ? dirty : id === 'clean' ? clean : failed),
      orcaCandidateMembers: async () => [{ sessionId: 'clean' }, { sessionId: 'failed' }] });
    const dirtyRequest = process.platform === 'win32' ? dirty.toUpperCase() : dirty;
    const directories = [failed, dirtyRequest, clean];
    expect(await h.bridge.request(scan('lead', directories))).toMatchObject({ ok: true, result: { results: [
      { directory: failed, vcsState: 'ready', error: expect.any(String) },
      { directory: dirtyRequest, vcsState: 'ready', files: [{ path: 'new.uasset' }, { path: 'gone.uasset' }] },
      { directory: clean, vcsState: 'ready', files: [] },
    ] } });
    expect(execP4.mock.calls.some(([[command]]) => command === 'reconcile')).toBe(false);
    execP4.mockClear();
    const reconciled = await scanCandidateChanges(h.deps, 'lead', directories, () => true, () => {}, async () => {},
      new AbortController().signal, false, { mode: 'reconcile' });
    expect(reconciled).toMatchObject({
      originSessionId: 'lead', results: [
        { directory: failed, hasChanges: false, files: [], error: 'P4 fstat: workspace does not match the P4 client view' },
        { directory: dirtyRequest, hasChanges: true, files: [
          { path: 'new.uasset', action: 'add', isBinary: true, changelist: 42, shelved: true, conflict: true,
            lockedBy: 'other@client', movedFile: 'gone.uasset' },
          { path: 'gone.uasset', action: 'delete', isBinary: true, changelist: 42, movedFile: 'new.uasset' },
          { path: 'note.txt', action: 'edit', isBinary: false, unopened: true },
          { path: 'extra.txt', action: 'add', isBinary: false, unopened: true },
          { path: 'missing.txt', action: 'delete', isBinary: false, unopened: true },
        ] },
        { directory: clean, hasChanges: false, files: [] },
      ],
    });
    const commandsFor = (root: string) => execP4.mock.calls.filter(([, context]) => context.directory === root).map(([[command]]) => command);
    expect(commandsFor(failed)).toEqual(['info']);
    expect(commandsFor(dirty)).toEqual(['info', 'fstat', 'fstat', 'reconcile']);
    expect(commandsFor(clean)).toEqual(['info', 'fstat', 'reconcile']);
    expect(execP4.mock.calls.filter(([[command]]) => command === 'reconcile').map(([args]) => args.slice(0, -1)))
      .toEqual(Array.from({ length: 2 }, () => ['reconcile', '-n', '-l', '-e', '-a', '-d', '-m', '-f']));
    expect(listMekaReviewEvents({ sessionId: 'lead' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'p4_fast_scan', ok: true, durationMs: expect.any(Number), message: expect.stringContaining('files=2') }),
      expect.objectContaining({ action: 'p4_deep_scan', ok: true, durationMs: expect.any(Number), message: expect.stringContaining('files=5') }),
    ]));
    expect(h.runs).not.toHaveBeenCalled();
  });

  it('limits concurrent scans to three distinct workspaces and keeps request order', async () => {
    const ids = ['lead', 'one', 'two', 'three', 'four'];
    const roots = new Map(ids.map(id => [id, path.join(directory, id)]));
    await Promise.all([...roots.values()].map(root => mkdir(root)));
    const firstWave = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let active = 0;
    let peak = 0;
    const execP4 = vi.fn<ExecP4>(async ([command]) => {
      if (command !== 'info') return [];
      peak = Math.max(peak, ++active);
      if (active === 3) firstWave.resolve();
      await release.promise;
      active--;
      return [{ clientName: 'client', userName: 'user' }];
    });
    const h = fixture({ execP4, focusedSession: () => 'lead', session: async id => local(roots.get(id)!),
      orcaCandidateMembers: async () => ids.slice(1).map(sessionId => ({ sessionId })) });
    const directories = [...roots.values(), roots.get('lead')!].reverse();
    const response = h.bridge.request(scan('lead', directories));
    await firstWave.promise;
    release.resolve();
    expect(await response).toMatchObject({ ok: true, result: { results: directories.map(directory => ({ directory, vcsState: 'ready' })) } });
    expect(peak).toBe(3);
    expect(execP4.mock.calls.filter(([[command]]) => command === 'info')).toHaveLength(ids.length);
  });

  it('returns CANCELLED when approval is revoked during collection or a scan', async () => {
    let approved = true;
    const approvedPlugin = () => approved ? { id: 'meka-workspace', revision: 'receipt' } : null;
    const revoke = async () => { approved = false; return []; };
    const reader = fixture({ approvedPlugin, focusedSession: () => 'lead', orcaCandidateMembers: revoke });
    expect(await reader.bridge.request(collect('lead'))).toMatchObject({ code: 'CANCELLED' });
    expect(reader.execP4).not.toHaveBeenCalled();

    approved = true;
    const execP4 = vi.fn<ExecP4>(revoke);
    const scanner = fixture({ approvedPlugin, focusedSession: () => 'lead', execP4 });
    expect(await scanner.bridge.request(scan('lead', [directory]))).toMatchObject({ code: 'CANCELLED' });
    expect(execP4).toHaveBeenCalledTimes(1);
  });
});

describe('Meka review origin authorization', () => {
  const request = (action: string, sessionId: string) => ({ kind: 'meka-p4', action, sessionId });
  const capability = (sessionId: string) => request('review_origin_capability', sessionId);

  it.each(['project', 'dialogue'] as const)('opens the native dialog from an ordinary %s without granting autonomous P4 access', async workspaceKind => {
    const workingDir = workspaceKind === 'project' ? directory : null;
    const origin = { status: 'active', workingDir, workspaceKind, mekaProjectId: null };
    const openReviewDialog = vi.fn(() => true);
    const h = fixture({ session: async () => origin, openReviewDialog, nativeReviewCapability: true,
      reviewCallSession: () => 'focused' });
    expect(isMekaNativeReviewOrigin(origin)).toBe(true);
    expect(isMekaP4ReviewOrigin(origin)).toBe(false);
    await expect(h.bridge.request(capability('focused'))).resolves.toMatchObject({ ok: true, result: { canStartReview: true } });
    await expect(h.bridge.request({ ...capability('focused'), callId: 'live' })).resolves.toMatchObject({ ok: true, result: { canStartReview: false } });
    await expect(h.bridge.request(request('open_review_dialog', 'focused'))).resolves.toMatchObject({ ok: true });
    expect(openReviewDialog).toHaveBeenCalledExactlyOnceWith('focused');
    await expect(h.bridge.request({ ...request('session_binding', 'focused'), callId: 'live' })).resolves.toMatchObject({ ok: false });
    await expect(h.bridge.request(request('collect_candidate_workspaces', 'focused'))).resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'archived' }, { deviceLinkDeviceId: 'guest' }, { executionDeviceId: 'executor' },
    { remoteHostId: 'ssh:another-host', workspaceKind: 'meka' },
  ])('rejects native dialogs and candidate collection for %o', async fields => {
    const origin = { workingDir: directory, status: 'active', ...fields };
    const openReviewDialog = vi.fn(() => true);
    const h = fixture({ session: async () => origin, openReviewDialog });
    expect(isMekaNativeReviewOrigin(origin)).toBe(false);
    await expect(h.bridge.request(request('open_review_dialog', 'focused'))).resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(collectCandidateWorkspaces(h.deps, 'focused', () => {}, true, true)).resolves.toBeNull();
    expect(openReviewDialog).not.toHaveBeenCalled();
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it.each(['project', 'dialogue'] as const)('limits native candidate directories for an ordinary %s', async workspaceKind => {
    const worker = path.join(directory, 'worker');
    const other = path.join(directory, 'unrelated');
    await Promise.all([mkdir(worker), mkdir(other)]);
    const workingDir = workspaceKind === 'project' ? directory : null;
    const sessions = new Map([
      ['focused', { status: 'active', workingDir, workspaceKind }],
      ['worker', { status: 'active', workingDir: worker, workspaceKind: 'project' }],
      ['unrelated', { status: 'active', workingDir: other, workspaceKind: 'project' }],
    ]);
    const session = vi.fn(async (id: string) => sessions.get(id) ?? null);
    const h = fixture({ session, orcaCandidateMembers: async () => [{ sessionId: 'worker' }] });
    const allowed = workingDir ? [{ sessionId: 'focused', canonicalDir: workingDir }, { sessionId: 'worker', canonicalDir: worker }] : [];
    await expect(collectCandidateWorkspaces(h.deps, 'focused', () => {}, true, true))
      .resolves.toMatchObject({ originScope: { kind: 'local_session' }, localCandidates: allowed });
    for (const forbidden of workingDir ? [other] : [directory, worker, other]) {
      await expect(scanCandidateChanges(h.deps, 'focused', [forbidden], () => true, () => {}, async () => {},
        new AbortController().signal, true)).resolves.toBeNull();
    }
    expect(session).not.toHaveBeenCalledWith('unrelated');
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it.each([
    { mekaProjectId: 'project', mekaRoleId: 'role' },
    { workspaceKind: 'meka' },
    { mekaRole: 'programmer' },
  ])('accepts an active host row with persisted identity %o', async identity => {
    const h = fixture({ session: async () => ({ status: 'active', workingDir: null, ...identity }) });
    expect(await h.bridge.request(capability('focused'))).toEqual({ ok: true, result: { sessionId: 'focused', canStartReview: true } });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'focused_session' })).toEqual({ ok: true, result: { sessionId: 'focused' } });
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it.each([
    {}, { mekaProjectId: 'incomplete' }, { workspaceKind: 'meka', remoteHostId: 'psb:session' },
    { workspaceKind: 'meka', deviceLinkDeviceId: 'guest-mirror' }, { workspaceKind: 'meka', status: 'archived' },
  ])('denies origins without the host-side Meka identity %o', async fields => {
    const h = fixture({ session: async () => ({ status: 'active', workingDir: directory, ...fields }) });
    expect(await h.bridge.request(capability('focused'))).toEqual({ ok: true, result: { sessionId: 'focused', canStartReview: false } });
    expect(await h.bridge.request(request('session_binding', 'focused'))).toMatchObject({ ok: false });
    expect(await h.bridge.request(request('collect_candidate_workspaces', 'focused'))).toMatchObject({ ok: false,
      code: 'remoteHostId' in fields ? 'MEKA_REVIEW_UNAVAILABLE' : 'PERMISSION_DENIED' });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory })).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it('does not allow a supplied ID to select another session, even when that row would qualify', async () => {
    const h = fixture();
    expect(await h.bridge.request(capability('different'))).toEqual({ ok: true, result: { sessionId: 'different', canStartReview: false } });
    expect(await h.bridge.request(request('collect_candidate_workspaces', 'different'))).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(await h.bridge.request(request('session_binding', 'different'))).toMatchObject({ ok: false });
    expect(h.session).not.toHaveBeenCalled();
    const trusted = fixture({ authorizedReviewSessionId: 'host-task' });
    expect(await trusted.bridge.request(capability('host-task'))).toMatchObject({ ok: true, result: { canStartReview: true } });
    expect(await trusted.bridge.request(capability('focused'))).toMatchObject({ ok: true, result: { canStartReview: false } });
  });

  it('opens directly for the focused PSB session and scopes the native capability to the host-selected session', async () => {
    const openReviewDialog = vi.fn(() => true);
    const session = async () => ({ status: 'active', workingDir: null, remoteHostId: 'psb:remote-workspace' });
    const psbSessionStatus = async (id: string) => ({ session: { id, workspaceId: 'workspace' }, workspace: { id: 'workspace' } });
    const h = fixture({ session, openReviewDialog, psbSessionStatus });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'open_review_dialog' })).toMatchObject({ ok: true });
    expect(await h.bridge.request(request('open_review_dialog', 'other'))).toMatchObject({ ok: false });
    expect(openReviewDialog.mock.calls).toEqual([['focused']]);
    const updateTarget = { runId: 'run-1', jiraKey: 'GAME-42', repoKey: 'gitlab:game/maps', targetType: 'psb_remote_git' };
    await expect(h.bridge.request({ ...request('open_review_dialog', 'focused'), updateTarget })).resolves.toMatchObject({ ok: true });
    await expect(h.bridge.request({ ...request('open_review_dialog', 'other'), updateTarget })).resolves.toMatchObject({ ok: false });
    expect(openReviewDialog.mock.calls).toEqual([['focused'], ['focused', updateTarget]]);
    const trusted = fixture({ session, psbSessionStatus, nativeReviewCapability: true, authorizedReviewSessionId: 'host-task' });
    expect(await trusted.bridge.request(capability('host-task'))).toMatchObject({ ok: true, result: { canStartReview: true } });
    expect(await trusted.bridge.request(capability('focused'))).toMatchObject({ ok: true, result: { canStartReview: false } });
  });

  it('keeps manual P4 inspection available in an ordinary local session', async () => {
    const h = fixture({ approvedPlugin: () => ({ id: 'meka-p4', revision: 'manual' }),
      session: async () => ({ status: 'active', workingDir: directory }) });
    expect(await h.bridge.request(capability('focused'))).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory })).toMatchObject({ ok: true });
  });

  it('withholds discovered candidates if the origin loses its binding during the lookup', async () => {
    let binding: string | null = 'programmer';
    const h = fixture({ session: async () => ({ status: 'active', workingDir: directory, mekaRole: binding }),
      orcaCandidateMembers: async () => { binding = null; return []; } });
    expect(await h.bridge.request(request('collect_candidate_workspaces', 'focused'))).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  });

  it('uses the batch origin and single-session ID for PSB creation requests only', () => {
    expect(mekaReviewStartSession('/api/auto-review/runs', 'POST', '{"sessionId":"one"}')).toBe('one');
    expect(mekaReviewStartSession('/api/auto-review/runs/batch', 'POST', '{"originSessionId":"lead","items":[{"sessionId":"worker"}]}')).toBe('lead');
    expect(mekaReviewStartSession('/api/auto-review/%72uns', 'POST', '{"originSessionId":"forged"}')).toBeNull();
    expect(mekaReviewStartSession('/api/auto-review/runs/batch', 'POST', '{}')).toBeNull();
    expect(mekaReviewStartSession('/api/auto-review/runs', 'GET', undefined)).toBeUndefined();
    expect(mekaReviewStartSession('/api/auto-review/runs/id/submit-review', 'POST', '{}')).toBeUndefined();
  });

  it('keeps the Electron tool request on its original approved session across focus changes', async () => {
    let focused = 'origin';
    let revision = 'receipt';
    let live = true;
    let callInstance = 'verified-instance';
    const h = fixture({
      focusedSession: () => focused,
      approvedPlugin: () => ({ id: 'meka-workspace', revision }),
      reviewCallSession: (instance, callId, approvalRevision) =>
        live && callId === 'call' && instance === callInstance && approvalRevision === 'receipt' ? 'origin' : null,
    });
    const invoke = (action: string, sessionId: string, callId?: string) => handleMekaP4ElectronRequest({
      id: 1, isDestroyed: () => false,
    }, 'verified-instance', { type: 'host-request', kind: 'meka-p4', action, sessionId, ...(callId ? { callId } : {}) },
    () => 'verified-instance', (id, payload, current) => dispatchMekaP4HostRequest({ ...h.deps, current }, id, payload));
    const capability = 'review_origin_capability';
    expect(await invoke(capability, 'origin', 'call')).toEqual({ ok: true, result: { sessionId: 'origin', canStartReview: true } });
    focused = 'other';
    expect(await invoke(capability, 'origin')).toMatchObject({ ok: true, result: { canStartReview: false } });
    expect(await invoke(capability, 'other')).toMatchObject({ ok: true, result: { canStartReview: true } });
    expect(await invoke(capability, 'origin', 'call')).toEqual({ ok: true, result: { sessionId: 'origin', canStartReview: true } });
    expect(await invoke('session_binding', 'origin', 'call')).toMatchObject({ ok: true, result: { sessionId: 'origin', workingDir: directory } });
    expect(await invoke(capability, 'other', 'call')).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await invoke(capability, 'other', 'wrong-call')).toMatchObject({ code: 'PERMISSION_DENIED' });
    focused = 'origin';
    callInstance = 'different-instance';
    expect(await invoke(capability, 'origin', 'call')).toMatchObject({ code: 'PERMISSION_DENIED' });
    callInstance = 'verified-instance';
    revision = 'reapproved';
    expect(await invoke(capability, 'origin', 'call')).toMatchObject({ code: 'PERMISSION_DENIED' });
    revision = 'receipt';
    live = false;
    expect(await invoke(capability, 'origin', 'call')).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await invoke(capability, 'origin')).toMatchObject({ ok: true, result: { canStartReview: true } });
  });
});

describe('Meka P4 cindy.request route', () => {
  const focusedRequest = { kind: 'meka-p4', action: 'focused_session' };

  it('projects only the eligible focused local task to the approved workspace plugin', async () => {
    const session = vi.fn(async () => ({ status: 'active', workingDir: directory, title: 'Review task', agentDeviceId: 'remote-agent', mekaProjectId: 'project', mekaRoleId: 'role' }));
    const h = fixture({ session });
    expect(await h.bridge.request(focusedRequest)).toEqual({
      ok: true, result: { sessionId: 'focused', title: 'Review task', workingDir: directory },
    });
    expect(session).toHaveBeenCalledExactlyOnceWith('focused');
    expect(h.runs).not.toHaveBeenCalled();
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it('denies the meka-p4 plugin and skips the read if no task is focused', async () => {
    const p4 = fixture({ approvedPlugin: () => ({ id: 'meka-p4', revision: 'receipt-1' }) });
    expect(await p4.bridge.request(focusedRequest)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(p4.session).not.toHaveBeenCalled();
    const h = fixture({ focusedSession: () => null });
    expect(await h.bridge.request(focusedRequest)).toEqual({ ok: true, result: { sessionId: null } });
    expect(h.session).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { status: 'deleted', workingDir: '/deleted' },
    { status: 'archived', workingDir: '/archived' },
    { status: 'active', workingDir: '/guest', deviceLinkDeviceId: 'guest-device' },
    { status: 'active', workingDir: '/ssh', remoteHostId: 'ssh:host' },
    { status: 'active', workingDir: '/malformed', remoteHostId: 'psb: ' },
    { status: 'active', workingDir: null },
  ])('omits an ineligible focused row %o', async row => {
    const h = fixture({ session: async () => row });
    expect(await h.bridge.request(focusedRequest)).toEqual({ ok: true, result: { sessionId: null } });
  });

  it('drops the focused row when focus or authorization changes during the read', async () => {
    let current = true;
    let focus = 'initial';
    const h = fixture({ current: () => current, focusedSession: () => focus, session: async () => {
      focus = 'other';
      return { status: 'active', workingDir: directory };
    } });
    expect(await h.bridge.request(focusedRequest)).toEqual({ ok: true, result: { sessionId: null } });
    const revoked = fixture({ current: () => current, session: async () => {
      current = false;
      return { status: 'active', workingDir: directory };
    } });
    expect(await revoked.bridge.request(focusedRequest)).toMatchObject({ ok: false, code: 'CANCELLED' });
  });
  it('reads an eligible bound task without a review run or P4', async () => {
    const h = fixture();
    const result = await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'focused' });
    expect(result).toEqual({ ok: true, result: { sessionId: 'focused', workingDir: directory } });
    expect(h.session).toHaveBeenCalledExactlyOnceWith('focused');
    expect(h.runs).not.toHaveBeenCalled();
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('requires the approved workspace plugin before reading any session data', async () => {
    const h = fixture({ approvedPlugin: () => ({ id: 'meka-p4', revision: 'receipt-1' }) });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'session' }))
      .toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(h.session).not.toHaveBeenCalled();
  });
  it.each([null, { status: 'deleted', workingDir: '/deleted' }])('returns SESSION_NOT_FOUND for %o', async row => {
    const h = fixture({ session: async () => row });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'missing' }))
      .toEqual({ ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'Session not found' } });
  });
  it('drops a binding read when account scope changes', async () => {
    let current = true;
    const h = fixture({ current: () => current, session: async () => {
      current = false;
      return { status: 'active', workingDir: directory };
    } });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'focused' }))
      .toMatchObject({ ok: false, code: 'CANCELLED' });
  });
  it('uses a local workspace with a remote Agent and rejects a device-link workspace', async () => {
    let deviceLinkDeviceId: string | null = null;
    const h = fixture({ session: async () => ({ status: 'active', workingDir: directory, workspaceKind: 'meka', agentDeviceId: 'remote-agent', deviceLinkDeviceId }) });
    const request = { kind: 'meka-p4', action: 'inspect_workspace', directory };
    expect(await h.bridge.request(request)).toMatchObject({ ok: true });
    deviceLinkDeviceId = 'remote-workspace';
    expect(await h.bridge.request(request)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'focused' }))
      .toMatchObject({ ok: false, error: { code: 'SESSION_NOT_FOUND' } });
  });
  it.each(['meka-workspace', 'meka-p4'])('dispatches the existing host-request envelope for approved %s', async id => {
    const h = fixture({ approvedPlugin: () => ({ id, revision: 'receipt-1' }) });
    await writeFile(path.join(directory, 'a.txt'), 'file');
    const reply = await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory, paths: ['a.txt'], includeDiff: true, callId: 'live' });
    expect(reply).toMatchObject({ ok: true, result: { opened: [], diffText: '', diffStats: { fileCount: 0, addedLines: 0, deletedLines: 0 },
      fileDigests: { 'a.txt': expect.stringMatching(/^[a-f0-9]{64}$/) } } });
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'host-request', kind: 'meka-p4' }));
    expect(h.session).toHaveBeenCalledWith('task-1');
    expect(h.runs).not.toHaveBeenCalled();
  });
  it.each([null, { id: 'regular-plugin', revision: 'receipt' }])('denies undeclared or ordinary plugin %o', async approved => {
    const h = fixture({ approvedPlugin: () => approved });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory })).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('does not use focused task authority when the plugin sends an expired call ID', async () => {
    const h = fixture();
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory, callId: 'expired' }))
      .toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('rejects remote sessions and treats other host request families as unhandled', async () => {
    const h = fixture({ session: async () => ({ workingDir: directory, status: 'active', remoteHostId: 'remote' }) });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory })).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await h.bridge.request({ kind: 'app-context' })).toBeUndefined();
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('drops the response when the account generation changes during the command', async () => {
    let current = true;
    const h = fixture({ current: () => current, execP4: async () => { current = false; return []; } });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory })).toMatchObject({ ok: false, code: 'CANCELLED' });
  });
  it('does not trust a plugin selected run belonging to a different tool call session', async () => {
    const h = fixture({ runs: async () => [{ id: 'run', sessionId: 'other-task', targetKey: directory,
      jiraKey: 'ABC-1', projectKey: 'ABC', targetType: 'local_p4', pipelineStage: 'collecting', revision: 1, policyRevision: 0 }] });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'prepare_cl', directory, callId: 'live', runId: 'run',
      jiraKey: 'ABC-1', description: 'fix', paths: ['a.txt'] })).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('aborts an in-flight authority read when the plugin approval is withdrawn', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let revision = 'receipt-1';
    let started!: (signal: AbortSignal) => void;
    const waiting = new Promise<AbortSignal>(resolve => { started = resolve; });
    const h = fixture({ approvedPlugin: () => ({ id: 'meka-workspace', revision }), runs: (_input, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        started(signal);
      }) });
    const response = h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory, runId: 'run' });
    const signal = await waiting;
    revision = 'changed';
    await vi.advanceTimersByTimeAsync(50);
    expect(signal.aborted).toBe(true);
    await expect(response).resolves.toMatchObject({ code: 'CANCELLED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('aborts the in-flight inspect CLI when the account or organization scope changes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let current = true;
    let started!: (signal: AbortSignal) => void;
    const waiting = new Promise<AbortSignal>(resolve => { started = resolve; });
    const h = fixture({ current: () => current, execP4: (_args, { signal }) => new Promise((_resolve, reject) => {
      if (!signal) throw new Error('Missing CLI abort signal');
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      started(signal);
    }) });
    const response = h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory });
    const signal = await waiting;
    current = false;
    await vi.advanceTimersByTimeAsync(50);
    expect(signal.aborted).toBe(true);
    await expect(response).resolves.toMatchObject({ code: 'CANCELLED' });
  });
});

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
async function reviewFixture(action: 'edit' | 'delete' = 'edit', initialCl = 'default') {
  const root = path.join(directory, 'workspace');
  await mkdir(root);
  const disk = path.join(root, 'a.txt'), depot = '//depot/a.txt';
  if (action === 'edit') await writeFile(disk, 'first');
  let cl = initialCl, next = 30;
  let haveRev = '1';
  const shelves = new Map<string, string>();
  const changes = new Set<string>();
  const who = { userName: 'user', clientName: 'client', serverAddress: 'p4.example:1666' };
  const run: MekaP4Run = { id: 'run', sessionId: 'task-1', targetKey: root, jiraKey: 'ABC-1', projectKey: 'ABC',
    targetType: 'local_p4', pipelineStage: 'organizing_cl', authorizedPaths: ['a.txt'], revision: 1, policyRevision: 0,
    ownerEmail: 'local@example.test' };
  const execP4 = vi.fn<ExecP4>(async (args): Promise<P4Record[]> => {
    const [command, flag] = args, last = args.at(-1)!;
    if (command === 'info') return [{ ...who }];
    if (command === 'tickets') return [{ data: who.serverAddress + ' (' + who.userName + ') ' + 'a'.repeat(32) }];
    if (command === 'property') return [{ data: 'P4.Swarm.URL = https://p4swarm.xindong.com' }];
    if (command === 'changes') return [];
    if (command === 'reconcile') return [];
    if (command === 'change' && flag === '-i') { const id = String(++next); changes.add(id); return [{ data: 'Change ' + id + ' created.' }]; }
    if (command === 'change' && flag === '-o') return changes.has(last) ? [{ Client: who.clientName, User: who.userName, Change: last, Status: 'pending' }] : [];
    if (command === 'fstat') {
      if (flag === '-Rs') return shelves.has(args[3]) ? [{ depotFile: depot }] : [];
      if (args.includes('-Ro') && (!cl || (args.includes('-e') && args[args.indexOf('-e') + 1] !== cl))) return [];
      return [{ ...(cl ? { action, change: cl } : {}), depotFile: depot, clientFile: disk, type: 'text', haveRev }];
    }
    if (command === 'reopen') { cl = args[2]; return []; }
    if (command === 'shelve') { shelves.set(args[args.indexOf('-c') + 1], action === 'delete' ? '' : await readFile(disk, 'utf8')); return []; }
    if (command === 'describe' && flag === '-S' && shelves.has(last)) return [{ change: last, status: 'pending', user: who.userName,
      client: who.clientName, depotFile0: depot, action0: action, type0: 'text' }];
    if (command === 'describe' && flag === '-s') return [{ change: last, status: 'submitted' }];
    if (command === 'files') return [{ depotFile: depot, change: '40', action, type: 'text', rev: '2' }];
    if (command === 'revert') {
      if (flag === '-w') await writeFile(disk, 'base');
      cl = '';
      return [];
    }
    if (command === 'sync') {
      haveRev = action === 'delete' ? '0' : '2';
      if (flag !== '-k' && action === 'edit') await writeFile(disk, shelves.get('40')!);
      return [];
    }
    if (command === 'print') { await writeFile(args[3], last.includes('@=') ? shelves.get(last.split('@=')[1])! : 'base'); return []; }
    throw new Error('Unexpected fixture command ' + JSON.stringify(args));
  });
  const deps: MekaP4HostRouteDeps = {
    current: () => true, approvedPlugin: () => ({ id: 'meka-workspace', revision: 'receipt' }),
    callSession: () => 'task-1', focusedSession: () => 'task-1', session: async () => ({ status: 'active', workingDir: root, workspaceKind: 'meka' }),
    runs: async () => [structuredClone(run)], policy: async () => ({ policyRevision: 0,
      localChecks: { allowedPathPrefixes: [], namePatterns: [], maxFileBytes: 1024, protectedPaths: [], checkerIds: [] }, risk: { pathPrefixes: [] } }),
    journalDirectory: path.join(directory, 'journal'), execP4, deviceId: () => 'desktop-device',
    reviewAccountEmail: () => 'local@example.test', orcaCandidateMembers: async () => [],
  };
  const invoke = (action: string, fields: object) => dispatchMekaP4HostRequest(deps, 'installed',
    { type: 'host-request', kind: 'meka-p4', action, directory: root, runId: run.id, ...fields });
  const prepare = (paths = ['a.txt']) => invoke('prepare_cl', { jiraKey: 'ABC-1', description: 'review', paths });
  return { deps, run, shelves, execP4, prepare, invoke, disk };
}


it('returns the precise shelf blocker when native publication fails', async () => {
  const h = await reviewFixture();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })));
  const { sessionId, targetKey, projectKey, jiraKey } = h.run;
  const result = await publishNativeP4Review(h.deps, { originSessionId: sessionId, sessionId, directory: targetKey,
    batchId: 'batch', projectKey, jiraKey, description: 'ABC-1 Update data', paths: ['a.txt'], swarmReviewers: [] },
  { signal: new AbortController().signal, beforeDispatch() {} });
  expect(result).toMatchObject({ status: 'failed', changelist: 31, error: expect.stringContaining('HTTP 403'), errorDetails: { layer: 'swarm', cause: { httpStatus: 403 } }, code: 'P4_READONLY_OR_PERMISSION' });
});

it('reads Swarm state and invalidates submitted index entries by exact CL or review ID', async () => {
  const h = await reviewFixture();
  const workspaceDir = h.run.targetKey;
  const journalDirectory = h.deps.journalDirectory;
  const host = { current: vi.fn(() => true), journalDirectory, execP4: h.execP4 };
  const indexed = { journalDirectory, root: workspaceDir, writableRoots: await snapshotWritableRoots([workspaceDir]),
    identity: { server: '|p4.example:1666', client: 'client', owner: 'user' } };
  for (const changelist of [31, 32, 33]) await recordP4SubmittedReview(indexed, { changelist, reviewId: String(changelist + 10),
    digestFormat: 'lf', files: { [changelist + '.txt']: digest('first') } });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ review: { id: 41, state: 'archived' } })));
  await expect(readMekaP4SwarmReviewState(host, { workspaceDir, reviewId: '41' })).resolves.toEqual({ state: 'archived' });
  await invalidateMekaP4SubmittedReview(host, { workspaceDir, changelist: 31, reviewId: '42' });
  expect((await findActiveP4SubmittedReviews(indexed)).map(entry => entry.changelist)).toEqual(expect.arrayContaining([32, 33]));
  expect((await findActiveP4SubmittedReviews(indexed)).map(entry => entry.changelist)).not.toContain(31);
  await invalidateMekaP4SubmittedReview(host, { workspaceDir, changelist: 0, reviewId: '42' });
  host.current.mockReturnValue(false);
  await expect(readMekaP4SwarmReviewState(host, { workspaceDir, reviewId: '43' })).resolves.toBeNull();
  await invalidateMekaP4SubmittedReview(host, { workspaceDir, reviewId: '43' });
  expect((await findActiveP4SubmittedReviews(indexed)).map(entry => entry.changelist)).toEqual([33]);
});

it('publishes an incremental shelf in a separate journal and reverts only the new file', async () => {
  const h = await reviewFixture();
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const { pathname } = new URL(String(url));
    if (pathname === '/api/v9/reviews') return Response.json({ reviews: [] });
    if (pathname === '/api/v9/reviews/35/changes/') return new Response(null, { status: 204 });
    if (init?.method === 'POST') expect(pathname).toBe('/api/v9/reviews/');
    return Response.json({ review: { id: 35, changes: [31], state: 'needsReview', pending: true } });
  }));
  const ctx = { signal: new AbortController().signal, beforeDispatch() {} };
  const { sessionId, targetKey: root, projectKey, jiraKey } = h.run;
  const input = { originSessionId: sessionId, sessionId, directory: root, batchId: 'batch', projectKey, jiraKey,
    description: 'ABC-1 Update data', paths: ['a.txt'], swarmReviewers: [] };
  const initial = await publishNativeP4Review(h.deps, input, ctx);
  if (initial.status !== 'created') throw new Error(initial.error);
  await initial.bindRun(h.run.id, ctx);
  await expect(initial.revertAfterShelve(ctx)).resolves.toEqual({ status: 'reverted', revertedCount: 1 });

  const runKey = digest(JSON.stringify([h.run.id, sessionId, projectKey]));
  const roots = await snapshotWritableRoots([root]);
  const readAlias = () => withReviewJournal(h.deps.journalDirectory, runKey, roots,
    async (entry: (ReviewReceipt & { publicationJournalId?: string }) | undefined) => entry?.publicationJournalId);
  const previousJournalId = await readAlias();
  expect(previousJournalId).toMatch(/^native:/u);

  const newDisk = path.join(root, 'b.txt');
  const newDepot = '//depot/b.txt';
  let newCl = 'default';
  let newShelf: string | undefined;
  await writeFile(newDisk, 'additional');
  const baseExec = h.execP4.getMockImplementation()!;
  h.execP4.mockImplementation(async (args, options) => {
    const [command, flag] = args;
    const last = args.at(-1)!;
    if (command === 'fstat' && flag === '-Rs' && newShelf !== undefined) return [{ depotFile: '//depot/a.txt' }, { depotFile: newDepot }];
    if (command === 'fstat' && last === newDisk) {
      if (args.includes('-Ro') && (!newCl || (args.includes('-e') && args[args.indexOf('-e') + 1] !== newCl))) return [];
      return [{ depotFile: newDepot, clientFile: newDisk, type: 'text', haveRev: '1', ...(newCl ? { action: 'edit', change: newCl } : {}) }];
    }
    if (command === 'reopen' && last === newDepot) { newCl = args[2]; return []; }
    if (command === 'shelve' && flag === '-f') { newShelf = await readFile(newDisk, 'utf8'); return []; }
    if (command === 'describe' && flag === '-S' && newShelf !== undefined) {
      const [row] = await baseExec(args, options);
      return [{ ...row, depotFile1: newDepot, action1: 'edit', type1: 'text' }];
    }
    if (command === 'where') return [{ depotFile: '//depot/a.txt', path: h.disk }];
    if (command === 'print' && last.startsWith(newDepot)) {
      await writeFile(args[3], last.includes('@=') ? newShelf! : 'base');
      return [];
    }
    if (command === 'revert' && last === newDepot) { await writeFile(newDisk, 'base'); newCl = ''; return []; }
    return baseExec(args, options);
  });
  const updated = await publishNativeP4Review(h.deps, { ...input, paths: ['b.txt'], reuseChangelist: 31,
    reuseMode: 'extend', existingReviewId: '35', expectedRevision: 2 }, ctx);
  if (updated.status !== 'created') throw new Error(updated.error);
  expect(updated.externalP4Review).toMatchObject({ changelist: 31, reviewId: '35',
    fileDigests: { 'a.txt': digest('first'), 'b.txt': digest('additional') } });
  expect(updated.externalP4Review.files).toStrictEqual([
    { path: 'a.txt', action: 'edit', binary: false, digest: digest('first') },
    { path: 'b.txt', action: 'edit', binary: false, digest: digest('additional') },
  ]);
  expect(updated.externalP4Review.shelfRevision).not.toBe(initial.externalP4Review.shelfRevision);
  expect(await readAlias()).toBe(previousJournalId);
  await updated.bindRun(h.run.id, ctx);
  const updateJournalId = await readAlias();
  expect(updateJournalId).toMatch(/^native:/u);
  expect(updateJournalId).not.toBe(previousJournalId);
  await expect(updated.revertAfterShelve(ctx)).resolves.toEqual({ status: 'reverted', revertedCount: 1 });
  expect(h.execP4.mock.calls.filter(([args]) => args[0] === 'shelve').map(([args]) => args)).toEqual([
    ['shelve', '-c', '31', '-Af', '//depot/a.txt'], ['shelve', '-f', '-c', '31', '-Af', newDepot],
  ]);
  expect(h.execP4.mock.calls.filter(([args]) => args[0] === 'revert').map(([args]) => args.at(-1))).toEqual(['//depot/a.txt', newDepot]);
  const proofPaths = await withReviewJournal(h.deps.journalDirectory, updateJournalId!, roots,
    async receipt => receipt?.postShelveRevert?.files.map(file => file.path));
  expect(proofPaths).toEqual(['a.txt', 'b.txt']);
  await expect(findActiveP4SubmittedReviews({ journalDirectory: h.deps.journalDirectory, root, writableRoots: roots,
    identity: { server: '|p4.example:1666', client: 'client', owner: 'user' } })).resolves.toMatchObject([
    { changelist: 31, reviewId: '35', files: { 'a.txt': digest('first'), 'b.txt': digest('additional') } },
  ]);
  expect(h.shelves.get('31')).toBe('first');
  expect(newShelf).toBe('additional');
});

it.each([false, true])('links native publication to PSB for later cleanup (local revert: %s)', async restore => {
  const h = await reviewFixture();
  vi.stubGlobal('fetch', vi.fn(async (raw: string | URL | Request, init?: RequestInit) => {
    if (init?.method === 'GET') return Response.json({ reviews: [] });
    expect(new URL(String(raw)).pathname).toBe('/api/v9/reviews/');
    return Response.json({ review: { id: 35, changes: [31] } });
  }));
  const assertCanSubmit = vi.fn(async () => {});
  const ctx = { signal: new AbortController().signal, beforeDispatch() {} };
  const input = { originSessionId: h.run.sessionId, sessionId: h.run.sessionId, directory: h.run.targetKey, batchId: 'batch',
    projectKey: h.run.projectKey, jiraKey: h.run.jiraKey, description: 'ABC-1 Update data', paths: ['a.txt'], swarmReviewers: [], depotRoot: '' };
  const publication = await publishNativeP4Review(h.deps, input, ctx, assertCanSubmit);
  expect(publication).toMatchObject({ status: 'created', externalP4Review: { changelist: 31, reviewId: '35', fileDigests: { 'a.txt': digest('first') } } });
  if (publication.status !== 'created') throw new Error('Expected native review publication');
  expect(assertCanSubmit).toHaveBeenCalled();
  const { externalP4Review } = publication;
  expect(externalP4Review.files).toStrictEqual([{ path: 'a.txt', action: 'edit', binary: false, digest: digest('first') }]);
  expect(JSON.stringify(externalP4Review)).not.toContain('depotRoot');
  const scan = await scanCandidateChanges(h.deps, h.run.sessionId, [input.directory], () => true, () => {}, async () => {}, ctx.signal, true);
  const submittedReview = scan?.results[0].files[0].submittedReview;
  expect(submittedReview).toEqual({ kind: 'p4', changelistId: '31', reviewId: '35', reviewUrl: externalP4Review.reviewUrl,
    shelfRevision: externalP4Review.shelfRevision, jiraKey: input.jiraKey, submittedAt: expect.any(Number) });
  const indexed = { journalDirectory: h.deps.journalDirectory, root: input.directory, writableRoots: await snapshotWritableRoots([input.directory]),
    identity: { server: '|p4.example:1666', client: 'client', owner: 'user' } };
  await expect(findActiveP4SubmittedReviews(indexed)).resolves.toHaveLength(1);
  if (restore) {
    const beforeDispatch = vi.fn();
    await expect(publication.revertAfterShelve({ signal: new AbortController().signal, beforeDispatch })).resolves.toEqual({ status: 'reverted', revertedCount: 1 });
    expect(beforeDispatch).toHaveBeenCalled();
    expect(h.execP4.mock.calls.filter(([args]) => args[0] === 'revert').map(([args]) => args))
      .toEqual([['revert', '-w', '-c', '31', '//depot/a.txt']]);
    expect(await readFile(h.disk, 'utf8')).toBe('base');
    expect(h.shelves.get('31')).toBe('first');
  }
  await publication.bindRun(h.run.id, ctx);
  await publication.bindRun(h.run.id, ctx);
  if (!restore) await expect(findActiveP4SubmittedReviews(indexed)).resolves.toMatchObject([{ psbRegistered: true }]);
  h.run.clNumber = externalP4Review.changelist;
  h.run.reviewId = externalP4Review.reviewId;
  h.run.pipelineStage = 'local_cleaning';
  h.run.submittedChangelist = 40;
  h.run.fileDigests = externalP4Review.fileDigests;
  h.shelves.set('40', 'first');
  await expect(h.invoke('cleanup_after_submit', {
    changelist: 31, submittedChangelist: 40, expectedDigests: externalP4Review.fileDigests,
  })).resolves.toMatchObject({ ok: true, result: { status: 'completed' } });
  await expect(findActiveP4SubmittedReviews(indexed)).resolves.toEqual([]);
  expect(h.execP4.mock.calls.filter(([args]) => args[0] === 'change' && args[1] === '-i')).toHaveLength(1);
  if (restore) {
    expect(h.execP4.mock.calls.filter(([args]) => args[0] === 'sync').map(([args]) => args)).toEqual([['sync', h.disk + '#2']]);
    expect(await readFile(h.disk, 'utf8')).toBe('first');
  }
});

const runBinding = { type: 'host-request', kind: 'meka-p4', action: 'review_run_binding', runId: 'run' };

it('resumes an unselected ordinary Orca workspace through its PSB run and keeps new-review reads restricted', async () => {
  const f = await reviewFixture();
  const root = f.run.targetKey;
  Object.assign(f.run, { originSessionId: 'lead', sourceKind: 'orca_worker', sourceDeviceId: 'desktop-device', scopeLocked: true });
  f.deps.focusedSession = () => null;
  f.deps.orcaCandidateMembers = vi.fn(async () => [{ sessionId: 'lead' }, { sessionId: 'task-1' }]);
  f.deps.session = async id => id === 'task-1' ? { status: 'active', workingDir: root } : null;
  const read = (payload: unknown) => dispatchMekaP4HostRequest(f.deps, 'installed', payload);
  expect(await read(runBinding)).toEqual({ ok: true, result: {
    runId: 'run', sessionId: 'task-1', workingDir: root, deviceId: 'desktop-device',
  } });
  expect(f.deps.orcaCandidateMembers).toHaveBeenCalledWith('lead', 'task-1');
  expect(f.execP4).not.toHaveBeenCalled();
  f.deps.focusedSession = () => 'task-1';
  expect(await read({ ...runBinding, action: 'session_binding', runId: undefined, sessionId: 'task-1' }))
    .toMatchObject({ code: 'INVALID_REQUEST' });
  expect(await read({ type: 'host-request', kind: 'meka-p4', action: 'session_binding', sessionId: 'task-1' }))
    .toMatchObject({ error: { code: 'SESSION_NOT_FOUND' } });
  expect(await f.invoke('inspect_workspace', { runId: undefined })).toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(await f.invoke('inspect_workspace', { directory })).toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(await f.invoke('inspect_workspace', { paths: ['other.txt'] })).toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(f.execP4).not.toHaveBeenCalled();
  f.deps.focusedSession = () => null;
  expect(await f.invoke('inspect_workspace', { includeDiff: false })).toMatchObject({ ok: true, result: {
    opened: [expect.objectContaining({ path: 'a.txt' })], fileDigests: { 'a.txt': digest('first') },
  } });
  expect(f.execP4.mock.calls.find(([args]) => args[0] === 'fstat')?.[0]).toEqual(['fstat', '-Ro', '-T',
    'depotFile,clientFile,action,type,change,haveRev,movedFile,unresolved,otherLock,otherOpen', f.disk]);
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 31 } });
});

it.each([
  ['wrong account', { ownerEmail: 'other@example.test' }],
  ['wrong device', { sourceDeviceId: 'another-device' }],
  ['foreign lease', { activeLease: { ownerEmail: 'local@example.test', deviceId: 'another-device', claimedStage: 'organizing_cl' } }],
  ['terminal run', { pipelineStage: 'completed' }],
  ['remote run', { targetType: 'psb_remote_git' }],
  ['unrelated work session', { originSessionId: 'other-team', sourceKind: 'orca_worker' }],
])('denies a binding and its P4 operation on %s', async (_reason, fields) => {
  const f = await reviewFixture();
  Object.assign(f.run, fields);
  expect(await dispatchMekaP4HostRequest(f.deps, 'installed', runBinding)).toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(await f.prepare()).toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(f.execP4).not.toHaveBeenCalled();
});

it.each([{ deviceLinkDeviceId: 'host' }, { executionDeviceId: 'worker-host' }, { status: 'deleted' }])
  ('rejects a local run whose authoritative work session became %o', async fields => {
    const f = await reviewFixture();
    f.deps.session = async () => ({ status: 'active', workingDir: f.run.targetKey, ...fields });
    expect(await dispatchMekaP4HostRequest(f.deps, 'installed', runBinding)).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await f.prepare()).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(f.execP4).not.toHaveBeenCalled();
  });

it('rejects a changed session directory and a concurrent PSB path change in the binding lookup', async () => {
  const f = await reviewFixture();
  const session = f.deps.session;
  f.deps.session = async () => ({ status: 'active', workingDir: directory });
  expect(await dispatchMekaP4HostRequest(f.deps, 'installed', runBinding)).toMatchObject({ code: 'PERMISSION_DENIED' });
  const fetch = f.deps.runs;
  f.deps.session = async id => {
    const row = await session(id);
    f.run.authorizedPaths = ['changed.txt'];
    return row;
  };
  f.deps.runs = vi.fn(fetch);
  expect(await dispatchMekaP4HostRequest(f.deps, 'installed', runBinding)).toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(f.deps.runs).toHaveBeenCalledTimes(2);
  expect(f.execP4).not.toHaveBeenCalled();
});

it('keeps legacy single-run bindings usable without focus and cancels a late reply on account change', async () => {
  const f = await reviewFixture();
  f.deps.focusedSession = () => null;
  expect(await dispatchMekaP4HostRequest(f.deps, 'installed', runBinding)).toMatchObject({ ok: true });
  const fetch = f.deps.runs;
  let current = true;
  f.deps.current = () => current;
  f.deps.runs = async (input, signal) => {
    const rows = await fetch(input, signal);
    current = false;
    return rows;
  };
  expect(await dispatchMekaP4HostRequest(f.deps, 'installed', runBinding)).toMatchObject({ code: 'CANCELLED' });
  expect(f.execP4).not.toHaveBeenCalled();
});

it.runIf(!!process.env.CINDY_MEKA_WORKSPACE_TEST_SOURCE)('runs the workspace plugin consumer through the host bridge after restart', async () => {
  const source = await readFile(process.env.CINDY_MEKA_WORKSPACE_TEST_SOURCE!, 'utf8');
  const f = await reviewFixture();
  const origin = 'https://mekabot-test.meka.pawdy.fun';
  Object.assign(f.run, { batchId: 'batch', originSessionId: 'lead', sourceKind: 'orca_worker',
    sourceDeviceId: 'desktop-device', scopeLocked: true });
  f.run.pipelineStage = 'pending_local_check';
  f.deps.canManageAutomation = () => true;
  f.deps.localCheckExecution = vi.fn(async () => ({ executions: [] }));
  const send = vi.fn(async (payload: unknown) => dispatchMekaP4HostRequest(f.deps, 'installed', payload));
  const bridge = createGhostPageBridge({ ping: async () => ({ ok: true, id: 'installed' }), send }).api;
  const routine = vi.fn(async (message: { type: string; action?: string }) => message.action === 'subscriptions'
    ? { ok: true, subscriptions: [{ events: ['local_check.pending'] }] }
    : { ok: true, accepted: 1 });
  const requests: string[] = [];
  let finishPoll!: () => void;
  const poll = new Promise<void>(resolve => { finishPoll = resolve; });
  runInNewContext(source, {
    BroadcastChannel: class { postMessage() {} },
    crypto: webcrypto, TextEncoder,
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    setTimeout: finishPoll, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    cindy: {
      request: async (payload: { kind: string }) => payload.kind === 'app-context'
        ? { ok: true, context: { psbBaseUrl: origin, deviceId: 'desktop-device', user: { email: f.run.ownerEmail } } }
        : bridge.request(payload),
      onHostMessage: () => {},
      send: routine,
      fetch: async (req: { url: string }) => {
        const pathname = new URL(req.url).pathname;
        const route = pathname.slice('/api/auto-review'.length);
        requests.push(route);
        if (route !== '/dashboard') throw new Error('Unexpected fixture route ' + route);
        return { ok: true, status: 200, body: JSON.stringify({ data: { items: [{ run: f.run }] } }) };
      },
    },
  });
  await poll;
  expect(send.mock.calls.map(([payload]) => payload)).toEqual([
    { type: 'host-request', kind: 'meka-p4', action: 'list_local_check_executions', managedKey: 'local_check' },
  ]);
  expect(f.deps.localCheckExecution).toHaveBeenCalledOnce();
  expect(requests).toEqual(['/dashboard']);
  expect(routine).toHaveBeenCalledWith(expect.objectContaining({ type: 'routine-request', action: 'publish',
    event: expect.objectContaining({ type: 'local_check.pending', data: expect.objectContaining({ runId: 'run', revision: 1 }) }) }));
  expect(f.execP4).not.toHaveBeenCalled();
}, 15_000);

it('binds two shelves of one run to separate CLs and refuses cleanup under an older CL receipt', async () => {
  const f = await reviewFixture();
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 31 } });
  Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage: 'local_checking' });
  expect(await f.invoke('shelve_for_review', { changelist: 31 })).toMatchObject({ ok: true, result: { status: 'shelved', changelist: 31 } });
  Object.assign(f.run, { revision: 5, pipelineStage: 'local_checking' });
  await writeFile(f.disk, 'second');
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 32 } });
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 32 } });
  Object.assign(f.run, { clNumber: 32, revision: 6 });
  expect(await f.invoke('evaluate_guards', {})).toMatchObject({ ok: true, result: { passed: true } });
  expect(await f.invoke('shelve_for_review', { changelist: 32 })).toMatchObject({ ok: true, result: { status: 'shelved', changelist: 32 } });
  expect([...f.shelves]).toEqual([['31', 'first'], ['32', 'second']]);
  Object.assign(f.run, { revision: 9, pipelineStage: 'local_cleaning', submittedChangelist: 40, fileDigests: { 'a.txt': digest('second') } });
  expect(await f.invoke('cleanup_after_submit', { changelist: 31, submittedChangelist: 40, expectedDigests: { 'a.txt': digest('first') } }))
    .toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(f.execP4.mock.calls.some(([args]) => args[0] === 'revert' || args.includes('-d') && args[0] === 'shelve')).toBe(false);
});

it('cleans up a submitted delete when PSB represents its tombstone as the empty SHA-256', async () => {
  const f = await reviewFixture('delete');
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 31 } });
  Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage: 'local_checking' });
  expect(await f.invoke('shelve_for_review', { changelist: 31 })).toMatchObject({
    ok: true, result: { status: 'shelved', fileDigests: { 'a.txt': null } },
  });
  const fileDigests = { 'a.txt': digest('') };
  Object.assign(f.run, { revision: 3, pipelineStage: 'local_cleaning', submittedChangelist: 40, fileDigests });
  expect(await f.invoke('cleanup_after_submit', { changelist: 31, submittedChangelist: 40, expectedDigests: fileDigests }))
    .toMatchObject({ ok: true, result: { status: 'completed', submittedChangelist: 40, preservedFiles: [] } });
  expect(f.execP4.mock.calls.some(([args]) => args[0] === 'revert')).toBe(true);
});

it('reopens files from a numbered CL only with the matching PSB authorization', async () => {
  const f = await reviewFixture('edit', '42');
  const fields = { jiraKey: 'ABC-1', description: 'review', paths: ['a.txt'], allowReopenFromChangelists: [42] };
  await expect(f.invoke('prepare_cl', fields)).resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
  await expect(f.prepare()).resolves.toMatchObject({ code: 'P4_FAILED', details: {
    code: 'P4_CROSS_CL_CONFLICT', changelists: [{ changelist: 42, shelved: false, fileCount: 1 }],
  } });
  expect(f.execP4.mock.calls.some(([args]) => args[0] === 'reopen')).toBe(false);
  f.run.allowReopenFromChangelists = [42];
  await expect(f.invoke('prepare_cl', fields)).resolves.toMatchObject({ ok: true, result: { changelist: 31 } });
});

it('checks the server-owned path list and stops a PSB cancellation between admission and P4 mutation', async () => {
  const f = await reviewFixture();
  expect(await f.prepare(['out-of-scope.txt'])).toMatchObject({ code: 'PERMISSION_DENIED' });
  const fetchRun = f.deps.runs;
  let reads = 0;
  f.deps.runs = async (input, signal) => {
    if (++reads === 2) Object.assign(f.run, { revision: 2, pipelineStage: 'cancelled' });
    return fetchRun(input, signal);
  };
  expect(await f.prepare()).toMatchObject({ ok: false, message: 'PSB review state or authorized scope changed' });
  expect(f.execP4.mock.calls.some(([args]) => args[0] === 'change' && args[1] === '-i')).toBe(false);
});

it('does not shelve when the PSB version changes after the project policy read', async () => {
  const f = await reviewFixture();
  expect(await f.prepare()).toMatchObject({ ok: true });
  Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage: 'local_checking' });
  const policy = f.deps.policy;
  f.deps.policy = async (key, signal) => {
    f.run.revision++;
    return policy(key, signal);
  };
  expect(await f.invoke('shelve_for_review', { changelist: 31 })).toMatchObject({
    ok: false, code: 'P4_FAILED', message: 'PSB review state or authorized scope changed',
  });
  expect(f.shelves.size).toBe(0);
});

it.each(['prepare_cl', 'shelve_for_review'] as const)('retries %s at the same PSB revision after authority becomes unavailable', async action => {
  const f = await reviewFixture();
  if (action === 'shelve_for_review') {
    expect(await f.prepare()).toMatchObject({ ok: true });
    Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage: 'local_checking' });
  }
  const runs = f.deps.runs;
  let reads = 0;
  f.deps.runs = async (input, signal) => {
    if (++reads === 2) throw new Error('PSB review authority unavailable');
    return runs(input, signal);
  };
  const attempt = action === 'prepare_cl' ? f.prepare : () => f.invoke(action, { changelist: 31 });
  const relevantWrite = ([args]: [string[], ...unknown[]]) =>
    action === 'prepare_cl' ? args[0] === 'change' && args[1] === '-i' : args[0] === 'shelve';
  f.execP4.mockClear();
  const rejected = await attempt();
  expect(rejected).toMatchObject({ ok: false, code: 'P4_FAILED', message: 'PSB review authority unavailable' });
  expect(f.execP4.mock.calls.filter(relevantWrite)).toHaveLength(0);
  const revision = f.run.revision;
  expect(await attempt()).toMatchObject({ ok: true, result: { changelist: 31 } });
  expect(f.run.revision).toBe(revision);
  expect(f.execP4.mock.calls.filter(relevantWrite)).toHaveLength(1);
});

it.each([
  { id: 'meka-workspace', market: true, allowed: true },
  { id: 'meka-p4', market: true, allowed: true },
  { id: 'meka-workspace', market: false, allowed: false },
  { id: 'meka-workspace', market: true, namespace: 'acme', allowed: false },
  { id: 'meka-dev-meka-workspace-12345678', market: false, registered: true, allowed: true },
  { id: 'meka-dev-meka-workspace-12345678', market: true, registered: true, allowed: true },
  { id: 'meka-dev-meka-workspace-12345678', market: true, allowed: false },
  { id: 'meka-dev-meka-workspace-12345678', market: false, allowed: false },
])('checks the installed receipt and channel through the Electron sender for $id ($allowed)', async example => {
  const packageSha256 = digest('fixture package');
  const author = {
    schemaVersion: 3, id: example.id, name: 'P4 fixture', kind: 'chip', version: '1.0.0',
    minCindyVersion: '0.1.1', entry: 'main.js', mekaP4: true, author: 'Fixture',
    ...(example.id !== 'meka-p4' ? { network: { hosts: ['psb.example.test'], secrets: [{
      key: 'psb_identity', label: 'PSB', source: 'oidc-token', inject: { header: 'Authorization', format: 'Bearer {value}', hosts: ['psb.example.test'] },
    }] } } : {}),
  };
  const declared = validateGhostManifest(author);
  if (!declared.ok) throw new Error(declared.reason);
  const plugin = path.join(directory, 'plugin');
  await mkdir(plugin);
  await writeFile(path.join(plugin, 'ghost.json'), JSON.stringify(author));
  const store = new GhostInstallReceiptStore(() => path.join(directory, 'receipts'));
  const receipt = createGhostInstallReceipt({
    manifest: declared.manifest, localeResources: {}, skillContentSha256: {}, enabled: true, packageSha256,
    ...(example.namespace ? { namespace: example.namespace } : {}),
    trust: { level: 'unverified', publisherSigned: false, publisherVerified: false, reviewed: false },
  });
  const rel = example.namespace ? '_ns/' + example.namespace + '/' + example.id : example.id;
  const instance = example.namespace ? '_ns__' + example.namespace + '__' + example.id : example.id;
  await store.write(receipt);
  const ledger = new PluginMarketLedger(() => path.join(directory, 'meka-ledger.v1.json'));
  const installed = () => {
    const snapshot = readInstalledGhostManifestSnapshot(plugin, 65536);
    if (!snapshot.ok) throw new Error('bad fixture manifest');
    return installedMarketManifestIdentity(snapshot.snapshot);
  };
  if (example.market) ledger.upsertInstallation({ pluginId: 'package', ghostId: example.id, releaseId: 'release', version: '1.0.0',
    sha256: packageSha256, scope: 'public', organizationId: null, source: 'market', namespace: null, installed: true,
    updatedAt: new Date().toISOString(), rawManifestSha256: installed().rawManifestSha256 });
  const development = () => example.registered ? 'meka-workspace' : null;
  const connection = loadConnectionAudienceResolver({
    readInstalledManifestIdentity: installed, readMarketInstallation: () => ({ kind: 'absent' }),
    readMekaMarketInstallation: () => ledger.lookupInstallationForOidc(example.id, null),
    readApprovedPackageSha256: () => packageSha256, mekaDevPluginLogicalId: development,
  });
  const execP4 = vi.fn<ExecP4>(async ([command]): Promise<P4Record[]> => command === 'info' ? [{ clientName: 'dev', userName: 'user' }] : []);
  const sender = { id: 42, isDestroyed: () => false };
  const bridge = createGhostPageBridge({
    ping: async () => ({ ok: true, id: instance }),
    send: payload => handleMekaP4ElectronRequest(sender, instance, payload, id => id === 42 ? instance : null,
      (source, body, current) => dispatchMekaP4HostRequest({
        current, execP4, journalDirectory: path.join(directory, 'journal'),
        approvedPlugin: key => readApprovedMekaP4Plugin(key, {
          target: () => ({ dir: plugin, enabled: true, manifest: declared.manifest, namespace: example.namespace, approval: { revision: receipt.revision } }),
          receipt: () => { const loaded = store.read(rel); return loaded.state === 'approved' ? loaded.receipt : null; },
          installed, market: id => ledger.lookupInstallationForOidc(id, null), development,
          resolveConnectionPlugin: id => connection.resolve(id, { membershipId: 'member', membershipKind: 'org', orgId: 'org', orgSlug: 'org' })?.audience.split(':').at(-1) ?? null,
        }),
        callSession: () => undefined, focusedSession: () => 'task-1', session: async () => ({ status: 'active', workingDir: directory, workspaceKind: 'meka' }),
        runs: async () => [], policy: async () => null, deviceId: () => 'desktop-device', orcaCandidateMembers: async () => [],
      }, source, body)),
  }).api;
  expect(await bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory, includeDiff: false }))
    .toMatchObject(example.allowed ? { ok: true } : { ok: false, code: 'PERMISSION_DENIED' });
  expect(execP4.mock.calls.length > 0).toBe(example.allowed);
});

it('binds reuse to the current PSB changelist and rejects an unrelated Swarm review ID', async () => {
  const f = await reviewFixture();
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 31 } });
  Object.assign(f.run, { clNumber: 31, pipelineStage: 'local_checking', revision: 2 });
  expect(await f.invoke('shelve_for_review', { changelist: 31 })).toMatchObject({ ok: true, result: { status: 'shelved' } });
  Object.assign(f.run, { revision: 3, reviewId: 55 });
  await writeFile(f.disk, 'second');
  const next = { jiraKey: 'ABC-1', description: 'review', paths: ['a.txt'] };
  expect(await f.invoke('prepare_cl', { ...next, reuseChangelist: 22 })).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(await f.invoke('prepare_cl', { ...next, reuseChangelist: 31 })).toMatchObject({ ok: true, result: { changelist: 31 } });
  expect(await f.invoke('shelve_for_review', { changelist: 31, replaceShelf: true, existingReviewId: '99' }))
    .toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(await f.invoke('shelve_for_review', { changelist: 31, replaceShelf: true, ensureSwarmReview: false }))
    .toMatchObject({ ok: true, result: { status: 'shelved', changelist: 31 } });
  expect([...f.shelves]).toEqual([['31', 'second']]);
  expect(f.execP4.mock.calls.filter(([args]) => args[0] === 'shelve').map(([args]) => args)).toEqual([
    ['shelve', '-c', '31', '-Af', '//depot/a.txt'], ['shelve', '-r', '-c', '31', '-Af'],
  ]);
});

it.each(['previousReviewId', 'receipt'] as const)('shelves before local checks and reuses the Swarm review from %s', async source => {
  const f = await reviewFixture();
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const endpoint = new URL(String(url)).pathname;
    if (endpoint === '/api/v9/reviews') return Response.json({ reviews: [] });
    if (endpoint === '/api/v9/reviews/55/changes/') {
      expect(String(init?.body)).toBe('change=31&mode=replace');
      return new Response(null, { status: 204 });
    }
    return Response.json({ review: { id: 55, changes: [31], state: 'needsReview', pending: true } });
  });
  vi.stubGlobal('fetch', fetch);
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 31 } });
  Object.assign(f.run, { clNumber: 31, pipelineStage: 'local_checking', revision: 2 });
  const policy = vi.fn(async () => { throw new Error('Local checks have not been run'); });
  f.deps.policy = policy;
  const request = { changelist: 31, ensureSwarmReview: true };
  expect(await f.invoke('shelve_for_review', request)).toMatchObject({ ok: true, result: { status: 'shelved', reviewId: '55' } });
  Object.assign(f.run, { revision: 3, reviewId: null, ...(source === 'previousReviewId' ? { previousReviewId: '55' } : {}) });
  await writeFile(f.disk, 'second');
  expect(await f.invoke('prepare_cl', { jiraKey: 'ABC-1', description: 'review', paths: ['a.txt'], reuseChangelist: 31 }))
    .toMatchObject({ ok: true, result: { changelist: 31 } });
  expect(await f.invoke('shelve_for_review', { ...request, replaceShelf: true, existingReviewId: '55' }))
    .toMatchObject({ ok: true, result: { status: 'shelved', reviewId: '55' } });
  expect(policy).not.toHaveBeenCalled();
  expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/55/changes/'))).toHaveLength(1);
});

it.each(['pending_local_check', 'local_check_failed'])('allows deterministic P4 checks in %s', async pipelineStage => {
  const f = await reviewFixture();
  expect(await f.prepare()).toMatchObject({ ok: true });
  Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage });
  expect(await f.invoke('local_check', {})).toMatchObject({ ok: true, result: { passed: true, items: [{ rule: 'hard-gates', passed: true }] } });
});

it.each(['local_check', 'evaluate_guards'])('authorizes P4 %s for legacy runs and denies unassigned or foreign-device runs', async action => {
  const f = await reviewFixture();
  expect(await f.prepare()).toMatchObject({ ok: true });
  Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage: 'local_checking', sourceDeviceId: 'desktop-device' });
  expect(f.run).not.toHaveProperty('localCheckAssignee');
  expect(await f.invoke(action, {})).toMatchObject({ ok: true, result: { passed: true } });

  f.execP4.mockClear();
  f.run.localCheckAssignee = null;
  expect(await f.invoke(action, {})).toMatchObject({ code: 'PERMISSION_DENIED' });
  f.run.localCheckAssignee = { email: 'local@example.test' };
  f.run.sourceDeviceId = 'another-device';
  expect(await f.invoke(action, {})).toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(f.execP4).not.toHaveBeenCalled();
});

it('rejects drift before locally fixing a P4 shelf even when Swarm publication is requested', async () => {
  const f = await reviewFixture();
  expect(await f.prepare()).toMatchObject({ ok: true });
  Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage: 'local_fixing', localRound: 1,
    activeLease: { ownerEmail: 'local@example.test', deviceId: 'desktop-device', claimedStage: 'local_checking' } });
  f.deps.verifyLocalFixLease = vi.fn(async () => true);
  await writeFile(f.disk, 'user edit');
  const fix = { source: 'local_fix', leaseToken: 'fixture-token', expectedDigests: { 'a.txt': digest('intended repair') } };
  expect(await f.invoke('shelve_for_review', { ...fix, changelist: 31, ensureSwarmReview: true }))
    .toMatchObject({ ok: false, code: 'LOCAL_FIX_DIGEST_DRIFT' });
  expect(await f.invoke('prepare_cl', { ...fix, jiraKey: 'ABC-1', description: 'review', paths: ['a.txt'], reuseChangelist: 31 }))
    .toMatchObject({ ok: false, code: 'LOCAL_FIX_DIGEST_DRIFT' });
  expect(f.deps.verifyLocalFixLease).toHaveBeenCalledWith('run', 'desktop-device', 'fixture-token', expect.any(AbortSignal));
  expect(f.deps.execP4 && vi.mocked(f.deps.execP4).mock.calls.some(([args]) => args[0] === 'shelve')).toBe(false);
});

const originalMr = 'https://git.example/team/game/-/merge_requests/81';
const originalBranch = 'cindy-meka/feat/game-12';
const nextSha = 'b'.repeat(40);
const nextSnapshot = { files: [{ path: 'a.txt', digest: 'c'.repeat(64), binary: false, action: 'edit' }],
  diffStats: { addedLines: 1, deletedLines: 1 } };

function mcprRepushFixture(options: { branch?: string; repoUrl?: string; submoduleBranch?: string; accountRootCount?: number } = {}) {
  const run: MekaP4Run = { id: 'mcpr-run', sessionId: 'task-1', targetType: 'mcpr_remote_git', targetKey: 'mcpr:81', repoKey: 'gitlab:team/game',
    jiraKey: 'ABC-1', projectKey: 'ABC', revision: 8, policyRevision: 0, pipelineStage: 'remote_fixing',
    ownerEmail: 'reviewer@example.test', authorizedPaths: ['a.txt'], submitTitle: 'ABC-1 Update game',
    externalReview: { mergeRequestIid: 81, mergeRequestUrl: originalMr, sourceBranch: originalBranch, targetBranch: 'main', commitSha: 'a'.repeat(40) } };
  const instance = { id: 'instance-1', repoUrl: options.repoUrl ?? 'https://git.example/team/game.git' };
  const branch = options.branch ?? originalBranch;
  const requests: { route: string; input: unknown }[] = [];
  let beforeSubmit: () => void = () => {};
  let snapshot: typeof nextSnapshot | undefined = nextSnapshot;
  let changes: unknown[] = [{ path: 'a.txt', kind: 'modified', indexStatus: ' ', worktreeStatus: 'M' }];
  const { deps } = fixture({
    reviewAccountEmail: () => 'reviewer@example.test',
    session: async () => ({ status: 'active', workingDir: null,
      remoteHostId: options.accountRootCount === undefined ? 'mcpr:instance-1' : null }),
    runs: async () => [structuredClone(run)],
    mcprReviewProvider: assertAllowed => createMcprReviewProvider({ async callPluginCapability(request) {
      await assertAllowed(request.route === 'git.submit');
      requests.push(request);
      if (request.route === 'git.preview') beforeSubmit();
      const output = request.route === 'project-instances.list' ? {
        instances: Array.from({ length: options.accountRootCount ?? 0 }, (_, i) => ({ ...instance,
          id: 'instance-' + (i + 1), status: 'ready', branch })),
      } : request.route === 'git.submit.status' ? { current: { branch }, capabilities: { expectedAppendSha: true }, submodules: options.submoduleBranch
        ? [{ path: 'modules/game', branch: options.submoduleBranch, url: instance.repoUrl }] : [] }
        : request.route === 'git.preview' ? { instance, repoUrl: instance.repoUrl, changes,
          mekaExactScope: (request.input as { submodulePath?: string }).submodulePath ?? '.', mekaTotal: changes.length }
        : request.route === 'git.diff' ? { path: 'a.txt', diff: 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-before\n+after\n' }
        : request.route === 'git.read' ? { path: 'a.txt', commitSha: 'a'.repeat(40), size: 13, content: '<<<<<<< HEAD\n' }
        : { status: 'submitted', branch: originalBranch, targetBranch: 'main', baseSha: 'a'.repeat(40), commitSha: nextSha,
          committed: true, pushed: true, mergeRequest: { created: false }, ...(snapshot ? { snapshot } : {}) };
      return { ok: true, route: request.route, contractVersion: 1, output };
    } }),
  });
  const invoke = (fields: object = {}) => dispatchMekaP4HostRequest(deps, 'installed', { type: 'host-request', kind: 'meka-p4',
    action: 'repush_mcpr_review', runId: run.id, expectedRevision: 8, ...fields });
  return { deps, invoke, run, requests, beforeSubmit: (f: () => void) => { beforeSubmit = f; },
    setSnapshot: (value: typeof nextSnapshot | undefined) => { snapshot = value; },
    setChanges: (value: unknown[]) => { changes = value; } };
}

it.each(['pending_local_check', 'local_checking'])('allows the existing manual MCPR repush in %s', async stage => {
  const f = mcprRepushFixture();
  f.run.pipelineStage = stage;
  expect(await f.invoke({ source: 'manual' })).toMatchObject({ ok: true, result: { source: 'manual' } });
});

const gitCheckPolicy = { policyRevision: 0,
  localChecks: { allowedPathPrefixes: [], namePatterns: [], maxFileBytes: 1024, protectedPaths: [], checkerIds: [] }, risk: { pathPrefixes: [] } };

it('checks local Git worktree bytes and the bound selection', async () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, stdio: 'pipe' });
  git('init', '--quiet');
  git('-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture',
    'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'Fixture');
  await writeFile(path.join(directory, 'a.txt'), '<<<<<<< HEAD\n');
  await writeFile(path.join(directory, 'other.txt'), 'Unselected\n');
  const run: MekaP4Run = { id: 'local-git-run', sessionId: 'task-1', targetKey: directory,
    jiraKey: 'ABC-1', projectKey: 'ABC', targetType: 'local_git', pipelineStage: 'pending_local_check',
    policyRevision: 0, revision: 1, ownerEmail: 'local@example.test', authorizedPaths: ['a.txt'] };
  const { bridge } = fixture({ runs: async () => [run], policy: async () => gitCheckPolicy });
  await expect(bridge.request({ kind: 'meka-p4', action: 'local_check', targetType: 'local_git', runId: run.id })).resolves.toMatchObject({
    ok: true, result: { passed: false, items: [{ rule: 'conflict-marker', file: 'a.txt', line: 1 }, { rule: 'authorized-path', file: 'other.txt' }] },
  });
});

it('checks MCPR file bytes at the PSB-pinned commit and reports conflict markers', async () => {
  const f = mcprRepushFixture();
  Object.assign(f.run, { pipelineStage: 'pending_local_check', remoteProjectId: 'instance-1', snapshot: nextSnapshot });
  f.deps.policy = async () => gitCheckPolicy;
  await expect(dispatchMekaP4HostRequest(f.deps, 'installed', { type: 'host-request', kind: 'meka-p4',
    action: 'local_check', targetType: 'mcpr_remote_git', runId: f.run.id })).resolves.toMatchObject({
    ok: true, result: { passed: false, items: [{ rule: 'conflict-marker', file: 'a.txt', line: 1 }] },
  });
  expect(f.requests).toEqual([expect.objectContaining({ route: 'git.read', input: { instanceId: 'instance-1', path: 'a.txt', maxBytes: 1048576 } })]);
});

it('checks PSB workspace Git evidence and blocks an out-of-scope file without reading it', async () => {
  const run: MekaP4Run = { id: 'psb-run', sessionId: 'task-1', targetKey: 'ws-1', workspaceId: 'ws-1', repositoryId: 'repo-1',
    jiraKey: 'ABC-1', projectKey: 'ABC', targetType: 'psb_remote_git', pipelineStage: 'local_checking',
    policyRevision: 0, revision: 1, ownerEmail: 'local@example.test', authorizedPaths: ['a.txt'] };
  const vcs = vi.fn<NonNullable<MekaP4HostRouteDeps['psbWorkspaceVcs']>>(async request => request.action === 'readFileDiff' ? {
    kind: 'fileDiff', workspaceId: 'ws-1', repositoryId: 'repo-1', path: request.path,
    diff: { path: request.path, text: '--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+<<<<<<< HEAD\n', binary: false, truncated: false, lines: 1 },
  } : { kind: 'repository', workspaceId: 'ws-1', verifiedGitRevert: false, filesSupported: true,
    snapshot: { repositoryId: 'repo-1', changes: [{ path: 'a.txt', action: 'add' }, { path: 'outside.ts', action: 'edit' }],
      total: 2, truncated: false, scannedAt: null } });
  const { bridge } = fixture({ runs: async () => [run], policy: async () => gitCheckPolicy, psbWorkspaceVcs: vcs });
  await expect(bridge.request({ kind: 'meka-p4', action: 'local_check', targetType: 'psb_remote_git', runId: run.id })).resolves.toMatchObject({
    ok: true, result: { passed: false, items: [{ rule: 'conflict-marker', file: 'a.txt', line: 1 }, { rule: 'authorized-path', file: 'outside.ts' }] },
  });
  expect(vcs.mock.calls.filter(([request]) => request.action === 'readFileDiff')).toEqual([
    [{ action: 'readFileDiff', workspaceId: 'ws-1', repositoryId: 'repo-1', path: 'a.txt' }],
  ]);
});

it.each(['valid', 'conflict', 'invalid encoding'] as const)('checks PSB edits with multiple noninitial hunks and %s', async mode => {
  const run: MekaP4Run = { id: 'psb-run', sessionId: 'task-1', targetKey: 'ws-1', workspaceId: 'ws-1', repositoryId: 'repo-1',
    jiraKey: 'ABC-1', projectKey: 'ABC', targetType: 'psb_remote_git', pipelineStage: 'local_checking',
    policyRevision: 0, revision: 1, ownerEmail: 'local@example.test', authorizedPaths: ['a.txt', 'old.txt'] };
  const added = { valid: 'new ending', conflict: '<<<<<<< HEAD', 'invalid encoding': '\ufffd' }[mode];
  const vcs = vi.fn<NonNullable<MekaP4HostRouteDeps['psbWorkspaceVcs']>>(async request => request.action === 'readFileDiff' ? {
    kind: 'fileDiff', workspaceId: 'ws-1', repositoryId: 'repo-1', path: request.path,
    diff: { path: request.path, text: `@@ -18 +18 @@\n-old\n+new\n@@ -65 +65 @@\n-ending\n+${added}\n`,
      binary: false, truncated: false, lines: 6 },
  } : { kind: 'repository', workspaceId: 'ws-1', verifiedGitRevert: false, filesSupported: true,
    snapshot: { repositoryId: 'repo-1', changes: [{ path: 'a.txt', action: 'edit' }, { path: 'old.txt', action: 'delete' }],
      total: 2, truncated: false, scannedAt: null } });
  const { bridge } = fixture({ runs: async () => [run], policy: async () => gitCheckPolicy, psbWorkspaceVcs: vcs });
  const result = await bridge.request({ kind: 'meka-p4', action: 'local_check', targetType: run.targetType, runId: run.id });
  expect(result).toMatchObject({ ok: true, result: { passed: mode === 'valid' } });
  if (mode === 'conflict') expect(result).toMatchObject({ result: { items: [{ rule: 'conflict-marker', file: 'a.txt', line: 65 }] } });
  if (mode === 'invalid encoding') expect(result).toMatchObject({ result: { items: [{ rule: 'workspace-file', file: 'a.txt' }] } });
  expect(vcs.mock.calls.filter(([request]) => request.action === 'readFileDiff').map(([request]) => request)).toEqual([
    { workspaceId: 'ws-1', repositoryId: 'repo-1', action: 'readFileDiff', path: 'a.txt' },
  ]);
});

it.each(['mcpr_remote_git', 'psb_remote_git'])('uses verified size for %s binary assets without running text checks', async targetType => {
  const asset = 'art/scene.uasset';
  const head = 'a'.repeat(40);
  let size = 32;
  const run: MekaP4Run = { id: 'binary-run', sessionId: 'task-1', targetKey: 'ws-1', workspaceId: 'ws-1', repositoryId: 'repo-1',
    remoteProjectId: 'instance-1', headSha: head, jiraKey: 'ABC-1', projectKey: 'ABC', targetType, pipelineStage: 'local_checking',
    policyRevision: 0, revision: 1, ownerEmail: 'local@example.test', authorizedPaths: [asset] };
  const router = vi.fn(async ({ route }: { route: string }) => ({ ok: true as const, route, contractVersion: 1 as const,
    output: { commitSha: head, entries: [{ path: asset, type: 'file', size }] } }));
  const vcs = vi.fn<NonNullable<MekaP4HostRouteDeps['psbWorkspaceVcs']>>(async request => request.action === 'readFileDiff' ? {
    kind: 'fileDiff', workspaceId: 'ws-1', repositoryId: 'repo-1', path: request.path,
    diff: { path: request.path, text: '', binary: true, truncated: false, lines: 0 },
  } : { kind: 'repository', workspaceId: 'ws-1', verifiedGitRevert: false, filesSupported: true,
    snapshot: { repositoryId: 'repo-1', changes: [{ path: asset, action: 'edit' }], total: 1, truncated: false, scannedAt: null } });
  const { bridge } = fixture({ runs: async () => [{ ...run, snapshot: { files: [{ path: asset, digest: digest('binary'), binary: true,
    ...(targetType === 'psb_remote_git' ? { size } : {}) }] } }], policy: async () => gitCheckPolicy,
  mcprReviewProvider: () => createMcprReviewProvider({ callPluginCapability: router }),
  readMcprHeadFileSize: (...input) => readMcprHeadFileSize(router, ...input), psbWorkspaceVcs: vcs });
  const request = { kind: 'meka-p4', action: 'local_check', targetType, runId: run.id };
  expect(await bridge.request(request)).toMatchObject({ ok: true, result: { passed: true } });
  size = 9 * 1024 * 1024;
  expect(await bridge.request(request)).toMatchObject({ ok: true, result: { passed: false, items: [{ rule: 'size', file: asset }] } });
  if (targetType === 'mcpr_remote_git') expect(router.mock.calls).toEqual(Array.from({ length: 2 }, () => [
    { route: 'git.tree', contractVersion: 1, input: { instanceId: 'instance-1', path: 'art' } },
  ]));
});

it.each(['psb_remote_git', 'mcpr_remote_git'])('lets a reassigned checker run %s checks on the lease device', async targetType => {
  const contents = 'clean\n';
  const run: MekaP4Run = { id: 'remote-run', sessionId: 'task-1', targetKey: 'ws-1', workspaceId: 'ws-1', repositoryId: 'repo-1',
    remoteProjectId: 'instance-1', headSha: 'a'.repeat(40), snapshot: { files: [{ ...nextSnapshot.files[0], path: 'a.txt', digest: digest(contents), action: 'add' }] },
    jiraKey: 'ABC-1', projectKey: 'ABC', targetType, pipelineStage: 'local_checking', policyRevision: 0, revision: 1,
    ownerEmail: 'submitter@example.test', sourceDeviceId: 'source-device', localCheckAssignee: { email: 'local@example.test' },
    activeLease: { ownerEmail: 'local@example.test', deviceId: 'desktop-device', claimedStage: 'local_checking' }, authorizedPaths: ['a.txt'] };
  const router = vi.fn(async ({ route }: { route: string }) => ({
    ok: true as const, route, contractVersion: 1 as const,
    output: { path: 'a.txt', commitSha: run.headSha, size: Buffer.byteLength(contents), content: contents },
  }));
  const vcs = vi.fn<NonNullable<MekaP4HostRouteDeps['psbWorkspaceVcs']>>(async request => request.action === 'readFileDiff' ? {
    kind: 'fileDiff', workspaceId: 'ws-1', repositoryId: 'repo-1', path: request.path,
    diff: { path: request.path, text: '--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+clean\n', binary: false, truncated: false, lines: 1 },
  } : { kind: 'repository', workspaceId: 'ws-1', verifiedGitRevert: false, filesSupported: true,
    snapshot: { repositoryId: 'repo-1', changes: [{ path: 'a.txt', action: 'add' }], total: 1, truncated: false, scannedAt: null } });
  const { bridge } = fixture({ runs: async () => [structuredClone(run)], policy: async () => gitCheckPolicy,
    mcprReviewProvider: () => createMcprReviewProvider({ callPluginCapability: router }), psbWorkspaceVcs: vcs });
  const request = { kind: 'meka-p4', action: 'local_check', targetType, runId: run.id, leaseToken: 'fixture-token' };
  expect(await bridge.request(request)).toMatchObject({ ok: true, result: { passed: true } });

  router.mockClear();
  vcs.mockClear();
  run.activeLease!.deviceId = 'foreign-lease-device';
  expect(await bridge.request(request)).toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(router).not.toHaveBeenCalled();
  expect(vcs).not.toHaveBeenCalled();
});

it('validates the PSB lease and intended Git repair bytes for a reassigned checker before a guarded append', async () => {
  const f = mcprRepushFixture();
  Object.assign(f.run, { pipelineStage: 'local_fixing', localRound: 1, ownerEmail: 'submitter@example.test',
    sourceDeviceId: 'source-device', localCheckAssignee: { email: 'reviewer@example.test' },
    activeLease: { ownerEmail: 'reviewer@example.test', deviceId: 'desktop-device', claimedStage: 'local_checking' } });
  f.deps.policy = async () => gitCheckPolicy;
  f.deps.verifyLocalFixLease = vi.fn(async (_run, _device, token) => token === 'fixture-token');
  const fix = { source: 'local_fix', leaseToken: 'fixture-token' };
  await expect(f.invoke({ ...fix, expectedDigests: { 'a.txt': digest('wrong') } })).resolves.toMatchObject({ code: 'LOCAL_FIX_DIGEST_DRIFT' });
  expect(f.requests.map(request => request.route)).not.toContain('git.submit');
  await expect(f.invoke({ ...fix, expectedDigests: { 'a.txt': digest('after\n') } })).resolves.toMatchObject({
    ok: true, result: { source: 'local_fix', leaseToken: 'fixture-token', snapshot: nextSnapshot },
  });
  expect(f.requests.at(-1)).toMatchObject({ route: 'git.submit', input: { expectedAppendSha: 'a'.repeat(40), paths: ['a.txt'] } });
});

it('repushes only the PSB-authorized paths on the original MCPR branch and returns the verified snapshot', async () => {
  const { invoke, requests } = mcprRepushFixture();
  expect(await invoke({ message: 'Fix review feedback', description: '- Adjust game\n- Improve tests' })).toEqual({ ok: true, result: {
    externalReview: { mergeRequestIid: 81, mergeRequestUrl: originalMr, sourceBranch: originalBranch, targetBranch: 'main', commitSha: nextSha },
    snapshot: nextSnapshot,
  } });
  expect(requests.at(-1)).toMatchObject({ route: 'git.submit', input: {
    instanceId: 'instance-1', paths: ['a.txt'], requireExactScope: true, branch: originalBranch, expectedMergeRequestUrl: originalMr,
    title: 'ABC-1 Update game', commitMessage: 'Fix review feedback', description: '- Adjust game\n- Improve tests',
  } });
});

it.each([undefined, 1])('repushes an isolated MR from a develop checkout (account roots: %s)', async accountRootCount => {
  const { invoke, requests } = mcprRepushFixture({ branch: 'develop', accountRootCount });
  expect(await invoke()).toMatchObject({ ok: true, result: { externalReview: { sourceBranch: originalBranch, mergeRequestUrl: originalMr } } });
  expect(requests.at(-1)).toMatchObject({ route: 'git.submit', input: {
    instanceId: 'instance-1', paths: ['a.txt'], branch: originalBranch, expectedMergeRequestUrl: originalMr,
  } });
});

it('prefers a unique source-branch match when an instance has multiple checkouts of the same repository', async () => {
  const { invoke, requests } = mcprRepushFixture({ submoduleBranch: 'develop' });
  expect(await invoke()).toMatchObject({ ok: true });
  expect(requests.at(-1)).toMatchObject({ route: 'git.submit', input: { instanceId: 'instance-1' } });
  expect(requests.at(-1)?.input).not.toHaveProperty('submodulePath');
});

it.each([
  { repoUrl: 'https://git.example/team/other.git' },
  { branch: 'develop', submoduleBranch: 'develop' },
  { submoduleBranch: originalBranch },
  { branch: 'develop', accountRootCount: 2 },
])('rejects a mismatched or ambiguous isolated MR checkout (%j)', async options => {
  const { invoke, requests } = mcprRepushFixture(options);
  expect(await invoke()).toMatchObject({ ok: false, code: 'MEKA_REVIEW_UNAVAILABLE' });
  expect(requests.map(request => request.route)).not.toContain('git.submit');
});

it.each([{ expectedRevision: 7 }, { paths: ['extra.txt'] }])('rejects an invalid MCPR repush request (%j)', async fields => {
  const { invoke, requests } = mcprRepushFixture();
  expect(await invoke(fields)).toMatchObject({ ok: false });
  expect(requests).toHaveLength(0);
});

it.each([{ targetKey: 'mcpr:82' }, { ownerEmail: 'another@example.test' }, { authorizedPaths: [] }, { pipelineStage: 'completed' }])(
  'rejects an unauthorized MCPR run (%j) before contacting the provider', async patch => {
    const { run, invoke, requests } = mcprRepushFixture();
    Object.assign(run, patch);
    expect(await invoke()).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(requests).toHaveLength(0);
  });

it('revalidates the PSB revision before dispatching git.submit', async () => {
  const { run, invoke, requests, beforeSubmit } = mcprRepushFixture();
  beforeSubmit(() => { run.revision++; });
  expect(await invoke()).toMatchObject({ ok: false });
  expect(requests.map(request => request.route)).toEqual(['git.submit.status', 'git.preview']);
});

it('rejects an MCPR snapshot that contains an unauthorized path', async () => {
  const { invoke, setSnapshot } = mcprRepushFixture();
  setSnapshot({ ...nextSnapshot, files: [{ ...nextSnapshot.files[0], path: 'extra.txt' }] });
  expect(await invoke()).toMatchObject({ ok: false, code: 'MEKA_REVIEW_UNAVAILABLE', message: expect.stringContaining('未返回可核验') });
});

it('returns the verified external review when append omits the MR URL and snapshot', async () => {
  const { invoke, requests, setSnapshot, setChanges } = mcprRepushFixture();
  setSnapshot(undefined);
  setChanges([{ path: 'a.txt', kind: 'modified', indexStatus: ' ', worktreeStatus: 'M' },
    { path: 'extra.txt', kind: 'untracked', indexStatus: '?', worktreeStatus: '?' }]);
  expect(await invoke()).toStrictEqual({ ok: true, result: {
    externalReview: { mergeRequestIid: 81, mergeRequestUrl: originalMr, sourceBranch: originalBranch, targetBranch: 'main', commitSha: nextSha },
  } });
  expect(requests).toContainEqual(expect.objectContaining({ route: 'git.preview', input: { instanceId: 'instance-1', requireExactScope: true } }));
  expect(requests.at(-1)).toMatchObject({ route: 'git.submit', input: { paths: ['a.txt'], requireExactScope: true } });
});

it.each([
  { changes: [], message: '选中文件缺失' },
  { changes: [{ path: 'a.txt', kind: 'conflicted', indexStatus: 'U', worktreeStatus: 'U' }], message: '选中文件缺失' },
  { changes: [{ path: 'a.txt', kind: 'unknown', indexStatus: ' ', worktreeStatus: 'X' }], message: '选中文件缺失' },
])('refuses to push without usable exact-scope preview evidence (%j)', async ({ changes, message }) => {
  const { invoke, requests, setChanges } = mcprRepushFixture();
  setChanges(changes);
  expect(await invoke()).toMatchObject({ ok: false, code: 'MEKA_REVIEW_UNAVAILABLE', message: expect.stringContaining(message) });
  expect(requests.map(request => request.route)).toEqual(['git.submit.status', 'git.preview']);
});
