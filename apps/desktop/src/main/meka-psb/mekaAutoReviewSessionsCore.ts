import { randomUUID } from 'node:crypto';
import type { Schedule, ScheduleAgentKind, ScheduleRun } from '@cindy/maker-scheduler';
import { z } from 'zod';
import type { MekaAutoReviewRunSessionEntry, MekaAutoReviewSessionsByRunId } from '../../shared/meka-automation-readiness.js';
import { sanitizePsbRuntimeMeta } from '../../shared/psb-remote-workspace.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';

export const MEKA_AUTO_REVIEW_SCHEDULE_ID = 'meka-auto-review';
export const MEKA_AUTO_REVIEW_SCHEDULE_NAME = 'Meka AI 自动审查';
export const MEKA_AUTO_REVIEW_SCHEDULE_PROMPT = '由 Meka 提审工作区自动触发的 AI 代码审查与修复任务。';
export const MEKA_AUTO_REVIEW_INTERRUPTED_ERROR = '应用重启导致自动审查中断。';

const entrySchema = z.object({
  sessionId: z.string().min(1).max(256), phase: z.enum(['review', 'fix']), round: z.int().nonnegative(),
  title: z.string(), engine: z.string().max(64), model: z.string().min(1).max(256).optional(),
  status: z.enum(['running', 'completed', 'failed', 'superseded']),
  startedAt: z.int().nonnegative(), lastActiveAt: z.int().nonnegative(), subAction: z.string().max(256),
});
const maxRuns = 100;
const maxSessionsPerRun = 32;
const reconcileRunsLimit = 200;
export type MekaAutoReviewHistoryScope = { ownerScope: string; filePath: string };
export type MekaAutoReviewScheduleRunTerminalStatus = 'success' | 'failed' | 'aborted';

export interface MekaAutoReviewScheduleStoragePort {
  get(id: string): Promise<Schedule | null>;
  insert(schedule: Schedule): Promise<Schedule>;
  update(id: string, patch: Partial<Schedule>): Promise<Schedule | null>;
  insertRun(run: ScheduleRun): Promise<ScheduleRun>;
  updateRun(id: string, patch: Partial<ScheduleRun>): Promise<ScheduleRun | null>;
  listRuns(scheduleId: string, limit?: number): Promise<ScheduleRun[]>;
  touchRunHeartbeats?(runIds: readonly string[], heartbeatAt: number): Promise<void>;
}

export interface MekaAutoReviewInitialUserMessageInput {
  readonly sessionId: string;
  readonly clientId: string;
  readonly content: string;
  readonly scheduleRunId: string;
  readonly scheduleId: string;
  readonly scheduleName: string;
}

export interface MekaAutoReviewSessionRegistrationHandle {
  readonly scheduleRunId?: string;
  touchHeartbeat?(at: number): Promise<void>;
  finishRun?(outcome: {
    status: MekaAutoReviewScheduleRunTerminalStatus;
    finishedAt: number;
    resultText?: string;
    errorMsg?: string;
  }): Promise<void>;
}

function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export async function ensureMekaAutoReviewSchedule(
  storage: Pick<MekaAutoReviewScheduleStoragePort, 'get' | 'insert' | 'update'>,
  options: { agentKind: ScheduleAgentKind; now: number; lastFiredAt?: number; timezone?: string },
): Promise<Schedule> {
  let existing = await storage.get(MEKA_AUTO_REVIEW_SCHEDULE_ID);
  if (!existing) {
    const candidate: Schedule = {
      id: MEKA_AUTO_REVIEW_SCHEDULE_ID,
      name: MEKA_AUTO_REVIEW_SCHEDULE_NAME,
      prompt: MEKA_AUTO_REVIEW_SCHEDULE_PROMPT,
      jobType: 'prompt',
      executionMode: 'agent',
      source: 'user',
      kind: 'cron',
      cronExpr: '0 0 * * *',
      timezone: options.timezone || defaultTimezone(),
      recurring: false,
      manual: true,
      agentKind: options.agentKind,
      workspaceKind: 'project',
      useWorktree: false,
      notify: { desktop: false, feishu: false, wecomGroup: false },
      status: 'active',
      createdAt: options.now,
      updatedAt: options.now,
      ...(options.lastFiredAt !== undefined ? { lastFiredAt: options.lastFiredAt } : {}),
    };
    try {
      return await storage.insert(candidate);
    } catch (error) {
      existing = await storage.get(MEKA_AUTO_REVIEW_SCHEDULE_ID);
      if (!existing) throw error;
    }
  }
  const nextLastFiredAt = options.lastFiredAt !== undefined
    ? Math.max(existing.lastFiredAt ?? 0, options.lastFiredAt)
    : existing.lastFiredAt;
  const patch: Partial<Schedule> = {
    updatedAt: options.now,
    ...(nextLastFiredAt !== existing.lastFiredAt ? { lastFiredAt: nextLastFiredAt } : {}),
    ...(existing.name !== MEKA_AUTO_REVIEW_SCHEDULE_NAME ? { name: MEKA_AUTO_REVIEW_SCHEDULE_NAME } : {}),
    ...(existing.prompt !== MEKA_AUTO_REVIEW_SCHEDULE_PROMPT ? { prompt: MEKA_AUTO_REVIEW_SCHEDULE_PROMPT } : {}),
    ...(existing.source === 'bot' ? { source: 'user' as const } : {}),
    ...(existing.manual !== true ? { manual: true } : {}),
    ...(existing.recurring !== false ? { recurring: false } : {}),
    ...(existing.nextFireAt !== undefined ? { nextFireAt: undefined } : {}),
    ...(existing.status !== 'active' ? { status: 'active' as const } : {}),
    ...(existing.agentKind !== options.agentKind ? { agentKind: options.agentKind } : {}),
  };
  return (await storage.update(MEKA_AUTO_REVIEW_SCHEDULE_ID, patch)) ?? { ...existing, ...patch };
}

export async function reconcileInterruptedMekaAutoReviewRuns(deps: {
  storage: MekaAutoReviewScheduleStoragePort;
  activeRunIds?: ReadonlySet<string>;
  activeSessionIds?: ReadonlySet<string>;
  now?: number;
  isDbCurrent?: () => boolean;
  broadcastScheduleChanged?: (scheduleId: string) => void;
}): Promise<number> {
  if (deps.isDbCurrent && !deps.isDbCurrent()) return 0;
  const existing = await deps.storage.get(MEKA_AUTO_REVIEW_SCHEDULE_ID);
  if (!existing || (deps.isDbCurrent && !deps.isDbCurrent())) return 0;
  const runs = await deps.storage.listRuns(MEKA_AUTO_REVIEW_SCHEDULE_ID, reconcileRunsLimit);
  const stale = runs.filter(run => run.status === 'running'
    && !deps.activeRunIds?.has(run.id)
    && !(run.sessionId && deps.activeSessionIds?.has(run.sessionId)));
  if (stale.length === 0 || (deps.isDbCurrent && !deps.isDbCurrent())) return 0;
  const finishedAt = deps.now ?? Date.now();
  for (const run of stale) {
    if (deps.isDbCurrent && !deps.isDbCurrent()) return 0;
    await deps.storage.updateRun(run.id, {
      status: 'interrupted',
      finishedAt,
      errorMsg: MEKA_AUTO_REVIEW_INTERRUPTED_ERROR,
    });
  }
  if (!deps.isDbCurrent || deps.isDbCurrent()) {
    await deps.storage.update(MEKA_AUTO_REVIEW_SCHEDULE_ID, { lastFinishedAt: finishedAt, updatedAt: finishedAt });
    deps.broadcastScheduleChanged?.(MEKA_AUTO_REVIEW_SCHEDULE_ID);
  }
  return stale.length;
}

function sessionHistory(latest: MekaAutoReviewRunSessionEntry, previous: MekaAutoReviewRunSessionEntry[] = []) {
  const seen = new Set<string>();
  return [latest, ...previous].filter(({ sessionId }) => {
    if (seen.has(sessionId)) return false;
    seen.add(sessionId);
    return true;
  }).slice(0, maxSessionsPerRun);
}

export async function registerMekaAutoReviewSession<S extends { id: string }>(
  session: S,
  deps: {
    isCurrent(): boolean;
    isDbCurrent?(): boolean;
    backfillSource(sessionId: string, source: 'scheduler'): Promise<boolean>;
    wireSession(session: S): void;
    emitSessionCreated(sessionId: string): void;
    turnPrompt?: string;
    agentKind?: ScheduleAgentKind;
    startedAt?: number;
    createRunId?: () => string;
    createMessageClientId?: () => string;
    scheduleStorage?: MekaAutoReviewScheduleStoragePort;
    writeInitialUserMessage?: (input: MekaAutoReviewInitialUserMessageInput) => Promise<void>;
    broadcastScheduleChanged?: (scheduleId: string) => void;
  },
): Promise<MekaAutoReviewSessionRegistrationHandle> {
  if (!deps.isCurrent()) throw new Error('Automatic review account or session changed before registration');
  const marked = await deps.backfillSource(session.id, 'scheduler');
  if (!deps.isCurrent()) throw new Error('Automatic review account or session changed during registration');
  if (!marked) throw new Error('Could not register the automatic review conversation in the automation list');
  if (!deps.scheduleStorage) {
    deps.wireSession(session);
    deps.emitSessionCreated(session.id);
    return {};
  }
  const storage = deps.scheduleStorage;
  const isDbCurrent = deps.isDbCurrent ?? (() => true);
  const startedAt = deps.startedAt ?? Date.now();
  const scheduleRunId = deps.createRunId ? deps.createRunId() : randomUUID();
  await ensureMekaAutoReviewSchedule(storage, {
    agentKind: deps.agentKind ?? 'codex',
    now: startedAt,
    lastFiredAt: startedAt,
  });
  if (!deps.isCurrent()) throw new Error('Automatic review account or session changed during registration');
  await storage.insertRun({
    id: scheduleRunId,
    scheduleId: MEKA_AUTO_REVIEW_SCHEDULE_ID,
    sessionId: session.id,
    firedAt: startedAt,
    heartbeatAt: startedAt,
    status: 'running',
    triggerSource: 'meka-auto-review',
  });
  let finalized = false;
  const finishRun: NonNullable<MekaAutoReviewSessionRegistrationHandle['finishRun']> = async (outcome) => {
    if (finalized) return;
    finalized = true;
    if (!isDbCurrent()) return;
    await storage.updateRun(scheduleRunId, {
      status: outcome.status,
      finishedAt: outcome.finishedAt,
      ...(outcome.resultText !== undefined ? { resultText: outcome.resultText } : {}),
      ...(outcome.errorMsg !== undefined ? { errorMsg: outcome.errorMsg } : {}),
    });
    if (!isDbCurrent()) return;
    await storage.update(MEKA_AUTO_REVIEW_SCHEDULE_ID, {
      lastFinishedAt: outcome.finishedAt,
      updatedAt: outcome.finishedAt,
    });
    if (isDbCurrent()) deps.broadcastScheduleChanged?.(MEKA_AUTO_REVIEW_SCHEDULE_ID);
  };
  try {
    if (!deps.isCurrent()) throw new Error('Automatic review account or session changed during registration');
    if (deps.writeInitialUserMessage && deps.turnPrompt !== undefined && deps.turnPrompt.length > 0) {
      await deps.writeInitialUserMessage({
        sessionId: session.id,
        clientId: deps.createMessageClientId ? deps.createMessageClientId() : randomUUID(),
        content: deps.turnPrompt,
        scheduleRunId,
        scheduleId: MEKA_AUTO_REVIEW_SCHEDULE_ID,
        scheduleName: MEKA_AUTO_REVIEW_SCHEDULE_NAME,
      });
    }
    if (!deps.isCurrent()) throw new Error('Automatic review account or session changed during registration');
    deps.wireSession(session);
    deps.emitSessionCreated(session.id);
    deps.broadcastScheduleChanged?.(MEKA_AUTO_REVIEW_SCHEDULE_ID);
  } catch (error) {
    const status: MekaAutoReviewScheduleRunTerminalStatus = deps.isCurrent() ? 'failed' : 'aborted';
    const message = error instanceof Error ? error.message : String(error);
    await finishRun({ status, finishedAt: Date.now(), errorMsg: message }).catch(() => {});
    throw error;
  }
  return {
    scheduleRunId,
    async touchHeartbeat(at) {
      if (finalized || !deps.isCurrent()) return;
      await storage.touchRunHeartbeats?.([scheduleRunId], at);
    },
    finishRun,
  };
}

export function createMekaAutoReviewSessionsStore(readScope: () => MekaAutoReviewHistoryScope | null, warn: (error: unknown) => void) {
  let scope: MekaAutoReviewHistoryScope | null = null;
  let sessions = new Map<string, MekaAutoReviewSessionsByRunId[string]>();
  const current = () => {
    const next = readScope();
    if (next?.ownerScope === scope?.ownerScope && next?.filePath === scope?.filePath) return next;
    scope = next;
    sessions = new Map();
    if (!scope) return null;
    try {
      const stored = readAtomicFileSync(scope.filePath, { repair: false });
      const parsed = z.record(z.string().min(1).max(256), z.object({ latest: entrySchema, history: z.array(entrySchema) }))
        .parse(stored ? JSON.parse(stored) : {});
      const finishInterrupted = (entry: MekaAutoReviewRunSessionEntry) => entry.status === 'running'
        ? { ...entry, status: 'failed' as const } : entry;
      sessions = new Map(Object.entries(parsed).sort(([, a], [, b]) => a.latest.lastActiveAt - b.latest.lastActiveAt)
        .slice(-maxRuns).map(([id, { latest, history }]) => {
          const restored = finishInterrupted(latest);
          return [id, { latest: restored, history: sessionHistory(restored, history.map(finishInterrupted)) }];
        }));
    } catch (error) {
      warn(error);
    }
    return scope;
  };
  return {
    read(): MekaAutoReviewSessionsByRunId {
      current();
      return Object.fromEntries(sessions);
    },
    owns(sessionId: string): boolean {
      if (!current()) return false;
      return [...sessions.values()].some(({ history }) => history.some(entry => entry.sessionId === sessionId));
    },
    missingModelSessionIds(): string[] {
      if (!current()) return [];
      const missing = new Set<string>();
      for (const { latest, history } of sessions.values()) {
        if (!latest.model) missing.add(latest.sessionId);
        for (const entry of history) {
          if (!entry.model) missing.add(entry.sessionId);
        }
      }
      return [...missing];
    },
    backfillModels(modelsBySessionId: Readonly<Record<string, string>>): boolean {
      const active = current();
      if (!active) return false;
      let changed = false;
      const fill = (entry: MekaAutoReviewRunSessionEntry): MekaAutoReviewRunSessionEntry => {
        if (entry.model || !Object.hasOwn(modelsBySessionId, entry.sessionId)) return entry;
        const raw = modelsBySessionId[entry.sessionId];
        if (typeof raw !== 'string') return entry;
        if (entry.engine !== 'claude-code' && raw.trim() === 'claude-sonnet-4-6') return entry;
        const cleaned = sanitizePsbRuntimeMeta({ engine: entry.engine, model: raw })?.model;
        if (!cleaned) return entry;
        changed = true;
        return { ...entry, model: cleaned };
      };
      for (const [runId, value] of sessions) {
        const latest = fill(value.latest);
        const history = value.history.map(fill);
        if (latest !== value.latest || history.some((item, index) => item !== value.history[index])) {
          sessions.set(runId, { latest, history });
        }
      }
      if (!changed) return false;
      try { atomicWriteFileSync(active.filePath, JSON.stringify(Object.fromEntries(sessions))); }
      catch (error) { warn(error); }
      return true;
    },
    record(runId: string, entry: MekaAutoReviewRunSessionEntry, persist: boolean) {
      const active = current();
      if (!active) return;
      const previous = sessions.get(runId);
      const history = sessionHistory(entry, previous?.history);
      sessions.delete(runId);
      sessions.set(runId, { latest: entry, history });
      if (sessions.size > maxRuns) sessions.delete(sessions.keys().next().value!);
      if (persist) {
        try { atomicWriteFileSync(active.filePath, JSON.stringify(Object.fromEntries(sessions))); }
        catch (error) { warn(error); }
      }
      return previous?.latest.subAction !== entry.subAction;
    },
  };
}
