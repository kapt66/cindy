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
} from './routerLoginWindow.js';
import { isMainShellWindowUrl } from '../cindy-brain/scheduleSlot.js';
import { isTrustedAppRendererWindow, assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { isRemoteProjectBackend } from './remoteProjectBackend.js';
import { requireObject, requireString, throwIpcError } from '../utils/ipcValidate.js';
import type { MekaP4Settings } from '../../shared/meka-settings.js';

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
let p4Singleton: MekaP4SettingsService | null = null;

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
  if (routerSingleton) return routerSingleton;
  const userDataPath = app.getPath('userData');
  routerSingleton = createMekaRouterService({
    configPath: path.join(userDataPath, 'meka-assistant-settings.json'),
    vault: createEncryptedVault(userDataPath),
    fetchImpl: net.fetch as unknown as FetchLike,
  });
  return routerSingleton;
}

export function getMekaP4SettingsService(): MekaP4SettingsService {
  if (p4Singleton) return p4Singleton;
  p4Singleton = createMekaP4SettingsService({
    configPath: path.join(app.getPath('userData'), 'meka-assistant-settings.json'),
  });
  return p4Singleton;
}

function broadcastP4Settings(settings: MekaP4Settings): MekaP4Settings {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!isTrustedAppRendererWindow(win)) continue;
    try { win.webContents.send(MEKA_SETTINGS_CHANNELS.P4_CHANGED, settings); } catch {}
  }
  return settings;
}

export function registerMekaSettingsIpc(
  service: MekaP4SettingsService = getMekaP4SettingsService(),
): void {
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.GET_P4, (event) => {
    assertTrustedAppRendererEvent(event);
    return service.get();
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.SET_P4_ROOT, async (event, directoryPath: unknown) => {
    assertTrustedAppRendererEvent(event);
    return broadcastP4Settings(await service.setP4RootPath(requireString(directoryPath, 'directoryPath')));
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.SET_LOCAL_SERVER_PATH, async (event, directoryPath: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (directoryPath !== null && typeof directoryPath !== 'string') throwIpcError('INVALID_PARAMS', 'directoryPath must be a string or null');
    return broadcastP4Settings(await service.setLocalServerPath(directoryPath));
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.SET_REMOTE_PROJECT_BACKEND, async (event, backend: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (!isRemoteProjectBackend(backend)) throwIpcError('INVALID_PARAMS', 'Invalid remote project backend');
    return broadcastP4Settings(await service.setRemoteProjectBackend(backend));
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.SET_REVERT_P4_AFTER_SHELVE, async (event, enabled: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (typeof enabled !== 'boolean') throwIpcError('INVALID_PARAMS', 'enabled must be a boolean');
    return broadcastP4Settings(await service.setRevertP4AfterShelve(enabled));
  });

  const router = getMekaRouterService();
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_GET, () => router.getSettings());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_CONNECT, async (_event, input: unknown) => {
    const body = requireObject(input);
    await router.connect(
      requireString(body.routerUrl, 'routerUrl'),
      requireString(body.username, 'username'),
      requireString(body.password, 'password'),
    );
    completeMekaRouterLogin();
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_REGISTER, async (_event, input: unknown) => {
    const body = requireObject(input);
    await router.register(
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
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_DISCONNECT, () => router.disconnect());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_LIST_TOOLS, () => router.listToolsAndRoutes());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_SET_ROUTE, (_event, input: unknown) => {
    const body = requireObject(input);
    if (typeof body.enabled !== 'boolean') throwIpcError('INVALID_PARAMS', 'enabled required');
    return router.setRoute(requireString(body.routeId, 'routeId'), body.enabled);
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.DESIGN_CONNECT, (_event, endpoint: unknown) =>
    router.connectMekaDesign(requireString(endpoint, 'endpoint')),
  );
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.DESIGN_USE_ROUTER, (_event, conflictId: unknown) =>
    router.useMekaDesignFromRouter(requireString(conflictId, 'conflictId')),
  );
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.DESIGN_DISCONNECT, () => router.disconnectMekaDesign());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_LIST_INSTANCES, () => router.listInstances());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_LIST_TEMPLATES, () => router.listTemplates());
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.ROUTER_CREATE_INSTANCE, (_event, input: unknown) => {
    const body = requireObject(input);
    return router.createInstance(
      requireString(body.templateId, 'templateId'),
      requireString(body.name, 'name'),
    );
  });
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.PROJECT_GET_BINDINGS, (_event, projectId: unknown) =>
    router.listProjectBindings(requireString(projectId, 'projectId')),
  );
  ipcMain.handle(MEKA_SETTINGS_CHANNELS.PROJECT_SET_BINDINGS, (_event, input: unknown) => {
    const body = requireObject(input);
    if (
      !Array.isArray(body.instanceIds) ||
      !body.instanceIds.every((id) => typeof id === 'string')
    ) {
      throwIpcError('INVALID_PARAMS', 'instanceIds must be a string array');
    }
    return router.setProjectBindings(requireString(body.projectId, 'projectId'), body.instanceIds);
  });
}
