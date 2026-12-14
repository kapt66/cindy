import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from '../../localDb/schema.js';
import { createMekaSubmitRunCore } from '../mekaSubmitRunCore.js';
import type { MekaSubmitPsbRegistration } from '../mekaReviewSubmitService.js';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createIpcError } from '../../../shared/ipc-errors.js';
import { createMekaReviewOwnerApprovalError, formatMekaReviewTitle, type MekaReviewCandidateRepo,
  type MekaPersonPickerOptions, type MekaReviewExternalP4Review, type MekaReviewLocalRevertReceipt } from '../../../shared/meka-review-submit.js';
import type { MekaReviewOwnerApprovalGate } from '../mekaReviewOwnerApproval.js';
import { createMcprReviewProvider } from '../mcprReviewProvider.js';
import { listMekaReviewEvents } from '../mekaReviewEventRing.js';
import { P4CliDiagnostic } from '../../meka-p4-host/p4CliDiscovery.js';
import { createMekaReviewSubmitService, runMekaReviewRequest, type MekaReviewSubmitServiceDeps } from '../mekaReviewSubmitService.js';
import type { RemoteProjectReviewCandidate, RemoteProjectReviewProvider } from '../remoteProjectReviewProvider.js';

const logWarn = vi.hoisted(() => vi.fn());

it('lets existing person picker callers omit discipline and new callers choose program or all', () => {
  expectTypeOf<MekaPersonPickerOptions['discipline']>().toEqualTypeOf<'program' | 'all' | undefined>();
  expectTypeOf<{ title: string }>().toExtend<MekaPersonPickerOptions>();
});

vi.mock('../../logger.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../logger.js')>();
  return { ...actual, createLogger: (scope: string) => {
    const logger = actual.createLogger(scope);
    return scope === 'meka-review-submit' ? { ...logger, warn: logWarn } : logger;
  } };
});

const originSessionId = 'session-1';
const jiraKey = 'SAGA-101';
const reviewers = ['kai@example.invalid'];
const local = { sourceKind: 'main_session' as const, sessionId: originSessionId, sourceSessionIds: [originSessionId],
  canonicalDir: '/workspace/game' };
const localCandidate = { ...local, targetType: 'local_p4' as const, repoKey: 'p4:saga', targetKey: local.canonicalDir,
  displayName: 'Game', depotRoot: '//depot/game', vcsState: 'local_pending' };
const remote = { targetType: 'psb_remote_git' as const, repoKey: 'gitlab:team/game', targetKey: 'psb:work-1', displayName: 'Game',
  sourceKind: 'account_remote_workspace', sessionId: originSessionId, sourceSessionIds: [originSessionId], workspaceId: 'work-1',
  repositoryId: 'git:game', rootCheckout: true, vcsState: 'ready', changedFiles: [{ path: 'game.ts', action: 'edit' }] };
const personal = { ...remote, repoKey: 'gitlab:team/tools', sourceKind: 'account_remote_project' as const, targetKey: 'psb-proj:proj-2',
  workspaceId: 'proj:proj-2', repositoryId: 'git:tools', rootCheckout: false };
const personalRoot = { ...personal, repoKey: 'gitlab:team/game', repositoryId: 'git:.', displayName: 'Personal game', rootCheckout: true };
const workerProject = { remoteProjectId: 'proj-2', sourceKind: 'orca_worker' as const,
  sessionId: 'worker', sourceSessionIds: ['worker'] };

type OriginScope = Awaited<ReturnType<MekaReviewSubmitServiceDeps['readOrigin']>>['originScope'];
const localScope = { kind: 'local_session' } as const;
const workspaceScope = { kind: 'remote_workspace', workspaceId: 'work-1', psbSessionId: 'psb-session' } as const;
const projectScope = { kind: 'remote_project', remoteProjectId: 'proj-2', psbSessionId: 'project-session' } as const;
const mcprScope = { kind: 'remote_mcpr_project', remoteProjectId: 'mcpr-id' } as const;
const mcprWorker = { ...workerProject, remoteProjectId: 'mcpr-id' };
const mcprRoot: RemoteProjectReviewCandidate<'mcpr_remote_git'> = {
  targetType: 'mcpr_remote_git', repoKind: 'git_root', remoteProjectId: 'mcpr-id', targetKey: 'mcpr:mcpr-id', repoKey: 'mcpr:mcpr-id',
  displayName: 'Remote game', rootCheckout: true, sourceKind: 'account_remote_project', vcsState: 'ready', hasChanges: true,
  changedFiles: [{ path: 'game.ts', action: 'edit' }],
};
const mcprModule: typeof mcprRoot = { ...mcprRoot, repoKind: 'git_submodule', submodulePath: 'tools', rootCheckout: false,
  detachedHead: true, targetBranch: 'tools-stable',
  repoKey: 'mcpr:mcpr-id#tools', targetKey: 'mcpr:mcpr-id#tools' };

const localPublication = { changelist: 6612134, reviewId: '35', reviewUrl: 'https://swarm.example.test/reviews/35',
  shelfRevision: 'revision-1', depotRoot: '//depot/game', fileDigests: { 'game.ts': 'a'.repeat(64) }, diffStats: { addedLines: 1, deletedLines: 0 },
  files: [{ path: 'game.ts', action: 'edit', binary: false, digest: 'a'.repeat(64) }],
} satisfies MekaReviewExternalP4Review;

function fixture(shared = false, originScope: OriginScope = localScope, linkedRemoteProjects: typeof workerProject[] = []) {
  let account = 'owner:1';
  const request = vi.fn<MekaReviewSubmitServiceDeps['request']>(async (route, context, body) => {
    context.beforeDispatch();
    if (route.startsWith('/api/submissions/jira/issues')) return { projectKey: 'SAGA', source: 'cache', items: [] };
    if (route === '/api/people?discipline=program' || route === '/api/people') return { items: [
      { id: 40, name: 'Kai', email: 'kai@example.invalid', disciplines: ['program', 'other'] },
      { id: 41, name: 'Bo', email: 'bo@example.invalid', disciplines: ['design'] },
      { id: 42, name: 'Lu', email: 'lu@example.invalid' },
    ] };
    if (route === '/api/auto-review/candidates/resolve') {
      const { jiraKey: issue, filterRemoteProjectId, filterWorkspaceId, includeAccountRemoteProjects, localCandidates } = body as {
        jiraKey?: string; filterRemoteProjectId?: string; filterWorkspaceId?: string; includeAccountRemoteProjects: boolean; localCandidates: unknown[];
      };
      return { projectKey: 'SAGA', batchId: issue ? 'batch-1' : null, jiraKey: issue, candidates: [
        ...(localCandidates.length ? [localCandidate] : []), ...(filterWorkspaceId ? [remote] : []),
        ...(filterRemoteProjectId === 'proj-2' || includeAccountRemoteProjects ? [personal] : []),
      ] };
    }
    return { batchId: 'batch-1', runs: [{ attached: false, run: {
      id: 'run-1', repoKey: localCandidate.repoKey, targetKey: localCandidate.targetKey, pipelineStage: 'collecting',
    } }] };
  });
  const bindRun = vi.fn(async () => {});
  const revertAfterShelve = vi.fn(async (_ctx: { signal: AbortSignal }): Promise<MekaReviewLocalRevertReceipt> => ({ status: 'reverted', revertedCount: 1 }));
  const deps = {
    publishLocalP4Review: vi.fn<NonNullable<MekaReviewSubmitServiceDeps['publishLocalP4Review']>>(async () => ({
      status: 'created', externalP4Review: localPublication, bindRun, revertAfterShelve,
    })),
    scopeKey: () => account,
    psbOrigin: () => 'https://psb.example.test',
    request,
    getRemoteProjectBackend: async () => 'psb' as const,
    readOrigin: vi.fn<MekaReviewSubmitServiceDeps['readOrigin']>(async () => ({ projectKey: 'SAGA', originScope })),
    collectCandidateWorkspaces: vi.fn<MekaReviewSubmitServiceDeps['collectCandidateWorkspaces']>(async (_id, _ctx, _scope, originScope) => ({
      originSessionId, originScope, deviceId: 'device-1', localCandidates: [local],
      linkedRemoteProjects,
      linkedRemoteWorkspaces: originScope.kind === 'remote_workspace' ? [{ ...local, psbSessionId: originScope.psbSessionId, workspaceId: originScope.workspaceId }] : [],
    })),
    scanCandidateChanges: vi.fn<MekaReviewSubmitServiceDeps['scanCandidateChanges']>(async () => ({ originSessionId, results: [{ directory: local.canonicalDir, p4Client: 'game-client',
      hasChanges: true, files: [{ path: 'game.ts', action: 'edit' as const, isBinary: false }] }] })),
    readCandidateDiff: vi.fn<MekaReviewSubmitServiceDeps['readCandidateDiff']>(async () => ({ diff: '+changed' })),
    scopeAnalyzerDeps: () => ({
      loadRecentSessionSummary: async () => 'Work on the game',
      requestAuxiliaryText: async () => ({ text: JSON.stringify({ suggestedSummary: 'Fix game', repos: [] }) }),
    }),
    invalidateLocalP4SubmittedReview: vi.fn<NonNullable<MekaReviewSubmitServiceDeps['invalidateLocalP4SubmittedReview']>>(async () => {}),
    readLocalP4SwarmReviewState: vi.fn<NonNullable<MekaReviewSubmitServiceDeps['readLocalP4SwarmReviewState']>>(async () => null),
    notifySubmitted: vi.fn(),
  } satisfies MekaReviewSubmitServiceDeps;
  return { deps: { ...deps, bindRun, revertAfterShelve }, service: createMekaReviewSubmitService(deps, { shared }), changeAccount: () => { account = 'owner:2'; } };
}

function mcprFixture(shared = false, originScope: OriginScope = localScope, linked = true) {
  const { deps } = fixture(shared, originScope);
  const collect = deps.collectCandidateWorkspaces.getMockImplementation()!;
  deps.collectCandidateWorkspaces.mockImplementation(async (...args) => {
    const source = await collect(...args);
    return source && { ...source, linkedMcprProjects: linked ? [mcprWorker] : [] };
  });
  const provider = {
    listAddableRoots: vi.fn<RemoteProjectReviewProvider<'mcpr_remote_git'>['listAddableRoots']>(async () => [
      { remoteProjectId: 'mcpr-id', displayName: 'Remote game', repoKey: mcprRoot.repoKey },
      { remoteProjectId: 'added', displayName: 'Added', repoKey: 'mcpr:added' },
    ]),
    scanProjectRepos: vi.fn<RemoteProjectReviewProvider<'mcpr_remote_git'>['scanProjectRepos']>(async id => ({
      policy: { branchPrefix: 'cindy-meka/', allowedTypes: ['fix', 'feature'], targetBranch: 'main' },
      candidates: [{ ...mcprRoot, branch: 'develop' }, mcprModule].map(row => ({ ...row, remoteProjectId: id,
        targetKey: row.targetKey.replace('mcpr-id', id), repoKey: row.repoKey.replace('mcpr-id', id) })),
    })),
    readFileDiff: vi.fn<RemoteProjectReviewProvider['readFileDiff']>(async () => ({ diff: '+mcpr' })),
    publishReview: vi.fn<RemoteProjectReviewProvider['publishReview']>(),
  };
  const mcprProvider = vi.fn<NonNullable<MekaReviewSubmitServiceDeps['mcprProvider']>>(() => provider);
  const service = createMekaReviewSubmitService({ ...deps, getRemoteProjectBackend: undefined, mcprProvider }, { shared });
  return { deps, provider, service, mcprProvider };
}

const item = { ...localCandidate, selectedPaths: ['game.ts'] };

const p4OpenTarget = { ...localPublication, targetType: 'local_p4' as const, repoKey: localCandidate.repoKey,
  runId: 'run-1', revision: 3, pipelineStage: 'waiting_human_approval', updatedAt: 100, authorizedPaths: ['prior.ts'] };
const gitOpenTarget = { targetType: 'mcpr_remote_git' as const, repoKey: 'gitlab:team/game', runId: 'git-run', revision: 4,
  pipelineStage: 'waiting_human_approval', updatedAt: 101, authorizedPaths: ['prior.ts'], mergeRequestIid: 17,
  mergeRequestUrl: 'https://git.example.test/team/game/-/merge_requests/17', sourceBranch: 'review/game', targetBranch: 'main', commitSha: 'a'.repeat(40) };
const openReviewsRequest = '/api/auto-review/runs?projectKey=SAGA&jiraKey=SAGA-101&updatableOnly=true';
const updateP4 = { ...item, submissionMode: 'update' as const, updateRunId: p4OpenTarget.runId, expectedRevision: p4OpenTarget.revision };
const designAssignee = { email: 'bo@example.invalid', name: 'Bo' };

function sharedApproval(mode: 'free' | 'exclusive') {
  const controller = new AbortController();
  const request = vi.fn<MekaReviewOwnerApprovalGate['request']>().mockResolvedValue(undefined);
  return { controller, request, options: { shared: true, ownerApprovalGate: { request }, sharedContext: {
    sessionId: originSessionId, peer: 'guest-peer', requesterName: 'Verified guest', collabAccessMode: () => mode, signal: controller.signal,
  } } };
}

it('separates listing private roots from granting one root and drops grants on disposal', async () => {
  const { deps, provider } = mcprFixture(true, localScope, false);
  const { options, request } = sharedApproval('free');
  const dependencies = { ...deps, getRemoteProjectBackend: undefined, mcprProvider: () => provider };
  const service = createMekaReviewSubmitService(dependencies, options);
  const params = { sessionId: originSessionId, jiraKey, scope: 'remote' as const, extraRemoteProjectIds: ['added', 'mcpr-id'] };
  const add = { ...params, remoteProjectId: 'added', ownerApprovalRequested: true };
  const read = { ...mcprRoot, sessionId: originSessionId, remoteProjectId: 'added', targetKey: 'mcpr:added', repoKey: 'mcpr:added', filePath: 'game.ts' };
  const batch = { originSessionId, jiraKey, reviewers, extraRemoteProjectIds: ['added'], items: [{ ...read, selectedPaths: ['game.ts'] }] };
  await expect(service.listAddableRepos(params)).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_REQUIRED' });
  expect(provider.listAddableRoots).not.toHaveBeenCalled();
  request.mockImplementationOnce(async () => { expect(provider.listAddableRoots).not.toHaveBeenCalled(); });
  await expect(service.listAddableRepos({ ...params, ownerApprovalRequested: true })).resolves.toMatchObject({
    items: [expect.objectContaining({ alreadyIncluded: false }), expect.objectContaining({ alreadyIncluded: false })],
  });
  await expect(service.listCandidates({ ...params, filterRemoteProjectId: 'added' })).resolves.toMatchObject({ candidates: [] });
  await expect(service.listCandidates(params)).resolves.toMatchObject({ candidates: [] });
  await expect(service.scanRepo(read)).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
  await expect(service.readFileDiff(read)).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
  await expect(service.submitBatch(batch)).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
  expect(provider.scanProjectRepos).not.toHaveBeenCalled();
  request.mockRejectedValueOnce(createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_DENIED'));
  await expect(service.addRepo(add)).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_DENIED' });
  expect(provider.scanProjectRepos).not.toHaveBeenCalled();
  await expect(service.addRepo(add)).resolves.toMatchObject({ remoteProjectId: 'added', candidates: [
    expect.objectContaining({ remoteProjectId: 'added', rootCheckout: true }),
    expect.objectContaining({ remoteProjectId: 'added', rootCheckout: false }),
  ] });
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'add-repo', requesterName: 'Verified guest',
    summary: expect.stringContaining('Added（mcpr:added）') }));
  expect(provider.scanProjectRepos).toHaveBeenCalledExactlyOnceWith('added');
  await expect(service.readFileDiff(read)).resolves.toEqual({ diff: '+mcpr' });
  await expect(service.listCandidates(params)).resolves.toMatchObject({ candidates: [
    expect.objectContaining({ remoteProjectId: 'added' }), expect.objectContaining({ remoteProjectId: 'added' }),
  ] });
  service.dispose();
  const fresh = createMekaReviewSubmitService(dependencies, options);
  await expect(fresh.listCandidates(params)).resolves.toMatchObject({ candidates: [] });
  expect(provider.publishReview).not.toHaveBeenCalled();
});

it.each([false, true])('revalidates exclusive submissions and binds the approved restore intent (%s)', async revertP4AfterShelve => {
  const { deps } = fixture(true);
  const answer = deps.request.getMockImplementation()!;
  deps.request.mockImplementation(async (route, ctx, body) => route.startsWith('/api/submissions/jira/issues') ? {
    projectKey: 'SAGA', source: 'cache', items: [{ key: jiraKey, summary: 'Authoritative issue', status: 'Open' }],
  } : answer(route, ctx, body));
  const { options, request } = sharedApproval('exclusive');
  const snapshotLocalFiles = vi.fn().mockResolvedValue(['same-bytes']);
  const service = createMekaReviewSubmitService({ ...deps, snapshotLocalFiles }, options);
  const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, jiraKey });
  const submit = { originSessionId, jiraKey, jiraTitle: 'Forged issue', reviewers, autoMerge: true,
    items: [{ ...candidate, displayName: 'Forged repository', selectedPaths: ['game.ts'] }] };
  const writes = () => deps.request.mock.calls.filter(([route]) => route === '/api/auto-review/runs/batch');
  await expect(service.submitBatch(submit)).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_REQUIRED' });
  const approved = { ...submit, ownerApprovalRequested: true, revertP4AfterShelve };
  await expect(service.submitBatch({ ...approved, items: [{ ...submit.items[0], selectedPaths: ['other.ts'] }] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
  expect(request).not.toHaveBeenCalled();
  request.mockRejectedValueOnce(createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_DENIED'));
  await expect(service.submitBatch(approved)).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_DENIED' });
  request.mockImplementationOnce(async () => { snapshotLocalFiles.mockResolvedValueOnce(['updated-bytes']); });
  await expect(service.submitBatch(approved)).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
  expect(writes()).toHaveLength(0);
  expect(deps.revertAfterShelve).not.toHaveBeenCalled();
  request.mockImplementationOnce(async () => { approved.revertP4AfterShelve = !revertP4AfterShelve; });
  await expect(service.submitBatch(approved)).resolves.toMatchObject({ batchId: 'batch-1', runs: [{ runId: 'run-1' }] });
  expect(request).toHaveBeenCalledTimes(3);
  const prompt = request.mock.lastCall?.[0];
  expect(prompt).toMatchObject({ action: 'submit-batch', sessionId: originSessionId, requesterName: 'Verified guest' });
  expect(prompt?.summary).toContain('SAGA-101 Authoritative issue');
  expect(prompt?.summary).toContain('game（1 个文件）');
  expect(prompt?.summary).toContain('自动合并：开启');
  expect(prompt?.summary).toContain('程序评审人：1 位');
  expect(prompt?.summary).not.toContain('Forged');
  expect(prompt?.summary?.includes('提审后将还原房主本地 P4 文件')).toBe(revertP4AfterShelve);
  expect(deps.revertAfterShelve).toHaveBeenCalledTimes(revertP4AfterShelve ? 1 : 0);
  expect(writes()).toHaveLength(1);
});

it('detects a remote text change during exclusive approval even when the file list is unchanged', async () => {
  const { deps, provider } = mcprFixture(true, mcprScope);
  const answer = deps.request.getMockImplementation()!;
  deps.request.mockImplementation(async (route, ctx, body) => route.startsWith('/api/submissions/jira/issues') ? {
    projectKey: 'SAGA', source: 'cache', items: [{ key: jiraKey, summary: 'Issue', status: 'Open' }],
  } : answer(route, ctx, body));
  const { options, request } = sharedApproval('exclusive');
  const service = createMekaReviewSubmitService({ ...deps, getRemoteProjectBackend: undefined, mcprProvider: () => provider }, options);
  const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, jiraKey, scope: 'remote' });
  request.mockImplementationOnce(async () => { provider.readFileDiff.mockResolvedValue({ diff: '+changed during approval' }); });
  await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, ownerApprovalRequested: true,
    revertP4AfterShelve: true, items: [{ ...candidate, selectedPaths: ['game.ts'] }] })).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
  expect(request.mock.lastCall?.[0].summary).not.toContain('提审后将还原房主本地 P4 文件');
  expect(provider.readFileDiff).toHaveBeenCalledTimes(2);
  expect(provider.publishReview).not.toHaveBeenCalled();
  expect(deps.request.mock.calls.some(([route]) => route === '/api/auto-review/runs/batch')).toBe(false);
});

it('merges PSB and MCPR open targets, filters by repository, and keeps the five newest distinct runs', async () => {
  const { deps, service, provider } = mcprFixture();
  const baseScan = provider.scanProjectRepos.getMockImplementation()!;
  provider.scanProjectRepos.mockImplementation(async id => {
    const scan = await baseScan(id);
    return { ...scan, candidates: scan.candidates.map(row => row.rootCheckout ? { ...row, repoKey: gitOpenTarget.repoKey } : row) };
  });
  const answer = deps.request.getMockImplementation()!;
  deps.request.mockImplementation(async (route, ctx, body) => {
    if (route === openReviewsRequest) return { openReviews: [{ ...gitOpenTarget, localCheckAssignee: designAssignee },
      { ...p4OpenTarget, revision: 4, updatedAt: 200, localCheckAssignee: null },
      ...Array.from({ length: 6 }, (_, i) => ({ ...gitOpenTarget, runId: 'git-run-' + i, updatedAt: i })),
      { ...p4OpenTarget, runId: 'private', repoKey: 'p4:other' },
      { ...gitOpenTarget, runId: 'unsafe', mergeRequestUrl: 'file:///private/path', updatedAt: 300 },
    ] };
    return { ...await answer(route, ctx, body) as object, openReviews: [p4OpenTarget] };
  });
  const { candidates } = await service.listCandidates({ sessionId: originSessionId, jiraKey });
  expect(deps.request).toHaveBeenCalledWith(openReviewsRequest, expect.anything());
  expect(candidates.map(candidate => candidate.openReviews?.map(row => [row.runId, row.revision]))).toEqual([
    [['run-1', 4]], [['git-run', 4], ['git-run-5', 4], ['git-run-4', 4], ['git-run-3', 4], ['git-run-2', 4]], undefined,
  ]);
  expect(candidates[0].openReviews?.[0]).not.toHaveProperty('depotRoot');
  expect(candidates[0].openReviews?.[0]?.localCheckAssignee).toBeNull();
  expect(candidates[1].openReviews?.[0]?.localCheckAssignee).toEqual(designAssignee);
  expect(candidates[1].openReviews?.[1]).not.toHaveProperty('localCheckAssignee');
});

it('bounds pure MCPR open review discovery when PSB does not respond', async () => {
  vi.useFakeTimers();
  try {
    const { deps, service } = mcprFixture(false, mcprScope);
    deps.request.mockImplementation(() => new Promise(() => {}));
    const results = service.listCandidates({ sessionId: originSessionId, jiraKey, scope: 'remote' });
    await vi.advanceTimersByTimeAsync(2_501);
    const { candidates } = await results;
    expect(deps.request).toHaveBeenCalledExactlyOnceWith(openReviewsRequest, expect.anything());
    expect(candidates).toHaveLength(2);
    expect(candidates.some(candidate => candidate.openReviews !== undefined)).toBe(false);
    expect(candidates.every(candidate => candidate.openReviewsUnavailable === true)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('includes remote project candidates just before the 5,500 ms diagnostics deadline', async () => {
  vi.useFakeTimers();
  try {
    const { service, provider } = mcprFixture(false, mcprScope);
    const scan = provider.scanProjectRepos.getMockImplementation()!;
    provider.scanProjectRepos.mockImplementationOnce(async id => {
      await new Promise(resolve => setTimeout(resolve, 5_499));
      return scan(id);
    });
    const pending = service.listCandidatesForDiagnostics({ sessionId: originSessionId }, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5_499);
    await expect(pending).resolves.toMatchObject({ candidates: [
      { targetType: 'mcpr_remote_git', repoKey: mcprRoot.repoKey }, { targetType: 'mcpr_remote_git', repoKey: mcprModule.repoKey },
    ] });
  } finally { vi.useRealTimers(); }
});

it('times out an unresponsive remote project diagnostics scan at 5,500 ms', async () => {
  vi.useFakeTimers();
  try {
    const { service, provider } = mcprFixture(false, mcprScope);
    provider.scanProjectRepos.mockImplementationOnce(() => new Promise(() => {}));
    const result = vi.fn();
    const pending = service.listCandidatesForDiagnostics({ sessionId: originSessionId }, new AbortController().signal).catch(result);
    await vi.advanceTimersByTimeAsync(5_499);
    expect(result).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(result).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'MEKA_REVIEW_TIMEOUT' }));
  } finally { vi.useRealTimers(); }
});

it.each(['pending_local_check', 'waiting_related_submissions'] as const)('lists and submits an update for an open review in %s', async pipelineStage => {
  const { deps, service } = fixture();
  const answer = deps.request.getMockImplementation()!;
  const target = { ...p4OpenTarget, pipelineStage };
  deps.request.mockImplementation(async (route, ctx, body) => route === openReviewsRequest
    ? { openReviews: [target, { ...target, runId: 'completed-run', pipelineStage: 'completed' }] }
    : answer(route, ctx, body));

  const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, jiraKey });
  expect(candidate.repoKey).toBe(target.repoKey);
  expect(candidate.openReviews).toEqual([expect.objectContaining({ runId: target.runId, revision: target.revision, pipelineStage })]);
  await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, items: [updateP4] }))
    .resolves.toMatchObject({ psbStatus: 'queued', runs: [{ runId: target.runId, publishStatus: 'created' }] });
  expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
    items: [expect.objectContaining({ updateRunId: target.runId, expectedRevision: target.revision })],
  }));
});

it.each(['missing', 'stale', 'other repository', 'incomplete'] as const)('blocks publication for a %s update target', async reason => {
  const { deps, service } = fixture();
  const answer = deps.request.getMockImplementation()!;
  const target = { ...p4OpenTarget, ...(reason === 'stale' ? { revision: 4 } : {}),
    ...(reason === 'other repository' ? { repoKey: 'p4:private' } : {}), ...(reason === 'incomplete' ? { changelist: undefined } : {}) };
  deps.request.mockImplementation(async (route, ctx, body) => route === openReviewsRequest
    ? { openReviews: reason === 'missing' ? [] : [target] } : answer(route, ctx, body));
  await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, items: [updateP4] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED', message: expect.stringContaining('切换为新建评审') });
  expect(deps.publishLocalP4Review).not.toHaveBeenCalled();
  expect(deps.request.mock.calls.some(([route]) => route === '/api/auto-review/runs/batch')).toBe(false);
});

it.each([false, true])('uses the authoritative P4 target and keeps the shelf when PSB failure is %s', async fail => {
  const { deps, service } = fixture();
  const answer = deps.request.getMockImplementation()!;
  deps.request.mockImplementation(async (route, ctx, body) => {
    if (route === openReviewsRequest) return { openReviews: [p4OpenTarget] };
    if (route === '/api/auto-review/runs/batch') {
      if (fail) throw createIpcError('MEKA_REVIEW_ACTIVE_RUN_CONFLICT', '原提审版本发生变化。');
      return { batchId: 'batch-1', runs: [{ attached: false, run: { id: p4OpenTarget.runId, repoKey: p4OpenTarget.repoKey,
        targetKey: '/historical/target', sessionId: 'original-session', pipelineStage: 'collecting', updated: true } }] };
    }
    return answer(route, ctx, body);
  });
  const response = await service.submitBatch({ originSessionId, jiraKey, reviewers, revertP4AfterShelve: true,
    items: [{ ...updateP4, expectedRevision: undefined }] });
  expect(deps.publishLocalP4Review).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
    reuseChangelist: localPublication.changelist, reuseMode: 'extend', existingReviewId: localPublication.reviewId, expectedRevision: 3,
  }), expect.anything());
  expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
    items: [expect.objectContaining({ updateRunId: p4OpenTarget.runId, expectedRevision: 3, externalP4Review: localPublication })],
  }));
  expect(response).toMatchObject({ psbStatus: fail ? 'failed' : 'queued', runs: [{ publishStatus: 'created',
    reviewUrl: localPublication.reviewUrl, ...(fail ? {} : { runId: p4OpenTarget.runId, updated: true }) }] });
  if (fail) {
    expect(deps.bindRun).not.toHaveBeenCalled();
    expect(deps.revertAfterShelve).not.toHaveBeenCalled();
  } else {
    expect(deps.bindRun).toHaveBeenCalledExactlyOnceWith(p4OpenTarget.runId, expect.anything(), 'original-session');
    expect(deps.bindRun).toHaveBeenCalledBefore(deps.revertAfterShelve);
  }
});

it.each([false, true])('appends a Git update and registers a P4 creation in the same batch (upper-case SHA: %s)', async uppercase => {
  const { deps, service, provider } = mcprFixture();
  const baseScan = provider.scanProjectRepos.getMockImplementation()!;
  provider.scanProjectRepos.mockImplementation(async id => {
    const scan = await baseScan(id);
    return { ...scan, candidates: [{ ...scan.candidates[0], repoKey: gitOpenTarget.repoKey }] };
  });
  const { repoKey, mergeRequestIid, mergeRequestUrl, sourceBranch, targetBranch } = gitOpenTarget;
  provider.publishReview.mockResolvedValue([{ remoteProjectId: 'mcpr-id', repoKey, mergeRequestIid, mergeRequestUrl, sourceBranch, targetBranch, commitSha: 'b'.repeat(40) }]);
  const answer = deps.request.getMockImplementation()!;
  deps.request.mockImplementation(async (route, ctx, body) => {
    if (route === openReviewsRequest) return { openReviews: [
      { ...gitOpenTarget, commitSha: uppercase ? gitOpenTarget.commitSha.toUpperCase() : gitOpenTarget.commitSha },
    ] };
    if (route === '/api/auto-review/runs/batch') return { batchId: 'batch-1', runs: [
      { attached: false, run: { id: 'run-1', repoKey: localCandidate.repoKey, targetKey: localCandidate.targetKey, pipelineStage: 'collecting' } },
      { attached: false, run: { id: gitOpenTarget.runId, repoKey, targetKey: 'mcpr:17', pipelineStage: 'remote_reviewing', updated: true } },
    ] };
    return answer(route, ctx, body);
  });
  const results = await service.submitBatch({ originSessionId, jiraKey, reviewers, items: [{ ...item, localCheckAssignee: null }, {
    ...mcprRoot, ...mcprWorker, repoKey, selectedPaths: ['game.ts'], submissionMode: 'update', updateRunId: gitOpenTarget.runId, expectedRevision: 4,
    localCheckAssignee: designAssignee,
  }] });
  expect(provider.publishReview).toHaveBeenCalledWith([expect.objectContaining({ branch: sourceBranch,
    expectedMergeRequestUrl: mergeRequestUrl, expectedAppendSha: gitOpenTarget.commitSha })]);
  expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({ items: [
    expect.objectContaining({ targetType: 'local_p4', localCheckAssignee: null }),
    expect.objectContaining({ updateRunId: gitOpenTarget.runId, expectedRevision: 4, localCheckAssignee: designAssignee,
      externalReview: expect.objectContaining({ mergeRequestIid }) }),
  ] }));
  expect(results.runs).toMatchObject([{ runId: 'run-1' }, { runId: gitOpenTarget.runId, updated: true, mergeRequestUrl }]);
});

it('registers the assignee on a PSB remote workspace review item', async () => {
  const { deps, service } = fixture(false, workspaceScope);
  const { candidates } = await service.listCandidates({ sessionId: originSessionId, jiraKey });
  const candidate = candidates.find(({ targetType }) => targetType === 'psb_remote_git')!;
  await service.submitBatch({ originSessionId, jiraKey, reviewers, items: [
    { ...candidate, selectedPaths: ['game.ts'], localCheckAssignee: designAssignee },
  ] });
  expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
    items: [expect.objectContaining({ targetType: 'psb_remote_git', localCheckAssignee: designAssignee })],
  }));
});

it.each(['shelf', 'revision', 'closed'] as const)('blocks exclusive publication when the approved update target changes (%s)', async drift => {
  const { deps } = fixture(true);
  const { options, request } = sharedApproval('exclusive');
  const answer = deps.request.getMockImplementation()!;
  let targets = [p4OpenTarget];
  deps.request.mockImplementation(async (route, ctx, body) => route === openReviewsRequest ? { openReviews: targets }
    : route.startsWith('/api/submissions/jira/issues') ? { projectKey: 'SAGA', source: 'cache', items: [{ key: jiraKey, summary: 'Issue', status: 'Open' }] }
      : answer(route, ctx, body));
  const service = createMekaReviewSubmitService({ ...deps, snapshotLocalFiles: async () => ['same-bytes'] }, options);
  const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, jiraKey });
  request.mockImplementationOnce(async () => {
    targets = drift === 'closed' ? [] : [{ ...p4OpenTarget, ...(drift === 'shelf' ? { shelfRevision: 'new-shelf' } : { revision: 4 }) }];
  });
  await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, ownerApprovalRequested: true,
    items: [{ ...updateP4, ...candidate, expectedRevision: undefined }] })).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
  expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ summary: expect.stringContaining('更新 Swarm #35') }));
  expect(deps.publishLocalP4Review).not.toHaveBeenCalled();
});

describe('MCPR review', () => {
  it.each([false, true])('returns the same sanitized rename metadata on discovery and refresh (shared: %s)', async shared => {
    const { deps } = fixture(shared, mcprScope);
    const branch = 'cindy-meka/feature/game-42';
    const review = { branch, commitSha: 'a'.repeat(40), mergeRequestIid: '42' };
    let changed = false;
    const provider = createMcprReviewProvider({ async callPluginCapability({ route }) {
      const submittedReview = { ...review, mergeRequestUrl: 'https://user:secret@git.example/team/game/-/merge_requests/42',
        hostPath: '/private/workspace' };
      return { ok: true, route, contractVersion: 1, output: route === 'git.preview' ? { changes: [
        { path: 'new.ts', originalPath: 'old.ts', kind: 'renamed', ...(changed ? {} : { submittedReview }) },
      ] } : {} };
    } });
    const service = createMekaReviewSubmitService({ ...deps, mcprProvider: () => provider }, { shared });
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId });
    expect(candidate.changedFiles).toEqual([
      { path: 'old.ts', action: 'delete', movedFile: 'new.ts', submittedReview: review },
      { path: 'new.ts', action: 'add', movedFile: 'old.ts', submittedReview: review },
    ]);
    const refreshed = await service.scanRepo(candidate);
    expect(refreshed.candidate?.changedFiles).toEqual(candidate.changedFiles);
    expect(JSON.stringify(refreshed)).not.toMatch(/private\/workspace|user:secret/u);
    changed = true;
    const updated = await service.scanRepo(candidate);
    expect(updated.candidate?.changedFiles.every(file => !('submittedReview' in file))).toBe(true);
  });

  it('lists roots without scanning and discovers only linked or explicitly requested projects', async () => {
    const { service, provider, deps } = mcprFixture();
    const params = { sessionId: originSessionId, scope: 'remote' as const };
    await expect(service.listAddableRepos(params)).resolves.toMatchObject({ supported: true, items: [
      { remoteProjectId: 'mcpr-id', alreadyIncluded: true }, { remoteProjectId: 'added', alreadyIncluded: false },
    ] });
    expect(provider.scanProjectRepos).not.toHaveBeenCalled();
    await expect(service.listCandidates(params)).resolves.toMatchObject({ candidates: [
      { ...mcprWorker, repoKind: 'git_root' }, { ...mcprWorker, repoKind: 'git_submodule' },
    ] });
    await expect(service.listCandidates({ ...params, filterRemoteProjectId: 'added' })).resolves.toMatchObject({ candidates: [
      { remoteProjectId: 'added', repoKind: 'git_root' }, { remoteProjectId: 'added', repoKind: 'git_submodule' },
    ] });
    expect(provider.scanProjectRepos.mock.calls).toEqual([['mcpr-id'], ['added']]);
    expect(deps.request).not.toHaveBeenCalled();
    const unlinked = mcprFixture(false, localScope, false);
    await expect(unlinked.service.listCandidates(params)).resolves.toMatchObject({ candidates: [] });
    expect(unlinked.provider.scanProjectRepos).not.toHaveBeenCalled();
  });

  it('scans only the bound MCPR project and reads its submodule diff for preview and analysis', async () => {
    const { service, provider, deps } = mcprFixture(false, mcprScope);
    await expect(service.listCandidates({ sessionId: originSessionId, scope: 'local' })).resolves.toMatchObject({ candidates: [] });
    await expect(service.listCandidates({ sessionId: originSessionId, filterRemoteProjectId: 'other' })).resolves.toMatchObject({ candidates: [] });
    const { candidates: [, candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'remote', extraRemoteProjectIds: ['other'] });
    expect(candidate).toMatchObject({ sourceKind: 'main_session', sessionId: originSessionId, remoteProjectId: 'mcpr-id' });
    await expect(service.scanRepo(candidate)).resolves.toMatchObject({ candidate: { repoKind: 'git_submodule' } });
    await expect(service.readFileDiff({ ...candidate, filePath: 'game.ts' })).resolves.toEqual({ diff: '+mcpr' });
    await expect(service.analyzeScope({ sessionId: originSessionId, jira: { key: jiraKey, summary: 'Game', status: 'Open' }, candidates: [candidate] }))
      .resolves.toMatchObject({ ok: true });
    expect(provider.readFileDiff.mock.calls).toEqual([['mcpr-id', 'game.ts', 'tools'], ['mcpr-id', 'game.ts', 'tools']]);
    expect(provider.scanProjectRepos.mock.calls).toEqual([['mcpr-id'], ['mcpr-id']]);
    expect(deps.scanCandidateChanges).not.toHaveBeenCalled();
    expect(deps.request).not.toHaveBeenCalled();
  });

  it('keeps shared discovery confined to current task bindings', async () => {
    const { service, provider, deps } = mcprFixture(true);
    const params = { sessionId: originSessionId, extraRemoteProjectIds: ['private'] };
    await expect(service.listAddableRepos(params)).resolves.toEqual({ supported: false, items: [] });
    const { candidates } = await service.listCandidates({ ...params, scope: 'remote' });
    expect(candidates).toHaveLength(2);
    expect(provider.listAddableRoots).not.toHaveBeenCalled();
    expect(provider.scanProjectRepos).toHaveBeenCalledExactlyOnceWith('mcpr-id');
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, extraRemoteProjectIds: ['private'], items: [{
      ...candidates[0], targetKey: 'mcpr:private', repoKey: 'mcpr:private', selectedPaths: ['game.ts'],
    }] })).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    expect(provider.publishReview).not.toHaveBeenCalled();
    deps.collectCandidateWorkspaces.mockResolvedValueOnce({ originScope: localScope, originSessionId, deviceId: 'device',
      localCandidates: [], linkedRemoteWorkspaces: [], linkedMcprProjects: [] });
    await expect(service.readFileDiff({ ...candidates[0], filePath: 'game.ts' })).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    expect(provider.readFileDiff).not.toHaveBeenCalled();
  });

  it.each([true, false])('registers authoritative MCPR receipts in one batch when mixed=%s', async mixed => {
    const { service, provider, deps, mcprProvider } = mcprFixture();
    const baseScan = provider.scanProjectRepos.getMockImplementation()!;
    provider.scanProjectRepos.mockImplementation(async id => {
      const result = await baseScan(id);
      return { ...result, candidates: result.candidates.map(repo => repo.rootCheckout ? { ...repo,
        changedFiles: [...repo.changedFiles, { path: 'tools', action: 'edit' }] } : repo) };
    });
    const { candidates } = await service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    const scan = provider.scanProjectRepos.getMockImplementation()!;
    if (!mixed) provider.scanProjectRepos.mockImplementationOnce(async id => {
      const result = await scan(id);
      return { ...result, candidates: result.candidates.map(row => row.rootCheckout ? { ...row, branch: 'cindy-meka/feature/game' } : row) };
    });
    const receipt = { remoteProjectId: 'mcpr-id', repoKey: 'gitlab:team/game', mergeRequestIid: 17,
      mergeRequestUrl: 'https://gitlab.example.test/team/game/-/merge_requests/17', sourceBranch: 'review/game', targetBranch: 'main',
      commitSha: 'a'.repeat(40) };
    const moduleReceipt = { ...receipt, submodulePath: 'tools', repoKey: 'gitlab:team/tools', mergeRequestIid: 18,
      mergeRequestUrl: 'https://gitlab.example.test/team/tools/-/merge_requests/18' };
    provider.publishReview.mockImplementation(async ([row]) => [row.submodulePath ? moduleReceipt : receipt]);
    const request = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (...args) => {
      if (!args[0].endsWith('/runs/batch')) return request(...args);
      const { items, batchId } = args[2] as { batchId: string; items: Array<{ repoKey: string; targetKey: string }> };
      return { batchId, runs: items.map(({ repoKey, targetKey }, i) => ({
        attached: false, run: { id: 'run/' + i, repoKey, targetKey, pipelineStage: 'collecting',
          ...(repoKey.startsWith('p4:') ? { clNumber: 6612134, swarmReviewId: 35, externalReviewUrl: 'https://swarm.example.test/reviews/35',
            submitTitle: 'PSB P4 title', remoteRepoAddress: 'ssl:p4.example.test:1666 //depot/game' }
            : { branch: 'workspace-branch', headSha: 'old', mergeRequestUrl: 'javascript:alert(1)' }) },
      })) };
    });
    const description = ['Repair startup.', '', '- Preserve exact paths.'].join(String.fromCharCode(10));
    const items = [...(mixed ? [item] : []), ...candidates.map(row => ({ ...row, description, selectedPaths: row.rootCheckout ? ['game.ts', 'tools'] : ['game.ts'] }))];
    const result = await service.submitBatch({ originSessionId, jiraKey, jiraTitle: 'Game', submitSummary: 'Fix', reviewers, autoMerge: true, items });
    expect(result.batchId).toMatch(mixed ? /^batch-1$/u : /^[a-f0-9-]{36}$/u);
    expect(result).toMatchObject({ jiraKey, jiraTitle: 'Game', reviewers, autoMerge: true,
      psbBatchUrl: 'https://psb.example.test/cindy-meka/auto-review?batchId=' + result.batchId,
      runs: [
        ...(mixed ? [{ repoKind: 'p4', targetType: 'local_p4', fileCount: 1, submitTitle: 'PSB P4 title', submitSummary: 'Fix',
          changelistId: '6612134', reviewId: '35', reviewUrl: 'https://swarm.example.test/reviews/35',
          remoteRepoAddress: 'ssl:p4.example.test:1666 //depot/game', psbRunUrl: 'https://psb.example.test/cindy-meka/auto-review/run%2F0' }] : []),
        { repoKind: 'git_root', targetType: 'mcpr_remote_git', displayName: 'Remote game', fileCount: 2,
          branch: receipt.sourceBranch, targetBranch: receipt.targetBranch, mergeRequestIid: '17',
          mergeRequestUrl: receipt.mergeRequestUrl, commitSha: receipt.commitSha },
        { repoKind: 'git_submodule', targetType: 'mcpr_remote_git', mergeRequestIid: '18', mergeRequestUrl: moduleReceipt.mergeRequestUrl },
      ] });
    expect(deps.request.mock.calls.map(([route]) => route)).toEqual(['/api/people?discipline=program',
      ...(mixed ? ['/api/auto-review/candidates/resolve'] : []), '/api/auto-review/runs/batch']);
    expect(provider.publishReview).toHaveBeenNthCalledWith(2, [
      expect.objectContaining({ remoteProjectId: 'mcpr-id', selectedPaths: ['game.ts', 'tools'], submitTitle: 'SAGA-101 Game - Fix', description }),
    ]);
    expect(provider.publishReview).toHaveBeenNthCalledWith(1, [
      expect.objectContaining({ submodulePath: 'tools', submoduleTargetBranch: 'tools-stable', type: 'feature',
        selectedPaths: ['game.ts'], submitTitle: 'SAGA-101 Game - Fix', description }),
    ]);
    expect(mcprProvider).toHaveBeenLastCalledWith(expect.anything(), { tools: moduleReceipt.commitSha });
    const rootPublication = provider.publishReview.mock.lastCall![0][0];
    expect(rootPublication).toHaveProperty('type', 'feature');
    expect(rootPublication).not.toHaveProperty('branch');
    expect(candidates[0]).not.toHaveProperty('mcprPolicy');
    expect(provider.publishReview.mock.invocationCallOrder[0]).toBeLessThan(deps.request.mock.invocationCallOrder.at(-1)!);
    if (mixed) expect(deps.bindRun).toHaveBeenCalledExactlyOnceWith('run/0', expect.anything());
    expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
      batchId: result.batchId, reviewers, autoMerge: true, items: [
        ...(mixed ? [expect.objectContaining({ targetType: 'local_p4', bindLocalSession: true, externalP4Review: localPublication })] : []),
        expect.objectContaining({ targetType: 'mcpr_remote_git', repoKey: receipt.repoKey, targetKey: 'mcpr:17',
          externalReview: { mergeRequestIid: 17, mergeRequestUrl: receipt.mergeRequestUrl, sourceBranch: receipt.sourceBranch,
            targetBranch: 'main', commitSha: receipt.commitSha } }),
        expect.objectContaining({ targetType: 'mcpr_remote_git', repoKey: moduleReceipt.repoKey, targetKey: 'mcpr:18' }),
      ],
    }));
  });

  it('registers the successful P4 item when MCPR publication fails', async () => {
    const { service, provider, deps } = mcprFixture();
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    provider.publishReview.mockRejectedValueOnce(new Error('请先结束该远程项目上的活跃 Worker 后再提审'));
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers,
      items: [item, { ...candidate, selectedPaths: ['game.ts'] }] })).resolves.toMatchObject({ ok: false, psbStatus: 'queued', runs: [
      { runId: 'run-1', publishStatus: 'created', psbStatus: 'queued' },
      { runId: '', publishStatus: 'failed', publishError: '请先结束该远程项目上的活跃 Worker 后再提审' },
    ] });
    expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
      items: [expect.objectContaining({ targetType: 'local_p4', externalP4Review: localPublication })],
    }));
    expect(deps.notifySubmitted).toHaveBeenCalledOnce();
    expect(listMekaReviewEvents({ sessionId: originSessionId }).find(event => event.action === 'submit-batch')).toMatchObject({
      ok: false, errorCode: 'MEKA_REVIEW_UNAVAILABLE', message: '请先结束该远程项目上的活跃 Worker 后再提审',
    });
  });

  it.each([
    'branch-required', 'future-blocker',
  ])('preserves the safe MCPR diagnostic for a blocked mixed batch (%s)', async reason => {
    const { service, provider, deps } = mcprFixture();
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    const publish = createMcprReviewProvider({
      async callPluginCapability({ route, contractVersion }) {
        expect(route).toBe('git.submit');
        return { ok: true, route, contractVersion, output: {
          status: 'blocked', blocked: { reason, message: 'Authorization: Bearer private-value at C:/private/path' },
        } };
      },
    });
    provider.publishReview.mockImplementation(publish.publishReview);
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers,
      items: [item, { ...candidate, selectedPaths: ['game.ts'] }] })).resolves.toMatchObject({ runs: [
      { runId: 'run-1' }, { runId: '', publishStatus: 'failed', publishError: 'Authorization: [redacted] at C:/private/path', publishErrorDetails: { code: reason } },
    ] });
    expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
      items: [expect.objectContaining({ targetType: 'local_p4' })],
    }));
  });
});

describe('Meka review submission', () => {
  it.each([false, true])('registers the existing P4 publication after a failed registration (exclusive: %s)', async exclusive => {
    const { deps } = fixture(exclusive);
    const { options, request } = sharedApproval('exclusive');
    const service = createMekaReviewSubmitService({ ...deps, snapshotLocalFiles: async () => ['same-bytes'] }, exclusive ? options : undefined);
    const registration = { changelistId: String(localPublication.changelist), reviewId: localPublication.reviewId, shelfRevision: 'a'.repeat(64) };
    const externalP4Review = { ...localPublication, shelfRevision: registration.shelfRevision,
      reviewUrl: 'https://p4swarm.xindong.com/reviews/' + registration.reviewId };
    deps.publishLocalP4Review.mockResolvedValue({ status: 'created', externalP4Review, bindRun: deps.bindRun, revertAfterShelve: deps.revertAfterShelve });
    let failRegistration = true;
    const answer = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (route, ctx, body) => {
      if (route === openReviewsRequest) return { openReviews: [] };
      if (route.startsWith('/api/submissions/jira/issues')) return { projectKey: 'SAGA', source: 'cache',
        items: [{ key: jiraKey, summary: 'Issue', status: 'Open' }] };
      if (failRegistration && route.endsWith('/runs/batch')) throw new Error('Registration failed');
      return answer(route, ctx, body);
    });
    const params = { originSessionId, jiraKey, reviewers, revertP4AfterShelve: true, ownerApprovalRequested: exclusive };
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, jiraKey });
    const selection = { ...candidate, selectedPaths: ['game.ts'] };
    const receipt = await service.submitBatch({ ...params, items: [selection] });
    expect(receipt.runs[0]).toMatchObject({ publishStatus: 'created', psbStatus: 'failed', retryP4Registration: registration });
    expect(deps.bindRun).not.toHaveBeenCalled();
    expect(deps.revertAfterShelve).not.toHaveBeenCalled();

    deps.scanCandidateChanges.mockResolvedValue({ originSessionId, results: [{ directory: local.canonicalDir, hasChanges: true, files: [
      { path: 'game.ts', action: 'edit', isBinary: false, changelist: registration.changelistId, shelved: true,
        submittedReview: { kind: 'p4', ...registration, reviewUrl: externalP4Review.reviewUrl, jiraKey,
          ...(exclusive ? {} : { psbRegistered: false }) } },
    ] }] });
    const listed = await service.listCandidates({ sessionId: originSessionId, jiraKey });
    expect(listed.candidates[0].changedFiles[0].submittedReview).toMatchObject({ psbRegistered: false });
    if (exclusive) request.mockClear();
    failRegistration = false;
    await expect(service.submitBatch({ ...params, items: [{ ...selection,
      ...(exclusive ? {} : { retryP4Registration: receipt.runs[0].retryP4Registration }) }] })).resolves.toMatchObject({
      psbStatus: 'queued', runs: [{ runId: 'run-1', localRevert: { status: 'reverted' } }],
    });
    expect(deps.publishLocalP4Review).toHaveBeenLastCalledWith(expect.anything(),
      expect.objectContaining({ retryP4Registration: registration }), expect.anything());
    expect(deps.request).toHaveBeenCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
      items: [expect.objectContaining({ externalP4Review })],
    }));
    expect(deps.bindRun).toHaveBeenCalledBefore(deps.revertAfterShelve);
    if (exclusive) expect(request).toHaveBeenCalledOnce();
  });

  it.each([false, true])('keeps an unrelated numbered shelf blocked even with reopen consent (exclusive: %s)', async exclusive => {
    const { deps } = fixture(exclusive);
    const { options, request } = sharedApproval('exclusive');
    const service = createMekaReviewSubmitService({ ...deps, snapshotLocalFiles: async () => ['same-bytes'] }, exclusive ? options : undefined);
    const answer = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (route, ctx, body) => route === openReviewsRequest ? { openReviews: [] }
      : route.startsWith('/api/submissions/jira/issues') ? { projectKey: 'SAGA', source: 'cache', items: [{ key: jiraKey, summary: 'Issue', status: 'Open' }] }
        : answer(route, ctx, body));
    deps.scanCandidateChanges.mockResolvedValue({ originSessionId, results: [{ directory: local.canonicalDir, hasChanges: true,
      files: [{ path: 'game.ts', action: 'edit', isBinary: false, changelist: '7', shelved: true }] }] });
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, jiraKey });
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, ownerApprovalRequested: exclusive,
      items: [{ ...candidate, selectedPaths: ['game.ts'], allowReopenFromChangelists: [7] }] }))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    expect(request).not.toHaveBeenCalled();
    expect(deps.publishLocalP4Review).not.toHaveBeenCalled();
  });

  it.each(['P4_CHARSET_ERROR', 'P4_CROSS_CL_CONFLICT'] as const)(
    'reports %s from local publication in the receipt, recent events and host logs', async (code) => {
      const { service, deps } = fixture();
      const detail = 'Native publication was blocked';
      const raw = detail + ' at C:\\private\\workspace Authorization: Bearer fixture-secret\n    at internal-stack';
      if (code === 'P4_CHARSET_ERROR') deps.publishLocalP4Review.mockRejectedValueOnce(new P4CliDiagnostic(raw, undefined, code));
      else deps.publishLocalP4Review.mockResolvedValueOnce({ status: 'failed', changelist: 6612134, code, error: raw });

      const result = await service.submitBatch({ originSessionId, jiraKey, reviewers, items: [item] });
      expect(result).toMatchObject({ ok: false, errorCode: code, runs: [{ publishStatus: 'failed', publishError: expect.stringContaining(detail), publishErrorDetails: { code } }] });
      expect(result.runs[0].publishError).toContain('C:\\private\\workspace');
      expect(deps.request.mock.calls.some(([route]) => route.endsWith('/runs/batch'))).toBe(false);
      const event = listMekaReviewEvents({ sessionId: originSessionId }).find(row => row.action === 'publish-local-p4');
      expect(event).toMatchObject({ errorCode: code, ok: false, message: expect.stringContaining(detail) });
      expect(logWarn).toHaveBeenLastCalledWith('review submit failed to publish local P4 review', { errorCode: code, message: expect.stringContaining(detail) });
      expect(JSON.stringify([result.runs[0].publishError, event, logWarn.mock.lastCall])).not.toMatch(/fixture-secret|internal-stack/u);
    },
  );
  it('waits for a verified PSB run and a completed journal binding before restoring files', async () => {
    const { service, deps } = fixture();
    const binding = Promise.withResolvers<void>();
    const complete = Promise.withResolvers<void>();
    deps.bindRun.mockImplementationOnce(async () => { binding.resolve(); await complete.promise; });
    const pending = service.submitBatch({ originSessionId, jiraKey, reviewers, revertP4AfterShelve: true, items: [item] });
    await binding.promise;
    expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.not.objectContaining({ revertP4AfterShelve: true }));
    expect(deps.bindRun).toHaveBeenCalledExactlyOnceWith('run-1', expect.anything());
    expect(deps.revertAfterShelve).not.toHaveBeenCalled();
    complete.resolve();
    await expect(pending).resolves.toMatchObject({ batchId: 'batch-1', psbStatus: 'queued', runs: [{ runId: 'run-1', psbStatus: 'queued',
      publishStatus: 'created', localRevert: { status: 'reverted', revertedCount: 1 } }] });
    expect(deps.revertAfterShelve).toHaveBeenCalledOnce();
  });

  it.each([undefined, false])('keeps local changes when restore intent is %s', async revertP4AfterShelve => {
    const { service, deps } = fixture();
    const result = await service.submitBatch({ originSessionId, jiraKey, reviewers, items: [item],
      ...(revertP4AfterShelve !== undefined ? { revertP4AfterShelve } : {}) });
    expect(result.runs[0]).toMatchObject({ runId: 'run-1', psbStatus: 'queued' });
    expect(result.runs[0]).not.toHaveProperty('localRevert');
    expect(deps.revertAfterShelve).not.toHaveBeenCalled();
  });

  it.each(['swarm', 'binding', 'unverified'] as const)('keeps local changes after %s fails', async phase => {
    const { service, deps } = fixture();
    if (phase === 'swarm') deps.publishLocalP4Review.mockResolvedValueOnce({ status: 'failed', changelist: 6612134 });
    if (phase === 'binding') deps.bindRun.mockRejectedValueOnce(new Error('Binding failed at C:/private/worktree Authorization: Bearer fixture-secret'));
    if (phase === 'unverified') {
      const request = deps.request.getMockImplementation()!;
      deps.request.mockImplementation(async (...args) => args[0].endsWith('/runs/batch') ? { batchId: 'wrong-batch', runs: [] } : request(...args));
    }
    const receipt = await service.submitBatch({ originSessionId, jiraKey, reviewers, revertP4AfterShelve: true, items: [item] });
    expect(receipt.psbStatus).toBe(phase === 'binding' ? 'queued' : 'failed');
    expect(receipt.runs[0]).toMatchObject({ changelistId: '6612134', publishStatus: phase === 'swarm' ? 'failed' : 'created' });
    expect(receipt.runs[0]).not.toHaveProperty('localRevert');
    expect(deps.revertAfterShelve).not.toHaveBeenCalled();
    if (phase === 'binding') {
      const event = listMekaReviewEvents({ sessionId: originSessionId }).find(event => event.action === 'bind-local-p4');
      expect(event).toMatchObject({ ok: false, message: expect.stringContaining('Binding failed at <path>') });
      expect(logWarn).toHaveBeenLastCalledWith('无法关联 P4 提审日志与 PSB 提审单。', { detail: expect.stringContaining('Binding failed at <path>') });
      expect(JSON.stringify([event, logWarn.mock.lastCall])).not.toMatch(/private\/worktree|fixture-secret/u);
    }
  });

  it.each(['partial', 'failed', 'throw', 'timeout'] as const)('preserves registered review receipts after restore %s', async outcome => {
    const { service, deps } = fixture();
    const hostPath = 'C:/private/worktree';
    const sensitive = 'Authorization: Bearer fixture-secret';
    const entered = Promise.withResolvers<AbortSignal>();
    deps.revertAfterShelve.mockImplementationOnce(async ({ signal }) => {
      entered.resolve(signal);
      if (outcome === 'timeout') return new Promise(() => {});
      if (outcome === 'throw') throw new Error(hostPath + ' ' + sensitive);
      return { status: outcome, revertedCount: 0, skippedFiles: ['game.ts', 'unselected.ts', hostPath],
        error: 'File changed at ' + hostPath + ' ' + sensitive };
    });
    vi.useFakeTimers();
    try {
      const pending = service.submitBatch({ originSessionId, jiraKey, reviewers, revertP4AfterShelve: true, items: [item] });
      const signal = await entered.promise;
      if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(35_000);
      const receipt = await pending;
      expect(signal.aborted).toBe(outcome === 'timeout');
      expect(receipt).toMatchObject({ batchId: 'batch-1', psbStatus: 'queued', runs: [{ runId: 'run-1', psbStatus: 'queued',
        publishStatus: 'created', changelistId: '6612134', reviewUrl: localPublication.reviewUrl,
        localRevert: { status: outcome === 'partial' ? 'partial' : 'failed', revertedCount: 0, error: expect.any(String),
          ...(outcome === 'partial' || outcome === 'failed' ? { skippedFiles: ['game.ts'] } : {}) } }] });
      expect(receipt).not.toHaveProperty('ok', false);
      const event = listMekaReviewEvents({ sessionId: originSessionId }).find(event => event.action === 'revert-local-p4');
      const localRevert = receipt.runs[0].localRevert!;
      if (outcome === 'partial' || outcome === 'failed') expect(localRevert.error).toContain('File changed at ' + hostPath);
      const errorCode = outcome === 'timeout' ? 'MEKA_REVIEW_TIMEOUT' : 'MEKA_REVIEW_UNAVAILABLE';
      expect(event).toMatchObject({ ok: false, errorCode });
      expect(event?.message).not.toContain(hostPath);
      expect(event?.timedOut).toBe(outcome === 'timeout' ? true : undefined);
      expect(logWarn).toHaveBeenLastCalledWith(expect.any(String), { errorCode, timedOut: outcome === 'timeout',
        detail: expect.any(String), revertedCount: 0, skippedCount: outcome === 'partial' || outcome === 'failed' ? 1 : 0 });
      expect(JSON.stringify([receipt, event, logWarn.mock.lastCall])).not.toMatch(/fixture-secret|unselected\.ts/u);
      expect(deps.notifySubmitted).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('retains the decoded PSB conflict and records a failed batch while preserving the published review', async () => {
    const { service, deps } = fixture();
    const request = deps.request.getMockImplementation()!;
    const detail = '所选文件与进行中的提审重叠';
    const errorCode = 'MEKA_REVIEW_ACTIVE_RUN_CONFLICT';
    deps.request.mockImplementation(async (route, ctx, body) => {
      if (route.endsWith('/runs/batch')) throw createIpcError(errorCode, detail);
      return request(route, ctx, body);
    });
    const response = await service.submitBatch({ originSessionId, jiraKey, reviewers, items: [item] });
    expect(response).toMatchObject({ batchId: 'batch-1', ok: false, errorCode, psbStatus: 'failed',
      psbError: detail,
      runs: [{ runId: '', publishStatus: 'created', psbStatus: 'failed', psbError: expect.stringContaining(detail),
        changelistId: String(localPublication.changelist), reviewUrl: localPublication.reviewUrl }],
    });
    expect(listMekaReviewEvents({ sessionId: originSessionId }).filter(event =>
      event.action === 'submit-batch' || event.action === 'psb_batch_register').slice(0, 2)).toMatchObject([
      { action: 'submit-batch', ok: false, errorCode, message: expect.stringContaining(detail) },
      { action: 'psb_batch_register', ok: false, errorCode, message: expect.stringContaining(detail) },
    ]);
  });

  it.each(['http', 'timeout'])('preserves P4 and MCPR products when PSB registration fails (%s)', async failure => {
    const { service, provider, deps } = mcprFixture();
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    const mergeRequestUrl = 'https://gitlab.example.test/team/game/-/merge_requests/17';
    provider.publishReview.mockResolvedValue([{ remoteProjectId: 'mcpr-id', repoKey: 'gitlab:team/game', mergeRequestIid: 17,
      mergeRequestUrl, sourceBranch: 'review/game', targetBranch: 'main', commitSha: 'a'.repeat(40) }]);
    const request = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (...args) => {
      if (!args[0].endsWith('/runs/batch')) return request(...args);
      if (failure === 'http') throw new Error('HTTP 500 Authorization: Bearer hidden C:/workspace/path\n    at internalPsB');
      return new Promise(() => {});
    });
    vi.useFakeTimers();
    try {
      const pending = service.submitBatch({ originSessionId, jiraKey, reviewers, revertP4AfterShelve: true,
        items: [item, { ...candidate, selectedPaths: ['game.ts'] }] });
      await vi.advanceTimersByTimeAsync(12_001);
      const response = await pending;
      expect(response).toMatchObject({ batchId: 'batch-1', psbStatus: 'failed', psbError: expect.stringContaining(failure === 'http' ? 'HTTP 500' : '提审请求超时'), runs: [
        { runId: '', publishStatus: 'created', psbStatus: 'failed', changelistId: '6612134', reviewId: '35', reviewUrl: localPublication.reviewUrl },
        { runId: '', publishStatus: 'created', psbStatus: 'failed', mergeRequestIid: '17', mergeRequestUrl },
      ] });
      expect(JSON.stringify(response)).not.toMatch(/hidden|internalPsB/u);
      const failedEvent = listMekaReviewEvents({ sessionId: originSessionId }).find(event => event.action === 'psb_batch_register');
      expect(failedEvent).toMatchObject({ ok: false, errorCode: failure === 'http' ? 'MEKA_REVIEW_UNAVAILABLE' : 'MEKA_REVIEW_TIMEOUT' });
      if (failure === 'http') {
        expect(failedEvent?.message).toContain('HTTP 500');
        expect(failedEvent?.message).not.toMatch(/hidden|workspace\/path|internalPsB/u);
      } else expect(failedEvent?.timedOut).toBe(true);
      expect(deps.bindRun).not.toHaveBeenCalled();
      expect(deps.revertAfterShelve).not.toHaveBeenCalled();
      expect(deps.notifySubmitted).not.toHaveBeenCalled();
      expect(deps.request.mock.calls.filter(([route]) => route.endsWith('/runs/batch'))).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it('recovers an unconfirmed PSB registration after recreating the service and never republishes', async () => {
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY)');
      db.exec("INSERT INTO sessions VALUES ('session-1')");
      db.exec(readFileSync(new URL('../../../../drizzle/0174_meka_submit_runs.sql', import.meta.url), 'utf8'));
      const submitRuns = () => createMekaSubmitRunCore<MekaSubmitPsbRegistration>({ drizzle: drizzle(db, { schema }) });
      const { deps } = fixture();
      deps.publishLocalP4Review.mockResolvedValueOnce({ status: 'created', externalP4Review: { ...localPublication, shelfRevision: 'a'.repeat(64) },
        bindRun: deps.bindRun, revertAfterShelve: deps.revertAfterShelve });
      const request = deps.request.getMockImplementation()!;
      let written = false;
      deps.request.mockImplementation(async (...args) => {
        if (args[0].endsWith('/runs/batch') && !written) {
          written = true;
          const active = await submitRuns().getActiveRunBySession(originSessionId);
          expect(active).toMatchObject({ status: 'executing', payload: { registration: { body: args[2] } } });
          throw new Error('PSB connection dropped after dispatch');
        }
        return request(...args);
      });
      const first = createMekaReviewSubmitService({ ...deps, submitRuns });
      const input = { originSessionId, jiraKey, reviewers, items: [item] };
      const receipt = await first.submitBatch(input);
      expect(receipt.runs[0].retryP4Registration).toBeDefined();
      expect(await submitRuns().getActiveRunBySession(originSessionId)).toMatchObject({ status: 'outcome_unknown' });
      first.dispose();
      const second = createMekaReviewSubmitService({ ...deps, submitRuns });
      await expect(second.submitBatch(input)).rejects.toMatchObject({ details: { recoveryStrategy: 'readonly_reconcile' } });
      await expect(second.submitBatch({ ...input, items: [{ ...item, retryP4Registration: receipt.runs[0].retryP4Registration }] }))
        .resolves.toMatchObject({ psbStatus: 'queued', runs: [{ runId: 'run-1' }] });
      expect(deps.publishLocalP4Review).toHaveBeenCalledOnce();
      const registrations = deps.request.mock.calls.filter(([route]) => route.endsWith('/runs/batch'));
      expect(registrations).toHaveLength(2);
      expect(registrations[1][2]).toEqual(registrations[0][2]);
      expect(await submitRuns().getActiveRunBySession(originSessionId)).toBeUndefined();
      expect((await submitRuns().listRecentRuns(originSessionId))[0]).toMatchObject({ status: 'completed' });
      second.dispose();
    } finally { db.close(); }
  });

  it.each([false, true])('retries the same MCPR registration after publication with no Git changes left (exclusive: %s)', async exclusive => {
    const { deps, provider, mcprProvider } = mcprFixture(exclusive, mcprScope);
    const { options, request } = sharedApproval('exclusive');
    const service = createMekaReviewSubmitService({ ...deps, getRemoteProjectBackend: undefined, mcprProvider }, exclusive ? options : undefined);
    const externalReview = { mergeRequestIid: 17, mergeRequestUrl: 'https://gitlab.example.test/team/game/-/merge_requests/17',
      sourceBranch: 'review/game', targetBranch: 'main', commitSha: 'a'.repeat(40) };
    provider.publishReview.mockResolvedValue([{ remoteProjectId: 'mcpr-id', repoKey: 'gitlab:team/game', ...externalReview }]);
    const answer = deps.request.getMockImplementation()!;
    const bodies: unknown[] = [];
    deps.request.mockImplementation(async (route, ctx, body) => {
      if (route.startsWith('/api/submissions/jira/issues')) return { projectKey: 'SAGA', source: 'live',
        items: [{ key: jiraKey, summary: 'Issue', status: 'Open' }] };
      if (route !== '/api/auto-review/runs/batch') return answer(route, ctx, body);
      bodies.push(structuredClone(body));
      if (bodies.length <= 2) throw new Error('PSB temporarily unavailable');
      const { batchId, items } = body as { batchId: string; items: { repoKey: string; targetKey: string }[] };
      return { batchId, runs: items.map(({ repoKey, targetKey }) => ({ attached: true,
        run: { id: 'registered-mr', repoKey, targetKey, pipelineStage: 'collecting' } })) };
    });
    const selected = { ...mcprRoot, sourceKind: 'main_session' as const, sessionId: originSessionId, selectedPaths: ['game.ts'] };
    const input = { originSessionId, jiraKey, reviewers, ownerApprovalRequested: exclusive, items: [selected] };
    const failed = await service.submitBatch(input);
    expect(failed.batchId).toMatch(/^[a-f0-9-]{36}$/u);
    expect(failed.runs[0]).toMatchObject({ psbStatus: 'failed', retryGitRegistration: { batchId: failed.batchId, externalReview } });
    const retryGitRegistration = failed.runs[0].retryGitRegistration!;
    const retry = { ...input, items: [{ ...selected, retryGitRegistration }] };
    provider.scanProjectRepos.mockClear().mockRejectedValue(new Error('Worktree cannot be scanned'));
    await expect(service.submitBatch({ ...retry, originSessionId: 'other-session' }))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    await expect(service.submitBatch({ ...retry, items: [{ ...selected, retryGitRegistration: {
      ...retryGitRegistration, externalReview: { ...externalReview, commitSha: 'b'.repeat(40) },
    } }] })).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    await expect(service.submitBatch(retry)).resolves.toMatchObject({ ok: false, batchId: failed.batchId, psbStatus: 'failed' });
    await expect(service.submitBatch(retry)).resolves.toMatchObject({ batchId: failed.batchId, psbStatus: 'queued', runs: [{ runId: 'registered-mr' }] });
    expect(bodies).toEqual([bodies[0], bodies[0], bodies[0]]);
    expect(bodies[0]).toMatchObject({ items: [{ idempotencyKey: expect.stringMatching(/^batch:/u), externalReview }] });
    expect(provider.publishReview).toHaveBeenCalledOnce();
    expect(provider.scanProjectRepos).not.toHaveBeenCalled();
    if (exclusive) expect(request).toHaveBeenCalledTimes(3);
  });

  it('formats one-line review titles and strips an existing Jira prefix from legacy descriptions', () => {
    expect(formatMekaReviewTitle({ jiraKey, jiraTitle: 'Game\nstartup', submitSummary: 'Fix initialization' }))
      .toBe('SAGA-101 Game startup - Fix initialization');
    expect(formatMekaReviewTitle({ jiraKey, jiraTitle: 'Game startup' })).toBe('SAGA-101 Game startup');
    expect(formatMekaReviewTitle({ jiraKey, submitSummary: 'Fix initialization' })).toBe('SAGA-101 Fix initialization');
    expect(formatMekaReviewTitle({ jiraKey, description: '[saga-101] Fix initialization' })).toBe('SAGA-101 Fix initialization');
    expect(formatMekaReviewTitle({ jiraKey, description: 'SAGA-101' })).toBe(jiraKey);
    expect(formatMekaReviewTitle({ fallbackEmpty: 'New\nreview' })).toBe('New review');
    expect(formatMekaReviewTitle({ jiraKey, jiraTitle: 'a'.repeat(250) })).toHaveLength(200);
  });

  it('removes controls and fullwidth punctuation from a legacy Jira prefix', () => {
    expect(formatMekaReviewTitle({ jiraKey, description: '[saga-101]：\u0000 Fix\u0080\n startup' }))
      .toBe('SAGA-101 Fix startup');
  });

  it('preserves a complete surrogate pair at the 200-unit title limit', () => {
    const prefix = 'a'.repeat(198);
    const pair = '\u{1F680}';
    expect(formatMekaReviewTitle({ fallbackEmpty: prefix + pair + 'tail' })).toBe(prefix + pair);
    expect(formatMekaReviewTitle({ fallbackEmpty: prefix + 'a' + pair + 'tail' })).toBe(prefix + 'a');
  });

  it('lists preview candidates and retains host-verified local and remote diff bindings', async () => {
    const { service, deps } = fixture(false, localScope, [workerProject]);
    const { candidates, batchId } = await service.listCandidates({ sessionId: originSessionId, refreshRemoteVcs: true });
    expect(batchId).toBeNull();
    expect(candidates).toMatchObject([
      { repoKind: 'p4', canonicalDir: local.canonicalDir, p4Client: 'game-client', depotRoot: '//depot/game',
        changedFiles: [{ path: 'game.ts', action: 'edit', binary: false }] },
      { repoKind: 'git_submodule', repositoryId: 'git:tools', ...workerProject },
    ]);
    expect(deps.request).toHaveBeenCalledWith('/api/auto-review/candidates/resolve', expect.anything(), expect.objectContaining({
      jiraKey: undefined, projectKey: 'SAGA', refreshRemoteVcs: true,
      localCandidates: [expect.objectContaining({ canonicalDir: local.canonicalDir, p4Client: undefined })],
    }));
    expect(deps.scanCandidateChanges).toHaveBeenCalledExactlyOnceWith(originSessionId, [local.canonicalDir], expect.anything(),
      { mode: 'fast', forceRefresh: true });
    const localRequest = { ...candidates[0], canonicalDir: '/spoofed', filePath: 'game.ts' };
    await expect(service.readFileDiff(localRequest)).resolves.toEqual({ diff: '+changed' });
    expect(deps.readCandidateDiff).toHaveBeenCalledWith(originSessionId, expect.objectContaining({ canonicalDir: local.canonicalDir }),
      'game.ts', expect.anything());
    deps.readCandidateDiff.mockResolvedValueOnce({ diff: 'é'.repeat(128 * 1024) });
    const result = await service.readFileDiff({ ...candidates[1], filePath: 'game.ts' });
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.diff)).toBe(128 * 1024);
    deps.readCandidateDiff.mockResolvedValueOnce({ diff: 'Binary files a/game.ts and b/game.ts differ\n' });
    await expect(service.readFileDiff({ ...candidates[1], filePath: 'game.ts' })).resolves.toEqual({ diff: '', binary: true });
  });

  it('discovers local and remote repos independently and retains both for subsequent actions', async () => {
    const { service, deps } = fixture(false, localScope, [workerProject]);
    const localResult = await service.listCandidates({ sessionId: originSessionId, scope: 'local' });
    expect(localResult.candidates).toMatchObject([{ targetType: 'local_p4', repoKey: 'p4:SAGA', vcsState: 'ready' }]);
    expect(deps.request).not.toHaveBeenCalled();
    expect(deps.collectCandidateWorkspaces).toHaveBeenLastCalledWith(originSessionId, expect.anything(), 'local', localScope);
    deps.scanCandidateChanges.mockClear();
    const remoteResult = await service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    expect(remoteResult.candidates.map(row => row.targetType)).toEqual(['psb_remote_git']);
    expect(deps.scanCandidateChanges).not.toHaveBeenCalled();
    expect(deps.request).toHaveBeenCalledExactlyOnceWith('/api/auto-review/candidates/resolve', expect.anything(), expect.objectContaining({
      localCandidates: [], filterRemoteProjectId: 'proj-2', includeAccountRemoteWorkspaces: false, includeAccountRemoteProjects: false,
    }));
    await expect(service.readFileDiff({ ...localResult.candidates[0], filePath: 'game.ts' })).resolves.toEqual({ diff: '+changed' });
    await expect(service.readFileDiff({ ...remoteResult.candidates[0], filePath: 'game.ts' })).resolves.toEqual({ diff: '+changed' });
  });

  it('skips PSB resolution when a local session has no linked or added projects', async () => {
    const { service, deps } = fixture();
    await expect(service.listCandidates({ sessionId: originSessionId, scope: 'remote' })).resolves.toMatchObject({ candidates: [] });
    expect(deps.request).not.toHaveBeenCalled();
    expect(deps.scanCandidateChanges).not.toHaveBeenCalled();
  });

  it('queries only the selected root project and uses its verified root and submodule for analysis and submission', async () => {
    const { service, deps } = fixture(false, localScope, [{ ...workerProject, remoteProjectId: 'worker-project' }]);
    const response = { projectKey: 'SAGA', jiraKey, batchId: 'batch-1', candidates: [personalRoot, personal, remote,
      { ...personal, targetKey: 'psb-proj:unselected' }] };
    deps.request.mockResolvedValueOnce(response);
    const { candidates } = await service.listCandidates({ sessionId: originSessionId, jiraKey, filterRemoteProjectId: 'proj-2',
      extraRemoteProjectIds: ['proj-2', 'unselected'] });
    expect(candidates.map(({ repoKind, remoteProjectId }) => [repoKind, remoteProjectId])).toEqual([
      ['git_root', 'proj-2'], ['git_submodule', 'proj-2'],
    ]);
    expect(deps.request).toHaveBeenCalledExactlyOnceWith('/api/auto-review/candidates/resolve', expect.anything(), expect.objectContaining({
      filterRemoteProjectId: 'proj-2', localCandidates: [], includeAccountRemoteProjects: false, includeAccountRemoteWorkspaces: false,
    }));
    expect(deps.scanCandidateChanges).not.toHaveBeenCalled();
    await expect(service.analyzeScope({ sessionId: originSessionId, jira: { key: jiraKey, summary: 'Game startup', status: 'Open' },
      extraRemoteProjectIds: ['proj-2'], candidates })).resolves.toMatchObject({ ok: true });
    expect(deps.readCandidateDiff).toHaveBeenCalledTimes(2);
    const request = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (...args) => {
      if (args[0].endsWith('/candidates/resolve')) return response;
      if (args[0].endsWith('/runs/batch')) return { batchId: 'batch-1', runs: candidates.map(({ repoKey, targetKey }, index) => ({
        attached: false, run: { id: 'run-' + index, repoKey, targetKey, pipelineStage: 'collecting' },
      })) };
      return request(...args);
    });
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, extraRemoteProjectIds: ['proj-2'],
      items: candidates.map(row => ({ ...row, selectedPaths: ['game.ts'] })) })).resolves.toMatchObject({ batchId: 'batch-1' });
    expect(deps.request).toHaveBeenCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
      items: [expect.objectContaining({ repositoryId: 'git:.' }), expect.objectContaining({ repositoryId: 'git:tools' })],
    }));
  });

  it('submits a default Worker project with the identity PSB stored for the batch', async () => {
    const { service, deps } = fixture(false, localScope, [workerProject]);
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    const request = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (...args) => args[0].endsWith('/runs/batch') ? { batchId: 'batch-1', runs: [{
      attached: false, run: { id: 'run', repoKey: personal.repoKey, targetKey: personal.targetKey, pipelineStage: 'collecting' },
    }] } : request(...args));
    expect(candidate).toMatchObject(workerProject);
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers,
      items: [{ ...candidate, selectedPaths: ['game.ts'] }] })).resolves.toMatchObject({ runs: [{ runId: 'run' }] });
    expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
      items: [expect.objectContaining({ sourceKind: 'account_remote_project', sessionId: originSessionId })],
    }));
  });

  it('reads only ready roots from the account project list and marks linked and explicitly added projects', async () => {
    const { service, deps } = fixture(false, localScope, [workerProject]);
    deps.request.mockResolvedValueOnce({ projects: [
      { id: 'proj-2', name: 'Worker project', templateKey: 'team/game', branch: 'feature', state: 'ready' },
      { id: 'added', name: 'Added project', state: 'ready' }, { id: 'available', name: 'Available project', state: 'ready' },
      { id: 'failed', name: 'Failed project', state: 'failed' },
    ] });
    await expect(service.listAddableRepos({ sessionId: originSessionId, extraRemoteProjectIds: ['added'] })).resolves.toMatchObject({
      supported: true, items: [
        { remoteProjectId: 'proj-2', repoKey: 'gitlab:team/game', branch: 'feature', alreadyIncluded: true, sourceKind: 'account_remote_project' },
        { remoteProjectId: 'added', alreadyIncluded: true }, { remoteProjectId: 'available', alreadyIncluded: false },
      ],
    });
    expect(deps.request).toHaveBeenCalledExactlyOnceWith('/api/cindy/remote/projects', expect.anything());
    expect(deps.scanCandidateChanges).not.toHaveBeenCalled();
  });

  it('blocks account projects from shared review discovery, listing, analysis, and submission', async () => {
    const { service, deps } = fixture(true, localScope, [workerProject]);
    const extraRemoteProjectIds = ['proj-2'];
    await expect(service.listAddableRepos({ sessionId: originSessionId, extraRemoteProjectIds })).resolves.toEqual({ supported: false, items: [] });
    await expect(service.listCandidates({ sessionId: originSessionId, filterRemoteProjectId: 'proj-2', extraRemoteProjectIds }))
      .resolves.toMatchObject({ candidates: [] });
    await service.analyzeScope({ sessionId: originSessionId, extraRemoteProjectIds, candidates: [personal],
      jira: { key: jiraKey, summary: 'Game startup', status: 'Open' } });
    expect(deps.readCandidateDiff).not.toHaveBeenCalled();
    expect(deps.request).not.toHaveBeenCalled();
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, extraRemoteProjectIds,
      items: [{ ...personal, selectedPaths: ['game.ts'] }] })).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    expect(deps.request.mock.calls.map(([route]) => route)).toEqual(['/api/people?discipline=program']);
    const nonLocal = fixture(false, projectScope);
    await expect(nonLocal.service.listAddableRepos({ sessionId: originSessionId })).resolves.toEqual({ supported: false, items: [] });
    expect(nonLocal.deps.request).not.toHaveBeenCalled();
  });

  it('scans just the authorized local repo, marks unopened files, and validates them when submitting', async () => {
    const { service, deps } = fixture();
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'local' });
    const files = [{ path: 'unopened.txt', action: 'add' as const, isBinary: false, unopened: true }];
    deps.scanCandidateChanges.mockResolvedValue({ originSessionId, results: [{ directory: local.canonicalDir, hasChanges: true, files }] });
    await expect(service.scanRepo({ ...candidate, canonicalDir: '/spoofed', mode: 'reconcile' })).resolves.toMatchObject({
      candidate: { canonicalDir: local.canonicalDir, changedFiles: [{ unopened: true, path: 'unopened.txt' }] },
    });
    expect(deps.scanCandidateChanges).toHaveBeenLastCalledWith(originSessionId, [local.canonicalDir], expect.anything(), { mode: 'reconcile', forceRefresh: true });
    await expect(service.scanRepo({ ...candidate, targetKey: '/unauthorized' })).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, items: [{ ...candidate, selectedPaths: ['unopened.txt'] }] }))
      .resolves.toMatchObject({ runs: [{ runId: 'run-1' }] });
    expect(deps.scanCandidateChanges).toHaveBeenLastCalledWith(originSessionId, [local.canonicalDir], expect.anything(), { mode: 'reconcile', forceRefresh: false });
  });

  it('refreshes the selected remote workspace or personal project using its stored filter', async () => {
    const { service, deps } = fixture(false, workspaceScope);
    const { candidates } = await service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    await expect(service.scanRepo({ ...candidates[0], workspaceId: 'spoofed' })).resolves.toMatchObject({ candidate: { workspaceId: 'work-1' } });
    expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/candidates/resolve', expect.anything(), expect.objectContaining({
      filterWorkspaceId: 'work-1', refreshRemoteVcs: true,
    }));
    const project = fixture(false, projectScope);
    const projectRows = await project.service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    await expect(project.service.scanRepo(projectRows.candidates[0])).resolves.toMatchObject({ candidate: { remoteProjectId: 'proj-2' } });
    expect(project.deps.request).toHaveBeenLastCalledWith('/api/auto-review/candidates/resolve', expect.anything(), expect.objectContaining({
      filterRemoteProjectId: 'proj-2', refreshRemoteVcs: true,
    }));
    expect(deps.scanCandidateChanges).not.toHaveBeenCalled();
  });

  it('cancels a single-repo scan via requestId and passes cancellation to P4', async () => {
    const { service, deps } = fixture();
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'local' });
    const started = Promise.withResolvers<AbortSignal>();
    deps.scanCandidateChanges.mockImplementationOnce(async (_id, _directories, ctx) => {
      started.resolve(ctx.signal);
      return await new Promise(() => {});
    });
    const scan = expect(service.scanRepo({ ...candidate, requestId: 'scan', mode: 'reconcile' })).rejects.toMatchObject({ name: 'AbortError' });
    const signal = await started.promise;
    await expect(service.cancel({ requestId: 'scan' })).resolves.toEqual({ cancelled: true });
    await scan;
    expect(signal.aborted).toBe(true);
  });

  it.each([['default', 15_000], ['reconcile', 89_000]] as const)('aborts a %s scan at %i ms', async (mode, deadline) => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const failure = expect(runMekaReviewRequest('scan-repo', controller, controller.signal, () => new Promise(() => {}), mode))
        .rejects.toMatchObject({ code: 'MEKA_REVIEW_TIMEOUT' });
      await vi.advanceTimersByTimeAsync(deadline - 1);
      expect(controller.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await failure;
      expect(controller.signal.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it.each([workspaceScope, projectScope])('skips the entire local path for $kind', async originScope => {
    const { service, deps } = fixture(false, originScope);
    await expect(service.listCandidates({ sessionId: originSessionId, scope: 'local' })).resolves.toMatchObject({ candidates: [] });
    expect(deps.collectCandidateWorkspaces).not.toHaveBeenCalled();
    expect(deps.scanCandidateChanges).not.toHaveBeenCalled();
    expect(deps.request).not.toHaveBeenCalled();
  });

  it('passes only the bound workspace link for a shared session', async () => {
    const { service, deps } = fixture(true, workspaceScope);
    await expect(service.listCandidates({ sessionId: originSessionId })).resolves.toMatchObject({
      candidates: [{ workspaceId: 'work-1', sourceKind: 'main_session' }],
    });
    expect(deps.request).toHaveBeenCalledExactlyOnceWith('/api/auto-review/candidates/resolve', expect.anything(), expect.objectContaining({
      includeAccountRemoteWorkspaces: false, includeAccountRemoteProjects: false, filterWorkspaceId: 'work-1', localCandidates: [],
      linkedRemoteWorkspaces: [{ sourceKind: 'main_session', sessionId: originSessionId, psbSessionId: 'psb-session', workspaceId: 'work-1' }],
    }));
    expect(deps.scanCandidateChanges).not.toHaveBeenCalled();
  });

  it('keeps valid submitted markers and healthy files from a PSB workspace for a shared guest', async () => {
    const { service, deps } = fixture(true, workspaceScope);
    const commitSha = 'a'.repeat(40);
    const branch = 'cindy-meka/feature/psb-42';
    deps.request.mockResolvedValue({ projectKey: 'SAGA', candidates: [{ ...remote, changedFiles: [
      { path: 'game.ts', action: 'edit', submittedReview: { branch, commitSha: commitSha.toUpperCase(),
        mergeRequestUrl: 'https://git.example/team/game/-/merge_requests/42?token=fixture-secret', hostPath: '/private/workspace' } },
      { path: 'pending.ts', action: 'add', submittedReview: { branch: '/private/workspace', commitSha } },
      { path: 'other.ts', action: 'add', submittedReview: { kind: 'p4', changelistId: '42' } },
    ] }] });
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId });
    expect(candidate.changedFiles).toEqual([
      { path: 'game.ts', action: 'edit', submittedReview: { branch, commitSha, mergeRequestIid: '42',
        mergeRequestUrl: 'https://git.example/team/game/-/merge_requests/42' } },
      { path: 'pending.ts', action: 'add' },
      { path: 'other.ts', action: 'add' },
    ]);
    expect(JSON.stringify(listMekaReviewEvents({ sessionId: originSessionId }))).not.toContain('/private/workspace');
  });

  it.each(['cancelled', 'completed', 'abandoned'])('removes P4 submitted markers when a session PSB run is %s', async pipelineStage => {
    const { service, deps } = fixture();
    const submittedReview = { kind: 'p4' as const, changelistId: '42', reviewId: '35' };
    const active = { kind: 'p4' as const, changelistId: '43', reviewId: '36' };
    const file = { path: 'game.ts', action: 'edit' as const, isBinary: false };
    deps.scanCandidateChanges.mockResolvedValue({ originSessionId, results: [{ directory: local.canonicalDir,
      hasChanges: true, files: [{ ...file, submittedReview }, { ...file, path: 'other.ts', submittedReview: active }] }] });
    const originalRequest = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (route, ctx, body) => route.startsWith('/api/auto-review/runs?') ? { items: [
      { targetType: 'local_p4', originSessionId, pipelineStage, ...(pipelineStage === 'cancelled' ? { clNumber: 42 } : { reviewId: 35 }) },
      { targetType: 'local_p4', originSessionId: 'other-session', pipelineStage, reviewId: 36 },
      { targetType: 'psb_remote_git', originSessionId, pipelineStage, reviewId: 36 },
      { targetType: 'local_p4', originSessionId, targetKey: '/workspace/other', pipelineStage, reviewId: 36 },
      { targetType: 'local_p4', originSessionId, pipelineStage: 'collecting', changelistId: 43 },
      { targetType: 'local_p4', originSessionId, pipelineStage: 'completed', changelistId: 43 },
    ] } : originalRequest(route, ctx, body));
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'local' });
    expect(candidate.changedFiles).toEqual([{ path: file.path, action: 'edit', binary: false },
      expect.objectContaining({ path: 'other.ts', submittedReview: active })]);
    expect(deps.invalidateLocalP4SubmittedReview).toHaveBeenCalledExactlyOnceWith({ workspaceDir: local.canonicalDir, changelist: 42, reviewId: '35' });
    expect(deps.readLocalP4SwarmReviewState).not.toHaveBeenCalled();
    expect(deps.request).toHaveBeenCalledWith('/api/auto-review/runs?sessionId=' + originSessionId + '&limit=50', expect.anything());
  });

  it.each([{ state: 'rejected' }, { state: 'archived' }, { state: 'approved:commit' }, { pending: false }])(
    'unfolds terminal Swarm reviews only on explicit refresh and caches the state', async state => {
      const { service, deps } = fixture();
      const submittedReview = { kind: 'p4' as const, changelistId: '42', reviewId: '35' };
      const file = { path: 'game.ts', action: 'edit' as const, isBinary: false, submittedReview };
      deps.scanCandidateChanges.mockResolvedValue({ originSessionId, results: [{ directory: local.canonicalDir, hasChanges: true, files: [file] }] });
      deps.readLocalP4SwarmReviewState.mockResolvedValue(state);
      const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'local' });
      expect(candidate.changedFiles[0].submittedReview).toEqual(submittedReview);
      expect(deps.readLocalP4SwarmReviewState).not.toHaveBeenCalled();
      expect((await service.scanRepo(candidate)).candidate.changedFiles[0].submittedReview).toBeUndefined();
      expect(deps.invalidateLocalP4SubmittedReview).toHaveBeenCalledExactlyOnceWith({ workspaceDir: local.canonicalDir, changelist: 42, reviewId: '35' });
      const refreshed = await service.listCandidates({ sessionId: originSessionId, scope: 'local', refreshRemoteVcs: true });
      expect(refreshed.candidates[0].changedFiles[0].submittedReview).toBeUndefined();
      expect(deps.readLocalP4SwarmReviewState).toHaveBeenCalledExactlyOnceWith({ workspaceDir: local.canonicalDir, reviewId: '35' },
        expect.objectContaining({ signal: expect.any(AbortSignal) }));
    },
  );

  it('bounds terminal state probes and preserves markers when PSB or Swarm is unavailable', async () => {
    const { service, deps } = fixture();
    const submittedReview = { kind: 'p4' as const, changelistId: '42', reviewId: '35' };
    const file = { path: 'game.ts', action: 'edit' as const, isBinary: false, submittedReview };
    const params = { sessionId: originSessionId, scope: 'local' as const };
    expect((await service.listCandidates(params)).candidates).toHaveLength(1);
    expect(deps.request.mock.calls.some(([route]) => route.includes('/runs?'))).toBe(false);
    expect(deps.readLocalP4SwarmReviewState).not.toHaveBeenCalled();
    deps.scanCandidateChanges.mockResolvedValue({ originSessionId, results: [{ directory: local.canonicalDir, hasChanges: true, files: [file] }] });
    deps.request.mockImplementation(async () => { throw createIpcError('MEKA_REVIEW_AUTH_REQUIRED', 'offline'); });
    deps.readLocalP4SwarmReviewState.mockImplementationOnce(async () => { throw new Error('offline'); });
    const { candidates: [candidate] } = await service.listCandidates(params);
    expect((await service.scanRepo(candidate)).candidate.changedFiles[0].submittedReview).toEqual(submittedReview);
    vi.useFakeTimers();
    try {
      deps.request.mockImplementation(async () => new Promise(() => {}));
      deps.readLocalP4SwarmReviewState.mockImplementation(async () => new Promise(() => {}));
      const pending = service.scanRepo(candidate);
      await vi.advanceTimersByTimeAsync(4_000);
      await expect(pending).resolves.toMatchObject({ candidate: { changedFiles: [{ submittedReview }] } });
      expect(deps.request.mock.lastCall?.[1].signal.aborted).toBe(true);
      expect(deps.readLocalP4SwarmReviewState.mock.lastCall?.[1].signal?.aborted).toBe(true);
      expect(deps.invalidateLocalP4SubmittedReview).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('returns a slow scan before the caller deadline even if a state probe hangs', async () => {
    const { service, deps } = fixture();
    const submittedReview = { kind: 'p4' as const, changelistId: '42', reviewId: '35' };
    const params = { sessionId: originSessionId, scope: 'local' as const };
    const { candidates: [candidate] } = await service.listCandidates(params);
    deps.scanCandidateChanges.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 14_000));
      return { originSessionId, results: [{ directory: local.canonicalDir, hasChanges: true,
        files: [{ path: 'game.ts', action: 'edit', isBinary: false, submittedReview }] }] };
    });
    deps.request.mockImplementation(async () => new Promise(() => {}));
    vi.useFakeTimers();
    try {
      const pending = service.scanRepo(candidate);
      const completion = expect(pending).resolves.toMatchObject({ candidate: { changedFiles: [{ submittedReview }] } });
      await vi.advanceTimersByTimeAsync(14_999);
      await completion;
      expect(deps.request.mock.lastCall?.[1].signal.aborted).toBe(true);
      expect(deps.invalidateLocalP4SubmittedReview).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('unfolds a confirmed terminal review while the index write is still in progress', async () => {
    const { service, deps } = fixture();
    const submittedReview = { kind: 'p4' as const, changelistId: '42', reviewId: '35' };
    const pending = Promise.withResolvers<void>();
    deps.invalidateLocalP4SubmittedReview.mockReturnValue(pending.promise);
    deps.scanCandidateChanges.mockResolvedValue({ originSessionId, results: [{ directory: local.canonicalDir, hasChanges: true,
      files: [{ path: 'game.ts', action: 'edit', isBinary: false, submittedReview }] }] });
    deps.request.mockResolvedValue({ items: [{ pipelineStage: 'completed', changelistId: 42 }] });
    const params = { sessionId: originSessionId, scope: 'local' as const };
    try {
      const first = await service.listCandidates(params);
      const second = await service.listCandidates(params);
      for (const result of [first, second]) expect(result.candidates[0].changedFiles[0].submittedReview).toBeUndefined();
      expect(deps.invalidateLocalP4SubmittedReview).toHaveBeenCalledOnce();
    } finally { pending.resolve(); }
  });

  it.each([false, true])('projects local P4 submitted markers on list and rescan (shared: %s)', async shared => {
    const { service, deps } = fixture(shared);
    const hostPath = 'C:\\Workspace\\private';
    const client = 'private-client';
    const reviewUrl = 'https://p4swarm.xindong.com/reviews/35';
    const submittedReview = { kind: 'p4' as const, changelistId: '6612134', reviewId: '35', reviewUrl,
      jiraKey, shelfRevision: 'a'.repeat(64), submittedAt: 1796970146890 };
    const game = { path: 'game.ts', action: 'edit' as const, isBinary: false };
    const files = [
      { ...game, submittedReview: { ...submittedReview, reviewUrl: reviewUrl + '?path=' + encodeURIComponent(hostPath) + '#private',
        canonicalDir: hostPath, p4Client: client }, workspacePath: hostPath },
      { ...game, path: 'next.ts', movedFile: '/Users/host/private', submittedReview: { kind: 'p4' as const, changelistId: '0' } },
      { ...game, path: hostPath },
    ];
    deps.scanCandidateChanges.mockResolvedValue({ originSessionId, results: [{ directory: local.canonicalDir, p4Client: client,
      hasChanges: true, files, warnings: ['Skipped P4 entry ' + hostPath] }] });
    const { candidates: [listed] } = await service.listCandidates({ sessionId: originSessionId, scope: 'local' });
    const { candidate: refreshed } = await service.scanRepo(listed);
    for (const candidate of [listed, refreshed]) {
      expect(candidate.changedFiles).toEqual([
        { path: 'game.ts', action: 'edit', binary: false, submittedReview },
        { path: 'next.ts', action: 'edit', binary: false },
      ]);
      if (shared) {
        expect(candidate).not.toHaveProperty('canonicalDir');
        expect(candidate).not.toHaveProperty('p4Client');
        expect(candidate.targetKey).toMatch(/^p4:[a-f0-9]{64}$/u);
        expect(candidate.scanWarnings).toEqual(['Skipped P4 entry <path>']);
        const serialized = JSON.stringify(candidate);
        for (const hidden of [local.canonicalDir, 'Workspace', '/Users/host', client, 'workspacePath']) {
          expect(serialized).not.toContain(hidden);
        }
      }
    }
    deps.scanCandidateChanges.mockResolvedValue({ originSessionId, results: [{ directory: local.canonicalDir, hasChanges: true, files: [game] }] });
    const { candidate: edited } = await service.scanRepo(listed);
    expect(edited.changedFiles).toEqual([{ path: 'game.ts', action: 'edit', binary: false }]);
  });

  it('rejects cached and forged targets after the origin changes', async () => {
    const { service, deps } = fixture(false, workspaceScope);
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId });
    deps.readOrigin.mockResolvedValue({ projectKey: 'SAGA', originScope: projectScope });
    deps.request.mockClear();
    await expect(service.scanRepo(candidate)).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    await expect(service.readFileDiff({ ...candidate, filePath: 'game.ts' })).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    expect(deps.request).not.toHaveBeenCalled();
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, items: [{ ...candidate, selectedPaths: ['game.ts'] }] }))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    expect(deps.request.mock.calls.map(([route]) => route)).not.toContain('/api/auto-review/runs/batch');
  });

  it('loads Jira and reviewers with the shared response types', async () => {
    const { service, deps } = fixture();
    await expect(service.searchJira({ query: 'game boot', projectKey: 'saga' })).resolves.toEqual({ projectKey: 'SAGA', source: 'cache', items: [] });
    expect(deps.request).toHaveBeenCalledWith('/api/submissions/jira/issues?q=game+boot&projectKey=SAGA', expect.anything());
    await expect(service.listReviewers()).resolves.toEqual({ items: [
      { id: '40', name: 'Kai', email: 'kai@example.invalid', disciplines: ['program', 'other'] },
    ] });
    expect(deps.request).toHaveBeenCalledWith('/api/people?discipline=program', expect.anything());
    await expect(service.listReviewers({ sessionId: originSessionId, purpose: 'local_check_assignee' })).resolves.toMatchObject({ items: [
      { email: 'kai@example.invalid', disciplines: ['program', 'other'] },
      { ...designAssignee, disciplines: ['design'] },
      { email: 'lu@example.invalid', disciplines: [] },
    ] });
    expect(deps.request).toHaveBeenLastCalledWith('/api/people', expect.anything());
  });

  it('preserves PSB states, nullable metadata, and healthy files alongside future response fields', async () => {
    const { service, deps } = fixture(false, workspaceScope);
    const states = ['error', 'offline', 'uninitialized', 'ready', 'stale', 'scanning', 'never_checked', 'local_pending', 'unknown'];
    const stateRows = states.map((vcsState, i) => ({ ...remote, targetKey: 'psb:work-' + i, vcsState, scanError: null,
      branch: null, detachedHead: null, headSha: null, rootCheckout: null, hasChanges: null, truncated: null, behindCount: null,
      scanWarnings: null, changedFiles: null, sourceSessionIds: null, existingActiveRun: null, futureMetadata: { ignored: true } }));
    const future = { ...remote, targetKey: 'psb:future', vcsState: 'fixture-future-value', behindCount: 4,
      scanError: '远程仓库需要重新扫描。', sourceSessionIds: [originSessionId, null],
      scanWarnings: ['已有提示。'], existingActiveRun: { runId: 'r-2', pipelineStage: 'reviewing', revision: 7, autoMerge: null },
      changedFiles: [
        { path: 'future.txt', action: 'fixture-future-action', binary: null, shelved: null, conflict: null },
        { path: null, action: 'add' },
        { path: 'ok.txt', action: 'add', binary: 'bad', shelved: true },
      ] };
    deps.request.mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null, warnings: null, remoteScanPending: null,
      candidates: [...stateRows, future] });
    const result = await service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    expect(result.candidates.map(row => row.vcsState)).toEqual([...states, 'unknown']);
    expect(result.candidates[0]).toMatchObject({ behindCount: null, sourceSessionIds: [originSessionId], hasChanges: false, changedFiles: [] });
    expect(result.candidates.at(-1)).toMatchObject({ behindCount: 4, scanError: expect.stringContaining('远程仓库需要重新扫描。'),
      scanWarnings: ['已有提示。', expect.stringContaining('无法识别')],
      existingActiveRun: { runId: 'r-2', pipelineStage: 'reviewing', revision: 7 },
      changedFiles: [{ path: 'future.txt', action: 'edit', conflict: true }, { path: 'ok.txt', action: 'add', shelved: true }],
    });
    const event = listMekaReviewEvents({ sessionId: originSessionId }).find(event => event.action === 'psb_candidate_schema');
    expect(event).toMatchObject({ ok: false, errorCode: 'PSB_RESPONSE_SCHEMA' });
    for (const field of ['candidates.9.vcsState:invalid_value', 'candidates.9.changedFiles.0.action:invalid_value',
      'candidates.9.changedFiles.1.path:invalid_type', 'candidates.9.changedFiles.2.binary:invalid_type']) expect(event?.message).toContain(field);
    expect(event?.message).not.toContain('fixture-future');
  });

  it('keeps valid Jira issues and reviewers when other entries have missing fields', async () => {
    const { service, deps } = fixture();
    deps.request.mockResolvedValueOnce({ projectKey: 'SAGA', source: 'future-source', items: [
      { key: 'SAGA-101', summary: 'Test', status: 'Open', tracked: null, stale: null },
      { key: null, summary: 'Bad', status: 'Open' },
      { key: 'SAGA-102', summary: 'Another', status: 'Open', tracked: 1 },
    ] }).mockResolvedValueOnce({ items: [
      { id: 1, name: 'Review', email: null, disciplines: ['program'] },
      { id: 2, name: 'Valid', email: 'valid@example.invalid', disciplines: [null, 'program'], assignee: null },
    ] });
    await expect(service.searchJira({ sessionId: originSessionId })).resolves.toMatchObject({ source: 'cache', items: [
      { key: 'SAGA-101', status: 'Open' }, { key: 'SAGA-102', status: 'Open' },
    ] });
    await expect(service.listReviewers({ sessionId: originSessionId })).resolves.toEqual({ items: [
      { id: '2', name: 'Valid', email: 'valid@example.invalid', disciplines: ['program'], assignee: null },
    ] });
    const events = listMekaReviewEvents({ sessionId: originSessionId });
    expect(events.find(event => event.action === 'psb_jira_search')?.message).toContain('items.1.key:invalid_type');
    expect(events.find(event => event.action === 'psb_review_people')?.message).toContain('items.0.email:invalid_type');
  });

  it('matches refreshed repositories across equivalent missing and null IDs', async () => {
    const { service, deps } = fixture(false, workspaceScope);
    deps.request.mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null, candidates: [
      { ...remote, repositoryId: undefined, remoteProjectId: null },
    ] }).mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null, candidates: [
      { ...remote, repositoryId: null, vcsState: 'offline', scanError: '远程节点离线。' },
    ] });
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId, scope: 'remote' });
    await expect(service.scanRepo(candidate)).resolves.toMatchObject({ candidate: { vcsState: 'offline', scanError: expect.stringContaining('远程节点离线。') } });
  });

  it('returns the valid runs from a verified batch receipt with a malformed sibling', async () => {
    const { service, deps } = fixture();
    const request = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (...args) => args[0] === '/api/auto-review/runs/batch' ? {
      batchId: 'batch-1', submitTitle: null, runs: [
        { run: { id: 'run-1', repoKey: localCandidate.repoKey, targetKey: localCandidate.targetKey, pipelineStage: 'collecting' }, attached: false },
        { run: { id: null, repoKey: personal.repoKey, targetKey: personal.targetKey, pipelineStage: 'collecting' }, attached: null },
      ],
    } : request(...args));
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, extraRemoteProjectIds: ['proj-2'], items: [item,
      { ...personal, sourceKind: 'account_remote_project', selectedPaths: ['game.ts'] },
    ] })).resolves.toMatchObject({ batchId: 'batch-1', submitTitle: jiraKey, ok: false,
      runs: [{ runId: 'run-1' }, { runId: '', psbStatus: 'failed' }] });
    expect(deps.notifySubmitted).toHaveBeenCalledOnce();
    expect(listMekaReviewEvents({ sessionId: originSessionId }).find(event => event.action === 'psb_batch_receipt')?.message)
      .toContain('runs.1.run.id:invalid_type');
  });

  it('keeps P4 and Git review metadata intact while a remote scan is pending', async () => {
    const { service, deps } = fixture();
    const localFile = { path: 'game.ts', action: 'delete' as const, changelist: '42', shelved: true,
      conflict: true, lockedBy: 'reviewer@client', movedFile: 'new-game.ts' };
    const remoteMetadata = { branch: 'feature/game', detachedHead: true, headSha: '0123456789', targetBranch: 'main',
      truncated: true, scanError: '[psb_resolve] 远程仓库扫描失败。 Remote scan pending', scanWarnings: ['Remote status is stale'],
      changedFiles: [{ path: 'game.ts', action: 'add', conflict: true, movedFile: 'old-game.ts' }],
      existingActiveRun: { runId: 'run-3', pipelineStage: 'collecting', revision: 3, autoMerge: true } };
    deps.scanCandidateChanges.mockResolvedValueOnce({ originSessionId, results: [{ directory: local.canonicalDir,
      hasChanges: true, files: [{ ...localFile, isBinary: false }], warnings: ['P4 entry skipped'] }] });
    deps.request.mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null, candidates: [localCandidate] })
      .mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null,
        candidates: [{ ...personal, ...remoteMetadata, scanError: 'Remote scan pending', vcsState: 'scanning' }] });

    await expect(service.listCandidates({ sessionId: originSessionId, extraRemoteProjectIds: ['proj-2'] })).resolves.toMatchObject({ remoteScanPending: true, candidates: [
      { changedFiles: [{ ...localFile, binary: false }], scanWarnings: ['P4 entry skipped'] }, remoteMetadata,
    ] });
  });

  it('accepts a multi-digit P4 changelist from PSB and preserves it in the candidate', async () => {
    const { service, deps } = fixture();
    const file = { path: 'game.ts', action: 'edit' as const, changelist: '12345' };
    deps.request.mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null,
      candidates: [{ ...localCandidate, changedFiles: [file] }] });
    deps.scanCandidateChanges.mockResolvedValueOnce({ originSessionId, results: [{ directory: local.canonicalDir,
      hasChanges: true, files: [{ ...file, isBinary: false }] }] });

    const { candidates } = await service.listCandidates({ sessionId: originSessionId });
    expect(candidates[0].changedFiles).toEqual([{ ...file, binary: false }]);
  });

  it('keeps a failed P4 scan visible when PSB omits the unresolved candidate', async () => {
    const { service, deps } = fixture();
    deps.scanCandidateChanges.mockResolvedValueOnce({ originSessionId, results: [{ directory: local.canonicalDir,
      hasChanges: false, files: [], error: 'P4 client is unavailable' }] });
    deps.request.mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null, candidates: [remote] });

    const { candidates } = await service.listCandidates({ sessionId: originSessionId });
    expect(candidates).toContainEqual(expect.objectContaining({ targetKey: local.canonicalDir,
      scanError: '[p4_scan] P4 client is unavailable', vcsState: 'local_pending', changedFiles: [] }));
  });

  it.each([
    ['P4_CLI_NOT_FOUND', '未找到可用的 P4 工具，请确认已安装 P4，或联系技术支持检查配置。', false, true],
    ['P4_CLIENT_UNCONFIGURED', '当前目录未关联 P4 工作区，请在 P4V 中确认工作区后重试。', false, false],
    ['P4_CLIENT_AMBIGUOUS', '当前目录匹配到多个 P4 工作区，请在 P4V 中确认要使用的工作区后重试。', false, false],
    ['P4_NOT_IN_CLIENT_VIEW', '当前目录不在 P4 工作区范围内，请切换到正确的工作区目录后重试。', true, true],
  ] as const)('preserves actionable %s diagnostics in candidates and events', async (errorCode, _message, shared, resolved) => {
    const { service, deps } = fixture(shared);
    const secret = 'private-scan-token';
    const failure = { directory: local.canonicalDir, hasChanges: false, files: [], error: 'Bearer ' + secret + ' /private/workspace', errorCode };
    deps.scanCandidateChanges.mockResolvedValueOnce({ originSessionId, results: [failure] });
    deps.request.mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null, candidates: resolved ? [localCandidate] : [] });
    const { candidates } = await service.listCandidates({ sessionId: originSessionId });
    const candidate = candidates[0];
    expect(candidate).toMatchObject({ scanError: expect.stringContaining('[p4_scan]'), scanErrorDetails: { code: errorCode }, scanErrorCode: errorCode, vcsState: 'local_pending' });
    if (shared) expect(JSON.stringify(candidate)).not.toContain(local.canonicalDir);
    const event = listMekaReviewEvents({ sessionId: originSessionId }).find(event => event.action === 'p4_scan');
    expect(event).toMatchObject({ ok: false, errorCode, message: '仓库 1 个，扫描失败。 [' + errorCode + ']' });
    expect(JSON.stringify([candidate, event])).not.toMatch(shared ? /private-scan-token|private\/workspace/u : /private-scan-token/u);

    const selection = { sessionId: originSessionId, targetKey: candidate.targetKey, targetType: candidate.targetType, repoKey: candidate.repoKey };
    deps.scanCandidateChanges.mockResolvedValueOnce({ originSessionId, results: [failure] });
    await expect(service.scanRepo(selection)).resolves.toMatchObject({ candidate: { scanError: expect.stringContaining('[p4_scan]'), scanErrorDetails: { code: errorCode }, scanErrorCode: errorCode } });
    const refreshed = await service.scanRepo(selection);
    expect(refreshed.candidate).toMatchObject({ vcsState: 'ready' });
    expect(refreshed.candidate.scanErrorCode).toBeUndefined();
  });

  it('filters unknown scan codes before returning shared candidates or recording diagnostics', async () => {
    const { service, deps } = fixture(true);
    deps.scanCandidateChanges.mockResolvedValueOnce({ originSessionId, results: [{ directory: local.canonicalDir, hasChanges: false,
      files: [], error: 'failure', errorCode: 'unknown-ticket-value' }] });
    const { candidates } = await service.listCandidates({ sessionId: originSessionId });
    expect(candidates[0]).toMatchObject({ scanErrorCode: 'P4_COMMAND_FAILED' });
    const event = listMekaReviewEvents({ sessionId: originSessionId }).find(event => event.action === 'p4_scan');
    expect(event).toMatchObject({ errorCode: 'P4_COMMAND_FAILED', message: '仓库 1 个，扫描失败。 [P4_COMMAND_FAILED]' });
    expect(JSON.stringify([candidates, event])).not.toContain('unknown-ticket-value');
  });

  it('starts PSB and each local scan together and preserves other rows when one workspace times out', async () => {
    const { service, deps } = fixture();
    const slow = { ...local, canonicalDir: '/workspace/slow' };
    const scan = deps.scanCandidateChanges.getMockImplementation()!;
    deps.collectCandidateWorkspaces.mockResolvedValueOnce({ originSessionId, deviceId: 'device-1', originScope: localScope,
      localCandidates: [slow, local], linkedRemoteWorkspaces: [] });
    deps.scanCandidateChanges.mockImplementation((...args) => args[1][0] === slow.canonicalDir ? new Promise(() => {}) : scan(...args));
    deps.request.mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null, candidates: [localCandidate, { targetType: 'broken' }, personal] });
    vi.useFakeTimers();
    try {
      const pending = service.listCandidates({ sessionId: originSessionId });
      await vi.advanceTimersByTimeAsync(1);
      expect(deps.scanCandidateChanges).toHaveBeenCalledTimes(2);
      expect(deps.request).toHaveBeenCalledExactlyOnceWith('/api/auto-review/candidates/resolve', expect.anything(), expect.anything());
      await vi.advanceTimersByTimeAsync(14_999);
      await expect(pending).resolves.toMatchObject({ warnings: ['[psb_resolve] 部分远程仓库返回的数据无法读取。'], candidates: [
        { targetType: 'local_p4', vcsState: 'ready', changedFiles: [{ path: 'game.ts' }] },
        { targetKey: slow.canonicalDir, scanError: '[p4_scan] 本地 P4 扫描超时，请重试。', scanErrorCode: 'P4_TIMEOUT' },
      ] });
      expect(deps.scanCandidateChanges.mock.calls[0][2].signal.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it.each([['candidate list', 10_000], ['diagnostic report', 5_000]] as const)(
    'includes results from a slow fast scan in the %s', async (entry, duration) => {
      const { service, deps } = fixture();
      const scan = deps.scanCandidateChanges.getMockImplementation()!;
      deps.scanCandidateChanges.mockImplementationOnce(async (...args) => {
        await new Promise(resolve => setTimeout(resolve, duration));
        return scan(...args);
      });
      vi.useFakeTimers();
      try {
        const params = { sessionId: originSessionId };
        const pending = entry === 'candidate list' ? service.listCandidates(params)
          : service.listCandidatesForDiagnostics(params, new AbortController().signal);
        await vi.advanceTimersByTimeAsync(duration);
        await expect(pending).resolves.toMatchObject({ warnings: [], candidates: [
          { vcsState: 'ready', changedFiles: [{ path: 'game.ts' }] },
        ] });
        expect(deps.scanCandidateChanges.mock.calls[0][2].signal.aborted).toBe(false);
      } finally { vi.useRealTimers(); }
    },
  );

  it('flags local background scans for polling and runs diagnostics with the fast scan', async () => {
    const { service, deps } = fixture();
    deps.scanCandidateChanges.mockResolvedValueOnce({ originSessionId, results: [{ directory: local.canonicalDir,
      hasChanges: false, files: [], vcsState: 'scanning' }] });
    await expect(service.listCandidates({ sessionId: originSessionId })).resolves.toMatchObject({ remoteScanPending: true,
      candidates: [expect.objectContaining({ vcsState: 'scanning' })] });
    await service.listCandidatesForDiagnostics({ sessionId: originSessionId }, new AbortController().signal);
    expect(deps.scanCandidateChanges).toHaveBeenLastCalledWith(originSessionId, [local.canonicalDir], expect.anything(),
      { mode: 'fast', forceRefresh: false, diagnostics: true });
  });

  it('keeps host paths private and maps the same shared repository back to its scan and PSB receipt', async () => {
    const { service, deps } = fixture(true);
    const { candidates } = await service.listCandidates({ sessionId: originSessionId });
    expect(candidates).toHaveLength(1);
    const [candidate] = candidates;
    expect(candidate).not.toHaveProperty('canonicalDir');
    expect(candidate.targetKey).toMatch(/^p4:[a-f0-9]{64}$/u);
    await expect(service.readFileDiff({ ...candidate, filePath: 'game.ts' })).resolves.toEqual({ diff: '+changed' });
    const request = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (...args) => args[0].endsWith('/runs/batch') ? {
      batchId: 'batch-1', submitTitle: local.canonicalDir, runs: [{ attached: false, run: {
        id: 'run-1', repoKey: localCandidate.repoKey, targetKey: local.canonicalDir, pipelineStage: 'collecting',
        remoteRepoAddress: local.canonicalDir, reviewUrl: 'https://swarm.example.test/?path=' + encodeURIComponent(local.canonicalDir),
        submitTitle: 'Review ' + local.canonicalDir,
      } }],
    } : request(...args));
    const receipt = await service.submitBatch({ originSessionId, jiraKey, reviewers, items: [{ ...candidate, selectedPaths: ['game.ts'] }] });
    expect(receipt).toMatchObject({ submitTitle: jiraKey, runs: [{ targetKey: candidate.targetKey, submitTitle: jiraKey }] });
    expect(receipt.runs[0].remoteRepoAddress).toBeUndefined();
    expect(receipt.runs[0].reviewUrl).toBe(localPublication.reviewUrl);
    expect(JSON.stringify(receipt)).not.toContain(local.canonicalDir);
    expect(deps.request).toHaveBeenCalledWith('/api/auto-review/runs/batch', expect.anything(), expect.objectContaining({
      autoMerge: false, items: [expect.objectContaining({ targetKey: local.canonicalDir })],
    }));
  });

  it('resolves a fresh batch, sends the title and review scope, and notifies the board once', async () => {
    const { service, deps } = fixture();
    const analysisHint = 'Private analysis context';
    const batch = { originSessionId, jiraKey, jiraTitle: 'Game startup', submitSummary: 'Fix initialization', analysisHint,
      reviewers: [' KAI@example.invalid ', ...reviewers], autoMerge: true, items: [{ ...item, allowReopenFromChangelists: [42], analysisHint }] };
    await expect(service.submitBatch(batch)).resolves.toMatchObject({ batchId: 'batch-1', jiraKey, jiraTitle: 'Game startup', reviewers,
      autoMerge: true, psbBatchUrl: 'https://psb.example.test/cindy-meka/auto-review?batchId=batch-1',
      submitTitle: 'SAGA-101 Game startup - Fix initialization', runs: [{ runId: 'run-1', repoKey: localCandidate.repoKey,
        targetKey: localCandidate.targetKey, attached: false, pipelineStage: 'collecting', repoKind: 'p4',
        fileCount: 1, submitSummary: 'Fix initialization', submitTitle: 'SAGA-101 Game startup - Fix initialization',
        psbRunUrl: 'https://psb.example.test/cindy-meka/auto-review/run-1' }],
    });
    expect(deps.request.mock.calls.map(([route]) => route)).toEqual(['/api/people?discipline=program', '/api/auto-review/candidates/resolve', '/api/auto-review/runs/batch']);
    expect(deps.scanCandidateChanges).toHaveBeenCalledExactlyOnceWith(originSessionId, [local.canonicalDir], expect.anything(),
      { mode: 'fast', forceRefresh: false });
    expect(deps.request.mock.calls[1][2]).toMatchObject({ localCandidates: [{ p4Client: 'game-client' }] });
    expect(deps.request.mock.calls[2][2]).toMatchObject({ batchId: 'batch-1', jiraTitle: 'Game startup',
      submitSummary: 'Fix initialization', submitTitle: 'SAGA-101 Game startup - Fix initialization', reviewers: ['kai@example.invalid'],
      autoMerge: true, sourceDeviceId: 'device-1', items: [{ bindLocalSession: true, selectedPaths: ['game.ts'],
        submitSummary: 'Fix initialization', allowReopenFromChangelists: [42] }] });
    expect(JSON.stringify(deps.request.mock.calls.map(([, , body]) => body))).not.toMatch(/analysisHint|Private analysis context/u);
    expect(deps.notifySubmitted).toHaveBeenCalledTimes(1);
  });

  it.each(['file:///unsafe', 'https://user:secret@psb.example.test', 'https://psb.example.test/?q=1', 'https://psb.example.test/#'])
  ('ignores unsafe receipt URLs and malformed optional metadata with PSB origin %s', async psbOrigin => {
    const { deps } = fixture();
    const request = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (...args) => args[0].endsWith('/runs/batch') ? { batchId: 'batch-1', runs: [{ attached: true,
      run: { id: 'run-1', repoKey: localCandidate.repoKey, targetKey: localCandidate.targetKey, pipelineStage: 'collecting',
        changelistId: { invalid: true }, sourceChangelistId: 42, reviewUrl: 'https://:@swarm.example.test/reviews/9',
        externalReviewUrl: 'javascript:alert(1)', mergeRequestUrl: 'file:///unsafe', branch: null },
    }] } : request(...args));
    const service = createMekaReviewSubmitService({ ...deps, psbOrigin: () => psbOrigin });
    const receipt = await service.submitBatch({ originSessionId, jiraKey, reviewers, items: [item] });
    expect(receipt).not.toHaveProperty('psbBatchUrl');
    expect(receipt.runs[0]).toMatchObject({ attached: true, changelistId: '42' });
    expect(receipt.runs[0].reviewUrl).toBe(localPublication.reviewUrl);
    expect(receipt.runs[0]).not.toHaveProperty('mergeRequestUrl');
    expect(receipt.runs[0]).not.toHaveProperty('psbRunUrl');
  });

  it.each(['matched', 'mismatched', 'unavailable'] as const)
  ('enriches a raw attached P4 batch run only from its matching PSB detail (%s)', async outcome => {
    const { service, deps } = fixture(true);
    const { candidates: [candidate] } = await service.listCandidates({ sessionId: originSessionId });
    const run = { id: 'p4-run', targetType: 'local_p4', repoKey: localCandidate.repoKey, targetKey: local.canonicalDir,
      pipelineStage: 'remote_reviewing', clNumber: 6612134, reviewId: '35', depotRoot: '//depot/game' };
    const request = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (...args) => {
      if (args[0] === '/api/auto-review/runs/batch') return { batchId: 'batch-1', runs: [{ attached: true, run }] };
      if (args[0] !== '/api/auto-review/runs/p4-run') return request(...args);
      if (outcome === 'unavailable') throw new Error('Detail unavailable');
      return { run: { ...run, targetKey: outcome === 'mismatched' ? '/workspace/other' : run.targetKey,
        reviewUrl: 'https://swarm.example.test/reviews/35', remoteRepoAddress: 'ssl:p4.example.test:1666 //depot/game' }, history: [] };
    });
    const receipt = await service.submitBatch({ originSessionId, jiraKey, reviewers, items: [{ ...candidate, selectedPaths: ['game.ts'] }] });
    expect(deps.request).toHaveBeenLastCalledWith('/api/auto-review/runs/p4-run', expect.anything());
    const [row] = receipt.runs;
    expect(row).toMatchObject({ attached: true, targetKey: candidate.targetKey, changelistId: '6612134', reviewId: '35' });
    if (outcome === 'matched') expect(row).toMatchObject({ reviewUrl: 'https://swarm.example.test/reviews/35',
      remoteRepoAddress: 'ssl:p4.example.test:1666 //depot/game' });
    else {
      expect(row.reviewUrl).toBe(localPublication.reviewUrl);
      expect(row.remoteRepoAddress).toBeUndefined();
    }
    expect(JSON.stringify(receipt)).not.toContain(local.canonicalDir);
  });

  it.each([' Update scripts ', undefined])('submits multiline P4 and Git descriptions with per-repo summaries (%j)', async gitSummary => {
    const { service, deps } = fixture();
    const request = deps.request.getMockImplementation()!;
    deps.request.mockImplementation(async (...args) => args[0] === '/api/auto-review/runs/batch' ? {
      batchId: 'batch-1', runs: [localCandidate, personal].map(({ repoKey, targetKey }, index) => ({
        attached: false, run: { id: 'run-' + index, repoKey, targetKey, pipelineStage: 'collecting' },
      })),
    } : request(...args));
    await expect(service.submitBatch({ originSessionId, jiraKey, jiraTitle: 'Game startup', submitSummary: 'Fix initialization', reviewers,
      extraRemoteProjectIds: ['proj-2'],
      items: [{ ...item, submitSummary: ' Repair startup ', description: 'Restore startup.\n\n- Check the runtime.' },
        { ...personal, selectedPaths: ['game.ts'], submitSummary: gitSummary, description: 'Git details\n- Update scripts.' }],
    })).resolves.toMatchObject({ batchId: 'batch-1', submitTitle: 'SAGA-101 Game startup - Fix initialization', runs: [{ runId: 'run-0' }, { runId: 'run-1' }] });
    const payload = deps.request.mock.calls.find(([route]) => route === '/api/auto-review/runs/batch')?.[2];
    expect(payload).not.toHaveProperty('submitTitle');
    expect(payload).toMatchObject({ submitSummary: 'Fix initialization', items: [
      { submitSummary: 'Repair startup', description: 'Restore startup.\n\n- Check the runtime.' },
      { submitSummary: gitSummary ? 'Update scripts' : 'Fix initialization', description: 'Git details\n- Update scripts.' },
    ] });
  });

  it('rejects a missing batch ID and an out-of-scope file before posting runs', async () => {
    const { service, deps } = fixture();
    deps.request.mockImplementationOnce(deps.request.getMockImplementation()!)
      .mockResolvedValueOnce({ projectKey: 'SAGA', batchId: null, jiraKey, candidates: [] });
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, items: [item] })).rejects.toThrow('batch ID');
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, items: [{ ...item, selectedPaths: ['other.ts'] }] }))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    expect(deps.request.mock.calls.map(([route]) => route)).not.toContain('/api/auto-review/runs/batch');
    expect(deps.notifySubmitted).not.toHaveBeenCalled();
  });

  it('requires valid program reviewers before resolving a submission', async () => {
    const { service, deps } = fixture();
    const batch = { originSessionId, jiraKey, items: [item] };
    for (const selection of [undefined, [], ['invalid']]) {
      await expect(service.submitBatch({ ...batch, reviewers: selection })).rejects.toMatchObject({
        code: 'MEKA_REVIEW_INVALID_INPUT', message: expect.stringContaining('请选择至少 1 位程序评审人'),
      });
    }
    expect(deps.request).not.toHaveBeenCalled();
    await expect(service.submitBatch({ ...batch, reviewers: [...reviewers, 'bo@example.invalid'] })).rejects.toMatchObject({
      code: 'MEKA_REVIEW_INVALID_INPUT',
    });
    expect(deps.request).toHaveBeenCalledExactlyOnceWith('/api/people?discipline=program', expect.anything());
  });

  it('cancels an in-flight search by request ID and fences a batch after account changes', async () => {
    const { service, deps, changeAccount } = fixture();
    deps.request.mockImplementationOnce(async (_path, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const search = service.searchJira({ requestId: 'search-1' });
    const rejected = expect(search).rejects.toMatchObject({ name: 'AbortError' });
    await expect(service.cancel({ requestId: 'search-2' })).resolves.toEqual({ cancelled: false });
    await expect(service.cancel({ requestId: 'search-1' })).resolves.toEqual({ cancelled: true });
    await rejected;
    deps.request.mockImplementationOnce(deps.request.getMockImplementation()!).mockImplementationOnce(async () => {
      changeAccount();
      return { projectKey: 'SAGA', batchId: 'batch-1', jiraKey, candidates: [] };
    });
    await expect(service.submitBatch({ originSessionId, jiraKey, reviewers, items: [item] })).rejects.toMatchObject({ name: 'AbortError' });
    expect(deps.request).toHaveBeenCalledTimes(3);
    expect(deps.notifySubmitted).not.toHaveBeenCalled();
  });

  it('keeps local files if PSB ignores cancellation and misses its own deadline', async () => {
    const { service, deps } = fixture();
    vi.useFakeTimers();
    try {
      deps.request.mockImplementationOnce(async () => new Promise(() => {}));
      const pending = service.listCandidates({ sessionId: originSessionId, requestId: 'candidate-scan' });
      await vi.advanceTimersByTimeAsync(8_000);
      await expect(pending).resolves.toMatchObject({ warnings: ['[psb_resolve] PSB 仓库查询超时，请重试。'], candidates: [
        { targetType: 'local_p4', changedFiles: [{ path: 'game.ts' }] },
      ] });
      expect(deps.request.mock.calls[0][1].signal.aborted).toBe(true);
      await expect(service.cancel({ requestId: 'candidate-scan' })).resolves.toEqual({ cancelled: false });
    } finally { vi.useRealTimers(); }
  });

  it('cancels a batch before a late candidate response can dispatch its submission', async () => {
    const { service, deps } = fixture();
    let resolveCandidates!: (result: unknown) => void;
    const waiting = new Promise(resolve => { resolveCandidates = resolve; });
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    deps.request.mockImplementationOnce(deps.request.getMockImplementation()!)
      .mockImplementationOnce(async () => { markStarted(); return waiting; });
    const pending = service.submitBatch({ requestId: 'batch', originSessionId, jiraKey, reviewers, items: [item] });
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await started;
    await expect(service.cancel({ requestId: 'batch' })).resolves.toEqual({ cancelled: true });
    await rejected;
    resolveCandidates({ projectKey: 'SAGA', batchId: 'batch-1', jiraKey, candidates: [localCandidate] });
    await waiting;
    expect(deps.request.mock.calls.map(([route]) => route)).toEqual(['/api/people?discipline=program', '/api/auto-review/candidates/resolve']);
    expect(deps.notifySubmitted).not.toHaveBeenCalled();
  });

  it.each([false, true])('validates scope locks against host discovery with shared=%s', async shared => {
    const { deps } = fixture(shared);
    const requestAuxiliaryText = vi.fn<ReturnType<MekaReviewSubmitServiceDeps['scopeAnalyzerDeps']>['requestAuxiliaryText']>();
    const service = createMekaReviewSubmitService({ ...deps, scopeAnalyzerDeps: () => ({ ...deps.scopeAnalyzerDeps(), requestAuxiliaryText }) }, { shared });
    const { candidates } = await service.listCandidates({ sessionId: originSessionId, scope: 'local' });
    const [candidate] = candidates;
    expect(candidate).toBeDefined();
    if (shared) expect(candidate.targetKey).toMatch(/^p4:[a-f0-9]+$/u);
    requestAuxiliaryText.mockResolvedValue({ text: JSON.stringify({ repos: [
      { targetKey: localCandidate.targetKey, selectedPaths: ['unlisted.ts'], suggestedSummary: 'Improve game startup', suggestedDetail: '- Initialize game state.' },
    ] }) });
    const request = { sessionId: originSessionId, jira: { key: jiraKey, summary: 'Game startup', status: 'Open' }, candidates };
    const unknown = { targetKey: 'unknown', selectedPaths: ['sk-unknown-lock-secret'] };
    await expect(service.analyzeScope({ ...request, lockedRepos: [unknown, { targetKey: candidate.targetKey,
      selectedPaths: ['sk-stale-path-secret', 'game.ts'] }] })).resolves.toMatchObject({ ok: true, repos: [{
      targetKey: candidate.targetKey, selectedPaths: ['game.ts'], suggestedSummary: 'Improve game startup', suggestedDetail: '- Initialize game state.',
    }] });
    expect(deps.readCandidateDiff.mock.calls.map(([, , path]) => path)).toEqual(['game.ts']);
    expect(requestAuxiliaryText.mock.calls[0]?.[0].userPrompt).not.toMatch(/sk-unknown-lock-secret|sk-stale-path-secret/u);
    await expect(service.analyzeScope({ ...request, lockedRepos: [{ targetKey: candidate.targetKey, selectedPaths: ['missing.ts'] }] }))
      .resolves.toMatchObject({ ok: true, repos: [] });
    expect(requestAuxiliaryText).toHaveBeenCalledOnce();
    expect(deps.readCandidateDiff).toHaveBeenCalledOnce();
    const events = listMekaReviewEvents({ sessionId: originSessionId });
    expect(events.find(event => event.action === 'analyze-scope-locks')?.message).toBe(JSON.stringify({ textOnly: 0, skipped: 1 }));
    expect(JSON.stringify(events)).not.toMatch(/sk-unknown-lock-secret|sk-stale-path-secret|missing\.ts/u);
  });

  it('passes only host-discovered file paths into the scope analyzer', async () => {
    const { deps } = fixture();
    const requestAuxiliaryText = vi.fn(deps.scopeAnalyzerDeps().requestAuxiliaryText);
    const service = createMekaReviewSubmitService({ ...deps, scopeAnalyzerDeps: () => ({ ...deps.scopeAnalyzerDeps(), requestAuxiliaryText }) });
    const { candidates } = await service.listCandidates({ sessionId: originSessionId });
    const spoofed = { ...candidates[0], changedFiles: [{ path: 'private.ts', action: 'edit' }] } satisfies MekaReviewCandidateRepo;
    const analysisHint = 'Focus on the startup initialization';
    await expect(service.analyzeScope({ requestId: 'analysis-1', sessionId: originSessionId,
      jira: { key: jiraKey, summary: 'Game startup', status: 'Open' }, candidates: [spoofed], analysisHint })).resolves.toMatchObject({ ok: true });
    expect(requestAuxiliaryText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      userPrompt: expect.stringContaining('<user-analysis-hint>\n' + analysisHint + '\n</user-analysis-hint>'),
    }));
    expect(deps.readCandidateDiff).toHaveBeenCalledExactlyOnceWith(originSessionId, candidates[0], 'game.ts', expect.anything());
    const trace = listMekaReviewEvents({ sessionId: originSessionId }).find(event => event.action === 'analyze-scope-trace');
    expect(trace).toMatchObject({ ok: true, durationMs: expect.any(Number) });
    expect(JSON.parse(trace!.message!)).toMatchObject({ mode: 'oneshot-fallback', fallback: 'no-native-route', turns: 0, status: 'OK' });
    expect(trace?.message).not.toMatch(/game\.ts|private\.ts|Game startup/u);
    expect(JSON.stringify(listMekaReviewEvents({ sessionId: originSessionId }))).not.toContain(analysisHint);
  });
});
