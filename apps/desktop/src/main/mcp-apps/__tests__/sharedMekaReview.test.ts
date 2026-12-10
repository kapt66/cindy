import { describe, expect, it, vi } from 'vitest';
import { createSharedMekaReview, readSharedMekaReviewProxy, SHARED_MEKA_REVIEW_PROXY_OP, type MekaReviewAction } from '../sharedMekaReview';
import { createMekaReviewSubmitService } from '../../meka-psb/mekaReviewSubmitService';
import { authorizeSharedReviewRegistration, readSharedReviewCall, withSharedReviewCall, type PluginPageCall } from '../pluginPageCall';

const first = { peer: 'guest-a:device', accountId: 'guest-a', memberId: 'a', sharedTaskId: 'shared', sessionId: 'task' };
const request = (action: MekaReviewAction, input: object) => {
  const parsed = readSharedMekaReviewProxy({ op: SHARED_MEKA_REVIEW_PROXY_OP, action, input });
  if (!parsed) throw new Error('Invalid review fixture');
  return parsed;
};

describe('shared native workspace review', () => {
  it('isolates active requests by verified peer and invalidates the concurrent operation after approval changes', async () => {
    let started = Promise.withResolvers<void>();
    let revision = 1;
    const create = vi.fn(async (current: () => boolean) => createMekaReviewSubmitService({
      scopeKey: () => current() ? 'owner' : null,
      readOrigin: async () => ({ projectKey: 'PSBQA' }),
      collectCandidateWorkspaces: async () => null,
      scanCandidateChanges: async () => null,
      readCandidateDiff: async () => ({ diff: '' }),
      scopeAnalyzerDeps: () => ({ loadRecentSessionSummary: async () => '', requestAuxiliaryText: async () => null }),
      notifySubmitted: () => {},
      request: async (_route, { signal }) => new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        started.resolve();
      }),
    }));
    const review = createSharedMekaReview({
      authorize: async (_sessionId, current) => {
        const approved = revision;
        return () => current() && revision === approved;
      },
      create,
      invoke(service, action) {
        if (action === 'availability') return service.availability({ sessionId: 'task' });
        if (action === 'cancel') return service.cancel({ requestId: 'active' });
        return service.searchJira({ requestId: 'active' });
      },
      audit: vi.fn(),
    });
    const requester = { ...first, isCurrent: () => true };
    const other = { ...requester, peer: 'guest-b:device', accountId: 'guest-b', memberId: 'b' };
    const cancel = request('cancel', { requestId: 'active' });
    const search = request('search-jira', { requestId: 'active', sessionId: 'task' });
    const availability = request('availability', { sessionId: 'task' });
    const pending = review(requester, search);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await started.promise;
    await expect(review(other, cancel)).resolves.toEqual({ cancelled: false });
    expect(create).toHaveBeenCalledOnce();
    await expect(review(requester, cancel)).resolves.toEqual({ cancelled: true });
    await rejected;

    started = Promise.withResolvers<void>();
    const stale = review(requester, search);
    const denied = expect(stale).rejects.toMatchObject({ name: 'AbortError' });
    await started.promise;
    revision += 1;
    await expect(review(requester, availability)).resolves.toEqual({ available: true });
    await denied;
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('rejects attempts to supply a peer, an installation, or a mismatched task', async () => {
    expect(readSharedMekaReviewProxy({ op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'availability', input: { deviceId: 'other' } })).toBeNull();
    expect(readSharedMekaReviewProxy({ op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'availability', input: {}, instanceId: 'other' })).toBeNull();
    const authorize = vi.fn();
    const review = createSharedMekaReview({ authorize, create: vi.fn(), invoke: vi.fn(), audit: vi.fn() });
    const requester = { ...first, isCurrent: () => true };
    await expect(review(requester, request('submit-batch', { originSessionId: 'another-task' }))).rejects.toThrow('MCP_APP_SOURCE_UNAVAILABLE');
    await expect(review({ ...requester, isCurrent: () => false }, request('availability', { sessionId: 'task' })))
      .resolves.toEqual({ available: false });
    expect(authorize).not.toHaveBeenCalled();
  });

  it('checks the exact review operation again immediately before the host PSB registration', async () => {
    let current = true;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const assertCurrent = vi.fn(async () => { if (!current) throw new Error('revoked'); });
    const grant: PluginPageCall = { instance: 'host-install', revision: 'receipt-1', sessionId: 'task', clientId: 'review',
      tool: 'auto_review_start', assertCurrent, sharedReview: { isCurrent: () => current, jiraKey: 'PSBQA-1', psbSessionId: 'psb-task' } };
    await withSharedReviewCall('trusted-call', grant, async () => {
      expect(readSharedReviewCall('guest-install', 'trusted-call')).toBeUndefined();
      const active = readSharedReviewCall('host-install', 'trusted-call')!;
      const request = { pathname: '/api/auto-review/runs', sessionId: 'psb-task', approvalRevision: 'receipt-1',
        body: '{"jiraKey":"PSBQA-1"}', assertCurrent: vi.fn() };
      for (const unexpected of [
        { ...request, sessionId: 'another-task' }, { ...request, pathname: request.pathname + '/batch' },
        { ...request, approvalRevision: 'receipt-2' }, { ...request, body: '{"jiraKey":"PSBQA-2"}' },
      ]) await expect(authorizeSharedReviewRegistration(active, unexpected)).resolves.toBe(false);
      assertCurrent.mockImplementationOnce(async () => wait);
      const pending = authorizeSharedReviewRegistration(active, request);
      current = false;
      release();
      await expect(pending).resolves.toBe(false);
    });
    expect(readSharedReviewCall(grant.instance, 'trusted-call')).toBeUndefined();
  });
});
