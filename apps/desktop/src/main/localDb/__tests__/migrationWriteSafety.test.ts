import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { runMigrations } from '../migrate';
import { readSchemaVersion, runMigrationReplay } from '../migrationRunner';
import { configureMigrationRuntime } from '../migrationRuntime';

const desktopDrizzle = fileURLToPath(new URL('../../../../drizzle/', import.meta.url));
const writerScript = fileURLToPath(new URL('./fixtures/migrationBusinessWriter.ts', import.meta.url));
const committed = [{ id: 'a', content: 'first' }, { id: 'b', content: 'second committed' }];
let root: string;
let file: string;
let migrations: string;
let db: Database.Database;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-migration-safety-'));
  migrations = path.join(root, 'drizzle');
  fs.mkdirSync(path.join(migrations, 'scripts'), { recursive: true });
  const name = '0180_schedule_group_delivery';
  for (const relative of [name + '.sql', path.join('scripts', name + '.ts')]) {
    fs.copyFileSync(path.join(desktopDrizzle, relative), path.join(migrations, relative));
  }
  configureMigrationRuntime({ drizzleDir: migrations, isPackaged: true });
  file = path.join(root, 'owner.db');
  db = new Database(file, { timeout: 50 });
  db.pragma('journal_mode=WAL');
  db.exec(`
    CREATE TABLE migration_meta(key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO migration_meta VALUES ('schema_version', '179');
    CREATE TABLE migration_history(seq INTEGER PRIMARY KEY, file_name TEXT, content_hash TEXT, applied_at INTEGER);
    CREATE TABLE schedules(id TEXT PRIMARY KEY);
    CREATE TABLE messages(id TEXT PRIMARY KEY, content TEXT);
    INSERT INTO messages VALUES ('a', 'first');
    CREATE TABLE payloads(value BLOB);
  `);
});

afterEach(() => {
  vi.restoreAllMocks();
  if (db.open) db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function messages(connection: Database.Database) {
  return connection.prepare('SELECT id, content FROM messages ORDER BY id').all();
}

function history(connection: Database.Database) {
  return connection.prepare('SELECT seq FROM migration_history ORDER BY seq').pluck().all();
}

function reopen() {
  if (db.open) db.close();
  db = new Database(file);
}

function writeAfterBackup(scenario: string) {
  const child = fork(writerScript, [file, scenario], { execArgv: ['--import', 'tsx'] });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  const ready = Promise.race([
    new Promise(resolve => child.once('message', resolve)),
    exited.then(code => { throw new Error('business writer exited before readiness: ' + code); }),
  ]);
  return { child, exited, ready };
}

it.each(['explicit', 'automatic', 'uncontended'])(
  'keeps an acknowledged message across migration and restart (%s checkpoint scenario)',
  async scenario => {
    fs.appendFileSync(path.join(migrations, '0180_schedule_group_delivery.sql'), '\nCREATE TABLE migration_backup_probe(id INTEGER); DROP TABLE migration_backup_probe;');
    let writer: ReturnType<typeof writeAfterBackup> | undefined;
    let snapshot: string | undefined;
    const backup = db.backup.bind(db);
    vi.spyOn(db, 'backup').mockImplementationOnce(async (destination, options) => {
      const result = await backup(destination, options);
      snapshot = destination;
      writer = writeAfterBackup(scenario);
      await writer.ready;
      expect(messages(db)).toEqual(committed);
      return result;
    });

    const copy = vi.spyOn(fs, 'copyFileSync');
    try {
      const attempt = runMigrations(db, file);
      if (scenario === 'uncontended') await attempt;
      else await expect(attempt).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
    } finally {
      if (writer?.child.connected) writer.child.disconnect();
      if (writer) expect(await writer.exited).toBe(0);
    }

    reopen();
    expect(messages(db)).toEqual(committed);
    expect(copy.mock.calls.filter(([, destination]) => destination === file)).toHaveLength(0);
    expect(readSchemaVersion(db)).toBe(scenario === 'uncontended' ? 180 : 179);
    expect(history(db)).toEqual(scenario === 'uncontended' ? [180] : []);
    if (!snapshot) throw new Error('missing online backup');
    expect(fs.existsSync(snapshot)).toBe(true);

    await runMigrations(db, file);
    reopen();
    expect(messages(db)).toEqual(committed);
    expect(readSchemaVersion(db)).toBe(180);
    expect(history(db)).toEqual([180]);
    expect(db.prepare("SELECT 1 FROM pragma_table_info('schedules') WHERE name='group_delivery'").get()).toBeDefined();
    const saved = new Database(snapshot, { readonly: true, fileMustExist: true });
    try {
      expect(messages(saved)).toEqual([committed[0]]);
      expect(readSchemaVersion(saved)).toBe(179);
    } finally {
      saved.close();
    }
    const idleBackup = vi.spyOn(db, 'backup');
    const idleTxn = vi.spyOn(db, 'transaction');
    await runMigrations(db, file);
    expect(idleBackup).not.toHaveBeenCalled();
    expect(idleTxn).not.toHaveBeenCalled();
  },
);

it('rolls back earlier steps and their history when the following migration fails', async () => {
  fs.writeFileSync(path.join(migrations, '0181_fixture.sql'), 'INSERT INTO absent_table VALUES (1)');
  await expect(runMigrations(db, file)).rejects.toMatchObject({ code: 'SQLITE_ERROR' });
  reopen();
  expect(readSchemaVersion(db)).toBe(179);
  expect(history(db)).toEqual([]);
  expect(db.prepare("SELECT 1 FROM pragma_table_info('schedules') WHERE name='group_delivery'").get()).toBeUndefined();
  expect(messages(db)).toEqual([committed[0]]);
});

it.each([
  { foreignKeys: 1, invalidTail: false },
  { foreignKeys: 0, invalidTail: false },
  { foreignKeys: 1, invalidTail: true },
])('preserves 0091 dependents and restores foreign_keys=$foreignKeys (invalid tail: $invalidTail)', async ({ foreignKeys, invalidTail }) => {
  db.pragma(foreignKeys ? 'foreign_keys = ON' : 'foreign_keys = OFF');
  db.exec(`
    UPDATE migration_meta SET value = '90' WHERE key = 'schema_version';
    CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, workspace_kind TEXT, meka_project_id TEXT);
    CREATE TABLE session_notes(id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE);
    CREATE TABLE task_tags(id TEXT, name TEXT, color TEXT, revision INTEGER, favorite_order INTEGER, sort_order INTEGER);
    INSERT INTO sessions(id) VALUES ('session');
    INSERT INTO session_notes VALUES ('note', 'session');
  `);
  fs.writeFileSync(path.join(migrations, '0091_meka_project_history_reference.sql'), `
    PRAGMA foreign_keys = OFF;
    CREATE TABLE new_sessions(id TEXT PRIMARY KEY, title TEXT, workspace_kind TEXT, meka_project_id TEXT, migration_marker TEXT);
    INSERT INTO new_sessions(id) SELECT id FROM sessions;
    DROP TABLE sessions;
    ALTER TABLE new_sessions RENAME TO sessions;
    PRAGMA foreign_keys = ON;
  `);

  if (invalidTail) {
    fs.writeFileSync(path.join(migrations, '0181_fixture.sql'), "INSERT INTO session_notes VALUES ('orphan', 'missing')");
    await expect(runMigrations(db, file)).rejects.toThrow('foreign key check failed before committing the migration batch');
  } else {
    await runMigrations(db, file);
  }

  expect(db.pragma('foreign_keys', { simple: true })).toBe(foreignKeys);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.prepare('SELECT id FROM sessions').all()).toEqual([{ id: 'session' }]);
  expect(db.prepare("SELECT count(*) FROM pragma_table_info('sessions') WHERE name='migration_marker'").pluck().get())
    .toBe(invalidTail ? 0 : 1);
  expect(db.prepare('SELECT * FROM session_notes').all()).toEqual([{ id: 'note', session_id: 'session' }]);
  expect(readSchemaVersion(db)).toBe(invalidTail ? 90 : 180);
  expect(history(db)).toEqual(invalidTail ? [] : [91, 180]);
});

it('abandons a stale plan and replans on startup after another connection migrated', async () => {
  const competing = new Database(file);
  try {
    await expect(runMigrations(db, file, () => {
      runMigrationReplay(competing, { drizzleDir: migrations });
    })).rejects.toThrow('schema version changed');
  } finally {
    competing.close();
  }
  reopen();
  const backup = vi.spyOn(db, 'backup');
  await runMigrations(db, file);
  expect(backup).not.toHaveBeenCalled();
  expect(history(db)).toEqual([180]);
  expect(readSchemaVersion(db)).toBe(180);
});

it('reports the original database error and rolls back when recording history fails', async () => {
  db.exec("CREATE TRIGGER deny_history BEFORE INSERT ON migration_history BEGIN SELECT RAISE(ABORT, 'write failed'); END");
  await expect(runMigrations(db, file)).rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT_TRIGGER' });
  reopen();
  expect(readSchemaVersion(db)).toBe(179);
  expect(history(db)).toEqual([]);
});

it('rejects an unreadable schema version before attempting a backup or migration', async () => {
  db.exec("ALTER TABLE migration_meta RENAME COLUMN value TO unusable");
  const backup = vi.spyOn(db, 'backup');
  await expect(runMigrations(db, file)).rejects.toMatchObject({ code: 'SQLITE_ERROR' });
  expect(backup).not.toHaveBeenCalled();
  expect(history(db)).toEqual([]);
});

it('keeps the backup failure code and diagnostic cause without running DDL', async () => {
  fs.appendFileSync(path.join(migrations, '0180_schedule_group_delivery.sql'), '\nCREATE TABLE migration_backup_probe(id INTEGER); DROP TABLE migration_backup_probe;');
  const failure = Object.assign(new Error('backup read failed'), { code: 'SQLITE_IOERR_READ' });
  vi.spyOn(db, 'backup').mockRejectedValueOnce(failure);
  await expect(runMigrations(db, file)).rejects.toMatchObject({ code: failure.code, cause: failure });
  reopen();
  expect(messages(db)).toEqual([committed[0]]);
  expect(readSchemaVersion(db)).toBe(179);
  expect(history(db)).toEqual([]);
});

it('rejects a changed pending list before executing any migration from it', async () => {
  await expect(runMigrations(db, file, () => {
    fs.renameSync(path.join(migrations, '0180_schedule_group_delivery.sql'), path.join(migrations, '0180_other.sql'));
  })).rejects.toThrow('pending migrations changed');
  expect(readSchemaVersion(db)).toBe(179);
  expect(history(db)).toEqual([]);
});

it('already holds the SQLite writer lock at the first query after backup', async () => {
  const other = new Database(file, { timeout: 0 });
  const attempt = other.prepare("INSERT INTO messages VALUES ('late', 'write during version check')");
  const prepare = db.prepare.bind(db);
  let contentionCode: unknown;
  try {
    await runMigrations(db, file, () => {
      vi.spyOn(db, 'prepare').mockImplementationOnce(sql => {
        try {
          attempt.run();
        } catch (error) {
          contentionCode = (error as NodeJS.ErrnoException).code;
        }
        return prepare(sql);
      });
    });
    expect(contentionCode).toBe('SQLITE_BUSY');
    expect(messages(db)).toEqual([committed[0]]);
    expect(history(db)).toEqual([180]);
  } finally {
    other.close();
  }
});
