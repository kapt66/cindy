import { and, eq, isNull } from 'drizzle-orm';

import { getCurrentDbClientSnapshot, getDbClient } from '../localDb/client/current.js';
import { sessions } from '../localDb/schema.js';
import { resolveSessionWorkspaceBinding } from '../localDb/workspaceBindingResolver.js';
import type { PersistedMekaSessionBinding } from './mekaInjectionTypes.js';

export async function readPersistedMekaSessionBinding(
  sessionId: string,
): Promise<PersistedMekaSessionBinding | null> {
  const [row] = await getDbClient()
    .drizzle.select({
      workspaceKind: sessions.workspaceKind,
      mekaProjectId: sessions.mekaProjectId,
      mekaRoleId: sessions.mekaRoleId,
      mekaRole: sessions.mekaRole,
      sdkSessionId: sessions.sdkSessionId,
      orcaRole: sessions.orcaRole,
      parentSessionId: sessions.parentSessionId,
      remoteHostId: sessions.remoteHostId,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return row ?? null;
}

export async function ensurePersistedMekaSessionBinding(
  sessionId: string,
): Promise<PersistedMekaSessionBinding | null> {
  const owner = getCurrentDbClientSnapshot();
  const db = getDbClient().drizzle;
  const [row] = await db
    .select({
      workspaceKind: sessions.workspaceKind,
      workingDir: sessions.workingDir,
      projectDir: sessions.projectDir,
      remoteHostId: sessions.remoteHostId,
      mekaProjectId: sessions.mekaProjectId,
      mekaRoleId: sessions.mekaRoleId,
      mekaRole: sessions.mekaRole,
      sdkSessionId: sessions.sdkSessionId,
      orcaRole: sessions.orcaRole,
      parentSessionId: sessions.parentSessionId,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!row) return null;
  const launchState = {
    sdkSessionId: row.sdkSessionId,
    orcaRole: row.orcaRole,
    parentSessionId: row.parentSessionId,
    remoteHostId: row.remoteHostId,
  };
  if (row.mekaProjectId && row.mekaRoleId) {
    return {
      workspaceKind: row.workspaceKind,
      mekaProjectId: row.mekaProjectId,
      mekaRoleId: row.mekaRoleId,
      mekaRole: row.mekaRole,
      ...launchState,
    };
  }
  if (row.mekaProjectId || row.mekaRoleId || row.remoteHostId) {
    return {
      workspaceKind: row.workspaceKind,
      mekaProjectId: row.mekaProjectId,
      mekaRoleId: row.mekaRoleId,
      mekaRole: row.mekaRole,
      ...launchState,
    };
  }
  const resolution = await resolveSessionWorkspaceBinding({
    workingDir: row.workingDir,
    projectDir: row.projectDir,
    remoteHostId: null,
    agentDeviceId: null,
  });
  if (!resolution) {
    return {
      workspaceKind: row.workspaceKind,
      mekaProjectId: null,
      mekaRoleId: null,
      mekaRole: row.mekaRole,
      ...launchState,
    };
  }
  if (owner && getCurrentDbClientSnapshot() !== owner) {
    throw new Error('账号已变化，无法升级 Meka 会话身份');
  }
  const updated = await db
    .update(sessions)
    .set({
      workspaceKind: 'project',
      projectDir: resolution.workspacePath,
      mekaProjectId: resolution.projectId,
      mekaRoleId: resolution.roleId,
      updatedAt: Date.now(),
    })
    .where(and(
      eq(sessions.id, sessionId),
      isNull(sessions.mekaProjectId),
      isNull(sessions.mekaRoleId),
    ))
    .returning({ mekaProjectId: sessions.mekaProjectId, mekaRoleId: sessions.mekaRoleId });
  if (updated[0]?.mekaProjectId && updated[0].mekaRoleId) {
    return {
      workspaceKind: 'project',
      mekaProjectId: updated[0].mekaProjectId,
      mekaRoleId: updated[0].mekaRoleId,
      mekaRole: row.mekaRole,
      ...launchState,
    };
  }
  const after = await readPersistedMekaSessionBinding(sessionId);
  return after ?? null;
}
