import {
  isDeterministicRemoteRefusalError,
  isTransientPeerUnreachableError,
  sharedTaskHostPeer,
  type SharedTaskListItem,
} from '@cindy/device-link';
import { filterCindyMakeSharedTasks } from '@cindy/maker-shared/cindy-make-feature';
import { getDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import { createLogger } from '@/lib/logger';
import * as sessionService from '@/lib/sessionService';
import { sessionsStore } from '@/lib/sessionsStore';
import { resetRemoteDataOwnerPushFence } from '@/lib/remoteDataOwnerPushFence';
import { remoteProjectsStore } from './remoteProjectsStore';
import { revokedDevicesStore } from './revokedDevicesStore';
import {
  clearSharedTaskPeerRemoteDisabled,
  getCachedSharedTaskSessionSource,
  isCollabSessionHidden,
  isSharedTaskPeerRemoteDisabledCoolingDown,
  recordSharedTaskPeerRemoteDisabled,
  recordSharedTaskPeerUnreachable,
  rememberSharedTaskSessionSource,
} from './sharedTaskVisibilityState';

export {
  clearAllSharedTaskRemoteDisabled,
  clearSharedTaskHostRemoteDisabled,
  clearSharedTaskPeerRemoteDisabled,
  excludeClosedOwnedShares,
  getCachedSharedTaskSessionSource,
  getRememberedSharedTaskPeer,
  handleSharedTaskHostPresence,
  isCollabSessionHidden,
  isSharedTaskPeerRemoteDisabledCoolingDown,
  markCollabSessionHidden,
  noteSharedTaskPeerPresenceDisabled,
  recordOwnedShareClosures,
  recordSharedTaskPeerRemoteDisabled,
  recordSharedTaskPeerUnreachable,
  rememberSharedTaskPeer,
  rememberSharedTaskSessionSource,
  subscribeOwnedShareClosure,
  subscribeSharedTaskPeerRecovery,
  unmarkCollabSessionHidden,
} from './sharedTaskVisibilityState';

const log = createLogger('SharedTaskVisibility');

export type SharedTaskControllabilityDevice = Pick<
  DeviceLinkDeviceView,
  'deviceId' | 'online' | 'remoteControlEnabled' | 'controlEnabled'
>;

export function isSameAccountHostUncontrollable(
  hostDeviceId: string,
  devices?: readonly SharedTaskControllabilityDevice[] | null,
): boolean {
  if (revokedDevicesStore.has(hostDeviceId)) return true;
  if (!devices) return false;
  const device = devices.find(item => item.deviceId === hostDeviceId);
  if (!device) return false;
  return !device.online || !device.remoteControlEnabled || !device.controlEnabled;
}

export async function leaveHiddenSharedTask(task: SharedTaskListItem, isCurrent: () => boolean) {
  if (!isCurrent()) return;
  await window.electronAPI.sharedTask.account({ action: 'leave', sharedTaskId: task.sharedTaskId });
  if (!isCurrent()) return;
  const peer = sharedTaskHostPeer(task.sharedTaskId, task.hostDeviceId);
  resetRemoteDataOwnerPushFence(peer);
  void window.electronAPI.deviceLink.closeLink(peer).catch(() => undefined);
  remoteProjectsStore.removeDevice(peer);
}

export function filterVisibleSharedTasks<Task extends SharedTaskListItem & { local?: boolean }>(
  tasks: readonly Task[],
  isCurrent: () => boolean,
  options?: {
    bypassRemoteDisabledCooldown?: boolean;
    devices?: readonly SharedTaskControllabilityDevice[] | null;
  },
) {
  const owner = getDataOwnerGeneration();
  const deviceId = (task: Task) => task.ownerAccountId === owner.dataOwnerId
    ? task.hostDeviceId : sharedTaskHostPeer(task.sharedTaskId, task.hostDeviceId);
  return filterCindyMakeSharedTasks(tasks.filter(task =>
    task.ownerAccountId === owner.dataOwnerId || !isCollabSessionHidden(task.sessionId)), {
    isCurrent,
    onHiddenTask: task => task.ownerAccountId === owner.dataOwnerId
      ? Promise.resolve() : leaveHiddenSharedTask(task, isCurrent),
    onHiddenTaskError: () => log.warn('Hidden shared task membership cleanup failed; will retry on refresh'),
    knownSession: task => {
      if (task.local) return sessionsStore.findById(task.sessionId);
      const peer = deviceId(task);
      const mirrored = remoteProjectsStore.getDeviceSessions(peer).find(session => session.id === task.sessionId);
      if (mirrored) {
        if (mirrored.source !== undefined) rememberSharedTaskSessionSource(peer, task.sessionId, mirrored.source);
        return mirrored;
      }
      const cachedSource = getCachedSharedTaskSessionSource(peer, task.sessionId);
      if (cachedSource !== undefined) return { id: task.sessionId, source: cachedSource };
      return undefined;
    },
    readSession: async task => {
      if (task.local) return sessionService.get(task.sessionId);
      const peer = deviceId(task);
      const sameAccountOwner = task.ownerAccountId === owner.dataOwnerId;
      if (!options?.bypassRemoteDisabledCooldown) {
        if (sameAccountOwner && isSameAccountHostUncontrollable(peer, options?.devices)) {
          return null;
        }
        if (isSharedTaskPeerRemoteDisabledCoolingDown(peer)) {
          return null;
        }
      }
      try {
        if (!sameAccountOwner) {
          await window.electronAPI.deviceLink.openLink(peer);
          if (!isCurrent()) return null;
        }
        const session = await window.electronAPI.deviceLink.invoke(peer, 'local-db:sessions:get', [task.sessionId]) as Session;
        if (isCurrent()) {
          clearSharedTaskPeerRemoteDisabled(peer);
          if (session?.id === task.sessionId) {
            rememberSharedTaskSessionSource(peer, task.sessionId, session.source ?? null);
          }
        }
        return session;
      } catch (error) {
        if (isCurrent()) {
          if (isDeterministicRemoteRefusalError(error)) recordSharedTaskPeerRemoteDisabled(peer);
          else if (isTransientPeerUnreachableError(error)) recordSharedTaskPeerUnreachable(peer);
        }
        throw error;
      }
    },
  });
}
