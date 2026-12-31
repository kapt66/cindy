// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  __testing as hubTesting,
  clearMekaHubSelectionOrigin,
  getMekaHubSelectionOrigin,
  isSelectionOwnedByMekaHub,
  markSelectedFromMekaHub,
  matchesMekaHubSelectionOrigin,
  useMekaHubSelectionOrigin,
  useMekaProviderHubCatalog,
} from '../useMekaProviderHubCatalog';
import {
  __testing as ownerTesting,
  setDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedSource,
} from '../../../shared/mekaProviderHub';

function makeSource(
  overrides: Partial<MekaProviderHubSharedSource> = {},
): MekaProviderHubSharedSource {
  return {
    sourceId: 'mhs_1',
    ownerPersonId: 1,
    ownerName: 'Alice',
    hostDeviceId: 'dev-1',
    hostDeviceName: 'Alice Mac',
    localProviderId: 'openai',
    providerName: 'OpenAI',
    providerKind: 'api',
    cindyShareId: 'sh-1',
    deviceKey: 'share:sh-1',
    bindMode: 'share',
    membershipState: 'synced',
    hostOnline: true,
    sourceStatus: 'open',
    models: [
      {
        modelId: 'm1',
        modelKey: 'gpt-5.4',
        displayName: 'GPT-5.4',
        agents: { codex: { wireModelId: 'gpt-5.4' } },
        effectiveStatus: 'open',
      },
    ],
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<MekaProviderHubCatalogSnapshot> = {}): MekaProviderHubCatalogSnapshot {
  return {
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    fetchedAt: 1000,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  hubTesting.reset();
  ownerTesting.reset();
  Reflect.deleteProperty(window, 'electronAPI');
});

describe('useMekaProviderHubCatalog', () => {
  it('degrades gracefully when electronAPI.mekaProviderHub is absent', () => {
    const { result } = renderHook(() => useMekaProviderHubCatalog());
    expect(result.current.catalog.status).toBe('idle');
    expect(result.current.catalog.assignedGroup).toBeNull();
    expect(result.current.catalog.sharedSources).toEqual([]);
    expect(result.current.refreshing).toBe(false);
  });

  it('loads initial catalog, preserves assignedGroup, receives push updates, and tracks refresh loading state', async () => {
    let pushedHandler: ((snapshot: MekaProviderHubCatalogSnapshot) => void) | null = null;
    let resolveRefresh: ((snapshot: MekaProviderHubCatalogSnapshot) => void) | null = null;
    const initial = makeSnapshot({
      assignedGroup: { groupId: 'mhg_1', name: 'Core Team', status: 'open' },
      managedShareIds: ['sh-1'],
    });
    const refreshed = makeSnapshot({
      fetchedAt: 2000,
      assignedGroup: { groupId: 'mhg_1', name: 'Core Team', status: 'paused' },
      managedShareIds: ['sh-1', 'sh-2'],
    });
    const pushed = makeSnapshot({
      fetchedAt: 3000,
      assignedGroup: null,
      managedShareIds: ['sh-3'],
    });

    Object.assign(window, {
      electronAPI: {
        mekaProviderHub: {
          getCatalog: vi.fn().mockResolvedValue(initial),
          refreshCatalog: vi.fn(
            () =>
              new Promise<MekaProviderHubCatalogSnapshot>((resolve) => {
                resolveRefresh = resolve;
              }),
          ),
          onCatalogChanged: vi.fn((cb: (snapshot: MekaProviderHubCatalogSnapshot) => void) => {
            pushedHandler = cb;
            return () => {
              pushedHandler = null;
            };
          }),
        },
      },
    });

    const { result } = renderHook(() => useMekaProviderHubCatalog());
    await waitFor(() => {
      expect(result.current.catalog.status).toBe('ready');
      expect(result.current.catalog.assignedGroup).toEqual({
        groupId: 'mhg_1',
        name: 'Core Team',
        status: 'open',
      });
      expect(result.current.catalog.managedShareIds).toEqual(['sh-1']);
    });

    let refreshPromise: Promise<MekaProviderHubCatalogSnapshot> | undefined;
    act(() => {
      refreshPromise = result.current.refresh();
    });
    expect(result.current.refreshing).toBe(true);

    await act(async () => {
      resolveRefresh?.(refreshed);
      await refreshPromise;
    });
    expect(result.current.refreshing).toBe(false);
    expect(result.current.catalog.assignedGroup).toEqual({
      groupId: 'mhg_1',
      name: 'Core Team',
      status: 'paused',
    });
    expect(result.current.catalog.managedShareIds).toEqual(['sh-1', 'sh-2']);

    act(() => {
      pushedHandler?.(pushed);
    });
    expect(result.current.catalog.assignedGroup).toBeNull();
    expect(result.current.catalog.managedShareIds).toEqual(['sh-3']);
  });

  it('prewarms cold-start catalog synchronously from localStorage cache before IPC resolves', async () => {
    setDataOwnerGeneration('user-1', 1);
    const initial = makeSnapshot({
      assignedGroup: { groupId: 'mhg_1', name: 'Test', status: 'open' },
      sharedSources: [makeSource({ lastError: 'sensitive-internal-detail' })],
      managedShareIds: ['sh-1'],
    });
    let resolveSecondBoot: ((snapshot: MekaProviderHubCatalogSnapshot) => void) | null = null;
    Object.assign(window, {
      electronAPI: {
        mekaProviderHub: {
          getCatalog: vi.fn().mockResolvedValue(initial),
          refreshCatalog: vi.fn().mockResolvedValue(initial),
          onCatalogChanged: vi.fn(() => () => undefined),
        },
      },
    });

    const first = renderHook(() => useMekaProviderHubCatalog());
    await waitFor(() => {
      expect(first.result.current.catalog.status).toBe('ready');
    });
    first.unmount();

    const cacheKey = hubTesting.catalogCacheStorageKey();
    expect(cacheKey).toBeTruthy();
    const rawCached = window.localStorage.getItem(cacheKey!);
    expect(rawCached).toBeTruthy();
    expect(rawCached).not.toContain('sensitive-internal-detail');

    hubTesting.reset({ keepStorage: true });
    Object.assign(window, {
      electronAPI: {
        mekaProviderHub: {
          getCatalog: vi.fn(
            () =>
              new Promise<MekaProviderHubCatalogSnapshot>((resolve) => {
                resolveSecondBoot = resolve;
              }),
          ),
          refreshCatalog: vi.fn(),
          onCatalogChanged: vi.fn(() => () => undefined),
        },
      },
    });

    const second = renderHook(() => useMekaProviderHubCatalog());
    expect(second.result.current.catalog.status).toBe('ready');
    expect(second.result.current.catalog.assignedGroup?.name).toBe('Test');
    expect(second.result.current.catalog.managedShareIds).toEqual(['sh-1']);

    await waitFor(() => {
      expect(resolveSecondBoot).not.toBeNull();
    });
    await act(async () => {
      resolveSecondBoot?.({
        status: 'idle',
        fetchedAt: null,
        error: null,
        assignedGroup: null,
        sub2apiPolicy: { models: [] },
        sharedSources: [],
        managedShareIds: [],
      });
    });
    expect(second.result.current.catalog.status).toBe('ready');
    expect(second.result.current.catalog.assignedGroup?.name).toBe('Test');
    expect(second.result.current.catalog.managedShareIds).toEqual(['sh-1']);
  });

  it('isolates IPC errors without crashing and resets on data owner switch', async () => {
    const getCatalog = vi
      .fn()
      .mockRejectedValueOnce(new Error('psb unreachable'))
      .mockResolvedValueOnce(makeSnapshot({ managedShareIds: ['sh-next'] }));
    Object.assign(window, {
      electronAPI: {
        mekaProviderHub: {
          getCatalog,
          refreshCatalog: vi.fn().mockRejectedValue(new Error('refresh failed')),
          onCatalogChanged: vi.fn(() => () => undefined),
        },
      },
    });

    const { result } = renderHook(() => useMekaProviderHubCatalog());
    await waitFor(() => {
      expect(result.current.catalog.status).toBe('error');
      expect(result.current.catalog.sharedSources).toEqual([]);
    });

    act(() => {
      setDataOwnerGeneration('user-2', 2);
    });
    await waitFor(() => {
      expect(result.current.catalog.status).toBe('ready');
      expect(result.current.catalog.managedShareIds).toEqual(['sh-next']);
    });
  });

  it('isolates selectionOrigin per scope, persists across restart, and determines managed share/own_device ownership deterministically', () => {
    setDataOwnerGeneration('user-1', 1);
    const draftHook = renderHook(() => useMekaHubSelectionOrigin('draft'));
    const sessionHook = renderHook(() => useMekaHubSelectionOrigin('session-1'));
    expect(draftHook.result.current).toBeNull();
    expect(sessionHook.result.current).toBeNull();

    act(() => {
      markSelectedFromMekaHub(
        {
          deviceId: null,
          providerId: 'openai',
          modelId: 'gpt-5.4',
        },
        'draft',
      );
      markSelectedFromMekaHub(
        {
          deviceId: null,
          providerId: 'anthropic',
          modelId: 'claude-sonnet-4-5',
        },
        'session-1',
      );
    });
    expect(draftHook.result.current?.providerId).toBe('openai');
    expect(sessionHook.result.current?.providerId).toBe('anthropic');
    expect(
      matchesMekaHubSelectionOrigin(
        { deviceId: null, providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
        'session-1',
      ),
    ).toBe(true);
    expect(
      matchesMekaHubSelectionOrigin(
        { deviceId: null, providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
        'draft',
      ),
    ).toBe(false);

    draftHook.unmount();
    sessionHook.unmount();
    hubTesting.reset({ keepStorage: true });

    expect(getMekaHubSelectionOrigin('draft')).toEqual({
      deviceId: null,
      providerId: 'openai',
      modelId: 'gpt-5.4',
    });
    expect(getMekaHubSelectionOrigin('session-1')).toEqual({
      deviceId: null,
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    });

    const catalog = makeSnapshot({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_share',
          bindMode: 'share',
          cindyShareId: 'sh-1',
          deviceKey: 'share:sh-1',
          localProviderId: 'openai',
        }),
        makeSource({
          sourceId: 'mhs_own',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'anthropic',
        }),
        makeSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'openai',
        }),
      ],
      managedShareIds: ['sh-1'],
    });

    expect(
      isSelectionOwnedByMekaHub(
        catalog,
        { deviceId: 'share:sh-1', providerId: 'openai', modelId: 'gpt-5.4' },
        null,
      ),
    ).toBe(true);
    expect(
      isSelectionOwnedByMekaHub(
        catalog,
        { deviceId: 'dev-own-1', providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
        null,
      ),
    ).toBe(true);
    expect(
      isSelectionOwnedByMekaHub(
        catalog,
        { deviceId: 'dev-own-1', providerId: 'unmanaged-private', modelId: 'gpt-5.4' },
        null,
      ),
    ).toBe(false);
    expect(
      isSelectionOwnedByMekaHub(
        catalog,
        { deviceId: null, providerId: 'openai', modelId: 'gpt-5.4' },
        'draft',
      ),
    ).toBe(true);

    act(() => {
      markSelectedFromMekaHub({ deviceId: null, providerId: 'openai', modelId: 'gpt-5.4' }, 'draft');
    });
    const isolatedHook = renderHook(() => useMekaHubSelectionOrigin(null));
    expect(isolatedHook.result.current).toBeNull();
    act(() => {
      markSelectedFromMekaHub({ deviceId: null, providerId: 'other', modelId: 'other' }, null);
      clearMekaHubSelectionOrigin(null);
    });
    expect(getMekaHubSelectionOrigin('draft')).toEqual({
      deviceId: null,
      providerId: 'openai',
      modelId: 'gpt-5.4',
    });

    act(() => {
      clearMekaHubSelectionOrigin('draft');
    });
    expect(getMekaHubSelectionOrigin('draft')).toBeNull();
    expect(getMekaHubSelectionOrigin('session-1')?.providerId).toBe('anthropic');

    act(() => {
      setDataOwnerGeneration('user-3', 3);
    });
    expect(getMekaHubSelectionOrigin('session-1')).toBeNull();
  });

  it('skips localStorage persistence when dataOwnerId is null and rejects stale ownerStamp catalog pushes', async () => {
    let pushedHandler:
      | ((snapshot: MekaProviderHubCatalogSnapshot, ownerStamp?: { dataOwnerId: string | null; ownerGeneration: number }) => void)
      | null = null;
    const getCatalog = vi
      .fn()
      .mockResolvedValueOnce(makeSnapshot({ managedShareIds: ['sh-anon'] }))
      .mockResolvedValueOnce(makeSnapshot({ managedShareIds: ['sh-user-1'] }))
      .mockResolvedValueOnce(makeSnapshot({ managedShareIds: ['sh-user-2'] }));
    Object.assign(window, {
      electronAPI: {
        mekaProviderHub: {
          getCatalog,
          refreshCatalog: vi.fn(),
          onCatalogChanged: vi.fn((cb: typeof pushedHandler) => {
            pushedHandler = cb;
            return () => undefined;
          }),
        },
      },
    });

    expect(hubTesting.catalogCacheStorageKey()).toBeNull();
    expect(hubTesting.selectionOriginStorageKey()).toBeNull();

    const { result } = renderHook(() => useMekaProviderHubCatalog());
    await waitFor(() => {
      expect(result.current.catalog.managedShareIds).toEqual(['sh-anon']);
    });
    act(() => {
      markSelectedFromMekaHub({ deviceId: null, providerId: 'openai', modelId: 'gpt-5.4' }, 'draft');
    });
    expect(getMekaHubSelectionOrigin('draft')?.providerId).toBe('openai');
    expect(window.localStorage.length).toBe(0);

    act(() => {
      setDataOwnerGeneration('user-1', 1);
    });
    await waitFor(() => {
      expect(result.current.catalog.managedShareIds).toEqual(['sh-user-1']);
    });

    act(() => {
      setDataOwnerGeneration('user-2', 2);
    });
    await waitFor(() => {
      expect(result.current.catalog.managedShareIds).toEqual(['sh-user-2']);
    });

    act(() => {
      pushedHandler?.(makeSnapshot({ managedShareIds: ['sh-stale-from-user-1'] }), {
        dataOwnerId: 'user-1',
        ownerGeneration: 1,
      });
    });
    expect(result.current.catalog.managedShareIds).toEqual(['sh-user-2']);
    const user2Key = hubTesting.catalogCacheStorageKey('user-2');
    expect(user2Key).toBeTruthy();
    expect(window.localStorage.getItem(user2Key!)).toContain('sh-user-2');
    expect(window.localStorage.getItem(user2Key!)).not.toContain('sh-stale-from-user-1');
  });

  it('preserves normalized source customName across IPC snapshots and localStorage cache', async () => {
    setDataOwnerGeneration('user-custom-name', 1);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        mekaProviderHub: {
          getCatalog: vi.fn().mockResolvedValue(
            makeSnapshot({
              sharedSources: [
                makeSource({
                  sourceId: 'mhs_named',
                  providerName: 'OpenAI',
                  customName: '  OpenAI 主力  ',
                }),
              ],
            }),
          ),
          refreshCatalog: vi.fn(),
          onCatalogChanged: vi.fn(() => () => undefined),
        },
      },
    });

    const { result, unmount } = renderHook(() => useMekaProviderHubCatalog());
    await waitFor(() => {
      expect(result.current.catalog.sharedSources[0]?.sourceId).toBe('mhs_named');
    });

    const cacheKey = hubTesting.catalogCacheStorageKey('user-custom-name');
    expect(cacheKey).toBeTruthy();
    const cachedRaw = window.localStorage.getItem(cacheKey!);
    expect(cachedRaw).toContain('"customName":"OpenAI 主力"');

    unmount();
    hubTesting.reset({ keepStorage: true });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        mekaProviderHub: {
          getCatalog: vi.fn(() => new Promise(() => undefined)),
          refreshCatalog: vi.fn(),
          onCatalogChanged: vi.fn(() => () => undefined),
        },
      },
    });
    const rehydrated = renderHook(() => useMekaProviderHubCatalog());
    expect(rehydrated.result.current.catalog.sharedSources[0]?.customName).toBe('OpenAI 主力');
  });
});
