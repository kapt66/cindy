// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { MekaP4Settings } from '../../../shared/meka-settings';
import { useMekaP4Settings } from '../useMekaP4Settings';
import { useRemoteProjectBackend } from '../useRemoteProjectBackend';

const initial: MekaP4Settings = {
  p4RootPath: null, localServerPath: null, subfolders: [], extraDirs: [], revertP4AfterShelve: true,
  readOnlyBecauseFutureSchema: false, remoteProjectBackend: 'mcpr', remoteProjectBackendSource: 'default',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shares one read and publishes directory writes, clears, and refreshes to every subscriber without a push bridge', async () => {
  let stored = initial;
  const getP4 = vi.fn(async () => stored);
  const setP4Root = vi.fn(async (p4RootPath: string) => stored = { ...stored, p4RootPath });
  const setLocalServerPath = vi.fn(async (localServerPath: string | null) => stored = { ...stored, localServerPath });
  vi.stubGlobal('electronAPI', { mekaSettings: { getP4, setP4Root, setLocalServerPath } });
  const first = renderHook(useMekaP4Settings);
  const second = renderHook(useMekaP4Settings);
  await waitFor(() => expect(second.result.current.settings).toEqual(initial));
  expect(getP4).toHaveBeenCalledOnce();

  await act(async () => { await first.result.current.setP4Root('/saga2'); });
  expect(second.result.current.settings?.p4RootPath).toBe('/saga2');
  await act(async () => { await second.result.current.setLocalServerPath('/server'); });
  expect(first.result.current.settings?.localServerPath).toBe('/server');
  await act(async () => { await first.result.current.setLocalServerPath(null); });
  expect(second.result.current.settings?.localServerPath).toBeNull();
  expect(setLocalServerPath).toHaveBeenLastCalledWith(null);

  stored = { ...stored, subfolders: [{ name: 'saga2_json' }] };
  await act(async () => { await second.result.current.refresh(); });
  expect(first.result.current.settings?.subfolders).toEqual([{ name: 'saga2_json' }]);
  expect(getP4).toHaveBeenCalledTimes(2);
});

it('keeps newer pushes over delayed reads and save replies and detaches the one shared listener', async () => {
  const read = Promise.withResolvers<MekaP4Settings>();
  const write = Promise.withResolvers<MekaP4Settings>();
  const unsubscribe = vi.fn();
  const onP4Changed = vi.fn<(callback: (settings: MekaP4Settings) => void) => () => void>(() => unsubscribe);
  const setP4Root = vi.fn(() => write.promise);
  vi.stubGlobal('electronAPI', { mekaSettings: { getP4: () => read.promise, setP4Root, onP4Changed } });
  const paths = renderHook(useMekaP4Settings);
  const backend = renderHook(useRemoteProjectBackend);
  expect(onP4Changed).toHaveBeenCalledOnce();
  const publish = onP4Changed.mock.calls[0][0];
  const received: MekaP4Settings = { ...initial, localServerPath: '/remote-server', remoteProjectBackend: 'psb',
    remoteProjectBackendSource: 'config' };
  await act(async () => {
    publish(received);
    read.resolve(initial);
  });
  expect(paths.result.current.settings).toEqual(received);
  expect(backend.result.current).toMatchObject({ backend: 'psb', source: 'config', loaded: true });

  const saving = paths.result.current.setP4Root('/older');
  await waitFor(() => expect(setP4Root).toHaveBeenCalledWith('/older'));
  const newer = { ...received, p4RootPath: '/newer' };
  await act(async () => {
    publish(newer);
    write.resolve({ ...received, p4RootPath: '/older' });
    await saving;
  });
  expect(paths.result.current.settings).toEqual(newer);
  paths.unmount();
  expect(unsubscribe).not.toHaveBeenCalled();
  backend.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});
