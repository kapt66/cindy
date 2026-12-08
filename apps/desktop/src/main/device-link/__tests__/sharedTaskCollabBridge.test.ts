import { sharedTaskHostPeer, type InvokeResultPayload, type SharedTaskDetail, type SharedTaskListItem } from '@cindy/device-link';
import { expect, it, vi } from 'vitest';
import { createIpcError } from '../../../shared/ipc-errors.js';
import { SESSION_DISCUSSION_IPC } from '../../../shared/sessionDiscussionMode.js';
import { createSharedTaskCollabBridge } from '../sharedTaskCollabBridge.js';

const guestTask: SharedTaskListItem = {
  sessionId: 'task', sharedTaskId: 'share', ownerAccountId: 'host-account', hostDeviceId: 'host-device',
  title: 'Joined task', revision: 1,
};
const hosted: SharedTaskDetail = {
  ...guestTask, sharedTaskId: 'local-share', ownerAccountId: 'me', title: 'Hosted task',
  status: 'active', guests: [], memberLabels: [],
};
const joined = { sharedTaskId: 'share', memberId: 'guest-member', status: 'joined' as const, created: true };

function fixture() {
  const assertCurrent = vi.fn<() => void>();
  const assertHostCurrent = vi.fn<() => void>();
  const host = {
    activeSharedTaskIds: vi.fn<() => string[]>(() => []),
    detail: vi.fn<(_id: string) => SharedTaskDetail | null>(() => null),
    captureManagementScope: vi.fn(() => assertHostCurrent),
    open: vi.fn(async () => 'local-share'),
    invite: vi.fn<(_id: string) => Promise<{ invitation: string; invitationLink?: string }>>(),
    remove: vi.fn(async () => {}),
  };
  const ports: Parameters<typeof createSharedTaskCollabBridge>[0] = {
    waitForRelay: vi.fn(async () => {}), relayOnline: vi.fn(() => true), available: vi.fn(() => true),
    host: vi.fn(() => host),
    api: {
      list: vi.fn(async () => [{ ...hosted }, guestTask]),
      join: vi.fn(async () => joined),
      get: vi.fn(async () => ({ ...guestTask, status: 'active' as const, guests: [], memberLabels: [] })),
      leave: vi.fn(async () => ({ memberId: joined.memberId, status: 'left' as const })),
    },
    forgetSharedTaskList: vi.fn(),
    getCurrentUserId: () => 'me', getDisplayName: () => ' Cindy User ',
    runScoped: async (check, work) => { check(); return work(); },
    invoke: vi.fn(async (): Promise<InvokeResultPayload> => ({ ok: true, result: { mode: 'group', executorRoleName: 'AI' } })),
  };
  return { bridge: createSharedTaskCollabBridge(ports), assertCurrent, assertHostCurrent, host, ports };
}

it('reuses the open task by session ID and opens only when no share matches', async () => {
  const { bridge, host, ports, assertCurrent } = fixture();
  host.activeSharedTaskIds.mockReturnValue(['local-share']);
  host.detail.mockReturnValueOnce(hosted).mockReturnValueOnce({ ...hosted, sessionId: 'other-task' });
  await expect(bridge.ensureSharedTaskOpen('task', assertCurrent)).resolves.toBe('local-share');
  expect(host.open).not.toHaveBeenCalled();
  await expect(bridge.ensureSharedTaskOpen('task', assertCurrent)).resolves.toBe('local-share');
  expect(host.open).toHaveBeenCalledExactlyOnceWith('task');
  expect(ports.waitForRelay).toHaveBeenCalledTimes(2);
});

it('issues separate invitations serially and prefers the full encrypted invitation link', async () => {
  const { bridge, host, assertCurrent } = fixture();
  const first = Promise.withResolvers<{ invitation: string; invitationLink: string }>();
  host.invite.mockImplementationOnce(() => first.promise).mockResolvedValueOnce({ invitation: 'legacy-fixture' });
  const prepared = bridge.prepareInvitations('task', [3, 5, 3], assertCurrent);
  await vi.waitFor(() => expect(host.invite).toHaveBeenCalledExactlyOnceWith('local-share'));
  first.resolve({ invitation: 'bare-fixture', invitationLink: 'cindy://example/fixture' });
  await expect(prepared).resolves.toEqual({
    sharedTaskId: 'local-share', invitations: { '3': 'cindy://example/fixture', '5': 'legacy-fixture' },
  });
  expect(host.invite).toHaveBeenCalledTimes(2);
});

it.each([
  { relay: false, supported: true, code: 'DEVICE_LINK_NOT_CONNECTED' },
  { relay: true, supported: false, code: 'UNSUPPORTED_CAPABILITY' },
])('fails before writes when relay=$relay and sharing supported=$supported', async ({ relay, supported, code }) => {
  const { bridge, ports, assertCurrent } = fixture();
  vi.mocked(ports.relayOnline).mockReturnValue(relay);
  vi.mocked(ports.available).mockReturnValue(supported);
  await expect(bridge.ensureSharedTaskOpen('task', assertCurrent)).rejects.toMatchObject({ code });
  await expect(bridge.prepareInvitations('task', [3], assertCurrent)).rejects.toMatchObject({ code });
  await expect(bridge.joinInvitation('fixture', assertCurrent)).rejects.toMatchObject({ code });
  expect(ports.host).not.toHaveBeenCalled();
  expect(ports.api.join).not.toHaveBeenCalled();
});

it('keeps host and guest limit errors intact', async () => {
  const { bridge, host, assertCurrent } = fixture();
  const hostLimit = createIpcError('SHARED_TASK_HOST_LIMIT', 'Limit reached');
  host.open.mockRejectedValueOnce(hostLimit);
  await expect(bridge.ensureSharedTaskOpen('task', assertCurrent)).rejects.toBe(hostLimit);
  const guestLimit = createIpcError('SHARED_TASK_GUEST_LIMIT', 'Limit reached');
  host.invite.mockRejectedValueOnce(guestLimit);
  await expect(bridge.prepareInvitations('task', [3, 5], assertCurrent)).rejects.toBe(guestLimit);
  expect(host.invite).toHaveBeenCalledOnce();
});

it('stops issuing invitations after the caller or host management scope changes', async () => {
  const { bridge, host, assertCurrent, assertHostCurrent } = fixture();
  host.invite.mockImplementationOnce(async () => {
    assertHostCurrent.mockImplementation(() => { throw new Error('host closed the task'); });
    return { invitation: 'fixture' };
  });
  await expect(bridge.prepareInvitations('task', [3, 5], assertCurrent)).rejects.toThrow('host closed the task');
  expect(host.invite).toHaveBeenCalledOnce();
});

it('checks the caller again after waiting for the relay before acquiring the host', async () => {
  const { bridge, ports, assertCurrent } = fixture();
  const relay = Promise.withResolvers<void>();
  vi.mocked(ports.waitForRelay).mockReturnValueOnce(relay.promise);
  const preparing = bridge.prepareInvitations('task', [3], assertCurrent);
  assertCurrent.mockImplementation(() => { throw new Error('scope changed'); });
  relay.resolve();
  await expect(preparing).rejects.toThrow('scope changed');
  expect(ports.host).not.toHaveBeenCalled();
});

it('joins with the current account name, refreshes the list, and returns the verified host ID', async () => {
  const { bridge, ports, assertCurrent } = fixture();
  await expect(bridge.joinInvitation('cindy://example/fixture', assertCurrent)).resolves.toEqual({
    memberId: 'guest-member', sharedTaskId: 'share', hostDeviceId: 'host-device',
  });
  expect(ports.api.join).toHaveBeenCalledExactlyOnceWith('cindy://example/fixture', 'Cindy User');
  expect(ports.forgetSharedTaskList).toHaveBeenCalledOnce();
  expect(ports.api.get).toHaveBeenCalledExactlyOnceWith('share');
});

it('bypasses self-join and returns a successful guest receipt when host lookup is unavailable', async () => {
  const { bridge, ports, assertCurrent } = fixture();
  vi.mocked(ports.api.join).mockRejectedValueOnce(createIpcError('SHARED_TASK_SELF_JOIN', 'Shared task request rejected'));
  await expect(bridge.joinInvitation('fixture', assertCurrent)).resolves.toEqual({ selfOwner: true });
  expect(ports.forgetSharedTaskList).not.toHaveBeenCalled();
  expect(ports.api.get).not.toHaveBeenCalled();
  vi.mocked(ports.api.get).mockRejectedValueOnce(new Error('offline'));
  await expect(bridge.joinInvitation('fixture', assertCurrent)).resolves.toEqual({ sharedTaskId: 'share', memberId: 'guest-member' });
  expect(ports.forgetSharedTaskList).toHaveBeenCalledOnce();
});

it('treats absent members and memberships as completed while preserving other failures', async () => {
  const { bridge, host, ports, assertCurrent } = fixture();
  const missing = createIpcError('NOT_FOUND', 'Shared task request rejected');
  host.remove.mockRejectedValueOnce(missing);
  vi.mocked(ports.api.leave).mockRejectedValueOnce(missing);
  await expect(bridge.removeMember('share', 'guest-member', assertCurrent)).resolves.toBeUndefined();
  await expect(bridge.leaveSharedTask('share', assertCurrent)).resolves.toBeUndefined();
  expect(host.remove).toHaveBeenCalledExactlyOnceWith('share', 'guest-member');
  expect(ports.api.leave).toHaveBeenCalledExactlyOnceWith('share');
  expect(ports.forgetSharedTaskList).toHaveBeenCalledOnce();
  const forbidden = createIpcError('PERMISSION_DENIED', 'Shared task request rejected');
  host.remove.mockRejectedValueOnce(forbidden);
  vi.mocked(ports.api.leave).mockRejectedValueOnce(forbidden);
  await expect(bridge.removeMember('share', 'guest-member', assertCurrent)).rejects.toBe(forbidden);
  await expect(bridge.leaveSharedTask('share', assertCurrent)).rejects.toBe(forbidden);
  expect(ports.forgetSharedTaskList).toHaveBeenCalledOnce();
});

it('resolves joined tasks by session, skips owned tasks, and ignores ambiguous remote routes', async () => {
  const { bridge, ports, assertCurrent } = fixture();
  const { revision: _revision, ownerAccountId: _owner, ...visitorInfo } = guestTask;
  await expect(bridge.resolveJoinedSharedTask('task', assertCurrent)).resolves.toEqual(visitorInfo);
  await expect(bridge.findJoinedSharedTaskSessionIds('task', assertCurrent)).resolves.toEqual(['task']);
  vi.mocked(ports.api.list).mockResolvedValueOnce([hosted]);
  await expect(bridge.resolveJoinedSharedTask('task', assertCurrent)).resolves.toBeNull();
  vi.mocked(ports.api.list).mockResolvedValueOnce([guestTask, { ...guestTask, sharedTaskId: 'second-share' }]);
  await expect(bridge.resolveJoinedSharedTask('task', assertCurrent)).resolves.toBeNull();
  await expect(bridge.findJoinedSharedTaskSessionIds('other', assertCurrent)).resolves.toEqual([]);
});

it('returns empty guest lookups without waiting for an offline relay', async () => {
  const { bridge, ports, assertCurrent } = fixture();
  vi.mocked(ports.relayOnline).mockReturnValue(false);
  await expect(bridge.resolveJoinedSharedTask('task', assertCurrent)).resolves.toBeNull();
  await expect(bridge.findJoinedSharedTaskSessionIds('task', assertCurrent)).resolves.toEqual([]);
  expect(ports.waitForRelay).not.toHaveBeenCalled();
  expect(ports.api.list).not.toHaveBeenCalled();
  vi.mocked(ports.relayOnline).mockReturnValue(true);
  vi.mocked(ports.api.list).mockRejectedValueOnce(new Error('offline'));
  await expect(bridge.findJoinedSharedTaskSessionIds('task', assertCurrent)).resolves.toEqual([]);
});

it('reads the remote mode on the shared-task route and falls back on timeouts and offline state', async () => {
  const { bridge, ports, assertCurrent } = fixture();
  const read = () => bridge.readRemoteDiscussionState('share', 'host-device', 'task', assertCurrent);
  await expect(read()).resolves.toEqual({ mode: 'group', executorRoleName: 'AI' });
  expect(ports.invoke).toHaveBeenCalledExactlyOnceWith(
    sharedTaskHostPeer('share', 'host-device'), SESSION_DISCUSSION_IPC.getMode, ['task'], assertCurrent,
  );
  vi.mocked(ports.invoke).mockRejectedValueOnce(new Error('timeout'));
  await expect(read()).resolves.toEqual({ mode: 'agent', executorRoleName: 'AI' });
  vi.mocked(ports.relayOnline).mockReturnValue(false);
  await expect(read()).resolves.toEqual({ mode: 'agent', executorRoleName: 'AI' });
  expect(ports.invoke).toHaveBeenCalledTimes(2);
});

it('does not mask an account switch as an offline fallback', async () => {
  const { bridge, ports, assertCurrent } = fixture();
  const stale = new Error('old account');
  vi.mocked(ports.api.list).mockImplementationOnce(async () => {
    assertCurrent.mockImplementation(() => { throw stale; });
    throw new Error('offline');
  });
  await expect(bridge.resolveJoinedSharedTask('task', assertCurrent)).rejects.toBe(stale);
  assertCurrent.mockReset();
  vi.mocked(ports.invoke).mockImplementationOnce(async () => {
    assertCurrent.mockImplementation(() => { throw stale; });
    throw new Error('offline');
  });
  await expect(bridge.readRemoteDiscussionState('share', 'host-device', 'task', assertCurrent)).rejects.toBe(stale);
});
