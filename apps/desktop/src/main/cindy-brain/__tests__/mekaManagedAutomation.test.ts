import type { Schedule, ScheduleRun } from '@cindy/maker-scheduler';
import { describe, expect, it, vi } from 'vitest';
import { LOCAL_CHECK_EVENT, runMekaManagedAutomation, type MekaManagedAutomationDeps } from '../mekaManagedAutomation.js';
import type { MekaManagedAutomationRequest } from '../../../shared/meka-managed-automation.js';

const inspect = { action: 'inspect_managed_automation', managedKey: 'local_check' } as const;
const ensure = { action: 'ensure_managed_automation', managedKey: 'local_check' } as const;
const open = { action: 'open_managed_automation_runs', managedKey: 'local_check' } as const;

function trigger(plugin: string) {
  return { endpointId: 'event-endpoint', events: [], source: { preset: 'plugin' as const, sources: [{ plugin, events: [LOCAL_CHECK_EVENT] }] } };
}

function legacySchedule(plugin = 'meka-workspace'): Schedule {
  return { id: 'legacy-schedule', name: 'My automation', status: 'paused', kind: 'cron', cronExpr: '', timezone: 'UTC',
    recurring: true, manual: false, workspaceKind: 'dialogue', useWorktree: false, notify: { desktop: false, feishu: false },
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
  const eventSource = vi.fn<MekaManagedAutomationDeps['eventSource']>(() => ({ plugin: deps.pluginId, subscribed: true, state: 'listening' }));
  const deps: MekaManagedAutomationDeps = { ownerScopeKey: scope, pluginId: 'meka-workspace', ghostId: 'meka-workspace', preferredAgent: 'codex',
    assertCurrent: vi.fn(), readRecord: () => record, writeRecord: next => { record = next; }, scheduler, resolveDefault: defaults,
    modelVerdict: verdict, eventSource, recoverEventSource: vi.fn(async () => undefined),
    broadcast: vi.fn(), openRuns: vi.fn(() => true) };
  return { deps, schedules, scheduler, defaults, verdict, eventSource, setRuns: (next: ScheduleRun[]) => { runs = next; },
    run: (request: MekaManagedAutomationRequest = inspect) => runMekaManagedAutomation(deps, request) };
}

describe('Meka managed local check automation', () => {
  it('serializes create requests and uses the versioned local event preset', async () => {
    const h = fixture('create');
    await expect(h.run()).resolves.toMatchObject({ status: 'missing', scheduleId: null, model: null, issues: [] });
    const receipts = await Promise.all([h.run(ensure), h.run(ensure)]);
    expect(receipts).toEqual(Array(2).fill(expect.objectContaining({ status: 'healthy', scheduleId: 'schedule-1', presetVersion: 1 })));
    expect(h.scheduler.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      agentKind: 'codex', model: 'default-model', providerId: 'default-provider', workspaceKind: 'dialogue', persistentSession: false,
      silentWhenIdle: true, recurring: true, cronExpr: '', agentDeviceId: undefined,
      webhookTrigger: { events: [], source: { preset: 'plugin', sources: [{ plugin: 'meka-workspace', events: [LOCAL_CHECK_EVENT] }] } },
    }));
    expect(h.deps.readRecord()).toMatchObject({ scheduleId: 'schedule-1', presetVersion: 1, promptSha256: expect.stringMatching(/^[a-f0-9]{64}$/u) });
    await expect(h.run(open)).resolves.toEqual({ opened: true, scheduleId: 'schedule-1' });
    expect(h.deps.openRuns).toHaveBeenCalledWith('schedule-1');
  });

  it('adopts the single existing task, keeps a valid override, and toggles the same schedule', async () => {
    const h = fixture('adopt');
    const legacy = legacySchedule();
    h.schedules.set(legacy.id, legacy);
    await expect(h.run()).resolves.toMatchObject({ status: 'disabled', issues: ['PRESET_OUTDATED'] });
    await expect(h.run(ensure)).resolves.toMatchObject({ status: 'healthy', scheduleId: legacy.id, name: legacy.name,
      model: { model: 'custom-model', providerId: 'custom-provider', valid: true } });
    expect(h.scheduler.create).not.toHaveBeenCalled();
    expect(h.defaults).not.toHaveBeenCalled();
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
    await expect(h.run()).resolves.toMatchObject({ status: 'unhealthy', issues: ['TRIGGER_MISMATCH', 'PRESET_OUTDATED'] });
    await expect(h.run(ensure)).resolves.toMatchObject({ status: 'healthy', scheduleId: 'schedule-1' });
    expect(h.schedules.get('schedule-1')?.webhookTrigger?.source).toEqual({
      preset: 'plugin', sources: [{ plugin: 'meka-dev-workspace', events: [LOCAL_CHECK_EVENT] }],
    });
    expect(h.deps.readRecord()?.pluginId).toBe('meka-dev-workspace');
    h.eventSource.mockReturnValue({ plugin: h.deps.pluginId, state: 'error', subscribed: true });
    h.setRuns([1, 2, 3, 4].map(firedAt => ({ id: String(firedAt), scheduleId: 'schedule-1', status: 'failed', firedAt, errorMsg: 'private' })));
    await expect(h.run()).resolves.toMatchObject({ status: 'unhealthy', issues: ['EVENT_SOURCE_ERROR', 'RECENT_RUN_FAILURES'],
      consecutiveFailures: 3, recentRuns: [expect.objectContaining({ id: '4', errorMsg: 'Scheduled run failed' }),
        expect.objectContaining({ id: '3' }), expect.objectContaining({ id: '2' })] });
    await h.run(ensure);
    expect(h.deps.recoverEventSource).toHaveBeenCalledOnce();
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
});
