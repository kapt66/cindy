import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { diffP4Files } from '../p4Diff';
import { bindWorkspace, workspaceReviewDigests } from '../p4WorkspaceFiles';

const textFile = { path: 'data.asset', depotFile: '//depot/data.asset', action: 'edit', filetype: 'text' };
let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'meka-p4-diff-test-')));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function compareText(oldText: string, newText: string) {
  await writeFile(path.join(root, textFile.path), newText);
  const workspace = await bindWorkspace(root);
  const { review } = await workspaceReviewDigests(workspace, [textFile]);
  return diffP4Files(workspace, [textFile], review, async () => oldText);
}

it('counts only changed lines when the depot expands LF to CRLF', async () => {
  const result = await compareText('header\r\nold value\r\nremove this\r\nkeep this\r\nfooter\r\n',
    'header\nnew value\nkeep this\ninsert this\ninsert this too\nfooter\n');

  expect(result.diffStats).toEqual({ fileCount: 1, addedLines: 3, deletedLines: 2 });
  expect(result.diffText).toContain('-old value\n-remove this\n+new value\n keep this\n+insert this\n+insert this too\n');
  expect(result.diffText).not.toContain('\r');
});

it('returns no patch when text differs only by CRLF versus LF', async () => {
  await expect(compareText('header\r\nvalue\r\nfooter\r\n', 'header\nvalue\nfooter\n')).resolves.toEqual({
    diffText: '', diffStats: { fileCount: 1, addedLines: 0, deletedLines: 0 },
  });
});

it('counts only the edited line when the workspace uses CRLF and the base uses LF', async () => {
  const result = await compareText('header\nold value\nfooter\n', 'header\r\nnew value\r\nfooter\r\n');

  expect(result.diffStats).toEqual({ fileCount: 1, addedLines: 1, deletedLines: 1 });
  expect(result.diffText).toContain(' header\n-old value\n+new value\n footer\n');
});

it('preserves a bare carriage return within a line', async () => {
  const result = await compareText('header\r\nvalue\rinside\r\nfooter\r\n', 'header\nvalueinside\nfooter\n');

  expect(result.diffStats).toEqual({ fileCount: 1, addedLines: 1, deletedLines: 1 });
  expect(result.diffText).toContain('-value\rinside\n+valueinside\n');
});

it('checks a normalized digest against the text and rejects a content change', async () => {
  const workspace = await bindWorkspace(root);
  const file = path.join(root, textFile.path);
  const digests = { [textFile.path]: createHash('sha256').update('new\n').digest('hex') };
  await writeFile(file, 'new\r\n');
  await expect(diffP4Files(workspace, [textFile], digests, async () => 'old\n')).resolves.toMatchObject({
    diffStats: { fileCount: 1, addedLines: 1, deletedLines: 1 },
  });
  await writeFile(file, 'now\r\n');
  await expect(diffP4Files(workspace, [textFile], digests, async () => 'old\n')).rejects.toThrow('Workspace changed');
});

it('verifies a UTF-16 file with CRLF-shaped bytes before skipping its diff', async () => {
  const file = { ...textFile, filetype: 'utf16', isBinary: false };
  await writeFile(path.join(root, file.path), Buffer.from([0xff, 0xfe, 0x0d, 0x0a]));
  const workspace = await bindWorkspace(root);
  const { review } = await workspaceReviewDigests(workspace, [file]);

  await expect(diffP4Files(workspace, [file], review, async () => null, { tolerateUnreadable: true })).resolves.toEqual({
    diffText: '', diffStats: { fileCount: 1, addedLines: 0, deletedLines: 0 }, skippedDiffs: [{ path: file.path, binary: true }],
  });
});

it('skips binary files without reading their base revision', async () => {
  const file = { ...textFile, filetype: 'binary', isBinary: true };
  await writeFile(path.join(root, file.path), Buffer.from([0, 13, 10, 255]));
  const workspace = await bindWorkspace(root);
  const readBase = vi.fn(async () => null);

  await expect(diffP4Files(workspace, [file], {}, readBase)).resolves.toEqual({
    diffText: '', diffStats: { fileCount: 1, addedLines: 0, deletedLines: 0 },
  });
  expect(readBase).not.toHaveBeenCalled();
});
