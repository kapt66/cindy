import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { parseSharedTaskPeer } from '@cindy/device-link';
import { z } from 'zod';
import { isMekaWorkspaceGhostId } from '../../shared/pluginIdentity.js';
import { MCP_APPS_INVOKE } from '../../shared/mcpApps.js';
import { getAppCapabilities } from '../appCapabilities.js';
import { getAuthState } from '../authManager.js';
import { getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import {
  createMekaReviewWorkspaceHost, getConnectionTokenProvider, notifyMekaWorkspaceReviewSubmitted, readMekaWorkspaceReviewCapability,
} from '../cindy-brain/index.js';
import { getRemoteLinkCloseEpoch, remoteInvoke } from '../device-link/index.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { mekaReviewActions, mekaReviewActionSessionId, SHARED_MEKA_REVIEW_PROXY_OP, type MekaReviewAction } from '../mcp-apps/sharedMekaReview.js';
import { readPluginHostUi } from '../mcp-integrations/plugin-app-registry.js';
import { collectCandidateWorkspaces, readCandidateP4FileDiff, scanCandidateChanges } from '../cindy-brain/mekaP4HostRoute.js';
import { regenerateTitleMaterial } from '../localDb/latestMessageText.js';
import { getMekaProjectById } from '../localDb/ipc/mekaProjects.js';
import { requestAuxiliaryText } from '../maker-host/auxiliary-title-one-shot.js';
import { getMakerIfReady } from '../maker-host/index.js';
import { isAgentOneShotRouteDisabled } from '../maker-host/model-route-guard-live.js';
import { getPsbRemoteService } from '../remote-workspace/index.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { agentSupportsOneShot } from '../utility-model/oneShotCandidates.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import {
  invalidateMekaPsbModelToken, mekaBearerHttpFailure, mekaCancelResponse, mekaObject, mekaReadJson, mekaToken,
  readMekaPsbModelScope, readMekaPsbModelToken, requestMekaBearerJson, type MekaPsbModelAccessDeps,
} from './mekaPsbModelAccess.js';
import { createMekaReviewSubmitService, type MekaReviewSubmitServiceDeps } from './mekaReviewSubmitService.js';

const id = z.string().min(1).max(200).regex(/^[^\s\p{Cc}]+$/u);
const key = z.string().min(1).max(512).regex(/^[^\p{Cc}]+$/u);
const filePath = z.string().min(1).max(4096).refine(value => !/^[A-Za-z]:|[\\\p{Cc}]/u.test(value) &&
  value.split('/').every(part => part && part !== '.' && part !== '..'));
const repository = {
  targetType: z.enum(['local_p4', 'psb_remote_git']), repoKey: key, targetKey: z.string().min(1).max(4096).regex(/^[^\p{Cc}]+$/u),
  workspaceId: id.nullish(), repositoryId: key.nullish(), remoteProjectId: id.nullish(),
};
const sourceKind = z.enum(['main_session', 'orca_worker', 'account_remote_workspace', 'account_remote_project']);
const jiraProject = z.string().max(48).regex(/^[A-Za-z][A-Za-z0-9_]*$/u);
const availability = z.strictObject({ sessionId: id });
const search = z.strictObject({ query: z.string().max(512).optional(), projectKey: jiraProject.optional(), requestId: id.optional(), sessionId: id.nullish() });
const reviewers = z.strictObject({ sessionId: id.nullish() });
const candidates = z.strictObject({ sessionId: id, jiraKey: key.optional(), refreshRemoteVcs: z.boolean().optional() });
const diff = z.strictObject({ ...repository, sessionId: id, filePath, canonicalDir: z.string().max(4096).nullish() });
const analyze = z.strictObject({ requestId: id, sessionId: id, jira: z.object({
  key, summary: z.string().max(4096), status: z.string().max(512), issueType: z.string().max(512).nullish(),
  description: z.string().max(65_536).nullish(),
}), candidates: z.array(z.object(repository)).max(256) });
const cancel = z.strictObject({ requestId: id });
const batch = z.strictObject({
  originSessionId: id, jiraKey: key, jiraTitle: z.string().max(1000).optional(), submitSummary: z.string().max(1000).optional(),
  reviewers: z.array(z.email().max(254)).max(20).optional(), autoMerge: z.boolean().optional(),
  items: z.array(z.strictObject({ ...repository, sessionId: id, sourceKind, displayName: key.optional(),
    rootCheckout: z.boolean().optional(), selectedPaths: z.array(filePath).min(1).max(4096),
    description: z.string().max(1000).optional(),
  })).min(1).max(32),
});
const projectDiff = z.object({ diff: z.union([z.string(), z.object({
  text: z.string(), truncated: z.boolean().optional(), binary: z.boolean().optional(),
})]), truncated: z.boolean().optional(), binary: z.boolean().optional() });
const projectRepositories = z.object({ repositories: z.array(z.object({ id: key, relPath: z.string() })) });

export function createReviewService(sharedCurrent?: () => boolean, assertCanSubmit?: () => Promise<void>) {
  const psb: MekaPsbModelAccessDeps = {
    getAuthState, getPsbOrigin: () => resolvePsbEndpoint().origin, isOwnerTransitioning: isAppSessionBoundaryPending,
    tokens: {
      getToken: input => getConnectionTokenProvider().getToken(input),
      invalidate: input => getConnectionTokenProvider().invalidate(input),
    },
    fetch: (input, init) => globalThis.fetch(input, init),
  };
  const scopeKey = () => {
    if (sharedCurrent && !sharedCurrent()) return null;
    const scope = readMekaPsbModelScope(psb);
    const appSession = getActiveAppSession();
    return 'key' in scope && appSession.dataOwnerId === scope.auth.dataOwnerId
      ? JSON.stringify([scope.key, appSession.generation]) : null;
  };
  const request: MekaReviewSubmitServiceDeps['request'] = async (route, ctx, body) => {
    ctx.beforeDispatch();
    const scope = readMekaPsbModelScope(psb);
    if (!('key' in scope)) throw new Error('PSB account authorization is unavailable');
    const workspaceAudience = route.startsWith('/api/auto-review/') ? scope.orgSlug + ':meka-workspace' : null;
    // PSB binds local review runs only for the existing meka-workspace audience.
    const credential = workspaceAudience
      ? await psb.tokens.getToken({ membershipId: scope.membershipId, audience: workspaceAudience })
      : await readMekaPsbModelToken(psb, scope).then(token => token.ok ? token.token : null);
    ctx.beforeDispatch();
    if (!mekaToken(credential)) throw new Error('PSB account authorization is unavailable');
    if (route === '/api/auto-review/runs/batch' && assertCanSubmit) {
      await assertCanSubmit();
      ctx.beforeDispatch();
    }
    const url = new URL(route, scope.origin);
    if (url.origin !== scope.origin) throw new Error('Invalid PSB review route');
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(60_000)]);
    const response = body === undefined
      ? await requestMekaBearerJson(psb.fetch, url, 'GET', credential, signal)
      : await psb.fetch(url, { method: 'POST', signal, redirect: 'manual', credentials: 'omit', cache: 'no-store',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + credential },
        body: JSON.stringify(body) });
    try {
      ctx.beforeDispatch();
      const failure = mekaBearerHttpFailure(response, url);
      if (failure === 'unauthorized' || failure === 'forbidden') {
        if (workspaceAudience) psb.tokens.invalidate({ membershipId: scope.membershipId, audience: workspaceAudience, expectedToken: credential });
        else invalidateMekaPsbModelToken(psb, scope, credential);
      }
      if (failure) throw new Error('PSB review request failed');
      const json = mekaObject(await mekaReadJson(response, 4 * 1024 * 1024));
      ctx.beforeDispatch();
      return json?.data;
    } finally { mekaCancelResponse(response); }
  };

  const host = (ctx: Parameters<MekaReviewSubmitServiceDeps['readOrigin']>[1]) => createMekaReviewWorkspaceHost(() => {
    try { ctx.beforeDispatch(); return true; } catch { return false; }
  });
  return createMekaReviewSubmitService({
    scopeKey, request,
    async checkAvailability(sessionId, ctx) {
      const current = () => {
        try { ctx.beforeDispatch(); return true; } catch { return false; }
      };
      if (!await host(ctx).readOrigin(sessionId)) return false;
      const capability = await readMekaWorkspaceReviewCapability(sessionId, current);
      if (!capability || !current()) return false;
      const entry = readPluginHostUi(capability.instanceId);
      if (!isMekaWorkspaceGhostId(entry?.ghost.manifest.id) || entry?.config.plugin?.revision !== capability.approvalRevision) return false;
      entry.config.plugin.assertCurrent(sessionId);
      return current();
    },
    async readOrigin(sessionId, ctx) {
      const session = await host(ctx).readOrigin(sessionId);
      if (!session) throw new Error('Review session is unavailable');
      const project = session.mekaProjectId ? await getMekaProjectById(session.mekaProjectId) : null;
      ctx.beforeDispatch();
      return { projectKey: project?.jiraProjectKey };
    },
    collectCandidateWorkspaces: (sessionId, ctx) => collectCandidateWorkspaces(host(ctx), sessionId, ctx.beforeDispatch, true, true),
    scanCandidateChanges: (sessionId, directories, ctx) => {
      const workspace = host(ctx);
      return scanCandidateChanges(workspace, sessionId, directories, workspace.current, ctx.beforeDispatch, async () => {
        if (!await workspace.readOrigin(sessionId)) throw new Error('Review session is unavailable');
      }, ctx.signal, true);
    },
    async readCandidateDiff(originSessionId, candidate, filePath, ctx) {
      if (candidate.targetType === 'local_p4' && candidate.canonicalDir) {
        return readCandidateP4FileDiff(host(ctx), originSessionId, candidate.canonicalDir, filePath, ctx.beforeDispatch, ctx.signal);
      }
      ctx.beforeDispatch();
      const service = getPsbRemoteService();
      if (candidate.remoteProjectId) {
        const projectId = candidate.remoteProjectId;
        let submodulePath: string | undefined;
        if (!candidate.rootCheckout) {
          const catalogue = projectRepositories.parse(await service.remoteProjects.projectVcs(projectId));
          submodulePath = catalogue.repositories.find(row => row.id === candidate.repositoryId)?.relPath;
          if (!submodulePath || submodulePath === '.') throw new Error('Remote review repository is unavailable');
        }
        ctx.beforeDispatch();
        const result = projectDiff.parse(await service.remoteProjects.projectVcsRepository(projectId, {
          action: 'diff', path: filePath, submodulePath,
        }));
        return typeof result.diff === 'string' ? { ...result, diff: result.diff }
          : { diff: result.diff.text, truncated: result.diff.truncated, binary: result.diff.binary };
      }
      if (!candidate.workspaceId) throw new Error('Remote review workspace is unavailable');
      const workspaceId = candidate.workspaceId;
      let repositoryId = candidate.repositoryId;
      if (!repositoryId && candidate.rootCheckout) {
        const catalogue = await service.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
        if (catalogue.kind === 'catalogue') repositoryId = catalogue.repositories.find(repo => repo.kind === 'git' && repo.rootCheckout)?.id;
      }
      if (!repositoryId) throw new Error('Remote review repository is unavailable');
      ctx.beforeDispatch();
      const result = await service.mekaWorkspaceVcs({ action: 'readFileDiff', workspaceId, repositoryId, path: filePath });
      if (result.kind !== 'fileDiff') throw new Error('Remote file diff is unavailable');
      return { diff: result.diff.text, truncated: result.diff.truncated, binary: result.diff.binary };
    },
    scopeAnalyzerDeps: (sessionId, ctx) => ({
      async loadRecentSessionSummary() {
        ctx.beforeDispatch();
        const { recent, opening } = await regenerateTitleMaterial(sessionId, 8);
        ctx.beforeDispatch();
        const messages = recent.map(message => message.role + ': ' + message.text);
        if (opening.text && !recent.some(message => message.rowid === opening.rowid)) messages.unshift('user: ' + opening.text);
        return messages.join('\n');
      },
      async requestAuxiliaryText({ systemPrompt, userPrompt, maxTokens, signal }) {
        const result = await requestAuxiliaryText({
          source: 'meka-review-scope', sessionId, agentKind: null, prompt: userPrompt, maxTokens, timeoutMs: 30_000,
          responseInstructions: systemPrompt, signal, sessionAgentFallback: false,
        }, { readOwnerScope: () => { ctx.beforeDispatch(); return scopeKey()!; } });
        return result.ok ? { text: result.text } : null;
      },
      async fallbackOneShotText({ systemPrompt, userPrompt, signal }) {
        const session = await host(ctx).readOrigin(sessionId);
        const kind = session?.agentKind === 'cc' ? 'claude-code' : session?.agentKind;
        const maker = getMakerIfReady();
        if (!maker || (kind !== 'claude-code' && kind !== 'codex' && kind !== 'pi') || !agentSupportsOneShot(kind)) return null;
        const beforeDispatch = async (route?: { model?: string }) => {
          const disabled = await isAgentOneShotRouteDisabled(kind, route?.model);
          ctx.beforeDispatch();
          signal?.throwIfAborted();
          return !disabled;
        };
        if (!await beforeDispatch()) return null;
        const text = await maker.oneShot(kind, userPrompt, { sessionId, source: 'meka-review-scope',
          systemPrompt, maxTokens: 1800, timeoutMs: 30_000, signal, beforeDispatch });
        return text ? { text } : null;
      },
    }),
    notifySubmitted: ctx => notifyMekaWorkspaceReviewSubmitted(() => { ctx.beforeDispatch(); return true; }),
  }, { shared: sharedCurrent !== undefined });
}

type ReviewService = ReturnType<typeof createReviewService>;
const operation = <T>(schema: z.ZodType<T>, invoke: (service: ReviewService, input: T) => Promise<unknown>) => ({
  parse(raw: unknown): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throwIpcError('INVALID_PARAMS', 'Invalid review submission request');
    return parsed.data;
  },
  call(service: ReviewService, raw: unknown) { return invoke(service, this.parse(raw)); },
});
const operations = {
  availability: operation(availability, (service, input) => service.availability(input)),
  'search-jira': operation(search, (service, input) => service.searchJira(input)),
  'list-reviewers': operation(reviewers, (service, input) => service.listReviewers(input)),
  'list-candidates': operation(candidates, (service, input) => service.listCandidates(input)),
  'read-file-diff': operation(diff, (service, input) => service.readFileDiff(input)),
  'analyze-scope': operation(analyze, (service, input) => service.analyzeScope(input)),
  cancel: operation(cancel, (service, input) => service.cancel(input)),
  'submit-batch': operation(batch, (service, input) => service.submitBatch(input)),
} satisfies Record<MekaReviewAction, { call(service: ReviewService, raw: unknown): Promise<unknown> }>;

export function invokeMekaReviewService(service: ReviewService, action: MekaReviewAction, input: unknown) {
  return operations[action].call(service, input);
}

export function registerMekaReviewSubmitIpc(): void {
  const services = new WeakMap<WebContents, ReviewService>();
  const pending = new WeakMap<WebContents, Map<string, { sessionId: string; requestId: string; current: () => void }>>();
  function service(event: IpcMainInvokeEvent) {
    const { sender } = event;
    let instance = services.get(sender);
    if (!instance) {
      const created = createReviewService();
      services.set(sender, created);
      sender.once('destroyed', () => created.dispose());
      instance = created;
    }
    return instance;
  }
  async function proxy(event: IpcMainInvokeEvent, deviceId: string, action: MekaReviewAction, input: Record<string, unknown>) {
    if (parseSharedTaskPeer(deviceId)?.role !== 'host' || !getAppCapabilities().canUseDeviceLink)
      throwIpcError('INVALID_PARAMS', 'Invalid shared review device');
    const owner = getCurrentDbClientSnapshot();
    const epoch = getRemoteLinkCloseEpoch(deviceId);
    const assertCurrent = () => {
      if (!owner || getCurrentDbClientSnapshot() !== owner || event.sender.isDestroyed() || getRemoteLinkCloseEpoch(deviceId) !== epoch)
        throw new Error('Shared review is unavailable');
    };
    const send = async (sessionId: string, args: Record<string, unknown>) => {
      assertCurrent();
      const result = await remoteInvoke(deviceId, MCP_APPS_INVOKE, [sessionId, { op: SHARED_MEKA_REVIEW_PROXY_OP, action, input: args }],
        { preSend: assertCurrent, noResultCache: true });
      assertCurrent();
      if (!result.ok) throw new Error('Shared review is unavailable');
      return result.result;
    };
    const key = typeof input.requestId === 'string' ? JSON.stringify([deviceId, input.requestId]) : undefined;
    let requests = pending.get(event.sender);
    if (action === 'cancel') {
      const previous = key && requests?.get(key);
      if (!previous) return { cancelled: false };
      previous.current();
      return send(previous.sessionId, { requestId: previous.requestId });
    }
    const sessionId = mekaReviewActionSessionId(action, input);
    if (typeof sessionId !== 'string') throwIpcError('INVALID_PARAMS', 'Shared review requires a session');
    if (!key) return send(sessionId, input);
    if (!requests) { requests = new Map(); pending.set(event.sender, requests); }
    if (requests.has(key)) throwIpcError('INVALID_PARAMS', 'Shared review request ID is already active');
    const requestId = randomUUID();
    requests.set(key, { sessionId, requestId, current: assertCurrent });
    try { return await send(sessionId, { ...input, requestId }); }
    finally { requests.delete(key); }
  }

  for (const action of mekaReviewActions) {
    ipcMain.handle('meka-review-submit:' + action, async (event, raw: unknown) => {
      assertTrustedAppRendererEvent(event);
      const value = raw === undefined && action === 'list-reviewers' ? {} : raw;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throwIpcError('INVALID_PARAMS', 'Invalid review submission request');
      const { deviceId, ...body } = value as Record<string, unknown>;
      if (deviceId != null && (typeof deviceId !== 'string' || deviceId.length > 512))
        throwIpcError('INVALID_PARAMS', 'Invalid shared review device');
      const input = operations[action].parse(body);
      try {
        return typeof deviceId === 'string' ? await proxy(event, deviceId, action, input)
          : await invokeMekaReviewService(service(event), action, input);
      } catch {
        if (action === 'availability') return { available: false };
        throw new Error('Review submission request could not be completed');
      }
    });
  }
}
