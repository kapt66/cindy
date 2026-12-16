import { afterEach, expect, it } from 'vitest';
import { sharedTaskGuestPeer, sharedTaskHostPeer } from '@cindy/device-link';
import { setDataOwnerGeneration, __testing as dataOwnerTesting } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import {
  activeMekaReviewSessionId, deriveActiveMekaReviewSession, getActiveMekaReviewSession,
  resolveActiveMekaReviewTarget, setActiveMekaReviewSession,
} from '../activeMekaReviewSession';

const task: Session = {
  id: 'task', userId: 'account', title: 'Review task', status: 'active', workspaceKind: 'dialogue', workingDir: null, extraDirs: [],
  agentKind: 'cc', model: 'fixture', effort: 'medium', permissionMode: 'default', sdkSessionId: null,
  totalTokenUsage: 0, totalCostUsd: 0, contextTokens: 0, contextWindow: 0, fastMode: false,
  clearedAt: null, pinnedAt: null, userSendAt: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
const peer = sharedTaskHostPeer('share', 'host-device');

afterEach(() => {
  setActiveMekaReviewSession(null);
  dataOwnerTesting.reset();
});

it.each([
  ['ordinary', '/cc-agent/task', {}],
  ['Meka', '/cc-agent/task', { workspaceKind: 'meka' }],
  ['PSB', '/cc-agent/task', { remoteHostId: 'psb:workspace' }],
  ['MCPR', '/cc-agent/task', { remoteHostId: 'mcpr:project' }],
  ['Orca', '/cc-agent/orca/task', { orcaRole: 'lead' }],
] satisfies Array<[string, string, Partial<Session>]>)('targets the visible %s session', (_label, path, fields) => {
  const row = { ...task, ...fields };
  const visible = deriveActiveMekaReviewSession(activeMekaReviewSessionId(path), null, undefined, row, []);
  expect(visible).toMatchObject({ remoteHostId: row.remoteHostId ?? null });
  expect(resolveActiveMekaReviewTarget(visible)).toEqual({ ok: true, payload: { sessionId: 'task' } });
});

it('uses the requested device rather than a same-ID local or remote row', () => {
  const mirror = { ...task, deviceLinkDeviceId: 'ordinary-device' };
  const shared = { ...task, deviceLinkDeviceId: peer };
  const remotes = [mirror, shared];
  const get = (device: string | null, sticky?: string) =>
    resolveActiveMekaReviewTarget(deriveActiveMekaReviewSession(task.id, device, sticky, task, remotes));

  expect(get(peer, mirror.deviceLinkDeviceId)).toEqual({ ok: true, payload: { sessionId: 'task', deviceId: peer } });
  expect(get(null, peer)).toEqual({ ok: true, payload: { sessionId: 'task', deviceId: peer } });
  expect(get('local')).toEqual({ ok: true, payload: { sessionId: 'task' } });
  expect(get('local', peer)).toEqual({ ok: false, reason: 'no_active_session' });
  expect(get(mirror.deviceLinkDeviceId)).toEqual({ ok: false, reason: 'unsupported_device_mirror' });
  expect(get('missing-device')).toEqual({ ok: false, reason: 'no_active_session' });
  expect(resolveActiveMekaReviewTarget({
    sessionId: task.id, status: 'active', readOnly: false, remoteHostId: null,
    deviceId: sharedTaskGuestPeer('share', 'member', 'guest-device'),
  })).toEqual({ ok: false, reason: 'unsupported_device_mirror' });
});

it.each([
  { ...task, status: 'archived' },
  { ...task, taskMove: { state: 'moving', deviceId: 'new-device', sessionId: 'new-task' } },
] satisfies Session[])('rejects inactive or read-only tasks', row => {
  const visible = deriveActiveMekaReviewSession(row.id, null, undefined, row, []);
  expect(resolveActiveMekaReviewTarget(visible)).toEqual({ ok: false, reason: 'inactive_session' });
});

it.each(['/settings', '/cc-agent/new', '/cc-agent/orca/new', '/cc-agent', '/cc-agent/files/task'])('clears the previous task at %s', path => {
  const visible = deriveActiveMekaReviewSession(task.id, null, undefined, task, []);
  setActiveMekaReviewSession(visible);
  expect(getActiveMekaReviewSession()?.sessionId).toBe(task.id);
  setActiveMekaReviewSession(deriveActiveMekaReviewSession(activeMekaReviewSessionId(path), null, undefined, task, []));
  expect(resolveActiveMekaReviewTarget(getActiveMekaReviewSession())).toEqual({ ok: false, reason: 'no_active_session' });
});

it.each(['account-a', 'account-b', null])('clears the visible session synchronously at an owner generation boundary (%s)', nextOwner => {
  setDataOwnerGeneration('account-a', 1);
  const visible = deriveActiveMekaReviewSession(task.id, null, undefined, task, []);
  setActiveMekaReviewSession(visible);
  expect(getActiveMekaReviewSession()).toBe(visible);
  setDataOwnerGeneration(nextOwner, 2);
  expect(getActiveMekaReviewSession()).toBeNull();
});
