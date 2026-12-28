import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MACOS_NATIVE_BUILD_CACHE_SCHEMA_VERSION = 1;
export const MACOS_NATIVE_BUILD_CACHE_DIR_ENV = 'CINDY_NATIVE_BUILD_CACHE_DIR';
export const MACOS_NATIVE_BUILD_CACHE_ENABLE_ENV = 'CINDY_NATIVE_BUILD_CACHE';
export const MACOS_NATIVE_BUILD_CACHE_MAX_BYTES_ENV = 'CINDY_NATIVE_BUILD_CACHE_MAX_BYTES';
export const MACOS_NATIVE_BUILD_CONCURRENCY_ENV = 'CINDY_NATIVE_BUILD_CONCURRENCY';
export const MACOS_SWIFTPM_SCRATCH_DIR_ENV = 'CINDY_SWIFTPM_SCRATCH_DIR';
export const DEFAULT_MACOS_NATIVE_CACHE_MAX_BYTES = 4 * 1024 * 1024 * 1024;
export const DEFAULT_SWIFTPM_LOCK_STALE_MS = 30 * 60 * 1000;

const DEFAULT_DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_DIR_EXCLUDES = new Set(['.git', '.build', 'build', 'target', 'node_modules']);
const MACHO_ARCH = {
  0x01000007: 'x64',
  0x0100000c: 'arm64',
  7: 'ia32',
};

let cachedToolchainFingerprint = null;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sha256Buffer(data) {
  return createHash('sha256').update(data).digest('hex');
}

function sanitizeSegment(value) {
  const cleaned = String(value || 'target').replace(/[^A-Za-z0-9._-]+/g, '_');
  return cleaned.length > 0 ? cleaned : 'target';
}

export function isMacNativeBuildCacheDisabled(env = process.env) {
  const raw = env[MACOS_NATIVE_BUILD_CACHE_ENABLE_ENV]?.trim().toLowerCase();
  return raw === '0' || raw === 'false';
}

export function resolveMacNativeBuildCacheDir(env = process.env, desktopRoot = DEFAULT_DESKTOP_ROOT) {
  const override = env[MACOS_NATIVE_BUILD_CACHE_DIR_ENV]?.trim();
  if (override) return path.resolve(override);
  return path.join(desktopRoot, 'node_modules', '.cache', 'cindy-macos-native');
}

export function resolveMacNativeBuildCacheMaxBytes(env = process.env) {
  const raw = env[MACOS_NATIVE_BUILD_CACHE_MAX_BYTES_ENV]?.trim();
  if (raw && /^[1-9]\d*$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_MACOS_NATIVE_CACHE_MAX_BYTES;
}

export function resolveMacNativeBuildConcurrency(options = {}) {
  const env = options.env ?? process.env;
  const raw = env[MACOS_NATIVE_BUILD_CONCURRENCY_ENV]?.trim();
  if (raw && /^[1-9]\d*$/.test(raw)) {
    return Math.min(8, Math.max(1, Number.parseInt(raw, 10)));
  }
  const parallelism = options.availableParallelism
    ? options.availableParallelism()
    : os.availableParallelism();
  const safeParallelism = Number.isFinite(parallelism) && parallelism > 0 ? Math.floor(parallelism) : 2;
  return Math.min(4, Math.max(1, safeParallelism));
}

export function resolveSwiftPmScratchBaseDir(env = process.env, desktopRoot = DEFAULT_DESKTOP_ROOT) {
  const override = env[MACOS_SWIFTPM_SCRATCH_DIR_ENV]?.trim();
  if (override) return path.resolve(override);
  return path.join(desktopRoot, 'node_modules', '.cache', 'cindy-swiftpm');
}

export function describeMachoBinary(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) return null;
  const mapCpu = (cpu) => MACHO_ARCH[cpu] ?? `unknown-${(cpu >>> 0).toString(16)}`;
  const magicLE = bytes.readUInt32LE(0);
  if (magicLE === 0xfeedfacf || magicLE === 0xfeedface) {
    return { format: 'macho', arches: [mapCpu(bytes.readInt32LE(4))] };
  }
  const magicBE = bytes.readUInt32BE(0);
  if (magicBE === 0xcafebabe || magicBE === 0xcafebabf) {
    const stride = magicBE === 0xcafebabf ? 32 : 20;
    const count = bytes.readUInt32BE(4);
    if (count === 0 || count > 16 || bytes.length < 8 + count * stride) return null;
    const arches = [];
    for (let index = 0; index < count; index += 1) {
      arches.push(mapCpu(bytes.readInt32BE(8 + index * stride)));
    }
    return { format: 'macho', arches };
  }
  return null;
}

export function validateMachoBinaryForArch(bytes, expectedArch, inspector = describeMachoBinary) {
  const info = inspector(bytes);
  if (!info || info.format !== 'macho' || !Array.isArray(info.arches) || info.arches.length === 0) {
    return { ok: false, reason: 'corrupt or non-Mach-O binary header', arches: [] };
  }
  if (expectedArch === 'universal') {
    const ok = info.arches.includes('x64') && info.arches.includes('arm64');
    return ok
      ? { ok: true, arches: info.arches }
      : { ok: false, reason: `universal Mach-O missing arch (found: ${info.arches.join(',')})`, arches: info.arches };
  }
  if (expectedArch === 'x64' || expectedArch === 'arm64') {
    const ok = info.arches.includes(expectedArch);
    return ok
      ? { ok: true, arches: info.arches }
      : { ok: false, reason: `Mach-O arch [${info.arches.join(',')}] does not match ${expectedArch}`, arches: info.arches };
  }
  return { ok: true, arches: info.arches };
}

function defaultProbeCommand(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    }).trim();
  } catch {
    return '';
  }
}

export function getMacToolchainFingerprint(options = {}) {
  const includeNodeVersion = options.includeNodeVersion === true;
  const nodeVersion = includeNodeVersion ? (options.nodeVersion ?? process.versions.node) : null;
  if (!options.probe && cachedToolchainFingerprint) {
    return { ...cachedToolchainFingerprint, nodeVersion };
  }
  const probe = options.probe ?? defaultProbeCommand;
  const swiftc = probe('xcrun', ['swiftc', '--version']) || probe('swiftc', ['--version']) || 'none';
  const clang = probe('xcrun', ['clang', '--version']) || probe('clang', ['--version']) || 'none';
  const sdkVersion = probe('xcrun', ['--sdk', 'macosx', '--show-sdk-version']) || 'none';
  const xcodebuild = probe('xcodebuild', ['-version']) || 'none';
  const base = { swiftc, clang, sdkVersion, xcodebuild };
  if (!options.probe) {
    cachedToolchainFingerprint = base;
  }
  return { ...base, nodeVersion };
}

export function resetCachedMacToolchainFingerprintForTests() {
  cachedToolchainFingerprint = null;
}

function hashInputPath(hash, entry, label) {
  const inputPath = typeof entry === 'string' ? entry : entry.path;
  const optional = typeof entry === 'object' && entry.optional === true;
  const exclude = new Set([
    ...DEFAULT_DIR_EXCLUDES,
    ...(typeof entry === 'object' && Array.isArray(entry.exclude) ? entry.exclude : []),
  ]);
  let stat;
  try {
    stat = fs.lstatSync(inputPath);
  } catch {
    if (optional) {
      hash.update(`missing:${label}\0`);
      return true;
    }
    return false;
  }
  if (stat.isSymbolicLink()) {
    hash.update(`symlink:${label}:${fs.readlinkSync(inputPath)}\0`);
    return true;
  }
  if (stat.isFile()) {
    const content = fs.readFileSync(inputPath);
    hash.update(`file:${label}:${content.length}:${sha256Buffer(content)}\0`);
    return true;
  }
  if (stat.isDirectory()) {
    hash.update(`dir:${label}\0`);
    const walk = (dirPath, relPrefix) => {
      const dirents = fs.readdirSync(dirPath, { withFileTypes: true });
      dirents.sort((left, right) => compareCodeUnits(left.name, right.name));
      for (const dirent of dirents) {
        if (exclude.has(dirent.name)) continue;
        const childPath = path.join(dirPath, dirent.name);
        const childRel = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
        if (dirent.isDirectory()) {
          hash.update(`d:${label}/${childRel}\0`);
          walk(childPath, childRel);
        } else if (dirent.isSymbolicLink()) {
          hash.update(`l:${label}/${childRel}:${fs.readlinkSync(childPath)}\0`);
        } else if (dirent.isFile()) {
          const content = fs.readFileSync(childPath);
          hash.update(`f:${label}/${childRel}:${content.length}:${sha256Buffer(content)}\0`);
        }
      }
    };
    walk(inputPath, '');
    return true;
  }
  return false;
}

export function computeMacNativeCacheKey(spec) {
  const toolchain =
    spec.toolchain ??
    getMacToolchainFingerprint({
      includeNodeVersion: spec.includeNodeVersion === true,
      probe: spec.probeToolchain,
      nodeVersion: spec.nodeVersion,
    });
  const normalizedInputs = (spec.inputPaths ?? []).map((entry, index) => {
    const rawPath = typeof entry === 'string' ? entry : entry.path;
    const label =
      typeof entry === 'object' && entry.label
        ? entry.label
        : path.normalize(rawPath).replace(/\\/g, '/');
    return { entry, label, index };
  });
  normalizedInputs.sort((left, right) => compareCodeUnits(left.label, right.label) || left.index - right.index);

  const inputHash = createHash('sha256');
  for (const item of normalizedInputs) {
    if (!hashInputPath(inputHash, item.entry, item.label)) {
      return null;
    }
  }
  const inputsDigest = inputHash.digest('hex');

  const extraEnv = {};
  if (spec.extraEnv && typeof spec.extraEnv === 'object') {
    const keys = Object.keys(spec.extraEnv).sort(compareCodeUnits);
    for (const key of keys) {
      const value = spec.extraEnv[key];
      extraEnv[key] = value === undefined ? null : String(value);
    }
  }

  const payload = {
    schemaVersion: MACOS_NATIVE_BUILD_CACHE_SCHEMA_VERSION,
    targetId: spec.targetId,
    arch: spec.arch,
    deploymentTarget: spec.deploymentTarget ?? 'none',
    compilerFlags: Array.isArray(spec.compilerFlags) ? spec.compilerFlags.map(String) : [],
    toolchain,
    extraEnv,
    extraData: spec.extraData ?? null,
    inputsDigest,
  };
  const key = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { key, payload };
}

function isSafeRelativePath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) return false;
  if (path.isAbsolute(relPath)) return false;
  const parts = relPath.split(/[\\/]+/);
  return parts.every((part) => part !== '' && part !== '.' && part !== '..');
}

function collectFilesFromOutput(output, outputIndex) {
  const files = [];
  const dirs = [];
  if (output.type === 'file') {
    const stat = fs.statSync(output.path);
    if (!stat.isFile()) {
      throw new Error(`Expected built file at ${output.path}`);
    }
    const baseName = sanitizeSegment(output.cacheName || path.basename(output.path));
    files.push({
      outputIndex,
      entryRelPath: '',
      relPath: `${outputIndex}/${baseName}`,
      sourcePath: output.path,
      mode: output.mode ?? (stat.mode & 0o777),
      macho: output.macho === true,
    });
    return { files, dirs };
  }
  if (output.type === 'dir') {
    const stat = fs.statSync(output.path);
    if (!stat.isDirectory()) {
      throw new Error(`Expected built directory at ${output.path}`);
    }
    const machoSet = new Set(
      (output.machoRelPaths ?? []).map((rel) => rel.replace(/\\/g, '/')),
    );
    const walk = (dirPath, relPrefix) => {
      const dirents = fs.readdirSync(dirPath, { withFileTypes: true });
      dirents.sort((left, right) => compareCodeUnits(left.name, right.name));
      for (const dirent of dirents) {
        const childPath = path.join(dirPath, dirent.name);
        const childRel = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
        if (dirent.isDirectory()) {
          dirs.push({ outputIndex, entryRelPath: childRel });
          walk(childPath, childRel);
        } else if (dirent.isFile()) {
          const childStat = fs.statSync(childPath);
          files.push({
            outputIndex,
            entryRelPath: childRel,
            relPath: `${outputIndex}/${childRel}`,
            sourcePath: childPath,
            mode: childStat.mode & 0o777,
            macho: machoSet.has(childRel),
          });
        }
      }
    };
    walk(output.path, '');
    return { files, dirs };
  }
  throw new Error(`Unsupported native cache output type: ${String(output.type)}`);
}

function resolveMachoFlagForManifestEntry(outputs, entry) {
  const output = outputs[entry.outputIndex];
  if (!output) return false;
  if (output.type === 'file') return output.macho === true;
  if (output.type === 'dir') {
    const machoSet = new Set(
      (output.machoRelPaths ?? []).map((rel) => rel.replace(/\\/g, '/')),
    );
    return machoSet.has(entry.entryRelPath);
  }
  return false;
}

function removeDirectoryBestEffort(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
  }
}

function tryRestoreCacheEntry(entryDir, spec, outputs, inspector, logger) {
  const manifestPath = path.join(entryDir, 'manifest.json');
  const payloadRoot = path.join(entryDir, 'payload');
  if (!fs.existsSync(manifestPath)) return false;

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    logger.warn(`[native-cache] evicting unreadable manifest for ${spec.targetId}`);
    removeDirectoryBestEffort(entryDir);
    return false;
  }

  if (
    !manifest ||
    manifest.schemaVersion !== MACOS_NATIVE_BUILD_CACHE_SCHEMA_VERSION ||
    manifest.targetId !== spec.targetId ||
    manifest.arch !== spec.arch ||
    manifest.outputCount !== outputs.length ||
    !Array.isArray(manifest.files) ||
    manifest.files.length === 0
  ) {
    logger.warn(`[native-cache] evicting invalid manifest for ${spec.targetId}`);
    removeDirectoryBestEffort(entryDir);
    return false;
  }

  const coveredOutputs = new Set();
  const filesByOutput = new Map();
  const verifiedMachoByOutput = new Map();
  const verifiedFiles = [];
  for (const fileEntry of manifest.files) {
    if (
      !fileEntry ||
      !Number.isInteger(fileEntry.outputIndex) ||
      fileEntry.outputIndex < 0 ||
      fileEntry.outputIndex >= outputs.length ||
      !isSafeRelativePath(fileEntry.relPath) ||
      typeof fileEntry.size !== 'number' ||
      typeof fileEntry.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(fileEntry.sha256)
    ) {
      logger.warn(`[native-cache] evicting malformed file entry for ${spec.targetId}`);
      removeDirectoryBestEffort(entryDir);
      return false;
    }
    const output = outputs[fileEntry.outputIndex];
    if (output.type === 'dir' && !isSafeRelativePath(fileEntry.entryRelPath)) {
      logger.warn(`[native-cache] evicting invalid relative path for ${spec.targetId}`);
      removeDirectoryBestEffort(entryDir);
      return false;
    }
    const cachedFilePath = path.join(payloadRoot, ...fileEntry.relPath.split('/'));
    let bytes;
    try {
      bytes = fs.readFileSync(cachedFilePath);
    } catch {
      logger.warn(`[native-cache] evicting missing cached payload for ${spec.targetId}`);
      removeDirectoryBestEffort(entryDir);
      return false;
    }
    if (bytes.length !== fileEntry.size || sha256Buffer(bytes) !== fileEntry.sha256) {
      logger.warn(`[native-cache] evicting corrupt cached payload for ${spec.targetId}`);
      removeDirectoryBestEffort(entryDir);
      return false;
    }
    if (resolveMachoFlagForManifestEntry(outputs, fileEntry)) {
      const check = validateMachoBinaryForArch(bytes, spec.arch, inspector);
      if (!check.ok) {
        logger.warn(`[native-cache] evicting invalid Mach-O for ${spec.targetId}: ${check.reason}`);
        removeDirectoryBestEffort(entryDir);
        return false;
      }
      if (!verifiedMachoByOutput.has(fileEntry.outputIndex)) {
        verifiedMachoByOutput.set(fileEntry.outputIndex, new Set());
      }
      verifiedMachoByOutput.get(fileEntry.outputIndex).add(fileEntry.entryRelPath);
    }
    coveredOutputs.add(fileEntry.outputIndex);
    if (!filesByOutput.has(fileEntry.outputIndex)) {
      filesByOutput.set(fileEntry.outputIndex, new Set());
    }
    filesByOutput.get(fileEntry.outputIndex).add(fileEntry.entryRelPath);
    verifiedFiles.push({ fileEntry, cachedFilePath });
  }

  const manifestDirs = Array.isArray(manifest.dirs) ? manifest.dirs : [];
  for (const dirEntry of manifestDirs) {
    if (
      !dirEntry ||
      !Number.isInteger(dirEntry.outputIndex) ||
      dirEntry.outputIndex < 0 ||
      dirEntry.outputIndex >= outputs.length ||
      !isSafeRelativePath(dirEntry.entryRelPath)
    ) {
      logger.warn(`[native-cache] evicting malformed directory entry for ${spec.targetId}`);
      removeDirectoryBestEffort(entryDir);
      return false;
    }
    coveredOutputs.add(dirEntry.outputIndex);
  }

  for (let index = 0; index < outputs.length; index += 1) {
    const output = outputs[index];
    const outputFiles = filesByOutput.get(index);
    if (output.type === 'file') {
      if (!coveredOutputs.has(index) || !outputFiles || outputFiles.size === 0) {
        logger.warn(`[native-cache] evicting incomplete cache entry for ${spec.targetId}`);
        removeDirectoryBestEffort(entryDir);
        return false;
      }
      continue;
    }
    if (output.type === 'dir') {
      const hasFiles = Boolean(outputFiles && outputFiles.size > 0);
      if (!hasFiles && output.allowEmpty !== true) {
        logger.warn(`[native-cache] evicting incomplete directory output for ${spec.targetId}`);
        removeDirectoryBestEffort(entryDir);
        return false;
      }
      const requiredMachoPaths = Array.isArray(output.machoRelPaths) ? output.machoRelPaths : [];
      const verifiedSet = verifiedMachoByOutput.get(index);
      for (const rel of requiredMachoPaths) {
        const normalizedRel = String(rel).replace(/\\/g, '/');
        if (!verifiedSet || !verifiedSet.has(normalizedRel)) {
          logger.warn(
            `[native-cache] evicting missing Mach-O entry ${normalizedRel} for ${spec.targetId}`,
          );
          removeDirectoryBestEffort(entryDir);
          return false;
        }
      }
    }
  }

  for (let index = 0; index < outputs.length; index += 1) {
    const output = outputs[index];
    if (output.type === 'dir') {
      fs.rmSync(output.path, { recursive: true, force: true });
      fs.mkdirSync(output.path, { recursive: true });
    }
  }

  for (const dirEntry of manifestDirs) {
    const output = outputs[dirEntry.outputIndex];
    if (output.type === 'dir') {
      fs.mkdirSync(path.join(output.path, ...dirEntry.entryRelPath.split('/')), { recursive: true });
    }
  }

  for (const { fileEntry, cachedFilePath } of verifiedFiles) {
    const output = outputs[fileEntry.outputIndex];
    const destPath =
      output.type === 'file'
        ? output.path
        : path.join(output.path, ...fileEntry.entryRelPath.split('/'));
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpDest = `${destPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.copyFileSync(cachedFilePath, tmpDest);
      const mode = output.type === 'file' && output.mode !== undefined ? output.mode : fileEntry.mode;
      if (process.platform !== 'win32' && typeof mode === 'number' && mode > 0) {
        fs.chmodSync(tmpDest, mode);
      }
      fs.renameSync(tmpDest, destPath);
    } catch (error) {
      try {
        fs.rmSync(tmpDest, { force: true });
      } catch {
      }
      throw error;
    }
  }

  try {
    const now = new Date();
    fs.utimesSync(entryDir, now, now);
  } catch {
  }

  return true;
}

function storeCacheEntry(cacheDir, targetDir, entryDir, spec, outputs, inspector, maxBytes, logger) {
  const allFiles = [];
  const allDirs = [];
  const collectedFilesByOutput = new Map();
  for (let index = 0; index < outputs.length; index += 1) {
    const output = outputs[index];
    const collected = collectFilesFromOutput(output, index);
    if (output.type === 'dir' && collected.files.length === 0 && output.allowEmpty !== true) {
      logger.warn(`[native-cache] skip storing ${spec.targetId}: empty directory output at ${output.path}`);
      return;
    }
    const relSet = new Set(collected.files.map((item) => item.entryRelPath));
    collectedFilesByOutput.set(index, relSet);
    if (output.type === 'dir' && Array.isArray(output.machoRelPaths)) {
      for (const rel of output.machoRelPaths) {
        const normalizedRel = String(rel).replace(/\\/g, '/');
        if (!relSet.has(normalizedRel)) {
          logger.warn(
            `[native-cache] skip storing ${spec.targetId}: missing declared Mach-O output ${normalizedRel}`,
          );
          return;
        }
      }
    }
    allFiles.push(...collected.files);
    allDirs.push(...collected.dirs);
  }

  if (allFiles.length === 0) return;

  fs.mkdirSync(targetDir, { recursive: true });
  const tmpDir = path.join(
    targetDir,
    `.tmp-${path.basename(entryDir)}-${process.pid}-${randomBytes(4).toString('hex')}`,
  );
  const tmpPayloadRoot = path.join(tmpDir, 'payload');

  try {
    fs.mkdirSync(tmpPayloadRoot, { recursive: true });
    const manifestFiles = [];
    let totalBytes = 0;

    for (const item of allFiles) {
      const bytes = fs.readFileSync(item.sourcePath);
      let machoArchs;
      if (item.macho) {
        const check = validateMachoBinaryForArch(bytes, spec.arch, inspector);
        if (!check.ok) {
          logger.warn(`[native-cache] skip storing ${spec.targetId}: ${check.reason}`);
          return;
        }
        machoArchs = check.arches;
      }
      const destPayloadPath = path.join(tmpPayloadRoot, ...item.relPath.split('/'));
      fs.mkdirSync(path.dirname(destPayloadPath), { recursive: true });
      fs.writeFileSync(destPayloadPath, bytes);
      if (process.platform !== 'win32' && typeof item.mode === 'number' && item.mode > 0) {
        fs.chmodSync(destPayloadPath, item.mode);
      }
      totalBytes += bytes.length;
      manifestFiles.push({
        outputIndex: item.outputIndex,
        entryRelPath: item.entryRelPath,
        relPath: item.relPath,
        mode: item.mode,
        size: bytes.length,
        sha256: sha256Buffer(bytes),
        ...(machoArchs ? { machoArchs } : {}),
      });
    }

    const manifest = {
      schemaVersion: MACOS_NATIVE_BUILD_CACHE_SCHEMA_VERSION,
      targetId: spec.targetId,
      arch: spec.arch,
      outputCount: outputs.length,
      totalBytes,
      createdAt: new Date().toISOString(),
      files: manifestFiles,
      dirs: allDirs,
    };
    fs.writeFileSync(path.join(tmpDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    try {
      fs.renameSync(tmpDir, entryDir);
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined;
      if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'EPERM' || code === 'EACCES') {
        if (fs.existsSync(path.join(entryDir, 'manifest.json'))) {
          removeDirectoryBestEffort(tmpDir);
        } else {
          removeDirectoryBestEffort(entryDir);
          fs.renameSync(tmpDir, entryDir);
        }
      } else {
        throw error;
      }
    }

    pruneMacNativeCache(cacheDir, maxBytes, entryDir);
  } finally {
    if (fs.existsSync(tmpDir)) {
      removeDirectoryBestEffort(tmpDir);
    }
  }
}

function directoryByteSize(dirPath) {
  let total = 0;
  let dirents;
  try {
    dirents = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const dirent of dirents) {
    const child = path.join(dirPath, dirent.name);
    if (dirent.isDirectory()) {
      total += directoryByteSize(child);
    } else if (dirent.isFile()) {
      try {
        total += fs.statSync(child).size;
      } catch {
      }
    }
  }
  return total;
}

export function pruneMacNativeCache(cacheDir, maxBytes = DEFAULT_MACOS_NATIVE_CACHE_MAX_BYTES, protectedEntryDir) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0 || !fs.existsSync(cacheDir)) {
    return { removed: [], remainingBytes: 0 };
  }
  const normalizedProtected = protectedEntryDir ? path.resolve(protectedEntryDir) : null;
  const entries = [];
  let targetDirs;
  try {
    targetDirs = fs.readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return { removed: [], remainingBytes: 0 };
  }

  for (const targetDirent of targetDirs) {
    if (!targetDirent.isDirectory()) continue;
    const targetDir = path.join(cacheDir, targetDirent.name);
    let hashDirs;
    try {
      hashDirs = fs.readdirSync(targetDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const hashDirent of hashDirs) {
      if (!hashDirent.isDirectory() || hashDirent.name.startsWith('.tmp-')) continue;
      const fullEntryDir = path.resolve(path.join(targetDir, hashDirent.name));
      try {
        const stat = fs.statSync(fullEntryDir);
        const bytes = directoryByteSize(fullEntryDir);
        entries.push({ path: fullEntryDir, mtimeMs: stat.mtimeMs, bytes });
      } catch {
      }
    }
  }

  let totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  if (totalBytes <= maxBytes) {
    return { removed: [], remainingBytes: totalBytes };
  }

  entries.sort((left, right) => left.mtimeMs - right.mtimeMs || compareCodeUnits(left.path, right.path));
  const removed = [];
  for (const entry of entries) {
    if (totalBytes <= maxBytes) break;
    if (normalizedProtected && entry.path === normalizedProtected) continue;
    removeDirectoryBestEffort(entry.path);
    totalBytes -= entry.bytes;
    removed.push(entry.path);
  }
  return { removed, remainingBytes: totalBytes };
}

export function withMacNativeBuildCacheSync(options, buildFn) {
  const env = options.env ?? process.env;
  const logger = options.logger ?? console;
  const inspector = options.describeBinary ?? describeMachoBinary;
  const disabled = options.disabled ?? isMacNativeBuildCacheDisabled(env);

  if (disabled) {
    buildFn();
    return { cacheHit: false, cacheKey: null, entryDir: null };
  }

  let descriptor = null;
  let cacheDir = null;
  let targetDir = null;
  let entryDir = null;
  try {
    descriptor = computeMacNativeCacheKey(options);
    if (descriptor) {
      cacheDir = options.cacheDir ?? resolveMacNativeBuildCacheDir(env, options.desktopRoot);
      targetDir = path.join(cacheDir, sanitizeSegment(options.targetId));
      entryDir = path.join(targetDir, descriptor.key);
      if (tryRestoreCacheEntry(entryDir, options, options.outputs, inspector, logger)) {
        logger.log(`[native-cache] hit ${options.targetId} (${options.arch}, ${descriptor.key.slice(0, 12)})`);
        return { cacheHit: true, cacheKey: descriptor.key, entryDir };
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`[native-cache] read fallback for ${options.targetId}: ${message}`);
  }

  buildFn();

  if (descriptor && cacheDir && targetDir && entryDir) {
    try {
      const maxBytes = options.maxBytes ?? resolveMacNativeBuildCacheMaxBytes(env);
      storeCacheEntry(cacheDir, targetDir, entryDir, options, options.outputs, inspector, maxBytes, logger);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`[native-cache] write skipped for ${options.targetId}: ${message}`);
    }
  }

  return { cacheHit: false, cacheKey: descriptor?.key ?? null, entryDir };
}

export async function withMacNativeBuildCache(options, buildFn) {
  const env = options.env ?? process.env;
  const logger = options.logger ?? console;
  const inspector = options.describeBinary ?? describeMachoBinary;
  const disabled = options.disabled ?? isMacNativeBuildCacheDisabled(env);

  if (disabled) {
    await buildFn();
    return { cacheHit: false, cacheKey: null, entryDir: null };
  }

  let descriptor = null;
  let cacheDir = null;
  let targetDir = null;
  let entryDir = null;
  try {
    descriptor = computeMacNativeCacheKey(options);
    if (descriptor) {
      cacheDir = options.cacheDir ?? resolveMacNativeBuildCacheDir(env, options.desktopRoot);
      targetDir = path.join(cacheDir, sanitizeSegment(options.targetId));
      entryDir = path.join(targetDir, descriptor.key);
      if (tryRestoreCacheEntry(entryDir, options, options.outputs, inspector, logger)) {
        logger.log(`[native-cache] hit ${options.targetId} (${options.arch}, ${descriptor.key.slice(0, 12)})`);
        return { cacheHit: true, cacheKey: descriptor.key, entryDir };
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`[native-cache] read fallback for ${options.targetId}: ${message}`);
  }

  await buildFn();

  if (descriptor && cacheDir && targetDir && entryDir) {
    try {
      const maxBytes = options.maxBytes ?? resolveMacNativeBuildCacheMaxBytes(env);
      storeCacheEntry(cacheDir, targetDir, entryDir, options, options.outputs, inspector, maxBytes, logger);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`[native-cache] write skipped for ${options.targetId}: ${message}`);
    }
  }

  return { cacheHit: false, cacheKey: descriptor?.key ?? null, entryDir };
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : undefined;
    return code === 'EPERM';
  }
}

function readLockOwner(lockDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function acquireSwiftPmScratchLock(scratchDir, options = {}) {
  const lockDir = `${scratchDir}.lock`;
  const staleMs = options.staleMs ?? DEFAULT_SWIFTPM_LOCK_STALE_MS;
  const nowMs = options.now ? options.now() : Date.now();
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const fallbackParent = options.fallbackParentDir ?? os.tmpdir();
  const token = `${process.pid}-${nowMs}-${randomBytes(6).toString('hex')}`;

  const createFallback = () => {
    const fallbackDir = fs.mkdtempSync(path.join(fallbackParent, 'cindy-swiftpm-fallback-'));
    return {
      acquired: false,
      isFallback: true,
      scratchDir: fallbackDir,
      lockDir,
      release() {
        removeDirectoryBestEffort(fallbackDir);
      },
    };
  };

  try {
    fs.mkdirSync(path.dirname(lockDir), { recursive: true });
  } catch {
    return createFallback();
  }

  const tryMkdirLock = () => {
    try {
      fs.mkdirSync(lockDir);
      return true;
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined;
      if (code === 'EEXIST') return false;
      throw error;
    }
  };

  let locked = false;
  try {
    locked = tryMkdirLock();
    if (!locked) {
      const owner = readLockOwner(lockDir);
      let lockMtimeMs = nowMs;
      try {
        lockMtimeMs = fs.statSync(lockDir).mtimeMs;
      } catch {
      }
      const createdAtMs =
        owner && typeof owner.createdAtMs === 'number' ? owner.createdAtMs : lockMtimeMs;
      const ageMs = nowMs - createdAtMs;
      const ownerAlive = owner && typeof owner.pid === 'number' ? isPidAlive(owner.pid) : false;
      const observedStaleToken = owner && typeof owner.token === 'string' ? owner.token : null;
      if (ageMs >= staleMs && !ownerAlive) {
        const staleTarget = `${lockDir}.stale.${process.pid}.${randomBytes(4).toString('hex')}`;
        try {
          if (typeof options.onBeforeStaleRename === 'function') {
            options.onBeforeStaleRename();
          }
          fs.renameSync(lockDir, staleTarget);
          const movedOwner = readLockOwner(staleTarget);
          const tokenMatches =
            observedStaleToken !== null
              ? movedOwner?.token === observedStaleToken
              : movedOwner === null;
          const movedAlive =
            movedOwner && typeof movedOwner.pid === 'number' ? isPidAlive(movedOwner.pid) : false;
          if (!tokenMatches || movedAlive) {
            try {
              fs.renameSync(staleTarget, lockDir);
            } catch {
            }
            locked = false;
          } else {
            removeDirectoryBestEffort(staleTarget);
            locked = tryMkdirLock();
          }
        } catch {
          locked = false;
        }
      }
    }
  } catch {
    return createFallback();
  }

  if (!locked) {
    return createFallback();
  }

  const ownerPath = path.join(lockDir, 'owner.json');
  const tmpOwnerPath = path.join(lockDir, `.owner.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(
      tmpOwnerPath,
      `${JSON.stringify({ pid: process.pid, createdAtMs: nowMs, token })}\n`,
      'utf8',
    );
    fs.renameSync(tmpOwnerPath, ownerPath);
    fs.mkdirSync(scratchDir, { recursive: true });
  } catch {
    removeDirectoryBestEffort(lockDir);
    return createFallback();
  }

  let released = false;
  return {
    acquired: true,
    isFallback: false,
    scratchDir,
    lockDir,
    release() {
      if (released) return;
      released = true;
      try {
        const current = readLockOwner(lockDir);
        if (current && current.token === token) {
          try {
            fs.rmSync(ownerPath, { force: true });
          } catch {
          }
          try {
            fs.rmdirSync(lockDir);
          } catch {
          }
        }
      } catch {
      }
    },
  };
}

export function createNativeBuildPool(concurrency) {
  const maxConcurrency = Math.max(1, Math.floor(concurrency));
  let active = 0;
  const queue = [];

  return async (task) => {
    if (active < maxConcurrency) {
      active += 1;
    } else {
      await new Promise((resolve) => {
        queue.push(resolve);
      });
    }
    try {
      return await task();
    } finally {
      const next = queue.shift();
      if (next) {
        next();
      } else {
        active -= 1;
      }
    }
  };
}

export async function runBufferedCommand(command, args, options = {}) {
  const label = options.label || command;
  const writeStdout = options.writeStdout ?? ((chunk) => process.stdout.write(chunk));
  const writeStderr = options.writeStderr ?? ((chunk) => process.stderr.write(chunk));

  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: options.windowsHide ?? true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout?.on('data', (chunk) => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr?.on('data', (chunk) => stderrChunks.push(Buffer.from(chunk)));
    child.on('error', (error) => {
      reject(new Error(`[${label}] failed to spawn ${command}: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      const emitPrefixed = (text, sink) => {
        const trimmed = text.trimEnd();
        if (!trimmed) return;
        for (const line of trimmed.split(/\r?\n/)) {
          sink(`[${label}] ${line}\n`);
        }
      };
      if (options.suppressOutputOnSuccess !== true || code !== 0) {
        emitPrefixed(stdout, writeStdout);
        emitPrefixed(stderr, writeStderr);
      }
      if (code !== 0) {
        reject(
          new Error(
            `[${label}] ${command} exited with ${signal ? `signal ${signal}` : `code ${code}`}`,
          ),
        );
        return;
      }
      resolve({ stdout, stderr, code });
    });
  });
}
