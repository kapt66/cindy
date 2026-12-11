/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';

import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { openMekaReviewDialog, subscribeOpenMekaReviewDialog } from '@/features/meka-review/openMekaReviewDialog';
import { MekaReviewHeaderButton } from '../SharedMekaReviewButton';

const access = vi.hoisted(() => ({ accessMode: 'free', available: true }));
vi.mock('@/features/session-collab/SessionCollabHostProvider', () => ({ useSessionCollabAccess: () => access }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const deviceId = sharedTaskHostPeer('shared-task', 'host-device');
const sessionId = 'session-1';
const session = { id: sessionId, deviceLinkDeviceId: deviceId, workingDir: null,
  workspaceKind: 'dialogue' as const, status: 'active' as const };
const availability = vi.fn(async () => ({ available: true }));
const button = () => <MekaReviewHeaderButton session={session} remoteSyncing={false} onOpen={openMekaReviewDialog} />;

beforeEach(() => {
  access.accessMode = 'free';
  availability.mockReset().mockResolvedValue({ available: true });
  setDataOwnerGeneration('account-1');
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __testing.reset();
  vi.unstubAllGlobals();
});

describe('MekaReviewHeaderButton', () => {
  it.each(['free', 'exclusive'])('opens review in %s mode', async (accessMode) => {
    access.accessMode = accessMode;
    const listener = vi.fn();
    const unsubscribe = subscribeOpenMekaReviewDialog(listener);
    try {
      render(button());
      await userEvent.click(await screen.findByRole('button', { name: 'mekaReviewSubmit.title' }));
      expect(availability).toHaveBeenCalledExactlyOnceWith({ sessionId, deviceId });
      expect(listener).toHaveBeenCalledExactlyOnceWith({ sessionId, deviceId });
    } finally {
      unsubscribe();
    }
  });

  it('hides the entry point when collaboration is off or the host reports it unavailable', async () => {
    access.accessMode = 'off';
    const view = render(button());
    expect(screen.queryByRole('button')).toBeNull();
    expect(availability).not.toHaveBeenCalled();
    access.accessMode = 'exclusive';
    availability.mockResolvedValue({ available: false });
    await act(async () => view.rerender(button()));
    expect(availability).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('retries both an unavailable response and a startup rejection without focus or a remount', async () => {
    vi.useFakeTimers();
    availability.mockResolvedValueOnce({ available: false }).mockRejectedValueOnce(new Error('PRECONDITION_FAILED'));
    await act(async () => { render(button()); });
    expect(screen.queryByRole('button')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_250); });
    expect(availability).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('button', { name: 'mekaReviewSubmit.title' })).toBeTruthy();
  });

  it('discards an earlier owner generation result and stops startup retries on unmount', async () => {
    vi.useFakeTimers();
    let resolvePrevious!: (result: { available: boolean }) => void;
    availability.mockImplementationOnce(() => new Promise(resolve => { resolvePrevious = resolve; }))
      .mockResolvedValue({ available: false });
    const view = render(button());
    await act(async () => { setDataOwnerGeneration('account-1'); });
    expect(availability).toHaveBeenCalledTimes(2);
    await act(async () => { resolvePrevious({ available: true }); });
    expect(screen.queryByRole('button')).toBeNull();
    view.unmount();
    await vi.advanceTimersByTimeAsync(1_250);
    expect(availability).toHaveBeenCalledTimes(2);
  });
});
