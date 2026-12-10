import { describe, expect, it, vi } from 'vitest';
import { SHARED_TASK_MEKA_REVIEW_OP, readSharedTaskMekaReviewRequest, type SharedTaskMekaReviewRequest } from '@cindy/device-link';
import { createSharedMekaReview } from '../sharedMekaReview';
import { authorizeSharedReviewRegistration, readSharedReviewCall, withSharedReviewCall, type PluginPageCall } from '../pluginPageCall';

const op = SHARED_TASK_MEKA_REVIEW_OP;

describe('shared native workspace review', () => {
  it('seals the form to the real member and approval, with no guest plugin identity input', async () => {
    const first = { peer: 'guest-a:device', accountId: 'guest-a', memberId: 'a', sharedTaskId: 'shared', sessionId: 'task' };
    const other = { ...first, peer: 'guest-b:device', accountId: 'guest-b', memberId: 'b' };
    let firstCurrent = true;
    let approvalRevision = 'receipt-1';
    const instance = {};
    const execute = vi.fn(async () => 'run-1');
    const review = createSharedMekaReview({ execute,
      read: async () => ({ sessionId: 'task', title: 'Review', instanceId: 'host-plugin', approvalRevision, instance, sessionRevision: 's' }),
    });
    const requester = { ...first, isCurrent: () => firstCurrent };
    const avail = await review(requester, { op, action: 'availability' });
    expect(avail).toEqual({ available: true, title: 'Review' });
    const form = await review(requester, { op, action: 'open' });
    if (!('token' in form)) throw new Error('Expected the host form');
    expect(readSharedTaskMekaReviewRequest({ op, action: 'open', instanceId: 'guest-plugin' })).toBeNull();
    const submit: SharedTaskMekaReviewRequest = { op, action: 'submit', token: form.token, jiraKey: 'PSBQA-1' };
    await expect(review({ ...other, isCurrent: () => true }, submit)).rejects.toThrow('MCP_APP_SOURCE_UNAVAILABLE');
    approvalRevision = 'receipt-2';
    await expect(review(requester, submit)).rejects.toThrow('MCP_APP_SOURCE_UNAVAILABLE');
    const replacement = await review(requester, { op, action: 'open' });
    if (!('token' in replacement)) throw new Error('Expected the new host form');
    firstCurrent = false;
    await expect(review({ ...first, isCurrent: () => true }, { ...submit, token: replacement.token })).rejects.toThrow('MCP_APP_SOURCE_UNAVAILABLE');
    expect(execute).not.toHaveBeenCalled();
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
