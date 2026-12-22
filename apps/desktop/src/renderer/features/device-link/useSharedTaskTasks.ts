import { useEffect, useSyncExternalStore } from 'react';
import {
  isDeterministicRemoteRefusalError,
  isTransientPeerUnreachableError,
  parseSharedTaskPeer,
  sharedTaskHostPeer,
  startSharedTaskListPoller,
  type SharedTaskGuestList,
  type SharedTaskListItem,
} from '@cindy/device-link';
import { CINDY_MAKE_ENABLED, isCindyMakeSource } from '@cindy/maker-shared/cindy-make-feature';
import { useAuth } from '@/contexts/AuthContext';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import { useIsSecondaryWindowWaitingForAssignment } from '@/lib/secondaryWindow';
import { remoteProjectsStore } from './remoteProjectsStore';
import { bindSharedTaskPushOwner, resetRemoteDataOwnerPushFence } from '@/lib/remoteDataOwnerPushFence';
import {
  clearAllSharedTaskRemoteDisabled,
  clearSharedTaskHostRemoteDisabled,
  clearSharedTaskPeerRemoteDisabled,
  getCachedSharedTaskSessionSource,
  handleSharedTaskHostPresence,
  isCollabSessionHidden,
  isSharedTaskPeerRemoteDisabledCoolingDown,
  leaveHiddenSharedTask,
  recordSharedTaskPeerRemoteDisabled,
  recordSharedTaskPeerUnreachable,
  rememberSharedTaskPeer,
  rememberSharedTaskSessionSource,
  subscribeSharedTaskPeerRecovery,
} from './sharedTaskVisibility';
import { joinedSharedTaskDirectory, type JoinedSharedTask } from './sharedTaskVisibilityState';
import { forgetLegacySharedTaskCompletions } from './remoteSessionActivityStore';

const membershipChangedEvent = 'cindy:shared-task-membership-changed';
const accessEndedEvent = 'cindy:shared-task-access-ended';

export { notifySharedTaskMembershipChanged } from './sharedTaskVisibilityState';

const joinedConnections = new Map<string, { current(): boolean; result: Promise<Session | undefined> }>();

export function connectJoinedSharedTask(item: JoinedSharedTask, isCurrent: () => boolean, {
  alreadyLinked = false, onSubscribed,
}: { alreadyLinked?: boolean; onSubscribed?: () => void } = {}) {
  const owner = getDataOwnerGeneration();
  const { peer, sessionId } = item;
  const current = () => isCurrent() && isDataOwnerGenerationCurrent(owner) &&
    joinedSharedTaskDirectory.getSnapshot().some(entry => entry.peer === peer && entry.sessionId === sessionId);
  if (!current()) return Promise.resolve(undefined);
  const pending = joinedConnections.get(peer);
  if (pending?.current()) return pending.result;

  const deviceLink = window.electronAPI.deviceLink;
  const result = (async () => {
    if (!alreadyLinked) joinedSharedTaskDirectory.setStatus(owner, item, 'connecting');
    rememberSharedTaskPeer(sessionId, peer);
    bindSharedTaskPushOwner(peer, item.ownerAccountId);
    try {
      if (!alreadyLinked) {
        await deviceLink.openLink(peer);
        if (!current()) {
          if (isDataOwnerGenerationCurrent(owner) && isCollabSessionHidden(sessionId)) {
            void deviceLink.closeLink(peer).catch(() => undefined);
          }
          return;
        }
        await deviceLink.subscribe(peer, ['session:' + sessionId]);
        if (!current()) return;
        onSubscribed?.();
      }
      const session = await deviceLink.invoke(peer, 'local-db:sessions:get', [sessionId]) as Session;
      if (!current()) return;
      if (session?.id !== sessionId) throw new Error('SharedTask task mismatch');
      clearSharedTaskPeerRemoteDisabled(peer);
      if (!CINDY_MAKE_ENABLED && isCindyMakeSource(session.source)) {
        rememberSharedTaskSessionSource(peer, sessionId, session.source ?? null);
        joinedSharedTaskDirectory.remove(owner, item);
        await leaveHiddenSharedTask(item, isCurrent);
        return;
      }
      remoteProjectsStore.setDeviceSessions(peer, item.title, [session]);
      joinedSharedTaskDirectory.setStatus(owner, item, 'connected');
      return session;
    } catch (error) {
      if (!current()) return;
      if (isDeterministicRemoteRefusalError(error)) recordSharedTaskPeerRemoteDisabled(peer);
      remoteProjectsStore.markDeviceDisconnected(peer);
      joinedSharedTaskDirectory.setStatus(owner, item, 'disconnected');
      throw error;
    }
  })().finally(() => {
    if (joinedConnections.get(peer)?.result === result) joinedConnections.delete(peer);
  });
  joinedConnections.set(peer, { current, result });
  return result;
}

export function useSharedTaskTasks(): void {
  const { isAuthenticated, dataOwnerId, dataOwnerRecoveryEpoch } = useAuth();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const waitingForAssignment = useIsSecondaryWindowWaitingForAssignment();
  useEffect(() => {
    if (!isAuthenticated || waitingForAssignment || !owner.dataOwnerId || dataOwnerId !== owner.dataOwnerId) return;
    let disposed = false;
    const currentOwner = () => !disposed && isDataOwnerGenerationCurrent(owner);
    const linked = new Map<string, string>();
    let bypassNextPoll = false;
    let membershipRevision = 0;
    const poll = async ({ fresh }: { fresh: boolean }): Promise<number | null> => {
      if (!currentOwner()) return null;
      const revision = membershipRevision;
      const currentPoll = () => currentOwner() && revision === membershipRevision;
      const bypassAllCooldown = bypassNextPoll;
      bypassNextPoll = false;
      try {
        const result = await window.electronAPI.sharedTask.account({
          action: 'list', includePendingGuests: true, ...(fresh ? { fresh: true } : {}),
        }) as SharedTaskGuestList | SharedTaskListItem[];
        if (!currentPoll()) return null;
        const sharedTasks = Array.isArray(result) ? result : result.sharedTasks;
        const previous = new Map(joinedSharedTaskDirectory.getSnapshot().map(task => [task.peer, task]));
        const visibleTasks = sharedTasks.filter(task => !isCollabSessionHidden(task.sessionId)).map(task => {
          const peer = sharedTaskHostPeer(task.sharedTaskId, task.hostDeviceId);
          const known = remoteProjectsStore.getDeviceSessions(peer).find(session => session.id === task.sessionId);
          const knownSource = known?.source ?? getCachedSharedTaskSessionSource(peer, task.sessionId);
          const disabledSource = !CINDY_MAKE_ENABLED && (isCindyMakeSource(knownSource) || isCindyMakeSource(task.sessionSource));
          const status = previous.get(peer)?.status ?? 'disconnected';
          return { item: { ...task, peer, status }, disabledSource };
        });
        joinedSharedTaskDirectory.replace(owner, visibleTasks.filter(task => !task.disabledSource).map(task => task.item));
        const current = new Set(visibleTasks.map(({ item }) => item.peer));
        if (!Array.isArray(result)) for (const peer of result.pendingGuestPeers) current.add(peer);
        for (const id of new Set([...remoteProjectsStore.getAllDeviceIds(), ...linked.keys()])) {
          if (!parseSharedTaskPeer(id) || current.has(id)) continue;
          linked.delete(id);
          resetRemoteDataOwnerPushFence(id);
          remoteProjectsStore.removeDevice(id);
          void window.electronAPI.deviceLink.closeLink(id).catch(() => undefined);
        }
        for (const { item, disabledSource } of visibleTasks) {
          if (!currentPoll()) return null;
          const { peer, sessionId } = item;
          const visible = () => currentPoll() && !isCollabSessionHidden(sessionId);
          if (!visible()) continue;
          rememberSharedTaskPeer(sessionId, peer);
          try {
            if (disabledSource) {
              await leaveHiddenSharedTask(item, visible);
              linked.delete(peer);
              continue;
            }
            if (!bypassAllCooldown && isSharedTaskPeerRemoteDisabledCoolingDown(peer)) {
              remoteProjectsStore.markDeviceDisconnected(peer);
              joinedSharedTaskDirectory.setStatus(owner, item, 'disconnected');
              continue;
            }
            const alreadyLinked = (linked.has(peer) || item.status === 'connected') &&
              item.status !== 'disconnected' && !remoteProjectsStore.wasDeviceExplicitlyRemoved(peer);
            const session = await connectJoinedSharedTask(item, visible, {
              alreadyLinked, onSubscribed: () => linked.set(peer, sessionId),
            });
            if (session && visible()) linked.set(peer, sessionId);
            else if (visible() && !joinedSharedTaskDirectory.getSnapshot().some(entry => entry.peer === peer)) linked.delete(peer);
          } catch (error) {
            if (!currentPoll()) return null;
            if (isDeterministicRemoteRefusalError(error)) {
              linked.delete(peer);
              recordSharedTaskPeerRemoteDisabled(peer);
            } else if (isTransientPeerUnreachableError(error)) {
              recordSharedTaskPeerUnreachable(peer);
            }
            if (isSharedTaskPeerRemoteDisabledCoolingDown(peer)) linked.delete(peer);
          }
        }
        return sharedTasks.length;
      } catch { return null; }
    };
    const poller = startSharedTaskListPoller({ poll, isVisible: () => document.visibilityState !== 'hidden' });
    let refreshScheduled = false;
    const refresh = () => {
      if (refreshScheduled) return;
      refreshScheduled = true;
      queueMicrotask(() => {
        refreshScheduled = false;
        if (currentOwner()) poller.refresh();
      });
    };
    const refreshMembershipChanged = () => {
      membershipRevision++;
      bypassNextPoll = true;
      poller.refresh();
    };
    const visibilityChanged = () => poller.visibilityChanged();
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener(membershipChangedEvent, refreshMembershipChanged);
    window.addEventListener(accessEndedEvent, refreshMembershipChanged);
    const offRecovery = subscribeSharedTaskPeerRecovery(() => {
      if (currentOwner()) refresh();
    });
    const offStatus = window.electronAPI.deviceLink.onStatusChanged((state) => {
      if (currentOwner() && (state.status === 'online' ||
          ('sharedTaskRelayOnline' in state && state.sharedTaskRelayOnline === true))) {
        clearAllSharedTaskRemoteDisabled();
        refresh();
      }
    });
    const offPresence = window.electronAPI.deviceLink.onPresenceChanged?.((snap) => {
      if (currentOwner()) handleSharedTaskHostPresence(snap);
    });
    const forgetReadCompletion = ({ deviceId }: { deviceId: string }) => {
      if (currentOwner()) forgetLegacySharedTaskCompletions(deviceId);
    };
    const handlePeerReopened = ({ deviceId }: { deviceId: string }) => {
      if (!currentOwner()) return;
      forgetLegacySharedTaskCompletions(deviceId);
      clearSharedTaskHostRemoteDisabled(deviceId);
    };
    const offPeerReset = window.electronAPI.deviceLink.onPeerLinkReset?.(forgetReadCompletion);
    const offPeerReopened = window.electronAPI.deviceLink.onPeerLinkReopened?.(handlePeerReopened);
    return () => {
      disposed = true;
      joinedSharedTaskDirectory.replace(owner, []);
      poller.dispose();
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener(membershipChangedEvent, refreshMembershipChanged);
      window.removeEventListener(accessEndedEvent, refreshMembershipChanged);
      offRecovery();
      offStatus();
      offPresence?.();
      offPeerReset?.();
      offPeerReopened?.();
      for (const [peer, sessionId] of linked) {
        if (!isDataOwnerGenerationCurrent(owner)) break;
        void window.electronAPI.deviceLink.unsubscribe(peer, ['session:' + sessionId]).catch(() => undefined);
        remoteProjectsStore.removeDevice(peer);
        resetRemoteDataOwnerPushFence(peer);
      }
    };
  }, [dataOwnerId, owner, dataOwnerRecoveryEpoch, isAuthenticated, waitingForAssignment]);
}
