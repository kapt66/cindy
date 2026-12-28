import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { withMacNativeBuildCacheSync } from '../scripts/ci/macos-native-build-cache-core.mjs';

const source = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(source, '../package.json'));

export function ensureNodeGypHeaders() {
  const headers = path.join(
    os.homedir(),
    'Library/Caches/node-gyp',
    process.versions.node,
    'include/node',
  );
  if (!fs.existsSync(path.join(headers, 'node_api.h'))) {
    const rebuild = createRequire(require.resolve('@electron/rebuild'));
    execFileSync(
      process.execPath,
      [rebuild.resolve('node-gyp/bin/node-gyp.js'), 'install', '--ensure'],
      { stdio: 'inherit' },
    );
  }
  return headers;
}

export function buildMacAddon(input, output, arch, frameworks, extraInputs = []) {
  if (process.platform !== 'darwin') return;
  if (!['arm64', 'x64'].includes(arch)) throw new Error('Unsupported addon architecture');
  const compilerFlags = [
    'clang++',
    '-std=c++17',
    '-fobjc-arc',
    '-bundle',
    '-undefined',
    'dynamic_lookup',
    '-arch',
    arch === 'x64' ? 'x86_64' : 'arm64',
    '-mmacosx-version-min=12.0',
    ...frameworks.flatMap((name) => ['-framework', name]),
  ];
  withMacNativeBuildCacheSync(
    {
      targetId: `mac-addon-${path.basename(output, path.extname(output))}`,
      arch,
      deploymentTarget: '12.0',
      includeNodeVersion: true,
      compilerFlags,
      inputPaths: [input, ...extraInputs, fileURLToPath(import.meta.url)],
      outputs: [{ type: 'file', path: output, macho: true }],
    },
    () => {
      const headers = ensureNodeGypHeaders();
      fs.mkdirSync(path.dirname(output), { recursive: true });
      const temporary = `${output}.${process.pid}.tmp`;
      try {
        execFileSync(
          'xcrun',
          [
            ...compilerFlags,
            '-I',
            headers,
            input,
            '-o',
            temporary,
          ],
          { stdio: 'inherit' },
        );
        execFileSync('codesign', ['--force', '--sign', '-', temporary], { stdio: 'inherit' });
        fs.renameSync(temporary, output);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    },
  );
}
