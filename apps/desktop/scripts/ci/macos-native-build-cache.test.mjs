import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  MACOS_NATIVE_BUILD_CACHE_ENABLE_ENV,
  MACOS_NATIVE_BUILD_CONCURRENCY_ENV,
  acquireSwiftPmScratchLock,
  computeMacNativeCacheKey,
  createNativeBuildPool,
  getMacToolchainFingerprint,
  resetCachedMacToolchainFingerprintForTests,
  resolveMacNativeBuildConcurrency,
  validateMachoBinaryForArch,
  withMacNativeBuildCache,
  withMacNativeBuildCacheSync,
} from './macos-native-build-cache';
import {
  AGENT_ACTIVITY_ADDON_RELATIVE_PATH,
  installAgentActivityExtension,
} from '../../native/agent-island/live-activity/build.mjs';
import {
  DESKTOP_WIDGETS_ADDON_RELATIVE_PATH,
  installDesktopWidgetsExtension,
} from '../../native/desktop-widgets/build.mjs';

let tempRoot = '';

beforeAll(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-mac-native-cache-'));
});

afterAll(() => {
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

function makeThinMacho(arch, tag = 'payload') {
  const cpu = arch === 'arm64' ? 0x0100000c : 0x01000007;
  const header = Buffer.alloc(16);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeInt32LE(cpu, 4);
  return Buffer.concat([header, Buffer.from(tag, 'utf8')]);
}

function makeFatMacho(arches, tag = 'fat-payload') {
  const header = Buffer.alloc(8 + arches.length * 20);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(arches.length, 4);
  arches.forEach((arch, index) => {
    const cpu = arch === 'arm64' ? 0x0100000c : 0x01000007;
    header.writeInt32BE(cpu, 8 + index * 20);
  });
  return Buffer.concat([header, Buffer.from(tag, 'utf8')]);
}

const FIXED_TOOLCHAIN = {
  swiftc: 'Apple Swift version 6.2',
  clang: 'Apple clang version 17.0.0',
  sdkVersion: '15.4',
  xcodebuild: 'Xcode 16.3',
  nodeVersion: null,
};

const SILENT_LOGGER = {
  log: () => {},
  warn: () => {},
};

describe('macos-native-build-cache', () => {
  it('validates thin and universal Mach-O binaries against target arch', () => {
    const x64Bin = makeThinMacho('x64');
    const arm64Bin = makeThinMacho('arm64');
    const universalBin = makeFatMacho(['x64', 'arm64']);

    expect(validateMachoBinaryForArch(x64Bin, 'x64').ok).toBe(true);
    expect(validateMachoBinaryForArch(x64Bin, 'arm64').ok).toBe(false);
    expect(validateMachoBinaryForArch(arm64Bin, 'arm64').ok).toBe(true);
    expect(validateMachoBinaryForArch(arm64Bin, 'universal').ok).toBe(false);
    expect(validateMachoBinaryForArch(universalBin, 'universal').ok).toBe(true);
    expect(validateMachoBinaryForArch(universalBin, 'x64').ok).toBe(true);
    expect(validateMachoBinaryForArch(Buffer.from('not-macho-bytes'), 'arm64').ok).toBe(false);
  });

  it('hits cache on identical inputs and invalidates on source, header, flags, deploymentTarget, toolchain, arch, or CINDY_APP_ID changes', async () => {
    const caseDir = fs.mkdtempSync(path.join(tempRoot, 'keys-'));
    const cacheDir = path.join(caseDir, 'cache');
    const srcFile = path.join(caseDir, 'helper.swift');
    const headerFile = path.join(caseDir, 'away-mask.h');
    const iconFile = path.join(caseDir, 'icon.icns');
    const outFile = path.join(caseDir, 'out', 'helper');
    fs.writeFileSync(srcFile, 'print("v1")', 'utf8');
    fs.writeFileSync(headerFile, '#define MASK_V 1\n', 'utf8');
    fs.writeFileSync(iconFile, 'icns-v1', 'utf8');

    const builder = vi.fn(async (arch = 'arm64', tag = 'v1') => {
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, makeThinMacho(arch, tag));
      if (process.platform !== 'win32') fs.chmodSync(outFile, 0o755);
    });

    const baseOptions = () => ({
      targetId: 'menubar-helper',
      arch: 'arm64',
      deploymentTarget: '14.0',
      compilerFlags: ['swiftc', '-O'],
      toolchain: FIXED_TOOLCHAIN,
      extraEnv: { CINDY_APP_ID: 'com.xd.cindy', MACOSX_DEPLOYMENT_TARGET: '14.0' },
      inputPaths: [srcFile, headerFile, iconFile],
      outputs: [{ type: 'file', path: outFile, macho: true, mode: 0o755 }],
      cacheDir,
      logger: SILENT_LOGGER,
    });

    const first = await withMacNativeBuildCache(baseOptions(), () => builder('arm64', 'build-1'));
    expect(first.cacheHit).toBe(false);
    expect(builder).toHaveBeenCalledTimes(1);

    fs.rmSync(outFile, { force: true });
    const second = await withMacNativeBuildCache(baseOptions(), () => builder('arm64', 'build-2'));
    expect(second.cacheHit).toBe(true);
    expect(second.cacheKey).toBe(first.cacheKey);
    expect(builder).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(outFile).includes(Buffer.from('build-1'))).toBe(true);

    fs.writeFileSync(headerFile, '#define MASK_V 2\n', 'utf8');
    const afterHeaderChange = await withMacNativeBuildCache(baseOptions(), () => builder('arm64', 'build-3'));
    expect(afterHeaderChange.cacheHit).toBe(false);
    expect(builder).toHaveBeenCalledTimes(2);

    fs.writeFileSync(iconFile, 'icns-v2', 'utf8');
    const afterIconChange = await withMacNativeBuildCache(baseOptions(), () => builder('arm64', 'build-4'));
    expect(afterIconChange.cacheHit).toBe(false);
    expect(builder).toHaveBeenCalledTimes(3);

    const daemonFlags = await withMacNativeBuildCache(
      { ...baseOptions(), compilerFlags: ['swiftc', '-O', '-D', 'DESKTOP_INPUT_REMOTE_DAEMON'] },
      () => builder('arm64', 'daemon'),
    );
    expect(daemonFlags.cacheHit).toBe(false);
    expect(daemonFlags.cacheKey).not.toBe(afterIconChange.cacheKey);

    const changedDeployment = await withMacNativeBuildCache(
      {
        ...baseOptions(),
        deploymentTarget: '15.0',
        extraEnv: { CINDY_APP_ID: 'com.xd.cindy', MACOSX_DEPLOYMENT_TARGET: '15.0' },
      },
      () => builder('arm64', 'dep15'),
    );
    expect(changedDeployment.cacheHit).toBe(false);

    const changedToolchain = await withMacNativeBuildCache(
      { ...baseOptions(), toolchain: { ...FIXED_TOOLCHAIN, swiftc: 'Apple Swift version 6.3' } },
      () => builder('arm64', 'swift63'),
    );
    expect(changedToolchain.cacheHit).toBe(false);

    const changedAppId = await withMacNativeBuildCache(
      { ...baseOptions(), extraEnv: { CINDY_APP_ID: 'com.xd.cindycn', MACOSX_DEPLOYMENT_TARGET: '14.0' } },
      () => builder('arm64', 'cn'),
    );
    expect(changedAppId.cacheHit).toBe(false);

    const x64Build = await withMacNativeBuildCache(
      { ...baseOptions(), arch: 'x64' },
      () => builder('x64', 'x64-bin'),
    );
    expect(x64Build.cacheHit).toBe(false);
    expect(x64Build.cacheKey).not.toBe(afterIconChange.cacheKey);
  });

  it('restores multi-file and directory bundle outputs completely', () => {
    const caseDir = fs.mkdtempSync(path.join(tempRoot, 'multi-'));
    const cacheDir = path.join(caseDir, 'cache');
    const srcDir = path.join(caseDir, 'Sources');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'main.swift'), 'print("ok")', 'utf8');

    const binPath = path.join(caseDir, 'dist', 'cindy-macos-remote-credentials');
    const bundlePath = path.join(caseDir, 'dist', 'CindyRemoteCredentials.bundle');
    const buildFn = vi.fn(() => {
      fs.mkdirSync(path.join(bundlePath, 'Resources'), { recursive: true });
      fs.writeFileSync(binPath, makeThinMacho('arm64', 'cred-bin'));
      fs.writeFileSync(path.join(bundlePath, 'Info.plist'), '<plist/>', 'utf8');
      fs.writeFileSync(path.join(bundlePath, 'Resources', 'credentials.json'), '{"ok":true}', 'utf8');
    });

    const opts = {
      targetId: 'macos-remote-credentials',
      arch: 'arm64',
      deploymentTarget: 'macos12.0',
      compilerFlags: ['swift', 'build', '-c', 'release'],
      toolchain: FIXED_TOOLCHAIN,
      inputPaths: [srcDir],
      outputs: [
        { type: 'file', path: binPath, macho: true, mode: 0o755 },
        { type: 'dir', path: bundlePath },
      ],
      cacheDir,
      logger: SILENT_LOGGER,
    };

    const first = withMacNativeBuildCacheSync(opts, buildFn);
    expect(first.cacheHit).toBe(false);
    expect(buildFn).toHaveBeenCalledTimes(1);

    fs.rmSync(path.join(caseDir, 'dist'), { recursive: true, force: true });
    const second = withMacNativeBuildCacheSync(opts, buildFn);
    expect(second.cacheHit).toBe(true);
    expect(buildFn).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(binPath).includes(Buffer.from('cred-bin'))).toBe(true);
    expect(fs.readFileSync(path.join(bundlePath, 'Info.plist'), 'utf8')).toBe('<plist/>');
    expect(fs.readFileSync(path.join(bundlePath, 'Resources', 'credentials.json'), 'utf8')).toBe('{"ok":true}');
  });

  it('evicts corrupt, missing-file, and wrong-arch Mach-O cache entries and rebuilds safely', () => {
    const caseDir = fs.mkdtempSync(path.join(tempRoot, 'corrupt-'));
    const cacheDir = path.join(caseDir, 'cache');
    const srcFile = path.join(caseDir, 'input.m');
    const outFile = path.join(caseDir, 'out', 'tool');
    fs.writeFileSync(srcFile, 'int main(){}', 'utf8');

    const warnings = [];
    const logger = { log: () => {}, warn: (msg) => warnings.push(msg) };
    let buildCount = 0;
    const opts = {
      targetId: 'corrupt-test',
      arch: 'arm64',
      deploymentTarget: '12.0',
      compilerFlags: ['clang'],
      toolchain: FIXED_TOOLCHAIN,
      inputPaths: [srcFile],
      outputs: [{ type: 'file', path: outFile, macho: true }],
      cacheDir,
      logger,
    };

    const buildValid = () => {
      buildCount += 1;
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, makeThinMacho('arm64', `valid-${buildCount}`));
    };

    const first = withMacNativeBuildCacheSync(opts, buildValid);
    expect(first.cacheHit).toBe(false);
    expect(first.entryDir).toBeTruthy();

    const cachedPayload = path.join(first.entryDir, 'payload', '0', 'tool');
    const bytes = fs.readFileSync(cachedPayload);
    bytes[bytes.length - 1] ^= 0xff;
    fs.writeFileSync(cachedPayload, bytes);

    const afterTamper = withMacNativeBuildCacheSync(opts, buildValid);
    expect(afterTamper.cacheHit).toBe(false);
    expect(buildCount).toBe(2);
    expect(warnings.some((w) => w.includes('corrupt cached payload'))).toBe(true);

    fs.rmSync(cachedPayload, { force: true });
    const afterMissing = withMacNativeBuildCacheSync(opts, buildValid);
    expect(afterMissing.cacheHit).toBe(false);
    expect(buildCount).toBe(3);

    const manifestPath = path.join(first.entryDir, 'manifest.json');
    const wrongArchBytes = makeThinMacho('x64', 'wrong-arch');
    fs.writeFileSync(cachedPayload, wrongArchBytes);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.files[0].size = wrongArchBytes.length;
    const { createHash } = require('node:crypto');
    manifest.files[0].sha256 = createHash('sha256').update(wrongArchBytes).digest('hex');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

    const afterWrongArch = withMacNativeBuildCacheSync(opts, buildValid);
    expect(afterWrongArch.cacheHit).toBe(false);
    expect(buildCount).toBe(4);
    expect(warnings.some((w) => w.includes('invalid Mach-O'))).toBe(true);
  });

  it('handles concurrent writes to the same cache key atomically without corruption', async () => {
    const caseDir = fs.mkdtempSync(path.join(tempRoot, 'concurrent-'));
    const cacheDir = path.join(caseDir, 'cache');
    const srcFile = path.join(caseDir, 'src.swift');
    fs.writeFileSync(srcFile, 'let x = 1', 'utf8');

    const runOne = (idx) => {
      const outFile = path.join(caseDir, `out-${idx}`, 'bin');
      return withMacNativeBuildCache(
        {
          targetId: 'concurrent-target',
          arch: 'arm64',
          deploymentTarget: '14.0',
          compilerFlags: ['swiftc'],
          toolchain: FIXED_TOOLCHAIN,
          inputPaths: [srcFile],
          outputs: [{ type: 'file', path: outFile, macho: true }],
          cacheDir,
          logger: SILENT_LOGGER,
        },
        async () => {
          await Promise.resolve();
          fs.mkdirSync(path.dirname(outFile), { recursive: true });
          fs.writeFileSync(outFile, makeThinMacho('arm64', `worker-${idx}`));
        },
      );
    };

    const results = await Promise.all([runOne(1), runOne(2), runOne(3), runOne(4)]);
    const keys = new Set(results.map((r) => r.cacheKey));
    expect(keys.size).toBe(1);

    const verifyOut = path.join(caseDir, 'verify', 'bin');
    const verifyBuilder = vi.fn();
    const hit = await withMacNativeBuildCache(
      {
        targetId: 'concurrent-target',
        arch: 'arm64',
        deploymentTarget: '14.0',
        compilerFlags: ['swiftc'],
        toolchain: FIXED_TOOLCHAIN,
        inputPaths: [srcFile],
        outputs: [{ type: 'file', path: verifyOut, macho: true }],
        cacheDir,
        logger: SILENT_LOGGER,
      },
      verifyBuilder,
    );
    expect(hit.cacheHit).toBe(true);
    expect(verifyBuilder).not.toHaveBeenCalled();
    expect(validateMachoBinaryForArch(fs.readFileSync(verifyOut), 'arm64').ok).toBe(true);
  });

  it('prunes oldest cache entries by mtime when exceeding maxBytes and respects disable switch', () => {
    const caseDir = fs.mkdtempSync(path.join(tempRoot, 'lru-'));
    const cacheDir = path.join(caseDir, 'cache');
    const outFile = path.join(caseDir, 'out.bin');

    const entries = [];
    for (let index = 1; index <= 3; index += 1) {
      const srcFile = path.join(caseDir, `src-${index}.swift`);
      fs.writeFileSync(srcFile, `let v = ${index}`, 'utf8');
      const result = withMacNativeBuildCacheSync(
        {
          targetId: 'lru-target',
          arch: 'arm64',
          deploymentTarget: '14.0',
          compilerFlags: ['swiftc'],
          toolchain: FIXED_TOOLCHAIN,
          inputPaths: [srcFile],
          outputs: [{ type: 'file', path: outFile, macho: true }],
          cacheDir,
          maxBytes: 1024 * 1024,
          logger: SILENT_LOGGER,
        },
        () => {
          fs.writeFileSync(outFile, makeThinMacho('arm64', 'x'.repeat(200)));
        },
      );
      entries.push({ srcFile, entryDir: result.entryDir });
      const ts = new Date(1_700_000_000_000 + index * 10_000);
      fs.utimesSync(result.entryDir, ts, ts);
    }

    const src4 = path.join(caseDir, 'src-4.swift');
    fs.writeFileSync(src4, 'let v = 4', 'utf8');
    const fourth = withMacNativeBuildCacheSync(
      {
        targetId: 'lru-target',
        arch: 'arm64',
        deploymentTarget: '14.0',
        compilerFlags: ['swiftc'],
        toolchain: FIXED_TOOLCHAIN,
        inputPaths: [src4],
        outputs: [{ type: 'file', path: outFile, macho: true }],
        cacheDir,
        maxBytes: 1200,
        logger: SILENT_LOGGER,
      },
      () => {
        fs.writeFileSync(outFile, makeThinMacho('arm64', 'y'.repeat(200)));
      },
    );

    expect(fs.existsSync(entries[0].entryDir)).toBe(false);
    expect(fs.existsSync(fourth.entryDir)).toBe(true);

    const disabledBuilder = vi.fn(() => {
      fs.writeFileSync(outFile, makeThinMacho('arm64', 'disabled'));
    });
    const disabledRes = withMacNativeBuildCacheSync(
      {
        targetId: 'lru-target',
        arch: 'arm64',
        deploymentTarget: '14.0',
        compilerFlags: ['swiftc'],
        toolchain: FIXED_TOOLCHAIN,
        inputPaths: [src4],
        outputs: [{ type: 'file', path: outFile, macho: true }],
        cacheDir,
        env: { [MACOS_NATIVE_BUILD_CACHE_ENABLE_ENV]: '0' },
        logger: SILENT_LOGGER,
      },
      disabledBuilder,
    );
    expect(disabledRes.cacheHit).toBe(false);
    expect(disabledRes.cacheKey).toBeNull();
    expect(disabledBuilder).toHaveBeenCalledTimes(1);
  });

  it('acquires SwiftPM persistent scratch lock, falls back to mkdtempSync on contention, and reclaims stale dead locks', () => {
    const caseDir = fs.mkdtempSync(path.join(tempRoot, 'swiftpm-lock-'));
    const scratchDir = path.join(caseDir, 'persistent-scratch');
    const fallbackParent = path.join(caseDir, 'fallbacks');
    fs.mkdirSync(fallbackParent, { recursive: true });

    const first = acquireSwiftPmScratchLock(scratchDir, {
      now: () => 100_000,
      isPidAlive: () => true,
      fallbackParentDir: fallbackParent,
    });
    expect(first.acquired).toBe(true);
    expect(first.isFallback).toBe(false);
    expect(first.scratchDir).toBe(scratchDir);
    expect(fs.existsSync(first.lockDir)).toBe(true);

    const contended = acquireSwiftPmScratchLock(scratchDir, {
      now: () => 101_000,
      isPidAlive: () => true,
      fallbackParentDir: fallbackParent,
    });
    expect(contended.acquired).toBe(false);
    expect(contended.isFallback).toBe(true);
    expect(contended.scratchDir).not.toBe(scratchDir);
    expect(fs.existsSync(contended.scratchDir)).toBe(true);

    contended.release();
    expect(fs.existsSync(contended.scratchDir)).toBe(false);
    expect(fs.existsSync(first.lockDir)).toBe(true);

    first.release();
    expect(fs.existsSync(first.lockDir)).toBe(false);

    const staleLock = acquireSwiftPmScratchLock(scratchDir, {
      now: () => 1_000,
      isPidAlive: () => true,
      fallbackParentDir: fallbackParent,
    });
    expect(staleLock.acquired).toBe(true);

    const reclaimed = acquireSwiftPmScratchLock(scratchDir, {
      now: () => 1_000 + 31 * 60 * 1000,
      staleMs: 30 * 60 * 1000,
      isPidAlive: () => false,
      fallbackParentDir: fallbackParent,
    });
    expect(reclaimed.acquired).toBe(true);
    expect(reclaimed.isFallback).toBe(false);
    expect(reclaimed.scratchDir).toBe(scratchDir);

    staleLock.release();
    expect(fs.existsSync(reclaimed.lockDir)).toBe(true);

    reclaimed.release();
    expect(fs.existsSync(reclaimed.lockDir)).toBe(false);

    const racedOldLock = acquireSwiftPmScratchLock(scratchDir, {
      now: () => 2_000,
      isPidAlive: () => true,
      fallbackParentDir: fallbackParent,
    });
    expect(racedOldLock.acquired).toBe(true);
    let freshActiveLock = null;
    const racedReclaimer = acquireSwiftPmScratchLock(scratchDir, {
      now: () => 2_000 + 31 * 60 * 1000,
      staleMs: 30 * 60 * 1000,
      isPidAlive: (pid) => pid === 999_999,
      fallbackParentDir: fallbackParent,
      onBeforeStaleRename: () => {
        fs.rmSync(racedOldLock.lockDir, { recursive: true, force: true });
        fs.mkdirSync(racedOldLock.lockDir, { recursive: true });
        fs.writeFileSync(
          path.join(racedOldLock.lockDir, 'owner.json'),
          JSON.stringify({ pid: 999_999, createdAtMs: 2_000 + 31 * 60 * 1000, token: 'fresh-active-token' }),
          'utf8',
        );
        freshActiveLock = racedOldLock.lockDir;
      },
    });
    expect(racedReclaimer.acquired).toBe(false);
    expect(racedReclaimer.isFallback).toBe(true);
    expect(fs.existsSync(freshActiveLock)).toBe(true);
    const preservedOwner = JSON.parse(
      fs.readFileSync(path.join(freshActiveLock, 'owner.json'), 'utf8'),
    );
    expect(preservedOwner.token).toBe('fresh-active-token');
    racedReclaimer.release();
    fs.rmSync(freshActiveLock, { recursive: true, force: true });
  });

  it('enforces directory output and machoRelPaths completeness on both store and restore', () => {
    const caseDir = fs.mkdtempSync(path.join(tempRoot, 'dir-completeness-'));
    const cacheDir = path.join(caseDir, 'cache');
    const srcFile = path.join(caseDir, 'src.swift');
    fs.writeFileSync(srcFile, 'let ok = 1', 'utf8');

    const binPath = path.join(caseDir, 'out', 'tool');
    const bundleDir = path.join(caseDir, 'out', 'Resources.bundle');
    const warnings = [];
    const logger = { log: () => {}, warn: (msg) => warnings.push(msg) };

    const missingMachoBuilder = vi.fn(() => {
      fs.mkdirSync(path.join(bundleDir, 'MacOS'), { recursive: true });
      fs.writeFileSync(binPath, makeThinMacho('arm64', 'main'));
      fs.writeFileSync(path.join(bundleDir, 'Info.plist'), '<plist/>', 'utf8');
    });
    const optsWithMachoRel = {
      targetId: 'dir-macho-check',
      arch: 'arm64',
      deploymentTarget: '14.0',
      compilerFlags: ['swiftc'],
      toolchain: FIXED_TOOLCHAIN,
      inputPaths: [srcFile],
      outputs: [
        { type: 'file', path: binPath, macho: true },
        { type: 'dir', path: bundleDir, machoRelPaths: ['MacOS/Helper'] },
      ],
      cacheDir,
      logger,
    };

    const skippedStore = withMacNativeBuildCacheSync(optsWithMachoRel, missingMachoBuilder);
    expect(skippedStore.cacheHit).toBe(false);
    expect(fs.existsSync(path.join(skippedStore.entryDir, 'manifest.json'))).toBe(false);
    expect(warnings.some((w) => w.includes('missing declared Mach-O output MacOS/Helper'))).toBe(true);

    let fullBuilds = 0;
    const validBuilder = () => {
      fullBuilds += 1;
      fs.mkdirSync(path.join(bundleDir, 'MacOS'), { recursive: true });
      fs.writeFileSync(binPath, makeThinMacho('arm64', `main-${fullBuilds}`));
      fs.writeFileSync(path.join(bundleDir, 'MacOS', 'Helper'), makeThinMacho('arm64', `helper-${fullBuilds}`));
      fs.writeFileSync(path.join(bundleDir, 'Info.plist'), '<plist/>', 'utf8');
    };

    const stored = withMacNativeBuildCacheSync(optsWithMachoRel, validBuilder);
    expect(stored.cacheHit).toBe(false);
    expect(fullBuilds).toBe(1);

    const manifestPath = path.join(stored.entryDir, 'manifest.json');
    const manifestMissingMacho = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifestMissingMacho.files = manifestMissingMacho.files.filter(
      (entry) => !(entry.outputIndex === 1 && entry.entryRelPath === 'MacOS/Helper'),
    );
    fs.writeFileSync(manifestPath, JSON.stringify(manifestMissingMacho), 'utf8');

    const afterMissingMacho = withMacNativeBuildCacheSync(optsWithMachoRel, validBuilder);
    expect(afterMissingMacho.cacheHit).toBe(false);
    expect(fullBuilds).toBe(2);
    expect(warnings.some((w) => w.includes('missing Mach-O entry MacOS/Helper'))).toBe(true);

    const manifestMissingDir = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifestMissingDir.files = manifestMissingDir.files.filter((entry) => entry.outputIndex !== 1);
    manifestMissingDir.dirs = [];
    fs.writeFileSync(manifestPath, JSON.stringify(manifestMissingDir), 'utf8');

    const afterMissingDir = withMacNativeBuildCacheSync(optsWithMachoRel, validBuilder);
    expect(afterMissingDir.cacheHit).toBe(false);
    expect(fullBuilds).toBe(3);
    expect(warnings.some((w) => w.includes('incomplete directory output'))).toBe(true);
  });

  it('bounds native build pool concurrency, releases slots on error, and resolves concurrency env overrides', async () => {
    expect(resolveMacNativeBuildConcurrency({ env: {}, availableParallelism: () => 1 })).toBe(1);
    expect(resolveMacNativeBuildConcurrency({ env: {}, availableParallelism: () => 12 })).toBe(4);
    expect(
      resolveMacNativeBuildConcurrency({
        env: { [MACOS_NATIVE_BUILD_CONCURRENCY_ENV]: '6' },
        availableParallelism: () => 2,
      }),
    ).toBe(6);
    expect(
      resolveMacNativeBuildConcurrency({
        env: { [MACOS_NATIVE_BUILD_CONCURRENCY_ENV]: '99' },
        availableParallelism: () => 2,
      }),
    ).toBe(8);
    expect(
      resolveMacNativeBuildConcurrency({
        env: { [MACOS_NATIVE_BUILD_CONCURRENCY_ENV]: '0' },
        availableParallelism: () => 3,
      }),
    ).toBe(3);

    const pool = createNativeBuildPool(2);
    let active = 0;
    let maxActive = 0;
    const ran = [];

    const makeJob = (id, shouldFail = false) =>
      pool(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await Promise.resolve();
        ran.push(id);
        try {
          if (shouldFail) throw new Error(`boom-${id}`);
          return id;
        } finally {
          active -= 1;
        }
      });

    const settled = await Promise.allSettled([
      makeJob('a'),
      makeJob('b', true),
      makeJob('c'),
      makeJob('d'),
    ]);
    expect(maxActive).toBe(2);
    expect(active).toBe(0);
    expect(ran.sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(settled[1].status).toBe('rejected');
    expect(settled[2].status).toBe('fulfilled');
    expect(settled[3].status).toBe('fulfilled');
  });

  it('caches toolchain probe per process and separates N-API nodeVersion inclusion', () => {
    resetCachedMacToolchainFingerprintForTests();
    const calls = [];
    const probe = (cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      if (args.includes('--show-sdk-version')) return '15.4';
      if (cmd === 'xcodebuild') return '';
      return `${cmd}-ok`;
    };
    const fpNoNode = getMacToolchainFingerprint({ probe, includeNodeVersion: false });
    const fpWithNode = getMacToolchainFingerprint({ probe, includeNodeVersion: true, nodeVersion: '22.14.0' });
    expect(fpNoNode.xcodebuild).toBe('none');
    expect(fpNoNode.nodeVersion).toBeNull();
    expect(fpWithNode.nodeVersion).toBe('22.14.0');
    expect(calls.length).toBeGreaterThan(0);

    const k1 = computeMacNativeCacheKey({
      targetId: 't',
      arch: 'arm64',
      toolchain: fpNoNode,
      inputPaths: [],
    });
    const k2 = computeMacNativeCacheKey({
      targetId: 't',
      arch: 'arm64',
      toolchain: fpWithNode,
      inputPaths: [],
    });
    expect(k1.key).not.toBe(k2.key);
  });

  it('re-runs Info.plist, dynamic entitlements, codesign, and host plist on CindyDesktopWidgets.appex cache hits', () => {
    const caseDir = fs.mkdtempSync(path.join(tempRoot, 'widgets-appex-'));
    const cacheDir = path.join(caseDir, 'cache');
    const sourceRoot = path.join(caseDir, 'src-widgets');
    const desktopRoot = path.join(caseDir, 'desktop');
    const sharedRoot = path.join(caseDir, 'shared-widgets');
    fs.mkdirSync(sourceRoot, { recursive: true });
    fs.mkdirSync(path.join(desktopRoot, 'native', 'menubar'), { recursive: true });
    fs.mkdirSync(path.join(sharedRoot, 'Assets.xcassets', 'logo-cindy.imageset'), { recursive: true });
    fs.writeFileSync(path.join(sourceRoot, 'MacWidgetSupport.swift'), 'struct S {}', 'utf8');
    for (const file of [
      'CindyUsageWidgets.swift',
      'UsageWidgetModel.swift',
      'WidgetPalette.swift',
      'QuotaWidgetViews.swift',
      'UsageWidgetViews.swift',
      'SingleSourceViews.swift',
      'ComputerIntent.swift',
    ]) {
      fs.writeFileSync(path.join(sharedRoot, file), `let f = "${file}"`, 'utf8');
    }
    fs.writeFileSync(path.join(sharedRoot, 'Assets.xcassets', 'Contents.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(sharedRoot, 'Assets.xcassets', 'logo-cindy.imageset', 'logo.png'), 'png', 'utf8');
    for (const font of ['BarlowCondensed-Medium.ttf', 'BarlowCondensed-SemiBold.ttf']) {
      fs.writeFileSync(path.join(desktopRoot, 'native', 'menubar', font), font, 'utf8');
    }
    for (const lang of ['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'de', 'es', 'fr', 'pt-BR', 'pt-PT', 'id']) {
      fs.mkdirSync(path.join(sharedRoot, `${lang}.lproj`), { recursive: true });
      fs.writeFileSync(path.join(sharedRoot, `${lang}.lproj`, 'Localizable.strings'), `"k" = "${lang}";`, 'utf8');
    }

    const setupApp = (name) => {
      const appPath = path.join(caseDir, `${name}.app`);
      fs.mkdirSync(path.join(appPath, 'Contents', 'Resources', 'tools', 'desktop-widgets'), { recursive: true });
      fs.writeFileSync(path.join(appPath, 'Contents', 'Resources', DESKTOP_WIDGETS_ADDON_RELATIVE_PATH), 'addon');
      fs.writeFileSync(path.join(appPath, 'Contents', 'Info.plist'), '<plist/>');
      return appPath;
    };

    const events = [];
    let buildPayloadCalls = 0;

    const runInstall = (appPath, appId, version) =>
      installDesktopWidgetsExtension(appPath, 'arm64', {
        skipReason: () => null,
        swiftSupportsConstGather: () => true,
        sourceRoot,
        desktopRoot,
        sharedRoot,
        log: () => {},
        cacheOptions: { cacheDir, toolchain: FIXED_TOOLCHAIN, logger: SILENT_LOGGER },
        plistBuddy: (_plist, cmd) => {
          if (cmd.includes('CFBundleIdentifier')) return appId;
          if (cmd.includes('CFBundleShortVersionString')) return version;
          return `${version}.1`;
        },
        buildUnsignedPayload: () => {
          buildPayloadCalls += 1;
          events.push(`build:${appId}`);
          const appex = path.join(appPath, 'Contents/PlugIns/CindyDesktopWidgets.appex');
          fs.mkdirSync(path.join(appex, 'Contents/MacOS'), { recursive: true });
          fs.mkdirSync(path.join(appex, 'Contents/Resources/Metadata.appintents'), { recursive: true });
          fs.writeFileSync(path.join(appex, 'Contents/MacOS/CindyDesktopWidgets'), makeThinMacho('arm64', 'widgets'));
          fs.writeFileSync(path.join(appex, 'Contents/Resources/Metadata.appintents/extract.actionsdata'), 'meta');
          fs.writeFileSync(path.join(appex, 'Contents/Resources/Assets.car'), 'car');
        },
        codesign: (entitlementsPath, targetAppex) => {
          const entitlements = fs.readFileSync(entitlementsPath, 'utf8');
          events.push(`codesign:${appId}:${entitlements.includes(appId)}:${fs.existsSync(path.join(targetAppex, 'Contents/Info.plist'))}`);
        },
        plistSet: (_plist, key, _type, val) => {
          events.push(`plistSet:${key}:${val}`);
        },
      });

    const app1 = setupApp('Cindy-1');
    expect(runInstall(app1, 'com.xd.cindy', '1.0.0')).toBe(true);
    expect(buildPayloadCalls).toBe(1);

    const app2 = setupApp('Cindy-2');
    expect(runInstall(app2, 'com.xd.cindycn', '2.0.0')).toBe(true);
    expect(buildPayloadCalls).toBe(1);

    const plist2 = fs.readFileSync(
      path.join(app2, 'Contents/PlugIns/CindyDesktopWidgets.appex/Contents/Info.plist'),
      'utf8',
    );
    expect(plist2).toContain('com.xd.cindycn.desktop-widgets');
    expect(plist2).toContain('<string>2.0.0</string>');
    expect(events).toContain('codesign:com.xd.cindycn:true:true');
    expect(events.some((e) => e.includes('plistSet:CindyDesktopWidgetDataPath') && e.includes('com.xd.cindycn'))).toBe(true);
  });

  it('re-runs Info.plist, codesign, writeSilentAlertSound, and NSSupportsLiveActivities on CindyAgentActivity.appex cache hits and invalidates on helper change', () => {
    const caseDir = fs.mkdtempSync(path.join(tempRoot, 'live-activity-appex-'));
    const cacheDir = path.join(caseDir, 'cache');
    const sourceRoot = path.join(caseDir, 'src-la');
    fs.mkdirSync(sourceRoot, { recursive: true });
    fs.writeFileSync(path.join(sourceRoot, 'CindyAgentActivityAttributes.swift'), 'struct A {}', 'utf8');
    fs.writeFileSync(path.join(sourceRoot, 'CindyAgentActivityWidget.swift'), 'struct W {}', 'utf8');
    fs.writeFileSync(path.join(sourceRoot, 'extension.entitlements'), '<plist/>', 'utf8');

    const setupApp = (name, helperPayload) => {
      const appPath = path.join(caseDir, `${name}.app`);
      fs.mkdirSync(path.join(appPath, 'Contents', 'Resources', 'tools', 'agent-island'), { recursive: true });
      fs.writeFileSync(path.join(appPath, 'Contents', 'Resources', AGENT_ACTIVITY_ADDON_RELATIVE_PATH), 'addon');
      fs.writeFileSync(
        path.join(appPath, 'Contents', 'Resources', 'tools/agent-island/xdt-macos-agent-island-helper'),
        helperPayload,
      );
      fs.writeFileSync(path.join(appPath, 'Contents', 'Info.plist'), '<plist/>');
      return appPath;
    };

    const events = [];
    let buildPayloadCalls = 0;

    const runInstall = (appPath, appId, version) =>
      installAgentActivityExtension(appPath, 'arm64', {
        skipReason: () => null,
        sourceRoot,
        log: () => {},
        cacheOptions: { cacheDir, toolchain: FIXED_TOOLCHAIN, logger: SILENT_LOGGER },
        plistBuddy: (_plist, cmd) => {
          if (cmd.includes('CFBundleIdentifier')) return appId;
          if (cmd.includes('CFBundleShortVersionString')) return version;
          return `${version}.1`;
        },
        buildUnsignedPayload: () => {
          buildPayloadCalls += 1;
          events.push(`build:${appId}`);
          const appex = path.join(appPath, 'Contents/PlugIns/CindyAgentActivity.appex');
          fs.mkdirSync(path.join(appex, 'Contents/MacOS'), { recursive: true });
          fs.mkdirSync(path.join(appex, 'Contents/Resources'), { recursive: true });
          fs.writeFileSync(path.join(appex, 'Contents/MacOS/CindyAgentActivity'), makeThinMacho('arm64', 'la'));
          fs.writeFileSync(path.join(appex, 'Contents/Resources/Assets.car'), 'mascots-car');
        },
        codesign: (_entitlementsPath, targetAppex) => {
          events.push(`codesign:${appId}:${fs.existsSync(path.join(targetAppex, 'Contents/Info.plist'))}`);
        },
        writeSilentAlertSound: (resourcesDir) => {
          fs.writeFileSync(path.join(resourcesDir, 'cindy-live-activity-silent.caf'), 'caf');
          events.push(`sound:${appId}`);
        },
        plistSet: (_plist, key, type, val) => {
          events.push(`plistSet:${appId}:${key}:${type}:${val}`);
        },
      });

    const app1 = setupApp('LA-1', 'helper-v1');
    expect(runInstall(app1, 'com.xd.cindy', '1.0.0')).toBe(true);
    expect(buildPayloadCalls).toBe(1);

    const app2 = setupApp('LA-2', 'helper-v1');
    expect(runInstall(app2, 'com.xd.cindycn', '1.1.0')).toBe(true);
    expect(buildPayloadCalls).toBe(1);
    expect(fs.existsSync(path.join(app2, 'Contents/Resources/cindy-live-activity-silent.caf'))).toBe(true);
    expect(fs.readFileSync(path.join(app2, 'Contents/PlugIns/CindyAgentActivity.appex/Contents/Resources/Assets.car'), 'utf8')).toBe('mascots-car');
    expect(events).toContain('codesign:com.xd.cindycn:true');
    expect(events).toContain('sound:com.xd.cindycn');
    expect(events).toContain('plistSet:com.xd.cindycn:NSSupportsLiveActivities:bool:true');

    const app3 = setupApp('LA-3', 'helper-v2-new-mascots');
    expect(runInstall(app3, 'com.xd.cindycn', '1.1.0')).toBe(true);
    expect(buildPayloadCalls).toBe(2);
  });
});
