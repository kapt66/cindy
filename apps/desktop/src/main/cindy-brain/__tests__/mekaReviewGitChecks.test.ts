import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { evaluateAutoFixGuards } from '../../meka-p4-host/p4Guards.js';
import { captureGitRepair, diffAfterBytes, readMcprHeadFileSize } from '../mekaReviewGitChecks.js';

const path = 'src/empty.txt';
const file = { path, action: 'add', filetype: '', isBinary: false, isExclusiveLock: false };
const result = (diff: string) => ({ diff, binary: false, truncated: false, lines: 0 });
const digest = (content: string) => createHash('sha256').update(content).digest('hex');

it('checks the digest for a new empty file patch', () => {
  const patch = result(`diff --git a/${path} b/${path}\nnew file mode 100644\nindex 0000000..e69de29\n`);
  expect(diffAfterBytes(path, patch, false, digest(''))).toEqual(Buffer.alloc(0));
  expect(() => diffAfterBytes(path, patch, false, digest('wrong'))).toThrow('Remote Git content differs');
});

it.each(['', 'text without final newline', 'text\n'])('turns an untracked file into a single patch with the original digest %j', async content => {
  const captured = await captureGitRepair([file], async () => result(`Untracked file: ${path}\n\n${content}`));
  expect(captured.fileDigests).toEqual({ [path]: digest(content) });
  expect(captured.emptyAddPaths).toEqual(new Set(content ? [] : [path]));
  expect(diffAfterBytes(path, result(captured.diffText), true)).toEqual(Buffer.from(content));
  expect(evaluateAutoFixGuards({ authorizedPaths: [path], currentFiles: [file], diffText: captured.diffText,
    requiredDiffPaths: content ? [path] : [] }).passed).toBe(true);
});

it('rejects binary metadata at a different remote commit', async () => {
  await expect(readMcprHeadFileSize(async ({ route }) => ({ ok: true, route, contractVersion: 1,
    output: { commitSha: 'other', entries: [{ path, type: 'file', size: 1 }] } }), 'instance', path, 'head')).rejects.toThrow('snapshot changed');
});
