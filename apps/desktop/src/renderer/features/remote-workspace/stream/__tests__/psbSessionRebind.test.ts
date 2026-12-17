// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type {
  PsbRemoteSession,
  PsbRemoteWorkspace,
  PsbSessionsReboundEvent,
} from '../../../../../shared/psb-remote-workspace';
import {
  shouldPollPsbRemoteSessionStatus,
  usePsbRemoteSessionStatus,
} from '../usePsbRemoteSessionStatus';
import { usePsbSessionRebind } from '../psbSessionRebind';

function session(patch: Partial<PsbRemoteSession> = {}): PsbRemoteSession {
  return {
    id: 'psb-a',
    workspaceId: 'ws-a',
    clientId: 'client-a',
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

function workspace(patch: Partial<PsbRemoteWorkspace> = {}): PsbRemoteWorkspace {
  return {
    id: 'ws-a',
    title: 'Workspace A',
    note: '',
    clientId: 'client-a',
    clientName: 'Machine A',
    clientOnline: true,
    clientPlatform: 'linux',
    state: 'ready',
    templateKey: null,
    templateTitle: null,
    directoryName: 'proj-a',
    clientPath: null,
    occupancy: { occupied: false, byMe: false, personId: null, personName: '', occupiedAt: null },
    usable: true,
    unusableReason: null,
    sessionCount: 1,
    webUrl: null,
    sessionsWebUrl: null,
    ...patch,
  };
}

function installBridge(overrides: Record<string, unknown> = {}): void {
  Object.assign(window, {
    electronAPI: {
      psbRemote: {
        sessionStatus: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
          session: session({ id: sessionId }),
          workspace: workspace(),
        })),
        onSessionsRebound: vi.fn(() => () => {}),
        ...overrides,
      },
    },
  });
}

function captureReboundHandler(): (event: PsbSessionsReboundEvent) => void {
  let handler: ((event: PsbSessionsReboundEvent) => void) | null = null;
  installBridge({
    onSessionsRebound: vi.fn((next: (event: PsbSessionsReboundEvent) => void) => {
      handler = next;
      return () => {
        handler = null;
      };
    }),
  });
  return (event) => {
    if (!handler) throw new Error('rebound handler was not subscribed');
    handler(event);
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as { electronAPI?: unknown }).electronAPI;
});

it('keeps composer usable for a terminal PSB session and says the next send rebuilds it', async () => {
  installBridge({
    sessionStatus: vi.fn(async () => ({
      session: session({ status: 'stopped' }),
      workspace: workspace(),
    })),
  });
  const { result } = renderHook(() => usePsbRemoteSessionStatus('psb-a'));
  await act(async () => {});

  expect(result.current.snapshot?.session.status).toBe('stopped');
  expect(result.current.inputAllowed).toBe(true);
  expect(result.current.inputBlockedReasonKey).toBeNull();
  expect(result.current.needsRebind).toBe(true);
});

it('still blocks input when the workspace is occupied by someone else', async () => {
  installBridge({
    sessionStatus: vi.fn(async () => ({
      session: session(),
      workspace: workspace({
        occupancy: { occupied: true, byMe: false, personId: '42', personName: 'Someone', occupiedAt: 1 },
      }),
    })),
  });
  const { result } = renderHook(() => usePsbRemoteSessionStatus('psb-a'));
  await act(async () => {});

  expect(result.current.inputAllowed).toBe(false);
  expect(result.current.inputBlockedReasonKey).toBe('remoteWorkspace.error.workspaceOccupied');
});

it('switches the effective remote identity to the new session and shows a dismissible light notice', () => {
  const pushRebound = captureReboundHandler();
  const { result } = renderHook(() => usePsbSessionRebind('local-rebind-1', 'psb:psb-old'));
  expect(result.current.remoteHostId).toBe('psb:psb-old');
  expect(result.current.noticeVisible).toBe(false);

  act(() => {
    pushRebound({
      localSessionId: 'local-rebind-1',
      previousRemoteHostId: 'psb:psb-old',
      remoteHostId: 'psb:psb-new',
    });
  });
  expect(result.current.remoteHostId).toBe('psb:psb-new');
  expect(result.current.noticeVisible).toBe(true);

  act(() => {
    result.current.dismissNotice();
  });
  expect(result.current.noticeVisible).toBe(false);
  expect(result.current.remoteHostId).toBe('psb:psb-new');
});

it('ignores a rebound push for another local task', () => {
  const pushRebound = captureReboundHandler();
  const { result } = renderHook(() => usePsbSessionRebind('local-rebind-2', 'psb:psb-old'));
  act(() => {
    pushRebound({
      localSessionId: 'local-other',
      previousRemoteHostId: 'psb:psb-other-old',
      remoteHostId: 'psb:psb-other-new',
    });
  });
  expect(result.current.remoteHostId).toBe('psb:psb-old');
  expect(result.current.noticeVisible).toBe(false);
});

it('disables psb-remote:session-status polling for headless automation PSB sessions while keeping normal remote workspace sessions active', async () => {
  const sessionStatus = vi.fn(async () => ({
    session: session(),
    workspace: workspace(),
  }));
  installBridge({ sessionStatus });

  const headlessAutomation = {
    source: 'scheduler' as const,
    title: 'AI 首审 · DEMO-54',
    remoteHostId: 'psb:psb-auto',
  };
  const normalRemote = {
    source: 'desktop' as const,
    title: 'Checkout',
    remoteHostId: 'psb:psb-user',
  };

  expect(shouldPollPsbRemoteSessionStatus(headlessAutomation, { readOnly: false })).toBe(false);
  expect(shouldPollPsbRemoteSessionStatus(normalRemote, { readOnly: false })).toBe(true);
  expect(shouldPollPsbRemoteSessionStatus(normalRemote, { readOnly: true })).toBe(false);

  renderHook(() =>
    usePsbRemoteSessionStatus('psb-auto', {
      enabled: shouldPollPsbRemoteSessionStatus(headlessAutomation, {
        readOnly: false,
        psbSessionId: 'psb-auto',
      }),
    }),
  );
  await act(async () => {});
  expect(sessionStatus).not.toHaveBeenCalled();

  renderHook(() =>
    usePsbRemoteSessionStatus('psb-user', {
      enabled: shouldPollPsbRemoteSessionStatus(normalRemote, {
        readOnly: false,
        psbSessionId: 'psb-user',
      }),
    }),
  );
  await act(async () => {});
  expect(sessionStatus).toHaveBeenCalledTimes(1);
});
