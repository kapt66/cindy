import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { readMekaWorkspaceReviewRequest } from '../../../shared/meka-workspace-review.js';
import type { AuthState } from '../../authManager.js';
import { createMekaPsbWorkspaceReviewReader } from '../mekaPsbWorkspaceReview.js';

it('uses only the scoped P4 link and projects an exact read-only manifest or a verified failure', async () => {
  const auth = {
    mode: 'cloud', isAuthenticated: true, dataOwnerId: 'fixture-owner', ownerGeneration: 7,
    user: { id: 'fixture-member', orgSlug: 'fixture-org', membershipKind: 'org' },
  } as AuthState;
  const depotFile = '//fixture/main/review.txt';
  const contentSha256 = 'a'.repeat(64);
  const manifestSha256 = createHash('sha256').update(JSON.stringify([
    [depotFile, 'edit', 'text', 3, contentSha256],
  ])).digest('hex');
  const psbView = {
    kind: 'preview', canApply: false, reviewId: 456, reviewVersion: 4, shelfChange: 9001,
    checkoutId: 1, depot: '//fixture/main', manifestSha256,
    files: [{ depotFile, action: 'edit', fileType: 'text', baseRevision: 3, contentSha256 }],
  };
  const psb = vi.fn<typeof fetch>(async () => Response.json({ data: psbView }));
  const read = createMekaPsbWorkspaceReviewReader({
    getAuthState: () => auth, getPsbOrigin: () => 'https://psb.example.invalid', isOwnerTransitioning: () => false,
    tokens: { getToken: async () => 'synthetic-connection-token', invalidate: vi.fn() }, fetch: psb,
  });
  const input = { kind: 'p4-revision', jiraKey: 'DEMO-7', linkId: 'linked', sessionId: 'local-task', requestId: 'read-request' } as const;
  const request = readMekaWorkspaceReviewRequest(input)!;
  const signal = new AbortController().signal;
  expect(readMekaWorkspaceReviewRequest({ ...input, depot: '//untrusted/path' })).toBeNull();
  expect(readMekaWorkspaceReviewRequest({ ...input, shelfChange: 1234 })).toBeNull();
  expect(readMekaWorkspaceReviewRequest({ ...input, linkId: undefined })).toBeNull();
  await expect(read('OTHER', request, signal)).resolves.toEqual({ kind: 'failure', reason: 'not-configured' });
  expect(psb).not.toHaveBeenCalled();

  await expect(read('DEMO', request, signal)).resolves.toEqual({
    kind: 'p4-preview', canApply: false, reviewId: 456, reviewVersion: 4, shelfChange: 9001,
    depot: '//fixture/main', files: [{ depotFile, action: 'edit' }],
  });
  const [requested, init] = psb.mock.calls[0]!;
  const url = new URL(String(requested));
  expect(url.pathname).toBe('/api/submissions/workspace-review/links/DEMO-7');
  expect(Object.fromEntries(url.searchParams)).toEqual({ projectKey: 'DEMO', linkId: 'linked', p4Revision: '1' });
  expect(init).toMatchObject({
    method: 'GET', headers: { Authorization: 'Bearer synthetic-connection-token' }, redirect: 'manual',
  });
  for (const reason of ['not-configured', 'approval-unverified', 'shelf-incomplete', 'not-authorized'] as const) {
    psb.mockResolvedValueOnce(Response.json({ data: { kind: 'unavailable', reason } }));
    await expect(read('DEMO', request, signal)).resolves.toEqual({ kind: 'p4-unavailable', reason });
  }
  psb.mockResolvedValueOnce(Response.json({ data: { tracked: true, links: [] } }));
  await expect(read('DEMO', request, signal)).resolves.toEqual({ kind: 'failure', reason: 'unsupported' });
  for (const invalidView of [
    { ...psbView, canApply: true },
    { ...psbView, files: [{ ...psbView.files[0], depotFile: '//fixture/main-other/review.txt' }] },
    { ...psbView, files: [{ ...psbView.files[0], contentSha256: 'b'.repeat(64) }] },
  ]) {
    psb.mockResolvedValueOnce(Response.json({ data: invalidView }));
    await expect(read('DEMO', request, signal)).resolves.toEqual({ kind: 'failure', reason: 'unavailable' });
  }
});
