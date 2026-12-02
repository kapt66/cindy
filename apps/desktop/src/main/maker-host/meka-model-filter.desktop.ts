import { getAuthState, onAuthStateChange } from '../authManager.js';
import { isAppSessionBoundaryPending, onAppSessionInvalidated } from '../appSessionState.js';
import { getConnectionTokenProvider } from '../cindy-brain/index.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import type { MekaPsbModelAccessDeps } from '../meka-psb/mekaPsbModelAccess.js';
import { createMekaModelFilterReader } from './meka-model-filter-reader.js';

/**
 * Meka 会话模型过滤的 Desktop 装配。
 *
 * 只负责 PSB 身份/端点/token/fetch 的注入与 reader 单例；不依赖模型供应、
 * 目录或 ProviderLogo 等其它 Meka 功能，保证过滤可以独立提交和测试。
 */
const mekaFilterDeps: MekaPsbModelAccessDeps = {
  getAuthState,
  getPsbOrigin: () => resolvePsbEndpoint().origin,
  isOwnerTransitioning: isAppSessionBoundaryPending,
  tokens: {
    getToken: (input) => getConnectionTokenProvider().getToken(input),
    invalidate: (input) => getConnectionTokenProvider().invalidate(input),
  },
  fetch: (input, init) => globalThis.fetch(input, init),
};

let mekaFilters: ReturnType<typeof createMekaModelFilterReader> | undefined;
let disposeMekaFilters: (() => void) | undefined;
let stopped = false;

function ensureMekaFilters(): ReturnType<typeof createMekaModelFilterReader> {
  if (!mekaFilters) {
    const reader = createMekaModelFilterReader(mekaFilterDeps);
    const removeInvalidated = onAppSessionInvalidated(() => reader.clear());
    const removeAuthListener = onAuthStateChange(() => reader.syncScope());
    mekaFilters = reader;
    disposeMekaFilters = () => {
      removeInvalidated();
      removeAuthListener();
      reader.clear();
    };
  }
  return mekaFilters;
}

export function readMekaModelFiltersForSession() {
  if (stopped) return Promise.resolve(null);
  return ensureMekaFilters().readForSession();
}

export function stopMekaModelFilters(): void {
  stopped = true;
  disposeMekaFilters?.();
  disposeMekaFilters = undefined;
  mekaFilters = undefined;
}
