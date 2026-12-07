import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MekaPsbRegisterArtifactInput, MekaPsbSubmission, MekaPsbSubmitScope } from '../../meka-psb/mekaPsbSubmitClient.js';
import * as schema from '../../localDb/schema.js';
import type { MekaSubmitWorkspacePorts } from '../mekaSubmitAdapters.js';
import { createMekaSubmitEngine, type MekaSubmitEngineDeps, type MekaSubmitPayload } from '../mekaSubmitEngine.js';
import { createMekaSubmitStore } from '../mekaSubmitStore.js';

// Migration tier. The native engine drives the 0174 Store and external ports
// together. Store-only tests cannot catch duplicate dispatch, a stale recovery
// read after a successful VCS write, or continuing to write after owner changes.
// The minimal switch uses two SQLite owners with the same session ID and one
// delayed P4 receipt on a 4,128,168-byte draft accepted by the normal CAS.
// The recovery boundary also seeds one legacy 4,180,000-byte row.
const mekaMigration = readFileSync(new URL('../../../../drizzle/0174_meka_submit_runs.sql', import.meta.url), 'utf8');
const mekaDatabases: Database.Database[] = [];
afterEach(() => { for (const database of mekaDatabases.splice(0)) database.close(); });
const mekaScope: MekaPsbSubmitScope = {
  dataOwnerId: 'owner', ownerGeneration: 1, membershipId: 'membership', orgSlug: 'org', origin: 'https://psb.test',
};
const mekaProgram = { id: 1, email: 'reviewer@test.invalid', name: 'Reviewer', disciplines: ['program'] };
const mekaCapabilities = { jira: 'configured', p4: 'configured', gitlab: 'configured', syncEnabled: true } as const;
const mekaSha = 'a'.repeat(40);
const mekaOldChildSha = 'b'.repeat(40);
const mekaParentSha = 'c'.repeat(40);
const mekaBranch = 'cindy-meka/fix/game-7';

function mekaRegistry(overrides: Partial<MekaPsbSubmission> = {}): MekaPsbSubmission {
  return { id: 'sub', jiraKey: 'GAME-7', jira: { key: 'GAME-7', summary: 'Change', status: 'Open', statusCategory: 'todo',
    url: null, error: null, observedAt: 2000 }, artifacts: [], stale: false, updatedAt: 2000,
    nextAction: { mode: 'none', reason: '', provider: null, kind: null, repoKey: null, targetBranch: null,
      artifactId: null, externalId: null, sourceBranch: null }, ...overrides };
}

function mekaArtifact(input: MekaPsbRegisterArtifactInput): MekaPsbSubmission['artifacts'][number] {
  return { ...input, id: 'artifact-' + input.externalId, unitKey: '', externalUrl: input.externalUrl ?? '', title: 'Review',
    sourceBranch: input.sourceBranch ?? null, targetBranch: input.targetBranch ?? null, headSha: input.headSha ?? null,
    reviewId: input.reviewId ?? null, changeList: input.changeList ?? null, state: 'opened', active: true, committed: false,
    providerStateKnown: true, lastError: null, lastObservedAt: 2000 };
}

function mekaTestDb() {
  const raw = new Database(':memory:');
  mekaDatabases.push(raw);
  raw.exec("PRAGMA foreign_keys = ON; CREATE TABLE sessions (id TEXT PRIMARY KEY); INSERT INTO sessions VALUES ('session');");
  raw.exec(mekaMigration);
  const store = createMekaSubmitStore<MekaSubmitPayload>({ db: drizzle(raw, { schema }) });
  return { raw, store };
}

function mekaHarness() {
  const original = mekaTestDb();
  const { raw, store } = original;
  let liveDb = original;
  const retainExecutionDb = vi.fn(() => vi.fn());
  const workspaceFlags = {
    waiting: false, childClean: false, p4: true, git: true,
    childHeadSha: undefined as string | undefined, parentGitlinkSha: undefined as string | undefined,
  };
  const workspace: MekaSubmitWorkspacePorts = {
    resolveSessionWorkspace: async () => ({ directory: workspaceFlags.p4 ? '/p4' : undefined, projectId: 'project',
      instances: workspaceFlags.git ? [{ id: 'git', instanceId: 'git', available: true, workingDir: '/git' }] : [] }),
    readP4Status: async () => ({ mekaWorkspaceDirectory: '/p4', openedFiles: [{ path: '/p4/p4.ts', change: 41 }],
      changelists: [{ id: 41, description: 'GAME-7', fileCountExact: true, fileCount: 1 }] }),
    readGitSubmitFacts: async () => ({
      status: { policy: { allowedTypes: ['fix'], targetBranch: 'main' }, capabilities: { submoduleSubmit: true },
        submodules: [{ path: 'child', initialized: true, dirty: !workspaceFlags.childClean,
          headCommit: workspaceFlags.childHeadSha, gitlinkCommit: workspaceFlags.parentGitlinkSha }] },
      root: { mekaExactScope: '.', commitSha: mekaParentSha, mekaTotal: workspaceFlags.waiting ? 2 : 1,
        changes: [{ path: 'main.ts' }, ...(workspaceFlags.waiting ? [{ path: 'child', submodule: {} }] : [])] },
      submodules: [{ path: 'child', reply: { mekaExactScope: 'child', mekaTotal: workspaceFlags.childClean ? 0 : 1,
        commitSha: workspaceFlags.childHeadSha, mekaParentCommitSha: mekaParentSha,
        changes: workspaceFlags.childClean ? [] : [{ path: 'child.ts' }] } }],
    }),
    executeP4Submit: vi.fn(), executeGitSubmit: vi.fn(),
  };
  let liveScope: MekaPsbSubmitScope = mekaScope;
  const order: string[] = [];
  const psb: MekaSubmitEngineDeps['psb'] = {
    captureScope: () => liveScope,
    getCapabilities: vi.fn<MekaSubmitEngineDeps['psb']['getCapabilities']>(async () => ({ ok: true, data: mekaCapabilities })),
    listProgramReviewers: vi.fn<MekaSubmitEngineDeps['psb']['listProgramReviewers']>(async () => ({ ok: true, data: { items: [mekaProgram] } })),
    searchJiraIssues: vi.fn<MekaSubmitEngineDeps['psb']['searchJiraIssues']>(async () => ({ ok: false, code: 'not_found', outcomeKnown: true })),
    getSubmission: vi.fn<MekaSubmitEngineDeps['psb']['getSubmission']>(async () => ({ ok: true, data: mekaRegistry() })),
    ensureSubmission: vi.fn<MekaSubmitEngineDeps['psb']['ensureSubmission']>(async () =>
      ({ ok: true, data: { submission: mekaRegistry(), nextAction: mekaRegistry().nextAction } })),
    registerArtifact: vi.fn<MekaSubmitEngineDeps['psb']['registerArtifact']>(async (_key, input) => ({
      ok: true, data: { submission: mekaRegistry(), nextAction: mekaRegistry().nextAction, artifact: mekaArtifact(input) },
    })),
    refreshSubmission: vi.fn<MekaSubmitEngineDeps['psb']['refreshSubmission']>(async () => ({ ok: true, data: mekaRegistry() })),
  };
  const deps: MekaSubmitEngineDeps = {
    context: () => {
      const db = liveDb;
      const owner = liveScope;
      return { store: db.store, dbIdentity: db.raw, retainExecutionDb, hasSession: async id => id === 'session',
        isCurrent: () => db === liveDb && owner === liveScope };
    },
    psb, workspace, now: () => 1000, resolveMekaP4RepoKey: async () => 'p4:game',
    executeMekaP4: vi.fn(async () => {
      order.push('p4');
      return { ok: true, result: { reviewId: 17, reviewUrl: 'https://p4.test/reviews/17', changeList: 41 } };
    }),
    executeMekaGit: vi.fn(async (_project, input) => {
      order.push(input.submodulePath ?? 'main');
      return { ok: true, output: { status: 'submitted', pushed: true, branch: mekaBranch, commitSha: mekaSha,
        mergeRequest: { created: true, url: 'https://git.test/team/' + (input.submodulePath ?? 'main') + '/-/merge_requests/9' } } };
    }),
  };
  const engine = createMekaSubmitEngine(deps);
  return { engine, raw, store, deps, psb, order, workspaceFlags, retainExecutionDb, changeIdentity: (scope?: Partial<MekaPsbSubmitScope>) => {
    liveScope = { ...mekaScope, ownerGeneration: 2, ...scope };
  }, switchProfile() {
    liveDb = mekaTestDb();
    liveScope = { ...mekaScope, dataOwnerId: 'other-owner', ownerGeneration: 2 };
    return liveDb;
  }, async open() {
    const opened = await engine.openRun('session', { jiraKey: 'GAME-7', touchedFiles: ['p4.ts', 'child/child.ts', 'main.ts', 'child'],
      reviewersHint: [mekaProgram.email] });
    if (!opened.ok) throw new Error(opened.failure.code);
    expect(opened.run.status).toBe('collecting');
    await engine.waitForMekaSubmitCollection(opened.run.runId);
    const current = await engine.getRun(opened.run.runId, 'session');
    if (!current) throw new Error('Missing test run');
    return current;
  } };
}

describe('Meka submission engine', () => {
  it('persists and registers P4, the Git child and the parent in order under a single confirmation', async () => {
    const h = mekaHarness();
    const events: string[] = [];
    h.engine.subscribe(event => events.push(event.type));
    const run = await h.open();
    expect(run).toMatchObject({ status: 'ready', canConfirm: true });
    const attempts = await Promise.all([
      h.engine.confirmAndExecute(run.runId, run.revision, 'session'),
      h.engine.confirmAndExecute(run.runId, run.revision, 'session'),
    ]);
    expect(attempts).toContainEqual(expect.objectContaining({ ok: true, run: expect.objectContaining({ status: 'completed' }) }));
    expect(h.order).toEqual(['p4', 'child', 'main']);
    const receipts = await h.engine.listReceiptsForSession('session');
    expect(receipts[0].receipt).toMatchObject({ status: 'completed', targets: [
      { reviewId: 17, registrationStatus: 'registered' },
      { mergeRequestUrl: 'https://git.test/team/child/-/merge_requests/9' },
      { mergeRequestUrl: 'https://git.test/team/main/-/merge_requests/9' },
    ] });
    expect(events).toContain('log');
    const batchScope = vi.mocked(h.psb.ensureSubmission).mock.calls[0][2];
    expect(batchScope).toEqual(mekaScope);
    expect(Object.isFrozen(batchScope)).toBe(true);
    for (const [, , scope] of vi.mocked(h.psb.ensureSubmission).mock.calls) expect(scope).toBe(batchScope);
    for (const [, , , scope] of vi.mocked(h.psb.registerArtifact).mock.calls) expect(scope).toBe(batchScope);
  });

  it('requires an exact merged child MR and synchronized gitlink before submitting the parent', async () => {
    const h = mekaHarness();
    h.workspaceFlags.waiting = true;
    const run = await h.open();
    const waiting = await h.engine.confirmAndExecute(run.runId, run.revision);
    expect(h.order).toEqual(['p4', 'child']);
    if (!waiting.ok) throw new Error(waiting.failure.code);
    expect(waiting.run.status).toBe('waiting_dependency');
    const child = mekaArtifact(vi.mocked(h.psb.registerArtifact).mock.calls[1][1]);
    vi.mocked(h.psb.getSubmission).mockResolvedValueOnce({ ok: true, data: mekaRegistry({ artifacts: [child] }) });
    const pending = await h.engine.updateDraft({ runId: run.runId, revision: waiting.run.revision,
      action: { type: 'recheck_dependency' } });
    if (!pending.ok) throw new Error(pending.failure.code);
    expect(pending.run).toMatchObject({ status: 'waiting_dependency', targets: expect.arrayContaining([
      expect.objectContaining({ status: 'waiting', waitingDependency: expect.objectContaining({ submodulePath: 'child' }) }),
    ]) });
    expect(h.order).toEqual(['p4', 'child']);
    vi.mocked(h.psb.getSubmission).mockResolvedValue({ ok: true, data: mekaRegistry({ artifacts: [{ ...child, state: 'merged' }] }) });
    const unsynced = await h.engine.updateDraft({ runId: run.runId, revision: pending.run.revision,
      action: { type: 'recheck_dependency' } });
    if (!unsynced.ok) throw new Error(unsynced.failure.code);
    expect(unsynced.run).toMatchObject({ status: 'waiting_dependency', targets: expect.arrayContaining([
      expect.objectContaining({ status: 'waiting', waitingReason: expect.stringContaining('同步父仓') }),
    ]) });
    expect(h.order).toEqual(['p4', 'child']);
    h.workspaceFlags.waiting = false;
    h.workspaceFlags.childClean = true;
    h.workspaceFlags.childHeadSha = mekaSha;
    h.workspaceFlags.parentGitlinkSha = mekaSha;
    const merged = { ...child, state: 'merged' };
    let revision = unsynced.run.revision;
    for (const registry of [
      mekaRegistry({ artifacts: [child] }),
      mekaRegistry({ stale: true, artifacts: [merged] }),
      mekaRegistry({ artifacts: [{ ...merged, lastError: 'timeout' }] }),
      mekaRegistry({ artifacts: [{ ...merged, providerStateKnown: false }] }),
      mekaRegistry({ artifacts: [{ ...merged, externalId: 'gitlab:git.test/team/child!10' }] }),
    ]) {
      vi.mocked(h.psb.getSubmission).mockResolvedValueOnce({ ok: true, data: registry });
      const blocked = await h.engine.updateDraft({ runId: run.runId, revision, action: { type: 'recheck_dependency' } });
      if (!blocked.ok) throw new Error(blocked.failure.code);
      expect(blocked.run).toMatchObject({ status: 'waiting_dependency', targets: expect.arrayContaining([
        expect.objectContaining({ status: 'waiting', waitingReason: expect.stringContaining('合并') }),
      ]) });
      expect(h.order).toEqual(['p4', 'child']);
      expect(vi.mocked(h.psb.getSubmission).mock.lastCall).toEqual(['GAME-7', undefined, mekaScope]);
      revision = blocked.run.revision;
    }
    const completed = await h.engine.updateDraft({ runId: run.runId, revision,
      action: { type: 'recheck_dependency' } });
    if (!completed.ok) throw new Error(completed.failure.code);
    expect(completed.run.status).toBe('completed');
    const parent = completed.run.targets.find(target => target.kind === 'git');
    expect(parent).toMatchObject({ status: 'completed', selectedPaths: ['main.ts'] });
    expect(parent?.waitingDependency).toBeUndefined();
    expect(h.deps.executeMekaGit).toHaveBeenLastCalledWith('project', expect.objectContaining({ paths: ['main.ts'] }), expect.any(Function));
    expect(h.order).toEqual(['p4', 'child', 'main']);
  });

  it('keeps the parent waiting when its child was skipped and produced no MR', async () => {
    const h = mekaHarness();
    h.workspaceFlags.waiting = true;
    const draft = await h.open();
    const child = draft.targets.find(target => target.kind === 'git-submodule')!;
    const skipped = await h.engine.updateDraft({ runId: draft.runId, revision: draft.revision,
      action: { type: 'skip_target', targetKey: child.targetKey, skipped: true } });
    if (!skipped.ok) throw new Error(skipped.failure.code);
    const started = await h.engine.confirmAndExecute(draft.runId, skipped.run.revision);
    if (!started.ok) throw new Error(started.failure.code);
    expect(started.run.status).toBe('waiting_dependency');

    Object.assign(h.workspaceFlags, { waiting: false, childClean: true, childHeadSha: mekaSha, parentGitlinkSha: mekaSha });
    const checked = await h.engine.updateDraft({ runId: draft.runId, revision: started.run.revision,
      action: { type: 'recheck_dependency' } });
    expect(checked).toMatchObject({ ok: true, run: { status: 'waiting_dependency', targets: expect.arrayContaining([
      expect.objectContaining({ targetKey: child.targetKey, status: 'skipped' }),
      expect.objectContaining({ kind: 'git', status: 'waiting', waitingReason: expect.stringContaining('子仓 MR') }),
    ]) } });
    expect(h.deps.executeMekaGit).not.toHaveBeenCalled();
  });

  it('keeps a clean old gitlink blocked until the parent pointer and child HEAD match the merged MR', async () => {
    const h = mekaHarness();
    h.workspaceFlags.waiting = true;
    const draft = await h.open();
    const started = await h.engine.confirmAndExecute(draft.runId, draft.revision);
    if (!started.ok) throw new Error(started.failure.code);
    const child = mekaArtifact(vi.mocked(h.psb.registerArtifact).mock.calls[1][1]);
    expect(child.headSha).toBe(mekaSha);
    vi.mocked(h.psb.getSubmission).mockResolvedValue({
      ok: true, data: mekaRegistry({ artifacts: [{ ...child, state: 'merged' }] }),
    });
    Object.assign(h.workspaceFlags, { waiting: false, childClean: true });
    let revision = started.run.revision;
    for (const [childHeadSha, parentGitlinkSha] of [
      [mekaOldChildSha, mekaOldChildSha], [mekaSha, mekaOldChildSha], [mekaSha, undefined],
    ]) {
      Object.assign(h.workspaceFlags, { childHeadSha, parentGitlinkSha });
      const checked = await h.engine.updateDraft({ runId: draft.runId, revision, action: { type: 'recheck_dependency' } });
      if (!checked.ok) throw new Error(checked.failure.code);
      expect(checked.run).toMatchObject({ status: 'waiting_dependency', targets: expect.arrayContaining([
        expect.objectContaining({ kind: 'git', status: 'waiting',
          waitingReason: '请将父仓子模块指针更新到子仓合并后的最新提交后再重试' }),
      ]) });
      expect(h.order).toEqual(['p4', 'child']);
      expect(vi.mocked(h.psb.getSubmission).mock.lastCall).toEqual(['GAME-7', undefined, mekaScope]);
      revision = checked.run.revision;
    }

    h.workspaceFlags.parentGitlinkSha = mekaSha;
    await expect(h.engine.updateDraft({ runId: draft.runId, revision, action: { type: 'recheck_dependency' } }))
      .resolves.toMatchObject({ ok: true, run: { status: 'completed' } });
    expect(h.order).toEqual(['p4', 'child', 'main']);
  });

  it('stops on the first known failure and never replays an already completed target', async () => {
    const h = mekaHarness();
    vi.mocked(h.deps.executeMekaGit).mockResolvedValueOnce({ ok: true, output: { status: 'blocked', reason: 'session-open' } });
    const run = await h.open();
    const failed = await h.engine.confirmAndExecute(run.runId, run.revision);
    expect(h.order).toEqual(['p4']);
    if (!failed.ok) throw new Error(failed.failure.code);
    expect(failed.run.status).toBe('failed_recoverable');
    await expect(h.engine.updateDraft({ runId: run.runId, revision: failed.run.revision,
      action: { type: 'retry_failed' } })).resolves.toMatchObject({ ok: true, run: { status: 'completed' } });
    expect(h.order).toEqual(['p4', 'child', 'main']);
  });

  it('registers a Git append receipt from Runtime-15 without a returned URL', async () => {
    const h = mekaHarness();
    const url = 'https://git.test/team/main/-/merge_requests/9';
    const artifact = mekaArtifact({ kind: 'gitlab_mr', provider: 'gitlab', repoKey: 'gitlab:git.test/team/main',
      externalId: 'gitlab:git.test/team/main!9', externalUrl: url, sourceBranch: mekaBranch, targetBranch: 'main', idempotencyKey: 'append' });
    vi.mocked(h.psb.getSubmission).mockResolvedValue({ ok: true, data: mekaRegistry({ artifacts: [artifact] }) });
    const readFacts = h.deps.workspace.readGitSubmitFacts;
    h.deps.workspace.readGitSubmitFacts = async (...args) => {
      const read = await readFacts(...args);
      return { ...read, status: { ...read.status as object,
        current: { branch: mekaBranch, lastSubmit: { branch: mekaBranch, mergeRequestUrl: url } } } };
    };
    const run = await h.open();
    const main = run.targets.find(target => target.kind === 'git')!;
    const chosen = await h.engine.updateDraft({ runId: run.runId, revision: run.revision,
      action: { type: 'select_review', targetKey: main.targetKey, mode: 'append', artifactId: artifact.id } });
    if (!chosen.ok) throw new Error(chosen.failure.code);
    const ready = await h.engine.updateDraft({ runId: run.runId, revision: chosen.run.revision,
      action: { type: 'skip_target', targetKey: run.targets.find(target => target.kind === 'git-submodule')!.targetKey, skipped: true } });
    if (!ready.ok) throw new Error(ready.failure.code);
    vi.mocked(h.deps.executeMekaGit).mockResolvedValueOnce({ ok: true, output: { status: 'submitted', pushed: true, branch: mekaBranch,
      shortSha: mekaSha.slice(0, 7), commitSha: mekaSha, mergeRequest: { created: false } } });
    const result = await h.engine.confirmAndExecute(run.runId, ready.run.revision);
    if (!result.ok) throw new Error(result.failure.code);
    expect(result.run.status).toBe('completed');
    expect(h.psb.registerArtifact).toHaveBeenLastCalledWith('GAME-7', expect.objectContaining({
      externalUrl: url, sourceBranch: mekaBranch, headSha: mekaSha, targetArtifactId: artifact.id, reviewSelection: 'append',
    }), undefined, mekaScope);
  });

  it('verifies P4 evidence and lets the unexecuted child run before rechecking its waiting parent', async () => {
    const h = mekaHarness();
    h.workspaceFlags.waiting = true;
    vi.mocked(h.psb.registerArtifact).mockResolvedValueOnce({ ok: false, code: 'unavailable', outcomeKnown: false });
    const run = await h.open();
    const unknown = await h.engine.confirmAndExecute(run.runId, run.revision);
    if (!unknown.ok) throw new Error(unknown.failure.code);
    expect(unknown.run).toMatchObject({ status: 'outcome_unknown', targets: [{ status: 'unknown',
      artifact: { reviewId: 17, registrationStatus: 'pending' } }, {}, {}] });
    await expect(h.engine.updateDraft({ runId: run.runId, revision: unknown.run.revision,
      action: { type: 'retry_failed' } })).resolves.toMatchObject({ ok: false });
    const registration = vi.mocked(h.psb.registerArtifact).mock.calls[0][1];
    const artifact = mekaArtifact(registration);
    let revision = unknown.run.revision;
    for (const registry of [
      mekaRegistry({ stale: true, artifacts: [artifact] }),
      mekaRegistry({ artifacts: [{ ...artifact, lastError: 'timeout' }] }),
      mekaRegistry({ artifacts: [{ ...artifact, providerStateKnown: false }] }),
      mekaRegistry({ artifacts: [artifact] }),
    ]) {
      const verified = registry.artifacts[0] === artifact && !registry.stale;
      if (verified) h.changeIdentity();
      vi.mocked(h.psb.getSubmission).mockResolvedValueOnce({ ok: true, data: registry });
      const checked = await h.engine.updateDraft({ runId: run.runId, revision, action: { type: 'verify_remote' } });
      if (!checked.ok) throw new Error(checked.failure.code);
      revision = checked.run.revision;
      expect(checked.run.targets[0].status).toBe(verified ? 'completed' : 'unknown');
      if (verified) expect(checked.run).toMatchObject({ status: 'failed_recoverable', failure: {
        code: 'EXECUTION_PARTIAL_PENDING', outcomeKnown: true, nextActions: ['retry_failed', 'cancel'],
      } });
    }
    expect(vi.mocked(h.psb.getSubmission).mock.lastCall?.[2]).toEqual({ ...mekaScope, ownerGeneration: 2 });
    expect((await h.store.getById(run.runId))?.payload.mekaScope).toEqual(mekaScope);
    expect(h.order).toEqual(['p4']);
    const retried = await h.engine.updateDraft({ runId: run.runId, revision, action: { type: 'retry_failed' } });
    expect(retried).toMatchObject({ ok: true, run: { status: 'waiting_dependency',
      targets: [{ status: 'completed', artifact: { reviewId: 17 } }, { status: 'completed' }, { status: 'waiting' }],
    } });
    expect(h.order).toEqual(['p4', 'child']);
    expect(h.deps.executeMekaP4).toHaveBeenCalledTimes(1);
  });

  it('stops before dispatching a write when reviewer validation crosses an account change', async () => {
    const h = mekaHarness();
    const run = await h.open();
    vi.mocked(h.psb.listProgramReviewers).mockImplementationOnce(async () => {
      h.changeIdentity();
      return { ok: true, data: { items: [mekaProgram] } };
    });
    await expect(h.engine.confirmAndExecute(run.runId, run.revision)).resolves.toMatchObject({
      ok: false, failure: { code: 'identity_unavailable' },
    });
    expect(h.order).toEqual([]);
    expect(h.psb.ensureSubmission).not.toHaveBeenCalled();
    expect(h.psb.registerArtifact).not.toHaveBeenCalled();
  });

  it.each([
    { dataOwnerId: 'other-owner' }, { membershipId: 'other-membership' }, { orgSlug: 'other-org' }, { origin: 'https://other.test' },
  ])('does not verify against a different persisted PSB identity (%j)', async scope => {
    const h = mekaHarness();
    vi.mocked(h.psb.registerArtifact).mockResolvedValueOnce({ ok: false, code: 'unavailable', outcomeKnown: false });
    const run = await h.open();
    const unknown = await h.engine.confirmAndExecute(run.runId, run.revision);
    if (!unknown.ok) throw new Error(unknown.failure.code);
    h.changeIdentity(scope);
    vi.mocked(h.psb.getSubmission).mockClear();
    await expect(h.engine.updateDraft({ runId: run.runId, revision: unknown.run.revision,
      action: { type: 'verify_remote' } })).resolves.toMatchObject({ ok: false, failure: { code: 'identity_unavailable' } });
    expect(h.psb.getSubmission).not.toHaveBeenCalled();
  });

  it('persists a late P4 receipt at the draft size limit only in the original profile SQLite store', async () => {
    const h = mekaHarness();
    const run = await h.open();
    const original = await h.store.getById(run.runId);
    if (!original) throw new Error('Missing persisted run');
    const payload = { ...original.payload, revision: run.revision + 1 };
    const unselected = Array.from({ length: 1000 }, (_, index) => {
      const path = `unselected/${index}/${'未'.repeat(675)}.ts`;
      return { path, action: 'edit' };
    });
    const parent = payload.targets[2];
    payload.targets = [...payload.targets.slice(0, 2), { ...parent, files: [...parent.files, ...unselected] }];
    payload.analysis = { headline: 'Analysis', note: '', hints: [] };
    // SQLite's json_set encodes the bound JS timestamp as 1000.0.
    payload.analysis.note = 'x'.repeat(4_128_166 - Buffer.byteLength(JSON.stringify(payload)));
    const stored = await h.store.updateRunCas(run.runId, run.revision, { payload, updatedAt: 1000 });
    if (!stored.ok) throw new Error('Near-limit draft was not accepted by the Store');
    const rawPayload = h.raw.prepare('SELECT length(cast(payload_json as blob)) AS bytes FROM meka_submit_runs WHERE id = ?')
      .get(run.runId);
    expect(rawPayload).toEqual({ bytes: 4_128_168 });
    const events = vi.fn();
    h.engine.subscribe(events);
    let newProfile: ReturnType<typeof mekaTestDb> | undefined;
    vi.mocked(h.deps.executeMekaP4).mockImplementationOnce(async () => {
      expect(h.retainExecutionDb).toHaveBeenCalledTimes(1);
      newProfile = h.switchProfile();
      events.mockClear();
      return { ok: true, result: { reviewId: 17, changeList: 41, reviewUrl: 'https://p4.test/reviews/17' } };
    });
    await expect(h.engine.confirmAndExecute(run.runId, stored.run.revision)).resolves.toMatchObject({
      ok: false, failure: { code: 'identity_unavailable' },
    });
    expect(await h.store.getById(run.runId)).toMatchObject({ status: 'outcome_unknown', payload: {
      status: 'outcome_unknown', mekaScope, targets: [{ status: 'unknown', artifact: { reviewId: 17, changeList: 41 } }, {}, {}],
      mekaEvidence: { 'p4:41': { input: { reviewId: 17, externalId: '17' } } },
      receipt: { status: 'partial', targets: [{ reviewId: 17 }, {}, {}] },
      failure: { code: 'identity_unavailable', outcomeKnown: false },
    } });
    expect(await newProfile?.store.getById(run.runId)).toBeNull();
    expect(await h.engine.getRun(run.runId)).toBeNull();
    expect(events).not.toHaveBeenCalled();
    expect(h.retainExecutionDb.mock.results[0].value).toHaveBeenCalledTimes(1);
    expect(h.psb.ensureSubmission).not.toHaveBeenCalled();
    expect(h.psb.registerArtifact).not.toHaveBeenCalled();
    expect(h.deps.executeMekaGit).not.toHaveBeenCalled();
  });

  it('hands the run to the agent without granting execution and requires a user confirmation after resume', async () => {
    const h = mekaHarness();
    const run = await h.open();
    const handoff = await h.engine.requestAgentAssist(run.runId, run.revision, 'session');
    if (!handoff.ok) throw new Error(handoff.failure.code);
    expect(handoff.run.status).toBe('agent_assist');
    await expect(h.engine.confirmAndExecute(run.runId, handoff.run.revision)).resolves.toMatchObject({ ok: false });
    await expect(h.engine.applyAgentAssist('session', { runId: run.runId, revision: handoff.run.revision,
      summary: 'New summary', suggestedFilesByTarget: { 'p4:41': ['invented.ts'] }, resumeToUser: true }))
      .resolves.toMatchObject({ ok: true, run: { status: 'ready', summary: 'New summary', targets: [{ selectedPaths: ['p4.ts'] }, {}, {}] } });
    expect(h.order).toEqual([]);
  });

  it('recovers a persisted executing row after restart and cancellation releases its active slot', async () => {
    const h = mekaHarness();
    const draft = await h.open();
    const stored = await h.store.getById(draft.runId);
    if (!stored) throw new Error('Missing persisted run');
    const artifact = { reviewId: 17, artifactUrl: 'https://p4.test/reviews/17', registrationStatus: 'registered' as const };
    const first = stored.payload.targets[0];
    const receipt = { status: 'partial', jiraKey: 'GAME-7',
      targets: [{ targetKey: first.targetKey, label: first.label, status: 'completed', ...artifact }] };
    const legacy = { ...stored.payload, status: 'executing', mekaScope, receipt,
      targets: [{ ...first, status: 'completed', artifact }, ...stored.payload.targets.slice(1)], padding: '' };
    legacy.padding = 'x'.repeat(4_180_000 - Buffer.byteLength(JSON.stringify(legacy)));
    const payload = JSON.stringify(legacy);
    expect(Buffer.byteLength(payload)).toBe(4_180_000);
    h.raw.prepare("UPDATE meka_submit_runs SET status = 'executing', payload_json = ? WHERE id = ?").run(payload, draft.runId);
    const restarted = createMekaSubmitEngine(h.deps);
    await expect(restarted.recoverInterruptedExecutions()).resolves.toMatchObject({ recoveredCount: 1 });
    const unknown = await restarted.getRun(draft.runId);
    expect(unknown?.status).toBe('outcome_unknown');
    if (!unknown) throw new Error('Missing recovered run');
    await expect(restarted.updateDraft({ runId: draft.runId, revision: unknown.revision, action: { type: 'cancel' } }))
      .resolves.toMatchObject({ ok: true, run: { status: 'cancelled', receipt,
        targets: [expect.objectContaining({ status: 'completed', artifact }), ...stored.payload.targets.slice(1)] } });
    expect(await restarted.getActiveRunForSession('session')).toBeNull();
    expect(h.order).toEqual([]);
  });

  it('starts collecting without false missingItems and resumes orphaned collecting runs on snapshot read', async () => {
    const h = mekaHarness();
    const opened = await h.engine.openRun('session', { ticketHint: 'GAME-7', reviewersHint: [mekaProgram.email] });
    if (!opened.ok) throw new Error(opened.failure.code);
    expect(opened.run.status).toBe('collecting');
    expect(opened.run.missingItems).toEqual([]);
    await h.engine.waitForMekaSubmitCollection(opened.run.runId);

    // Simulate restart leaving a persisted collecting row with no active in-memory job.
    const stored = await h.store.getById(opened.run.runId);
    if (!stored) throw new Error('Missing persisted run');
    const collectingPayload = JSON.stringify({ ...stored.payload, status: 'collecting', missingItems: [] });
    h.raw.prepare("UPDATE meka_submit_runs SET status = 'collecting', payload_json = ? WHERE id = ?").run(collectingPayload, opened.run.runId);
    const restarted = createMekaSubmitEngine(h.deps);
    const snap = await restarted.getSessionSnapshot('session');
    if (!snap.ok || !snap.run) throw new Error('Missing snapshot');
    expect(snap.run.status).toBe('collecting');
    await restarted.waitForMekaSubmitCollection(snap.run.runId);
    const settled = await restarted.getRun(opened.run.runId);
    expect(settled?.status).toBe('ready');
  });

  it('allows refresh, editing, and agent assist recovery after a clean pre-write failure and lets users reclaim control from agent_assist', async () => {
    const h = mekaHarness();
    vi.mocked(h.deps.executeMekaP4).mockResolvedValueOnce({
      ok: false, errorCode: 'APPROVED_SCOPE_CHANGED', message: 'P4 文件已变化', outcomeKnown: true,
    });
    const run = await h.open();
    const failed = await h.engine.confirmAndExecute(run.runId, run.revision);
    if (!failed.ok) throw new Error(failed.failure.code);
    expect(failed.run.status).toBe('failed_recoverable');
    expect(failed.run.failure?.nextActions).toEqual([
      'retry_failed', 'refresh_facts', 'set_drilldown', 'request_agent_assist', 'cancel',
    ]);

    // User can refresh workspace facts directly from failed_recoverable without cancelling.
    const refreshed = await h.engine.updateDraft({ runId: run.runId, revision: failed.run.revision, action: { type: 'refresh_facts' } });
    if (!refreshed.ok) throw new Error(refreshed.failure.code);
    expect(refreshed.run.status).toBe('ready');
    expect(refreshed.run.failure).toBeNull();

    // User can reclaim control from agent_assist even if the agent never calls meka_submit_update.
    const assist = await h.engine.requestAgentAssist(run.runId, refreshed.run.revision, 'session');
    if (!assist.ok) throw new Error(assist.failure.code);
    expect(assist.run.status).toBe('agent_assist');
    const reclaimed = await h.engine.updateDraft({
      runId: run.runId, revision: assist.run.revision, action: { type: 'set_drilldown', drilldown: 'none' },
    });
    if (!reclaimed.ok) throw new Error(reclaimed.failure.code);
    expect(reclaimed.run.status).toBe('ready');
    expect(reclaimed.run.canConfirm).toBe(true);
  });
});
