// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  composerIsDisabled,
  composerSettingsAreLocked,
  type ComposerGateInput,
} from '../lib/composerDisableGate';

const base: ComposerGateInput = {
  readOnly: false,
  remoteHandoffPreparing: false,
  sessionSource: null,
  psbInputBlocked: false,
};

describe('composer disable gate', () => {
  it('keeps the composer enabled only when no external condition holds', () => {
    expect(composerIsDisabled(base)).toBe(false);
    expect(composerSettingsAreLocked({ ...base, queueEditing: false })).toBe(false);
  });

  it('disables the composer for the whole remote handoff', () => {
    expect(composerIsDisabled({ ...base, remoteHandoffPreparing: true })).toBe(true);
  });

  it('disables the composer while a PSB workspace blocks input', () => {
    expect(composerIsDisabled({ ...base, psbInputBlocked: true })).toBe(true);
    expect(composerSettingsAreLocked({ ...base, psbInputBlocked: true, queueEditing: false })).toBe(true);
  });

  it('keeps readOnly and review sessions locked without breaking the matrix', () => {
    expect(composerIsDisabled({ ...base, readOnly: true })).toBe(true);
    expect(composerIsDisabled({ ...base, sessionSource: 'review' })).toBe(true);
    expect(composerSettingsAreLocked({ ...base, queueEditing: true })).toBe(true);
    expect(composerIsDisabled({ ...base, queueEditing: true } as ComposerGateInput)).toBe(false);
  });
});
