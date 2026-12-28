// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import {
  __testing as remoteCodexTesting,
  isMcprInstanceCodexExecServerSupported,
  isPsbClientCodexExecServerSupported,
  useRemoteCodexExecServerSupport,
} from '../useRemoteCodexExecServerSupport';

describe('useRemoteCodexExecServerSupport', () => {
  const listInstances = vi.fn();
  const listClients = vi.fn();
  const sessionStatus = vi.fn();

  beforeEach(() => {
    remoteCodexTesting.reset();
    listInstances.mockReset();
    listClients.mockReset();
    sessionStatus.mockReset();
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      mekaSettings: {
        router: {
          listInstances,
        },
      },
      psbRemote: {
        listClients,
        sessionStatus,
      },
    };
  });

  afterEach(() => {
    cleanup();
    remoteCodexTesting.reset();
  });

  it('evaluates pure MCPR and PSB client codexExecServer capability predicates', () => {
    const linuxClientWithWindowManagement = {
      id: 'c-linux-wm',
      platform: 'linux',
      capabilities: { windows: true, codexExecServer: true },
    };
    const windowsPlatformClient = {
      id: 'c-win-platform',
      platform: 'windows',
      capabilities: { windows: false, codexExecServer: true },
    };
    const win32PlatformClient = {
      id: 'c-win32-platform',
      platform: 'win32',
      capabilities: { codexExecServer: true },
    };
    const oldLinuxClient = {
      id: 'c-old',
      platform: 'linux',
      capabilities: {},
    };
    const oldLinuxWithWindowManagement = {
      id: 'c-old-wm',
      platform: 'linux',
      capabilities: { windows: true, codexExecServer: undefined },
    };

    expect(isMcprInstanceCodexExecServerSupported({ capabilities: { codexExecServer: true } })).toBe(true);
    expect(isMcprInstanceCodexExecServerSupported({ capabilities: { hostEgress: true } })).toBe(false);
    expect(
      isPsbClientCodexExecServerSupported({
        id: 'c-linux',
        platform: 'linux',
        capabilities: { codexExecServer: true },
      }),
    ).toBe(true);
    expect(isPsbClientCodexExecServerSupported(linuxClientWithWindowManagement)).toBe(true);
    expect(isPsbClientCodexExecServerSupported(windowsPlatformClient)).toBe(false);
    expect(isPsbClientCodexExecServerSupported(win32PlatformClient)).toBe(false);
    expect(isPsbClientCodexExecServerSupported(oldLinuxClient)).toBe(false);
    expect(isPsbClientCodexExecServerSupported(oldLinuxWithWindowManagement)).toBe(false);
  });

  it('detects MCPR instance codexExecServer support and caches lookups', async () => {
    listInstances.mockResolvedValue([
      { id: 'inst-new', capabilities: { hostEgress: true, codexExecServer: true } },
      { id: 'inst-old', capabilities: { hostEgress: true } },
    ]);

    const { result, rerender } = renderHook(
      ({ hostId }: { hostId: string | null }) =>
        useRemoteCodexExecServerSupport({ remoteHostId: hostId }),
      { initialProps: { hostId: 'mcpr:inst-new' } },
    );

    await waitFor(() => expect(result.current).toBe(true));
    expect(listInstances).toHaveBeenCalledTimes(1);

    rerender({ hostId: 'mcpr:inst-old' });
    await waitFor(() => expect(result.current).toBe(false));
    expect(listInstances).toHaveBeenCalledTimes(1);
  });

  it('resolves PSB session client capability and blocks Windows or legacy PSB clients', async () => {
    sessionStatus.mockImplementation(async ({ sessionId }: { sessionId: string }) => ({
      session: { clientId: sessionId === 'sess-linux' ? 'client-linux' : 'client-win' },
    }));
    listClients.mockResolvedValue({
      clients: [
        {
          id: 'client-linux',
          online: true,
          platform: 'linux',
          capabilities: { windows: true, codexExecServer: true },
        },
        {
          id: 'client-win',
          online: true,
          platform: 'win32',
          capabilities: { windows: true, codexExecServer: true },
        },
      ],
    });

    const { result, rerender } = renderHook(
      ({ hostId }: { hostId: string | null }) =>
        useRemoteCodexExecServerSupport({ remoteHostId: hostId }),
      { initialProps: { hostId: 'psb:sess-linux' } },
    );

    await waitFor(() => expect(result.current).toBe(true));

    rerender({ hostId: 'psb:sess-win' });
    await waitFor(() => expect(result.current).toBe(false));
  });

  it('checks online Linux PSB clients for psbAutoReview and skips IPC for local/ssh targets', async () => {
    listClients.mockResolvedValue({
      clients: [
        {
          id: 'c-offline',
          online: false,
          platform: 'linux',
          capabilities: { windows: false, codexExecServer: true },
        },
        {
          id: 'c-win',
          online: true,
          platform: 'windows',
          capabilities: { windows: true, codexExecServer: true },
        },
      ],
    });

    const localHook = renderHook(() =>
      useRemoteCodexExecServerSupport({ remoteHostId: 'ssh:box-1' }),
    );
    expect(localHook.result.current).toBe(false);
    expect(listClients).not.toHaveBeenCalled();
    expect(listInstances).not.toHaveBeenCalled();

    const reviewHook = renderHook(() =>
      useRemoteCodexExecServerSupport({ psbAutoReview: true }),
    );
    await waitFor(() => expect(listClients).toHaveBeenCalledTimes(1));
    expect(reviewHook.result.current).toBe(false);

    remoteCodexTesting.reset();
    listClients.mockResolvedValue({
      clients: [
        {
          id: 'c-linux-online',
          online: true,
          platform: 'linux',
          capabilities: { windows: false, codexExecServer: true },
        },
      ],
    });
    const reviewOnlineHook = renderHook(() =>
      useRemoteCodexExecServerSupport({ psbAutoReview: true }),
    );
    await waitFor(() => expect(reviewOnlineHook.result.current).toBe(true));
  });

  it('does not negative-cache null PSB session clientId and bounds psbSessionClientCache to 128 entries (P2-2)', async () => {
    listClients.mockResolvedValue({
      clients: [
        {
          id: 'client-linux',
          online: true,
          platform: 'linux',
          capabilities: { windows: false, codexExecServer: true },
        },
      ],
    });
    sessionStatus
      .mockResolvedValueOnce({ session: { clientId: null } })
      .mockResolvedValueOnce({ session: { clientId: 'client-linux' } });

    const first = renderHook(() =>
      useRemoteCodexExecServerSupport({ remoteHostId: 'psb:sess-unbound' }),
    );
    await waitFor(() => expect(sessionStatus).toHaveBeenCalledTimes(1));
    expect(first.result.current).toBe(false);
    expect(remoteCodexTesting.psbSessionClientCacheSize()).toBe(0);
    first.unmount();

    const second = renderHook(() =>
      useRemoteCodexExecServerSupport({ remoteHostId: 'psb:sess-unbound' }),
    );
    await waitFor(() => expect(second.result.current).toBe(true));
    expect(sessionStatus).toHaveBeenCalledTimes(2);
    expect(remoteCodexTesting.psbSessionClientCacheSize()).toBe(1);
    second.unmount();

    sessionStatus.mockImplementation(async () => ({ session: { clientId: 'client-linux' } }));
    const total = remoteCodexTesting.psbSessionClientCacheMaxSize + 5;
    const boundedHook = renderHook(
      ({ hostId }: { hostId: string }) => useRemoteCodexExecServerSupport({ remoteHostId: hostId }),
      { initialProps: { hostId: 'psb:sess-0' } },
    );
    await waitFor(() => expect(boundedHook.result.current).toBe(true));
    for (let index = 1; index < total; index += 1) {
      boundedHook.rerender({ hostId: `psb:sess-${index}` });
      await waitFor(() => expect(sessionStatus).toHaveBeenCalledWith({ sessionId: `sess-${index}` }));
    }
    boundedHook.unmount();
    expect(remoteCodexTesting.psbSessionClientCacheSize()).toBe(
      remoteCodexTesting.psbSessionClientCacheMaxSize,
    );
  });
});
