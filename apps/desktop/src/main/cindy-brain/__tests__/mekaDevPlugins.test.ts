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
      // 真实实现把 owner 捕获放在打包前、租约取在确认之后;单测只验这个顺序,
      // 内容由 index.ts 的 ActiveAppSession 提供,manager 不解释。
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
          // 装入成功即记录派生包内容指纹（同步幂等的判据，持久化供进程重启后使用）。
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
    // 登记表为空时不给逻辑 id（不猜、不按结构编造）。
    expect(manager.logicalPluginIdForRuntime(runtimeId)).toBeNull();
    await manager.install(sourceDir, (await manager.inspect(sourceDir)).packageSha256);
    expect(manager.runtimeIdFor('demo-plugin')).toBe(runtimeId);
    expect(manager.runtimeIdFor('missing-plugin')).toBeNull();
    // Connection audience 用的逻辑 id：runtime id 与物理实例键（`_root__*`）都要命中。
    expect(manager.logicalPluginIdForRuntime(runtimeId)).toBe('demo-plugin');
    expect(manager.logicalPluginIdForRuntime(`_root__${runtimeId}`)).toBe('demo-plugin');
    expect(manager.logicalPluginIdForRuntime(mekaDevRuntimeId('missing-plugin'))).toBeNull();
  });

  /**
   * 测试价值
   * - 生产入口与可观察结果:`MekaDevPluginManager.list()` / `syncRegistered()` 交出的条带
   *   `sourceVersion` / `installedVersion`;两者不同就是「源码已更新、运行副本还没同步」。
   * - Bug／规则依据:2026-11-18 用户报告——打包弹窗把已装 ghost 的版本当成上传版本,
   *   卡片也没有任何「源码改了但没同步」的事实。
   * - 现有覆盖缺口:既有用例只断言 runtimeId／status／源目录,没有任何版本事实。
   * - 最小失败输入:源码 `ghost.json` 改成 1.1.0 但不再触发 watcher,`list()` 必须报出漂移;
   *   走 watcher 的同一条同步链(`syncRegistered()` = 启动时的对账)必须回到一致
   *   —— 同步只由 watcher/启动对账驱动,渲染层没有手动同步入口。
   * - tier:unit(注入 fake + 临时目录,无 Electron)。
   */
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
    // beforeEach 只写了 `{}`:能装入,但读不到源码版本。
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
    // 内容未变的同步不会重装（幂等）；这里要制造一次真实更新，让 updatePackage 抛错。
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

  /**
   * 测试价值
   * - 生产入口与可观察结果：`MekaDevPluginManager.syncRegistered()`（`cindy-brain/index.ts`
   *   的 `ensureMekaDevPluginsReady` 在**每次工具调用前**调用的对账入口）在源码内容没变时
   *   必须零更新：不调 `updatePackage`/`installPackage`、不触发 `onContentReloaded`（reload
   *   会重建 panel WebView 并把在途工具调用收成 `GHOST_ASLEEP`）。旧登记没有内容指纹时
   *   只补一次，随后 3 秒节流内复用同一次对账（连打包都不再做）。
   * - Bug／规则依据：2026-11-18 用户实测——主进程日志每 3 秒一轮 `ghost updated`，P4 面板
   *   一直「正在连接…」且 `p4_status` 返回 `GHOST_ASLEEP`；根因是同步无条件 `updatePackage`。
   * - 现有覆盖缺口：既有用例只断言「内容变了必须更新」，没有「内容没变不许更新」。
   * - 最小失败输入：同一条未改动的开发副本被连续对账两次，第二次仍调 `updatePackage`。
   * - tier：unit（注入 fake + 临时目录，无 Electron）。
   */
  it('内容未变的目录对账幂等：连续 syncRegistered 不重装、不 reload，旧登记只补一次指纹', async () => {
    // 节流是 3 秒墙钟窗口；冻结 Date.now 让「第二次调用仍在节流内」成为确定事实，
    // 不依赖机器快慢（CI 负载高时一次真实打包可能就超过窗口）。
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
      // 旧登记没有内容指纹 ⇒ 只补一次更新，并把本次派生包内容指纹写进注册表。
      expect(deps.updatePackage).toHaveBeenCalledTimes(1);
      expect(deps.onContentReloaded).toHaveBeenCalledTimes(1);
      const registry = JSON.parse(await fs.promises.readFile(registryPath, 'utf8')) as {
        plugins: Array<{ syncedPackageSha256?: string }>;
      };
      const fingerprint = registry.plugins[0]!.syncedPackageSha256;
      expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);

      const packsAfterFirstSync = vi.mocked(deps.packDirectory).mock.calls.length;
      await manager.syncRegistered();
      // 3 秒节流内复用上一份对账结果：不重新打包、不重装、不 reload。
      expect(vi.mocked(deps.packDirectory).mock.calls.length).toBe(packsAfterFirstSync);
      expect(deps.updatePackage).toHaveBeenCalledTimes(1);
      expect(deps.onContentReloaded).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  /**
   * 测试价值
   * - 生产入口与可观察结果：`syncRegistered()` 的幂等判据是**派生包内容指纹**——源码内容
   *   变了才重装一次并写回新指纹；注册表里已有指纹时，进程重启后同一内容不再重装。
   * - Bug／规则依据：同上一用例（2026-11-18 每 3 秒重装一轮）；指纹必须持久化，否则每次
   *   启动后的第一次工具调用都会再重装一轮。
   * - 现有覆盖缺口：既有用例没有任何指纹并列/持久化断言。
   * - 最小失败输入：源码 `ghost.json` 改动后重建 manager 再对账，`updatePackage` 被调用。
   * - tier：unit。
   */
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
    // 装入 1 次 + 本次内容更新 1 次；下面的重建对账内容未变，不 reload。
    expect(deps.onContentReloaded).toHaveBeenCalledTimes(2);
    const after = await readFingerprint();
    expect(after).toMatch(/^[a-f0-9]{64}$/);
    expect(after).not.toBe(before);

    // 进程重启场景：同一注册表重建 manager，内容没变 ⇒ 不再重装、不再 reload。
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

    // `list()` 只完成命名空间装载;真正的迁移(装新 runtimeId → 卸 legacy → 落盘 v2)在
    // 同步链里跑,由 `scheduleSync(…, 0)` 的 debounce 触发。**不能用 `vi.waitFor` 等它**:
    // waitFor 默认只等 1000ms,而这条链要做 zip 打包 + 真实文件 IO,CI 负载机器上会超
    // (2026-09-20 实测 flake)。`syncRegistered()` 会先取消 pending 的 debounce 再 await
    // 同一条同步链,是确定性的完成信号,不依赖时序。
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

  // 回归：通用插件页只看得见物理实例键（开发副本固定落 root：`_root__<runtimeId>`），
  // 按该拼法移除时必须落到同一条登记，而不是报「未登记」。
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
    // 未变的内容会被幂等同步跳过，这里先改内容，确保 watcher 真的走到 updatePackage。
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
    // 回归:派生包曾被写入 **归一化** 清单(v2 的 slots 已被投影成运行时能力字段),
    // 于是 `validateGhostManifest` 按作者清单拒绝它,从目录加载直接报
    // 「无法生成独立开发身份:schemaVersion 2 的 slots 必须是数组」。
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
      // 装包入口(inspectDevelopmentPackage → GhostManager.inspect)对 zip 里的
      // ghost.json 跑的正是 validateGhostManifest,这里用同一道门,不放水。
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
    // 只改身份:作者声明的卡槽与能力详单原样保留,不因归一化往返而缩水。
    expect(written).toEqual({
      ...sourceManifestRaw,
      id: runtimeId,
      command: expect.stringMatching(/^demo-dev-[0-9a-f]{6}$/),
    });
    expect(zip.file(GHOST_SIGNATURE_FILE)).toBeNull();
  });

  /**
   * 测试价值
   * - 生产入口与可观察结果：`MekaDevPluginManager.install()`（Meka 插件页登记开发目录
   *   的唯一入口）在 `CINDY_MEKA_PSB_HOST` 生效时交给安装器的**派生清单**必须声明
   *   测试主机；用户可观察结果是 dev 插件请求正式 PSB 主机时被改道到测试部署并拿到
   *   企业身份 JWT。
   * - Bug／规则依据：2026-11-18 维护者需求——插件包保持正式 `mekabot.meka.pawdy.fun`、
   *   发布后不再改插件；本地验收测试部署时只由 Cindy Host 在运行时替换。声明补全与
   *   白名单见 `docs/dev-rules/plugin-security-and-authoring.md` §4.4。
   * - 现有覆盖缺口：既有用例全部在「无覆盖」下断言派生清单；没人证明覆盖时多出来的
   *   声明只出现在派生副本、正式主机保留、源目录与源清单不被污染。
   * - 最小失败输入：`mekaPsbHostOverride` 生效但派生清单缺测试主机 ⇒ 改道后的请求被
   *   白名单与身份注入双双拒绝（用户看到「目标域名不在本意识的白名单内」）。
   * - tier：unit（临时目录 + 真实 forge 打包，无 Electron）。
   */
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
      // 走真实 forge 打包,派生包内容就是生产路径会落位的那一份。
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
    // 派生副本：正式主机保留 + 测试主机追加（hosts 与 oidc inject.hosts 都补）。
    expect(network.hosts).toEqual([MEKA_PSB_HOST, MEKA_PSB_TEST_HOST]);
    expect(network.secrets[0]!.inject.hosts).toEqual([MEKA_PSB_HOST, MEKA_PSB_TEST_HOST]);
    // 源目录里的作者清单一个字节都没改（发布用的就是这一份）。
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

/**
 * 回归:第四轮上游同步的 P0 —— 确认与落位复核必须落在**同一份派生包 inspection** 上。
 *
 * 修复前 `meka-dev-plugins:install` 在**源码包**身份上求确认(原始 plugin ID + 源码内容
 * 指纹),落位前 `assertGhostInstallConsent` 却拿**派生包**身份复核(`meka-dev-*` runtime ID
 * + 整包文件 sha256),`ghostInstallConsentKey` 两个字段都对不上,于是用户确认后必然
 * `PRECONDITION_FAILED / 插件内容在确认后发生了变化`,开发目录首装根本装不上。
 *
 * 这里的 deps 复刻 `index.ts::resolveDevelopmentPackageConsent` +
 * `installDevelopmentPackage`/`updateDevelopmentPackage` 的真实两段式:
 * 在派生包 inspection 上按**策略**求确认(不持租约)→ `assertGhostInstallConsent` 复核
 * → `ownerLease.acquire()` → 落位。
 */
describe('Meka 开发目录装入确认(派生包 inspection)', () => {
  let workDir: string;
  let sourceDir: string;
  let currentManifest: GhostManifest;
  let onEvents: WatcherHostEventsHandler | null;
  /**
   * 本组用例建过的 manager：`afterEach` 要先 `suspend()` 把后台同步链排空再删 workDir。
   * 预授权开启会立刻补一轮后台同步；它还在写 `workDir/temp` 时删目录会随机 ENOTEMPTY。
   */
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
    /** 真正落位的 runtime ID(可观察结果:修复前这里会一直为空)。 */
    placements: string[];
    /** 确认框被调用的次数与事实。 */
    prompts: Array<{
      initiator: Parameters<GhostInstallConsentPrompt>[0]['initiator'];
      origin: Parameters<GhostInstallConsentPrompt>[0]['origin'];
      facts: string;
      ghostId: string;
    }>;
    /** 「打包 → 确认 → 取租约 → 落位」的顺序日志。 */
    sequence: string[];
    /** 装入实现里抛出的错误(fail-closed 的原始异常)。 */
    errors: unknown[];
    /** 已装副本(确认受体)。 */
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
    // index.ts 的两段式:确认(不持租约)→ 锁内复核 → 取租约 → 落位。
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
      // 确认之后才取 owner 租约(与 index.ts 一致)。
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

  /** 用户发起的安装:确认框只投给发起窗口,initiator 是本人,来源是本地源码目录。 */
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
    // 先排空后台同步链：setAutoAcceptPermissionChanges 会立刻补一轮后台同步，
    // 还在写 workDir/temp 时删目录会随机 ENOTEMPTY（2026-11-30 实测的 flake）。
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

    // 修复前这里会抛 PRECONDITION_FAILED,`placements` 永远为空。
    expect(h.errors).toEqual([]);
    expect(h.placements).toEqual([runtimeId]);
    expect(result.ghost.manifest.id).toBe(runtimeId);
    expect(result.item).toMatchObject({ runtimeId, pluginId: 'demo-plugin' });
    // 确认的事实来自**派生包**(runtime ID),不是源码 manifest 的原始 ID。
    expect(h.prompts).toEqual([
      { initiator: 'user', origin: 'local-file', facts: 'install', ghostId: runtimeId },
    ]);
    // 确认在取 owner 租约之前发生(等待用户时不持租约),租约覆盖落位。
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

    // 新增 notify 卡槽 = 新增权限。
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

    // 只有版本变化,权限面不变(派生的 DEV command 也按 pluginId 稳定,不构成新增)。
    currentManifest = manifest('1.1.0');
    const nextSha = (await manager.inspect(sourceDir)).packageSha256;
    h.sequence.length = 0;
    const updated = await manager.install(sourceDir, nextSha, userPolicy(true));

    expect(h.prompts).toEqual([]);
    expect(h.placements).toEqual([runtimeId, runtimeId]);
    expect(updated.ghost.manifest.version).toBe('1.1.0');
    // 不需要确认的更新仍然取租约落位,不因“没弹窗”而跳过安全绑定。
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
            // 机器可读分类：插件页据此换成「待确认新增权限」并给一次性同步入口。
            errorCode: 'CONSENT_REQUIRED',
          },
        ]),
      { timeout: 2_000 },
    );
    // 原始异常是后台口径的 fail-closed,不是静默跳过或降级落位。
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
    // `list()` 的版本漂移事实从源码目录现读，所以也把源码清单落盘。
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
    // 预授权不弹窗；第一次 `automatic` 尝试仍按 fail-closed 抛出（记在 errors 里），
    // 随后由目录级预授权重试并落位。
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
    // 预授权字段不会因为一次 install/sync 重建登记而丢失。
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

    // 源码把 id 改成另一个插件：`install()` 找不到这条登记，会当成新插件再装一份，
    // 所以 syncNow 必须先按登记的 pluginId 拦下来。
    currentManifest = { ...manifest('1.1.0'), id: 'other-plugin' };
    await expect(manager.syncNow(runtimeId, userPolicy(true))).rejects.toMatchObject({
      code: 'source-changed',
    });

    expect(h.placements).toEqual([runtimeId]);
    expect(await manager.list()).toHaveLength(1);
  });
});
