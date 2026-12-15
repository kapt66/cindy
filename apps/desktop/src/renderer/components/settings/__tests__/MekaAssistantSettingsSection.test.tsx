// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MekaAssistantSettingsSection } from '../MekaAssistantSettingsSection';

vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock('@/components/ui/confirm-dialog-provider', () => {
  const confirm = vi.fn().mockResolvedValue(true);
  return { useConfirmDialog: () => ({ confirm }) };
});
vi.mock('../MekaRouterConnectDialog', () => ({ MekaRouterConnectDialog: () => null }));
vi.mock('@/components/ui/select', () => ({
  Select: ({ label, value, options, onValueChange, disabled }: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onValueChange: (value: string) => void;
    disabled: boolean;
  }) => (
    <select aria-label={label} value={value} disabled={disabled} onChange={(event) => onValueChange(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubSettings(source: 'default' | 'config' | 'env') {
  const p4 = {
    remoteProjectBackend: source === 'default' ? 'mcpr' : 'psb', remoteProjectBackendSource: source, p4RootPath: null,
    localServerPath: '/saga2-server', revertP4AfterShelve: true, readOnlyBecauseFutureSchema: false, extraDirs: [], subfolders: [],
  };
  const setRemoteProjectBackend = vi.fn(async (remoteProjectBackend: 'mcpr' | 'psb') => ({
    ...p4, remoteProjectBackend, remoteProjectBackendSource: 'config',
  }));
  const setRevertP4AfterShelve = vi.fn(async (revertP4AfterShelve: boolean) => ({ ...p4, revertP4AfterShelve }));
  const router = {
    get: vi.fn().mockResolvedValue({ configured: true }),
    listTools: vi.fn().mockResolvedValue({ tools: [], routes: [] }),
    listTemplates: vi.fn().mockResolvedValue([]),
    listInstances: vi.fn().mockResolvedValue([]),
  };
  const getP4 = vi.fn().mockResolvedValue(p4);
  vi.stubGlobal('electronAPI', { mekaSettings: { getP4, setRemoteProjectBackend, setRevertP4AfterShelve, router } });
  return { getP4, setRemoteProjectBackend, setRevertP4AfterShelve, router };
}

it('mounts both searchable workspace paths and shares the initial settings read with the backend selector', async () => {
  const { getP4 } = stubSettings('default');
  render(<MekaAssistantSettingsSection />);
  const p4 = screen.getByRole('region', { name: 'settings.meka.p4.title' });
  const server = screen.getByRole('region', { name: 'settings.meka.localServer.title' });
  expect(p4.id).toBe('settings-search-target-meka-assistant-p4');
  expect(server.id).toBe('settings-search-target-meka-assistant-local-server');
  expect(await within(server).findByText('/saga2-server')).toBeTruthy();
  expect(getP4).toHaveBeenCalledOnce();
});

it('shows the searchable review preference below the workspace paths and saves changes', async () => {
  const { setRevertP4AfterShelve } = stubSettings('default');
  render(<MekaAssistantSettingsSection />);
  const p4 = screen.getByRole('region', { name: 'settings.meka.p4.title' });
  const server = screen.getByRole('region', { name: 'settings.meka.localServer.title' });
  const preference = screen.getByRole('region', { name: 'mekaReviewPreference.title' });
  expect(p4.nextElementSibling).toBe(server);
  expect(server.nextElementSibling).toBe(preference);
  expect(preference.id).toBe('settings-search-target-meka-assistant-review-preference');
  const toggle = within(preference).getByRole<HTMLButtonElement>('switch', { name: 'mekaReviewPreference.revert' });
  expect(toggle.getAttribute('data-setting-id')).toBe('mekaReviewPreference.revert');
  await waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  expect(setRevertP4AfterShelve).toHaveBeenCalledExactlyOnceWith(false);
});

it('lists MCPRouter first as the default and can switch to PSB', async () => {
  const { setRemoteProjectBackend } = stubSettings('default');
  render(<MekaAssistantSettingsSection />);
  const select = screen.getByRole('combobox', { name: 'settings.meka.remoteBackend.title' }) as HTMLSelectElement;
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(select.value).toBe('mcpr');
  expect(Array.from(select.options, option => [option.value, option.text])).toEqual([
    ['mcpr', 'settings.meka.remoteBackend.mcpr'],
    ['psb', 'settings.meka.remoteBackend.psb'],
  ]);
  fireEvent.change(select, { target: { value: 'psb' } });
  await screen.findByRole('button', { name: 'settings.meka.remoteBackend.disconnectLegacy' });
  expect(select.value).toBe('psb');
  expect(setRemoteProjectBackend).toHaveBeenCalledWith('psb');
});

it('shows only legacy credential cleanup on PSB and restores management after switching', async () => {
  const { setRemoteProjectBackend, router } = stubSettings('config');
  render(<MekaAssistantSettingsSection />);
  await screen.findByRole('button', { name: 'settings.meka.remoteBackend.disconnectLegacy' });
  expect(screen.queryByText('settings.meka.router.title')).toBeNull();
  expect(router.listTools).not.toHaveBeenCalled();
  expect(router.listInstances).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox', { name: 'settings.meka.remoteBackend.title' }), { target: { value: 'mcpr' } });
  await screen.findByText('settings.meka.router.title');
  expect(setRemoteProjectBackend).toHaveBeenCalledWith('mcpr');
  await waitFor(() => expect(router.listInstances).toHaveBeenCalledOnce());
});

it('keeps the selector read-only when the environment fixes the backend', async () => {
  const { setRemoteProjectBackend } = stubSettings('env');
  render(<MekaAssistantSettingsSection />);
  await screen.findByText('settings.meka.remoteBackend.envLocked');
  expect((screen.getByRole('combobox') as HTMLSelectElement).disabled).toBe(true);
  expect(setRemoteProjectBackend).not.toHaveBeenCalled();
});
