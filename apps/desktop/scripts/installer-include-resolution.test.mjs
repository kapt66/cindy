import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const resourcesDir = fileURLToPath(new URL('../resources', import.meta.url));
const includePattern = /^\s*!include\s+(?:\/\w+\s+)?"?([^"\s]+)"?\s*$/gm;

function includesOf(source) {
  return [...source.matchAll(includePattern)].map((match) => [
    match[1],
    match.index + match[0].indexOf('!include'),
  ]);
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length;
}

const shippedScripts = readdirSync(resourcesDir)
  .filter((name) => name.endsWith('.nsh'))
  .sort();

describe('NSIS installer include resolution', () => {
  it('scans the shipped installer scripts', () => {
    expect(shippedScripts).toEqual(
      expect.arrayContaining([
        'installer.nsh',
        'installer-directory.nsh',
        'installer-directory-messages.nsh',
        'winget-shortcuts.nsh',
      ]),
    );
  });

  it('qualifies same-directory includes with __FILEDIR__ so production resolves them', () => {
    const violations = [];
    for (const name of shippedScripts) {
      const source = readFileSync(path.join(resourcesDir, name), 'utf8');
      for (const [target, index] of includesOf(source)) {
        if (!/^[\w.-]+\.nsh$/.test(target)) continue;
        if (!existsSync(path.join(resourcesDir, target))) continue;
        violations.push(
          `${name}:${lineOf(source, index)}: !include "${target}" -> ` +
            `!include "\${__FILEDIR__}\\${target}"`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  it('points every __FILEDIR__ include at a script that exists next to it', () => {
    const missing = [];
    for (const name of shippedScripts) {
      const source = readFileSync(path.join(resourcesDir, name), 'utf8');
      for (const [target] of includesOf(source)) {
        const sibling = target.match(/^\$\{__FILEDIR__\}[\\/](.+)$/);
        if (sibling === null) continue;
        if (!existsSync(path.join(resourcesDir, sibling[1]))) missing.push(`${name}: ${target}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
