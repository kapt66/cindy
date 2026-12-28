#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadDotenv } from './ci/lib.mjs';
import {
  assertPublishVersionOrder,
  buildCanaryManifest,
  buildPublishedEndpointManifest,
  createConcurrencyLimiter,
  manifestKey,
  putImmutableArtifact,
  readStoredManifest,
  resolvePublishUploadConcurrency,
  validateBuildInfoAsync,
  verifyCdnText,
  verifyCdnManifest,
} from './ci/release-lib.mjs';
import { createMekaReleaseStorage } from './ci/release-storage.mjs';
import { resolveMekaS3Config } from './ci/release-regions.mjs';
import {
  DIR_DIST_RUNTIME_DEFINITIONS,
  RELEASE_RUNTIME_DEFINITIONS,
  assertRuntimeManifestAssets,
  collectLocalRuntimeAssetsAsync,
  collectPinnedDirDistAssets,
  publishDirDistAssets,
  publishRuntimeAssets,
} from './ci/runtime-release.mjs';
import { ensurePublishedRuntimes } from '../../../scripts/ensure-agent-binaries.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ENDPOINT_MANIFEST_FILE_BY_REGION = Object.freeze({
  cn: 'endpoint.json',
  global: 'endpoint.global.json',
  dev: 'endpoint.dev.json',
});

function endpointManifestPath(region, projectRoot = PROJECT_ROOT) {
  const fileName = ENDPOINT_MANIFEST_FILE_BY_REGION[region];
  if (!fileName) throw new Error(`不支持的 endpoint manifest region: ${region}`);
  return path.join(projectRoot, 'config', fileName);
}

export function parsePublishArgs(argv) {
  const result = {
    buildInfo: '',
    execute: false,
    releaseNotesFile: '',
    requireRelogin: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--build-info' && argv[i + 1]) result.buildInfo = argv[++i];
    else if (arg === '--release-notes-file' && argv[i + 1]) result.releaseNotesFile = argv[++i];
    else if (arg === '--require-relogin') result.requireRelogin = true;
    else if (arg === '--execute') result.execute = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  if (!result.buildInfo) throw new Error('必须提供 --build-info <path>');
  return result;
}

export async function prepareDesktopPublish(
  args,
  {
    skipEnsureRuntimes = false,
    ensureRuntimesImpl = ensurePublishedRuntimes,
    projectRoot = PROJECT_ROOT,
    log = console.log,
  } = {},
) {
  const release = await validateBuildInfoAsync(args.buildInfo);
  if (!skipEnsureRuntimes) {
    await ensureRuntimesImpl(release.platformKey);
  }
  const localRuntimeAssets = await collectLocalRuntimeAssetsAsync(release.platformKey, { projectRoot });
  const dirDistAssets = collectPinnedDirDistAssets(release.platformKey, { projectRoot });
  const endpointManifestText = buildPublishedEndpointManifest(
    fs.readFileSync(endpointManifestPath(release.region, projectRoot), 'utf8'),
  );
  const releaseNotes = args.releaseNotesFile
    ? fs.readFileSync(path.resolve(args.releaseNotesFile), 'utf8').trim()
    : undefined;

  const installerKey = `app/${release.platformKey}/${release.installer.name}`;
  const hotfixKey = `hotfix/${release.platformKey}/${release.hotfix.name}`;
  const canaryKey = manifestKey(release.platformKey, 'canary');
  log(`Cindy Meka ${release.version} (${release.region}/${release.platformKey})`);
  log(`  installer -> ${installerKey}`);
  log(`  hotfix    -> ${hotfixKey}`);
  log('  endpoints -> endpoint.json');
  log(`  manifest  -> ${canaryKey}`);
  log(
    `  runtimes  -> Claude ${localRuntimeAssets.claudeCode.version}, ` +
      `Codex ${localRuntimeAssets.codex.version}, ` +
      `ripgrep ${localRuntimeAssets.ripgrep.version}`,
  );
  log(
    `  codex 目录分发 -> codexPackage ${dirDistAssets.codexPackage.version} ` +
      `(${dirDistAssets.codexPackage.file})`,
  );
  log(
    `  pi 目录分发    -> pi ${dirDistAssets.pi.version} (${dirDistAssets.pi.file})`,
  );

  return {
    args,
    release,
    localRuntimeAssets,
    dirDistAssets,
    endpointManifestText,
    releaseNotes,
    installerKey,
    hotfixKey,
    canaryKey,
  };
}

export async function executeDesktopPublish(
  prepared,
  {
    storage: injectedStorage,
    env = process.env,
    uploadConcurrency,
    verifyCdnTextImpl = verifyCdnText,
    verifyCdnManifestImpl = verifyCdnManifest,
    download,
    log = console.log,
  } = {},
) {
  const {
    args,
    release,
    localRuntimeAssets,
    dirDistAssets,
    endpointManifestText,
    releaseNotes,
    installerKey,
    hotfixKey,
    canaryKey,
  } = prepared;
  const storage = injectedStorage ?? createMekaReleaseStorage(resolveMekaS3Config(release.region));
  const [canary, stable] = await Promise.all([
    readStoredManifest(storage, release.platformKey, 'canary'),
    readStoredManifest(storage, release.platformKey, 'stable'),
  ]);
  assertPublishVersionOrder(release.version, canary?.json, stable?.json);

  const baseManifest = canary?.json ?? stable?.json;
  const runtimeOutputDir = path.join(path.dirname(release.buildInfoPath), 'runtime');
  const concurrency = uploadConcurrency ?? resolvePublishUploadConcurrency(env);
  const runLimited = createConcurrencyLimiter(concurrency);

  const [runtime, dirDist, installerResult, hotfixResult] = await Promise.all([
    publishRuntimeAssets(
      storage,
      localRuntimeAssets,
      baseManifest,
      runtimeOutputDir,
      { runLimited },
    ),
    publishDirDistAssets(
      storage,
      dirDistAssets,
      baseManifest,
      runtimeOutputDir,
      {
        runLimited,
        ...(download ? { download } : {}),
        log,
      },
    ),
    runLimited(() => putImmutableArtifact(storage, installerKey, release.installer)),
    runLimited(() => putImmutableArtifact(storage, hotfixKey, release.hotfix)),
  ]);

  const manifest = buildCanaryManifest(baseManifest, release, {
    releaseNotes,
    requireRelogin: args.requireRelogin,
    runtimeAssets: { ...runtime.manifestAssets, ...dirDist.manifestAssets },
  });
  assertRuntimeManifestAssets(manifest, release.platformKey, {
    definitions: RELEASE_RUNTIME_DEFINITIONS,
  });
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const localManifestPath = path.join(path.dirname(release.buildInfoPath), canaryKey);
  fs.writeFileSync(localManifestPath, manifestText);

  await storage.putText('endpoint.json', endpointManifestText);
  await verifyCdnTextImpl(storage, 'endpoint.json', endpointManifestText);
  await storage.putText(canaryKey, manifestText, {
    metadata: { version: release.version },
  });
  await verifyCdnManifestImpl(storage, release.platformKey, 'canary', manifestText);

  log('\nCanary 发布完成：');
  log(`  installer: ${installerResult.reused ? 'reused' : 'uploaded'}`);
  log(`  hotfix:    ${hotfixResult.reused ? 'reused' : 'uploaded'}`);
  log(`  claude:    ${runtime.results.claudeCode}`);
  log(`  codex:     ${runtime.results.codex}`);
  log(`  ripgrep:   ${runtime.results.ripgrep}`);
  log(`  codexPackage: ${dirDist.results.codexPackage}`);
  log(`  pi:           ${dirDist.results.pi}`);
  log(`  installer: ${storage.cdnUrl(installerKey)}`);
  log(`  hotfix:    ${storage.cdnUrl(hotfixKey)}`);
  log(`  endpoints: ${storage.cdnUrl('endpoint.json')}`);
  log(`  manifest:  ${storage.cdnUrl(canaryKey)}`);
  log('下一步先做 canary 升级验收，再运行 release:promote。');

  return {
    installerResult,
    hotfixResult,
    runtime,
    dirDist,
    manifest,
    manifestText,
    localManifestPath,
  };
}

async function main() {
  loadDotenv(undefined, { refreshReleaseConfig: false });
  const args = parsePublishArgs(process.argv.slice(2));
  const prepared = await prepareDesktopPublish(args);
  if (!args.execute) {
    console.log('\n本地校验通过；未写入 RustFS。确认后追加 --execute。');
    return;
  }
  await executeDesktopPublish(prepared);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
