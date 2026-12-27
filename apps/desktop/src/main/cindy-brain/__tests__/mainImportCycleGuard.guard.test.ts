import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MAIN_ROOT = path.resolve(__dirname, '../..');

function resolveLocalImport(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function collectStaticValueImports(filePath: string): string[] {
  const source = fs.readFileSync(filePath, 'utf8');
  const resolved = new Set<string>();
  const fromRe = /(?:import|export)\s+(?!type\s+[\{*a-zA-Z_$])[\s\S]*?from\s+['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(fromRe)) {
    const target = resolveLocalImport(filePath, match[1]);
    if (target && target.startsWith(MAIN_ROOT)) resolved.add(target);
  }
  const sideEffectRe = /^\s*import\s+['"]([^'"]+)['"]/gm;
  for (const match of source.matchAll(sideEffectRe)) {
    const target = resolveLocalImport(filePath, match[1]);
    if (target && target.startsWith(MAIN_ROOT)) resolved.add(target);
  }
  return [...resolved];
}

function findImportPath(fromFile: string, toFile: string): string[] | null {
  const queue: string[][] = [[fromFile]];
  const visited = new Set<string>([fromFile]);
  while (queue.length > 0) {
    const currentPath = queue.shift()!;
    const current = currentPath[currentPath.length - 1];
    for (const next of collectStaticValueImports(current)) {
      if (next === toFile) {
        return [...currentPath, next].map(entry => path.relative(MAIN_ROOT, entry).replace(/\\/g, '/'));
      }
      if (!visited.has(next)) {
        visited.add(next);
        queue.push([...currentPath, next]);
      }
    }
  }
  return null;
}

describe('main process import cycle and TDZ guard', () => {
  it('keeps cindy-brain/index free of static value import paths to maker-ipc/register and meka-provider-hub/service.desktop', () => {
    const cindyBrainIndex = path.join(MAIN_ROOT, 'cindy-brain', 'index.ts');
    const makerIpcRegister = path.join(MAIN_ROOT, 'maker-ipc', 'register.ts');
    const mekaProviderHubService = path.join(MAIN_ROOT, 'meka-provider-hub', 'service.desktop.ts');

    expect(findImportPath(cindyBrainIndex, mekaProviderHubService)).toBeNull();
    expect(findImportPath(cindyBrainIndex, makerIpcRegister)).toBeNull();
  });

  it('wires Meka Provider Hub service into cindy-brain before registerGhostIpc in bootstrap-electron', () => {
    const bootstrapSource = fs.readFileSync(path.join(MAIN_ROOT, 'bootstrap-electron.ts'), 'utf8');
    const wireIndex = bootstrapSource.indexOf('configureBrainMekaProviderHubService(getMekaProviderHubService);');
    const registerIndex = bootstrapSource.indexOf('registerGhostIpc(() => hostGhostComposerRead');

    expect(wireIndex).toBeGreaterThan(-1);
    expect(registerIndex).toBeGreaterThan(wireIndex);
  });

  it('avoids eager top-level remotePluginSettings value capture inside initializePluginOauthCards', () => {
    const registerSource = fs.readFileSync(path.join(MAIN_ROOT, 'maker-ipc', 'register.ts'), 'utf8');

    expect(registerSource).not.toMatch(/initializePluginOauthCards\(\{\s*settings:\s*remotePluginSettings\b/);
  });
});
