import fs from 'node:fs';
import path from 'node:path';

function toPosix(relativePath) {
  return relativePath.split(path.sep).join('/');
}

export function listUnpackedFiles(root) {
  const files = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(absolute, nextPrefix);
      else if (entry.isFile()) files.push(nextPrefix);
    }
  };
  walk(root, '');
  return files;
}

export function requiredUnpackedMatchers(platform, arch) {
  const platformName = platform === 'win32' ? 'win' : platform;
  const matchers = [];

  if (platform === 'win32') {
    matchers.push({
      id: 'sharp-libvips',
      description: `node_modules/@img/sharp-win32-${arch}/lib/libvips*.dll`,
      test: (file) => new RegExp(`^node_modules/@img/sharp-win32-${arch}/lib/libvips[^/]*\\.dll$`).test(file),
    });
  } else {
    const libvipsPackage =
      platform === 'darwin' ? `sharp-libvips-darwin-${arch}` : `sharp-libvips-linux(musl)?-${arch}`;
    const libvipsHint = platform === 'darwin' ? `sharp-libvips-darwin-${arch}` : `sharp-libvips-linux[musl]-${arch}`;
    matchers.push({
      id: 'sharp-libvips',
      description: `node_modules/@img/${libvipsHint}/lib/libvips-cpp*`,
      test: (file) => new RegExp(`^node_modules/@img/${libvipsPackage}/lib/libvips-cpp[^/]*$`).test(file),
    });
  }

  matchers.push({
    id: 'node-pty-runtime',
    description:
      platform === 'win32'
        ? 'node_modules/node-pty/**/{conpty.dll,winpty-agent.exe}'
        : `node_modules/node-pty/**/spawn-helper`,
    test: (file) => {
      if (!file.startsWith('node_modules/node-pty/')) return false;
      if (platform === 'win32') return /(^|\/)(conpty\.dll|winpty-agent\.exe)$/.test(file);
      return file.endsWith('/spawn-helper');
    },
  });

  if (platform === 'win32') {
    matchers.push({
      id: 'loudness-win-helper',
      description: 'node_modules/loudness/impl/windows/adjust_get_current_system_volume_vista_plus.exe',
      test: (file) => file === 'node_modules/loudness/impl/windows/adjust_get_current_system_volume_vista_plus.exe',
    });
  }

  matchers.push({
    id: 'sherpa-onnx-runtime',
    description: `node_modules/sherpa-onnx-${platformName}-${arch}/**/*.{dll,dylib,so}`,
    test: (file) => {
      if (!file.startsWith(`node_modules/sherpa-onnx-${platformName}-${arch}/`)) return false;
      if (platform === 'win32') return file.endsWith('.dll');
      if (platform === 'darwin') return file.endsWith('.dylib');
      return /\.so(\.[^/]+)?$/.test(file);
    },
  });

  const sqliteVecExtension = platform === 'win32' ? 'dll' : platform === 'darwin' ? 'dylib' : 'so';
  matchers.push({
    id: 'sqlite-vec',
    description: `native/sqlite-vec/${platform}-${arch}/vec0.${sqliteVecExtension}`,
    test: (file) => file === `native/sqlite-vec/${platform}-${arch}/vec0.${sqliteVecExtension}`,
  });

  return matchers;
}

export function findMissingUnpackedMatchers(unpackedRoot, platform, arch) {
  const files = listUnpackedFiles(unpackedRoot);
  return requiredUnpackedMatchers(platform, arch).filter((matcher) => !files.some((file) => matcher.test(file)));
}

export function assertNativeRuntimeUnpacked({ unpackedRoot, platform, arch }) {
  if (!fs.existsSync(unpackedRoot)) {
    throw new Error(
      `packaged app is missing app.asar.unpacked/ (expected at ${unpackedRoot}); ` +
        'native runtime binaries would be trapped inside app.asar and dlopen/spawn would fail at startup',
    );
  }
  const missing = findMissingUnpackedMatchers(unpackedRoot, platform, arch);
  if (missing.length === 0) {
    console.log(
      `    verified unpacked native runtime binaries for ${platform}-${arch} in ${path.relative(process.cwd(), unpackedRoot) || unpackedRoot}`,
    );
    return;
  }
  const details = missing.map((matcher) => `  - ${matcher.id}: expected ${matcher.description}`).join('\n');
  throw new Error(
    `packaged app is missing ${missing.length} unpacked native runtime entr${missing.length === 1 ? 'y' : 'ies'} ` +
      `for ${platform}-${arch}:\n${details}\n` +
      'These files are still inside app.asar, so the packaged app fails at startup ' +
      '(ERR_DLOPEN_FAILED / spawn ENOENT). Check that packagerConfig.asar.unpack still matches and that ' +
      'packagerConfig.tmpdir does not point at a directory whose name starts with "." ' +
      "(minimatch's ** does not cross dot segments, which silently disables every unpack rule).",
  );
}
