// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getDraft,
  patchDraft,
  resetDraftWorkspaceTargets,
  type NewMakerDraftPsbTarget,
} from '@/state/newMakerDraft';
import { __testing as ownerTesting } from '@/contexts/dataOwnerGeneration';
import { usePsbDraftTarget, type UsePsbDraftTargetOptions } from '../usePsbDraftTarget';
import type { NewMakerNavigationIntent } from '../lib/newMakerRouteState';

const target: NewMakerDraftPsbTarget = {
  workspaceId: 'ws-1',
  clientId: 'client-1',
  clientName: '设计机',
  workspaceTitle: 'SAGA2',
  directoryName: 'saga2_design',
  sessionId: null,
};

function makeBridge(
  overrides: Partial<{
    createSession: ReturnType<typeof vi.fn>;
    stopSession: ReturnType<typeof vi.fn>;
    releaseWorkspace: ReturnType<typeof vi.fn>;
  }> = {},
) {
  return {
    createSession:
      overrides.createSession ?? vi.fn(async () => ({ session: { id: 'psb-session-1' } })),
    stopSession: overrides.stopSession ?? vi.fn(async () => undefined),
    releaseWorkspace: overrides.releaseWorkspace ?? vi.fn(async () => ({ workspace: {} })),
    occupyWorkspace: vi.fn(),
  };
}

type Bridge = ReturnType<typeof makeBridge>;

function handoverIntent(
  workspaceId: string,
  overrides: Partial<NewMakerDraftPsbTarget> = {},
): Extract<NewMakerNavigationIntent, { kind: 'psbTarget' }> {
  return {
    kind: 'psbTarget',
    requestId: `psb:${workspaceId}:1`,
    workspaceId,
    clientId: 'client-1',
    clientName: '设计机',
    workspaceTitle: workspaceId === 'ws-1' ? 'SAGA2' : 'SAGA2-2',
    directoryName: workspaceId === 'ws-1' ? 'saga2_design' : 'saga2_design_2',
    ...overrides,
  };
}

function routeStateFor(intent: Extract<NewMakerNavigationIntent, { kind: 'psbTarget' }>) {
  return { workspacePrompt: 'generic', newMakerIntent: intent };
}

interface HookProps {
  intent: NewMakerNavigationIntent | null;
  locationState: unknown;
  locationKey: string;
}

function renderPsb(options: {
  bridge: Bridge;
  intent?: NewMakerNavigationIntent | null;
  busy?: boolean;
  locationState?: unknown;
  locationKey?: string;
  onApply?: (next: NewMakerDraftPsbTarget) => void;
}) {
  const applyTarget = vi.fn(options.onApply);
  const navigate = vi.fn();
  const toastWarning = vi.fn();
  const logWarn = vi.fn();
  let props: HookProps = {
    intent: options.intent ?? null,
    locationState: options.locationState ?? {},
    locationKey: options.locationKey ?? 'loc-1',
  };
  const hook = renderHook(
    (current: HookProps) =>
      usePsbDraftTarget({
        draft: getDraft(),
        getBridge: () => options.bridge as never,
        applyTarget,
        dataOwnerId: 'owner-1',
        location: {
          pathname: '/cc-agent/new',
          search: '',
          hash: '',
          key: current.locationKey,
          state: current.locationState,
        },
        navigate,
        intent: current.intent,
        isBusy: () => options.busy === true,
        toastWarning,
        t: (key: string) => key,
        logWarn,
      }),
    { initialProps: props },
  );
  const rerender = (patch: Partial<HookProps> = {}) => {
    props = { ...props, ...patch };
    hook.rerender(props);
  };
  return { hook, applyTarget, navigate, toastWarning, rerender };
}

beforeEach(() => {
  ownerTesting.reset();
  localStorage.clear();
  resetDraftWorkspaceTargets();
  patchDraft({ psbTarget: null });
});

describe('usePsbDraftTarget lazy session creation', () => {
  it('creates the PSB session once, writes the id back to the draft, and reuses it on retry', async () => {
    patchDraft({ psbTarget: target });
    const bridge = makeBridge();
    const { hook } = renderPsb({ bridge });

    let first: Awaited<ReturnType<typeof hook.result.current.ensureSessionForSend>> = null;
    await act(async () => {
      first = await hook.result.current.ensureSessionForSend('claude-code', '首条消息', {
        providerId: 'xd',
        model: 'claude-opus-4-6',
      });
    });
    expect(first).toMatchObject({ ok: true, session: { sessionId: 'psb-session-1' } });
    expect(bridge.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        agentKind: 'claude-code',
        title: '首条消息',
        providerId: 'xd',
        model: 'claude-opus-4-6',
      }),
    );
    expect(getDraft().psbTarget?.sessionId).toBe('psb-session-1');

    await act(async () => {
      const second = await hook.result.current.ensureSessionForSend('claude-code');
      expect(second).toMatchObject({ ok: true, session: { sessionId: 'psb-session-1' } });
    });
    expect(bridge.createSession).toHaveBeenCalledTimes(1);
  });

  it('reports a failure without creating a local session or mutating the target', async () => {
    patchDraft({ psbTarget: target });
    const bridge = makeBridge({
      createSession: vi.fn(async () => {
        throw new Error('PSB unavailable');
      }),
    });
    const { hook, applyTarget } = renderPsb({ bridge });

    let result: Awaited<ReturnType<typeof hook.result.current.ensureSessionForSend>> = null;
    await act(async () => {
      result = await hook.result.current.ensureSessionForSend('codex');
    });
    expect(result).toMatchObject({ ok: false, reason: 'failed' });
    expect(getDraft().psbTarget?.sessionId ?? null).toBeNull();
    expect(applyTarget).not.toHaveBeenCalled();
  });

  it('returns null when the draft has no PSB target (nothing to lazily create)', async () => {
    const { hook } = renderPsb({ bridge: makeBridge() });
    await act(async () => {
      expect(await hook.result.current.ensureSessionForSend('pi')).toBeNull();
    });
  });
});

describe('usePsbDraftTarget occupancy release', () => {
  it('releases the abandoned workspace on unmount when no local session took it over', async () => {
    patchDraft({ psbTarget: { ...target, sessionId: 'psb-session-1' } });
    const bridge = makeBridge();
    const { hook } = renderPsb({ bridge });
    act(() => {
      hook.unmount();
    });
    await waitFor(() => {
      expect(bridge.stopSession).toHaveBeenCalledWith({ sessionId: 'psb-session-1' });
      expect(bridge.releaseWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-1' });
    });
    expect(getDraft().psbTarget).toBeNull();
  });

  it('keeps the workspace after commit: the local session owns the occupancy', async () => {
    patchDraft({ psbTarget: target });
    const bridge = makeBridge();
    const { hook } = renderPsb({ bridge });
    act(() => {
      hook.result.current.commit();
    });
    expect(hook.result.current.isCommitted()).toBe(true);
    act(() => {
      hook.unmount();
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bridge.releaseWorkspace).not.toHaveBeenCalled();
  });

  it('releases the previous workspace when the draft switches to another target', async () => {
    patchDraft({ psbTarget: target });
    const bridge = makeBridge();
    const { hook, applyTarget, rerender } = renderPsb({
      bridge,
      onApply: (next) => patchDraft({ psbTarget: next }),
    });
    act(() => {
      hook.result.current.selectWorkspace({
        workspaceId: 'ws-2',
        clientId: 'client-1',
        clientName: '设计机',
        workspaceTitle: 'SAGA2-2',
        directoryName: 'saga2_design_2',
      });
    });
    expect(applyTarget).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws-2' }));
    rerender();
    await waitFor(() => {
      expect(bridge.releaseWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-1' });
    });
  });

  it('returns a freshly occupied workspace when an in-flight send rejects the switch', () => {
    patchDraft({ psbTarget: target });
    const bridge = makeBridge();
    const { hook, applyTarget, toastWarning } = renderPsb({ bridge, busy: true });
    let accepted = false;
    act(() => {
      accepted = hook.result.current.selectWorkspace({
        workspaceId: 'ws-new',
        clientId: 'client-1',
        clientName: '设计机',
        workspaceTitle: '新工作区',
        directoryName: 'new',
      });
    });
    expect(accepted).toBe(false);
    expect(bridge.releaseWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-new' });
    expect(applyTarget).not.toHaveBeenCalled();
    expect(toastWarning).toHaveBeenCalledWith('remoteWorkspace.draft.actionBusy');
  });
});

describe('usePsbDraftTarget one-shot handover intent', () => {
  it('applies a workspace handover on mount, keeps the lazily created session id, and consumes the intent', () => {
    patchDraft({ psbTarget: { ...target, sessionId: 'psb-session-1' } });
    const bridge = makeBridge();
    const intent = handoverIntent('ws-1');
    const { applyTarget, navigate } = renderPsb({
      bridge,
      intent,
      locationState: routeStateFor(intent),
    });
    expect(applyTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        sessionId: 'psb-session-1',
      }),
    );
    expect(navigate).toHaveBeenCalledWith(
      '/cc-agent/new',
      expect.objectContaining({
        replace: true,
        state: expect.not.objectContaining({ newMakerIntent: expect.anything() }),
      }),
    );
  });

  it('applies and consumes a handover that arrives by same-path navigation, without remounting', () => {
    patchDraft({ psbTarget: { ...target, sessionId: 'psb-session-1' } });
    const bridge = makeBridge();
    const { applyTarget, navigate, rerender } = renderPsb({ bridge });
    expect(applyTarget).not.toHaveBeenCalled();

    const intent = handoverIntent('ws-2');
    act(() => {
      rerender({
        intent,
        locationState: routeStateFor(intent),
        locationKey: 'loc-2',
      });
    });

    expect(applyTarget).toHaveBeenCalledTimes(1);
    expect(applyTarget).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws-2' }));
    expect(navigate).toHaveBeenCalledWith(
      '/cc-agent/new',
      expect.objectContaining({
        replace: true,
        state: expect.not.objectContaining({ newMakerIntent: expect.anything() }),
      }),
    );
  });

  it('re-applies a repeated delivery at most once per owner + request id', () => {
    const bridge = makeBridge();
    const { applyTarget, rerender } = renderPsb({ bridge });
    const first = handoverIntent('ws-2');
    act(() => {
      rerender({ intent: first, locationState: routeStateFor(first), locationKey: 'loc-2' });
    });
    expect(applyTarget).toHaveBeenCalledTimes(1);
    const repeat = { ...handoverIntent('ws-2') };
    act(() => {
      rerender({ intent: repeat, locationState: routeStateFor(repeat), locationKey: 'loc-2' });
    });
    expect(applyTarget).toHaveBeenCalledTimes(1);
  });

  it('releases the previous occupancy when a same-path handover replaces the target', async () => {
    patchDraft({ psbTarget: { ...target, sessionId: 'psb-session-1' } });
    const bridge = makeBridge();
    const { rerender } = renderPsb({
      bridge,
      onApply: (next) => patchDraft({ psbTarget: next }),
    });
    const intent = handoverIntent('ws-3', { workspaceTitle: 'SAGA3' });
    act(() => {
      rerender({ intent, locationState: routeStateFor(intent), locationKey: 'loc-3' });
    });
    expect(getDraft().psbTarget?.workspaceId).toBe('ws-3');
    act(() => {
      rerender();
    });
    await waitFor(() => {
      expect(bridge.releaseWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-1' });
    });
  });
});
