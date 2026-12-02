import { ipcMain } from 'electron';
import { MEKA_MODEL_SUPPLY_ACTIVATE_IPC } from '../../shared/meka-model-supply-action.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { activateMekaManagedProvider } from './meka-model-supply.desktop.js';

/**
 * 供应功能的 IPC 面；与过滤读口分开注册，避免过滤提交顺带注册供应通道。
 */
export function registerMekaModelSupplyIpc(): void {
  ipcMain.handle(MEKA_MODEL_SUPPLY_ACTIVATE_IPC, async (event) => {
    assertTrustedAppRendererEvent(event);
    return activateMekaManagedProvider();
  });
}
