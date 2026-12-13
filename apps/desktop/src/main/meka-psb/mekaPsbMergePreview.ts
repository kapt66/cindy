import { z } from 'zod';

import { createIpcError, isIpcError } from '../../shared/ipc-errors.js';
import { MEKA_REVIEW_MERGE_ACTIONS, MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH, MEKA_REVIEW_MERGE_FIX_STATUS_MAX_LENGTH,
  MEKA_REVIEW_MERGE_JOB_MAX_LENGTH, MEKA_REVIEW_MERGE_JOBS_MAX_COUNT, MEKA_REVIEW_MERGE_RUN_MAX_COUNT,
  type MekaReviewMergeAction, type MekaReviewMergePreview, type MekaReviewMergePreviewTarget } from '../../shared/meka-review-submit.js';
import { invalidateMekaPsbModelToken, mekaBearerHttpFailure, mekaCancelResponse, mekaReadJson, mekaToken,
  readMekaPsbModelScope, readMekaPsbModelToken, requestMekaBearerJson, type MekaPsbModelAccessDeps } from './mekaPsbModelAccess.js';

export const mergeRunIdSchema = z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/u).refine(id =>
  id !== '__proto__' && id !== 'constructor' && id !== 'prototype');

const label = z.string().max(1024);
const detail = z.string().max(4096);
const count = z.int().nonnegative();
const mergePreviewSchema = z.object({
  action: z.enum(MEKA_REVIEW_MERGE_ACTIONS), requestedRunId: mergeRunIdSchema,
  scopeDefault: z.enum(['group', 'single']), isJointGroup: z.boolean(), groupId: label.nullable(), canDetachSingle: z.boolean(),
  summary: z.object({ totalCount: count, actionableCount: count, alreadyLandedCount: count,
    blockedCount: count, unreviewedCount: count, differentAssigneeCount: count }),
  runs: z.array(z.object({
    runId: mergeRunIdSchema, revision: z.int().positive(), jiraKey: label, displayTitle: label,
    repoKey: label, repoDisplayName: label, remoteRepoAddress: detail.nullable(),
    targetType: z.enum(['local_p4', 'psb_remote_git', 'mcpr_remote_git']), provider: z.enum(['p4', 'gitlab']),
    clNumber: z.int().positive().nullable(), reviewId: label.nullable(), sourceBranch: label.nullable(),
    targetBranch: label.nullable(), reviewUrl: detail.nullable(),
    pipelineStage: label, stageLabel: label, alreadyLanded: z.boolean(), landedRef: label.nullable(),
    localCheckPassed: z.boolean(), unreviewedWarning: detail.nullable(), isDifferentAssignee: z.boolean(),
    currentAssignee: z.object({ email: z.string().max(254), name: label }).nullable(),
    files: z.array(z.object({ path: detail, action: z.enum(['add', 'edit', 'delete', 'rename', 'unknown']),
      protectedPath: z.boolean() })).max(200),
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
  })).min(1).max(MEKA_REVIEW_MERGE_RUN_MAX_COUNT),
});

export async function fetchMekaReviewMergePreview(deps: MekaPsbModelAccessDeps,
  input: Pick<MekaReviewMergePreviewTarget, 'runId' | 'psbOrigin'> & { action: MekaReviewMergeAction },
  cancelSignal: AbortSignal): Promise<MekaReviewMergePreview> {
  const scope = readMekaPsbModelScope(deps);
  const authRequired = () => createIpcError('MEKA_REVIEW_AUTH_REQUIRED', 'Sign in to view the merge preview');
  if (!('key' in scope)) throw authRequired();
  if (input.psbOrigin !== undefined && input.psbOrigin !== scope.origin) {
    throw createIpcError('MEKA_REVIEW_INVALID_INPUT', 'Review account or server changed');
  }
  const runId = mergeRunIdSchema.parse(input.runId);
  const url = new URL('/api/auto-review/runs/' + encodeURIComponent(runId) + '/merge-preview', scope.origin);
  url.searchParams.set('action', input.action);
  const signal = AbortSignal.any([cancelSignal, AbortSignal.timeout(12_000)]);
  const isCurrent = () => {
    const latest = readMekaPsbModelScope(deps);
    return !signal.aborted && 'key' in latest && latest.key === scope.key;
  };
  const unavailable = () => createIpcError('MEKA_REVIEW_UNAVAILABLE', 'Could not load the merge preview');
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!isCurrent()) throw unavailable();
      const token = await readMekaPsbModelToken(deps, scope);
      if (!isCurrent()) throw unavailable();
      if (!token.ok || !mekaToken(token.token)) throw authRequired();
      const response = await requestMekaBearerJson(deps.fetch, url, 'GET', token.token, signal);
      const failure = mekaBearerHttpFailure(response, url);
      if (!isCurrent() || failure) {
        mekaCancelResponse(response);
        if (!isCurrent()) throw unavailable();
        if (failure === 'unauthorized' && attempt === 0) {
          invalidateMekaPsbModelToken(deps, scope, token.token);
          continue;
        }
        if (failure === 'forbidden' || failure === 'unauthorized') throw authRequired();
        throw unavailable();
      }
      const parsed = z.object({ data: mergePreviewSchema }).safeParse(await mekaReadJson(response, 512_000));
      if (!isCurrent() || !parsed.success) throw unavailable();
      const preview = parsed.data.data;
      const ids = new Set(preview.runs.map(run => run.runId));
      if (preview.requestedRunId !== runId || preview.action !== input.action || !ids.has(runId) ||
          ids.size !== preview.runs.length || preview.summary.totalCount !== ids.size ||
          (preview.isJointGroup ? preview.scopeDefault !== 'group' : preview.scopeDefault !== 'single' || ids.size !== 1) ||
          preview.runs.some(run => run.mergeOptionDefaults.provider !== run.provider)) throw unavailable();
      return preview;
    }
  } catch (error) {
    if (isIpcError(error)) throw error;
  }
  throw unavailable();
}
