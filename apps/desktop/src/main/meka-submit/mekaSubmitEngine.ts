import { randomUUID } from 'node:crypto';
import {
  isMekaHostSubmitRelativePath, isMekaJiraKey, type MekaHostSubmitActionInput, type MekaHostSubmitArtifact,
  type MekaHostSubmitFailure, type MekaHostSubmitLogPayload, type MekaHostSubmitRunView, type MekaHostSubmitTarget,
  type MekaHostSubmitUiAction, type MekaHostSubmitUpdatedPayload, type MekaSubmitOpenResult, type MekaSubmitUpdateInput,
} from '../../shared/mekaHostSubmit.js';
import type {
  MekaPsbRegisterArtifactInput, MekaPsbSubmission, MekaPsbSubmitClient, MekaPsbSubmitScope,
} from '../meka-psb/mekaPsbSubmitClient.js';
import {
  collectMekaSubmitWorkspaceFacts, detectMekaGitlinkWaitingTargets, normalizeMekaExecutorOutcome, orderMekaExecutionBatch,
  type MekaGitSubmitInput, type MekaGitSubmitRead, type MekaP4SubmitInput,
  type MekaSubmitTarget, type MekaSubmitWorkspaceFacts, type MekaSubmitWorkspacePorts,
} from './mekaSubmitAdapters.js';
import {
  buildMekaSubmitPrefill, mekaSubmitGitArtifactIdentity, mekaSubmitGitTypes, mekaSubmitReadiness, mekaSubmitReviewers, mekaSubmitTicketKeys,
  type MekaSubmitPrefillHints, type MekaSubmitPrefillInput,
} from './mekaSubmitPrefill.js';
import type { createMekaSubmitStore, MekaSubmitStoredRun } from './mekaSubmitStore.js';

interface MekaSubmitEvidence {
  input: MekaPsbRegisterArtifactInput;
  startedAt: number;
}

export interface MekaSubmitPayload extends MekaHostSubmitRunView {
  mekaPlan?: MekaSubmitTarget[];
  mekaHints?: MekaSubmitPrefillHints;
  mekaScope?: MekaPsbSubmitScope;
  mekaEvidence?: Record<string, MekaSubmitEvidence>;
  mekaGitTypes?: Record<string, string[]>;
}

export interface MekaSubmitEngineContext {
  store: ReturnType<typeof createMekaSubmitStore<MekaSubmitPayload>>;
  dbIdentity: object;
  retainExecutionDb(): () => void;
  isCurrent(): boolean;
  hasSession(sessionId: string): Promise<boolean>;
}

export interface MekaSubmitEngineDeps {
  context(): MekaSubmitEngineContext | null;
  workspace: MekaSubmitWorkspacePorts;
  psb: Pick<MekaPsbSubmitClient, 'captureScope' | 'getCapabilities' | 'listProgramReviewers' | 'getSubmission'
    | 'searchJiraIssues' | 'ensureSubmission' | 'registerArtifact' | 'refreshSubmission'>;
  executeMekaP4(sessionId: string, directory: string, input: MekaP4SubmitInput, isCurrent: () => boolean): Promise<unknown>;
  executeMekaGit(projectId: string, input: MekaGitSubmitInput, isCurrent: () => boolean): Promise<unknown>;
  resolveMekaP4RepoKey?(sessionId: string): Promise<string | undefined>;
  requestMekaAgentAssist?(run: MekaHostSubmitRunView): Promise<void>;
  warnMekaRecovery?(unrecoverableRunIds: readonly string[]): void;
  now?: () => number;
}

type MekaStored = MekaSubmitStoredRun<MekaSubmitPayload>;
type MekaSubmitEvent =
  | { type: 'updated'; payload: MekaHostSubmitUpdatedPayload }
  | { type: 'log'; payload: MekaHostSubmitLogPayload };

function mekaFailure(
  code: string, message: string, outcomeKnown = true, targetKey?: string, allowEdit = false,
): MekaHostSubmitFailure {
  return { code, message, outcomeKnown, targetKey, recoverable: outcomeKnown,
    nextActions: !outcomeKnown ? ['verify_remote', 'cancel']
      : allowEdit ? ['retry_failed', 'refresh_facts', 'set_drilldown', 'request_agent_assist', 'cancel']
      : ['retry_failed', 'cancel'] };
}
const mekaRejected = (code: string, message: string) => ({ ok: false as const, failure: mekaFailure(code, message) });
const mekaIdentity = () => mekaRejected('identity_unavailable', '提交账号或会话已变化，请返回原账号后继续');
const mekaConflict = () => mekaRejected('revision_conflict', '提交状态已变化，请刷新后重试');
const mekaEditable = (status: MekaHostSubmitRunView['status']) => status === 'ready' || status === 'needs_input';
const mekaTerminal = (status: MekaHostSubmitRunView['status']) => status === 'completed' || status === 'cancelled';
const mekaHasIrreversibleTarget = (targets: readonly MekaHostSubmitTarget[], ignoreTargetKey?: string) =>
  targets.some(item => item.targetKey !== ignoreTargetKey &&
    (item.status === 'completed' || item.status === 'unknown' || item.status === 'executing'));

function mekaView(row: MekaStored): MekaHostSubmitRunView {
  const { mekaPlan: _plan, mekaHints: _hints, mekaScope: _scope, mekaEvidence: _evidence, mekaGitTypes: _types, ...visible } = row.payload;
  const saved: Partial<MekaHostSubmitRunView> = visible;
  return {
    ticket: row.jiraKey ? { key: row.jiraKey, title: row.jiraKey, source: 'saved' } : null,
    drilldown: 'none', ticketCandidates: [], targets: [], reviewers: [], reviewerCandidates: [], gitType: null,
    gitAllowedTypes: [], brief: '', summary: '', analysis: null, missingItems: [], executionLogs: [], failure: null, receipt: null,
    ...saved, runId: row.id, sessionId: row.sessionId, createdAt: row.createdAt, updatedAt: row.updatedAt,
    revision: row.revision, status: row.status, canConfirm: row.status === 'ready' && visible.canConfirm === true,
  };
}

function mekaSamePsbIdentity(a: MekaPsbSubmitScope | null | undefined, b: MekaPsbSubmitScope | null | undefined) {
  return !!a && !!b && a.dataOwnerId === b.dataOwnerId &&
    a.membershipId === b.membershipId && a.orgSlug === b.orgSlug && a.origin === b.origin;
}

function mekaScopeMatches(a: MekaPsbSubmitScope | null | undefined, b: MekaPsbSubmitScope | null | undefined) {
  return mekaSamePsbIdentity(a, b) && a?.ownerGeneration === b?.ownerGeneration;
}

function mekaRebindScope(saved: MekaPsbSubmitScope | undefined, live: MekaPsbSubmitScope | null) {
  // The persisted identity authorizes this recovery. The live generation
  // fences the new request against a switch while the PSB client is awaiting I/O.
  if (saved && live && mekaSamePsbIdentity(saved, live)) {
    return Object.freeze({ ...saved, ownerGeneration: live.ownerGeneration });
  }
}

function mekaRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function mekaGitReadData(value: unknown, route: 'git.submit.status' | 'git.preview') {
  const reply = mekaRecord(value);
  if (!reply || reply.ok === false || (reply.route !== undefined && reply.route !== route)) return;
  return mekaRecord(reply.output ?? reply.result ?? reply);
}

function mekaGitCommitSha(value: unknown) {
  return typeof value === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(value)
    ? value.toLowerCase() : undefined;
}

function mekaReceipt(run: MekaSubmitPayload, terminal: 'completed' | 'partial', reserve = false) {
  const targets = run.targets.filter(target => target.artifact || !target.skipped && target.selectedPaths?.length)
    .map(target => ({ targetKey: target.targetKey, label: target.label,
      status: target.artifact && (target.artifact.reviewId || mekaSubmitGitArtifactIdentity(target.artifact.mergeRequestUrl))
        ? 'completed' as const : target.status,
      failure: target.failure, ...target.artifact }));
  if (!run.ticket || (!reserve && !targets.some(target => target.status === 'completed'))) return run.receipt;
  return { ...run.receipt, status: terminal, summary: run.summary, jiraKey: run.ticket.key, jiraLabel: run.ticket.title,
    reviewers: run.reviewers, targets };
}

function mekaTrimExecutionHistory(payload: MekaSubmitPayload): MekaSubmitPayload {
  return {
    ...payload, executionLogs: payload.executionLogs.slice(-1), ticketCandidates: [],
    reviewerCandidates: [], mekaHints: undefined,
  };
}

function mekaCompactExecutionFiles(payload: MekaSubmitPayload): MekaSubmitPayload {
  const selections = new Map(payload.targets.map(target => [target.targetKey, new Set(target.selectedPaths)]));
  return {
    ...payload,
    analysis: null,
    targets: payload.targets.map(target => ({
      ...target,
      files: (target.files ?? []).filter(file => selections.get(target.targetKey)?.has(file.path))
        .map(({ path, action, changelist }) => ({ path, action, changelist })),
    })),
    // A retry still needs the confirmed executor path, rename and gitlink
    // facts. Retain them for every selected file and keep all target metadata.
    mekaPlan: payload.mekaPlan?.map(target => ({
      ...target, files: target.files.filter(file => selections.get(target.id)?.has(file.relativePath)),
    })),
  };
}

// Match the Store's ordinary 4 MiB minus 64 KiB write ceiling. Reserve room
// for one normalized VCS result (including the bounded URL copies in the
// artifact, registration evidence and receipt) before dispatching each write.
const mekaExecutionWriteLimit = 4 * 1024 * 1024 - 64 * 1024;
const mekaExecutionResultReserve = 64 * 1024;

function mekaCanRecordExecutionResult(payload: MekaSubmitPayload) {
  const compact = mekaCompactExecutionFiles(mekaTrimExecutionHistory(payload));
  const receipt = mekaReceipt(compact, 'partial', true);
  return Buffer.byteLength(JSON.stringify({ ...compact, receipt })) <= mekaExecutionWriteLimit - mekaExecutionResultReserve;
}

function mekaApplySelection(run: MekaSubmitPayload): MekaSubmitTarget[] {
  const selected = new Map(run.targets.map(target => [target.targetKey, target]));
  return detectMekaGitlinkWaitingTargets((run.mekaPlan ?? []).map(target => {
    const draft = selected.get(target.id);
    const paths = new Set(draft?.selectedPaths ?? []);
    return { ...target, skipped: draft?.skipped ? true : undefined, completed: draft?.status === 'completed' ? true : undefined,
      files: target.files.map(file => ({ ...file, selected: paths.has(file.relativePath) })) };
  }));
}

function mekaChangeScope(target: MekaHostSubmitTarget, paths: string[], plan: MekaSubmitTarget | undefined) {
  const valid = new Set(target.files.map(file => file.path));
  const selected = new Set(paths);
  if (target.skipped || selected.size !== paths.length || paths.length > 128 ||
      paths.some(path => !isMekaHostSubmitRelativePath(path) || !valid.has(path)) ||
      plan?.files.some(file => file.previousPath && selected.has(file.relativePath) !== selected.has(file.previousPath)) ||
      (typeof target.changelist === 'number' && paths.length > 0 && paths.length !== valid.size)) return null;
  return { ...target, selectedPaths: paths, status: paths.length ? 'ready' as const : 'pending' as const };
}

function mekaObservedSince(stamp: number | null, startedAt: number) {
  return typeof stamp === 'number' && stamp > 0 &&
    (stamp < 10_000_000_000 && startedAt >= 10_000_000_000
      ? stamp >= Math.floor(startedAt / 1000) : stamp >= startedAt);
}

function mekaVerifyEvidence(submission: MekaPsbSubmission, evidence: MekaSubmitEvidence, requireMerged = false) {
  const { input, startedAt } = evidence;
  if (submission.stale || submission.jira.error || !mekaObservedSince(submission.jira.observedAt, startedAt)) return false;
  return submission.artifacts.some(item => item.provider === input.provider && item.repoKey === input.repoKey &&
    item.externalId === input.externalId && (!input.targetArtifactId || item.id === input.targetArtifactId) &&
    (requireMerged ? item.state === 'merged' && item.providerStateKnown !== false : item.providerStateKnown === true) &&
    !item.lastError && mekaObservedSince(item.lastObservedAt, startedAt) &&
    (input.provider === 'p4'
      ? item.reviewId === input.reviewId && (input.changeList === undefined || item.changeList === input.changeList)
      : !!input.headSha && item.headSha === input.headSha && item.sourceBranch === input.sourceBranch));
}

function mekaRecheckParent(
  parent: MekaSubmitTarget, facts: MekaSubmitWorkspaceFacts, run: MekaSubmitPayload, submission?: MekaPsbSubmission,
  read?: MekaGitSubmitRead,
): MekaSubmitTarget {
  if (parent.kind !== 'git' || !parent.waiting) return parent;
  const dependencies = parent.waitingOnSubmodules ?? [];
  const git = facts.git.find(item => item.instanceId === parent.instanceId && item.projectId === parent.projectId);
  const root = git?.repositories.find(repo => repo.submodulePath === undefined);
  if (!git || !root?.available || !dependencies.length) return parent;
  const freshPaths = new Set(root.files.flatMap(file => file.previousPath ? [file.relativePath, file.previousPath] : [file.relativePath]));
  const awaitMerge = () => ({ ...parent, waitingReason: '尚未核实对应子仓 MR 已合并，请稍后复核' });
  const mergedHeads = new Map<string, string>();
  for (const scope of dependencies) {
    const child = run.mekaPlan?.find(item => item.kind === 'git-submodule' && item.projectId === parent.projectId &&
      item.instanceId === parent.instanceId && item.submodulePath === scope);
    const target = child && run.targets.find(item => item.targetKey === child.id);
    if (target?.status !== 'completed' || target.skipped) return awaitMerge();
    const mr = mekaSubmitGitArtifactIdentity(target.artifact?.mergeRequestUrl);
    const evidence = run.mekaEvidence?.[target.targetKey];
    const head = mekaGitCommitSha(evidence?.input.headSha);
    if (!mr || !head || evidence?.input.provider !== 'gitlab' || mr.repoKey !== evidence.input.repoKey ||
        mr.externalId !== evidence.input.externalId || !submission || submission.jiraKey !== run.ticket?.key ||
        !mekaVerifyEvidence(submission, evidence, true)) return awaitMerge();
    mergedHeads.set(scope, head);
  }
  const clean = dependencies.every(scope => git.registeredSubmodules.includes(scope) &&
    git.repositories.some(repo => repo.submodulePath === scope && repo.available && repo.files.length === 0) &&
    !freshPaths.has(scope));
  if (!clean) return { ...parent, waitingReason: '请先同步父仓的子仓指针并清理子仓工作区，再复核剩余改动' };
  const status = mekaGitReadData(read?.status, 'git.submit.status');
  const submodules = Array.isArray(status?.submodules) ? status.submodules.map(mekaRecord) : [];
  for (const [scope, head] of mergedHeads) {
    const submodule = submodules.find(item => item?.path === scope);
    const preview = mekaGitReadData(read?.submodules.find(item => item.path === scope)?.reply, 'git.preview');
    // The root inventory can omit a gitlink when both checkouts were reset.
    // Require the committed parent pointer and the live child HEAD to agree
    // with the independently verified MR SHA.
    if (submodule?.initialized !== true || submodule.dirty !== false || mekaGitCommitSha(submodule.gitlinkCommit) !== head ||
        mekaGitCommitSha(submodule.headCommit) !== head || mekaGitCommitSha(preview?.commitSha) !== head) {
      return { ...parent, waitingReason: '请将父仓子模块指针更新到子仓合并后的最新提交后再重试' };
    }
  }
  const selected = new Set(run.targets.find(target => target.targetKey === parent.id)?.selectedPaths);
  // Only remove dependency paths proven absent in the fresh exact inventory.
  for (const scope of dependencies) selected.delete(scope);
  if ([...selected].some(file => !freshPaths.has(file)) ||
      root.files.some(file => file.previousPath && selected.has(file.relativePath) !== selected.has(file.previousPath))) {
    return { ...parent, waitingReason: '父仓的已确认文件范围已变化，请核对工作区改动' };
  }
  const { waiting: _waiting, waitingOnSubmodules: _scopes, waitingReason: _reason, ...ready } = parent;
  const refreshed: MekaSubmitTarget = { ...ready, registeredSubmodules: git.registeredSubmodules,
    files: root.files.map(file => ({ ...file, selected: selected.has(file.relativePath) })),
    ...(!selected.size ? { skipped: true as const, skipReason: '子仓指针已同步，父仓没有剩余选中文件' } : {}) };
  return detectMekaGitlinkWaitingTargets([refreshed])[0];
}

export function createMekaSubmitEngine(deps: MekaSubmitEngineDeps) {
  const now = deps.now ?? Date.now;
  const listeners = new Set<(event: MekaSubmitEvent) => void>();
  const jobs = new Map<string, Promise<unknown>>();
  const mekaDbLocks = new WeakMap<object, Set<string>>();
  const mekaLocks = (context: MekaSubmitEngineContext) => {
    let locks = mekaDbLocks.get(context.dbIdentity);
    if (!locks) mekaDbLocks.set(context.dbIdentity, locks = new Set());
    return locks;
  };
  const emit = (context: MekaSubmitEngineContext, event: MekaSubmitEvent) => {
    if (!context.isCurrent()) return;
    for (const listener of listeners) {
      try { listener(event); } catch { /* delivery must not interrupt the committed run */ }
    }
  };
  const publish = (context: MekaSubmitEngineContext, row: MekaStored) =>
    emit(context, { type: 'updated', payload: { run: mekaView(row) } });

  async function mekaSave(context: MekaSubmitEngineContext, row: MekaStored, patch: Partial<MekaSubmitPayload>,
    line?: { level: 'info' | 'error' | 'warn'; text: string; targetKey?: string }, persistExecution = false,
  ): Promise<MekaStored | null> {
    if (!persistExecution && !context.isCurrent()) return null;
    const time = now();
    const payload = { ...mekaView(row), mekaPlan: row.payload.mekaPlan, mekaScope: row.payload.mekaScope,
      mekaEvidence: row.payload.mekaEvidence, mekaHints: row.payload.mekaHints, mekaGitTypes: row.payload.mekaGitTypes, ...patch,
      updatedAt: time, revision: row.revision + 1 };
    const log = line ? { at: time, ...line } : undefined;
    if (log) payload.executionLogs = [...payload.executionLogs.slice(-99), log];
    const preserveEvidence = persistExecution || row.status === 'outcome_unknown' || mekaTerminal(payload.status);
    if (preserveEvidence || payload.status === 'outcome_unknown') {
      payload.receipt = mekaReceipt(payload, payload.status === 'completed' ? 'completed' : 'partial');
    }
    const save = (candidate: MekaSubmitPayload) => context.store.updateRunCas(row.id, row.revision, {
      payload: candidate, status: payload.status, updatedAt: time, jiraKey: payload.ticket?.key ?? row.jiraKey,
      ...(mekaTerminal(payload.status) ? { completedAt: time } : {}),
    });
    const saveWithinLimit = async (candidate: MekaSubmitPayload) => {
      try {
        const result = await save(candidate);
        return !result.ok && 'reason' in result && result.reason === 'payload_too_large' ? undefined : result;
      } catch (error) {
        if (error instanceof RangeError && error.message.startsWith('Meka Submit payload exceeds ')) return undefined;
        throw error;
      }
    };
    let result = preserveEvidence ? await saveWithinLimit(payload) : await save(payload);
    if (!result && (persistExecution || context.isCurrent())) {
      // A rejected size check did not consume the CAS revision. Use the
      // retained execution store for every attempt, even after an owner switch.
      const trimmed = mekaTrimExecutionHistory(payload);
      result = await saveWithinLimit(trimmed);
      if (!result && (persistExecution || context.isCurrent())) {
        result = await saveWithinLimit(mekaCompactExecutionFiles(trimmed));
      }
    }
    if (!result?.ok || !result.run || (!persistExecution && !context.isCurrent())) return null;
    publish(context, result.run);
    if (log) emit(context, { type: 'log', payload: { runId: row.id, sessionId: row.sessionId, revision: result.run.revision, line: log } });
    return result.run;
  }

  async function mekaLoad(context: MekaSubmitEngineContext, runId: string, sessionId?: string) {
    if (sessionId && !await context.hasSession(sessionId)) return null;
    const row = await context.store.getById(runId);
    if (!row || !context.isCurrent() || (sessionId && row.sessionId !== sessionId)) return null;
    if (sessionId) return row;
    if (!await context.hasSession(row.sessionId) || !context.isCurrent()) return null;
    // On first access after DB installation the readiness check may have recovered the row.
    return row.status === 'executing' ? await context.store.getById(runId) : row;
  }

  async function mekaCollect(context: MekaSubmitEngineContext, row: MekaStored, hints: MekaSubmitPrefillHints,
    preserve = false, agentAssist = false,
  ) {
    const scope = deps.psb.captureScope();
    const [facts, capabilities, directory, p4RepoKey] = await Promise.all([
      collectMekaSubmitWorkspaceFacts(deps.workspace, row.sessionId, { isCurrent: context.isCurrent }),
      deps.psb.getCapabilities(), deps.psb.listProgramReviewers(), deps.resolveMekaP4RepoKey?.(row.sessionId),
    ]);
    if (!context.isCurrent()) return null;
    const keys = mekaSubmitTicketKeys(facts, hints);
    const registry = scope && keys.length === 1 ? await deps.psb.getSubmission(keys[0], undefined, scope) : undefined;
    const jira = !registry?.ok && hints.ticketHint && context.isCurrent() && mekaScopeMatches(scope, deps.psb.captureScope())
      ? await deps.psb.searchJiraIssues(hints.ticketHint.slice(0, 100)) : undefined;
    if (!context.isCurrent()) return null;
    const sameScope = mekaScopeMatches(scope, deps.psb.captureScope());
    const prefill: MekaSubmitPrefillInput = {
      facts, hints, capabilities: sameScope && capabilities.ok ? capabilities.data : undefined,
      people: sameScope && directory.ok ? directory.data.items : undefined,
      submissions: sameScope && registry?.ok ? [registry.data] : undefined,
      tickets: sameScope && jira?.ok ? jira.data.items.filter(item => !item.stale).map(item => ({
        key: item.key, title: item.summary, source: 'psb_jira', url: item.url ?? undefined,
      })) : undefined,
    };
    if (p4RepoKey && facts.p4?.available) prefill.repoKeys = Object.fromEntries(facts.p4.files.map(file => [
      'p4:' + file.changelist, p4RepoKey,
    ]));
    const { draft, plan, gitTypesByTarget } = buildMekaSubmitPrefill(prefill);
    if (preserve) {
      const previous = mekaView(row);
      draft.targets = draft.targets.map(target => {
        const old = previous.targets.find(item => item.targetKey === target.targetKey);
        if (!old) return target;
        const updated = target.skipped ? target : mekaChangeScope(target, old.selectedPaths, plan.find(item => item.id === target.targetKey))
          ?? { ...target, selectedPaths: [], status: 'pending' as const };
        if (old.skipped) return { ...updated, skipped: true, status: 'skipped' };
        if (old.review?.mode === 'create' && target.review?.mode !== 'append') {
          return { ...updated, review: { mode: 'create', candidates: target.review?.candidates ?? [] } };
        }
        const review = old.review;
        if (review?.mode === 'append') {
          const match = target.review?.candidates.find(candidate => candidate.artifactId === review.artifactId);
          if (match && target.review) return { ...updated, review: { mode: 'append', ...match, candidates: target.review.candidates } };
        }
        return updated;
      });
      if (previous.gitType && draft.gitAllowedTypes.includes(previous.gitType)) draft.gitType = previous.gitType;
    }
    return mekaSave(context, row, { ...draft, ...mekaSubmitReadiness(draft), mekaPlan: plan, mekaHints: hints,
      mekaGitTypes: gitTypesByTarget, failure: null,
      ...(agentAssist ? { status: 'agent_assist', canConfirm: false } : {}) });
  }

  function mekaBackgroundCollect(context: MekaSubmitEngineContext, row: MekaStored, hints: MekaSubmitPrefillHints) {
    const pending = mekaCollect(context, row, hints).then(async saved => {
      if (saved || !context.isCurrent()) return;
      const latest = await context.store.getById(row.id).catch(() => null);
      if (latest && latest.revision === row.revision && latest.status === 'collecting') {
        await mekaSave(context, latest, {
          status: 'needs_input', failure: mekaFailure('workspace_unavailable', '无法读取提交工作区', true, undefined, true),
        }).catch(() => undefined);
      }
    }).catch(async () => {
      await mekaSave(context, row, {
        status: 'needs_input', failure: mekaFailure('workspace_unavailable', '无法读取提交工作区', true, undefined, true),
      }).catch(() => undefined);
    });
    jobs.set(row.id, pending);
    void pending.finally(() => jobs.delete(row.id));
  }

  async function mekaStart(context: MekaSubmitEngineContext, row: MekaStored, scope: MekaPsbSubmitScope,
    mode: 'confirm_execute' | 'retry_failed' | 'recheck_dependency',
  ): Promise<MekaSubmitOpenResult> {
    const current = () => context.isCurrent() && mekaScopeMatches(scope, deps.psb.captureScope());
    if (!current()) return mekaIdentity();
    const previous = mekaView(row);
    const directory = await deps.psb.listProgramReviewers();
    if (!current()) return mekaIdentity();
    const programEmails = new Set(directory.ok ? directory.data.items.filter(person => person.disciplines?.includes('program'))
      .map(person => person.email.trim().toLowerCase()) : []);
    const reviewerEmails = previous.reviewers.map(person => person.email);
    if (!directory.ok || reviewerEmails.length < 1 || reviewerEmails.length > 3 ||
        new Set(reviewerEmails).size !== reviewerEmails.length || reviewerEmails.some(email => !programEmails.has(email))) {
      return mekaRejected('reviewers_required', '请核实并选择 1–3 名程序审核人');
    }
    if (previous.targets.some(target => target.status === 'unknown' || target.status === 'executing')) {
      return mekaRejected('outcome_unknown', '请先核实上一次写入结果');
    }
    let plan = mekaApplySelection(row.payload);
    const gitReads = new Map<string, MekaGitSubmitRead>();
    if (mode === 'recheck_dependency') {
      const registry = previous.ticket && Object.keys(row.payload.mekaEvidence ?? {}).length > 0
        ? await deps.psb.getSubmission(previous.ticket.key, undefined, scope) : undefined;
      if (!current()) return mekaIdentity();
      const facts = await collectMekaSubmitWorkspaceFacts({
        ...deps.workspace,
        async readGitSubmitFacts(projectId, instanceId) {
          const read = await deps.workspace.readGitSubmitFacts(projectId, instanceId);
          gitReads.set(instanceId, read);
          return read;
        },
      }, row.sessionId, { isCurrent: current });
      if (!current()) return mekaIdentity();
      plan = plan.map(target => mekaRecheckParent(target, facts, row.payload, registry?.ok ? registry.data : undefined,
        target.kind === 'git' ? gitReads.get(target.instanceId) : undefined));
    }
    const batch = orderMekaExecutionBatch(plan).filter(target => {
      const state = previous.targets.find(item => item.targetKey === target.id)?.status;
      return state !== 'completed' && state !== 'unknown';
    });
    const wait = plan.filter(target => target.waiting && !target.completed && !target.skipped);
    const satisfied = mode === 'recheck_dependency' && plan.some(item => item.skipped &&
      previous.targets.some(target => target.targetKey === item.id && target.status === 'waiting'));
    if (!batch.length && !wait.length && !satisfied) return mekaRejected('scope_required', '没有可执行的已确认目标');
    const ticketKey = previous.ticket?.key;
    if (!ticketKey || batch.some(item => !previous.targets.find(target => target.targetKey === item.id)?.review?.mode)) {
      return mekaRejected('invalid_draft', '提交目标的审批信息不完整');
    }
    const appendTargets = previous.targets.filter(target => batch.some(item => item.id === target.targetKey) && target.review?.mode === 'append');
    if (appendTargets.length) {
      const lookup = await deps.psb.getSubmission(ticketKey, undefined, scope);
      if (!current()) return mekaIdentity();
      if (!lookup.ok || lookup.data.stale || lookup.data.jira.error || !appendTargets.every(target => {
        const review = target.review;
        if (review?.mode !== 'append') return false;
        return lookup.data.artifacts.some(artifact => artifact.id === review.artifactId && artifact.active &&
          !artifact.lastError && artifact.providerStateKnown === true && artifact.repoKey === target.repoKey &&
          (target.kind === 'p4' ? artifact.provider === 'p4' && artifact.reviewId === review.reviewId &&
            artifact.changeList === target.changelist : artifact.provider === 'gitlab' &&
            artifact.externalUrl === review.mergeRequestUrl && artifact.sourceBranch === review.sourceBranch &&
            artifact.targetBranch === target.destination));
      })) return mekaRejected('review_changed', '追加目标已变化，请刷新后重新确认');
    }
    // A type-only Router request reuses the current submit branch. Refuse that
    // path when the approved action is to create a new MR.
    const gitStatuses = new Map<string, ReturnType<typeof mekaGitReadData>>();
    for (const item of batch) {
      if (item.kind === 'p4' || previous.targets.find(target => target.targetKey === item.id)?.review?.mode !== 'create') continue;
      if (!gitStatuses.has(item.instanceId)) {
        const facts = gitReads.get(item.instanceId) ??
          await deps.workspace.readGitSubmitFacts(item.projectId, item.instanceId).catch(() => undefined);
        if (!current()) return mekaIdentity();
        gitStatuses.set(item.instanceId, mekaGitReadData(facts?.status, 'git.submit.status'));
      }
      const status = gitStatuses.get(item.instanceId);
      const branch = item.kind === 'git' ? mekaRecord(status?.current)?.branch
        : (Array.isArray(status?.submodules) ? status.submodules.map(mekaRecord)
          .find(scope => scope?.path === item.submodulePath)?.branch : undefined);
      if (!status || typeof branch === 'string' && /^cindy-meka\/[^/]+\/[^/]+$/.test(branch)) {
        return mekaRejected('checkout_required', '新建 MR 前请确认工作区当前未检出现有提交分支');
      }
    }
    if (!current()) return mekaIdentity();
    const release = context.retainExecutionDb();
    try {
      return await mekaExecuteBatch(context, row, scope, current, previous, plan, batch, wait, reviewerEmails);
    } finally {
      release();
    }
  }

  async function mekaExecuteBatch(context: MekaSubmitEngineContext, row: MekaStored, scope: MekaPsbSubmitScope,
    current: () => boolean, previous: MekaHostSubmitRunView, plan: MekaSubmitTarget[], batch: MekaSubmitTarget[],
    wait: MekaSubmitTarget[], reviewerEmails: string[],
  ): Promise<MekaSubmitOpenResult> {
    const known = await mekaSave(context, row, {
      status: 'executing', canConfirm: false, failure: null, mekaScope: scope, mekaPlan: plan,
      targets: previous.targets.map(target => {
        const pending = wait.find(item => item.id === target.targetKey);
        if (pending) return { ...target, status: 'waiting', waitingReason: pending.waitingReason, waitingDependency: {
          submodulePath: pending.waitingOnSubmodules?.[0] ?? '',
          dependsOnTargetKey: target.waitingDependency?.dependsOnTargetKey,
          reason: pending.waitingReason ?? '等待子仓合并',
        } };
        if (target.status === 'waiting') {
          const refreshed = plan.find(item => item.id === target.targetKey);
          if (refreshed) return { ...target, status: refreshed.skipped ? 'skipped' : 'ready',
            skipped: refreshed.skipped === true, skipReason: refreshed.skipReason,
            selectedPaths: refreshed.files.filter(file => file.selected).flatMap(file =>
              file.previousPath ? [file.relativePath, file.previousPath] : [file.relativePath]),
            waitingReason: undefined, waitingDependency: undefined };
        }
        return target;
      }),
    }, undefined, true);
    if (!known) return mekaConflict();
    let stored: MekaStored = known;

    async function mekaTargetUpdate(targetKey: string, target: Partial<MekaHostSubmitTarget>,
      patch: Partial<MekaSubmitPayload> = {}, log?: { level: 'info' | 'error' | 'warn'; text: string },
    ) {
      const next = await mekaSave(context, stored, { ...patch,
        targets: stored.payload.targets.map(item => item.targetKey === targetKey ? { ...item, ...target } : item),
      }, log && { ...log, targetKey }, true);
      if (next) stored = next;
      return next;
    }

    for (const item of batch) {
      const target = stored.payload.targets.find(value => value.targetKey === item.id);
      const ticket = stored.payload.ticket;
      if (!target?.review?.mode || !ticket) return mekaRejected('invalid_draft', '提交目标的审批信息不完整');
      if (!current()) {
        const failure = mekaIdentity().failure;
        await mekaSave(context, stored, { status: 'failed_recoverable', failure }, undefined, true);
        return mekaIdentity();
      }
      const startedAt = now();
      if (!await mekaTargetUpdate(target.targetKey, { status: 'executing', failure: undefined },
        {}, { level: 'info', text: '开始执行 ' + target.label })) return mekaConflict();
      if (!current()) {
        const failure = mekaIdentity().failure;
        await mekaTargetUpdate(target.targetKey, { status: 'failed', failure }, { status: 'failed_recoverable', failure });
        return mekaIdentity();
      }
      if (!mekaCanRecordExecutionResult(stored.payload)) {
        const failure = mekaFailure('EXECUTION_RECEIPT_CAPACITY', '提交记录空间不足，未写入远端', true, target.targetKey);
        return mekaUpdated(await mekaTargetUpdate(target.targetKey, { status: 'failed', failure },
          { status: 'failed_recoverable', failure }));
      }

      const review = target.review;
      const append = review.mode === 'append';
      const gitAppend = item.kind !== 'p4' && append
        ? { expectedMergeRequestUrl: review.mergeRequestUrl ?? '', expectedBranch: review.sourceBranch ?? '' } : undefined;
      const message = (ticket.key + ' ' + (stored.payload.summary || stored.payload.brief || ticket.title)).trim().slice(0, 3600);
      let raw: unknown;
      try {
        if (item.kind === 'p4') {
          const paths = new Set(target.selectedPaths);
          raw = await deps.executeMekaP4(stored.sessionId, item.directory, {
            mode: 'review', files: item.files.filter(file => paths.has(file.relativePath)).map(file => file.path),
            changelist: item.changelist, message,
            ...(append ? { expectedReviewId: review.reviewId } : {}),
            // The directory certifies email identity for PSB. The P4 adapter
            // requires separate, exact Swarm usernames for reviewer writes.
          }, current);
        } else {
          raw = await deps.executeMekaGit(item.projectId, {
            instanceId: item.instanceId, submodulePath: item.submodulePath, paths: target.selectedPaths, message,
            ...(gitAppend ? { branch: gitAppend.expectedBranch, expectedMergeRequestUrl: gitAppend.expectedMergeRequestUrl }
              : { type: stored.payload.gitType ?? undefined }),
          }, current);
        }
      } catch {
        raw = { ok: false, outcomeKnown: false, errorCode: 'EXECUTION_UNKNOWN' };
      }
      const outcome = gitAppend ? normalizeMekaExecutorOutcome(item, raw, gitAppend) : normalizeMekaExecutorOutcome(item, raw);
      if (append && outcome.status === 'completed' && outcome.provider === 'p4' && outcome.reviewId !== review.reviewId) {
        const failure = mekaFailure('review_target_mismatch', 'P4 返回了另一个 Review，请核实已有写入', false, target.targetKey);
        await mekaTargetUpdate(target.targetKey, {
          status: 'unknown', failure, artifact: { reviewId: outcome.reviewId, artifactUrl: outcome.reviewUrl, registrationStatus: 'pending' },
        }, { status: 'outcome_unknown', failure });
        return context.isCurrent() ? { ok: true, run: mekaView(stored) } : mekaIdentity();
      }
      if (outcome.status !== 'completed') {
        const knownFailure = outcome.status === 'failed';
        const identityChanged = !current();
        const allowEdit = knownFailure && !identityChanged && !mekaHasIrreversibleTarget(stored.payload.targets, target.targetKey);
        const failure = mekaFailure(identityChanged ? 'identity_unavailable' : outcome.code,
          identityChanged ? '账号已变化，请在原账号核实提交结果' : outcome.message, knownFailure, target.targetKey, allowEdit);
        const artifact = outcome.status === 'unknown' && outcome.pushed
          ? { mergeRequestUrl: outcome.mergeRequestUrl, registrationStatus: 'pending' as const } : undefined;
        await mekaTargetUpdate(target.targetKey, { status: outcome.status, failure, artifact },
          { status: knownFailure ? 'failed_recoverable' : 'outcome_unknown', failure }, { level: 'error', text: failure.message });
        return identityChanged || !context.isCurrent() ? mekaIdentity() : { ok: true, run: mekaView(stored) };
      }

      const artifact: MekaHostSubmitArtifact = outcome.provider === 'p4'
        ? { reviewId: outcome.reviewId, artifactUrl: outcome.reviewUrl,
          changeList: typeof outcome.changeList === 'number' ? outcome.changeList : undefined, registrationStatus: 'pending' }
        : { mergeRequestUrl: outcome.mergeRequestUrl, artifactUrl: outcome.mergeRequestUrl, registrationStatus: 'pending' };
      const gitIdentity = outcome.provider === 'gitlab' ? mekaSubmitGitArtifactIdentity(outcome.mergeRequestUrl) : undefined;
      const repoKey = outcome.provider === 'p4' ? target.repoKey : gitIdentity?.repoKey;
      const externalId = outcome.provider === 'p4' ? String(outcome.reviewId) : gitIdentity?.externalId;
      const output = raw && typeof raw === 'object' ? (raw as { output?: { commitSha?: unknown } }).output : undefined;
      const headSha = typeof output?.commitSha === 'string' && /^[a-f0-9]{40,64}$/i.test(output.commitSha) ? output.commitSha : undefined;
      const input: MekaPsbRegisterArtifactInput | undefined = repoKey && externalId ? {
        kind: outcome.provider === 'p4' ? 'p4_review' : 'gitlab_mr', provider: outcome.provider, repoKey, externalId,
        externalUrl: artifact.artifactUrl, sourceBranch: outcome.provider === 'gitlab' ? outcome.branch : undefined,
        targetBranch: item.kind === 'p4' ? undefined : target.destination,
        headSha, changeList: artifact.changeList, reviewId: artifact.reviewId, reviewers: reviewerEmails,
        reviewSelection: review.mode, targetArtifactId: append ? review.artifactId : undefined,
        idempotencyKey: stored.id + ':' + target.targetKey.slice(0, 110) + ':register',
      } : undefined;
      const evidence = input ? { mekaEvidence: { ...stored.payload.mekaEvidence, [target.targetKey]: { input, startedAt } } } : {};
      const displaced = () => mekaFailure('identity_unavailable', '账号已变化，已保留提交产物，请在原账号核实登记', false, target.targetKey);
      if (!current()) {
        const failure = displaced();
        await mekaTargetUpdate(target.targetKey, { artifact, status: 'unknown', failure }, { ...evidence, status: 'outcome_unknown', failure });
        return mekaIdentity();
      }
      if (!await mekaTargetUpdate(target.targetKey, { artifact }, evidence,
        { level: 'info', text: '已取得远端产物，正在核对台账登记' })) return current() ? mekaConflict() : mekaIdentity();
      if (!current()) {
        const failure = displaced();
        await mekaTargetUpdate(target.targetKey, { status: 'unknown', failure }, { status: 'outcome_unknown', failure });
        return mekaIdentity();
      }
      const ensured = input && await deps.psb.ensureSubmission({
        jiraKey: ticket.key, provider: input.provider, repoKey: input.repoKey, targetBranch: input.targetBranch,
        reviewSelection: input.reviewSelection, targetArtifactId: input.targetArtifactId,
        idempotencyKey: stored.id + ':' + target.targetKey.slice(0, 110) + ':ensure',
      }, undefined, scope);
      const registered = ensured && ensured.ok && current() && input
        ? await deps.psb.registerArtifact(ticket.key, input, undefined, scope) : undefined;
      if (!registered || !registered.ok || !current()) {
        const code = !current() ? 'identity_unavailable' : 'registration_unverified';
        const failure = mekaFailure(code, '远端产物已保留，请核实台账登记状态', false, target.targetKey);
        await mekaTargetUpdate(target.targetKey, { status: 'unknown', failure }, { status: 'outcome_unknown', failure },
          { level: 'warn', text: failure.message });
        return code === 'identity_unavailable' ? mekaIdentity() : { ok: true, run: mekaView(stored) };
      }
      if (!await mekaTargetUpdate(target.targetKey, {
        status: 'completed', artifact: { ...artifact, registrationStatus: 'registered' }, failure: undefined,
        waitingReason: undefined, waitingDependency: undefined,
      }, {}, { level: 'info', text: '提交产物已登记' })) return mekaConflict();
    }
    const final = await mekaSave(context, stored, { status: wait.length ? 'waiting_dependency' : 'completed' },
      { level: 'info', text: wait.length ? '等待子仓合并后复核主仓' : '提交完成' }, true);
    return !current() ? mekaIdentity() : final ? { ok: true, run: mekaView(final) } : mekaConflict();
  }

  async function mekaVerify(context: MekaSubmitEngineContext, row: MekaStored): Promise<MekaSubmitOpenResult> {
    const scope = mekaRebindScope(row.payload.mekaScope, deps.psb.captureScope());
    const ticket = row.payload.ticket;
    const current = () => context.isCurrent() && mekaScopeMatches(scope, deps.psb.captureScope());
    if (!scope || !current()) return mekaIdentity();
    if (!ticket) return mekaRejected('verification_unavailable', '缺少原工单信息，请核实远端结果');
    const result = await deps.psb.getSubmission(ticket.key, undefined, scope);
    if (!current()) return mekaIdentity();
    const targets = row.payload.targets.map(target => {
      if (target.status !== 'unknown' && target.status !== 'executing') return target;
      const evidence = row.payload.mekaEvidence?.[target.targetKey];
      if (result.ok && evidence && target.artifact && mekaVerifyEvidence(result.data, evidence)) {
        return { ...target, status: 'completed' as const, artifact: { ...target.artifact, registrationStatus: 'registered' as const }, failure: undefined };
      }
      return { ...target, status: 'unknown' as const };
    });
    const unknown = targets.some(target => target.status === 'unknown');
    const runnable = targets.some(target => !target.skipped && target.selectedPaths?.length &&
      (target.status === 'pending' || target.status === 'ready' || target.status === 'failed'));
    const waiting = targets.some(target => target.status === 'waiting');
    const failure = unknown ? mekaFailure('verification_inconclusive', '台账尚无可核实的远端结果，请勿重新提交', false)
      : runnable ? mekaFailure('EXECUTION_PARTIAL_PENDING', '已核实前面目标完成，可继续提交剩余目标或结束本次提交')
      : null;
    const next = await mekaSave(context, row, { targets, failure,
      status: unknown ? 'outcome_unknown' : runnable ? 'failed_recoverable' : waiting ? 'waiting_dependency' : 'completed',
    }, { level: unknown ? 'warn' : 'info', text: unknown ? failure!.message : '已核实远端产物' });
    return next ? { ok: true, run: mekaView(next) } : mekaConflict();
  }

  async function mekaEdit(context: MekaSubmitEngineContext, row: MekaStored, action: MekaHostSubmitUiAction) {
    const draft = mekaView(row);
    switch (action.type) {
      case 'select_ticket':
        if (!isMekaJiraKey(action.jiraKey)) return mekaRejected('invalid_ticket', '工单编号无效');
        return mekaUpdated(await mekaCollect(context, row, { ...row.payload.mekaHints, jiraKey: action.jiraKey,
          summary: draft.summary, brief: draft.brief, reviewersHint: draft.reviewers.map(person => person.email) }));
      case 'refresh_facts':
        return mekaUpdated(await mekaCollect(context, row, { ...row.payload.mekaHints, jiraKey: draft.ticket?.key,
          summary: draft.summary, brief: draft.brief, reviewersHint: draft.reviewers.map(person => person.email) }, true));
      case 'set_scope':
      case 'skip_target':
      case 'select_review': {
        const index = draft.targets.findIndex(item => item.targetKey === action.targetKey);
        if (index < 0) return mekaRejected('invalid_target', '提交目标不可用');
        const target = draft.targets[index];
        if (target.skipReason && (action.type !== 'skip_target' || !action.skipped)) return mekaRejected('invalid_target', '提交目标不可用');
        if (action.type === 'set_scope') {
          const selected = mekaChangeScope(target, action.selectedPaths, row.payload.mekaPlan?.find(item => item.id === target.targetKey));
          if (!selected) return mekaRejected('invalid_scope', '文件范围与工作区改动不一致');
          draft.targets[index] = selected;
        } else if (action.type === 'skip_target') {
          draft.targets[index] = { ...target, skipped: action.skipped,
            status: action.skipped ? 'skipped' : target.selectedPaths.length ? 'ready' : 'pending' };
        } else {
          const candidates = target.review?.candidates ?? [];
          const candidate = action.mode === 'append' ? candidates.find(item => item.artifactId === action.artifactId) : undefined;
          if (action.mode === 'append' && !candidate) return mekaRejected('invalid_review', '追加评审目标未核实');
          draft.targets[index] = { ...target, review: { mode: action.mode, ...candidate, candidates } };
        }
        break;
      }
      case 'select_reviewers': draft.reviewers = mekaSubmitReviewers(draft.reviewerCandidates, action.emails); break;
      case 'set_git_type':
        if (!draft.gitAllowedTypes.includes(action.gitType)) return mekaRejected('invalid_git_type', 'Git 提交类型不受支持');
        draft.gitType = action.gitType;
        break;
      case 'set_summary': draft.summary = action.summary.trim(); draft.brief = action.brief?.trim() ?? draft.brief; break;
      case 'set_drilldown': return mekaUpdated(await mekaSave(context, row, { drilldown: action.drilldown }));
      default: return mekaRejected('invalid_action', '此动作不能修改草稿');
    }
    draft.targets = draft.targets.map(target => target.status === 'failed'
      ? { ...target, status: target.skipped ? 'skipped' : target.selectedPaths.length ? 'ready' : 'pending', failure: undefined }
      : target);
    draft.gitAllowedTypes = mekaSubmitGitTypes(draft.targets, row.payload.mekaGitTypes ?? {});
    if (!draft.gitType || !draft.gitAllowedTypes.includes(draft.gitType)) {
      draft.gitType = draft.gitAllowedTypes.length === 1 ? draft.gitAllowedTypes[0] : null;
    }
    return mekaUpdated(await mekaSave(context, row, { ...draft, failure: null, ...mekaSubmitReadiness(draft) }));
  }

  const mekaUpdated = (row: MekaStored | null): MekaSubmitOpenResult => row ? { ok: true, run: mekaView(row) } : mekaConflict();

  async function mekaCancel(context: MekaSubmitEngineContext, row: MekaStored): Promise<MekaSubmitOpenResult> {
    if (!context.isCurrent()) return mekaIdentity();
    // Older rows can have artifacts but no receipt. Materialize a receipt when
    // it fits, then use the Store's hard-limit CAS for legacy oversized rows.
    if (!row.payload.receipt && mekaReceipt({ ...row.payload, ...mekaView(row) }, 'partial')) {
      try {
        const next = await mekaSave(context, row, { status: 'cancelled', canConfirm: false });
        if (next) return mekaUpdated(next);
      } catch (error) {
        if (!(error instanceof RangeError) || !context.isCurrent()) throw error;
      }
      if (!context.isCurrent()) return mekaIdentity();
    }
    const time = now();
    const result = await context.store.updateRunCas(row.id, row.revision, { status: 'cancelled', updatedAt: time, completedAt: time });
    if (!context.isCurrent()) return mekaIdentity();
    if (!result.ok || !result.run) return mekaConflict();
    publish(context, result.run);
    return mekaUpdated(result.run);
  }

  async function mekaAction(input: MekaHostSubmitActionInput, sessionId?: string): Promise<MekaSubmitOpenResult> {
    const context = deps.context();
    if (!context) return mekaIdentity();
    const row = await mekaLoad(context, input.runId, sessionId);
    if (!row) return mekaRejected('run_not_found', '找不到此任务的提交');
    const locked = mekaLocks(context);
    const { action } = input;
    if (locked.has(row.sessionId)) {
      return action.type === 'confirm_execute' || action.type === 'retry_failed'
        ? { ok: true, run: mekaView(row) }
        : mekaConflict();
    }
    if (row.revision !== input.revision) return mekaConflict();
    locked.add(row.sessionId);
    try {
      if (action.type === 'cancel' && !mekaTerminal(row.status) && row.status !== 'executing') {
        return await mekaCancel(context, row);
      }
      if (row.status === 'agent_assist' && action.type === 'set_drilldown' && action.drilldown === 'none') {
        const draft = mekaView(row);
        return mekaUpdated(await mekaSave(context, row, { ...draft, failure: null, ...mekaSubmitReadiness(draft) }));
      }
      const canRecoverEdit = row.status === 'failed_recoverable' && !mekaHasIrreversibleTarget(row.payload.targets);
      if (action.type === 'request_agent_assist' && (mekaEditable(row.status) || canRecoverEdit)) {
        const next = await mekaSave(context, row, { status: 'agent_assist', canConfirm: false });
        if (next) await deps.requestMekaAgentAssist?.(mekaView(next));
        return mekaUpdated(next);
      }
      if (action.type === 'verify_remote' && row.status === 'outcome_unknown') return await mekaVerify(context, row);
      if ((action.type === 'confirm_execute' && row.status === 'ready' && mekaSubmitReadiness(mekaView(row)).canConfirm) ||
          (action.type === 'retry_failed' && row.status === 'failed_recoverable') ||
          (action.type === 'recheck_dependency' && row.status === 'waiting_dependency')) {
        const live = deps.psb.captureScope();
        const scope = action.type === 'confirm_execute' ? live : mekaRebindScope(row.payload.mekaScope, live);
        return scope ? await mekaStart(context, row, Object.freeze({ ...scope }), action.type) : mekaIdentity();
      }
      return mekaEditable(row.status) || canRecoverEdit ? await mekaEdit(context, row, action)
        : mekaRejected('invalid_state', '当前提交状态不允许此操作');
    } finally {
      locked.delete(row.sessionId);
    }
  }

  return {
    subscribe(listener: (event: MekaSubmitEvent) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async openRun(sessionId: string, hints: MekaSubmitPrefillHints = {}): Promise<MekaSubmitOpenResult> {
      const context = deps.context();
      if (!context || !await context.hasSession(sessionId) || !context.isCurrent()) return mekaIdentity();
      const existing = await context.store.getActiveForSession(sessionId);
      if (!context.isCurrent()) return mekaIdentity();
      if (existing) {
        if (existing.status === 'collecting' && !jobs.has(existing.id)) {
          mekaBackgroundCollect(context, existing, existing.payload.mekaHints ?? hints);
        }
        return { ok: true, run: mekaView(existing) };
      }
      const createdAt = now();
      const id = 'run-' + randomUUID();
      const empty = buildMekaSubmitPrefill({ facts: { workspace: null, git: [] }, hints }).draft;
      const payload: MekaSubmitPayload = { ...empty, missingItems: [], runId: id, sessionId, revision: 1, status: 'collecting', canConfirm: false,
        createdAt, updatedAt: createdAt, failure: null, receipt: null, executionLogs: [], mekaHints: hints };
      const result = await context.store.createRun({ id, sessionId, createdAt, status: 'collecting', payload });
      if (!context.isCurrent()) return mekaIdentity();
      if (!result.ok) return mekaUpdated(await context.store.getActiveForSession(sessionId));
      publish(context, result.run);
      mekaBackgroundCollect(context, result.run, hints);
      return { ok: true, run: mekaView(result.run) };
    },
    async getRun(runId: string, sessionId?: string) {
      const context = deps.context();
      const row = context && await mekaLoad(context, runId, sessionId);
      return row ? mekaView(row) : null;
    },
    async getActiveRunForSession(sessionId: string) {
      const context = deps.context();
      if (!context || !await context.hasSession(sessionId) || !context.isCurrent()) return null;
      const row = await context.store.getActiveForSession(sessionId);
      if (row && context.isCurrent() && row.status === 'collecting' && !jobs.has(row.id)) {
        mekaBackgroundCollect(context, row, row.payload.mekaHints ?? {});
      }
      return row && context.isCurrent() ? mekaView(row) : null;
    },
    async listReceiptsForSession(sessionId: string) {
      const context = deps.context();
      if (!context || !await context.hasSession(sessionId) || !context.isCurrent()) return [];
      const rows = await context.store.listReceiptsForSession(sessionId);
      return context.isCurrent() ? rows.map(mekaView) : [];
    },
    async getSessionSnapshot(sessionId: string, runId?: string) {
      const context = deps.context();
      if (!context || !await context.hasSession(sessionId) || !context.isCurrent()) return mekaIdentity();
      const stored = runId ? await mekaLoad(context, runId, sessionId) : await context.store.getActiveForSession(sessionId);
      if (!context.isCurrent()) return mekaIdentity();
      if (stored && stored.status === 'collecting' && !jobs.has(stored.id)) {
        mekaBackgroundCollect(context, stored, stored.payload.mekaHints ?? {});
      }
      return { ok: true as const, run: stored ? mekaView(stored) : null };
    },
    updateDraft: mekaAction,
    requestAgentAssist: (runId: string, revision: number, sessionId?: string) =>
      mekaAction({ runId, revision, action: { type: 'request_agent_assist' } }, sessionId),
    confirmAndExecute: (runId: string, revision: number, sessionId?: string) =>
      mekaAction({ runId, revision, action: { type: 'confirm_execute' } }, sessionId),
    async applyAgentAssist(sessionId: string, input: MekaSubmitUpdateInput): Promise<MekaSubmitOpenResult> {
      const context = deps.context();
      if (!context) return mekaIdentity();
      const locked = mekaLocks(context);
      const row = await mekaLoad(context, input.runId, sessionId);
      if (!row || row.revision !== input.revision) return mekaConflict();
      if (row.status !== 'agent_assist' || locked.has(sessionId)) return mekaRejected('invalid_state', '提交草稿尚未交给 Agent');
      const draft = mekaView(row);
      const hints = { ...row.payload.mekaHints, jiraKey: input.suggestedTicketKey ?? draft.ticket?.key,
        brief: input.brief ?? draft.brief, summary: input.summary ?? draft.summary, analysis: input.analysis ?? draft.analysis ?? undefined,
        reviewersHint: input.suggestedReviewers ?? draft.reviewers.map(person => person.email) };
      locked.add(sessionId);
      try {
        let current = row;
        if (input.suggestedTicketKey && input.suggestedTicketKey !== draft.ticket?.key) {
          const collected = await mekaCollect(context, row, hints, true, true);
          if (!collected) return mekaConflict();
          current = collected;
        }
        const next = mekaView(current);
        const targets = next.targets.map(target => {
          const paths = input.suggestedFilesByTarget && Object.hasOwn(input.suggestedFilesByTarget, target.targetKey)
            ? input.suggestedFilesByTarget[target.targetKey] : undefined;
          return paths ? mekaChangeScope(target, paths, current.payload.mekaPlan?.find(item => item.id === target.targetKey)) ?? target : target;
        });
        const changed = { ...next, targets, brief: hints.brief, summary: hints.summary, analysis: hints.analysis ?? null,
          reviewers: mekaSubmitReviewers(next.reviewerCandidates, hints.reviewersHint) };
        return mekaUpdated(await mekaSave(context, current, { ...changed, ...mekaSubmitReadiness(changed), mekaHints: hints,
          ...(input.resumeToUser ? {} : { status: 'agent_assist', canConfirm: false }) }));
      } finally {
        locked.delete(sessionId);
      }
    },
    async recoverInterruptedExecutions() {
      const context = deps.context();
      if (!context || !context.isCurrent() || mekaLocks(context).size) return;
      const result = await context.store.recoverInterruptedExecutions(now());
      if (result.unrecoverableRunIds.length) deps.warnMekaRecovery?.(result.unrecoverableRunIds);
      return result;
    },
    async waitForMekaSubmitCollection(runId: string) { await jobs.get(runId); },
  };
}

export type MekaHostSubmitService = ReturnType<typeof createMekaSubmitEngine>;
