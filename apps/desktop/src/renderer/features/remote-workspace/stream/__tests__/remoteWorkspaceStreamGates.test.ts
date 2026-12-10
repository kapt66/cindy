import { describe, expect, it } from 'vitest';

import {
  psbSessionInputAllowed,
  type PsbRemoteSession,
  type PsbWorkspaceOccupancy,
} from '../../../../../shared/psb-remote-workspace';
import {
  shouldShowRemoteWorkspaceAdminEntry,
} from '../psbStreamSession';
import { remoteWorkspacePsbSessionId } from '../../sidebar/isRemoteWorkspaceSession';

const NO_OCCUPANCY: PsbWorkspaceOccupancy = {
  occupied: false,
  byMe: false,
  personId: null,
  personName: '',
  occupiedAt: null,
};

const OCCUPIED_BY_OTHER: PsbWorkspaceOccupancy = {
  occupied: true,
  byMe: false,
  personId: '42',
  personName: 'Someone',
  occupiedAt: 1,
};

function session(patch: Partial<PsbRemoteSession> = {}): PsbRemoteSession {
  return {
    id: 'psb-session',
    workspaceId: 'workspace-1',
    clientId: 'client-1',
    title: null,
    agentKind: 'claude-code',
    status: 'running',
    statusMessage: null,
    createdAt: '',
    updatedAt: '',
    createdBy: { personId: null, personName: '', source: 'cindy' },
    webUrl: null,
    ...patch,
  };
}

describe('psbSessionInputAllowed', () => {
  it('allows input only while the session and its workspace are both usable', () => {
    expect(
      psbSessionInputAllowed({
        session: session({ status: 'running' }),
        workspace: { state: 'ready', clientOnline: true, usable: true, unusableReason: null, occupancy: NO_OCCUPANCY },
      }),
    ).toEqual({ allowed: true, reason: null });
    expect(
      psbSessionInputAllowed({
        session: session({ status: 'idle' }),
        workspace: {
          state: 'ready',
          clientOnline: true,
          usable: true,
          unusableReason: null,
          occupancy: { ...OCCUPIED_BY_OTHER, byMe: true, personId: '7' },
        },
      }),
    ).toEqual({ allowed: true, reason: null });
  });

  it.each(['stopped', 'failed'] as const)(
    'does not block input for a terminal PSB session (%s): the next send rebuilds it',
    (status) => {
      expect(
        psbSessionInputAllowed({
          session: session({ status }),
          workspace: { state: 'ready', clientOnline: true, usable: true, unusableReason: null, occupancy: NO_OCCUPANCY },
        }),
      ).toEqual({ allowed: true, reason: null });
    },
  );

  it.each([
    [
      'occupied by someone else',
      session(),
      'remoteWorkspace.error.workspaceOccupied',
      { state: 'ready' as const, clientOnline: true, usable: true, unusableReason: null, occupancy: OCCUPIED_BY_OTHER },
    ],
    [
      'client offline',
      session(),
      'remoteWorkspace.error.clientOffline',
      { state: 'ready' as const, clientOnline: false, usable: true, unusableReason: null, occupancy: NO_OCCUPANCY },
    ],
    [
      'workspace not ready',
      session(),
      'remoteWorkspace.input.workspaceNotReady',
      { state: 'provisioning' as const, clientOnline: true, usable: true, unusableReason: null, occupancy: NO_OCCUPANCY },
    ],
  ])('blocks input with a reason: %s', (_name, currentSession, expectedReason, workspace) => {
    expect(psbSessionInputAllowed({ session: currentSession, workspace })).toEqual({
      allowed: false,
      reason: expectedReason,
    });
  });

  it('PSB 权威字段优先：usable=false + unusableReason 决定阻断原因（本地字段看起来可用也以它为准）', () => {
    expect(
      psbSessionInputAllowed({
        session: session(),
        workspace: {
          state: 'ready',
          clientOnline: true,
          usable: false,
          unusableReason: 'client-offline',
          occupancy: NO_OCCUPANCY,
        },
      }),
    ).toEqual({ allowed: false, reason: 'remoteWorkspace.error.clientOffline' });
  });

  it('reports the first blocking cause in a stable order (occupied → offline → pending)', () => {
    expect(
      psbSessionInputAllowed({
        session: session(),
        workspace: { state: 'ready', clientOnline: false, usable: true, unusableReason: null, occupancy: OCCUPIED_BY_OTHER },
      }).reason,
    ).toBe('remoteWorkspace.error.workspaceOccupied');
    expect(
      psbSessionInputAllowed({
        session: session(),
        workspace: { state: 'provisioning', clientOnline: false, usable: true, unusableReason: null, occupancy: NO_OCCUPANCY },
      }).reason,
    ).toBe('remoteWorkspace.error.clientOffline');
  });
});

describe('shouldShowRemoteWorkspaceAdminEntry / remoteWorkspacePsbSessionId', () => {
  it.each([
    ['psb session', 'session-1', 'psb:abc123', true],
    ['mcpr remote project', 'session-1', 'mcpr:instance-1', false],
    ['ssh host', 'session-1', 'build-box', false],
    ['local session', 'session-1', null, false],
    ['psb without id', 'session-1', 'psb:', false],
    ['missing local session id', null, 'psb:abc123', false],
  ])('renders the admin entry only for a psb session: %s', (_name, sessionId, remoteHostId, expected) => {
    expect(shouldShowRemoteWorkspaceAdminEntry({ sessionId, remoteHostId })).toBe(expected);
    if (expected) {
      expect(remoteWorkspacePsbSessionId(remoteHostId)).toBe('abc123');
    }
  });
});
