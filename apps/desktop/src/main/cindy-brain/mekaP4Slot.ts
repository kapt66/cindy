import path from 'node:path';
import { z } from 'zod';
import type { GhostPsbWorkspaceBinding } from '@cindy/plugin-protocol';
import {
  bindWorkspace, containsPath, createP4AtomicRunner, detectDigestDrift, evaluateAutoFixGuards, guardFileSchema, guardPolicySchema,
  localFileSchema, localPolicySchema, relativeFile, runLocalCheck, workspaceDigests, workspaceDirectory,
  type ExecP4, type FileDigests, type GuardFile, type GuardPolicy, type LocalPolicy, type P4CliProfile,
  type P4ReviewBinding, type ProjectCheckers, type WorkspaceFiles,
} from '../meka-p4-host/index.js';

/** The host captures the installed instance, account generation and local session root.
 * isCurrent revalidates the receipt, session root and account. No field here originates in plugin JSON. */
export interface MekaP4Authorization {
  pluginId: string; workspaceRoot: string; isCurrent(): boolean; signal?: AbortSignal;
  review?: P4ReviewBinding;
  checks?: MekaP4CheckBinding;
  revalidate?: () => Promise<void>;
  revalidateWrite?: () => Promise<void>;
  cli?: P4CliProfile;
}
export interface MekaP4CheckBinding {
  baseline: { files: GuardFile[]; fileDigests: FileDigests };
  authorizedPaths?: string[];
  policy: LocalPolicy;
  guardPolicy?: GuardPolicy;
  requireAutoFixGuards?: boolean;
  projectCheckers: ProjectCheckers;
  /** The host captures the complete change inventory against the baseline, including untracked files
   * and explicit tombstones, and generates the workspace-relative unified diff. */
  captureChanges(input: { directory: string; isCurrent(): boolean; signal?: AbortSignal }): Promise<{
    files: GuardFile[]; fileDigests: FileDigests; diffText: string; selectedFiles?: GuardFile[];
  }>;
}
export interface MekaP4SlotDeps {
  authorize(ghostId: string, callId: string | undefined, request: MekaP4WorkspaceRequest): Promise<MekaP4Authorization | null>;
  readSessionBinding?(sessionId: string): Promise<MekaP4SessionBinding | null>;
  readFocusedSession?(): Promise<MekaP4FocusedSession | null>;
  execP4?: ExecP4;
  cli?: P4CliProfile;
}
export interface MekaP4SessionBinding {
  sessionId: string;
  workingDir?: string;
  psbWorkspace?: GhostPsbWorkspaceBinding;
}
export interface MekaP4FocusedSession {
  sessionId: string | null;
  title?: string;
  workingDir?: string;
  isPsbRemote?: boolean;
}
const envelope = { directory: z.string().min(1), callId: z.string().min(1).max(128).optional(), runId: z.string().min(1).max(128).optional() };
const file = z.string().max(4096).refine(value => { try { relativeFile(value); return true; } catch { return false; } });
const paths = z.array(file).min(1).max(4096);
const cl = z.number().int().positive();
const requestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('focused_session') }),
  z.strictObject({ action: z.literal('session_binding'), sessionId: z.string().min(1).max(200)
    .refine(value => !/[\s\p{Cc}]/u.test(value)) }),
  z.strictObject({ ...envelope, action: z.literal('inspect_workspace'), paths: paths.optional(), includeDiff: z.boolean().optional() }),
  z.strictObject({ ...envelope, action: z.literal('prepare_cl'), jiraKey: z.string(), description: z.string().max(16384), paths }),
  z.strictObject({ ...envelope, action: z.literal('shelve_for_review'), changelist: cl }),
  z.strictObject({ ...envelope, action: z.literal('cleanup_after_submit'), changelist: cl, submittedChangelist: cl,
    expectedDigests: z.record(file, z.string().regex(/^[0-9a-f]{64}$/).nullable()) }),
  z.strictObject({ ...envelope, action: z.literal('local_check'), files: z.array(localFileSchema.extend({ path: file })).max(4096).optional(), policy: localPolicySchema.optional() }),
  z.strictObject({ ...envelope, action: z.literal('evaluate_guards'), authorizedPaths: paths.optional(), currentFiles: z.array(guardFileSchema.extend({ path: file })).max(4096).optional(),
    diffText: z.string().max(8 * 1024 * 1024).optional(), policy: guardPolicySchema.optional() }),
]);
export type MekaP4HostRequest = z.infer<typeof requestSchema>;
type MekaP4WorkspaceRequest = Exclude<MekaP4HostRequest, { action: 'session_binding' | 'focused_session' }>;
const failure = (code: 'INVALID_REQUEST' | 'PERMISSION_DENIED' | 'CANCELLED' | 'P4_FAILED', message: string) => ({ ok: false as const, code, message });

function checkInventory(files: GuardFile[], digests: FileDigests) {
  const byPath = new Map(files.map(f => [relativeFile(f.path), f]));
  if (byPath.size !== files.length || byPath.size !== Object.keys(digests).length ||
    [...byPath].some(([name, f]) => name !== f.path || !Object.hasOwn(digests, name) ||
      (digests[name] === null) !== /delete$/.test(f.action))) throw new Error('Incomplete host review file inventory');
  return byPath;
}
async function boundCheck(action: 'evaluate_guards' | 'local_check', checks: MekaP4CheckBinding, workspace: WorkspaceFiles,
  root: string, isCurrent: () => boolean, signal?: AbortSignal, expectedPolicyRevision?: string) {
  const directory = workspace.root;
  if (directory !== root) throw new Error('Review checks must include the full authorized workspace');
  const baseline = checkInventory(checks.baseline.files, checks.baseline.fileDigests);
  if (!baseline.size) throw new Error('A host-bound review baseline is required');
  const snapshot = await checks.captureChanges({ directory, isCurrent, signal });
  if (!isCurrent()) throw new Error('Workspace authorization expired');
  const current = checkInventory(snapshot.files, snapshot.fileDigests);
  const paths = [...current.keys()];
  if ([...baseline.keys()].some(name => !current.has(name)) ||
    detectDigestDrift(snapshot.fileDigests, await workspaceDigests(workspace, paths)).length) {
    throw new Error('Incomplete or stale host review evidence');
  }

  if (action === 'local_check') {
    if (expectedPolicyRevision && expectedPolicyRevision !== checks.policy.policyRevision) throw new Error('Host policy revision changed');
    const selected = snapshot.selectedFiles ?? snapshot.files;
    if (!selected.length || selected.some(f => current.get(f.path) !== f)) throw new Error('Incomplete host-selected changelist inventory');
    const result = await runLocalCheck({ directory, files: selected, policy: checks.policy }, checks.projectCheckers, isCurrent, root, workspace);
    if (detectDigestDrift(snapshot.fileDigests, await workspaceDigests(workspace, paths)).length) throw new Error('Files changed during local checks');
    return { result, fileDigests: snapshot.fileDigests, checkedDigests: Object.fromEntries(selected.map(f => [f.path, snapshot.fileDigests[f.path]])) };
  }
  const drift = new Set(detectDigestDrift(checks.baseline.fileDigests, snapshot.fileDigests));
  const changed = snapshot.files.filter(f => {
    const old = baseline.get(f.path);
    return drift.has(f.path) || !old || f.action !== old.action || f.filetype !== old.filetype ||
      f.isBinary !== old.isBinary || f.isExclusiveLock !== old.isExclusiveLock;
  }).map(f => ({ ...f, isBinary: f.isBinary || !!baseline.get(f.path)?.isBinary,
    isExclusiveLock: f.isExclusiveLock || !!baseline.get(f.path)?.isExclusiveLock }));
  const result = evaluateAutoFixGuards({ authorizedPaths: checks.authorizedPaths ?? [...baseline.keys()], currentFiles: changed, diffText: snapshot.diffText,
    policy: checks.guardPolicy, requiredDiffPaths: changed.filter(f => drift.has(f.path) && !f.isBinary && !f.isExclusiveLock &&
      !(snapshot.fileDigests[f.path] === null || (!baseline.has(f.path) && snapshot.fileDigests[f.path] === EMPTY_DIGEST))).map(f => f.path) });
  return { result, fileDigests: snapshot.fileDigests, checkedDigests: undefined };
}
const EMPTY_DIGEST = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export async function handleMekaP4HostRequest(deps: MekaP4SlotDeps, ghostId: string, payload: unknown) {
  const parsed = requestSchema.safeParse(payload);
  if (!parsed.success) return failure('INVALID_REQUEST', 'Invalid P4 host request');
  const request = parsed.data;
  const cancelled = () => failure('CANCELLED', 'Workspace authorization expired');
  if (request.action === 'focused_session') {
    if (!deps.readFocusedSession) return failure('PERMISSION_DENIED', 'Plugin is not authorized to read focused session');
    try {
      const result = await deps.readFocusedSession();
      return { ok: true as const, result: result ?? { sessionId: null } };
    } catch {
      return failure('P4_FAILED', 'Focused session lookup failed');
    }
  }
  if (request.action === 'session_binding') {
    if (!deps.readSessionBinding) return failure('PERMISSION_DENIED', 'Plugin is not authorized to read session bindings');
    try {
      const result = await deps.readSessionBinding(request.sessionId);
      if (!result) return { ok: false as const, error: { code: 'SESSION_NOT_FOUND' as const, message: 'Session not found' } };
      return { ok: true as const, result };
    } catch {
      return failure('P4_FAILED', 'Session binding lookup failed');
    }
  }
  let isCurrent = () => true;
  try {
    const auth = await deps.authorize(ghostId, request.callId, request);
    if (!auth || !['meka-workspace', 'meka-p4'].includes(auth.pluginId)) return failure('PERMISSION_DENIED', 'Plugin is not authorized for P4');
    isCurrent = () => !auth.signal?.aborted && auth.isCurrent();
    if (!isCurrent()) return cancelled();
    if (!path.isAbsolute(request.directory)) return failure('INVALID_REQUEST', 'Absolute workspace directory required');
    if (!containsPath(auth.workspaceRoot, request.directory)) return failure('PERMISSION_DENIED', 'Directory outside authorized workspace');
    const root = await workspaceDirectory(auth.workspaceRoot);
    const workspace = await bindWorkspace(request.directory, root), directory = workspace.root;
    if (!isCurrent()) return cancelled();
    const runner = createP4AtomicRunner({ execP4: deps.execP4, cli: auth.cli ?? deps.cli, review: auth.review, workspace, isCurrent,
      revalidate: auth.revalidate, revalidateWrite: auth.revalidateWrite, signal: auth.signal, authorizedRoot: root });
    const check = async (action: 'evaluate_guards' | 'local_check') => {
      if (!auth.checks) throw new Error('Host review evidence and project policy are required');
      const revision = request.action === 'local_check' ? request.policy?.policyRevision : undefined;
      return boundCheck(action, auth.checks, workspace, root, isCurrent, auth.signal, revision);
    };
    const dispatch = async () => {
      switch (request.action) {
        case 'inspect_workspace': return runner.inspectWorkspace({ ...request, directory,
          includeDiff: request.includeDiff ?? auth.pluginId === 'meka-workspace' });
        case 'prepare_cl': return runner.prepareCl({ ...request, directory });
        case 'shelve_for_review': {
          const { result, fileDigests, checkedDigests } = await check('local_check');
          const blocked = (blocker: string) => ({ status: 'blocked' as const, changelist: request.changelist, blocker });
          if (!result.passed) return blocked('Host project checks did not pass');
          if (auth.checks?.requireAutoFixGuards) {
            const guards = await check('evaluate_guards');
            if (!guards.result.passed || detectDigestDrift(fileDigests, guards.fileDigests).length) return blocked('Host auto-fix guards did not pass');
          }
          return runner.shelveForReview({ ...request, directory, checkedDigests });
        }
        case 'cleanup_after_submit': return runner.cleanupAfterSubmit({ ...request, directory });
        case 'local_check':
        case 'evaluate_guards':
          return (await check(request.action)).result;
      }
    };
    const result = await dispatch();
    await auth.revalidate?.();
    return isCurrent() ? { ok: true as const, result } : cancelled();
  } catch (e) { return isCurrent() ? failure('P4_FAILED', e instanceof Error ? e.message : 'P4 host request failed') : cancelled(); }
}
export type MekaP4HostReply = Awaited<ReturnType<typeof handleMekaP4HostRequest>>;
