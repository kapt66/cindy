import fs from 'node:fs';
import path from 'node:path';

export const LAZY_TAR_ARCHIVE = true;

const DIRECTORY_MODE = 0o755;
const EXECUTABLE_FILE_MODE = 0o755;
const REGULAR_FILE_MODE = 0o644;

function toPosixRelative(baseDir, absolutePath) {
  return path.relative(baseDir, absolutePath).split(path.sep).join('/');
}

export function listDirDistEntries(sourceDir) {
  const entries = [];
  const walk = (dir) => {
    const children = fs.readdirSync(dir, { withFileTypes: true });
    for (const child of children) {
      const absolute = path.join(dir, child.name);
      if (child.isDirectory()) {
        entries.push(toPosixRelative(sourceDir, absolute));
        walk(absolute);
        continue;
      }
      if (!child.isFile()) continue;
      entries.push(toPosixRelative(sourceDir, absolute));
    }
  };
  walk(sourceDir);
  return entries.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function normalizeDirDistModes(sourceDir) {
  const directories = [];
  const walk = (dir) => {
    for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, child.name);
      if (child.isDirectory()) {
        directories.push(absolute);
        walk(absolute);
        continue;
      }
      if (!child.isFile()) continue;
      let executable = false;
      try {
        executable = (fs.statSync(absolute).mode & 0o111) !== 0;
      } catch {
      }
      fs.chmodSync(absolute, executable ? EXECUTABLE_FILE_MODE : REGULAR_FILE_MODE);
    }
  };
  walk(sourceDir);
  for (const dir of directories.reverse()) {
    fs.chmodSync(dir, DIRECTORY_MODE);
  }
}

/**
 * 把 `sourceDir` 的内容（不含外层目录本身）打成确定性 tar.gz 写到 `outPath`。
 *
 * @param {string} sourceDir 已归一布局的目录分发目录
 * @param {string} outPath 目标归档路径（调用方负责清理）
 */
export async function createDeterministicTarGz(sourceDir, outPath) {
  normalizeDirDistModes(sourceDir);
  const entries = listDirDistEntries(sourceDir);
  if (entries.length === 0) {
    throw new Error(`directory distribution is empty: ${sourceDir}`);
  }
  const { create: createTar } = await import('tar');
  await createTar(
    {
      file: outPath,
      cwd: sourceDir,
      gzip: true,
      portable: true,
      noMtime: true,
      noDirRecurse: true,
      follow: false,
    },
    entries,
  );
  return outPath;
}
