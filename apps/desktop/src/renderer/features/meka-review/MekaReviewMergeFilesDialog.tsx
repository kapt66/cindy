import * as Dialog from '@radix-ui/react-dialog';
import { ChevronDown, ChevronRight, Folder, FolderOpen, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';

import type { MekaReviewDesktopSubmitBridge, MekaReviewFileDiffResponse, MekaReviewMergePreviewRun } from '../../../shared/meka-review-submit';
import { buildFileTree, fileTreeRows } from './fileTreeModel';
import { MergeRepositoryLink } from './MekaReviewMergePreview';
import { REVIEW_FILES_PANEL, ReviewFileDiffContent, useReviewFileView } from './MekaReviewRepoFilesDialog';
import { PICKER_FOOTER, PICKER_TITLE } from './types';

const actionLabels = { add: 'A', edit: 'M', delete: 'D', rename: 'R', unknown: '?' };
const rowClass = 'flex min-h-8 w-full items-center gap-2 rounded-md px-3 py-1.5 text-left hover:bg-[var(--surface-hover-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]';
type DiffCache = Map<string, Promise<MekaReviewFileDiffResponse>>;
type DiffState = { key: string; result: MekaReviewFileDiffResponse | null };

export function MekaReviewMergeFilesDialog({ run, requestId, fetchFileDiff, cache, onClose, onCloseAutoFocus }: {
  run: MekaReviewMergePreviewRun;
  requestId: string;
  fetchFileDiff: MekaReviewDesktopSubmitBridge['fetchFileDiff'];
  cache: DiffCache;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [view, setView] = useReviewFileView();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedPath, setExpandedPath] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [diffState, setDiffState] = useState<DiffState>();
  const search = query.trim().toLowerCase();
  const files = useMemo(() => new Map(run.files.filter(file => file.path.toLowerCase().includes(search)).map(file => [file.path, file])),
    [run.files, search]);
  const tree = useMemo(() => view === 'tree' ? buildFileTree([...files.keys()].map(path => ({ path, action: 'edit', binary: false }))) : [],
    [files, view]);
  const requestKey = expandedPath === undefined ? undefined : JSON.stringify([run.runId, run.revision, expandedPath]);

  useEffect(() => {
    if (expandedPath === undefined || !requestKey) return;
    let active = true;
    let request = cache.get(requestKey);
    if (!request) {
      request = Promise.resolve().then(() => {
        if (!fetchFileDiff) throw new Error('File changes unavailable');
        return fetchFileDiff({ requestId, runId: run.runId, path: expandedPath });
      });
      cache.set(requestKey, request);
      if (cache.size > 24) cache.delete(cache.keys().next().value!);
    }
    void request.then(result => {
      if (active) setDiffState({ key: requestKey, result });
    }, () => {
      if (cache.get(requestKey) === request) cache.delete(requestKey);
      if (active) setDiffState({ key: requestKey, result: null });
    });
    return () => { active = false; };
  }, [attempt, cache, expandedPath, fetchFileDiff, requestId, requestKey, run.runId]);

  const searchLabel = t('mekaReviewSubmit.filesSearchPlaceholder', '筛选文件路径…');
  const renderFile = (file: MekaReviewMergePreviewRun['files'][number], name: string, depth = 0) => {
    const expanded = expandedPath === file.path;
    const state = diffState?.key === requestKey ? diffState : undefined;
    return <li key={file.path}>
      <button type="button" className={rowClass} style={{ paddingInlineStart: 12 + depth * 16 }}
        aria-expanded={expanded} onClick={() => { setDiffState(undefined); setExpandedPath(expanded ? undefined : file.path); }}>
        {expanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        <Badge tone="outline" size="xs" className="w-5 justify-center px-0">{actionLabels[file.action]}</Badge>
        <span className="min-w-0 flex-1 truncate font-mono text-12 text-[var(--text-primary)]" title={file.path}>{name}</span>
        {file.protectedPath && <Badge tone="outline" size="xs" className="text-[var(--warning-fg)]">{t('mekaReviewSubmit.mergeProtectedPath')}</Badge>}
      </button>
      {expanded && <div className="my-1 ms-9 me-3 rounded-md bg-[var(--surface)] p-2 text-12 text-[var(--text-secondary)]" aria-busy={!state}>
        {!state ? <span role="status" className="flex items-center gap-2"><Spinner size={12} />{t('mekaReviewSubmit.loadingDiff', '正在读取变更…')}</span> :
          state.result ? <ReviewFileDiffContent diff={state.result} /> : <div className="flex items-center justify-between gap-2">
            <span role="alert" className="break-words text-[var(--text-danger)]">{t('mekaReviewSubmit.mergeDiffFailed')}</span>
            <Button variant="secondary" size="sm" compact onClick={() => { setDiffState(undefined); setAttempt(value => value + 1); }}>
              {t('mekaReviewSubmit.retry', '重试')}
            </Button>
          </div>}
      </div>}
    </li>;
  };

  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
      <Dialog.Content className={`modal-panel ${REVIEW_FILES_PANEL}`} style={WINDOW_NO_DRAG_STYLE} onPointerDownOutside={event => event.preventDefault()} onCloseAutoFocus={onCloseAutoFocus}>
        <header className="shrink-0 space-y-2 px-5 pt-5 pb-3">
          <div className="flex items-center justify-between gap-2">
            <Dialog.Title className={PICKER_TITLE}>{t('mekaReviewSubmit.mergeFilesTitle')}</Dialog.Title>
            <Dialog.Close asChild>
              <Button tone="quiet" size="xs" compact className="w-6 px-0" aria-label={t('mekaReviewSubmit.diagClose', '关闭')}>
                <X size={14} aria-hidden />
              </Button>
            </Dialog.Close>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Dialog.Description className="flex min-w-0 flex-wrap items-center gap-2 text-13 text-[var(--text-secondary)]">
              <span className="truncate">{run.repoDisplayName || run.repoKey}</span>
              <Badge>{run.provider === 'p4' ? 'P4' : 'Git'}</Badge>
              <span className="tabular-nums">{t('mekaReviewSubmit.mergeRepoFileCount', { total: run.totalFileCount })}</span>
            </Dialog.Description>
            <MergeRepositoryLink run={run} />
          </div>
          {run.truncated && <p className="text-12 text-[var(--warning-fg)]">{t('mekaReviewSubmit.mergeFilesTruncated')}</p>}
          <SearchInput value={query} onChange={setQuery} placeholder={searchLabel} aria-label={searchLabel} />
          <SegmentedControl aria-label={t('mekaReviewSubmit.fileViewLabel', '文件视图')} density="xs" value={view}
            options={[
              { value: 'flat', label: t('mekaReviewSubmit.mergeFileViewList') },
              { value: 'tree', label: t('mekaReviewSubmit.mergeFileViewTree') },
            ]} onValueChange={setView} />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-3">
          {files.size === 0 && <p className="py-4 text-center text-13 text-[var(--text-secondary)]">
            {search ? t('mekaReviewSubmit.noMatchingFiles', '未找到匹配的文件') : t('mekaReviewSubmit.noChangedFiles', '暂无文件变更')}
          </p>}
          <ul>
            {view === 'flat' ? [...files.values()].map(file => renderFile(file, file.path)) :
              fileTreeRows(tree, path => collapsed.has(path), !!search).map(({ node, depth }) => {
                if (node.kind === 'file') return renderFile(files.get(node.file.path)!, node.name, depth + 1);
                const open = !!search || !collapsed.has(node.path);
                return <li key={'dir:' + node.path}>
                  <button type="button" className={rowClass} style={{ paddingInlineStart: 12 + depth * 16 }} title={node.path}
                    disabled={!!search} aria-expanded={open} onClick={() => setCollapsed(previous => {
                      const next = new Set(previous);
                      if (open) next.add(node.path);
                      else next.delete(node.path);
                      return next;
                    })}>
                    {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    {open ? <FolderOpen size={14} aria-hidden /> : <Folder size={14} aria-hidden />}
                    <span className="min-w-0 flex-1 truncate font-mono text-12 text-[var(--text-primary)]">{node.name}</span>
                    <span className="text-12 tabular-nums text-[var(--text-secondary)]">{t('mekaReviewSubmit.mergeRepoFileCount', { total: node.fileCount })}</span>
                  </button>
                </li>;
              })}
          </ul>
        </div>
        <footer className={PICKER_FOOTER}>
          <Dialog.Close asChild><Button variant="secondary">{t('mekaReviewSubmit.diagClose', '关闭')}</Button></Dialog.Close>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
