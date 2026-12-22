import { toStructuredSubmitError } from '../../shared/meka-submit-error.js';
import { z } from 'zod';
import { nudgeMekaAutoReviewScheduler } from './mekaAutoReviewRuntime.js';

import { createIpcError, isIpcError } from '../../shared/ipc-errors.js';
import { MEKA_REVIEW_ACTION_BODY_MAX_BYTES, MEKA_REVIEW_MERGE_ACTIONS, MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH, MEKA_REVIEW_MERGE_FIX_STATUS_MAX_LENGTH,
  MEKA_REVIEW_MERGE_JOB_MAX_LENGTH, MEKA_REVIEW_MERGE_JOBS_MAX_COUNT, MEKA_REVIEW_MERGE_RUN_MAX_COUNT, safeMekaReviewJiraUrl,
  type MekaReviewActionConfirmOptions, type MekaReviewActionSubmission, type MekaReviewActionSubmissionReply,
  type MekaReviewFileDiffResponse, type MekaReviewMergeAction, type MekaReviewMergePreview, type MekaReviewMergePreviewTarget } from '../../shared/meka-review-submit.js';
import { createMekaTraceId, mekaBearerHttpFailure, mekaCancelResponse, mekaReadJson,
  readMekaPsbModelScope, requestMekaPsbWithRefresh, type MekaPsbModelAccessDeps } from './mekaPsbModelAccess.js';
import { observeMekaPsbRequest } from './mekaReviewEventRing.js';
import { cancelledReviewMessage, readPsbReviewError, readPsbReviewFailure } from './mekaReviewErrorText.js';

export const mergeRunIdSchema = z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/u).refine(id =>
  id !== '__proto__' && id !== 'constructor' && id !== 'prototype');
export const mergeFilePathSchema = z.string().min(1).max(4096).regex(/^[^\p{Cc}]+$/u).refine(path => path.trim().length > 0);

const label = z.string().max(1024);
const detail = z.string().max(4096);
const count = z.int().nonnegative();
const jiraUrl = z.unknown().transform(safeMekaReviewJiraUrl).optional();
const mergePreviewSchema = z.object({
  action: z.enum(MEKA_REVIEW_MERGE_ACTIONS), requestedRunId: mergeRunIdSchema, jiraUrl,
  scopeDefault: z.enum(['group', 'single']), isJointGroup: z.boolean(), groupId: label.nullable(), canDetachSingle: z.boolean(),
  summary: z.object({ totalCount: count, actionableCount: count, alreadyLandedCount: count,
    blockedCount: count, unreviewedCount: count, differentAssigneeCount: count }),
  runs: z.array(z.object({
    runId: mergeRunIdSchema, revision: z.int().positive(), jiraKey: label, jiraUrl, displayTitle: label,
    repoKey: label, repoDisplayName: label, remoteRepoAddress: detail.nullable(),
    targetType: z.enum(['local_p4', 'psb_remote_p4', 'psb_remote_git', 'mcpr_remote_git']), provider: z.enum(['p4', 'gitlab']),
    clNumber: z.int().positive().nullable(), reviewId: label.nullable(), sourceBranch: label.nullable(),
    targetBranch: label.nullable(), reviewUrl: detail.nullable(),
    pipelineStage: label, stageLabel: label, alreadyLanded: z.boolean(), landedRef: label.nullable(),
    localCheckPassed: z.boolean(), unreviewedWarning: detail.nullable(), isDifferentAssignee: z.boolean(),
    currentAssignee: z.object({ email: z.string().max(254), name: label }).nullable(),
    files: z.array(z.object({ path: detail, action: z.enum(['add', 'edit', 'delete', 'rename', 'unknown']),
      protectedPath: z.boolean() })).max(2000),
    totalFileCount: count, truncated: z.boolean(),
    mergeOptionDefaults: z.discriminatedUnion('provider', [
      z.object({ provider: z.literal('p4'), defaultDescription: z.string().max(MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH),
        defaultCleanupPendingChangelist: z.boolean(), defaultJobs: z.array(z.string().min(1).max(MEKA_REVIEW_MERGE_JOB_MAX_LENGTH)).max(MEKA_REVIEW_MERGE_JOBS_MAX_COUNT),
        defaultFixStatus: z.string().max(MEKA_REVIEW_MERGE_FIX_STATUS_MAX_LENGTH).optional() }),
      z.object({ provider: z.literal('gitlab'), defaultCommitMessage: z.string().max(MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH),
        defaultSquash: z.boolean(), defaultRemoveSourceBranch: z.boolean() }),
    ]),
    preflightWarnings: z.array(detail), preflightBlockers: z.array(detail),
    canApprove: z.boolean(), canForceMerge: z.boolean(), canRetryMerge: z.boolean(),
    singleCanApprove: z.boolean().optional(), singleCanForceMerge: z.boolean().optional(), singleCanRetryMerge: z.boolean().optional(),
    singlePreflightWarnings: z.array(detail).optional(), singlePreflightBlockers: z.array(detail).optional(),
  })).min(1).max(MEKA_REVIEW_MERGE_RUN_MAX_COUNT),
});

type RunTarget = Pick<MekaReviewMergePreviewTarget, 'runId' | 'psbOrigin'>;
const unavailable = () => createIpcError('MEKA_REVIEW_UNAVAILABLE', '暂时无法读取提审信息，请稍后重试。');

async function readRunReviewData(deps: MekaPsbModelAccessDeps, input: RunTarget,
  endpoint: 'merge-preview' | 'file-diff', query: Record<string, string>, budget: number, cancelSignal: AbortSignal): Promise<unknown> {
  const scope = readMekaPsbModelScope(deps);
  const authRequired = () => createIpcError('MEKA_REVIEW_AUTH_REQUIRED', '请先登录并授权 Meka 提审。');
  if (!('key' in scope)) throw authRequired();
  if (input.psbOrigin !== undefined && input.psbOrigin !== scope.origin) {
    throw createIpcError('MEKA_REVIEW_INVALID_INPUT', '当前提审账号或服务地址已变化，请重新打开。');
  }
  const parsedRunId = mergeRunIdSchema.safeParse(input.runId);
  if (!parsedRunId.success) throw createIpcError('MEKA_REVIEW_INVALID_INPUT', '提审编号无效。');
  const runId = parsedRunId.data;
  const url = new URL('/api/auto-review/runs/' + encodeURIComponent(runId) + '/' + endpoint, scope.origin);
  url.search = new URLSearchParams(query).toString();
  const signal = AbortSignal.any([cancelSignal, AbortSignal.timeout(12_000)]);
  const isCurrent = () => {
    const latest = readMekaPsbModelScope(deps);
    return !signal.aborted && 'key' in latest && latest.key === scope.key;
  };
  try {
    const traceId = createMekaTraceId();
    const response = await observeMekaPsbRequest('psb-' + endpoint, traceId,
      () => requestMekaPsbWithRefresh(deps, scope, url, signal, () => {}, undefined, traceId), { reviewRunId: runId, signal });
    if (!response) throw authRequired();
    try {
      const failure = mekaBearerHttpFailure(response, url);
      if (failure) {
        if (failure === 'redirect') throw unavailable();
        const details = await readPsbReviewError(response, 'preflight');
        signal.throwIfAborted();
        if (!isCurrent()) throw unavailable();
        const error = failure === 'forbidden' || failure === 'unauthorized' ? authRequired() : unavailable();
        throw Object.assign(details?.message ? createIpcError(error.code, details.message) : error, {
          psbCode: details.psbCode, detailsCode: details.detailsCode, details: details.structuredError,
        });
      }
      const payload = await mekaReadJson(response, budget);
      if (!isCurrent()) throw unavailable();
      return payload;
    } finally { mekaCancelResponse(response); }
  } catch (error) {
    if (cancelSignal.aborted) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', cancelledReviewMessage);
    if (signal.aborted && signal.reason?.name === 'TimeoutError') throw createIpcError('MEKA_REVIEW_TIMEOUT', '读取提审信息超时，请重试。');
    if (isIpcError(error)) throw error;
    const details = toStructuredSubmitError(error, { code: 'PSB_MERGE_PREVIEW_FAILED', layer: 'psb',
      stage: 'preflight', summary: 'PSB did not return a readable merge preview' });
    throw Object.assign(createIpcError('MEKA_REVIEW_UNAVAILABLE', details.summary), { details });
  }
}

export async function fetchMekaReviewMergePreview(deps: MekaPsbModelAccessDeps,
  input: RunTarget & { action: MekaReviewMergeAction }, signal: AbortSignal): Promise<MekaReviewMergePreview> {
  const raw = await readRunReviewData(deps, input, 'merge-preview', { action: input.action }, 2 * 1024 * 1024, signal);
  const parsed = z.object({ data: mergePreviewSchema }).safeParse(raw);
  if (!parsed.success) throw unavailable();
  const preview = parsed.data.data;
  const ids = new Set(preview.runs.map(run => run.runId));
  if (preview.requestedRunId !== input.runId || preview.action !== input.action || !ids.has(input.runId) ||
      ids.size !== preview.runs.length || preview.summary.totalCount !== ids.size ||
      (preview.isJointGroup ? preview.scopeDefault !== 'group' : preview.scopeDefault !== 'single' || ids.size !== 1) ||
      preview.runs.some(run => run.mergeOptionDefaults.provider !== run.provider)) throw unavailable();
  return preview;
}

const diffResponseSchema = z.object({ data: z.object({
  path: mergeFilePathSchema, diff: z.string(), truncated: z.boolean(), binary: z.boolean(),
}) });

export async function fetchMekaReviewFileDiff(deps: MekaPsbModelAccessDeps,
  input: RunTarget & { path: string }, signal: AbortSignal): Promise<MekaReviewFileDiffResponse> {
  const parsedPath = mergeFilePathSchema.safeParse(input.path);
  if (!parsedPath.success) throw createIpcError('MEKA_REVIEW_INVALID_INPUT', 'Invalid review file path');
  const path = parsedPath.data;
  const raw = await readRunReviewData(deps, input, 'file-diff', { path }, 800 * 1024, signal);
  const parsed = diffResponseSchema.safeParse(raw);
  if (!parsed.success || parsed.data.data.path !== path) throw unavailable();
  const { diff, truncated, binary } = parsed.data.data;
  return { diff, truncated, binary };
}

const actionResultSchema = z.object({ data: z.object({ run: z.looseObject({
  id: mergeRunIdSchema, revision: z.int().positive(), pipelineStage: label,
}), outcome: label.optional(), upstreamCloseResult: z.unknown().optional() }) });

const upstreamCloseResultSchema = z.object({ status: label, errorMessage: z.unknown().optional(), details: z.unknown().optional() });

export async function submitMekaReviewAction(deps: MekaPsbModelAccessDeps,
  target: MekaReviewMergePreviewTarget, action: MekaReviewActionConfirmOptions['reviewAction'],
  confirmation: MekaReviewActionSubmission,
  cancelSignal: AbortSignal, deadlineAt: number): Promise<MekaReviewActionSubmissionReply> {
  const scope = readMekaPsbModelScope(deps);
  if (!('key' in scope) || (target.psbOrigin !== undefined && target.psbOrigin !== scope.origin)) return { ok: false, reason: 'forbidden' };
  if (cancelSignal.aborted) return { ok: false, reason: 'timeout', cancelled: true };
  if (deadlineAt <= Date.now()) return { ok: false, reason: 'timeout' };
  const parsedRunId = mergeRunIdSchema.safeParse(target.runId);
  if (!parsedRunId.success) return { ok: false, reason: 'invalid' };
  const signal = AbortSignal.any([cancelSignal, AbortSignal.timeout(Math.max(1, Math.min(20_000, deadlineAt - Date.now())))]);
  const { actionMode: mode, assignee, scope: mergeScope, confirmDetachGroup, mergeOptions, expectedRevisions, perRunMergeOptions } = confirmation;
  const reason = confirmation.reason?.trim();
  const body = JSON.stringify({ action, expectedRevision: target.expectedRevision, ...(mode && { mode }), ...(reason && { reason }), assignee: assignee ?? undefined,
    scope: mergeScope, confirmDetachGroup, mergeOptions, expectedRevisions, perRunMergeOptions,
    ...(action === 'cancel' && { closeUpstreamReview: true }) });
  if (Buffer.byteLength(body) > MEKA_REVIEW_ACTION_BODY_MAX_BYTES) return { ok: false, reason: 'too_large' };
  const url = new URL('/api/auto-review/runs/' + encodeURIComponent(parsedRunId.data) + '/actions', scope.origin);
  try {
    const traceId = createMekaTraceId();
    const response = await observeMekaPsbRequest('psb-review-action', traceId,
      () => requestMekaPsbWithRefresh(deps, scope, url, signal, () => {
        if (Date.now() >= deadlineAt) throw new Error('Review confirmation expired');
      }, body, traceId), { reviewRunId: target.runId, signal });
    if (!response) return { ok: false, reason: 'forbidden' };
    try {
      const failure = mekaBearerHttpFailure(response, url);
      if (failure === 'redirect') return { ok: false, reason: 'unavailable' };
      if (failure) {
        const details = await readPsbReviewError(response, 'publish');
        signal.throwIfAborted();
        const latest = readMekaPsbModelScope(deps);
        if (!('key' in latest) || latest.key !== scope.key) return { ok: false, reason: 'unavailable' };
        const code = details?.detailsCode ?? details?.psbCode;
        return { ok: false, reason: action === 'cancel' && code?.includes('UPSTREAM') && code.includes('CLOSE') ? 'upstream_close_failed'
          : response.status === 409 ? 'conflict' : response.status === 413 ? 'too_large'
          : response.status === 400 || response.status === 422 ? 'invalid'
            : response.status === 401 || response.status === 403 ? 'forbidden' : 'unavailable',
          message: details.message, errorDetails: details.structuredError, ...(code && { code }) };
      }
      const parsed = actionResultSchema.safeParse(await mekaReadJson(response, 2 * 1024 * 1024));
      const latest = readMekaPsbModelScope(deps);
      if (signal.aborted || !('key' in latest) || latest.key !== scope.key) return { ok: false, reason: 'unavailable' };
      if (!parsed.success) throw parsed.error;
      const { run, outcome, upstreamCloseResult } = parsed.data.data;
      if (run.id !== target.runId) throw new Error('PSB action receipt references a different review run');
      if (['assign_local_check', 'claim_local_check', 'resume_local', 'retry_local_check'].includes(action)) nudgeMekaAutoReviewScheduler();
      if (action === 'cancel') {
        if (run.revision < target.expectedRevision) return { ok: false, reason: 'unavailable' };
        if (run.pipelineStage === 'completed') return { ok: true, run, outcome: 'reconciled_completed' };
        const close = upstreamCloseResultSchema.safeParse(upstreamCloseResult ?? run.upstreamCloseResult).data;
        if (close?.status === 'failed') {
          const { detailsCode, psbCode, message, structuredError } = readPsbReviewFailure({
            message: close.errorMessage, details: close.details,
          }, 'publish');
          return { ok: false, reason: 'upstream_close_failed', code: detailsCode ?? psbCode,
            message: close.errorMessage || detailsCode || psbCode ? message : undefined, errorDetails: structuredError };
        }
        if (run.pipelineStage !== 'cancelled' || outcome === 'reconciled_completed') {
          return { ok: false, reason: 'unavailable' };
        }
      }
      return { ok: true, run };
    } finally { mekaCancelResponse(response); }
  } catch (error) {
    if (cancelSignal.aborted) return { ok: false, reason: 'timeout', cancelled: true };
    const timedOut = signal.aborted || Date.now() >= deadlineAt;
    const errorDetails = toStructuredSubmitError(error, { code: timedOut ? 'PSB_ACTION_TIMEOUT' : 'PSB_ACTION_FAILED',
      layer: 'psb', stage: 'publish', summary: 'PSB did not confirm the requested review action', recoveryStrategy: 'readonly_reconcile' });
    return { ok: false, reason: timedOut ? 'timeout' : 'unavailable', message: errorDetails.summary, errorDetails };
  }
}
