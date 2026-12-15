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
  expect(Object.fromEntries(params)).toMatchObject({ externalId: '68', q: '68', activeOnly: 'false', limit: '10', offset: '0' });
  expect(request).toHaveBeenLastCalledWith('/api/auto-review/runs/' + run.id);
});

it('returns pending after one page and preserves an explicit search query', async () => {
  const request = vi.fn().mockResolvedValue({ items: [gitRun], page: { total: 3_300 } });
  await expect(lookupMekaReviewStatus({ projectKey: 'SAGA', externalId: '99', query: 'startup' }, request))
    .resolves.toEqual({ syncStatus: 'pending', items: [] });
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/auto-review/runs?projectKey=SAGA&externalId=99&q=startup&limit=10&offset=0&activeOnly=false');
});

it('reports ambiguity within the first page without fetching details', async () => {
  const request = vi.fn().mockResolvedValue({ items: [gitRun, p4Run], page: { total: 3_300 } });
  await expect(lookupMekaReviewStatus({ projectKey: 'SAGA', externalId: '68' }, request))
    .rejects.toMatchObject({ details: { code: 'MEKA_REVIEW_INVALID_INPUT', summary: expect.stringContaining('Multiple reviews') } });
  expect(request).toHaveBeenCalledOnce();
});
