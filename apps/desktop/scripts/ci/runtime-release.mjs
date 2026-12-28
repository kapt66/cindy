import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { gzipFile } from '../../../../scripts/shared/oss.mjs';
import { CODEX_PACKAGE_PLATFORMS } from '../../../../tools/codex-package/update.mjs';
import {
  PI_RUNTIME_PLATFORMS,
  ensurePiThemeAssets,
  extractArchive,
  flattenExtractedDir,
} from '../../../../tools/pi/update.mjs';
import { createDeterministicTarGz } from '../../../../tools/shared/dir-dist-archive.mjs';
import {
  createDownloadProgressLogger,
  downloadToFileWithTimeout,
} from '../../../../tools/shared/fetch-with-timeout.mjs';
import { pinnedAssetDescriptor } from '../../../../tools/shared/github-release-pin.mjs';
import { normalizeExpectedSha256, verifyFileSha256OrRemove } from '../../../../tools/shared/verify-sha256.mjs';
import {
  resolvePinnedArchiveCacheDir,
  saveVerifiedCachedArchive,
  tryCopyVerifiedCachedArchive,
} from '../../../../tools/shared/pinned-archive-cache.mjs';
import { sha256File, sha256FileAsync } from './release-lib.mjs';

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..',
);
const SHA256_RE = /^[a-f0-9]{64}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const RUNTIME_DEFINITIONS = Object.freeze([
  Object.freeze({
    field: 'claudeCode',
    objectRoot: 'claude-code',
    sourceDir: 'claude-code-bin',
    binaryBaseName: 'claude',
  }),
  Object.freeze({
    field: 'codex',
    objectRoot: 'codex',
    sourceDir: 'codex-bin',
    binaryBaseName: 'codex',
  }),
  Object.freeze({
    field: 'ripgrep',
    objectRoot: 'ripgrep',
    sourceDir: 'ripgrep-bin',
    binaryBaseName: 'rg',
  }),
]);

export const AGENT_RUNTIME_DEFINITIONS = Object.freeze(
  RUNTIME_DEFINITIONS.filter(({ field }) => field === 'claudeCode' || field === 'codex'),
);

export const CODEX_PACKAGE_DIR_DIST_DEFINITION = Object.freeze({
  field: 'codexPackage',
  objectRoot: 'codex-package',
  archiveName: 'codex-package.tar.gz',
  canonicalPlatforms: CODEX_PACKAGE_PLATFORMS,
  pinFile: ['tools', 'codex-package', 'latest.json'],
  pinLabel: 'codex-package',
});

export const PI_DIR_DIST_DEFINITION = Object.freeze({
  field: 'pi',
  objectRoot: 'pi',
  archiveName: 'pi.dist.tar.gz',
  pinFile: ['tools', 'pi', 'latest.json'],
  pinLabel: 'pi',
  platforms: PI_RUNTIME_PLATFORMS,
  repack: 'pinned-archive',
  afterExtract(extractDir) {
    ensurePiThemeAssets(extractDir);
  },
});

export const DIR_DIST_RUNTIME_DEFINITIONS = Object.freeze([
  CODEX_PACKAGE_DIR_DIST_DEFINITION,
  PI_DIR_DIST_DEFINITION,
]);

export const RELEASE_RUNTIME_DEFINITIONS = Object.freeze([
  ...RUNTIME_DEFINITIONS,
  ...DIR_DIST_RUNTIME_DEFINITIONS,
]);

const PLATFORM_KEY_RE = /^(?:win32|darwin|linux)-(?:x64|arm64)$/;

function runtimeBinaryName(platformKey, baseName) {
  return platformKey.startsWith('win32-') ? `${baseName}.exe` : baseName;
}

export function collectLocalRuntimeAssets(
  platformKey,
  { projectRoot = PROJECT_ROOT, definitions = RUNTIME_DEFINITIONS } = {},
) {
  return Object.fromEntries(
    definitions.map((definition) => {
      const sourceRoot = path.join(projectRoot, 'apps', definition.sourceDir, platformKey);
      const versionFile = path.join(sourceRoot, '.version');
      if (!fs.existsSync(versionFile)) {
        throw new Error(
          `${definition.field} 本地 runtime 未就位：缺少 ${versionFile}。` +
            `发布物里的 runtime 是单文件形态，需先执行 ` +
            `"node scripts/ensure-agent-binaries.mjs --kinds=claude,codex-single,ripgrep --platform=${platformKey}"。`,
        );
      }
      const version = fs.readFileSync(versionFile, 'utf8').trim();
      if (!VERSION_RE.test(version)) {
        throw new Error(`${definition.field} 本地版本非法: ${version || '<empty>'}`);
      }
      const binaryName = runtimeBinaryName(platformKey, definition.binaryBaseName);
      const binaryPath = path.join(sourceRoot, binaryName);
      const stat = fs.statSync(binaryPath);
      if (!stat.isFile() || stat.size <= 1024) {
        throw new Error(`${definition.field} 本地二进制缺失或无效: ${binaryPath}`);
      }
      const binarySha256 = sha256File(binaryPath);
      const file = `${definition.objectRoot}/${version}/${platformKey}/${binaryName}.gz`;
      return [
        definition.field,
        Object.freeze({
          ...definition,
          version,
          platformKey,
          binaryName,
          binaryPath,
          binarySha256,
          file,
        }),
      ];
    }),
  );
}

export async function collectLocalRuntimeAssetsAsync(
  platformKey,
  { projectRoot = PROJECT_ROOT, definitions = RUNTIME_DEFINITIONS } = {},
) {
  const entries = await Promise.all(
    definitions.map(async (definition) => {
      const sourceRoot = path.join(projectRoot, 'apps', definition.sourceDir, platformKey);
      const versionFile = path.join(sourceRoot, '.version');
      if (!fs.existsSync(versionFile)) {
        throw new Error(
          `${definition.field} 本地 runtime 未就位：缺少 ${versionFile}。` +
            `发布物里的 runtime 是单文件形态，需先执行 ` +
            `"node scripts/ensure-agent-binaries.mjs --kinds=claude,codex-single,ripgrep --platform=${platformKey}"。`,
        );
      }
      const version = fs.readFileSync(versionFile, 'utf8').trim();
      if (!VERSION_RE.test(version)) {
        throw new Error(`${definition.field} 本地版本非法: ${version || '<empty>'}`);
      }
      const binaryName = runtimeBinaryName(platformKey, definition.binaryBaseName);
      const binaryPath = path.join(sourceRoot, binaryName);
      const stat = fs.statSync(binaryPath);
      if (!stat.isFile() || stat.size <= 1024) {
        throw new Error(`${definition.field} 本地二进制缺失或无效: ${binaryPath}`);
      }
      const binarySha256 = await sha256FileAsync(binaryPath);
      const file = `${definition.objectRoot}/${version}/${platformKey}/${binaryName}.gz`;
      return [
        definition.field,
        Object.freeze({
          ...definition,
          version,
          platformKey,
          binaryName,
          binaryPath,
          binarySha256,
          file,
        }),
      ];
    }),
  );
  return Object.fromEntries(entries);
}

function validRuntimeManifestAsset(asset, platformKey) {
  return (
    asset &&
    typeof asset === 'object' &&
    VERSION_RE.test(asset.version) &&
    typeof asset.file === 'string' &&
    asset.file.includes(`/${platformKey}/`) &&
    !asset.file.includes('..') &&
    SHA256_RE.test(asset.sha256) &&
    Number.isSafeInteger(asset.size) &&
    asset.size > 0 &&
    (asset.binarySha256 === undefined || SHA256_RE.test(asset.binarySha256))
  );
}

export function assertRuntimeManifestAssets(
  manifest,
  platformKey,
  { required = true, allowMissing = [], definitions = RUNTIME_DEFINITIONS } = {},
) {
  for (const definition of definitions) {
    const asset = manifest?.[definition.field];
    if (!asset && (!required || allowMissing.includes(definition.field))) continue;
    if (!validRuntimeManifestAsset(asset, platformKey)) {
      throw new Error(`manifest 缺少或包含非法的 ${definition.field} ${platformKey} 运行时资产`);
    }
  }
  return manifest;
}

export function runtimeManifestKey(platformKey) {
  if (!PLATFORM_KEY_RE.test(platformKey)) {
    throw new Error(`非法 runtime platformKey=${platformKey}`);
  }
  return `runtime-manifest-${platformKey}.json`;
}

function dirDistManifestSection(asset) {
  return {
    version: asset.version,
    file: asset.file,
    sha256: asset.sha256,
    size: asset.size,
  };
}

function dirDistManifestSections(dirDistAssets) {
  if (!dirDistAssets) return {};
  return Object.fromEntries(
    DIR_DIST_RUNTIME_DEFINITIONS.filter(
      (definition) => dirDistAssets[definition.field],
    ).map((definition) => [
      definition.field,
      dirDistManifestSection(dirDistAssets[definition.field]),
    ]),
  );
}

export function buildAgentRuntimeManifest(platformKey, assets, ccMgrAsset, dirDistAssets) {
  const manifest = {
    schemaVersion: 1,
    platformKey,
    claudeCode: structuredClone(assets.claudeCode),
    codex: structuredClone(assets.codex),
    ...(ccMgrAsset ? { ccMgr: structuredClone(ccMgrAsset) } : {}),
    ...dirDistManifestSections(dirDistAssets),
  };
  assertRuntimeManifestAssets(manifest, platformKey, {
    definitions: AGENT_RUNTIME_DEFINITIONS,
  });
  if (dirDistAssets) {
    assertRuntimeManifestAssets(manifest, platformKey, {
      required: false,
      definitions: DIR_DIST_RUNTIME_DEFINITIONS,
    });
  }
  return manifest;
}

export function formatMekaDirDistManifestPreview(
  dirDistAssets,
  definitions = DIR_DIST_RUNTIME_DEFINITIONS,
) {
  return definitions.map((definition) => {
    const asset = dirDistAssets?.[definition.field];
    if (!asset) {
      return `  ${definition.field}: <未收集到该段的待发布资产>`;
    }
    const section = definition.repack
      ? { version: asset.version, file: asset.file, sha256: null, size: null }
      : dirDistManifestSection(asset);
    const note = definition.repack
      ? `重打包：sha256/size 在 --execute 时按确定性重打包产物填写` +
        `（上游 pin sha256=${asset.sha256}, ${asset.size} bytes）`
      : '原样转发 pin 字节（sha256/size 与 pin 同源）';
    return `  ${definition.field}: ${JSON.stringify(section)}  ← ${note}`;
  });
}

export const CC_MGR_CDN_OBJECT_PREFIX = 'cc-mgr';
export const CC_MGR_BUNDLE_FILE_NAME = 'cc-mgr.mjs';
const CC_MGR_PROTOCOL_SOURCE = ['packages', 'maker-cc-manager', 'src', 'protocol.ts'];
const CC_MGR_BUILT_BUNDLE = ['packages', 'maker-cc-manager', 'dist', 'cc-mgr.mjs'];

export function ccMgrBundleSourcePath() {
  return path.join(PROJECT_ROOT, ...CC_MGR_BUILT_BUNDLE);
}

export function ccMgrProtocolSourcePath() {
  return path.join(PROJECT_ROOT, ...CC_MGR_PROTOCOL_SOURCE);
}

export function ccMgrBundleObjectPath(managerVersion) {
  if (!VERSION_RE.test(managerVersion)) {
    throw new Error(`非法 cc-mgr managerVersion=${managerVersion}`);
  }
  return `${CC_MGR_CDN_OBJECT_PREFIX}/${managerVersion}/${CC_MGR_BUNDLE_FILE_NAME}`;
}

export function readCcMgrPinFromProtocolSource(sourceText) {
  const bundle = /export const CC_MGR_BUNDLE_VERSION = '([^']+)'/.exec(sourceText);
  const protocol = /export const PROTOCOL_VERSION = (\d+)/.exec(sourceText);
  if (!bundle) throw new Error('maker-cc-manager protocol.ts 里找不到 CC_MGR_BUNDLE_VERSION');
  if (!protocol) throw new Error('maker-cc-manager protocol.ts 里找不到 PROTOCOL_VERSION');
  const managerVersion = bundle[1];
  if (!VERSION_RE.test(managerVersion)) {
    throw new Error(`CC_MGR_BUNDLE_VERSION 不是可发布的版本号: ${managerVersion}`);
  }
  return { managerVersion, protocolVersion: Number(protocol[1]) };
}

export function readLocalCcMgrPin() {
  return readCcMgrPinFromProtocolSource(fs.readFileSync(ccMgrProtocolSourcePath(), 'utf8'));
}

export function probeCcMgrBundleVersion(bundlePath, expected) {
  const probe = spawnSync(process.execPath, [bundlePath, '--version'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    throw new Error(
      `cc-mgr bundle 探针失败 (exit=${probe.status ?? 'unknown'}): ${(probe.stderr ?? '').trim()}`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse((probe.stdout ?? '').trim());
  } catch {
    throw new Error(`cc-mgr bundle 探针输出不是 JSON: ${(probe.stdout ?? '').trim().slice(0, 200)}`);
  }
  if (
    parsed.managerVersion !== expected.managerVersion
    || parsed.protocolVersion !== expected.protocolVersion
  ) {
    throw new Error(
      `cc-mgr bundle 自报 ${parsed.managerVersion}/protocol ${parsed.protocolVersion}，`
      + `与 pin ${expected.managerVersion}/protocol ${expected.protocolVersion} 不一致；`
      + '先跑 pnpm --filter @cindy/maker-cc-manager bundle 重建产物',
    );
  }
  return parsed;
}

export async function publishCcMgrBundle(storage, options) {
  const { managerVersion, protocolVersion } = options.pin;
  const bundlePath = options.bundlePath;
  if (!fs.existsSync(bundlePath)) {
    throw new Error(
      `cc-mgr bundle 不存在: ${bundlePath}；先跑 pnpm --filter @cindy/maker-cc-manager bundle`,
    );
  }
  const objectPath = ccMgrBundleObjectPath(managerVersion);
  const sha256 = sha256File(bundlePath);
  const size = fs.statSync(bundlePath).size;

  const remote = await storage.head(objectPath);
  if (remote) {
    const remoteSha = remote.metadata.sha256?.toLowerCase();
    if (remoteSha === sha256 && remote.size === size) {
      return { uploaded: false, manifestAsset: { managerVersion, protocolVersion, file: objectPath, sha256, size } };
    }
    throw new Error(
      `cc-mgr 版本化对象已存在但内容不同，拒绝覆盖: ${objectPath} `
      + `(remote sha256=${remoteSha ?? 'missing'} size=${remote.size}, local sha256=${sha256} size=${size})`,
    );
  }

  await storage.putFile(objectPath, bundlePath, {
    metadata: {
      sha256,
      'manager-version': managerVersion,
      'protocol-version': String(protocolVersion),
    },
  });
  const verified = await storage.head(objectPath);
  if (
    !verified
    || verified.size !== size
    || verified.metadata.sha256?.toLowerCase() !== sha256
  ) {
    throw new Error(`cc-mgr 上传后校验失败: ${objectPath}`);
  }
  return { uploaded: true, manifestAsset: { managerVersion, protocolVersion, file: objectPath, sha256, size } };
}

async function prepareCompressedAsset(local, outputDir) {
  fs.mkdirSync(outputDir, { recursive: true });
  const outputPath = path.join(
    outputDir,
    `${local.field}-${local.version}-${local.platformKey}-${local.binaryName}.gz`,
  );
  const cachePath = `${outputPath}.json`;

  try {
    const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    const stat = fs.statSync(outputPath);
    if (
      cache.binarySha256 === local.binarySha256 &&
      stat.isFile() &&
      stat.size === cache.size &&
      (await sha256FileAsync(outputPath)) === cache.sha256
    ) {
      return {
        filePath: outputPath,
        sha256: cache.sha256,
        size: cache.size,
      };
    }
  } catch {
  }

  await gzipFile(local.binaryPath, outputPath);
  const compressed = {
    filePath: outputPath,
    sha256: await sha256FileAsync(outputPath),
    size: fs.statSync(outputPath).size,
  };
  fs.writeFileSync(
    cachePath,
    `${JSON.stringify({
      binarySha256: local.binarySha256,
      sha256: compressed.sha256,
      size: compressed.size,
    })}\n`,
  );
  return compressed;
}

async function putImmutableRuntimeAsset(storage, local, compressed) {
  const remote = await storage.head(local.file);
  if (remote) {
    const remoteBinarySha256 = remote.metadata['binary-sha256']?.toLowerCase();
    const remoteGzipSha256 = remote.metadata.sha256?.toLowerCase();
    if (
      remoteBinarySha256 === local.binarySha256 &&
      SHA256_RE.test(remoteGzipSha256 ?? '') &&
      remote.size > 0
    ) {
      return {
        uploaded: false,
        manifestAsset: {
          version: local.version,
          file: local.file,
          sha256: remoteGzipSha256,
          size: remote.size,
          binarySha256: local.binarySha256,
        },
      };
    }
    if (remoteGzipSha256 === compressed.sha256 && remote.size === compressed.size) {
      return {
        uploaded: false,
        manifestAsset: {
          version: local.version,
          file: local.file,
          sha256: compressed.sha256,
          size: compressed.size,
          binarySha256: local.binarySha256,
        },
      };
    }
    throw new Error(`运行时版本化对象已存在但内容不同，拒绝覆盖: ${local.file}`);
  }

  await storage.putFile(local.file, compressed.filePath, {
    metadata: {
      sha256: compressed.sha256,
      'binary-sha256': local.binarySha256,
    },
  });
  const verified = await storage.head(local.file);
  if (
    !verified ||
    verified.size !== compressed.size ||
    verified.metadata.sha256?.toLowerCase() !== compressed.sha256 ||
    verified.metadata['binary-sha256']?.toLowerCase() !== local.binarySha256
  ) {
    throw new Error(`RustFS 运行时上传后校验失败: ${local.file}`);
  }
  return {
    uploaded: true,
    manifestAsset: {
      version: local.version,
      file: local.file,
      sha256: compressed.sha256,
      size: compressed.size,
      binarySha256: local.binarySha256,
    },
  };
}

export async function publishRuntimeAssets(
  storage,
  localAssets,
  baseManifest,
  outputDir,
  { definitions = RUNTIME_DEFINITIONS, runLimited = (fn) => fn() } = {},
) {
  const manifestAssets = {};
  const results = {};

  await Promise.all(
    definitions.map((definition) =>
      runLimited(async () => {
        const local = localAssets[definition.field];
        const existing = baseManifest?.[definition.field];
        if (
          validRuntimeManifestAsset(existing, local.platformKey) &&
          existing.version === local.version &&
          (!existing.binarySha256 || existing.binarySha256 === local.binarySha256) &&
          (await storage.head(existing.file))
        ) {
          manifestAssets[definition.field] = existing;
          results[definition.field] = 'reused';
          return;
        }

        const compressed = await prepareCompressedAsset(local, outputDir);
        const published = await putImmutableRuntimeAsset(storage, local, compressed);
        manifestAssets[definition.field] = published.manifestAsset;
        results[definition.field] = published.uploaded ? 'uploaded' : 'reused';
      }),
    ),
  );

  assertRuntimeManifestAssets(
    { ...baseManifest, ...manifestAssets },
    Object.values(localAssets)[0].platformKey,
    { definitions },
  );
  return { manifestAssets: Object.freeze(manifestAssets), results: Object.freeze(results) };
}

function canonicalPlatformFor(definition, platformKey) {
  const table = definition.canonicalPlatforms;
  if (!Array.isArray(table)) {
    throw new Error(`${definition.field} 缺少 canonicalPlatforms 规范表`);
  }
  const entry = table.find((candidate) => candidate.key === platformKey);
  if (!entry) {
    throw new Error(`${definition.field} 规范表没有 ${platformKey} 条目`);
  }
  return entry;
}

function dirDistPlatformEntry(definition, platformKey) {
  if (Array.isArray(definition.platforms)) {
    const entry = definition.platforms.find((candidate) => candidate.key === platformKey);
    if (!entry) throw new Error(`${definition.field} 规范表没有 ${platformKey} 条目`);
    return { assetName: entry.asset, mainBinaryName: entry.binFile, canonical: undefined };
  }
  return {
    assetName: definition.archiveName,
    mainBinaryName: undefined,
    canonical: canonicalPlatformFor(definition, platformKey),
  };
}

export function collectPinnedDirDistAssets(
  platformKey,
  { projectRoot = PROJECT_ROOT, definitions = DIR_DIST_RUNTIME_DEFINITIONS } = {},
) {
  if (!PLATFORM_KEY_RE.test(platformKey)) {
    throw new Error(`非法 runtime platformKey=${platformKey}`);
  }
  return Object.fromEntries(
    definitions.map((definition) => {
      const pinPath = path.join(projectRoot, ...definition.pinFile);
      if (!fs.existsSync(pinPath)) {
        throw new Error(`${definition.field} pin 缺失：${pinPath}`);
      }
      let pin;
      try {
        pin = JSON.parse(fs.readFileSync(pinPath, 'utf8'));
      } catch (error) {
        throw new Error(`${definition.field} pin 不是合法 JSON：${pinPath}`, { cause: error });
      }
      const version = typeof pin?.version === 'string' ? pin.version.trim() : '';
      if (!VERSION_RE.test(version)) {
        throw new Error(`${definition.field} pin 版本非法: ${version || '<empty>'}`);
      }
      const platformEntry = dirDistPlatformEntry(definition, platformKey);
      const pinAsset = pin?.runtimeAssets?.[platformKey];
      if (platformEntry.canonical) {
        if (typeof pinAsset?.target !== 'string' || typeof pinAsset?.entrypoint !== 'string') {
          throw new Error(
            `${definition.field} pin 缺少 ${platformKey} 的 target/entrypoint 元数据`,
          );
        }
        for (const field of ['target', 'entrypoint']) {
          if (pinAsset[field] !== platformEntry.canonical[field]) {
            throw new Error(
              `${definition.field} pin 的 ${platformKey} ${field} 与规范值不符: ` +
                `${pinAsset[field]} !== ${platformEntry.canonical[field]}`,
            );
          }
        }
      }
      const descriptor = pinnedAssetDescriptor(pin, platformKey, {
        assetName: platformEntry.assetName,
        label: definition.pinLabel,
      });
      const sha256 = normalizeExpectedSha256(descriptor.digest);
      return [
        definition.field,
        Object.freeze({
          ...definition,
          version,
          platformKey,
          sha256,
          size: descriptor.size,
          url: descriptor.browser_download_url,
          file: `${definition.objectRoot}/${version}/${platformKey}/${definition.archiveName}`,
          ...(platformEntry.mainBinaryName
            ? { upstreamAssetName: platformEntry.assetName, binaryName: platformEntry.mainBinaryName }
            : {}),
        }),
      ];
    }),
  );
}

function dirDistManifestAsset(local) {
  return {
    version: local.version,
    file: local.file,
    sha256: local.sha256,
    size: local.size,
  };
}

const PINNED_ARCHIVE_SHA256_METADATA_KEY = 'pinned-sha256';

function remoteMatchesPinnedArchive(remote, local) {
  return (
    normalizeExpectedSha256(remote?.metadata?.[PINNED_ARCHIVE_SHA256_METADATA_KEY]) === local.sha256
  );
}

export async function prepareRepackedDirDistArchive(
  definition,
  local,
  workDir,
  { download = downloadToFileWithTimeout, log = console.log } = {},
) {
  if (typeof local.binaryName !== 'string' || !local.binaryName) {
    throw new Error(`${definition.field} 缺少主执行文件名，无法归一布局`);
  }
  const upstreamName = typeof local.upstreamAssetName === 'string' && local.upstreamAssetName
    ? local.upstreamAssetName
    : local.url.split('?')[0].split('/').pop();
  const extension = /[.]zip$/i.test(upstreamName) ? 'zip' : 'tar.gz';
  fs.mkdirSync(workDir, { recursive: true });
  const archivePath = path.join(workDir, `upstream-${definition.field}-${local.version}-${local.platformKey}.${extension}`);
  const extractDir = path.join(workDir, 'extracted');
  const outputPath = path.join(workDir, `${definition.field}-${local.version}-${local.platformKey}.tar.gz`);
  try {
    const cacheDir = resolvePinnedArchiveCacheDir();
    const cacheKind = definition.field === 'codexPackage' ? 'codex' : definition.field;
    const usedCache = download === downloadToFileWithTimeout && await tryCopyVerifiedCachedArchive({
      cacheDir,
      kind: cacheKind,
      version: local.version,
      platformKey: local.platformKey,
      expectedSha256: local.sha256,
      expectedSize: local.size,
      destPath: archivePath,
    });
    if (usedCache) {
      log(`  ${definition.field}: ${local.version} ${local.platformKey} 复用本地校验缓存`);
    } else {
      const progress = createDownloadProgressLogger(`${definition.field} ${local.platformKey}`);
      try {
        await download(local.url, archivePath, {}, {
          onProgress: progress.onProgress,
          minThroughputBytesPerSec: 0,
        });
      } finally {
        progress.finish();
      }
    }
    const size = fs.statSync(archivePath).size;
    if (size !== local.size) {
      throw new Error(
        `${definition.field} ${local.platformKey} 下载字节数不符: 期望 ${local.size}, 实际 ${size} (pin ${local.version})`,
      );
    }
    verifyFileSha256OrRemove(
      archivePath,
      local.sha256,
      `${definition.field} ${local.platformKey}@${local.version}`,
    );
    if (!usedCache && download === downloadToFileWithTimeout) {
      saveVerifiedCachedArchive({
        cacheDir,
        kind: cacheKind,
        version: local.version,
        platformKey: local.platformKey,
        expectedSha256: local.sha256,
        expectedSize: local.size,
        sourcePath: archivePath,
      });
    }
    fs.mkdirSync(extractDir, { recursive: true });
    await extractArchive(archivePath, extractDir);
    flattenExtractedDir(extractDir, local.binaryName);
    definition.afterExtract?.(extractDir);
    await createDeterministicTarGz(extractDir, outputPath);
    const prepared = {
      filePath: outputPath,
      sha256: await sha256FileAsync(outputPath),
      size: fs.statSync(outputPath).size,
    };
    log(
      `  ${definition.field}: ${local.version} ${local.platformKey} 重打包 ` +
        `(${local.size} -> ${prepared.size} bytes)`,
    );
    return prepared;
  } finally {
    fs.rmSync(archivePath, { force: true });
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

async function publishForwardedDirDistAsset(
  storage,
  definition,
  local,
  existing,
  outputDir,
  { download, log },
) {
  if (
    validRuntimeManifestAsset(existing, local.platformKey) &&
    existing.version === local.version &&
    normalizeExpectedSha256(existing.sha256) === local.sha256 &&
    (await storage.head(existing.file))
  ) {
    return { manifestAsset: existing, result: 'reused' };
  }

  const remote = await storage.head(local.file);
  if (remote) {
    const remoteSha256 = normalizeExpectedSha256(remote.metadata?.sha256);
    if (remoteSha256 === local.sha256 && remote.size === local.size) {
      return { manifestAsset: dirDistManifestAsset(local), result: 'reused' };
    }
    throw new Error(`运行时版本化对象已存在但内容不同，拒绝覆盖: ${local.file}`);
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const archivePath = path.join(
    outputDir,
    `${definition.field}-${local.version}-${local.platformKey}.tar.gz`,
  );
  try {
    const cacheDir = resolvePinnedArchiveCacheDir();
    const cacheKind = definition.field === 'codexPackage' ? 'codex' : definition.field;
    const usedCache = download === downloadToFileWithTimeout && await tryCopyVerifiedCachedArchive({
      cacheDir,
      kind: cacheKind,
      version: local.version,
      platformKey: local.platformKey,
      expectedSha256: local.sha256,
      expectedSize: local.size,
      destPath: archivePath,
    });
    if (usedCache) {
      log(`  ${definition.field}: ${local.version} ${local.platformKey} 复用本地校验缓存`);
    } else {
      const progress = createDownloadProgressLogger(`${definition.field} ${local.platformKey}`);
      try {
        await download(local.url, archivePath, {}, { onProgress: progress.onProgress, minThroughputBytesPerSec: 0 });
      } finally {
        progress.finish();
      }
    }
    const size = fs.statSync(archivePath).size;
    if (size !== local.size) {
      throw new Error(
        `${definition.field} ${local.platformKey} 下载字节数不符: 期望 ${local.size}, 实际 ${size} (pin ${local.version})`,
      );
    }
    verifyFileSha256OrRemove(archivePath, local.sha256, `${definition.field} ${local.platformKey}@${local.version}`);
    if (!usedCache && download === downloadToFileWithTimeout) {
      saveVerifiedCachedArchive({
        cacheDir,
        kind: cacheKind,
        version: local.version,
        platformKey: local.platformKey,
        expectedSha256: local.sha256,
        expectedSize: local.size,
        sourcePath: archivePath,
      });
    }
    await storage.putFile(local.file, archivePath, {
      metadata: { sha256: local.sha256, 'pinned-version': local.version },
    });
    const verified = await storage.head(local.file);
    if (
      !verified ||
      verified.size !== local.size ||
      normalizeExpectedSha256(verified.metadata?.sha256) !== local.sha256
    ) {
      throw new Error(`RustFS ${definition.field} 上传后校验失败: ${local.file}`);
    }
    log(`  ${definition.field}: ${local.version} ${local.platformKey} (${local.size} bytes) -> ${local.file}`);
    return { manifestAsset: dirDistManifestAsset(local), result: 'uploaded' };
  } finally {
    try { fs.rmSync(archivePath, { force: true }); } catch { }
  }
}

async function publishRepackedDirDistAsset(
  storage,
  definition,
  local,
  existing,
  outputDir,
  { download, log },
) {
  const remote = await storage.head(local.file);
  if (remote) {
    const remoteSha256 = normalizeExpectedSha256(remote.metadata?.sha256);
    if (!remoteMatchesPinnedArchive(remote, local) || !remoteSha256 || !(remote.size > 0)) {
      throw new Error(
        `运行时版本化对象已存在但内容不同，拒绝覆盖: ${local.file} ` +
          `(对象不是由当前 pin ${local.version}/${local.sha256.slice(0, 12)} 重打包而来)`,
      );
    }
    if (
      validRuntimeManifestAsset(existing, local.platformKey) &&
      existing.version === local.version &&
      normalizeExpectedSha256(existing.sha256) === remoteSha256 &&
      existing.size === remote.size
    ) {
      return { manifestAsset: existing, result: 'reused' };
    }
    return {
      manifestAsset: {
        version: local.version,
        file: local.file,
        sha256: remoteSha256,
        size: remote.size,
      },
      result: 'reused',
    };
  }

  const workDir = path.join(outputDir, `${definition.field}-${local.version}-${local.platformKey}`);
  fs.mkdirSync(outputDir, { recursive: true });
  let prepared;
  try {
    prepared = await prepareRepackedDirDistArchive(definition, local, workDir, { download, log });
    await storage.putFile(local.file, prepared.filePath, {
      metadata: {
        sha256: prepared.sha256,
        [PINNED_ARCHIVE_SHA256_METADATA_KEY]: local.sha256,
        'pinned-version': local.version,
      },
    });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  const verified = await storage.head(local.file);
  if (
    !verified ||
    verified.size !== prepared.size ||
    normalizeExpectedSha256(verified.metadata?.sha256) !== prepared.sha256 ||
    !remoteMatchesPinnedArchive(verified, local)
  ) {
    throw new Error(`RustFS ${definition.field} 上传后校验失败: ${local.file}`);
  }
  log(`  ${definition.field}: ${local.version} ${local.platformKey} -> ${local.file}`);
  return {
    manifestAsset: {
      version: local.version,
      file: local.file,
      sha256: prepared.sha256,
      size: prepared.size,
    },
    result: 'uploaded',
  };
}

export async function publishDirDistAssets(
  storage,
  localAssets,
  baseManifest,
  outputDir,
  {
    definitions = DIR_DIST_RUNTIME_DEFINITIONS,
    download = downloadToFileWithTimeout,
    log = console.log,
    runLimited = (fn) => fn(),
  } = {},
) {
  const manifestAssets = {};
  const results = {};
  await Promise.all(
    definitions.map((definition) =>
      runLimited(async () => {
        const local = localAssets[definition.field];
        if (!local) throw new Error(`缺少 ${definition.field} 待发布资产`);
        const existing = baseManifest?.[definition.field];
        const published = definition.repack
          ? await publishRepackedDirDistAsset(storage, definition, local, existing, outputDir, { download, log })
          : await publishForwardedDirDistAsset(storage, definition, local, existing, outputDir, { download, log });
        manifestAssets[definition.field] = published.manifestAsset;
        results[definition.field] = published.result;
      }),
    ),
  );

  return { manifestAssets: Object.freeze(manifestAssets), results: Object.freeze(results) };
}

