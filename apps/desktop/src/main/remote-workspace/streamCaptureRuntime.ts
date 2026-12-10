import { app, BrowserWindow } from 'electron';

import { APP_SHORTCUT_IDS, type AppShortcutCombo } from '../../shared/appShortcuts.js';
import { getAppShortcutStore } from '../app-shortcuts/index.js';
import {
  createPsbStreamCaptureController,
  type PsbStreamCaptureController,
  type PsbStreamCaptureHooks,
  type PsbStreamCaptureInput,
} from './streamCapture.js';

let controller: PsbStreamCaptureController | null = null;
let quitHookInstalled = false;

function collectHostShortcutCombos(): AppShortcutCombo[] {
  const store = getAppShortcutStore();
  const combos: AppShortcutCombo[] = [];
  for (const id of APP_SHORTCUT_IDS) combos.push(...store.getEffectiveCombos(id));
  return combos;
}

export function getPsbStreamCaptureController(): PsbStreamCaptureController {
  if (controller) return controller;
  controller = createPsbStreamCaptureController({
    collectHostCombos: collectHostShortcutCombos,
  });
  if (!quitHookInstalled) {
    quitHookInstalled = true;
    app.on('before-quit', () => {
      controller?.dispose();
    });
  }
  return controller;
}

function toCaptureInput(input: Electron.Input): PsbStreamCaptureInput {
  return {
    type: input.type,
    key: input.key,
    code: input.code,
    meta: input.meta,
    control: input.control,
    alt: input.alt,
    shift: input.shift,
  };
}

function createCaptureHooks(sender: Electron.WebContents): PsbStreamCaptureHooks {
  const win = BrowserWindow.fromWebContents(sender);
  return {
    installInputGuard(shouldSuppress) {
      const listener = (event: Electron.Event, input: Electron.Input): void => {
        if (shouldSuppress(toCaptureInput(input))) event.preventDefault();
      };
      sender.on('before-input-event', listener);
      return () => {
        if (sender.isDestroyed()) return;
        sender.removeListener('before-input-event', listener);
      };
    },
    onSenderReset(listener) {
      const onDestroyed = (): void => listener();
      const onGone = (): void => listener();
      const onNavigate = (
        _event: Electron.Event,
        _url: string,
        isInPlace: boolean,
        isMainFrame: boolean,
      ): void => {
        if (isMainFrame && !isInPlace) listener();
      };
      sender.once('destroyed', onDestroyed);
      sender.on('render-process-gone', onGone);
      sender.on('did-start-navigation', onNavigate);
      return () => {
        if (sender.isDestroyed()) return;
        sender.removeListener('destroyed', onDestroyed);
        sender.removeListener('render-process-gone', onGone);
        sender.removeListener('did-start-navigation', onNavigate);
      };
    },
    onWindowInactive(listener) {
      if (!win || win.isDestroyed()) return () => {};
      const off = (): void => listener();
      win.on('blur', off);
      win.on('hide', off);
      win.on('closed', off);
      return () => {
        if (win.isDestroyed()) return;
        win.removeListener('blur', off);
        win.removeListener('hide', off);
        win.removeListener('closed', off);
      };
    },
    setIgnoreMenuShortcuts(ignore) {
      if (sender.isDestroyed()) return;
      sender.setIgnoreMenuShortcuts(ignore);
    },
  };
}

export function updatePsbStreamCapture(input: {
  sender: Electron.WebContents;
  active: boolean;
  workspaceId?: string | null;
}): void {
  getPsbStreamCaptureController().setActive({
    key: input.sender.id,
    hooks: createCaptureHooks(input.sender),
    active: input.active,
    workspaceId: input.workspaceId ?? null,
  });
}

export function disposePsbStreamCapture(): void {
  const current = controller;
  controller = null;
  current?.dispose();
}
