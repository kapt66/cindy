import { toStructuredSubmitError, type StructuredSubmitError } from '../../shared/meka-submit-error.js';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { getActiveAppSession } from '../appSessionState.js';
import { mapWithConcurrency } from '../git-review/cappedDiff.js';
import {
  bindWorkspace, createP4AtomicRunner, evaluateAutoFixGuards, normalizeP4ReviewFileAction, pathListed, P4WriteRejected, relativeFile, withinSwarmStateDeadline, workspaceDirectory,
  type P4CliProfile, type P4ReviewBinding, type LocalCheckInput, type LocalPolicy, type ProjectCheckers, type ExecP4, type SwarmReviewState,
} from '../meka-p4-host/index.js';
import { assertLocalFixDigests, handleMekaP4HostRequest, LocalFixRejected, reviewUpdateSource, type MekaP4CandidateChanges, type MekaP4CandidateWorkspaces, type MekaP4CheckBinding } from './mekaP4Slot.js';
import { captureGitRepair, checkLocalGit, checkRemoteGit, psbGitFileEvidence, remoteBinaryFile } from './mekaReviewGitChecks.js';
import type { PsbRemoteService } from '../remote-workspace/index.js';
import { parsePluginInstanceId } from '../../shared/pluginIdentity.js';
import { verifyInstalledMarketManifest, type InstalledMarketManifestIdentity } from '../plugin-market/installedManifestIdentity.js';
import type { MarketInstallationLookup } from './connectionAudienceResolver.js';
import type { GhostInstallReceipt } from './ghostInstallReceipt.js';
import { cancelledMekaPersonPicker, isMekaReviewRemoteHostId, type MekaPersonPickerOptions, type MekaPersonPickerResult,
  type MekaReviewActionConfirmOptions, type MekaReviewActionConfirmResult,
  type MekaReviewExternalP4Review, type MekaReviewLocalRevertReceipt, type MekaReviewP4RegistrationTarget, type MekaReviewUnshelveResult,
  type MekaReviewUpdateTarget } from '../../shared/meka-review-submit.js';
import { markP4ReviewRegistered } from '../meka-p4-host/p4SubmittedReviewIndex.js';
import { snapshotWritableRoots, withReviewJournal, type ReviewReceipt, type WritableRoots } from '../meka-p4-host/p4ReviewJournal.js';
import { createIpcError } from '../../shared/ipc-errors.js';
import { readPsbSessionProjectId } from '../../shared/psb-remote-project.js';
import { parsePsbProjectHostId } from '../../shared/remoteProjectBackend.js';
import { MCPR_REMOTE_HOST_PREFIX, parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import { isMekaAssistantSession, type MekaAssistantSessionLike } from '../../shared/mekaAssistantSession.js';
import { p4ScanDiagnostic, p4ScanDiagnosticCode, P4CliDiagnostic, type P4DiagnosticCode, type P4ScanOptions, type P4ScanResult } from '../meka-p4-host/p4AtomicRunner.js';
import { assertMcprRepushSelection, readMcprMergeRequestUrl, type McprReviewProvider } from '../meka-psb/mcprReviewProvider.js';
import { recordMekaReviewEvent } from '../meka-psb/mekaReviewEventRing.js';
import type { MekaP4SlotDeps, MekaReviewOriginScope } from './mekaP4Slot.js';
import { MekaManagedAutomationError } from './mekaManagedAutomation.js';

export function approvedMekaP4Source(input: {
  instance: string; receipt: GhostInstallReceipt; installed: InstalledMarketManifestIdentity;
  market: MarketInstallationLookup; devLogicalId?: string | null; resolveConnectionPlugin(): string | null;
}) {
  const { instance, receipt, installed, market, devLogicalId, resolveConnectionPlugin } = input;
  const identity = parsePluginInstanceId(instance);
  if (!identity || identity.namespace !== null || receipt.namespace != null || !receipt.enabled ||
      receipt.manifest.mekaP4 !== true || installed.manifest.mekaP4 !== true ||
      [receipt.manifest.id, installed.manifest.id].some(id => id !== identity.ghostId) ||
      !/^[a-f0-9]{64}$/.test(receipt.packageSha256 ?? '')) return null;

  const id = devLogicalId ?? identity.ghostId;
  if (id !== 'meka-workspace' && id !== 'meka-p4') return null;
  if (identity.ghostId !== id) {
    if (id !== 'meka-workspace' || resolveConnectionPlugin() !== id) return null;
  } else {
    if (market.kind !== 'found' || !market.record.installed || market.record.ghostId !== id ||
        market.record.source !== 'market' || market.record.namespace != null || market.record.sha256 !== receipt.packageSha256 ||
        !verifyInstalledMarketManifest(market.record, installed)) return null;
    if (id === 'meka-workspace' && resolveConnectionPlugin() !== id) return null;
  }
  return { id, revision: receipt.revision };
}

export function readApprovedMekaP4Plugin(instance: string, ports: {
  target(instance: string): { dir: string; enabled: boolean; namespace?: string | null; manifest: { id: string; mekaP4?: true }; approval: { revision: string } } | null | undefined;
  receipt(instance: string, revision: string): GhostInstallReceipt | null;
  installed(directory: string): InstalledMarketManifestIdentity | null;
  market(id: string): MarketInstallationLookup;
  development(instance: string): string | null | undefined;
  resolveConnectionPlugin(instance: string): string | null;
}) {
  const target = ports.target(instance);
  if (!target?.enabled || target.manifest.mekaP4 !== true || target.namespace != null) return null;
  const receipt = ports.receipt(instance, target.approval.revision);
  const installed = receipt && ports.installed(target.dir);
  if (!receipt || receipt.revision !== target.approval.revision || !installed) return null;
  return approvedMekaP4Source({ instance, receipt, installed, market: ports.market(target.manifest.id),
    devLogicalId: ports.development(instance), resolveConnectionPlugin: () => ports.resolveConnectionPlugin(instance) });
}

export function handleMekaP4ElectronRequest(sender: { isDestroyed(): boolean; id: number }, instance: string, payload: unknown,
  resolveSender: (id: number) => string | undefined | null,
  route: (instance: string, payload: unknown, current: () => boolean) => Promise<unknown>,
) {
  return route(instance, payload, () => !sender.isDestroyed() && resolveSender(sender.id) === instance);
}

type Session = MekaAssistantSessionLike & { status: string; workingDir: string | null; title?: string | null; agentDeviceId?: string | null; deviceLinkDeviceId?: string | null; executionDeviceId?: string | null };
export function isMekaP4ReviewOrigin(session: Session | null): session is Session {
  return session?.status === 'active' && !session.deviceLinkDeviceId && isMekaAssistantSession(session);
}

export function isMekaNativeReviewOrigin<T extends Session>(session: T | null): session is T {
  return session?.status === 'active' && !session.deviceLinkDeviceId && !session.executionDeviceId &&
    (!session.remoteHostId || isMekaReviewRemoteHostId(session.remoteHostId));
}

function mcprReviewInstanceId(host: string | null | undefined) {
  return isMekaReviewRemoteHostId(host) ? parseMcprRemoteHostId(host) : null;
}

type ReadPsbSessionStatus = (psbSessionId: string) => Promise<{
  session: { id: string; workspaceId: string; remoteProjectId?: string | null };
  workspace?: { id: string } | null;
} | null>;

export async function resolveMekaReviewOriginScope(remoteHostId: string | null | undefined,
  sessionStatus?: ReadPsbSessionStatus): Promise<MekaReviewOriginScope> {
  if (remoteHostId?.startsWith(MCPR_REMOTE_HOST_PREFIX)) {
    const remoteProjectId = mcprReviewInstanceId(remoteHostId);
    if (!remoteProjectId) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前任务的远程项目绑定不可用。');
    return { kind: 'remote_mcpr_project', remoteProjectId };
  }
  if (!remoteHostId?.startsWith('psb:')) return { kind: 'local_session' };
  const psbSessionId = parsePsbRemoteHostId(remoteHostId);
  if (psbSessionId && /^[^\s\p{Cc}]+$/u.test(psbSessionId) && sessionStatus) {
    const binding = await Promise.resolve().then(() => sessionStatus(psbSessionId)).catch(() => null);
    if (binding?.session?.id === psbSessionId && typeof binding.session.workspaceId === 'string') {
      const remoteProjectId = readPsbSessionProjectId(binding.session);
      if (remoteProjectId) return { kind: 'remote_project', psbSessionId, remoteProjectId };
      const workspaceId = binding.workspace?.id;
      if (workspaceId && binding.session.workspaceId === workspaceId) return { kind: 'remote_workspace', psbSessionId, workspaceId };
    }
  }
  throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前任务的 PSB 仓库绑定不可用。');
}

export function mekaReviewStartSession(pathname: string, method: string, body: unknown): string | null | undefined {
  if (method !== 'POST') return undefined;
  try {
    const route = decodeURIComponent(pathname).replace(/\/+$/u, '');
    if (route !== '/api/auto-review/runs' && route !== '/api/auto-review/runs/batch') return undefined;
    if (typeof body !== 'string') return null;
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const value = (parsed as Record<string, unknown>)[route.endsWith('/batch') ? 'originSessionId' : 'sessionId'];
    return typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\s\p{Cc}]/u.test(value) ? value : null;
  } catch {
    return null;
  }
}
interface OrcaCandidateMember {
  sessionId: string;
  workerLabel?: string | null;
  executionDeviceId?: string | null;
}
export interface MekaP4Run {
  id: string; sessionId: string; targetKey: string; jiraKey: string; projectKey: string; targetType: string; pipelineStage: string;
  revision: number; policyRevision: number; clNumber?: number | null; submittedChangelist?: number | null;
  localRound?: number; reviewId?: string | number | null; previousReviewId?: string | null;
  ownerEmail?: string; localCheckAssignee?: { email: string } | null;
  originSessionId?: string; sourceDeviceId?: string | null; sourceKind?: string;
  activeLease?: { ownerEmail: string; deviceId: string; claimedStage: string } | null;
  authorizedPaths?: string[]; scopeLocked?: boolean;
  allowReopenFromChangelists?: number[];
  repoKey?: string; rootCheckout?: boolean; remoteProjectId?: string; submodulePath?: string;
  workspaceId?: string; repositoryId?: string;
  sourceBranch?: string; targetBranch?: string; reviewUrl?: string; headSha?: string;
  submitTitle?: string; description?: string | null;
  submittedAt?: number | null; mergeCommitSha?: string | null; submitMode?: string; submitIdempotencyKey?: string | null;
  externalReview?: { mergeRequestIid: number; mergeRequestUrl: string; sourceBranch: string; targetBranch: string; commitSha: string };
  snapshot?: { files?: { path: string; digest: string; action?: 'add' | 'edit' | 'delete'; binary?: boolean; size?: number }[] }; fileDigests?: Record<string, string>;
}
type Policy = {
  policyRevision: number;
  localChecks: { allowedPathPrefixes: string[]; namePatterns: string[]; maxFileBytes: number; protectedPaths: string[]; checkerIds: string[] };
  risk: { pathPrefixes: string[] };
};
export interface MekaP4HostRouteDeps {
  current(): boolean;
  approvedPlugin(instance: string): { id: string; revision: string } | null;
  canManageAutomation?(instance: string): boolean;
  showToast?: MekaP4SlotDeps['showToast'];
  consumeManagedAutomationGesture?(instance: string): boolean;
  managedAutomation?(instance: string, request: Parameters<NonNullable<MekaP4SlotDeps['managedAutomation']>>[0],
    current: () => boolean): ReturnType<NonNullable<MekaP4SlotDeps['managedAutomation']>>;
  localCheckExecution?(instance: string, request: Parameters<NonNullable<MekaP4SlotDeps['localCheckExecution']>>[0],
    current: () => boolean): ReturnType<NonNullable<MekaP4SlotDeps['localCheckExecution']>>;
  confirmLocalCheckExecution?(instance: string, reviewRunId: string, revision: number, sessionId?: string): boolean;
  callSession(instance: string, callId: string): string | undefined;
  reviewCallSession?(instance: string, callId: string, approvalRevision: string): string | null;
  focusedSession(): string | null;
  openReviewDialog?(sessionId: string, updateTarget?: MekaReviewUpdateTarget): boolean;
  pickPerson?(input: MekaPersonPickerOptions, signal: AbortSignal): Promise<MekaPersonPickerResult>;
  confirmReviewAction?(input: MekaReviewActionConfirmOptions, signal: AbortSignal): Promise<MekaReviewActionConfirmResult>;
  diagnoseReview?: MekaP4SlotDeps['diagnoseReview'];
  openReviewDiagnostics?(sessionId: string | null): boolean;
  acceptDiagnosticsSnapshot?: MekaP4SlotDeps['acceptDiagnosticsSnapshot'];
  authorizedReviewSessionId?: string;
  nativeReviewCapability?: true;
  session(id: string): Promise<Session | null>;
  psbSessionStatus?: ReadPsbSessionStatus;
  deviceId(): string;
  reviewAccountEmail?(): string | null;
  orcaCandidateMembers(originSessionId: string, workSessionId?: string): Promise<OrcaCandidateMember[]>;
  runs(input: { sessionId?: string; runId?: string }, signal: AbortSignal): Promise<MekaP4Run[]>;
  policy(projectKey: string, signal: AbortSignal): Promise<unknown>;
  verifyLocalFixLease?(runId: string, deviceId: string, leaseToken: string, signal: AbortSignal): Promise<boolean>;
  psbWorkspaceVcs?: PsbRemoteService['mekaWorkspaceVcs'];
  mcprReviewProvider?(beforeDispatch: (writing: boolean) => Promise<void>): McprReviewProvider;
  readMcprHeadFileSize?(instanceId: string, path: string, headSha: string, submodulePath?: string): Promise<number>;
  journalDirectory: string;
  cli?: P4CliProfile | (() => Promise<P4CliProfile | undefined>);
  execP4?: ExecP4;
}
const KEPT_STAGES = new Set(['local_cleaning', 'paused_cleanup_blocked']);
const PREPARE_STAGES = new Set(['collecting', 'organizing_cl', 'local_checking', 'remote_fixing']);
const CHECK_STAGES = new Set(['organizing_cl', 'pending_local_check', 'local_checking', 'local_fixing', 'local_check_failed', 'remote_fixing', 'remote_reviewing', 'gate_checking']);
const MCPR_REPUSH_STAGES = new Set(['pending_local_check', 'local_checking', 'local_fixing', 'remote_reviewing', 'gate_checking', 'remote_fixing', 'waiting_human_approval', 'paused_remote_manual']);
const activeMcprRepushes = new Set<string>();
const TERMINAL_STAGES = new Set(['completed', 'cancelled', 'failed']);
const knownCheckers = new Set(['path', 'name', 'size', 'protected_paths']);
function list(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 128 && value.every(x => typeof x === 'string' && x.length <= 512);
}
function projectPolicy(raw: unknown, revision: number): { policy: LocalPolicy; checkers: ProjectCheckers; protectedPaths: string[]; risk: string[] } {
  const p = raw as Policy;
  const local = p?.localChecks;
  if (p?.policyRevision !== revision || !local || !list(local.allowedPathPrefixes) || !list(local.namePatterns) ||
    !list(local.protectedPaths) || !list(local.checkerIds) || !list(p.risk?.pathPrefixes) ||
    !Number.isSafeInteger(local.maxFileBytes) || local.maxFileBytes < 1) throw new Error('Unsupported PSB project policy');
  const policy: LocalPolicy = {
    policyRevision: String(revision),
    maxFileBytes: local.maxFileBytes,
    protectedPaths: local.protectedPaths.map(relativeFile),
    ...(local.allowedPathPrefixes.length ? { allowedPathPrefixes: local.allowedPathPrefixes.map(relativeFile) } : {}),
    checkerIds: [...new Set(local.checkerIds)],
  };
  if (policy.checkerIds!.some(id => !knownCheckers.has(id))) throw new Error('PSB supplied an unapproved checker');
  const names = local.namePatterns.map(pattern => {
    if (pattern.length > 256 || /[(){}|]|\\[1-9]/.test(pattern) || (pattern.match(/[*+]/g)?.length ?? 0) > 1) {
      throw new Error('Unsupported PSB file name pattern');
    }
    return new RegExp(pattern, 'u');
  });
  const checkers: ProjectCheckers = new Map([
    ['path', async () => []], ['size', async () => []], ['protected_paths', async () => []],
    ['name', async (input: Readonly<LocalCheckInput>) => input.files.filter(f => names.some(rule => !rule.test(f.path))).map(f => ({
      file: f.path, rule: 'name', severity: 'error', message: 'File name violates the PSB policy', autoFixable: false,
    }))],
  ]);
  if (names.length && !policy.checkerIds!.includes('name')) policy.checkerIds!.push('name');
  return { policy, checkers, protectedPaths: policy.protectedPaths!, risk: p.risk.pathPrefixes.map(relativeFile) };
}
function reviewKey(run: Pick<MekaP4Run, 'id' | 'sessionId' | 'projectKey'>, previousCl?: number) {
  const key: (string | number)[] = [run.id, run.sessionId, run.projectKey];
  if (previousCl !== undefined) key.push(previousCl);
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}
function scopeOf(run: MekaP4Run) {
  if (!Array.isArray(run.authorizedPaths) || run.authorizedPaths.length > 4096) throw new Error('PSB did not return an authorized path scope');
  return [...new Set(run.authorizedPaths.map(relativeFile))].sort();
}
function reopenScopeOf(run: MekaP4Run) {
  const values = run.allowReopenFromChangelists;
  if (!Array.isArray(values) || values.length > 4096 || values.some(cl => !Number.isSafeInteger(cl) || cl <= 0)) return [];
  return [...new Set(values)].sort((a, b) => a - b);
}
const emptyFileDigest = createHash('sha256').digest('hex');
function matchesCleanupDigests(shelf: Readonly<Record<string, string | null>>, received: Readonly<Record<string, string | null>>) {
  return Object.keys(shelf).length === Object.keys(received).length && Object.entries(shelf).every(([file, digest]) =>
    Object.hasOwn(received, file) && (received[file] === digest || (digest === null && received[file] === emptyFileDigest)));
}
function sameScope(run: MekaP4Run, latest: MekaP4Run) {
  return run.id === latest.id && run.sessionId === latest.sessionId && run.targetKey === latest.targetKey &&
    run.jiraKey === latest.jiraKey && run.projectKey === latest.projectKey && run.targetType === latest.targetType &&
    run.policyRevision === latest.policyRevision && run.revision === latest.revision && run.pipelineStage === latest.pipelineStage &&
    run.clNumber === latest.clNumber && run.reviewId === latest.reviewId && run.previousReviewId === latest.previousReviewId &&
    run.submittedChangelist === latest.submittedChangelist && run.scopeLocked === latest.scopeLocked &&
    run.ownerEmail === latest.ownerEmail && run.localCheckAssignee?.email === latest.localCheckAssignee?.email && run.originSessionId === latest.originSessionId &&
    run.sourceDeviceId === latest.sourceDeviceId && run.sourceKind === latest.sourceKind && run.localRound === latest.localRound &&
    run.activeLease?.ownerEmail === latest.activeLease?.ownerEmail && run.activeLease?.deviceId === latest.activeLease?.deviceId &&
    run.activeLease?.claimedStage === latest.activeLease?.claimedStage &&
    JSON.stringify(scopeOf(run)) === JSON.stringify(scopeOf(latest)) &&
    JSON.stringify(reopenScopeOf(run)) === JSON.stringify(reopenScopeOf(latest));
}

function mcprRepushScope(run: MekaP4Run) {
  if (!MCPR_REPUSH_STAGES.has(run.pipelineStage) || run.submitMode || run.submitIdempotencyKey || run.submittedAt != null || run.mergeCommitSha) return null;
  const review = run.externalReview;
  const url = review?.mergeRequestUrl ?? run.reviewUrl;
  const sourceBranch = review?.sourceBranch ?? run.sourceBranch;
  const targetBranch = review?.targetBranch ?? run.targetBranch;
  const previousSha = review?.commitSha ?? run.headSha;
  const identity = typeof url === 'string' && !/[?#]/u.test(url) ? readMcprMergeRequestUrl(url) : undefined;
  if (!identity || run.targetKey !== 'mcpr:' + identity.mergeRequestIid || run.repoKey !== identity.repoKey ||
    (review && review.mergeRequestIid !== identity.mergeRequestIid) || (run.reviewId != null && String(run.reviewId) !== String(identity.mergeRequestIid)) ||
    typeof sourceBranch !== 'string' || !/^cindy-meka\/[a-z0-9][a-z0-9._-]{0,31}\/[a-z0-9][a-z0-9._-]{0,63}$/u.test(sourceBranch) ||
    typeof targetBranch !== 'string' || !targetBranch || targetBranch.length > 255 || /[\s\p{Cc}]/u.test(targetBranch) ||
    typeof previousSha !== 'string' || !/^[a-f\d]{40}$/iu.test(previousSha)) return null;
  const selectedPaths = scopeOf(run);
  if (!selectedPaths.length || selectedPaths.length > 128 || selectedPaths.length !== run.authorizedPaths?.length) return null;
  return { ...identity, sourceBranch, targetBranch, previousSha: previousSha.toLowerCase(), selectedPaths };
}

function directoryKey(directory: string) {
  const normalized = path.resolve(directory);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function mergeCandidate<T extends { sessionId: string; sourceSessionIds: string[] }>(candidates: Map<string, T>, key: string, source: T) {
  const existing = candidates.get(key);
  if (existing) existing.sourceSessionIds.push(source.sessionId);
  else candidates.set(key, source);
}

type CandidateDeps = Pick<MekaP4HostRouteDeps, 'session' | 'orcaCandidateMembers' | 'psbSessionStatus' | 'deviceId' | 'cli' | 'execP4'>;

export async function collectCandidateWorkspaces(deps: CandidateDeps, originSessionId: string, assertCurrent: () => void,
  includeRemote: boolean, nativeOrigin: boolean | 'plugin' = false, includeLocal = true, resolvedScope?: MekaReviewOriginScope,
  includePsbProjects = true): Promise<MekaP4CandidateWorkspaces | null> {
  const allowsOrigin = (session: Session | null): session is Session => nativeOrigin === 'plugin'
    ? isMekaNativeReviewOrigin(session) && (isMekaAssistantSession(session) || isMekaReviewRemoteHostId(session.remoteHostId))
    : nativeOrigin ? isMekaNativeReviewOrigin(session) : isMekaP4ReviewOrigin(session);
  assertCurrent();
  const origin = await deps.session(originSessionId);
  assertCurrent();
  if (!allowsOrigin(origin)) return null;

  const originScope = resolvedScope ?? await resolveMekaReviewOriginScope(origin.remoteHostId, deps.psbSessionStatus);
  assertCurrent();
  if (originScope.kind === 'local_session') {
    if (origin.remoteHostId?.startsWith('psb:') || origin.remoteHostId?.startsWith(MCPR_REMOTE_HOST_PREFIX)) return null;
  } else if (originScope.kind === 'remote_mcpr_project') {
    if (mcprReviewInstanceId(origin.remoteHostId) !== originScope.remoteProjectId) return null;
  } else if (parsePsbRemoteHostId(origin.remoteHostId) !== originScope.psbSessionId) return null;
  const originStillMatches = async () => {
    const fresh = await deps.session(originSessionId);
    assertCurrent();
    return allowsOrigin(fresh) &&
      fresh.remoteHostId === origin.remoteHostId && fresh.workingDir === origin.workingDir;
  };
  const result: MekaP4CandidateWorkspaces = { originSessionId, originScope, deviceId: deps.deviceId(),
    localCandidates: [], linkedRemoteWorkspaces: [], linkedRemoteProjects: [] };
  if (originScope.kind === 'remote_workspace' && includeRemote) {
    result.linkedRemoteWorkspaces.push({ sourceKind: 'main_session', sessionId: originSessionId,
      sourceSessionIds: [originSessionId], ...(origin.title ? { title: origin.title } : {}),
      psbSessionId: originScope.psbSessionId, workspaceId: originScope.workspaceId });
  }
  const includeLocalDirectories = includeLocal && (nativeOrigin !== true || !!origin.workingDir);
  if (originScope.kind !== 'local_session' || (!includeLocalDirectories && !includeRemote)) return await originStillMatches() ? result : null;

  const members = await deps.orcaCandidateMembers(originSessionId);
  assertCurrent();
  const sources = new Map(members.map(member => [member.sessionId, member]));
  const originMember = sources.get(originSessionId) ?? { sessionId: originSessionId };
  sources.delete(originSessionId);
  const local = new Map<string, MekaP4CandidateWorkspaces['localCandidates'][number]>();
  const projects = new Map<string, NonNullable<MekaP4CandidateWorkspaces['linkedRemoteProjects']>[number]>();
  const mcprProjects = new Map<string, NonNullable<MekaP4CandidateWorkspaces['linkedMcprProjects']>[number]>();
  for (const { sessionId, workerLabel, executionDeviceId } of [originMember, ...sources.values()]) {
    const isOrigin = sessionId === originSessionId;
    assertCurrent();
    const session = isOrigin ? origin : await deps.session(sessionId);
    assertCurrent();
    if (!session || session.status === 'deleted' || session.deviceLinkDeviceId || executionDeviceId || session.executionDeviceId) continue;
    const source = {
      sourceKind: isOrigin ? 'main_session' as const : 'orca_worker' as const,
      sessionId,
      sourceSessionIds: [sessionId],
      ...(session.title ? { title: session.title } : {}),
      ...(workerLabel ? { workerLabel } : {}),
    };
    if (!session.remoteHostId && includeLocalDirectories && session.workingDir) {
      const canonicalDir = await workspaceDirectory(session.workingDir).catch(() => undefined);
      assertCurrent();
      if (canonicalDir) mergeCandidate(local, directoryKey(canonicalDir), { ...source, canonicalDir });
    }
    if (!isOrigin && includeRemote && session.remoteHostId) {
      const mcprId = mcprReviewInstanceId(session.remoteHostId);
      if (mcprId) {
        mergeCandidate(mcprProjects, mcprId, { ...source, remoteProjectId: mcprId });
        continue;
      }
      if (!includePsbProjects) continue;
      const directId = parsePsbProjectHostId(session.remoteHostId);
      const scope = !directId && parsePsbRemoteHostId(session.remoteHostId)
        ? await resolveMekaReviewOriginScope(session.remoteHostId, deps.psbSessionStatus).catch(() => null) : null;
      assertCurrent();
      if (directId) mergeCandidate(projects, directId, { ...source, remoteProjectId: directId });
      else if (scope?.kind === 'remote_project') {
        mergeCandidate(projects, scope.remoteProjectId, { ...source, remoteProjectId: scope.remoteProjectId, psbSessionId: scope.psbSessionId });
      }
    }
  }
  return await originStillMatches() ? { ...result, localCandidates: [...local.values()], linkedRemoteProjects: [...projects.values()],
    ...(mcprProjects.size ? { linkedMcprProjects: [...mcprProjects.values()] } : {}) } : null;
}

type CandidateScanEntry = MekaP4CandidateChanges['results'][number] &
  Pick<P4ScanResult, 'vcsState'> & { errorCode?: string; errorDetails?: StructuredSubmitError };
type CandidateScanResult = Omit<MekaP4CandidateChanges, 'results'> & { results: CandidateScanEntry[] };

export async function scanCandidateChanges(deps: CandidateDeps & Partial<Pick<MekaP4HostRouteDeps, 'journalDirectory'>>, sessionId: string, directories: string[],
  isCurrent: () => boolean, assertCurrent: () => void, revalidateOrigin: () => Promise<void>,
  signal: AbortSignal, nativeOrigin = false, scanOptions: P4ScanOptions = {}, scanScope?: string): Promise<CandidateScanResult | null> {
  const account = getActiveAppSession();
  const candidates = await collectCandidateWorkspaces(deps, sessionId, assertCurrent, false, nativeOrigin);
  assertCurrent();
  if (!candidates) return null;
  const allowed = new Map(candidates.localCandidates.map(({ canonicalDir }) => [directoryKey(canonicalDir), canonicalDir]));
  const roots: string[] = [];
  for (const directory of directories) {
    const root = path.isAbsolute(directory) && allowed.get(directoryKey(directory));
    if (!root) return null;
    roots.push(root);
  }
  if (!roots.length) return { originSessionId: sessionId, results: [] };
  await revalidateOrigin();
  const getCli = async () => typeof deps.cli === 'function' ? deps.cli() : deps.cli;
  let cli: ReturnType<typeof getCli> | undefined;
  const distinctRoots = [...new Set(roots)];
  const scanned = await mapWithConcurrency(distinctRoots, 3, async (root): Promise<CandidateScanEntry> => {
    assertCurrent();
    try {
      const [workspace, profile] = await Promise.all([bindWorkspace(root, root), cli ??= getCli()]);
      assertCurrent();
      if (directoryKey(workspace.root) !== directoryKey(root)) throw new Error('Candidate workspace directory changed');
      const accountCurrent = () => isCurrent() && getActiveAppSession().generation === account.generation &&
        getActiveAppSession().dataOwnerId === account.dataOwnerId;
      const runner = createP4AtomicRunner({ execP4: deps.execP4, cli: profile, authorizedRoot: root, workspace, isCurrent: accountCurrent,
        signal, revalidate: revalidateOrigin, journalDirectory: deps.journalDirectory,
        scanIdentity: scanScope === undefined ? undefined : JSON.stringify([scanScope, account.generation, account.dataOwnerId, sessionId]),
        onScanPhase: (action, durationMs, outcome) => {
          if (!accountCurrent()) return;
          const error = outcome instanceof P4CliDiagnostic ? outcome : null;
          recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'meka-p4', action, sessionId, durationMs, ok: !error,
            timedOut: error?.code === 'P4_TIMEOUT', errorCode: error?.code,
            message: 'Workspace ' + createHash('sha256').update(directoryKey(root)).digest('hex').slice(0, 10) + ' ' +
              ('files' in outcome ? 'files=' + outcome.files : outcome.message) });
        } });
      const { files: changed, p4Client, warnings, vcsState } = await runner.scanWorkspaceChanges({
        directory: root, includeClient: nativeOrigin, ...scanOptions,
      });
      assertCurrent();
      const files = changed.map(({ path, action, isBinary, changelist, shelved, conflict, lockedBy, movedFile, unopened, submittedReview }) => ({
        path, action: normalizeP4ReviewFileAction(action), isBinary, shelved, conflict, lockedBy, movedFile,
        ...(submittedReview ? { submittedReview } : {}),
        ...(unopened ? { unopened: true } : {}),
        ...(nativeOrigin ? { changelist } : changelist && changelist !== 'default' ? { changelist: Number(changelist) } : {}),
      }));
      return { directory: root, hasChanges: files.length > 0, files, ...(p4Client ? { p4Client } : {}),
        ...(warnings.length ? { warnings } : {}), vcsState };
    } catch (error) {
      assertCurrent();
      return { directory: root, hasChanges: false, files: [], vcsState: 'ready',
        error: p4ScanDiagnostic(error), errorCode: p4ScanDiagnosticCode(error), errorDetails: toStructuredSubmitError(error, {
          code: p4ScanDiagnosticCode(error), layer: 'p4_cli', stage: 'scan', summary: p4ScanDiagnostic(error),
        }) };
    }
  });
  assertCurrent();
  const scans = new Map(distinctRoots.map((root, index) => [root, scanned[index]]));
  const results = roots.map((root, index) => ({ ...scans.get(root)!, directory: directories[index] }));
  return { originSessionId: sessionId, results };
}

export async function readCandidateP4FileDiff(deps: CandidateDeps, sessionId: string, canonicalDir: string,
  filePath: string, assertCurrent: () => void, signal: AbortSignal) {
  const matchesWorkspace = async () => {
    const group = await collectCandidateWorkspaces(deps, sessionId, assertCurrent, false, true);
    if (!group?.localCandidates.some(candidate => candidate.canonicalDir === canonicalDir)) {
      throw new Error('P4 review workspace is no longer available');
    }
  };
  await matchesWorkspace();
  const cli = typeof deps.cli === 'function' ? await deps.cli() : deps.cli;
  const workspace = await bindWorkspace(canonicalDir, canonicalDir);
  assertCurrent();
  if (workspace.root !== canonicalDir) throw new Error('P4 review workspace changed');
  const runner = createP4AtomicRunner({ execP4: deps.execP4, cli, authorizedRoot: canonicalDir, workspace,
    isCurrent: () => { assertCurrent(); return true; }, signal, revalidate: matchesWorkspace });
  const result = await runner.readFileDiff({ directory: canonicalDir, filePath });
  await matchesWorkspace();
  return result;
}

type NativeReviewDeps = CandidateDeps & Pick<MekaP4HostRouteDeps, 'journalDirectory'>;
type PublishContext = { signal: AbortSignal; beforeDispatch(): void };
export interface NativeP4ReviewInput {
  originSessionId: string; sessionId: string; directory: string; batchId: string; projectKey: string;
  jiraKey: string; description: string; paths: string[]; allowReopenFromChangelists?: number[];
  swarmReviewers?: string[]; depotRoot?: string; reviewDescription?: string;
  requireExistingReviewChangelist?: boolean;
  reuseChangelist?: number; reuseMode?: 'exact' | 'extend'; existingReviewId?: string;
  expectedRevision?: number;
  retryP4Registration?: MekaReviewP4RegistrationTarget;
}
export type NativeP4ReviewResult =
  | { status: 'created'; externalP4Review: MekaReviewExternalP4Review; bindRun(runId: string, ctx: PublishContext, runSessionId?: string): Promise<void>;
      revertAfterShelve(ctx: PublishContext): Promise<MekaReviewLocalRevertReceipt> }
  | { status: 'failed'; changelist: number; error?: string; code?: P4DiagnosticCode; errorDetails?: StructuredSubmitError };

function validReviewId(reviewId: string | undefined): reviewId is string {
  return typeof reviewId === 'string' && /^[1-9][0-9]*$/u.test(reviewId) && Number.isSafeInteger(Number(reviewId));
}

type P4WorkspaceHost = Pick<MekaP4HostRouteDeps, 'current' | 'cli' | 'execP4' | 'journalDirectory'>;

async function boundP4Workspace(host: P4WorkspaceHost, workspaceDir: string, signal?: AbortSignal) {
  const isCurrent = () => !signal?.aborted && host.current();
  if (!isCurrent()) return null;
  const directory = await workspaceDirectory(workspaceDir);
  const cli = typeof host.cli === 'function' ? await host.cli() : host.cli;
  if ((!cli && !host.execP4) || !isCurrent()) return null;
  return { directory, journalDirectory: host.journalDirectory,
    runner: createP4AtomicRunner({ cli, execP4: host.execP4, authorizedRoot: directory, signal, isCurrent }) };
}

export async function invalidateMekaP4SubmittedReview(host: P4WorkspaceHost,
  input: { workspaceDir: string; changelist?: number; reviewId?: string }): Promise<void> {
  const { changelist, reviewId } = input;
  const target = changelist !== undefined && Number.isSafeInteger(changelist) && changelist > 0 ? { changelist }
    : validReviewId(reviewId) && { reviewId };
  if (!target) return;
  const scope = await boundP4Workspace(host, input.workspaceDir);
  if (scope) await scope.runner.invalidateSubmittedReview({ directory: scope.directory }, scope.journalDirectory, target);
}

export function readMekaP4SwarmReviewState(host: P4WorkspaceHost,
  input: { workspaceDir: string; reviewId: string }, ctx?: { signal?: AbortSignal }): Promise<SwarmReviewState | null> {
  if (!validReviewId(input.reviewId)) return Promise.resolve(null);
  return withinSwarmStateDeadline(ctx?.signal, async signal => {
    const scope = await boundP4Workspace(host, input.workspaceDir, signal);
    return scope ? scope.runner.readSwarmReviewState({ directory: scope.directory, reviewId: input.reviewId }) : null;
  });
}

type RunReviewJournal = ReviewReceipt & { publicationJournalId?: string; publicationRunRevision?: number };
const nativePublications = new Set<string>();
let nativeReverts: Promise<unknown> = Promise.resolve();

async function resolveRunReviewKey(directory: string, roots: WritableRoots, id: string, root: string) {
  return withReviewJournal(directory, id, roots, async (entry: RunReviewJournal | undefined) => {
    const publicationId = entry?.publicationJournalId;
    if (publicationId === undefined) return id;
    if (!/^native:[a-f0-9]{64}$/u.test(publicationId) || entry?.root !== root) throw new Error('Invalid P4 review journal binding');
    return publicationId;
  });
}

export async function unshelveNativeP4Review(deps: NativeReviewDeps & Pick<MekaP4HostRouteDeps, 'current'>, originSessionId: string,
  run: Pick<MekaP4Run, 'id' | 'sessionId' | 'projectKey' | 'targetKey' | 'sourceDeviceId'> &
    { clNumber: number; authorizedPaths: string[]; sourceKind?: string | null }, ctx: PublishContext,
  revalidateRun: () => Promise<void>): Promise<MekaReviewUnshelveResult> {
  const unavailable = () => createIpcError('MEKA_REVIEW_UNAVAILABLE', '原提审的本机工作区已不可用。');
  const revalidateWorkspace = async () => {
    ctx.beforeDispatch();
    if (!deps.current() || !path.isAbsolute(run.targetKey) ||
        (run.sourceDeviceId && run.sourceDeviceId !== deps.deviceId())) throw unavailable();
    const group = await collectCandidateWorkspaces(deps, originSessionId, ctx.beforeDispatch, false, true);
    const source = group?.localCandidates.find(item => item.sessionId === run.sessionId &&
      directoryKey(item.canonicalDir) === directoryKey(run.targetKey));
    if (group?.originScope.kind !== 'local_session' || !source ||
        (originSessionId !== run.sessionId && run.sourceKind !== 'orca_worker')) throw unavailable();
    ctx.beforeDispatch();
    return source.canonicalDir;
  };
  const directory = await revalidateWorkspace();
  const workspace = await bindWorkspace(directory, directory);
  const cli = typeof deps.cli === 'function' ? await deps.cli() : deps.cli;
  const roots = await snapshotWritableRoots([workspace.root, ...(cli?.writableRoots ?? [])]);
  const firstId = await resolveRunReviewKey(deps.journalDirectory, roots, reviewKey(run), workspace.root);
  const runnerFor = (id: string) => createP4AtomicRunner({
    cli, workspace, execP4: deps.execP4, authorizedRoot: directory, signal: ctx.signal,
    review: { id, journalDirectory: deps.journalDirectory },
    isCurrent: () => { ctx.beforeDispatch(); return deps.current(); },
    revalidateWrite: async () => { await revalidateRun(); await revalidateWorkspace(); },
  });
  let runner = runnerFor(firstId);
  const visited = new Set<number>();
  for (let attempt = 0; attempt < 32; attempt++) {
    const generation = await runner.readReviewGeneration({ directory });
    if (!generation.changelist || generation.changelist === run.clNumber) {
      return runner.unshelveReviewChangelist({ directory, changelist: run.clNumber, authorizedPaths: run.authorizedPaths });
    }
    if (visited.has(generation.changelist)) break;
    visited.add(generation.changelist);
    runner = runnerFor(reviewKey(run, generation.changelist));
  }
  return { ok: false, errorCode: 'MEKA_REVIEW_P4_CL_NOT_OWNED' };
}

export async function publishNativeP4Review(deps: NativeReviewDeps, input: NativeP4ReviewInput,
  ctx: PublishContext, assertCanSubmit?: () => Promise<void>): Promise<NativeP4ReviewResult> {
  const { originSessionId, sessionId, directory, reuseChangelist, reuseMode, existingReviewId } = input;
  const retry = input.retryP4Registration;
  const extending = reuseMode === 'extend';
  if (extending && (!Number.isSafeInteger(reuseChangelist) || !reuseChangelist || reuseChangelist < 1 || !validReviewId(existingReviewId))) {
    throw new Error('P4 review update requires an existing changelist and Swarm review');
  }
  const revalidate = async (ctx: PublishContext) => {
    const group = await collectCandidateWorkspaces(deps, originSessionId, ctx.beforeDispatch, false, true);
    const source = group?.localCandidates.find(candidate => candidate.canonicalDir === directory && candidate.sessionId === sessionId);
    const session = source && await deps.session(sessionId);
    ctx.beforeDispatch();
    if (group?.originScope.kind !== 'local_session' || !source || session?.status !== 'active' || session.remoteHostId ||
        session.deviceLinkDeviceId || session.executionDeviceId || !session.workingDir || await workspaceDirectory(session.workingDir) !== directory) {
      throw new Error('P4 review workspace is no longer available');
    }
    ctx.beforeDispatch();
  };
  const lock = directoryKey(directory);
  if (nativePublications.has(lock)) throw new Error('P4 review publication is already in progress');
  nativePublications.add(lock);
  try {
    await revalidate(ctx);
    const cli = typeof deps.cli === 'function' ? await deps.cli() : deps.cli;
    const workspace = await bindWorkspace(directory, directory);
    ctx.beforeDispatch();
    if (workspace.root !== directory) throw new Error('P4 review workspace changed');
    const paths = [...new Set(input.paths.map(relativeFile))].sort();
    const id = 'native:' + createHash('sha256').update(JSON.stringify([
      input.batchId, originSessionId, sessionId, input.projectKey, input.jiraKey, lock, paths,
      ...(reuseMode || reuseChangelist || existingReviewId ? [reuseMode, reuseChangelist, existingReviewId, input.expectedRevision] : []),
      ...(retry ? ['registration', retry.changelistId, retry.reviewId, retry.shelfRevision] : []),
    ])).digest('hex');
    const review: P4ReviewBinding = { id, journalDirectory: deps.journalDirectory,
      authorizedReuseChangelist: reuseChangelist, authorizedSwarmReviewId: existingReviewId };
    const runner = createP4AtomicRunner({ execP4: deps.execP4, cli, authorizedRoot: directory, workspace, review,
      isCurrent: () => { ctx.beforeDispatch(); return true; }, signal: ctx.signal, revalidate: () => revalidate(ctx), revalidateWrite: assertCanSubmit });
    const shelf = retry ? await runner.recoverPublishedShelf({ directory, changelist: Number(retry.changelistId), jiraKey: input.jiraKey,
      paths, reviewId: retry.reviewId, shelfRevision: retry.shelfRevision }) : await (async () => {
      const generation = await runner.readReviewGeneration({ directory });
      const changelist = generation.shelf && generation.changelist ? generation.changelist : (await runner.prepareCl({
        directory, jiraKey: input.jiraKey, description: input.description, paths, allowReopenFromChangelists: input.allowReopenFromChangelists,
        reuseChangelist, reuseMode,
      })).changelist;
      return runner.shelveForReview({ directory, changelist, ensureSwarmReview: true, existingReviewId, reuseMode,
        reviewDescription: input.reviewDescription ?? input.description, swarmReviewers: input.swarmReviewers, jiraKey: input.jiraKey,
        requireExistingReviewChangelist: input.requireExistingReviewChangelist, updateReviewDescription: input.reviewDescription !== undefined });
    })();
    const { changelist } = shelf;
    if (shelf.status === 'blocked') return { status: 'failed', changelist, error: shelf.blocker, code: shelf.code, errorDetails: shelf.errorDetails };
    if (!shelf.reviewId || !shelf.reviewUrl) return { status: 'failed', changelist,
      error: 'Swarm did not confirm a review ID and URL for this changelist', code: 'P4_COMMAND_FAILED' };
    const { addedLines, deletedLines } = shelf.diffStats;
    const externalP4Review: MekaReviewExternalP4Review = { changelist, reviewId: shelf.reviewId, reviewUrl: shelf.reviewUrl, shelfRevision: shelf.shelfRevision,
      depotRoot: input.depotRoot?.startsWith('//') ? input.depotRoot : undefined,
      fileDigests: Object.fromEntries(Object.entries(shelf.fileDigests).map(([file, digest]) => [file, digest ?? emptyFileDigest])),
      ...(shelf.files?.length ? { files: shelf.files } : {}),
      diffStats: { addedLines, deletedLines } };
    return { status: 'created', externalP4Review, async bindRun(runId, bindingCtx, runSessionId) {
      bindingCtx.beforeDispatch();
      const roots = await snapshotWritableRoots([directory, ...(cli?.writableRoots ?? [])]);
      const receipt = await withReviewJournal(deps.journalDirectory, id, roots, async receipt => receipt);
      if (receipt?.changelist !== changelist || receipt.shelf?.version !== shelf.shelfRevision || receipt.root !== directory || receipt.pending) {
        throw new Error('P4 publication journal changed');
      }
      const runKey = reviewKey({ id: runId, sessionId: runSessionId ?? sessionId, projectKey: input.projectKey });
      await withReviewJournal(deps.journalDirectory, runKey, roots, async (existing: RunReviewJournal | undefined, checkpoint) => {
        bindingCtx.beforeDispatch();
        if (existing) {
          if (existing.root !== directory || existing.changelist !== changelist || existing.pending ||
              existing.identity.server !== receipt.identity.server || existing.identity.client !== receipt.identity.client ||
              existing.identity.owner !== receipt.identity.owner || (!extending && existing.publicationJournalId !== id)) {
            throw new Error('P4 run already has a different journal');
          }
          if (existing.publicationJournalId === id) return;
          if (existing.publicationRunRevision !== undefined &&
              (input.expectedRevision === undefined || existing.publicationRunRevision > input.expectedRevision)) {
            throw new Error('P4 run already has a newer publication journal');
          }
          const previousId = existing.publicationJournalId;
          if (previousId && !/^native:[a-f0-9]{64}$/u.test(previousId)) throw new Error('Invalid P4 review journal binding');
          const previous = previousId ? await withReviewJournal(deps.journalDirectory, previousId, roots, async entry => entry) : existing;
          const history = previous?.postShelveRevert;
          if (previous?.pending || history?.inFlight?.length) throw new Error('The previous P4 journal has an unresolved operation');
          if (history && previous?.shelf?.version === history.shelfRevision) {
            const priorShelf = previous.shelf;
            const files = history.files.filter(file => !paths.includes(file.path) &&
              Object.hasOwn(shelf.fileDigests, file.path) && shelf.fileDigests[file.path] === priorShelf.digests[file.path]);
            if (files.length) await withReviewJournal(deps.journalDirectory, id, roots, async (latest, save) => {
              bindingCtx.beforeDispatch();
              if (!latest || latest.pending || latest.shelf?.version !== shelf.shelfRevision || latest.postShelveRevert?.inFlight?.length) {
                throw new Error('P4 publication journal changed');
              }
              const prior = latest.postShelveRevert;
              const merged = new Map([...files, ...prior?.files ?? []].map(file => [file.path, file]));
              await save({ ...latest, postShelveRevert: { shelfRevision: shelf.shelfRevision,
                revertedAt: prior?.revertedAt ?? history.revertedAt, files: [...merged.values()] } });
            });
          }
        }
        bindingCtx.beforeDispatch();
        const alias: RunReviewJournal = { version: 1, id: runKey, root: directory, identity: receipt.identity,
          changelist, publicationJournalId: id,
          ...(extending && input.expectedRevision !== undefined ? { publicationRunRevision: input.expectedRevision + 1 } : {}),
        };
        await checkpoint(alias);
      });
      bindingCtx.beforeDispatch();
      await markP4ReviewRegistered({ journalDirectory: deps.journalDirectory, root: directory, identity: receipt.identity,
        writableRoots: roots, assertCurrent: () => bindingCtx.beforeDispatch() }, changelist, shelf.shelfRevision).catch(() => undefined);
      bindingCtx.beforeDispatch();
    }, async revertAfterShelve(revertCtx) {
      if (!validReviewId(externalP4Review.reviewId) || !/^[a-f0-9]{64}$/u.test(shelf.shelfRevision)) {
        return { status: 'failed', revertedCount: 0, error: 'Swarm review and shelf revision are required for revert' };
      }
      const revertRunner = createP4AtomicRunner({ execP4: deps.execP4, cli, authorizedRoot: directory, workspace, review,
        isCurrent: () => { revertCtx.beforeDispatch(); return true; }, signal: revertCtx.signal,
        revalidate: () => revalidate(revertCtx), revalidateWrite: assertCanSubmit });
      const reverted = nativeReverts.then(() => revertRunner.revertAfterShelve({ directory, changelist, shelfRevision: shelf.shelfRevision }));
      nativeReverts = reverted.catch(() => undefined);
      return reverted;
    } };
  } finally { nativePublications.delete(lock); }
}

export async function dispatchMekaP4HostRequest(deps: MekaP4HostRouteDeps, instance: string, payload: unknown) {
  if (typeof payload !== 'object' || !payload || Array.isArray(payload)) return undefined;
  const { type, kind, ...request } = payload as Record<string, unknown>;
  if (type !== 'host-request' || kind !== 'meka-p4') return undefined;
  const approved = deps.current() ? deps.approvedPlugin(instance) : null;
  if (!approved || !['meka-workspace', 'meka-p4'].includes(approved.id)) return { ok: false as const, code: 'PERMISSION_DENIED', message: 'Plugin is not authorized for P4' };
  const current = () => {
    const latest = deps.current() && deps.approvedPlugin(instance);
    return !!latest && latest.id === approved.id && latest.revision === approved.revision;
  };
  const controller = new AbortController();
  const signal = controller.signal;
  const candidateCurrent = () => !signal.aborted && current();
  const deviceId = deps.deviceId();
  const email = deps.reviewAccountEmail?.()?.trim().toLowerCase();
  const runCurrent = () => candidateCurrent() && !!deviceId && deps.deviceId() === deviceId &&
    !!email && deps.reviewAccountEmail?.()?.trim().toLowerCase() === email;
  const readRun = async (runId: string, targetType = 'local_p4', localExecutor = false) => {
    if (!runCurrent()) return null;
    const rows = await deps.runs({ runId }, signal);
    if (!runCurrent() || rows.length !== 1) return null;
    const [run] = rows;
    const expectedEmail = localExecutor
      ? (run.localCheckAssignee === undefined ? run.ownerEmail : run.localCheckAssignee?.email)
      : run.ownerEmail;
    const remoteExecutor = localExecutor && (targetType === 'psb_remote_git' || targetType === 'mcpr_remote_git');
    if (run.id !== runId || run.targetType !== targetType || TERMINAL_STAGES.has(run.pipelineStage) ||
        !Number.isSafeInteger(run.revision) || run.revision < 1 ||
        expectedEmail?.trim().toLowerCase() !== email ||
        (!remoteExecutor && run.sourceDeviceId != null && run.sourceDeviceId !== deviceId) ||
        (run.activeLease && (run.activeLease.deviceId !== deviceId || run.activeLease.ownerEmail?.toLowerCase() !== email))) return null;
    return run;
  };
  const assertRepairLease = async (run: MekaP4Run, leaseToken: string | undefined) => {
    if (run.pipelineStage !== 'local_fixing' || (run.localRound ?? 0) < 1 || (run.localRound ?? 0) >= 3 ||
        !run.activeLease || !leaseToken || !await deps.verifyLocalFixLease?.(run.id, deviceId, leaseToken, signal) || !runCurrent())
      throw createIpcError('MEKA_REVIEW_UNAVAILABLE', 'The PSB local-fix lease is missing, expired, or bound to a different run');
  };
  const readRunWorkspace = async (run: MekaP4Run) => {
    if (!runCurrent() || !path.isAbsolute(run.targetKey)) return null;
    if (run.originSessionId && run.originSessionId !== run.sessionId) {
      if (run.sourceKind !== 'orca_worker') return null;
      const members = await deps.orcaCandidateMembers(run.originSessionId, run.sessionId);
      if (!runCurrent() || !members.some(member => member.sessionId === run.sessionId && !member.executionDeviceId)) return null;
    }
    const session = await deps.session(run.sessionId);
    if (!runCurrent() || session?.status !== 'active' || session.remoteHostId ||
        session.deviceLinkDeviceId || session.executionDeviceId || !session.workingDir ||
        !path.isAbsolute(session.workingDir)) return null;
    const root = await workspaceDirectory(session.workingDir).catch(() => null);
    if (!runCurrent() || !root || directoryKey(run.targetKey) !== directoryKey(root)) return null;
    return { root, workingDir: session.workingDir };
  };
  const isReviewSource = (id: string, callId?: string) => id === (callId !== undefined
    ? deps.reviewCallSession?.(instance, callId, approved.revision)
    : deps.authorizedReviewSessionId ?? deps.focusedSession());
  let eventSessionId: string | null = null;
  let eventReviewRunId: string | undefined;
  const readReviewOrigin = async (id: string, callId?: string, native = false) => {
    if (!candidateCurrent() || !isReviewSource(id, callId)) return null;
    const row = await deps.session(id);
    if (!row || !candidateCurrent() || !isReviewSource(id, callId) || !(native ? isMekaNativeReviewOrigin(row) : isMekaP4ReviewOrigin(row))) return null;
    if (row.remoteHostId?.startsWith('psb:')) {
      await resolveMekaReviewOriginScope(row.remoteHostId, deps.psbSessionStatus);
      const fresh = await deps.session(id);
      if (!fresh || !candidateCurrent() || !isReviewSource(id, callId) || !isMekaNativeReviewOrigin(fresh) ||
          fresh.remoteHostId !== row.remoteHostId) return null;
    }
    eventSessionId = id;
    return row;
  };
  const reviewScopeCurrent = (id: string) => candidateCurrent() && isReviewSource(id);
  const assertReviewScope = (id: string) => {
    if (!reviewScopeCurrent(id)) throw new Error('Review origin changed');
  };
  const timer = setInterval(() => {
    try { if (current()) return; } catch { }
    controller.abort();
  }, 50);
  const started = performance.now();
  const targetDiagnosticsSession = (requested?: string | null) => {
    const bound = deps.authorizedReviewSessionId ?? deps.focusedSession();
    if (!candidateCurrent() || (requested != null && requested !== bound)) return undefined;
    eventSessionId = bound;
    return bound;
  };
  const record = (ok: boolean, errorCode?: string, message?: string) => {
    if (typeof request.action !== 'string') return;
    recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'meka-p4', action: request.action,
      sessionId: eventSessionId, reviewRunId: eventReviewRunId,
      durationMs: Math.round(performance.now() - started), ok, errorCode, message,
      timedOut: errorCode === 'P4_TIMEOUT' || errorCode === 'MEKA_REVIEW_TIMEOUT' });
  };
  let managedFailureRecorded = false;
  try {
  const result = await handleMekaP4HostRequest({
    execP4: deps.execP4,
    showToast: approved.id === 'meka-workspace' && deps.showToast && !deps.authorizedReviewSessionId && !deps.nativeReviewCapability
      ? toast => candidateCurrent() && deps.showToast!(toast) : undefined,
    recordManagedAutomationFailure: message => {
      managedFailureRecorded = true;
      record(false, 'MEKA_REVIEW_UNAVAILABLE', message);
    },
    managedAutomation: approved.id === 'meka-workspace' && deps.managedAutomation && deps.canManageAutomation?.(instance)
      ? async action => {
          if (!candidateCurrent() || !deps.canManageAutomation?.(instance) ||
            (action.action !== 'inspect_managed_automation' && !deps.consumeManagedAutomationGesture?.(instance))) {
            throw new MekaManagedAutomationError('PERMISSION_DENIED');
          }
          return deps.managedAutomation!(instance, action, candidateCurrent);
        } : undefined,
    localCheckExecution: approved.id === 'meka-workspace' && deps.localCheckExecution && deps.canManageAutomation?.(instance)
      ? async input => {
          if (!candidateCurrent() || !deps.canManageAutomation?.(instance) ||
              (input.action !== 'list_local_check_executions' && !deps.consumeManagedAutomationGesture?.(instance))) {
            throw new MekaManagedAutomationError('PERMISSION_DENIED');
          }
          return deps.localCheckExecution!(instance, input, candidateCurrent);
        } : undefined,
    diagnoseReview: approved.id === 'meka-workspace' && deps.diagnoseReview ? async (input, snapshot) => {
      const sessionId = targetDiagnosticsSession(input.sessionId);
      if (sessionId === undefined) return null;
      const reply = await deps.diagnoseReview!({ ...input, sessionId }, snapshot);
      return candidateCurrent() && (sessionId == null || reviewScopeCurrent(sessionId)) ? reply : null;
    } : undefined,
    openReviewDiagnostics: approved.id === 'meka-workspace' ? async requested => {
      const sessionId = targetDiagnosticsSession(requested);
      return sessionId !== undefined && deps.openReviewDiagnostics?.(sessionId) === true;
    } : undefined,
    acceptDiagnosticsSnapshot: approved.id === 'meka-workspace' ? (requestId, snapshot) =>
      candidateCurrent() && deps.acceptDiagnosticsSnapshot?.(requestId, snapshot) === true : undefined,
    openReviewDialog: approved.id === 'meka-workspace' ? async (requestedSessionId, updateTarget) => {
      const sessionId = requestedSessionId ?? deps.authorizedReviewSessionId ?? deps.focusedSession();
      return !!sessionId && await readReviewOrigin(sessionId, undefined, true) !== null &&
        reviewScopeCurrent(sessionId) && deps.openReviewDialog?.(sessionId, ...(updateTarget ? [updateTarget] as const : [])) === true;
    } : undefined,
    pickPerson: approved.id === 'meka-workspace' && deps.pickPerson ? async input => {
      const sessionId = targetDiagnosticsSession(input.sessionId);
      if (sessionId === undefined) return null;
      const result = await deps.pickPerson!({ ...input, sessionId: sessionId ?? undefined }, signal);
      return candidateCurrent() && (!input.sessionId || reviewScopeCurrent(input.sessionId)) ? result : cancelledMekaPersonPicker();
    } : undefined,
    confirmReviewAction: approved.id === 'meka-workspace' && deps.confirmReviewAction &&
      !deps.authorizedReviewSessionId && !deps.nativeReviewCapability ? async input => {
        const sessionId = targetDiagnosticsSession(input.sessionId);
        if (sessionId === undefined) return null;
        const result = await deps.confirmReviewAction!({ ...input, sessionId: sessionId ?? undefined }, signal);
        return candidateCurrent() && (!input.sessionId || reviewScopeCurrent(input.sessionId)) ? result : { cancelled: true };
      } : undefined,
    readReviewOriginCapability: approved.id === 'meka-workspace' ? async (sessionId, callId) => {
      const canStartReview = (await readReviewOrigin(sessionId, callId, callId === undefined && deps.nativeReviewCapability)) !== null;
      return callId !== undefined && !isReviewSource(sessionId, callId) ? null : { sessionId, canStartReview };
    } : undefined,
    collectCandidateWorkspaces: approved.id === 'meka-workspace' ? async sessionId => {
      if (!isReviewSource(sessionId)) return null;
      const result = await collectCandidateWorkspaces(deps, sessionId, () => assertReviewScope(sessionId), true, 'plugin');
      return result && reviewScopeCurrent(sessionId) ? result : null;
    } : undefined,
    scanCandidateChanges: approved.id === 'meka-workspace' ? async (sessionId, directories) => {
      if (!isReviewSource(sessionId)) return null;
      const revalidateOrigin = async () => {
        if (!await readReviewOrigin(sessionId)) throw new Error('Review origin changed');
      };
      const result = await scanCandidateChanges(deps, sessionId, directories, () => reviewScopeCurrent(sessionId),
        () => assertReviewScope(sessionId), revalidateOrigin, signal);
      return result && await readReviewOrigin(sessionId) ? result : null;
    } : undefined,
    readFocusedSession: approved.id === 'meka-workspace' ? async () => {
      const focusedId = deps.authorizedReviewSessionId ?? deps.focusedSession();
      if (!focusedId) return { sessionId: null };
      if (!reviewScopeCurrent(focusedId)) return { sessionId: null };
      const session = await deps.session(focusedId);
      if (!reviewScopeCurrent(focusedId) || !session) return { sessionId: null };
      const isPsbRemote = Boolean(parsePsbRemoteHostId(session.remoteHostId)?.trim());
      const isNativeRemote = isPsbRemote || Boolean(mcprReviewInstanceId(session.remoteHostId));
      if (isNativeRemote ? !deps.openReviewDialog || !isMekaNativeReviewOrigin(session) : !isMekaP4ReviewOrigin(session)) {
        return { sessionId: null };
      }
      return {
        sessionId: focusedId,
        ...(session.title ? { title: session.title } : {}),
        ...(isPsbRemote ? { isPsbRemote } : {}),
        ...(!session.remoteHostId && session.workingDir ? { workingDir: session.workingDir } : {}),
      };
    } : undefined,
    readSessionBinding: approved.id === 'meka-workspace' ? async (sessionId, callId) => {
      const session = await readReviewOrigin(sessionId, callId);
      return session ? { sessionId, ...(!session.remoteHostId && session.workingDir ? { workingDir: session.workingDir } : {}) } : null;
    } : undefined,
    checkGitReview: approved.id === 'meka-workspace' ? async input => {
      const kind = input.targetType;
      if (!input.runId || !kind || kind === 'local_p4') return null;
      const run = await readRun(input.runId, kind, true);
      if (!run || !CHECK_STAGES.has(run.pipelineStage)) return null;
      const callSession = input.callId ? deps.callSession(instance, input.callId) : undefined;
      if (input.callId && callSession !== run.sessionId) return null;
      eventSessionId = run.sessionId;
      eventReviewRunId = run.id;
      const authorizedPaths = scopeOf(run);
      if (!authorizedPaths.length) return null;
      if (input.leaseToken && !input.callId && run.pipelineStage === 'local_checking') {
        deps.confirmLocalCheckExecution?.(instance, run.id, run.revision, input.originSessionId);
      }
      const { policy, checkers } = projectPolicy(await deps.policy(run.projectKey, signal), run.policyRevision);
      const assertAuthorizationCurrent = () => {
        if (!runCurrent()) throw new Error('Review authorization expired');
      };
      const assertCurrent = async () => {
        const latest = await readRun(run.id, kind, true);
        if (!latest || !sameScope(run, latest) || latest.headSha !== run.headSha ||
          JSON.stringify(latest.externalReview) !== JSON.stringify(run.externalReview) ||
          latest.remoteProjectId !== run.remoteProjectId || latest.repositoryId !== run.repositoryId ||
          latest.workspaceId !== run.workspaceId || latest.submodulePath !== run.submodulePath ||
          JSON.stringify(latest.snapshot) !== JSON.stringify(run.snapshot))
          throw new Error('Review authorization expired');
      };
      if (kind === 'local_git') {
        const workspace = await readRunWorkspace(run);
        if (!workspace || (input.directory && directoryKey(input.directory) !== directoryKey(workspace.root))) return null;
        const result = await checkLocalGit({ directory: workspace.root, authorizedPaths, policy, checkers, isCurrent: runCurrent, signal });
        await assertCurrent();
        const fresh = await readRunWorkspace(run);
        return fresh?.root === workspace.root ? result : null;
      }
      if (kind === 'mcpr_remote_git') {
        const remoteProjectId = run.remoteProjectId;
        const head = run.externalReview?.commitSha ?? run.headSha;
        if (!deps.mcprReviewProvider || !remoteProjectId || !head || !run.snapshot?.files?.length) return null;
        const provider = deps.mcprReviewProvider(async writing => {
          if (writing || !runCurrent()) throw new Error('Review authorization expired');
        });
        const files = run.snapshot.files.map(file => ({ ...file, action: file.action ?? 'edit', filetype: '', isBinary: file.binary }));
        const snapshotFiles = new Map(run.snapshot.files.map(file => [file.path, file]));
        await assertCurrent();
        const result = await checkRemoteGit({ targetType: kind, files, authorizedPaths, policy, checkers, assertCurrent: assertAuthorizationCurrent, read: async file => {
          if (file.action === 'delete') return null;
          if (file.isBinary) {
            const size = snapshotFiles.get(file.path)?.size ?? await deps.readMcprHeadFileSize?.(remoteProjectId, file.path, head, run.submodulePath);
            return remoteBinaryFile(size);
          }
          if (!provider.readHeadFile) throw new Error('MCPRouter did not provide snapshot file contents');
          return provider.readHeadFile(remoteProjectId, file.path, head, run.submodulePath);
        } });
        await assertCurrent();
        return result;
      }
      const vcs = deps.psbWorkspaceVcs;
      const workspaceId = run.workspaceId ?? run.targetKey;
      const repositoryId = run.repositoryId;
      if (!vcs || !repositoryId || !workspaceId || !runCurrent()) return null;
      const snapshot = await vcs({ workspaceId, repositoryId, action: 'readRepository' });
      if (snapshot.kind !== 'repository' || snapshot.snapshot.truncated ||
        snapshot.snapshot.total !== snapshot.snapshot.changes.length) throw new Error('Incomplete PSB Git change inventory');
      const files = snapshot.snapshot.changes.flatMap(file => {
        const action = ['delete', 'deleted'].includes(file.action) ? 'delete' : ['untracked', 'add'].includes(file.action) ? 'add' : 'edit';
        const rows = [{ ...file, action, filetype: '' }];
        return file.previousPath ? [...rows, { path: file.previousPath, action: 'delete', filetype: '' }] : rows;
      });
      const snapshotFiles = new Map(run.snapshot?.files?.map(file => [file.path, file]));
      await assertCurrent();
      const result = await checkRemoteGit({ targetType: kind, files, authorizedPaths, policy, checkers, assertCurrent: assertAuthorizationCurrent, read: async file => {
        if (file.action === 'delete') return null;
        const response = await vcs({ workspaceId, repositoryId, action: 'readFileDiff', path: file.path });
        if (response.kind !== 'fileDiff' || response.diff.path !== file.path || response.diff.truncated) throw new Error('Incomplete PSB Git file evidence');
        const evidence = snapshotFiles.get(file.path);
        const digest = evidence?.digest ?? (run.fileDigests && Object.hasOwn(run.fileDigests, file.path) ? run.fileDigests[file.path] : undefined);
        return psbGitFileEvidence(file, { ...response.diff, diff: response.diff.text }, evidence?.size, digest);
      } });
      await assertCurrent();
      const fresh = await vcs({ workspaceId, repositoryId, action: 'readRepository' });
      assertAuthorizationCurrent();
      if (fresh.kind !== 'repository' || fresh.snapshot.truncated || fresh.snapshot.total !== fresh.snapshot.changes.length ||
        JSON.stringify(fresh.snapshot.changes) !== JSON.stringify(snapshot.snapshot.changes))
        throw new Error('PSB Git change inventory changed during local checks');
      return result;
    } : undefined,
    repushMcprReview: approved.id === 'meka-workspace' && deps.mcprReviewProvider ? async input => {
      const localFix = input.source === 'local_fix';
      const run = await readRun(input.runId, 'mcpr_remote_git', localFix);
      if (!run || run.revision !== input.expectedRevision) return null;
      const scope = mcprRepushScope(run);
      if (!scope || (run.pipelineStage === 'local_fixing' && !localFix)) return null;
      if (localFix) await assertRepairLease(run, input.leaseToken);
      eventSessionId = run.sessionId;
      const key = JSON.stringify([email, run.id]);
      if (activeMcprRepushes.has(key)) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '该合并请求正在重推，请稍后查看结果。');
      activeMcprRepushes.add(key);
      try {
        const session = await deps.session(run.sessionId);
        if (!runCurrent() || session?.status !== 'active' || session.executionDeviceId || session.deviceLinkDeviceId) return null;
        const sessionInstance = mcprReviewInstanceId(session.remoteHostId);
        if (session.remoteHostId && !sessionInstance) return null;
        const pinnedInstance = run.remoteProjectId ?? sessionInstance;
        if (run.remoteProjectId && (!/^[A-Za-z0-9._-]{1,128}$/u.test(run.remoteProjectId) ||
          (sessionInstance && sessionInstance !== run.remoteProjectId))) return null;
        let verifyRepair: (() => Promise<void>) | undefined;
        let repairRejection: LocalFixRejected | undefined;
        const provider = deps.mcprReviewProvider!(async writing => {
          signal.throwIfAborted();
          if (!runCurrent()) throw new Error('Review authorization expired');
          if (!writing) return;
          const latest = await readRun(run.id, 'mcpr_remote_git', localFix);
          const fresh = await deps.session(run.sessionId);
          if (!latest || !sameScope(run, latest) || JSON.stringify(mcprRepushScope(latest)) !== JSON.stringify(scope) ||
            latest.remoteProjectId !== run.remoteProjectId || latest.submodulePath !== run.submodulePath || latest.rootCheckout !== run.rootCheckout ||
            fresh?.status !== 'active' || fresh.remoteHostId !== session.remoteHostId || fresh.executionDeviceId || fresh.deviceLinkDeviceId || !runCurrent()) {
            throw new Error('Review authorization expired');
          }
          if (localFix) {
            await assertRepairLease(latest, input.leaseToken);
            if (!verifyRepair) throw new Error('Missing local-fix evidence');
            await verifyRepair().catch(error => {
              if (error instanceof LocalFixRejected) repairRejection = error;
              throw error;
            });
          }
        });
        const roots = pinnedInstance ? [pinnedInstance] : run.rootCheckout !== false ? (await provider.listAddableRoots())
          .filter(row => row.repoKey === scope.repoKey).map(row => row.remoteProjectId) : [];
        if (roots.length !== 1 || !runCurrent()) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '无法唯一确认原 MCPRouter 远程项目。');
        const [remoteProjectId] = roots;
        const { candidates } = await provider.scanProjectRepos(remoteProjectId, { requireExactScope: true });
        const matching = candidates.filter(row => row.remoteProjectId === remoteProjectId && row.repoKey === scope.repoKey &&
          row.targetKey === ('mcpr:' + remoteProjectId + (row.submodulePath ? '#' + row.submodulePath : '')) &&
          (run.rootCheckout === undefined || row.rootCheckout === run.rootCheckout) &&
          (run.submodulePath === undefined || row.submodulePath === run.submodulePath));
        const onSourceBranch = matching.filter(row => row.branch === scope.sourceBranch);
        const matches = onSourceBranch.length ? onSourceBranch : matching;
        if (matches.length !== 1 || !runCurrent()) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '无法确认原合并请求对应的仓库和源分支。');
        const [candidate] = matches;
        const { submodulePath } = candidate;
        const authorized = new Set(scope.selectedPaths);
        const selectedPaths = localFix ? Object.keys(input.expectedDigests!).sort() : scope.selectedPaths;
        if (localFix && selectedPaths.some(file => !authorized.has(file)))
          throw new LocalFixRejected('LOCAL_FIX_SCOPE_VIOLATION', 'Git repair evidence exceeds the authorized selection');
        try { assertMcprRepushSelection(candidate, selectedPaths); }
        catch (error) { throw createIpcError('MEKA_REVIEW_UNAVAILABLE', error instanceof Error ? error.message : '无法验证本次重推的选中文件。'); }
        if (localFix) {
          const configured = projectPolicy(await deps.policy(run.projectKey, signal), run.policyRevision);
          verifyRepair = async () => {
            const fresh = (await provider.scanProjectRepos(remoteProjectId, { requireExactScope: true })).candidates
              .find(row => row.targetKey === candidate.targetKey && row.repoKey === scope.repoKey);
            if (!fresh || fresh.truncated || fresh.workspaceBusy || fresh.vcsState !== 'ready' ||
              fresh.changedFiles.some(file => !authorized.has(file.path) || (file.movedFile && !authorized.has(file.movedFile))))
              throw new LocalFixRejected('LOCAL_FIX_SCOPE_VIOLATION', 'Git repair changes exceed the authorized selection');
            try { assertMcprRepushSelection(fresh, selectedPaths); }
            catch { throw new LocalFixRejected('LOCAL_FIX_DIGEST_DRIFT', 'Git repair files changed before push'); }
            const files = fresh.changedFiles.map(file => ({ ...file, filetype: '', isBinary: file.binary === true, isExclusiveLock: false }));
            const read = provider.readFullFileDiff;
            if (!read) throw new LocalFixRejected('LOCAL_FIX_DIGEST_DRIFT', 'MCPRouter did not provide full Git repair evidence');
            const captured = await captureGitRepair(files, file => read(remoteProjectId, file.path, submodulePath))
              .catch(() => { throw new LocalFixRejected('LOCAL_FIX_DIGEST_DRIFT', 'Could not verify complete Git repair digests'); });
            assertLocalFixDigests(input.expectedDigests!, captured.fileDigests);
            const guards = evaluateAutoFixGuards({ authorizedPaths: scope.selectedPaths, currentFiles: files, diffText: captured.diffText,
              requiredDiffPaths: files.map(file => file.path).filter(file => !captured.emptyAddPaths.has(file)),
              policy: { protectedPaths: configured.protectedPaths, highRiskPaths: configured.risk } });
            if (!guards.passed) throw new LocalFixRejected('LOCAL_FIX_SCOPE_VIOLATION', 'Host auto-fix guards did not pass');
          };
          await verifyRepair();
        }
        const receipts = await provider.publishReview([{ remoteProjectId, submodulePath,
          submoduleTargetBranch: submodulePath ? scope.targetBranch : undefined, selectedPaths,
          title: run.submitTitle?.trim() || run.jiraKey, commitMessage: input.message, description: input.description ?? run.description ?? undefined,
          existingBranch: scope.sourceBranch, expectedMergeRequestUrl: scope.mergeRequestUrl,
          ...(localFix ? { expectedAppendSha: scope.previousSha, requireExpectedAppendSha: true } : {}) }]).catch(error => {
            if (repairRejection) throw repairRejection;
            throw createIpcError('MEKA_REVIEW_UNAVAILABLE', error instanceof Error ? error.message : '无法重推原 GitLab 合并请求。');
          });
        if (!runCurrent()) return null;
        const [receipt] = receipts;
        if (receipts.length !== 1 || receipt.remoteProjectId !== remoteProjectId || receipt.submodulePath !== submodulePath ||
          receipt.repoKey !== scope.repoKey || receipt.mergeRequestIid !== scope.mergeRequestIid || receipt.mergeRequestUrl !== scope.mergeRequestUrl ||
          receipt.sourceBranch !== scope.sourceBranch || receipt.targetBranch !== scope.targetBranch ||
          !/^[a-f\d]{40}$/iu.test(receipt.commitSha) || receipt.commitSha.toLowerCase() === scope.previousSha) {
          throw createIpcError('MEKA_REVIEW_UNAVAILABLE', 'MCPRouter 回执未确认原合并请求上的新提交。');
        }
        const { mergeRequestIid, mergeRequestUrl, sourceBranch, targetBranch, commitSha, snapshot } = receipt;
        const externalReview = { mergeRequestIid, mergeRequestUrl, sourceBranch, targetBranch, commitSha };
        return { externalReview, ...(snapshot ? { snapshot } : {}), ...reviewUpdateSource(input) };
      } finally {
        activeMcprRepushes.delete(key);
      }
    } : undefined,
    readReviewRunBinding: approved.id === 'meka-workspace' ? async runId => {
      const run = await readRun(runId);
      if (!run) return null;
      scopeOf(run);
      const workspace = await readRunWorkspace(run);
      if (!workspace) return null;
      const latest = await readRun(runId);
      if (!latest || !sameScope(run, latest)) return null;
      const fresh = await readRunWorkspace(latest);
      return fresh?.root === workspace.root && fresh.workingDir === workspace.workingDir
        ? { runId, sessionId: run.sessionId, workingDir: run.targetKey, deviceId }
        : null;
    } : undefined,
    authorize: async (_instance, callId, input) => {
      const localFix = 'source' in input && input.source === 'local_fix';
      const localExecutor = localFix || input.action === 'local_check' || input.action === 'evaluate_guards';
      if (localFix && approved.id !== 'meka-workspace') return null;
      const callSession = callId ? deps.callSession(instance, callId) : undefined;
      if (callId && !callSession) return null;
      const focused = deps.focusedSession();
      let sessionId = callSession ?? focused;
      let run: MekaP4Run | undefined;
      const boundRun = approved.id === 'meka-workspace' && input.runId;
      const isCurrent = () => !signal.aborted && current() &&
        (!boundRun || runCurrent()) &&
        (callId ? deps.callSession(instance, callId) === sessionId : input.runId ? true : deps.focusedSession() === focused);
      if (boundRun) {
        run = (await readRun(boundRun, 'local_p4', localExecutor)) ?? undefined;
        if (!run || (callSession && run.sessionId !== callSession)) return null;
        sessionId = run.sessionId;
      } else if (approved.id === 'meka-workspace') {
        if (input.action !== 'inspect_workspace') return null;
      } else if (input.runId || input.action !== 'inspect_workspace') {
        if (!input.runId && !sessionId) return null;
        const rows = await deps.runs(input.runId ? { runId: input.runId } : { sessionId: sessionId! }, signal);
        const candidates = rows.filter(r => r.targetType === 'local_p4' && (input.runId ? r.id === input.runId : r.sessionId === sessionId) &&
          !TERMINAL_STAGES.has(r.pipelineStage));
        if (candidates.length !== 1) return null;
        run = candidates[0];
        if (callSession && run.sessionId !== callSession) return null;
        sessionId = run.sessionId;
      }
      if (!sessionId || !isCurrent()) return null;
      if (localFix && run) await assertRepairLease(run, input.leaseToken);
      const pinnedSession = sessionId;
      let session: Session | null = null;
      let workspace: Awaited<ReturnType<typeof readRunWorkspace>> = null;
      let root: string;
      if (boundRun && run) {
        workspace = await readRunWorkspace(run);
        if (!workspace || (input.directory === undefined ? input.action !== 'local_check' :
          !path.isAbsolute(input.directory) || directoryKey(input.directory) !== directoryKey(workspace.root))) return null;
        root = workspace.root;
      } else {
        session = await deps.session(pinnedSession);
        if (!isCurrent() || session?.status !== 'active' || session.remoteHostId || session.deviceLinkDeviceId || !session.workingDir ||
          (approved.id === 'meka-workspace' && !isMekaP4ReviewOrigin(session))) return null;
        root = await workspaceDirectory(session.workingDir);
        if (run && (!path.isAbsolute(run.targetKey) || await workspaceDirectory(run.targetKey) !== root)) return null;
        if (input.action !== 'inspect_workspace' && (!input.directory || await workspaceDirectory(input.directory) !== root)) return null;
      }
      if (!isCurrent()) return null;
      eventSessionId = pinnedSession;
      eventReviewRunId = run?.id;
      const pinned = run;
      const authoritativePaths = run && (boundRun || input.action !== 'inspect_workspace') ? scopeOf(run) : [];
      if (boundRun && run && input.action === 'local_check' && input.leaseToken && !callId && run.pipelineStage === 'local_checking') {
        deps.confirmLocalCheckExecution?.(instance, run.id, run.revision, input.originSessionId);
      }
      const revalidate = async () => {
        if (boundRun && pinned && workspace) {
          const latest = await readRun(boundRun, 'local_p4', localExecutor);
          if (!latest || !sameScope(pinned, latest)) throw new P4WriteRejected('PSB review state or authorized scope changed');
          const fresh = await readRunWorkspace(latest);
          if (isCurrent() && fresh?.root === root && fresh.workingDir === workspace.workingDir) return;
          controller.abort();
          throw new Error('Task workspace authorization changed');
        }
        const fresh = await deps.session(pinnedSession);
        if (!isCurrent() || fresh?.status !== 'active' || fresh.remoteHostId || fresh.deviceLinkDeviceId ||
          fresh.workingDir !== session?.workingDir || (approved.id === 'meka-workspace' && !isMekaP4ReviewOrigin(fresh))) {
          controller.abort();
          throw new Error('Task workspace authorization changed');
        }
      };
      const cli = typeof deps.cli === 'function' ? await deps.cli() : deps.cli;
      const auth = { pluginId: approved.id, workspaceRoot: root, isCurrent, revalidate, signal, cli,
        boundDirectory: boundRun ? root : undefined };
      if (input.action === 'inspect_workspace') {
        if (!boundRun) return auth;
        if (!authoritativePaths.length) {
          return run && !run.scopeLocked && run.clNumber == null && ['collecting', 'organizing_cl'].includes(run.pipelineStage) ? auth : null;
        }
        const allowed = new Set(authoritativePaths);
        const inspectPaths = input.paths?.map(relativeFile) ?? authoritativePaths;
        return inspectPaths.every(name => allowed.has(name)) ? { ...auth, inspectPaths } : null;
      }
      if (!run || !pinned || !Number.isSafeInteger(run.revision)) return null;
      const revalidateWrite = localFix ? async () => {
        await revalidate();
        await assertRepairLease(pinned, input.leaseToken);
      } : boundRun ? undefined : async () => {
        const rows = await deps.runs({ runId: pinned.id }, signal);
        if (!isCurrent() || rows.length !== 1 || !sameScope(pinned, rows[0])) throw new P4WriteRejected('PSB review state or authorized scope changed');
      };
      const roots = await snapshotWritableRoots([root, ...(cli?.writableRoots ?? [])]);
      const initialReviewId = await resolveRunReviewKey(deps.journalDirectory, roots, reviewKey(pinned), root);
      const binding = (previousCl?: number): P4ReviewBinding => ({
        id: previousCl === undefined ? initialReviewId : reviewKey(pinned, previousCl), journalDirectory: deps.journalDirectory, runRevision: pinned.revision,
        ...(localFix && { preventRepairAfterRevert: true }),
      });
      let review = binding();
      const runnerFor = (review: P4ReviewBinding) => createP4AtomicRunner({ ...auth, execP4: deps.execP4, review, revalidateWrite });
      let generation = await runnerFor(review).readReviewGeneration({ directory: root });
      for (let attempt = 0; run.clNumber != null && generation.changelist !== run.clNumber && generation.changelist && attempt < 32; attempt++) {
        review = binding(generation.changelist);
        generation = await runnerFor(review).readReviewGeneration({ directory: root });
      }
      const recoverBoundCl = input.action === 'prepare_cl' && input.reuseChangelist !== undefined &&
        generation.changelist === undefined && !generation.pending && input.reuseChangelist === run.clNumber;
      if (!isCurrent() || run.clNumber != null && generation.changelist !== run.clNumber && !recoverBoundCl) return null;
      if ((localFix || input.action === 'evaluate_guards') && generation.postShelveRevert) {
        throw new Error('Restore the shelved changes in your workspace and update the review before attempting a repair');
      }
      const checksFor = async (review: P4ReviewBinding, baseline: NonNullable<typeof generation.baseline>, changelist: number): Promise<MekaP4CheckBinding> => {
        const configured = projectPolicy(await deps.policy(pinned.projectKey, signal), pinned.policyRevision);
        const runner = runnerFor(review);
        return {
          baseline, authorizedPaths: authoritativePaths.length ? authoritativePaths : baseline.authorizedPaths,
          policy: configured.policy, projectCheckers: configured.checkers,
          guardPolicy: { protectedPaths: configured.protectedPaths, highRiskPaths: configured.risk },
          requireAutoFixGuards: localFix || !['organizing_cl', 'local_checking'].includes(pinned.pipelineStage) || (pinned.localRound ?? 0) > 0,
          captureChanges: () => runner.captureReviewChanges({ directory: root }, baseline, [changelist], localFix),
        };
      };
      if (input.action === 'prepare_cl') {
        if (run.jiraKey !== input.jiraKey || (!localFix && !PREPARE_STAGES.has(run.pipelineStage)) || run.submittedChangelist) return null;
        if (localFix && (!generation.changelist || input.reuseChangelist !== generation.changelist ||
          !generation.baseline || !authoritativePaths.length)) return null;
        const allowedReopen = new Set(reopenScopeOf(run));
        if (input.allowReopenFromChangelists?.some(cl => !allowedReopen.has(cl))) return null;
        const paths = input.paths.map(relativeFile);
        if (authoritativePaths.length ? paths.some(name => !authoritativePaths.includes(name)) ||
          (boundRun && new Set(paths).size !== authoritativePaths.length) : run.scopeLocked || run.clNumber != null) return null;
        if (!authoritativePaths.length) {
          if (!['collecting', 'organizing_cl'].includes(run.pipelineStage)) return null;
          const { policy } = projectPolicy(await deps.policy(run.projectKey, signal), run.policyRevision);
          if (paths.some(name => policy.allowedPathPrefixes && !pathListed(name, policy.allowedPathPrefixes) || pathListed(name, policy.protectedPaths))) return null;
        }
        if (input.reuseChangelist !== undefined && input.reuseChangelist !== (run.clNumber ?? generation.changelist)) return null;
        if (recoverBoundCl) review.authorizedReuseChangelist = input.reuseChangelist;
        if (generation.shelf) {
          if (generation.pending || !generation.changelist || run.clNumber !== generation.changelist ||
              !generation.baseline || paths.length !== authoritativePaths.length ||
              (!localFix && !['local_checking', 'remote_fixing'].includes(run.pipelineStage)) ||
              (generation.shelf.runRevision !== undefined && generation.shelf.runRevision >= run.revision)) return null;
          if (input.reuseChangelist === undefined) review = { ...binding(generation.changelist), previousBaseline: generation.baseline };
        }
        return { ...auth, review, revalidateWrite,
          checks: localFix ? await checksFor(review, generation.baseline!, generation.changelist!) : undefined };
      }
      const { baseline, changelist } = generation;
      if (input.action === 'local_check' && generation.shelf && changelist && CHECK_STAGES.has(run.pipelineStage)) {
        const shelf = generation.shelf;
        if (run.fileDigests && !matchesCleanupDigests(shelf.digests, run.fileDigests)) {
          throw new Error('The verified Perforce shelf does not match the review files');
        }
        const configured = projectPolicy(await deps.policy(pinned.projectKey, signal), pinned.policyRevision);
        const authorizedPaths = authoritativePaths.length ? authoritativePaths : baseline?.authorizedPaths;
        if (!isCurrent() || !authorizedPaths?.length) return null;
        const runner = runnerFor(review);
        return { ...auth, review, shelfCheck: {
          policyRevision: configured.policy.policyRevision,
          run: () => runner.checkReviewShelf({ directory: root, changelist, shelfRevision: shelf.version,
            policy: configured.policy, authorizedPaths, projectCheckers: configured.checkers }),
        } };
      }
      if (!baseline || !changelist) return null;
      if (input.action === 'cleanup_after_submit') {
        if (!KEPT_STAGES.has(run.pipelineStage) || run.submittedChangelist !== input.submittedChangelist || run.clNumber !== input.changelist) return null;
        const shelf = generation.shelf;
        const serverDigests = run.fileDigests;
        if (!shelf || !serverDigests || !matchesCleanupDigests(shelf.digests, serverDigests) ||
            !matchesCleanupDigests(shelf.digests, input.expectedDigests)) return null;
        review.submitted = { changelist: run.submittedChangelist, shelfRevision: shelf.version };
        return { ...auth, review, revalidateWrite, expectedCleanupDigests: shelf.digests };
      }
      if (!CHECK_STAGES.has(run.pipelineStage)) return null;
      if (input.action === 'shelve_for_review') {
        const reviewId = run.reviewId || run.previousReviewId || generation.swarmReviewId;
        if ((localFix ? run.pipelineStage !== 'local_fixing' : !['pending_local_check', 'local_checking'].includes(run.pipelineStage)) ||
            run.submittedChangelist || run.clNumber !== input.changelist ||
            (input.existingReviewId !== undefined && input.existingReviewId !== String(reviewId)) ||
            !authoritativePaths.length || baseline.authorizedPaths.some(name => !authoritativePaths.includes(name)) ||
            (boundRun && baseline.authorizedPaths.length !== authoritativePaths.length)) return null;
        if (reviewId != null) review.authorizedSwarmReviewId = String(reviewId);
        if (!localFix && input.ensureSwarmReview === true) return { ...auth, review, revalidateWrite };
      }
      const checks = await checksFor(review, baseline, changelist);
      if (!isCurrent()) return null;
      return { ...auth, review, checks, revalidateWrite };
    },
  }, instance, request);
  if (signal.aborted || !current()) {
    record(false, 'CANCELLED');
    if (result.ok && request.action === 'confirm_review_action') return { ok: true as const, result: { cancelled: true as const } };
    return { ok: false as const, code: 'CANCELLED', message: 'Workspace authorization expired' };
  }
  if (result.ok) {
    const timedOut = 'timedOut' in result.result && result.result.timedOut === true;
    record(!timedOut, timedOut ? 'MEKA_REVIEW_TIMEOUT' : undefined);
  } else if (managedFailureRecorded) {
    return result;
  } else if ('code' in result) {
    record(false, 'details' in result ? (result.details as { code?: string } | undefined)?.code ?? result.code : result.code, result.message);
  } else record(false, result.error?.code, result.error?.message);
  return result;
  } catch (error) {
    if (signal.aborted || !current()) {
      record(false, 'CANCELLED');
      return { ok: false as const, code: 'CANCELLED', message: 'Workspace authorization expired' };
    }
    record(false, 'P4_FAILED');
    throw error;
  } finally { clearInterval(timer); }
}
