export const PSB_WORKSPACE_SERVER_ACTIONS = [
  'build',
  'start',
  'stop',
  'configure',
  'set-unity-address',
  'clear-unity-address',
] as const;

export type PsbWorkspaceServerAction = (typeof PSB_WORKSPACE_SERVER_ACTIONS)[number];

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

export const PSB_WORKSPACE_SERVER_UNITY_MODES = ['local', 'intranet', 'custom'] as const;

export type PsbWorkspaceServerUnityMode = (typeof PSB_WORKSPACE_SERVER_UNITY_MODES)[number];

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
  maxOperationIdLength: 64,
  maxOperationErrorLength: 4_096,
  maxProgressStepLength: 256,
});

const PSB_WORKSPACE_SERVER_ADDRESS_PATTERN =
  /^127\.0\.0\.1:([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$/u;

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

export type PsbWorkspaceServerActionInput = {
  readonly workspaceId: string;
  readonly action: PsbWorkspaceServerAction;
} & (
  | { readonly config: PsbWorkspaceServerConfigInput; readonly address?: never }
  | { readonly address: string; readonly config?: never }
  | { readonly config?: never; readonly address?: never }
);

export type PsbWorkspaceServerStatusResult =
  | { readonly kind: 'ready'; readonly status: PsbWorkspaceServerStatus }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'unavailable' };

export type PsbWorkspaceServerActionResult =
  | { readonly kind: 'accepted'; readonly operationId: string }
  | { readonly kind: 'rejected'; readonly code: string; readonly message: string | null }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'unavailable' };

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
  readonly result: unknown | null;
  readonly errorCode: string | null;
  readonly errorZh: string | null;
}

export type PsbWorkspaceServerOperationViewResult =
  | { readonly kind: 'operation'; readonly view: PsbWorkspaceServerOperation }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'unavailable' };

export interface PsbWorkspaceServerOperationResult {
  readonly action: PsbWorkspaceServerAction | 'read';
  readonly status: PsbWorkspaceServerStatus;
  readonly resultZh: string;
  readonly errorZh: string | null;
}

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

export function readPsbWorkspaceServerOperationId(value: unknown): string | null {
  return readOperationId(value);
}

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

export interface PsbAdminWorkspaceServerBridge {
  workspaceServerStatus(input: { workspaceId: string }): Promise<PsbWorkspaceServerStatusResult>;
  mekaWorkspaceServerLogs(input: MekaWorkspaceServerLogsRequest): Promise<MekaWorkspaceServerLogsResult>;
  mekaCancelWorkspaceServerLogs(mekaRequestId: string): Promise<void>;

}
