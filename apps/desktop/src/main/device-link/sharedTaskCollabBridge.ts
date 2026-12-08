import { sharedTaskAccountName, sharedTaskHostPeer, type InvokeResultPayload, type SharedTaskApi } from '@cindy/device-link';
import { isIpcError } from '../../shared/ipc-errors.js';
import { DISCUSSION_EXECUTOR_ROLE_NAME, readSessionDiscussionMode, SESSION_DISCUSSION_IPC } from '../../shared/sessionDiscussionMode.js';
import type { MekaPsbSharedTaskBridge } from '../meka-psb/mekaPsbCollabIpc.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import type { SharedTaskHost } from './sharedTaskHost.js';

type Host = Pick<SharedTaskHost, 'activeSharedTaskIds' | 'detail' | 'open' | 'remove' | 'captureManagementScope'> & {
  invite(sharedTaskId: string): Promise<{ invitation: string; invitationLink?: string }>;
};

interface SharedTaskCollabBridgePorts {
  waitForRelay(): Promise<void>;
  relayOnline(): boolean;
  available(): boolean;
  host(): Host;
  api: Pick<SharedTaskApi, 'get' | 'join' | 'leave' | 'list'>;
  forgetSharedTaskList(): void;
  getCurrentUserId(): string | null;
  getDisplayName(): string | null | undefined;
  runScoped<T>(assertCurrent: () => void, work: () => Promise<T>): Promise<T>;
  invoke(peer: string, channel: string, args: unknown[], preSend: () => void): Promise<InvokeResultPayload>;
}

function hasCode(error: unknown, code: 'NOT_FOUND' | 'SHARED_TASK_SELF_JOIN'): boolean {
  return isIpcError(error) && error.code === code;
}

export function createSharedTaskCollabBridge(ports: SharedTaskCollabBridgePorts): MekaPsbSharedTaskBridge {
  async function requireRelay(assertCurrent: () => void): Promise<void> {
    assertCurrent();
    await ports.waitForRelay();
    assertCurrent();
    if (!ports.relayOnline()) throwIpcError('DEVICE_LINK_NOT_CONNECTED', 'Shared task relay is offline');
    if (!ports.available()) throwIpcError('UNSUPPORTED_CAPABILITY', 'Shared task sharing is unavailable');
  }

  async function guarded<T>(assertCurrent: () => void, work: () => Promise<T>): Promise<T> {
    assertCurrent();
    try { return await ports.runScoped(assertCurrent, work); }
    finally { assertCurrent(); }
  }

  async function open(sessionId: string, assertCurrent: () => void) {
    await requireRelay(assertCurrent);
    assertCurrent();
    const host = ports.host();
    const assertHostCurrent = host.captureManagementScope(sessionId);
    const check = () => { assertCurrent(); assertHostCurrent(); };
    const active = host.activeSharedTaskIds().find(id => host.detail(id)?.sessionId === sessionId);
    const sharedTaskId = active ?? await guarded(check, () => host.open(sessionId));
    check();
    return { host, sharedTaskId, check };
  }

  async function listJoined(assertCurrent: () => void) {
    assertCurrent();
    const accountId = ports.getCurrentUserId();
    if (!accountId || !ports.relayOnline() || !ports.available()) return [];
    try {
      return (await ports.api.list()).filter(row => row.ownerAccountId !== accountId);
    } catch {
      return [];
    } finally {
      assertCurrent();
    }
  }

  return {
    async ensureSharedTaskOpen(sessionId, assertCurrent) {
      return (await open(sessionId, assertCurrent)).sharedTaskId;
    },
    async prepareInvitations(sessionId, personIds, assertCurrent) {
      const { host, sharedTaskId, check } = await open(sessionId, assertCurrent);
      const invitations: Record<string, string> = {};
      for (const personId of new Set(personIds)) {
        const issued = await guarded(check, () => host.invite(sharedTaskId));
        invitations[String(personId)] = issued.invitationLink ?? issued.invitation;
      }
      return { sharedTaskId, invitations };
    },
    async joinInvitation(invitation, assertCurrent) {
      await requireRelay(assertCurrent);
      const name = sharedTaskAccountName(ports.getDisplayName() || 'Collaborator');
      const joined = await guarded(assertCurrent, () => ports.api.join(invitation, name)).catch(error => {
        if (hasCode(error, 'SHARED_TASK_SELF_JOIN')) return null;
        throw error;
      });
      if (!joined) return { selfOwner: true };
      ports.forgetSharedTaskList();
      const { sharedTaskId, memberId } = joined;
      const detail = await guarded(assertCurrent, () => ports.api.get(sharedTaskId)).catch(() => null);
      assertCurrent();
      return { sharedTaskId, memberId, ...(detail ? { hostDeviceId: detail.hostDeviceId } : {}) };
    },
    async removeMember(sharedTaskId, memberId, assertCurrent) {
      await requireRelay(assertCurrent);
      await guarded(assertCurrent, () => ports.host().remove(sharedTaskId, memberId)).catch(error => {
        if (!hasCode(error, 'NOT_FOUND')) throw error;
      });
    },
    async leaveSharedTask(sharedTaskId, assertCurrent) {
      await requireRelay(assertCurrent);
      await guarded(assertCurrent, () => ports.api.leave(sharedTaskId)).catch(error => {
        if (!hasCode(error, 'NOT_FOUND')) throw error;
      });
      ports.forgetSharedTaskList();
    },
    async resolveJoinedSharedTask(localSessionId, assertCurrent) {
      const matches = (await listJoined(assertCurrent)).filter(item => item.sessionId === localSessionId);
      // A session-only lookup cannot choose between two distinct host routes.
      const [row] = matches;
      if (!row || matches.some(item => item.sharedTaskId !== row.sharedTaskId || item.hostDeviceId !== row.hostDeviceId)) return null;
      const { sharedTaskId, sessionId, hostDeviceId, title } = row;
      return { sharedTaskId, sessionId, hostDeviceId, title };
    },
    async findJoinedSharedTaskSessionIds(psbSessionId, assertCurrent) {
      return [...new Set((await listJoined(assertCurrent)).filter(item => item.sessionId === psbSessionId).map(item => item.sessionId))];
    },
    async readRemoteDiscussionState(sharedTaskId, hostDeviceId, sessionId, assertCurrent) {
      assertCurrent();
      const fallback = { mode: 'agent' as const, executorRoleName: DISCUSSION_EXECUTOR_ROLE_NAME };
      if (!ports.relayOnline() || !ports.available()) return fallback;
      try {
        const peer = sharedTaskHostPeer(sharedTaskId, hostDeviceId);
        const result = await ports.invoke(peer, SESSION_DISCUSSION_IPC.getMode, [sessionId], assertCurrent);
        if (!result.ok || !result.result || typeof result.result !== 'object') return fallback;
        const { mode, executorRoleName } = result.result as { mode?: unknown; executorRoleName?: unknown };
        const currentMode = readSessionDiscussionMode(mode);
        if (!currentMode) return fallback;
        return { mode: currentMode, executorRoleName: typeof executorRoleName === 'string' && executorRoleName.trim()
          ? executorRoleName : fallback.executorRoleName };
      } catch {
        return fallback;
      } finally {
        assertCurrent();
      }
    },
  };
}
