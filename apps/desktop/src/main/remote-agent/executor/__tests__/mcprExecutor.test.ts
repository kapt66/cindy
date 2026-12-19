import { describe, expect, it, vi } from 'vitest';

import type { McprExecRequest, McprExecResult } from '../../../maker-host/mcpr-tunnel.js';
import { McprRemoteExecutor, probeMcprGitRepo, probeRemoteTunnelWorkspace, type McprExecRunner } from '../mcprExecutor.js';
import { ExecutorWorkspace } from '../workspace.js';

interface FakeFsEntry {
  kind: 'file' | 'dir';
  content: Buffer;
  mtimeSec: number;
}

function createFakeMcprContainer(initialFiles: Record<string, string | Buffer> = {}) {
  const files = new Map<string, FakeFsEntry>();
  files.set('/workspace', { kind: 'dir', content: Buffer.alloc(0), mtimeSec: 100 });
  let clock = 100;
  for (const [p, raw] of Object.entries(initialFiles)) {
    const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
    files.set(p, { kind: 'file', content: buf, mtimeSec: ++clock });
  }
  const calls: Array<{ remoteHostId: string; request: McprExecRequest }> = [];
  let bgPid = 4000;
  const bgOutput = new Map<number, { text: string; exited: boolean; code: number }>();

  const exec = vi.fn(
    async (remoteHostId: string, request: McprExecRequest): Promise<McprExecResult> => {
      calls.push({ remoteHostId, request });
      const script = request.args?.[1] ?? '';
      const env = request.env ?? {};

      if (script.includes('git rev-parse --is-inside-work-tree')) {
        return { stdout: 'true\n', stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('stat -L -c "FILE|%s|%Y"') && !script.includes('cat > "$CINDY_PATH"')) {
        const target = env.CINDY_PATH ?? '';
        const entry = files.get(target);
        if (!entry) return { stdout: 'MISSING\n', stderr: '', exitCode: 0, signal: null };
        if (entry.kind === 'dir') return { stdout: 'DIR|0|0\n', stderr: '', exitCode: 0, signal: null };
        return {
          stdout: `FILE|${entry.content.length}|${entry.mtimeSec}\n`,
          stderr: '',
          exitCode: 0,
          signal: null,
        };
      }

      if (script.startsWith('base64 -- "$CINDY_PATH"')) {
        const entry = files.get(env.CINDY_PATH ?? '');
        if (!entry) return { stdout: '', stderr: 'No such file', exitCode: 1, signal: null };
        return { stdout: entry.content.toString('base64'), stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('sed -n "${CINDY_START},${CINDY_END}p"')) {
        const entry = files.get(env.CINDY_PATH ?? '');
        if (!entry) return { stdout: '', stderr: 'No such file', exitCode: 1, signal: null };
        const lines = entry.content.toString('utf8').split('\n');
        const start = Number(env.CINDY_START);
        const end = Number(env.CINDY_END);
        const sliced = lines.slice(start - 1, end).join('\n');
        return {
          stdout: `${lines.length}\n${Buffer.from(sliced, 'utf8').toString('base64')}`,
          stderr: '',
          exitCode: 0,
          signal: null,
        };
      }

      if (script.includes('cat > "$CINDY_PATH"')) {
        const target = env.CINDY_PATH ?? '';
        const buf = Buffer.from(request.stdin ?? '', 'utf8');
        const mtimeSec = ++clock;
        files.set(target, { kind: 'file', content: buf, mtimeSec });
        return { stdout: `FILE|${buf.length}|${mtimeSec}\n`, stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('nohup bash -c')) {
        const pid = ++bgPid;
        bgOutput.set(pid, { text: 'line1\nmatch-me\nline3\n', exited: false, code: 0 });
        return { stdout: `${pid}\n`, stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('CINDY_EXIT_FILE') && script.includes('tail -c +')) {
        const pid = Number(env.CINDY_PID);
        const offset = Number(env.CINDY_OFFSET ?? '0');
        const job = bgOutput.get(pid);
        const buf = Buffer.from(job?.text ?? '', 'utf8');
        const slice = buf.subarray(offset);
        const status = job?.exited ? `EXITED:${job.code}` : 'RUNNING';
        return {
          stdout: `${status}|${buf.length}\n${slice.toString('base64')}`,
          stderr: '',
          exitCode: 0,
          signal: null,
        };
      }

      if (script.includes('kill -TERM')) {
        const pid = Number(env.CINDY_PID);
        const job = bgOutput.get(pid);
        if (job) {
          job.exited = true;
          job.code = 143;
        }
        return { stdout: '', stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('CINDY_CWD_SENTINEL')) {
        const cmd = env.CINDY_CMD ?? '';
        const sentinel = env.CINDY_CWD_SENTINEL ?? '';
        const cdMatch = /^cd\s+(\S+)$/.exec(cmd.trim());
        const nextCwd = cdMatch ? cdMatch[1]! : (request.cwd ?? '/workspace');
        if (cmd.includes('exit 2')) {
          return {
            stdout: `boom\n${sentinel}:${nextCwd}\n`,
            stderr: 'err detail',
            exitCode: 2,
            signal: null,
          };
        }
        return {
          stdout: `ran: ${cmd}\n${sentinel}:${nextCwd}\n`,
          stderr: '',
          exitCode: 0,
          signal: null,
        };
      }

      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    },
  );

  return { files, calls, exec, bgOutput };
}

describe('ExecutorWorkspace remotePosix mode', () => {
  it('resolves POSIX paths and projects shadow aliases without touching local filesystem', () => {
    const ws = new ExecutorWorkspace({
      workingDir: '/home/dev/saga2-server',
      remotePosix: true,
    });
    ws.setVirtualRoot('/shadow/root');
    ws.setAliases([{ from: '/shadow/root/workspace', to: '/home/dev/saga2-server' }]);

    expect(ws.workingDir).toBe('/home/dev/saga2-server');
    expect(ws.resolve('/shadow/root/workspace/src/main.ts')).toBe('/home/dev/saga2-server/src/main.ts');
    expect(ws.resolve('src/main.ts')).toBe('/home/dev/saga2-server/src/main.ts');
    expect(ws.toAgentPath('/home/dev/saga2-server/src/main.ts')).toBe('/shadow/root/workspace/src/main.ts');
    expect(ws.mapCommand('cat /shadow/root/workspace/README.md', 'bash')).toBe(
      'cat /home/dev/saga2-server/README.md',
    );
    expect(ws.mapTextForAgent('error in /home/dev/saga2-server/src/a.ts:10')).toBe(
      'error in /shadow/root/workspace/src/a.ts:10',
    );
    expect(ws.contains('/home/dev/saga2-server/src/a.ts')).toBe(true);
    expect(ws.contains('/etc/passwd')).toBe(false);
    expect(() => ws.resolve('C:\\Windows\\System32')).toThrow();
  });
});

describe('McprRemoteExecutor', () => {
  it('runs foreground Bash commands, persists cwd via sentinel, and maps shadow paths', async () => {
    const fake = createFakeMcprContainer();
    const ws = new ExecutorWorkspace({ workingDir: '/workspace', remotePosix: true });
    ws.setVirtualRoot('/shadow');
    ws.setAliases([{ from: '/shadow/proj', to: '/workspace' }]);

    const executor = new McprRemoteExecutor({
      remoteHostId: 'mcpr:inst-1',
      workspace: ws,
      compactToolCatalog: true,
      exec: fake.exec,
    });

    const defs = executor.toolDefinitions();
    expect(defs.map((d) => d.name)).toEqual([
      'Bash', 'BashOutput', 'KillShell', 'Read', 'Write', 'Edit', 'NotebookEdit',
    ]);

    const cdRes = await executor.callTool('Bash', { command: 'cd /shadow/proj/sub' });
    expect(cdRes.isError).toBeUndefined();
    expect(executor.getCwd()).toBe('/workspace/sub');
    expect(cdRes.content[0]).toEqual({ type: 'text', text: 'ran: cd /shadow/proj/sub' });

    const failRes = await executor.callTool('Bash', { command: 'exit 2' });
    expect(failRes.isError).toBe(true);
    expect(failRes.content[0]).toMatchObject({ type: 'text' });
    expect((failRes.content[0] as { text: string }).text).toContain('Exit code 2');
  });

  it('uses configured foregroundDefaultTimeoutMs without changing the 120s interactive default', async () => {
    const recordedTimeouts: Array<number | undefined> = [];
    const exec: McprExecRunner = async (_hostId, req) => {
      recordedTimeouts.push(req.timeoutMs);
      return { exitCode: 0, signal: null, stdout: 'ok', stderr: '', durationMs: 1, timedOut: false, truncated: false };
    };
    const ws = new ExecutorWorkspace({ workingDir: '/workspace', remotePosix: true });
    const interactive = new McprRemoteExecutor({ remoteHostId: 'psb:interactive', workspace: ws, exec });
    const autoReview = new McprRemoteExecutor({
      remoteHostId: 'psb:review',
      workspace: ws,
      foregroundDefaultTimeoutMs: 45_000,
      exec,
    });

    await interactive.callTool('Bash', { command: 'echo interactive' });
    await autoReview.callTool('Bash', { command: 'echo review' });
    await autoReview.callTool('Bash', { command: 'echo explicit', timeout: 90_000 });
    await autoReview.callTool('Bash', { command: 'echo capped', timeout: 999_999 });

    expect(recordedTimeouts).toEqual([120_000, 45_000, 90_000, 600_000]);
  });

  it('supports background Bash, BashOutput with filter, KillShell, and close cleanup', async () => {
    const fake = createFakeMcprContainer();
    const ws = new ExecutorWorkspace({ workingDir: '/workspace', remotePosix: true });
    const executor = new McprRemoteExecutor({
      remoteHostId: 'mcpr:inst-1',
      workspace: ws,
      exec: fake.exec,
    });

    const started = await executor.callTool('Bash', { command: 'sleep 30', run_in_background: true });
    expect(started.isError).toBeUndefined();
    expect((started.content[0] as { text: string }).text).toContain('mcpr-bg-1');
    expect(executor.listActiveBackgroundTasks()).toHaveLength(1);

    const out = await executor.callTool('BashOutput', { bash_id: 'mcpr-bg-1', filter: 'match' });
    expect(out.isError).toBeUndefined();
    expect((out.content[0] as { text: string }).text).toContain('match-me');
    expect((out.content[0] as { text: string }).text).not.toContain('line1');

    const killed = await executor.callTool('KillShell', { shell_id: 'mcpr-bg-1' });
    expect(killed.isError).toBeUndefined();
    expect(executor.listActiveBackgroundTasks()).toHaveLength(0);

    await executor.close();
  });

  it('enforces read-before-write and performs exact Read / Write / Edit round-trips', async () => {
    const fake = createFakeMcprContainer({
      '/workspace/app.ts': 'const a = 1;\r\nconst b = 2;\r\n',
    });
    const ws = new ExecutorWorkspace({ workingDir: '/workspace', remotePosix: true });
    const executor = new McprRemoteExecutor({
      remoteHostId: 'mcpr:inst-1',
      workspace: ws,
      exec: fake.exec,
    });

    const unreadEdit = await executor.callTool('Edit', {
      file_path: '/workspace/app.ts',
      old_string: 'const a = 1;',
      new_string: 'const a = 42;',
    });
    expect(unreadEdit.isError).toBe(true);
    expect((unreadEdit.content[0] as { text: string }).text).toContain('not been read');

    const readRes = await executor.callTool('Read', { file_path: '/workspace/app.ts' });
    expect(readRes.isError).toBeUndefined();
    expect((readRes.content[0] as { text: string }).text).toBe('1\tconst a = 1;\n2\tconst b = 2;');

    const editRes = await executor.callTool('Edit', {
      file_path: '/workspace/app.ts',
      old_string: 'const a = 1;',
      new_string: 'const a = 42;',
    });
    expect(editRes.isError).toBeUndefined();
    expect(fake.files.get('/workspace/app.ts')?.content.toString('utf8')).toBe('const a = 42;\r\nconst b = 2;\r\n');

    const createRes = await executor.callTool('Write', {
      file_path: '/workspace/new.txt',
      content: 'hello world\n',
    });
    expect(createRes.isError).toBeUndefined();
    expect(fake.files.get('/workspace/new.txt')?.content.toString('utf8')).toBe('hello world\n');
  });

  it('probes git repo status via mcprExec', async () => {
    const fake = createFakeMcprContainer();
    await expect(probeMcprGitRepo('mcpr:inst-1', '/workspace', fake.exec)).resolves.toBe(true);
  });

  it('probes real POSIX workingDir and git status on psb: without passing virtual cwd', async () => {
    const exec = vi.fn(async (_hostId: string, request: McprExecRequest) => {
      expect(request.cwd).toBeUndefined();
      return {
        stdout: 'PWD:/home/dev/workspaces/saga2_project-3\nGIT:true\n',
        stderr: '',
        exitCode: 0,
        signal: null,
      };
    });
    const probed = await probeRemoteTunnelWorkspace('psb:session-1', {
      workingDir: '/psb-remote/saga2_project-3',
      exec,
    });
    expect(probed).toEqual({
      workingDir: '/home/dev/workspaces/saga2_project-3',
      isGitRepo: true,
    });

    const badExec = vi.fn(async () => ({
      stdout: 'PWD:not-a-posix-path\nGIT:false\n',
      stderr: '',
      exitCode: 0,
      signal: null,
    }));
    await expect(
      probeRemoteTunnelWorkspace('psb:session-1', {
        workingDir: '/psb-remote/saga2_project-3',
        exec: badExec,
      }),
    ).rejects.toThrow('[PSB_WORKSPACE_INVALID]');
  });

  it('forwards AbortSignal to the underlying tunnel exec runner on psb: tool calls', async () => {
    const ac = new AbortController();
    const seenSignals: Array<AbortSignal | undefined> = [];
    const exec = vi.fn(async (_hostId: string, _request: McprExecRequest, deps?: { signal?: AbortSignal }) => {
      seenSignals.push(deps?.signal);
      throw new Error('[PSB_EXEC_ABORTED] instance exec aborted');
    });
    const ws = new ExecutorWorkspace({ workingDir: '/home/dev/workspaces/saga2', remotePosix: true });
    const executor = new McprRemoteExecutor({
      remoteHostId: 'psb:session-1',
      workspace: ws,
      exec,
    });
    const result = await executor.callTool('Bash', { command: 'sleep 10' }, ac.signal);
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain('[PSB_EXEC_ABORTED]');
    expect(seenSignals).toEqual([ac.signal]);
  });
});
