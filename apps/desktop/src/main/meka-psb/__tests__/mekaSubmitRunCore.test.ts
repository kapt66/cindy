import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as schema from '../../localDb/schema.js';
import { createMekaSubmitRunCore } from '../mekaSubmitRunCore.js';

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY); INSERT INTO sessions VALUES ('session');");
  db.exec(readFileSync(new URL('../../../../drizzle/0174_meka_submit_runs.sql', import.meta.url), 'utf8'));
});

afterEach(() => db.close());

function openStore() {
  return createMekaSubmitRunCore<{ batchId: string; idempotencyKey: string }>({ drizzle: drizzle(db, { schema }) });
}

it('resumes a single active run per session and preserves terminal runs in history', async () => {
  const [first, second] = await Promise.all([
    openStore().createOrResumeActiveRun('session', { jiraKey: 'GAME-1' }),
    openStore().createOrResumeActiveRun('session', { jiraKey: 'GAME-2' }),
  ]);
  expect(first.id).toBe(second.id);
  expect(second.payload.draft.jiraKey).toBe(first.jiraKey);
  const cancelled = await openStore().markCancelled(first.id, first.revision);
  expect(cancelled.completedAt).toEqual(expect.any(Number));
  const next = await openStore().createOrResumeActiveRun('session', { jiraKey: 'GAME-3' });
  expect(next.id).not.toBe(first.id);
  expect(await openStore().getActiveRunBySession('session')).toEqual(next);
  expect((await openStore().listRecentRuns('session')).map(run => run.id)).toEqual(expect.arrayContaining([first.id, next.id]));
});

it('uses revisions to claim execution and retains uncertain outcomes across store instances', async () => {
  const store = openStore();
  const run = await store.createOrResumeActiveRun('session', { jiraKey: 'GAME-4' });
  const ready = await store.transitionRunState(run.id, run.revision, 'ready');
  const attempts = await Promise.allSettled([store.markExecuting(run.id, ready.revision), store.markExecuting(run.id, ready.revision)]);
  expect(attempts.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  const running = (await store.getRunById(run.id))!;
  const registration = { batchId: 'batch-4', idempotencyKey: 'request-4' };
  const unknown = await store.markOutcomeUnknown(run.id, running.revision, { registration });
  const restarted = openStore();
  expect(await restarted.getActiveRunBySession('session')).toEqual(unknown);
  expect(unknown.payload.registration).toEqual(registration);
  await expect(restarted.markExecuting(run.id, unknown.revision)).rejects.toMatchObject({
    details: { code: 'MEKA_SUBMIT_INVALID_TRANSITION', recoveryStrategy: 'readonly_reconcile' },
  });
  await expect(restarted.markCompleted(run.id, running.revision)).rejects.toMatchObject({ code: 'MEKA_SUBMIT_REVISION_CONFLICT' });
  await expect(restarted.markCompleted(run.id, unknown.revision)).resolves.toMatchObject({ status: 'completed' });
});

it('persists two consecutive retries and a three-attempt total across concurrent requests', async () => {
  const store = openStore();
  const run = await store.createOrResumeActiveRun('session', { jiraKey: 'GAME-5' });
  await store.transitionRunState(run.id, run.revision, 'agent_assist');
  const attempts = await Promise.all(Array.from({ length: 3 }, () => openStore().recordAutoRemediationAttempt(run.id, 'P4_LOCK')));
  expect(attempts.filter(attempt => attempt.allowed)).toHaveLength(2);
  expect(await openStore().recordAutoRemediationAttempt(run.id, 'PSB_UNAVAILABLE')).toMatchObject({ allowed: true });
  expect(await openStore().recordAutoRemediationAttempt(run.id, 'P4_LOCK')).toMatchObject({
    allowed: false, run: { payload: { remediation: { total: 3, consecutive: 1, lastErrorCode: 'PSB_UNAVAILABLE' } } },
  });
});
