/**
 * PSB「项目服务器管理」的跨进程契约（Cindy 侧）。
 *
 * ## 与 PSB 契约的关系
 *
 * 字段级正本在 PSB `packages/shared/src/remote-workspace-server.ts`（2026-12-03）：
 * `RemoteWorkspaceServerStatus` / `RemoteWorkspaceServerConfig` / 动作闭集与 HTTP 路由。
 * Cindy 不 import PSB 包（两个仓独立发布），这里只镜像**页面与 main 需要的那一份形状**，
 * 并做同一口径的强校验：未知形状返回 `null`，不把坏报文渲染成半张状态卡。
 *
 * ## 三层形状
 *
 * - **原始状态**（{@link PsbWorkspaceServerStatus}）：PSB 下发、页面只读；
 * - **请求/结果**（{@link PsbWorkspaceServerActionInput} / {@link PsbWorkspaceServerActionResult}）：
 *   renderer → main 的动作与 main → renderer 的受理/拒绝；
 * - **操作轮询**（{@link PsbWorkspaceServerOperation}）：长动作（构建/启停/配置）的进度与终态。
 *
 * `read*` 函数是**唯一**的解析入口：main 用它校验 PSB 响应与 IPC 入参，渲染层用它把旧 preload /
 * 旧 main 的缺省值归一化。所有文本都有上限；状态词是闭集，未知值不猜。
 */

/* ============================== 1. 动作与状态闭集 ============================== */

/**
 * renderer 能发起的服务器动作（**不含 `read`**：读状态走独立只读接口）。
 *
 * `workspace.server` B payload 另有 `read`，那是客户端内部动作；Cindy 不需要把它暴露成写按钮。
 */
export const PSB_WORKSPACE_SERVER_ACTIONS = [
  'build',
  'start',
  'stop',
  'configure',
  'set-unity-address',
  'clear-unity-address',
] as const;

export type PsbWorkspaceServerAction = (typeof PSB_WORKSPACE_SERVER_ACTIONS)[number];

/** 服务器现场状态（与 PSB `REMOTE_WORKSPACE_SERVER_STATES` 同词）。 */
export const PSB_WORKSPACE_SERVER_STATES = [
  'not-configured',
  'stopped',
  'starting',
  'running',
  'stopping',
  'building',
  'failed',
  'unsupported',
] as const;

export type PsbWorkspaceServerState = (typeof PSB_WORKSPACE_SERVER_STATES)[number];

export const PSB_WORKSPACE_SERVER_BUILD_STATES = [
  'idle',
  'building',
  'succeeded',
  'failed',
] as const;

export type PsbWorkspaceServerBuildState = (typeof PSB_WORKSPACE_SERVER_BUILD_STATES)[number];

export const PSB_WORKSPACE_SERVER_SERVICE_STATES = ['running', 'stopped', 'unknown'] as const;

export type PsbWorkspaceServerServiceState = (typeof PSB_WORKSPACE_SERVER_SERVICE_STATES)[number];

/** Unity 实际生效的服务器地址模式（与 PSB `REMOTE_WORKSPACE_SERVER_UNITY_MODES` 同词）。 */
export const PSB_WORKSPACE_SERVER_UNITY_MODES = ['local', 'intranet', 'custom'] as const;

export type PsbWorkspaceServerUnityMode = (typeof PSB_WORKSPACE_SERVER_UNITY_MODES)[number];

/** Unity 地址事实来源（与 PSB `REMOTE_WORKSPACE_SERVER_UNITY_SOURCES` 同词）。 */
export const PSB_WORKSPACE_SERVER_UNITY_SOURCES = ['playerPrefs', 'config', 'default'] as const;

export type PsbWorkspaceServerUnitySource = (typeof PSB_WORKSPACE_SERVER_UNITY_SOURCES)[number];

export const PSB_WORKSPACE_SERVER_LIMITS = Object.freeze({
  maxTextLength: 512,
  maxPathLength: 4_096,
  maxNameLength: 128,
  maxSecretLength: 256,
  maxGroupLength: 64,
  maxLogTailLines: 50,
  maxLogLineLength: 512,
  maxServices: 64,
  maxProgressEvents: 200,
  /** PSB `REMOTE_OPERATION_LIMITS.maxOperationIdLength`（当前 64）；UUID 36 不触发。 */
  maxOperationIdLength: 64,
  /** PSB `REMOTE_OPERATION_LIMITS.maxErrorMessageLength`（2026-12-04 对齐）。 */
  maxOperationErrorLength: 4_096,
  /** PSB `REMOTE_OPERATION_LIMITS.maxProgressTextLength`；客户端自己还会 clamp 到 128。 */
  maxProgressStepLength: 256,
});

/** 与 PSB 同一条地址规则：Unity 与服务器在同一台远程机器上。 */
const PSB_WORKSPACE_SERVER_ADDRESS_PATTERN =
  /^127\.0\.0\.1:([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$/u;

/* ============================== 2. 原始状态 ============================== */

export interface PsbWorkspaceServerRedisConfig {
  readonly host: string;
  readonly port: number;
  readonly password: string | null;
}

export interface PsbWorkspaceServerConfig {
  readonly agentPort: number;
  readonly redis: PsbWorkspaceServerRedisConfig;
  readonly datapath: string | null;
  readonly group: string;
}

/**
 * 写入配置时的形状。
 *
 * `group` 是**服务端派生**的（按工作区唯一，避免多个工作区共用 Redis 时 key 互相覆盖）；
 * 渲染层只展示、不编辑，新工作区还没有配置时这里为空。main 只在 group 非空时下发它，
 * 其余交给 PSB 按工作区派生——不要用空串冒充一个合法的 Redis 分组。
 */
export interface PsbWorkspaceServerConfigInput {
  readonly agentPort: number;
  readonly redis: PsbWorkspaceServerRedisConfig;
  readonly datapath: string | null;
  readonly group?: string;
}

export interface PsbWorkspaceServerCheckout {
  readonly projectId: number;
  readonly name: string;
  readonly relPath: string;
  readonly path: string;
  readonly head: string | null;
}

export interface PsbWorkspaceServerBuildStatus {
  readonly state: PsbWorkspaceServerBuildState;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly buildTime: string | null;
  readonly head: string | null;
  readonly logTail: readonly string[];
}

export interface PsbWorkspaceServerServiceStatus {
  readonly name: string;
  readonly port: number;
  readonly state: PsbWorkspaceServerServiceState;
}

export interface PsbWorkspaceServerRuntimeStatus {
  readonly startedAt: number | null;
  readonly uptimeMs: number | null;
  readonly services: readonly PsbWorkspaceServerServiceStatus[];
}

/**
 * Unity 工程里服务器地址的**实际生效值**。
 *
 * 0.1.169 起的 PSB 在 `value` 之外下发 `mode` / `source`，页面据此显示「本机 / 内网 / 自定义」
 * 与地址来自哪里，而不是只显示一个文件值；旧 PSB 响应可不带这两个键（可选字段），缺省时
 * 页面降级按 `value` 展示。
 */
export interface PsbWorkspaceServerUnityStatus {
  readonly projectPath: string;
  readonly configPath: string;
  readonly value: string | null;
  readonly mode?: PsbWorkspaceServerUnityMode;
  readonly source?: PsbWorkspaceServerUnitySource;
}

export interface PsbWorkspaceServerStatus {
  readonly supported: boolean;
  readonly state: PsbWorkspaceServerState;
  readonly checkout: PsbWorkspaceServerCheckout | null;
  readonly config: PsbWorkspaceServerConfig | null;
  readonly build: PsbWorkspaceServerBuildStatus | null;
  readonly runtime: PsbWorkspaceServerRuntimeStatus | null;
  readonly unity: PsbWorkspaceServerUnityStatus | null;
  readonly reasonZh: string | null;
}

/* ============================== 3. 请求 / 结果 ============================== */

/**
 * renderer → main 的一条服务器动作。
 *
 * 必填字段与 PSB HTTP body 同一张表：`configure` 必须带 `config`，`set-unity-address` 必须带
 * `address`；其余动作带 `config`/`address` 是矛盾请求（main 在产生副作用前拒绝）。
 */
export type PsbWorkspaceServerActionInput = {
  readonly workspaceId: string;
  readonly action: PsbWorkspaceServerAction;
} & (
  | { readonly config: PsbWorkspaceServerConfigInput; readonly address?: never }
  | { readonly address: string; readonly config?: never }
  | { readonly config?: never; readonly address?: never }
);

/**
 * 读状态的结果。
 *
 * `unsupported` = 旧 PSB 没有这条路由（404/405/UNIMPLEMENTED），页面应把服务器分类降级成
 * 「此 PSB 版本不支持」；`unavailable` = 这次没读到（网络 / 协议 / 客户端离线），保留上次状态。
 */
export type PsbWorkspaceServerStatusResult =
  | { readonly kind: 'ready'; readonly status: PsbWorkspaceServerStatus }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'unavailable' };

/**
 * 动作受理结果。
 *
 * - `accepted`：PSB 202，`operationId` 用于轮询进度；
 * - `rejected`：可行动的业务拒绝（未占用 / 被他人占用 / 客户端离线 / BUSY / 400），
 *   `code` 是 PSB 机器码，`message` 是可读原文；
 * - `unsupported`：旧 PSB 或旧客户端不支持服务器管理；
 * - `unavailable`：本次没发出去或回包不可信（**不重放写**）。
 */
export type PsbWorkspaceServerActionResult =
  | { readonly kind: 'accepted'; readonly operationId: string }
  | { readonly kind: 'rejected'; readonly code: string; readonly message: string | null }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'unavailable' };

/** 一次服务器动作的进度/终态（PSB 操作记录的安全投影）。 */
export interface PsbWorkspaceServerOperation {
  readonly operationId: string;
  readonly state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  readonly progress: {
    readonly step?: string;
    readonly percent?: number;
    readonly text?: string;
  } | null;
  readonly progressEvents: readonly {
    readonly at: number;
    readonly step?: string;
    readonly percent?: number;
    readonly text?: string;
  }[];
  /** 原样保留（服务端按 kind 校验过）；调用方用对应的 `read*OperationResult` 再解析。 */
  readonly result: unknown | null;
  readonly errorCode: string | null;
  readonly errorZh: string | null;
}

export type PsbWorkspaceServerOperationViewResult =
  | { readonly kind: 'operation'; readonly view: PsbWorkspaceServerOperation }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'unavailable' };

/** `workspace.server` 的 done result（PSB 原样下发，Cindy 只读）。 */
export interface PsbWorkspaceServerOperationResult {
  readonly action: PsbWorkspaceServerAction | 'read';
  readonly status: PsbWorkspaceServerStatus;
  readonly resultZh: string;
  readonly errorZh: string | null;
}

/* ============================== 4. 校验工具 ============================== */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isBoundedText(value: unknown, maxLength: number): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > maxLength) return false;
  // eslint-disable-next-line no-control-regex -- 拒绝 C0/DEL 控制字符（它们会进日志与页面），不是误用。
  return !/[\u0000-\u001f\u007f]/u.test(value);
}

function isOptionalNote(value: unknown, maxLength: number): value is string | null | undefined {
  if (value === undefined || value === null || value === '') return true;
  return isBoundedText(value, maxLength);
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isAbsolutePathLike(value: unknown, maxLength: number): value is string {
  if (!isBoundedText(value, maxLength)) return false;
  if (!value.startsWith('/') && !/^[A-Za-z]:[\\/]/u.test(value)) return false;
  return !value.split(/[\\/]+/u).includes('..');
}

function readRedisConfig(value: unknown): PsbWorkspaceServerRedisConfig | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['host', 'port', 'password'])) return null;
  if (!isBoundedText(value.host, 256) || !isPort(value.port)) return null;
  if (
    value.password !== null &&
    (typeof value.password !== 'string' ||
      value.password.length > PSB_WORKSPACE_SERVER_LIMITS.maxSecretLength)
  ) {
    return null;
  }
  return { host: value.host, port: value.port, password: value.password };
}

/** 读服务器配置；`null` = 形状不合法。 */
export function readPsbWorkspaceServerConfig(value: unknown): PsbWorkspaceServerConfig | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['agentPort', 'redis', 'datapath', 'group']))
    return null;
  if (!isPort(value.agentPort)) return null;
  const redis = readRedisConfig(value.redis);
  if (!redis) return null;
  if (
    value.datapath !== null &&
    !isAbsolutePathLike(value.datapath, PSB_WORKSPACE_SERVER_LIMITS.maxPathLength)
  ) {
    return null;
  }
  if (
    !isBoundedText(value.group, PSB_WORKSPACE_SERVER_LIMITS.maxGroupLength) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value.group)
  ) {
    return null;
  }
  return {
    agentPort: value.agentPort,
    redis,
    datapath: value.datapath === null ? null : value.datapath,
    group: value.group,
  };
}

/**
 * 读「写入配置」形状：`group` 可为空（= 让 PSB 派生），其余与状态配置同一口径。
 *
 * 空 group 归一成「不下发这个键」；非空时必须通过状态配置同一条正则，避免把任意字符串
 * 塞进 Redis 分组。
 */
export function readPsbWorkspaceServerConfigInput(
  value: unknown,
): PsbWorkspaceServerConfigInput | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['agentPort', 'redis', 'datapath', 'group'])) {
    return null;
  }
  if (!isPort(value.agentPort)) return null;
  const redis = readRedisConfig(value.redis);
  if (!redis) return null;
  if (
    value.datapath !== null &&
    !isAbsolutePathLike(value.datapath, PSB_WORKSPACE_SERVER_LIMITS.maxPathLength)
  ) {
    return null;
  }
  if (value.group !== undefined && value.group !== '') {
    if (
      !isBoundedText(value.group, PSB_WORKSPACE_SERVER_LIMITS.maxGroupLength) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value.group)
    ) {
      return null;
    }
  }
  return {
    agentPort: value.agentPort,
    redis,
    datapath: value.datapath === null ? null : (value.datapath as string),
    ...(typeof value.group === 'string' && value.group !== '' ? { group: value.group } : {}),
  };
}

function readCheckout(value: unknown): PsbWorkspaceServerCheckout | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['projectId', 'name', 'relPath', 'path', 'head'])) {
    return null;
  }
  if (!Number.isInteger(value.projectId) || (value.projectId as number) <= 0) return null;
  if (!isBoundedText(value.name, PSB_WORKSPACE_SERVER_LIMITS.maxNameLength)) return null;
  if (!isBoundedText(value.relPath, PSB_WORKSPACE_SERVER_LIMITS.maxPathLength)) return null;
  if (!isAbsolutePathLike(value.path, PSB_WORKSPACE_SERVER_LIMITS.maxPathLength)) return null;
  if (!isOptionalNote(value.head, PSB_WORKSPACE_SERVER_LIMITS.maxNameLength)) return null;
  return {
    projectId: value.projectId as number,
    name: value.name,
    relPath: value.relPath,
    path: value.path,
    head:
      value.head === undefined || value.head === null || value.head === ''
        ? null
        : (value.head as string),
  };
}

function readLogTail(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > PSB_WORKSPACE_SERVER_LIMITS.maxLogTailLines) {
    return null;
  }
  const lines: string[] = [];
  for (const item of value) {
    if (
      typeof item !== 'string' ||
      item.length > PSB_WORKSPACE_SERVER_LIMITS.maxLogLineLength ||
      item.includes('\u0000')
    ) {
      return null;
    }
    lines.push(item);
  }
  return lines;
}

function readBuildStatus(value: unknown): PsbWorkspaceServerBuildStatus | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['state', 'startedAt', 'finishedAt', 'buildTime', 'head', 'logTail'])
  ) {
    return null;
  }
  if (
    typeof value.state !== 'string' ||
    !(PSB_WORKSPACE_SERVER_BUILD_STATES as readonly string[]).includes(value.state)
  ) {
    return null;
  }
  if (value.startedAt !== null && !isNonNegativeInteger(value.startedAt)) return null;
  if (value.finishedAt !== null && !isNonNegativeInteger(value.finishedAt)) return null;
  if (!isOptionalNote(value.buildTime, PSB_WORKSPACE_SERVER_LIMITS.maxNameLength)) return null;
  if (!isOptionalNote(value.head, PSB_WORKSPACE_SERVER_LIMITS.maxNameLength)) return null;
  const logTail = readLogTail(value.logTail);
  if (!logTail) return null;
  return {
    state: value.state as PsbWorkspaceServerBuildState,
    startedAt: value.startedAt as number | null,
    finishedAt: value.finishedAt as number | null,
    buildTime: value.buildTime ? (value.buildTime as string) : null,
    head: value.head ? (value.head as string) : null,
    logTail,
  };
}

function readRuntimeStatus(value: unknown): PsbWorkspaceServerRuntimeStatus | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['startedAt', 'uptimeMs', 'services'])) return null;
  if (value.startedAt !== null && !isNonNegativeInteger(value.startedAt)) return null;
  if (value.uptimeMs !== null && !isNonNegativeInteger(value.uptimeMs)) return null;
  if (
    !Array.isArray(value.services) ||
    value.services.length > PSB_WORKSPACE_SERVER_LIMITS.maxServices
  ) {
    return null;
  }
  const services: PsbWorkspaceServerServiceStatus[] = [];
  for (const item of value.services) {
    if (!isRecord(item) || !hasOnlyKeys(item, ['name', 'port', 'state'])) return null;
    if (!isBoundedText(item.name, PSB_WORKSPACE_SERVER_LIMITS.maxNameLength)) return null;
    if (!isPort(item.port)) return null;
    if (
      typeof item.state !== 'string' ||
      !(PSB_WORKSPACE_SERVER_SERVICE_STATES as readonly string[]).includes(item.state)
    ) {
      return null;
    }
    services.push({
      name: item.name,
      port: item.port,
      state: item.state as PsbWorkspaceServerServiceState,
    });
  }
  return {
    startedAt: value.startedAt as number | null,
    uptimeMs: value.uptimeMs as number | null,
    services,
  };
}

function readUnityStatus(value: unknown): PsbWorkspaceServerUnityStatus | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['projectPath', 'configPath', 'value', 'mode', 'source'])
  ) {
    return null;
  }
  if (!isAbsolutePathLike(value.projectPath, PSB_WORKSPACE_SERVER_LIMITS.maxPathLength)) {
    return null;
  }
  if (!isAbsolutePathLike(value.configPath, PSB_WORKSPACE_SERVER_LIMITS.maxPathLength)) {
    return null;
  }
  if (!isOptionalNote(value.value, PSB_WORKSPACE_SERVER_LIMITS.maxTextLength)) return null;
  if (
    value.mode !== undefined &&
    (typeof value.mode !== 'string' ||
      !(PSB_WORKSPACE_SERVER_UNITY_MODES as readonly string[]).includes(value.mode))
  ) {
    return null;
  }
  if (
    value.source !== undefined &&
    (typeof value.source !== 'string' ||
      !(PSB_WORKSPACE_SERVER_UNITY_SOURCES as readonly string[]).includes(value.source))
  ) {
    return null;
  }
  return {
    projectPath: value.projectPath,
    configPath: value.configPath,
    value: value.value ? (value.value as string) : null,
    ...(value.mode === undefined ? {} : { mode: value.mode as PsbWorkspaceServerUnityMode }),
    ...(value.source === undefined
      ? {}
      : { source: value.source as PsbWorkspaceServerUnitySource }),
  };
}

/** 读 PSB 回报的服务器现场；`null` = 形状不合法。 */
export function readPsbWorkspaceServerStatus(value: unknown): PsbWorkspaceServerStatus | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      'supported',
      'state',
      'checkout',
      'config',
      'build',
      'runtime',
      'unity',
      'reasonZh',
    ])
  ) {
    return null;
  }
  if (typeof value.supported !== 'boolean') return null;
  if (
    typeof value.state !== 'string' ||
    !(PSB_WORKSPACE_SERVER_STATES as readonly string[]).includes(value.state)
  ) {
    return null;
  }
  const state = value.state as PsbWorkspaceServerState;
  if (!value.supported && state !== 'unsupported') return null;
  if (value.supported && state === 'unsupported') return null;
  const checkout = value.checkout == null ? null : readCheckout(value.checkout);
  if (checkout === null && value.checkout != null) return null;
  const config = value.config == null ? null : readPsbWorkspaceServerConfig(value.config);
  if (config === null && value.config != null) return null;
  const build = value.build == null ? null : readBuildStatus(value.build);
  if (build === null && value.build != null) return null;
  const runtime = value.runtime == null ? null : readRuntimeStatus(value.runtime);
  if (runtime === null && value.runtime != null) return null;
  const unity = value.unity == null ? null : readUnityStatus(value.unity);
  if (unity === null && value.unity != null) return null;
  if (!isOptionalNote(value.reasonZh, PSB_WORKSPACE_SERVER_LIMITS.maxTextLength)) return null;
  const reasonZh = value.reasonZh ? (value.reasonZh as string) : null;
  if ((!value.supported || state === 'failed') && reasonZh === null) return null;
  return {
    supported: value.supported,
    state,
    checkout,
    config,
    build,
    runtime,
    unity,
    reasonZh,
  };
}

/* ============================== 5. 动作入参 ============================== */

/** 读 renderer → main 的服务器动作；`null` = 形状不合法（main 一条请求都不发）。 */
export function readPsbWorkspaceServerActionInput(
  value: unknown,
): PsbWorkspaceServerActionInput | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['workspaceId', 'action', 'config', 'address'])) {
    return null;
  }
  if (
    typeof value.workspaceId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(value.workspaceId)
  ) {
    return null;
  }
  if (
    typeof value.action !== 'string' ||
    !(PSB_WORKSPACE_SERVER_ACTIONS as readonly string[]).includes(value.action)
  ) {
    return null;
  }
  const action = value.action as PsbWorkspaceServerAction;
  if (action === 'configure') {
    if (value.address !== undefined) return null;
    const config = readPsbWorkspaceServerConfigInput(value.config);
    return config ? { workspaceId: value.workspaceId, action, config } : null;
  }
  if (action === 'set-unity-address') {
    if (value.config !== undefined) return null;
    if (
      typeof value.address !== 'string' ||
      !PSB_WORKSPACE_SERVER_ADDRESS_PATTERN.test(value.address)
    ) {
      return null;
    }
    return { workspaceId: value.workspaceId, action, address: value.address };
  }
  if (value.config !== undefined || value.address !== undefined) return null;
  return { workspaceId: value.workspaceId, action };
}

/** 工作区 id 的形状（IPC 三条服务器通道共用；与 PSB 路由参数同一口径）。 */
const PSB_WORKSPACE_SERVER_WORKSPACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

export function readPsbWorkspaceServerWorkspaceId(value: unknown): string | null {
  return typeof value === 'string' && PSB_WORKSPACE_SERVER_WORKSPACE_ID_PATTERN.test(value)
    ? value
    : null;
}

export interface MekaWorkspaceServerLogsRequest {
  readonly workspaceId: string;
  readonly ownerGeneration: number;
  readonly mekaRequestId?: string;
  readonly service?: string;
}

export interface MekaWorkspaceServerLogSnapshot {
  readonly service: string;
  readonly lines: readonly string[];
  readonly state: 'ready' | 'waiting';
  readonly truncated: boolean;
}

export type MekaWorkspaceServerLogsResult =
  | { readonly kind: 'ready'; readonly services: readonly string[]; readonly selected: MekaWorkspaceServerLogSnapshot | null }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'failed'; readonly reason: 'auth' | 'forbidden' | 'not-occupied' | 'not-found' | 'unknown-service' | 'unavailable' | 'invalid' }
  | { readonly kind: 'failed'; readonly reason: 'rate-limited'; readonly retryAt: number };

const MEKA_WORKSPACE_SERVER_LOG_SERVICE = /^[a-z][a-z0-9_-]{0,63}$/u;
const MEKA_WORKSPACE_SERVER_LOG_MAX_LINES = 120;
const MEKA_WORKSPACE_SERVER_LOG_MAX_LINE_LENGTH = 2_048;

function isMekaWorkspaceServerLogService(value: unknown): value is string {
  return typeof value === 'string' && MEKA_WORKSPACE_SERVER_LOG_SERVICE.test(value);
}

export function isMekaWorkspaceServerLogRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9-]{1,64}$/u.test(value);
}

export function readMekaWorkspaceServerLogsRequest(value: unknown): MekaWorkspaceServerLogsRequest | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['workspaceId', 'ownerGeneration', 'mekaRequestId', 'service'])) return null;
  const workspaceId = readPsbWorkspaceServerWorkspaceId(value.workspaceId);
  const { ownerGeneration, mekaRequestId, service } = value;
  if (!workspaceId || typeof ownerGeneration !== 'number' || !Number.isSafeInteger(ownerGeneration) || ownerGeneration <= 0 ||
      (mekaRequestId !== undefined && !isMekaWorkspaceServerLogRequestId(mekaRequestId)) ||
      (service !== undefined && !isMekaWorkspaceServerLogService(service))) return null;
  return { workspaceId, ownerGeneration, ...(mekaRequestId === undefined ? {} : { mekaRequestId }),
    ...(service === undefined ? {} : { service }) };
}

export function readMekaWorkspaceServerLogsResult(
  value: unknown,
  service?: string,
): MekaWorkspaceServerLogsResult | null {
  if (!isRecord(value) || typeof value.supported !== 'boolean' || !Array.isArray(value.services) ||
      value.services.length > PSB_WORKSPACE_SERVER_LIMITS.maxServices ||
      !value.services.every(isMekaWorkspaceServerLogService)) return null;
  const { services, selected } = value;
  if (!value.supported) return services.length === 0 && selected === null ? { kind: 'unsupported' } : null;
  if (new Set(services).size !== services.length) return null;
  if (service === undefined) return selected === null ? { kind: 'ready', services, selected: null } : null;
  if (!services.includes(service) || !isRecord(selected) || selected.service !== service ||
      (selected.state !== 'ready' && selected.state !== 'waiting') || typeof selected.truncated !== 'boolean' ||
      !Array.isArray(selected.lines) || selected.lines.length > MEKA_WORKSPACE_SERVER_LOG_MAX_LINES ||
      !selected.lines.every((line): line is string => typeof line === 'string' && line.length <= MEKA_WORKSPACE_SERVER_LOG_MAX_LINE_LENGTH) ||
      (selected.state === 'waiting' && (selected.lines.length > 0 || selected.truncated))) return null;
  return {
    kind: 'ready', services,
    selected: { service, lines: selected.lines, state: selected.state, truncated: selected.truncated },
  };
}

/** operationId 的形状（IPC 与 PSB 轮询共用；实现见 {@link readOperationId}）。 */
export function readPsbWorkspaceServerOperationId(value: unknown): string | null {
  return readOperationId(value);
}

/** `POST …/server/actions` 的 202 受理形状；`null` = 不合法。 */
export function readPsbWorkspaceServerAccepted(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const direct = value.operationId;
  if (
    typeof direct === 'string' &&
    direct.length > 0 &&
    direct.length <= PSB_WORKSPACE_SERVER_LIMITS.maxOperationIdLength &&
    /^[A-Za-z0-9_-]+$/u.test(direct)
  ) {
    return direct;
  }
  return null;
}

/**
 * 受理回执的 echo 校验：PSB 202 会带 `workspaceId/action`。
 *
 * 旧服务端可能不带 echo；带了就必须与本请求一致，否则把别的操作当成这次的成功。
 */
export function readPsbWorkspaceServerAcceptedFor(
  value: unknown,
  expected: { readonly workspaceId: string; readonly action: PsbWorkspaceServerAction },
): string | null {
  const operationId = readPsbWorkspaceServerAccepted(value);
  if (!operationId || !isRecord(value)) return null;
  if (value.workspaceId !== undefined && value.workspaceId !== expected.workspaceId) return null;
  if (value.action !== undefined && value.action !== expected.action) return null;
  return operationId;
}

/* ============================== 6. 操作轮询 ============================== */

const PSB_OPERATION_STATES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;

type PsbOperationState = (typeof PSB_OPERATION_STATES)[number];

function readProgress(value: unknown): PsbWorkspaceServerOperation['progress'] {
  if (value === null || value === undefined) return null;
  if (!isRecord(value) || !hasOnlyKeys(value, ['step', 'percent', 'text'])) return null;
  if (
    value.step !== undefined &&
    !isBoundedText(value.step, PSB_WORKSPACE_SERVER_LIMITS.maxProgressStepLength)
  ) {
    return null;
  }
  if (
    value.percent !== undefined &&
    (typeof value.percent !== 'number' ||
      !Number.isFinite(value.percent) ||
      value.percent < 0 ||
      value.percent > 100)
  ) {
    return null;
  }
  if (value.text !== undefined && !isBoundedText(value.text, 512)) return null;
  return {
    ...(value.step === undefined ? {} : { step: value.step as string }),
    ...(value.percent === undefined ? {} : { percent: value.percent as number }),
    ...(value.text === undefined ? {} : { text: value.text as string }),
  };
}

function readProgressEvents(value: unknown): PsbWorkspaceServerOperation['progressEvents'] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > PSB_WORKSPACE_SERVER_LIMITS.maxProgressEvents) {
    return null;
  }
  const events: Array<PsbWorkspaceServerOperation['progressEvents'][number]> = [];
  for (const item of value) {
    if (!isRecord(item) || !hasOnlyKeys(item, ['at', 'step', 'percent', 'text'])) return null;
    if (!isNonNegativeInteger(item.at)) return null;
    const progress = readProgress({
      step: item.step,
      percent: item.percent,
      text: item.text,
    });
    if (progress === null) return null;
    events.push({ at: item.at, ...progress });
  }
  return events;
}

function readOperationId(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PSB_WORKSPACE_SERVER_LIMITS.maxOperationIdLength &&
    /^[A-Za-z0-9_-]+$/u.test(value)
    ? value
    : null;
}

/**
 * 读一次服务器动作的操作记录（PSB `RemoteOperationRecord` 的安全投影）。
 *
 * 只接受页面需要的字段；`payload` / `logChunkCount` 等原样字段不跨 IPC。`null` = 形状不合法。
 * `result` 原样保留，由 {@link readPsbWorkspaceServerOperationResult} 按 kind 再解析。
 */
export function readPsbWorkspaceServerOperation(
  value: unknown,
): PsbWorkspaceServerOperation | null {
  if (!isRecord(value)) return null;
  const operationId = readOperationId(value.operationId);
  if (!operationId) return null;
  if (
    typeof value.state !== 'string' ||
    !(PSB_OPERATION_STATES as readonly string[]).includes(value.state)
  ) {
    return null;
  }
  const progress = readProgress(value.progress);
  if (progress === null && value.progress !== null && value.progress !== undefined) return null;
  const progressEvents = readProgressEvents(value.progressEvents);
  if (progressEvents === null) return null;
  if (value.errorCode !== null && value.errorCode !== undefined) {
    if (!isBoundedText(value.errorCode, 128)) return null;
  }
  if (!isOptionalNote(value.errorZh, PSB_WORKSPACE_SERVER_LIMITS.maxOperationErrorLength))
    return null;
  return {
    operationId,
    state: value.state as PsbOperationState,
    progress,
    progressEvents,
    result: value.result ?? null,
    errorCode:
      value.errorCode === undefined || value.errorCode === null
        ? null
        : (value.errorCode as string),
    errorZh: value.errorZh ? (value.errorZh as string) : null,
  };
}

/** 读 `workspace.server` 的 done result；`null` = 形状不合法。 */
export function readPsbWorkspaceServerOperationResult(
  value: unknown,
): PsbWorkspaceServerOperationResult | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['action', 'status', 'resultZh', 'errorZh'])) {
    return null;
  }
  if (
    value.action !== 'read' &&
    (typeof value.action !== 'string' ||
      !(PSB_WORKSPACE_SERVER_ACTIONS as readonly string[]).includes(value.action))
  ) {
    return null;
  }
  const status = readPsbWorkspaceServerStatus(value.status);
  if (!status) return null;
  if (!isBoundedText(value.resultZh, PSB_WORKSPACE_SERVER_LIMITS.maxTextLength)) return null;
  if (!isOptionalNote(value.errorZh, PSB_WORKSPACE_SERVER_LIMITS.maxOperationErrorLength))
    return null;
  return {
    action: value.action as PsbWorkspaceServerOperationResult['action'],
    status,
    resultZh: value.resultZh,
    errorZh: value.errorZh ? (value.errorZh as string) : null,
  };
}

/* ============================== 7. preload 桥扩展 ============================== */

/**
 * 服务器管理的 preload 桥方法（**不并回 `PsbRemoteBridge`**）。
 *
 * 为什么单独一层：`renderer/features/remote-workspace/bridge.ts` 的 `PsbRemoteBridge` 是共享
 * 类型；本轮服务器面板由另一条改动线负责，先在这里给出可运行、可降级的扩展签名，避免两个
 * 并行改动在同一个接口上互相阻塞。preload 返回对象带这些方法；旧的 preload 没有它们时，
 * 渲染层用 `typeof === 'function'` 探测后降级。
 */
export interface PsbAdminWorkspaceServerBridge {
  workspaceServerStatus(input: { workspaceId: string }): Promise<PsbWorkspaceServerStatusResult>;
  mekaWorkspaceServerLogs(input: MekaWorkspaceServerLogsRequest): Promise<MekaWorkspaceServerLogsResult>;
  mekaCancelWorkspaceServerLogs(mekaRequestId: string): Promise<void>;
  workspaceServerAction(
    input: PsbWorkspaceServerActionInput,
  ): Promise<PsbWorkspaceServerActionResult>;
  workspaceServerOperation(input: {
    workspaceId: string;
    operationId: string;
  }): Promise<PsbWorkspaceServerOperationViewResult>;
}
