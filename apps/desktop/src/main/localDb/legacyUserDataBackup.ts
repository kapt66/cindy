import Database from 'better-sqlite3';

import {
  createBetterSqliteDatabase,
  resolveBetterSqliteNativeBinding,
  restrictDbFilePermissions,
} from './betterSqliteFactory.js';

/**
 * 从只读旧库生成完整 SQLite 副本：online backup 会把 WAL 中已提交事务合入目标，
 * 随后 quick_check + 核心表检查阻止损坏或非 Cindy/XDMaker 主库落位。
 */
export async function copyDatabaseVerified(sourcePath: string, targetPath: string): Promise<void> {
  // 旧目录契约是内容与元数据都只读。createBetterSqliteDatabase 会在非 Windows
  // 平台 chmod 0600，因此源库必须直接用同一 native binding 打开；目标副本仍走
  // factory，继续获得权限收紧。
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
