import fs from 'node:fs';
import { activeOwnerScopeKey, ownerScopedUserDataPath } from '../appSessionState.js';
import { createLogger } from '../logger.js';
import { createOverrideSettingsFile } from '../maker-host/override-settings-file.js';
import { captureProviderManagementScope } from '../provider-group/managementScope.js';
import { renameSyncWithRetry } from '../utils/atomicWriteFile.js';
import {
  compactMekaProviderHubState,
  createDefaultMekaProviderHubState,
  MEKA_HUB_STATE_COMPACT_TARGET_BYTES,
  normalizePersistedMekaProviderHubState,
  type MekaProviderHubPersistedState,
  type MekaProviderHubStatePort,
} from './pendingJoinFence.js';

interface StoredStateEnvelope {
  state: MekaProviderHubPersistedState | null;
}

const STATE_FILE_MAX_BYTES = 2 * 1024 * 1024;
const MAX_LEGACY_HEAL_BYTES = 16 * 1024 * 1024;

function healOversizedLegacyStateFileIfNeeded(
  filePath: string,
  log: ReturnType<typeof createLogger>,
): void {
  let size = 0;
  try {
    size = fs.statSync(filePath).size;
  } catch {
    return;
  }
  if (size <= STATE_FILE_MAX_BYTES || size > MAX_LEGACY_HEAL_BYTES) {
    return;
  }
  try {
    const rawText = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(rawText);
    const inner =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'state' in parsed
        ? (parsed as { state: unknown }).state
        : parsed;
    const normalized = normalizePersistedMekaProviderHubState(inner);
    if (!normalized) return;
    const compacted = compactMekaProviderHubState(normalized, {
      maxBytes: MEKA_HUB_STATE_COMPACT_TARGET_BYTES,
    });
    const serialized = JSON.stringify({ state: compacted }, null, 2);
    if (Buffer.byteLength(serialized, 'utf8') > STATE_FILE_MAX_BYTES) {
      return;
    }
    const tmpPath = `${filePath}.heal-${process.pid}-${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, serialized, 'utf8');
      renameSyncWithRetry(tmpPath, filePath);
    } catch (writeError) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
      }
      throw writeError;
    }
    log.info('Self-healed oversized Meka Provider Hub state file', {
      beforeBytes: size,
      afterBytes: Buffer.byteLength(serialized, 'utf8'),
      remainingPendingInvites: Object.keys(compacted.pendingInvites).length,
    });
  } catch (error) {
    log.warn('Failed to self-heal oversized Meka Provider Hub state file', {
      size,
      error: error instanceof Error ? error.message : String(error),
    });
  }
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
    maxBytes: STATE_FILE_MAX_BYTES,
    preserveUnreadableFile: true,
    logLoadedValue: false,
    logReadErrorDetails: false,
  });

  return {
    read(): MekaProviderHubPersistedState | null {
      try {
        healOversizedLegacyStateFileIfNeeded(options.filePath(), log);
        file.invalidateIfChanged();
        return file.read().state;
      } catch {
        return null;
      }
    },
    async update(updater): Promise<MekaProviderHubPersistedState> {
      healOversizedLegacyStateFileIfNeeded(options.filePath(), log);
      const result = await file.updateAtomic(({ value }) => {
        const current = value.state;
        if (current === null) {
          throw new Error('Meka Provider Hub state file is unreadable');
        }
        const next = compactMekaProviderHubState(updater(current), {
          maxBytes: MEKA_HUB_STATE_COMPACT_TARGET_BYTES,
        });
        return { state: next };
      });
      if (!result.state) {
        throw new Error('Meka Provider Hub state update produced empty state');
      }
      return result.state;
    },
  };
}

export function readMekaProviderHubShareQuotaEnabled(port: MekaProviderHubStatePort): boolean {
  const state = port.read();
  return state?.shareQuotaEnabled !== false;
}

export async function writeMekaProviderHubShareQuotaEnabled(
  port: MekaProviderHubStatePort,
  enabled: boolean,
): Promise<boolean> {
  const updated = await port.update((current) => ({
    ...current,
    shareQuotaEnabled: enabled,
  }));
  return updated.shareQuotaEnabled !== false;
}

export const desktopMekaProviderHubStateStore = createMekaProviderHubStateStore({
  filePath: () => ownerScopedUserDataPath('meka-provider-hub-state.json'),
  scopeKey: () => {
    captureProviderManagementScope();
    return activeOwnerScopeKey();
  },
});
