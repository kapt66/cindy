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

it.each(['queue', 'steer'])('retires a reconnected %s outbox item and restores its draft on mode refusal', async (deliveryMode) => {
  const path = '../../../renderer/lib/makerChatStore.ts';
  const source = readProductionCode(path, 'function isDiscussionModeConflict(', 'function isRemoteInputClearBoundaryError(') +
    readProductionCode(path, 'async function dispatchRemoteOptimisticSend(', 'function pumpRemoteOptimisticSendsAfterCurrent(');
  const restore = vi.fn();
  const conflict = new Error('[PRECONDITION_FAILED] DISCUSSION_MODE_CHANGED: The session is in team chat mode');
  const send = vi.fn().mockRejectedValueOnce(new Error('LINK_NOT_OPEN')).mockRejectedValueOnce(conflict);
  const projection = vi.fn(async () => { throw new Error('Unexpected delivery reconciliation'); });
  const records = new Map([['input', {
    queued: { clientId: 'input' }, deviceId: 'device', attempt: 0, deliveryMode,
    dataOwner: {}, composerResolvedOptimistically: true, onRemoteOptimisticFailure: restore,
    dispatching: false,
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
  if (deliveryMode === 'queue') expect(projection).not.toHaveBeenCalled();
});
