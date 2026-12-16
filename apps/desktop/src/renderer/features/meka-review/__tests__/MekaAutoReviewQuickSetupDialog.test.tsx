/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createPortal } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';

import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';

import type { MekaAutoReviewQuickSetupReply } from '../../../../shared/meka-automation-readiness';
import type { MekaReviewDesktopSubmitBridge } from '../../../../shared/meka-review-submit';
import { MekaAutoReviewQuickSetupDialog } from '../MekaAutoReviewQuickSetupDialog';
import { MekaReviewSubmitDialogHost } from '../MekaReviewSubmitDialogHost';

const { prefs } = vi.hoisted(() => ({ prefs: vi.fn() }));
vi.mock('@/cindy-brain/PluginTaskPrefs', () => ({
  PluginTaskPrefs: (props: { disabled: boolean }) => {
    prefs(props);
    return createPortal(<div data-radix-popper-content-wrapper="" style={{ pointerEvents: 'auto' }}>
      <button type="button" disabled={props.disabled}>Choose model</button>
    </div>, document.body);
  },
}));
vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));

const request = { requestId: 'quick-setup', readiness: { available: true, enabled: false, routeReady: false, lastSyncOk: false,
  reason: 'credential-unavailable', lastErrorDetail: 'Provider token expired' } };
const save = () => screen.getByRole('button', { name: 'mekaAutoReview.quickSetupSave' });

function fixture(config: Record<string, unknown> = {}) {
  const errandPrefsSync = vi.fn(() => ({ config }));
  const off = vi.fn();
  const onErrandPrefsChanged = vi.fn<(callback: (input: { ghostId: string }, stamp?: unknown) => void) => () => void>(() => off);
  const respond = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['respondAutoReviewQuickSetup']>>();
  const onRequested = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onAutoReviewQuickSetupRequested']>>(() => vi.fn());
  const onDismissed = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onAutoReviewQuickSetupDismissed']>>(() => vi.fn());
  vi.stubGlobal('electronAPI', { ghosts: { errandPrefsSync, onErrandPrefsChanged }, mekaReviewSubmit: {
    onOpenRequested: vi.fn(), respondAutoReviewQuickSetup: respond, onAutoReviewQuickSetupRequested: onRequested,
    onAutoReviewQuickSetupDismissed: onDismissed,
  } });
  return { respond, onClose: vi.fn(), onErrandPrefsChanged, errandPrefsSync, off, onRequested, onDismissed };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); __testing.reset(); });

it('reuses the model preferences and reacts only to an accepted change for automatic review', async () => {
  const { respond, onClose, onErrandPrefsChanged, errandPrefsSync } = fixture();
  render(<MekaAutoReviewQuickSetupDialog request={request} respond={respond} onClose={onClose} />);
  const user = userEvent.setup();
  expect(prefs).toHaveBeenLastCalledWith(expect.objectContaining({ ghostId: 'meka-workspace', showTaskRows: false, disabled: false }));
  expect(screen.getByText('credential-unavailable · Provider token expired')).toBeTruthy();
  expect(save()).toHaveProperty('disabled', true);
  const [[changed]] = onErrandPrefsChanged.mock.calls;
  errandPrefsSync.mockReturnValue({ config: { modelGroup: 'review-group' } });
  act(() => changed({ ghostId: 'another-plugin' }));
  expect(save()).toHaveProperty('disabled', true);
  const popover = screen.getByRole('button', { name: 'Choose model', hidden: true });
  await user.click(popover);
  fireEvent.focusIn(popover);
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(respond).not.toHaveBeenCalled();
  act(() => changed({ ghostId: 'meka-workspace' }));
  expect(save()).toHaveProperty('disabled', false);
});

it('locks the dialog while saving, shows a precise failure toast, and closes after the successful acknowledgment', async () => {
  const { respond, onClose } = fixture({ model: 'model-1' });
  const first = Promise.withResolvers<MekaAutoReviewQuickSetupReply>();
  respond.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ closed: true });
  render(<MekaAutoReviewQuickSetupDialog request={request} respond={respond} onClose={onClose} />);
  const user = userEvent.setup();
  await user.click(save());
  expect(save()).toHaveProperty('disabled', true);
  expect(prefs).toHaveBeenLastCalledWith(expect.objectContaining({ disabled: true }));
  await user.keyboard('{Escape}');
  fireEvent.pointerDown(document.querySelector('.modal-scrim')!);
  expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: request.requestId, action: 'complete' });
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => first.resolve({ closed: false, result: { status: 'enabled_sync_failed', synced: false,
    readiness: request.readiness, reason: 'serviceUnavailable', lastErrorDetail: 'HTTP 503' } }));
  expect(toast.error).toHaveBeenCalledExactlyOnceWith('serviceUnavailable · HTTP 503');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.queryByText('HTTP 503')).toBeNull();
  await user.click(save());
  expect(onClose).toHaveBeenCalledExactlyOnceWith(request.requestId);
});

it('cancels the pending setup when navigating to model group management', async () => {
  const { respond, onClose } = fixture({ model: 'model-1' });
  respond.mockResolvedValue({ closed: true });
  render(<MekaAutoReviewQuickSetupDialog request={request} respond={respond} onClose={onClose} />);
  await act(async () => window.dispatchEvent(new HashChangeEvent('hashchange')));
  expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: request.requestId, action: 'cancel' });
  expect(onClose).toHaveBeenCalledExactlyOnceWith(request.requestId);
});

it('rejects pushes from an older account and clears the current request when switching accounts', () => {
  const { onRequested, respond } = fixture();
  respond.mockResolvedValue({ closed: true });
  act(() => setDataOwnerGeneration('current', 2));
  render(<MekaReviewSubmitDialogHost />);
  const [[open]] = onRequested.mock.calls;
  act(() => open(request, { dataOwnerId: 'old', ownerGeneration: 1 }));
  expect(screen.queryByRole('dialog')).toBeNull();
  act(() => open(request, { dataOwnerId: 'current', ownerGeneration: 2 }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  act(() => setDataOwnerGeneration('next', 3));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(respond.mock.calls).toEqual([[{ requestId: request.requestId, action: 'cancel' }], [{ requestId: request.requestId, action: 'cancel' }]]);
});
