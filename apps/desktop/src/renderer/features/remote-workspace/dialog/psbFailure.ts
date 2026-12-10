import { extractIpcError } from '@/utils/ipcError';

import {
  psbFailureMessageKeyForIpcCode,
  psbRemoteFailureFromIpcError,
  type PsbRemoteFailure,
} from '../../../../shared/psb-remote-workspace';

export const PSB_FAILURE_UNKNOWN_KEY = 'remoteWorkspace.error.unknown';

export interface PsbFailureInfo {
  readonly code: string | null;
  readonly messageKey: string;
  readonly message: string | null;
  readonly personName: string | null;
}

const OCCUPIED_CODE = 'PSB_WORKSPACE_OCCUPIED_BY_OTHER';

function isPsbRemoteFailureShape(value: unknown): value is PsbRemoteFailure {
  if (!value || typeof value !== 'object' || value instanceof Error) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.code === 'string' &&
    record.code.length > 0 &&
    typeof record.messageKey === 'string' &&
    record.messageKey.length > 0
  );
}

function readPersonName(code: string | null, message: string | null): string | null {
  if (code !== OCCUPIED_CODE) return null;
  const name = message?.trim() ?? '';
  return name.length > 0 ? name : null;
}

export function readPsbFailure(error: unknown): PsbFailureInfo {
  if (isPsbRemoteFailureShape(error)) {
    const message = typeof error.message === 'string' ? error.message : null;
    return {
      code: error.code,
      messageKey: error.messageKey,
      message,
      personName: readPersonName(error.code, message),
    };
  }

  const psb = psbRemoteFailureFromIpcError(error);
  if (psb) {
    return {
      code: psb.code,
      messageKey: psb.messageKey,
      message: psb.message,
      personName: readPersonName(psb.code, psb.message),
    };
  }

  const ipc = extractIpcError(error);
  if (ipc) {
    return {
      code: ipc.code,
      messageKey: psbFailureMessageKeyForIpcCode(ipc.code) ?? PSB_FAILURE_UNKNOWN_KEY,
      message: ipc.message || null,
      personName: readPersonName(ipc.code, ipc.message || null),
    };
  }

  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string' && error
        ? error
        : null;
  return {
    code: null,
    messageKey: PSB_FAILURE_UNKNOWN_KEY,
    message: message && message.trim() ? message : null,
    personName: null,
  };
}

export function psbFailureDiagnosticText(failure: PsbFailureInfo): string | null {
  if (!failure.message) return null;
  if (failure.personName || failure.messageKey === 'remoteWorkspace.error.occupiedByOther') {
    return null;
  }
  return failure.message;
}

export function psbFailureWithPersonName(
  failure: PsbFailureInfo,
  personName: string | null,
): PsbFailureInfo {
  const name = personName?.trim() ?? '';
  if (!name || name === failure.personName) return failure;
  return { ...failure, personName: name };
}

export function psbOccupyTimeoutFailure(): PsbFailureInfo {
  return {
    code: null,
    messageKey: 'remoteWorkspace.error.unreachable',
    message: null,
    personName: null,
  };
}
