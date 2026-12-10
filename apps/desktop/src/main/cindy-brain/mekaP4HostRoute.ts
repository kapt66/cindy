import { createHash } from 'node:crypto';
import path from 'node:path';
import { getActiveAppSession } from '../appSessionState.js';
import { mapWithConcurrency } from '../git-review/cappedDiff.js';
import {
  bindWorkspace, createP4AtomicRunner, pathListed, P4WriteRejected, relativeFile, workspaceDirectory,
  type P4CliProfile, type P4ReviewBinding, type LocalCheckInput, type LocalPolicy, type ProjectCheckers, type ExecP4,
} from '../meka-p4-host/index.js';
import { handleMekaP4HostRequest, type MekaP4CandidateChanges, type MekaP4CandidateWorkspaces, type MekaP4CheckBinding } from './mekaP4Slot.js';
import { parsePluginInstanceId } from '../../shared/pluginIdentity.js';
import { verifyInstalledMarketManifest, type InstalledMarketManifestIdentity } from '../plugin-market/installedManifestIdentity.js';
import type { MarketInstallationLookup } from './connectionAudienceResolver.js';
import type { GhostInstallReceipt } from './ghostInstallReceipt.js';
import { createIpcError } from '../../shared/ipc-errors.js';
import { readPsbSessionProjectId } from '../../shared/psb-remote-project.js';
import { parsePsbProjectHostId } from '../../shared/remoteProjectBackend.js';
import { MCPR_REMOTE_HOST_PREFIX, parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import { isMekaAssistantSession, type MekaAssistantSessionLike } from '../../shared/mekaAssistantSession.js';
import { p4ScanDiagnostic, p4ScanDiagnosticCode, P4CliDiagnostic, type P4ScanOptions, type P4ScanResult } from '../meka-p4-host/p4AtomicRunner.js';
import { recordMekaReviewEvent } from '../meka-psb/mekaReviewEventRing.js';
import type { MekaP4SlotDeps, MekaReviewOriginScope } from './mekaP4Slot.js';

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
    // The existing Connection resolver proves this runtime ID was registered as an approved root development install.
    if (id !== 'meka-workspace' || resolveConnectionPlugin() !== id) return null;
  } else {
    if (market.kind !== 'found' || !market.record.installed || market.record.ghostId !== id ||
        market.record.source !== 'market' || market.record.namespace != null || market.record.sha256 !== receipt.packageSha256 ||
        !verifyInstalledMarketManifest(market.record, installed)) return null;
    // The manual plugin has no OIDC declaration. The workspace plugin uses the existing
    // Connection resolver's Meka-channel decision in addition to the exact receipt check.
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

/** Shared by ghost-pipe:send and the installation-backed integration test. */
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
    (session.remoteHostId?.startsWith('psb:') === true || Boolean(mcprReviewInstanceId(session.remoteHostId)) || isMekaAssistantSession(session));
}

function mcprReviewInstanceId(host: string | null | undefined) {
  const id = parseMcprRemoteHostId(host);
  return id && /^[A-Za-z0-9._-]{1,128}$/u.test(id) ? id : null;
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

/** undefined is a different PSB action. null is an invalid attempt to start a review. */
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
  localRound?: number;
  ownerEmail?: string; originSessionId?: string; sourceDeviceId?: string | null; sourceKind?: string;
  activeLease?: { ownerEmail: string; deviceId: string; claimedStage: string } | null;
  authorizedPaths?: string[]; scopeLocked?: boolean;
  allowReopenFromChangelists?: number[];
  snapshot?: { files?: { path: string; digest: string }[] }; fileDigests?: Record<string, string>;
}
type Policy = {
  policyRevision: number;
  localChecks: { allowedPathPrefixes: string[]; namePatterns: string[]; maxFileBytes: number; protectedPaths: string[]; checkerIds: string[] };
  risk: { pathPrefixes: string[] };
};
export interface MekaP4HostRouteDeps {
  current(): boolean;
  approvedPlugin(instance: string): { id: string; revision: string } | null;
  callSession(instance: string, callId: string): string | undefined;
  reviewCallSession?(instance: string, callId: string, approvalRevision: string): string | null;
  focusedSession(): string | null;
  openReviewDialog?(sessionId: string): boolean;
  diagnoseReview?: MekaP4SlotDeps['diagnoseReview'];
  openReviewDiagnostics?(sessionId: string | null): boolean;
  acceptDiagnosticsSnapshot?: MekaP4SlotDeps['acceptDiagnosticsSnapshot'];
  /** Only supplied by the host after binding an invocation to a specific session. */
  authorizedReviewSessionId?: string;
  nativeReviewCapability?: true;
  session(id: string): Promise<Session | null>;
  psbSessionStatus?: ReadPsbSessionStatus;
  deviceId(): string;
  reviewAccountEmail?(): string | null;
  orcaCandidateMembers(originSessionId: string, workSessionId?: string): Promise<OrcaCandidateMember[]>;
  runs(input: { sessionId?: string; runId?: string }, signal: AbortSignal): Promise<MekaP4Run[]>;
  policy(projectKey: string, signal: AbortSignal): Promise<unknown>;
  journalDirectory: string;
  cli?: P4CliProfile | (() => Promise<P4CliProfile | undefined>);
  execP4?: ExecP4;
}
const KEPT_STAGES = new Set(['local_cleaning', 'paused_cleanup_blocked']);
const PREPARE_STAGES = new Set(['collecting', 'organizing_cl', 'local_checking', 'remote_fixing']);
const CHECK_STAGES = new Set(['organizing_cl', 'local_checking', 'local_fixing', 'remote_fixing', 'remote_reviewing', 'gate_checking']);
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
  // Limit rules to bounded regular expressions without grouping, backreferences or lookaround.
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
function reviewKey(run: MekaP4Run, previousCl?: number) {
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
    run.clNumber === latest.clNumber && run.submittedChangelist === latest.submittedChangelist && run.scopeLocked === latest.scopeLocked &&
    run.ownerEmail === latest.ownerEmail && run.originSessionId === latest.originSessionId &&
    run.sourceDeviceId === latest.sourceDeviceId && run.sourceKind === latest.sourceKind && run.localRound === latest.localRound &&
    run.activeLease?.ownerEmail === latest.activeLease?.ownerEmail && run.activeLease?.deviceId === latest.activeLease?.deviceId &&
    run.activeLease?.claimedStage === latest.activeLease?.claimedStage &&
    JSON.stringify(scopeOf(run)) === JSON.stringify(scopeOf(latest)) &&
    JSON.stringify(reopenScopeOf(run)) === JSON.stringify(reopenScopeOf(latest));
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
  includeRemote: boolean, nativeOrigin = false, includeLocal = true, resolvedScope?: MekaReviewOriginScope,
  includePsbProjects = true): Promise<MekaP4CandidateWorkspaces | null> {
  assertCurrent();
  const origin = await deps.session(originSessionId);
  assertCurrent();
  if (!origin || !(nativeOrigin ? isMekaNativeReviewOrigin(origin) : isMekaP4ReviewOrigin(origin))) return null;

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
    return fresh && (nativeOrigin ? isMekaNativeReviewOrigin(fresh) : isMekaP4ReviewOrigin(fresh)) &&
      fresh.remoteHostId === origin.remoteHostId && fresh.workingDir === origin.workingDir;
  };
  const result: MekaP4CandidateWorkspaces = { originSessionId, originScope, deviceId: deps.deviceId(),
    localCandidates: [], linkedRemoteWorkspaces: [], linkedRemoteProjects: [] };
  if (originScope.kind === 'remote_workspace' && includeRemote) {
    result.linkedRemoteWorkspaces.push({ sourceKind: 'main_session', sessionId: originSessionId,
      sourceSessionIds: [originSessionId], ...(origin.title ? { title: origin.title } : {}),
      psbSessionId: originScope.psbSessionId, workspaceId: originScope.workspaceId });
  }
  if (originScope.kind !== 'local_session' || (!includeLocal && !includeRemote)) return await originStillMatches() ? result : null;

  const members = await deps.orcaCandidateMembers(originSessionId);
  assertCurrent();
  // Prefer the selected session even when multiple members use the same checkout.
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
    if (!session.remoteHostId && includeLocal && session.workingDir) {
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

function candidateFileAction(action: string): 'add' | 'edit' | 'delete' {
  switch (action) {
    case 'add':
    case 'branch':
    case 'move/add': return 'add';
    case 'delete':
    case 'move/delete': return 'delete';
    case 'edit':
    case 'integrate':
    case 'import': return 'edit';
    default: throw new Error('Unsupported P4 file action');
  }
}

type CandidateScanEntry = MekaP4CandidateChanges['results'][number] &
  Pick<P4ScanResult, 'vcsState'> & { errorCode?: string };
type CandidateScanResult = Omit<MekaP4CandidateChanges, 'results'> & { results: CandidateScanEntry[] };

export async function scanCandidateChanges(deps: CandidateDeps, sessionId: string, directories: string[],
  isCurrent: () => boolean, assertCurrent: () => void, revalidateOrigin: () => Promise<void>,
  signal: AbortSignal, nativeOrigin = false, scanOptions: P4ScanOptions = {}): Promise<CandidateScanResult | null> {
  const account = getActiveAppSession();
  const candidates = await collectCandidateWorkspaces(deps, sessionId, assertCurrent, false, nativeOrigin);
  assertCurrent();
  if (!candidates) return null;
  const allowed = new Map(candidates.localCandidates.map(({ canonicalDir }) => [directoryKey(canonicalDir), canonicalDir]));
  const roots: string[] = [];
  for (const directory of directories) {
    // Compare against canonical spellings before touching the filesystem.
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
        signal, revalidate: revalidateOrigin,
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
      const files = changed.map(({ path, action, isBinary, changelist, shelved, conflict, lockedBy, movedFile, unopened }) => ({
        path, action: candidateFileAction(action), isBinary, shelved, conflict, lockedBy, movedFile,
        ...(unopened ? { unopened: true } : {}),
        // Installed plugins historically receive a numeric CL when the file is open in a numbered CL.
        ...(nativeOrigin ? { changelist } : changelist && changelist !== 'default' ? { changelist: Number(changelist) } : {}),
      }));
      return { directory: root, hasChanges: files.length > 0, files, ...(p4Client ? { p4Client } : {}),
        ...(warnings.length ? { warnings } : {}), vcsState };
    } catch (error) {
      assertCurrent();
      return { directory: root, hasChanges: false, files: [], vcsState: 'ready',
        error: p4ScanDiagnostic(error), errorCode: p4ScanDiagnosticCode(error) };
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

/** Entry used by the Electron IPC and exercised with the same ghostPageBridge envelope in tests. */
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
  const readRun = async (runId: string) => {
    if (!runCurrent()) return null;
    const rows = await deps.runs({ runId }, signal);
    if (!runCurrent() || rows.length !== 1) return null;
    const [run] = rows;
    if (run.id !== runId || run.targetType !== 'local_p4' || TERMINAL_STAGES.has(run.pipelineStage) ||
        !Number.isSafeInteger(run.revision) || run.revision < 1 || run.ownerEmail?.trim().toLowerCase() !== email ||
        (run.sourceDeviceId != null && run.sourceDeviceId !== deviceId) ||
        (run.activeLease && (run.activeLease.deviceId !== deviceId || run.activeLease.ownerEmail?.toLowerCase() !== email))) return null;
    return run;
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
    try { if (current()) return; } catch { /* Authorization can disappear while its receipt is being read. */ }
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
      sessionId: eventSessionId,
      durationMs: Math.round(performance.now() - started), ok, errorCode, message,
      timedOut: errorCode === 'P4_TIMEOUT' || errorCode === 'MEKA_REVIEW_TIMEOUT' });
  };
  try {
  const result = await handleMekaP4HostRequest({
    execP4: deps.execP4,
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
    openReviewDialog: approved.id === 'meka-workspace' ? async requestedSessionId => {
      const sessionId = requestedSessionId ?? deps.authorizedReviewSessionId ?? deps.focusedSession();
      return !!sessionId && await readReviewOrigin(sessionId, undefined, true) !== null &&
        reviewScopeCurrent(sessionId) && deps.openReviewDialog?.(sessionId) === true;
    } : undefined,
    readReviewOriginCapability: approved.id === 'meka-workspace' ? async (sessionId, callId) => {
      const canStartReview = (await readReviewOrigin(sessionId, callId, deps.nativeReviewCapability)) !== null;
      return callId !== undefined && !isReviewSource(sessionId, callId) ? null : { sessionId, canStartReview };
    } : undefined,
    collectCandidateWorkspaces: approved.id === 'meka-workspace' ? async sessionId => {
      if (!isReviewSource(sessionId)) return null;
      const result = await collectCandidateWorkspaces(deps, sessionId, () => assertReviewScope(sessionId), true, true);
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
        run = (await readRun(boundRun)) ?? undefined;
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
      const pinnedSession = sessionId;
      let session: Session | null = null;
      let workspace: Awaited<ReturnType<typeof readRunWorkspace>> = null;
      let root: string;
      if (boundRun && run) {
        workspace = await readRunWorkspace(run);
        if (!workspace || !path.isAbsolute(input.directory) || directoryKey(input.directory) !== directoryKey(workspace.root)) return null;
        root = workspace.root;
      } else {
        session = await deps.session(pinnedSession);
        if (!isCurrent() || session?.status !== 'active' || session.remoteHostId || session.deviceLinkDeviceId || !session.workingDir ||
          (approved.id === 'meka-workspace' && !isMekaP4ReviewOrigin(session))) return null;
        root = await workspaceDirectory(session.workingDir);
        if (run && (!path.isAbsolute(run.targetKey) || await workspaceDirectory(run.targetKey) !== root)) return null;
        if (input.action !== 'inspect_workspace' && await workspaceDirectory(input.directory) !== root) return null;
      }
      if (!isCurrent()) return null;
      eventSessionId = pinnedSession;
      const pinned = run;
      const authoritativePaths = run && (boundRun || input.action !== 'inspect_workspace') ? scopeOf(run) : [];
      const revalidate = async () => {
        if (boundRun && pinned && workspace) {
          const latest = await readRun(boundRun);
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
          // A legacy single run can discover its initial scope only before it binds a CL.
          return run && !run.scopeLocked && run.clNumber == null && ['collecting', 'organizing_cl'].includes(run.pipelineStage) ? auth : null;
        }
        const allowed = new Set(authoritativePaths);
        const inspectPaths = input.paths?.map(relativeFile) ?? authoritativePaths;
        return inspectPaths.every(name => allowed.has(name)) ? { ...auth, inspectPaths } : null;
      }
      if (!run || !pinned || !Number.isSafeInteger(run.revision)) return null;
      const revalidateWrite = boundRun ? undefined : async () => {
        const rows = await deps.runs({ runId: pinned.id }, signal);
        if (!isCurrent() || rows.length !== 1 || !sameScope(pinned, rows[0])) throw new P4WriteRejected('PSB review state or authorized scope changed');
      };
      const binding = (previousCl?: number): P4ReviewBinding => ({
        id: reviewKey(pinned, previousCl), journalDirectory: deps.journalDirectory, runRevision: pinned.revision,
      });
      let review = binding();
      const runnerFor = (review: P4ReviewBinding) => createP4AtomicRunner({ ...auth, execP4: deps.execP4, review, revalidateWrite });
      let generation = await runnerFor(review).readReviewGeneration({ directory: root });
      for (let attempt = 0; run.clNumber != null && generation.changelist !== run.clNumber && generation.changelist && attempt < 32; attempt++) {
        review = binding(generation.changelist);
        generation = await runnerFor(review).readReviewGeneration({ directory: root });
      }
      if (!isCurrent() || run.clNumber != null && generation.changelist !== run.clNumber) return null;
      if (input.action === 'prepare_cl') {
        if (run.jiraKey !== input.jiraKey || !PREPARE_STAGES.has(run.pipelineStage) || run.submittedChangelist) return null;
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
        if (generation.shelf) {
          if (generation.pending || !generation.changelist || run.clNumber !== generation.changelist ||
              !generation.baseline || paths.length !== authoritativePaths.length ||
              !['local_checking', 'remote_fixing'].includes(run.pipelineStage) ||
              (generation.shelf.runRevision !== undefined && generation.shelf.runRevision >= run.revision)) return null;
          review = { ...binding(generation.changelist), previousBaseline: generation.baseline };
        }
        return { ...auth, review, revalidateWrite };
      }
      const runner = runnerFor(review);
      const { baseline, changelist } = generation;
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
      if (input.action === 'shelve_for_review' && (run.pipelineStage !== 'local_checking' || run.submittedChangelist || run.clNumber !== input.changelist ||
          !authoritativePaths.length || baseline.authorizedPaths.some(name => !authoritativePaths.includes(name)) ||
          (boundRun && baseline.authorizedPaths.length !== authoritativePaths.length))) return null;
      const configured = projectPolicy(await deps.policy(run.projectKey, signal), run.policyRevision);
      if (!isCurrent()) return null;
      const checks: MekaP4CheckBinding = {
        baseline, authorizedPaths: authoritativePaths.length ? authoritativePaths : baseline.authorizedPaths,
        policy: configured.policy, projectCheckers: configured.checkers,
        guardPolicy: { protectedPaths: configured.protectedPaths, highRiskPaths: configured.risk },
        requireAutoFixGuards: !['organizing_cl', 'local_checking'].includes(run.pipelineStage) || (run.localRound ?? 0) > 0,
        captureChanges: () => runner.captureReviewChanges({ directory: root }, baseline, [changelist]),
      };
      return { ...auth, review, checks, revalidateWrite };
    },
  }, instance, request);
  if (signal.aborted || !current()) {
    record(false, 'CANCELLED');
    return { ok: false as const, code: 'CANCELLED', message: 'Workspace authorization expired' };
  }
  if (result.ok) {
    const timedOut = 'timedOut' in result.result && result.result.timedOut === true;
    record(!timedOut, timedOut ? 'MEKA_REVIEW_TIMEOUT' : undefined);
  } else if ('code' in result) {
    record(false, 'details' in result ? result.details?.code ?? result.code : result.code, result.message);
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
