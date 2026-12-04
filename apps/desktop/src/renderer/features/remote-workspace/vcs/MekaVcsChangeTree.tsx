import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, Folder, FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { FileTypeIcon } from '@/components/ui/file-type-icon';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { MekaVcsChange } from '../../../../shared/meka-workspace-vcs';

type MekaTreeRow = {
  id: string;
  name: string;
  path: string;
  parent?: string;
  depth: number;
  children: MekaTreeRow[];
  change?: MekaVcsChange;
};

/** 变更列表的两种呈现：默认树状；平铺按完整相对路径排成单层。 */
export type MekaVcsChangeListMode = 'tree' | 'flat';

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
        folder = {
          id: 'folder:' + path,
          path,
          name: segment,
          parent: parent?.id,
          depth,
          children: [],
        };
        folders.set(path, folder);
        (parent?.children ?? roots).push(folder);
      }
      parent = folder;
    }
    const occurrence = occurrences.get(change.path) ?? 0;
    occurrences.set(change.path, occurrence + 1);
    (parent?.children ?? roots).push({
      id: JSON.stringify([change.path, occurrence]),
      path: change.path,
      parent: parent?.id,
      name,
      depth: segments.length,
      children: [],
      change,
    });
  }
  const sort = (rows: MekaTreeRow[]) => {
    rows.sort(
      (left, right) =>
        Number(!!left.change) - Number(!!right.change) ||
        left.name.localeCompare(right.name) ||
        left.id.localeCompare(right.id),
    );
    for (const row of rows) if (row.children.length) sort(row.children);
  };
  sort(roots);
  return roots;
}

/**
 * 平铺模式：每个文件一行、不带目录层级，显示完整仓库相对路径。
 *
 * 与树状共用同一套行渲染与键盘导航；这里只把路径直接摊平。重复路径（如 move 的两条记录）
 * 仍按出现顺序保留，id 与树状一致，避免键冲突。
 */
function mekaBuildFlatRows(changes: readonly MekaVcsChange[]): MekaTreeRow[] {
  const occurrences = new Map<string, number>();
  const rows = changes.map((change) => {
    const occurrence = occurrences.get(change.path) ?? 0;
    occurrences.set(change.path, occurrence + 1);
    return {
      id: JSON.stringify([change.path, occurrence]),
      name: change.path,
      path: change.path,
      depth: 0,
      children: [],
      change,
    };
  });
  rows.sort(
    (left, right) => left.path.localeCompare(right.path) || left.id.localeCompare(right.id),
  );
  return rows;
}

export interface MekaVcsFileAction {
  readonly id: string;
  readonly label: string;
  readonly variant?: 'default' | 'danger';
  readonly disabled?: boolean;
  /** 禁用原因的完整文案；菜单里直接显示，不只放在 title。 */
  readonly reason?: string;
  readonly run?: () => void;
}

interface MekaVcsFileActions {
  /** 旧调用方仍可用 canRevert/revert；新调用方优先用 actions 按文件动作分派。 */
  readonly canRevert?: (file: MekaVcsChange) => boolean;
  readonly revert?: (file: MekaVcsChange) => void;
  readonly actions?: (file: MekaVcsChange) => readonly MekaVcsFileAction[];
}

function mekaFileActionsFor(
  fileActions: MekaVcsFileActions | undefined,
  file: MekaVcsChange,
  t: (key: string) => string,
): readonly MekaVcsFileAction[] {
  if (fileActions?.actions) return fileActions.actions(file);
  if (!fileActions) return [];
  return [{
    id: 'restore',
    label: t('mekaWorkspaceVcs.revert'),
    variant: 'danger',
    disabled: !fileActions.canRevert?.(file),
    run: () => fileActions.revert?.(file),
  }];
}

export function MekaVcsChangeTree({
  changes,
  fileActions,
  mode = 'tree',
  onSelectFile,
}: {
  readonly changes: readonly MekaVcsChange[];
  readonly fileActions?: MekaVcsFileActions;
  readonly mode?: MekaVcsChangeListMode;
  /** `undefined` = 当前没有选中文件（例如只选中了目录行）。 */
  readonly onSelectFile?: (file: MekaVcsChange | undefined) => void;
}) {
  const { t } = useTranslation();
  const roots = useMemo(
    () => (mode === 'flat' ? mekaBuildFlatRows(changes) : mekaBuildTree(changes)),
    [changes, mode],
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [focused, setFocused] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [menu, setMenu] = useState<{ rowId: string; file: MekaVcsChange; x: number; y: number }>();
  const menuRow = useRef<string | undefined>(undefined);
  const tree = useRef<HTMLUListElement>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const previous = useRef<readonly MekaTreeRow[]>([]);
  const ownsFocus = useRef(false);
  const onSelectFileRef = useRef(onSelectFile);
  onSelectFileRef.current = onSelectFile;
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
  const tabStop =
    visible.find((item) => item.id === focused)?.id ??
    visible[
      Math.min(
        Math.max(
          0,
          previous.current.findIndex((item) => item.id === focused),
        ),
        visible.length - 1,
      )
    ]?.id;

  useEffect(() => {
    const releaseFocus = (event: PointerEvent) => {
      if (event.target instanceof Node && !tree.current?.contains(event.target))
        ownsFocus.current = false;
    };
    document.addEventListener('pointerdown', releaseFocus, true);
    return () => document.removeEventListener('pointerdown', releaseFocus, true);
  }, []);

  function fileOf(id: string | undefined): MekaVcsChange | undefined {
    return id === undefined ? undefined : visible.find((item) => item.id === id)?.change;
  }

  function selectItem(id: string | undefined) {
    setSelected(id);
    onSelectFileRef.current?.(fileOf(id));
  }

  useLayoutEffect(() => {
    if (focused !== tabStop && ownsFocus.current) {
      if (tabStop) rows.current.get(tabStop)?.focus();
      else {
        tree.current?.focus();
        selectItem(undefined);
      }
    } else if (selected && !items.all.has(selected)) {
      const selectedIndex = previous.current.findIndex((item) => item.id === selected);
      const start = Math.min(Math.max(0, selectedIndex), visible.length - 1);
      const next =
        visible.slice(start).find((item) => item.change)?.id ??
        visible.slice(0, start).findLast((item) => item.change)?.id;
      selectItem(next);
    }
    previous.current = visible;
    // `visible` 由 roots/collapsed 派生；回调走 ref，避免父组件内联函数每次渲染都重跑本效果。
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
    if (!file || !row) return false;
    // 鼠标右键任何变更文件都先弹出菜单（动作不可用时显示原因，不静默吞掉右键）；
    // 键盘 Shift+F10 对新 actions API 只在本文件至少有一个可执行动作时打开；旧 canRevert API
    // 保持原来的「没有可执行动作就不打断键盘」行为。
    const actions = mekaFileActionsFor(fileActions, file, t);
    const keyboardOpen = fileActions?.actions
      ? actions.some((action) => !action.disabled && !!action.run)
      : !!fileActions?.canRevert?.(file);
    if (!offset && !keyboardOpen) return false;
    row.focus();
    selectItem(item.id);
    menuRow.current = item.id;
    const rect = row.getBoundingClientRect();
    setMenu({ rowId: item.id, file, x: offset?.x ?? rect.left + 8, y: offset?.y ?? rect.bottom });
    return true;
  }

  function navigate(event: KeyboardEvent<HTMLLIElement>, item: MekaTreeRow) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const index = visible.indexOf(item);
    const branch = item.children.length > 0;
    const expanded = branch && !collapsed.has(item.id);
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      if (openFileMenu(item)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    let destination: string | undefined;
    switch (event.key) {
      case 'ArrowUp':
        destination = visible[index - 1]?.id;
        break;
      case 'ArrowDown':
        destination = visible[index + 1]?.id;
        break;
      case 'ArrowRight':
        if (mode === 'flat') return;
        if (branch && !expanded) toggle(item.id);
        else destination = item.children[0]?.id;
        break;
      case 'ArrowLeft':
        if (mode === 'flat') return;
        if (expanded) toggle(item.id);
        else destination = item.parent;
        break;
      case 'Enter':
      case ' ':
        if (branch) toggle(item.id);
        else selectItem(item.id);
        break;
      default:
        return;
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
    const FolderIcon = expanded ? FolderOpen : Folder;
    const Chevron = expanded ? ChevronDown : ChevronRight;
    const path = file?.previousPath ? file.previousPath + ' → ' + item.path : item.path;
    const label = mode === 'flat' ? item.path : item.name;
    const selectedRow = file !== undefined && selected === item.id;
    return (
      <li
        key={item.id}
        role="treeitem"
        aria-label={status ? path + ' · ' + status : path}
        aria-expanded={branch ? expanded : undefined}
        aria-selected={file ? selectedRow : undefined}
        aria-haspopup={file ? 'menu' : undefined}
        aria-keyshortcuts={file ? 'Shift+F10 ContextMenu' : undefined}
        tabIndex={item.id === tabStop ? 0 : -1}
        ref={(node) => {
          if (node) rows.current.set(item.id, node);
          else rows.current.delete(item.id);
        }}
        // 方向键移动不画 focus-visible 外框（用户明确要求去掉蓝色框）；焦点/选择由行背景表达。
        className="min-w-0 outline-none"
        onFocus={(event) => {
          if (event.currentTarget !== event.target) return;
          setFocused(item.id);
          if (file) selectItem(item.id);
          else selectItem(undefined);
        }}
        onKeyDown={(event) => navigate(event, item)}
      >
        <div
          title={status ? path + ' · ' + status : path}
          className={
            'flex min-w-0 cursor-default items-center gap-1.5 rounded-sm py-1 pr-2 ' +
            (selectedRow
              ? 'bg-sidebar-item-active font-medium text-sidebar-item-active-foreground'
              : focused === item.id
                ? 'bg-sidebar-item-hover'
                : 'hover:bg-sidebar-item-hover')
          }
          style={{ paddingInlineStart: mode === 'flat' ? 4 : 4 + Math.min(item.depth, 6) * 12 }}
          onContextMenu={(event) => {
            if (openFileMenu(item, { x: event.clientX, y: event.clientY })) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onClick={() => {
            rows.current.get(item.id)?.focus();
            if (branch) toggle(item.id);
            else selectItem(item.id);
          }}
        >
          {branch ? (
            <Chevron size={13} aria-hidden="true" className="shrink-0" />
          ) : (
            <span className="size-[13px] shrink-0" />
          )}
          {branch || file?.kind === 'dir' ? (
            <FolderIcon
              size={14}
              aria-hidden="true"
              className="shrink-0 text-[var(--text-secondary)]"
            />
          ) : (
            <FileTypeIcon name={item.name} className="shrink-0 text-[var(--text-secondary)]" />
          )}
          <span className="min-w-0 flex-1 truncate" title={mode === 'flat' ? path : undefined}>
            {label}
          </span>
          {status && (
            <span
              data-meka-vcs-change-badge={file.action}
              className={
                'shrink-0 rounded-[4px] px-1 py-px text-10 leading-[1.4] ' +
                (file.action === 'add' || file.action === 'untracked'
                  ? 'bg-[var(--diff-add-bg)] text-[var(--diff-add-fg)]'
                  : file.action === 'delete' || file.action === 'deleted'
                    ? 'bg-[var(--diff-del-bg)] text-[var(--diff-del-fg)]'
                    : file.action === 'conflicted'
                      ? 'bg-[var(--warning-bg-soft)] text-[var(--warning-fg)]'
                      : 'bg-[var(--surface-elevated)] text-[var(--text-secondary)]')
              }
            >
              {status}
            </span>
          )}
        </div>
        {expanded && <ul role="group">{item.children.map(renderRow)}</ul>}
      </li>
    );
  }

  return (
    <>
      <ul
        ref={tree}
        role="tree"
        aria-label={t('mekaWorkspaceVcs.title')}
        tabIndex={visible.length ? undefined : -1}
        data-meka-vcs-change-tree={mode}
        className="outline-none"
        onKeyDownCapture={(event) => {
          if (event.key === 'Tab') ownsFocus.current = false;
        }}
        onFocusCapture={() => {
          ownsFocus.current = true;
        }}
        onBlurCapture={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
            ownsFocus.current = false;
        }}
      >
        {roots.map(renderRow)}
      </ul>
      <DropdownMenu
        open={!!menu}
        onOpenChange={(open) => {
          if (!open) setMenu(undefined);
        }}
      >
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden="true"
            style={{
              position: 'fixed',
              left: menu?.x ?? 0,
              top: menu?.y ?? 0,
              width: 0,
              height: 0,
              pointerEvents: 'none',
            }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          sideOffset={2}
          aria-labelledby={undefined}
          aria-label={menu?.file.path}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (menuRow.current) rows.current.get(menuRow.current)?.focus();
          }}
        >
          {menu
            ? mekaFileActionsFor(fileActions, menu.file, t).map((action) => (
                <DropdownMenuItem
                  key={action.id}
                  variant={action.variant}
                  disabled={!!action.disabled || !action.run}
                  title={action.reason}
                  className="items-start"
                  onSelect={() => {
                    if (!action.disabled && action.run) action.run();
                  }}
                >
                  <span className="flex min-w-0 flex-col">
                    <span>{action.label}</span>
                    {action.disabled && action.reason ? (
                      <span className="mt-0.5 whitespace-normal text-11 font-normal text-[var(--text-secondary)]">
                        {action.reason}
                      </span>
                    ) : null}
                  </span>
                </DropdownMenuItem>
              ))
            : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
