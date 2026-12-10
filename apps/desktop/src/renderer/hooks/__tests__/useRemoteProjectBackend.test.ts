// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useRemoteProjectBackend } from '../useRemoteProjectBackend';

afterEach(() => {
  cleanup();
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
