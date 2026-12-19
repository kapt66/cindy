import { describe, expect, it, vi } from 'vitest';
import { mekaExecTool } from '../../mcp-integrations/mekaExecToolCore.js';
import { mekaUnityTool } from '../../mcp-integrations/mekaUnityToolCore.js';
import { executeMekaCommand, type WorkspaceExec } from '../mekaExecRuntimePort.js';
import { buildWorkspaceGitCommand, executeRemoteP4, executeWorkspaceGit } from '../mekaRemoteVcsExec.js';
import { executeMekaUnity, type UnityInstallation } from '../mekaUnityRuntimePort.js';

const signal = new AbortController().signal;
const assertCurrent = () => signal.throwIfAborted();
const success = { exitCode: 0, signal: null, stdout: '', stderr: '' };

describe('meka_exec', () => {
  it('rejects reserved environment keys and enforces the input alternatives', () => {
    const parsed = mekaExecTool.schema.safeParse({ argv: ['build'], env: { Path: 'x', NODE_OPTIONS: 'x', PSB_SESSION: 'x', P4PASSWD: 'x', LD_PRELOAD: 'x' } });
    expect(parsed.error?.issues.map(issue => issue.path)).toEqual([
      ['env', 'Path'], ['env', 'NODE_OPTIONS'], ['env', 'PSB_SESSION'], ['env', 'P4PASSWD'], ['env', 'LD_PRELOAD'],
    ]);
    expect(mekaExecTool.schema.safeParse({ argv: [''], command: 'build' }).success).toBe(false);
    expect(mekaExecTool.schema.safeParse({ argv: ['build'], env: { BUILD_TYPE: 'debug' } }).success).toBe(true);
  });

  it('rejects cwd outside the workspace before approval or execution', async () => {
    const authorize = vi.fn();
    const input = mekaExecTool.schema.parse({ argv: ['build'], cwd: '..' });
    await expect(executeMekaCommand(input, { workspacePath: process.cwd(), signal, authorize, assertCurrent }))
      .rejects.toMatchObject({ code: 'MEKA_EXEC_CWD_DENIED' });
    expect(authorize).not.toHaveBeenCalled();
  });

  it('redacts local output and returns a capped remote response', async () => {
    const authorize = vi.fn(async () => {});
    const context = { signal, authorize, assertCurrent };
    const local = mekaExecTool.schema.parse({ argv: [process.execPath, '-e',
      'process.stdout.write("token=fixture-value\\ncompleted")'] });
    await expect(executeMekaCommand(local, { ...context, workspacePath: process.cwd() }))
      .resolves.toMatchObject({ ok: true, stdout: 'token=[redacted]\ncompleted', timedOut: false, truncated: false });
    const remote = vi.fn<WorkspaceExec>()
      .mockResolvedValueOnce({ ...success, stdout: '/actual/game\n' })
      .mockResolvedValueOnce({ ...success, stdout: '123456789', stderr: 'diagnostic' });
    const input = mekaExecTool.schema.parse({ argv: ['build', 'two words'], cwd: '/psb-remote/game/sub', maxOutputBytes: 6 });
    await expect(executeMekaCommand(input, { ...context, workspacePath: '/psb-remote/game', remote }))
      .resolves.toMatchObject({ ok: true, truncated: true, cwd: '/actual/game/sub', stdout: '123456', stderr: '' });
    expect(remote).toHaveBeenLastCalledWith(expect.objectContaining({ cmd: 'build', args: ['two words'], cwd: '/actual/game/sub' }), signal);
  });

  it('terminates a timed-out local command and returns its timeout result', async () => {
    const input = mekaExecTool.schema.parse({ argv: [process.execPath, '-e', 'setTimeout(() => {}, 10000)'], timeoutMs: 125 });
    await expect(executeMekaCommand(input, { workspacePath: process.cwd(), signal, authorize: async () => {}, assertCurrent }))
      .resolves.toMatchObject({ ok: false, timedOut: true, truncated: false });
  });

  it('runs verification commands in a read-only PSB review workspace', async () => {
    const remote = vi.fn<WorkspaceExec>()
      .mockResolvedValueOnce({ ...success, stdout: '/review/workspace\n' })
      .mockResolvedValueOnce({ ...success, stdout: 'typecheck passed' });
    const input = mekaExecTool.schema.parse({ argv: ['pnpm', 'typecheck'] });
    await expect(executeMekaCommand(input, { workspacePath: '/psb-remote/game', signal,
      authorize: async () => {}, assertCurrent, remote })).resolves.toMatchObject({ ok: true, stdout: 'typecheck passed' });
    expect(remote.mock.calls.map(([request]) => request.cmd)).toEqual(['pwd', 'pnpm']);
  });
});

describe('meka_unity', () => {
  const input = mekaUnityTool.schema.parse({ mode: 'inspect', action: 'status' });
  const context = { workspacePath: '/workspace', signal, assertCurrent };

  it.each([
    ['missing', 'MEKA_UNITY_PLUGIN_NOT_INSTALLED'],
    ['disabled', 'MEKA_UNITY_PLUGIN_DISABLED'],
    ['not_approved', 'MEKA_UNITY_PLUGIN_NOT_APPROVED'],
  ] as const)('returns an explicit code for a %s local installation', async (status, code) => {
    await expect(executeMekaUnity(input, { ...context, resolvePlugin: async () => ({ status } as UnityInstallation) }))
      .rejects.toMatchObject({ code });
  });

  it('delegates locally and uses the frozen stdin envelope remotely', async () => {
    const call = vi.fn().mockResolvedValue({ ok: true, result: { token: 'fixture-value' } });
    const resolvePlugin = vi.fn(async () => ({ status: 'ready' as const, call }));
    await expect(executeMekaUnity(input, { ...context, resolvePlugin }))
      .resolves.toEqual({ ok: true, result: { token: '[redacted]' } });
    expect(call).toHaveBeenCalledExactlyOnceWith('unity_inspect', { action: 'status' }, 300_000);
    const remote = vi.fn<WorkspaceExec>().mockResolvedValue({ ...success, stdout: '{"ok":true,"value":5}', stderr: 'token=fixture-value' });
    await expect(executeMekaUnity(input, { ...context, resolvePlugin, remote }))
      .resolves.toMatchObject({ ok: true, result: { ok: true, value: 5 }, logSummary: 'token=[redacted]' });
    const request = remote.mock.calls[0][0];
    expect(request).toMatchObject({ cmd: 'psb-unity', args: ['--unity-tool'], timeoutMs: 300_000 });
    expect(JSON.parse(request.stdin!)).toEqual({ mode: 'inspect', action: 'status', arguments: [], format: 'json', timeoutMs: 300_000, callId: expect.any(String) });
    expect(resolvePlugin).toHaveBeenCalledTimes(1);
  });

  it('rejects mismatched actions and reserved flags', () => {
    expect(mekaUnityTool.schema.safeParse({ mode: 'inspect', action: 'build' }).success).toBe(false);
    expect(mekaUnityTool.schema.safeParse({ mode: 'execute', action: 'build', arguments: ['--runtime=other'] }).success).toBe(false);
  });

  it('rejects remote action=open in headless review mode or without an interactive workspace binding', async () => {
    const openInput = mekaUnityTool.schema.parse({ mode: 'execute', action: 'open' });
    const ensureWorkspaceAccess = vi.fn();
    const remote = vi.fn<WorkspaceExec>();
    const resolvePlugin = vi.fn(async () => ({ status: 'missing' as const }));

    await expect(executeMekaUnity(openInput, {
      ...context, remote, resolvePlugin, headless: true, workspaceId: 'ws-1', ensureWorkspaceAccess,
    })).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'UNITY_OPEN_UNSUPPORTED_HEADLESS',
        message: expect.stringContaining('无头审查沙箱不支持图形界面启动 Unity Editor'),
      },
    });
    await expect(executeMekaUnity(openInput, {
      ...context, remote, resolvePlugin, headless: false,
    })).resolves.toMatchObject({
      ok: false,
      error: { code: 'UNITY_OPEN_UNSUPPORTED_HEADLESS' },
    });
    expect(ensureWorkspaceAccess).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
  });

  it('bridges interactive remote action=open through ensureWorkspaceAccess and polls status until ready', async () => {
    const openInput = mekaUnityTool.schema.parse({ mode: 'execute', action: 'open', timeoutMs: 5_000 });
    const ensureWorkspaceAccess = vi.fn(async () => ({ ok: true as const, state: 'running' as const, startedByThisCall: true }));
    const remote = vi.fn<WorkspaceExec>()
      .mockResolvedValueOnce({ ...success, stdout: JSON.stringify({ ok: true, stdout: JSON.stringify({ state: 'starting' }) }) })
      .mockResolvedValueOnce({ ...success, stdout: JSON.stringify({ ok: true, stdout: JSON.stringify({ ready: true, state: 'ready' }) }) });
    const resolvePlugin = vi.fn(async () => ({ status: 'missing' as const }));

    const result = await executeMekaUnity(openInput, {
      ...context, remote, resolvePlugin, workspaceId: 'ws-1', ensureWorkspaceAccess, openPollIntervalMs: 1,
    });
    expect(ensureWorkspaceAccess).toHaveBeenCalledExactlyOnceWith('ws-1');
    expect(remote).toHaveBeenCalledTimes(2);
    for (const [req] of remote.mock.calls) {
      expect(req).toMatchObject({ cmd: 'psb-unity', args: ['--unity-tool'] });
      expect(JSON.parse(req.stdin!)).toMatchObject({ mode: 'inspect', action: 'status', format: 'json' });
    }
    expect(result).toMatchObject({
      ok: true,
      streamAccess: { state: 'running', startedByThisCall: true },
      unityState: 'ready',
    });
  });

  it('surfaces workspace occupancy errors from ensureWorkspaceAccess without invoking remote psb-unity', async () => {
    const openInput = mekaUnityTool.schema.parse({ mode: 'execute', action: 'open', timeoutMs: 5_000 });
    const ensureWorkspaceAccess = vi.fn(async () => ({
      ok: false as const,
      reason: 'occupied-by-other' as const,
      failure: {
        code: 'WORKSPACE_OCCUPIED_BY_OTHER',
        messageKey: 'remoteWorkspace.error.occupiedByOther',
        message: '工作区正被其他同事占用。',
      },
    }));
    const remote = vi.fn<WorkspaceExec>();
    const resolvePlugin = vi.fn(async () => ({ status: 'missing' as const }));

    await expect(executeMekaUnity(openInput, {
      ...context, remote, resolvePlugin, workspaceId: 'ws-1', ensureWorkspaceAccess,
    })).resolves.toMatchObject({
      ok: false,
      reason: 'occupied-by-other',
      error: {
        code: 'WORKSPACE_OCCUPIED_BY_OTHER',
        message: '工作区正被其他同事占用。',
      },
    });
    expect(remote).not.toHaveBeenCalled();
  });

  it('returns an actionable still-starting response when open timeout elapses before Unity is ready', async () => {
    const openInput = mekaUnityTool.schema.parse({ mode: 'execute', action: 'open', timeoutMs: 40 });
    const ensureWorkspaceAccess = vi.fn(async () => ({ ok: true as const, state: 'running' as const, startedByThisCall: false }));
    const remote = vi.fn<WorkspaceExec>().mockResolvedValue({
      ...success,
      stdout: JSON.stringify({ ok: true, stdout: JSON.stringify({ state: 'loading' }) }),
    });
    const resolvePlugin = vi.fn(async () => ({ status: 'missing' as const }));

    await expect(executeMekaUnity(openInput, {
      ...context, remote, resolvePlugin, workspaceId: 'ws-1', ensureWorkspaceAccess, openPollIntervalMs: 15,
    })).resolves.toMatchObject({
      ok: false,
      unityState: 'starting',
      streamAccess: { state: 'running', startedByThisCall: false },
      error: {
        code: 'UNITY_OPEN_STILL_STARTING',
        message: expect.stringContaining('串流桌面已打开，Unity 正在启动中'),
      },
    });
    expect(ensureWorkspaceAccess).toHaveBeenCalledExactlyOnceWith('ws-1');
    expect(remote).toHaveBeenCalled();
  });

  it('aborts open polling promptly when AbortSignal fires', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const openInput = mekaUnityTool.schema.parse({ mode: 'execute', action: 'open', timeoutMs: 60_000 });
      const ensureWorkspaceAccess = vi.fn(async () => ({ ok: true as const, state: 'running' as const, startedByThisCall: true }));
      const remote = vi.fn<WorkspaceExec>().mockResolvedValue({
        ...success,
        stdout: JSON.stringify({ ok: true, stdout: JSON.stringify({ state: 'loading' }) }),
      });
      const resolvePlugin = vi.fn(async () => ({ status: 'missing' as const }));

      const pending = executeMekaUnity(openInput, {
        workspacePath: '/workspace',
        signal: controller.signal,
        assertCurrent: () => controller.signal.throwIfAborted(),
        resolvePlugin,
        remote,
        workspaceId: 'ws-1',
        ensureWorkspaceAccess,
        openPollIntervalMs: 30_000,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(remote).toHaveBeenCalledTimes(1);
      controller.abort(new Error('cancelled-by-user'));
      await expect(pending).rejects.toThrow('cancelled-by-user');
      expect(remote).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { mode: 'inspect', action: 'status' },
    { mode: 'execute', action: 'command' },
    { mode: 'execute', action: 'build' },
    { mode: 'execute', action: 'test' },
  ] as const)('keeps remote $mode/$action passing straight through without ensureWorkspaceAccess', async ({ mode, action }) => {
    const actionInput = mekaUnityTool.schema.parse({ mode, action });
    const ensureWorkspaceAccess = vi.fn();
    const remote = vi.fn<WorkspaceExec>().mockResolvedValue({ ...success, stdout: '{"ok":true}' });
    const resolvePlugin = vi.fn(async () => ({ status: 'missing' as const }));

    await expect(executeMekaUnity(actionInput, {
      ...context, remote, resolvePlugin, workspaceId: 'ws-1', ensureWorkspaceAccess,
    })).resolves.toMatchObject({ ok: true, exitCode: 0 });
    expect(ensureWorkspaceAccess).not.toHaveBeenCalled();
    expect(remote).toHaveBeenCalledTimes(1);
    expect(JSON.parse(remote.mock.calls[0][0].stdin!)).toMatchObject({ mode, action });
  });
});

describe('workspace VCS execution', () => {
  const context = { workspacePath: '/psb-remote/game', signal, assertCurrent, headless: true };

  it('uses fixed argv and refuses Perforce and Git writes in a read-only namespace', async () => {
    const run = vi.fn<WorkspaceExec>().mockResolvedValueOnce({ ...success, exitCode: 1 })
      .mockResolvedValueOnce({ ...success, exitCode: 1 }).mockResolvedValue(success);
    await expect(executeRemoteP4({ subcommand: 'shelve', changelist: '123', files: ['script file'] }, { ...context, run }))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_WORKSPACE_READ_ONLY' });
    await expect(executeWorkspaceGit({ action: 'write', subcommand: 'add', args: ['file'] }, { ...context, remote: run }))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_WORKSPACE_READ_ONLY' });
    await executeRemoteP4({ subcommand: 'diff', files: ['-flag', 'script file#1'] }, { ...context, run });
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ cmd: 'p4', args: ['diff', './-flag', './script file%231'] }), signal);
    expect(run.mock.calls.map(([request]) => request.cmd)).toEqual(['/usr/bin/test', '/usr/bin/test', 'p4']);
  });

  it('keeps Git action allowlists and blocks command options that escape them', () => {
    expect(() => buildWorkspaceGitCommand({ action: 'read', subcommand: 'add', args: ['file'] })).toThrow();
    expect(() => buildWorkspaceGitCommand({ action: 'read', subcommand: 'diff', args: ['--output=outside'] })).toThrow();
    expect(() => buildWorkspaceGitCommand({ action: 'write', subcommand: 'push' })).toThrow();
  });
});
