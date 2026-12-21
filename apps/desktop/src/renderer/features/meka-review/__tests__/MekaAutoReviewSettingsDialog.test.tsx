/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';

import { MekaAutoReviewSettingsSection } from '@/components/settings/MekaAutoReviewSettingsSection';
import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

import type { MekaAutomationReadinessStatus } from '../../../../shared/meka-automation-readiness';
import type { MekaReviewDesktopSubmitBridge } from '../../../../shared/meka-review-submit';
import { MekaAutoReviewSettingsDialog } from '../MekaAutoReviewSettingsDialog';
import { MekaReviewSubmitDialogHost } from '../MekaReviewSubmitDialogHost';

vi.mock('@/cindy-brain/PluginTaskPrefs', () => ({
  PluginTaskPrefs: ({ embeddedModel, disabled }: { embeddedModel?: { settingId?: string; toastErrorsOnly?: boolean }; disabled?: boolean }) => (
    <div>
      <button type="button" data-setting-id={embeddedModel?.settingId} data-toast-only={String(Boolean(embeddedModel?.toastErrorsOnly))} disabled={disabled}>
        Model picker
      </button>
      {createPortal(
        <div data-radix-popper-content-wrapper="" style={{ pointerEvents: 'auto' }}>
          <input aria-label="Search models" />
        </div>,
        document.body,
      )}
    </div>
  ),
}));
vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const readyStatus: MekaAutomationReadinessStatus = {
  lastReportedAt: 100,
  lastSyncOk: true,
  lastError: null,
  lastErrorDetail: 'Detailed host error',
  availableEngines: ['codex'],
  settings: {
    enabled: true,
    preferredEngine: 'codex',
    maxConcurrency: 4,
    modelSelection: { agentKind: 'codex', model: 'gpt-5.4' },
  },
};

function setup(status: MekaAutomationReadinessStatus = readyStatus) {
  const getStatus = vi.fn(async () => status);
  const updateSettings = vi.fn(async (patch: Partial<MekaAutomationReadinessStatus['settings']>) => ({
    ...status,
    settings: { ...status.settings, ...patch },
  }));
  const onErrandPrefsChanged = vi.fn<(cb: (payload: { ghostId: string }, ownerStamp?: unknown) => void) => () => void>(() => vi.fn());
  const onAutoReviewSettingsRequested = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onAutoReviewSettingsRequested']>>(() => vi.fn());
  vi.stubGlobal('electronAPI', {
    hostClientMode: false,
    ghosts: { errandPrefsSync: vi.fn(() => ({ config: {} })), onErrandPrefsChanged },
    mekaSettings: { autoReview: { getStatus, updateSettings } },
    mekaReviewSubmit: { onOpenRequested: vi.fn(), onAutoReviewSettingsRequested },
  });
  return { getStatus, updateSettings, onErrandPrefsChanged, onAutoReviewSettingsRequested };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  __testing.reset();
});

it('keeps settings-page IDs only in settings variant and omits them in dialog variant while retaining status and error detail', async () => {
  const f = setup({ ...readyStatus, lastError: 'network' });
  const settingsView = render(<MekaAutoReviewSettingsSection />);
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Detailed host error'));
  expect(settingsView.container.querySelector('#settings-search-target-meka-auto-review-enable')).not.toBeNull();
  expect(settingsView.container.querySelector('[data-setting-id="mekaAutoReview.enable"]')).not.toBeNull();
  settingsView.unmount();

  const onClose = vi.fn();
  const dialogView = render(<MekaAutoReviewSettingsDialog focus="concurrency" onClose={onClose} />);
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Detailed host error'));
  expect(document.querySelector('[id^="settings-search-target-meka-auto-review-"]')).toBeNull();
  expect(document.querySelector('[data-setting-id^="mekaAutoReview."]')).toBeNull();
  expect(document.querySelector('[data-setting-id=""]')).toBeNull();
  const focusRows = document.querySelectorAll('[data-auto-review-focus]');
  expect(focusRows).toHaveLength(3);
  expect(focusRows[0]?.parentElement?.children).toHaveLength(3);
  expect(screen.getByRole('status').textContent).toContain('mekaAutoReview.errors.network');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('mekaAutoReview.concurrency');
  expect(f.getStatus).toHaveBeenCalledTimes(2);
  dialogView.unmount();
});

it('refreshes immediately on meka-workspace onErrandPrefsChanged and ignores unrelated plugins', async () => {
  const f = setup();
  render(<MekaAutoReviewSettingsDialog focus="model" onClose={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('mekaAutoReview.ready'));
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Model picker'));
  const [[changed]] = f.onErrandPrefsChanged.mock.calls;
  act(() => changed({ ghostId: 'other-plugin' }));
  expect(f.getStatus).toHaveBeenCalledTimes(1);
  await act(async () => changed({ ghostId: 'meka-workspace' }));
  expect(f.getStatus).toHaveBeenCalledTimes(2);
});

it('keeps dialog open for Radix popper interactions and closes on hashchange', async () => {
  setup();
  const onClose = vi.fn();
  render(<MekaAutoReviewSettingsDialog focus="enable" onClose={onClose} />);
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('mekaAutoReview.ready'));
  await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('switch'));

  const search = screen.getByLabelText('Search models');
  fireEvent.pointerDown(search);
  fireEvent.focusIn(search);
  fireEvent.click(search);
  expect(onClose).not.toHaveBeenCalled();

  act(() => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('mounts the settings dialog from MekaReviewSubmitDialogHost only for current owner stamp and closes on owner switch', async () => {
  const f = setup();
  setDataOwnerGeneration('owner-1', 1);
  render(<MekaReviewSubmitDialogHost />);
  const [[requested]] = f.onAutoReviewSettingsRequested.mock.calls;

  act(() => requested({ focus: 'model' }, { dataOwnerId: 'owner-2', ownerGeneration: 1 }));
  expect(screen.queryByRole('dialog')).toBeNull();

  act(() => requested({ focus: 'model' }, { dataOwnerId: 'owner-1', ownerGeneration: 1 }));
  await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
  expect(screen.getByText('mekaAutoReview.settingsDialogTitle')).toBeTruthy();

  act(() => setDataOwnerGeneration('owner-2', 2));
  expect(screen.queryByRole('dialog')).toBeNull();
});
