import type { BundleFile, HelloResult, RpcClient } from '@cindy/maker-cc-manager';
import { MCP_HTTP_LIMIT, MCP_HTTP_PROXY_OPEN, MCP_HTTP_PROXY_REQUEST, RpcClientError, isMcpProxyName,
  pickMcpRequestHeaders, pickMcpResponseHeaders, readMcpHttpBody,
  type McpHttpEndpoint, type McpHttpRequest, type McpHttpResponse } from '@cindy/maker-cc-manager';
import { request as httpRequest } from 'node:http';
import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import { createLogger } from '../logger.js';
import {
  CODEX_MCP_TOKEN_ENV,
  CODEX_MCP_TIMEOUT_SEC,
  codexTomlString,
} from '../mcp-integrations/codexEnvironment.js';
import { getMekaRouterService } from '../meka-settings/ipc.js';
import { readClaudeApiKey } from './auth-adapters.js';
import { RPC_REQUEST_TIMEOUT_MS } from './cc-manager-client.js';
import {
  clearNegotiatedTunnelBundleVersion,
  closeCcMgrStream,
  negotiateCcMgrBundle,
  recordNegotiatedTunnelBundleVersion,
  waitForMekaCcMgrResult,
} from './cc-mgr-bundle-negotiation.js';
import type { MekaCodexBridgeStartup } from './codex-remote-transport.js';
import {
  buildCodexGatewayBaseUrl,
  buildCodexProxySpawnArgs,
  CODEX_GATEWAY_ENV_KEY,
} from './codex-gateway-config.desktop.js';
import {
  buildCodexRouteSpawnArgs,
  buildCodexEgressSpawnArgs,
  CODEX_EGRESS_API_KEY_ENV,
  CODEX_ROUTE_API_KEY_ENV,
} from './codex-route-spawn-args.js';
import { openMcprTunnel } from './mcpr-tunnel.js';
import type { RemoteCodexRouteMaterial } from './remote-codex-route.js';
import { classifyRemoteSessionTransport } from './remote-session-routing.js';

const log = createLogger('mcpr-codex-capability');
const CAPABILITY_SERVER_NAME = 'lizi_capabilities';
const MCPR_CODEX_PROTOCOL_VERSION = 3;
const DESKTOP_MCP_TOKEN_ENV = 'CINDY_TUNNEL_MCP_TOKEN';

export interface DesktopMcpTarget {
  url: string;
  token: string;
}

export async function openDesktopMcpTunnel(
  client: RpcClient,
  lookup: (request: McpHttpRequest) => DesktopMcpTarget | undefined,
  signal?: AbortSignal,
): Promise<McpHttpEndpoint> {
  client.setRequestHandler(MCP_HTTP_PROXY_REQUEST, async (raw) => {
    const request = raw as Partial<McpHttpRequest> | null;
    if (!request || typeof request.name !== 'string' || !isMcpProxyName(request.name)
      || (request.method !== 'POST' && request.method !== 'DELETE')
      || typeof request.body !== 'string' || Buffer.byteLength(request.body) > MCP_HTTP_LIMIT
      || !request.headers || typeof request.headers !== 'object') {
      return { status: 400, headers: {}, body: '' };
    }
    const target = lookup(request as McpHttpRequest);
    if (!target || signal?.aborted) return { status: 404, headers: {}, body: '' };
    try {
      const url = new URL(target.url);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port
        || url.username || url.password || url.hash || url.pathname !== '/mcp/' + request.name) {
        return { status: 403, headers: {}, body: '' };
      }
      const timeout = AbortSignal.timeout(590_000);
      return await new Promise<McpHttpResponse>((resolve, reject) => {
        const body = request.body!;
        const outbound = httpRequest(url, {
          method: request.method,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          headers: {
            ...pickMcpRequestHeaders(request.headers!),
            authorization: 'Bearer ' + target.token,
            'content-length': Buffer.byteLength(body),
          },
        }, (reply) => {
          void readMcpHttpBody(reply).then((body) => resolve({
            status: reply.statusCode ?? 502, headers: pickMcpResponseHeaders(reply.headers), body,
          }), reject);
        });
        outbound.once('error', reject);
        outbound.end(body);
      });
    } catch {
      return { status: 502, headers: {}, body: '' };
    }
  });
  const endpoint = await waitForMekaCcMgrResult(client.request<McpHttpEndpoint>(MCP_HTTP_PROXY_OPEN, {}, {
    timeoutMs: 5_000,
  }), signal);
  if (!endpoint || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(endpoint.origin)
    || !/^[a-f0-9]{64}$/u.test(endpoint.token) || Number(new URL(endpoint.origin).port || '80') > 65535) {
    throw new Error('Invalid remote MCP endpoint');
  }
  return endpoint;
}

type CodexMcpRoute = { byName: Map<string, DesktopMcpTarget>; current: () => boolean };
const codexMcpRoutes = new Map<string, Map<string, CodexMcpRoute>>();

export function buildTunnelCodexSessionMcpConfig(
  host: string,
  instance: string,
  targets: Map<string, DesktopMcpTarget>,
  current: () => boolean,
): Record<string, unknown> {
  const endpoint = codexMcpEndpoints.get(host);
  if (!endpoint || !isMcpProxyName(instance) || !current()) return {};
  const routes = codexMcpRoutes.get(host) ?? new Map();
  routes.set(instance, { byName: targets, current });
  codexMcpRoutes.set(host, routes);
  return Object.fromEntries([...targets.keys()].flatMap((name) => [
    [`mcp_servers.${name}.url`, `${endpoint.origin}/mcp/${name}?instance=${instance}`],
    [`mcp_servers.${name}.bearer_token_env_var`, DESKTOP_MCP_TOKEN_ENV],
    [`mcp_servers.${name}.startup_timeout_sec`, CODEX_MCP_TIMEOUT_SEC],
    [`mcp_servers.${name}.tool_timeout_sec`, CODEX_MCP_TIMEOUT_SEC],
  ]));
}

export function closeTunnelCodexMcpSessionInstance(instance: string): void {
  for (const routes of codexMcpRoutes.values()) routes.delete(instance);
}

const codexMcpEndpoints = new Map<string, McpHttpEndpoint>();

interface RemoteCodexControlChannel {
  client: RpcClient;
  stream: ExecStreamHandle;
  hello: HelloResult;
  bundleVersion: string;
  desktopMcp?: Promise<McpHttpEndpoint | undefined>;
  signal: AbortSignal;
  isCurrent(): boolean;
  closeState: {
    info: { code: number | null; signal: string | null } | null;
  };
}

interface RemoteCodexControlTarget {
  remoteHostId: string;
  openControlStream: (bundleVersion?: string, signal?: AbortSignal) => Promise<ExecStreamHandle>;
}

interface MekaControlOpening {
  promise: Promise<RemoteCodexControlChannel>;
  controller: AbortController;
  waiters: number;
  claimed: boolean;
}

const channels = new Map<string, MekaControlOpening>();

function enrichStreamClosedError(
  error: unknown,
  remoteHostId: string,
  closeInfo: { code: number | null; signal: string | null } | null,
): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (!/stream closed/i.test(message)) {
    return error instanceof Error ? error : new Error(message);
  }
  const detail = closeInfo
    ? `tunnel closed code=${closeInfo.code ?? '?'}${closeInfo.signal ? ` reason=${closeInfo.signal}` : ''}`
    : 'tunnel closed before close-frame details were captured';
  return new Error(`${message} [${remoteHostId}: ${detail}]`);
}

function mcprControlTarget(instanceId: string): RemoteCodexControlTarget {
  return {
    remoteHostId: `mcpr:${instanceId}`,
    openControlStream: (bundleVersion, signal) => openMcprTunnel(`mcpr:${instanceId}`, { bundleVersion, signal }),
  };
}

async function getControlChannel(
  target: RemoteCodexControlTarget,
  signal?: AbortSignal,
): Promise<RemoteCodexControlChannel> {
  signal?.throwIfAborted();
  const opening = channels.get(target.remoteHostId) ?? openMekaControlChannel(target);
  opening.waiters++;
  try {
    const channel = await waitForMekaCcMgrResult(opening.promise, signal);
    signal?.throwIfAborted();
    if (!channel.isCurrent()) throw new Error('Remote Codex control channel released during handshake');
    opening.claimed = true;
    return channel;
  } finally {
    opening.waiters--;
    if (signal?.aborted && opening.waiters === 0 && !opening.claimed &&
        channels.get(target.remoteHostId) === opening) {
      channels.delete(target.remoteHostId);
      clearNegotiatedTunnelBundleVersion(target.remoteHostId);
      opening.controller.abort(signal.reason);
      void opening.promise.then(({ client, stream }) => {
        client.dispose();
        closeCcMgrStream(stream);
      }, () => {});
    }
  }
}

function openMekaControlChannel(target: RemoteCodexControlTarget): MekaControlOpening {
  const controller = new AbortController();
  const promise = Promise.resolve().then(async (): Promise<RemoteCodexControlChannel> => {
    const signal = controller.signal;
    const channel = await negotiateCcMgrBundle({
      openStream: target.openControlStream,
      signal,
      rpc: {
        protocolVersion: MCPR_CODEX_PROTOCOL_VERSION,
        enforceBundleVersion: true,
        clientId: 'cindy-meka-remote-codex',
      },
      timeoutMs: RPC_REQUEST_TIMEOUT_MS,
    });
    const { stream, client, hello, closeState } = channel;
    const isCurrent = () => channels.get(target.remoteHostId) === opening && !closeState.info;
    try {
      signal.throwIfAborted();
      if (channels.get(target.remoteHostId) !== opening) {
        throw new Error('Remote Codex control channel released during handshake');
      }
      if (closeState.info) {
        throw enrichStreamClosedError(new Error('RPC stream closed'), target.remoteHostId, closeState.info);
      }
      if (!hello.capabilityMcpUrl || !hello.capabilityMcpToken) {
        throw new Error(
          classifyRemoteSessionTransport(target.remoteHostId) === 'psb'
            ? '[PSB_CAPABILITY_UNAVAILABLE] cc-mgr did not advertise a capability MCP endpoint'
            : '[MCPR_CAPABILITY_UNAVAILABLE] cc-mgr did not advertise a capability MCP endpoint',
        );
      }
      const bundleVersion = hello.bundleVersion;
      if (!bundleVersion) throw new Error('Remote Codex control channel did not confirm its bundle version');
      stream.onClose(() => {
        controller.abort();
        if (channels.get(target.remoteHostId) !== opening) return;
        channels.delete(target.remoteHostId);
        codexMcpEndpoints.delete(target.remoteHostId);
        codexMcpRoutes.delete(target.remoteHostId);
        clearNegotiatedTunnelBundleVersion(target.remoteHostId);
      });
      recordNegotiatedTunnelBundleVersion(target.remoteHostId, bundleVersion);
      log.info('remote Codex control channel open', { remoteHostId: target.remoteHostId, bundleVersion });
      return { stream, client, hello, bundleVersion, closeState, isCurrent, signal };
    } catch (error) {
      client.dispose();
      closeCcMgrStream(stream);
      throw error;
    }
  }).catch(error => {
    if (channels.get(target.remoteHostId) === opening) channels.delete(target.remoteHostId);
    throw error;
  });
  const opening: MekaControlOpening = { promise, controller, waiters: 0, claimed: false };
  channels.set(target.remoteHostId, opening);
  return opening;
}

export interface RemoteCodexCapabilityBundle {
  revisionHash: string;
  files: readonly BundleFile[];
}

export async function releaseTunnelCodexControlChannel(remoteHostId: string): Promise<void> {
  clearNegotiatedTunnelBundleVersion(remoteHostId);
  const pending = channels.get(remoteHostId);
  if (!pending) return;
  channels.delete(remoteHostId);
  codexMcpEndpoints.delete(remoteHostId);
  codexMcpRoutes.delete(remoteHostId);
  pending.controller.abort(new Error('Remote Codex control channel released during handshake'));
  let channel: RemoteCodexControlChannel;
  try {
    channel = await pending.promise;
  } catch {
    return;
  }
  try {
    channel.stream.end();
  } catch (error) {
    try {
      channel.stream.kill();
    } catch {
    }
    log.warn('remote Codex control channel end failed; killed the stream instead', {
      remoteHostId,
      error: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  log.info('remote Codex control channel released', { remoteHostId });
}

export async function releaseAllTunnelCodexControlChannels(): Promise<number> {
  const hostIds = [...channels.keys()];
  if (hostIds.length === 0) return 0;
  await Promise.allSettled(hostIds.map((hostId) => releaseTunnelCodexControlChannel(hostId)));
  return hostIds.length;
}

export async function probeRemoteCodexCapability(instanceId: string): Promise<void> {
  await getControlChannel(mcprControlTarget(instanceId));
}

export async function ensureRemoteCodexCapability(
  instanceId: string,
  bundle: RemoteCodexCapabilityBundle,
): Promise<string> {
  const { client, closeState } = await getControlChannel(mcprControlTarget(instanceId));
  let retained = false;
  try {
    const ensured = await client.bundleEnsure(bundle.revisionHash, bundle.files, {
      timeoutMs: RPC_REQUEST_TIMEOUT_MS,
    });
    retained = true;
    await client.capabilityRevisionRegister(bundle.revisionHash, {
      timeoutMs: RPC_REQUEST_TIMEOUT_MS,
    });
    return ensured.pluginPath;
  } catch (error) {
    if (retained) {
      await client
        .bundleRelease(bundle.revisionHash, {
          timeoutMs: RPC_REQUEST_TIMEOUT_MS,
        })
        .catch((releaseError) => {
          log.warn('remote Codex capability rollback release failed', {
            instanceId,
            revisionHash: bundle.revisionHash,
            error: releaseError instanceof Error ? releaseError.message : String(releaseError),
          });
        });
    }
    throw enrichStreamClosedError(error, `mcpr:${instanceId}`, closeState.info);
  }
}

export async function releaseRemoteCodexCapability(
  instanceId: string,
  revisionHash: string,
): Promise<void> {
  try {
    const { client } = await getControlChannel(mcprControlTarget(instanceId));
    await client.bundleRelease(revisionHash, { timeoutMs: RPC_REQUEST_TIMEOUT_MS });
  } catch (error) {
    log.warn('remote Codex capability release failed', {
      instanceId,
      revisionHash,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function registerRemoteCodexThread(
  instanceId: string,
  threadId: string,
  revisionHash: string,
): Promise<void> {
  const { client } = await getControlChannel(mcprControlTarget(instanceId));
  await client.capabilityThreadRegister(threadId, revisionHash, {
    timeoutMs: RPC_REQUEST_TIMEOUT_MS,
  });
}

async function unregisterRemoteCodexThread(instanceId: string, threadId: string): Promise<void> {
  try {
    const { client } = await getControlChannel(mcprControlTarget(instanceId));
    await client.capabilityThreadUnregister(threadId, {
      timeoutMs: RPC_REQUEST_TIMEOUT_MS,
    });
  } catch (error) {
    log.warn('remote Codex thread unregister failed', {
      instanceId,
      threadId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export interface SessionRemoteCodexHandle {
  instanceId: string;
  revisionHash: string;
}

const remoteCodexBySession = new Map<string, SessionRemoteCodexHandle>();
const remoteCodexByThread = new Map<string, SessionRemoteCodexHandle & { sessionId: string }>();

export function bindSessionRemoteCodex(
  sessionId: string,
  handle: SessionRemoteCodexHandle,
): SessionRemoteCodexHandle | undefined {
  const previous = remoteCodexBySession.get(sessionId);
  remoteCodexBySession.set(sessionId, handle);
  return previous;
}

export function unbindSessionRemoteCodex(sessionId: string): SessionRemoteCodexHandle | undefined {
  const handle = remoteCodexBySession.get(sessionId);
  remoteCodexBySession.delete(sessionId);
  for (const [threadId, binding] of remoteCodexByThread) {
    if (binding.sessionId === sessionId) remoteCodexByThread.delete(threadId);
  }
  return handle;
}

export async function releaseSessionRemoteCodexCapability(sessionId: string): Promise<void> {
  const handle = unbindSessionRemoteCodex(sessionId);
  if (!handle) return;
  await releaseRemoteCodexCapability(handle.instanceId, handle.revisionHash);
}

export function routeCodexThreadRegister(
  args: {
    threadId: string;
    sessionId: string;
    capabilityRevisionHash?: string;
  },
  localRegister: () => void,
): void {
  const handle = remoteCodexBySession.get(args.sessionId);
  if (!handle) {
    localRegister();
    return;
  }
  remoteCodexByThread.set(args.threadId, { ...handle, sessionId: args.sessionId });
  void registerRemoteCodexThread(
    handle.instanceId,
    args.threadId,
    args.capabilityRevisionHash ?? handle.revisionHash,
  ).catch((error) => {
    remoteCodexByThread.delete(args.threadId);
    log.warn('remote Codex thread register failed; capability routing disabled', {
      sessionId: args.sessionId,
      threadId: args.threadId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

export function routeCodexThreadUnregister(threadId: string, localUnregister: () => void): void {
  const handle = remoteCodexByThread.get(threadId);
  remoteCodexByThread.delete(threadId);
  if (!handle) {
    localUnregister();
    return;
  }
  void unregisterRemoteCodexThread(handle.instanceId, threadId);
}

export interface CodexBridgeSpawnHeader {
  version: 1;
  cwd?: string;
  env?: Record<string, string>;
  extraArgs?: string[];
}

export interface TunnelCodexBridgeHeaderInput {
  signal?: AbortSignal;
  remoteHostId: string;
  cwd?: string;
  route?: RemoteCodexRouteMaterial;
  openControlStream: (bundleVersion?: string, signal?: AbortSignal) => Promise<ExecStreamHandle>;
  egressEndpoint?: string;
  desktopMcp?: boolean;
}

function buildCapabilityMcpArgs(hello: HelloResult): string[] {
  return [
    '-c',
    `mcp_servers.${CAPABILITY_SERVER_NAME}.url=${codexTomlString(hello.capabilityMcpUrl!)}`,
    '-c',
    `mcp_servers.${CAPABILITY_SERVER_NAME}.bearer_token_env_var=${codexTomlString(CODEX_MCP_TOKEN_ENV)}`,
    '-c',
    `mcp_servers.${CAPABILITY_SERVER_NAME}.startup_timeout_sec=${CODEX_MCP_TIMEOUT_SEC}`,
    '-c',
    `mcp_servers.${CAPABILITY_SERVER_NAME}.tool_timeout_sec=${CODEX_MCP_TIMEOUT_SEC}`,
  ];
}

export async function buildTunnelRemoteCodexBridgeHeader(
  input: TunnelCodexBridgeHeaderInput,
): Promise<MekaCodexBridgeStartup> {
  const route = input.route;
  const gatewayKey = route ? null : readClaudeApiKey();
  if (!route && !gatewayKey) {
    throw new Error(
      '[REMOTE_CODEX_GATEWAY_KEY_REQUIRED] Remote Codex Worker requires an AI Gateway API key',
    );
  }

  const channel = await getControlChannel({
    remoteHostId: input.remoteHostId,
    openControlStream: input.openControlStream,
  }, input.signal);
  const { hello, bundleVersion, isCurrent } = channel;
  if (input.desktopMcp) {
    channel.desktopMcp ??= openDesktopMcpTunnel(channel.client, ({ instance, name }) => {
      const route = instance ? codexMcpRoutes.get(input.remoteHostId)?.get(instance) : undefined;
      return route?.current() ? route.byName.get(name) : undefined;
    }, channel.signal).then(endpoint => {
      if (!channel.isCurrent()) return undefined;
      codexMcpEndpoints.set(input.remoteHostId, endpoint);
      return endpoint;
    }, (error: unknown) => {
      log.warn('Remote Codex Desktop MCP unavailable', {
        remoteHostId: input.remoteHostId, reason: desktopMcpTunnelFailure(error),
      });
      return undefined;
    });
  }
  const desktopMcp = channel.desktopMcp ? await waitForMekaCcMgrResult(channel.desktopMcp, input.signal) : undefined;
  const header = buildMekaTunnelCodexSpawnHeader(input, gatewayKey, hello);
  if (desktopMcp) header.env = { ...header.env, [DESKTOP_MCP_TOKEN_ENV]: desktopMcp.token };
  return {
    header,
    bundleVersion,
    isControlChannelCurrent: isCurrent,
  };
}

export function desktopMcpTunnelFailure(error: unknown): string {
  if (error instanceof RpcClientError && error.rpcError.code === 'UNKNOWN_METHOD') return 'REMOTE_REVERSE_MCP_UNSUPPORTED';
  if (error instanceof Error && /\btimed out\b/i.test(error.message)) return 'REMOTE_REVERSE_MCP_TIMEOUT';
  return 'REMOTE_REVERSE_MCP_CONTROL_FAILED';
}

function buildMekaTunnelCodexSpawnHeader(
  input: TunnelCodexBridgeHeaderInput,
  gatewayKey: string | null,
  hello: HelloResult,
): CodexBridgeSpawnHeader {
  const { route } = input;
  const capabilityToken = hello.capabilityMcpToken!;
  const psbSandboxArgs =
    input.remoteHostId.startsWith('psb:') && input.remoteHostId.length > 'psb:'.length
      ? ['-c', 'sandbox_mode="danger-full-access"']
      : [];
  const common = {
    version: 1 as const,
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
  };

  if (!route || route.authKind === 'gateway-key') {
    return {
      ...common,
      env: {
        [CODEX_GATEWAY_ENV_KEY]: route ? (route.apiKey ?? '') : gatewayKey!,
        [CODEX_MCP_TOKEN_ENV]: capabilityToken,
      },
      extraArgs: [
        ...buildCodexProxySpawnArgs(
          route ? route.endpoint : buildCodexGatewayBaseUrl(),
          'env-key',
        ),
        ...psbSandboxArgs,
        ...buildCapabilityMcpArgs(hello),
      ],
    };
  }

  if (route.authKind === 'host-egress') {
    if (!input.egressEndpoint) {
      throw new Error(
        '[REMOTE_CODEX_OAUTH_EGRESS_UNAVAILABLE] the remote host-egress proxy did not start',
      );
    }
    return {
      ...common,
      env: {
        [CODEX_EGRESS_API_KEY_ENV]: 'xdt-host-egress-placeholder',
        [CODEX_MCP_TOKEN_ENV]: capabilityToken,
      },
      extraArgs: [
        ...buildCodexEgressSpawnArgs(input.egressEndpoint),
        ...psbSandboxArgs,
        ...buildCapabilityMcpArgs(hello),
      ],
    };
  }

  return {
    ...common,
    env: {
      [CODEX_ROUTE_API_KEY_ENV]: route.apiKey ?? '',
      ...(route.envValues ?? {}),
      [CODEX_MCP_TOKEN_ENV]: capabilityToken,
    },
    extraArgs: [
      ...buildCodexRouteSpawnArgs(route),
      ...psbSandboxArgs,
      ...buildCapabilityMcpArgs(hello),
    ],
  };
}

export async function buildRemoteCodexBridgeHeader(
  instanceId: string,
  route?: RemoteCodexRouteMaterial,
  egressEndpoint?: string,
  signal?: AbortSignal,
  desktopMcp?: boolean,
): Promise<MekaCodexBridgeStartup> {
  signal?.throwIfAborted();
  const target = (await getMekaRouterService().listInstances()).find(
    (instance) => instance.id === instanceId && instance.supported && instance.available,
  );
  if (!target) {
    throw new Error(
      `[MCPR_INSTANCE_NOT_READY] MCPRouter Worker target is unavailable: mcpr:${instanceId}`,
    );
  }

  const control = mcprControlTarget(instanceId);
  return buildTunnelRemoteCodexBridgeHeader({
    remoteHostId: control.remoteHostId,
    cwd: target.workingDir,
    route,
    egressEndpoint,
    signal,
    desktopMcp,
    openControlStream: control.openControlStream,
  });
}

export function resetMcprCodexCapabilityForTests(): void {
  for (const [remoteHostId, opening] of channels) {
    clearNegotiatedTunnelBundleVersion(remoteHostId);
    opening.controller.abort();
  }
  channels.clear();
  remoteCodexBySession.clear();
  remoteCodexByThread.clear();
  codexMcpEndpoints.clear();
  codexMcpRoutes.clear();
}
