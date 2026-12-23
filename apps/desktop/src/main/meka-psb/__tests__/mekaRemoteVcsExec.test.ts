import { describe, expect, it, vi } from 'vitest';
import type { MekaVcsChange, MekaVcsRepository, MekaVcsResult } from '../../../shared/meka-workspace-vcs.js';
import type {
  PsbWorkspaceP4FileActionResult,
  PsbWorkspaceP4QueryResult,
  PsbWorkspaceSyncResult,
} from '../../../shared/psb-remote-workspace.js';
import {
  buildWorkspaceGitCommand,
  executeIsolatedRemoteP4,
  executeWorkspaceGit,
  formatRemoteGitSyncResult,
  isAllowedGitPullArgs,
  type IsolatedRemoteP4Context,
} from '../mekaRemoteVcsExec.js';

function makeContext(overrides: Partial<IsolatedRemoteP4Context> = {}): IsolatedRemoteP4Context {
  const repo: MekaVcsRepository = {
    id: 'p4:root',
    kind: 'p4',
    label: 'Game',
    relPath: '.',
    rootCheckout: true,
    available: true,
  };
  return {
    workspaceId: 'ws-1',
    psbSessionId: 'psb-session-1',
    workspaceRoot: '/bases/game/slot-a',
    isIsolated: true,
    signal: new AbortController().signal,
    assertCurrent: () => {},
    readCatalogue: vi.fn(async (): Promise<MekaVcsResult> => ({
      kind: 'catalogue',
      repositories: [repo],
      singleRepositorySnapshot: true,
      filesSupported: true,
      verifiedGitRevert: false,
    })),
    readRepository: vi.fn(async (): Promise<MekaVcsResult> => ({
      kind: 'repository',
      workspaceId: 'ws-1',
      snapshot: {
        repositoryId: 'p4:root',
        scannedAt: '2026-12-22T00:00:00Z',
        changes: [
          { path: 'Assets/Scripts/a.cs', action: 'edit' },
          { path: 'Assets/Scripts/b.cs', action: 'add' },
          { path: 'Tools/tool.py', action: 'edit' },
        ],
        total: 3,
        truncated: false,
      },
      filesSupported: true,
      verifiedGitRevert: false,
    })),
    rescanRepository: vi.fn(async (): Promise<MekaVcsResult> => ({ kind: 'accepted', operationId: 'scan-1' })),
    readAgentFileDiff: vi.fn(async (_repoId, filePath): Promise<MekaVcsResult> => ({
      kind: 'fileDiff',
      workspaceId: 'ws-1',
      repositoryId: 'p4:root',
      path: filePath,
      diff: {
        path: filePath,
        text: `--- a/${filePath}\n+++ b/${filePath}\n-old\n+new`,
        truncated: false,
        binary: false,
        lines: 4,
      },
    })),
    p4Query: vi.fn(async (body): Promise<PsbWorkspaceP4QueryResult> => {
      if (body.action === 'info' || body.action === 'client') {
        return {
          ok: true,
          action: body.action,
          p4Port: 'ssl:p4:1666',
          workspaceId: 'ws-1',
          workspaceTitle: 'Game',
          isolationMode: 'isolated',
          ephemeral: true,
          depotRoot: '//depot/game',
          pathInWorkspace: '.',
          effectiveP4Revision: '@12345',
          lastSyncedAt: 1000,
          stdout: `${body.action} ok`,
        };
      }
      return {
        ok: true,
        action: body.action,
        stdout: `${body.action} ok`,
        changes: [{ change: '12345' }],
      };
    }),
    syncWorkspace: vi.fn(async (): Promise<PsbWorkspaceSyncResult> => ({
      ok: true,
      inProgress: false,
      operationId: 'sync-1',
      syncState: 'synced',
      effectiveP4Revision: '@12346',
      syncedFileCount: 3,
      syncedBytes: 120,
      skippedDirtyFiles: [],
      summaryZh: '同步完成',
    })),
    p4FileAction: vi.fn(async (body): Promise<PsbWorkspaceP4FileActionResult> => ({
      ok: true,
      operationId: 'act-1',
      action: body.action,
      repositoryId: body.repositoryId,
      outcomes: body.paths.map((filePath: string) => ({ path: filePath, ok: true })),
      resultZh: '完成',
    })),
    ...overrides,
  };
}

describe('executeIsolatedRemoteP4', () => {
  it('routes status and opened with subdirectory offset and multi-P4 repo matching', async () => {
    const repos: MekaVcsRepository[] = [
      { id: 'p4:client', kind: 'p4', label: 'Client', relPath: 'client', rootCheckout: false, available: true },
      { id: 'p4:tools', kind: 'p4', label: 'Tools', relPath: 'tools', rootCheckout: false, available: true },
    ];
    const ctx = makeContext({
      readCatalogue: vi.fn(async (): Promise<MekaVcsResult> => ({
        kind: 'catalogue',
        repositories: repos,
        singleRepositorySnapshot: false,
        filesSupported: true,
        verifiedGitRevert: false,
      })),
      readRepository: vi.fn(async (repoId): Promise<MekaVcsResult> => ({
        kind: 'repository',
        workspaceId: 'ws-1',
        snapshot: {
          repositoryId: repoId,
          scannedAt: null,
          changes: [
            { path: 'Assets/Scripts/a.cs', action: 'edit' },
            { path: 'Assets/Art/b.png', action: 'add' },
          ],
          total: 2,
          truncated: false,
        },
        filesSupported: true,
        verifiedGitRevert: false,
      })),
    });

    const result = await executeIsolatedRemoteP4(
      { subcommand: 'status', workspacePath: '/bases/game/slot-a/client/Assets/Scripts' },
      ctx,
    ) as { ok: boolean; scope: string; records: Array<{ path: string }>; subDir: string };

    expect(ctx.rescanRepository).toHaveBeenCalledWith('p4:client');
    expect(result.ok).toBe(true);
    expect(result.scope).toBe('files');
    expect(result.subDir).toBe('Assets/Scripts');
    expect(result.records.map(r => r.path)).toEqual(['Assets/Scripts/a.cs']);

    await expect(
      executeIsolatedRemoteP4({ subcommand: 'status', workspacePath: '/etc/passwd' }, ctx),
    ).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });

    const opened = await executeIsolatedRemoteP4(
      { subcommand: 'opened', workspacePath: 'client', files: ['Assets/Art/b.png'] },
      ctx,
    ) as { ok: boolean; files: Array<{ path: string }> };
    expect(opened.ok).toBe(true);
    expect(opened.files.map(r => r.path)).toEqual(['Assets/Art/b.png']);
  });

  it('falls back only for non-isolated workspaces when control plane is unsupported', async () => {
    const fallbackExec = vi.fn(async () => ({ ok: true, via: 'legacy-tunnel' }));
    const legacyCtx = makeContext({
      isIsolated: false,
      readCatalogue: vi.fn(async () => ({ kind: 'mekaReadUnsupported' as const })),
      fallbackExec,
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'status' }, legacyCtx)).resolves.toEqual({
      ok: true,
      via: 'legacy-tunnel',
    });
    expect(fallbackExec).toHaveBeenCalledOnce();

    const isolatedFallback = vi.fn(async () => ({ ok: true }));
    const isolatedCtx = makeContext({
      isIsolated: true,
      readCatalogue: vi.fn(async () => ({ kind: 'mekaReadUnsupported' as const })),
      fallbackExec: isolatedFallback,
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'status' }, isolatedCtx)).rejects.toMatchObject({
      code: 'MEKA_VCS_UNAVAILABLE',
    });
    expect(isolatedFallback).not.toHaveBeenCalled();
  });

  it('runs diff serially via readAgentFileDiff with 20-file cap and binary handling', async () => {
    const changes: MekaVcsChange[] = Array.from({ length: 22 }, (_, i) => ({
      path: `src/f${String(i).padStart(2, '0')}.ts`,
      action: 'edit',
    }));
    const order: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const ctx = makeContext({
      readRepository: vi.fn(async (): Promise<MekaVcsResult> => ({
        kind: 'repository',
        workspaceId: 'ws-1',
        snapshot: {
          repositoryId: 'p4:root',
          scannedAt: '2026-12-22T00:00:00Z',
          changes,
          total: changes.length,
          truncated: false,
        },
        filesSupported: true,
        verifiedGitRevert: false,
      })),
      readAgentFileDiff: vi.fn(async (_repoId, filePath): Promise<MekaVcsResult> => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        order.push(filePath);
        await Promise.resolve();
        inFlight -= 1;
        if (filePath.endsWith('f01.ts')) {
          return {
            kind: 'fileDiff',
            workspaceId: 'ws-1',
            repositoryId: 'p4:root',
            path: filePath,
            diff: { path: filePath, text: '', truncated: false, binary: true, lines: 0 },
          };
        }
        return {
          kind: 'fileDiff',
          workspaceId: 'ws-1',
          repositoryId: 'p4:root',
          path: filePath,
          diff: { path: filePath, text: `--- a/${filePath}\n+++ b/${filePath}\n+line`, truncated: false, binary: false, lines: 3 },
        };
      }),
    });

    const result = await executeIsolatedRemoteP4({ subcommand: 'diff' }, ctx) as {
      ok: boolean;
      diffStats: { addedLines: number; deletedLines: number };
      records: Array<{ path: string }>;
      skippedDiffs: Array<{ path: string; reason?: string; binary?: boolean }>;
      stdout: string;
    };

    expect(result.ok).toBe(true);
    expect(maxInFlight).toBe(1);
    expect(order).toHaveLength(20);
    expect(result.diffStats).toEqual({ addedLines: 19, deletedLines: 0 });
    expect(result.skippedDiffs).toEqual(expect.arrayContaining([
      { path: 'src/f01.ts', binary: true },
      { path: 'src/f20.ts', reason: 'limit_exceeded' },
      { path: 'src/f21.ts', reason: 'limit_exceeded' },
    ]));
    expect(result.stdout).toContain('Diff truncated');
  });

  it('handles sync preview, inProgress continuation, completed sync with narrow-file note', async () => {
    const ctx = makeContext();
    const preview = await executeIsolatedRemoteP4(
      { subcommand: 'sync', preview: true, files: ['Assets/Scripts/...'] },
      ctx,
    ) as { ok: boolean; preview: boolean };
    expect(preview.ok).toBe(true);
    expect(preview.preview).toBe(true);
    expect(ctx.p4Query).toHaveBeenCalledWith({ action: 'info' });
    expect(ctx.p4Query).toHaveBeenCalledWith({ action: 'changes', paths: ['Assets/Scripts'], limit: 10 });
    expect(ctx.syncWorkspace).not.toHaveBeenCalled();

    const completed = await executeIsolatedRemoteP4(
      { subcommand: 'sync', files: ['Assets/Scripts/a.cs'] },
      ctx,
    ) as { ok: boolean; inProgress: boolean; effectiveP4Revision: string; summaryZh: string };
    expect(ctx.syncWorkspace).toHaveBeenCalledWith({
      scope: 'p4',
      allowWhileDesktopOpen: true,
      callerAgentSessionId: 'psb-session-1',
    });
    expect(completed).toMatchObject({ ok: true, inProgress: false, effectiveP4Revision: '@12346' });
    expect(completed.summaryZh).toContain('安全增量同步');

    const pendingCtx = makeContext({
      syncWorkspace: vi.fn(async () => ({
        ok: true as const,
        inProgress: true as const,
        operationId: 'sync-pending',
        phase: 'p4' as const,
        syncedFileCount: 5,
        totalFiles: 20,
        syncedBytes: 100,
        totalBytes: 400,
        messageZh: '正在同步',
      })),
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'sync' }, pendingCtx)).resolves.toMatchObject({
      ok: true,
      inProgress: true,
      operationId: 'sync-pending',
    });
  });

  it('handles edit, add, reconcile, reopen, shelve, unshelve, info, client, changes, describe', async () => {
    const ctx = makeContext();
    await expect(executeIsolatedRemoteP4({ subcommand: 'edit', files: ['a.ts'] }, ctx)).resolves.toMatchObject({ ok: true, exitCode: 0 });
    await expect(executeIsolatedRemoteP4({ subcommand: 'add', files: ['b.ts'] }, ctx)).resolves.toMatchObject({ ok: true, exitCode: 0 });
    await expect(executeIsolatedRemoteP4({ subcommand: 'reconcile', preview: true }, ctx)).resolves.toMatchObject({ ok: true, preview: true });
    await expect(executeIsolatedRemoteP4({ subcommand: 'reconcile', files: ['a.ts'] }, ctx)).resolves.toMatchObject({ ok: true, exitCode: 0 });
    await expect(executeIsolatedRemoteP4({ subcommand: 'reopen', changelist: 'default', files: ['a.ts'] }, ctx)).resolves.toMatchObject({ ok: true, exitCode: 0 });
    await expect(executeIsolatedRemoteP4({ subcommand: 'reopen', changelist: '1234', files: ['a.ts'] }, ctx)).resolves.toMatchObject({
      ok: false,
      exitCode: 1,
      code: 'MEKA_P4_ISOLATED_CL_UNSUPPORTED',
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'shelve', changelist: '1234' }, ctx)).resolves.toMatchObject({
      ok: false,
      exitCode: 1,
      code: 'MEKA_P4_USE_REVIEW_TOOL',
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'unshelve', changelist: '1234' }, ctx)).resolves.toMatchObject({
      ok: false,
      exitCode: 1,
      code: 'MEKA_P4_ISOLATED_UNSHELVE_UNSUPPORTED',
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'info' }, ctx)).resolves.toMatchObject({ ok: true, action: 'info' });
    await expect(executeIsolatedRemoteP4({ subcommand: 'client' }, ctx)).resolves.toMatchObject({ ok: true, action: 'client' });
    await expect(executeIsolatedRemoteP4({ subcommand: 'describe', changelist: '12345' }, ctx)).resolves.toMatchObject({ ok: true, action: 'describe' });
    expect(ctx.p4Query).toHaveBeenCalledWith({ action: 'describe', changelist: 12345 });

    await executeIsolatedRemoteP4({ subcommand: 'changes', files: ['Assets/Scripts/...'] }, ctx);
    expect(ctx.p4Query).toHaveBeenCalledWith({ action: 'changes', paths: ['Assets/Scripts'], limit: 50 });

    const tooMany = Array.from({ length: 21 }, (_, i) => `dir/f${String(i)}.ts`);
    await expect(executeIsolatedRemoteP4({ subcommand: 'changes', files: tooMany }, ctx)).rejects.toMatchObject({
      code: 'MEKA_VCS_INVALID_INPUT',
    });
  });

  it('skips ensureCatalogue for server-side info/client/describe without subDir', async () => {
    const readCatalogue = vi.fn(async (): Promise<MekaVcsResult> => {
      throw new Error('offline');
    });
    const ctx = makeContext({ readCatalogue });
    await expect(executeIsolatedRemoteP4({ subcommand: 'info' }, ctx)).resolves.toMatchObject({ ok: true, action: 'info' });
    await expect(executeIsolatedRemoteP4({ subcommand: 'client' }, ctx)).resolves.toMatchObject({ ok: true, action: 'client' });
    await expect(executeIsolatedRemoteP4({ subcommand: 'describe', changelist: '12345' }, ctx)).resolves.toMatchObject({ ok: true, action: 'describe' });
    expect(readCatalogue).not.toHaveBeenCalled();

    const scopedCatalogue = vi.fn(async (): Promise<MekaVcsResult> => ({
      kind: 'catalogue',
      repositories: [{ id: 'p4:game', kind: 'p4', label: 'Game', relPath: 'game', rootCheckout: false, available: true }],
      singleRepositorySnapshot: false,
      filesSupported: true,
      verifiedGitRevert: false,
    }));
    const scopedCtx = makeContext({ readCatalogue: scopedCatalogue });
    await expect(executeIsolatedRemoteP4({ subcommand: 'info', workspacePath: 'game' }, scopedCtx)).resolves.toMatchObject({ ok: true, action: 'info' });
    await expect(executeIsolatedRemoteP4({ subcommand: 'changes' }, scopedCtx)).resolves.toMatchObject({ ok: true, action: 'changes' });
    expect(scopedCatalogue).toHaveBeenCalledTimes(2);
    expect(scopedCtx.p4Query).toHaveBeenCalledWith({ action: 'info', checkoutPath: 'game' });
  });

  it('rejects revert without files even in preview mode and batches delete/revert with partial failure aggregation', async () => {
    const ctx = makeContext();
    await expect(executeIsolatedRemoteP4({ subcommand: 'revert' }, ctx)).rejects.toMatchObject({
      code: 'MEKA_VCS_INVALID_INPUT',
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'revert', preview: true }, ctx)).rejects.toMatchObject({
      code: 'MEKA_VCS_INVALID_INPUT',
    });

    const revertPreview = await executeIsolatedRemoteP4(
      { subcommand: 'revert', preview: true, files: ['Assets/Scripts/a.cs', 'missing.cs'] },
      ctx,
    ) as { ok: boolean; preview: boolean; records: Array<{ path: string }> };
    expect(revertPreview).toMatchObject({ ok: true, preview: true });
    expect(revertPreview.records.map(r => r.path)).toEqual(['Assets/Scripts/a.cs']);
    expect(ctx.p4FileAction).not.toHaveBeenCalled();

    const files = Array.from({ length: 35 }, (_, i) => `src/f${String(i).padStart(2, '0')}.ts`);
    const p4FileAction = vi.fn(async (body) => ({
      ok: body.paths.length <= 30,
      operationId: 'op',
      action: body.action,
      repositoryId: body.repositoryId,
      code: 'PARTIAL',
      message: 'one failed',
      outcomes: body.paths.map((filePath: string) => filePath === 'src/f02.ts'
        ? { path: filePath, ok: false, code: 'STALE' as const, errorZh: '已过期' }
        : { path: filePath, ok: true }),
      resultZh: 'done',
    }));
    const batchCtx = makeContext({ p4FileAction });
    const res = await executeIsolatedRemoteP4({ subcommand: 'delete', files }, batchCtx) as {
      ok: boolean;
      exitCode: number;
      succeededPaths: string[];
      failedPaths: Array<{ path: string; code: string }>;
    };
    expect(p4FileAction).toHaveBeenCalledTimes(2);
    expect(p4FileAction.mock.calls[0]?.[0].paths).toHaveLength(32);
    expect(p4FileAction.mock.calls[1]?.[0].paths).toHaveLength(3);
    expect(res.ok).toBe(false);
    expect(res.exitCode).toBe(1);
    expect(res.succeededPaths).toHaveLength(34);
    expect(res.failedPaths).toEqual([{ path: 'src/f02.ts', code: 'STALE', errorZh: '已过期' }]);
  });

  it('falls back for legacy workspaces on transient readFailed/unavailable and numbered changelists while isolated fails closed', async () => {
    for (const kind of ['readFailed', 'unavailable'] as const) {
      const legacyFallback = vi.fn(async () => ({ ok: true, via: `legacy-${kind}` }));
      const legacyCatalogueCtx = makeContext({
        isIsolated: false,
        readCatalogue: vi.fn(async () => ({ kind })),
        fallbackExec: legacyFallback,
      });
      await expect(executeIsolatedRemoteP4({ subcommand: 'status' }, legacyCatalogueCtx)).resolves.toEqual({
        ok: true,
        via: `legacy-${kind}`,
      });
      expect(legacyFallback).toHaveBeenCalledOnce();

      const legacyRepoFallback = vi.fn(async () => ({ ok: true, via: `repo-${kind}` }));
      const legacyRepoCtx = makeContext({
        isIsolated: false,
        readRepository: vi.fn(async () => ({ kind })),
        fallbackExec: legacyRepoFallback,
      });
      await expect(executeIsolatedRemoteP4({ subcommand: 'opened' }, legacyRepoCtx)).resolves.toEqual({
        ok: true,
        via: `repo-${kind}`,
      });
      expect(legacyRepoFallback).toHaveBeenCalledOnce();

      const legacyDiffFallback = vi.fn(async () => ({ ok: true, via: `diff-${kind}` }));
      const legacyDiffCtx = makeContext({
        isIsolated: false,
        readAgentFileDiff: vi.fn(async () => ({ kind })),
        fallbackExec: legacyDiffFallback,
      });
      await expect(executeIsolatedRemoteP4({ subcommand: 'diff' }, legacyDiffCtx)).resolves.toEqual({
        ok: true,
        via: `diff-${kind}`,
      });
      expect(legacyDiffFallback).toHaveBeenCalledOnce();

      const isolatedFallback = vi.fn(async () => ({ ok: true }));
      const isolatedCtx = makeContext({
        isIsolated: true,
        readCatalogue: vi.fn(async () => ({ kind })),
        fallbackExec: isolatedFallback,
      });
      await expect(executeIsolatedRemoteP4({ subcommand: 'status' }, isolatedCtx)).rejects.toMatchObject({
        code: 'MEKA_VCS_UNAVAILABLE',
      });
      expect(isolatedFallback).not.toHaveBeenCalled();

      const isolatedRepoCtx = makeContext({
        isIsolated: true,
        readRepository: vi.fn(async () => ({ kind })),
        fallbackExec: isolatedFallback,
      });
      await expect(executeIsolatedRemoteP4({ subcommand: 'opened' }, isolatedRepoCtx)).rejects.toMatchObject({
        code: 'MEKA_VCS_UNAVAILABLE',
      });
      expect(isolatedFallback).not.toHaveBeenCalled();
    }

    const numberedClFallback = vi.fn(async () => ({ ok: true, via: 'numbered-cl' }));
    const numberedClCtx = makeContext({
      isIsolated: false,
      fallbackExec: numberedClFallback,
    });
    await expect(
      executeIsolatedRemoteP4({ subcommand: 'opened', changelist: '4242' }, numberedClCtx),
    ).resolves.toEqual({ ok: true, via: 'numbered-cl' });
    expect(numberedClFallback).toHaveBeenCalledOnce();
    expect(numberedClCtx.readCatalogue).not.toHaveBeenCalled();

    for (const failure of [
      { ok: false as const, code: 'WORKSPACE_VCS_UNAVAILABLE', message: 'temporarily unavailable' },
      { ok: false as const, code: 'PSB_UNREACHABLE', status: 503, message: 'upstream 503' },
    ]) {
      const legacyInfoFallback = vi.fn(async () => ({ ok: true, via: `p4query-${failure.code}` }));
      const legacyInfoCtx = makeContext({
        isIsolated: false,
        p4Query: vi.fn(async () => failure),
        fallbackExec: legacyInfoFallback,
      });
      await expect(executeIsolatedRemoteP4({ subcommand: 'info' }, legacyInfoCtx)).resolves.toEqual({
        ok: true,
        via: `p4query-${failure.code}`,
      });
      expect(legacyInfoFallback).toHaveBeenCalledOnce();

      const legacyPreviewFallback = vi.fn(async () => ({ ok: true, via: `sync-preview-${failure.code}` }));
      const legacyPreviewCtx = makeContext({
        isIsolated: false,
        p4Query: vi.fn(async (body) =>
          body.action === 'info'
            ? {
                ok: true as const,
                action: 'info' as const,
                p4Port: 'p4:1666',
                workspaceId: 'ws-1',
                workspaceTitle: 'ws-1',
                isolationMode: 'legacy' as const,
                ephemeral: false,
                depotRoot: '//depot',
                pathInWorkspace: '.',
                effectiveP4Revision: '@1',
                lastSyncedAt: 1,
                stdout: 'ok',
              }
            : failure,
        ),
        fallbackExec: legacyPreviewFallback,
      });
      await expect(
        executeIsolatedRemoteP4({ subcommand: 'sync', preview: true }, legacyPreviewCtx),
      ).resolves.toEqual({
        ok: true,
        via: `sync-preview-${failure.code}`,
      });
      expect(legacyPreviewFallback).toHaveBeenCalledOnce();

      const isolatedQueryFallback = vi.fn(async () => ({ ok: true, via: 'should-not-run' }));
      const isolatedQueryCtx = makeContext({
        isIsolated: true,
        p4Query: vi.fn(async () => failure),
        fallbackExec: isolatedQueryFallback,
      });
      await expect(executeIsolatedRemoteP4({ subcommand: 'info' }, isolatedQueryCtx)).resolves.toMatchObject({
        ok: false,
        exitCode: 1,
        code: failure.code,
      });
      await expect(
        executeIsolatedRemoteP4({ subcommand: 'sync', preview: true }, isolatedQueryCtx),
      ).resolves.toMatchObject({
        ok: false,
        exitCode: 1,
        code: failure.code,
      });
      expect(isolatedQueryFallback).not.toHaveBeenCalled();
    }
  });

  it('checks abort signal and assertCurrent before and after non-preview syncWorkspace', async () => {
    const preAborted = new AbortController();
    preAborted.abort(new Error('cancelled before sync'));
    const preAbortCtx = makeContext({ signal: preAborted.signal });
    await expect(executeIsolatedRemoteP4({ subcommand: 'sync' }, preAbortCtx)).rejects.toThrow('cancelled before sync');
    expect(preAbortCtx.syncWorkspace).not.toHaveBeenCalled();

    const preInvalidCtx = makeContext({
      assertCurrent: vi.fn(() => {
        throw Object.assign(new Error('session invalidated before sync'), { code: 'MEKA_REVIEW_AUTH_REQUIRED' });
      }),
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'sync' }, preInvalidCtx)).rejects.toMatchObject({
      code: 'MEKA_REVIEW_AUTH_REQUIRED',
    });
    expect(preInvalidCtx.syncWorkspace).not.toHaveBeenCalled();

    const midAbort = new AbortController();
    const postAbortCtx = makeContext({
      signal: midAbort.signal,
      syncWorkspace: vi.fn(async () => {
        midAbort.abort(new Error('cancelled during sync'));
        return {
          ok: true as const,
          inProgress: false as const,
          operationId: 'op-post',
          syncState: 'synced' as const,
          summaryZh: '同步完成',
        };
      }),
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'sync' }, postAbortCtx)).rejects.toThrow('cancelled during sync');
    expect(postAbortCtx.syncWorkspace).toHaveBeenCalledOnce();

    let assertCount = 0;
    const postInvalidCtx = makeContext({
      assertCurrent: vi.fn(() => {
        assertCount += 1;
        if (assertCount === 2) {
          throw Object.assign(new Error('session invalidated after sync'), { code: 'MEKA_REVIEW_AUTH_REQUIRED' });
        }
      }),
    });
    await expect(executeIsolatedRemoteP4({ subcommand: 'sync' }, postInvalidCtx)).rejects.toMatchObject({
      code: 'MEKA_REVIEW_AUTH_REQUIRED',
    });
    expect(postInvalidCtx.syncWorkspace).toHaveBeenCalledOnce();
    expect(assertCount).toBe(2);
  });
});

describe('Git pull and push guards', () => {
  it('validates pull args and builds fixed fast-forward commands', () => {
    expect(isAllowedGitPullArgs(undefined)).toBe(true);
    expect(isAllowedGitPullArgs([])).toBe(true);
    expect(isAllowedGitPullArgs(['--ff-only'])).toBe(true);
    expect(isAllowedGitPullArgs(['--rebase'])).toBe(false);
    expect(isAllowedGitPullArgs(['origin', 'main'])).toBe(false);

    expect(buildWorkspaceGitCommand({ action: 'pull' })).toEqual(['pull', '--ff-only', '--no-recurse-submodules']);
    expect(buildWorkspaceGitCommand({ action: 'write', subcommand: 'pull' })).toEqual(['pull', '--ff-only', '--no-recurse-submodules']);
    expect(buildWorkspaceGitCommand({ action: 'write', subcommand: 'pull', args: ['--ff-only'] })).toEqual(['pull', '--ff-only', '--no-recurse-submodules']);
    expect(() => buildWorkspaceGitCommand({ action: 'write', subcommand: 'pull', args: ['--rebase'] }))
      .toThrow(/empty args or \["--ff-only"\]/u);
    expect(() => buildWorkspaceGitCommand({ action: 'write', subcommand: 'push' }))
      .toThrow(/meka_pick_review_info/u);
  });

  it('requires writable workspace check for headless remote pull and formats sync result', async () => {
    const remote = vi.fn(async (req: { cmd: string; args?: readonly string[] }) => {
      if (req.cmd === 'pwd') return { exitCode: 0, signal: null, stdout: '/ws\n', stderr: '' };
      return { exitCode: 0, signal: null, stdout: 'ok', stderr: '' };
    });
    const result = await executeWorkspaceGit(
      { action: 'pull' },
      { workspacePath: '/ws', signal: new AbortController().signal, assertCurrent: () => {}, remote, headless: false },
    );
    expect(result.ok).toBe(true);
    expect(remote.mock.calls.find(call => call[0].cmd === 'git')?.[0].args?.slice(-3)).toEqual(['pull', '--ff-only', '--no-recurse-submodules']);

    expect(formatRemoteGitSyncResult({
      ok: true,
      inProgress: false,
      operationId: 'sync-git',
      syncState: 'synced',
      summaryZh: 'Git 已同步',
    })).toMatchObject({ executed: true, ok: true, exitCode: 0, operationId: 'sync-git' });
  });
});
