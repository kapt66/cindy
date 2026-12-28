import path from 'node:path';
import fs from 'node:fs';

import { app, BrowserWindow, ipcMain, net, safeStorage } from 'electron';

import { createMekaP4SettingsService, type MekaP4SettingsService } from './service.js';
import { type FetchLike } from './routerClient.js';
import { createMekaRouterService, type MekaRouterService } from './routerService.js';
import {
  cancelMekaRouterLogin,
  completeMekaRouterLogin,
  markMekaRouterLoginPresented,
  resetMekaRouterLoginWindow,
} from './routerLoginWindow.js';
import {
  activeStableOwnerScopeKey,
  dataOwnerStorageKey,
  getActiveAppSession,
  getActiveDataOwnerPushStamp,
  isAppSessionBoundaryPending,
  onAppSessionStable,
  ownerScopedUserDataPath,
} from '../appSessionState.js';
import { createLogger } from '../logger.js';
import { inspectSettingsJson } from '../maker-host/inspect-settings-json.js';
import { hasLegacyOwnerNamespaceClaim } from '../ownerNamespaceMigration.js';
import { isMainShellWindowUrl } from '../cindy-brain/scheduleSlot.js';
import { isTrustedAppRendererWindow, assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { isRemoteProjectBackend } from './remoteProjectBackend.js';
import { requireObject, requireString, throwIpcError } from '../utils/ipcValidate.js';
import { createIpcError } from '../../shared/ipc-errors.js';
import type { DataOwnerPushStamp } from '../../shared/dataOwnerPush.js';
import type { MekaP4Settings } from '../../shared/meka-settings.js';

const log = createLogger('meka-settings/ipc');
const MEKA_SETTINGS_FILE = 'meka-assistant-settings.json';
const MEKA_WORKSPACE_PATHS_FILE = 'meka-workspace-paths.json';
const MEKA_SETTINGS_LEGACY_OWNER_MARKER = 'meka-settings-legacy-owner.json';
const MEKA_LOCAL_PATH_FIELDS = [
  'p4RootPath',
  'localServerPath',
  'subfolders',
  'revertP4AfterShelve',
] as const;
const MEKA_LEGACY_SECRET_KEYS = [
  'meka.router.sessionToken',
  'meka.router.clientKey',
  'meka.router.password',
  'meka.mekadesign.url',
] as const;
const MEKA_LEGACY_MIGRATION_FILES: readonly string[] = [
  MEKA_SETTINGS_FILE,
  ...MEKA_LEGACY_SECRET_KEYS.flatMap((key) => [`${key}.enc`, `${key}.plain`]),
];

export const MEKA_SETTINGS_CHANNELS = {
  GET_P4: 'meka-settings:get-p4',
  SET_P4_ROOT: 'meka-settings:set-p4-root',
  SET_LOCAL_SERVER_PATH: 'meka-settings:set-local-server-path',
  SET_REVERT_P4_AFTER_SHELVE: 'meka-settings:set-revert-p4-after-shelve',
  P4_CHANGED: 'meka-settings:p4-changed',
  SET_REMOTE_PROJECT_BACKEND: 'meka:settings:set-remote-project-backend',
  ROUTER_GET: 'meka-settings:router:get',
  ROUTER_CONNECT: 'meka-settings:router:connect',
  ROUTER_REGISTER: 'meka-settings:router:register',
  ROUTER_LOGIN_STATE: 'meka-settings:router:login-state',
  ROUTER_DISCONNECT: 'meka-settings:router:disconnect',
  ROUTER_LIST_TOOLS: 'meka-settings:router:list-tools',
  ROUTER_SET_ROUTE: 'meka-settings:router:set-route',
  DESIGN_CONNECT: 'meka-settings:design:connect',
  DESIGN_USE_ROUTER: 'meka-settings:design:use-router',
  DESIGN_DISCONNECT: 'meka-settings:design:disconnect',
  ROUTER_LIST_INSTANCES: 'meka-settings:router:list-instances',
  ROUTER_LIST_TEMPLATES: 'meka-settings:router:list-templates',
  ROUTER_CREATE_INSTANCE: 'meka-settings:router:create-instance',
  PROJECT_GET_BINDINGS: 'meka-settings:project:get-bindings',
  PROJECT_SET_BINDINGS: 'meka-settings:project:set-bindings',
} as const;

let routerSingleton: MekaRouterService | null = null;
let routerScopeKey: string | null = null;
let p4Singleton: MekaP4SettingsService | null = null;
let p4ScopeKey: string | null = null;
let stopStableP4Broadcast: (() => void) | null = null;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function extractMachineLocalPathPayload(raw: Record<string, unknown>): Record<string, unknown> | null {
  let hasField = false;
  const payload: Record<string, unknown> = { schemaVersion: 1 };
  for (const field of MEKA_LOCAL_PATH_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(raw, field) && raw[field] !== undefined) {
      payload[field] = raw[field];
      hasField = true;
    }
  }
  return hasField ? payload : null;
}

function backfillMachineWorkspacePathsIfNeeded(
  userDataDir: string,
  currentOwnerScopedDir: string | null,
): void {
  const targetPath = path.join(userDataDir, MEKA_WORKSPACE_PATHS_FILE);
  if (fs.existsSync(targetPath)) return;

  const candidates: string[] = [];
  const pushCandidate = (candidatePath: string | null) => {
    if (!candidatePath) return;
    const resolved = path.resolve(candidatePath);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  };

  if (currentOwnerScopedDir) {
    pushCandidate(path.join(currentOwnerScopedDir, MEKA_SETTINGS_FILE));
  }
  const legacyOwnerKey = readLegacyMekaSettingsOwnerKey(userDataDir);
  if (typeof legacyOwnerKey === 'string' && legacyOwnerKey) {
    pushCandidate(path.join(userDataDir, 'owners', legacyOwnerKey, MEKA_SETTINGS_FILE));
  }
  pushCandidate(path.join(userDataDir, MEKA_SETTINGS_FILE));

  for (const candidatePath of candidates) {
    if (!fs.existsSync(candidatePath)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(candidatePath, 'utf-8'));
    } catch {
      continue;
    }
    if (!isPlainRecord(parsed)) continue;
    const payload = extractMachineLocalPathPayload(parsed);
    if (!payload) continue;
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2), {
        encoding: 'utf-8',
        flag: 'wx',
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        log.warn('failed to backfill machine Meka workspace paths', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return;
  }
}

function createUnavailableMekaRouterService(): MekaRouterService {
  const failWrite = (): never => {
    throw createIpcError('PRECONDITION_FAILED', 'Account session is not ready');
  };
  return createMekaRouterService({
    configPath: path.join(app.getPath('userData'), '__unavailable-meka-router__.json'),
    readFile: async () => null,
    writeFile: async () => failWrite(),
    mkdir: async () => failWrite(),
    rename: async () => failWrite(),
    unlink: async () => undefined,
    vault: {
      read: () => null,
      store: () => failWrite(),
      remove: () => undefined,
    },
    fetchImpl: net.fetch as unknown as FetchLike,
  });
}

function assertStableAccountSession(): void {
  if (activeStableOwnerScopeKey() === null) {
    throwIpcError('PRECONDITION_FAILED', 'Account session is not ready');
  }
}

function readLegacyMekaSettingsOwnerKey(userDataPath: string): string | null | undefined {
  const result = inspectSettingsJson(
    path.join(userDataPath, MEKA_SETTINGS_LEGACY_OWNER_MARKER),
    (raw) => raw.ownerKey,
    4096,
  );
  if (result.status !== 'ready') {
    log.warn('invalid Meka settings legacy owner marker; refusing legacy migration');
    return null;
  }
  if (result.missing) return undefined;
  return typeof result.value === 'string' && result.value ? result.value : null;
}

function claimLegacyMekaSettingsOwnership(
  userDataPath: string,
  ownerKey: string,
  dataOwnerId: string,
): boolean {
  if (!hasLegacyOwnerNamespaceClaim(dataOwnerId)) return false;
  const existing = readLegacyMekaSettingsOwnerKey(userDataPath);
  if (existing !== undefined) return existing === ownerKey;
  const markerPath = path.join(userDataPath, MEKA_SETTINGS_LEGACY_OWNER_MARKER);
  try {
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    fs.writeFileSync(markerPath, JSON.stringify({ ownerKey }, null, 2), {
      encoding: 'utf-8',
      flag: 'wx',
    });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      return readLegacyMekaSettingsOwnerKey(userDataPath) === ownerKey;
    }
    log.warn('failed to claim Meka settings legacy storage', {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

function migrateLegacyMekaSettingsIfClaimed(scopedDir: string): void {
  if (isAppSessionBoundaryPending()) return;
  const session = getActiveAppSession();
  if (session.mode !== 'cloud' || !session.dataOwnerId) return;
  if (!hasLegacyOwnerNamespaceClaim(session.dataOwnerId)) return;
  const userDataDir = app.getPath('userData');
  if (path.resolve(scopedDir) === path.resolve(userDataDir)) return;
  const presentLegacyFiles = MEKA_LEGACY_MIGRATION_FILES.filter((fileName) =>
    fs.existsSync(path.join(userDataDir, fileName)),
  );
  if (presentLegacyFiles.length === 0) return;
  const ownerKey = dataOwnerStorageKey(session.dataOwnerId);
  if (!claimLegacyMekaSettingsOwnership(userDataDir, ownerKey, session.dataOwnerId)) return;
  try {
    fs.mkdirSync(scopedDir, { recursive: true });
  } catch (err) {
    log.warn('failed to prepare owner-scoped Meka settings directory', {
      ownerKey,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  for (const fileName of presentLegacyFiles) {
    const legacyPath = path.join(userDataDir, fileName);
    const scopedPath = path.join(scopedDir, fileName);
    try {
      if (!fs.existsSync(legacyPath)) continue;
      if (!fs.existsSync(scopedPath)) {
        try {
          fs.renameSync(legacyPath, scopedPath);
        } catch (renameErr) {
          if ((renameErr as NodeJS.ErrnoException).code !== 'EXDEV') throw renameErr;
          fs.copyFileSync(legacyPath, scopedPath, fs.constants.COPYFILE_EXCL);
          fs.unlinkSync(legacyPath);
        }
      } else {
        fs.unlinkSync(legacyPath);
      }
    } catch (err) {
      log.warn('failed to migrate legacy Meka settings file', {
        ownerKey,
        fileName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

function resolveMekaSettingsScopedDir(): string {
  const scopedDir = path.dirname(ownerScopedUserDataPath(MEKA_SETTINGS_FILE));
  migrateLegacyMekaSettingsIfClaimed(scopedDir);
  return scopedDir;
}

function createEncryptedVault(userDataPath: string) {
  const secretPath = (key: string, extension: 'enc' | 'plain') =>
    path.join(userDataPath, `${key}.${extension}`);
  return {
    read(key: string): string | null {
      if (!safeStorage.isEncryptionAvailable()) return null;
      try {
        const encrypted = fs.readFileSync(secretPath(key, 'enc'));
        return safeStorage.decryptString(encrypted);
      } catch {
        try {
          const plainPath = secretPath(key, 'plain');
          const value = fs.readFileSync(plainPath, 'utf8');
          if (!value) return null;
          fs.writeFileSync(secretPath(key, 'enc'), safeStorage.encryptString(value));
          fs.unlinkSync(plainPath);
          return value;
        } catch {
          return null;
        }
      }
    },
    store(key: string, value: string): void {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error(
          'OS credential encryption is unavailable; MCPRouter credentials were not saved',
        );
      }
      fs.mkdirSync(userDataPath, { recursive: true });
      fs.writeFileSync(secretPath(key, 'enc'), safeStorage.encryptString(value));
      try {
        fs.unlinkSync(secretPath(key, 'plain'));
      } catch {
      }
    },
    remove(key: string): void {
      for (const extension of ['enc', 'plain'] as const) {
        try {
          fs.unlinkSync(secretPath(key, extension));
        } catch {
        }
      }
    },
  };
}

export function getMekaRouterService(): MekaRouterService {
  const stableScope = activeStableOwnerScopeKey();
  if (!stableScope) {
    return createUnavailableMekaRouterService();
  }
  if (routerSingleton && routerScopeKey === stableScope) return routerSingleton;
  const scopedDir = resolveMekaSettingsScopedDir();
  routerSingleton = createMekaRouterService({
    configPath: path.join(scopedDir, MEKA_SETTINGS_FILE),
    vault: createEncryptedVault(scopedDir),
    fetchImpl: net.fetch as unknown as FetchLike,
  });
  routerScopeKey = stableScope;
  return routerSingleton;
}

export function getMekaP4SettingsService(): MekaP4SettingsService {
  const stableScope = activeStableOwnerScopeKey();
  const userDataDir = app.getPath('userData');
  const workspacePathsFile = path.join(userDataDir, MEKA_WORKSPACE_PATHS_FILE);
  if (!stableScope) {
    backfillMachineWorkspacePathsIfNeeded(userDataDir, null);
    return createMekaP4SettingsService({
      configPath: workspacePathsFile,
      accountConfigPath: () => null,
      isAccountReadable: () => false,
      isAccountWritable: () => false,
    });
  }
  if (p4Singleton && p4ScopeKey === stableScope) return p4Singleton;
  const scopedDir = resolveMekaSettingsScopedDir();
  backfillMachineWorkspacePathsIfNeeded(userDataDir, scopedDir);
  p4Singleton = createMekaP4SettingsService({
    configPath: workspacePathsFile,
    accountConfigPath: path.join(scopedDir, MEKA_SETTINGS_FILE),
    isAccountReadable: () => activeStableOwnerScopeKey() === stableScope,
    isAccountWritable: () => activeStableOwnerScopeKey() === stableScope,
  });
  p4ScopeKey = stableScope;
  return p4Singleton;
}

export function disposeMekaSettingsServices(): void {
  routerSingleton = null;
  routerScopeKey = null;
  p4Singleton = null;
  p4ScopeKey = null;
  resetMekaRouterLoginWindow();
}

function broadcastP4Settings(
  settings: MekaP4Settings,
  ownerStamp: DataOwnerPushStamp = getActiveDataOwnerPushStamp(),
): MekaP4Settings {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!isTrustedAppRendererWindow(win)) continue;
    try {
      win.webContents.send(MEKA_SETTINGS_CHANNELS.P4_CHANGED, settings, ownerStamp);
    } catch {
    }
  }
  return settings;
}

export function registerMekaSettingsIpc(
  serviceOverride?: MekaP4SettingsService,
): void {
  const resolveP4 = () => serviceOverride ?? getMekaP4SettingsService();
  const resolveRouter = () => {
    assertStableAccountSession();
    return getMekaRouterService();
  };

  stopStableP4Broadcast?.();
  stopStableP4Broadcast = onAppSessionStable(() => {
    const stableScope = activeStableOwnerScopeKey();
    if (!stableScope) return;
    const ownerStamp = getActiveDataOwnerPushStamp();
    void resolveP4()
      .get()
      .then((settings) => {
        if (activeStableOwnerScopeKey() !== stableScope) return;
        broadcastP4Settings(settings, ownerStamp);
      })
      .catch((err) => {
        log.warn('failed to broadcast Meka P4 settings after session stabilized', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
  });

  ipcMain.handle(MEKA_SETTINGS_CHANNELS.GET_P4, (event) => {
    assertTrustedAppRendererEvent(event);
    return resolveP4().get();
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.SET_P4_ROOT, async (event, directoryPath: unknown) => {
    assertTrustedAppRendererEvent(event);
    const ownerStamp = getActiveDataOwnerPushStamp();
    return broadcastP4Settings(
      await resolveP4().setP4RootPath(requireString(directoryPath, 'directoryPath')),
      ownerStamp,
    );
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.SET_LOCAL_SERVER_PATH, async (event, directoryPath: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (directoryPath !== null && typeof directoryPath !== 'string') throwIpcError('INVALID_PARAMS', 'directoryPath must be a string or null');
    const ownerStamp = getActiveDataOwnerPushStamp();
    return broadcastP4Settings(await resolveP4().setLocalServerPath(directoryPath), ownerStamp);
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.SET_REMOTE_PROJECT_BACKEND, async (event, backend: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (!isRemoteProjectBackend(backend)) throwIpcError('INVALID_PARAMS', 'Invalid remote project backend');
    const stableScope = activeStableOwnerScopeKey();
    const ownerStamp = getActiveDataOwnerPushStamp();
    const updated = await resolveP4().setRemoteProjectBackend(backend);
    if (stableScope !== null && activeStableOwnerScopeKey() !== stableScope) {
      return updated;
    }
    return broadcastP4Settings(updated, ownerStamp);
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.SET_REVERT_P4_AFTER_SHELVE, async (event, enabled: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (typeof enabled !== 'boolean') throwIpcError('INVALID_PARAMS', 'enabled must be a boolean');
    const ownerStamp = getActiveDataOwnerPushStamp();
    return broadcastP4Settings(await resolveP4().setRevertP4AfterShelve(enabled), ownerStamp);
  });

  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_GET, () => resolveRouter().getSettings());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_CONNECT, async (_event, input: unknown) => {
    const body = requireObject(input);
    await resolveRouter().connect(
      requireString(body.routerUrl, 'routerUrl'),
      requireString(body.username, 'username'),
      requireString(body.password, 'password'),
    );
    completeMekaRouterLogin();
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_REGISTER, async (_event, input: unknown) => {
    const body = requireObject(input);
    await resolveRouter().register(
      requireString(body.routerUrl, 'routerUrl'),
      requireString(body.username, 'username'),
      requireString(body.password, 'password'),
    );
    completeMekaRouterLogin();
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_LOGIN_STATE, (event, input: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (
      !isTrustedAppRendererWindow(win) ||
      !win ||
      !isMainShellWindowUrl(win.webContents.getURL())
    ) {
      throwIpcError('PERMISSION_DENIED', 'MCPRouter login state requires the main Cindy window');
    }
    const body = requireObject(input);
    const requestId = requireString(body.requestId, 'requestId');
    if (body.state === 'presented') {
      return markMekaRouterLoginPresented(requestId);
    }
    if (body.state === 'cancelled') {
      return cancelMekaRouterLogin(requestId);
    }
    throwIpcError('INVALID_PARAMS', 'state must be presented or cancelled');
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_DISCONNECT, () => resolveRouter().disconnect());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_LIST_TOOLS, () => resolveRouter().listToolsAndRoutes());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_SET_ROUTE, (_event, input: unknown) => {
    const body = requireObject(input);
    if (typeof body.enabled !== 'boolean') throwIpcError('INVALID_PARAMS', 'enabled required');
    return resolveRouter().setRoute(requireString(body.routeId, 'routeId'), body.enabled);
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.DESIGN_CONNECT, (_event, endpoint: unknown) =>
    resolveRouter().connectMekaDesign(requireString(endpoint, 'endpoint')),
  );
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.DESIGN_USE_ROUTER, (_event, conflictId: unknown) =>
    resolveRouter().useMekaDesignFromRouter(requireString(conflictId, 'conflictId')),
  );
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.DESIGN_DISCONNECT, () => resolveRouter().disconnectMekaDesign());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_LIST_INSTANCES, () => resolveRouter().listInstances());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_LIST_TEMPLATES, () => resolveRouter().listTemplates());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_CREATE_INSTANCE, (_event, input: unknown) => {
    const body = requireObject(input);
    return resolveRouter().createInstance(
      requireString(body.templateId, 'templateId'),
      requireString(body.name, 'name'),
    );
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.PROJECT_GET_BINDINGS, (_event, projectId: unknown) =>
    resolveRouter().listProjectBindings(requireString(projectId, 'projectId')),
  );
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.PROJECT_SET_BINDINGS, (_event, input: unknown) => {
    const body = requireObject(input);
    if (
      !Array.isArray(body.instanceIds) ||
      !body.instanceIds.every((id) => typeof id === 'string')
    ) {
      throwIpcError('INVALID_PARAMS', 'instanceIds must be a string array');
    }
    return resolveRouter().setProjectBindings(requireString(body.projectId, 'projectId'), body.instanceIds);
  });
}
