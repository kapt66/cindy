import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serializeCiVitePackaging } from './forge-ci-vite';
import {
  VITE_BUILD_CACHE_DIR_ENV,
  VITE_BUILD_CACHE_ENABLE_ENV,
  checkCleanViteBuildTree,
  evaluateForgeViteCache,
  pruneForgeViteCache,
  storeForgeViteCache,
  tryRestoreForgeViteCache,
} from './forge-vite-cache';

let tempRoot = '';

beforeAll(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-forge-vite-cache-'));
});

afterAll(() => {
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

const SILENT_LOGGER = {
  log: () => {},
  warn: () => {},
};

const HEAD_SHA = 'a'.repeat(40);

function createFixtureRepo(name) {
  const repoRoot = fs.mkdtempSync(path.join(tempRoot, `${name}-`));
  const desktopRoot = path.join(repoRoot, 'apps', 'desktop');
  const configDir = path.join(repoRoot, 'config');
  fs.mkdirSync(desktopRoot, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8');
  fs.writeFileSync(
    path.join(configDir, 'endpoint.json'),
    JSON.stringify({ schemaVersion: 1, cdnBaseUrl: 'https://cdn-cn.example.com' }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(configDir, 'endpoint.global.json'),
    JSON.stringify({ schemaVersion: 1, cdnBaseUrl: 'https://cdn-global.example.com' }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(configDir, 'endpoint.dev.json'),
    JSON.stringify({ schemaVersion: 1, cdnBaseUrl: 'https://cdn-dev.example.com' }),
    'utf8',
  );
  const pkgJson = JSON.stringify({
    name: 'desktop',
    version: '1.0.0',
    main: '.vite/build/index.js',
    dependencies: { electron: '35.0.0' },
  });
  fs.writeFileSync(path.join(desktopRoot, 'package.json'), pkgJson, 'utf8');
  return { repoRoot, desktopRoot, pkgJson };
}

function writeCompleteViteOutput(baseDir, marker = 'v1') {
  fs.mkdirSync(path.join(baseDir, 'build', 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(baseDir, 'build', 'i18n-locales'), { recursive: true });
  fs.mkdirSync(path.join(baseDir, 'renderer', 'main_window', 'pdfjs'), { recursive: true });
  fs.mkdirSync(path.join(baseDir, 'renderer', 'desktop_capture'), { recursive: true });
  fs.writeFileSync(path.join(baseDir, 'build', 'index.js'), `console.log("${marker}");`, 'utf8');
  fs.writeFileSync(path.join(baseDir, 'build', 'preload.js'), `exports.v = "${marker}";`, 'utf8');
  fs.writeFileSync(path.join(baseDir, 'build', 'catalog', 'provider-models.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(baseDir, 'build', 'i18n-locales', 'zh-CN.json.gz'), 'gz', 'utf8');
  fs.writeFileSync(
    path.join(baseDir, 'renderer', 'main_window', 'index.html'),
    `<html>${marker}</html>`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(baseDir, 'renderer', 'desktop_capture', 'index.html'),
    `<html>capture-${marker}</html>`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(baseDir, 'renderer', 'main_window', 'pdfjs', 'pdf.worker.mjs'),
    'export {};',
    'utf8',
  );
}

function makeGitDeps({ commit = HEAD_SHA, status = '', headPkgJson, diskPkgJson }) {
  return {
    git: (args) => {
      if (args[0] === 'rev-parse') return `${commit}\n`;
      if (args[0] === 'status') return status;
      if (args[0] === 'show' && args[1] === 'HEAD:apps/desktop/package.json') return headPkgJson;
      throw new Error(`Unexpected git args: ${args.join(' ')}`);
    },
    readPackage: () => diskPkgJson ?? headPkgJson,
  };
}

describe('forge-vite-cache', () => {
  it('shares cache across darwin-x64 and darwin-arm64 while isolating darwin vs win32, CINDY_AUTH_REGION, and VITE_* env', () => {
    const { repoRoot, desktopRoot, pkgJson } = createFixtureRepo('cross-arch');
    const cacheDir = path.join(repoRoot, 'vite-cache');
    const gitDeps = makeGitDeps({ headPkgJson: pkgJson });

    const baseOpts = {
      cacheDir,
      desktopRoot,
      repoRoot,
      isProd: true,
      serialCiVite: false,
      nodeVersion: '22.14.0',
      viteVersion: '6.2.0',
      gitDeps,
      logger: SILENT_LOGGER,
    };

    const darwinX64 = evaluateForgeViteCache({
      ...baseOpts,
      platform: 'darwin',
      env: {
        [VITE_BUILD_CACHE_DIR_ENV]: cacheDir,
        CINDY_AUTH_REGION: 'cn',
        ELECTRON_FORGE_ARCH: 'x64',
        TRIAGE_BOT_TOKEN: 'secret-token-value',
      },
    });
    const darwinArm64 = evaluateForgeViteCache({
      ...baseOpts,
      platform: 'darwin',
      env: {
        [VITE_BUILD_CACHE_DIR_ENV]: cacheDir,
        CINDY_AUTH_REGION: 'cn',
        ELECTRON_FORGE_ARCH: 'arm64',
        TRIAGE_BOT_TOKEN: 'secret-token-value',
      },
    });
    expect(darwinX64.eligible).toBe(true);
    expect(darwinArm64.eligible).toBe(true);
    expect(darwinX64.descriptor.key).toBe(darwinArm64.descriptor.key);

    const win32Build = evaluateForgeViteCache({
      ...baseOpts,
      platform: 'win32',
      env: {
        [VITE_BUILD_CACHE_DIR_ENV]: cacheDir,
        CINDY_AUTH_REGION: 'cn',
        TRIAGE_BOT_TOKEN: 'secret-token-value',
      },
    });
    expect(win32Build.eligible).toBe(true);
    expect(win32Build.descriptor.key).not.toBe(darwinX64.descriptor.key);

    const globalRegion = evaluateForgeViteCache({
      ...baseOpts,
      platform: 'darwin',
      env: {
        [VITE_BUILD_CACHE_DIR_ENV]: cacheDir,
        CINDY_AUTH_REGION: 'global',
        TRIAGE_BOT_TOKEN: 'secret-token-value',
      },
    });
    expect(globalRegion.eligible).toBe(true);
    expect(globalRegion.descriptor.key).not.toBe(darwinX64.descriptor.key);

    const changedViteVar = evaluateForgeViteCache({
      ...baseOpts,
      platform: 'darwin',
      env: {
        [VITE_BUILD_CACHE_DIR_ENV]: cacheDir,
        CINDY_AUTH_REGION: 'cn',
        TRIAGE_BOT_TOKEN: 'secret-token-value',
        VITE_CUSTOM_FLAG: '1',
      },
    });
    expect(changedViteVar.eligible).toBe(true);
    expect(changedViteVar.descriptor.key).not.toBe(darwinX64.descriptor.key);

    const fixtureViteDir = path.join(desktopRoot, '.vite');
    writeCompleteViteOutput(fixtureViteDir, 'darwin-x64-built');
    expect(
      storeForgeViteCache(fixtureViteDir, darwinX64.descriptor, { logger: SILENT_LOGGER }),
    ).toBe(true);

    const manifestRaw = fs.readFileSync(path.join(darwinX64.descriptor.entryDir, 'manifest.json'), 'utf8');
    expect(manifestRaw).not.toContain('secret-token-value');

    fs.rmSync(fixtureViteDir, { recursive: true, force: true });
    expect(
      tryRestoreForgeViteCache(fixtureViteDir, darwinArm64.descriptor, { logger: SILENT_LOGGER }),
    ).toBe(true);
    expect(fs.readFileSync(path.join(fixtureViteDir, 'build', 'index.js'), 'utf8')).toContain(
      'darwin-x64-built',
    );
  });

  it('treats apps/desktop/package.json version-only edit as clean but bypasses non-version edits and CINDY_FORGE_HANDOVER', () => {
    const { repoRoot, desktopRoot, pkgJson } = createFixtureRepo('pkg-clean');
    const cacheDir = path.join(repoRoot, 'vite-cache');

    const versionOnlyPkg = JSON.stringify({
      name: 'desktop',
      version: '1.0.1-canary.5',
      main: '.vite/build/index.js',
      dependencies: { electron: '35.0.0' },
    });
    const cleanCheck = checkCleanViteBuildTree(
      repoRoot,
      desktopRoot,
      makeGitDeps({
        status: ' M apps/desktop/package.json\0',
        headPkgJson: pkgJson,
        diskPkgJson: versionOnlyPkg,
      }),
    );
    expect(cleanCheck).toEqual({ clean: true, commit: HEAD_SHA });

    const depsChangedPkg = JSON.stringify({
      name: 'desktop',
      version: '1.0.1-canary.5',
      main: '.vite/build/index.js',
      dependencies: { electron: '36.0.0' },
    });
    const dirtyCheck = checkCleanViteBuildTree(
      repoRoot,
      desktopRoot,
      makeGitDeps({
        status: ' M apps/desktop/package.json\0',
        headPkgJson: pkgJson,
        diskPkgJson: depsChangedPkg,
      }),
    );
    expect(dirtyCheck.clean).toBe(false);

    const handoverEval = evaluateForgeViteCache({
      cacheDir,
      desktopRoot,
      repoRoot,
      platform: 'darwin',
      isProd: true,
      env: {
        [VITE_BUILD_CACHE_DIR_ENV]: cacheDir,
        CINDY_FORGE_HANDOVER: '/tmp/handover.json',
      },
      gitDeps: makeGitDeps({ headPkgJson: pkgJson }),
      logger: SILENT_LOGGER,
    });
    expect(handoverEval).toEqual({ eligible: false, reason: 'managed-handover' });

    const disabledEval = evaluateForgeViteCache({
      cacheDir,
      desktopRoot,
      repoRoot,
      platform: 'darwin',
      isProd: true,
      env: {
        [VITE_BUILD_CACHE_DIR_ENV]: cacheDir,
        [VITE_BUILD_CACHE_ENABLE_ENV]: '0',
      },
      gitDeps: makeGitDeps({ headPkgJson: pkgJson }),
      logger: SILENT_LOGGER,
    });
    expect(disabledEval).toEqual({ eligible: false, reason: 'disabled' });
  });

  it('evicts tampered cache entries and prunes oldest entries by maxEntries / maxBytes', () => {
    const { repoRoot, desktopRoot, pkgJson } = createFixtureRepo('tamper-lru');
    const cacheDir = path.join(repoRoot, 'vite-cache');
    const viteDir = path.join(desktopRoot, '.vite');

    const warnings = [];
    const logger = { log: () => {}, warn: (msg) => warnings.push(msg) };

    const entries = [];
    for (let index = 1; index <= 5; index += 1) {
      const evalRes = evaluateForgeViteCache({
        cacheDir,
        desktopRoot,
        repoRoot,
        platform: 'darwin',
        isProd: true,
        env: {
          [VITE_BUILD_CACHE_DIR_ENV]: cacheDir,
          VITE_TEST_SLOT: String(index),
        },
        gitDeps: makeGitDeps({ headPkgJson: pkgJson }),
        logger,
      });
      expect(evalRes.eligible).toBe(true);
      writeCompleteViteOutput(viteDir, `slot-${index}`);
      expect(
        storeForgeViteCache(viteDir, evalRes.descriptor, { maxEntries: 4, logger }),
      ).toBe(true);
      const ts = new Date(1_700_000_000_000 + index * 10_000);
      fs.utimesSync(evalRes.descriptor.entryDir, ts, ts);
      entries.push(evalRes.descriptor);
    }

    pruneForgeViteCache(cacheDir, { maxEntries: 3, protectedEntryDir: entries[4].entryDir });
    expect(fs.existsSync(entries[0].entryDir)).toBe(false);
    expect(fs.existsSync(entries[1].entryDir)).toBe(false);
    expect(fs.existsSync(entries[4].entryDir)).toBe(true);

    const latestIndex = path.join(entries[4].entryDir, 'payload', 'build', 'index.js');
    fs.writeFileSync(latestIndex, 'tampered-bytes', 'utf8');
    expect(tryRestoreForgeViteCache(viteDir, entries[4], { logger })).toBe(false);
    expect(fs.existsSync(entries[4].entryDir)).toBe(false);
    expect(warnings.some((w) => w.includes('corrupt payload file'))).toBe(true);
  });

  it('integrates with serializeCiVitePackaging preserving plugin.isProd = true and __hookName on cache hit', async () => {
    const { repoRoot, desktopRoot, pkgJson } = createFixtureRepo('plugin-integration');
    const cacheDir = path.join(repoRoot, 'vite-cache');
    const gitDeps = makeGitDeps({ headPkgJson: pkgJson });

    const runListr = async (tasks, options = {}) => {
      if (options.concurrent === false) {
        for (const entry of tasks) {
          const nested = await entry.task(null, { newListr: runListr });
          if (nested) await nested;
        }
        return;
      }
      await Promise.all(
        tasks.map(async (entry) => {
          const nested = await entry.task(null, { newListr: runListr });
          if (nested) await nested;
        }),
      );
    };

    const buildCounts = { main: 0, renderer: 0 };
    const createPlugin = () => {
      const plugin = new VitePlugin({ concurrent: true, build: [], renderer: [] });
      plugin.setDirectories(desktopRoot);
      plugin.build = async (subtask) =>
        subtask?.newListr(
          [
            {
              title: 'main',
              task: async () => {
                buildCounts.main += 1;
                writeCompleteViteOutput(path.join(desktopRoot, '.vite'), 'built-once');
              },
            },
          ],
          { concurrent: true },
        );
      plugin.buildRenderer = async (subtask) =>
        subtask?.newListr(
          [
            {
              title: 'renderer',
              task: async () => {
                buildCounts.renderer += 1;
              },
            },
          ],
          { concurrent: true },
        );
      return plugin;
    };

    const viteCacheOptions = {
      cacheDir,
      desktopRoot,
      repoRoot,
      platform: 'darwin',
      isProd: true,
      env: { [VITE_BUILD_CACHE_DIR_ENV]: cacheDir, CINDY_AUTH_REGION: 'cn' },
      gitDeps,
      logger: SILENT_LOGGER,
    };

    const plugin1 = createPlugin();
    const originalHookName = Reflect.get(plugin1.getHooks().prePackage[0], '__hookName');
    serializeCiVitePackaging(plugin1, false, {
      env: viteCacheOptions.env,
      platform: 'darwin',
      isProd: true,
      viteCache: viteCacheOptions,
    });
    const hook1 = plugin1.getHooks().prePackage[0];
    expect(Reflect.get(hook1, '__hookName')).toBe(originalHookName);

    const listr1 = await Reflect.apply(hook1, { newListr: runListr }, []);
    if (listr1) await listr1;
    expect(buildCounts).toEqual({ main: 1, renderer: 1 });
    expect(plugin1.isProd).toBe(true);

    fs.rmSync(path.join(desktopRoot, '.vite'), { recursive: true, force: true });

    const plugin2 = createPlugin();
    expect(plugin2.isProd).toBe(false);
    serializeCiVitePackaging(plugin2, false, {
      env: viteCacheOptions.env,
      platform: 'darwin',
      isProd: true,
      viteCache: viteCacheOptions,
    });
    const hook2 = plugin2.getHooks().prePackage[0];
    expect(Reflect.get(hook2, '__hookName')).toBe(originalHookName);

    const listr2 = await Reflect.apply(hook2, { newListr: runListr }, []);
    if (listr2) await listr2;
    expect(buildCounts).toEqual({ main: 1, renderer: 1 });
    expect(plugin2.isProd).toBe(true);
    const fixtureRestoredIndex = path.join(desktopRoot, '.vite', 'build', 'index.js');
    expect(fs.readFileSync(fixtureRestoredIndex, 'utf8')).toContain('built-once');
  });
});
