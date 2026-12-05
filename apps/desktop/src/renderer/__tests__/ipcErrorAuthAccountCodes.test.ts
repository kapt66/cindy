import { describe, expect, it } from 'vitest';

import { extractIpcError, mekaHarnessSwitchErrorI18nKey } from '../utils/ipcError';

describe('extractIpcError · saved-account errors', () => {
  it.each(['ACCOUNT_REAUTH_REQUIRED', 'REGION_MISMATCH', 'CREDENTIAL_STORE_UNAVAILABLE'] as const)(
    'decodes %s after Electron wraps the main-process error',
    (code) => {
      expect(
        extractIpcError(
          new Error(`Error invoking remote method 'auth:accounts:switch': Error: [${code}] failed`),
        ),
      ).toEqual({ code, message: 'failed' });
    },
  );
});

// R3-final P2-3 / unit: switch toasts resolve structured tunnel refusal reasons
// after Electron wraps them. Arbitrary details and SSH retain their old mapping.
it.each([
  ['UNSUPPORTED_CAPABILITY', 'MEKA_PSB_HARNESS_SWITCH_UNSUPPORTED', true],
  ['UNSUPPORTED_CAPABILITY', 'MEKA_MCPR_HARNESS_SWITCH_UNSUPPORTED', true],
  ['UNSUPPORTED_CAPABILITY', 'diagnostic-only backend text', false],
  ['SSH_HARNESS_SWITCH_UNSUPPORTED', 'agent switch is not supported for remote sessions', false],
])('allows the appropriate transport detail from %s · %s', (code, message, show) => {
  expect(mekaHarnessSwitchErrorI18nKey(new Error(`Error invoking remote method 'maker:x': Error: [${code}] ${message}`)))
    .toBe(show ? `ipcError.${message}` : null);
});
