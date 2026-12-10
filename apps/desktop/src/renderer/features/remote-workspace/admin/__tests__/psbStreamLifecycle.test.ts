import { describe, expect, it } from 'vitest';

import {
  canManuallyStartPsbStream,
  shouldReleasePsbStreamOnLeave,
  type PsbManualStartState,
  type PsbStreamLeaveState,
} from '../psbStreamLifecycle';

function startState(patch: Partial<PsbManualStartState> = {}): PsbManualStartState {
  return {
    bridgeReady: true,
    playerAvailable: true,
    capable: true,
    starting: false,
    ...patch,
  };
}

function leaveState(patch: Partial<PsbStreamLeaveState> = {}): PsbStreamLeaveState {
  return { visible: true, connected: false, stopping: false, ...patch };
}

describe('canManuallyStartPsbStream', () => {
  it('allows a manual start when the bridge, player and stream capability are ready', () => {
    expect(canManuallyStartPsbStream(startState())).toBe(true);
  });

  it('blocks a manual start while starting, without a bridge, without a player, or when incapable', () => {
    expect(canManuallyStartPsbStream(startState({ starting: true }))).toBe(false);
    expect(canManuallyStartPsbStream(startState({ bridgeReady: false }))).toBe(false);
    expect(canManuallyStartPsbStream(startState({ playerAvailable: false }))).toBe(false);
    expect(canManuallyStartPsbStream(startState({ capable: false }))).toBe(false);
  });
});

describe('shouldReleasePsbStreamOnLeave', () => {
  it('releases the viewing slot only when the page becomes invisible while connected', () => {
    expect(shouldReleasePsbStreamOnLeave(leaveState({ visible: false, connected: true }))).toBe(true);
    expect(shouldReleasePsbStreamOnLeave(leaveState({ visible: false, connected: false }))).toBe(
      false,
    );
    expect(shouldReleasePsbStreamOnLeave(leaveState({ visible: true, connected: true }))).toBe(false);
    expect(
      shouldReleasePsbStreamOnLeave(leaveState({ visible: false, connected: true, stopping: true })),
    ).toBe(false);
  });
});
