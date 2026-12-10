import type { MekaReviewChangedFile } from '../../../shared/meka-review-submit';
import { selectablePaths } from './selectionPolicy';

interface FileNode {
  kind: 'file';
  name: string;
  file: MekaReviewChangedFile;
}

interface DirectoryNode {
  kind: 'directory';
  name: string;
  path: string;
  children: FileTreeNode[];
  selectablePaths: string[];
  fileCount: number;
}

export type FileTreeNode = DirectoryNode | FileNode;

interface DirectoryDraft {
  directories: Map<string, DirectoryDraft>;
  files: FileNode[];
}

function toNodes(directory: DirectoryDraft, parentPath: string): FileTreeNode[] {
  const folders: DirectoryNode[] = [];
  for (const [segment, child] of directory.directories) {
    let name = segment;
    let leaf = child;
    while (leaf.files.length === 0 && leaf.directories.size === 1) {
      const [nextName, next] = leaf.directories.entries().next().value!;
      name += '/' + nextName;
      leaf = next;
    }
    const path = parentPath ? parentPath + '/' + name : name;
    const children = toNodes(leaf, path);
    const fileCount = children.reduce((sum, node) => sum + (node.kind === 'file' ? 1 : node.fileCount), 0);
    const paths = children.flatMap((node) => node.kind === 'file' ? selectablePaths([node.file]) : node.selectablePaths);
    folders.push({ kind: 'directory', name, path, children, selectablePaths: paths, fileCount });
  }
  folders.sort((left, right) => left.name.localeCompare(right.name));
  directory.files.sort((left, right) => left.name.localeCompare(right.name));
  return [...folders, ...directory.files];
}

export function buildFileTree(files: readonly MekaReviewChangedFile[]): FileTreeNode[] {
  const root: DirectoryDraft = { directories: new Map(), files: [] };
  for (const file of files) {
    const segments = file.path.split(/[\\/]/);
    const name = segments.pop() ?? file.path;
    let directory = root;
    for (const segment of segments) {
      let child = directory.directories.get(segment);
      if (!child) {
        child = { directories: new Map(), files: [] };
        directory.directories.set(segment, child);
      }
      directory = child;
    }
    directory.files.push({ kind: 'file', name, file });
  }
  return toNodes(root, '');
}

export function fileTreeRows(nodes: readonly FileTreeNode[], isCollapsed: (path: string) => boolean, searching: boolean) {
  const rows: { node: FileTreeNode; depth: number }[] = [];
  const visit = (node: FileTreeNode, depth: number) => {
    rows.push({ node, depth });
    if (node.kind === 'directory' && (searching || !isCollapsed(node.path))) {
      for (const child of node.children) visit(child, depth + 1);
    }
  };
  for (const node of nodes) visit(node, 0);
  return rows;
}

export function directorySelection(paths: readonly string[], selection: ReadonlySet<string>) {
  const selected = paths.reduce((count, path) => count + Number(selection.has(path)), 0);
  const state = selected === 0 ? 'unchecked' : selected === paths.length ? 'checked' : 'indeterminate';
  return { selected, state } as const;
}
