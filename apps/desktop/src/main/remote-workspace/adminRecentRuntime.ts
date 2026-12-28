import type { PsbRemoteWorkspace } from '../../shared/psb-remote-workspace.js';
import {
  activeStableOwnerScopeKey,
  onAppSessionInvalidated,
  ownerScopedUserDataPath,
} from '../appSessionState.js';
import { createLogger } from '../logger.js';
import { createOverrideSettingsFile } from '../maker-host/override-settings-file.js';
import {
  createPsbAdminRecentWorkspaceStore,
  normalizePsbAdminRecentState,
  type PsbAdminRecentWorkspaceFile,
  type PsbAdminRecentWorkspaceIo,
  type PsbAdminRecentWorkspaceStore,
} from './adminRecentStore.js';

export const PSB_ADMIN_RECENT_WORKSPACE_FILE = 'psb-remote-workspace-admin.json';

const log = createLogger('psb-remote-admin');

function createRecentWorkspaceIo(expectedScopeKey: string | null): PsbAdminRecentWorkspaceIo {
  const defaults: PsbAdminRecentWorkspaceFile = {
    lastWorkspaceId: null,
    sessions: [],
    desktopSessions: [],
    workspaceSnapshots: [],
  };
  const file = createOverrideSettingsFile<PsbAdminRecentWorkspaceFile>({
    filePath: () => ownerScopedUserDataPath(PSB_ADMIN_RECENT_WORKSPACE_FILE),
    defaults,
    normalize: (raw) => {
      const state = normalizePsbAdminRecentState(raw);
      return {
        lastWorkspaceId: state.lastWorkspaceId,
        sessions: [...state.sessions],
        desktopSessions: [...state.desktopSessions],
        workspaceSnapshots: [...state.workspaceSnapshots],
      };
    },
    log,
    label: 'psb-remote-admin',
    maxBytes: 64 * 1024,
  });
  const isScopeActive = (): boolean => {
    const current = activeStableOwnerScopeKey();
    return current !== null && (expectedScopeKey === null || current === expectedScopeKey);
  };
  return {
    read: () => {
      if (!isScopeActive()) return null;
      try {
        return file.read();
      } catch (error) {
        log.warn('psb admin: reading the recent-workspace record failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
    write: (next) => {
      if (!isScopeActive()) return;
      try {
        file.writePatch(next);
      } catch (error) {
        log.warn('psb admin: writing the recent-workspace record failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

let storeSingleton: PsbAdminRecentWorkspaceStore | null = null;
let storeScopeKey: string | null = null;

export function getPsbAdminRecentWorkspaceStore(): PsbAdminRecentWorkspaceStore {
  const stableScope = activeStableOwnerScopeKey();
  if (!stableScope) {
    return createPsbAdminRecentWorkspaceStore(createRecentWorkspaceIo(null));
  }
  if (storeSingleton && storeScopeKey !== stableScope) {
    disposePsbAdminRecentWorkspaceStore();
  }
  if (!storeSingleton) {
    storeSingleton = createPsbAdminRecentWorkspaceStore(createRecentWorkspaceIo(stableScope));
    storeScopeKey = stableScope;
  }
  return storeSingleton;
}

export function disposePsbAdminRecentWorkspaceStore(): void {
  storeSingleton = null;
  storeScopeKey = null;
}

onAppSessionInvalidated(() => {
  disposePsbAdminRecentWorkspaceStore();
});

export type PsbWorkspaceObservation = Pick<
  PsbRemoteWorkspace,
  'id' | 'title' | 'templateTitle' | 'clientName' | 'directoryName'
>;

export function recordPsbWorkspaceSeen(workspace: PsbWorkspaceObservation): void {
  try {
    const store = getPsbAdminRecentWorkspaceStore();
    store.rememberWorkspaceSnapshot({
      workspaceId: workspace.id,
      title: workspace.title,
      templateTitle: workspace.templateTitle,
      clientName: workspace.clientName,
      directoryName: workspace.directoryName,
    });
    store.rememberWorkspace(workspace.id);
  } catch (error) {
    log.warn('psb admin: recording the workspace snapshot failed', {
      workspaceId: workspace.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function recordPsbSessionWorkspace(psbSessionId: string, workspaceId: string): void {
  try {
    getPsbAdminRecentWorkspaceStore().rememberSessionWorkspace(psbSessionId, workspaceId);
  } catch (error) {
    log.warn('psb admin: recording the session-workspace mapping failed', {
      psbSessionId,
      workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
