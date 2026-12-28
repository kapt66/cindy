import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  userDataDir: '',
  ownerId: 'owner-a',
  scopeKey: 'cloud:owner-a:1',
  unstable: false,
  ownerScopedCalls: 0,
  invalidationListeners: new Set<() => void>(),
  adminDispose: vi.fn(),
}));

vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => state.scopeKey,
  activeStableOwnerScopeKey: () => (state.unstable ? null : state.scopeKey),
  onAppSessionInvalidated: (listener: () => void) => {
    state.invalidationListeners.add(listener);
    return () => { state.invalidationListeners.delete(listener); };
  },
  ownerScopedUserDataPath: (...parts: string[]) => {
    state.ownerScopedCalls += 1;
    return path.join(state.userDataDir, 'owners', state.ownerId, ...parts);
  },
}));
vi.mock('../../localDb/sessionDispatchSnapshot.js', () => ({
  getSessionRowSnapshot: vi.fn(async () => null),
}));
vi.mock('../index.js', () => ({
  getPsbRemoteService: vi.fn(),
}));
vi.mock('../push.js', () => ({
  broadcastPsbAdminContextChanged: vi.fn(),
  broadcastPsbAdminStreamEvent: vi.fn(),
}));
vi.mock('../adminService.js', () => ({
  createPsbWorkspaceAdminService: vi.fn((deps: { store: unknown }) => ({
    store: deps.store,
    dispose: state.adminDispose,
  })),
}));

import {
  PSB_ADMIN_RECENT_WORKSPACE_FILE,
  disposePsbAdminRecentWorkspaceStore,
  getPsbAdminRecentWorkspaceStore,
} from '../adminRecentRuntime.js';
import {
  disposePsbWorkspaceAdminService,
  getPsbWorkspaceAdminService,
} from '../adminRuntime.js';

const tempDirs: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psb-admin-recent-'));
  tempDirs.push(dir);
  state.userDataDir = dir;
  state.ownerId = 'owner-a';
  state.scopeKey = 'cloud:owner-a:1';
  state.unstable = false;
  state.ownerScopedCalls = 0;
  disposePsbWorkspaceAdminService();
  disposePsbAdminRecentWorkspaceStore();
});

afterEach(() => {
  disposePsbWorkspaceAdminService();
  disposePsbAdminRecentWorkspaceStore();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('adminRecentRuntime owner isolation and disposal', () => {
  it('writes under ownerScopedUserDataPath without reading legacy global files', () => {
    fs.writeFileSync(
      path.join(state.userDataDir, PSB_ADMIN_RECENT_WORKSPACE_FILE),
      JSON.stringify({ lastWorkspaceId: 'legacy-ws', sessions: [], desktopSessions: [], workspaceSnapshots: [] }),
      'utf8',
    );

    const storeA = getPsbAdminRecentWorkspaceStore();
    expect(storeA.read().lastWorkspaceId).toBeNull();
    storeA.rememberWorkspace('ws-owner-a');
    expect(storeA.read().lastWorkspaceId).toBe('ws-owner-a');
    expect(
      fs.existsSync(path.join(state.userDataDir, 'owners', 'owner-a', PSB_ADMIN_RECENT_WORKSPACE_FILE)),
    ).toBe(true);

    disposePsbWorkspaceAdminService();
    state.ownerId = 'owner-b';
    state.scopeKey = 'cloud:owner-b:2';

    const storeB = getPsbAdminRecentWorkspaceStore();
    expect(storeB).not.toBe(storeA);
    expect(storeB.read().lastWorkspaceId).toBeNull();
  });

  it('disposes both admin service and recent workspace store singletons together', () => {
    const firstAdmin = getPsbWorkspaceAdminService();
    const firstStore = getPsbAdminRecentWorkspaceStore();

    disposePsbWorkspaceAdminService();

    expect(state.adminDispose).toHaveBeenCalledOnce();
    expect(getPsbAdminRecentWorkspaceStore()).not.toBe(firstStore);
    expect(getPsbWorkspaceAdminService()).not.toBe(firstAdmin);
  });

  it('auto-disposes and rebuilds an admin singleton created mid-teardown when owner scope changes or session invalidates', () => {
    const adminA = getPsbWorkspaceAdminService() as unknown as { store: ReturnType<typeof getPsbAdminRecentWorkspaceStore> };
    adminA.store.rememberWorkspace('ws-a-mid-teardown');
    expect(adminA.store.read().lastWorkspaceId).toBe('ws-a-mid-teardown');

    state.ownerId = 'owner-b';
    state.scopeKey = 'cloud:owner-b:2';
    const adminB = getPsbWorkspaceAdminService() as unknown as { store: ReturnType<typeof getPsbAdminRecentWorkspaceStore> };
    expect(adminB).not.toBe(adminA);
    expect(adminB.store).not.toBe(adminA.store);
    expect(adminB.store.read().lastWorkspaceId).toBeNull();
    expect(state.adminDispose).toHaveBeenCalledTimes(1);

    for (const listener of state.invalidationListeners) listener();
    expect(state.adminDispose).toHaveBeenCalledTimes(2);
    const adminBAfterInvalidate = getPsbWorkspaceAdminService();
    expect(adminBAfterInvalidate).not.toBe(adminB);
  });

  it('returns uncached no-op stores and uncached admin service without touching ownerScopedUserDataPath when session is unstable', () => {
    state.unstable = true;
    state.ownerScopedCalls = 0;

    const firstStore = getPsbAdminRecentWorkspaceStore();
    const secondStore = getPsbAdminRecentWorkspaceStore();
    expect(firstStore).not.toBe(secondStore);
    expect(firstStore.read().lastWorkspaceId).toBeNull();
    firstStore.rememberWorkspace('ws-during-boundary');
    expect(firstStore.read().lastWorkspaceId).toBeNull();

    const firstAdmin = getPsbWorkspaceAdminService();
    const secondAdmin = getPsbWorkspaceAdminService();
    expect(firstAdmin).not.toBe(secondAdmin);
    expect(state.ownerScopedCalls).toBe(0);

    state.unstable = false;
    const stableStore = getPsbAdminRecentWorkspaceStore();
    expect(getPsbAdminRecentWorkspaceStore()).toBe(stableStore);
    for (const listener of state.invalidationListeners) listener();
    expect(getPsbAdminRecentWorkspaceStore()).not.toBe(stableStore);
  });
});
