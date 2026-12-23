import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('Meka app display version wiring guard', () => {
  const mainDir = fileURLToPath(new URL('..', import.meta.url));
  const bootstrapSrc = readFileSync(path.join(mainDir, 'bootstrap-electron.ts'), 'utf8').replace(/\r\n/g, '\n');
  const displayVersionSrc = readFileSync(path.join(mainDir, 'appDisplayVersion.ts'), 'utf8').replace(/\r\n/g, '\n');

  it('wires bootstrap-electron appDisplayVersionCache through createMekaAppDisplayVersionCache instead of raw upstream cache', () => {
    expect(bootstrapSrc).toMatch(
      /import\s*\{[^}]*\bcreateMekaAppDisplayVersionCache\b[^}]*\}\s*from\s*['"]\.\/appDisplayVersion\.js['"]\s*;/,
    );
    expect(bootstrapSrc).toMatch(/\bconst\s+appDisplayVersionCache\s*=\s*createMekaAppDisplayVersionCache\s*\(\s*\{/);
    expect(bootstrapSrc).not.toMatch(/\bcreateAppDisplayVersionCache\s*\(/);
    expect(bootstrapSrc).toMatch(
      /ipcMain\.on\(\s*['"]get-app-display-version-info['"]\s*,\s*\(\s*event\s*\)\s*=>\s*\{\s*event\.returnValue\s*=\s*getAppDisplayVersionInfo\(\s*\)\s*;/,
    );
    expect(bootstrapSrc).toMatch(
      /function\s+getAppDisplayVersionInfo\(\s*\)\s*:\s*AppDisplayVersionInfo\s*\{\s*return\s+appDisplayVersionCache\.get\(\s*\)\s*;/,
    );
    expect(bootstrapSrc).toMatch(/\bvoid\s+appDisplayVersionCache\.prewarm\(\s*\)\s*;/);
  });

  it('binds createMekaAppDisplayVersionCache to MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version and formatAppDisplayVersionInfo', () => {
    expect(displayVersionSrc).toMatch(/upstreamVersion\s*=\s*MEKA_UPSTREAM_CINDY_SYNC_BASELINE\.version\b/);
    expect(displayVersionSrc).toMatch(/export\s+function\s+createMekaAppDisplayVersionCache\s*\(/);
    expect(displayVersionSrc).toMatch(
      /formatVersion\s*:\s*\(\s*\{\s*version\s*,\s*isPackaged\s*,\s*gitBranch\s*,\s*gitSha\s*,?\s*\}\s*\)\s*=>\s*formatAppDisplayVersionInfo\s*\(\s*\{/,
    );
  });
});
