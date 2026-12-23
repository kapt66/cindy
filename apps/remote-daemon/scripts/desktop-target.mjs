import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const NODE_SEA_FUSE_SENTINEL = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const MACOS_EBADARCH_ERRNO = -86;

export function isNonExecutableArchError(error) {
  const errno = error && typeof error === 'object' ? error.errno : undefined;
  const code = error && typeof error === 'object' ? error.code : undefined;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    errno === MACOS_EBADARCH_ERRNO ||
    code === 'EBADARCH' ||
    code === 'ENOEXEC' ||
    code === `Unknown system error ${MACOS_EBADARCH_ERRNO}` ||
    /bad cpu type|EBADARCH|ENOEXEC|Unknown system error -86\b/i.test(message)
  );
}

export function desktopDaemonTarget(root, platform, arch, bundleId) {
  const base = path.join(root, 'dist', 'release');
  if (platform !== 'darwin') {
    if (arch !== process.arch) throw new Error('Cross builds require a matching CINDY_REMOTE_DAEMON_RELEASE_DIR');
    return { releaseBase: base, args: [] };
  }
  if (!['arm64', 'x64'].includes(arch)) throw new Error('Invalid Darwin target');
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(bundleId)) throw new Error('Invalid Darwin bundle ID');
  return {
    releaseBase: path.join(base, `darwin-${arch}`, bundleId),
    args: [`--desktop-arch=${arch}`],
  };
}

/**
 * @param {string} arch
 * @param {Record<string, string | undefined>} [env]
 * @param {(file: string, args: string[], options: { encoding: 'utf8', timeout: number }) => string} [run]
 * @param {(file: string) => Buffer} [readFile]
 */
export function macDaemonNode(
  arch,
  env = process.env,
  run = execFileSync,
  readFile = fs.readFileSync,
) {
  if (arch === process.arch) return process.execPath;
  const key = `CINDY_REMOTE_DAEMON_${arch.toUpperCase()}_NODE`;
  const binary = env[key]?.trim();
  if (!binary || !path.isAbsolute(binary)) throw new Error(`Set ${key} to an absolute Node path for darwin-${arch}`);
  try {
    const actual = run(binary, ['-p', 'process.platform + ":" + process.arch + ":" + process.version'], {
      encoding: 'utf8', timeout: 15000,
    }).trim();
    if (actual !== `darwin:${arch}:${process.version}`) throw new Error(`Wrong ${key} runtime: ${actual}`);
    return binary;
  } catch (error) {
    if (!isNonExecutableArchError(error)) throw error;
    const lipoArch = arch === 'x64' ? 'x86_64' : arch;
    run('xcrun', ['lipo', binary, '-verify_arch', lipoArch], { encoding: 'utf8', timeout: 15000 });
    const bytes = readFile(binary);
    if (!bytes.includes(Buffer.from(NODE_SEA_FUSE_SENTINEL))) {
      throw new Error(`Wrong ${key} runtime: missing SEA fuse sentinel`);
    }
    if (!bytes.includes(Buffer.from(`${process.version}\0`))) {
      throw new Error(`Wrong ${key} runtime: version ${process.version} not found in binary`);
    }
    return binary;
  }
}
