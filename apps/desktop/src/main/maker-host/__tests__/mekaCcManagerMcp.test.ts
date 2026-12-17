import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManagerServer, METHODS, MCP_HTTP_PROXY_OPEN, MCP_HTTP_PROXY_REQUEST, RpcClient, type McpHttpEndpoint, type McpHttpRequest, type QueryStartParams } from '@cindy/maker-cc-manager';
import type { RemoteHost } from '@cindy/maker-remote-ssh';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, expect, it, vi } from 'vitest';

import { SessionRegistry } from '../../../../../../packages/maker-cc-manager/src/session-registry.js';
import { wireSdkHandlers } from '../../../../../../packages/maker-cc-manager/src/sdk-handlers.js';
import { openCcManagerSession, type CcManagerByteStream } from '../cc-manager-client.js';

vi.mock('../../messagePersistBroadcaster.desktop.js', () => ({ drainPersistQueue: async () => {} }));

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const mekaId = 'meka-task';
const mekaParams: QueryStartParams = {
  sessionId: mekaId, cwd: '/repo', model: 'fake', env: {},
};

function testProxy() {
  const instance = new McpServer({ name: 'test_proxy', version: '1.0.0' });
  instance.registerTool('read_status', {}, () => ({ content: [{ type: 'text', text: 'ready' }] }));
  return { test_proxy: { instance } };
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
        sessionId: mekaId, server: 'test_proxy', operation: 'callTool', name: 'read_status',
      });
    } finally {
      client.dispose();
    }
  }
  return { socket, openStream, callShim, registry, mcpChanges, accepted, active, result,
    mekaSecondActive, mekaSecondResult, mekaActiveAtMcpUpdate };
}

it.each(['psb:remote', 'mcpr:worker', 'ssh'])('only mounts an authenticated Desktop reverse proxy for the tunnel (%s)', async transport => {
  const daemon = await mekaManager();
  const host = transport === 'ssh' ? {
    id: transport, exec: async () => ({ stdout: 'RUNNING' }), execStream: daemon.openStream,
  } as unknown as RemoteHost : undefined;
  const session = await openCcManagerSession({
    ...(host ? { host, claudeBinaryPath: '/bin/claude' } : { stream: await daemon.openStream() }),
    transportId: transport, sessionId: mekaId,
    startParams: { ...mekaParams, tunneledMcpServers: ['test_proxy', 'not_connected'] },
    inProcessMcpServers: testProxy(),
  });
  cleanup.push(session.dispose);
  if (host) {
    expect(daemon.mcpChanges).toEqual([{}]);
  } else {
    expect(Object.keys(daemon.mcpChanges[0])).toEqual(['test_proxy']);
    const cfg = daemon.mcpChanges[0].test_proxy as { type: string; url: string; headers: Record<string, string> };
    expect(cfg).toMatchObject({ type: 'http', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/test_proxy$/u) });
    expect((await fetch(cfg.url, { method: 'POST' })).status).toBe(403);
    const callTool = await fetch(cfg.url, {
      method: 'POST', headers: { ...cfg.headers, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id: 1, params: { name: 'read_status' } }),
    });
    expect(await callTool.json()).toMatchObject({ result: { content: [{ text: 'ready' }] } });
    expect(await daemon.callShim()).toMatchObject({ content: [{ text: 'ready' }] });
  }
});

it('relays bounded loopback MCP requests only to the owning control connection and revokes on close', async () => {
  const daemon = await mekaManager();
  const socket = await daemon.socket();
  const peer = await daemon.socket();
  const client = new RpcClient(socket);
  await client.hello();
  const finish = Promise.withResolvers<void>();
  const relay = vi.fn(async (params: McpHttpRequest) => {
    await finish.promise;
    return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: params.name }) };
  });
  client.setRequestHandler(MCP_HTTP_PROXY_REQUEST, (params) => relay(params as McpHttpRequest));
  const endpoint = await client.request<McpHttpEndpoint>(MCP_HTTP_PROXY_OPEN, {});
  const url = endpoint.origin + '/mcp/meka_submit?instance=route-1';
  const headers = { authorization: 'Bearer ' + endpoint.token, 'mcp-session-id': 'mock-id' };
  expect((await fetch(url, { method: 'POST', headers: { ...headers, origin: 'https://invalid.test' } })).status).toBe(403);
  const pending = fetch(url, { method: 'POST', headers, body: '{}' });
  await vi.waitFor(() => expect(relay).toHaveBeenCalledOnce());
  peer.write(JSON.stringify({ type: 'response', id: -1, result: { status: 200, headers: {}, body: 'wrong connection' } }) + '\n');
  await new Promise<void>((resolve) => setImmediate(resolve));
  finish.resolve();
  const response = await pending;
  expect(await response.json()).toEqual({ name: 'meka_submit' });
  expect(relay).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: 'meka_submit', instance: 'route-1', method: 'POST', body: '{}',
    headers: expect.not.objectContaining({ authorization: expect.anything() }),
  }));
  client.dispose();
  socket.destroy();
  await vi.waitFor(async () => {
    await expect(fetch(url, { method: 'POST', headers })).rejects.toThrow();
  });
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
    startParams: mekaParams, inProcessMcpServers: testProxy(),
  });
  cleanup.push(next.dispose);
  expect(daemon.registry.get(mekaId)).toBe(original);
  if (mode === 'busy') {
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
    expect(Object.keys(daemon.mcpChanges[1])).toEqual(['existing', 'test_proxy']);
    expect(await daemon.callShim()).toMatchObject({ content: [{ text: 'ready' }] });
  }
});
