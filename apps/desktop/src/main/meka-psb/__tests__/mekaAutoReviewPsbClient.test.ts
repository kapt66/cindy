import { expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import { createMekaAutoReviewPsbPort } from '../mekaAutoReviewPsbClient.js';
import type { MekaAutoReviewRun } from '../mekaAutoReviewScheduler.js';
import { readMekaPsbModelScope } from '../mekaPsbModelAccess.js';

const origin = 'https://psb.example.test';
const bearer = 'fixture-connection-bearer';
const leaseToken = 'fixture-lease-token';
const token = 'fixture-mcp-bearer';
const signal = new AbortController().signal;
const lease = { token: leaseToken, attemptId: 'attempt-1' };
const review = { runId: 'run-1', action: 'pending_review', systemPrompt: 'Review', turnPrompt: 'Inspect' } as const;
const step = { runId: review.runId, action: review.action } as const;
const head = 'b'.repeat(40);
const json = (data: unknown) => Response.json({ data });
const noContent = () => new Response(null, { status: 204 });
const claimData = (run: object) => json({ run, lease: { leaseToken } });

function setup() {
  let generation = 1;
  const fetch = vi.fn<typeof globalThis.fetch>();
  const deps = {
    getAuthState: () => ({
      mode: 'cloud', isAuthenticated: true, dataOwnerId: 'owner-1', ownerGeneration: generation,
      deviceId: 'device-1', user: { id: 'member-1', orgSlug: 'org', membershipKind: 'org' },
    }) as AuthState,
    getPsbOrigin: () => origin,
    isOwnerTransitioning: () => false,
    tokens: { getToken: vi.fn(async () => bearer), invalidate: vi.fn() },
    fetch,
  };
  const scope = readMekaPsbModelScope(deps);
  if (!('key' in scope)) throw new Error('Expected a PSB scope');
  const port = createMekaAutoReviewPsbPort({ ...deps, scope });
  const calls = () => fetch.mock.calls.map(([url, options]) => {
    expect(new URL(String(url)).origin).toBe(origin);
    expect(options).toMatchObject({ redirect: 'manual', credentials: 'omit', cache: 'no-store' });
    return [new URL(String(url)).pathname, options?.method, options?.body && JSON.parse(String(options.body))];
  });
  return { port, fetch, calls, tokens: deps.tokens, changeAccount() { generation++; } };
}

it('maps the three queue steps, pins claim to the queue revision and makes a new attempt per claim', async () => {
  const { port, fetch, calls } = setup();
  fetch.mockResolvedValueOnce(json([
    { runId: 'run-1', step: 'review', revision: 11 },
    { runId: 'run-2', step: 'fix', revision: 12, lastIssues: [{ file: 'main.ts', line: 42, message: 'Check the return value', suggestion: 'Handle empty results' }] },
    { runId: 'run-3', step: 'update_submission', revision: 13 },
  ]))
    .mockResolvedValueOnce(claimData({ id: 'run-1' }))
    .mockResolvedValueOnce(claimData({ id: 'run-2' }))
    .mockResolvedValueOnce(claimData({ id: 'run-3', jiraKey: 'TEST-12', requestedReviewers: ['reviewer@example.test'] }));
  const candidates = await port.listClaimable(signal);
  expect(candidates).toEqual([
    { runId: 'run-1', action: 'pending_review' },
    { runId: 'run-2', action: 'pending_fix' },
    { runId: 'run-3', action: 'updating_submission' },
  ]);
  const claimed = await Promise.all(candidates.map(candidate => port.claim(candidate, signal)));
  const attempts = claimed.map(result => result?.lease.attemptId);
  expect(attempts.every(attempt => /^[a-f0-9-]{36}$/u.test(attempt ?? ''))).toBe(true);
  expect(new Set(attempts).size).toBe(3);
  expect(claimed[0]?.run).toMatchObject({ turnPrompt: expect.stringContaining('meka_report_review_result') });
  expect(claimed[0]?.run).toMatchObject({ turnPrompt: expect.stringContaining('.psb-review-context/') });
  expect(claimed[1]?.run).toMatchObject({ turnPrompt: expect.stringContaining('meka_report_fix_result') });
  expect(claimed[1]?.run).toMatchObject({ turnPrompt: expect.stringContaining('Handle empty results') });
  expect(claimed[2]?.run).toEqual({
    runId: 'run-3', action: 'updating_submission', jiraKey: 'TEST-12', reviewers: ['reviewer@example.test'],
  });
  expect(calls()).toEqual([
    ['/api/auto-review/automation/claimable', 'GET', undefined],
    ...[11, 12, 13].map((revision, index) => [
      `/api/auto-review/runs/run-${index + 1}/claim`, 'POST', { deviceId: 'device-1', ttlSeconds: 90, expectedRevision: revision },
    ]),
  ]);
});

it('returns null for a claim conflict', async () => {
  const { port, fetch } = setup();
  fetch.mockResolvedValueOnce(Response.json({ message: 'Lease held' }, { status: 409 }));
  await expect(port.claim(step, signal)).resolves.toBeNull();
});

it('releases the acquired lease if the authoritative submission target is incomplete', async () => {
  const { port, fetch, calls } = setup();
  fetch.mockResolvedValueOnce(claimData({ id: 'run-1', jiraKey: 'TEST-12' })).mockResolvedValueOnce(noContent());
  await expect(port.claim({ ...step, action: 'updating_submission' }, signal)).rejects.toThrow(/Invalid PSB automation claim · .*reviewers/u);
  expect(calls().at(-1)).toEqual(['/api/auto-review/runs/run-1/release', 'POST', { deviceId: 'device-1', leaseToken }]);
});

it('renews a lease and releases it with the registered device ID and token', async () => {
  const { port, fetch, calls } = setup();
  fetch.mockResolvedValueOnce(noContent()).mockResolvedValueOnce(noContent());
  await expect(port.heartbeat(review, lease, signal)).resolves.toBe(true);
  await port.releaseLease(review, lease, signal);
  expect(calls()).toEqual([
    ['/api/auto-review/runs/run-1/heartbeat', 'POST', { deviceId: 'device-1', leaseToken, ttlSeconds: 90 }],
    ['/api/auto-review/runs/run-1/release', 'POST', { deviceId: 'device-1', leaseToken }],
  ]);
});

it.each([401, 403, 404, 409])('treats heartbeat HTTP %i as definite lease loss', async status => {
  const { port, fetch } = setup();
  fetch.mockImplementation(async () => new Response(null, { status }));
  await expect(port.heartbeat(review, lease, signal)).resolves.toBe(false);
  expect(fetch).toHaveBeenCalledTimes(status === 401 ? 2 : 1);
});

it('refreshes the scoped bearer on 401 and preserves the same heartbeat payload', async () => {
  const { port, fetch, tokens, calls } = setup();
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(noContent());
  tokens.getToken.mockResolvedValueOnce(bearer).mockResolvedValueOnce('fixture-rotated');
  await expect(port.heartbeat(review, lease, signal)).resolves.toBe(true);
  expect(tokens.getToken).toHaveBeenCalledWith({ audience: 'org:meka-workspace', membershipId: 'member-1' });
  expect(tokens.invalidate).toHaveBeenCalledWith({
    audience: 'org:meka-workspace', membershipId: 'member-1', expectedToken: bearer,
  });
  expect(new Headers(fetch.mock.calls[1][1]?.headers).get('Authorization')).toBe('Bearer fixture-rotated');
  expect(calls()[1]).toEqual(calls()[0]);
});

it('exposes HTTP 500 and network errors as retryable exceptions without leaking credentials', async () => {
  const { port, fetch } = setup();
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'PSB_BUSY', message: `Agent pool unavailable ${bearer} ${leaseToken}` } }, { status: 500 }))
    .mockRejectedValueOnce(Object.assign(new Error(`fetch failed ${bearer}`, {
      cause: Object.assign(new Error(`socket closed ${leaseToken}`), { code: 'ECONNRESET' }),
    }), { code: 'UND_ERR_SOCKET' }));
  await expect(port.heartbeat(review, lease, signal)).rejects.toThrow('HTTP 500 · PSB_BUSY · Agent pool unavailable [redacted] [redacted]');
  await expect(port.heartbeat(review, lease, signal)).rejects.toThrow('UND_ERR_SOCKET · fetch failed [redacted] · ECONNRESET · socket closed [redacted]');
});

it('preserves plain-text errors and safe JSON and schema diagnostics', async () => {
  const { port, fetch } = setup();
  fetch.mockResolvedValueOnce(new Response('Service draining', { status: 503 }))
    .mockResolvedValueOnce(new Response('{"data":['))
    .mockResolvedValueOnce(json([{ runId: 'run-1', step: bearer, revision: 11 }]))
    .mockResolvedValueOnce(json({ lease: { leaseToken }, run: { id: 42 } }))
    .mockResolvedValueOnce(noContent());
  await expect(port.listClaimable(signal)).rejects.toThrow('HTTP 503 · Service draining');
  await expect(port.listClaimable(signal)).rejects.toThrow('Unexpected end of JSON input');
  await expect(port.listClaimable(signal)).rejects.toThrow('0.step (invalid_value)');
  await expect(port.claim(step, signal)).rejects.toThrow('id (invalid_type)');
});

it('prepares and releases a workspace using the returned tunnel session ID', async () => {
  const { port, fetch, calls } = setup();
  fetch.mockResolvedValueOnce(json({ workspaceId: 'workspace-1', psbSessionId: 'tunnel-1', workingDir: '/sandbox' }))
    .mockResolvedValueOnce(noContent());
  const workspace = await port.prepareWorkspace(review, lease, signal);
  expect(workspace).toEqual({ workspaceId: 'workspace-1', psbRemoteHostId: 'psb:tunnel-1', workingDir: '/sandbox' });
  await port.releaseWorkspace(review, lease, workspace, signal);
  expect(calls()).toEqual([
    ['/api/auto-review/runs/run-1/workspace/prepare', 'POST', { leaseToken, deviceId: 'device-1' }],
    ['/api/auto-review/runs/run-1/workspace/release', 'POST', { leaseToken, deviceId: 'device-1', workspaceId: 'workspace-1' }],
  ]);
});

it.each(['BASE_UNAVAILABLE', 'AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED'])('preserves PSB conflict details and reports %s in fallback', async failureCode => {
  const { port, fetch, calls } = setup();
  fetch.mockResolvedValueOnce(Response.json({ error: {
    code: 'CONFLICT', details: { code: failureCode }, message: `Workspace unavailable ${bearer} ${leaseToken}`,
  } }, { status: 409 })).mockResolvedValueOnce(json({ workspaceDisposition: 'retain' }));
  const message = `PSB automation request failed · HTTP 409 · ${failureCode} · CONFLICT · Workspace unavailable [redacted] [redacted]`;
  await expect(port.prepareWorkspace(review, lease, signal)).rejects.toMatchObject({ responseStatus: 409, failureCode, message });
  await expect(port.reportFallbackFailure(review, lease, { reason: 'prepare_workspace_failed', failureCode, transientInfra: true, errorMessage: message }, signal))
    .resolves.toBe('retain');
  expect(calls().at(-1)).toEqual(['/api/auto-review/runs/run-1/automation/fallback', 'POST', {
    attemptId: lease.attemptId, leaseToken, reason: 'prepare_workspace_failed', failureCode, transientInfra: true, errorMessage: message,
  }]);
});

it('preserves a top-level workspace error code and status for an HTTP 503', async () => {
  const { port, fetch } = setup();
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'EXECUTOR_UNAVAILABLE', message: 'Node unavailable' } }, { status: 503 }));
  await expect(port.prepareWorkspace(review, lease, signal)).rejects.toMatchObject({ responseStatus: 503, failureCode: 'EXECUTOR_UNAVAILABLE' });
});

it('issues a short MCP token for the same PSB origin, run and attempt', async () => {
  const { port, fetch, calls } = setup();
  const tokenBody = { token, mcpUrl: '/api/auto-review/mcp', attemptId: lease.attemptId, phase: 'review' };
  fetch.mockResolvedValueOnce(json(tokenBody))
    .mockResolvedValueOnce(json({ ...tokenBody, mcpUrl: 'https://other.example.test/api/auto-review/mcp' }))
    .mockResolvedValueOnce(json({ ...tokenBody, attemptId: 'different-attempt' }));
  await expect(port.issueMcpToken(review, 'review', lease.attemptId, lease, signal)).resolves.toEqual({
    url: origin + '/api/auto-review/mcp', bearerToken: token, trustedPsbMcpOrigin: origin,
  });
  expect(calls()[0]).toEqual(['/api/auto-review/runs/run-1/automation/token', 'POST', { phase: 'review', attemptId: lease.attemptId, leaseToken }]);
  await expect(port.issueMcpToken(review, 'review', lease.attemptId, lease, signal)).rejects.toThrow(/^Invalid PSB automation MCP endpoint or attempt$/u);
  await expect(port.issueMcpToken(review, 'review', lease.attemptId, lease, signal)).rejects.toThrow(/^Invalid PSB automation MCP endpoint or attempt$/u);
});

it('accepts only the current attempt receipt and returns the fallback workspace disposition', async () => {
  const { port, fetch, calls } = setup();
  fetch.mockResolvedValueOnce(json({ workflowV2: { automation: { lastProcessedAttemptId: 'older', workspaceDisposition: 'release' } } }))
    .mockResolvedValueOnce(json({ workflowV2: { automation: { lastProcessedAttemptId: lease.attemptId, workspaceDisposition: 'retain' } } }))
    .mockResolvedValueOnce(json({ workflowV2: {} }))
    .mockResolvedValueOnce(json({ workspaceDisposition: 'release' }));
  await expect(port.readAttemptResult(review, lease, signal)).resolves.toEqual({ reported: false });
  await expect(port.readAttemptResult(review, lease, signal)).resolves.toEqual({ reported: true, workspaceDisposition: 'retain' });
  await expect(port.readAttemptResult(review, lease, signal)).resolves.toEqual({ reported: false });
  await expect(port.reportFallbackFailure(review, lease, { reason: 'timeout', errorMessage: `lease expired ${leaseToken}` }, signal)).resolves.toBe('release');
  expect(calls()).toEqual([
    ...Array.from({ length: 3 }, () => ['/api/auto-review/runs/run-1', 'GET', undefined]),
    ['/api/auto-review/runs/run-1/automation/fallback', 'POST', { attemptId: lease.attemptId, leaseToken, reason: 'timeout', errorMessage: 'lease expired [redacted]' }],
  ]);
});

it.each([
  { outcome: 'updated', kind: 'success' },
  { outcome: 'no_changes', kind: 'no_changes' },
  { outcome: 'drift', kind: 'baseline_drift' },
  { outcome: 'exclusive_lock', kind: 'exclusive_lock' },
  { outcome: 'failed', kind: 'failure' },
] as const)('maps writeback outcome $outcome and reports its receipt under the same lease', async ({ outcome, kind }) => {
  const { port, fetch, calls } = setup();
  const writebackId = 'writeback-1';
  const receiptFields = outcome === 'no_changes' ? { writebackId } : {
    writebackId, writebackCommit: head, writebackRevision: 'revision-1', expectedAuthor: 'swarm-service',
  };
  fetch.mockResolvedValueOnce(claimData({
    id: 'run-1', targetType: 'local_p4', jiraKey: 'TEST-12', swarmReviewers: ['reviewer@example.test'],
    reviewId: '42', authorizedPaths: ['//depot/src/file.ts'],
  }))
    .mockResolvedValueOnce(json({ workspaceId: 'workspace-1', workingDir: '/sandbox' }))
    .mockResolvedValueOnce(json({ outcome, ...receiptFields, detail: `Conflict ${bearer} ${leaseToken}` }))
    .mockResolvedValueOnce(noContent());
  const claimed = await port.claim({ ...step, action: 'updating_submission' }, signal);
  if (!claimed || claimed.run.action !== 'updating_submission') throw new Error('Expected a publish run');
  const workspace = await port.prepareWorkspace(claimed.run, claimed.lease, signal);
  expect(workspace).toMatchObject({
    psbRemoteHostId: 'psb:workspace-1',
    confirmationTarget: {
      dataOwnerId: 'owner-1', sessionId: 'workspace-1', vcsKind: 'p4_review',
      scope: { workspacePath: '/sandbox', updateReviewId: '42', files: ['//depot/src/file.ts'] },
    },
  });
  const input = { run: claimed.run, workspace, writebackId, message: 'Apply approved changes', signal };
  await expect(port.executeWorkspaceWriteback({ ...input, workspace: { ...workspace } })).rejects.toThrow('Invalid PSB automation writeback workspace');
  const receipt = await port.executeWorkspaceWriteback(input);
  expect(receipt).toEqual({ kind, ...receiptFields, detail: 'Conflict [redacted] [redacted]' });
  await port.reportPublishResult(claimed.run, claimed.lease, receipt, signal);
  expect(calls().slice(-2)).toEqual([
    ['/api/auto-review/runs/run-1/workspace/writeback', 'POST', {
      leaseToken, deviceId: 'device-1', writebackId, message: 'Apply approved changes',
    }],
    ['/api/auto-review/runs/run-1/automation/submission-updated', 'POST', {
      leaseToken, outcome, ...receiptFields, detail: 'Conflict [redacted] [redacted]',
    }],
  ]);
});

it.each([
  { failureLease: { token: leaseToken }, idFields: {} },
  { failureLease: { token: leaseToken, attemptId: '' }, idFields: {} },
  { failureLease: { token: leaseToken, attemptId: 'publish:step-1' }, idFields: { attemptId: 'publish:step-1' } },
])('reports a step-level failure with a receipt summary and attempt fields $idFields', async ({ failureLease, idFields }) => {
  const { port, fetch, calls } = setup();
  const run = { runId: 'run-1', action: 'updating_submission', jiraKey: 'TEST-12', reviewers: ['reviewer@example.test'] } as const;
  fetch.mockResolvedValueOnce(json({ workspaceDisposition: 'release' }));
  await expect(port.reportFallbackFailure(run, failureLease, {
    reason: 'publish_report_failed',
    receipt: {
      kind: 'success', writebackId: 'writeback-1', writebackCommit: head, revision: 'revision-1',
      expectedAuthor: 'swarm-service', detail: `Conflict ${leaseToken} Bearer ${bearer}`,
    },
  }, signal)).resolves.toBe('release');
  expect(calls()).toEqual([['/api/auto-review/runs/run-1/automation/fallback', 'POST', {
    leaseToken, ...idFields, reason: 'publish_report_failed',
    receipt: {
      outcome: 'updated', writebackId: 'writeback-1', writebackCommit: head, writebackRevision: 'revision-1',
      expectedAuthor: 'swarm-service', detail: 'Conflict [redacted] [redacted]',
    },
  }]]);
});

it('binds a Git update confirmation to the prepared workspace and authorized paths', async () => {
  const { port, fetch } = setup();
  fetch.mockResolvedValueOnce(claimData({
    id: 'run-1', targetType: 'psb_remote_git', jiraKey: 'TEST-12', requestedReviewers: ['reviewer@example.test'],
    targetBranch: 'main', authorizedPaths: ['src/file.ts'],
  })).mockResolvedValueOnce(json({ workspaceId: 'workspace-1', psbSessionId: 'tunnel-1', workingDir: '/sandbox' }));
  const claimed = await port.claim({ ...step, action: 'updating_submission' }, signal);
  if (!claimed) throw new Error('Expected a Git publish run');
  await expect(port.prepareWorkspace(claimed.run, claimed.lease, signal)).resolves.toMatchObject({
    confirmationTarget: {
      dataOwnerId: 'owner-1', sessionId: 'tunnel-1', vcsKind: 'gitlab_mr',
      scope: { instanceId: 'workspace-1', targetBranch: 'main', paths: ['src/file.ts'] },
    },
  });
});

it('rejects account changes, redirects and unsafe request paths', async () => {
  const { port, fetch, changeAccount } = setup();
  const unsafe: MekaAutoReviewRun = { ...review, runId: '../outside' };
  await expect(port.heartbeat(unsafe, lease, signal)).rejects.toThrow('Invalid PSB automation data');
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.redirect('https://other.example.test', 302));
  await expect(port.heartbeat(review, lease, signal)).rejects.toThrow('PSB automation redirect rejected');
  changeAccount();
  await expect(port.releaseLease(review, lease, signal)).rejects.toThrow('PSB automation request failed');
  expect(fetch).toHaveBeenCalledTimes(1);
});
