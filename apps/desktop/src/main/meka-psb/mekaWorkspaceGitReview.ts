import { readSubmitErrorBody, submitErrorBodyRecord, submitErrorMessage, toStructuredSubmitError } from '../../shared/meka-submit-error.js';
import { readPsbReviewError } from './mekaReviewErrorText.js';
import { ipcMain } from 'electron';
import { eq } from 'drizzle-orm';
import {
  MEKA_WORKSPACE_GIT_REVIEW_PREVIEW,
  readMekaWorkspaceGitReviewPreview,
  readMekaWorkspaceGitReviewRequest,
  type MekaWorkspaceGitReviewPreview,
} from '../../shared/meka-workspace-git-review.js';
import {
  mekaBearerHttpFailure, mekaCancelResponse, mekaObject, mekaReadJson, mekaToken,
  readMekaPsbModelScope, readMekaPsbModelToken, type MekaPsbModelAccessDeps,
} from './mekaPsbModelAccess.js';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAuthState } from '../authManager.js';
import { getConnectionTokenProvider } from '../cindy-brain/index.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import { getDbClient } from '../localDb/client/current.js';
import { getMekaProjectById } from '../localDb/ipc/mekaProjects.js';
import { sessions } from '../localDb/schema.js';
import { getMekaRouterService } from '../meka-settings/ipc.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';

async function resolveMekaGitReviewSession(sessionId: string) {
  const [row] = await getDbClient().drizzle.select({
    projectId: sessions.mekaProjectId, roleId: sessions.mekaRoleId, status: sessions.status,
    remoteHostId: sessions.remoteHostId, workingDir: sessions.workingDir,
  }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  if (!row?.projectId || !row.roleId || row.status !== 'active' || !row.workingDir || row.remoteHostId) return null;
  const project = await getMekaProjectById(row.projectId);
  const projectKey = project?.jiraProjectKey?.trim().toUpperCase();
  return project?.path && !project.configUnavailable && projectKey ? { projectKey, projectId: row.projectId } : null;
}

export function registerMekaWorkspaceGitReviewIpc(): void {
  const preview = createMekaWorkspaceGitReviewPreviewer({
    getAuthState,
    getPsbOrigin: () => resolvePsbEndpoint().origin,
    isOwnerTransitioning: isAppSessionBoundaryPending,
    tokens: {
      getToken: input => getConnectionTokenProvider().getToken(input),
      invalidate: input => getConnectionTokenProvider().invalidate(input),
    },
    fetch: (input, init) => globalThis.fetch(input, init),
    resolveSession: resolveMekaGitReviewSession,
    listProjectBindings: projectId => getMekaRouterService().listProjectBindings(projectId),
    previewRouter: (instanceId, attestation, submodulePath) =>
      getMekaRouterService().previewMekaWorkspaceGitReview(instanceId, attestation, submodulePath),
  });
  ipcMain.handle(MEKA_WORKSPACE_GIT_REVIEW_PREVIEW, (event, raw: unknown) => {
    assertTrustedAppRendererEvent(event);
    return preview(raw);
  });
}

export interface MekaWorkspaceGitReviewDeps extends MekaPsbModelAccessDeps {
  resolveSession(sessionId: string): Promise<{ projectKey: string; projectId: string } | null>;
  listProjectBindings(projectId: string): Promise<readonly string[]>;
  previewRouter(instanceId: string, attestation: string, submodulePath?: string): Promise<Response>;
}

export function createMekaWorkspaceGitReviewPreviewer(deps: MekaWorkspaceGitReviewDeps) {
  return async (raw: unknown): Promise<MekaWorkspaceGitReviewPreview> => {
    const input = readMekaWorkspaceGitReviewRequest(raw);
    if (!input) return { kind: 'unavailable', reason: 'not-configured' };
    const scope = readMekaPsbModelScope(deps);
    if (!('key' in scope)) return { kind: 'unavailable', reason: 'not-authorized' };
    const current = () => {
      const next = readMekaPsbModelScope(deps);
      return 'key' in next && next.key === scope.key;
    };
    try {
      const binding = await deps.resolveSession(input.sessionId);
      if (!current()) return { kind: 'unavailable', reason: 'cancelled' };
      if (!binding || !input.jiraKey.startsWith(binding.projectKey + '-')) {
        return { kind: 'unavailable', reason: 'not-configured' };
      }
      if (!(await deps.listProjectBindings(binding.projectId)).includes(input.targetId)) {
        return { kind: 'unavailable', reason: 'not-configured' };
      }
      const token = await readMekaPsbModelToken(deps, scope);
      if (!current()) return { kind: 'unavailable', reason: 'cancelled' };
      if (!token.ok || !mekaToken(token.token)) return { kind: 'unavailable', reason: 'not-authorized' };
      const url = new URL('/api/submissions/workspace-review/links/' + encodeURIComponent(input.jiraKey), scope.origin);
      url.searchParams.set('projectKey', binding.projectKey);
      url.searchParams.set('linkId', input.linkId);
      url.searchParams.set('previewInstanceId', input.targetId);
      if (input.submodulePath !== undefined) url.searchParams.set('submodulePath', input.submodulePath);
      const response = await deps.fetch(url, {
        method: 'GET', signal: AbortSignal.timeout(8_000), redirect: 'manual', credentials: 'omit', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token.token, Accept: 'application/json' },
      });
      const failure = mekaBearerHttpFailure(response, url);
      if (failure || !current()) {
        if (!current()) {
          mekaCancelResponse(response);
          return { kind: 'unavailable', reason: 'cancelled' };
        }
        const error = await readPsbReviewError(response, 'preflight');
        return current() ? { kind: 'unavailable', errorDetails: error.structuredError,
          reason: failure === 'unauthorized' || failure === 'forbidden' ? 'not-authorized' : 'unavailable' }
          : { kind: 'unavailable', reason: 'cancelled' };
      }
      const data = mekaObject(mekaObject(await mekaReadJson(response, 8_192))?.data);
      if (!current()) return { kind: 'unavailable', reason: 'cancelled' };
      const attestation = data?.attestation;
      if (typeof attestation !== 'string' || attestation.length > 4096 ||
        !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(attestation)) return { kind: 'unavailable', reason: 'unavailable' };
      const latestBinding = await deps.resolveSession(input.sessionId);
      if (latestBinding?.projectId !== binding.projectId || latestBinding.projectKey !== binding.projectKey ||
          !(await deps.listProjectBindings(binding.projectId)).includes(input.targetId) || !current()) {
        return { kind: 'unavailable', reason: 'cancelled' };
      }
      const router = await deps.previewRouter(input.targetId, attestation, input.submodulePath);
      if (!current() || !router.ok || router.redirected) {
        if (!current()) {
          mekaCancelResponse(router);
          return { kind: 'unavailable', reason: 'cancelled' };
        }
        const text = await readSubmitErrorBody(router).catch(submitErrorMessage);
        const failure = submitErrorBodyRecord(text);
        const errorDetails = toStructuredSubmitError({ ...failure, message: failure?.message ?? text, status: router.status }, {
          code: 'MCPR_REVIEW_PREVIEW_FAILED', layer: 'mcpr_gateway', stage: 'preflight', summary: 'MCPR preview returned HTTP ' + router.status,
        });
        return current() ? { kind: 'unavailable', errorDetails,
          reason: router.status === 401 || router.status === 403 ? 'not-authorized' : 'unavailable' }
          : { kind: 'unavailable', reason: 'cancelled' };
      }
      const view = await mekaReadJson(router, 512_000);
      return current() ? readMekaWorkspaceGitReviewPreview(view) : { kind: 'unavailable', reason: 'cancelled' };
    } catch (error) {
      return current() ? { kind: 'unavailable', reason: 'unavailable', errorDetails: toStructuredSubmitError(error, {
        code: 'WORKSPACE_GIT_REVIEW_FAILED', layer: 'host_ipc', stage: 'preflight', summary: 'Workspace Git review preview failed',
      }) } : { kind: 'unavailable', reason: 'cancelled' };
    }
  };
}
