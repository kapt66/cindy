import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localCheckTargets, runLocalCheck, type LocalPolicy } from '../localCheckRunner';

let directory: string;
beforeEach(async () => { directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'meka-check-test-'))); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
const file = (name: string, action = 'edit') => ({ path: name, action, filetype: 'text' });
const policy = { policyRevision: 'rules-7' };
describe('declarative local checks', () => {
  it.each(localCheckTargets)('reports conflict lines, invalid UTF-8, missing selection, and scope escape for %s', async targetType => {
    await writeFile(path.join(directory, 'conflict.ts'), 'ok\n<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> branch\n');
    await writeFile(path.join(directory, 'invalid.ts'), Buffer.from([0xff]));
    const report = await runLocalCheck({
      directory, targetType, policy, authorizedPaths: ['conflict.ts', 'missing.ts', 'invalid.ts'],
      files: [file('conflict.ts'), file('invalid.ts'), file('unselected.ts')],
    });
    expect(report).toMatchObject({ passed: false, durationMs: expect.any(Number), summary: expect.any(String), items: [
      { rule: 'conflict-marker', name: 'conflict-marker', passed: false, severity: 'error', file: 'conflict.ts', line: 2 },
      { rule: 'encoding', file: 'invalid.ts' },
      { rule: 'authorized-path', file: 'unselected.ts' },
      { rule: 'selection', file: 'missing.ts' },
    ] });
  });
  it('checks names, allowed prefix, size, encoding and protected deletions with structured issues', async () => {
    await writeFile(path.join(directory, '超.ts'), Buffer.alloc(8));
    await writeFile(path.join(directory, 'bad.ts'), Buffer.from([0xff]));
    const result = await runLocalCheck({ directory, files: [file('超.ts'), file('bad.ts'), file('eslint.config.js', 'delete')],
      policy: { ...policy, asciiPaths: true, maxFileBytes: 4, allowedPathPrefixes: ['bad.ts'], encoding: 'utf-8' } });
    expect(result).toMatchObject({ passed: false, checkRevision: 'rules-7', policyTampered: true });
    expect(result.issues.map(i => i.rule)).toEqual(expect.arrayContaining(['ascii-path', 'path', 'size', 'encoding', 'protected-path']));
    expect(result.issues.every(i => i.file && i.message && i.severity === 'error')).toBe(true);
  });
  it('permits binary metadata checks and runs an approved deterministic checker once', async () => {
    await writeFile(path.join(directory, 'table.xlsx'), Buffer.from([0xff]));
    const lint = vi.fn(async () => [{ file: 'table.xlsx', line: 1, rule: 'sheet', severity: 'warning' as const, message: 'Heading missing', autoFixable: false }]);
    const result = await runLocalCheck({ directory, files: [file('table.xlsx')], policy: { ...policy, encoding: 'utf-8', checkerIds: ['sheet', 'sheet'] } }, new Map([['sheet', lint]]));
    expect(result.passed).toBe(true); expect(lint).toHaveBeenCalledTimes(1); expect(result.issues[0].line).toBe(1);
  });
  it.each(['little', 'big'] as const)('checks P4 UTF-16 %s-endian text and honors a UTF-8-only policy', async endian => {
    const bytes = Buffer.from('\ufeffreadable\n<<<<<<< HEAD\n', 'utf16le');
    if (endian === 'big') bytes.swap16();
    const input = { directory, files: [{ ...file('text.rc'), filetype: 'utf16+w' }], policy };
    await writeFile(path.join(directory, 'text.rc'), bytes);
    expect((await runLocalCheck(input)).issues).toMatchObject([{ rule: 'conflict-marker', line: 2 }]);
    expect((await runLocalCheck({ ...input, policy: { ...policy, encoding: 'utf-8' } })).issues)
      .toMatchObject([{ rule: 'encoding' }]);
  });
  it('propagates the first fatal source failure and skips remaining files', async () => {
    const failure = new Error('Shelf evidence changed');
    let invalid = false;
    const withFile = vi.fn(async () => { invalid = true; throw failure; });
    const source = { withFile, assertCurrent() { if (invalid) throw failure; } };
    await expect(runLocalCheck({ directory, files: [file('a.txt'), file('b.txt')], policy }, new Map(), () => true,
      undefined, undefined, source)).rejects.toBe(failure);
    expect(withFile).toHaveBeenCalledExactlyOnceWith('a.txt', expect.any(Function));
  });
  it.each([{ checkerIds: ['arbitrary-command'] }, { shell: 'echo test' }])('rejects unapproved policy %o without invoking any checker', async extra => {
    const lint = vi.fn();
    expect(await runLocalCheck({ directory, files: [], policy: { ...policy, ...extra } as LocalPolicy }, new Map([['sheet', lint]]))).toMatchObject({ passed: false, policyTampered: true });
    expect(lint).not.toHaveBeenCalled();
  });
  it('blocks traversal before calling a trusted checker', async () => {
    const check = vi.fn();
    const result = await runLocalCheck({ directory, files: [file('../outside')], policy: { ...policy, checkerIds: ['sheet'] } }, new Map([['sheet', check]]));
    expect(result.issues[0].rule).toBe('workspace-file'); expect(check).not.toHaveBeenCalled();
  });
  it('rejects a junction below an allowed prefix before reading contents', async () => {
    await mkdir(path.join(directory, 'Other'));
    await writeFile(path.join(directory, 'Other', 'a.ts'), 'external');
    await symlink(path.join(directory, 'Other'), path.join(directory, 'src'), 'junction');
    expect((await runLocalCheck({ directory, files: [file('src/a.ts')], policy: { ...policy, allowedPathPrefixes: ['src'] } })).issues)
      .toMatchObject([{ file: 'src/a.ts', rule: 'workspace-file' }]);
  });
  it('preserves exact case in configured path allowlists', async () => {
    await mkdir(path.join(directory, 'Other'));
    await writeFile(path.join(directory, 'Other', 'a.ts'), 'text');
    expect((await runLocalCheck({ directory, files: [file('Other/a.ts')], policy: { ...policy, allowedPathPrefixes: ['other'] } })).issues)
      .toMatchObject([{ file: 'Other/a.ts', rule: 'path' }]);
  });
});
