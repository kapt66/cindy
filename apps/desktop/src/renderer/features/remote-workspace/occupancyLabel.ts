import type { TFunction } from 'i18next';

export interface WorkspaceOccupancyLike {
  readonly occupied: boolean;
  readonly byMe: boolean;
  readonly personName: string;
}

export function formatWorkspaceOccupancy(
  occupancy: WorkspaceOccupancyLike,
  t: TFunction,
): string {
  if (!occupancy.occupied) return t('remoteWorkspace.admin.occupancyFree');
  const name = occupancy.personName.trim();
  if (!name) {
    return occupancy.byMe
      ? t('remoteWorkspace.admin.occupancyMine')
      : t('remoteWorkspace.admin.occupancyTakenByOther');
  }
  return occupancy.byMe
    ? t('remoteWorkspace.admin.occupancySelfValue', { name })
    : name;
}
