// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { __testing as dataOwnerTesting, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { MekaP4Settings } from '../../../../shared/meka-settings';
import { toast } from '@/lib/toast';
import { MekaWorkspacePathsSection } from '../MekaWorkspacePathsSection';

vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const initial: MekaP4Settings = {
  p4RootPath: '/p4', localServerPath: null, subfolders: [{ name: 'saga2_json' }], extraDirs: ['/p4/saga2_json'],
  revertP4AfterShelve: true, readOnlyBecauseFutureSchema: false, remoteProjectBackend: 'mcpr', remoteProjectBackendSource: 'default',
};

function setup(settings = initial) {
  let saved = settings;
  const getP4 = vi.fn(async () => saved);
  const setP4Root = vi.fn(async (p4RootPath: string) => saved = { ...saved, p4RootPath });
  const setLocalServerPath = vi.fn(async (localServerPath: string | null) => saved = { ...saved, localServerPath });
  const showOpenDirectory = vi.fn<() => Promise<{ success: boolean; path?: string }>>();
  vi.stubGlobal('electronAPI', { mekaSettings: { getP4, setP4Root, setLocalServerPath }, dialog: { showOpenDirectory } });
  return { getP4, setP4Root, setLocalServerPath, showOpenDirectory };
}

afterEach(() => {
  cleanup();
  dataOwnerTesting.reset();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('shares updates in both directions, refreshes folder badges, and clears the optional server path', async () => {
  const { getP4, setP4Root, setLocalServerPath, showOpenDirectory } = setup();
  render(<>
    <div data-testid="settings"><MekaWorkspacePathsSection /></div>
    <div data-testid="plugin"><MekaWorkspacePathsSection appearance="plugin" /></div>
  </>);
  const settings = within(screen.getByTestId('settings'));
  const plugin = within(screen.getByTestId('plugin'));
  const settingsP4 = within(settings.getByRole('region', { name: 'settings.meka.p4.title' }));
  const pluginServer = within(plugin.getByRole('region', { name: 'settings.meka.localServer.title' }));
  expect(settings.getByRole('region', { name: 'settings.meka.localServer.title' }).id).toBe('settings-search-target-meka-assistant-local-server');
  expect(plugin.getByRole('region', { name: 'settings.meka.p4.title' }).id).toBe('');
  expect(await settingsP4.findByText('saga2_json')).toBeTruthy();
  expect(getP4).toHaveBeenCalledOnce();
  expect(pluginServer.getByText('settings.meka.localServer.optionalBadge')).toBeTruthy();
  expect(pluginServer.queryByRole('button', { name: 'settings.meka.localServer.clear' })).toBeNull();

  showOpenDirectory.mockResolvedValueOnce({ success: true, path: '/new-p4' });
  fireEvent.click(settingsP4.getByRole('button', { name: 'settings.meka.p4.browse' }));
  expect(await plugin.findByText('/new-p4')).toBeTruthy();
  expect(showOpenDirectory).toHaveBeenNthCalledWith(1, { defaultPath: '/p4' });
  expect(setP4Root).toHaveBeenCalledWith('/new-p4');
  expect(toast.success).toHaveBeenCalledWith('settings.meka.p4.saved');

  showOpenDirectory.mockResolvedValueOnce({ success: true, path: '/local-server' });
  fireEvent.click(pluginServer.getByRole('button', { name: 'settings.meka.p4.browse' }));
  expect(await settings.findByText('/local-server')).toBeTruthy();
  expect(setLocalServerPath).toHaveBeenCalledWith('/local-server');
  expect(toast.success).toHaveBeenCalledWith('settings.meka.localServer.saved');
  await waitFor(() => expect((pluginServer.getByRole('button', { name: 'settings.meka.localServer.clear' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(pluginServer.getByRole('button', { name: 'settings.meka.localServer.clear' }));
  expect(await settings.findByText('settings.meka.localServer.placeholder')).toBeTruthy();
  expect(setLocalServerPath).toHaveBeenLastCalledWith(null);
  expect(toast.success).toHaveBeenCalledWith('settings.meka.localServer.cleared');

  getP4.mockResolvedValueOnce({ ...initial, subfolders: [{ name: 'saga2_unity' }] });
  fireEvent.click(settingsP4.getByRole('button', { name: 'settings.meka.p4.refresh' }));
  expect(await plugin.findByText('saga2_unity')).toBeTruthy();
  expect(getP4).toHaveBeenCalledTimes(2);
});

it('keeps the saved value and reports a rejected folder selection only through Toast', async () => {
  const { setLocalServerPath, showOpenDirectory } = setup({ ...initial, localServerPath: '/old-server' });
  setLocalServerPath.mockRejectedValueOnce(new Error('save failed'));
  showOpenDirectory.mockResolvedValueOnce({ success: true, path: '/bad-path' });
  render(<MekaWorkspacePathsSection />);
  const server = within(screen.getByRole('region', { name: 'settings.meka.localServer.title' }));
  await server.findByText('/old-server');
  fireEvent.click(server.getByRole('button', { name: 'settings.meka.p4.browse' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith('settings.meka.localServer.saveFailed'));
  expect(showOpenDirectory).toHaveBeenCalledWith({ defaultPath: '/old-server' });
  expect(server.getByText('/old-server')).toBeTruthy();
  expect(server.queryByText('settings.meka.localServer.saveFailed')).toBeNull();
});

it('disables both directory writes and clearing for a newer settings format while allowing refresh', async () => {
  setup({ ...initial, localServerPath: '/server', readOnlyBecauseFutureSchema: true });
  render(<MekaWorkspacePathsSection />);
  await screen.findByText('settings.meka.p4.futureSchemaReadOnly');
  expect(screen.getAllByRole<HTMLButtonElement>('button', { name: 'settings.meka.p4.browse' }).every(button => button.disabled)).toBe(true);
  expect(screen.getByRole('button', { name: 'settings.meka.localServer.clear' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'settings.meka.p4.refresh' })).toHaveProperty('disabled', false);
});

it('clears previous account paths and reloads new account paths on data owner switch', async () => {
  setDataOwnerGeneration('user-a', 1);
  const { getP4 } = setup({ ...initial, p4RootPath: '/p4-user-a', localServerPath: '/server-user-a' });
  render(<MekaWorkspacePathsSection />);
  expect(await screen.findByText('/p4-user-a')).toBeTruthy();
  expect(screen.getByText('/server-user-a')).toBeTruthy();

  const nextRead = Promise.withResolvers<MekaP4Settings>();
  getP4.mockImplementationOnce(() => nextRead.promise);
  act(() => {
    setDataOwnerGeneration('user-b', 2);
  });
  expect(screen.queryByText('/p4-user-a')).toBeNull();
  expect(screen.queryByText('/server-user-a')).toBeNull();
  await waitFor(() => expect(getP4).toHaveBeenCalledTimes(2));

  await act(async () => {
    nextRead.resolve({ ...initial, p4RootPath: '/p4-user-b', localServerPath: '/server-user-b' });
  });
  expect(await screen.findByText('/p4-user-b')).toBeTruthy();
  expect(screen.getByText('/server-user-b')).toBeTruthy();
});
