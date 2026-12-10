import Database from 'better-sqlite3';

import {
  createBetterSqliteDatabase,
  resolveBetterSqliteNativeBinding,
  restrictDbFilePermissions,
} from './betterSqliteFactory.js';

export async function copyDatabaseVerified(sourcePath: string, targetPath: string): Promise<void> {
  const nativeBinding = resolveBetterSqliteNativeBinding();
  const source = new Database(sourcePath, {
    readonly: true,
    fileMustExist: true,
    ...(nativeBinding ? { nativeBinding } : {}),
  });
  try {
    await source.backup(targetPath);
  } finally {
    source.close();
  }

  const probe = createBetterSqliteDatabase(targetPath, { readonly: true, fileMustExist: true });
  try {
    const verdict = (probe.pragma('quick_check') as Array<{ quick_check?: string }>)[0]
      ?.quick_check;
    if (verdict !== 'ok') {
      throw new Error(`migrated database quick_check = ${verdict ?? 'unknown'}`);
    }
    const coreTables = probe
      .prepare(
        `SELECT name
           FROM sqlite_master
          WHERE type = 'table'
            AND name IN ('sessions', 'messages', 'migration_meta')`,
      )
      .all() as Array<{ name: string }>;
    if (new Set(coreTables.map((row) => row.name)).size !== 3) {
      throw new Error('migrated database is missing required application tables');
    }
  } finally {
    probe.close();
  }
  restrictDbFilePermissions(targetPath);
}
