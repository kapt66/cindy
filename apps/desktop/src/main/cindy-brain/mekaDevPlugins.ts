/**
 * Meka development Plugin registry.
 *
 * The selected source directory stays the source of truth. Each accepted change
 * is packed into a temporary .cindy file and then handed to the normal atomic
 * Ghost install/update path, so development mode does not create a second
 * runtime or weaken the package validator.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import JSZip from 'jszip';

import type { MekaDevPluginErrorCode, MekaDevPluginInspection, MekaDevPluginItem } from '../../shared/mekaDevPlugin.js';
import { parsePluginStoragePart } from '../../shared/pluginIdentity.js';
import {
  GHOST_MANIFEST_FILE,
  validateGhostManifest,
  type GhostManifest,
  type GhostTrustInfo,
  type InstalledGhost,
} from '../../shared/ghost.js';
import { packGhostDir, type ForgePackResult } from './forge.js';
import type { GhostInstallConsentPrompt } from './ghostInstallConsent.js';
import { isGhostInstallConsentRequiredError } from './ghostInstallConsent.js';
import { GHOST_SIGNATURE_FILE } from './ghostSignature.js';
import {
  MEKA_PSB_HOST,
  MEKA_PSB_HOST_ENV,
  withMekaPsbHostDeclarations,
} from './mekaPsbHostOverride.js';
import type {
  WatcherHostEventsHandler,
  WatcherHostErrorHandler,
  WatcherHostSubscription,
} from '../watcher-host/WatcherHostClient.js';

const REGISTRY_VERSION = 2;
const SYNC_DEBOUNCE_MS = 350;
/**
 * `syncRegistered()` 的内存级短期节流。
 *
 * 它被 Agent 工具调用前的对账(`ensureMekaDevPluginsReady`)高频调用,而每次真正对账
 * 都要**重新打包**每个源目录(数秒级 IO)。同一进程内 3 秒内的重复调用复用上一份
 * promise/结果即可:watcher 触发的同步走独立的 `scheduleSync`/`enqueueSync`,**不**
 * 经过这里,源码变化仍然是即时的。节流不跨进程、不落盘,进程重启后的第一次对账照常
 * 完整执行(内容未变时由内容指纹判定为零更新)。
 */
const SYNC_REGISTERED_THROTTLE_MS = 3_000;

interface StoredDevPlugin {
  runtimeId: string;
  pluginId: string;
  sourceDir: string;
  /**
   * 最近一次**成功落位**的派生包内容指纹(`fingerprintPackageContents`:排序后的
   * 条目名 + 逐文件字节,规避 JSZip 的时间戳)。
   *
   * 它让目录同步按内容幂等:指纹相同 ⇒ 不重装、不 reload、不写「ghost updated」。
   * 缺省(旧 v1/v2 记录)表示还没有可信的同步事实,下一次同步照旧更新一次并写回。
   */
  syncedPackageSha256?: string;
  /**
   * 用户是否授权这个开发目录「以后自动接受权限变化」（默认关闭）。
   *
   * 打开后 watcher 同步遇到新增权限不再停下等确认，改用 `pre-authorized` 授权落位；
   * 授权只作用于 `/kv` 记录里的这一个 sourceDir，删除登记或改目录即失效。
   */
  autoAcceptPermissionChanges?: boolean;
  /** v1 开发副本曾直接占用原始 ID；迁移成功后清除此字段。 */
  legacyRuntimeId?: string;
}

/** 注册表里只认 SHA-256 十六进制;其它形状一律忽略(当作没有指纹)。 */
function isPackageFingerprint(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

interface StoredRegistry {
  version: 2;
  plugins: StoredDevPlugin[];
}

interface LiveDevPlugin extends StoredDevPlugin {
  status: MekaDevPluginItem['status'];
  error?: string;
  errorCode?: MekaDevPluginErrorCode;
  updatedAt?: number;
  sourceVersion?: string;
  installedVersion?: string;
}

/** 32 字符 Ghost ID 内保留可读原 ID 与稳定摘要；正式插件 ID 永远不被占用。 */
export function mekaDevRuntimeId(pluginId: string): string {
  const prefix = 'meka-dev-';
  const digest = crypto.createHash('sha256').update(pluginId).digest('hex').slice(0, 8);
  const readableLength = 32 - prefix.length - digest.length - 1;
  return `${prefix}${pluginId.slice(0, readableLength)}-${digest}`;
}

/**
 * 开发注册表按 runtime ID 建索引，但通用插件页只看得见物理实例键
 * （开发副本固定落 root：`_root__<runtimeId>`）。两个拼法都接受，避免把一个
 * 合法的移除请求判成「未登记」；其它形状原样返回，仍走 not-found。
 */
function mekaDevRegistryKey(id: string): string {
  const identity = parsePluginStoragePart(id);
  return identity && identity.namespace === null ? identity.ghostId : id;
}

function mekaDevCommand(command: string, runtimeId: string): string {
  const suffix = `-dev-${runtimeId.slice(-6)}`;
  return `${command.slice(0, 32 - suffix.length)}${suffix}`;
}

export type MekaDevPluginSubscribe = (
  dir: string,
  ignore: string[],
  onEvents: WatcherHostEventsHandler,
  onError: WatcherHostErrorHandler,
) => Promise<WatcherHostSubscription>;

/**
 * 开发目录装入路径**必须**显式交出的确认口径(`docs/dev-rules/plugin-security-and-authoring.md`
 * §3.1:每条装入路径都要在签名上表态,新增路径无法漏掉)。
 *
 * 交出的是**策略**,不是锁外预先算好的结论:确认要等用户回答(可能几分钟),只能在任何
 * 安装锁与 owner 租约之外求得;而落位前的复核用的是即将落位那份**派生包**的 manifest
 * 与包摘要。所以求确认的位置只能落在派生包已经生成之后——由装入实现在派生包 inspection
 * 上调用 `obtainGhostInstallConsent`,确认与复核因此使用**同一份 inspection**。
 *
 * - `{ mode: 'prompt' }` = 用户发起的安装(`meka-dev-plugins:install`):确认框只投给发起
 *   安装的那个窗口。开发目录安装只由用户在 Meka 插件页发起,所以 `initiator` 恒为 `user`;
 *   来源是与该页本地 `.cindy` 导入同口径的本地源码目录,故取 `local-file`。
 * - `{ mode: 'automatic' }` = 目录监听触发的后台同步:没有可弹窗的语境,需要确认时
 *   fail closed(抛 `GhostInstallConsentRequiredError`,旧版本继续可用),绝不静默落位。
 */
export type MekaDevPluginInstallAuthorization =
  | {
      mode: 'prompt';
      prompt: GhostInstallConsentPrompt;
      initiator: 'user';
      origin: 'local-file';
    }
  | { mode: 'automatic' }
  /**
   * 目录级预授权：只在用户对这个开发目录显式开启「以后自动接受权限变化」后使用。
   *
   * 它让 watcher 的自动同步在遇到新增权限时不再 fail closed，而是按该目录的授权落位；
   * 仍然绑定本次的事实与包摘要（落位前由 `assertGhostInstallConsent` 复核）。
   * 见 `docs/dev-rules/plugin-security-and-authoring.md` §3.1。
   */
  | { mode: 'pre-authorized'; reason: 'dev-directory-opt-in' };

/**
 * 打包**之前**捕获、落位**之前**使用的 owner 租约句柄。
 *
 * manager 不解释它的内容,只负责把「先捕获、后在真正改动运行时之前取租约」这一顺序
 * 固定下来:确认可能等用户几分钟,所以租约只能在确认之后取;而账号是否在打包/确认期间
 * 漂移,靠这份捕获值判断——`acquire()` 在 owner 已切换或正在切换账号时抛错,fail closed。
 */
export interface MekaDevPluginOwnerLease {
  /** 取得 owner 租约;owner 已漂移或正在切换账号时抛错。返回释放函数。 */
  acquire(): () => void;
}

export interface MekaDevPluginManagerDeps {
  getRegistryPath: () => string;
  getTempRoot: () => string;
  /** 在打包等异步准备之前捕获稳定 owner;句柄原样交回装入实现,manager 不解释内容。 */
  captureOwnerLease: () => MekaDevPluginOwnerLease;
  packDirectory: (sourceDir: string, options: { outputDir: string }) => Promise<ForgePackResult>;
  inspectPackage: (cindyPath: string) => Promise<{
    manifest: InstalledGhost['manifest'];
    trust: GhostTrustInfo;
  }>;
  installPackage: (
    cindyPath: string,
    authorization: MekaDevPluginInstallAuthorization,
    ownerLease: MekaDevPluginOwnerLease,
  ) => Promise<InstalledGhost>;
  updatePackage: (
    cindyPath: string,
    expectedId: string,
    authorization: MekaDevPluginInstallAuthorization,
    ownerLease: MekaDevPluginOwnerLease,
  ) => Promise<InstalledGhost>;
  uninstallPackage: (id: string) => Promise<void>;
  isInstalled: (id: string) => boolean;
  /** 已装开发副本 manifest 的版本；未安装或读不到时返回 null（不编造）。 */
  readInstalledVersion: (runtimeId: string) => string | null;
  subscribe: MekaDevPluginSubscribe;
  onContentReloaded: (id: string) => void;
  onChanged?: (items: MekaDevPluginItem[]) => void;
  /**
   * 本地测试用的 Meka PSB 主机覆盖(`mekaPsbHostOverride.ts`)：Host 主进程启动期
   * 从 `CINDY_MEKA_PSB_HOST` 解析一次后原样传入。未设置 / 被白名单拒绝时恒为 null，
   * 派生包与源目录逐字节不变。
   *
   * 生效时只改**内存里的派生清单**(install / 目录监听同步共用同一条派生路径)：
   * `network.hosts` 与 `network.secrets[].inject.hosts` 追加覆盖主机、保留正式主机。
   * 源目录、源包字节与已发布包都不动；派生副本因此多一条已批准主机，批准令牌随
   * 安装摘要变化是刻意行为（下一次同步会重新求一次确认）。
   */
  mekaPsbHostOverride?: string | null;
  log?: {
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
  };
}

/**
 * Meka development sources are authorized by the user's directory picker, not
 * by an active Agent session. The manager resolves the selected directory
 * before calling this adapter; Forge still enforces its realpath boundary and
 * the Host-managed root denylist.
 */
export function packMekaDevPluginSource(
  sourceDir: string,
  options: { outputDir: string; forbiddenRootDirs: readonly string[] },
): Promise<ForgePackResult> {
  return packGhostDir(sourceDir, {
    outputDir: options.outputDir,
    sessionWorkdir: sourceDir,
    forbiddenRootDirs: options.forbiddenRootDirs,
  });
}

export class MekaDevPluginError extends Error {
  constructor(
    readonly code:
      | 'invalid-directory'
      | 'invalid-plugin'
      | 'source-changed'
      | 'already-installed'
      | 'source-conflict'
      | 'not-found'
      | 'internal',
    message: string,
  ) {
    super(message);
    this.name = 'MekaDevPluginError';
  }
}

export class MekaDevPluginManager {
  private registryPath: string | null = null;
  private records = new Map<string, LiveDevPlugin>();
  private subscriptions = new Map<string, WatcherHostSubscription>();
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private syncChains = new Map<string, Promise<void>>();
  private namespaceChain: Promise<void> = Promise.resolve();
  /** 见 `SYNC_REGISTERED_THROTTLE_MS`:短期复用同一次对账。 */
  private syncRegisteredThrottle: { at: number; promise: Promise<MekaDevPluginItem[]> } | null =
    null;

  constructor(private readonly deps: MekaDevPluginManagerDeps) {}

  /** Resolve a source/plugin id to its currently registered development runtime. */
  runtimeIdFor(pluginId: string): string | null {
    for (const record of this.records.values()) {
      if (record.pluginId === pluginId) return record.runtimeId;
    }
    return null;
  }

  pluginIdFor(runtimeId: string): string | null {
    return this.records.get(runtimeId)?.pluginId ?? null;
  }

  /**
   * 把开发副本的物理 runtime id（或 `_root__<runtimeId>` 实例键）映射回
   * **逻辑插件 id**。只读内存登记表——同步、无 IO、不触发对账/打包。
   *
   * 消费者是 `connectionAudienceResolver` 的 Meka 开发安装签发基座：开发安装的 audience
   * 必须是 `<orgSlug>:<逻辑插件 id>`（PSB 侧按 `xd:meka-submit` 配置），不能是物理
   * runtime id。未登记 / 注册表尚未加载时返回 null，resolver 直接拒绝（结构解析只用于
   * 拒绝日志的佐证，不再据此签发）；非 dev 实例不会调用它。
   */
  logicalPluginIdForRuntime(runtimeId: string): string | null {
    return this.records.get(mekaDevRegistryKey(runtimeId))?.pluginId ?? null;
  }

  /**
   * 开发副本的已落位包指纹。只给「非打包开发宿主」的 Meka 批次批准做来源绑定：
   * 审批时把本次安装的 runtime 与登记指纹绑定，写入后每次执行都会复核同一实例
   * 仍是这份包；正式打包版不会调用（`app.isPackaged` 为 false 是前提）。
   */
  developmentPackageIdentity(runtimeId: string): { pluginId: string; packageSha256: string } | null {
    const record = this.records.get(mekaDevRegistryKey(runtimeId));
    if (!record || !record.syncedPackageSha256) return null;
    return { pluginId: record.pluginId, packageSha256: record.syncedPackageSha256 };
  }

  async list(): Promise<MekaDevPluginItem[]> {
    await this.ensureNamespace();
    // 版本漂移提示要的是「源码现在是什么」与「运行的是什么」两份事实;两者都读不到时
    // 字段保持省略。读源码清单是每页一次的小读取,不是热路径轮询(见工程约定 §8)。
    await this.resolveAllVersions();
    return this.snapshot();
  }

  /**
   * Restore watchers and reconcile every registered source before it is used.
   *
   * 对账按**内容指纹**幂等(未变不重装),并且 3 秒内的重复调用复用同一次对账
   * (`SYNC_REGISTERED_THROTTLE_MS`):这一步会被 Agent 工具调用前的
   * `ensureMekaDevPluginsReady` 高频触发,不能每次都重新打包。目录变化仍由 watcher
   * 的 debounce 链即时同步,不经过本入口。失败不缓存:下一次调用会重新对账。
   */
  async syncRegistered(): Promise<MekaDevPluginItem[]> {
    const now = Date.now();
    const throttle = this.syncRegisteredThrottle;
    if (throttle && now - throttle.at < SYNC_REGISTERED_THROTTLE_MS) return throttle.promise;
    const entry: { at: number; promise: Promise<MekaDevPluginItem[]> } = {
      at: now,
      promise: this.reconcileRegistered(),
    };
    // 失败不缓存：清掉本节流记录，下一次调用必须重新完整对账。
    entry.promise = entry.promise.catch((error) => {
      if (this.syncRegisteredThrottle === entry) this.syncRegisteredThrottle = null;
      throw error;
    });
    this.syncRegisteredThrottle = entry;
    return entry.promise;
  }

  /** 真正的一次对账:取消 pending debounce,逐源重跑同步链。 */
  private async reconcileRegistered(): Promise<MekaDevPluginItem[]> {
    await this.ensureNamespace();
    const syncs: Promise<void>[] = [];
    for (const id of this.records.keys()) {
      const timer = this.debounceTimers.get(id);
      if (timer) clearTimeout(timer);
      this.debounceTimers.delete(id);
      syncs.push(this.enqueueSync(id));
    }
    await Promise.all(syncs);
    await this.resolveAllVersions();
    return this.snapshot();
  }

  async inspect(sourceDir: string): Promise<MekaDevPluginInspection> {
    const realSourceDir = await this.resolveSourceDir(sourceDir);
    return this.withPackedDirectory(realSourceDir, async (packed) => {
      const inspected = await this.deps.inspectPackage(packed.cindyPath);
      return {
        sourceDir: realSourceDir,
        manifest: inspected.manifest,
        trust: inspected.trust,
        packageSha256: await this.fingerprintPackageContents(packed.cindyPath),
      };
    });
  }

  /**
   * 用户发起的开发目录安装。
   *
   * `authorization` 是上游强制安装确认门(`ghostInstallConsent.ts`)在本通道上的口径:
   * 用户发起的安装传 prompt 策略(确认由发起窗口在**派生包** inspection 上求得),目录监听
   * 触发的同步传 `{ mode: 'automatic' }`。缺省值取 `automatic` —— 与后台同步同口径,需要
   * 确认时 fail closed:**漏传不可能变成静默落位**,只会报「需要用户确认」。
   */
  async install(
    sourceDir: string,
    expectedPackageSha256: string,
    authorization: MekaDevPluginInstallAuthorization = { mode: 'automatic' },
  ): Promise<{ ghost: InstalledGhost; item: MekaDevPluginItem }> {
    // 先于任何 await 捕获 owner:打包与确认都不持租约,租约只能在落位前取,账号是否
    // 在打包/确认期间漂移全靠这份捕获值在 `acquire()` 时判定(fail closed)。
    const ownerLease = this.deps.captureOwnerLease();
    await this.ensureNamespace();
    const realSourceDir = await this.resolveSourceDir(sourceDir);
    return this.withPackedDirectory(realSourceDir, async (packed) => {
      const inspected = await this.deps.inspectPackage(packed.cindyPath);
      const packageSha256 = await this.fingerprintPackageContents(packed.cindyPath);
      if (packageSha256 !== expectedPackageSha256) {
        throw new MekaDevPluginError(
          'source-changed',
          '开发目录在确认后发生了变化，请重新选择并确认',
        );
      }
      const pluginId = inspected.manifest.id;
      const runtimeId = mekaDevRuntimeId(pluginId);
      const existingRecord = [...this.records.values()].find(
        (record) => record.pluginId === pluginId,
      );
      if (existingRecord && existingRecord.sourceDir !== realSourceDir) {
        throw new MekaDevPluginError('source-conflict', `插件 ${pluginId} 已绑定到另一个开发目录`);
      }
      if (!existingRecord && this.deps.isInstalled(runtimeId)) {
        throw new MekaDevPluginError(
          'already-installed',
          `开发运行时 ID ${runtimeId} 已被其它插件占用`,
        );
      }

      const developmentPackage = await this.createDevelopmentPackage(
        packed,
        runtimeId,
        path.dirname(packed.cindyPath),
      );
      // 装入成功后把**派生包内容指纹**写进登记:下一次目录同步内容未变时据此判零更新。
      const syncedPackageSha256 = await this.fingerprintPackageContents(
        developmentPackage.cindyPath,
      );
      const ghost =
        existingRecord && this.deps.isInstalled(runtimeId)
          ? await this.deps.updatePackage(
              developmentPackage.cindyPath,
              runtimeId,
              authorization,
              ownerLease,
            )
          : await this.deps.installPackage(
              developmentPackage.cindyPath,
              authorization,
              ownerLease,
            );
      const record: LiveDevPlugin = {
        runtimeId,
        pluginId,
        sourceDir: realSourceDir,
        status: 'watching',
        updatedAt: Date.now(),
        sourceVersion: packed.manifest.version,
        installedVersion: ghost.manifest.version,
        syncedPackageSha256,
        ...(existingRecord?.legacyRuntimeId
          ? { legacyRuntimeId: existingRecord.legacyRuntimeId }
          : {}),
        // 重新登记/手动同步不能把用户对这个目录的授权丢掉。
        ...(existingRecord?.autoAcceptPermissionChanges
          ? { autoAcceptPermissionChanges: true }
          : {}),
      };
      this.records.set(runtimeId, record);
      await this.persistRegistry();
      if (record.legacyRuntimeId) {
        try {
          await this.deps.uninstallPackage(record.legacyRuntimeId);
          delete record.legacyRuntimeId;
          await this.persistRegistry();
        } catch (error) {
          this.deps.log?.warn('legacy Meka development Plugin cleanup deferred', {
            runtimeId,
            legacyRuntimeId: record.legacyRuntimeId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      await this.watch(record);
      this.deps.onContentReloaded(runtimeId);
      this.emitChanged();
      this.deps.log?.info('Meka development Plugin installed', {
        runtimeId,
        pluginId,
        sourceDir: realSourceDir,
      });
      return { ghost, item: this.toItem(record) };
    });
  }

  async remove(runtimeId: string): Promise<void> {
    await this.ensureNamespace();
    const record = this.records.get(mekaDevRegistryKey(runtimeId));
    if (!record) {
      throw new MekaDevPluginError('not-found', `开发插件 ${runtimeId} 未登记`);
    }
    const id = record.runtimeId;
    await this.stopWatching(id);
    try {
      await this.deps.uninstallPackage(id);
    } catch (error) {
      await this.watch(record).catch(() => undefined);
      throw error;
    }
    this.records.delete(id);
    await this.persistRegistry();
    this.emitChanged();
    this.deps.log?.info('Meka development Plugin removed', {
      runtimeId: id,
      pluginId: record.pluginId,
    });
  }

  /**
   * Build a distributable package from the original source identity.
   *
   * Development runtime IDs and command aliases are host-only derivations and
   * must never leak into a package saved locally or published to MCPRouter.
   */
  async package(runtimeId: string): Promise<{
    bytes: Buffer;
    manifest: GhostManifest;
  }> {
    await this.ensureNamespace();
    const record = this.records.get(runtimeId);
    if (!record) {
      throw new MekaDevPluginError('not-found', `开发插件 ${runtimeId} 未登记`);
    }
    return this.withPackedDirectory(record.sourceDir, async (packed) => {
      if (packed.manifest.id !== record.pluginId) {
        throw new MekaDevPluginError(
          'invalid-plugin',
          `开发目录的插件 ID 已从 ${record.pluginId} 改为 ${packed.manifest.id}；请移除后重新登记`,
        );
      }
      return {
        bytes: await fs.promises.readFile(packed.cindyPath),
        manifest: packed.manifest,
      };
    });
  }

  private async ensureNamespace(): Promise<void> {
    const nextPath = path.resolve(this.deps.getRegistryPath());
    this.namespaceChain = this.namespaceChain
      .catch(() => undefined)
      .then(async () => {
        if (this.registryPath === nextPath) return;
        await this.stopAllWatchers();
        this.registryPath = nextPath;
        this.records = await this.readRegistry(nextPath);
        for (const record of this.records.values()) {
          await this.watch(record).catch((error) => {
            this.markError(record.runtimeId, error);
          });
          this.scheduleSync(record.runtimeId, 0);
        }
        this.emitChanged();
      });
    return this.namespaceChain;
  }

  private async readRegistry(registryPath: string): Promise<Map<string, LiveDevPlugin>> {
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.promises.readFile(registryPath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
      this.deps.log?.warn('Meka development Plugin registry unreadable', {
        registryPath,
        error: error instanceof Error ? error.message : String(error),
      });
      return new Map();
    }
    if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { plugins?: unknown }).plugins)) {
      this.deps.log?.warn('Meka development Plugin registry ignored: invalid shape', {
        registryPath,
      });
      return new Map();
    }
    const version = (raw as { version?: unknown }).version;
    if (version !== 1 && version !== REGISTRY_VERSION) {
      this.deps.log?.warn('Meka development Plugin registry ignored: unsupported version', {
        registryPath,
        version,
      });
      return new Map();
    }
    const records = new Map<string, LiveDevPlugin>();
    for (const value of (raw as { plugins: unknown[] }).plugins) {
      if (!value || typeof value !== 'object') continue;
      const candidate = value as Record<string, unknown>;
      if (typeof candidate.sourceDir !== 'string' || !path.isAbsolute(candidate.sourceDir)) {
        continue;
      }
      if (version === 1) {
        if (typeof candidate.id !== 'string') continue;
        const runtimeId = mekaDevRuntimeId(candidate.id);
        records.set(runtimeId, {
          runtimeId,
          pluginId: candidate.id,
          sourceDir: path.resolve(candidate.sourceDir),
          legacyRuntimeId: candidate.id,
          status: 'watching',
        });
        continue;
      }
      if (
        typeof candidate.runtimeId !== 'string' ||
        typeof candidate.pluginId !== 'string' ||
        candidate.runtimeId !== mekaDevRuntimeId(candidate.pluginId)
      ) {
        continue;
      }
      records.set(candidate.runtimeId, {
        runtimeId: candidate.runtimeId,
        pluginId: candidate.pluginId,
        sourceDir: path.resolve(candidate.sourceDir),
        ...(isPackageFingerprint(candidate.syncedPackageSha256)
          ? { syncedPackageSha256: candidate.syncedPackageSha256 }
          : {}),
        ...(typeof candidate.legacyRuntimeId === 'string'
          ? { legacyRuntimeId: candidate.legacyRuntimeId }
          : {}),
        ...(candidate.autoAcceptPermissionChanges === true
          ? { autoAcceptPermissionChanges: true }
          : {}),
        status: 'watching',
      });
    }
    return records;
  }

  private async persistRegistry(): Promise<void> {
    if (!this.registryPath) return;
    const registry: StoredRegistry = {
      version: REGISTRY_VERSION,
      plugins: [...this.records.values()]
        .map(({ runtimeId, pluginId, sourceDir, syncedPackageSha256, legacyRuntimeId, autoAcceptPermissionChanges }) => ({
          runtimeId,
          pluginId,
          sourceDir,
          ...(syncedPackageSha256 ? { syncedPackageSha256 } : {}),
          ...(legacyRuntimeId ? { legacyRuntimeId } : {}),
          ...(autoAcceptPermissionChanges ? { autoAcceptPermissionChanges: true } : {}),
        }))
        .sort((a, b) => a.runtimeId.localeCompare(b.runtimeId)),
    };
    await fs.promises.mkdir(path.dirname(this.registryPath), { recursive: true });
    const tempPath = `${this.registryPath}.tmp-${process.pid}-${Date.now()}`;
    try {
      await fs.promises.writeFile(tempPath, `${JSON.stringify(registry, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });
      await fs.promises.rename(tempPath, this.registryPath);
    } finally {
      await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
    }
  }

  private async resolveSourceDir(sourceDir: string): Promise<string> {
    if (typeof sourceDir !== 'string' || !path.isAbsolute(sourceDir)) {
      throw new MekaDevPluginError('invalid-directory', '请选择插件目录');
    }
    let realSourceDir: string;
    try {
      realSourceDir = await fs.promises.realpath(path.resolve(sourceDir));
      const stat = await fs.promises.stat(realSourceDir);
      if (!stat.isDirectory()) throw new Error('not a directory');
    } catch (error) {
      throw new MekaDevPluginError(
        'invalid-directory',
        `插件目录不可用：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (realSourceDir === path.parse(realSourceDir).root) {
      throw new MekaDevPluginError('invalid-directory', '不能把磁盘根目录登记为开发插件');
    }
    return realSourceDir;
  }

  private async withPackedDirectory<T>(
    sourceDir: string,
    consume: (packed: Extract<ForgePackResult, { ok: true }>) => Promise<T>,
  ): Promise<T> {
    await fs.promises.mkdir(this.deps.getTempRoot(), { recursive: true });
    const tempDir = await fs.promises.mkdtemp(
      path.join(this.deps.getTempRoot(), 'meka-dev-plugin-'),
    );
    try {
      const packed = await this.deps.packDirectory(sourceDir, { outputDir: tempDir });
      if (!packed.ok) {
        throw new MekaDevPluginError('invalid-plugin', packed.message);
      }
      return await consume(packed);
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async createDevelopmentPackage(
    packed: Extract<ForgePackResult, { ok: true }>,
    runtimeId: string,
    outputDir: string,
  ): Promise<Extract<ForgePackResult, { ok: true }>> {
    try {
      // 从 pack 结果内存里的字节装载,不从 cindyPath 回读(forge.ts 的不变量):
      // 源码目录可被并发改写,只有 `buf` 与刚校验过的那一份快照逐字节一致。
      const zip = await JSZip.loadAsync(packed.buf);
      const manifestEntry = zip.file(GHOST_MANIFEST_FILE);
      if (!manifestEntry) {
        throw new MekaDevPluginError(
          'invalid-plugin',
          `生成开发插件包失败：源码包缺少 ${GHOST_MANIFEST_FILE}`,
        );
      }
      // 派生包必须携带**作者格式**清单。`packed.manifest` 是 Host 归一化后的运行时
      // 模型(v2 的 `slots` 已被投影成 `tools` / `panel` / `notify` 等直接字段),拿它
      // 当作者清单再校验会因缺 `slots` 被拒("schemaVersion 2 的 slots 必须是数组"),
      // 装包入口也读不懂。forge 写进 zip 的 `ghost.json` 就是作者格式的那一份内存快照,
      // 这里只叠加 Host 派生的身份字段 —— 与正式打包保留作者字节同一口径,作者的卡槽与
      // 能力详单不因归一化往返而缩水。
      const sourceManifest = JSON.parse(await manifestEntry.async('text')) as Record<string, unknown>;
      const derivedManifest: Record<string, unknown> = {
        ...sourceManifest,
        id: runtimeId,
        ...(packed.manifest.command
          ? { command: mekaDevCommand(packed.manifest.command, runtimeId) }
          : {}),
      };
      /**
       * Meka PSB 测试主机覆盖（`mekaPsbHostOverride.ts`）：
       * 只在启动期环境变量显式开启、且插件真的声明了正式 PSB 主机时，给**内存里的
       * 派生清单**追加测试主机（`network.hosts` 与所有 `network.secrets[].inject.hosts`，
       * 正式主机原样保留）。源目录与已发布包不动；其它插件原样。
       * 派生副本因此比源码多一条已批准网络主机 → 首次开启覆盖后的同步会在更新确认里出现
       * 该新增权限，派生包摘要与已批准记录也随之与源码不同——这是刻意登记的 dev-only
       * 副作用，未设置变量时不存在。
       */
      const psbOverride = withMekaPsbHostDeclarations(
        derivedManifest,
        this.deps.mekaPsbHostOverride ?? null,
      );
      if (psbOverride) {
        this.deps.log?.info('Meka development Plugin manifest extends PSB test host', {
          runtimeId,
          pluginId: packed.manifest.id,
          addedHosts: psbOverride.addedHosts,
          addedInjectHosts: psbOverride.addedInjectHosts,
          reason: `${MEKA_PSB_HOST_ENV} is set: requests to ${MEKA_PSB_HOST} are rewritten to the test host at runtime, so the derived manifest declares one extra approved host`,
        });
      }
      const developmentManifest = psbOverride?.manifest ?? derivedManifest;
      const validated = validateGhostManifest(developmentManifest);
      if (!validated.ok) {
        throw new MekaDevPluginError('invalid-plugin', `无法生成独立开发身份：${validated.reason}`);
      }
      zip.file(GHOST_MANIFEST_FILE, `${JSON.stringify(developmentManifest, null, 2)}\n`);
      // Host 派生 runtime id / command 后，源码包签名不再对应实际字节。
      // 源码快照已在改写前通过 GhostManager.inspect；派生包必须移除失效签名，
      // 再由安装入口按未签名开发快照重新做完整包校验，不能携带一份必然失真的信任声明。
      zip.remove(GHOST_SIGNATURE_FILE);
      const cindyPath = path.join(
        outputDir,
        `${validated.manifest.id}-${validated.manifest.version}.cindy`,
      );
      // 派生包的真实字节:与落盘内容同一份,作为 ForgePackResult.buf 交给调用方。
      const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      await fs.promises.writeFile(cindyPath, buf);
      return {
        ok: true,
        cindyPath,
        manifest: validated.manifest,
        buf,
      };
    } catch (error) {
      if (error instanceof MekaDevPluginError) throw error;
      throw new MekaDevPluginError(
        'invalid-plugin',
        `生成开发插件包失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * JSZip writes per-entry timestamps, so hashing the generated archive bytes
   * would reject an unchanged directory after a second pack. Bind approval to
   * the sorted entry names and exact entry bytes instead.
   */
  private async fingerprintPackageContents(cindyPath: string): Promise<string> {
    const zip = await JSZip.loadAsync(await fs.promises.readFile(cindyPath));
    const entries = Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .sort((a, b) => a.name.localeCompare(b.name));
    const fingerprint = await Promise.all(
      entries.map(async (entry) => [
        entry.name,
        crypto
          .createHash('sha256')
          .update(await entry.async('nodebuffer'))
          .digest('hex'),
      ]),
    );
    return crypto.createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
  }

  private async resolveAllVersions(): Promise<void> {
    await Promise.all([...this.records.values()].map((record) => this.resolveVersions(record)));
  }

  /** 刷新一条开发副本的「源码版本 / 运行版本」事实;读不到就省略对应字段。 */
  private async resolveVersions(record: LiveDevPlugin): Promise<void> {
    const sourceVersion = await this.readSourceVersion(record.sourceDir);
    const installedVersion = this.deps.readInstalledVersion(record.runtimeId);
    if (sourceVersion) record.sourceVersion = sourceVersion;
    else delete record.sourceVersion;
    if (installedVersion) record.installedVersion = installedVersion;
    else delete record.installedVersion;
  }

  /**
   * 直接读源码 `ghost.json` 的 `version`。
   *
   * 只服务界面上的版本事实展示,不参与装入、打包或 manifest 校验判定;源码可能是作者
   * 格式(v2 `slots`),这里只取一个字符串字段。任何读取或解析失败都返回 null,
   * 由调用方省略字段——不用已装版本或占位值冒充源码版本。
   */
  private async readSourceVersion(sourceDir: string): Promise<string | null> {
    try {
      const raw: unknown = JSON.parse(
        await fs.promises.readFile(path.join(sourceDir, GHOST_MANIFEST_FILE), 'utf8'),
      );
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const version = (raw as { version?: unknown }).version;
      return typeof version === 'string' && version.trim() ? version.trim() : null;
    } catch {
      return null;
    }
  }

  private async watch(record: LiveDevPlugin): Promise<void> {
    const current = this.subscriptions.get(record.runtimeId);
    if (current) return;
    const ignore = [
      path.join(record.sourceDir, '.git'),
      path.join(record.sourceDir, 'node_modules'),
    ];
    const subscription = await this.deps.subscribe(
      record.sourceDir,
      ignore,
      (events) => {
        if (
          events.some(
            (event) =>
              !event.path.toLowerCase().endsWith('.cindy') &&
              !event.path.toLowerCase().endsWith('.tmp'),
          )
        ) {
          this.scheduleSync(record.runtimeId);
        }
      },
      (message) => {
        this.markError(record.runtimeId, new Error(message));
      },
    );
    if (!this.records.has(record.runtimeId)) {
      await subscription.unsubscribe().catch(() => undefined);
      return;
    }
    this.subscriptions.set(record.runtimeId, subscription);
  }

  private scheduleSync(id: string, delay = SYNC_DEBOUNCE_MS): void {
    const previous = this.debounceTimers.get(id);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      this.debounceTimers.delete(id);
      void this.enqueueSync(id);
    }, delay);
    timer.unref?.();
    this.debounceTimers.set(id, timer);
  }

  private enqueueSync(id: string): Promise<void> {
    const previousChain = this.syncChains.get(id) ?? Promise.resolve();
    const chain = previousChain
      .then(() => this.sync(id))
      .catch((error) => this.markError(id, error))
      .finally(() => {
        if (this.syncChains.get(id) === chain) this.syncChains.delete(id);
      });
    this.syncChains.set(id, chain);
    return chain;
  }

  private async sync(runtimeId: string): Promise<void> {
    const record = this.records.get(runtimeId);
    if (!record) return;
    // 与 install 同口径:打包前捕获 owner,落位前取租约;后台同步需要用户确认时
    // 由自动策略抛错(这里不弹窗),整条同步标记为错误、旧快照继续可用。
    const ownerLease = this.deps.captureOwnerLease();
    record.status = 'syncing';
    delete record.error;
    this.emitChanged();
    /** 本次是否真的重装了运行时(= 内容变了);只有它才允许 reload 可见界面。 */
    let installedContentChanged = false;
    await this.withPackedDirectory(record.sourceDir, async (packed) => {
      if (packed.manifest.id !== record.pluginId) {
        throw new MekaDevPluginError(
          'source-conflict',
          `开发目录的插件 ID 已从 ${record.pluginId} 改为 ${packed.manifest.id}；请移除后重新登记`,
        );
      }
      const developmentPackage = await this.createDevelopmentPackage(
        packed,
        runtimeId,
        path.dirname(packed.cindyPath),
      );
      /**
       * 幂等判据(2026-11-18 修复「每 3 秒重装一轮、面板永远正在连接」):
       * 指纹按**派生包条目名 + 逐文件字节**计算(规避 JSZip 时间戳),与登记里上次
       * 成功落位的指纹比较。相同且开发副本确实在装 ⇒ 这次源码没有变化:不调用
       * updatePackage/installPackage、不写「ghost updated」、不触发内容 reload(那会
       * 重建 panel WebView 并把在途工具调用收成 GHOST_ASLEEP),只刷新状态与事实。
       */
      const syncedPackageSha256 = await this.fingerprintPackageContents(
        developmentPackage.cindyPath,
      );
      record.sourceVersion = packed.manifest.version;
      if (
        record.syncedPackageSha256 === syncedPackageSha256 &&
        this.deps.isInstalled(runtimeId)
      ) {
        const installedVersion = this.deps.readInstalledVersion(runtimeId);
        if (installedVersion) record.installedVersion = installedVersion;
        return;
      }
      // 同步成功后源码版本与运行版本一致,漂移提示据此消失(不额外轮询)。
      const applyPackage = (policy: MekaDevPluginInstallAuthorization) => (
        this.deps.isInstalled(runtimeId)
          ? this.deps.updatePackage(developmentPackage.cindyPath, runtimeId, policy, ownerLease)
          : this.deps.installPackage(developmentPackage.cindyPath, policy, ownerLease)
      );
      let installed: InstalledGhost;
      try {
        installed = await applyPackage({ mode: 'automatic' });
      } catch (error) {
        // 后台同步遇到「更新新增权限」：默认 fail closed（旧版本继续跑），
        // 只有用户显式授权过这个开发目录自动接受权限变化时，才按目录级预授权落位。
        if (!isGhostInstallConsentRequiredError(error) || record.autoAcceptPermissionChanges !== true) {
          throw error;
        }
        this.deps.log?.info('Meka development Plugin auto-accepts permission expansion', {
          runtimeId,
          pluginId: record.pluginId,
          sourceDir: record.sourceDir,
          addedPermissions: error.facts.kind === 'update' ? error.facts.added.map((item) => item.key) : ['install'],
        });
        installed = await applyPackage({ mode: 'pre-authorized', reason: 'dev-directory-opt-in' });
      }
      installedContentChanged = true;
      record.installedVersion = installed.manifest.version;
      if (record.legacyRuntimeId) {
        await this.deps.uninstallPackage(record.legacyRuntimeId);
        delete record.legacyRuntimeId;
      }
      // 只有真正落位过才写盘:记录本次内容指纹(旧记录没有指纹,这里同时是补齐)。
      record.syncedPackageSha256 = syncedPackageSha256;
      await this.persistRegistry();
    });
    record.status = 'watching';
    record.updatedAt = Date.now();
    delete record.error;
    delete record.errorCode;
    if (installedContentChanged) this.deps.onContentReloaded(runtimeId);
    this.emitChanged();
  }

  private markError(id: string, error: unknown): void {
    const record = this.records.get(id);
    if (!record) return;
    record.status = 'error';
    record.error = error instanceof Error ? error.message : String(error);
    // 后台同步被权限确认挡住不是内容错误：watcher 永远不会自行成功，插件页要据此
    // 换成「待确认新增权限」并给一次性同步入口，而不是只显示一行「同步失败」。
    if (isGhostInstallConsentRequiredError(error)) record.errorCode = 'CONSENT_REQUIRED';
    else delete record.errorCode;
    this.emitChanged();
    this.deps.log?.warn('Meka development Plugin sync failed', {
      runtimeId: id,
      pluginId: record.pluginId,
      sourceDir: record.sourceDir,
      error: record.error,
    });
  }

  private async stopWatching(id: string): Promise<void> {
    const timer = this.debounceTimers.get(id);
    if (timer) clearTimeout(timer);
    this.debounceTimers.delete(id);
    const subscription = this.subscriptions.get(id);
    this.subscriptions.delete(id);
    await subscription?.unsubscribe().catch(() => undefined);
    // unsubscribe() may flush one final watcher callback. Clear any debounce it
    // scheduled, then drain the already-running/queued sync chain before the
    // caller uninstalls the runtime. This makes removal the final mutation and
    // prevents an in-flight sync from reinstalling an orphaned development copy.
    const trailingTimer = this.debounceTimers.get(id);
    if (trailingTimer) clearTimeout(trailingTimer);
    this.debounceTimers.delete(id);
    await this.syncChains.get(id);
  }

  private async stopAllWatchers(): Promise<void> {
    await Promise.all([...this.records.keys()].map((id) => this.stopWatching(id)));
    await Promise.allSettled(this.syncChains.values());
    this.syncChains.clear();
  }

  private snapshot(): MekaDevPluginItem[] {
    return [...this.records.values()]
      .map((record) => this.toItem(record))
      .sort((a, b) => a.runtimeId.localeCompare(b.runtimeId));
  }

  private toItem(record: LiveDevPlugin): MekaDevPluginItem {
    return {
      runtimeId: record.runtimeId,
      pluginId: record.pluginId,
      sourceDir: record.sourceDir,
      status: record.status,
      ...(record.error ? { error: record.error } : {}),
      ...(record.errorCode ? { errorCode: record.errorCode } : {}),
      ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
      ...(record.sourceVersion ? { sourceVersion: record.sourceVersion } : {}),
      ...(record.installedVersion ? { installedVersion: record.installedVersion } : {}),
      ...(record.autoAcceptPermissionChanges ? { autoAcceptPermissionChanges: true } : {}),
    };
  }

  /**
   * 用户手动触发一次同步（插件页「确认新增权限并同步」）。
   *
   * 与 watcher 的自动同步只有授权策略不同：这里走 `prompt`，用户在弹出的确认框里
   * 看到新增了哪些权限，点过才落位。复用 `install()` 的完整通道（它会按 pluginId
   * 找回同一条登记并就地 update），源码指纹在这里现算；打包期间源码又变了会被
   * `install()` 以 `source-changed` 拒绝，而不是把旧确认用在新内容上。
   */
  async syncNow(
    runtimeId: string,
    authorization: MekaDevPluginInstallAuthorization,
  ): Promise<{ ghost: InstalledGhost; item: MekaDevPluginItem }> {
    await this.ensureNamespace();
    const record = this.records.get(mekaDevRegistryKey(runtimeId));
    if (!record) {
      throw new MekaDevPluginError('not-found', `开发插件 ${runtimeId} 未登记`);
    }
    const inspected = await this.inspect(record.sourceDir);
    // 与后台同步同口径：源码把插件 ID 改掉时必须失败，否则 `install()` 找不到这条登记
    // 就会当成新插件**再装一份**开发副本（两个 meka-dev-* 并存，用户看到两个同名卡）。
    if (inspected.manifest.id !== record.pluginId) {
      throw new MekaDevPluginError(
        'source-changed',
        `开发目录的插件 ID 已从 ${record.pluginId} 改为 ${inspected.manifest.id}：改回原 ID，或先移除登记再重新加载`,
      );
    }
    return this.install(record.sourceDir, inspected.packageSha256, authorization);
  }

  /**
   * 设置「这个开发目录的权限变化是否自动接受」。
   *
   * 开启时立刻补一轮**后台**同步（与 watcher 同一条路径：automatic，遇到新增权限时按
   * 预授权落位）。原因：watcher 只在内容变化时同步，用户刚授权那一刻没有新内容，
   * 不补这一轮就会一直停在「待确认」。补的是后台路径而不是 `syncNow()`，所以不会
   * 再开一个确认框，也不会和用户手动点的「同步」抢同一次落位。
   *
   * 授权只作用于这一条登记（sourceDir 固定），删除登记即失效。
   */
  async setAutoAcceptPermissionChanges(
    runtimeId: string,
    enabled: boolean,
  ): Promise<MekaDevPluginItem> {
    await this.ensureNamespace();
    const record = this.records.get(mekaDevRegistryKey(runtimeId));
    if (!record) {
      throw new MekaDevPluginError('not-found', `开发插件 ${runtimeId} 未登记`);
    }
    if (enabled) record.autoAcceptPermissionChanges = true;
    else delete record.autoAcceptPermissionChanges;
    await this.persistRegistry();
    this.emitChanged();
    if (enabled) this.scheduleSync(record.runtimeId, 0);
    this.deps.log?.info('Meka development Plugin auto-accept permission changes updated', {
      runtimeId: record.runtimeId,
      pluginId: record.pluginId,
      enabled,
    });
    return this.toItem(record);
  }

  private emitChanged(): void {
    this.deps.onChanged?.(this.snapshot());
  }

  /**
   * Stop every old-owner watcher before the application commits a new data
   * owner. The next list/install call reloads the new owner's registry.
   */
  async suspend(): Promise<void> {
    this.namespaceChain = this.namespaceChain
      .catch(() => undefined)
      .then(async () => {
        await this.stopAllWatchers();
        this.registryPath = null;
        this.records.clear();
        // 换 owner 后的下一次对账必须重新读新 owner 的注册表,不能复用旧 owner 的
        // 节流结果(那会把旧 owner 的开发副本当成新 owner 的对账结论)。
        this.syncRegisteredThrottle = null;
        this.emitChanged();
      });
    await this.namespaceChain;
  }
}
