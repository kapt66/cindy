/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';

import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import zhCN from '@/i18n/locales/zh-CN/common.json';
import { MekaReviewHeaderButton } from '../SharedMekaReviewButton';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key === 'mekaReviewSubmit.manualSubmit' ? zhCN.mekaReviewSubmit.manualSubmit : key,
  }),
}));

const deviceId = sharedTaskHostPeer('shared-task', 'host-device');
const session = { id: 'session-1', status: 'active' as const };
const buttonName = { name: '手动提交' };
const availability = vi.fn();

beforeEach(() => {
  availability.mockReset();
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
  it('opens the active shared task without polling, even across focus and reconnect events', async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    render(<MekaReviewHeaderButton session={{ ...session, deviceLinkDeviceId: deviceId }} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', buttonName));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id, deviceId });
    await act(async () => {
      for (const name of ['focus', 'online', 'cindy:shared-task-membership-changed']) window.dispatchEvent(new Event(name));
      await vi.advanceTimersByTimeAsync(45_000);
    });
    expect(availability).not.toHaveBeenCalled();
    expect(screen.getByRole('button', buttonName)).toBeTruthy();
  });

  it.each([
    { ...session, status: 'archived' as const },
    { ...session, deviceLinkDeviceId: 'another-device' },
    { ...session, deviceLinkDeviceId: deviceId, status: 'archived' as const },
  ])('hides submission for a non-active task or an ordinary device mirror', target => {
    render(<MekaReviewHeaderButton session={target} onOpen={vi.fn()} />);
    expect(screen.queryByRole('button', buttonName)).toBeNull();
    expect(availability).not.toHaveBeenCalled();
  });

  it('tracks the signed-in account without checking review availability', () => {
    setDataOwnerGeneration(null);
    const onOpen = vi.fn();
    render(<MekaReviewHeaderButton session={session} onOpen={onOpen} />);
    expect(screen.queryByRole('button', buttonName)).toBeNull();
    act(() => setDataOwnerGeneration('account-2'));
    fireEvent.click(screen.getByRole('button', buttonName));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id });
    act(() => setDataOwnerGeneration(null));
    expect(screen.queryByRole('button', buttonName)).toBeNull();
    expect(availability).not.toHaveBeenCalled();
  });
});
