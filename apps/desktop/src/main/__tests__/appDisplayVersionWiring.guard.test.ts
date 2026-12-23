import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('Meka app display version wiring guard', () => {
  const mainDir = fileURLToPath(new URL('..', import.meta.url));
  const bootstrapSrc = readFileSync(path.join(mainDir, 'bootstrap-electron.ts'), 'utf8').replace(/\r\n/g, '\n');
  const displayVersionSrc = readFileSync(path.join(mainDir, 'appDisplayVersion.ts'), 'utf8').replace(/\r\n/g, '\n');

  it('wires bootstrap-electron appDisplayVersionCache through createMekaAppDisplayVersionCache instead of raw upstream cache', () => {
    expect(bootstrapSrc).toContain("import { createMekaAppDisplayVersionCache } from './appDisplayVersion.js';");
    expect(bootstrapSrc).toContain('const appDisplayVersionCache = createMekaAppDisplayVersionCache({');
    expect(bootstrapSrc).not.toMatch(/\bcreateAppDisplayVersionCache\s*\(/);
    expect(bootstrapSrc).toContain("ipcMain.on('get-app-display-version-info', (event) => {\n    event.returnValue = getAppDisplayVersionInfo();");
    expect(bootstrapSrc).toContain('function getAppDisplayVersionInfo(): AppDisplayVersionInfo {\n  return appDisplayVersionCache.get();');
    expect(bootstrapSrc).toContain('void appDisplayVersionCache.prewarm();');
  });

  it('binds createMekaAppDisplayVersionCache to MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version and formatAppDisplayVersionInfo', () => {
    expect(displayVersionSrc).toContain('upstreamVersion = MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version');
    expect(displayVersionSrc).toContain('export function createMekaAppDisplayVersionCache(');
    expect(displayVersionSrc).toContain('formatVersion: ({ version, isPackaged, gitBranch, gitSha }) =>');
    expect(displayVersionSrc).toContain('formatAppDisplayVersionInfo({');
  });
});
