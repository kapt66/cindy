import { describe, expect, it } from 'vitest';
import {
  buildMekaSubmitScopeTree,
  filterMekaSubmitScopeTree,
  type MekaSubmitScopeTreeNode,
} from '../mekaSubmitScopeTree';

const mekaScopeFile = (id: string, path: string) => ({ id, path, selected: false, suggested: false });

function mekaScopeFolder(node: MekaSubmitScopeTreeNode | undefined) {
  if (node?.kind !== 'folder') throw new Error('Expected a Meka scope folder');
  return node;
}

describe('Meka submit scope tree', () => {
  it('preserves separate same-path leaves and original file order for directory selection', () => {
    const first = mekaScopeFile('first', 'src/child/same.cpp');
    const middle = mekaScopeFile('middle', 'src/other.cpp');
    const last = mekaScopeFile('last', 'src/child/same.cpp');
    const [node] = buildMekaSubmitScopeTree([first, middle, last]);
    const folder = mekaScopeFolder(node);
    const child = mekaScopeFolder(folder.children[0]);

    expect(folder.children.map(entry => entry.name)).toEqual(['child', 'other.cpp']);
    expect(folder.fileIds).toEqual(['first', 'middle', 'last']);
    expect(child.fileIds).toEqual(['first', 'last']);
    expect(child.children).toEqual([
      { kind: 'file', id: 'first', name: 'same.cpp', file: first },
      { kind: 'file', id: 'last', name: 'same.cpp', file: last },
    ]);
  });

  it('does not group files across roots, fold case or resolve dot segments', () => {
    const tree = buildMekaSubmitScopeTree([
      mekaScopeFile('relative', 'src/file'),
      mekaScopeFile('posix', '/src/file'),
      mekaScopeFile('depot', '//server/share/src/file'),
      mekaScopeFile('unc', String.raw`\\server\share\src\file`),
      mekaScopeFile('other-share', String.raw`\\server\other\src\file`),
      mekaScopeFile('windows', String.raw`C:\src\.\..\File`),
      mekaScopeFile('windows-slashes', 'C:/src/file'),
      mekaScopeFile('drive-relative', 'C:src/file'),
      mekaScopeFile('other-drive', 'c:/src/file'),
    ]);
    const folders = tree.map(mekaScopeFolder);
    expect(folders.map(folder => [folder.path, folder.fileIds])).toEqual([
      ['src', ['relative']],
      ['/', ['posix']],
      ['//server', ['depot']],
      [String.raw`\\server\share`, ['unc']],
      [String.raw`\\server\other`, ['other-share']],
      ['C:\\', ['windows', 'windows-slashes']],
      ['C:', ['drive-relative']],
      ['c:/', ['other-drive']],
    ]);
    expect(new Set(folders.map(folder => folder.id)).size).toBe(folders.length);
    const source = mekaScopeFolder(folders[5].children[0]);
    const dot = mekaScopeFolder(source.children[0]);
    const dotDot = mekaScopeFolder(dot.children[0]);
    expect([dot.name, dotDot.name, dotDot.children[0].name]).toEqual(['.', '..', 'File']);
    expect(dotDot.path).toBe(String.raw`C:\src\.\..`);
  });

  it('prunes hidden descendants and keeps the remaining folders at their original paths and IDs', () => {
    const tree = buildMekaSubmitScopeTree([
      mekaScopeFile('one', 'root/left/same/file'),
      mekaScopeFile('two', 'root/right/same/file'),
      mekaScopeFile('hidden', 'root/left/same/file'),
      mekaScopeFile('three', 'root/left/same/other'),
      mekaScopeFile('unrelated', 'elsewhere/file'),
    ]);
    const visible = filterMekaSubmitScopeTree(tree, new Set(['three', 'two', 'one']));
    expect(visible).toHaveLength(1);
    const folder = mekaScopeFolder(visible[0]);
    const source = mekaScopeFolder(tree[0]);
    const left = mekaScopeFolder(mekaScopeFolder(folder.children[0]).children[0]);
    const sourceLeft = mekaScopeFolder(mekaScopeFolder(source.children[0]).children[0]);
    const right = mekaScopeFolder(mekaScopeFolder(folder.children[1]).children[0]);
    expect(folder.fileIds).toEqual(['one', 'two', 'three']);
    expect(left).toMatchObject({ path: 'root/left/same', name: 'same', id: sourceLeft.id, fileIds: ['one', 'three'] });
    expect(left.children.map(child => child.id)).toEqual(['one', 'three']);
    expect(right).toMatchObject({ path: 'root/right/same', name: 'same', fileIds: ['two'] });
    expect(right.id).not.toBe(left.id);
    expect(source.fileIds).toEqual(['one', 'two', 'hidden', 'three']);
    expect(filterMekaSubmitScopeTree(visible, new Set())).toEqual([]);
  });

  it('builds and prunes deep paths without losing their nesting or overflowing the stack', () => {
    const depth = 12_000;
    const path = 'deep/'.repeat(depth);
    const tree = buildMekaSubmitScopeTree([mekaScopeFile('keep', path + 'yes'), mekaScopeFile('hide', path + 'no')]);
    let [visible] = filterMekaSubmitScopeTree(tree, new Set(['keep']));
    expect(mekaScopeFolder(visible).fileIds).toEqual(['keep']);
    for (let level = 0; level < depth; level++) visible = mekaScopeFolder(visible).children[0];
    expect(visible).toMatchObject({ kind: 'file', id: 'keep', name: 'yes', file: { path: path + 'yes' } });
  });
});
