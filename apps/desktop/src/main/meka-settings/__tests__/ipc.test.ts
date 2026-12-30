import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MekaP4Settings } from '../../../shared/meka-settings.js';
import { createIpcError } from '../../../shared/ipc-errors.js';
import {
  disposeMekaSettingsServices,
  getMekaP4SettingsService,
  getMekaRouterService,
  MEKA_SETTINGS_CHANNELS,
  registerMekaSettingsIpc,
} from '../ipc.js';

const ports = vi.hoisted(() => ({
  userDataDir: '/user-data',
  scopeKey: 'cloud:owner-a:1',
  session: { mode: 'cloud' as 'cloud' | 'local' | 'signed-out', dataOwnerId: 'owner-a' as string | null, generation: 1 },
  boundaryPending: false,
  claimedOwnerId: null as string | null,
  ownerScopedCalls: 0,
  stableListeners: new Set<() => void>(),
  getAllWindows: vi.fn(),
  handle: vi.fn<(channel: string, handler: (event: IpcMainInvokeEvent, value?: unknown) => unknown) => void>(),
  assertTrustedAppRendererEvent: vi.fn(),
  isTrustedAppRendererWindow: vi.fn(),
  resetMekaRouterLoginWindow: vi.fn(),
  createMekaRouterService: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => ports.userDataDir },
  net: { fetch: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8').replace(/^enc:/, ''),
  },
  BrowserWindow: { getAllWindows: ports.getAllWindows },
  ipcMain: { handle: ports.handle },
}));
vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: ports.assertTrustedAppRendererEvent,
  isTrustedAppRendererWindow: ports.isTrustedAppRendererWindow,
}));
vi.mock('../../cindy-brain/scheduleSlot.js', () => ({ isMainShellWindowUrl: vi.fn() }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => ports.scopeKey,
  activeStableOwnerScopeKey: () => {
    if (ports.boundaryPending) return null;
    if (ports.session.mode === 'signed-out') return null;
    if (ports.session.mode === 'cloud' && !ports.session.dataOwnerId) return null;
    return ports.scopeKey;
  },
  dataOwnerStorageKey: (ownerId: string) => `key-${ownerId}`,
  getActiveAppSession: () => ({ ...ports.session }),
  getActiveDataOwnerPushStamp: () => ({
    dataOwnerId: ports.session.dataOwnerId,
    ownerGeneration: ports.session.generation,
  }),
  isAppSessionBoundaryPending: () => ports.boundaryPending,
  onAppSessionStable: (listener: () => void) => {
    ports.stableListeners.add(listener);
    return () => {
      ports.stableListeners.delete(listener);
    };
  },
  ownerScopedUserDataPath: (...parts: string[]) => {
    ports.ownerScopedCalls += 1;
    return path.join(ports.userDataDir, 'owners', ports.session.dataOwnerId ?? 'none', ...parts);
  },
}));
vi.mock('../../ownerNamespaceMigration.js', () => ({
  hasLegacyOwnerNamespaceClaim: (ownerId: string) => ports.claimedOwnerId === ownerId,
}));
vi.mock('../routerLoginWindow.js', () => ({
  cancelMekaRouterLogin: vi.fn(),
  completeMekaRouterLogin: vi.fn(),
  markMekaRouterLoginPresented: vi.fn(),
  resetMekaRouterLoginWindow: ports.resetMekaRouterLoginWindow,
}));
vi.mock('../routerService.js', () => ({
  createMekaRouterService: (...args: unknown[]) => ports.createMekaRouterService(...args),
}));

const tempDirs: string[] = [];

function createTempUserData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meka-settings-ipc-'));
  tempDirs.push(dir);
  ports.userDataDir = dir;
  return dir;
}

const trusted = {} as IpcMainInvokeEvent;
const untrusted = {} as IpcMainInvokeEvent;
const view: MekaP4Settings = { p4RootPath: null, localServerPath: null, subfolders: [], extraDirs: [],
  revertP4AfterShelve: true, readOnlyBecauseFutureSchema: false, remoteProjectBackend: 'psb', remoteProjectBackendSource: 'default' };

function setup() {
  const windows = [true, true, false].map(isTrusted => ({ isTrusted, webContents: { send: vi.fn() } }));
  ports.getAllWindows.mockReturnValue(windows);
  ports.isTrustedAppRendererWindow.mockImplementation(win => win.isTrusted);
  ports.assertTrustedAppRendererEvent.mockImplementation(event => {
    if (event !== trusted) throw createIpcError('PERMISSION_DENIED', 'Untrusted renderer');
  });
  const service = {
    get: vi.fn(async () => view),
    setRevertP4AfterShelve: vi.fn(async (revertP4AfterShelve: boolean) => ({ ...view, revertP4AfterShelve })),
    setP4RootPath: vi.fn(async (p4RootPath: string) => ({ ...view, p4RootPath })),
    setLocalServerPath: vi.fn(async (localServerPath: string | null) => ({ ...view, localServerPath })),
    setRemoteProjectBackend: vi.fn(async (remoteProjectBackend: 'psb' | 'mcpr') => ({ ...view, remoteProjectBackend })),
    getRemoteProjectBackend: vi.fn(async () => view.remoteProjectBackend),
  };
  registerMekaSettingsIpc(service);
  const invoke = async (channel: string, event: IpcMainInvokeEvent, value?: unknown) => {
    const entry = [...ports.handle.mock.calls].reverse().find(([registered]) => registered === channel);
    if (!entry) throw new Error('Missing test handler ' + channel);
    return entry[1](event, value);
  };
  return { windows, service, invoke };
}

beforeEach(() => {
  vi.clearAllMocks();
  ports.userDataDir = '/user-data';
  ports.scopeKey = 'cloud:owner-a:1';
  ports.session = { mode: 'cloud', dataOwnerId: 'owner-a', generation: 1 };
  ports.boundaryPending = false;
  ports.claimedOwnerId = null;
  ports.ownerScopedCalls = 0;
  ports.stableListeners.clear();
  ports.createMekaRouterService.mockImplementation((opts: { configPath: string; beforeAccess?: () => void; vault: { read: (key: string) => string | null } }) => ({
    configPath: opts.configPath,
    vault: { read: (key: string) => {
      opts.beforeAccess?.();
      return opts.vault.read(key);
    } },
    getSettings: vi.fn(async () => ({ configPath: opts.configPath })),
  }));
  disposeMekaSettingsServices();
  ports.resetMekaRouterLoginWindow.mockClear();
});

afterEach(() => {
  disposeMekaSettingsServices();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('broadcasts the returned settings to every trusted window after each successful mutation', async () => {
  const { invoke, windows, service } = setup();
  const actions = [
    [MEKA_SETTINGS_CHANNELS.SET_P4_ROOT, 'C:\\P4', { p4RootPath: 'C:\\P4' }],
    [MEKA_SETTINGS_CHANNELS.SET_LOCAL_SERVER_PATH, 'C:\\GameServer', { localServerPath: 'C:\\GameServer' }],
    [MEKA_SETTINGS_CHANNELS.SET_LOCAL_SERVER_PATH, null, { localServerPath: null }],
    [MEKA_SETTINGS_CHANNELS.SET_REMOTE_PROJECT_BACKEND, 'mcpr', { remoteProjectBackend: 'mcpr' }],
    [MEKA_SETTINGS_CHANNELS.SET_REVERT_P4_AFTER_SHELVE, false, { revertP4AfterShelve: false }],
  ] as const;
  for (const [index, [channel, input, fields]] of actions.entries()) {
    const result = await invoke(channel, trusted, input);
    expect(result).toEqual({ ...view, ...fields });
    for (const win of windows.slice(0, 2)) {
      expect(win.webContents.send).toHaveBeenNthCalledWith(
        index + 1,
        'meka-settings:p4-changed',
        result,
        { dataOwnerId: 'owner-a', ownerGeneration: 1 },
      );
    }
  }
  expect(windows[2].webContents.send).not.toHaveBeenCalled();
  expect(service.setLocalServerPath.mock.calls).toEqual([['C:\\GameServer'], [null]]);
});

it('requires trusted senders for reading settings and writing any of the three preferences', async () => {
  const { invoke, windows, service } = setup();
  const actions = [[MEKA_SETTINGS_CHANNELS.GET_P4], [MEKA_SETTINGS_CHANNELS.SET_P4_ROOT, 'C:\\P4'],
    [MEKA_SETTINGS_CHANNELS.SET_LOCAL_SERVER_PATH, null], [MEKA_SETTINGS_CHANNELS.SET_REMOTE_PROJECT_BACKEND, 'mcpr'],
    [MEKA_SETTINGS_CHANNELS.SET_REVERT_P4_AFTER_SHELVE, false]] as const;
  for (const [channel, input] of actions) {
    await expect(invoke(channel, untrusted, input)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  }
  for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  for (const win of windows) expect(win.webContents.send).not.toHaveBeenCalled();
});

it('rejects invalid payloads and publishes nothing after a failed write or a read', async () => {
  const { invoke, windows, service } = setup();
  for (const input of [undefined, 4, {}, ['C:\\GameServer']]) {
    await expect(invoke(MEKA_SETTINGS_CHANNELS.SET_LOCAL_SERVER_PATH, trusted, input)).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  }
  expect(service.setLocalServerPath).not.toHaveBeenCalled();
  await expect(invoke(MEKA_SETTINGS_CHANNELS.SET_REVERT_P4_AFTER_SHELVE, trusted, 'false')).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  service.setLocalServerPath.mockRejectedValueOnce(new Error('Write failed'));
  await expect(invoke(MEKA_SETTINGS_CHANNELS.SET_LOCAL_SERVER_PATH, trusted, null)).rejects.toThrow('Write failed');
  await expect(invoke(MEKA_SETTINGS_CHANNELS.GET_P4, trusted)).resolves.toEqual(view);
  for (const win of windows) expect(win.webContents.send).not.toHaveBeenCalled();
});

it('resolves P4 and Router singletons dynamically per IPC call across account switches without re-registering IPC', async () => {
  const userDataDir = createTempUserData();
  ports.assertTrustedAppRendererEvent.mockImplementation(() => undefined);
  registerMekaSettingsIpc();
  const invoke = async (channel: string, value?: unknown) => {
    const entry = [...ports.handle.mock.calls].reverse().find(([registered]) => registered === channel);
    if (!entry) throw new Error('Missing test handler ' + channel);
    return entry[1](trusted, value);
  };

  ports.session = { mode: 'cloud', dataOwnerId: 'owner-a', generation: 1 };
  ports.scopeKey = 'cloud:owner-a:1';
  const routerA = (await invoke(MEKA_SETTINGS_CHANNELS.ROUTER_GET)) as { configPath: string };
  expect(routerA.configPath).toBe(path.join(userDataDir, 'owners', 'owner-a', 'meka-assistant-settings.json'));
  const p4A = getMekaP4SettingsService();

  ports.session = { mode: 'cloud', dataOwnerId: 'owner-b', generation: 2 };
  ports.scopeKey = 'cloud:owner-b:2';
  const routerB = (await invoke(MEKA_SETTINGS_CHANNELS.ROUTER_GET)) as { configPath: string };
  expect(routerB.configPath).toBe(path.join(userDataDir, 'owners', 'owner-b', 'meka-assistant-settings.json'));
  const p4B = getMekaP4SettingsService();
  expect(p4B).not.toBe(p4A);
  expect(ports.createMekaRouterService).toHaveBeenCalledTimes(2);
});

it('migrates legacy settings and all four credential pairs exclusively for the claimed owner and keeps another account isolated', () => {
  const userDataDir = createTempUserData();
  const legacyFiles: Record<string, string> = {
    'meka-assistant-settings.json': JSON.stringify({ routerUrl: 'https://legacy.router' }),
    'meka.router.sessionToken.enc': 'enc:token-a',
    'meka.router.clientKey.enc': 'enc:client-a',
    'meka.router.password.plain': 'plain-pass-a',
    'meka.mekadesign.url.enc': 'enc:https://design.a',
  };
  for (const [name, content] of Object.entries(legacyFiles)) {
    fs.writeFileSync(path.join(userDataDir, name), content, 'utf8');
  }

  ports.claimedOwnerId = 'owner-a';
  fs.writeFileSync(path.join(userDataDir, '.owner-namespace-claim-v1.json'),
    JSON.stringify({ version: 1, ownerKey: 'key-owner-a', complete: true }));
  ports.session = { mode: 'cloud', dataOwnerId: 'owner-b', generation: 1 };
  ports.scopeKey = 'cloud:owner-b:1';
  const routerB = getMekaRouterService() as unknown as { vault: { read: (k: string) => string | null } };
  expect(routerB.vault.read('meka.router.sessionToken')).toBeNull();
  expect(fs.existsSync(path.join(userDataDir, 'meka.router.sessionToken.enc'))).toBe(true);
  expect(fs.existsSync(path.join(userDataDir, 'meka-settings-legacy-owner.json'))).toBe(false);

  ports.session = { mode: 'cloud', dataOwnerId: 'owner-a', generation: 2 };
  ports.scopeKey = 'cloud:owner-a:2';
  const ownerADir = path.join(userDataDir, 'owners', 'owner-a');

  const routerA = getMekaRouterService() as unknown as { vault: { read: (k: string) => string | null } };
  expect(routerA.vault.read('meka.router.sessionToken')).toBe('token-a');
  expect(routerA.vault.read('meka.router.clientKey')).toBe('client-a');
  expect(routerA.vault.read('meka.router.password')).toBe('plain-pass-a');
  expect(routerA.vault.read('meka.mekadesign.url')).toBe('https://design.a');
  expect(fs.existsSync(path.join(ownerADir, 'meka-assistant-settings.json'))).toBe(true);
  for (const name of Object.keys(legacyFiles)) {
    expect(fs.existsSync(path.join(userDataDir, name))).toBe(false);
  }
  const marker = JSON.parse(fs.readFileSync(path.join(userDataDir, 'meka-settings-legacy-owner.json'), 'utf8'));
  expect(marker).toEqual({ ownerKey: 'key-owner-a', migrationStarted: true, designMigrationStarted: true });

  ports.session = { mode: 'cloud', dataOwnerId: 'owner-b', generation: 3 };
  ports.scopeKey = 'cloud:owner-b:3';
  const routerBAgain = getMekaRouterService() as unknown as { vault: { read: (k: string) => string | null } };
  expect(routerBAgain.vault.read('meka.router.sessionToken')).toBeNull();
  expect(routerBAgain.vault.read('meka.router.clientKey')).toBeNull();
  expect(routerBAgain.vault.read('meka.router.password')).toBeNull();
  expect(routerBAgain.vault.read('meka.mekadesign.url')).toBeNull();
});

it('disposes cached singletons and resets any pending router login window', () => {
  createTempUserData();
  const firstRouter = getMekaRouterService();
  const firstP4 = getMekaP4SettingsService();
  disposeMekaSettingsServices();

  expect(ports.resetMekaRouterLoginWindow).toHaveBeenCalledOnce();
  expect(getMekaRouterService()).not.toBe(firstRouter);
  expect(getMekaP4SettingsService()).not.toBe(firstP4);
});

it('falls back to copy and unlink when legacy migration hits EXDEV across volumes and keeps source on other errors', () => {
  const userDataDir = createTempUserData();
  fs.writeFileSync(path.join(userDataDir, 'meka.router.sessionToken.enc'), 'enc:cross-vol-token', 'utf8');
  fs.writeFileSync(path.join(userDataDir, 'meka.router.clientKey.enc'), 'enc:locked-key', 'utf8');
  fs.writeFileSync(path.join(userDataDir, 'meka-assistant-settings.json'),
    JSON.stringify({ routerUrl: 'https://legacy.router', routerUsername: 'fixture-user' }));

  const renameSync = fs.renameSync;
  const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((src, dest) => {
    const fileName = path.basename(String(src));
    if (fileName !== 'meka.router.sessionToken.enc' && fileName !== 'meka.router.clientKey.enc') {
      return renameSync(src, dest);
    }
    const code = fileName === 'meka.router.sessionToken.enc' ? 'EXDEV' : 'EACCES';
    throw Object.assign(new Error(code), { code });
  });

  try {
    ports.claimedOwnerId = 'owner-a';
    ports.session = { mode: 'cloud', dataOwnerId: 'owner-a', generation: 1 };
    ports.scopeKey = 'cloud:owner-a:1';

    const routerA = getMekaRouterService() as unknown as { vault: { read: (k: string) => string | null } };
    expect(() => routerA.vault.read('meka.router.sessionToken')).toThrow(/could not migrate/);
    expect(fs.existsSync(path.join(userDataDir, 'meka.router.sessionToken.enc'))).toBe(false);
    expect(fs.existsSync(path.join(userDataDir, 'owners', 'owner-a', 'meka.router.sessionToken.enc'))).toBe(true);

    expect(fs.existsSync(path.join(userDataDir, 'meka.router.clientKey.enc'))).toBe(true);
    renameSpy.mockRestore();
    expect(routerA.vault.read('meka.router.sessionToken')).toBe('cross-vol-token');
    expect(routerA.vault.read('meka.router.clientKey')).toBe('locked-key');
  } finally {
    renameSpy.mockRestore();
  }
});

it('detects JSON-first partial upgrades without importing their unmatched Router credentials', async () => {
  const dir = createTempUserData();
  const scoped = path.join(dir, 'owners', 'owner-a');
  fs.mkdirSync(scoped, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meka-settings-legacy-owner.json'), JSON.stringify({ ownerKey: 'key-owner-a' }));
  fs.writeFileSync(path.join(scoped, 'meka-assistant-settings.json'),
    JSON.stringify({ routerUrl: 'https://legacy.router', routerUsername: 'fixture-user' }));
  const password = 'meka.router.password.enc';
  fs.writeFileSync(path.join(dir, password), 'enc:legacy');
  ports.claimedOwnerId = 'owner-a';
  const actual = await vi.importActual<typeof import('../routerService.js')>('../routerService.js');
  ports.createMekaRouterService.mockImplementation(actual.createMekaRouterService);
  const service = getMekaRouterService();
  await expect(service.getSettings()).resolves.toMatchObject({ connectionUnavailable: 'legacy-reconnect-required' });
  await expect(service.getPluginCapabilityStatus()).resolves.toMatchObject({ remote: 'unavailable' });
  expect(fs.existsSync(path.join(scoped, password))).toBe(false);
  expect(fs.readFileSync(path.join(dir, password), 'utf8')).toBe('enc:legacy');
});

it('keeps an explicit MekaDesign disconnect while restoring a verified legacy Router connection', async () => {
  const dir = createTempUserData();
  const scoped = path.join(dir, 'owners', 'owner-a');
  fs.mkdirSync(scoped, { recursive: true });
  const settingsFile = 'meka-assistant-settings.json';
  fs.writeFileSync(path.join(scoped, settingsFile), JSON.stringify({
    mekadesignConfigured: false, mekaDesignRouterSyncSuppressed: true,
  }));
  fs.writeFileSync(path.join(dir, settingsFile), JSON.stringify({
    routerUrl: 'https://legacy.router', routerUsername: 'fixture-user', mekadesignConfigured: true,
  }));
  fs.writeFileSync(path.join(dir, 'meka.router.sessionToken.enc'), 'enc:token');
  fs.writeFileSync(path.join(dir, 'meka.router.clientKey.enc'), 'enc:key');
  fs.writeFileSync(path.join(dir, 'meka.mekadesign.url.enc'), 'enc:legacy-design');
  ports.claimedOwnerId = 'owner-a';
  const actual = await vi.importActual<typeof import('../routerService.js')>('../routerService.js');
  ports.createMekaRouterService.mockImplementation(actual.createMekaRouterService);
  const service = getMekaRouterService();
  await expect(service.getConnectionStatus()).resolves.toEqual({ configured: true });
  expect(service.getMekaDesignEndpoint()).toBeNull();
  expect(fs.existsSync(path.join(dir, 'meka.mekadesign.url.enc'))).toBe(true);
});

it('retries deferred migration on the same Router service and merges legacy login with scoped preferences', async () => {
  const userDataDir = createTempUserData();
  const scopedDir = path.join(userDataDir, 'owners', 'owner-a');
  fs.mkdirSync(scopedDir, { recursive: true });
  fs.writeFileSync(path.join(scopedDir, 'meka-assistant-settings.json'),
    JSON.stringify({ remoteProjectBackend: 'psb' }));
  fs.writeFileSync(path.join(userDataDir, 'meka-assistant-settings.json'), JSON.stringify({
    routerUrl: 'https://router.example', routerUsername: 'fixture-user',
  }));
  fs.writeFileSync(path.join(userDataDir, 'meka.router.sessionToken.enc'), 'enc:fixture-token');
  fs.writeFileSync(path.join(userDataDir, 'meka.router.clientKey.enc'), 'enc:fixture-key');
  const actual = await vi.importActual<typeof import('../routerService.js')>('../routerService.js');
  ports.createMekaRouterService.mockImplementation(actual.createMekaRouterService);

  const service = getMekaRouterService();
  await expect(service.getSettings()).resolves.toMatchObject({
    configured: false, connectionUnavailable: 'owner-claim-pending',
  });
  await expect(service.getPluginCapabilityStatus()).resolves.toMatchObject({ remote: 'unavailable' });
  await expect(service.reconnectStored()).rejects.toMatchObject({ reason: 'owner-claim-pending' });
  expect(fs.existsSync(path.join(userDataDir, 'meka.router.sessionToken.enc'))).toBe(true);

  ports.claimedOwnerId = 'owner-a';
  expect(getMekaRouterService()).toBe(service);
  await expect(service.getConnectionStatus()).resolves.toEqual({ configured: true });
  expect(JSON.parse(fs.readFileSync(path.join(scopedDir, 'meka-assistant-settings.json'), 'utf8')))
    .toMatchObject({ routerUsername: 'fixture-user', remoteProjectBackend: 'psb' });

  ports.scopeKey = 'cloud:owner-b:2';
  await expect(service.getTunnelAuth()).rejects.toMatchObject({ reason: 'account-transition' });
});

it.each([
  { username: 'legacy-user', description: 'explicitly signed in again' },
  { username: 'new-user', description: 'registered another Router account' },
  { username: null, description: 'explicitly disconnected' },
])('keeps scoped Router settings authoritative when the user $description', async ({ username }) => {
  const userDataDir = createTempUserData();
  const settingsFile = 'meka-assistant-settings.json';
  const scopedDir = path.join(userDataDir, 'owners', 'owner-a');
  const scopedSettings = JSON.stringify({ routerUrl: username ? 'https://router.example' : null, routerUsername: username });
  fs.mkdirSync(scopedDir, { recursive: true });
  fs.writeFileSync(path.join(scopedDir, settingsFile), scopedSettings);
  const legacyFiles = {
    [settingsFile]: JSON.stringify({ routerUrl: 'https://router.example', routerUsername: 'legacy-user' }),
    'meka.router.sessionToken.enc': 'enc:old-token',
    'meka.router.clientKey.enc': 'enc:old-key',
    'meka.router.password.enc': 'enc:old-password',
  };
  for (const [name, content] of Object.entries(legacyFiles)) {
    fs.writeFileSync(path.join(userDataDir, name), content);
  }
  if (username) {
    fs.writeFileSync(path.join(scopedDir, 'meka.router.sessionToken.enc'), 'enc:new-token');
    fs.writeFileSync(path.join(scopedDir, 'meka.router.clientKey.enc'), 'enc:new-key');
  }
  const actual = await vi.importActual<typeof import('../routerService.js')>('../routerService.js');
  ports.createMekaRouterService.mockImplementation(actual.createMekaRouterService);
  const service = getMekaRouterService();
  await expect(service.getConnectionStatus()).resolves.toEqual({ configured: username !== null });
  ports.claimedOwnerId = 'owner-a';
  await expect(service.getConnectionStatus()).resolves.toEqual({ configured: username !== null });
  if (username) {
    await expect(service.getTunnelAuth()).resolves.toMatchObject({ sessionToken: 'new-token' });
  }
  expect(fs.existsSync(path.join(scopedDir, 'meka.router.password.enc'))).toBe(false);
  expect(fs.readFileSync(path.join(scopedDir, settingsFile), 'utf8')).toBe(scopedSettings);
  for (const [name, content] of Object.entries(legacyFiles)) {
    expect(fs.readFileSync(path.join(userDataDir, name), 'utf8')).toBe(content);
  }
});

it('backfills machine workspace paths from current owner, legacy owner marker, or root read-only without copying account credentials', async () => {
  const userDataDir1 = createTempUserData();
  const ownerADir = path.join(userDataDir1, 'owners', 'owner-a');
  fs.mkdirSync(ownerADir, { recursive: true });
  fs.writeFileSync(
    path.join(ownerADir, 'meka-assistant-settings.json'),
    JSON.stringify({
      schemaVersion: 1,
      p4RootPath: 'C:\\OwnerAP4',
      localServerPath: 'C:\\OwnerAServer',
      subfolders: { saga2_design: true },
      revertP4AfterShelve: false,
      routerUrl: 'https://secret.router',
      remoteProjectBackend: 'psb',
    }),
    'utf8',
  );

  const p4FromCurrent = await getMekaP4SettingsService().get();
  expect(p4FromCurrent.p4RootPath).toBe('C:\\OwnerAP4');
  expect(p4FromCurrent.localServerPath).toBe('C:\\OwnerAServer');
  expect(p4FromCurrent.revertP4AfterShelve).toBe(false);
  expect(p4FromCurrent.remoteProjectBackend).toBe('psb');
  const machineFile1 = JSON.parse(
    fs.readFileSync(path.join(userDataDir1, 'meka-workspace-paths.json'), 'utf8'),
  );
  expect(machineFile1).toEqual({
    schemaVersion: 1,
    p4RootPath: 'C:\\OwnerAP4',
    localServerPath: 'C:\\OwnerAServer',
    subfolders: { saga2_design: true },
    revertP4AfterShelve: false,
  });

  disposeMekaSettingsServices();
  const userDataDir2 = createTempUserData();
  const legacyKeyDir = path.join(userDataDir2, 'owners', 'key-legacy-owner');
  fs.mkdirSync(legacyKeyDir, { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir2, 'meka-settings-legacy-owner.json'),
    JSON.stringify({ ownerKey: 'key-legacy-owner' }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(legacyKeyDir, 'meka-assistant-settings.json'),
    JSON.stringify({ schemaVersion: 1, p4RootPath: 'C:\\LegacyMarkerP4', routerUrl: 'https://legacy' }),
    'utf8',
  );
  ports.session = { mode: 'signed-out', dataOwnerId: null, generation: 1 };
  ports.scopeKey = 'signed-out:none:1';
  const p4FromMarker = await getMekaP4SettingsService().get();
  expect(p4FromMarker.p4RootPath).toBe('C:\\LegacyMarkerP4');
  expect(p4FromMarker.remoteProjectBackend).toBe('mcpr');
  expect(fs.existsSync(path.join(legacyKeyDir, 'meka-assistant-settings.json'))).toBe(true);

  disposeMekaSettingsServices();
  const userDataDir3 = createTempUserData();
  fs.writeFileSync(
    path.join(userDataDir3, 'meka-assistant-settings.json'),
    JSON.stringify({ schemaVersion: 1, p4RootPath: 'C:\\RootLegacyP4', routerUrl: 'https://root' }),
    'utf8',
  );
  const p4FromRoot = await getMekaP4SettingsService().get();
  expect(p4FromRoot.p4RootPath).toBe('C:\\RootLegacyP4');
  expect(fs.existsSync(path.join(userDataDir3, 'meka-assistant-settings.json'))).toBe(true);
  expect(JSON.parse(fs.readFileSync(path.join(userDataDir3, 'meka-workspace-paths.json'), 'utf8'))).toEqual({
    schemaVersion: 1,
    p4RootPath: 'C:\\RootLegacyP4',
  });

  disposeMekaSettingsServices();
  const userDataDir4 = createTempUserData();
  fs.writeFileSync(
    path.join(userDataDir4, 'meka-assistant-settings.json'),
    JSON.stringify({ schemaVersion: 1, remoteProjectBackend: 'psb' }),
    'utf8',
  );
  await getMekaP4SettingsService().get();
  expect(fs.existsSync(path.join(userDataDir4, 'meka-workspace-paths.json'))).toBe(false);
});

it('fails closed without caching or touching ownerScopedUserDataPath when session is signed out or boundary pending', async () => {
  const userDataDir = createTempUserData();
  fs.writeFileSync(
    path.join(userDataDir, 'meka-workspace-paths.json'),
    JSON.stringify({ schemaVersion: 1, p4RootPath: 'C:\\SharedP4' }),
    'utf8',
  );
  ports.assertTrustedAppRendererEvent.mockImplementation(() => undefined);
  registerMekaSettingsIpc();
  const invoke = async (channel: string, value?: unknown) => {
    const entry = [...ports.handle.mock.calls].reverse().find(([registered]) => registered === channel);
    if (!entry) throw new Error('Missing test handler ' + channel);
    return entry[1](trusted, value);
  };

  ports.session = { mode: 'signed-out', dataOwnerId: null, generation: 1 };
  ports.scopeKey = 'signed-out:none:1';
  ports.ownerScopedCalls = 0;

  const p4First = getMekaP4SettingsService();
  const p4Second = getMekaP4SettingsService();
  expect(p4First).not.toBe(p4Second);
  await expect(p4First.get()).resolves.toMatchObject({
    p4RootPath: 'C:\\SharedP4',
    remoteProjectBackend: 'mcpr',
    remoteProjectBackendSource: 'default',
  });
  await expect(invoke(MEKA_SETTINGS_CHANNELS.SET_REMOTE_PROJECT_BACKEND, 'psb')).rejects.toMatchObject({
    code: 'PRECONDITION_FAILED',
  });
  await expect(invoke(MEKA_SETTINGS_CHANNELS.ROUTER_GET)).rejects.toMatchObject({
    code: 'PRECONDITION_FAILED',
  });
  expect(ports.ownerScopedCalls).toBe(0);

  ports.session = { mode: 'cloud', dataOwnerId: 'owner-a', generation: 2 };
  ports.scopeKey = 'cloud:owner-a:2';
  ports.boundaryPending = true;
  await expect(invoke(MEKA_SETTINGS_CHANNELS.ROUTER_LIST_INSTANCES)).rejects.toMatchObject({
    code: 'PRECONDITION_FAILED',
  });
  expect(ports.ownerScopedCalls).toBe(0);
});

it('broadcasts refreshed P4 settings with ownerStamp when app session stabilizes', async () => {
  const { windows, service } = setup();
  ports.session = { mode: 'cloud', dataOwnerId: 'owner-b', generation: 4 };
  ports.scopeKey = 'cloud:owner-b:4';
  service.get.mockResolvedValueOnce({ ...view, remoteProjectBackend: 'mcpr' });

  for (const listener of ports.stableListeners) {
    listener();
  }
  await vi.waitFor(() => {
    expect(windows[0].webContents.send).toHaveBeenCalledWith(
      MEKA_SETTINGS_CHANNELS.P4_CHANGED,
      { ...view, remoteProjectBackend: 'mcpr' },
      { dataOwnerId: 'owner-b', ownerGeneration: 4 },
    );
  });
  expect(windows[1].webContents.send).toHaveBeenCalledWith(
    MEKA_SETTINGS_CHANNELS.P4_CHANGED,
    { ...view, remoteProjectBackend: 'mcpr' },
    { dataOwnerId: 'owner-b', ownerGeneration: 4 },
  );
  expect(windows[2].webContents.send).not.toHaveBeenCalled();
});
