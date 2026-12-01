import type { MekaSubmitScopeFile } from '../../../shared/mekaSubmitScope';

interface MekaSubmitScopeTreeFolder {
  kind: 'folder';
  id: string;
  name: string;
  path: string;
  children: readonly MekaSubmitScopeTreeNode[];
  fileIds: readonly string[];
}

export type MekaSubmitScopeTreeNode = MekaSubmitScopeTreeFolder | {
  kind: 'file';
  id: string;
  name: string;
  file: MekaSubmitScopeFile;
};

interface MekaScopeTreeBranch {
  children: MekaSubmitScopeTreeNode[];
  folders: Map<string, MekaScopeTreeBranch>;
  node?: MekaSubmitScopeTreeFolder;
}

function addMekaScopeFolder(
  parent: MekaScopeTreeBranch,
  key: string,
  name: string,
  path: string,
  branches: MekaScopeTreeBranch[],
): MekaScopeTreeBranch {
  const existing = parent.folders.get(key);
  if (existing) return existing;
  const children: MekaSubmitScopeTreeNode[] = [];
  const node: MekaSubmitScopeTreeFolder = {
    kind: 'folder', id: (parent.node?.id ?? 'meka-folder') + '/' + key,
    name, path, children, fileIds: [],
  };
  const branch = { children, folders: new Map<string, MekaScopeTreeBranch>(), node };
  parent.folders.set(key, branch);
  parent.children.push(node);
  branches.push(branch);
  return branch;
}

function mekaScopePathRoot(path: string): string {
  return /^(?:[A-Za-z]:[\\/]?|\\\\[^\\/]+[\\/]+[^\\/]+(?=[\\/]+[^\\/])|\/\/[^\\/]+(?=[\\/]+[^\\/])|[\\/]+)/.exec(path)?.[0] ?? '';
}

export function buildMekaSubmitScopeTree(files: readonly MekaSubmitScopeFile[]): readonly MekaSubmitScopeTreeNode[] {
  const root: MekaScopeTreeBranch = { children: [], folders: new Map() };
  const branches: MekaScopeTreeBranch[] = [];
  const positions = new Map<MekaSubmitScopeTreeNode, readonly number[]>();

  files.forEach((file, position) => {
    const pathRoot = mekaScopePathRoot(file.path);
    const parts = [...file.path.slice(pathRoot.length).matchAll(/[^\\/]+/g)];
    let parent = root;
    if (pathRoot && parts.length) {
      const rootKey = pathRoot.startsWith('\\\\')
        ? '\\\\' + pathRoot.slice(2).replace(/[\\/]+/g, '/')
        : pathRoot.replace(/^([A-Za-z]:)\\$/, '$1/');
      parent = addMekaScopeFolder(root, '/' + rootKey, pathRoot, pathRoot, branches);
    }
    const basename = parts.pop()?.[0] ?? file.path;
    for (const part of parts) {
      const name = part[0];
      const path = file.path.slice(0, pathRoot.length + part.index + name.length);
      parent = addMekaScopeFolder(parent, name, name, path, branches);
    }
    const node: MekaSubmitScopeTreeNode = { kind: 'file', id: file.id, name: basename, file };
    parent.children.push(node);
    positions.set(node, [position]);
  });

  for (let index = branches.length - 1; index >= 0; index--) {
    const { node, children } = branches[index];
    if (!node) continue;
    const onlyChild = children.length === 1 ? children[0] : undefined;
    if (onlyChild?.kind === 'folder') {
      node.fileIds = onlyChild.fileIds;
      positions.set(node, positions.get(onlyChild)!);
    } else {
      const ordered = children.flatMap(child => positions.get(child)!).sort((left, right) => left - right);
      node.fileIds = ordered.map(position => files[position].id);
      positions.set(node, ordered);
    }
  }
  return root.children;
}

interface MekaScopeTreeFilterFrame {
  source: readonly MekaSubmitScopeTreeNode[];
  visible: MekaSubmitScopeTreeNode[];
  index: number;
  folder?: MekaSubmitScopeTreeFolder;
}

export function filterMekaSubmitScopeTree(
  tree: readonly MekaSubmitScopeTreeNode[],
  visibleFileIds: ReadonlySet<string>,
): readonly MekaSubmitScopeTreeNode[] {
  const frames: MekaScopeTreeFilterFrame[] = [{ source: tree, visible: [], index: 0 }];
  while (frames.length) {
    const frame = frames[frames.length - 1];
    const node = frame.source[frame.index++];
    if (node?.kind === 'folder') {
      frames.push({ source: node.children, visible: [], index: 0, folder: node });
    } else if (node) {
      if (visibleFileIds.has(node.id)) frame.visible.push(node);
    } else {
      frames.pop();
      const { folder, visible, source } = frame;
      const unchanged = visible.length === source.length && visible.every((child, index) => child === source[index]);
      if (!folder) return unchanged ? tree : visible;
      if (!visible.length) continue;
      const parent = frames[frames.length - 1];
      if (unchanged) {
        parent.visible.push(folder);
      } else {
        const onlyChild = visible.length === 1 ? visible[0] : undefined;
        const fileIds = onlyChild?.kind === 'folder' ? onlyChild.fileIds
          : onlyChild ? [onlyChild.id] : folder.fileIds.filter(id => visibleFileIds.has(id));
        parent.visible.push({ ...folder, children: visible, fileIds });
      }
    }
  }
  return [];
}
