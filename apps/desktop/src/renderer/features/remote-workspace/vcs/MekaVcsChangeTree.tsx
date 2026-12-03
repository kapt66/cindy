import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AlertTriangle, ArrowRightLeft, ChevronDown, ChevronRight, CircleDot, FilePlus, Folder, FolderOpen, Minus, Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { FileTypeIcon } from '@/components/ui/file-type-icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { MekaVcsChange } from '../../../../shared/meka-workspace-vcs';

type MekaTreeRow = {
  id: string; name: string; path: string; parent?: string; depth: number;
  children: MekaTreeRow[]; change?: MekaVcsChange;
};

const mekaStatusIcons = {
  add: FilePlus, edit: Pencil, delete: Minus, move: ArrowRightLeft, untracked: CircleDot,
  modified: Pencil, deleted: Minus, staged: CircleDot, mekaStagedModified: Pencil, conflicted: AlertTriangle,
};

function mekaBuildTree(changes: readonly MekaVcsChange[]) {
  const roots: MekaTreeRow[] = [];
  const folders = new Map<string, MekaTreeRow>();
  const occurrences = new Map<string, number>();
  for (const change of changes) {
    const segments = change.path.split('/');
    const name = segments.pop() || change.path;
    let parent: MekaTreeRow | undefined;
    let path = '';
    for (const [depth, segment] of segments.entries()) {
      path = depth === 0 ? segment : path + '/' + segment;
      let folder = folders.get(path);
      if (!folder) {
        folder = { id: 'folder:' + path, path, name: segment, parent: parent?.id, depth, children: [] };
        folders.set(path, folder);
        (parent?.children ?? roots).push(folder);
      }
      parent = folder;
    }
    const occurrence = occurrences.get(change.path) ?? 0;
    occurrences.set(change.path, occurrence + 1);
    (parent?.children ?? roots).push({
      id: JSON.stringify([change.path, occurrence]), path: change.path, parent: parent?.id,
      name, depth: segments.length, children: [], change,
    });
  }
  const sort = (rows: MekaTreeRow[]) => {
    rows.sort((left, right) => Number(!!left.change) - Number(!!right.change) ||
      left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
    for (const row of rows) if (row.children.length) sort(row.children);
  };
  sort(roots);
  return roots;
}

interface MekaVcsFileActions {
  readonly canRevert: (file: MekaVcsChange) => boolean;
  readonly revert: (file: MekaVcsChange) => void;
}

export function MekaVcsChangeTree({ changes, fileActions }: {
  readonly changes: readonly MekaVcsChange[];
  readonly fileActions?: MekaVcsFileActions;
}) {
  const { t } = useTranslation();
  const roots = useMemo(() => mekaBuildTree(changes), [changes]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [focused, setFocused] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [menu, setMenu] = useState<{ rowId: string; file: MekaVcsChange; x: number; y: number }>();
  const menuRow = useRef<string | undefined>(undefined);
  const tree = useRef<HTMLUListElement>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const previous = useRef<readonly MekaTreeRow[]>([]);
  const ownsFocus = useRef(false);
  const items = useMemo(() => {
    const all = new Set<string>();
    const visible: MekaTreeRow[] = [];
    const visit = (rows: MekaTreeRow[], shown: boolean) => {
      for (const row of rows) {
        all.add(row.id);
        if (shown) visible.push(row);
        visit(row.children, shown && !collapsed.has(row.id));
      }
    };
    visit(roots, true);
    return { all, visible };
  }, [roots, collapsed]);
  const { visible } = items;
  const tabStop = visible.find((item) => item.id === focused)?.id ??
    visible[Math.min(Math.max(0, previous.current.findIndex((item) => item.id === focused)), visible.length - 1)]?.id;

  useEffect(() => {
    const releaseFocus = (event: PointerEvent) => {
      if (event.target instanceof Node && !tree.current?.contains(event.target)) ownsFocus.current = false;
    };
    document.addEventListener('pointerdown', releaseFocus, true);
    return () => document.removeEventListener('pointerdown', releaseFocus, true);
  }, []);

  useLayoutEffect(() => {
    if (focused !== tabStop && ownsFocus.current) {
      if (tabStop) rows.current.get(tabStop)?.focus();
      else {
        tree.current?.focus();
        setSelected(undefined);
      }
    } else if (selected && !items.all.has(selected)) {
      const selectedIndex = previous.current.findIndex((item) => item.id === selected);
      const start = Math.min(Math.max(0, selectedIndex), visible.length - 1);
      setSelected(visible.slice(start).find((item) => item.change)?.id ??
        visible.slice(0, start).findLast((item) => item.change)?.id);
    }
    previous.current = visible;
  }, [focused, items.all, selected, tabStop, visible]);

  function toggle(id: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function openFileMenu(item: MekaTreeRow, offset?: { x: number; y: number }) {
    const file = item.change;
    const row = rows.current.get(item.id);
    if (!file || !row || !fileActions?.canRevert(file)) return false;
    row.focus();
    setSelected(item.id);
    menuRow.current = item.id;
    const rect = row.getBoundingClientRect();
    setMenu({ rowId: item.id, file, x: offset?.x ?? rect.left + 8, y: offset?.y ?? rect.bottom });
    return true;
  }

  function navigate(event: KeyboardEvent<HTMLLIElement>, item: MekaTreeRow) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = visible.indexOf(item);
    const branch = item.children.length > 0;
    const expanded = branch && !collapsed.has(item.id);
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      if (openFileMenu(item)) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    let destination: string | undefined;
    switch (event.key) {
      case 'ArrowUp': destination = visible[index - 1]?.id; break;
      case 'ArrowDown': destination = visible[index + 1]?.id; break;
      case 'ArrowRight':
        if (branch && !expanded) toggle(item.id);
        else destination = item.children[0]?.id;
        break;
      case 'ArrowLeft':
        if (expanded) toggle(item.id);
        else destination = item.parent;
        break;
      case 'Enter':
      case ' ':
        if (branch) toggle(item.id);
        else setSelected(item.id);
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (destination) rows.current.get(destination)?.focus();
  }

  function renderRow(item: MekaTreeRow) {
    const branch = item.children.length > 0;
    const expanded = branch && !collapsed.has(item.id);
    const file = item.change;
    const status = file && t('mekaWorkspaceVcs.change.' + file.action);
    const StatusIcon = file && mekaStatusIcons[file.action];
    const FolderIcon = expanded ? FolderOpen : Folder;
    const Chevron = expanded ? ChevronDown : ChevronRight;
    const path = file?.previousPath ? file.previousPath + ' → ' + item.path : item.path;
    return <li key={item.id} role="treeitem" aria-label={status ? path + ' · ' + status : path}
      aria-expanded={branch ? expanded : undefined} aria-selected={file ? selected === item.id : undefined}
      aria-haspopup={file && fileActions?.canRevert(file) ? 'menu' : undefined}
      aria-keyshortcuts={file && fileActions?.canRevert(file) ? 'Shift+F10 ContextMenu' : undefined}
      tabIndex={item.id === tabStop ? 0 : -1}
      ref={(node) => { if (node) rows.current.set(item.id, node); else rows.current.delete(item.id); }}
      className="min-w-0 outline-none [&:focus-visible>div]:outline [&:focus-visible>div]:-outline-offset-1 [&:focus-visible>div]:outline-[var(--focus-ring)]"
      onFocus={(event) => {
        if (event.currentTarget !== event.target) return;
        setFocused(item.id);
        setSelected(file ? item.id : undefined);
      }}
      onKeyDown={(event) => navigate(event, item)}>
      <div title={status ? path + ' · ' + status : path}
        className={'flex min-w-0 cursor-default items-center gap-1.5 rounded-sm py-1 pe-2 ' +
          (selected === item.id ? 'bg-sidebar-item-active font-medium text-sidebar-item-active-foreground' : 'hover:bg-sidebar-item-hover')}
        style={{ paddingInlineStart: 4 + Math.min(item.depth, 6) * 12 }}
        onContextMenu={(event) => {
          if (openFileMenu(item, { x: event.clientX, y: event.clientY })) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onClick={() => {
          rows.current.get(item.id)?.focus();
          if (branch) toggle(item.id);
          else setSelected(item.id);
        }}>
        {branch ? <Chevron size={13} aria-hidden="true" className="shrink-0" /> : <span className="size-[13px] shrink-0" />}
        {branch || file?.kind === 'dir' ? <FolderIcon size={14} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
          : <FileTypeIcon name={item.name} className="shrink-0 text-[var(--text-secondary)]" />}
        <span className="min-w-0 flex-1 truncate">{item.name}</span>
        {StatusIcon && <StatusIcon size={14} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />}
      </div>
      {expanded && <ul role="group">{item.children.map(renderRow)}</ul>}
    </li>;
  }

  return <><ul ref={tree} role="tree" aria-label={t('mekaWorkspaceVcs.title')} tabIndex={visible.length ? undefined : -1}
    onKeyDownCapture={(event) => { if (event.key === 'Tab') ownsFocus.current = false; }}
    onFocusCapture={() => { ownsFocus.current = true; }}
    onBlurCapture={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) ownsFocus.current = false;
    }}>
    {roots.map(renderRow)}
  </ul>
    <DropdownMenu open={!!menu && !!fileActions?.canRevert(menu.file)} onOpenChange={(open) => { if (!open) setMenu(undefined); }}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden="true" style={{ position: 'fixed', left: menu?.x ?? 0, top: menu?.y ?? 0,
          width: 0, height: 0, pointerEvents: 'none' }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={2} aria-labelledby={undefined} aria-label={menu?.file.path}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (menuRow.current) rows.current.get(menuRow.current)?.focus();
        }}>
        <DropdownMenuItem variant="danger" onSelect={() => {
          if (menu && fileActions?.canRevert(menu.file)) fileActions.revert(menu.file);
        }}>{t('mekaWorkspaceVcs.revert')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </>;
}
