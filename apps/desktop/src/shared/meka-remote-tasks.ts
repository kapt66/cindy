// Mirrors PSB packages/shared/src/remote-commands. Keep wire shapes and command policies in sync.

const MEKA_UNITY_PREFLIGHT_OPERATION_KIND = 'unity.preflight' as const
const MEKA_UNITY_LOGIN_OPERATION_KIND = 'unity.login' as const
const MEKA_UNITY_LICENSE_OPERATION_KIND = 'unity.license' as const
const MEKA_UNITY_EDITOR_OPERATION_KIND = 'unity.editor' as const
const MEKA_UNITY_MODULES_OPERATION_KIND = 'unity.modules' as const

type MekaRemoteOperationKind =
  | 'unity.setup'
  | 'unity.env.fix'
  | typeof MEKA_UNITY_PREFLIGHT_OPERATION_KIND
  | typeof MEKA_UNITY_LOGIN_OPERATION_KIND
  | typeof MEKA_UNITY_LICENSE_OPERATION_KIND
  | typeof MEKA_UNITY_EDITOR_OPERATION_KIND
  | typeof MEKA_UNITY_MODULES_OPERATION_KIND
  | 'session.start'
  | 'session.stop'
  | 'session.refresh'
  | 'client.update'
  | 'workspace.provision'
  | 'workspace.cleanup'
  | 'capability.run'
  | 'session.repair'
  | 'workspace.files'
  | 'workspace.project-status'
  | 'workspace.project-update'
  | 'workspace.unity.bridge'
  | 'workspace.unity.playmode'
  | 'workspace.psb-tool'
  | 'workspace.vcs.check'
  | 'workspace.vcs.revert'
  | 'workspace.vcs.repository'
  | 'workspace.vcs.files'
  | 'workspace.server';

export type MekaRemoteCommandExecutionClass = 'short' | 'long'

export const MEKA_REMOTE_TASK_TERMINAL_STATES = [
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
  'disconnected',
] as const

export type MekaRemoteTaskTerminalState = (typeof MEKA_REMOTE_TASK_TERMINAL_STATES)[number]

export const MEKA_REMOTE_TASK_STATES = [
  'queued',
  'running',
  'cancelling',
  ...MEKA_REMOTE_TASK_TERMINAL_STATES,
] as const

export type MekaRemoteTaskState = (typeof MEKA_REMOTE_TASK_STATES)[number]

export function isMekaRemoteTaskTerminal(state: MekaRemoteTaskState): state is MekaRemoteTaskTerminalState {
  return MEKA_REMOTE_TASK_TERMINAL_STATES.some((terminal) => terminal === state)
}

export function isMekaRemoteTaskActive(
  state: MekaRemoteTaskState,
): state is Exclude<MekaRemoteTaskState, MekaRemoteTaskTerminalState> {
  return !isMekaRemoteTaskTerminal(state)
}

const MEKA_LOG_STREAMS = ['system', 'stdout', 'stderr', 'result'] as const
export type MekaRemoteTaskLogStream = (typeof MEKA_LOG_STREAMS)[number]

export function isMekaRemoteTaskLogStream(value: unknown): value is MekaRemoteTaskLogStream {
  return MEKA_LOG_STREAMS.some((stream) => stream === value)
}

export interface MekaRemoteTaskLogEntry {
  readonly seq: number
  readonly ts: number
  readonly stream: MekaRemoteTaskLogStream
  readonly text: string
}

export interface MekaRemoteTaskProgress {
  readonly stage?: string
  readonly percent?: number
  readonly text?: string
  readonly updatedAt: number
}

export interface MekaRemoteCommandUiPolicy {
  readonly showWindow: boolean
  readonly autoCloseOnSuccess: boolean
  readonly autoCloseDelayMs: number
  readonly confirmMode: 'none' | 'confirm'
}

export type MekaRemoteCommandExecutionPolicy =
  | {
      readonly executionClass: 'short'
      readonly ui: MekaRemoteCommandUiPolicy & {
        readonly showWindow: false
        readonly autoCloseOnSuccess: false
      }
    }
  | { readonly executionClass: 'long'; readonly ui: MekaRemoteCommandUiPolicy }

export interface MekaRemoteCommandConcurrency {
  readonly lane: 'interactive' | 'advisory' | 'workspace-exclusive' | 'client-exclusive'
  readonly dedupeScope: 'none' | 'workspace' | 'target'
}

export interface MekaRemoteCommandLogPolicy {
  readonly mode: 'stream' | 'summary'
  readonly maxBufferBytes: number
  readonly maxLines: number
}

export type MekaRemoteCommandSpec<Id extends string = MekaRemoteCommandId> =
  MekaRemoteCommandExecutionPolicy & {
    readonly id: Id
    readonly operationKind: MekaRemoteOperationKind | null
    readonly titleZh: string
    readonly descriptionZh: string
    readonly cancellable: boolean
    readonly cancelDisabledReasonZh?: string
    readonly cancelGraceMs: number
    readonly timeoutMs: number
    readonly concurrency: MekaRemoteCommandConcurrency
    readonly requiredCapability?: 'workspaces' | 'agent' | 'unity' | 'windows' | 'streaming' | 'server' | 'serverLogRuns' | 'exec'
    readonly logPolicy: MekaRemoteCommandLogPolicy
  }

type MekaCommandDetails = Omit<MekaRemoteCommandSpec<string>, 'id' | 'executionClass' | 'ui'>
type MekaCommandDefinition = MekaCommandDetails & MekaRemoteCommandExecutionPolicy
type MekaCommandOptions = Partial<
  Pick<
    MekaCommandDetails,
    'cancellable' | 'cancelDisabledReasonZh' | 'timeoutMs' | 'requiredCapability' | 'concurrency'
  >
> &
  Pick<Partial<MekaRemoteCommandUiPolicy>, 'confirmMode'>

const MEKA_INTERACTIVE = { lane: 'interactive', dedupeScope: 'target' } as const
const MEKA_ADVISORY = { lane: 'advisory', dedupeScope: 'target' } as const
const MEKA_WORKSPACE = { lane: 'workspace-exclusive', dedupeScope: 'workspace' } as const
const MEKA_REPOSITORY = { lane: 'workspace-exclusive', dedupeScope: 'target' } as const
const MEKA_CLIENT = { lane: 'client-exclusive', dedupeScope: 'target' } as const

function mekaDetails(
  operationKind: MekaRemoteOperationKind | null,
  titleZh: string,
  descriptionZh: string,
  options: MekaCommandOptions,
  long: boolean,
): MekaCommandDetails {
  const { cancellable = long, cancelDisabledReasonZh, requiredCapability } = options
  return {
    operationKind,
    titleZh,
    descriptionZh,
    cancellable,
    ...(cancelDisabledReasonZh === undefined ? {} : { cancelDisabledReasonZh }),
    cancelGraceMs: cancellable ? 5_000 : 0,
    timeoutMs: options.timeoutMs ?? (long ? 15 * 60_000 : 30_000),
    concurrency: Object.freeze({ ...(options.concurrency ?? MEKA_INTERACTIVE) }),
    ...(requiredCapability === undefined ? {} : { requiredCapability }),
    logPolicy: Object.freeze(
      long
        ? { mode: 'stream', maxBufferBytes: 256 * 1024, maxLines: 2_000 }
        : { mode: 'summary', maxBufferBytes: 16 * 1024, maxLines: 100 },
    ),
  }
}

function mekaShort(
  operationKind: MekaRemoteOperationKind | null,
  titleZh: string,
  descriptionZh: string,
  options: MekaCommandOptions = {},
): MekaCommandDefinition {
  return {
    ...mekaDetails(operationKind, titleZh, descriptionZh, options, false),
    executionClass: 'short',
    ui: Object.freeze({
      showWindow: false,
      autoCloseOnSuccess: false,
      autoCloseDelayMs: 0,
      confirmMode: options.confirmMode ?? 'none',
    }),
  }
}

function mekaLong(
  operationKind: MekaRemoteOperationKind | null,
  titleZh: string,
  descriptionZh: string,
  options: MekaCommandOptions & { readonly autoCloseDelayMs?: number } = {},
): MekaCommandDefinition {
  return {
    ...mekaDetails(operationKind, titleZh, descriptionZh, options, true),
    executionClass: 'long',
    ui: Object.freeze({
      showWindow: true,
      autoCloseOnSuccess: options.autoCloseDelayMs !== undefined,
      autoCloseDelayMs: options.autoCloseDelayMs ?? 0,
      confirmMode: options.confirmMode ?? 'none',
    }),
  }
}

const MEKA_REPO_KIND = 'workspace.vcs.repository'
const MEKA_VCS_FILE_KIND = 'workspace.vcs.files'
const MEKA_SERVER_KIND = 'workspace.server'
const MEKA_FILES_KIND = 'workspace.files'

const mekaWorkspace = { concurrency: MEKA_WORKSPACE, requiredCapability: 'workspaces' } as const
const mekaVcs = { concurrency: MEKA_REPOSITORY, requiredCapability: 'workspaces' } as const
const mekaAdvisoryVcs = { ...mekaVcs, concurrency: MEKA_ADVISORY } as const
const mekaServer = { concurrency: MEKA_WORKSPACE, requiredCapability: 'server' } as const
const mekaUnity = { concurrency: MEKA_CLIENT, requiredCapability: 'unity' } as const
const mekaDesktop = { concurrency: MEKA_WORKSPACE, requiredCapability: 'windows' } as const
const mekaConfirm = { confirmMode: 'confirm' } as const

// null 用于服务端编排、没有单一 B 通道 kind 的动作。
const mekaDefinitions = {
  'session.start': mekaLong('session.start', '启动桌面会话', '准备并启动远程桌面和串流', {
    ...mekaDesktop,
    autoCloseDelayMs: 0,
  }),
  'session.stop': mekaShort('session.stop', '停止桌面会话', '停止当前远程桌面会话', mekaDesktop),
  'session.refresh': mekaShort('session.refresh', '刷新桌面会话', '刷新会话与可用窗口', mekaDesktop),
  'session.repair': mekaLong('session.repair', '修复远程桌面', '检查并修复桌面及串流所需环境', {
    concurrency: MEKA_CLIENT,
    requiredCapability: 'windows',
  }),

  'workspace.provision': mekaLong('workspace.provision', '准备工作区', '检出工作区配置的仓库', {
    ...mekaWorkspace,
    timeoutMs: 60 * 60_000,
  }),
  'workspace.cleanup': mekaLong('workspace.cleanup', '清理工作区', '清理远程机器上的工作区检出目录', {
    ...mekaWorkspace,
    autoCloseDelayMs: 600,
  }),
  'workspace.release': mekaLong(null, '解除占用', '解除工作区占用并收尾关联资源', {
    ...mekaConfirm,
    concurrency: MEKA_WORKSPACE,
    autoCloseDelayMs: 800,
    cancellable: false,
    cancelDisabledReasonZh: '工作区解除占用已进入服务端编排，请等待资源收尾完成',
  }),

  'workspace.vcs.check': mekaShort('workspace.vcs.check', '检查版本控制', '检查工作区的版本控制状态', {
    ...mekaAdvisoryVcs,
    timeoutMs: 60_000,
  }),
  'workspace.vcs.scan': mekaShort(MEKA_REPO_KIND, '扫描仓库', '读取仓库目录及版本控制状态', {
    ...mekaAdvisoryVcs,
    cancellable: true,
    timeoutMs: 60_000,
  }),
  'workspace.vcs.fetch': mekaShort(MEKA_REPO_KIND, '获取远程版本', '获取仓库的远程引用', {
    ...mekaVcs,
    cancellable: true,
  }),
  'workspace.vcs.pull': mekaLong(MEKA_REPO_KIND, '拉取仓库', '将远程版本同步到选中的仓库', mekaVcs),
  'workspace.vcs.push': mekaLong(MEKA_REPO_KIND, '推送仓库', '推送选中仓库的本地提交', {
    ...mekaVcs,
    ...mekaConfirm,
  }),
  'workspace.vcs.revert': mekaLong('workspace.vcs.revert', '还原工作区改动', '还原已确认的工作区改动', {
    ...mekaWorkspace,
    ...mekaConfirm,
  }),
  'workspace.vcs.revertRepository': mekaLong(MEKA_REPO_KIND, '还原仓库改动', '还原选中仓库中已确认的改动', {
    ...mekaVcs,
    ...mekaConfirm,
  }),
  'workspace.vcs.switchBranch': mekaShort(MEKA_REPO_KIND, '切换分支', '切换到选中的 Git 分支', {
    ...mekaVcs,
    cancellable: true,
  }),
  'workspace.vcs.pullAll': mekaLong(null, '拉取全部仓库', '按已确认的批次同步工作区仓库', mekaWorkspace),
  'workspace.vcs.resetAll': mekaLong(null, '还原全部仓库', '按已确认的批次还原工作区改动', {
    ...mekaWorkspace,
    ...mekaConfirm,
  }),
  'workspace.vcs.fileDiff': mekaShort(
    MEKA_VCS_FILE_KIND,
    '查看文件差异',
    '读取选中文件的版本控制差异',
    mekaAdvisoryVcs,
  ),
  'workspace.vcs.fileStage': mekaShort(MEKA_VCS_FILE_KIND, '加入待提交', '将选中的文件加入待提交', mekaVcs),
  'workspace.vcs.fileRevert': mekaLong(MEKA_VCS_FILE_KIND, '还原文件', '还原已确认的文件改动', {
    ...mekaVcs,
    ...mekaConfirm,
  }),
  'workspace.vcs.fileDelete': mekaLong(MEKA_VCS_FILE_KIND, '删除版本控制文件', '删除选中并确认的文件', {
    ...mekaVcs,
    ...mekaConfirm,
  }),
  'workspace.vcs.fileCommit': mekaLong(MEKA_VCS_FILE_KIND, '提交文件', '提交选中的文件改动', {
    ...mekaVcs,
    ...mekaConfirm,
  }),

  'workspace.project.status': mekaShort(
    'workspace.project-status',
    '检查项目状态',
    '读取项目检出和依赖状态',
    mekaAdvisoryVcs,
  ),
  'workspace.project.update': mekaLong('workspace.project-update', '更新项目', '更新选中的项目检出', mekaVcs),
  'workspace.server.read': mekaShort(MEKA_SERVER_KIND, '查看项目服务器', '读取项目服务器配置和运行状态', {
    ...mekaServer,
    concurrency: MEKA_ADVISORY,
  }),
  'workspace.server.build': mekaLong(
    MEKA_SERVER_KIND,
    '构建项目服务器',
    '构建当前工作区的项目服务器',
    mekaServer,
  ),
  'workspace.server.start': mekaLong(MEKA_SERVER_KIND, '启动项目服务器', '启动项目服务器并检查就绪状态', {
    ...mekaServer,
    autoCloseDelayMs: 800,
  }),
  'workspace.server.stop': mekaShort(
    MEKA_SERVER_KIND,
    '停止项目服务器',
    '停止当前工作区的项目服务器',
    mekaServer,
  ),
  'workspace.server.configure': mekaShort(
    MEKA_SERVER_KIND,
    '配置项目服务器',
    '保存项目服务器端口和依赖配置',
    mekaServer,
  ),
  'workspace.server.setUnityAddress': mekaShort(
    MEKA_SERVER_KIND,
    '设置 Unity 服务器地址',
    '将项目服务器地址写入 Unity 工程',
    mekaServer,
  ),
  'workspace.server.clearUnityAddress': mekaShort(
    MEKA_SERVER_KIND,
    '清除 Unity 服务器地址',
    '清除 Unity 工程中的自定义服务器地址',
    mekaServer,
  ),

  'workspace.unity.bridgeProbe': mekaShort(
    'workspace.unity.bridge',
    '检查 Unity 直连',
    '检查能否连接工作区的 Unity 编辑器',
    { concurrency: MEKA_ADVISORY, requiredCapability: 'unity' },
  ),
  'workspace.unity.playmode': mekaShort(
    'workspace.unity.playmode',
    '切换 Unity 播放模式',
    '开始或停止 Unity 编辑器的播放模式',
    { concurrency: MEKA_WORKSPACE, requiredCapability: 'unity' },
  ),
  'unity.setup': mekaLong(
    'unity.setup',
    '安装 Unity CLI',
    '将 Unity CLI 准备到平台设置的版本',
    mekaUnity,
  ),
  'unity.envFix': mekaLong(
    'unity.env.fix',
    '修复 Unity 环境',
    '检查并修复缺失的 Unity 运行依赖',
    mekaUnity,
  ),
  'unity.preflight': mekaLong(MEKA_UNITY_PREFLIGHT_OPERATION_KIND, '检查 Unity 环境', '检查 Unity 账号、许可和运行环境', mekaUnity),
  'unity.login': mekaLong(MEKA_UNITY_LOGIN_OPERATION_KIND, '登录 Unity 账号', '发起 Unity 账号授权并确认登录结果', mekaUnity),
  'unity.license': mekaLong(MEKA_UNITY_LICENSE_OPERATION_KIND, '配置 Unity 许可', '执行许可操作并检查许可状态', mekaUnity),
  'unity.editor': mekaLong(MEKA_UNITY_EDITOR_OPERATION_KIND, '安装 Unity 编辑器', '安装指定版本的 Unity 编辑器', mekaUnity),
  'unity.modules': mekaLong(MEKA_UNITY_MODULES_OPERATION_KIND, '安装 Unity 模块', '为已安装的 Unity 编辑器补装模块', mekaUnity),
  'capability.install': mekaLong('capability.run', '安装能力包', '安装选中的客户端能力包', {
    concurrency: MEKA_CLIENT,
  }),
  'capability.update': mekaLong('capability.run', '更新能力包', '更新选中的客户端能力包', {
    concurrency: MEKA_CLIENT,
  }),
  'capability.remove': mekaLong('capability.run', '移除能力包', '移除选中的客户端能力包', {
    concurrency: MEKA_CLIENT,
    ...mekaConfirm,
  }),
  'capability.verify': mekaShort('capability.run', '验证能力包', '检查能力包的安装和运行状态', {
    concurrency: MEKA_CLIENT,
    cancellable: true,
  }),
  'client.update': mekaLong('client.update', '更新远程客户端', '下载并替换远程客户端程序', {
    concurrency: MEKA_CLIENT,
    cancellable: false,
    cancelDisabledReasonZh: '客户端更新进入替换阶段后不可中断',
  }),

  'workspace.files.list': mekaShort(MEKA_FILES_KIND, '查看共享文件', '读取共享目录的文件列表', {
    concurrency: MEKA_ADVISORY,
  }),
  'workspace.files.mkdir': mekaShort(MEKA_FILES_KIND, '新建共享文件夹', '在共享目录下创建文件夹', {
    concurrency: MEKA_REPOSITORY,
  }),
  'workspace.files.delete': mekaShort(MEKA_FILES_KIND, '删除共享文件', '删除已确认的共享文件或目录', {
    concurrency: MEKA_REPOSITORY,
    ...mekaConfirm,
  }),
  'workspace.files.download': mekaShort(MEKA_FILES_KIND, '下载共享文件', '读取选中的共享文件', {
    // 每次下载生成一张仅供发起人领取的一次性票据。
    concurrency: { ...MEKA_ADVISORY, dedupeScope: 'none' },
  }),
  'workspace.files.upload': mekaShort(MEKA_FILES_KIND, '上传共享文件', '将文件写入选中的共享目录', {
    concurrency: MEKA_REPOSITORY,
  }),
  'workspace.psbTool': mekaShort('workspace.psb-tool', '读取 PSB 工具结果', '调用工作区范围内的 PSB 工具', {
    concurrency: MEKA_ADVISORY,
  }),
} satisfies Record<string, MekaCommandDefinition>

export type MekaRemoteCommandId = keyof typeof mekaDefinitions

export const MEKA_REMOTE_COMMAND_IDS = Object.freeze(Object.keys(mekaDefinitions) as MekaRemoteCommandId[])
export const MEKA_REMOTE_COMMAND_REGISTRY: Readonly<Record<MekaRemoteCommandId, MekaRemoteCommandSpec>> =
  Object.freeze(
    Object.fromEntries(
      MEKA_REMOTE_COMMAND_IDS.map((id) => [id, Object.freeze({ id, ...mekaDefinitions[id] })]),
    ) as Record<MekaRemoteCommandId, MekaRemoteCommandSpec>,
  )

const mekaSpecs = Object.freeze(MEKA_REMOTE_COMMAND_IDS.map((id) => MEKA_REMOTE_COMMAND_REGISTRY[id]))

export function getMekaRemoteCommandSpec(id: MekaRemoteCommandId): MekaRemoteCommandSpec {
  return MEKA_REMOTE_COMMAND_REGISTRY[id]
}

export function isMekaRemoteCommandId(value: unknown): value is MekaRemoteCommandId {
  return typeof value === 'string' && Object.hasOwn(MEKA_REMOTE_COMMAND_REGISTRY, value)
}

export function listMekaRemoteCommandSpecs(): readonly MekaRemoteCommandSpec[] {
  return mekaSpecs
}

/** Mirrors PSB buildVcsFileCommandTargetKey. Nonempty paths take precedence over path. */
export function buildMekaVcsFileCommandTargetKey(input: {
  readonly repositoryId: string
  readonly paths?: readonly string[]
  readonly path?: string
  readonly action?: string
  readonly expectedFingerprint?: string
}): string {
  const { repositoryId, paths, path, action, expectedFingerprint } = input
  const selected = paths?.length ? paths : path === undefined ? [] : [path]
  if (selected.length <= 1 && action === undefined && expectedFingerprint === undefined) {
    return repositoryId + ':' + (selected[0] ?? '')
  }
  return JSON.stringify([
    repositoryId,
    [...selected].sort(),
    action ?? null,
    expectedFingerprint ?? null,
  ])
}

export function buildMekaRemoteTaskSlotKey(input: {
  readonly workspaceId?: string | null
  readonly clientId: string
  readonly commandId: MekaRemoteCommandId
  readonly targetKey?: string | null
}): string {
  const { workspaceId, clientId, commandId, targetKey } = input
  const { dedupeScope } = getMekaRemoteCommandSpec(commandId).concurrency
  // 固定元组保留字段边界，仓库名、路径与 ID 内的分隔符无法导致串槽。
  return JSON.stringify([
    clientId,
    workspaceId ?? null,
    commandId,
    dedupeScope === 'workspace' ? null : (targetKey ?? null),
  ])
}

export type MekaRemoteTaskRecord = MekaRemoteCommandExecutionPolicy & {
  readonly taskId: string
  readonly commandId: MekaRemoteCommandId
  readonly clientId: string
  readonly workspaceId: string | null
  readonly slotKey: string
  readonly titleZh: string
  readonly descriptionZh: string
  readonly cancellable: boolean
  readonly cancelDisabledReasonZh: string | null
  readonly state: MekaRemoteTaskState
  readonly progress: MekaRemoteTaskProgress | null
  readonly result: unknown
  readonly errorCode: string | null
  readonly errorZh: string | null
  readonly exitCode: number | null
  readonly createdAt: number
  readonly startedAt: number | null
  readonly cancelRequestedAt: number | null
  readonly finishedAt: number | null
  readonly lastLogSeq: number
  readonly logsTruncated: boolean
  readonly requestedBy: string | null
  readonly requestedByPersonId: number | null
}

export interface MekaRemoteTaskDispatchResponse {
  readonly task: MekaRemoteTaskRecord
  readonly attached: boolean
}

export interface MekaRemoteTaskListResponse {
  readonly tasks: readonly MekaRemoteTaskRecord[]
}

export interface MekaRemoteTaskLogsResponse {
  readonly taskId: string
  readonly entries: readonly MekaRemoteTaskLogEntry[]
  readonly nextSeq: number
  readonly truncated: boolean
  readonly state: MekaRemoteTaskState
}

export interface MekaRemoteCommandCatalogResponse {
  readonly commands: readonly MekaRemoteCommandSpec[]
}

export interface MekaRemoteTaskListInput {
  readonly workspaceId?: string
  readonly clientId?: string
  readonly activeOnly?: boolean
  readonly limit?: number
}

export interface MekaRemoteTaskDispatchInput {
  readonly commandId: MekaRemoteCommandId
  readonly workspaceId?: string | null
  readonly clientId?: string
  readonly targetKey?: string | null
  readonly payload?: unknown
  readonly confirm?: boolean
}

export type MekaRemoteTaskStreamMessage =
  | { readonly type: 'task.snapshot'; readonly tasks: readonly MekaRemoteTaskRecord[] }
  | { readonly type: 'task.updated'; readonly task: MekaRemoteTaskRecord }
  | {
      readonly type: 'task.log'
      readonly taskId: string
      readonly entries: readonly MekaRemoteTaskLogEntry[]
      readonly truncated: boolean
    }
  | {
      readonly type: 'task.settled'
      readonly task: MekaRemoteTaskRecord & {
        readonly state: MekaRemoteTaskTerminalState
      }
    }
  | {
      readonly type: 'task.error'
      readonly taskId?: string
      readonly code: string
      readonly messageZh: string
    }

function mekaTaskRoutes<Base extends string>(base: Base) {
  return {
    catalog: base + '/catalog',
    dispatch: base + '/dispatch',
    list: base,
    detail: (taskId: string) => base + '/' + taskId,
    logs: (taskId: string) => base + '/' + taskId + '/logs',
    cancel: (taskId: string) => base + '/' + taskId + '/cancel',
    stream: base + '/stream',
  } as const
}

export const MEKA_REMOTE_TASK_ROUTES = Object.freeze(mekaTaskRoutes('/api/cindy/remote/tasks'))

function isMekaRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMekaSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

function isMekaNonNegativeInteger(value: unknown): value is number {
  return isMekaSafeInteger(value) && value >= 0
}

function isMekaNullableTimestamp(value: unknown): boolean {
  return value === null || isMekaNonNegativeInteger(value)
}

function isMekaNullableText(value: unknown): boolean {
  return value === null || typeof value === 'string'
}

function isMekaNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isMekaTaskState(value: unknown): value is MekaRemoteTaskState {
  return MEKA_REMOTE_TASK_STATES.some((state) => state === value)
}

function isMekaProgress(value: unknown): value is MekaRemoteTaskProgress {
  return (
    isMekaRecord(value) &&
    isMekaNonNegativeInteger(value.updatedAt) &&
    (value.stage === undefined || typeof value.stage === 'string') &&
    (value.text === undefined || typeof value.text === 'string') &&
    (value.percent === undefined ||
      (typeof value.percent === 'number' && value.percent >= 0 && value.percent <= 100))
  )
}

function isMekaExecutionPolicy(
  value: Record<string, unknown>,
): value is Record<string, unknown> & MekaRemoteCommandExecutionPolicy {
  const { executionClass, ui } = value
  return (
    isMekaRecord(ui) &&
    typeof ui.showWindow === 'boolean' &&
    typeof ui.autoCloseOnSuccess === 'boolean' &&
    isMekaNonNegativeInteger(ui.autoCloseDelayMs) &&
    (ui.confirmMode === 'none' || ui.confirmMode === 'confirm') &&
    Object.keys(ui).every(
      (key) =>
        key === 'showWindow' ||
        key === 'autoCloseOnSuccess' ||
        key === 'autoCloseDelayMs' ||
        key === 'confirmMode',
    ) &&
    (executionClass === 'long' ||
      (executionClass === 'short' && !ui.showWindow && !ui.autoCloseOnSuccess))
  )
}

export function isMekaRemoteTaskRecord(value: unknown): value is MekaRemoteTaskRecord {
  return (
    isMekaRecord(value) &&
    isMekaNonemptyString(value.taskId) &&
    isMekaRemoteCommandId(value.commandId) &&
    isMekaNonemptyString(value.clientId) &&
    (value.workspaceId === null || isMekaNonemptyString(value.workspaceId)) &&
    isMekaNonemptyString(value.slotKey) &&
    isMekaNonemptyString(value.titleZh) &&
    typeof value.descriptionZh === 'string' &&
    isMekaExecutionPolicy(value) &&
    typeof value.cancellable === 'boolean' &&
    isMekaNullableText(value.cancelDisabledReasonZh) &&
    isMekaTaskState(value.state) &&
    (value.progress === null || isMekaProgress(value.progress)) &&
    Object.hasOwn(value, 'result') &&
    value.result !== undefined &&
    isMekaNullableText(value.errorCode) &&
    isMekaNullableText(value.errorZh) &&
    (value.exitCode === null || isMekaSafeInteger(value.exitCode)) &&
    isMekaNonNegativeInteger(value.createdAt) &&
    isMekaNullableTimestamp(value.startedAt) &&
    isMekaNullableTimestamp(value.cancelRequestedAt) &&
    isMekaNullableTimestamp(value.finishedAt) &&
    isMekaRemoteTaskTerminal(value.state) === (value.finishedAt !== null) &&
    isMekaNonNegativeInteger(value.lastLogSeq) &&
    typeof value.logsTruncated === 'boolean' &&
    isMekaNullableText(value.requestedBy) &&
    (value.requestedByPersonId === null || isMekaNonNegativeInteger(value.requestedByPersonId))
  )
}

function isMekaLogEntry(value: unknown): value is MekaRemoteTaskLogEntry {
  return (
    isMekaRecord(value) &&
    isMekaNonNegativeInteger(value.seq) &&
    value.seq > 0 &&
    isMekaNonNegativeInteger(value.ts) &&
    isMekaRemoteTaskLogStream(value.stream) &&
    typeof value.text === 'string'
  )
}

export function isMekaRemoteTaskLogsResponse(value: unknown): value is MekaRemoteTaskLogsResponse {
  if (!isMekaRecord(value)) return false;
  const { nextSeq, entries } = value;
  return isMekaNonemptyString(value.taskId) && isMekaNonNegativeInteger(nextSeq) &&
    typeof value.truncated === 'boolean' && isMekaTaskState(value.state) &&
    Array.isArray(entries) && entries.every(isMekaLogEntry) &&
    entries.every((entry, index) => entry.seq <= nextSeq && (index === 0 || entry.seq > entries[index - 1].seq));
}

export function isMekaRemoteCommandSpec(value: unknown): value is MekaRemoteCommandSpec {
  if (!isMekaRecord(value) || !isMekaRemoteCommandId(value.id) || !isMekaExecutionPolicy(value)) return false
  const spec = getMekaRemoteCommandSpec(value.id)
  return value.operationKind === spec.operationKind && value.executionClass === spec.executionClass &&
    isMekaNonemptyString(value.titleZh) && typeof value.descriptionZh === 'string' &&
    typeof value.cancellable === 'boolean' &&
    (value.cancelDisabledReasonZh === undefined || typeof value.cancelDisabledReasonZh === 'string') &&
    isMekaNonNegativeInteger(value.cancelGraceMs) && isMekaNonNegativeInteger(value.timeoutMs) &&
    isMekaRecord(value.concurrency) && value.concurrency.lane === spec.concurrency.lane &&
    value.concurrency.dedupeScope === spec.concurrency.dedupeScope &&
    value.requiredCapability === spec.requiredCapability &&
    isMekaRecord(value.logPolicy) && value.logPolicy.mode === spec.logPolicy.mode &&
    isMekaNonNegativeInteger(value.logPolicy.maxBufferBytes) && isMekaNonNegativeInteger(value.logPolicy.maxLines)
}

/** 同一校验入口读取 WebSocket 文本帧或已解码的 JSON。 */
export function parseMekaRemoteTaskStreamMessage(raw: unknown): MekaRemoteTaskStreamMessage | null {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!isMekaRecord(value)) return null

  switch (value.type) {
    case 'task.snapshot': {
      if (!Array.isArray(value.tasks) || !value.tasks.every(isMekaRemoteTaskRecord)) return null
      const tasks = value.tasks
      if (new Set(tasks.map((task) => task.taskId)).size !== tasks.length) return null
      return { type: value.type, tasks }
    }
    case 'task.updated':
      return isMekaRemoteTaskRecord(value.task) ? { type: value.type, task: value.task } : null
    case 'task.settled': {
      if (!isMekaRemoteTaskRecord(value.task) || !isMekaRemoteTaskTerminal(value.task.state)) return null
      const { state } = value.task
      return { type: value.type, task: { ...value.task, state } }
    }
    case 'task.log':
      return isMekaNonemptyString(value.taskId) &&
        typeof value.truncated === 'boolean' &&
        Array.isArray(value.entries) &&
        value.entries.every(isMekaLogEntry)
        ? {
            type: value.type,
            taskId: value.taskId,
            entries: value.entries,
            truncated: value.truncated,
          }
        : null
    case 'task.error':
      return isMekaNonemptyString(value.code) &&
        isMekaNonemptyString(value.messageZh) &&
        (value.taskId === undefined || isMekaNonemptyString(value.taskId))
        ? {
            type: value.type,
            ...(value.taskId === undefined ? {} : { taskId: value.taskId }),
            code: value.code,
            messageZh: value.messageZh,
          }
        : null
    default:
      return null
  }
}

export type MekaWorkspaceTaskConnectionState = 'connected' | 'reconnecting' | 'disconnected'

export type MekaRemoteTaskEvent = { readonly workspaceId: string } & (
  MekaRemoteTaskStreamMessage |
  { readonly type: 'connectionState'; readonly connectionState: MekaWorkspaceTaskConnectionState }
)

export interface MekaRemoteTaskBridge {
  mekaTaskCatalog(): Promise<MekaRemoteCommandCatalogResponse>
  mekaTaskList(input?: MekaRemoteTaskListInput): Promise<MekaRemoteTaskListResponse>
  mekaTaskDispatch(input: MekaRemoteTaskDispatchInput): Promise<MekaRemoteTaskDispatchResponse>
  mekaTaskDetail(input: { taskId: string }): Promise<MekaRemoteTaskRecord>
  mekaTaskLogs(input: { taskId: string; afterSeq?: number }): Promise<MekaRemoteTaskLogsResponse>
  mekaTaskCancel(input: { taskId: string }): Promise<MekaRemoteTaskRecord>
  mekaTaskSubscribe(input: { workspaceId: string; subscriptionId: string }): Promise<void>
  mekaTaskUnsubscribe(input: { workspaceId: string; subscriptionId: string }): Promise<void>
  onMekaTaskEvent(handler: (event: MekaRemoteTaskEvent) => void): () => void
}

export interface MekaWorkspaceTaskLogs {
  readonly entries: readonly MekaRemoteTaskLogEntry[]
  /** 本地已收到的最大序号，和任务快照上的服务端序号独立推进。 */
  readonly lastSeq: number
  readonly truncated: boolean
}

export interface MekaWorkspaceTaskState {
  readonly tasksById: Readonly<Record<string, MekaRemoteTaskRecord | undefined>>
  readonly logsByTaskId: Readonly<Record<string, MekaWorkspaceTaskLogs | undefined>>
  readonly activeTaskIdBySlot: Readonly<Record<string, string | undefined>>
  readonly openDialogTaskId: string | null
  readonly mekaUnavailableTaskIds: readonly string[]
  readonly dialogUserInteracted: boolean
  readonly connectionState: MekaWorkspaceTaskConnectionState
}

export type MekaWorkspaceTaskEvent =
  | { readonly type: 'snapshot'; readonly tasks: readonly MekaRemoteTaskRecord[] }
  | {
      readonly type: 'taskDispatched' | 'taskUpdated' | 'taskSettled'
      readonly task: MekaRemoteTaskRecord
    }
  | {
      readonly type: 'taskLogsAppended'
      readonly taskId: string
      readonly entries: readonly MekaRemoteTaskLogEntry[]
      readonly truncated?: boolean
    }
  | { readonly type: 'mekaTaskObservationUnavailable'; readonly taskId: string }
  | { readonly type: 'openDialog'; readonly taskId: string }
  | { readonly type: 'closeDialog' }
  | { readonly type: 'markDialogUserInteracted' }
  | { readonly type: 'connectionStateChanged'; readonly next: MekaWorkspaceTaskConnectionState }

export type MekaCommandButtonClickPlan =
  | { readonly effect: 'dispatch' }
  | { readonly effect: 'open-dialog'; readonly taskId: string }
  | { readonly effect: 'noop' }

export function createInitialMekaWorkspaceTaskState(): MekaWorkspaceTaskState {
  return {
    tasksById: {},
    logsByTaskId: {},
    activeTaskIdBySlot: {},
    openDialogTaskId: null,
    mekaUnavailableTaskIds: [],
    dialogUserInteracted: false,
    connectionState: 'disconnected',
  }
}

function mekaFindEntry<T>(byKey: Readonly<Record<string, T | undefined>>, key: string): T | undefined {
  return Object.hasOwn(byKey, key) ? byKey[key] : undefined
}

export function planMekaCommandButtonClick(
  state: MekaWorkspaceTaskState,
  input: { readonly commandId: MekaRemoteCommandId; readonly slotKey: string },
): MekaCommandButtonClickPlan {
  const taskId = mekaFindEntry(state.activeTaskIdBySlot, input.slotKey)
  const task = taskId === undefined ? undefined : mekaFindEntry(state.tasksById, taskId)
  if (task === undefined || !isMekaRemoteTaskActive(task.state)) return { effect: 'dispatch' }
  return getMekaRemoteCommandSpec(input.commandId).executionClass === 'long'
    ? { effect: 'open-dialog', taskId: task.taskId }
    : { effect: 'noop' }
}

function mekaIndexActiveTasks(tasks: Iterable<MekaRemoteTaskRecord | undefined>) {
  const bySlot = new Map<string, MekaRemoteTaskRecord>()
  for (const task of tasks) {
    if (task === undefined || !isMekaRemoteTaskActive(task.state)) continue
    const current = bySlot.get(task.slotKey)
    if (
      current === undefined ||
      task.createdAt > current.createdAt ||
      (task.createdAt === current.createdAt && task.taskId > current.taskId)
    ) {
      bySlot.set(task.slotKey, task)
    }
  }
  return Object.fromEntries([...bySlot].map(([slotKey, task]) => [slotKey, task.taskId]))
}

function mekaMergeTask(
  previous: MekaRemoteTaskRecord | undefined,
  next: MekaRemoteTaskRecord,
): MekaRemoteTaskRecord {
  if (previous === undefined) return next
  // HTTP 派发结果与 WS 推送可能交错。迟到的 active 状态不能让终态或取消中的任务复活。
  const staleState =
    isMekaRemoteTaskTerminal(previous.state) ||
    (!isMekaRemoteTaskTerminal(next.state) &&
      ((previous.state === 'running' && next.state === 'queued') ||
        (previous.state === 'cancelling' && next.state !== 'cancelling')))
  const base = staleState ? previous : next
  const progress =
    isMekaRemoteTaskTerminal(previous.state) ||
    (previous.progress?.updatedAt ?? -1) > (next.progress?.updatedAt ?? -1)
      ? previous.progress
      : next.progress
  return {
    ...base,
    progress,
    lastLogSeq: Math.max(previous.lastLogSeq, next.lastLogSeq),
    logsTruncated: previous.logsTruncated || next.logsTruncated,
  }
}

function mekaUpsertTask(
  state: MekaWorkspaceTaskState,
  task: MekaRemoteTaskRecord,
): MekaWorkspaceTaskState {
  const updated = mekaMergeTask(mekaFindEntry(state.tasksById, task.taskId), task)
  const tasksById = { ...state.tasksById, [task.taskId]: updated }
  const mekaUnavailableTaskIds = state.mekaUnavailableTaskIds.filter((id) => id !== task.taskId)
  return {
    ...state,
    tasksById,
    mekaUnavailableTaskIds,
    activeTaskIdBySlot: mekaIndexActiveTasks(Object.values(tasksById).filter((item) => item && !mekaUnavailableTaskIds.includes(item.taskId))),
  }
}

function mekaApplySnapshot(
  state: MekaWorkspaceTaskState,
  tasks: readonly MekaRemoteTaskRecord[],
): MekaWorkspaceTaskState {
  const byId = new Map(
    tasks.map((task) => [task.taskId, mekaMergeTask(mekaFindEntry(state.tasksById, task.taskId), task)]),
  )
  const dialogId = state.openDialogTaskId
  const mekaUnavailableTaskIds = state.mekaUnavailableTaskIds.filter((id) => id === dialogId && !byId.has(id))
  // A bounded server snapshot can omit a task we are still waiting for or displaying.
  for (const task of Object.values(state.tasksById)) {
    if (task && !byId.has(task.taskId) && (task.taskId === dialogId ||
      (isMekaRemoteTaskActive(task.state) && !state.mekaUnavailableTaskIds.includes(task.taskId)))) {
      byId.set(task.taskId, task)
    }
  }
  return {
    ...state,
    tasksById: Object.fromEntries(byId),
    logsByTaskId: Object.fromEntries(
      Object.entries(state.logsByTaskId).filter(([id]) => byId.has(id)),
    ),
    mekaUnavailableTaskIds,
    activeTaskIdBySlot: mekaIndexActiveTasks([...byId.values()].filter((item) => !mekaUnavailableTaskIds.includes(item.taskId))),
    openDialogTaskId: dialogId !== null && byId.has(dialogId) ? dialogId : null,
  }
}

function mekaOpenDialog(state: MekaWorkspaceTaskState, taskId: string): MekaWorkspaceTaskState {
  const task = mekaFindEntry(state.tasksById, taskId)
  if (task?.executionClass !== 'long' || !task.ui.showWindow || state.openDialogTaskId === taskId) {
    return state
  }
  return { ...state, openDialogTaskId: taskId, dialogUserInteracted: false }
}

const mekaEncoder = new TextEncoder()

function mekaRetainLogTail(entries: readonly MekaRemoteTaskLogEntry[], policy: MekaRemoteCommandLogPolicy) {
  let bytes = 0
  let start = entries.length
  while (start > 0 && entries.length - start < policy.maxLines) {
    const entry = entries[start - 1]
    if (!entry) break
    bytes += mekaEncoder.encode(entry.text).byteLength
    if (bytes > policy.maxBufferBytes) break
    start--
  }
  return { entries: entries.slice(start), truncated: start > 0 }
}

function mekaAppendLogs(
  state: MekaWorkspaceTaskState,
  event: Extract<MekaWorkspaceTaskEvent, { readonly type: 'taskLogsAppended' }>,
): MekaWorkspaceTaskState {
  const task = mekaFindEntry(state.tasksById, event.taskId)
  if (!task) return state
  const current = mekaFindEntry(state.logsByTaskId, event.taskId)
  const bySeq = new Map(current?.entries.map((entry) => [entry.seq, entry]))
  for (const entry of event.entries) {
    if (!bySeq.has(entry.seq)) bySeq.set(entry.seq, entry)
  }
  // HTTP 回补和 WS 片段可重叠，也可乱序到达。服务端水位不能代替本地已收到的日志。
  const sorted = [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  const retained = mekaRetainLogTail(sorted, getMekaRemoteCommandSpec(task.commandId).logPolicy)
  const log = {
    entries: retained.entries,
    lastSeq: Math.max(current?.lastSeq ?? 0, sorted.at(-1)?.seq ?? 0),
    truncated: !!(
      current?.truncated ||
      event.truncated ||
      task.logsTruncated ||
      retained.truncated
    ),
  }
  return {
    ...state,
    logsByTaskId: { ...state.logsByTaskId, [event.taskId]: log },
  }
}

export function reduceMekaWorkspaceTaskState(
  state: MekaWorkspaceTaskState,
  event: MekaWorkspaceTaskEvent,
): MekaWorkspaceTaskState {
  switch (event.type) {
    case 'snapshot':
      return mekaApplySnapshot(state, event.tasks)
    case 'taskDispatched':
      return mekaOpenDialog(mekaUpsertTask(state, event.task), event.task.taskId)
    case 'taskUpdated':
    case 'taskSettled':
      return mekaUpsertTask(state, event.task)
    case 'taskLogsAppended':
      return mekaAppendLogs(state, event)
    case 'mekaTaskObservationUnavailable': {
      const { taskId } = event
      const tasksById = { ...state.tasksById }
      if (state.openDialogTaskId !== taskId) delete tasksById[taskId]
      const mekaUnavailableTaskIds = [...new Set([...state.mekaUnavailableTaskIds, taskId])]
      return {
        ...state, tasksById, mekaUnavailableTaskIds,
        activeTaskIdBySlot: mekaIndexActiveTasks(Object.values(tasksById).filter((task) => task && !mekaUnavailableTaskIds.includes(task.taskId))),
      }
    }
    case 'openDialog':
      return mekaOpenDialog(state, event.taskId)
    case 'closeDialog':
      return { ...state, openDialogTaskId: null }
    case 'markDialogUserInteracted':
      return state.openDialogTaskId === null ? state : { ...state, dialogUserInteracted: true }
    case 'connectionStateChanged':
      return { ...state, connectionState: event.next }
  }
}

export function shouldAutoCloseMekaTaskDialog(state: MekaWorkspaceTaskState, taskId: string): boolean {
  const task = mekaFindEntry(state.tasksById, taskId)
  return (
    task?.state === 'succeeded' &&
    task.ui.autoCloseOnSuccess &&
    state.openDialogTaskId === taskId &&
    !state.dialogUserInteracted
  )
}
