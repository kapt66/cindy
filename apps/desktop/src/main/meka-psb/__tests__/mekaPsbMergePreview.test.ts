import { expect, it, vi } from 'vitest';

import type { AuthState } from '../../authManager.js';
import { fetchMekaReviewFileDiff, fetchMekaReviewMergePreview, submitMekaReviewAction } from '../mekaPsbMergePreview.js';
import { listMekaReviewEvents } from '../mekaReviewEventRing.js';
import { safeReviewText } from '../mekaReviewErrorText.js';

const origin = 'https://psb.example.invalid';
const input = { runId: 'review:one', action: 'force_merge' } as const;

it('preserves business identifiers and local paths while masking credentials in PSB errors', async () => {
  const business = '分支 feature/fix_login（gitlab:group/repo）由 user@example.invalid 处理，编号 00000000-0000-4000-8000-000000000000，提交 ' + 'b'.repeat(40);
  expect(safeReviewText(business)).toBe(business);
  const detail = business + '，路径 C:\\private\\workspace，token: fixture-secret';
  const { read, fetch, deps, controller } = fixture();
  const error = { error: { code: 'CONFLICT', details: { code: 'SHELF_CHANGED', messageZh: detail } } };
  fetch.mockImplementation(async () => Response.json(error, { status: 409 }));
  await expect(read()).rejects.toMatchObject({ detailsCode: 'SHELF_CHANGED', message: expect.stringContaining(business) });
  const result = await submitMekaReviewAction(deps, { runId: input.runId, expectedRevision: 2 }, input.action,
    { cancelled: false }, controller.signal, Date.now() + 1000);
  expect(result).toMatchObject({ ok: false, reason: 'conflict', code: 'SHELF_CHANGED', message: expect.stringContaining(business) });
  expect(result).toMatchObject({ errorDetails: { cause: { httpStatus: 409 }, summary: expect.stringContaining('C:\\private\\workspace') } });
  expect(JSON.stringify(result)).not.toContain('fixture-secret');
});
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
  const deps = { getAuthState: () => auth, getPsbOrigin: () => origin, isOwnerTransitioning: () => false, tokens, fetch };
  return { fetch, tokens, auth, controller, deps,
    read: (psbOrigin?: string) => fetchMekaReviewMergePreview(deps, { ...input, psbOrigin }, controller.signal),
    diff: (path: string, psbOrigin?: string) => fetchMekaReviewFileDiff(deps, { runId: input.runId, path, psbOrigin }, controller.signal) };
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
  const traceIds = fetch.mock.calls.map(([, options]) => new Headers(options?.headers).get('X-Meka-Trace-Id'));
  expect(traceIds[0]).toMatch(/^mk-[a-f0-9]{16}$/u);
  expect(traceIds[1]).toBe(traceIds[0]);
  expect(listMekaReviewEvents()).toContainEqual(expect.objectContaining({
    action: 'psb-merge-preview', reviewRunId: input.runId, traceId: traceIds[0], ok: true,
  }));
  expect(tokens.invalidate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedToken: 'fixture-expired', audience: 'fixture-org:meka-workspace' }));
});

it('rejects a different or noncanonical origin before getting credentials', async () => {
  const { read, fetch, tokens } = fixture();
  await expect(read('https://other.invalid')).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(read(origin + '/')).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(tokens.getToken).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('projects HTTPS Jira links on the preview and its runs', async () => {
  const { read, fetch } = fixture();
  const jiraUrl = 'https://jira.example.invalid/browse/GAME-42?focusedCommentId=12';
  const withLinks = { ...preview, jiraUrl, runs: [{ ...preview.runs[0], jiraUrl }] };
  fetch.mockResolvedValueOnce(Response.json({ data: withLinks }));
  await expect(read()).resolves.toStrictEqual(withLinks);
});

it('accepts a 2000-file changelist whose preview exceeds the old response budget', async () => {
  const { read, fetch } = fixture();
  const files = Array.from({ length: 2000 }, (_, index) => ({
    path: `//world/${'terrain/environment/'.repeat(12)}map-${index}.json`, action: 'edit', protectedPath: false,
  }));
  const largePreview = { ...preview, runs: [{ ...preview.runs[0], files, totalFileCount: files.length }] };
  const body = JSON.stringify({ data: largePreview });
  expect(Buffer.byteLength(body)).toBeGreaterThan(512_000);
  fetch.mockResolvedValueOnce(new Response(body));
  await expect(read()).resolves.toStrictEqual(largePreview);
});

it('keeps the true file total and repository eligibility when PSB trims the file listing', async () => {
  const { read, fetch } = fixture();
  const run = { ...preview.runs[0], totalFileCount: 2400, truncated: true, files: [],
    singleCanForceMerge: true, singlePreflightBlockers: [], singlePreflightWarnings: ['Review private_assets/full path'] };
  fetch.mockResolvedValueOnce(Response.json({ data: { ...preview, runs: [run] } }));
  await expect(read()).resolves.toStrictEqual({ ...preview, runs: [run] });
});

it.each(['http://jira.example.invalid/browse/GAME-42', 'javascript:alert(1)',
  'https://jira.example.invalid@other.invalid/browse/GAME-42', 'https:///jira.example.invalid', 42])(
  'drops an invalid Jira link without losing the preview (%s)', async jiraUrl => {
    const { read, fetch } = fixture();
    fetch.mockResolvedValueOnce(Response.json({ data: { ...preview, jiraUrl, runs: [{ ...preview.runs[0], jiraUrl }] } }));
    await expect(read()).resolves.toStrictEqual({ ...preview, jiraUrl: null, runs: [{ ...preview.runs[0], jiraUrl: null }] });
  });

it.each([
  () => Response.redirect('https://other.invalid'),
  () => new Response(JSON.stringify({ data: preview }).padEnd(2 * 1024 * 1024 + 1, ' ')),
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

it('requests the exact file and retries once with a refreshed credential', async () => {
  const { diff, fetch, tokens } = fixture();
  const path = 'assets/地图 & floor #1.png';
  const result = { binary: true, diff: '', truncated: false };
  tokens.getToken.mockResolvedValueOnce('fixture-expired');
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(Response.json({ data: { path, ...result } }));
  await expect(diff(path)).resolves.toEqual(result);
  const [url] = fetch.mock.calls[0];
  expect(new URL(String(url)).searchParams.get('path')).toBe(path);
  expect(new URL(String(url)).pathname).toBe('/api/auto-review/runs/review%3Aone/file-diff');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(tokens.invalidate).toHaveBeenCalledOnce();
});

it('rejects a foreign origin, out-of-budget diff and response for another file', async () => {
  const { diff, fetch } = fixture();
  await expect(diff('map.txt', 'https://other.invalid')).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: { path: 'map.txt', diff: '', binary: false, truncated: true } })
    .padEnd(800 * 1024 + 1, ' ')));
  await expect(diff('map.txt')).rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
  fetch.mockResolvedValueOnce(Response.json({ data: { path: 'other.txt', diff: '+changed', binary: false, truncated: false } }));
  await expect(diff('map.txt')).rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
});

it('reads an escaped patch larger on the wire than the previous JSON budget', async () => {
  const { diff, fetch } = fixture();
  const path = '地图 files/map.txt';
  const text = '\u001b'.repeat(120_000);
  fetch.mockResolvedValueOnce(Response.json({ data: { path, diff: text, binary: false, truncated: true } }));
  await expect(diff(path)).resolves.toEqual({ diff: text, binary: false, truncated: true });
});

it('rejects malformed review IDs and paths as structured input errors before requesting credentials', async () => {
  const { deps, fetch, tokens, controller, diff } = fixture();
  const target = { runId: 'invalid/run', expectedRevision: 2 };
  const signal = controller.signal;
  await expect(fetchMekaReviewMergePreview(deps, { ...target, action: input.action }, signal))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(fetchMekaReviewFileDiff(deps, { ...target, path: 'game.ts' }, signal))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(diff('bad\npath')).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(submitMekaReviewAction(deps, target, input.action, { cancelled: false, reason: 'Verified' },
    signal, Date.now() + 10_000)).resolves.toEqual({ ok: false, reason: 'invalid' });
  expect(tokens.getToken).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('submits the confirmed operation with the workspace audience and retries only the rejected credential', async () => {
  const { deps, fetch, tokens, controller } = fixture();
  const run = { id: input.runId, revision: 3, pipelineStage: 'auto_submitting' };
  tokens.getToken.mockResolvedValueOnce('fixture-expired');
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(Response.json({ data: { run, accepted: true } }));
  const submit = () => submitMekaReviewAction(deps, { runId: input.runId, expectedRevision: 2 }, input.action,
    { cancelled: false, reason: 'Verified' }, controller.signal, Date.now() + 10_000);
  await expect(submit()).resolves.toEqual({ ok: true, run });
  const [url, request] = fetch.mock.calls[1];
  expect(String(url)).toBe(origin + '/api/auto-review/runs/review%3Aone/actions');
  expect(request).toMatchObject({ method: 'POST', redirect: 'manual', body: '{"action":"force_merge","expectedRevision":2,"reason":"Verified"}' });
  expect(tokens.getToken).toHaveBeenLastCalledWith({ membershipId: 'fixture-member', audience: 'fixture-org:meka-workspace' });
  fetch.mockResolvedValueOnce(new Response(null, { status: 409 }));
  await expect(submit()).resolves.toMatchObject({ ok: false, reason: 'conflict', errorDetails: { cause: { httpStatus: 409 } } });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([
  ['assign_local_check', '  On call  ', 'On call'],
  ['assign_program_intervention', '  ', undefined],
] as const)('posts the reassignment mode and optional reason for %s', async (action, reason, expectedReason) => {
  const { deps, fetch, controller } = fixture();
  const run = { id: input.runId, revision: 3, pipelineStage: 'awaiting_program_intervention' };
  const assignee = { email: 'sam@example.test', name: 'Sam' };
  fetch.mockResolvedValueOnce(Response.json({ data: { run } }));
  await expect(submitMekaReviewAction(deps, { runId: input.runId, expectedRevision: 2 }, action,
    { cancelled: false, actionMode: 'reassign', assignee, reason }, controller.signal, Date.now() + 10_000)).resolves.toEqual({ ok: true, run });
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ action, expectedRevision: 2, mode: 'reassign', assignee,
    ...(expectedReason && { reason: expectedReason }) });
});

it.each([
  [undefined, undefined],
  ['  \t', undefined],
  ['  Checks are ready  ', 'Checks are ready'],
] as const)('posts resume_local with the optional reason %j', async (reason, expectedReason) => {
  const { deps, fetch, controller } = fixture();
  const run = { id: input.runId, revision: 3, pipelineStage: 'pending_local_check' };
  fetch.mockResolvedValueOnce(Response.json({ data: { run } }));
  await expect(submitMekaReviewAction(deps, { runId: run.id, expectedRevision: 2 }, 'resume_local',
    { cancelled: false, ...(reason !== undefined && { reason }) }, controller.signal, Date.now() + 10_000))
    .resolves.toEqual({ ok: true, run });
  const [url, request] = fetch.mock.calls[0];
  expect(String(url)).toBe(origin + '/api/auto-review/runs/review%3Aone/actions');
  expect(request?.method).toBe('POST');
  expect(JSON.parse(String(request?.body))).toEqual({ action: 'resume_local', expectedRevision: 2,
    ...(expectedReason && { reason: expectedReason }) });
});

it.each([
  ['cancel', true],
  ['cancel', undefined],
  ['force_merge', true],
] as const)('requires upstream closure for cancel (%s, %s)', async (action, closeUpstreamReview) => {
  const { deps, fetch, controller } = fixture();
  const run = { id: input.runId, revision: 3, pipelineStage: 'cancelled' };
  fetch.mockResolvedValueOnce(Response.json({ data: { run, accepted: true } }));
  await expect(submitMekaReviewAction(deps, { runId: input.runId, expectedRevision: 2 }, action,
    { cancelled: false, closeUpstreamReview }, controller.signal, Date.now() + 10_000)).resolves.toEqual({ ok: true, run });
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ action, expectedRevision: 2,
    ...(action === 'cancel' && { closeUpstreamReview: true }) });
});

it('returns an externally merged review as completed after an attempted cancellation', async () => {
  const { deps, fetch, controller } = fixture();
  const run = { id: input.runId, revision: 3, pipelineStage: 'completed', completionSource: 'external_merged' };
  fetch.mockResolvedValueOnce(Response.json({ data: { run, outcome: 'reconciled_completed' } }));
  await expect(submitMekaReviewAction(deps, { runId: input.runId, expectedRevision: 2 }, 'cancel',
    { cancelled: false }, controller.signal, Date.now() + 10_000)).resolves.toEqual({
    ok: true, run, outcome: 'reconciled_completed',
  });
});

it('rejects upstream close failures from both PSB error and legacy action receipts', async () => {
  const { deps, fetch, controller } = fixture();
  const code = 'UPSTREAM_CLOSE_FAILED';
  const message = 'Swarm archive permission denied';
  const run = { id: input.runId, revision: 3, pipelineStage: 'cancelled',
    upstreamCloseResult: { status: 'failed', errorMessage: message, details: { code } } };
  fetch.mockResolvedValueOnce(Response.json({ error: { code, message } }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ data: { run } }))
    .mockResolvedValueOnce(Response.json({ data: { run: { ...run, pipelineStage: 'pending_local_check', upstreamCloseResult: undefined } } }));
  const cancel = () => submitMekaReviewAction(deps, { runId: input.runId, expectedRevision: 2 }, 'cancel',
    { cancelled: false }, controller.signal, Date.now() + 10_000);
  for (const _ of [1, 2]) await expect(cancel()).resolves.toMatchObject({ ok: false, reason: 'upstream_close_failed', code, message });
  await expect(cancel()).resolves.toEqual({ ok: false, reason: 'unavailable' });
});
