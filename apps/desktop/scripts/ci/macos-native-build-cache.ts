import { describeBinary } from '../../src/main/localDb/nativeAbiProbe';
import {
  DEFAULT_MACOS_NATIVE_CACHE_MAX_BYTES,
  DEFAULT_SWIFTPM_LOCK_STALE_MS,
  MACOS_NATIVE_BUILD_CACHE_DIR_ENV,
  MACOS_NATIVE_BUILD_CACHE_ENABLE_ENV,
  MACOS_NATIVE_BUILD_CACHE_MAX_BYTES_ENV,
  MACOS_NATIVE_BUILD_CACHE_SCHEMA_VERSION,
  MACOS_NATIVE_BUILD_CONCURRENCY_ENV,
  MACOS_SWIFTPM_SCRATCH_DIR_ENV,
  acquireSwiftPmScratchLock as acquireSwiftPmScratchLockCore,
  computeMacNativeCacheKey as computeMacNativeCacheKeyCore,
  createNativeBuildPool as createNativeBuildPoolCore,
  describeMachoBinary,
  getMacToolchainFingerprint as getMacToolchainFingerprintCore,
  isMacNativeBuildCacheDisabled,
  pruneMacNativeCache as pruneMacNativeCacheCore,
  resetCachedMacToolchainFingerprintForTests,
  resolveMacNativeBuildCacheDir,
  resolveMacNativeBuildCacheMaxBytes,
  resolveMacNativeBuildConcurrency as resolveMacNativeBuildConcurrencyCore,
  resolveSwiftPmScratchBaseDir,
  runBufferedCommand as runBufferedCommandCore,
  validateMachoBinaryForArch as validateMachoBinaryForArchCore,
  withMacNativeBuildCache as withMacNativeBuildCacheCore,
  withMacNativeBuildCacheSync as withMacNativeBuildCacheSyncCore,
} from './macos-native-build-cache-core.mjs';

export {
  DEFAULT_MACOS_NATIVE_CACHE_MAX_BYTES,
  DEFAULT_SWIFTPM_LOCK_STALE_MS,
  MACOS_NATIVE_BUILD_CACHE_DIR_ENV,
  MACOS_NATIVE_BUILD_CACHE_ENABLE_ENV,
  MACOS_NATIVE_BUILD_CACHE_MAX_BYTES_ENV,
  MACOS_NATIVE_BUILD_CACHE_SCHEMA_VERSION,
  MACOS_NATIVE_BUILD_CONCURRENCY_ENV,
  MACOS_SWIFTPM_SCRATCH_DIR_ENV,
  describeMachoBinary,
  isMacNativeBuildCacheDisabled,
  resetCachedMacToolchainFingerprintForTests,
  resolveMacNativeBuildCacheDir,
  resolveMacNativeBuildCacheMaxBytes,
  resolveSwiftPmScratchBaseDir,
};

export interface MacToolchainFingerprint {
  swiftc: string;
  clang: string;
  sdkVersion: string;
  xcodebuild: string;
  nodeVersion: string | null;
}

export type MacNativeInputPath =
  | string
  | {
      path: string;
      label?: string;
      optional?: boolean;
      exclude?: string[];
    };

export type MacNativeCacheOutput =
  | {
      type: 'file';
      path: string;
      cacheName?: string;
      macho?: boolean;
      mode?: number;
    }
  | {
      type: 'dir';
      path: string;
      cacheName?: string;
      machoRelPaths?: string[];
      allowEmpty?: boolean;
    };

export interface MacNativeBinaryDescriptor {
  format: string;
  arches: string[];
}

export interface MacNativeCacheLogger {
  log: (message: string) => void;
  warn: (message: string) => void;
}

export interface MacNativeCacheKeySpec {
  targetId: string;
  arch: string;
  deploymentTarget?: string;
  compilerFlags?: readonly string[];
  toolchain?: MacToolchainFingerprint;
  includeNodeVersion?: boolean;
  probeToolchain?: (command: string, args: string[]) => string;
  nodeVersion?: string;
  extraEnv?: Record<string, string | undefined>;
  extraData?: unknown;
  inputPaths: readonly MacNativeInputPath[];
}

export interface MacNativeCacheOptions extends MacNativeCacheKeySpec {
  outputs: readonly MacNativeCacheOutput[];
  cacheDir?: string;
  desktopRoot?: string;
  env?: NodeJS.ProcessEnv;
  disabled?: boolean;
  maxBytes?: number;
  logger?: MacNativeCacheLogger;
  describeBinary?: (bytes: Buffer) => MacNativeBinaryDescriptor | null;
}

export interface MacNativeCacheResult {
  cacheHit: boolean;
  cacheKey: string | null;
  entryDir: string | null;
}

export interface SwiftPmScratchLockOptions {
  staleMs?: number;
  now?: () => number;
  isPidAlive?: (pid: number) => boolean;
  fallbackParentDir?: string;
  onBeforeStaleRename?: () => void;
}

export interface SwiftPmScratchLockHandle {
  acquired: boolean;
  isFallback: boolean;
  scratchDir: string;
  lockDir: string;
  release: () => void;
}

export interface BufferedCommandOptions {
  label?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  windowsHide?: boolean;
  suppressOutputOnSuccess?: boolean;
  writeStdout?: (chunk: string) => void;
  writeStderr?: (chunk: string) => void;
}

export interface BufferedCommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export function resolveMacNativeBuildConcurrency(options?: {
  env?: NodeJS.ProcessEnv;
  availableParallelism?: () => number;
}): number {
  return resolveMacNativeBuildConcurrencyCore(options);
}

export function getMacToolchainFingerprint(options?: {
  includeNodeVersion?: boolean;
  probe?: (command: string, args: string[]) => string;
  nodeVersion?: string;
}): MacToolchainFingerprint {
  return getMacToolchainFingerprintCore(options) as MacToolchainFingerprint;
}

export function validateMachoBinaryForArch(
  bytes: Buffer,
  expectedArch: string,
  inspector: (bytes: Buffer) => MacNativeBinaryDescriptor | null = describeBinary,
): { ok: boolean; reason?: string; arches: string[] } {
  return validateMachoBinaryForArchCore(bytes, expectedArch, inspector);
}

export function computeMacNativeCacheKey(
  spec: MacNativeCacheKeySpec,
): { key: string; payload: Record<string, unknown> } | null {
  return computeMacNativeCacheKeyCore(spec) as {
    key: string;
    payload: Record<string, unknown>;
  } | null;
}

export function pruneMacNativeCache(
  cacheDir: string,
  maxBytes?: number,
  protectedEntryDir?: string | null,
): { removed: string[]; remainingBytes: number } {
  return pruneMacNativeCacheCore(cacheDir, maxBytes, protectedEntryDir);
}

export function withMacNativeBuildCacheSync(
  options: MacNativeCacheOptions,
  buildFn: () => void,
): MacNativeCacheResult {
  return withMacNativeBuildCacheSyncCore(
    {
      ...options,
      describeBinary: options.describeBinary ?? describeBinary,
    },
    buildFn,
  );
}

export async function withMacNativeBuildCache(
  options: MacNativeCacheOptions,
  buildFn: () => Promise<void> | void,
): Promise<MacNativeCacheResult> {
  return await withMacNativeBuildCacheCore(
    {
      ...options,
      describeBinary: options.describeBinary ?? describeBinary,
    },
    buildFn,
  );
}

export function acquireSwiftPmScratchLock(
  scratchDir: string,
  options?: SwiftPmScratchLockOptions,
): SwiftPmScratchLockHandle {
  return acquireSwiftPmScratchLockCore(scratchDir, options);
}

export function createNativeBuildPool(
  concurrency: number,
): <T>(task: () => Promise<T> | T) => Promise<T> {
  return createNativeBuildPoolCore(concurrency) as <T>(
    task: () => Promise<T> | T,
  ) => Promise<T>;
}

export async function runBufferedCommand(
  command: string,
  args: readonly string[],
  options?: BufferedCommandOptions,
): Promise<BufferedCommandResult> {
  return (await runBufferedCommandCore(command, [...args], options)) as BufferedCommandResult;
}
