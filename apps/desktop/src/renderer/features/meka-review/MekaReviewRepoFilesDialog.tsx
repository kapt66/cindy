import * as Dialog from '@radix-ui/react-dialog';
import { describeExternalLink } from '@cindy/maker-shared/external-link';
import { ChevronDown, ChevronRight, ExternalLink, Folder, FolderOpen, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { classifyDiffLines } from '@/components/markdown/diffLineClassification';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SearchInput } from '@/components/ui/search-input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';

import type {
  MekaReviewCandidateRepo,
  MekaReviewChangedFile,
  MekaReviewFileDiffResponse,
  MekaReviewFileSubmittedReview,
} from '../../../shared/meka-review-submit';
import { isP4SubmittedReview, maxSelectedFilesForTarget } from '../../../shared/meka-review-submit';
import { isTaskFailure, useMekaReviewTaskStates } from './asyncTasks';
import { formatMekaReviewError, formatMekaReviewScanDetail } from './errorFormatting';
import { buildFileTree, directorySelection, fileTreeRows } from './fileTreeModel';
import { captureFileSelection, groupRepoFilesByChangelist, isFileBlocked, isShelvedChangelistBlocked, resolveFileSelection, retainFileSelection, selectablePaths, shelvedChangelists } from './selectionPolicy';
import { PICKER_FOOTER, PICKER_TITLE, repoKindLabel, type MekaReviewPickerProps } from './types';

interface RepoFilesProps extends MekaReviewPickerProps {
  sessionId: string;
  repo: MekaReviewCandidateRepo;
  selectedPaths: readonly string[];
  deviceId?: string | null;
  allowedShelfCl?: string;
  onRepoUpdated?: (repo: MekaReviewCandidateRepo) => void;
  onConfirm: (paths: string[]) => void;
}

const ACTION_LABELS: Record<MekaReviewChangedFile['action'], string> = { add: 'A', edit: 'M', delete: 'D' };
const VIEW_PREFERENCE = 'mekaReviewSubmit.fileView';
export const REVIEW_FILES_PANEL = 'fixed inset-0 z-modal-nested m-auto flex h-[min(640px,calc(100vh-64px))] w-[min(760px,calc(100vw-48px))] flex-col overflow-hidden focus:outline-none';
const FILE_LIST_ROW = 'grid min-h-8 grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-3 py-1.5 hover:bg-[var(--surface-hover-soft)]';
const SELECTION_COUNT = 'justify-self-end whitespace-nowrap text-right text-12 tabular-nums text-[var(--text-secondary)]';
const TREE_INDENT = 16;
const TREE_ARROW_SPACE = 20;
type FileView = 'flat' | 'tree';

function groupFiles(files: readonly MekaReviewChangedFile[], isP4: boolean, shelvedClIds: ReadonlySet<string>) {
  const pending: MekaReviewChangedFile[] = [];
  const submitted = new Map<string, { key: string; review: MekaReviewFileSubmittedReview; files: MekaReviewChangedFile[] }>();
  for (const file of files) {
    const review = file.submittedReview;
    if (!review) {
      pending.push(file);
      continue;
    }
    const key = isP4SubmittedReview(review)
      ? (review.reviewId ? 'p4:swarm:' + review.reviewId : 'p4:cl:' + review.changelistId)
      : 'git:' + review.branch;
    const group = submitted.get(key);
    if (group) group.files.push(file);
    else submitted.set(key, { key, review, files: [file] });
  }
  const pendingGroups = isP4
    ? groupRepoFilesByChangelist(pending).map((group) => ({ ...group, key: 'cl:' + (group.changelist ?? 'default'), review: undefined,
      shelved: group.changelist !== null && shelvedClIds.has(group.changelist) }))
    : [{ key: 'pending', changelist: null, shelved: false, review: undefined, files: pending }];
  return [...pendingGroups, ...[...submitted.values()].map((group) => ({ ...group, changelist: null, shelved: false }))];
}

function submittedGroupLabel(t: TFunction, review: MekaReviewFileSubmittedReview): string {
  if (isP4SubmittedReview(review)) {
    return review.reviewId
      ? t('mekaReviewSubmit.submittedSwarmGroup', '已提审 · Swarm #{{id}}', { id: review.reviewId })
      : t('mekaReviewSubmit.submittedClGroup', '已提审 · CL #{{id}}', { id: review.changelistId });
  }
  return review.mergeRequestIid
    ? t('mekaReviewSubmit.submittedMrGroup', '已提审 · MR !{{iid}}', { iid: review.mergeRequestIid })
    : t('mekaReviewSubmit.submittedBranchGroup', '已提审 · {{branch}}', { branch: review.branch });
}

function safeReviewUrl(review: MekaReviewFileSubmittedReview): string | undefined {
  const raw = isP4SubmittedReview(review) ? review.reviewUrl : review.mergeRequestUrl;
  if (!raw || !/^https:\/\/[^/?#@]+(?:[/?#]|$)/iu.test(raw) || /[\\\u0000-\u0020\u007f]/u.test(raw)) return undefined;
  return describeExternalLink(raw)?.url;
}

function readFileView(): FileView {
  try {
    return localStorage.getItem(VIEW_PREFERENCE) === 'tree' ? 'tree' : 'flat';
  } catch {
    return 'flat';
  }
}

export function useReviewFileView() {
  const [view, setView] = useState<FileView>(readFileView);
  return [view, (next: FileView) => {
    setView(next);
    try { localStorage.setItem(VIEW_PREFERENCE, next); } catch {}
  }] as const;
}

export function ReviewFileDiffContent({ diff }: { diff: MekaReviewFileDiffResponse }) {
  const { t } = useTranslation();
  const lines = useMemo(() => diff.binary || !diff.diff ? [] : diff.diff.split('\n', 2001), [diff.binary, diff.diff]);
  return <>
    {diff.binary ? <p>{t('mekaReviewSubmit.binaryFile', '二进制')}</p> : lines.length ?
      <pre className="max-h-48 overflow-auto whitespace-pre font-mono text-[var(--text-primary)]">
        {Array.from(classifyDiffLines(lines.slice(0, 2000)), ({ text, type }, index) => <span key={index}
          className={cn('block min-h-[1.5em] min-w-full w-max px-1', type === 'add' && 'bg-[var(--diff-add-bg)] text-[var(--diff-add-fg)]',
            type === 'del' && 'bg-[var(--diff-del-bg)] text-[var(--diff-del-fg)]')}>{text}{'\n'}</span>)}
      </pre> :
      <p>{t('mekaReviewSubmit.noChangedFiles', '暂无文件变更')}</p>}
    {(diff.truncated || lines.length > 2000) && <p className="mt-1 text-[var(--warning-fg)]">{t('mekaReviewSubmit.mergeDiffTruncated')}</p>}
  </>;
}

function ReconcileElapsedTime({ startedAt }: { startedAt?: number }) {
  const [sampledAt, setSampledAt] = useState(0);
  useEffect(() => {
    if (startedAt === undefined) return;
    const timer = setInterval(() => setSampledAt(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);

  const elapsedSec = startedAt === undefined ? 0 : Math.floor((sampledAt - startedAt) / 1_000);
  return <span className="w-[5ch] shrink-0 text-left tabular-nums">{elapsedSec >= 10 ? '(' + elapsedSec + 's)' : null}</span>;
}

export function MekaReviewRepoFilesDialog({
  bridge, tasks, sessionId, repo, deviceId, allowedShelfCl, selectedPaths, onRepoUpdated, onConfirm, onClose, onCloseAutoFocus,
}: RepoFilesProps) {
  const { t } = useTranslation();
  const fileCheckboxId = useId();
  const [query, setQuery] = useState('');
  const [view, setView] = useReviewFileView();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedReviews, setExpandedReviews] = useState<ReadonlySet<string>>(() => new Set());
  const [selection, setSelection] = useState<ReadonlyMap<string, string | null>>(() => captureFileSelection(repo, new Set(selectedPaths), allowedShelfCl));
  const [reconciled, setReconciled] = useState<{ source: MekaReviewCandidateRepo; candidate: MekaReviewCandidateRepo }>();
  const currentRepo = reconciled?.source === repo ? reconciled.candidate : repo;
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const [diff, setDiff] = useState<MekaReviewFileDiffResponse>();
  const reconcileSlot = `repoReconcile:${JSON.stringify([repo.targetType, repo.repoKey, repo.targetKey])}` as const;
  const taskStates = useMekaReviewTaskStates(tasks);
  const task = taskStates.fileDiff;
  const reconcileTask = taskStates[reconcileSlot];
  const reconciling = reconcileTask?.status === 'loading';
  const term = query.trim().toLowerCase();
  const isP4 = currentRepo.repoKind === 'p4';
  const localP4 = currentRepo.targetType === 'local_p4';
  const hasSubmittedFiles = currentRepo.changedFiles.some((file) => file.submittedReview);
  const hasPendingFiles = hasSubmittedFiles && currentRepo.changedFiles.some((file) => !file.submittedReview);
  const shelvedClIds = useMemo(() => shelvedChangelists(currentRepo, allowedShelfCl), [currentRepo, allowedShelfCl]);
  const groups = useMemo(() => {
    const files = currentRepo.changedFiles.filter(({ path }) => path.toLowerCase().includes(term));
    return groupFiles(files, isP4, shelvedClIds).filter((group) => group.files.length > 0)
      .map((group) => ({ ...group, tree: view === 'tree' ? buildFileTree(group.files) : [] }));
  }, [currentRepo.changedFiles, isP4, shelvedClIds, term, view]);
  const selected = useMemo(() => new Set(resolveFileSelection(currentRepo, selection, allowedShelfCl)), [currentRepo, selection, allowedShelfCl]);

  useLayoutEffect(() => {
    if (currentRepo.scanError || (currentRepo.vcsState && currentRepo.vcsState !== 'ready')) return;
    setSelection((previous) => retainFileSelection(currentRepo, previous, allowedShelfCl));
  }, [currentRepo, allowedShelfCl]);

  const readDiff = useCallback(() => {
    if (!expandedPath) return;
    setDiff(undefined);
    void tasks.run('fileDiff', ({ request }) => request((requestId) => bridge.readFileDiff({
      requestId,
      sessionId,
      targetType: currentRepo.targetType,
      repoKey: currentRepo.repoKey,
      targetKey: currentRepo.targetKey,
      canonicalDir: currentRepo.canonicalDir,
      workspaceId: currentRepo.workspaceId,
      repositoryId: currentRepo.repositoryId,
      remoteProjectId: currentRepo.remoteProjectId,
      ...(deviceId != null && { deviceId }),
      filePath: expandedPath,
    })), setDiff);
  }, [bridge, currentRepo, deviceId, expandedPath, sessionId, tasks]);

  useEffect(() => {
    readDiff();
    return () => tasks.cancel('fileDiff');
  }, [readDiff, tasks]);

  useLayoutEffect(() => () => tasks.cancel(reconcileSlot), [reconcileSlot, tasks]);

  const runReconcile = () => {
    if (!localP4 || tasks.getSnapshot()[reconcileSlot]?.status === 'loading' || tasks.getSnapshot().fileDiff.status === 'loading') return;
    void tasks.run(reconcileSlot, ({ request }) => request((requestId) => bridge.scanRepo({
      sessionId,
      targetType: currentRepo.targetType,
      repoKey: currentRepo.repoKey,
      targetKey: currentRepo.targetKey,
      canonicalDir: currentRepo.canonicalDir,
      workspaceId: currentRepo.workspaceId,
      repositoryId: currentRepo.repositoryId,
      remoteProjectId: currentRepo.remoteProjectId,
      mode: 'reconcile',
      requestId,
      ...(deviceId != null && { deviceId }),
    })), ({ candidate }) => {
      setReconciled({ source: repo, candidate });
      const available = new Set(candidate.changedFiles.map(({ path }) => path));
      setExpandedPath((path) => path && available.has(path) ? path : null);
      onRepoUpdated?.(candidate);
    });
  };

  const changeSelection = (paths: readonly string[], shouldSelect: (selected: boolean) => boolean) => {
    const next = new Set(selected);
    const additions = paths.filter(path => {
      const checked = selected.has(path);
      if (shouldSelect(checked)) return !checked;
      next.delete(path);
      return false;
    });
    const limit = maxSelectedFilesForTarget(currentRepo.targetType);
    const remaining = limit - next.size;
    for (const path of additions.slice(0, remaining)) next.add(path);
    if (additions.length > remaining) toast.warning(t('mekaReviewSubmit.fileSelectionLimit', '{{repo}} 一次最多可提审 {{limit}} 个文件。', {
      repo: currentRepo.displayName, limit,
    }));
    setSelection(captureFileSelection(currentRepo, next, allowedShelfCl));
  };

  const searchLabel = t('mekaReviewSubmit.filesSearchPlaceholder', '筛选文件路径…');
  const bulkSelectPaths = groups.flatMap(({ files, review }) => hasPendingFiles && review ? [] : selectablePaths(files, shelvedClIds));
  const shelvedClHint = t('mekaReviewSubmit.shelvedClBlocked', '该 CL 已有搁置文件，请先在 P4V 中移除搁置后再刷新仓库。');
  const openReview = async (url: string) => {
    const failed = () => toast.error(t('mekaReviewSubmit.openExternalFailed', '无法打开外部链接'));
    try {
      if (!(await window.electronAPI?.openExternal?.(url))?.success) failed();
    } catch {
      failed();
    }
  };
  const reconcileLabel = t('mekaReviewSubmit.reconcileFiles', '扫描本地未登记改动');
  const reconcileLoading = t('mekaReviewSubmit.reconcilingFiles', '正在扫描本地未登记改动…');
  const reconcileError = isTaskFailure(reconcileTask)
    ? reconcileTask.status === 'timeout' ? t('mekaReviewSubmit.reconcileTimeout', '本地未登记改动扫描超时') : formatMekaReviewError(t, reconcileSlot, reconcileTask)
    : reconcileTask?.status === 'success' && currentRepo.scanError ? formatMekaReviewScanDetail(t, currentRepo.scanError) : null;

  const renderFile = (file: MekaReviewChangedFile, name: string, depth?: number, blockedHintId?: string) => {
    const expanded = expandedPath === file.path;
    const blocked = isFileBlocked(file, shelvedClIds);
    const checkboxId = fileCheckboxId + '-' + encodeURIComponent(file.path);
    return (
      <li key={'file:' + file.path}>
        <div className={FILE_LIST_ROW}>
          <Checkbox
            id={checkboxId}
            aria-label={file.path}
            aria-describedby={blockedHintId}
            checked={!blocked && selected.has(file.path)}
            disabled={blocked}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              changeSelection([file.path], () => checked);
            }}
          />
          <label htmlFor={checkboxId} className={cn('flex min-h-6 min-w-0 items-center gap-2 overflow-hidden', !blocked && 'cursor-pointer')}
            style={depth === undefined ? undefined : { paddingInlineStart: depth * TREE_INDENT + TREE_ARROW_SPACE }}>
            <Badge tone="outline" size="xs" className="w-5 justify-center px-0">{ACTION_LABELS[file.action]}</Badge>
            <span className="truncate font-mono text-12 text-[var(--text-primary)]" title={file.path}>{name}</span>
            {file.unopened && <Badge tone="outline" size="xs">{t('mekaReviewSubmit.unopenedFile', '未检出')}</Badge>}
            {file.conflict && <Badge tone="outline" size="xs" className={isP4 ? 'text-[var(--warning-fg)]' : 'text-[var(--text-danger)]'}>
              {isP4 ? t('mekaReviewSubmit.fileNeedsResolve', '待解决冲突') : t('mekaReviewSubmit.fileConflict', '存在冲突')}
            </Badge>}
            {file.lockedBy && <Badge tone="outline" size="xs" className="text-[var(--warning-fg)]" title={t('mekaReviewSubmit.fileLockedBy', '锁持有人：{{name}}', { name: file.lockedBy })}>
              {t('mekaReviewSubmit.fileLocked', '已被他人锁定')}
            </Badge>}
            {!file.lockedBy && file.otherLock && <Badge tone="outline" size="xs" className="text-[var(--warning-fg)]"
              title={t('mekaReviewSubmit.fileOtherLockDetail', '锁持有人：{{holder}}{{hint}}', {
                holder: [file.otherLock.lockOwner, file.otherLock.lockClient].filter(Boolean).join('@') || t('mekaReviewSubmit.fileOtherLockUnknown', '其他用户'),
                hint: file.otherLock.isOwnWorkspaceLock ? t('mekaReviewSubmit.fileOwnWorkspaceLockHint', '（当前工作区自身锁定，请先在 P4V 释放）') : '',
              })}>
              {file.otherLock.isOwnWorkspaceLock
                ? t('mekaReviewSubmit.fileLockedSelf', '工作区已锁定')
                : t('mekaReviewSubmit.fileLocked', '已被他人锁定')}
            </Badge>}
            {isP4 && typeof file.haveRev === 'number' && typeof file.headRev === 'number' && file.haveRev < file.headRev && (
              <Badge tone="outline" size="xs" className="text-[var(--warning-fg)]"
                title={t('mekaReviewSubmit.fileStaleBaseTitle', '当前版本 #{{haveRev}}，最新修订 #{{headRev}}，合入时将由 Perforce 合并或提示解决冲突', {
                  haveRev: file.haveRev, headRev: file.headRev,
                })}>
                {t('mekaReviewSubmit.fileStaleBase', '原版本落后于最新修订')}
              </Badge>
            )}
            {file.binary && <Badge size="xs">{t('mekaReviewSubmit.binaryFile', '二进制')}</Badge>}
          </label>
          {!file.binary && (
            <Button
              tone="quiet"
              size="xs"
              compact
              className="justify-self-end"
              aria-expanded={expanded}
              disabled={reconciling}
              onClick={() => {
                setExpandedPath(expanded ? null : file.path);
                setDiff(undefined);
              }}
            >
              {expanded ? t('mekaReviewSubmit.hideDiff', '收起变更') : t('mekaReviewSubmit.viewDiff', '查看变更')}
            </Button>
          )}
        </div>
        {expanded && (
          <div className="my-1 ms-9 me-3 rounded-md bg-[var(--surface)] p-2 text-12 text-[var(--text-secondary)]" aria-busy={task.status === 'loading'}>
            {task.status === 'loading' ? <span role="status" className="flex items-center gap-2"><Spinner size={12} />{t('mekaReviewSubmit.loadingDiff', '正在读取变更…')}</span>
            : isTaskFailure(task) ? (
              <div className="flex items-center justify-between gap-2">
                <span role="alert" className="break-words text-[var(--text-danger)]">{formatMekaReviewError(t, 'fileDiff', task)}</span>
                <Button variant="secondary" size="sm" compact disabled={reconciling} onClick={readDiff}>{t('mekaReviewSubmit.retry', '重试')}</Button>
              </div>
            ) : diff && <ReviewFileDiffContent diff={diff} />}
          </div>
        )}
      </li>
    );
  };
  return (
    <Dialog.Root open onOpenChange={(open) => {
      if (open) return;
      tasks.cancel(reconcileSlot);
      onClose();
    }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
        <Dialog.Content
          className={`modal-panel ${REVIEW_FILES_PANEL}`}
          style={WINDOW_NO_DRAG_STYLE}
          onPointerDownOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <header className="shrink-0 space-y-2 px-5 pt-5 pb-3">
            <div className="flex items-center justify-between gap-2">
              <Dialog.Title className={PICKER_TITLE}>{t('mekaReviewSubmit.filesPickerTitle', '文件修改列表')}</Dialog.Title>
              <Dialog.Close asChild>
                <Button tone="quiet" size="xs" compact className="w-6 px-0" aria-label={t('mekaReviewSubmit.diagClose', '关闭')}>
                  <X size={14} aria-hidden="true" />
                </Button>
              </Dialog.Close>
            </div>
            <Dialog.Description className="flex items-center gap-2 text-13 text-[var(--text-secondary)]">
              <span className="truncate" title={currentRepo.canonicalDir ?? currentRepo.depotRoot ?? currentRepo.repoKey}>{currentRepo.displayName}</span>
              <Badge>{isP4 ? repoKindLabel(t, currentRepo.repoKind) : 'Git'}</Badge>
            </Dialog.Description>
            <SearchInput value={query} onChange={setQuery} placeholder={searchLabel} aria-label={searchLabel} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <SegmentedControl<FileView>
                  aria-label={t('mekaReviewSubmit.fileViewLabel', '文件视图')}
                  density="xs"
                  value={view}
                  options={[
                    { value: 'flat', label: t('mekaReviewSubmit.fileViewFlat', '平铺') },
                    { value: 'tree', label: t('mekaReviewSubmit.fileViewTree', '树状') },
                  ]}
                  onValueChange={setView}
                />
                <Button tone="quiet" size="sm" compact disabled={!bulkSelectPaths.length} onClick={() => changeSelection(bulkSelectPaths, () => true)}>
                  {t('mekaReviewSubmit.selectAll', '全选')}
                </Button>
                <Button tone="quiet" size="sm" compact disabled={!bulkSelectPaths.length} onClick={() => changeSelection(bulkSelectPaths, () => false)}>
                  {t('mekaReviewSubmit.deselectAll', '全不选')}
                </Button>
                <Button tone="quiet" size="sm" compact disabled={!bulkSelectPaths.length} onClick={() => changeSelection(bulkSelectPaths, (checked) => !checked)}>
                  {t('mekaReviewSubmit.invertSelection', '反选')}
                </Button>
              </div>
              {localP4 && (
                <div className="flex max-w-full items-center gap-1">
                  <Button variant="secondary" size="sm" compact disabled={reconciling || task.status === 'loading'} aria-busy={reconciling} onClick={runReconcile}>
                    <span className="grid text-wrap">
                      <span className={cn('col-start-1 row-start-1', reconciling && 'invisible')} aria-hidden={reconciling}>{reconcileLabel}</span>
                      <span className={cn('col-start-1 row-start-1 flex items-center justify-center gap-1.5', !reconciling && 'invisible')} aria-hidden={!reconciling}>
                        <Spinner size={12} />{reconcileLoading}
                        <ReconcileElapsedTime startedAt={reconcileTask?.status === 'loading' ? reconcileTask.startedAt : undefined} />
                      </span>
                    </span>
                  </Button>
                  <Button tone="quiet" size="sm" compact className={cn('shrink-0', !reconciling && 'invisible')}
                    disabled={!reconciling} aria-hidden={!reconciling} aria-label={t('mekaReviewSubmit.cancelReconcile', '取消扫描')}
                    onClick={() => tasks.cancel(reconcileSlot)}>
                    {t('mekaReviewSubmit.cancel', '取消')}
                  </Button>
                </div>
              )}
            </div>
          </header>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 pb-3">
            {reconcileError && <p className="break-words py-2 text-12 text-[var(--text-danger)]" role="alert">{reconcileError}</p>}
            {groups.length === 0 && (
              <p className="py-4 text-center text-13 text-[var(--text-secondary)]">
                {term ? t('mekaReviewSubmit.noMatchingFiles', '未找到匹配的文件') : t('mekaReviewSubmit.noChangedFiles', '暂无文件变更')}
              </p>
            )}
            {groups.map((group) => {
              const { review, key: groupKey } = group;
              const isOpen = !review || Boolean(term) || expandedReviews.has(groupKey);
              const reviewUrl = review && safeReviewUrl(review);
              const paths = selectablePaths(group.files, shelvedClIds);
              const allowedPaths = new Set(paths);
              const blockedHintId = group.files.some(file => isShelvedChangelistBlocked(file, shelvedClIds))
                ? fileCheckboxId + '-shelved-' + encodeURIComponent(groupKey) : undefined;
              const count = directorySelection(paths, selected);
              const groupLabel = group.changelist
                ? t('mekaReviewSubmit.numberedChangelist', '已编号 CL #{{id}}', { id: group.changelist })
                : t('mekaReviewSubmit.defaultChangelist', '未入 CL / 默认 CL');
              const reviewGroupLabel = review ? submittedGroupLabel(t, review) : t('mekaReviewSubmit.pendingFilesGroup', '待提审修改');
              const isCollapsed = (path: string) => collapsed.has(JSON.stringify([groupKey, path]));
              return <section key={groupKey}>
                {isP4 && !review && <label className={cn(FILE_LIST_ROW, 'border-b border-[var(--border-default)] bg-[var(--surface)]')}>
                  <Checkbox
                    aria-label={groupLabel}
                    aria-describedby={blockedHintId}
                    disabled={!paths.length}
                    checked={count.state === 'checked'}
                    indeterminate={count.state === 'indeterminate'}
                    onChange={() => changeSelection(paths, () => count.state !== 'checked')}
                  />
                  <span className="flex min-h-6 min-w-0 items-center gap-2 text-12 font-medium text-[var(--text-primary)]">
                    <span className="truncate" title={groupLabel}>{groupLabel}</span>
                    {blockedHintId && <>
                      <Badge size="xs" className="shrink-0">{t('mekaReviewSubmit.shelved', '已搁置')}</Badge>
                      <span id={blockedHintId} className="truncate text-12 font-normal text-[var(--warning-fg)]" title={shelvedClHint}>{shelvedClHint}</span>
                    </>}
                  </span>
                  <span className={SELECTION_COUNT}>
                    {t('mekaReviewSubmit.directoryFileCount', '已选 {{selected}} / 共 {{total}}', { selected: count.selected, total: group.files.length })}
                  </span>
                </label>}
                {(review || (!isP4 && hasSubmittedFiles)) && (
                  <div className={cn(FILE_LIST_ROW, 'border-b border-[var(--border-default)]')}>
                    <Checkbox aria-label={reviewGroupLabel} aria-describedby={blockedHintId} disabled={!paths.length} checked={count.state === 'checked'}
                      indeterminate={count.state === 'indeterminate'} onChange={() => changeSelection(paths, () => count.state !== 'checked')} />
                    {review ? (
                      <Button tone="quiet" size="xs" className="min-w-0 justify-start px-0" aria-expanded={isOpen} title={reviewGroupLabel}
                        disabled={Boolean(term)} onClick={() => setExpandedReviews((previous) => {
                          const next = new Set(previous);
                          if (isOpen) next.delete(groupKey);
                          else next.add(groupKey);
                          return next;
                        })}>
                        {isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                        <span className="truncate">{reviewGroupLabel}</span>
                      </Button>
                    ) : <span className="truncate text-12 font-medium text-[var(--text-primary)]">{reviewGroupLabel}</span>}
                    <div className="flex items-center justify-end gap-2">
                      <span className={SELECTION_COUNT}>
                        {t('mekaReviewSubmit.directoryFileCount', '已选 {{selected}} / 共 {{total}}', { selected: count.selected, total: group.files.length })}
                      </span>
                      {review && reviewUrl && <Button tone="quiet" size="xs" compact onClick={() => void openReview(reviewUrl)}>
                        <ExternalLink size={12} aria-hidden />{isP4SubmittedReview(review)
                          ? t('mekaReviewSubmit.openSubmittedSwarm', '查看 Swarm') : t('mekaReviewSubmit.openSubmittedMr', '打开 MR')}
                      </Button>}
                    </div>
                  </div>
                )}
                {review && blockedHintId && <p id={blockedHintId} className="px-3 py-1 text-12 text-[var(--warning-fg)]">
                  {t('mekaReviewSubmit.registeredShelfBlocked', '要选择已搁置的文件，请更新对应的评审。')}
                </p>}
                {isOpen && <ul>
                  {view === 'flat' ? group.files.map((file) => renderFile(file, file.path, undefined, blockedHintId)) : (
                    fileTreeRows(group.tree, isCollapsed, Boolean(term)).map(({ node, depth }) => {
                      if (node.kind === 'file') return renderFile(node.file, node.name, depth, blockedHintId);
                      const isOpen = Boolean(term) || !isCollapsed(node.path);
                      const paths = node.selectablePaths.filter(path => allowedPaths.has(path));
                      const count = directorySelection(paths, selected);
                      return (
                        <li key={'directory:' + node.path} className={FILE_LIST_ROW}>
                          <Checkbox aria-label={t('mekaReviewSubmit.selectDirectory', '选择目录 {{path}}', { path: node.path })}
                            aria-describedby={blockedHintId} disabled={!paths.length} checked={count.state === 'checked'} indeterminate={count.state === 'indeterminate'}
                            onChange={() => changeSelection(paths, () => count.state !== 'checked')} />
                          <div className="min-w-0" style={{ paddingInlineStart: depth * TREE_INDENT }}>
                            <Button tone="quiet" size="xs" disabled={Boolean(term)} className="w-full min-w-0 justify-start border-0 px-0"
                              aria-label={node.path} aria-expanded={isOpen} title={node.path}
                              onClick={() => setCollapsed((previous) => {
                                const next = new Set(previous);
                                const key = JSON.stringify([groupKey, node.path]);
                                if (isOpen) next.add(key);
                                else next.delete(key);
                                return next;
                              })}>
                              {isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                              {isOpen ? <FolderOpen size={14} aria-hidden className="text-[var(--text-tertiary)]" /> : <Folder size={14} aria-hidden className="text-[var(--text-tertiary)]" />}
                              <span className="truncate font-mono text-12 text-[var(--text-primary)]">{node.name}</span>
                            </Button>
                          </div>
                          <span className={SELECTION_COUNT}>
                            {t('mekaReviewSubmit.directoryFileCount', '已选 {{selected}} / 共 {{total}}', { selected: count.selected, total: node.fileCount })}
                          </span>
                        </li>
                      );
                    })
                  )}
                </ul>}
              </section>;
            })}
          </div>
          <footer className={PICKER_FOOTER}>
            <Dialog.Close asChild>
              <Button variant="secondary">{t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant="cta" className="tabular-nums" disabled={reconciling} onClick={() => onConfirm([...selected])}>
              {t('mekaReviewSubmit.confirmSelection', '确认选择（{{selected}} / {{total}}）', {
                selected: selected.size,
                total: currentRepo.changedFiles.length,
              })}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
