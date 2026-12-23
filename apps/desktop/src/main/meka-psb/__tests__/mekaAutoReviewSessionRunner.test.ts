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
  it.each([true, false])('gives the selected remote device eight seconds to reconnect, recovered=%s', async recovered => {
    vi.useFakeTimers();
    const { deps, input, session, emit } = setup();
    let online = true;
    input.checkReported.mockResolvedValue(false);
    const result = runMekaAutoReviewSession({
      ...deps,
      resolveExecution: () => ({ model: 'fixture-model', providerId: 'acp-plugin:fixture:acp', agentDeviceId: 'peer' }),
      isRemoteDeviceOnline: () => online,
    }, { ...input, engine: 'acp', timeoutMs: 60_000 });
    await vi.advanceTimersByTimeAsync(0);
    online = false;
    await vi.advanceTimersByTimeAsync(8_999);
    expect(session.abort).not.toHaveBeenCalled();
    online = recovered;
    await vi.advanceTimersByTimeAsync(1);
    if (recovered) {
      emit(DONE);
      await expect(result).resolves.toMatchObject({ exitKind: 'completed' });
      expect(session.abort).not.toHaveBeenCalled();
    } else {
      await expect(result).resolves.toMatchObject({ exitKind: 'crashed', failureCode: 'remote_device_offline',
        errorMessage: expect.stringContaining('恢复在线后自动继续') });
      expect(session.abort).toHaveBeenCalledOnce();
    }
  });

  it('passes shared ACP agentDeviceId with psbRemoteHostId and stops immediately when the share becomes unavailable', async () => {
    vi.useFakeTimers();
    const { deps, input, session } = setup();
    let availability: 'online' | 'offline' | 'unavailable' = 'online';
    input.checkReported.mockResolvedValue(false);
    const result = runMekaAutoReviewSession({
      ...deps,
      resolveExecution: () => ({ model: 'gemini-4-neon', providerId: 'acp-plugin:antigravity:agy', agentDeviceId: 'share:s1' }),
      isRemoteDeviceOnline: () => availability,
    }, { ...input, engine: 'acp', timeoutMs: 60_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.maker.createSession).toHaveBeenCalledWith(expect.objectContaining({
      agentKind: 'acp',
      agentDeviceId: 'share:s1',
      remoteHostId: 'psb:fixture',
      providerId: 'acp-plugin:antigravity:agy',
      model: 'gemini-4-neon',
    }), expect.any(AbortSignal));
    availability = 'unavailable';
    await vi.advanceTimersByTimeAsync(1_000);
    const outcome = await result;
    expect(outcome).toMatchObject({ exitKind: 'crashed', errorMessage: expect.stringContaining('分享模型已不可用') });
    expect(outcome.failureCode).toBeUndefined();
    expect(session.abort).toHaveBeenCalledOnce();
  });

  it.each([
    { phase: 'review', round: 0, jiraKey: 'SAGA-30', submissionTitle: '  【V0.2】【程序】技能编辑器\r\n 修改 FunAudio.cs  ',
      title: 'Meka自动化审查(1)：SAGA-30 【V0.2】【程序】技能编辑器 修改 FunAudio.cs' },
    { phase: 'review', round: 0, jiraKey: 'DEMO-51', submissionTitle: '  demo-51 修复技能编辑器\r\n 修改 FunAudio.cs  ',
      title: 'Meka自动化审查(1)：demo-51 修复技能编辑器 修改 FunAudio.cs' },
    { phase: 'review', round: 1, jiraKey: 'SAGA-3', submissionTitle: 'SAGA-30 修复技能编辑器',
      title: 'Meka自动化审查(1)：SAGA-3 SAGA-30 修复技能编辑器' },
    { phase: 'fix', round: 1, jiraKey: 'DEMO-51', submissionTitle: 'DEMO-51 修复技能编辑器\u2028修改 FunAudio.cs',
      title: 'Meka自动化修改(1)：DEMO-51 修复技能编辑器 修改 FunAudio.cs' },
    { phase: 'review', round: 2, jiraKey: 'DEMO-51', submissionTitle: '  \n', title: 'Meka自动化审查(2)：DEMO-51' },
    { phase: 'review', round: undefined, jiraKey: undefined, submissionTitle: '  独立标题  ', title: 'Meka自动化审查(1)：独立标题' },
    { phase: 'review', round: undefined, jiraKey: undefined, submissionTitle: undefined, title: 'Meka自动化审查(1)：run-1' },
  ] as const)('registers $title and publishes live activity before the session ends', async ({ title, ...stage }) => {
    const { deps, input, session, emit } = setup();
    const registerAutoReviewSession = vi.fn(async () => {});
    const onSessionCreated = vi.fn();
    const onLiveActivity = vi.fn();
    const activity = [
      ['tool_use', { name: 'meka_p4', input: { subcommand: 'describe', changelist: '6661984' } }, 'P4 检查：describe 6661984'],
      ['tool_result', {}, '已收到 P4 检查：describe 6661984 结果，继续分析'],
      ['thinking', {}, '分析代码与规则中'],
      ['text', {}, '整理审查结论中'],
    ] as const;
    session.send.mockImplementationOnce(async () => {
      expect(registerAutoReviewSession).toHaveBeenCalledBefore(onSessionCreated);
      expect(onSessionCreated).toHaveBeenCalledBefore(session.send);
      expect(onLiveActivity).toHaveBeenCalledWith({ subAction: '等待模型输出', lastActiveAt: expect.any(Number) });
      for (const [type, data, subAction] of activity) {
        const lastActiveAt = Date.now();
        emit({ type, data });
        expect(onLiveActivity).toHaveBeenLastCalledWith({ subAction, lastActiveAt: expect.any(Number) });
        expect(onLiveActivity.mock.lastCall?.[0].lastActiveAt).toBeGreaterThanOrEqual(lastActiveAt);
      }
      emit(DONE);
      return { accepted: true };
    });
    await expect(runMekaAutoReviewSession({ ...deps, registerAutoReviewSession }, {
      ...input, ...stage, onSessionCreated, onLiveActivity,
    })).resolves.toMatchObject({ exitKind: 'completed' });
    const meta = {
      sessionId: session.id,
      phase: stage.phase,
      round: stage.round === 2 ? 2 : 1,
      title,
      engine: 'codex',
      startedAt: expect.any(Number),
      providerId: 'openai',
      model: 'fixture-model',
    };
    expect(registerAutoReviewSession).toHaveBeenCalledExactlyOnceWith(session, meta, expect.any(AbortSignal), { turnPrompt: input.turnPrompt });
    expect(session.send).toHaveBeenCalledExactlyOnceWith(input.turnPrompt, { signal: expect.any(AbortSignal) });
    expect(onSessionCreated).toHaveBeenCalledExactlyOnceWith(meta);
    expect(deps.maker.createSession).toHaveBeenCalledWith(expect.objectContaining({
      title, vendorOptions: { mekaMcpProviderIds: ['meka-submit'], source: 'scheduler' },
    }), expect.any(AbortSignal));
    expect(onLiveActivity).toHaveBeenCalledTimes(activity.length + 2);
  });

  it('summarizes the concrete tool steps and only emits bounded, sanitized details', async () => {
    const { deps, input, session, emit } = setup();
    const activities: string[] = [];
    const use = (toolName: string, toolArgs: unknown) => emit({ type: 'tool_use', data: { toolName, input: toolArgs } });
    const bearer = 'fixture-bearer-value';
    const token = 'fixture-token-value';
    const password = 'fixture-password-value';
    const env = 'fixture-long-environment-value';
    session.send.mockImplementationOnce(async () => {
      emit({ type: 'tool_result_full', data: {} });
      use('mcp__files__Read', JSON.stringify({ file_path: 'C:\\private\\src\\FunAudio.cs' }));
      emit({ type: 'thinking', data: {} });
      emit({ type: 'tool_result_full', data: { content: bearer } });
      use('mcp_files_Edit', { path: '/review/private/FunAudio.cs' });
      use('Write', { path: '/review/private/FunAudio.cs', content: token });
      use('Grep', { pattern: 'FunAudio\n  Perspective' });
      use('mcp__cindy_exec__Bash', { command: 'p4 describe 6661984', description: ' 检查编译\n状态 ' });
      use('Bash', { command: 'VERY_LONG_ENVIRONMENT_NAME="' + env + '" p4 describe 6661984 && echo ' + input.mcpServer.bearerToken });
      use('meka_exec', {
        description: 'Authorization: Bearer ' + bearer,
        argv: ['curl', '--token', token, '--password=' + password, 'https://user:' + password + '@example.test/path'],
        env: { PASSWORD: password },
      });
      use('Bash', { command: 'git status', description: 'git --token=' + token });
      use('Bash', { command: 'pnpm typecheck', description: 'password = ' + password });
      use('Bash', { command: 'npm run build', description: 'https://user:' + password + '@example.test' });
      use('Bash', { command: 'git diff', description: 'VERY_LONG_ENVIRONMENT_NAME="' + env + '"' });
      use('Bash', { command: 'bash -lc "p4 describe 6661984"', description: '密码：' + password });
      emit({ type: 'tool_call' as AgentEvent['type'], data: {
        toolName: 'Bash', input: { command: 'git log', description: '$env:LONG_NAME = ' + env },
      } });
      use('meka_p4_exec', { args: ['describe'], changelist: 6661984 });
      use('mcp__meka_submit__meka_git_exec', { action: 'read', subcommand: 'diff', file_path: '/review/FunAudio.cs' });
      use('unity_inspect', '{"broken json"');
      use('meka_unity', { mode: 'inspect', action: 'status' });
      use('meka_review_lookup', { mode: 'status' });
      use('mcp__cindy_exec__inspect_files', { path: 'C:\\private\\notes.md' });
      use('Grep', { pattern: '长'.repeat(256) });
      emit({ type: 'tool_result', data: {} });
      emit(DONE);
      return { accepted: true };
    });
    await expect(runMekaAutoReviewSession(deps, { ...input, onLiveActivity: ({ subAction }) => activities.push(subAction) }))
      .resolves.toMatchObject({ exitKind: 'completed' });
    expect(activities.slice(1, -3)).toEqual([
      '分析工具结果', '读取 FunAudio.cs', '分析代码与规则中', '已收到 读取 FunAudio.cs 结果，继续分析',
      '编辑 FunAudio.cs', '写入 FunAudio.cs', '搜索 FunAudio Perspective', '执行：检查编译 状态',
      '执行命令：p4 describe 6661984', '执行命令：curl', '执行命令：git status', '执行命令：pnpm typecheck',
      '执行命令：npm run build', '执行命令：git diff', '执行命令：p4 describe 6661984', '执行命令：git log',
      'P4 检查：describe 6661984', 'Git 检查：diff FunAudio.cs',
      'Unity 检查：unity_inspect', 'Unity 检查：status', '查询提审：status', '调用 inspect_files notes.md',
    ]);
    expect(activities.at(-1)).toMatch(/^已收到 搜索 长+ 结果，继续分析$/u);
    expect(activities.every(item => item.length <= 80 && !/[\r\n]/u.test(item))).toBe(true);
    for (const secret of [bearer, token, password, env, input.mcpServer.bearerToken, 'private']) {
      expect(activities.join('\n')).not.toContain(secret);
    }
  });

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
      workspaceKind: 'project', permissionMode: 'bypassPermissions', userPrompt: input.systemPrompt, model: 'fixture-model',
      vendorOptions: { mekaMcpProviderIds: ['meka-submit'] },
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

  it('passes only turnPrompt to registration and finalizes schedule run outcomes across success, failed, and aborted', async () => {
    vi.useFakeTimers();
    const { deps, input, session, emit } = setup();
    const touchHeartbeat = vi.fn(async () => {});
    const finishRun = vi.fn(async () => {});
    const registerAutoReviewSession = vi.fn(async (_session: unknown, _meta: unknown, _signal: AbortSignal, _context: { readonly turnPrompt: string }) => ({
      scheduleRunId: 'sched-run-1', touchHeartbeat, finishRun,
    }));
    session.send.mockImplementationOnce(async (sentPrompt) => {
      expect(sentPrompt).toBe('Inspect CL 1001 carefully.');
      expect(registerAutoReviewSession).toHaveBeenCalledExactlyOnceWith(
        session,
        expect.objectContaining({ sessionId: session.id, engine: 'codex' }),
        expect.any(AbortSignal),
        { turnPrompt: 'Inspect CL 1001 carefully.' },
      );
      const passedPrompt = registerAutoReviewSession.mock.calls[0]?.[3]?.turnPrompt;
      expect(passedPrompt).not.toContain(input.systemPrompt);
      await vi.advanceTimersByTimeAsync(15_000);
      emit({ type: 'text', data: { text: `Found issue with ${input.mcpServer.bearerToken}`, isFinal: true } });
      emit(DONE);
      return { accepted: true };
    });
    await expect(runMekaAutoReviewSession(
      { ...deps, registerAutoReviewSession },
      { ...input, jiraKey: 'DEMO-99', turnPrompt: 'Inspect CL 1001 carefully.', timeoutMs: 60_000 },
    )).resolves.toMatchObject({ exitKind: 'completed', reportedToPsb: true });
    expect(touchHeartbeat).toHaveBeenCalledOnce();
    expect(finishRun).toHaveBeenCalledExactlyOnceWith({
      status: 'success',
      finishedAt: expect.any(Number),
      resultText: 'Found issue with [redacted]',
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(touchHeartbeat).toHaveBeenCalledOnce();

    const failedCase = setup();
    const finishFailed = vi.fn(async () => {});
    const registerFailed = vi.fn(async () => ({ scheduleRunId: 'sched-run-2', finishRun: finishFailed }));
    failedCase.input.checkReported.mockResolvedValueOnce(false);
    failedCase.session.send.mockRejectedValueOnce(new Error(`boom ${failedCase.input.mcpServer.bearerToken}`));
    await expect(runMekaAutoReviewSession({ ...failedCase.deps, registerAutoReviewSession: registerFailed }, failedCase.input))
      .resolves.toMatchObject({ exitKind: 'crashed', reportedToPsb: false });
    expect(finishFailed).toHaveBeenCalledExactlyOnceWith({
      status: 'failed',
      finishedAt: expect.any(Number),
      errorMsg: 'boom [redacted]',
    });

    const abortedCase = setup();
    const finishAborted = vi.fn(async () => {});
    const registerAborted = vi.fn(async () => ({ scheduleRunId: 'sched-run-3', finishRun: finishAborted }));
    const abort = new AbortController();
    abortedCase.input.checkReported.mockResolvedValueOnce(false);
    abortedCase.session.send.mockImplementationOnce(async () => {
      abort.abort();
      return { accepted: false, reason: 'cancelled-before-dispatch' };
    });
    await expect(runMekaAutoReviewSession(
      { ...abortedCase.deps, registerAutoReviewSession: registerAborted },
      { ...abortedCase.input, signal: abort.signal },
    )).resolves.toMatchObject({ exitKind: 'aborted', reportedToPsb: false });
    expect(finishAborted).toHaveBeenCalledExactlyOnceWith({
      status: 'aborted',
      finishedAt: expect.any(Number),
      errorMsg: '自动审查会话已取消。',
    });
  });

  it.each([
    '[PSB_AT_BUNDLE_UNAVAILABLE] CDN 请求失败 (HTTP 503): fetch failed (timeout)',
    '[PSB_AT_VERSION_MISMATCH] requested bundle absent from manifest',
    '[PSB_AT_RUNTIME_UNAVAILABLE] node runtime missing on host',
    '[PSB_AT_DAEMON_FAILED] pi-manager exited during startup',
    '[AGENT_TUNNEL_HOST_FAILED] host process crashed',
    '[PSB_PI_BINARY_MISSING] the remote host did not expose an executable pi runtime',
    '[PI_BINARY_MISSING] pi binary missing',
  ])('classifies %s as remote_runtime_unavailable and surfaces actionable guidance on startup failure', async (detail) => {
    const { classifyAutoReviewFault, faultReport, isRetryablePsbError } = await import('../mekaAutoReviewRecovery.js');
    const error = new Error(`pi process exited (code=null, signal=null): execStream failed: [PSB_TUNNEL_UNREACHABLE] tunnel closed (1011): ${detail}`);
    expect(classifyAutoReviewFault(error, error.message)).toBe('remote_runtime_unavailable');
    expect(isRetryablePsbError(error, true)).toBe(false);
    const report = faultReport('remote_runtime_unavailable', error.message);
    expect(report.transientInfra).toBeUndefined();
    expect(report.keepPending).toBeUndefined();

    const { deps, input } = setup();
    const onFault = vi.fn();
    input.checkReported.mockResolvedValueOnce(false);
    deps.maker.createSession.mockRejectedValueOnce(error);
    const result = await runMekaAutoReviewSession(deps, { ...input, engine: 'pi', onFault });
    expect(result).toMatchObject({
      exitKind: 'crashed',
      failureCode: 'remote_runtime_unavailable',
      reportedToPsb: false,
      fallbackReason: 'crashed',
    });
    expect(result.errorMessage).toContain('远端审查节点的 AI 运行时准备失败');
    expect(result.errorMessage).toContain(detail);
    expect(result.errorMessage).toContain('请联系管理员检查远端审查节点网络与运行时缓存，或临时切换其他引擎后重试');
    expect(result.errorMessage).not.toContain('模型连接中断或超时');
    expect(onFault).toHaveBeenCalledExactlyOnceWith('remote_runtime_unavailable', expect.stringContaining(detail));
  });

  it('steers a review session once at 20 tool calls and never repeats', async () => {
    const { deps, input, session, emit } = setup();
    const steer = vi.fn(async () => {});
    Object.assign(session, { steer, capabilities: { sameTurnSteer: { supported: true } } });
    session.send.mockImplementationOnce(async () => {
      for (let i = 0; i < 19; i++) emit({ type: 'tool_use', data: { toolName: 'Read', input: {} } });
      expect(steer).not.toHaveBeenCalled();
      emit({ type: 'tool_use', data: { toolName: 'Read', input: {} } });
      emit({ type: 'tool_call' as AgentEvent['type'], data: { toolName: 'Grep', input: {} } });
      emit(DONE);
      return { accepted: true };
    });
    await expect(runMekaAutoReviewSession(deps, input)).resolves.toMatchObject({ exitKind: 'completed' });
    expect(steer).toHaveBeenCalledTimes(1);
    expect(steer).toHaveBeenCalledWith(expect.stringContaining('meka_report_review_result'), { signal: expect.any(AbortSignal) });
  });

  it('steers a review session once at 120 seconds elapsed', async () => {
    vi.useFakeTimers();
    const { deps, input, session, emit } = setup();
    const steer = vi.fn(async () => {});
    Object.assign(session, { steer, capabilities: { sameTurnSteer: { supported: true } } });
    session.send.mockImplementationOnce(async () => ({ accepted: true }));
    const run = runMekaAutoReviewSession(deps, { ...input, timeoutMs: 300_000 });
    await vi.advanceTimersByTimeAsync(119_999);
    expect(steer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(steer).toHaveBeenCalledTimes(1);
    emit({ type: 'tool_use', data: { toolName: 'Read', input: {} } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(steer).toHaveBeenCalledTimes(1);
    emit(DONE);
    await expect(run).resolves.toMatchObject({ exitKind: 'completed' });
  });

  it.each([
    { name: 'direct report tool', data: { toolName: 'mcp__meka_auto_report__meka_report_review_result', input: {} } },
    { name: 'gateway call_tool wrapper', data: { toolName: 'cindy_mcp_call_tool', input: { tool: 'meka_report_review_result' } } },
  ])('does not steer after $name has been called', async ({ data }) => {
    vi.useFakeTimers();
    const { deps, input, session, emit } = setup();
    const steer = vi.fn(async () => {});
    Object.assign(session, { steer, capabilities: { sameTurnSteer: { supported: true } } });
    session.send.mockImplementationOnce(async () => {
      emit({ type: 'tool_use', data });
      for (let i = 0; i < 25; i++) emit({ type: 'tool_use', data: { toolName: 'Read', input: {} } });
      return { accepted: true };
    });
    const run = runMekaAutoReviewSession(deps, { ...input, timeoutMs: 300_000 });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(steer).not.toHaveBeenCalled();
    emit(DONE);
    await expect(run).resolves.toMatchObject({ exitKind: 'completed' });
  });

  it('skips soft steering during fix phase or when sameTurnSteer is unsupported', async () => {
    const fixCase = setup();
    const fixSteer = vi.fn(async () => {});
    Object.assign(fixCase.session, { steer: fixSteer, capabilities: { sameTurnSteer: { supported: true } } });
    fixCase.session.send.mockImplementationOnce(async () => {
      for (let i = 0; i < 25; i++) fixCase.emit({ type: 'tool_use', data: { toolName: 'Read', input: {} } });
      fixCase.emit(DONE);
      return { accepted: true };
    });
    await expect(runMekaAutoReviewSession(fixCase.deps, { ...fixCase.input, phase: 'fix' })).resolves.toMatchObject({ exitKind: 'completed' });
    expect(fixSteer).not.toHaveBeenCalled();

    const acpCase = setup();
    const acpSteer = vi.fn(async () => {});
    Object.assign(acpCase.session, { steer: acpSteer, capabilities: { sameTurnSteer: { supported: false } } });
    acpCase.session.send.mockImplementationOnce(async () => {
      for (let i = 0; i < 25; i++) acpCase.emit({ type: 'tool_use', data: { toolName: 'Read', input: {} } });
      acpCase.emit(DONE);
      return { accepted: true };
    });
    await expect(runMekaAutoReviewSession(acpCase.deps, acpCase.input)).resolves.toMatchObject({ exitKind: 'completed' });
    expect(acpSteer).not.toHaveBeenCalled();
    expect(acpCase.session.send).toHaveBeenCalledTimes(1);
  });

  it('swallows async rejections and synchronous errors from soft steer without failing the review', async () => {
    for (const failSteer of [
      () => Promise.reject(new Error('no active turn')),
      () => { throw new Error('sync steer failure'); },
    ]) {
      const { deps, input, session, emit } = setup();
      const steer = vi.fn(failSteer);
      Object.assign(session, { steer, capabilities: { sameTurnSteer: { supported: true } } });
      session.send.mockImplementationOnce(async () => {
        for (let i = 0; i < 20; i++) emit({ type: 'tool_use', data: { toolName: 'Read', input: {} } });
        emit(DONE);
        return { accepted: true };
      });
      await expect(runMekaAutoReviewSession(deps, input)).resolves.toMatchObject({ exitKind: 'completed' });
      expect(steer).toHaveBeenCalledTimes(1);
      expect(deps.log.warn).toHaveBeenCalledWith(expect.stringContaining('Could not send auto-review wrap-up guidance'));
    }
  });

  it('passes identical conflict_sync prompts and localized title across claude-code, codex, and pi', async () => {
    const seen: Array<{ engine: string; title?: string; userPrompt?: string; turnPrompt?: unknown }> = [];
    for (const engine of ['claude-code', 'codex', 'pi'] as const) {
      const { deps, input, session, emit } = setup();
      session.send.mockImplementationOnce(async () => {
        emit(DONE);
        return { accepted: true };
      });
      await expect(runMekaAutoReviewSession(deps, {
        ...input,
        engine,
        phase: 'fix',
        taskKind: 'conflict_sync',
        jiraKey: 'SAGA-77',
        submissionTitle: 'Sync feature branch',
        systemPrompt: 'CONFLICT_SYNC_SYSTEM',
        turnPrompt: 'CONFLICT_SYNC_TURN',
      })).resolves.toMatchObject({ exitKind: 'completed' });
      const created = deps.maker.createSession.mock.calls[0][0];
      seen.push({
        engine,
        title: created.title,
        userPrompt: created.userPrompt,
        turnPrompt: session.send.mock.calls[0][0],
      });
    }
    expect(seen).toEqual(['claude-code', 'codex', 'pi'].map(engine => ({
      engine,
      title: 'Meka自动化冲突同步(1)：SAGA-77 Sync feature branch',
      userPrompt: 'CONFLICT_SYNC_SYSTEM',
      turnPrompt: 'CONFLICT_SYNC_TURN',
    })));
  });
});
