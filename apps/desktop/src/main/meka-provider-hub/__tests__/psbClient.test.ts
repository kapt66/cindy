import { describe, expect, it, vi } from 'vitest';
import type { MekaPsbModelAccessDeps } from '../../meka-psb/mekaPsbModelAccess.js';
import { createMekaProviderHubPsbClient } from '../psbClient.js';

function makeJsonResponse(body: unknown, url: string, status = 200): Response {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

function makeDeps(fetcher: typeof fetch): MekaPsbModelAccessDeps {
  return {
    getAuthState: () => ({
      isAuthenticated: true,
      dataOwnerId: 'owner-1',
      ownerGeneration: 1,
      ownerBoundaryPending: false,
      user: {
        id: 'mem-1',
        membershipKind: 'org',
        orgSlug: 'meka',
      },
    } as never),
    getPsbOrigin: () => 'https://psb.example.test',
    isOwnerTransitioning: () => false,
    tokens: {
      getToken: vi.fn(async () => 'jwt-token-1'),
      invalidate: vi.fn(),
    },
    fetch: fetcher,
  };
}

describe('createMekaProviderHubPsbClient response envelope unwrapping', () => {
  it('unwraps PSB { data: T } envelopes across catalog, pending pairings, sources sync, and DELETE', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/catalog')) {
        return makeJsonResponse({
          data: {
            ok: true,
            generatedAt: 1_700_000_000_000,
            sub2apiPolicy: { models: [] },
            sharedSources: [{ sourceId: 'mhs_1', providerName: 'Anthropic' }],
            managedShareIds: ['sh-1'],
          },
        }, url);
      }
      if (url.includes('/pairings/pending')) {
        return makeJsonResponse({
          data: {
            ok: true,
            jobs: [{ jobId: 'mhp_1', sourceId: 'mhs_1' }],
          },
        }, url);
      }
      if (url.includes('/sources/sync')) {
        return makeJsonResponse({
          data: {
            ok: true,
            syncedAt: 1_700_000_000_123,
            sources: [{ sourceId: 'mhs_1' }],
            desiredMemberships: [],
            pendingInviteJobs: [{ jobId: 'mhp_2' }],
          },
        }, url);
      }
      if (init?.method === 'DELETE') {
        return makeJsonResponse({
          data: { ok: true, sourceId: 'mhs_1', deleted: true },
        }, url);
      }
      return makeJsonResponse({ ok: true, sources: [{ sourceId: 'mhs_unwrapped' }] }, url);
    }) as unknown as typeof fetch;

    const client = createMekaProviderHubPsbClient(makeDeps(fetcher));

    const catalog = await client.getCatalog({ cindyAccountHash: 'h1', authRealm: 'cn' });
    expect(catalog.ok).toBe(true);
    expect(catalog.managedShareIds).toEqual(['sh-1']);
    expect(catalog.sharedSources).toHaveLength(1);

    const pending = await client.getPendingPairings({ cindyAccountHash: 'h1', authRealm: 'cn' });
    expect(pending.ok).toBe(true);
    expect(pending.jobs[0]?.jobId).toBe('mhp_1');

    const synced = await client.syncSources({
      ownerCindyAccountHash: 'h1',
      authRealm: 'cn',
      controllerDeviceId: 'dev-1',
      sources: [],
    });
    expect(synced.syncedAt).toBe(1_700_000_000_123);
    expect(synced.pendingInviteJobs[0]?.jobId).toBe('mhp_2');

    const deleted = await client.deleteSource('mhs_1');
    expect(deleted).toEqual({ ok: true, sourceId: 'mhs_1', deleted: true });

    const mySources = await client.getMySources();
    expect(mySources.sources[0]?.sourceId).toBe('mhs_unwrapped');
  });
});
