import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseSharedTaskPeer } from '@cindy/device-link';
import { z } from 'zod';
import { isMekaReviewErrorCode, type MekaReviewErrorCode } from '../../shared/ipc-errors.js';
import { isMekaWorkspaceGhostId } from '../../shared/pluginIdentity.js';
import { MCP_APPS_INVOKE } from '../../shared/mcpApps.js';
import { renderMekaReviewDiagnosticsMarkdown, type MekaReviewDiagnosticsRequest, type MekaReviewDiagnosticsReport } from '../../shared/meka-review-diagnostics.js';
import { getAppCapabilities } from '../appCapabilities.js';
import { getAuthState } from '../authManager.js';
import { getActiveAppSession, isAppSessionBoundaryPending, ownerScopedUserDataPath } from '../appSessionState.js';
import {
  createMekaReviewWorkspaceHost, getConnectionTokenProvider, getGhostManager, getGhostNodeRuntimeBroker, getGhostRuntimeStates,
  notifyMekaWorkspaceReviewSubmitted, readMekaWorkspaceReviewCapability, requestMekaWorkspaceDiagnosticsSnapshot,
  setMekaReviewDiagnosticsCollector,
} from '../cindy-brain/index.js';
import { getDeviceLinkStatus, getPeerControlState, getRemoteLinkCloseEpoch, remoteInvoke } from '../device-link/index.js';
import { readHostMainLogTail, readPluginRuntimeDiagnostics, type HostDiagnosticsCoreDeps } from '../diagnostics/hostDiagnosticsCore.js';
import { readSessionCollabAccessMode } from '../discussion/discussionIpc.js';
import { getCurrentMainLogPath, getLogDir, getLogStreamHealth } from '../logger.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { mekaReviewActions, mekaReviewActionSessionId, SHARED_MEKA_REVIEW_PROXY_OP, setSharedMekaReviewServicePorts, type MekaReviewAction, type MekaReviewProxyAction } from '../mcp-apps/sharedMekaReview.js';
import { readPluginHostUi } from '../mcp-integrations/plugin-app-registry.js';
import { collectCandidateWorkspaces, readCandidateP4FileDiff, scanCandidateChanges } from '../cindy-brain/mekaP4HostRoute.js';
import { mekaReviewP4ErrorCode, type MekaReviewPluginSnapshot } from '../cindy-brain/mekaP4Slot.js';
import { P4CliDiagnostic, readP4ClientEnvironment } from '../meka-p4-host/p4CliDiscovery.js';
import { trustedExecutable } from '../meka-p4-host/p4AtomicRunner.js';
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
import { createMekaReviewSubmitService, runMekaReviewRequest, type MekaReviewSubmitServiceDeps } from './mekaReviewSubmitService.js';
import { createMekaReviewDiagnosticsService } from './mekaReviewDiagnosticsService.js';
import { recordMekaReviewEvent, redactMekaReviewDiagnosticText } from './mekaReviewEventRing.js';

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
const requestId = id.optional();
const search = z.strictObject({ query: z.string().max(512).optional(), projectKey: jiraProject.optional(), requestId, sessionId: id.nullish() });
const reviewers = z.strictObject({ sessionId: id.nullish(), requestId });
const candidates = z.strictObject({ sessionId: id, jiraKey: key.optional(), refreshRemoteVcs: z.boolean().optional(), requestId,
  scope: z.enum(['all', 'local', 'remote']).optional() });
const scanRepo = z.strictObject({ ...repository, sessionId: id, canonicalDir: z.string().max(4096).nullish(), requestId,
  mode: z.enum(['default', 'reconcile']).optional() });
const diff = z.strictObject({ ...repository, sessionId: id, filePath, canonicalDir: z.string().max(4096).nullish(), requestId });
const analyze = z.strictObject({ requestId, sessionId: id, jira: z.object({
  key, summary: z.string().max(4096), status: z.string().max(512), issueType: z.string().max(512).nullish(),
  description: z.string().max(65_536).nullish(),
}), candidates: z.array(z.object(repository)).max(256) });
const cancel = z.strictObject({ requestId: id });
const diagnostics = z.strictObject({ sessionId: id.nullish(), runId: z.string().max(128).regex(/^[A-Za-z0-9_:-]+$/u).nullish(), jiraKey: z.string().max(80)
  .regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/iu).nullish(), includeLogs: z.boolean().optional(), requestId });
const saveDiagnostics = z.strictObject({ format: z.enum(['markdown', 'json']), content: z.string().min(1).max(1_000_000),
  suggestedFileName: z.string().max(160).optional() });
const batch = z.strictObject({
  originSessionId: id, jiraKey: key, jiraTitle: z.string().max(1000).optional(), submitSummary: z.string().max(1000).optional(), requestId,
  reviewers: z.array(z.string().max(254)).max(20).optional(), autoMerge: z.boolean().optional(),
  items: z.array(z.strictObject({ ...repository, sessionId: id, sourceKind, displayName: key.optional(),
    rootCheckout: z.boolean().optional(), selectedPaths: z.array(filePath).min(1).max(4096),
    description: z.string().max(1000).optional(), allowReopenFromChangelists: z.array(z.number().int().positive()).max(4096).optional(),
  })).min(1).max(32),
});
const projectDiff = z.object({ diff: z.union([z.string(), z.object({
  text: z.string(), truncated: z.boolean().optional(), binary: z.boolean().optional(),
})]), truncated: z.boolean().optional(), binary: z.boolean().optional() });
const projectRepositories = z.object({ repositories: z.array(z.object({ id: key, relPath: z.string() })) });

const reviewErrorAliases = new Map<string, MekaReviewErrorCode>([
  ['UNAUTHORIZED', 'MEKA_REVIEW_AUTH_REQUIRED'], ['AUTH_REQUIRED', 'MEKA_REVIEW_AUTH_REQUIRED'],
  ['BAD_REQUEST', 'MEKA_REVIEW_INVALID_INPUT'], ['INVALID_PARAMS', 'MEKA_REVIEW_INVALID_INPUT'],
  ['GIT_UNRESOLVED_CONFLICT', 'MEKA_REVIEW_GIT_CONFLICT'], ['SUBMODULE_MERGE_FIRST_REQUIRED', 'MEKA_REVIEW_GIT_SUBMODULE_MERGE_FIRST'],
  ['WORKSPACE_OCCUPIED_BY_OTHER', 'MEKA_REVIEW_WORKSPACE_OCCUPIED'], ['AGENT_SESSION_ACTIVE', 'MEKA_REVIEW_PROJECT_SESSION_ACTIVE'],
  ['CLIENT_OFFLINE', 'MEKA_REVIEW_NODE_OFFLINE'], ['NOT_CONNECTED', 'MEKA_REVIEW_NODE_OFFLINE'],
  ['LINK_NOT_OPEN', 'MEKA_REVIEW_NODE_OFFLINE'], ['PEER_OFFLINE', 'MEKA_REVIEW_NODE_OFFLINE'],
  ['INVOKE_TIMEOUT', 'MEKA_REVIEW_TIMEOUT'], ['EXECUTOR_UNAVAILABLE', 'MEKA_REVIEW_UNAVAILABLE'],
  ['MCP_APP_SOURCE_UNAVAILABLE', 'MEKA_REVIEW_UNAVAILABLE'], ['ACCESS_REVOKED', 'MEKA_REVIEW_UNAVAILABLE'],
]);

function reviewErrorCode(value: unknown): MekaReviewErrorCode | undefined {
  if (isMekaReviewErrorCode(value)) return value;
  if (typeof value !== 'string') return undefined;
  const prefixed = 'MEKA_REVIEW_' + value;
  return reviewErrorAliases.get(value) ?? (isMekaReviewErrorCode(prefixed) ? prefixed : undefined);
}

const fallbackMessages: Partial<Record<MekaReviewErrorCode, string>> = {
  MEKA_REVIEW_AUTH_REQUIRED: '请先登录并授权 Meka 提审。',
  MEKA_REVIEW_INVALID_INPUT: '提审请求无效，请检查输入。',
  MEKA_REVIEW_ACTIVE_RUN_CONFLICT: '当前仓库已有冲突的提审，请刷新后重试。',
  MEKA_REVIEW_NODE_OFFLINE: '远程设备离线，请连接后重试。',
  MEKA_REVIEW_TIMEOUT: '提审请求超时，请重试。',
  MEKA_REVIEW_UNAVAILABLE: '当前无法发起提审，请稍后重试。',
};

function throwReviewError(code: MekaReviewErrorCode, message?: unknown): never {
  const text = typeof message === 'string' ? message.trim() : '';
  // Restrict upstream diagnostics to short user-facing text without paths, credentials, or output dumps.
  const safeText = text.length <= 512 &&
    !/[\p{Cc}\p{Cf}\\/<>{}=]|\bBearer\b|\b(?:token|password|secret|api[-_ ]?key)\b\s*[:：]|\b[A-Za-z0-9_-]{32,}\b/iu.test(text) &&
    text.replaceAll('工单', 'Jira Issue').replaceAll('会话', '任务');
  throwIpcError(code, (code !== 'MEKA_REVIEW_INTERNAL' && safeText) || fallbackMessages[code] || '提审请求未完成，请稍后重试。');
}

async function throwPsbReviewError(response: Response, ctx: Parameters<MekaReviewSubmitServiceDeps['request']>[1]): Promise<never> {
  const body = mekaObject(await mekaReadJson(response, 16 * 1024).catch(() => null));
  ctx.beforeDispatch();
  const error = mekaObject(body?.error);
  const details = mekaObject(error?.details);
  const fallback = response.status === 400 ? 'MEKA_REVIEW_INVALID_INPUT'
    : response.status === 401 || response.status === 403 ? 'MEKA_REVIEW_AUTH_REQUIRED'
    : response.status === 409 ? 'MEKA_REVIEW_ACTIVE_RUN_CONFLICT'
    : response.status === 503 || response.status === 429 ? 'MEKA_REVIEW_UNAVAILABLE'
    : 'MEKA_REVIEW_INTERNAL';
  const code = reviewErrorCode(details?.code) ?? reviewErrorCode(error?.code) ?? fallback;
  throwReviewError(code, error?.message);
}

function rethrowReviewError(error: unknown, fromDeviceLink = false): never {
  if (error instanceof P4CliDiagnostic) throwReviewError(mekaReviewP4ErrorCode(error), error.message);
  const row = mekaObject(error);
  const message = typeof row?.message === 'string' ? row.message : '';
  const tagged = /^\[([A-Z_]+)\] (.*)$/u.exec(message);
  const code = reviewErrorCode(row?.code) ?? reviewErrorCode(tagged?.[1]);
  if (code) throwReviewError(code, tagged?.[2] ?? (isMekaReviewErrorCode(row?.code) ? message : undefined));
  if (row?.name === 'TimeoutError') throwReviewError('MEKA_REVIEW_TIMEOUT');
  if (row?.name === 'AbortError') throwReviewError('MEKA_REVIEW_UNAVAILABLE', '提审请求已取消。');
  if (message === 'MCP_APP_SOURCE_UNAVAILABLE' || fromDeviceLink) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
  throwReviewError('MEKA_REVIEW_INTERNAL');
}

function reviewPsbAccess(): MekaPsbModelAccessDeps {
  return {
    getAuthState, getPsbOrigin: () => resolvePsbEndpoint().origin, isOwnerTransitioning: isAppSessionBoundaryPending,
    tokens: {
      getToken: input => getConnectionTokenProvider().getToken(input),
      invalidate: input => getConnectionTokenProvider().invalidate(input),
    },
    fetch: (input, init) => globalThis.fetch(input, init),
  };
}

export function createReviewService(sharedCurrent?: () => boolean, assertCanSubmit?: () => Promise<void>) {
  const psb = reviewPsbAccess();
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
    if (!('key' in scope)) throwReviewError('MEKA_REVIEW_AUTH_REQUIRED');
    const workspaceAudience = route.startsWith('/api/auto-review/') ? scope.orgSlug + ':meka-workspace' : null;
    // PSB binds local review runs only for the existing meka-workspace audience.
    const credential = workspaceAudience
      ? await psb.tokens.getToken({ membershipId: scope.membershipId, audience: workspaceAudience })
      : await readMekaPsbModelToken(psb, scope).then(token => token.ok ? token.token : null);
    ctx.beforeDispatch();
    if (!mekaToken(credential)) throwReviewError('MEKA_REVIEW_AUTH_REQUIRED');
    if (route === '/api/auto-review/runs/batch' && assertCanSubmit) {
      await assertCanSubmit();
      ctx.beforeDispatch();
    }
    const url = new URL(route, scope.origin);
    if (url.origin !== scope.origin) throw new Error('Invalid PSB review route');
    const signal = ctx.signal;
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
      if (failure === 'redirect') throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      if (failure) return await throwPsbReviewError(response, ctx);
      const json = mekaObject(await mekaReadJson(response, 4 * 1024 * 1024));
      ctx.beforeDispatch();
      return json?.data;
    } finally { mekaCancelResponse(response); }
  };

  const host = (ctx: Parameters<MekaReviewSubmitServiceDeps['readOrigin']>[1]) => createMekaReviewWorkspaceHost(() => {
    try { ctx.beforeDispatch(); return true; } catch { return false; }
  });
  const service = createMekaReviewSubmitService({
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
      if (!session) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      const project = session.mekaProjectId ? await getMekaProjectById(session.mekaProjectId) : null;
      ctx.beforeDispatch();
      return { projectKey: project?.jiraProjectKey };
    },
    collectCandidateWorkspaces: (sessionId, ctx, scope) =>
      collectCandidateWorkspaces(host(ctx), sessionId, ctx.beforeDispatch, scope !== 'local', true, scope !== 'remote'),
    scanCandidateChanges: (sessionId, directories, ctx, options) => {
      const workspace = host(ctx);
      return scanCandidateChanges(workspace, sessionId, directories, workspace.current, ctx.beforeDispatch, async () => {
        if (!await workspace.readOrigin(sessionId)) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      }, ctx.signal, true, options);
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
          if (!submodulePath || submodulePath === '.') throwReviewError('MEKA_REVIEW_UNAVAILABLE');
        }
        ctx.beforeDispatch();
        const result = projectDiff.parse(await service.remoteProjects.projectVcsRepository(projectId, {
          action: 'diff', path: filePath, submodulePath,
        }));
        return typeof result.diff === 'string' ? { ...result, diff: result.diff }
          : { diff: result.diff.text, truncated: result.diff.truncated, binary: result.diff.binary };
      }
      if (!candidate.workspaceId) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      const workspaceId = candidate.workspaceId;
      let repositoryId = candidate.repositoryId;
      if (!repositoryId && candidate.rootCheckout) {
        const catalogue = await service.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
        if (catalogue.kind === 'catalogue') repositoryId = catalogue.repositories.find(repo => repo.kind === 'git' && repo.rootCheckout)?.id;
      }
      if (!repositoryId) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      ctx.beforeDispatch();
      const result = await service.mekaWorkspaceVcs({ action: 'readFileDiff', workspaceId, repositoryId, path: filePath });
      if (result.kind !== 'fileDiff') throwReviewError(result.kind === 'stale' ? 'MEKA_REVIEW_STALE_SNAPSHOT' : 'MEKA_REVIEW_UNAVAILABLE');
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
  service.diagnose = input => collectMekaReviewDiagnostics(input ?? {}, sharedCurrent ?? (() => true), { shared: sharedCurrent !== undefined });
  return service;
}

type ReviewService = ReturnType<typeof createReviewService>;

const hostDiagnostics: HostDiagnosticsCoreDeps = {
  runtime: 'desktop', getAppVersion: () => app.getVersion(), getLogDir, getCurrentMainLogPath,
  getMainLogHealth: () => getLogStreamHealth().main,
  listInstalledGhosts: () => getGhostManager().list(),
  getNodeDiagnostics: () => getGhostNodeRuntimeBroker().getDiagnosticsSnapshot(),
  getRuntimeStates: () => getGhostRuntimeStates(),
};

export async function collectMekaReviewDiagnostics(input: MekaReviewDiagnosticsRequest, authorized: () => boolean, options: {
  shared?: boolean; pluginSnapshot?: MekaReviewPluginSnapshot; signal?: AbortSignal;
} = {}) {
  const owner = getCurrentDbClientSnapshot();
  const account = getActiveAppSession();
  const request = options.shared ? { sessionId: input.sessionId } : input;
  const access = () => request.sessionId && owner ? readSessionCollabAccessMode(ownerScopedUserDataPath(), request.sessionId) : undefined;
  const current = () => authorized() && !isAppSessionBoundaryPending() && getCurrentDbClientSnapshot() === owner &&
    getActiveAppSession().generation === account.generation && getActiveAppSession().dataOwnerId === account.dataOwnerId &&
    (!options.shared || access() === 'free');
  const assertCurrent = () => { if (!current()) throwReviewError('MEKA_REVIEW_UNAVAILABLE'); };
  assertCurrent();
  const review = createReviewService(options.shared ? current : undefined);
  const host = createMekaReviewWorkspaceHost(current, owner);
  const psb = reviewPsbAccess();
  const psbScope = readMekaPsbModelScope(psb);
  const endpoint = resolvePsbEndpoint();
  try {
    const engine = createMekaReviewDiagnosticsService({
      hostDiagnostics: options.shared ? undefined : hostDiagnostics,
      async environment(_, signal) {
        const start = performance.now();
        const auth = getAuthState();
        const [health, token] = await Promise.allSettled([
          (async () => {
            const response = await fetch(endpoint.origin + '/api/health', { credentials: 'omit', redirect: 'manual', signal, cache: 'no-store' });
            try {
              const version = response.ok ? mekaObject(await mekaReadJson(response, 4096))?.version : undefined;
              return { reachable: response.ok, statusCode: response.status, version };
            } finally { mekaCancelResponse(response); }
          })(),
          'key' in psbScope ? readMekaPsbModelToken(psb, psbScope) : undefined,
        ]);
        assertCurrent();
        return { appVersion: app.getVersion(), platform: process.platform, runtime: 'desktop', loggedIn: auth.isAuthenticated,
          email: auth.user?.email, authorized: options.shared ? true : undefined, collabAccessMode: access(),
          oidcReady: token.status === 'fulfilled' && token.value?.ok === true,
          psb: { host: endpoint.host, env: endpoint.testHost ? 'test' : 'production', latencyMs: Math.round(performance.now() - start),
            ...(health.status === 'fulfilled' ? health.value : { reachable: false }) } };
      },
      async sessionAndRepos(_, signal) {
        const sessionId = request.sessionId;
        if (!sessionId) return { eligible: false, reasonCode: 'NO_SESSION' };
        let eligible: boolean | undefined;
        let canStartReview: boolean | undefined;
        // Report either probe if it settles during the fast snapshot.
        void host.readOrigin(sessionId).then(origin => { eligible = Boolean(origin); }, () => undefined);
        void review.availability({ sessionId }).then(result => { canStartReview = result.available; });
        const snapshot = () => ({ sessionId, eligible, canStartReview, collabAccessMode: access() });
        try {
          const result = await review.listCandidatesForDiagnostics({ sessionId, jiraKey: request.jiraKey ?? undefined }, signal);
          signal.throwIfAborted();
          assertCurrent();
          const data = { session: { ...snapshot(), eligible: true }, candidates: result.candidates, warnings: result.warnings };
          return result.warnings?.length || result.candidates.some(candidate => candidate.scanError) ? { status: 'partial', data } : data;
        } catch (error) {
          signal.throwIfAborted();
          assertCurrent();
          const data = { session: snapshot(), candidates: [] };
          return eligible === false ? data : { status: 'partial', data, error: error instanceof Error ? error.message : undefined };
        }
      },
      p4Cli: options.shared ? undefined : async (_, signal) => {
        try {
          const profile = await host.cli();
          if (!profile) return { found: false };
          const session = request.sessionId ? await host.readOrigin(request.sessionId) : null;
          const workspace = session?.remoteHostId ? null : session?.workingDir;
          const executable = await trustedExecutable(profile, workspace ?? host.journalDirectory);
          const settings = workspace ? await readP4ClientEnvironment(profile.env, workspace) : profile.env;
          signal.throwIfAborted();
          assertCurrent();
          const version = await new Promise<string>((resolve, reject) => {
            execFile(executable, ['-V'], { cwd: path.dirname(executable), env: profile.env, signal, windowsHide: true, maxBuffer: 8192 },
              (error, output) => error ? reject(new Error('P4 version probe failed')) : resolve(output.match(/Rev\. [^\r\n]+/u)?.[0] ?? 'unknown'));
          });
          return { found: true, executable, version, configured: Boolean(settings.P4PORT && settings.P4CLIENT),
            P4PORT: settings.P4PORT, P4CLIENT: settings.P4CLIENT, P4USER: settings.P4USER, P4IGNORE: settings.P4IGNORE };
        } catch (error) {
          if (error instanceof P4CliDiagnostic) return { status: 'partial', data: { found: error.code !== 'P4_CLI_NOT_FOUND', errorCode: error.code }, error: error.message };
          throw error;
        }
      },
      pluginRuntime: options.shared ? undefined : async (_, signal) => {
        const snapshotSignal = AbortSignal.any([signal, AbortSignal.timeout(1_450)]);
        const [runtime, snapshot] = await Promise.all([readPluginRuntimeDiagnostics(hostDiagnostics),
          options.pluginSnapshot ?? requestMekaWorkspaceDiagnosticsSnapshot(current, snapshotSignal)]);
        const plugins = runtime.plugins.filter(plugin => isMekaWorkspaceGhostId(plugin.id));
        assertCurrent();
        return { ...runtime, plugins, duplicateInstall: plugins.length > 1, installed: plugins.length > 0,
          snapshot: snapshot ? { ...snapshot, ready: true, polling: snapshot.polling?.active, lastPollAt: snapshot.polling?.lastTickAt,
            lastError: snapshot.polling?.lastError, consecutiveFailures: snapshot.polling?.consecutiveFailures,
            events: snapshot.recentEvents?.map(event => ({ ...event, action: event.kind })),
            ownedRuns: snapshot.activeRuns?.map(run => ({ ...run, journalStep: run.localJournalStage })),
          } : { ready: false } };
      },
      async psbRuns(_, signal) {
        if (!request.sessionId && !request.runId && !request.jiraKey) return null;
        if (!('key' in psbScope)) return { authenticated: false };
        const token = await readMekaPsbModelToken(psb, psbScope);
        if (!token.ok || !mekaToken(token.token)) return { authenticated: false };
        const credential = token.token;
        async function read(route: string) {
          signal.throwIfAborted();
          assertCurrent();
          const url = new URL(route, endpoint.origin);
          const response = await requestMekaBearerJson(psb.fetch, url, 'GET', credential, signal);
          try {
            if (mekaBearerHttpFailure(response, url)) throw new Error('PSB review diagnostics HTTP ' + response.status);
            return mekaObject(mekaObject(await mekaReadJson(response, 512 * 1024))?.data);
          } finally { mekaCancelResponse(response); }
        }
        const detail = async (runId: string) => {
          const data = await read('/api/auto-review/runs/' + encodeURIComponent(runId));
          const run = mekaObject(data?.run);
          return run ? { ...run, auditEvents: Array.isArray(data?.history) ? data.history.slice(-10) : [] } : null;
        };
        if (request.runId) return { reachable: true, authenticated: true, runs: [await detail(request.runId)].filter(Boolean) };
        const query = new URLSearchParams({ limit: '3' });
        if (request.sessionId) query.set('sessionId', request.sessionId);
        if (request.jiraKey) query.set('jiraKey', request.jiraKey);
        const data = await read('/api/auto-review/runs?' + query);
        const runs = Array.isArray(data?.items) ? data.items.slice(0, 3) : [];
        return { reachable: true, authenticated: true, runs: options.shared ? runs : await Promise.all(runs.map(async run =>
          typeof run?.id === 'string' ? await detail(run.id).catch(() => run) : run)) };
      },
    });
    const report = await engine.collect(request, { scope: options.shared ? 'shared_guest' : 'local', signal: options.signal });
    assertCurrent();
    return report;
  } finally { review.dispose(); }
}
const operation = <T>(schema: z.ZodType<T>, invoke: (service: ReviewService, input: T) => Promise<unknown>) => ({
  parse(raw: unknown): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throwReviewError('MEKA_REVIEW_INVALID_INPUT');
    return parsed.data;
  },
  call(service: ReviewService, raw: unknown) { return invoke(service, this.parse(raw)); },
});
const operations = {
  availability: operation(availability, (service, input) => service.availability(input)),
  'search-jira': operation(search, (service, input) => service.searchJira(input)),
  'list-reviewers': operation(reviewers, (service, input) => service.listReviewers(input)),
  'list-candidates': operation(candidates, (service, input) => service.listCandidates(input)),
  'scan-repo': operation(scanRepo, (service, input) => service.scanRepo(input)),
  'read-file-diff': operation(diff, (service, input) => service.readFileDiff(input)),
  'analyze-scope': operation(analyze, (service, input) => service.analyzeScope(input)),
  cancel: operation(cancel, (service, input) => service.cancel(input)),
  'submit-batch': operation(batch, (service, input) => service.submitBatch(input)),
  diagnose: operation(diagnostics, async (service, input) => {
    if (!service.diagnose) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
    return service.diagnose(input);
  }),
} satisfies Record<MekaReviewProxyAction, { call(service: ReviewService, raw: unknown): Promise<unknown> }>;

async function observeReviewCall<T>(source: 'ipc' | 'shared-proxy', action: string, sessionId: unknown, call: () => Promise<T>) {
  const start = performance.now();
  const record = (ok: boolean, errorCode?: string, message?: string, timedOut = false) => recordMekaReviewEvent({
    ts: new Date().toISOString(), source, action, durationMs: Math.round(performance.now() - start), ok, errorCode, message, timedOut,
    sessionId: typeof sessionId === 'string' ? sessionId : undefined,
  });
  try {
    const result = await call();
    const status = mekaObject(result);
    const timedOut = status?.timedOut === true;
    const errorCode = typeof status?.errorCode === 'string' ? status.errorCode : undefined;
    record(status?.ok !== false && status?.available !== false && !timedOut, errorCode, undefined, timedOut);
    return result;
  } catch (error) {
    const row = mekaObject(error);
    const code = reviewErrorCode(row?.code);
    record(false, code ?? 'MEKA_REVIEW_INTERNAL', code && typeof row?.message === 'string' ? row.message : undefined,
      code === 'MEKA_REVIEW_TIMEOUT' || row?.name === 'TimeoutError');
    throw error;
  }
}

async function guestDiagnostics(deviceId: string) {
  const start = performance.now();
  const peer = getPeerControlState(deviceId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const logTail = await Promise.race([
      readHostMainLogTail(hostDiagnostics, { scope: 'device-link:ipc-diagnostics', lines: 18 }).catch(() => null),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1_500); }),
    ]);
    const diagnosticLines = logTail?.ok ? logTail.entries.map(entry => redactMekaReviewDiagnosticText(entry.msg, undefined, 256)) : [];
    return { durationMs: Math.round(performance.now() - start), data: {
      appVersion: app.getVersion(), platform: process.platform, deviceLinkStatus: getDeviceLinkStatus(),
      online: peer.online, available: peer.available, disabled: peer.disabled, diagnosticLines,
    } };
  } finally { clearTimeout(timer); }
}

function addGuestDiagnostics(local: Awaited<ReturnType<typeof guestDiagnostics>>, report: MekaReviewDiagnosticsReport, errorCode?: MekaReviewErrorCode) {
  const guestLocal = { ...local, status: errorCode ? 'partial' as const : 'ok' as const,
    data: { ...local.data, connected: !errorCode, errorCode } };
  const result = { ...report, timedOut: report.timedOut || errorCode === 'MEKA_REVIEW_TIMEOUT', sections: { ...report.sections, guestLocal } };
  return { ...result, markdown: renderMekaReviewDiagnosticsMarkdown(result) };
}

export async function invokeMekaReviewService(service: ReviewService, action: MekaReviewProxyAction, input: unknown) {
  const sessionId = mekaReviewActionSessionId(action, mekaObject(input) ?? {});
  return observeReviewCall('shared-proxy', action, sessionId, async () => {
    try { return await operations[action].call(service, input); }
    catch (error) { rethrowReviewError(error); }
  });
}

export function registerMekaReviewSubmitIpc(): void {
  setMekaReviewDiagnosticsCollector(collectMekaReviewDiagnostics);
  setSharedMekaReviewServicePorts({
    create: async (current, assertCanSubmit) => createReviewService(current, assertCanSubmit),
    invoke: invokeMekaReviewService,
  });
  const services = new WeakMap<WebContents, ReviewService>();
  const pending = new WeakMap<WebContents, Map<string, AbortController>>();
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
  async function proxy(event: IpcMainInvokeEvent, deviceId: string, action: MekaReviewProxyAction, input: Record<string, unknown>) {
    if (parseSharedTaskPeer(deviceId)?.role !== 'host' || !getAppCapabilities().canUseDeviceLink)
      throwReviewError('MEKA_REVIEW_INVALID_INPUT');
    const owner = getCurrentDbClientSnapshot();
    const epoch = getRemoteLinkCloseEpoch(deviceId);
    const assertCurrent = () => {
      if (!owner || getCurrentDbClientSnapshot() !== owner || event.sender.isDestroyed() || getRemoteLinkCloseEpoch(deviceId) !== epoch)
        throwReviewError('MEKA_REVIEW_UNAVAILABLE');
    };
    const send = async (remoteAction: MekaReviewProxyAction, sessionId: string, args: Record<string, unknown>, signal: AbortSignal) => {
      const assertDispatch = () => { signal.throwIfAborted(); assertCurrent(); };
      assertDispatch();
      const result = await remoteInvoke(deviceId, MCP_APPS_INVOKE, [sessionId, { op: SHARED_MEKA_REVIEW_PROXY_OP, action: remoteAction, input: args }],
        { preSend: assertDispatch, beforeDispatch: assertDispatch, noResultCache: true });
      assertDispatch();
      if (!result.ok) rethrowReviewError(result.error, true);
      return result.result;
    };
    const key = typeof input.requestId === 'string' ? JSON.stringify([deviceId, input.requestId]) : undefined;
    let requests = pending.get(event.sender);
    if (action === 'cancel') {
      const previous = key && requests?.get(key);
      if (!previous) return { cancelled: false };
      assertCurrent();
      previous.abort();
      return { cancelled: true };
    }
    const sessionId = mekaReviewActionSessionId(action, input);
    if (typeof sessionId !== 'string') throwReviewError('MEKA_REVIEW_INVALID_INPUT', '共享提审需要指定任务。');
    if (action === 'diagnose') {
      assertCurrent();
      const signal = AbortSignal.timeout(14_000);
      const local = guestDiagnostics(deviceId);
      const collect = async () => {
        const report = await send('diagnose', sessionId, { sessionId }, signal) as MekaReviewDiagnosticsReport;
        if (report?.schemaVersion !== 1 || report.scope !== 'shared_guest') throwReviewError('MEKA_REVIEW_UNAVAILABLE');
        return report;
      };
      let errorCode: MekaReviewErrorCode | undefined;
      const report = await observeReviewCall('shared-proxy', 'diagnose', sessionId, async () => {
        let onAbort!: () => void;
        const aborted = new Promise<never>((_, reject) => {
          onAbort = () => reject(signal.reason);
          signal.addEventListener('abort', onAbort, { once: true });
        });
        try { return await Promise.race([collect(), aborted]); }
        finally { signal.removeEventListener('abort', onAbort); }
      }).catch(async error => {
        assertCurrent();
        errorCode = signal.aborted ? 'MEKA_REVIEW_TIMEOUT' : reviewErrorCode(mekaObject(error)?.code) ?? 'MEKA_REVIEW_UNAVAILABLE';
        return createMekaReviewDiagnosticsService({}).collect({}, { scope: 'shared_guest' });
      });
      const result = addGuestDiagnostics(await local, report, errorCode);
      assertCurrent();
      return result;
    }
    const controller = new AbortController();
    if (key) {
      if (!requests) { requests = new Map(); pending.set(event.sender, requests); }
      if (requests.has(key)) throwReviewError('MEKA_REVIEW_INVALID_INPUT', '该提审请求已在执行。');
      requests.set(key, controller);
    }
    const requestId = randomUUID();
    const onDestroyed = () => controller.abort();
    event.sender.once('destroyed', onDestroyed);
    try {
      const args = action === 'availability' ? input : { ...input, requestId };
      return await runMekaReviewRequest(action, controller, controller.signal, () => send(action, sessionId, args, controller.signal),
        action === 'scan-repo' && input.mode === 'reconcile' ? 'reconcile' : undefined);
    } catch (error) {
      if (controller.signal.aborted && action !== 'availability') {
        const cancellation = new AbortController();
        void runMekaReviewRequest('cancel', cancellation, cancellation.signal, () => send('cancel', sessionId,
          { requestId }, cancellation.signal)).catch(() => {});
        if (action === 'analyze-scope' && controller.signal.reason?.name === 'AbortError') {
          return { ok: false, cancelled: true, errorCode: 'ABORTED', repos: [] };
        }
      }
      throw error;
    } finally {
      if (key) requests?.delete(key);
      event.sender.removeListener('destroyed', onDestroyed);
    }
  }

  for (const action of [...mekaReviewActions, 'diagnose'] as const) {
    ipcMain.handle('meka-review-submit:' + action, async (event, raw: unknown) => {
      assertTrustedAppRendererEvent(event);
      const value = raw === undefined && (action === 'list-reviewers' || action === 'diagnose') ? {} : raw;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throwReviewError('MEKA_REVIEW_INVALID_INPUT');
      const { deviceId, ...body } = value as Record<string, unknown>;
      if (deviceId != null && (typeof deviceId !== 'string' || deviceId.length > 512))
        throwReviewError('MEKA_REVIEW_INVALID_INPUT');
      const input = operations[action].parse(body);
      return observeReviewCall('ipc', action, mekaReviewActionSessionId(action, input), async () => {
        try {
          if (typeof deviceId === 'string') {
            if (action === 'diagnose') return await proxy(event, deviceId, action, input);
            return await observeReviewCall('shared-proxy', action, mekaReviewActionSessionId(action, input),
              () => proxy(event, deviceId, action, input));
          }
          if (action === 'diagnose') return await collectMekaReviewDiagnostics(input, () => !event.sender.isDestroyed());
          return await operations[action].call(service(event), input);
        } catch (error) {
          if (action === 'availability') return { available: false };
          rethrowReviewError(error);
        }
      });
    });
  }
  ipcMain.handle('meka-review-submit:save-diagnostics', async (event, raw: unknown) => {
    assertTrustedAppRendererEvent(event);
    const parsed = saveDiagnostics.safeParse(raw);
    if (!parsed.success || Buffer.byteLength(parsed.data.content) > 1_000_000) throwReviewError('MEKA_REVIEW_INVALID_INPUT');
    return observeReviewCall('ipc', 'save-diagnostics', undefined, async () => {
      const { format, content, suggestedFileName } = parsed.data;
      const extension = format === 'markdown' ? 'md' : 'json';
      const safeName = suggestedFileName && /^[\p{L}\p{N}_ -]+(?:\.(?:md|json))?$/iu.test(suggestedFileName)
        ? suggestedFileName.replace(/\.(?:md|json)$/iu, '') : 'meka-review-diagnostics';
      const options = { defaultPath: safeName + '.' + extension, filters: [{ name: format === 'markdown' ? 'Markdown' : 'JSON', extensions: [extension] }] };
      const parent = BrowserWindow.fromWebContents(event.sender);
      const account = getActiveAppSession();
      try {
        const picked = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
        if (picked.canceled || !picked.filePath) return { saved: false, cancelled: true };
        assertTrustedAppRendererEvent(event);
        if (isAppSessionBoundaryPending() || account.generation !== getActiveAppSession().generation || !path.isAbsolute(picked.filePath) ||
            path.extname(picked.filePath).toLowerCase() !== '.' + extension) throwReviewError('MEKA_REVIEW_INVALID_INPUT');
        await writeFile(picked.filePath, content, 'utf8');
        return { saved: true };
      } catch (error) { rethrowReviewError(error); }
    });
  });
}
