import { getAuthState } from '../authManager.js';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { getConnectionTokenProvider } from '../cindy-brain/index.js';
import { registerMekaSessionPromptSource } from '../meka-injection/mekaSessionPromptSource.js';
import { createMekaSessionPromptReader } from '../meka-psb/mekaPsbSessionPrompts.js';
import type { MekaPsbModelAccessDeps } from '../meka-psb/mekaPsbModelAccess.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import type {
  MekaSessionPromptEntry,
  MekaSessionPromptInput,
} from '../meka-injection/mekaInjectionTypes.js';

const mekaSessionPromptDeps: MekaPsbModelAccessDeps = {
  getAuthState,
  getPsbOrigin: () => resolvePsbEndpoint().origin,
  isOwnerTransitioning: isAppSessionBoundaryPending,
  tokens: {
    getToken: (input) => getConnectionTokenProvider().getToken(input),
    invalidate: (input) => getConnectionTokenProvider().invalidate(input),
  },
  fetch: (input, init) => globalThis.fetch(input, init),
};

export function readMekaPsbSessionPrompts(
  input: MekaSessionPromptInput = {},
): Promise<MekaSessionPromptEntry[] | null> {
  return createMekaSessionPromptReader(mekaSessionPromptDeps).read(input);
}

export function startMekaSessionPromptSource(): void {
  registerMekaSessionPromptSource(readMekaPsbSessionPrompts);
}
