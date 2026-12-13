import { afterEach, expect, it, vi } from 'vitest';

import type { MekaReviewActionConfirmOptions, MekaReviewActionConfirmRequest } from '../../../shared/meka-review-submit.js';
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
  { provider: 'p4', mergeOptions: { p4: { cleanupPendingChangelist: false, commitDescription: 'New description\n', jobs: [], fixStatus: '' } } },
  { provider: 'gitlab', mergeOptions: { gitlab: { commitMessage: '', squash: true, removeSourceBranch: false } } },
] as const)('preserves explicit merge choices for the hosted provider $provider', async ({ provider, mergeOptions }) => {
  const { bridge, requestId, result } = fixture({ ...input, mergeOptionsEditor: { provider } });
  expect(bridge.respond(41, { requestId, cancelled: false, reason: 'Reviewed', assignee: person, confirmDetachGroup: true, mergeOptions })).toBe(true);
  await expect(result).resolves.toStrictEqual({ cancelled: false, reason: 'Reviewed', assignee: person, confirmDetachGroup: true, mergeOptions });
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
