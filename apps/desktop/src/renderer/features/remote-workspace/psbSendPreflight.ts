import {
  psbWorkspaceWritable,
  type PsbRemoteWorkspace,
  type PsbSessionStatusResult,
} from '../../../shared/psb-remote-workspace';

import type { PsbRemoteBridge } from './bridge';
import { psbWorkspaceRowDisplayName } from './dialog/psbWorkspaceDisplay';
import { requestPsbOccupyConfirmationForWorkspace } from './occupyRequired';
import { remoteWorkspacePsbSessionId } from './sidebar/isRemoteWorkspaceSession';

export type PsbSendPreflightBridge = Pick<PsbRemoteBridge, 'sessionStatus'>;

export const PSB_SEND_PREFLIGHT_READ_TIMEOUT_MS = 3_000;

export type PsbSendPreflightBlocked =
  | {
      readonly cause: 'workspace';
      readonly messageKey: string;
      readonly personName: string;
    }
  | {
      readonly cause: 'occupy-failed';
      readonly error: unknown;
    };

export type PsbSendPreflightOutcome =
  | {
      readonly kind: 'proceed';
      readonly occupiedByPreflight: boolean;
    }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'blocked'; readonly blocked: PsbSendPreflightBlocked };

export interface PsbSendPreflightInput {
  readonly remoteHostId: string | null | undefined;
  readonly bridge: PsbSendPreflightBridge | null | undefined;
}

export function startPsbSendPreflight(
  input: PsbSendPreflightInput,
): Promise<PsbSendPreflightOutcome> | null {
  const psbSessionId = remoteWorkspacePsbSessionId(input.remoteHostId);
  if (!psbSessionId) return null;
  const bridge = input.bridge;
  if (!bridge) return null;
  return runPsbSendPreflight({ psbSessionId, bridge });
}

async function runPsbSendPreflight(input: {
  psbSessionId: string;
  bridge: PsbSendPreflightBridge;
}): Promise<PsbSendPreflightOutcome> {
  let workspace: PsbRemoteWorkspace;
  try {
    const status = await readSessionStatusWithBudget(input.bridge, input.psbSessionId);
    if (status === 'timeout') return { kind: 'proceed', occupiedByPreflight: false };
    workspace = status.workspace;
  } catch {
    return { kind: 'proceed', occupiedByPreflight: false };
  }
  if (!workspace) return { kind: 'proceed', occupiedByPreflight: false };

  const writable = psbWorkspaceWritable(workspace, { requireAgentRuntime: false });
  if (!writable.ok) {
    return {
      kind: 'blocked',
      blocked: {
        cause: 'workspace',
        messageKey: writable.messageKey ?? 'remoteWorkspace.error.unknown',
        personName: writable.personName,
      },
    };
  }
  if (workspace.occupancy.byMe) return { kind: 'proceed', occupiedByPreflight: false };

  const attempted = await requestPsbOccupyConfirmationForWorkspace({
    workspaceId: workspace.id,
    workspaceName: psbWorkspaceRowDisplayName(workspace),
  });
  if (!attempted) return { kind: 'proceed', occupiedByPreflight: false };
  if (attempted.status === 'occupied') return { kind: 'proceed', occupiedByPreflight: true };
  if (attempted.status === 'declined') return { kind: 'cancelled' };
  return { kind: 'blocked', blocked: { cause: 'occupy-failed', error: attempted.error } };
}

async function readSessionStatusWithBudget(
  bridge: PsbSendPreflightBridge,
  sessionId: string,
): Promise<PsbSessionStatusResult | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      bridge.sessionStatus({ sessionId }),
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), PSB_SEND_PREFLIGHT_READ_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
