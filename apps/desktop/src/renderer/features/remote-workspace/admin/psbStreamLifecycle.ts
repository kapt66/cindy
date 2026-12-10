export interface PsbManualStartState {
  readonly bridgeReady: boolean;
  readonly playerAvailable: boolean;
  readonly capable: boolean;
  readonly starting: boolean;
}

export function canManuallyStartPsbStream(state: PsbManualStartState): boolean {
  return state.bridgeReady && state.playerAvailable && state.capable && !state.starting;
}

export interface PsbStreamLeaveState {
  readonly visible: boolean;
  readonly connected: boolean;
  readonly stopping: boolean;
}

export function shouldReleasePsbStreamOnLeave(state: PsbStreamLeaveState): boolean {
  return !state.visible && state.connected && !state.stopping;
}
