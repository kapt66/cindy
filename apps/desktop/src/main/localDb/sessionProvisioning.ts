import type { EngineKind, WorkspaceKind } from '@cindy/maker-core';

import { makerToDbEngineKind } from '../../shared/agentKindConversion.js';
import { getDbClient } from './client/current.js';
import { sessionCreateToRow } from './mapper.js';
import { sessions } from './schema.js';

export interface ProvisionedSessionInsert {
  id: string;
  agentKind: EngineKind;
  workspaceKind: WorkspaceKind;
  workingDir?: string | null;
  projectDir?: string | null;
  title?: string;
  model: string;
  providerId?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  fastMode?: boolean | 'ultrafast' | null;
  planModeEnabled?: boolean;
  parentSessionId?: string | null;
  remoteHostId?: string | null;
  agentDeviceId?: string | null;
  mekaProjectId?: string | null;
  mekaRoleId?: string | null;
  source?: 'desktop' | 'review';
  extraDirs?: string[];
  writableDirs?: string[];
}

export async function insertProvisionedSessionRow(
  input: ProvisionedSessionInsert,
): Promise<boolean> {
  const mapped = sessionCreateToRow(
    input.id,
    {
      title: input.title,
      workingDir: input.workingDir ?? undefined,
      projectDir: input.projectDir ?? null,
      workspaceKind: input.workspaceKind,
      model: input.model,
      providerId: input.providerId ?? null,
      effort: input.effort ?? undefined,
      permissionMode: input.permissionMode ?? undefined,
      fastMode: input.fastMode ?? undefined,
      planModeEnabled: input.planModeEnabled ?? false,
      agentKind: makerToDbEngineKind(input.agentKind),
      parentSessionId: input.parentSessionId ?? null,
      remoteHostId: input.remoteHostId ?? null,
      agentDeviceId: input.agentDeviceId ?? null,
      mekaProjectId: input.mekaProjectId ?? null,
      mekaRoleId: input.mekaRoleId ?? null,
      extraDirs: input.extraDirs,
      writableDirs: input.writableDirs,
    },
    Date.now(),
  );
  const inserted = await getDbClient()
    .drizzle.insert(sessions)
    .values({
      ...mapped,
      source: input.source ?? 'desktop',
      workspaceKind: input.mekaProjectId && input.mekaRoleId ? 'project' : mapped.workspaceKind,
    })
    .onConflictDoNothing({ target: sessions.id })
    .returning({ id: sessions.id });
  return inserted.length > 0;
}
