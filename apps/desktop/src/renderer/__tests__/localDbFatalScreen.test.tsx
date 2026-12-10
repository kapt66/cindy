// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const updateStatus = vi.hoisted(() => ({
  current: { status: 'error', errorCode: undefined } as {
    status: string;
    errorCode?: string;
    progress?: number;
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/hooks/useUpdateStatus', () => ({
  useUpdateStatus: () => updateStatus.current,
}));

import { LocalDbFatalScreen } from '@/components/error/LocalDbFatalScreen';

const checkForUpdate = vi.fn().mockResolvedValue('apply_exhausted');

beforeEach(() => {
  updateStatus.current = { status: 'error', errorCode: undefined };
  checkForUpdate.mockClear();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      checkForUpdate,
      clientEndpoints: { websiteUrl: 'https://cindy.ai' },
    } as unknown as Window['electronAPI'],
  });
});

afterEach(cleanup);

describe('LocalDbFatalScreen update recovery wiring', () => {
  it('offers a manual download once auto-apply gave up, instead of a dead "check for updates"', () => {
    updateStatus.current = { status: 'error', errorCode: 'update_apply_exhausted' };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      render(<LocalDbFatalScreen />);

      expect(screen.getByText('localDbFatal.applyExhausted.title')).toBeTruthy();
      expect(screen.getByText('localDbFatal.applyExhausted.description')).toBeTruthy();
      fireEvent.click(
        screen.getByRole('button', { name: 'localDbFatal.applyExhausted.download' }),
      );

      expect(openSpy).toHaveBeenCalledWith('https://cindy.ai', '_blank');
      expect(checkForUpdate).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
    }
  });

  it('keeps the ordinary retry path for any other error state', () => {
    updateStatus.current = { status: 'error', errorCode: 'updater_spawn_failed' };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      render(<LocalDbFatalScreen />);

      expect(screen.getByText('localDbFatal.noUpdate.title')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'localDbFatal.noUpdate.checkUpdate' }));

      expect(checkForUpdate).toHaveBeenCalledTimes(1);
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
    }
  });
});
