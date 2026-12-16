import type { AgentEvent, CreateSessionOptions, EngineKind, SessionSendResult, SessionStatus } from '@cindy/maker-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findMekaAutoReviewWorkspaceBinding } from '../mekaAutoReviewWorkspaceBinding.js';
import { runMekaAutoReviewSession, type MekaAutoReviewSessionInput } from '../mekaAutoReviewSessionRunner.js';

function setup() {
  const events = new Set<(event: AgentEvent) => void>();
  const statusEvents = new Set<(status: SessionStatus) => void>();
  let status: SessionStatus = 'active';
  const emit = (event: AgentEvent) => { for (const listener of events) listener(event); };
  const setStatus = (next: SessionStatus) => {
    status = next;
    for (const listener of statusEvents) listener(next);
  };
  const session = {
    id: '',
    send: vi.fn<(text: string, options: { signal?: AbortSignal }) => Promise<SessionSendResult>>(async () => ({ accepted: true })),
    abort: vi.fn(async () => {}),
    getStatus: () => status,
    onEvent(listener: (event: AgentEvent) => void) {
      events.add(listener);
      return () => { events.delete(listener); };
    },
    onStatusChange(listener: (status: SessionStatus) => void) {
      statusEvents.add(listener);
      return () => { statusEvents.delete(listener); };
    },
  };
  const deps = {
    maker: {
      createSession: vi.fn(async (options: CreateSessionOptions, _signal: AbortSignal) => {
        session.id = options.id!;
        return session;
      }),
      closeSession: vi.fn(async (_id: string) => {
        expect(events.size).toBe(0);
        expect(statusEvents.size).toBe(0);
        setStatus('closed');
      }),
      getSessionCloseReason: vi.fn<() => 'requested' | 'unexpected'>(() => 'unexpected'),
    },
    resolveExecution: vi.fn((engine: EngineKind, _signal: AbortSignal) => ({
      model: 'fixture-model', providerId: engine === 'acp' ? 'acp-plugin:fixture:acp' : 'openai',
    })),
    onSilentStopSettled: vi.fn(() => () => {}),
    log: { warn: vi.fn() },
  };
  const input = {
    runId: 'run-1', phase: 'review', attemptId: 'attempt-1', engine: 'codex',
    psbRemoteHostId: 'psb:fixture', workingDir: '/psb-remote/review',
    systemPrompt: 'Review this change.', turnPrompt: 'Begin.',
    mcpServer: { url: 'https://psb.example.test/api/auto-review/mcp', bearerToken: 'fixture-scoped-secret' },
    timeoutMs: 1000,
    checkReported: vi.fn(async () => true),
  } satisfies MekaAutoReviewSessionInput;
  return { deps, input, session, emit, setStatus, events, statusEvents };
}

const DONE: AgentEvent = { type: 'done', data: {}, source: 'codex' };

afterEach(() => vi.useRealTimers());

describe('runMekaAutoReviewSession', () => {
  it('binds the leased PSB workspace during startup and revokes the binding when the review ends', async () => {
    const { deps, input, session, emit } = setup();
    let boundSignal: AbortSignal | undefined;
    deps.maker.createSession.mockImplementationOnce(async options => {
      session.id = options.id!;
      const binding = findMekaAutoReviewWorkspaceBinding(session.id);
      expect(binding?.remoteHostId).toBe(input.psbRemoteHostId);
      boundSignal = binding?.signal;
      expect(boundSignal?.aborted).toBe(false);
      return session;
    });
    session.send.mockImplementationOnce(async () => {
      queueMicrotask(() => emit(DONE));
      return { accepted: true };
    });
    await expect(runMekaAutoReviewSession(deps, input)).resolves.toMatchObject({ exitKind: 'completed' });
    expect(boundSignal?.aborted).toBe(true);
    expect(findMekaAutoReviewWorkspaceBinding(session.id)).toBeUndefined();
  });

  it.each(['claude-code', 'codex', 'pi', 'acp'] as const)('starts and closes a fresh PSB workspace session on %s', async (engine) => {
    const { deps, input, session, emit } = setup();
    const origin = 'http://psb.example.test:8901';
    const url = `${origin}/api/auto-review/mcp`;
    session.send.mockImplementationOnce(async () => {
      emit(DONE);
      return { accepted: true };
    });
    input.checkReported.mockImplementationOnce(async () => {
      expect(deps.maker.closeSession).toHaveBeenCalledWith(session.id);
      return true;
    });
    const result = await runMekaAutoReviewSession(deps, {
      ...input, engine, mcpServer: { ...input.mcpServer, url, trustedPsbMcpOrigin: origin },
    });
    expect(result).toEqual({ sessionId: session.id, exitKind: 'completed', reportedToPsb: true, fallbackReason: null, durationMs: expect.any(Number) });
    expect(session.id).toMatch(/^[a-f0-9-]{36}$/);
    const [options, signal] = deps.maker.createSession.mock.calls[0]!;
    expect(options).toMatchObject({
      id: session.id, agentKind: engine, remoteHostId: input.psbRemoteHostId, workingDir: input.workingDir,
      workspaceKind: 'project', userPrompt: input.systemPrompt, model: 'fixture-model',
      providerId: engine === 'acp' ? 'acp-plugin:fixture:acp' : 'openai',
      mcpServers: [{ name: 'meka_auto_report', type: 'http', url, headers: { Authorization: `Bearer ${input.mcpServer.bearerToken}` } }],
      trustedPsbMcpOrigin: origin,
    });
    expect(options.resumeSessionId).toBeUndefined();
    expect(options.agentDeviceId).toBeUndefined();
    expect(session.send).toHaveBeenCalledExactlyOnceWith(input.turnPrompt, { signal });
    expect(session.abort).not.toHaveBeenCalled();
  });

  it('checks PSB even when no report was sent and removes listeners before closing', async () => {
    const { deps, input, session, emit, setStatus, events, statusEvents } = setup();
    input.checkReported.mockResolvedValue(false);
    session.send.mockImplementationOnce(async () => {
      emit(DONE);
      setStatus('closed');
      return { accepted: true };
    });
    const result = await runMekaAutoReviewSession(deps, { ...input, phase: 'fix' });
    expect(result).toMatchObject({ exitKind: 'completed', reportedToPsb: false, fallbackReason: 'missing_report' });
    expect(deps.maker.closeSession).toHaveBeenCalledExactlyOnceWith(session.id);
    expect(input.checkReported).toHaveBeenCalledOnce();
    expect([events.size, statusEvents.size]).toEqual([0, 0]);
  });

  it.each(['claude-code', 'codex', 'pi', 'acp'] as const)('forwards the remote device only for an ACP PSB workspace (%s)', async (engine) => {
    const { deps, input, session, emit } = setup();
    const resolveExecution = (kind: EngineKind, signal: AbortSignal) => ({
      ...deps.resolveExecution(kind, signal), agentDeviceId: 'peer',
    });
    session.send.mockImplementationOnce(async () => {
      emit(DONE);
      return { accepted: true };
    });
    await expect(runMekaAutoReviewSession({ ...deps, resolveExecution }, { ...input, engine }))
      .resolves.toMatchObject({ exitKind: 'completed' });
    const [options] = deps.maker.createSession.mock.calls[0]!;
    expect(options.remoteHostId).toBe(input.psbRemoteHostId);
    expect(Object.hasOwn(options, 'agentDeviceId')).toBe(engine === 'acp');
    if (engine === 'acp') expect(options.agentDeviceId).toBe('peer');
  });

  it.each(['closed', 'error'] as const)('marks an unexpected %s status without a terminal event as crashed', async (status) => {
    const { deps, input, session, setStatus } = setup();
    input.checkReported.mockResolvedValue(false);
    session.send.mockImplementationOnce(async () => {
      setStatus(status);
      return { accepted: true };
    });
    const result = await runMekaAutoReviewSession(deps, input);
    expect(result).toMatchObject({ exitKind: 'crashed', reportedToPsb: false, fallbackReason: 'crashed', errorMessage: expect.stringContaining(status) });
    expect(deps.maker.closeSession).toHaveBeenCalledExactlyOnceWith(session.id);
    expect(input.checkReported).toHaveBeenCalledOnce();
  });

  it('aborts and closes immediately on timeout even when send and abort are both pending', async () => {
    vi.useFakeTimers();
    const { deps, input, session } = setup();
    input.checkReported.mockResolvedValue(false);
    session.send.mockReturnValue(Promise.withResolvers<SessionSendResult>().promise);
    session.abort.mockReturnValue(Promise.withResolvers<void>().promise);
    const pending = runMekaAutoReviewSession(deps, { ...input, timeoutMs: 25 });
    await vi.advanceTimersByTimeAsync(25);
    const signal = deps.maker.createSession.mock.calls[0]![1];
    expect(signal.aborted).toBe(true);
    expect(session.abort).toHaveBeenCalledOnce();
    expect(deps.maker.closeSession).toHaveBeenCalledExactlyOnceWith(session.id);
    expect(await pending).toMatchObject({ exitKind: 'timeout', reportedToPsb: false, fallbackReason: 'timeout', durationMs: 25 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closes a session that opens after the startup deadline without sending a turn', async () => {
    vi.useFakeTimers();
    const { deps, input, session } = setup();
    const opened = Promise.withResolvers<typeof session>();
    deps.maker.createSession.mockImplementationOnce((options) => {
      session.id = options.id!;
      return opened.promise;
    });
    input.checkReported.mockResolvedValue(false);
    const pending = runMekaAutoReviewSession(deps, { ...input, timeoutMs: 25 });
    await vi.advanceTimersByTimeAsync(25);
    expect(await pending).toMatchObject({ sessionId: session.id, exitKind: 'timeout', fallbackReason: 'timeout' });
    opened.resolve(session);
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.maker.closeSession).toHaveBeenCalledExactlyOnceWith(session.id);
    expect(session.send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops on external cancellation, detaches the signal listener and still checks for an accepted report', async () => {
    const { deps, input, session } = setup();
    const abort = new AbortController();
    const removeListener = vi.spyOn(abort.signal, 'removeEventListener');
    session.send.mockImplementationOnce(async () => {
      abort.abort();
      return { accepted: false, reason: 'cancelled-before-dispatch' };
    });
    const result = await runMekaAutoReviewSession(deps, { ...input, signal: abort.signal });
    expect(result).toMatchObject({ exitKind: 'aborted', reportedToPsb: true, fallbackReason: null });
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(session.abort).toHaveBeenCalledOnce();
    expect(deps.maker.closeSession).toHaveBeenCalledExactlyOnceWith(session.id);
  });

  it('returns aborted when a requested close emits a terminal error before the closed status', async () => {
    const { deps, input, session, emit } = setup();
    deps.maker.getSessionCloseReason.mockReturnValue('requested');
    input.checkReported.mockResolvedValue(false);
    session.send.mockImplementationOnce(async () => {
      emit({ type: 'error', source: 'codex', data: { isTerminal: true, reason: 'session_closed_mid_turn', message: 'Session closed' } });
      return { accepted: true };
    });
    expect(await runMekaAutoReviewSession(deps, input)).toMatchObject({ exitKind: 'aborted', fallbackReason: 'aborted' });
    expect(deps.maker.closeSession).toHaveBeenCalledExactlyOnceWith(session.id);
  });

  it('retries close after a transient failure before checking the report', async () => {
    const { deps, input, session, emit } = setup();
    session.send.mockImplementationOnce(async () => {
      emit(DONE);
      return { accepted: true };
    });
    deps.maker.closeSession.mockRejectedValueOnce(new Error('Transport unavailable'));
    input.checkReported.mockImplementationOnce(async () => {
      expect(deps.maker.closeSession).toHaveBeenCalledTimes(2);
      return true;
    });
    expect(await runMekaAutoReviewSession(deps, input)).toMatchObject({ exitKind: 'completed', reportedToPsb: true });
  });

  it('does not open a session on an already cancelled request or outside PSB', async () => {
    const { deps, input } = setup();
    input.checkReported.mockResolvedValue(false);
    expect(await runMekaAutoReviewSession(deps, { ...input, signal: AbortSignal.abort() })).toMatchObject({ exitKind: 'aborted' });
    expect(await runMekaAutoReviewSession(deps, { ...input, psbRemoteHostId: 'mcpr:fixture' })).toMatchObject({ exitKind: 'crashed' });
    expect(deps.resolveExecution).not.toHaveBeenCalled();
    expect(deps.maker.createSession).not.toHaveBeenCalled();
  });

  it('returns a redacted failure when send and report verification reject', async () => {
    const { deps, input, session } = setup();
    session.send.mockRejectedValueOnce(new Error(`send failed ${input.mcpServer.bearerToken}`));
    input.checkReported.mockRejectedValueOnce(new Error('PSB unavailable'));
    const result = await runMekaAutoReviewSession(deps, input);
    expect(result).toMatchObject({
      exitKind: 'crashed', reportedToPsb: false, fallbackReason: 'crashed',
      errorMessage: 'send failed [redacted]\nCould not verify PSB report: PSB unavailable',
    });
    expect(deps.maker.closeSession).toHaveBeenCalledExactlyOnceWith(session.id);
  });
});
