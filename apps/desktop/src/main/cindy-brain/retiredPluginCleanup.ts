import { findFeatureRetirement } from '../../shared/featureRetirements.js';
import { ghostInstallApprovalToken, type InstalledGhost } from '../../shared/ghost.js';
import { installedGhostPhysicalRelId, installedGhostStoragePart, isMekaWorkspaceGhostId, LOCAL_PLUGIN_NAMESPACE } from '../../shared/pluginIdentity.js';
import type { GhostExclusiveMutation } from './GhostManager.js';
import { ghostUninstallStorageErrorCode } from './ghostUninstallDataCore.js';

type CleanupOwner = { dataOwnerId: string | null; generation: number };
type MarketRemoval = (remove: (commit: () => void) => Promise<void>) => Promise<void>;

export function replacedRetiredPlugins(ghosts: readonly InstalledGhost[]): InstalledGhost[] {
  return ghosts.filter(ghost => {
    const retirement = findFeatureRetirement(ghost.manifest);
    const replacement = retirement?.replacement?.ghostId;
    if (!retirement?.autoUninstallWhenReplaced || !replacement || ghost.namespace === LOCAL_PLUGIN_NAMESPACE ||
        ghost.publishingSource?.kind === 'local' ||
        (ghost.installationSource?.kind === 'local' && ghost.publishingSource?.kind !== 'public-market')) return false;
    return ghosts.some(candidate => candidate.approval.state === 'approved' && !findFeatureRetirement(candidate.manifest) &&
      (candidate.manifest.id === replacement || (replacement === 'meka-workspace' && isMekaWorkspaceGhostId(candidate.manifest.id))));
  });
}

export function retiredBareStateKey(ghost: InstalledGhost, roster: readonly InstalledGhost[]): string | undefined {
  const { id } = ghost.manifest;
  if (findFeatureRetirement(ghost.manifest)?.autoUninstallWhenReplaced !== true || id === installedGhostStoragePart(ghost) ||
      roster.some(other => other.dir !== ghost.dir && (other.manifest.id === id || installedGhostStoragePart(other) === id))) return;
  return id;
}

export function createRetiredPluginCleanup<Owner extends CleanupOwner>(ports: {
  isCurrent(owner: Owner): boolean;
  list(): InstalledGhost[];
  withInstallLock(ghostId: string, run: () => Promise<void>): Promise<void>;
  acquireMutation(owner: Owner): () => void;
  runExclusive(run: (mutation: Pick<GhostExclusiveMutation, 'uninstall'>) => Promise<void>): Promise<void>;
  isManagedInstall(ghost: InstalledGhost): boolean;
  prepareMarketRemoval(ghost: InstalledGhost): MarketRemoval | null;
  withStopped(ghost: InstalledGhost, run: () => Promise<void>): Promise<void>;
  cleanupLegacyState(ghost: InstalledGhost, roster: readonly InstalledGhost[], assertCurrent: () => void): Promise<void>;
  notifyRemoved(ids: string[], owner: Owner): void;
  warn(details: { ghostId?: string; stage: string; code: string }): void;
}) {
  const running = new Map<string, Promise<void>>();

  async function cleanup(owner: Owner) {
    const assertCurrent = () => {
      if (!ports.isCurrent(owner)) throw new Error('Retired plugin cleanup account changed');
    };
    const removed: string[] = [];
    try {
      assertCurrent();
      for (const original of replacedRetiredPlugins(ports.list())) {
        if (!ports.isCurrent(owner)) break;
        const ghostId = original.manifest.id;
        const relId = installedGhostPhysicalRelId(original);
        const storagePart = installedGhostStoragePart(original);
        const approval = ghostInstallApprovalToken(original.approval);
        const findCurrent = (roster: readonly InstalledGhost[]) => replacedRetiredPlugins(roster).find(ghost =>
          ghost.manifest.id === ghostId && ghost.manifest.version === original.manifest.version &&
          ghost.dir === original.dir && installedGhostPhysicalRelId(ghost) === relId &&
          installedGhostStoragePart(ghost) === storagePart && ghostInstallApprovalToken(ghost.approval) === approval);
        let stage = 'prepare';
        let rejectionCode: string | undefined;
        try {
          await ports.withInstallLock(ghostId, async () => {
            assertCurrent();
            const target = findCurrent(ports.list());
            if (!target || !ports.isManagedInstall(target)) return;
            const release = ports.acquireMutation(owner);
            try {
              const remove = (commitMarketRemoval?: () => void) => ports.runExclusive(async mutation => {
                const checkTarget = () => {
                  assertCurrent();
                  const roster = ports.list();
                  const current = findCurrent(roster);
                  if (!current || !ports.isManagedInstall(current)) throw new Error('Retired plugin cleanup target changed');
                  return { roster, current };
                };
                const { current } = checkTarget();
                stage = 'stop';
                await ports.withStopped(current, async () => {
                  const { roster } = checkTarget();
                  stage = 'legacy-state';
                  await ports.cleanupLegacyState(current, roster, assertCurrent);
                  stage = 'uninstall';
                  checkTarget();
                  const result = await mutation.uninstall(relId, { notify: false, recordBuiltinTombstone: false,
                    cleanupPrivateState: true, assertCurrent, confirmedPackage: { approval, assertCurrent } });
                  if ('rejection' in result) {
                    rejectionCode = result.rejection.code;
                    throw new Error('Retired plugin uninstall rejected');
                  }
                  removed.push(storagePart);
                  stage = 'market-ledger';
                  assertCurrent();
                  commitMarketRemoval?.();
                });
              });
              const withLedger = ports.prepareMarketRemoval(target);
              if (withLedger) await withLedger(remove);
              else await remove();
            } finally { release(); }
          });
        } catch (error) {
          ports.warn({ ghostId, stage, code: ports.isCurrent(owner) ? rejectionCode ?? ghostUninstallStorageErrorCode(error) : 'ACCOUNT_CHANGED' });
        }
      }
    } catch (error) {
      ports.warn({ stage: 'scan', code: ports.isCurrent(owner) ? ghostUninstallStorageErrorCode(error) : 'ACCOUNT_CHANGED' });
    } finally {
      if (removed.length && ports.isCurrent(owner)) ports.notifyRemoved(removed, owner);
    }
  }

  return function cleanupReplacedRetiredPlugins(owner: Owner): Promise<void> {
    if (owner.dataOwnerId === null || !ports.isCurrent(owner)) return Promise.resolve();
    const key = JSON.stringify([owner.dataOwnerId, owner.generation]);
    const previous = running.get(key);
    if (previous) return previous;
    const work = Promise.resolve().then(() => cleanup(owner)).finally(() => { running.delete(key); });
    running.set(key, work);
    return work;
  };
}
