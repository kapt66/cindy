import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { pickFileIcon, pickFolderIcon } from '@/features/cc-agent/workdir-browse/lib/fileIcon';
import { cn } from '@/lib/utils';
import type {
  MekaSubmitScope,
  MekaSubmitScopeFile,
  MekaSubmitScopeIntent,
} from '../../../../shared/mekaSubmitScope';
import type { MekaFlowAction } from '../../../../shared/mekaSubmitFlow';
import { getMekaSubmitScopeDefaultLayout, getMekaSubmitScopeTreeIndent } from '../mekaSubmitScopeLayout';
import { buildMekaSubmitScopeTree, filterMekaSubmitScopeTree, type MekaSubmitScopeTreeNode } from '../mekaSubmitScopeTree';

/**
 * Meka 提交流程卡的原生 scope 正文（body-only）。
 *
 * 从旧 `MekaSubmitScopeChooser` 抽出的选择 / 树 / 搜索 / 筛选 / 平铺逻辑，只保留
 * body 内容：顶部目标与计数、搜索、筛选与选择工具条、唯一滚动的文件清单。
 * 卡头、卡脚、第四行「使用原卡片」都不在这里——新的流程卡由宿主外壳渲染，
 * 旧 HTML 卡路径由 `MekaSubmitScopeChooser` 复用本组件并补回自己的卡头/卡脚。
 *
 * 选择结果通过 ref 暴露：footer 的批量动作要一次性把 `selection` 与 `intent`
 * 打包成 JSON 经 `scope.actions.batchAction` 派发（现行格式不变）。
 */

export interface MekaSubmitScopeBodyHandle {
  /** 按 `scope.files` 顺序的 `'1'/'0'` 串。 */
  selection: () => string;
  canContinue: () => boolean;
}

export interface MekaSubmitScopeBodyProps {
  scope: MekaSubmitScope;
  /** 派发在途时禁用整个正文（与旧卡 fieldset disabled 同语义）。 */
  disabled?: boolean;
  /** 旧卡卡头已经展示目标与计数；流程卡正文里要自己展示。 */
  showTargetCount?: boolean;
  onSelectionChange?: (state: { selected: number; total: number; canContinue: boolean }) => void;
  /** 供旧卡第四行显示「滚动查看更多文件」提示；流程卡不使用。 */
  onOverflowChange?: (overflows: boolean) => void;
}

type MekaScopeFilter = 'all' | 'selected' | 'suggested';

const mekaScopeToolbarRow = 'flex flex-wrap items-center gap-1 [@media(max-height:400px)]:grid [@media(max-height:400px)]:auto-cols-fr [@media(max-height:400px)]:grid-flow-col [@media(max-height:400px)]:items-stretch';
const mekaScopeToolbarButton = '[@media(max-height:400px)]:h-auto [@media(max-height:400px)]:min-h-6 [@media(max-height:400px)]:min-w-0 [@media(max-height:400px)]:whitespace-normal [@media(max-height:400px)]:px-1 [@media(max-height:400px)]:py-0.5 [@media(max-height:400px)]:text-center [@media(max-height:400px)]:text-12 [@media(max-height:400px)]:leading-3 [@media(max-height:400px)]:[overflow-wrap:anywhere]';

function mekaScopeRowClass(checked: boolean) {
  return cn(
    'flex h-7 w-full items-center gap-1.5 whitespace-nowrap rounded-lg pr-2 text-13 transition-colors',
    'has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-[var(--focus-ring)]',
    checked
      ? 'bg-sidebar-item-active font-medium text-sidebar-item-active-foreground'
      : 'text-foreground hover:bg-sidebar-item-hover',
  );
}

function mekaScopeRowMetaClass(checked: boolean) {
  return checked ? 'text-sidebar-item-active-foreground' : 'text-[var(--cmd-palette-item-meta)]';
}

function mekaScopeRowPadding(depth: number) {
  return 8 + getMekaSubmitScopeTreeIndent(depth);
}

function mekaScopeBasename(path: string): string {
  return path.split(/[\\/]/).at(-1) || path;
}

/** 一次动作在 scope 卡上的宿主语义：直接派发原 id，或打包选择结果走 batchAction。 */
export type MekaSubmitScopeActionTarget =
  | { kind: 'direct'; actionId: string }
  | { kind: 'batch'; intent: MekaSubmitScopeIntent };

/**
 * 把 footer 动作映射到 scope 的派发方式。
 *
 * - 动作声明了 `intent`（插件侧 continue=fl:done / save=fl:batch / back=bk）时，
 *   以声明为准：经 `batchAction` 一次性派发 `{scopeToken, selection, intent}`。
 * - `cancel` / `skip`：旧行为就是直接派发原 id（不携带选择）。
 * - 无 `intent` 时保留兼容推断：`back` 以及命中 `":save:r…"` / `":continue:r…"`
 *   的动作走 batchAction；`batchAction` 本身（动词不是 save/back）默认 continue。
 * - 其余插件动作（例如交给 Agent）直接派发原 id。
 */
export function resolveMekaSubmitScopeAction(
  scope: MekaSubmitScope,
  action: Pick<MekaFlowAction, 'id' | 'intent'>,
): MekaSubmitScopeActionTarget | undefined {
  const actionId = action.id;
  if (actionId === scope.actions.cancel || actionId === scope.actions.skip) {
    return { kind: 'direct', actionId };
  }
  if (action.intent) return { kind: 'batch', intent: action.intent };
  const verb = /:([A-Za-z][A-Za-z0-9_.-]{0,31}):r[1-9][0-9]{0,6}$/.exec(actionId)?.[1];
  if (actionId === scope.actions.back || verb === 'back') return { kind: 'batch', intent: 'back' };
  if (verb === 'save') return { kind: 'batch', intent: 'save' };
  if (actionId === scope.actions.batchAction || verb === 'continue' || verb === 'batch') {
    return { kind: 'batch', intent: 'continue' };
  }
  return { kind: 'direct', actionId };
}

export const MekaSubmitScopeBody = forwardRef<MekaSubmitScopeBodyHandle, MekaSubmitScopeBodyProps>(
  function MekaSubmitScopeBody({
    scope,
    disabled = false,
    showTargetCount = true,
    onSelectionChange,
    onOverflowChange,
  }, ref) {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<MekaScopeFilter>('all');
    const [layout, setLayout] = useState(() => getMekaSubmitScopeDefaultLayout(scope.files.length));
    const [expandedFolders, setExpandedFolders] = useState<ReadonlySet<string>>(() => new Set());
    const [filteredCollapsedFolders, setFilteredCollapsedFolders] = useState<ReadonlySet<string>>(() => new Set());
    // 「建议」文件默认勾选；用户之后手动取消只改本地 Set，不会因 effect 重新勾上。
    const [selected, setSelected] = useState(() => new Set(
      scope.files.filter(file => file.selected || file.suggested).map(file => file.id),
    ));
    const selectedRef = useRef(selected);
    selectedRef.current = selected;
    const mekaScrollRef = useRef<HTMLDivElement>(null);
    const mekaRowsRef = useRef<HTMLUListElement>(null);
    const needle = query.trim().toLowerCase();
    const filterActive = needle !== '' || filter !== 'all';
    const visible = useMemo(() => scope.files.filter(file => file.path.toLowerCase().includes(needle) &&
      (filter === 'all' || (filter === 'selected' ? selected.has(file.id) : file.suggested))),
    [scope.files, needle, filter, selected]);
    const visibleAllSelected = visible.every(file => selected.has(file.id));
    const tree = useMemo(() => buildMekaSubmitScopeTree(scope.files), [scope.files]);
    const visibleTree = useMemo(() => filterActive
      ? filterMekaSubmitScopeTree(tree, new Set(visible.map(file => file.id)))
      : tree, [filterActive, tree, visible]);

    useImperativeHandle(ref, () => ({
      selection: () => scope.files.map(file => selectedRef.current.has(file.id) ? '1' : '0').join(''),
      canContinue: () => selectedRef.current.size > 0,
    }), [scope.files]);

    const syncSelection = useCallback((next: ReadonlySet<string>) => {
      onSelectionChange?.({
        selected: next.size,
        total: scope.files.length,
        canContinue: next.size > 0,
      });
    }, [onSelectionChange, scope.files.length]);

    useEffect(() => {
      syncSelection(selected);
    }, [selected, syncSelection]);

    useEffect(() => {
      const pane = mekaScrollRef.current;
      const rows = mekaRowsRef.current;
      if (!pane || !rows) return;
      const updateOverflow = () => {
        onOverflowChange?.(pane.scrollHeight > pane.clientHeight + 1 || pane.scrollWidth > pane.clientWidth + 1);
      };
      updateOverflow();
      if (typeof ResizeObserver !== 'function') return;
      const observer = new ResizeObserver(updateOverflow);
      observer.observe(pane);
      observer.observe(rows);
      return () => observer.disconnect();
    }, [onOverflowChange]);

    function toggleMekaFiles(ids: readonly string[], checked: boolean) {
      setSelected(previous => {
        const next = new Set(previous);
        for (const id of ids) {
          if (checked) next.add(id);
          else next.delete(id);
        }
        return next;
      });
    }

    function toggleMekaFolder(id: string) {
      const setFolders = filterActive ? setFilteredCollapsedFolders : setExpandedFolders;
      setFolders(previous => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    }

    function renderMekaFile(file: MekaSubmitScopeFile, depth: number, showRelativePath: boolean) {
      const checked = selected.has(file.id);
      const name = mekaScopeBasename(file.path);
      const Icon = pickFileIcon(name);
      const metaClass = mekaScopeRowMetaClass(checked);
      const detail = [file.action, file.changelist, file.suggested ? t('mekaSubmitScope.suggested') : ''].filter(Boolean).join(' · ');
      // 扁平列表显示仓内相对路径（目录 muted、文件名正常、单行截断）：重名文件靠目录区分。
      const directory = showRelativePath && file.path.length > name.length
        ? file.path.slice(0, file.path.length - name.length)
        : '';
      return (
        <li key={file.id} className="min-w-0">
          <label title={t('mekaSubmitScope.repoPath', { path: file.path })} className={cn(mekaScopeRowClass(checked), 'min-w-0 cursor-pointer')}
            style={{ paddingInlineStart: mekaScopeRowPadding(depth) }}>
            {layout === 'folders' && <span aria-hidden className="w-7 shrink-0" />}
            <Checkbox checked={checked}
              onChange={event => toggleMekaFiles([file.id], event.currentTarget.checked)}
              aria-label={file.path} />
            <Icon size={14} strokeWidth={1.75} aria-hidden className={cn('shrink-0', metaClass)} />
            {showRelativePath ? (
              <span className="flex min-w-0 flex-1 items-center overflow-hidden">
                {directory ? (
                  <span className={cn('min-w-0 max-w-[45%] shrink-0 truncate text-12', metaClass)}>{directory}</span>
                ) : null}
                <span className="min-w-0 flex-1 truncate text-13">{name}</span>
              </span>
            ) : (
              <span className="min-w-0 truncate">{name}</span>
            )}
            {detail && (
              <span className={cn('min-w-0 max-w-[45%] shrink-0 truncate pl-2 text-12', metaClass)}>{detail}</span>
            )}
          </label>
        </li>
      );
    }

    function renderMekaTree(nodes: readonly MekaSubmitScopeTreeNode[], depth = 0): ReactNode {
      return nodes.map(node => {
        if (node.kind === 'file') return renderMekaFile(node.file, depth, false);
        const expanded = filterActive ? !filteredCollapsedFolders.has(node.id) : expandedFolders.has(node.id);
        const count = node.fileIds.reduce((total, id) => total + Number(selected.has(id)), 0);
        const checked = count === node.fileIds.length;
        const countLabel = t(filterActive ? 'mekaSubmitScope.folderMatchingCount' : 'mekaSubmitScope.count', {
          selected: count, total: node.fileIds.length,
        });
        const Chevron = expanded ? ChevronDown : ChevronRight;
        const Icon = pickFolderIcon(expanded);
        const metaClass = mekaScopeRowMetaClass(checked);
        return (
          <li key={node.id}>
            <div className={mekaScopeRowClass(checked)} style={{ paddingInlineStart: mekaScopeRowPadding(depth) }}>
              <button type="button" aria-expanded={expanded} aria-label={t('mekaSubmitScope.toggleFolder', { path: node.path })}
                className={cn('grid size-7 shrink-0 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]', metaClass)}
                onClick={() => toggleMekaFolder(node.id)}><Chevron size={12} strokeWidth={2} aria-hidden /></button>
              <label title={t('mekaSubmitScope.repoPath', { path: node.path })} className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5">
                <Checkbox checked={checked} indeterminate={count > 0 && !checked}
                  onChange={event => toggleMekaFiles(node.fileIds, event.currentTarget.checked)}
                  aria-label={t(filterActive ? 'mekaSubmitScope.toggleMatchingFiles' : 'mekaSubmitScope.toggleFolderFiles', { path: node.path, countLabel })} />
                <Icon size={14} strokeWidth={1.75} aria-hidden className={cn('shrink-0', metaClass)} />
                <span>{node.name}</span>
                <span className={cn('pl-2 text-12', metaClass)}>{countLabel}</span>
              </label>
            </div>
            {expanded && <ul>{renderMekaTree(node.children, depth + 1)}</ul>}
          </li>
        );
      });
    }

    return (
      <fieldset
        disabled={disabled}
        className={cn(
          'flex h-full min-h-0 min-w-0 flex-col gap-1.5 px-2.5 [@media(max-height:400px)]:gap-1 [@media(max-height:400px)]:px-1.5',
          showTargetCount ? 'pt-2' : 'pt-0',
        )}
      >
        {showTargetCount ? (
          <div className="flex min-w-0 items-baseline gap-2">
            <div title={scope.targetLabel} className="min-w-0 flex-1 truncate text-12 text-[var(--text-secondary)]">{scope.targetLabel}</div>
            <span aria-live="polite" className="shrink-0 text-12 text-[var(--text-secondary)]">
              {t('mekaSubmitScope.count', { selected: selected.size, total: scope.files.length })}
            </span>
          </div>
        ) : null}
        <Input size="sm" className="w-full" type="search" value={query}
          onChange={value => { setQuery(value); setFilteredCollapsedFolders(new Set()); }}
          ariaLabel={t('mekaSubmitScope.search')} placeholder={t('mekaSubmitScope.search')} />
        <div className={mekaScopeToolbarRow}>
          {(['folders', 'flat'] as const).map(mode => (
            <Button key={mode} compact size="sm" className={mekaScopeToolbarButton} variant={layout === mode ? 'primary' : 'secondary'}
              aria-pressed={layout === mode} onClick={() => setLayout(mode)}>{t(`mekaSubmitScope.${mode}`)}</Button>
          ))}
          {(['all', 'selected', 'suggested'] as const).map(mode => (
            <Button key={mode} compact size="sm" className={mekaScopeToolbarButton} variant={filter === mode ? 'primary' : 'secondary'}
              aria-pressed={filter === mode} onClick={() => { setFilter(mode); setFilteredCollapsedFolders(new Set()); }}>{t(`mekaSubmitScope.${mode}`)}</Button>
          ))}
        </div>
        <div className={mekaScopeToolbarRow}>
          <Button compact size="sm" className={mekaScopeToolbarButton} variant="secondary" disabled={visibleAllSelected}
            onClick={() => setSelected(previous => new Set([...previous, ...visible.map(file => file.id)]))}>
            {t('mekaSubmitScope.selectShown', { count: visible.length })}
          </Button>
          <Button compact size="sm" className={mekaScopeToolbarButton} variant="secondary" disabled={!selected.size}
            onClick={() => setSelected(new Set())}>{t('mekaSubmitScope.clear')}</Button>
          <Button compact size="sm" className={mekaScopeToolbarButton} variant="secondary" disabled={!scope.files.some(file => file.suggested)}
            onClick={() => setSelected(new Set(scope.files.filter(file => file.suggested).map(file => file.id)))}>
            {t('mekaSubmitScope.useSuggested')}
          </Button>
        </div>
        <div ref={mekaScrollRef} tabIndex={0} role="region" aria-label={t('mekaSubmitScope.title')}
          className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain border-y border-border [scrollbar-gutter:stable] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring)]">
          <ul ref={mekaRowsRef} className="w-full px-1 py-1">
            {!visible.length && <li className="p-2 text-12 text-muted-foreground">{t('mekaSubmitScope.empty')}</li>}
            {layout === 'folders' ? renderMekaTree(visibleTree) : visible.map(file =>
              renderMekaFile(file, 0, true))}
          </ul>
        </div>
      </fieldset>
    );
  },
);
