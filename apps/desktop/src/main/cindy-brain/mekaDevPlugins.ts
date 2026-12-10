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
const SYNC_REGISTERED_THROTTLE_MS = 3_000;

interface StoredDevPlugin {
  runtimeId: string;
  pluginId: string;
  sourceDir: string;
  syncedPackageSha256?: string;
  autoAcceptPermissionChanges?: boolean;
  legacyRuntimeId?: string;
}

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

export function mekaDevRuntimeId(pluginId: string): string {
  const prefix = 'meka-dev-';
  const digest = crypto.createHash('sha256').update(pluginId).digest('hex').slice(0, 8);
  const readableLength = 32 - prefix.length - digest.length - 1;
  return `${prefix}${pluginId.slice(0, readableLength)}-${digest}`;
}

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

export type MekaDevPluginInstallAuthorization =
  | {
      mode: 'prompt';
      prompt: GhostInstallConsentPrompt;
      initiator: 'user';
      origin: 'local-file';
    }
  | { mode: 'automatic' }
  | { mode: 'pre-authorized'; reason: 'dev-directory-opt-in' };

export interface MekaDevPluginOwnerLease {
  acquire(): () => void;
}

export interface MekaDevPluginManagerDeps {
  getRegistryPath: () => string;
  getTempRoot: () => string;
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
  readInstalledVersion: (runtimeId: string) => string | null;
  subscribe: MekaDevPluginSubscribe;
  onContentReloaded: (id: string) => void;
  onChanged?: (items: MekaDevPluginItem[]) => void;
  mekaPsbHostOverride?: string | null;
  log?: {
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
  };
}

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
  private syncRegisteredThrottle: { at: number; promise: Promise<MekaDevPluginItem[]> } | null =
    null;

  constructor(private readonly deps: MekaDevPluginManagerDeps) {}

  runtimeIdFor(pluginId: string): string | null {
    for (const record of this.records.values()) {
      if (record.pluginId === pluginId) return record.runtimeId;
    }
    return null;
  }

  pluginIdFor(runtimeId: string): string | null {
    return this.records.get(runtimeId)?.pluginId ?? null;
  }

  logicalPluginIdForRuntime(runtimeId: string): string | null {
    return this.records.get(mekaDevRegistryKey(runtimeId))?.pluginId ?? null;
  }

  developmentPackageIdentity(runtimeId: string): { pluginId: string; packageSha256: string } | null {
    const record = this.records.get(mekaDevRegistryKey(runtimeId));
    if (!record || !record.syncedPackageSha256) return null;
    return { pluginId: record.pluginId, packageSha256: record.syncedPackageSha256 };
  }

  async list(): Promise<MekaDevPluginItem[]> {
    await this.ensureNamespace();
    await this.resolveAllVersions();
    return this.snapshot();
  }

  async syncRegistered(): Promise<MekaDevPluginItem[]> {
    const now = Date.now();
    const throttle = this.syncRegisteredThrottle;
    if (throttle && now - throttle.at < SYNC_REGISTERED_THROTTLE_MS) return throttle.promise;
    const entry: { at: number; promise: Promise<MekaDevPluginItem[]> } = {
      at: now,
      promise: this.reconcileRegistered(),
    };
    entry.promise = entry.promise.catch((error) => {
      if (this.syncRegisteredThrottle === entry) this.syncRegisteredThrottle = null;
      throw error;
    });
    this.syncRegisteredThrottle = entry;
    return entry.promise;
  }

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

  async install(
    sourceDir: string,
    expectedPackageSha256: string,
    authorization: MekaDevPluginInstallAuthorization = { mode: 'automatic' },
  ): Promise<{ ghost: InstalledGhost; item: MekaDevPluginItem }> {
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
      const zip = await JSZip.loadAsync(packed.buf);
      const manifestEntry = zip.file(GHOST_MANIFEST_FILE);
      if (!manifestEntry) {
        throw new MekaDevPluginError(
          'invalid-plugin',
          `生成开发插件包失败：源码包缺少 ${GHOST_MANIFEST_FILE}`,
        );
      }
      const sourceManifest = JSON.parse(await manifestEntry.async('text')) as Record<string, unknown>;
      const derivedManifest: Record<string, unknown> = {
        ...sourceManifest,
        id: runtimeId,
        ...(packed.manifest.command
          ? { command: mekaDevCommand(packed.manifest.command, runtimeId) }
          : {}),
      };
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
      zip.remove(GHOST_SIGNATURE_FILE);
      const cindyPath = path.join(
        outputDir,
        `${validated.manifest.id}-${validated.manifest.version}.cindy`,
      );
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

  private async resolveVersions(record: LiveDevPlugin): Promise<void> {
    const sourceVersion = await this.readSourceVersion(record.sourceDir);
    const installedVersion = this.deps.readInstalledVersion(record.runtimeId);
    if (sourceVersion) record.sourceVersion = sourceVersion;
    else delete record.sourceVersion;
    if (installedVersion) record.installedVersion = installedVersion;
    else delete record.installedVersion;
  }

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
    const ownerLease = this.deps.captureOwnerLease();
    record.status = 'syncing';
    delete record.error;
    this.emitChanged();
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
      const applyPackage = (policy: MekaDevPluginInstallAuthorization) => (
        this.deps.isInstalled(runtimeId)
          ? this.deps.updatePackage(developmentPackage.cindyPath, runtimeId, policy, ownerLease)
          : this.deps.installPackage(developmentPackage.cindyPath, policy, ownerLease)
      );
      let installed: InstalledGhost;
      try {
        installed = await applyPackage({ mode: 'automatic' });
      } catch (error) {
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
    if (inspected.manifest.id !== record.pluginId) {
      throw new MekaDevPluginError(
        'source-changed',
        `开发目录的插件 ID 已从 ${record.pluginId} 改为 ${inspected.manifest.id}：改回原 ID，或先移除登记再重新加载`,
      );
    }
    return this.install(record.sourceDir, inspected.packageSha256, authorization);
  }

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

  async suspend(): Promise<void> {
    this.namespaceChain = this.namespaceChain
      .catch(() => undefined)
      .then(async () => {
        await this.stopAllWatchers();
        this.registryPath = null;
        this.records.clear();
        this.syncRegisteredThrottle = null;
        this.emitChanged();
      });
    await this.namespaceChain;
  }
}
