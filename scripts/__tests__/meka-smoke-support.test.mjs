import assert from 'node:assert/strict';
import test from 'node:test';

import { selectMainDesktopPageTarget } from '../shared/meka-smoke-support.mjs';

test('selectMainDesktopPageTarget picks main window with hash query over ghost boot and direct capture', () => {
  const ghostBoot = {
    type: 'page',
    url: 'cindy-ghost://cindy-antigravity-acp/__boot__',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/ghost',
  };
  const devtools = {
    type: 'page',
    url: 'devtools://devtools/bundled/inspector.html',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/devtools',
  };
  const extension = {
    type: 'page',
    url: 'chrome-extension://abcdef/background.html',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/ext',
  };
  const directCapture = {
    type: 'page',
    url: 'http://127.0.0.1:5173/?mode=direct',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/capture',
  };
  const directCaptureSecondaryParam = {
    type: 'page',
    url: 'http://127.0.0.1:5173/?foo=1&mode=direct#/capture',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/capture2',
  };
  const mainWindow = {
    type: 'page',
    url: 'http://127.0.0.1:5173/#/cc-agent/new?device=abc',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/main',
  };

  assert.equal(
    selectMainDesktopPageTarget([
      ghostBoot,
      devtools,
      extension,
      directCapture,
      directCaptureSecondaryParam,
      mainWindow,
    ]),
    mainWindow,
  );
});

test('selectMainDesktopPageTarget excludes auxiliary windows and non-page targets', () => {
  const mainFileWindow = {
    type: 'page',
    url: 'file:///C:/Cindy/resources/app.asar/index.html#/cc-agent/new?device=local',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/main',
  };
  const targets = [
    { type: 'service_worker', url: 'http://127.0.0.1:5173/sw.js' },
    { type: 'page', url: 'http://127.0.0.1:5173/?sidebarWindow=1#/sidebar-window' },
    { type: 'page', url: 'http://127.0.0.1:5173/?resourceUsageWindow=1' },
    { type: 'page', url: 'http://127.0.0.1:5173/?remoteDesktopViewer=1' },
    { type: 'page', url: 'http://127.0.0.1:5173/?view=quota-tray' },
    { type: 'page', url: 'http://127.0.0.1:5173/?mode=direct' },
    mainFileWindow,
  ];

  assert.equal(selectMainDesktopPageTarget(targets), mainFileWindow);
});

test('selectMainDesktopPageTarget prefers query-free baseUrl and falls back to first eligible main page', () => {
  const queriedMain = {
    type: 'page',
    url: 'https://127.0.0.1:5173/?region=cn#/cc-agent/new?device=1',
  };
  const cleanMain = {
    type: 'page',
    url: 'https://127.0.0.1:5173/#/cc-agent/new?device=1',
  };

  assert.equal(selectMainDesktopPageTarget([queriedMain, cleanMain]), cleanMain);
  assert.equal(selectMainDesktopPageTarget([queriedMain]), queriedMain);
  assert.equal(
    selectMainDesktopPageTarget([
      { type: 'page', url: 'cindy-ghost://cindy-antigravity-acp/__boot__' },
      { type: 'page', url: 'http://127.0.0.1:5173/?mode=direct' },
    ]),
    undefined,
  );
  assert.equal(selectMainDesktopPageTarget(null), undefined);
});
