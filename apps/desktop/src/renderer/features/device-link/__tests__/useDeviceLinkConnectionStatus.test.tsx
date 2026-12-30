// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getDataOwnerGeneration,
  setDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { nextSelectableDevices } from '@/hooks/useControllableDevices';
import { useDeviceLinkConnectionStatus } from '../useDeviceLinkDeviceList';

type StatusPayload = {
  status: 'stopped' | 'connecting' | 'online';
};

type IssueEventPayload = {
  issue: DeviceLinkConnectionIssuePayload | null;
};

let statusListener: ((payload: StatusPayload) => void) | null = null;
let issueListener: ((payload: IssueEventPayload) => void) | null = null;

const initialOwner = getDataOwnerGeneration();
const deviceLink = {
  getState: vi.fn(),
  listDevices: vi.fn(),
  onPresenceChanged: () => () => {},
  onStatusChanged: (listener: (payload: StatusPayload) => void) => {
    statusListener = listener;
    return () => { statusListener = null; };
  },
  onConnectionIssue: (listener: (payload: IssueEventPayload) => void) => {
    issueListener = listener;
    return () => { issueListener = null; };
  },
  onSettingsChanged: () => () => {},
};

describe('useDeviceLinkConnectionStatus', () => {
  beforeEach(() => {
    vi.stubGlobal('electronAPI', { deviceLink });
  });

  afterEach(() => {
    cleanup();
    setDataOwnerGeneration(initialOwner.dataOwnerId);
    vi.unstubAllGlobals();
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

    deviceLink.getState = getState;
    deviceLink.listDevices = listDevices;
    setDataOwnerGeneration('owner-a');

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
      setDataOwnerGeneration('owner-b');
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

    deviceLink.getState = getState;
    deviceLink.listDevices = vi.fn(async () => ({ devices: [] }));
    setDataOwnerGeneration('user-a');

    const { result } = renderHook(() => useDeviceLinkConnectionStatus());

    await waitFor(() => {
      expect(result.current.linkStatus).toBe('stopped');
      expect(result.current.connectionIssue?.kind).toBe('agent-net-relay-down');
    });

    act(() => {
      setDataOwnerGeneration('user-b');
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
