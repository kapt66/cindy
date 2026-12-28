import {
  DEFAULT_VITE_CACHE_MAX_BYTES,
  DEFAULT_VITE_CACHE_MAX_ENTRIES,
  REQUIRED_VITE_BUILD_ARTIFACTS as REQUIRED_VITE_BUILD_ARTIFACTS_CORE,
  VITE_BUILD_CACHE_DIR_ENV,
  VITE_BUILD_CACHE_ENABLE_ENV,
  VITE_BUILD_CACHE_MAX_BYTES_ENV,
  VITE_BUILD_CACHE_MAX_ENTRIES_ENV,
  VITE_BUILD_CACHE_SCHEMA_VERSION,
  VITE_MAIN_DEFINE_ENV_KEYS as VITE_MAIN_DEFINE_ENV_KEYS_CORE,
  checkCleanViteBuildTree as checkCleanViteBuildTreeCore,
  evaluateForgeViteCache as evaluateForgeViteCacheCore,
  isViteBuildCacheDisabled,
  normalizeVitePlatformCategory,
  pruneForgeViteCache as pruneForgeViteCacheCore,
  resolveViteBuildCacheDir,
  resolveViteBuildCacheMaxBytes,
  resolveViteBuildCacheMaxEntries,
  storeForgeViteCache as storeForgeViteCacheCore,
  tryRestoreForgeViteCache as tryRestoreForgeViteCacheCore,
} from './forge-vite-cache-core.mjs';

export {
  DEFAULT_VITE_CACHE_MAX_BYTES,
  DEFAULT_VITE_CACHE_MAX_ENTRIES,
  VITE_BUILD_CACHE_DIR_ENV,
  VITE_BUILD_CACHE_ENABLE_ENV,
  VITE_BUILD_CACHE_MAX_BYTES_ENV,
  VITE_BUILD_CACHE_MAX_ENTRIES_ENV,
  VITE_BUILD_CACHE_SCHEMA_VERSION,
  isViteBuildCacheDisabled,
  normalizeVitePlatformCategory,
  resolveViteBuildCacheDir,
  resolveViteBuildCacheMaxBytes,
  resolveViteBuildCacheMaxEntries,
};

export interface RequiredViteArtifactSpec {
  path: string;
  type: 'file' | 'dir';
}

export const VITE_MAIN_DEFINE_ENV_KEYS: readonly string[] = VITE_MAIN_DEFINE_ENV_KEYS_CORE;
export const REQUIRED_VITE_BUILD_ARTIFACTS: readonly RequiredViteArtifactSpec[] =
  REQUIRED_VITE_BUILD_ARTIFACTS_CORE as readonly RequiredViteArtifactSpec[];

export interface ForgeViteCacheLogger {
  log: (message: string) => void;
  warn: (message: string) => void;
}

export interface ForgeViteGitDeps {
  git: (args: string[]) => string;
  readPackage: () => string;
}

export interface ForgeViteBuildCacheOptions {
  cacheDir?: string;
  desktopRoot?: string;
  repoRoot?: string;
  platform?: string;
  isProd?: boolean;
  serialCiVite?: boolean;
  env?: NodeJS.ProcessEnv;
  nodeVersion?: string;
  viteVersion?: string;
  maxBytes?: number;
  maxEntries?: number;
  requiredArtifacts?: readonly RequiredViteArtifactSpec[];
  gitDeps?: ForgeViteGitDeps;
  resolveClientBuildEnv?: (args: {
    allowEnvOverride: boolean;
    authRegion?: string;
    repoRoot?: string;
  }) => Record<string, string>;
  logger?: ForgeViteCacheLogger;
}

export interface ForgeViteCacheDescriptor {
  key: string;
  cacheDir: string;
  entryDir: string;
  payload: Record<string, unknown>;
}

export type ForgeViteCacheEvaluation =
  | { eligible: true; descriptor: ForgeViteCacheDescriptor }
  | { eligible: false; reason: string };

export function checkCleanViteBuildTree(
  repoRoot: string,
  desktopRoot: string,
  deps?: ForgeViteGitDeps,
): { clean: true; commit: string } | { clean: false; reason: string } {
  return checkCleanViteBuildTreeCore(repoRoot, desktopRoot, deps) as
    | { clean: true; commit: string }
    | { clean: false; reason: string };
}

export function evaluateForgeViteCache(
  options: ForgeViteBuildCacheOptions = {},
): ForgeViteCacheEvaluation {
  return evaluateForgeViteCacheCore(options) as ForgeViteCacheEvaluation;
}

export function pruneForgeViteCache(
  cacheDir: string,
  options: {
    maxBytes?: number;
    maxEntries?: number;
    protectedEntryDir?: string | null;
  } = {},
): { removed: string[]; remainingBytes: number; remainingEntries: number } {
  return pruneForgeViteCacheCore(cacheDir, options);
}

export function tryRestoreForgeViteCache(
  baseDir: string,
  descriptor: ForgeViteCacheDescriptor,
  options: Pick<ForgeViteBuildCacheOptions, 'requiredArtifacts' | 'logger'> = {},
): boolean {
  return tryRestoreForgeViteCacheCore(baseDir, descriptor, options);
}

export function storeForgeViteCache(
  baseDir: string,
  descriptor: ForgeViteCacheDescriptor,
  options: Pick<
    ForgeViteBuildCacheOptions,
    'env' | 'maxBytes' | 'maxEntries' | 'requiredArtifacts' | 'logger'
  > = {},
): boolean {
  return storeForgeViteCacheCore(baseDir, descriptor, options);
}
