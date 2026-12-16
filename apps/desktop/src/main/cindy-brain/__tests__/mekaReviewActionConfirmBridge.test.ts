import { afterEach, expect, it, vi } from 'vitest';

import type { MekaReviewActionConfirmOptions, MekaReviewActionConfirmRequest, MekaReviewActionSubmissionReply,
  MekaReviewMergePreview } from '../../../shared/meka-review-submit.js';
import { MekaReviewActionConfirmBridge } from '../mekaReviewActionConfirmBridge.js';

const person = { email: 'ada@example.test', name: 'Ada' };
const previewFixture: MekaReviewMergePreview = {
  action: 'force_merge', requestedRunId: 'one', scopeDefault: 'group', isJointGroup: true, groupId: 'group', canDetachSingle: true,
  summary: { totalCount: 1, actionableCount: 1, alreadyLandedCount: 0, blockedCount: 0, unreviewedCount: 0, differentAssigneeCount: 0 },
  runs: [{ runId: 'one', revision: 2, jiraKey: 'ABC-1', displayTitle: 'World update', repoKey: 'repo', repoDisplayName: 'Game',
    remoteRepoAddress: null, targetType: 'local_p4', provider: 'p4', clNumber: 31, reviewId: null, sourceBranch: null,
    targetBranch: null, reviewUrl: null, pipelineStage: 'awaiting_merge', stageLabel: 'Awaiting merge', alreadyLanded: false,
    landedRef: null, localCheckPassed: true, unreviewedWarning: null, currentAssignee: null, isDifferentAssignee: false,
    files: [{ path: 'map.txt', action: 'edit', protectedPath: false }], totalFileCount: 1, truncated: false,
    mergeOptionDefaults: { provider: 'p4', defaultDescription: '', defaultCleanupPendingChangelist: true, defaultJobs: [] },
    preflightWarnings: [], preflightBlockers: [], canApprove: true, canForceMerge: true, canRetryMerge: false }],
};
const input: MekaReviewActionConfirmOptions = {
  reviewAction: 'force_merge', reviewTitle: 'World update', title: 'Merge now', description: 'Review the impact.',
  confirmLabel: 'Merge now', reason: { visible: true, required: true, maxLength: 24 },
  detachConfirm: { required: true, label: 'Merge separately' }, assigneePicker: { required: true },
};

function fixture(options = input) {
  const controller = new AbortController();
  let close: (() => void) | undefined;
  const unsubscribe = vi.fn();
  const target = {
    id: 41, open: vi.fn<(request: MekaReviewActionConfirmRequest) => void>(), dismiss: vi.fn(),
    onClosed(callback: () => void) { close = callback; return unsubscribe; },
  };
  const bridge = new MekaReviewActionConfirmBridge();
  const result = bridge.request(target, options, controller.signal);
  const [{ requestId }] = target.open.mock.calls[0];
  return { bridge, controller, result, requestId, target, close: () => close?.(), unsubscribe };
}

afterEach(() => vi.useRealTimers());

it('rejects the current assignee and uses the original reassignment mode through the server acknowledgment', async () => {
  const submitTarget = { runId: 'one', expectedRevision: 2 };
  const options: MekaReviewActionConfirmOptions = {
    reviewAction: 'assign_program_intervention', actionMode: 'reassign', reviewTitle: 'World update',
    title: 'Reassign', description: 'Choose another assignee.', confirmLabel: 'Reassign', submitTarget,
    assigneePicker: { required: true, preselectCurrent: false, currentEmail: ' ADA@example.test ' },
    reason: { visible: true, required: false },
  };
  const { bridge, requestId, result, target } = fixture(options);
  const pending = Promise.withResolvers<MekaReviewActionSubmissionReply>();
  const send = vi.fn<Parameters<typeof bridge.submit>[2]>(() => pending.promise);
  const reply = { requestId, cancelled: false, reason: ' On call ', assignee: { email: 'sam@example.test', name: 'Sam' } };
  expect(target.open).toHaveBeenCalledExactlyOnceWith({ ...options, requestId });
  await expect(bridge.submit(41, { ...reply, assignee: person }, send)).resolves.toEqual({ ok: false, reason: 'invalid' });
  await expect(bridge.submit(41, { ...reply, actionMode: 'reassign' }, send)).resolves.toEqual({ ok: false, reason: 'invalid' });
  expect(send).not.toHaveBeenCalled();
  const submission = bridge.submit(41, reply, send);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(submitTarget), options.reviewAction,
    { cancelled: false, actionMode: 'reassign', assignee: reply.assignee, reason: 'On call' }, expect.any(AbortSignal), expect.any(Number));
  expect(target.dismiss).not.toHaveBeenCalled();
  const run = { id: 'one', revision: 3, pipelineStage: 'awaiting_program_intervention' };
  pending.resolve({ ok: true, run });
  await expect(submission).resolves.toEqual({ ok: true, run });
  expect(target.dismiss).toHaveBeenCalledExactlyOnceWith({ requestId });
  await expect(result).resolves.toEqual({ cancelled: false, assignee: reply.assignee, reason: 'On call', executed: true, run });
});

it('locks one request per window and binds the reply to the renderer and request ID', async () => {
  const { bridge, controller, result, requestId, target, unsubscribe } = fixture();
  await expect(bridge.request(target, input, controller.signal)).resolves.toEqual({ cancelled: true });
  const reply = { requestId, cancelled: false, reason: '  Reviewed  ', assignee: person, confirmDetachGroup: true };
  expect(bridge.respond(42, reply)).toBe(false);
  expect(bridge.respond(41, { ...reply, requestId: 'unknown' })).toBe(false);
  expect(bridge.respond(41, reply)).toBe(true);
  await expect(result).resolves.toStrictEqual({ cancelled: false, reason: 'Reviewed', assignee: person, confirmDetachGroup: true });
  expect(bridge.respond(41, reply)).toBe(false);
  expect(unsubscribe).toHaveBeenCalledOnce();
});

const cancelInput: MekaReviewActionConfirmOptions = {
  reviewAction: 'cancel', reviewTitle: 'World update', title: 'Cancel review', description: 'Review the impact.',
  confirmLabel: 'Cancel review', upstreamCloseOption: { defaultChecked: true, targetType: 'psb_remote_git', reviewRef: '!42' },
};

it('ignores a close value on a non-cancel action', async () => {
  const { bridge, result, requestId } = fixture({ ...cancelInput, reviewAction: 'retry_merge' });
  expect(bridge.respond(41, { requestId, cancelled: false, closeUpstreamReview: true })).toBe(true);
  await expect(result).resolves.toStrictEqual({ cancelled: false });
});

it.each([true, false, undefined])('always closes upstream for a cancel reply carrying %s and waits for the accepted run', async closeUpstreamReview => {
  const submitTarget = { runId: 'one', expectedRevision: 2 };
  const { bridge, requestId, result, target } = fixture({ ...cancelInput, upstreamCloseOption: undefined, submitTarget });
  const run = { id: 'one', revision: 3, pipelineStage: 'completed' };
  const ack = { ok: true as const, run, outcome: 'reconciled_completed' as const };
  const error = { ok: false as const, reason: 'upstream_close_failed' as const, message: 'Swarm archive rejected' };
  const send = vi.fn<Parameters<typeof bridge.submit>[2]>().mockResolvedValueOnce(error).mockResolvedValueOnce(ack);
  const reply = { requestId, cancelled: false, closeUpstreamReview };
  expect(bridge.respond(41, reply)).toBe(false);
  await expect(bridge.submit(41, reply, send)).resolves.toEqual(error);
  expect(target.dismiss).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(submitTarget), 'cancel',
    { cancelled: false, closeUpstreamReview: true }, expect.any(AbortSignal), expect.any(Number));
  await expect(bridge.submit(41, reply, send)).resolves.toEqual(ack);
  expect(target.dismiss).toHaveBeenCalledExactlyOnceWith({ requestId });
  await expect(result).resolves.toStrictEqual({ cancelled: false, closeUpstreamReview: true, executed: true, run, outcome: ack.outcome });
});

it.each([
  { reason: '   ' }, { reason: 'a'.repeat(25) }, { assignee: null }, { confirmDetachGroup: false },
])('fails closed for a reply with unmet requirements (%s)', async (changes) => {
  const { bridge, result, requestId } = fixture();
  expect(bridge.respond(41, { requestId, cancelled: false, reason: 'Reviewed', assignee: person, confirmDetachGroup: true, ...changes })).toBe(true);
  await expect(result).resolves.toEqual({ cancelled: true });
});

it.each([
  { provider: 'p4', mergeOptions: { p4: { cleanupPendingChangelist: false, commitDescription: 'New description\n', jobs: [] } } },
  { provider: 'gitlab', mergeOptions: { gitlab: { commitMessage: '', squash: true, removeSourceBranch: false } } },
] as const)('preserves explicit merge choices for the hosted provider $provider', async ({ provider, mergeOptions }) => {
  const { bridge, requestId, result } = fixture({ ...input, mergeOptionsEditor: { provider } });
  const submitted = provider === 'p4' ? { p4: { ...mergeOptions.p4, fixStatus: '   ' } } : mergeOptions;
  expect(bridge.respond(41, { requestId, cancelled: false, reason: 'Reviewed', assignee: person, confirmDetachGroup: true, mergeOptions: submitted })).toBe(true);
  await expect(result).resolves.toStrictEqual({ cancelled: false, reason: 'Reviewed', assignee: person, confirmDetachGroup: true, mergeOptions });
});

it('binds preview loads to the waiting window and rejects confirmation against a replaced preview', async () => {
  const { bridge, requestId, result } = fixture({ ...input, mergePreviewTarget: { runId: 'one', expectedRevision: 2 } });
  expect(bridge.beginPreview(42, requestId)).toBeNull();
  const old = bridge.beginPreview(41, requestId)!;
  const latest = bridge.beginPreview(41, requestId)!;
  expect(old.signal.aborted).toBe(true);
  const preview = structuredClone(previewFixture);
  expect(old.accept(preview)).toBe(false);
  expect(latest.accept(preview)).toBe(true);
  expect(bridge.fileDiffTarget(42, requestId, 'one', 'map.txt')).toBeNull();
  expect(bridge.fileDiffTarget(41, requestId, 'other', 'map.txt')).toBeNull();
  expect(bridge.fileDiffTarget(41, requestId, 'one', 'other.txt')).toBeNull();
  expect(bridge.fileDiffTarget(41, requestId, 'one', 'map.txt')).toMatchObject({ input: { runId: 'one', path: 'map.txt' },
    signal: latest.signal });
  expect(bridge.respond(41, { requestId, cancelled: false, reason: 'Reviewed', assignee: person, scope: 'group',
    expectedRevisions: { one: 3 }, perRunMergeOptions: { one: { p4: {} } },
  })).toBe(true);
  await expect(result).resolves.toStrictEqual({ cancelled: true });
  expect(latest.signal.aborted).toBe(true);
  expect(bridge.fileDiffTarget(41, requestId, 'one', 'map.txt')).toBeNull();
});

it('cancels when the submitted options do not match the hosted provider', async () => {
  const { bridge, requestId, result } = fixture({ ...input, mergeOptionsEditor: { provider: 'p4' } });
  expect(bridge.respond(41, { requestId, cancelled: false, reason: 'Reviewed', assignee: person, confirmDetachGroup: true,
    mergeOptions: { gitlab: { squash: true } } })).toBe(true);
  await expect(result).resolves.toStrictEqual({ cancelled: true });
});

it('binds a native write to the latest confirmed revision and settles only after acceptance', async () => {
  const targetRun = { runId: 'one', expectedRevision: 2 };
  const { bridge, requestId, result, target } = fixture({ ...input, submitTarget: targetRun, mergePreviewTarget: targetRun });
  const current = bridge.beginPreview(41, requestId, true)!;
  expect(current.accept({ ...previewFixture,
    runs: [{ ...previewFixture.runs[0], revision: 3, canForceMerge: false, singleCanForceMerge: true,
      preflightBlockers: ['Group blocked'], singlePreflightBlockers: [] }],
  })).toBe(true);
  const reply = { requestId, cancelled: false, reason: 'Reviewed', assignee: person, scope: 'single', confirmDetachGroup: true,
    expectedRevisions: { one: 3 }, perRunMergeOptions: {} };
  const run = { id: 'one', revision: 4, pipelineStage: 'auto_submitting' };
  const send = vi.fn<Parameters<typeof bridge.submit>[2]>().mockResolvedValueOnce({ ok: false, reason: 'conflict' }).mockResolvedValueOnce({ ok: true, run });
  expect(bridge.respond(41, reply)).toBe(false);
  await expect(bridge.submit(42, reply, send)).resolves.toEqual({ ok: false, reason: 'invalid' });
  await expect(bridge.submit(41, reply, send)).resolves.toEqual({ ok: false, reason: 'conflict' });
  expect(target.dismiss).not.toHaveBeenCalled();
  await expect(bridge.submit(41, reply, send)).resolves.toEqual({ ok: true, run });
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ runId: 'one', expectedRevision: 3 }), 'force_merge',
    expect.objectContaining({ scope: 'single', expectedRevisions: { one: 3 } }), expect.any(AbortSignal), expect.any(Number));
  await expect(result).resolves.toMatchObject({ cancelled: false, executed: true, run });
  expect(target.dismiss).toHaveBeenCalledExactlyOnceWith({ requestId });
});

it('blocks dispatch after the panel deadline even before its timer fires', async () => {
  vi.useFakeTimers();
  const deadlineAt = Date.now() + 1_000;
  const { bridge, requestId, result, controller } = fixture({ ...input, submitTarget: { runId: 'one', expectedRevision: 2 }, deadlineAt });
  vi.setSystemTime(deadlineAt + 1);
  const send = vi.fn<Parameters<typeof bridge.submit>[2]>();
  await expect(bridge.submit(41, { requestId, cancelled: false, reason: 'Reviewed', assignee: person, confirmDetachGroup: true }, send))
    .resolves.toEqual({ ok: false, reason: 'timeout' });
  expect(send).not.toHaveBeenCalled();
  controller.abort();
  await expect(result).resolves.toEqual({ cancelled: true });
});

it.each(['cancel', 'window closed', 'account changed', 'timeout'] as const)('settles and removes listeners on %s', async (ending) => {
  vi.useFakeTimers();
  const { bridge, controller, result, requestId, target, close, unsubscribe } = fixture();
  if (ending === 'cancel') expect(bridge.respond(41, { requestId, cancelled: true })).toBe(true);
  if (ending === 'window closed') close();
  if (ending === 'account changed') controller.abort();
  if (ending === 'timeout') {
    await vi.advanceTimersByTimeAsync(179_999);
    expect(target.dismiss).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
  }
  const timeoutResult = ending === 'timeout' ? { timedOut: true } : {};
  await expect(result).resolves.toEqual({ cancelled: true, ...timeoutResult });
  expect(target.dismiss.mock.calls).toEqual(ending === 'cancel' ? [] : [[{ requestId, ...timeoutResult }]]);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  expect(bridge.respond(41, { requestId, cancelled: true })).toBe(false);
});
