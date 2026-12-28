#!/usr/bin/env node

import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopDaemonTarget } from '../../remote-daemon/scripts/desktop-target.mjs';
import { ensureBinary } from '../../../scripts/ensure-agent-binaries.mjs';
import { openPinPullRequest, updateVendors, verifyPinnedVendors } from '../../../scripts/vendor-update.mjs';
import { installPinnedPlatform as installPinnedRipgrep } from '../../../tools/ripgrep/update.mjs';
import { desktopClientBuildEnv } from '../../../scripts/shared/client-endpoint-build-env.mjs';
import { assertNativeRuntimeUnpacked } from './ci/native-unpack-verify.mjs';
import {
  DESKTOP_ROOT,
  RELEASE_DIR,
  PACKAGED_APP_NAME,
  packagedAppId,
  packagedAppName,
  loadDotenv,
  exec,
  execAsync,
  writePackageVersion,
  runDbValidate,
  verifyPackagedDrizzle,
  verifyPackagedSkillVersionRecords,
  runSmokeTest,
  fetchExistingManifestIfAvailable,
  findInstallerArtifact,
  ensureLinuxRuntimeAssets,
  logLinuxPackagingRequirements,
  writeMacEntitlements,
  adhocSignMacApp,
  resolveAppleIdentity,
  fileEntry,
  fileEntryAsync,
  verifyMacAppArch,
  signAndPackMacApp,
  signMacAppWithIdentity,
  createMacDMGAsync,
} from './ci/lib.mjs';
import {
  VERSIONLESS_VERSION,
  parsePackageArgs,
  resolvePackageVersion,
  resetArtifactDir,
  fillArtifactDir,
  assertCiArtifactEnvironment,
  artifactBaseName,
  buildBuildInfo,
  packagedDesktopLayout,
  debianArch,
  forgeCommandForPlatform,
  pageManualBuildInfo,
  assertPageManualCommitted,
  buildWindowsAuthenticodeAuditCommand,
  createWindowsHotfixZipAsync,
} from './ci/package-lib.mjs';
import { PLUGIN_PAGE_MANUAL_SKILL_PATH } from '../src/shared/pluginPageManual.mjs';
import {
  applyMacSigningConfigToEnv,
  applyReleaseCdnBaseUrlToEnv,
  validateMekaReleaseCdnBaseUrl,
} from './ci/release-regions.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function collectBuildMeta() {
  const journal = JSON.parse(
    fs.readFileSync(path.join(DESKTOP_ROOT, 'drizzle', 'meta', '_journal.json'), 'utf8'),
  );
  const entries = Array.isArray(journal.entries) ? journal.entries : [];
  const schemaVersionMax = entries.reduce(
    (max, e) => (typeof e.idx === 'number' && e.idx > max ? e.idx : max),
    -1,
  );
  const migrationFiles = fs
    .readdirSync(path.join(DESKTOP_ROOT, 'drizzle'))
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort();

  let commitSha = '';
  try {
    commitSha = execSync('git rev-parse HEAD', { encoding: 'utf8', cwd: DESKTOP_ROOT }).trim();
  } catch { }

  let electronVersion = '';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, 'package.json'), 'utf8'));
    electronVersion = pkg.devDependencies?.electron ?? '';
  } catch { }

  return { schemaVersionMax, migrationFiles, commitSha, electronVersion };
}

function verifyPackagedSourceMetadata({ appName, platform, arch, expectedCommit }) {
  const packagedDir = path.join(DESKTOP_ROOT, 'out', `${appName}-${platform}-${arch}`);
  const metadataPath = path.join(packagedDir, ...packagedDesktopLayout(platform, appName).resources.split('/'), 'cindy-source.json');
  if (!fs.existsSync(metadataPath)) {
    const stagedPath = path.join(DESKTOP_ROOT, 'resources', 'cindy-source.json');
    fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
    if (fs.existsSync(stagedPath)) {
      fs.copyFileSync(stagedPath, metadataPath);
    } else if (typeof expectedCommit === 'string' && expectedCommit.length > 0) {
      fs.writeFileSync(
        metadataPath,
        `${JSON.stringify({ sourceCommit: expectedCommit, builtAt: new Date().toISOString() }, null, 2)}\n`,
        'utf8',
      );
    } else {
      throw new Error(`packaged Cindy source metadata missing at ${metadataPath}`);
    }
    console.warn(`[package] repaired missing packaged source metadata at ${metadataPath}`);
  }
  let metadata;
  try {
    metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  } catch (err) {
    throw new Error(`packaged Cindy source metadata is invalid JSON: ${err.message}`);
  }
  if (
    !metadata ||
    typeof metadata.sourceCommit !== 'string' ||
    !metadata.sourceCommit ||
    typeof metadata.builtAt !== 'string' ||
    !metadata.builtAt ||
    Number.isNaN(Date.parse(metadata.builtAt))
  ) {
    throw new Error(`packaged Cindy source metadata has invalid sourceCommit/builtAt: ${metadataPath}`);
  }
  if (expectedCommit && metadata.sourceCommit !== expectedCommit) {
    throw new Error(
      `packaged Cindy source metadata commit mismatch: expected ${expectedCommit}, got ${metadata.sourceCommit}`,
    );
  }
  console.log(`    verified packaged source metadata: ${metadata.sourceCommit}`);
}

const align4 = (n) => n + ((4 - (n % 4)) % 4);

export function isVersionlessSentinelVersion(version) {
  return version === VERSIONLESS_VERSION || version.startsWith(`${VERSIONLESS_VERSION}-`);
}

export function parseAsarHeader(sizeBuf, headerBuf) {
  if (sizeBuf.length < 8) {
    throw new Error(`asar 头部长度前缀不完整(读到 ${sizeBuf.length} 字节,需要 8)`);
  }
  const headerLength = sizeBuf.readUInt32LE(4);
  if (headerLength < 8 || headerBuf.length !== headerLength) {
    throw new Error(
      `asar 头部长度不一致:前缀声明 ${headerLength},实际读到 ${headerBuf.length}`,
    );
  }
  const payloadSize = headerBuf.readUInt32LE(0);
  const jsonLength = headerBuf.readUInt32LE(4);
  if (payloadSize !== headerLength - 4 || payloadSize !== 4 + align4(jsonLength)) {
    throw new Error(
      `asar 头部 pickle 自校验失败(payload=${payloadSize} 段长=${headerLength} JSON=${jsonLength});`
      + '归档格式与读取器预期不符,请人工确认产物版本',
    );
  }
  let header;
  try {
    header = JSON.parse(headerBuf.subarray(8, 8 + jsonLength).toString('utf8'));
  } catch (err) {
    throw new Error(`asar 头部 JSON 解析失败: ${err.message}`);
  }
  return { header, dataOffset: 8 + headerLength };
}

export function resolveAsarEntry(header, entryPath) {
  let node = header;
  for (const part of String(entryPath).split('/').filter(Boolean)) {
    const next = node?.files?.[part];
    if (!next) return null;
    node = next;
  }
  return node && typeof node.files === 'object' ? null : node;
}

export function readAsarEntry(read, entryPath) {
  const sizeBuf = read(0, 8);
  if (sizeBuf.length < 8) {
    throw new Error(`asar 头部长度前缀不完整(读到 ${sizeBuf.length} 字节,需要 8)`);
  }
  const headerBuf = read(8, sizeBuf.readUInt32LE(4));
  const { header, dataOffset } = parseAsarHeader(sizeBuf, headerBuf);
  const entry = resolveAsarEntry(header, entryPath);
  if (!entry) {
    throw new Error(`asar 内没有 ${entryPath} 这个条目`);
  }
  if (entry.unpacked) {
    throw new Error(`asar 条目 ${entryPath} 被 unpack 到归档外(app.asar.unpacked/),无法按归档读取`);
  }
  const size = Number(entry.size);
  const offset = Number(entry.offset);
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error(`asar 条目 ${entryPath} 的 size/offset 非法: size=${entry.size} offset=${entry.offset}`);
  }
  return read(dataOffset + offset, size);
}

export function readAsarEntryFromFile(asarPath, entryPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    return readAsarEntry((offset, length) => {
      const buf = Buffer.alloc(length);
      const got = fs.readSync(fd, buf, 0, length, offset);
      if (got !== length) {
        throw new Error(`asar 读取不完整(${asarPath}):offset=${offset} 需要 ${length} 字节,实读 ${got}`);
      }
      return buf;
    }, entryPath);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 产物级版本断言(纯判定):
 * - 版本化构建:产物内版本必须等于请求版本,且不得是 versionless 哨兵;
 * - versionless 构建:产物内版本必须是哨兵(0.0.0),这是预期而非异常。
 * 失败一律 throw,消息里给出「为什么严重、怎么查、怎么修」。
 * @param {{ packagedVersion: string, requestedVersion: string, versionless: boolean }} ctx
 */
export function assertPackagedAppVersion({ packagedVersion, requestedVersion, versionless }) {
  const actual = typeof packagedVersion === 'string' ? packagedVersion.trim() : '';
  if (!actual) {
    throw new Error(
      `打包产物内读不到版本号(asar 内 package.json 的 version 为空或非字符串:${JSON.stringify(packagedVersion)})`,
    );
  }
  const actualIsSentinel = isVersionlessSentinelVersion(actual);
  if (versionless) {
    if (!actualIsSentinel) {
      throw new Error(
        `本次是版本无关构建,产物内版本应为占位哨兵 ${VERSIONLESS_VERSION},实得 ${actual}。`
        + '版本无关包按设计不参与应用内热更,不该带着真实版本号流出去;'
        + '出现真实版本说明构建环境里残留了 APP_VERSION,或 package.json 被别的流程改写。'
        + '请清掉环境里的 APP_VERSION 重打,或显式传 --version x.y.z 打发布包。',
      );
    }
    return;
  }
  if (actualIsSentinel) {
    throw new Error(
      `打包产物内的版本是占位哨兵 ${actual},与请求版本 ${requestedVersion} 不符——`
      + '这个包会被 updateService 判定为版本无关(永久不参与应用内自动更新),'
      + '插件市场协议也会把它当未知版本无条件放行,绝不能发布。'
      + '注意 APP_VERSION 只由 package-desktop.mjs 注入(asar 内 package.json 的 version '
      + '来自 writePackageVersion 的临时改写);绕过本脚本直接 electron-forge make、'
      + '或仓外发布流水线自带打包逻辑时,会丢掉这层保护。'
      + `请改用 pnpm --filter desktop release:package -- --region <region> --version ${requestedVersion} 重新打包。`,
    );
  }
  if (actual !== requestedVersion) {
    throw new Error(
      `打包产物内版本与请求版本不一致:期望 ${requestedVersion},实得 ${actual}。`
      + 'CDN manifest 的 app.version 取自请求版本,而客户端启动后 app.getVersion() 看到的是'
      + '产物内版本,两者不一致会让热更版本比较错位(客户端永远认为自己是另一个版本)。'
      + '请确认打包机上没有残留的 APP_VERSION / 过期 package.json 改写后重新执行 package-desktop.mjs。',
    );
  }
}

function verifyPackagedAppVersion({ appName, platform, arch, version, versionless }) {
  const packagedDir = path.join(DESKTOP_ROOT, 'out', `${appName}-${platform}-${arch}`);
  const asarPath =
    platform === 'darwin'
      ? path.join(packagedDir, `${appName}.app`, 'Contents', 'Resources', 'app.asar')
      : path.join(packagedDir, 'resources', 'app.asar');
  if (!fs.existsSync(asarPath)) {
    throw new Error(`打包产物内找不到 app.asar(${asarPath}),无法核对产物版本`);
  }
  let packagedVersion;
  try {
    packagedVersion = JSON.parse(readAsarEntryFromFile(asarPath, 'package.json').toString('utf8')).version;
  } catch (err) {
    throw new Error(`读取打包产物版本失败(${asarPath} 内 package.json):${err.message}`);
  }
  assertPackagedAppVersion({ packagedVersion, requestedVersion: version, versionless });
  console.log(
    versionless
      ? `    verified packaged app version: ${packagedVersion}(版本无关,哨兵符合预期)`
      : `    verified packaged app version: ${packagedVersion}`,
  );
}

async function fetchCdnBaselineVersion(platformKey, region) {
  applyReleaseCdnBaseUrlToEnv(region);
  const manifest = await fetchExistingManifestIfAvailable(platformKey, region);
  if (!manifest) {
    throw new Error(`CDN 上没有 ${platformKey} 的 manifest,无法计算 bump 基线;请显式传 --version x.y.z`);
  }
  return manifest.app?.version ?? '';
}

function cleanOutDir() {
  const outDir = path.join(DESKTOP_ROOT, 'out');
  if (!fs.existsSync(outDir)) return;
  console.log('==> Cleaning previous build output...');
  try {
    fs.rmSync(outDir, { recursive: true, force: true });
  } catch (err) {
    console.error(`ERROR: Cannot remove ${outDir} — is ${PACKAGED_APP_NAME} still running or antivirus scanning it?`);
    console.error(err.message);
    process.exit(1);
  }
}

function runForgeMake({
  managedHost,
  platform,
  arch,
  region,
  version,
  versionless,
  ciArtifact,
  noSign,
  webAuthnAppleTeamId,
  deferMacSigning,
}) {
  console.log('==> Building remote bundles...');
  execSync('node scripts/build-remote-bundles.mjs', { cwd: DESKTOP_ROOT, stdio: 'inherit' });

  const forgeCommand = forgeCommandForPlatform(platform);
  console.log(`==> Running electron-forge ${forgeCommand} (${platform}-${arch}, region=${region})...`);
  const clientBuildEnv = desktopClientBuildEnv({ allowEnvOverride: false, authRegion: region });
  const mekaReleaseCdnBaseUrl = process.env.XDT_CDN_BASE_URL?.trim().replace(/\/+$/, '');
  if (region === 'cn' && !versionless && !mekaReleaseCdnBaseUrl) {
    throw new Error(
      'XDT_CDN_BASE_URL is required for a versioned Meka release; '
      + 'refusing to bake the Cindy endpoint bootstrap into an upgrade',
    );
  }
  if (mekaReleaseCdnBaseUrl) {
    const validatedCdnBaseUrl = validateMekaReleaseCdnBaseUrl(mekaReleaseCdnBaseUrl);
    clientBuildEnv.VITE_ENDPOINT_MANIFEST_BASE_URL = validatedCdnBaseUrl;
  }
  const daemonRoot = path.resolve(DESKTOP_ROOT, '../remote-daemon');
  let release = process.env.CINDY_REMOTE_DAEMON_RELEASE_DIR?.trim();
  if (!release) {
    const daemonVersion = versionless ? '0.0.1' : version;
    const bundleId = `${packagedAppId(region)}.remote-daemon`;
    const target = desktopDaemonTarget(daemonRoot, platform, arch, bundleId);
    execFileSync(process.execPath, ['scripts/package-release.mjs', '--version', daemonVersion,
      '--bundle-id', bundleId, ...target.args], {
      cwd: daemonRoot, stdio: 'inherit',
    });
    release = path.join(target.releaseBase, daemonVersion);
  }
  const forgeEnv = {
    ...process.env,
    NODE_ENV: 'production',
    CINDY_REMOTE_DAEMON_RELEASE_DIR: release,
    ...clientBuildEnv,
    CINDY_AUTH_REGION: region,
    APP_VERSION: version,
    CINDY_WEBAUTHN_APPLE_TEAM_ID: webAuthnAppleTeamId ?? '',
    CINDY_FORGE_DEFER_MAC_SIGNING: deferMacSigning ? '1' : '',
    CINDY_FORGE_CI_ARTIFACT: ciArtifact ? '1' : '',
  };
  for (const key of Object.keys(forgeEnv)) {
    if (['nodefaultcurrentdirectoryinexepath', 'cindy_forge_handover'].includes(key.toLowerCase())) delete forgeEnv[key];
  }
  if (managedHost) forgeEnv.CINDY_FORGE_HANDOVER = managedHost;
  if (noSign) {
    delete forgeEnv.CINDY_WIN_SIGN_CMD;
    delete forgeEnv.NPKG_TOKEN;
  }
  const transientCopyError = /EPERM|EBUSY|ENOTEMPTY|operation not permitted/i;
  for (let attempt = 1; ; attempt += 1) {
    try {
      execFileSync(process.execPath, [
        path.join(__dirname, 'forge-cli.mjs'), forgeCommand, '--platform', platform, '--arch', arch,
      ], {
        cwd: DESKTOP_ROOT,
        stdio: 'inherit',
        env: forgeEnv,
      });
      return;
    } catch (error) {
      const message = `${error?.message ?? ''} ${error?.stderr ?? ''} ${error?.stdout ?? ''}`;
      if (attempt >= 3 || !transientCopyError.test(message)) throw error;
      console.warn(`==> electron-forge ${forgeCommand} failed with a transient file lock (attempt ${attempt}/3); retrying...`);
    }
  }
}

function psq(value) {
  return String(value).replaceAll("'", "''");
}

function isPhysicalArm64Mac() {
  try {
    return execSync('sysctl -in hw.optional.arm64', { encoding: 'utf8' }).trim() === '1';
  } catch {
    return false;
  }
}

function verifyMacBinaryArch(appName, arch) {
  try {
    verifyMacAppArch(path.join(DESKTOP_ROOT, 'out', `${appName}-darwin-${arch}`, `${appName}.app`), arch);
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
}

function findSetupExe(makeBaseDir) {
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = walk(full);
        if (found) return found;
      } else if (entry.name.endsWith('.exe') && entry.name.toLowerCase().includes('setup')) {
        return full;
      }
    }
    return null;
  }
  return walk(makeBaseDir);
}

async function finishWindows({ artifactDir, baseName, appName, arch, versionless, allowUnsigned, noSign }) {
  const makeBaseDir = path.join(DESKTOP_ROOT, 'out', 'make');
  const packagedDir = path.join(DESKTOP_ROOT, 'out', `${appName}-win32-${arch}`);
  if (!fs.existsSync(packagedDir)) {
    console.error(`ERROR: ${packagedDir} not found`);
    process.exit(1);
  }
  const setupExe = findSetupExe(makeBaseDir);
  if (!setupExe) {
    console.error(`ERROR: No Setup.exe found under ${makeBaseDir}`);
    process.exit(1);
  }

  const hasWindowsSigning = noSign
    ? false
    : Boolean(process.env.CINDY_WIN_SIGN_CMD?.trim() || process.env.NPKG_TOKEN?.trim());
  let installerSigned = false;
  if (noSign) {
    console.log('==> --no-sign: installer / uninstaller / internal binaries are UNSIGNED');
  } else if (hasWindowsSigning) {
    const badSigStatuses = ['NotSigned', 'HashMismatch'];
    const sigStatus = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `(Get-AuthenticodeSignature '${psq(setupExe)}').Status`],
      { encoding: 'utf8' },
    ).trim();
    if (badSigStatuses.includes(sigStatus)) {
      console.error(`ERROR: Windows 签名已配置且 make 成功,但 Setup.exe 签名状态为 ${sigStatus}。`);
      console.error('       签名命令疑似 no-op 或签名后文件被改动,请检查 CINDY_WIN_SIGN_CMD / NPKG_TOKEN 与构建流程。');
      process.exit(1);
    }
    const resourcesDir = path.join(packagedDir, 'resources');
    const badBinaries = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        buildWindowsAuthenticodeAuditCommand(packagedDir, resourcesDir),
      ],
      { encoding: 'utf8' },
    ).trim();
    if (badBinaries) {
      console.error('ERROR: packaged 目录内以下 PE 文件(.exe / .dll / .node)签名不可用(未签 / 签名后被改动;forge 签名范围可能有遗漏):');
      console.error(badBinaries);
      process.exit(1);
    }
    installerSigned = true;
  } else if (!versionless && !allowUnsigned) {
    console.error('ERROR: 有版本的 Windows 打包要求 CINDY_WIN_SIGN_CMD 或 NPKG_TOKEN(安装包 / 卸载器 / 包内 PE 均在 forge make 阶段签名)。');
    console.error('       缺签名的包在严格策略 Windows 机器上热更/启动/卸载会被拦。');
    console.error('       确要产出未签名包时加 --allow-unsigned。');
    process.exit(1);
  } else {
    console.log('==> Windows signing not configured — installer / uninstaller / internal binaries are UNSIGNED');
  }

  const installerPath = path.join(artifactDir, `${baseName}-Setup.exe`);
  const copyAndHashInstaller = async () => {
    await fs.promises.copyFile(setupExe, installerPath);
    return fileEntryAsync('installer', installerPath);
  };

  if (versionless) {
    return {
      files: [await copyAndHashInstaller()],
      signing: { installerSigned, internalExesSigned: hasWindowsSigning },
    };
  }

  const hotfixZipPath = path.join(artifactDir, `${baseName}.zip`);
  console.log('==> Copying installer and creating hotfix ZIP in parallel...');
  const [installerEntry, hotfixEntry] = await Promise.all([
    copyAndHashInstaller(),
    (async () => {
      await createWindowsHotfixZipAsync({ packagedDir, hotfixZipPath });
      return fileEntryAsync('hotfix', hotfixZipPath);
    })(),
  ]);

  return {
    files: [installerEntry, hotfixEntry],
    signing: { installerSigned, internalExesSigned: hasWindowsSigning },
  };
}

async function finishDarwin({
  artifactDir,
  baseName,
  appName,
  arch,
  versionless,
  allowUnsigned,
  noSign,
  macSigningIdentity,
  webAuthnProvisioningProfile,
}) {
  const packagedDir = path.join(DESKTOP_ROOT, 'out', `${appName}-darwin-${arch}`);
  const appPath = path.join(packagedDir, `${appName}.app`);
  if (!fs.existsSync(appPath)) {
    console.error(`ERROR: ${appPath} not found`);
    process.exit(1);
  }

  const wantsRealSigning = !versionless && !noSign;
  const requestedSigningMode = process.env.MAC_SIGNING_MODE?.trim() || 'developer-id';
  if (!['developer-id', 'self-signed', 'adhoc'].includes(requestedSigningMode)) {
    throw new Error('MAC_SIGNING_MODE must be developer-id, self-signed, or adhoc');
  }
  const applePassword = noSign ? undefined : process.env.APPLE_APP_PASSWORD;
  const signIdentity = noSign ? undefined : process.env.APPLE_SIGN_IDENTITY?.trim();

  if (wantsRealSigning && requestedSigningMode === 'self-signed' && !signIdentity && !allowUnsigned) {
    throw new Error(
      'MAC_SIGNING_MODE=self-signed requires APPLE_SIGN_IDENTITY '
      + '(the existing Meka certificate name in the macOS keychain)',
    );
  }
  if (
    wantsRealSigning
    && requestedSigningMode === 'developer-id'
    && (!applePassword || !signIdentity)
    && !allowUnsigned
  ) {
    throw new Error(
      'Developer ID macOS packaging requires APPLE_SIGN_IDENTITY and APPLE_APP_PASSWORD. '
      + 'Use --stage build to package on a machine without signing credentials.',
    );
  }
  if (wantsRealSigning && requestedSigningMode === 'adhoc' && !allowUnsigned) {
    throw new Error(
      'Versioned macOS packaging cannot use ad-hoc signing unless --allow-unsigned is explicit',
    );
  }

  if (wantsRealSigning && requestedSigningMode === 'developer-id' && signIdentity && applePassword) {
    const files = await signAndPackMacApp({
      packagedDir,
      appName,
      arch,
      artifactDir,
      baseName,
      identity: macSigningIdentity ?? { ...resolveAppleIdentity(), applePassword },
      webAuthnProvisioningProfile,
    });
    return { files, signing: { mode: 'developer-id+notarized' } };
  }

  if (wantsRealSigning && requestedSigningMode === 'self-signed' && signIdentity) {
    fs.mkdirSync(RELEASE_DIR, { recursive: true });
    const helperEntitlementsPath = path.join(RELEASE_DIR, 'build-helper.entitlements');
    const mainEntitlementsPath = path.join(RELEASE_DIR, 'build-main.entitlements');
    writeMacEntitlements(helperEntitlementsPath);
    writeMacEntitlements(mainEntitlementsPath, { appleEvents: true });
    const identity = { signIdentity, timestamp: false };
    console.log('==> Signing (existing Meka self-signed identity)...');
    signMacAppWithIdentity(appPath, helperEntitlementsPath, mainEntitlementsPath, identity, { arch });
    verifyMacBinaryArch(appName, arch);

    const dmgPath = path.join(artifactDir, `${baseName}-${arch}.dmg`);
    const hotfixZipPath = path.join(artifactDir, `${baseName}-${arch}.zip`);
    console.log('==> Creating DMG and hotfix ZIP in parallel...');
    if (fs.existsSync(hotfixZipPath)) fs.unlinkSync(hotfixZipPath);
    const [installerEntry, hotfixEntry] = await Promise.all([
      (async () => {
        await createMacDMGAsync(appPath, dmgPath, `${appName} Installer`, identity);
        return fileEntryAsync('installer', dmgPath);
      })(),
      (async () => {
        await execAsync(`/usr/bin/ditto -c -k "${packagedDir}" "${hotfixZipPath}"`);
        return fileEntryAsync('hotfix', hotfixZipPath);
      })(),
    ]);
    return {
      files: [installerEntry, hotfixEntry],
      signing: { mode: 'self-signed' },
    };
  }

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  const helperEntitlementsPath = path.join(RELEASE_DIR, 'build-helper.entitlements');
  const mainEntitlementsPath = path.join(RELEASE_DIR, 'build-main.entitlements');
  writeMacEntitlements(helperEntitlementsPath);
  writeMacEntitlements(mainEntitlementsPath, { appleEvents: true });
  adhocSignMacApp(appPath, helperEntitlementsPath, mainEntitlementsPath, arch);
  verifyMacBinaryArch(appName, arch);
  const appZipPath = path.join(artifactDir, `${baseName}-${arch}.zip`);
  console.log('==> Creating app ZIP (ad-hoc signed)...');
  if (fs.existsSync(appZipPath)) fs.unlinkSync(appZipPath);
  exec(`/usr/bin/ditto -c -k --keepParent "${appPath}" "${appZipPath}"`);
  return { files: [fileEntry('installer', appZipPath)], signing: { mode: 'adhoc' } };
}

async function finishDarwinBuildStage({ artifactDir, baseName, appName, arch, webAuthnAppleTeamId }) {
  const packagedDir = path.join(DESKTOP_ROOT, 'out', `${appName}-darwin-${arch}`);
  verifyMacBinaryArch(appName, arch);
  const payloadPath = path.join(artifactDir, `${baseName}-${arch}-unsigned.zip`);
  console.log('==> Archiving unsigned app for the signing machine...');
  exec(`/usr/bin/ditto -c -k "${packagedDir}" "${payloadPath}"`);
  return {
    files: [fileEntry('unsigned-app', payloadPath)],
    signing: { mode: 'pending', webAuthnAppleTeamId: webAuthnAppleTeamId ?? null },
  };
}

async function finishLinux({ artifactDir, baseName, arch }) {
  const makeBaseDir = path.join(DESKTOP_ROOT, 'out', 'make');
  const debPath = findInstallerArtifact(makeBaseDir, 'deb');
  if (!debPath) {
    console.error(`ERROR: No .deb found under ${makeBaseDir}`);
    process.exit(1);
  }
  const installerPath = path.join(artifactDir, `${baseName}-${debianArch(arch)}.deb`);
  fs.copyFileSync(debPath, installerPath);
  return { files: [fileEntry('installer', installerPath)], signing: { mode: 'none' } };
}

async function main() {
  let args;
  try {
    args = parsePackageArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
  const { platform, archs, region, versionSpec, skipSmoke, allowUnsigned, noSign, ciArtifact } = args;
  if (ciArtifact) {
    assertCiArtifactEnvironment(process.env, DESKTOP_ROOT);
  } else {
    loadDotenv(undefined, { refreshReleaseConfig: false });
  }
  const buildStage = args.stage === 'build';
  process.env.CINDY_AUTH_REGION = region;
  if (platform === 'darwin' && !noSign && !buildStage) applyMacSigningConfigToEnv(region);

  if (platform !== process.platform) {
    console.error(`ERROR: 不支持交叉打包(当前 ${process.platform},目标 ${platform});请在目标平台机器上执行。`);
    process.exit(1);
  }

  const { version, versionless } = await resolvePackageVersion(versionSpec, () =>
    fetchCdnBaselineVersion(platform === 'darwin' ? 'darwin-arm64' : `${platform}-${archs[0]}`, region),
  );
  const applePassword =
    platform === 'darwin' &&
    !versionless &&
    !noSign &&
    !buildStage &&
    (process.env.MAC_SIGNING_MODE?.trim() || 'developer-id') === 'developer-id'
      ? process.env.APPLE_APP_PASSWORD
      : undefined;
  const macSigningIdentity = applePassword
    ? { ...resolveAppleIdentity(), applePassword }
    : undefined;
  const webAuthnProfileValue =
    macSigningIdentity && process.env.CINDY_MAC_WEBAUTHN_PROVISIONING_PROFILE?.trim();
  const webAuthnProvisioningProfile = webAuthnProfileValue
    ? path.resolve(DESKTOP_ROOT, webAuthnProfileValue)
    : undefined;
  if (
    webAuthnProvisioningProfile &&
    (!fs.existsSync(webAuthnProvisioningProfile) ||
      !fs.statSync(webAuthnProvisioningProfile).isFile())
  ) {
    throw new Error(
      `CINDY_MAC_WEBAUTHN_PROVISIONING_PROFILE is not a file: ${webAuthnProvisioningProfile}`,
    );
  }
  if (macSigningIdentity && !webAuthnProvisioningProfile) {
    console.warn(
      'WARN: macOS Touch ID WebAuthn is disabled: set CINDY_MAC_WEBAUTHN_PROVISIONING_PROFILE to a Developer ID provisioning profile that authorizes keychain-access-groups.',
    );
  }
  const webAuthnAppleTeamId = buildStage
    ? process.env.APPLE_TEAM_ID?.trim() || undefined
    : webAuthnProvisioningProfile ? macSigningIdentity?.teamId : undefined;

  console.log('='.repeat(60));
  console.log(`==> Package Cindy desktop`);
  console.log(`    platform: ${archs.map((a) => `${platform}-${a}`).join(' + ')}`);
  console.log(`    region:   ${region}`);
  console.log(`    version:  ${versionless ? `(版本无关,占位 ${version},不参与热更新)` : version}`);
  console.log('='.repeat(60));

  const vendorsMode = args.vendors;
  let vendors = null;
  let vendorsDirtyBefore = [];
  if (vendorsMode === 'pinned') {
    console.log('==> Agent runtimes: pinned — verifying upstream SHA-256, not executing');
    const { verified, components } = await verifyPinnedVendors({ platforms: archs.map((a) => `${platform}-${a}`) });
    vendors = { mode: 'pinned', changes: [], gate: [], verified, components };
    for (const platformKey of archs.map((a) => `${platform}-${a}`)) await installPinnedRipgrep(platformKey);
  } else if (vendorsMode) {
    const target = vendorsMode === 'latest'
      ? vendorsMode
      : JSON.parse(fs.readFileSync(path.resolve(vendorsMode), 'utf8')).vendors?.components;
    if (!target) throw new Error(`--vendors ${vendorsMode}: build-info.json 里没有 vendors.components`);
    console.log(`==> Agent runtimes: ${typeof target === 'string' ? target : `versions from ${vendorsMode}`} + smoke/integration gate`);
    if (!versionless && !buildStage) console.log('WARN: 这会在本机运行刚下载的上游二进制;本机若持有签名密钥,请改用缺省的 --vendors pinned。');
    const { changes, steps, dirtyBefore, components, rejected } = await updateVendors({ target });
    vendors = { mode: typeof target === 'string' ? target : 'from-build-info', changes, gate: steps, components, rejected };
    vendorsDirtyBefore = dirtyBefore;
  }

  if (platform === 'linux') {
    for (const platformKey of archs.map((a) => `${platform}-${a}`)) {
      await ensureLinuxRuntimeAssets({ platformKey });
    }
    logLinuxPackagingRequirements();
  } else {
    for (const platformKey of archs.map((a) => `${platform}-${a}`)) {
      await ensureBinary('ripgrep', platformKey);
    }
  }

  runDbValidate();

  const pageManualRepoPath = path.join('resources', 'system-skills', ...PLUGIN_PAGE_MANUAL_SKILL_PATH.split('/'));
  assertPageManualCommitted({
    porcelain: versionless
      ? ''
      : execFileSync('git', ['status', '--porcelain', '--', pageManualRepoPath], { cwd: DESKTOP_ROOT, encoding: 'utf8' }),
    versionless,
    manualPath: `apps/desktop/${pageManualRepoPath}`,
  });

  writePackageVersion(version);

  const appName = packagedAppName(region);
  const baseName = artifactBaseName({ version, versionless });
  const finishers = { win32: finishWindows, darwin: finishDarwin, linux: finishLinux };
  const meta = collectBuildMeta();
  const results = [];

  for (const arch of archs) {
    const platformKey = `${platform}-${arch}`;

    const artifactDir = resetArtifactDir(RELEASE_DIR, { region, version, versionless, platformKey, ciArtifact });

    cleanOutDir();
    runForgeMake({
      managedHost: args.managedHost && JSON.stringify({
        root: args.managedHost, publicKey: args.managedHostKey, commit: meta.commitSha,
      }),
      platform,
      arch,
      region,
      version,
      versionless,
      ciArtifact,
      noSign,
      webAuthnAppleTeamId,
      deferMacSigning: skipSmoke && Boolean(macSigningIdentity),
    });

    verifyPackagedSourceMetadata({
      appName,
      platform,
      arch,
      expectedCommit: meta.commitSha,
    });

    verifyPackagedAppVersion({ appName, platform, arch, version, versionless });

    const drizzleOut = path.join(
      DESKTOP_ROOT, 'out', `${appName}-${platformKey}`, ...packagedDesktopLayout(platform, appName).resources.split('/'), 'drizzle',
    );
    verifyPackagedDrizzle(drizzleOut);
    verifyPackagedSkillVersionRecords(path.join(path.dirname(drizzleOut), 'system-skills'));

    const unpackedRoot =
      platform === 'darwin'
        ? path.join(DESKTOP_ROOT, 'out', `${appName}-darwin-${arch}`, `${appName}.app`, 'Contents', 'Resources', 'app.asar.unpacked')
        : path.join(DESKTOP_ROOT, 'out', `${appName}-${platformKey}`, 'resources', 'app.asar.unpacked');
    assertNativeRuntimeUnpacked({ unpackedRoot, platform, arch });

    const packagedManual = path.join(path.dirname(drizzleOut), 'system-skills', ...PLUGIN_PAGE_MANUAL_SKILL_PATH.split('/'));
    const mcpAppsManual = pageManualBuildInfo(fs.existsSync(packagedManual) ? fs.readFileSync(packagedManual) : null);

    if (skipSmoke) {
      console.log('==> Skipping packaged smoke test (--skip-smoke)');
    } else if (platform === 'darwin' && arch === 'arm64' && !isPhysicalArm64Mac()) {
      verifyMacBinaryArch(appName, arch);
      console.log('==> Skipping smoke: arm64 artifact not runnable on Intel host (binary arch verified)');
    } else {
      runSmokeTest(platform, arch, region);
    }

    const { files, buildInfoPath } = await fillArtifactDir(artifactDir, async () => {
      const { files, signing } = await (buildStage ? finishDarwinBuildStage : finishers[platform])({
        artifactDir,
        baseName,
        appName,
        arch,
        version,
        versionless,
        allowUnsigned,
        noSign,
        macSigningIdentity,
        webAuthnProvisioningProfile,
        webAuthnAppleTeamId,
      });

      const buildInfo = buildBuildInfo({
        version,
        versionless,
        region,
        platform,
        arch,
        commitSha: meta.commitSha,
        electronVersion: meta.electronVersion,
        schemaVersionMax: meta.schemaVersionMax,
        migrationFiles: meta.migrationFiles,
        files,
        signing,
        mcpAppsManual,
        vendors,
      });
      if (ciArtifact) buildInfo.purpose = 'ci-functional';
      const buildInfoPath = path.join(artifactDir, 'build-info.json');
      fs.writeFileSync(buildInfoPath, JSON.stringify(buildInfo, null, 2) + '\n');
      return { files, buildInfoPath };
    });

    results.push({ platformKey, artifactDir, files, buildInfoPath });
  }

  console.log('');
  console.log('=== Package complete ===');
  for (const r of results) {
    console.log(`Artifacts:  ${r.artifactDir}`);
    for (const f of r.files) {
      console.log(`  [${f.role}] ${f.name}  ${(f.size / 1024 / 1024).toFixed(1)} MB  sha256=${f.sha256.slice(0, 12)}…`);
    }
    console.log(`Build info: ${r.buildInfoPath}`);
  }
  if (versionless) {
    console.log('注意: 版本无关包(0.0.0)不参与热更新,仅供本地/社区使用,不能作为发布产物。');
  }
  if (vendors?.changes.length) {
    try {
      openPinPullRequest({ changes: vendors.changes, steps: vendors.gate, dirtyBefore: vendorsDirtyBefore });
    } catch (err) {
      console.warn(`WARN: 升级后的 pin 未能自动提交(${err.message});请提交 tools/*/latest.json、SDK package.json 与 pnpm-lock.yaml。`);
    }
  }
}

const underTestRunner =
  Boolean(process.env.NODE_TEST_CONTEXT || process.env.VITEST)
  || /(?:^|[\\/])__tests__[\\/]|\.test\.[cm]?js$/.test(process.argv[1] ?? '');

if (!underTestRunner) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
