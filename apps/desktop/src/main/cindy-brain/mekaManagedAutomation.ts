import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CreateScheduleInput, Schedule, ScheduleRun, UpdateScheduleInput } from '@cindy/maker-scheduler';
import type { ModelRouteVerdict } from '../maker-host/model-route-guard.js';
import { isDisallowedPluginEngineDeviceId } from '../maker-ipc/pluginEngineSessionAdmission.js';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';
import type { MekaManagedAutomationErrorCode, MekaManagedAutomationHealth, MekaManagedAutomationRecoveryAction,
  MekaManagedAutomationRequest } from '../../shared/meka-managed-automation.js';
import { normalizePluginTaskAgentDeviceId, type PluginTaskConfig } from './pluginTaskPrefsStore.js';

export const LOCAL_CHECK_EVENT = 'local_check.pending';
export function mekaWorkspaceInstancePriority(id: string, listening: boolean, runtime?: string): number {
  return Number(listening) * 4 + Number(runtime === 'running' || runtime === 'starting') * 2 + Number(id === 'meka-workspace');
}
const EVENT_ONLY_CRON = '0 9 * * *';
const PRESET_VERSION = 2;
const NAME = 'Meka 自动本地初检';
const AGENTS = ['claude-code', 'codex', 'pi'] as const;
type AgentKind = typeof AGENTS[number];
const recordSchema = z.strictObject({
  scheduleId: z.string().min(1).max(128), pluginId: z.string().min(1).max(512),
  presetVersion: z.number().int().positive(), promptSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  blockedModelRevision: z.number().int().nonnegative().optional(),
  pausedBy: z.enum(['model_blocked', 'user']).optional(),
});
type RecordEntry = z.infer<typeof recordSchema>;
export const readManagedAutomationRecord = (file: string): RecordEntry | null => {
  const raw = readAtomicFileSync(file, { repair: false });
  if (raw === null) return null;
  try { return recordSchema.safeParse(JSON.parse(raw)).data ?? null; }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
};
export const writeManagedAutomationRecord = (file: string, record: RecordEntry) =>
  atomicWriteFileSync(file, JSON.stringify(record));

export class MekaManagedAutomationError extends Error {
  constructor(readonly code: MekaManagedAutomationErrorCode, message: string = code) { super(message); }
}

export async function recoverManagedEventSource(isListening: () => boolean, subscribe: (listener: () => void) => () => void,
  reconnect: () => void): Promise<void> {
  const listening = Promise.withResolvers<void>();
  const onStatus = () => { if (isListening()) listening.resolve(); };
  const stop = subscribe(onStatus);
  const timeout = setTimeout(listening.resolve, 2_500);
  try {
    reconnect();
    onStatus();
    await listening.promise;
  } finally {
    clearTimeout(timeout);
    stop();
  }
}

export interface MekaManagedAutomationDeps {
  ownerScopeKey: string;
  pluginId: string;
  ghostId: string;
  namespace?: string | null;
  namespacePending?: boolean;
  preferredAgent?: string;
  assertCurrent(): void;
  readRecord(): RecordEntry | null;
  writeRecord(record: RecordEntry): void;
  scheduler: {
    list(): Promise<Schedule[]>;
    get(id: string): Promise<Schedule | null>;
    create(input: CreateScheduleInput): Promise<Schedule>;
    updateFromCurrent(id: string, patch: (current: Schedule) => Promise<UpdateScheduleInput>, expected: Schedule): Promise<Schedule>;
    pause(id: string, options: { expectedSchedule: Schedule }): Promise<Schedule>;
    resume(id: string, expected: Schedule): Promise<Schedule>;
    listRuns(id: string, limit: number): Promise<ScheduleRun[]>;
  };
  resolveDefault(agent: AgentKind): Promise<{ model: string; providerId: string | null } | null>;
  readPluginModel(): Promise<Pick<PluginTaskConfig, 'agentKind' | 'model' | 'providerId' | 'effort' | 'fastMode' | 'modelGroup' | 'agentDeviceId'>>;
  hasModelGroup(group: string): boolean;
  admitPluginEngine(route: ModelRoute): Promise<ModelProbeVerdict> | ModelProbeVerdict;
  admitRemoteModel(route: RemoteModelRoute): Promise<ModelProbeVerdict>;
  isDeviceIdentityReady?(): boolean;
  modelVerdict(agent: AgentKind, model: string, providerId: string | null): Promise<ModelRouteVerdict>;
  eventSource(): MekaManagedAutomationHealth['eventSource'];
  syncSubscriptions?(): Promise<void>;
  pendingEventCount?(scheduleId: string): number | undefined;
  recoverEventSource?(): Promise<void>;
  summarizeRunError?(error: string): string;
  reportReconcileFailure?(warning: string): void;
  setReconcileRetry?(retryAt: number | null): void;
  broadcast(id: string): void;
  openRuns(id: string): boolean;
  openSettings?(action: 'open_plugin_settings' | 'open_model_settings'): boolean;
}

function sha256(prompt: string) {
  return createHash('sha256').update(prompt).digest('hex');
}

function managedPrompt(deps: MekaManagedAutomationDeps) {
  const address = deps.namespacePending ? '只传 ghost_id' : 'namespace 传 ' + JSON.stringify(deps.namespace ?? null);
  return [
    '你正在处理 Meka 自动本地初检。逐条处理触发事件中的 runId 和 revision。',
    '调用 auto_review_local_check_start，将触发事件的 revision 作为 expectedRevision。使用返回的授权文件与项目信息检查语义、回归测试和项目规则。调用 auto_review_local_check_report 上报实际结果。',
    '当返回 checkMode: "p4_shelf"，或 P4 提审因工作区已还原而返回 autoFixEligible: false 时，基础硬门禁已基于 P4 Shelf 执行。采信 layer1Report 的结果，使用返回的 changelist（或 run.clNumber）只读核验送审版本，如 p4 describe -S -du <cl>、p4 print <depotFile>@=<cl>。仅核验授权文件，结合仓库上下文检查语义与项目规则。',
    '工作区已还原或无法在本机运行回归测试，均不单独构成失败。非代码改动或纯 Shelf 审查可在报告中说明回归测试不适用或已跳过，并写明原因。基础硬门禁通过且未发现实际语义或规则问题时，上报 passed: true。autoFixEligible: false 仅表示发现真实问题时不能自动修改本地文件，仍须如实上报问题。',
    '启动或执行工具报错时，回报工具给出的具体失败原因和下一步建议。区分启动失败、执行失败与实际检查未通过。只有用户主动停止才称为暂停。',
    '仅在状态为 local_fixing 且工具明确允许自动修复时，在 authorizedPaths 内修复。提交前按工具指引记录 SHA-256 摘要，删除用 null，再调用 auto_review_local_fix_submit。发现越界、漂移、租约失效或需要人工介入时立即结束。',
    '后续工具调用使用最新返回的 revision 和租约。租约只放在工具参数中。下一轮由新事件触发。',
    '调用工具时使用 ghost_id ' + JSON.stringify(deps.ghostId) + '，' + address + '。',
  ].join('\n');
}

function localCheckRule(schedule: Schedule, pluginId: string) {
  const trigger = schedule.webhookTrigger;
  const source = trigger?.source;
  if (trigger?.events?.length || source?.preset !== 'plugin' || source.sources.length !== 1) return;
  const [rule] = source.sources;
  if (rule.plugin === pluginId && rule.events?.length === 1 && rule.events[0] === LOCAL_CHECK_EVENT) return rule;
}

function matchesTrigger(schedule: Schedule, pluginId: string): boolean {
  const rule = localCheckRule(schedule, pluginId);
  return !!rule && !rule.filters?.length;
}

export function isManagedLocalCheckSchedule(schedule: Schedule, record: RecordEntry | null, pluginId: string): boolean {
  return record?.scheduleId === schedule.id && record.pluginId === pluginId && matchesTrigger(schedule, pluginId) && matchesPreset(schedule);
}

function matchesPreset(schedule: Schedule): boolean {
  return (schedule.executionMode ?? 'agent') === 'agent' && schedule.kind === 'cron' && schedule.cronExpr === EVENT_ONLY_CRON && schedule.recurring &&
    !schedule.intervalMs && schedule.manual && schedule.workspaceKind === 'dialogue' &&
    !schedule.workingDir && !schedule.useWorktree && !schedule.targetSessionId && !schedule.persistentSession &&
    schedule.silentWhenIdle === true && !schedule.prTrigger && !schedule.preRunHook && !schedule.preRunPlugin &&
    !schedule.primaryHostKey && !schedule.groupDelivery && !schedule.expireAt && Object.values(schedule.notify).every(value => !value);
}

function matchesManagedPreset(schedule: Schedule, record: RecordEntry | null, promptHash: string): boolean {
  return record?.presetVersion === PRESET_VERSION && record.promptSha256 === promptHash &&
    sha256(schedule.prompt) === promptHash && matchesPreset(schedule);
}

async function chooseSchedule(deps: MekaManagedAutomationDeps) {
  deps.assertCurrent();
  const record = deps.readRecord();
  const bound = record ? await deps.scheduler.get(record.scheduleId) : null;
  deps.assertCurrent();
  if (bound && (!bound.source || bound.source === 'user')) return { schedule: bound, record };
  const promptHash = sha256(managedPrompt(deps));
  const matching = (await deps.scheduler.list()).filter(schedule => (!schedule.source || schedule.source === 'user') &&
    !schedule.primaryHostKey && (matchesTrigger(schedule, deps.pluginId) ||
      (localCheckRule(schedule, deps.pluginId) && sha256(schedule.prompt) === promptHash)));
  deps.assertCurrent();
  if (matching.length > 1) throw new MekaManagedAutomationError('MANAGED_AUTOMATION_AMBIGUOUS');
  return { schedule: matching[0] ?? null, record: null };
}

type ModelRoute = Pick<Schedule, 'agentKind' | 'agentDeviceId' | 'providerId' | 'fastMode' | 'modelGroup'> &
  Pick<PluginTaskConfig, 'effort'> & { model: string };
type RemoteModelRoute = ModelRoute & { agentKind: AgentKind; agentDeviceId: string; providerId: string };
type ModelProbeVerdict = 'pending' | 'unavailable' | void;
type ModelHealth = NonNullable<MekaManagedAutomationHealth['model']>;
type ModelSelection = { health: ModelHealth & { source: 'plugin' | 'default' }; route: ModelRoute | null; pending?: true };
type ModelWarning = { warningCode: string; warning: string };

function modelHealth(route: Pick<Schedule, 'agentKind' | 'model' | 'providerId' | 'modelGroup'>, source: 'plugin' | 'default',
  warning?: ModelWarning): ModelSelection['health'] {
  return { agentKind: route.agentKind, model: route.model ?? null, providerId: route.providerId ?? null,
    modelGroup: route.modelGroup ?? null, source, valid: !warning, ...warning };
}

const modelProbePending = { warningCode: 'model-probe-pending', warning: '正在核验自动初检的模型设置，稍后会自动重试。' };
const remoteModelProbePending = { warningCode: 'remote-model-probe-pending', warning: '暂时无法核验所选设备上的模型。设备重新连通后可继续检查。' };
const pluginModelWarnings: Record<string, string> = {
  'model-disabled': '所选本机模型已停用，请在插件设置中重新选择。',
  'explicit-source-disabled': '所选本机模型的供应商已停用，请检查供应商设置或重新选择。',
  'explicit-source-unavailable': '所选本机模型的供应商暂不可用，请检查连接或重新选择。',
  'exclusive-source-unavailable': '所选本机模型需要可用的专属供应商，请检查连接或重新选择。',
  'capability-model': '所选本机模型无法执行自动初检，请重新选择。',
  'model-retired': '所选本机模型已下线，请重新选择。',
  'payment-required': '所选本机模型需要付费权限，请检查供应商授权或重新选择。',
  'upstream-application-required': '所选本机模型需要申请供应商授权，请申请权限或重新选择。',
  'stale-explicit-provider': '所选本机模型的供应商已变化，请重新选择。',
};

async function readModel(deps: MekaManagedAutomationDeps): Promise<ModelSelection> {
  const config = await deps.readPluginModel();
  deps.assertCurrent();
  const agentDeviceId = normalizePluginTaskAgentDeviceId(config.agentDeviceId?.trim()) || undefined;
  const defaultRoute = { agentKind: AGENTS.find(agent => agent === deps.preferredAgent) ?? AGENTS[0] };
  if (!agentDeviceId && !config.agentKind && !config.model && !config.providerId && !config.modelGroup) {
    const route = await defaultModel(deps);
    if (route === undefined) return { route: null, pending: true, health: modelHealth(defaultRoute, 'default', modelProbePending) };
    const warning = { warningCode: 'no-local-default-model', warning: '当前没有可用于自动初检的默认模型。' };
    return { route, health: modelHealth(route ?? defaultRoute, 'default', route ? undefined : warning) };
  }
  const agentKind = config.agentKind === 'cc' ? 'claude-code' : config.agentKind;
  const providerId = config.providerId?.trim() || undefined;
  const route: ModelRoute = { agentKind: agentKind ?? defaultRoute.agentKind, agentDeviceId, model: config.model?.trim() ?? '',
    providerId, effort: config.effort, fastMode: config.fastMode ?? false, modelGroup: config.modelGroup };
  let warning: ModelWarning | undefined;
  const health = (detail?: ModelWarning) => modelHealth({ ...route, model: route.model || undefined }, 'plugin', detail);
  const pending = (): ModelSelection => ({ route: null, pending: true, health: health(agentDeviceId ? remoteModelProbePending : modelProbePending) });
  try {
    if (isDisallowedPluginEngineDeviceId(agentDeviceId) || isProviderShareAgentDeviceId(agentDeviceId)) warning = { warningCode: 'disallowed-remote-device',
      warning: '自动初检可在本机或你的联动设备上运行。请在插件设置中更换当前共享设备或借用的供应商。' };
    else if (agentDeviceId && deps.isDeviceIdentityReady?.() === false) return pending();
    else if (!agentKind || !route.model || !providerId) warning = { warningCode: 'model-config-incomplete',
      warning: 'Meka 工作区插件的模型设置不完整，请重新选择。' };
    else if (route.modelGroup && !deps.hasModelGroup(route.modelGroup)) warning = { warningCode: 'model-group-unavailable',
      warning: 'Meka 工作区插件选择的模型组不可用，请重新选择。' };
    else if (agentKind === 'acp') {
      const verdict = await deps.admitPluginEngine(route);
      if (verdict === 'pending') return pending();
      if (verdict === 'unavailable') warning = { warningCode: 'plugin-engine-unavailable',
        warning: 'Meka 工作区插件选择的引擎或模型在所选设备上不可用，请重新选择。' };
    } else if (agentDeviceId) {
      const verdict = await deps.admitRemoteModel({ ...route, agentKind, agentDeviceId, providerId });
      if (verdict === 'pending') return pending();
      if (verdict === 'unavailable') warning = { warningCode: 'remote-model-unavailable',
        warning: '所选模型在这台联动设备上不可用，请检查设备的模型设置或重新选择。' };
    } else {
      const verdict = await deps.modelVerdict(agentKind, route.model, providerId);
      if (verdict.kind !== 'pass') {
        const warningCode = verdict.reason ?? 'model-route-unavailable';
        warning = { warningCode, warning: pluginModelWarnings[warningCode] ?? '所选本机模型不可用，请检查供应商连接或重新选择。' };
      }
    }
  } catch {
    deps.assertCurrent();
    return pending();
  }
  deps.assertCurrent();
  return { route: warning ? null : route, health: health(warning) };
}

function modelPatch(route: ModelRoute) {
  return { ...route, agentDeviceId: route.agentDeviceId, fastMode: route.fastMode ?? false,
    effort: route.effort, modelGroup: route.modelGroup,
    modelAgentKind: route.agentDeviceId || route.agentKind === 'acp' ? route.agentKind : undefined,
    modelAgentDeviceId: route.agentDeviceId };
}

function matchesModel(schedule: Schedule, route: ModelRoute): boolean {
  const expected = modelPatch(route);
  return (Object.keys(expected) as Array<keyof typeof expected>).every(key => key === 'fastMode'
    ? (schedule.fastMode ?? false) === expected.fastMode : schedule[key] === expected[key]);
}

function blockedByModel(schedule: Schedule, record: RecordEntry | null): boolean {
  return schedule.status === 'paused' && record?.scheduleId === schedule.id &&
    (record.pausedBy === 'model_blocked' || (record.pausedBy === undefined && record.blockedModelRevision !== undefined));
}

function recordPauseReason(record: RecordEntry, pausedBy: RecordEntry['pausedBy']): RecordEntry {
  return { ...record, pausedBy, blockedModelRevision: undefined };
}

function requireModel(selection: ModelSelection): ModelRoute {
  if (selection.route) return selection.route;
  throw new MekaManagedAutomationError(selection.pending ? 'MANAGED_AUTOMATION_UNAVAILABLE' :
    selection.health.source === 'plugin' ? 'MODEL_UNAVAILABLE' : 'NO_AVAILABLE_MODEL', selection.health.warning);
}

export function mekaManagedAutomationRecoveryAction(health: MekaManagedAutomationHealth): MekaManagedAutomationRecoveryAction | null {
  if (health.status === 'healthy') return null;
  if (health.issues.includes('MODEL_UNAVAILABLE')) {
    return { kind: health.model?.source === 'plugin' ? 'open_plugin_settings' : 'open_model_settings' };
  }
  return health.status === 'missing' && health.model?.valid === true ? { kind: 'ensure_managed_automation' } : null;
}

async function inspectHealth(deps: MekaManagedAutomationDeps, selected: Awaited<ReturnType<typeof chooseSchedule>>,
  selection?: ModelSelection): Promise<MekaManagedAutomationHealth> {
  const { record, schedule } = selected;
  const base = { name: schedule?.name ?? NAME, scheduleId: schedule?.id ?? null,
    presetVersion: record?.presetVersion ?? null, expectedPresetVersion: PRESET_VERSION, eventSource: deps.eventSource() };
  if (!schedule) {
    const chosen = selection ?? await readModel(deps);
    const invalid = !chosen.route && !chosen.pending;
    return { ...base, status: 'missing', issues: invalid ? ['MODEL_UNAVAILABLE'] : [],
      model: chosen.health, recentRuns: [], consecutiveFailures: 0 };
  }
  if (!isManagedTarget(deps, schedule, record)) return { ...base, name: NAME, scheduleId: null, status: 'unhealthy',
    issues: ['TRIGGER_MISMATCH'], model: null, recentRuns: [], consecutiveFailures: 0 };
  const [chosen, history] = await Promise.all([selection ?? readModel(deps), deps.scheduler.listRuns(schedule.id, 3)]);
  deps.assertCurrent();
  const modelPendingSync = chosen.route && !matchesModel(schedule, chosen.route);
  const model = modelPendingSync ? { ...modelHealth(schedule, chosen.health.source), warningCode: 'model-sync-pending',
    warning: '自动初检尚未同步当前模型设置。' }
    : chosen.health;
  const recentRuns = history.toSorted((a, b) => b.firedAt - a.firedAt).slice(0, 3).map(
    ({ id, status, firedAt, finishedAt, errorMsg, sessionId }) => ({
      id, status, firedAt, finishedAt, sessionId,
      ...(errorMsg || status === 'failed' ? { errorMsg: (errorMsg && deps.summarizeRunError?.(errorMsg)) ||
        '本次执行失败，未记录详细原因。请查看运行记录。' } : {}),
    }),
  );
  const firstNonFailure = recentRuns.findIndex(run => run.status !== 'failed');
  const consecutiveFailures = firstNonFailure === -1 ? recentRuns.length : firstNonFailure;
  const issues: MekaManagedAutomationHealth['issues'] = [];
  if (!chosen.route && !chosen.pending) issues.push('MODEL_UNAVAILABLE');
  if (!matchesTrigger(schedule, deps.pluginId)) issues.push('TRIGGER_MISMATCH');
  const promptHash = sha256(managedPrompt(deps));
  if (!matchesManagedPreset(schedule, record, promptHash)) issues.push('PRESET_OUTDATED');
  if (schedule.status === 'active' && matchesTrigger(schedule, deps.pluginId) &&
    (base.eventSource.state !== 'listening' || !base.eventSource.subscribed)) issues.push('EVENT_SOURCE_ERROR');
  if (consecutiveFailures >= 2) issues.push('RECENT_RUN_FAILURES');
  const pendingEvents = deps.pendingEventCount?.(schedule.id);
  return { ...base, status: schedule.status !== 'active' && !blockedByModel(schedule, record) ? 'disabled' :
    issues.length || modelPendingSync || chosen.pending || blockedByModel(schedule, record) ? 'unhealthy' : 'healthy',
    issues, model, recentRuns, consecutiveFailures, ...(pendingEvents !== undefined && { pendingEvents }) };
}

function withRecoveryAction(health: MekaManagedAutomationHealth): MekaManagedAutomationHealth {
  return { ...health, recoveryAction: mekaManagedAutomationRecoveryAction(health) };
}

async function inspect(...args: Parameters<typeof inspectHealth>) {
  return withRecoveryAction(await inspectHealth(...args));
}

async function defaultModel(deps: MekaManagedAutomationDeps): Promise<ModelRoute | null | undefined> {
  const agents = [...new Set<AgentKind>([...AGENTS.filter(agent => agent === deps.preferredAgent), ...AGENTS])];
  let pending = false;
  for (const agentKind of agents) {
    try {
      const route = await deps.resolveDefault(agentKind);
      deps.assertCurrent();
      if (!route) continue;
      const verdict = await deps.modelVerdict(agentKind, route.model, route.providerId);
      deps.assertCurrent();
      if (verdict.kind === 'pass') return { agentKind, model: route.model, providerId: route.providerId ?? undefined };
    } catch {
      deps.assertCurrent();
      pending = true;
    }
  }
  return pending ? undefined : null;
}

function preset(deps: MekaManagedAutomationDeps): Omit<CreateScheduleInput, 'agentKind'> {
  return {
    name: NAME, prompt: managedPrompt(deps), executionMode: 'agent', kind: 'cron', cronExpr: EVENT_ONLY_CRON, recurring: true, manual: true,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', workspaceKind: 'dialogue', workingDir: '',
    useWorktree: false, persistentSession: false, silentWhenIdle: true, targetSessionId: undefined,
    intervalMs: undefined, inheritedProjectDir: undefined, scriptConfig: null, preRunHook: null, preRunPlugin: null,
    prTrigger: null, groupDelivery: null, primaryHostKey: undefined, expireAt: null,
    webhookTrigger: { events: [], source: { preset: 'plugin', sources: [{ plugin: deps.pluginId, events: [LOCAL_CHECK_EVENT] }] } },
    notify: { desktop: false, feishu: false, wecomGroup: false },
  };
}

function isManagedTarget(deps: MekaManagedAutomationDeps, schedule: Schedule, record: RecordEntry | null): boolean {
  if ((schedule.source && schedule.source !== 'user') || schedule.primaryHostKey) return false;
  return matchesTrigger(schedule, deps.pluginId) ||
    (!!localCheckRule(schedule, deps.pluginId) && sha256(schedule.prompt) === sha256(managedPrompt(deps))) ||
    (record?.scheduleId === schedule.id &&
    (!!localCheckRule(schedule, deps.pluginId) || !!localCheckRule(schedule, record.pluginId) ||
      (!schedule.webhookTrigger && sha256(schedule.prompt) === record.promptSha256)));
}

function assertManagedTarget(deps: MekaManagedAutomationDeps, schedule: Schedule, record: RecordEntry | null) {
  if (!isManagedTarget(deps, schedule, record)) throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
}

async function syncEventSource(deps: MekaManagedAutomationDeps, enabled: boolean) {
  await deps.syncSubscriptions?.();
  deps.assertCurrent();
  if (!enabled) return;
  const { state, subscribed } = deps.eventSource();
  if (state !== 'listening' || !subscribed) await deps.recoverEventSource?.();
  deps.assertCurrent();
}

const writes = new Map<string, Promise<unknown>>();

async function serializeWrite<T>(ownerScopeKey: string, work: () => Promise<T>): Promise<T> {
  const key = JSON.stringify([ownerScopeKey, 'local_check']);
  const pending = (writes.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  writes.set(key, pending);
  try { return await pending; }
  finally { if (writes.get(key) === pending) writes.delete(key); }
}

const reconcileDelays = [60_000, 300_000, 900_000] as const;
const reconcileFailures = new Map<string, { attempt: number; retryAt: number; routeKey?: string; warning?: string }>();
function clearReconcileRetry(deps: MekaManagedAutomationDeps) {
  reconcileFailures.delete(deps.ownerScopeKey);
  deps.setReconcileRetry?.(null);
}

const canReconcile = ({ status, issues }: MekaManagedAutomationHealth) =>
  status === 'unhealthy' && issues.some(issue => issue === 'PRESET_OUTDATED' || issue === 'TRIGGER_MISMATCH' || issue === 'EVENT_SOURCE_ERROR');

const canSuspendPluginModel = (selection: ModelSelection) => !selection.route && !selection.pending && selection.health.source === 'plugin';

async function suspendUnavailablePluginModel(deps: MekaManagedAutomationDeps, schedule: Schedule, record: RecordEntry | null) {
  deps.assertCurrent();
  const updated = await deps.scheduler.pause(schedule.id, { expectedSchedule: schedule });
  deps.assertCurrent();
  const nextRecord = { scheduleId: schedule.id, pluginId: record?.pluginId ?? deps.pluginId,
    presetVersion: record?.presetVersion ?? PRESET_VERSION, promptSha256: record?.promptSha256 ?? sha256(schedule.prompt),
    pausedBy: 'model_blocked' as const };
  deps.writeRecord(nextRecord);
  deps.broadcast(updated.id);
  await syncEventSource(deps, false);
  return { schedule: updated, record: nextRecord };
}

export async function reconcileActiveManagedAutomation(deps: MekaManagedAutomationDeps): Promise<MekaManagedAutomationHealth> {
  return serializeWrite(deps.ownerScopeKey, async () => {
    const key = deps.ownerScopeKey;
    let previous = reconcileFailures.get(key);
    let routeKey: string | undefined;
    let snapshot: MekaManagedAutomationHealth | undefined;
    const postpone = (warning?: string) => {
      const attempt = Math.min((previous?.attempt ?? -1) + 1, reconcileDelays.length - 1);
      const retryAt = Date.now() + reconcileDelays[attempt]!;
      reconcileFailures.set(key, { attempt, retryAt, routeKey, warning });
      deps.setReconcileRetry?.(retryAt);
      if (warning) deps.reportReconcileFailure?.(warning);
    };
    try {
      const selected = await chooseSchedule(deps);
      const { schedule, record } = selected;
      const owned = schedule && isManagedTarget(deps, schedule, record);
      const selection = owned ? await readModel(deps) : undefined;
      snapshot = await inspect(deps, selected, selection);
      const blocked = schedule && blockedByModel(schedule, record);
      const route = schedule && selection?.route && !matchesModel(schedule, selection.route) ? selection.route : null;
      const syncPausedModel = schedule?.status === 'paused' && !blocked && route && record?.pluginId === deps.pluginId;
      const pauseForModel = schedule?.status === 'active' && selection && canSuspendPluginModel(selection);
      if (!schedule || !owned || !selection ||
          (!syncPausedModel && ((schedule.status !== 'active' && !blocked) ||
            (!route && !canReconcile(snapshot) && !selection.pending && !pauseForModel && !(blocked && selection.route))))) {
        clearReconcileRetry(deps);
        return snapshot;
      }
      routeKey = JSON.stringify([deps.pluginId, selection.route, selection.health]);
      if (routeKey !== previous?.routeKey) previous = undefined;
      if (previous && previous.retryAt > Date.now()) {
        deps.setReconcileRetry?.(previous.retryAt);
        return withRecoveryAction({ ...snapshot, reconcileWarning: previous.warning });
      }
      if (canSuspendPluginModel(selection)) {
        if (blocked) {
          clearReconcileRetry(deps);
          return snapshot;
        }
        const paused = await suspendUnavailablePluginModel(deps, schedule, record);
        clearReconcileRetry(deps);
        return inspect(deps, paused, selection);
      }
      const needsPreset = !syncPausedModel && (snapshot.issues.includes('PRESET_OUTDATED') || snapshot.issues.includes('TRIGGER_MISMATCH'));
      let updated = schedule;
      let nextRecord = record;
      if (needsPreset || route) {
        const config = preset(deps);
        deps.assertCurrent();
        updated = await deps.scheduler.updateFromCurrent(schedule.id, async current => {
          deps.assertCurrent();
          assertManagedTarget(deps, current, record);
          if (current.status !== 'active' && !blockedByModel(current, record) && !(syncPausedModel && current.status === 'paused'))
            throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
          return { ...(needsPreset ? { ...config, name: current.name, timezone: current.timezone } : {}),
            ...(route && modelPatch(route)) };
        }, schedule);
        deps.assertCurrent();
        if (needsPreset) {
          nextRecord = { scheduleId: updated.id, presetVersion: PRESET_VERSION, pluginId: deps.pluginId, promptSha256: sha256(config.prompt!),
            ...(blocked && { pausedBy: 'model_blocked', blockedModelRevision: record?.blockedModelRevision }) };
          deps.writeRecord(nextRecord);
        }
      }
      if (blocked && selection.route) {
        deps.assertCurrent();
        updated = await deps.scheduler.resume(updated.id, updated);
        deps.assertCurrent();
        if (updated.status !== 'active') throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
        if (nextRecord) {
          nextRecord = recordPauseReason(nextRecord, undefined);
          deps.writeRecord(nextRecord);
        }
      }
      if (updated !== schedule) deps.broadcast(updated.id);
      if (updated !== schedule || snapshot.issues.includes('EVENT_SOURCE_ERROR')) await syncEventSource(deps, updated.status === 'active');
      snapshot = await inspect(deps, { schedule: updated, record: nextRecord }, selection);
      if (canReconcile(snapshot) || (selection.pending && (updated.status === 'active' || blocked))) {
        const warning = snapshot.issues.includes('EVENT_SOURCE_ERROR') ? '自动初检未能恢复事件监听。请在诊断中重试。'
          : snapshot.issues.includes('PRESET_OUTDATED') || snapshot.issues.includes('TRIGGER_MISMATCH')
            ? '自动初检配置更新后仍未生效。请在诊断中重试。' : undefined;
        postpone(warning);
        return withRecoveryAction({ ...snapshot, reconcileWarning: warning });
      }
      clearReconcileRetry(deps);
      return snapshot;
    } catch (error) {
      deps.assertCurrent();
      const detail = error instanceof Error && deps.summarizeRunError?.(error.message);
      const warning = error instanceof MekaManagedAutomationError && error.code === 'MANAGED_AUTOMATION_AMBIGUOUS'
        ? '检测到多条自动初检任务，无法确定要修复哪一条。'
        : ['自动初检未能更新任务配置。', detail, '请在诊断中重试。'].filter(Boolean).join(' ');
      if (!previous || previous.retryAt <= Date.now()) postpone(warning);
      if (!snapshot) throw error;
      return withRecoveryAction({ ...snapshot, reconcileWarning: warning });
    }
  });
}

export async function runMekaManagedAutomation(deps: MekaManagedAutomationDeps, request: MekaManagedAutomationRequest,
  readOnly = false) {
  if (request.action === 'inspect_managed_automation') {
    if (readOnly) return inspect(deps, await chooseSchedule(deps));
    return reconcileActiveManagedAutomation(deps);
  }
  if (request.action === 'open_plugin_settings' || request.action === 'open_model_settings') {
    deps.assertCurrent();
    if (!deps.openSettings?.(request.action)) throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
    return { opened: true };
  }
  return serializeWrite(deps.ownerScopeKey, async () => {
    const { record, schedule } = await chooseSchedule(deps);
    deps.assertCurrent();
    if (schedule) assertManagedTarget(deps, schedule, record);
    if (request.action === 'open_managed_automation_runs') {
      if (!schedule || !deps.openRuns(schedule.id)) throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
      return { opened: true, scheduleId: schedule.id };
    }
    if (request.action === 'toggle_managed_automation') {
      if (!schedule) throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
      if (request.enabled && (!matchesTrigger(schedule, deps.pluginId) || !matchesManagedPreset(schedule, record, sha256(managedPrompt(deps))))) {
        throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
      }
      let current = schedule;
      if (request.enabled) {
        const selection = await readModel(deps);
        if (canSuspendPluginModel(selection) && schedule.status === 'active')
          await suspendUnavailablePluginModel(deps, schedule, record);
        const route = requireModel(selection);
        if (!matchesModel(schedule, route)) current = await deps.scheduler.updateFromCurrent(schedule.id, async latest => {
          deps.assertCurrent();
          assertManagedTarget(deps, latest, record);
          return modelPatch(route);
        }, schedule);
      }
      deps.assertCurrent();
      const updated = request.enabled ? await deps.scheduler.resume(current.id, current) :
        await deps.scheduler.pause(current.id, { expectedSchedule: current });
      deps.assertCurrent();
      if (request.enabled && updated.status !== 'active') throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
      const nextRecord = request.enabled
        ? (record && recordPauseReason(record, undefined))
        : recordPauseReason(record ?? { scheduleId: updated.id, pluginId: deps.pluginId, presetVersion: PRESET_VERSION,
          promptSha256: sha256(updated.prompt) }, 'user');
      if (nextRecord) deps.writeRecord(nextRecord);
      deps.broadcast(updated.id);
      await syncEventSource(deps, request.enabled);
      clearReconcileRetry(deps);
      return inspect(deps, { schedule: updated, record: nextRecord });
    }
    const config = preset(deps);
    const selection = await readModel(deps);
    if (schedule?.status === 'active' && canSuspendPluginModel(selection))
      await suspendUnavailablePluginModel(deps, schedule, record);
    const route = modelPatch(requireModel(selection));
    deps.assertCurrent();
    let updated: Schedule;
    if (schedule) {
      updated = await deps.scheduler.updateFromCurrent(schedule.id, async current => {
        deps.assertCurrent();
        assertManagedTarget(deps, current, record);
        return { ...config, name: current.name, timezone: current.timezone, ...route };
      }, schedule);
    } else {
      updated = await deps.scheduler.create({ ...config, ...route });
    }
    deps.assertCurrent();
    let nextRecord: RecordEntry = { scheduleId: updated.id, presetVersion: PRESET_VERSION, pluginId: deps.pluginId, promptSha256: sha256(config.prompt!),
      ...(schedule && blockedByModel(schedule, record) && { pausedBy: 'model_blocked', blockedModelRevision: record?.blockedModelRevision }) };
    deps.writeRecord(nextRecord);
    if (updated.status !== 'active') {
      updated = await deps.scheduler.resume(updated.id, updated);
      deps.assertCurrent();
      if (updated.status !== 'active') throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
      if (nextRecord.pausedBy) {
        nextRecord = recordPauseReason(nextRecord, undefined);
        deps.writeRecord(nextRecord);
      }
    }
    deps.assertCurrent();
    deps.broadcast(updated.id);
    await syncEventSource(deps, true);
    clearReconcileRetry(deps);
    return inspect(deps, { schedule: updated, record: nextRecord });
  });
}
