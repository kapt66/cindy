import { redactSubmitCredentials, redactSubmitErrorText, submitErrorMessage, toStructuredSubmitError, type StructuredSubmitError } from '../../shared/meka-submit-error.js';
import { createHash, randomUUID } from 'node:crypto';
import { access, lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { constants, type BigIntStats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MekaReviewExternalP4Review, MekaReviewFileSubmittedP4Review, MekaReviewLocalRevertReceipt, MekaReviewUnshelveResult } from '../../shared/meka-review-submit.js';
import { mapWithConcurrency } from '../git-review/cappedDiff.js';
import { recordMekaReviewEvent } from '../meka-psb/mekaReviewEventRing.js';
import { binaryFile, detectDigestDrift, exclusiveType, p4FileAction, relativeFile, type FileDigests, type GuardFile, type P4FileAction } from './p4Guards.js';
import { runLocalCheck, workspaceCheckFiles, type LocalCheckFiles, type LocalPolicy, type ProjectCheckers } from './localCheckRunner.js';
import { bindWorkspace, containsPath, isP4CanonicalTextType, isP4TextType, nestedGitDirectories, pathKey, P4_REVIEW_DIGEST_FORMAT,
  sameObject, workspaceDigests, workspaceReviewDigests, type P4ReviewDigestFormat, type WorkspaceFiles } from './p4WorkspaceFiles.js';
import { snapshotWritableRoots, insideWritableRoot, withReviewJournal, type WritableRoots, type P4Identity, type PostShelveRevertFile, type ReviewFile, type ReviewReceipt, type ReviewShelf, type SaveReview } from './p4ReviewJournal.js';
import { cleanup, type CleanupRequest, type CleanupResult } from './p4Cleanup.js';
import { diffP4Files, P4DiffUnavailable, readP4Text, type DiffStats, type SkippedP4Diff } from './p4Diff.js';
import { P4CliDiagnostic, readP4ClientEnvironment, withP4ScanIgnore, type P4DiagnosticCode } from './p4CliDiscovery.js';
import { P4_CLIENT_LIST_TIMEOUT_MS, p4ClientRootCovers, resolveP4ClientForDirectory, type P4ClientResolution } from './p4ClientResolver.js';
import { decodeP4Output, parseP4Output } from './p4OutputParser.js';
import { runP4Process, withP4WorkspaceScan } from './p4ProcessControl.js';
import type { MekaP4ExecInput } from '../mcp-integrations/mekaVcsMcpCore.js';
import { assertSwarmReviewOpen, ensureSwarmReview, readSwarmReviewState, validateSwarmReviewers } from './p4SwarmClient.js';
import { findActiveP4SubmittedReviews, invalidateP4SubmittedReview, pruneInactiveP4SubmittedReviews, recordP4SubmittedReview,
  toP4SubmittedReview, type P4SubmittedReviewScope } from './p4SubmittedReviewIndex.js';
export { P4CliDiagnostic, type P4DiagnosticCode } from './p4CliDiscovery.js';

export interface WorkspaceRequest { directory: string }
export const P4_SCAN_TIMEOUT_MS = { fast: 15_000, reconcile: 85_000, diagnostics: 6_000 } as const;
export interface P4ScanOptions { mode?: 'fast' | 'reconcile'; includeUnopened?: boolean; forceRefresh?: boolean; diagnostics?: boolean }
export interface P4ScanResult {
  files: ScannedP4File[]; p4Client?: string; warnings: string[];
  vcsState: 'ready';
}
export interface RevertAfterShelveRequest extends WorkspaceRequest { changelist: number; shelfRevision?: string }
export interface UnshelveReviewChangelistRequest extends WorkspaceRequest { changelist: number; authorizedPaths: string[] }
export interface InspectRequest extends WorkspaceRequest { paths?: string[]; includeDiff?: boolean; includeClient?: boolean }
export interface PrepareRequest extends WorkspaceRequest {
  jiraKey: string; description: string; paths: string[]; allowReopenFromChangelists?: number[]; reuseChangelist?: number;
  reuseMode?: 'exact' | 'extend';
}
export interface ShelfRequest extends WorkspaceRequest {
  changelist: number; checkedDigests?: FileDigests; replaceShelf?: boolean; ensureSwarmReview?: boolean;
  existingReviewId?: string; reviewDescription?: string; swarmReviewers?: string[]; jiraKey?: string;
  reuseMode?: PrepareRequest['reuseMode'];
  requireExistingReviewChangelist?: boolean;
  updateReviewDescription?: boolean;
}
export type ShelfResult = { status: 'shelved'; changelist: number; shelfRevision: string; fileDigests: FileDigests; diffStats: DiffStats; skippedDiffs?: SkippedP4Diff[];
  files?: MekaReviewExternalP4Review['files']; reviewId?: string; reviewUrl?: string } |
  { status: 'blocked'; changelist: number; blocker: string; code: P4DiagnosticCode; errorDetails?: StructuredSubmitError };
export interface OpenedFile extends GuardFile { changelist: number | 'default'; movedFile?: string }
export interface ScannedP4File extends GuardFile {
  action: P4FileAction;
  unopened?: boolean;
  changelist: 'default' | `${number}` | null;
  shelved: boolean;
  conflict: boolean;
  lockedBy: string | null;
  movedFile: string | null;
  submittedReview?: MekaReviewFileSubmittedP4Review;
}
export interface P4Context { isCurrent?: () => boolean; signal?: AbortSignal; authorizedRoot?: string }
export interface P4CliProfile {
  executable: string; sha256: string;
  env: NodeJS.ProcessEnv;
  writableRoots: readonly string[];
  executableExcludedRoots?: readonly string[];
  source?: 'override' | 'bundled' | 'system';
}
export interface P4ReviewBinding {
  id: string; journalDirectory: string;
  shelfVersions?: {
    readVersion(input: { receipt: Readonly<ReviewReceipt>; signal: AbortSignal }): Promise<string>;
    disposeAtomically(input: { receipt: Readonly<ReviewReceipt>; expectedServerVersion: string; signal: AbortSignal }): Promise<void>;
  };
  submitted?: { changelist: number; shelfRevision: string };
  runRevision?: number;
  authorizedReuseChangelist?: number;
  authorizedSwarmReviewId?: string;
  previousBaseline?: NonNullable<ReviewReceipt['baseline']> & { changelist: number };
  preventRepairAfterRevert?: true;
}
export interface P4RunnerOptions extends P4Context {
  execP4?: ExecP4; cli?: P4CliProfile; review?: P4ReviewBinding;
  workspace?: WorkspaceFiles; revalidate?: () => Promise<void>; revalidateWrite?: () => Promise<void>;
  scanIdentity?: string;
  journalDirectory?: string;
  onScanPhase?: (phase: 'p4_fast_scan' | 'p4_deep_scan', durationMs: number, result: { files: number } | P4CliDiagnostic) => void;
}
export type P4Record = Record<string, string>;
export type ExecP4 = (args: string[], options: P4Context & { directory: string; stdin?: string; p4Client?: string }) => Promise<P4Record[]>;
type P4ExecutionOutput = { exitCode: number | null; stdout: string; stderr: string; messages: string[] };
type P4CommandInput = { stdin?: string; argLines?: readonly string[]; scratch?: WorkspaceFiles; scanIgnoreFile?: string;
  captureOutput?: (output: P4ExecutionOutput) => void };
export type Run = (args: string[], input?: P4CommandInput) => Promise<P4Record[]>;
type CheckedRun = (args: string[], input?: P4CommandInput, beginWrite?: () => Promise<void>) => Promise<P4Record[]>;
export class P4WriteRejected extends Error {}

export function p4ScanDiagnostic(error: unknown) {
  return scanDiagnostic(error).message;
}

export function p4ScanDiagnosticCode(error: unknown) {
  return scanDiagnostic(error).code;
}

function scanDiagnostic(error: unknown) {
  if (error instanceof P4WriteRejected && error.cause instanceof Error) return scanDiagnostic(error.cause);
  return error instanceof P4CliDiagnostic ? error : commandDiagnostic('scan', submitErrorMessage(error));
}

const commandErrors: [RegExp, P4DiagnosticCode, string][] = [
  [/invalid option/iu, 'P4_COMMAND_FAILED', 'Perforce rejected an unsupported CLI option'],
  [/must create client|client .*unknown/iu, 'P4_CLIENT_UNCONFIGURED', 'P4 client is not configured'],
  [/not in client view|not under client.s root|does not map to/iu, 'P4_NOT_IN_CLIENT_VIEW', 'workspace does not match the P4 client view'],
  [/workspace directory|unsafe workspace path|outside authorized workspace/iu, 'P4_WORKSPACE_PATH_INVALID', 'workspace path could not be verified'],
  [/password|ticket|login|session has expired/iu, 'P4_AUTH_REQUIRED', 'P4 sign-in is required'],
  [/charset|unicode client|translation of file content|no translation for parameter/iu, 'P4_CHARSET_ERROR', 'client and server character sets are incompatible'],
  [/trigger|submit validation/iu, 'P4_TRIGGER_REJECTED', 'a Perforce trigger rejected the command'],
  [/exclusive(?:ly)?|already locked|locked by|file is locked/iu, 'P4_FILE_LOCKED', 'a file is locked by another user or client'],
  [/unresolved|must resolve|resolve .*before|out of date files/iu, 'P4_UNRESOLVED_CONFLICT', 'resolve pending file conflicts first'],
  [/permission|protections|read.only|access denied|not authorized|not permitted/iu, 'P4_READONLY_OR_PERMISSION', 'the account or client lacks the required access'],
  [/timed? out|timeout/iu, 'P4_TIMEOUT', 'P4 command timed out'],
  [/connect|ssl|certificate|trust/iu, 'P4_CONNECT_FAILED', 'P4 server connection or trust could not be verified'],
];

function decodeP4DiagnosticOutput(output: Buffer): string {
  try { return decodeP4Output(output); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return output.toString('utf8');
  }
}

function commandDiagnostic(command: string, messages: string, error?: unknown, serverCode?: string,
  output?: { stderrTail?: string; stdoutTail?: string }, stage?: StructuredSubmitError['stage']) {
  const processError = error as { code?: string | number | null; killed?: boolean; signal?: string } | undefined;
  const raw = command === 'tickets' ? '' : redactSubmitErrorText(messages);
  const processMessage = command === 'tickets' ? String(processError?.code ?? '') : submitErrorMessage(error);
  const match = commandErrors.find(([pattern]) => pattern.test(raw));
  const code = processError?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'P4_BUFFER_OVERFLOW'
    : processError?.killed && typeof processError.code !== 'string' ? 'P4_TIMEOUT'
      : processError?.code === 'ENOENT' ? 'P4_CLI_NOT_FOUND'
        : processError?.code === 'EACCES' ? 'P4_READONLY_OR_PERMISSION' : match?.[1] ?? 'P4_COMMAND_FAILED';
  const summary = 'P4 ' + command + ': ' + ([raw, processMessage && !raw.includes(processMessage) ? processMessage : '']
    .filter(Boolean).join('\n') || (serverCode ? 'server diagnostic ' + serverCode : 'command failed without diagnostic output'));
  const details = toStructuredSubmitError(undefined, {
    code, layer: 'p4_cli', stage: stage ?? (command === 'shelve' ? 'publish' : command === 'scan' ? 'scan' : 'prepare'), summary,
    cause: {
      command: 'p4 ' + command, ...output,
      exitCode: typeof processError?.code === 'number' ? processError.code : undefined, signal: processError?.signal,
      upstreamCode: typeof processError?.code === 'string' ? processError.code : serverCode,
      lockedBy: /locked by\s+([^\s.,;]+)/iu.exec(raw)?.[1],
      conflictingPaths: raw.match(/\/\/[^\s"',]+/gu) ?? undefined,
    },
    suggestedActions: match ? [match[2]] : [],
  });
  return new P4CliDiagnostic(details.summary, undefined, code, undefined, details);
}

function assertCurrent(ctx: P4Context) {
  ctx.signal?.throwIfAborted();
  if (ctx.isCurrent && !ctx.isCurrent()) throw new Error('P4 authorization expired');
}
export function spec(file: string) { return file.replaceAll('%', '%25').replaceAll('@', '%40').replaceAll('#', '%23'); }
export function positive(value: unknown): number {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) throw new Error('Invalid changelist or revision');
  return Number(value);
}
export function uniquePaths(paths: string[], allowSubtrees = false) {
  const names = paths.map(file => allowSubtrees && ['...', '.', './...'].includes(file) ? '...'
    : allowSubtrees && file.endsWith('/...') ? relativeFile(file.slice(0, -4)) + '/...' : relativeFile(file));
  if (!names.length || new Set(names.map(pathKey)).size !== names.length) throw new Error('Expected distinct workspace files');
  return names;
}
export async function trustedExecutable(profile: P4CliProfile, writableRoot: string) {
  const { exe } = await verifyExecutable(profile, await snapshotWritableRoots([writableRoot, ...profile.writableRoots]));
  return exe;
}

type VerifiedExecutable = { exe: string; sha256: string; stat: BigIntStats };

function sameExecutable(before: BigIntStats, actual: BigIntStats) {
  return actual.isFile() && actual.nlink === 1n && sameObject(before, actual) && before.size === actual.size &&
    before.mtimeNs === actual.mtimeNs && before.ctimeNs === actual.ctimeNs;
}

async function verifyExecutable(profile: P4CliProfile, writableRoots: WritableRoots, cached?: VerifiedExecutable) {
  if (!path.isAbsolute(profile.executable)) throw new P4CliDiagnostic('Host P4 executable must be an absolute path');
  const exe = await realpath(profile.executable);
  if (insideWritableRoot(exe, writableRoots)) throw new P4CliDiagnostic('P4 executable inside writable workspace');
  const before = await lstat(exe, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw new Error('P4 executable identity mismatch');
  if (cached?.exe !== exe || cached.sha256 !== profile.sha256 || !sameExecutable(cached.stat, before)) {
    const workspace = await bindWorkspace(path.dirname(exe));
    if (await workspace.digest(path.basename(exe)) !== profile.sha256) throw new Error('P4 executable identity mismatch');
  }
  await access(exe, constants.X_OK);
  const checkIdentity = async () => {
    const actual = await lstat(exe, { bigint: true });
    if (!sameExecutable(before, actual)) throw new Error('P4 executable changed');
  };
  await checkIdentity();
  return { exe, checkIdentity, sha256: profile.sha256, stat: before };
}
function rejectBeforeLaunch(error: unknown) {
  return new P4WriteRejected(reason(error), { cause: error });
}

function cli(profile: P4CliProfile, writableRoots: WritableRoots, env: NodeJS.ProcessEnv) {
  let format: 'auto' | 'tagged' = 'auto';
  let verifiedExecutable: VerifiedExecutable | undefined;
  const run = async (args: string[], options: P4Context & { directory: string }, input: P4CommandInput, beginWrite?: () => Promise<void>): Promise<P4Record[]> => {
    const { directory, signal } = options;
    const { stdin, argLines, scanIgnoreFile, scratch } = input;
    const verified = await verifyExecutable(profile, writableRoots, verifiedExecutable).catch(error => {
      const failure = commandDiagnostic(args[0], '', error, undefined, undefined, 'discover');
      throw beginWrite ? rejectBeforeLaunch(failure) : failure;
    });
    verifiedExecutable = verified;
    const { exe, checkIdentity } = verified;
    const argv = ['--no-script', '-L', 'en',
      ...(stdin === undefined ? (format === 'auto' ? ['-ztag', '-Mj'] : ['-ztag']) : []),
      ...(argLines?.length ? ['-b', String(argLines.length), '-x', '-'] : []), ...args];
    if (beginWrite) {
      await beginWrite();
      await checkIdentity().catch(error => { throw rejectBeforeLaunch(error); });
    }
    let result: Awaited<ReturnType<typeof runP4Process>>;
    try {
      assertCurrent(options);
      if (scratch) await scratch.assertRoot();
      assertCurrent(options);
      const reconcilePreview = args[0] === 'reconcile' && args.includes('-n');
      const scanRead = (args[0] === 'status' || reconcilePreview) && !beginWrite;
      const commandEnv = scanIgnoreFile && scanRead
        ? { ...env, P4IGNORE: scanIgnoreFile + ';' + (env.P4IGNORE || '.p4ignore;.p4ignore.txt') } : env;
      result = await runP4Process(exe, argv, { cwd: scratch?.root ?? directory, env: commandEnv,
        stdin: argLines?.length ? argLines.join('\n') + '\n' : stdin, signal,
        timeout: reconcilePreview ? 180_000 : args[0] === 'clients' ? P4_CLIENT_LIST_TIMEOUT_MS : 60_000,
        maxBuffer: (reconcilePreview ? 64 : 32) * 1024 * 1024 });
    } catch (error) {
      const failure = commandDiagnostic(args[0], '', error);
      throw beginWrite ? rejectBeforeLaunch(failure) : failure;
    }
    const { launched, error } = result;
    signal?.throwIfAborted();
    const stderr = args[0] === 'tickets' ? '' : decodeP4DiagnosticOutput(result.stderr);
    const fail = (messages: string, serverCode?: string, parseError?: unknown) =>
      commandDiagnostic(args[0], messages, error ?? parseError, serverCode, args[0] === 'tickets' ? undefined : {
        stderrTail: redactSubmitErrorText(stderr, stderr.length).slice(-8192),
        stdoutTail: redactSubmitErrorText(decodeP4DiagnosticOutput(result.stdout), result.stdout.length).slice(-8192),
      });
    if (!launched) {
      const failure = fail(stderr);
      throw beginWrite ? rejectBeforeLaunch(failure) : failure;
    }
    if (error && (args[0] === 'tickets' || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || error.killed || stdin !== undefined)) {
      throw fail(stderr || (args[0] === 'tickets' ? '' : decodeP4DiagnosticOutput(result.stdout)));
    }
    const probingFormat = format === 'auto' && args[0] === 'info' && !beginWrite;
    let stdout: string | undefined;
    let rows: P4Record[];
    try {
      stdout = decodeP4Output(result.stdout);
      if (stdin !== undefined) return [{ data: stdout.trim() }];
      if (probingFormat && error &&
        /(?:invalid|unknown|unsupported|unrecognized) (?:global )?(?:option|flag)\b/iu.test(stderr + '\n' + stdout)) {
        format = 'tagged';
        return run(args, options, input);
      }
      rows = parseP4Output(stdout, format);
      if (probingFormat && rows[0]?.clientName && /^\s*\.\.\. /u.test(stdout)) format = 'tagged';
    } catch (parseError) {
      if (!(parseError instanceof SyntaxError)) throw parseError;
      if (stdout === undefined) throw fail(stderr + '\n' + decodeP4DiagnosticOutput(result.stdout), undefined, parseError);
      if (args[0] === 'tickets' && !result.error) return stdout.trim().split(/\r?\n/u).map(data => ({ data }));
      if (probingFormat && !result.error) {
        format = 'tagged';
        return run(args, options, input);
      }
      if (format !== 'tagged' || !error) throw fail(stderr + '\n' + stdout, undefined, parseError);
      rows = [];
    }
    const scopedRead = args[0] === 'status' || (args[0] === 'opened' && Boolean(input.captureOutput));
    const emptyReadMessage = /(?:^\s*(?:error:\s*)?| - )(?:no file\(s\) to reconcile|no such file\(s\)|(?:file\(s\) )?not opened on this client|file\(s\) not opened anywhere|no matching files)\.?$/iu;
    const empty = (row: P4Record) => {
      if (beginWrite || (!scopedRead && !['fstat', 'opened', 'files', 'changes', 'reconcile'].includes(args[0]))) return false;
      const message = row.fmt0?.replace(/\|[^\]]*\]/gu, '') ?? row.data ?? '';
      if (scopedRead) {
        const severity = Number(row.severity);
        return (severity === 2 || severity === 3) && (Number(row.generic) === 17 || (format === 'tagged' && !row.generic)) &&
          emptyReadMessage.test(row.data?.trim() || message.replace(/^\[%argc% - /u, '').trim());
      }
      if (format === 'tagged' && !row.generic) {
        return /(?:^| - )(?:no such file\(s\)|file\(s\) not opened on this client|no file\(s\) to reconcile|no matching files|no shelved file\(s\))\.?$/iu.test(message);
      }
      return Number(row.generic) === 17 &&
        /\b(?:no (?:such |file\(s\) to reconcile|files? |(?:opened|shelved) file\(s\)|matching files)|not opened (?:on|in|by)\b)/iu.test(message);
    };
    if (format === 'tagged' && !rows.length && error && !error.signal) {
      rows = (stdout + '\n' + stderr).split(/\r?\n/u).filter(line => line.trim()).map(data => ({ data: data.trim(), severity: '3' }));
    }
    const records = rows.filter(row => !empty(row));
    const errors = records.filter(row => Number(row.severity) >= 2);
    const stderrLines = scopedRead ? stderr.split(/\r?\n/u).map(line => line.trim()).filter(Boolean) : [];
    const emptyExit = scopedRead
      ? typeof error?.code === 'number' && stderrLines.every(line => emptyReadMessage.test(line)) &&
        (records.length < rows.length || stderrLines.length > 0)
      : rows.length > 0 && records.length === 0;
    if (errors.length || (error && (error.signal || !emptyExit))) {
      const messages = errors.map(row => row.data ?? row.fmt0 ?? '').concat(stderr).filter(Boolean).join('\n');
      throw fail(messages, errors[0]?.code0);
    }
    if (input.captureOutput) {
      const messages = scopedRead ? [...new Set([...rows.filter(empty).map(row => (row.data ?? row.fmt0 ?? '').trim()),
        ...stderrLines.filter(line => emptyReadMessage.test(line))])] : [];
      input.captureOutput({ exitCode: error ? typeof error.code === 'number' ? error.code : null : 0,
        stdout: args[0] === 'tickets' ? '' : decodeP4DiagnosticOutput(result.stdout), stderr, messages });
    }
    if (args[0] === 'info' && rows[0] && env.P4PORT) rows[0].configuredP4Port = env.P4PORT;
    return records;
  };
  return run;
}

function localName(root: string, full: string) {
  if (!containsPath(root, full) || !path.isAbsolute(full)) throw new Error('P4 file outside authorized workspace');
  return relativeFile(path.relative(root, full));
}

async function scopedOpenedFiles(workspace: WorkspaceFiles, run: Run, records: P4Record[]) {
  const localPath = (row: P4Record) => [row.path, row.localFile, row.clientFile].find(disk =>
    disk && path.isAbsolute(disk) && containsPath(workspace.root, disk));
  const rows = records.filter(row => row.depotFile && row.action && row.change);
  const depots = [...new Set(rows.filter(row => !localPath(row)).map(row => row.depotFile))];
  depots.forEach(assertDepotSpec);
  const locations = Map.groupBy(depots.length ? await run(['where'], { argLines: depots }) : [], row => row.depotFile);
  const verifier = workspace.createScanPathVerifier();
  const files = await mapWithConcurrency(rows, 8, async row => {
    const mapped = locations.get(row.depotFile);
    const disk = localPath(row) ?? (mapped?.length === 1 && !Object.hasOwn(mapped[0], 'unmap') ? mapped[0].path : undefined);
    if (!disk) return;
    try {
      const name = localName(workspace.root, disk);
      await verifier.pathFor(name);
      return { path: redactSubmitCredentials(name), depotFile: redactSubmitCredentials(row.depotFile),
        action: redactSubmitCredentials(row.action), change: redactSubmitCredentials(row.change === '0' ? 'default' : row.change) };
    } catch {}
  });
  await verifier.assertUnchanged();
  return files.filter(file => file !== undefined);
}
type WorkspaceChange = OpenedFile & ReviewFile & { action: P4FileAction; haveRev?: string; unopened?: true; conflict?: boolean; lockedBy?: string | null };
function scanWarning(warnings: string[] | undefined, name: string | undefined, error: unknown) {
  if (!warnings) throw error;
  if (warnings.length < 50) warnings.push('Skipped P4 entry' + (name ? ' ' + name.replace(/\p{Cc}/gu, '').slice(0, 160) : '') +
    (error instanceof Error && error.message === 'Unsupported Perforce file action' ? ': unsupported file action' : ': unsafe path or incomplete file metadata'));
  else if (warnings.length === 50) warnings.push('Additional P4 entries were skipped');
}

export async function opened(workspace: WorkspaceFiles, run: Run, paths?: string[], cl?: number, warnings?: string[]) {
  const verifier = warnings && workspace.createScanPathVerifier();
  const specs = paths ? await Promise.all(uniquePaths(paths).map(async p => spec(await workspace.pathFor(p)))) :
    [cl ? '//...' : path.join(spec(workspace.root), '...')];
  const records = await run(['fstat', '-Ro', ...(cl ? ['-e', String(cl)] : []),
    '-T', 'depotFile,clientFile,action,type,change,haveRev,movedFile,unresolved,otherLock,otherOpen'], { argLines: specs });
  const selected = paths && new Set(paths.map(name => pathKey(relativeFile(name))));
  const files = await mapWithConcurrency(records.filter(r => r.depotFile), verifier ? 8 : 1, async (row): Promise<WorkspaceChange | null> => {
    let name: string | undefined;
    try {
      if (!row.action || !row.type || !row.clientFile) throw new Error('Incomplete P4 mapping');
      name = localName(workspace.root, row.clientFile);
      if (selected && !selected.has(pathKey(name))) throw new Error('Unexpected P4 file');
      const action = p4FileAction(row.action);
      await (verifier ?? workspace).pathFor(name);
      const changelist = row.change === 'default' || row.change === '0' ? 'default' : positive(row.change);
      if (cl && changelist !== cl) throw new Error('Unexpected changelist membership');
      return { path: name, action, changelist, filetype: row.type, isBinary: !isP4TextType(row.type),
        isExclusiveLock: exclusiveType(row.type), depotFile: row.depotFile, movedFile: row.movedFile, haveRev: row.haveRev,
        ...changeStatus(row, row.type) };
    } catch (error) { scanWarning(warnings, name, error); return null; }
  });
  await verifier?.assertUnchanged();
  return files.filter(file => file !== null);
}

function changeStatus(row: P4Record, filetype: string) {
  const lock = [row.otherLock0, row.otherLock, row.otherOpen0].find(value => value && /^[\w.@-]{1,128}$/u.test(value) && !/^\d+$/u.test(value));
  const hasLock = Object.hasOwn(row, 'otherLock') || Object.hasOwn(row, 'otherLock0') ||
    (exclusiveType(filetype) && (Number(row.otherOpen) > 0 || !!row.otherOpen0));
  return { conflict: Object.hasOwn(row, 'unresolved') && row.unresolved !== '0',
    lockedBy: hasLock ? lock ?? 'another client' : null };
}

async function shelvedChangelists(run: Run, changes: readonly number[]) {
  const shelved = new Set<number>();
  for (let i = 0; i < changes.length; i += 4) {
    await Promise.all(changes.slice(i, i + 4).map(async change => {
      if ((await run(['fstat', '-Rs', '-e', String(change), '-T', 'depotFile'], { argLines: ['//...'] })).some(row => row.depotFile)) shelved.add(change);
    }));
  }
  return shelved;
}

async function assertReopenAllowed(run: Run, files: WorkspaceChange[], own: number | undefined, allowed: readonly number[],
  previous?: P4ReviewBinding['previousBaseline']) {
  const previousPaths = new Set(previous?.authorizedPaths.map(pathKey));
  const counts = new Map<number, number>();
  for (const file of files) {
    if (file.changelist === 'default' || file.changelist === own) continue;
    if (file.changelist === previous?.changelist && previousPaths.has(pathKey(file.path))) continue;
    counts.set(file.changelist, (counts.get(file.changelist) ?? 0) + 1);
  }
  const shelved = await shelvedChangelists(run, [...counts.keys()]);
  const conflicts = [...counts].filter(([cl]) => shelved.has(cl) || !allowed.includes(cl))
    .map(([changelist, fileCount]) => ({ changelist, fileCount, shelved: shelved.has(changelist) }));
  if (conflicts.length) throw new P4CliDiagnostic('Selected files belong to existing numbered CLs: ' +
    conflicts.map(({ changelist, shelved }) => String(changelist) + (shelved ? ' (shelved)' : '')).join(', '),
  undefined, 'P4_CROSS_CL_CONFLICT', { changelists: conflicts });
}

function assertSelectedFilesReady(files: WorkspaceChange[]) {
  const byDepot = new Map(files.map(file => [file.depotFile, file]));
  for (const file of files) {
    if (file.conflict || file.lockedBy) {
      const code = file.conflict ? 'P4_UNRESOLVED_CONFLICT' : 'P4_FILE_LOCKED';
      const summary = file.conflict ? 'Resolve pending Perforce conflicts before review: ' + file.path
        : file.path + ' is locked by ' + file.lockedBy;
      throw new P4CliDiagnostic(summary, undefined, code, undefined, toStructuredSubmitError(undefined, {
        code, layer: 'p4_cli', stage: 'preflight', summary,
        cause: { conflictingPaths: [file.path], lockedBy: file.lockedBy ?? undefined },
      }));
    }
    if (file.action !== 'move/add' && file.action !== 'move/delete') continue;
    const pair = file.movedFile && byDepot.get(file.movedFile);
    if (!pair || pair.movedFile !== file.depotFile || pair.changelist !== file.changelist ||
        pair.action !== (file.action === 'move/add' ? 'move/delete' : 'move/add')) {
      throw new P4CliDiagnostic('Select both files in each Perforce move before creating the review CL', undefined, 'P4_INCOMPLETE_MOVE_PAIR');
    }
  }
}
function manifest(files: ReviewFile[]): ReviewFile[] {
  return files.map(({ path, action, filetype, depotFile, movedFile }) => ({ path, action, filetype, depotFile, movedFile }))
    .sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1);
}

export function normalizeP4ReviewFileAction(action: string): 'add' | 'edit' | 'delete' {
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

type WorkspaceIdentity = P4Identity & { stream?: string | null };
function readIdentity(info: P4Record | undefined): WorkspaceIdentity | undefined {
  const server = info?.serverAddress && [info.serverID ?? '', info.serverAddress].join('|');
  if (!server || !info.clientName || !info.userName) return undefined;
  return { server, client: info.clientName, owner: info.userName, stream: info.clientStream ?? null };
}
export async function identity(run: Run): Promise<WorkspaceIdentity> {
  const [info] = await run(['info']);
  const who = readIdentity(info);
  if (!who) throw new Error('Missing P4 server, client or account identity');
  return who;
}
function sameIdentity(a: WorkspaceIdentity, b: WorkspaceIdentity) {
  return a.server === b.server && a.client === b.client && a.owner === b.owner && (a.stream === undefined || a.stream === b.stream);
}
async function clientChanges(run: Run, root: string) {
  const [info] = await run(['info']);
  if (!info?.clientName || !info.userName) throw new Error('Missing P4 client identity');
  const scope = info.clientRoot === root ? [] : [path.join(spec(root), '...')];
  const rows = await run(['changes', '-l', '-s', 'pending', '-c', info.clientName, '-u', info.userName], { argLines: scope });
  return { p4Client: info.clientName,
    pendingChangelists: rows.map(r => ({ changelist: positive(r.change), description: r.desc ?? '' })) };
}
export function changeForm(who: P4Identity, description: string) {
  if (!description.trim() || /[\x00-\x08\x0b-\x1f]/.test(description.replaceAll('\r\n', '\n')) || /[\r\n\x00]/.test(who.client + who.owner)) {
    throw new Error('Invalid change description or identity');
  }
  return 'Change: new\nClient: ' + who.client + '\nUser: ' + who.owner + '\nDescription:\n' +
    description.split(/\r?\n/).map(line => '\t' + line).join('\n') + '\nFiles:\n';
}
export function createdChange(output: P4Record[]) {
  return positive(/^Change (\d+) created\.?$/.exec(output[0]?.data ?? '')?.[1]);
}
async function withDepotFile<T>(run: Run, depotSpec: string, read: (workspace: WorkspaceFiles) => Promise<T>) {
  const scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'meka-p4-'));
  try {
    const workspace = await bindWorkspace(scratch);
    await run(['print', '-q', '-o', 'content'], { argLines: [depotSpec], scratch: workspace });
    return await read(workspace);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
export async function depotDigest(run: Run, depotSpec: string, filetype?: string, format?: P4ReviewDigestFormat) {
  const value = await withDepotFile(run, depotSpec, async workspace => filetype === undefined
    ? workspace.digest('content') : (await workspace.reviewDigests('content', filetype, format)).review);
  if (value === null) throw new Error('Unable to verify depot bytes');
  return value;
}
function diffAgainstHave(workspace: WorkspaceFiles, run: Run, files: WorkspaceChange[], digests: FileDigests, tolerateUnreadable = false,
  format?: P4ReviewDigestFormat) {
  const have = new Map(files.map(f => [f.path, f.haveRev]));
  return diffP4Files(workspace, files, digests, async file => {
    const revision = have.get(file.path);
    if (file.action === 'add' || file.action === 'move/add' ||
      (!revision && ['branch', 'integrate', 'import'].includes(file.action))) return null;
    return withDepotFile(run, file.depotFile + '#' + positive(revision), async scratch => {
        const value = await readP4Text(scratch, 'content');
        if (value === null) throw new Error('P4 base revision unavailable: ' + file.path);
        return value;
      });
  }, { tolerateUnreadable, digestFormat: format });
}
async function workspaceChanges(workspace: WorkspaceFiles, run: CheckedRun, options: {
  alreadyOpened?: WorkspaceChange[]; includeBase?: boolean; warnings?: string[]; signal?: AbortSignal;
} & ({ paths: string[]; skipNestedGit?: never } | { paths?: never; skipNestedGit: true; warnings: string[] })) {
  const { paths, includeBase, warnings } = options;
  const files = new Map((options.alreadyOpened ?? await opened(workspace, run, paths, undefined, warnings)).map(f => [pathKey(f.path), f]));
  const selected = paths ? new Map(uniquePaths(paths).map(name => [pathKey(name), name])) : undefined;
  const force = !selected || [...selected.values()].some(name => /[@#%]/u.test(name));
  const specs = selected ? await Promise.all([...selected.values()].map(async name => {
    const local = await workspace.pathFor(name);
    return force ? local : spec(local);
  }))
    : [path.join(spec(workspace.root), '...')];
  const ignored = options.skipNestedGit ? await nestedGitDirectories(workspace, options.signal) : [];
  const ignoredKeys = new Set(ignored.map(pathKey));
  for (const directory of ignored.slice(0, 50)) warnings?.push('已自动跳过嵌套 Git 仓：' + localName(workspace.root, directory));
  if (ignored.length > 50) warnings?.push('已自动跳过其他嵌套 Git 仓');
  const args = ['reconcile', '-n', '-l', '-e', '-a', '-d', ...(warnings ? ['-m'] : []), ...(force ? ['-f'] : [])];
  const rows = await withP4ScanIgnore(ignored, scanIgnoreFile => run(args, { argLines: specs, scanIgnoreFile }));
  const verifier = warnings && workspace.createScanPathVerifier();
  const validated = await mapWithConcurrency(rows.filter(row => !!row.action), verifier ? 8 : 1, async row => {
    options.signal?.throwIfAborted();
    let name: string | undefined;
    try {
      const rawPath = [row.clientFile, row.localFile, row.path].find(value => value && !value.startsWith('//'));
      if (!rawPath || !row.action) throw new Error('Incomplete P4 reconcile mapping');
      name = localName(workspace.root, path.resolve(workspace.root, rawPath));
      if (selected && !selected.has(pathKey(name))) throw new Error('P4 reconcile returned a file outside the selected scope');
      if (ignoredKeys.size) {
        const segments = name.split('/');
        if ((segments.length > 1 && ignoredKeys.has(pathKey(path.join(workspace.root, segments[0]!)))) ||
          (segments.length > 2 && ignoredKeys.has(pathKey(path.join(workspace.root, segments[0]!, segments[1]!))))) return null;
      }
      const action = p4FileAction(row.action);
      const local = await (verifier ?? workspace).pathFor(name);
      return { row, name, local, action };
    } catch (error) { scanWarning(warnings, name, error); return null; }
  });
  await verifier?.assertUnchanged();
  for (const entry of validated) {
    if (!entry) continue;
    options.signal?.throwIfAborted();
    const { row, name, local, action } = entry;
    const key = pathKey(name);
    const existing = files.get(key);
    if (existing && (!includeBase || existing.action === action)) continue;
    const isAdd = action.endsWith('add');
    const needsMetadata = !isAdd && ((!row.type && !existing?.filetype) ||
      (includeBase && (!(existing?.haveRev ?? row.haveRev) || !(row.depotFile ?? existing?.depotFile))));
    const [state] = needsMetadata ? await run(['fstat'], { argLines: [spec(local)] }) : [];
    const filetype = row.type ?? existing?.filetype ?? state?.type ?? state?.headType ?? 'text';
    const depotFile = row.depotFile ?? existing?.depotFile ?? state?.depotFile ?? '';
    const haveRev = existing?.haveRev ?? row.haveRev ?? state?.haveRev;
    if (includeBase && !isAdd && (!depotFile || !haveRev)) throw new P4CliDiagnostic('P4 reconcile could not verify the synced base revision');
    files.set(key, { path: name, depotFile, haveRev, movedFile: existing?.movedFile ?? row.movedFile, action, filetype,
      ...(existing ? {} : { unopened: true }), changelist: existing?.changelist ?? 'default',
      isBinary: !isP4TextType(filetype), isExclusiveLock: exclusiveType(filetype), ...changeStatus(state ?? row, filetype) });
  }
  return files;
}

async function reviewInventory(workspace: WorkspaceFiles, run: Run, selected: WorkspaceChange[],
  previous: (OpenedFile & ReviewFile)[] = [], includeUnopened = false) {
  const warnings: string[] = [];
  const openedFiles = await opened(workspace, run, undefined, undefined, includeUnopened ? undefined : warnings);
  const pending = includeUnopened
    ? await workspaceChanges(workspace, run, { alreadyOpened: openedFiles, skipNestedGit: true, warnings })
    : undefined;
  if (includeUnopened && warnings.some(warning => !warning.startsWith('已自动跳过'))) throw new Error('Incomplete P4 repair inventory');
  const inventory = new Map<string, OpenedFile & ReviewFile>();
  for (const file of [...pending?.values() ?? openedFiles, ...selected]) inventory.set(pathKey(file.path), file);
  for (const file of previous) if (!inventory.has(pathKey(file.path))) inventory.set(pathKey(file.path), file);
  const fileDigests = await workspaceDigests(workspace, [...inventory.values()].map(file => file.path));
  return { files: [...inventory.values()].map(file => ({
    ...file, action: fileDigests[file.path] === null && !file.action.endsWith('delete') ? 'delete' : file.action,
  })), fileDigests };
}

function projectScan(changes: WorkspaceChange[], p4Client: string, warnings: string[], shelved: ReadonlySet<number>): P4ScanResult {
  const byDepot = new Map(changes.filter(file => file.depotFile).map(file => [file.depotFile, file.path]));
  const files = changes.map<ScannedP4File>(file => ({
    path: file.path, action: file.action, filetype: file.filetype, isBinary: file.isBinary, isExclusiveLock: file.isExclusiveLock,
    ...(file.unopened ? { unopened: true } : {}),
    changelist: file.unopened ? null : typeof file.changelist === 'number' ? String(file.changelist) as Exclude<ScannedP4File['changelist'], null | 'default'> : 'default',
    shelved: typeof file.changelist === 'number' && shelved.has(file.changelist),
    conflict: file.conflict ?? false, lockedBy: file.lockedBy ?? null,
    movedFile: file.movedFile && byDepot.get(file.movedFile) || null,
  }));
  return { files, p4Client, warnings, vcsState: 'ready' };
}

async function annotateSubmittedReviews(scope: P4SubmittedReviewScope, workspace: WorkspaceFiles, openedFiles: WorkspaceChange[],
  files: ScannedP4File[], shelved: ReadonlySet<number>, scanStartedAt: number, signal: AbortSignal) {
  const entries = await findActiveP4SubmittedReviews(scope).catch(() => []);
  signal.throwIfAborted();
  if (!entries.length) return;
  const openedChanges = new Set(openedFiles.map(file => file.changelist));
  const active = new Map(entries.filter(entry => openedChanges.has(entry.changelist) && shelved.has(entry.changelist))
    .map(entry => [String(entry.changelist), { entry, review: toP4SubmittedReview(entry) }]));
  await pruneInactiveP4SubmittedReviews(scope, entries.filter(entry => entry.submittedAt < scanStartedAt && !active.has(String(entry.changelist))));
  const eligible = files.flatMap(file => {
    const match = !file.unopened && file.changelist && active.get(file.changelist);
    if (!match || !Object.hasOwn(match.entry.files, file.path)) return [];
    const digest = match.entry.files[file.path];
    if ((digest === null) !== file.action.endsWith('delete')) return [];
    return [{ file, digest, review: match.review }];
  });
  const checked = await mapWithConcurrency(eligible, 8, async candidate => {
    signal.throwIfAborted();
    const { file, digest } = candidate;
    const actual = await workspace.reviewDigests(file.path, file.filetype).catch(() => undefined);
    return actual?.review === digest ? candidate : null;
  });
  signal.throwIfAborted();
  const matches = new Map(checked.flatMap(candidate => candidate ? [[pathKey(candidate.file.path), candidate]] : []));
  const incompleteMoves = new Set<string>();
  for (const file of files) {
    if (!file.action.startsWith('move/')) continue;
    const key = pathKey(file.path);
    const peerKey = file.movedFile && pathKey(file.movedFile);
    const peer = peerKey && matches.get(peerKey);
    if (!peer || peer.review !== matches.get(key)?.review || peer.file.action !== (file.action === 'move/add' ? 'move/delete' : 'move/add') ||
        !peer.file.movedFile || pathKey(peer.file.movedFile) !== key) {
      incompleteMoves.add(key);
      if (peerKey) incompleteMoves.add(peerKey);
    }
  }
  for (const [key, { file, review }] of matches) {
    if (!incompleteMoves.has(key)) file.submittedReview = review;
  }
}

async function withinScanDeadline<T>(duration: number, parent: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  signal.throwIfAborted();
  const timer = setTimeout(() => controller.abort(new P4CliDiagnostic(
    'P4 workspace scan timed out after ' + duration / 1000 + 's', undefined, 'P4_TIMEOUT')), duration);
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([aborted, run(signal)]); }
  finally { clearTimeout(timer); signal.removeEventListener('abort', onAbort); }
}

type FastScanFlight = { controller: AbortController; result: Promise<P4ScanResult>; waiters: number };
const fastScanFlights = new Map<string, Map<string, FastScanFlight>>();

async function joinFastScan(root: string, identity: string, signal: AbortSignal, run: (signal: AbortSignal) => Promise<P4ScanResult>) {
  signal.throwIfAborted();
  let flights = fastScanFlights.get(root);
  if (!flights) fastScanFlights.set(root, flights = new Map());
  let flight = flights.get(identity);
  if (!flight || flight.controller.signal.aborted) {
    const controller = new AbortController();
    const created: FastScanFlight = { controller, waiters: 0, result: Promise.resolve().then(() => run(controller.signal)) };
    flight = created;
    flights.set(identity, created);
    const remove = () => {
      if (flights.get(identity) === created) flights.delete(identity);
      if (!flights.size && fastScanFlights.get(root) === flights) fastScanFlights.delete(root);
    };
    void created.result.then(remove, remove);
  }
  flight.waiters++;
  let onAbort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([flight.result, interrupted]); }
  finally {
    signal.removeEventListener('abort', onAbort);
    if (--flight.waiters === 0) flight.controller.abort();
  }
}

const reconciliationFlags = { add: '-a', edit: '-e', delete: '-d' } as const;
type ReconcileAction = keyof typeof reconciliationFlags;
type PrepareSelection = { paths: string[]; opened: ReviewFile[]; unopened: { path: string; action: ReconcileAction }[] };
type PrepareReceipt = ReviewReceipt & {
  prepareSelection?: PrepareSelection;
  reuseMode?: PrepareRequest['reuseMode'];
  requireExistingReviewChangelist?: boolean;
  updateReviewDescription?: boolean;
  retainedReverts?: PostShelveRevertFile[];
  jiraKey?: string;
  preparedDigests?: FileDigests;
  replaceShelfPending?: boolean;
  swarmPublication?: { shelfVersion: string; reviewId: string; reviewUrl: string };
};

async function enrollUnopenedFiles(workspace: WorkspaceFiles, run: Run, receipt: PrepareReceipt,
  write: ReviewOperation['write'], reconcile: ReviewOperation['reconcile'], selection: PrepareSelection) {
  const changelist = receipt.changelist!;
  for (const action of Object.keys(reconciliationFlags) as ReconcileAction[]) {
    const names = selection.unopened.filter(file => file.action === action).map(file => file.path);
    if (!names.length) continue;
    const step = 'open review files for ' + action;
    const verified = (files: WorkspaceChange[]) => names.every(name => files.some(file =>
      file.path === name && file.action === action && file.changelist === changelist));
    const checkOpened = () => opened(workspace, run, names);
    await reconcile(step, async () => verified(await checkOpened()));
    if (receipt.pending && receipt.pending.step !== 'reopen review files' && receipt.pending.step !== step) continue;
    const before = await checkOpened();
    if (verified(before)) continue;
    if (receipt.pending || before.length || (receipt.last?.step === step && receipt.last.outcome !== 'rejected')) {
      throw new Error('Unable to verify P4 files opened for ' + action);
    }
    const force = action === 'add' && names.some(name => /[@#%]/u.test(name));
    const specs = await Promise.all(names.map(async name => {
      const local = await workspace.pathFor(name);
      return force ? local : spec(local);
    }));
    await write(step, ['reconcile', '-c', String(changelist), reconciliationFlags[action], ...(force ? ['-f'] : [])], { argLines: specs });
    if (!verified(await checkOpened())) throw new Error('Incomplete P4 reconcile for ' + action);
  }
}
async function readShelfListing(run: Run, receipt: ReviewReceipt) {
  const cl = receipt.changelist!;
  const [row] = await run(['describe', '-S', '-s', String(cl)]);
  const stream = (receipt.identity as WorkspaceIdentity).stream;
  if (row?.change !== String(cl) || row.user !== receipt.identity.owner || row.client !== receipt.identity.client ||
      row.status !== 'pending' || (row.stream && row.stream !== stream)) throw new Error('Shelf ownership cannot be verified');
  return parseShelfListing(row);
}

function parseShelfListing(row: P4Record) {
  const indices = Object.keys(row).flatMap(key => /^depotFile(\d+)$/.exec(key)?.[1] ?? []);
  const listing = new Map(indices.map(index => [row['depotFile' + index], {
    action: row['action' + index], filetype: row['type' + index], movedFile: row['movedFile' + index],
  }]));
  if (listing.size !== indices.length) throw new Error('Duplicate P4 shelf files');
  return listing;
}

function assertDepotSpec(depotFile: string) {
  if (!depotFile.startsWith('//') || depotFile.includes('...') || /[*@#\p{Cc}]/u.test(depotFile)) {
    throw new Error('Invalid P4 depot path for incremental shelving');
  }
}

function unshelveConflict(conflictPaths?: string[]): MekaReviewUnshelveResult {
  return { ok: false, errorCode: 'MEKA_REVIEW_P4_UNSHELVE_CONFLICT', ...(conflictPaths?.length && { conflictPaths: [...new Set(conflictPaths)] }) };
}

const unshelveStep = 'unshelve review changelist';
const isUnshelveConflict = (error: unknown) => error instanceof P4CliDiagnostic &&
  ['P4_COMMAND_FAILED', 'P4_UNRESOLVED_CONFLICT', 'P4_FILE_LOCKED'].includes(error.code);

function sameUnshelvedAction(actual: string, expected: string) {
  if (actual.startsWith('move/') || expected.startsWith('move/')) return actual === expected;
  return normalizeP4ReviewFileAction(actual) === normalizeP4ReviewFileAction(expected);
}

function unshelvePreviewConflicts(rows: P4Record[], depotPaths: Map<string, string>, names: string[]) {
  const conflicts = rows.filter(row => Number(row.severity) >= 2 ||
    /must resolve|can(?:not|'t) clobber|already opened|no such file|would overwrite|can't unshelve/iu.test(row.data ?? row.fmt0 ?? ''));
  return conflicts.flatMap(row => {
    const message = row.data ?? row.fmt0 ?? '';
    const matched = [...depotPaths].filter(([depot, name]) => row.depotFile === depot || message.includes(depot) || message.includes(name))
      .map(([, name]) => name);
    return matched.length ? matched : names;
  });
}

async function retainShelfFiles(workspace: WorkspaceFiles, run: Run, receipt: ReviewReceipt, selected: ReviewFile[]) {
  const listing = await readShelfListing(run, receipt);
  const chosen = new Set(selected.map(file => file.depotFile));
  const retained = [...listing.keys()].filter(file => !chosen.has(file));
  for (const file of selected) {
    const previous = listing.get(file.depotFile);
    if (previous?.action?.startsWith('move/') && (previous.movedFile ? !chosen.has(previous.movedFile)
      : retained.some(depot => listing.get(depot)!.action?.startsWith('move/')))) {
      throw new P4CliDiagnostic('Select both files of the previously shelved Perforce move', undefined, 'P4_INCOMPLETE_MOVE_PAIR');
    }
  }
  if (!retained.length) return { files: [], digests: {} };
  retained.forEach(assertDepotSpec);
  const locations = await run(['where'], { argLines: retained });
  const byDepot = Map.groupBy(locations, row => row.depotFile);
  const files = await mapWithConcurrency(retained, 8, async depotFile => {
    const matches = byDepot.get(depotFile);
    if (matches?.length !== 1 || matches[0].unmap || !matches[0].path) throw new Error('Historical shelf mapping cannot be verified');
    const name = localName(workspace.root, matches[0].path);
    await workspace.pathFor(name);
    const { action, filetype, movedFile } = listing.get(depotFile)!;
    if (!filetype) throw new Error('Historical shelf filetype cannot be verified');
    return { path: name, depotFile, action: p4FileAction(action), filetype, movedFile };
  });
  uniquePaths([...selected, ...files].map(file => file.path));
  const digests = Object.fromEntries(await mapWithConcurrency(files, 8, async file => [file.path,
    file.action.endsWith('delete') ? null : await depotDigest(run, file.depotFile + '@=' + receipt.changelist, file.filetype)] as const));
  return { files, digests };
}

async function verifyShelfListing(run: Run, receipt: ReviewReceipt, expected: ReviewShelf) {
  const listing = await readShelfListing(run, receipt);
  if (listing.size !== expected.files.length) throw new Error('Shelf membership mismatch');
  for (const file of expected.files) {
    const actual = listing.get(file.depotFile);
    if (!actual || actual.action !== file.action || actual.filetype !== file.filetype ||
        (actual.movedFile && actual.movedFile !== file.movedFile)) {
      throw new Error('Shelf metadata changed: ' + file.path);
    }
  }
}

async function matchesPrintedShelfFile(scratch: WorkspaceFiles, shelf: ReviewShelf, file: ReviewFile, workspace?: WorkspaceFiles) {
  const actual = await scratch.reviewDigests('content', file.filetype, shelf.digestFormat);
  if (actual.raw === null) throw new Error('Unable to verify depot bytes');
  const expected = shelf.digests[file.path];
  if (shelf.digestFormat) return actual.review === expected;
  if (actual.raw === expected) return true;
  if (!workspace || !isP4CanonicalTextType(file.filetype)) return false;
  const local = await workspace.reviewDigests(file.path, file.filetype);
  return local.raw === expected && local.review === actual.review;
}

export async function describeShelf(run: Run, receipt: ReviewReceipt, expected: ReviewShelf, workspace?: WorkspaceFiles) {
  await verifyShelfListing(run, receipt, expected);
  await mapWithConcurrency(expected.files, 8, async file => {
    const expectedDigest = expected.digests[file.path];
    const matches = file.action.endsWith('delete') ? expectedDigest === null :
      await withDepotFile(run, file.depotFile + '@=' + receipt.changelist, scratch => matchesPrintedShelfFile(scratch, expected, file, workspace));
    if (!matches) throw new Error('Shelf bytes differ: ' + file.path);
  });
}

function shelfCheckFiles(run: Run, receipt: ReviewReceipt, shelf: ReviewShelf, legacyWorkspace?: WorkspaceFiles): LocalCheckFiles {
  const files = new Map(shelf.files.map(file => [file.path, file]));
  let failure: unknown;
  return {
    assertCurrent() { if (failure !== undefined) throw failure; },
    async withFile(name, check) {
      const file = files.get(name);
      if (!file) throw new Error('File is missing from the verified shelf: ' + name);
      if (file.action.endsWith('delete')) return false;
      try {
        assertDepotSpec(file.depotFile);
        return await withDepotFile(run, file.depotFile + '@=' + receipt.changelist, async scratch => {
          if (!await matchesPrintedShelfFile(scratch, shelf, file, legacyWorkspace)) throw new Error('Shelf bytes differ: ' + name);
          return workspaceCheckFiles(scratch).withFile('content', check);
        });
      } catch (error) {
        failure ??= error;
        throw error;
      }
    },
  };
}
export interface ReviewOperation {
  workspace: WorkspaceFiles; run: Run; receipt: ReviewReceipt; save: SaveReview; backupRoot: string; binding: P4ReviewBinding;
  signal: AbortSignal;
  verifyWrite(): Promise<void>;
  writableRoots: WritableRoots;
  write(step: string, args: string[], options?: {
    apply?(output: P4Record[]): void | Promise<void>; stdin?: string; argLines?: readonly string[]; atomic?(): Promise<void>; onRejected?(): void; beforeLaunch?(): Promise<void>;
  }): Promise<void>;
  reconcile(step: string, verify: () => Promise<boolean>): Promise<void>;
}
const revertUnitStep = 'revert shelved unit';

export async function finishPostShelveRevert(op: ReviewOperation) {
  const { receipt, workspace, run, reconcile, save } = op;
  const record = receipt.postShelveRevert;
  const unit = record?.inFlight;
  if (!record || !unit || record.shelfRevision !== receipt.shelf?.version) return;
  const verify = async () => {
    const live = new Set((await opened(workspace, run, unit.map(file => file.path))).map(file => file.path));
    return (await Promise.all(unit.map(async file => !live.has(file.path) && await workspace.digest(file.path) === file.baselineDigest))).every(Boolean);
  };
  if (receipt.pending?.step === revertUnitStep) await reconcile(revertUnitStep, verify);
  if (receipt.pending || receipt.last?.step !== revertUnitStep || receipt.last.outcome === 'rejected' || !await verify()) {
    throw new Error('Unable to verify the reverted P4 files');
  }
  record.files.push(...unit);
  record.revertedAt = Date.now();
  delete record.inFlight;
  await save();
}

function revertUnits(files: ReviewFile[]) {
  const byDepot = new Map(files.map(file => [file.depotFile, file]));
  const seen = new Set<string>();
  return files.flatMap(file => {
    if (seen.has(file.depotFile)) return [];
    seen.add(file.depotFile);
    if (!file.action.startsWith('move/') && !file.movedFile) return [[file]];
    const peer = file.movedFile && byDepot.get(file.movedFile);
    if (!peer || peer === file || seen.has(peer.depotFile) || peer.movedFile !== file.depotFile ||
        !file.action.startsWith('move/') || peer.action !== (file.action === 'move/add' ? 'move/delete' : 'move/add')) {
      throw new Error('Incomplete move pair in the verified P4 shelf');
    }
    seen.add(peer.depotFile);
    return [[file, peer]];
  });
}

function blockedShelf(changelist: number, error: unknown): ShelfResult {
  const code = p4ScanDiagnosticCode(error);
  return { status: 'blocked', changelist, blocker: reason(error), code, errorDetails: toStructuredSubmitError(error, {
    code, layer: 'p4_cli', stage: 'publish', summary: reason(error), recoveryStrategy: 'readonly_reconcile',
  }) };
}

function unavailableReuseCl() {
  return new P4CliDiagnostic('The original changelist is unavailable or belongs to another P4 client or user. Create a new review instead');
}

async function verifyReuseCl(run: Run, changelist: number, who: P4Identity, extend: boolean) {
  const [form] = await run(['change', '-o', String(changelist)]).catch(error => {
    if (extend && p4ScanDiagnosticCode(error) === 'P4_COMMAND_FAILED') throw unavailableReuseCl();
    throw error;
  });
  if (form?.Change === String(changelist) && form.Client === who.client && form.User === who.owner && form.Status === 'pending') return;
  throw extend ? unavailableReuseCl() : new Error('Reused changelist ownership could not be verified');
}
export function reason(e: unknown) {
  return submitErrorMessage(e) || 'P4 operation failed without an error message';
}
const mutatingWorkspaces = new Set<string>();
export function createP4AtomicRunner(options: P4RunnerOptions = {}) {

  async function operation<T>(input: WorkspaceRequest,
    work: (workspace: WorkspaceFiles, run: CheckedRun, writableRoots: WritableRoots, verifyWrite: () => Promise<void>, client: P4ClientResolution) => Promise<T>,
    signal = options.signal, boundWorkspace = options.workspace) {
    const workspace = boundWorkspace ?? await bindWorkspace(input.directory, options.authorizedRoot).catch(error => {
      throw new P4CliDiagnostic('P4 workspace directory could not be verified', { cause: error }, 'P4_WORKSPACE_PATH_INVALID');
    });
    if (options.workspace && (pathKey(workspace.root) !== pathKey(input.directory) ||
      (options.authorizedRoot && !containsPath(options.authorizedRoot, workspace.root)))) throw new Error('P4 workspace binding mismatch');
    await workspace.assertRoot();
    const context = { ...options, signal };
    assertCurrent(context);
    const writableRoots = await snapshotWritableRoots([options.authorizedRoot ?? workspace.root, ...(options.cli?.writableRoots ?? [])]);
    const transport = options.execP4;
    if (!transport && !options.cli) throw new P4CliDiagnostic('P4 CLI not found in a trusted installation directory', undefined, 'P4_CLI_NOT_FOUND');
    const connection: NodeJS.ProcessEnv & { readonly explicitWorkspaceClient?: boolean } =
      !transport && options.cli ? await readP4ClientEnvironment(options.cli.env, workspace.root) : {};
    const native = !transport && options.cli ? cli(options.cli,
      [...writableRoots, ...await snapshotWritableRoots(options.cli.executableExcludedRoots ?? [])], connection) : undefined;
    const verify = async (writing: boolean) => {
      try {
        await options.revalidate?.();
        if (writing) await options.revalidateWrite?.();
        await workspace.assertRoot();
        assertCurrent(context);
      } catch (error) {
        throw writing ? rejectBeforeLaunch(error) : error;
      }
    };
    const runCommand: CheckedRun = async (args, input = {}, beginWrite) => {
      await verify(!!beginWrite);
      const { stdin, argLines, scratch } = input;
      if (argLines?.length && (stdin !== undefined || argLines.some(line => !line || line.startsWith('-') || /[\p{Cc}]/u.test(line)))) {
        const error = new P4CliDiagnostic('Invalid P4 argument list', undefined, 'P4_WORKSPACE_PATH_INVALID');
        throw beginWrite ? rejectBeforeLaunch(error) : error;
      }
      const context = { directory: workspace.root, authorizedRoot: options.authorizedRoot, isCurrent: options.isCurrent, signal };
      if (!transport) return native!(args, context, input, beginWrite);
      await beginWrite?.();
      try { assertCurrent(context); }
      catch (error) { throw beginWrite ? rejectBeforeLaunch(error) : error; }
      const command = scratch ? [...args.slice(0, -1), path.join(scratch.root, args.at(-1)!)] : args;
      return transport(argLines?.length ? [...command, ...argLines] : command, { ...context, stdin, p4Client: connection.P4CLIENT });
    };
    let initialInfo = await runCommand(['info']);
    const info = initialInfo[0] ?? {};
    const client = await resolveP4ClientForDirectory({ directory: workspace.root, info, signal,
      explicitWorkspaceClient: connection.explicitWorkspaceClient,
      cacheScope: options.cli && JSON.stringify([options.cli.sha256, connection.P4PORT, connection.P4TRUST, connection.P4TICKETS]),
      readClients: user => runCommand(['clients', '-u', user]) });
    connection.P4CLIENT = client.resolvedClient;
    if (client.autoResolved) {
      initialInfo = await runCommand(['info']);
      const [effective] = initialInfo;
      if (!effective || effective.clientName !== client.resolvedClient || effective.userName !== info.userName ||
        effective.serverAddress !== info.serverAddress || effective.serverID !== info.serverID ||
        (effective.clientRoot !== undefined && !await p4ClientRootCovers(effective.clientRoot, workspace.root))) {
        throw new P4CliDiagnostic('Resolved P4 client identity or view could not be verified', undefined, 'P4_NOT_IN_CLIENT_VIEW');
      }
      await verify(false);
      recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'meka-p4', action: 'p4_client_resolved', ok: true });
    }
    let cachedInfo: P4Record[] | undefined = initialInfo;
    const run: CheckedRun = (args, input, beginWrite) => {
      if (cachedInfo && args.length === 1 && args[0] === 'info' && !input && !beginWrite) {
        const rows = cachedInfo;
        cachedInfo = undefined;
        return Promise.resolve(rows);
      }
      return runCommand(args, input, beginWrite);
    };
    const result = await work(workspace, run, writableRoots, () => verify(true), client);
    assertCurrent(context);
    await workspace.assertRoot();
    return result;
  }

  async function fastScan(workspace: WorkspaceFiles, run: Run) {
    const warnings: string[] = [];
    const [infoOutcome, openedOutcome] = await Promise.allSettled([
      run(['info']), opened(workspace, run, undefined, undefined, warnings),
    ]);
    if (infoOutcome.status === 'rejected') throw infoOutcome.reason;
    const [info] = infoOutcome.value;
    if (!info?.clientName || info.clientName === '*unknown*' || !info.userName) {
      throw new P4CliDiagnostic('P4 workspace client is not configured', undefined, 'P4_CLIENT_UNCONFIGURED');
    }
    if (openedOutcome.status === 'rejected') throw openedOutcome.reason;
    const openedFiles = openedOutcome.value;
    const shelved = await shelvedChangelists(run, [...new Set(openedFiles.flatMap(file =>
      typeof file.changelist === 'number' ? [file.changelist] : []))]);
    return { openedFiles, shelved, p4Client: info.clientName, warnings, identity: readIdentity(info) };
  }

  const scanWorkspaceChanges = async (input: WorkspaceRequest & P4ScanOptions & { includeClient?: boolean }): Promise<P4ScanResult> => {
    const reconcile = !input.diagnostics && (input.mode === 'reconcile' || input.includeUnopened === true);
    const refresh = !input.diagnostics && input.forceRefresh === true;
    const journalDirectory = options.journalDirectory ?? options.review?.journalDirectory;
    const share = !reconcile && !refresh && options.scanIdentity && JSON.stringify([options.scanIdentity, journalDirectory]);
    const duration = P4_SCAN_TIMEOUT_MS[input.diagnostics ? 'diagnostics' : reconcile ? 'reconcile' : 'fast'];
    let phase: 'p4_fast_scan' | 'p4_deep_scan' = 'p4_fast_scan';
    let started = performance.now();
    const reportPhase = (result: { files: number } | P4CliDiagnostic) =>
      options.onScanPhase?.(phase, Math.round(performance.now() - started), result);
    try {
      assertCurrent(options);
      const result = await withinScanDeadline(duration, options.signal, async deadline => {
        const workspace = options.workspace ?? await bindWorkspace(input.directory, options.authorizedRoot).catch(error => {
          throw new P4CliDiagnostic('P4 workspace directory could not be verified', { cause: error }, 'P4_WORKSPACE_PATH_INVALID');
        });
        const root = pathKey(workspace.root);
        if (options.workspace && (pathKey(input.directory) !== root ||
          (options.authorizedRoot && !containsPath(options.authorizedRoot, workspace.root)))) throw new Error('P4 workspace binding mismatch');
        const runScan = (deadline: AbortSignal, waitOnly: boolean) => withP4WorkspaceScan(workspace.root, deadline, signal =>
          operation(input, async (workspace, run, writableRoots) => {
            const scanStartedAt = Date.now();
            const { openedFiles, p4Client, warnings, shelved, identity } = await fastScan(workspace, run);
            signal.throwIfAborted();
            let changes = openedFiles;
            if (reconcile) {
              reportPhase({ files: openedFiles.length });
              phase = 'p4_deep_scan';
              started = performance.now();
              changes = [...(await workspaceChanges(workspace, run, { alreadyOpened: openedFiles, warnings, skipNestedGit: true, signal })).values()];
            }
            const result = projectScan(changes, p4Client, warnings, shelved);
            if (journalDirectory && identity) await annotateSubmittedReviews({ journalDirectory, root: workspace.root, identity, writableRoots,
              assertCurrent: () => assertCurrent(options) }, workspace, openedFiles, result.files, shelved, scanStartedAt, signal);
            return result;
          }, signal, workspace), waitOnly);
        if (share) {
          const result = await joinFastScan(root, share, deadline, signal =>
            withinScanDeadline(P4_SCAN_TIMEOUT_MS.fast, signal, sharedDeadline => runScan(sharedDeadline, true)));
          await options.revalidate?.();
          await workspace.assertRoot();
          return result;
        }
        if (reconcile || refresh) fastScanFlights.delete(root);
        return runScan(deadline, !reconcile && !refresh);
      });
      assertCurrent(options);
      reportPhase({ files: result.files.length });
      if (input.includeClient !== false) return result;
      const { p4Client: _client, ...withoutClient } = result;
      return withoutClient;
    } catch (error) {
      const diagnostic = scanDiagnostic(error);
      reportPhase(diagnostic);
      throw diagnostic;
    }
  };

  async function review<T>(input: WorkspaceRequest, work: (op: ReviewOperation) => Promise<T>) {
    const binding = options.review;
    if (!binding?.id) throw new Error('Host P4 review binding is required');
    const workspace = options.workspace ?? await bindWorkspace(input.directory, options.authorizedRoot).catch(error => {
      throw new P4CliDiagnostic('P4 workspace directory could not be verified', { cause: error }, 'P4_WORKSPACE_PATH_INVALID');
    });
    const workspaceKey = pathKey(workspace.root);
    if (mutatingWorkspaces.has(workspaceKey)) throw new Error('P4 workspace operation in progress');
    mutatingWorkspaces.add(workspaceKey);
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const timer = options.isCurrent && setInterval(() => {
      try { assertCurrent(options); } catch (error) { controller.abort(error); }
    }, 50);
    try {
      return await operation(input, async (workspace, rawRun, writableRoots, verifyWrite) => {
        const who = await identity(rawRun);
        return withReviewJournal(binding.journalDirectory, binding.id, writableRoots, async (existing, checkpoint, backupRoot) => {
          if (existing && (pathKey(existing.root) !== pathKey(workspace.root) || !sameIdentity(existing.identity, who))) {
            throw new Error('Review server, client, account or workspace changed');
          }
          const receipt: ReviewReceipt = existing ?? { version: 1, id: binding.id, root: workspace.root, identity: who };
          if (binding.preventRepairAfterRevert && receipt.postShelveRevert) {
            throw new Error('Restore the shelved changes in your workspace and update the review before attempting a repair');
          }
          (receipt.identity as WorkspaceIdentity).stream ??= who.stream;
          const save = () => checkpoint(receipt);
          const write: ReviewOperation['write'] = async (step, args, { apply, stdin, argLines, atomic, onRejected, beforeLaunch } = {}) => {
            if (receipt.pending) throw new Error('Unresolved P4 command: ' + receipt.pending.step);
            if (!sameIdentity(who, await identity(rawRun))) throw new Error('P4 server, client or account changed');
            if (receipt.changelist && !receipt.finished) {
              if ((receipt as PrepareReceipt).reuseMode === 'extend') {
                await verifyReuseCl(rawRun, receipt.changelist, who, true);
              } else {
                const [form] = await rawRun(['change', '-o', String(receipt.changelist)]);
                if (form?.Change !== String(receipt.changelist) || form.Client !== who.client || form.User !== who.owner || form.Status !== 'pending') {
                  throw new Error('Original review changelist ownership changed');
                }
              }
            }
            const intent = { step, args: argLines?.length ? [...args, ...argLines] : args };
            const beginWrite = async () => {
              receipt.pending = intent;
              try {
                await save();
                await beforeLaunch?.();
              } catch (error) { throw rejectBeforeLaunch(error); }
            };
            let output: P4Record[] = [];
            try {
              if (atomic) {
                await verifyWrite();
                await beginWrite();
                try { assertCurrent({ ...options, signal }); }
                catch (error) { throw rejectBeforeLaunch(error); }
                await atomic();
              } else {
                output = await rawRun(args, { stdin, argLines }, beginWrite);
              }
            } catch (error) {
              if (error instanceof P4WriteRejected) {
                receipt.last = { ...intent, outcome: 'rejected' };
                delete receipt.pending;
                onRejected?.();
                await save();
              }
              throw error;
            }
            await apply?.(output);
            receipt.last = { ...intent, outcome: 'acknowledged' };
            delete receipt.pending;
            await save();
          };
          const reconcile: ReviewOperation['reconcile'] = async (step, verify) => {
            if (receipt.pending?.step !== step || !await verify()) return;
            receipt.last = { ...receipt.pending, outcome: 'reconciled' };
            delete receipt.pending;
            await save();
          };
          return work({ workspace, run: rawRun, receipt, save, backupRoot, writableRoots, binding, signal, verifyWrite, write, reconcile });
        });
      }, signal, workspace);
    } finally {
      if (timer) clearInterval(timer);
      mutatingWorkspaces.delete(workspaceKey);
    }
  }

  return {
    unshelveReviewChangelist(input: UnshelveReviewChangelistRequest): Promise<MekaReviewUnshelveResult> {
      return review(input, async ({ workspace, run, receipt, write, reconcile, signal }) => {
        const cl = positive(input.changelist);
        const who = receipt.identity as WorkspaceIdentity;
        const clNotOwned = { ok: false, errorCode: 'MEKA_REVIEW_P4_CL_NOT_OWNED' } as const;
        const shelfNotFound = { ok: false, errorCode: 'MEKA_REVIEW_P4_SHELF_NOT_FOUND' } as const;
        if (receipt.finished || receipt.submittedChangelist || (receipt.changelist !== undefined && receipt.changelist !== cl)) return clNotOwned;
        const ownsChange = async () => {
          const [form] = await run(['change', '-o', String(cl)]).catch(error => {
            if (p4ScanDiagnosticCode(error) === 'P4_COMMAND_FAILED') return [];
            throw error;
          });
          return form?.Change === String(cl) && form.Client === who.client && form.User === who.owner && form.Status === 'pending';
        };
        if (!await ownsChange()) return clNotOwned;
        const readShelf = () => run(['describe', '-s', '-S', String(cl)]).catch(error => {
          if (p4ScanDiagnosticCode(error) === 'P4_COMMAND_FAILED') return [];
          throw error;
        });
        const [shelf] = await readShelf();
        if (!shelf) return shelfNotFound;
        if (shelf.change !== String(cl) || shelf.client !== who.client || shelf.user !== who.owner ||
            shelf.status !== 'pending' || (shelf.stream && shelf.stream !== who.stream)) return clNotOwned;
        const listing = parseShelfListing(shelf);
        if (!listing.size) return shelfNotFound;
        const allowed = new Set(uniquePaths(input.authorizedPaths).map(pathKey));
        if (listing.size > allowed.size || (receipt.pending && receipt.pending.step !== unshelveStep) ||
            receipt.postShelveRevert?.inFlight?.length) return unshelveConflict();
        const depots = [...listing.keys()];
        depots.forEach(assertDepotSpec);
        const readLocations = async () => Map.groupBy(await run(['where'], { argLines: depots }), row => row.depotFile);
        const locations = await readLocations();
        const files = await mapWithConcurrency(depots, 8, async depotFile => {
          const mapped = locations.get(depotFile);
          if (mapped?.length !== 1 || Object.hasOwn(mapped[0], 'unmap') || !mapped[0].path || !containsPath(workspace.root, mapped[0].path)) {
            throw new P4CliDiagnostic('P4 shelf contains files outside the authorized workspace', undefined, 'P4_WORKSPACE_PATH_INVALID');
          }
          const name = localName(workspace.root, mapped[0].path);
          if (!allowed.has(pathKey(name))) throw new P4CliDiagnostic('P4 shelf exceeds the authorized scope', undefined, 'P4_WORKSPACE_PATH_INVALID');
          return { name, depotFile, disk: await workspace.pathFor(name), action: p4FileAction(listing.get(depotFile)!.action) };
        });
        const names = uniquePaths(files.map(file => file.name));
        const depotPaths = new Map(files.map(file => [file.depotFile, file.name]));
        const args = ['unshelve', '-s', String(cl), '-c', String(cl), '-Af'];
        const missingFrom = (openedFiles: Awaited<ReturnType<typeof opened>>) => {
          const byPath = new Map(openedFiles.map(file => [pathKey(file.path), file]));
          return files.filter(file => {
            const actual = byPath.get(pathKey(file.name));
            return actual?.depotFile !== file.depotFile || actual.changelist !== cl ||
              !sameUnshelvedAction(actual.action, file.action) || actual.conflict;
          }).map(file => file.name);
        };
        const restored = { ok: true, changelist: cl, restoredFiles: names, shelvedCount: listing.size } as const;
        const active = await opened(workspace, run, names);
        if (receipt.pending) {
          const [command, from, source, to, target, fileOnly, ...pendingDepots] = receipt.pending.args;
          if (command !== 'unshelve' || from !== '-s' || to !== '-c' || source !== String(cl) || target !== String(cl) ||
              fileOnly !== '-Af' || pendingDepots.length !== depots.length || [...pendingDepots].sort().join('\n') !== [...depots].sort().join('\n')) {
            return unshelveConflict(names);
          }
          const missing = missingFrom(active);
          if (!missing.length) {
            await reconcile(unshelveStep, async () => {
              delete receipt.postShelveRevert;
              return true;
            });
            return restored;
          }
          if (active.length) return unshelveConflict(missing);
          await reconcile(unshelveStep, async () => true);
        }
        if (active.length) return unshelveConflict(active.map(file => file.path));
        const locks = await run(['fstat', '-T', 'depotFile,otherLock,otherLock0,otherOpen,type,headType'], { argLines: depots });
        const locked = locks.flatMap(row => depotPaths.has(row.depotFile) && changeStatus(row, row.type ?? row.headType ?? '').lockedBy
          ? [depotPaths.get(row.depotFile)!] : []);
        if (locked.length) return unshelveConflict(locked);
        const before = await workspaceDigests(workspace, names);
        const collisions = files.filter(file => file.action.endsWith('add') && before[file.name] !== null).map(file => file.name);
        if (collisions.length) return unshelveConflict(collisions);
        const force = names.some(name => /[@#%]/u.test(name));
        const dirty = await run(['reconcile', '-n', '-I', '-l', '-e', '-a', '-d', ...(force ? ['-f'] : [])],
          { argLines: files.map(file => force ? file.disk : spec(file.disk)) });
        if (dirty.some(row => row.action || Number(row.severity) >= 2)) {
          const diskPaths = new Map(files.map(file => [pathKey(file.disk), file.name]));
          return unshelveConflict(dirty.filter(row => row.action || Number(row.severity) >= 2).flatMap(row =>
            depotPaths.get(row.depotFile) ?? [row.clientFile, row.localFile, row.path].flatMap(disk => {
              const name = disk && diskPaths.get(pathKey(path.resolve(workspace.root, disk)));
              return name ? [name] : [];
            }).at(0) ?? names));
        }
        try {
          const dryRun = await run(['unshelve', '-n', ...args.slice(1)], { argLines: depots });
          const blocked = unshelvePreviewConflicts(dryRun, depotPaths, names);
          if (blocked.length) return unshelveConflict(blocked);
        } catch (error) {
          signal.throwIfAborted();
          if (isUnshelveConflict(error)) return unshelveConflict(names);
          throw error;
        }
        let conflicts: string[] = [];
        let ownershipChanged = false;
        try {
          await write(unshelveStep, args, { argLines: depots, async beforeLaunch() {
            if (receipt.changelist === undefined && !await ownsChange()) {
              ownershipChanged = true;
              throw new Error('P4 changelist ownership changed before restore');
            }
            const [latest] = await readShelf();
            if (!latest || latest.change !== shelf.change || latest.client !== shelf.client || latest.user !== shelf.user ||
                latest.status !== shelf.status || latest.time !== shelf.time ||
                JSON.stringify([...parseShelfListing(latest)]) !== JSON.stringify([...listing])) {
              conflicts = names;
              throw new Error('P4 shelf changed before restore');
            }
            const currentLocations = await readLocations();
            conflicts = files.filter(file => {
              const mapped = currentLocations.get(file.depotFile);
              return mapped?.length !== 1 || Object.hasOwn(mapped[0], 'unmap') || !mapped[0].path ||
                pathKey(mapped[0].path) !== pathKey(file.disk);
            }).map(file => file.name);
            if (conflicts.length) throw new Error('P4 workspace mapping changed before restore');
            const finalOpened = await opened(workspace, run, names);
            const after = await workspaceDigests(workspace, names);
            conflicts = [...new Set([...finalOpened.map(file => file.path), ...names.filter(name => before[name] !== after[name])])];
            if (conflicts.length) throw new Error('P4 workspace changed before restore');
          }, async apply() {
            conflicts = missingFrom(await opened(workspace, run, names, cl));
            if (conflicts.length) throw new Error('P4 did not restore all review files');
            delete receipt.postShelveRevert;
          } });
        } catch (error) {
          signal.throwIfAborted();
          if (ownershipChanged) return clNotOwned;
          if (conflicts.length) return unshelveConflict(conflicts);
          if (isUnshelveConflict(error)) return unshelveConflict(names);
          throw error;
        }
        return restored;
      });
    },
    invalidateSubmittedReview(input: WorkspaceRequest, journalDirectory: string, target: { changelist: number } | { reviewId: string }) {
      return operation(input, async (workspace, run, writableRoots) => invalidateP4SubmittedReview({
        journalDirectory, root: workspace.root, identity: await identity(run), writableRoots,
        assertCurrent: () => assertCurrent(options),
      }, target));
    },
    readSwarmReviewState(input: WorkspaceRequest & { reviewId: string }) {
      return operation(input, async (_workspace, run) => readSwarmReviewState(input.reviewId, { run, signal: options.signal }));
    },
    resolveWorkspaceClient(input: WorkspaceRequest) {
      return operation(input, async (_workspace, _run, _roots, _verify, client) => client);
    },
    readReviewBaseline(input: WorkspaceRequest) {
      return review(input, async ({ receipt }) =>
        receipt.baseline && receipt.changelist ? { ...receipt.baseline, changelist: receipt.changelist } : null);
    },
    readReviewShelf(input: WorkspaceRequest) {
      return review(input, async ({ receipt }) => receipt.shelf ?? null);
    },
    readReviewGeneration(input: WorkspaceRequest) {
      return review(input, async ({ receipt }) => ({
        changelist: receipt.changelist, pending: !!receipt.pending, shelf: receipt.shelf,
        postShelveRevert: !!receipt.postShelveRevert,
        swarmReviewId: (receipt as PrepareReceipt).swarmPublication?.reviewId,
        baseline: receipt.baseline && receipt.changelist !== undefined ? { ...receipt.baseline, changelist: receipt.changelist } : undefined,
      }));
    },
    checkReviewShelf(input: WorkspaceRequest & { changelist: number; shelfRevision: string; policy: LocalPolicy; authorizedPaths: string[];
      projectCheckers: ProjectCheckers }) {
      return review(input, async ({ receipt, workspace, run, signal }) => {
        const shelf = receipt.shelf;
        if (!shelf || receipt.changelist !== input.changelist || shelf.version !== input.shelfRevision || receipt.pending || receipt.finished) {
          throw new Error('The verified Perforce shelf is no longer current');
        }
        uniquePaths(shelf.files.map(file => file.path));
        if (Object.keys(shelf.digests).length !== shelf.files.length || shelf.files.some(file => {
          const digest = shelf.digests[file.path];
          return !Object.hasOwn(shelf.digests, file.path) || (file.action.endsWith('delete') ? digest !== null : !digest || !/^[a-f\d]{64}$/u.test(digest));
        })) throw new Error('Incomplete Perforce shelf digests');
        await verifyShelfListing(run, receipt, shelf);
        const source = shelfCheckFiles(run, receipt, shelf, receipt.postShelveRevert ? undefined : workspace);
        const files = shelf.files.map(file => ({ ...file, isBinary: binaryFile(file.path, file.filetype) }));
        const result = await runLocalCheck({ directory: workspace.root, targetType: 'local_p4', files,
          authorizedPaths: input.authorizedPaths, policy: input.policy }, input.projectCheckers,
        () => !signal.aborted && (options.isCurrent?.() ?? true), undefined, undefined, source);
        await verifyShelfListing(run, receipt, shelf);
        const active = receipt.postShelveRevert ? [] : await opened(workspace, run, undefined, receipt.changelist);
        const byPath = new Map(active.map(file => [file.path, file]));
        const sameOpenedFiles = active.length === files.length && files.every(file => {
          const local = byPath.get(file.path);
          return local?.action === file.action && local.depotFile === file.depotFile && local.filetype === file.filetype;
        });
        const autoFixEligible = sameOpenedFiles && await mapWithConcurrency(files, 8, async file => {
          try {
            if (file.action.endsWith('delete')) return await workspace.withFile(file.path, async () => true) === null;
            const local = await workspace.reviewDigests(file.path, file.filetype, shelf.digestFormat);
            return (shelf.digestFormat ? local.review : local.raw) === shelf.digests[file.path];
          } catch { return false; }
        }).then(matches => matches.every(Boolean));
        return { ...result, autoFixEligible };
      });
    },
    captureReviewChanges(input: WorkspaceRequest, baseline: NonNullable<ReviewReceipt['baseline']>, changelists: number[] = [], includeUnopened = false) {
      return operation(input, async (workspace, run) => {
        const selected = (await Promise.all(changelists.map(cl => opened(workspace, run, undefined, cl)))).flat();
        const inventory = await reviewInventory(workspace, run, selected, baseline.files, includeUnopened);
        const changed = inventory.files.filter(file =>
          inventory.fileDigests[file.path] !== baseline.fileDigests[file.path] &&
          (Object.hasOwn(baseline.text, file.path) || !Object.hasOwn(baseline.fileDigests, file.path)));
        const patch = await diffP4Files(workspace, changed, inventory.fileDigests, async file => {
          if (!Object.hasOwn(baseline.fileDigests, file.path)) return null;
          return baseline.text[file.path];
        }, { tolerateUnreadable: true, digestFormat: 'raw' });
        return { ...inventory, diffText: patch.diffText,
          selectedFiles: inventory.files.filter(file => file.changelist !== 'default' && changelists.includes(file.changelist)) };
      });
    },
    readReviewUsers(input: WorkspaceRequest) {
      return operation(input, async (_workspace, run) => run(['users']));
    },
    readUnopenedAdds(input: WorkspaceRequest & { paths: string[] }) {
      return operation(input, async (workspace, run) => {
        const changes = await workspaceChanges(workspace, run, { paths: input.paths });
        const adds = [...changes.values()].filter(file => file.unopened && file.action === 'add');
        const existing = await mapWithConcurrency(adds, 8, file => workspace.withFile(file.path, async () => file.path));
        return existing.filter(file => file !== null);
      });
    },
    execScoped(input: WorkspaceRequest & MekaP4ExecInput) {
      const { subcommand, files, changelist, targetChangelist, preview } = input;
      const status = subcommand === 'status';
      const writes = ['add', 'edit', 'delete', 'reconcile', 'reopen', 'revert', 'sync', 'shelve', 'unshelve'].includes(subcommand) && !preview;
      return operation(input, async (workspace, run) => {
        const workspaceRoot = redactSubmitCredentials(workspace.root);
        const who = await identity(run);
        const names = files === undefined || (status && !files.length) ? [] : uniquePaths(files, status);
        const openedStatus = status && (!names.length || names.includes('...'));
        const scopes = await Promise.all((openedStatus ? [] : names).map(async file => {
          const subtree = status && file.endsWith('/...');
          const disk = subtree ? path.join(await workspace.directoryPathFor(file.slice(0, -4)), '...') : await workspace.pathFor(file);
          const mapping = await run(['where', spec(disk)]);
          if (mapping.length !== 1 || mapping[0].unmap || pathKey(mapping[0].path ?? '') !== pathKey(disk)) {
            throw new P4CliDiagnostic(file + ' is outside the P4 client mapping', undefined, 'P4_NOT_IN_CLIENT_VIEW');
          }
          return spec(disk);
        }));
        const root = path.join(spec(workspace.root), '...');
        const scope = scopes.length ? scopes : [root];
        if (['add', 'edit', 'delete', 'reopen', 'revert', 'sync', 'shelve', 'unshelve'].includes(subcommand) && !scopes.length) {
          throw new Error('Specify files for p4 ' + subcommand);
        }
        if (subcommand === 'reconcile' && !preview && !scopes.length) throw new Error('Preview reconcile first, then select files to reconcile.');
        if (preview && !['reconcile', 'revert', 'sync'].includes(subcommand)) throw new Error('Preview is unavailable for p4 ' + subcommand);
        if (!changelist && ['describe', 'reopen', 'shelve', 'unshelve'].includes(subcommand)) throw new Error('Specify a changelist for p4 ' + subcommand);
        if (targetChangelist && subcommand !== 'unshelve') throw new Error('targetChangelist is only accepted for p4 unshelve');
        if (changelist && changelist !== 'default' && writes && subcommand !== 'unshelve') await verifyReuseCl(run, Number(changelist), who, false);
        if (targetChangelist) await verifyReuseCl(run, Number(targetChangelist), who, false);
        if (subcommand === 'diff') {
          const changes = await opened(workspace, run, names.length ? names : undefined);
          const { review: digests } = await workspaceReviewDigests(workspace, changes.filter(file => !file.isBinary));
          const { diffText, diffStats, skippedDiffs } = await diffAgainstHave(workspace, run, changes, digests, true);
          return { ok: true, exitCode: 0, stdout: redactSubmitCredentials(diffText), stderr: '', diffStats, workspaceRoot,
            records: changes.map(({ path, depotFile, action, changelist, filetype }) => ({
              path: redactSubmitCredentials(path), depotFile: redactSubmitCredentials(depotFile), action, change: String(changelist), type: filetype,
            })),
            messages: changes.length ? [] : ['No opened files in the requested scope.'],
            skippedDiffs: [...changes.filter(file => file.isBinary).map(file => ({ path: file.path, binary: true as const })),
              ...(skippedDiffs ?? [])].map(file => ({ ...file, path: redactSubmitCredentials(file.path) })),
          };
        }
        const cl = changelist && (changelist !== 'default' || subcommand === 'reopen') ? ['-c', changelist] : [];
        const flags = preview ? ['-n'] : [];
        const commands: Record<Exclude<MekaP4ExecInput['subcommand'], 'diff'>, string[]> = {
          info: [], status: scope, opened: [...cl, ...scope],
          add: [...cl, ...scope], edit: [...cl, ...scope], delete: [...cl, ...scope], reconcile: [...flags, ...cl, ...scope],
          reopen: [...cl, ...scope], revert: [...flags, ...cl, ...scope], sync: [...flags, ...scope],
          changes: ['-m', '50', ...scope], describe: ['-s', changelist ?? ''], shelve: [...cl, ...scope],
          unshelve: ['-s', changelist ?? '', ...(targetChangelist ? ['-c', targetChangelist] : []), ...scope], client: ['-o', who.client],
        };
        const key = pathKey(workspace.root);
        if (writes && mutatingWorkspaces.has(key)) throw new Error('P4 workspace operation in progress');
        if (writes) mutatingWorkspaces.add(key);
        try {
          let output: P4ExecutionOutput | undefined;
          const command = openedStatus ? ['opened', ...commands.opened] : [subcommand, ...commands[subcommand]];
          const heavyDirectories = ['Library', 'Temp', 'Obj', 'Logs', 'UserSettings', 'Build', 'Builds', 'node_modules', '.git'];
          const explicitDirectories = new Set(names.flatMap(file => file.split('/')).map(pathKey));
          const ignored = subcommand === 'status' && !openedStatus
            ? heavyDirectories.filter(directory => !explicitDirectories.has(pathKey(directory))) : [];
          const execute = (scanIgnoreFile?: string) => run(command, { captureOutput: result => { output = result; }, scanIgnoreFile }, writes ? async () => {
            if (!sameIdentity(who, await identity(run))) throw new Error('P4 server, client or account changed');
            for (const file of files ?? []) await workspace.pathFor(file);
          } : undefined);
          const records = ignored.length ? await withP4ScanIgnore(ignored, execute) : await execute();
          return { ok: true, exitCode: output?.exitCode ?? 0, workspaceRoot,
            stdout: redactSubmitCredentials(output?.stdout ?? JSON.stringify(records)), stderr: redactSubmitCredentials(output?.stderr ?? ''),
            ...(subcommand === 'opened' ? { files: await scopedOpenedFiles(workspace, run, records) } : {}),
            ...(status ? {
              records: records.map(row => Object.fromEntries(Object.entries(row).map(([field, value]) => [field, redactSubmitCredentials(value)]))),
              messages: output?.messages.map(redactSubmitCredentials) ?? [],
            } : {}),
            ...(status ? { scope: openedStatus ? 'opened' : 'files',
              ...(openedStatus ? { hint: "Pass files: ['Assets/Scripts/...'] or specific file paths to find unopened additions and local edits." } : {}),
            } : {}) };
        } finally {
          if (writes) mutatingWorkspaces.delete(key);
        }
      });
    },
    inspectWorkspace(input: InspectRequest) {
      return operation(input, async (workspace, run) => {
        const files = await opened(workspace, run, input.paths);
        const { review: fileDigests } = await workspaceReviewDigests(workspace, files);
        const unmapped = input.paths?.map(relativeFile).filter(name => !Object.hasOwn(fileDigests, name)) ?? [];
        Object.assign(fileDigests, await workspaceDigests(workspace, unmapped));
        const changes: Partial<Awaited<ReturnType<typeof diffAgainstHave>>> =
          input.includeDiff ? await diffAgainstHave(workspace, run, files, fileDigests, true) : {};
        const { p4Client, pendingChangelists } = await clientChanges(run, workspace.root);
        return { opened: files.map(({ depotFile: _, haveRev: _base, ...f }) => f),
          pendingChangelists, fileDigests, ...changes, ...(input.includeClient ? { p4Client } : {}) };
      });
    },
    scanWorkspaceChanges,
    readFileDiff(input: WorkspaceRequest & { filePath: string }) {
      return operation(input, async (workspace, run) => {
        const name = relativeFile(input.filePath);
        const file = (await workspaceChanges(workspace, run, { paths: [name], includeBase: true })).get(pathKey(name));
        if (!file) throw new Error('P4 file has no pending changes');
        if (file.isBinary) return { diff: '', binary: true };
        const { review: digests } = await workspaceReviewDigests(workspace, [file]);
        try {
          const { diffText } = await diffAgainstHave(workspace, run, [file], digests);
          return { diff: diffText };
        } catch (error) {
          if (error instanceof P4DiffUnavailable) return error.kind === 'binary' ? { diff: '', binary: true } : { diff: '', truncated: true };
          throw error;
        }
      });
    },
    async recoverPublishedShelf(input: WorkspaceRequest & { changelist: number; jiraKey: string; paths: string[];
      reviewId: string; shelfRevision: string }): Promise<ShelfResult> {
      try {
        return await review(input, async ({ workspace, run, receipt, binding, signal, writableRoots, save }) => {
          const changelist = positive(input.changelist);
          const paths = uniquePaths(input.paths).sort();
          const scope = { journalDirectory: binding.journalDirectory, root: workspace.root, identity: receipt.identity, writableRoots,
            assertCurrent: () => assertCurrent({ ...options, signal }) };
          const entry = (await findActiveP4SubmittedReviews(scope, input.jiraKey)).find(row => row.changelist === changelist &&
            row.reviewId === input.reviewId && row.shelfRevision === input.shelfRevision && row.psbRegistered !== true);
          if (!entry?.reviewUrl || !paths.length || Object.keys(entry.files).length !== paths.length ||
            paths.some(name => !Object.hasOwn(entry.files, name)) || receipt.finished || receipt.submittedChangelist ||
            receipt.pending || (receipt.changelist !== undefined && receipt.changelist !== changelist)) {
            throw new P4CliDiagnostic('No matching unregistered P4 publication', undefined, 'P4_WORKSPACE_DRIFT');
          }
          const reviewUrl = entry.reviewUrl;
          const verify = async () => {
            await verifyReuseCl(run, changelist, receipt.identity, false);
            const live = await opened(workspace, run, undefined, changelist);
            assertSelectedFilesReady(live);
            if (live.length !== paths.length || live.some(file => !Object.hasOwn(entry.files, file.path) || !paths.includes(file.path))) {
              throw new P4CliDiagnostic('The published P4 file scope changed', undefined, 'P4_WORKSPACE_DRIFT');
            }
            const { raw, review: digests } = await workspaceReviewDigests(workspace, live, entry.digestFormat);
            if (detectDigestDrift(entry.files, digests).length) throw new P4CliDiagnostic('The published P4 content changed', undefined, 'P4_WORKSPACE_DRIFT');
            return { live, raw, digests };
          };
          const { live, raw, digests } = await verify();
          receipt.changelist = changelist;
          const files = manifest(live);
          files.forEach(file => assertDepotSpec(file.depotFile));
          const shelf: ReviewShelf = { version: input.shelfRevision, files, digests, digestFormat: entry.digestFormat };
          await describeShelf(run, receipt, shelf, workspace);
          await assertSwarmReviewOpen(input.reviewId, { run, signal }, undefined, { changelist, reviewUrl });
          const { diffStats, skippedDiffs } = await diffAgainstHave(workspace, run, live, digests, true, entry.digestFormat);
          const inventory = await reviewInventory(workspace, run, live);
          const text: Record<string, string | null> = Object.create(null);
          for (const file of live) {
            if (file.isBinary) continue;
            try { text[file.path] = await readP4Text(workspace, file.path, raw[file.path], 'raw'); }
            catch (error) { if (!(error instanceof P4DiffUnavailable)) throw error; }
          }
          const latest = await verify();
          if (JSON.stringify(manifest(latest.live)) !== JSON.stringify(files) || detectDigestDrift(raw, latest.raw).length) {
            throw new P4CliDiagnostic('The published P4 files changed during verification', undefined, 'P4_WORKSPACE_DRIFT');
          }
          await describeShelf(run, receipt, shelf, workspace);
          scope.assertCurrent();
          if (receipt.shelf && receipt.shelf.version !== shelf.version) throw new Error('P4 journal has a different shelf');
          Object.assign(receipt as PrepareReceipt, { originalFiles: files, shelf, jiraKey: input.jiraKey, preparedDigests: raw,
            baseline: { ...inventory, text, authorizedPaths: paths },
            swarmPublication: { shelfVersion: shelf.version, reviewId: input.reviewId, reviewUrl } });
          await save();
          return { status: 'shelved', changelist, reviewId: input.reviewId, reviewUrl, shelfRevision: shelf.version, fileDigests: digests,
            diffStats, ...(skippedDiffs ? { skippedDiffs } : {}), files: files.map(({ path, action, filetype }) => ({
              path, action: normalizeP4ReviewFileAction(action), binary: !isP4TextType(filetype),
              ...(digests[path] != null ? { digest: digests[path] } : {}),
            })) };
        });
      } catch (error) { return blockedShelf(input.changelist, error); }
    },
    prepareCl(input: PrepareRequest) {
      return review(input, async ({ workspace, run, receipt, binding, write, reconcile, save }) => {
        if (!/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(input.jiraKey)) throw new Error('Invalid Jira key');
        const planned = receipt as PrepareReceipt;
        const jiraKeyChanged = planned.jiraKey !== input.jiraKey;
        planned.jiraKey = input.jiraKey;
        const reuse = input.reuseChangelist === undefined ? undefined : positive(input.reuseChangelist);
        const extend = input.reuseMode === 'extend';
        if (extend && reuse === undefined) throw unavailableReuseCl();
        if (receipt.finished || receipt.submittedChangelist || (reuse !== undefined &&
            reuse !== receipt.changelist && (receipt.changelist !== undefined || reuse !== binding.authorizedReuseChangelist))) {
          throw extend ? unavailableReuseCl() : new Error('Changelist reuse is not authorized for this review');
        }
        const replacing = reuse !== undefined && !!receipt.shelf;
        if (receipt.shelf && (!replacing || receipt.pending || binding.runRevision === undefined ||
            (receipt.shelf.runRevision !== undefined && receipt.shelf.runRevision >= binding.runRevision))) {
          throw new Error('Allocate a fresh review binding for a new shelf');
        }
        const selected = uniquePaths(input.paths).sort();
        if (reuse !== undefined) {
          await verifyReuseCl(run, reuse, receipt.identity, extend);
          if (!extend) {
            const members = await opened(workspace, run, undefined, reuse);
            const requested = new Set(selected.map(pathKey));
            if (members.length !== selected.length || members.some(file => !requested.has(pathKey(file.path)))) {
              throw new Error('Reused changelist does not match the selected file scope');
            }
            assertSelectedFilesReady(members);
          }
          receipt.changelist = reuse;
        }
        if (extend && replacing) {
          const priorRevert = receipt.postShelveRevert;
          const selectedKeys = new Set(selected.map(pathKey));
          if (priorRevert?.inFlight) throw new Error('An earlier local revert has an unresolved outcome');
          planned.retainedReverts = priorRevert?.files.filter(file => !selectedKeys.has(pathKey(file.path)));
          delete receipt.originalFiles;
          delete receipt.baseline;
          delete receipt.shelf;
          delete receipt.postShelveRevert;
          delete receipt.last;
          delete planned.prepareSelection;
          delete planned.preparedDigests;
          delete planned.replaceShelfPending;
        } else if ((receipt.originalFiles || planned.prepareSelection) && extend !== (planned.reuseMode === 'extend')) {
          throw new Error('Changelist reuse mode differs from the prepared scope');
        }
        if (extend) planned.reuseMode = 'extend';
        let files = await opened(workspace, run, selected);
        const allowed = (input.allowReopenFromChangelists ?? []).map(positive);
        assertSelectedFilesReady(files);
        await assertReopenAllowed(run, files, receipt.changelist, allowed, binding.previousBaseline);
        if (planned.prepareSelection && JSON.stringify(planned.prepareSelection.paths) !== JSON.stringify(selected)) {
          throw new Error('Prepared file membership changed');
        }
        const missing = selected.filter(name => !files.some(file => pathKey(file.path) === pathKey(name)));
        if (receipt.originalFiles && JSON.stringify(receipt.originalFiles) !== JSON.stringify(manifest(files))) {
          throw new Error('Prepared file membership or actions changed');
        }
        if (!planned.prepareSelection && missing.length) {
          const preview = await workspaceChanges(workspace, run, { paths: missing, alreadyOpened: [] });
          assertSelectedFilesReady([...preview.values()]);
          const unopened = missing.map<PrepareSelection['unopened'][number]>(name => {
            const action = preview.get(pathKey(name))?.action.replace(/^move\//u, '');
            if (action !== 'add' && action !== 'edit' && action !== 'delete') throw new Error('Selected P4 file has no pending changes');
            return { path: name, action };
          });
          planned.prepareSelection = { paths: selected, opened: manifest(files), unopened };
        }
        const selection = planned.prepareSelection;
        const verifyOriginallyOpened = () => {
          if (!selection) return;
          const originallyOpened = manifest(files.filter(file => selection.opened.some(original => original.path === file.path)));
          if (JSON.stringify(originallyOpened) !== JSON.stringify(selection.opened)) throw new Error('Prepared file membership or actions changed');
        };
        verifyOriginallyOpened();
        if (!planned.prepareSelection) receipt.originalFiles ??= manifest(files);
        if (!receipt.changelist) {
          const start = input.description.trimStart().toUpperCase();
          const jiraKey = input.jiraKey.toUpperCase();
          const hasJiraPrefix = start.startsWith('[' + jiraKey + ']') ||
            (start.startsWith(jiraKey) && !/[\w-]/u.test(start.charAt(jiraKey.length)));
          const description = hasJiraPrefix ? input.description : input.jiraKey + ' ' + input.description;
          await write('create review CL', ['change', '-i'], {
            apply: rows => { receipt.changelist = createdChange(rows); },
            stdin: changeForm(receipt.identity, description),
          });
        }
        const changelist = receipt.changelist!;
        if (selection && !receipt.originalFiles) {
          await enrollUnopenedFiles(workspace, run, planned, write, reconcile, selection);
          files = await opened(workspace, run, selected);
          verifyOriginallyOpened();
          const openedPaths = new Set(files.map(file => pathKey(file.path)));
          if (files.length !== selected.length || selected.some(name => !openedPaths.has(pathKey(name)))) {
            throw new Error('Selected files could not be opened in this client');
          }
          assertSelectedFilesReady(files);
          receipt.originalFiles = manifest(files);
          await save();
        }
        const plan = receipt.originalFiles!;
        const planPaths = new Set(plan.map(file => file.path));
        let preparedFiles: WorkspaceChange[] = [];
        const allMoved = async () => {
          preparedFiles = await opened(workspace, run, extend ? selected : undefined, changelist);
          if (preparedFiles.some(file => !planPaths.has(file.path))) throw new Error('Unexpected files in the review changelist');
          if (JSON.stringify(manifest(preparedFiles)) !== JSON.stringify(plan)) return false;
          assertSelectedFilesReady(preparedFiles);
          return true;
        };
        await reconcile('reopen review files', allMoved);
        if (receipt.pending) throw new Error('Unresolved P4 command: ' + receipt.pending.step);
        if (!await allMoved()) {
          if (receipt.last?.step === 'reopen review files' && receipt.last.outcome !== 'rejected') throw new Error('Prepared changelist changed');
          const latest = await opened(workspace, run, selected);
          if (JSON.stringify(manifest(latest)) !== JSON.stringify(plan)) throw new Error('Prepared file membership or actions changed');
          assertSelectedFilesReady(latest);
          await assertReopenAllowed(run, latest, changelist, allowed, binding.previousBaseline);
          const toReopen = latest.filter(file => file.changelist !== changelist);
          if (!toReopen.length) throw new Error('Unexpected files in the review changelist');
          await write('reopen review files', ['reopen', '-c', String(changelist)], { argLines: toReopen.map(file => file.depotFile) });
          if (!await allMoved()) throw new Error('Incomplete reopen in changelist ' + changelist);
        }
        const preparedPaths = preparedFiles.map(file => file.path);
        const hadBaseline = !!receipt.baseline;
        if (replacing && !extend) {
          planned.preparedDigests = await workspaceDigests(workspace, preparedPaths);
          planned.replaceShelfPending = true;
          delete receipt.shelf;
          delete receipt.postShelveRevert;
          await save();
        }
        if (!receipt.baseline) {
          if (binding.previousBaseline && !extend) {
            const { changelist: _previous, ...baseline } = binding.previousBaseline;
            receipt.baseline = baseline;
            planned.preparedDigests = await workspaceDigests(workspace, preparedPaths);
          } else {
            const inventory = await reviewInventory(workspace, run, preparedFiles);
            const text: Record<string, string | null> = Object.create(null);
            for (const file of preparedFiles) {
              if (file.isBinary) continue;
              try { text[file.path] = await readP4Text(workspace, file.path, inventory.fileDigests[file.path], 'raw'); }
              catch (error) { if (!(error instanceof P4DiffUnavailable)) throw error; }
            }
            receipt.baseline = { ...inventory, text, authorizedPaths: selected };
            planned.preparedDigests = Object.fromEntries(preparedPaths.map(name => [name, inventory.fileDigests[name]]));
          }
          await save();
        }
        const { raw, review: fileDigests } = await workspaceReviewDigests(workspace, preparedFiles);
        if (planned.preparedDigests && detectDigestDrift(planned.preparedDigests, raw).length) {
          throw new Error('Changelist files differ from the prepared workspace');
        }
        if (jiraKeyChanged && hadBaseline && !replacing) await save();
        return { changelist, fileDigests };
      });
    },
    async shelveForReview(input: ShelfRequest): Promise<ShelfResult> {
      try {
        return await review(input, async ({ workspace, run, receipt, binding, signal, verifyWrite, write, reconcile, save, writableRoots }) => {
          const changelist = positive(input.changelist);
          if (receipt.changelist !== changelist || !receipt.originalFiles || !receipt.baseline || receipt.finished) throw new Error('Changelist is not bound to this review');
          const planned = receipt as PrepareReceipt;
          const mode = planned.reuseMode ?? 'exact';
          if (input.reuseMode !== undefined && input.reuseMode !== mode) throw new Error('Shelf mode differs from the prepared scope');
          const extend = mode === 'extend';
          const selectedPaths = extend ? receipt.originalFiles.map(file => file.path) : undefined;
          const openedFiles = await opened(workspace, run, selectedPaths, changelist);
          assertSelectedFilesReady(openedFiles);
          const files = manifest(openedFiles);
          if (JSON.stringify(files) !== JSON.stringify(receipt.originalFiles)) throw new Error('Prepared changelist changed');
          const digestFormat = receipt.shelf?.digestFormat ?? P4_REVIEW_DIGEST_FORMAT;
          const { raw, review: digests } = await workspaceReviewDigests(workspace, files, digestFormat);
          const { preparedDigests } = planned;
          const ensureSwarm = input.ensureSwarmReview ?? (input.existingReviewId !== undefined || input.reviewDescription !== undefined || input.swarmReviewers !== undefined);
          const authorizedReviewId = input.existingReviewId ?? binding.authorizedSwarmReviewId;
          const previous = planned.swarmPublication;
          if (ensureSwarm) {
            validateSwarmReviewers(input.swarmReviewers);
            if (authorizedReviewId && (previous && previous.reviewId !== authorizedReviewId ||
                binding.authorizedSwarmReviewId && binding.authorizedSwarmReviewId !== authorizedReviewId)) {
              throw new Error('Swarm review ID differs from the host receipt');
            }
          }
          if (planned.replaceShelfPending && !input.replaceShelf) throw new Error('The next review round requires replacing its existing shelf');
          if (input.ensureSwarmReview === true && !preparedDigests) throw new Error('Prepared workspace digests are required to publish a Swarm review');
          if (preparedDigests && detectDigestDrift(preparedDigests, raw).length) throw new Error('Changelist files differ from the prepared workspace');
          if (input.checkedDigests && detectDigestDrift(input.checkedDigests, raw).length)
            throw new P4CliDiagnostic('Changelist files differ from the checked workspace', undefined, 'P4_WORKSPACE_DRIFT');
          const { diffStats, skippedDiffs } = await diffAgainstHave(workspace, run, openedFiles, digests, true, digestFormat);
          if (files.some(f => (digests[f.path] === null) !== f.action.endsWith('delete'))) throw new Error('File presence does not match its P4 action');
          if (!receipt.shelf) {
            const existingReviewId = authorizedReviewId ?? previous?.reviewId;
            if (extend && ensureSwarm && existingReviewId) {
              await assertSwarmReviewOpen(existingReviewId, { run, signal }, undefined, input.requireExistingReviewChangelist ? { changelist } : undefined);
            }
            const shelved = (await run(['fstat', '-Rs', '-e', String(changelist), '-T', 'depotFile'], { argLines: ['//...'] })).filter(row => row.depotFile);
            if (shelved.length && !extend && !input.replaceShelf) throw new Error('Changelist already has a shelf');
            const existingShelf = shelved.length > 0;
            if (existingShelf && !extend) {
              const allowed = new Set(files.map(file => file.depotFile));
              if (shelved.some(row => !allowed.has(row.depotFile))) throw new Error('Existing shelf contains files outside the review scope');
              const latest = await opened(workspace, run, undefined, changelist);
              assertSelectedFilesReady(latest);
              if (JSON.stringify(files) !== JSON.stringify(manifest(latest))) throw new Error('Prepared changelist changed');
            }
            if (extend) files.forEach(file => assertDepotSpec(file.depotFile));
            const retained = extend && existingShelf ? await retainShelfFiles(workspace, run, receipt, files) : undefined;
            const shelfFiles = retained ? manifest([...retained.files, ...files]) : files;
            const shelfDigests = retained ? { ...retained.digests, ...digests } : digests;
            const revision = extend ? [mode, binding.runRevision ?? null, files.map(file => file.path)] : existingShelf ? [binding.runRevision ?? null] : [];
            const version = createHash('sha256').update(JSON.stringify([receipt.id, receipt.identity, changelist, shelfFiles, digestFormat, shelfDigests, ...revision])).digest('hex');
            receipt.shelf = { version, files: shelfFiles, digests: shelfDigests, digestFormat, runRevision: binding.runRevision };
            const wholeShelfReplacement = existingShelf && !extend;
            const args = ['shelve', ...(extend ? ['-f'] : wholeShelfReplacement ? ['-r'] : []), '-c', String(changelist), '-Af'];
            await write('create review shelf', args, {
              argLines: wholeShelfReplacement ? undefined : files.map(file => file.depotFile),
              beforeLaunch: extend || input.checkedDigests ? async () => {
                const latest = await opened(workspace, run, selectedPaths, changelist);
                assertSelectedFilesReady(latest);
                if (JSON.stringify(files) !== JSON.stringify(manifest(latest)) ||
                    detectDigestDrift(raw, await workspaceDigests(workspace, files.map(file => file.path))).length) {
                  throw new P4CliDiagnostic('Prepared files changed before shelving', undefined, 'P4_WORKSPACE_DRIFT');
                }
              } : undefined,
              onRejected: () => { delete receipt.shelf; },
            });
          }
          const shelf = receipt.shelf;
          const versions = binding.shelfVersions;
          const serverVersion = versions && await versions.readVersion({ receipt, signal });
          if (versions && (!serverVersion || (shelf.serverVersion && shelf.serverVersion !== serverVersion))) {
            throw new Error('Shelf version changed');
          }
          await describeShelf(run, receipt, shelf, workspace);
          if (versions && serverVersion !== await versions.readVersion({ receipt, signal })) throw new Error('Shelf changed during verification');
          await reconcile('create review shelf', async () => true);
          if (receipt.pending || receipt.last?.outcome === 'rejected') throw new Error('Unresolved review shelf creation');
          const expectedDigests = extend ? Object.fromEntries(files.map(file => [file.path, shelf.digests[file.path]])) : shelf.digests;
          if (detectDigestDrift(expectedDigests, shelf.digestFormat ? digests : raw).length ||
              detectDigestDrift(raw, await workspaceDigests(workspace, files.map(f => f.path))).length) {
            throw new Error('Workspace changed; allocate a fresh review CL for a new snapshot');
          }
          shelf.serverVersion = serverVersion ?? shelf.serverVersion;
          delete planned.replaceShelfPending;
          if (planned.retainedReverts) {
            const retained = planned.retainedReverts.filter(file => Object.hasOwn(shelf.digests, file.path));
            if (retained.length) receipt.postShelveRevert = { shelfRevision: shelf.version, revertedAt: Date.now(), files: retained };
            delete planned.retainedReverts;
          }
          await save();
          let publication: { reviewId: string; reviewUrl: string } | undefined;
          if (ensureSwarm) {
            if (previous?.shelfVersion === shelf.version) {
              publication = { reviewId: previous.reviewId, reviewUrl: previous.reviewUrl };
            } else {
              const [form] = input.reviewDescription === undefined ? await run(['change', '-o', String(changelist)]) : [];
              const description = input.reviewDescription ?? form?.Description ?? '';
              publication = await ensureSwarmReview({ changelist, description, existingReviewId: authorizedReviewId ?? previous?.reviewId,
                reviewers: input.swarmReviewers, updateDescription: input.updateReviewDescription }, { run, signal, beforeWrite: async () => {
                  if (!sameIdentity(receipt.identity, await identity(run))) throw new Error('P4 server, client or account changed');
                  await describeShelf(run, receipt, shelf, workspace);
                  await verifyWrite();
                } });
              planned.swarmPublication = { ...publication, shelfVersion: shelf.version };
              await save();
            }
          }
          if (shelf.digestFormat) {
            const scope = { journalDirectory: binding.journalDirectory, root: workspace.root, identity: receipt.identity, writableRoots,
              assertCurrent: () => assertCurrent({ ...options, signal }) };
            await recordP4SubmittedReview(scope, { changelist, shelfRevision: shelf.version, digestFormat: shelf.digestFormat, files: shelf.digests,
              jiraKey: planned.jiraKey ?? input.jiraKey, ...(publication ?? (previous?.shelfVersion === shelf.version ? previous : undefined)) })
              .catch(() => undefined);
          }
          return { status: 'shelved' as const, changelist, shelfRevision: shelf.version, fileDigests: shelf.digests, diffStats, ...publication,
            files: shelf.files.map(({ path, action, filetype }) => {
              const digest = shelf.digests[path];
              return { path, action: normalizeP4ReviewFileAction(action), binary: !isP4TextType(filetype),
                ...(digest == null ? {} : { digest }) };
            }),
            ...(skippedDiffs ? { skippedDiffs } : {}) };
        });
      } catch (error) { return blockedShelf(input.changelist, error); }
    },
    async revertAfterShelve(input: RevertAfterShelveRequest): Promise<MekaReviewLocalRevertReceipt> {
      const reverted = new Set<string>();
      let selected: string[] = [];
      try {
        return await review(input, async op => {
          const { workspace, run, receipt, binding, signal, writableRoots, write } = op;
          const cl = positive(input.changelist);
          const { shelf, submittedChangelist, finished } = receipt;
          const { preparedDigests, swarmPublication, reuseMode } = receipt as PrepareReceipt;
          if (receipt.changelist !== cl || !shelf || (input.shelfRevision !== undefined && input.shelfRevision !== shelf.version) ||
              !shelf.digestFormat || submittedChangelist || finished || !preparedDigests) {
            throw new Error('A verified pending P4 shelf and prepared file digests are required');
          }
          if (!swarmPublication || swarmPublication.shelfVersion !== shelf.version || !swarmPublication.reviewId) {
            throw new Error('A Swarm review for the current P4 shelf is required');
          }
          const verifyShelf = async () => {
            if (binding.shelfVersions && shelf.serverVersion !== await binding.shelfVersions.readVersion({ receipt, signal })) {
              throw new Error('Shelf version changed before local revert could be verified');
            }
            await describeShelf(run, receipt, shelf);
          };
          const extend = reuseMode === 'extend';
          const revertFiles = extend ? shelf.files.filter(file => Object.hasOwn(preparedDigests, file.path)) : shelf.files;
          selected = revertFiles.map(file => file.path);
          const selectedPaths = new Set(selected);
          await verifyShelf();
          const invalidateIndex = () => invalidateP4SubmittedReview({ journalDirectory: binding.journalDirectory, root: workspace.root,
            identity: receipt.identity, writableRoots, assertCurrent: () => assertCurrent({ ...options, signal }) }, { changelist: cl }).catch(() => undefined);
          await finishPostShelveRevert(op);
          if (receipt.pending) throw new Error('An earlier P4 command has an unresolved outcome');
          const record = receipt.postShelveRevert ??= { shelfRevision: shelf.version, revertedAt: Date.now(), files: [] };
          if (record.shelfRevision !== shelf.version) throw new Error('The local revert receipt belongs to a different shelf');
          for (const file of record.files) if (selectedPaths.has(file.path)) reverted.add(file.path);
          if (reverted.size && !extend) await invalidateIndex();
          const readLive = async (files: ReviewFile[]) =>
            new Map((await opened(workspace, run, files.map(file => file.path), cl)).map(file => [file.path, file]));
          const verifyUnit = async (live: Awaited<ReturnType<typeof readLive>>, unit: ReviewFile[], proofs?: PostShelveRevertFile[]) => {
            const checked = await Promise.all(unit.map(async (file, index) => {
              const current = live.get(file.path);
              if (!current || current.conflict || current.lockedBy || current.action !== file.action || current.filetype !== file.filetype ||
                  current.depotFile !== file.depotFile || current.movedFile !== file.movedFile || !Object.hasOwn(preparedDigests, file.path)) return null;
              const digest = await workspace.digest(file.path).catch(() => undefined);
              const have = Number(current.haveRev ?? 0);
              if (digest === undefined || digest !== preparedDigests[file.path] || (digest === null) !== file.action.endsWith('delete') ||
                  !Number.isSafeInteger(have) || have < 0 || (proofs && have !== proofs[index].have) ||
                  (!have && !['add', 'move/add', 'branch', 'integrate', 'import'].includes(file.action))) return null;
              return { path: file.path, beforeDigest: digest, have };
            }));
            return checked.every(value => value !== null) ? checked : null;
          };
          const units = revertUnits(revertFiles).filter(unit => unit.every(file => !reverted.has(file.path)));
          const batchSize = 16;
          for (let offset = 0; offset < units.length; offset += batchSize) {
            signal.throwIfAborted();
            const batch = units.slice(offset, offset + batchSize);
            const live = await readLive(batch.flat());
            const eligible = await mapWithConcurrency(batch, 8, async unit => {
              const checked = await verifyUnit(live, unit);
              return checked ? checked.map((proof, index) => ({ file: unit[index], proof })) : [];
            });
            const checked = eligible.flat();
            if (!checked.length) continue;
            const files = checked.map(({ file }) => file);
            files.forEach(file => assertDepotSpec(file.depotFile));
            const proofs = await mapWithConcurrency(checked, 8, async ({ file, proof }): Promise<PostShelveRevertFile> => ({ ...proof,
              baselineDigest: proof.have ? await depotDigest(run, file.depotFile + '#' + proof.have) : null,
            }));
            record.inFlight = proofs;
            let drifted = false;
            try {
              await write(revertUnitStep, ['revert', '-w', '-c', String(cl)], {
                argLines: files.map(file => file.depotFile),
                beforeLaunch: async () => {
                  if (await verifyUnit(await readLive(files), files, proofs)) return;
                  drifted = true;
                  throw new Error('P4 checkout or local bytes changed before revert');
                },
                onRejected: () => { delete record.inFlight; },
              });
            } catch (error) {
              if (drifted && !receipt.pending) continue;
              throw error;
            }
            await finishPostShelveRevert(op);
            const firstRevert = reverted.size === 0;
            for (const file of files) reverted.add(file.path);
            if (firstRevert && !extend) await invalidateIndex();
          }
          await verifyShelf();
          const skippedFiles = selected.filter(file => !reverted.has(file));
          return { status: skippedFiles.length ? reverted.size ? 'partial' : 'skipped' : 'reverted', revertedCount: reverted.size,
            ...(skippedFiles.length ? { skippedFiles } : {}) };
        });
      } catch (error) {
        const skippedFiles = selected.filter(file => !reverted.has(file));
        return { status: reverted.size ? 'partial' : 'failed', revertedCount: reverted.size, ...(skippedFiles.length ? { skippedFiles } : {}),
          error: reason(error) };
      }
    },
    async cleanupAfterSubmit(input: CleanupRequest): Promise<CleanupResult> {
      try {
        return await review(input, async op => {
          const result = await cleanup(input, op);
          if (result.status === 'completed') {
            await invalidateP4SubmittedReview({ journalDirectory: op.binding.journalDirectory, root: op.workspace.root,
              identity: op.receipt.identity, writableRoots: op.writableRoots, assertCurrent: () => assertCurrent({ ...options, signal: op.signal }) },
            { changelist: input.changelist }).catch(() => undefined);
          }
          return result;
        });
      }
      catch (error) {
        return { status: 'blocked', submittedChangelist: options.review?.submitted?.changelist, preservedFiles: [],
          blocker: [{ file: Object.keys(input.expectedDigests)[0] ?? '', reason: reason(error) }] };
      }
    },
  };
}
export type P4AtomicRunner = ReturnType<typeof createP4AtomicRunner>;
export const { inspectWorkspace, prepareCl, shelveForReview, cleanupAfterSubmit } = createP4AtomicRunner();
