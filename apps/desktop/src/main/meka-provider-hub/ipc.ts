import { ipcMain } from 'electron';
import { MEKA_PROVIDER_HUB_IPC } from '../../shared/mekaProviderHub.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { getMekaProviderHubService } from './service.desktop.js';

export function registerMekaProviderHubIpc(): void {
  ipcMain.handle(MEKA_PROVIDER_HUB_IPC.GET_CATALOG, async (event) => {
    assertTrustedAppRendererEvent(event);
    return getMekaProviderHubService().getCatalog();
  });
  ipcMain.handle(MEKA_PROVIDER_HUB_IPC.REFRESH_CATALOG, async (event) => {
    assertTrustedAppRendererEvent(event);
    return getMekaProviderHubService().refreshCatalog();
  });
}
