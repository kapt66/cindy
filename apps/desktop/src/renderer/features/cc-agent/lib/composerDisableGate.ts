export interface ComposerGateInput {
  readOnly: boolean;
  remoteHandoffPreparing: boolean;
  sessionSource: string | null;
  psbInputBlocked: boolean;
}

export function composerIsDisabled(input: ComposerGateInput): boolean {
  return (
    input.readOnly
    || input.remoteHandoffPreparing
    || input.sessionSource === 'review'
    || input.psbInputBlocked
  );
}

export function composerSettingsAreLocked(
  input: ComposerGateInput & { queueEditing: boolean },
): boolean {
  return (
    input.readOnly
    || input.sessionSource === 'review'
    || input.queueEditing
    || input.psbInputBlocked
  );
}
