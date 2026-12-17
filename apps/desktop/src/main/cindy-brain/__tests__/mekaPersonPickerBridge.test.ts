import { afterEach, expect, it, vi } from 'vitest';

import type { MekaPersonPickerRequest } from '../../../shared/meka-review-submit.js';
import { MekaPersonPickerBridge } from '../mekaPersonPickerBridge.js';

const person = { email: 'alice@example.test', name: 'Alice' };
const cancelled = { cancelled: true, person: null, people: [] };

function fixture() {
  let onClose: (() => void) | undefined;
  const unsubscribe = vi.fn();
  const target = {
    id: 42,
    open: vi.fn<(request: MekaPersonPickerRequest) => void>(),
    dismiss: vi.fn(),
    onClosed(callback: () => void) {
      onClose = callback;
      return unsubscribe;
    },
  };
  return { target, closed: () => onClose?.(), unsubscribe, bridge: new MekaPersonPickerBridge(1000), controller: new AbortController() };
}

afterEach(() => vi.useRealTimers());

it('keeps the picker open for five minutes by default', async () => {
  vi.useFakeTimers();
  const { target, controller } = fixture();
  const bridge = new MekaPersonPickerBridge();
  const result = bridge.request(target, {}, controller.signal);
  await vi.advanceTimersByTimeAsync(299_999);
  expect(target.dismiss).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toEqual(cancelled);
  expect(target.dismiss).toHaveBeenCalledOnce();
});

it('settles only the hosted request from its assigned renderer', async () => {
  const { target, unsubscribe, bridge, controller } = fixture();
  const result = bridge.request(target, { mode: 'single' }, controller.signal);
  const [{ requestId }] = target.open.mock.calls[0];
  const reply = { requestId, people: [person] };
  expect(bridge.respond(target.id + 1, reply)).toBe(false);
  expect(bridge.respond(target.id, reply)).toBe(true);
  await expect(result).resolves.toEqual({ cancelled: false, person, people: [person] });
  expect(bridge.respond(target.id, reply)).toBe(false);
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it.each(['program', 'all'] as const)('passes discipline %s through to the renderer', async discipline => {
  const { target, bridge, controller } = fixture();
  const result = bridge.request(target, { mode: 'single', discipline }, controller.signal);
  const [{ requestId }] = target.open.mock.calls[0];
  expect(target.open).toHaveBeenCalledExactlyOnceWith({ mode: 'single', discipline, requestId });
  expect(bridge.respond(target.id, { requestId, people: [] })).toBe(true);
  await expect(result).resolves.toEqual(cancelled);
});

it('accepts up to 32 people when editing a preselected list', async () => {
  const { target, bridge, controller } = fixture();
  const people = Array.from({ length: 32 }, (_, index) => ({ name: 'Reviewer ' + index, email: 'reviewer-' + index + '@example.test' }));
  const selectedEmails = people.map(item => item.email);
  const result = bridge.request(target, { mode: 'multiple', selectedEmails }, controller.signal);
  const [{ requestId }] = target.open.mock.calls[0];
  expect(target.open).toHaveBeenCalledExactlyOnceWith({ mode: 'multiple', selectedEmails, requestId });
  expect(bridge.respond(target.id, { requestId, people })).toBe(true);
  await expect(result).resolves.toMatchObject({ cancelled: false, people });
});

it.each(['cancel', 'close', 'timeout', 'abort'] as const)('settles and cleans up when the request ends via %s', async ending => {
  vi.useFakeTimers();
  const { target, closed, unsubscribe, bridge, controller } = fixture();
  const result = bridge.request(target, {}, controller.signal);
  const [{ requestId }] = target.open.mock.calls[0];
  switch (ending) {
    case 'cancel': expect(bridge.respond(target.id, { requestId, people: [] })).toBe(true); break;
    case 'close': closed(); break;
    case 'timeout': await vi.advanceTimersByTimeAsync(1000); break;
    case 'abort': controller.abort(); break;
  }
  await expect(result).resolves.toEqual(cancelled);
  expect(target.dismiss).toHaveBeenCalledTimes(ending === 'timeout' || ending === 'abort' ? 1 : 0);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  expect(bridge.respond(target.id, { requestId, people: [person] })).toBe(false);
});
