import type { MakerVendor } from '@/lib/ccAgent.types';

import type { PsbAgentKind, PsbRemoteWorkspace } from '../../../../shared/psb-remote-workspace';

export interface RemoteWorkspacePickerCreated {
  workspaceId: string;
  clientId: string;
  clientName: string;
  workspaceTitle: string;
  directoryName: string | null;
}

export function psbWorkspaceCreatedPayload(
  workspace: PsbRemoteWorkspace,
): RemoteWorkspacePickerCreated {
  return {
    workspaceId: workspace.id,
    clientId: workspace.clientId,
    clientName: workspace.clientName,
    workspaceTitle: workspace.title,
    directoryName: workspace.directoryName,
  };
}

export function vendorToPsbAgentKind(vendor: MakerVendor): PsbAgentKind {
  if (vendor === 'codex') return 'codex';
  if (vendor === 'pi') return 'pi';
  return 'claude-code';
}

export function createPsbClientRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `psb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
