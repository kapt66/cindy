// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { __testing as ownerTesting, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { MekaRouterSettingsView } from '../../../../shared/meka-router';
import { useAutomaticMekaRouterLogin } from '../useAutomaticMekaRouterLogin';

const settings: MekaRouterSettingsView = {
  configured: false,
  routerUrl: null,
  defaultRouterUrl: 'https://router.invalid',
  routerUsername: null,
  mekaDesignConfigured: false,
  mekaDesignUrl: null,
  mekaDesignConflict: false,
  mekaDesignConflictId: null,
};

function setup() {
  let openLogin!: (id: string | null) => void;
  const router = {
    get: vi.fn(async () => settings),
    reportLoginState: vi.fn(async (_id: string, _state: 'presented' | 'cancelled') => true),
    onOpenLogin: (listener: typeof openLogin) => {
      openLogin = listener;
      return () => {};
    },
  };
  vi.stubGlobal('electronAPI', { mekaSettings: { router } });
  setDataOwnerGeneration('owner-a', 1);
  const { result } = renderHook(useAutomaticMekaRouterLogin);
  return { router, result, request: (id: string | null) => openLogin(id) };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  ownerTesting.reset();
});

it('ignores duplicate requests and prevents an earlier account response from reopening the dialog', async () => {
  const { router, result, request } = setup();
  const first = Promise.withResolvers<MekaRouterSettingsView>();
  router.get.mockReturnValueOnce(first.promise);
  act(() => { request('first'); request('first'); request(null); });
  expect(router.get).toHaveBeenCalledOnce();
  act(() => setDataOwnerGeneration('owner-b', 2));
  await act(async () => { request('second'); });
  expect(result.current.settings).toBe(settings);
  await act(async () => { first.resolve({ ...settings, routerUsername: 'earlier-account' }); });
  expect(result.current.settings).toBe(settings);
  expect(router.reportLoginState.mock.calls).toEqual([['first', 'cancelled'], ['second', 'presented']]);
  act(() => setDataOwnerGeneration('owner-c', 3));
  expect(result.current.settings).toBeNull();
});

it('keeps login closed until the host acknowledges the request and skips a pending migration', async () => {
  const { router, result, request } = setup();
  const acknowledgement = Promise.withResolvers<boolean>();
  router.reportLoginState.mockReturnValueOnce(acknowledgement.promise);
  await act(async () => { request('timed-out'); });
  expect(result.current.settings).toBeNull();
  await act(async () => { acknowledgement.resolve(false); });
  expect(result.current.settings).toBeNull();
  router.get.mockResolvedValueOnce({ ...settings, connectionUnavailable: 'owner-claim-pending' });
  await act(async () => { request('migration'); });
  expect(result.current.settings).toBeNull();
  expect(router.reportLoginState.mock.calls).toEqual([
    ['timed-out', 'presented'], ['timed-out', 'cancelled'], ['migration', 'cancelled'],
  ]);
});
