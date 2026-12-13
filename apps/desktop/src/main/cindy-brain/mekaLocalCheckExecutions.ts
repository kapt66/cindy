import type { SchedulerEvent } from '@cindy/maker-scheduler';
import type { MekaLocalCheckExecution, MekaLocalCheckExecutionRequest } from '../../shared/meka-managed-automation.js';
import { MekaManagedAutomationError } from './mekaManagedAutomation.js';

type Execution = { pluginId: string; scheduleId: string; value: MekaLocalCheckExecution };
type RunEvent = Extract<SchedulerEvent, { type: 'session-bound' | 'completed' | 'failed' | 'deferred' | 'skipped' }>;
type State = MekaLocalCheckExecution['state'];
const limit = 512;
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/u;
const active = (state: State) => state === 'starting' || state === 'running';

export class MekaLocalCheckExecutions {
  private readonly entries = new Map<string, Execution>();

  constructor(
    private readonly publish: (pluginId: string, execution: MekaLocalCheckExecution) => void,
    private readonly redact: (error: string) => string,
    private readonly now = Date.now,
  ) {}

  clear(): void { this.entries.clear(); }

  track(pluginId: string, scheduleId: string, fields: Record<string, unknown>, run?: { id: string; firedAt: number }): void {
    const { runId, revision } = fields;
    if (typeof runId !== 'string' || !idPattern.test(runId) || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return;
    const previous = this.entries.get(this.key(pluginId, runId));
    const existing = previous?.value;
    if (existing && (existing.revision > revision || (existing.revision === revision &&
      (existing.state === 'paused_by_user' || (!run && active(existing.state)) || existing.scheduleRunId === run?.id)))) return;
    this.set({ pluginId, scheduleId, value: { reviewRunId: runId, revision, state: run ? 'starting' : 'queued',
      ...(run && { scheduleRunId: run.id, startedAt: run.firedAt }) } });
  }

  confirm(pluginId: string, reviewRunId: string, revision: number, originSessionId?: string): boolean {
    const entry = this.entries.get(this.key(pluginId, reviewRunId));
    if (!entry || !entry.value.sessionId || !active(entry.value.state) ||
        revision < entry.value.revision || revision > entry.value.revision + 2 ||
        (originSessionId !== undefined && entry.value.sessionId !== originSessionId)) return false;
    if (entry.value.state !== 'running') this.set({ ...entry, value: { ...entry.value, state: 'running' } });
    return true;
  }

  onSchedulerEvent(event: RunEvent): void {
    for (const entry of [...this.entries.values()]) {
      const { value } = entry;
      if (entry.scheduleId !== event.scheduleId || value.scheduleRunId !== event.runId || !active(value.state)) continue;
      if (event.type === 'session-bound') {
        if (!value.sessionId) this.set({ ...entry, value: { ...value, sessionId: event.sessionId } });
      } else if (event.type === 'deferred') {
        this.set({ ...entry, value: { reviewRunId: value.reviewRunId, revision: value.revision, state: 'queued' } });
      } else if (event.type === 'failed') {
        this.finish(entry, event.aborted ? 'paused_by_user' : 'failed', event.sessionId, event.aborted ? undefined : event.error);
      } else {
        this.finish(entry, 'completed', event.sessionId);
      }
    }
  }

  onUserStop(sessionId: string): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.value.sessionId === sessionId && active(entry.value.state)) this.finish(entry, 'paused_by_user');
    }
  }

  async request(pluginId: string, input: MekaLocalCheckExecutionRequest, deps: {
    assertCurrent(): void;
    isRunActive?(scheduleRunId: string): boolean;
    open(sessionId: string): boolean;
    stop(sessionId: string, stillOwned: () => boolean): Promise<void>;
  }) {
    deps.assertCurrent();
    const entries = [...this.entries.values()].filter(entry => entry.pluginId === pluginId);
    if (input.action === 'list_local_check_executions') return { executions: entries.map(({ value }) => value) };
    if (input.action === 'open_local_check_session') {
      if (!entries.some(({ value }) => value.sessionId === input.sessionId)) throw new MekaManagedAutomationError('PERMISSION_DENIED');
      if (!deps.open(input.sessionId)) throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
      return { opened: true, sessionId: input.sessionId };
    }
    const key = this.key(pluginId, input.reviewRunId);
    const entry = this.entries.get(key);
    if (!entry || entry.value.sessionId !== input.sessionId || !active(entry.value.state)) {
      throw new MekaManagedAutomationError('PERMISSION_DENIED');
    }
    const stillOwned = () => {
      deps.assertCurrent();
      const latest = this.entries.get(key);
      return latest?.value.sessionId === input.sessionId && latest.value.scheduleRunId === entry.value.scheduleRunId &&
        active(latest.value.state) && !!latest.value.scheduleRunId && (deps.isRunActive?.(latest.value.scheduleRunId) ?? true);
    };
    if (!stillOwned()) throw new MekaManagedAutomationError('PERMISSION_DENIED');
    await deps.stop(input.sessionId, stillOwned);
    deps.assertCurrent();
    if (stillOwned()) this.onUserStop(input.sessionId);
    if (this.entries.get(key)?.value.state !== 'paused_by_user') throw new MekaManagedAutomationError('MANAGED_AUTOMATION_UNAVAILABLE');
    return { stopped: true, stopKind: 'manual_stop' as const };
  }

  private key(pluginId: string, runId: string): string { return JSON.stringify([pluginId, runId]); }

  private set(entry: Execution): void {
    const key = this.key(entry.pluginId, entry.value.reviewRunId);
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > limit) {
      const finished = [...this.entries].find(([, row]) => row.value.finishedAt !== undefined);
      this.entries.delete(finished?.[0] ?? this.entries.keys().next().value!);
    }
    this.publish(entry.pluginId, entry.value);
  }

  private finish(entry: Execution, state: 'paused_by_user' | 'failed' | 'completed', sessionId?: string, error?: string): void {
    const errorMessage = error && this.redact(error);
    this.set({ ...entry, value: { ...entry.value, state, finishedAt: this.now(),
      ...(sessionId && !entry.value.sessionId && { sessionId }), ...(errorMessage && { errorMessage }) } });
  }
}
