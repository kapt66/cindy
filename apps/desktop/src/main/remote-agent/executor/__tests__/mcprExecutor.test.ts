import { describe, expect, it, vi } from 'vitest';

import type { McprExecRequest, McprExecResult } from '../../../maker-host/mcpr-tunnel.js';
import { ExecutorGate } from '../gate.js';
import {
  McprRemoteExecutor,
  probeMcprGitRepo,
  probeRemoteTunnelWorkspace,
  type McprExecRunner,
  type McprRemoteExecutorOptions,
} from '../mcprExecutor.js';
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

  it('enforces ExecutorGate, confirm, setGateMode, recordApproval, cancelPendingConfirmations, and WebFetch', async () => {
    const fake = createFakeMcprContainer({ '/workspace/note.txt': 'hello\n' });
    const ws = new ExecutorWorkspace({ workingDir: '/workspace', remotePosix: true });
    const gate = new ExecutorGate(ws, 'plan', Date.now, { shell: 'posix', confirmCredentials: true });
    const confirm = vi.fn<NonNullable<McprRemoteExecutorOptions['confirm']>>(async () => false);
    const forgetGrant = vi.fn();
    const rememberGrant = vi.fn();
    let revokeListener: (() => void) | undefined;
    const webFetch = vi.fn(async () => ({
      response: new Response('<html><body>ok</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
      release: async () => {},
    }));
    const executor = new McprRemoteExecutor({
      remoteHostId: 'psb:session-gate',
      workspace: ws,
      gate,
      confirm,
      credentialGrant: {
        remember: rememberGrant,
        forget: forgetGrant,
        watch: (revoke) => {
          revokeListener = revoke;
          return () => { revokeListener = undefined; };
        },
      },
      webFetch,
      exec: fake.exec,
    });

    expect(executor.toolDefinitions().some((tool) => tool.name === 'WebFetch')).toBe(true);

    const deniedWrite = await executor.callTool('Write', { file_path: '/workspace/new.txt', content: 'blocked' });
    expect(deniedWrite.isError).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(fake.files.has('/workspace/new.txt')).toBe(false);

    await expect(
      executor.handle('fs.write', { path: '/workspace/new.txt', data: Buffer.from('blocked').toString('base64') }),
    ).rejects.toThrow(/did not allow/);
    await expect(
      executor.handle('exec.run', { command: 'rm -rf /workspace/note.txt' }),
    ).rejects.toThrow(/did not allow/);

    executor.recordApproval({ kind: 'write', path: '/workspace/new.txt' });
    const allowedWrite = await executor.callTool('Write', { file_path: '/workspace/new.txt', content: 'approved' });
    expect(allowedWrite.isError).toBeUndefined();
    expect(fake.files.get('/workspace/new.txt')?.content.toString('utf8')).toBe('approved');

    let resolvePending: ((value: boolean) => void) | undefined;
    confirm.mockImplementationOnce((_action, sig) => new Promise((resolve) => {
      resolvePending = resolve;
      sig.addEventListener('abort', () => resolve(false), { once: true });
    }));
    const pendingDelete = executor.callTool('Bash', { command: 'rm -rf /' });
    await vi.waitFor(() => expect(resolvePending).toBeDefined());
    executor.cancelPendingConfirmations();
    const cancelledResult = await pendingDelete;
    expect(cancelledResult.isError).toBe(true);
    expect((cancelledResult.content[0] as { text: string }).text).toContain('Blocked recursive delete');

    confirm.mockResolvedValueOnce('session');
    const credRead = await executor.callTool('Read', { file_path: '/workspace/.env' });
    expect(credRead.isError).toBe(true);
    expect((credRead.content[0] as { text: string }).text).toContain('File does not exist');
    expect(rememberGrant).toHaveBeenCalledTimes(1);

    executor.setGateMode('normal');
    expect(forgetGrant).toHaveBeenCalledTimes(1);
    const normalWrite = await executor.callTool('Write', { file_path: '/workspace/normal.txt', content: 'ok' });
    expect(normalWrite.isError).toBeUndefined();
    expect(fake.files.get('/workspace/normal.txt')?.content.toString('utf8')).toBe('ok');

    const deniedFetch = await executor.callTool('WebFetch', { url: 'http://127.0.0.1/secret' });
    expect(deniedFetch.isError).toBe(true);
    expect(webFetch).not.toHaveBeenCalled();

    confirm.mockResolvedValueOnce(true);
    const fetched = await executor.callTool('WebFetch', { url: 'http://127.0.0.1/secret' });
    expect(fetched.isError).toBeUndefined();
    expect(webFetch).toHaveBeenCalledTimes(1);

    revokeListener?.();
    await executor.close();
  });

  it('implements all 10 Pi raw ops on McprRemoteExecutor with binary safety, NUL/base64 readdir, fallbacks, and workingDir cwd anchor', async () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    const binaryPayload = Buffer.from([0x00, 0xff, 0xfe, 0x01, 0x89, 0x50, 0x4e, 0x47]);
    const stored = new Map<string, { type: 'file' | 'directory' | 'symlink'; data: Buffer; mtimeSec: number }>([
      ['/workspace', { type: 'directory', data: Buffer.alloc(0), mtimeSec: 100 }],
      ['/workspace/src', { type: 'directory', data: Buffer.alloc(0), mtimeSec: 101 }],
      ['/workspace/src/app.ts', { type: 'file', data: Buffer.from('const needle = 1;\nconst other = 2;\n'), mtimeSec: 200 }],
      ['/workspace/link.ts', { type: 'symlink', data: Buffer.alloc(0), mtimeSec: 201 }],
      ['/workspace/logo.png', { type: 'file', data: pngHeader, mtimeSec: 202 }],
      ['/workspace/.env', { type: 'file', data: Buffer.from('SECRET=needle\n'), mtimeSec: 203 }],
    ]);
    const observedHelperCwds: string[] = [];
    let forceFindFallback = false;
    const abortListenerInstalled = Promise.withResolvers<void>();
    let forceGrepFallback = false;

    const exec: McprExecRunner = vi.fn(async (_hostId, request, deps) => {
      const script = request.args?.[1] ?? '';
      const env = request.env ?? {};

      if (script.includes('CINDY_CWD_SENTINEL')) {
        const sentinel = env.CINDY_CWD_SENTINEL ?? '';
        return { stdout: `\n${sentinel}:/workspace/src\n`, stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('CINDY_MODE')) {
        observedHelperCwds.push(request.cwd ?? '');
        const entry = stored.get(env.CINDY_PATH ?? '');
        if (!entry) return { stdout: 'ENOENT\n', stderr: '', exitCode: 2, signal: null };
        return { stdout: 'OK\n', stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('base64 -d > "$CINDY_PATH"')) {
        observedHelperCwds.push(request.cwd ?? '');
        const decoded = Buffer.from(request.stdin ?? '', 'base64');
        stored.set(env.CINDY_PATH ?? '', { type: 'file', data: decoded, mtimeSec: 300 });
        return { stdout: '', stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes(': > "$CINDY_PATH"')) {
        observedHelperCwds.push(request.cwd ?? '');
        stored.set(env.CINDY_PATH ?? '', { type: 'file', data: Buffer.alloc(0), mtimeSec: 301 });
        return { stdout: '', stderr: '', exitCode: 0, signal: null };
      }

      if (script === 'mkdir -p -- "$CINDY_PATH"') {
        observedHelperCwds.push(request.cwd ?? '');
        stored.set(env.CINDY_PATH ?? '', { type: 'directory', data: Buffer.alloc(0), mtimeSec: 302 });
        return { stdout: '', stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('kind="symlink"')) {
        observedHelperCwds.push(request.cwd ?? '');
        const entry = stored.get(env.CINDY_PATH ?? '');
        if (!entry) return { stdout: 'ENOENT\n', stderr: '', exitCode: 2, signal: null };
        const effectiveType = entry.type === 'symlink' ? 'file' : entry.type;
        return { stdout: `${effectiveType}|${entry.data.length}|${entry.mtimeSec}\n`, stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('shopt -s dotglob nullglob')) {
        observedHelperCwds.push(request.cwd ?? '');
        const names = ['plain.txt', 'with space.txt', 'line1\nline2.txt'];
        const b64 = Buffer.from(`${names.join('\0')}\0`, 'utf8').toString('base64');
        return { stdout: b64, stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('rg --files')) {
        observedHelperCwds.push(request.cwd ?? '');
        if (forceFindFallback) {
          const all = ['./src/app.ts', './logo.png', './README.md'];
          return { stdout: `FIND\n${Buffer.from(`${all.join('\0')}\0`, 'utf8').toString('base64')}`, stderr: '', exitCode: 0, signal: null };
        }
        return { stdout: `RG\n${Buffer.from('src/app.ts\0', 'utf8').toString('base64')}`, stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('head -c 16')) {
        observedHelperCwds.push(request.cwd ?? '');
        const entry = stored.get(env.CINDY_PATH ?? '');
        if (!entry || entry.type !== 'file') return { stdout: '', stderr: '', exitCode: 0, signal: null };
        return { stdout: entry.data.subarray(0, 16).toString('base64'), stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('rg "${args[@]}"')) {
        observedHelperCwds.push(request.cwd ?? '');
        if (forceGrepFallback) {
          return {
            stdout: 'GREP|1\n./src/app.ts:1:const needle = 1;\n./.env:1:SECRET=needle\n',
            stderr: '',
            exitCode: 0,
            signal: null,
          };
        }
        const events = [
          JSON.stringify({ type: 'match', data: { path: { text: 'src/app.ts' }, line_number: 1, lines: { text: 'const needle = 1;\n' } } }),
          JSON.stringify({ type: 'context', data: { path: { text: 'src/app.ts' }, line_number: 2, lines: { text: 'const other = 2;\n' } } }),
          JSON.stringify({ type: 'match', data: { path: { text: '.env' }, line_number: 1, lines: { text: 'SECRET=needle\n' } } }),
        ];
        return { stdout: `RG|1\n${events.join('\n')}\n`, stderr: '', exitCode: 0, signal: null };
      }

      if (script.includes('stat -L -c "FILE|%s|%Y"')) {
        observedHelperCwds.push(request.cwd ?? '');
        const entry = stored.get(env.CINDY_PATH ?? '');
        if (!entry) return { stdout: 'MISSING\n', stderr: '', exitCode: 0, signal: null };
        if (entry.type === 'directory') return { stdout: 'DIR|0|0\n', stderr: '', exitCode: 0, signal: null };
        return { stdout: `FILE|${entry.data.length}|${entry.mtimeSec}\n`, stderr: '', exitCode: 0, signal: null };
      }

      if (script.startsWith('base64 -- "$CINDY_PATH"')) {
        observedHelperCwds.push(request.cwd ?? '');
        const entry = stored.get(env.CINDY_PATH ?? '');
        if (!entry) return { stdout: '', stderr: 'No such file', exitCode: 1, signal: null };
        return { stdout: entry.data.toString('base64'), stderr: '', exitCode: 0, signal: null };
      }

      if (env.CINDY_CMD === 'sleep-timeout') {
        observedHelperCwds.push(request.cwd ?? '');
        throw new Error('[PSB_EXEC_TIMEOUT] instance exec timed out after 1000ms');
      }

      if (env.CINDY_CMD === 'sleep-abort') {
        observedHelperCwds.push(request.cwd ?? '');
        if (deps?.signal?.aborted) throw new Error('aborted');
        return await new Promise<McprExecResult>((_resolve, reject) => {
          deps?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          abortListenerInstalled.resolve();
        });
      }

      observedHelperCwds.push(request.cwd ?? '');
      return { stdout: 'hello from remote\n', stderr: '', exitCode: 0, signal: null };
    });

    const ws = new ExecutorWorkspace({
      workingDir: '/workspace',
      remotePosix: true,
    });
    ws.setVirtualRoot('/virtual');
    ws.setAliases([{ from: '/virtual', to: '/workspace' }]);
    const gate = new ExecutorGate(ws, 'normal', Date.now, { shell: 'posix', confirmCredentials: true });
    const executor = new McprRemoteExecutor({
      remoteHostId: 'psb:session-pi',
      workspace: ws,
      gate,
      confirm: async () => false,
      exec,
    });

    await executor.callTool('Bash', { command: 'cd /workspace/src' });
    expect(executor.getCwd()).toBe('/workspace/src');

    const readRes = await executor.handle('fs.read', { path: '/workspace/src/app.ts' }) as { data: string };
    expect(Buffer.from(readRes.data, 'base64').toString('utf8')).toContain('const needle = 1;');

    await expect(executor.handle('fs.access', { path: '/workspace/src/app.ts', mode: 'write' })).resolves.toEqual({});
    await expect(executor.handle('fs.access', { path: '/workspace/missing.ts' })).rejects.toMatchObject({ code: 'ENOENT' });

    await executor.handle('fs.write', { path: '/workspace/bin.dat', data: binaryPayload.toString('base64') });
    expect(stored.get('/workspace/bin.dat')?.data.equals(binaryPayload)).toBe(true);

    await executor.handle('fs.mkdir', { path: '/workspace/nested/dir' });
    expect(stored.get('/workspace/nested/dir')?.type).toBe('directory');

    await expect(executor.handle('fs.stat', { path: '/workspace/src/app.ts' })).resolves.toEqual({
      type: 'file', size: stored.get('/workspace/src/app.ts')!.data.length, mtimeMs: 200_000,
    });
    await expect(executor.handle('fs.stat', { path: '/workspace/src' })).resolves.toEqual({
      type: 'directory', size: 0, mtimeMs: 101_000,
    });
    await expect(executor.handle('fs.stat', { path: '/workspace/link.ts' })).resolves.toEqual({
      type: 'file', size: 0, mtimeMs: 201_000,
    });

    await expect(executor.handle('fs.readdir', { path: '/workspace' })).resolves.toEqual({
      entries: ['plain.txt', 'with space.txt', 'line1\nline2.txt'],
    });

    await expect(executor.handle('fs.glob', { pattern: '*.ts', cwd: '/workspace', limit: 10 })).resolves.toEqual({
      paths: ['/virtual/src/app.ts'],
    });
    forceFindFallback = true;
    await expect(executor.handle('fs.glob', { pattern: '*.ts', cwd: '/workspace', limit: 10 })).resolves.toEqual({
      paths: ['/virtual/src/app.ts'],
    });

    await expect(executor.handle('fs.mime', { path: '/workspace/logo.png' })).resolves.toEqual({ mime: 'image/png' });
    await expect(executor.handle('fs.mime', { path: '/workspace/src/app.ts' })).resolves.toEqual({ mime: null });

    const rgResult = await executor.handle('pi.grep', { params: { pattern: 'needle', context: 1 } }) as { text: string };
    expect(rgResult.text).toContain('src/app.ts:1: const needle = 1;');
    expect(rgResult.text).toContain('src/app.ts-2- const other = 2;');
    expect(rgResult.text).toContain('credential file(s) left out');
    expect(rgResult.text).not.toContain('SECRET=needle');

    forceGrepFallback = true;
    const grepResult = await executor.handle('pi.grep', { params: { pattern: 'needle' } }) as { text: string };
    expect(grepResult.text).toContain('src/app.ts:1: const needle = 1;');
    expect(grepResult.text).toContain('credential file(s) left out');

    const runRes = await executor.handle('exec.run', { command: 'echo hello', cwd: '/workspace' }) as { output: string; exitCode: number | null };
    expect(runRes.exitCode).toBe(0);
    expect(Buffer.from(runRes.output, 'base64').toString('utf8')).toBe('hello from remote\n');

    await expect(executor.handle('exec.run', { command: 'sleep-timeout', cwd: '/workspace', timeout: 1 })).resolves.toEqual({
      output: '', exitCode: null, timedOut: true,
    });

    const ac = new AbortController();
    const abortedRun = executor.handle('exec.run', { command: 'sleep-abort', cwd: '/workspace' }, ac.signal);
    await abortListenerInstalled.promise;
    ac.abort();
    await expect(abortedRun).resolves.toEqual({ output: '', exitCode: null, aborted: true });

    expect(observedHelperCwds.length).toBeGreaterThan(0);
    expect(observedHelperCwds.every((cwd) => cwd === '/workspace')).toBe(true);
  });

  it('caps concurrent remote tunnel execs at 4 and retries transient EXEC_BUSY errors', async () => {
    let active = 0;
    let peak = 0;
    let busyFailuresLeft = 2;
    const releaseAttempts = Promise.withResolvers<void>();

    const exec: McprExecRunner = vi.fn(async (_hostId, request) => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        await releaseAttempts.promise;
        if (request.env?.CINDY_PATH === '/workspace/retry.txt' && busyFailuresLeft > 0) {
          busyFailuresLeft -= 1;
          throw new Error('[PSB_EXEC_BUSY] too many concurrent commands');
        }
        return { stdout: 'file|5|100\n', stderr: '', exitCode: 0, signal: null };
      } finally {
        active -= 1;
      }
    });

    const ws = new ExecutorWorkspace({ workingDir: '/workspace', remotePosix: true });
    const executor = new McprRemoteExecutor({
      remoteHostId: 'psb:session-limit',
      workspace: ws,
      maxConcurrentExec: 8,
      execBusyRetryDelaysMs: [1, 1, 1],
      exec,
    });

    vi.useFakeTimers();
    try {
      const results = Promise.all(
        Array.from({ length: 8 }, (_, index) => executor.handle('fs.stat', {
          path: index === 0 ? '/workspace/retry.txt' : `/workspace/file-${index}.txt`,
        })),
      );
      const assertion = expect(results).resolves.toHaveLength(8);
      await vi.waitFor(() => expect(peak).toBe(4));
      releaseAttempts.resolve();
      await vi.runAllTimersAsync();
      await assertion;
      expect(peak).toBe(4);
      expect(busyFailuresLeft).toBe(0);
    } finally {
      releaseAttempts.resolve();
      vi.useRealTimers();
    }
  });

  it('anchors bash, startBackgroundBash, and rawExecRun cwd to workingDir even after cd outside workspace, and drains wait queue on close without deadlocking', async () => {
    const observedRequests: McprExecRequest[] = [];
    const blockSlots: Array<() => void> = [];
    const exec: McprExecRunner = vi.fn(async (_hostId, request) => {
      observedRequests.push(request);
      const script = request.args?.[1] ?? '';
      if (script.includes('CINDY_CWD_SENTINEL')) {
        const sentinel = request.env?.CINDY_CWD_SENTINEL ?? '';
        return { stdout: `ok\n${sentinel}:/tmp\n`, stderr: '', exitCode: 0, signal: null };
      }
      if (script.includes('nohup bash -c')) {
        return { stdout: '7777\n', stderr: '', exitCode: 0, signal: null };
      }
      if (script.includes('kill -TERM')) {
        return { stdout: '', stderr: '', exitCode: 0, signal: null };
      }
      if (script.includes('rg "${args[@]}"')) {
        return {
          stdout: 'RG|1\n{"type":"match","data":{"path":{"text":"a.ts"},"line_number":1,"lines":{"text":"hit\\n"}}}\n__CINDY_REMOTE_TRUNCATED__\n',
          stderr: '',
          exitCode: 0,
          signal: null,
        };
      }
      if (request.env?.CINDY_PATH?.startsWith('/workspace/hang-')) {
        await new Promise<void>((resolve) => blockSlots.push(resolve));
        return { stdout: 'file|1|100\n', stderr: '', exitCode: 0, signal: null };
      }
      return { stdout: 'ok\n', stderr: '', exitCode: 0, signal: null };
    });

    const ws = new ExecutorWorkspace({ workingDir: '/workspace', remotePosix: true });
    const executor = new McprRemoteExecutor({ remoteHostId: 'psb:session-cwd', workspace: ws, exec });

    await executor.callTool('Bash', { command: 'cd /tmp' });
    expect(executor.getCwd()).toBe('/tmp');
    await executor.callTool('Bash', { command: 'pwd' });
    await executor.callTool('Bash', { command: 'sleep 30', run_in_background: true });
    await executor.handle('exec.run', { command: 'pwd', cwd: '/tmp' });

    const grepTruncated = await executor.handle('pi.grep', { params: { pattern: 'hit' } }) as { details?: { truncated?: boolean } };
    expect(grepTruncated.details?.truncated).toBe(true);

    expect(observedRequests.every((req) => req.cwd === '/workspace')).toBe(true);
    expect(observedRequests.some((req) => req.env?.CINDY_CWD === '/tmp' && (req.args?.[1] ?? '').includes('cd -- "$CINDY_CWD" || exit 1'))).toBe(true);

    const occupied = Array.from({ length: 4 }, (_, i) => executor.handle('fs.stat', { path: `/workspace/hang-${i}` }));
    await vi.waitFor(() => expect(blockSlots).toHaveLength(4));
    const queued = executor.handle('fs.stat', { path: '/workspace/queued' });

    await executor.close();
    await expect(queued).rejects.toMatchObject({ code: 'CLOSED' });
    for (const release of blockSlots) release();
    await Promise.allSettled(occupied);
  });
});
