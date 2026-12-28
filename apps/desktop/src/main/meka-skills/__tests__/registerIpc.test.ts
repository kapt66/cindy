import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  invalidationListeners: new Set<() => void>(),
  clearPreviewCache: vi.fn(),
  clearSources: vi.fn(),
  handle: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: state.handle },
}));

vi.mock('../../appSessionState.js', () => ({
  onAppSessionInvalidated: (listener: () => void) => {
    state.invalidationListeners.add(listener);
    return () => {
      state.invalidationListeners.delete(listener);
    };
  },
}));

vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: vi.fn(),
}));

vi.mock('../service.js', () => ({
  MekaSkillMarketService: class {
    clearPreviewCache = state.clearPreviewCache;
  },
}));

vi.mock('../sourceManager.js', () => ({
  MekaSkillSourceManager: class {
    clear = state.clearSources;
  },
}));

import { registerMekaSkillIpc } from '../registerIpc.js';

describe('registerMekaSkillIpc session invalidation', () => {
  it('clears both preview cache and source manager on app session invalidation', () => {
    registerMekaSkillIpc();
    expect(state.invalidationListeners.size).toBe(1);

    for (const listener of state.invalidationListeners) {
      listener();
    }

    expect(state.clearPreviewCache).toHaveBeenCalledOnce();
    expect(state.clearSources).toHaveBeenCalledOnce();
  });
});
