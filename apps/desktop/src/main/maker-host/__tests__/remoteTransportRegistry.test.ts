import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createMekaRemoteTransportLifecycle,
  hasRemoteHostTransport,
  hasRemoteTransport,
  listRemoteHostTransports,
  listRemoteTransports,
  registerRemoteHostTransport,
  registerRemoteTransport,
  releaseAllRemoteTransports,
  releaseMcprSessionTransportsIfUnused,
  releaseRemoteHostTransport,
  releaseRemoteTransport,
  resetRemoteTransportRegistryForTests,
  setRemoteTransportLogger,
} from '../remoteTransportRegistry';

afterEach(() => {
  resetRemoteTransportRegistryForTests();
});

describe('remote transport registry', () => {
  it('releases the registered transport exactly once', async () => {
    const dispose = vi.fn(async () => undefined);
    registerRemoteTransport('session-1', 'mcpr:instance-1', dispose, 1000);

    expect(hasRemoteTransport('session-1')).toBe(true);
    await expect(releaseRemoteTransport('session-1', 'agent-close')).resolves.toBe(true);
    await expect(releaseRemoteTransport('session-1', 'worker-close')).resolves.toBe(false);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(hasRemoteTransport('session-1')).toBe(false);
  });

  it('does nothing for a session that never opened a transport', async () => {
    await expect(releaseRemoteTransport('unknown', 'session-close')).resolves.toBe(false);
  });

  it('swallows a dispose failure so a retirement path never throws', async () => {
    const warnings: Array<{ message: string; details?: Record<string, unknown> }> = [];
    setRemoteTransportLogger({
      warn: (message, details) => warnings.push({ message, details }),
    });
    registerRemoteTransport('session-2', 'ssh:host-a', async () => {
      throw new Error('socket already gone');
    });

    await expect(releaseRemoteTransport('session-2', 'session-close')).resolves.toBe(false);
    expect(hasRemoteTransport('session-2')).toBe(false);
    expect(warnings[0]?.message).toBe('remote transport dispose failed');
    expect(warnings[0]?.details).toMatchObject({ sessionId: 'session-2', reason: 'session-close' });
  });

  it('disposes the previous transport when a session id is reused and ignores its late release', async () => {
    const first = vi.fn(async () => undefined);
    const second = vi.fn(async () => undefined);
    const previous = registerRemoteTransport('session-3', 'mcpr:instance-1', first, 1000);
    const current = registerRemoteTransport('session-3', 'mcpr:instance-2', second, 2000);

    await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    expect(listRemoteTransports()).toEqual([
      { sessionId: 'session-3', hostId: 'mcpr:instance-2', openedAt: 2000 },
    ]);

    await expect(previous.release('agent-close')).resolves.toBe(false);
    expect(second).not.toHaveBeenCalled();
    await expect(current.release('agent-close')).resolves.toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('exposes a snapshot for diagnostics', () => {
    registerRemoteTransport('a', 'mcpr:x', async () => undefined, 1);
    registerRemoteTransport('b', 'ssh:y', async () => undefined, 2);
    expect(listRemoteTransports()).toEqual([
      { sessionId: 'a', hostId: 'mcpr:x', openedAt: 1 },
      { sessionId: 'b', hostId: 'ssh:y', openedAt: 2 },
    ]);
  });
});

/**
 * `psb:` 的 Codex app-server 连接按**隧道身份**复用（Maker 会话可以在同一 PSB 会话上重建
 * runtime），所以它有自己的作用域。两档登记都在同一张诊断表里，会话结束 / 应用退出都走
 * 同一个释放入口 —— 少了任何一档，PSB 侧会一直把这条隧道算成「活动」，牵住 stop / commit。
 */
describe('remote transport registry (host scope)', () => {
  it('registers and releases a host-scoped transport exactly once', async () => {
    const dispose = vi.fn(async () => undefined);
    registerRemoteHostTransport('psb:s1', dispose, 100);
    expect(hasRemoteHostTransport('psb:s1')).toBe(true);
    expect(listRemoteHostTransports()).toEqual([{ hostId: 'psb:s1', openedAt: 100 }]);

    await expect(releaseRemoteHostTransport('psb:s1', 'session-end')).resolves.toBe(true);
    await expect(releaseRemoteHostTransport('psb:s1', 'app-quit')).resolves.toBe(false);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(hasRemoteHostTransport('psb:s1')).toBe(false);
  });

  // F1/B1, unit: registering a replacement calls the old disposer, which can synchronously
  // report close. The old replacement test never re-entered the registry from that disposer.
  // Only a vacant host entry lets the PSB transport's terminal callback release the control channel.
  it('preserves the replacement and its control channel when old disposal reports close', async () => {
    const hostId = 'psb:s1';
    const releaseControl = vi.fn();
    const staleClose: Array<{ isCurrent: boolean; removed: boolean }> = [];
    const first = vi.fn(async () => {
      staleClose.push({ isCurrent: previous.isCurrent(), removed: previous.unregister('transport-closed') });
      if (!hasRemoteHostTransport(hostId)) releaseControl();
    });
    const second = vi.fn(async () => {
      if (!hasRemoteHostTransport(hostId)) releaseControl();
    });
    const previous = registerRemoteHostTransport(hostId, first, 1);
    const current = registerRemoteHostTransport(hostId, second, 2);
    await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    expect(staleClose).toEqual([{ isCurrent: false, removed: false }]);
    expect(listRemoteHostTransports()).toEqual([{ hostId: 'psb:s1', openedAt: 2 }]);
    expect(current.isCurrent()).toBe(true);
    expect(second).not.toHaveBeenCalled();
    expect(releaseControl).not.toHaveBeenCalled();
    await expect(releaseRemoteHostTransport(hostId, 'session-end')).resolves.toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(releaseControl).toHaveBeenCalledTimes(1);
  });

  it('unregisters a naturally closed host transport without disposing it again', async () => {
    const dispose = vi.fn(async () => undefined);
    const registration = registerRemoteHostTransport('psb:s1', dispose);
    expect(registration.unregister('transport-closed')).toBe(true);
    expect(hasRemoteHostTransport('psb:s1')).toBe(false);
    await expect(registration.release('session-end')).resolves.toBe(false);
    expect(dispose).not.toHaveBeenCalled();
  });

  it('releases both scopes on app quit', async () => {
    const sessionDispose = vi.fn(async () => undefined);
    const hostDispose = vi.fn(async () => undefined);
    registerRemoteTransport('local-1', 'mcpr:instance-1', sessionDispose);
    registerRemoteHostTransport('psb:s1', hostDispose);
    await expect(releaseAllRemoteTransports('app-quit')).resolves.toEqual({ sessions: 1, hosts: 1 });
    expect(sessionDispose).toHaveBeenCalledTimes(1);
    expect(hostDispose).toHaveBeenCalledTimes(1);
    expect(listRemoteTransports()).toEqual([]);
    expect(listRemoteHostTransports()).toEqual([]);
  });

  // R1 P1, unit: a synchronous disposer can register another generation during a bulk close.
  it('releases only the entries present at the start of a bulk close', async () => {
    const hostId = 'psb:s1';
    const oldHostDispose = vi.fn(async () => undefined);
    const replacementDispose = vi.fn(async () => undefined);
    const oldHost = registerRemoteHostTransport(hostId, oldHostDispose);
    const replacement = Promise.withResolvers<ReturnType<typeof registerRemoteHostTransport>>();
    registerRemoteTransport('session-1', hostId, async () => {
      replacement.resolve(registerRemoteHostTransport(hostId, replacementDispose));
    });
    const otherDispose = vi.fn(async () => undefined);
    registerRemoteHostTransport('psb:other', otherDispose);

    await expect(releaseAllRemoteTransports('app-quit')).resolves.toEqual({ sessions: 1, hosts: 2 });
    expect(oldHost.isCurrent()).toBe(false);
    expect(oldHostDispose).toHaveBeenCalledOnce();
    expect(otherDispose).toHaveBeenCalledOnce();
    expect((await replacement.promise).isCurrent()).toBe(true);
    expect(replacementDispose).not.toHaveBeenCalled();
  });

  // R1 P1, unit: a pending session disposer must not leave the host lookup until after its await.
  it('keeps a replacement registered while an older lifecycle close awaits disposal', async () => {
    const lifecycle = createMekaRemoteTransportLifecycle();
    const sessionId = 'session-1';
    const hostId = 'psb:s1';
    const oldOptions = {};
    const replacementOptions = {};
    const sessionDisposed = Promise.withResolvers<void>();
    lifecycle.start(sessionId, hostId, oldOptions);
    registerRemoteTransport(sessionId, hostId, () => sessionDisposed.promise);
    const oldHostDispose = vi.fn(async () => undefined);
    const oldHost = registerRemoteHostTransport(hostId, oldHostDispose);

    const closing = lifecycle.release(sessionId, hostId, oldOptions, 'session-close');
    expect(oldHost.isCurrent()).toBe(false);
    expect(oldHostDispose).not.toHaveBeenCalled();
    lifecycle.start(sessionId, hostId, replacementOptions);
    const replacementDispose = vi.fn(async () => undefined);
    const replacementSessionDispose = vi.fn(async () => undefined);
    const replacementSession = registerRemoteTransport(sessionId, hostId, replacementSessionDispose);
    const replacement = registerRemoteHostTransport(hostId, replacementDispose);
    sessionDisposed.resolve();
    await closing;
    lifecycle.forget(sessionId, hostId, oldOptions);

    // A duplicate late notification from the old runtime also has no ownership.
    await lifecycle.release(sessionId, hostId, oldOptions, 'late-close');
    expect(oldHostDispose).toHaveBeenCalledOnce();
    expect(replacement.isCurrent()).toBe(true);
    expect(replacementDispose).not.toHaveBeenCalled();
    expect(replacementSession.isCurrent()).toBe(true);
    expect(replacementSessionDispose).not.toHaveBeenCalled();

    await lifecycle.release(sessionId, hostId, replacementOptions, 'session-close');
    expect(replacementDispose).toHaveBeenCalledOnce();
    expect(replacementSessionDispose).toHaveBeenCalledOnce();
  });

  it('ref-counts concurrent Codex sessions sharing one mcpr host and releases only on the last close', async () => {
    const lifecycle = createMekaRemoteTransportLifecycle();
    const hostId = 'mcpr:instance-1';
    const firstOpts = {};
    const secondOpts = {};
    const hostDispose = vi.fn(async () => undefined);

    lifecycle.start('codex-a', hostId, firstOpts);
    lifecycle.start('codex-b', hostId, secondOpts);
    registerRemoteHostTransport(hostId, hostDispose);
    expect(lifecycle.hasActiveHostLifecycle(hostId)).toBe(true);

    // Closing the second-started session first must keep the shared transport alive for codex-a.
    await lifecycle.release('codex-b', hostId, secondOpts, 'session-close');
    lifecycle.forget('codex-b', hostId, secondOpts);
    expect(hostDispose).not.toHaveBeenCalled();
    expect(hasRemoteHostTransport(hostId)).toBe(true);
    expect(lifecycle.hasActiveHostLifecycle(hostId)).toBe(true);

    // Closing the remaining session releases the shared transport.
    await lifecycle.release('codex-a', hostId, firstOpts, 'session-close');
    lifecycle.forget('codex-a', hostId, firstOpts);
    expect(hostDispose).toHaveBeenCalledOnce();
    expect(hasRemoteHostTransport(hostId)).toBe(false);
    expect(lifecycle.hasActiveHostLifecycle(hostId)).toBe(false);
  });

  it('releases MCPR session, host transport, and control channel when no other active Codex session remains', async () => {
    const hostId = 'mcpr:instance-1';
    const sessionDispose = vi.fn(async () => undefined);
    const hostDispose = vi.fn(async () => undefined);
    const releaseControl = vi.fn(async () => undefined);
    registerRemoteTransport('session-codex', hostId, sessionDispose);
    registerRemoteHostTransport(hostId, hostDispose);

    // An active Claude session on the same MCPR instance does not use the Codex host transport.
    const result = await releaseMcprSessionTransportsIfUnused({
      sessionId: 'session-codex',
      remoteHostId: hostId,
      reason: 'session-archived',
      hasLiveCodexHostLifecycle: () => false,
      listActiveRemoteSessions: async () => [
        { sessionId: 'session-claude', remoteHostId: hostId, agentKind: 'claude' },
      ],
      releaseControlChannel: releaseControl,
    });

    expect(result).toEqual({ sessionReleased: true, hostReleased: true });
    expect(sessionDispose).toHaveBeenCalledOnce();
    expect(hostDispose).toHaveBeenCalledOnce();
    expect(releaseControl).toHaveBeenCalledWith(hostId);
  });

  it('preserves MCPR host transport when another active Codex session exists or starts during DB lookup', async () => {
    const hostId = 'mcpr:instance-1';
    const sessionDispose = vi.fn(async () => undefined);
    const hostDispose = vi.fn(async () => undefined);
    const releaseControl = vi.fn(async () => undefined);
    registerRemoteTransport('session-1', hostId, sessionDispose);
    registerRemoteHostTransport(hostId, hostDispose);

    // Another active Codex session in DB blocks host release.
    const keptByDb = await releaseMcprSessionTransportsIfUnused({
      sessionId: 'session-1',
      remoteHostId: hostId,
      reason: 'session-archived',
      hasLiveCodexHostLifecycle: () => false,
      listActiveRemoteSessions: async () => [
        { sessionId: 'session-2', remoteHostId: hostId, agentKind: 'codex' },
      ],
      releaseControlChannel: releaseControl,
    });
    expect(keptByDb).toEqual({ sessionReleased: true, hostReleased: false });
    expect(sessionDispose).toHaveBeenCalledOnce();
    expect(hostDispose).not.toHaveBeenCalled();
    expect(releaseControl).not.toHaveBeenCalled();

    // A live Codex lifecycle appearing while the DB query is in flight also blocks host release.
    let live = false;
    const keptByRace = await releaseMcprSessionTransportsIfUnused({
      sessionId: 'session-2',
      remoteHostId: hostId,
      reason: 'session-deleted',
      hasLiveCodexHostLifecycle: () => live,
      listActiveRemoteSessions: async () => {
        live = true;
        return [];
      },
      releaseControlChannel: releaseControl,
    });
    expect(keptByRace).toEqual({ sessionReleased: false, hostReleased: false });
    expect(hostDispose).not.toHaveBeenCalled();
    expect(releaseControl).not.toHaveBeenCalled();

    // Non-mcpr targets are ignored cleanly.
    const ignored = await releaseMcprSessionTransportsIfUnused({
      sessionId: 'psb-session',
      remoteHostId: 'psb:s1',
      reason: 'session-archived',
      hasLiveCodexHostLifecycle: () => false,
      listActiveRemoteSessions: async () => [],
      releaseControlChannel: releaseControl,
    });
    expect(ignored).toEqual({ sessionReleased: false, hostReleased: false });
  });

  it('fails safe without closing the MCPR host transport if active-session lookup throws', async () => {
    const hostId = 'mcpr:instance-1';
    const hostDispose = vi.fn(async () => undefined);
    const releaseControl = vi.fn(async () => undefined);
    const warnings: Array<{ message: string; details?: Record<string, unknown> }> = [];
    setRemoteTransportLogger({
      warn: (message, details) => warnings.push({ message, details }),
    });
    registerRemoteHostTransport(hostId, hostDispose);

    const result = await releaseMcprSessionTransportsIfUnused({
      sessionId: 'session-1',
      remoteHostId: hostId,
      reason: 'worker-close',
      hasLiveCodexHostLifecycle: () => false,
      listActiveRemoteSessions: async () => {
        throw new Error('db unavailable');
      },
      releaseControlChannel: releaseControl,
    });

    expect(result).toEqual({ sessionReleased: false, hostReleased: false });
    expect(hostDispose).not.toHaveBeenCalled();
    expect(releaseControl).not.toHaveBeenCalled();
    expect(warnings[0]?.message).toBe('mcpr active remote session check failed; skipping host transport release');
  });
});
