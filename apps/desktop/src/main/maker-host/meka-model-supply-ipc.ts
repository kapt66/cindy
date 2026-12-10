import { ipcMain } from 'electron';
import { MEKA_MODEL_SUPPLY_ACTIVATE_IPC } from '../../shared/meka-model-supply-action.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { activateMekaManagedProvider } from './meka-model-supply.desktop.js';

export function registerMekaModelSupplyIpc(): void {
  ipcMain.handle(MEKA_MODEL_SUPPLY_ACTIVATE_IPC, async (event) => {
    assertTrustedAppRendererEvent(event);
    return activateMekaManagedProvider();
  });
}
