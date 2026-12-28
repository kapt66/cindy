import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPackagedWindowsBinaries } from '../../forge-windows-signing';
import {
  computeSignIdentityHash,
  computeWindowsSignCacheKey,
  inspectAuthenticodeSignaturesBatch,
  lookupWindowsSignCacheEntry,
  parseAuthenticodeBatchOutput,
  pruneWindowsSignCache,
  resolveWindowsSignCacheConfig,
  validateSentinelSignature,
  writeWindowsSignCacheEntry,
} from './windows-signing-cache';

const THUMBPRINT_A = 'A'.repeat(40);
const THUMBPRINT_B = 'B'.repeat(40);
const FUTURE_MS = Date.now() + 365 * 24 * 60 * 60 * 1000;
const PAST_MS = Date.now() - 24 * 60 * 60 * 1000;

let root = '';
let fixtureId = 0;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-win-sign-cache-'));
});

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

function createBuildDir(files) {
  const dir = path.join(root, `build-${++fixtureId}`);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

function createCacheDir() {
  const dir = path.join(root, `cache-${++fixtureId}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function makeSignedPayload(unsignedBytes, thumbprint) {
  return `${unsignedBytes}|SIGNED:${thumbprint}`;
}

function parseSignedThumbprint(content) {
  const idx = content.lastIndexOf('|SIGNED:');
  if (idx === -1) return null;
  return content.slice(idx + '|SIGNED:'.length);
}

describe('Windows Authenticode PE signing cache', () => {
  it('resolves cache config from env and disables when CINDY_WIN_SIGN_CACHE=0', () => {
    expect(resolveWindowsSignCacheConfig({ env: {} })).toBeNull();
    expect(
      resolveWindowsSignCacheConfig({
        env: { CINDY_WIN_SIGN_CACHE_DIR: path.join(root, 'cfg'), CINDY_WIN_SIGN_CACHE: '0' },
      }),
    ).toBeNull();
    expect(
      resolveWindowsSignCacheConfig({
        env: { CINDY_WIN_SIGN_CACHE_DIR: path.join(root, 'cfg'), CINDY_WIN_SIGN_CACHE: 'false' },
      }),
    ).toBeNull();
    const cfg = resolveWindowsSignCacheConfig({
      env: {
        CINDY_WIN_SIGN_CACHE_DIR: path.join(root, 'cfg'),
        CINDY_WIN_SIGN_CACHE_MAX_BYTES: '1048576',
        CINDY_WIN_SIGN_CACHE_TTL_DAYS: '7',
      },
    });
    expect(cfg).toEqual({
      cacheDir: path.resolve(path.join(root, 'cfg')),
      maxBytes: 1048576,
      ttlDays: 7,
    });
  });

  it('always signs main exe live, caches resource PEs, and never persists plaintext NPKG_TOKEN', async () => {
    const cacheDir = createCacheDir();
    const secretToken = 'npkg-super-secret-token-value-12345';
    const env = { NPKG_TOKEN: secretToken };
    const fixtures = {
      'CindyMeka.exe': 'unsigned:main-v1',
      'resources/a.dll': 'unsigned:a',
      'resources/b.node': 'unsigned:b',
      'resources/sub/c.exe': 'unsigned:c',
    };

    const inspectCalls = [];
    const verifyAuthenticode = async (filePaths) => {
      inspectCalls.push([...filePaths]);
      const map = new Map();
      for (const filePath of filePaths) {
        const content = fs.readFileSync(filePath, 'utf8');
        const thumbprint = parseSignedThumbprint(content);
        map.set(filePath, {
          path: filePath,
          status: thumbprint ? 'Valid' : 'NotSigned',
          thumbprint,
          hasTimestamp: Boolean(thumbprint),
          notAfterMs: thumbprint ? FUTURE_MS : null,
        });
      }
      return map;
    };

    const signedRun1 = [];
    const build1 = createBuildDir(fixtures);
    await signPackagedWindowsBinaries(build1, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      env,
      verifyAuthenticode,
      signFile: async (filePath) => {
        signedRun1.push(path.relative(build1, filePath).split(path.sep).join('/'));
        const content = fs.readFileSync(filePath, 'utf8');
        fs.writeFileSync(filePath, makeSignedPayload(content, THUMBPRINT_A));
      },
    });

    expect(signedRun1[0]).toBe('CindyMeka.exe');
    expect([...signedRun1].sort()).toEqual([
      'CindyMeka.exe',
      'resources/a.dll',
      'resources/b.node',
      'resources/sub/c.exe',
    ]);

    const allCacheFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else allCacheFiles.push(full);
      }
    };
    walk(cacheDir);
    const metaFiles = allCacheFiles.filter((p) => p.endsWith('.json'));
    expect(metaFiles.length).toBe(3);
    for (const metaPath of metaFiles) {
      expect(metaPath).not.toContain(secretToken);
      const raw = fs.readFileSync(metaPath, 'utf8');
      expect(raw).not.toContain(secretToken);
    }

    inspectCalls.length = 0;
    const signedRun2 = [];
    const build2 = createBuildDir({
      ...fixtures,
      'CindyMeka.exe': 'unsigned:main-v2',
    });
    await signPackagedWindowsBinaries(build2, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      env,
      verifyAuthenticode,
      signFile: async (filePath) => {
        signedRun2.push(path.relative(build2, filePath).split(path.sep).join('/'));
        const content = fs.readFileSync(filePath, 'utf8');
        fs.writeFileSync(filePath, makeSignedPayload(content, THUMBPRINT_A));
      },
    });

    expect(signedRun2).toEqual(['CindyMeka.exe']);
    expect(inspectCalls.length).toBe(2);
    expect(inspectCalls[0]).toEqual([path.join(build2, 'CindyMeka.exe')]);
    expect(inspectCalls[1].length).toBe(3);
    expect(fs.readFileSync(path.join(build2, 'resources/a.dll'), 'utf8')).toBe(
      makeSignedPayload('unsigned:a', THUMBPRINT_A),
    );
    expect(fs.readFileSync(path.join(build2, 'resources/b.node'), 'utf8')).toBe(
      makeSignedPayload('unsigned:b', THUMBPRINT_A),
    );
    expect(fs.readFileSync(path.join(build2, 'resources/sub/c.exe'), 'utf8')).toBe(
      makeSignedPayload('unsigned:c', THUMBPRINT_A),
    );
  });

  it('aligns cache verification strictly with sentinelStatus including non-Valid statuses such as NotTrusted', async () => {
    const cacheDir = createCacheDir();
    const fixtures = {
      'CindyMeka.exe': 'unsigned:main',
      'resources/helper.dll': 'unsigned:helper',
    };

    const makeInspector = (statusForSigned) => async (filePaths) => {
      const map = new Map();
      for (const filePath of filePaths) {
        const content = fs.readFileSync(filePath, 'utf8');
        const thumbprint = parseSignedThumbprint(content);
        map.set(filePath, {
          path: filePath,
          status: thumbprint ? statusForSigned : 'NotSigned',
          thumbprint,
          hasTimestamp: true,
          notAfterMs: FUTURE_MS,
        });
      }
      return map;
    };

    const build1 = createBuildDir(fixtures);
    await signPackagedWindowsBinaries(build1, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      verifyAuthenticode: makeInspector('NotTrusted'),
      signFile: async (filePath) => {
        fs.writeFileSync(filePath, makeSignedPayload(fs.readFileSync(filePath, 'utf8'), THUMBPRINT_A));
      },
    });

    const signedOnHit = [];
    const build2 = createBuildDir(fixtures);
    await signPackagedWindowsBinaries(build2, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      verifyAuthenticode: makeInspector('NotTrusted'),
      signFile: async (filePath) => {
        signedOnHit.push(path.basename(filePath));
        fs.writeFileSync(filePath, makeSignedPayload(fs.readFileSync(filePath, 'utf8'), THUMBPRINT_A));
      },
    });
    expect(signedOnHit).toEqual(['CindyMeka.exe']);

    const signedOnMismatch = [];
    const build3 = createBuildDir(fixtures);
    await signPackagedWindowsBinaries(build3, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      verifyAuthenticode: makeInspector('Valid'),
      signFile: async (filePath) => {
        signedOnMismatch.push(path.basename(filePath));
        fs.writeFileSync(filePath, makeSignedPayload(fs.readFileSync(filePath, 'utf8'), THUMBPRINT_A));
      },
    });
    expect(signedOnMismatch.sort()).toEqual(['CindyMeka.exe', 'helper.dll']);
  });

  it('bypasses cache and falls back to live signing when sentinel status is rejected or probe throws', async () => {
    for (const badStatus of ['NotSigned', 'HashMismatch', 'Incompatible', 'UnknownError']) {
      expect(
        validateSentinelSignature({
          path: 'C:\\CindyMeka.exe',
          status: badStatus,
          thumbprint: THUMBPRINT_A,
          hasTimestamp: true,
          notAfterMs: FUTURE_MS,
        }),
      ).toBeNull();

      const cacheDir = createCacheDir();
      const buildPath = createBuildDir({
        'CindyMeka.exe': 'unsigned:main',
        'resources/x.dll': 'unsigned:x',
      });
      const signed = [];
      await signPackagedWindowsBinaries(buildPath, {
        executableName: 'CindyMeka',
        platform: 'win32',
        hostPlatform: 'win32',
        signCmd: 'python sign.py {file}',
        cacheDir,
        deduplicateByHash: true,
        verifyAuthenticode: async (filePaths) =>
          new Map(
            filePaths.map((p) => [
              p,
              { path: p, status: badStatus, thumbprint: THUMBPRINT_A, hasTimestamp: true, notAfterMs: FUTURE_MS },
            ]),
          ),
        signFile: async (filePath) => {
          signed.push(path.basename(filePath));
        },
      });
      expect(signed.sort()).toEqual(['CindyMeka.exe', 'x.dll']);
    }

    const cacheDir = createCacheDir();
    const buildPath = createBuildDir({
      'CindyMeka.exe': 'unsigned:main',
      'resources/y.dll': 'unsigned:y',
    });
    const signedAfterError = [];
    await signPackagedWindowsBinaries(buildPath, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      verifyAuthenticode: async () => {
        throw new Error('powershell unavailable');
      },
      signFile: async (filePath) => {
        signedAfterError.push(path.basename(filePath));
      },
    });
    expect(signedAfterError.sort()).toEqual(['CindyMeka.exe', 'y.dll']);
  });

  it('invalidates cached entries on certificate thumbprint rotation', async () => {
    const cacheDir = createCacheDir();
    const fixtures = {
      'CindyMeka.exe': 'unsigned:main',
      'resources/core.dll': 'unsigned:core',
    };
    const verifyAuthenticode = async (filePaths) => {
      const map = new Map();
      for (const p of filePaths) {
        const thumbprint = parseSignedThumbprint(fs.readFileSync(p, 'utf8'));
        map.set(p, {
          path: p,
          status: thumbprint ? 'Valid' : 'NotSigned',
          thumbprint,
          hasTimestamp: true,
          notAfterMs: FUTURE_MS,
        });
      }
      return map;
    };

    const build1 = createBuildDir(fixtures);
    await signPackagedWindowsBinaries(build1, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      verifyAuthenticode,
      signFile: async (filePath) => {
        fs.writeFileSync(filePath, makeSignedPayload(fs.readFileSync(filePath, 'utf8'), THUMBPRINT_A));
      },
    });

    const signedAfterRotation = [];
    const build2 = createBuildDir(fixtures);
    await signPackagedWindowsBinaries(build2, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      verifyAuthenticode,
      signFile: async (filePath) => {
        signedAfterRotation.push(path.basename(filePath));
        fs.writeFileSync(filePath, makeSignedPayload(fs.readFileSync(filePath, 'utf8'), THUMBPRINT_B));
      },
    });

    expect(signedAfterRotation.sort()).toEqual(['CindyMeka.exe', 'core.dll']);
    expect(fs.readFileSync(path.join(build2, 'resources/core.dll'), 'utf8')).toBe(
      makeSignedPayload('unsigned:core', THUMBPRINT_B),
    );
  });

  it('rejects expired untimestamped cache entries while accepting timestamped entries', async () => {
    const cacheDir = createCacheDir();
    const sentinel = { status: 'Valid', thumbprint: THUMBPRINT_A };
    const signIdentityHash = computeSignIdentityHash('python sign.py {file}', {});

    const expiredUnsigned = 'unsigned:expired';
    const expiredSignedPath = path.join(root, `expired-${++fixtureId}.dll`);
    fs.writeFileSync(expiredSignedPath, makeSignedPayload(expiredUnsigned, THUMBPRINT_A));
    const expiredKey = computeWindowsSignCacheKey(sha256(expiredUnsigned), signIdentityHash, THUMBPRINT_A);
    await writeWindowsSignCacheEntry({
      cacheDir,
      key: expiredKey,
      unsignedSha256: sha256(expiredUnsigned),
      signedFilePath: expiredSignedPath,
      signature: {
        path: expiredSignedPath,
        status: 'Valid',
        thumbprint: THUMBPRINT_A,
        hasTimestamp: false,
        notAfterMs: PAST_MS,
      },
    });
    const expiredLookup = await lookupWindowsSignCacheEntry({
      cacheDir,
      key: expiredKey,
      unsignedSha256: sha256(expiredUnsigned),
      sentinel,
      ttlDays: 30,
    });
    expect(expiredLookup).toBeNull();

    const tsUnsigned = 'unsigned:timestamped';
    const tsSignedPath = path.join(root, `ts-${++fixtureId}.dll`);
    fs.writeFileSync(tsSignedPath, makeSignedPayload(tsUnsigned, THUMBPRINT_A));
    const tsKey = computeWindowsSignCacheKey(sha256(tsUnsigned), signIdentityHash, THUMBPRINT_A);
    await writeWindowsSignCacheEntry({
      cacheDir,
      key: tsKey,
      unsignedSha256: sha256(tsUnsigned),
      signedFilePath: tsSignedPath,
      signature: {
        path: tsSignedPath,
        status: 'Valid',
        thumbprint: THUMBPRINT_A,
        hasTimestamp: true,
        notAfterMs: PAST_MS,
      },
    });
    const tsLookup = await lookupWindowsSignCacheEntry({
      cacheDir,
      key: tsKey,
      unsignedSha256: sha256(tsUnsigned),
      sentinel,
      ttlDays: 30,
    });
    expect(tsLookup).not.toBeNull();
  });

  it('evicts a single file that fails batch verification, restores original unsigned bytes, and falls back to live signing', async () => {
    const cacheDir = createCacheDir();
    const fixtures = {
      'CindyMeka.exe': 'unsigned:main',
      'resources/good.dll': 'unsigned:good',
      'resources/bad.dll': 'unsigned:bad',
    };

    const healthyInspector = async (filePaths) =>
      new Map(
        filePaths.map((p) => {
          const thumbprint = parseSignedThumbprint(fs.readFileSync(p, 'utf8'));
          return [
            p,
            {
              path: p,
              status: thumbprint ? 'Valid' : 'NotSigned',
              thumbprint,
              hasTimestamp: true,
              notAfterMs: FUTURE_MS,
            },
          ];
        }),
      );

    const build1 = createBuildDir(fixtures);
    await signPackagedWindowsBinaries(build1, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      verifyAuthenticode: healthyInspector,
      signFile: async (filePath) => {
        fs.writeFileSync(filePath, makeSignedPayload(fs.readFileSync(filePath, 'utf8'), THUMBPRINT_A));
      },
    });

    const build2 = createBuildDir(fixtures);
    const liveInputs = new Map();
    let batchCheckDone = false;
    await signPackagedWindowsBinaries(build2, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      verifyAuthenticode: async (filePaths) => {
        const map = await healthyInspector(filePaths);
        if (!batchCheckDone && filePaths.some((p) => p.endsWith('bad.dll'))) {
          batchCheckDone = true;
          for (const p of filePaths) {
            if (p.endsWith('bad.dll')) {
              map.set(p, {
                path: p,
                status: 'HashMismatch',
                thumbprint: THUMBPRINT_A,
                hasTimestamp: true,
                notAfterMs: FUTURE_MS,
              });
            }
          }
        }
        return map;
      },
      signFile: async (filePath) => {
        const before = fs.readFileSync(filePath, 'utf8');
        liveInputs.set(path.basename(filePath), before);
        fs.writeFileSync(filePath, makeSignedPayload(before, THUMBPRINT_A));
      },
    });

    expect([...liveInputs.keys()].sort()).toEqual(['CindyMeka.exe', 'bad.dll']);
    expect(liveInputs.get('bad.dll')).toBe('unsigned:bad');
    expect(fs.readFileSync(path.join(build2, 'resources/good.dll'), 'utf8')).toBe(
      makeSignedPayload('unsigned:good', THUMBPRINT_A),
    );
    expect(fs.readFileSync(path.join(build2, 'resources/bad.dll'), 'utf8')).toBe(
      makeSignedPayload('unsigned:bad', THUMBPRINT_A),
    );
  });

  it('deduplicates identical PE binaries within a single run and copies signed bytes atomically', async () => {
    const cacheDir = createCacheDir();
    const sharedUnsigned = 'unsigned:shared-desktop-host';
    const buildPath = createBuildDir({
      'CindyMeka.exe': 'unsigned:main',
      'resources/remote-daemon/release/native/cindy-windows-desktop-host.exe': sharedUnsigned,
      'resources/tools/remote-desktop/cindy-windows-desktop-host.exe': sharedUnsigned,
      'resources/unique.dll': 'unsigned:unique',
    });

    const signedFiles = [];
    await signPackagedWindowsBinaries(buildPath, {
      executableName: 'CindyMeka',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'python sign.py {file}',
      cacheDir,
      deduplicateByHash: true,
      verifyAuthenticode: async (filePaths) =>
        new Map(
          filePaths.map((p) => {
            const thumbprint = parseSignedThumbprint(fs.readFileSync(p, 'utf8'));
            return [
              p,
              {
                path: p,
                status: thumbprint ? 'Valid' : 'NotSigned',
                thumbprint,
                hasTimestamp: true,
                notAfterMs: FUTURE_MS,
              },
            ];
          }),
        ),
      signFile: async (filePath) => {
        signedFiles.push(path.relative(buildPath, filePath).split(path.sep).join('/'));
        fs.writeFileSync(filePath, makeSignedPayload(fs.readFileSync(filePath, 'utf8'), THUMBPRINT_A));
      },
    });

    expect(signedFiles.length).toBe(3);
    const expectedSigned = makeSignedPayload(sharedUnsigned, THUMBPRINT_A);
    expect(
      fs.readFileSync(
        path.join(buildPath, 'resources/remote-daemon/release/native/cindy-windows-desktop-host.exe'),
        'utf8',
      ),
    ).toBe(expectedSigned);
    expect(
      fs.readFileSync(
        path.join(buildPath, 'resources/tools/remote-desktop/cindy-windows-desktop-host.exe'),
        'utf8',
      ),
    ).toBe(expectedSigned);
  });

  it('prunes LRU entries by maxBytes and removes expired/corrupted cache entries', async () => {
    const cacheDir = createCacheDir();
    const signIdentityHash = computeSignIdentityHash('python sign.py {file}', {});
    const nowMs = Date.now();

    const writeEntry = async (label, bytesLen, accessedOffsetMs) => {
      const filePath = path.join(root, `prune-${label}-${++fixtureId}.bin`);
      fs.writeFileSync(filePath, Buffer.alloc(bytesLen, label.charCodeAt(0)));
      const key = computeWindowsSignCacheKey(sha256(label), signIdentityHash, THUMBPRINT_A);
      const meta = await writeWindowsSignCacheEntry({
        cacheDir,
        key,
        unsignedSha256: sha256(label),
        signedFilePath: filePath,
        signature: {
          path: filePath,
          status: 'Valid',
          thumbprint: THUMBPRINT_A,
          hasTimestamp: true,
          notAfterMs: FUTURE_MS,
        },
        nowMs: nowMs - accessedOffsetMs,
      });
      expect(meta).not.toBeNull();
      return key;
    };

    const oldestKey = await writeEntry('a', 1000, 30_000);
    const middleKey = await writeEntry('b', 1000, 20_000);
    const newestKey = await writeEntry('c', 1000, 10_000);

    const result = await pruneWindowsSignCache(cacheDir, {
      maxBytes: 2100,
      ttlDays: 30,
      nowMs,
    });
    expect(result.evictedCount).toBe(1);
    expect(result.remainingBytes).toBe(2000);

    const sentinel = { status: 'Valid', thumbprint: THUMBPRINT_A };
    expect(
      await lookupWindowsSignCacheEntry({
        cacheDir,
        key: oldestKey,
        unsignedSha256: sha256('a'),
        sentinel,
        ttlDays: 30,
        nowMs,
      }),
    ).toBeNull();
    expect(
      await lookupWindowsSignCacheEntry({
        cacheDir,
        key: middleKey,
        unsignedSha256: sha256('b'),
        sentinel,
        ttlDays: 30,
        nowMs,
      }),
    ).not.toBeNull();
    expect(
      await lookupWindowsSignCacheEntry({
        cacheDir,
        key: newestKey,
        unsignedSha256: sha256('c'),
        sentinel,
        ttlDays: 30,
        nowMs,
      }),
    ).not.toBeNull();
  });

  it('parses NDJSON Authenticode batch output cleanly and handles UTF-8 BOM', () => {
    const parsed = parseAuthenticodeBatchOutput(
      `\uFEFF{"path":"C:\\\\a's $file.exe","status":"Valid","thumbprint":"${THUMBPRINT_A.toLowerCase()}","hasTimestamp":true,"notAfterMs":${FUTURE_MS}}\r\n` +
        `{"path":"C:\\\\unsigned.dll","status":"NotSigned","thumbprint":null,"hasTimestamp":false,"notAfterMs":null}\n`,
    );
    expect(parsed.get("C:\\a's $file.exe")).toEqual({
      path: "C:\\a's $file.exe",
      status: 'Valid',
      thumbprint: THUMBPRINT_A,
      hasTimestamp: true,
      notAfterMs: FUTURE_MS,
    });
    expect(parsed.get('C:\\unsigned.dll')).toEqual({
      path: 'C:\\unsigned.dll',
      status: 'NotSigned',
      thumbprint: null,
      hasTimestamp: false,
      notAfterMs: null,
    });
  });

  it('runs real powershell.exe stdin batch inspection with -LiteralPath on Windows', async () => {
    if (process.platform !== 'win32') return;
    const signedDll = path.resolve(
      process.cwd(),
      'resources',
      'cindy-updater-runtime',
      'vcruntime140.dll',
    );
    const specialDir = path.join(root, "quote's $dir `test");
    fs.mkdirSync(specialDir, { recursive: true });
    const specialUnsigned = path.join(specialDir, 'unsigned.exe');
    fs.writeFileSync(specialUnsigned, 'not-a-signed-pe');

    const paths = [specialUnsigned];
    let specialSignedCopy = null;
    if (fs.existsSync(signedDll)) {
      specialSignedCopy = path.join(specialDir, 'signed-copy.dll');
      fs.copyFileSync(signedDll, specialSignedCopy);
      paths.unshift(specialSignedCopy);
    }

    const results = await inspectAuthenticodeSignaturesBatch(paths);

    const unsignedInfo = results.get(specialUnsigned);
    expect(unsignedInfo?.thumbprint).toBeNull();
    expect(validateSentinelSignature(unsignedInfo)).toBeNull();
    if (specialSignedCopy) {
      const dllInfo = results.get(specialSignedCopy);
      expect(dllInfo?.status).toBe('Valid');
      expect(dllInfo?.thumbprint).toMatch(/^[0-9A-F]{40}$/);
      expect(dllInfo?.hasTimestamp).toBe(true);
    }
  });
});
