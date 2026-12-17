import path from 'node:path';
import type { Schedule, Scheduler } from '@cindy/maker-scheduler';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import {
  MEKA_AUTO_REVIEW_READONLY_SCHEDULE_MESSAGE,
  MEKA_AUTO_REVIEW_SCHEDULE_ID,
  MEKA_AUTO_REVIEW_TRIGGER_SOURCE,
} from '../../../shared/meka-automation-readiness.js';
import { createBetterSqliteDatabase } from '../../localDb/betterSqliteFactory.js';
import { messageCreateToRow } from '../../localDb/mapper.js';
import { runMigrationReplay } from '../../localDb/migrationRunner.js';
import * as localDbSchema from '../../localDb/schema.js';
import { MAKER_INVOKE } from '../../maker-ipc/channels.js';
import { createScheduleOperations } from '../../maker-ipc/scheduleOperationsCore.js';
import { DrizzleScheduleStorage as CoreDrizzleScheduleStorage, type SchedulerDrizzleDb } from '../storage.js';

function createDbHarness() {
  const sqlite = createBetterSqliteDatabase(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const desktopRoot = path.resolve(import.meta.dirname, '../../../..');
  const vecFilename = process.platform === 'win32' ? 'vec0.dll' : process.platform === 'darwin' ? 'vec0.dylib' : 'vec0.so';
  sqlite.loadExtension(path.join(desktopRoot, 'native', 'sqlite-vec', `${process.platform}-${process.arch}`, vecFilename));
  runMigrationReplay(sqlite, { drizzleDir: path.join(desktopRoot, 'drizzle') });
  const db = drizzle(sqlite, { schema: localDbSchema }) as unknown as SchedulerDrizzleDb;
  const storage = new CoreDrizzleScheduleStorage(() => db, () => {});
  return { sqlite, db, storage };
}

function makeSchedule(id: string, patch: Partial<Schedule> = {}): Schedule {
  return {
    id,
    name: id === MEKA_AUTO_REVIEW_SCHEDULE_ID ? 'Meka AI 自动审查' : 'User schedule',
    prompt: 'Review changes',
    jobType: 'prompt',
    executionMode: 'agent',
    source: 'user',
    kind: 'cron',
    cronExpr: '0 0 * * *',
    timezone: 'UTC',
    recurring: false,
    manual: true,
    agentKind: 'codex',
    workspaceKind: 'project',
    useWorktree: false,
    notify: { desktop: false, feishu: false, wecomGroup: false },
    status: 'active',
    createdAt: 1_000,
    updatedAt: 1_000,
    ...patch,
  };
}

describe('CR-054D Meka auto-review scheduler guards', () => {
  it('excludes meka-auto-review runs from markRunningAsInterrupted and claimInterruptedRun while keeping normal schedule recovery intact', async ({ onTestFinished }) => {
    const { sqlite, db, storage } = createDbHarness();
    onTestFinished(() => { sqlite.close(); });

    await db.insert(localDbSchema.sessions).values([
      {
        id: 'sess-meka-running',
        title: 'AI 首审 · DEMO-1',
        workingDir: '/psb-remote/review',
        agentKind: 'codex',
        source: 'scheduler',
        status: 'active',
        createdAt: 1_000,
        updatedAt: 1_000,
        activeTurnStartedAt: 2_000,
      },
      {
        id: 'sess-user-running',
        title: 'Daily report',
        workingDir: '/local/repo',
        agentKind: 'codex',
        source: 'scheduler',
        status: 'active',
        createdAt: 1_000,
        updatedAt: 1_000,
        activeTurnStartedAt: 2_000,
      },
      {
        id: 'sess-meka-interrupted',
        title: 'AI 首审 · DEMO-2',
        workingDir: '/psb-remote/review',
        agentKind: 'codex',
        source: 'scheduler',
        status: 'active',
        createdAt: 1_000,
        updatedAt: 1_000,
        activeTurnStartedAt: 2_000,
      },
    ]);

    await storage.insert(makeSchedule(MEKA_AUTO_REVIEW_SCHEDULE_ID));
    await storage.insert(makeSchedule('user-sched', { manual: false, recurring: true }));

    await storage.insertRun({
      id: 'run-meka-stale',
      scheduleId: MEKA_AUTO_REVIEW_SCHEDULE_ID,
      sessionId: 'sess-meka-running',
      firedAt: 1_000,
      heartbeatAt: 1_000,
      status: 'running',
      triggerSource: MEKA_AUTO_REVIEW_TRIGGER_SOURCE,
    });
    await storage.insertRun({
      id: 'run-user-stale',
      scheduleId: 'user-sched',
      sessionId: 'sess-user-running',
      firedAt: 1_000,
      heartbeatAt: 1_000,
      status: 'running',
    });

    const affected = await storage.markRunningAsInterrupted(100_000);
    expect(affected).toEqual(['user-sched']);
    expect((await storage.listRuns(MEKA_AUTO_REVIEW_SCHEDULE_ID))[0]?.status).toBe('running');
    expect((await storage.listRuns('user-sched'))[0]).toMatchObject({
      id: 'run-user-stale',
      status: 'interrupted',
      errorMsg: 'app restarted',
    });

    await storage.insertRun({
      id: 'run-meka-interrupted',
      scheduleId: MEKA_AUTO_REVIEW_SCHEDULE_ID,
      sessionId: 'sess-meka-interrupted',
      firedAt: 1_000,
      finishedAt: 1_500,
      status: 'interrupted',
      errorMsg: 'app restarted',
      triggerSource: MEKA_AUTO_REVIEW_TRIGGER_SOURCE,
    });
    await db.insert(localDbSchema.messages).values([
      messageCreateToRow('msg-user', 'sess-user-running', {
        clientId: 'client-user',
        role: 'user',
        content: 'Run daily report',
        agentMeta: { origin: { kind: 'scheduler', scheduleId: 'user-sched', scheduleName: 'User schedule', runId: 'run-user-stale' } },
        createdAt: 1_000,
      }, 1_000),
      messageCreateToRow('msg-meka', 'sess-meka-interrupted', {
        clientId: 'client-meka',
        role: 'user',
        content: 'Review CL 100',
        agentMeta: { origin: { kind: 'scheduler', scheduleId: MEKA_AUTO_REVIEW_SCHEDULE_ID, scheduleName: 'Meka AI 自动审查', runId: 'run-meka-interrupted' } },
        createdAt: 1_000,
      }, 1_000),
    ]);

    expect(await storage.claimInterruptedRun('sess-meka-interrupted', 200_000)).toBeNull();
    expect(await storage.claimInterruptedRun('sess-user-running', 200_000)).toMatchObject({
      id: 'run-user-stale',
      status: 'running',
    });
  });

  it('rejects manual runNow and timing mutations for meka-auto-review in storage and IPC operations', async ({ onTestFinished }) => {
    const { sqlite, storage } = createDbHarness();
    onTestFinished(() => { sqlite.close(); });

    await storage.insert(makeSchedule(MEKA_AUTO_REVIEW_SCHEDULE_ID));
    await expect(storage.update(MEKA_AUTO_REVIEW_SCHEDULE_ID, { manual: false }))
      .rejects.toThrow(MEKA_AUTO_REVIEW_READONLY_SCHEDULE_MESSAGE);
    await expect(storage.update(MEKA_AUTO_REVIEW_SCHEDULE_ID, { recurring: true }))
      .rejects.toThrow(MEKA_AUTO_REVIEW_READONLY_SCHEDULE_MESSAGE);
    await expect(storage.update(MEKA_AUTO_REVIEW_SCHEDULE_ID, { nextFireAt: Date.now() + 60_000 }))
      .rejects.toThrow(MEKA_AUTO_REVIEW_READONLY_SCHEDULE_MESSAGE);
    await expect(storage.update(MEKA_AUTO_REVIEW_SCHEDULE_ID, { lastFinishedAt: 9_000, updatedAt: 9_000 }))
      .resolves.toMatchObject({ id: MEKA_AUTO_REVIEW_SCHEDULE_ID, lastFinishedAt: 9_000, manual: true, recurring: false });

    const runNow = vi.fn();
    const updateFromCurrent = vi.fn();
    const operations = createScheduleOperations({
      withScheduler: (cb) => cb({
        scheduler: { runNow, updateFromCurrent } as unknown as Scheduler,
        storage,
      }),
      isRemoteInvoke: () => false,
      hookPathDeps: {
        resolveSessionWorkDir: async () => undefined,
        stabilizeCommand: async ({ command }) => command,
      },
      broadcast: vi.fn(),
      warn: vi.fn(),
    });

    await expect(operations[MAKER_INVOKE.SCHEDULE_RUN_NOW](MEKA_AUTO_REVIEW_SCHEDULE_ID))
      .rejects.toThrow(MEKA_AUTO_REVIEW_READONLY_SCHEDULE_MESSAGE);
    await expect(operations[MAKER_INVOKE.SCHEDULE_UPDATE](MEKA_AUTO_REVIEW_SCHEDULE_ID, { recurring: true, manual: false }))
      .rejects.toThrow(MEKA_AUTO_REVIEW_READONLY_SCHEDULE_MESSAGE);
    await expect(operations[MAKER_INVOKE.SCHEDULE_UPDATE](MEKA_AUTO_REVIEW_SCHEDULE_ID, { nextFireAt: 123_456 }))
      .rejects.toThrow(MEKA_AUTO_REVIEW_READONLY_SCHEDULE_MESSAGE);
    expect(runNow).not.toHaveBeenCalled();
    expect(updateFromCurrent).not.toHaveBeenCalled();
  });
});
