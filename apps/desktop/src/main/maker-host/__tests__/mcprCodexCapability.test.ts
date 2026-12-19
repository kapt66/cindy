import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: vi.fn(() => process.cwd()),
    getPath: vi.fn(() => process.cwd()),
  },
}));

const hello = vi.fn(async (): Promise<{
  protocolVersion: number;
  bundleVersion: string;
  capabilityMcpUrl?: string;
  capabilityMcpToken?: string;
}> => ({
  protocolVersion: 3,
  bundleVersion: '0.0.7',
  capabilityMcpUrl: 'http://127.0.0.1:43210/mcp/lizi_capabilities',
  capabilityMcpToken: 'daemon-token',
}));
const bundleEnsure = vi.fn(async () => ({ pluginPath: '/remote/cache/revision' }));
const revisionRegister = vi.fn(async () => ({ registered: true as const }));
const threadRegister = vi.fn(async () => ({ registered: true as const }));
const threadUnregister = vi.fn(async () => ({ unregistered: true }));
const bundleRelease = vi.fn(async () => ({ released: true, removed: false }));
const rpcOptions: unknown[] = [];

vi.mock('@cindy/maker-cc-manager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@cindy/maker-cc-manager')>();
  return {
    ...actual,
    RpcClient: class {
      constructor(_stream: unknown, options: unknown) {
        rpcOptions.push(options);
      }
      hello = hello;
      dispose() {}
      bundleEnsure = bundleEnsure;
      capabilityRevisionRegister = revisionRegister;
      capabilityThreadRegister = threadRegister;
      capabilityThreadUnregister = threadUnregister;
      bundleRelease = bundleRelease;
    },
  };
});

const listInstances = vi.fn(async () => [
  {
    id: 'instance-1',
    instanceId: 'instance-1',
    agentType: 'codex',
    workingDir: '/workspace/project',
    supported: true,
    available: true,
  },
]);
vi.mock('../../meka-settings/ipc.js', () => ({
  getMekaRouterService: () => ({ listInstances }),
}));

const readKey = vi.fn((): string | null => 'gateway-key');
vi.mock('../auth-adapters.js', () => ({
  readClaudeApiKey: () => readKey(),
}));

vi.mock('../mcpr-tunnel.js', () => ({
  openMcprTunnel: vi.fn(async () => ({
    write: () => undefined,
    end: () => undefined,
    kill: () => undefined,
    onStdoutBytes: () => () => undefined,
    onClose: () => () => undefined,
    onError: () => () => undefined,
  })),
}));

import { CC_MGR_BUNDLE_VERSION } from '@cindy/maker-cc-manager';

import type { RemoteCodexRouteMaterial } from '../remote-codex-route.js';
import { buildCodexGatewayBaseUrl } from '../codex-gateway-config.desktop.js';

import {
  bindSessionRemoteCodex,
  buildRemoteCodexBridgeHeader,
  buildTunnelRemoteCodexBridgeHeader,
  ensureRemoteCodexCapability,
  probeRemoteCodexCapability,
  releaseAllTunnelCodexControlChannels,
  releaseSessionRemoteCodexCapability,
  releaseTunnelCodexControlChannel,
  resetMcprCodexCapabilityForTests,
  routeCodexThreadRegister,
  routeCodexThreadUnregister,
} from '../mcpr-codex-capability';

beforeEach(() => {
  resetMcprCodexCapabilityForTests();
  rpcOptions.length = 0;
  vi.clearAllMocks();
  readKey.mockReturnValue('gateway-key');
  hello.mockResolvedValue({
    protocolVersion: 3,
    bundleVersion: '0.0.7',
    capabilityMcpUrl: 'http://127.0.0.1:43210/mcp/lizi_capabilities',
    capabilityMcpToken: 'daemon-token',
  });
});

describe('MCPRouter Codex capability control', () => {
  it('mock 透传拿到的是真实 pin（否则两侧会一起变成 undefined 而自证）', () => {
    expect(CC_MGR_BUNDLE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('sends the capability protocol 3 requirement with the real pin, and builds a gateway-only spawn header', async () => {
    const { header } = await buildRemoteCodexBridgeHeader('instance-1');

    expect(rpcOptions).toContainEqual(
      expect.objectContaining({
        protocolVersion: 3,
        bundleVersion: CC_MGR_BUNDLE_VERSION,
        enforceBundleVersion: true,
      }),
    );
    expect(header).toMatchObject({
      version: 1,
      cwd: '/workspace/project',
      env: {
        XDT_CODEX_API_KEY: 'gateway-key',
        LIZI_MCP_TOKEN: 'daemon-token',
      },
    });
    expect(header.extraArgs).toContain(
      'mcp_servers.lizi_capabilities.bearer_token_env_var="LIZI_MCP_TOKEN"',
    );
    expect(header.extraArgs?.join(' ')).not.toContain('daemon-token');
  });

  it('matches the stable API id when it differs from the display instance id', async () => {
    const target = {
      id: 'stable-instance-id',
      instanceId: 'display-name',
      agentType: 'codex',
      workingDir: '/workspace/project',
      supported: true,
      available: true,
    };
    listInstances.mockResolvedValueOnce([target]).mockResolvedValueOnce([target]);

    await expect(buildRemoteCodexBridgeHeader('stable-instance-id')).resolves.toMatchObject({
      header: { cwd: '/workspace/project' },
    });
    await expect(buildRemoteCodexBridgeHeader('display-name')).rejects.toThrow(
      'MCPR_INSTANCE_NOT_READY',
    );
  });

  it('ensures the bundle before registering the revision', async () => {
    await expect(
      ensureRemoteCodexCapability('instance-1', {
        revisionHash: 'revision-1',
        files: [],
      }),
    ).resolves.toBe('/remote/cache/revision');
    expect(bundleEnsure).toHaveBeenCalledWith('revision-1', [], expect.anything());
    expect(revisionRegister).toHaveBeenCalledWith('revision-1', expect.anything());
    expect(bundleEnsure.mock.invocationCallOrder[0]).toBeLessThan(
      revisionRegister.mock.invocationCallOrder[0]!,
    );
  });

  it('probes the exact remote capability runtime without materializing a bundle', async () => {
    await expect(probeRemoteCodexCapability('instance-1')).resolves.toBeUndefined();
    expect(hello).toHaveBeenCalledTimes(1);
    expect(bundleEnsure).not.toHaveBeenCalled();
    expect(revisionRegister).not.toHaveBeenCalled();
  });

  it('releases the retained bundle when revision registration fails', async () => {
    revisionRegister.mockRejectedValueOnce(new Error('registration failed'));

    await expect(
      ensureRemoteCodexCapability('instance-1', {
        revisionHash: 'revision-1',
        files: [],
      }),
    ).rejects.toThrow('registration failed');

    expect(bundleRelease).toHaveBeenCalledWith('revision-1', expect.anything());
  });

  it('routes thread registration to the remote daemon for a bound session', async () => {
    bindSessionRemoteCodex('session-1', {
      instanceId: 'instance-1',
      revisionHash: 'revision-1',
    });
    const localRegister = vi.fn();
    const localUnregister = vi.fn();

    routeCodexThreadRegister({ threadId: 'thread-1', sessionId: 'session-1' }, localRegister);
    await vi.waitFor(() => {
      expect(threadRegister).toHaveBeenCalledWith('thread-1', 'revision-1', expect.anything());
    });
    routeCodexThreadUnregister('thread-1', localUnregister);
    await vi.waitFor(() => {
      expect(threadUnregister).toHaveBeenCalledWith('thread-1', expect.anything());
    });
    expect(localRegister).not.toHaveBeenCalled();
    expect(localUnregister).not.toHaveBeenCalled();
  });

  it('releases the retained bundle once when its session closes', async () => {
    bindSessionRemoteCodex('session-1', {
      instanceId: 'instance-1',
      revisionHash: 'revision-1',
    });

    await releaseSessionRemoteCodexCapability('session-1');
    await releaseSessionRemoteCodexCapability('session-1');

    expect(bundleRelease).toHaveBeenCalledTimes(1);
    expect(bundleRelease).toHaveBeenCalledWith('revision-1', expect.anything());
  });

  it('fails closed when the gateway key is unavailable', async () => {
    readKey.mockReturnValue(null);
    await expect(buildRemoteCodexBridgeHeader('instance-1')).rejects.toThrow(
      'REMOTE_CODEX_GATEWAY_KEY_REQUIRED',
    );
    expect(hello).not.toHaveBeenCalled();
  });
});

describe('PSB Codex capability control', () => {
  const psbStream = {
    write: () => true,
    end: () => undefined,
    kill: () => undefined,
    onStdoutBytes: () => () => undefined,
    onStdout: () => () => undefined,
    onStderr: () => () => undefined,
    onDrain: () => () => undefined,
    onClose: () => () => undefined,
    onError: () => () => undefined,
  };
  const openControlStream = vi.fn(async () => psbStream);

  beforeEach(() => {
    openControlStream.mockClear();
  });

  it('builds the same gateway-key header over the PSB control tunnel, without a cwd', async () => {
    const { header } = await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'psb:session-1',
      openControlStream,
    });

    expect(openControlStream).toHaveBeenCalledTimes(1);
    expect(listInstances).not.toHaveBeenCalled();
    expect(header).toMatchObject({
      version: 1,
      env: {
        XDT_CODEX_API_KEY: 'gateway-key',
        LIZI_MCP_TOKEN: 'daemon-token',
      },
    });
    expect(header.cwd).toBeUndefined();
    expect(header.extraArgs).toContain(
      'mcp_servers.lizi_capabilities.bearer_token_env_var="LIZI_MCP_TOKEN"',
    );
    expect(header.extraArgs).toContain('sandbox_mode="danger-full-access"');

    await buildTunnelRemoteCodexBridgeHeader({ remoteHostId: 'psb:session-1', openControlStream });
    expect(openControlStream).toHaveBeenCalledTimes(1);
  });

  it('attributes a missing capability endpoint to PSB, not to MCPRouter', async () => {
    hello.mockResolvedValueOnce({
      protocolVersion: 3,
      bundleVersion: '0.0.7',
    });

    await expect(
      buildTunnelRemoteCodexBridgeHeader({ remoteHostId: 'psb:session-1', openControlStream }),
    ).rejects.toThrow('[PSB_CAPABILITY_UNAVAILABLE]');
  });

  it('keeps the MCPRouter attribution for malformed `mcpr:` control targets', async () => {
    hello.mockResolvedValueOnce({ protocolVersion: 3, bundleVersion: '0.0.7' });

    await expect(
      buildTunnelRemoteCodexBridgeHeader({ remoteHostId: 'mcpr:', openControlStream }),
    ).rejects.toThrow('[MCPR_CAPABILITY_UNAVAILABLE]');
  });

  it('releases the cached PSB control tunnel on retirement and reopens it next time', async () => {
    const end = vi.fn();
    const kill = vi.fn();
    const opener = vi.fn(async () => ({ ...psbStream, end, kill }));

    await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'psb:session-2',
      openControlStream: opener,
    });
    expect(opener).toHaveBeenCalledTimes(1);

    await releaseTunnelCodexControlChannel('psb:session-2');
    expect(end).toHaveBeenCalledTimes(1);
    await releaseTunnelCodexControlChannel('psb:session-2');
    expect(end).toHaveBeenCalledTimes(1);
    expect(kill).not.toHaveBeenCalled();

    await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'psb:session-2',
      openControlStream: opener,
    });
    expect(opener).toHaveBeenCalledTimes(2);
  });

  it('ignores a delayed close from a released older channel (does not evict the newer cache entry)', async () => {
    const closeHandlers: Array<() => void> = [];
    const opener = vi.fn(async () => ({
      ...psbStream,
      end: vi.fn(),
      kill: vi.fn(),
      onClose: (callback: (info: { code: number | null; signal: string | null }) => void) => {
        closeHandlers.push(() => callback({ code: 1000, signal: null }));
        return () => undefined;
      },
    }));

    const old = await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'psb:session-close-race',
      openControlStream: opener,
    });
    const handlersPerChannel = closeHandlers.length;
    expect(handlersPerChannel).toBeGreaterThanOrEqual(1);
    expect(old.isControlChannelCurrent?.()).toBe(true);

    await releaseTunnelCodexControlChannel('psb:session-close-race');
    const replacement = await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'psb:session-close-race',
      openControlStream: opener,
    });
    expect(closeHandlers.length).toBe(handlersPerChannel * 2);

    for (const close of closeHandlers.slice(0, handlersPerChannel)) close();
    expect(old.isControlChannelCurrent?.()).toBe(false);
    expect(replacement.isControlChannelCurrent?.()).toBe(true);
    await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'psb:session-close-race',
      openControlStream: opener,
    });
    expect(opener).toHaveBeenCalledTimes(2);
  });

  it('kills the control stream when the hello handshake fails instead of leaking it', async () => {
    const kill = vi.fn();
    hello.mockRejectedValueOnce(new Error('stream closed before hello'));
    const opener = vi.fn(async () => ({ ...psbStream, kill }));

    await expect(
      buildTunnelRemoteCodexBridgeHeader({
        remoteHostId: 'psb:session-hello-fail',
        openControlStream: opener,
      }),
    ).rejects.toThrow(/stream closed before hello/);

    expect(kill).toHaveBeenCalledTimes(1);
  });
});

describe('explicit Provider route bridge header', () => {
  const routeStream = {
    write: () => true,
    end: () => undefined,
    kill: () => undefined,
    onStdoutBytes: () => () => undefined,
    onStdout: () => () => undefined,
    onStderr: () => () => undefined,
    onDrain: () => () => undefined,
    onClose: () => () => undefined,
    onError: () => () => undefined,
  };
  const openControlStream = vi.fn(async () => routeStream);
  const ROUTE_API_KEY = 'byok-fixture-key';
  const ROUTE_HEADER_VALUE = 'tenant-fixture-value';

  function byokRoute(
    overrides: Partial<RemoteCodexRouteMaterial> = {},
  ): RemoteCodexRouteMaterial {
    return {
      routeKey: 'route-byok',
      credentialMode: 'provider-oauth',
      authKind: 'api-key',
      endpoint: 'https://byok.example.test/v1',
      apiKey: ROUTE_API_KEY,
      httpHeaders: { originator: 'cindy' },
      envHeaders: { 'x-tenant-secret': 'XDT_CODEX_HDR_0' },
      envValues: { XDT_CODEX_HDR_0: ROUTE_HEADER_VALUE },
      ...overrides,
    };
  }

  beforeEach(() => {
    openControlStream.mockClear();
  });

  it('declares only the cindy_gateway provider, keeps the key in env and originator in http_headers', async () => {
    const { header } = await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'psb:byok-session',
      route: byokRoute(),
      openControlStream,
    });

    expect(header.env).toEqual({
      XDT_CODEX_ROUTE_API_KEY: ROUTE_API_KEY,
      XDT_CODEX_HDR_0: ROUTE_HEADER_VALUE,
      LIZI_MCP_TOKEN: 'daemon-token',
    });
    expect(header.env).not.toHaveProperty('XDT_CODEX_API_KEY');

    const args = header.extraArgs!;
    expect(args).toContain('features.code_mode_only=true');
    expect(args).toContain('features.enable_request_compression=false');
    expect(args).toContain('model_provider="cindy_gateway"');
    expect(args).toContain('model_providers.cindy_gateway.name="Cindy Provider"');
    expect(args).toContain('model_providers.cindy_gateway.base_url="https://byok.example.test/v1"');
    expect(args).toContain('model_providers.cindy_gateway.wire_api="responses"');
    expect(args).toContain('model_providers.cindy_gateway.env_key="XDT_CODEX_ROUTE_API_KEY"');
    expect(args).toContain('model_providers.cindy_gateway.supports_websockets=false');
    expect(args).toContain('model_providers.cindy_gateway.http_headers."originator"="cindy"');
    expect(args).toContain(
      'model_providers.cindy_gateway.env_http_headers."x-tenant-secret"="XDT_CODEX_HDR_0"',
    );
    expect(args.join(' ')).not.toContain('model_providers.cindy_summary');
    expect(args.join(' ')).not.toContain('model_providers.cindy_codex');
    expect(args.join(' ')).not.toContain('model_providers.cindy_openai');
    expect(args.join(' ')).not.toContain('name="OpenAI"');
    expect(args.join(' ')).not.toContain(ROUTE_API_KEY);
    expect(args.join(' ')).not.toContain(ROUTE_HEADER_VALUE);
    expect(args).toContain(
      'mcp_servers.lizi_capabilities.bearer_token_env_var="LIZI_MCP_TOKEN"',
    );
  });

  it('passes the route through buildRemoteCodexBridgeHeader for MCPRouter instances', async () => {
    const { header } = await buildRemoteCodexBridgeHeader('instance-1', byokRoute());
    expect(header.cwd).toBe('/workspace/project');
    expect(header.env?.XDT_CODEX_ROUTE_API_KEY).toBe(ROUTE_API_KEY);
    expect(header.env).not.toHaveProperty('XDT_CODEX_API_KEY');
    expect(header.extraArgs!.join(' ')).not.toContain(ROUTE_API_KEY);
  });

  it('host-egress route points codex at the remote loopback proxy and sends no credential', async () => {
    const egressRoute: RemoteCodexRouteMaterial = {
      routeKey: 'route-oauth-egress',
      credentialMode: 'provider-oauth',
      authKind: 'host-egress',
      endpoint: 'https://chatgpt.com/backend-api/codex',
      egress: {
        providerId: 'openai',
        model: 'gpt-6.2-sol',
        upstream: 'https://chatgpt.com/backend-api/codex',
        remoteHostId: 'mcpr:instance-1',
        sessionId: 'app-session-1',
        ownerScope: 'cloud:owner-a:1',
        credentialRevision: 3,
      },
    };
    const endpoint = 'http://127.0.0.1:54321/0123456789abcdef0123456789abcdef/v1';
    const { header } = await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'mcpr:instance-1',
      route: egressRoute,
      egressEndpoint: endpoint,
      openControlStream,
    });

    expect(header.env).toEqual({
      XDT_CODEX_EGRESS_KEY: 'xdt-host-egress-placeholder',
      LIZI_MCP_TOKEN: 'daemon-token',
    });
    expect(header.env).not.toHaveProperty('XDT_CODEX_ROUTE_API_KEY');
    expect(header.env).not.toHaveProperty('XDT_CODEX_API_KEY');
    const args = header.extraArgs!;
    expect(args).toContain(`model_providers.cindy_gateway.base_url="${endpoint}"`);
    expect(args).toContain('model_providers.cindy_gateway.env_key="XDT_CODEX_EGRESS_KEY"');
    expect(args).toContain('model_providers.cindy_gateway.name="Cindy Provider"');
    expect(args.join(' ')).not.toContain('chatgpt.com');
    expect(args.join(' ')).not.toContain('Bearer');
    expect(args.join(' ')).not.toContain('sandbox_mode');
    expect(args.join(' ')).not.toContain('access_token');
    await expect(buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'mcpr:instance-1',
      route: egressRoute,
      openControlStream,
    })).rejects.toThrow('[REMOTE_CODEX_OAUTH_EGRESS_UNAVAILABLE]');
  });

  it('gateway route keeps the legacy spawn args byte-for-byte and uses the route key', async () => {
    const { header: legacy } = await buildRemoteCodexBridgeHeader('instance-1');
    const gatewayRoute: RemoteCodexRouteMaterial = {
      routeKey: 'route-gateway',
      credentialMode: 'gateway-key',
      authKind: 'gateway-key',
      endpoint: buildCodexGatewayBaseUrl(),
      apiKey: 'gateway-route-fixture-key',
    };

    readKey.mockReturnValue(null);
    readKey.mockClear();
    const { header: routed } = await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'psb:gateway-route',
      route: gatewayRoute,
      openControlStream,
    });

    const sandboxIndex = routed.extraArgs!.indexOf('sandbox_mode="danger-full-access"');
    expect(sandboxIndex).toBeGreaterThan(0);
    expect(routed.extraArgs!.slice(sandboxIndex - 1, sandboxIndex + 1)).toEqual([
      '-c',
      'sandbox_mode="danger-full-access"',
    ]);
    const withoutPsbSandbox = [
      ...routed.extraArgs!.slice(0, sandboxIndex - 1),
      ...routed.extraArgs!.slice(sandboxIndex + 1),
    ];
    expect(withoutPsbSandbox).toEqual(legacy.extraArgs);
    expect(routed.env).toEqual({
      XDT_CODEX_API_KEY: 'gateway-route-fixture-key',
      LIZI_MCP_TOKEN: 'daemon-token',
    });
    expect(routed.env).not.toHaveProperty('XDT_CODEX_ROUTE_API_KEY');
    expect(readKey).not.toHaveBeenCalled();
  });

  it('releases all cached mcpr and psb Codex control channels on bulk teardown', async () => {
    const { openMcprTunnel } = await import('../mcpr-tunnel.js');
    const mcprEnd = vi.fn();
    const psbEnd = vi.fn();
    const makeStream = (end: ReturnType<typeof vi.fn>) => ({
      write: () => true,
      end,
      kill: vi.fn(),
      onStdoutBytes: () => () => undefined,
      onStdout: () => () => undefined,
      onStderr: () => () => undefined,
      onDrain: () => () => undefined,
      onClose: () => () => undefined,
      onError: () => () => undefined,
    });
    vi.mocked(openMcprTunnel).mockImplementation(async () => makeStream(mcprEnd));
    const psbOpener = vi.fn(async () => makeStream(psbEnd));

    await probeRemoteCodexCapability('instance-bulk-1');
    await buildTunnelRemoteCodexBridgeHeader({
      remoteHostId: 'psb:bulk-1',
      openControlStream: psbOpener,
    });
    expect(openMcprTunnel).toHaveBeenCalledTimes(1);
    expect(psbOpener).toHaveBeenCalledTimes(1);

    await expect(releaseAllTunnelCodexControlChannels()).resolves.toBe(2);
    expect(mcprEnd).toHaveBeenCalledTimes(1);
    expect(psbEnd).toHaveBeenCalledTimes(1);
    await expect(releaseAllTunnelCodexControlChannels()).resolves.toBe(0);

    await probeRemoteCodexCapability('instance-bulk-1');
    expect(openMcprTunnel).toHaveBeenCalledTimes(2);
  });
});
