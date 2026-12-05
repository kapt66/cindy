import { EventEmitter, getEventListeners } from 'node:events';
import {
  CC_MGR_BUNDLE_VERSION,
  CC_MGR_COMPATIBLE_FALLBACK_BUNDLE_VERSIONS,
  METHODS,
  PROTOCOL_VERSION,
  RpcClientError,
  type RpcErrorCode,
} from '@cindy/maker-cc-manager';
import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { openPsb, openMcpr } = vi.hoisted(() => ({ openPsb: vi.fn(), openMcpr: vi.fn() }));
vi.mock('../psb-agent-tunnel.js', () => ({ openPsbAgentTunnel: openPsb }));
vi.mock('../mcpr-tunnel.js', () => ({ openMcprTunnel: openMcpr }));
vi.mock('../auth-adapters.js', () => ({ readClaudeApiKey: () => 'test-gateway' }));
vi.mock('../codex-gateway-config.desktop.js', () => ({
  buildCodexGatewayBaseUrl: () => 'https://gateway.example',
  buildCodexProxySpawnArgs: () => [],
  CODEX_GATEWAY_ENV_KEY: 'XDT_CODEX_API_KEY',
}));
vi.mock('../../mcp-integrations/codexEnvironment.js', () => ({
  CODEX_MCP_TOKEN_ENV: 'LIZI_MCP_TOKEN',
  CODEX_MCP_TIMEOUT_SEC: 600,
  codexTomlString: JSON.stringify,
}));
vi.mock('../../meka-settings/ipc.js', () => ({ getMekaRouterService: vi.fn() }));
vi.mock('../../messagePersistBroadcaster.desktop.js', () => ({ drainPersistQueue: async () => {} }));

import { openCcManagerSession, RPC_REQUEST_TIMEOUT_MS } from '../cc-manager-client.js';
import { createMcprCodexTransport } from '../codex-remote-transport.js';
import {
  getCandidateCcMgrBundleVersions,
  getNegotiatedTunnelBundleVersion,
  negotiateCcMgrBundle,
  pickNextCompatibleCcMgrBundleVersion,
} from '../cc-mgr-bundle-negotiation.js';
import { probeRemoteClaudeCapability } from '../mcpr-claude-capability.js';
import {
  buildTunnelRemoteCodexBridgeHeader,
  ensureRemoteCodexCapability,
  releaseTunnelCodexControlChannel,
} from '../mcpr-codex-capability.js';
import { openRemoteTunnel } from '../remote-tunnel-dispatch.js';
import { classifyPsbClose, classifyPsbHandshakeStatus, openPsbTunnel, resetPsbTunnelReadyFrameProbeForTest } from '../../remote-workspace/psbTunnel.js';

// Unit boundary: real Desktop entrypoints and cc-mgr RPC codec, with only the remote
// transport faked. The Dec 5 PSB incident closes the first stream after Upgrade;
// existing URL and live-daemon attach tests do not exercise that phase.
const remote = 'psb:bundle-negotiation';
const mcprRemote = 'mcpr:bundle-negotiation';
const fallback = CC_MGR_COMPATIBLE_FALLBACK_BUNDLE_VERSIONS[0];
const mismatch = '[PSB_AT_VERSION_MISMATCH] requested bundle absent from manifest';
const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => logger,
};

afterEach(async () => {
  await releaseTunnelCodexControlChannel(remote);
  await releaseTunnelCodexControlChannel(mcprRemote);
  vi.resetAllMocks();
});

function rpcStream(version: string, options?: { rejectHello?: boolean; protocolVersion?: number }) {
  const events = new EventEmitter();
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  let closed = false;
  const close = (code: number, signal: string | null) => {
    if (closed) return;
    closed = true;
    events.emit('close', { code, signal });
  };
  const stream: ExecStreamHandle = {
    write(data) {
      const { method, params, id } = JSON.parse(data.toString());
      requests.push({ method, params });
      queueMicrotask(() => {
        if (closed) return;
        if (options?.rejectHello && method === METHODS.PROTOCOL_HELLO && params.bundleVersion !== version) {
          events.emit('stdout', Buffer.from(JSON.stringify({
            type: 'response', id,
            error: { code: 'INVALID_BUNDLE_VERSION', message: `client bundle ${params.bundleVersion} does not match server bundle ${version}` },
          }) + '\n'));
          return;
        }
        let result: unknown;
        switch (method) {
          case METHODS.PROTOCOL_HELLO:
            result = { bundleVersion: version, protocolVersion: options?.protocolVersion ?? params.protocolVersion,
              capabilityMcpUrl: 'http://127.0.0.1:1234/mcp', capabilityMcpToken: 'test-capability' };
            break;
          case METHODS.SESSION_LIST: result = { sessions: [] }; break;
          case METHODS.BUNDLE_ENSURE: result = { pluginPath: '/remote/capabilities/fixture' }; break;
          default: result = { ok: true, sessionId: 'local-task' };
        }
        events.emit('stdout', Buffer.from(JSON.stringify({ type: 'response', id, result }) + '\n'));
      });
      return true;
    },
    kill: vi.fn(() => close(1000, null)),
    end: vi.fn(() => close(1000, null)),
    onClose(cb) { events.on('close', cb); return () => { events.off('close', cb); }; },
    onStdoutBytes(cb) { events.on('stdout', cb); return () => { events.off('stdout', cb); }; },
    onError: () => () => {},
    onStdout: () => () => {},
    onStderr: () => () => {},
    onDrain: () => () => {},
  };
  return { stream, requests, close };
}

function psbRejectedStream(reason: string, code = 1011) {
  const peer = rpcStream(CC_MGR_BUNDLE_VERSION);
  peer.stream.write = () => {
    queueMicrotask(() => peer.close(code, reason));
    return true;
  };
  return peer;
}

const buildCodex = (remoteHostId = remote, signal?: AbortSignal) => buildTunnelRemoteCodexBridgeHeader({
  remoteHostId,
  openControlStream: (bundleVersion, openerSignal) =>
    openRemoteTunnel(remoteHostId, 'cc-mgr', { bundleVersion, signal: openerSignal }),
  signal,
});

describe('cc-mgr bundle negotiation', () => {
  it('changes the requested bundle only for a known mismatch and never repeats an attempted version', () => {
    const [current, legacy] = getCandidateCcMgrBundleVersions();
    const tried = new Set([current!]);
    const rpcError = (server: string, code: RpcErrorCode = 'INVALID_BUNDLE_VERSION') =>
      new RpcClientError({ code, message: `client bundle ${current} does not match server bundle ${server}` });
    expect(pickNextCompatibleCcMgrBundleVersion(rpcError(legacy!), null, tried))
      .toEqual({ nextVersion: legacy, retryOnSameStream: true });
    expect(pickNextCompatibleCcMgrBundleVersion(rpcError('0.0.11'), null, tried)).toBeNull();
    expect(pickNextCompatibleCcMgrBundleVersion(rpcError(legacy!, 'INVALID_PROTOCOL_VERSION'), null, tried)).toBeNull();
    tried.add(legacy!);
    expect(pickNextCompatibleCcMgrBundleVersion(new Error(mismatch), null, tried)).toBeNull();
  });

  it('reopens the refused Codex control tunnel and shares its version with the data tunnel until close', async () => {
    const refused = psbRejectedStream(mismatch);
    const control = rpcStream(fallback);
    const data = rpcStream(fallback);
    openPsb.mockResolvedValueOnce(refused.stream).mockResolvedValueOnce(control.stream).mockResolvedValueOnce(data.stream);

    await expect(buildCodex()).resolves.toMatchObject({
      header: { env: { LIZI_MCP_TOKEN: 'test-capability' } },
      bundleVersion: fallback,
    });
    expect(openPsb.mock.calls).toEqual([
      [remote, 'cc-mgr', { bundleVersion: CC_MGR_BUNDLE_VERSION, signal: expect.any(AbortSignal) }],
      [remote, 'cc-mgr', { bundleVersion: fallback, signal: expect.any(AbortSignal) }],
    ]);
    expect(refused.stream.kill).toHaveBeenCalled();
    expect(control.requests).toEqual([expect.objectContaining({
      method: METHODS.PROTOCOL_HELLO,
      params: expect.objectContaining({ bundleVersion: fallback }),
    })]);
    expect(getNegotiatedTunnelBundleVersion(remote)).toBe(fallback);
    await expect(openRemoteTunnel(remote, 'codex-appserver')).resolves.toBe(data.stream);
    expect(openPsb).toHaveBeenLastCalledWith(remote, 'codex-appserver', { bundleVersion: fallback });
    control.close(1000, null);
    expect(getNegotiatedTunnelBundleVersion(remote)).toBeUndefined();
  });

  // R4 unit: fallback bundles must confirm protocol v5, even though primary Codex uses v3.
  it('rejects a Codex fallback that reports only protocol v3', async () => {
    const refused = psbRejectedStream(mismatch);
    const control = rpcStream(fallback, { protocolVersion: 3 });
    openPsb.mockResolvedValueOnce(refused.stream).mockResolvedValueOnce(control.stream);

    await expect(buildCodex()).rejects.toThrow('[REMOTE_CC_MGR_INCOMPATIBLE_HELLO]');
    expect(control.requests[0]?.params).toMatchObject({ bundleVersion: fallback, protocolVersion: PROTOCOL_VERSION });
    expect(control.stream.kill).toHaveBeenCalled();
    expect(getNegotiatedTunnelBundleVersion(remote)).toBeUndefined();
  });

  it.each([
    `cc-manager bundle pin mismatch: expected ${fallback} got ${CC_MGR_BUNDLE_VERSION}`,
    `cc-manager bundle pin mismatch: expected ${fallback}/protocol 5, got ${CC_MGR_BUNDLE_VERSION}/protocol 5`,
  ])('reopens an MCPRouter 1011 with the exact compatible pin (%s)', async (reason) => {
    const refused = psbRejectedStream(reason);
    const control = rpcStream(fallback);
    openMcpr.mockResolvedValueOnce(refused.stream).mockResolvedValueOnce(control.stream);

    await expect(buildCodex(mcprRemote)).resolves.toMatchObject({ bundleVersion: fallback });
    expect(refused.stream.kill).toHaveBeenCalled();
    expect(openMcpr.mock.calls).toEqual([
      [mcprRemote, { mode: 'cc-mgr', bundleVersion: CC_MGR_BUNDLE_VERSION, signal: expect.any(AbortSignal) }],
      [mcprRemote, { mode: 'cc-mgr', bundleVersion: fallback, signal: expect.any(AbortSignal) }],
    ]);
  });

  it.each([429, 503])('does not retry HTTP %s with a quoted mismatch in the body', async (status) => {
    const error = classifyPsbHandshakeStatus(status);
    error.message += `: ${mismatch}`;
    openPsb.mockRejectedValueOnce(error);

    await expect(buildCodex()).rejects.toBe(error);
    expect(openPsb).toHaveBeenCalledOnce();
  });

  it('does not guess a fallback when a PSB 1011 names a different complete bundle', async () => {
    const refused = psbRejectedStream(`${mismatch}（manifest 当前 ccMgr=0.0.9，protocolVersion=5）`);
    openPsb.mockResolvedValueOnce(refused.stream);

    await expect(buildCodex()).rejects.toThrow('ccMgr=0.0.9');
    expect(openPsb).toHaveBeenCalledOnce();
    expect(refused.stream.kill).toHaveBeenCalled();
  });

  // R4 unit: a transport timeout can abandon one pending open, or leave it to another waiter.
  it.each([false, true])('expires a stalled fallback startup (another waiter: %s)', async (shared) => {
    vi.useFakeTimers();
    const refused = psbRejectedStream(mismatch);
    const fallbackOpened = Promise.withResolvers<void>();
    const fallbackStream = Promise.withResolvers<ExecStreamHandle>();
    const late = rpcStream(fallback);
    const fresh = rpcStream(CC_MGR_BUNDLE_VERSION);
    openPsb.mockResolvedValueOnce(refused.stream).mockImplementationOnce(() => {
      fallbackOpened.resolve();
      return fallbackStream.promise;
    }).mockResolvedValueOnce(fresh.stream);
    const openStream = vi.fn();
    const transport = createMcprCodexTransport({
      instanceId: remote,
      buildHeader: (_endpoint, signal) => buildCodex(remote, signal),
      handshakeTimeoutMs: 1000,
      logger,
      openStream,
    });
    try {
      const write = expect(transport.writeLine('{"id":1,"method":"initialize"}'))
        .rejects.toThrow('handshake timeout');
      await fallbackOpened.promise;
      const other = shared ? buildCodex() : undefined;
      await vi.advanceTimersByTimeAsync(1000);
      await write;
      expect(openStream).not.toHaveBeenCalled();

      fallbackStream.resolve(late.stream);
      await vi.advanceTimersByTimeAsync(0);
      if (shared) {
        await expect(other).resolves.toMatchObject({ bundleVersion: fallback });
        expect(late.stream.kill).not.toHaveBeenCalled();
        expect(openPsb).toHaveBeenCalledTimes(2);
      } else {
        expect(late.stream.kill).toHaveBeenCalledOnce();
        expect(late.requests).toEqual([]);
        expect(getNegotiatedTunnelBundleVersion(remote)).toBeUndefined();
        await expect(buildCodex()).resolves.toMatchObject({ bundleVersion: CC_MGR_BUNDLE_VERSION });
        expect(openPsb).toHaveBeenCalledTimes(3);
      }
    } finally {
      fallbackStream.resolve(late.stream);
      await transport.close();
      vi.useRealTimers();
    }
  });

  // Unit regression: shared Codex prewarm has no caller cancellation. A socket
  // that never finishes Upgrade must time out and release the shared opening.
  it('ends a stalled shared Codex prewarm at the open deadline and lets the next prewarm connect', async () => {
    const { openMcprTunnel } = await vi.importActual<typeof import('../mcpr-tunnel.js')>('../mcpr-tunnel.js');
    const constructed = Promise.withResolvers<void>();
    const terminate = vi.fn();
    class PendingSocket extends EventEmitter {
      readyState = 0;
      binaryType = '';
      send() {}
      close() {}
      terminate = terminate;
      constructor() {
        super();
        constructed.resolve();
      }
    }
    const fresh = rpcStream(CC_MGR_BUNDLE_VERSION);
    openMcpr.mockImplementationOnce((target, opts) => openMcprTunnel(target, {
      ...opts,
      WebSocketCtor: PendingSocket,
      getAuth: async () => ({ baseUrl: 'https://router.example', sessionToken: 'fixture' }),
    })).mockResolvedValueOnce(fresh.stream);
    const prewarm = () => ensureRemoteCodexCapability('bundle-negotiation', {
      revisionHash: 'fixture', files: [],
    });

    vi.useFakeTimers();
    try {
      const waiting = Promise.allSettled([prewarm(), prewarm()]);
      await constructed.promise;
      expect(openMcpr).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(RPC_REQUEST_TIMEOUT_MS - 1);
      expect(terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(terminate).toHaveBeenCalledOnce();
      const timedOut = { status: 'rejected', reason: expect.objectContaining({ name: 'TimeoutError' }) };
      expect(await waiting).toEqual([timedOut, timedOut]);

      await expect(prewarm()).resolves.toBe('/remote/capabilities/fixture');
      expect(openMcpr).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the latest bundle on the first attempt when the remote accepts it', async () => {
    const control = rpcStream(CC_MGR_BUNDLE_VERSION);
    openPsb.mockResolvedValueOnce(control.stream);
    await expect(buildCodex()).resolves.toHaveProperty('header.version', 1);
    expect(openPsb.mock.calls).toEqual([
      [remote, 'cc-mgr', { bundleVersion: CC_MGR_BUNDLE_VERSION, signal: expect.any(AbortSignal) }],
    ]);
    expect(getNegotiatedTunnelBundleVersion(remote)).toBe(CC_MGR_BUNDLE_VERSION);
    await releaseTunnelCodexControlChannel(remote);
    expect(getNegotiatedTunnelBundleVersion(remote)).toBeUndefined();
  });

  it.each(['[PSB_SESSION_STOPPED]', `[PSB_TUNNEL_AUTH] authentication rejected (401): ${mismatch}`])(
    'surfaces %s without a downgrade',
    async message => {
      openPsb.mockRejectedValueOnce(new Error(message));
      await expect(buildCodex()).rejects.toThrow(message);
      expect(openPsb).toHaveBeenCalledTimes(1);
      expect(getNegotiatedTunnelBundleVersion(remote)).toBeUndefined();
    },
  );

  it('opens a compatible Claude query after the PSB opener rejects before handing out a stream', async () => {
    const control = rpcStream(fallback);
    const openStream = vi.fn()
      .mockRejectedValueOnce(classifyPsbClose(1011, Buffer.from(`${mismatch} ccMgr=0.0.1…`)))
      .mockResolvedValueOnce(control.stream);
    const result = await openCcManagerSession({
      openStream, transportId: remote, sessionId: 'local-task',
      startParams: { sessionId: 'local-task', cwd: '.', model: 'fake', env: {} },
    });
    try {
      expect(openStream.mock.calls).toEqual([
        [CC_MGR_BUNDLE_VERSION, expect.any(AbortSignal)],
        [fallback, expect.any(AbortSignal)],
      ]);
      expect(control.requests.map(request => request.method)).toContain(METHODS.QUERY_START);
    } finally {
      await result.dispose();
    }
  });

  it('retries the Router Claude probe on the same live daemon and preserves its protocol and client identity', async () => {
    const control = rpcStream(fallback, { rejectHello: true });
    openMcpr.mockResolvedValueOnce(control.stream);
    await probeRemoteClaudeCapability('bundle-negotiation');
    expect(openMcpr).toHaveBeenCalledTimes(1);
    expect(control.requests.map(request => request.params)).toEqual(
      [CC_MGR_BUNDLE_VERSION, fallback].map(bundleVersion => ({
        bundleVersion, protocolVersion: 5, clientId: 'cindy-meka-remote-claude-probe',
      })),
    );
    expect(control.stream.kill).toHaveBeenCalled();
  });

  it.each([4, 6])('rejects protocol %s even when the retry finds the allowed bundle', async protocolVersion => {
    const control = rpcStream(fallback, { rejectHello: true, protocolVersion });
    openMcpr.mockResolvedValueOnce(control.stream);
    await expect(probeRemoteClaudeCapability('bundle-negotiation')).rejects.toThrow(
      '[REMOTE_CC_MGR_INCOMPATIBLE_HELLO]',
    );
    expect(openMcpr).toHaveBeenCalledTimes(1);
    expect(control.stream.kill).toHaveBeenCalled();
  });

  // Unit regression: rejecting the shared negotiation alone left the opener's
  // real Upgrade pending. Only the socket is faked, so both Promises must settle.
  it.each(['PSB Upgrade', 'PSB ready', 'MCPRouter Upgrade'])(
    'cancels the actual opener while waiting for %s',
    async stage => {
      const { openMcprTunnel } = await vi.importActual<typeof import('../mcpr-tunnel.js')>('../mcpr-tunnel.js');
      const controller = new AbortController();
      const constructed = Promise.withResolvers<void>();
      const terminate = vi.fn();
      class PendingSocket extends EventEmitter {
        readyState = 0;
        binaryType = '';
        send() {}
        close() {}
        terminate = terminate;
        constructor() {
          super();
          queueMicrotask(() => {
            if (stage === 'PSB ready') {
              this.readyState = 1;
              this.emit('open');
            }
            constructed.resolve();
          });
        }
      }
      resetPsbTunnelReadyFrameProbeForTest();
      let opening!: Promise<ExecStreamHandle>;
      const negotiation = negotiateCcMgrBundle({
        signal: controller.signal,
        timeoutMs: 1000,
        openStream(bundleVersion, signal) {
          opening = stage === 'MCPRouter Upgrade'
            ? openMcprTunnel(mcprRemote, {
                bundleVersion, signal, WebSocketCtor: PendingSocket,
                getAuth: async () => ({ baseUrl: 'https://router.example', sessionToken: 'fixture' }),
              })
            : openPsbTunnel(remote, {
                bundleVersion, signal, WebSocketCtor: PendingSocket,
                getToken: async () => ({ ok: true, token: 'fixture' }),
              });
          return opening;
        },
      });
      await constructed.promise;
      const reason = new Error('cancelled negotiation');
      const result = expect(negotiation).rejects.toBe(reason);
      controller.abort(reason);
      const terminationsOnAbort = terminate.mock.calls.length;
      await result;
      expect(terminationsOnAbort).toBe(1);
      await expect(opening).rejects.toBe(reason);
      expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
    },
  );
});
