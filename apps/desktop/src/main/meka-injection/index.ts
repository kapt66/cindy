import type { MakerSessionCreateOpts } from '../maker-ipc/sessionRequest.js';
import { applyMekaInjection, emptyMekaRuntimeResult } from './mekaApplyPlan.js';
import { resolveMekaInjection } from './mekaResolvePlan.js';
import type { AppliedMekaRuntimeConfig, ApplyMekaRuntimeConfigDeps } from './mekaInjectionTypes.js';

export type {
  AppliedMekaRuntimeConfig,
  ApplyMekaRuntimeConfigDeps,
  PersistedMekaSessionBinding,
} from './mekaInjectionTypes.js';

export async function applyMekaRuntimeConfig(
  opts: MakerSessionCreateOpts,
  deps: ApplyMekaRuntimeConfigDeps = {},
): Promise<AppliedMekaRuntimeConfig> {
  const plan = await resolveMekaInjection({
    sessionId: typeof opts.id === 'string' ? opts.id : '',
    opts,
    deps,
  });
  if (!plan) return emptyMekaRuntimeResult();
  return applyMekaInjection(opts, plan);
}
