import type { IpcMainInvokeEvent } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';
import type { MekaP4Settings } from '../../../shared/meka-settings.js';
import { createIpcError } from '../../../shared/ipc-errors.js';
import { MEKA_SETTINGS_CHANNELS, registerMekaSettingsIpc } from '../ipc.js';

const ports = vi.hoisted(() => ({
  getAllWindows: vi.fn(),
  handle: vi.fn<(channel: string, handler: (event: IpcMainInvokeEvent, value?: unknown) => unknown) => void>(),
  assertTrustedAppRendererEvent: vi.fn(),
  isTrustedAppRendererWindow: vi.fn(),
}));
vi.mock('electron', () => ({ app: { getPath: () => '/user-data' }, net: { fetch: vi.fn() }, safeStorage: {},
  BrowserWindow: { getAllWindows: ports.getAllWindows }, ipcMain: { handle: ports.handle } }));
vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: ports.assertTrustedAppRendererEvent,
  isTrustedAppRendererWindow: ports.isTrustedAppRendererWindow,
}));
vi.mock('../../cindy-brain/scheduleSlot.js', () => ({ isMainShellWindowUrl: vi.fn() }));
vi.mock('../routerLoginWindow.js', () => ({ cancelMekaRouterLogin: vi.fn(), completeMekaRouterLogin: vi.fn(),
  markMekaRouterLoginPresented: vi.fn() }));
vi.mock('../routerService.js', () => ({ createMekaRouterService: () => ({}) }));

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
    const entry = ports.handle.mock.calls.find(([registered]) => registered === channel);
    if (!entry) throw new Error('Missing test handler ' + channel);
    return entry[1](event, value);
  };
  return { windows, service, invoke };
}

beforeEach(() => { vi.clearAllMocks(); });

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
      expect(win.webContents.send).toHaveBeenNthCalledWith(index + 1, 'meka-settings:p4-changed', result);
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
