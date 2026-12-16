import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { expect, it, vi } from 'vitest';
import { SESSION_DISCUSSION_IPC } from '../../../shared/sessionDiscussionMode.js';
import { HOST_ONLY_AGENT_PREFIX } from '../../../shared/agentInputQueue.js';
import { DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, type MekaAutoReviewSettings } from '../../../shared/meka-automation-readiness.js';
import type { Message } from '../../../renderer/lib/ccAgent.types.js';
import type { SessionDiscussionIpcPorts } from '../discussionIpc.js';

function fixture() {
  const source = readFileSync(new URL('../../bootstrap-electron.ts', import.meta.url), 'utf8');
  const start = source.indexOf('      let syncDiscussionAccessMode:');
  const end = source.indexOf('      const collabEvent =', start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  let scope!: SessionDiscussionIpcPorts;
  const snapshot = { client: {}, userId: 'local-member' };
  let db: typeof snapshot | undefined = snapshot;
  let remote: unknown;
  const send = vi.fn(), tapWindowBroadcast = vi.fn(), broadcastMessageRow = vi.fn();
  const enqueueDiscussion = vi.fn(async (
    _event: Parameters<SessionDiscussionIpcPorts['openSession']>[0],
    _session: string,
    _input: Parameters<ReturnType<SessionDiscussionIpcPorts['openSession']>['enqueue']>[0],
    _boundary: number | null,
    check: () => void,
  ) => check());
  const trusted = vi.fn();
  const revokeSharedTaskPeersForSession = vi.fn();
  const handle = vi.fn();
  const context = {
    readDiscussionMode: undefined, revokeSharedTaskPeersForSession,
    registerSessionDiscussionIpc: (value: SessionDiscussionIpcPorts) => { scope = value; },
    getDeviceLinkInvokeContext: () => remote,
    SESSION_DISCUSSION_IPC, getCurrentDbClientSnapshot: () => db,
    activeOwnerScopeKey: () => 'scope',
    getActiveDataOwnerPushStamp: () => ({ dataOwnerId: 'owner', ownerGeneration: 2 }),
    assertOwnerScopeSettledForWrite: vi.fn(), assertTrustedAppRendererEvent: trusted,
    authManager: { getAuthState: () => ({ user: {name:'Local'} }), getCurrentMembershipDisplayName: () => 'Lin' },
    ownerScopedUserDataPath: () => '/owners/owner',
    BrowserWindow: { getAllWindows: () => [{webContents:{ send }}] },
    ipcMain: { handle },
    powerMonitor: { getSystemIdleState: () => 'active' },
    isCollabScreenLocked: (): boolean => screenLocked,
    isTrustedAppRendererWindow: () => true, t: (key: string) => key,
    throwIpcError: (_: string, message: string) => { throw new Error(message); },
    enqueueDiscussion, tapWindowBroadcast, broadcastMessageRow,
  };
  let screenLocked = false;
  let bumpScreenEpoch!: () => void;
  runInNewContext(transpileModule(source.slice(start, end) + '\nsetScreenEpochBump(() => { collabScreenEpoch++; });', {
    compilerOptions: { target: ScriptTarget.ES2022 },
  }).outputText, { ...context, setScreenEpochBump: (fn: () => void) => { bumpScreenEpoch = fn; } });
  return { scope, snapshot, send, tapWindowBroadcast, broadcastMessageRow, enqueueDiscussion, trusted, handle, revokeSharedTaskPeersForSession,
    setLocked: (locked: boolean) => { screenLocked = locked; bumpScreenEpoch(); },
    closeDb: () => { db = undefined; }, connect: (value: unknown) => { remote = value; } };
}

it('keeps mirror writes in Main and revokes Device Link peers on off', async () => {
  const f = fixture();
  f.scope.bindAccessModeHandler(vi.fn());
  expect(f.handle).not.toHaveBeenCalled();
  const getMode = vi.fn();
  const post = vi.fn();
  f.scope.handle(SESSION_DISCUSSION_IPC.getMode, getMode);
  f.scope.handle(SESSION_DISCUSSION_IPC.post, post);
  expect(f.handle.mock.calls).toEqual([[SESSION_DISCUSSION_IPC.getMode, getMode], [SESSION_DISCUSSION_IPC.post, post]]);
  const rendererEvent = {} as Parameters<SessionDiscussionIpcPorts['openSession']>[0];
  expect(() => f.scope.openSession(rendererEvent, 'task', 'setAccessMode')).toThrow(/PSB collaboration write required/);
  await f.scope.onAccessModeOff?.('task');
  expect(f.revokeSharedTaskPeersForSession).toHaveBeenCalledExactlyOnceWith('task');
});

it('requires the local mode write generation and keeps the Device Link argument shape', async () => {
  const f = fixture();
  const handler = vi.fn(async () => ({ mode: 'group' }));
  f.scope.handle(SESSION_DISCUSSION_IPC.setMode, handler);
  const invoke = f.handle.mock.calls[0][1];
  const event = {} as Parameters<SessionDiscussionIpcPorts['openSession']>[0];
  await expect(invoke(event, 'task', 'group')).rejects.toThrow(/account or screen lock changed/);
  await expect(invoke(event, 'task', 'group', 1)).rejects.toThrow(/account or screen lock changed/);
  expect(handler).not.toHaveBeenCalled();
  await expect(invoke(event, 'task', 'group', 2)).resolves.toEqual({ mode: 'group' });
  expect(handler).toHaveBeenLastCalledWith(event, 'task', 'group');
  const local = f.scope.openSession(event, 'task', 'setMode');
  f.setLocked(true);
  await expect(invoke(event, 'task', 'group', 2)).rejects.toThrow(/screen lock changed/);
  f.setLocked(false);
  expect(local.assertCurrent).toThrow(/screen lock changed/);
  await expect(invoke(event, 'task', 'group', 2)).resolves.toEqual({ mode: 'group' });
  f.connect({ channel: SESSION_DISCUSSION_IPC.setMode });
  await expect(invoke(event, 'task', 'agent')).resolves.toEqual({ mode: 'group' });
  expect(handler).toHaveBeenLastCalledWith(event, 'task', 'agent');
});

it('binds the owner DB and queue without serializing the private prompt prefix', async () => {
  const f = fixture();
  const event = {} as Parameters<SessionDiscussionIpcPorts['openSession']>[0];
  const session = f.scope.openSession(event, 'task', 'post');
  expect(f.trusted).toHaveBeenCalledWith(event);
  expect(session.db).toBe(f.snapshot.client);
  expect(session.author).toEqual({userId:'local-member',displayName:'Lin'});
  expect(session.settingsDirectory).toBe('/owners/owner');
  const input = {text:'@AI', persistedContent:'@AI',autoReviewUserText:'@AI',clientId:'test',[HOST_ONLY_AGENT_PREFIX]:'context'};
  await session.enqueue(input, 42);
  expect(f.enqueueDiscussion.mock.calls[0].slice(0,4)).toEqual([event, 'task', input, 42]);
  expect(f.enqueueDiscussion.mock.calls[0][2][HOST_ONLY_AGENT_PREFIX]).toBe('context');
  f.closeDb();
  await expect(session.enqueue(input,42)).rejects.toThrow(/account/i);
});

it('uses verified guest identity and forwards mode and message changes through the device link tap', () => {
  const f = fixture();
  let current = true;
  f.connect({channel:SESSION_DISCUSSION_IPC.post,sharedTask:{
    author:{sessionId:'task', accountId:'guest',displayName:'Guest'},
    isCurrent:() => current, discussionLinkCurrent: () => true,
    authorize:() => true,
  }});
  const event = {} as Parameters<SessionDiscussionIpcPorts['openSession']>[0];
  expect(() => f.scope.openSession(event,'other','post')).toThrow(/access denied/);
  const session = f.scope.openSession(event,'task','post');
  expect(session.author).toEqual({userId:'guest',displayName:'Guest'});
  const mode = {sessionId:'task',mode:'group',executorRoleName:'AI'} as const;
  session.broadcast(SESSION_DISCUSSION_IPC.modeChanged,mode);
  const message = {sessionId:'task',role:'human_chat',id:'row'} as Message;
  session.broadcast('local-db:messages:changed',{sessionId:'task',message});
  expect(f.send.mock.calls.map(([channel]) => channel)).toEqual([SESSION_DISCUSSION_IPC.modeChanged,'local-db:messages:changed']);
  expect(f.tapWindowBroadcast.mock.calls.map(([channel]) => channel)).toEqual([SESSION_DISCUSSION_IPC.modeChanged,'local-db:messages:changed']);
  expect(f.broadcastMessageRow).toHaveBeenCalledWith('task', message, expect.anything(), {localWindowsOnly:true});
  current = false;
  expect(session.assertCurrent).toThrow(/access denied/);
});

it.each(['darwin', 'linux'] as const)('assembles PSB collaboration and rechecks the lock boundary on %s', async platform => {
  const source = readFileSync(new URL('../../bootstrap-electron.ts', import.meta.url), 'utf8');
  const start = source.indexOf('      const collabEvent =');
  const end = source.indexOf('      registerMakerTitleIpc(', start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  let ports!: Parameters<typeof import('../../meka-psb/mekaPsbCollabIpc.js').registerMekaPsbCollabIpc>[0];
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const unsubscribeAuth = vi.fn(), unsubscribeSession = vi.fn(), dispose = vi.fn();
  const automationReadiness = {
    start: vi.fn<(deps: {
      evaluateAutoReviewReadiness(settings: MekaAutoReviewSettings, signal: AbortSignal): Promise<unknown>;
      subscribeRouteChanges(listener: () => void): () => void;
    }) => void>(),
    dispose: vi.fn(),
  };
  const evaluateAutoReviewReadiness = vi.fn(async () => ({ preferredEngine: 'codex', availableEngines: ['codex'] }));
  const subscribeAutoReviewRouteChanges = vi.fn(() => () => {});
  const setMekaAutoReviewHostControl = vi.fn();
  const readDiscussionMode = vi.fn(async () => ({ mode: 'group', executorRoleName: 'AI' }));
  const send = vi.fn();
  const main = { webContents: { mainFrame: { send } } };
  const powerEvents = new Map<string, () => void>();
  const focusListeners = new Set<(event: unknown, focused: unknown) => void>();
  let quit!: () => void;
  let sample!: () => void;
  let idleState: 'active' | 'idle' | 'locked' | 'unknown' = platform === 'linux' ? 'locked' : 'active';
  const screenTimer = { unref: vi.fn() };
  const clearInterval = vi.fn();
  const query = vi.fn(async () => [{ id: 'local-task' }, { id: 'guest-task' }]);
  const db = { client: { query } };
  let guest = false;
  const readSession = vi.fn(async (_id: string): Promise<{
    status: string; remoteHostId: string | null; agentDeviceId?: string; title?: string;
  } | null> => null);
  const parsePsbRemoteHostId = (await import('../../../shared/psb-remote-workspace.js')).parsePsbRemoteHostId;
  const syncDiscussionAccessMode = vi.fn(async () => {});
  const disposeSharedMekaReviewServices = vi.fn();
  const collabMirrorRequests = new WeakMap();
  const joined = { sessionId: 'guest-task', sharedTaskId: 'share', hostDeviceId: 'other-device', title: 'Guest task' };
  const bridge = {
    resolveJoinedSharedTask: vi.fn(async (id: string) => id === joined.sessionId ? joined : null),
    findJoinedSharedTaskSessionIds: vi.fn(async () => ['guest-task', 'another-guest-task']),
    readRemoteDiscussionState: vi.fn(async () => ({ mode: 'agent', executorRoleName: 'AI' })),
  };
  const readAccessMode = vi.fn(() => 'free');
  const remoteInvoke = vi.fn();
  const createSharedTaskCollabBridge = vi.fn((deps: Parameters<typeof import('../../device-link/sharedTaskCollabBridge.js').createSharedTaskCollabBridge>[0]) => {
    expect(deps.getDisplayName()).toBe('member@example.invalid');
    return bridge;
  });
  runInNewContext(transpileModule(source.slice(start, end), {
    compilerOptions: { target: ScriptTarget.ES2022 },
  }).outputText, {
    AsyncLocalStorage,
    mainWindowRef: main,
    isTrustedAppRendererWindow: () => true,
    isTrustedTopLevelCindyRendererEvent: (event: { trusted: boolean }) => event.trusted,
    collabScreenLocked: idleState === 'locked', collabScreenEpoch: 0,
    process: { platform }, powerMonitor: { getSystemIdleState: () => idleState },
    setInterval: (listener: () => void) => { sample = listener; return screenTimer; },
    clearInterval,
    onPowerMonitorEvent: (event: string, listener: () => void) => {
      powerEvents.set(event, listener);
      return () => powerEvents.delete(event);
    },
    getCurrentDbClientSnapshot: () => db, getSessionRowSnapshotStrict: readSession, parsePsbRemoteHostId,
    getDeviceLinkInvokeContext: () => guest ? { sharedTask: {} } : null,
    throwIpcError: (code: string) => { throw new Error(code); },
    registerMekaPsbCollabIpc: (value: typeof ports) => { ports = value; return dispose; },
    automationReadiness,
    evaluateAutoReviewReadiness,
    subscribeAutoReviewRouteChanges,
    setMekaAutoReviewHostControl,
    ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel) },
    authManager: { getAuthState: () => ({ user: { email: 'member@example.invalid' } }),
      getCurrentUserId: () => 'account', onAuthStateChange: () => unsubscribeAuth },
    createSharedTaskCollabBridge, remoteInvoke,
    waitForSharedTaskRelay: vi.fn(), isSharedTaskRelayOnline: vi.fn(), isSharedTaskAvailable: vi.fn(),
    requireSharedTaskHost: vi.fn(), sharedTaskApi: {}, forgetSharedTaskList: vi.fn(), runWithSharedTaskCallerGuard: vi.fn(),
    resolvePsbEndpoint: () => ({ origin: 'https://psb.test' }),
    isAppSessionBoundaryPending: () => false,
    onAppSessionInvalidated: () => unsubscribeSession,
    app: {
      once: (_event: string, handler: () => void) => { quit = handler; },
      on: (_event: string, handler: (event: unknown, focused: unknown) => void) => focusListeners.add(handler),
      removeListener: (_event: string, handler: (event: unknown, focused: unknown) => void) => focusListeners.delete(handler),
    },
    readDiscussionMode, syncDiscussionAccessMode, collabMirrorRequests, disposeSharedMekaReviewServices,
    readSessionCollabAccessMode: readAccessMode, ownerScopedUserDataPath: () => '/owners/owner',
  });
  expect(ports.getMainWindow()).toBe(main);
  expect(ports.getPsbOrigin()).toBe('https://psb.test');
  expect(automationReadiness.start).toHaveBeenCalledOnce();
  expect(setMekaAutoReviewHostControl).toHaveBeenCalledExactlyOnceWith(automationReadiness);
  const readinessPorts = automationReadiness.start.mock.calls[0][0];
  expect(readinessPorts.subscribeRouteChanges).toBe(subscribeAutoReviewRouteChanges);
  expect(readinessPorts.evaluateAutoReviewReadiness).toBe(evaluateAutoReviewReadiness);
  await expect(readinessPorts.evaluateAutoReviewReadiness(DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, new AbortController().signal))
    .resolves.toEqual({ preferredEngine: 'codex', availableEngines: ['codex'] });
  expect(ports.sharedTaskBridge).toBe(bridge);
  const [bridgeDeps] = createSharedTaskCollabBridge.mock.calls[0];
  const preSend = vi.fn();
  await bridgeDeps.invoke('peer', SESSION_DISCUSSION_IPC.getMode, ['guest-task'], preSend);
  expect(remoteInvoke).toHaveBeenCalledExactlyOnceWith('peer', SESSION_DISCUSSION_IPC.getMode, ['guest-task'], {
    preSend, noResultCache: true, diagnosticSource: 'main',
  });
  const assertMirrorCurrent = vi.fn();
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null });
  await ports.syncLocalAccessMode('local-task', 'off', assertMirrorCurrent);
  expect(syncDiscussionAccessMode).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'local-task', 'off');
  expect(disposeSharedMekaReviewServices).toHaveBeenCalledExactlyOnceWith({ sessionId: 'local-task' });
  expect(assertMirrorCurrent).toHaveBeenCalledTimes(4);
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null });
  await ports.syncLocalAccessMode('local-task', 'free', assertMirrorCurrent);
  await ports.syncLocalAccessMode('guest-task', 'off', assertMirrorCurrent);
  expect(syncDiscussionAccessMode).toHaveBeenCalledTimes(1);
  expect(readAccessMode).toHaveBeenCalledTimes(2);
  expect(disposeSharedMekaReviewServices).toHaveBeenCalledTimes(1);
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null });
  await ports.syncLocalAccessMode('another-local-task', 'exclusive', assertMirrorCurrent);
  expect(disposeSharedMekaReviewServices).toHaveBeenLastCalledWith({ sessionId: 'another-local-task' });
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null });
  syncDiscussionAccessMode.mockRejectedValueOnce(new Error('mirror write failed'));
  await expect(ports.syncLocalAccessMode('failed-task', 'exclusive', assertMirrorCurrent)).rejects.toThrow('mirror write failed');
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null });
  readAccessMode.mockReturnValueOnce('exclusive');
  await ports.syncLocalAccessMode('local-task', 'free', assertMirrorCurrent);
  expect(disposeSharedMekaReviewServices).toHaveBeenCalledTimes(2);
  const check = vi.fn();
  const rendererEvent = { sender: main.webContents, trusted: true };
  const readDiscussion = () => ports.runWithEvent!(rendererEvent as unknown as Electron.IpcMainInvokeEvent,
    () => ports.readDiscussionState('task', check));
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null });
  expect(await readDiscussion()).toEqual({ mode: 'group', executorRoleName: 'AI' });
  expect(readDiscussionMode).toHaveBeenCalledWith(rendererEvent, 'task');
  expect(check).toHaveBeenCalledTimes(4);
  expect(bridge.resolveJoinedSharedTask).not.toHaveBeenCalled();
  const resolve = ports.resolveLocalSessionInfo;
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: 'psb:server-task' });
  await expect(resolve('task', check)).resolves.toEqual({ psbSessionId: 'server-task', isLocalNative: false });
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null, title: ' Local title ' });
  await expect(resolve('local-task', check)).resolves.toEqual({ psbSessionId: 'local-task', isLocalNative: true, title: 'Local title' });
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null, agentDeviceId: 'remote' });
  await expect(resolve('local-task-with-remote-agent', check)).resolves.toMatchObject({ isLocalNative: true });
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null });
  await expect(resolve('psb:remote', check)).resolves.toMatchObject({ isLocalNative: false });
  guest = true;
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: null });
  await expect(resolve('guest-task', check)).resolves.toMatchObject({ isLocalNative: false });
  guest = false;
  readSession.mockResolvedValueOnce({ status: 'deleted', remoteHostId: null });
  await expect(resolve('deleted', check)).rejects.toThrow('NOT_FOUND');
  expect(bridge.resolveJoinedSharedTask).not.toHaveBeenCalled();
  await expect(resolve('guest-task', check)).resolves.toEqual({
    psbSessionId: 'guest-task', isRemoteSharedTask: true, isLocalNative: false,
    sharedTaskId: 'share', sharedTaskHostDeviceId: 'other-device', title: 'Guest task',
  });
  expect(await ports.runWithEvent!(rendererEvent as unknown as Electron.IpcMainInvokeEvent,
    () => ports.readDiscussionState('guest-task', check))).toEqual({ mode: 'agent', executorRoleName: 'AI' });
  expect(readDiscussionMode).toHaveBeenCalledTimes(1);
  expect(bridge.readRemoteDiscussionState).toHaveBeenCalledExactlyOnceWith('share', 'other-device', 'guest-task', check);
  await expect(ports.findLocalSessionIds!('guest-task', check)).resolves.toEqual(['local-task', 'guest-task', 'another-guest-task']);
  expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('remote_host_id'), ['psb:guest-task', 'guest-task']);
  expect(bridge.findJoinedSharedTaskSessionIds).toHaveBeenCalledExactlyOnceWith('guest-task', check);
  await expect(resolve('missing', check)).rejects.toThrow('NOT_FOUND');
  const stale = vi.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('scope changed'); });
  readSession.mockResolvedValueOnce({ status: 'active', remoteHostId: 'psb:old-task' });
  await expect(resolve('task', stale)).rejects.toThrow('scope changed');
  const lifecycle = vi.fn(() => ports.isOwnerTransitioning());
  const unsubscribe = ports.subscribeScopeChange(lifecycle);
  const availability = handlers.get('meka-collab:availability')!;
  expect(() => availability({ trusted: true, sender: {} })).toThrow('PERMISSION_DENIED');
  expect(() => availability({ trusted: false, sender: main.webContents })).toThrow('PERMISSION_DENIED');
  if (platform === 'linux') {
    expect(availability(rendererEvent)).toBe(false);
    expect(screenTimer.unref).toHaveBeenCalledOnce();
    idleState = 'unknown';
    sample();
    expect(lifecycle).not.toHaveBeenCalled();
    idleState = 'idle';
    sample();
    expect(lifecycle).toHaveLastReturnedWith(false);
    expect(send).toHaveBeenLastCalledWith('meka-collab:availability-changed', true);
    idleState = 'locked';
    expect(ports.isOwnerTransitioning()).toBe(true);
  } else {
    expect(availability(rendererEvent)).toBe(true);
    powerEvents.get('lock-screen')!();
  }
  expect(lifecycle).toHaveReturnedWith(true);
  expect(availability(rendererEvent)).toBe(false);
  expect(send).toHaveBeenLastCalledWith('meka-collab:availability-changed', false);
  if (platform === 'linux') {
    idleState = 'active';
    for (const listener of focusListeners) listener({}, main);
  } else {
    powerEvents.get('unlock-screen')!();
  }
  expect(lifecycle).toHaveLastReturnedWith(false);
  expect(availability(rendererEvent)).toBe(true);
  expect(send).toHaveBeenLastCalledWith('meka-collab:availability-changed', true);
  unsubscribe();
  expect(unsubscribeAuth).toHaveBeenCalledOnce();
  expect(unsubscribeSession).toHaveBeenCalledOnce();
  quit();
  expect(setMekaAutoReviewHostControl).toHaveBeenLastCalledWith(undefined);
  expect(automationReadiness.dispose).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
  expect(powerEvents.size).toBe(0);
  expect(focusListeners.size).toBe(0);
  if (platform === 'linux') expect(clearInterval).toHaveBeenCalledWith(screenTimer);
});
