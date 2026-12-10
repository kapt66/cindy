import type { TFunction } from 'i18next';

import { extractIpcError } from '../../../shared/ipcError';
import {
  psbFailureMessageKeyForIpcCode,
  psbStreamAccessFailureCopyForIpcCode,
  type PsbStreamAccessFailureState,
} from '../../../shared/psb-remote-workspace';

export interface PsbFailureLike {
  readonly code?: string | null;
  readonly messageKey?: string | null;
  readonly message?: string | null;
  readonly personName?: string | null;
}

const OCCUPIED_KEY = 'remoteWorkspace.error.occupiedByOther';
const OCCUPIED_WITHOUT_NAME_KEY = 'remoteWorkspace.error.workspaceOccupied';
const UNKNOWN_KEY = 'remoteWorkspace.error.unknown';

const IPC_INVOCATION_WRAPPER_RE =
  /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/;
const FAILURE_CODE_PREFIX_RE = /^\s*(?:\[[A-Z0-9_]+\]|[A-Z][A-Z0-9_]*:)\s*/;

export function stripPsbFailureCodePrefix(message: string): string {
  return message
    .trim()
    .replace(IPC_INVOCATION_WRAPPER_RE, '')
    .replace(FAILURE_CODE_PREFIX_RE, '')
    .trim();
}

function isFailureLike(value: unknown): value is PsbFailureLike {
  if (!value || typeof value !== 'object' || value instanceof Error) return false;
  const record = value as Record<string, unknown>;
  const hasCode = typeof record.code === 'string' && record.code.length > 0;
  const hasKey = typeof record.messageKey === 'string' && record.messageKey.length > 0;
  const hasName = typeof record.personName === 'string' && record.personName.length > 0;
  return hasCode || hasKey || hasName;
}

function readDetail(value: string | null | undefined): string | null {
  const detail = stripPsbFailureCodePrefix(value ?? '');
  return detail.length > 0 ? detail : null;
}

function textForFailure(t: TFunction, failure: PsbFailureLike): string {
  const code = failure.code?.trim() || null;
  const detail = readDetail(failure.message);
  const key =
    (code ? psbFailureMessageKeyForIpcCode(code) : null) ??
    (failure.messageKey?.trim() || null);

  if (key === OCCUPIED_KEY) {
    const name = failure.personName?.trim() || detail;
    return name ? t(OCCUPIED_KEY, { name }) : t(OCCUPIED_WITHOUT_NAME_KEY);
  }
  if (key && key !== UNKNOWN_KEY) return t(key);

  if (code) {
    const localized = t(`ipcError.${code}`, { defaultValue: '' });
    if (localized) return localized;
    if (detail) return detail;
    return t(UNKNOWN_KEY);
  }
  return t(key ?? UNKNOWN_KEY);
}

function textForUnknownInput(t: TFunction, error: unknown): string {
  const ipc = extractIpcError(error);
  if (ipc) return textForFailure(t, { code: ipc.code, message: ipc.message });
  if (isFailureLike(error)) return textForFailure(t, error);
  if (error instanceof Error) return readDetail(error.message) ?? t(UNKNOWN_KEY);
  if (typeof error === 'string') return readDetail(error) ?? t(UNKNOWN_KEY);
  return t(UNKNOWN_KEY);
}

export function psbFailureText(t: TFunction, error: unknown): string {
  return textForUnknownInput(t, error);
}

export type { PsbStreamAccessFailureState };

export interface PsbStreamAccessFailureNotice {
  readonly state: PsbStreamAccessFailureState;
  readonly text: string;
  readonly detail: string | null;
  readonly offerOpenWeb: boolean;
  readonly retryOnce: boolean;
}

export function psbStreamAccessFailureNotice(
  t: TFunction,
  error: unknown,
): PsbStreamAccessFailureNotice | null {
  const ipc = extractIpcError(error);
  if (!ipc) return null;
  const copy = psbStreamAccessFailureCopyForIpcCode(ipc.code);
  if (!copy) return null;
  const detail = ipc.message.trim();
  const text = t(copy.messageKey);
  return {
    state: copy.state,
    text,
    detail: detail.length > 0 && detail !== text ? detail : null,
    offerOpenWeb: copy.offerOpenWeb,
    retryOnce: copy.retryOnce,
  };
}
