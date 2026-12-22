import type { PeerLinks } from '@cindy/agent-net';
import { parseSharedTaskPeer } from '@cindy/device-link';
import type { SharedTaskHost } from './sharedTaskHost.js';
import { captureSharedTaskPeer, invalidateSharedTaskCollabAccess } from './sharedTaskDispatch.js';
import { getKnownControllerIds } from './subscriptions.js';

export interface RevokeSharedTaskPeersDeps {
  getClient(): PeerLinks | null;
  getHost(): SharedTaskHost | null;
  purgeRevokedController(deviceId: string): void;
  forgetControllerInvokeState(deviceId: string): void;
}

export function guardSharedTaskDelivery(target: PeerLinks): PeerLinks {
  const sendPush: PeerLinks['sendPush'] = (dst, channel, payload, stamp, guard, allowClosed) => {
    if (parseSharedTaskPeer(dst)?.role !== 'guest') return target.sendPush(dst, channel, payload, stamp, guard, allowClosed);
    const capture = captureSharedTaskPeer(dst);
    if (!capture) return;
    return target.sendPush(dst, channel, payload, stamp, {
      ...guard, isAuthorized: () => capture.isCurrent() && (guard?.isAuthorized() ?? true),
    }, allowClosed);
  };
  const sendInvokeResult: PeerLinks['sendInvokeResult'] = (dst, id, payload, guard, allowClosed) => {
    if (!payload.ok || parseSharedTaskPeer(dst)?.role !== 'guest') return target.sendInvokeResult(dst, id, payload, guard, allowClosed);
    const capture = captureSharedTaskPeer(dst);
    return target.sendInvokeResult(dst, id, payload, {
      ...guard, isAuthorized: () => capture?.isCurrent() === true && (guard?.isAuthorized() ?? true),
    }, allowClosed);
  };
  return { ...target, sendPush, sendInvokeResult };
}

export function revokeSharedTaskPeersForSessionWithDeps(sessionId: string, deps: RevokeSharedTaskPeersDeps): void {
  invalidateSharedTaskCollabAccess(sessionId);
  const host = deps.getHost();
  const sharedTaskIds = new Set(host?.activeSharedTaskIds().filter(id => host.detail(id)?.sessionId === sessionId));
  const client = deps.getClient();
  const peerIds = new Set([...getKnownControllerIds(), ...(client?.getPeerLinkSnapshots().map(peer => peer.deviceId) ?? [])]);
  for (const id of peerIds) {
    const peer = parseSharedTaskPeer(id);
    if (peer?.role !== 'guest' || !sharedTaskIds.has(peer.sharedTaskId)) continue;
    deps.purgeRevokedController(id);
    deps.forgetControllerInvokeState(id);
    client?.closeLink(id, 'revoked', 'inbound');
  }
  client?.scrubUnauthorizedPending?.();
}
