import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const WIN_SIGN_CACHE_SCHEMA_VERSION = 1;
export const WIN_SIGN_CACHE_DIR_ENV = 'CINDY_WIN_SIGN_CACHE_DIR';
export const WIN_SIGN_CACHE_ENABLE_ENV = 'CINDY_WIN_SIGN_CACHE';
export const WIN_SIGN_CACHE_MAX_BYTES_ENV = 'CINDY_WIN_SIGN_CACHE_MAX_BYTES';
export const WIN_SIGN_CACHE_TTL_DAYS_ENV = 'CINDY_WIN_SIGN_CACHE_TTL_DAYS';

export const DEFAULT_WIN_SIGN_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const DEFAULT_WIN_SIGN_CACHE_TTL_DAYS = 30;

const REJECTED_SENTINEL_STATUSES = new Set([
  'NotSigned',
  'HashMismatch',
  'Incompatible',
  'UnknownError',
]);
const CERT_THUMBPRINT_RE = /^[0-9A-Fa-f]{40}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export const POWERSHELL_BATCH_AUTHENTICODE_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '$utf8NoBom = [System.Text.UTF8Encoding]::new($false)',
  '[Console]::InputEncoding = $utf8NoBom',
  '[Console]::OutputEncoding = $utf8NoBom',
  'while ($null -ne ($line = [Console]::In.ReadLine())) {',
  '  $p = $line.TrimEnd([char]13)',
  '  if ([string]::IsNullOrWhiteSpace($p)) { continue }',
  '  try {',
  '    $s = Get-AuthenticodeSignature -LiteralPath $p',
  '    $c = $s.SignerCertificate',
  '    $t = $s.TimeStamperCertificate',
  '    $status = if ($null -ne $s.Status) { $s.Status.ToString() } else { "UnknownError" }',
  '    $thumb = if ($c -and $c.Thumbprint) { $c.Thumbprint.ToString().ToUpperInvariant() } else { $null }',
  '    $hasTs = [bool]($null -ne $t)',
  '    $notAfter = if ($c -and $c.NotAfter) { [int64][DateTimeOffset]::new($c.NotAfter.ToUniversalTime()).ToUnixTimeMilliseconds() } else { $null }',
  '    [pscustomobject]@{ path = $p; status = $status; thumbprint = $thumb; hasTimestamp = $hasTs; notAfterMs = $notAfter } | ConvertTo-Json -Compress',
  '  } catch {',
  '    [pscustomobject]@{ path = $p; status = "UnknownError"; thumbprint = $null; hasTimestamp = $false; notAfterMs = $null } | ConvertTo-Json -Compress',
  '  }',
  '}',
].join('; ');

export interface AuthenticodeSignatureInfo {
  path: string;
  status: string;
  thumbprint: string | null;
  hasTimestamp: boolean;
  notAfterMs: number | null;
}

export type AuthenticodeInspector = (
  filePaths: readonly string[],
) => Promise<Map<string, AuthenticodeSignatureInfo>>;

export interface WindowsSignSentinel {
  status: string;
  thumbprint: string;
}

export interface WindowsSignCacheConfig {
  cacheDir: string;
  maxBytes: number;
  ttlDays: number;
}

export interface WindowsSignCacheMetadata {
  schemaVersion: number;
  unsignedSha256: string;
  signedSha256: string;
  size: number;
  certThumbprint: string;
  status: string;
  hasTimestamp: boolean;
  notAfterMs: number | null;
  createdAtMs: number;
  lastAccessedAtMs: number;
}

export interface WindowsSignCacheLookupResult {
  key: string;
  binaryPath: string;
  metadataPath: string;
  metadata: WindowsSignCacheMetadata;
}

function parsePositiveInteger(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function isWindowsSignCacheDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[WIN_SIGN_CACHE_ENABLE_ENV]?.trim().toLowerCase();
  return raw === '0' || raw === 'false';
}

export function resolveWindowsSignCacheConfig(options: {
  cacheDir?: string;
  cacheEnabled?: boolean;
  maxBytes?: number;
  ttlDays?: number;
  env?: NodeJS.ProcessEnv;
} = {}): WindowsSignCacheConfig | null {
  const env = options.env ?? process.env;
  if (options.cacheEnabled === false) return null;
  if (options.cacheEnabled !== true && isWindowsSignCacheDisabled(env)) return null;

  const rawDir = options.cacheDir !== undefined ? options.cacheDir : env[WIN_SIGN_CACHE_DIR_ENV];
  const trimmedDir = rawDir?.trim();
  if (!trimmedDir) return null;

  const maxBytes =
    typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : parsePositiveInteger(env[WIN_SIGN_CACHE_MAX_BYTES_ENV], DEFAULT_WIN_SIGN_CACHE_MAX_BYTES);

  const ttlDays =
    typeof options.ttlDays === 'number' && Number.isFinite(options.ttlDays) && options.ttlDays > 0
      ? Math.floor(options.ttlDays)
      : parsePositiveInteger(env[WIN_SIGN_CACHE_TTL_DAYS_ENV], DEFAULT_WIN_SIGN_CACHE_TTL_DAYS);

  return {
    cacheDir: path.resolve(trimmedDir),
    maxBytes,
    ttlDays,
  };
}

export function normalizeWindowsSignPathKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function lookupAuthenticodeInfo(
  signatures: ReadonlyMap<string, AuthenticodeSignatureInfo>,
  filePath: string,
): AuthenticodeSignatureInfo | undefined {
  const exact = signatures.get(filePath);
  if (exact) return exact;
  const resolved = path.resolve(filePath);
  const byResolved = signatures.get(resolved);
  if (byResolved) return byResolved;
  const targetKey = normalizeWindowsSignPathKey(filePath);
  for (const [key, value] of signatures.entries()) {
    if (normalizeWindowsSignPathKey(key) === targetKey) {
      return value;
    }
  }
  return undefined;
}

export async function sha256FileAsync(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve(hash.digest('hex'));
    });
  });
}

export async function copyFileAtomically(sourcePath: string, targetPath: string): Promise<void> {
  const targetDir = path.dirname(targetPath);
  const targetName = path.basename(targetPath);
  await fs.promises.mkdir(targetDir, { recursive: true });
  const stagedPath = path.join(
    targetDir,
    `.${targetName}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`,
  );
  try {
    await fs.promises.copyFile(sourcePath, stagedPath);
    await fs.promises.rename(stagedPath, targetPath);
  } catch (error) {
    await fs.promises.rm(stagedPath, { force: true }).catch(() => {});
    throw error;
  }
}

export function computeSignIdentityHash(
  signCmd: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const token = (env.NPKG_TOKEN ?? '').trim();
  const tokenHash = createHash('sha256').update(token).digest('hex');
  return createHash('sha256')
    .update('sign-identity-v1\0')
    .update(signCmd)
    .update('\0')
    .update(tokenHash)
    .digest('hex');
}

export function computeWindowsSignCacheKey(
  unsignedSha256: string,
  signIdentityHash: string,
  activeCertThumbprint: string,
): string {
  return createHash('sha256')
    .update(`v1\0${unsignedSha256}\0${signIdentityHash}\0${activeCertThumbprint.toUpperCase()}`)
    .digest('hex');
}

export function validateSentinelSignature(
  info: AuthenticodeSignatureInfo | undefined,
): WindowsSignSentinel | null {
  if (!info) return null;
  const status = typeof info.status === 'string' ? info.status.trim() : '';
  if (!status || REJECTED_SENTINEL_STATUSES.has(status)) return null;
  const thumbprint = typeof info.thumbprint === 'string' ? info.thumbprint.trim() : '';
  if (!CERT_THUMBPRINT_RE.test(thumbprint)) return null;
  return {
    status,
    thumbprint: thumbprint.toUpperCase(),
  };
}

export function matchesSentinelSignature(
  info: AuthenticodeSignatureInfo | undefined,
  sentinel: WindowsSignSentinel,
  nowMs: number = Date.now(),
): boolean {
  if (!info) return false;
  if (info.status !== sentinel.status) return false;
  if (typeof info.thumbprint !== 'string' || !CERT_THUMBPRINT_RE.test(info.thumbprint)) {
    return false;
  }
  if (info.thumbprint.toUpperCase() !== sentinel.thumbprint) return false;
  if (info.hasTimestamp) return true;
  return typeof info.notAfterMs === 'number' && Number.isFinite(info.notAfterMs) && info.notAfterMs > nowMs;
}

export function parseAuthenticodeBatchOutput(stdout: string): Map<string, AuthenticodeSignatureInfo> {
  const results = new Map<string, AuthenticodeSignatureInfo>();
  const lines = stdout.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.replace(/^\uFEFF/, '').trim();
    if (!line) continue;
    const parsed = JSON.parse(line) as {
      path?: unknown;
      status?: unknown;
      thumbprint?: unknown;
      hasTimestamp?: unknown;
      notAfterMs?: unknown;
    };
    if (typeof parsed.path !== 'string' || !parsed.path) continue;
    const status = typeof parsed.status === 'string' ? parsed.status : 'UnknownError';
    const thumbprint =
      typeof parsed.thumbprint === 'string' && parsed.thumbprint.trim()
        ? parsed.thumbprint.trim().toUpperCase()
        : null;
    const hasTimestamp = parsed.hasTimestamp === true;
    const notAfterMs =
      typeof parsed.notAfterMs === 'number' && Number.isFinite(parsed.notAfterMs)
        ? parsed.notAfterMs
        : null;
    results.set(parsed.path, {
      path: parsed.path,
      status,
      thumbprint,
      hasTimestamp,
      notAfterMs,
    });
  }
  return results;
}

export async function inspectAuthenticodeSignaturesBatch(
  filePaths: readonly string[],
): Promise<Map<string, AuthenticodeSignatureInfo>> {
  if (filePaths.length === 0) {
    return new Map<string, AuthenticodeSignatureInfo>();
  }

  return new Promise<Map<string, AuthenticodeSignatureInfo>>((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_BATCH_AUTHENTICODE_SCRIPT],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', (error) => {
      reject(new Error(`[win-sign-cache] powershell.exe spawn failed: ${error.message}`));
    });
    child.on('close', (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (code !== 0) {
        reject(
          new Error(
            `[win-sign-cache] powershell.exe exited ${code ?? 'unknown'}${stderr ? `: ${stderr}` : ''}`,
          ),
        );
        return;
      }
      try {
        resolve(parseAuthenticodeBatchOutput(stdout));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        reject(new Error(`[win-sign-cache] failed to parse powershell.exe output: ${message}`));
      }
    });

    child.stdin.on('error', () => {});
    child.stdin.end(`${filePaths.join('\n')}\n`, 'utf8');
  });
}

function cacheEntryPaths(cacheDir: string, key: string): {
  bucketDir: string;
  binaryPath: string;
  metadataPath: string;
} {
  const bucketDir = path.join(cacheDir, 'entries', key.slice(0, 2));
  return {
    bucketDir,
    binaryPath: path.join(bucketDir, `${key}.bin`),
    metadataPath: path.join(bucketDir, `${key}.json`),
  };
}

function isValidCacheMetadata(
  value: unknown,
  unsignedSha256: string,
  sentinel: WindowsSignSentinel,
  ttlDays: number,
  nowMs: number,
): value is WindowsSignCacheMetadata {
  if (!value || typeof value !== 'object') return false;
  const meta = value as Partial<WindowsSignCacheMetadata>;
  if (meta.schemaVersion !== WIN_SIGN_CACHE_SCHEMA_VERSION) return false;
  if (meta.unsignedSha256 !== unsignedSha256) return false;
  if (typeof meta.signedSha256 !== 'string' || !SHA256_HEX_RE.test(meta.signedSha256)) return false;
  if (typeof meta.size !== 'number' || !Number.isSafeInteger(meta.size) || meta.size <= 0) {
    return false;
  }
  if (typeof meta.certThumbprint !== 'string' || meta.certThumbprint.toUpperCase() !== sentinel.thumbprint) {
    return false;
  }
  if (meta.status !== sentinel.status) return false;
  if (typeof meta.hasTimestamp !== 'boolean') return false;
  if (meta.notAfterMs !== null && (typeof meta.notAfterMs !== 'number' || !Number.isFinite(meta.notAfterMs))) {
    return false;
  }
  if (typeof meta.createdAtMs !== 'number' || !Number.isFinite(meta.createdAtMs)) return false;
  if (typeof meta.lastAccessedAtMs !== 'number' || !Number.isFinite(meta.lastAccessedAtMs)) {
    return false;
  }
  if (nowMs - meta.createdAtMs > ttlDays * DAY_MS) return false;
  if (!meta.hasTimestamp && (meta.notAfterMs === null || meta.notAfterMs <= nowMs)) return false;
  return true;
}

export async function evictWindowsSignCacheEntry(cacheDir: string, key: string): Promise<void> {
  const { binaryPath, metadataPath } = cacheEntryPaths(cacheDir, key);
  await Promise.all([
    fs.promises.rm(binaryPath, { force: true }).catch(() => {}),
    fs.promises.rm(metadataPath, { force: true }).catch(() => {}),
  ]);
}

export async function lookupWindowsSignCacheEntry(params: {
  cacheDir: string;
  key: string;
  unsignedSha256: string;
  sentinel: WindowsSignSentinel;
  ttlDays: number;
  nowMs?: number;
}): Promise<WindowsSignCacheLookupResult | null> {
  const nowMs = params.nowMs ?? Date.now();
  const { binaryPath, metadataPath } = cacheEntryPaths(params.cacheDir, params.key);

  if (!fs.existsSync(metadataPath) && !fs.existsSync(binaryPath)) {
    return null;
  }

  try {
    const rawMeta = await fs.promises.readFile(metadataPath, 'utf8');
    const parsed = JSON.parse(rawMeta) as unknown;
    if (!isValidCacheMetadata(parsed, params.unsignedSha256, params.sentinel, params.ttlDays, nowMs)) {
      await evictWindowsSignCacheEntry(params.cacheDir, params.key);
      return null;
    }
    const stat = await fs.promises.stat(binaryPath);
    if (!stat.isFile() || stat.size !== parsed.size) {
      await evictWindowsSignCacheEntry(params.cacheDir, params.key);
      return null;
    }
    const actualSignedSha256 = await sha256FileAsync(binaryPath);
    if (actualSignedSha256 !== parsed.signedSha256) {
      await evictWindowsSignCacheEntry(params.cacheDir, params.key);
      return null;
    }
    return {
      key: params.key,
      binaryPath,
      metadataPath,
      metadata: parsed,
    };
  } catch {
    await evictWindowsSignCacheEntry(params.cacheDir, params.key);
    return null;
  }
}

export async function touchWindowsSignCacheEntry(
  metadataPath: string,
  metadata: WindowsSignCacheMetadata,
  nowMs: number = Date.now(),
): Promise<void> {
  const updated: WindowsSignCacheMetadata = {
    ...metadata,
    lastAccessedAtMs: nowMs,
  };
  const stagedPath = `${metadataPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.promises.writeFile(stagedPath, `${JSON.stringify(updated)}\n`, 'utf8');
    await fs.promises.rename(stagedPath, metadataPath);
  } catch {
    await fs.promises.rm(stagedPath, { force: true }).catch(() => {});
  }
}

export async function writeWindowsSignCacheEntry(params: {
  cacheDir: string;
  key: string;
  unsignedSha256: string;
  signedFilePath: string;
  signature: AuthenticodeSignatureInfo;
  nowMs?: number;
}): Promise<WindowsSignCacheMetadata | null> {
  const nowMs = params.nowMs ?? Date.now();
  if (!params.signature.thumbprint || !CERT_THUMBPRINT_RE.test(params.signature.thumbprint)) {
    return null;
  }

  const { bucketDir, binaryPath, metadataPath } = cacheEntryPaths(params.cacheDir, params.key);
  await fs.promises.mkdir(bucketDir, { recursive: true });

  const stat = await fs.promises.stat(params.signedFilePath);
  if (!stat.isFile() || stat.size <= 0) return null;

  const signedSha256 = await sha256FileAsync(params.signedFilePath);
  const metadata: WindowsSignCacheMetadata = {
    schemaVersion: WIN_SIGN_CACHE_SCHEMA_VERSION,
    unsignedSha256: params.unsignedSha256,
    signedSha256,
    size: stat.size,
    certThumbprint: params.signature.thumbprint.toUpperCase(),
    status: params.signature.status,
    hasTimestamp: params.signature.hasTimestamp,
    notAfterMs: params.signature.notAfterMs,
    createdAtMs: nowMs,
    lastAccessedAtMs: nowMs,
  };

  const suffix = `${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const stagedBinPath = `${binaryPath}.${suffix}`;
  const stagedMetaPath = `${metadataPath}.${suffix}`;
  try {
    await fs.promises.copyFile(params.signedFilePath, stagedBinPath);
    await fs.promises.rename(stagedBinPath, binaryPath);
    await fs.promises.writeFile(stagedMetaPath, `${JSON.stringify(metadata)}\n`, 'utf8');
    await fs.promises.rename(stagedMetaPath, metadataPath);
    return metadata;
  } catch {
    await Promise.all([
      fs.promises.rm(stagedBinPath, { force: true }).catch(() => {}),
      fs.promises.rm(stagedMetaPath, { force: true }).catch(() => {}),
    ]);
    return null;
  }
}

interface PruneCandidate {
  binaryPath: string;
  metadataPath: string;
  size: number;
  lastAccessedAtMs: number;
  createdAtMs: number;
}

export async function pruneWindowsSignCache(
  cacheDir: string,
  options: { maxBytes?: number; ttlDays?: number; nowMs?: number } = {},
): Promise<{ evictedCount: number; remainingBytes: number }> {
  const maxBytes = options.maxBytes ?? DEFAULT_WIN_SIGN_CACHE_MAX_BYTES;
  const ttlDays = options.ttlDays ?? DEFAULT_WIN_SIGN_CACHE_TTL_DAYS;
  const nowMs = options.nowMs ?? Date.now();
  const entriesRoot = path.join(cacheDir, 'entries');
  if (!fs.existsSync(entriesRoot)) {
    return { evictedCount: 0, remainingBytes: 0 };
  }

  const candidates: PruneCandidate[] = [];
  let evictedCount = 0;

  let buckets: fs.Dirent[];
  try {
    buckets = await fs.promises.readdir(entriesRoot, { withFileTypes: true });
  } catch {
    return { evictedCount: 0, remainingBytes: 0 };
  }

  for (const bucket of buckets) {
    if (!bucket.isDirectory()) continue;
    const bucketDir = path.join(entriesRoot, bucket.name);
    let files: fs.Dirent[];
    try {
      files = await fs.promises.readdir(bucketDir, { withFileTypes: true });
    } catch {
      continue;
    }

    const fileNames = new Set(files.filter((f) => f.isFile()).map((f) => f.name));
    const handledBins = new Set<string>();

    for (const file of files) {
      if (!file.isFile()) continue;
      if (file.name.endsWith('.tmp')) {
        const tmpPath = path.join(bucketDir, file.name);
        try {
          const st = await fs.promises.stat(tmpPath);
          if (nowMs - st.mtimeMs > 60 * 60 * 1000) {
            await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
          }
        } catch {}
        continue;
      }
      if (!file.name.endsWith('.json')) continue;

      const base = file.name.slice(0, -'.json'.length);
      const binName = `${base}.bin`;
      handledBins.add(binName);
      const metadataPath = path.join(bucketDir, file.name);
      const binaryPath = path.join(bucketDir, binName);

      if (!fileNames.has(binName)) {
        await fs.promises.rm(metadataPath, { force: true }).catch(() => {});
        evictedCount += 1;
        continue;
      }

      try {
        const raw = await fs.promises.readFile(metadataPath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<WindowsSignCacheMetadata>;
        const binStat = await fs.promises.stat(binaryPath);
        const createdAtMs =
          typeof parsed.createdAtMs === 'number' && Number.isFinite(parsed.createdAtMs)
            ? parsed.createdAtMs
            : 0;
        const lastAccessedAtMs =
          typeof parsed.lastAccessedAtMs === 'number' && Number.isFinite(parsed.lastAccessedAtMs)
            ? parsed.lastAccessedAtMs
            : createdAtMs;
        const expiredByTtl = createdAtMs <= 0 || nowMs - createdAtMs > ttlDays * DAY_MS;
        const expiredByCert =
          parsed.hasTimestamp !== true &&
          (typeof parsed.notAfterMs !== 'number' ||
            !Number.isFinite(parsed.notAfterMs) ||
            parsed.notAfterMs <= nowMs);
        if (
          parsed.schemaVersion !== WIN_SIGN_CACHE_SCHEMA_VERSION ||
          expiredByTtl ||
          expiredByCert
        ) {
          await Promise.all([
            fs.promises.rm(binaryPath, { force: true }).catch(() => {}),
            fs.promises.rm(metadataPath, { force: true }).catch(() => {}),
          ]);
          evictedCount += 1;
          continue;
        }
        candidates.push({
          binaryPath,
          metadataPath,
          size: binStat.size,
          lastAccessedAtMs,
          createdAtMs,
        });
      } catch {
        await Promise.all([
          fs.promises.rm(binaryPath, { force: true }).catch(() => {}),
          fs.promises.rm(metadataPath, { force: true }).catch(() => {}),
        ]);
        evictedCount += 1;
      }
    }

    for (const fileName of fileNames) {
      if (fileName.endsWith('.bin') && !handledBins.has(fileName)) {
        await fs.promises.rm(path.join(bucketDir, fileName), { force: true }).catch(() => {});
        evictedCount += 1;
      }
    }
  }

  let totalBytes = candidates.reduce((sum, item) => sum + item.size, 0);
  if (totalBytes > maxBytes) {
    candidates.sort((left, right) => {
      if (left.lastAccessedAtMs !== right.lastAccessedAtMs) {
        return left.lastAccessedAtMs - right.lastAccessedAtMs;
      }
      return left.createdAtMs - right.createdAtMs;
    });
    for (const item of candidates) {
      if (totalBytes <= maxBytes) break;
      await Promise.all([
        fs.promises.rm(item.binaryPath, { force: true }).catch(() => {}),
        fs.promises.rm(item.metadataPath, { force: true }).catch(() => {}),
      ]);
      totalBytes -= item.size;
      evictedCount += 1;
    }
  }

  return { evictedCount, remainingBytes: Math.max(0, totalBytes) };
}
