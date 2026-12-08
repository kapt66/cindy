import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isInFlightDeviceLinkError, isSameWolPeerLink, isSharedTaskPeer, type WolPeerLinkIdentity } from '@cindy/device-link';
import type { DeviceLinkContextValue } from '@/device-link/DeviceLinkContext';
import {
  DiscussionModeChangedError, discussionAccessErrorCode, discussionChannels, discussionSendRefusal,
  isDiscussionPostAccepted, parseDiscussionState, subscribeDiscussionMode, supportsSessionDiscussion,
  type DiscussionMode, type DiscussionState,
} from './sessionDiscussion';

type DiscussionLink = Pick<DeviceLinkContextValue, 'openLink' | 'invoke' | 'getConnectionEpoch' | 'getPeerLinkIdentity' | 'getSubscriptionIdentity'>;
export type DiscussionRoute = DiscussionMode | 'blocked' | NonNullable<ReturnType<typeof discussionSendRefusal>>;

export function useSessionDiscussion({
  deviceId, sessionId, connectionEpoch, accountGeneration, subscriptionAck, enabled, link,
}: {
  deviceId: string | undefined; sessionId: string; connectionEpoch: number; accountGeneration: number;
  subscriptionAck: number | null; enabled: boolean; link: DiscussionLink;
}) {
  const { openLink, invoke, getConnectionEpoch, getPeerLinkIdentity, getSubscriptionIdentity } = link;
  const shared = isSharedTaskPeer(deviceId);
  const renderedLink = deviceId ? getPeerLinkIdentity?.(deviceId) : null;
  const [reload, setReload] = useState(0);
  const scope = useMemo(() => ({}), [deviceId, sessionId, accountGeneration, connectionEpoch, enabled, reload,
    renderedLink?.carrier, renderedLink?.connection, renderedLink?.connectionEpoch,
    renderedLink?.linkGeneration, renderedLink?.sessionGeneration]);
  const active = useRef<object | null>(null);
  type Snapshot = {
    scope: object; acceptedLink: WolPeerLinkIdentity | null; supported: boolean; state: DiscussionState | null;
    readAck: number | null;
  };
  const latest = useRef<Snapshot | null>(null);
  const requestVersion = useRef(0);
  const switching = useRef<object | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [pendingScope, setPendingScope] = useState<object | null>(null);

  const current = () => !!deviceId && active.current === scope
    && (getConnectionEpoch?.(deviceId) ?? connectionEpoch) === connectionEpoch;
  const matchesLink = (entry: Snapshot | null): entry is Snapshot => current() && entry?.scope === scope
    && (!getPeerLinkIdentity || isSameWolPeerLink(entry.acceptedLink, getPeerLinkIdentity(deviceId!)));
  const readAck = () => deviceId && getSubscriptionIdentity
    ? getSubscriptionIdentity(deviceId, ['sessions', 'session:' + sessionId]) : subscriptionAck;
  function publish(entry: Snapshot) {
    latest.current = entry;
    setSnapshot(entry);
  }

  useLayoutEffect(() => {
    active.current = scope;
    return () => { if (active.current === scope) active.current = null; };
  }, [scope]);

  useEffect(() => {
    if (!shared || !enabled || !deviceId || !sessionId) return;
    let disposed = false;
    const off = subscribeDiscussionMode((peer, sid, state) => {
      const previous = latest.current;
      if (peer !== deviceId || sid !== sessionId || !matchesLink(previous) || !previous.supported) return;
      requestVersion.current += 1;
      publish({ ...previous, state });
    });
    void openLink(deviceId).then(accepted => {
      if (disposed || !current()) return;
      const acceptedLink = getPeerLinkIdentity?.(deviceId) ?? null;
      publish({ scope, acceptedLink, supported: supportsSessionDiscussion(accepted.capabilities), state: null, readAck: null });
    }).catch(() => undefined);
    return () => { disposed = true; off(); };
  }, [scope, shared, enabled, deviceId, sessionId, openLink, getConnectionEpoch, getPeerLinkIdentity, connectionEpoch]);

  const negotiation = snapshot?.scope === scope ? snapshot : null;
  const acceptedLink = negotiation?.acceptedLink;
  const supported = negotiation?.supported === true;

  useEffect(() => {
    const before = latest.current;
    if (!deviceId || !supported || !matchesLink(before)) return;
    const ack = readAck();
    const version = ++requestVersion.current;
    let disposed = false;
    const sameRead = () => !disposed && matchesLink(latest.current) && readAck() === ack;
    void invoke(deviceId, discussionChannels.getMode, [sessionId], { noResultCache: true }).then(response => {
      const next = parseDiscussionState(response);
      if (!next || !sameRead()) return;
      const current = latest.current!;
      // A mode push that raced the read is newer. The completed read still closes the ACK gap.
      if (version === requestVersion.current || current.state) {
        publish({ ...current, state: version === requestVersion.current ? next : current.state, readAck: ack });
      }
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, [scope, supported, acceptedLink, deviceId, sessionId, invoke, subscriptionAck, getSubscriptionIdentity]);

  const getRoute = (text = ''): DiscussionRoute => {
    if (!shared) return 'agent';
    const value = latest.current;
    if (!matchesLink(value)) return 'blocked';
    if (!value.supported) return 'agent';
    if (!value.state || switching.current === scope || readAck() !== value.readAck || value.readAck === null) return 'blocked';
    return discussionSendRefusal(value.state, value.state.mode, text) ?? value.state.mode;
  };

  function rememberAccessRefusal(error: unknown, before: Snapshot | null) {
    const code = discussionAccessErrorCode(error);
    if (!code || latest.current !== before || !matchesLink(before) || !before.state) return;
    requestVersion.current += 1;
    publish({ ...before, state: { ...before.state, accessMode: code === 'COLLAB_EXCLUSIVE_OWNER_ONLY' ? 'exclusive' : 'off' } });
  }

  async function setMode(mode: DiscussionMode) {
    if (!deviceId || getRoute() === 'blocked' || !matchesLink(latest.current) || !latest.current.supported) return;
    const before = latest.current;
    const assertModeAccess = () => {
      const refusal = discussionSendRefusal(latest.current?.state, 'agent');
      if (refusal) throw new DiscussionModeChangedError(refusal);
    };
    assertModeAccess();
    const version = requestVersion.current;
    switching.current = scope;
    setPendingScope(scope);
    try {
      const response = await invoke(deviceId, discussionChannels.setMode, [sessionId, mode], {
        preSend: () => {
          if (!matchesLink(latest.current) || readAck() !== latest.current.readAck) throw new Error('Discussion link changed');
          assertModeAccess();
        },
      });
      const next = parseDiscussionState(response);
      if (!next) throw new Error('Invalid discussion mode');
      if (matchesLink(latest.current) && requestVersion.current === version) {
        requestVersion.current += 1;
        publish({ ...latest.current, state: next });
      }
    } catch (error) {
      rememberAccessRefusal(error, before);
      throw error;
    } finally {
      if (switching.current === scope) {
        switching.current = null;
        setPendingScope(null);
      }
    }
  }

  async function post(clientId: string, text: string, onNotSent: () => void) {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      onNotSent();
    };
    const preSend = () => {
      const route = getRoute(text);
      if (route === 'group') return;
      throw new DiscussionModeChangedError(discussionAccessErrorCode(route) ?? 'Discussion mode changed');
    };
    try {
      preSend();
    } catch (error) {
      release();
      throw error;
    }
    const before = latest.current;
    let response: { kind?: unknown; mode?: unknown } | null;
    try {
      response = await invoke<{ kind?: unknown; mode?: unknown } | null>(
        deviceId!, discussionChannels.post, [sessionId, { clientId, text, expectedMode: 'group' }], { preSend, onNotSent: release },
      );
      const refusal = discussionAccessErrorCode(response);
      if (refusal) {
        release();
        throw new DiscussionModeChangedError(refusal);
      }
    } catch (error) {
      if (discussionAccessErrorCode(error)) {
        // A link revoked in flight may have admitted the request before closing.
        if (!(error instanceof DiscussionModeChangedError) && !isInFlightDeviceLinkError(error)) release();
        rememberAccessRefusal(error, before);
      }
      throw error;
    }
    if (response?.kind === 'mode_mismatch' && response.mode === 'agent') {
      release();
      if (matchesLink(latest.current)) {
        requestVersion.current += 1;
        publish({ ...latest.current, state: null });
        setReload(value => value + 1);
      }
      throw new DiscussionModeChangedError('Discussion mode changed');
    }
    if (!isDiscussionPostAccepted(response, clientId)) throw new Error('Invalid discussion receipt');
  }

  function refresh() {
    if (switching.current !== scope) setReload(value => value + 1);
  }

  const state = negotiation && subscriptionAck !== null && negotiation.readAck === subscriptionAck ? negotiation.state : null;
  return { state, switching: pendingScope === scope, setMode, getRoute, post, refresh };
}
