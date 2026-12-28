// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { __testing as dataOwnerTesting, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useRemoteProjectBackend } from '../useRemoteProjectBackend';

afterEach(() => {
  cleanup();
  dataOwnerTesting.reset();
  vi.unstubAllGlobals();
});

it('defaults to MCPRouter, shares one read and publishes the effective backend after saving', async () => {
  const getP4 = vi.fn().mockResolvedValue({});
  const setRemoteProjectBackend = vi.fn().mockResolvedValue({
    remoteProjectBackend: 'psb', remoteProjectBackendSource: 'config',
  });
  vi.stubGlobal('electronAPI', { mekaSettings: { getP4, setRemoteProjectBackend } });
  const first = renderHook(useRemoteProjectBackend);
  const second = renderHook(useRemoteProjectBackend);
  expect(first.result.current).toMatchObject({ backend: 'mcpr', loaded: false });
  await waitFor(() => expect(second.result.current).toMatchObject({ backend: 'mcpr', source: 'default', loaded: true }));
  expect(getP4).toHaveBeenCalledOnce();
  await act(() => first.result.current.setBackend('psb').then(() => undefined));
  expect(setRemoteProjectBackend).toHaveBeenCalledWith('psb');
  expect(second.result.current).toMatchObject({ backend: 'psb', source: 'config', loaded: true });
});

it('resets loaded state and reloads effective backend when the data owner switches', async () => {
  setDataOwnerGeneration('user-a', 1);
  const userBRead = Promise.withResolvers<{ remoteProjectBackend: 'mcpr' | 'psb'; remoteProjectBackendSource: 'config' | 'default' }>();
  const getP4 = vi.fn()
    .mockResolvedValueOnce({ remoteProjectBackend: 'psb', remoteProjectBackendSource: 'config' })
    .mockImplementationOnce(() => userBRead.promise);
  vi.stubGlobal('electronAPI', { mekaSettings: { getP4 } });
  const hook = renderHook(useRemoteProjectBackend);
  await waitFor(() => expect(hook.result.current).toMatchObject({ backend: 'psb', source: 'config', loaded: true }));

  act(() => {
    setDataOwnerGeneration('user-b', 2);
  });
  expect(hook.result.current).toMatchObject({ backend: 'mcpr', loaded: false });
  await waitFor(() => expect(getP4).toHaveBeenCalledTimes(2));

  await act(async () => {
    userBRead.resolve({ remoteProjectBackend: 'mcpr', remoteProjectBackendSource: 'default' });
  });
  await waitFor(() => expect(hook.result.current).toMatchObject({ backend: 'mcpr', source: 'default', loaded: true }));
});
