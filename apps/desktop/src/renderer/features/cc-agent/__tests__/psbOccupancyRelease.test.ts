// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __testing as dataOwnerTesting, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  __testing,
  flushPsbSessionReleases,
  listPendingWorkspaceReleasesFromMain,
  listPsbSessionReleases,
  psbOccupancyReleaseRecordOfSession,
  psbMainOwnsSessionEndRelease,
  refreshPendingWorkspaceReleases,
  releasePsbOccupancyForEndedSession,
  retryPendingWorkspaceReleasesInMain,
  subscribePendingWorkspaceReleases,
  watchPendingWorkspaceReleases,
} from '../psbOccupancyRelease';

function makeBridge(releaseWorkspaceForSession: ReturnType<typeof vi.fn>) {
  return { releaseWorkspaceForSession } as never;
}

function legacyBridge() {
  return {} as never;
}

beforeEach(() => {
  __testing.reset();
  __testing.setBridge(null);
});

afterEach(() => {
  dataOwnerTesting.reset();
});

describe('PSB session-end occupancy release', () => {
  it('derives the release obligation from a PSB session row only', () => {
    expect(psbOccupancyReleaseRecordOfSession(
      { id: 'local-1', remoteHostId: 'psb:psb-1' },
      'session-deleted',
    )).toMatchObject({ localSessionId: 'local-1', psbSessionId: 'psb-1', reason: 'session-deleted' });
    expect(psbOccupancyReleaseRecordOfSession({ id: 'local-1', remoteHostId: 'mcpr:x' }, 'session-deleted')).toBeNull();
    expect(psbOccupancyReleaseRecordOfSession({ id: 'local-1', remoteHostId: null }, 'session-deleted')).toBeNull();
    expect(psbOccupancyReleaseRecordOfSession(null, 'session-deleted')).toBeNull();
  });

  it('does not re-report a release when main owns session-end release (main authority)', async () => {
    const releaseWorkspaceForSession = vi.fn(async () => undefined);
    __testing.setBridge(() => makeBridge(releaseWorkspaceForSession));
    expect(psbMainOwnsSessionEndRelease()).toBe(true);

    const record = psbOccupancyReleaseRecordOfSession(
      { id: 'local-1', remoteHostId: 'psb:psb-1' },
      'session-deleted',
    );
    await expect(releasePsbOccupancyForEndedSession(record)).resolves.toBe('main-authority');
    expect(releaseWorkspaceForSession).not.toHaveBeenCalled();
    expect(listPsbSessionReleases()).toHaveLength(0);
  });

  it('clears a legacy record for the same task instead of delivering it a second time', async () => {
    const record = psbOccupancyReleaseRecordOfSession(
      { id: 'local-seed', remoteHostId: 'psb:psb-seed' },
      'session-deleted',
    );
    __testing.setBridge(legacyBridge);
    expect(psbMainOwnsSessionEndRelease()).toBe(false);
    await expect(releasePsbOccupancyForEndedSession(record)).resolves.toBe('pending-port');
    expect(listPsbSessionReleases()).toHaveLength(1);

    const releaseWorkspaceForSession = vi.fn(async () => undefined);
    __testing.setBridge(() => makeBridge(releaseWorkspaceForSession));
    await expect(releasePsbOccupancyForEndedSession(record)).resolves.toBe('main-authority');
    expect(releaseWorkspaceForSession).not.toHaveBeenCalled();
    expect(listPsbSessionReleases()).toHaveLength(0);
  });

  it('keeps an old-build obligation until the upgraded main can take it, then delivers it once', async () => {
    const record = psbOccupancyReleaseRecordOfSession(
      { id: 'local-2', remoteHostId: 'psb:psb-2' },
      'session-deleted',
    );

    __testing.setBridge(legacyBridge);
    await expect(releasePsbOccupancyForEndedSession(record)).resolves.toBe('pending-port');
    expect(listPsbSessionReleases()).toHaveLength(1);

    const releaseWorkspaceForSession = vi.fn(async () => undefined);
    __testing.setBridge(() => makeBridge(releaseWorkspaceForSession));
    await expect(flushPsbSessionReleases()).resolves.toEqual({ attempted: 1, released: 1, retained: 0 });
    expect(releaseWorkspaceForSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'local-2',
      remoteHostId: 'psb:psb-2',
      reason: 'session-deleted',
    }));
    expect(listPsbSessionReleases()).toHaveLength(0);
  });

  it('replays legacy deletion but not archive release records after upgrade', async () => {
    window.localStorage.setItem(__testing.storageKey, JSON.stringify({
      records: [
        { localSessionId: 'local-archive', psbSessionId: 'psb-archive', reason: 'session-archived' },
        { localSessionId: 'local-delete', psbSessionId: 'psb-delete', reason: 'session-deleted' },
      ],
    }));
    const releaseWorkspaceForSession = vi.fn(async () => undefined);
    __testing.setBridge(() => makeBridge(releaseWorkspaceForSession));

    await expect(flushPsbSessionReleases()).resolves.toEqual({ attempted: 1, released: 1, retained: 0 });
    expect(releaseWorkspaceForSession).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'local-delete',
      remoteHostId: 'psb:psb-delete',
      reason: 'session-deleted',
    });
    expect(listPsbSessionReleases()).toHaveLength(0);
  });

  it('retains a transient delivery failure with backoff instead of silently dropping it', async () => {
    const record = psbOccupancyReleaseRecordOfSession(
      { id: 'local-3', remoteHostId: 'psb:psb-3' },
      'session-deleted',
    );
    __testing.setBridge(legacyBridge);
    await releasePsbOccupancyForEndedSession(record);

    __testing.setBridge(() => makeBridge(vi.fn(async () => {
      throw new Error('[PSB_REMOTE_UNAVAILABLE] cannot reach PSB');
    })));
    await expect(flushPsbSessionReleases()).resolves.toEqual({ attempted: 1, released: 0, retained: 1 });
    const pending = listPsbSessionReleases();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ localSessionId: 'local-3', attempts: 1 });
    expect(pending[0]!.nextAttemptAt).toBeGreaterThan(Date.now());

    await expect(flushPsbSessionReleases()).resolves.toEqual({ attempted: 0, released: 0, retained: 0 });
  });

  it('treats "already free / not found" as done so the ledger does not retry forever', async () => {
    const record = psbOccupancyReleaseRecordOfSession(
      { id: 'local-4', remoteHostId: 'psb:psb-4' },
      'session-stopped',
    );
    __testing.setBridge(legacyBridge);
    await releasePsbOccupancyForEndedSession(record);

    __testing.setBridge(() => makeBridge(vi.fn(async () => {
      throw new Error('[NOT_FOUND] workspace is gone');
    })));
    await expect(flushPsbSessionReleases()).resolves.toEqual({ attempted: 1, released: 1, retained: 0 });
    expect(listPsbSessionReleases()).toHaveLength(0);
  });

  it('drops a legacy record that has no local session id instead of pending forever', async () => {
    window.localStorage.setItem(__testing.storageKey, JSON.stringify({
      records: [{
        psbSessionId: 'psb-orphan',
        reason: 'session-deleted',
        enqueuedAt: 1,
        attempts: 0,
        nextAttemptAt: 0,
        dataOwnerId: null,
      }],
    }));
    const releaseWorkspaceForSession = vi.fn(async () => undefined);
    __testing.setBridge(() => makeBridge(releaseWorkspaceForSession));

    await expect(flushPsbSessionReleases()).resolves.toEqual({ attempted: 1, released: 1, retained: 0 });
    expect(releaseWorkspaceForSession).not.toHaveBeenCalled();
    expect(listPsbSessionReleases()).toHaveLength(0);
  });

  it('treats a main-retained failure as delivered: main owns the retry, the renderer ledger does not', async () => {
    const record = psbOccupancyReleaseRecordOfSession(
      { id: 'local-5', remoteHostId: 'psb:psb-5' },
      'session-deleted',
    );
    __testing.setBridge(legacyBridge);
    await releasePsbOccupancyForEndedSession(record);

    __testing.setBridge(() => ({
      releaseWorkspaceForSession: vi.fn(async () => ({
        ok: false,
        released: false,
        reason: 'retained',
        failureCode: 'PSB_UNREACHABLE',
        message: 'PSB unreachable',
      })),
    }) as never);
    await expect(flushPsbSessionReleases()).resolves.toEqual({ attempted: 1, released: 1, retained: 0 });
    expect(listPsbSessionReleases()).toHaveLength(0);
  });

  it('keeps the event pending when main has not wired its release port yet', async () => {
    const record = psbOccupancyReleaseRecordOfSession(
      { id: 'local-6', remoteHostId: 'psb:psb-6' },
      'session-deleted',
    );
    __testing.setBridge(legacyBridge);
    await releasePsbOccupancyForEndedSession(record);

    __testing.setBridge(() => ({
      releaseWorkspaceForSession: vi.fn(async () => ({
        ok: true,
        released: false,
        reason: 'not-wired',
        failureCode: null,
        message: null,
      })),
    }) as never);
    await expect(flushPsbSessionReleases()).resolves.toEqual({ attempted: 1, released: 0, retained: 1 });
    expect(listPsbSessionReleases()).toHaveLength(1);
    expect(listPsbSessionReleases()[0]).toMatchObject({ localSessionId: 'local-6', attempts: 1 });
  });
});

describe('main pending-release ledger view', () => {
  const pending = {
    key: 'local-7\u0000session-archived',
    psbSessionId: 'psb-7',
    remoteHostId: 'psb:psb-7',
    workspaceId: 'ws-7',
    reason: 'session-archived' as const,
    attempt: 2,
    lastError: 'PSB unreachable',
    failureCode: 'PSB_UNREACHABLE',
    updatedAt: 1,
  };

  it('refreshes the snapshot from main and notifies subscribers', async () => {
    const pendingWorkspaceReleases = vi.fn(async () => ({ releases: [pending] }));
    __testing.setBridge(() => ({ pendingWorkspaceReleases }) as never);
    const listener = vi.fn();
    const unsubscribe = subscribePendingWorkspaceReleases(listener);

    await refreshPendingWorkspaceReleases();
    expect(listPendingWorkspaceReleasesFromMain()).toEqual([pending]);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(pendingWorkspaceReleases).toHaveBeenCalledTimes(1);
  });

  it('retries through main and replaces the snapshot with the post-retry ledger', async () => {
    const retryPendingWorkspaceReleases = vi.fn(async () => ({
      attempted: 1,
      released: 1,
      failed: 0,
      releases: [],
    }));
    __testing.setBridge(() => ({ retryPendingWorkspaceReleases }) as never);

    await expect(retryPendingWorkspaceReleasesInMain()).resolves.toMatchObject({
      attempted: 1,
      released: 1,
    });
    expect(listPendingWorkspaceReleasesFromMain()).toEqual([]);
  });

  it('subscribes to main pushes; an old preload without the methods degrades to an empty view', async () => {
    const handler: { current: ((event: { releases: readonly unknown[] }) => void) | null } = {
      current: null,
    };
    const onPendingWorkspaceReleasesChanged = vi.fn(
      (next: (event: { releases: readonly unknown[] }) => void) => {
        handler.current = next;
        return () => {
          handler.current = null;
        };
      },
    );
    __testing.setBridge(() => ({
      onPendingWorkspaceReleasesChanged,
      pendingWorkspaceReleases: vi.fn(async () => ({ releases: [] })),
    }) as never);

    const stop = watchPendingWorkspaceReleases();
    await Promise.resolve();
    handler.current?.({ releases: [pending] });
    expect(listPendingWorkspaceReleasesFromMain()).toEqual([pending]);
    stop();
    expect(handler.current).toBeNull();

    __testing.reset();
    __testing.setBridge(() => ({}) as never);
    await expect(refreshPendingWorkspaceReleases()).resolves.toEqual([]);
    expect(watchPendingWorkspaceReleases()).toBeTypeOf('function');
  });

  it('clears main pending releases on owner switch, drops stale reads and pushes, and re-fetches for the new owner', async () => {
    setDataOwnerGeneration('user-a', 1);
    const staleRefresh = Promise.withResolvers<{ releases: readonly (typeof pending)[] }>();
    const nextOwnerPending = { ...pending, key: 'local-8\u0000session-archived', workspaceId: 'ws-8' };
    const nextRefresh = Promise.withResolvers<{ releases: readonly (typeof pending)[] }>();
    const pushHandler: {
      current: ((event: { releases: readonly (typeof pending)[] }, ownerStamp?: unknown) => void) | null;
    } = { current: null };
    const pendingWorkspaceReleases = vi.fn()
      .mockImplementationOnce(() => staleRefresh.promise)
      .mockImplementationOnce(() => nextRefresh.promise);
    const onPendingWorkspaceReleasesChanged = vi.fn(
      (handler: (event: { releases: readonly (typeof pending)[] }, ownerStamp?: unknown) => void) => {
        pushHandler.current = handler;
        return () => {
          pushHandler.current = null;
        };
      },
    );
    __testing.setBridge(() => ({
      pendingWorkspaceReleases,
      onPendingWorkspaceReleasesChanged,
    }) as never);

    const stop = watchPendingWorkspaceReleases();
    pushHandler.current?.({ releases: [pending] }, { dataOwnerId: 'user-a', ownerGeneration: 1 });
    expect(listPendingWorkspaceReleasesFromMain()).toEqual([pending]);

    setDataOwnerGeneration('user-b', 2);
    expect(listPendingWorkspaceReleasesFromMain()).toEqual([]);
    expect(pendingWorkspaceReleases).toHaveBeenCalledTimes(2);

    staleRefresh.resolve({ releases: [pending] });
    await Promise.resolve();
    await Promise.resolve();
    expect(listPendingWorkspaceReleasesFromMain()).toEqual([]);

    pushHandler.current?.({ releases: [pending] }, { dataOwnerId: 'user-a', ownerGeneration: 1 });
    expect(listPendingWorkspaceReleasesFromMain()).toEqual([]);

    nextRefresh.resolve({ releases: [nextOwnerPending] });
    await Promise.resolve();
    await Promise.resolve();
    expect(listPendingWorkspaceReleasesFromMain()).toEqual([nextOwnerPending]);
    stop();
  });
});

