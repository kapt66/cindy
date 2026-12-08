export type RemoteProjectBackend = 'psb' | 'mcpr';
export const DEFAULT_REMOTE_PROJECT_BACKEND: RemoteProjectBackend = 'psb';
export const REMOTE_PROJECT_BACKEND_ENV = 'CINDY_MEKA_REMOTE_PROJECT_BACKEND';
export const PSB_WORKSPACE_HOST_PREFIX = 'psb-workspace:';

export function parsePsbWorkspaceHostId(value: string | null | undefined): string | null {
  if (!value?.startsWith(PSB_WORKSPACE_HOST_PREFIX)) return null;
  const id = value.slice(PSB_WORKSPACE_HOST_PREFIX.length);
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(id) ? id : null;
}

export function buildPsbWorkspaceHostId(workspaceId: string): string {
  return `${PSB_WORKSPACE_HOST_PREFIX}${workspaceId}`;
}
