import { afterEach, expect, it, vi } from 'vitest';

import type { MekaReviewActionConfirmOptions, MekaReviewActionConfirmRequest, MekaReviewMergePreview } from '../../../shared/meka-review-submit.js';
import { MekaReviewActionConfirmBridge } from '../mekaReviewActionConfirmBridge.js';

const person = { email: 'ada@example.test', name: 'Ada' };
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
  const preview = {
    action: 'force_merge', requestedRunId: 'one', scopeDefault: 'group', isJointGroup: true,
    runs: [{ runId: 'one', revision: 2, provider: 'p4', canForceMerge: true, alreadyLanded: false, preflightBlockers: [],
      files: [{ path: 'map.txt', action: 'edit', protectedPath: false }] }],
  } as MekaReviewMergePreview;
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
  await expect(result).resolves.toEqual({ cancelled: true });
  expect(target.dismiss.mock.calls).toEqual(ending === 'cancel' ? [] : [[requestId]]);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  expect(bridge.respond(41, { requestId, cancelled: true })).toBe(false);
});
