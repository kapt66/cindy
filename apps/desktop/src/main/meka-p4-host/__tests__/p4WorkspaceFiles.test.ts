import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { bindWorkspace, workspaceReviewDigests } from '../p4WorkspaceFiles';

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'meka-p4-digest-test-')));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it.each(['text', 'unicode', 'utf8+x'])('normalizes only CRLF byte pairs in %s', async filetype => {
  const workspace = await bindWorkspace(root);
  const prefix = 'x'.repeat(64 * 1024 - 1);
  const crlf = prefix + '\r\nnext\rinside\r\nend\r';
  const lf = prefix + '\nnext\rinside\nend\r';
  const files = [{ path: 'crlf', filetype }, { path: 'lf', filetype }];
  await writeFile(path.join(root, 'crlf'), crlf);
  await writeFile(path.join(root, 'lf'), lf);

  expect(await workspaceReviewDigests(workspace, files)).toEqual({
    raw: { crlf: hash(crlf), lf: hash(lf) }, review: { crlf: hash(lf), lf: hash(lf) },
  });
  expect(await readFile(path.join(root, 'crlf'), 'utf8')).toBe(crlf);
});

it.each(['binary+l', 'ubinary', 'symlink', 'apple', 'resource', 'utf16'])('hashes %s with its original bytes', async filetype => {
  const workspace = await bindWorkspace(root);
  const bytes = Buffer.from([0, 0x0d, 0x0a, 0xff]);
  await writeFile(path.join(root, 'data.txt'), bytes);

  await expect(workspace.reviewDigests('data.txt', filetype)).resolves.toEqual({ raw: hash(bytes), review: hash(bytes) });
});
