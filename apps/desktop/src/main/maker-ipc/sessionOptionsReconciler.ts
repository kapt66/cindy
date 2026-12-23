import { eq } from 'drizzle-orm';
import { permissionModeOrAsk } from '@cindy/maker-shared/permission-mode';
import { dbToMakerEngineKind } from '../../shared/agentKindConversion.js';
import { hasMekaAssistantBinding } from '../../shared/mekaAssistantSession.js';
import { getDbClient } from '../localDb/client/current.js';
import { sessions } from '../localDb/schema.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { directoryGrantsForRuntime, isLibraryExtraDirSlot } from './extraDirsValidator.js';
import { reconcileCreateOptsFromPersistedSession } from './sessionCreateReconciliation.js';
import type { MakerSessionCreateOpts as CreateOpts } from './sessionRequest.js';
import type { createLogger } from '../logger.js';

export type SessionExecutionRow = Partial<Pick<typeof sessions.$inferSelect,
  'agentKind' | 'model' | 'sdkSessionId' | 'providerId' | 'effort' | 'fastMode' |
  'permissionMode' | 'planModeEnabled' | 'agentDeviceId' | 'remoteHostId' |
  'workingDir' | 'workspaceKind' | 'mekaProjectId' | 'mekaRoleId' | 'mekaRole'>> & Pick<typeof sessions.$inferSelect, 'model'>;

export interface SessionOptionsReconcileOptions {
  requirePersistedSession?: boolean;
  failClosedOnReadError?: boolean;
}

async function readSession(sessionId: string): Promise<SessionExecutionRow | undefined> {
  const db = getDbClient().drizzle;
  const [row] = await db
    .select({
      agentKind: sessions.agentKind,
      model: sessions.model,
      sdkSessionId: sessions.sdkSessionId,
      providerId: sessions.providerId,
      effort: sessions.effort,
      fastMode: sessions.fastMode,
      permissionMode: sessions.permissionMode,
      planModeEnabled: sessions.planModeEnabled,
      agentDeviceId: sessions.agentDeviceId,
      remoteHostId: sessions.remoteHostId,
      workingDir: sessions.workingDir,
      workspaceKind: sessions.workspaceKind,
      mekaProjectId: sessions.mekaProjectId,
      mekaRoleId: sessions.mekaRoleId,
      mekaRole: sessions.mekaRole,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return row;
}

export function createSessionOptionsReconciler(deps: {
  log: Pick<ReturnType<typeof createLogger>, 'warn'>;
  readSession?: (sessionId: string) => Promise<SessionExecutionRow | null | undefined>;
  readExtraDirs?: (sessionId: string) => Promise<string[]>;
}) {
  const { log } = deps;
  const loadSession = deps.readSession ?? readSession;
  return async function reconcileCreateOptsAgainstDb(
    sessionId: string,
    co: CreateOpts,
    options: SessionOptionsReconcileOptions = {},
  ): Promise<void> {
    if (
      Array.isArray(co.extraDirs) &&
      co.extraDirs.some((dir) => typeof dir === 'string' && isLibraryExtraDirSlot(dir.trim()))
    ) {
      throwIpcError('INVALID_PARAMS', 'extraDirs must not contain Host-owned library slots');
    }
    await reconcileCreateOptsFromPersistedSession<SessionExecutionRow>({
      sessionId,
      requirePersistedSession: options.requirePersistedSession,
      failClosedOnReadError: options.failClosedOnReadError ?? true,
      readRow: () => loadSession(sessionId),
      applyRow: async (row) => {
        if (row.remoteHostId && co.remoteHostId !== row.remoteHostId) {
          log.warn('lazy-create: createOpts remoteHostId drifted from DB; reconciling', {
            sessionId,
            staleRemoteHostId: co.remoteHostId,
            dbRemoteHostId: row.remoteHostId,
          });
          co.remoteHostId = row.remoteHostId;
        }
        if (!co.remoteHostId && !row.remoteHostId) {
          co.agentDeviceId = row.agentDeviceId ?? undefined;
        }
        const dbMakerKind = dbToMakerEngineKind(row.agentKind);
        if (co.agentKind !== dbMakerKind) {
          log.warn('lazy-create: createOpts agentKind drifted from DB (agent switch); reconciling', {
            sessionId,
            staleAgentKind: co.agentKind,
            dbAgentKind: dbMakerKind,
          });
          co.agentKind = dbMakerKind;
        }
        co.model = row.model ?? undefined;
        co.resumeSessionId = row.sdkSessionId ?? undefined;
        if (!row.sdkSessionId && co.vendorOptions) {
          const freshVendorOptions = { ...co.vendorOptions };
          for (const key of ['resumeSessionAt', 'forkSession', 'threadId', 'tailTurnsToDrop']) {
            delete freshVendorOptions[key];
          }
          co.vendorOptions =
            Object.keys(freshVendorOptions).length > 0 ? freshVendorOptions : undefined;
        }
        co.providerId = row.providerId;
        co.effort = (row.effort ?? undefined) as CreateOpts['effort'];
        co.fastMode = (row.fastMode ?? false);
        co.permissionMode = permissionModeOrAsk(row.permissionMode);
        co.planMode = row.planModeEnabled === true;
        const hasMekaBinding = hasMekaAssistantBinding(row);
        if (hasMekaBinding || row.workspaceKind === 'meka') {
          if (!row.workingDir || !row.mekaProjectId || !row.mekaRoleId) {
            throw new Error(`Meka session ${sessionId} is missing its persisted project binding`);
          }
          co.workingDir = row.workingDir;
          co.workspaceKind = row.workspaceKind ?? 'project';
          co.mekaProjectId = row.mekaProjectId;
          co.mekaRoleId = row.mekaRoleId;
          co.mekaRole = (row.mekaRole ?? null) as CreateOpts['mekaRole'];
          if (deps.readExtraDirs) {
            Object.assign(co, directoryGrantsForRuntime(await deps.readExtraDirs(sessionId)));
          }
        }
      },
      onRequiredFailure: (error) => {
        log.warn('lazy-create: DB reconciliation failed; refusing stale native bootstrap', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    });
  };
}
