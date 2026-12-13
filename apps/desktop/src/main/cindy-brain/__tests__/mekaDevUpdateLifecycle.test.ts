import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  declaredSessionHeaderActions,
  GHOST_SCHEME,
  ghostInstallApprovalToken,
  type GhostManifest,
  type InstalledGhost,
} from '../../../shared/ghost';
import {
  installedGhostMutationTargetToken,
  installedGhostStoragePart,
} from '../../../shared/pluginIdentity';
import { findGhostForInstanceIdIn } from '../ghostAvailability';
import { GhostInstallConsentRequiredError, obtainGhostInstallConsent } from '../ghostInstallConsent';
import { createDesktopGhostPackageInstaller } from '../ghostPackageInstall.desktop';
import { runGhostSnapshotWorkerRequest } from '../ghostSnapshotWorkerProcess';
import { ownerScopedGhostPartitionForInstalledGhost } from '../ghostWebviewPartition';
import { GhostManager, type InstallRejection } from '../GhostManager';
import { MekaDevPluginManager, mekaDevRuntimeId, packMekaDevPluginSource, type MekaDevPluginManagerDeps } from '../mekaDevPlugins';
import { PLUGIN_LIFECYCLE_INVALIDATED, PluginRetirement, type PluginRetirementDeps } from '../pluginRetirement';
import { GhostRuntime } from '../runtime/GhostRuntime';
import { createGhostPageHandler, type GhostPagePorts } from '../runtime/ghostPageHandler';
import { handleGhostKvRequest } from '../runtime/ghostKvEndpoint';
import { createGhostProductionCallbacks } from './ghostProductionCallbacksFixture';

const RUNTIME_ID = 'meka-dev-meka-submit-6953b2fd';
const INSTANCE_KEY = `_root__${RUNTIME_ID}`;
const DIR = `/brain/_ns/_root/${RUNTIME_ID}`;
const OWNER_SCOPE = 'cloud:opaque-owner-a:1';
const OWNER = { mode: 'cloud' as const, dataOwnerId: 'owner-a', generation: 1 };
const PARTITION = 'cindy-ghost-partition';

const manifest = (): GhostManifest => ({
  schemaVersion: 2,
  id: RUNTIME_ID,
  name: 'Meka 提交',
  version: '0.12.9',
  kind: 'chip',
  entry: 'main.js',
  slots: ['tool'],
  tools: [{ name: 'submit_start', description: '开始提交' }],
});

function devGhost(revision: string, version = '0.12.9'): InstalledGhost {
  return {
    manifest: { ...manifest(), version },
    dir: DIR,
    instanceKey: INSTANCE_KEY,
    namespace: null,
    enabled: true,
    approval: { state: 'approved', revision },
  };
}

const loadDevelopmentCallbacks = createGhostProductionCallbacks<{
  updateDevelopmentPackage: MekaDevPluginManagerDeps['updatePackage'];
  wake: NonNullable<GhostPagePorts['ghostWakeHandler']>;
}>({
  functions: ['throwInstallError'],
  variables: ['updateDevelopmentPackage'],
  callbacks: { wake: ['setGhostWakeHandler'] },
});

function createRuntimeHarness(current: () => InstalledGhost | null, order: string[]) {
  const created: InstalledGhost[] = [];
  const destroyed: InstalledGhost[] = [];
  const revoke = vi.fn<PluginRetirementDeps['revoke']>(async (id) => {
    order.push('retirement.revoke');
    runtime.stop(id);
  });
  const pluginRetirement = new PluginRetirement({
    identity: (id) => {
      const ghost = current();
      return ghost?.approval.state === 'approved' && id === installedGhostStoragePart(ghost)
        ? { owner: OWNER_SCOPE, revision: ghost.approval.revision }
        : null;
    },
    invalidate() {},
    revoke,
  });
  const runtime = new GhostRuntime({
    startBlockedReason: (id) => pluginRetirement.admit(id),
    isInstallCurrent: (ghost) => {
      const installed = current();
      return installed?.dir === ghost.dir && ghostInstallApprovalToken(installed.approval) === ghostInstallApprovalToken(ghost.approval);
    },
    adapter: {
      create: (ghost) => {
        created.push(ghost);
        return {
          load: async () => {},
          destroy: () => {
            destroyed.push(ghost);
          },
          crashForTest: () => undefined,
          onGone: () => undefined,
        };
      },
    },
  });
  return { runtime, created, destroyed, pluginRetirement, revoke };
}

function lifecycleHarness(order: string[]) {
  const releaseBrowserUpdate = vi.fn(() => {
    order.push('browser.release');
  });
  const prepareUpdate = vi.fn(async () => {
    order.push('browser.prepareUpdate');
    return releaseBrowserUpdate;
  });
  const stopPluginAppInstance = vi.fn(async () => {
    order.push('stopPluginAppInstance');
  });
  const stopAndWait = vi.fn(async () => {
    order.push('node.stopAndWait');
  });
  const clearAgent = vi.fn(() => {
    order.push('agent.clearGhost');
  });
  const clearErrand = vi.fn(() => {
    order.push('errand.clearGhost');
  });
  return {
    deps: {
      stopPluginAppInstance,
      getGhostNodeRuntimeBroker: () => ({ stopAndWait }),
      getGhostAgentSlot: () => ({ clearGhost: clearAgent }),
      getGhostErrandSlot: () => ({ clearGhost: clearErrand }),
      getGhostBrowserExtensionSlot: () => ({ prepareUpdate }),
    },
    prepareUpdate,
    releaseBrowserUpdate,
    stopPluginAppInstance,
    stopAndWait,
    clearAgent,
    clearErrand,
  };
}

const lifecycleOrder = [
  'browser.prepareUpdate',
  'retirement.revoke',
  'stopPluginAppInstance',
  'node.stopAndWait',
  'agent.clearGhost',
  'errand.clearGhost',
  'manager.update',
  'browser.release',
] as const;

function createDevUpdateHarness(oldGhost: InstalledGhost) {
  let installed = oldGhost;
  const order: string[] = [];
  const harness = createRuntimeHarness(() => installed, order);
  const lifecycle = lifecycleHarness(order);
  const spawnIfResident = vi.fn((ghost: InstalledGhost) => harness.runtime.spawn(ghost));
  const notifyHostRosterChanged = vi.fn();
  const manager = { list: () => [installed], update: vi.fn<GhostManager['update']>() };
  const log = { warn: vi.fn(), error: vi.fn() };
  const { updateDevelopmentPackage, wake } = loadDevelopmentCallbacks({
    manager,
    runtime: harness.runtime,
    pluginRetirement: harness.pluginRetirement,
    getActiveAppSession: () => OWNER,
    inspectDevelopmentPackage: vi.fn(async () => ({ manifest: oldGhost.manifest, packageSha256: 'b'.repeat(64) })),
    resolveDevelopmentPackageConsent: vi.fn(async () => ({ mode: 'unprompted' })),
    spawnIfResident,
    notifyHostRosterChanged,
    findGhostForInstanceId: (id: string) => id === installedGhostStoragePart(installed) ? installed : undefined,
    log,
    ...lifecycle.deps,
    throwIpcError: (code: string, message: string): never => { throw new Error(`${code}: ${message}`); },
  });
  const unavailable = async () => new Response(null, { status: 404 });
  return {
    ...harness, order, lifecycle, manager, spawnIfResident, notifyHostRosterChanged, log,
    setInstalledGhost: (ghost: InstalledGhost) => { installed = ghost; },
    update: () => updateDevelopmentPackage('/tmp/dev.cindy', RUNTIME_ID, { mode: 'automatic' }, { acquire: () => () => undefined }),
    wake: () => createGhostPageHandler({
      ghost: installed, isCurrent: () => true, log, ghostWakeHandler: wake, ghostKvStore: null,
      ghostAppContextProvider: null, ghostModelPickerProvider: null, ghostAgentModelsProvider: null,
      ghostModelPreferencesProvider: null, ghostMediaModelsProvider: null, ghostModelsHandler: null, ghostSecretsHandler: null,
      ghostOauthHandler: null, ghostConnectionsHandler: null, serveGhostMedia: unavailable, serveGhostLibraryFile: unavailable,
      serveGhostGallery: unavailable,
    })(new Request(`${GHOST_SCHEME}://${RUNTIME_ID}/wake`)),
  };
}

describe('dev 目录同步更新的运行实例代次', () => {
  it('内容更新换 receipt 后退役旧代次，resident 和唤醒都使用新实例', async () => {
    const oldGhost = devGhost('11111111-1111-4111-8111-111111111111');
    const updatedGhost = devGhost('22222222-2222-4222-8222-222222222222');
    const harness = createDevUpdateHarness(oldGhost);
    const { runtime, lifecycle, order, manager, spawnIfResident } = harness;
    await expect(runtime.spawn(oldGhost)).resolves.toEqual({ ok: true, state: 'running' });
    manager.update.mockImplementation(async () => {
      order.push('manager.update');
      const response = await harness.wake();
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ state: 'off', blockedReason: PLUGIN_LIFECYCLE_INVALIDATED });
      harness.setInstalledGhost(updatedGhost);
      return { ghost: updatedGhost };
    });

    await expect(harness.update()).resolves.toBe(updatedGhost);

    expect(harness.destroyed).toEqual([oldGhost]);
    expect(harness.revoke).toHaveBeenCalledExactlyOnceWith(INSTANCE_KEY, 'plugin-update');
    expect(order).toEqual([...lifecycleOrder]);
    expect(lifecycle.prepareUpdate).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.stopPluginAppInstance).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.stopAndWait).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.clearAgent).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.clearErrand).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.releaseBrowserUpdate).toHaveBeenCalledTimes(1);
    expect(spawnIfResident).toHaveBeenCalledExactlyOnceWith(updatedGhost);
    await expect(spawnIfResident.mock.results[0]?.value).resolves.toEqual({ ok: true, state: 'running' });
    expect(harness.log.warn).toHaveBeenCalledExactlyOnceWith('ghost wake blocked', {
      ghostId: INSTANCE_KEY, blockedReason: PLUGIN_LIFECYCLE_INVALIDATED,
    });
    expect(manager.update).toHaveBeenCalledExactlyOnceWith('/tmp/dev.cindy', expect.objectContaining({
      expectedInstalledApproval: ghostInstallApprovalToken(oldGhost.approval),
      expectedPackageSha256: 'b'.repeat(64),
    }));

    const oldPartition = ownerScopedGhostPartitionForInstalledGhost(oldGhost, OWNER);
    const newPartition = ownerScopedGhostPartitionForInstalledGhost(updatedGhost, OWNER);
    expect(newPartition).not.toBe(oldPartition);
    runtime.stop(INSTANCE_KEY);
    const response = await harness.wake();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ state: 'running' });
    expect(harness.created).toEqual([oldGhost, updatedGhost, updatedGhost]);
  });

  it.each(['exception', 'rejection'] as const)('更新失败时旧版本重新准入，浏览器扩展槽恢复 (%s)', async (failure) => {
    const oldGhost = devGhost('11111111-1111-4111-8111-111111111111');
    const { runtime, lifecycle, order, manager, spawnIfResident, update } = createDevUpdateHarness(oldGhost);
    await expect(runtime.spawn(oldGhost)).resolves.toEqual({ ok: true, state: 'running' });
    manager.update.mockImplementation(async () => {
      order.push('manager.update');
      if (failure === 'exception') throw new Error('update failed');
      return { rejection: { code: 'state-changed', reason: 'update failed' } };
    });

    await expect(update()).rejects.toThrow('update failed');
    expect(order).toEqual([...lifecycleOrder]);
    expect(lifecycle.releaseBrowserUpdate).toHaveBeenCalledTimes(1);
    expect(spawnIfResident).toHaveBeenCalledExactlyOnceWith(oldGhost);
    await expect(spawnIfResident.mock.results[0]?.value).resolves.toEqual({ ok: true, state: 'running' });
  });

  it('提交新 receipt 后发生异常仍释放准入锁，面板可以唤醒新实例', async () => {
    const oldGhost = devGhost('11111111-1111-4111-8111-111111111111');
    const updatedGhost = devGhost('22222222-2222-4222-8222-222222222222');
    const harness = createDevUpdateHarness(oldGhost);
    await expect(harness.runtime.spawn(oldGhost)).resolves.toEqual({ ok: true, state: 'running' });
    harness.manager.update.mockImplementation(async () => {
      harness.setInstalledGhost(updatedGhost);
      return { ghost: updatedGhost };
    });
    harness.notifyHostRosterChanged.mockImplementationOnce(() => { throw new Error('notification failed'); });

    await expect(harness.update()).rejects.toThrow('notification failed');
    expect(harness.lifecycle.releaseBrowserUpdate).toHaveBeenCalledTimes(1);
    expect(harness.spawnIfResident).not.toHaveBeenCalled();
    const response = await harness.wake();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ state: 'running' });
  });
});

it('persists approved shared session header actions and automatically updates panel.js without a new grant', async () => {
  const workDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'cindy-dev-update-')));
  const sourceDir = path.join(workDir, 'source');
  const runtimeId = mekaDevRuntimeId('meka-dev-header-fixture');
  const instanceKey = `_root__${runtimeId}`;
  const manager = new GhostManager({
    getRootDir: () => path.join(workDir, 'ghosts'),
    mutateSnapshot: ({ parentDir, ...request }) => runGhostSnapshotWorkerRequest(request, parentDir),
  });
  const current = () => manager.findInstalledInstance(instanceKey);
  const order: string[] = [];
  const { runtime, pluginRetirement } = createRuntimeHarness(() => current() ?? null, order);
  const spawnIfResident = vi.fn((ghost: InstalledGhost) => runtime.spawn(ghost));
  const operations = createGhostProductionCallbacks<{
    inspectDevelopmentPackage: (file: string) => Promise<Exclude<Awaited<ReturnType<GhostManager['inspect']>>, { rejection: InstallRejection }>>;
    installDevelopmentPackage: MekaDevPluginManagerDeps['installPackage'];
    updateDevelopmentPackage: MekaDevPluginManagerDeps['updatePackage'];
  }>({
    functions: ['throwInstallError'],
    variables: ['inspectDevelopmentPackage', 'resolveDevelopmentPackageConsent', 'installDevelopmentPackage', 'updateDevelopmentPackage'],
  })({
    manager, runtime, pluginRetirement, spawnIfResident, obtainGhostInstallConsent,
    getActiveAppSession: () => OWNER,
    rejectReservedGhostId: () => {}, rejectUnauthorizedTokenBroker: () => {},
    throwIpcError: (code: string, message: string): never => { throw new Error(`${code}: ${message}`); },
    installAndDock: createDesktopGhostPackageInstaller({
      reject: ({ reason }) => { throw new Error(reason); },
      startIfResident: spawnIfResident, rememberAddition() {}, bindUsage: async () => {}, warn() {},
    }),
    ...lifecycleHarness(order).deps,
  });
  const dev = new MekaDevPluginManager({
    getRegistryPath: () => path.join(workDir, 'registry.json'),
    getTempRoot: () => path.join(workDir, 'packages'),
    captureOwnerLease: () => ({ acquire: () => () => {} }),
    packDirectory: (dir, { outputDir }) => packMekaDevPluginSource(dir, { outputDir, forbiddenRootDirs: [] }),
    inspectPackage: operations.inspectDevelopmentPackage,
    installPackage: operations.installDevelopmentPackage,
    updatePackage: operations.updateDevelopmentPackage,
    uninstallPackage: async () => {},
    isInstalled: (id) => Boolean(manager.findInstalledInstance(`_root__${id}`)),
    readInstalledVersion: (id) => manager.findInstalledInstance(`_root__${id}`)?.manifest.version ?? null,
    subscribe: async () => ({ unsubscribe: async () => {} }),
    onContentReloaded: () => {},
  });
  const sourceManifest = (contexts: Array<'local' | 'shared-guest'>): GhostManifest => ({
    schemaVersion: 3, minCindyVersion: '0.1.61', id: 'meka-dev-header-fixture',
    name: 'Dev Header Fixture', version: '1.0.0', kind: 'chip', entry: 'main.js',
    panel: { html: 'panel.html' }, tools: [{ name: 'submit_start', description: 'Submit review' }],
    mcpApps: { host: { contributions: [{ id: 'submit', position: 'session.header', title: 'Submit', tool: 'submit_start', contexts }] } },
  });
  const writeManifest = (value: GhostManifest) => writeFile(path.join(sourceDir, 'ghost.json'), JSON.stringify(value));
  const prompt = vi.fn(async () => true);
  const policy = { mode: 'prompt', prompt, initiator: 'user', origin: 'local-file' } as const;
  try {
    await mkdir(sourceDir);
    await writeManifest(sourceManifest(['local']));
    await writeFile(path.join(sourceDir, 'main.js'), 'globalThis.fixture = true;');
    await writeFile(path.join(sourceDir, 'panel.html'), '<!doctype html><script src="panel.js"></script>');
    await writeFile(path.join(sourceDir, 'panel.js'), 'globalThis.panelVersion = 1;');
    const installed = await dev.install(sourceDir, (await dev.inspect(sourceDir)).packageSha256, policy);
    expect(installed.item.runtimeId).toBe(runtimeId);
    expect(runtime.stateOf(instanceKey)).toBe('running');
    const originalReceipt = manager.readApprovedInstallReceipt(instanceKey);

    await writeManifest(sourceManifest(['local', 'shared-guest']));
    await expect(dev.syncNow(runtimeId, { mode: 'automatic' })).rejects.toBeInstanceOf(GhostInstallConsentRequiredError);
    expect(manager.readApprovedInstallReceipt(instanceKey)).toEqual(originalReceipt);
    expect(runtime.stateOf(instanceKey)).toBe('running');

    const { ghost: approved } = await dev.syncNow(runtimeId, policy);
    const stamps = declaredSessionHeaderActions(approved.manifest).map(({ stamp }) => stamp);
    expect(stamps).toHaveLength(1);
    const approvedReceipt = manager.readApprovedInstallReceipt(instanceKey);
    expect(approvedReceipt).toMatchObject({ approvedSessionHeaderActions: stamps });
    expect(runtime.isRunningInstall(approved)).toBe(true);

    prompt.mockClear();
    const updatedPanel = 'globalThis.panelVersion = 2;';
    await writeFile(path.join(sourceDir, 'panel.js'), updatedPanel);
    await expect(dev.syncRegistered()).resolves.toMatchObject([{ runtimeId, status: 'watching' }]);
    expect(prompt).not.toHaveBeenCalled();
    const updatedReceipt = manager.readApprovedInstallReceipt(instanceKey);
    expect(updatedReceipt).toMatchObject({ approvedSessionHeaderActions: stamps });
    expect(updatedReceipt?.revision).not.toBe(approvedReceipt?.revision);
    const updated = current();
    expect(updated && runtime.isRunningInstall(updated)).toBe(true);
    expect(await readFile(path.join(approved.dir, 'panel.js'), 'utf8')).toBe(updatedPanel);
  } finally {
    await dev.suspend();
    runtime.destroyAll();
    await rm(workDir, { recursive: true, force: true });
  }
});

type KvStore = {
  captureTarget(ghostId: string): string | null;
  isTargetCurrent(ghostId: string, expectedTarget: string | null): boolean;
  read(ghostId: string): Record<string, unknown>;
  write(ghostId: string, value: Record<string, unknown>): void;
};

function loadProductionKvHarness(current: () => InstalledGhost[], ownerScope: () => string) {
  const kv = new Map<string, Record<string, unknown>>();
  const { store } = createGhostProductionCallbacks<{ store: KvStore }>({
    functions: ['findGhostForInstanceId', 'ghostInstallMutationTargetFor'],
    variables: ['ghostInstalled'],
    callbacks: { store: ['setGhostKvStore'] },
  })({
    getGhostManager: () => ({
      list: current,
      findInstalledInstance: (key: string) =>
        current().find((ghost) => installedGhostStoragePart(ghost) === key) ?? null,
    }),
    isGhostAvailableForActiveSession: () => true,
    availableGhosts: current,
    findGhostForInstanceIdIn,
    isAppSessionBoundaryPending: () => false,
    activeOwnerScopeKey: ownerScope,
    installedGhostMutationTargetToken,
    ghostKv: {
      read: (ghostId: string) => kv.get(ghostId) ?? {},
      write: (ghostId: string, value: Record<string, unknown>) => {
        kv.set(ghostId, value);
      },
    },
    getGhostSetupChangeBus: () => ({ emit: () => undefined }),
  });

  const { createGhostProtocolTargetGuard } = createGhostProductionCallbacks<{
    createGhostProtocolTargetGuard: (
      ghostId: string,
      partition: string,
      owner: unknown,
    ) => () => boolean;
  }>({
    source: new URL('../runtime/electronSandboxAdapter.ts', import.meta.url),
    functions: ['createGhostProtocolTargetGuard'],
  })({
    ghostKvStore: store,
    revokedPartitions: new Set<string>(),
    isGhostProtocolOwnerActive: () => true,
  });

  return {
    store,
    captureGuard: (ghostId: string) =>
      createGhostProtocolTargetGuard(ghostId, PARTITION, OWNER),
  };
}

function kvRequest(
  store: KvStore,
  guard: () => boolean,
  method: 'GET' | 'PUT',
  body?: Record<string, unknown>,
) {
  return handleGhostKvRequest({
    method,
    readBodyText: async () => (body === undefined ? '' : JSON.stringify(body)),
    store,
    ghostId: INSTANCE_KEY,
    isCurrent: guard,
  });
}

describe('/kv 的 receipt 目标守卫（生产 store + 生产 guard + 真实端点）', () => {
  const oldGhost = devGhost('11111111-1111-4111-8111-111111111111');
  const updatedGhost = devGhost('22222222-2222-4222-8222-222222222222');

  it('更新后旧代次的读写一律 403，重绑到当前 receipt 的代次读写成功', async () => {
    let ghosts: InstalledGhost[] = [oldGhost];
    let ownerScope = OWNER_SCOPE;
    const { store, captureGuard } = loadProductionKvHarness(
      () => ghosts,
      () => ownerScope,
    );

    const staleGuard = captureGuard(INSTANCE_KEY);
    expect(staleGuard()).toBe(true);
    expect((await kvRequest(store, staleGuard, 'GET')).status).toBe(200);

    ghosts = [updatedGhost];
    expect(staleGuard()).toBe(false);
    expect((await kvRequest(store, staleGuard, 'GET')).status).toBe(403);
    expect((await kvRequest(store, staleGuard, 'PUT', { started: true })).status).toBe(403);
    const reboundGuard = captureGuard(INSTANCE_KEY);
    expect(reboundGuard()).toBe(true);
    expect((await kvRequest(store, reboundGuard, 'GET')).status).toBe(200);
    expect((await kvRequest(store, reboundGuard, 'GET')).body).toBe('{}');

    expect((await kvRequest(store, reboundGuard, 'PUT', { started: true })).status).toBe(204);
    expect((await kvRequest(store, reboundGuard, 'GET')).body).toBe(
      JSON.stringify({ started: true }),
    );
  });

  it('换账号、换成另一个实例、卸载后仍必须 403（不放宽成任何旧实例都放行）', async () => {
    let ghosts: InstalledGhost[] = [updatedGhost];
    let ownerScope = OWNER_SCOPE;
    const { store, captureGuard } = loadProductionKvHarness(
      () => ghosts,
      () => ownerScope,
    );
    const currentGuard = captureGuard(INSTANCE_KEY);
    expect(currentGuard()).toBe(true);

    ownerScope = 'cloud:opaque-owner-b:2';
    expect(currentGuard()).toBe(false);
    expect((await kvRequest(store, currentGuard, 'GET')).status).toBe(403);
    ownerScope = OWNER_SCOPE;
    expect(currentGuard()).toBe(true);

    const oldGuard = captureGuard(INSTANCE_KEY);
    expect(oldGuard()).toBe(true);
    ghosts = [
      {
        ...updatedGhost,
        manifest: { ...updatedGhost.manifest, id: 'meka-dev-meka-submit-00000000' },
        instanceKey: '_root__meka-dev-meka-submit-00000000',
        dir: '/brain/_ns/_root/meka-dev-meka-submit-00000000',
      },
    ];
    expect(oldGuard()).toBe(false);
    expect((await kvRequest(store, oldGuard, 'GET')).status).toBe(403);

    ghosts = [];
    expect(oldGuard()).toBe(false);
    expect((await kvRequest(store, oldGuard, 'GET')).status).toBe(403);
  });
});
