import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  pinnedArchiveCachePath,
  saveVerifiedCachedArchive,
  tryCopyVerifiedCachedArchive,
  verifyLocalFileDigest,
} from '../../tools/shared/pinned-archive-cache.mjs';
import { tryVerifyViaCdnManifest, verifyPinnedVendors } from '../vendor-update.mjs';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

test('pinnedArchiveCachePath 拒绝路径穿越与非法摘要', () => {
  const dir = '/tmp/cache';
  const validSha = 'a'.repeat(64);
  assert.equal(pinnedArchiveCachePath({ cacheDir: dir, kind: '../evil', version: '1.0.0', platformKey: 'win32-x64', sha256: validSha }), null);
  assert.equal(pinnedArchiveCachePath({ cacheDir: dir, kind: 'codex', version: '..', platformKey: 'win32-x64', sha256: validSha }), null);
  assert.equal(pinnedArchiveCachePath({ cacheDir: dir, kind: 'codex', version: '1.0.0', platformKey: 'win32-x64', sha256: 'not-a-sha' }), null);
  const ok = pinnedArchiveCachePath({ cacheDir: dir, kind: 'codex', version: '1.0.0', platformKey: 'win32-x64', sha256: validSha });
  assert.ok(ok && ok.endsWith(path.join('codex', '1.0.0', 'win32-x64', `${validSha}.bin`)));
});

test('saveVerifiedCachedArchive 与 tryCopyVerifiedCachedArchive 校验命中并在损坏时自动清理', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-cache-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const payload = Buffer.from('verified-archive-payload-bytes');
  const digest = sha256(payload);
  const src = path.join(root, 'source.tar.gz');
  const dest = path.join(root, 'dest.tar.gz');
  const cacheDir = path.join(root, 'cache');
  fs.writeFileSync(src, payload);

  assert.equal(saveVerifiedCachedArchive({
    cacheDir,
    kind: 'codex',
    version: '0.179.0',
    platformKey: 'win32-x64',
    expectedSha256: digest,
    expectedSize: payload.length,
    sourcePath: src,
  }), true);

  assert.equal(await tryCopyVerifiedCachedArchive({
    cacheDir,
    kind: 'codex',
    version: '0.179.0',
    platformKey: 'win32-x64',
    expectedSha256: digest,
    expectedSize: payload.length,
    destPath: dest,
  }), true);
  assert.deepEqual(fs.readFileSync(dest), payload);

  const cachedPath = pinnedArchiveCachePath({ cacheDir, kind: 'codex', version: '0.179.0', platformKey: 'win32-x64', sha256: digest });
  const sameSizeTampered = Buffer.from('X'.repeat(payload.length));
  assert.equal(sameSizeTampered.length, payload.length);
  fs.writeFileSync(cachedPath, sameSizeTampered);
  assert.equal(await verifyLocalFileDigest(cachedPath, digest, payload.length), null);

  assert.equal(saveVerifiedCachedArchive({
    cacheDir,
    kind: 'codex',
    version: '0.179.0',
    platformKey: 'win32-x64',
    expectedSha256: digest,
    expectedSize: payload.length,
    sourcePath: src,
  }), true);
  assert.deepEqual(fs.readFileSync(cachedPath), payload);
  assert.ok(await verifyLocalFileDigest(cachedPath, digest, payload.length));

  fs.writeFileSync(cachedPath, Buffer.from('tampered-archive-payload-bytes'));
  assert.equal(await verifyLocalFileDigest(cachedPath, digest, payload.length), null);

  const dest2 = path.join(root, 'dest2.tar.gz');
  assert.equal(await tryCopyVerifiedCachedArchive({
    cacheDir,
    kind: 'codex',
    version: '0.179.0',
    platformKey: 'win32-x64',
    expectedSha256: digest,
    expectedSize: payload.length,
    destPath: dest2,
  }), false);
  assert.equal(fs.existsSync(cachedPath), false);
  assert.equal(fs.existsSync(dest2), false);
});

test('verifyPinnedVendors 命中 CDN manifest + 本地归档缓存时零全量下载', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-verify-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const pinRoot = path.resolve(new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const readPin = (rel) => JSON.parse(fs.readFileSync(path.join(pinRoot, rel), 'utf8'));
  const claudePin = readPin('tools/claude/latest.json');
  const codexPin = readPin('tools/codex-package/latest.json');
  const piPin = readPin('tools/pi/latest.json');
  const rgPin = readPin('tools/ripgrep/latest.json');

  const platform = 'win32-x64';
  const cdnBase = 'https://cdn.example.test/cindy-meka';
  const cacheDir = path.join(root, 'cache');

  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push(`${opts.method ?? 'GET'} ${url}`);
    if (url.startsWith(`${cdnBase}/manifest-${platform}-canary.json`)) {
      return new Response(JSON.stringify({
        claudeCode: {
          version: claudePin.version,
          file: `claude-code/${claudePin.version}/${platform}/claude.exe.gz`,
          size: 1234,
          binarySha256: claudePin.runtimeAssets[platform].sha256,
        },
        codexPackage: {
          version: codexPin.version,
          file: `codex-package/${codexPin.version}/${platform}/codex-package.tar.gz`,
          sha256: codexPin.runtimeAssets[platform].sha256,
          size: codexPin.runtimeAssets[platform].size,
        },
        pi: {
          version: piPin.version,
          file: `pi/${piPin.version}/${platform}/pi.dist.tar.gz`,
          sha256: 'b'.repeat(64),
          size: 4321,
        },
      }), { status: 200 });
    }
    if (url.startsWith(`${cdnBase}/manifest-${platform}.json`)) {
      return new Response('not found', { status: 404 });
    }
    if (opts.method === 'HEAD' && url === `${cdnBase}/claude-code/${claudePin.version}/${platform}/claude.exe.gz`) {
      return new Response(null, { status: 200 });
    }
    if (opts.method === 'HEAD' && url === `${cdnBase}/codex-package/${codexPin.version}/${platform}/codex-package.tar.gz`) {
      return new Response(null, { status: 200 });
    }
    if (opts.method === 'HEAD' && url === `${cdnBase}/pi/${piPin.version}/${platform}/pi.dist.tar.gz`) {
      return new Response(null, {
        status: 200,
        headers: { 'x-amz-meta-pinned-sha256': piPin.runtimeAssets[platform].sha256 },
      });
    }
    throw new Error(`Unexpected network fetch: ${opts.method ?? 'GET'} ${url}`);
  };

  const fakeRgPath = pinnedArchiveCachePath({
    cacheDir,
    kind: 'ripgrep',
    version: rgPin.version,
    platformKey: platform,
    sha256: rgPin.runtimeAssets[platform].sha256,
  });
  const badRg = Buffer.from('not-matching-rg');
  fs.mkdirSync(path.dirname(fakeRgPath), { recursive: true });
  fs.writeFileSync(fakeRgPath, badRg);

  const fakeProjectRoot = path.join(root, 'workspace');
  const sdkPkgPath = path.join(fakeProjectRoot, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json');
  fs.mkdirSync(path.dirname(sdkPkgPath), { recursive: true });
  fs.copyFileSync(path.join(pinRoot, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), sdkPkgPath);

  const logs = [];
  await assert.rejects(
    () => verifyPinnedVendors({
      platforms: [platform],
      log: (line) => logs.push(line),
      fetchImpl,
      cacheDir,
      cdnBaseUrl: cdnBase,
      projectRoot: fakeProjectRoot,
    }),
    /1 pinned asset\(s\) failed verification/,
  );

  assert.equal(fs.existsSync(fakeRgPath), false);
  assert.ok(logs.some((line) => line.includes(`VERIFIED claude ${claudePin.version} ${platform}`) && line.includes('(cdn)')));
  assert.ok(logs.some((line) => line.includes(`VERIFIED codex ${codexPin.version} ${platform}`) && line.includes('(cdn)')));
  assert.ok(logs.some((line) => line.includes(`VERIFIED pi ${piPin.version} ${platform}`) && line.includes('(cdn)')));
  assert.ok(logs.some((line) => line.includes(`MISMATCH ripgrep ${rgPin.version} ${platform}`)));
  assert.equal(calls.some((entry) => entry.includes('downloads.claude.ai')), false);
  assert.equal(calls.some((entry) => entry.includes('openai/codex')), false);
  assert.equal(calls.some((entry) => entry.includes('earendil-works/pi')), false);
  assert.equal(
    calls.filter((entry) => entry.startsWith(`GET ${cdnBase}/manifest-${platform}-canary.json`)).length,
    1,
  );
  assert.equal(
    calls.filter((entry) => entry.startsWith(`GET ${cdnBase}/manifest-${platform}.json`)).length,
    1,
  );
});

test('tryVerifyViaCdnManifest 对并发 manifest 请求去重并在失败后清除缓存允许重试', async () => {
  const cdnBase = 'https://cdn.example.test/cindy-meka';
  const platform = 'win32-x64';
  const digest = 'a'.repeat(64);
  const manifestCache = new Map();
  let failManifest = true;
  let manifestFetches = 0;

  const fetchImpl = async (url, opts = {}) => {
    if (url.includes(`/manifest-${platform}`)) {
      manifestFetches += 1;
      await Promise.resolve();
      if (failManifest) {
        throw new Error('transient network failure');
      }
      if (url.includes('-canary.json')) {
        return new Response(JSON.stringify({
          codexPackage: {
            version: '0.179.0',
            file: `codex-package/0.179.0/${platform}/codex-package.tar.gz`,
            sha256: digest,
            size: 100,
          },
        }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }
    if (opts.method === 'HEAD') {
      return new Response(null, { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const params = {
    cdnBase,
    platform,
    kind: 'codex',
    version: '0.179.0',
    asset: { sha256: digest, size: 100 },
    manifestCache,
    fetchImpl,
  };

  const firstAttempt = await Promise.all([
    tryVerifyViaCdnManifest(params),
    tryVerifyViaCdnManifest(params),
  ]);
  assert.deepEqual(firstAttempt, [null, null]);
  assert.equal(manifestFetches, 2);
  assert.equal(manifestCache.has(platform), false);

  failManifest = false;
  const secondAttempt = await Promise.all([
    tryVerifyViaCdnManifest(params),
    tryVerifyViaCdnManifest(params),
  ]);
  assert.deepEqual(secondAttempt, [
    { size: 100, source: 'cdn' },
    { size: 100, source: 'cdn' },
  ]);
  assert.equal(manifestFetches, 4);
  assert.equal(manifestCache.has(platform), true);
});
