import fs from 'node:fs';

import { BrowserWindow } from 'electron';

import { createLogger } from '../logger.js';

const log = createLogger('ghosts:open-file');

export type CindyInstallChannel = 'meka';

export interface PendingCindyInstall {
  filePath: string;
  channel?: CindyInstallChannel;
}

let pendingCindyInstall: PendingCindyInstall | null = null;

export function takePendingCindyInstall(): PendingCindyInstall | null {
  const pending = pendingCindyInstall;
  pendingCindyInstall = null;
  return pending;
}

export async function handleIncomingCindyFile(
  filePath: string,
  source: string,
  options: { channel?: CindyInstallChannel } = {},
): Promise<void> {
  log.info('incoming .cindy file', { filePath, source, channel: options.channel });
  try {
    if (!(await fs.promises.stat(filePath)).isFile()) return;
  } catch {
    return;
  }
  pendingCindyInstall = {
    filePath,
    ...(options.channel ? { channel: options.channel } : {}),
  };
  BrowserWindow.getAllWindows().forEach((window) => {
    if (window.isDestroyed()) return;
    window.webContents.send('ghosts:install-requested');
  });
}
