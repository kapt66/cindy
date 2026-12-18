import { z } from 'zod';
import { createIpcError } from '../../shared/ipc-errors.js';
import { redactSubmitErrorText, SubmitError } from '../../shared/meka-submit-error.js';
import { MEKA_REVIEW_JIRA_CONTEXT_MAX_SELECTION, MEKA_REVIEW_JIRA_CONTEXT_SOURCES, type MekaReviewJiraContextOptions } from '../../shared/meka-review-submit.js';
import { mekaBearerHttpFailure, mekaCancelResponse, mekaReadJson, readMekaPsbModelScope, requestMekaPsbWithRefresh, type MekaPsbModelAccessDeps } from './mekaPsbModelAccess.js';
import { readPsbReviewError } from './mekaReviewErrorText.js';

const contextKey = z.string().min(1).max(1024).regex(/^[^\p{Cc}]+$/u);
export const jiraContextKeys = z.array(contextKey).max(MEKA_REVIEW_JIRA_CONTEXT_MAX_SELECTION)
  .refine(keys => new Set(keys).size === keys.length);
const candidate = z.object({
  contextKey, kind: z.enum(['gitlab_mr', 'p4_swarm']), source: z.enum(MEKA_REVIEW_JIRA_CONTEXT_SOURCES),
  runId: z.string().nullable(), repoKey: z.string(), externalId: z.string(), anchorLabel: z.string(), title: z.string(),
  url: z.string().nullable(), submitterName: z.string().nullable(), submitterEmail: z.string().nullable(),
  pipelineStage: z.string().nullable(), stageLabel: z.string().nullable(), updatedAt: z.number().nullable(),
  isPrimaryTarget: z.boolean(), isExplicitRelated: z.boolean(),
});
const selection = z.object({
  mode: z.literal('explicit'), selectedKeys: jiraContextKeys, updatedAt: z.number(),
  updatedBy: z.object({ email: z.string(), name: z.string() }),
});
const context = z.object({
  runId: z.string(), projectKey: z.string(), jiraKey: z.string(), maxSelection: z.literal(MEKA_REVIEW_JIRA_CONTEXT_MAX_SELECTION),
  needsConfirmation: z.boolean(), primary: candidate.nullable(), candidates: z.array(candidate),
  selection: selection.nullable(), defaultSuggestedKeys: jiraContextKeys,
  summary: z.object({ totalCandidates: z.int().nonnegative(), gitCount: z.int().nonnegative(), p4Count: z.int().nonnegative(),
    repos: z.array(z.object({ repoKey: z.string(), kind: candidate.shape.kind, count: z.int().nonnegative() })) }),
}).refine(data => !data.candidates.some(row => row.isPrimaryTarget || row.contextKey === data.primary?.contextKey),
  { path: ['candidates'], message: 'Candidates must exclude the primary review' })
  .refine(data => new Set(data.candidates.map(row => row.contextKey)).size === data.candidates.length,
    { path: ['candidates'], message: 'Candidate context keys must be unique' });
const updated = z.object({ run: z.looseObject({ id: z.string() }), selection, claimed: z.boolean().optional() });

export function createMekaPsbReviewClient(deps: MekaPsbModelAccessDeps, input: MekaReviewJiraContextOptions, isCurrent: () => boolean) {
  const scope = readMekaPsbModelScope(deps);
  const unavailable = () => createIpcError('MEKA_REVIEW_AUTH_REQUIRED', '请重新登录并打开 Jira 审查范围选择。');
  const assertCurrent = () => {
    const latest = readMekaPsbModelScope(deps);
    if (!isCurrent() || !('key' in scope) || !('key' in latest) || latest.key !== scope.key) throw unavailable();
  };
  async function request<T>(endpoint: 'jira-context' | 'jira-context-selection', schema: z.ZodType<T>, cancel: AbortSignal, body?: object) {
    if (!('key' in scope)) throw unavailable();
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(body ? 25_000 : 12_000)]);
    const url = new URL('/api/auto-review/runs/' + encodeURIComponent(input.runId) + '/' + endpoint, scope.origin);
    let response: Response | null = null;
    try {
      response = await requestMekaPsbWithRefresh(deps, scope, url, signal, assertCurrent,
        body === undefined ? undefined : JSON.stringify(body), undefined, body && 'PUT');
      if (!response) throw unavailable();
      const failure = mekaBearerHttpFailure(response, url);
      if (failure === 'redirect') throw createIpcError('MEKA_REVIEW_UNAVAILABLE', 'PSB 返回了意外重定向。');
      if (failure) {
        const { structuredError } = await readPsbReviewError(response, 'preflight');
        assertCurrent();
        throw new SubmitError(structuredError);
      }
      const result = z.object({ data: schema }).safeParse(await mekaReadJson(response, 4 * 1024 * 1024));
      assertCurrent();
      signal.throwIfAborted();
      if (!result.success) {
        const issues = result.error.issues.slice(0, 3).map(issue => issue.path.join('.') + ': ' + issue.message).join('；');
        throw createIpcError('MEKA_REVIEW_UNAVAILABLE',
          'PSB 返回的 Jira 审查范围数据结构不匹配（' + redactSubmitErrorText(issues) + '）。请确认 CindyMeka 与 PSB 服务端版本已同步更新后重试。');
      }
      return result.data.data;
    } finally {
      if (response) mekaCancelResponse(response);
    }
  }
  return {
    async load(signal: AbortSignal) {
      const data = await request('jira-context', context, signal);
      if (data.runId !== input.runId) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', 'PSB 返回了其他提审的审查范围。');
      return data;
    },
    async save(selectedKeys: string[], signal: AbortSignal, options?: { reason?: string }) {
      const { expectedRevision, claimIfUnassigned, takeoverAssignee, resumeIfPaused } = input;
      const reason = options?.reason?.trim() || undefined;
      const data = await request('jira-context-selection', updated, signal, {
        selectedKeys, expectedRevision, claimIfUnassigned,
        ...(takeoverAssignee !== undefined && { takeoverAssignee }),
        resumeIfPaused,
        ...(reason && { reason }),
      });
      if (data.run.id !== input.runId) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', 'PSB 返回了其他提审的确认结果。');
      const accepted = data.selection.selectedKeys;
      if (accepted.length !== selectedKeys.length || !selectedKeys.every(key => accepted.includes(key))) {
        throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', 'PSB 保存的范围与勾选项不一致，请刷新后核对。');
      }
      return data;
    },
  };
}
