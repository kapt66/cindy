// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { __testing as dataOwnerTesting, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { PsbWorkspaceAdminContext } from '../../../../../shared/psb-workspace-admin';
import { useWorkspaceAdminContext } from '../useWorkspaceAdminContext';

function makeContext(workspaceId: string): PsbWorkspaceAdminContext {
  return {
    workspaceId,
    workspaceName: workspaceId,
    hostLabel: 'host-1',
    occupancy: { state: 'occupied', occupiedByMe: true, occupantName: 'tester' },
    streamSupported: true,
    stale: false,
    availability: 'available',
    staleReason: null,
    snapshotSavedAt: null,
    workspaceIdKnown: true,
  } as unknown as PsbWorkspaceAdminContext;
}

function installAdminBridge() {
  const adminContext = vi.fn();
  const listeners = new Set<(event: unknown, ownerStamp?: unknown) => void>();
  const bridge = {
    adminContext,
    onAdminContextChanged: vi.fn((handler: (event: unknown, ownerStamp?: unknown) => void) => {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    }),
    adminStreamStart: vi.fn(),
    adminStreamStop: vi.fn(),
    adminStreamStatus: vi.fn(),
    onAdminStreamEvent: vi.fn(() => () => undefined),
    occupyWorkspace: vi.fn(),
    releaseWorkspace: vi.fn(),
    openWebWorkspace: vi.fn(),
  };
  (window as unknown as { electronAPI?: { psbRemote?: unknown } }).electronAPI = { psbRemote: bridge };
  return {
    adminContext,
    push: (event: unknown, ownerStamp?: unknown) => {
      for (const listener of [...listeners]) listener(event, ownerStamp);
    },
  };
}

afterEach(() => {
  cleanup();
  dataOwnerTesting.reset();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  vi.clearAllMocks();
});

describe('useWorkspaceAdminContext', () => {
  it('clears admin context on owner switch, drops stale reads and pushes, and reloads for the new owner', async () => {
    setDataOwnerGeneration('user-a', 1);
    const { adminContext, push } = installAdminBridge();
    const userAResponse = Promise.withResolvers<{ context: PsbWorkspaceAdminContext | null }>();
    const userBResponse = Promise.withResolvers<{ context: PsbWorkspaceAdminContext | null }>();
    adminContext
      .mockResolvedValueOnce({ context: makeContext('ws-user-a') })
      .mockImplementationOnce(() => userAResponse.promise)
      .mockImplementationOnce(() => userBResponse.promise);

    const { result } = renderHook(() => useWorkspaceAdminContext({ localSessionId: 'session-1' }));
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
      expect(result.current.context?.workspaceId).toBe('ws-user-a');
    });

    const staleRefresh = result.current.refresh();
    await waitFor(() => expect(adminContext).toHaveBeenCalledTimes(2));

    act(() => {
      setDataOwnerGeneration('user-b', 2);
    });
    expect(result.current.context).toBeNull();
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(adminContext).toHaveBeenCalledTimes(3));

    await act(async () => {
      userAResponse.resolve({ context: makeContext('ws-user-a-stale') });
      await staleRefresh;
    });
    expect(result.current.context).toBeNull();

    act(() => {
      push(
        { localSessionId: 'session-1', context: makeContext('ws-user-a-push') },
        { dataOwnerId: 'user-a', ownerGeneration: 1 },
      );
    });
    expect(result.current.context).toBeNull();

    await act(async () => {
      userBResponse.resolve({ context: makeContext('ws-user-b') });
    });
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
      expect(result.current.context?.workspaceId).toBe('ws-user-b');
    });
  });
});
