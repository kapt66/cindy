/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';

import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { subscribeOpenMekaReviewDialog } from '@/features/meka-review/openMekaReviewDialog';
import { SharedMekaReviewButton } from '../SharedMekaReviewButton';

const access = vi.hoisted(() => ({ accessMode: 'free', available: true }));
vi.mock('@/features/session-collab/SessionCollabHostProvider', () => ({ useSessionCollabAccess: () => access }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const deviceId = sharedTaskHostPeer('shared-task', 'host-device');
const sessionId = 'session-1';
const availability = vi.fn(async () => ({ available: true }));

beforeEach(() => {
  access.accessMode = 'free';
  availability.mockReset().mockResolvedValue({ available: true });
  setDataOwnerGeneration('account-1');
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability } });
});

afterEach(() => {
  cleanup();
  __testing.reset();
  vi.unstubAllGlobals();
});

describe('SharedMekaReviewButton', () => {
  it.each(['free', 'exclusive'])('opens review in %s mode', async (accessMode) => {
    access.accessMode = accessMode;
    const listener = vi.fn();
    const unsubscribe = subscribeOpenMekaReviewDialog(listener);
    try {
      render(<SharedMekaReviewButton sessionId={sessionId} deviceId={deviceId} disabled={false} />);
      await userEvent.click(await screen.findByRole('button', { name: 'mekaReviewSubmit.title' }));
      expect(availability).toHaveBeenCalledExactlyOnceWith({ sessionId, deviceId });
      expect(listener).toHaveBeenCalledExactlyOnceWith({ sessionId, deviceId });
    } finally {
      unsubscribe();
    }
  });

  it('hides the entry point when collaboration is off or the host reports it unavailable', async () => {
    access.accessMode = 'off';
    const view = render(<SharedMekaReviewButton sessionId={sessionId} deviceId={deviceId} disabled={false} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(availability).not.toHaveBeenCalled();
    access.accessMode = 'exclusive';
    availability.mockResolvedValue({ available: false });
    await act(async () => view.rerender(<SharedMekaReviewButton sessionId={sessionId} deviceId={deviceId} disabled={false} />));
    expect(availability).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
