import * as path from 'node:path';
import { build as viteBuild, loadConfigFromFile } from 'vite';
import mainConfigMod from '@electron-forge/plugin-vite/dist/config/vite.main.config.js';
import rendererConfigMod from '@electron-forge/plugin-vite/dist/config/vite.renderer.config.js';

const getForgeMainConfig = mainConfigMod.getConfig ?? mainConfigMod.default?.getConfig;
const getForgeRendererConfig = rendererConfigMod.getConfig ?? rendererConfigMod.default?.getConfig;

export async function executeIsolatedViteBuild(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Missing isolated Vite build payload');
  }
  const { projectDir, mode, isProd, target, pluginConfig, buildConfig, targetPlatform } = payload;
  if (typeof projectDir !== 'string' || !projectDir) {
    throw new Error('Isolated Vite build payload missing projectDir');
  }
  if (!buildConfig || typeof buildConfig.config !== 'string' || !buildConfig.config) {
    throw new Error('Isolated Vite build payload missing buildConfig.config');
  }

  const resolvedProjectDir = path.resolve(projectDir);
  if (path.resolve(process.cwd()) !== resolvedProjectDir) {
    process.chdir(resolvedProjectDir);
  }
  if (typeof targetPlatform === 'string' && targetPlatform) {
    process.env.ELECTRON_FORGE_PLATFORM = targetPlatform;
  }

  const configEnv = {
    command: isProd ? 'build' : 'serve',
    mode: mode || (isProd ? 'production' : 'development'),
    root: resolvedProjectDir,
    forgeConfig: pluginConfig,
    forgeConfigSelf: buildConfig,
  };

  const loaded = await loadConfigFromFile(configEnv, buildConfig.config);
  const userConfig = loaded?.config;

  if (target === 'main') {
    const resolvedConfig = getForgeMainConfig(configEnv, userConfig);
    await new Promise((resolve, reject) => {
      const { forgeViteBuild = viteBuild, ...viteConfig } = resolvedConfig;
      let settled = false;
      const finishResolve = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const buildDonePlugin = {
        name: '@electron-forge/plugin-vite:build-done',
        buildEnd(err) {
          if (err instanceof Error) {
            finishReject(err);
          }
        },
        closeBundle() {
          finishResolve();
        },
      };
      Promise.resolve(
        forgeViteBuild({
          configFile: false,
          logLevel: 'error',
          ...viteConfig,
          plugins: [buildDonePlugin, ...(viteConfig.plugins ?? [])],
          clearScreen: false,
        }),
      ).catch(finishReject);
    });
    return;
  }

  if (target === 'renderer') {
    const resolvedConfig = getForgeRendererConfig(configEnv, userConfig);
    await viteBuild({
      configFile: false,
      logLevel: 'error',
      ...resolvedConfig,
    });
    return;
  }

  throw new Error(`Unsupported isolated Vite target: ${String(target)}`);
}

if (typeof process.send === 'function') {
  process.once('message', (payload) => {
    void executeIsolatedViteBuild(payload)
      .then(() => {
        process.send?.({ ok: true }, () => {
          process.exit(0);
        });
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        const stack = error instanceof Error ? error.stack : undefined;
        process.send?.({ ok: false, message, stack }, () => {
          process.exit(1);
        });
      });
  });
}
