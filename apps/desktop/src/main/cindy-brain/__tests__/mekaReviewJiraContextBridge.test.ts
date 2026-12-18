import { expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import type { MekaReviewJiraContext, MekaReviewJiraContextRequest } from '../../../shared/meka-review-submit.js';
import { createMekaPsbReviewClient } from '../../meka-psb/mekaPsbReviewClient.js';
import { MekaReviewJiraContextBridge } from '../mekaReviewJiraContextBridge.js';

const primary = { contextKey: 'main', kind: 'p4_swarm', source: 'auto_review_run', runId: 'review:1', repoKey: 'game',
  externalId: '1', anchorLabel: 'CL 1', title: 'Primary', url: null, submitterName: null, submitterEmail: null,
  pipelineStage: null, stageLabel: null, updatedAt: null, isPrimaryTarget: true, isExplicitRelated: false } as const;
const context: MekaReviewJiraContext = { runId: 'review:1', projectKey: 'GAME', jiraKey: 'GAME-42', maxSelection: 32,
  needsConfirmation: true, primary, candidates: [{ ...primary, contextKey: 'candidate', isPrimaryTarget: false }],
  defaultSuggestedKeys: ['candidate'], selection: null, summary: { totalCandidates: 1, gitCount: 0, p4Count: 1, repos: [] } };

function bridgeFixture() {
  const bridge = new MekaReviewJiraContextBridge();
  const open = vi.fn<(request: MekaReviewJiraContextRequest) => void>();
  const dismiss = vi.fn();
  const target = { id: 8, open, dismiss, onClosed: () => vi.fn() };
  const controller = new AbortController();
  const receipt = Promise.withResolvers<{ run: unknown }>();
  const port = { load: vi.fn(async () => context), save: vi.fn(() => receipt.promise) };
  const result = bridge.request(target, { runId: context.runId }, controller.signal, port);
  const requestId = open.mock.calls[0][0].requestId;
  return { bridge, target, controller, receipt, port, result, requestId };
}

it('waits for an explicit selection and a matching window, then accepts zero only after PUT acknowledgement', async () => {
  const { bridge, target, port, receipt, result, requestId } = bridgeFixture();
  const respond = (jiraContextAction: string, selectedKeys?: string[]) =>
    bridge.respond(target.id, { requestId, jiraContextAction, ...(selectedKeys && { selectedKeys }) });
  await expect(bridge.respond(9, { requestId, jiraContextAction: 'load' })).rejects.toThrow();
  await expect(respond('save', [])).rejects.toThrow();
  await Promise.all([respond('load'), respond('load')]);
  expect(port.load).toHaveBeenCalledTimes(1);
  expect(port.save).not.toHaveBeenCalled();
  await expect(respond('save', ['main'])).rejects.toThrow();
  const saving = respond('save', []);
  expect(target.dismiss).not.toHaveBeenCalled();
  await expect(respond('save', [])).rejects.toThrow();
  receipt.resolve({ run: { id: context.runId } });
  await expect(saving).resolves.toMatchObject({ confirmed: true, selectedKeys: [], selectedCount: 0 });
  await expect(result).resolves.toMatchObject({ confirmed: true, selectedKeys: [] });
  expect(target.dismiss).toHaveBeenCalledWith(requestId);
});

it('cancels without saving a default selection', async () => {
  const { bridge, target, port, result, requestId } = bridgeFixture();
  await bridge.respond(target.id, { requestId, jiraContextAction: 'load' });
  await bridge.respond(target.id, { requestId, jiraContextAction: 'cancel' });
  await expect(result).resolves.toEqual({ confirmed: false });
  expect(port.save).not.toHaveBeenCalled();
});

function psbFixture() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const deps = {
    getAuthState: () => ({ mode: 'cloud', isAuthenticated: true, dataOwnerId: 'account', ownerGeneration: 1,
      user: { id: 'person', orgSlug: 'studio', membershipKind: 'org' } }) as AuthState,
    getPsbOrigin: () => 'https://psb.example.invalid',
    isOwnerTransitioning: () => false,
    tokens: { getToken: vi.fn(async () => 'test-token'), invalidate: vi.fn() },
    fetch,
  };
  const signal = new AbortController().signal;
  const client = createMekaPsbReviewClient(deps, { runId: context.runId, expectedRevision: 3, claimIfUnassigned: true, resumeIfPaused: false }, () => true);
  return { client, fetch, signal };
}

it('uses authenticated GET and PUT and preserves redacted PSB error details', async () => {
  const { client, fetch, signal } = psbFixture();
  fetch.mockResolvedValueOnce(Response.json({ data: context }));
  await expect(client.load(signal)).resolves.toMatchObject({ needsConfirmation: true });
  expect(fetch.mock.calls[0][0].toString()).toContain('/runs/review%3A1/jira-context');
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'REVISION_CONFLICT', message: 'expected 3, found 4. token: fixture-secret' } }, { status: 409 }));
  await expect(client.save([], signal)).rejects.toMatchObject({ details: { code: 'REVISION_CONFLICT',
    summary: 'expected 3, found 4. token: [redacted]' } });
  expect(fetch.mock.calls[1][0].toString()).toContain('/runs/review%3A1/jira-context-selection');
  expect(fetch.mock.calls[1][1]).toMatchObject({ method: 'PUT', redirect: 'manual', body: JSON.stringify({
    selectedKeys: [], expectedRevision: 3, claimIfUnassigned: true, resumeIfPaused: false,
  }), headers: { Authorization: 'Bearer test-token' } });
});

it('loads the three PSB candidate sources with or without a primary review', async () => {
  const { client, fetch, signal } = psbFixture();
  const sources = ['auto_review_run', 'submission_artifact', 'p4_hub_review'] as const;
  const candidates = sources.map((source, index) => ({ ...context.candidates[0], source,
    contextKey: 'candidate-' + index, runId: source === 'auto_review_run' ? 'review:2' : null }));
  for (const main of [primary, null]) {
    const data = { ...context, primary: main, candidates, defaultSuggestedKeys: candidates.map(item => item.contextKey) };
    fetch.mockResolvedValueOnce(Response.json({ data }));
    await expect(client.load(signal)).resolves.toEqual(data);
  }
});

it('reports the first three invalid field paths with a version check suggestion', async () => {
  const { client, fetch, signal } = psbFixture();
  fetch.mockResolvedValueOnce(Response.json({ data: { ...context, candidates: [
    { ...context.candidates[0], source: 'unknown_source', externalId: 1, title: null, updatedAt: 'yesterday' },
  ] } }));
  await expect(client.load(signal)).rejects.toMatchObject({ message: expect.stringMatching(
    /data\.candidates\.0\.source: .+data\.candidates\.0\.externalId: .+data\.candidates\.0\.title: .+请确认 CindyMeka 与 PSB 服务端版本/u,
  ) });
  fetch.mockResolvedValueOnce(Response.json({ data: { run: { id: context.runId }, selection: null } }));
  await expect(client.save([], signal)).rejects.toMatchObject({ message: expect.stringContaining('data.selection:') });
});

it('forwards takeoverAssignee, mode, and trimmed reason through bridge and PSB PUT', async () => {
  const bridge = new MekaReviewJiraContextBridge();
  const open = vi.fn<(request: MekaReviewJiraContextRequest) => void>();
  const target = { id: 12, open, dismiss: vi.fn(), onClosed: () => vi.fn() };
  const controller = new AbortController();
  const port = { load: vi.fn(async () => context), save: vi.fn(async () => ({ run: { id: context.runId }, claimed: true })) };
  const pending = bridge.request(target, {
    runId: context.runId, takeoverAssignee: true, mode: 'restart', resumeIfPaused: true,
  }, controller.signal, port);
  expect(open).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'jira-context', takeoverAssignee: true, mode: 'restart',
  }));
  const { requestId } = open.mock.calls[0][0];
  await bridge.respond(target.id, { requestId, jiraContextAction: 'load' });
  await expect(bridge.respond(target.id, {
    requestId, jiraContextAction: 'save', selectedKeys: ['candidate'], reason: 'x'.repeat(513),
  })).rejects.toThrow();
  await bridge.respond(target.id, {
    requestId, jiraContextAction: 'save', selectedKeys: ['candidate'], reason: '  重新核验新增接口  ',
  });
  expect(port.save).toHaveBeenCalledWith(['candidate'], expect.any(AbortSignal), { reason: '重新核验新增接口' });
  await expect(pending).resolves.toMatchObject({ confirmed: true, selectedKeys: ['candidate'], claimed: true });

  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
    data: { run: { id: context.runId }, selection: { mode: 'explicit', selectedKeys: ['candidate'], updatedAt: 1, updatedBy: { email: '', name: '' } } },
  }));
  const deps = {
    getAuthState: () => ({ mode: 'cloud', isAuthenticated: true, dataOwnerId: 'account', ownerGeneration: 1,
      user: { id: 'person', orgSlug: 'studio', membershipKind: 'org' } }) as AuthState,
    getPsbOrigin: () => 'https://psb.example.invalid',
    isOwnerTransitioning: () => false,
    tokens: { getToken: vi.fn(async () => 'test-token'), invalidate: vi.fn() },
    fetch,
  };
  const client = createMekaPsbReviewClient(deps, {
    runId: context.runId, expectedRevision: 7, takeoverAssignee: true, resumeIfPaused: true, mode: 'restart',
  }, () => true);
  await client.save(['candidate'], controller.signal, { reason: '  补充验证边界  ' });
  expect(fetch.mock.calls[0][1]).toMatchObject({
    method: 'PUT',
    body: JSON.stringify({
      selectedKeys: ['candidate'], expectedRevision: 7, takeoverAssignee: true, resumeIfPaused: true, reason: '补充验证边界',
    }),
  });
});
