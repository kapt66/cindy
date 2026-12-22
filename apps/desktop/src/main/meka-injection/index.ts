import type { MakerSessionCreateOpts } from '../maker-ipc/sessionRequest.js';
import { getMekaRouterService } from '../meka-settings/ipc.js';
import { applyMekaInjection, emptyMekaRuntimeResult } from './mekaApplyPlan.js';
import { resolveMekaInjection } from './mekaResolvePlan.js';
import type { AppliedMekaRuntimeConfig, ApplyMekaRuntimeConfigDeps } from './mekaInjectionTypes.js';

export type {
  AppliedMekaRuntimeConfig,
  ApplyMekaRuntimeConfigDeps,
  MekaPsbWorkspaceContext,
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
  const result = applyMekaInjection(opts, plan);
  const options = opts.vendorOptions;
  const projectId = options?.mekaProjectId;
  const providerIds = options?.mekaMcpProviderIds;
  const bound = !opts.remoteHostId && options?.source === 'meka' && Array.isArray(providerIds) && providerIds.includes('meka-submit') &&
    typeof projectId === 'string' && projectId.length > 0 &&
    (await getMekaRouterService().listProjectBindings(projectId).catch(() => [])).length > 0;
  if (bound) opts.vendorOptions = { ...options, mekaMcprReviewBound: true };
  else if (options && Object.hasOwn(options, 'mekaMcprReviewBound')) {
    opts.vendorOptions = { ...options };
    delete opts.vendorOptions.mekaMcprReviewBound;
  }
  return result;
}
