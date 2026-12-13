import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CreateScheduleInput, Schedule, ScheduleRun, UpdateScheduleInput } from '@cindy/maker-scheduler';
import type { ModelRouteVerdict } from '../maker-host/model-route-guard.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';
import type { MekaManagedAutomationErrorCode, MekaManagedAutomationHealth, MekaManagedAutomationRequest } from '../../shared/meka-managed-automation.js';

export const LOCAL_CHECK_EVENT = 'local_check.pending';
const EVENT_ONLY_CRON = '0 9 * * *';
const PRESET_VERSION = 2;
const NAME = 'Meka 自动本地初检';
const AGENTS = ['claude-code', 'codex', 'pi'] as const;
type AgentKind = typeof AGENTS[number];
const recordSchema = z.strictObject({
  scheduleId: z.string().min(1).max(128), pluginId: z.string().min(1).max(512),
  presetVersion: z.number().int().positive(), promptSha256: z.string().regex(/^[a-f0-9]{64}$/u),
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
  constructor(readonly code: MekaManagedAutomationErrorCode) { super(code); }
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
  modelVerdict(agent: AgentKind, model: string, providerId: string | null): Promise<ModelRouteVerdict>;
  eventSource(): MekaManagedAutomationHealth['eventSource'];
  syncSubscriptions?(): Promise<void>;
  pendingEventCount?(scheduleId: string): number | undefined;
  recoverEventSource?(): Promise<void>;
  summarizeRunError?(error: string): string;
  reportReconcileFailure?(warning: string): void;
  broadcast(id: string): void;
  openRuns(id: string): boolean;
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
    !schedule.intervalMs && schedule.manual && !schedule.agentDeviceId && schedule.workspaceKind === 'dialogue' &&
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

async function readModel(deps: MekaManagedAutomationDeps, schedule: Schedule): Promise<MekaManagedAutomationHealth['model']> {
  const { agentKind, model, providerId } = schedule;
  const candidate = { agentKind, model: model ?? null, providerId: providerId ?? null };
  if (!model || agentKind === 'acp' || schedule.agentDeviceId || schedule.modelAgentDeviceId || schedule.modelGroup ||
      (schedule.modelAgentKind && schedule.modelAgentKind !== agentKind)) return { ...candidate, valid: false };
  const verdict = await deps.modelVerdict(agentKind, model, providerId ?? null);
  deps.assertCurrent();
  return { ...candidate, valid: verdict.kind === 'pass', ...('reason' in verdict && verdict.reason ? { warning: verdict.reason } : {}) };
}

async function inspect(deps: MekaManagedAutomationDeps, selected: Awaited<ReturnType<typeof chooseSchedule>>): Promise<MekaManagedAutomationHealth> {
  const { record, schedule } = selected;
  const base = { name: schedule?.name ?? NAME, scheduleId: schedule?.id ?? null,
    presetVersion: record?.presetVersion ?? null, expectedPresetVersion: PRESET_VERSION, eventSource: deps.eventSource() };
  if (!schedule) return { ...base, status: 'missing', issues: [], model: null, recentRuns: [], consecutiveFailures: 0 };
  if (!isManagedTarget(deps, schedule, record)) return { ...base, name: NAME, scheduleId: null, status: 'unhealthy',
    issues: ['TRIGGER_MISMATCH'], model: null, recentRuns: [], consecutiveFailures: 0 };
  const [model, history] = await Promise.all([readModel(deps, schedule), deps.scheduler.listRuns(schedule.id, 3)]);
  deps.assertCurrent();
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
  if (!model?.valid) issues.push('MODEL_UNAVAILABLE');
  if (!matchesTrigger(schedule, deps.pluginId)) issues.push('TRIGGER_MISMATCH');
  const promptHash = sha256(managedPrompt(deps));
  if (!matchesManagedPreset(schedule, record, promptHash)) issues.push('PRESET_OUTDATED');
  if (schedule.status === 'active' && matchesTrigger(schedule, deps.pluginId) &&
    (base.eventSource.state !== 'listening' || !base.eventSource.subscribed)) issues.push('EVENT_SOURCE_ERROR');
  if (consecutiveFailures >= 2) issues.push('RECENT_RUN_FAILURES');
  const pendingEvents = deps.pendingEventCount?.(schedule.id);
  return { ...base, status: schedule.status !== 'active' ? 'disabled' : issues.length ? 'unhealthy' : 'healthy',
    issues, model, recentRuns, consecutiveFailures, ...(pendingEvents !== undefined && { pendingEvents }) };
}

async function defaultModel(deps: MekaManagedAutomationDeps) {
  const agents = [...new Set<AgentKind>([...AGENTS.filter(agent => agent === deps.preferredAgent), ...AGENTS])];
  for (const agentKind of agents) {
    const route = await deps.resolveDefault(agentKind);
    deps.assertCurrent();
    if (!route) continue;
    const verdict = await deps.modelVerdict(agentKind, route.model, route.providerId);
    deps.assertCurrent();
    if (verdict.kind === 'pass') return { agentKind, model: route.model, providerId: route.providerId ?? undefined };
  }
  throw new MekaManagedAutomationError('NO_AVAILABLE_MODEL');
}

function preset(deps: MekaManagedAutomationDeps): Omit<CreateScheduleInput, 'agentKind'> {
  return {
    name: NAME, prompt: managedPrompt(deps), executionMode: 'agent', kind: 'cron', cronExpr: EVENT_ONLY_CRON, recurring: true, manual: true,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', workspaceKind: 'dialogue', workingDir: '',
    useWorktree: false, persistentSession: false, silentWhenIdle: true, targetSessionId: undefined, agentDeviceId: undefined,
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
const reconcileFailures = new Map<string, { attempt: number; retryAt: number; warning?: string }>();
const canReconcile = ({ status, issues }: MekaManagedAutomationHealth) =>
  status === 'unhealthy' && issues.some(issue => issue !== 'RECENT_RUN_FAILURES');

export async function reconcileActiveManagedAutomation(deps: MekaManagedAutomationDeps): Promise<MekaManagedAutomationHealth> {
  return serializeWrite(deps.ownerScopeKey, async () => {
    const key = deps.ownerScopeKey;
    const previous = reconcileFailures.get(key);
    let snapshot: MekaManagedAutomationHealth | undefined;
    const postpone = (warning?: string) => {
      const attempt = Math.min((previous?.attempt ?? -1) + 1, reconcileDelays.length - 1);
      reconcileFailures.set(key, { attempt, retryAt: Date.now() + reconcileDelays[attempt]!, warning });
      if (warning) deps.reportReconcileFailure?.(warning);
    };
    try {
      const { schedule, record } = await chooseSchedule(deps);
      snapshot = await inspect(deps, { schedule, record });
      if (!schedule || schedule.status !== 'active' || !isManagedTarget(deps, schedule, record) || !canReconcile(snapshot)) {
        reconcileFailures.delete(key);
        return snapshot;
      }
      if (previous && previous.retryAt > Date.now()) return { ...snapshot, reconcileWarning: previous.warning };

      const needsPreset = snapshot.issues.includes('PRESET_OUTDATED') || snapshot.issues.includes('TRIGGER_MISMATCH');
      const route = snapshot.issues.includes('MODEL_UNAVAILABLE') ? await defaultModel(deps).catch(error => {
        if (!(error instanceof MekaManagedAutomationError) || error.code !== 'NO_AVAILABLE_MODEL') throw error;
        return null;
      }) : null;
      let updated = schedule;
      let nextRecord = record;
      if (needsPreset || route) {
        const config = preset(deps);
        deps.assertCurrent();
        updated = await deps.scheduler.updateFromCurrent(schedule.id, async current => {
          deps.assertCurrent();
          assertManagedTarget(deps, current, record);
          if (current.status !== 'active') throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
          return { ...(needsPreset ? { ...config, name: current.name, timezone: current.timezone } : {}),
            ...(route && { ...route, modelAgentKind: undefined, modelAgentDeviceId: undefined, modelGroup: undefined,
              effort: undefined, fastMode: false }) };
        }, schedule);
        deps.assertCurrent();
        if (needsPreset) {
          nextRecord = { scheduleId: updated.id, presetVersion: PRESET_VERSION, pluginId: deps.pluginId, promptSha256: sha256(config.prompt!) };
          deps.writeRecord(nextRecord);
        }
        deps.broadcast(updated.id);
      }
      if (needsPreset || route || snapshot.issues.includes('EVENT_SOURCE_ERROR')) await syncEventSource(deps, true);
      snapshot = await inspect(deps, { schedule: updated, record: nextRecord });
      if (canReconcile(snapshot)) {
        const warning = snapshot.issues.includes('EVENT_SOURCE_ERROR') ? '自动初检未能恢复事件监听。请在诊断中重试。'
          : snapshot.issues.includes('PRESET_OUTDATED') || snapshot.issues.includes('TRIGGER_MISMATCH')
            ? '自动初检配置更新后仍未生效。请在诊断中重试。' : undefined;
        postpone(warning);
        return { ...snapshot, reconcileWarning: warning };
      }
      reconcileFailures.delete(key);
      return snapshot;
    } catch (error) {
      deps.assertCurrent();
      const detail = error instanceof Error && deps.summarizeRunError?.(error.message);
      const warning = error instanceof MekaManagedAutomationError && error.code === 'MANAGED_AUTOMATION_AMBIGUOUS'
        ? '检测到多条自动初检任务，无法确定要修复哪一条。'
        : ['自动初检未能更新任务配置。', detail, '请在诊断中重试。'].filter(Boolean).join(' ');
      if (!previous || previous.retryAt <= Date.now()) postpone(warning);
      if (!snapshot) throw error;
      return { ...snapshot, reconcileWarning: warning };
    }
  });
}

export async function runMekaManagedAutomation(deps: MekaManagedAutomationDeps, request: MekaManagedAutomationRequest,
  readOnly = false) {
  if (request.action === 'inspect_managed_automation') {
    if (readOnly) return inspect(deps, await chooseSchedule(deps));
    return reconcileActiveManagedAutomation(deps);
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
      const updated = request.enabled ? await deps.scheduler.resume(schedule.id, schedule) :
        await deps.scheduler.pause(schedule.id, { expectedSchedule: schedule });
      deps.assertCurrent();
      deps.broadcast(updated.id);
      await syncEventSource(deps, request.enabled);
      reconcileFailures.delete(deps.ownerScopeKey);
      return inspect(deps, { schedule: updated, record });
    }
    const config = preset(deps);
    let updated: Schedule;
    if (schedule) {
      const model = !request.syncDefaultModel && await readModel(deps, schedule);
      const route = model && model.valid ? {} : {
        ...await defaultModel(deps), modelAgentKind: undefined, modelAgentDeviceId: undefined, modelGroup: undefined,
        effort: undefined, fastMode: false,
      };
      deps.assertCurrent();
      updated = await deps.scheduler.updateFromCurrent(schedule.id, async current => {
        deps.assertCurrent();
        assertManagedTarget(deps, current, record);
        return { ...config, name: current.name, timezone: current.timezone, ...route };
      }, schedule);
    } else {
      const route = await defaultModel(deps);
      deps.assertCurrent();
      updated = await deps.scheduler.create({ ...config, ...route });
    }
    deps.assertCurrent();
    const nextRecord = { scheduleId: updated.id, presetVersion: PRESET_VERSION, pluginId: deps.pluginId, promptSha256: sha256(config.prompt!) };
    deps.writeRecord(nextRecord);
    if (updated.status !== 'active') updated = await deps.scheduler.resume(updated.id, updated);
    deps.assertCurrent();
    deps.broadcast(updated.id);
    await syncEventSource(deps, true);
    reconcileFailures.delete(deps.ownerScopeKey);
    return inspect(deps, { schedule: updated, record: nextRecord });
  });
}
