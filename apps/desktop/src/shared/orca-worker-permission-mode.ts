export const ORCA_WORKER_PERMISSION_MODES = ['auto', 'bypassPermissions'] as const;

export type OrcaWorkerPermissionMode = (typeof ORCA_WORKER_PERMISSION_MODES)[number];

export const DEFAULT_ORCA_WORKER_PERMISSION_MODE: OrcaWorkerPermissionMode =
  'bypassPermissions';

export function isOrcaWorkerPermissionMode(value: unknown): value is OrcaWorkerPermissionMode {
  return ORCA_WORKER_PERMISSION_MODES.some((mode) => mode === value);
}

export function resolveOrcaWorkerPermissionMode(
  value: unknown,
): OrcaWorkerPermissionMode {
  return isOrcaWorkerPermissionMode(value) ? value : DEFAULT_ORCA_WORKER_PERMISSION_MODE;
}

export const REMOTE_WORKER_PERMISSION_UPGRADE_REASON =
  'remote-worker-requires-full-access' as const;

export interface OrcaWorkerPermissionForTarget {
  permissionMode: OrcaWorkerPermissionMode;
  permissionModeUpgraded: boolean;
  permissionModeReason?: typeof REMOTE_WORKER_PERMISSION_UPGRADE_REASON;
}

export function resolveOrcaWorkerPermissionForTarget(params: {
  requested: unknown;
  remote: boolean;
}): OrcaWorkerPermissionForTarget {
  const permissionMode = resolveOrcaWorkerPermissionMode(params.requested);
  if (!params.remote || permissionMode !== 'auto') {
    return { permissionMode, permissionModeUpgraded: false };
  }
  return {
    permissionMode: 'bypassPermissions',
    permissionModeUpgraded: true,
    permissionModeReason: REMOTE_WORKER_PERMISSION_UPGRADE_REASON,
  };
}

export function isFullAccessLeadPermissionMode(
  leadPermissionMode: unknown,
): boolean {
  return leadPermissionMode === 'bypassPermissions';
}

export function resolveDefaultOrcaWorkerPermissionMode(
  savedMode: unknown,
  leadPermissionMode?: unknown,
): OrcaWorkerPermissionMode {
  if (isFullAccessLeadPermissionMode(leadPermissionMode)) {
    return 'bypassPermissions';
  }
  return resolveOrcaWorkerPermissionMode(savedMode);
}
