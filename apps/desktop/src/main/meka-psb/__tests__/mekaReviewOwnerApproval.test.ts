import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MekaReviewOwnerApprovalRequest } from '../../../shared/meka-review-submit.js';
import { MekaReviewOwnerApprovalGate } from '../mekaReviewOwnerApproval.js';

function fixture() {
  const shown: MekaReviewOwnerApprovalRequest[] = [];
  const dismiss = vi.fn();
  let closed = () => {};
  const gate = new MekaReviewOwnerApprovalGate((request, onClose) => {
    shown.push(request);
    closed = onClose;
    return { senderId: 42, dispose: () => dismiss(request.approvalId) };
  });
  const enqueue = (sessionId: string, signal = new AbortController().signal, isCurrent = () => true, peer = sessionId) =>
    gate.request({ action: 'add-repo', peer, sessionId, requesterName: 'Guest', summary: 'Review project', signal, isCurrent });
  return { gate, shown, dismiss, enqueue, close: () => closed() };
}

afterEach(() => vi.useRealTimers());

describe('owner approval queue', () => {
  it('presents requests in FIFO order and accepts a single response from the target window', async () => {
    const { gate, shown, dismiss, enqueue } = fixture();
    const first = enqueue('first');
    const second = expect(enqueue('second')).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_DENIED' });
    expect(shown.map(item => item.sessionId)).toEqual(['first']);
    const decision = { approvalId: shown[0]!.approvalId, approved: true };
    expect(gate.respond(decision, 17)).toBe(false);
    expect(gate.respond(decision, 42)).toBe(true);
    expect(gate.respond(decision, 42)).toBe(false);
    await first;
    expect(shown.map(item => item.sessionId)).toEqual(['first', 'second']);
    expect(gate.respond({ approvalId: shown[1]!.approvalId, approved: false }, 42)).toBe(true);
    await second;
    expect(dismiss.mock.calls).toEqual(shown.map(item => [item.approvalId]));
  });

  it('expires requests including queued time within the transport budget', async () => {
    vi.useFakeTimers();
    const { gate, shown, dismiss, enqueue } = fixture();
    const first = expect(enqueue('first')).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(10);
    const second = expect(enqueue('second')).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(59_990);
    await first;
    expect(shown).toHaveLength(2);
    expect(dismiss).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10);
    await second;
    expect(gate.respond({ approvalId: shown[1]!.approvalId, approved: true }, 42)).toBe(false);
    expect(dismiss).toHaveBeenCalledTimes(2);
  });

  it('withdraws active and queued requests on caller abort, peer disconnect, or session revocation', async () => {
    const { gate, shown, dismiss, enqueue } = fixture();
    const pending = new AbortController();
    const cancelled = { code: 'MEKA_REVIEW_APPROVAL_CANCELLED' };
    const first = expect(enqueue('first')).rejects.toMatchObject(cancelled);
    const queued = expect(enqueue('queued', pending.signal)).rejects.toMatchObject(cancelled);
    const revoked = expect(enqueue('revoked')).rejects.toMatchObject(cancelled);
    const active = new AbortController();
    const last = expect(enqueue('last', active.signal)).rejects.toMatchObject(cancelled);
    pending.abort();
    gate.cancelByScope({ sessionId: 'revoked' });
    gate.cancelByScope({ peer: 'first' });
    expect(dismiss).toHaveBeenCalledOnce();
    await Promise.all([first, queued, revoked]);
    expect(shown.map(item => item.sessionId)).toEqual(['first', 'last']);
    active.abort();
    await last;
    expect(dismiss).toHaveBeenCalledTimes(2);
  });

  it('clears waiting approvals when the window closes, authority changes, or the app quits', async () => {
    const { gate, shown, enqueue, close } = fixture();
    const cancelled = { code: 'MEKA_REVIEW_APPROVAL_CANCELLED' };
    const first = expect(enqueue('first')).rejects.toMatchObject(cancelled);
    const second = expect(enqueue('second')).rejects.toMatchObject(cancelled);
    close();
    await Promise.all([first, second]);
    expect(shown).toHaveLength(1);
    let current = true;
    const stale = expect(enqueue('stale', undefined, () => current)).rejects.toMatchObject(cancelled);
    current = false;
    expect(gate.respond({ approvalId: shown[1]!.approvalId, approved: true }, 42)).toBe(false);
    await stale;
    const beforeQuit = expect(enqueue('quit')).rejects.toMatchObject(cancelled);
    gate.dispose();
    await beforeQuit;
    await expect(enqueue('after quit')).rejects.toMatchObject(cancelled);
  });

  it('rejects immediately if no trusted window is available', async () => {
    const gate = new MekaReviewOwnerApprovalGate(() => null);
    await expect(gate.request({ action: 'submit-batch', requesterName: 'Guest', summary: 'Review project', sessionId: 'task',
      peer: 'peer', signal: new AbortController().signal, isCurrent: () => true })).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_DENIED' });
  });
});
