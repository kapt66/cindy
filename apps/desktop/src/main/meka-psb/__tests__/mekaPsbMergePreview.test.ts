import { expect, it, vi } from 'vitest';

import type { AuthState } from '../../authManager.js';
import { fetchMekaReviewMergePreview } from '../mekaPsbMergePreview.js';

const origin = 'https://psb.example.invalid';
const input = { runId: 'review:one', action: 'force_merge' } as const;
const preview = {
  action: 'force_merge', requestedRunId: input.runId, scopeDefault: 'single', isJointGroup: false, groupId: null, canDetachSingle: false,
  summary: { totalCount: 1, actionableCount: 1, alreadyLandedCount: 0, blockedCount: 0, unreviewedCount: 0, differentAssigneeCount: 0 },
  runs: [{
    runId: input.runId, revision: 2, jiraKey: 'GAME-42', displayTitle: 'Update map', repoKey: 'world', repoDisplayName: 'World',
    remoteRepoAddress: null, targetType: 'local_p4', provider: 'p4', clNumber: 14, reviewId: '23', sourceBranch: null,
    targetBranch: null, reviewUrl: null, pipelineStage: 'merge_failed', stageLabel: 'Ready', alreadyLanded: false, landedRef: null,
    localCheckPassed: true, unreviewedWarning: null, currentAssignee: null, isDifferentAssignee: false,
    files: [], totalFileCount: 0, truncated: false, preflightWarnings: [], preflightBlockers: [],
    canApprove: false, canForceMerge: true, canRetryMerge: true,
    mergeOptionDefaults: { provider: 'p4', defaultDescription: 'Update map', defaultCleanupPendingChangelist: false, defaultJobs: [] },
  }],
};

function fixture() {
  const auth = {
    mode: 'cloud', isAuthenticated: true, dataOwnerId: 'fixture-owner', ownerGeneration: 7,
    user: { id: 'fixture-member', orgSlug: 'fixture-org', membershipKind: 'org' },
  } as AuthState;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: preview }));
  const tokens = { getToken: vi.fn(async () => 'fixture-token'), invalidate: vi.fn() };
  const controller = new AbortController();
  return { fetch, tokens, auth, controller,
    read: (psbOrigin?: string) => fetchMekaReviewMergePreview({
      getAuthState: () => auth, getPsbOrigin: () => origin, isOwnerTransitioning: () => false, tokens, fetch,
    }, { ...input, psbOrigin }, controller.signal) };
}

it('uses only the scoped PSB and invalidates the rejected token once before retrying', async () => {
  const { read, fetch, tokens } = fixture();
  tokens.getToken.mockResolvedValueOnce('fixture-expired');
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(read(origin)).resolves.toEqual(preview);
  const url = new URL(origin + '/api/auto-review/runs/review%3Aone/merge-preview?action=force_merge');
  expect(fetch).toHaveBeenNthCalledWith(1, url, expect.objectContaining({
    method: 'GET', redirect: 'manual', credentials: 'omit', headers: expect.objectContaining({ Authorization: 'Bearer fixture-expired' }),
  }));
  expect(fetch).toHaveBeenNthCalledWith(2, url, expect.objectContaining({
    headers: expect.objectContaining({ Authorization: 'Bearer fixture-token' }),
  }));
  expect(tokens.invalidate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedToken: 'fixture-expired' }));
});

it('rejects a different or noncanonical origin before getting credentials', async () => {
  const { read, fetch, tokens } = fixture();
  await expect(read('https://other.invalid')).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(read(origin + '/')).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(tokens.getToken).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  () => Response.redirect('https://other.invalid'),
  () => new Response(' '.repeat(512_001)),
  () => Response.json({ data: { ...preview, requestedRunId: 'other' } }),
])('fails closed on redirects, oversized responses, and a mismatched run', async response => {
  const { read, fetch } = fixture();
  fetch.mockImplementationOnce(async () => response());
  await expect(read()).rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
  expect(fetch).toHaveBeenCalledOnce();
});

it('discards preview data if the owner or dialog changes while reading', async () => {
  const { auth, controller, read, fetch } = fixture();
  fetch.mockImplementationOnce(async () => {
    auth.ownerGeneration++;
    controller.abort();
    return Response.json({ data: preview });
  });
  await expect(read()).rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
});
