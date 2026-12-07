import Database from 'better-sqlite3';
import { eq, getTableColumns, getTableName } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { DbClient } from '../client/DbClient.js';
import { clearCurrentDbClient, setCurrentDbClient } from '../client/current.js';
import { sessions } from '../schema.js';
import { insertProvisionedSessionRow } from '../sessionProvisioning.js';

describe('insertProvisionedSessionRow', () => {
  let sqlite: Database.Database;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.exec(
      `CREATE TABLE "${getTableName(sessions)}" (${Object.values(getTableColumns(sessions))
        .map((column) => `"${column.name}" ${column.getSQLType()}${column.primary ? ' PRIMARY KEY' : ''}`)
        .join(',')})`,
    );
    const drizzleDb = drizzle(sqlite) as unknown as DbClient['drizzle'];
    setCurrentDbClient({ drizzle: drizzleDb } as unknown as DbClient, 'owner-test');
  });

  afterEach(() => {
    clearCurrentDbClient();
    sqlite.close();
  });

  it('persists providerId alongside acp engine kind and Meka binding so startup plugin ownership checks match', async () => {
    const providerId = 'acp-plugin:_root__cindy-antigravity-acp:agy';
    const agentDeviceId = 'share:antigravity-share-1';
    const inserted = await insertProvisionedSessionRow({
      id: 'worker-acp-saga2',
      agentKind: 'acp',
      workspaceKind: 'project',
      workingDir: 'C:\\P4\\saga2\\saga2_project',
      title: 'Worker · reviewer',
      model: 'gemini-4-neon',
      providerId,
      effort: 'high',
      permissionMode: 'bypassPermissions',
      fastMode: false,
      agentDeviceId,
      mekaProjectId: 'saga2',
      mekaRoleId: 'saga2-default-role',
    });

    expect(inserted).toBe(true);
    const drizzleDb = drizzle(sqlite);
    const [row] = await drizzleDb
      .select()
      .from(sessions)
      .where(eq(sessions.id, 'worker-acp-saga2'))
      .limit(1);

    expect(row).toMatchObject({
      id: 'worker-acp-saga2',
      agentKind: 'acp',
      providerId,
      model: 'gemini-4-neon',
      agentDeviceId,
      mekaProjectId: 'saga2',
      mekaRoleId: 'saga2-default-role',
      workspaceKind: 'project',
    });
  });

  it('normalizes blank providerId to null and stays idempotent on duplicate session ids', async () => {
    const first = await insertProvisionedSessionRow({
      id: 'worker-default-provider',
      agentKind: 'codex',
      workspaceKind: 'project',
      workingDir: 'C:\\P4\\saga2\\saga2_project',
      model: 'gpt-6.2-sol',
      providerId: '   ',
      mekaProjectId: 'saga2',
      mekaRoleId: 'saga2-default-role',
    });
    const duplicate = await insertProvisionedSessionRow({
      id: 'worker-default-provider',
      agentKind: 'acp',
      workspaceKind: 'project',
      workingDir: 'C:\\P4\\saga2\\saga2_project',
      model: 'gemini-4-neon',
      providerId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
      mekaProjectId: 'saga2',
      mekaRoleId: 'saga2-default-role',
    });

    expect(first).toBe(true);
    expect(duplicate).toBe(false);
    const drizzleDb = drizzle(sqlite);
    const [row] = await drizzleDb
      .select()
      .from(sessions)
      .where(eq(sessions.id, 'worker-default-provider'))
      .limit(1);

    expect(row).toMatchObject({
      agentKind: 'codex',
      providerId: null,
    });
  });
});
