// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getDataOwnerGeneration,
  setDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { nextSelectableDevices } from '@/hooks/useControllableDevices';

type StatusPayload = {
  status: 'stopped' | 'connecting' | 'online';
};

type IssueEventPayload = {
  issue: DeviceLinkConnectionIssuePayload | null;
};

let statusListener: ((payload: StatusPayload) => void) | null = null;
let issueListener: ((payload: IssueEventPayload) => void) | null = null;

describe('useDeviceLinkConnectionStatus', () => {
  const initialOwner = getDataOwnerGeneration();

  beforeEach(() => {
    statusListener = null;
    issueListener = null;
  });

  afterEach(() => {
    setDataOwnerGeneration(initialOwner.dataOwnerId, initialOwner.generation + 1);
    vi.restoreAllMocks();
  });

  it('tracks getState, onStatusChanged, onConnectionIssue, selfDeviceId, and resets on owner change', async () => {
    const initialIssue: DeviceLinkConnectionIssuePayload = {
      kind: 'agent-net-relay-down',
      detail: 'relay down',
      at: 1000,
    };
    const getState = vi.fn<
      () => Promise<{
        linkStatus: 'stopped' | 'connecting' | 'online';
        connectionIssue: DeviceLinkConnectionIssuePayload | null;
      }>
    >(async () => ({
      linkStatus: 'stopped',
      connectionIssue: initialIssue,
    }));
    const listDevices = vi.fn(async () => ({
      devices: [
        {
          deviceId: 'self-dev-1',
          name: 'This PC',
          platform: 'win32',
          app: 'cindy',
          appVersion: '1.0.0',
          lastSeenAt: '2026-12-01T00:00:00Z',
          busy: false,
          isSelf: true,
          online: true,
          controlEnabled: true,
          remoteControlEnabled: true,
        },
      ],
    }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        deviceLink: {
          getState,
          listDevices,
          onPresenceChanged: vi.fn(() => vi.fn()),
          onStatusChanged: vi.fn((cb: (payload: StatusPayload) => void) => {
            statusListener = cb;
            return vi.fn();
          }),
          onConnectionIssue: vi.fn((cb: (payload: IssueEventPayload) => void) => {
            issueListener = cb;
            return vi.fn();
          }),
          onSettingsChanged: vi.fn(() => vi.fn()),
        },
      },
    });

    vi.resetModules();
    const ownerGen = await import('@/contexts/dataOwnerGeneration');
    ownerGen.setDataOwnerGeneration('owner-a', 1);
    const { useDeviceLinkConnectionStatus } = await import('../useDeviceLinkDeviceList');

    const { result } = renderHook(() => useDeviceLinkConnectionStatus());

    await waitFor(() => {
      expect(result.current.linkStatus).toBe('stopped');
      expect(result.current.connectionIssue?.kind).toBe('agent-net-relay-down');
    });

    act(() => {
      statusListener?.({ status: 'online' });
    });

    await waitFor(() => {
      expect(result.current.linkStatus).toBe('online');
      expect(result.current.connectionIssue).toBeNull();
      expect(result.current.selfDeviceId).toBe('self-dev-1');
    });

    const nextIssue: DeviceLinkConnectionIssuePayload = {
      kind: 'unstable',
      detail: 'flapping',
      at: 2000,
    };
    act(() => {
      issueListener?.({ issue: nextIssue });
    });
    expect(result.current.connectionIssue?.kind).toBe('unstable');
    act(() => {
      statusListener?.({ status: 'online' });
    });
    expect(result.current.connectionIssue).toBeNull();

    getState.mockResolvedValueOnce({
      linkStatus: 'connecting',
      connectionIssue: null,
    });
    listDevices.mockResolvedValueOnce({
      devices: [
        {
          deviceId: 'self-dev-b',
          name: 'Owner B PC',
          platform: 'win32',
          app: 'cindy',
          appVersion: '1.0.0',
          lastSeenAt: '2026-12-01T00:00:02Z',
          busy: false,
          isSelf: true,
          online: true,
          controlEnabled: true,
          remoteControlEnabled: true,
        },
      ],
    });
    act(() => {
      ownerGen.setDataOwnerGeneration('owner-b', 2);
    });

    await waitFor(() => {
      expect(result.current.linkStatus).toBe('connecting');
      expect(result.current.selfDeviceId).toBe('self-dev-b');
      expect(result.current.connectionIssue).toBeNull();
    });
  });

  it('notifies subscribers immediately on owner switch from stopped state while devices is null', async () => {
    const initialIssue: DeviceLinkConnectionIssuePayload = {
      kind: 'agent-net-relay-down',
      detail: 'relay down',
      at: 1000,
    };
    const deferred: {
      resolve:
        | ((value: {
            linkStatus: 'stopped' | 'connecting' | 'online';
            connectionIssue: DeviceLinkConnectionIssuePayload | null;
          }) => void)
        | null;
    } = { resolve: null };
    const getState = vi
      .fn<
        () => Promise<{
          linkStatus: 'stopped' | 'connecting' | 'online';
          connectionIssue: DeviceLinkConnectionIssuePayload | null;
        }>
      >()
      .mockResolvedValueOnce({
        linkStatus: 'stopped',
        connectionIssue: initialIssue,
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            deferred.resolve = resolve;
          }),
      );

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        deviceLink: {
          getState,
          listDevices: vi.fn(async () => ({ devices: [] })),
          onPresenceChanged: vi.fn(() => vi.fn()),
          onStatusChanged: vi.fn((cb: (payload: StatusPayload) => void) => {
            statusListener = cb;
            return vi.fn();
          }),
          onConnectionIssue: vi.fn((cb: (payload: IssueEventPayload) => void) => {
            issueListener = cb;
            return vi.fn();
          }),
          onSettingsChanged: vi.fn(() => vi.fn()),
        },
      },
    });

    vi.resetModules();
    const ownerGen = await import('@/contexts/dataOwnerGeneration');
    ownerGen.setDataOwnerGeneration('user-a', 1);
    const { useDeviceLinkConnectionStatus } = await import('../useDeviceLinkDeviceList');

    const { result } = renderHook(() => useDeviceLinkConnectionStatus());

    await waitFor(() => {
      expect(result.current.linkStatus).toBe('stopped');
      expect(result.current.connectionIssue?.kind).toBe('agent-net-relay-down');
    });

    act(() => {
      ownerGen.setDataOwnerGeneration('user-b', 2);
    });

    expect(result.current).toEqual({
      linkStatus: null,
      connectionIssue: null,
      selfDeviceId: null,
    });

    deferred.resolve?.({ linkStatus: 'online', connectionIssue: null });
    await waitFor(() => {
      expect(result.current.linkStatus).toBe('online');
    });
  });

  it('preserves nextSelectableDevices loaded semantics when DeviceLink list is null vs ready', () => {
    const initial = { devices: [], loaded: false };
    expect(nextSelectableDevices(initial, null, 'loading')).toBe(initial);
    const loadedEmpty = nextSelectableDevices(initial, [], 'ready');
    expect(loadedEmpty).toEqual({ devices: [], loaded: true });
    const nonAuthoritative = nextSelectableDevices(initial, [], 'ready', false);
    expect(nonAuthoritative.loaded).toBe(false);
  });
});
