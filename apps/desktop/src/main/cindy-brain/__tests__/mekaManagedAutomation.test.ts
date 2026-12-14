import { createHash } from 'node:crypto';
import { Scheduler, type Schedule, type ScheduleRun, type ScheduleStorage } from '@cindy/maker-scheduler';
import { describe, expect, it, vi } from 'vitest';
import { LOCAL_CHECK_EVENT, reconcileActiveManagedAutomation, recoverManagedEventSource, runMekaManagedAutomation, type MekaManagedAutomationDeps } from '../mekaManagedAutomation.js';
import type { MekaManagedAutomationRequest } from '../../../shared/meka-managed-automation.js';

const inspect = { action: 'inspect_managed_automation', managedKey: 'local_check' } as const;
const ensure = { action: 'ensure_managed_automation', managedKey: 'local_check' } as const;
const open = { action: 'open_managed_automation_runs', managedKey: 'local_check' } as const;

it('clears the event listener and timeout when resident recovery throws', async () => {
  vi.useFakeTimers();
  const stop = vi.fn();
  const subscribe = vi.fn(() => stop);
  try {
    await expect(recoverManagedEventSource(() => false, subscribe, () => { throw new Error('resident startup failed'); }))
      .rejects.toThrow('resident startup failed');
    expect(subscribe).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

function trigger(plugin: string) {
  return { endpointId: 'event-endpoint', events: [], source: { preset: 'plugin' as const, sources: [{ plugin, events: [LOCAL_CHECK_EVENT] }] } };
}

function legacySchedule(plugin = 'meka-workspace'): Schedule {
  return { id: 'legacy-schedule', name: 'My automation', status: 'paused', kind: 'cron', cronExpr: '0 9 * * *', timezone: 'UTC',
    recurring: true, manual: true, workspaceKind: 'dialogue', useWorktree: false, notify: { desktop: false, feishu: false },
    agentKind: 'codex', model: 'custom-model', providerId: 'custom-provider', prompt: 'Old prompt', createdAt: 1, updatedAt: 1,
    webhookTrigger: trigger(plugin) };
}

function fixture(scope: string) {
  const schedules = new Map<string, Schedule>();
  let record: ReturnType<MekaManagedAutomationDeps['readRecord']> = null;
  let runs: ScheduleRun[] = [];
  const scheduler: { [K in keyof MekaManagedAutomationDeps['scheduler']]: ReturnType<typeof vi.fn<MekaManagedAutomationDeps['scheduler'][K]>> } = {
    list: vi.fn(async () => [...schedules.values()]),
    get: vi.fn(async id => schedules.get(id) ?? null),
    create: vi.fn(async input => {
      const id = 'schedule-' + (schedules.size + 1);
      const schedule = { ...legacySchedule(), ...input, id, status: 'active' } as Schedule;
      schedules.set(id, schedule);
      return schedule;
    }),
    updateFromCurrent: vi.fn(async (id, patch) => {
      const current = schedules.get(id)!;
      const updated = { ...current, ...await patch(current) } as Schedule;
      schedules.set(id, updated);
      return updated;
    }),
    pause: vi.fn(async id => {
      const schedule = { ...schedules.get(id)!, status: 'paused' as const };
      schedules.set(id, schedule);
      return schedule;
    }),
    resume: vi.fn(async id => {
      const schedule = { ...schedules.get(id)!, status: 'active' as const };
      schedules.set(id, schedule);
      return schedule;
    }),
    listRuns: vi.fn(async () => runs),
  };
  const defaults = vi.fn<MekaManagedAutomationDeps['resolveDefault']>(async () => ({ model: 'default-model', providerId: 'default-provider' }));
  const verdict = vi.fn<MekaManagedAutomationDeps['modelVerdict']>(async () => ({ kind: 'pass' }));
  const readPluginModel = vi.fn<MekaManagedAutomationDeps['readPluginModel']>(async () => ({}));
  const eventSource = vi.fn<MekaManagedAutomationDeps['eventSource']>(() => ({ plugin: deps.pluginId, subscribed: true, state: 'listening' }));
  const deps: MekaManagedAutomationDeps = { ownerScopeKey: scope, pluginId: 'meka-workspace', ghostId: 'meka-workspace', preferredAgent: 'codex',
    assertCurrent: vi.fn(), readRecord: () => record, writeRecord: next => { record = next; }, scheduler, resolveDefault: defaults,
    readPluginModel, hasModelGroup: vi.fn(() => true), admitPluginEngine: vi.fn(),
    modelVerdict: verdict, eventSource, recoverEventSource: vi.fn(async () => undefined),
    broadcast: vi.fn(), openRuns: vi.fn(() => true) };
  return { deps, schedules, scheduler, defaults, verdict, readPluginModel, eventSource, setRuns: (next: ScheduleRun[]) => { runs = next; },
    run: (request: MekaManagedAutomationRequest = inspect) => runMekaManagedAutomation(deps, request) };
}

describe('Meka managed local check automation', () => {
  const pluginModel = { agentKind: 'cc', model: 'plugin-model', providerId: 'plugin-provider', effort: 'high', fastMode: true } as const;

  it('creates the schedule with the configured plugin model and its execution options', async () => {
    const h = fixture('plugin-before-enable');
    h.readPluginModel.mockResolvedValue(pluginModel);
    await expect(h.run({ ...ensure, syncDefaultModel: true })).resolves.toMatchObject({ status: 'healthy',
      model: { agentKind: 'claude-code', model: 'plugin-model', providerId: 'plugin-provider', source: 'plugin', valid: true } });
    expect(h.scheduler.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...pluginModel, agentKind: 'claude-code' }));
    expect(h.verdict).toHaveBeenCalledWith('claude-code', 'plugin-model', 'plugin-provider');
    expect(h.defaults).not.toHaveBeenCalled();
  });

  it('reconciles a healthy old default to the plugin model and clears route options when reset', async () => {
    const h = fixture('plugin-after-enable');
    await h.run(ensure);
    h.readPluginModel.mockResolvedValue({ ...pluginModel, modelGroup: 'group-a' });
    await expect(runMekaManagedAutomation(h.deps, inspect, true)).resolves.toMatchObject({ status: 'unhealthy', issues: ['MODEL_UNAVAILABLE'] });
    expect(h.scheduler.updateFromCurrent).not.toHaveBeenCalled();
    await expect(reconcileActiveManagedAutomation(h.deps)).resolves.toMatchObject({ status: 'healthy', model: {
      source: 'plugin', model: 'plugin-model', modelGroup: 'group-a',
    } });
    expect(h.schedules.get('schedule-1')).toMatchObject({ ...pluginModel, agentKind: 'claude-code', modelGroup: 'group-a' });
    h.readPluginModel.mockResolvedValue({});
    await expect(h.run()).resolves.toMatchObject({ status: 'healthy', model: { source: 'default', model: 'default-model', modelGroup: null } });
    expect(h.schedules.get('schedule-1')).toMatchObject({ agentKind: 'codex', providerId: 'default-provider',
      model: 'default-model', effort: undefined, modelGroup: undefined, fastMode: false });
    expect(h.deps.broadcast).toHaveBeenCalledTimes(3);
  });

  it.each(['disabled', 'remote', 'missing group'] as const)('blocks an explicit %s route without dispatching the saved default', async mode => {
    const h = fixture(`invalid-explicit-${mode}`);
    const invalid = mode === 'remote' ? { ...pluginModel, agentDeviceId: 'another-device' }
      : mode === 'missing group' ? { ...pluginModel, modelGroup: 'unavailable-group' } : pluginModel;
    h.readPluginModel.mockResolvedValue(invalid);
    h.deps.hasModelGroup = () => false;
    h.verdict.mockImplementation(async (_agent, model) => model === 'plugin-model' ? { kind: 'reject', reason: 'model-disabled' } : { kind: 'pass' });
    await expect(h.run(ensure)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(h.scheduler.create).not.toHaveBeenCalled();
    expect(h.defaults).not.toHaveBeenCalled();
    h.readPluginModel.mockResolvedValue({});
    await h.run(ensure);
    h.defaults.mockClear();
    h.readPluginModel.mockResolvedValue(invalid);
    await expect(h.run()).resolves.toMatchObject({ status: 'unhealthy', issues: ['MODEL_UNAVAILABLE'],
      model: { source: 'plugin', model: 'plugin-model', valid: false, warning: expect.any(String) } });
    expect(h.schedules.get('schedule-1')?.status).toBe('paused');
    await expect(h.run({ ...ensure, syncDefaultModel: true })).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(h.scheduler.resume).not.toHaveBeenCalled();
    expect(h.defaults).not.toHaveBeenCalled();
    h.readPluginModel.mockResolvedValue({});
    await expect(h.run()).resolves.toMatchObject({ status: 'healthy', model: { source: 'default', model: 'default-model' } });
    expect(h.schedules.get('schedule-1')?.status).toBe('active');
  });

  it('uses the local ACP admission and model group checks and preserves both in the schedule', async () => {
    const h = fixture('plugin-group-acp');
    const route = { agentKind: 'acp', providerId: 'acp-plugin:fixture', model: 'default', effort: 'high',
      modelGroup: 'group-a', fastMode: false } as const;
    h.readPluginModel.mockResolvedValue(route);
    await expect(h.run(ensure)).resolves.toMatchObject({ status: 'healthy', model: { source: 'plugin', agentKind: 'acp',
      modelGroup: 'group-a' } });
    expect(h.deps.hasModelGroup).toHaveBeenCalledWith('group-a');
    expect(h.deps.admitPluginEngine).toHaveBeenCalledWith(expect.objectContaining(route));
    expect(h.schedules.get('schedule-1')).toMatchObject(route);
    expect(h.verdict).not.toHaveBeenCalled();
    h.deps.admitPluginEngine = () => { throw new Error('private engine detail'); };
    const snapshot = await h.run();
    expect(snapshot).toMatchObject({ status: 'unhealthy', issues: ['MODEL_UNAVAILABLE'] });
    expect(JSON.stringify(snapshot)).not.toContain('private engine detail');
  });

  it('updates the model of a bound manually paused schedule and preserves the pause', async () => {
    const h = fixture('paused-model-update');
    await h.run(ensure);
    await h.run({ action: 'toggle_managed_automation', managedKey: 'local_check', enabled: false });
    h.readPluginModel.mockResolvedValue(pluginModel);
    await expect(h.run()).resolves.toMatchObject({ status: 'disabled', model: { source: 'plugin', model: 'plugin-model', valid: true } });
    expect(h.scheduler.resume).not.toHaveBeenCalled();
    expect(h.schedules.get('schedule-1')).toMatchObject({ status: 'paused', model: 'plugin-model' });
  });

  it('repairs filters on the still-bound plugin and event', async () => {
    const h = fixture('bound-filter-drift');
    const initial = await h.run(ensure);
    const scheduleId = initial.scheduleId!;
    const selected = h.schedules.get(scheduleId)!;
    const trigger = selected.webhookTrigger!;
    const source = trigger.source;
    if (source?.preset !== 'plugin') throw new Error('Expected plugin trigger');
    h.schedules.set(scheduleId, { ...selected, webhookTrigger: { ...trigger, source: { ...source, sources: [
      { ...source.sources[0], filters: [{ field: 'jiraKey', operator: 'equals', value: 'GAME-42' }] },
    ] } } });
    expect(await runMekaManagedAutomation(h.deps, inspect, true)).toMatchObject({ status: 'unhealthy', scheduleId, issues: ['TRIGGER_MISMATCH'] });
    expect(h.scheduler.updateFromCurrent).not.toHaveBeenCalled();
    expect(await h.run(inspect)).toMatchObject({ status: 'healthy', scheduleId, issues: [] });
    expect(h.scheduler.create).toHaveBeenCalledTimes(1);
  });

  it('waits for subscriptions to refresh before returning ensure and resume health', async () => {
    const h = fixture('subscription-refresh');
    let subscribed = false;
    const pendingEventCount = vi.fn(() => 2);
    h.eventSource.mockImplementation(() => ({ plugin: h.deps.pluginId, state: 'listening', subscribed }));
    h.deps.pendingEventCount = pendingEventCount;
    const toggle = { action: 'toggle_managed_automation', managedKey: 'local_check' } as const;
    for (const request of [ensure, { ...toggle, enabled: true }] as const) {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      h.deps.syncSubscriptions = async () => {
        entered.resolve();
        await release.promise;
        subscribed = true;
      };
      const settled = vi.fn();
      const pending = h.run(request).then(result => { settled(); return result; });
      await entered.promise;
      try {
        await Promise.resolve();
        expect(settled).not.toHaveBeenCalled();
        expect(subscribed).toBe(false);
      } finally {
        release.resolve();
      }
      await expect(pending).resolves.toMatchObject({
        status: 'healthy', scheduleId: 'schedule-1', issues: [], eventSource: { subscribed: true }, pendingEvents: 2,
      });
      h.deps.syncSubscriptions = async () => { subscribed = false; };
      await h.run({ ...toggle, enabled: false });
    }
    expect(pendingEventCount).toHaveBeenCalledWith('schedule-1');
  });

  it('creates, inspects, pauses, resumes and repairs an event-only task through the real scheduler', async () => {
    const h = fixture('real-scheduler');
    const saved = new Map<string, Schedule>();
    const unexpectedOperation = async (): Promise<never> => { throw new Error('Unexpected schedule execution'); };
    const storage: ScheduleStorage = {
      async list() { return [...saved.values()].map(schedule => structuredClone(schedule)); },
      async listActive() { return (await this.list()).filter(schedule => schedule.status === 'active'); },
      async get(id) { return structuredClone(saved.get(id) ?? null); },
      async insert(schedule) {
        saved.set(schedule.id, structuredClone(schedule));
        return structuredClone(schedule);
      },
      async update(id, patch, expected) {
        const current = saved.get(id);
        if (!current || (expected && current.scheduleRevision !== expected.scheduleRevision)) return null;
        return this.insert({ ...current, ...patch });
      },
      async listRuns() { return []; },
      async hasRunningRuns() { return false; },
      async hasFreshRunningRuns() { return false; },
      async hasUnfinishedRuns() { return false; },
      delete: unexpectedOperation, claimDueFire: unexpectedOperation, insertRun: unexpectedOperation,
      updateRun: unexpectedOperation, deleteRun: unexpectedOperation, markRunningAsInterrupted: unexpectedOperation,
      touchRunHeartbeats: unexpectedOperation,
    };
    const scheduler = new Scheduler({ storage, runner: { fire: unexpectedOperation },
      clock: { now: () => Date.UTC(2026, 11, 13, 8) }, generateId: () => 'real-schedule' });
    h.deps.scheduler = scheduler;
    await expect(h.run(ensure)).resolves.toMatchObject({ status: 'healthy', scheduleId: 'real-schedule' });
    await expect(h.run()).resolves.toMatchObject({ status: 'healthy', issues: [] });
    const schedule = (await scheduler.list())[0];
    expect(schedule).toMatchObject({ kind: 'cron', cronExpr: '0 9 * * *', manual: true, recurring: true });
    expect(schedule.nextFireAt).toBeUndefined();
    const toggle = { action: 'toggle_managed_automation', managedKey: 'local_check' } as const;
    await expect(h.run({ ...toggle, enabled: false })).resolves.toMatchObject({ status: 'disabled' });
    await expect(h.run({ ...toggle, enabled: true })).resolves.toMatchObject({ status: 'healthy' });
    expect((await scheduler.get(schedule.id))?.nextFireAt).toBeUndefined();
    const oldPrompt = '旧版托管初检提示词';
    await scheduler.update(schedule.id, { prompt: oldPrompt, manual: false });
    h.deps.writeRecord({ ...h.deps.readRecord()!, presetVersion: 1, promptSha256: createHash('sha256').update(oldPrompt).digest('hex') });
    await expect(runMekaManagedAutomation(h.deps, inspect, true)).resolves.toMatchObject({
      status: 'unhealthy', presetVersion: 1, expectedPresetVersion: 2, issues: ['PRESET_OUTDATED'],
    });
    await expect(h.run()).resolves.toMatchObject({
      status: 'healthy', scheduleId: schedule.id, presetVersion: 2, expectedPresetVersion: 2, issues: [],
    });
    const repaired = await scheduler.get(schedule.id);
    expect(repaired).toMatchObject({ prompt: schedule.prompt, manual: true });
    expect(repaired?.prompt).toContain('checkMode: "p4_shelf"');
    expect(repaired?.prompt).toContain('autoFixEligible: false');
    expect(repaired?.prompt).toContain('p4 describe -S -du <cl>、p4 print <depotFile>@=<cl>');
    expect(repaired?.prompt).toContain('工作区已还原或无法在本机运行回归测试，均不单独构成失败');
    expect(repaired?.prompt).toContain('基础硬门禁通过且未发现实际语义或规则问题时，上报 passed: true');
    expect(h.deps.readRecord()).toMatchObject({
      scheduleId: schedule.id, presetVersion: 2, promptSha256: createHash('sha256').update(schedule.prompt).digest('hex'),
    });
    expect(repaired?.nextFireAt).toBeUndefined();
    expect(saved.size).toBe(1);
  });

  it('serializes create requests and uses the versioned local event preset', async () => {
    const h = fixture('create');
    await expect(h.run()).resolves.toMatchObject({ status: 'missing', scheduleId: null, model: null, issues: [] });
    const receipts = await Promise.all([h.run(ensure), h.run(ensure)]);
    expect(receipts).toEqual(Array(2).fill(expect.objectContaining({ status: 'healthy', scheduleId: 'schedule-1', presetVersion: 2 })));
    expect(h.scheduler.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agentKind: 'codex', model: 'default-model', providerId: 'default-provider', workspaceKind: 'dialogue', persistentSession: false,
      silentWhenIdle: true, recurring: true, manual: true, cronExpr: '0 9 * * *', agentDeviceId: undefined,
      webhookTrigger: { events: [], source: { preset: 'plugin', sources: [{ plugin: 'meka-workspace', events: [LOCAL_CHECK_EVENT] }] } },
    }));
    expect(h.deps.readRecord()).toMatchObject({ scheduleId: 'schedule-1', presetVersion: 2, promptSha256: expect.stringMatching(/^[a-f0-9]{64}$/u) });
    await expect(h.run(open)).resolves.toEqual({ opened: true, scheduleId: 'schedule-1' });
    expect(h.deps.openRuns).toHaveBeenCalledWith('schedule-1');
  });

  it('adopts the single existing task, applies the default, and toggles the same schedule', async () => {
    const h = fixture('adopt');
    const legacy = legacySchedule();
    h.schedules.set(legacy.id, legacy);
    await expect(h.run()).resolves.toMatchObject({ status: 'disabled', issues: ['MODEL_UNAVAILABLE', 'PRESET_OUTDATED'] });
    await expect(h.run(ensure)).resolves.toMatchObject({ status: 'healthy', scheduleId: legacy.id, name: legacy.name,
      model: { model: 'default-model', providerId: 'default-provider', valid: true } });
    expect(h.scheduler.create).not.toHaveBeenCalled();
    const toggle = { action: 'toggle_managed_automation', managedKey: 'local_check' } as const;
    const beforePause = h.schedules.get(legacy.id);
    await expect(h.run({ ...toggle, enabled: false })).resolves.toMatchObject({ status: 'disabled' });
    expect(h.scheduler.pause).toHaveBeenCalledWith(legacy.id, { expectedSchedule: beforePause });
    await expect(h.run({ ...toggle, enabled: true })).resolves.toMatchObject({ status: 'healthy' });
    await expect(h.run({ ...ensure, syncDefaultModel: true })).resolves.toMatchObject({ model: { model: 'default-model' } });
    expect(h.deps.broadcast).toHaveBeenCalledTimes(4);
  });

  it('detects and repairs the previous instance binding and reports listener and run failures', async () => {
    const h = fixture('rebind');
    await h.run(ensure);
    h.deps.pluginId = 'meka-dev-workspace';
    h.deps.ghostId = 'meka-dev-workspace';
    await expect(h.run()).resolves.toMatchObject({ status: 'healthy', scheduleId: 'schedule-1' });
    expect(h.schedules.get('schedule-1')?.webhookTrigger?.source).toEqual({
      preset: 'plugin', sources: [{ plugin: 'meka-dev-workspace', events: [LOCAL_CHECK_EVENT] }],
    });
    expect(h.deps.readRecord()?.pluginId).toBe('meka-dev-workspace');
    h.eventSource.mockReturnValue({ plugin: h.deps.pluginId, state: 'error', subscribed: true });
    h.setRuns([1, 2, 3, 4].map(firedAt => ({ id: String(firedAt), scheduleId: 'schedule-1', status: 'failed', firedAt, errorMsg: 'private' })));
    await expect(h.run()).resolves.toMatchObject({ status: 'unhealthy', issues: ['EVENT_SOURCE_ERROR', 'RECENT_RUN_FAILURES'],
      consecutiveFailures: 3, recentRuns: [expect.objectContaining({ id: '4', errorMsg: '本次执行失败，未记录详细原因。请查看运行记录。' }),
        expect.objectContaining({ id: '3' }), expect.objectContaining({ id: '2' })] });
    expect(h.deps.recoverEventSource).toHaveBeenCalledOnce();
  });

  it('waits for event source recovery before returning a resumed schedule', async () => {
    const h = fixture('resume-listener');
    const toggle = { action: 'toggle_managed_automation', managedKey: 'local_check' } as const;
    await h.run(ensure);
    h.eventSource.mockReturnValue({ plugin: h.deps.pluginId, state: 'error', subscribed: false });
    const recovered = Promise.withResolvers<void>();
    const recovering = Promise.withResolvers<void>();
    h.deps.recoverEventSource = vi.fn(async () => {
      recovering.resolve();
      await recovered.promise;
      h.eventSource.mockReturnValue({ plugin: h.deps.pluginId, state: 'listening', subscribed: true });
    });
    await expect(h.run({ ...toggle, enabled: false })).resolves.toMatchObject({ status: 'disabled' });
    expect(h.deps.recoverEventSource).not.toHaveBeenCalled();
    const result = h.run({ ...toggle, enabled: true });
    await recovering.promise;
    recovered.resolve();
    await expect(result).resolves.toMatchObject({ status: 'healthy', issues: [], eventSource: { subscribed: true, state: 'listening' } });
  });

  it('refuses to modify or expose the history of a schedule repurposed for a different plugin', async () => {
    const h = fixture('foreign');
    await h.run(ensure);
    const other = { ...h.schedules.get('schedule-1')!, webhookTrigger: trigger('other-plugin') };
    h.schedules.set(other.id, other);
    const runReads = h.scheduler.listRuns.mock.calls.length;
    await expect(h.run()).resolves.toMatchObject({ status: 'unhealthy', scheduleId: null, recentRuns: [], issues: ['TRIGGER_MISMATCH'] });
    expect(h.scheduler.listRuns).toHaveBeenCalledTimes(runReads);
    for (const request of [ensure, open, { action: 'toggle_managed_automation', managedKey: 'local_check', enabled: false }] as const) {
      await expect(h.run(request)).rejects.toMatchObject({ code: 'MANAGED_AUTOMATION_UNAVAILABLE' });
    }
    expect(h.schedules.get(other.id)).toEqual(other);
    expect(h.scheduler.updateFromCurrent).not.toHaveBeenCalled();
  });

  it('fails without mutating when there is no valid default or legacy ownership is ambiguous', async () => {
    const h = fixture('unavailable');
    h.verdict.mockResolvedValue({ kind: 'reject', reason: 'model-disabled' });
    await expect(h.run(ensure)).rejects.toMatchObject({ code: 'NO_AVAILABLE_MODEL' });
    expect(h.scheduler.create).not.toHaveBeenCalled();
    const legacy = legacySchedule();
    h.schedules.set(legacy.id, legacy);
    await expect(h.run()).resolves.toMatchObject({ issues: ['MODEL_UNAVAILABLE', 'PRESET_OUTDATED'] });
    h.schedules.set('another', { ...legacy, id: 'another' });
    await expect(h.run(ensure)).rejects.toMatchObject({ code: 'MANAGED_AUTOMATION_AMBIGUOUS' });
    expect(h.deps.readRecord()).toBeNull();
  });

  it('adopts and upgrades an active task once across concurrent inspections while keeping its name and timezone', async () => {
    const h = fixture('active-adopt');
    const legacy = { ...legacySchedule(), status: 'active' as const, timezone: 'Asia/Shanghai' };
    h.schedules.set(legacy.id, legacy);
    const result = await Promise.all([reconcileActiveManagedAutomation(h.deps), h.run(), h.run()]);
    expect(result).toEqual(Array(3).fill(expect.objectContaining({ status: 'healthy', scheduleId: legacy.id })));
    expect(h.scheduler.updateFromCurrent).toHaveBeenCalledOnce();
    expect(h.schedules.get(legacy.id)).toMatchObject({ name: legacy.name, timezone: legacy.timezone, model: 'default-model' });
    expect(h.deps.readRecord()).toMatchObject({ scheduleId: legacy.id });
    expect(h.scheduler.create).not.toHaveBeenCalled();
    expect(h.scheduler.resume).not.toHaveBeenCalled();
  });

  it('offers a valid fallback model without overwriting a paused task or masking a missing route', async () => {
    const h = fixture('fallback-model');
    const legacy = legacySchedule();
    h.schedules.set(legacy.id, legacy);
    h.verdict.mockImplementation(async (_, model) => model === 'default-model'
      ? { kind: 'pass' } : { kind: 'reject', reason: 'model-disabled' });
    await expect(h.run()).resolves.toMatchObject({ status: 'disabled' });
    expect(h.scheduler.updateFromCurrent).not.toHaveBeenCalled();
    h.schedules.set(legacy.id, { ...legacy, status: 'active' });
    h.defaults.mockResolvedValue(null);
    await expect(h.run()).resolves.toMatchObject({ status: 'unhealthy', issues: ['MODEL_UNAVAILABLE'] });
    expect(h.scheduler.updateFromCurrent).toHaveBeenCalledOnce();
    expect(h.schedules.get(legacy.id)?.model).toBe('custom-model');
    h.defaults.mockResolvedValue({ model: 'default-model', providerId: 'default-provider' });
    await expect(h.run(ensure)).resolves.toMatchObject({ status: 'healthy', model: { model: 'default-model' } });
    h.schedules.set(legacy.id, { ...h.schedules.get(legacy.id)!, model: 'custom-model' });
    await expect(h.run()).resolves.toMatchObject({ status: 'healthy', model: { model: 'default-model' } });
    expect(h.scheduler.resume).not.toHaveBeenCalled();
  });

  it('backs off failed reconciliation at 60 seconds, 5 minutes and 15 minutes per account', async () => {
    const time = vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      const h = fixture('reconcile-backoff');
      const other = fixture('other-account');
      const legacy = { ...legacySchedule(), status: 'active' as const };
      h.schedules.set(legacy.id, legacy);
      other.schedules.set(legacy.id, legacy);
      h.scheduler.updateFromCurrent.mockRejectedValue(new Error('sensitive failure'));
      const report = vi.fn();
      h.deps.reportReconcileFailure = report;
      for (const [now, attempts] of [[0, 1], [59_999, 1], [60_000, 2], [359_999, 2], [360_000, 3], [1_259_999, 3], [1_260_000, 4]]) {
        time.mockReturnValue(now);
        const snapshot = await h.run();
        expect(snapshot).toMatchObject({ status: 'unhealthy', reconcileWarning: expect.any(String) });
        expect(JSON.stringify(snapshot)).not.toContain('sensitive failure');
        expect(h.scheduler.updateFromCurrent).toHaveBeenCalledTimes(attempts);
        expect(report).toHaveBeenCalledTimes(attempts);
      }
      await expect(other.run()).resolves.toMatchObject({ status: 'healthy' });
    } finally { time.mockRestore(); }
  });

  it('returns healthy after resubscribing an active listener without writing the schedule', async () => {
    const h = fixture('active-listener');
    await h.run(ensure);
    h.eventSource.mockReturnValue({ plugin: h.deps.pluginId, state: 'disconnected', subscribed: false });
    h.deps.recoverEventSource = vi.fn(async () => {
      h.eventSource.mockReturnValue({ plugin: h.deps.pluginId, state: 'listening', subscribed: true });
    });
    await expect(h.run()).resolves.toMatchObject({ status: 'healthy', eventSource: { subscribed: true } });
    expect(h.deps.recoverEventSource).toHaveBeenCalledOnce();
    expect(h.scheduler.updateFromCurrent).not.toHaveBeenCalled();
  });
});
