import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateSessionOptions } from '@cindy/maker-core';
import { commitVolatileAppSession } from '../../appSessionState';
import { configureAppDataDir, configureUserDataDir } from '../../userDataPath';
import { checkReservation } from '../checkoutReservationCore';
import { inspectIncompleteCheckoutWorktreeDirty } from '../dirty';
import { createPrecreatedCancellation } from '../precreatedCancellationCore';
import { prepareProjectCheckout } from '../projectCheckoutCore';
import {
  cleanupIncompleteWorktreeTarget,
  createWorktree,
  removeWorktreeForSession,
  restoreReservation,
} from '../WorktreeManager';
import { configureWorktreeManagerPorts } from '../WorktreeManagerPorts';
import { getForRead, set as registerWorktree } from '../worktreeStore';

const loggerWarn = vi.hoisted(() => vi.fn());

vi.mock('../liveSessionRefs', async (load) => ({
  ...await load<typeof import('../liveSessionRefs')>(),
  loadLiveSessionPathKeys: async () => new Set<string>(),
}));
vi.mock('../legacyRuntimeGuard', () => ({
  withLegacyWorktreeRuntimeGuard: <T>(task: (isHeld: () => boolean) => Promise<T>) => task(() => true),
}));
vi.mock('../WorktreeManagerPorts.desktop.js', () => ({}));
vi.mock('../../logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: loggerWarn, error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), warn: loggerWarn, error: vi.fn(), debug: vi.fn() }),
}));

const gitHooks = vi.hoisted(() => ({
  failWorktreeRemoveOnce: false,
  onWorktreeAdd: null as (() => void) | null,
  pruneCalls: 0,
}));

vi.mock('../gitExec', async (load) => {
  const actual = await load<typeof import('../gitExec')>();
  return {
    ...actual,
    gitExec: async (...args: Parameters<typeof actual.gitExec>) => {
      if (args[0].includes('worktree') && args[0].includes('add')) {
        gitHooks.onWorktreeAdd?.();
      }
      if (args[0].includes('worktree') && args[0].includes('prune')) {
        gitHooks.pruneCalls += 1;
      }
      if (gitHooks.failWorktreeRemoveOnce && args[0].includes('worktree') && args[0].includes('remove')) {
        gitHooks.failWorktreeRemoveOnce = false;
        throw new actual.GitExecError({
          args: args[0],
          exitCode: 128,
          stderr: 'fatal: simulated remove failure on missing worktree dir',
          stdout: '',
        });
      }
      return actual.gitExec(...args);
    },
  };
});

const owner = 'incomplete-checkout-recovery-test';
const guard = () => {};
let root = '';

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

async function initRepo(): Promise<{ id: string; repo: string; head: string }> {
  const id = randomUUID();
  const repo = path.join(root, `repo-${id}`);
  await fs.mkdir(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  await fs.writeFile(path.join(repo, '.gitignore'), 'ignored-secret.log\n.env.local\n');
  await fs.writeFile(path.join(repo, 'project.txt'), 'original\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'initial');
  return { id, repo, head: git(repo, 'rev-parse', 'HEAD') };
}

async function createReservedSession() {
  const { id, repo, head } = await initRepo();
  const created = await createWorktree(
    { sessionId: id, name: '', sourceBranch: 'main', baseRepo: repo, onDemand: true, agentKind: 'codex' },
    { deferDbSync: true, assertWriteAllowed: guard },
  );
  if (!created.ok) throw new Error(created.error.message);
  return { id, repo, head, meta: created.meta };
}

beforeAll(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-incomplete-recovery-')));
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  configureUserDataDir(root);
  configureAppDataDir(root);
  commitVolatileAppSession('cloud', owner);
  configureWorktreeManagerPorts({
    ...createPrecreatedCancellation({ app: { getPath: () => root }, readOwnerId: () => owner }),
    recycleManagedWorktree: async () => { throw new Error('Unexpected recycle'); },
  });
});

beforeEach(() => {
  loggerWarn.mockClear();
  gitHooks.failWorktreeRemoveOnce = false;
  gitHooks.onWorktreeAdd = null;
  gitHooks.pruneCalls = 0;
});

afterAll(async () => {
  commitVolatileAppSession('signed-out');
  vi.unstubAllEnvs();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

describe('incomplete checkout reservation diagnostics and recovery', () => {
  it('returns structured clean, dirty, and error inspections from inspectIncompleteCheckoutWorktreeDirty', async () => {
    const { repo } = await initRepo();
    await expect(inspectIncompleteCheckoutWorktreeDirty(repo, guard)).resolves.toEqual({ status: 'clean' });

    await fs.writeFile(path.join(repo, 'notes.txt'), 'user edit\n');
    await expect(inspectIncompleteCheckoutWorktreeDirty(repo, guard)).resolves.toMatchObject({
      status: 'dirty',
      reason: 'working-tree',
      samplePaths: ['notes.txt'],
    });

    git(repo, 'add', 'notes.txt');
    await expect(inspectIncompleteCheckoutWorktreeDirty(repo, guard)).resolves.toMatchObject({
      status: 'dirty',
      reason: 'staged',
      samplePaths: ['notes.txt'],
    });

    const brokenDir = path.join(root, `broken-git-${randomUUID()}`);
    await fs.mkdir(brokenDir, { recursive: true });
    await fs.writeFile(path.join(brokenDir, '.git'), 'gitdir: ./missing-admin-dir\n');
    const broken = await inspectIncompleteCheckoutWorktreeDirty(brokenDir, guard);
    expect(broken).toMatchObject({ status: 'error' });
    if (broken.status === 'error') {
      expect(broken.code).toBeTruthy();
      expect(broken.detail).toBeTruthy();
      expect(broken.cause).toBeInstanceOf(Error);
    }
    expect(loggerWarn).toHaveBeenCalledWith(
      '[worktree:dirty] incomplete checkout dirty check failed',
      expect.objectContaining({ worktreePath: brokenDir }),
    );
  });

  it('self-heals an unregistered directory containing only a dangling or corrupt .git file', async () => {
    for (const gitContent of ['gitdir: ./does-not-exist-admin\n', 'corrupt-content\n']) {
      const { id, repo, meta } = await createReservedSession();
      await registerWorktree(id, { ...meta, activatingBranch: true }, guard, {
        syncDb: false,
        assertWriteAllowed: guard,
        expectedGeneration: meta.generation,
      });
      await fs.rm(meta.path, { recursive: true, force: true });
      await fs.mkdir(meta.path, { recursive: true });
      await fs.writeFile(path.join(meta.path, '.git'), gitContent);

      await expect(restoreReservation(meta, guard)).resolves.toBeUndefined();
      await checkReservation(meta);
      expect(getForRead(id)?.activatingBranch).toBeUndefined();
      expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(meta.name);
    }
  });

  it('preserves user files alongside a dangling .git file and reports dirty-check-error details', async () => {
    const { id, meta } = await createReservedSession();
    await registerWorktree(id, { ...meta, activatingBranch: true }, guard, {
      syncDb: false,
      assertWriteAllowed: guard,
      expectedGeneration: meta.generation,
    });
    await fs.rm(meta.path, { recursive: true, force: true });
    await fs.mkdir(meta.path, { recursive: true });
    await fs.writeFile(path.join(meta.path, '.git'), 'gitdir: ./missing-admin\n');
    await fs.writeFile(path.join(meta.path, 'user-notes.txt'), 'keep-me');

    await expect(restoreReservation(meta, guard)).rejects.toThrow(
      /Failed to clean up incomplete checkout reservation \(reason=dirty-check-error; path=.*; detail=.*; action=.*\)/,
    );
    expect(await fs.readFile(path.join(meta.path, 'user-notes.txt'), 'utf8')).toBe('keep-me');
  });

  it('reports specific reason, path, sample files and actionable hint for dirty, ignored, and non-empty targets', async () => {
    const dirtyCase = await createReservedSession();
    await registerWorktree(dirtyCase.id, { ...dirtyCase.meta, activatingBranch: true }, guard, {
      syncDb: false,
      assertWriteAllowed: guard,
      expectedGeneration: dirtyCase.meta.generation,
    });
    await fs.rm(dirtyCase.meta.path, { recursive: true, force: true });
    git(dirtyCase.repo, 'worktree', 'add', '-b', dirtyCase.meta.branch, dirtyCase.meta.path, dirtyCase.head);
    await fs.writeFile(path.join(dirtyCase.meta.path, 'notes.txt'), 'uncommitted');

    await expect(restoreReservation(dirtyCase.meta, guard)).rejects.toThrow(
      /Failed to clean up incomplete checkout reservation \(reason=dirty-worktree; path=.*; files=notes\.txt; detail=working-tree; action=.*\)/,
    );
    expect(await fs.readFile(path.join(dirtyCase.meta.path, 'notes.txt'), 'utf8')).toBe('uncommitted');

    await fs.rm(path.join(dirtyCase.meta.path, 'notes.txt'));
    await fs.writeFile(path.join(dirtyCase.meta.path, 'ignored-secret.log'), 'secret');
    await expect(removeWorktreeForSession(dirtyCase.id, { canRemove: async () => true })).rejects.toThrow(
      /Failed to clean up incomplete checkout reservation \(reason=ignored-files; path=.*; files=ignored-secret\.log; detail=.*; action=.*\)/,
    );
    expect(await fs.readFile(path.join(dirtyCase.meta.path, 'ignored-secret.log'), 'utf8')).toBe('secret');

    const nonEmptyCase = await createReservedSession();
    await registerWorktree(nonEmptyCase.id, { ...nonEmptyCase.meta, activatingBranch: true }, guard, {
      syncDb: false,
      assertWriteAllowed: guard,
      expectedGeneration: nonEmptyCase.meta.generation,
    });
    await fs.rm(nonEmptyCase.meta.path, { recursive: true, force: true });
    await fs.mkdir(nonEmptyCase.meta.path, { recursive: true });
    await fs.writeFile(path.join(nonEmptyCase.meta.path, 'leftover.txt'), 'keep');

    await expect(restoreReservation(nonEmptyCase.meta, guard)).rejects.toThrow(
      /Failed to clean up incomplete checkout reservation \(reason=non-empty-dir; path=.*; files=leftover\.txt; detail=.*; action=.*\)/,
    );
    expect(await fs.readFile(path.join(nonEmptyCase.meta.path, 'leftover.txt'), 'utf8')).toBe('keep');
  });

  it('prunes stale git worktree registration when the directory is already absent on disk', async () => {
    const { repo, head, meta } = await createReservedSession();
    await fs.rm(meta.path, { recursive: true, force: true });
    git(repo, 'worktree', 'add', '-b', meta.branch, meta.path, head);
    await fs.rm(meta.path, { recursive: true, force: true });
    gitHooks.failWorktreeRemoveOnce = true;

    const result = await cleanupIncompleteWorktreeTarget(repo, meta.path, guard);
    expect(result).toEqual({ ok: true });
    expect(gitHooks.pruneCalls).toBeGreaterThanOrEqual(1);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(meta.name);
  });

  it('rolls back unmodified self-copied .claude and .worktreeinclude files on unpublished activation failure without deadlocking retries', async () => {
    const { id, repo, head, meta } = await createReservedSession();
    await fs.mkdir(path.join(repo, '.claude'), { recursive: true });
    await fs.writeFile(path.join(repo, '.claude', 'settings.local.json'), '{"local":true}\n');
    await fs.writeFile(path.join(repo, '.worktreeinclude'), '.env.local\n');
    await fs.writeFile(path.join(repo, '.env.local'), 'SECRET=1\n');

    let failPublishOnce = true;
    const failed = await createWorktree(
      { sessionId: id, name: meta.name, sourceBranch: head, baseRepo: repo, recoveryKey: meta.recoveryKey },
      {
        awaitFullCheckout: true,
        deferDbSync: true,
        activateReservation: meta,
        assertWriteAllowed: guard,
        assertCurrent: () => {
          if (failPublishOnce && git(repo, 'worktree', 'list', '--porcelain').includes(meta.name)) {
            failPublishOnce = false;
            throw new Error('simulated pre-publish abort');
          }
        },
      },
    );
    expect(failed.ok).toBe(false);
    expect(getForRead(id)).toMatchObject({ generation: meta.generation, pendingCommit: head });
    expect(getForRead(id)?.activatingBranch).toBeUndefined();
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(meta.name);
    await checkReservation(meta);

    const retried = await createWorktree(
      { sessionId: id, name: meta.name, sourceBranch: head, baseRepo: repo, recoveryKey: meta.recoveryKey },
      { awaitFullCheckout: true, deferDbSync: true, activateReservation: meta, assertWriteAllowed: guard },
    );
    expect(retried.ok).toBe(true);
    if (retried.ok) {
      expect(retried.meta.pendingCommit).toBeUndefined();
      expect(await fs.readFile(path.join(retried.meta.path, '.claude', 'settings.local.json'), 'utf8'))
        .toBe('{"local":true}\n');
    }
  });

  it('preserves user files created before pre-publish rollback instead of force-deleting them', async () => {
    const { id, repo, head, meta } = await createReservedSession();
    await fs.mkdir(path.join(repo, '.claude'), { recursive: true });
    await fs.writeFile(path.join(repo, '.claude', 'settings.local.json'), '{"local":true}\n');

    let injectedUserFile = false;
    const failed = await createWorktree(
      { sessionId: id, name: meta.name, sourceBranch: head, baseRepo: repo, recoveryKey: meta.recoveryKey },
      {
        awaitFullCheckout: true,
        deferDbSync: true,
        activateReservation: meta,
        assertWriteAllowed: guard,
        assertCurrent: () => {
          if (!injectedUserFile && git(repo, 'worktree', 'list', '--porcelain').includes(meta.name)) {
            injectedUserFile = true;
            execFileSync(
              process.execPath,
              ['-e', 'require("node:fs").writeFileSync(process.argv[1], "user-work")', path.join(meta.path, 'user-work.txt')],
            );
            throw new Error('simulated pre-publish abort with user file');
          }
        },
      },
    );
    expect(failed.ok).toBe(false);
    expect(await fs.readFile(path.join(meta.path, 'user-work.txt'), 'utf8')).toBe('user-work');
    expect(getForRead(id)).toMatchObject({ generation: meta.generation, pendingCommit: head, activatingBranch: true });
  });

  it('logs a warning when restoreReservation fails inside prepareProjectCheckout activation catch', async () => {
    const { id, meta } = await createReservedSession();
    let tripRestoreGuard = false;
    gitHooks.onWorktreeAdd = () => {
      tripRestoreGuard = true;
      throw new Error('simulated activation add failure');
    };
    const rejectingGuard = () => {
      if (tripRestoreGuard) throw new Error('ownership guard tripped during restore');
    };

    try {
      await expect(
        prepareProjectCheckout(
          id,
          { workingDir: meta.path, agentKind: 'codex', reviewMode: true } as CreateSessionOptions,
          rejectingGuard,
        ),
      ).rejects.toThrow();
    } finally {
      gitHooks.onWorktreeAdd = null;
    }
    expect(loggerWarn).toHaveBeenCalledWith(
      'failed to restore checkout reservation after activation failure',
      expect.objectContaining({
        sessionId: id,
        worktreePath: meta.path,
        restoreError: expect.stringContaining('ownership guard tripped during restore'),
      }),
    );
  });
});
