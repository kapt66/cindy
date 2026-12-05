// Shared decoding keeps Electron and renderer adapters on the same error contract.
export * from '../../shared/ipcError';
import { extractIpcError } from '../../shared/ipcError';

/** Keep the existing IPC error code and localize the transport-specific reason. */
export function mekaHarnessSwitchErrorI18nKey(error: unknown): string | null {
  const ipc = extractIpcError(error);
  if (ipc?.code !== 'UNSUPPORTED_CAPABILITY') return null;
  if (ipc.message === 'MEKA_PSB_HARNESS_SWITCH_UNSUPPORTED') return 'ipcError.MEKA_PSB_HARNESS_SWITCH_UNSUPPORTED';
  if (ipc.message === 'MEKA_MCPR_HARNESS_SWITCH_UNSUPPORTED') return 'ipcError.MEKA_MCPR_HARNESS_SWITCH_UNSUPPORTED';
  return null;
}
