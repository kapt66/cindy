import { getDeviceId } from '../authManager.js';
import { evaluatePendingJoinFence } from '../meka-provider-hub/pendingJoinFence.js';
import { desktopMekaProviderHubStateStore } from '../meka-provider-hub/stateStore.js';
import { providerShareOwnerKey } from './providerShareApi.js';
import { getProviderShareUsageStore } from './providerShareUsageStore.js';

export type ProviderShareMemberFencePredicate = (
  shareId: string,
  memberId: string,
  joinedAt: string,
) => boolean;

function defaultPersistedPendingJoinFenceAllows(
  shareId: string,
  memberId: string,
  joinedAt: string,
): boolean {
  try {
    return evaluatePendingJoinFence(desktopMekaProviderHubStateStore.read(), shareId, memberId, joinedAt) === true;
  } catch {
    return false;
  }
}

let pendingJoinFencePredicate: ProviderShareMemberFencePredicate = defaultPersistedPendingJoinFenceAllows;

export function setProviderShareMemberReadyFence(
  predicate: ProviderShareMemberFencePredicate | null,
): void {
  pendingJoinFencePredicate = predicate ?? defaultPersistedPendingJoinFenceAllows;
}

export function isProviderShareMemberReady(
  shareId: string,
  memberId: string,
  joinedAt: string,
  ownerDeviceId: string | null | undefined = getDeviceId(),
): boolean {
  const store = getProviderShareUsageStore();
  if (!store || !ownerDeviceId) return false;
  if (
    store.memberGenerationReady(
      {
        ownerScope: providerShareOwnerKey(),
        ownerDeviceId,
        shareId,
        memberId,
      },
      joinedAt,
    ) !== true
  ) {
    return false;
  }
  return pendingJoinFencePredicate(shareId, memberId, joinedAt) === true;
}
