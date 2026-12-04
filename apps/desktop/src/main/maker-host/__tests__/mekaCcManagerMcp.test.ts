import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManagerServer, METHODS, RpcClient, type QueryStartParams } from '@cindy/maker-cc-manager';
import type { RemoteHost } from '@cindy/maker-remote-ssh';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, expect, it, vi } from 'vitest';

import { SessionRegistry } from '../../../../../../packages/maker-cc-manager/src/session-registry.js';
import { wireSdkHandlers } from '../../../../../../packages/maker-cc-manager/src/sdk-handlers.js';
import { openCcManagerSession, type CcManagerByteStream } from '../cc-manager-client.js';

// Integration tier. The production Desktop open/reattach client and daemon
// exchange real RPCs over a loopback socket. A fake SDK records MCP config and
// makes the running turn observable. Core-only tests cannot see orphan shims,
// live SDK updates, or legacy hello/attach behavior.
vi.mock('../../messagePersistBroadcaster.desktop.js', () => ({ drainPersistQueue: async () => {} }));

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const mekaId = 'meka-task';
const mekaParams: QueryStartParams = {
  sessionId: mekaId, cwd: '/repo', model: 'fake', env: {},
};

function mekaSubmitProxy() {
  const instance = new McpServer({ name: 'meka_submit', version: '1.0.0' });
  instance.registerTool('meka_submit_status', {}, () => ({ content: [{ type: 'text', text: 'ready' }] }));
  return { meka_submit: { instance } };
}

async function mekaManager(legacy = false) {
  const name = 'meka-cc-' + randomUUID();
  const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name + '.sock');
  const mcpChanges: Array<Record<string, unknown>> = [];
  const accepted: unknown[] = [];
  const active = Promise.withResolvers<void>();
  const result = Promise.withResolvers<void>();
  const mekaSecondActive = Promise.withResolvers<void>();
  const mekaSecondResult = Promise.withResolvers<void>();
  const mekaActiveAtMcpUpdate: unknown[] = [];
  let mekaActiveInput: unknown;
  const registry = new SessionRegistry({
    sdkQueryFactory(options) {
      mcpChanges.push(options.mcpServers ?? {});
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'system', subtype: 'init', session_id: 'native-id' };
          for await (const message of options.inputStream) {
            accepted.push(message);
            mekaActiveInput = message;
            if (message === 'busy') {
              active.resolve();
              await result.promise;
            }
            if (message === 'second') {
              mekaSecondActive.resolve();
              await mekaSecondResult.promise;
            }
            mekaActiveInput = undefined;
            yield { type: 'result' };
          }
        },
        interrupt: vi.fn(async () => { result.resolve(); }),
        setModel: vi.fn(), setPermissionMode: vi.fn(), applyFlagSettings: vi.fn(),
        async setMcpServers(servers) {
          mekaActiveAtMcpUpdate.push(mekaActiveInput);
          mcpChanges.push(servers);
          return { errors: {} };
        },
      };
    },
  });
  const server = new ManagerServer({ socketPath });
  const handlers = wireSdkHandlers(server, registry, { daemonSocketPath: socketPath });
  server.onClientClose(handlers.onClientDisconnected);
  if (legacy) {
    server.setHandler(METHODS.PROTOCOL_HELLO, async (params, ctx) => {
      const { bundleVersion, protocolVersion } = params as { bundleVersion: string; protocolVersion: number };
      if (bundleVersion !== '0.0.12') {
        throw Object.assign(new Error(`client bundle ${bundleVersion} does not match server bundle 0.0.12`), {
          code: 'INVALID_BUNDLE_VERSION',
        });
      }
      ctx.initialized = true;
      ctx.protocolVersion = protocolVersion;
      return { bundleVersion, protocolVersion };
    });
    // The old handler ignores additional attach fields.
    server.setHandler(METHODS.SESSION_ATTACH, async () => ({
      sessionId: mekaId, alive: true, replayLossy: false, currentSeq: registry.get(mekaId).lastSeq,
    }));
  }
  await server.start();
  cleanup.push(async () => {
    result.resolve();
    mekaSecondResult.resolve();
    await registry.close(mekaId);
    await server.stop();
  });

  async function socket() {
    const stream = connect(socketPath);
    await new Promise<void>((resolve, reject) => {
      stream.once('connect', resolve);
      stream.once('error', reject);
    });
    cleanup.push(async () => { stream.destroy(); });
    return stream;
  }
  async function openStream(): Promise<CcManagerByteStream> {
    const stream = await socket();
    return {
      write: data => { stream.write(data); },
      end(data) {
        if (data === undefined) stream.end();
        else stream.end(data);
      },
      kill: () => { stream.destroy(); },
      onStdoutBytes(cb) { stream.on('data', cb); return () => { stream.off('data', cb); }; },
      onClose(cb) {
        const close = () => cb({ code: null, signal: null });
        stream.on('close', close);
        return () => { stream.off('close', close); };
      },
      onError(cb) { stream.on('error', cb); return () => { stream.off('error', cb); }; },
    };
  }
  async function callShim() {
    const client = new RpcClient(await socket());
    try {
      await client.hello();
      return await client.request(METHODS.MCP_TUNNEL_CALL, {
        sessionId: mekaId, server: 'meka_submit', operation: 'callTool', name: 'meka_submit_status',
      });
    } finally {
      client.dispose();
    }
  }
  return { openStream, callShim, registry, mcpChanges, accepted, active, result,
    mekaSecondActive, mekaSecondResult, mekaActiveAtMcpUpdate };
}

it.each(['psb:remote', 'mcpr:worker', 'ssh'])('only mounts a shim with a working Desktop reverse proxy (%s)', async transport => {
  const daemon = await mekaManager();
  const host = transport === 'ssh' ? {
    id: transport, exec: async () => ({ stdout: 'RUNNING' }), execStream: daemon.openStream,
  } as unknown as RemoteHost : undefined;
  const session = await openCcManagerSession({
    ...(host ? { host, claudeBinaryPath: '/bin/claude' } : { stream: await daemon.openStream() }),
    transportId: transport, sessionId: mekaId,
    startParams: { ...mekaParams, tunneledMcpServers: ['meka_submit', 'not_connected'] },
    inProcessMcpServers: mekaSubmitProxy(),
  });
  cleanup.push(session.dispose);
  if (host) {
    expect(daemon.mcpChanges).toEqual([{}]);
  } else {
    expect(Object.keys(daemon.mcpChanges[0])).toEqual(['meka_submit']);
    expect(await daemon.callShim()).toMatchObject({ content: [{ text: 'ready' }] });
  }
});

it.each(['idle', 'busy', 'legacy'])('reconnects a live PSB query and reconciles when safe (%s)', async mode => {
  const daemon = await mekaManager(mode === 'legacy');
  const first = await openCcManagerSession({
    stream: await daemon.openStream(), transportId: 'psb:remote', sessionId: mekaId,
    startParams: { ...mekaParams, mcpServers: { existing: { type: 'stdio', command: 'existing-command' } } },
  });
  const original = daemon.registry.get(mekaId);
  if (mode === 'busy') {
    await first.remoteQuery.send('busy');
    await daemon.active.promise;
  }
  await first.detach();
  const next = await openCcManagerSession({
    stream: await daemon.openStream(), transportId: 'psb:remote', sessionId: mekaId,
    startParams: mekaParams, inProcessMcpServers: mekaSubmitProxy(),
  });
  cleanup.push(next.dispose);
  expect(daemon.registry.get(mekaId)).toBe(original);
  if (mode === 'busy') {
    // 复现上一轮的 result 到达后，已入队的下一轮正在运行的窗口。
    const mekaEvents = next.remoteQuery[Symbol.asyncIterator]();
    expect(daemon.mcpChanges).toHaveLength(1);
    await next.remoteQuery.send('second');
    daemon.result.resolve();
    expect(await mekaEvents.next()).toMatchObject({ value: { type: 'result' } });
    await daemon.mekaSecondActive.promise;
    await next.remoteQuery.send('third');
    expect(daemon.mekaActiveAtMcpUpdate).toEqual([]);
    daemon.mekaSecondResult.resolve();
    expect(await mekaEvents.next()).toMatchObject({ value: { type: 'result' } });
    expect(await mekaEvents.next()).toMatchObject({ value: { type: 'result' } });
    expect(daemon.mcpChanges).toHaveLength(1);
  }
  await next.remoteQuery.send('next');
  await vi.waitFor(() => expect(daemon.accepted).toEqual(mode === 'busy' ? ['busy', 'second', 'third', 'next'] : ['next']));
  if (mode === 'legacy') {
    expect(daemon.mcpChanges).toHaveLength(1);
  } else {
    expect(daemon.mcpChanges).toHaveLength(2);
    expect(daemon.mekaActiveAtMcpUpdate).toEqual([undefined]);
    expect(Object.keys(daemon.mcpChanges[1])).toEqual(['existing', 'meka_submit']);
    expect(await daemon.callShim()).toMatchObject({ content: [{ text: 'ready' }] });
  }
});
