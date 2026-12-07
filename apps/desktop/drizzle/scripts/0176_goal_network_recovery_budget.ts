import type Database from 'better-sqlite3';

function tableExists(db: Database.Database, tableName: string): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName),
  );
}

function columnNames(db: Database.Database, tableName: string): Set<string> {
  return new Set(
    db
      .prepare(`PRAGMA table_info('${tableName}')`)
      .all()
      .map((row) => String((row as { name: unknown }).name)),
  );
}

function run(db: Database.Database): void {
  if (!tableExists(db, 'session_goals')) return;
  const columns = columnNames(db, 'session_goals');
  if (!columns.has('network_first_failed_at')) {
    db.exec('ALTER TABLE session_goals ADD COLUMN network_first_failed_at integer');
  }
  if (!columns.has('network_online_attempts')) {
    db.exec(
      'ALTER TABLE session_goals ADD COLUMN network_online_attempts integer DEFAULT 0 NOT NULL',
    );
  }
}

module.exports = { run };
