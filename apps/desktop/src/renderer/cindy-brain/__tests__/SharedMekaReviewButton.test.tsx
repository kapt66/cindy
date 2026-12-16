/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';

import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import zhCN from '@/i18n/locales/zh-CN/common.json';
import type { InstalledGhost } from '../../../shared/ghost';
import { MekaReviewHeaderButton } from '../SharedMekaReviewButton';

const { openBoard, useInstalledGhosts } = vi.hoisted(() => ({
  openBoard: vi.fn(),
  useInstalledGhosts: vi.fn(),
}));
vi.mock('../useInstalledGhosts', () => ({ useInstalledGhosts }));
vi.mock('@/features/right-sidebar/pluginPlacement', () => ({ openPluginInSidebar: openBoard }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: () => zhCN.mekaReviewSubmit.reviewBoard }),
}));

const board: InstalledGhost = {
  enabled: true, dir: '/fixture', approval: { state: 'approved', revision: 'one' },
  manifest: { schemaVersion: 3, id: 'meka-workspace', name: 'Meka Workspace', kind: 'chip',
    entry: 'main.js', version: '1', tools: [], panel: { position: 'left', html: 'panel.html' } },
};
const buttonName = { name: zhCN.mekaReviewSubmit.reviewBoard };
const availability = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  setDataOwnerGeneration('account-1');
  useInstalledGhosts.mockReturnValue([board]);
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { availability } });
});

afterEach(() => {
  cleanup();
  __testing.reset();
  vi.unstubAllGlobals();
});

it.each([undefined, sharedTaskHostPeer('shared-task', 'host-device')])('opens the installed board for device %s', deviceLinkDeviceId => {
  render(<MekaReviewHeaderButton session={{ deviceLinkDeviceId }} />);
  expect(useInstalledGhosts).toHaveBeenLastCalledWith(true);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', buttonName));
  expect(openBoard).toHaveBeenCalledExactlyOnceWith(board, 'panel', 'left');
  expect(availability).not.toHaveBeenCalled();
});

it('hides the board for an ordinary device mirror', () => {
  render(<MekaReviewHeaderButton session={{ deviceLinkDeviceId: 'another-device' }} />);
  expect(screen.queryByRole('button', buttonName)).toBeNull();
  expect(useInstalledGhosts).toHaveBeenLastCalledWith(false);
});

it('tracks the signed-in account without checking review availability', () => {
  setDataOwnerGeneration(null);
  render(<MekaReviewHeaderButton session={{}} />);
  expect(screen.queryByRole('button', buttonName)).toBeNull();
  act(() => setDataOwnerGeneration('account-2'));
  expect(screen.getByRole('button', buttonName)).toBeTruthy();
  act(() => setDataOwnerGeneration(null));
  expect(screen.queryByRole('button', buttonName)).toBeNull();
  expect(availability).not.toHaveBeenCalled();
});
