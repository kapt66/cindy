// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
vi.mock('../useSettingDefinition', () => ({
  useSettingDefinition: () => ({ controlProps: {} }),
}));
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

function stubSettings(source: 'default' | 'env') {
  const p4 = {
    remoteProjectBackend: 'psb', remoteProjectBackendSource: source, p4RootPath: null,
    readOnlyBecauseFutureSchema: false, extraDirs: [], subfolders: [],
  };
  const setRemoteProjectBackend = vi.fn().mockResolvedValue({
    ...p4, remoteProjectBackend: 'mcpr', remoteProjectBackendSource: 'config',
  });
  const router = {
    get: vi.fn().mockResolvedValue({ configured: true }),
    listTools: vi.fn().mockResolvedValue({ tools: [], routes: [] }),
    listTemplates: vi.fn().mockResolvedValue([]),
    listInstances: vi.fn().mockResolvedValue([]),
  };
  vi.stubGlobal('electronAPI', {
    mekaSettings: { getP4: vi.fn().mockResolvedValue(p4), setRemoteProjectBackend, router },
  });
  return { setRemoteProjectBackend, router };
}

it('shows only legacy credential cleanup on PSB and restores management after switching', async () => {
  const { setRemoteProjectBackend, router } = stubSettings('default');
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
