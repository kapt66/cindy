import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  PLATFORM_ARCHS,
  VERSIONLESS_VERSION,
  assertPageManualCommitted,
  assertZipEntriesUseUtf8,
  buildBuildInfo,
  createWindowsHotfixZip,
  createWindowsHotfixZipAsync,
  debianArch,
  forgeCommandForPlatform,
  hostCanExecArch,
  pageManualBuildInfo,
  parsePackageArgs,
  packageNodeOptions,
  resolveWindowsSystemTar,
  signedBuildInfo,
} from '../../apps/desktop/scripts/ci/package-lib.mjs';
import {
  createMacDMGAsync,
  signAndPackMacApp,
} from '../../apps/desktop/scripts/ci/lib.mjs';

test('package Node options add headroom and preserve explicit limits and unrelated options', () => {
  const clean = { NODE_OPTIONS: '--trace-warnings' };
  assert.equal(packageNodeOptions({}), '--max-old-space-size=8192');
  assert.equal(packageNodeOptions({ NODE_OPTIONS: '  ' }), '--max-old-space-size=8192');
  assert.equal(packageNodeOptions(clean), '--trace-warnings --max-old-space-size=8192');
  assert.equal(clean.NODE_OPTIONS, '--trace-warnings');
  for (const value of [
    '--max-old-space-size=4096',
    '--max_old_space_size=6144',
    '--max-old-space-size 12288',
    '"--max-old-space-size=4096"',
    '"--max-old-space-size" 4096',
    '--trace-warnings --max-old-space-size="4096"',
  ]) {
    assert.equal(packageNodeOptions({ NODE_OPTIONS: value }), value);
  }
  const preload = '--require "./preload --max-old-space-size=4096.cjs"';
  assert.equal(packageNodeOptions({ NODE_OPTIONS: preload }), preload + ' --max-old-space-size=8192');
});

test('Desktop package and build launch Node with the expected heap, arguments and exit status', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-forge-heap-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const desktop = path.join(temp, 'apps', 'desktop with spaces');
  fs.mkdirSync(path.join(temp, 'scripts/shared'), { recursive: true });
  fs.copyFileSync(new URL('../shared/local-work-budget.mjs', import.meta.url), path.join(temp, 'scripts/shared/local-work-budget.mjs'));
  for (const rel of ['scripts/forge-cli.mjs', 'scripts/ci/package-lib.mjs']) {
    const dest = path.join(desktop, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(new URL('../../apps/desktop/' + rel, import.meta.url), dest);
  }
  const fakeCli = path.join(desktop, 'node_modules', '@electron-forge', 'cli', 'dist', 'electron-forge.js');
  fs.mkdirSync(path.dirname(fakeCli), { recursive: true });
  fs.writeFileSync(fakeCli, [
    'console.log(JSON.stringify({',
    '  heap: require("node:v8").getHeapStatistics().heap_size_limit,',
    '  options: process.env.NODE_OPTIONS,',
    '  argv: process.argv.slice(2),',
    '  cwd: process.cwd(),',
    '  inherited: process.env.FORGE_HEAP_TEST_ENV,',
    '}));',
    'if (process.argv.includes("--fixture-fail")) process.exitCode = 7;',
  ].join('\n'));
  const desktopPackageJson = JSON.parse(fs.readFileSync(
    new URL('../../apps/desktop/package.json', import.meta.url),
    'utf8',
  ));
  const run = (script, nodeOptions, args = []) => {
    const [runtime, ...command] = desktopPackageJson.scripts[script].split(' ');
    assert.equal(runtime, 'node');
    return spawnSync(process.execPath, [...command, ...args], {
      cwd: desktop,
      env: { ...process.env, NODE_OPTIONS: nodeOptions, FORGE_HEAP_TEST_ENV: 'kept' },
      encoding: 'utf8',
    });
  };
  for (const [script, command] of [['package', 'package'], ['build', 'make']]) {
    for (const [options, limitMiB] of [['--trace-warnings', 8192], ['"--max-old-space-size=4096"', 4096]]) {
      const args = ['--arch', 'x64', '--out', 'path with spaces & symbols'];
      const result = run(script, options, args);
      assert.equal(result.status, 0, result.stderr);
      const child = JSON.parse(result.stdout);
      assert.ok(child.heap >= limitMiB * 1024 * 1024 && child.heap < (limitMiB + 1024) * 1024 * 1024);
      assert.equal(child.options, limitMiB === 8192 ? options + ' --max-old-space-size=8192' : options);
      assert.deepEqual(child.argv, [command, ...args]);
      assert.equal(fs.realpathSync(child.cwd), fs.realpathSync(desktop));
      assert.equal(child.inherited, 'kept');
    }
  }
  const failed = run('build', '', ['--fixture-fail']);
  assert.equal(failed.status, 7, failed.stderr);
});

test('Desktop 默认版本与 versionless 打包哨兵一致', () => {
  const desktopPackageJson = JSON.parse(fs.readFileSync(
    new URL('../../apps/desktop/package.json', import.meta.url),
    'utf8',
  ));
  assert.equal(desktopPackageJson.version, VERSIONLESS_VERSION);
});

test('PLATFORM_ARCHS: linux、win32 与 darwin 均支持 x64 与 arm64', () => {
  assert.deepEqual([...PLATFORM_ARCHS.linux].sort(), ['arm64', 'x64']);
  assert.deepEqual([...PLATFORM_ARCHS.win32].sort(), ['arm64', 'x64']);
  assert.deepEqual([...PLATFORM_ARCHS.darwin].sort(), ['arm64', 'x64']);
});

test('parsePackageArgs: 版本无关本地包默认 global', () => {
  const out = parsePackageArgs([], { platform: 'linux', arch: 'x64' });
  assert.equal(out.region, 'global');
  assert.equal(out.versionSpec, null);
});

test('parsePackageArgs: 版本化打包必须显式指定 region', () => {
  assert.throws(
    () => parsePackageArgs(['--version', '1.2.3'], {
      platform: 'linux',
      arch: 'x64',
    }),
    /必须显式传 --region/,
  );
  assert.equal(
    parsePackageArgs(['--version', '1.2.3', '--region', 'global'], {
      platform: 'linux',
      arch: 'x64',
    }).region,
    'global',
  );
  assert.equal(
    parsePackageArgs(['--version', '1.2.3', '--region', 'cn'], {
      platform: 'linux',
      arch: 'x64',
    }).region,
    'cn',
  );
});

test('有版本打包缺省用已评审的 pin,并写进 build-info', () => {
  const host = { platform: 'linux', arch: 'x64' };
  assert.equal(parsePackageArgs(['--version', '1.2.3', '--region', 'global'], host).vendors, 'pinned');
  assert.equal(parsePackageArgs([], host).vendors, null);
  assert.equal(parsePackageArgs(['--version', 'patch', '--region', 'cn', '--vendors', 'pinned'], host).vendors, 'pinned');
  assert.equal(parsePackageArgs(['--vendors', 'latest'], host).vendors, 'latest');
  assert.equal(
    parsePackageArgs(['--version', '1.2.3', '--region', 'global', '--vendors', 'out/build-info.json'], host).vendors,
    'out/build-info.json',
  );
  assert.throws(() => parsePackageArgs(['--vendors'], host), /--vendors 需要一个值/);

  const base = { version: '1.2.3', versionless: false, region: 'global', platform: 'linux', arch: 'x64', files: [], signing: {} };
  const vendors = { mode: 'latest', changes: [], gate: [], components: { claude: { version: '2.1.321' } } };
  assert.deepEqual(buildBuildInfo({ ...base, vendors }).vendors, vendors);
  assert.equal(buildBuildInfo(base).vendors, null);
});

test('--stage build 只用于 macOS 有版本打包,签名机按 pending build-info 改写', () => {
  const mac = { platform: 'darwin', arch: 'arm64' };
  const versioned = ['--version', '1.2.3', '--region', 'global'];
  assert.equal(parsePackageArgs([...versioned, '--stage', 'build'], mac).stage, 'build');
  assert.equal(parsePackageArgs(versioned, mac).stage, null);
  assert.throws(() => parsePackageArgs([...versioned, '--stage', 'sign'], mac), /只支持 build/);
  assert.throws(() => parsePackageArgs(['--stage', 'build'], mac), /有版本打包/);
  assert.throws(() => parsePackageArgs([...versioned, '--stage', 'build', '--no-sign'], mac), /--no-sign/);
  assert.throws(() => parsePackageArgs([...versioned, '--stage', 'build'], { platform: 'win32', arch: 'x64' }), /CINDY_WIN_SIGN_CMD/);

  const unsigned = { role: 'unsigned-app', name: 'cindy-meka-1.2.3-arm64-unsigned.zip', sha256: 'a'.repeat(64), size: 1 };
  const vendors = { mode: 'latest', components: { claude: { version: '2.1.321' } } };
  const pending = buildBuildInfo({ version: '1.2.3', versionless: false, region: 'global', platform: 'darwin', arch: 'arm64', files: [unsigned], signing: { mode: 'pending', webAuthnAppleTeamId: 'ABCDE12345' }, vendors });
  const files = [{ role: 'installer', name: 'cindy-meka-1.2.3-arm64.dmg', sha256: 'b'.repeat(64), size: 2 }];
  const signed = signedBuildInfo(pending, { files, teamId: 'ABCDE12345' });
  assert.deepEqual(signed.files, files);
  assert.equal(signed.signing.mode, 'developer-id+notarized');
  assert.deepEqual(signed.signing.signedFrom, unsigned);
  assert.deepEqual(signed.vendors, vendors);
  assert.equal(signed.version, '1.2.3');
  const injected = signedBuildInfo({ ...pending, scripts: { 'release:sign': 'id' } }, { files, teamId: 'ABCDE12345' });
  assert.equal('scripts' in injected, false);
  assert.deepEqual(Object.keys(injected).sort(), Object.keys(signed).sort());
  assert.throws(() => signedBuildInfo(pending, { files, teamId: 'ZZZZZ99999' }), /Team ID/);
  assert.throws(() => signedBuildInfo(signed, { files, teamId: 'ABCDE12345' }), /pending/);
  for (const bad of [
    { arch: 'arm64$(touch /tmp/pwned)' },
    { version: '1.2.3"; id; "' },
    { region: '../global' },
    { files: [{ ...unsigned, name: '../../' + unsigned.name }] },
    { signing: { mode: 'pending', webAuthnAppleTeamId: 'X$(id)' } },
  ]) {
    assert.throws(() => signedBuildInfo({ ...pending, ...bad }, { files, teamId: 'ABCDE12345' }), /非法|只记录一个未签名包/, JSON.stringify(bad));
  }
  const noTeam = { ...pending, signing: { mode: 'pending', webAuthnAppleTeamId: null } };
  assert.equal(signedBuildInfo(noTeam, { files, teamId: 'ZZZZZ99999' }).signing.mode, 'developer-id+notarized');
});

test('parsePackageArgs: linux 显式 --arch 指向宿主架构时放行', () => {
  for (const arch of ['x64', 'arm64']) {
    const out = parsePackageArgs(['--platform', 'linux', '--arch', arch], {
      platform: 'linux',
      arch,
    });
    assert.equal(out.platform, 'linux');
    assert.deepEqual(out.archs, [arch]);
  }
});

test('parsePackageArgs: linux 拒绝跨架构打包(两个方向)', () => {
  assert.throws(
    () => parsePackageArgs(['--platform', 'linux', '--arch', 'arm64'], {
      platform: 'linux',
      arch: 'x64',
    }),
    /linux 不支持交叉打包\(当前 x64,目标 arm64\)/,
  );
  assert.throws(
    () => parsePackageArgs(['--platform', 'linux', '--arch', 'x64'], {
      platform: 'linux',
      arch: 'arm64',
    }),
    /linux 不支持交叉打包\(当前 arm64,目标 x64\)/,
  );
});

test('parsePackageArgs: darwin 仍允许显式跨架构', () => {
  assert.deepEqual(
    parsePackageArgs(['--platform', 'darwin', '--arch', 'x64'], {
      platform: 'darwin',
      arch: 'arm64',
    }).archs,
    ['x64'],
  );
});

test('hostCanExecArch: macOS 只启动与物理宿主匹配的架构', () => {
  assert.equal(hostCanExecArch('x64', false), true);
  assert.equal(hostCanExecArch('arm64', false), false);
  assert.equal(hostCanExecArch('arm64', true), true);
  assert.equal(hostCanExecArch('x64', true), false);
  assert.throws(
    () => hostCanExecArch('ia32', false),
    /darwin 不支持 arch: ia32/,
  );
});

test('parsePackageArgs: linux 缺省取宿主 arch，不连打双架构', () => {
  assert.deepEqual(
    parsePackageArgs([], { platform: 'linux', arch: 'arm64' }).archs,
    ['arm64'],
  );
  assert.deepEqual(
    parsePackageArgs([], { platform: 'linux', arch: 'x64' }).archs,
    ['x64'],
  );
  assert.deepEqual(
    parsePackageArgs([], { platform: 'darwin', arch: 'arm64' }).archs.sort(),
    ['arm64', 'x64'],
  );
});

test('parsePackageArgs: win32 显式 --arch 指向宿主架构时放行，跨架构被拒绝', () => {
  for (const arch of ['x64', 'arm64']) {
    const out = parsePackageArgs(['--platform', 'win32', '--arch', arch], {
      platform: 'win32',
      arch,
    });
    assert.equal(out.platform, 'win32');
    assert.deepEqual(out.archs, [arch]);
    assert.deepEqual(
      parsePackageArgs([], { platform: 'win32', arch }).archs,
      [arch],
    );
  }
  assert.throws(
    () => parsePackageArgs(['--platform', 'win32', '--arch', 'arm64'], {
      platform: 'win32',
      arch: 'x64',
    }),
    /win32 不支持交叉打包\(当前 x64,目标 arm64\)/,
  );
  assert.throws(
    () => parsePackageArgs(['--platform', 'win32', '--arch', 'x64'], {
      platform: 'win32',
      arch: 'arm64',
    }),
    /win32 不支持交叉打包\(当前 arm64,目标 x64\)/,
  );
});

test('parsePackageArgs: 拒绝 linux 与 win32 不支持的 arch', () => {
  assert.throws(
    () => parsePackageArgs(['--platform', 'linux', '--arch', 'ia32']),
    /不支持 arch: ia32/,
  );
  assert.throws(
    () => parsePackageArgs([], { platform: 'linux', arch: 'armv7l' }),
    /不支持 arch: armv7l/,
  );
  assert.throws(
    () => parsePackageArgs(['--platform', 'win32', '--arch', 'ia32'], { platform: 'win32', arch: 'ia32' }),
    /不支持 arch: ia32/,
  );
  assert.throws(
    () => parsePackageArgs([], { platform: 'win32', arch: 'ia32' }),
    /不支持 arch: ia32/,
  );
});

test('resolveWindowsSystemTar 优先解析 System32 tar.exe，缺失时返回 null', () => {
  assert.equal(
    resolveWindowsSystemTar({ SystemRoot: 'D:\\WINNT' }, (p) => p === 'D:\\WINNT\\System32\\tar.exe'),
    'D:\\WINNT\\System32\\tar.exe',
  );
  assert.equal(
    resolveWindowsSystemTar({ systemroot: 'E:\\Win' }, (p) => p === 'E:\\Win\\System32\\tar.exe'),
    'E:\\Win\\System32\\tar.exe',
  );
  assert.equal(
    resolveWindowsSystemTar({}, (p) => p === 'C:\\Windows\\System32\\tar.exe'),
    'C:\\Windows\\System32\\tar.exe',
  );
  assert.equal(
    resolveWindowsSystemTar({ SystemRoot: 'C:\\Windows' }, () => false),
    null,
  );
});

test('createWindowsHotfixZip 优先使用原生 System32 tar.exe，失败或缺失时清理并回退 PowerShell', () => {
  const calls = [];
  const removed = [];
  const warnings = [];

  const tarResult = createWindowsHotfixZip({
    packagedDir: "C:\\Cindy's Out\\Cindy-win32-arm64",
    hotfixZipPath: "C:\\Cindy's Out\\cindy-1.0.0-hotfix.zip",
    env: { SystemRoot: 'C:\\Windows' },
    existsSync: (p) => p === 'C:\\Windows\\System32\\tar.exe',
    readdirSync: () => ['resources', 'Cindy.exe', '-extra.txt'],
    rmSync: (p) => removed.push(p),
    execFileSyncImpl: (cmd, args, opts) => calls.push({ cmd, args, opts }),
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(tarResult, { method: 'tar', executable: 'C:\\Windows\\System32\\tar.exe' });
  assert.equal(warnings.length, 0);
  assert.deepEqual(removed, ["C:\\Cindy's Out\\cindy-1.0.0-hotfix.zip"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'C:\\Windows\\System32\\tar.exe');
  assert.deepEqual(calls[0].args, [
    '-a',
    '-cf',
    "C:\\Cindy's Out\\cindy-1.0.0-hotfix.zip",
    '--options',
    'zip:hdrcharset=UTF-8',
    '-C',
    "C:\\Cindy's Out\\Cindy-win32-arm64",
    '--',
    '-extra.txt',
    'Cindy.exe',
    'resources',
  ]);

  calls.length = 0;
  removed.length = 0;
  warnings.length = 0;
  let verifyAttempts = 0;
  const fallbackOnBadUtf8 = createWindowsHotfixZip({
    packagedDir: "C:\\Cindy's Out\\Cindy-win32-arm64",
    hotfixZipPath: "C:\\Cindy's Out\\cindy-1.0.0-hotfix.zip",
    env: { SystemRoot: 'C:\\Windows' },
    existsSync: () => true,
    readdirSync: () => ['Cindy.exe'],
    rmSync: (p) => removed.push(p),
    execFileSyncImpl: (cmd, args) => calls.push({ cmd, args }),
    verifyZip: () => {
      verifyAttempts += 1;
      if (verifyAttempts === 1) throw new Error('missing UTF-8 flag');
    },
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(fallbackOnBadUtf8, { method: 'powershell', executable: 'powershell' });
  assert.equal(verifyAttempts, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].cmd, 'powershell');

  calls.length = 0;
  removed.length = 0;
  warnings.length = 0;
  const fallbackOnError = createWindowsHotfixZip({
    packagedDir: "C:\\Cindy's Out\\Cindy-win32-arm64",
    hotfixZipPath: "C:\\Cindy's Out\\cindy-1.0.0-hotfix.zip",
    env: { SystemRoot: 'C:\\Windows' },
    existsSync: () => true,
    readdirSync: () => ['Cindy.exe'],
    rmSync: (p) => removed.push(p),
    execFileSyncImpl: (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd.endsWith('tar.exe')) throw new Error('tar exit 1');
    },
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(fallbackOnError, { method: 'powershell', executable: 'powershell' });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /falling back to PowerShell Compress-Archive/);
  assert.equal(removed.length, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].cmd, 'powershell');
  assert.match(calls[1].args[2], /C:\\Cindy''s Out\\Cindy-win32-arm64\\\*/);
  assert.match(calls[1].args[2], /C:\\Cindy''s Out\\cindy-1\.0\.0-hotfix\.zip/);

  calls.length = 0;
  const fallbackWhenAbsent = createWindowsHotfixZip({
    packagedDir: 'C:\\out\\Cindy-win32-arm64',
    hotfixZipPath: 'C:\\out\\hotfix.zip',
    env: { SystemRoot: 'C:\\Windows' },
    existsSync: () => false,
    readdirSync: () => ['Cindy.exe'],
    rmSync: () => {},
    execFileSyncImpl: (cmd, args) => calls.push({ cmd, args }),
    warn: () => {},
  });
  assert.deepEqual(fallbackWhenAbsent, { method: 'powershell', executable: 'powershell' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'powershell');

  assert.throws(
    () =>
      createWindowsHotfixZip({
        packagedDir: 'C:\\out\\empty',
        hotfixZipPath: 'C:\\out\\hotfix.zip',
        readdirSync: () => [],
      }),
    /packaged directory is empty/,
  );

  removed.length = 0;
  assert.throws(
    () =>
      createWindowsHotfixZip({
        packagedDir: 'C:\\out\\Cindy-win32-arm64',
        hotfixZipPath: 'C:\\out\\bad-powershell.zip',
        env: { SystemRoot: 'C:\\Windows' },
        existsSync: () => false,
        readdirSync: () => ['Cindy.exe'],
        rmSync: (p) => removed.push(p),
        execFileSyncImpl: () => {},
        verifyZip: () => {
          throw new Error('powershell zip failed utf8 check');
        },
        warn: () => {},
      }),
    /powershell zip failed utf8 check/,
  );
  assert.deepEqual(removed, ['C:\\out\\bad-powershell.zip', 'C:\\out\\bad-powershell.zip']);
});

test('assertZipEntriesUseUtf8 拒绝缺少 UTF-8 标志位（bit 11）的非 ASCII ZIP 条目', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-zip-utf8-check-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const badZipPath = path.join(temp, 'legacy-gbk.zip');
  const gbkEntryName = Buffer.from([0xcd, 0xa8, 0xd3, 0xc3, 0x2f]);
  const localHeader = Buffer.alloc(30 + gbkEntryName.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(gbkEntryName.length, 26);
  gbkEntryName.copy(localHeader, 30);

  const cdHeader = Buffer.alloc(46 + gbkEntryName.length);
  cdHeader.writeUInt32LE(0x02014b50, 0);
  cdHeader.writeUInt16LE(20, 4);
  cdHeader.writeUInt16LE(20, 6);
  cdHeader.writeUInt16LE(0, 8);
  cdHeader.writeUInt16LE(gbkEntryName.length, 28);
  cdHeader.writeUInt32LE(0, 42);
  gbkEntryName.copy(cdHeader, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdHeader.length, 12);
  eocd.writeUInt32LE(localHeader.length, 16);

  fs.writeFileSync(badZipPath, Buffer.concat([localHeader, cdHeader, eocd]));
  assert.throws(
    () => assertZipEntriesUseUtf8(badZipPath),
    /non-ASCII entry without UTF-8 flag \(bit 11\): hex=cda8d3c32f/,
  );
});

test('assertZipEntriesUseUtf8 拒绝截断中央目录、空中央目录、LFH 缺少 bit-11 与名称不一致，并支持 ZIP64 extra offset', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-zip-utf8-hardening-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const utf8Name = Buffer.from('通用/SKILL.md', 'utf8');

  const buildZip = ({
    lfhFlags = 0x0800,
    cdFlags = 0x0800,
    lfhName = utf8Name,
    cdName = utf8Name,
    cdExtra = Buffer.alloc(0),
    cdCommentLen = 0,
    cdOffsetOverride = null,
    cdSizeOverride = null,
    totalEntriesOverride = 1,
    cdLocalHeaderOffset32 = 0,
  } = {}) => {
    const localHeader = Buffer.alloc(30 + lfhName.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(lfhFlags, 6);
    localHeader.writeUInt16LE(lfhName.length, 26);
    lfhName.copy(localHeader, 30);

    const cdHeader = Buffer.alloc(46 + cdName.length + cdExtra.length);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(cdFlags, 8);
    cdHeader.writeUInt16LE(cdName.length, 28);
    cdHeader.writeUInt16LE(cdExtra.length, 30);
    cdHeader.writeUInt16LE(cdCommentLen, 32);
    cdHeader.writeUInt32LE(cdLocalHeaderOffset32, 42);
    cdName.copy(cdHeader, 46);
    cdExtra.copy(cdHeader, 46 + cdName.length);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(totalEntriesOverride, 8);
    eocd.writeUInt16LE(totalEntriesOverride, 10);
    eocd.writeUInt32LE(cdSizeOverride ?? cdHeader.length, 12);
    eocd.writeUInt32LE(cdOffsetOverride ?? localHeader.length, 16);

    return Buffer.concat([localHeader, cdHeader, eocd]);
  };

  const validZipPath = path.join(temp, 'valid.zip');
  fs.writeFileSync(validZipPath, buildZip());
  assert.doesNotThrow(() => assertZipEntriesUseUtf8(validZipPath));

  const zip64Extra = Buffer.alloc(12);
  zip64Extra.writeUInt16LE(0x0001, 0);
  zip64Extra.writeUInt16LE(8, 2);
  zip64Extra.writeBigUInt64LE(0n, 4);
  const zip64ExtraPath = path.join(temp, 'zip64-extra.zip');
  fs.writeFileSync(zip64ExtraPath, buildZip({ cdExtra: zip64Extra, cdLocalHeaderOffset32: 0xffffffff }));
  assert.doesNotThrow(() => assertZipEntriesUseUtf8(zip64ExtraPath));

  const emptyCdPath = path.join(temp, 'empty-cd.zip');
  const emptyEocd = Buffer.alloc(22);
  emptyEocd.writeUInt32LE(0x06054b50, 0);
  emptyEocd.writeUInt16LE(0, 8);
  emptyEocd.writeUInt16LE(0, 10);
  emptyEocd.writeUInt32LE(0, 12);
  emptyEocd.writeUInt32LE(0, 16);
  fs.writeFileSync(emptyCdPath, emptyEocd);
  assert.throws(() => assertZipEntriesUseUtf8(emptyCdPath), /Invalid ZIP central directory bounds/);

  const oobCdPath = path.join(temp, 'oob-cd.zip');
  fs.writeFileSync(oobCdPath, buildZip({ cdOffsetOverride: 999999 }));
  assert.throws(() => assertZipEntriesUseUtf8(oobCdPath), /Invalid ZIP central directory bounds/);

  const truncatedEntryPath = path.join(temp, 'truncated-entry.zip');
  fs.writeFileSync(truncatedEntryPath, buildZip({ cdCommentLen: 16 }));
  assert.throws(() => assertZipEntriesUseUtf8(truncatedEntryPath), /Truncated ZIP central directory entry/);

  const countMismatchPath = path.join(temp, 'count-mismatch.zip');
  fs.writeFileSync(countMismatchPath, buildZip({ totalEntriesOverride: 2 }));
  assert.throws(() => assertZipEntriesUseUtf8(countMismatchPath), /Invalid ZIP central directory entry count/);

  const lfhMissingFlagPath = path.join(temp, 'lfh-no-bit11.zip');
  fs.writeFileSync(lfhMissingFlagPath, buildZip({ lfhFlags: 0, cdFlags: 0x0800 }));
  assert.throws(
    () => assertZipEntriesUseUtf8(lfhMissingFlagPath),
    /local file header contains non-ASCII entry without UTF-8 flag \(bit 11\)/,
  );

  const lfhMismatchPath = path.join(temp, 'lfh-name-mismatch.zip');
  fs.writeFileSync(lfhMismatchPath, buildZip({ lfhName: Buffer.from('其他/SKILL.md', 'utf8') }));
  assert.throws(() => assertZipEntriesUseUtf8(lfhMismatchPath), /local file header name mismatch/);
});

test('createWindowsHotfixZip 在 Windows 上用系统 tar.exe 生成无 ./ 前缀且非 ASCII 路径为 UTF-8 的标准 ZIP', { skip: process.platform !== 'win32' }, (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-hotfix-zip-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const packagedDir = path.join(temp, 'Cindy-win32-arm64');
  const hotfixZipPath = path.join(temp, 'cindy-1.0.0-hotfix.zip');
  fs.mkdirSync(path.join(packagedDir, 'resources', 'meka', 'skills', '通用', 'platform', 'meka-submit-flow'), { recursive: true });
  fs.writeFileSync(path.join(packagedDir, 'Cindy.exe'), 'exe-bytes');
  fs.writeFileSync(path.join(packagedDir, '-dash.txt'), 'dash-bytes');
  fs.writeFileSync(path.join(packagedDir, 'resources', 'app.json'), '{"ok":true}');
  fs.writeFileSync(
    path.join(packagedDir, 'resources', 'meka', 'skills', '通用', 'platform', 'meka-submit-flow', 'SKILL.md'),
    'name: meka-submit-flow\n',
  );

  const result = createWindowsHotfixZip({ packagedDir, hotfixZipPath });
  assert.equal(result.method, 'tar');
  assert.ok(fs.existsSync(hotfixZipPath));
  assert.doesNotThrow(() => assertZipEntriesUseUtf8(hotfixZipPath));

  const buf = fs.readFileSync(hotfixZipPath);
  const cdNames = [];
  let offset = 0;
  while ((offset = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), offset)) !== -1) {
    const flags = buf.readUInt16LE(offset + 8);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const nameBytes = buf.subarray(offset + 46, offset + 46 + nameLen);
    const decoded = nameBytes.toString('utf8').replace(/\\/g, '/');
    if (decoded.includes('通用')) {
      assert.notEqual(flags & 0x0800, 0, `expected UTF-8 flag for ${decoded}`);
    }
    if (!decoded.endsWith('/')) cdNames.push(decoded);
    offset += 46 + nameLen + extraLen + commentLen;
  }
  cdNames.sort();
  assert.deepEqual(cdNames, [
    '-dash.txt',
    'Cindy.exe',
    'resources/app.json',
    'resources/meka/skills/通用/platform/meka-submit-flow/SKILL.md',
  ]);
});

test('forgeCommandForPlatform: darwin 走 package 跳过废弃 MakerZIP，其余平台走 make', () => {
  assert.equal(forgeCommandForPlatform('darwin'), 'package');
  assert.equal(forgeCommandForPlatform('win32'), 'make');
  assert.equal(forgeCommandForPlatform('linux'), 'make');
});

test('debianArch: deb 架构名与 maker-deb 一致', () => {
  assert.equal(debianArch('x64'), 'amd64');
  assert.equal(debianArch('arm64'), 'arm64');
  assert.equal(debianArch('ia32'), 'i386');
  assert.equal(debianArch('armv7l'), 'armhf');
  assert.equal(debianArch('arm'), 'armel');
});

test('build-info 记录安装包内手册,打包拒绝未提交的手册', () => {
  const bytes = new TextEncoder().encode('# manual\n');
  const manual = pageManualBuildInfo(bytes);
  assert.deepEqual(manual, {
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
  });
  assert.equal(pageManualBuildInfo(null), null);
  const base = { version: '1.2.3', region: 'global', platform: 'darwin', arch: 'arm64', files: [], signing: {} };
  assert.deepEqual(buildBuildInfo({ ...base, versionless: false, mcpAppsManual: manual }).mcpAppsManual, manual);
  assert.equal(buildBuildInfo({ ...base, versionless: false, mcpAppsManual: null }).mcpAppsManual, null);
  assert.equal(buildBuildInfo({ ...base, versionless: true, mcpAppsManual: manual }).mcpAppsManual, null);

  const manualPath = 'apps/desktop/resources/system-skills/x/PAGE-GENERATION.md';
  assert.doesNotThrow(() => assertPageManualCommitted({ porcelain: '', versionless: false, manualPath }));
  assert.throws(() => assertPageManualCommitted({ porcelain: ' M x/PAGE-GENERATION.md\n', versionless: false, manualPath }), /未提交改动/);
  assert.doesNotThrow(() => assertPageManualCommitted({ porcelain: ' M x/PAGE-GENERATION.md\n', versionless: true, manualPath }));
});

test('createWindowsHotfixZipAsync 优先原生 tar.exe，失败或缺失时异步回退 PowerShell', async (t) => {
  const calls = [];
  const warnings = [];
  const tarResult = await createWindowsHotfixZipAsync({
    packagedDir: 'C:\\out\\Cindy-win32-x64',
    hotfixZipPath: 'C:\\out\\hotfix.zip',
    env: { SystemRoot: 'C:\\Windows' },
    existsSync: (p) => p === 'C:\\Windows\\System32\\tar.exe',
    readdirSync: () => ['resources', 'Cindy.exe'],
    rmSync: () => {},
    execFileAsyncImpl: async (cmd, args) => {
      calls.push({ cmd, args });
    },
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(tarResult, { method: 'tar', executable: 'C:\\Windows\\System32\\tar.exe' });
  assert.equal(warnings.length, 0);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, [
    '-a',
    '-cf',
    'C:\\out\\hotfix.zip',
    '--options',
    'zip:hdrcharset=UTF-8',
    '-C',
    'C:\\out\\Cindy-win32-x64',
    '--',
    'Cindy.exe',
    'resources',
  ]);

  calls.length = 0;
  const fallbackResult = await createWindowsHotfixZipAsync({
    packagedDir: 'C:\\out\\Cindy-win32-x64',
    hotfixZipPath: 'C:\\out\\hotfix.zip',
    env: { SystemRoot: 'C:\\Windows' },
    existsSync: () => true,
    readdirSync: () => ['Cindy.exe'],
    rmSync: () => {},
    execFileAsyncImpl: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd.endsWith('tar.exe')) throw new Error('tar async failed');
    },
    warn: (msg) => warnings.push(msg),
  });
  assert.deepEqual(fallbackResult, { method: 'powershell', executable: 'powershell' });
  assert.equal(warnings.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].cmd, 'powershell');

  await assert.rejects(
    () =>
      createWindowsHotfixZipAsync({
        packagedDir: 'C:\\out\\empty',
        hotfixZipPath: 'C:\\out\\hotfix.zip',
        readdirSync: () => [],
      }),
    /packaged directory is empty/,
  );

  if (process.platform === 'win32') {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-hotfix-zip-async-'));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const packagedDir = path.join(temp, 'Cindy-win32-x64');
    const hotfixZipPath = path.join(temp, 'cindy-1.0.0.zip');
    fs.mkdirSync(path.join(packagedDir, 'resources', '通用'), { recursive: true });
    fs.writeFileSync(path.join(packagedDir, 'Cindy.exe'), 'exe-bytes');
    fs.writeFileSync(path.join(packagedDir, 'resources', '通用', 'info.txt'), 'ok\n');
    const realResult = await createWindowsHotfixZipAsync({ packagedDir, hotfixZipPath });
    assert.equal(realResult.method, 'tar');
    assert.ok(fs.existsSync(hotfixZipPath));
    assert.doesNotThrow(() => assertZipEntriesUseUtf8(hotfixZipPath));
  }
});

test('createMacDMGAsync 使用唯一临时配置文件，signAndPackMacApp 并发执行 DMG 与 ditto', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-mac-pack-async-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const bgPath = path.join(temp, 'background.pdf');
  fs.writeFileSync(bgPath, '%PDF-1.4\n');
  const packagedDir = path.join(temp, 'CindyMeka-darwin-arm64');
  const appPath = path.join(packagedDir, 'CindyMeka.app');
  const artifactDir = path.join(temp, 'artifacts');
  fs.mkdirSync(appPath, { recursive: true });
  fs.mkdirSync(artifactDir, { recursive: true });

  const settingsPaths = [];
  const runDmg = async (name) => {
    const dmgPath = path.join(artifactDir, name);
    await createMacDMGAsync(
      appPath,
      dmgPath,
      'CindyMeka Installer',
      { signIdentity: 'Test Cert', timestamp: false },
      {
        ensureDmgbuildImpl: () => '/fake/dmgbuild',
        backgroundPath: bgPath,
        tmpDir: temp,
        logger: { log: () => {} },
        execAsyncImpl: async (cmd) => {
          const match = /-s "([^"]+)"/.exec(cmd);
          if (match) {
            settingsPaths.push(match[1]);
            assert.ok(fs.existsSync(match[1]));
          } else {
            assert.doesNotMatch(cmd, /--timestamp/);
          }
        },
      },
    );
  };
  await Promise.all([runDmg('a.dmg'), runDmg('b.dmg')]);
  assert.equal(settingsPaths.length, 2);
  assert.notEqual(settingsPaths[0], settingsPaths[1]);
  assert.equal(fs.existsSync(settingsPaths[0]), false);
  assert.equal(fs.existsSync(settingsPaths[1]), false);

  let active = 0;
  let maxActive = 0;
  let releaseBoth;
  const bothStarted = new Promise((resolve) => {
    releaseBoth = resolve;
  });
  let startedCount = 0;
  const dmgAndDitto = await signAndPackMacApp({
    packagedDir,
    appName: 'CindyMeka',
    arch: 'arm64',
    artifactDir,
    baseName: 'cindy-meka-1.0.0',
    identity: { signIdentity: 'Dev ID', teamId: 'TEAM123', appleId: 'a@b.com', applePassword: 'pw' },
    readMacBundleIdentifierImpl: () => 'com.xd.cindy.meka',
    signMacAppWithIdentityImpl: () => {},
    notarizeMacAppImpl: () => {},
    verifyMacAppArchImpl: () => {},
    ensureDmgbuildImpl: () => '/fake/dmgbuild',
    backgroundPath: bgPath,
    releaseDir: path.join(temp, 'release'),
    execAsyncImpl: async (cmd) => {
      if (cmd.includes('/fake/dmgbuild') || cmd.includes('/usr/bin/ditto')) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        startedCount += 1;
        if (startedCount === 2) releaseBoth();
        await bothStarted;
        active -= 1;
      }
    },
    fileEntryAsyncImpl: async (role, filePath) => ({
      role,
      name: path.basename(filePath),
      sha256: 'a'.repeat(64),
      size: 123,
    }),
  });
  assert.equal(maxActive, 2);
  assert.deepEqual(
    dmgAndDitto.map((entry) => [entry.role, entry.name]),
    [
      ['installer', 'cindy-meka-1.0.0-arm64.dmg'],
      ['hotfix', 'cindy-meka-1.0.0-arm64.zip'],
    ],
  );
});
