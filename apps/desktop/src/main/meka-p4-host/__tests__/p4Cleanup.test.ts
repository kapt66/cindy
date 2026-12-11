import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '../p4Cleanup.js';
import type { P4Record, ReviewOperation } from '../p4AtomicRunner.js';
import type { ReviewReceipt } from '../p4ReviewJournal.js';
import { bindWorkspace } from '../p4WorkspaceFiles.js';

let directory: string;
beforeEach(async () => { directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p4-cleanup-test-'))); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

async function fixture(action: 'edit' | 'add' | 'delete') {
  const name = 'asset.txt', disk = path.join(directory, name), depotFile = '//depot/asset.txt';
  const filetype = 'text', changelist = 31, submittedChangelist = 40, shelfRevision = 'shelf-version';
  const base = 'base', reviewed = 'review';
  const have = action === 'add' ? 0 : 1;
  const fileDigests = { [name]: action === 'delete' ? null : sha256(reviewed) };
  const receipt: ReviewReceipt = {
    version: 1, id: 'review', root: directory, identity: { server: 'p4', client: 'client', owner: 'user' }, changelist,
    shelf: { version: shelfRevision, files: [{ path: name, depotFile, action, filetype }], digests: fileDigests, digestFormat: 'lf' },
    postShelveRevert: { shelfRevision, revertedAt: Date.now(), files: [{ path: name, have,
      beforeDigest: fileDigests[name], baselineDigest: have ? sha256(base) : null }] },
  };
  if (have) await writeFile(disk, base);
  const state: P4Record = { depotFile, clientFile: disk, haveRev: String(have) };
  const run: ReviewOperation['run'] = async (args, input) => {
    switch (args[0]) {
      case 'describe': return args[1] === '-S' ? [{ change: '31', status: 'pending', user: 'user', client: 'client',
        depotFile0: depotFile, action0: action, type0: filetype }] : [{ change: '40', status: 'submitted' }];
      case 'print': await writeFile(path.join(input!.scratch!.root, args[3]), reviewed); return [];
      case 'files': return [{ depotFile, change: '40', action, type: filetype, rev: '2' }];
      case 'fstat': return args[1] === '-Ro' ? [] : [{ ...state }];
      default: throw new Error('Unexpected read: ' + args[0]);
    }
  };
  const write = vi.fn<ReviewOperation['write']>(async (_step, args, options) => {
    if (args[0] !== 'sync' || args.length !== 1 || options?.argLines?.length !== 1) throw new Error('Unexpected mutation: ' + args[0]);
    await options?.beforeLaunch?.();
    if (options.argLines[0].endsWith('#none')) {
      await rm(disk);
      delete state.haveRev;
    } else {
      await writeFile(disk, reviewed);
      state.haveRev = '2';
    }
  });
  const op: ReviewOperation = {
    receipt, run, write, workspace: await bindWorkspace(directory), backupRoot: directory, writableRoots: [],
    binding: { id: receipt.id, journalDirectory: directory, submitted: { changelist: submittedChangelist, shelfRevision } },
    signal: new AbortController().signal, verifyWrite: async () => {}, save: async () => {}, reconcile: async () => {},
  };
  return { disk, write, op, execute: () => cleanup({ directory, changelist, submittedChangelist, expectedDigests: fileDigests }, op) };
}

describe('cleanup after local revert', () => {
  it.each([['edit', '#2'], ['add', '#2'], ['delete', '#none']] as const)('syncs the submitted %s without overwriting other paths', async (action, revision) => {
    const f = await fixture(action);
    await expect(f.execute()).resolves.toMatchObject({ status: 'completed', preservedFiles: [] });
    expect(f.write.mock.calls.map(([, args, options]) => [args, options?.argLines])).toEqual([[['sync'], [f.disk + revision]]]);
    if (action === 'delete') await expect(readFile(f.disk)).rejects.toMatchObject({ code: 'ENOENT' });
    else expect(await readFile(f.disk, 'utf8')).toBe('review');
    await expect(f.execute()).resolves.toMatchObject({ status: 'completed' });
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it.each(['edit', 'add'] as const)('preserves user bytes written after the local %s was reverted', async action => {
    const f = await fixture(action);
    await writeFile(f.disk, 'new user work');
    await expect(f.execute()).resolves.toMatchObject({ status: 'blocked', blocker: [{ file: 'asset.txt', reason: expect.stringContaining('Local bytes changed after revert') }] });
    expect(f.write).not.toHaveBeenCalled();
    expect(await readFile(f.disk, 'utf8')).toBe('new user work');
  });

  it('rechecks the local bytes immediately before sync', async () => {
    const f = await fixture('edit');
    const sync = f.op.write;
    f.op.write = async (...args) => {
      await writeFile(f.disk, 'new bytes before launch');
      await sync(...args);
    };
    await expect(f.execute()).resolves.toMatchObject({ status: 'blocked', blocker: [{ file: 'asset.txt', reason: 'Local bytes changed during cleanup' }] });
    expect(await readFile(f.disk, 'utf8')).toBe('new bytes before launch');
  });
});
