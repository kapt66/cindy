import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { isSharedTaskPeer } from '@cindy/device-link';
import { getDataOwnerGeneration, isDataOwnerPushCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { remoteProjectsStore, useRemoteSessionDeviceId } from '@/features/device-link/remoteProjectsStore';
import {
  clearSharedTaskPeerRemoteDisabled,
  getRememberedSharedTaskPeer,
  isCollabSessionHidden,
  markCollabSessionHidden,
  notifySharedTaskMembershipChanged,
  rememberSharedTaskPeer,
  unmarkCollabSessionHidden,
} from '@/features/device-link/sharedTaskVisibilityState';
import { isDeviceLinkRemotePushCurrent, resetRemoteDataOwnerPushFence } from '@/lib/remoteDataOwnerPushFence';
import type { MekaCollabIpcInvite, MekaCollabRespondResult, MekaCollabSessionUpdatedEvent } from '../../../shared/mekaCollabIpc';
import type { DataOwnerPushStamp } from '../../../shared/dataOwnerPush';
import { isCollabAccessMode, readSessionDiscussionMode, SESSION_DISCUSSION_IPC, type SessionDiscussionState } from '../../../shared/sessionDiscussionMode';
import { SessionCollabInviteInbox, type RespondToInvite } from './SessionCollabInviteConfirmDialog';
import { resetCollabViewLayout } from './collabViewPrefs';
import { SessionCollabClientContext, type CollabAccessMode, type CollabEnableOptions, type CollabPerson, type SessionCollabClient, type SessionCollabState, type SessionCollabSummaries } from './sessionCollab';

interface SessionCollabAccess {
  accessMode: CollabAccessMode;
  isOwner?: boolean;
  memberCount: number;
  members: readonly CollabPerson[];
  sessionOwnerId?: string;
  available: boolean;
  legacyDiscussion?: boolean;
  loading: boolean;
  refresh(): void;
}

const emptyAccess: SessionCollabAccess = {
  accessMode: 'off', isOwner: undefined, memberCount: 0, members: [], available: false, loading: false, refresh() {},
};
type AccessSnapshot = SessionCollabAccess & { mode?: SessionCollabState['mode'] };
const SessionCollabViewerContext = createContext<string | undefined>(undefined);
export const useSessionCollabViewerEmail = () => useContext(SessionCollabViewerContext);
const SessionCollabAccessContext = createContext<{
  subscribe(sessionId: string, listener: () => void): () => void;
  read(sessionId: string): AccessSnapshot;
  setLegacyDiscussion(sessionId: string, legacy: boolean): void;
} | null>(null);

function useAccessSnapshot(sessionId?: string): AccessSnapshot {
  const store = useContext(SessionCollabAccessContext);
  const subscribe = useCallback((listener: () => void) => store && sessionId ? store.subscribe(sessionId, listener) : () => {}, [store, sessionId]);
  const snapshot = useCallback(() => store && sessionId ? store.read(sessionId) : emptyAccess, [store, sessionId]);
  return useSyncExternalStore(subscribe, snapshot, () => emptyAccess);
}
export function useSessionCollabAccess(sessionId?: string): SessionCollabAccess { return useAccessSnapshot(sessionId); }
export function useSessionCollabMode(sessionId?: string) { return useAccessSnapshot(sessionId).mode; }
export function usePublishCollabDiscussionCompatibility(sessionId?: string, mode?: SessionDiscussionState['mode'] | 'legacy') {
  const store = useContext(SessionCollabAccessContext);
  useEffect(() => {
    if (sessionId && mode) store?.setLegacyDiscussion(sessionId, mode === 'legacy');
  }, [mode, sessionId, store]);
}

type CollabSessionUpdate = Omit<MekaCollabSessionUpdatedEvent, 'reason'> & {
  reason: MekaCollabSessionUpdatedEvent['reason'] | 'off';
};
type ExtendedBridge = Omit<NonNullable<Window['electronAPI']>['mekaCollab'], 'invite' | 'setInviteLink' | 'respondInvite' | 'onSessionUpdated'> & {
  invite(generation: number, id: string, people: readonly string[], options?: CollabEnableOptions): Promise<void>;
  setInviteLink(generation: number, id: string, enabled: boolean, options?: CollabEnableOptions): Promise<string | null>;
  setAccessMode?(generation: number, id: string, access: CollabAccessMode): Promise<unknown>;
  leaveSession?(generation: number, id: string): Promise<unknown>;
  getSessionsSummary?(generation: number, ids: readonly string[]): Promise<SessionCollabSummaries>;
  onSessionUpdated?(listener: (event: CollabSessionUpdate & DataOwnerPushStamp) => void): () => void;
  respondInvite(generation: number, inviteId: string, decision: 'accept' | 'decline'): Promise<MekaCollabRespondResult | { sessionId: string } | null>;
};

function findVisibleSharedPeer(sessionId: string): string | undefined {
  return remoteProjectsStore.getVisibleMergedRemoteSessions().find(session =>
    session.id === sessionId && isSharedTaskPeer(session.deviceLinkDeviceId))?.deviceLinkDeviceId ?? undefined;
}

export function useSessionCollabSharedTaskGuest(sessionId: string): boolean {
  const deviceId = useRemoteSessionDeviceId(sessionId);
  return isSharedTaskPeer(deviceId) || (!deviceId && Boolean(findVisibleSharedPeer(sessionId)));
}

function disconnectSharedSession(sessionId: string): boolean {
  const visiblePeer = findVisibleSharedPeer(sessionId);
  const peer = visiblePeer ?? getRememberedSharedTaskPeer(sessionId);
  if (!peer) return false;
  if (visiblePeer) rememberSharedTaskPeer(sessionId, visiblePeer);
  remoteProjectsStore.removeDevice(peer);
  resetRemoteDataOwnerPushFence(peer);
  void window.electronAPI.deviceLink.closeLink(peer).catch(() => undefined);
  return true;
}

function createAccessStore(isCurrent: () => boolean, getSession: (id: string) => Promise<SessionCollabState>,
  getSummaries?: (ids: readonly string[]) => Promise<SessionCollabSummaries>) {
  const values = new Map<string, AccessSnapshot>();
  const defaults = new Map<string, AccessSnapshot>();
  const listeners = new Map<string, Set<() => void>>();
  const pending = new Set<string>();
  const inFlight = new Set<string>();
  const refreshAfterBatch = new Set<string>();
  const details = new Map<string, SessionCollabState>();
  const epochs = new Map<string, number>();
  const epoch = (id: string) => epochs.get(id) ?? 0;
  function read(id: string): AccessSnapshot {
    const current = values.get(id) ?? defaults.get(id);
    if (current) return current;
    const initial = { ...emptyAccess, refresh: () => refresh(id) };
    defaults.set(id, initial);
    return initial;
  }
  function publish(id: string, patch: Partial<AccessSnapshot>) {
    if (!isCurrent()) return;
    values.set(id, { ...read(id), ...patch });
    for (const listener of listeners.get(id) ?? []) listener();
  }
  function updateDetails(id: string, state: SessionCollabState) {
    details.set(id, state);
    publish(id, { accessMode: state.accessMode ?? 'off', isOwner: state.isOwner, memberCount: state.memberCount ?? state.members.length,
      members: state.members, sessionOwnerId: state.sessionOwnerId, available: true, loading: false, mode: state.mode });
  }
  function refresh(id: string) {
    pending.delete(id);
    if (!read(id).available) publish(id, { loading: true });
    void getSession(id).catch(() => publish(id, { loading: false }));
  }
  function queueSummary(id: string) {
    if (!getSummaries || pending.has(id)) return;
    if (inFlight.has(id)) { refreshAfterBatch.add(id); return; }
    pending.add(id);
    if (pending.size !== 1) return;
    queueMicrotask(() => {
      const ids = [...pending];
      pending.clear();
      for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100);
        const revisions = batch.map(epoch);
        const previousDetails = batch.map(key => details.get(key));
        for (const key of batch) {
          inFlight.add(key);
          if (!read(key).available) publish(key, { loading: true });
        }
        void getSummaries(batch).then(summary => {
          batch.forEach((key, index) => {
            if (epoch(key) !== revisions[index] || details.get(key) !== previousDetails[index]) return;
            const row = Object.hasOwn(summary, key) ? summary[key] : undefined;
            publish(key, { accessMode: row?.accessMode ?? 'off', memberCount: row?.memberCount ?? 0, available: true, loading: false });
          });
        }).catch(() => {
          batch.forEach((key, index) => { if (epoch(key) === revisions[index]) publish(key, { loading: false }); });
        }).finally(() => {
          for (const key of batch) {
            inFlight.delete(key);
            if (refreshAfterBatch.delete(key)) queueSummary(key);
          }
        });
      }
    });
  }
  function setMode(id: string, mode: SessionCollabState['mode'], accessMode?: CollabAccessMode) {
    const current = read(id);
    if (current.mode === mode && (accessMode === undefined || current.accessMode === accessMode)) return;
    epochs.set(id, epoch(id) + 1);
    if (inFlight.has(id)) refreshAfterBatch.add(id);
    publish(id, { mode, ...(accessMode !== undefined && { accessMode }) });
  }
  return { read, details, epoch, updateDetails, refresh, setMode,
    setLegacyDiscussion(id: string, legacyDiscussion: boolean) {
      if (Boolean(read(id).legacyDiscussion) !== legacyDiscussion) publish(id, { legacyDiscussion });
    },
    subscribe(id: string, listener: () => void) {
      const group = listeners.get(id) ?? new Set<() => void>();
      listeners.set(id, group);
      group.add(listener);
      if (!values.has(id) && !inFlight.has(id)) queueSummary(id);
      return () => { group.delete(listener); if (!group.size) listeners.delete(id); };
    },
    invalidate(id: string, event: MekaCollabSessionUpdatedEvent) {
      epochs.set(id, epoch(id) + 1);
      publish(id, { ...(event.accessMode !== undefined && { accessMode: event.accessMode }),
        ...(event.memberCount !== undefined && { memberCount: event.memberCount }),
        ...(event.accessMode !== undefined && event.memberCount !== undefined && { available: true, loading: false }),
        ...(event.accessMode === 'off' && { mode: 'agent' }),
        ...(event.reason === 'left' && { accessMode: 'off', isOwner: undefined, sessionOwnerId: undefined,
          members: [], memberCount: 0, available: false, loading: false }) });
      if (event.reason === 'left') details.delete(id);
    },
    refreshSummary: (id: string) => { if (listeners.has(id)) queueSummary(id); },
  };
}

type CollabAvailability = { signal: AbortSignal; epoch: number };
type DiscussionModeState = Pick<SessionCollabState, 'mode' | 'aiRoleName'>;

export const SessionCollabDiscussionContext = createContext<{
  getMode(sessionId: string): Promise<DiscussionModeState>;
  setMode(sessionId: string, mode: DiscussionModeState['mode']): Promise<DiscussionModeState>;
} | null>(null);

export function useSessionCollabAvailability(enabled: boolean): CollabAvailability | null {
  const api = window.electronAPI?.mekaCollab;
  const [availability, setAvailability] = useState<CollabAvailability | null>(null);
  const epoch = useRef(0);
  useEffect(() => {
    if (!enabled || !api?.onAvailabilityChanged || !api.getAvailability) return;
    let disposed = false;
    let pushed = false;
    let controller: AbortController | null = null;
    const update = (available: boolean) => {
      if (disposed) return;
      if (!available) {
        controller?.abort();
        controller = null;
        setAvailability(null);
      } else if (!controller) {
        controller = new AbortController();
        setAvailability({ signal: controller.signal, epoch: ++epoch.current });
      }
    };
    const unsubscribe = api.onAvailabilityChanged(available => {
      pushed = true;
      update(available);
    });
    void api.getAvailability().then(available => {
      if (!pushed) update(available);
    }).catch(() => {});
    return () => {
      disposed = true;
      controller?.abort();
      unsubscribe();
    };
  }, [api, enabled]);
  return enabled && !availability?.signal.aborted ? availability : null;
}

interface Props {
  availability: CollabAvailability | null;
  showInbox: boolean;
  onJoined(result: MekaCollabRespondResult, isCurrent: () => boolean): void | Promise<void>;
  activeSessionId?: string | null;
  onAccessEnded?(sessionId: string, reason: 'off' | 'left'): void;
  viewerEmail?: string;
  children: ReactNode;
}

export function SessionCollabHostProvider({ availability, showInbox, onJoined, activeSessionId, onAccessEnded, viewerEmail, children }: Props) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const api = window.electronAPI?.mekaCollab;
  const discussion = window.electronAPI?.sessionDiscussion;
  const services = useMemo(() => {
    if (!availability || owner.dataOwnerId === null || !api || !discussion) return null;
    const generation = owner.generation;
    const isCurrent = () => !availability.signal.aborted && getDataOwnerGeneration() === owner;
    function assertCurrent() {
      if (!isCurrent()) throw new Error('Collaboration account changed or unavailable');
    }
    async function scoped<T>(invoke: () => Promise<T>): Promise<T> {
      assertCurrent();
      const result = await invoke();
      assertCurrent();
      return result;
    }
    function discussionPeer(id: string): string | undefined {
      const peer = findVisibleSharedPeer(id);
      if (peer || getRememberedSharedTaskPeer(id)) {
        if (isCollabSessionHidden(id)) throw new Error('COLLAB_ACCESS_OFF');
        if (!peer) throw new Error('DEVICE_LINK_NOT_CONNECTED');
      }
      return peer;
    }
    const mode = {
      async getMode(id: string): Promise<DiscussionModeState> {
        const result = await scoped(() => {
          const peer = discussionPeer(id);
          return peer
            ? window.electronAPI.deviceLink.invoke(peer, SESSION_DISCUSSION_IPC.getMode, [id]) as Promise<SessionDiscussionState>
            : discussion.getMode(id);
        });
        return { mode: result.mode, aiRoleName: result.executorRoleName };
      },
      async setMode(id: string, next: DiscussionModeState['mode']): Promise<DiscussionModeState> {
        let remotePeer: string | undefined;
        const receipt = await scoped(() => {
          remotePeer = discussionPeer(id);
          if (!remotePeer) return discussion.setMode(id, next, generation);
          if (store.read(id).accessMode === 'exclusive') throw new Error('COLLAB_EXCLUSIVE_OWNER_ONLY');
          return window.electronAPI.deviceLink.invoke(remotePeer, SESSION_DISCUSSION_IPC.setMode, [id, next]) as Promise<SessionDiscussionState>;
        });
        if (remotePeer && discussionPeer(id) !== remotePeer) throw new Error('DEVICE_LINK_NOT_CONNECTED');
        store.setMode(id, receipt.mode, receipt.accessMode);
        return { mode: receipt.mode, aiRoleName: receipt.executorRoleName };
      },
    };
    const bridge = api as ExtendedBridge;
    const getSummaries = bridge.getSessionsSummary ? (ids: readonly string[]) => scoped(() => bridge.getSessionsSummary!(generation, ids)) : undefined;
    const reads = new Map<string, { revision: number; result: Promise<SessionCollabState> }>();
    function getSession(id: string): Promise<SessionCollabState> {
      const revision = store.epoch(id);
      const pending = reads.get(id);
      if (pending?.revision === revision) return pending.result;
      const result = scoped(() => api.getSession(generation, id)).then(state => {
        if (store.epoch(id) !== revision) return getSession(id);
        store.updateDetails(id, state);
        return state;
      }).finally(() => { if (reads.get(id)?.result === result) reads.delete(id); });
      reads.set(id, { revision, result });
      return result;
    }
    const store = createAccessStore(isCurrent, getSession, getSummaries);
    async function mutate<T>(id: string, invoke: () => Promise<T>): Promise<T> {
      const result = await scoped(invoke);
      store.invalidate(id, { sessionId: id, reason: 'members_changed' });
      store.refresh(id);
      return result;
    }
    const client: SessionCollabClient = {
      getSession,
      listPeople: () => scoped(() => api.listPeople(generation)),
      invite: (id, people, options) => mutate(id, () => options ? bridge.invite(generation, id, people, options) : bridge.invite(generation, id, people)),
      setInviteLink: (id, enabled, options) => mutate(id, () => options ? bridge.setInviteLink(generation, id, enabled, options) : bridge.setInviteLink(generation, id, enabled)),
      removeCollaborator: (id, person) => mutate(id, () => api.removeCollaborator(generation, id, person)),
      ...(bridge.setAccessMode && { setAccessMode: async (id, access) => {
        const result = await scoped(() => bridge.setAccessMode!(generation, id, access));
        if (access === 'off') resetCollabViewLayout(id);
        store.invalidate(id, { sessionId: id, reason: 'access_changed', accessMode: access });
        store.refresh(id);
        return result;
      } }),
      ...(bridge.leaveSession && { leaveSession: async (id: string) => {
        await scoped(() => bridge.leaveSession!(generation, id));
        disconnectSharedSession(id);
        notifySharedTaskMembershipChanged();
        store.invalidate(id, { sessionId: id, reason: 'left' });
      } }),
      ...(getSummaries && { getSessionsSummary: getSummaries }),
      async setMode(id, next) {
        const details = await getSession(id);
        return { ...details, ...await mode.setMode(id, next) };
      },
    };
    return { mode, client, store, isCurrent };
  }, [availability, api, discussion, owner]);
  useEffect(() => {
    if (activeSessionId && services) services.store.refresh(activeSessionId);
  }, [activeSessionId, services]);
  useEffect(() => {
    if (!services) return;
    const offLocal = discussion?.onModeChanged?.(({ sessionId, mode, accessMode }, ownerStamp) => {
      if (services.isCurrent() && isDataOwnerPushCurrent(ownerStamp)) services.store.setMode(sessionId, mode, accessMode);
    });
    const offRemote = window.electronAPI.deviceLink?.onRemotePush?.((push, stamp) => {
      if (push.channel !== SESSION_DISCUSSION_IPC.modeChanged || !services.isCurrent() ||
          !isSharedTaskPeer(push.deviceId) || !isDeviceLinkRemotePushCurrent(push, stamp)) return;
      const state = push.payload as Partial<SessionDiscussionState & { sessionId: string }> | null;
      const mode = readSessionDiscussionMode(state?.mode);
      if (!mode || typeof state?.sessionId !== 'string' || isCollabSessionHidden(state.sessionId) ||
          findVisibleSharedPeer(state.sessionId) !== push.deviceId) return;
      services.store.setMode(state.sessionId, mode, isCollabAccessMode(state.accessMode) ? state.accessMode : undefined);
    });
    return () => { offLocal?.(); offRemote?.(); };
  }, [discussion, services]);
  useEffect(() => {
    if (!services || !api) return;
    return (api as ExtendedBridge).onSessionUpdated?.(update => {
      if (!services.isCurrent() || update.dataOwnerId !== owner.dataOwnerId || update.ownerGeneration !== owner.generation) return;
      const event: MekaCollabSessionUpdatedEvent = update.reason === 'off'
        ? { ...update, reason: 'access_changed', accessMode: 'off' }
        : { ...update, reason: update.reason };
      const { sessionId } = event;
      const knownDetails = services.store.details.get(sessionId);
      const peer = findVisibleSharedPeer(sessionId) ?? getRememberedSharedTaskPeer(sessionId);
      const wasHidden = isCollabSessionHidden(sessionId);
      const paused = event.accessMode === 'off' && event.reason !== 'left';
      if (event.reason === 'left') {
        disconnectSharedSession(sessionId);
        notifySharedTaskMembershipChanged();
      } else if (paused) {
        resetCollabViewLayout(sessionId);
        if (peer || knownDetails?.isOwner !== true) {
          markCollabSessionHidden(sessionId);
          if (!wasHidden) {
            disconnectSharedSession(sessionId);
            notifySharedTaskMembershipChanged();
          }
        }
      } else if (wasHidden && (event.accessMode === 'exclusive' || event.accessMode === 'free')) {
        unmarkCollabSessionHidden(sessionId);
        if (peer) clearSharedTaskPeerRemoteDisabled(peer);
        notifySharedTaskMembershipChanged();
      }
      services.store.invalidate(sessionId, event);
      if (sessionId !== activeSessionId) {
        if (event.reason !== 'left' && (event.accessMode === undefined || event.memberCount === undefined)) services.store.refreshSummary(sessionId);
        return;
      }
      if (event.reason === 'left') onAccessEnded?.(sessionId, 'left');
      else if (paused && (peer || knownDetails?.isOwner === false)) {
        if (!wasHidden) onAccessEnded?.(sessionId, 'off');
      } else services.store.refresh(sessionId);
    });
  }, [activeSessionId, api, onAccessEnded, owner, services]);
  return <SessionCollabClientContext.Provider value={services?.client ?? null}>
    <SessionCollabAccessContext.Provider value={services?.store ?? null}>
      <SessionCollabViewerContext.Provider value={services ? viewerEmail?.trim().toLowerCase() : undefined}>
        <SessionCollabDiscussionContext.Provider value={services?.mode ?? null}>
          {children}
        </SessionCollabDiscussionContext.Provider>
      </SessionCollabViewerContext.Provider>
    </SessionCollabAccessContext.Provider>
    {availability && owner.dataOwnerId !== null && showInbox && api && <CollabInbox
      key={JSON.stringify([owner, availability.epoch])} api={api as ExtendedBridge} owner={owner} onJoined={onJoined} availability={availability.signal} />}
  </SessionCollabClientContext.Provider>;
}

function CollabInbox({ api, owner, onJoined, availability }: {
  api: ExtendedBridge;
  owner: ReturnType<typeof getDataOwnerGeneration>;
  onJoined: Props['onJoined'];
  availability: AbortSignal;
}) {
  const [invites, setInvites] = useState<readonly MekaCollabIpcInvite[]>([]);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const lifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const isCurrent = () => !controller.signal.aborted && !availability.aborted && getDataOwnerGeneration() === owner;
    let pushed = false;
    const unsubscribe = api.onPendingInvitesUpdated(payload => {
      if (!isCurrent() ||
          payload.dataOwnerId !== owner.dataOwnerId || payload.ownerGeneration !== owner.generation) return;
      pushed = true;
      setInvites(payload.invites);
    });
    if (isCurrent()) {
      void api.listPendingInvites(owner.generation).then(items => {
        if (!pushed && isCurrent()) setInvites(items);
      }).catch(() => { });
    }
    return () => { controller.abort(); unsubscribe(); };
  }, [api, availability, owner]);
  const current = invites.find(invite => !answered.has(invite.id));
  const subscribe = useCallback((receive: (invite: MekaCollabIpcInvite) => void) => {
    if (current) receive(current);
    return () => {};
  }, [current]);
  const respond: RespondToInvite = async (inviteId, decision) => {
    const controller = lifetime.current;
    const isCurrent = () => !!controller && !controller.signal.aborted && !availability.aborted && getDataOwnerGeneration() === owner;
    if (!isCurrent()) return;
    const result = await api.respondInvite(owner.generation, inviteId, decision);
    if (!isCurrent()) return;
    setAnswered(previous => new Set(previous).add(inviteId));
    if (decision === 'accept' && result?.sessionId) {
      await onJoined('joinStatus' in result ? result : { ...result, joinStatus: 'local_only' }, isCurrent);
    }
  };
  return current ? <SessionCollabInviteInbox key={current.id} subscribe={subscribe} onRespond={respond} /> : null;
}
