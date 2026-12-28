import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  computeSignIdentityHash,
  computeWindowsSignCacheKey,
  copyFileAtomically,
  evictWindowsSignCacheEntry,
  inspectAuthenticodeSignaturesBatch,
  lookupAuthenticodeInfo,
  lookupWindowsSignCacheEntry,
  matchesSentinelSignature,
  pruneWindowsSignCache,
  resolveWindowsSignCacheConfig,
  sha256FileAsync,
  touchWindowsSignCacheEntry,
  validateSentinelSignature,
  writeWindowsSignCacheEntry,
  type AuthenticodeInspector,
  type WindowsSignCacheConfig,
  type WindowsSignCacheLookupResult,
  type WindowsSignSentinel,
} from './scripts/ci/windows-signing-cache';
import { WINDOWS_UPDATER_RUNTIME_DIRECTORY } from './src/main/windowsUpdaterPrerequisites';

export const WIN_SIGN_CONCURRENCY_ENV = 'CINDY_WIN_SIGN_CONCURRENCY';
export const DEFAULT_WIN_SIGN_CONCURRENCY = 4;
export const MIN_WIN_SIGN_CONCURRENCY = 1;
export const MAX_WIN_SIGN_CONCURRENCY = 8;

const SIGNABLE_PE_EXTENSIONS = new Set(['.exe', '.dll', '.node']);

const EXCLUDED_TOP_LEVEL_RESOURCE_DIRS = new Set([
  WINDOWS_UPDATER_RUNTIME_DIRECTORY.toLowerCase(),
  'cindy-host',
]);

const EXCLUDED_BUILD_DIR_NAMES = new Set(['obj', 'obj.target']);

function clampConcurrency(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_WIN_SIGN_CONCURRENCY;
  const rounded = Math.floor(value);
  return Math.min(MAX_WIN_SIGN_CONCURRENCY, Math.max(MIN_WIN_SIGN_CONCURRENCY, rounded));
}

export function resolveWindowsSignConcurrency(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[WIN_SIGN_CONCURRENCY_ENV]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_WIN_SIGN_CONCURRENCY;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return DEFAULT_WIN_SIGN_CONCURRENCY;
  return clampConcurrency(parsed);
}

function collectPeFilesInResources(dir: string, out: string[], relativeDir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const nameLower = entry.name.toLowerCase();
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!relativeDir && EXCLUDED_TOP_LEVEL_RESOURCE_DIRS.has(nameLower)) continue;
      if (EXCLUDED_BUILD_DIR_NAMES.has(nameLower)) continue;
      collectPeFilesInResources(full, out, path.posix.join(relativeDir, nameLower));
    } else if (entry.isFile() && SIGNABLE_PE_EXTENSIONS.has(path.extname(nameLower))) {
      if (relativeDir === 'remote-daemon/release/native' && nameLower === 'node.exe') continue;
      out.push(full);
    }
  }
}

export function collectPackagedWindowsPeFiles(
  buildPath: string,
  executableName: string,
): string[] {
  const mainExe = path.join(buildPath, `${executableName}.exe`);
  if (!fs.existsSync(mainExe)) {
    throw new Error(`[forge:postPackage] main Windows executable missing: ${mainExe}`);
  }

  const seen = new Set<string>();
  const targets: string[] = [];
  const addUnique = (filePath: string): void => {
    const resolved = path.resolve(filePath);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push(resolved);
  };

  addUnique(mainExe);

  const resourcesDir = path.join(buildPath, 'resources');
  const resourceFiles: string[] = [];
  collectPeFilesInResources(resourcesDir, resourceFiles, '');
  resourceFiles.sort();
  for (const filePath of resourceFiles) {
    addUnique(filePath);
  }

  return targets;
}

export function signOneWindowsPeWithExternalCommand(
  filePath: string,
  commandTemplate: string,
  displayLabel?: string,
): void {
  if (!commandTemplate.includes('{file}')) {
    throw new Error('[forge:sign] CINDY_WIN_SIGN_CMD must contain a "{file}" placeholder');
  }
  const command = commandTemplate.replaceAll('{file}', `"${filePath}"`);
  console.log(`[forge:sign] signing ${displayLabel ?? path.basename(filePath)}...`);
  const r = spawnSync(command, { stdio: 'inherit', shell: true });
  if (r.error) throw new Error(`[forge:sign] sign command spawn failed: ${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(`[forge:sign] sign command exited ${r.status} for ${filePath}`);
  }
}

export async function signOneWindowsPeWithExternalCommandAsync(
  filePath: string,
  commandTemplate: string,
  displayLabel?: string,
): Promise<void> {
  if (!commandTemplate.includes('{file}')) {
    throw new Error('[forge:sign] CINDY_WIN_SIGN_CMD must contain a "{file}" placeholder');
  }
  const label = displayLabel ?? path.basename(filePath);
  const command = commandTemplate.replaceAll('{file}', `"${filePath}"`);
  console.log(`[forge:sign] signing ${label}...`);

  let backupPath: string | null = null;
  if (fs.existsSync(filePath)) {
    backupPath = path.join(
      os.tmpdir(),
      `cindy-win-sign-backup-${process.pid}-${randomBytes(6).toString('hex')}.bin`,
    );
    try {
      await fs.promises.copyFile(filePath, backupPath);
    } catch {
      backupPath = null;
    }
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command, {
        shell: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
      child.on('error', (error) => {
        reject(new Error(`[forge:sign] sign command spawn failed: ${error.message}`));
      });
      child.on('close', (code) => {
        const stdoutText = Buffer.concat(stdoutChunks).toString('utf8').trim();
        const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
        if (code !== 0) {
          if (stdoutText) {
            process.stderr.write(`[forge:sign] stdout (${label}):\n${stdoutText}\n`);
          }
          if (stderrText) {
            process.stderr.write(`[forge:sign] stderr (${label}):\n${stderrText}\n`);
          }
          reject(new Error(`[forge:sign] sign command exited ${code} for ${filePath}`));
          return;
        }
        if (stdoutText) {
          process.stdout.write(`${stdoutText}\n`);
        }
        if (stderrText) {
          process.stderr.write(`${stderrText}\n`);
        }
        resolve();
      });
    });
  } catch (error) {
    if (backupPath && fs.existsSync(backupPath)) {
      await copyFileAtomically(backupPath, filePath).catch(() => {});
    }
    throw error;
  } finally {
    if (backupPath) {
      await fs.promises.rm(backupPath, { force: true }).catch(() => {});
    }
  }
}

async function runWithBoundedConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.min(items.length, Math.max(1, concurrency));
  let nextIndex = 0;
  let firstError: unknown = null;
  let hasError = false;

  const runWorker = async (): Promise<void> => {
    while (true) {
      if (hasError) return;
      const current = nextIndex;
      if (current >= items.length) return;
      nextIndex = current + 1;
      try {
        await worker(items[current]);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (hasError) {
    throw firstError;
  }
}

interface SigningGroup {
  unsignedSha256: string;
  paths: string[];
  cacheKey: string | null;
}

interface CandidateHitGroup {
  group: SigningGroup;
  lookup: WindowsSignCacheLookupResult;
  backupPath: string;
}

export interface SignPackagedWindowsOptions {
  executableName: string;
  platform?: string;
  hostPlatform?: NodeJS.Platform;
  signCmd?: string;
  signFile?: (
    filePath: string,
    commandTemplate: string,
    displayLabel?: string,
  ) => void | Promise<void>;
  concurrency?: number;
  deduplicateByHash?: boolean;
  cacheDir?: string;
  cacheEnabled?: boolean;
  cacheMaxBytes?: number;
  cacheTtlDays?: number;
  env?: NodeJS.ProcessEnv;
  verifyAuthenticode?: AuthenticodeInspector;
}

export async function signPackagedWindowsBinaries(
  buildPath: string,
  options: SignPackagedWindowsOptions,
): Promise<string[]> {
  const env = options.env ?? process.env;
  const hostPlatform = options.hostPlatform ?? process.platform;
  const targetPlatform = options.platform ?? hostPlatform;
  if (hostPlatform !== 'win32' || targetPlatform !== 'win32') return [];

  const signCmd = 'signCmd' in options ? options.signCmd : env.CINDY_WIN_SIGN_CMD;
  if (!signCmd) {
    console.log('[forge:postPackage] CINDY_WIN_SIGN_CMD not set — skipping Windows PE signing');
    return [];
  }

  const targets = collectPackagedWindowsPeFiles(buildPath, options.executableName);
  const usingCustomSignFile = typeof options.signFile === 'function';
  const deduplicateByHash = options.deduplicateByHash ?? !usingCustomSignFile;
  const concurrency =
    options.concurrency !== undefined
      ? clampConcurrency(options.concurrency)
      : resolveWindowsSignConcurrency(env);

  let cacheConfig: WindowsSignCacheConfig | null = null;
  if (!usingCustomSignFile || options.cacheDir !== undefined || options.cacheEnabled === true) {
    cacheConfig = resolveWindowsSignCacheConfig({
      cacheDir: options.cacheDir,
      cacheEnabled: options.cacheEnabled,
      maxBytes: options.cacheMaxBytes,
      ttlDays: options.cacheTtlDays,
      env,
    });
  }

  const signOne = options.signFile ?? signOneWindowsPeWithExternalCommandAsync;
  const inspectAuthenticode = options.verifyAuthenticode ?? inspectAuthenticodeSignaturesBatch;

  const mainExe = targets[0];
  await signOne(mainExe, signCmd, path.relative(buildPath, mainExe));

  const remainingTargets = targets.slice(1);
  if (remainingTargets.length === 0) return targets;

  if (!deduplicateByHash && !cacheConfig) {
    await runWithBoundedConcurrency(remainingTargets, concurrency, async (target) => {
      await signOne(target, signCmd, path.relative(buildPath, target));
    });
    return targets;
  }

  let sentinel: WindowsSignSentinel | null = null;
  let signIdentityHash: string | null = null;
  if (cacheConfig) {
    try {
      const sentinelMap = await inspectAuthenticode([mainExe]);
      sentinel = validateSentinelSignature(lookupAuthenticodeInfo(sentinelMap, mainExe));
      if (!sentinel) {
        console.warn(
          '[forge:sign] sentinel Authenticode probe rejected; bypassing Windows PE signing cache for this run',
        );
      } else {
        signIdentityHash = computeSignIdentityHash(signCmd, env);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `[forge:sign] sentinel Authenticode probe failed (${message}); bypassing Windows PE signing cache for this run`,
      );
      sentinel = null;
    }
  }

  const hashedEntries = await Promise.all(
    remainingTargets.map(async (target) => ({
      target,
      unsignedSha256: await sha256FileAsync(target),
    })),
  );

  const groups: SigningGroup[] = [];
  if (deduplicateByHash) {
    const byHash = new Map<string, SigningGroup>();
    for (const entry of hashedEntries) {
      let group = byHash.get(entry.unsignedSha256);
      if (!group) {
        group = {
          unsignedSha256: entry.unsignedSha256,
          paths: [],
          cacheKey:
            sentinel && signIdentityHash
              ? computeWindowsSignCacheKey(
                  entry.unsignedSha256,
                  signIdentityHash,
                  sentinel.thumbprint,
                )
              : null,
        };
        byHash.set(entry.unsignedSha256, group);
        groups.push(group);
      }
      group.paths.push(entry.target);
    }
  } else {
    for (const entry of hashedEntries) {
      groups.push({
        unsignedSha256: entry.unsignedSha256,
        paths: [entry.target],
        cacheKey:
          sentinel && signIdentityHash
            ? computeWindowsSignCacheKey(
                entry.unsignedSha256,
                signIdentityHash,
                sentinel.thumbprint,
              )
            : null,
      });
    }
  }

  const missGroups: SigningGroup[] = [];
  let cacheHitFileCount = 0;

  if (cacheConfig && sentinel) {
    const backupDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cindy-win-sign-hits-'));
    try {
      const candidateHits: CandidateHitGroup[] = [];
      for (const group of groups) {
        if (!group.cacheKey) {
          missGroups.push(group);
          continue;
        }
        const lookup = await lookupWindowsSignCacheEntry({
          cacheDir: cacheConfig.cacheDir,
          key: group.cacheKey,
          unsignedSha256: group.unsignedSha256,
          sentinel,
          ttlDays: cacheConfig.ttlDays,
        });
        if (!lookup) {
          missGroups.push(group);
          continue;
        }
        const backupPath = path.join(backupDir, `${group.cacheKey}.orig`);
        try {
          await fs.promises.copyFile(group.paths[0], backupPath);
          for (const targetPath of group.paths) {
            await copyFileAtomically(lookup.binaryPath, targetPath);
          }
          candidateHits.push({ group, lookup, backupPath });
        } catch {
          for (const targetPath of group.paths) {
            if (fs.existsSync(backupPath)) {
              await copyFileAtomically(backupPath, targetPath).catch(() => {});
            }
          }
          await evictWindowsSignCacheEntry(cacheConfig.cacheDir, group.cacheKey);
          missGroups.push(group);
        }
      }

      if (candidateHits.length > 0) {
        const pathsToVerify = candidateHits.flatMap((hit) => hit.group.paths);
        let verificationMap: Map<string, ReturnType<typeof lookupAuthenticodeInfo> extends infer U ? Exclude<U, undefined> : never> | null =
          null;
        try {
          verificationMap = await inspectAuthenticode(pathsToVerify);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(
            `[forge:sign] batch Authenticode verification failed (${message}); falling back to live signing for ${candidateHits.length} cached group(s)`,
          );
        }

        const nowMs = Date.now();
        for (const hit of candidateHits) {
          const allVerified =
            verificationMap !== null &&
            hit.group.paths.every((targetPath) =>
              matchesSentinelSignature(
                lookupAuthenticodeInfo(verificationMap, targetPath),
                sentinel,
                nowMs,
              ),
            );
          if (allVerified) {
            cacheHitFileCount += hit.group.paths.length;
            await touchWindowsSignCacheEntry(hit.lookup.metadataPath, hit.lookup.metadata, nowMs);
          } else {
            for (const targetPath of hit.group.paths) {
              await copyFileAtomically(hit.backupPath, targetPath);
            }
            if (hit.group.cacheKey) {
              await evictWindowsSignCacheEntry(cacheConfig.cacheDir, hit.group.cacheKey);
            }
            missGroups.push(hit.group);
          }
        }
      }
    } finally {
      await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => {});
    }
  } else {
    missGroups.push(...groups);
  }

  if (cacheHitFileCount > 0) {
    console.log(
      `[forge:sign] Windows PE cache hit for ${cacheHitFileCount}/${remainingTargets.length} resource file(s)`,
    );
  }

  await runWithBoundedConcurrency(missGroups, concurrency, async (group) => {
    const primary = group.paths[0];
    await signOne(primary, signCmd, path.relative(buildPath, primary));
    for (const duplicate of group.paths.slice(1)) {
      await copyFileAtomically(primary, duplicate);
    }
  });

  if (cacheConfig && sentinel && missGroups.length > 0) {
    try {
      const newlySignedPrimaries = missGroups.map((group) => group.paths[0]);
      const signedMap = await inspectAuthenticode(newlySignedPrimaries);
      const nowMs = Date.now();
      for (const group of missGroups) {
        if (!group.cacheKey) continue;
        const sig = lookupAuthenticodeInfo(signedMap, group.paths[0]);
        if (!sig || !matchesSentinelSignature(sig, sentinel, nowMs)) continue;
        await writeWindowsSignCacheEntry({
          cacheDir: cacheConfig.cacheDir,
          key: group.cacheKey,
          unsignedSha256: group.unsignedSha256,
          signedFilePath: group.paths[0],
          signature: sig,
          nowMs,
        });
      }
      await pruneWindowsSignCache(cacheConfig.cacheDir, {
        maxBytes: cacheConfig.maxBytes,
        ttlDays: cacheConfig.ttlDays,
        nowMs,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[forge:sign] failed to populate Windows PE signing cache: ${message}`);
    }
  }

  return targets;
}
