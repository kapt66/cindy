import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  collectPackagedWindowsPeFiles,
  resolveWindowsSignConcurrency,
  signOneWindowsPeWithExternalCommand,
  signPackagedWindowsBinaries,
} from '../forge-windows-signing';
import { buildWindowsAuthenticodeAuditCommand } from './ci/package-lib.mjs';

let root = '';
let fixtureId = 0;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy win signing '));
});

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

function writeFixtureFiles(buildPath, relativeFiles) {
  for (const rel of relativeFiles) {
    const full = path.join(buildPath, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, `fixture:${rel}`);
  }
}

function createFakePackagedDir() {
  const buildPath = path.join(root, `pkg-${++fixtureId}`);
  const expectedSigned = [
    'Cindy.exe',
    'resources/cindy-updater.exe',
    'resources/remote-daemon/release/native/cindy-remote-media.exe',
    'resources/remote-daemon/release/native/cindy-remote-launcher.exe',
    'resources/remote-daemon/release/native/cindy-windows-desktop-input.exe',
    'resources/remote-daemon/release/native/cindy-windows-desktop-host.exe',
    'resources/agent-net/cindy-agent-net.node',
    'resources/app.asar.unpacked/native/sqlite-vec/win32-x64/vec0.dll',
    'resources/app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/libvips-42.dll',
    'resources/app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/libvips-cpp-8.18.3.dll',
    'resources/app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64-0.35.3.node',
    'resources/app.asar.unpacked/node_modules/@parcel/watcher-win32-x64/watcher.node',
    'resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
    'resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/conpty.node',
    'resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe',
    'resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/conpty/conpty.dll',
    'resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/conpty_console_list.node',
    'resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/pty.node',
    'resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/winpty-agent.exe',
    'resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/winpty.dll',
    'resources/app.asar.unpacked/node_modules/sherpa-onnx-win-x64/onnxruntime.dll',
    'resources/app.asar.unpacked/node_modules/sherpa-onnx-win-x64/onnxruntime_providers_shared.dll',
    'resources/app.asar.unpacked/node_modules/sherpa-onnx-win-x64/sherpa-onnx-c-api.dll',
    'resources/app.asar.unpacked/node_modules/sherpa-onnx-win-x64/sherpa-onnx-cxx-api.dll',
    'resources/app.asar.unpacked/node_modules/sherpa-onnx-win-x64/sherpa-onnx.node',
    'resources/tools/android-platform-tools/win32-x64/AdbWinApi.dll',
    'resources/tools/android-platform-tools/win32-x64/AdbWinUsbApi.dll',
    'resources/tools/android-platform-tools/win32-x64/adb.exe',
    'resources/tools/remote-desktop/cindy-windows-desktop-host.exe',
    'resources/tools/remote-desktop/cindy-windows-desktop-host.node',
    'resources/tools/remote-desktop/cindy-windows-desktop-input.exe',
    'resources/tools/ripgrep/rg.exe',
    'resources/tools/windows-taskbar/cindy-windows-taskbar.node',
    'resources/tools/custom/UPPERCASE.DLL',
  ];

  const excludedOrNonPe = [
    'd3dcompiler_47.dll',
    'dxil.dll',
    'ffmpeg.dll',
    'resources/cindy-updater-runtime/manifest.json',
    'resources/cindy-updater-runtime/vcruntime140.dll',
    'resources/cindy-updater-runtime/vcruntime140_1.dll',
    'resources/remote-daemon/release-manifest.json',
    'resources/remote-daemon/release/native/node.exe',
    'resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/obj/sqlite3.obj',
    'resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/obj/stale.dll',
    'resources/app.asar.unpacked/node_modules/node-pty/build/Release/obj.target/stale.node',
    'resources/app.asar',
    'resources/windows-installation-version.ps1',
    'resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.pdb',
    'resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.lib',
    'resources/app.asar.unpacked/node_modules/better-sqlite3/lib/database.js',
  ];

  writeFixtureFiles(buildPath, [...expectedSigned, ...excludedOrNonPe]);
  return { buildPath, expectedSigned };
}

describe('Windows packaged PE signing', () => {
  it('passes Cindy.exe and all resources/app.asar.unpacked .exe/.dll/.node files to the external signing command', async () => {
    const { buildPath, expectedSigned } = createFakePackagedDir();

    const recordsDir = path.join(buildPath, 'signed-records');
    fs.mkdirSync(recordsDir, { recursive: true });
    const mainDoneMarker = path.join(buildPath, 'main-done.txt');
    const fakeSignerScript = path.join(buildPath, 'fake-signer.cjs');
    fs.writeFileSync(
      fakeSignerScript,
      [
        'const crypto = require("node:crypto");',
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'const target = process.argv[2];',
        'if (!target || !fs.existsSync(target)) process.exit(2);',
        `const mainMarker = ${JSON.stringify(mainDoneMarker)};`,
        'if (path.basename(target) === "Cindy.exe") {',
        '  fs.writeFileSync(mainMarker, "done");',
        '} else if (!fs.existsSync(mainMarker)) {',
        '  process.exit(3);',
        '}',
        'const id = crypto.createHash("sha256").update(target).digest("hex");',
        `fs.writeFileSync(path.join(${JSON.stringify(recordsDir)}, id + ".txt"), target);`,
      ].join('\n'),
    );

    const signCmd = `"${process.execPath}" "${fakeSignerScript}" {file}`;
    const signed = await signPackagedWindowsBinaries(buildPath, {
      executableName: 'Cindy',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd,
      cacheEnabled: false,
    });

    const recorded = fs
      .readdirSync(recordsDir)
      .map((name) => fs.readFileSync(path.join(recordsDir, name), 'utf8'))
      .map((line) => path.relative(buildPath, line).split(path.sep).join('/'));

    const signedRel = signed.map((p) => path.relative(buildPath, p).split(path.sep).join('/'));
    expect(signedRel[0]).toBe('Cindy.exe');
    expect([...signedRel].sort()).toEqual([...recorded].sort());
    expect([...recorded].sort()).toEqual([...expectedSigned].sort());
  });

  it('does not collect PE files through linked resource paths', () => {
    const buildPath = path.join(root, `pkg-${++fixtureId}`);
    writeFixtureFiles(buildPath, ['Cindy.exe', 'outside-resources/helper.dll', 'resources/real.node']);
    const resources = path.join(buildPath, 'resources');
    fs.symlinkSync(
      path.join(buildPath, 'outside-resources'),
      path.join(resources, 'linked-tools'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    if (process.platform !== 'win32') {
      fs.symlinkSync(path.join(buildPath, 'Cindy.exe'), path.join(resources, 'linked.exe'), 'file');
    }

    expect(collectPackagedWindowsPeFiles(buildPath, 'Cindy')).toEqual([
      path.join(buildPath, 'Cindy.exe'),
      path.join(resources, 'real.node'),
    ]);
  });

  it('fails closed when the external signing command returns non-zero and leaves no partial file overwrite', async () => {
    const { buildPath } = createFakePackagedDir();
    const targetSqlite = path.join(
      buildPath,
      'resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
    );
    const originalContent = fs.readFileSync(targetSqlite, 'utf8');
    const failingSignerScript = path.join(buildPath, 'fail-on-sqlite.cjs');
    fs.writeFileSync(
      failingSignerScript,
      [
        'const fs = require("node:fs");',
        'const target = process.argv[2] || "";',
        'if (target.endsWith("better_sqlite3.node")) {',
        '  fs.writeFileSync(target, "PARTIAL-CORRUPT");',
        '  process.exit(42);',
        '}',
      ].join('\n'),
    );

    const signCmd = `"${process.execPath}" "${failingSignerScript}" {file}`;
    await expect(
      signPackagedWindowsBinaries(buildPath, {
        executableName: 'Cindy',
        platform: 'win32',
        hostPlatform: 'win32',
        signCmd,
        cacheEnabled: false,
      }),
    ).rejects.toThrow(/sign command exited 42.*better_sqlite3\.node/);
    expect(fs.readFileSync(targetSqlite, 'utf8')).toBe(originalContent);
  });

  it('rejects a signing command template missing the {file} placeholder', () => {
    const { buildPath } = createFakePackagedDir();
    expect(() =>
      signOneWindowsPeWithExternalCommand(
        path.join(buildPath, 'Cindy.exe'),
        `"${process.execPath}" -e "process.exit(0)"`,
      ),
    ).toThrow(/\{file\}/);
  });

  it('throws when the main Windows executable is missing', () => {
    const emptyBuildPath = path.join(root, `pkg-${++fixtureId}`);
    fs.mkdirSync(path.join(emptyBuildPath, 'resources'), { recursive: true });
    expect(() => collectPackagedWindowsPeFiles(emptyBuildPath, 'Cindy')).toThrow(
      /main Windows executable missing/,
    );
  });

  it('skips cleanly when CINDY_WIN_SIGN_CMD is unset or not packaging for Windows', async () => {
    const { buildPath } = createFakePackagedDir();
    const calls = [];
    const signFile = (target) => {
      calls.push(target);
    };

    expect(
      await signPackagedWindowsBinaries(buildPath, {
        executableName: 'Cindy',
        platform: 'win32',
        hostPlatform: 'win32',
        signCmd: '',
        signFile,
      }),
    ).toEqual([]);
    expect(
      await signPackagedWindowsBinaries(buildPath, {
        executableName: 'Cindy',
        platform: 'darwin',
        hostPlatform: 'darwin',
        signCmd: 'fake {file}',
        signFile,
      }),
    ).toEqual([]);
    expect(
      await signPackagedWindowsBinaries(buildPath, {
        executableName: 'Cindy',
        platform: 'win32',
        hostPlatform: 'darwin',
        signCmd: 'fake {file}',
        signFile,
      }),
    ).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('resolves CINDY_WIN_SIGN_CONCURRENCY with clamping and fallback', () => {
    expect(resolveWindowsSignConcurrency({})).toBe(4);
    expect(resolveWindowsSignConcurrency({ CINDY_WIN_SIGN_CONCURRENCY: '1' })).toBe(1);
    expect(resolveWindowsSignConcurrency({ CINDY_WIN_SIGN_CONCURRENCY: '6' })).toBe(6);
    expect(resolveWindowsSignConcurrency({ CINDY_WIN_SIGN_CONCURRENCY: '99' })).toBe(8);
    expect(resolveWindowsSignConcurrency({ CINDY_WIN_SIGN_CONCURRENCY: '0' })).toBe(4);
    expect(resolveWindowsSignConcurrency({ CINDY_WIN_SIGN_CONCURRENCY: '-2' })).toBe(4);
    expect(resolveWindowsSignConcurrency({ CINDY_WIN_SIGN_CONCURRENCY: 'abc' })).toBe(4);
  });

  it('bounds concurrent signing to the configured concurrency limit', async () => {
    const buildPath = path.join(root, `pkg-${++fixtureId}`);
    const files = [
      'Cindy.exe',
      'resources/p1.dll',
      'resources/p2.dll',
      'resources/p3.dll',
      'resources/p4.dll',
      'resources/p5.dll',
      'resources/p6.dll',
    ];
    writeFixtureFiles(buildPath, files);

    let active = 0;
    let maxActive = 0;
    const pendingReleases = [];
    const seen = [];

    const runPromise = signPackagedWindowsBinaries(buildPath, {
      executableName: 'Cindy',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'fake {file}',
      concurrency: 3,
      signFile: async (filePath) => {
        const rel = path.relative(buildPath, filePath).split(path.sep).join('/');
        seen.push(rel);
        if (rel === 'Cindy.exe') return;
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => {
          pendingReleases.push(resolve);
          if (pendingReleases.length === 3) {
            while (pendingReleases.length > 0) {
              pendingReleases.shift()();
            }
          }
        });
        active -= 1;
      },
    });

    await runPromise;
    expect(maxActive).toBe(3);
    expect(seen[0]).toBe('Cindy.exe');
    expect([...seen].sort()).toEqual([...files].sort());
  });

  it('preserves per-path callback semantics for custom signFile even with identical PE bytes and cache env set', async () => {
    const buildPath = path.join(root, `pkg-${++fixtureId}`);
    for (const rel of ['Cindy.exe', 'resources/a.dll', 'resources/b.dll', 'resources/c.node']) {
      const full = path.join(buildPath, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'identical-unsigned-bytes');
    }

    const calls = [];
    await signPackagedWindowsBinaries(buildPath, {
      executableName: 'Cindy',
      platform: 'win32',
      hostPlatform: 'win32',
      signCmd: 'fake {file}',
      env: { CINDY_WIN_SIGN_CACHE_DIR: path.join(root, 'unused-cache') },
      signFile: (filePath) => {
        calls.push(path.relative(buildPath, filePath).split(path.sep).join('/'));
      },
    });

    expect(calls[0]).toBe('Cindy.exe');
    expect([...calls].sort()).toEqual([
      'Cindy.exe',
      'resources/a.dll',
      'resources/b.dll',
      'resources/c.node',
    ]);
  });

  it('builds a PowerShell Authenticode audit covering .exe, .dll, and .node with escaped paths', () => {
    const command = buildWindowsAuthenticodeAuditCommand(
      "C:\\Cindy's Out\\Cindy-win32-x64",
      "C:\\Cindy's Out\\Cindy-win32-x64\\resources",
    );
    expect(command).toContain("C:\\Cindy''s Out\\Cindy-win32-x64");
    expect(command).toContain("C:\\Cindy''s Out\\Cindy-win32-x64\\resources");
    expect(command).toContain('-Filter *.exe');
    expect(command).toContain("'.dll','.node'");
    expect(command).toContain('Get-AuthenticodeSignature');
    expect(command).toContain('NotSigned');
    expect(command).toContain('HashMismatch');
  });
});
