// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { __testing as dataOwnerTesting, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import { MekaAssistantSettingsSection } from '../MekaAssistantSettingsSection';
import {
  DEFAULT_MEKA_AUTO_REVIEW_SETTINGS,
  type MekaAutomationReadinessStatus,
  type MekaAutoReviewSettings,
} from '../../../../shared/meka-automation-readiness';

const confirmMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm: confirmMock }),
}));
vi.mock('../MekaRouterConnectDialog', () => ({ MekaRouterConnectDialog: () => null }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/components/ui/select', () => ({
  Select: ({ label, value, options, onValueChange, disabled, 'data-setting-id': settingId }: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onValueChange: (value: string) => void;
    disabled: boolean;
    'data-setting-id'?: string;
  }) => (
    <select aria-label={label} data-setting-id={settingId} value={value} disabled={disabled} onChange={(event) => onValueChange(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
}));

afterEach(() => {
  cleanup();
  dataOwnerTesting.reset();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function stubSettings(source: 'default' | 'config' | 'env', autoReview?: Window['electronAPI']['mekaSettings']['autoReview']) {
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
  vi.stubGlobal('electronAPI', { mekaSettings: { getP4, setRemoteProjectBackend, setRevertP4AfterShelve, router, autoReview } });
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

it('offers to refresh a pending Router migration and restores the connected state in place', async () => {
  const { router } = stubSettings('default');
  router.get.mockResolvedValueOnce({ configured: false, connectionUnavailable: 'owner-claim-pending' });
  render(<MekaAssistantSettingsSection />);
  await screen.findByText('settings.meka.router.unavailable.owner-claim-pending');
  expect(screen.queryByRole('button', { name: 'settings.meka.router.connect' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'settings.meka.router.refresh' }));
  await screen.findByText('settings.meka.router.connected');
  expect(screen.queryByText('settings.meka.router.unavailable.owner-claim-pending')).toBeNull();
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

vi.mock('@/cindy-brain/PluginTaskPrefs', () => ({
  PluginTaskPrefs: ({ ghostId, embeddedModel }: { ghostId: string; embeddedModel: { title: string; settingId: string } }) => (
    <button type="button" data-setting-id={embeddedModel.settingId} data-ghost-id={ghostId}>{embeddedModel.title}</button>
  ),
}));

it('uses the workspace model field and saves the remaining auto-review settings', async () => {
  let status: MekaAutomationReadinessStatus = {
    settings: { ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS },
    lastReportedAt: 1,
    lastSyncOk: true,
    lastError: null,
    availableEngines: ['claude-code', 'pi'],
  };
  const updateSettings = vi.fn(async (patch: Partial<MekaAutoReviewSettings>) => {
    status = { ...status, settings: { ...status.settings, ...patch } };
    if (patch.maxConcurrency) status = { ...status, lastSyncOk: false, lastError: 'timeout' };
    return status;
  });
  stubSettings('config', { getStatus: async () => status, updateSettings });
  render(<MekaAssistantSettingsSection />);
  await screen.findByText('mekaAutoReview.off');
  const enabled = screen.getByRole('switch', { name: 'mekaAutoReview.enable' });
  expect(enabled.closest('#settings-search-target-meka-auto-review-enable')).not.toBeNull();
  expect(enabled.getAttribute('data-setting-id')).toBe('mekaAutoReview.enable');
  fireEvent.click(enabled);
  await screen.findByText('mekaAutoReview.ready');
  const model = screen.getByRole('button', { name: 'mekaAutoReview.model' });
  expect(model.closest('#settings-search-target-meka-auto-review-model')).not.toBeNull();
  expect(model.getAttribute('data-setting-id')).toBe('mekaAutoReview.model');
  expect(model.getAttribute('data-ghost-id')).toBe('meka-workspace');
  expect(screen.queryByRole('combobox', { name: 'mekaAutoReview.engine' })).toBeNull();
  const concurrency = screen.getByRole<HTMLSelectElement>('combobox', { name: 'mekaAutoReview.concurrency' });
  expect(concurrency.closest('#settings-search-target-meka-auto-review-concurrency')).not.toBeNull();
  expect(concurrency.getAttribute('data-setting-id')).toBe('mekaAutoReview.concurrency');
  expect(concurrency.value).toBe('5');
  expect(Array.from(concurrency.options, option => option.value)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
  fireEvent.change(concurrency, { target: { value: '8' } });
  await screen.findByText('mekaAutoReview.errors.timeout');
  expect(updateSettings.mock.calls).toEqual([[{ enabled: true }], [{ maxConcurrency: 8 }]]);
});

it('shows the specific IPC error when auto-review settings fail to load', async () => {
  const getStatus = vi.fn().mockRejectedValue(new Error('[INTERNAL] 读取配置文件时权限不足。'));
  stubSettings('config', { getStatus, updateSettings: vi.fn() });
  render(<MekaAssistantSettingsSection />);
  const detail = await screen.findByText('读取配置文件时权限不足。');
  expect(detail.closest('[role="status"]')?.textContent).toContain('mekaAutoReview.readFailed');
  expect(screen.getByRole<HTMLButtonElement>('switch', { name: 'mekaAutoReview.enable' }).disabled).toBe(true);
});

it('shows auto-review save and heartbeat details and clears the save error after retry', async () => {
  const status = {
    settings: { ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, enabled: true },
    lastReportedAt: 1,
    lastSyncOk: false,
    lastError: 'serviceUnavailable' as const,
    lastErrorDetail: 'PSB HTTP 502: Bad Gateway。',
    availableEngines: ['claude-code'],
  };
  const updateSettings = vi.fn(async (patch: Partial<MekaAutoReviewSettings>) => ({
    ...status, settings: { ...status.settings, ...patch },
  })).mockRejectedValueOnce(new Error('磁盘空间不足。'));
  stubSettings('config', { getStatus: async () => status, updateSettings });
  render(<MekaAssistantSettingsSection />);
  const heartbeat = await screen.findByText(status.lastErrorDetail);
  expect(heartbeat.closest('[role="status"]')?.textContent).toContain('mekaAutoReview.errors.serviceUnavailable');
  const concurrency = screen.getByRole('combobox', { name: 'mekaAutoReview.concurrency' });
  fireEvent.change(concurrency, { target: { value: '4' } });
  const saveError = await screen.findByText('磁盘空间不足。');
  expect(saveError.closest('[role="status"]')?.textContent).toContain('mekaAutoReview.saveFailed');
  fireEvent.change(concurrency, { target: { value: '4' } });
  await screen.findByText(status.lastErrorDetail);
  expect(screen.queryByText('磁盘空间不足。')).toBeNull();
  expect(updateSettings).toHaveBeenCalledTimes(2);
});

it('shows specific backend and P4 preference save errors', async () => {
  const { setRemoteProjectBackend, setRevertP4AfterShelve } = stubSettings('default');
  setRemoteProjectBackend.mockRejectedValueOnce(new Error('[PERMISSION_DENIED] 当前账户不能切换后端。'));
  setRevertP4AfterShelve.mockRejectedValueOnce(new Error('P4 settings file is locked.'));
  render(<MekaAssistantSettingsSection />);
  const backend = screen.getByRole<HTMLSelectElement>('combobox', { name: 'settings.meka.remoteBackend.title' });
  await waitFor(() => expect(backend.disabled).toBe(false));
  fireEvent.change(backend, { target: { value: 'psb' } });
  await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('当前账户不能切换后端。'));
  fireEvent.click(screen.getByRole('switch', { name: 'mekaReviewPreference.revert' }));
  await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('P4 settings file is locked.'));
});

it('clears router state on data owner switch, reloads for the new owner, and drops stale router responses', async () => {
  setDataOwnerGeneration('user-a', 1);
  const { router } = stubSettings('default');
  const staleRouter = Promise.withResolvers<Record<string, unknown>>();
  const userBRouter = Promise.withResolvers<Record<string, unknown>>();
  router.get
    .mockImplementationOnce(() => staleRouter.promise)
    .mockImplementationOnce(() => userBRouter.promise);

  render(<MekaAssistantSettingsSection />);
  await waitFor(() => expect(router.get).toHaveBeenCalledTimes(1));

  act(() => {
    setDataOwnerGeneration('user-b', 2);
  });
  await waitFor(() => expect(router.get).toHaveBeenCalledTimes(2));

  await act(async () => {
    staleRouter.resolve({
      configured: true,
      username: 'user-a-account',
      routerUrl: 'https://router-a.example.com',
      design: { conflict: { id: 'conflict-a', localName: 'local-a', remoteName: 'remote-a' } },
    });
    await Promise.resolve();
  });
  expect(confirmMock).not.toHaveBeenCalled();
  expect(screen.queryByText('user-a-account')).toBeNull();

  await act(async () => {
    userBRouter.resolve({
      configured: true,
      username: 'user-b-account',
      routerUrl: 'https://router-b.example.com',
    });
  });
  await waitFor(() => expect(router.listTools).toHaveBeenCalledTimes(1));
  expect(screen.queryByText('user-a-account')).toBeNull();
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
