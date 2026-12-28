import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { ensureNodeGypHeaders } from '../build-mac-addon.mjs';
import { withMacNativeBuildCacheSync } from '../../scripts/ci/macos-native-build-cache-core.mjs';

const source = path.dirname(fileURLToPath(import.meta.url));
export function buildDesktopBlur(output, arch = process.arch) {
  if (process.platform !== 'darwin') return;
  if (!['arm64', 'x64'].includes(arch)) throw new Error('Unsupported desktop-blur architecture');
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
    '-framework',
    'Cocoa',
    '-framework',
    'CoreGraphics',
    '-framework',
    'QuartzCore',
  ];
  withMacNativeBuildCacheSync(
    {
      targetId: 'desktop-blur-addon',
      arch,
      deploymentTarget: '12.0',
      includeNodeVersion: true,
      compilerFlags,
      inputPaths: [
        path.join(source, 'desktop-blur.mm'),
        path.join(source, 'away-mask.h'),
        fileURLToPath(import.meta.url),
      ],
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
            path.join(source, 'desktop-blur.mm'),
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
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildDesktopBlur(
    process.argv[2] || path.join(source, '../../resources/tools/desktop-blur/cindy-desktop-blur.node'),
    process.argv[3],
  );
}
