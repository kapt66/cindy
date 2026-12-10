import type { InstalledGhost } from '../../shared/ghost';

export function createPendingInstallAttribution(
  channel: 'meka' | null,
  dataOwnerId: string | null,
  markLocalInstall: (ghostId: string, ownerId: string) => Promise<unknown>,
): ((ghost: InstalledGhost) => Promise<void>) | undefined {
  if (channel !== 'meka' || !dataOwnerId) return undefined;
  return async (ghost) => {
    await markLocalInstall(ghost.manifest.id, dataOwnerId);
  };
}
