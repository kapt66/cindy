import { subscribeWebContentsEvents } from './webContentsEventHubCore.js';
import originalFs from 'original-fs';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { BRAND_IDENTITY } from '@cindy/maker-shared/brand-identity';
import { CURRENT_CINDY_REGION } from '../shared/brandRegion.js';

import { copyDatabaseVerified } from './localDb/legacyUserDataBackup.js';
import { createLogger } from './logger';
import { createLegacyMigrationConfirmation } from './legacyMigrationConfirmation.js';
import { onAppSessionInvalidated } from './appSessionState.js';
import { assertTrustedAppRendererEvent, isTrustedAppRendererWindow } from './security/trustedAppRenderer.js';

export { copyDatabaseVerified } from './localDb/legacyUserDataBackup.js';

const fsp = originalFs.promises;

export const LEGACY_MIGRATION_MARKER_FILENAME = 'mToc';

const CINDY_MEDIA_DIR_NAME = 'cindy-media';

const DIALOGUES_DIR_NAME = 'dialogues';

const MEKA_SETTINGS_FILE_NAME = 'meka-assistant-settings.json';
const MEKA_ROLES_DIR_NAME = 'meka-roles';
const IDENTITY_ANCHOR_REL_PATH = path.join('migration', 'identity-anchor.json');

const DIALOGUE_SKIP_DIR_NAMES: ReadonlySet<string> = new Set(['node_modules']);

const BROWSER_RUNTIME_DIR_NAME = 'browser-runtime';
const BROWSER_PROFILES_SUBDIR = 'browser';
const LEGACY_BROWSER_PROFILE_NAME = 'XDMaker';
const CURRENT_BROWSER_PROFILE_NAME = 'Cindy';

const BROWSER_PROFILE_SKIP_DIR_NAMES: ReadonlySet<string> = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'ShaderCache',
  'GrShaderCache',
  'GraphiteDawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Crashpad',
  'Crash Reports',
]);
const BROWSER_PROFILE_SKIP_FILE_PREFIXES: readonly string[] = ['Singleton'];

export type LegacyMigrationPhase = 'confirm' | 'running' | 'done' | 'failed';
export type LegacyMigrationStage = 'db' | 'media' | 'dialogues' | 'browser';

export interface LegacyMigrationFsDeps {
  pathExists(p: string): Promise<boolean>;
  readFile(p: string): Promise<string>;
  listDir(dir: string): Promise<string[]>;
  listDirEntries(
    dir: string,
  ): Promise<Array<{ name: string; isDirectory: boolean; isSymbolicLink: boolean }>>;
  statSize(p: string): Promise<number>;
  copyFile(src: string, dest: string): Promise<void>;
  rename(src: string, dest: string): Promise<void>;
  removeIfExists(p: string): Promise<void>;
  mkdirp(dir: string): Promise<void>;
  writeFile(p: string, content: string): Promise<void>;
}

export interface LegacyMigrationUiDeps {
  publish(phase: LegacyMigrationPhase): void;
  publishStage?(stage: LegacyMigrationStage): void;
  waitForConfirm(): Promise<void>;
}

export interface LegacyUserDataMigrationDeps {
  userDataDir: string;
  legacyDirNames: readonly string[];
  legacyDbPrefixes: readonly string[];
  currentDbPrefix: string;
  currentUserEmail?: string | null;
  fs: LegacyMigrationFsDeps;
  copyDatabase?(sourcePath: string, temporaryTargetPath: string): Promise<void>;
  now(): Date;
  log: { info(msg: string, ...args: unknown[]): void; warn(msg: string, ...args: unknown[]): void };
  ui: LegacyMigrationUiDeps;
}

export type LegacyUserDataMigrationResult =
  | { status: 'marker-exists' }
  | { status: 'no-legacy-dir' }
  | {
      status: 'migrated';
      sourceDb: string | null;
      mediaCopied: boolean;
      dialoguesCopied: boolean;
      browserProfileCopied: boolean;
      mekaSettingsCopied: boolean;
      mekaRolesCopied: boolean;
    }
  | { status: 'failed'; error: string };

const DB_SIDECAR_SUFFIXES = ['-wal', '-shm'] as const;
const DB_RUNTIME_METADATA_SUFFIXES = ['.migration-runtime.json'] as const;
const SMOKE_TEST_DB_SUFFIX = '-__smoke_test__.db';
export const SMOKE_MIGRATION_BACKUP_SUFFIX = '.before-smoke-repair.bak';

export const COPY_TMP_SUFFIX = '.mtoc-tmp';

async function copyDbAtomic(
  fs: LegacyMigrationFsDeps,
  sourceDbPath: string,
  targetDbPath: string,
  options: {
    replaceExisting?: boolean;
    copyDatabase?: (sourcePath: string, temporaryTargetPath: string) => Promise<void>;
  } = {},
): Promise<void> {
  const dbTmp = `${targetDbPath}${COPY_TMP_SUFFIX}`;
  await fs.removeIfExists(dbTmp);
  if (options.copyDatabase) {
    await options.copyDatabase(sourceDbPath, dbTmp);
  } else {
    await fs.copyFile(sourceDbPath, dbTmp);
  }
  const sidecarRenames: Array<{ tmp: string; final: string }> = [];
  if (!options.copyDatabase) {
    for (const suffix of DB_SIDECAR_SUFFIXES) {
      const sidecarSrc = `${sourceDbPath}${suffix}`;
      if (!(await fs.pathExists(sidecarSrc))) continue;
      const final = `${targetDbPath}${suffix}`;
      const tmp = `${final}${COPY_TMP_SUFFIX}`;
      await fs.removeIfExists(tmp);
      await fs.copyFile(sidecarSrc, tmp);
      sidecarRenames.push({ tmp, final });
    }
  }
  if (options.replaceExisting) await fs.removeIfExists(targetDbPath);
  for (const suffix of DB_SIDECAR_SUFFIXES) {
    await fs.removeIfExists(`${targetDbPath}${suffix}`);
  }
  for (const suffix of DB_RUNTIME_METADATA_SUFFIXES) {
    await fs.removeIfExists(`${targetDbPath}${suffix}`);
  }
  for (const { tmp, final } of sidecarRenames) {
    await fs.rename(tmp, final);
  }
  await fs.rename(dbTmp, targetDbPath);
}

async function cleanupDbTmp(fs: LegacyMigrationFsDeps, targetDbPath: string): Promise<void> {
  await fs.removeIfExists(`${targetDbPath}${COPY_TMP_SUFFIX}`);
  for (const suffix of DB_SIDECAR_SUFFIXES) {
    await fs.removeIfExists(`${targetDbPath}${suffix}${COPY_TMP_SUFFIX}`);
  }
}

async function copyFileIfMissing(
  fs: LegacyMigrationFsDeps,
  sourcePath: string,
  targetPath: string,
): Promise<boolean> {
  if (!(await fs.pathExists(sourcePath)) || (await fs.pathExists(targetPath))) return false;
  await fs.mkdirp(path.dirname(targetPath));
  const tmp = `${targetPath}${COPY_TMP_SUFFIX}`;
  await fs.removeIfExists(tmp);
  await fs.copyFile(sourcePath, tmp);
  await fs.rename(tmp, targetPath);
  return true;
}

async function backupTargetDbBeforeSmokeRepair(
  fs: LegacyMigrationFsDeps,
  targetDbPath: string,
): Promise<void> {
  for (const suffix of ['', ...DB_SIDECAR_SUFFIXES, ...DB_RUNTIME_METADATA_SUFFIXES]) {
    const source = `${targetDbPath}${suffix}`;
    const backup = `${source}${SMOKE_MIGRATION_BACKUP_SUFFIX}`;
    await copyFileIfMissing(fs, source, backup);
  }
}

async function mergeCopyDir(
  fs: LegacyMigrationFsDeps,
  srcDir: string,
  destDir: string,
  skip?: {
    dirNames?: ReadonlySet<string>;
    filePrefixes?: readonly string[];
    existingFilePolicy?: 'repair-size-mismatch' | 'preserve';
  },
): Promise<void> {
  await fs.mkdirp(destDir);
  for (const entry of await fs.listDirEntries(srcDir)) {
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isSymbolicLink) continue;
    if (entry.isDirectory) {
      if (skip?.dirNames?.has(entry.name)) continue;
      await mergeCopyDir(fs, src, dest, skip);
      continue;
    }
    if (skip?.filePrefixes?.some((prefix) => entry.name.startsWith(prefix))) continue;
    if (entry.name.endsWith(COPY_TMP_SUFFIX)) continue;
    if (await fs.pathExists(dest)) {
      if (skip?.existingFilePolicy === 'preserve') continue;
      const srcSize = await fs.statSize(src);
      const destSize = await fs.statSize(dest);
      if (srcSize === destSize) continue;
    }
    const tmp = `${dest}${COPY_TMP_SUFFIX}`;
    await fs.removeIfExists(tmp);
    await fs.copyFile(src, tmp);
    await fs.removeIfExists(dest);
    await fs.rename(tmp, dest);
  }
}

type SourceDbSelection =
  | {
      status: 'selected';
      path: string;
      strategy: 'current-user-id' | 'identity-anchor' | 'only-candidate';
    }
  | { status: 'none' }
  | { status: 'blocked'; error: string };

interface IdentityAnchorAccount {
  userId: string;
  email: string | null;
}

function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  return normalized || null;
}

async function readIdentityAnchor(
  legacyDir: string,
  fs: LegacyMigrationFsDeps,
): Promise<
  | { status: 'absent' }
  | { status: 'valid'; accounts: IdentityAnchorAccount[] }
  | { status: 'invalid'; error: string }
> {
  const anchorPath = path.join(legacyDir, IDENTITY_ANCHOR_REL_PATH);
  if (!(await fs.pathExists(anchorPath))) return { status: 'absent' };
  try {
    const parsed = JSON.parse(await fs.readFile(anchorPath)) as {
      schemaVersion?: unknown;
      accounts?: unknown;
    };
    if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.accounts)) {
      return { status: 'invalid', error: 'identity anchor has an unsupported shape' };
    }
    const accounts = parsed.accounts.filter(
      (account): account is IdentityAnchorAccount =>
        account != null &&
        typeof account === 'object' &&
        typeof (account as IdentityAnchorAccount).userId === 'string' &&
        (account as IdentityAnchorAccount).userId.length > 0 &&
        ((account as IdentityAnchorAccount).email == null ||
          typeof (account as IdentityAnchorAccount).email === 'string'),
    );
    if (accounts.length !== parsed.accounts.length) {
      return { status: 'invalid', error: 'identity anchor contains an invalid account' };
    }
    return { status: 'valid', accounts };
  } catch (err) {
    return {
      status: 'invalid',
      error: `identity anchor is unreadable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function dbPathForIdentity(legacyDir: string, prefix: string, userId: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(prefix)) return null;
  const fileName = `${prefix}-${userId}.db`;
  if (path.basename(fileName) !== fileName || fileName === '.' || fileName === '..') return null;
  const root = path.normalize(legacyDir);
  const candidate = path.join(root, fileName);
  return path.dirname(candidate) === root ? candidate : null;
}

async function eligibleDbCandidates(
  legacyDir: string,
  legacyDbPrefixes: readonly string[],
  fs: LegacyMigrationFsDeps,
): Promise<string[]> {
  return (await fs.listDir(legacyDir))
    .filter(
      (name) =>
        name.endsWith('.db') &&
        !name.endsWith(SMOKE_TEST_DB_SUFFIX) &&
        legacyDbPrefixes.some((prefix) => name.startsWith(`${prefix}-`)),
    )
    .map((name) => path.join(legacyDir, name));
}

async function pickSourceDb(
  legacyDirs: readonly string[],
  userId: string,
  currentUserEmail: string | null | undefined,
  legacyDbPrefixes: readonly string[],
  fs: LegacyMigrationFsDeps,
): Promise<SourceDbSelection> {
  for (const legacyDir of legacyDirs) {
    for (const prefix of legacyDbPrefixes) {
      const exact = dbPathForIdentity(legacyDir, prefix, userId);
      if (exact == null || exact.endsWith(SMOKE_TEST_DB_SUFFIX)) continue;
      if (await fs.pathExists(exact)) {
        return { status: 'selected', path: exact, strategy: 'current-user-id' };
      }
    }
  }

  for (const legacyDir of legacyDirs) {
    const anchor = await readIdentityAnchor(legacyDir, fs);
    if (anchor.status === 'absent') continue;
    if (anchor.status === 'invalid') {
      return { status: 'blocked', error: anchor.error };
    }
    const email = normalizeEmail(currentUserEmail);
    if (email == null) {
      return {
        status: 'blocked',
        error: 'identity anchor exists, but current user email is missing',
      };
    }
    const hits = anchor.accounts.filter(
      (account) => account.userId !== userId && normalizeEmail(account.email) === email,
    );
    if (hits.length !== 1) {
      return {
        status: 'blocked',
        error:
          hits.length === 0
            ? 'identity anchor does not match the current user'
            : 'identity anchor matches multiple legacy users',
      };
    }
    const candidates = (
      await Promise.all(
        legacyDbPrefixes.map(async (prefix) => {
          const candidate = dbPathForIdentity(legacyDir, prefix, hits[0].userId);
          return candidate != null && (await fs.pathExists(candidate)) ? candidate : null;
        }),
      )
    ).filter((candidate): candidate is string => candidate != null);
    if (candidates.length !== 1) {
      return {
        status: 'blocked',
        error:
          candidates.length === 0
            ? 'identity anchor matched, but its legacy database is missing'
            : 'identity anchor matched multiple legacy database prefixes',
      };
    }
    return { status: 'selected', path: candidates[0], strategy: 'identity-anchor' };
  }

  for (const legacyDir of legacyDirs) {
    const candidates = await eligibleDbCandidates(legacyDir, legacyDbPrefixes, fs);
    if (candidates.length === 1) {
      return { status: 'selected', path: candidates[0], strategy: 'only-candidate' };
    }
    if (candidates.length > 1) {
      return {
        status: 'blocked',
        error: `multiple legacy databases found under ${path.basename(legacyDir)}`,
      };
    }
  }
  return { status: 'none' };
}

async function markerReferencesSmokeTestDb(
  fs: LegacyMigrationFsDeps,
  markerPath: string,
): Promise<boolean> {
  try {
    const parsed = JSON.parse(await fs.readFile(markerPath)) as unknown;
    if (parsed == null || typeof parsed !== 'object') return false;
    const sourceDb = (parsed as { sourceDb?: unknown }).sourceDb;
    return typeof sourceDb === 'string' && sourceDb.endsWith(SMOKE_TEST_DB_SUFFIX);
  } catch {
    return false;
  }
}

async function writeMarker(
  deps: LegacyUserDataMigrationDeps,
  userId: string,
  sourceDb: string | null,
  mediaCopied: boolean,
  dialoguesCopied: boolean,
  browserProfileCopied: boolean,
  mekaSettingsCopied: boolean,
  mekaRolesCopied: boolean,
): Promise<void> {
  await deps.fs.writeFile(
    path.join(deps.userDataDir, LEGACY_MIGRATION_MARKER_FILENAME),
    JSON.stringify(
      {
        schemaVersion: 1,
        migratedAt: deps.now().toISOString(),
        userId,
        sourceDb,
        mediaCopied,
        dialoguesCopied,
        browserProfileCopied,
        mekaSettingsCopied,
        mekaRolesCopied,
      },
      null,
      2,
    ),
  );
}

export async function runLegacyUserDataMigration(
  userId: string,
  deps: LegacyUserDataMigrationDeps,
): Promise<LegacyUserDataMigrationResult> {
  try {
    const markerPath = path.join(deps.userDataDir, LEGACY_MIGRATION_MARKER_FILENAME);
    const markerExists = await deps.fs.pathExists(markerPath);
    const repairingSmokeMigration =
      markerExists && (await markerReferencesSmokeTestDb(deps.fs, markerPath));
    if (markerExists && !repairingSmokeMigration) return { status: 'marker-exists' };
    if (repairingSmokeMigration) {
      deps.log.warn('legacy userData migration: repairing prior smoke DB migration');
    }

    const parentDir = path.dirname(deps.userDataDir);
    const legacyDirs: string[] = [];
    for (const name of deps.legacyDirNames) {
      const candidate = path.join(parentDir, name);
      if (await deps.fs.pathExists(candidate)) legacyDirs.push(candidate);
    }
    if (legacyDirs.length === 0) {
      await writeMarker(deps, userId, null, false, false, false, false, false);
      deps.log.info('legacy userData migration: no legacy dir, marker written silently');
      return { status: 'no-legacy-dir' };
    }
    const legacyDir = legacyDirs[0];

    deps.ui.publish('confirm');
    await deps.ui.waitForConfirm();
    deps.ui.publish('running');

    try {
      deps.ui.publishStage?.('db');
      let copiedSourceDb: string | null = null;
      const sourceDb = await pickSourceDb(
        legacyDirs,
        userId,
        deps.currentUserEmail,
        deps.legacyDbPrefixes,
        deps.fs,
      );
      if (sourceDb.status === 'blocked') {
        throw new Error(sourceDb.error);
      }
      if (sourceDb.status === 'none') {
        if (repairingSmokeMigration) {
          throw new Error('prior smoke DB migration detected, but no eligible legacy DB was found');
        }
        deps.log.info('legacy userData migration: no legacy db found, skipping db step');
      } else {
        const sourceDbPath = sourceDb.path;
        const targetDbPath = path.join(deps.userDataDir, `${deps.currentDbPrefix}-${userId}.db`);
        if (await deps.fs.pathExists(targetDbPath)) {
          if (repairingSmokeMigration) {
            await backupTargetDbBeforeSmokeRepair(deps.fs, targetDbPath);
            await copyDbAtomic(deps.fs, sourceDbPath, targetDbPath, {
              replaceExisting: true,
              copyDatabase: deps.copyDatabase,
            });
            copiedSourceDb = path.basename(sourceDbPath);
            deps.log.info(
              'legacy userData migration: replaced smoke DB from %s via %s (previous target backed up)',
              copiedSourceDb,
              sourceDb.strategy,
            );
          } else {
            await cleanupDbTmp(deps.fs, targetDbPath);
            deps.log.info(
              'legacy userData migration: target db already exists, skipping db copy (%s)',
              path.basename(targetDbPath),
            );
          }
        } else {
          await copyDbAtomic(deps.fs, sourceDbPath, targetDbPath, {
            copyDatabase: deps.copyDatabase,
          });
          copiedSourceDb = path.basename(sourceDbPath);
          deps.log.info(
            'legacy userData migration: db copied %s -> %s via %s',
            copiedSourceDb,
            path.basename(targetDbPath),
            sourceDb.strategy,
          );
        }
      }

      let mediaCopied = false;
      const legacyMediaDir = path.join(legacyDir, CINDY_MEDIA_DIR_NAME);
      if (await deps.fs.pathExists(legacyMediaDir)) {
        deps.ui.publishStage?.('media');
        await mergeCopyDir(
          deps.fs,
          legacyMediaDir,
          path.join(deps.userDataDir, CINDY_MEDIA_DIR_NAME),
        );
        mediaCopied = true;
      }

      let dialoguesCopied = false;
      const legacyDialoguesDir = path.join(legacyDir, DIALOGUES_DIR_NAME);
      if (await deps.fs.pathExists(legacyDialoguesDir)) {
        deps.ui.publishStage?.('dialogues');
        await mergeCopyDir(
          deps.fs,
          legacyDialoguesDir,
          path.join(deps.userDataDir, DIALOGUES_DIR_NAME),
          { dirNames: DIALOGUE_SKIP_DIR_NAMES },
        );
        dialoguesCopied = true;
      }

      let browserProfileCopied = false;
      const legacyProfileDir = path.join(
        legacyDir,
        BROWSER_RUNTIME_DIR_NAME,
        BROWSER_PROFILES_SUBDIR,
        LEGACY_BROWSER_PROFILE_NAME,
      );
      if (await deps.fs.pathExists(legacyProfileDir)) {
        deps.ui.publishStage?.('browser');
        await mergeCopyDir(
          deps.fs,
          legacyProfileDir,
          path.join(
            deps.userDataDir,
            BROWSER_RUNTIME_DIR_NAME,
            BROWSER_PROFILES_SUBDIR,
            CURRENT_BROWSER_PROFILE_NAME,
          ),
          {
            dirNames: BROWSER_PROFILE_SKIP_DIR_NAMES,
            filePrefixes: BROWSER_PROFILE_SKIP_FILE_PREFIXES,
          },
        );
        browserProfileCopied = true;
        deps.log.info('legacy userData migration: browser profile copied (XDMaker -> Cindy)');
      }

      const mekaSettingsCopied = await copyFileIfMissing(
        deps.fs,
        path.join(legacyDir, MEKA_SETTINGS_FILE_NAME),
        path.join(deps.userDataDir, MEKA_SETTINGS_FILE_NAME),
      );
      let mekaRolesCopied = false;
      const legacyMekaRolesDir = path.join(legacyDir, MEKA_ROLES_DIR_NAME);
      if (await deps.fs.pathExists(legacyMekaRolesDir)) {
        await mergeCopyDir(
          deps.fs,
          legacyMekaRolesDir,
          path.join(deps.userDataDir, MEKA_ROLES_DIR_NAME),
          { existingFilePolicy: 'preserve' },
        );
        mekaRolesCopied = true;
      }

      await writeMarker(
        deps,
        userId,
        copiedSourceDb,
        mediaCopied,
        dialoguesCopied,
        browserProfileCopied,
        mekaSettingsCopied,
        mekaRolesCopied,
      );
      deps.ui.publish('done');
      return {
        status: 'migrated',
        sourceDb: copiedSourceDb,
        mediaCopied,
        dialoguesCopied,
        browserProfileCopied,
        mekaSettingsCopied,
        mekaRolesCopied,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      deps.log.warn('legacy userData migration failed (will retry next login): %s', message);
      deps.ui.publish('failed');
      return { status: 'failed', error: message };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    deps.log.warn('legacy userData migration aborted: %s', message);
    return { status: 'failed', error: message };
  }
}

const log = createLogger('legacyUserDataMigration');

let currentPhase: LegacyMigrationPhase | null = null;
let currentStage: LegacyMigrationStage | null = null;
const confirmation = createLegacyMigrationConfirmation<Electron.WebFrameMain>();
let confirmed: Promise<void> | null = null;
const observed = new WeakSet<Electron.WebFrameMain>();

function present(win: Electron.BrowserWindow) {
  const frame = win.webContents.mainFrame;
  confirmation.present(frame);
  if (observed.has(frame)) return;
  const forget = () => {
    confirmation.forget(frame);
    dispose();
    observed.delete(frame);
  };
  const dispose = subscribeWebContentsEvents(win.webContents,
    ['destroyed', forget, 'once'],
    ['did-navigate', forget, 'once'],
  );
  observed.add(frame);
}
let inFlight: Promise<LegacyUserDataMigrationResult> | null = null;

let migratedUserId: string | null = null;

export function didMigrateLegacyDataForUser(userId: string | null): boolean {
  return userId !== null && migratedUserId === userId;
}

function broadcastPhase(phase: LegacyMigrationPhase, stage?: LegacyMigrationStage): void {
  if (phase === 'confirm') confirmed = confirmation.begin();
  if (phase === 'done' || phase === 'failed') confirmation.terminal();
  currentPhase = phase;
  currentStage = phase === 'running' ? (stage ?? currentStage) : null;
  const payload = currentStage ? { phase, stage: currentStage } : { phase };
  for (const win of BrowserWindow.getAllWindows()) {
    if (isTrustedAppRendererWindow(win)) {
      present(win);
      win.webContents.send('legacy-migration:state', payload);
    }
  }
}

const realFsDeps: LegacyMigrationFsDeps = {
  pathExists: async (p) => {
    try {
      await fsp.access(p);
      return true;
    } catch {
      return false;
    }
  },
  readFile: (p) => fsp.readFile(p, 'utf8'),
  listDir: async (dir) => {
    try {
      return await fsp.readdir(dir);
    } catch {
      return [];
    }
  },
  listDirEntries: async (dir) => {
    try {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      return await Promise.all(
        entries.map(async (entry) => {
          const reportedSymbolicLink = entry.isSymbolicLink();
          if (reportedSymbolicLink || !entry.isDirectory()) {
            return {
              name: entry.name,
              isDirectory: entry.isDirectory(),
              isSymbolicLink: reportedSymbolicLink,
            };
          }

          const entryPath = path.join(dir, entry.name);
          try {
            const isSymbolicLink = (await fsp.lstat(entryPath)).isSymbolicLink();
            return {
              name: entry.name,
              isDirectory: !isSymbolicLink,
              isSymbolicLink,
            };
          } catch (err) {
            log.warn(
              'legacy userData migration: failed to lstat directory entry, skipping %s: %s',
              entryPath,
              err instanceof Error ? err.message : String(err),
            );
            return { name: entry.name, isDirectory: false, isSymbolicLink: true };
          }
        }),
      );
    } catch {
      return [];
    }
  },
  statSize: async (p) => (await fsp.stat(p)).size,
  copyFile: (src, dest) => fsp.copyFile(src, dest),
  rename: (src, dest) => fsp.rename(src, dest),
  removeIfExists: (p) => fsp.rm(p, { force: true }),
  mkdirp: async (dir) => {
    await fsp.mkdir(dir, { recursive: true });
  },
  writeFile: (p, content) => fsp.writeFile(p, content, 'utf8'),
};

const electronUiDeps: LegacyMigrationUiDeps = {
  publish: (phase) => broadcastPhase(phase),
  publishStage: (stage) => broadcastPhase('running', stage),
  waitForConfirm: () => confirmed ?? Promise.reject(new Error('Migration confirmation unavailable')),
};

export function registerLegacyMigrationIpc(): void {
  onAppSessionInvalidated(() => {
    confirmation.retire();
    currentPhase = null;
    currentStage = null;
  });
  ipcMain.handle('legacy-migration:confirm', event => {
    assertTrustedAppRendererEvent(event);
    if (event.senderFrame && confirmation.confirm(event.senderFrame) === 'dismissed') {
      currentPhase = null;
      currentStage = null;
    }
  });
  ipcMain.handle('legacy-migration:get-state', event => {
    assertTrustedAppRendererEvent(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && currentPhase) present(win);
    return { phase: currentPhase, stage: currentStage };
  });
}

export function shouldSkipLegacyMigrationForDevSandbox(input: {
  isPackaged: boolean;
  envUserDataDir: string | undefined;
}): boolean {
  return !input.isPackaged && Boolean(input.envUserDataDir?.trim());
}

export async function runLegacyUserDataMigrationForUser(user: {
  id: string;
  email: string | null;
}): Promise<void> {
  if (CURRENT_CINDY_REGION !== 'cn') return;
  if (
    shouldSkipLegacyMigrationForDevSandbox({
      isPackaged: app.isPackaged,
      envUserDataDir: process.env.XDT_USER_DATA_DIR,
    })
  ) {
    log.info('legacy userData migration: dev userData override active, skipped');
    return;
  }
  if (inFlight != null) {
    await inFlight;
    return;
  }
  inFlight = runLegacyUserDataMigration(user.id, {
    userDataDir: app.getPath('userData'),
    legacyDirNames: BRAND_IDENTITY.legacyUserDataDirNames,
    legacyDbPrefixes: BRAND_IDENTITY.legacyDbFilePrefixes,
    currentDbPrefix: BRAND_IDENTITY.dbFilePrefix,
    currentUserEmail: user.email,
    fs: realFsDeps,
    copyDatabase: copyDatabaseVerified,
    now: () => new Date(),
    log,
    ui: electronUiDeps,
  });
  try {
    const result = await inFlight;
    if (result.status === 'migrated') migratedUserId = user.id;
  } finally {
    inFlight = null;
  }
}
