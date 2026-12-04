/**
 * remote-codex-route —— 远端 Codex(`psb:` / `mcpr:`)的 Host 侧路由 materialization。
 *
 * 远端 app-server 只接受**进程级** `model_provider` 配置,没有本地 loopback proxy 那种
 * 「按请求换 upstream / 换鉴权」的能力。因此远端会话要用哪个 endpoint、哪份 key、哪些
 * header,必须在 spawn 前由 Host 解析好,只把不透明 handle(`routeKey` + `credentialMode`)
 * 交给 maker-core;真正的 endpoint / key / header 留在本进程内存里,由
 * {@link readRemoteCodexRouteMaterial} 在构造 bridge 首行时取回。
 *
 * 解析规则见 `docs/dev-rules/remote-model-route.md` §3.2:
 *   - `xd` / 未显式选来源 → 本机 AI Gateway key + `buildCodexGatewayBaseUrl()`;缺 key 直接
 *     类型化报错,不把未鉴权请求打到网关;
 *   - 显式 Provider → 只接受可被远端 Codex Responses 直接表达的来源(组织 BYOK / 用户
 *     API key);订阅 OAuth、`openai-chat` 本地桥、requestPath / modelIdRewrite、loopback
 *     与用户自定义 header 一律在启动前拒绝。这些来源不是"没实现",而是必须先由控制端
 *     (本机)代理;把远端拿不到的 OAuth/header 硬塞进 spawn 会绕过撤销与归属边界,见
 *     `docs/dev-rules/remote-model-route.md` §2.1;
 *   - 内置 Cindy Meka 在两条隧道 transport(`psb:` / `mcpr:`)上直接表达,但凭据是
 *     PSB 签发的短期 supply key,不落 handle:PSB 走本人会话/占用校验;MCPR 改用
 *     「本机 owner 作用域 + 本会话 + 精确型号/档位 + 供给租约」,不复制 PSB 的占用语义。
 *     租约失效会 abort 已建立的 transport,不再发送后续帧;
 *   - `routeKey` 只含不可逆摘要,不含明文 key。普通 route 不含 model(同一 endpoint/key 下
 *     可复用远端 host);内置 Cindy Meka 分支的 routeKey 固定含 session／remoteHost／model／
 *     lease revision,换模型必须重建远端任务。
 *
 * 该模块只处理隧道 transport(`psb:` / `mcpr:`);SSH 与本地返回 `null`,沿用它们自己的
 * `CODEX_HOME` / 本机登录态。
 */

import { createHash } from 'node:crypto';

import type { ProviderView } from '@cindy/model-providers';
import type { RemoteCodexRouteHandle, RemoteCodexRouteInput } from '@cindy/maker-core';
import { isLoopbackProviderUrl, isModelDisabled, isProviderDisabled } from '@cindy/model-providers';

import {
  parsePsbRemoteHostId,
  psbSessionNeedsRebind,
  psbWorkspaceWritable,
  type PsbSessionStatusResult,
} from '../../shared/psb-remote-workspace.js';
import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { isDeviceLinkInvoke } from '../device-link/invoke-context.js';
import { mekaObject } from '../meka-psb/mekaPsbModelAccess.js';
import { remoteCodexProviderAvailability } from '../../shared/remoteCodexAvailability.js';
import type {
  RemoteCodexOauthEgressSupport,
  RemoteCodexProviderUnavailableReason,
} from '../../shared/remoteCodexAvailability.js';
import { getActiveCatalog } from './active-catalog.js';
import { readClaudeApiKey } from './auth-adapters.js';
import { buildCodexGatewayBaseUrl, CODEX_OAUTH_UPSTREAM } from './codex-gateway-config.desktop.js';
import { readModelDisableOverrides } from './model-disable-store.js';
import {
  getProviderRouteCredentialRevision,
  hasCustomProviderKey,
  inferProviderIdForModel,
  isProviderRouteMutationInProgress,
  resolveProviderRouteDecision,
} from './provider-route.js';
import { classifyRemoteSessionTransport } from './remote-session-routing.js';
import { getMekaManagedSupply, isMekaManagedProvider, mekaEffortMetadata, mekaResponsesBaseUrl } from './meka-model-provider.js';
import { MEKA_MODEL_SUPPLY_SOURCE_ID } from './meka-model-supply.js';
import { getPsbSessionStatusStore } from './psb-session-status.js';

const CODEX_AGENT = 'codex' as const;

/** 上限只为约束常驻内存;命中 256 条时按插入顺序淘汰最旧一条(简单 LRU)。 */
const MAX_ROUTE_MATERIALS = 256;

/** Host 侧真正下发给 codex bridge 的 route 素材;只在主进程内存,绝不进 handle / 日志。 */
export interface RemoteCodexRouteMaterial {
  /** 与 `RemoteCodexRouteHandle.routeKey` 相同的不可逆指纹。 */
  routeKey: string;
  credentialMode: 'gateway-key' | 'provider-oauth';
  authKind: 'gateway-key' | 'api-key' | 'host-egress';
  endpoint: string;
  /** gateway / api-key route 的 key；host-egress 不携带（token 只在 egress 闭包里现取）。 */
  apiKey?: string;
  /**
   * 非密钥 header(字面值)。值可以进 codex `-c` 参数,但仍不得出现在 bridge 日志里。
   * header 名保持 Host 解析出的原始大小写。
   */
  httpHeaders?: Record<string, string>;
  /**
   * 密钥类 header 的「header 名 → 环境变量名」映射;它只声明引用关系,值在
   * {@link envValues}。远端 codex 从 env 读该 header,值不进 argv(`ps` 可见)。
   */
  envHeaders?: Record<string, string>;
  /** `envHeaders` 指向的环境变量名 → header 值。只在 bridge 首行 `env` 内下发。 */
  envValues?: Record<string, string>;
  /**
   * 订阅 OAuth 的控制端 egress route。
   *
   * `endpoint` / `apiKey` 在这里都不是有效上游：远端只拿到 egress 隧道启动后返回的
   * loopback 地址；token 只在 `remote-codex-egress` 的闭包里现取，永不下发。
   */
  egress?: {
    providerId: string;
    model: string;
    /** 固定的订阅上游基址；egress 只允许向它发请求。 */
    upstream: string;
    remoteHostId: string;
    sessionId: string;
    /** 解析时的 owner 作用域；每次 dispatch 前复核，变化即拒绝。 */
    ownerScope: string;
    credentialRevision: number;
  };
  /**
   * 内置 Cindy Meka 的租约绑定(两条隧道 transport 共用同一形状)。
   *
   * `assertWrite` 在每次 wire 写入前重新核对供给租约、owner 作用域、所选型号与档位;
   * `signal` abort(租约轮换 / 到期 / owner 切换)时 transport 关闭,不再发送后续帧。
   */
  mekaLease?: {
    remoteHostId: string;
    transport: 'psb' | 'mcpr';
    signal: AbortSignal;
    assertWrite(line?: string): void;
  };
}

/** routeKey → material。只用 map 的插入顺序做最简 LRU,进程重启后重新解析。 */
const routeMaterials = new Map<string, RemoteCodexRouteMaterial>();
const mekaLeaseRevisions = new WeakMap<AbortSignal, number>();
let mekaNextLeaseRevision = 0;

/** 测试隔离:清空 material 缓存(仅测试使用)。 */
export function resetRemoteCodexRouteCacheForTests(): void {
  routeMaterials.clear();
}

/**
 * 解析本次远端 Codex 会话的 route。
 *
 * 返回 `null` 表示这个远端身份不归本模块处理(SSH / local),由既有路径继续。
 * 抛错表示来源在远端不可表达:调用方应在启动 / 切模型前把类型化错误直接交给用户。
 */
export async function resolveRemoteCodexRoute(
  input: RemoteCodexRouteInput,
): Promise<RemoteCodexRouteHandle | null> {
  const transport = classifyRemoteSessionTransport(input.remoteHostId);
  // 归一化一次再判:显式来源可能是 `" meka "` 这类带空白的输入,前后两处必须用同一个值,
  // 否则会先命中 Meka 分支、再被未 trim 的字符串比较误拒。
  const providerId = input.providerId?.trim() || null;
  if (transport !== 'local' && providerId && mekaManagedRouteSelected(providerId)) {
    if (transport !== 'psb' && transport !== 'mcpr') throw mekaRouteUnavailable(transport);
    // mekaManagedRouteSelected 已经要求精确来源 id;两条隧道 transport 各用自己的准入:
    // PSB 校验本人会话/占用,MCPR 校验 owner 作用域 + 本会话 + 租约,互不复制。
    const material = transport === 'psb'
      ? await materializeMekaPsbRoute(input)
      : await materializeMekaMcprRoute(input);
    rememberRouteMaterial(material);
    return { routeKey: material.routeKey, credentialMode: material.credentialMode, mekaExactModel: true };
  }
  if (transport !== 'psb' && transport !== 'mcpr') return null;

  // 未显式指定来源时按模型的唯一归属推断；推断不出仍回落网关（gateway route 是
  // 历史默认）。显式来源一律以用户选择为准，不在这里改写。
  const resolvedProviderId = providerId || inferProviderIdForModel(input.model, CODEX_AGENT);
  if (resolvedProviderId && mekaManagedRouteSelected(resolvedProviderId)) {
    // 内置 Cindy Meka 只认显式选择:推断出 Meka 时不静默接管远端 host。
    throw mekaRouteUnavailable(transport);
  }
  const material =
    resolvedProviderId === null || resolvedProviderId === 'xd'
      ? materializeGatewayRoute()
      : await materializeProviderRoute(input, resolvedProviderId);

  rememberRouteMaterial(material);
  return { routeKey: material.routeKey, credentialMode: material.credentialMode };
}

/**
 * 取回 Host 内存里的 route 素材。正常生命周期里 handle 与 material 同生共死;缺失时给出
 * 明确、可行动且不含密钥的错误(进程重启 / 缓存被淘汰后旧 handle 不再可用)。
 */
export function readRemoteCodexRouteMaterial(
  handle: RemoteCodexRouteHandle,
  remoteHostId?: string,
): RemoteCodexRouteMaterial {
  const material = routeMaterials.get(handle.routeKey);
  if (!material) {
    throw new Error(
      `[REMOTE_CODEX_ROUTE_NOT_MATERIALIZED] remote Codex route material "${handle.routeKey}" is not available in this host process; start the remote task again`,
    );
  }
  if (material.credentialMode !== handle.credentialMode) {
    throw new Error(
      `[REMOTE_CODEX_ROUTE_NOT_MATERIALIZED] remote Codex route material "${handle.routeKey}" has a different credential mode; start the remote task again`,
    );
  }
  if (material.mekaLease) {
    if (remoteHostId !== material.mekaLease.remoteHostId || handle.mekaExactModel !== true) throw mekaRouteUnavailable();
    material.mekaLease.assertWrite();
  }
  // 命中即刷新 LRU 顺序(仍不改变内容)。
  routeMaterials.delete(material.routeKey);
  routeMaterials.set(material.routeKey, material);
  return material;
}

export function mekaManagedRouteSelected(providerId: string): boolean {
  return providerId === MEKA_MODEL_SUPPLY_SOURCE_ID &&
    isMekaManagedProvider(getActiveCatalog().providers.find(provider => provider.id === providerId));
}

/**
 * 瞬时不可用:租约/供给还没就绪、正在重领,或 PSB 会话状态这一刻读不到。
 * 复用既有可重试标记 `[REMOTE_PROVIDER_UPDATING]`(sessionCreateHandler 会转成
 * REMOTE_PROVIDER_UPDATING,界面提示稍后重试),不自造新错误码。
 */
function mekaRouteTransient(reason: string): Error {
  return providerUpdating(MEKA_MODEL_SUPPLY_SOURCE_ID, reason);
}

/** 永久不可用:来源/transport/身份/工作区/型号与档位在远端不可表达。 */
function mekaRouteUnavailable(transport?: 'psb' | 'mcpr' | 'ssh' | 'local'): Error {
  if (transport === 'psb') {
    return providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'requires explicit selection, a current connection, and your own occupied PSB Codex workspace');
  }
  if (transport === 'mcpr') {
    return providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'requires explicit selection, a current connection, and one of your own running MCPRouter Codex instances');
  }
  return providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'requires explicit selection, a tunnel transport, and a current Cindy Meka connection');
}

/**
 * MCPR 上 Meka 的「owner / app-session / model」租约:
 *
 * - **owner**:本机已登录的 Cindy owner 作用域(`activeOwnerScopeKey()`,含 owner 代次)
 *   + 供给自身的 PSB 身份租约;二者任一变化都视为租约轮换,当前连接必须重建。
 * - **app-session**:`sessionId` 参与 routeKey,handle 不能跨会话复用。
 * - **model**:精确型号 + 生效档位只在当前供给目录内;写前逐帧复核。
 *
 * 不复制 PSB 的 occupancy 语义:PSB 会话记录不存在于 MCPR,占用不是这里的身份事实。
 */
function currentMekaLease(): {
  supply: NonNullable<ReturnType<typeof getMekaManagedSupply>>;
  signal: AbortSignal;
  ownerScope: string;
} {
  const supply = getMekaManagedSupply();
  const signal = supply?.readCredentialSignal();
  if (!supply || !signal) throw mekaRouteTransient('has no current credential lease');
  if (signal.aborted) throw mekaRouteTransient('credential lease is being renewed');
  if (isAppSessionBoundaryPending()) throw mekaRouteTransient('is changing the signed-in session');
  return { supply, signal, ownerScope: activeOwnerScopeKey() };
}

/** 写前 / 取 key 前的统一租约与目录复核(两条 transport 共用)。 */
function createMekaRouteGuard(
  input: RemoteCodexRouteInput,
  lease: ReturnType<typeof currentMekaLease>,
  transport: 'psb' | 'mcpr',
): (effort?: unknown) => void {
  return (effort?: unknown) => {
    if (isDeviceLinkInvoke()) throw mekaRouteUnavailable(transport);
    if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== lease.ownerScope) {
      throw mekaRouteTransient('owner session changed');
    }
    if (lease.signal.aborted || getMekaManagedSupply() !== lease.supply ||
        lease.supply.readCredentialSignal() !== lease.signal || !mekaManagedRouteSelected(MEKA_MODEL_SUPPLY_SOURCE_ID)) {
      throw mekaRouteTransient('is reconnecting or its credential lease changed');
    }
    const snapshot = lease.supply.readSnapshot();
    if (snapshot.state !== 'ready') throw mekaRouteTransient('is still connecting');
    const model = snapshot.models.find(candidate => candidate.id === input.model);
    const access = readModelDisableOverrides();
    if (!model || isProviderDisabled(access, MEKA_MODEL_SUPPLY_SOURCE_ID) ||
        isModelDisabled(access, MEKA_MODEL_SUPPLY_SOURCE_ID, input.model)) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'does not offer the selected Codex model');
    }
    if (effort != null && effort !== '' &&
        !mekaEffortMetadata(model, getActiveCatalog().modelRegistry).efforts.some(value => value === effort)) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'does not offer the selected reasoning effort');
    }
  };
}

/**
 * supply 回包的 endpoint 必须是远端可达的 HTTPS origin:loopback / localhost / 0.0.0.0 在
 * 远端一定不可达。URL 保留尾点(`https://localhost../v1` 的 hostname 是 `localhost..`);
 * 只去一个尾点会残留 `localhost.` 而绕过本地判定。归一化去全部尾点,再重建一个只含 host
 * 的 HTTPS URL 复用共享 loopback 判据(`isLoopbackProviderUrl` 自己不归一化尾点)。
 */
function mekaRouteEndpoint(credentials: { baseUrl: string }, transport: 'psb' | 'mcpr'): URL {
  const endpoint = mekaResponsesBaseUrl(credentials.baseUrl);
  const hostname = endpoint?.hostname.replace(/\.+$/, '') ?? '';
  if (!endpoint || !hostname || hostname === 'localhost' || hostname.endsWith('.localhost') ||
      hostname === '0.0.0.0' || hostname === '[::]' ||
      hostname.startsWith('[::ffff:') || isLoopbackProviderUrl(`https://${hostname}/`)) {
    throw mekaRouteUnavailable(transport);
  }
  return endpoint;
}

/** 每个 supply 租约一个单调 revision;租约换新 → routeKey 变 → 远端任务必须重建。 */
function mekaLeaseRevision(signal: AbortSignal): number {
  let revision = mekaLeaseRevisions.get(signal);
  if (revision === undefined) {
    revision = ++mekaNextLeaseRevision;
    mekaLeaseRevisions.set(signal, revision);
  }
  return revision;
}

/** 写前逐帧校验型号 / 档位;跨型号直接拒绝该回合(fail-closed),与 PSB 同口径。 */
function createMekaWriteAssertion(
  input: RemoteCodexRouteInput,
  transport: 'psb' | 'mcpr',
  assertCurrent: (effort?: unknown) => void,
): (line?: string) => void {
  return (line) => {
    assertCurrent();
    if (line === undefined) return;
    let request;
    try { request = mekaObject(JSON.parse(line)); }
    catch { throw mekaRouteUnavailable(transport); }
    const params = mekaObject(request?.method && request.params);
    if (!params) return;
    const plan = mekaObject(mekaObject(params.collaborationMode)?.settings);
    if ((request?.method === 'turn/start' && params.model !== input.model) ||
        (params.model != null && params.model !== input.model) ||
        (plan && plan.model !== input.model)) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'does not offer the selected Codex model');
    }
    assertCurrent(params.effort);
    assertCurrent(params.reasoningEffort);
    if (plan) assertCurrent(plan.reasoning_effort);
  };
}

/** MCPR 目标实例是否仍是本账号下 running/supported 的实例(生产默认经 routerService)。 */
export type RemoteCodexMcprInstanceState = 'available' | 'unavailable' | 'unknown';
type RemoteCodexMcprInstanceReader = (instanceId: string) => Promise<RemoteCodexMcprInstanceState>;
let mcprInstanceReaderOverride: RemoteCodexMcprInstanceReader | undefined;

/** 测试隔离:注入 MCPRouter 实例读取器(生产走 `getMekaRouterService().listInstances()`)。 */
export function setRemoteCodexMcprInstanceReaderForTests(
  reader: RemoteCodexMcprInstanceReader | undefined,
): void {
  mcprInstanceReaderOverride = reader;
}

async function readMcprInstanceState(instanceId: string): Promise<RemoteCodexMcprInstanceState> {
  if (mcprInstanceReaderOverride) return mcprInstanceReaderOverride(instanceId);
  try {
    // 动态 import:本模块的单测不装载 electron/meka-settings 的完整模块图。
    const { getMekaRouterService } = await import('../meka-settings/ipc.js');
    const instance = (await getMekaRouterService().listInstances())
      .find(candidate => candidate.id === instanceId);
    return instance?.supported && instance.available ? 'available' : 'unavailable';
  } catch {
    // 读不到实例列表(未登录 / Router 不可达)≠ 实例被销毁;给可重试分类。
    return 'unknown';
  }
}

async function materializeMekaPsbRoute(input: RemoteCodexRouteInput): Promise<RemoteCodexRouteMaterial> {
  const psbSessionId = parsePsbRemoteHostId(input.remoteHostId);
  if (!psbSessionId || !input.sessionId || isDeviceLinkInvoke()) throw mekaRouteUnavailable('psb');
  const lease = currentMekaLease();
  const assertCurrent = createMekaRouteGuard(input, lease, 'psb');
  assertCurrent(input.mekaSelectedEffort);
  let status: PsbSessionStatusResult | null;
  try {
    status = await getPsbSessionStatusStore()?.readMekaSessionForCredential(psbSessionId) ?? null;
  } catch {
    // 读失败 / 超时不是「会话已死」的判定:本轮无法确认远端身份,给可重试分类。
    throw mekaRouteTransient('could not read its PSB session status');
  }
  assertCurrent(input.mekaSelectedEffort);
  if (!status) throw mekaRouteTransient('could not read its PSB session status');
  const { session, workspace } = status;
  const occupancy = workspace.occupancy;
  // session.status 为 null = PSB 下发了 Cindy 还不认识的状态词:共享契约按「未知」处理
  // (psbSessionNeedsRebind(null) === false),不能当终态拒绝;真正失效的会话会在建隧道时
  // 以 [PSB_SESSION_STOPPED] 等可行动失败报出。只有终态才在准入这里拒绝。
  if (session.id !== psbSessionId || session.workspaceId !== workspace.id || session.clientId !== workspace.clientId ||
      session.agentKind !== CODEX_AGENT || psbSessionNeedsRebind(session.status) ||
      !occupancy.occupied || !occupancy.byMe || !occupancy.personId || occupancy.personId !== session.createdBy.personId ||
      !psbWorkspaceWritable(workspace).ok) {
    throw mekaRouteUnavailable('psb');
  }

  const credentials = lease.supply.readCredentials();
  if (!credentials) throw mekaRouteTransient('credential lease changed while preparing the route');
  const endpoint = mekaRouteEndpoint(credentials, 'psb');
  const revision = mekaLeaseRevision(lease.signal);
  return {
    routeKey: digest(JSON.stringify([MEKA_MODEL_SUPPLY_SOURCE_ID, input.sessionId, input.remoteHostId, input.model, revision])),
    credentialMode: 'provider-oauth',
    authKind: 'api-key',
    endpoint: endpoint.href,
    get apiKey() {
      assertCurrent();
      const current = lease.supply.readCredentials();
      if (!current) throw mekaRouteTransient('credential lease changed while preparing the route');
      return current.apiKey;
    },
    mekaLease: {
      remoteHostId: input.remoteHostId,
      transport: 'psb',
      signal: lease.signal,
      assertWrite: createMekaWriteAssertion(input, 'psb', assertCurrent),
    },
  };
}

/**
 * MCPR 上的 Cindy Meka:复用 supply 的 endpoint/key,但不借用 PSB 会话占用断言。
 *
 * 准入事实全部来自本进程:显式选择 + 当前 supply 租约 + owner 作用域 + 本会话 + 精确
 * 型号/档位 + 目标实例仍是本账号下 running/supported 的 MCPRouter 实例。Key 只留在
 * material 的 getter 里,不进 handle/routeKey/错误;租约 abort 时 transport 关闭。
 */
async function materializeMekaMcprRoute(input: RemoteCodexRouteInput): Promise<RemoteCodexRouteMaterial> {
  const mcprInstanceId = parseMcprRemoteHostId(input.remoteHostId);
  if (!mcprInstanceId || !input.sessionId || isDeviceLinkInvoke()) throw mekaRouteUnavailable('mcpr');
  const lease = currentMekaLease();
  const assertCurrent = createMekaRouteGuard(input, lease, 'mcpr');
  assertCurrent(input.mekaSelectedEffort);

  const instanceState = await readMcprInstanceState(mcprInstanceId);
  if (instanceState === 'unavailable') throw mekaRouteUnavailable('mcpr');
  if (instanceState === 'unknown') throw mekaRouteTransient('could not confirm its MCPRouter instance');
  assertCurrent(input.mekaSelectedEffort);

  const credentials = lease.supply.readCredentials();
  if (!credentials) throw mekaRouteTransient('credential lease changed while preparing the route');
  const endpoint = mekaRouteEndpoint(credentials, 'mcpr');
  const revision = mekaLeaseRevision(lease.signal);
  return {
    routeKey: digest(JSON.stringify([MEKA_MODEL_SUPPLY_SOURCE_ID, input.sessionId, input.remoteHostId, input.model, revision])),
    credentialMode: 'provider-oauth',
    authKind: 'api-key',
    endpoint: endpoint.href,
    get apiKey() {
      assertCurrent();
      const current = lease.supply.readCredentials();
      if (!current) throw mekaRouteTransient('credential lease changed while preparing the route');
      return current.apiKey;
    },
    mekaLease: {
      remoteHostId: input.remoteHostId,
      transport: 'mcpr',
      signal: lease.signal,
      assertWrite: createMekaWriteAssertion(input, 'mcpr', assertCurrent),
    },
  };
}

/** `xd` / 未显式选来源:保持既有网关装配,只改由 route 生成。 */
function materializeGatewayRoute(): RemoteCodexRouteMaterial {
  const apiKey = readClaudeApiKey();
  if (!apiKey) {
    throw new Error(
      '[REMOTE_CODEX_GATEWAY_KEY_REQUIRED] Remote Codex sessions need this desktop\'s AI Gateway key; sign in or pick an API-key Provider for the remote session',
    );
  }
  const endpoint = buildCodexGatewayBaseUrl();
  return {
    routeKey: buildRouteKey({
      providerId: 'xd',
      endpoint,
      authKind: 'gateway-key',
      apiKey,
      credentialRevision: 0,
    }),
    credentialMode: 'gateway-key',
    authKind: 'gateway-key',
    endpoint,
    apiKey,
  };
}

/** 显式 Provider:只把远端 Codex Responses 能直接表达的来源翻成 route。 */
async function materializeProviderRoute(
  input: RemoteCodexRouteInput,
  providerId: string,
): Promise<RemoteCodexRouteMaterial> {
  // mutation 窗口先于「无路由」判:解析器在窗口内也返回 null,但真实状态是「凭证正在
  // 更新,稍后重试」,报不支持会误导(与远端 Claude 同口径)。
  if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);

  const provider = getActiveCatalog().providers.find((candidate) => candidate.id === providerId);
  if (!provider) {
    throw providerUnsupported(providerId, 'is not available in this desktop catalog');
  }
  const routing = provider.routing[CODEX_AGENT];
  if (!routing) {
    throw providerUnsupported(providerId, 'has no Codex route on this desktop');
  }
  // 订阅 OAuth：token 永不下发。只有目标 transport 明确声明 `mode=host-egress`
  // （远端 runtime 广告能力）时才物化成控制端 egress route；否则类型化拒绝。
  if (provider.auth?.method === 'oauth') {
    return await materializeOauthEgressRoute(input, providerId, provider);
  }
  if (routing.disabled) {
    throw providerUnsupported(providerId, 'route is disabled; update or re-enable it first');
  }
  const hasApiKey = hasCustomProviderKey(providerId, CODEX_AGENT);
  // 缺 key 时 `buildRouteDecision` 会给出哑 Bearer(让上游 401),那在本地是安全兜底,
  // 在远端却等于把「未配置凭证」伪装成可启动。启动前 fail closed,报可行动的 unsupported。
  if (!hasApiKey) {
    // 凭证轮换窗口内 hasCustomProviderKey 也会返回 false;报 UPDATING 更准确。
    if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);
    throw providerUnsupported(
      providerId,
      'has no API key stored on this desktop; connect or repair the Provider first',
    );
  }
  // Single expressibility predicate also used by the model picker projection (P2).
  // Host remains the final authority: a false result rejects startup instead of falling
  // back to the gateway identity and emitting a cross-source 403.
  const availability = remoteCodexProviderAvailability({
    providerId,
    provider,
    model: input.model,
    endpoint: routing.upstream,
    hasApiKey: true,
  });
  if (!availability.ok) {
    throw providerAvailabilityError(providerId, availability.reason);
  }

  const resolved = await resolveProviderRouteDecision(
    providerId,
    CODEX_AGENT,
    readClaudeApiKey(),
    input.model,
    input.sessionId,
  );
  if (!resolved) {
    // TOCTOU:resolver 自身也会在 mutation 窗口内返回 null;窗口刚开启时报 UPDATING 更准确。
    if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);
    throw providerUnsupported(providerId, 'has no Codex route for the selected model');
  }
  if (resolved.routing.disabled) {
    throw providerUnsupported(providerId, 'route is disabled; update or re-enable it first');
  }

  const decision = resolved.decision;
  if (!decision || decision.localHandler) {
    if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);
    throw providerUnsupported(providerId, 'route did not resolve to remote-usable credentials');
  }
  const endpoint = decision.upstreamOverride?.trim();
  if (!endpoint) {
    throw providerUnsupported(providerId, 'route did not resolve an upstream endpoint');
  }
  // Re-run the matrix with the final model-level route and resolved endpoint; requestPath /
  // model-interface can be model-scoped and differ from the provider-level descriptor.
  const resolvedAvailability = remoteCodexProviderAvailability({
    providerId,
    provider,
    model: input.model,
    endpoint,
    hasApiKey: true,
  });
  if (!resolvedAvailability.ok) {
    throw providerAvailabilityError(providerId, resolvedAvailability.reason);
  }
  if (isLoopbackProviderUrl(endpoint)) {
    throw providerLocalOnly(
      providerId,
      'points at this host\'s loopback, which the remote machine cannot reach',
    );
  }

  const headers = { ...(decision.headerOverride ?? {}) };
  const authorizationName = Object.keys(headers).find(
    (name) => name.toLowerCase() === 'authorization',
  );
  const authorization = authorizationName ? headers[authorizationName] : undefined;
  const bearer = authorization ? /^\s*Bearer\s+(.+)$/i.exec(authorization) : null;
  const apiKey = bearer?.[1]?.trim();
  if (!authorizationName || !apiKey) {
    throw providerUnsupported(
      providerId,
      'route did not resolve a Bearer API key; remote Codex cannot authenticate this source',
    );
  }
  delete headers[authorizationName];

  // Enterprise BYOK 要求固定 `originator: cindy`(由路由描述符声明),它是非密钥头,
  // 可以走字面 `http_headers`。其余未知头一律走 env,避免值进入 argv。
  // 头名/值里的 CR/LF 会截断或注入额外头/TOML 结构,入 material 前统一压成单行。
  const httpHeaders: Record<string, string> = {};
  const envHeaders: Record<string, string> = {};
  const envValues: Record<string, string> = {};
  for (const name of Object.keys(headers).sort()) {
    const value = headers[name];
    if (value === undefined) continue;
    const safeName = sanitizeHeaderText(name);
    const safeValue = sanitizeHeaderText(value);
    if (!safeName || !safeValue) continue;
    if (
      routing.forceCindyCodexOriginator === true
      && safeName.toLowerCase() === 'originator'
    ) {
      httpHeaders[safeName] = safeValue;
      continue;
    }
    const envName = `XDT_CODEX_HDR_${Object.keys(envHeaders).length}`;
    envHeaders[safeName] = envName;
    envValues[envName] = safeValue;
  }

  const credentialRevision = getProviderRouteCredentialRevision(providerId);
  return {
    routeKey: buildRouteKey({
      providerId,
      endpoint,
      authKind: 'api-key',
      apiKey,
      httpHeaders,
      envHeaders,
      envValues,
      credentialRevision,
    }),
    credentialMode: 'provider-oauth',
    authKind: 'api-key',
    endpoint,
    apiKey,
    ...(Object.keys(httpHeaders).length > 0 ? { httpHeaders } : {}),
    ...(Object.keys(envHeaders).length > 0 ? { envHeaders, envValues } : {}),
  };
}

/**
 * 远端 runtime 是否能把 Responses 请求转回控制端（`agent-tunnel mode=host-egress`）。
 *
 * 能力来自 tunnel 目标自身，不由 Cindy 版本推断：
 *   - MCPR：server 把 runtime `/health` 的 `hostEgress` 合并进实例行（加性字段）；
 *     读不到实例 / 字段缺失 = `unknown`（可重试），明确 `false` = `unsupported`。
 *   - PSB：现网 remote-client 尚未实现本 mode，恒 `unsupported`；实现时只需在同一
 *     会话状态 DTO 里广告能力，本函数加一条读取。
 */
type RemoteCodexOauthEgressSupportReader = (
  transport: 'psb' | 'mcpr',
  remoteHostId: string,
) => Promise<RemoteCodexOauthEgressSupport>;
let oauthEgressSupportOverride: RemoteCodexOauthEgressSupportReader | undefined;

/** 测试隔离：注入远端 egress 能力读取器。 */
export function setRemoteCodexOauthEgressSupportForTests(
  reader: RemoteCodexOauthEgressSupportReader | undefined,
): void {
  oauthEgressSupportOverride = reader;
}

export async function readRemoteCodexOauthEgressSupport(
  transport: 'psb' | 'mcpr',
  remoteHostId: string,
): Promise<RemoteCodexOauthEgressSupport> {
  if (oauthEgressSupportOverride) return oauthEgressSupportOverride(transport, remoteHostId);
  if (transport === 'psb') return 'unsupported';
  const instanceId = parseMcprRemoteHostId(remoteHostId);
  if (!instanceId) return 'unsupported';
  try {
    // 动态 import：本模块单测不装载 electron/meka-settings 的完整模块图。
    const { getMekaRouterService } = await import('../meka-settings/ipc.js');
    const instance = (await getMekaRouterService().listInstances())
      .find(candidate => candidate.id === instanceId);
    if (!instance || !instance.supported || !instance.available) return 'unsupported';
    return instance.capabilities?.hostEgress === true ? 'supported' : 'unknown';
  } catch {
    // 读不到实例列表（未登录 / Router 不可达）≠ 能力不存在；给可重试分类。
    return 'unknown';
  }
}

/**
 * 订阅 OAuth route 的物化：**不复制任何 token**，只冻结远端 egress 需要的元数据。
 *
 * 真正的 access token 由 `remote-codex-egress` 在每次 dispatch 前用
 * `getChatgptBridgeAuthForDispatch(providerId)` 现取（带 owner/账号代次证明），
 * 只在 Host 内存里拼 Authorization 头。route material 里只有上游 origin、模型和
 * 会话绑定，远端拿到的是 egress 隧道启动后返回的 loopback 地址。
 */
async function materializeOauthEgressRoute(
  input: RemoteCodexRouteInput,
  providerId: string,
  provider: Pick<ProviderView, 'id' | 'source' | 'auth' | 'routing'>,
): Promise<RemoteCodexRouteMaterial> {
  const transport = classifyRemoteSessionTransport(input.remoteHostId);
  if (transport !== 'psb' && transport !== 'mcpr') throw providerNativeOauth(providerId);
  if (isDeviceLinkInvoke()) {
    throw providerUnsupported(providerId, 'cannot carry a signed-in subscription from a device-link invoke');
  }
  const routing = provider.routing[CODEX_AGENT];
  if (!routing || routing.authStrategy !== 'oauth-passthrough') {
    throw providerUnsupported(providerId, 'is not an OAuth passthrough Codex route on this desktop');
  }
  if (routing.upstream !== CODEX_OAUTH_UPSTREAM) {
    // Pin the only upstream this token may reach. A different OAuth origin is either a
    // provider family this egress proxy does not implement or a catalog drift; both
    // must fail before any request instead of sending the token somewhere new.
    throw providerUnsupported(providerId, 'does not route to the supported subscription upstream');
  }
  if (provider.id !== 'openai' && provider.auth?.native !== 'codex') {
    throw providerUnsupported(providerId, 'is not an OpenAI-Codex subscription account');
  }
  if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);

  const support = await readRemoteCodexOauthEgressSupport(transport, input.remoteHostId);
  if (support === 'unknown') {
    throw providerUpdating(providerId, 'could not confirm that the remote runtime supports subscription egress');
  }
  if (support !== 'supported') throw providerOauthEgressUnsupported(providerId);
  if (!input.sessionId) {
    throw providerUnsupported(providerId, 'has no app session to bind the subscription credential to');
  }
  const availability = remoteCodexProviderAvailability({
    providerId,
    provider,
    model: input.model,
    endpoint: routing.upstream,
    hasApiKey: true,
    transport,
    oauthEgress: support,
  });
  if (!availability.ok) throw providerAvailabilityError(providerId, availability.reason);

  const credentialRevision = getProviderRouteCredentialRevision(providerId);
  return {
    routeKey: digest(JSON.stringify([
      'host-egress',
      providerId,
      input.sessionId,
      input.remoteHostId,
      input.model,
      credentialRevision,
    ])),
    credentialMode: 'provider-oauth',
    authKind: 'host-egress',
    // 仅用于日志/诊断；远端 spawn 时真正的 base_url 来自 egress 隧道。
    endpoint: routing.upstream,
    egress: {
      providerId,
      model: input.model,
      upstream: routing.upstream,
      remoteHostId: input.remoteHostId,
      sessionId: input.sessionId,
      ownerScope: activeOwnerScopeKey(),
      credentialRevision,
    },
  };
}

function providerAvailabilityError(
  providerId: string,
  reason: RemoteCodexProviderUnavailableReason,
): Error {
  if (reason === 'subscription-oauth') return providerNativeOauth(providerId);
  if (reason === 'no-auth') {
    return providerLocalOnly(
      providerId,
      'has no authentication; a remote session cannot reach this host',
    );
  }
  if (reason === 'loopback') {
    return providerLocalOnly(
      providerId,
      'points at this host\'s loopback, which the remote machine cannot reach',
    );
  }
  return providerUnsupported(
    providerId,
    `is not expressible for remote Codex (${reason}); pick a gateway or API-key model`,
  );
}

interface RouteKeyInput {
  providerId: string;
  endpoint: string;
  authKind: 'gateway-key' | 'api-key';
  apiKey: string;
  httpHeaders?: Record<string, string>;
  envHeaders?: Record<string, string>;
  envValues?: Record<string, string>;
  credentialRevision: number;
}

/**
 * `routeKey = SHA-256(providerId | endpoint | authKind | key 摘要 | header 摘要 | credentialRevision)`。
 *
 * 不含 model(同一 endpoint/key 下的模型切换可复用远端 host),也不含明文 key/header 值;
 * 所有密钥参与项先单独摘要,最终只暴露 64 位十六进制指纹。
 */
function buildRouteKey(input: RouteKeyInput): string {
  const httpHeaders = Object.keys(input.httpHeaders ?? {})
    .sort()
    .map((name) => [name, digest(input.httpHeaders![name]!)]);
  const envHeaders = Object.keys(input.envHeaders ?? {})
    .sort()
    .map((name) => {
      const envName = input.envHeaders![name]!;
      return [name, envName, digest(input.envValues?.[envName] ?? '')];
    });
  return digest(JSON.stringify({
    providerId: input.providerId,
    endpoint: input.endpoint,
    authKind: input.authKind,
    key: digest(input.apiKey),
    httpHeaders,
    envHeaders,
    credentialRevision: input.credentialRevision,
  }));
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** 头名/值一律单行化:CR/LF 会在远端 TOML / HTTP header 里截断或注入额外结构。 */
function sanitizeHeaderText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function rememberRouteMaterial(material: RemoteCodexRouteMaterial): void {
  routeMaterials.delete(material.routeKey);
  routeMaterials.set(material.routeKey, material);
  if (routeMaterials.size <= MAX_ROUTE_MATERIALS) return;
  const oldest = routeMaterials.keys().next();
  if (!oldest.done) routeMaterials.delete(oldest.value);
}

function providerUpdating(
  providerId: string,
  reason = 'credentials are being updated on this desktop',
): Error {
  return new Error(
    `[REMOTE_PROVIDER_UPDATING] provider "${providerId}" ${reason}; retry in a moment`,
  );
}

function providerNativeOauth(providerId: string): Error {
  return new Error(
    `[REMOTE_NATIVE_OAUTH_UNAVAILABLE] provider "${providerId}" uses a subscription login that stays on this desktop; pick a gateway or API-key model for the remote session`,
  );
}

/**
 * 目标 transport 不支持控制端 egress（旧 MCPR runtime / 现网 PSB / 能力字段缺失）。
 *
 * 这是**永久**分类，但与 `REMOTE_NATIVE_OAUTH_UNAVAILABLE` 不同：它说的是「这台远端
 * 运行时还没这个通道」，下一步是升级远端 runtime（或换来源），而不是「订阅永远不能在
 * 远端用」。主进程会把它当 provider unsupported 处理；渲染层按同一原因置灰。
 */
function providerOauthEgressUnsupported(providerId: string): Error {
  return new Error(
    `[REMOTE_CODEX_OAUTH_EGRESS_UNSUPPORTED] provider "${providerId}" needs a remote runtime with host-egress support; update the remote runtime or pick a gateway or API-key model`,
  );
}

function providerLocalOnly(providerId: string, reason: string): Error {
  return new Error(
    `[REMOTE_LOCAL_ONLY_PROVIDER] provider "${providerId}" ${reason}`,
  );
}

function providerUnsupported(providerId: string, reason: string): Error {
  return new Error(`[REMOTE_PROVIDER_UNSUPPORTED] provider "${providerId}" ${reason}`);
}
