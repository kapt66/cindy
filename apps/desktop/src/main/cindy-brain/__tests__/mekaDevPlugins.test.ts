import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GhostInstallApproval, GhostManifest, InstalledGhost } from '../../../shared/ghost';
import { GHOST_MANIFEST_FILE, validateGhostManifest } from '../../../shared/ghost';
import type { WatcherHostEventsHandler } from '../../watcher-host/WatcherHostClient';
import {
  assertGhostInstallConsent,
  GhostInstallConsentRequiredError,
  obtainGhostInstallConsent,
  type GhostInstallConsentPrompt,
} from '../ghostInstallConsent';
import { GHOST_SIGNATURE_FILE } from '../ghostSignature';
import { MEKA_PSB_HOST, MEKA_PSB_TEST_HOST } from '../mekaPsbHostOverride';
import {
  MekaDevPluginManager,
  mekaDevRuntimeId,
  packMekaDevPluginSource,
  type MekaDevPluginError,
  type MekaDevPluginInstallAuthorization,
  type MekaDevPluginManagerDeps,
  type MekaDevPluginOwnerLease,
} from '../mekaDevPlugins';

const manifest = (version = '1.0.0'): GhostManifest => ({
  schemaVersion: 2,
  id: 'demo-plugin',
  name: 'Meka Dev Demo',
  version,
  kind: 'chip',
  entry: 'main.js',
  command: 'demo',
  slots: ['tool'],
  tools: [{ name: 'demo', description: 'demo' }],
});

describe('MekaDevPluginManager', () => {
  let workDir: string;
  let sourceDir: string;
  let currentManifest: GhostManifest;
  let installedIds: Set<string>;
  let installedVersions: Map<string, string>;
  let onEvents: WatcherHostEventsHandler | null;
  let unsubscribeWatcher: ReturnType<typeof vi.fn>;
  let deps: MekaDevPluginManagerDeps;

  beforeEach(async () => {
    workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cindy-meka-dev-plugin-test-'));
    sourceDir = path.join(workDir, 'source');
    await fs.promises.mkdir(sourceDir, { recursive: true });
    await fs.promises.writeFile(path.join(sourceDir, 'ghost.json'), '{}');
    currentManifest = manifest();
    installedIds = new Set();
    installedVersions = new Map();
    onEvents = null;
    unsubscribeWatcher = vi.fn(async () => undefined);

    const readPackageManifest = async (cindyPath: string): Promise<GhostManifest> => {
      const zip = await JSZip.loadAsync(await fs.promises.readFile(cindyPath));
      return JSON.parse(await zip.file('ghost.json')!.async('text')) as GhostManifest;
    };
    const installedGhost = (packageManifest: GhostManifest): InstalledGhost => ({
      manifest: packageManifest,
      dir: path.join(workDir, 'installed', packageManifest.id),
      enabled: true,
      approval: { state: 'legacy-unapproved' },
    });
    deps = {
      getRegistryPath: () => path.join(workDir, 'owner', '.meka-dev-plugins.json'),
      getTempRoot: () => path.join(workDir, 'temp'),
      captureOwnerLease: () => ({ acquire: () => () => undefined }),
      packDirectory: vi.fn(async (_dir, { outputDir }) => {
        await fs.promises.mkdir(outputDir, { recursive: true });
        const cindyPath = path.join(outputDir, `${currentManifest.id}.cindy`);
        const zip = new JSZip();
        zip.file('ghost.json', JSON.stringify(currentManifest));
        zip.file('main.js', '// development Plugin');
        zip.file('cindy-signatures.json', '{}');
        const buf = await zip.generateAsync({ type: 'nodebuffer' });
        await fs.promises.writeFile(cindyPath, buf);
        return { ok: true as const, cindyPath, manifest: currentManifest, buf };
      }),
      inspectPackage: vi.fn(async (cindyPath) => ({
        manifest: await readPackageManifest(cindyPath),
        trust: {
          level: 'unverified' as const,
          publisherSigned: false,
          publisherVerified: false,
          reviewed: false,
        },
      })),
      installPackage: vi.fn(
        async (
          cindyPath: string,
          _authorization: MekaDevPluginInstallAuthorization,
          _ownerLease: MekaDevPluginOwnerLease,
        ) => {
          const zip = await JSZip.loadAsync(await fs.promises.readFile(cindyPath));
          expect(zip.file('cindy-signatures.json')).toBeNull();
          const packageManifest = await readPackageManifest(cindyPath);
          installedIds.add(packageManifest.id);
          installedVersions.set(packageManifest.id, packageManifest.version);
          return installedGhost(packageManifest);
        },
      ),
      updatePackage: vi.fn(
        async (
          cindyPath: string,
          expectedId: string,
          _authorization: MekaDevPluginInstallAuthorization,
          _ownerLease: MekaDevPluginOwnerLease,
        ) => {
          const packageManifest = await readPackageManifest(cindyPath);
          expect(packageManifest.id).toBe(expectedId);
          installedVersions.set(packageManifest.id, packageManifest.version);
          return installedGhost(packageManifest);
        },
      ),
      uninstallPackage: vi.fn(async (id) => {
        installedIds.delete(id);
        installedVersions.delete(id);
      }),
      isInstalled: (id) => installedIds.has(id),
      readInstalledVersion: (id) => installedVersions.get(id) ?? null,
      subscribe: vi.fn(async (_dir, _ignore, events) => {
        onEvents = events;
        return { unsubscribe: unsubscribeWatcher };
      }),
      onContentReloaded: vi.fn(),
      onChanged: vi.fn(),
    };
  });

  afterEach(async () => {
    await fs.promises.rm(workDir, { recursive: true, force: true });
  });

  it('登记目录、持久化 owner 级注册表，并监听变更自动更新', async () => {
    const manager = new MekaDevPluginManager(deps);
    const result = await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
    );
    const runtimeId = mekaDevRuntimeId('demo-plugin');

    expect(result.item).toMatchObject({
      runtimeId,
      pluginId: 'demo-plugin',
      sourceDir: await fs.promises.realpath(sourceDir),
      status: 'watching',
    });
    expect(result.ghost.manifest.id).toBe(runtimeId);
    expect(result.ghost.manifest.command).toMatch(/^demo-dev-/);
    expect(deps.installPackage).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await fs.promises.readFile(deps.getRegistryPath(), 'utf8'))).toEqual({
      version: 2,
      plugins: [
        {
          runtimeId,
          pluginId: 'demo-plugin',
          sourceDir: await fs.promises.realpath(sourceDir),
          syncedPackageSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ],
    });
    expect(installedIds.has('demo-plugin')).toBe(false);
    expect(installedIds.has(runtimeId)).toBe(true);

    currentManifest = manifest('1.0.1');
    onEvents?.([{ type: 'update', path: path.join(sourceDir, 'main.js') }]);
    await vi.waitFor(() => expect(deps.updatePackage).toHaveBeenCalledTimes(1), {
      timeout: 2_000,
    });
    await vi.waitFor(
      async () =>
        expect(await manager.list()).toMatchObject([
          { runtimeId, pluginId: 'demo-plugin', status: 'watching' },
        ]),
      { timeout: 2_000 },
    );
    expect(deps.onContentReloaded).toHaveBeenCalledTimes(2);
  });

  it('按源码 pluginId 提供开发 runtime ID 解析', async () => {
    const manager = new MekaDevPluginManager(deps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    expect(manager.runtimeIdFor('demo-plugin')).toBeNull();
    expect(manager.logicalPluginIdForRuntime(runtimeId)).toBeNull();
    await manager.install(sourceDir, (await manager.inspect(sourceDir)).packageSha256);
    expect(manager.runtimeIdFor('demo-plugin')).toBe(runtimeId);
    expect(manager.runtimeIdFor('missing-plugin')).toBeNull();
    expect(manager.logicalPluginIdForRuntime(runtimeId)).toBe('demo-plugin');
    expect(manager.logicalPluginIdForRuntime(`_root__${runtimeId}`)).toBe('demo-plugin');
    expect(manager.logicalPluginIdForRuntime(mekaDevRuntimeId('missing-plugin'))).toBeNull();
  });

  it('报出源码版本与运行版本的漂移，同步链跑完后回到一致', async () => {
    const manager = new MekaDevPluginManager(deps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    await fs.promises.writeFile(
      path.join(sourceDir, GHOST_MANIFEST_FILE),
      JSON.stringify(currentManifest),
    );
    await manager.install(sourceDir, (await manager.inspect(sourceDir)).packageSha256);

    expect(await manager.list()).toMatchObject([
      { runtimeId, sourceVersion: '1.0.0', installedVersion: '1.0.0' },
    ]);

    currentManifest = manifest('1.1.0');
    await fs.promises.writeFile(
      path.join(sourceDir, GHOST_MANIFEST_FILE),
      JSON.stringify(currentManifest),
    );

    expect(await manager.list()).toMatchObject([
      { runtimeId, sourceVersion: '1.1.0', installedVersion: '1.0.0' },
    ]);

    expect(await manager.syncRegistered()).toMatchObject([
      { runtimeId, sourceVersion: '1.1.0', installedVersion: '1.1.0', status: 'watching' },
    ]);
    expect(deps.updatePackage).toHaveBeenCalledTimes(1);
  });

  it('源码清单读不到版本时省略字段，不拿运行版本冒充源码版本', async () => {
    const manager = new MekaDevPluginManager(deps);
    await manager.install(sourceDir, (await manager.inspect(sourceDir)).packageSha256);

    const [item] = await manager.list();
    expect(item).toMatchObject({ installedVersion: '1.0.0' });
    expect(item).not.toHaveProperty('sourceVersion');
  });

  it('用户选择的开发目录无需活动任务 workdir 即可打包，并继续拒绝 Host 受管根', async () => {
    await fs.promises.writeFile(path.join(sourceDir, 'ghost.json'), JSON.stringify(manifest()));
    await fs.promises.writeFile(path.join(sourceDir, 'main.js'), '// development Plugin');
    const outputDir = path.join(workDir, 'packed');

    await expect(
      packMekaDevPluginSource(sourceDir, { outputDir, forbiddenRootDirs: [] }),
    ).resolves.toMatchObject({
      ok: true,
      manifest: { id: 'demo-plugin' },
    });
    await expect(
      fs.promises.stat(path.join(outputDir, 'demo-plugin-1.0.0.cindy')),
    ).resolves.toBeTruthy();

    await expect(
      packMekaDevPluginSource(sourceDir, {
        outputDir,
        forbiddenRootDirs: [sourceDir],
      }),
    ).resolves.toMatchObject({
      ok: false,
      errorCode: 'SOURCE_IS_INSTALLED_PLUGIN',
    });
  });

  it('自动更新失败时保留已安装副本，并将开发条目标记为错误', async () => {
    const manager = new MekaDevPluginManager(deps);
    await manager.install(sourceDir, (await manager.inspect(sourceDir)).packageSha256);
    currentManifest = manifest('1.0.1');
    vi.mocked(deps.updatePackage).mockRejectedValueOnce(new Error('broken source'));

    onEvents?.([{ type: 'update', path: path.join(sourceDir, 'main.js') }]);
    await vi.waitFor(
      async () =>
        expect(await manager.list()).toMatchObject([
          {
            runtimeId: mekaDevRuntimeId('demo-plugin'),
            pluginId: 'demo-plugin',
            status: 'error',
            error: 'broken source',
          },
        ]),
      { timeout: 2_000 },
    );
    expect(installedIds.has(mekaDevRuntimeId('demo-plugin'))).toBe(true);
    expect(deps.uninstallPackage).not.toHaveBeenCalled();
  });

  it('启动恢复时先同步已登记源码，不继续使用上次安装的旧快照', async () => {
    const registryPath = deps.getRegistryPath();
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    await fs.promises.mkdir(path.dirname(registryPath), { recursive: true });
    await fs.promises.writeFile(
      registryPath,
      JSON.stringify({
        version: 2,
        plugins: [
          { runtimeId, pluginId: 'demo-plugin', sourceDir: await fs.promises.realpath(sourceDir) },
        ],
      }),
    );
    installedIds.add(runtimeId);
    currentManifest = manifest('1.0.1');
    const manager = new MekaDevPluginManager(deps);

    await expect(manager.syncRegistered()).resolves.toMatchObject([
      { runtimeId, pluginId: 'demo-plugin', status: 'watching' },
    ]);

    expect(deps.updatePackage).toHaveBeenCalledTimes(1);
    expect(deps.onContentReloaded).toHaveBeenCalledWith(runtimeId);
    expect(deps.subscribe).toHaveBeenCalledTimes(1);
  });

  it('内容未变的目录对账幂等：连续 syncRegistered 不重装、不 reload，旧登记只补一次指纹', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const registryPath = deps.getRegistryPath();
      const runtimeId = mekaDevRuntimeId('demo-plugin');
      await fs.promises.mkdir(path.dirname(registryPath), { recursive: true });
      await fs.promises.writeFile(
        registryPath,
        JSON.stringify({
          version: 2,
          plugins: [
            {
              runtimeId,
              pluginId: 'demo-plugin',
              sourceDir: await fs.promises.realpath(sourceDir),
            },
          ],
        }),
      );
      installedIds.add(runtimeId);
      const manager = new MekaDevPluginManager(deps);

      await manager.syncRegistered();
      expect(deps.updatePackage).toHaveBeenCalledTimes(1);
      expect(deps.onContentReloaded).toHaveBeenCalledTimes(1);
      const registry = JSON.parse(await fs.promises.readFile(registryPath, 'utf8')) as {
        plugins: Array<{ syncedPackageSha256?: string }>;
      };
      const fingerprint = registry.plugins[0]!.syncedPackageSha256;
      expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);

      const packsAfterFirstSync = vi.mocked(deps.packDirectory).mock.calls.length;
      await manager.syncRegistered();
      expect(vi.mocked(deps.packDirectory).mock.calls.length).toBe(packsAfterFirstSync);
      expect(deps.updatePackage).toHaveBeenCalledTimes(1);
      expect(deps.onContentReloaded).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('源码内容变化只更新一次并写回新指纹；重建 manager 后同一内容不再重装', async () => {
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    const manager = new MekaDevPluginManager(deps);
    await manager.install(sourceDir, (await manager.inspect(sourceDir)).packageSha256);
    const readFingerprint = async (): Promise<string | undefined> => {
      const registry = JSON.parse(
        await fs.promises.readFile(deps.getRegistryPath(), 'utf8'),
      ) as { plugins: Array<{ syncedPackageSha256?: string }> };
      return registry.plugins[0]!.syncedPackageSha256;
    };
    const before = await readFingerprint();
    expect(before).toMatch(/^[a-f0-9]{64}$/);

    currentManifest = manifest('1.0.1');
    await manager.syncRegistered();

    expect(deps.updatePackage).toHaveBeenCalledTimes(1);
    expect(deps.onContentReloaded).toHaveBeenCalledTimes(2);
    const after = await readFingerprint();
    expect(after).toMatch(/^[a-f0-9]{64}$/);
    expect(after).not.toBe(before);

    const rebuilt = new MekaDevPluginManager(deps);
    await rebuilt.syncRegistered();
    expect(deps.updatePackage).toHaveBeenCalledTimes(1);
    expect(deps.onContentReloaded).toHaveBeenCalledTimes(2);
    expect(await rebuilt.list()).toMatchObject([
      { runtimeId, status: 'watching', installedVersion: '1.0.1' },
    ]);
  });

  it('同 ID 正式安装与开发副本共存，开发副本不改变正式安装状态', async () => {
    installedIds.add('demo-plugin');
    const manager = new MekaDevPluginManager(deps);
    const result = await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
    );

    expect(result.item).toMatchObject({
      pluginId: 'demo-plugin',
      runtimeId: mekaDevRuntimeId('demo-plugin'),
    });
    expect(installedIds.has('demo-plugin')).toBe(true);
    expect(installedIds.has(mekaDevRuntimeId('demo-plugin'))).toBe(true);
    expect(deps.installPackage).toHaveBeenCalledTimes(1);
    expect(deps.updatePackage).not.toHaveBeenCalled();
    expect(deps.uninstallPackage).not.toHaveBeenCalled();
  });

  it('打包发布时保留源码身份，不泄漏开发运行时 ID 与 command 别名', async () => {
    const manager = new MekaDevPluginManager(deps);
    const installed = await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
    );

    const packaged = await manager.package(installed.item.runtimeId);
    const zip = await JSZip.loadAsync(packaged.bytes);
    const packagedManifest = JSON.parse(
      await zip.file('ghost.json')!.async('text'),
    ) as GhostManifest;

    expect(packagedManifest.id).toBe('demo-plugin');
    expect(packagedManifest.command).toBe('demo');
    expect(zip.file('cindy-signatures.json')).not.toBeNull();
  });

  it('将曾占用原始 ID 的 v1 开发登记迁移为独立运行时身份', async () => {
    const registryPath = deps.getRegistryPath();
    await fs.promises.mkdir(path.dirname(registryPath), { recursive: true });
    await fs.promises.writeFile(
      registryPath,
      JSON.stringify({
        version: 1,
        plugins: [{ id: 'demo-plugin', sourceDir: await fs.promises.realpath(sourceDir) }],
      }),
    );
    installedIds.add('demo-plugin');
    const manager = new MekaDevPluginManager(deps);
    await manager.list();

    await manager.syncRegistered();

    expect(installedIds.has(mekaDevRuntimeId('demo-plugin'))).toBe(true);
    expect(installedIds.has('demo-plugin')).toBe(false);
    expect(JSON.parse(await fs.promises.readFile(registryPath, 'utf8'))).toEqual({
      version: 2,
      plugins: [
        {
          runtimeId: mekaDevRuntimeId('demo-plugin'),
          pluginId: 'demo-plugin',
          sourceDir: await fs.promises.realpath(sourceDir),
          syncedPackageSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ],
    });
  });

  it('移除登记时停止监听并卸载开发副本', async () => {
    const manager = new MekaDevPluginManager(deps);
    const installed = await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
    );
    await manager.remove(installed.item.runtimeId);

    expect(deps.uninstallPackage).toHaveBeenCalledWith(mekaDevRuntimeId('demo-plugin'));
    expect(await manager.list()).toEqual([]);
  });

  it('接受物理实例键移除开发副本，并按 runtime ID 停监听与卸载', async () => {
    const manager = new MekaDevPluginManager(deps);
    const installed = await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
    );
    const runtimeId = installed.item.runtimeId;
    await manager.remove(`_root__${runtimeId}`);

    expect(deps.uninstallPackage).toHaveBeenCalledWith(runtimeId);
    expect(await manager.list()).toEqual([]);
    await expect(manager.remove(`_root__${runtimeId}`)).rejects.toMatchObject({ code: 'not-found' });
  });

  it('移除前排空进行中的自动同步，避免卸载后被重新装回', async () => {
    const manager = new MekaDevPluginManager(deps);
    const installed = await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
    );
    currentManifest = manifest('1.0.1');
    const originalUpdate = vi.mocked(deps.updatePackage).getMockImplementation()!;
    let releaseUpdate!: () => void;
    const updateGate = new Promise<void>((resolve) => {
      releaseUpdate = resolve;
    });
    vi.mocked(deps.updatePackage).mockImplementationOnce(async (...args) => {
      await updateGate;
      return originalUpdate(...args);
    });

    onEvents?.([{ type: 'update', path: path.join(sourceDir, 'main.js') }]);
    await vi.waitFor(() => expect(deps.updatePackage).toHaveBeenCalledTimes(1), {
      timeout: 2_000,
    });

    const removal = manager.remove(installed.item.runtimeId);
    await Promise.resolve();
    expect(deps.uninstallPackage).not.toHaveBeenCalled();

    releaseUpdate();
    await removal;

    expect(installedIds.has(installed.item.runtimeId)).toBe(false);
    expect(await manager.list()).toEqual([]);
  });

  it('真实打包派生开发身份后仍是合法作者清单，且只改身份字段', async () => {
    const sourceManifestRaw = {
      ...manifest(),
      slots: ['tool', 'panel', 'notify'],
      panel: { html: 'panel.html' },
    };
    await fs.promises.writeFile(
      path.join(sourceDir, GHOST_MANIFEST_FILE),
      `${JSON.stringify(sourceManifestRaw, null, 2)}\n`,
    );
    await fs.promises.writeFile(path.join(sourceDir, 'main.js'), '// development Plugin');
    await fs.promises.writeFile(path.join(sourceDir, 'panel.html'), '<!doctype html>');

    const derived: Buffer[] = [];
    const realDeps: MekaDevPluginManagerDeps = {
      ...deps,
      packDirectory: (dir, { outputDir }) =>
        packMekaDevPluginSource(dir, { outputDir, forbiddenRootDirs: [] }),
      inspectPackage: async (cindyPath) => {
        const zip = await JSZip.loadAsync(await fs.promises.readFile(cindyPath));
        const parsed = validateGhostManifest(
          JSON.parse(await zip.file(GHOST_MANIFEST_FILE)!.async('text')),
        );
        if (!parsed.ok) throw new Error(`派生包作者清单非法:${parsed.reason}`);
        return {
          manifest: parsed.manifest,
          trust: {
            level: 'unverified' as const,
            publisherSigned: false,
            publisherVerified: false,
            reviewed: false,
          },
        };
      },
      installPackage: vi.fn(
        async (
          cindyPath: string,
          _authorization: MekaDevPluginInstallAuthorization,
          _ownerLease: MekaDevPluginOwnerLease,
        ): Promise<InstalledGhost> => {
          derived.push(await fs.promises.readFile(cindyPath));
          const zip = await JSZip.loadAsync(await fs.promises.readFile(cindyPath));
          const parsed = validateGhostManifest(
            JSON.parse(await zip.file(GHOST_MANIFEST_FILE)!.async('text')),
          );
          if (!parsed.ok) throw new Error(`派生包作者清单非法:${parsed.reason}`);
          installedIds.add(parsed.manifest.id);
          return {
            manifest: parsed.manifest,
            dir: path.join(workDir, 'installed', parsed.manifest.id),
            enabled: true,
            approval: { state: 'legacy-unapproved' },
          };
        },
      ),
    };
    const manager = new MekaDevPluginManager(realDeps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    await manager.install(sourceDir, (await manager.inspect(sourceDir)).packageSha256);

    expect(installedIds.has(runtimeId)).toBe(true);
    const zip = await JSZip.loadAsync(derived[0]!);
    const written = JSON.parse(await zip.file(GHOST_MANIFEST_FILE)!.async('text')) as Record<
      string,
      unknown
    >;
    expect(written).toEqual({
      ...sourceManifestRaw,
      id: runtimeId,
      command: expect.stringMatching(/^demo-dev-[0-9a-f]{6}$/),
    });
    expect(zip.file(GHOST_SIGNATURE_FILE)).toBeNull();
  });

  it('CINDY_MEKA_PSB_HOST 生效时只给派生清单补测试主机声明，源目录不动', async () => {
    const psbSourceManifest: Record<string, unknown> = {
      schemaVersion: 2,
      id: 'meka-submit',
      name: 'Meka Submit',
      version: '0.12.5',
      entry: 'main.js',
      slots: ['tool', 'network'],
      tools: [{ name: 'submit_task', description: 'Submit a task to PSB' }],
      network: {
        hosts: [MEKA_PSB_HOST],
        secrets: [
          {
            key: 'cindy_identity',
            label: 'Cindy Enterprise Identity',
            source: 'oidc-token',
            inject: {
              header: 'Authorization',
              format: 'Bearer {value}',
              hosts: [MEKA_PSB_HOST],
            },
          },
        ],
      },
    };
    await fs.promises.writeFile(
      path.join(sourceDir, GHOST_MANIFEST_FILE),
      `${JSON.stringify(psbSourceManifest, null, 2)}\n`,
    );
    await fs.promises.writeFile(path.join(sourceDir, 'main.js'), '// development Plugin');

    const installedRaw: Array<Record<string, unknown>> = [];
    const overrideDeps: MekaDevPluginManagerDeps = {
      ...deps,
      mekaPsbHostOverride: MEKA_PSB_TEST_HOST,
      packDirectory: (dir, { outputDir }) =>
        packMekaDevPluginSource(dir, { outputDir, forbiddenRootDirs: [] }),
      installPackage: vi.fn(async (cindyPath: string): Promise<InstalledGhost> => {
        const zip = await JSZip.loadAsync(await fs.promises.readFile(cindyPath));
        const raw = JSON.parse(
          await zip.file(GHOST_MANIFEST_FILE)!.async('text'),
        ) as Record<string, unknown>;
        installedRaw.push(raw);
        return {
          manifest: raw as unknown as GhostManifest,
          dir: path.join(workDir, 'installed', String(raw.id)),
          enabled: true,
          approval: { state: 'legacy-unapproved' },
        };
      }),
    };
    const manager = new MekaDevPluginManager(overrideDeps);
    await manager.install(sourceDir, (await manager.inspect(sourceDir)).packageSha256);

    expect(installedRaw).toHaveLength(1);
    const network = installedRaw[0]!.network as {
      hosts: string[];
      secrets: Array<{ inject: { hosts: string[] } }>;
    };
    expect(network.hosts).toEqual([MEKA_PSB_HOST, MEKA_PSB_TEST_HOST]);
    expect(network.secrets[0]!.inject.hosts).toEqual([MEKA_PSB_HOST, MEKA_PSB_TEST_HOST]);
    expect(
      JSON.parse(
        await fs.promises.readFile(path.join(sourceDir, GHOST_MANIFEST_FILE), 'utf8'),
      ),
    ).toEqual(psbSourceManifest);
  });

  it('rejects a source directory that changes after approval', async () => {
    const manager = new MekaDevPluginManager(deps);
    const inspection = await manager.inspect(sourceDir);
    currentManifest = manifest('2.0.0');

    await expect(manager.install(sourceDir, inspection.packageSha256)).rejects.toMatchObject({
      code: 'source-changed',
    } satisfies Partial<MekaDevPluginError>);
    expect(deps.installPackage).not.toHaveBeenCalled();
  });

  it('stops old-owner watchers when the host suspends the registry', async () => {
    const manager = new MekaDevPluginManager(deps);
    await manager.install(sourceDir, (await manager.inspect(sourceDir)).packageSha256);

    await manager.suspend();

    expect(unsubscribeWatcher).toHaveBeenCalledTimes(1);
    expect(deps.onChanged).toHaveBeenLastCalledWith([]);
  });
});

describe('Meka 开发目录装入确认(派生包 inspection)', () => {
  let workDir: string;
  let sourceDir: string;
  let currentManifest: GhostManifest;
  let onEvents: WatcherHostEventsHandler | null;
  const managers: MekaDevPluginManager[] = [];
  const createManager = (deps: MekaDevPluginManagerDeps): MekaDevPluginManager => {
    const manager = new MekaDevPluginManager(deps);
    managers.push(manager);
    return manager;
  };

  const APPROVAL: GhostInstallApproval = {
    state: 'approved',
    revision: '00000000-0000-4000-8000-000000000001',
  };

  interface Harness {
    deps: MekaDevPluginManagerDeps;
    placements: string[];
    prompts: Array<{
      initiator: Parameters<GhostInstallConsentPrompt>[0]['initiator'];
      origin: Parameters<GhostInstallConsentPrompt>[0]['origin'];
      facts: string;
      ghostId: string;
    }>;
    sequence: string[];
    errors: unknown[];
    installed: Map<string, InstalledGhost>;
    leaseAcquires: number;
  }

  function harness(): Harness {
    const placements: string[] = [];
    const prompts: Harness['prompts'] = [];
    const sequence: string[] = [];
    const errors: unknown[] = [];
    const installed = new Map<string, InstalledGhost>();
    let leaseAcquires = 0;

    const readDerived = async (cindyPath: string): Promise<GhostManifest> => {
      const zip = await JSZip.loadAsync(await fs.promises.readFile(cindyPath));
      const parsed = validateGhostManifest(
        JSON.parse(await zip.file(GHOST_MANIFEST_FILE)!.async('text')),
      );
      if (!parsed.ok) throw new Error(`派生包作者清单非法:${parsed.reason}`);
      return parsed.manifest;
    };
    const twoPhase = async (
      cindyPath: string,
      authorization: MekaDevPluginInstallAuthorization,
      ownerLease: MekaDevPluginOwnerLease,
    ): Promise<InstalledGhost> => {
      const bytes = await fs.promises.readFile(cindyPath);
      const manifest = await readDerived(cindyPath);
      const packageSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      const receiver = installed.get(manifest.id) ?? null;
      const policy =
        authorization.mode === 'prompt'
          ? {
              ...authorization,
              prompt: async (request: Parameters<GhostInstallConsentPrompt>[0]) => {
                sequence.push('consent');
                prompts.push({
                  initiator: request.initiator,
                  origin: request.origin,
                  facts: request.facts.kind,
                  ghostId: request.facts.ghostId,
                });
                return authorization.prompt(request);
              },
            }
          : authorization;
      let decision: Awaited<ReturnType<typeof obtainGhostInstallConsent>>;
      try {
        decision = await obtainGhostInstallConsent(policy, receiver, manifest, packageSha256);
        assertGhostInstallConsent(decision, receiver, manifest, packageSha256);
      } catch (error) {
        errors.push(error);
        throw error;
      }
      const release = ownerLease.acquire();
      try {
        sequence.push('place');
        const ghost: InstalledGhost = {
          manifest,
          dir: path.join(workDir, 'installed', manifest.id),
          enabled: true,
          approval: APPROVAL,
        };
        installed.set(manifest.id, ghost);
        placements.push(manifest.id);
        return ghost;
      } finally {
        release();
      }
    };

    const deps: MekaDevPluginManagerDeps = {
      getRegistryPath: () => path.join(workDir, 'owner', '.meka-dev-plugins.json'),
      getTempRoot: () => path.join(workDir, 'temp'),
      captureOwnerLease: () => ({
        acquire: () => {
          sequence.push('acquire');
          leaseAcquires += 1;
          return () => sequence.push('release');
        },
      }),
      packDirectory: vi.fn(async (_dir, { outputDir }) => {
        sequence.push('pack');
        await fs.promises.mkdir(outputDir, { recursive: true });
        const cindyPath = path.join(outputDir, `${currentManifest.id}.cindy`);
        const zip = new JSZip();
        zip.file('ghost.json', JSON.stringify(currentManifest));
        zip.file('main.js', '// development Plugin');
        zip.file('cindy-signatures.json', '{}');
        const buf = await zip.generateAsync({ type: 'nodebuffer' });
        await fs.promises.writeFile(cindyPath, buf);
        return { ok: true as const, cindyPath, manifest: currentManifest, buf };
      }),
      inspectPackage: vi.fn(async (cindyPath) => ({
        manifest: await readDerived(cindyPath),
        trust: {
          level: 'unverified' as const,
          publisherSigned: false,
          publisherVerified: false,
          reviewed: false,
        },
      })),
      installPackage: vi.fn(twoPhase),
      updatePackage: vi.fn(
        async (
          cindyPath: string,
          expectedId: string,
          authorization: MekaDevPluginInstallAuthorization,
          ownerLease: MekaDevPluginOwnerLease,
        ) => {
          expect((await readDerived(cindyPath)).id).toBe(expectedId);
          return twoPhase(cindyPath, authorization, ownerLease);
        },
      ),
      uninstallPackage: vi.fn(async () => undefined),
      isInstalled: (id) => installed.has(id),
      readInstalledVersion: (id) => installed.get(id)?.manifest.version ?? null,
      subscribe: vi.fn(async (_dir, _ignore, events) => {
        onEvents = events;
        return { unsubscribe: vi.fn(async () => undefined) };
      }),
      onContentReloaded: vi.fn(),
      onChanged: vi.fn(),
    };
    return {
      deps,
      placements,
      prompts,
      sequence,
      errors,
      installed,
      get leaseAcquires() {
        return leaseAcquires;
      },
    };
  }

  const userPolicy = (
    answer: boolean,
  ): Extract<MekaDevPluginInstallAuthorization, { mode: 'prompt' }> => ({
    mode: 'prompt',
    prompt: vi.fn(async () => answer),
    initiator: 'user',
    origin: 'local-file',
  });

  beforeEach(async () => {
    workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cindy-meka-dev-consent-'));
    sourceDir = path.join(workDir, 'source');
    await fs.promises.mkdir(sourceDir, { recursive: true });
    await fs.promises.writeFile(path.join(sourceDir, 'ghost.json'), '{}');
    currentManifest = manifest();
    onEvents = null;
  });

  afterEach(async () => {
    for (const manager of managers.splice(0)) {
      await manager.suspend().catch(() => undefined);
    }
    await fs.promises.rm(workDir, { recursive: true, force: true });
  });

  it('用户确认后首装成功,且确认审阅的就是即将落位那份派生包', async () => {
    const h = harness();
    const manager = createManager(h.deps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    const inspection = await manager.inspect(sourceDir);
    h.sequence.length = 0;

    const result = await manager.install(sourceDir, inspection.packageSha256, userPolicy(true));

    expect(h.errors).toEqual([]);
    expect(h.placements).toEqual([runtimeId]);
    expect(result.ghost.manifest.id).toBe(runtimeId);
    expect(result.item).toMatchObject({ runtimeId, pluginId: 'demo-plugin' });
    expect(h.prompts).toEqual([
      { initiator: 'user', origin: 'local-file', facts: 'install', ghostId: runtimeId },
    ]);
    expect(h.sequence).toEqual(['pack', 'consent', 'acquire', 'place', 'release']);
    expect(h.leaseAcquires).toBe(1);
  });

  it('用户在确认框取消时不落位', async () => {
    const h = harness();
    const manager = createManager(h.deps);
    const inspection = await manager.inspect(sourceDir);

    await expect(
      manager.install(sourceDir, inspection.packageSha256, userPolicy(false)),
    ).rejects.toMatchObject({ code: 'MUTATION_CANCELLED' });

    expect(h.placements).toEqual([]);
    expect(h.leaseAcquires).toBe(0);
  });

  it('权限变多的更新先确认再落位', async () => {
    const h = harness();
    const manager = createManager(h.deps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
      userPolicy(true),
    );
    h.prompts.length = 0;
    h.sequence.length = 0;

    currentManifest = { ...manifest('1.1.0'), slots: ['tool', 'notify'] };
    const nextSha = (await manager.inspect(sourceDir)).packageSha256;
    h.sequence.length = 0;
    await manager.install(sourceDir, nextSha, userPolicy(true));

    expect(h.prompts).toEqual([
      { initiator: 'user', origin: 'local-file', facts: 'update', ghostId: runtimeId },
    ]);
    expect(h.placements).toEqual([runtimeId, runtimeId]);
    expect(h.sequence).toEqual(['pack', 'consent', 'acquire', 'place', 'release']);
  });

  it('权限没变多的更新不弹确认、直接原位更新(存量兼容)', async () => {
    const h = harness();
    const manager = createManager(h.deps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
      userPolicy(true),
    );
    h.prompts.length = 0;
    h.sequence.length = 0;

    currentManifest = manifest('1.1.0');
    const nextSha = (await manager.inspect(sourceDir)).packageSha256;
    h.sequence.length = 0;
    const updated = await manager.install(sourceDir, nextSha, userPolicy(true));

    expect(h.prompts).toEqual([]);
    expect(h.placements).toEqual([runtimeId, runtimeId]);
    expect(updated.ghost.manifest.version).toBe('1.1.0');
    expect(h.sequence).toEqual(['pack', 'acquire', 'place', 'release']);
  });

  it('后台 sync 需要确认时 fail-closed:抛 GhostInstallConsentRequiredError,不弹窗不落位', async () => {
    const h = harness();
    const manager = createManager(h.deps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
      userPolicy(true),
    );
    h.prompts.length = 0;

    currentManifest = { ...manifest('1.1.0'), slots: ['tool', 'notify'] };
    onEvents?.([{ type: 'update', path: path.join(sourceDir, 'main.js') }]);

    await vi.waitFor(
      async () =>
        expect(await manager.list()).toMatchObject([
          {
            runtimeId,
            status: 'error',
            error: expect.stringContaining('requires user confirmation'),
            errorCode: 'CONSENT_REQUIRED',
          },
        ]),
      { timeout: 2_000 },
    );
    expect(h.errors).toHaveLength(1);
    expect(h.errors[0]).toBeInstanceOf(GhostInstallConsentRequiredError);
    expect(h.prompts).toEqual([]);
    expect(h.placements).toEqual([runtimeId]);
  });

  it('漏传策略(缺省)按后台口径 fail-closed,不可能静默落位', async () => {
    const h = harness();
    const manager = createManager(h.deps);
    const inspection = await manager.inspect(sourceDir);

    await expect(manager.install(sourceDir, inspection.packageSha256)).rejects.toBeInstanceOf(
      GhostInstallConsentRequiredError,
    );

    expect(h.placements).toEqual([]);
    expect(h.leaseAcquires).toBe(0);
  });

  it('目录级预授权开启后，后台同步遇到权限扩张自动落位（不再停在待确认）', async () => {
    const h = harness();
    const manager = createManager(h.deps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
      userPolicy(true),
    );
    expect(await manager.setAutoAcceptPermissionChanges(runtimeId, true)).toMatchObject({
      runtimeId,
      autoAcceptPermissionChanges: true,
    });
    h.prompts.length = 0;

    currentManifest = { ...manifest('1.1.0'), slots: ['tool', 'notify'] };
    await fs.promises.writeFile(
      path.join(sourceDir, 'ghost.json'),
      JSON.stringify(currentManifest),
    );
    onEvents?.([{ type: 'update', path: path.join(sourceDir, 'main.js') }]);

    await vi.waitFor(
      async () =>
        expect(await manager.list()).toMatchObject([
          { runtimeId, status: 'watching', sourceVersion: '1.1.0', installedVersion: '1.1.0' },
        ]),
      { timeout: 2_000 },
    );
    expect(h.prompts).toEqual([]);
    expect(h.errors).toHaveLength(1);
    expect(h.errors[0]).toBeInstanceOf(GhostInstallConsentRequiredError);
    expect(h.placements).toEqual([runtimeId, runtimeId]);
  });

  it('用户发起的 sync 走 prompt：取消不落位，确认后原位更新', async () => {
    const h = harness();
    const manager = createManager(h.deps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
      userPolicy(true),
    );
    currentManifest = { ...manifest('1.1.0'), slots: ['tool', 'notify'] };

    await expect(manager.syncNow(runtimeId, userPolicy(false))).rejects.toMatchObject({
      code: 'MUTATION_CANCELLED',
    });
    expect(h.placements).toEqual([runtimeId]);

    const result = await manager.syncNow(runtimeId, userPolicy(true));
    expect(result.item).toMatchObject({ runtimeId, status: 'watching', installedVersion: '1.1.0' });
    expect(h.placements).toEqual([runtimeId, runtimeId]);
    expect(h.prompts.at(-1)).toMatchObject({ facts: 'update', ghostId: runtimeId });
    expect(result.item.autoAcceptPermissionChanges).toBeUndefined();
  });

  it('目录级预授权写进登记，跨实例读回；关闭后消失', async () => {
    const h = harness();
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    const manager = createManager(h.deps);
    await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
      userPolicy(true),
    );
    await manager.setAutoAcceptPermissionChanges(runtimeId, true);

    const reloaded = createManager(h.deps);
    expect(await reloaded.list()).toMatchObject([
      { runtimeId, autoAcceptPermissionChanges: true },
    ]);

    await reloaded.setAutoAcceptPermissionChanges(runtimeId, false);
    const again = createManager(h.deps);
    expect((await again.list())[0]?.autoAcceptPermissionChanges).toBeUndefined();
  });
  it('手动同步时源码把插件 ID 改掉：拒绝，不会再装出第二份开发副本', async () => {
    const h = harness();
    const manager = createManager(h.deps);
    const runtimeId = mekaDevRuntimeId('demo-plugin');
    await manager.install(
      sourceDir,
      (await manager.inspect(sourceDir)).packageSha256,
      userPolicy(true),
    );

    currentManifest = { ...manifest('1.1.0'), id: 'other-plugin' };
    await expect(manager.syncNow(runtimeId, userPolicy(true))).rejects.toMatchObject({
      code: 'source-changed',
    });

    expect(h.placements).toEqual([runtimeId]);
    expect(await manager.list()).toHaveLength(1);
  });
});
