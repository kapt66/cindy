import { randomUUID } from 'node:crypto';

import { activeStableOwnerScopeKey, onAppSessionInvalidated } from '../appSessionState.js';
import { getSessionRowSnapshot } from '../localDb/sessionDispatchSnapshot.js';
import { createLogger } from '../logger.js';
import {
  PSB_ADMIN_RECENT_WORKSPACE_FILE,
  disposePsbAdminRecentWorkspaceStore,
  getPsbAdminRecentWorkspaceStore,
} from './adminRecentRuntime.js';
import {
  createPsbWorkspaceAdminService,
  type PsbAdminLocalSessionHint,
  type PsbWorkspaceAdminService,
  type PsbWorkspaceAdminServiceDeps,
} from './adminService.js';
import { getPsbRemoteService } from './index.js';
import { broadcastPsbAdminContextChanged, broadcastPsbAdminStreamEvent } from './push.js';

export { PSB_ADMIN_RECENT_WORKSPACE_FILE };

const log = createLogger('psb-remote-admin');

async function readLocalSessionRemoteHostId(localSessionId: string): Promise<string | null> {
  const row = await getSessionRowSnapshot(localSessionId);
  const value = row?.remoteHostId;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

async function readLocalSessionHint(
  localSessionId: string,
): Promise<PsbAdminLocalSessionHint | null> {
  const row = await getSessionRowSnapshot(localSessionId);
  if (!row) return null;
  const remoteHostId =
    typeof row.remoteHostId === 'string' && row.remoteHostId.trim()
      ? row.remoteHostId.trim()
      : null;
  const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : null;
  const workingDir =
    typeof row.workingDir === 'string' && row.workingDir.trim() ? row.workingDir.trim() : null;
  if (!remoteHostId && !title && !workingDir) return null;
  return { remoteHostId, title, workingDir };
}

function createDefaultDeps(): PsbWorkspaceAdminServiceDeps {
  return {
    resolveRemote: () => getPsbRemoteService(),
    readLocalSessionRemoteHostId,
    readLocalSessionHint,
    store: getPsbAdminRecentWorkspaceStore(),
    emitContextChanged: broadcastPsbAdminContextChanged,
    emitStreamEvent: broadcastPsbAdminStreamEvent,
    log,
    createRequestId: () => randomUUID(),
    now: () => Date.now(),
  };
}

let adminSingleton: PsbWorkspaceAdminService | null = null;
let adminScopeKey: string | null = null;

export function getPsbWorkspaceAdminService(): PsbWorkspaceAdminService {
  const scopeKey = activeStableOwnerScopeKey();
  if (!scopeKey) {
    return createPsbWorkspaceAdminService(createDefaultDeps());
  }
  if (adminSingleton && adminScopeKey !== scopeKey) {
    disposePsbWorkspaceAdminService();
  }
  if (!adminSingleton) {
    adminSingleton = createPsbWorkspaceAdminService(createDefaultDeps());
    adminScopeKey = scopeKey;
  }
  return adminSingleton;
}

export function disposePsbWorkspaceAdminService(): void {
  const current = adminSingleton;
  adminSingleton = null;
  adminScopeKey = null;
  current?.dispose();
  disposePsbAdminRecentWorkspaceStore();
}

onAppSessionInvalidated(() => {
  disposePsbWorkspaceAdminService();
});
