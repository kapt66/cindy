import fs from 'node:fs';
import { activeOwnerScopeKey, ownerScopedUserDataPath } from '../appSessionState.js';
import { createLogger } from '../logger.js';
import { createOverrideSettingsFile } from '../maker-host/override-settings-file.js';
import { captureProviderManagementScope } from '../provider-group/managementScope.js';
import {
  createDefaultMekaProviderHubState,
  normalizePersistedMekaProviderHubState,
  type MekaProviderHubPersistedState,
  type MekaProviderHubStatePort,
} from './pendingJoinFence.js';

interface StoredStateEnvelope {
  state: MekaProviderHubPersistedState | null;
}

export function createMekaProviderHubStateStore(options: {
  filePath(): string;
  scopeKey(): string;
}): MekaProviderHubStatePort {
  const log = createLogger('meka-provider-hub:state');
  const file = createOverrideSettingsFile<StoredStateEnvelope>({
    filePath: options.filePath,
    scopeKey: options.scopeKey,
    defaults: () => {
      try {
        fs.statSync(options.filePath());
        return { state: null };
      } catch (error) {
        return {
          state: (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? createDefaultMekaProviderHubState()
            : null,
        };
      }
    },
    normalize(raw) {
      if (raw && typeof raw === 'object' && 'state' in raw) {
        const inner = (raw as { state: unknown }).state;
        return { state: inner === null ? null : normalizePersistedMekaProviderHubState(inner) };
      }
      return { state: normalizePersistedMekaProviderHubState(raw) };
    },
    log,
    label: 'meka-provider-hub-state',
    maxBytes: 2 * 1024 * 1024,
    preserveUnreadableFile: true,
    logLoadedValue: false,
    logReadErrorDetails: false,
  });

  return {
    read(): MekaProviderHubPersistedState | null {
      try {
        file.invalidateIfChanged();
        return file.read().state;
      } catch {
        return null;
      }
    },
    async update(updater): Promise<MekaProviderHubPersistedState> {
      const result = await file.updateAtomic(({ value }) => {
        const current = value.state;
        if (current === null) {
          throw new Error('Meka Provider Hub state file is unreadable');
        }
        return { state: updater(current) };
      });
      if (!result.state) {
        throw new Error('Meka Provider Hub state update produced empty state');
      }
      return result.state;
    },
  };
}

export const desktopMekaProviderHubStateStore = createMekaProviderHubStateStore({
  filePath: () => ownerScopedUserDataPath('meka-provider-hub-state.json'),
  scopeKey: () => {
    captureProviderManagementScope();
    return activeOwnerScopeKey();
  },
});
