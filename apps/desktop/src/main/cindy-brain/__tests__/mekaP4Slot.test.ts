import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecP4 } from '../../meka-p4-host';
import { handleMekaP4HostRequest, type MekaP4Authorization, type MekaP4CheckBinding } from '../mekaP4Slot';

let tmp: string, directory: string;
beforeEach(async () => { tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'meka-slot-test-'))); directory = path.join(tmp, 'project'); await mkdir(directory); });
afterEach(async () => { await rm(tmp, { recursive: true, force: true }); });
function binding(extra: Partial<MekaP4Authorization> = {}) {
  return { pluginId: 'meka-workspace', workspaceRoot: directory, isCurrent: () => true, ...extra };
}
const inspect = () => ({ action: 'inspect_workspace', directory, callId: 'call' });
describe('Meka P4 host capability', () => {
  it('routes configuration to the native setup and advertises the existing settings action', async () => {
    const configureAutoReview = vi.fn(async () => ({ status: 'cancelled' as const }));
    const consumeAutoReviewUserGesture = vi.fn(() => true);
    const deps = { authorize: vi.fn(), configureAutoReview, consumeAutoReviewUserGesture, openAutoReviewSettings: () => true };
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'capabilities' })).resolves.toEqual({
      ok: true, result: { actions: ['configure_auto_review', 'open_auto_review_settings'] },
    });
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'configure_auto_review', callId: 'tool' }))
      .resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(consumeAutoReviewUserGesture).not.toHaveBeenCalled();
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'configure_auto_review' }))
      .resolves.toEqual({ ok: true, result: { status: 'cancelled' } });
    expect(consumeAutoReviewUserGesture).toHaveBeenCalledBefore(configureAutoReview);
    expect(consumeAutoReviewUserGesture).toHaveBeenCalledOnce();
  });

  it('exposes and guards open_auto_review_settings_dialog with optional focus and single user gesture', async () => {
    const openAutoReviewSettingsDialog = vi.fn(() => true);
    const consumeAutoReviewUserGesture = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const deps = { authorize: vi.fn(), openAutoReviewSettings: () => true, openAutoReviewSettingsDialog, consumeAutoReviewUserGesture };
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'capabilities' })).resolves.toEqual({
      ok: true, result: { actions: ['open_auto_review_settings', 'open_auto_review_settings_dialog'] },
    });
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'open_auto_review_settings_dialog', focus: 'invalid' }))
      .resolves.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'open_auto_review_settings_dialog', callId: 'tool' }))
      .resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(consumeAutoReviewUserGesture).not.toHaveBeenCalled();
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'open_auto_review_settings_dialog', focus: 'concurrency' }))
      .resolves.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(openAutoReviewSettingsDialog).not.toHaveBeenCalled();
    for (const focus of [undefined, 'enable', 'model', 'concurrency'] as const) {
      await expect(handleMekaP4HostRequest(deps, 'meka-workspace', {
        action: 'open_auto_review_settings_dialog', ...(focus !== undefined && { focus }),
      })).resolves.toEqual({ ok: true, result: { opened: true } });
    }
    expect(openAutoReviewSettingsDialog.mock.calls).toEqual([[undefined], ['enable'], ['model'], ['concurrency']]);
  });

  it.each(['assign_local_check', 'assign_program_intervention'])('forwards %s through native action confirmation', async reviewAction => {
    const confirmReviewAction = vi.fn().mockResolvedValue({ cancelled: true });
    const deps = { authorize: vi.fn(), confirmReviewAction };
    const options = { reviewAction, actionMode: 'reassign', reviewTitle: 'Review', title: 'Reassign',
      description: 'Choose a new assignee.', confirmLabel: 'Reassign', submitTarget: { runId: 'review:1', expectedRevision: 2 },
      assigneePicker: { required: true, preselectCurrent: false, currentEmail: 'current@example.test' } };
    const request = { action: 'confirm_review_action', ...options };
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { ...request, actionMode: 'assign' }))
      .resolves.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { ...request,
      assigneePicker: { ...options.assigneePicker, preselectCurrent: 'false' } }))
      .resolves.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', request)).resolves.toEqual({ ok: true, result: { cancelled: true } });
    expect(confirmReviewAction).toHaveBeenCalledExactlyOnceWith(options);
  });

  it.each([undefined, { visible: true, required: false }])('routes resume_local through native confirmation with reason options %j', async reason => {
    const run = { id: 'review:1', revision: 3, pipelineStage: 'pending_local_check' };
    const result = { cancelled: false, executed: true, run };
    const confirmReviewAction = vi.fn().mockResolvedValue(result);
    const options = { reviewAction: 'resume_local', reviewTitle: 'Review', title: 'Resume review',
      description: 'Resume automated review.', confirmLabel: 'Resume review', tone: 'primary',
      submitTarget: { runId: run.id, expectedRevision: 2 }, ...(reason && { reason }) };
    const deps = { authorize: vi.fn(), confirmReviewAction };
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'confirm_review_action', ...options }))
      .resolves.toEqual({ ok: true, result });
    expect(confirmReviewAction).toHaveBeenCalledExactlyOnceWith(options);
  });

  it('still opens the standalone person picker for an installed plugin using the original request', async () => {
    const person = { email: 'reviewer@example.test', name: 'Reviewer' };
    const result = { cancelled: false, person, people: [person] };
    const pickPerson = vi.fn().mockResolvedValue(result);
    const confirmReviewAction = vi.fn();
    const options = { mode: 'single', title: 'Choose an assignee', currentEmail: person.email, discipline: 'all' };
    const request = { action: 'pick_person', ...options };
    await expect(handleMekaP4HostRequest({ authorize: vi.fn(), pickPerson, confirmReviewAction }, 'meka-workspace', request))
      .resolves.toEqual({ ok: true, result });
    expect(pickPerson).toHaveBeenCalledExactlyOnceWith(options);
    expect(confirmReviewAction).not.toHaveBeenCalled();
  });

  it('normalizes and validates up to 32 distinct person picker preselection addresses', async () => {
    const pickPerson = vi.fn().mockResolvedValue({ cancelled: true, person: null, people: [] });
    const deps = { authorize: vi.fn(), pickPerson };
    const emails = Array.from({ length: 32 }, (_, index) => 'reviewer-' + index + '@example.test');
    const request = { action: 'pick_person', mode: 'multiple' };
    const send = (selectedEmails: string[]) => handleMekaP4HostRequest(deps, 'meka-workspace', { ...request, selectedEmails });
    await expect(send([...emails, ' REVIEWER-0@EXAMPLE.TEST ', '\t'])).resolves.toMatchObject({ ok: true });
    expect(pickPerson).toHaveBeenCalledExactlyOnceWith({ mode: 'multiple', selectedEmails: emails });
    await expect(send([...emails, 'extra@example.test'])).resolves.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(send(['not-an-email'])).resolves.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(pickPerson).toHaveBeenCalledTimes(1);
  });

  it('opens the review dialog only through the host-authorized session action', async () => {
    const authorize = vi.fn();
    const request = { action: 'open_review_dialog', sessionId: 'session' };
    const openReviewDialog = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await handleMekaP4HostRequest({ authorize }, 'meka-p4', request)).toMatchObject({ code: 'PERMISSION_DENIED' });
    for (const bad of [{ ...request, sessionId: '\n' }, { ...request, source: 'header' }, { ...request, callId: 'call' }]) {
      expect(await handleMekaP4HostRequest({ authorize, openReviewDialog }, 'meka-workspace', bad)).toMatchObject({ code: 'INVALID_REQUEST' });
    }
    const deps = { authorize, openReviewDialog };
    expect(await handleMekaP4HostRequest(deps, 'meka-workspace', request)).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await handleMekaP4HostRequest(deps, 'meka-workspace', request)).toEqual({ ok: true, result: { opened: true } });
    expect(openReviewDialog.mock.calls).toEqual([['session'], ['session']]);
    expect(authorize).not.toHaveBeenCalled();
  });

  it('rejects the retired locked target and opens the regular dialog', async () => {
    const request = { action: 'open_review_dialog', sessionId: 'session' };
    const openReviewDialog = vi.fn(async () => true);
    const deps = { authorize: vi.fn(), openReviewDialog };
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { ...request,
      updateTarget: { runId: 'review:1', jiraKey: 'GAME-42', repoKey: '//depot/game', targetType: 'local_p4' },
    })).resolves.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', request)).resolves.toEqual({ ok: true, result: { opened: true } });
    expect(openReviewDialog).toHaveBeenCalledExactlyOnceWith('session');
  });

  it('accepts only a run ID for the run binding read', async () => {
    const authorize = vi.fn();
    const request = { action: 'review_run_binding', runId: 'run' };
    const result = { runId: 'run', sessionId: 'worker', workingDir: directory, deviceId: 'device' };
    const readReviewRunBinding = vi.fn().mockResolvedValue(result);
    const deps = { authorize, readReviewRunBinding };
    for (const bad of [{ ...request, sessionId: 'worker' }, { ...request, directory }, { ...request, callId: 'call' },
      { action: request.action }, { ...request, runId: 'run\n' }]) {
      expect(await handleMekaP4HostRequest(deps, 'meka-workspace', bad)).toMatchObject({ code: 'INVALID_REQUEST' });
    }
    expect(await handleMekaP4HostRequest({ authorize }, 'meka-p4', request)).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await handleMekaP4HostRequest(deps, 'meka-workspace', request)).toEqual({ ok: true, result });
    expect(readReviewRunBinding).toHaveBeenCalledExactlyOnceWith('run');
    expect(authorize).not.toHaveBeenCalled();
  });

  it('validates candidate requests before dispatching their dedicated read callbacks', async () => {
    const candidates = { originSessionId: 'session', deviceId: 'device', localCandidates: [], linkedRemoteWorkspaces: [] };
    const changes = { originSessionId: 'session', results: [] };
    const deps = {
      authorize: vi.fn(),
      collectCandidateWorkspaces: vi.fn().mockResolvedValue(candidates),
      scanCandidateChanges: vi.fn().mockResolvedValue(changes),
    };
    const collect = { action: 'collect_candidate_workspaces', sessionId: 'session' };
    const scan = { action: 'scan_candidate_changes', sessionId: 'session', directories: Array<string>(16).fill(directory) };
    for (const bad of [
      { ...collect, sessionId: 'session\n' },
      { ...collect, deviceId: 'spoofed' },
      { ...collect, directories: [directory] },
      { ...scan, directories: [...scan.directories, directory] },
      { ...scan, directories: [''] },
      { ...scan, directories: ['workspace\u0000'] },
      { ...scan, directories: [123] },
      { ...scan, callId: 'spoofed' },
    ]) {
      expect(await handleMekaP4HostRequest(deps, 'id', bad)).toMatchObject({ code: 'INVALID_REQUEST' });
    }
    expect(deps.collectCandidateWorkspaces).not.toHaveBeenCalled();
    expect(deps.scanCandidateChanges).not.toHaveBeenCalled();
    for (const request of [collect, scan]) {
      expect(await handleMekaP4HostRequest({ authorize: deps.authorize }, 'id', request))
        .toMatchObject({ code: 'PERMISSION_DENIED' });
    }
    expect(await handleMekaP4HostRequest(deps, 'id', collect)).toEqual({ ok: true, result: candidates });
    expect(await handleMekaP4HostRequest(deps, 'id', scan)).toEqual({ ok: true, result: changes });
    expect(deps.collectCandidateWorkspaces).toHaveBeenCalledExactlyOnceWith('session');
    expect(deps.scanCandidateChanges).toHaveBeenCalledExactlyOnceWith('session', scan.directories);
    expect(deps.authorize).not.toHaveBeenCalled();
  });

  it('reads the focused session only through the dedicated host callback with no request arguments', async () => {
    const authorize = vi.fn();
    const request = { action: 'focused_session' };
    const result = { sessionId: 'focused', title: 'Review', workingDir: '/workspace' };
    const readFocusedSession = vi.fn().mockResolvedValueOnce(result).mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('private workspace details'));
    const deps = { authorize, readFocusedSession };
    expect(await handleMekaP4HostRequest({ authorize }, 'id', request)).toEqual({
      ok: false, code: 'PERMISSION_DENIED', message: 'Plugin is not authorized to read focused session',
    });
    expect(await handleMekaP4HostRequest(deps, 'id', { ...request, sessionId: 'other' })).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(readFocusedSession).not.toHaveBeenCalled();
    expect(await handleMekaP4HostRequest(deps, 'id', request)).toEqual({ ok: true, result });
    expect(await handleMekaP4HostRequest(deps, 'id', request)).toEqual({ ok: true, result: { sessionId: null } });
    expect(await handleMekaP4HostRequest(deps, 'id', request)).toMatchObject({ ok: false, code: 'P4_FAILED', message: 'private workspace details', details: { layer: 'host_ipc', stage: 'discover' } });
    expect(authorize).not.toHaveBeenCalled();
  });
  it('accepts a session ID and optional call ID for the binding action', async () => {
    const readSessionBinding = vi.fn(async (sessionId: string) => ({ sessionId }));
    const authorize = vi.fn();
    const request = { action: 'session_binding', sessionId: 'session' };
    for (const bad of [{ ...request, sessionId: '  ' }, { ...request, sessionId: 'session\n' }, { ...request, directory: '/spoofed' },
      { ...request, callId: 'bad call' }, { ...request, psbWorkspace: { sessionId: 'spoofed', workspaceId: 'spoofed' } }]) {
      expect(await handleMekaP4HostRequest({ authorize, readSessionBinding }, 'id', bad))
        .toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
    }
    expect(await handleMekaP4HostRequest({ authorize }, 'id', request))
      .toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(readSessionBinding).not.toHaveBeenCalled();
    expect(await handleMekaP4HostRequest({ authorize, readSessionBinding }, 'id', request))
      .toEqual({ ok: true, result: { sessionId: 'session' } });
    expect(readSessionBinding).toHaveBeenCalledExactlyOnceWith('session', undefined);
    expect(await handleMekaP4HostRequest({ authorize, readSessionBinding }, 'id', { ...request, callId: 'live-call' }))
      .toEqual({ ok: true, result: { sessionId: 'session' } });
    expect(readSessionBinding).toHaveBeenLastCalledWith('session', 'live-call');
    expect(authorize).not.toHaveBeenCalled();
  });
  it.each(['meka-workspace', 'meka-p4'])('dispatches for an authorized %s installation', async pluginId => {
    const authorize = vi.fn(async () => binding({ pluginId }));
    const execP4: ExecP4 = async ([cmd]) => cmd === 'info' ? [{ clientName: 'dev', userName: 'user' }] : [];
    expect(await handleMekaP4HostRequest({ authorize, execP4 }, 'installation', inspect())).toMatchObject({ ok: true, result: { opened: [], pendingChangelists: [], fileDigests: {} } });
    expect(authorize).toHaveBeenCalledWith('installation', 'call', inspect());
  });
  it('rejects a spoofed identity and an unapproved installation', async () => {
    const execP4 = vi.fn();
    for (const auth of [null, binding({ pluginId: 'unrelated' })]) {
      expect(await handleMekaP4HostRequest({ authorize: async () => auth, execP4 }, 'meka-p4', inspect())).toMatchObject({ code: 'PERMISSION_DENIED' });
    }
    expect(execP4).not.toHaveBeenCalled();
  });
  it.each([
    ['SAGA-101 Fix initialization', 'SAGA-101 Fix initialization'],
    ['[saga-101] Fix initialization', '[saga-101] Fix initialization'],
    ['SAGA-1010 Fix initialization', 'SAGA-101 SAGA-1010 Fix initialization'],
  ])('prepares a CL description for %s', async (description, expected) => {
    const file = path.join(directory, 'a.txt');
    await writeFile(file, 'review');
    let form: string | undefined;
    const execP4: ExecP4 = async ([command], options) => {
      if (command === 'info') return [{ serverAddress: 'fixture.invalid:1666', clientName: 'dev', userName: 'user' }];
      if (command === 'fstat') return [{ clientFile: file, depotFile: '//depot/a.txt', action: 'edit', type: 'text', change: 'default' }];
      if (command === 'change') { form = options.stdin; throw new Error('Fixture stops after capturing the form'); }
      throw new Error('Unexpected P4 command');
    };
    const authorize = async () => binding({ review: { id: 'review-1', journalDirectory: path.join(tmp, 'journal') } });
    const result = await handleMekaP4HostRequest({ authorize, execP4 }, 'meka-workspace', {
      action: 'prepare_cl', directory, jiraKey: 'SAGA-101', description, paths: ['a.txt'],
    });
    expect(result).toMatchObject({ code: 'P4_FAILED', message: 'Fixture stops after capturing the form' });
    expect(form?.split('Description:\n')[1]).toBe('\t' + expected + '\nFiles:\n');
  });
  it('blocks alias crossings to a sibling and relative roots', async () => {
    const sibling = path.join(tmp, 'project-other'); await mkdir(sibling);
    const link = path.join(directory, 'link'); await symlink(sibling, link, 'junction'); const execP4 = vi.fn();
    for (const dir of [sibling, link, '..']) {
      expect(await handleMekaP4HostRequest({ authorize: async () => binding(), execP4 }, 'ghost', { ...inspect(), directory: dir })).toMatchObject({ ok: false });
    }
    expect(execP4).not.toHaveBeenCalled();
  });
  it('revalidates the account generation between P4 commands', async () => {
    let current = true;
    const execP4 = vi.fn(async () => { current = false; return []; });
    expect(await handleMekaP4HostRequest({ authorize: async () => binding({ isCurrent: () => current }), execP4 }, 'ghost', inspect())).toMatchObject({ code: 'CANCELLED' });
    expect(execP4).toHaveBeenCalledTimes(1);
  });
  it('rejects unsupported actions, arbitrary backup roots, path syntax and command-bearing policy', async () => {
    const deps = { authorize: vi.fn(async () => binding()) };
    for (const request of [{ action: 'submit' }, { ...inspect(), paths: ['../a'] }, { action: 'cleanup_after_submit', changelist: 1, submittedChangelist: 2, expectedDigests: {}, backupDir: tmp },
      { action: 'local_check', files: [], policy: { policyRevision: '1', shell: 'unsafe' } }]) {
      expect(await handleMekaP4HostRequest(deps, 'ghost', { directory, ...request })).toMatchObject({ code: 'INVALID_REQUEST' });
    }
    expect(deps.authorize).not.toHaveBeenCalled();
  });
  it.each([
    { action: 'prepare_cl', jiraKey: 'SAGA-101', description: 'Repair', paths: ['a.ts'] },
    { action: 'shelve_for_review', changelist: 1 },
    { action: 'repush_mcpr_review', expectedRevision: 1 },
  ])('rejects repair credentials on $action on manual updates', async request => {
    const deps = { authorize: vi.fn(), repushMcprReview: vi.fn() };
    const workspace = request.action === 'repush_mcpr_review' ? {} : { directory };
    for (const source of [undefined, 'manual']) {
      for (const metadata of [{ leaseToken: 'fixture-token' }, { expectedDigests: { 'a.ts': 'a'.repeat(64) } }]) {
        expect(await handleMekaP4HostRequest(deps, 'meka-workspace', { ...request, ...workspace, runId: 'run', source, ...metadata }))
          .toMatchObject({ code: 'INVALID_REQUEST' });
      }
    }
    expect(deps.authorize).not.toHaveBeenCalled();
    expect(deps.repushMcprReview).not.toHaveBeenCalled();
  });
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  const file = { path: 'a.ts', filetype: 'text', action: 'edit', isBinary: false, isExclusiveLock: false };
  async function checkFixture() {
    await writeFile(path.join(directory, 'a.ts'), 'after');
    const checks: MekaP4CheckBinding = {
      baseline: { files: [file], fileDigests: { 'a.ts': hash('before') } },
      captureChanges: async () => ({ files: [file], fileDigests: { 'a.ts': hash('after') }, diffText: '' }),
    };
    return { authorize: async () => binding({ checks }), checks };
  }
  it('returns the retirement response without invoking workspace authorization', async () => {
    const authorize = vi.fn(async () => binding());
    await expect(handleMekaP4HostRequest({ authorize, legacyLocalCheckCompatibility: true }, 'ghost',
      { action: 'local_check', directory, files: [], policy: { policyRevision: 'v1', checkerIds: [] } })).resolves.toEqual({
      ok: false, error: 'LEGACY_LOCAL_CHECK_RETIRED', message: expect.stringContaining('AI 自动审查'),
    });
    expect(authorize).not.toHaveBeenCalled();
  });
  it.each([
    { action: 'prepare_cl', jiraKey: 'SAGA-101', description: 'Repair', paths: ['a.ts'] },
    { action: 'shelve_for_review', changelist: 1, ensureSwarmReview: true },
    { action: 'repush_mcpr_review', expectedRevision: 2 },
  ])('retires $action when sent by an old repair agent', async request => {
    const authorize = vi.fn(async () => binding());
    const repushMcprReview = vi.fn();
    const execP4 = vi.fn();
    await expect(handleMekaP4HostRequest({ authorize, repushMcprReview, execP4, legacyLocalCheckCompatibility: true },
      'meka-workspace', { ...(request.action !== 'repush_mcpr_review' && { directory }), runId: 'run',
        source: 'local_fix', leaseToken: 'fixture-token',
        expectedDigests: { 'a.ts': hash('after') }, ...request })).resolves.toMatchObject({
      ok: false, error: 'LEGACY_LOCAL_CHECK_RETIRED',
    });
    expect(authorize).not.toHaveBeenCalled();
    expect(repushMcprReview).not.toHaveBeenCalled();
    expect(execP4).not.toHaveBeenCalled();
  });
  it('blocks absent required diff even if the plugin supplies a fabricated passing diff', async () => {
    const deps = await checkFixture();
    expect(await handleMekaP4HostRequest(deps, 'ghost', { action: 'evaluate_guards', directory,
      diffText: 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-before\n+after' }))
      .toMatchObject({ ok: true, result: { passed: false, blockedFiles: ['a.ts'] } });
  });
  it('uses host metadata and inventory when a request hides a protected or untracked file', async () => {
    const deps = await checkFixture();
    await writeFile(path.join(directory, 'eslint.config.js'), 'unsafe');
    deps.checks.captureChanges = async () => ({ files: [file, { ...file, path: 'eslint.config.js', action: 'add' }],
      fileDigests: { 'a.ts': hash('after'), 'eslint.config.js': hash('unsafe') },
      diffText: 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-before\n+after' });
    expect(await handleMekaP4HostRequest(deps, 'ghost', { action: 'evaluate_guards', directory, authorizedPaths: ['eslint.config.js'], currentFiles: [] }))
      .toMatchObject({ ok: true, result: { passed: false, policyTampered: true, blockedFiles: ['eslint.config.js'] } });
  });
  it('fails closed for an empty inventory and evidence whose hashes differ from actual disk bytes', async () => {
    const deps = await checkFixture();
    const evidenceCases: Awaited<ReturnType<MekaP4CheckBinding['captureChanges']>>[] = [
      { files: [], fileDigests: {}, diffText: '' },
      { files: [file], fileDigests: { 'a.ts': hash('before') }, diffText: '' },
    ];
    for (const evidence of evidenceCases) {
      deps.checks.captureChanges = async () => evidence;
      expect(await handleMekaP4HostRequest(deps, 'ghost', { action: 'evaluate_guards', directory })).toMatchObject({ code: 'P4_FAILED' });
    }
  });
  it('fails closed for a host diff whose hunk is truncated', async () => {
    const deps = await checkFixture();
    deps.checks.captureChanges = async () => ({ files: [file], fileDigests: { 'a.ts': hash('after') },
      diffText: 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-before' });
    expect(await handleMekaP4HostRequest(deps, 'ghost', { action: 'evaluate_guards', directory }))
      .toMatchObject({ ok: true, result: { passed: false, blockedFiles: ['a.ts'] } });
  });
  it('enforces the workspace guards before shelving without Swarm publication', async () => {
    const deps = await checkFixture();
    const execP4 = vi.fn();
    expect(await handleMekaP4HostRequest({ ...deps, execP4 }, 'ghost', { action: 'shelve_for_review', directory, changelist: 1 }))
      .toMatchObject({ ok: true, result: { status: 'blocked', blocker: 'Host review guards did not pass' } });
    expect(execP4).not.toHaveBeenCalled();
  });

  it('validates and forwards select_jira_review_context with optional takeoverAssignee and mode', async () => {
    const selectJiraReviewContext = vi.fn(async () => ({ confirmed: false as const }));
    const deps = { authorize: vi.fn(), selectJiraReviewContext };
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'select_jira_review_context', runId: 'review:1', mode: 'invalid' }))
      .resolves.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', { action: 'select_jira_review_context', runId: 'review:1', takeoverAssignee: 'yes' }))
      .resolves.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', {
      action: 'select_jira_review_context', runId: 'review:1', resumeIfPaused: true,
    })).resolves.toEqual({ ok: true, result: { confirmed: false } });
    expect(selectJiraReviewContext).toHaveBeenLastCalledWith({ runId: 'review:1', resumeIfPaused: true });
    await expect(handleMekaP4HostRequest(deps, 'meka-workspace', {
      action: 'select_jira_review_context', runId: 'review:2', takeoverAssignee: true, resumeIfPaused: true, mode: 'restart', expectedRevision: 7,
    })).resolves.toEqual({ ok: true, result: { confirmed: false } });
    expect(selectJiraReviewContext).toHaveBeenLastCalledWith({
      runId: 'review:2', takeoverAssignee: true, resumeIfPaused: true, mode: 'restart', expectedRevision: 7,
    });
  });
});
