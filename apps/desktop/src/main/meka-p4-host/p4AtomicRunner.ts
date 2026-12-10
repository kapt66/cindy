import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { binaryFile, detectDigestDrift, exclusiveType, relativeFile, type FileDigests, type GuardFile } from './p4Guards.js';
import { bindWorkspace, containsPath, sameObject, workspaceDigests, type WorkspaceFiles } from './p4WorkspaceFiles.js';
import { snapshotWritableRoots, insideWritableRoot, withReviewJournal, type WritableRoots, type P4Identity, type ReviewFile, type ReviewReceipt, type ReviewShelf, type SaveReview } from './p4ReviewJournal.js';
import { cleanup, type CleanupRequest, type CleanupResult } from './p4Cleanup.js';
import { diffP4Files, readP4Text, type DiffStats } from './p4Diff.js';

export interface WorkspaceRequest { directory: string }
export interface InspectRequest extends WorkspaceRequest { paths?: string[]; includeDiff?: boolean; includeClient?: boolean }
export interface PrepareRequest extends WorkspaceRequest { jiraKey: string; description: string; paths: string[] }
export interface ShelfRequest extends WorkspaceRequest { changelist: number; checkedDigests?: FileDigests }
export type ShelfResult = { status: 'shelved'; changelist: number; shelfRevision: string; fileDigests: FileDigests; diffStats: DiffStats } |
  { status: 'blocked'; changelist: number; blocker: string };
export interface OpenedFile extends GuardFile { changelist: number | 'default'; movedFile?: string }
export interface P4Context { isCurrent?: () => boolean; signal?: AbortSignal; authorizedRoot?: string }
export interface P4CliProfile {
  executable: string; sha256: string;
  /** Host-approved CLI environment. Workspace configuration, aliases and external helpers stay disabled. */
  env: NodeJS.ProcessEnv;
  writableRoots: readonly string[];
}
export interface P4ReviewBinding {
  /** Host-scoped ID. Allocate a fresh binding and CL for each reviewed snapshot. */
  id: string; journalDirectory: string;
  /** Only install an adapter which checks ownership, emptiness and the exact server token in one transaction. */
  shelfVersions?: {
    readVersion(input: { receipt: Readonly<ReviewReceipt>; signal: AbortSignal }): Promise<string>;
    disposeAtomically(input: { receipt: Readonly<ReviewReceipt>; expectedServerVersion: string; signal: AbortSignal }): Promise<void>;
  };
  /** Verified PSB receipt, attached by the host. */
  submitted?: { changelist: number; shelfRevision: string };
  runRevision?: number;
  previousBaseline?: NonNullable<ReviewReceipt['baseline']>;
}
export interface P4RunnerOptions extends P4Context {
  execP4?: ExecP4; cli?: P4CliProfile; review?: P4ReviewBinding;
  workspace?: WorkspaceFiles; revalidate?: () => Promise<void>; revalidateWrite?: () => Promise<void>;
}
export type P4Record = Record<string, string>;
export type ExecP4 = (args: string[], options: P4Context & { directory: string; stdin?: string }) => Promise<P4Record[]>;
export type Run = (args: string[], stdin?: string) => Promise<P4Record[]>;
/** An injected transport may use this only when it has proof no part of the command took effect. */
export class P4WriteRejected extends Error {}

function assertCurrent(ctx: P4Context) {
  ctx.signal?.throwIfAborted();
  if (ctx.isCurrent && !ctx.isCurrent()) throw new Error('P4 authorization expired');
}
export function spec(file: string) { return file.replaceAll('%', '%25').replaceAll('@', '%40').replaceAll('#', '%23'); }
export function positive(value: unknown): number {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) throw new Error('Invalid changelist or revision');
  return Number(value);
}
export function uniquePaths(paths: string[]) {
  const names = paths.map(relativeFile);
  if (!names.length || new Set(names).size !== names.length) throw new Error('Expected distinct workspace files');
  return names;
}
export async function trustedExecutable(profile: P4CliProfile, writableRoot: string) {
  const { exe } = await verifyExecutable(profile, await snapshotWritableRoots([writableRoot, ...profile.writableRoots]));
  return exe;
}

async function verifyExecutable(profile: P4CliProfile, writableRoots: WritableRoots) {
  if (!path.isAbsolute(profile.executable)) throw new Error('Host P4 executable must be an absolute path');
  const exe = await realpath(profile.executable);
  if (insideWritableRoot(exe, writableRoots)) throw new Error('P4 executable inside writable workspace');
  const workspace = await bindWorkspace(path.dirname(exe));
  const before = await lstat(exe, { bigint: true });
  if (before.nlink !== 1n || await workspace.digest(path.basename(exe)) !== profile.sha256) throw new Error('P4 executable identity mismatch');
  await access(exe, constants.X_OK);
  const checkIdentity = async () => {
    const actual = await lstat(exe, { bigint: true });
    if (!sameObject(before, actual) || before.mtimeNs !== actual.mtimeNs || before.ctimeNs !== actual.ctimeNs) {
      throw new Error('P4 executable changed');
    }
  };
  await checkIdentity();
  return { exe, checkIdentity };
}
function rejectBeforeLaunch(error: unknown) {
  return new P4WriteRejected(reason(error), { cause: error });
}

function cli(profile: P4CliProfile, writableRoots: WritableRoots) {
  return async (args: string[], options: Parameters<ExecP4>[1], beginWrite?: () => Promise<void>) => {
    const { directory, stdin, signal } = options;
    const { exe, checkIdentity } = await verifyExecutable(profile, writableRoots).catch(error => { throw rejectBeforeLaunch(error); });
    const env = Object.fromEntries(Object.entries(profile.env).filter(([name]) => !/^P4(?:CONFIG|ALIASES|ALTSYNC|EDITOR|LOGINSSO|EXTENSIONS)$/i.test(name)));
    Object.assign(env, { P4CONFIG: '.meka-host-' + randomUUID(), P4ALIASES: os.devNull, P4ENVIRO: os.devNull,
      P4ALTSYNC: os.devNull, P4LOGINSSO: os.devNull, P4EDITOR: os.devNull });
    const argv = ['--no-script', '-L', 'en', '-d', directory, ...(stdin === undefined ? ['-ztag', '-Mj'] : []), ...args];
    if (beginWrite) {
      await beginWrite();
      await checkIdentity().catch(error => { throw rejectBeforeLaunch(error); });
    }
    return new Promise<P4Record[]>((resolve, reject) => {
      let child: ReturnType<typeof execFile>;
      try {
        assertCurrent(options);
        child = execFile(exe, argv, { cwd: path.dirname(exe), env, shell: false, windowsHide: true, timeout: 60_000,
          maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', signal }, (error, stdout) => {
          if (error && child.pid === undefined) {
            reject(rejectBeforeLaunch(error));
            return;
          }
          try {
            if (stdin !== undefined) {
              if (error) throw new Error('P4 change creation outcome unknown');
              return resolve([{ data: stdout.trim() }]);
            }
            const rows: P4Record[] = stdout.trim() ? stdout.trim().split(/\r?\n/).map(line =>
              Object.fromEntries(Object.entries(JSON.parse(line)).map(([k, v]) => [k, String(v)]))) : [];
            const empty = (r: P4Record) => ['fstat', 'opened', 'files', 'changes', 'reconcile'].includes(args[0]) && Number(r.generic) === 17;
            if (rows.some(r => Number(r.severity) >= 2 && !empty(r)) ||
              (error && (error.killed || error.signal || !rows.length || !rows.every(empty)))) throw new Error('P4 ' + args[0] + ' failed');
            resolve(rows.filter(r => !empty(r)));
          } catch (cause) { reject(cause); }
        });
      } catch (error) {
        reject(rejectBeforeLaunch(error));
        return;
      }
      child.stdin?.on('error', () => { child.kill(); });
      child.stdin?.end(stdin);
    });
  };
}

function localName(root: string, full: string) {
  if (!containsPath(root, full) || !path.isAbsolute(full)) throw new Error('P4 file outside authorized workspace');
  return relativeFile(path.relative(root, full));
}
export async function opened(workspace: WorkspaceFiles, run: Run, paths?: string[], cl?: number) {
  const specs = paths ? await Promise.all(uniquePaths(paths).map(async p => spec(await workspace.pathFor(p)))) :
    [cl ? '//...' : path.join(spec(workspace.root), '...')];
  const records = await run(['fstat', '-Ro', ...(cl ? ['-e', String(cl)] : []), ...specs]);
  const files: (OpenedFile & ReviewFile & { haveRev?: string })[] = [];
  for (const row of records.filter(r => r.depotFile)) {
    if (!row.action || !row.type || !row.clientFile) throw new Error('Incomplete P4 mapping');
    const name = localName(workspace.root, row.clientFile);
    await workspace.pathFor(name);
    const changelist = row.change === 'default' || row.change === '0' ? 'default' : positive(row.change);
    if (cl && changelist !== cl) throw new Error('Unexpected changelist membership');
    files.push({ path: name, action: row.action, changelist, filetype: row.type, isBinary: binaryFile(name, row.type),
      isExclusiveLock: exclusiveType(row.type), depotFile: row.depotFile, movedFile: row.movedFile, haveRev: row.haveRev });
  }
  return files;
}
function manifest(files: ReviewFile[]): ReviewFile[] {
  return files.map(({ path, action, filetype, depotFile, movedFile }) => ({ path, action, filetype, depotFile, movedFile }))
    .sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1);
}
export async function identity(run: Run): Promise<P4Identity> {
  const [info] = await run(['info']);
  const server = info?.serverAddress && [info.serverID ?? '', info.serverAddress].join('|');
  if (!server || !info.clientName || !info.userName) throw new Error('Missing P4 server, client or account identity');
  return { server, client: info.clientName, owner: info.userName };
}
function sameIdentity(a: P4Identity, b: P4Identity) {
  return a.server === b.server && a.client === b.client && a.owner === b.owner;
}
async function clientChanges(run: Run, root: string) {
  const [info] = await run(['info']);
  if (!info?.clientName || !info.userName) throw new Error('Missing P4 client identity');
  const scope = info.clientRoot === root ? [] : [path.join(spec(root), '...')];
  const rows = await run(['changes', '-l', '-s', 'pending', '-c', info.clientName, '-u', info.userName, ...scope]);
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
    await run(['print', '-q', '-o', path.join(scratch, 'content'), depotSpec]);
    return await read(workspace);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
export async function depotDigest(run: Run, depotSpec: string) {
  const value = await withDepotFile(run, depotSpec, workspace => workspace.digest('content'));
  if (value === null) throw new Error('Unable to verify depot bytes');
  return value;
}
function diffAgainstHave(workspace: WorkspaceFiles, run: Run, files: Awaited<ReturnType<typeof opened>>, digests: FileDigests) {
  const byDepot = new Map(files.map(f => [f.depotFile, f]));
  return diffP4Files(workspace, files, digests, async file =>
    file.action === 'add' || file.action === 'move/add' ? null :
      withDepotFile(run, file.depotFile + '#' + positive(byDepot.get(file.depotFile)?.haveRev), async scratch => {
        const value = await readP4Text(scratch, 'content');
        if (value === null) throw new Error('P4 base revision unavailable: ' + file.path);
        return value;
      }));
}
async function reviewInventory(workspace: WorkspaceFiles, run: Run, previous: (OpenedFile & ReviewFile)[] = []) {
  const files = new Map((await opened(workspace, run)).map(f => [f.path, f]));
  const scope = path.join(spec(workspace.root), '...');
  const rows = await run(['reconcile', '-n', '-l', '-e', '-a', '-d', '-I', scope]);
  for (const row of rows.filter(r => r.action)) {
    const rawPath = row.clientFile ?? row.path;
    if (!rawPath) throw new Error('Incomplete P4 reconcile mapping');
    const name = localName(workspace.root, rawPath);
    if (files.has(name) && !row.action.endsWith('delete')) continue;
    const [state] = await run(['fstat', spec(await workspace.pathFor(name))]);
    const filetype = row.type ?? state?.type ?? state?.headType ?? 'text';
    files.set(name, { path: name, depotFile: row.depotFile ?? state?.depotFile ?? '',
      action: row.action, filetype, changelist: files.get(name)?.changelist ?? 'default',
      isBinary: binaryFile(name, filetype), isExclusiveLock: exclusiveType(filetype) });
  }
  for (const file of previous) if (!files.has(file.path)) files.set(file.path, file);
  const fileDigests = await workspaceDigests(workspace, [...files.keys()]);
  return { files: [...files.values()].map(file => ({
    ...file, action: fileDigests[file.path] === null && !file.action.endsWith('delete') ? 'delete' : file.action,
  })), fileDigests };
}
export async function describeShelf(run: Run, receipt: ReviewReceipt, expected: ReviewShelf) {
  const cl = receipt.changelist!;
  const [row] = await run(['describe', '-S', '-s', String(cl)]);
  if (row?.change !== String(cl) || row.user !== receipt.identity.owner || row.client !== receipt.identity.client ||
      row.status !== 'pending' || row.stream) throw new Error('Shelf ownership cannot be verified');
  const indices = Object.keys(row).flatMap(key => /^depotFile(\d+)$/.exec(key)?.[1] ?? []);
  if (indices.length !== expected.files.length) throw new Error('Shelf membership mismatch');
  for (const file of expected.files) {
    const index = indices.find(i => row['depotFile' + i] === file.depotFile);
    if (index === undefined || row['action' + index] !== file.action || row['type' + index] !== file.filetype) {
      throw new Error('Shelf metadata changed: ' + file.path);
    }
    const actual = file.action.endsWith('delete') ? null : await depotDigest(run, file.depotFile + '@=' + cl);
    if (actual !== expected.digests[file.path]) throw new Error('Shelf bytes differ: ' + file.path);
  }
}
export interface ReviewOperation {
  workspace: WorkspaceFiles; run: Run; receipt: ReviewReceipt; save: SaveReview; backupRoot: string; binding: P4ReviewBinding;
  signal: AbortSignal;
  writableRoots: WritableRoots;
  write(step: string, args: string[], options?: {
    apply?(output: P4Record[]): void; stdin?: string; atomic?(): Promise<void>; onRejected?(): void;
  }): Promise<void>;
  reconcile(step: string, verify: () => Promise<boolean>): Promise<void>;
}
function blockedShelf(changelist: number, error: unknown): ShelfResult {
  return { status: 'blocked', changelist, blocker: reason(error) };
}
export function reason(e: unknown) {
  if (!(e instanceof Error)) return 'P4 operation failed';
  return 'code' in e ? 'P4 filesystem or process operation failed' : e.message;
}
let mutationBusy = false;
export function createP4AtomicRunner(options: P4RunnerOptions = {}) {
  type CheckedRun = (args: string[], stdin?: string, beginWrite?: () => Promise<void>) => Promise<P4Record[]>;

  async function operation<T>(input: WorkspaceRequest,
    work: (workspace: WorkspaceFiles, run: CheckedRun, writableRoots: WritableRoots, verifyWrite: () => Promise<void>) => Promise<T>,
    signal = options.signal) {
    const workspace = options.workspace ?? await bindWorkspace(input.directory, options.authorizedRoot);
    if (options.workspace && (workspace.root !== input.directory ||
      (options.authorizedRoot && !containsPath(options.authorizedRoot, workspace.root)))) throw new Error('P4 workspace binding mismatch');
    await workspace.assertRoot();
    const context = { ...options, signal };
    assertCurrent(context);
    const writableRoots = await snapshotWritableRoots([options.authorizedRoot ?? workspace.root, ...(options.cli?.writableRoots ?? [])]);
    const native = options.cli && cli(options.cli, writableRoots);
    const transport = options.execP4;
    if (!transport && !native) throw new Error('Host P4 CLI profile is required');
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
    const run: CheckedRun = async (args, stdin, beginWrite) => {
      await verify(!!beginWrite);
      const context = { directory: workspace.root, authorizedRoot: options.authorizedRoot, isCurrent: options.isCurrent, signal, stdin };
      if (!transport) return native!(args, context, beginWrite);
      await beginWrite?.();
      try { assertCurrent(context); }
      catch (error) { throw beginWrite ? rejectBeforeLaunch(error) : error; }
      return transport(args, context);
    };
    const result = await work(workspace, run, writableRoots, () => verify(true));
    assertCurrent(context);
    await workspace.assertRoot();
    return result;
  }

  async function review<T>(input: WorkspaceRequest, work: (op: ReviewOperation) => Promise<T>) {
    const binding = options.review;
    if (!binding?.id) throw new Error('Host P4 review binding is required');
    if (mutationBusy) throw new Error('P4 workspace operation in progress');
    mutationBusy = true;
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const timer = options.isCurrent && setInterval(() => {
      try { assertCurrent(options); } catch (error) { controller.abort(error); }
    }, 50);
    try {
      return await operation(input, async (workspace, rawRun, writableRoots, verifyWrite) => {
        const who = await identity(rawRun);
        return withReviewJournal(binding.journalDirectory, binding.id, writableRoots, async (existing, checkpoint, backupRoot) => {
          if (existing && (existing.root !== workspace.root || !sameIdentity(existing.identity, who))) {
            throw new Error('Review server, client, account or workspace changed');
          }
          const receipt: ReviewReceipt = existing ?? { version: 1, id: binding.id, root: workspace.root, identity: who };
          const save = () => checkpoint(receipt);
          const write: ReviewOperation['write'] = async (step, args, { apply, stdin, atomic, onRejected } = {}) => {
            if (receipt.pending) throw new Error('Unresolved P4 command: ' + receipt.pending.step);
            if (!sameIdentity(who, await identity(rawRun))) throw new Error('P4 server, client or account changed');
            if (receipt.changelist && !receipt.finished) {
              const [form] = await rawRun(['change', '-o', String(receipt.changelist)]);
              if (form?.Change !== String(receipt.changelist) || form.Client !== who.client || form.User !== who.owner || form.Status !== 'pending') {
                throw new Error('Original review changelist ownership changed');
              }
            }
            const intent = { step, args };
            const beginWrite = async () => {
              receipt.pending = intent;
              await save().catch(error => { throw rejectBeforeLaunch(error); });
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
                output = await rawRun(args, stdin, beginWrite);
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
            apply?.(output);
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
          return work({ workspace, run: rawRun, receipt, save, backupRoot, writableRoots, binding, signal, write, reconcile });
        });
      }, signal);
    } finally {
      if (timer) clearInterval(timer);
      mutationBusy = false;
    }
  }

  return {
    readReviewBaseline(input: WorkspaceRequest) {
      return review(input, async ({ receipt }) =>
        receipt.baseline && receipt.changelist ? { ...receipt.baseline, changelist: receipt.changelist } : null);
    },
    readReviewShelf(input: WorkspaceRequest) {
      return review(input, async ({ receipt }) => receipt.shelf ?? null);
    },
    readReviewGeneration(input: WorkspaceRequest) {
      return review(input, async ({ receipt }) => ({
        changelist: receipt.changelist, pending: !!receipt.pending, shelf: receipt.shelf, baseline: receipt.baseline,
      }));
    },
    captureReviewChanges(input: WorkspaceRequest, baseline: NonNullable<ReviewReceipt['baseline']>, changelists: number[] = []) {
      return operation(input, async (workspace, run) => {
        const inventory = await reviewInventory(workspace, run, baseline.files);
        // Keep hashes for the whole inventory. Persist text only for explicitly selected files.
        const changed = inventory.files.filter(file =>
          inventory.fileDigests[file.path] !== baseline.fileDigests[file.path] &&
          (Object.hasOwn(baseline.text, file.path) || !Object.hasOwn(baseline.fileDigests, file.path)));
        const patch = await diffP4Files(workspace, changed, inventory.fileDigests, async file => {
          if (!Object.hasOwn(baseline.fileDigests, file.path)) return null;
          return baseline.text[file.path];
        });
        return { ...inventory, diffText: patch.diffText,
          selectedFiles: inventory.files.filter(file => file.changelist !== 'default' && changelists.includes(file.changelist)) };
      });
    },
    inspectWorkspace(input: InspectRequest) {
      return operation(input, async (workspace, run) => {
        const files = await opened(workspace, run, input.paths);
        const selected = input.paths?.map(relativeFile) ?? files.map(f => f.path);
        const fileDigests = await workspaceDigests(workspace, selected);
        const changes: Partial<Awaited<ReturnType<typeof diffAgainstHave>>> =
          input.includeDiff ? await diffAgainstHave(workspace, run, files, fileDigests) : {};
        const { p4Client, pendingChangelists } = await clientChanges(run, workspace.root);
        return { opened: files.map(({ depotFile: _, haveRev: _base, ...f }) => f),
          pendingChangelists, fileDigests, ...changes, ...(input.includeClient ? { p4Client } : {}) };
      });
    },
    readFileDiff(input: WorkspaceRequest & { filePath: string }) {
      return operation(input, async (workspace, run) => {
        const name = relativeFile(input.filePath);
        const files = await opened(workspace, run, [name]);
        if (files.length !== 1 || files[0].path !== name) throw new Error('P4 file is no longer open');
        if (files[0].isBinary) return { diff: '', binary: true };
        const digests = await workspaceDigests(workspace, [name]);
        try {
          const { diffText } = await diffAgainstHave(workspace, run, files, digests);
          return { diff: diffText };
        } catch (error) {
          if (error instanceof Error) {
            if (error.message.startsWith('Text file contains binary data:') ||
                ('code' in error && error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA')) {
              return { diff: '', binary: true };
            }
            if (error.message.startsWith('Text file exceeds the P4 diff budget:') || error.message === 'P4 diff budget exceeded') {
              return { diff: '', truncated: true };
            }
          }
          throw error;
        }
      });
    },
    prepareCl(input: PrepareRequest) {
      return review(input, async ({ workspace, run, receipt, binding, write, reconcile, save }) => {
        if (!/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(input.jiraKey)) throw new Error('Invalid Jira key');
        if (receipt.shelf || receipt.finished) throw new Error('Allocate a fresh review binding for a new shelf');
        const selected = uniquePaths(input.paths);
        const files = await opened(workspace, run, selected);
        if (files.length !== selected.length || selected.some(p => !files.some(f => f.path === p))) throw new Error('Selected files must be open in this client');
        const plan = manifest(files);
        if (receipt.originalFiles && JSON.stringify(receipt.originalFiles) !== JSON.stringify(plan)) throw new Error('Prepared file membership or actions changed');
        receipt.originalFiles ??= plan;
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
        const allMoved = async () => JSON.stringify(manifest(await opened(workspace, run, undefined, changelist))) === JSON.stringify(plan);
        await reconcile('reopen review files', allMoved);
        if (receipt.pending) throw new Error('Unresolved P4 command: ' + receipt.pending.step);
        if (!await allMoved()) {
          if (receipt.last?.step === 'reopen review files' && receipt.last.outcome !== 'rejected') throw new Error('Prepared changelist changed');
          await write('reopen review files', ['reopen', '-c', String(changelist), ...files.map(f => f.depotFile)]);
          if (!await allMoved()) throw new Error('Incomplete reopen in changelist ' + changelist);
        }
        if (!receipt.baseline) {
          if (binding.previousBaseline) {
            receipt.baseline = binding.previousBaseline;
            await save();
            return { changelist, fileDigests: await workspaceDigests(workspace, selected) };
          }
          const inventory = await reviewInventory(workspace, run);
          const text: Record<string, string | null> = Object.create(null);
          for (const file of files) {
            if (!file.isBinary) text[file.path] = await readP4Text(workspace, file.path, inventory.fileDigests[file.path]);
          }
          receipt.baseline = { ...inventory, text, authorizedPaths: selected };
          await save();
        }
        return { changelist, fileDigests: await workspaceDigests(workspace, selected) };
      });
    },
    async shelveForReview(input: ShelfRequest): Promise<ShelfResult> {
      try {
        return await review(input, async ({ workspace, run, receipt, binding, signal, write, reconcile, save }) => {
          const changelist = positive(input.changelist);
          if (receipt.changelist !== changelist || !receipt.originalFiles || receipt.finished) throw new Error('Changelist is not bound to this review');
          const openedFiles = await opened(workspace, run, undefined, changelist);
          const files = manifest(openedFiles);
          if (JSON.stringify(files) !== JSON.stringify(receipt.originalFiles)) throw new Error('Prepared changelist changed');
          const digests = await workspaceDigests(workspace, files.map(f => f.path));
          if (input.checkedDigests && detectDigestDrift(input.checkedDigests, digests).length) throw new Error('Changelist files differ from the checked workspace');
          const { diffStats } = await diffAgainstHave(workspace, run, openedFiles, digests);
          if (files.some(f => (digests[f.path] === null) !== f.action.endsWith('delete'))) throw new Error('File presence does not match its P4 action');
          if (!receipt.shelf) {
            if ((await run(['fstat', '-Rs', '-e', String(changelist), '//...'])).some(r => r.depotFile)) throw new Error('Changelist already has a shelf');
            const version = createHash('sha256').update(JSON.stringify([receipt.id, receipt.identity, changelist, files, digests])).digest('hex');
            receipt.shelf = { version, files, digests, runRevision: binding.runRevision };
            // Normal shelve creation refuses to replace existing shelf files. Never use -f or -r.
            await write('create review shelf', ['shelve', '-c', String(changelist), '-Af', ...files.map(f => f.depotFile)], {
              onRejected: () => { delete receipt.shelf; },
            });
          }
          const shelf = receipt.shelf;
          const versions = binding.shelfVersions;
          const serverVersion = versions && await versions.readVersion({ receipt, signal });
          if (versions && (!serverVersion || (shelf.serverVersion && shelf.serverVersion !== serverVersion))) {
            throw new Error('Shelf version changed');
          }
          await describeShelf(run, receipt, shelf);
          if (versions && serverVersion !== await versions.readVersion({ receipt, signal })) throw new Error('Shelf changed during verification');
          await reconcile('create review shelf', async () => true);
          if (receipt.pending || receipt.last?.outcome === 'rejected') throw new Error('Unresolved review shelf creation');
          if (detectDigestDrift(shelf.digests, await workspaceDigests(workspace, files.map(f => f.path))).length) {
            throw new Error('Workspace changed; allocate a fresh review CL for a new snapshot');
          }
          shelf.serverVersion = serverVersion ?? shelf.serverVersion;
          await save();
          return { status: 'shelved' as const, changelist, shelfRevision: shelf.version, fileDigests: shelf.digests, diffStats };
        });
      } catch (error) { return blockedShelf(input.changelist, error); }
    },
    async cleanupAfterSubmit(input: CleanupRequest): Promise<CleanupResult> {
      try { return await review(input, op => cleanup(input, op)); }
      catch (error) {
        return { status: 'blocked', submittedChangelist: options.review?.submitted?.changelist, preservedFiles: [],
          blocker: [{ file: Object.keys(input.expectedDigests)[0] ?? '', reason: reason(error) }] };
      }
    },
  };
}
export type P4AtomicRunner = ReturnType<typeof createP4AtomicRunner>;
export const { inspectWorkspace, prepareCl, shelveForReview, cleanupAfterSubmit } = createP4AtomicRunner();
