import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readProcessStartTimes } from '../../processIdentity.js';
import { createP4AtomicRunner, P4CliDiagnostic, P4WriteRejected, spec, trustedExecutable, type ExecP4, type P4Record, type P4ReviewBinding } from '../p4AtomicRunner';
import { bindWorkspace, containsPath } from '../p4WorkspaceFiles';
import { snapshotWritableRoots, withPrivateReviewDirectory } from '../p4ReviewJournal';
import { findActiveP4SubmittedReviews } from '../p4SubmittedReviewIndex';
import { discoverP4Cli, readP4ClientEnvironment } from '../p4CliDiscovery';
import { abortAllActiveP4Processes, runP4Process, withP4WorkspaceScan } from '../p4ProcessControl';
import { parseP4Output } from '../p4OutputParser';

vi.mock('../../processIdentity.js', () => ({
  readProcessStartTimes: vi.fn(async (pids: readonly number[]) => new Map(pids.map(pid => [pid, 1_000]))),
}));
vi.mock('node:child_process', async importOriginal => {
  const childProcess = await importOriginal<typeof import('node:child_process')>();
  return { ...childProcess, execFile: vi.fn(childProcess.execFile), execFileSync: vi.fn(childProcess.execFileSync), spawn: vi.fn(childProcess.spawn) };
});
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, lstat: vi.fn(fs.lstat), open: vi.fn(fs.open) };
});

let root: string, directory: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'meka-p4-test-')));
  directory = path.join(root, 'client');
  await mkdir(directory);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
});
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function p4Child(stdout?: string | Buffer, pid = 99_999, stderr = '', exitCode = 0) {
  const child = Object.assign(new EventEmitter(), {
    pid, exitCode: null, signalCode: null,
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true),
  });
  if (stdout !== undefined) queueMicrotask(() => {
    child.stdout.end(stdout);
    child.stderr.end(stderr);
    child.emit('close', exitCode, null);
  });
  return child as unknown as ReturnType<typeof spawn> & { stdout: PassThrough; stderr: PassThrough };
}
function p4Command(argv: readonly string[] = []) {
  const list = argv.indexOf('-x');
  return argv.slice(list >= 0 ? list + 2 : argv.includes('-Mj') ? 5 : argv.includes('-ztag') ? 4 : 3);
}

it.runIf(process.platform === 'win32')('reuses case aliases and waits for closing Windows directory pins before reopening', async () => {
  const guarded = path.join(root, 'Journal');
  await mkdir(guarded);
  const first = p4Child(undefined, 99_991);
  const second = p4Child(undefined, 99_992);
  const spawnGuard = vi.mocked(spawn).mockClear().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  first.stdin!.once('finish', closing.resolve);
  try {
    const active = withPrivateReviewDirectory(guarded, [], false, async () => { entered.resolve(); await release.promise; });
    (first.stdout as PassThrough).write('READY\n');
    await entered.promise;
    await withPrivateReviewDirectory(path.join(root, 'journal'), [], false, async () => {});
    expect(spawnGuard).toHaveBeenCalledTimes(1);
    release.resolve();
    await closing.promise;
    const reopened = withPrivateReviewDirectory(guarded, [], false, async () => 'reopened');
    expect(spawnGuard).toHaveBeenCalledTimes(1);
    first.emit('close', 0, null);
    (second.stdout as PassThrough).write('READY\n');
    second.stdin!.once('finish', () => second.emit('close', 0, null));
    await active;
    await expect(reopened).resolves.toBe('reopened');
    expect(spawnGuard).toHaveBeenCalledTimes(2);
  } finally { spawnGuard.mockReset(); }
});

it.runIf(process.platform === 'win32')('terminates a Windows directory guard when graceful shutdown stalls', async () => {
  const guarded = path.join(root, 'Journal');
  await mkdir(guarded);
  const child = p4Child(undefined, 99_990);
  const spawnGuard = vi.mocked(spawn).mockReturnValueOnce(child);
  const taskkill = vi.mocked(execFile).mockClear().mockImplementationOnce((...args) => {
    expect(args[1]).toEqual(['/PID', '99990', '/T', '/F']);
    child.emit('close', 1, null);
    const callback = args.at(-1) as (error: null) => void;
    callback(null);
    return child;
  });
  const closing = Promise.withResolvers<void>();
  child.stdin!.once('finish', closing.resolve);
  vi.useFakeTimers();
  try {
    const result = withPrivateReviewDirectory(guarded, [], false, async () => 'done');
    (child.stdout as PassThrough).write('READY\n');
    await closing.promise;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(taskkill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe('done');
    expect(taskkill).toHaveBeenCalledOnce();
  } finally { spawnGuard.mockReset(); taskkill.mockReset(); vi.useRealTimers(); }
});

it('preserves raw GB18030 stdout until it reaches the P4 parser', async () => {
  const bytes = Buffer.concat([Buffer.from('... clientFile //depot/'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('.txt\n')]);
  vi.mocked(spawn).mockReturnValueOnce(p4Child(bytes));
  const result = await runP4Process('p4', [], { cwd: directory, env: {}, timeout: 1_000, maxBuffer: 1_024 });
  expect(result.stdout).toEqual(bytes);
  expect(parseP4Output(result.stdout)).toEqual([{ clientFile: '//depot/中文.txt' }]);
});
async function fixture(names = ['a.txt'], workspace = directory, reviewId = 'review-1') {
  const directory = workspace;
  const calls: string[][] = [], states = new Map<string, P4Record>(), base = new Map<string, string | Buffer>();
  const unopened = new Map<string, P4Record>();
  const changes = new Map([[7, 'Pending']]), shelves = new Map<number, P4Record[]>();
  const submitted = new Map<string, P4Record>();
  const who: P4Record = { serverAddress: 'p4.example:1666', serverID: 'p4-1', clientName: 'dev', userName: 'user' };
  let next = 30;
  for (const name of names) {
    const depotFile = '//depot/' + spec(name), clientFile = path.join(directory, name);
    await writeFile(clientFile, 'review');
    base.set(depotFile, 'review');
    states.set(depotFile, { depotFile, clientFile, haveRev: '1', action: 'edit', type: 'text', change: '7' });
    submitted.set(depotFile, { depotFile, change: '20', rev: '2', type: 'text', action: 'edit' });
  }
  const exec: ExecP4 = async (args, options): Promise<P4Record[]> => {
    calls.push(args);
    if (args.includes('--')) throw new Error('Invalid option: --.');
    const [cmd, flag] = args, last = args.at(-1)!;
    const state = [...states.values()].find(r => r.clientFile === last || r.depotFile === last || last.startsWith(r.clientFile + '#'))!;
    switch (cmd) {
      case 'info': return [{ ...who }];
      case 'tickets': return [{ data: who.serverAddress + ' (' + who.userName + ') ' + 'a'.repeat(32) }];
      case 'property': return [{ data: 'P4.Swarm.URL = https://p4swarm.xindong.com' }];
      case 'reconcile': {
        const selected = [...unopened.values()].filter(row => last.endsWith('...') || args.includes(path.join(directory, row.localFile)));
        if (flag === '-n') return selected.map(row => ({ ...row }));
        if (flag !== '-c' || args.includes('-I') || last.endsWith('...')) throw new Error('Unscoped reconcile');
        for (const row of selected) {
          const action = row.action.replace(/^move\//u, '');
          const actionFlag = action === 'add' ? '-a' : action === 'edit' ? '-e' : '-d';
          if (!args.includes(actionFlag)) throw new Error('Unexpected reconcile action');
          const clientFile = path.join(directory, row.localFile);
          const { movedFile: _pair, ...candidate } = row;
          states.set(row.depotFile, { ...states.get(row.depotFile), ...candidate, action, clientFile, change: args[2] });
          unopened.delete(row.localFile);
        }
        return [];
      }
      case 'changes': return [...changes].map(([id, desc]) => ({ change: String(id), desc }));
      case 'fstat': {
        const cl = args.includes('-e') ? args[args.indexOf('-e') + 1] : null;
        if (flag === '-Rs') return shelves.get(Number(cl)) ?? [];
        if (flag !== '-Ro') return state ? [{ ...state }] : [];
        return [...states.values()].filter(r => r.action && (!cl || r.change === cl) && (last.endsWith('...') || args.includes(spec(r.clientFile)))).map(r => ({ ...r }));
      }
      case 'change': {
        if (flag === '-o') return changes.has(Number(last)) ? [{ Change: last, User: who.userName, Client: who.clientName, Status: 'pending' }] : [];
        if (flag !== '-i') throw new Error('Unsafe change command');
        changes.set(++next, options.stdin!.split('Description:\n')[1].split('\nFiles:')[0].trim());
        return [{ data: 'Change ' + next + ' created.' }];
      }
      case 'reopen': for (const file of args.slice(3)) states.get(file)!.change = args[2]; return [];
      case 'where': return args.slice(1).map(depotFile => ({ depotFile, path: states.get(depotFile)!.clientFile }));
      case 'shelve': {
        if (!['-c', '-r', '-f'].includes(flag)) throw new Error('Unsafe shelf command');
        const cl = args[args.indexOf('-c') + 1];
        if (flag === '-f') {
          const retained = new Map((shelves.get(Number(cl)) ?? []).map(row => [row.depotFile, row]));
          for (const depot of args.slice(5)) {
            const row = states.get(depot)!;
            if (row.change !== cl) throw new Error('Unexpected additive shelf scope');
            retained.set(depot, { ...row });
            if (!row.action.endsWith('delete')) base.set(depot + '@=' + cl, await readFile(row.clientFile));
          }
          shelves.set(Number(cl), [...retained.values()]);
          return [];
        }
        if (flag === '-r' && args.length !== 5) throw new Error('Replacement cannot use filespecs');
        if (shelves.has(Number(cl)) && flag !== '-r') throw new P4WriteRejected('Shelf already exists');
        const files = flag === '-r' ? [...states.values()].filter(row => row.change === cl) : args.slice(4).map(d => states.get(d)!);
        shelves.set(Number(cl), files.map(row => ({ ...row })));
        return [];
      }
      case 'describe': {
        if (!args.includes('-S')) return last === '20' ? [{ change: last, status: 'submitted' }] : [];
        const files = shelves.get(Number(last));
        if (!files) return [];
        return [{ change: last, status: 'pending', user: who.userName, client: who.clientName,
          ...(who.clientStream ? { stream: who.clientStream } : {}),
          ...Object.fromEntries(files.flatMap((f, i) => [['depotFile' + i, f.depotFile], ['action' + i, f.action], ['type' + i, f.type],
            ...(f.movedFile ? [['movedFile' + i, f.movedFile]] : [])])) }];
      }
      case 'print': await writeFile(args[3], base.get(last) ?? base.get(last.split(/@=|#/)[0])!); return [];
      case 'files': return [submitted.get(last.split('@=')[0])!].filter(Boolean);
      case 'revert': {
        if (flag !== '-w') { delete state.change; delete state.action; return []; }
        for (const depot of args.slice(4)) {
          const file = states.get(depot)!;
          if (file.change !== args[3]) throw new Error('Unexpected revert scope');
          if (Number(file.haveRev)) await writeFile(file.clientFile, base.get(depot + '#' + file.haveRev)!);
          else await rm(file.clientFile, { force: true });
          delete file.change;
          delete file.action;
          delete file.movedFile;
        }
        return [];
      }
      case 'sync': state.haveRev = '2'; return [];
      case 'edit': state.action = 'edit'; state.change = args[args.indexOf('-c') + 1]; return [];
      default: throw new Error('Unexpected P4 command ' + cmd);
    }
  };
  const review: P4ReviewBinding = { id: reviewId, journalDirectory: path.join(root, 'journal') };
  const runner = createP4AtomicRunner({ execP4: exec, review });
  const prepare = (paths = names) => runner.prepareCl({ directory, paths, jiraKey: 'DEV-8', description: 'Line\nFiles: still description', allowReopenFromChangelists: [7] });
  async function ready() {
    const { changelist } = await prepare();
    const shelf = await runner.shelveForReview({ directory, changelist });
    if (shelf.status !== 'shelved') throw new Error(shelf.blocker);
    review.submitted = { changelist: 20, shelfRevision: shelf.shelfRevision };
    return { directory, changelist, submittedChangelist: 20, expectedDigests: shelf.fileDigests };
  }
  async function readJournal() {
    const name = (await readdir(review.journalDirectory)).find(n => n.endsWith('.json'))!;
    return JSON.parse(await readFile(path.join(review.journalDirectory, name), 'utf8'));
  }
  return { calls, states, unopened, shelves, base, changes, exec, runner, review, prepare, ready, who, readJournal };
}

async function prepareRevert(f: Awaited<ReturnType<typeof fixture>>, ensureSwarmReview = true) {
  const { changelist } = await f.prepare();
  vi.stubGlobal('fetch', vi.fn(async (_raw: string | URL, init?: RequestInit) => init?.method === 'GET'
    ? Response.json({ reviews: [] }) : Response.json({ review: { id: 35, changes: [changelist] } })));
  const shelf = await f.runner.shelveForReview({ directory, changelist, ensureSwarmReview });
  if (shelf.status !== 'shelved') throw new Error(shelf.blocker);
  return { directory, changelist, shelfRevision: shelf.shelfRevision };
}

async function setRevertActions(f: Awaited<ReturnType<typeof fixture>>, actions: Record<string, string>) {
  for (const [name, action] of Object.entries(actions)) {
    const depot = '//depot/' + spec(name);
    const row = f.states.get(depot)!;
    row.action = action;
    if (action.endsWith('add')) delete row.haveRev;
    else f.base.set(depot + '#1', 'base ' + name);
    if (action.endsWith('delete')) await rm(row.clientFile);
    if (action.startsWith('move/')) row.movedFile = action === 'move/add' ? '//depot/from.txt' : '//depot/to.txt';
  }
}

it('recovers the same verified shelf under a new journal without writes to P4 or Swarm', async () => {
  const f = await fixture();
  const publication = await prepareRevert(f);
  const runner = createP4AtomicRunner({ execP4: f.exec, review: { ...f.review, id: 'retry-review' } });
  const input = { ...publication, jiraKey: 'DEV-8', paths: ['a.txt'], reviewId: '35' };
  const fetch = vi.fn(async () => Response.json({ review: { id: 35, state: 'needsReview', pending: true,
    commits: [], changes: [publication.changelist] } }));
  vi.stubGlobal('fetch', fetch);
  f.calls.length = 0;
  await expect(runner.recoverPublishedShelf(input)).resolves.toMatchObject({ status: 'shelved', reviewId: '35',
    changelist: input.changelist, shelfRevision: input.shelfRevision });
  expect(f.calls.filter(([cmd, flag]) => cmd === 'shelve' || cmd === 'reopen' || cmd === 'revert' || cmd === 'change' && flag !== '-o')).toEqual([]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/reviews\/35\?fields=.*changes/u), expect.objectContaining({ method: 'GET' }));
  fetch.mockResolvedValueOnce(Response.json({ review: { id: 35, state: 'needsReview', pending: true, commits: [], changes: [99] } }));
  await expect(runner.recoverPublishedShelf(input)).resolves.toMatchObject({ status: 'blocked' });
  await expect(runner.recoverPublishedShelf({ ...input, paths: ['unrelated.txt'] })).resolves.toMatchObject({ status: 'blocked' });
  await writeFile(path.join(directory, 'a.txt'), 'new local changes');
  await expect(runner.recoverPublishedShelf(input)).resolves.toMatchObject({ status: 'blocked', code: 'P4_WORKSPACE_DRIFT' });
});

describe('restore review shelf', () => {
  async function setup(names = ['a.txt']) {
    const f = await fixture(names);
    await setRevertActions(f, Object.fromEntries(names.map(name => [name, 'edit'])));
    const input = await prepareRevert(f);
    await expect(f.runner.revertAfterShelve(input)).resolves.toMatchObject({ status: 'reverted' });
    f.calls.length = 0;
    const exec = vi.fn<ExecP4>(async (args, context) => {
      if (args[0] !== 'unshelve') return f.exec(args, context);
      f.calls.push(args);
      if (args.includes('-n')) return [];
      for (const entry of f.shelves.get(input.changelist)!) {
        f.states.set(entry.depotFile, { ...entry });
        await writeFile(entry.clientFile, f.base.get(entry.depotFile + '@=' + input.changelist) ?? f.base.get(entry.depotFile)!);
      }
      return [];
    });
    return { ...f, input, exec, restore: (authorizedPaths = names) => createP4AtomicRunner({ review: f.review, execP4: exec, authorizedRoot: directory })
      .unshelveReviewChangelist({ ...input, authorizedPaths }) };
  }

  it('restores to the same pending changelist, verifies opened files, clears the receipt and retains the shelf', async () => {
    const f = await setup();
    expect((await f.readJournal()).postShelveRevert).toBeDefined();
    await expect(f.restore()).resolves.toEqual({ ok: true, changelist: f.input.changelist, restoredFiles: ['a.txt'], shelvedCount: 1 });
    expect(f.calls.filter(([command]) => command === 'unshelve')).toEqual([
      ['unshelve', '-n', '-s', String(f.input.changelist), '-c', String(f.input.changelist), '-Af', '//depot/a.txt'],
      ['unshelve', '-s', String(f.input.changelist), '-c', String(f.input.changelist), '-Af', '//depot/a.txt'],
    ]);
    expect(f.calls.some(args => args.includes('-f') || args[0] === 'shelve')).toBe(false);
    expect(f.shelves.get(f.input.changelist)).toHaveLength(1);
    expect(await readFile(path.join(directory, 'a.txt'), 'utf8')).toBe('review');
    expect((await f.readJournal()).postShelveRevert).toBeUndefined();
  });

  it.each(['all', 'none', 'partial'] as const)('reconciles a lost restore acknowledgement with %s files opened', async opened => {
    const names = ['a.txt', 'b.txt'];
    const f = await setup(names);
    const original = f.exec.getMockImplementation()!;
    f.exec.mockImplementation(async (args, ctx) => {
      if (args[0] !== 'unshelve' || args.includes('-n')) return original(args, ctx);
      if (opened === 'all') await original(args, ctx);
      if (opened === 'partial') {
        const [entry] = f.shelves.get(f.input.changelist)!;
        f.states.set(entry.depotFile, { ...entry });
      }
      throw new P4CliDiagnostic('Lost acknowledgement', undefined, 'P4_TIMEOUT');
    });
    await expect(f.restore()).rejects.toMatchObject({ code: 'P4_TIMEOUT' });
    expect((await f.readJournal()).pending?.step).toBe('unshelve review changelist');
    f.exec.mockClear().mockImplementation(original);
    const result = await f.restore();
    const writes = f.exec.mock.calls.filter(([args]) => args[0] === 'unshelve' && !args.includes('-n'));
    expect(writes).toHaveLength(opened === 'none' ? 1 : 0);
    const receipt = await f.readJournal();
    if (opened === 'partial') {
      expect(result).toEqual({ ok: false, errorCode: 'MEKA_REVIEW_P4_UNSHELVE_CONFLICT', conflictPaths: ['b.txt'] });
      expect(receipt.pending).toBeDefined();
      expect(receipt.postShelveRevert).toBeDefined();
    } else {
      expect(result).toMatchObject({ ok: true, restoredFiles: names });
      expect(receipt.pending).toBeUndefined();
      expect(receipt.postShelveRevert).toBeUndefined();
    }
  });

  it.each(['P4_UNRESOLVED_CONFLICT', 'P4_FILE_LOCKED'] as const)('maps %s in preview and execution to a file conflict', async code => {
    for (const preview of [true, false]) {
      const f = await setup();
      const original = f.exec.getMockImplementation()!;
      f.exec.mockImplementation(async (args, ctx) => {
        if (args[0] === 'unshelve' && args.includes('-n') === preview) throw new P4CliDiagnostic('Restore blocked', undefined, code);
        return original(args, ctx);
      });
      await expect(f.restore()).resolves.toEqual({ ok: false, errorCode: 'MEKA_REVIEW_P4_UNSHELVE_CONFLICT', conflictPaths: ['a.txt'] });
      expect((await f.readJournal()).postShelveRevert).toBeDefined();
      if (preview) expect(f.exec.mock.calls.every(([args]) => args[0] !== 'unshelve' || args.includes('-n'))).toBe(true);
      await rm(f.review.journalDirectory, { recursive: true });
    }
  });

  it.each([['branch', 'add', true], ['integrate', 'edit', true], ['move/add', 'add', false], ['move/delete', 'delete', false]])(
    'verifies shelf action %s against opened action %s', async (shelved, opened, compatible) => {
      const f = await setup();
      const [entry] = f.shelves.get(f.input.changelist)!;
      entry.action = shelved;
      const original = f.exec.getMockImplementation()!;
      f.exec.mockImplementation(async (args, ctx) => {
        const result = await original(args, ctx);
        if (args[0] === 'unshelve' && !args.includes('-n')) f.states.get(entry.depotFile)!.action = opened;
        return result;
      });
      await expect(f.restore()).resolves.toMatchObject(compatible ? { ok: true } : { ok: false, conflictPaths: ['a.txt'] });
      expect(Boolean((await f.readJournal()).postShelveRevert)).toBe(!compatible);
    });

  it.each(['opened', 'dirty', 'preview', 'preview-exit', 'changed-after-preview', 'remapped-after-preview'] as const)('stops before writing on %s', async mode => {
    const f = await setup();
    const live = f.states.get('//depot/a.txt')!;
    if (mode === 'opened') Object.assign(live, { action: 'edit', change: '7' });
    if (mode === 'dirty') {
      await writeFile(live.clientFile, 'my edits');
      f.unopened.set('a.txt', { localFile: 'a.txt', depotFile: live.depotFile, action: 'edit' });
    }
    const original = f.exec.getMockImplementation()!;
    let previewed = false;
    f.exec.mockImplementation(async (args, ctx) => {
      if (args[0] === 'unshelve' && args.includes('-n')) {
        previewed = true;
        if (mode === 'preview') return [{ data: live.depotFile + ' - must resolve' }];
        if (mode === 'preview-exit') throw new P4CliDiagnostic('cannot clobber');
        if (mode === 'changed-after-preview') await writeFile(live.clientFile, 'my edits');
      }
      if (mode === 'remapped-after-preview' && previewed && args[0] === 'where') {
        return [{ depotFile: live.depotFile, path: path.join(root, 'outside.txt') }];
      }
      return original(args, ctx);
    });
    await expect(f.restore()).resolves.toEqual({ ok: false, errorCode: 'MEKA_REVIEW_P4_UNSHELVE_CONFLICT', conflictPaths: ['a.txt'] });
    expect(f.exec.mock.calls.some(([args]) => args[0] === 'unshelve' && !args.includes('-n'))).toBe(false);
    expect((await f.readJournal()).postShelveRevert).toBeDefined();
    expect(await readFile(live.clientFile, 'utf8')).toBe(mode === 'dirty' || mode === 'changed-after-preview' ? 'my edits' : 'base a.txt');
  });

  it.each(['owner', 'missing', 'scope'] as const)('rejects a mismatched %s before restoring', async mode => {
    const f = await setup();
    const original = f.exec.getMockImplementation()!;
    f.exec.mockImplementation(async (args, ctx) => {
      if (mode === 'owner' && args[0] === 'change' && args[1] === '-o') return [{ Change: String(f.input.changelist), User: 'other', Client: 'dev', Status: 'pending' }];
      if (mode === 'missing' && args[0] === 'describe') return [];
      return original(args, ctx);
    });
    if (mode === 'scope') await expect(f.restore(['other.txt'])).rejects.toMatchObject({ code: 'P4_WORKSPACE_PATH_INVALID' });
    else await expect(f.restore()).resolves.toMatchObject({ ok: false, errorCode: mode === 'owner' ? 'MEKA_REVIEW_P4_CL_NOT_OWNED' : 'MEKA_REVIEW_P4_SHELF_NOT_FOUND' });
    expect(f.exec.mock.calls.some(([args]) => args[0] === 'unshelve')).toBe(false);
  });

  it('checks reserved characters literally and returns only the matching dirty path', async () => {
    const name = 'caps@#%.txt';
    const f = await setup([name, 'b.txt']);
    const disk = path.join(directory, name);
    const original = f.exec.getMockImplementation()!;
    f.exec.mockImplementation(async (args, ctx) => {
      if (args[0] !== 'reconcile') return original(args, ctx);
      expect(args).toContain('-f');
      expect(args).toContain(disk);
      return [{ localFile: process.platform === 'win32' ? disk.toUpperCase().replaceAll('\\', '/') : disk, action: 'edit' }];
    });
    await expect(f.restore()).resolves.toEqual({ ok: false, errorCode: 'MEKA_REVIEW_P4_UNSHELVE_CONFLICT', conflictPaths: [name] });
    expect(f.exec.mock.calls.some(([args]) => args[0] === 'unshelve')).toBe(false);
  });
});

describe('post-shelf local revert', () => {
  it.each([false, true])('checks shelf bytes even if deleted files reappear or the entire workspace was reverted (%s)', async reverted => {
    const names = ['edit.txt', 'add.txt', 'deleted.meta', 'from.txt', 'to.txt'];
    const f = await fixture(names);
    await setRevertActions(f, { 'edit.txt': 'edit', 'add.txt': 'add', 'deleted.meta': 'delete', 'from.txt': 'move/delete', 'to.txt': 'move/add' });
    const shelfContents = { 'edit.txt': '<<<<<<< branch\nconflict\n', 'add.txt': Buffer.from([0xff]), 'to.txt': 'a'.repeat(40) };
    for (const [name, bytes] of Object.entries(shelfContents)) {
      await writeFile(path.join(directory, name), bytes);
      f.base.set('//depot/' + name + '@=31', bytes);
    }
    const input = await prepareRevert(f);
    if (reverted) await expect(f.runner.revertAfterShelve(input)).resolves.toMatchObject({ status: 'reverted', revertedCount: 5 });
    else await writeFile(path.join(directory, 'deleted.meta'), 'asset metadata recreated in the editor');
    f.calls.length = 0;
    const check = () => f.runner.checkReviewShelf({ ...input, policy: { policyRevision: '1', maxFileBytes: 30 },
      projectCheckers: new Map(), authorizedPaths: names });
    await expect(check()).resolves.toMatchObject({ passed: false, autoFixEligible: false, issues: [
      { file: 'add.txt', rule: 'encoding' }, { file: 'edit.txt', rule: 'conflict-marker' }, { file: 'to.txt', rule: 'size' },
    ] });
    expect(f.calls.filter(args => args[0] === 'print').map(args => args.at(-1)).sort()).toEqual([
      '//depot/add.txt@=31', '//depot/edit.txt@=31', '//depot/to.txt@=31',
    ]);
    f.base.set('//depot/edit.txt@=31', 'unverified replacement');
    await expect(check()).rejects.toThrow('Shelf bytes differ: edit.txt');
  });

  it('batches a large shelf into bounded writes', async () => {
    const names = Array.from({ length: 20 }, (_, index) => 'file-' + index + '.txt');
    const f = await fixture(names);
    await setRevertActions(f, Object.fromEntries(names.map(name => [name, 'edit'])));
    const input = await prepareRevert(f);
    await expect(f.runner.revertAfterShelve(input)).resolves.toEqual({ status: 'reverted', revertedCount: names.length });
    expect(f.calls.filter(args => args[0] === 'revert').map(args => args.length - 4)).toEqual([16, 4]);
  }, 20_000);

  it('rejects a wildcard depot spec even when recorded on both the shelf and the opened file', async () => {
    const f = await fixture();
    await setRevertActions(f, { 'a.txt': 'edit' });
    const input = await prepareRevert(f);
    const invalidDepot = '//depot/...';
    f.shelves.get(input.changelist)![0].depotFile = invalidDepot;
    f.states.set(invalidDepot, { ...f.states.get('//depot/a.txt')!, depotFile: invalidDepot });
    f.states.delete('//depot/a.txt');
    f.base.set(invalidDepot + '#1', 'base a.txt');
    const journal = (await readdir(f.review.journalDirectory)).find(name => name.endsWith('.json'))!;
    const receipt = await f.readJournal();
    receipt.shelf.files[0].depotFile = invalidDepot;
    await writeFile(path.join(f.review.journalDirectory, journal), JSON.stringify(receipt));
    await expect(f.runner.revertAfterShelve(input)).resolves.toMatchObject({ status: 'failed', revertedCount: 0 });
    expect(f.calls.some(([command]) => command === 'revert')).toBe(false);
    expect(f.calls.some(([command, ...args]) => command === 'print' && args.at(-1) === invalidDepot + '#1')).toBe(false);
  });

  it('restores the original edit and delete, removes adds, preserves the shelf and invalidates the index', async () => {
    const f = await fixture(['edit.txt', 'add.txt', 'delete.txt', 'from.txt', 'to.txt']);
    await setRevertActions(f, { 'edit.txt': 'edit', 'add.txt': 'add', 'delete.txt': 'delete', 'from.txt': 'move/delete', 'to.txt': 'move/add' });
    const input = await prepareRevert(f);
    const shelf = structuredClone(f.shelves.get(input.changelist));
    await expect(f.runner.revertAfterShelve(input)).resolves.toEqual({ status: 'reverted', revertedCount: 5 });
    expect(f.calls.filter(args => args[0] === 'revert')).toEqual([
      ['revert', '-w', '-c', '31', '//depot/add.txt', '//depot/delete.txt', '//depot/edit.txt', '//depot/from.txt', '//depot/to.txt'],
    ]);
    for (const name of ['edit.txt', 'delete.txt', 'from.txt']) expect(await readFile(path.join(directory, name), 'utf8')).toBe('base ' + name);
    for (const name of ['add.txt', 'to.txt']) await expect(lstat(path.join(directory, name))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.shelves.get(input.changelist)).toEqual(shelf);
    expect(await f.readJournal()).toMatchObject({ postShelveRevert: { shelfRevision: input.shelfRevision, revertedAt: expect.any(Number), files: expect.arrayContaining([
      { path: 'delete.txt', beforeDigest: null, baselineDigest: hash('base delete.txt'), have: 1 },
      { path: 'add.txt', beforeDigest: hash('review'), baselineDigest: null, have: 0 },
    ]) } });
    await expect(findActiveP4SubmittedReviews({ journalDirectory: f.review.journalDirectory, root: directory,
      writableRoots: await snapshotWritableRoots([directory]), identity: { server: 'p4-1|p4.example:1666', client: 'dev', owner: 'user' } })).resolves.toEqual([]);
    await expect(f.runner.revertAfterShelve(input)).resolves.toEqual({ status: 'reverted', revertedCount: 5 });
    expect(f.calls.filter(args => args[0] === 'revert')).toHaveLength(1);
  });

  it('skips a raw line-ending change and both halves of a move when one half drifts', async () => {
    const f = await fixture(['edit.txt', 'from.txt', 'to.txt', 'clean.txt']);
    await setRevertActions(f, { 'edit.txt': 'edit', 'from.txt': 'move/delete', 'to.txt': 'move/add', 'clean.txt': 'edit' });
    await writeFile(path.join(directory, 'edit.txt'), 'a\nb');
    f.base.set('//depot/edit.txt@=31', 'a\nb');
    const input = await prepareRevert(f);
    await writeFile(path.join(directory, 'edit.txt'), 'a\r\nb');
    await writeFile(path.join(directory, 'to.txt'), 'changed move');
    await expect(f.runner.revertAfterShelve(input)).resolves.toEqual({ status: 'partial', revertedCount: 1,
      skippedFiles: ['edit.txt', 'from.txt', 'to.txt'] });
    expect(f.calls.filter(args => args[0] === 'revert')).toEqual([['revert', '-w', '-c', '31', '//depot/clean.txt']]);
    expect(await readFile(path.join(directory, 'edit.txt'), 'utf8')).toBe('a\r\nb');
    expect(f.states.get('//depot/from.txt')?.action).toBe('move/delete');
  });

  it('reconciles locally restored bytes after losing the revert acknowledgment', async () => {
    const f = await fixture();
    await setRevertActions(f, { 'a.txt': 'edit' });
    const input = await prepareRevert(f);
    const runner = createP4AtomicRunner({ review: f.review, execP4: async (args, options) => {
      const result = await f.exec(args, options);
      if (args[0] === 'revert') throw new Error('Lost revert acknowledgment');
      return result;
    } });
    await expect(runner.revertAfterShelve(input)).resolves.toMatchObject({ status: 'failed', revertedCount: 0 });
    expect(await f.readJournal()).toMatchObject({ pending: { step: 'revert shelved unit' }, postShelveRevert: { files: [],
      inFlight: [{ path: 'a.txt', have: 1, beforeDigest: hash('review'), baselineDigest: hash('base a.txt') }] } });
    await expect(f.runner.revertAfterShelve(input)).resolves.toEqual({ status: 'reverted', revertedCount: 1 });
    expect(f.calls.filter(args => args[0] === 'revert')).toHaveLength(1);
  });

  it('does not revert before Swarm publication or after shelf contents change', async () => {
    const f = await fixture();
    const input = await prepareRevert(f, false);
    await expect(f.runner.revertAfterShelve(input)).resolves.toMatchObject({ status: 'failed', revertedCount: 0, error: expect.stringContaining('Swarm review') });
    await f.runner.shelveForReview({ directory, changelist: input.changelist, ensureSwarmReview: true });
    f.base.set('//depot/a.txt@=31', 'shelf changed');
    await expect(f.runner.revertAfterShelve(input)).resolves.toMatchObject({ status: 'failed', revertedCount: 0, error: 'Shelf bytes differ: a.txt' });
    expect(f.calls.some(args => args[0] === 'revert')).toBe(false);
  });
});

it('allows real prepare operations to overlap across independent workspaces', async () => {
  const otherDirectory = path.join(root, 'second-client');
  await mkdir(otherDirectory);
  const [first, second] = await Promise.all([fixture(), fixture(['second.txt'], otherDirectory, 'review-2')]);
  await expect(Promise.all([first.prepare(), second.prepare()])).resolves.toEqual([
    expect.objectContaining({ changelist: 31 }), expect.objectContaining({ changelist: 31 }),
  ]);
});

async function addUnopenedFiles(f: Awaited<ReturnType<typeof fixture>>) {
  for (const [name, action] of [['new.txt', 'add'], ['edit.txt', 'edit'], ['gone.txt', 'delete'], ['skip.txt', 'add']] as const) {
    const depotFile = '//depot/' + name;
    const clientFile = path.join(directory, name);
    f.unopened.set(name, { localFile: name, depotFile, action, type: 'text' });
    if (action !== 'delete') await writeFile(clientFile, 'local ' + name);
    if (action !== 'add') {
      f.base.set(depotFile, 'base ' + name);
      f.states.set(depotFile, { depotFile, clientFile, haveRev: '1', headType: 'text' });
    }
  }
}

describe('P4 CLI discovery and settings', () => {
  it.each([false, true])('hashes once per operation unless the executable changes (%s)', async changed => {
    const executable = path.join(root, 'test-p4');
    const source = 'fixture executable';
    await writeFile(executable, source);
    await chmod(executable, 0o700);
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash(source), env: {}, writableRoots: [directory] },
      revalidate: async () => {
        if (changed && spawnMock.mock.calls.length === 1) await writeFile(executable, 'replacement executable');
      } });
    const spawnMock = vi.mocked(spawn).mockClear().mockImplementation((_file, argv) => p4Command(argv as string[])[0] === 'info'
      ? p4Child(JSON.stringify({ clientName: 'dev', userName: 'user', clientRoot: directory, serverAddress: 'perforce:1666' })) : p4Child(''));
    const opens = vi.mocked(open).mockClear();
    try {
      const operation = runner.execScoped({ directory, subcommand: 'opened' });
      if (changed) await expect(operation).rejects.toThrow(/executable identity mismatch/iu);
      else await expect(operation).resolves.toMatchObject({ ok: true });
      expect(spawnMock).toHaveBeenCalledTimes(changed ? 1 : 2);
      expect(opens.mock.calls.filter(([name]) => name === executable)).toHaveLength(changed ? 2 : 1);
    } finally { spawnMock.mockReset(); }
  });

  it('streams Chinese and spaced files in one UTF-8 batch with a native workspace cwd', async () => {
    const workspace = path.join(directory, '会话目录');
    const names = ['Saved Data/Warnings/直线2.2秒2x12米预警 1.asset', 'Saved Data/Effects/宝箱特效A.asset',
      ...Array.from({ length: 400 }, (_, n) => '长文件名'.repeat(20) + ' ' + n + '.asset')];
    await Promise.all(names.slice(0, 2).map(name => mkdir(path.dirname(path.join(workspace, name)), { recursive: true })));
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash('fixture executable'), env: {}, writableRoots: [workspace] } });
    const stdin: Buffer[] = [];
    const spawnMock = vi.mocked(spawn).mockClear().mockImplementation((_file, args, opts) => {
      const argv = args as string[];
      expect((opts as { cwd: string }).cwd).toBe(workspace);
      expect(argv.every(arg => /^[\x00-\x7f]*$/u.test(arg))).toBe(true);
      expect(argv).not.toContain('-d');
      const [command] = p4Command(argv);
      if (command === 'info') return p4Child(JSON.stringify({ clientName: 'dev', userName: 'user', clientRoot: workspace }));
      if (command !== 'fstat') return p4Child('');
      expect(argv).toEqual(expect.arrayContaining(['-ztag', '-Mj', '-b', String(names.length), '-x', '-']));
      const child = p4Child('');
      child.stdin!.on('data', (chunk: Buffer) => stdin.push(chunk));
      return child;
    });
    try {
      await expect(runner.inspectWorkspace({ directory: workspace, paths: names })).resolves.toMatchObject({ opened: [] });
      expect(Buffer.concat(stdin)).toEqual(Buffer.from(names.map(name => path.join(workspace, name)).join('\n') + '\n', 'utf8'));
      for (const control of ['\r', '\n']) {
        await expect(runner.inspectWorkspace({ directory: workspace, paths: [names[0] + control + '//depot/other'] }))
          .rejects.toThrow('Invalid workspace-relative file');
      }
      expect(spawnMock.mock.calls.filter(([, args]) => p4Command(args as string[])[0] === 'fstat')).toHaveLength(1);
    } finally { spawnMock.mockReset(); }
  });

  it('rejects executables under workspace and temporary roots', async () => {
    const executable = path.join(directory, process.platform === 'win32' ? 'p4.exe' : 'p4');
    await writeFile(executable, 'fake CLI');
    await expect(discoverP4Cli([directory], {
      CINDY_MEKA_P4_EXECUTABLE: executable, CINDY_MEKA_P4_EXECUTABLE_SHA256: hash('fake CLI'),
    })).rejects.toThrow('Configured P4 executable could not be verified');
    const temporary = path.join(root, path.basename(executable));
    await writeFile(temporary, 'fake CLI');
    await expect(discoverP4Cli([], { CINDY_MEKA_P4_EXECUTABLE: temporary })).rejects.toThrow('could not be verified');
  });

  it('uses a safe relative ignore path or falls back to a small regular workspace ignore file', async () => {
    const config = path.join(directory, '.p4config');
    await writeFile(config, 'P4IGNORE=config/.p4ignore;.psb/p4ignore');
    expect((await readP4ClientEnvironment({}, directory)).P4IGNORE).toBe('config/.p4ignore;.psb/p4ignore');
    await writeFile(config, 'P4IGNORE=config/../.p4ignore');
    const ignore = path.join(directory, '.p4ignore');
    await writeFile(ignore, 'Library/');
    expect((await readP4ClientEnvironment({}, directory)).P4IGNORE).toBe('.p4ignore');
    await writeFile(ignore, Buffer.alloc(64 * 1024 + 1));
    expect((await readP4ClientEnvironment({}, directory)).P4IGNORE).toBeUndefined();
  });

  it('inherits connection settings from enviro and workspace config while disabling external helpers', async () => {
    const enviro = path.join(root, 'enviro');
    await writeFile(enviro, ['P4CONFIG=.fixtureconfig', 'P4PORT=base:1666', 'P4USER=reviewer'].join('\n'));
    await writeFile(path.join(root, '.fixtureconfig'), ['P4PORT=ssl:parent:1666', 'P4CLIENT=parent-client'].join('\n'));
    const config = path.join(directory, '.fixtureconfig');
    await writeFile(config, ['P4CLIENT=workspace-client', 'P4LOGINSSO=untrusted', 'P4TICKETS=untrusted'].join('\n'));
    const settings = await readP4ClientEnvironment({ P4ENVIRO: enviro, P4TICKETS: 'host-tickets' }, directory);
    expect(settings).toMatchObject({ P4PORT: 'ssl:parent:1666', P4USER: 'reviewer', P4CLIENT: 'workspace-client',
      P4TICKETS: 'host-tickets', P4ENVIRO: os.devNull, P4LOGINSSO: os.devNull, P4DIFF: os.devNull });
    expect(settings.P4CONFIG?.startsWith('.meka-host-')).toBe(true);
    await writeFile(config, 'P4PORT=rsh:untrusted');
    await expect(readP4ClientEnvironment({ P4ENVIRO: enviro }, directory)).rejects.toThrow('P4PORT must use a TCP or SSL server address');
  });

  it('distinguishes native no-change warnings, client-view errors and invalid options', async () => {
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash('fixture executable'), env: {}, writableRoots: [directory] } });
    let mapped = true;
    let unsupportedOption = false;
    const run = vi.mocked(spawn).mockImplementation((...args) => {
      const [command] = p4Command(args[1] as string[]);
      if (command === 'reconcile' && unsupportedOption) return p4Child('', 99_999, 'Invalid option: --.', 1);
      const row = command === 'fstat' ? { generic: 17, severity: 2, fmt0: '[%argc% - file(s)|File(s)] not opened on this client.' }
        : command === 'info' ? { clientName: 'dev', userName: 'user' }
        : mapped ? { generic: 17, severity: 2, fmt0: '[%argc% - no|No] file(s) to reconcile.' }
        : { generic: 17, severity: 2, fmt0: '[%argc% - file(s)|File(s)] not in client view.', data: 'File(s) not in client view.' };
      return p4Child(JSON.stringify(row));
    });
    try {
      await expect(runner.scanWorkspaceChanges({ directory, mode: 'reconcile' })).resolves.toEqual({ files: [], p4Client: 'dev', warnings: [], vcsState: 'ready' });
      mapped = false;
      await expect(runner.scanWorkspaceChanges({ directory, mode: 'reconcile' })).rejects.toMatchObject({ code: 'P4_NOT_IN_CLIENT_VIEW', structuredError: { cause: { command: 'p4 reconcile' } } });
      unsupportedOption = true;
      await expect(runner.scanWorkspaceChanges({ directory, mode: 'reconcile' })).rejects.toMatchObject({
        code: 'P4_COMMAND_FAILED', message: expect.stringContaining('Invalid option'),
      });
    } finally {
      run.mockReset();
    }
  });

  it.each([
    0, 1,
  ])('preserves tagged status results and empty warnings at exit %s', async exitCode => {
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const file = path.join(directory, 'a.txt');
    const record = { depotFile: '//depot/a.txt', clientFile: file, action: 'add', change: 'default' };
    const message = file + ' - no file(s) to reconcile.';
    const warning = { data: message + '\n', generic: 17, severity: 2 };
    let diagnostic = warning;
    let stderr = '';
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash('fixture executable'), env: {}, writableRoots: [directory] } });
    const launch = vi.mocked(spawn).mockImplementation((_file, argv) => {
      const [command] = p4Command(argv as string[]);
      if (command === 'info') return p4Child(JSON.stringify({ clientName: 'dev', userName: 'user', serverAddress: 'p4.example:1666' }));
      if (command === 'where') return p4Child(JSON.stringify({ path: file }));
      return p4Child([record, diagnostic].map(row => JSON.stringify(row)).join('\n'), 99_999, stderr, exitCode);
    });
    try {
      const input = { directory, subcommand: 'status' as const, files: ['a.txt'] };
      await expect(runner.execScoped(input)).resolves.toMatchObject({
        ok: true, exitCode, scope: 'files', records: [record], messages: [message],
      });
      diagnostic = { ...warning, data: file + ' - not in client view.\n' };
      await expect(runner.execScoped(input)).rejects.toMatchObject({ code: 'P4_NOT_IN_CLIENT_VIEW' });
      if (exitCode) {
        diagnostic = warning;
        stderr = 'Perforce password (P4PASSWD) invalid or unset.';
        await expect(runner.execScoped(input)).rejects.toMatchObject({ code: 'P4_AUTH_REQUIRED' });
      }
    } finally {
      launch.mockReset();
    }
  });

  it.each([
    ['invalid encoding', 'P4_COMMAND_FAILED'],
    ['output limit', 'P4_BUFFER_OVERFLOW'],
    ['timeout', 'P4_TIMEOUT'],
  ])('keeps a structured P4 diagnostic for %s with incomplete output', async (failure, code) => {
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash('fixture executable'), env: {}, writableRoots: [directory] } });
    const child = p4Child(undefined);
    const started = Promise.withResolvers<void>();
    const launch = vi.mocked(spawn).mockImplementationOnce(() => {
      started.resolve();
      return child;
    });
    const taskkill = vi.mocked(execFile).mockImplementation((...args) => {
      queueMicrotask(() => (args.at(-1) as (error: null) => void)(null));
      return p4Child();
    });
    const group = vi.spyOn(process, 'kill').mockReturnValue(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const result = runner.inspectWorkspace({ directory });
      const checked = expect(result).rejects.toMatchObject({ code });
      await started.promise;
      child.stdout!.emit('data', Buffer.from([0x81]));
      child.stderr!.emit('data', Buffer.from('中').subarray(0, 1));
      if (failure === 'output limit') child.stdout!.emit('data', Buffer.alloc(32 * 1024 * 1024));
      if (failure === 'timeout') await vi.advanceTimersByTimeAsync(60_000);
      child.emit('close', 0, null);
      await checked;
    } finally {
      launch.mockReset();
      taskkill.mockReset();
      group.mockRestore();
    }
  });

  it.each(['Invalid option: -Mj.', 'Invalid option'])('falls back to legacy tagged output after %s and keeps opened file metadata', async diagnostic => {
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash('fixture executable'), env: {}, writableRoots: [directory] } });
    const mock = vi.mocked(spawn).mockClear().mockImplementation((_file, args) => {
      const argv = args as string[];
      if (argv.includes('-Mj')) return p4Child('', 99_999, diagnostic, 1);
      if (p4Command(argv)[0] === 'info') return p4Child('... clientName dev\n... userName user\n... clientRoot ' + directory);
      if (argv.includes('-Rs')) return p4Child('... depotFile //depot/a.txt');
      return p4Child('... depotFile //depot/a.txt\n... clientFile ' + path.join(directory, 'a.txt') +
        '\n... action edit\n... type text+l\n... change 7\n... haveRev 1\n... unresolved 1\n... otherLock another@dev');
    });
    try {
      await expect(runner.scanWorkspaceChanges({ directory })).resolves.toMatchObject({ p4Client: 'dev',
        files: [{ path: 'a.txt', conflict: true, lockedBy: 'another@dev', shelved: true }] });
      expect(mock.mock.calls.map(([, args]) => [...((args as string[]).includes('-Mj') ? ['-Mj'] : []), ...p4Command(args as string[]).slice(0, 2)])).toEqual([
        ['-Mj', 'info'], ['info'], ['fstat', '-Ro'], ['fstat', '-Rs'],
      ]);
    } finally { mock.mockReset(); }
  });

  it('sets P4CLIENT per subprocess while preserving a workspace .p4config override', async () => {
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash('fixture executable'),
      env: { P4CLIENT: 'global', P4CONFIG: '.client-config' }, writableRoots: [directory] } });
    const seen: [string, string | undefined][] = [];
    const mock = vi.mocked(spawn).mockImplementation((_file, args, opts) => {
      const argv = args as string[], env = (opts as { env: NodeJS.ProcessEnv }).env;
      const [command] = p4Command(argv);
      seen.push([command, env.P4CLIENT]);
      const result = command === 'info' ? { clientName: env.P4CLIENT, clientRoot: env.P4CLIENT === 'resolved' ? directory : root + '-other',
        serverAddress: 'native-resolver.example:1666', userName: 'user', clientHost: 'host' }
        : command === 'clients' ? { client: 'resolved', Root: directory, Host: 'host' } : undefined;
      return p4Child(result ? JSON.stringify(result) : '');
    });
    try {
      await expect(runner.scanWorkspaceChanges({ directory })).resolves.toMatchObject({ p4Client: 'resolved' });
      expect(seen).toEqual([['info', 'global'], ['clients', 'global'], ['info', 'resolved'], ['fstat', 'resolved']]);
      await writeFile(path.join(directory, '.client-config'), 'P4CLIENT=explicit\n');
      await expect(runner.scanWorkspaceChanges({ directory })).rejects.toMatchObject({ code: 'P4_NOT_IN_CLIENT_VIEW' });
      expect(seen.slice(4)).toEqual([['info', 'explicit']]);
    } finally { mock.mockReset(); }
  });

  it('applies workspace P4IGNORE to reconcile while retaining already opened files', async () => {
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const config = path.join(directory, '.p4config');
    await writeFile(config, 'P4IGNORE=.p4ignore');
    await writeFile(path.join(directory, '.p4ignore'), 'Library/\n');
    const runner = createP4AtomicRunner({ cli: {
      executable, sha256: hash('fixture executable'), env: { P4IGNORE: '.global-ignore' }, writableRoots: [directory],
    } });
    const opened = { clientFile: path.join(directory, 'Library', 'opened.txt'), depotFile: '//depot/Library/opened.txt',
      action: 'edit', type: 'text', change: '42' };
    const ignored = { localFile: 'Library/generated.txt', action: 'add', type: 'text' };
    const visible = { localFile: 'asset.txt', action: 'add', type: 'text' };
    await mkdir(path.join(directory, 'Library'));
    const run = vi.mocked(spawn).mockImplementation((...args) => {
      const argv = args[1] as string[];
      const [command] = p4Command(argv);
      const { env } = args[2] as { env: NodeJS.ProcessEnv };
      const honorsIgnore = env.P4IGNORE === '.p4ignore' && !argv.includes('-I');
      const rows = command === 'fstat' ? [opened] : command === 'info' ? [{ clientName: 'dev', userName: 'user' }]
        : honorsIgnore ? [visible] : [visible, ignored];
      return p4Child(rows.map(row => JSON.stringify(row)).join('\n'));
    });
    try {
      const { files } = await runner.scanWorkspaceChanges({ directory, includeUnopened: true });
      expect(files.map(file => [file.path, file.action])).toEqual([['Library/opened.txt', 'edit'], ['asset.txt', 'add']]);
    } finally {
      run.mockReset();
    }
    for (const invalid of ['../.p4ignore', '/.p4ignore', 'C:\\p4ignore', '.p4ignore;../.other', '.p4\u0001ignore']) {
      await writeFile(config, 'P4IGNORE=' + invalid);
      await expect(readP4ClientEnvironment({ P4IGNORE: '.global-ignore' }, directory)).resolves.toMatchObject({ P4IGNORE: '.global-ignore' });
    }
  });
});
describe('controlled P4 operations', () => {
  it('pins the directory-selected client across fast scan, reconcile, file diff, prepare and shelve', async () => {
    const f = await fixture();
    const globalClient = 'chenxiaoyi_DESKTOP-RATNJTE_5587';
    const client = 'chenxiaoyi';
    f.who.clientName = client;
    const execP4 = vi.fn<ExecP4>(async (args, context) => {
      if (args[0] === 'info') return [{ ...f.who, clientHost: 'DESKTOP-RATNJTE',
        clientName: context.p4Client ?? globalClient, clientRoot: context.p4Client ? directory : path.join(root, 'other') }];
      if (args[0] === 'clients') {
        expect(args).toEqual(['clients', '-u', f.who.userName]);
        return [{ client, Host: 'desktop-ratnjte', Root: directory }];
      }
      expect(context.p4Client).toBe(client);
      return f.exec(args, context);
    });
    const runner = createP4AtomicRunner({ execP4, review: f.review });
    await expect(runner.scanWorkspaceChanges({ directory })).resolves.toMatchObject({ p4Client: client });
    await expect(runner.scanWorkspaceChanges({ directory, mode: 'reconcile' })).resolves.toMatchObject({ p4Client: client });
    await expect(runner.inspectWorkspace({ directory, includeClient: true })).resolves.toMatchObject({ p4Client: client });
    await runner.readFileDiff({ directory, filePath: 'a.txt' });
    const prepared = await runner.prepareCl({ directory, jiraKey: 'DEV-8', description: 'Test', paths: ['a.txt'], allowReopenFromChangelists: [7] });
    await expect(runner.shelveForReview({ directory, changelist: prepared.changelist })).resolves.toMatchObject({ status: 'shelved' });
    expect((await f.readJournal()).identity.client).toBe(client);
    expect(execP4.mock.calls.filter(([args]) => args[0] === 'clients')).toHaveLength(6);
  });

  it.each([{}, { mode: 'fast' as const, forceRefresh: true }])('lists only opened files for lightweight scan %j', async options => {
    const f = await fixture();
    await addUnopenedFiles(f);
    const result = await f.runner.scanWorkspaceChanges({ directory, ...options });
    expect(result).toMatchObject({ vcsState: 'ready', p4Client: 'dev', files: [{ path: 'a.txt' }] });
    expect(f.calls.slice(0, 2).map(args => args[0] === 'info' ? 'info' : args.slice(0, 2).join(' ')).sort()).toEqual(['fstat -Ro', 'info']);
    expect(f.calls.slice(2)).toEqual([['fstat', '-Rs', '-e', '7', '-T', 'depotFile', '//...']]);
    expect(f.calls[1].slice(0, 4)).toEqual(['fstat', '-Ro', '-T',
      'depotFile,clientFile,action,type,change,haveRev,movedFile,unresolved,otherLock,otherOpen']);
  });

  it('matches Swarm files by CL and canonical digest across fast and reconcile scans', async () => {
    const f = await fixture(['a.txt', 'blob.bin', 'removed.txt']);
    const binary = Buffer.from([0, 13, 10, 255]);
    const blob = f.states.get('//depot/blob.bin')!;
    const removed = f.states.get('//depot/removed.txt')!;
    blob.type = 'binary';
    removed.action = 'delete';
    await writeFile(blob.clientFile, binary);
    await rm(removed.clientFile);
    await writeFile(path.join(directory, 'a.txt'), 'submitted\r\n');
    f.base.set('//depot/a.txt', 'submitted\n');
    f.base.set(blob.depotFile, binary);
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => init?.method === 'GET'
      ? Response.json({ reviews: [] }) : Response.json({ review: { id: 55, changes: [31] } })));
    const { changelist } = await f.prepare();
    const shelf = await f.runner.shelveForReview({ directory, changelist, ensureSwarmReview: true });
    expect(shelf).toMatchObject({ status: 'shelved', reviewId: '55' });
    if (shelf.status !== 'shelved') throw new Error(shelf.blocker);
    expect(shelf.files).toStrictEqual([
      { path: 'a.txt', action: 'edit', binary: false, digest: hash('submitted\n') },
      { path: 'blob.bin', action: 'edit', binary: true, digest: hash(binary) },
      { path: 'removed.txt', action: 'delete', binary: false },
    ]);
    await writeFile(path.join(directory, 'a.txt'), 'submitted\n');
    f.calls.length = 0;
    const scan = () => f.runner.scanWorkspaceChanges({ directory });
    const { files } = await scan();
    expect(files).toHaveLength(3);
    expect(files.map(file => file.submittedReview)).toEqual(Array.from({ length: 3 }, () => ({ kind: 'p4', changelistId: '31',
      reviewId: '55', reviewUrl: 'https://p4swarm.xindong.com/reviews/55', shelfRevision: shelf.shelfRevision, jiraKey: 'DEV-8',
      submittedAt: expect.any(Number) })));
    expect(f.calls.map(([cmd, flag]) => [cmd, flag].filter(Boolean).join(' ')).sort()).toEqual(['fstat -Ro', 'fstat -Rs', 'info']);
    expect((await f.runner.scanWorkspaceChanges({ directory, mode: 'reconcile' })).files.every(file => file.submittedReview)).toBe(true);

    await writeFile(path.join(directory, 'a.txt'), 'changed\n');
    await writeFile(blob.clientFile, Buffer.from([0, 10, 255]));
    await writeFile(removed.clientFile, 'recreated');
    expect((await scan()).files.every(file => file.submittedReview === undefined)).toBe(true);
    await writeFile(blob.clientFile, binary);
    blob.change = 'default';
    expect((await scan()).files.every(file => file.submittedReview === undefined)).toBe(true);
    blob.change = String(changelist);
    expect((await scan()).files.find(file => file.path === 'blob.bin')?.submittedReview).toMatchObject({ reviewId: '55' });

    f.shelves.delete(changelist);
    expect((await scan()).files.every(file => file.submittedReview === undefined)).toBe(true);
    const scope = { journalDirectory: f.review.journalDirectory, root: directory, writableRoots: await snapshotWritableRoots([directory]),
      identity: { server: f.who.serverID + '|' + f.who.serverAddress, client: f.who.clientName, owner: f.who.userName } };
    await vi.waitFor(async () => expect(await findActiveP4SubmittedReviews(scope)).toEqual([]), { timeout: 5000 });
  });

  it('unmarks both sides of a move if either side changes and prunes the CL when neither is open', async () => {
    const f = await fixture(['before.txt', 'after.txt']);
    const before = f.states.get('//depot/before.txt')!, after = f.states.get('//depot/after.txt')!;
    Object.assign(before, { action: 'move/delete', movedFile: after.depotFile });
    Object.assign(after, { action: 'move/add', movedFile: before.depotFile });
    await rm(before.clientFile);
    const { changelist } = await f.prepare();
    expect(await f.runner.shelveForReview({ directory, changelist })).toMatchObject({ status: 'shelved', files: [
      { path: 'after.txt', action: 'add', binary: false, digest: hash('review') },
      { path: 'before.txt', action: 'delete', binary: false },
    ] });
    const marked = async () => (await f.runner.scanWorkspaceChanges({ directory })).files.filter(file => file.submittedReview).map(file => file.path);
    expect(await marked()).toEqual(['before.txt', 'after.txt']);
    await writeFile(after.clientFile, 'changed');
    expect(await marked()).toEqual([]);
    await writeFile(after.clientFile, 'review');
    after.action = 'edit';
    expect(await marked()).toEqual([]);
    after.action = 'move/add';
    before.change = 'default';
    expect(await marked()).toEqual([]);
    f.states.clear();
    expect(await marked()).toEqual([]);
    const scope = { journalDirectory: f.review.journalDirectory, root: directory, writableRoots: await snapshotWritableRoots([directory]),
      identity: { server: f.who.serverID + '|' + f.who.serverAddress, client: f.who.clientName, owner: f.who.userName } };
    await vi.waitFor(async () => expect(await findActiveP4SubmittedReviews(scope)).toEqual([]), { timeout: 5000 });
  });

  it('shares verified ancestors across all paths in one scan', async () => {
    const f = await fixture([]);
    const parent = path.join(directory, 'assets');
    const child = path.join(parent, 'textures');
    await mkdir(child, { recursive: true });
    const fileNames = Array.from({ length: 24 }, (_, index) => 'file-' + index + '.txt');
    await Promise.all(fileNames.map(async name => {
      await writeFile(path.join(child, name), 'local');
      const localFile = 'assets/textures/' + name;
      f.unopened.set(localFile, { localFile, action: 'add', type: 'text' });
    }));
    vi.mocked(lstat).mockClear();
    const { files } = await f.runner.scanWorkspaceChanges({ directory, mode: 'reconcile' });
    expect(files).toHaveLength(fileNames.length);
    for (const folder of [parent, child]) {
      expect(vi.mocked(lstat).mock.calls.filter(([filename]) => filename === folder)).toHaveLength(3);
    }
  });

  it('excludes nested Git repos at two levels from preview and keeps opened files', async () => {
    const f = await fixture([]);
    const nested = ['server', 'tools/worktree'];
    await mkdir(path.join(directory, 'server', '.git'), { recursive: true });
    await mkdir(path.join(directory, 'tools', 'worktree'), { recursive: true });
    await writeFile(path.join(directory, 'tools', 'worktree', '.git'), 'gitdir: elsewhere');
    for (const folder of nested) {
      const name = folder + '/unopened.txt';
      f.unopened.set(name, { localFile: name, action: 'add', type: 'text' });
    }
    const depotFile = '//depot/server/opened.txt';
    f.states.set(depotFile, { depotFile, clientFile: path.join(directory, 'server', 'opened.txt'), action: 'edit', type: 'text', change: 'default' });
    f.unopened.set('tools/keep.txt', { localFile: 'tools/keep.txt', action: 'add', type: 'text' });
    const result = await f.runner.scanWorkspaceChanges({ directory, includeUnopened: true });
    expect(result.files.map(file => file.path)).toEqual(['server/opened.txt', 'tools/keep.txt']);
    expect(result.warnings).toEqual(nested.map(folder => '已自动跳过嵌套 Git 仓：' + folder));
  });

  it('gives explicit reconciliation 85 seconds before reporting a structured timeout', async () => {
    const ready = Promise.withResolvers<AbortSignal>();
    const onScanPhase = vi.fn();
    const runner = createP4AtomicRunner({ onScanPhase, execP4: async ([command], { signal }) => {
      if (command === 'info') return [{ clientName: 'dev', userName: 'user' }];
      if (command === 'fstat') return [];
      ready.resolve(signal!);
      return new Promise<P4Record[]>(() => {});
    } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const error = expect(runner.scanWorkspaceChanges({ directory, mode: 'reconcile' })).rejects.toMatchObject({ code: 'P4_TIMEOUT' });
    const signal = await ready.promise;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(69_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await error;
    expect(signal.aborted).toBe(true);
    expect(onScanPhase).toHaveBeenLastCalledWith('p4_deep_scan', expect.any(Number), expect.objectContaining({ code: 'P4_TIMEOUT' }));
  });

  it('resolves the client before scanning and lets a shared diagnostics observer time out independently', async () => {
    const workspace = await bindWorkspace(directory, directory);
    const started = Promise.withResolvers<void>();
    const info = Promise.withResolvers<P4Record[]>();
    const opened = Promise.withResolvers<P4Record[]>();
    const execP4 = vi.fn<ExecP4>(([command]) => {
      if (command === 'info') started.resolve();
      return command === 'info' ? info.promise : opened.promise;
    });
    const scanIdentity = 'account-1:session-1';
    const diagnostic = createP4AtomicRunner({ execP4, workspace, scanIdentity });
    const business = createP4AtomicRunner({ execP4, workspace, scanIdentity });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const observer = expect(diagnostic.scanWorkspaceChanges({ directory, diagnostics: true, forceRefresh: true }))
      .rejects.toMatchObject({ code: 'P4_TIMEOUT' });
    await started.promise;
    const result = business.scanWorkspaceChanges({ directory });
    await vi.advanceTimersByTimeAsync(6_000);
    await observer;
    expect(execP4.mock.calls.map(([args]) => args[0])).toEqual(['info']);
    expect(execP4.mock.calls.every(([, context]) => !context.signal?.aborted)).toBe(true);
    info.resolve([{ clientName: 'dev', userName: 'user' }]);
    opened.resolve([]);
    await expect(result).resolves.toMatchObject({ p4Client: 'dev', vcsState: 'ready' });
    expect(execP4).toHaveBeenCalledTimes(2);
    await business.scanWorkspaceChanges({ directory });
    expect(execP4).toHaveBeenCalledTimes(4);
  });

  it('does not share a different account scan or supersede the scan it is observing', async () => {
    const workspace = await bindWorkspace(directory, directory);
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const firstP4 = vi.fn<ExecP4>(async ([command]) => {
      started.resolve();
      await released.promise;
      return command === 'info' ? [{ clientName: 'first', userName: 'user' }] : [];
    });
    const secondP4 = vi.fn<ExecP4>(async ([command]) => command === 'info' ? [{ clientName: 'second', userName: 'user' }] : []);
    const first = createP4AtomicRunner({ execP4: firstP4, workspace, scanIdentity: 'account-1' }).scanWorkspaceChanges({ directory });
    await started.promise;
    const second = createP4AtomicRunner({ execP4: secondP4, workspace, scanIdentity: 'account-2' })
      .scanWorkspaceChanges({ directory, diagnostics: true });
    expect(secondP4).not.toHaveBeenCalled();
    expect(firstP4.mock.calls.every(([, context]) => !context.signal?.aborted)).toBe(true);
    released.resolve();
    await expect(first).resolves.toMatchObject({ p4Client: 'first' });
    await expect(second).resolves.toMatchObject({ p4Client: 'second' });
  });

  it('terminates a superseded P4 process tree and opens the gate only after close', async () => {
    vi.mocked(spawn).mockClear();
    vi.mocked(execFile).mockClear();
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash('fixture executable'), env: {}, writableRoots: [directory] } });
    const child = p4Child(undefined, 99_998);
    const started = Promise.withResolvers<void>();
    const killing = Promise.withResolvers<void>();
    const taskkill = vi.mocked(execFile).mockImplementation((...args) => {
      killing.resolve();
      queueMicrotask(() => (args.at(-1) as (error: null) => void)(null));
      return p4Child();
    });
    const group = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGKILL') killing.resolve();
      return true;
    });
    const launch = vi.mocked(spawn).mockImplementationOnce(() => {
      started.resolve();
      return child;
    }).mockImplementation((_, args) => p4Child(p4Command(args)[0] === 'info' ? '{"clientName":"dev","userName":"user"}' : ''));
    try {
      const first = expect(runner.scanWorkspaceChanges({ directory })).rejects.toThrow();
      await started.promise;
      const second = runner.scanWorkspaceChanges({ directory, forceRefresh: true });
      await killing.promise;
      expect(launch).toHaveBeenCalledTimes(1);
      if (process.platform === 'win32') expect(taskkill).toHaveBeenCalledWith(expect.stringMatching(/taskkill.exe$/iu),
        ['/PID', '99998', '/T', '/F'], expect.objectContaining({ windowsHide: true, shell: false, timeout: 3_000 }), expect.any(Function));
      else expect(group).toHaveBeenCalledWith(-99_998, 'SIGKILL');
      child.emit('close', null, 'SIGKILL');
      await first;
      await expect(second).resolves.toMatchObject({ vcsState: 'ready' });
      expect(launch).toHaveBeenCalledTimes(3);
    } finally {
      launch.mockReset();
      taskkill.mockReset();
      group.mockRestore();
    }
  });

  it('waits three seconds for the superseded workspace scan before returning P4_TIMEOUT', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    const previous = Promise.withResolvers<void>();
    const first = withP4WorkspaceScan(directory, undefined, () => previous.promise);
    const next = vi.fn(async () => {});
    try {
      let settled = false;
      const second = withP4WorkspaceScan(directory, undefined, next).finally(() => { settled = true; });
      const rejected = expect(second).rejects.toMatchObject({ code: 'P4_TIMEOUT' });
      await vi.advanceTimersByTimeAsync(2_999);
      expect(settled).toBe(false);
      expect(next).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
      expect(next).not.toHaveBeenCalled();
    } finally {
      previous.resolve();
      await first;
      timeout.mockRestore();
    }
  });

  it('force-kills every active P4 process at shutdown and unregisters exited children', async () => {
    vi.mocked(execFileSync).mockClear();
    const exited = p4Child(undefined, 99_997);
    const first = p4Child(undefined, 99_998);
    const second = p4Child();
    const launch = vi.mocked(spawn).mockReturnValueOnce(exited).mockReturnValueOnce(first).mockReturnValueOnce(second);
    const taskkill = vi.mocked(execFileSync).mockImplementation(() => { throw new Error('taskkill failed'); });
    const group = vi.spyOn(process, 'kill').mockReturnValue(true);
    const results = [exited, first, second].map(() => runP4Process('p4', [], { cwd: directory, env: {}, timeout: 60_000, maxBuffer: 1_024 }));
    try {
      exited.emit('exit', 0, null);
      abortAllActiveP4Processes();
      if (process.platform === 'win32') {
        expect(taskkill).toHaveBeenCalledTimes(2);
        for (const child of [first, second]) {
          expect(taskkill).toHaveBeenCalledWith(expect.stringMatching(/taskkill.exe$/iu),
            ['/PID', String(child.pid), '/T', '/F'], expect.objectContaining({ timeout: 3_000 }));
          expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
        }
      } else {
        expect(group.mock.calls).toEqual([[-99_998, 'SIGKILL'], [-99_999, 'SIGKILL']]);
      }
      expect(exited.kill).not.toHaveBeenCalled();
    } finally {
      for (const child of [exited, first, second]) child.emit('close', 0, null);
      await Promise.all(results);
      launch.mockReset();
      taskkill.mockReset();
      group.mockRestore();
    }
  });

  it.skipIf(process.platform !== 'win32')('scans tagged client paths with differing case and slash styles on Windows', async () => {
    const f = await fixture(['Game.txt']);
    f.states.get('//depot/Game.txt')!.clientFile = path.join(directory.toUpperCase(), 'game.txt').split(path.sep).join('/');
    const result = await f.runner.scanWorkspaceChanges({ directory });
    expect(result.files).toMatchObject([{ path: 'game.txt' }]);
    expect(result.warnings).toEqual([]);
  });

  it('isolates junctions and unsupported actions from other scanned files', async () => {
    const f = await fixture(['a.txt', 'archived.txt']);
    await writeFile(path.join(root, 'external.txt'), 'outside');
    await symlink(root, path.join(directory, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
    f.states.get('//depot/archived.txt')!.action = 'archive';
    f.states.set('//depot/external/external.txt', { depotFile: '//depot/external/external.txt', action: 'edit', type: 'text',
      change: '7', clientFile: path.join(directory, 'external', 'external.txt') });
    f.unopened.set('external/extra.txt', { localFile: 'external/extra.txt', action: 'add', type: 'text' });
    const scan = await f.runner.scanWorkspaceChanges({ directory, mode: 'reconcile' });
    expect(scan.files.map(file => file.path)).toEqual(['a.txt']);
    expect(scan.warnings).toHaveLength(3);
    expect(scan.warnings.join(' ')).not.toContain(root);
  });

  it('requires explicit numbered CL authorization and protects shelves even when the CL is listed', async () => {
    const f = await fixture(['a.txt', 'b.txt']);
    const params = { directory, paths: ['a.txt'], jiraKey: 'DEV-8', description: 'Fix' };
    await expect(f.runner.prepareCl(params)).rejects.toMatchObject({ code: 'P4_CROSS_CL_CONFLICT',
      details: { changelists: [{ changelist: 7, fileCount: 1, shelved: false }] } });
    f.shelves.set(7, [f.states.get('//depot/b.txt')!]);
    const scan = await f.runner.scanWorkspaceChanges({ directory });
    expect(scan.files.every(file => file.changelist === '7' && file.shelved)).toBe(true);
    await expect(f.runner.prepareCl({ ...params, allowReopenFromChangelists: [7] })).rejects.toMatchObject({ code: 'P4_CROSS_CL_CONFLICT',
      details: { changelists: [{ changelist: 7, fileCount: 1, shelved: true }] } });
    expect(f.changes.size).toBe(1);
    f.shelves.delete(7);
    await expect(f.runner.prepareCl({ ...params, allowReopenFromChangelists: [7] })).resolves.toMatchObject({ changelist: 31 });
    expect(f.states.get('//depot/b.txt')!.change).toBe('7');
  });

  it('reports move pairs, unresolved conflicts and exclusive locks before preparing a CL', async () => {
    const f = await fixture(['a.txt', 'b.txt']);
    const from = f.states.get('//depot/a.txt')!, to = f.states.get('//depot/b.txt')!;
    Object.assign(from, { action: 'move/delete', movedFile: to.depotFile, unresolved: '1' });
    Object.assign(to, { action: 'move/add', movedFile: from.depotFile, type: 'text+l', otherOpen: '1', otherOpen0: 'owner@client' });
    const scan = await f.runner.scanWorkspaceChanges({ directory });
    expect(scan.files).toMatchObject([{ movedFile: 'b.txt', conflict: true }, { movedFile: 'a.txt', lockedBy: 'owner@client' }]);
    await expect(f.prepare(['a.txt'])).rejects.toMatchObject({ code: 'P4_UNRESOLVED_CONFLICT' });
    await expect(f.prepare(['b.txt'])).rejects.toMatchObject({ code: 'P4_FILE_LOCKED' });
    delete from.unresolved;
    await expect(f.prepare(['a.txt'])).rejects.toMatchObject({ code: 'P4_INCOMPLETE_MOVE_PAIR' });
    expect(f.changes.size).toBe(1);
    delete to.otherOpen;
    delete to.otherOpen0;
    await expect(f.prepare(['a.txt', 'b.txt'])).resolves.toMatchObject({ changelist: 31 });
  });

  it('uses literal special-character names for forced add reconciliation', async () => {
    const f = await fixture([]);
    const name = 'icon@2x.png';
    await writeFile(path.join(directory, name), 'image');
    f.unopened.set(name, { localFile: name, depotFile: '//depot/icon%402x.png', action: 'add', type: 'binary' });
    await expect(f.prepare([name])).resolves.toMatchObject({ changelist: 31 });
    expect(f.calls).toContainEqual(['reconcile', '-c', '31', '-a', '-f', path.join(directory, name)]);
  });

  it('validates unopened move pairs together and enrolls them as a scoped add and delete', async () => {
    const f = await fixture([]);
    const from = { localFile: 'before.txt', depotFile: '//depot/before.txt', movedFile: '//depot/after.txt', action: 'move/delete', type: 'text' };
    const to = { localFile: 'after.txt', depotFile: '//depot/after.txt', movedFile: '//depot/before.txt', action: 'move/add', type: 'text' };
    f.unopened.set(from.localFile, from);
    f.unopened.set(to.localFile, to);
    await writeFile(path.join(directory, to.localFile), 'renamed content');
    await expect(f.prepare([to.localFile])).rejects.toMatchObject({ code: 'P4_INCOMPLETE_MOVE_PAIR' });
    expect(f.changes.size).toBe(1);
    expect(await f.prepare([from.localFile, to.localFile])).toMatchObject({ changelist: 31,
      fileDigests: { 'before.txt': null, 'after.txt': hash('renamed content') } });
    expect(f.calls.filter(([command, flag]) => command === 'reconcile' && flag === '-c')).toEqual([
      ['reconcile', '-c', '31', '-a', path.join(directory, to.localFile)],
      ['reconcile', '-c', '31', '-d', path.join(directory, from.localFile)],
    ]);
    expect(f.states.get(from.depotFile)).toMatchObject({ change: '31', action: 'delete' });
    expect(f.states.get(to.depotFile)).toMatchObject({ change: '31', action: 'add' });
  });

  it('shelves large and non-UTF-8 files in a stream client with verified digests and optional diff metadata', async () => {
    const f = await fixture(['large.txt', 'gbk.txt']);
    f.who.clientStream = '//game/main';
    const large = 'x'.repeat(1024 * 1024 + 1);
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
    await writeFile(path.join(directory, 'large.txt'), large);
    await writeFile(path.join(directory, 'gbk.txt'), gbk);
    const skippedDiffs = [{ path: 'large.txt', truncated: true }, { path: 'gbk.txt', binary: true }];
    expect(await f.runner.inspectWorkspace({ directory, includeDiff: true })).toMatchObject({ skippedDiffs });
    const { changelist, fileDigests } = await f.prepare();
    const runner = createP4AtomicRunner({ review: f.review, execP4: async (args, options) => {
      if (args[0] === 'print' && args.at(-1)?.includes('@=')) {
        await writeFile(args[3], args.at(-1)?.includes('large.txt') ? large : gbk);
        return [];
      }
      return f.exec(args, options);
    } });
    expect(await runner.shelveForReview({ directory, changelist })).toMatchObject({ status: 'shelved', fileDigests, skippedDiffs });
    f.who.clientStream = '//game/other';
    expect(await runner.shelveForReview({ directory, changelist })).toMatchObject({ status: 'blocked' });
  });
  it('inspects actual bytes, types, exclusive locks and pending descriptions', async () => {
    const f = await fixture(['asset.uasset', 'a.txt']);
    f.states.get('//depot/asset.uasset')!.type = 'binary+xl';
    expect(await f.runner.inspectWorkspace({ directory })).toMatchObject({ pendingChangelists: [{ changelist: 7, description: 'Pending' }],
      opened: [{ path: 'asset.uasset', changelist: 7, isBinary: true, isExclusiveLock: true }, { path: 'a.txt', action: 'edit', filetype: 'text' }],
      fileDigests: { 'a.txt': hash('review') } });
    f.states.clear();
    expect(await f.runner.inspectWorkspace({ directory, paths: ['a.txt', 'gone.txt'] })).toMatchObject({ opened: [], fileDigests: { 'a.txt': hash('review'), 'gone.txt': null } });
  });
  it('reports workspace-relative unified diff and exact line stats, skipping binary content', async () => {
    const f = await fixture(['a.txt', 'asset.uasset']);
    f.states.get('//depot/asset.uasset')!.type = 'binary';
    f.base.set('//depot/a.txt', 'old\nkeep\n');
    await writeFile(path.join(directory, 'a.txt'), 'new\nkeep\nadded\n');
    const reply = await f.runner.inspectWorkspace({ directory, includeDiff: true });
    expect(reply.diffText).toContain('--- a/a.txt');
    expect(reply.diffText).toContain('+++ b/a.txt');
    expect(reply.diffText).not.toContain(directory);
    expect(reply.diffStats).toEqual({ fileCount: 2, addedLines: 2, deletedLines: 1 });
    expect(f.calls.some(c => c.at(-1) === '//depot/asset.uasset#1')).toBe(false);
  });
  it.each([undefined, [], ['...'], ['.'], ['./...']])('reads opened files without scanning the workspace for %j', async files => {
    const f = await fixture();
    const record = { action: 'edit', depotFile: '//depot/a.txt' };
    const execP4 = vi.fn<ExecP4>((args, options) => args[0] === 'opened' ? Promise.resolve([record]) : f.exec(args, options));
    const runner = createP4AtomicRunner({ execP4, authorizedRoot: directory });
    await expect(runner.execScoped({ directory, subcommand: 'status', files })).resolves.toMatchObject({
      ok: true, exitCode: 0, scope: 'opened', records: [record], messages: [], hint: expect.stringContaining('Assets/Scripts/...'),
    });
    expect(execP4.mock.calls.map(([args]) => args)).toEqual([['info'], ['opened', path.join(spec(directory), '...')]]);
  });

  it('returns the bound root and repo-relative opened paths using a batched depot mapping', async () => {
    const f = await fixture();
    await mkdir(path.join(directory, 'unity'));
    const local = { action: 'edit', depotFile: '//depot/a.txt', clientFile: path.join(directory, 'a.txt'), change: '0' };
    const nested = { action: 'delete', depotFile: '//depot/unity/old.txt', clientFile: '//dev/unity/old.txt', change: '42' };
    const unmapped = { action: 'edit', depotFile: '//depot/outside.txt', change: '42' };
    const execP4 = vi.fn<ExecP4>(async (args, options) => {
      if (args[0] === 'opened') return [local, nested, unmapped];
      if (args[0] === 'where') return [{ depotFile: nested.depotFile, path: path.join(directory, 'unity', 'old.txt') },
        { depotFile: unmapped.depotFile, path: path.join(root, 'outside.txt') }];
      return f.exec(args, options);
    });
    const runner = createP4AtomicRunner({ execP4, authorizedRoot: directory });
    await expect(runner.execScoped({ directory, subcommand: 'opened' })).resolves.toMatchObject({ workspaceRoot: directory, files: [
      { path: 'a.txt', depotFile: local.depotFile, action: 'edit', change: 'default' },
      { path: 'unity/old.txt', depotFile: nested.depotFile, action: 'delete', change: '42' },
    ] });
    expect(execP4.mock.calls.map(([args]) => args)).toEqual([
      ['info'], ['opened', path.join(spec(directory), '...')], ['where', nested.depotFile, unmapped.depotFile],
    ]);
  });

  it.each(['reopen', 'add', 'edit', 'delete', 'reconcile'] as const)('uses the default changelist for scoped %s', async subcommand => {
    const f = await fixture(['a.txt', 'b.txt']);
    const file = path.join(directory, 'a.txt');
    const execP4 = vi.fn<ExecP4>(async (args, options) => {
      if (args[0] === 'where') return [{ depotFile: '//depot/a.txt', path: file }];
      if (args[0] === 'reopen') return f.exec([...args.slice(0, 3), '//depot/a.txt'], options);
      if (args[0] === subcommand) return [];
      return f.exec(args, options);
    });
    const runner = createP4AtomicRunner({ execP4, authorizedRoot: directory });
    await expect(runner.execScoped({ directory, subcommand, changelist: 'default', files: ['a.txt'] }))
      .resolves.toMatchObject({ ok: true });
    const commands = execP4.mock.calls.map(([args]) => args);
    expect(commands.filter(([command]) => command === subcommand)).toEqual([
      [subcommand, ...(subcommand === 'reopen' ? ['-c', 'default'] : []), spec(file)],
    ]);
    expect(commands.some(([command]) => command === 'change' || command === 'describe')).toBe(false);
    if (subcommand === 'reopen') {
      expect(f.states.get('//depot/a.txt')?.change).toBe('default');
      expect(f.states.get('//depot/b.txt')?.change).toBe('7');
    }
  });

  it.each([
    { platform: 'win32', nullDevice: String.raw`\\.\nul` },
    { platform: 'darwin', nullDevice: '/dev/null' },
    { platform: 'linux', nullDevice: '/dev/null' },
  ])('uses internal diffs and noninteractive P4 commands with $platform helper settings', async ({ nullDevice }) => {
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const file = path.join(directory, 'a.txt');
    await writeFile(file, 'new\n');
    const previousNullDevice = Object.getOwnPropertyDescriptor(os, 'devNull')!;
    const helperEnv = { P4DIFF: nullDevice, P4DIFFUNICODE: nullDevice, P4EDITOR: nullDevice,
      P4PAGER: nullDevice, P4MERGE: nullDevice, P4MERGEUNICODE: nullDevice };
    const commands: string[][] = [];
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash('fixture executable'),
      env: { P4DIFF: 'external-diff', P4EDITOR: 'external-editor', P4PAGER: 'external-pager',
        P4MERGE: 'external-merge' }, writableRoots: [directory] } });
    const rootScope = path.join(spec(directory), '...');
    const expectedCommands = [
      { input: { subcommand: 'status', files: ['a.txt'] }, command: ['status', spec(file)] },
      { input: { subcommand: 'opened' }, command: ['opened', rootScope] },
      { input: { subcommand: 'changes' }, command: ['changes', '-m', '50', rootScope] },
      { input: { subcommand: 'describe', changelist: '42' }, command: ['describe', '-s', '42'] },
      { input: { subcommand: 'client' }, command: ['client', '-o', 'dev'] },
      { input: { subcommand: 'add', files: ['a.txt'] }, command: ['add', spec(file)] },
      { input: { subcommand: 'edit', files: ['a.txt'] }, command: ['edit', spec(file)] },
      { input: { subcommand: 'revert', files: ['a.txt'] }, command: ['revert', spec(file)] },
      { input: { subcommand: 'reconcile', files: ['a.txt'], preview: true }, command: ['reconcile', '-n', spec(file)] },
      { input: { subcommand: 'reconcile', files: ['a.txt'] }, command: ['reconcile', spec(file)] },
    ] as const;
    const launch = vi.mocked(spawn).mockImplementation((program, argv, options) => {
      expect(program).toBe(executable);
      expect(argv?.[0]).toBe('--no-script');
      expect(options!.env).toMatchObject(helperEnv);
      const args = p4Command(argv as string[]);
      const [command] = args;
      commands.push(args);
      if (command === 'info') return p4Child(JSON.stringify({ clientName: 'dev', userName: 'user', serverAddress: 'p4.example:1666' }));
      if (command === 'where') return p4Child(JSON.stringify({ path: file }));
      if (command === 'fstat') return p4Child(JSON.stringify({ depotFile: '//depot/a.txt', clientFile: file,
        action: 'edit', change: 'default', type: 'text', haveRev: '1' }));
      if (command === 'print') {
        const child = p4Child();
        child.stdin!.once('finish', async () => {
          await writeFile(path.join(String(options!.cwd), 'content'), 'old\n');
          child.stdout.end();
          child.stderr.end();
          child.emit('close', 0, null);
        });
        return child;
      }
      if (expectedCommands.some(expected => JSON.stringify(expected.command) === JSON.stringify(args))) return p4Child('');
      return p4Child('', 99_999, 'Execution Failed: ' + nullDevice, 1);
    });
    try {
      Object.defineProperty(os, 'devNull', { ...previousNullDevice, value: nullDevice });
      for (const files of [undefined, ['a.txt']]) {
        await expect(runner.execScoped({ directory, subcommand: 'diff', files })).resolves.toMatchObject({
          ok: true, exitCode: 0, stderr: '', stdout: expect.stringContaining('-old\n+new'),
          records: [expect.objectContaining({ path: 'a.txt', action: 'edit' })],
        });
        expect(commands.splice(0).map(([name]) => name)).toEqual(files ? ['info', 'where', 'fstat', 'print'] : ['info', 'fstat', 'print']);
      }
      for (const { input, command } of expectedCommands) {
        await expect(runner.execScoped({ directory, ...input, files: 'files' in input ? [...input.files] : undefined }))
          .resolves.toMatchObject({ ok: true, exitCode: 0 });
        expect(commands.pop()).toEqual(command);
        commands.length = 0;
      }
    } finally {
      Object.defineProperty(os, 'devNull', previousNullDevice);
      launch.mockReset();
    }
  });

  it('ignores heavy build directories for scoped status without hiding explicit targets', async () => {
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    await mkdir(path.join(directory, 'saga2_unity', 'Library'), { recursive: true });
    await writeFile(path.join(directory, 'saga2_unity', 'Library', 'foo.txt'), 'cache');
    const seen: { command: string; p4ignore?: string; rules?: string }[] = [];
    const runner = createP4AtomicRunner({ cli: { executable, sha256: hash('fixture executable'), env: {}, writableRoots: [directory] } });
    const launch = vi.mocked(spawn).mockImplementation((_program, argv, options) => {
      const args = p4Command(argv as string[]);
      const p4ignore = (options?.env as NodeJS.ProcessEnv | undefined)?.P4IGNORE;
      seen.push({ command: args[0], p4ignore, rules: p4ignore?.split(';')[0] && readFileSync(p4ignore.split(';')[0]!, 'utf8') });
      if (args[0] === 'info') return p4Child(JSON.stringify({ clientName: 'dev', userName: 'user', serverAddress: 'p4.example:1666' }));
      if (args[0] === 'where') return p4Child(JSON.stringify({ path: args.at(-1) }));
      return p4Child('');
    });
    try {
      await expect(runner.execScoped({ directory, subcommand: 'status', files: ['saga2_unity/...'] })).resolves.toMatchObject({ ok: true });
      expect(seen.at(-1)?.command).toBe('status');
      expect(seen.at(-1)?.rules).toContain('Library/**');
      seen.length = 0;
      await expect(runner.execScoped({ directory, subcommand: 'status', files: ['saga2_unity/Library/foo.txt'] })).resolves.toMatchObject({ ok: true });
      expect(seen.at(-1)?.rules).not.toContain('Library/**');
      seen.length = 0;
      await expect(runner.execScoped({ directory, subcommand: 'add', files: ['saga2_unity/Library/foo.txt'] })).resolves.toMatchObject({ ok: true });
      expect(seen.at(-1)?.p4ignore).toBeUndefined();
    } finally { launch.mockReset(); }
  });

  it('shows adds and reports binary and oversized files without a patch', async () => {
    const f = await fixture(['a.txt', 'asset.bin', 'big.txt']);
    f.states.get('//depot/a.txt')!.action = 'add';
    f.states.get('//depot/asset.bin')!.type = 'binary';
    f.base.set('//depot/big.txt', 'x'.repeat(1024 * 1024 + 1));
    await expect(f.runner.execScoped({ directory, subcommand: 'diff' })).resolves.toMatchObject({
      ok: true, stdout: expect.stringContaining('--- /dev/null'), skippedDiffs: [
        { path: 'asset.bin', binary: true }, { path: 'big.txt', truncated: true },
      ],
    });
    expect(f.calls.map(([command]) => command)).toEqual(['info', 'fstat', 'print']);
  });

  it.each(['a.txt', 'nested/...'])('runs P4 status for the explicit scope %s', async filespec => {
    const f = await fixture();
    await mkdir(path.join(directory, 'nested'));
    const file = path.join(directory, filespec);
    const execP4 = vi.fn<ExecP4>(async (args, options) => {
      if (args[0] === 'where') return [{ path: file }];
      if (args[0] === 'status') return [{ action: 'edit' }];
      return f.exec(args, options);
    });
    const runner = createP4AtomicRunner({ execP4, authorizedRoot: directory });
    await expect(runner.execScoped({ directory, subcommand: 'status', files: [filespec] })).resolves.toMatchObject({ ok: true, exitCode: 0, scope: 'files' });
    expect(execP4).toHaveBeenCalledWith(['where', spec(file)], expect.anything());
    expect(execP4).toHaveBeenCalledWith(['status', spec(file)], expect.anything());
    await expect(runner.execScoped({ directory, subcommand: 'status', files: ['nested/../...'] })).rejects.toThrow('Invalid workspace-relative file');
    await expect(runner.execScoped({ directory, subcommand: 'revert', files: ['nested/...'] })).rejects.toThrow('Invalid workspace-relative file');
  });

  it('finds only selected, existing unopened adds without changing the workspace', async () => {
    const f = await fixture();
    await addUnopenedFiles(f);
    f.unopened.set('missing.txt', { localFile: 'missing.txt', action: 'add', type: 'text' });
    await expect(f.runner.readUnopenedAdds({ directory, paths: ['a.txt', 'new.txt', 'edit.txt', 'missing.txt'] })).resolves.toEqual(['new.txt']);
    expect(f.calls.filter(([command]) => command === 'reconcile')).toEqual([expect.arrayContaining(['reconcile', '-n'])]);
    expect(f.calls.filter(([command]) => command === 'change' || command === 'shelve')).toEqual([]);
    expect(f.unopened.size).toBe(5);
  });

  it('scans and diffs unopened adds, edits and deletes without changing the workspace', async () => {
    const f = await fixture();
    await addUnopenedFiles(f);
    const scan = await f.runner.scanWorkspaceChanges({ directory, mode: 'reconcile', includeClient: true });
    expect(scan.p4Client).toBe('dev');
    expect(scan.files.map(file => [file.path, file.action, file.changelist])).toEqual([
      ['a.txt', 'edit', '7'], ['new.txt', 'add', null], ['edit.txt', 'edit', null],
      ['gone.txt', 'delete', null], ['skip.txt', 'add', null],
    ]);
    const added = await f.runner.readFileDiff({ directory, filePath: 'new.txt' });
    expect(added.diff).toContain('--- /dev/null');
    expect(added.diff).toContain('+local new.txt');
    const edited = await f.runner.readFileDiff({ directory, filePath: 'edit.txt' });
    expect(edited.diff).toContain('-base edit.txt');
    expect(edited.diff).toContain('+local edit.txt');
    const deleted = await f.runner.readFileDiff({ directory, filePath: 'gone.txt' });
    expect(deleted.diff).toContain('+++ /dev/null');
    expect(deleted.diff).toContain('-base gone.txt');
    expect(f.calls.filter(([command]) => command === 'reconcile').every(args => args.includes('-n'))).toBe(true);
    expect(f.calls.filter(([command]) => command === 'print').map(args => args.at(-1))).toEqual(['//depot/edit.txt#1', '//depot/gone.txt#1']);
    expect(f.unopened.size).toBe(4);
  });
  it('enrolls only selected unopened files and recovers a lost reconcile acknowledgment without replay', async () => {
    const f = await fixture();
    await addUnopenedFiles(f);
    const selected = ['a.txt', 'new.txt', 'edit.txt', 'gone.txt'];
    const runner = createP4AtomicRunner({ review: f.review, execP4: async (args, options) => {
      const response = await f.exec(args, options);
      if (args[0] === 'reconcile' && args[1] === '-c' && args.includes('-a')) throw new Error('lost reconcile response');
      return response;
    } });
    await expect(runner.prepareCl({ directory, paths: selected, jiraKey: 'DEV-8', description: 'Fix', allowReopenFromChangelists: [7] })).rejects.toThrow('lost reconcile response');
    expect(await f.readJournal()).toMatchObject({ pending: { step: 'open review files for add' } });
    await expect(f.prepare(['skip.txt'])).rejects.toThrow('Prepared file membership changed');
    expect(await f.prepare(selected)).toMatchObject({ changelist: 31, fileDigests: { 'gone.txt': null } });
    expect(f.calls.filter(([command, flag]) => command === 'reconcile' && flag === '-c')).toEqual([
      ['reconcile', '-c', '31', '-a', path.join(directory, 'new.txt')],
      ['reconcile', '-c', '31', '-e', path.join(directory, 'edit.txt')],
      ['reconcile', '-c', '31', '-d', path.join(directory, 'gone.txt')],
    ]);
    const { changelist } = await f.prepare(selected);
    f.base.set('//depot/new.txt@=' + changelist, 'local new.txt');
    f.base.set('//depot/edit.txt@=' + changelist, 'local edit.txt');
    await expect(f.runner.shelveForReview({ directory, changelist })).resolves.toMatchObject({ status: 'shelved' });
    expect(f.calls.filter(([command, flag]) => command === 'reconcile' && flag === '-n')).toEqual([
      ['reconcile', '-n', '-l', '-e', '-a', '-d', ...['edit.txt', 'gone.txt', 'new.txt'].map(name => path.join(directory, name))],
    ]);
    expect([...f.unopened.keys()]).toEqual(['skip.txt']);
    expect(selected.map(name => f.states.get('//depot/' + name)?.change)).toEqual(['31', '31', '31', '31']);
  });
  it('creates a numbered change, moves only selected files and reads its durable identity on retry', async () => {
    const f = await fixture(['a.txt', 'b.txt']);
    expect(await f.prepare(['b.txt'])).toEqual({ changelist: 31, fileDigests: { 'b.txt': hash('review') } });
    expect(await f.prepare(['b.txt'])).toMatchObject({ changelist: 31 });
    expect(f.states.get('//depot/a.txt')!.change).toBe('7');
    expect(f.calls.filter(c => c[0] === 'change' && c[1] === '-i')).toHaveLength(1);
  });
  it('prepares and shelves opened files without reconciling unrelated workspace changes', async () => {
    const f = await fixture(['a.txt', 'other.txt']);
    Object.assign(f.states.get('//depot/other.txt')!, { type: 'text+l', otherOpen: '1', otherOpen0: 'other@client' });
    f.states.set('//depot/invalid.txt', { depotFile: '//depot/invalid.txt', clientFile: path.join(root, 'invalid.txt'),
      action: 'edit', type: 'text', change: '7' });
    const reconcileCommands: string[][] = [];
    const runner = createP4AtomicRunner({ review: f.review, execP4: async (args, options) => {
      if (args[0] === 'reconcile') {
        reconcileCommands.push(args);
        throw new P4CliDiagnostic('Unrelated file locked', undefined, 'P4_FILE_LOCKED');
      }
      return f.exec(args, options);
    } });
    const { changelist, fileDigests } = await runner.prepareCl({ directory, paths: ['a.txt'], jiraKey: 'DEV-8', description: 'Fix',
      allowReopenFromChangelists: [7] });
    const baseline = await runner.readReviewBaseline({ directory });
    expect(baseline?.files.map(file => file.path).sort()).toEqual(['a.txt', 'other.txt']);
    await expect(runner.captureReviewChanges({ directory }, baseline!, [changelist])).resolves.toMatchObject({
      selectedFiles: [{ path: 'a.txt' }],
    });
    await expect(runner.shelveForReview({ directory, changelist, checkedDigests: fileDigests })).resolves.toMatchObject({ status: 'shelved' });
    expect(reconcileCommands).toEqual([]);
  });

  it.each(['same run', 'new run'] as const)('recovers after reopening but before the baseline is written in a %s', async mode => {
    const f = await fixture();
    const request = { directory, paths: ['a.txt'], jiraKey: 'DEV-8', description: 'Fix' };
    const failing = createP4AtomicRunner({ review: f.review, execP4: async (args, options) => {
      if (args[0] === 'fstat' && args[1] === '-Ro' && !args.includes('-e') && args.at(-1)?.endsWith('...')) {
        throw new Error('Interrupted before baseline');
      }
      return f.exec(args, options);
    } });
    await expect(failing.prepareCl({ ...request, allowReopenFromChangelists: [7] })).rejects.toThrow('Interrupted before baseline');
    expect(await f.runner.readReviewGeneration({ directory })).toMatchObject({ changelist: 31, pending: false, baseline: undefined });
    expect(f.states.get('//depot/a.txt')?.change).toBe('31');
    expect(await f.runner.shelveForReview({ directory, changelist: 31 })).toMatchObject({ status: 'blocked' });
    const newRun = mode === 'new run';
    const runner = newRun ? createP4AtomicRunner({ review: { ...f.review, id: 'review-2' }, execP4: f.exec }) : f.runner;
    if (newRun) await expect(runner.prepareCl(request)).rejects.toMatchObject({ code: 'P4_CROSS_CL_CONFLICT' });
    const { changelist } = await runner.prepareCl({ ...request, ...(newRun ? { allowReopenFromChangelists: [31] } : {}) });
    expect(changelist).toBe(newRun ? 32 : 31);
    expect(f.calls.filter(([command]) => command === 'reopen')).toHaveLength(newRun ? 2 : 1);
    expect(f.calls.filter(([command, flag]) => command === 'change' && flag === '-i')).toHaveLength(newRun ? 2 : 1);
    await expect(runner.shelveForReview({ directory, changelist })).resolves.toMatchObject({ status: 'shelved' });
    expect(f.calls.some(([command]) => command === 'reconcile')).toBe(false);
  });

  it.each([
    ['unauthorized file', 'Prepared changelist changed'],
    ['exclusive lock', 'a.txt is locked by another client'],
    ['changed bytes', 'Changelist files differ from the prepared workspace'],
  ] as const)('blocks shelving when the prepared CL has %s', async (condition, blocker) => {
    const f = await fixture(['a.txt', 'other.txt']);
    const { changelist } = await f.prepare(['a.txt']);
    if (condition === 'unauthorized file') f.states.get('//depot/other.txt')!.change = String(changelist);
    if (condition === 'exclusive lock') Object.assign(f.states.get('//depot/a.txt')!, { type: 'text+l', otherOpen: '1' });
    if (condition === 'changed bytes') {
      await writeFile(path.join(directory, 'a.txt'), 'changed after prepare');
      await expect(f.prepare(['a.txt'])).rejects.toThrow(blocker);
    }
    await expect(f.runner.shelveForReview({ directory, changelist })).resolves.toMatchObject({ status: 'blocked', changelist, blocker });
    expect(f.calls.some(([command]) => command === 'shelve' || command === 'reconcile')).toBe(false);
  });

  it('captures host-bound changes relative to the original workspace and distinguishes neighboring CLs', async () => {
    const f = await fixture(['a.txt', 'other.txt']);
    const { changelist } = await f.prepare(['a.txt']);
    const baseline = await f.runner.readReviewBaseline({ directory });
    expect(baseline?.authorizedPaths).toEqual(['a.txt']);
    await writeFile(path.join(directory, 'a.txt'), 'authorized change');
    await writeFile(path.join(directory, 'other.txt'), 'unrelated change');
    const evidence = await f.runner.captureReviewChanges({ directory }, baseline!, [changelist]);
    expect(evidence.selectedFiles.map(file => file.path)).toEqual(['a.txt']);
    expect(evidence.fileDigests['other.txt']).toBe(hash('unrelated change'));
    expect(evidence.diffText).toContain('b/a.txt');
    expect(evidence.diffText).not.toContain('unrelated change');
  });
  it('reconciles lost reopen acknowledgment from exact membership without replay', async () => {
    const f = await fixture();
    const runner = createP4AtomicRunner({ review: f.review, execP4: async (args, options) => {
      const answer = await f.exec(args, options);
      if (args[0] === 'reopen') throw new Error('lost response');
      return answer;
    } });
    await expect(runner.prepareCl({ directory, paths: ['a.txt'], jiraKey: 'DEV-8', description: 'Fix', allowReopenFromChangelists: [7] })).rejects.toThrow('lost response');
    expect(await f.prepare()).toMatchObject({ changelist: 31 });
    expect(f.calls.filter(c => c[0] === 'reopen')).toHaveLength(1);
    expect(await f.readJournal()).toMatchObject({ last: { step: 'reopen review files', outcome: 'reconciled' } });
  });
  it('records unknown change creation and aborts in-flight when authorization expires, without allocating a duplicate', async () => {
    const f = await fixture();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let current = true;
    let sent!: (signal: AbortSignal) => void;
    const started = new Promise<AbortSignal>(resolve => { sent = resolve; });
    const runner = createP4AtomicRunner({ review: f.review, isCurrent: () => current, execP4: async (args, options) => {
      if (args[0] !== 'change' || args[1] !== '-i') return f.exec(args, options);
      const signal = options.signal!;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        sent(signal);
      });
    } });
    const attempt = expect(runner.prepareCl({ directory, paths: ['a.txt'], jiraKey: 'DEV-8', description: 'Fix', allowReopenFromChangelists: [7] })).rejects.toThrow('expired');
    const signal = await started;
    current = false;
    await vi.advanceTimersByTimeAsync(50);
    await attempt;
    expect(signal.aborted).toBe(true);
    expect(await f.readJournal()).toMatchObject({ pending: { step: 'create review CL' } });
    await expect(f.prepare()).rejects.toThrow('Unresolved P4 command');
    expect(f.calls.some(c => c[0] === 'change' && c[1] === '-i')).toBe(false);
  });
  it.each(['../other', 'folder/../other', '//other/depot', '...', 'bad*'])('rejects unsafe filespec %s before a write', async name => {
    const f = await fixture();
    await expect(f.prepare([name])).rejects.toThrow('Invalid workspace-relative file');
    expect(f.calls.some(c => c[0] === 'change')).toBe(false);
  });
  it('detects directory replacement and refuses a junction prior to reading its file', async () => {
    const folder = path.join(directory, 'folder'), outside = path.join(root, 'outside');
    await mkdir(folder);
    await mkdir(outside);
    await writeFile(path.join(folder, 'file'), 'authorized');
    await writeFile(path.join(outside, 'file'), 'external');
    const fs = await bindWorkspace(directory);
    expect(await fs.digest('folder/file')).toBe(hash('authorized'));
    await rename(folder, path.join(directory, 'old'));
    await symlink(outside, folder, 'junction');
    await expect(fs.digest('folder/file')).rejects.toThrow('Unsafe workspace path');
    await rename(directory, path.join(root, 'original'));
    await mkdir(directory);
    await expect(fs.assertRoot()).rejects.toThrow('Workspace directory changed');
    expect(containsPath(directory, path.join(root, 'Client', 'file'))).toBe(process.platform === 'win32');
  });
  it('rejects a file whose bytes change while its descriptor is open', async () => {
    const f = await fixture();
    const workspace = await bindWorkspace(directory);
    await expect(workspace.withFile('a.txt', async handle => {
      expect(await handle.readFile('utf8')).toBe('review');
      await writeFile(f.states.get('//depot/a.txt')!.clientFile, 'edit during read');
    })).rejects.toThrow('Workspace file changed during read');
  });
  it('pins an executable digest and rejects an executable anywhere in the larger authorized workspace', async () => {
    const leaf = path.join(directory, 'leaf'), local = path.join(directory, 'p4.exe');
    await mkdir(leaf);
    await writeFile(local, 'fake', { mode: 0o700 });
    const profile = { executable: local, sha256: hash('fake'), env: {}, writableRoots: [directory] };
    await expect(trustedExecutable(profile, leaf)).rejects.toThrow('inside writable workspace');
    const executable = path.join(root, 'p4.exe');
    await writeFile(executable, 'fake', { mode: 0o700 });
    expect(await trustedExecutable({ ...profile, executable }, leaf)).toBe(executable);
    await writeFile(executable, 'modified');
    await expect(trustedExecutable({ ...profile, executable }, leaf)).rejects.toThrow('identity mismatch');
  });
  it('only shelves a host-prepared CL and never overwrites an existing shelf', async () => {
    const f = await fixture();
    expect(await f.runner.shelveForReview({ directory, changelist: 7 })).toMatchObject({ status: 'blocked' });
    const { changelist } = await f.prepare();
    f.shelves.set(changelist, [{ ...f.states.get('//depot/a.txt')! }]);
    expect(await f.runner.shelveForReview({ directory, changelist })).toMatchObject({ status: 'blocked', blocker: 'Changelist already has a shelf' });
    expect(f.calls.some(c => c[0] === 'shelve')).toBe(false);
  });

  it('includes the specific Perforce diagnostic when a conflict blocks shelving', async () => {
    const f = await fixture();
    const { changelist } = await f.prepare();
    f.states.get('//depot/a.txt')!.unresolved = '1';
    expect(await f.runner.shelveForReview({ directory, changelist })).toMatchObject({
      status: 'blocked', changelist, blocker: 'Resolve pending Perforce conflicts before review: a.txt', code: 'P4_UNRESOLVED_CONFLICT', errorDetails: { cause: { conflictingPaths: ['a.txt'] } },
    });
    expect(f.calls.some(([command]) => command === 'shelve')).toBe(false);
  });
  it('returns the verified immutable snapshot once and blocks byte changes without reshelving', async () => {
    const f = await fixture();
    const { changelist } = await f.ready();
    expect(await f.runner.shelveForReview({ directory, changelist })).toMatchObject({ status: 'shelved',
      diffStats: { fileCount: 1, addedLines: 0, deletedLines: 0 } });
    f.base.set('//depot/a.txt', 'other shelf');
    expect(await f.runner.shelveForReview({ directory, changelist })).toMatchObject({ status: 'blocked', blocker: 'Shelf bytes differ: a.txt' });
    expect(f.calls.filter(c => c[0] === 'shelve')).toHaveLength(1);
  });
  it.each(['text', 'unicode', 'utf8+l'])('verifies a %s shelf printed with CRLF against local LF bytes', async type => {
    const f = await fixture();
    const local = 'x'.repeat(64 * 1024 - 1) + '\nUnicode \u00e9\nstandalone\r';
    const file = f.states.get('//depot/a.txt')!;
    file.type = type;
    await writeFile(file.clientFile, local);
    const { changelist } = await f.prepare();
    f.base.set(file.depotFile + '@=' + changelist, local.replaceAll('\n', '\r\n'));
    await expect(f.runner.shelveForReview({ directory, changelist })).resolves.toMatchObject({
      status: 'shelved', fileDigests: { 'a.txt': hash(local) },
    });
    await expect(f.runner.shelveForReview({ directory, changelist })).resolves.toMatchObject({ status: 'shelved' });
    expect(f.calls.filter(([command]) => command === 'shelve')).toHaveLength(1);
  });

  it('publishes and reverts a Unicode file whose shelf export adds a UTF-8 BOM and CRLF', async () => {
    const f = await fixture();
    const file = f.states.get('//depot/a.txt')!;
    file.type = 'unicode';
    await setRevertActions(f, { 'a.txt': 'edit' });
    const local = '中文内容\n下一行\n';
    await writeFile(file.clientFile, local);
    f.base.set(file.depotFile + '@=31', '\ufeff' + local.replaceAll('\n', '\r\n'));
    const input = await prepareRevert(f);
    expect(await f.runner.readReviewGeneration({ directory })).toMatchObject({
      shelf: { digests: { 'a.txt': hash(local) } },
    });
    await expect(f.runner.revertAfterShelve(input)).resolves.toEqual({ status: 'reverted', revertedCount: 1 });
  });

  it('uses the same review digest for a CRLF workspace and LF shelf and submitted revision', async () => {
    const f = await fixture(['a.txt', 'b.txt']);
    const local = 'review\r\n';
    const expectedDigests = { 'a.txt': hash('review\n'), 'b.txt': hash('review\n') };
    for (const name of Object.keys(expectedDigests)) {
      await writeFile(path.join(directory, name), local);
      f.base.set('//depot/' + name, 'review\n');
    }
    const prepared = await f.prepare();
    expect(prepared.fileDigests).toEqual(expectedDigests);
    const baseline = await f.runner.readReviewBaseline({ directory });
    expect(baseline?.fileDigests).toEqual({ 'a.txt': hash(local), 'b.txt': hash(local) });
    const captured = await f.runner.captureReviewChanges({ directory }, baseline!, [prepared.changelist]);
    expect(captured.fileDigests).toEqual(baseline?.fileDigests);
    await expect(f.runner.inspectWorkspace({ directory, includeDiff: true })).resolves.toMatchObject({
      diffStats: { fileCount: 2, addedLines: 0, deletedLines: 0 }, fileDigests: expectedDigests,
    });
    const shelf = await f.runner.shelveForReview({ directory, changelist: prepared.changelist, checkedDigests: captured.fileDigests });
    expect(shelf).toMatchObject({ status: 'shelved', fileDigests: expectedDigests });
    if (shelf.status !== 'shelved') throw new Error(shelf.blocker);
    f.review.submitted = { changelist: 20, shelfRevision: shelf.shelfRevision };
    const modified = 'review\r\nnew local work\r\n';
    await writeFile(path.join(directory, 'b.txt'), modified);
    const result = await f.runner.cleanupAfterSubmit({ directory, changelist: prepared.changelist, submittedChangelist: 20, expectedDigests });
    expect(result).toMatchObject({ status: 'completed', preservedFiles: ['b.txt'] });
    const [backup] = await readdir(result.backupDir!);
    expect(await readFile(path.join(result.backupDir!, backup), 'utf8')).toBe(modified);
    expect(await readFile(path.join(directory, 'b.txt'), 'utf8')).toBe(modified);
    expect(await readFile(path.join(directory, 'a.txt'), 'utf8')).toBe(local);
  });

  it.each([
    { type: 'text', local: Buffer.from('data\n'), printed: Buffer.from('date\r\n') },
    { type: 'text', local: Buffer.from('data\rnext\n'), printed: Buffer.from('datanext\r\n') },
    { type: 'text', local: Buffer.from([0x80, 0x0a]), printed: Buffer.from([0x81, 0x0d, 0x0a]) },
    { type: 'binary+l', local: Buffer.from('data\n'), printed: Buffer.from('data\r\n') },
    { type: 'binary', local: Buffer.from('\ufeffdata\n'), printed: Buffer.from('data\n') },
    { type: 'utf16', local: Buffer.from('\ufeffdata\n', 'utf16le'), printed: Buffer.from('\ufeffdata\r\n', 'utf16le') },
  ])('rejects non-equivalent $type shelf bytes', async ({ type, local, printed }) => {
    const f = await fixture();
    const file = f.states.get('//depot/a.txt')!;
    file.type = type;
    await writeFile(file.clientFile, local);
    const { changelist } = await f.prepare();
    f.base.set(file.depotFile + '@=' + changelist, printed);
    await expect(f.runner.shelveForReview({ directory, changelist })).resolves.toMatchObject({
      status: 'blocked', changelist, blocker: 'Shelf bytes differ: a.txt', code: 'P4_COMMAND_FAILED',
    });
  });

  it('blocks foreign server, mismatched submission receipt and unrelated empty CLs', async () => {
    const f = await fixture();
    const input = await f.ready();
    expect(await f.runner.cleanupAfterSubmit({ ...input, changelist: 7 })).toMatchObject({ status: 'blocked' });
    expect(await f.runner.cleanupAfterSubmit({ ...input, submittedChangelist: 21 })).toMatchObject({ status: 'blocked', submittedChangelist: 20 });
    f.who.serverAddress = 'other:1666';
    expect(await f.runner.cleanupAfterSubmit(input)).toMatchObject({ status: 'blocked' });
    expect(f.shelves.has(input.changelist)).toBe(true);
    expect(f.calls.some(c => ['revert', 'sync'].includes(c[0]) || c[1] === '-d')).toBe(false);
  });
  it('records the move pair and blocks before clearing any member', async () => {
    const f = await fixture(['a.txt', 'b.txt', 'c.txt']);
    Object.assign(f.states.get('//depot/a.txt')!, { movedFile: '//depot/b.txt' });
    const input = await f.ready();
    const result = await f.runner.cleanupAfterSubmit(input);
    expect(result).toMatchObject({ status: 'blocked', blocker: [{ file: 'a.txt' }] });
    expect(await f.readJournal()).toMatchObject({ cleanup: expect.arrayContaining([{ path: 'a.txt', originalMovedFile: '//depot/b.txt',
      originalAction: 'edit', depotFile: '//depot/a.txt', digest: hash('review'), have: 1, target: 2 }]) });
    expect(f.calls.some(c => c[0] === 'revert')).toBe(false);
  });
  it('backs up and opens drift first, ignores spoofed continuation descriptions and retains the shelf without atomic disposal', async () => {
    const f = await fixture(['a.txt', 'b.txt']);
    const input = await f.ready();
    f.changes.set(10, 'Meka continuation for review CL 31');
    await writeFile(path.join(directory, 'b.txt'), 'new work');
    const receipt = await f.runner.cleanupAfterSubmit(input);
    expect(receipt).toMatchObject({ status: 'completed', shelfRetained: true, submittedChangelist: 20, preservedFiles: ['b.txt'], continuationCl: 32 });
    const backup = (await readdir(receipt.backupDir!))[0];
    expect(await readFile(path.join(receipt.backupDir!, backup), 'utf8')).toBe('new work');
    expect(await readFile(path.join(directory, 'b.txt'), 'utf8')).toBe('new work');
    expect(f.calls.find(c => c[0] === 'revert')?.at(-1)).toBe(path.join(directory, 'b.txt'));
    expect(f.shelves.has(input.changelist)).toBe(true);
    expect(f.changes.has(10)).toBe(true);
    expect(await f.runner.cleanupAfterSubmit(input)).toMatchObject({ status: 'completed', shelfRetained: true, continuationCl: 32 });
    expect(f.calls.filter(c => c[0] === 'change' && c[1] === '-i')).toHaveLength(2);
    expect(f.calls.some(c => c[1] === '-d')).toBe(false);
  });
  it('reconciles a lost continuation acknowledgment without replay and stops untouched files on unknown outcome', async () => {
    const f = await fixture(['a.txt', 'b.txt']);
    const input = await f.ready();
    await writeFile(path.join(directory, 'b.txt'), 'after review');
    const runner = createP4AtomicRunner({ review: f.review, execP4: async (args, options) => {
      const value = await f.exec(args, options);
      if (args[0] === 'edit') throw new Error('Lost response after server applied edit');
      return value;
    } });
    expect(await runner.cleanupAfterSubmit(input)).toMatchObject({ status: 'blocked', continuationCl: 32, blocker: [{ file: 'b.txt' }] });
    expect(f.states.get('//depot/a.txt')!.change).toBe('31');
    expect(await f.readJournal()).toMatchObject({ pending: { step: 'open continuation b.txt' } });
    expect(await f.runner.cleanupAfterSubmit(input)).toMatchObject({ status: 'completed', shelfRetained: true, preservedFiles: ['b.txt'] });
    expect(f.calls.filter(c => c[0] === 'edit')).toHaveLength(1);
  });
  it('takes over a dead-process lock and reconciles its journal before any resend', async () => {
    const f = await fixture();
    const runner = createP4AtomicRunner({ review: f.review, execP4: async (args, options) => {
      const result = await f.exec(args, options);
      if (args[0] === 'reopen') throw new Error('Crash after sending');
      return result;
    } });
    await expect(runner.prepareCl({ directory, paths: ['a.txt'], jiraKey: 'DEV-8', description: 'Fix', allowReopenFromChangelists: [7] })).rejects.toThrow('Crash');
    const file = (await readdir(f.review.journalDirectory)).find(name => name.endsWith('.json'))!;
    await writeFile(path.join(f.review.journalDirectory, file + '.lock'), JSON.stringify({ pid: 543210, createdAt: Date.now() - 1000 }));
    const kill = vi.spyOn(process, 'kill').mockImplementationOnce(() => { throw Object.assign(new Error('dead'), { code: 'ESRCH' }); });
    try { expect(await f.prepare()).toMatchObject({ changelist: 31 }); }
    finally { kill.mockRestore(); }
    expect(f.calls.filter(c => c[0] === 'reopen')).toHaveLength(1);
    expect(await f.readJournal()).toMatchObject({ last: { step: 'reopen review files', outcome: 'reconciled' } });
  });

  it.each([
    { liveStart: 2_000, recovered: true },
    { liveStart: 1_000, recovered: false },
    { liveStart: undefined, recovered: false },
  ])('recovers a lock only when the live PID is known to have been reused ($liveStart)', async ({ liveStart, recovered }) => {
    const f = await fixture();
    const pid = 543210;
    await f.prepare();
    const journal = (await readdir(f.review.journalDirectory)).find(name => name.endsWith('.json'))!;
    const lock = path.join(f.review.journalDirectory, journal + '.lock');
    const recorded = { pid, createdAt: 1_500, startedAtMs: 1_000 };
    await writeFile(lock, JSON.stringify(recorded));
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const ps = vi.mocked(execFile);
    if (process.platform === 'win32') {
      vi.mocked(readProcessStartTimes).mockResolvedValueOnce(new Map(liveStart === undefined ? [] : [[pid, liveStart]]));
    } else {
      ps.mockClear();
      ps.mockImplementation((...args) => {
        const callback = args.at(-1) as (error: null, stdout: string) => void;
        callback(null, liveStart === undefined ? '' : new Date(liveStart).toUTCString().replace(/ GMT$/, ''));
        return {} as ReturnType<typeof execFile>;
      });
    }
    try {
      if (recovered) await expect(f.prepare()).resolves.toMatchObject({ changelist: 31 });
      else await expect(f.prepare()).rejects.toThrow('P4 review journal is in use');
      expect(kill).toHaveBeenCalledWith(pid, 0);
      if (process.platform !== 'win32') {
        expect(ps).toHaveBeenCalledWith(expect.stringMatching(/^\/(?:usr\/)?bin\/ps$/),
          ['-p', String(pid), '-o', 'lstart='], expect.objectContaining({ env: { LC_ALL: 'C', TZ: 'UTC' } }), expect.any(Function));
      }
      expect(JSON.parse(await readFile(lock, 'utf8'))).toEqual(recorded);
      expect(f.calls.filter(args => args[0] === 'change' && args[1] === '-i')).toHaveLength(1);
    } finally {
      kill.mockRestore();
      if (process.platform !== 'win32') ps.mockReset();
    }
  });

  it('rejects a journal in a sibling writable root before creating the directory', async () => {
    const f = await fixture();
    const sibling = path.join(root, 'sibling');
    await mkdir(sibling);
    const journalDirectory = path.join(sibling, 'private', 'journal');
    const runner = createP4AtomicRunner({
      execP4: f.exec,
      cli: { executable: '', sha256: '', env: {}, writableRoots: [sibling] },
      review: { ...f.review, journalDirectory },
    });
    await expect(runner.prepareCl({ directory, paths: ['a.txt'], jiraKey: 'DEV-8', description: 'Fix', allowReopenFromChangelists: [7] }))
      .rejects.toThrow('P4 review data inside writable workspace');
    expect(await readdir(sibling)).toEqual([]);
    expect(f.calls.some(args => args[0] === 'change' && args[1] === '-i')).toBe(false);
  });
  it('rejects a journal beneath an uncreated registered workspace resolved via its existing ancestor', async () => {
    const f = await fixture();
    const actual = path.join(root, 'projects');
    const alias = path.join(root, 'alias');
    await mkdir(actual);
    await symlink(actual, alias, 'junction');
    const runner = createP4AtomicRunner({
      execP4: f.exec,
      cli: { executable: '', sha256: '', env: {}, writableRoots: [path.join(alias, 'future', 'sibling')] },
      review: { ...f.review, journalDirectory: path.join(actual, 'future', 'sibling', 'journal') },
    });
    await expect(runner.prepareCl({ directory, paths: ['a.txt'], jiraKey: 'DEV-8', description: 'Fix', allowReopenFromChangelists: [7] }))
      .rejects.toThrow('P4 review data inside writable workspace');
    expect(await readdir(actual)).toEqual([]);
    expect(f.calls.some(args => args[0] === 'change' && args[1] === '-i')).toBe(false);
  });
  it.each(['journal', 'backups'])('refuses to create %s when a junction replaces the parent after preflight', async name => {
    const writableRoots = await snapshotWritableRoots([directory]);
    const parent = path.join(root, 'private');
    await mkdir(parent);
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let checks = 0;
    const stat = vi.mocked(lstat);
    stat.mockImplementation((async (target, options) => {
      const info = await fs.lstat(target, options);
      if (target === parent && ++checks === 2) {
        await rename(parent, path.join(root, 'original'));
        await symlink(directory, parent, 'junction');
      }
      return info;
    }) as typeof lstat);
    const work = vi.fn(async () => undefined);
    try {
      await expect(withPrivateReviewDirectory(path.join(parent, name), writableRoots, true, work)).rejects.toThrow();
    } finally { stat.mockReset(); }
    expect(checks).toBeGreaterThanOrEqual(2);
    expect(work).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  });
  it('keeps creation on the anchored directory if an ancestor is replaced during a write', async () => {
    const parent = path.join(root, 'private');
    const anchored = path.join(parent, 'journal');
    const writableRoots = await snapshotWritableRoots([directory]);
    const write = withPrivateReviewDirectory(anchored, writableRoots, true, async files => {
      const moved = path.join(root, 'original');
      if (process.platform === 'win32') {
        await expect(rename(parent, moved)).rejects.toThrow();
      } else {
        await rename(parent, moved);
        await symlink(directory, parent, 'junction');
      }
      await files.write('review.json', send => send(Buffer.from('private')));
    });
    if (process.platform === 'win32') {
      await write;
      expect(await readFile(path.join(anchored, 'review.json'), 'utf8')).toBe('private');
    } else {
      await expect(write).rejects.toThrow();
    }
    expect(await readdir(directory)).toEqual([]);
  });
  it('rejects modified shelf versions before any cleanup and passes the pinned version to atomic disposal', async () => {
    const f = await fixture();
    let shelfVersion = 'server-version';
    const dispose = vi.fn<NonNullable<P4ReviewBinding['shelfVersions']>['disposeAtomically']>(async ({ receipt, expectedServerVersion }) => {
      expect(receipt).toMatchObject({ changelist: 31, submittedChangelist: 20, identity: { server: 'p4-1|p4.example:1666', client: 'dev', owner: 'user' } });
      expect(receipt.shelf?.version).toBe(f.review.submitted?.shelfRevision);
      expect(expectedServerVersion).toBe('server-version');
      f.shelves.delete(31);
      f.changes.delete(31);
    });
    f.review.shelfVersions = { readVersion: async () => shelfVersion, disposeAtomically: dispose };
    const input = await f.ready();
    shelfVersion = 'newer-version';
    expect(await f.runner.cleanupAfterSubmit(input)).toMatchObject({ status: 'blocked', blocker: [{ reason: 'Shelved version differs from review receipt' }] });
    expect(f.calls.some(c => c[0] === 'revert')).toBe(false);
    expect(dispose).not.toHaveBeenCalled();
    shelfVersion = 'server-version';
    expect(await f.runner.cleanupAfterSubmit(input)).toMatchObject({ status: 'completed' });
    expect(await f.runner.cleanupAfterSubmit(input)).toMatchObject({ status: 'completed' });
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  it('retains the newer shelf when the server rejects the atomic version check after final validation', async () => {
    const f = await fixture();
    f.review.shelfVersions = {
      readVersion: async () => 'saved-version',
      disposeAtomically: async () => { throw new P4WriteRejected('Shelf version changed during disposal'); },
    };
    const input = await f.ready();
    expect(await f.runner.cleanupAfterSubmit(input)).toMatchObject({ status: 'blocked', blocker: [{ reason: 'Shelf version changed during disposal' }] });
    expect(f.shelves.has(input.changelist)).toBe(true);
    expect(f.changes.has(input.changelist)).toBe(true);
  });
  it('keeps a verified local backup when submitted bytes do not match the snapshot', async () => {
    const f = await fixture();
    const input = await f.ready();
    await writeFile(path.join(directory, 'a.txt'), 'local edit');
    const runner = createP4AtomicRunner({ review: f.review, execP4: async (args, options) => {
      if (args[0] === 'print' && args.at(-1)?.endsWith('@=20')) {
        await writeFile(args[3], 'different submitted bytes');
        return [];
      }
      return f.exec(args, options);
    } });
    expect(await runner.cleanupAfterSubmit(input)).toMatchObject({ status: 'blocked', blocker: [{ file: 'a.txt', reason: 'Submitted bytes differ from review snapshot' }] });
    const backup = (await f.readJournal()).backups[0];
    expect(await readFile(backup.path, 'utf8')).toBe('local edit');
    expect(f.calls.some(c => c[0] === 'revert')).toBe(false);
  });
});

it('reuses the same changelist and publishes a new shelf revision to the same Swarm review', async () => {
  const f = await fixture();
  f.review.runRevision = 1;
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/api/v9/reviews') return Response.json({ reviews: [] });
    if (pathname === '/api/v9/reviews/55/changes/') {
      expect(String(init?.body)).toBe('change=31&mode=replace');
      return new Response(null, { status: 204 });
    }
    return Response.json({ review: { id: 55, changes: [31], state: 'needsReview', pending: true } });
  });
  vi.stubGlobal('fetch', fetch);
  const { changelist } = await f.prepare();
  const request = { directory, changelist, ensureSwarmReview: true };
  const initial = await f.runner.shelveForReview(request);
  expect(initial).toMatchObject({ status: 'shelved', reviewId: '55' });
  f.review.runRevision = 2;
  const file = 'a.txt';
  await writeFile(path.join(directory, file), 'second');
  f.base.set('//depot/' + file + '@=31', 'second');
  await expect(f.runner.prepareCl({ directory, paths: [file], jiraKey: 'DEV-8', description: 'second', reuseChangelist: changelist }))
    .resolves.toEqual({ changelist, fileDigests: { [file]: hash('second') } });
  await expect(f.runner.shelveForReview(request)).resolves.toMatchObject({ status: 'blocked', blocker: expect.stringContaining('replacing') });
  const replacement = { ...request, replaceShelf: true, existingReviewId: '55' };
  const result = await f.runner.shelveForReview(replacement);
  expect(result).toMatchObject({ status: 'shelved', reviewId: '55', reviewUrl: 'https://p4swarm.xindong.com/reviews/55', fileDigests: { [file]: hash('second') } });
  expect(result).not.toMatchObject({ shelfRevision: 'shelfRevision' in initial ? initial.shelfRevision : undefined });
  expect(await f.runner.shelveForReview(replacement)).toEqual(result);
  expect(f.calls.filter(args => args[0] === 'change' && args[1] === '-i')).toHaveLength(1);
  expect(f.calls.filter(args => args[0] === 'shelve')).toEqual([
    ['shelve', '-c', '31', '-Af', '//depot/a.txt'], ['shelve', '-r', '-c', '31', '-Af'],
  ]);
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
});

it('adopts a host-authorized pending changelist with an existing shelf and surfaces Swarm auth failure', async () => {
  const f = await fixture();
  const row = f.states.get('//depot/a.txt')!;
  f.shelves.set(7, [{ ...row }]);
  const input = { directory, paths: ['a.txt'], jiraKey: 'DEV-8', description: 'review', reuseChangelist: 7 };
  await expect(f.runner.prepareCl(input)).rejects.toThrow('Changelist reuse is not authorized');
  f.review.authorizedReuseChangelist = 7;
  await expect(f.runner.prepareCl(input)).resolves.toMatchObject({ changelist: 7 });
  const fetch = vi.fn(async () => new Response('private payload', { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  await expect(f.runner.shelveForReview({ directory, changelist: 7, replaceShelf: true, ensureSwarmReview: true })).resolves.toMatchObject({
    status: 'blocked', changelist: 7, blocker: expect.stringContaining('Swarm rejected the P4 credentials or review permissions'), code: 'P4_AUTH_REQUIRED',
  });
  expect(f.calls.filter(args => args[0] === 'shelve')).toEqual([['shelve', '-r', '-c', '7', '-Af']]);
  expect(f.calls.some(args => args[0] === 'change' && args[1] === '-i')).toBe(false);
});

it('refuses to replace a shelf containing a file outside the approved scope', async () => {
  const f = await fixture();
  const { changelist } = await f.prepare();
  f.shelves.set(changelist, [{ ...f.states.get('//depot/a.txt')! }, { depotFile: '//depot/other.txt' }]);
  await expect(f.runner.shelveForReview({ directory, changelist, replaceShelf: true })).resolves.toMatchObject({
    status: 'blocked', blocker: 'Existing shelf contains files outside the review scope',
  });
  expect(f.calls.some(args => args[0] === 'shelve')).toBe(false);
});

describe('incremental shelf updates', () => {
  async function previousShelf(names: string[]) {
    const f = await fixture(names);
    f.review.authorizedReuseChangelist = 7;
    f.review.authorizedSwarmReviewId = '55';
    f.shelves.set(7, [{ ...f.states.get('//depot/a.txt')! }]);
    f.base.set('//depot/a.txt@=7', 'original shelf');
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      if (init?.method === 'POST') {
        expect(new URL(String(url)).pathname).toBe('/api/v9/reviews/55/changes/');
        return new Response(null, { status: 204 });
      }
      return Response.json({ review: { id: 55, state: 'needsReview', pending: true, changes: [7] } });
    });
    vi.stubGlobal('fetch', fetch);
    return { ...f, fetch };
  }

  function extend(paths: string[]) {
    return { directory, paths, jiraKey: 'DEV-8', description: 'Update', reuseChangelist: 7, reuseMode: 'extend' as const };
  }

  it('streams incremental filespecs and reverts only the selected file, preserving historical shelf and opened files', async () => {
    const f = await previousShelf(['a.txt', 'untouched.txt']);
    Object.assign(f.states.get('//depot/a.txt')!, { action: '', change: '' });
    const filename = '宝箱 特效.asset';
    const depotFile = '//depot/' + filename;
    await writeFile(path.join(directory, filename), 'new file');
    f.unopened.set(filename, { localFile: filename, depotFile, action: 'add', type: 'text' });
    const executable = path.join(root, 'test-p4');
    await writeFile(executable, 'fixture executable');
    const streamed: { argv: string[]; input: string }[] = [];
    const { spawn: spawnNative } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const mock = vi.mocked(spawn).mockImplementation((file, args, options) => {
      if (file !== executable) return Reflect.apply(spawnNative, undefined, [file, args, options]);
      const argv = args as string[];
      const cwd = (options as { cwd: string }).cwd;
      const child = p4Child();
      const stdout = child.stdout as PassThrough, stderr = child.stderr as PassThrough;
      const chunks: Buffer[] = [];
      child.stdin!.on('data', (chunk: Buffer) => chunks.push(chunk));
      child.stdin!.once('end', async () => {
        try {
          const input = Buffer.concat(chunks).toString('utf8');
          const command = p4Command(argv);
          const [verb] = command;
          if (argv.includes('-x')) {
            streamed.push({ argv, input });
            command.push(...input.trimEnd().split('\n'));
          }
          if (verb === 'print') command[3] = path.join(cwd, command[3]);
          const rows = await f.exec(command, { directory: cwd });
          stdout.end(rows.map(row => JSON.stringify(row)).join('\n'));
          stderr.end();
          child.emit('close', 0, null);
        } catch (error) {
          stdout.end();
          stderr.end(String(error));
          child.emit('close', 1, null);
        }
      });
      return child;
    });
    try {
      const runner = createP4AtomicRunner({ review: f.review, cli: { executable, sha256: hash('fixture executable'), env: {}, writableRoots: [directory] } });
      await expect(runner.prepareCl(extend([filename]))).resolves.toEqual({ changelist: 7, fileDigests: { [filename]: hash('new file') } });
      const result = await runner.shelveForReview({ directory, changelist: 7, reuseMode: 'extend', ensureSwarmReview: true });
      expect(result).toMatchObject({ status: 'shelved', reviewId: '55', fileDigests: { 'a.txt': hash('original shelf'), [filename]: hash('new file') } });
      expect(streamed.filter(call => p4Command(call.argv)[0] === 'shelve')).toEqual([{
        argv: ['--no-script', '-L', 'en', '-ztag', '-Mj', '-b', '1', '-x', '-', 'shelve', '-f', '-c', '7', '-Af'],
        input: depotFile + '\n',
      }]);
      expect(await findActiveP4SubmittedReviews({ journalDirectory: f.review.journalDirectory, root: directory,
        writableRoots: await snapshotWritableRoots([directory]), identity: { server: 'p4-1|p4.example:1666', client: 'dev', owner: 'user' } }))
        .toMatchObject([{ changelist: 7, reviewId: '55', files: { 'a.txt': hash('original shelf'), [filename]: hash('new file') } }]);
      await expect(runner.revertAfterShelve({ directory, changelist: 7 })).resolves.toEqual({ status: 'reverted', revertedCount: 1 });
      expect(f.calls.filter(([command]) => command === 'revert')).toEqual([['revert', '-w', '-c', '7', depotFile]]);
      expect(f.states.get('//depot/untouched.txt')).toMatchObject({ change: '7', action: 'edit' });
      expect(f.shelves.get(7)?.map(row => row.depotFile)).toEqual(['//depot/a.txt', depotFile]);
      expect(f.base.get('//depot/a.txt@=7')).toBe('original shelf');
    } finally { mock.mockReset(); }
  });

  it('overwrites the selected shelf version and preserves unselected history', async () => {
    const f = await previousShelf(['a.txt', 'history.txt']);
    f.shelves.get(7)!.push({ ...f.states.get('//depot/history.txt')! });
    f.base.set('//depot/history.txt@=7', 'historical bytes');
    await writeFile(path.join(directory, 'a.txt'), 'new version');
    await f.runner.prepareCl(extend(['a.txt']));
    const result = await f.runner.shelveForReview({ directory, changelist: 7, ensureSwarmReview: true });
    expect(result).toMatchObject({ status: 'shelved', fileDigests: { 'a.txt': hash('new version'), 'history.txt': hash('historical bytes') }, files: [
      { path: 'a.txt', action: 'edit', binary: false, digest: hash('new version') },
      { path: 'history.txt', action: 'edit', binary: false, digest: hash('historical bytes') },
    ] });
    expect(f.calls.filter(([command]) => command === 'shelve')).toEqual([['shelve', '-f', '-c', '7', '-Af', '//depot/a.txt']]);
    expect(f.base.get('//depot/history.txt@=7')).toBe('historical bytes');
  });

  it('carries earlier revert proofs into the cumulative shelf without reverting those files again', async () => {
    const f = await fixture(['a.txt', 'b.txt']);
    f.review.runRevision = 1;
    await setRevertActions(f, { 'a.txt': 'edit', 'b.txt': 'edit' });
    const { changelist } = await f.prepare(['a.txt']);
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
      const { pathname } = new URL(String(url));
      if (pathname === '/api/v9/reviews') return Response.json({ reviews: [] });
      if (init?.method === 'POST' && pathname.endsWith('/changes/')) return new Response(null, { status: 204 });
      return Response.json({ review: { id: 55, state: 'needsReview', pending: true, changes: [changelist] } });
    }));
    const input = { directory, changelist, ensureSwarmReview: true };
    const first = await f.runner.shelveForReview(input);
    expect(first).toMatchObject({ status: 'shelved' });
    await expect(f.runner.revertAfterShelve(input)).resolves.toEqual({ status: 'reverted', revertedCount: 1 });
    f.review.runRevision = 2;
    f.states.get('//depot/b.txt')!.change = 'default';
    await f.runner.prepareCl({ ...extend(['b.txt']), reuseChangelist: changelist });
    const second = await f.runner.shelveForReview(input);
    expect(second).toMatchObject({ status: 'shelved', fileDigests: { 'a.txt': hash('review'), 'b.txt': hash('review') } });
    if (second.status !== 'shelved') throw new Error(second.blocker);
    await expect(f.runner.revertAfterShelve(input)).resolves.toEqual({ status: 'reverted', revertedCount: 1 });
    expect(f.calls.filter(([command]) => command === 'revert')).toEqual([
      ['revert', '-w', '-c', String(changelist), '//depot/a.txt'],
      ['revert', '-w', '-c', String(changelist), '//depot/b.txt'],
    ]);
    const receipt = await f.runner.readReviewGeneration({ directory });
    expect(receipt.shelf?.version).toBe(second.shelfRevision);
    expect(await f.readJournal()).toMatchObject({ postShelveRevert: { shelfRevision: second.shelfRevision,
      files: [{ path: 'a.txt', baselineDigest: hash('base a.txt') }, { path: 'b.txt', baselineDigest: hash('base b.txt') }],
    } });
  });

  it('updates both selected move halves in the same shelf command', async () => {
    const f = await previousShelf(['a.txt', 'from.txt', 'to.txt']);
    await setRevertActions(f, { 'from.txt': 'move/delete', 'to.txt': 'move/add' });
    await expect(f.runner.prepareCl(extend(['to.txt']))).rejects.toMatchObject({ code: 'P4_INCOMPLETE_MOVE_PAIR' });
    await f.runner.prepareCl(extend(['from.txt', 'to.txt']));
    await expect(f.runner.shelveForReview({ directory, changelist: 7, ensureSwarmReview: true })).resolves.toMatchObject({
      status: 'shelved', fileDigests: { 'a.txt': hash('original shelf'), 'from.txt': null, 'to.txt': hash('review') },
    });
    expect(f.calls.filter(([command]) => command === 'shelve')).toEqual([
      ['shelve', '-f', '-c', '7', '-Af', '//depot/from.txt', '//depot/to.txt'],
    ]);
  });

  it.each([null, { Status: 'submitted' }, { Client: 'other-client' }, { User: 'other-user' }, { Change: '8' }])(
    'fails before changing opened files when the original CL is unavailable: %j', async override => {
      const f = await previousShelf(['a.txt', 'b.txt']);
      f.states.get('//depot/b.txt')!.change = 'default';
      const runner = createP4AtomicRunner({ review: f.review, execP4: (args, options) => args[0] === 'change' && args[1] === '-o'
        ? Promise.resolve(override ? [{ Change: '7', Status: 'pending', Client: 'dev', User: 'user', ...override }] : []) : f.exec(args, options) });
      await expect(runner.prepareCl(extend(['b.txt']))).rejects.toMatchObject({ code: 'P4_COMMAND_FAILED',
        message: expect.stringContaining('Create a new review') });
      expect(f.states.get('//depot/b.txt')?.change).toBe('default');
      expect(f.calls.filter(([cmd]) => ['reconcile', 'reopen', 'shelve'].includes(cmd))).toEqual([]);
    });

  it('blocks shelving an extended CL when its existing Swarm review is closed', async () => {
    const f = await previousShelf(['a.txt']);
    f.fetch.mockResolvedValue(Response.json({ review: { id: 55, state: 'archived', pending: true } }));
    await f.runner.prepareCl(extend(['a.txt']));
    await expect(f.runner.shelveForReview({ directory, changelist: 7, ensureSwarmReview: true })).resolves.toMatchObject({
      status: 'blocked', code: 'P4_COMMAND_FAILED', blocker: expect.stringContaining('Create a new review'),
    });
    expect(f.calls.some(([cmd]) => cmd === 'shelve')).toBe(false);
    expect(f.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET']);
  });
});
