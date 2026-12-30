import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import type { MekaRouterUnavailableReason } from '../../shared/meka-router.js';

import { createLogger } from '../logger.js';
import { OWNER_NAMESPACE_CLAIM_MARKER, parseOwnerNamespaceClaim } from '../legacyOwnerMarkersCore.js';
import { inspectSettingsJson } from '../maker-host/inspect-settings-json.js';
import { atomicWriteFileSync, stageExclusiveFileSync } from '../utils/atomicWriteFile.js';

const log = createLogger('meka-settings/legacy-migration');
export const MEKA_SETTINGS_FILE = 'meka-assistant-settings.json';
const MEKA_SETTINGS_LEGACY_OWNER_MARKER = 'meka-settings-legacy-owner.json';

const extensions = ['enc', 'plain'] as const;
const routerSecretFiles = ['sessionToken', 'clientKey', 'password']
  .flatMap((key) => extensions.map((extension) => `meka.router.${key}.${extension}`));
const designSecretFiles = extensions.map((extension) => `meka.mekadesign.url.${extension}`);
const routerFields = ['routerUrl', 'routerUsername', 'routeEnabledCache', 'projectRemoteInstanceIds'] as const;
const designFields = ['mekadesignConfigured', 'mekaDesignRouterSyncSuppressed'] as const;

function fileExists(file: string): boolean {
  try {
    return fs.lstatSync(file).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function readLegacyMekaSettingsOwner(userDataPath: string) {
  const result = inspectSettingsJson(
    path.join(userDataPath, MEKA_SETTINGS_LEGACY_OWNER_MARKER),
    (raw) => raw,
    4096,
  );
  if (result.status !== 'ready' || (!result.missing && !result.raw.ownerKey)) {
    log.warn('invalid Meka settings legacy owner marker; refusing legacy migration');
    return null;
  }
  if (result.missing) return undefined;
  return typeof result.raw.ownerKey === 'string'
    ? {
        ownerKey: result.raw.ownerKey,
        migrationStarted: result.raw.migrationStarted === true,
        designMigrationStarted: result.raw.designMigrationStarted === true,
      }
    : null;
}

export function readLegacyMekaSettingsOwnerKey(userDataPath: string): string | null | undefined {
  const marker = readLegacyMekaSettingsOwner(userDataPath);
  return marker ? marker.ownerKey : marker;
}

function beginLegacyMekaSettingsMigration(
  userDataPath: string,
  ownerKey: string,
  existing: ReturnType<typeof readLegacyMekaSettingsOwner>,
  startRouter: boolean,
  startDesign: boolean,
): boolean {
  if (existing === null || (existing && existing.ownerKey !== ownerKey)) return false;
  const migrationStarted = startRouter || existing?.migrationStarted === true;
  const designMigrationStarted = startDesign || existing?.designMigrationStarted === true;
  if (existing?.migrationStarted === migrationStarted &&
      existing?.designMigrationStarted === designMigrationStarted) return true;
  const markerPath = path.join(userDataPath, MEKA_SETTINGS_LEGACY_OWNER_MARKER);
  const marker = JSON.stringify({ ownerKey, migrationStarted, designMigrationStarted }, null, 2);
  try {
    if (existing) atomicWriteFileSync(markerPath, marker, { durable: true });
    else {
      const staged = stageExclusiveFileSync(markerPath, marker, 0o600);
      try {
        fs.linkSync(staged, markerPath);
      } finally {
        fs.rmSync(staged, { force: true });
      }
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const latest = readLegacyMekaSettingsOwner(userDataPath);
      return latest?.ownerKey === ownerKey &&
        latest.migrationStarted === migrationStarted &&
        latest.designMigrationStarted === designMigrationStarted;
    }
    log.warn('failed to record Meka settings legacy migration', {
      code: (error as NodeJS.ErrnoException).code,
    });
    return false;
  }
}

function readLegacyNamespaceOwnerKey(userDataDir: string): string | undefined {
  const result = inspectSettingsJson(
    path.join(userDataDir, OWNER_NAMESPACE_CLAIM_MARKER),
    parseOwnerNamespaceClaim,
    4096,
  );
  return result.status === 'ready' ? result.value?.ownerKey : undefined;
}

export function migrateLegacyMekaSettings(
  userDataDir: string,
  scopedDir: string,
  ownerKey: string,
  hasExclusiveClaim: () => boolean,
): 'ready' | Exclude<MekaRouterUnavailableReason, 'account-transition'> {
  if (path.resolve(scopedDir) === path.resolve(userDataDir)) return 'ready';

  let scopedRouterState: 'ready' | 'legacy-reconnect-required' | null = null;
  const settingsTarget = path.join(scopedDir, MEKA_SETTINGS_FILE);
  try {
    const settingsSource = path.join(userDataDir, MEKA_SETTINGS_FILE);
    const hasLegacySettings = fileExists(settingsSource);
    const routerFiles = routerSecretFiles.filter((name) => fileExists(path.join(userDataDir, name)));
    const designFiles = designSecretFiles.filter((name) => fileExists(path.join(userDataDir, name)));
    if (!hasLegacySettings && routerFiles.length + designFiles.length === 0) return 'ready';
    const scoped = inspectSettingsJson(settingsTarget, (raw) => raw);
    if (scoped.status !== 'ready') return 'files-pending';
    const hasScopedRouter = hasRouterIdentity(scoped.raw);
    if (hasScopedRouter) scopedRouterState = 'ready';
    const mekaOwner = readLegacyMekaSettingsOwner(userDataDir);
    const namespaceOwner = readLegacyNamespaceOwnerKey(userDataDir);
    if ((mekaOwner && mekaOwner.ownerKey !== ownerKey) || (namespaceOwner && namespaceOwner !== ownerKey)) {
      return 'ready';
    }

    const scopedRouterFiles = routerSecretFiles.filter((name) => fileExists(path.join(scopedDir, name)));
    const canRestoreRouter = hasLegacySettings && !hasScopedRouter &&
      (scopedRouterFiles.length === 0 || mekaOwner?.migrationStarted === true);
    const incompleteShippedMigration = !hasLegacySettings && routerFiles.length > 0 &&
      mekaOwner?.ownerKey === ownerKey && !mekaOwner.migrationStarted &&
      typeof scoped.raw.routerUrl === 'string' && !!scoped.raw.routerUrl &&
      typeof scoped.raw.routerUsername === 'string' && !!scoped.raw.routerUsername &&
      !scopedRouterFiles.some((name) => name.startsWith('meka.router.password.')) &&
      !(scopedRouterFiles.some((name) => name.startsWith('meka.router.sessionToken.')) &&
        scopedRouterFiles.some((name) => name.startsWith('meka.router.clientKey.')));
    const routerState = incompleteShippedMigration ? 'legacy-reconnect-required' : 'ready';
    if (incompleteShippedMigration) scopedRouterState = routerState;
    if (!hasExclusiveClaim()) {
      return canRestoreRouter && routerFiles.length > 0
        ? 'owner-claim-pending' : routerState;
    }
    const legacy = hasLegacySettings ? inspectSettingsJson(settingsSource, (raw) => raw) : null;
    if (legacy && (legacy.status !== 'ready' || isFutureSettings(legacy.raw) || isFutureSettings(scoped.raw))) {
      return hasScopedRouter ? routerState : 'files-pending';
    }
    const legacyPatch = { ...legacy?.raw };
    const sameRouter = !!scoped.raw.routerUrl && !!scoped.raw.routerUsername &&
      scoped.raw.routerUrl === legacyPatch.routerUrl && scoped.raw.routerUsername === legacyPatch.routerUsername;
    const canRestoreDesign = (!hasScopedRouter || sameRouter) &&
      scoped.raw.mekaDesignRouterSyncSuppressed !== true &&
      (!designSecretFiles.some((name) => fileExists(path.join(scopedDir, name))) ||
        mekaOwner?.designMigrationStarted === true);
    const toMove = [
      ...(canRestoreRouter ? routerFiles : []),
      ...(canRestoreDesign ? designFiles : []),
    ];
    if (!canRestoreRouter) {
      delete legacyPatch.routerUrl;
      delete legacyPatch.routerUsername;
      if (!sameRouter) {
        delete legacyPatch.routeEnabledCache;
        delete legacyPatch.projectRemoteInstanceIds;
      }
    }
    if (!canRestoreDesign) for (const field of designFields) delete legacyPatch[field];
    const additions = Object.entries(legacyPatch).filter(([field]) => !Object.hasOwn(scoped.raw, field));
    const restoredDesign = canRestoreDesign && legacyPatch.mekadesignConfigured === true;
    if (toMove.length === 0 && additions.length === 0) return routerState;
    if (!beginLegacyMekaSettingsMigration(userDataDir, ownerKey, mekaOwner,
      canRestoreRouter && routerFiles.length > 0, canRestoreDesign && designFiles.length > 0)) {
      return hasScopedRouter ? routerState : 'files-pending';
    }
    fs.mkdirSync(scopedDir, { recursive: true });
    for (const name of toMove) {
      const source = path.join(userDataDir, name);
      const destination = path.join(scopedDir, name);
      if (!fileExists(destination)) moveLegacyFile(source, destination);
    }
    if (additions.length > 0 || (restoredDesign && scoped.raw.mekadesignConfigured !== true)) {
      const merged = { ...Object.fromEntries(additions), ...scoped.raw };
      if (restoredDesign) merged.mekadesignConfigured = true;
      atomicWriteFileSync(settingsTarget, JSON.stringify(merged, null, 2) + '\n', { durable: true });
    }
    if (legacy && canRestoreRouter && canRestoreDesign && routerFiles.concat(designFiles)
      .every((name) => !fileExists(path.join(userDataDir, name)))) {
      fs.unlinkSync(settingsSource);
    }
    return routerState;
  } catch (error) {
    log.warn('failed to migrate legacy Meka settings file', { code: (error as NodeJS.ErrnoException).code });
    if (scopedRouterState) return scopedRouterState;
    const scoped = inspectSettingsJson(settingsTarget, hasRouterIdentity);
    return scoped.status === 'ready' && scoped.value ? 'ready' : 'files-pending';
  }
}

function hasRouterIdentity(raw: Record<string, unknown>): boolean {
  return Object.hasOwn(raw, 'routerUrl') || Object.hasOwn(raw, 'routerUsername');
}

function isFutureSettings(raw: Record<string, unknown>): boolean {
  return typeof raw.schemaVersion === 'number' && raw.schemaVersion > 1;
}

function moveLegacyFile(source: string, destination: string): void {
  try {
    fs.renameSync(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
      const descriptor = fs.openSync(temporary, 'r+');
      try {
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
      fs.renameSync(temporary, destination);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    fs.unlinkSync(source);
  }
}
