import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const UNSUPPORTED_CODES = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'UNKNOWN']);

interface SymlinkProbe {
  supported: boolean;
  reason: string | null;
}

let cached: SymlinkProbe | undefined;

function probeSymlinks(): SymlinkProbe {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-symlink-probe-'));
  try {
    const target = path.join(root, 'target');
    fs.writeFileSync(target, 'probe');
    const link = path.join(root, 'link');
    fs.symlinkSync(target, link);
    if (!fs.lstatSync(link).isSymbolicLink()) {
      return { supported: false, reason: `symlink probe produced a non-link at ${link}` };
    }
    return { supported: true, reason: null };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (UNSUPPORTED_CODES.has(code)) {
      return {
        supported: false,
        reason: `符号链接不可用（${code}）：Windows 普通账号无 SeCreateSymbolicLinkPrivilege（未开开发者模式/非管理员），或文件系统不支持`,
      };
    }
    throw error;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export function canCreateSymlinks(): boolean {
  cached ??= probeSymlinks();
  return cached.supported;
}

export function symlinkUnsupportedReason(): string | null {
  cached ??= probeSymlinks();
  return cached.reason;
}
