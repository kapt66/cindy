import { ipcMain } from 'electron';
import { MEKA_MODEL_FILTER_READ_IPC } from '../../shared/meka-model-filter.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { readMekaModelFiltersForSession } from './meka-model-filter.desktop.js';

export function registerMekaModelFilterIpc(): void {
  ipcMain.handle(MEKA_MODEL_FILTER_READ_IPC, async (event) => {
    assertTrustedAppRendererEvent(event);
    return readMekaModelFiltersForSession();
  });
}
