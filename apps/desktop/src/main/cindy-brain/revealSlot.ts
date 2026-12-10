import fs from 'node:fs';
import path from 'node:path';

import {
  GHOST_REVEAL_MIN_INTERVAL_MS,
  GHOST_REVEAL_PATH_MAX_CHARS,
  type GhostPipeRevealResult,
  type InstalledGhost,
} from '../../shared/ghost.js';

function isNativeAbsoluteLocalPath(value: string): boolean {
  if (process.platform === 'win32') {
    return /^[A-Za-z]:[\\/]/.test(value) && !value.startsWith('\\\\?\\') && !value.startsWith('\\\\.\\');
  }
  return path.posix.isAbsolute(value) && !/^[A-Za-z]:[\\/]/.test(value) && !value.startsWith('\\\\');
}

export interface RevealSlotDeps {
  getGhost(id: string): InstalledGhost | null;
  showItemInFolder(filePath: string): void;
  now?(): number;
  log?: {
    info: (msg: string, meta?: Record<string, unknown>) => void;
    warn: (msg: string, meta?: Record<string, unknown>) => void;
  };
}

function fail(
  errorCode: Extract<GhostPipeRevealResult, { ok: false }>['errorCode'],
  message: string,
): GhostPipeRevealResult {
  return { ok: false, errorCode, message };
}

export class GhostRevealSlot {
  private readonly lastAttemptAt = new Map<string, number>();

  constructor(private readonly deps: RevealSlotDeps) {}

  handleRequest(ghostId: string, payload: unknown): GhostPipeRevealResult {
    const ghost = this.deps.getGhost(ghostId);
    if (!ghost?.enabled || ghost.manifest.reveal !== true) {
      return fail('PERMISSION_DENIED', '插件未申请文件定位权限(reveal 槽),或当前未启用');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return fail('INVALID_REQUEST', 'reveal-request 载荷必须是对象');
    }
    const request = payload as Record<string, unknown>;
    if (
      typeof request.path !== 'string' ||
      request.path.length === 0 ||
      request.path.length > GHOST_REVEAL_PATH_MAX_CHARS ||
      request.path.includes('\0') ||
      !isNativeAbsoluteLocalPath(request.path)
    ) {
      return fail('INVALID_REQUEST', 'path 必须是本机绝对路径且长度合法');
    }

    const now = this.deps.now?.() ?? Date.now();
    const last = this.lastAttemptAt.get(ghostId);
    this.lastAttemptAt.set(ghostId, now);
    if (last !== undefined && now - last < GHOST_REVEAL_MIN_INTERVAL_MS) {
      return fail('RATE_LIMITED', '文件定位请求太频繁,稍后再试');
    }

    let realPath: string;
    try {
      realPath = fs.realpathSync.native(request.path);
      const stat = fs.statSync(realPath);
      if (!stat.isFile() && !stat.isDirectory()) {
        return fail('NOT_FILE', '目标不是普通文件或文件夹');
      }
    } catch {
      return fail('NOT_FOUND', '目标文件不存在或当前不可访问');
    }

    try {
      this.deps.showItemInFolder(realPath);
    } catch (error) {
      this.deps.log?.warn('ghost reveal failed', {
        ghostId,
        error: error instanceof Error ? error.message : String(error),
      });
      return fail('INTERNAL', '系统文件管理器无法打开');
    }
    this.deps.log?.info('ghost reveal requested', { ghostId });
    return { ok: true };
  }
}
