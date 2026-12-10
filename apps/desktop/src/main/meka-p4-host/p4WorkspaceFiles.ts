import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { mapWithConcurrency } from '../git-review/cappedDiff.js';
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

  // A read-only inventory never opens a file. Its directory cache must stay out of diff and mutation paths.
  function createScanPathVerifier() {
    const directories = new Map<string, Promise<{ disk: string; info: BigIntStats | null }>>();
    let rootChecked: Promise<void> | undefined;
    const checkRoot = () => rootChecked ??= assertRoot();
    function directory(disk: string): Promise<{ disk: string; info: BigIntStats | null }> {
      if (pathKey(disk) === pathKey(root)) return checkRoot().then(() => ({ disk, info: expectedRoot }));
      const key = pathKey(disk);
      let checked = directories.get(key);
      if (!checked) {
        checked = directory(path.dirname(disk)).then(async () => {
          const info = await identity(disk);
          if (info && (!info.ino || !info.isDirectory() || pathKey(await realpath(disk)) !== key)) {
            throw new Error('Unsafe workspace path');
          }
          return { disk, info };
        });
        directories.set(key, checked);
      }
      return checked;
    }
    return {
      async pathFor(file: string) {
        const disk = path.join(root, relativeFile(file));
        await directory(path.dirname(disk));
        const info = await identity(disk);
        if (info && (!info.ino || !info.isFile() || info.nlink !== 1n || pathKey(await realpath(disk)) !== pathKey(disk))) {
          throw new Error('Unsafe workspace path');
        }
        return disk;
      },
      async assertUnchanged() {
        await assertRoot();
        await mapWithConcurrency([...directories.values()], 8, async checked => {
          const entry = await checked.catch(() => null);
          if (!entry) return; // Files below an unsafe directory were excluded individually.
          const actual = await identity(entry.disk);
          if (entry.info && actual ? !sameObject(entry.info, actual) : entry.info !== actual) {
            throw new Error('Workspace directory changed during scan');
          }
        });
      },
    };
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

  return { root, assertRoot,
    createScanPathVerifier, withFile, digest, async pathFor(file: string) { return (await snapshot(file)).disk; } };
}
export type WorkspaceFiles = Awaited<ReturnType<typeof bindWorkspace>>;

export async function nestedGitDirectories(workspace: WorkspaceFiles, signal?: AbortSignal): Promise<string[]> {
  async function children(directory: string) {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries.flatMap(entry => {
      if (!entry.isDirectory() || entry.name === '.git') return [];
      try { return [path.join(directory, relativeFile(entry.name))]; } catch { return []; }
    });
  }
  async function inspect(directory: string, depth: number): Promise<string[]> {
    signal?.throwIfAborted();
    // Never read a nested directory through a symlink or junction.
    const info = await identity(directory);
    if (!info?.isDirectory() || !info.ino || pathKey(await realpath(directory)) !== pathKey(directory)) return [];
    const marker = await identity(path.join(directory, '.git'));
    if (marker?.isDirectory() || marker?.isFile()) return [directory];
    if (depth === 2) return [];
    const nested: string[] = [];
    for (const child of await children(directory)) nested.push(...await inspect(child, 2));
    return nested;
  }
  await workspace.assertRoot();
  const entries = await children(workspace.root);
  const results = await mapWithConcurrency(entries, 8, async directory => {
    try { return await inspect(directory, 1); }
    catch (error) {
      signal?.throwIfAborted();
      if (['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return [];
      throw error;
    }
  });
  await workspace.assertRoot();
  return results.flat().sort();
}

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
