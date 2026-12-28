import { afterEach, describe, expect, it, vi } from 'vitest';

const sessionEvents = vi.hoisted(() => ({
  invalidated: new Set<() => void>(),
  stable: new Set<() => void>(),
}));

vi.mock('../../appSessionState.js', () => ({
  onAppSessionInvalidated: (listener: () => void) => {
    sessionEvents.invalidated.add(listener);
    return () => {
      sessionEvents.invalidated.delete(listener);
    };
  },
  onAppSessionStable: (listener: () => void) => {
    sessionEvents.stable.add(listener);
    return () => {
      sessionEvents.stable.delete(listener);
    };
  },
}));

import {
  clearPendingWorkspaceReleases,
  handleMekaPsbTerminalSessionStatus,
  hasPendingWorkspaceRelease,
  installPsbWorkspaceReleasePorts,
  listPendingWorkspaceReleases,
  onPendingWorkspaceReleasesChanged,
  releaseActivePsbWorkspacesForQuit,
  releasePsbWorkspaceForSession,
  resetPsbWorkspaceReleaseForTests,
  retryPendingWorkspaceReleases,
  type PsbWorkspaceReleasePorts,
} from '../psb-workspace-session-release.js';
import type { PsbSessionStatusResult } from '../../../shared/psb-remote-workspace.js';

afterEach(() => {
  resetPsbWorkspaceReleaseForTests();
});

function status(input: {
  sessionId?: string;
  workspaceId?: string;
  byMe?: boolean;
  occupied?: boolean;
}): PsbSessionStatusResult {
  const sessionId = input.sessionId ?? 'psb-session';
  const workspaceId = input.workspaceId ?? 'ws-1';
  return {
    session: {
      id: sessionId,
      workspaceId,
      clientId: 'client-1',
      title: null,
      agentKind: 'claude-code',
      status: 'idle',
    },
    workspace: {
      id: workspaceId,
      title: 'ws',
      clientId: 'client-1',
      clientName: 'box',
      clientOnline: true,
      clientPlatform: null,
      state: 'ready',
      templateKey: null,
      templateTitle: null,
      directoryName: null,
      clientPath: null,
      occupancy: {
        occupied: input.occupied ?? true,
        byMe: input.byMe ?? true,
        personId: '7',
        personName: 'me',
        occupiedAt: 1,
      },
      usable: true,
      unusableReason: null,
      sessionCount: 1,
      webUrl: null,
      sessionsWebUrl: null,
    },
  } as unknown as PsbSessionStatusResult;
}

function ports(overrides: Partial<PsbWorkspaceReleasePorts> = {}) {
  const releaseWorkspace = vi.fn(async () => undefined);
  const invalidateSessionStatus = vi.fn();
  const releaseTransports = vi.fn(async () => undefined);
  const deps: PsbWorkspaceReleasePorts = {
    readSessionStatus: vi.fn(async (id: string) => status({ sessionId: id })),
    releaseWorkspace,
    invalidateSessionStatus,
    releaseTransports,
    log: { info: vi.fn(), warn: vi.fn() },
    ...overrides,
  };
  installPsbWorkspaceReleasePorts(deps);
  return { deps, releaseWorkspace, invalidateSessionStatus, releaseTransports };
}describe('releasePsbWorkspaceForSession', () => {
  it('releases the workspace the session holds and frees the tunnel entries', async () => {
    const { releaseWorkspace, invalidateSessionStatus, releaseTransports } = ports();

    await handleMekaPsbTerminalSessionStatus({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
    }, 'deleted');
    expect(releaseWorkspace).toHaveBeenCalledWith('ws-1');
    expect(invalidateSessionStatus).toHaveBeenCalledWith('psb-session');
    expect(releaseTransports).toHaveBeenCalledWith({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
    });
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('closes archived task transports and invalidates session state without releasing the workspace', async () => {
    const { deps, releaseWorkspace, invalidateSessionStatus, releaseTransports } = ports();
    const session = { sessionId: 'local-1', remoteHostId: 'psb:psb-session' };

    await handleMekaPsbTerminalSessionStatus(session, 'archived');

    expect(invalidateSessionStatus).toHaveBeenCalledWith('psb-session');
    expect(releaseTransports).toHaveBeenCalledWith(session);
    expect(deps.readSessionStatus).not.toHaveBeenCalled();
    expect(releaseWorkspace).not.toHaveBeenCalled();
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('acknowledges a legacy archive release without touching occupancy or a possibly reopened task', async () => {
    const { deps, releaseWorkspace, invalidateSessionStatus, releaseTransports } = ports();

    await expect(releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-archived',
    })).resolves.toMatchObject({ ok: true, released: false });

    expect(deps.readSessionStatus).not.toHaveBeenCalled();
    expect(releaseWorkspace).not.toHaveBeenCalled();
    expect(invalidateSessionStatus).not.toHaveBeenCalled();
    expect(releaseTransports).not.toHaveBeenCalled();
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('is idempotent: an already-released workspace is a no-op success', async () => {
    const { releaseWorkspace } = ports({
      readSessionStatus: async (id) => status({ sessionId: id, occupied: false, byMe: false }),
    });

    const outcome = await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });

    expect(outcome).toEqual({ ok: true, released: false, reason: 'not-held' });
    expect(releaseWorkspace).not.toHaveBeenCalled();
  });

  it('does nothing for non-psb sessions (local / SSH / MCPRouter have no PSB lock)', async () => {
    const { deps } = ports();
    for (const remoteHostId of [null, undefined, '', 'ssh-host-1', 'mcpr:instance-1']) {
      await expect(releasePsbWorkspaceForSession({
        sessionId: 'local-1',
        remoteHostId,
        reason: 'session-deleted',
      })).resolves.toEqual({ ok: true, released: false, reason: 'not-psb' });
    }
    expect(deps.readSessionStatus).not.toHaveBeenCalled();
  });

  it('keeps a failed release for retry instead of swallowing it', async () => {
    let attempts = 0;
    const releaseWorkspace = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw Object.assign(new Error('[PSB_TUNNEL_UNREACHABLE] tunnel closed'), {
          failure: { code: 'TUNNEL_UNREACHABLE', messageKey: 'remoteWorkspace.error.clientOffline', message: null },
        });
      }
    });
    const { deps } = ports({ releaseWorkspace });

    const first = await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    expect(first.ok).toBe(false);
    if (first.ok) throw new Error('unreachable');
    expect(first.code).toBe('PSB_RELEASE_FAILED');
    expect(first.failureCode).toBe('TUNNEL_UNREACHABLE');
    const pending = listPendingWorkspaceReleases();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      reason: 'session-deleted',
      attempt: 1,
      failureCode: 'TUNNEL_UNREACHABLE',
      workspaceId: 'ws-1',
    });
    expect(hasPendingWorkspaceRelease(pending[0]!.key)).toBe(true);
    expect(deps.log.warn).toHaveBeenCalled();

    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('does not unlock the workspace while another active task still uses it', async () => {
    const siblingWorkspaceId = 'ws-1';
    const readSessionStatus = vi.fn(async (id: string) => status({ sessionId: id }));
    const { releaseWorkspace, releaseTransports, deps } = ports({
      readSessionStatus,
      workspaceIdForPsbSession: (psbSessionId) => (psbSessionId === 'psb-sibling' ? siblingWorkspaceId : null),
      listActivePsbSessions: async () => [
        { sessionId: 'local-1', psbSessionId: 'psb-session' },
        { sessionId: 'local-2', psbSessionId: 'psb-sibling' },
      ],
    });

    const outcome = await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });

    expect(outcome).toEqual({ ok: true, released: false, reason: 'workspace-in-use' });
    expect(releaseWorkspace).not.toHaveBeenCalled();
    expect(releaseTransports).toHaveBeenCalledWith({ sessionId: 'local-1', remoteHostId: 'psb:psb-session' });
    expect(listPendingWorkspaceReleases()).toEqual([]);
    expect(deps.log.info).toHaveBeenCalledWith(
      'psb workspace release skipped: another active task still uses the workspace',
      expect.objectContaining({ workspaceId: 'ws-1', checked: 'mapping' }),
    );
  });

  it('still releases when the other active task belongs to a different workspace', async () => {
    const { releaseWorkspace } = ports({
      workspaceIdForPsbSession: () => 'ws-other',
      listActivePsbSessions: async () => [
        { sessionId: 'local-1', psbSessionId: 'psb-session' },
        { sessionId: 'local-2', psbSessionId: 'psb-other' },
      ],
    });
    await expect(releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    })).resolves.toEqual({ ok: true, released: true, reason: 'released' });
    expect(releaseWorkspace).toHaveBeenCalledWith('ws-1');
  });

  it('falls back to the sibling PSB status when the local session→workspace map has no entry', async () => {
    const readSessionStatus = vi.fn(async (id: string) => (
      id === 'psb-sibling' ? status({ sessionId: id, workspaceId: 'ws-1' }) : status({ sessionId: id })
    ));
    const { releaseWorkspace } = ports({
      readSessionStatus,
      workspaceIdForPsbSession: () => null,
      listActivePsbSessions: async () => [
        { sessionId: 'local-1', psbSessionId: 'psb-session' },
        { sessionId: 'local-2', psbSessionId: 'psb-sibling' },
      ],
    });
    await expect(releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    })).resolves.toEqual({ ok: true, released: false, reason: 'workspace-in-use' });
    expect(releaseWorkspace).not.toHaveBeenCalled();
    expect(readSessionStatus).toHaveBeenCalledWith('psb-sibling');
  });

  it('applies the same in-use check to ledger retries', async () => {
    let siblings: Array<{ sessionId: string; psbSessionId: string }> = [];
    const releaseWorkspace = vi.fn(async () => {
      throw Object.assign(new Error('[PSB_TUNNEL_UNREACHABLE] tunnel closed'), {
        failure: {
          code: 'TUNNEL_UNREACHABLE',
          messageKey: 'remoteWorkspace.error.clientOffline',
          message: null,
        },
      });
    });
    ports({
      releaseWorkspace,
      workspaceIdForPsbSession: () => 'ws-1',
      listActivePsbSessions: async () => siblings,
    });
    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    expect(listPendingWorkspaceReleases()).toHaveLength(1);
    releaseWorkspace.mockClear();

    siblings = [{ sessionId: 'local-2', psbSessionId: 'psb-sibling' }];
    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(releaseWorkspace).not.toHaveBeenCalled();
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('keeps a ledger entry when the in-use check cannot be confirmed (unknown is not another task)', async () => {
    const releaseWorkspace = vi.fn(async () => {
      throw Object.assign(new Error('[PSB_TUNNEL_UNREACHABLE] tunnel closed'), {
        failure: {
          code: 'TUNNEL_UNREACHABLE',
          messageKey: 'remoteWorkspace.error.clientOffline',
          message: null,
        },
      });
    });
    let siblings: Array<{ sessionId: string; psbSessionId: string }> = [];
    let siblingLookupFails = false;
    const readSessionStatus = vi.fn(async (id: string) => {
      if (id === 'psb-sibling' && siblingLookupFails) {
        throw Object.assign(new Error('[PSB_TUNNEL_UNREACHABLE] tunnel closed'), {
          failure: {
            code: 'TUNNEL_UNREACHABLE',
            messageKey: 'remoteWorkspace.error.clientOffline',
            message: null,
          },
        });
      }
      return status({ sessionId: id });
    });
    const { releaseTransports } = ports({
      releaseWorkspace,
      readSessionStatus,
      workspaceIdForPsbSession: () => null,
      listActivePsbSessions: async () => siblings,
    });
    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    expect(listPendingWorkspaceReleases()).toHaveLength(1);
    releaseWorkspace.mockClear();
    releaseTransports.mockClear();

    siblings = [{ sessionId: 'local-2', psbSessionId: 'psb-sibling' }];
    siblingLookupFails = true;
    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 0,
      failed: 1,
    });
    expect(releaseWorkspace).not.toHaveBeenCalled();
    expect(listPendingWorkspaceReleases()).toHaveLength(1);

    siblingLookupFails = false;
    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(releaseWorkspace).not.toHaveBeenCalled();
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('does not release the workspace when the archived session has been restored and is active again', async () => {
    const releaseWorkspace = vi.fn(async () => {
      throw Object.assign(new Error('[PSB_TUNNEL_UNREACHABLE] tunnel closed'), {
        failure: {
          code: 'TUNNEL_UNREACHABLE',
          messageKey: 'remoteWorkspace.error.clientOffline',
          message: null,
        },
      });
    });
    let active: Array<{ sessionId: string; psbSessionId: string }> = [];
    const { releaseTransports, deps } = ports({
      releaseWorkspace,
      listActivePsbSessions: async () => active,
    });
    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    expect(listPendingWorkspaceReleases()).toHaveLength(1);
    releaseWorkspace.mockClear();
    releaseTransports.mockClear();

    active = [{ sessionId: 'local-1', psbSessionId: 'psb-session' }];
    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(releaseWorkspace).not.toHaveBeenCalled();
    expect(releaseTransports).not.toHaveBeenCalled();
    expect(listPendingWorkspaceReleases()).toEqual([]);
    expect(deps.log.info).toHaveBeenCalledWith(
      'psb pending workspace release resolved: the session is active again',
      expect.objectContaining({ sessionId: 'local-1' }),
    );
  });

  it('retries by workspaceId without reading the PSB session row again', async () => {
    let releaseAttempts = 0;
    const releaseWorkspace = vi.fn(async () => {
      releaseAttempts += 1;
      if (releaseAttempts === 1) {
        throw Object.assign(new Error('[PSB_TUNNEL_UNREACHABLE] tunnel closed'), {
          failure: { code: 'TUNNEL_UNREACHABLE', messageKey: 'remoteWorkspace.error.clientOffline', message: null },
        });
      }
    });
    const readSessionStatus = vi.fn(async (id: string) => status({ sessionId: id }));
    const { invalidateSessionStatus } = ports({ releaseWorkspace, readSessionStatus });

    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    expect(listPendingWorkspaceReleases()[0]?.workspaceId).toBe('ws-1');
    expect(readSessionStatus).toHaveBeenCalledTimes(1);

    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(readSessionStatus).toHaveBeenCalledTimes(1);
    expect(releaseWorkspace).toHaveBeenCalledTimes(2);
    expect(invalidateSessionStatus).toHaveBeenCalledWith('psb-session');
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('still releases by workspace when the PSB session is gone (404)', async () => {
    const releaseWorkspace = vi.fn(async () => undefined);
    const readSessionStatus = vi.fn<(id: string) => Promise<PsbSessionStatusResult>>(
      async () => {
        throw Object.assign(new Error('[NOT_FOUND] session is gone'), {
          failure: { code: 'NOT_FOUND', messageKey: 'remoteWorkspace.error.notFound', message: null },
        });
      },
    );
    ports({ releaseWorkspace, readSessionStatus });

    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    const entry = listPendingWorkspaceReleases()[0]!;
    expect(entry.workspaceId).toBeNull();

    readSessionStatus.mockImplementation(async (id: string) => status({ sessionId: id }));
    releaseWorkspace.mockImplementationOnce(async () => {
      throw Object.assign(new Error('[PSB_UNREACHABLE] timeout'), {
        failure: { code: 'PSB_UNREACHABLE', messageKey: 'remoteWorkspace.error.unreachable', message: null },
      });
    });
    await expect(retryPendingWorkspaceReleases()).resolves.toMatchObject({ failed: 1 });
    const withWorkspace = listPendingWorkspaceReleases().find((item) => item.key === entry.key);
    expect(withWorkspace?.workspaceId).toBe('ws-1');

    readSessionStatus.mockImplementation(async () => {
      throw Object.assign(new Error('[NOT_FOUND] session is gone'), {
        failure: { code: 'NOT_FOUND', messageKey: 'remoteWorkspace.error.notFound', message: null },
      });
    });
    const statusCallsBefore = readSessionStatus.mock.calls.length;
    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(readSessionStatus.mock.calls.length).toBe(statusCallsBefore);
    expect(releaseWorkspace).toHaveBeenCalledWith('ws-1');
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('records the locally mapped workspaceId even when the PSB session row is already 404', async () => {
    const readSessionStatus = vi.fn<(id: string) => Promise<PsbSessionStatusResult>>(
      async () => {
        throw Object.assign(new Error('[NOT_FOUND] session is gone'), {
          failure: { code: 'NOT_FOUND', messageKey: 'remoteWorkspace.error.notFound', message: null },
        });
      },
    );
    const releaseWorkspace = vi.fn(async () => undefined);
    ports({
      readSessionStatus,
      releaseWorkspace,
      workspaceIdForPsbSession: () => 'ws-mapped',
    });

    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    expect(listPendingWorkspaceReleases()[0]).toMatchObject({
      psbSessionId: 'psb-session',
      workspaceId: 'ws-mapped',
      failureCode: 'NOT_FOUND',
    });

    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(readSessionStatus).toHaveBeenCalledTimes(1);
    expect(releaseWorkspace).toHaveBeenCalledWith('ws-mapped');
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('evicts a workspace retry with the explicit NOT_FOUND attribution instead of retrying forever', async () => {
    const releaseWorkspace = vi.fn(async () => {
      throw Object.assign(new Error('[NOT_FOUND] workspace is gone'), {
        failure: { code: 'NOT_FOUND', messageKey: 'remoteWorkspace.error.notFound', message: null },
      });
    });
    const { deps } = ports({ releaseWorkspace });
    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    releaseWorkspace.mockClear();
    releaseWorkspace.mockImplementation(async () => {
      throw Object.assign(new Error('[NOT_FOUND] workspace is gone'), {
        failure: { code: 'NOT_FOUND', messageKey: 'remoteWorkspace.error.notFound', message: null },
      });
    });

    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(listPendingWorkspaceReleases()).toEqual([]);
    expect(deps.log.warn).toHaveBeenCalledWith(
      'psb pending workspace release dropped: attribution=workspace-unavailable',
      expect.objectContaining({ workspaceId: 'ws-1', attribution: 'workspace-missing' }),
    );
  });

  it('evicts a session-only entry when the PSB session is gone (no workspaceId to release)', async () => {
    const readSessionStatus = vi.fn(async () => {
      throw Object.assign(new Error('[NOT_FOUND] session is gone'), {
        failure: { code: 'NOT_FOUND', messageKey: 'remoteWorkspace.error.notFound', message: null },
      });
    });
    const { deps } = ports({ readSessionStatus });
    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    expect(listPendingWorkspaceReleases()).toHaveLength(1);

    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(listPendingWorkspaceReleases()).toEqual([]);
    expect(deps.log.warn).toHaveBeenCalledWith(
      'psb pending workspace release evicted: attribution=session-missing',
      expect.objectContaining({ psbSessionId: 'psb-session', failureCode: 'NOT_FOUND' }),
    );
  });

  it('drops a pending release at an account boundary instead of releasing with the new identity', async () => {
    let scope = 'owner-a:1';
    const releaseWorkspace = vi.fn(async () => {
      throw Object.assign(new Error('[PSB_UNREACHABLE] timeout'), {
        failure: { code: 'PSB_UNREACHABLE', messageKey: 'remoteWorkspace.error.unreachable', message: null },
      });
    });
    ports({
      releaseWorkspace,
      currentDataOwnerScope: () => scope,
    });
    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    expect(listPendingWorkspaceReleases()).toHaveLength(1);

    scope = 'owner-b:2';
    releaseWorkspace.mockClear();
    await expect(retryPendingWorkspaceReleases()).resolves.toEqual({
      attempted: 1,
      released: 1,
      failed: 0,
    });
    expect(releaseWorkspace).not.toHaveBeenCalled();
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('clears the ledger on teardown (dispose) instead of leaking it across accounts', async () => {
    const { releaseWorkspace } = ports({
      releaseWorkspace: vi.fn(async () => {
        throw Object.assign(new Error('[PSB_UNREACHABLE] timeout'), {
          failure: { code: 'PSB_UNREACHABLE', messageKey: 'remoteWorkspace.error.unreachable', message: null },
        });
      }),
    });
    expect(releaseWorkspace).toBeTypeOf('function');
    await releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    });
    expect(listPendingWorkspaceReleases()).toHaveLength(1);
    clearPendingWorkspaceReleases();
    expect(listPendingWorkspaceReleases()).toEqual([]);
  });

  it('counts a not-held retry as successful and still clears the ledger entry', async () => {
    const { deps } = ports({
      readSessionStatus: vi.fn(async () => {
        throw Object.assign(new Error('[PSB_TUNNEL_UNREACHABLE] tunnel closed'), {
          failure: { code: 'TUNNEL_UNREACHABLE', messageKey: 'remoteWorkspace.error.clientOffline', message: null },
        });
      }),
    });
    await expect(releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    })).resolves.toMatchObject({ ok: false });
    expect(listPendingWorkspaceReleases()).toHaveLength(1);
    (deps.readSessionStatus as ReturnType<typeof vi.fn>).mockImplementation(
      async (id: string) => status({ sessionId: id, occupied: false, byMe: false }),
    );
    await expect(retryPendingWorkspaceReleases()).resolves.toMatchObject({ released: 1 });
    expect(listPendingWorkspaceReleases()).toEqual([]);
    clearPendingWorkspaceReleases();
  });

  it('releases every active psb session in parallel on app quit', async () => {
    const { releaseWorkspace } = ports();
    const outcome = await releaseActivePsbWorkspacesForQuit({
      listActiveSessions: async () => [
        { sessionId: 'local-1', remoteHostId: 'psb:s1' },
        { sessionId: 'local-2', remoteHostId: 'psb:s2' },
        { sessionId: 'local-3', remoteHostId: 'ssh-host-1' },
        { sessionId: 'local-4', remoteHostId: null },
      ],
    });
    expect(outcome).toEqual({ attempted: 2, released: 2, failed: 0 });
    expect(releaseWorkspace).toHaveBeenCalledTimes(2);
  });

  it('is a no-op before the desktop wiring is installed (Node Host / early boot)', async () => {
    await expect(releasePsbWorkspaceForSession({
      sessionId: 'local-1',
      remoteHostId: 'psb:psb-session',
      reason: 'session-deleted',
    })).resolves.toEqual({ ok: true, released: false, reason: 'not-wired' });
  });

  it('filters pending workspace releases strictly by active dataOwnerScope and notifies listeners on session transitions', async () => {
    let scope: string | null = 'cloud:owner-a:1';
    ports({
      currentDataOwnerScope: () => scope,
      releaseWorkspace: vi.fn(async () => {
        throw Object.assign(new Error('network blip'), { code: 'TRANSIENT' });
      }),
    });

    await expect(releasePsbWorkspaceForSession({
      sessionId: 'local-a',
      remoteHostId: 'psb:psb-session-a',
      reason: 'session-deleted',
    })).resolves.toMatchObject({ ok: false });

    expect(listPendingWorkspaceReleases()).toHaveLength(1);
    expect(listPendingWorkspaceReleases()[0]?.psbSessionId).toBe('psb-session-a');

    const received: number[] = [];
    const stop = onPendingWorkspaceReleasesChanged((releases) => {
      received.push(releases.length);
    });

    scope = null;
    expect(listPendingWorkspaceReleases()).toEqual([]);
    for (const listener of sessionEvents.invalidated) listener();
    expect(received).toEqual([0]);

    scope = 'cloud:owner-b:2';
    expect(listPendingWorkspaceReleases()).toEqual([]);
    for (const listener of sessionEvents.stable) listener();
    expect(received).toEqual([0, 0]);

    scope = 'cloud:owner-a:1';
    expect(listPendingWorkspaceReleases()).toHaveLength(1);
    for (const listener of sessionEvents.stable) listener();
    expect(received).toEqual([0, 0, 1]);
    stop();
  });
});
