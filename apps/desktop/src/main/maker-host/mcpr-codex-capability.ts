/**
 * Control-plane support for tunnel-hosted Codex workers (`mcpr:` / `psb:`).
 *
 * A regular cc-mgr tunnel carries bundle and thread-routing RPC. A second
 * `codex-appserver` tunnel carries only Codex app-server NDJSON.
 *
 * The control channel itself is **transport-agnostic**: it only needs a byte stream. MCPRouter
 * opens it with `openMcprTunnel('mcpr:<id>')`; PSB remote-workspace sessions open the same mode
 * on their own tunnel and get the same capability MCP endpoint from the remote cc-mgr bundle
 * (same frame contract, see `docs/dev-rules/psb-remote-session-transport.md` §2). Callers that
 * are not MCPRouter instances inject the opener through
 * {@link buildTunnelRemoteCodexBridgeHeader} instead of duplicating the hello/RPC logic.
 */

import type { BundleFile, HelloResult, RpcClient } from '@cindy/maker-cc-manager';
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

interface RemoteCodexControlChannel {
  client: RpcClient;
  stream: ExecStreamHandle;
  hello: HelloResult;
  bundleVersion: string;
  isCurrent(): boolean;
  closeState: {
    info: { code: number | null; signal: string | null } | null;
  };
}

/**
 * 控制通道的打开方式：由调用方决定"从哪条隧道来"，本模块只关心字节流。
 *
 * `remoteHostId` 是完整隧道身份（`mcpr:<id>` / `psb:<sessionId>`），同时用作缓存键与归因
 * 标签——两种 transport 的身份空间可能重名，绝不能只用裸 instanceId / sessionId 当键。
 */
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

/** MCPRouter 实例的控制通道目标（既有行为：默认 `mode=cc-mgr` 隧道）。 */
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
      // Negotiation may have finished just before the last waiter was cancelled.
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
        // A failed attempt or an older channel must not evict its replacement.
        if (channels.get(target.remoteHostId) !== opening) return;
        channels.delete(target.remoteHostId);
        clearNegotiatedTunnelBundleVersion(target.remoteHostId);
      });
      recordNegotiatedTunnelBundleVersion(target.remoteHostId, bundleVersion);
      log.info('remote Codex control channel open', { remoteHostId: target.remoteHostId, bundleVersion });
      return { stream, client, hello, bundleVersion, closeState, isCurrent };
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

/**
 * 主动释放某个隧道身份的控制通道（PSB 会话退休 / 重绑 / 停止路径）。
 *
 * ## 为什么需要显式释放
 *
 * 控制通道是**长连接**：`getControlChannel` 把它按 `remoteHostId` 缓存，只在**流自己 close**
 * 时删缓存。PSB 会话的生命周期由 Cindy 结束（stop / 发送前重建），服务端不会因为本地会话
 * 退休就替我们关这条 `mode=cc-mgr` 隧道——不显式释放会在缓存里留下一条没人认领的长连接，
 * PSB 侧按会话统计活动隧道，后续 stop / commit 类动作会被它牵住（与 MCPR 同型的故障面）。
 *
 * ## PSB 侧是否代关（假设）
 *
 * 这里**假设但不依赖** PSB 在会话停止时回收该会话的所有隧道：本函数是幂等的「先自己关」，
 * 服务端若已经关了，`end()` 只会走到已经 closed 的流上（实现里是 best-effort）。
 * 反过来说，若 PSB 并不代关，这条释放就是唯一让隧道消失的路径。
 */
export async function releaseTunnelCodexControlChannel(remoteHostId: string): Promise<void> {
  clearNegotiatedTunnelBundleVersion(remoteHostId);
  const pending = channels.get(remoteHostId);
  if (!pending) return;
  // 先删缓存：之后任何一次 hello 都会重新打开一条干净通道，而不是复用正在关闭的旧连接。
  channels.delete(remoteHostId);
  pending.controller.abort(new Error('Remote Codex control channel released during handshake'));
  let channel: RemoteCodexControlChannel;
  try {
    channel = await pending.promise;
  } catch {
    // 打开失败的 promise 已在 getControlChannel 内部清缓存并上报原因，无需再处理。
    return;
  }
  try {
    channel.stream.end();
  } catch (error) {
    try {
      channel.stream.kill();
    } catch {
      // best-effort：流已不可写也不能让释放路径抛错。
    }
    log.warn('remote Codex control channel end failed; killed the stream instead', {
      remoteHostId,
      error: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  log.info('remote Codex control channel released', { remoteHostId });
}

/**
 * 应用退出 / 账号边界：释放所有仍缓存在进程内的远端 Codex 控制通道（含仅通过
 * capability 探针打开、尚未创建数据面 transport 的 `mcpr:` 通道）。
 */
export async function releaseAllTunnelCodexControlChannels(): Promise<number> {
  const hostIds = [...channels.keys()];
  if (hostIds.length === 0) return 0;
  await Promise.allSettled(hostIds.map((hostId) => releaseTunnelCodexControlChannel(hostId)));
  return hostIds.length;
}

/**
 * Verify the exact remote capability runtime before a workflow reports a tunnel-hosted Codex
 * target as ready. The hello handshake enforces protocol/bundle compatibility and capability
 * MCP presence.
 */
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

/** Drop a session binding and release the daemon's matching bundle reference. */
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
  /** 完整隧道身份(`mcpr:<id>` / `psb:<sessionId>`),同时作为控制通道缓存键与归因标签。 */
  remoteHostId: string;
  /**
   * 远端 app-server 的工作目录。
   *
   * 只有 MCPRouter 能回答(MCPR 实例记录里带 `workingDir`);PSB 远程工作区的目录由 PSB 会话
   * 决定,Cindy 侧的 `workingDir` 是虚拟路径,**不得**当远端路径下发(见
   * `shared/psb-remote-workspace.ts` 文件头第 3 条约束)。缺省 = 让远端 runtime 用会话自己的
   * 工作区(`codex-bridge` 的 header `cwd?` 是可选字段)。
   */
  cwd?: string;
  /**
   * Host 已解析的 route 素材(见 `remote-codex-route.ts`)。缺省 = 保持历史网关装配
   * (`xd` gateway key + `buildCodexGatewayBaseUrl()`);显式 Provider route 走唯一的
   * `cindy_gateway` provider 块 + bridge `env` 注入。
   */
  route?: RemoteCodexRouteMaterial;
  openControlStream: (bundleVersion?: string, signal?: AbortSignal) => Promise<ExecStreamHandle>;
  /**
   * host-egress route 的远端 loopback 代理地址（`http://127.0.0.1:<port>/<handle>/v1`）。
   *
   * 由 transport 在打开 egress 隧道并收到 `ready` 后传入；非 host-egress route 忽略。
   * 不得把控制端 endpoint / token 塞进这个值。
   */
  egressEndpoint?: string;
}

/** capability MCP server 的 `-c` 参数;gateway 与显式 Provider route 共用。 */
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

/**
 * 在任意 agent-tunnel 上构建 Codex bridge spawn header(与 MCPRouter 同一套步骤)。
 *
 * 步骤:取控制通道(`mode=cc-mgr`)→ hello 自报的 capability MCP → 把「route 的 endpoint /
 * key / header + capability token」装进首行 header。远端只拿 key,不拿 OAuth。
 *
 * route 来源(`docs/dev-rules/remote-model-route.md` §4):
 *   - 缺省 / `authKind='gateway-key'`:既有网关装配,key 走 `XDT_CODEX_API_KEY`;
 *   - `authKind='api-key'`:只声明 `cindy_gateway` 一个 provider 块,key 走
 *     `XDT_CODEX_ROUTE_API_KEY`,额外 header 走 `http_headers` / `env_http_headers`。
 *
 * **任何 key 都只进 `env`,不进 `extraArgs`**(bridge 会打印完整 args,远端 `ps` 可见)。
 */
export async function buildTunnelRemoteCodexBridgeHeader(
  input: TunnelCodexBridgeHeaderInput,
): Promise<MekaCodexBridgeStartup> {
  const route = input.route;
  // 无 route 的历史路径:先校验网关 key,缺失时不打开控制通道(避免无谓隧道)。
  const gatewayKey = route ? null : readClaudeApiKey();
  if (!route && !gatewayKey) {
    throw new Error(
      '[REMOTE_CODEX_GATEWAY_KEY_REQUIRED] Remote Codex Worker requires an AI Gateway API key',
    );
  }

  const { hello, bundleVersion, isCurrent } = await getControlChannel({
    remoteHostId: input.remoteHostId,
    openControlStream: input.openControlStream,
  }, input.signal);
  return {
    header: buildMekaTunnelCodexSpawnHeader(input, gatewayKey, hello),
    bundleVersion,
    isControlChannelCurrent: isCurrent,
  };
}

function buildMekaTunnelCodexSpawnHeader(
  input: TunnelCodexBridgeHeaderInput,
  gatewayKey: string | null,
  hello: HelloResult,
): CodexBridgeSpawnHeader {
  const { route } = input;
  const capabilityToken = hello.capabilityMcpToken!;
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
        // gateway route 的 endpoint 由 Host 解析(等于 buildCodexGatewayBaseUrl())。
        ...buildCodexProxySpawnArgs(
          route ? route.endpoint : buildCodexGatewayBaseUrl(),
          'env-key',
        ),
        ...buildCapabilityMcpArgs(hello),
      ],
    };
  }

  // 订阅 OAuth：远端只拿到 loopback egress 地址 + 一个**占位** env_key；真实 token
  // 由控制端在 framed dispatch 时注入。地址没就绪时 fail closed，不把上游 endpoint
  // 或任何凭证塞进 spawn。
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
        ...buildCapabilityMcpArgs(hello),
      ],
    };
  }

  return {
    ...common,
    env: {
      [CODEX_ROUTE_API_KEY_ENV]: route.apiKey ?? '',
      // envHeaders 指向的环境变量名 → header 值;值只在 bridge env,不进 args。
      ...(route.envValues ?? {}),
      [CODEX_MCP_TOKEN_ENV]: capabilityToken,
    },
    extraArgs: [
      ...buildCodexRouteSpawnArgs(route),
      ...buildCapabilityMcpArgs(hello),
    ],
  };
}

/**
 * Remote Codex is deliberately gateway-key only when the Host did not resolve a route.
 * Desktop OAuth state and its loopback proxy are never copied to another machine; an
 * explicit Provider route (organization BYOK / user API key) is materialized by the Host
 * and passed through {@link buildTunnelRemoteCodexBridgeHeader}.
 */
export async function buildRemoteCodexBridgeHeader(
  instanceId: string,
  route?: RemoteCodexRouteMaterial,
  egressEndpoint?: string,
  signal?: AbortSignal,
): Promise<MekaCodexBridgeStartup> {
  signal?.throwIfAborted();
  const target = (await getMekaRouterService().listInstances()).find(
    // `instanceId` here is parsed from `mcpr:<remoteHostId>`. The host ID is
    // built from the API record's stable `id`, not its display/name field.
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
}
