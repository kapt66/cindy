import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createDrizzleProxy } from '../../localDb/client/drizzleProxy.js';
import { runMigrationReplay } from '../../localDb/migrationRunner.js';
import * as schema from '../../localDb/schema.js';
import { rawAll } from '../../localDb/worker/opHandlers/rawAll.js';
import { rawGet } from '../../localDb/worker/opHandlers/rawGet.js';
import { run } from '../../localDb/worker/opHandlers/run.js';
import { createMekaSubmitStore } from '../mekaSubmitStore.js';

// Migration tier. The 0174 replay and store protect the durable draft and the
// no-automatic-retry contract. Older replay tests do not exercise this store.
// The review regressions use a payload one byte over budget with a landed review,
// two interrupted sessions with different recovery outcomes, and inconsistent CAS payloads.
// At the exact write and recovery ceilings, a valid state transition must still release the active slot.
describe('Meka Submit store', () => {
  const migration = '0174_meka_submit_runs.sql';
  const pendingMigrations = (db: Database.Database) => runMigrationReplay(db, { drizzleDir });
  let drizzleDir: string;
  let rawDb: Database.Database;
  let store: ReturnType<typeof createMekaSubmitStore<Record<string, unknown>>>;

  const input = (id: string, sessionId = 'task') => ({ id, sessionId, createdAt: 100, payload: { draft: 'draft' } });

  beforeAll(() => {
    drizzleDir = mkdtempSync(path.join(tmpdir(), 'cindy-meka-submit-'));
    copyFileSync(new URL(`../../../../drizzle/${migration}`, import.meta.url), path.join(drizzleDir, migration));
    rawDb = new Database(':memory:');
    rawDb.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE sessions (id TEXT PRIMARY KEY);
      CREATE TABLE migration_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO migration_meta VALUES ('schema_version', '173');
      CREATE TABLE migration_history (seq INTEGER PRIMARY KEY, file_name TEXT NOT NULL, content_hash TEXT NOT NULL, applied_at INTEGER NOT NULL);
    `);
    expect(pendingMigrations(rawDb).applied.map(item => item.fileName)).toEqual([migration]);

    // Same asynchronous query builders and SQLite operation handlers as the Desktop DB worker.
    const handlers = { rawAll, rawGet, run };
    const db = createDrizzleProxy({
      send: async <T>(op: string, args?: unknown) => {
        const handler = handlers[op as keyof typeof handlers];
        if (!handler) throw new Error(`Unexpected SQLite operation: ${op}`);
        return handler(rawDb, args) as T;
      },
    });
    store = createMekaSubmitStore({ db });
  });

  beforeEach(() => {
    rawDb.exec("DELETE FROM sessions; INSERT INTO sessions VALUES ('task'), ('other-task'), ('idle-task');");
  });

  afterAll(() => {
    rawDb?.close();
    if (drizzleDir) rmSync(drizzleDir, { recursive: true, force: true });
  });

  it('preserves runs on replay and cascades a deleted session without removing other runs', async () => {
    await store.createRun(input('run-task'));
    await store.createRun(input('run-other', 'other-task'));
    expect(pendingMigrations(rawDb)).toMatchObject({ finalVersion: 174, applied: [] });
    expect(await store.getById('run-task')).toMatchObject({ revision: 1, payload: { draft: 'draft' } });

    rawDb.exec("DELETE FROM sessions WHERE id = 'task'");
    expect(await store.getById('run-task')).toBeNull();
    expect(await store.getById('run-other')).toMatchObject({ sessionId: 'other-task' });
  });

  it('serializes competing creates and allows a new draft after the existing one ends', async () => {
    const attempts = await Promise.all([store.createRun(input('run-first')), store.createRun(input('run-second'))]);
    const created = attempts.find(result => result.ok);
    expect(created?.run.status).toBe('collecting');
    expect(attempts.filter(result => !result.ok)).toEqual([{ ok: false, code: 'ACTIVE_RUN_EXISTS' }]);
    const active = await store.getActiveForSession('task');
    expect(active).toEqual(created?.run);

    if (!active) throw new Error('Expected the winning active draft');
    await store.updateRunCas(active.id, active.revision, { status: 'cancelled', updatedAt: 200 });
    expect(await store.createRun(input('run-new'))).toMatchObject({ ok: true, run: { id: 'run-new' } });
  });

  it.each(['cancelled', 'completed'] as const)('rejects reviving a %s run while another draft is active', async status => {
    await store.createRun(input('run-original'));
    await store.updateRunCas('run-original', 1, { status, updatedAt: 200 });
    await store.createRun(input('run-new'));
    await expect(store.updateRunCas('run-original', 1, { status: 'collecting', updatedAt: 300 }))
      .resolves.toEqual({ ok: false, conflict: true });
    await expect(store.updateRunCas('run-original', 2, { status: 'collecting', updatedAt: 300 }))
      .resolves.toEqual({ ok: false, reason: 'terminal_immutable' });
    expect(await store.getById('run-original')).toMatchObject({ status, revision: 2, updatedAt: 200 });
    expect(await store.getActiveForSession('task')).toMatchObject({ id: 'run-new' });
  });

  it('enforces one active run per session even for SQLite writes outside the store', async () => {
    await store.createRun(input('run-active'));
    await store.createRun({ ...input('run-terminal'), status: 'completed' });
    const duplicate = rawDb.prepare(`
      INSERT INTO meka_submit_runs (id, session_id, status, payload_json, created_at, updated_at)
      VALUES ('run-direct', 'task', 'waiting_dependency', '{}', 1, 3)
    `);
    expect(() => duplicate.run()).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }));
    expect(() => rawDb.exec("UPDATE meka_submit_runs SET status = 'ready' WHERE id = 'run-terminal'"))
      .toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }));
  });

  it('rejects a stale CAS without changing the persisted winner', async () => {
    await store.createRun(input('run-race'));
    const attempts = await Promise.all([1, 2].map(value => store.updateRunCas('run-race', 1, {
      payload: { value }, updatedAt: 200,
    })));
    const winner = attempts.find(result => result.ok);
    expect(winner?.run?.revision).toBe(2);
    expect(attempts.filter(result => !result.ok)).toEqual([{ ok: false, conflict: true }]);
    expect(await store.getById('run-race')).toEqual(winner?.run);
  });

  it('rejects creating a run whose embedded status conflicts with its column', async () => {
    await expect(store.createRun({ ...input('run-mismatch'), status: 'ready', payload: { status: 'executing' } }))
      .rejects.toThrow('payload status');
    expect(await store.getById('run-mismatch')).toBeNull();
  });

  it.each(['completed', 'cancelled'] as const)('keeps a %s run immutable even for payload-only edits', async status => {
    const payload = { status, targets: [] };
    await store.createRun({ ...input('run-terminal'), status, payload });
    const before = await store.getById('run-terminal');

    await expect(store.updateRunCas('run-terminal', 1, { updatedAt: 2, payload: { status: 'executing', targets: [] } }))
      .resolves.toEqual({ ok: false, reason: 'terminal_immutable' });
    await expect(store.updateRunCas('run-terminal', 1, { updatedAt: 3, status }))
      .resolves.toEqual({ ok: false, reason: 'terminal_immutable' });
    expect(await store.getById('run-terminal')).toEqual(before);
  });

  it('keeps the embedded status consistent with the effective CAS status', async () => {
    await store.createRun({ ...input('run-active'), payload: { status: 'collecting' } });
    await expect(store.updateRunCas('run-active', 1, { updatedAt: 200, payload: { status: 'executing' } }))
      .resolves.toEqual({ ok: false, reason: 'payload_status_mismatch' });
    await expect(store.updateRunCas('run-active', 1, {
      updatedAt: 200, status: 'ready', payload: { status: 'collecting' },
    })).resolves.toEqual({ ok: false, reason: 'payload_status_mismatch' });
    expect(await store.getById('run-active')).toMatchObject({ status: 'collecting', revision: 1, payload: { status: 'collecting' } });

    await expect(store.updateRunCas('run-active', 1, { updatedAt: 200, status: 'ready' })).resolves.toMatchObject({
      ok: true, run: { status: 'ready', revision: 2, payload: { status: 'ready' } },
    });
  });

  it('adds the status and revision metadata to a status-only update of a legacy object', async () => {
    await store.createRun(input('run-legacy'));
    rawDb.exec(`UPDATE meka_submit_runs SET payload_json = '{"draft":"legacy"}' WHERE id = 'run-legacy'`);
    await expect(store.updateRunCas('run-legacy', 1, { status: 'ready', updatedAt: 200 })).resolves.toMatchObject({
      ok: true, run: { status: 'ready', revision: 2, updatedAt: 200,
        payload: { draft: 'legacy', status: 'ready', revision: 2, updatedAt: 200 } },
    });
    expect(await store.getById('run-legacy')).toMatchObject({
      status: 'ready', revision: 2, updatedAt: 200,
      payload: { draft: 'legacy', status: 'ready', revision: 2, updatedAt: 200 },
    });
  });

  it('leaves malformed JSON and its state intact when CAS requests a status change', async () => {
    await store.createRun(input('run-damaged'));
    rawDb.exec("UPDATE meka_submit_runs SET payload_json = '{' WHERE id = 'run-damaged'");
    await expect(store.updateRunCas('run-damaged', 1, { status: 'ready', updatedAt: 200 }))
      .resolves.toEqual({ ok: false, reason: 'corrupt_payload' });
    expect(rawDb.prepare('SELECT status, revision, updated_at, payload_json FROM meka_submit_runs WHERE id = ?')
      .get('run-damaged')).toEqual({ status: 'collecting', revision: 1, updated_at: 100, payload_json: '{' });
  });

  it('recovers executing runs to outcome unknown across a reopened SQLite database', async () => {
    const completedTarget = { targetKey: 'finished', status: 'completed', reviewId: 17 };
    const targets = [completedTarget, { targetKey: 'in-progress', status: 'executing' }];
    const receipt = { status: 'partial', targets: [completedTarget] };
    await store.createRun({
      ...input('run-interrupted'), status: 'executing',
      payload: { status: 'executing', failure: null, revision: 1, updatedAt: 100, targets, receipt },
    });
    await store.createRun({ ...input('run-damaged', 'other-task'), status: 'executing' });
    rawDb.exec("UPDATE meka_submit_runs SET payload_json = '{' WHERE id = 'run-damaged'");
    await store.createRun(input('run-draft', 'idle-task'));

    const reopened = new Database(rawDb.serialize());
    try {
      const restarted = createMekaSubmitStore({ db: drizzle(reopened, { schema }) });
      expect(await restarted.recoverInterruptedExecutions(200)).toEqual({ recoveredCount: 2, unrecoverableRunIds: [] });
      expect(await restarted.recoverInterruptedExecutions(300)).toEqual({ recoveredCount: 0, unrecoverableRunIds: [] });
      const recovery = {
        status: 'outcome_unknown', revision: 2, updatedAt: 200,
        failure: {
          code: 'EXECUTION_INTERRUPTED_UNKNOWN', outcomeKnown: false, recoverable: false,
          nextActions: ['verify_remote', 'cancel'],
        },
      };
      expect(await restarted.getById('run-interrupted')).toMatchObject({
        status: 'outcome_unknown', revision: 2, updatedAt: 200,
        payload: { ...recovery, targets, receipt },
      });
      expect(await restarted.getById('run-damaged')).toMatchObject({
        status: 'outcome_unknown', revision: 2, updatedAt: 200,
        payload: { ...recovery, targets: [], receipt: null },
      });
      expect(await restarted.updateRunCas('run-interrupted', 1, { status: 'completed', updatedAt: 400 }))
        .toEqual({ ok: false, conflict: true });
      expect(await restarted.getById('run-draft')).toMatchObject({ status: 'collecting', revision: 1 });
    } finally {
      reopened.close();
    }
  });

  it('preserves a completed review and receipt in a valid legacy payload one byte over 4 MiB', async () => {
    const artifact = { provider: 'p4', reviewId: 17, reviewUrl: 'https://swarm.example.test/reviews/17' };
    const target = { targetKey: 'landed', label: 'P4', kind: 'p4', status: 'completed', artifact, failure: null };
    const pending = { targetKey: 'pending', label: 'Git', kind: 'git', status: 'executing', failure: null };
    const receipt = { status: 'partial', targets: [target] };
    const files = Array.from({ length: 1982 }, (_, index) => ({ path: `file-${index}/`, selected: true }));
    const payload = { status: 'executing', failure: null, targets: [{ ...target, files }, pending], receipt };
    const limit = 4 * 1024 * 1024 + 1;
    const spareBytes = limit - Buffer.byteLength(JSON.stringify(payload), 'utf8');
    const padding = 'x'.repeat(Math.floor(spareBytes / files.length));
    for (const file of files) file.path += padding;
    files[0].path += 'x'.repeat(spareBytes % files.length);
    const json = JSON.stringify(payload);
    expect(Buffer.byteLength(json, 'utf8')).toBe(limit);
    // A row written before ordinary writes began reserving recovery space.
    await store.createRun({ ...input('run-large'), status: 'executing' });
    rawDb.prepare('UPDATE meka_submit_runs SET payload_json = ? WHERE id = ?').run(json, 'run-large');

    expect(await store.recoverInterruptedExecutions(200)).toEqual({ recoveredCount: 1, unrecoverableRunIds: [] });
    const recovered = await store.getById('run-large');
    expect(recovered).toMatchObject({
      status: 'outcome_unknown',
      payload: { status: 'outcome_unknown', failure: { outcomeKnown: false } },
    });
    expect(recovered?.payload.targets).toEqual([target, pending]);
    expect(recovered?.payload.receipt).toEqual(receipt);
  });

  it('recovers a healthy session and reports a second session whose evidence cannot fit', async () => {
    const payload = { status: 'executing', receipt: { artifact: '' } };
    payload.receipt.artifact = 'x'.repeat(4 * 1024 * 1024 + 1 - Buffer.byteLength(JSON.stringify(payload), 'utf8'));
    const json = JSON.stringify(payload);
    await store.createRun({ ...input('run-healthy', 'other-task'), status: 'executing', payload: { status: 'executing' } });
    await store.createRun({ ...input('run-oversized-evidence'), status: 'executing' });
    rawDb.prepare('UPDATE meka_submit_runs SET payload_json = ? WHERE id = ?').run(json, 'run-oversized-evidence');

    expect(await store.recoverInterruptedExecutions(200)).toEqual({ recoveredCount: 1, unrecoverableRunIds: ['run-oversized-evidence'] });
    expect(await store.getById('run-healthy')).toMatchObject({ status: 'outcome_unknown', revision: 2,
      payload: { status: 'outcome_unknown', revision: 2, updatedAt: 200 } });
    const row = rawDb.prepare('SELECT status, revision, updated_at, payload_json FROM meka_submit_runs WHERE id = ?')
      .get('run-oversized-evidence') as {
      status: string;
      revision: number;
      updated_at: number;
      payload_json: string;
    };
    expect(row.status).toBe('executing');
    expect(row.revision).toBe(1);
    expect(row.updated_at).toBe(100);
    expect(row.payload_json === json).toBe(true);
  });

  it('returns completed and partial-cancellation receipts in completion order', async () => {
    await store.createRun({
      ...input('run-partial'), status: 'cancelled', completedAt: 300, updatedAt: 300,
      payload: { receipt: { status: 'partial', targets: [{ targetKey: 'landed', status: 'completed', reviewId: 17 }] } },
    });
    await store.createRun({ ...input('run-completed'), status: 'completed', completedAt: 200, updatedAt: 400 });
    await store.createRun({ ...input('run-cancelled'), status: 'cancelled', completedAt: 500 });
    await store.createRun({ ...input('run-other', 'other-task'), status: 'completed', completedAt: 600 });
    const ids = async (limit?: number) => (await store.listReceiptsForSession('task', limit)).map(row => row.id);
    expect(await ids()).toEqual(['run-partial', 'run-completed']);
    expect(await ids(1)).toEqual(['run-partial']);
  });

  it.each([
    { label: 'empty', targets: [] },
    { label: 'failed', targets: [{ targetKey: 'failed', status: 'failed' }] },
    { label: 'malformed', targets: ['completed', { status: 'completed' }] },
  ])('excludes a cancelled receipt with $label targets', async ({ targets }) => {
    await store.createRun({
      ...input('run-empty-receipt'), status: 'cancelled', completedAt: 300,
      payload: { receipt: { status: 'partial', targets } },
    });
    expect(await store.listReceiptsForSession('task')).toEqual([]);
  });

  it('applies the receipt limit after excluding a newer damaged completed run', async () => {
    await store.createRun({ ...input('run-old'), status: 'completed', completedAt: 200 });
    await store.createRun({ ...input('run-new'), status: 'completed', completedAt: 300 });
    rawDb.exec("UPDATE meka_submit_runs SET payload_json = '{' WHERE id = 'run-new'");
    expect(await store.listReceiptsForSession('task', 1)).toMatchObject([{ id: 'run-old' }]);
  });

  it('applies the receipt limit after excluding a newer cancellation with a blank target key', async () => {
    await store.createRun({ ...input('run-old'), status: 'completed', completedAt: 200 });
    await store.createRun({
      ...input('run-new'), status: 'cancelled', completedAt: 300,
      payload: { receipt: { status: 'partial', targets: [{ status: 'completed', targetKey: '\t\n' }] } },
    });
    expect(await store.listReceiptsForSession('task', 1)).toMatchObject([{ id: 'run-old' }]);
  });

  it('measures create and replacement CAS by UTF-8 bytes after synchronizing the payload state', async () => {
    const budget = 4 * 1024 * 1024 - 64 * 1024;
    const bytes = budget - Buffer.byteLength(JSON.stringify({ draft: '', status: 'collecting', revision: 1, updatedAt: 100 }));
    const draft = '提'.repeat(Math.floor(bytes / 3)) + 'x'.repeat(bytes % 3);
    const oversized = { draft: draft + 'x' };
    await expect(store.createRun({ ...input('run-oversized'), payload: oversized }).then(() => 'created'))
      .rejects.toThrow('exceeds 4 MiB');
    expect(await store.getById('run-oversized')).toBeNull();

    await expect(store.createRun({ ...input('run-draft'), payload: { draft } })).resolves.toMatchObject({
      ok: true, run: { payload: { status: 'collecting', revision: 1, updatedAt: 100 } },
    });
    const persistedBytes = rawDb.prepare('SELECT length(CAST(payload_json AS BLOB)) AS bytes FROM meka_submit_runs WHERE id = ?');
    expect(persistedBytes.get('run-draft')).toEqual({ bytes: budget });
    await expect(store.updateRunCas('run-draft', 1, { payload: oversized, updatedAt: 200 })).rejects.toThrow('exceeds 4 MiB');
    const ready = await store.updateRunCas('run-draft', 1, { status: 'ready', updatedAt: 200 });
    expect(ready).toMatchObject({ ok: true, run: { revision: 2, payload: { status: 'ready', revision: 2, updatedAt: 200 } } });
    expect(ready.ok && ready.run.payload.draft === draft).toBe(true);
  });

  it.each([
    { recoveredBytes: 4_192_586, cancelAt: 300, compact: false },
    { recoveredBytes: 4_194_304, cancelAt: Number.MAX_SAFE_INTEGER, compact: true },
  ])('cancels a recovered $recoveredBytes-byte run and preserves its P4 receipt (compact=$compact)', async ({
    recoveredBytes, cancelAt, compact,
  }) => {
    const artifact = { provider: 'p4', reviewId: 17, reviewUrl: 'https://swarm.example.test/reviews/17' };
    const target = { targetKey: 'landed', label: 'P4', kind: 'p4', status: 'completed', artifact, failure: null };
    const receipt = { status: 'partial', targets: [target] };
    const payload = { status: 'executing', targets: [{ ...target, files: [{ path: '' }] }], receipt };
    await store.createRun({ ...input('run-baseline', 'idle-task'), status: 'executing', payload });
    await store.recoverInterruptedExecutions(200);
    const readSize = rawDb.prepare('SELECT length(CAST(payload_json AS BLOB)) AS bytes FROM meka_submit_runs WHERE id = ?');
    const { bytes } = readSize.get('run-baseline') as { bytes: number };

    await store.createRun({ ...input('run-interrupted'), status: 'executing', payload });
    payload.targets[0].files[0].path = 'x'.repeat(recoveredBytes - bytes);
    rawDb.prepare('UPDATE meka_submit_runs SET payload_json = ? WHERE id = ?')
      .run(JSON.stringify(payload), 'run-interrupted');
    expect(await store.recoverInterruptedExecutions(200)).toEqual({ recoveredCount: 1, unrecoverableRunIds: [] });
    expect(readSize.get('run-interrupted')).toEqual({ bytes: recoveredBytes });

    await expect(store.updateRunCas('run-interrupted', 2, { status: 'cancelled', updatedAt: cancelAt, completedAt: cancelAt }))
      .resolves.toMatchObject({ ok: true, run: { status: 'cancelled', revision: 3,
        payload: { status: 'cancelled', revision: 3, updatedAt: cancelAt, targets: [target], receipt } } });
    const [history] = await store.listReceiptsForSession('task');
    expect(history?.payload.receipt).toEqual(receipt);
    expect(Object.hasOwn(history.payload, 'failure')).toBe(!compact);
    expect((readSize.get('run-interrupted') as { bytes: number }).bytes).toBeLessThanOrEqual(4_194_304);
    expect(await store.createRun(input('run-next'))).toMatchObject({ ok: true, run: { id: 'run-next' } });
  });

  // Migration tier. Terminal cancellation can drop failure details, but an active
  // run still needs its recovery actions. A revision growing by one digit is
  // enough to force a metadata-only update of an exactly 4 MiB row to compact.
  it.each(['draft', 'receipt'] as const)('keeps the complete recovery failure when active CAS overflows in the $0', async padding => {
    const artifact = { provider: 'p4', reviewId: 17, reviewUrl: 'https://swarm.example.test/reviews/17' };
    const target = { targetKey: 'landed', label: 'P4', kind: 'p4', status: 'completed', artifact, failure: null };
    const receipt = { status: 'partial', targets: [target], detail: '' };
    const files = [{ path: '' }];
    const targets = padding === 'draft' ? [{ ...target, files }] : [target];
    const payload = { status: 'executing', revision: 8, updatedAt: 100, targets, receipt };
    const seed = async (id: string, sessionId: string) => {
      await store.createRun({ ...input(id, sessionId), status: 'executing' });
      rawDb.prepare('UPDATE meka_submit_runs SET revision = 8, payload_json = ? WHERE id = ?')
        .run(JSON.stringify(payload), id);
      expect(await store.recoverInterruptedExecutions(200)).toEqual({ recoveredCount: 1, unrecoverableRunIds: [] });
    };
    const read = rawDb.prepare('SELECT payload_json AS json, length(CAST(payload_json AS BLOB)) AS bytes FROM meka_submit_runs WHERE id = ?');
    const limit = 4_194_304;
    await seed('run-baseline', 'idle-task');
    const { bytes } = read.get('run-baseline') as { bytes: number };
    const extra = 'x'.repeat(limit - bytes);
    if (padding === 'draft') files[0].path = extra;
    else receipt.detail = extra;

    await seed('run-interrupted', 'task');
    const before = read.get('run-interrupted') as { bytes: number; json: string };
    expect(before.bytes).toBe(limit);
    const recovered = await store.getActiveForSession('task');
    expect(recovered).toMatchObject({
      status: 'outcome_unknown', revision: 9,
      payload: { failure: { code: 'EXECUTION_INTERRUPTED_UNKNOWN', nextActions: ['verify_remote', 'cancel'] } },
    });
    const failure = recovered?.payload.failure;

    const updated = await store.updateRunCas('run-interrupted', 9, { updatedAt: 300 });
    if (padding === 'receipt') {
      expect(updated.ok).toBe(false);
      expect(updated).toEqual({ ok: false, reason: 'payload_too_large' });
      const after = read.get('run-interrupted') as typeof before;
      expect(after.json === before.json).toBe(true);
      expect(await store.getActiveForSession('task')).toMatchObject({ revision: 9, updatedAt: 200 });
      return;
    }

    expect(updated).toMatchObject({ ok: true, run: { status: 'outcome_unknown', revision: 10, updatedAt: 300 } });
    const persisted = await store.getActiveForSession('task');
    expect(persisted?.payload.failure).toEqual(failure);
    expect(persisted?.payload).toEqual({
      status: 'outcome_unknown', revision: 10, updatedAt: 300, targets: [target], receipt, failure,
    });
  });

  it('handles damaged JSON without replacing a persisted active run', async () => {
    await store.createRun(input('run-damaged'));
    await store.createRun({ ...input('run-history'), status: 'cancelled', completedAt: 200 });
    rawDb.exec("UPDATE meka_submit_runs SET payload_json = '{'");
    expect(await store.getById('run-damaged')).toBeNull();
    expect(await store.getActiveForSession('task')).toBeNull();
    expect(await store.listReceiptsForSession('task')).toEqual([]);
    expect(await store.createRun(input('run-replacement'))).toEqual({ ok: false, code: 'ACTIVE_RUN_EXISTS' });
  });
});
