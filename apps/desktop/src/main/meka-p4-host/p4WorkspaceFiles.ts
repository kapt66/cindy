import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { relativeFile, type FileDigests } from './p4Guards.js';

export function pathKey(value: string) {
  const normalized = path.normalize(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function containsPath(root: string, target: string) {
  root = pathKey(root);
  target = pathKey(target);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return target === root || target.startsWith(prefix);
}
export function sameObject(expected: BigIntStats, actual: BigIntStats) {
  return expected.ino !== 0n && expected.ino === actual.ino && expected.dev === actual.dev;
}
function sameVersion(expected: BigIntStats, actual: BigIntStats) {
  return sameObject(expected, actual) && expected.size === actual.size &&
    expected.mtimeNs === actual.mtimeNs && expected.ctimeNs === actual.ctimeNs;
}
function identity(name: string) {
  return lstat(name, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}
export async function workspaceDirectory(directory: string, authorizedRoot?: string) {
  if (!path.isAbsolute(directory)) throw new Error('Absolute workspace directory required');
  const dir = await realpath(directory);
  const info = await identity(dir);
  if (!info?.isDirectory() || !info.ino || dir.includes('...') || dir.includes('*')) throw new Error('Invalid workspace directory');
  if (authorizedRoot && !containsPath(authorizedRoot, dir)) throw new Error('Directory outside authorized workspace');
  return dir;
}

export async function bindWorkspace(directory: string, authorizedRoot?: string) {
  const root = await workspaceDirectory(directory, authorizedRoot);
  const expectedRoot = await lstat(root, { bigint: true });
  async function assertRoot() {
    const current = await lstat(root, { bigint: true });
    if (!current.isDirectory() || !sameObject(expectedRoot, current) || pathKey(await realpath(root)) !== pathKey(root)) {
      throw new Error('Workspace directory changed');
    }
  }

  async function snapshot(file: string) {
    await assertRoot();
    const names = relativeFile(file).split('/');
    let disk = root;
    const parts: { name: string; info: BigIntStats | null }[] = [];
    for (const [index, name] of names.entries()) {
      disk = path.join(disk, name);
      const info = await identity(disk);
      if (info && (!info.ino || pathKey(await realpath(disk)) !== pathKey(disk) ||
        (index === names.length - 1 ? !info.isFile() || info.nlink !== 1n : !info.isDirectory()))) {
        throw new Error('Unsafe workspace path: ' + file);
      }
      parts.push({ name: disk, info });
    }
    return { disk, parts, leaf: parts.at(-1)!.info };
  }

  async function withFile<T>(file: string, read: (handle: FileHandle, info: BigIntStats) => Promise<T>): Promise<T | null> {
    const before = await snapshot(file);
    async function verify() {
      const after = await snapshot(file);
      if (before.parts.some(({ info }, index) => {
        const current = after.parts[index].info;
        return info && current ? !sameObject(info, current) : info !== current;
      })) throw new Error('Workspace path identity changed: ' + file);
    }
    if (!before.leaf) { await verify(); return null; }
    const handle = await open(before.disk, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile() || !sameVersion(before.leaf, info)) throw new Error('Workspace file identity changed: ' + file);
      await verify();
      const result = await read(handle, info);
      if (!sameVersion(info, await handle.stat({ bigint: true }))) throw new Error('Workspace file changed during read: ' + file);
      await verify();
      return result;
    } finally { await handle.close(); }
  }

  async function digest(file: string, backup?: FileHandle) {
    return withFile(file, async (handle, info) => {
      const sha = createHash('sha256');
      await readBounded(handle, info, async bytes => {
        sha.update(bytes);
        if (backup) {
          let offset = 0;
          while (offset < bytes.length) {
            const { bytesWritten } = await backup.write(bytes, offset, bytes.length - offset);
            if (!bytesWritten) throw new Error('Backup write interrupted');
            offset += bytesWritten;
          }
        }
      });
      return sha.digest('hex');
    });
  }

  return { root, assertRoot, withFile, digest, async pathFor(file: string) { return (await snapshot(file)).disk; } };
}
export type WorkspaceFiles = Awaited<ReturnType<typeof bindWorkspace>>;

export async function readBounded(handle: FileHandle, info: BigIntStats, consume: (bytes: Buffer) => void | Promise<void>) {
  const buffer = Buffer.alloc(64 * 1024);
  const size = Number(info.size);
  if (!Number.isSafeInteger(size)) throw new Error('File exceeds supported size');
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(size - offset, buffer.length), offset);
    if (!bytesRead) throw new Error('File changed during read');
    await consume(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
}
export async function workspaceDigests(workspace: WorkspaceFiles, paths: string[]): Promise<FileDigests> {
  const result: FileDigests = Object.create(null);
  for (const file of paths) result[file] = await workspace.digest(file);
  return result;
}
