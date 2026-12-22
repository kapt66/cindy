import '../downloader/transport.desktop.js';
import { PLUGIN_MEMBER_UPLOAD_MAX_ARCHIVE_BYTES, parsePluginObjectUrl } from '@cindy/plugin-protocol';
import { createDownloader, DownloadError, type DownloadOptions } from '../downloader/service.js';
import { createIpcError } from '../../shared/ipc-errors.js';
import { pluginObjectUrlOptions } from './objectUrlPolicy.js';
import { downloadVerifiedPluginObject } from './downloadVerifiedPluginCore.js';

const download = createDownloader();

export interface PluginDownloadOptions {
  maxBytes?: number;
  onProgress?: (progress: { downloadedBytes: number; totalBytes: number }) => void;
}

function reportProgress(
  observer: PluginDownloadOptions['onProgress'],
  downloadedBytes: number,
  totalBytes: number,
): void {
  try {
    observer?.({ downloadedBytes, totalBytes });
  } catch {
  }
}

export type PluginDownloadProgressCallbacks = Pick<DownloadOptions, 'onProgress' | 'onRetry' | 'onVerifying'>;

function isLegacyDownloadOptions(
  value: PluginDownloadProgressCallbacks | PluginDownloadOptions | undefined,
  hasSeparateOptions: boolean,
): value is PluginDownloadOptions {
  return !hasSeparateOptions && value !== undefined && !('onRetry' in value) && !('onVerifying' in value);
}

export function downloadVerifiedPlugin(
  url: string,
  expected: { sizeBytes: number; sha256: string },
  targetPath: string,
  options?: PluginDownloadOptions,
): Promise<void>;
export function downloadVerifiedPlugin(
  url: string,
  expected: { sizeBytes: number; sha256: string },
  targetPath: string,
  progress?: PluginDownloadProgressCallbacks,
  options?: PluginDownloadOptions,
): Promise<void>;
export async function downloadVerifiedPlugin(
  url: string,
  expected: { sizeBytes: number; sha256: string },
  targetPath: string,
  progressOrOptions?: PluginDownloadProgressCallbacks | PluginDownloadOptions,
  optionsArg: PluginDownloadOptions = {},
): Promise<void> {
  const legacyOptions = isLegacyDownloadOptions(progressOrOptions, arguments.length >= 5);
  const progress = legacyOptions ? undefined : progressOrOptions;
  const options = legacyOptions ? progressOrOptions : optionsArg;
  if (options.maxBytes === undefined && options.onProgress === undefined) {
    return downloadVerifiedPluginObject(url, expected, targetPath, pluginObjectUrlOptions(), progress);
  }
  const channelMaxBytes = options.maxBytes ?? PLUGIN_MEMBER_UPLOAD_MAX_ARCHIVE_BYTES;
  if (
    !Number.isSafeInteger(expected.sizeBytes) ||
    expected.sizeBytes <= 0 ||
    expected.sizeBytes > PLUGIN_MEMBER_UPLOAD_MAX_ARCHIVE_BYTES ||
    !/^[a-f0-9]{64}$/i.test(expected.sha256)
  ) {
    throw createIpcError('GHOST_FILE_INVALID', 'Plugin Release size or SHA-256 is invalid');
  }
  if (expected.sizeBytes > channelMaxBytes) {
    throw createIpcError('GHOST_FILE_INVALID', `Plugin 包大小超限: ${expected.sizeBytes}`);
  }
  let reportedPercent = 0;
  reportProgress(options.onProgress, 0, expected.sizeBytes);
  try {
    const urlOptions = pluginObjectUrlOptions();
    await download({
      url,
      isUrlAllowed: (candidate) => {
        try { parsePluginObjectUrl(candidate, 'download.url', urlOptions); return true; } catch { return false; }
      },
      targetPath,
      sha256: expected.sha256,
      expectedSize: expected.sizeBytes,
      maxBytes: channelMaxBytes,
      redirect: 'error',
      resume: false,
      existingTarget: 'error',
      retry: { maxAttempts: 3 },
      timeout: { connectMs: 60_000, idleMs: 60_000, totalMs: 120_000 },
      onRetry: progress?.onRetry,
      onVerifying: progress?.onVerifying,
      onProgress: options.onProgress ? (event) => {
        progress?.onProgress?.(event);
        const downloadedBytes = Math.min(event.loaded, expected.sizeBytes);
        const nextPercent = Math.floor((downloadedBytes / expected.sizeBytes) * 100);
        if (nextPercent === reportedPercent) return;
        reportedPercent = nextPercent;
        reportProgress(options.onProgress, downloadedBytes, expected.sizeBytes);
      } : progress?.onProgress,
    });
    if (reportedPercent !== 100) {
      reportProgress(options.onProgress, expected.sizeBytes, expected.sizeBytes);
    }
  } catch (error) {
    if (error instanceof DownloadError) {
      if (error.code === 'EXISTS')
        throw Object.assign(new Error('Download target already exists'), { code: 'EEXIST' });
      if (error.code === 'TIMEOUT')
        throw createIpcError('GHOST_DOWNLOAD_TIMEOUT', 'Plugin download timed out');
      if (error.code === 'SIZE')
        throw createIpcError(
          'GHOST_FILE_INVALID',
          'Plugin 下载字节数或 Content-Length 与 Release 不一致，可能超过声明大小',
        );
      if (error.code === 'CHECKSUM')
        throw createIpcError('GHOST_FILE_INVALID', 'Plugin 下载 SHA-256 校验失败');
    }
    throw createIpcError('GHOST_DOWNLOAD_FAILED', 'Plugin download failed');
  }
}
