import { fork } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { VitePlugin } from '@electron-forge/plugin-vite';
import type {
  VitePluginBuildConfig,
  VitePluginConfig,
  VitePluginRendererConfig,
} from '@electron-forge/plugin-vite/dist/Config';
import { getConfig as getForgeMainConfig } from '@electron-forge/plugin-vite/dist/config/vite.main.config.js';
import { getConfig as getForgePreloadConfig } from '@electron-forge/plugin-vite/dist/config/vite.preload.config.js';
import { getConfig as getForgeRendererConfig } from '@electron-forge/plugin-vite/dist/config/vite.renderer.config.js';
import type { ForgeListrTask } from '@electron-forge/shared-types';
import {
  loadConfigFromFile,
  type ConfigEnv,
  type UserConfig,
} from 'vite';
import {
  evaluateForgeViteCache,
  storeForgeViteCache,
  tryRestoreForgeViteCache,
} from './forge-vite-cache-core.mjs';
import type { ForgeViteBuildCacheOptions } from './forge-vite-cache';

export const VITE_CONCURRENCY_ENV = 'CINDY_VITE_CONCURRENCY';
export const VITE_HEAVY_CONCURRENCY_ENV = 'CINDY_VITE_HEAVY_CONCURRENCY';
export const VITE_HEAVY_ISOLATE_ENV = 'CINDY_VITE_HEAVY_ISOLATE';
export const VITE_WORKER_MAX_OLD_SPACE_MB_ENV = 'CINDY_VITE_WORKER_MAX_OLD_SPACE_MB';

export type ViteBuildTarget = 'main' | 'preload' | 'renderer';

export interface IsolatedViteBuildPayload {
  projectDir: string;
  mode: string;
  isProd: boolean;
  target: 'main' | 'renderer';
  pluginConfig: VitePluginConfig;
  buildConfig: VitePluginBuildConfig | VitePluginRendererConfig;
  targetPlatform: string;
}

export type ViteConfigFileLoader = (
  configEnv: ConfigEnv,
  configFile?: string,
) => Promise<{ config: UserConfig } | null>;

export interface ForgeViteConfigEnv extends ConfigEnv {
  root: string;
  forgeConfig: VitePluginConfig;
  forgeConfigSelf: VitePluginBuildConfig | VitePluginRendererConfig;
}

export interface ViteTargetConfigResolvers {
  main: (forgeEnv: ForgeViteConfigEnv, userConfig?: UserConfig) => UserConfig;
  preload: (forgeEnv: ForgeViteConfigEnv, userConfig?: UserConfig) => UserConfig;
  renderer: (forgeEnv: ForgeViteConfigEnv, userConfig?: UserConfig) => UserConfig;
}

export interface ForgeVitePackagingOptions {
  env?: NodeJS.ProcessEnv;
  availableParallelism?: () => number;
  loadConfig?: ViteConfigFileLoader;
  targetResolvers?: Partial<ViteTargetConfigResolvers>;
  platform?: string;
  isProd?: boolean;
  viteCache?: ForgeViteBuildCacheOptions;
  runIsolatedBuild?: (payload: IsolatedViteBuildPayload) => Promise<void>;
}

interface ListrTaskLike {
  title?: string;
  task: (ctx: unknown, task: unknown) => unknown;
  [key: string]: unknown;
}

interface ListrOptionsLike {
  concurrent?: boolean | number;
  [key: string]: unknown;
}

interface ListrWrapperLike {
  newListr: (tasks: unknown, options?: ListrOptionsLike) => unknown;
}

interface ViteConfigGeneratorInternal {
  pluginConfig: VitePluginConfig;
  projectDir: string;
  isProd: boolean;
  readonly mode: string;
  resolveConfig: (
    buildConfig: VitePluginBuildConfig | VitePluginRendererConfig,
    target: ViteBuildTarget,
  ) => Promise<UserConfig>;
}

const DEFAULT_TARGET_RESOLVERS: ViteTargetConfigResolvers = {
  main: getForgeMainConfig as unknown as ViteTargetConfigResolvers['main'],
  preload: getForgePreloadConfig as unknown as ViteTargetConfigResolvers['preload'],
  renderer: getForgeRendererConfig as unknown as ViteTargetConfigResolvers['renderer'],
};

const wrappedGenerators = new WeakSet<object>();

export function resolveViteBuildConcurrency(options?: {
  env?: NodeJS.ProcessEnv;
  availableParallelism?: () => number;
}): number {
  const env = options?.env ?? process.env;
  const rawOverride = env[VITE_CONCURRENCY_ENV]?.trim();
  if (rawOverride && /^[1-9]\d*$/.test(rawOverride)) {
    return Number.parseInt(rawOverride, 10);
  }
  const parallelism = options?.availableParallelism
    ? options.availableParallelism()
    : os.availableParallelism();
  const safeParallelism = Number.isFinite(parallelism) && parallelism > 0 ? parallelism : 2;
  return Math.min(6, Math.max(2, Math.floor(safeParallelism / 2)));
}

export function resolveViteHeavyConcurrency(options?: {
  env?: NodeJS.ProcessEnv;
}): number {
  const env = options?.env ?? process.env;
  const rawOverride = env[VITE_HEAVY_CONCURRENCY_ENV]?.trim();
  if (rawOverride && /^[1-9]\d*$/.test(rawOverride)) {
    return Math.min(3, Math.max(1, Number.parseInt(rawOverride, 10)));
  }
  return 1;
}

export function shouldIsolateHeavyViteBuilds(
  heavyConcurrency: number,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (heavyConcurrency <= 1) return false;
  const raw = env[VITE_HEAVY_ISOLATE_ENV]?.trim().toLowerCase();
  return raw !== '0' && raw !== 'false';
}

export function parseMaxOldSpaceSizeFromNodeOptions(nodeOptions?: string): number | null {
  if (!nodeOptions) return null;
  const tokens = nodeOptions.trim().split(/\s+/).filter(Boolean);
  let lastValid: number | null = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const eqMatch = /^--max[-_]old[-_]space[-_]size=(\d+)$/.exec(token);
    if (eqMatch) {
      const parsed = Number.parseInt(eqMatch[1], 10);
      if (parsed > 0) lastValid = parsed;
      continue;
    }
    if (/^--max[-_]old[-_]space[-_]size$/.test(token) && index + 1 < tokens.length) {
      const next = tokens[index + 1];
      if (/^[1-9]\d*$/.test(next)) {
        lastValid = Number.parseInt(next, 10);
        index += 1;
      }
    }
  }
  return lastValid;
}

export function stripMaxOldSpaceSizeFromNodeOptions(nodeOptions?: string): string | undefined {
  if (!nodeOptions) return undefined;
  const tokens = nodeOptions.trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (/^--max[-_]old[-_]space[-_]size=/.test(token)) {
      continue;
    }
    if (/^--max[-_]old[-_]space[-_]size$/.test(token)) {
      if (index + 1 < tokens.length && !tokens[index + 1].startsWith('-')) {
        index += 1;
      }
      continue;
    }
    kept.push(token);
  }
  return kept.length > 0 ? kept.join(' ') : undefined;
}

export function resolveViteWorkerMaxOldSpaceMb(options?: {
  env?: NodeJS.ProcessEnv;
  platform?: string;
}): number {
  const env = options?.env ?? process.env;
  const rawOverride = env[VITE_WORKER_MAX_OLD_SPACE_MB_ENV]?.trim();
  if (rawOverride && /^[1-9]\d*$/.test(rawOverride)) {
    return Number.parseInt(rawOverride, 10);
  }
  const inherited = parseMaxOldSpaceSizeFromNodeOptions(env.NODE_OPTIONS);
  if (inherited !== null) {
    return inherited;
  }
  const platform = options?.platform ?? process.platform;
  return platform === 'win32' ? 12288 : 10240;
}

const DEFAULT_VITE_WORKER_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'forge-vite-worker.mjs',
);

export async function runIsolatedForgeViteBuild(
  payload: IsolatedViteBuildPayload,
  options?: {
    env?: NodeJS.ProcessEnv;
    platform?: string;
    workerPath?: string;
  },
): Promise<void> {
  const baseEnv = options?.env ?? process.env;
  const workerHeapMb = resolveViteWorkerMaxOldSpaceMb({
    env: baseEnv,
    platform: options?.platform,
  });
  const sanitizedNodeOptions = stripMaxOldSpaceSizeFromNodeOptions(baseEnv.NODE_OPTIONS);
  const childEnv: NodeJS.ProcessEnv = { ...baseEnv };
  if (sanitizedNodeOptions === undefined) {
    delete childEnv.NODE_OPTIONS;
  } else {
    childEnv.NODE_OPTIONS = sanitizedNodeOptions;
  }
  if (payload.targetPlatform) {
    childEnv.ELECTRON_FORGE_PLATFORM = payload.targetPlatform;
  }

  const workerPath = options?.workerPath ?? DEFAULT_VITE_WORKER_PATH;
  await new Promise<void>((resolve, reject) => {
    const child = fork(workerPath, [], {
      cwd: payload.projectDir,
      env: childEnv,
      execArgv: [`--max-old-space-size=${workerHeapMb}`],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    let workerResult: { ok?: boolean; message?: string; stack?: string } | null = null;
    let settled = false;
    const finishResolve = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    child.on('message', (msg) => {
      if (msg && typeof msg === 'object') {
        workerResult = msg as { ok?: boolean; message?: string; stack?: string };
      }
    });
    child.on('error', (error) => {
      finishReject(new Error(`Isolated Vite worker spawn failed: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      if (workerResult?.ok === true && code === 0) {
        finishResolve();
        return;
      }
      if (workerResult?.ok === false) {
        const err = new Error(workerResult.message || 'Isolated Vite build failed');
        if (workerResult.stack) err.stack = workerResult.stack;
        finishReject(err);
        return;
      }
      finishReject(
        new Error(
          `Isolated Vite worker exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`})`,
        ),
      );
    });
    child.send(payload);
  });
}

export function createConcurrencyLimiter(
  limit: number,
  options?: { yieldAfterTask?: boolean },
): <T>(task: () => Promise<T> | T) => Promise<T> {
  const maxConcurrency = Math.max(1, Math.floor(limit));
  const yieldAfterTask = options?.yieldAfterTask === true;
  let active = 0;
  const queue: Array<() => void> = [];

  return async <T>(task: () => Promise<T> | T): Promise<T> => {
    if (active < maxConcurrency) {
      active += 1;
    } else {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
      });
    }
    try {
      return await task();
    } finally {
      if (yieldAfterTask) {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
      const next = queue.shift();
      if (next) {
        next();
      } else {
        active -= 1;
      }
    }
  };
}

export function cloneViteConfigValue<T>(
  value: T,
  seen: WeakMap<object, unknown> = new WeakMap(),
): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value) as T;
  }
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags) as T;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as T;
  }
  if (value instanceof URL) {
    return new URL(value.href) as T;
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) {
      copy.push(cloneViteConfigValue(item, seen));
    }
    return copy as T;
  }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();
    seen.set(value, copy);
    for (const [key, entry] of value.entries()) {
      copy.set(cloneViteConfigValue(key, seen), cloneViteConfigValue(entry, seen));
    }
    return copy as T;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();
    seen.set(value, copy);
    for (const entry of value.values()) {
      copy.add(cloneViteConfigValue(entry, seen));
    }
    return copy as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const copy = Object.create(proto) as Record<PropertyKey, unknown>;
  seen.set(value, copy);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable) continue;
    copy[key] = cloneViteConfigValue((value as Record<PropertyKey, unknown>)[key], seen);
  }
  return copy as T;
}

function normalizeConfigCachePath(configFile: string): string {
  const resolved = path.resolve(configFile);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function createCachedConfigLoader(
  loader: ViteConfigFileLoader = loadConfigFromFile,
): (configEnv: ConfigEnv, configFile?: string) => Promise<UserConfig | undefined> {
  const cache = new Map<string, Promise<UserConfig | undefined>>();

  return async (configEnv: ConfigEnv, configFile?: string): Promise<UserConfig | undefined> => {
    if (!configFile) {
      const loaded = await loader(configEnv, configFile);
      return loaded?.config === undefined ? undefined : cloneViteConfigValue(loaded.config);
    }
    const cacheKey = `${normalizeConfigCachePath(configFile)}\0${configEnv.command}\0${configEnv.mode}`;
    let pending = cache.get(cacheKey);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => loader(configEnv, configFile))
        .then((loaded) => loaded?.config)
        .catch((error: unknown) => {
          cache.delete(cacheKey);
          throw error;
        });
      cache.set(cacheKey, pending);
    }
    const template = await pending;
    return template === undefined ? undefined : cloneViteConfigValue(template);
  };
}

function isListrTaskLike(entry: unknown): entry is ListrTaskLike {
  return (
    entry !== null &&
    typeof entry === 'object' &&
    typeof (entry as ListrTaskLike).task === 'function'
  );
}

function isListrWrapperLike(value: unknown): value is ListrWrapperLike {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as ListrWrapperLike).newListr === 'function'
  );
}

function proxyListrWrapper<T extends ListrWrapperLike>(
  wrapper: T,
  onNewListr: (tasks: unknown, options?: ListrOptionsLike) => unknown,
): T {
  return new Proxy(wrapper, {
    get(target, prop, receiver) {
      if (prop === 'newListr') return onNewListr;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function buildDevMain(config: import('vite-main-dev').InlineConfig) {
  const { build } = await import('vite-main-dev');
  const { rollupOptions, ...options } = config.build ?? {};
  return build({
    ...config,
    build: {
      ...options,
      rolldownOptions: { ...rollupOptions, platform: 'node' },
    },
  });
}

function wrapGeneratorWithConfigCache(
  generator: ViteConfigGeneratorInternal,
  cachedLoadConfig: (configEnv: ConfigEnv, configFile?: string) => Promise<UserConfig | undefined>,
  resolvers: ViteTargetConfigResolvers,
): void {
  if (wrappedGenerators.has(generator)) return;
  wrappedGenerators.add(generator);

  generator.resolveConfig = async function resolveCachedConfig(
    this: ViteConfigGeneratorInternal,
    buildConfig: VitePluginBuildConfig | VitePluginRendererConfig,
    target: ViteBuildTarget,
  ): Promise<UserConfig> {
    const configEnv: ForgeViteConfigEnv = {
      command: this.isProd ? 'build' : 'serve',
      mode: this.mode,
      root: this.projectDir,
      forgeConfig: this.pluginConfig,
      forgeConfigSelf: buildConfig,
    };
    const userConfig = await cachedLoadConfig(configEnv, buildConfig.config);
    switch (target) {
      case 'main': {
        const resolved = resolvers.main(configEnv, userConfig);
        if (this.isProd) return resolved;
        const devMain = { ...resolved, forgeViteBuild: buildDevMain };
        return devMain;
      }
      case 'preload':
        return resolvers.preload(configEnv, userConfig);
      case 'renderer':
        return resolvers.renderer(configEnv, userConfig);
      default:
        throw new Error(`Unknown target: ${String(target)}, expected 'main', 'preload' or 'renderer'`);
    }
  };
}

function findPropertyDescriptor(
  target: object,
  key: PropertyKey,
): PropertyDescriptor | undefined {
  let cursor: object | null = target;
  while (cursor) {
    const descriptor = Object.getOwnPropertyDescriptor(cursor, key);
    if (descriptor) return descriptor;
    cursor = Object.getPrototypeOf(cursor);
  }
  return undefined;
}

export function attachViteConfigCache(
  plugin: VitePlugin,
  options?: Pick<ForgeVitePackagingOptions, 'loadConfig' | 'targetResolvers'>,
): VitePlugin {
  const cachedLoadConfig = createCachedConfigLoader(options?.loadConfig);
  const resolvers: ViteTargetConfigResolvers = {
    main: options?.targetResolvers?.main ?? DEFAULT_TARGET_RESOLVERS.main,
    preload: options?.targetResolvers?.preload ?? DEFAULT_TARGET_RESOLVERS.preload,
    renderer: options?.targetResolvers?.renderer ?? DEFAULT_TARGET_RESOLVERS.renderer,
  };
  const descriptor = findPropertyDescriptor(plugin, 'configGenerator');
  if (!descriptor) return plugin;

  if (descriptor.get) {
    const originalGet = descriptor.get;
    Object.defineProperty(plugin, 'configGenerator', {
      configurable: true,
      get(this: VitePlugin) {
        const generator = originalGet.call(this) as ViteConfigGeneratorInternal;
        if (generator && typeof generator === 'object') {
          wrapGeneratorWithConfigCache(generator, cachedLoadConfig, resolvers);
        }
        return generator;
      },
    });
  } else if (descriptor.value && typeof descriptor.value === 'object') {
    wrapGeneratorWithConfigCache(
      descriptor.value as ViteConfigGeneratorInternal,
      cachedLoadConfig,
      resolvers,
    );
  }

  return plugin;
}

function isRealVitePluginTarget(groupIndex: number, targetEntry: ListrTaskLike): boolean {
  if (groupIndex === 0) {
    if (typeof targetEntry.title !== 'string') return false;
    const plainTitle = targetEntry.title.replace(/\u001b\[[0-9;]*m/g, '');
    return /^Building .+ target$/.test(plainTitle);
  }
  if (groupIndex === 1) {
    return targetEntry.title === undefined;
  }
  return false;
}

export function serializeCiVitePackaging(
  plugin: VitePlugin,
  enabled: boolean,
  options?: ForgeVitePackagingOptions,
): VitePlugin {
  attachViteConfigCache(plugin, options);

  const getHooks = plugin.getHooks.bind(plugin);
  plugin.getHooks = () => {
    const hooks = getHooks();
    if (!Array.isArray(hooks.prePackage) || hooks.prePackage.length !== 1) {
      throw new Error('Unexpected Forge Vite prePackage hook');
    }
    const hook = hooks.prePackage[0];
    hooks.prePackage = [
      Object.assign(
        function (this: ForgeListrTask<null> | undefined, ...args: Parameters<typeof hook>) {
          const task = this;
          if (!isListrWrapperLike(task)) {
            return Reflect.apply(hook, task, args);
          }

          if (enabled) {
            return Reflect.apply(
              hook,
              proxyListrWrapper(task, (tasks, listrOptions) =>
                Reflect.apply(task.newListr, task, [tasks, { ...listrOptions, concurrent: false }]),
              ),
              args,
            );
          }

          const pluginInternal = plugin as unknown as {
            isProd?: boolean;
            projectDir?: string;
            baseDir?: string;
            config?: VitePluginConfig;
            configGenerator?: ViteConfigGeneratorInternal;
          };
          const cacheDesktopRoot = options?.viteCache?.desktopRoot ?? pluginInternal.projectDir;
          const cacheBaseDir =
            pluginInternal.baseDir ??
            (cacheDesktopRoot ? path.join(cacheDesktopRoot, '.vite') : undefined);
          const effectiveEnv = options?.env ?? process.env;
          const effectiveCacheEnv = options?.viteCache?.env ?? effectiveEnv;
          const cacheEvaluation = evaluateForgeViteCache({
            ...options?.viteCache,
            env: effectiveCacheEnv,
            platform: options?.viteCache?.platform ?? options?.platform,
            isProd: options?.viteCache?.isProd ?? options?.isProd ?? true,
            serialCiVite: enabled,
            desktopRoot: cacheDesktopRoot,
          });
          if (cacheEvaluation.eligible && cacheBaseDir) {
            if (tryRestoreForgeViteCache(cacheBaseDir, cacheEvaluation.descriptor, options?.viteCache)) {
              pluginInternal.isProd = true;
              return undefined;
            }
          }

          const concurrency = resolveViteBuildConcurrency(options);
          const heavyConcurrency = resolveViteHeavyConcurrency({ env: effectiveEnv });
          const isolateHeavy = shouldIsolateHeavyViteBuilds(heavyConcurrency, effectiveEnv);
          const runPooled = createConcurrencyLimiter(concurrency);
          const runHeavy = createConcurrencyLimiter(heavyConcurrency, { yieldAfterTask: true });
          const mainBuildIndices = new Set<number>();
          const buildEntries = pluginInternal.config?.build;
          const filteredBuildEntries: VitePluginBuildConfig[] = Array.isArray(buildEntries)
            ? buildEntries.filter((entry): entry is VitePluginBuildConfig => Boolean(entry?.config))
            : [];
          filteredBuildEntries.forEach((entry, index) => {
            if ((entry.target ?? 'main') === 'main') {
              mainBuildIndices.add(index);
            }
          });
          const rendererEntries = pluginInternal.config?.renderer;
          const filteredRendererEntries: VitePluginRendererConfig[] = Array.isArray(rendererEntries)
            ? rendererEntries.filter((entry): entry is VitePluginRendererConfig => Boolean(entry?.config))
            : [];
          const targetPlatform =
            options?.platform || effectiveEnv.ELECTRON_FORGE_PLATFORM || process.platform;
          const isolatedRunner =
            options?.runIsolatedBuild ??
            ((payload: IsolatedViteBuildPayload) =>
              runIsolatedForgeViteBuild(payload, {
                env: effectiveEnv,
                platform: options?.platform,
              }));

          const wrapGroupTask = (groupEntry: unknown, groupIndex: number): unknown => {
            if (!isListrTaskLike(groupEntry)) return groupEntry;
            return {
              ...groupEntry,
              task: (groupCtx: unknown, subtask: unknown) => {
                if (!isListrWrapperLike(subtask)) {
                  return groupEntry.task(groupCtx, subtask);
                }
                const pooledSubtask = proxyListrWrapper(subtask, (targetTasks, targetOptions) => {
                  if (targetOptions?.concurrent === false || !Array.isArray(targetTasks)) {
                    return Reflect.apply(subtask.newListr, subtask, [targetTasks, targetOptions]);
                  }
                  const wrappedTargets = targetTasks.map((targetEntry: unknown, targetIndex: number) => {
                    if (!isListrTaskLike(targetEntry)) return targetEntry;
                    const isHeavyTarget =
                      (groupIndex === 0 && mainBuildIndices.has(targetIndex)) ||
                      (groupIndex === 1 && mainBuildIndices.size > 0);
                    return {
                      ...targetEntry,
                      task: (targetCtx: unknown, innerTask: unknown) => {
                        if (!isHeavyTarget) {
                          return runPooled(() => targetEntry.task(targetCtx, innerTask));
                        }
                        return runHeavy(() =>
                          runPooled(async () => {
                            if (isolateHeavy) {
                              const generator = pluginInternal.configGenerator;
                              const buildConfig =
                                groupIndex === 0
                                  ? filteredBuildEntries[targetIndex]
                                  : filteredRendererEntries[targetIndex];
                              const canIsolate =
                                Boolean(generator?.projectDir) &&
                                Boolean(generator?.pluginConfig) &&
                                Boolean(buildConfig?.config) &&
                                fs.existsSync(
                                  path.resolve(generator!.projectDir, buildConfig!.config),
                                ) &&
                                (options?.runIsolatedBuild !== undefined ||
                                  isRealVitePluginTarget(groupIndex, targetEntry));
                              if (canIsolate && generator && buildConfig) {
                                await isolatedRunner({
                                  projectDir: generator.projectDir,
                                  mode: generator.mode,
                                  isProd: generator.isProd,
                                  target: groupIndex === 0 ? 'main' : 'renderer',
                                  pluginConfig: generator.pluginConfig,
                                  buildConfig,
                                  targetPlatform,
                                });
                                if (innerTask && typeof innerTask === 'object') {
                                  const label =
                                    groupIndex === 0
                                      ? (buildConfig as VitePluginBuildConfig).entry
                                      : (buildConfig as VitePluginRendererConfig).name;
                                  (innerTask as { title?: string }).title = `Built target ${label}`;
                                }
                                return;
                              }
                            }
                            return await targetEntry.task(targetCtx, innerTask);
                          }),
                        );
                      },
                    };
                  });
                  return Reflect.apply(subtask.newListr, subtask, [wrappedTargets, targetOptions]);
                });
                return groupEntry.task(groupCtx, pooledSubtask);
              },
            };
          };

          return Reflect.apply(
            hook,
            proxyListrWrapper(task, (groupTasks, groupOptions) => {
              const wrappedGroups = Array.isArray(groupTasks)
                ? groupTasks.map((entry, groupIndex) => wrapGroupTask(entry, groupIndex))
                : groupTasks;
              if (cacheEvaluation.eligible && cacheBaseDir) {
                return Reflect.apply(task.newListr, task, [
                  [
                    {
                      title: 'Building Vite targets...',
                      task: (_outerCtx: unknown, outerSubtask: unknown) => {
                        if (!isListrWrapperLike(outerSubtask)) return undefined;
                        return Reflect.apply(outerSubtask.newListr, outerSubtask, [
                          wrappedGroups,
                          groupOptions,
                        ]);
                      },
                    },
                    {
                      title: 'Saving Vite build cache...',
                      task: () => {
                        storeForgeViteCache(cacheBaseDir, cacheEvaluation.descriptor, {
                          env: effectiveCacheEnv,
                          maxBytes: options?.viteCache?.maxBytes,
                          maxEntries: options?.viteCache?.maxEntries,
                          requiredArtifacts: options?.viteCache?.requiredArtifacts,
                          logger: options?.viteCache?.logger,
                        });
                      },
                    },
                  ],
                  { concurrent: false },
                ]);
              }
              return Reflect.apply(task.newListr, task, [wrappedGroups, groupOptions]);
            }),
            args,
          );
        },
        hook,
      ),
    ];
    return hooks;
  };
  return plugin;
}
