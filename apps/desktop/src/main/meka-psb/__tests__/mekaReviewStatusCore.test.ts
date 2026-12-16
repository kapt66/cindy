import { expect, it, vi } from 'vitest';
import { lookupMekaReviewStatus } from '../mekaReviewStatusCore.js';

const gitRun = { id: 'git-run', externalId: '68', repoKey: 'gitlab:team/game' };
const p4Run = { id: 'p4-run', swarmReviewId: '68', repoKey: 'p4:game' };

it.each([
  ['team/game', gitRun],
  ['gitlab:team/game', gitRun],
  ['game', p4Run],
  ['p4:game', p4Run],
] as const)('uses one bounded list request and fetches the detail for %s', async (repoKey, run) => {
  const request = vi.fn()
    .mockResolvedValueOnce({ items: [gitRun, p4Run], page: { total: 3_300 } })
    .mockResolvedValueOnce({ run, history: [] });
  await expect(lookupMekaReviewStatus({ repoKey, externalId: '68' }, request))
    .resolves.toEqual({ syncStatus: 'synced', items: [run], history: [] });
  expect(request).toHaveBeenCalledTimes(2);
  const [route] = request.mock.calls[0];
  const params = new URL(route, 'https://psb.test').searchParams;
  expect(Object.fromEntries(params)).toMatchObject({ externalId: '68', q: '68', limit: '10', offset: '0' });
  expect(params.has('activeOnly')).toBe(false);
  expect(request).toHaveBeenLastCalledWith('/api/auto-review/runs/' + run.id);
});

it('returns pending after one page and preserves an explicit search query', async () => {
  const request = vi.fn().mockResolvedValue({ items: [gitRun], page: { total: 3_300 } });
  await expect(lookupMekaReviewStatus({ projectKey: 'SAGA', externalId: '99', query: 'startup' }, request))
    .resolves.toEqual({ syncStatus: 'pending', items: [] });
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/auto-review/runs?projectKey=SAGA&externalId=99&q=startup&limit=10&offset=0');
});

it('looks up the Swarm review using its pending Perforce changelist number', async () => {
  const run = { ...p4Run, clNumber: 6644922, jiraKey: 'SAGA-30', reviewUrl: 'https://swarm.test/reviews/68',
    submitTitle: 'SAGA-30 Repair\nstartup', reviewers: [{ email: 'kai@example.test', name: 'Kai' }],
    jiraUrl: 'http://jira.test/browse/SAGA-30', filesCount: 2, pipelineStage: 'merge_reviewing' };
  const request = vi.fn().mockResolvedValueOnce({ items: [run], page: { total: 1 } }).mockResolvedValueOnce({ run });
  await expect(lookupMekaReviewStatus({ repoKey: 'game', externalId: '6644922', showReceipt: true }, request, key => 'https://psb.test/?q=' + key))
    .resolves.toMatchObject({ syncStatus: 'synced', items: [run], receipt: {
      ok: true, existing: true, kind: 'p4_review', reviewId: '68', changelist: '6644922', reviewUrl: run.reviewUrl,
      jiraKey: 'SAGA-30', summary: 'Repair startup', reviewers: ['kai@example.test'], reviewerNames: ['Kai'],
      jiraUrl: undefined, psbUrl: 'https://psb.test/?q=SAGA-30', filesCount: 2, pipelineStage: 'merge_reviewing',
    } });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('/api/auto-review/runs/p4-run');
});

it('reports ambiguity within the first page without fetching details', async () => {
  const request = vi.fn().mockResolvedValue({ items: [gitRun, p4Run], page: { total: 3_300 } });
  await expect(lookupMekaReviewStatus({ projectKey: 'SAGA', externalId: '68' }, request))
    .rejects.toMatchObject({ details: { code: 'MEKA_REVIEW_INVALID_INPUT', summary: expect.stringContaining('Multiple reviews') } });
  expect(request).toHaveBeenCalledOnce();
});

it('keeps diagnostic run details out of receipts and puts explicitly requested receipts ahead of long history', async () => {
  const run = { ...gitRun, jiraKey: 'SAGA-30', mergeRequestIid: '68', mergeRequestUrl: 'https://git.example.test/merge_requests/68' };
  const request = vi.fn().mockResolvedValue({ history: ['x'.repeat(12_000)], run });
  for (const runId of ['first', 'second', 'third', 'fourth']) {
    const diagnostic = await lookupMekaReviewStatus({ runId }, request);
    expect(diagnostic).not.toHaveProperty('receipt');
  }
  const detail = await lookupMekaReviewStatus({ runId: gitRun.id, showReceipt: true }, request);
  expect(Object.keys(detail)[0]).toBe('receipt');
  expect(JSON.stringify(detail).slice(0, 8192)).toContain('"showReceipt":true');
});
