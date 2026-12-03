import { expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import { createMekaWorkspaceGitReviewPreviewer } from '../mekaWorkspaceGitReview.js';

vi.mock('electron', () => ({ ipcMain: {} }));
vi.mock('../../authManager.js', () => ({ getAuthState: vi.fn() }));
vi.mock('../../appSessionState.js', () => ({ isAppSessionBoundaryPending: vi.fn() }));
vi.mock('../../cindy-brain/index.js', () => ({ getConnectionTokenProvider: vi.fn() }));
vi.mock('../../remote-workspace/psbEndpoint.js', () => ({ resolvePsbEndpoint: vi.fn() }));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: vi.fn() }));

it('uses the current task binding and sends only the opaque proof to the configured router', async () => {
  const auth = { mode: 'cloud', isAuthenticated: true, dataOwnerId: 'test-owner', ownerGeneration: 7,
    user: { id: 'test-membership', orgSlug: 'test-org', membershipKind: 'org' } } as AuthState;
  const view = { kind: 'preview', canApply: false, changes: [], files: [], target: {
    reviewId: 7, repositoryKey: 'gitlab:git.example.invalid/team/repo', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40),
  } };
  const previewRouter = vi.fn(async () => Response.json(view));
  const psb = vi.fn<typeof fetch>(async () => Response.json({ data: { attestation: 'signed.fixture' } }));
  const preview = createMekaWorkspaceGitReviewPreviewer({
    getAuthState: () => auth, getPsbOrigin: () => 'https://psb.example.invalid', isOwnerTransitioning: () => false,
    tokens: { getToken: async () => 'synthetic-connection-token', invalidate: vi.fn() },
    resolveSession: async () => ({ projectKey: 'DEMO', projectId: 'bound-project' }),
    listProjectBindings: async projectId => projectId === 'bound-project' ? ['bound-instance'] : [],
    fetch: psb, previewRouter,
  });
  const input = { sessionId: 'local-task', jiraKey: 'DEMO-7', linkId: 'artifact', targetId: 'bound-instance' };
  await expect(preview({ ...input, targetId: 'outside-binding' })).resolves.toEqual({ kind: 'unavailable', reason: 'not-configured' });
  expect(psb).not.toHaveBeenCalled();
  expect(previewRouter).not.toHaveBeenCalled();
  await expect(preview({ ...input, headSha: 'renderer-controlled' })).resolves.toMatchObject({
    kind: 'preview', canApply: false, version: { headSha: 'b'.repeat(40) },
  });
  const requested = new URL(String(psb.mock.calls[0]![0]));
  expect(requested.pathname).toBe('/api/submissions/workspace-review/links/DEMO-7');
  expect(Object.fromEntries(requested.searchParams)).toEqual({
    projectKey: 'DEMO', linkId: 'artifact', previewInstanceId: 'bound-instance',
  });
  expect(previewRouter).toHaveBeenCalledExactlyOnceWith('bound-instance', 'signed.fixture', undefined);
});
