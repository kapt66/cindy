import fs from 'node:fs';
import { awaitFirstFileDocument, committedFileDocument } from '../cindy-files/localFileActionsCore.js';
import { BrowserWindow } from 'electron';

import { createLogger } from '../logger.js';
import { createPendingCindyInstallQueue } from './openFileInstallCore.js';

const log = createLogger('ghosts:open-file');
const queue = createPendingCindyInstallQueue<BrowserWindow>({
  document: win => committedFileDocument(win.webContents),
  readTargetId: (window) => window.isDestroyed() || window.webContents.isDestroyed() ? null : window.webContents.id,
  notifyTarget: (window) => window.webContents.send('ghosts:install-requested'),
  reportNotificationFailure: () => log.warn('Pending Cindy install notification unavailable'),
});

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

export const {
  claimSelection, claimPendingCindyInstall, notifyPendingCindyInstall,
  peekPendingCindyInstall, queueOsCindyInstall, queuePendingCindyInstall,
} = queue;

export function attachStartupCindyInstallWindow(window: BrowserWindow): void {
  awaitFirstFileDocument(window.webContents, queue.notifyPendingCindyInstall);
  queue.attachStartupCindyInstallWindow(window);
}
