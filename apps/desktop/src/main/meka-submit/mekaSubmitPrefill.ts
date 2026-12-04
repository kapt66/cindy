import {
  isMekaJiraKey, type MekaHostSubmitMissingItem, type MekaHostSubmitReviewer, type MekaHostSubmitReviewCandidate,
  type MekaHostSubmitRunView, type MekaHostSubmitTarget, type MekaHostSubmitTicketCandidate, type MekaSubmitOpenInput,
} from '../../shared/mekaHostSubmit.js';
import type { MekaPsbSubmission, MekaPsbSubmissionCapabilities } from '../meka-psb/mekaPsbSubmitClient.js';
import { buildMekaSubmitTargets, detectMekaGitlinkWaitingTargets, type MekaSubmitTarget,
  type MekaSubmitWorkspaceFacts } from './mekaSubmitAdapters.js';

export interface MekaSubmitPrefillHints extends MekaSubmitOpenInput {
  touchedFiles?: readonly string[];
  ticketHint?: string;
  reviewersHint?: readonly string[];
}

export interface MekaSubmitPrefillInput {
  facts: MekaSubmitWorkspaceFacts;
  hints: MekaSubmitPrefillHints;
  capabilities?: MekaPsbSubmissionCapabilities;
  submissions?: readonly MekaPsbSubmission[];
  tickets?: readonly MekaHostSubmitTicketCandidate[];
  people?: readonly { email: string; name: string; disciplines?: readonly string[] }[];
  repoKeys?: Readonly<Record<string, string>>;
}

export const mekaSubmitEmail = (value: string) => value.trim().toLowerCase();
const mekaEmailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const mekaKeys = (text: string | undefined) =>
  (text?.toUpperCase().match(/\b[A-Z][A-Z0-9_]*-\d+\b/g) ?? []).filter(isMekaJiraKey);

export function mekaSubmitTicketKeys(facts: MekaSubmitWorkspaceFacts, hints: MekaSubmitPrefillHints): string[] {
  const explicit = hints.jiraKey?.trim().toUpperCase();
  if (isMekaJiraKey(explicit)) return [explicit];
  const keys = mekaKeys(hints.ticketHint ?? hints.hint);
  if (keys.length) return [...new Set(keys)];
  if (facts.p4?.available) {
    for (const cl of Object.values(facts.p4.changelists)) {
      if (cl?.verified) keys.push(...cl.jiraKeys.filter(isMekaJiraKey));
    }
  }
  for (const git of facts.git) {
    if (git.available) keys.push(...mekaKeys(git.current.branch));
  }
  return [...new Set(keys)];
}

export function mekaSubmitGitArtifactIdentity(value: string | undefined) {
  if (!value) return;
  try {
    const url = new URL(value);
    const match = /^\/(.+?)(?:\/-)?\/merge_requests\/([1-9]\d*)\/?$/.exec(url.pathname);
    if (!match || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
    const repoKey = `gitlab:${url.host}/${match[1]}`;
    const externalId = `${repoKey}!${match[2]}`;
    if (repoKey.length <= 300 && externalId.length <= 200) return { repoKey, externalId };
  } catch {
    return;
  }
}

export function mekaSubmitReviewers(
  candidates: readonly MekaHostSubmitReviewer[], emails: readonly string[],
): MekaHostSubmitReviewer[] {
  const known = new Map(candidates.map(item => [item.email, item]));
  return [...new Set(emails.map(mekaSubmitEmail))].map(email =>
    known.get(email) ?? { email, name: email, label: email, source: 'unverified' });
}

type MekaSubmitDraftFields = Pick<MekaHostSubmitRunView, 'ticket' | 'targets' | 'reviewers' | 'reviewerCandidates'
  | 'gitType' | 'gitAllowedTypes'>;

export function mekaSubmitReadiness(draft: MekaSubmitDraftFields) {
  const chosen = draft.targets.filter(target => !target.skipped && target.selectedPaths.length);
  const verified = new Set(draft.reviewerCandidates.map(person => person.email));
  const selected = new Set(draft.reviewers.map(person => mekaSubmitEmail(person.email)));
  const missingItems: MekaHostSubmitMissingItem[] = [];
  if (!draft.ticket || !isMekaJiraKey(draft.ticket.key)) {
    missingItems.push({ field: 'ticket', reason: '请选择本次提交的 Jira 工单', blocking: true });
  }
  if (!chosen.length || chosen.some(target => target.selectedPaths.length > 128 ||
      (typeof target.changelist === 'number' && target.selectedPaths.length !== target.files.length))) {
    missingItems.push({ field: 'scope', reason: '请选择有效的提交范围。编号 CL 需要选择全部文件', blocking: true });
  }
  if (chosen.some(target => !target.review?.mode)) {
    missingItems.push({ field: 'review', reason: '请选择各目标新建或追加到的评审', blocking: true });
  }
  if (selected.size !== draft.reviewers.length || selected.size < 1 || selected.size > 3 ||
      [...selected].some(email => !verified.has(email))) {
    missingItems.push({ field: 'reviewers', reason: '请选择 1–3 名已核实的程序审核人', blocking: true });
  }
  if (chosen.some(target => target.kind !== 'p4' && target.review?.mode !== 'append') &&
      (!draft.gitType || !draft.gitAllowedTypes.includes(draft.gitType))) {
    missingItems.push({ field: 'git_type', reason: '请选择 Git 提交类型', blocking: true });
  }
  const canConfirm = missingItems.length === 0;
  return { missingItems, canConfirm, status: canConfirm ? 'ready' as const : 'needs_input' as const,
    drilldown: 'none' as const };
}

export function mekaSubmitGitTypes(targets: readonly MekaHostSubmitTarget[], types: Readonly<Record<string, string[]>>) {
  const git = targets.filter(target => target.kind !== 'p4' && !target.skipped);
  const selected = git.filter(target => target.selectedPaths.length && target.review?.mode !== 'append');
  const applicable = selected.length ? selected : git;
  return (types[applicable[0]?.targetKey] ?? []).filter(type => applicable.every(target => types[target.targetKey]?.includes(type)));
}

function mekaReviewPolicy(target: MekaSubmitTarget, repoKey: string | undefined, branch: string | undefined,
  capabilities: MekaPsbSubmissionCapabilities | undefined, submission: MekaPsbSubmission | undefined,
): MekaHostSubmitTarget['review'] {
  const provider = target.kind === 'p4' ? 'p4' : 'gitlab';
  const artifacts = submission?.artifacts.filter(item => item.provider === provider && item.active &&
    (repoKey ? item.repoKey === repoKey : provider === 'p4' && target.kind === 'p4' &&
      typeof target.changelist === 'number' && item.changeList === target.changelist) &&
    (provider === 'p4' || !branch || item.targetBranch === branch)) ?? [];
  const candidates = artifacts.flatMap<MekaHostSubmitReviewCandidate>(item => {
    if (item.lastError || item.providerStateKnown !== true) return [];
    if (target.kind === 'p4') {
      if (typeof target.changelist !== 'number' || item.changeList !== target.changelist || !item.reviewId) return [];
      return [{ artifactId: item.id, label: item.title || item.externalId, reviewId: item.reviewId, targetKey: target.id }];
    }
    const identity = mekaSubmitGitArtifactIdentity(item.externalUrl);
    if (!item.sourceBranch || !identity || identity.repoKey !== item.repoKey) return [];
    return [{ artifactId: item.id, label: item.title || item.externalId, sourceBranch: item.sourceBranch,
      mergeRequestUrl: item.externalUrl, targetKey: target.id }];
  });
  const decision = submission?.nextAction;
  const applicable = !!decision && decision.provider === provider && !!repoKey && decision.repoKey === repoKey &&
    (provider === 'p4' || (!!branch && decision.targetBranch === branch));
  const append = applicable && decision.mode === 'append'
    ? candidates.find(candidate => candidate.artifactId === decision.artifactId)
    : undefined;
  if (submission?.stale || submission?.jira.error || capabilities?.[provider] !== 'configured') {
    return { mode: null, candidates: [] };
  }
  if (append) return { mode: 'append', ...append, candidates };
  if (artifacts.length || (applicable && decision.mode !== 'create' && decision.mode !== 'none')) {
    return { mode: null, candidates };
  }
  // Without a repository identity, an unrelated active artifact cannot safely
  // be assumed to belong to this target or ignored when inferring a new review.
  if (!repoKey && submission?.artifacts.some(item => item.provider === provider && item.active)) {
    return { mode: null, candidates };
  }
  return { mode: 'create', candidates };
}

export function buildMekaSubmitPrefill(input: MekaSubmitPrefillInput) {
  const { facts, hints, capabilities } = input;
  const tickets = new Map((input.tickets ?? []).map(ticket => [ticket.key, ticket]));
  for (const submission of input.submissions ?? []) {
    if (!submission.stale && !submission.jira.error) tickets.set(submission.jiraKey, {
      key: submission.jiraKey, title: submission.jira.summary, source: 'psb', url: submission.jira.url ?? undefined,
    });
  }
  const keys = mekaSubmitTicketKeys(facts, hints);
  for (const key of keys) if (!tickets.has(key)) tickets.set(key, { key, title: key, source: 'workspace' });
  const availableSubmissions = (input.submissions ?? []).filter(item => !item.stale && !item.jira.error);
  const ticket = keys.length === 1 ? tickets.get(keys[0]) ?? null
    : keys.length === 0 && availableSubmissions.length === 1 ? tickets.get(availableSubmissions[0].jiraKey) ?? null : null;
  const submission = input.submissions?.find(item => item.jiraKey === ticket?.key);
  let plan = buildMekaSubmitTargets(facts, { jiraKey: ticket?.key, touchedFiles: hints.touchedFiles });
  const available = plan.filter(target => !target.skipped && target.files.length);
  if (!hints.touchedFiles?.length && available.length === 1 && !available[0].files.some(file => file.selected)) {
    const only = available[0];
    if (only.kind !== 'p4' || typeof only.changelist === 'number') {
      plan = plan.map(target => target === only
        ? { ...target, files: target.files.map(file => ({ ...file, selected: true })) } : target);
    }
  }
  plan = detectMekaGitlinkWaitingTargets(plan);
  const gitTargets = plan.filter(target => target.kind !== 'p4' && !target.skipped && target.files.some(file => file.selected));
  const gitTypesByTarget = Object.fromEntries(plan.flatMap(target => target.kind === 'p4' ? [] : [[target.id,
    facts.git.find(item => item.instanceId === target.instanceId)?.policy.allowedTypes ?? []]]));
  const targets: MekaHostSubmitTarget[] = plan.map(target => {
    const git = target.kind === 'p4' ? undefined : facts.git.find(item => item.instanceId === target.instanceId);
    const last = target.kind === 'git' ? git?.current.lastSubmit : undefined;
    const p4Artifacts = target.kind === 'p4' && typeof target.changelist === 'number'
      ? submission?.artifacts.filter(item => item.provider === 'p4' && item.changeList === target.changelist) ?? [] : [];
    const repoKey = input.repoKeys?.[target.id] ?? (p4Artifacts.length === 1 ? p4Artifacts[0].repoKey : undefined) ??
      (last?.branch && last.branch === git?.current.branch ? mekaSubmitGitArtifactIdentity(last?.mergeRequestUrl)?.repoKey : undefined);
    const selected = new Set(target.files.filter(file => file.selected).flatMap(file =>
      file.previousPath ? [file.relativePath, file.previousPath] : [file.relativePath]));
    const child = target.waitingOnSubmodules?.[0];
    return {
      targetKey: target.id, kind: target.kind, label: target.label, destination: git?.policy.targetBranch ?? target.label,
      ...(target.kind === 'p4' ? { changelist: target.changelist } : { instanceId: target.instanceId, submodulePath: target.submodulePath }),
      repoKey, skipped: target.skipped === true, skipReason: target.skipReason, autoMatchedReason: target.autoMatchedReason,
      waitingReason: target.waitingReason, ...(child ? { waitingDependency: {
        submodulePath: child, reason: target.waitingReason ?? '等待子仓合并',
        dependsOnTargetKey: plan.find(item => item.kind === 'git-submodule' && target.kind !== 'p4' &&
          item.instanceId === target.instanceId && item.submodulePath === child)?.id,
      } } : {}),
      status: target.skipped ? 'skipped' : target.waiting ? 'waiting' : selected.size ? 'ready' : 'pending',
      review: mekaReviewPolicy(target, repoKey, git?.policy.targetBranch, capabilities, submission),
      selectedPaths: [...selected],
      files: target.files.flatMap(file => {
        const entry = { action: file.action ?? 'modified', touchedBySession: file.touchedBySession,
          suggested: file.selected, ...(target.kind === 'p4' ? { changelist: target.changelist } : {}) };
        return [{ ...entry, path: file.relativePath }, ...(file.previousPath ? [{ ...entry, path: file.previousPath }] : [])];
      }),
    };
  });
  const gitAllowedTypes = mekaSubmitGitTypes(targets, gitTypesByTarget);
  const branchTypes = new Set(gitTargets.flatMap(target => {
    if (target.kind !== 'git') return [];
    const branch = facts.git.find(git => git.instanceId === target.instanceId)?.current.branch;
    const type = /^cindy-meka\/([^/]+)\//.exec(branch ?? '')?.[1];
    return type && gitAllowedTypes.includes(type) ? [type] : [];
  }));
  const [branchType] = branchTypes;
  const gitType = gitAllowedTypes.length === 1 ? gitAllowedTypes[0] : branchTypes.size === 1 ? branchType : null;
  const directory = new Map<string, MekaHostSubmitReviewer>();
  for (const person of input.people ?? []) {
    const email = mekaSubmitEmail(person.email);
    if (person.disciplines?.includes('program') && mekaEmailPattern.test(email) && email.length <= 200) {
      directory.set(email, { email, name: person.name, label: person.name || email, source: 'psb_program' });
    }
  }
  const reviewerCandidates = [...directory.values()].sort((a, b) => a.email < b.email ? -1 : a.email > b.email ? 1 : 0);
  const reviewersHint = hints.reviewersHint ?? hints.hint?.match(/[^\s,;<>，；]+@[^\s,;<>，；]+\.[a-z]{2,63}/gi) ?? [];
  const people = new Set(reviewersHint.map(hint => {
    const matches = reviewerCandidates.filter(person => person.name === hint.trim());
    return matches.length === 1 ? matches[0].email : mekaSubmitEmail(hint);
  }));
  if (!reviewersHint.length && submission && !submission.stale && !submission.jira.error) {
    for (const target of targets) {
      const review = target.review;
      if (review?.mode !== 'append') continue;
      const artifact = submission.artifacts.find(item => item.id === review.artifactId);
      for (const email of artifact?.reviewers ?? []) people.add(mekaSubmitEmail(email));
    }
  }
  const reviewers = mekaSubmitReviewers(reviewerCandidates, [...people]);
  const draft = { ticket, ticketCandidates: [...tickets.values()], targets, reviewers, reviewerCandidates, gitType, gitAllowedTypes,
    brief: hints.brief?.trim() ?? '', summary: hints.summary?.trim() || hints.brief?.trim() || ticket?.title || '',
    analysis: hints.analysis ?? null };
  return { plan, gitTypesByTarget, draft: { ...draft, ...mekaSubmitReadiness(draft) } };
}
