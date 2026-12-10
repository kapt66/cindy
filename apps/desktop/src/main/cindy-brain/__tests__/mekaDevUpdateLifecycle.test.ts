import { describe, expect, it, vi } from 'vitest';

import {
  ghostInstallApprovalToken,
  type GhostManifest,
  type InstalledGhost,
} from '../../../shared/ghost';
import {
  installedGhostMutationTargetToken,
  installedGhostStoragePart,
} from '../../../shared/pluginIdentity';
import { findGhostForInstanceIdIn } from '../ghostAvailability';
import { ownerScopedGhostPartitionForInstalledGhost } from '../ghostWebviewPartition';
import { GhostRuntime } from '../runtime/GhostRuntime';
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

type UpdateFn = (
  cindyPath: string,
  expectedId: string,
  authorization: unknown,
  ownerLease: { acquire(): () => void },
) => Promise<InstalledGhost>;

const loadUpdateDevelopmentPackage = createGhostProductionCallbacks<{
  updateDevelopmentPackage: UpdateFn;
}>({ variables: ['updateDevelopmentPackage'] });

function createRuntimeHarness() {
  const created: InstalledGhost[] = [];
  const destroyed: InstalledGhost[] = [];
  const loads: Array<{ resolve(): void; reject(error: Error): void }> = [];
  const runtime = new GhostRuntime({
    adapter: {
      create: (ghost) => {
        created.push(ghost);
        return {
          load: () =>
            new Promise<void>((resolve, reject) => {
              loads.push({ resolve, reject });
            }),
          destroy: () => {
            destroyed.push(ghost);
          },
          crashForTest: () => undefined,
          onGone: () => undefined,
        };
      },
    },
  });
  return { runtime, created, destroyed, loads };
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
  'stopPluginAppInstance',
  'node.stopAndWait',
  'agent.clearGhost',
  'errand.clearGhost',
  'manager.update',
  'browser.release',
] as const;

describe('dev 目录同步更新的运行实例代次', () => {
  it('内容更新换 receipt 后按物理实例键停旧代次、清理槽位，下一笔调用重绑到新实例', async () => {
    const oldGhost = devGhost('11111111-1111-4111-8111-111111111111');
    const updatedGhost = devGhost('22222222-2222-4222-8222-222222222222');
    const harness = createRuntimeHarness();
    const oldStartup = harness.runtime.spawn(oldGhost);
    harness.loads[0].resolve();
    await oldStartup;
    expect(harness.runtime.stateOf(INSTANCE_KEY)).toBe('running');

    const order: string[] = [];
    const lifecycle = lifecycleHarness(order);
    const spawnIfResident = vi.fn();
    const manager = {
      list: vi.fn(() => [oldGhost]),
      update: vi.fn(async () => {
        order.push('manager.update');
        return { ghost: updatedGhost };
      }),
    };
    const update = loadUpdateDevelopmentPackage({
      manager,
      runtime: harness.runtime,
      inspectDevelopmentPackage: vi.fn(async () => ({
        manifest: updatedGhost.manifest,
        packageSha256: 'b'.repeat(64),
      })),
      resolveDevelopmentPackageConsent: vi.fn(async () => ({ state: 'approved' })),
      assertGhostInstallConsent: vi.fn(),
      installAndDock: vi.fn(),
      spawnIfResident,
      ...lifecycle.deps,
      throwIpcError: (code: string, message: string): never => {
        throw new Error(`${code}: ${message}`);
      },
    }).updateDevelopmentPackage;

    await expect(
      update('/tmp/dev.cindy', RUNTIME_ID, { mode: 'automatic' }, { acquire: () => () => undefined }),
    ).resolves.toBe(updatedGhost);

    expect(harness.runtime.stateOf(INSTANCE_KEY)).toBe('off');
    expect(harness.destroyed).toHaveLength(1);
    expect(order).toEqual([...lifecycleOrder]);
    expect(lifecycle.prepareUpdate).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.stopPluginAppInstance).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.stopAndWait).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.clearAgent).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.clearErrand).toHaveBeenCalledWith(INSTANCE_KEY);
    expect(lifecycle.releaseBrowserUpdate).toHaveBeenCalledTimes(1);
    expect(spawnIfResident).toHaveBeenCalledExactlyOnceWith(updatedGhost);
    expect(manager.update).toHaveBeenCalledExactlyOnceWith('/tmp/dev.cindy', {
      expectedInstalledApproval: ghostInstallApprovalToken(oldGhost.approval),
      expectedPackageSha256: 'b'.repeat(64),
    });

    const oldPartition = ownerScopedGhostPartitionForInstalledGhost(oldGhost, OWNER);
    const newPartition = ownerScopedGhostPartitionForInstalledGhost(updatedGhost, OWNER);
    expect(newPartition).not.toBe(oldPartition);
    const rebind = harness.runtime.spawn(updatedGhost);
    expect(harness.created[1]).toBe(updatedGhost);
    harness.loads[1].resolve();
    await rebind;
    expect(harness.runtime.stateOf(INSTANCE_KEY)).toBe('running');
  });

  it('更新失败时旧版本恢复 resident，且浏览器扩展槽一定被恢复（不长期停在 updating）', async () => {
    const oldGhost = devGhost('11111111-1111-4111-8111-111111111111');
    const harness = createRuntimeHarness();
    const oldStartup = harness.runtime.spawn(oldGhost);
    harness.loads[0].resolve();
    await oldStartup;

    const order: string[] = [];
    const lifecycle = lifecycleHarness(order);
    const spawnIfResident = vi.fn();
    const update = loadUpdateDevelopmentPackage({
      manager: {
        list: vi.fn(() => [oldGhost]),
        update: vi.fn(async () => {
          order.push('manager.update');
          throw new Error('update failed');
        }),
      },
      runtime: harness.runtime,
      inspectDevelopmentPackage: vi.fn(async () => ({
        manifest: oldGhost.manifest,
        packageSha256: 'b'.repeat(64),
      })),
      resolveDevelopmentPackageConsent: vi.fn(async () => ({ state: 'approved' })),
      assertGhostInstallConsent: vi.fn(),
      installAndDock: vi.fn(),
      spawnIfResident,
      ...lifecycle.deps,
      throwIpcError: (code: string, message: string): never => {
        throw new Error(`${code}: ${message}`);
      },
    }).updateDevelopmentPackage;

    await expect(
      update('/tmp/dev.cindy', RUNTIME_ID, { mode: 'automatic' }, { acquire: () => () => undefined }),
    ).rejects.toThrow('update failed');
    expect(order).toEqual([...lifecycleOrder]);
    expect(lifecycle.releaseBrowserUpdate).toHaveBeenCalledTimes(1);
    expect(spawnIfResident).toHaveBeenCalledExactlyOnceWith(oldGhost);
  });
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
