import fs from 'node:fs';

import { describeErrorChain } from './runtime-install-error.mjs';

const RETRYABLE_RENAME_CODES = Object.freeze(['EPERM', 'EACCES', 'EBUSY', 'ETXTBSY']);

export const PLACEMENT_RENAME_RETRY_DELAYS_MS = Object.freeze([250, 500, 1000, 2000, 4000]);

export const SWAP_RENAME_RETRY_DELAYS_MS = Object.freeze([250, 750]);

export function isRetryableRenameError(error) {
  return typeof error?.code === 'string' && RETRYABLE_RENAME_CODES.includes(error.code);
}

export function sleepSync(ms) {
  if (!(ms > 0)) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameFailure(error, { fromPath, toPath, attempts, elapsedMs }) {
  const cause = error instanceof Error ? error : new Error(String(error));
  const wrapped = new Error(
    `rename failed after ${attempts} attempt(s) over ${elapsedMs}ms: ${fromPath} -> ${toPath}: ${describeErrorChain(cause)}`,
    { cause },
  );
  if (typeof cause.code === 'string') wrapped.code = cause.code;
  wrapped.attempts = attempts;
  wrapped.elapsedMs = elapsedMs;
  return wrapped;
}

/**
 * 执行 `fromPath -> toPath` 的同卷改名，遇到可重试 errno 时按 `delaysMs` 退避重试。
 *
 * @param {string} fromPath
 * @param {string} toPath
 * @param {object} [options]
 * @param {readonly number[]} [options.delaysMs] 每次失败后的等待时长；长度即重试次数上限。
 * @param {(from: string, to: string, options?: object) => void} [options.rename] 注入缝（单测用）。
 * @param {(ms: number) => void} [options.sleep] 注入缝（单测用）。
 * @returns {{ attempts: number, elapsedMs: number }}
 * @throws 重试耗尽或不可重试时抛出带 `code` / `attempts` / `elapsedMs` / `cause` 的错误。
 */
export function renameWithRetry(fromPath, toPath, options = {}) {
  const {
    delaysMs = PLACEMENT_RENAME_RETRY_DELAYS_MS,
    rename = fs.renameSync,
    sleep = sleepSync,
  } = options;

  const startedAt = Date.now();
  let attempts = 0;
  for (;;) {
    attempts += 1;
    try {
      rename(fromPath, toPath);
      return { attempts, elapsedMs: Date.now() - startedAt };
    } catch (error) {
      const delayMs = delaysMs[attempts - 1];
      if (delayMs === undefined || !isRetryableRenameError(error)) {
        throw renameFailure(error, {
          fromPath,
          toPath,
          attempts,
          elapsedMs: Date.now() - startedAt,
        });
      }
      sleep(delayMs);
    }
  }
}
