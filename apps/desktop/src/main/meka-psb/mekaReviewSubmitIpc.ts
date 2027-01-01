import { SubmitError, readStructuredSubmitError, redactSubmitCredentials, serializeSubmitErrorMessage, submitErrorMessage, toStructuredSubmitError, type SubmitIpcFailure, type StructuredSubmitError } from '../../shared/meka-submit-error.js';
import { setMekaSubmitRuntimePorts } from '../mcp-integrations/meka-runtime-mcp.js';
import type { MekaGitInstance, MekaReviewIdentity, MekaVcsMcpPorts } from '../mcp-integrations/mekaVcsMcpCore.js';
import { createMekaReviewConfirmationStore, targetScopeHash } from '../mcp-integrations/mekaReviewConfirmationStore.js';
import { lookupMekaReviewStatus } from './mekaReviewStatusCore.js';
import type { MekaReviewCandidateRepo, MekaReviewTarget } from '../../shared/meka-review-submit.js';
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseSharedTaskPeer, resolveRemoteInvokeTimeoutMs } from '@cindy/device-link';
import { eq } from 'drizzle-orm';
import { dbToMakerEngineKind } from '../../shared/agentKindConversion.js';
import { z } from 'zod';
import { createIpcError, isIpcError, isMekaReviewErrorCode, type MekaReviewErrorCode } from '../../shared/ipc-errors.js';
import { installedGhostStoragePart, isMekaWorkspaceGhostId, resolveInstalledGhost } from '../../shared/pluginIdentity.js';
import { MCP_APPS_INVOKE } from '../../shared/mcpApps.js';
import { renderMekaReviewDiagnosticsMarkdown, type MekaAutoReviewDiagnosticStatus, type MekaReviewConnectivityHealth, type MekaReviewDiagnosticsRequest, type MekaReviewDiagnosticsReport } from '../../shared/meka-review-diagnostics.js';
import { createMekaReviewOwnerApprovalError, isMekaReviewOwnerApprovalErrorCode, maxSelectedFilesForTarget,
  MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH } from '../../shared/meka-review-submit.js';
import { getAppCapabilities } from '../appCapabilities.js';
import { getAuthState } from '../authManager.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending, onAppSessionInvalidated, ownerScopedUserDataPath } from '../appSessionState.js';
import {
  beginMekaReviewMergePreview, submitPendingMekaReviewAction, createMekaReviewWorkspaceHost, getConnectionTokenProvider, getGhostManager, getGhostNodeRuntimeBroker, getGhostPipeDispatcher, getGhostRuntimeStates,
  ensureMekaDevPluginsReady, getMekaReviewFileDiffTarget, respondPendingMekaJiraContext,
  isGhostAvailableForActiveSession, notifyMekaWorkspaceReviewSubmitted, requestMekaWorkspaceDiagnosticsSnapshot,
  listMekaGitlabCredentialHosts, resolveMekaGitlabToken, setMekaReviewDiagnosticsCollector,
  hasDesktopMekaReviewWindow, pickDesktopMekaReviewInfo, requestDesktopMekaReviewActionConfirm,
} from '../cindy-brain/index.js';
import { getDeviceLinkStatus, getPeerControlState, getRemoteLinkCloseEpoch, remoteInvoke } from '../device-link/index.js';
import { getDeepLinkMainWindow } from '../deepLink.js';
import { glabCliTokenSource } from '../git-context/glabCliTokenSource.js';
import { readHostMainLogTail, readPluginRuntimeDiagnostics, type HostDiagnosticsCoreDeps } from '../diagnostics/hostDiagnosticsCore.js';
import { readSessionCollabAccessMode } from '../discussion/discussionIpc.js';
import { createLogger, getCurrentMainLogPath, getLogDir, getLogStreamHealth } from '../logger.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { mekaReviewActions, mekaReviewActionSessionId, SHARED_MEKA_REVIEW_LOG_APPROVAL_TIMEOUT_MS, SHARED_MEKA_REVIEW_PROXY_OP,
  SHARED_MEKA_REVIEW_UNSHELVE_TIMEOUT_MS, setSharedMekaReviewServicePorts, type MekaReviewAction, type SharedMekaReviewContext,
  type SharedMekaReviewProxyAction } from '../mcp-apps/sharedMekaReview.js';
import { getMekaP4SettingsService, getMekaRouterService } from '../meka-settings/ipc.js';
import { collectCandidateWorkspaces, invalidateMekaP4SubmittedReview, publishNativeP4Review, readCandidateP4FileDiff,
  readMekaP4SwarmReviewState, scanCandidateChanges, unshelveNativeP4Review } from '../cindy-brain/mekaP4HostRoute.js';
import { mekaReviewP4ErrorCode, type MekaReviewPluginSnapshot } from '../cindy-brain/mekaP4Slot.js';
import { P4CliDiagnostic } from '../meka-p4-host/p4CliDiscovery.js';
import { createP4AtomicRunner, trustedExecutable } from '../meka-p4-host/p4AtomicRunner.js';
import { abortAllActiveP4Processes } from '../meka-p4-host/p4ProcessControl.js';
import { bindWorkspace, containsPath, pathKey, workspaceDirectory } from '../meka-p4-host/p4WorkspaceFiles.js';
import { relativeFile } from '../meka-p4-host/p4Guards.js';
import { mapWithConcurrency } from '../git-review/cappedDiff.js';
import { regenerateTitleMaterial } from '../localDb/latestMessageText.js';
import { getMekaProjectById } from '../localDb/ipc/mekaProjects.js';
import { normalizePluginTaskAgentDeviceId, readPluginTaskConfig } from '../cindy-brain/pluginTaskPrefsStore.js';
import { sessions } from '../localDb/schema.js';
import { getDesktopSelectableCatalog } from '../maker-host/createDesktopProviderService.js';
import { getSessionProvider, hasSessionProvider } from '../maker-host/session-provider-store.js';
import { getMakerIfReady } from '../maker-host/index.js';
import { remoteTunnelExec } from '../maker-host/remote-tunnel-dispatch.js';
import { resolveGhostFsSessionSnapshot } from '../maker-ipc/ghostFsSessionSnapshot.js';
import { requestHostInteraction } from '../maker-ipc/interactionRouter.js';
import { toolAutoReviewAction } from '@cindy/maker-core';
import { isGhostDisabledForWorkdir } from '../cindy-brain/ghostWorkdirPrefs.js';
import { isPsbSessionHeaderTransport } from '../../shared/psb-remote-workspace.js';
import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { getPsbRemoteService } from '../remote-workspace/index.js';
import { PSB_REVIEW_CONNECTION_PLUGIN_SLUG } from '../remote-workspace/psbAuth.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import { pluginEventSourceStatus } from '../scheduler-host/webhook/pluginEvents.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import {
  createMekaTraceId, mekaBearerHttpFailure, mekaCancelResponse, mekaObject, mekaReadJson,
  readMekaPsbModelScope, readMekaPsbModelToken, requestMekaPsbWithRefresh, type MekaPsbModelAccessDeps,
} from './mekaPsbModelAccess.js';
import { fetchMekaReviewFileDiff, fetchMekaReviewMergePreview, mergeFilePathSchema, mergeRunIdSchema, submitMekaReviewAction } from './mekaPsbMergePreview.js';
import { subscribeMekaAutoReviewStatus, toMekaAutoReviewPanelReadinessUpdate } from './mekaAutoReviewRuntime.js';
import { createMekaReviewSubmitService, readPsbReviewResponse, runMekaReviewRequest, type MekaReviewSubmitServiceDeps } from './mekaReviewSubmitService.js';
import { createMcprReviewProvider } from './mcprReviewProvider.js';
import { createMekaReviewDiagnosticsService, mekaDiagnosticPluginId } from './mekaReviewDiagnosticsService.js';
import { createDesktopMekaReviewOwnerApprovalGate, type MekaReviewOwnerApprovalGate } from './mekaReviewOwnerApproval.js';
import { observeMekaPsbRequest, recordMekaReviewEvent, redactMekaReviewDiagnosticText } from './mekaReviewEventRing.js';
import { sharedSubmitError, cancelledReviewMessage, fallbackMessages, readPsbReviewError, readPsbReviewFailure, safePsbCode, safeReviewText } from './mekaReviewErrorText.js';
import { mekaReviewActionResponseSchema } from '../cindy-brain/mekaReviewActionConfirmBridge.js';
import { listMekaReviewScopeTranscripts, withMekaReviewScopeTranscriptAccess } from './mekaReviewScopeTranscriptStore.js';
import { cleanReviewScopeDetail, createMekaReviewScopeModelRouter, type MekaReviewScopeModelChoice } from './mekaReviewScopeAgent.js';
import { findMekaAutoReviewWorkspaceBinding } from './mekaAutoReviewWorkspaceBinding.js';
import {
  executeIsolatedRemoteP4,
  executeRemoteP4,
  executeWorkspaceGit,
  formatRemoteGitSyncResult,
  isAllowedGitPullArgs,
} from './mekaRemoteVcsExec.js';
import { execFailure, executeMekaCommand, redactToolOutput, requireWritableReviewWorkspace, type WorkspaceExec } from './mekaExecRuntimePort.js';
import { executeMekaUnity, type UnityInstallation } from './mekaUnityRuntimePort.js';

function readReviewPluginModel(): MekaReviewScopeModelChoice {
  const manager = getGhostManager();
  const states = getGhostRuntimeStates();
  const instances = manager.list().filter(ghost => isMekaWorkspaceGhostId(ghost.manifest.id)).map(ghost => {
    const instanceId = installedGhostStoragePart(ghost);
    const runtime = states[instanceId];
    const priority = Number(pluginEventSourceStatus(instanceId).state === 'listening') * 4 +
      Number(runtime === 'running' || runtime === 'starting') * 2 + Number(ghost.manifest.id === 'meka-workspace');
    return { ghost, instanceId, priority };
  });
  const selected = instances.toSorted((a, b) => b.priority - a.priority).find(({ ghost, instanceId }) =>
    ghost.enabled && ghost.approval.state === 'approved' && isGhostAvailableForActiveSession(instanceId) &&
    manager.readApprovedInstallReceipt(instanceId, ghost.approval.revision)?.enabled);
  if (!selected) return instances.length ? 'unavailable' : 'unconfigured';
  const config = readPluginTaskConfig(selected.instanceId, { allowMigrate: false });
  const providerId = config.providerId?.trim();
  const model = config.model?.trim();
  if (!providerId || !model) return 'unconfigured';
  const agentKind = config.agentKind && dbToMakerEngineKind(config.agentKind);
  if (normalizePluginTaskAgentDeviceId(config.agentDeviceId)) return 'remote-device';
  if (agentKind === 'acp') return 'local-acp-unsupported';
  return { providerId, model, agentKind };
}

async function readReviewSessionModel(owner: ReturnType<typeof getCurrentDbClientSnapshot>, sessionId: string): Promise<MekaReviewScopeModelChoice> {
  if (!owner) return 'unavailable';
  const [row] = await owner.client.drizzle.select({ providerId: sessions.providerId, model: sessions.model,
    agentKind: sessions.agentKind, agentDeviceId: sessions.agentDeviceId, remoteHostId: sessions.remoteHostId })
    .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  const model = row?.model?.trim();
  if (!row || !model) return 'unconfigured';
  const agentKind = dbToMakerEngineKind(row.agentKind);
  if (normalizePluginTaskAgentDeviceId(row.agentDeviceId)) return 'remote-device';
  if (row.remoteHostId) return 'unsupported';
  if (agentKind === 'acp') return 'local-acp-unsupported';
  const selected = (hasSessionProvider(sessionId) ? getSessionProvider(sessionId) : row.providerId)?.trim();
  if (selected) return { providerId: selected, model, agentKind };
  const providers = getDesktopSelectableCatalog().providers.filter(provider =>
    provider.models[agentKind]?.some(entry => entry.id === model));
  const inferred = providers.length === 1 ? providers[0] : undefined;
  return inferred ? { providerId: inferred.id, model, agentKind } : 'unavailable';
}

const id = z.string().min(1).max(200).regex(/^[^\s\p{Cc}]+$/u);
const key = z.string().min(1).max(512).regex(/^[^\p{Cc}]+$/u);
const log = createLogger('meka-review-submit');
const blankAsUndefined = (value: unknown) => typeof value === 'string' && !value.trim() ? undefined : value;
const optionalString = <T extends z.ZodType>(schema: T) => z.preprocess(blankAsUndefined, schema.optional());
const nullishString = <T extends z.ZodType>(schema: T) => z.preprocess(blankAsUndefined, schema.nullish());
const optionalSessionId = nullishString(id);
const filePath = z.string().min(1).max(4096).refine(value => !/^[A-Za-z]:|[\\\p{Cc}]/u.test(value) &&
  value.split('/').every(part => part && part !== '.' && part !== '..'));
const repository = {
  targetType: z.enum(['local_p4', 'psb_remote_p4', 'psb_remote_git', 'mcpr_remote_git']), repoKey: key, targetKey: z.string().min(1).max(4096).regex(/^[^\p{Cc}]+$/u),
  workspaceId: optionalSessionId, repositoryId: nullishString(key), remoteProjectId: nullishString(id),
};
const sourceKind = z.enum(['main_session', 'orca_worker', 'account_remote_workspace', 'account_remote_project']);
const jiraProject = z.string().max(48).regex(/^[A-Za-z][A-Za-z0-9_]*$/u);
const availability = z.strictObject({ sessionId: id });
const requestId = optionalString(id);
const remoteProjectId = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/u);
const extraRemoteProjectIds = z.preprocess(value => Array.isArray(value) && value.length <= 32
  ? value.filter(item => blankAsUndefined(item) !== undefined || typeof item !== 'string') : value, z.array(remoteProjectId).max(32).optional());
const search = z.strictObject({ query: optionalString(z.string().max(512)), projectKey: optionalString(jiraProject), requestId, sessionId: optionalSessionId });
const reviewers = z.strictObject({ sessionId: optionalSessionId, requestId, purpose: optionalString(z.literal('local_check_assignee')) });
const candidates = z.strictObject({ sessionId: id, jiraKey: optionalString(key), refreshRemoteVcs: z.boolean().optional(), requestId,
  scope: optionalString(z.enum(['all', 'local', 'remote'])), extraRemoteProjectIds, filterRemoteProjectId: optionalString(remoteProjectId) });
const ownerApprovalRequested = z.boolean().optional();
const addableRepos = z.strictObject({ sessionId: id, jiraKey: optionalString(key), requestId, extraRemoteProjectIds, ownerApprovalRequested });
const addRepo = addableRepos.extend({ remoteProjectId });
const approvalDecision = z.strictObject({ approvalId: z.uuid(), approved: z.boolean() });
const unshelve = z.strictObject({ sessionId: id, runId: mergeRunIdSchema, expectedRevision: z.int().positive().optional(),
  clNumber: z.int().positive(), repoKey: optionalString(repository.repoKey),
  targetKey: optionalString(repository.targetKey), requestId, ownerApprovalRequested,
});
const canonicalDir = nullishString(z.string().max(4096));
const scanRepo = z.strictObject({ ...repository, sessionId: id, canonicalDir, requestId,
  mode: optionalString(z.enum(['default', 'reconcile'])) });
const diff = z.strictObject({ ...repository, sessionId: id, filePath, canonicalDir, requestId });
const lockedRepos = z.preprocess(blankAsUndefined, z.array(z.strictObject({
  targetKey: repository.targetKey.refine(value => Boolean(value.trim())),
  selectedPaths: z.array(filePath.refine(value => Boolean(value.trim()))).max(512),
  preserveText: z.boolean().optional(),
})).max(256).refine(rows => new Set(rows.map(row => row.targetKey)).size === rows.length).optional());
const analyze = z.strictObject({ requestId, sessionId: id, lockedRepos, priorAuthorizedPaths: z.array(filePath).max(4096).optional(),
  analysisHint: optionalString(z.string().max(MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH).trim()), jira: z.object({
  key, summary: nullishString(z.string().max(4096)).transform(value => value ?? ''),
  status: nullishString(z.string().max(512)).transform(value => value ?? ''), issueType: nullishString(z.string().max(512)),
  description: nullishString(z.string().max(65_536)),
}), candidates: z.array(z.object(repository)).max(256), extraRemoteProjectIds })
  .transform(({ lockedRepos, ...input }) => lockedRepos?.length ? { ...input, lockedRepos } : input);
const analyzeErrorCode = z.enum(['NO_MODEL', 'TIMEOUT', 'PARSE_ERROR', 'ABORTED', 'FAILED']);
const cancel = z.strictObject({ requestId: id });
const diagnostics = z.strictObject({ sessionId: optionalSessionId, runId: nullishString(z.string().max(128).regex(/^[A-Za-z0-9_:-]+$/u)),
  jiraKey: nullishString(z.string().max(80).regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/iu)),
  includeLogs: z.boolean().optional(), ownerApprovalRequested: z.boolean().optional(), requestId });
const reviewRequestSession = new AsyncLocalStorage<string | undefined>();
const saveDiagnostics = z.strictObject({ format: z.enum(['markdown', 'json']),
  content: z.string().min(1).max(1_000_000).refine(value => Buffer.byteLength(value) <= 1_000_000),
  suggestedFileName: optionalString(z.string().max(160)) });
const batch = z.strictObject({
  originSessionId: id, jiraKey: key, jiraTitle: optionalString(z.string().max(1000)), submitSummary: optionalString(z.string().max(1000)), requestId,
  reviewers: z.array(z.string().max(254)).max(20).optional(), autoMerge: z.boolean().optional(),
  extraRemoteProjectIds, ownerApprovalRequested, revertP4AfterShelve: z.boolean().optional(),
  items: z.array(z.strictObject({ ...repository, sessionId: id, sourceKind, displayName: optionalString(key),
    rootCheckout: z.boolean().optional(), selectedPaths: z.array(filePath).min(1).max(maxSelectedFilesForTarget('local_p4')),
    submitSummary: optionalString(z.string().max(200).transform(summary => summary.replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim())),
    description: optionalString(z.string().max(4000).transform(value => cleanReviewScopeDetail(value, 4000))),
    allowReopenFromChangelists: z.array(z.number().int().positive()).max(4096).optional(),
    submissionMode: optionalString(z.enum(['create', 'update'])), updateRunId: optionalString(id),
    expectedRevision: z.number().int().nonnegative().optional(),
    localCheckAssignee: z.strictObject({
      email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
      name: optionalString(z.string().max(512).transform(value => value.replace(/\p{Cc}/gu, '').trim() || undefined)),
    }).nullish(),
  }).refine(item => item.selectedPaths.length <= maxSelectedFilesForTarget(item.targetType), { path: ['selectedPaths'] })
    .refine(item => item.submissionMode !== 'update' || item.updateRunId !== undefined, { path: ['updateRunId'] })
    .transform(({ updateRunId, expectedRevision, ...item }) => item.submissionMode === 'update'
      ? { ...item, updateRunId, expectedRevision } : item)).min(1).max(32),
});
const diffEnvelope = z.object({ diff: z.unknown() }).loose();
const diffPayload = z.object({ text: z.unknown() }).loose();
const diffFlags = z.object({ truncated: z.boolean().nullish(), binary: z.boolean().nullish() });
const repositoryCatalogue = z.object({ repositories: z.array(z.unknown()) });
const projectRepository = z.object({ id: key, relPath: z.union([z.literal('.'), filePath]) });
const workspaceRepository = z.object({ id: key, kind: z.string(), rootCheckout: z.boolean().nullish() });
const diagnosticRun = z.object({ id: key }).loose();
const diagnosticRunList = z.object({ items: z.array(z.unknown()).nullish() });
const diagnosticRunDetail = z.object({ run: z.unknown(), history: z.unknown() });

function readRemoteReviewDiff(raw: unknown, sessionId: string) {
  return readPsbReviewResponse('psb_file_diff', sessionId, reader => {
    const value = reader.require(diffEnvelope, raw);
    const flags = reader.optionalFields(diffFlags, value);
    const nested = value.diff != null && typeof value.diff !== 'string'
      ? reader.value(diffPayload, value.diff, 'diff') : undefined;
    const nestedFlags = nested && reader.optionalFields(diffFlags, nested, 'diff');
    const binary = nestedFlags?.binary ?? flags?.binary ?? undefined;
    const truncated = nestedFlags?.truncated ?? flags?.truncated ?? undefined;
    const text = nested ? nested.text : value.diff;
    return { diff: binary ? '' : reader.require(z.string(), text, nested ? 'diff.text' : 'diff'), binary, truncated };
  });
}

const reviewErrorAliases = new Map<string, MekaReviewErrorCode>([
  ['UNAUTHORIZED', 'MEKA_REVIEW_AUTH_REQUIRED'], ['AUTH_REQUIRED', 'MEKA_REVIEW_AUTH_REQUIRED'],
  ['BAD_REQUEST', 'MEKA_REVIEW_INVALID_INPUT'], ['INVALID_PARAMS', 'MEKA_REVIEW_INVALID_INPUT'],
  ['GIT_UNRESOLVED_CONFLICT', 'MEKA_REVIEW_GIT_CONFLICT'], ['SUBMODULE_MERGE_FIRST_REQUIRED', 'MEKA_REVIEW_GIT_SUBMODULE_MERGE_FIRST'],
  ['WORKSPACE_OCCUPIED_BY_OTHER', 'MEKA_REVIEW_WORKSPACE_OCCUPIED'], ['AGENT_SESSION_ACTIVE', 'MEKA_REVIEW_PROJECT_SESSION_ACTIVE'],
  ['CLIENT_OFFLINE', 'MEKA_REVIEW_NODE_OFFLINE'], ['NOT_CONNECTED', 'MEKA_REVIEW_NODE_OFFLINE'],
  ['LINK_NOT_OPEN', 'MEKA_REVIEW_NODE_OFFLINE'], ['PEER_OFFLINE', 'MEKA_REVIEW_NODE_OFFLINE'],
  ['INVOKE_TIMEOUT', 'MEKA_REVIEW_TIMEOUT'], ['EXECUTOR_UNAVAILABLE', 'MEKA_REVIEW_UNAVAILABLE'],
  ['MCP_APP_SOURCE_UNAVAILABLE', 'MEKA_REVIEW_UNAVAILABLE'], ['ACCESS_REVOKED', 'MEKA_REVIEW_UNAVAILABLE'],
  ['REVISION_CONFLICT', 'MEKA_REVIEW_STALE_SNAPSHOT'], ['REVIEW_CHANGED', 'MEKA_REVIEW_SELECTION_CHANGED'],
  ['SHELF_CHANGED', 'MEKA_REVIEW_STALE_SNAPSHOT'],
]);

function reviewErrorCode(value: unknown): MekaReviewErrorCode | undefined {
  if (isMekaReviewErrorCode(value)) return value;
  if (typeof value !== 'string') return undefined;
  const prefixed = 'MEKA_REVIEW_' + value;
  return reviewErrorAliases.get(value) ?? (isMekaReviewErrorCode(prefixed) ? prefixed : undefined);
}

type PsbErrorCodes = { psbCode?: string; detailsCode?: string; structuredError?: StructuredSubmitError };

function throwReviewError(code: MekaReviewErrorCode, message?: unknown, upstream?: PsbErrorCodes): never {
  const text = safeReviewText(message) || fallbackMessages[code];
  throw Object.assign(createIpcError(code, text), upstream, { details: upstream?.structuredError });
}

function throwPsbFailure(error: Record<string, unknown>, fallback: MekaReviewErrorCode): never {
  const details = readPsbReviewFailure(error);
  const code = reviewErrorCode(details.detailsCode) ?? reviewErrorCode(details.psbCode) ?? fallback;
  throwReviewError(code, details.message, details);
}

async function throwPsbReviewError(response: Response, ctx: Parameters<MekaReviewSubmitServiceDeps['request']>[1],
  stage: StructuredSubmitError['stage']): Promise<never> {
  const details = await readPsbReviewError(response, stage);
  ctx.beforeDispatch();
  const fallback = response.status === 400 || response.status === 422 ? 'MEKA_REVIEW_INVALID_INPUT'
    : response.status === 401 || response.status === 403 ? 'MEKA_REVIEW_AUTH_REQUIRED'
    : response.status === 409 ? 'MEKA_REVIEW_SELECTION_CHANGED' : 'MEKA_REVIEW_UNAVAILABLE';
  throwReviewError(reviewErrorCode(details.detailsCode) ?? reviewErrorCode(details.psbCode) ?? fallback, details.message, details);
}

function rethrowReviewError(error: unknown, fromDeviceLink = false): never {
  const row = mekaObject(error);
  const message = submitErrorMessage(error);
  const tagged = /(?:^|: Error: )\[([A-Z0-9_]+)\](?:\s+([\s\S]*))?$/u.exec(message);
  for (const value of [row?.code, message, tagged?.[1], tagged?.[2]]) {
    if (isMekaReviewOwnerApprovalErrorCode(value) || value === 'MEKA_REVIEW_OWNER_DENIED' ||
        value === 'MEKA_REVIEW_OWNER_TIMEOUT' || value === 'MEKA_REVIEW_OWNER_UNAVAILABLE') {
      throw Object.assign(new Error(value), { code: value });
    }
  }
  const code = reviewErrorCode(row?.code) ?? reviewErrorCode(tagged?.[1]);
  const original = readStructuredSubmitError(error);
  const details = fromDeviceLink ? sharedSubmitError(original) : original;
  if (details) throwReviewError(error instanceof P4CliDiagnostic ? mekaReviewP4ErrorCode(error) : code ?? 'MEKA_REVIEW_UNAVAILABLE',
    details.summary, { structuredError: details, psbCode: safePsbCode(row?.psbCode), detailsCode: safePsbCode(row?.detailsCode) });
  if (row && (row.name === 'PsbClientError' || row.detailsCode || mekaObject(row.details)?.code))
    throwPsbFailure(row, code ?? 'MEKA_REVIEW_UNAVAILABLE');
  if (row?.name === 'AbortError') throwReviewError('MEKA_REVIEW_UNAVAILABLE', cancelledReviewMessage);
  const wrapperCode = code ?? (row?.name === 'TimeoutError' ? 'MEKA_REVIEW_TIMEOUT'
    : message === 'MCP_APP_SOURCE_UNAVAILABLE' || fromDeviceLink ? 'MEKA_REVIEW_UNAVAILABLE' : 'MEKA_REVIEW_INTERNAL');
  const rawSummary = (tagged ? tagged[2] : message) || fallbackMessages[wrapperCode];
  const summary = fromDeviceLink ? sharedSubmitError(toStructuredSubmitError(rawSummary, {
    code: wrapperCode, layer: 'host_ipc', stage: 'prepare', summary: rawSummary,
  }))!.summary : rawSummary;
  const structuredError = toStructuredSubmitError({ code: row?.code, message: summary }, {
    code: wrapperCode, layer: 'host_ipc', stage: 'prepare', summary,
  });
  throwReviewError(wrapperCode, summary, { structuredError });
}

async function serializeReviewIpcFailure<T>(execute: () => Promise<T>): Promise<T | SubmitIpcFailure> {
  try { return await execute(); }
  catch (error) {
    const row = mekaObject(error);
    const code = safeReviewText(row?.code, 128) || undefined;
    const message = submitErrorMessage(error);
    const details = toStructuredSubmitError(error, {
      code: code ?? 'MEKA_REVIEW_INTERNAL', layer: 'host_ipc', stage: 'prepare', summary: message || fallbackMessages.MEKA_REVIEW_INTERNAL,
    });
    return { mekaSubmitFailure: true, code, message: message || details.summary, details };
  }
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

export function createReviewService(sharedCurrent?: () => boolean, assertCanSubmit?: () => Promise<void>,
  readDiagnosticOrigin?: ReturnType<typeof createMekaReviewWorkspaceHost>['readOrigin'],
  scanAccessScope = sharedCurrent ? randomUUID() : 'local',
  approval?: { context: SharedMekaReviewContext; gate: Pick<MekaReviewOwnerApprovalGate, 'request'> }) {
  const psb = reviewPsbAccess();
  const scopeKey = () => {
    if (sharedCurrent && !sharedCurrent()) return null;
    const scope = readMekaPsbModelScope(psb);
    const appSession = getActiveAppSession();
    return 'key' in scope && appSession.dataOwnerId === scope.auth.dataOwnerId
      ? JSON.stringify([scope.key, appSession.generation]) : null;
  };
  const request: MekaReviewSubmitServiceDeps['request'] = async (route, ctx, body, extraHeaders) => {
    ctx.beforeDispatch();
    const scope = readMekaPsbModelScope(psb);
    if (!('key' in scope)) throwReviewError('MEKA_REVIEW_AUTH_REQUIRED');
    const url = new URL(route, scope.origin);
    if (url.origin !== scope.origin) throw new Error('PSB 接口地址异常，请刷新后重试。');
    const traceId = createMekaTraceId();
    const response = await observeMekaPsbRequest('psb-review-request', traceId,
      () => requestMekaPsbWithRefresh(psb, scope, url, ctx.signal, () => ctx.beforeDispatch(),
        body === undefined ? undefined : JSON.stringify(body), traceId, undefined, extraHeaders),
      { sessionId: reviewRequestSession.getStore(), signal: ctx.signal });
    if (!response) throwReviewError('MEKA_REVIEW_AUTH_REQUIRED', '无法获取提审身份凭证，请重新登录或检查 Meka 工作区授权。');
    try {
      ctx.beforeDispatch();
      const failure = mekaBearerHttpFailure(response, url);
      if (failure === 'redirect') throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      if (failure) return await throwPsbReviewError(response, ctx, body === undefined ? 'discover' : 'register_psb');
      const json = mekaObject(await mekaReadJson(response, 4 * 1024 * 1024));
      ctx.beforeDispatch();
      const error = mekaObject(json?.error);
      if (error) throwPsbFailure(error, 'MEKA_REVIEW_UNAVAILABLE');
      return json?.data;
    } catch (error) {
      ctx.beforeDispatch();
      if (isIpcError(error)) throw error;
      const details = toStructuredSubmitError(error, { code: 'PSB_RESPONSE_FAILED', layer: 'psb',
        stage: body === undefined ? 'discover' : 'register_psb', summary: 'Could not read ' + route,
        cause: { traceId, httpStatus: response.status }, recoveryStrategy: body === undefined ? 'user_action' : 'readonly_reconcile' });
      throwReviewError('MEKA_REVIEW_UNAVAILABLE', details.summary, { structuredError: details });
    } finally { mekaCancelResponse(response); }
  };

  const host = (ctx: Parameters<MekaReviewSubmitServiceDeps['readOrigin']>[1]) => createMekaReviewWorkspaceHost(() => {
    try { ctx.beforeDispatch(); return true; } catch { return false; }
  });
  const scopedP4Host = () => {
    const scope = scopeKey();
    return createMekaReviewWorkspaceHost(() => scope !== null && scopeKey() === scope);
  };
  const service = createMekaReviewSubmitService({
    scopeKey, request, assertCanSubmit,
    async snapshotLocalFiles(candidate, paths, ctx) {
      if (!candidate.canonicalDir) throwReviewError('MEKA_REVIEW_SELECTION_CHANGED');
      ctx.beforeDispatch();
      try {
        const workspace = await bindWorkspace(candidate.canonicalDir, candidate.canonicalDir);
        const digests = [];
        for (const file of paths) {
          ctx.beforeDispatch();
          digests.push(await workspace.digest(file));
        }
        ctx.beforeDispatch();
        return digests;
      } catch (error) {
        ctx.beforeDispatch();
        const details = toStructuredSubmitError(error, { code: 'P4_SNAPSHOT_FAILED', layer: 'p4_cli', stage: 'prepare',
          summary: '无法核验所选 P4 文件，请重新扫描。' });
        throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', details.summary, { structuredError: details });
      }
    },
    getRemoteProjectBackend: () => getMekaP4SettingsService().getRemoteProjectBackend(),
    mcprProvider: (ctx, submoduleGitlinks) => createMcprReviewProvider({
      async callPluginCapability(input) {
        ctx.beforeDispatch();
        if (input.route === 'git.submit' && assertCanSubmit) {
          await assertCanSubmit();
          ctx.beforeDispatch();
        }
        const gitSubmitInput = input.route === 'git.submit' && submoduleGitlinks ? mekaObject(input.input) : undefined;
        const request = gitSubmitInput ? { ...input, input: { ...gitSubmitInput, submoduleGitlinks } } : input;
        const response = await getMekaRouterService().callPluginCapability(request);
        ctx.beforeDispatch();
        return response;
      },
    }),
    async checkAvailability(sessionId, ctx) {
      const origin = await (readDiagnosticOrigin ?? host(ctx).readOrigin)(sessionId);
      ctx.beforeDispatch();
      return !!origin && (!sharedCurrent || origin.originScope.kind !== 'remote_project');
    },
    publishLocalP4Review: (_candidate, input, ctx) => publishNativeP4Review(host(ctx), input, ctx, assertCanSubmit),
    localReviewOwner: () => ({ email: getAuthState().user?.email, deviceId: scopedP4Host().deviceId() }),
    unshelveLocalP4Review: (sessionId, run, ctx, revalidateRun) => unshelveNativeP4Review(host(ctx), sessionId, run, ctx, revalidateRun),
    invalidateLocalP4SubmittedReview: input => invalidateMekaP4SubmittedReview(scopedP4Host(), input),
    readLocalP4SwarmReviewState: (input, ctx) => readMekaP4SwarmReviewState(scopedP4Host(), input, ctx),
    async readOrigin(sessionId, ctx) {
      const session = await (readDiagnosticOrigin ?? host(ctx).readOrigin)(sessionId);
      if (!session) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      const project = session.mekaProjectId ? await getMekaProjectById(session.mekaProjectId) : null;
      ctx.beforeDispatch();
      return { projectKey: project?.jiraProjectKey, originScope: session.originScope };
    },
    collectCandidateWorkspaces: (sessionId, ctx, scope, originScope) =>
      collectCandidateWorkspaces(host(ctx), sessionId, ctx.beforeDispatch,
        scope !== 'local', true, scope !== 'remote', originScope, !sharedCurrent),
    scanCandidateChanges: (sessionId, directories, ctx, options) => {
      ctx.beforeDispatch();
      const scope = scopeKey();
      if (scope === null) throwReviewError('MEKA_REVIEW_AUTH_REQUIRED');
      const workspace = createMekaReviewWorkspaceHost(() => scopeKey() === scope);
      const assertCurrent = () => {
        if (!workspace.current()) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      };
      return scanCandidateChanges(workspace, sessionId, directories, workspace.current, assertCurrent, async () => {
        if ((await workspace.readOrigin(sessionId))?.originScope.kind !== 'local_session') throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      }, ctx.signal, true, options, JSON.stringify([scanAccessScope, scope]));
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
          const raw = await service.remoteProjects.projectVcs(projectId);
          ctx.beforeDispatch();
          submodulePath = readPsbReviewResponse('psb_project_repositories', originSessionId, reader => {
            const { repositories } = reader.require(repositoryCatalogue, raw);
            return reader.items(repositories, 'repositories', (row, field) => reader.value(projectRepository, row, field))
              .find(row => row.id === candidate.repositoryId)?.relPath;
          });
          if (!submodulePath || submodulePath === '.') throwReviewError('MEKA_REVIEW_UNAVAILABLE');
        }
        ctx.beforeDispatch();
        const result = await service.remoteProjects.projectVcsRepository(projectId, {
          action: 'diff', path: filePath, submodulePath,
        });
        ctx.beforeDispatch();
        return readRemoteReviewDiff(result, originSessionId);
      }
      if (!candidate.workspaceId) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      const workspaceId = candidate.workspaceId;
      let repositoryId = candidate.repositoryId;
      const expectedKind = candidate.targetType === 'psb_remote_p4' ? 'p4' : 'git';
      if (!repositoryId && (candidate.rootCheckout || candidate.targetType === 'psb_remote_p4')) {
        const catalogue = await service.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
        ctx.beforeDispatch();
        if (catalogue.kind === 'catalogue') repositoryId = readPsbReviewResponse('psb_workspace_repositories', originSessionId, reader => {
          const { repositories } = reader.require(repositoryCatalogue, catalogue);
          const rows = reader.items(repositories, 'repositories', (row, field) => reader.value(workspaceRepository, row, field))
            .filter(row => row.kind === expectedKind);
          return (rows.find(row => row.rootCheckout) ?? (rows.length === 1 ? rows[0] : undefined))?.id;
        });
      }
      if (!repositoryId) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      ctx.beforeDispatch();
      const result = await service.mekaWorkspaceVcs({ action: 'readFileDiff', workspaceId, repositoryId, path: filePath });
      ctx.beforeDispatch();
      if (result.kind !== 'fileDiff') throwReviewError(result.kind === 'stale' ? 'MEKA_REVIEW_STALE_SNAPSHOT' : 'MEKA_REVIEW_UNAVAILABLE');
      return readRemoteReviewDiff(result, originSessionId);
    },
    scopeAnalyzerDeps(sessionId, ctx) {
      const owner = getCurrentDbClientSnapshot();
      const account = getActiveAppSession();
      const beforeDispatch = () => {
        ctx.beforeDispatch();
        const active = getActiveAppSession();
        if (isAppSessionBoundaryPending() || active.generation !== account.generation || active.dataOwnerId !== account.dataOwnerId ||
            getCurrentDbClientSnapshot() !== owner || (owner && owner.userId !== active.dataOwnerId)) {
          throw new DOMException('Review analysis account changed', 'AbortError');
        }
      };
      return {
        ...createMekaReviewScopeModelRouter({ sessionId, beforeDispatch, plugin: readReviewPluginModel,
          session: () => readReviewSessionModel(owner, sessionId) }),
        async loadRecentSessionSummary() {
          beforeDispatch();
          const { recent, opening } = await regenerateTitleMaterial(sessionId, 8);
          beforeDispatch();
          const messages = recent.map(message => message.role + ': ' + message.text);
          if (opening.text && !recent.some(message => message.rowid === opening.rowid)) messages.unshift('user: ' + opening.text);
          return messages.join('\n');
        },
      };
    },
    notifySubmitted: ctx => notifyMekaWorkspaceReviewSubmitted(() => { ctx.beforeDispatch(); return true; }),
  }, {
    shared: sharedCurrent !== undefined, sharedContext: approval?.context, ownerApprovalGate: approval?.gate,
    collectDiagnostics: (input, signal, allowGuestHostLogs) =>
      collectMekaReviewDiagnostics(input, sharedCurrent ?? (() => true), { shared: sharedCurrent !== undefined, scanAccessScope, signal, allowGuestHostLogs }),
  });
  const analyzeScope = service.analyzeScope;
  const transcriptScope = sharedCurrent ? 'shared:' + scanAccessScope : 'local';
  service.analyzeScope = input => withMekaReviewScopeTranscriptAccess(transcriptScope, () => analyzeScope(input));
  return Object.assign(service, { nativeReviewEnvironment: { scopeKey, request } });
}

type ReviewService = ReturnType<typeof createReviewService>;

async function workspaceEntry(disk: string) {
  return lstat(disk).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

async function resolveWorkspaceFiles(root: string, subDir: string, files: string[] | undefined) {
  if (!subDir || !files?.length) return files;
  const workspace = await bindWorkspace(root, root);
  return mapWithConcurrency(files, 8, async file => {
    if (['...', '.', './...'].includes(file)) return file;
    const subtree = file.endsWith('/...');
    const target = relativeFile(subtree ? file.slice(0, -4) : file);
    if (containsPath(subDir, target)) return file;
    const nested = subDir + '/' + target;
    const pathFor = subtree ? workspace.directoryPathFor : workspace.pathFor;
    if (await workspaceEntry(await pathFor(target))) return file;
    if (await workspaceEntry(await pathFor(nested))) return nested + (subtree ? '/...' : '');
    const parent = path.posix.dirname(target);
    if (!subtree && parent !== '.' && !await workspaceEntry(await workspace.directoryPathFor(parent)) &&
      await workspaceEntry(await workspace.directoryPathFor(subDir + '/' + parent))) return nested;
    return file;
  });
}

function createNativeVcsRuntime() {
  let service: ReviewService | undefined;
  let lifetime = new AbortController();
  const confirmations = createMekaReviewConfirmationStore();
  const reset = () => {
    lifetime.abort();
    lifetime = new AbortController();
    confirmations.reset();
    service?.dispose();
    service = undefined;
  };
  const stop = onAppSessionInvalidated(reset);
  const ports: MekaVcsMcpPorts = {
    async open(active, signal) {
      const review = service ??= createReviewService();
      const { scopeKey, request } = review.nativeReviewEnvironment;
      const owner = getActiveAppSession();
      const scope = scopeKey();
      const { sessionId, sessionInstanceId, remoteHostId } = active;
      const psb = Boolean(remoteHostId && isPsbSessionHeaderTransport(remoteHostId));
      const automation = psb ? findMekaAutoReviewWorkspaceBinding(sessionId) : undefined;
      const getSession = (id: string) => getMakerIfReady()?.getSession(id);
      const executionSignal = AbortSignal.any([signal, lifetime.signal, ...(automation ? [automation.signal] : [])]);
      const current = () => !executionSignal.aborted && service === review && !isAppSessionBoundaryPending() &&
        getActiveAppSession().generation === owner.generation && scopeKey() === scope &&
        (!automation || (!automation.signal.aborted && automation.remoteHostId === remoteHostId &&
          automation.ownerScope === activeOwnerScopeKey() && findMekaAutoReviewWorkspaceBinding(sessionId) === automation));
      const beforeDispatch = () => {
        signal.throwIfAborted();
        if (!current()) throwReviewError('MEKA_REVIEW_AUTH_REQUIRED', 'The review account changed during this tool call.');
      };
      const ctx = { signal, beforeDispatch };
      const host = createMekaReviewWorkspaceHost(current);
      const readOrigin = async () => {
        const session = await host.readOrigin(active.sessionId);
        beforeDispatch();
        if (!session || (session.remoteHostId ?? undefined) !== active.remoteHostId ||
            (active.mekaProjectId && session.mekaProjectId !== active.mekaProjectId)) {
          throwReviewError('MEKA_REVIEW_INVALID_INPUT', 'The active task does not match the authenticated workspace.');
        }
        return session;
      };
      const confirmationBinding = (target: MekaReviewTarget) => {
        beforeDispatch();
        if (!owner.dataOwnerId || getCurrentDbClientSnapshot()?.userId !== owner.dataOwnerId) {
          throwReviewError('MEKA_REVIEW_AUTH_REQUIRED', 'The review account is unavailable.');
        }
        return { dataOwnerId: owner.dataOwnerId, sessionId, vcsKind: target.vcsKind, targetScopeHash: targetScopeHash(target) };
      };
      const origin = automation ? null : await readOrigin();
      if (automation) beforeDispatch();
      const boundPath = () => {
        if (!automation) return origin?.workingDir || (remoteHostId ? active.workingDir : '');
        const session = getSession(sessionId);
        if (!sessionInstanceId || !session || session.instanceId !== sessionInstanceId || session.remoteHostId !== remoteHostId ||
            session.getStatus() !== 'active' || session.hasStartedClosing()) {
          execFailure('MEKA_VCS_SESSION_REQUIRED', '审查任务对应的 PSB 会话已变更或关闭。');
        }
        return session.workDir;
      };
      const remote: WorkspaceExec | undefined = remoteHostId && (psb || parseMcprRemoteHostId(remoteHostId))
        ? async (request, requestSignal) => {
          beforeDispatch();
          if (automation) boundPath();
          const output = await remoteTunnelExec(remoteHostId, request, { signal: requestSignal });
          beforeDispatch();
          return output;
        } : undefined;
      const directGitId = psb ? remoteHostId! : !remoteHostId ? 'local' : undefined;
      const findUnity = async (): Promise<UnityInstallation> => {
        const manager = getGhostManager();
        let installed = resolveInstalledGhost(manager.list(), 'meka-unity');
        if (installed.status === 'missing') {
          await ensureMekaDevPluginsReady();
          beforeDispatch();
          installed = resolveInstalledGhost(manager.list(), 'meka-unity');
        }
        if (installed.status === 'missing') return { status: 'missing' };
        if (installed.status === 'ambiguous') return { status: 'ambiguous' };
        const { ghost } = installed;
        const id = installedGhostStoragePart(ghost);
        if (!ghost.enabled || isGhostDisabledForWorkdir(id, boundPath())) return { status: 'disabled' };
        const revision = ghost.approval.state === 'approved' ? ghost.approval.revision : undefined;
        const isApproved = () => Boolean(revision && current() && isGhostAvailableForActiveSession(id) &&
          manager.readApprovedInstallReceipt(id, revision)?.enabled);
        if (!isApproved()) return { status: 'not_approved' };
        return { status: 'ready', async call(tool, args, timeoutMs) {
          const result = await getGhostPipeDispatcher().callGhostTool({
            ghostId: id, tool, args, timeoutMs, sessionId, signal: executionSignal, isCurrent: isApproved,
          });
          if (!result.ok) execFailure(result.errorCode, result.message);
          return { ok: true, result: result.result };
        } };
      };
      const workspaces = async (kind: 'local' | 'remote') => {
        const { originScope } = await readOrigin();
        return collectCandidateWorkspaces(host, sessionId, beforeDispatch, kind === 'remote', true, kind === 'local', originScope, false);
      };
      const localWorkspace = async (selected?: string) => {
        const candidates = (await workspaces('local'))?.localCandidates ?? [];
        const root = selected ? candidates
          .filter(candidate => path.isAbsolute(selected) && containsPath(candidate.canonicalDir, selected))
          .sort((left, right) => right.canonicalDir.length - left.canonicalDir.length)[0]
          : candidates.find(candidate => candidate.sessionId === sessionId && containsPath(candidate.canonicalDir, active.workingDir));
        if (!root) throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', 'Specify a bound Perforce workspace directory from this task.');
        if (selected) {
          const canonical = await workspaceDirectory(selected, root.canonicalDir).catch(() => null);
          if (!canonical) throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', 'The selected directory could not be verified inside the bound Perforce workspace.');
          beforeDispatch();
          return { root: root.canonicalDir, subDir: path.relative(root.canonicalDir, canonical).replaceAll('\\', '/') };
        }
        beforeDispatch();
        return { root: root.canonicalDir, subDir: '' };
      };
      type PsbGitEntry = {
        canonicalId: string;
        targetKey: string;
        repositoryId?: string;
        submodulePath?: string;
        repoKey: string;
        displayName: string;
        rootCheckout?: boolean;
        branch?: string;
        targetBranch?: string;
        changedFilesCount: number;
        needsRefresh?: boolean;
        source: 'psb';
      };
      const normalizeRelPath = (raw?: string): string | undefined => {
        if (!raw) return undefined;
        const normalized = raw.replaceAll('\\', '/').replace(/^(?:\.\/)+/u, '').replace(/\/+$/u, '');
        return normalized && normalized !== '.' ? normalized : undefined;
      };
      const psbSubmodulePath = (candidate: Pick<MekaReviewCandidateRepo, 'rootCheckout' | 'repositoryId'>) =>
        candidate.repositoryId?.startsWith('git:')
          ? normalizeRelPath(candidate.repositoryId.slice(4))
          : undefined;
      const psbCanonicalId = (
        candidate: Pick<MekaReviewCandidateRepo, 'targetKey' | 'repositoryId' | 'rootCheckout'>,
      ) => !candidate.targetKey.includes('::') && candidate.repositoryId && candidate.repositoryId !== 'git:.'
        ? candidate.targetKey + '::' + candidate.repositoryId
        : candidate.targetKey;
      let psbGitCache: Promise<PsbGitEntry[]> | undefined;
      let psbGitRefreshed = false;
      const psbGitCandidates = (refreshRemoteVcs = false) => {
        if (automation || !psb) return Promise.resolve<PsbGitEntry[]>([]);
        const load = async () => {
          const group = await workspaces('remote');
          beforeDispatch();
          if (group?.originScope.kind !== 'remote_workspace' && group?.originScope.kind !== 'remote_project') return [];
          const { candidates, remoteScanPending } = await review.listCandidates({ sessionId, scope: 'remote', refreshRemoteVcs });
          beforeDispatch();
          return candidates
            .filter(candidate => candidate.targetType === 'psb_remote_git')
            .map(candidate => ({
              canonicalId: psbCanonicalId(candidate),
              targetKey: candidate.targetKey,
              ...(candidate.repositoryId ? { repositoryId: candidate.repositoryId } : {}),
              submodulePath: psbSubmodulePath(candidate),
              repoKey: candidate.repoKey,
              displayName: redactSubmitCredentials(candidate.displayName || candidate.repoKey),
              rootCheckout: candidate.rootCheckout,
              ...(candidate.branch ? { branch: candidate.branch } : {}),
              ...(candidate.targetBranch ? { targetBranch: candidate.targetBranch } : {}),
              changedFilesCount: candidate.changedFiles.length,
              needsRefresh: Boolean(
                remoteScanPending
                || candidate.vcsState === 'scanning'
                || candidate.vcsState === 'stale'
                || candidate.vcsState === 'never_checked'
                || candidate.repoKey.includes('/unresolved-'),
              ),
              source: 'psb' as const,
            }));
        };
        if (refreshRemoteVcs) {
          return load().then(entries => {
            psbGitRefreshed = true;
            psbGitCache = Promise.resolve(entries);
            return entries;
          });
        }
        return psbGitCache ??= load().then(entries => {
          if (entries.length === 0 || entries.some(row => row.needsRefresh)) {
            psbGitCache = undefined;
          }
          return entries;
        }).catch(error => {
          psbGitCache = undefined;
          throw error;
        });
      };
      const loadPsbGitCandidates = async (): Promise<PsbGitEntry[]> => {
        const entries = await psbGitCandidates(false);
        if (psbGitRefreshed || (entries.length > 0 && !entries.some(row => row.needsRefresh))) return entries;
        return psbGitCandidates(true);
      };
      const psbGitExecCandidates = async (): Promise<PsbGitEntry[]> => {
        const entries = await loadPsbGitCandidates();
        if (entries.length > 0 || automation || origin?.originScope?.kind !== 'remote_workspace') return entries;
        const workspaceId = origin.originScope.workspaceId;
        let catalogue: Awaited<ReturnType<ReturnType<typeof getPsbRemoteService>['mekaWorkspaceVcs']>>;
        try {
          catalogue = await getPsbRemoteService().mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId });
        } catch (error) {
          if (executionSignal.aborted) throw error;
          return entries;
        }
        beforeDispatch();
        if (catalogue.kind !== 'catalogue') return entries;
        return catalogue.repositories
          .filter(repo => repo.kind === 'git' && repo.available)
          .map(repo => {
            const sub = normalizeRelPath(repo.relPath);
            const targetKey = sub ? `psb:${workspaceId}::${repo.id}` : `psb:${workspaceId}`;
            return {
              canonicalId: targetKey,
              targetKey,
              repositoryId: repo.id,
              submodulePath: sub,
              repoKey: repo.id,
              displayName: redactSubmitCredentials(repo.label || sub || repo.id),
              rootCheckout: repo.rootCheckout,
              changedFilesCount: 0,
              source: 'psb' as const,
            };
          });
      };
      const formatPsbGitChoices = (entries: readonly PsbGitEntry[]) =>
        entries.map(row => row.submodulePath ? `${row.displayName} (${row.canonicalId}, submodulePath=${row.submodulePath})` : `${row.displayName} (${row.canonicalId})`).join('；');
      const matchPsbGitEntry = (
        entries: readonly PsbGitEntry[],
        rawId?: string,
        rawSub?: string,
      ): { ok: true; entry: PsbGitEntry } | { ok: false; code: 'MEKA_REVIEW_INVALID_INPUT' | 'MEKA_REVIEW_SELECTION_CHANGED'; message: string } => {
        const sub = normalizeRelPath(rawSub);
        if (!rawId) {
          if (sub !== undefined) {
            const bySub = entries.filter(row => row.submodulePath === sub);
            if (bySub.length === 1) return { ok: true, entry: bySub[0] };
          }
          return { ok: false, code: 'MEKA_REVIEW_SELECTION_CHANGED', message: '当前 PSB 远程工作区未检测到可提审的 Git 仓库。' };
        }
        const byId = entries.find(row => row.canonicalId === rawId)
          ?? (sub === undefined ? (() => {
            const normalizedId = normalizeRelPath(rawId);
            const fallback = entries.filter(row =>
              row.targetKey === rawId || row.repositoryId === rawId
              || (normalizedId !== undefined && row.submodulePath === normalizedId));
            return fallback.length === 1 ? fallback[0] : undefined;
          })() : undefined);
        if (byId) {
          if (sub === undefined || sub === byId.submodulePath) return { ok: true, entry: byId };
          if (byId.submodulePath === undefined) {
            const child = entries.find(row => row.submodulePath === sub);
            return child
              ? { ok: true, entry: child }
              : { ok: false, code: 'MEKA_REVIEW_INVALID_INPUT', message: '指定的 instanceId 与 submodulePath 不匹配。' };
          }
          const nestedChild = entries.find(row => row.submodulePath === `${byId.submodulePath}/${sub}`);
          if (nestedChild) return { ok: true, entry: nestedChild };
          return { ok: false, code: 'MEKA_REVIEW_INVALID_INPUT', message: '指定的 instanceId 与 submodulePath 不一致。' };
        }
        if (sub !== undefined && (rawId === directGitId || entries.some(row => row.targetKey === rawId || row.targetKey.startsWith(rawId + '::')))) {
          const bySub = entries.find(row => row.submodulePath === sub);
          if (bySub) return { ok: true, entry: bySub };
        }
        const available = formatPsbGitChoices(entries);
        const safeTarget = redactSubmitCredentials(`${rawId}${sub ? `, submodulePath=${sub}` : ''}`);
        return {
          ok: false,
          code: 'MEKA_REVIEW_SELECTION_CHANGED',
          message: available
            ? `The PSB Git repository is outside the active task (${safeTarget}). 当前可用仓库：${available}`
            : 'The PSB Git repository is outside the active task.',
        };
      };
      const diagnoseEmptyPsbGitChanges = async (target: {
        displayName?: string;
        repoKey: string;
        submodulePath?: string;
        branch?: string | null;
        targetBranch?: string | null;
      }): Promise<void> => {
        if (!remote) return;
        const safeTargetBranch = target.targetBranch && /^(?![-\s])\S+$/u.test(target.targetBranch.trim())
          ? target.targetBranch.trim()
          : undefined;
        const targetBaseRefs = Array.from(new Set([
          ...(safeTargetBranch ? [`origin/${safeTargetBranch}`, safeTargetBranch] : []),
          'origin/HEAD',
        ]));
        const runProbe = (subcommand: 'rev-list' | 'diff' | 'rev-parse' | 'merge-base', args: string[]) =>
          executeWorkspaceGit(
            {
              action: 'read',
              subcommand,
              args,
              timeoutMs: 5_000,
              ...(target.submodulePath !== undefined ? { submodulePath: target.submodulePath } : {}),
            },
            { workspacePath: boundPath(), signal: executionSignal, assertCurrent: beforeDispatch, remote, headless: Boolean(automation) },
          ).catch(() => null);
        const probeAhead = async (baseRef: string): Promise<number | null> => {
          const countRes = await runProbe('rev-list', ['--count', `${baseRef}..HEAD`]);
          if (!countRes?.ok) return null;
          const parsedCount = Number(countRes.stdout.trim());
          return Number.isSafeInteger(parsedCount) && parsedCount >= 0 ? parsedCount : null;
        };
        let matchedBaseRef: string | undefined;
        let aheadCount = 0;
        let alreadyPushedToUpstream = false;
        const upstreamAhead = await probeAhead('@{upstream}');
        if (upstreamAhead !== null && upstreamAhead > 0) {
          matchedBaseRef = '@{upstream}';
          aheadCount = upstreamAhead;
        } else {
          for (const baseRef of targetBaseRefs) {
            const count = await probeAhead(baseRef);
            if (count === null) continue;
            if (count > 0) {
              matchedBaseRef = baseRef;
              aheadCount = count;
              alreadyPushedToUpstream = upstreamAhead === 0;
            }
            break;
          }
        }
        if (!matchedBaseRef || aheadCount <= 0) return;
        const [mergeBaseRes, branchRes, filesRes] = await Promise.all([
          alreadyPushedToUpstream ? Promise.resolve(null) : runProbe('merge-base', [matchedBaseRef, 'HEAD']),
          target.branch ? Promise.resolve(null) : runProbe('rev-parse', ['--abbrev-ref', 'HEAD']),
          runProbe('diff', ['--name-only', `${matchedBaseRef}...HEAD`]),
        ]);
        beforeDispatch();
        const rawMergeBase = mergeBaseRes?.ok ? mergeBaseRes.stdout.trim() : '';
        const mergeBaseSha = !alreadyPushedToUpstream && /^[0-9a-f]{7,40}$/iu.test(rawMergeBase)
          ? rawMergeBase.slice(0, 12)
          : undefined;
        const rawBranchName = target.branch || branchRes?.stdout.trim() || undefined;
        const branchName = rawBranchName ? redactSubmitCredentials(rawBranchName) : undefined;
        const safeBaseRef = redactSubmitCredentials(matchedBaseRef);
        const committedFiles = filesRes?.ok
          ? filesRes.stdout.split(/\r?\n/u).map(line => redactSubmitCredentials(line.trim())).filter(Boolean)
          : [];
        const label = redactSubmitCredentials(target.displayName || target.repoKey)
          + (target.submodulePath ? ` (${redactSubmitCredentials(target.submodulePath)})` : '');
        const subArg = target.submodulePath ? `, submodulePath: ${JSON.stringify(target.submodulePath)}` : '';
        const resetAction = alreadyPushedToUpstream
          ? '这些提交已推送至远端跟踪分支（@{upstream}），切勿对其执行 git reset --soft 改写已推送历史。请直接核对对应远端分支/MR，或升级 PSB 服务端以支持直接基于已提交分支发布 MR。'
          : mergeBaseSha
            ? `如需通过 meka_git_request_mr 提审这些未推送改动，请先保留全部代码并将本地提交软回退到分叉点：meka_git_exec(action: "write", subcommand: "reset", args: ["--soft", "${mergeBaseSha}"]${subArg})，再重新调用 meka_pick_review_info 与 meka_git_request_mr。`
            : '如需通过 meka_git_request_mr 提审这些改动，请先用 meka_git_exec 查明分叉点并执行 git reset --soft <分叉点SHA>（勿直接 reset 到远端目标分支以免覆盖他人新提交），将改动保留在工作区未提交状态后再重新提审。';
        const commitStateDesc = alreadyPushedToUpstream
          ? `相对 ${safeBaseRef} 已有 ${aheadCount} 个已提交且已推送至跟踪分支的提交`
          : `相对 ${safeBaseRef} 已有 ${aheadCount} 个本地提交`;
        throw new SubmitError(toStructuredSubmitError(undefined, {
          code: 'PSB_GIT_CHANGES_ALREADY_COMMITTED',
          layer: 'scope_policy',
          stage: 'preflight',
          recoveryStrategy: 'user_action',
          summary: `Git 仓库「${label}」工作区是干净的，但分支${branchName ? ` ${branchName}` : ''} ${commitStateDesc}${committedFiles.length ? `（涉及 ${committedFiles.length} 个文件：${committedFiles.slice(0, 5).join(', ')}${committedFiles.length > 5 ? ' 等' : ''}）` : ''}。当前 PSB Git 提审器仅将工作区未提交改动纳入审查。`,
          cause: {
            command: `git rev-list --count ${safeBaseRef}..HEAD`,
            ...(committedFiles.length ? { conflictingPaths: committedFiles.slice(0, 20) } : {}),
          },
          suggestedActions: [
            resetAction,
            ...(!alreadyPushedToUpstream ? ['若需直接基于已提交分支发起 MR，请升级 PSB 服务端以支持已提交分支发布。'] : []),
          ],
        }));
      };
      const toPsbInstances = (entries: readonly PsbGitEntry[]): MekaGitInstance[] =>
        entries.map(entry => ({
          instanceId: entry.canonicalId,
          name: entry.displayName,
          repoKey: entry.repoKey,
          ...(entry.submodulePath !== undefined ? { submodulePath: entry.submodulePath } : {}),
          source: 'psb' as const,
        }));
      const gitBindings = async () => {
        if (automation || psb) return new Map();
        const group = await workspaces('remote');
        const bindings = new Map<string, string>();
        beforeDispatch();
        if (group?.originScope.kind === 'remote_mcpr_project') {
          const id = group.originScope.remoteProjectId;
          bindings.set(id, id);
        } else if (group?.originScope.kind === 'local_session') {
          for (const project of group.linkedMcprProjects ?? []) {
            bindings.set(project.remoteProjectId, project.title || project.workerLabel || project.remoteProjectId);
          }
          const { mekaProjectId } = await readOrigin();
          if (mekaProjectId) {
            for (const id of await getMekaRouterService().listProjectBindings(mekaProjectId)) {
              if (!bindings.has(id)) bindings.set(id, id);
            }
            beforeDispatch();
          }
        }
        return bindings;
      };
      const namedGitInstances = async (bindings: ReadonlyMap<string, string>) => {
        if (!bindings.size) return [];
        const instances = await getMekaRouterService().listInstances().catch(() => []);
        beforeDispatch();
        const names = new Map(instances.map(instance => [instance.id, instance.projectName]));
        return Array.from(bindings, ([instanceId, label]) => ({
          instanceId, name: redactSubmitCredentials(names.get(instanceId) || label),
        }));
      };
      const authorizeGit = async (instanceId: string) => {
        if (!(await gitBindings()).has(instanceId)) {
          throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', 'The MCPRouter instance is outside the active task.');
        }
      };
      const router = createMcprReviewProvider({ async callPluginCapability(input) {
        beforeDispatch();
        const output = await getMekaRouterService().callPluginCapability(input);
        beforeDispatch();
        if (!output.ok || !input.route.startsWith('git.exec.')) return output;
        const result = mekaObject(output.output);
        const redact = (value: unknown) => typeof value === 'string' ? redactSubmitCredentials(value) : value;
        return result ? { ...output, output: { ...result, stdout: redact(result.stdout), stderr: redact(result.stderr) } } : output;
      } });
      const publish = async (candidate: MekaReviewCandidateRepo | undefined, paths: string[] | undefined, input: {
        summary: string; description: string; revertAfterShelve?: boolean; allowReopenFromChangelists?: string[];
      }, identity: MekaReviewIdentity, options: { changelist?: number; updateReviewId?: string; targetBranch?: string; beginPublication: () => void },
      extraRemoteProjectIds?: string[]) => {
        if (!candidate || candidate.vcsState !== 'ready' || candidate.scanErrorDetails) {
          if (candidate?.scanErrorDetails) throw new SubmitError(candidate.scanErrorDetails);
          throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', candidate?.scanError || 'The selected repository could not be scanned for review.');
        }
        const selectedPaths = paths ?? candidate.changedFiles.filter(file => !options.changelist || file.changelist === String(options.changelist))
          .map(file => file.path);
        if (!selectedPaths.length) throwReviewError('MEKA_REVIEW_INVALID_INPUT', 'The selected repository contains no changed files for review.');
        beforeDispatch();
        const response = await review.submitBatch({ originSessionId: sessionId, jiraKey: identity.jiraKey, jiraTitle: identity.jiraTitle,
          submitSummary: input.summary, reviewers: identity.reviewers.map(person => person.email), revertP4AfterShelve: input.revertAfterShelve, extraRemoteProjectIds,
          items: [{ targetType: candidate.targetType, targetKey: candidate.targetKey, repoKey: candidate.repoKey,
            sourceKind: candidate.sourceKind, sessionId: candidate.sessionId, selectedPaths, description: input.description,
            ...(candidate.repositoryId ? { repositoryId: candidate.repositoryId } : {}),
            ...(candidate.workspaceId ? { workspaceId: candidate.workspaceId } : {}),
            allowReopenFromChangelists: input.allowReopenFromChangelists?.map(Number) }] }, { ...options, signal });
        beforeDispatch();
        return response.runs[0];
      };
      let psbP4Cache: Promise<MekaReviewCandidateRepo[]> | undefined;
      const psbP4Candidates = (refreshRemoteVcs = false) => {
        if (automation || !psb) return Promise.resolve<MekaReviewCandidateRepo[]>([]);
        const load = async () => {
          const group = await workspaces('remote');
          beforeDispatch();
          if (group?.originScope.kind !== 'remote_workspace') return [];
          const { candidates } = await review.listCandidates({ sessionId, scope: 'remote', refreshRemoteVcs }, executionSignal);
          beforeDispatch();
          return candidates.filter(candidate => candidate.targetType === 'psb_remote_p4');
        };
        if (refreshRemoteVcs) return load();
        return psbP4Cache ??= load().catch(error => {
          psbP4Cache = undefined;
          throw error;
        });
      };
      const p4RelPathOf = (row: Readonly<MekaReviewCandidateRepo>) =>
        row.repositoryId?.startsWith('p4:') && row.repositoryId !== 'p4:.'
          ? row.repositoryId.slice(3) : undefined;
      const matchPsbP4Candidate = (entries: readonly MekaReviewCandidateRepo[], selector?: string) => {
        const key = selector?.trim();
        if (key) {
          const normalized = key.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
          return entries.find(row => {
            const relPath = p4RelPathOf(row);
            return row.targetKey === key || row.workspaceId === key || row.repositoryId === key ||
              row.displayName === key ||
              (relPath !== undefined && (relPath === normalized || row.repositoryId === 'p4:' + normalized));
          });
        }
        return entries.length === 1 ? entries[0] : undefined;
      };
      const resolveRemoteWorkspaceCtx = async () => {
        if (automation || !psb || origin?.originScope?.kind !== 'remote_workspace') return null;
        const { workspaceId, psbSessionId } = origin.originScope;
        const service = getPsbRemoteService();
        const wsCtx = await service.resolvePsbWorkspaceContext(psbSessionId);
        beforeDispatch();
        if (!wsCtx) {
          execFailure(
            'MEKA_VCS_UNAVAILABLE',
            '无法确认当前 PSB 远程工作区的隔离模式，已拒绝降级到原生 VCS 执行；请稍后重试或重新连接工作区。',
          );
        }
        const isIsolated = wsCtx.isolationMode === 'isolated' || wsCtx.ephemeral === true;
        return { service, workspaceId, psbSessionId, isIsolated };
      };
      const assertIsolatedP4NoNumberedCl = (isIsolated: boolean, changelist?: string) => {
        if (isIsolated && changelist && changelist.toLowerCase() !== 'default') {
          throwReviewError(
            'MEKA_REVIEW_INVALID_INPUT',
            '远程隔离工作区不维护本地编号 pending changelist；请移除 changelist，改为传 files 或 updateReviewId。',
          );
        }
      };
      const psbReviewUrl = (jiraKey: string) => new URL('/cindy-meka/auto-review?' + new URLSearchParams({ q: jiraKey }), resolvePsbEndpoint().origin).href;
      return {
        async prepareReviewTarget(target) {
          if (target.vcsKind === 'p4_review') {
            if (psb && origin?.originScope?.kind === 'remote_workspace') {
              const ws = await resolveRemoteWorkspaceCtx();
              assertIsolatedP4NoNumberedCl(Boolean(ws?.isIsolated), target.scope.changelist);
              const entries = await psbP4Candidates(true);
              const selector = target.scope.workspaceId ?? target.scope.workspacePath;
              const entry = matchPsbP4Candidate(entries, selector);
              if (!entry) {
                if (entries.length > 1 && !selector) {
                  const choices = entries.map(row => `${redactSubmitCredentials(row.displayName || row.repoKey)} (${row.targetKey})`).join('；');
                  throwReviewError('MEKA_REVIEW_INVALID_INPUT', `当前 PSB 远程工作区绑定了多个 P4 仓库（${choices}），请先调用 meka_review_lookup(mode: "instances") 并通过 workspacePath 指定目标仓库。`);
                }
                if (entries.length > 0 && selector) {
                  const choices = entries.map(row => `${redactSubmitCredentials(row.displayName || row.repoKey)} (${row.targetKey})`).join('；');
                  throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', `未在当前 PSB 远程工作区找到匹配的 P4 仓库（${redactSubmitCredentials(selector)}）。当前可用仓库：${choices}`);
                }
                throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', '当前 PSB 远程工作区未检测到可提审的 P4 仓库。');
              }
              beforeDispatch();
              return {
                ...target,
                scope: {
                  ...target.scope,
                  workspaceId: entry.targetKey,
                  workspaceName: redactSubmitCredentials(entry.displayName || entry.repoKey),
                  files: target.scope.files,
                },
              };
            }
            const { root, subDir } = await localWorkspace(target.scope.workspacePath);
            const files = await resolveWorkspaceFiles(root, subDir, target.scope.files);
            beforeDispatch();
            return { ...target, scope: { ...target.scope, workspacePath: root, files } };
          }
          if (psb) {
            let entries = psbGitRefreshed ? await psbGitCandidates(false) : await psbGitCandidates(true);
            const id = target.scope.instanceId;
            const sub = target.scope.submodulePath;
            if (!id && !sub) throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', '当前 PSB 远程工作区未检测到可提审的 Git 仓库。');
            const matched = matchPsbGitEntry(entries, id, sub);
            if (!matched.ok) throwReviewError(matched.code, matched.message);
            const { entry } = matched;
            if (entry.changedFilesCount === 0) {
              await diagnoseEmptyPsbGitChanges({
                ...entry,
                targetBranch: target.scope.targetBranch ?? entry.targetBranch,
              });
            }
            const { submodulePath: _ignored, ...restScope } = target.scope;
            return {
              ...target,
              scope: {
                ...restScope,
                instanceId: entry.canonicalId,
                instanceName: redactSubmitCredentials(entry.displayName || entry.repoKey),
                ...(entry.submodulePath !== undefined ? { submodulePath: entry.submodulePath } : {}),
              },
            };
          }
          const id = target.scope.instanceId;
          const bindings = await gitBindings();
          if (!id || !bindings.has(id)) {
            throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', 'The MCPRouter instance is outside the active task.');
          }
          return { ...target, scope: { ...target.scope, instanceName: redactSubmitCredentials(bindings.get(id)!) } };
        },
        hasDesktopWindow: hasDesktopMekaReviewWindow,
        issueConfirmation(target, selection) {
          const binding = confirmationBinding(target);
          if (selection.mode === 'headless_chat_fallback' && hasDesktopMekaReviewWindow()) {
            throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', 'A Desktop window is now available. Confirm this submission there.');
          }
          return confirmations.issue(binding, selection);
        },
        claimConfirmation: (token, target, input) => confirmations.claim(token, confirmationBinding(target), input, hasDesktopMekaReviewWindow()),
        releaseConfirmation: confirmations.release,
        consumeConfirmation(claim) {
          beforeDispatch();
          return confirmations.consume(claim, hasDesktopMekaReviewWindow());
        },
        async p4Exec(input) {
          if (!automation && psb && origin?.originScope?.kind === 'remote_workspace') {
            const ws = await resolveRemoteWorkspaceCtx();
            const hasNumberedChangelist = Boolean(
              input.changelist && input.changelist.trim().toLowerCase() !== 'default',
            );
            const isLegacyControlPlaneRead =
              Boolean(ws) &&
              !ws!.isIsolated &&
              new Set(['status', 'opened', 'diff', 'info', 'client', 'changes', 'describe']).has(input.subcommand) &&
              !(hasNumberedChangelist && input.subcommand !== 'describe');
            if (ws && (ws.isIsolated || isLegacyControlPlaneRead)) {
              return executeIsolatedRemoteP4(input, {
                workspaceId: ws.workspaceId,
                psbSessionId: ws.psbSessionId,
                workspaceRoot: boundPath(),
                isIsolated: ws.isIsolated,
                signal: executionSignal,
                assertCurrent: beforeDispatch,
                readCatalogue: () => ws.service.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId: ws.workspaceId }),
                readRepository: (repositoryId) => ws.service.mekaWorkspaceVcs({ action: 'readRepository', workspaceId: ws.workspaceId, repositoryId }),
                rescanRepository: (repositoryId) => ws.service.mekaWorkspaceVcs({ action: 'rescan', workspaceId: ws.workspaceId, repositoryId }),
                readAgentFileDiff: (repositoryId, filePath) => ws.service.mekaWorkspaceAgentFileDiff(ws.workspaceId, { repositoryId, path: filePath }, executionSignal),
                p4Query: (body) => ws.service.mekaWorkspaceP4Query(ws.workspaceId, body, executionSignal),
                syncWorkspace: (body) => ws.service.mekaWorkspaceSync(ws.workspaceId, body, executionSignal),
                p4FileAction: (body) => ws.service.mekaWorkspaceP4FileAction(ws.workspaceId, body, executionSignal),
                ...(remote && !ws.isIsolated
                  ? { fallbackExec: () => executeRemoteP4(input, { run: remote, workspacePath: boundPath(), signal: executionSignal, headless: false }) }
                  : {}),
              });
            }
          }
          if (psb && remote) {
            return executeRemoteP4(input, { run: remote, workspacePath: boundPath(), signal: executionSignal, headless: Boolean(automation) });
          }
          const { root: directory, subDir } = await localWorkspace(input.workspacePath);
          const files = await resolveWorkspaceFiles(directory, subDir, input.files);
          const cli = await host.cli();
          beforeDispatch();
          return createP4AtomicRunner({ cli, signal, isCurrent: current, authorizedRoot: directory,
            revalidate: async () => { await localWorkspace(directory); } }).execScoped({ ...input, ...(files && { files }), directory });
        },
        async p4Review(input, identity, beginPublication) {
          if (psb && origin?.originScope?.kind === 'remote_workspace') {
            const ws = await resolveRemoteWorkspaceCtx();
            assertIsolatedP4NoNumberedCl(Boolean(ws?.isIsolated), input.changelist);
            const { candidates } = await review.listCandidates({ sessionId, jiraKey: identity.jiraKey, scope: 'remote', refreshRemoteVcs: true }, executionSignal);
            const candidate = matchPsbP4Candidate(candidates.filter(row => row.targetType === 'psb_remote_p4'), input.workspaceId ?? input.workspacePath);
            beforeDispatch();
            return publish(candidate, input.files, input, identity, { changelist: input.changelist ? Number(input.changelist) : undefined,
              updateReviewId: input.updateReviewId, beginPublication });
          }
          const { root: directory, subDir } = await localWorkspace(input.workspacePath);
          const files = await resolveWorkspaceFiles(directory, subDir, input.files);
          const cli = await host.cli();
          beforeDispatch();
          const runner = createP4AtomicRunner({ cli, signal, isCurrent: current, authorizedRoot: directory,
            revalidate: async () => { await localWorkspace(directory); } });
          const { candidates } = await review.listCandidates({ sessionId, jiraKey: identity.jiraKey, scope: 'local', refreshRemoteVcs: false }, signal);
          const candidate = candidates.find(row => row.targetType === 'local_p4' && row.canonicalDir && pathKey(row.canonicalDir) === pathKey(directory));
          if (files && candidate?.vcsState === 'ready' && !candidate.scanErrorDetails) {
            const changed = new Map(candidate.changedFiles.map(file => [file.path, file]));
            const unchecked = files.filter(file => !changed.has(file) || (changed.get(file)?.unopened && changed.get(file)?.action === 'add'));
            const adds = unchecked.length ? await runner.readUnopenedAdds({ directory, paths: unchecked }) : [];
            if (adds.length) {
              throw new SubmitError(toStructuredSubmitError(undefined, {
                code: 'P4_FILES_NOT_OPENED_FOR_ADD', layer: 'p4_cli', stage: 'preflight',
                recoveryStrategy: 'agent_auto',
                summary: 'Selected files exist in the workspace but are not open for Perforce add: ' + adds.slice(0, 10).join(', '),
                cause: { conflictingPaths: adds },
                suggestedActions: ['Run meka_p4_exec with subcommand add or reconcile and the selected file paths, then retry meka_p4_request_review.'],
              }));
            }
          }
          return publish(candidate, files, input, identity, { changelist: input.changelist ? Number(input.changelist) : undefined,
            updateReviewId: input.updateReviewId, beginPublication });
        },
        psbReviewUrl,
        async readP4RevertPreference() {
          const settings = await getMekaP4SettingsService().get();
          beforeDispatch();
          return settings.revertP4AfterShelve;
        },
        async pickReviewInfo(input) {
          await readOrigin();
          const authorized = () => current() && Boolean(owner.dataOwnerId) && getCurrentDbClientSnapshot()?.userId === owner.dataOwnerId;
          if (!authorized()) throwReviewError('MEKA_REVIEW_AUTH_REQUIRED', 'The desktop review account is unavailable.');
          return pickDesktopMekaReviewInfo(sessionId, input, authorized, signal);
        },
        async resolveGitInstance(submodulePath) {
          if (psb) {
            const entries = await loadPsbGitCandidates();
            const normalizedSub = normalizeRelPath(submodulePath);
            if (normalizedSub !== undefined) {
              const bySub = entries.filter(row => row.submodulePath === normalizedSub);
              if (bySub.length === 1) return { instanceId: bySub[0].canonicalId };
            }
            if (entries.length === 1) return { instanceId: entries[0].canonicalId };
            return { instances: toPsbInstances(entries), source: 'psb' as const };
          }
          const bindings = await gitBindings();
          if (bindings.size === 1) return { instanceId: bindings.keys().next().value! };
          return { instances: await namedGitInstances(bindings) };
        },
        async resolveGitExecInstance(explicit, submodulePath) {
          if (psb) {
            const normalizedSub = normalizeRelPath(submodulePath);
            if (explicit === undefined && normalizedSub === undefined) {
              const entries = await psbGitExecCandidates();
              if (entries.some(row => row.submodulePath === undefined)) return { instanceId: directGitId! };
              if (entries.length === 1) {
                const sub = entries[0].submodulePath;
                return { instanceId: directGitId!, ...(sub !== undefined ? { submodulePath: sub } : {}) };
              }
              if (entries.length > 1) {
                const choices = entries.map(row => row.submodulePath || row.displayName).join(', ');
                throwReviewError(
                  'MEKA_REVIEW_INVALID_INPUT',
                  `检测到多个嵌套 Git 子仓库（${choices}）。请先调用 meka_review_lookup(mode: "instances") 查看候选，再传入 instanceId 或 submodulePath。`,
                );
              }
              return { instanceId: directGitId! };
            }
            if (explicit === undefined || explicit === directGitId) {
              return { instanceId: directGitId!, ...(normalizedSub !== undefined ? { submodulePath: normalizedSub } : {}) };
            }
            const entries = await psbGitExecCandidates();
            const matched = matchPsbGitEntry(entries, explicit, normalizedSub);
            if (!matched.ok) {
              throwReviewError(
                matched.code,
                matched.code === 'MEKA_REVIEW_SELECTION_CHANGED'
                  ? 'Git 操作必须在当前 PSB 会话的工作区内执行。'
                  : matched.message,
              );
            }
            const resolvedSubmodule = matched.entry.submodulePath ?? normalizedSub;
            return { instanceId: directGitId!, ...(resolvedSubmodule !== undefined ? { submodulePath: resolvedSubmodule } : {}) };
          }
          if (explicit !== undefined) return { instanceId: explicit, ...(submodulePath !== undefined ? { submodulePath } : {}) };
          if (remoteHostId) return { instanceId: directGitId!, ...(submodulePath !== undefined ? { submodulePath } : {}) };
          const directory = boundPath();
          const entry = path.isAbsolute(directory) ? await workspaceEntry(path.join(directory, '.git')) : null;
          beforeDispatch();
          if (entry?.isDirectory() || entry?.isFile()) {
            return { instanceId: directGitId!, ...(submodulePath !== undefined ? { submodulePath } : {}) };
          }
          return (await gitBindings()).size ? undefined : { instanceId: directGitId!, ...(submodulePath !== undefined ? { submodulePath } : {}) };
        },
        async listGitInstances() {
          if (psb) return toPsbInstances(await loadPsbGitCandidates());
          return namedGitInstances(await gitBindings());
        },
        async listP4Workspaces() {
          if (automation || !psb || origin?.originScope?.kind !== 'remote_workspace') return [];
          let entries = await psbP4Candidates(false);
          if (entries.length === 0) {
            entries = await psbP4Candidates(true);
            if (entries.length > 0) psbP4Cache = Promise.resolve(entries);
          }
          return entries.map(entry => ({
            workspaceId: entry.targetKey,
            name: redactSubmitCredentials(entry.displayName || entry.repoKey),
            repoKey: entry.repoKey,
            ...(entry.repositoryId ? { repositoryId: entry.repositoryId } : {}),
            source: 'psb' as const,
          }));
        },
        async gitExec(input, confirmedDestructive) {
          if (directGitId !== undefined && input.instanceId === directGitId) {
            const isGitFetch = input.action === 'fetch' || (input.action === 'write' && input.subcommand === 'fetch');
            const isGitPull = input.action === 'pull' || (input.action === 'write' && input.subcommand === 'pull');
            if ((isGitFetch || isGitPull) && !automation && psb && origin?.originScope?.kind === 'remote_workspace') {
              if (input.action === 'write' && input.subcommand === 'pull' && !isAllowedGitPullArgs(input.args)) {
                execFailure('MEKA_VCS_INVALID_INPUT', 'Git pull only accepts empty args or ["--ff-only"].');
              }
              const ws = await resolveRemoteWorkspaceCtx();
              if (ws?.isIsolated) {
                if (isGitFetch && input.action === 'write' && input.args && input.args.length > 0) {
                  execFailure(
                    'MEKA_VCS_INVALID_INPUT',
                    '隔离远程工作区的 Git fetch 由控制面托管，暂不支持自定义 args 参数。',
                  );
                }
                if (input.submodulePath) {
                  const normalizedSub = normalizeRelPath(input.submodulePath);
                  const syncAction = isGitFetch ? 'fetch' : 'pull';
                  const catalogue = typeof ws.service.mekaWorkspaceVcs === 'function'
                    ? await ws.service.mekaWorkspaceVcs({ action: 'readCatalogue', workspaceId: ws.workspaceId })
                    : { kind: 'unavailable' as const };
                  beforeDispatch();
                  let fallbackToWorkspaceSync = false;
                  if (catalogue.kind === 'catalogue' && normalizedSub) {
                    const gitRepos = catalogue.repositories.filter(row => row.kind === 'git' && row.available);
                    const repo = gitRepos.find(row =>
                      normalizeRelPath(row.relPath) === normalizedSub || row.id === 'git:' + normalizedSub);
                    const soleMatchingGitRepo = Boolean(repo && gitRepos.length === 1);
                    const canPerRepoSync = Boolean(
                      repo
                      && catalogue.singleRepositorySnapshot === true
                      && Array.isArray(catalogue.repositorySyncActions)
                      && catalogue.repositorySyncActions.includes(syncAction),
                    );
                    if (canPerRepoSync && repo) {
                      const syncOutcome = await ws.service.mekaWorkspaceVcs({
                        action: syncAction,
                        workspaceId: ws.workspaceId,
                        repositoryId: repo.id,
                      });
                      beforeDispatch();
                      if (syncOutcome.kind === 'accepted') {
                        const summary = redactToolOutput(syncOutcome.resultZh || (isGitFetch ? 'Git fetch 完成' : 'Git pull 完成'));
                        return {
                          executed: true,
                          ok: true,
                          exitCode: 0,
                          operationId: syncOutcome.operationId,
                          stdout: summary,
                          stderr: '',
                        };
                      }
                      if (syncOutcome.kind === 'rejected') {
                        const message = redactToolOutput(syncOutcome.errorZh || syncOutcome.resultZh || '远程 Git 同步被拒绝');
                        return { executed: true, ok: false, exitCode: 1, stdout: '', stderr: message };
                      }
                      if (syncOutcome.kind !== 'mekaReadUnsupported') {
                        return { executed: true, ok: false, exitCode: 1, stdout: '', stderr: `远程 Git 同步状态未知（${syncOutcome.kind}）` };
                      }
                      fallbackToWorkspaceSync = soleMatchingGitRepo;
                    } else {
                      fallbackToWorkspaceSync = soleMatchingGitRepo;
                    }
                  } else if (normalizedSub) {
                    let known: PsbGitEntry[] = [];
                    try {
                      known = await loadPsbGitCandidates();
                    } catch (error) {
                      if (executionSignal.aborted) throw error;
                    }
                    beforeDispatch();
                    fallbackToWorkspaceSync = known.length === 1 && known[0].submodulePath === normalizedSub;
                  }
                  if (!fallbackToWorkspaceSync) {
                    execFailure(
                      'MEKA_VCS_INVALID_INPUT',
                      '隔离远程工作区的 Git fetch/pull 由控制面整仓同步，暂不支持指定 submodulePath。',
                    );
                  }
                }
                const syncResult = await ws.service.mekaWorkspaceSync(
                  ws.workspaceId,
                  isGitFetch
                    ? { scope: 'git', gitMode: 'fetch', callerAgentSessionId: ws.psbSessionId }
                    : { scope: 'git', gitMode: 'sync', allowWhileDesktopOpen: true, callerAgentSessionId: ws.psbSessionId },
                  executionSignal,
                );
                beforeDispatch();
                return formatRemoteGitSyncResult(syncResult);
              }
            }
            const execResult = await executeWorkspaceGit(input, { workspacePath: boundPath(), signal: executionSignal,
              assertCurrent: beforeDispatch, remote, headless: Boolean(automation) });
            if (psb && execResult.ok && input.action === 'write' && input.subcommand === 'commit') {
              return {
                ...execResult,
                reviewNote: '注意：PSB Git 提审器仅将工作区未提交改动纳入审查。如需发起 MR 提审，请勿先 commit，或在提审前使用 reset --soft 回到未提交状态。',
              };
            }
            return execResult;
          }
          await authorizeGit(input.instanceId);
          const target = { instanceId: input.instanceId, submodulePath: input.submodulePath };
          switch (input.action) {
            case 'read': return router.execRead({ ...target, subcommand: input.subcommand, args: input.args, timeoutMs: input.timeoutMs });
            case 'write':
              if (input.subcommand === 'pull') {
                execFailure('GIT_PULL_UNSUPPORTED_ON_MCPR', '当前 MCPRouter 实例不支持直接 pull；请先执行 meka_git_exec(action: "fetch")，再执行 meka_git_exec(action: "write", subcommand: "merge", args: ["--ff-only", "@{upstream}"])。');
              }
              return router.execWrite({ ...target, subcommand: input.subcommand, args: input.args, timeoutMs: input.timeoutMs, confirmedDestructive });
            case 'preview': return router.preview(target);
            case 'status': return router.status(target);
            case 'fetch': return router.fetch(target);
            case 'pull':
              execFailure('GIT_PULL_UNSUPPORTED_ON_MCPR', '当前 MCPRouter 实例不支持直接 pull；请先执行 meka_git_exec(action: "fetch")，再执行 meka_git_exec(action: "write", subcommand: "merge", args: ["--ff-only", "@{upstream}"])。');
              break;
            case 'diff': return router.diff({ ...target, baseRef: input.baseRef, headRef: input.headRef, paths: input.paths, mode: input.mode });
            case 'compare': return router.compare({ ...target, targetBranch: input.targetBranch });
          }
        },
        async gitReview(input, identity, beginPublication) {
          if (psb || input.instanceId.startsWith('psb:') || input.instanceId.startsWith('psb-proj:')) {
            if (!psb) throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', 'The PSB Git repository is outside the active task.');
            let entries = await loadPsbGitCandidates();
            let resolved = matchPsbGitEntry(entries, input.instanceId, input.submodulePath);
            if (!resolved.ok && !psbGitRefreshed) {
              entries = await psbGitCandidates(true);
              resolved = matchPsbGitEntry(entries, input.instanceId, input.submodulePath);
            }
            if (!resolved.ok) throwReviewError(resolved.code, resolved.message);
            const { entry } = resolved;
            const { candidates } = await review.listCandidates({ sessionId, jiraKey: identity.jiraKey, scope: 'remote', refreshRemoteVcs: true });
            const psbCandidates = candidates.filter(row => row.targetType === 'psb_remote_git');
            let matched = psbCandidates.filter(row =>
              row.targetKey === entry.targetKey && (row.repositoryId ?? undefined) === entry.repositoryId);
            if (matched.length === 0) {
              matched = psbCandidates.filter(row => psbCanonicalId(row) === entry.canonicalId);
            }
            if (matched.length === 0 && entry.submodulePath !== undefined) {
              matched = psbCandidates.filter(row =>
                psbSubmodulePath(row) === entry.submodulePath && row.repoKey === entry.repoKey);
            }
            if (matched.length !== 1) {
              const available = psbCandidates.map(row =>
                `${redactSubmitCredentials(row.displayName || row.repoKey)} (${psbCanonicalId(row)})`).join('；');
              throwReviewError('MEKA_REVIEW_SELECTION_CHANGED', matched.length > 1
                ? `检测到多个匹配的 PSB Git 仓库（${available}），请重新发现后重试。`
                : available
                  ? `未在当前 PSB 会话中找到对应的可提审 Git 仓库（目标 ${redactSubmitCredentials(entry.canonicalId)}）。当前可用仓库：${available}`
                  : '未在当前 PSB 会话中找到对应的可提审 Git 仓库，请重新扫描后重试。');
            }
            if (matched[0].changedFiles.length === 0) {
              await diagnoseEmptyPsbGitChanges({
                displayName: matched[0].displayName,
                repoKey: matched[0].repoKey,
                submodulePath: psbSubmodulePath(matched[0]) ?? entry.submodulePath,
                branch: matched[0].branch,
                targetBranch: input.targetBranch ?? matched[0].targetBranch,
              });
            }
            return publish(matched[0], input.paths, input, identity, { targetBranch: input.targetBranch, beginPublication });
          }
          await authorizeGit(input.instanceId);
          const extraRemoteProjectIds = [input.instanceId];
          const { candidates } = await review.listCandidates({ sessionId, jiraKey: identity.jiraKey, refreshRemoteVcs: true,
            filterRemoteProjectId: input.instanceId, extraRemoteProjectIds });
          await authorizeGit(input.instanceId);
          const targetKey = 'mcpr:' + input.instanceId + (input.submodulePath ? '#' + input.submodulePath : '');
          return publish(candidates.find(row => row.targetType === 'mcpr_remote_git' && row.targetKey === targetKey), input.paths, input, identity,
            { targetBranch: input.targetBranch, beginPublication }, extraRemoteProjectIds);
        },
        jira: input => review.searchJira({ ...input, sessionId }),
        reviewers: () => review.listNativeReviewers({ sessionId }),
        status: input => lookupMekaReviewStatus(input, route => request(route, ctx), psbReviewUrl),
        async diagnose(input) {
          const { markdown: _, ...report } = await collectMekaReviewDiagnostics(
            { sessionId, runId: input.runId, jiraKey: input.jiraKey }, current, { signal, compact: true },
          );
          return { report };
        },
        async confirmGitWrite(input) {
          const direct = directGitId !== undefined && input.instanceId === directGitId;
          let reviewTitle = psb ? 'PSB Git 工作区' : '本地 Git 工作区';
          if (direct) {
            if (automation && remote) {
              await requireWritableReviewWorkspace(remote, executionSignal);
              const state = resolveGhostFsSessionSnapshot(getSession, sessionId, sessionInstanceId);
              if (state?.permissionMode === 'bypassPermissions' && !state.planModeEnabled && state.isCurrent?.() === true) return true;
            }
          } else {
            await authorizeGit(input.instanceId);
            const bindings = await gitBindings();
            const [instance] = await namedGitInstances(new Map([[input.instanceId, bindings.get(input.instanceId)!]]));
            reviewTitle = instance.name === input.instanceId ? '远程 Git 仓库' : instance.name;
          }
          const quote = (value: string) => /^[\w./:@+=-]+$/u.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
          const command = ['git', ...(input.submodulePath ? ['-C', input.submodulePath] : []), input.subcommand, ...input.args ?? []];
          const response = await requestDesktopMekaReviewActionConfirm({
            reviewAction: 'approve_high_risk', sessionId, title: direct && !psb ? '确认本地 Git 操作' : '确认远程 Git 操作',
            reviewTitle,
            description: redactSubmitCredentials(command.map(quote).join(' ')),
            confirmLabel: '确认执行', tone: 'warning',
          }, executionSignal);
          return !response.cancelled;
        },
        async unity(input) {
          if (remoteHostId && !psb) execFailure('MEKA_UNITY_REMOTE_UNSUPPORTED', '当前远程会话不支持 PSB Unity 工具。');
          const workspaceId = origin?.originScope.kind === 'remote_workspace' ? origin.originScope.workspaceId : undefined;
          return executeMekaUnity(input, {
            workspacePath: boundPath(),
            signal: executionSignal,
            assertCurrent: beforeDispatch,
            resolvePlugin: findUnity,
            remote,
            headless: Boolean(automation),
            ...(psb && workspaceId
              ? {
                  workspaceId,
                  ensureWorkspaceAccess: id => getPsbRemoteService().ensureWorkspaceAccess(id),
                }
              : {}),
          });
        },
        async exec(input) {
          const session = getSession(sessionId);
          const permissions = resolveGhostFsSessionSnapshot(getSession, sessionId, sessionInstanceId);
          const check = () => {
            beforeDispatch();
            if (!session || !permissions || permissions.isCurrent?.() !== true ||
                session.getStatus() !== 'active' || session.hasStartedClosing() || (session.remoteHostId ?? undefined) !== remoteHostId) {
              execFailure('MEKA_EXEC_SESSION_REQUIRED', '当前会话或其权限已变更，无法执行命令。');
            }
            if (permissions.planModeEnabled || permissions.permissionMode === 'plan') {
              execFailure('MEKA_EXEC_PLAN_MODE', '计划模式不允许执行通用命令。');
            }
          };
          check();
          const workspacePath = permissions!.workingDir;
          if (!workspacePath) execFailure('MEKA_EXEC_CWD_DENIED', '当前会话没有绑定的工作区。');
          return executeMekaCommand(input, { workspacePath, signal: executionSignal, remote,
            assertCurrent: check,
            async authorize(details) {
              check();
              const mode = permissions!.permissionMode;
              if (mode === 'bypassPermissions') return;
              if (mode === 'auto' && permissions!.reviewAction) {
                const decision = await permissions!.reviewAction(toolAutoReviewAction('meka_exec', details));
                check();
                if (decision.verdict === 'allow') return;
                if (decision.verdict === 'block') execFailure('MEKA_EXEC_PERMISSION_DENIED', decision.reason ?? '自动审批拒绝执行此命令。');
              }
              const confirmation = { kind: 'permission' as const, requestId: randomUUID(), toolName: 'meka_exec', input: details,
                title: '确认执行工作区命令', description: details.command ?? JSON.stringify(details.argv),
                metadata: { hostOwnedConfirmation: 'meka_exec' } };
              const decision = await session!.runHostInteraction(confirmation, () =>
                requestHostInteraction(session!, confirmation, AbortSignal.any([executionSignal, AbortSignal.timeout(300_000)])));
              check();
              if (decision.kind !== 'permission' || decision.behavior !== 'allow') {
                execFailure('MEKA_EXEC_PERMISSION_DENIED', '命令执行未获批准。');
              }
            } });
        },
      };
    },
  };
  setMekaSubmitRuntimePorts(ports);
  return () => { stop(); setMekaSubmitRuntimePorts(null); reset(); };
}

const hostDiagnostics: HostDiagnosticsCoreDeps = {
  runtime: 'desktop', getAppVersion: () => app.getVersion(), getLogDir, getCurrentMainLogPath,
  getMainLogHealth: () => getLogStreamHealth().main,
  listInstalledGhosts: () => getGhostManager().list(),
  getNodeDiagnostics: () => getGhostNodeRuntimeBroker().getDiagnosticsSnapshot(),
  getRuntimeStates: () => getGhostRuntimeStates(),
};

async function probeGitLab(assertCurrent: () => void, signal: AbortSignal): Promise<MekaReviewConnectivityHealth['gitlab']> {
  const configured = listMekaGitlabCredentialHosts();
  const cliHosts = await glabCliTokenSource.listLoggedInHosts();
  const hosts = [...new Set([...configured, ...cliHosts])];
  const results = await Promise.all(hosts.slice(0, 4).map(async host => {
    const url = URL.parse('https://' + host);
    if (!url || url.host !== host.toLowerCase() || url.pathname !== '/' || url.search || url.hash || url.username || url.password) return 'unverified';
    signal.throwIfAborted();
    assertCurrent();
    const token = resolveMekaGitlabToken(host);
    const cli = token ? null : await glabCliTokenSource.readTokenDetailed(host);
    const credential = token ?? (cli?.ok ? cli.token : null);
    if (!credential) return 'auth_required';
    signal.throwIfAborted();
    assertCurrent();
    try {
      const response = await fetch(new URL('/api/v4/user', url), {
        headers: { Authorization: 'Bearer ' + credential }, credentials: 'omit', redirect: 'manual', cache: 'no-store', signal,
      });
      try {
        if (response.status === 401 || response.status === 403) return 'auth_required';
        return response.ok ? 'authenticated' : 'unverified';
      } finally { mekaCancelResponse(response); }
    } catch {
      return 'unverified';
    }
  }));
  assertCurrent();
  if (results.includes('auth_required')) return 'auth_required';
  return results.length > 0 && results.length === hosts.length && results.every(status => status === 'authenticated') ? 'authenticated' : 'unverified';
}

export async function collectMekaReviewDiagnostics(input: MekaReviewDiagnosticsRequest, authorized: () => boolean, options: {
  shared?: boolean; allowGuestHostLogs?: true; pluginSnapshot?: MekaReviewPluginSnapshot; signal?: AbortSignal; scanAccessScope?: string;
  compact?: boolean; getAutoReviewRuntimeSnapshot?: () => MekaAutoReviewDiagnosticStatus | null;
} = {}) {
  const owner = getCurrentDbClientSnapshot();
  const account = getActiveAppSession();
  const request = options.shared ? { sessionId: input.sessionId, includeLogs: options.allowGuestHostLogs === true && input.includeLogs === true } : input;
  const access = () => request.sessionId && owner ? readSessionCollabAccessMode(ownerScopedUserDataPath(), request.sessionId) : undefined;
  const current = () => {
    const mode = options.shared ? access() : undefined;
    const active = getActiveAppSession();
    return authorized() && !isAppSessionBoundaryPending() && getCurrentDbClientSnapshot() === owner &&
      active.generation === account.generation && active.dataOwnerId === account.dataOwnerId &&
      (!options.shared || mode === 'free' || mode === 'exclusive');
  };
  const assertCurrent = () => { if (!current()) throwReviewError('MEKA_REVIEW_UNAVAILABLE'); };
  assertCurrent();
  const host = createMekaReviewWorkspaceHost(current, owner);
  let origin: ReturnType<typeof host.readOrigin> | undefined;
  const readOrigin: typeof host.readOrigin = sessionId => sessionId === request.sessionId
    ? (origin ??= host.readOrigin(sessionId)) : host.readOrigin(sessionId);
  const review = createReviewService(options.shared ? current : undefined, undefined, readOrigin, options.scanAccessScope);
  const psb = reviewPsbAccess();
  const psbScope = readMekaPsbModelScope(psb);
  const endpoint = resolvePsbEndpoint();
  try {
    let p4ClientDetails: { resolvedClient?: string; autoResolved: boolean } | undefined;
    const engine = createMekaReviewDiagnosticsService({
      getAutoReviewRuntimeSnapshot: options.getAutoReviewRuntimeSnapshot && (() => {
        assertCurrent();
        return options.getAutoReviewRuntimeSnapshot!();
      }),
      hostDiagnostics: !options.shared || options.allowGuestHostLogs ? hostDiagnostics : undefined,
      mcprAndGit: async (_, signal) => {
        const [mcpr, gitlab] = await Promise.allSettled([
          getMekaRouterService().getPluginCapabilityStatus(),
          probeGitLab(assertCurrent, signal),
        ]);
        assertCurrent();
        return { mcpr: mcpr.status === 'fulfilled' ? mcpr.value.remote : 'unavailable',
          gitlab: gitlab.status === 'fulfilled' ? gitlab.value : 'unverified' };
      },
      aiScopeAnalysis: () => {
        assertCurrent();
        if (options.shared && !options.scanAccessScope) return [];
        return listMekaReviewScopeTranscripts(request.sessionId, options.shared ? 'shared:' + options.scanAccessScope : 'local');
      },
      async environment(_, signal) {
        const start = performance.now();
        const auth = getAuthState();
        const [health, token] = await Promise.allSettled([
          (async () => {
            const traceId = createMekaTraceId();
            const response = await observeMekaPsbRequest('psb-health', traceId,
              () => fetch(endpoint.origin + '/api/health', { credentials: 'omit', redirect: 'manual', signal, cache: 'no-store',
                headers: { 'X-Meka-Trace-Id': traceId } }), { sessionId: request.sessionId, signal });
            try {
              const version = response.ok ? mekaObject(await mekaReadJson(response, 4096))?.version : undefined;
              return { reachable: response.ok, statusCode: response.status, version };
            } finally { mekaCancelResponse(response); }
          })(),
          'key' in psbScope ? readMekaPsbModelToken(psb, psbScope, PSB_REVIEW_CONNECTION_PLUGIN_SLUG) : undefined,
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
        let reviewScope: NonNullable<Awaited<ReturnType<typeof readOrigin>>>['originScope']['kind'] | undefined;
        let canStartReview: boolean | undefined;
        void readOrigin(sessionId).then(session => {
          eligible = Boolean(session && (!options.shared || session.originScope.kind !== 'remote_project'));
          reviewScope = session?.originScope.kind === 'remote_mcpr_project' ? 'remote_project' : session?.originScope.kind;
        }, () => { eligible = false; });
        void review.availability({ sessionId }).then(result => { canStartReview = result.available; });
        const snapshot = () => ({ sessionId, eligible, canStartReview, reviewScope, collabAccessMode: access() });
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
      p4Cli: async (_, signal) => {
        let source: 'override' | 'bundled' | 'system' | undefined;
        try {
          const session = request.sessionId ? await readOrigin(request.sessionId).catch(() => null) : null;
          if (request.sessionId && session?.originScope.kind !== 'local_session') return { status: 'skipped', data: null };
          signal.throwIfAborted();
          const profile = await host.cli();
          if (!profile) return { found: false };
          source = profile.source;
          const workspace = session?.workingDir;
          const executable = await trustedExecutable(profile, workspace ?? host.journalDirectory);
          signal.throwIfAborted();
          assertCurrent();
          const [version, client] = await Promise.all([
            new Promise<string>((resolve, reject) => {
              execFile(executable, ['-V'], { cwd: path.dirname(executable), env: profile.env, signal, windowsHide: true, maxBuffer: 8192 },
                (error, output) => error ? reject(new Error('无法检测本机 P4 版本。')) : resolve(output.match(/Rev\. [^\r\n]+/u)?.[0] ?? 'unknown'));
            }),
            workspace && !options.shared ? createP4AtomicRunner({ cli: profile, authorizedRoot: workspace, isCurrent: current, signal })
              .resolveWorkspaceClient({ directory: workspace }) : undefined,
          ]);
          signal.throwIfAborted();
          assertCurrent();
          if (client) {
            const name = client.resolvedClient;
            const safeName = /^[a-z0-9_.-]{1,128}$/iu.test(name) &&
              !/(?:sk-|eyJ|gh[pousr]_|github_pat_|xox[bpars]-|AKIA)|[a-z0-9]{32,}/iu.test(name);
            p4ClientDetails = { resolvedClient: safeName ? name : undefined, autoResolved: client.autoResolved };
          }
          return { found: true, source, version,
            ...(!options.shared && { configured: Boolean(client || (profile.env.P4PORT && profile.env.P4CLIENT)) }) };
        } catch (error) {
          if (error instanceof P4CliDiagnostic) return { status: 'partial', data: { found: error.code !== 'P4_CLI_NOT_FOUND', source,
            errorCode: error.code, ...(options.shared && { error: '暂时无法检测本机 P4。' }) }, error: error.message };
          throw error;
        }
      },
      pluginRuntime: async (_, signal) => {
        const snapshotSignal = AbortSignal.any([signal, AbortSignal.timeout(1_450)]);
        const [runtime, snapshot] = await Promise.all([readPluginRuntimeDiagnostics(hostDiagnostics),
          options.shared ? undefined : options.pluginSnapshot ?? requestMekaWorkspaceDiagnosticsSnapshot(current, snapshotSignal)]);
        const plugins = runtime.plugins.filter(plugin => mekaDiagnosticPluginId(plugin.id));
        const workspacePlugins = plugins.filter(plugin => isMekaWorkspaceGhostId(plugin.id));
        assertCurrent();
        return { ...runtime, plugins, duplicateInstall: workspacePlugins.length > 1, installed: workspacePlugins.length > 0,
          snapshot: snapshot ? { ...snapshot, ready: true, polling: snapshot.polling?.active, lastPollAt: snapshot.polling?.lastTickAt,
            lastError: snapshot.polling?.lastError, consecutiveFailures: snapshot.polling?.consecutiveFailures,
            events: snapshot.recentEvents?.map(event => ({ ...event, action: event.kind })),
            ownedRuns: snapshot.activeRuns?.map(run => ({ ...run, journalStep: run.localJournalStage })),
          } : { ready: false } };
      },
      async psbRuns(_, signal) {
        if (!request.sessionId && !request.runId && !request.jiraKey) return null;
        if (!('key' in psbScope)) return { authenticated: false };
        const scope = psbScope;
        async function read(route: string) {
          signal.throwIfAborted();
          assertCurrent();
          const url = new URL(route, endpoint.origin);
          const traceId = createMekaTraceId();
          const response = await observeMekaPsbRequest('psb-diagnostic-runs', traceId,
            () => requestMekaPsbWithRefresh(psb, scope, url, signal, assertCurrent, undefined, traceId), { sessionId: request.sessionId, signal });
          if (!response) throwReviewError('MEKA_REVIEW_AUTH_REQUIRED');
          try {
            if (mekaBearerHttpFailure(response, url)) throw new Error('读取 PSB 诊断信息失败（状态码 ' + response.status + '）。');
            return mekaObject(mekaObject(await mekaReadJson(response, 512 * 1024))?.data);
          } finally { mekaCancelResponse(response); }
        }
        const detail = async (runId: string) => {
          const data = await read('/api/auto-review/runs/' + encodeURIComponent(runId));
          return readPsbReviewResponse('psb_diagnostic_run', request.sessionId, reader => {
            const detail = reader.require(diagnosticRunDetail, data);
            const run = reader.value(diagnosticRun.nullish(), detail.run, 'run');
            const history = reader.value(z.array(z.unknown()).nullish(), detail.history, 'history');
            return run?.id === runId ? { ...run, auditEvents: history?.slice(-10) ?? [] } : null;
          });
        };
        if (request.runId) return { reachable: true, authenticated: true, runs: [await detail(request.runId)].filter(Boolean) };
        const query = new URLSearchParams({ limit: '3' });
        if (request.sessionId) query.set('sessionId', request.sessionId);
        if (request.jiraKey) query.set('jiraKey', request.jiraKey);
        const data = await read('/api/auto-review/runs?' + query);
        const runs = readPsbReviewResponse('psb_diagnostic_runs', request.sessionId, reader => {
          const { items } = reader.require(diagnosticRunList, data);
          return reader.items(items, 'items', (row, field) => reader.value(diagnosticRun, row, field)).slice(0, 3);
        });
        return { reachable: true, authenticated: true, runs: options.shared ? runs : await Promise.all(runs.map(async run =>
          await detail(run.id).catch(() => null) ?? run)) };
      },
    });
    const report = await engine.collect(request, { scope: options.shared ? 'shared_guest' : 'local', signal: options.signal, compact: options.compact,
      allowGuestHostLogs: options.allowGuestHostLogs });
    assertCurrent();
    if (!options.shared && p4ClientDetails && report.sections.p4Cli.status === 'ok' && report.sections.p4Cli.data) {
      Object.assign(report.sections.p4Cli.data, p4ClientDetails);
    }
    return report;
  } finally { review.dispose(); }
}
const operation = <T>(schema: z.ZodType<T>, invoke: (service: ReviewService, input: T) => Promise<unknown>) => ({
  parse(raw: unknown): T { return schema.parse(raw); },
  call(service: ReviewService, raw: unknown) { return invoke(service, this.parse(raw)); },
});
const operations = {
  availability: operation(availability, (service, input) => service.availability(input)),
  'search-jira': operation(search, (service, input) => service.searchJira(input)),
  'list-reviewers': operation(reviewers, (service, input) => service.listReviewers(input)),
  'list-candidates': operation(candidates, (service, input) => service.listCandidates(input)),
  'list-addable-repos': operation(addableRepos, (service, input) => service.listAddableRepos(input)),
  'add-repo': operation(addRepo, (service, input) => service.addRepo(input)),
  'unshelve-review': operation(unshelve, (service, input) => service.unshelveReview(input)),
  'scan-repo': operation(scanRepo, (service, input) => service.scanRepo(input)),
  'read-file-diff': operation(diff, (service, input) => service.readFileDiff(input)),
  'analyze-scope': operation(analyze, (service, input) => service.analyzeScope(input)),
  cancel: operation(cancel, (service, input) => service.cancel(input)),
  'submit-batch': operation(batch, (service, input) => service.submitBatch(input)),
  diagnose: operation(diagnostics, async (service, input) => {
    if (!service.diagnose) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
    return service.diagnose(input);
  }),
} satisfies Record<SharedMekaReviewProxyAction, { call(service: ReviewService, raw: unknown): Promise<unknown> }>;

async function observeReviewCall<T>(source: 'ipc' | 'shared-proxy', action: string, sessionId: unknown, call: () => Promise<T>) {
  const start = performance.now();
  const record = (ok: boolean, errorCode?: string, message?: string, timedOut = false, includeSession = true, cancelled = false) => recordMekaReviewEvent({
    ts: new Date().toISOString(), source, action, durationMs: Math.round(performance.now() - start), ok, errorCode, message, timedOut, cancelled,
    sessionId: includeSession && typeof sessionId === 'string' ? sessionId : undefined,
  });
  try {
    const result = await reviewRequestSession.run(typeof sessionId === 'string' ? sessionId : undefined, call);
    const status = mekaObject(result);
    const cancelled = action !== 'cancel' && status?.cancelled === true;
    const timedOut = !cancelled && (status?.timedOut === true || status?.reason === 'timeout');
    const errorCode = action === 'analyze-scope' ? analyzeErrorCode.safeParse(status?.errorCode).data
      : safePsbCode(status?.errorCode ?? status?.code);
    record(cancelled || (status?.ok !== false && status?.available !== false && status?.accepted !== false && !timedOut),
      cancelled ? 'ABORTED' : errorCode, safeReviewText(status?.message) || undefined, timedOut, true, cancelled);
    return result;
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issues = error.issues.slice(0, 8).map(issue => {
        const field = issue.path.map((segment, index) => issue.path[index - 1] === 'expectedRevisions' || issue.path[index - 1] === 'perRunMergeOptions'
          ? '?' : typeof segment === 'number' || typeof segment === 'string' &&
          /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(segment) ? String(segment) : '?').join('.');
        return (field || '<input>') + ': ' + safeReviewText(issue.message, 256);
      });
      log.warn('Review IPC validation failed', { action, issues });
      record(false, 'MEKA_REVIEW_INVALID_INPUT', issues.join(', '), false, false);
      const message = issues.join('\n');
      throwReviewError('MEKA_REVIEW_INVALID_INPUT', message, { structuredError: toStructuredSubmitError(undefined, {
        code: 'MEKA_REVIEW_INVALID_INPUT', layer: 'host_ipc', stage: 'prepare', summary: message,
      }) });
    }
    const row = mekaObject(error);
    const errorCode = row?.code;
    if (row?.name === 'AbortError' || (errorCode === 'MEKA_REVIEW_UNAVAILABLE' &&
        row?.message === '[MEKA_REVIEW_UNAVAILABLE] ' + cancelledReviewMessage)) {
      record(true, 'ABORTED', undefined, false, true, true);
      throw error;
    }
    const code = isMekaReviewOwnerApprovalErrorCode(errorCode) ? errorCode : reviewErrorCode(errorCode);
    const timedOut = code === 'MEKA_REVIEW_TIMEOUT' || row?.name === 'TimeoutError';
    if (action === 'analyze-scope') {
      record(false, code ?? 'MEKA_REVIEW_INTERNAL', undefined, timedOut);
      throw error;
    }
    const upstreamCodes = [safePsbCode(row?.psbCode), safePsbCode(row?.detailsCode)].filter(Boolean);
    const summary = readStructuredSubmitError(error)?.summary ?? submitErrorMessage(error);
    record(false, code ?? 'MEKA_REVIEW_INTERNAL', [summary, ...upstreamCodes].filter(Boolean).join(' ') || undefined, timedOut);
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

export async function invokeMekaReviewService(service: ReviewService, action: SharedMekaReviewProxyAction, input: unknown) {
  const sessionId = mekaReviewActionSessionId(action, mekaObject(input) ?? {});
  return observeReviewCall('shared-proxy', action, sessionId, async () => {
    try { return await operations[action].call(service, input); }
    catch (error) {
      if (error instanceof z.ZodError) throw error;
      rethrowReviewError(error);
    }
  });
}

async function invokeSharedReviewService(service: ReviewService, action: SharedMekaReviewProxyAction, input: unknown) {
  try { return await invokeMekaReviewService(service, action, input); }
  catch (error) {
    const details = sharedSubmitError(readStructuredSubmitError(error));
    if (!(error instanceof Error) || !details) throw error;
    const code = mekaObject(error)?.code;
    const message = typeof code === 'string' ? '[' + code + '] ' + details.summary : details.summary;
    throw Object.assign(new Error(serializeSubmitErrorMessage(message, details)), { code, details });
  }
}

export { setAutoReviewDiagnosticsSnapshotProvider } from './mekaReviewDiagnosticsService.js';

export function registerMekaReviewSubmitIpc({ getAutoReviewRuntimeSnapshot }: {
  getAutoReviewRuntimeSnapshot?: () => MekaAutoReviewDiagnosticStatus | null;
} = {}): void {
  const disposeNativeVcs = createNativeVcsRuntime();
  const unsubscribeAutomationStatus = subscribeMekaAutoReviewStatus(status => {
    const scope = activeOwnerScopeKey();
    notifyMekaWorkspaceReviewSubmitted(() => !isAppSessionBoundaryPending() && activeOwnerScopeKey() === scope,
      toMekaAutoReviewPanelReadinessUpdate(status));
  });
  setMekaReviewDiagnosticsCollector((input, authorized, options) =>
    collectMekaReviewDiagnostics(input, authorized, { ...options, getAutoReviewRuntimeSnapshot }));
  const sharedServices = new Set<ReviewService>();
  const diagnosticRequests = new Map<string, AbortController>();
  const activeSenders = new Map<WebContents, { callbacks: Set<() => void>; remove: () => void; abort: () => void }>();
  let quitting = false;
  function watchSender(sender: WebContents, cleanup: () => void) {
    let entry = activeSenders.get(sender);
    if (!entry) {
      const callbacks = new Set<() => void>();
      const remove = () => {
        activeSenders.delete(sender);
        sender.removeListener('destroyed', abort);
        sender.removeListener('render-process-gone', abort);
        sender.removeListener('did-start-navigation', onNavigation);
      };
      const abort = () => {
        remove();
        for (const callback of callbacks) callback();
        callbacks.clear();
      };
      const onNavigation = (details: { isMainFrame?: boolean; isSameDocument?: boolean }, _url?: string, isInPlace?: boolean, isMainFrame?: boolean) => {
        if ((details.isMainFrame ?? isMainFrame) && !(details.isSameDocument ?? isInPlace)) abort();
      };
      sender.once('destroyed', abort);
      sender.once('render-process-gone', abort);
      sender.on('did-start-navigation', onNavigation);
      entry = { callbacks, remove, abort };
      activeSenders.set(sender, entry);
    }
    entry.callbacks.add(cleanup);
    return () => {
      entry.callbacks.delete(cleanup);
      if (!entry.callbacks.size && activeSenders.get(sender) === entry) entry.remove();
    };
  }
  app.once('before-quit', () => {
    unsubscribeAutomationStatus();
    disposeNativeVcs();
    quitting = true;
    for (const sender of activeSenders.values()) sender.abort();
    for (const instance of sharedServices) instance.dispose();
    abortAllActiveP4Processes();
  });
  const gate = createDesktopMekaReviewOwnerApprovalGate(getDeepLinkMainWindow);
  setSharedMekaReviewServicePorts({
    create: async (current, assertCanSubmit, context) => {
      if (quitting) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      const created = createReviewService(current, assertCanSubmit, undefined, undefined, { context, gate });
      const instance = { ...created, dispose() { sharedServices.delete(instance); created.dispose(); } };
      sharedServices.add(instance);
      return instance;
    },
    invoke: invokeSharedReviewService,
    invokeRepoApprovalAction: invokeSharedReviewService,
  });
  const services = new WeakMap<WebContents, ReviewService>();
  const pending = new WeakMap<WebContents, Map<string, AbortController>>();
  function service(event: IpcMainInvokeEvent) {
    const { sender } = event;
    let instance = services.get(sender);
    if (!instance) {
      const created = createReviewService();
      services.set(sender, created);
      watchSender(sender, () => { services.delete(sender); created.dispose(); });
      instance = created;
    }
    return instance;
  }
  async function proxy(event: IpcMainInvokeEvent, deviceId: string, action: SharedMekaReviewProxyAction, input: Record<string, unknown>) {
    if (parseSharedTaskPeer(deviceId)?.role !== 'host' || !getAppCapabilities().canUseDeviceLink)
      throwReviewError('MEKA_REVIEW_INVALID_INPUT');
    const owner = getCurrentDbClientSnapshot();
    const epoch = getRemoteLinkCloseEpoch(deviceId);
    const account = getActiveAppSession();
    const assertCurrent = (cancelling = false) => {
      const active = getActiveAppSession();
      if (!owner || getCurrentDbClientSnapshot() !== owner || (event.sender.isDestroyed() && !cancelling) ||
          active.dataOwnerId !== account.dataOwnerId || active.generation !== account.generation || getRemoteLinkCloseEpoch(deviceId) !== epoch)
        throwReviewError('MEKA_REVIEW_UNAVAILABLE');
    };
    const send = async (remoteAction: SharedMekaReviewProxyAction, sessionId: string, args: Record<string, unknown>, signal: AbortSignal,
      requestTimeoutMs?: number) => {
      const assertDispatch = () => { signal.throwIfAborted(); assertCurrent(remoteAction === 'cancel'); };
      assertDispatch();
      const result = await remoteInvoke(deviceId, MCP_APPS_INVOKE, [sessionId, { op: SHARED_MEKA_REVIEW_PROXY_OP, action: remoteAction, input: args }],
        { preSend: assertDispatch, beforeDispatch: assertDispatch, noResultCache: true, ...(requestTimeoutMs !== undefined && { requestTimeoutMs }) });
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
    if (typeof sessionId !== 'string') throwReviewError('MEKA_REVIEW_UNAVAILABLE', '共享提审需要指定任务。');
    const requestingHostLogs = action === 'diagnose' && input.includeLogs === true;
    if ((requestingHostLogs || action === 'unshelve-review') && input.ownerApprovalRequested !== true) {
      throw createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_REQUIRED');
    }
    if (action === 'diagnose' && !requestingHostLogs) {
      assertCurrent();
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(14_000)]);
      const unwatch = watchSender(event.sender, () => controller.abort());
      try {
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
          controller.signal.throwIfAborted();
          assertCurrent();
          errorCode = signal.aborted ? 'MEKA_REVIEW_TIMEOUT' : reviewErrorCode(mekaObject(error)?.code) ?? 'MEKA_REVIEW_UNAVAILABLE';
          return createMekaReviewDiagnosticsService({}).collect({}, { scope: 'shared_guest' });
        });
        const result = addGuestDiagnostics(await local, report, errorCode);
        controller.signal.throwIfAborted();
        assertCurrent();
        return result;
      } finally { unwatch(); }
    }
    const controller = new AbortController();
    if (key) {
      if (!requests) { requests = new Map(); pending.set(event.sender, requests); }
      if (requests.has(key)) throwReviewError('MEKA_REVIEW_INVALID_INPUT', '该提审请求已在执行。');
      requests.set(key, controller);
    }
    const requestId = randomUUID();
    const unwatch = watchSender(event.sender, () => controller.abort());
    try {
      if (requestingHostLogs) {
        const timeout = SHARED_MEKA_REVIEW_LOG_APPROVAL_TIMEOUT_MS;
        const report = await runMekaReviewRequest('diagnose', controller, controller.signal, () => send('diagnose', sessionId,
          { sessionId, requestId, includeLogs: true, ownerApprovalRequested: true }, controller.signal, timeout), undefined, timeout) as MekaReviewDiagnosticsReport;
        if (report?.schemaVersion !== 1 || report.scope !== 'shared_guest') throwReviewError('MEKA_REVIEW_UNAVAILABLE');
        return report;
      }
      const args = action === 'availability' ? input : { ...input, requestId };
      const timeout = action === 'unshelve-review' ? SHARED_MEKA_REVIEW_UNSHELVE_TIMEOUT_MS : action === 'list-addable-repos' || action === 'add-repo' ||
        action === 'submit-batch'
        ? resolveRemoteInvokeTimeoutMs(MCP_APPS_INVOKE, [sessionId, { op: SHARED_MEKA_REVIEW_PROXY_OP, action }]) : undefined;
      return await runMekaReviewRequest(action, controller, controller.signal, () =>
        send(action, sessionId, args, controller.signal, action === 'unshelve-review' ? timeout : undefined),
        action === 'scan-repo' && input.mode === 'reconcile' ? 'reconcile' : undefined, timeout);
    } catch (error) {
      if (controller.signal.aborted && action !== 'availability') {
        const cancellation = new AbortController();
        void runMekaReviewRequest('cancel', cancellation, cancellation.signal, () => send('cancel', sessionId,
          { requestId }, cancellation.signal)).catch(() => {});
        if (action === 'analyze-scope' && controller.signal.reason?.name === 'AbortError') {
          return { ok: false, cancelled: true, errorCode: 'ABORTED', repos: [] };
        }
        if (input.ownerApprovalRequested === true && controller.signal.reason?.name === 'AbortError') {
          rethrowReviewError({ code: 'MEKA_REVIEW_APPROVAL_CANCELLED' });
        }
        if (requestingHostLogs && mekaObject(error)?.code === 'MEKA_REVIEW_TIMEOUT') {
          throw createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_TIMEOUT');
        }
      }
      throw error;
    } finally {
      if (key) requests?.delete(key);
      unwatch();
    }
  }

  function registerAction(channel: string, action: SharedMekaReviewProxyAction) {
    ipcMain.handle(channel, async (event, raw: unknown) => {
      assertTrustedAppRendererEvent(event);
      if (quitting) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
      const value = raw === undefined && (action === 'list-reviewers' || action === 'diagnose') ? {} : raw;
      const sessionId = id.safeParse(mekaReviewActionSessionId(action, mekaObject(value) ?? {})).data;
      return serializeReviewIpcFailure(() => observeReviewCall('ipc', action, sessionId, async () => {
        const { deviceId, ...body } = z.looseObject({ deviceId: nullishString(z.string().max(512)) }).parse(value);
        const localDiagnosticsRequest = action === 'diagnose' && deviceId == null ? diagnostics.parse(body) : undefined;
        const input = localDiagnosticsRequest ?? operations[action].parse(body);
        try {
          if (typeof deviceId === 'string') {
            if (action === 'diagnose') return await proxy(event, deviceId, action, input);
            return await observeReviewCall('shared-proxy', action, mekaReviewActionSessionId(action, input),
              () => proxy(event, deviceId, action, input));
          }
          if (localDiagnosticsRequest) {
            const diagnosticInput = localDiagnosticsRequest;
            const controller = new AbortController();
            const key = diagnosticInput.requestId && JSON.stringify([event.sender.id, diagnosticInput.requestId]);
            if (key && diagnosticRequests.has(key)) throwReviewError('MEKA_REVIEW_INVALID_INPUT');
            if (key) diagnosticRequests.set(key, controller);
            const unwatch = watchSender(event.sender, () => controller.abort());
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(17_000)]);
            const account = getActiveAppSession();
            const current = () => {
              const active = getActiveAppSession();
              return !signal.aborted && !event.sender.isDestroyed() && !isAppSessionBoundaryPending() &&
                active.dataOwnerId === account.dataOwnerId && active.generation === account.generation;
            };
            try {
              return await collectMekaReviewDiagnostics(diagnosticInput, current, { signal, getAutoReviewRuntimeSnapshot });
            } finally {
              if (key) diagnosticRequests.delete(key);
              unwatch();
            }
          }
          if (action === 'cancel' && 'requestId' in input) {
            const controller = diagnosticRequests.get(JSON.stringify([event.sender.id, input.requestId]));
            if (controller) {
              controller.abort();
              return { cancelled: true };
            }
          }
          return await operations[action].call(service(event), input);
        } catch (error) {
          rethrowReviewError(error);
        }
      }));
    });
  }
  for (const action of [...mekaReviewActions, 'diagnose'] as const) registerAction('meka-review-submit:' + action, action);
  registerAction('meka-review-submit:list-addable-repos', 'list-addable-repos');
  registerAction('meka-review-submit:add-repo', 'add-repo');
  registerAction('meka-review-submit:unshelve-review', 'unshelve-review');
  const observeLocal = (action: string, call: (event: IpcMainInvokeEvent, raw: unknown) => unknown) =>
    async (event: IpcMainInvokeEvent, raw: unknown) => {
      assertTrustedAppRendererEvent(event);
      return serializeReviewIpcFailure(() => observeReviewCall('ipc', action, undefined, async () => {
        try { return await call(event, raw); }
        catch (error) {
          if (error instanceof z.ZodError) throw error;
          rethrowReviewError(error);
        }
      }));
    };
  ipcMain.handle('meka-review-submit:fetch-merge-preview', observeLocal('fetch-merge-preview', async (event, raw) => {
    const input = z.strictObject({ requestId: z.uuid(), refresh: z.boolean().optional() }).parse(raw);
    const pending = beginMekaReviewMergePreview(event.sender.id, input.requestId, input.refresh);
    if (!pending) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
    const preview = await fetchMekaReviewMergePreview(reviewPsbAccess(), pending.input, pending.signal);
    if (!pending.accept(preview)) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
    return preview;
  }));
  ipcMain.handle('meka-review-submit:submit-review-action', observeLocal('submit-review-action', (event, raw) => {
    if (isAppSessionBoundaryPending()) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
    if (mekaObject(raw)?.jiraContextAction !== undefined) return respondPendingMekaJiraContext(event.sender.id, raw);
    const input = mekaReviewActionResponseSchema.parse(raw);
    const psb = reviewPsbAccess();
    return submitPendingMekaReviewAction(event.sender.id, input,
      (target, action, confirmation, signal, deadlineAt) => submitMekaReviewAction(psb, target, action, confirmation, signal, deadlineAt));
  }));
  ipcMain.handle('meka-review-submit:fetch-file-diff', observeLocal('fetch-file-diff', async (event, raw) => {
    const input = z.strictObject({ requestId: z.uuid(), runId: mergeRunIdSchema, path: mergeFilePathSchema }).parse(raw);
    const target = getMekaReviewFileDiffTarget(event.sender.id, input);
    if (!target) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
    return fetchMekaReviewFileDiff(reviewPsbAccess(), target.input, target.signal);
  }));
  ipcMain.handle('meka-review-submit:owner-approval-respond', observeLocal('owner-approval-respond', (event, raw) => {
    if (quitting) throwReviewError('MEKA_REVIEW_UNAVAILABLE');
    return { accepted: gate.respond(approvalDecision.parse(raw), event.sender.id) };
  }));
  ipcMain.handle('meka-review-submit:save-diagnostics', observeLocal('save-diagnostics', async (event, raw) => {
      const { format, content, suggestedFileName } = saveDiagnostics.parse(raw);
      const extension = format === 'markdown' ? 'md' : 'json';
      const safeName = suggestedFileName && /^[\p{L}\p{N}_ -]+(?:\.(?:md|json))?$/iu.test(suggestedFileName)
        ? suggestedFileName.replace(/\.(?:md|json)$/iu, '') : 'meka-review-diagnostics';
      const options = { defaultPath: safeName + '.' + extension, filters: [{ name: format === 'markdown' ? 'Markdown' : 'JSON', extensions: [extension] }] };
      const parent = BrowserWindow.fromWebContents(event.sender);
      const account = getActiveAppSession();
      const picked = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
      if (picked.canceled || !picked.filePath) return { saved: false, cancelled: true };
      assertTrustedAppRendererEvent(event);
      if (isAppSessionBoundaryPending() || account.generation !== getActiveAppSession().generation || !path.isAbsolute(picked.filePath) ||
          path.extname(picked.filePath).toLowerCase() !== '.' + extension) throwReviewError('MEKA_REVIEW_INVALID_INPUT');
      await writeFile(picked.filePath, content, 'utf8');
      return { saved: true };
  }));
}
