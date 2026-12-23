import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LIBRARY_READ_ROOT } from '@cindy/maker-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSharedTaskContextUsageGuard,
  prepareContextUsageColdStartCreateOpts,
} from '../sharedTaskContextUsage.js';
import { libraryExtraDirSlot } from '../extraDirsValidator.js';
import { prepareDirectoryGrantsForBootstrap } from '../makerSendTransaction.js';
import type { MakerSessionCreateOpts } from '../sessionRequest.js';
import type { SharedTaskPeerCapture } from '../../device-link/sharedTaskDispatch.js';

const capture: SharedTaskPeerCapture = {
  author: { sharedTaskId: 'sharedTask', sessionId: 'task', memberId: 'member', accountId: 'guest', displayName: 'Guest' },
  isCurrent: () => true,
  authorize: () => true,
};

describe('shared task context usage cold-start authority', () => {
  it.each(['ask', 'bypassPermissions'])('uses only the host snapshot, preserving host mode %s', async (permissionMode) => {
    const guard = createSharedTaskContextUsageGuard(capture, 'task');
    const malicious = { permissionMode: 'bypassPermissions', workingDir: '/private', remoteHostId: 'other-host',
      extraDirs: ['/secrets'], writableDirs: ['/'], vendorOptions: { executable: 'untrusted' } };
    const host = { permissionMode, workingDir: '/task', remoteHostId: 'task-host',
      extraDirs: ['/allowed'], writableDirs: ['/task'], model: 'saved-model', planMode: false };
    const resolved = await guard.resolveCreateOpts(malicious, async () => host);
    expect(resolved).toEqual(host);
    expect(resolved).not.toHaveProperty('vendorOptions');
  });

  it('does not even read guest option getters and permits host-driven cold queries without wire options', async () => {
    const guard = createSharedTaskContextUsageGuard(capture, 'task');
    const malicious = Object.defineProperty({}, 'workingDir', { enumerable: true, get() { throw new Error('wire touched'); } });
    const host = { workingDir: '/task' };
    expect(await guard.resolveCreateOpts(malicious, async () => host)).toBe(host);
    expect(await guard.resolveCreateOpts(undefined, async () => host)).toBe(host);
  });

  it('fails closed when host state cannot be read', async () => {
    const guard = createSharedTaskContextUsageGuard(capture, 'task');
    await expect(guard.resolveCreateOpts({ workingDir: '/untrusted' }, async () => { throw new Error('DB unavailable'); }))
      .rejects.toThrow('DB unavailable');
  });

  it('rejects cross-task and revoked requests before reading the task', async () => {
    const read = vi.fn(async () => ({}));
    for (const guard of [
      createSharedTaskContextUsageGuard(capture, 'other-task'),
      createSharedTaskContextUsageGuard({ ...capture, isCurrent: () => false }, 'task'),
      createSharedTaskContextUsageGuard({ ...capture, authorize: () => false }, 'task'),
    ]) await expect(guard.resolveCreateOpts({}, read)).rejects.toThrow('PERMISSION_DENIED');
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects revocation during the DB read and again before a delayed bootstrap side effect', async () => {
    let current = true;
    const guard = createSharedTaskContextUsageGuard({ ...capture, isCurrent: () => current }, 'task');
    await expect(guard.resolveCreateOpts({}, async () => { current = false; return {}; })).rejects.toThrow('PERMISSION_DENIED');
    current = true;
    await guard.resolveCreateOpts({}, async () => ({}));
    current = false;
    const start = vi.fn();
    expect(() => { guard.assertCurrent(); start(); }).toThrow('PERMISSION_DENIED');
    expect(start).not.toHaveBeenCalled();
  });

  it('preserves ordinary local and same-account remote options without a DB lookup', async () => {
    const guard = createSharedTaskContextUsageGuard(undefined, 'task');
    const read = vi.fn(async () => ({}));
    const wire = { workingDir: '/owner-task' };
    expect(await guard.resolveCreateOpts(wire, read)).toBe(wire);
    expect(await guard.resolveCreateOpts(undefined, read)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(guard.assertCurrent).not.toThrow();
  });
});

describe('prepareContextUsageColdStartCreateOpts', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeGrantDirs() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cindy-context-usage-grants-'));
    tempRoots.push(root);
    const workspace = path.join(root, 'workspace');
    const userDir = path.join(root, 'user-ref');
    const libraryRoot = path.join(root, 'plugin-library');
    const writableDir = path.join(root, 'writable-out');
    for (const dir of [workspace, userDir, libraryRoot, writableDir]) {
      mkdirSync(dir, { recursive: true });
    }
    return { workspace, userDir, libraryRoot, writableDir };
  }

  it('rejects forged Host-owned library slots before DB reconciliation', async () => {
    const reconcileCreateOptsAgainstDb = vi.fn(async () => {});
    const readSessionExtraDirsFromDb = vi.fn(async () => []);
    for (const forged of ['cindy-library:/evil', '  cindy-library:/evil  ']) {
      await expect(
        prepareContextUsageColdStartCreateOpts(
          'task-1',
          { agentKind: 'claude-code', workingDir: '/workspace', model: 'claude-sonnet-4-6', extraDirs: [forged] },
          {
            sharedTaskAccess: createSharedTaskContextUsageGuard(undefined, 'task-1'),
            readSharedTaskTaskCreateOpts: vi.fn(async () => ({})),
            buildCreateOptsWithStderr: (opts) => opts,
            reconcileCreateOptsAgainstDb,
            readSessionExtraDirsFromDb,
            readSessionWritableDirsFromDb: vi.fn(async () => []),
          },
        ),
      ).rejects.toThrow('[INVALID_PARAMS]');
    }
    expect(reconcileCreateOptsAgainstDb).not.toHaveBeenCalled();
    expect(readSessionExtraDirsFromDb).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'empty extraDirs', extraDirs: [] as string[], writableDirs: [] as string[] },
    { label: 'caller-supplied extraDirs and writableDirs', extraDirs: ['/other/dir'], writableDirs: ['/other/out'] },
  ])('unconditionally hydrates persisted library and writable grants when caller sends $label', async ({ extraDirs, writableDirs }) => {
    const { workspace, userDir, libraryRoot, writableDir } = makeGrantDirs();
    const persistedExtra = [userDir, libraryExtraDirSlot(libraryRoot)];
    const persistedWritable = [writableDir];
    const co = await prepareContextUsageColdStartCreateOpts(
      'task-1',
      {
        agentKind: 'claude-code',
        workingDir: workspace,
        model: 'claude-sonnet-4-6',
        extraDirs,
        writableDirs,
        [LIBRARY_READ_ROOT]: '/forged-symbol',
      } as MakerSessionCreateOpts,
      {
        sharedTaskAccess: createSharedTaskContextUsageGuard(undefined, 'task-1'),
        readSharedTaskTaskCreateOpts: vi.fn(async () => ({})),
        buildCreateOptsWithStderr: (opts) => ({ ...opts }),
        reconcileCreateOptsAgainstDb: vi.fn(async () => {}),
        readSessionExtraDirsFromDb: async () => persistedExtra,
        readSessionWritableDirsFromDb: async () => persistedWritable,
      },
    );

    expect(co.extraDirs).toEqual([userDir, libraryRoot]);
    expect(co[LIBRARY_READ_ROOT]).toBe(libraryRoot);
    expect(co.writableDirs).toEqual([writableDir]);

    const persistExistingSession = vi.fn(async () => {});
    await prepareDirectoryGrantsForBootstrap(co, {
      readPersistedWritableDirs: async () => persistedWritable,
      persistExistingSession,
    });
    expect(co.extraDirs).toEqual([userDir, libraryRoot]);
    expect(co[LIBRARY_READ_ROOT]).toBe(libraryRoot);
    expect(co.writableDirs).toEqual([writableDir]);
    expect(persistExistingSession).not.toHaveBeenCalled();
  });

  it('preserves persisted library slot on shared-task cold start and clears stale symbol when DB has no library slot', async () => {
    const { workspace, userDir, libraryRoot, writableDir } = makeGrantDirs();
    const sharedCo = await prepareContextUsageColdStartCreateOpts(
      'task',
      {
        agentKind: 'claude-code',
        workingDir: '/guest-forged',
        extraDirs: ['cindy-library:/guest-evil'],
      },
      {
        sharedTaskAccess: createSharedTaskContextUsageGuard(capture, 'task'),
        readSharedTaskTaskCreateOpts: async () => ({
          agentKind: 'claude-code',
          workingDir: workspace,
          model: 'claude-sonnet-4-6',
        }),
        buildCreateOptsWithStderr: (opts) => ({ ...opts }),
        reconcileCreateOptsAgainstDb: vi.fn(async () => {}),
        readSessionExtraDirsFromDb: async () => [userDir, libraryExtraDirSlot(libraryRoot)],
        readSessionWritableDirsFromDb: async () => [writableDir],
      },
    );
    expect(sharedCo.workingDir).toBe(workspace);
    expect(sharedCo.extraDirs).toEqual([userDir, libraryRoot]);
    expect(sharedCo[LIBRARY_READ_ROOT]).toBe(libraryRoot);
    expect(sharedCo.writableDirs).toEqual([writableDir]);

    const noLibraryCo = await prepareContextUsageColdStartCreateOpts(
      'task-plain',
      {
        agentKind: 'claude-code',
        workingDir: workspace,
        model: 'claude-sonnet-4-6',
        [LIBRARY_READ_ROOT]: libraryRoot,
      } as MakerSessionCreateOpts,
      {
        sharedTaskAccess: createSharedTaskContextUsageGuard(undefined, 'task-plain'),
        readSharedTaskTaskCreateOpts: vi.fn(async () => ({})),
        buildCreateOptsWithStderr: (opts) => ({ ...opts }),
        reconcileCreateOptsAgainstDb: vi.fn(async () => {}),
        readSessionExtraDirsFromDb: async () => [userDir],
        readSessionWritableDirsFromDb: async () => [],
      },
    );
    expect(noLibraryCo.extraDirs).toEqual([userDir]);
    expect(noLibraryCo[LIBRARY_READ_ROOT]).toBeNull();
  });
});
