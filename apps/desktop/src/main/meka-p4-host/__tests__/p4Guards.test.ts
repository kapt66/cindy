import { describe, expect, it } from 'vitest';
import { detectDigestDrift, evaluateAutoFixGuards, type GuardFile } from '../p4Guards';

const guardFile = (path: string, extra: Partial<GuardFile> = {}): GuardFile => ({ path, action: 'edit', filetype: 'text', isExclusiveLock: false, isBinary: false, ...extra });
const check = (file: GuardFile, diffText = '', authorizedPaths = ['src/menu.ts']) => evaluateAutoFixGuards({ authorizedPaths, currentFiles: [file], diffText });
describe('P4 auto-fix guards', () => {
  it('detects added, changed, missing and deleted paths, including transitions from an empty file', () => {
    expect(detectDigestDrift({ a: '1', gone: null, empty: '0', same: '4' }, { a: '2', added: null, empty: null, same: '4' })).toEqual(['a', 'added', 'empty', 'gone']);
  });
  it.each(['src/menu.ts', 'src/__tests__/menu.test.ts', 'src/menu.spec.ts'])('accepts the authorized source or adjacent test %s', name => {
    expect(check(guardFile(name)).passed).toBe(true);
  });
  it.each(['src/unrelated.ts', 'misc/menu.test.ts', 'src/__tests__/unrelated.test.ts'])('fences off %s', name => {
    expect(check(guardFile(name)).blockedFiles).toEqual([name]);
  });
  it.each(['auth/login.ts', 'Asset.uasset', 'map.umap', 'table.xlsx'])('blocks risk even when authorized: %s', name => {
    expect(check(guardFile(name), '', [name]).passed).toBe(false);
  });
  it.each([{ filetype: 'text+kxl' }, { filetype: 'binary' }, { isExclusiveLock: true }, { isBinary: true }])('blocks P4 metadata %o', extra => {
    expect(check(guardFile('src/menu.ts', extra)).passed).toBe(false);
  });
  it('checks diff paths even if metadata omits them', () => {
    expect(check(guardFile('src/menu.ts'), 'diff --git a/eslint.config.js b/eslint.config.js')).toMatchObject({ passed: false, policyTampered: true });
  });
  it.each(['+// eslint-disable\n+// @ts-ignore\n+# noqa', '-  expect(result).toBe(true)', '-assert result'])('detects policy tampering', diff => {
    expect(check(guardFile('src/menu.ts'), diff)).toMatchObject({ passed: false, policyTampered: true });
  });
  it('blocks deleted tests and configured risk paths', () => {
    expect(check(guardFile('src/menu.test.ts', { action: 'move/delete' })).policyTampered).toBe(true);
    expect(evaluateAutoFixGuards({ authorizedPaths: ['src/menu.ts'], currentFiles: [guardFile('src/menu.ts')], diffText: '', policy: { highRiskPaths: ['src'] } }).passed).toBe(false);
  });
  it.each(['test.skip', 'it.skip', 'describe.skip', 'xit', 'xdescribe', 'test["skip"]'])('blocks the disabled test %s', call => {
    expect(check(guardFile('src/menu.test.ts'), '+' + call + '(example)', ['src/menu.test.ts']))
      .toMatchObject({ passed: false, policyTampered: true });
  });
  it('flags moved tests through both file actions and rename headers', () => {
    expect(check(guardFile('src/menu.test.ts', { action: 'move/add' })).policyTampered).toBe(true);
    expect(check(guardFile('src/menu.ts'), 'diff --git a/src/menu.test.ts b/src/menu.ts\nrename from src/menu.test.ts')).toMatchObject({ policyTampered: true });
  });
  it('compares path allowlists and risk prefixes with exact filesystem spelling', () => {
    expect(evaluateAutoFixGuards({ authorizedPaths: ['SRC/menu.ts'], currentFiles: [guardFile('src/menu.ts')], diffText: '' }).passed).toBe(false);
    expect(evaluateAutoFixGuards({ authorizedPaths: ['src/menu.ts'], currentFiles: [guardFile('src/menu.ts')], diffText: '', policy: { highRiskPaths: ['SRC'] } }).passed).toBe(true);
  });
});
