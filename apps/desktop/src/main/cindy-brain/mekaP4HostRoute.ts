import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  bindWorkspace, createP4AtomicRunner, pathListed, P4WriteRejected, relativeFile, workspaceDirectory,
  type P4CliProfile, type P4ReviewBinding, type LocalPolicy, type ProjectCheckers, type ExecP4,
} from '../meka-p4-host/index.js';
import { handleMekaP4HostRequest, type MekaP4CandidateChanges, type MekaP4CandidateWorkspaces, type MekaP4CheckBinding } from './mekaP4Slot.js';
import { parsePluginInstanceId } from '../../shared/pluginIdentity.js';
import { verifyInstalledMarketManifest, type InstalledMarketManifestIdentity } from '../plugin-market/installedManifestIdentity.js';
import type { MarketInstallationLookup } from './connectionAudienceResolver.js';
import type { GhostInstallReceipt } from './ghostInstallReceipt.js';
import type { GhostPsbWorkspaceBinding } from '@cindy/plugin-protocol';
import { isPsbSessionHeaderTransport, parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';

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
    if (id !== 'meka-workspace' || market.kind !== 'absent' || resolveConnectionPlugin() !== id) return null;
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

type Session = { status: string; workingDir: string | null; title?: string | null; remoteHostId?: string | null; agentDeviceId?: string | null; deviceLinkDeviceId?: string | null };
interface OrcaCandidateMember {
  sessionId: string;
  workerLabel?: string | null;
  executionDeviceId?: string | null;
}
export interface MekaP4Run {
  id: string; sessionId: string; targetKey: string; jiraKey: string; projectKey: string; targetType: string; pipelineStage: string;
  revision: number; policyRevision: number; clNumber?: number | null; submittedChangelist?: number | null;
  localRound?: number;
  authorizedPaths?: string[]; scopeLocked?: boolean;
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
  focusedSession(): string | null;
  session(id: string): Promise<Session | null>;
  psbWorkspace?(sessionId: string, psbSessionId: string): Promise<GhostPsbWorkspaceBinding | undefined>;
  deviceId(): string;
  orcaCandidateMembers(originSessionId: string): Promise<OrcaCandidateMember[]>;
  runs(input: { sessionId?: string; runId?: string }, signal: AbortSignal): Promise<MekaP4Run[]>;
  policy(projectKey: string, signal: AbortSignal): Promise<unknown>;
  journalDirectory: string;
  cli?: P4CliProfile | (() => Promise<P4CliProfile | undefined>);
  execP4?: ExecP4;
}
const KEPT_STAGES = new Set(['local_cleaning', 'paused_cleanup_blocked']);
const PREPARE_STAGES = new Set(['collecting', 'organizing_cl', 'local_checking', 'remote_fixing']);
const CHECK_STAGES = new Set(['organizing_cl', 'local_checking', 'local_fixing', 'remote_fixing', 'remote_reviewing', 'gate_checking']);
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
    ['name', async input => input.files.filter(f => names.some(rule => !rule.test(f.path))).map(f => ({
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
function sameScope(run: MekaP4Run, latest: MekaP4Run) {
  return run.id === latest.id && run.sessionId === latest.sessionId && run.targetKey === latest.targetKey &&
    run.jiraKey === latest.jiraKey && run.projectKey === latest.projectKey && run.targetType === latest.targetType &&
    run.policyRevision === latest.policyRevision && run.revision === latest.revision && run.pipelineStage === latest.pipelineStage &&
    run.clNumber === latest.clNumber && run.submittedChangelist === latest.submittedChangelist && run.scopeLocked === latest.scopeLocked &&
    JSON.stringify(scopeOf(run)) === JSON.stringify(scopeOf(latest));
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

async function collectCandidateWorkspaces(deps: MekaP4HostRouteDeps, originSessionId: string, assertCurrent: () => void,
  includeRemote: boolean): Promise<MekaP4CandidateWorkspaces | null> {
  assertCurrent();
  const origin = await deps.session(originSessionId);
  assertCurrent();
  if (!origin || origin.status === 'deleted' || origin.deviceLinkDeviceId) return null;

  const members = await deps.orcaCandidateMembers(originSessionId);
  assertCurrent();
  // Prefer the selected session even when multiple members use the same checkout.
  const sources = new Map(members.map(member => [member.sessionId, member]));
  const originMember = sources.get(originSessionId) ?? { sessionId: originSessionId };
  sources.delete(originSessionId);
  const local = new Map<string, MekaP4CandidateWorkspaces['localCandidates'][number]>();
  const remote = new Map<string, MekaP4CandidateWorkspaces['linkedRemoteWorkspaces'][number]>();
  for (const { sessionId, workerLabel, executionDeviceId } of [originMember, ...sources.values()]) {
    const isOrigin = sessionId === originSessionId;
    assertCurrent();
    const session = isOrigin ? origin : await deps.session(sessionId);
    assertCurrent();
    if (!session || session.status === 'deleted' || session.deviceLinkDeviceId) continue;
    const source = {
      sourceKind: isOrigin ? 'main_session' as const : 'orca_worker' as const,
      sessionId,
      sourceSessionIds: [sessionId],
      ...(session.title ? { title: session.title } : {}),
      ...(workerLabel ? { workerLabel } : {}),
    };
    if (session.remoteHostId) {
      const psbSessionId = includeRemote && parsePsbRemoteHostId(session.remoteHostId);
      if (!psbSessionId) continue;
      const binding = await deps.psbWorkspace?.(sessionId, psbSessionId);
      assertCurrent();
      if (binding?.sessionId === psbSessionId && binding.workspaceId) {
        mergeCandidate(remote, binding.workspaceId, { ...source, psbSessionId, workspaceId: binding.workspaceId });
      }
    } else if (!executionDeviceId && session.workingDir) {
      const canonicalDir = await workspaceDirectory(session.workingDir).catch(() => undefined);
      assertCurrent();
      if (canonicalDir) mergeCandidate(local, directoryKey(canonicalDir), { ...source, canonicalDir });
    }
  }
  return {
    originSessionId, deviceId: deps.deviceId(),
    localCandidates: [...local.values()], linkedRemoteWorkspaces: [...remote.values()],
  };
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

async function scanCandidateChanges(deps: MekaP4HostRouteDeps, sessionId: string, directories: string[],
  isCurrent: () => boolean, assertCurrent: () => void, signal: AbortSignal): Promise<MekaP4CandidateChanges | null> {
  const candidates = await collectCandidateWorkspaces(deps, sessionId, assertCurrent, false);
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
  const results: MekaP4CandidateChanges['results'] = [];
  if (!roots.length) return { originSessionId: sessionId, results };
  const cli = typeof deps.cli === 'function' ? await deps.cli() : deps.cli;
  assertCurrent();
  const scans = new Map<string, MekaP4CandidateChanges['results'][number]>();
  for (const [index, root] of roots.entries()) {
    const directory = directories[index];
    assertCurrent();
    let scan = scans.get(root);
    if (!scan) {
      try {
        const workspace = await bindWorkspace(root, root);
        assertCurrent();
        if (workspace.root !== root) throw new Error('Candidate workspace root changed');
        const runner = createP4AtomicRunner({ execP4: deps.execP4, cli, authorizedRoot: root, workspace, isCurrent, signal });
        const { opened } = await runner.inspectWorkspace({ directory: root, includeDiff: false });
        assertCurrent();
        const files = opened.map(file => ({
          path: file.path, action: candidateFileAction(file.action), isBinary: file.isBinary,
          ...(file.changelist === 'default' ? {} : { changelist: file.changelist }),
        }));
        scan = { directory, hasChanges: files.length > 0, files };
      } catch {
        assertCurrent();
        scan = { directory, hasChanges: false, files: [], error: 'Unable to scan P4 workspace' };
      }
      scans.set(root, scan);
    }
    results.push({ ...scan, directory });
  }
  return { originSessionId: sessionId, results };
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
  const assertCandidateCurrent = () => {
    if (!candidateCurrent()) throw new Error('Workspace authorization expired');
  };
  const timer = setInterval(() => {
    try { if (current()) return; } catch { /* Authorization can disappear while its receipt is being read. */ }
    controller.abort();
  }, 50);
  try {
  const result = await handleMekaP4HostRequest({
    execP4: deps.execP4,
    collectCandidateWorkspaces: approved.id === 'meka-workspace' ? sessionId =>
      collectCandidateWorkspaces(deps, sessionId, assertCandidateCurrent, true) : undefined,
    scanCandidateChanges: approved.id === 'meka-workspace' ? (sessionId, directories) =>
      scanCandidateChanges(deps, sessionId, directories, candidateCurrent, assertCandidateCurrent, signal) : undefined,
    readFocusedSession: approved.id === 'meka-workspace' ? async () => {
      if (!current()) return null;
      const focusedId = deps.focusedSession();
      if (!focusedId) return { sessionId: null };
      const session = await deps.session(focusedId);
      if (!current()) return null;
      if (!session || session.status !== 'active' || session.deviceLinkDeviceId || deps.focusedSession() !== focusedId) {
        return { sessionId: null };
      }
      const isPsbRemote = session.remoteHostId ? isPsbSessionHeaderTransport(session.remoteHostId) : false;
      if (session.remoteHostId ? !isPsbRemote : !session.workingDir) return { sessionId: null };
      return {
        sessionId: focusedId,
        ...(session.title ? { title: session.title } : {}),
        ...(session.workingDir ? { workingDir: session.workingDir } : {}),
        ...(isPsbRemote ? { isPsbRemote: true } : {}),
      };
    } : undefined,
    readSessionBinding: approved.id === 'meka-workspace' ? async sessionId => {
      if (!current()) return null;
      const session = await deps.session(sessionId);
      if (!current() || !session || session.status === 'deleted') return null;
      if (session.deviceLinkDeviceId) return { sessionId };
      if (!session.remoteHostId) return { sessionId, ...(session.workingDir ? { workingDir: session.workingDir } : {}) };
      const psbSessionId = parsePsbRemoteHostId(session.remoteHostId);
      if (!psbSessionId) return { sessionId };
      const psbWorkspace = await deps.psbWorkspace?.(sessionId, psbSessionId);
      if (!current()) return null;
      const fresh = await deps.session(sessionId);
      if (!current() || !fresh || fresh.status === 'deleted') return null;
      if (fresh.remoteHostId !== session.remoteHostId || fresh.deviceLinkDeviceId || psbWorkspace?.sessionId !== psbSessionId) {
        return { sessionId };
      }
      return {
        sessionId,
        ...(fresh.workingDir ? { workingDir: fresh.workingDir } : {}),
        psbWorkspace: { sessionId: psbSessionId, workspaceId: psbWorkspace.workspaceId,
          ...(psbWorkspace.repoKey ? { repoKey: psbWorkspace.repoKey } : {}) },
      };
    } : undefined,
    authorize: async (_instance, callId, input) => {
      const callSession = callId ? deps.callSession(instance, callId) : undefined;
      if (callId && !callSession) return null;
      const focused = deps.focusedSession();
      let sessionId = callSession ?? focused;
      let run: MekaP4Run | undefined;
      const isCurrent = () => !signal.aborted && current() &&
        (callId ? deps.callSession(instance, callId) === sessionId : input.runId ? true : deps.focusedSession() === focused);
      // A verified PSB run can authorize resuming its original session even when it is not focused.
      // Manual P4 inspection uses the current task or a real in-flight tool call.
      if (input.runId || input.action !== 'inspect_workspace') {
        if (!input.runId && !sessionId) return null;
        const rows = await deps.runs(input.runId ? { runId: input.runId } : { sessionId: sessionId! }, signal);
        const candidates = rows.filter(r => r.targetType === 'local_p4' && (input.runId ? r.id === input.runId : r.sessionId === sessionId) &&
          !['completed', 'cancelled', 'failed'].includes(r.pipelineStage));
        if (candidates.length !== 1) return null;
        run = candidates[0];
        if (callSession && run.sessionId !== callSession) return null;
        sessionId = run.sessionId;
      }
      if (!sessionId || !isCurrent()) return null;
      const pinnedSession = sessionId;
      const session = await deps.session(pinnedSession);
      if (!isCurrent() || session?.status !== 'active' || session.remoteHostId || session.deviceLinkDeviceId || !session.workingDir) return null;
      const root = await workspaceDirectory(session.workingDir);
      if (run && (!path.isAbsolute(run.targetKey) || await workspaceDirectory(run.targetKey) !== root)) return null;
      if (input.action !== 'inspect_workspace' && await workspaceDirectory(input.directory) !== root) return null;
      if (!isCurrent()) return null;
      const revalidate = async () => {
        const fresh = await deps.session(pinnedSession);
        if (!isCurrent() || fresh?.status !== 'active' || fresh.remoteHostId || fresh.deviceLinkDeviceId ||
          fresh.workingDir !== session.workingDir) throw new Error('Task workspace authorization changed');
      };
      const cli = typeof deps.cli === 'function' ? await deps.cli() : deps.cli;
      const auth = { pluginId: approved.id, workspaceRoot: root, isCurrent, revalidate, signal, cli };
      if (input.action === 'inspect_workspace') return auth;
      if (!run || !Number.isSafeInteger(run.revision)) return null;
      const pinned = run;
      const authoritativePaths = scopeOf(run);
      const revalidateWrite = async () => {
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
        const paths = input.paths.map(relativeFile);
        if (authoritativePaths.length ? paths.some(name => !authoritativePaths.includes(name)) : run.scopeLocked || run.clNumber != null) return null;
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
        if (!shelf || !serverDigests || Object.keys(serverDigests).length !== Object.keys(shelf.digests).length ||
            Object.entries(shelf.digests).some(([file, digest]) => serverDigests[file] !== digest)) return null;
        review.submitted = { changelist: run.submittedChangelist, shelfRevision: shelf.version };
        return { ...auth, review, revalidateWrite };
      }
      if (!CHECK_STAGES.has(run.pipelineStage)) return null;
      if (input.action === 'shelve_for_review' && (run.pipelineStage !== 'local_checking' || run.submittedChangelist || run.clNumber !== input.changelist ||
          !authoritativePaths.length || baseline.authorizedPaths.some(name => !authoritativePaths.includes(name)))) return null;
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
  if (signal.aborted || !current()) return { ok: false as const, code: 'CANCELLED', message: 'Workspace authorization expired' };
  return result;
  } catch (error) {
    if (signal.aborted || !current()) return { ok: false as const, code: 'CANCELLED', message: 'Workspace authorization expired' };
    throw error;
  } finally { clearInterval(timer); }
}
