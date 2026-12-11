import { describe, expect, it, vi } from 'vitest';
import { findFeatureRetirement } from '../../../shared/featureRetirements.js';
import { type GhostManifest, type InstalledGhost } from '../../../shared/ghost.js';
import { installedGhostPhysicalRelId, installedGhostStoragePart } from '../../../shared/pluginIdentity.js';
import type { GhostExclusiveMutation } from '../GhostManager.js';
import { createRetiredPluginCleanup, retiredBareStateKey } from '../retiredPluginCleanup.js';

const account = { dataOwnerId: 'account-a', generation: 1 };

function installed(id: string, namespace: string | null = null, overrides: Partial<InstalledGhost> = {}): InstalledGhost {
  const manifest: GhostManifest = { id, schemaVersion: 3, name: id, version: '1.0.0', minCindyVersion: '0.1.0', entry: 'main.js', kind: 'chip' };
  return { manifest, namespace, dir: '/plugins/_ns/' + (namespace ?? '_root') + '/' + id,
    approval: { state: 'approved', revision: 'revision-' + id }, enabled: true, ...overrides };
}

function fixture(initial: InstalledGhost[]) {
  let owner = account;
  let ghosts = initial;
  const steps: Array<[string, string]> = [];
  const release = vi.fn();
  const warn = vi.fn();
  const notifyRemoved = vi.fn();
  const uninstall = vi.fn<GhostExclusiveMutation['uninstall']>(async (id, options) => {
    options?.assertCurrent?.();
    const ghost = ghosts.find(ghost => installedGhostPhysicalRelId(ghost) === id)!;
    steps.push(['uninstall', id], ['private-state', installedGhostStoragePart(ghost)]);
    ghosts = ghosts.filter(row => row !== ghost);
    return { ok: true };
  });
  const stop = vi.fn(async (ghost: InstalledGhost, run: () => Promise<void>) => {
    steps.push(['stop', installedGhostStoragePart(ghost)]);
    await run();
  });
  const cleanup = createRetiredPluginCleanup({
    isCurrent: candidate => candidate.dataOwnerId === owner.dataOwnerId && candidate.generation === owner.generation,
    list: () => ghosts,
    withInstallLock: async (_id, run) => run(),
    acquireMutation: () => release,
    runExclusive: async run => run({ uninstall }),
    isManagedInstall: ghost => !ghost.dir.includes('/linked/'),
    prepareMarketRemoval: ghost => async remove => remove(() => steps.push(['market-ledger', installedGhostStoragePart(ghost)])),
    withStopped: stop,
    async cleanupLegacyState(ghost, roster, assertCurrent) {
      assertCurrent();
      const bare = retiredBareStateKey(ghost, roster);
      if (bare) steps.push(['legacy-state', bare]);
    },
    notifyRemoved,
    warn,
  });
  return { cleanup, uninstall, stop, steps, warn, release, notifyRemoved, list: () => ghosts,
    switchAccount: (next = { ...account, generation: 2 }) => { owner = next; return next; },
    setRoster: (next: InstalledGhost[]) => { ghosts = next; } };
}

describe('replaced retired plugin cleanup', () => {
  it.each([[null, 'xd'], ['xd', null]] as const)('cleans namespace %s after approving replacement in %s', async (namespace, replacementNamespace) => {
    const old = installed('meka-submit', namespace);
    const replacement = installed('meka-workspace', replacementNamespace);
    const { cleanup, uninstall, steps, list, notifyRemoved } = fixture([old, replacement]);
    await cleanup(account);
    await cleanup(account);
    const relId = installedGhostPhysicalRelId(old);
    const key = installedGhostStoragePart(old);
    expect(uninstall).toHaveBeenCalledExactlyOnceWith(relId, { notify: false, recordBuiltinTombstone: false,
      cleanupPrivateState: true, assertCurrent: expect.any(Function),
      confirmedPackage: { approval: 'approved:revision-meka-submit', assertCurrent: expect.any(Function) } });
    expect(steps).toEqual([['stop', key], ['legacy-state', 'meka-submit'], ['uninstall', relId], ['private-state', key], ['market-ledger', key]]);
    expect(list()).toEqual([replacement]);
    expect(notifyRemoved).toHaveBeenCalledExactlyOnceWith([key], account);
  });

  it('keeps the retired installation while the replacement is absent or unapproved', async () => {
    const old = installed('meka-submit');
    const { cleanup, setRoster, stop, uninstall } = fixture([old]);
    expect(findFeatureRetirement(old.manifest)).toMatchObject({ id: 'legacy-meka-submit', autoUninstallWhenReplaced: true });
    await cleanup(account);
    setRoster([old, installed('meka-workspace', 'xd', { approval: { state: 'legacy-unapproved' } })]);
    await cleanup(account);
    expect(stop).not.toHaveBeenCalled();
    expect(uninstall).not.toHaveBeenCalled();
  });

  it('preserves local debug installs, linked source directories and unrelated plugins', async () => {
    const ghosts = [installed('meka-submit', 'local'), installed('meka-submit', 'sdk', { installationSource: { kind: 'local' } }),
      installed('meka-submit', 'xd', { publishingSource: { kind: 'local', source: 'agent-forge' } }),
      installed('meka-submit', null, { dir: '/plugins/linked/meka-submit' }), installed('meka-workspace'),
      installed('meka-p4'), installed('ios-simulator'), installed('cindy-simulator')];
    const { cleanup, uninstall, stop } = fixture(ghosts);
    await cleanup(account);
    expect(findFeatureRetirement(ghosts[5].manifest)).toBeUndefined();
    expect(findFeatureRetirement(ghosts[6].manifest)?.autoUninstallWhenReplaced).toBeUndefined();
    expect(stop).not.toHaveBeenCalled();
    expect(uninstall).not.toHaveBeenCalled();
  });

  it('keeps bare legacy state while a second instance still claims it', async () => {
    const old = installed('meka-submit', 'xd');
    const debug = installed('meka-submit', 'local', { instanceKey: 'meka-submit' });
    const replacement = installed('meka-dev-meka-workspace-acde0123', 'local');
    const { cleanup, steps, list } = fixture([old, debug, replacement]);
    await cleanup(account);
    expect(steps).not.toContainEqual(['legacy-state', 'meka-submit']);
    expect(list()).toEqual([debug, replacement]);
  });

  it('coalesces concurrent calls and retries an uninstall failure without committing or notifying early', async () => {
    const { cleanup, uninstall, steps, warn, notifyRemoved } = fixture([installed('meka-submit'), installed('meka-workspace')]);
    uninstall.mockResolvedValueOnce({ rejection: { code: 'io', reason: 'File in use' } });
    const first = cleanup(account);
    expect(cleanup(account)).toBe(first);
    await first;
    expect(warn).toHaveBeenCalledExactlyOnceWith({ ghostId: 'meka-submit', stage: 'uninstall', code: 'io' });
    expect(steps.some(([step]) => step === 'market-ledger')).toBe(false);
    expect(notifyRemoved).not.toHaveBeenCalled();
    await cleanup(account);
    expect(uninstall).toHaveBeenCalledTimes(2);
    expect(notifyRemoved).toHaveBeenCalledTimes(1);
  });

  it('cancels a changed account generation before touching private state or uninstalling', async () => {
    const { cleanup, stop, switchAccount, uninstall, warn, release, notifyRemoved } = fixture([installed('meka-submit'), installed('meka-workspace')]);
    let next = account;
    stop.mockImplementationOnce(async (_ghost, run) => { next = switchAccount(); await run(); });
    await cleanup(account);
    expect(uninstall).not.toHaveBeenCalled();
    expect(notifyRemoved).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({ ghostId: 'meka-submit', stage: 'stop', code: 'ACCOUNT_CHANGED' });
    await cleanup(next);
    expect(uninstall).toHaveBeenCalledTimes(1);
    expect(notifyRemoved).toHaveBeenCalledTimes(1);
  });

  it('rechecks that the replacement is still approved after stopping the old plugin', async () => {
    const old = installed('meka-submit', 'xd');
    const replacement = installed('meka-workspace');
    const { cleanup, stop, setRoster, uninstall, steps } = fixture([old, replacement]);
    stop.mockImplementationOnce(async (_ghost, run) => { setRoster([old]); await run(); });
    await cleanup(account);
    expect(uninstall).not.toHaveBeenCalled();
    expect(steps).toEqual([]);
  });

  it('notifies once for a batch and removes the unclaimed bare key only after the last sibling is selected', async () => {
    const root = installed('meka-submit');
    const organization = installed('meka-submit', 'xd');
    const { cleanup, steps, notifyRemoved } = fixture([root, organization, installed('meka-workspace', 'xd')]);
    await cleanup(account);
    expect(steps.filter(([step]) => step === 'legacy-state')).toEqual([['legacy-state', 'meka-submit']]);
    expect(notifyRemoved).toHaveBeenCalledExactlyOnceWith([installedGhostStoragePart(root), installedGhostStoragePart(organization)], account);
  });
});
