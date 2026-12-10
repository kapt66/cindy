import type { TFunction } from 'i18next';

import { extractIpcError } from '@/utils/ipcError';

import { tryGetPsbRemoteBridge } from './bridge';
import { psbFailureText } from './psbFailureText';

export const PSB_OCCUPY_REQUIRED_IPC_CODE = 'PSB_WORKSPACE_NOT_OCCUPIED';

export const PSB_OCCUPY_CONFIRM_KEYS = {
  title: 'remoteWorkspace.dialog.confirmOccupy.title',
  body: 'remoteWorkspace.dialog.confirmOccupy.body',
  confirm: 'remoteWorkspace.dialog.confirmOccupy.confirm',
  cancel: 'remoteWorkspace.dialog.confirmOccupy.cancel',
} as const;

export function isPsbOccupyRequiredFailure(error: unknown): boolean {
  const ipc = extractIpcError(error);
  if (ipc) return ipc.code === PSB_OCCUPY_REQUIRED_IPC_CODE;
  const text =
    error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return text.includes(`[${PSB_OCCUPY_REQUIRED_IPC_CODE}]`);
}

export interface PsbOccupyWorkspacePort {
  occupyWorkspace(input: { workspaceId: string }): Promise<unknown>;
}

export type PsbOccupyConfirmationOutcome = 'occupied' | 'declined' | 'failed';

export type PsbOccupyAttemptResult =
  | { readonly status: 'occupied' }
  | { readonly status: 'declined' }
  | { readonly status: 'failed'; readonly error: unknown };

export interface PsbOccupyConfirmParams {
  readonly t: TFunction;
  readonly confirm: (options: {
    title: string;
    description?: string;
    confirmText?: string;
    cancelText?: string;
  }) => Promise<boolean>;
  readonly workspaceName: string;
  readonly workspaceId: string;
  readonly bridge?: PsbOccupyWorkspacePort | null;
}

export function psbOccupyConfirmCopy(
  t: TFunction,
  workspaceName: string,
): { title: string; description: string; confirmText: string; cancelText: string } {
  const name = workspaceName.trim();
  return {
    title: name
      ? t(PSB_OCCUPY_CONFIRM_KEYS.title, { name })
      : t('remoteWorkspace.admin.actionOccupy'),
    description: t(PSB_OCCUPY_CONFIRM_KEYS.body),
    confirmText: t(PSB_OCCUPY_CONFIRM_KEYS.confirm),
    cancelText: t(PSB_OCCUPY_CONFIRM_KEYS.cancel),
  };
}

export async function confirmAndOccupyPsbWorkspaceDetailed(
  params: PsbOccupyConfirmParams,
): Promise<PsbOccupyAttemptResult> {
  const workspaceId = params.workspaceId.trim();
  const bridge = params.bridge ?? tryGetPsbRemoteBridge();
  if (!workspaceId || !bridge) return { status: 'failed', error: null };

  const approved = await params.confirm(psbOccupyConfirmCopy(params.t, params.workspaceName));
  if (!approved) return { status: 'declined' };

  try {
    await bridge.occupyWorkspace({ workspaceId });
  } catch (error) {
    return { status: 'failed', error };
  }
  return { status: 'occupied' };
}

export async function confirmAndOccupyPsbWorkspace(
  params: PsbOccupyConfirmParams,
): Promise<PsbOccupyConfirmationOutcome> {
  const result = await confirmAndOccupyPsbWorkspaceDetailed(params);
  if (result.status === 'failed') return 'failed';
  return result.status;
}

export type PsbOccupyConfirmationResolver = (sessionId: string) => Promise<boolean>;

export type PsbOccupyWorkspaceConfirmationResolver = (input: {
  workspaceId: string;
  workspaceName: string;
}) => Promise<PsbOccupyAttemptResult>;

let confirmationResolver: PsbOccupyConfirmationResolver | null = null;
let workspaceConfirmationResolver: PsbOccupyWorkspaceConfirmationResolver | null = null;

export function registerPsbOccupyConfirmationResolver(
  resolver: PsbOccupyConfirmationResolver,
): () => void {
  confirmationResolver = resolver;
  return () => {
    if (confirmationResolver === resolver) confirmationResolver = null;
  };
}

export function registerPsbOccupyWorkspaceConfirmationResolver(
  resolver: PsbOccupyWorkspaceConfirmationResolver,
): () => void {
  workspaceConfirmationResolver = resolver;
  return () => {
    if (workspaceConfirmationResolver === resolver) workspaceConfirmationResolver = null;
  };
}

export async function requestPsbOccupyConfirmationForSession(
  sessionId: string,
): Promise<boolean> {
  const resolver = confirmationResolver;
  if (!resolver) return false;
  try {
    return await resolver(sessionId);
  } catch {
    return false;
  }
}

export async function requestPsbOccupyConfirmationForWorkspace(input: {
  workspaceId: string;
  workspaceName: string;
}): Promise<PsbOccupyAttemptResult | null> {
  const resolver = workspaceConfirmationResolver;
  if (!resolver) return null;
  try {
    return await resolver(input);
  } catch (error) {
    return { status: 'failed', error };
  }
}

export async function resolvePsbWorkspaceForOccupyConfirmation(
  bridge: { adminContext(input: { localSessionId: string }): Promise<{ context: unknown }> } | null | undefined,
  localSessionId: string | null | undefined,
): Promise<{ workspaceId: string; workspaceName: string } | null> {
  if (!bridge || !localSessionId) return null;
  try {
    const result = await bridge.adminContext({ localSessionId });
    const context = result.context as {
      workspaceId?: unknown;
      title?: unknown;
      workspaceIdKnown?: unknown;
    } | null;
    if (!context || context.workspaceIdKnown === false) return null;
    const workspaceId = typeof context.workspaceId === 'string' ? context.workspaceId.trim() : '';
    if (!workspaceId) return null;
    return {
      workspaceId,
      workspaceName: typeof context.title === 'string' ? context.title.trim() : '',
    };
  } catch {
    return null;
  }
}

export function psbOccupyFailureText(t: TFunction, error: unknown): string {
  return psbFailureText(t, error);
}
