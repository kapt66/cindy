import type { NewMakerDraftPsbTarget } from '@/state/newMakerDraft';

import type { RemoteWorkspacePickerCreated } from '../dialog/psbDialogModel';

export interface PsbDraftRouteTarget {
  workspaceId: string;
  clientId: string;
  clientName: string;
  workspaceTitle: string;
  directoryName: string | null;
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function readPsbDirectoryName(value: unknown): string | null {
  const text = readText(value);
  if (!text) return null;
  if (text === '.' || text === '..') return null;
  if (text.includes('/') || text.includes('\\')) return null;
  if (text.includes('..')) return null;
  if (/[\u0000-\u001f\u007f]/.test(text)) return null;
  if (text.length > 255) return null;
  return text;
}

export function readPsbDraftRouteTarget(state: unknown): PsbDraftRouteTarget | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const raw = (state as { psbTarget?: unknown }).psbTarget;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const workspaceId = readText(record.workspaceId);
  if (!workspaceId) return null;
  const directoryName = readPsbDirectoryName(record.directoryName);
  return {
    workspaceId,
    clientId: readText(record.clientId),
    clientName: readText(record.clientName),
    workspaceTitle: readText(record.workspaceTitle),
    directoryName,
  };
}

export function consumePsbDraftRouteTarget(state: unknown): unknown {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  if (!Object.prototype.hasOwnProperty.call(state, 'psbTarget')) return state;
  const remaining = { ...(state as Record<string, unknown>) };
  delete remaining.psbTarget;
  return remaining;
}

export function buildPsbDraftTarget(
  input: PsbDraftRouteTarget | RemoteWorkspacePickerCreated,
): NewMakerDraftPsbTarget {
  return {
    workspaceId: input.workspaceId,
    clientId: input.clientId,
    clientName: input.clientName,
    workspaceTitle: input.workspaceTitle,
    directoryName: input.directoryName,
    sessionId: null,
  };
}
