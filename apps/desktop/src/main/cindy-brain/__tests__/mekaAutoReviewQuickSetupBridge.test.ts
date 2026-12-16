import { afterEach, expect, it, vi } from 'vitest';

import type { MekaAutoReviewEnableResult, MekaAutoReviewQuickSetupRequest } from '../../../shared/meka-automation-readiness.js';
import { MekaAutoReviewQuickSetupBridge } from '../mekaAutoReviewQuickSetupBridge.js';

const readiness = { available: true, enabled: false, routeReady: false, lastSyncOk: false, reason: 'model-unavailable' };
const enabled = { status: 'enabled', synced: true, readiness: { available: true, enabled: true, routeReady: true, lastSyncOk: true } } as const;

function fixture() {
  const bridge = new MekaAutoReviewQuickSetupBridge();
  const controller = new AbortController();
  let close: (() => void) | undefined;
  const unsubscribe = vi.fn();
  const target = {
    id: 41, open: vi.fn<(request: MekaAutoReviewQuickSetupRequest) => void>(), dismiss: vi.fn(),
    onClosed(callback: () => void) { close = callback; return unsubscribe; },
  };
  const enable = vi.fn<(signal: AbortSignal) => Promise<MekaAutoReviewEnableResult | null>>();
  const outcome = bridge.request(target, readiness, controller.signal, enable);
  const request = target.open.mock.calls[0][0];
  return { bridge, controller, outcome, request, enable, target, close: () => close?.(), unsubscribe };
}

afterEach(() => vi.useRealTimers());

it('binds the reply to the original window and retries without closing until the heartbeat is acknowledged', async () => {
  const { bridge, controller, enable, outcome, request: { requestId }, target, unsubscribe } = fixture();
  await expect(bridge.request(target, readiness, controller.signal, enable)).resolves.toEqual({ status: 'cancelled' });
  expect(target.open).toHaveBeenCalledExactlyOnceWith({ requestId, readiness });
  const response = { requestId, action: 'complete' };
  await expect(bridge.respond(42, response)).resolves.toEqual({ closed: false });
  await expect(bridge.respond(41, { ...response, requestId: 'bad' })).resolves.toEqual({ closed: false });
  await expect(bridge.respond(41, { ...response, enabled: true })).resolves.toEqual({ closed: false });
  expect(enable).not.toHaveBeenCalled();
  const failure = { status: 'enabled_sync_failed', synced: false, readiness: { ...readiness, enabled: true }, lastErrorDetail: 'HTTP 503' } as const;
  enable.mockResolvedValueOnce(failure);
  await expect(bridge.respond(41, response)).resolves.toEqual({ closed: false, result: failure });
  const ack = Promise.withResolvers<MekaAutoReviewEnableResult>();
  enable.mockReturnValueOnce(ack.promise);
  const complete = bridge.respond(41, response);
  await expect(bridge.respond(41, response)).resolves.toEqual({ closed: false });
  expect(unsubscribe).not.toHaveBeenCalled();
  ack.resolve(enabled);
  await expect(complete).resolves.toEqual({ closed: true, result: enabled });
  await expect(outcome).resolves.toEqual(enabled);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(target.dismiss).not.toHaveBeenCalled();
});

it.each(['cancel', 'window', 'owner', 'timeout'])('cancels in-flight activation on %s and ignores a late acknowledgment', async reason => {
  vi.useFakeTimers();
  const { bridge, controller, enable, outcome, request: { requestId }, target, close } = fixture();
  const ack = Promise.withResolvers<MekaAutoReviewEnableResult>();
  enable.mockReturnValueOnce(ack.promise);
  const responding = bridge.respond(41, { requestId, action: 'complete' });
  const [[signal]] = enable.mock.calls;
  if (reason === 'cancel') await expect(bridge.respond(41, { requestId, action: 'cancel' })).resolves.toEqual({ closed: true });
  else if (reason === 'window') close();
  else if (reason === 'owner') controller.abort();
  else await vi.advanceTimersByTimeAsync(180_000);
  expect(signal.aborted).toBe(true);
  if (reason === 'cancel') expect(target.dismiss).not.toHaveBeenCalled();
  else expect(target.dismiss).toHaveBeenCalledExactlyOnceWith({ requestId });
  await expect(outcome).resolves.toEqual({ status: 'cancelled' });
  ack.resolve(enabled);
  await expect(responding).resolves.toEqual({ closed: true });
});
