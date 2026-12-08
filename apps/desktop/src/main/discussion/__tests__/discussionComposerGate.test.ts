import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { expect, it, vi } from 'vitest';

function readProductionCode(relative: string, from: string, to: string) {
  const source = readFileSync(new URL(relative, import.meta.url), 'utf8');
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  if (start < 0 || end < start) throw new Error('Missing production code for discussion test');
  return source.slice(start, end);
}

function evaluate<T>(source: string, bindings: Record<string, unknown>): T {
  return runInNewContext(transpileModule(source, {
    compilerOptions: { target: ScriptTarget.ES2022 },
  }).outputText, bindings) as T;
}

it.each(['group', 'agent', 'owner', 'device', 'session'])(
  'validates a pending folder-selection send against the current discussion scope (%s)',
  async (change) => {
    const source = readProductionCode(
      '../../../renderer/features/cc-agent/CCAgentSessionView.tsx',
      '  const isDiscussionCurrent =',
      '  const maybeShowContextUsage =',
    );
    const owner = { dataOwnerId: 'member', generation: 1 };
    const scope = { sessionId: 'task', deviceId: 'device', owner, enabled: true };
    const currentScope = change === 'device' ? { ...scope, deviceId: 'other' } : scope;
    const actualMode = change === 'group' ? 'group' : 'agent';
    const modeRef = { current: { scope, mode: 'agent' } };
    const settlement = Promise.withResolvers<boolean>();
    const sendMessage = vi.fn(async () => true);
    const steerMessage = vi.fn(async () => true);
    const accepted = vi.fn();
    const handleWorkingDirChange = evaluate<(dir: string) => void>(source + '\nhandleWorkingDirChange;', {
      useCallback: (callback: unknown) => callback,
      activeDiscussionScope: { current: currentScope },
      currentSessionIdRef: { current: change === 'session' ? 'other' : 'task' },
      isDataOwnerGenerationCurrent: () => change !== 'owner',
      discussionModeRef: modeRef,
      discussionReadRef: { current: { scope, read: async () => { modeRef.current.mode = actualMode; } } },
      pendingSendRef: { current: {
        discussion: { scope, mode: 'agent' }, message: 'ordinary text', deliveryMode: 'queue',
        literalText: true, resolveSubmission: settlement.resolve, onDeferredAccepted: accepted,
      } },
      refreshServerSession: vi.fn(),
      requestFollowLatest: vi.fn(),
      readSendFollowCancelGeneration: vi.fn(),
      maybeDispatchDesktopSlashCommand: vi.fn(),
      preparePiRuntimeForDispatch: vi.fn(),
      session: {}, sessionId: 'task', remoteDeviceId: 'device', agentSwitchIntent: undefined,
      sendMessage, steerMessage,
      dispatchDeferredUiAssignment: vi.fn(async () => undefined),
      t: (key: string) => key,
      toast: { error: vi.fn() },
      log: { warn: (error: unknown) => settlement.reject(error) },
    });
    handleWorkingDirChange('/work');
    await expect(settlement.promise).resolves.toBe(change === 'agent');
    expect(sendMessage).toHaveBeenCalledTimes(change === 'agent' ? 1 : 0);
    expect(steerMessage).not.toHaveBeenCalled();
    expect(accepted).toHaveBeenCalledTimes(change === 'agent' ? 1 : 0);
  },
);

it.each([
  { deliveryMode: 'queue', marker: 'DISCUSSION_MODE_CHANGED:', explicit: undefined },
  { deliveryMode: 'steer', marker: 'DISCUSSION_MODE_CHANGED:', explicit: false },
  { deliveryMode: 'queue', marker: 'COLLAB_ACCESS_OFF', explicit: true },
  { deliveryMode: 'steer', marker: 'COLLAB_EXCLUSIVE_OWNER_ONLY', explicit: true },
])('preserves the $deliveryMode route on retry and restores its draft on $marker', async ({ deliveryMode, marker, explicit }) => {
  const path = '../../../renderer/lib/makerChatStore.ts';
  const source = readProductionCode(path, 'function isDiscussionModeConflict(', 'function isRemoteInputClearBoundaryError(') +
    readProductionCode(path, 'async function dispatchRemoteOptimisticSend(', 'function pumpRemoteOptimisticSendsAfterCurrent(');
  const restore = vi.fn();
  const conflict = new Error(`[PRECONDITION_FAILED] ${marker}`);
  const send = vi.fn().mockRejectedValueOnce(new Error('LINK_NOT_OPEN')).mockRejectedValueOnce(conflict);
  const projection = vi.fn(async () => { throw new Error('Unexpected delivery reconciliation'); });
  const records = new Map([['input', {
    queued: { clientId: 'input' }, deviceId: 'device', attempt: 0, deliveryMode,
    dataOwner: {}, composerResolvedOptimistically: true, onRemoteOptimisticFailure: restore,
    dispatching: false, explicitDualAiChannel: explicit, expectedClearBoundaryMs: null,
  }]]);
  const pump = evaluate<(sid: string) => Promise<void>>(source + '\npumpRemoteOptimisticSends;', {
    remoteOptimisticPumps: new Map(),
    remoteOptimisticSendRecords: () => records,
    firstUnacceptedRemoteOptimisticSend: () => records.get('input'),
    prepareRemoteOptimisticSend: async () => ({ kind: 'ready' }),
    isRemoteOptimisticSendRegistered: () => records.has('input'),
    isDataOwnerGenerationCurrent: () => true,
    clearRemoteOptimisticSend: (_sid: string, clientId: string) => records.delete(clientId),
    formatRemoteError: (error: unknown) => String(error),
    extractIpcError: () => undefined,
    remoteInputRefusal: () => undefined,
    isRemoteInputPreparationSupersededError: () => false,
    isDefinitelyUndeliveredRemoteMutationError: (error: unknown) => String(error).includes('LINK_NOT_OPEN'),
    isDefinitelyUndeliveredRemoteSteerError: (error: unknown) => String(error).includes('LINK_NOT_OPEN'),
    getOrCreateState: () => ({ pendingQueue: [] }),
    isRemoteInputClearBoundaryError: () => false,
    isTerminalRemoteInputError: () => false,
    isAmbiguousRemoteSteerError: () => false,
    markRemoteOptimisticSendWaiting: vi.fn(),
    beginInputProjectionOperation: () => ({ api: { input: { enqueue: send, steer: send, getProjection: projection } } }),
    remoteInputProjectionProbeStateBySession: new Map(),
    traceRemoteSendDispatching: vi.fn(),
    traceRemoteSendDropped: vi.fn(),
    clearRemoteOptimisticRetryTimer: vi.fn(),
    clearSessionStarting: vi.fn(),
    remoteErrorMessageForBanner: (error: unknown) => String(error),
    log: { warn: vi.fn() },
    setState: vi.fn(),
  });
  await pump('task');
  expect(records.size).toBe(1);
  expect(restore).not.toHaveBeenCalled();
  await pump('task');
  expect(restore).toHaveBeenCalledExactlyOnceWith('input', conflict);
  expect(records.size).toBe(0);
  await pump('task');
  expect(send).toHaveBeenCalledTimes(2);
  for (const [sessionId, queued, options] of send.mock.calls) {
    expect(sessionId).toBe('task');
    expect(queued).toEqual({ clientId: 'input' });
    expect(options).toMatchObject({ expectedClearBoundaryMs: null });
    if (explicit === true) expect(options).toMatchObject({ explicitDualAiChannel: true });
    else expect(options).not.toHaveProperty('explicitDualAiChannel');
  }
  if (deliveryMode === 'queue') expect(projection).not.toHaveBeenCalled();
});

it('reads the explicit channel from the same validated IPC option for enqueue and steer', () => {
  const path = '../../maker-ipc/register.ts';
  const source = readProductionCode(path, '  function readExplicitDualAiChannel(', '  const readRemoteInputClearBoundaryPrecondition');
  const read = evaluate<(options?: unknown) => boolean>(source + '\nreadExplicitDualAiChannel;', {
    throwIpcError: (code: string) => { throw new Error(code); },
  });
  expect(read({ explicitDualAiChannel: true })).toBe(true);
  expect(read({ explicitDualAiChannel: false })).toBe(false);
  expect(read({ expectedClearBoundaryMs: null })).toBe(false);
  expect(read({ item: { explicitDualAiChannel: true } })).toBe(false);
  for (const invalid of ['true', null, 1, []]) expect(() => read({ explicitDualAiChannel: invalid })).toThrow('INVALID_PARAMS');
  const enqueue = readProductionCode(path, '  const enqueueInputRequest =', '  ipcMain.handle(MAKER_INVOKE.INPUT_ENQUEUE');
  const steer = readProductionCode(path, '    MAKER_INVOKE.INPUT_STEER,', '  ipcMain.handle(MAKER_INVOKE.INPUT_STOP');
  expect(enqueue).toContain("sid, discussion ? undefined : 'composer', !discussion && readExplicitDualAiChannel(opts)");
  expect(steer).toContain("assertReviewExternalInputAllowed(sid, 'composer', readExplicitDualAiChannel(opts))");
});
