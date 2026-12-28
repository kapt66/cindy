import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopClientBuildEnv } from '../../../../scripts/shared/client-endpoint-build-env.mjs';

export const VITE_BUILD_CACHE_SCHEMA_VERSION = 1;
export const VITE_BUILD_CACHE_DIR_ENV = 'CINDY_VITE_BUILD_CACHE_DIR';
export const VITE_BUILD_CACHE_ENABLE_ENV = 'CINDY_VITE_BUILD_CACHE';
export const VITE_BUILD_CACHE_MAX_BYTES_ENV = 'CINDY_VITE_BUILD_CACHE_MAX_BYTES';
export const VITE_BUILD_CACHE_MAX_ENTRIES_ENV = 'CINDY_VITE_BUILD_CACHE_MAX_ENTRIES';
export const DEFAULT_VITE_CACHE_MAX_BYTES = 4 * 1024 * 1024 * 1024;
export const DEFAULT_VITE_CACHE_MAX_ENTRIES = 4;

export const VITE_MAIN_DEFINE_ENV_KEYS = [
  'CINDY_WEBAUTHN_APPLE_TEAM_ID',
  'TRIAGE_BOT_TOKEN',
  'VITE_CINDY_AUTH_REGION',
  'VITE_CINDY_ORCA_TEAM_MODE',
  'VITE_ENDPOINT_MANIFEST_BASE_URL',
  'VITE_ENDPOINT_MANIFEST_PEER_BASE_URL',
  'XDT_CDN_BASE_URL',
  'XDT_FILO_GOOGLE_CLIENT_ID',
  'XDT_FILO_GOOGLE_CLIENT_SECRET',
  'XDT_UTILITY_MODEL',
  'XDT_UTILITY_MODEL_PROVIDER',
  'XDT_UTILITY_MODEL_PROVIDER_CHAIN',
  'XDT_VOICE_INPUT_ASR_PROVIDER',
  'XDT_VOICE_INPUT_DICTIONARY_TEXT_DEBUG',
  'XDT_VOICE_INPUT_DISABLE_PRECONNECT',
  'XDT_VOICE_INPUT_DISABLE_REFINER_PREWARM',
  'XDT_VOICE_INPUT_REFINER_KEEPALIVE_MS',
  'XDT_VOICE_INPUT_REFINER_MODEL',
  'XDT_VOICE_INPUT_REFINER_PROVIDER',
  'XDT_VOICE_INPUT_REFINER_TIMING',
];

export const REQUIRED_VITE_BUILD_ARTIFACTS = [
  { path: 'build/index.js', type: 'file' },
  { path: 'build/preload.js', type: 'file' },
  { path: 'build/catalog/provider-models.json', type: 'file' },
  { path: 'build/i18n-locales', type: 'dir' },
  { path: 'renderer/main_window/index.html', type: 'file' },
  { path: 'renderer/desktop_capture/index.html', type: 'file' },
  { path: 'renderer/main_window/pdfjs', type: 'dir' },
];

const DEFAULT_DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sha256Buffer(data) {
  return createHash('sha256').update(data).digest('hex');
}

function stableJsonStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort(compareCodeUnits);
  const parts = [];
  for (const key of keys) {
    if (value[key] === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${stableJsonStringify(value[key])}`);
  }
  return `{${parts.join(',')}}`;
}

export function isViteBuildCacheDisabled(env = process.env) {
  const raw = env[VITE_BUILD_CACHE_ENABLE_ENV]?.trim().toLowerCase();
  return raw === '0' || raw === 'false';
}

export function resolveViteBuildCacheDir(env = process.env, explicitCacheDir) {
  const raw = explicitCacheDir?.trim() || env[VITE_BUILD_CACHE_DIR_ENV]?.trim();
  return raw ? path.resolve(raw) : null;
}

export function resolveViteBuildCacheMaxBytes(env = process.env) {
  const raw = env[VITE_BUILD_CACHE_MAX_BYTES_ENV]?.trim();
  if (raw && /^[1-9]\d*$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_VITE_CACHE_MAX_BYTES;
}

export function resolveViteBuildCacheMaxEntries(env = process.env) {
  const raw = env[VITE_BUILD_CACHE_MAX_ENTRIES_ENV]?.trim();
  if (raw && /^[1-9]\d*$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_VITE_CACHE_MAX_ENTRIES;
}

export function normalizeVitePlatformCategory(platform) {
  return platform === 'darwin' || platform === 'mas' ? 'darwin' : platform;
}

function resolveVitePackageVersion(desktopRoot) {
  try {
    const req = createRequire(path.join(desktopRoot, 'package.json'));
    const pkg = req('vite/package.json');
    return typeof pkg?.version === 'string' && pkg.version ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function checkCleanViteBuildTree(repoRoot, desktopRoot, deps) {
  const effectiveDeps = deps ?? {
    git: (args) =>
      execFileSync('git', args, {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 5000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    readPackage: () => fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'),
  };

  try {
    const commit = effectiveDeps.git(['rev-parse', 'HEAD']).trim();
    if (!/^[a-f0-9]{40}$/.test(commit)) {
      return { clean: false, reason: 'invalid-head-commit' };
    }
    const status = effectiveDeps.git([
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=normal',
    ]);
    if (status.length > 0) {
      if (status !== ' M apps/desktop/package.json\0') {
        return { clean: false, reason: 'dirty-worktree' };
      }
      const original = JSON.parse(effectiveDeps.git(['show', 'HEAD:apps/desktop/package.json']));
      const packaged = JSON.parse(effectiveDeps.readPackage());
      if (
        !original ||
        typeof original !== 'object' ||
        Array.isArray(original) ||
        !packaged ||
        typeof packaged !== 'object' ||
        Array.isArray(packaged)
      ) {
        return { clean: false, reason: 'invalid-package-json' };
      }
      delete original.version;
      delete packaged.version;
      if (stableJsonStringify(original) !== stableJsonStringify(packaged)) {
        return { clean: false, reason: 'package-json-non-version-change' };
      }
    }
    if (effectiveDeps.git(['rev-parse', 'HEAD']).trim() !== commit) {
      return { clean: false, reason: 'head-moved' };
    }
    return { clean: true, commit };
  } catch {
    return { clean: false, reason: 'git-unavailable' };
  }
}

function hashOptionalFile(filePath) {
  try {
    return sha256Buffer(fs.readFileSync(filePath));
  } catch {
    return 'missing';
  }
}

function hashMatchingDirectoryFiles(dirPath, pattern) {
  const hash = createHash('sha256');
  let entries;
  try {
    entries = fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((entry) => entry.isFile() && pattern.test(entry.name))
      .map((entry) => entry.name)
      .sort(compareCodeUnits);
  } catch {
    return 'missing';
  }
  for (const name of entries) {
    const content = fs.readFileSync(path.join(dirPath, name));
    hash.update(`${name}:${content.length}:${sha256Buffer(content)}\0`);
  }
  return hash.digest('hex');
}

function hashEnvSubset(env, keys) {
  const hash = createHash('sha256');
  const sorted = [...keys].sort(compareCodeUnits);
  for (const key of sorted) {
    const hasOwn = Object.prototype.hasOwnProperty.call(env, key);
    const val = hasOwn ? env[key] : undefined;
    if (val === undefined) {
      hash.update(`${key}:<undef>\0`);
    } else {
      hash.update(`${key}:${Buffer.byteLength(val, 'utf8')}:${val}\0`);
    }
  }
  return hash.digest('hex');
}

export function evaluateForgeViteCache(options = {}) {
  const env = options.env ?? process.env;
  if (options.isProd === false) {
    return { eligible: false, reason: 'not-prod' };
  }
  if (options.serialCiVite === true) {
    return { eligible: false, reason: 'serial-ci-vite' };
  }
  if (isViteBuildCacheDisabled(env)) {
    return { eligible: false, reason: 'disabled' };
  }
  const cacheDir = resolveViteBuildCacheDir(env, options.cacheDir);
  if (!cacheDir) {
    return { eligible: false, reason: 'no-cache-dir' };
  }
  if (env.CINDY_FORGE_HANDOVER?.trim()) {
    return { eligible: false, reason: 'managed-handover' };
  }

  const desktopRoot = options.desktopRoot ? path.resolve(options.desktopRoot) : DEFAULT_DESKTOP_ROOT;
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : path.resolve(desktopRoot, '..', '..');

  const tree = checkCleanViteBuildTree(repoRoot, desktopRoot, options.gitDeps);
  if (!tree.clean) {
    return { eligible: false, reason: tree.reason };
  }

  const platform = options.platform || env.ELECTRON_FORGE_PLATFORM || process.platform;
  const platformCategory = normalizeVitePlatformCategory(platform);
  const mode = env.NODE_ENV?.trim() || 'production';
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const viteVersion = options.viteVersion ?? resolveVitePackageVersion(desktopRoot);
  const authRegion = env.CINDY_AUTH_REGION?.trim() || '';

  let clientBuildEnv;
  try {
    const resolveClientEnv = options.resolveClientBuildEnv ?? desktopClientBuildEnv;
    clientBuildEnv = resolveClientEnv({
      allowEnvOverride: false,
      authRegion: authRegion || 'global',
      repoRoot,
    });
  } catch {
    return { eligible: false, reason: 'endpoint-config-unavailable' };
  }

  const vitePrefixKeys = Object.keys(env)
    .filter((key) => key.startsWith('VITE_'))
    .sort(compareCodeUnits);

  const payload = {
    schemaVersion: VITE_BUILD_CACHE_SCHEMA_VERSION,
    platformCategory,
    mode,
    nodeVersion,
    viteVersion,
    sourceCommit: tree.commit,
    pnpmLockSha256: hashOptionalFile(path.join(repoRoot, 'pnpm-lock.yaml')),
    endpointConfigsSha256: hashMatchingDirectoryFiles(
      path.join(repoRoot, 'config'),
      /^endpoint.*\.json$/,
    ),
    authRegion: authRegion || 'global',
    clientBuildEnvSha256: sha256Buffer(stableJsonStringify(clientBuildEnv)),
    mainDefineEnvSha256: hashEnvSubset(env, VITE_MAIN_DEFINE_ENV_KEYS),
    viteEnvSha256: hashEnvSubset(env, vitePrefixKeys),
    dotenvSha256: hashMatchingDirectoryFiles(desktopRoot, /^\.env/),
  };
  const key = sha256Buffer(stableJsonStringify(payload));
  const entryDir = path.join(cacheDir, key);
  return {
    eligible: true,
    descriptor: {
      key,
      cacheDir,
      entryDir,
      payload,
    },
  };
}

function isSafeRelativePath(relPath) {
  if (!relPath || path.isAbsolute(relPath)) return false;
  const parts = relPath.split(/[\\/]+/);
  return parts.every((part) => part !== '' && part !== '.' && part !== '..');
}

function removeDirectoryBestEffort(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
  }
}

function hasRequiredArtifactsOnDisk(rootDir, requiredArtifacts) {
  for (const artifact of requiredArtifacts) {
    const full = path.join(rootDir, ...artifact.path.split('/'));
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      return { ok: false, missing: artifact.path };
    }
    if (artifact.type === 'file') {
      if (!stat.isFile() || stat.size === 0) {
        return { ok: false, missing: artifact.path };
      }
    } else if (artifact.type === 'dir') {
      if (!stat.isDirectory()) {
        return { ok: false, missing: artifact.path };
      }
      if (fs.readdirSync(full).length === 0) {
        return { ok: false, missing: artifact.path };
      }
    }
  }
  return { ok: true };
}

function collectDirectoryEntries(rootDir) {
  const files = [];
  const dirs = [];
  const walk = (currentDir, relPrefix) => {
    const dirents = fs.readdirSync(currentDir, { withFileTypes: true });
    dirents.sort((left, right) => compareCodeUnits(left.name, right.name));
    for (const dirent of dirents) {
      const childPath = path.join(currentDir, dirent.name);
      const childRel = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        dirs.push(childRel);
        walk(childPath, childRel);
      } else if (dirent.isFile()) {
        const stat = fs.statSync(childPath);
        files.push({ relPath: childRel, sourcePath: childPath, mode: stat.mode & 0o777 });
      }
    }
  };
  walk(rootDir, '');
  return { files, dirs };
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

export function pruneForgeViteCache(cacheDir, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_VITE_CACHE_MAX_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_VITE_CACHE_MAX_ENTRIES;
  if (!fs.existsSync(cacheDir)) {
    return { removed: [], remainingBytes: 0, remainingEntries: 0 };
  }
  const normalizedProtected = options.protectedEntryDir
    ? path.resolve(options.protectedEntryDir)
    : null;
  const entries = [];
  let dirents;
  try {
    dirents = fs.readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return { removed: [], remainingBytes: 0, remainingEntries: 0 };
  }
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith('.tmp-')) continue;
    const entryPath = path.resolve(path.join(cacheDir, dirent.name));
    try {
      const stat = fs.statSync(entryPath);
      entries.push({ path: entryPath, mtimeMs: stat.mtimeMs, bytes: directoryByteSize(entryPath) });
    } catch {
    }
  }

  let totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  let remainingCount = entries.length;
  if (totalBytes <= maxBytes && remainingCount <= maxEntries) {
    return { removed: [], remainingBytes: totalBytes, remainingEntries: remainingCount };
  }

  entries.sort(
    (left, right) => left.mtimeMs - right.mtimeMs || compareCodeUnits(left.path, right.path),
  );
  const removed = [];
  for (const entry of entries) {
    if (totalBytes <= maxBytes && remainingCount <= maxEntries) break;
    if (normalizedProtected && entry.path === normalizedProtected) continue;
    removeDirectoryBestEffort(entry.path);
    totalBytes -= entry.bytes;
    remainingCount -= 1;
    removed.push(entry.path);
  }
  return { removed, remainingBytes: totalBytes, remainingEntries: remainingCount };
}

export function tryRestoreForgeViteCache(baseDir, descriptor, options = {}) {
  const logger = options.logger ?? console;
  const requiredArtifacts = options.requiredArtifacts ?? REQUIRED_VITE_BUILD_ARTIFACTS;
  const manifestPath = path.join(descriptor.entryDir, 'manifest.json');
  const payloadRoot = path.join(descriptor.entryDir, 'payload');
  if (!fs.existsSync(manifestPath)) return false;

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    logger.warn(`[vite-cache] evicting unreadable manifest ${descriptor.key.slice(0, 12)}`);
    removeDirectoryBestEffort(descriptor.entryDir);
    return false;
  }

  if (
    !manifest ||
    manifest.schemaVersion !== VITE_BUILD_CACHE_SCHEMA_VERSION ||
    manifest.key !== descriptor.key ||
    !Array.isArray(manifest.files) ||
    manifest.files.length === 0
  ) {
    logger.warn(`[vite-cache] evicting invalid manifest ${descriptor.key.slice(0, 12)}`);
    removeDirectoryBestEffort(descriptor.entryDir);
    return false;
  }

  const requiredCheck = hasRequiredArtifactsOnDisk(payloadRoot, requiredArtifacts);
  if (!requiredCheck.ok) {
    logger.warn(
      `[vite-cache] evicting incomplete cache ${descriptor.key.slice(0, 12)} (missing ${requiredCheck.missing})`,
    );
    removeDirectoryBestEffort(descriptor.entryDir);
    return false;
  }

  for (const fileEntry of manifest.files) {
    if (
      !fileEntry ||
      !isSafeRelativePath(fileEntry.relPath) ||
      typeof fileEntry.size !== 'number' ||
      typeof fileEntry.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(fileEntry.sha256)
    ) {
      logger.warn(`[vite-cache] evicting malformed file entry in ${descriptor.key.slice(0, 12)}`);
      removeDirectoryBestEffort(descriptor.entryDir);
      return false;
    }
    const cachedFile = path.join(payloadRoot, ...fileEntry.relPath.split('/'));
    let bytes;
    try {
      bytes = fs.readFileSync(cachedFile);
    } catch {
      logger.warn(`[vite-cache] evicting missing payload file ${fileEntry.relPath}`);
      removeDirectoryBestEffort(descriptor.entryDir);
      return false;
    }
    if (bytes.length !== fileEntry.size || sha256Buffer(bytes) !== fileEntry.sha256) {
      logger.warn(`[vite-cache] evicting corrupt payload file ${fileEntry.relPath}`);
      removeDirectoryBestEffort(descriptor.entryDir);
      return false;
    }
  }

  const manifestDirs = Array.isArray(manifest.dirs) ? manifest.dirs : [];
  for (const dirRel of manifestDirs) {
    if (!isSafeRelativePath(dirRel)) {
      logger.warn(`[vite-cache] evicting malformed directory entry in ${descriptor.key.slice(0, 12)}`);
      removeDirectoryBestEffort(descriptor.entryDir);
      return false;
    }
  }

  const parentDir = path.dirname(baseDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stageDir = path.join(
    parentDir,
    `.${path.basename(baseDir)}.restore-${process.pid}-${randomBytes(4).toString('hex')}`,
  );
  try {
    fs.mkdirSync(stageDir, { recursive: true });
    for (const dirRel of manifestDirs) {
      fs.mkdirSync(path.join(stageDir, ...dirRel.split('/')), { recursive: true });
    }
    for (const fileEntry of manifest.files) {
      const src = path.join(payloadRoot, ...fileEntry.relPath.split('/'));
      const dst = path.join(stageDir, ...fileEntry.relPath.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      if (process.platform !== 'win32' && typeof fileEntry.mode === 'number' && fileEntry.mode > 0) {
        fs.chmodSync(dst, fileEntry.mode);
      }
    }
    fs.rmSync(baseDir, { recursive: true, force: true });
    fs.renameSync(stageDir, baseDir);
  } catch (error) {
    removeDirectoryBestEffort(stageDir);
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`[vite-cache] restore failed for ${descriptor.key.slice(0, 12)}: ${message}`);
    return false;
  }

  try {
    const now = new Date();
    fs.utimesSync(descriptor.entryDir, now, now);
  } catch {
  }

  logger.log(`[vite-cache] hit (${descriptor.key.slice(0, 12)}) -> ${baseDir}`);
  return true;
}

export function storeForgeViteCache(baseDir, descriptor, options = {}) {
  const logger = options.logger ?? console;
  const env = options.env ?? process.env;
  const requiredArtifacts = options.requiredArtifacts ?? REQUIRED_VITE_BUILD_ARTIFACTS;

  const requiredCheck = hasRequiredArtifactsOnDisk(baseDir, requiredArtifacts);
  if (!requiredCheck.ok) {
    logger.warn(
      `[vite-cache] skip storing ${descriptor.key.slice(0, 12)} (missing ${requiredCheck.missing})`,
    );
    return false;
  }

  const collected = collectDirectoryEntries(baseDir);
  if (collected.files.length === 0) return false;

  fs.mkdirSync(descriptor.cacheDir, { recursive: true });
  const tmpDir = path.join(
    descriptor.cacheDir,
    `.tmp-${descriptor.key}-${process.pid}-${randomBytes(4).toString('hex')}`,
  );
  const tmpPayloadRoot = path.join(tmpDir, 'payload');

  try {
    fs.mkdirSync(tmpPayloadRoot, { recursive: true });
    for (const dirRel of collected.dirs) {
      fs.mkdirSync(path.join(tmpPayloadRoot, ...dirRel.split('/')), { recursive: true });
    }
    const manifestFiles = [];
    let totalBytes = 0;
    for (const file of collected.files) {
      const bytes = fs.readFileSync(file.sourcePath);
      const dst = path.join(tmpPayloadRoot, ...file.relPath.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, bytes);
      if (process.platform !== 'win32' && file.mode > 0) {
        fs.chmodSync(dst, file.mode);
      }
      totalBytes += bytes.length;
      manifestFiles.push({
        relPath: file.relPath,
        size: bytes.length,
        sha256: sha256Buffer(bytes),
        mode: file.mode,
      });
    }

    const manifest = {
      schemaVersion: VITE_BUILD_CACHE_SCHEMA_VERSION,
      key: descriptor.key,
      platformCategory: String(descriptor.payload.platformCategory ?? ''),
      sourceCommit: String(descriptor.payload.sourceCommit ?? ''),
      totalBytes,
      createdAt: new Date().toISOString(),
      files: manifestFiles,
      dirs: collected.dirs,
    };
    fs.writeFileSync(
      path.join(tmpDir, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8',
    );

    try {
      fs.renameSync(tmpDir, descriptor.entryDir);
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined;
      if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'EPERM' || code === 'EACCES') {
        if (fs.existsSync(path.join(descriptor.entryDir, 'manifest.json'))) {
          removeDirectoryBestEffort(tmpDir);
        } else {
          removeDirectoryBestEffort(descriptor.entryDir);
          fs.renameSync(tmpDir, descriptor.entryDir);
        }
      } else {
        throw error;
      }
    }

    pruneForgeViteCache(descriptor.cacheDir, {
      maxBytes: options.maxBytes ?? resolveViteBuildCacheMaxBytes(env),
      maxEntries: options.maxEntries ?? resolveViteBuildCacheMaxEntries(env),
      protectedEntryDir: descriptor.entryDir,
    });
    logger.log(`[vite-cache] stored (${descriptor.key.slice(0, 12)}, ${manifestFiles.length} files)`);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`[vite-cache] store failed for ${descriptor.key.slice(0, 12)}: ${message}`);
    return false;
  } finally {
    if (fs.existsSync(tmpDir)) {
      removeDirectoryBestEffort(tmpDir);
    }
  }
}
