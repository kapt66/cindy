import type { BrowserWindow } from 'electron';

import { isTrustedAppRendererWindow } from './security/trustedAppRenderer.js';

const AUXILIARY_WINDOW_QUERY_KEYS = [
  'view',
  'sidebarWindow',
  'sidebarTabWindow',
  'resourceUsageWindow',
  'remoteDesktopViewer',
  'recordingPreview',
  'regionScreenshot',
  'regionScreenshotEditor',
  'regionScreenshotPin',
] as const;

const SIDEBAR_WINDOW_HASH = '/sidebar-window';

export function isModalConfirmHostUrl(rawUrl: string): boolean {
  if (!rawUrl.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'file:' && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (AUXILIARY_WINDOW_QUERY_KEYS.some((key) => parsed.searchParams.has(key))) return false;
  if (parsed.hash.includes(SIDEBAR_WINDOW_HASH)) return false;
  const secondaryWindow = parsed.searchParams.get('secondaryWindow');
  return secondaryWindow === null || secondaryWindow === '0' || secondaryWindow === '1';
}

export function isModalConfirmHostWindow(win: BrowserWindow | null | undefined): boolean {
  if (!win || !isTrustedAppRendererWindow(win)) return false;
  try {
    return isModalConfirmHostUrl(win.webContents.getURL());
  } catch {
    return false;
  }
}
