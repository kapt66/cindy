import { ipcMain, type WebContents } from 'electron';
import { eq } from 'drizzle-orm';
import {
  MEKA_WORKSPACE_REVIEW_CHANNELS,
  readMekaWorkspaceReviewRequest,
  type MekaWorkspaceReviewReadResult,
} from '../../shared/meka-workspace-review.js';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAuthState } from '../authManager.js';
import { getConnectionTokenProvider } from '../cindy-brain/index.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { createMekaPsbWorkspaceReviewReader } from './mekaPsbWorkspaceReview.js';

async function resolveMekaWorkspaceReviewProject(sessionId: string): Promise<string | null> {
  const [{ getDbClient }, { sessions }, { getMekaProjectById }] = await Promise.all([
    import('../localDb/client/current.js'),
    import('../localDb/schema.js'),
    import('../localDb/ipc/mekaProjects.js'),
  ]);
  const [row] = await getDbClient().drizzle.select({
    mekaProjectId: sessions.mekaProjectId,
    mekaRoleId: sessions.mekaRoleId,
    remoteHostId: sessions.remoteHostId,
    agentDeviceId: sessions.agentDeviceId,
    workingDir: sessions.workingDir,
  }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  if (!row?.mekaProjectId || !row.mekaRoleId || !row.workingDir || row.remoteHostId || row.agentDeviceId) return null;
  const project = await getMekaProjectById(row.mekaProjectId);
  return project?.path && !project.configUnavailable ? project.jiraProjectKey?.trim().toUpperCase() ?? null : null;
}

export function registerMekaWorkspaceReviewIpc(): void {
  const read = createMekaPsbWorkspaceReviewReader({
    getAuthState,
    getPsbOrigin: () => resolvePsbEndpoint().origin,
    isOwnerTransitioning: isAppSessionBoundaryPending,
    tokens: {
      getToken: (input) => getConnectionTokenProvider().getToken(input),
      invalidate: (input) => getConnectionTokenProvider().invalidate(input),
    },
    fetch: (input, init) => globalThis.fetch(input, init),
  });
  const inFlight = new WeakMap<WebContents, { requestId: string; controller: AbortController }>();
  ipcMain.handle(MEKA_WORKSPACE_REVIEW_CHANNELS.read, async (event, raw: unknown): Promise<MekaWorkspaceReviewReadResult> => {
    assertTrustedAppRendererEvent(event);
    const request = readMekaWorkspaceReviewRequest(raw);
    if (!request) return { kind: 'failure', reason: 'not-configured' };
    inFlight.get(event.sender)?.controller.abort();
    const controller = new AbortController();
    const pending = { requestId: request.requestId, controller };
    inFlight.set(event.sender, pending);
    const abort = () => controller.abort();
    event.sender.once('destroyed', abort);
    const owner = getAuthState();
    try {
      const projectKey = await resolveMekaWorkspaceReviewProject(request.sessionId);
      const current = getAuthState();
      if (controller.signal.aborted || current.dataOwnerId !== owner.dataOwnerId ||
          current.ownerGeneration !== owner.ownerGeneration || isAppSessionBoundaryPending()) {
        return { kind: 'failure', reason: 'cancelled' };
      }
      return projectKey
        ? await read(projectKey, request, controller.signal)
        : { kind: 'failure', reason: 'not-configured' };
    } catch {
      return { kind: 'failure', reason: 'unavailable' };
    } finally {
      event.sender.removeListener('destroyed', abort);
      if (inFlight.get(event.sender) === pending) inFlight.delete(event.sender);
    }
  });
  ipcMain.handle(MEKA_WORKSPACE_REVIEW_CHANNELS.cancel, (event, requestId: unknown) => {
    assertTrustedAppRendererEvent(event);
    const pending = inFlight.get(event.sender);
    if (pending && pending.requestId === requestId) pending.controller.abort();
  });
}
