import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CODEX_PACKAGE_PLATFORMS,
  assertPinnedRuntimeAsset,
  assetDigestMatchesUpstream,
  extractArchive,
  isTargetLockError,
  readCachedAssetDigest,
  replaceDirectory,
  resolveCodexPackageInstallMeta,
  validateCodexPackageDirectory,
} from '../../tools/codex-package/update.mjs';
import { ensurePlatform as ensureCodexCliPlatform } from '../../tools/codex/update.mjs';

const VERSION = '1.2.3';
const WINDOWS_PLATFORM = CODEX_PACKAGE_PLATFORMS.find((platform) => platform.key === 'win32-x64');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-codex-package-test-'));
}

function writePackageFixture(root, overrides = {}) {
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'codex-path'), { recursive: true });
  fs.mkdirSync(path.join(root, 'codex-resources'), { recursive: true });
  fs.writeFileSync(path.join(root, 'bin', 'codex.exe'), 'codex');
  fs.writeFileSync(path.join(root, 'bin', 'codex-code-mode-host.exe'), 'code-mode');
  fs.writeFileSync(path.join(root, 'codex-path', 'rg.exe'), 'rg');
  fs.writeFileSync(path.join(root, 'codex-resources', 'codex-command-runner.exe'), 'runner');
  fs.writeFileSync(path.join(root, 'codex-resources', 'codex-windows-sandbox-setup.exe'), 'sandbox');
  const manifest = {
    layoutVersion: 1,
    version: VERSION,
    target: WINDOWS_PLATFORM.target,
    variant: 'codex',
    entrypoint: WINDOWS_PLATFORM.entrypoint,
    resourcesDir: 'codex-resources',
    pathDir: 'codex-path',
    ...overrides,
  };
  fs.writeFileSync(path.join(root, 'codex-package.json'), JSON.stringify(manifest, null, 2));
}

test('Codex package updater validates the complete official package layout', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writePackageFixture(root);

  const validated = validateCodexPackageDirectory(root, {
    version: VERSION,
    target: WINDOWS_PLATFORM.target,
    entrypoint: WINDOWS_PLATFORM.entrypoint,
  });

  assert.equal(validated.manifest.variant, 'codex');
  assert.equal(validated.entrypointPath, path.join(root, 'bin', 'codex.exe'));
  assert.equal(validated.codeModeHostPath, path.join(root, 'bin', 'codex-code-mode-host.exe'));
  assert.equal(validated.ripgrepPath, path.join(root, 'codex-path', 'rg.exe'));
});

test('Codex package updater rejects the app-server-only variant and incomplete packages', (t) => {
  const wrongVariant = tempDir();
  const missingSidecar = tempDir();
  t.after(() => fs.rmSync(wrongVariant, { recursive: true, force: true }));
  t.after(() => fs.rmSync(missingSidecar, { recursive: true, force: true }));

  writePackageFixture(wrongVariant, { variant: 'codex-app-server' });
  assert.throws(
    () => validateCodexPackageDirectory(wrongVariant, {
      version: VERSION,
      target: WINDOWS_PLATFORM.target,
      entrypoint: WINDOWS_PLATFORM.entrypoint,
    }),
    /variant mismatch/,
  );

  writePackageFixture(missingSidecar);
  fs.rmSync(path.join(missingSidecar, 'bin', 'codex-code-mode-host.exe'));
  assert.throws(
    () => validateCodexPackageDirectory(missingSidecar, {
      version: VERSION,
      target: WINDOWS_PLATFORM.target,
      entrypoint: WINDOWS_PLATFORM.entrypoint,
    }),
    /required file missing/,
  );
});

test('Codex package updater extracts flat tar.gz packages through the system tar', async (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inputDir = path.join(root, 'input');
  const outputDir = path.join(root, 'output');
  fs.mkdirSync(inputDir);
  fs.mkdirSync(outputDir);
  writePackageFixture(inputDir);

  const created = spawnSync('tar', ['-czf', 'fixture.tar.gz', '-C', 'input', '.'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(created.status, 0, created.stderr || created.error?.message);

  await extractArchive(path.join(root, 'fixture.tar.gz'), outputDir);
  const validated = validateCodexPackageDirectory(outputDir, {
    version: VERSION,
    target: WINDOWS_PLATFORM.target,
    entrypoint: WINDOWS_PLATFORM.entrypoint,
  });
  assert.equal(fs.readFileSync(validated.entrypointPath, 'utf8'), 'codex');
});

test('Codex package pin covers every official desktop target and preserves entrypoint metadata', () => {
  const pin = JSON.parse(fs.readFileSync(new URL('../../tools/codex-package/latest.json', import.meta.url), 'utf8'));
  assert.equal(pin.layoutVersion, 1);
  assert.equal(pin.variant, 'codex');
  assert.deepEqual(
    Object.keys(pin.runtimeAssets).sort(),
    CODEX_PACKAGE_PLATFORMS.map((platform) => platform.key).sort(),
  );
  for (const platform of CODEX_PACKAGE_PLATFORMS) {
    const asset = pin.runtimeAssets[platform.key];
    assert.equal(asset.target, platform.target);
    assert.equal(asset.entrypoint, platform.entrypoint);
    assert.equal(asset.url.endsWith('/' + platform.asset), true);
    assert.match(asset.sha256, /^[0-9a-f]{64}$/);
    assert.equal(asset.size > 0, true);
  }
});

test('Codex package updater rejects release metadata that differs from the reviewed pin', () => {
  const platform = WINDOWS_PLATFORM;
  const digest = 'a'.repeat(64);
  const url = 'https://example.test/codex-package.tar.gz';
  const cache = {
    version: VERSION,
    layoutVersion: 1,
    variant: 'codex',
    runtimeAssets: {
      [platform.key]: {
        url,
        sha256: digest,
        target: platform.target,
        entrypoint: platform.entrypoint,
      },
    },
  };
  const metadata = {
    assets: [{ name: platform.asset, browser_download_url: url, digest: 'sha256:' + digest }],
  };

  assert.doesNotThrow(() => assertPinnedRuntimeAsset(cache, metadata, VERSION, platform));
  const changed = structuredClone(metadata);
  changed.assets[0].digest = 'sha256:' + 'b'.repeat(64);
  assert.throws(
    () => assertPinnedRuntimeAsset(cache, changed, VERSION, platform),
    /digest does not match pin/,
  );
});

test('standalone Codex CLI install keeps the committed pin when live release assets differ', async (t) => {
  const pinFile = new URL('../../tools/codex/latest.json', import.meta.url);
  const committed = fs.readFileSync(pinFile, 'utf8');
  const pin = JSON.parse(committed);
  // The gate installs linux-x64; a wrong record for it or for a platform the gate never runs must both fail.
  for (const changedPlatform of ['linux-x64', 'linux-arm64']) {
    const downloads = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (String(url).startsWith('https://api.github.com/')) {
        return Response.json({
          tag_name: pin.tag_name,
          assets: Object.entries(pin.runtimeAssets).map(([platform, asset]) => ({
            name: asset.url.split('/').at(-1),
            browser_download_url: asset.url,
            digest: `sha256:${platform === changedPlatform ? 'b'.repeat(64) : asset.sha256}`,
            size: asset.size,
          })),
        });
      }
      downloads.push(String(url));
      return new Response(null, { status: 503 });
    });

    await assert.rejects(ensureCodexCliPlatform({ version: pin.version, platformKey: 'linux-x64' }), new RegExp(`digest does not match pin for ${changedPlatform}@`));
    assert.deepEqual(downloads, []);
    assert.equal(fs.readFileSync(pinFile, 'utf8'), committed);
    t.mock.restoreAll();
  }
});

test('Codex package updater normalizes cached release asset digests', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const digest = 'c'.repeat(64);
  fs.writeFileSync(path.join(root, '.asset-digest.bin'), 'sha256:' + digest.toUpperCase() + '\n');

  assert.equal(readCachedAssetDigest(root), digest);
  assert.equal(assetDigestMatchesUpstream(digest, { digest: 'sha256:' + digest }), true);
  assert.equal(assetDigestMatchesUpstream(digest, { digest: 'sha256:' + 'd'.repeat(64) }), false);
});

test('Codex package updater treats locked promotion targets as failures', () => {
  for (const code of ['EBUSY', 'ETXTBSY', 'EPERM']) {
    assert.equal(isTargetLockError(Object.assign(new Error('locked'), { code })), true);
  }
  assert.equal(isTargetLockError(Object.assign(new Error('missing'), { code: 'ENOENT' })), false);
});

// ── GitHub API 限流不得阻断已 pin 的安装（2026-09-16 canary 第二次失败）──────────
// 未认证 api.github.com 只有 60 次/小时，runner 与开发机共用出口 IP；配额耗尽后取元数据
// 直接 403，codex-package 装不上、发布被阻断。降级只放弃"与上游元数据交叉比对"，
// "下载物必须等于 pin 的 sha256"这条硬门禁必须保留。

test('resolveCodexPackageInstallMeta: 上游限流 → 用真实 pin 的直链与 sha256（不再阻断发布）', async () => {
  const platform = WINDOWS_PLATFORM;
  const pin = JSON.parse(fs.readFileSync(new URL('../../tools/codex-package/latest.json', import.meta.url), 'utf8'));
  const warnings = [];
  const result = await resolveCodexPackageInstallMeta({
    version: pin.version,
    platform,
    fetchMeta: async () => {
      throw Object.assign(new Error(`HTTP 403 rate limit exceeded: https://api.github.com/…`), {
        status: 403,
        statusText: 'rate limit exceeded',
      });
    },
    warn: (message) => warnings.push(message),
  });

  assert.equal(result.pinOnly, true);
  const asset = result.meta.assets[0];
  assert.equal(asset.name, platform.asset);
  assert.equal(asset.browser_download_url, pin.runtimeAssets[platform.key].url);
  assert.equal(asset.digest, `sha256:${pin.runtimeAssets[platform.key].sha256}`);
  assert.equal(warnings.length, 1);
});

test('resolveCodexPackageInstallMeta: 上游正常时仍走 API 并做 pin 交叉校验', async () => {
  const platform = WINDOWS_PLATFORM;
  const pin = JSON.parse(fs.readFileSync(new URL('../../tools/codex-package/latest.json', import.meta.url), 'utf8'));
  const result = await resolveCodexPackageInstallMeta({
    version: pin.version,
    platform,
    fetchMeta: async () => ({
      assets: [{
        name: platform.asset,
        browser_download_url: pin.runtimeAssets[platform.key].url,
        digest: `sha256:${pin.runtimeAssets[platform.key].sha256}`,
      }],
    }),
  });
  assert.equal(result.pinOnly, false);
  assert.equal(result.meta.assets[0].digest, `sha256:${pin.runtimeAssets[platform.key].sha256}`);
});

test('resolveCodexPackageInstallMeta: 上游元数据与 pin 不一致（或 pin 失效）仍然 fail closed', async () => {
  const platform = WINDOWS_PLATFORM;
  const pin = JSON.parse(fs.readFileSync(new URL('../../tools/codex-package/latest.json', import.meta.url), 'utf8'));
  // digest 漂移：API 可用但内容与 pin 不符 → 必须报错，不能降级
  await assert.rejects(
    resolveCodexPackageInstallMeta({
      version: pin.version,
      platform,
      fetchMeta: async () => ({
        assets: [{
          name: platform.asset,
          browser_download_url: pin.runtimeAssets[platform.key].url,
          digest: `sha256:${'b'.repeat(64)}`,
        }],
      }),
    }),
    /digest does not match pin/,
  );
  // 404：pin 指向的 release 不存在 → 不得当作限流降级
  await assert.rejects(
    resolveCodexPackageInstallMeta({
      version: pin.version,
      platform,
      fetchMeta: async () => {
        throw Object.assign(new Error('HTTP 404 Not Found: https://api.github.com/…'), { status: 404, statusText: 'Not Found' });
      },
    }),
    /HTTP 404/,
  );
});

// ── 目录落位（replaceDirectory）───────────────────────────────────────────────
// 回归：Windows 上刚写入的 .exe 被安全扫描/预读短暂占用时，rename 含它的目录返回 EPERM，
// 曾让 Windows canary 发布失败并被误报成"应用在运行"。以下固定住重试、回滚与
// "落位成功后旧备份删不掉不算失败"这三条语义。

function makeStagingDir(root, marker) {
  const stagingDir = path.join(root, 'win32-x64.staging-1-1');
  fs.mkdirSync(path.join(stagingDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(stagingDir, 'bin', 'codex.exe'), marker);
  fs.writeFileSync(path.join(stagingDir, '.version'), VERSION + '\n');
  return stagingDir;
}

function leftoverEntries(root) {
  return fs.readdirSync(root).filter((name) => name.includes('.staging-') || name.includes('.backup-'));
}

test('replaceDirectory: places a fresh runtime directory without leftovers', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destinationDir = path.join(root, 'win32-x64');
  const stagingDir = makeStagingDir(root, 'new');

  replaceDirectory(stagingDir, destinationDir, { sleep: () => {} });

  assert.equal(fs.readFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'utf8'), 'new');
  assert.equal(fs.readFileSync(path.join(destinationDir, '.version'), 'utf8').trim(), VERSION);
  assert.deepEqual(leftoverEntries(root), []);
});

test('replaceDirectory: swaps an existing runtime and removes the backup', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destinationDir = path.join(root, 'win32-x64');
  fs.mkdirSync(path.join(destinationDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'old');
  const stagingDir = makeStagingDir(root, 'new');

  replaceDirectory(stagingDir, destinationDir, { sleep: () => {} });

  assert.equal(fs.readFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'utf8'), 'new');
  assert.deepEqual(leftoverEntries(root), []);
});

test('replaceDirectory: retries a transient lock on the placement rename', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destinationDir = path.join(root, 'win32-x64');
  const stagingDir = makeStagingDir(root, 'new');

  const slept = [];
  let placementAttempts = 0;
  const renameSync = (source, destination) => {
    if (source === stagingDir) {
      placementAttempts += 1;
      if (placementAttempts <= 2) throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' });
    }
    fs.renameSync(source, destination);
  };

  replaceDirectory(stagingDir, destinationDir, { renameSync, sleep: (ms) => slept.push(ms) });

  assert.equal(placementAttempts, 3);
  assert.deepEqual(slept, [250, 500]); // PLACEMENT 退避预算的前两档
  assert.equal(fs.readFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'utf8'), 'new');
});

test('replaceDirectory: a permanently locked destination keeps the current runtime intact', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destinationDir = path.join(root, 'win32-x64');
  fs.mkdirSync(path.join(destinationDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'old');
  const stagingDir = makeStagingDir(root, 'new');

  const slept = [];
  const renameSync = () => { throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }); };
  assert.throws(
    () => replaceDirectory(stagingDir, destinationDir, { renameSync, sleep: (ms) => slept.push(ms) }),
    (error) => {
      assert.equal(error.code, 'EPERM');
      return true;
    },
  );

  // 旧 runtime 必须原样可用：这是"应用正在运行"时唯一可接受的结果。
  assert.equal(fs.readFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'utf8'), 'old');
  assert.deepEqual(leftoverEntries(root), []);
  // 备份改名（SWAP 预算）先失败，不会再走到落位改名。
  assert.deepEqual(slept, [250, 750]);
});

test('replaceDirectory: rolls back to the previous runtime when placement keeps failing', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destinationDir = path.join(root, 'win32-x64');
  fs.mkdirSync(path.join(destinationDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'old');
  const stagingDir = makeStagingDir(root, 'new');

  const slept = [];
  const renameSync = (source, destination) => {
    // staging（刚写入的 .exe 被扫描占用）改名持续失败；旧目录改名正常。
    if (source === stagingDir) throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' });
    fs.renameSync(source, destination);
  };
  assert.throws(
    () => replaceDirectory(stagingDir, destinationDir, { renameSync, sleep: (ms) => slept.push(ms) }),
    /EPERM/,
  );

  assert.equal(fs.readFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'utf8'), 'old');
  assert.deepEqual(leftoverEntries(root), []);
  assert.deepEqual(slept, [250, 500, 1000, 2000, 4000]); // PLACEMENT 预算用满后回滚
});

test('replaceDirectory: an undeletable backup does not turn a successful placement into a failure', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destinationDir = path.join(root, 'win32-x64');
  fs.mkdirSync(path.join(destinationDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'old');
  const stagingDir = makeStagingDir(root, 'new');

  const warnings = [];
  const remove = (targetPath) => {
    if (targetPath.includes('.backup-')) throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' });
    fs.rmSync(targetPath, { recursive: true, force: true });
  };

  replaceDirectory(stagingDir, destinationDir, { remove, warn: (message) => warnings.push(message), sleep: () => {} });

  assert.equal(fs.readFileSync(path.join(destinationDir, 'bin', 'codex.exe'), 'utf8'), 'new');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /旧 runtime 备份未能删除/);
});
