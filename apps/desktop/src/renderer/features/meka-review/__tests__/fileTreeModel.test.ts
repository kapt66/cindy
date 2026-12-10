import { describe, expect, it } from 'vitest';

import type { MekaReviewChangedFile } from '../../../../shared/meka-review-submit';
import { buildFileTree, directorySelection, fileTreeRows } from '../fileTreeModel';

const files: MekaReviewChangedFile[] = [
  { path: 'src/renderer/features/a.ts', action: 'edit' },
  { path: 'src/renderer/features/b.ts', action: 'add', unopened: true },
  { path: 'src/renderer/features/lib/c.ts', action: 'delete', conflict: true },
  { path: 'src/renderer/features/lib/d.ts', action: 'edit', lockedBy: 'beth' },
  { path: 'README.md', action: 'edit' },
];

describe('Meka review file tree', () => {
  it('compresses single-child folders and aggregates eligible paths and file counts', () => {
    const [folder, rootFile] = buildFileTree(files);
    expect(rootFile).toMatchObject({ kind: 'file', name: 'README.md' });
    if (folder.kind !== 'directory') throw new Error('Expected a directory');
    expect(folder).toMatchObject({
      name: 'src/renderer/features', path: 'src/renderer/features', fileCount: 4,
      selectablePaths: [files[0].path, files[1].path],
    });
    expect(folder.children[0]).toMatchObject({ name: 'lib', fileCount: 2, selectablePaths: [] });
    expect(directorySelection(folder.selectablePaths, new Set())).toEqual({ selected: 0, state: 'unchecked' });
    expect(directorySelection(folder.selectablePaths, new Set([files[0].path, files[2].path]))).toEqual({ selected: 1, state: 'indeterminate' });
    expect(directorySelection(folder.selectablePaths, new Set(folder.selectablePaths))).toEqual({ selected: 2, state: 'checked' });
  });

  it('automatically expands the matching path without changing the collapsed preference', () => {
    const matching = buildFileTree(files.filter(({ path }) => path.includes('lib/c')));
    expect(fileTreeRows(matching, () => true, false).map(({ node }) => node.name)).toEqual(['src/renderer/features/lib']);
    expect(fileTreeRows(matching, () => true, true).map(({ node, depth }) => [node.name, depth])).toEqual([
      ['src/renderer/features/lib', 0], ['c.ts', 1],
    ]);
    expect(buildFileTree([])).toEqual([]);
  });
});
