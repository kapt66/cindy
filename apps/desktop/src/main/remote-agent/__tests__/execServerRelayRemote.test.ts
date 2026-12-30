import { EventEmitter } from 'node:events';
import os from 'node:os';

import type { RemoteAgentPushFrame } from '@cindy/device-link';
import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';
import { describe, expect, it, vi } from 'vitest';

import {
  adaptExecStreamHandleToTransport,
  EXEC_SERVER_WS_PATH,
  execServerActions,
  ExecServerRelay,
  mapExecServerParams,
  mapExecServerResult,
  type ExecServerProcessTransport,
} from '../controller/execServerRelay.js';
import { startRemoteAgentSession } from '../controller/startRemote.js';
import { ExecutorGate } from '../executor/gate.js';
import { ExecutorWorkspace } from '../executor/workspace.js';

function createFakeExecStreamHandle() {
  const events = new EventEmitter();
  const writes: Array<string | Buffer> = [];
  let stdoutTextSubscribed = false;
  let killed = false;
  let ended = false;

  const handle: ExecStreamHandle = {
    write(data) {
      writes.push(data);
      return true;
    },
    end() {
      ended = true;
    },
    kill() {
      killed = true;
    },
    onStdoutBytes(callback) {
      events.on('stdout-bytes', callback);
      return () => events.off('stdout-bytes', callback);
    },
    onStdout(callback) {
      stdoutTextSubscribed = true;
      events.on('stdout-text', callback);
      return () => events.off('stdout-text', callback);
    },
    onStderr(callback) {
      events.on('stderr', callback);
      return () => events.off('stderr', callback);
    },
    onDrain(callback) {
      events.on('drain', callback);
      return () => events.off('drain', callback);
    },
    onClose(callback) {
      events.on('close', callback);
      return () => events.off('close', callback);
    },
    onError(callback) {
      events.on('error', callback);
      return () => events.off('error', callback);
    },
  };

  return {
    handle,
    writes,
    emitBytes: (buf: Buffer) => events.emit('stdout-bytes', buf),
    emitError: (err: Error) => events.emit('error', err),
    emitClose: (code: number | null = 0, signal: string | null = null) => events.emit('close', { code, signal }),
    wasStdoutTextSubscribed: () => stdoutTextSubscribed,
    isKilled: () => killed,
    isEnded: () => ended,
  };
}

describe('ExecServerRelay remote transport and remotePosix parity', () => {
  it('uses binary Buffer writes and onStdoutBytes + StringDecoder for split multi-byte UTF-8 frames', async () => {
    const fakeStream = createFakeExecStreamHandle();
    const pushed: RemoteAgentPushFrame[] = [];
    const workspace = new ExecutorWorkspace({ workingDir: '/home/dev/repo', remotePosix: true });
    workspace.setVirtualRoot('/shadow');
    workspace.setAliases([{ from: '/shadow/repo', to: '/home/dev/repo' }]);

    let resolveOpen!: (transport: ExecServerProcessTransport) => void;
    const openTransport = vi.fn(
      () => new Promise<ExecServerProcessTransport>((resolve) => { resolveOpen = resolve; }),
    );
    const relay = new ExecServerRelay({
      openTransport,
      cwd: workspace.workingDir,
      workspace,
      authorize: () => ({ ok: true }),
      push: async (frames) => { pushed.push(...frames); },
    });

    relay.handle({ t: 'ws', connId: 'c1', kind: 'open', path: EXEC_SERVER_WS_PATH });
    expect(relay.busy()).toBe(true);

    relay.handle({
      t: 'ws',
      connId: 'c1',
      kind: 'message',
      data: JSON.stringify({ id: 1, method: 'fs/readFile', params: { path: 'file:///shadow/repo/hello.txt' } }),
    });

    resolveOpen(adaptExecStreamHandleToTransport(fakeStream.handle));
    await vi.waitFor(() => expect(fakeStream.writes).toHaveLength(1));

    expect(fakeStream.wasStdoutTextSubscribed()).toBe(false);
    expect(Buffer.isBuffer(fakeStream.writes[0])).toBe(true);
    const sent = JSON.parse((fakeStream.writes[0] as Buffer).toString('utf8'));
    expect(sent.params.path).toBe('file:///home/dev/repo/hello.txt');

    const responseLine = `${JSON.stringify({ id: 1, result: { text: '你好世界', path: 'file:///home/dev/repo/hello.txt' } })}\n`;
    const fullBytes = Buffer.from(responseLine, 'utf8');
    const chineseOffset = fullBytes.indexOf(Buffer.from('你', 'utf8'));
    fakeStream.emitBytes(fullBytes.subarray(0, chineseOffset + 1));
    fakeStream.emitBytes(fullBytes.subarray(chineseOffset + 1, chineseOffset + 4));
    fakeStream.emitBytes(fullBytes.subarray(chineseOffset + 4));

    await vi.waitFor(() => expect(pushed.some((frame) => frame.kind === 'message')).toBe(true));
    const msgFrame = pushed.find((frame) => frame.kind === 'message');
    const decoded = JSON.parse(msgFrame?.data ?? '{}');
    expect(decoded.result.text).toBe('你好世界');
    expect(decoded.result.path).toBe('file:///shadow/repo/hello.txt');

    relay.close();
    expect(fakeStream.isKilled()).toBe(true);
  });

  it('kills late-resolved transport when closed during opening and notifies remote on open rejection', async () => {
    const fakeStream = createFakeExecStreamHandle();
    const pushed: RemoteAgentPushFrame[] = [];
    const transportErrors: Error[] = [];
    const workspace = new ExecutorWorkspace({ workingDir: '/home/dev/repo', remotePosix: true });

    let capturedSignal: AbortSignal | undefined;
    let resolveOpen!: (transport: ExecServerProcessTransport) => void;
    const relay = new ExecServerRelay({
      openTransport: (signal) => {
        capturedSignal = signal;
        return new Promise<ExecServerProcessTransport>((resolve) => { resolveOpen = resolve; });
      },
      onTransportError: (err) => transportErrors.push(err),
      cwd: workspace.workingDir,
      workspace,
      authorize: () => ({ ok: true }),
      push: async (frames) => { pushed.push(...frames); },
    });

    relay.handle({ t: 'ws', connId: 'late', kind: 'open', path: EXEC_SERVER_WS_PATH });
    expect(relay.busy()).toBe(true);
    relay.handle({ t: 'ws', connId: 'late', kind: 'close' });
    expect(capturedSignal?.aborted).toBe(true);

    resolveOpen(adaptExecStreamHandleToTransport(fakeStream.handle));
    await vi.waitFor(() => expect(fakeStream.isKilled()).toBe(true));

    const failingRelay = new ExecServerRelay({
      openTransport: async () => { throw new Error('[PSB_TUNNEL_MODE_UNSUPPORTED] old server'); },
      onTransportError: (err) => transportErrors.push(err),
      cwd: workspace.workingDir,
      workspace,
      authorize: () => ({ ok: true }),
      push: async (frames) => { pushed.push(...frames); },
    });

    failingRelay.handle({ t: 'ws', connId: 'fail-1', kind: 'open', path: EXEC_SERVER_WS_PATH });
    await vi.waitFor(() => expect(pushed).toContainEqual({ connId: 'fail-1', kind: 'close' }));
    expect(transportErrors.some((err) => err.message.includes('PSB_TUNNEL_MODE_UNSUPPORTED'))).toBe(true);
  });

  it('serializes queued opening messages behind confirm and enforces remotePosix mapping without leaking host home', async () => {
    const workspace = new ExecutorWorkspace({ workingDir: '/home/dev/repo', remotePosix: true });
    workspace.setVirtualRoot('/shadow');
    workspace.setAliases([{ from: '/shadow/repo', to: '/home/dev/repo' }]);

    const mapped = mapExecServerParams(
      {
        cwd: 'file:///shadow/repo/sub',
        argv: ['bash', '-c', 'cat /shadow/repo/a.txt'],
        sandbox: {
          userHomeDir: 'file:///Users/agent-home',
          workspaceRoots: ['file:///shadow/repo'],
          windowsSandboxLevel: 'disabled',
          permissions: {
            type: 'managed',
            file_system: {
              entries: [
                { access: 'deny', path: { type: 'path', path: 'file:///etc/shadow' } },
              ],
            },
          },
        },
      },
      workspace,
      'process/start',
    ) as Record<string, unknown>;

    expect(mapped.cwd).toBe('file:///home/dev/repo/sub');
    expect(mapped.argv).toEqual(['bash', '-c', 'cat /home/dev/repo/a.txt']);
    const sandbox = mapped.sandbox as Record<string, unknown>;
    expect(sandbox.userHomeDir).toBeUndefined();
    expect(JSON.stringify(sandbox)).not.toContain(os.homedir());
    expect(sandbox.windowsSandboxLevel).toBe('disabled');
    expect(sandbox.workspaceRoots).toEqual(['file:///home/dev/repo']);

    const actions = execServerActions(
      'process/start',
      { cwd: 'file:///home/dev/repo/sub', argv: ['bash', '-c', 'rm -rf /'] },
      '/home/dev/repo',
      true,
    );
    expect(actions).toEqual([{ kind: 'exec', command: 'rm -rf /', cwd: '/home/dev/repo/sub' }]);

    const gate = new ExecutorGate(workspace, 'normal', Date.now, { confirmCredentials: true });
    expect(gate.catastrophicDeleteTarget(actions[0]!)).not.toBeNull();
    expect(gate.needsCredentialConsent({ kind: 'read', path: '/home/dev/repo/.env' })).toBe(true);

    const projected = await mapExecServerResult(
      {
        id: 2,
        result: {
          path: 'file:///home/dev/repo/sub/out.ts',
          environmentInfo: {
            platformOs: 'linux',
            userHomeDir: 'file:///home/dev',
            tempDir: 'file:///tmp',
          },
        },
      },
      workspace,
    ) as { result: { path: string } };
    expect(projected.result.path).toBe('file:///shadow/repo/sub/out.ts');
  });

  it('strictly preserves FIFO order for queued opening messages behind confirm and closes on 1 MiB overflow', async () => {
    const fakeStream = createFakeExecStreamHandle();
    const pushed: RemoteAgentPushFrame[] = [];
    const workspace = new ExecutorWorkspace({ workingDir: '/home/dev/repo', remotePosix: true });
    let resolveOpen!: (transport: ExecServerProcessTransport) => void;
    let resolveConfirm!: (value: boolean) => void;
    let writeApproved = false;
    const relay = new ExecServerRelay({
      openTransport: () => new Promise<ExecServerProcessTransport>((resolve) => { resolveOpen = resolve; }),
      cwd: workspace.workingDir,
      workspace,
      authorize: (action) => (action.kind === 'write' && !writeApproved ? { ok: false, reason: 'confirm' } : { ok: true }),
      confirm: () => new Promise<boolean>((resolve) => {
        resolveConfirm = (allowed) => {
          writeApproved = allowed;
          resolve(allowed);
        };
      }),
      push: async (frames) => { pushed.push(...frames); },
    });

    relay.handle({ t: 'ws', connId: 'fifo', kind: 'open', path: EXEC_SERVER_WS_PATH });
    relay.handle({
      t: 'ws',
      connId: 'fifo',
      kind: 'message',
      data: JSON.stringify({ id: 1, method: 'fs/writeFile', params: { path: '/home/dev/repo/a.txt', dataB64: 'YQ==' } }),
    });
    relay.handle({
      t: 'ws',
      connId: 'fifo',
      kind: 'message',
      data: JSON.stringify({ id: 2, method: 'fs/readFile', params: { path: '/home/dev/repo/a.txt' } }),
    });

    resolveOpen(adaptExecStreamHandleToTransport(fakeStream.handle));
    await vi.waitFor(() => expect(resolveConfirm).toBeTypeOf('function'));
    expect(fakeStream.writes).toHaveLength(0);

    resolveConfirm(true);
    await vi.waitFor(() => expect(fakeStream.writes).toHaveLength(2));
    const first = JSON.parse((fakeStream.writes[0] as Buffer).toString('utf8'));
    const second = JSON.parse((fakeStream.writes[1] as Buffer).toString('utf8'));
    expect(first.id).toBe(1);
    expect(second.id).toBe(2);

    const overflowRelay = new ExecServerRelay({
      openTransport: () => new Promise<ExecServerProcessTransport>(() => {}),
      cwd: workspace.workingDir,
      workspace,
      authorize: () => ({ ok: true }),
      push: async (frames) => { pushed.push(...frames); },
    });
    overflowRelay.handle({ t: 'ws', connId: 'big', kind: 'open', path: EXEC_SERVER_WS_PATH });
    overflowRelay.handle({
      t: 'ws',
      connId: 'big',
      kind: 'message',
      data: 'x'.repeat(1024 * 1024 + 64),
    });
    await vi.waitFor(() => expect(pushed).toContainEqual({ connId: 'big', kind: 'close' }));
    relay.close();
    overflowRelay.close();
  });

  it('surfaces remote codex-exec-server onTransportError into the session event stream in startRemoteAgentSession', async () => {
    let runId = '';
    let pollStep = 0;
    let cursor = 0;
    let nextId = 0;
    const pushedFrames: unknown[] = [];
    const finishPolling = Promise.withResolvers<void>();
    const invoke = vi.fn(async (args: unknown[]) => {
      const req = args[0] as { op: string; runId?: string; frames?: unknown[] };
      if (req.op === 'caps') {
        return {
          version: 1,
          agents: [{ kind: 'codex', available: true }],
          maxRuns: 8,
          uploadChunkBytes: 65536,
          maxPayloadBytes: 1024 * 1024,
          virtualWorkspace: true,
        };
      }
      if (req.op === 'open') {
        runId = req.runId ?? '';
        return { ok: true };
      }
      if (req.op === 'push') {
        pushedFrames.push(...(req.frames ?? []));
        return { ok: true };
      }
      if (req.op === 'close') {
        return { ok: true };
      }
      if (req.op === 'poll') {
        pollStep += 1;
        if (pollStep === 1) {
          const startedLine = `${JSON.stringify({
            t: 'started',
            handle: {
              id: 'codex-thread-1',
              model: 'gpt-5.4',
              state: { id: 'codex-thread-1' },
              methods: ['send', 'abort'],
              shadowDir: '/shadow',
              virtualWorkspace: true,
              mirrorRoot: '/shadow',
            },
          })}\n`;
          const buf = Buffer.from(startedLine, 'utf8');
          cursor += buf.length;
          return { runs: [{ runId, cursor, data: buf.toString('base64') }] };
        }
        if (pollStep === 2) {
          const wsLine = `${JSON.stringify({
            t: 'ws',
            connId: '22222222-2222-4222-8222-222222222222',
            kind: 'open',
            path: EXEC_SERVER_WS_PATH,
          })}\n`;
          const buf = Buffer.from(wsLine, 'utf8');
          cursor += buf.length;
          return { runs: [{ runId, cursor, data: buf.toString('base64') }] };
        }
        await finishPolling.promise;
        return { runs: [{ runId, cursor, done: true }] };
      }
      return {};
    });

    const handle = await startRemoteAgentSession(
      'codex',
      {
        sessionId: 'sess-exec-err-1',
        workingDir: '/home/dev/repo',
        remoteHostId: 'psb:sess-old',
        providerId: 'openai',
        model: 'gpt-5.4',
      } as never,
      {
        invoke,
        newId: () => `11111111-1111-4111-8111-${String(++nextId).padStart(12, '0')}`,
        rgPath: 'rg',
        remoteTunnelExec: vi.fn(async () => ({
          stdout: 'PWD:/home/dev/repo\nGIT:false\n',
          stderr: '',
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
        })),
        openRemoteTunnel: vi.fn(async () => {
          throw new Error('[PSB_TUNNEL_MODE_UNSUPPORTED] mode=codex-exec-server requires newer PSB');
        }),
        checkRemoteCodexExecServerSupport: vi.fn(async () => ({ supported: true as const })),
        prepareMcp: async () => ({ servers: new Map(), dispose: () => {} }),
        collectProjectFiles: async () => [],
        isGitRepo: async () => false,
      },
    );

    try {
      const nextEvent = handle.events()[Symbol.asyncIterator]().next();
      let outcome: { value: Awaited<typeof nextEvent> } | { error: unknown } | undefined;
      void nextEvent.then(
        (value) => { outcome = { value }; },
        (error: unknown) => { outcome = { error }; },
      );
      const settled = await vi.waitFor(() => {
        if (!outcome) throw new Error('Timed out waiting for the Codex transport error event');
        return outcome;
      }, { timeout: 3000 });
      if ('error' in settled) throw settled.error;
      const firstEvent = settled.value;
      expect(firstEvent.done).toBe(false);
      expect(firstEvent.value).toMatchObject({
        type: 'error',
        source: 'codex',
        data: {
          message: expect.stringContaining('[PSB_TUNNEL_MODE_UNSUPPORTED]'),
          isTerminal: false,
        },
      });
      await vi.waitFor(() => expect(pushedFrames).toContainEqual({
        connId: '22222222-2222-4222-8222-222222222222',
        kind: 'close',
      }));
    } finally {
      const close = handle.close();
      finishPolling.resolve();
      await close;
    }
  });
});
