import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

export function resolvePinnedArchiveCacheDir(env = process.env) {
  const configured = env.XDT_RUNTIME_ARCHIVE_CACHE_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.join(os.tmpdir(), 'cindy-pinned-archive-cache');
}

export function pinnedArchiveCachePath({ cacheDir, kind, version, platformKey, sha256 }) {
  const normalizedSha = typeof sha256 === 'string' ? sha256.trim().toLowerCase() : '';
  if (!SHA256_RE.test(normalizedSha)) return null;
  for (const segment of [kind, version, platformKey]) {
    if (typeof segment !== 'string' || !SAFE_SEGMENT_RE.test(segment) || segment === '.' || segment === '..') {
      return null;
    }
  }
  return path.join(cacheDir, kind, version, platformKey, `${normalizedSha}.bin`);
}

export async function hashFileStream(filePath) {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    let size = 0;
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => {
      hash.update(chunk);
      size += chunk.length;
    });
    stream.on('error', reject);
    stream.on('end', () => resolve({ sha256: hash.digest('hex'), size }));
  });
}

export async function verifyLocalFileDigest(filePath, expectedSha256, expectedSize = null) {
  const normalizedSha = typeof expectedSha256 === 'string' ? expectedSha256.trim().toLowerCase() : '';
  if (!SHA256_RE.test(normalizedSha)) return null;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  if (expectedSize != null && stat.size !== expectedSize) return null;
  try {
    const got = await hashFileStream(filePath);
    if (got.sha256 !== normalizedSha) return null;
    if (expectedSize != null && got.size !== expectedSize) return null;
    return got;
  } catch {
    return null;
  }
}

export async function tryCopyVerifiedCachedArchive({
  cacheDir = resolvePinnedArchiveCacheDir(),
  kind,
  version,
  platformKey,
  expectedSha256,
  expectedSize = null,
  destPath,
}) {
  const cachedPath = pinnedArchiveCachePath({ cacheDir, kind, version, platformKey, sha256: expectedSha256 });
  if (!cachedPath || !fs.existsSync(cachedPath)) return false;
  const verified = await verifyLocalFileDigest(cachedPath, expectedSha256, expectedSize);
  if (!verified) {
    try { fs.rmSync(cachedPath, { force: true }); } catch { }
    return false;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.copyFileSync(cachedPath, destPath);
  return true;
}

export function saveVerifiedCachedArchive({
  cacheDir = resolvePinnedArchiveCacheDir(),
  kind,
  version,
  platformKey,
  expectedSha256,
  expectedSize = null,
  sourcePath,
}) {
  const cachedPath = pinnedArchiveCachePath({ cacheDir, kind, version, platformKey, sha256: expectedSha256 });
  if (!cachedPath) return false;
  let tmpPath = '';
  try {
    const stat = fs.statSync(sourcePath);
    if (!stat.isFile()) return false;
    if (expectedSize != null && stat.size !== expectedSize) return false;
    if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size === stat.size) return true;
    fs.mkdirSync(path.dirname(cachedPath), { recursive: true });
    tmpPath = `${cachedPath}.tmp-${process.pid}-${randomUUID()}`;
    fs.copyFileSync(sourcePath, tmpPath);
    fs.renameSync(tmpPath, cachedPath);
    tmpPath = '';
    return true;
  } catch {
    return false;
  } finally {
    if (tmpPath) {
      try { fs.rmSync(tmpPath, { force: true }); } catch { }
    }
  }
}
