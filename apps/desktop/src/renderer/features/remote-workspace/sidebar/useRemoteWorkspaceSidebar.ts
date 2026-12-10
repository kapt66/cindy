import { useSyncExternalStore } from 'react';

import type { PsbRemoteWorkspace } from '../../../../shared/psb-remote-workspace';
import {
  getRemoteWorkspaceSnapshot,
  resolveRemoteWorkspaceForSession,
  subscribeRemoteWorkspaceList,
  type RemoteWorkspaceSidebarSessionLike,
  type RemoteWorkspaceSidebarSnapshot,
} from './remoteWorkspaceStatusStore';

export function useRemoteWorkspaceListSnapshot(): RemoteWorkspaceSidebarSnapshot {
  return useSyncExternalStore(
    subscribeRemoteWorkspaceList,
    getRemoteWorkspaceSnapshot,
    getRemoteWorkspaceSnapshot,
  );
}

export function useRemoteWorkspaceForSession(
  session: RemoteWorkspaceSidebarSessionLike | null | undefined,
): PsbRemoteWorkspace | null {
  return useSyncExternalStore(
    subscribeRemoteWorkspaceList,
    () => resolveRemoteWorkspaceForSession(session),
    () => resolveRemoteWorkspaceForSession(session),
  );
}
