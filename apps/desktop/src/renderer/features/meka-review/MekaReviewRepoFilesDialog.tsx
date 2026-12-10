import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SearchInput } from '@/components/ui/search-input';
import { Spinner } from '@/components/ui/spinner';

import type {
  MekaReviewCandidateRepo,
  MekaReviewChangedFile,
  MekaReviewFileDiffResponse,
} from '../../../shared/meka-review-submit';
import { isTaskFailure, useMekaReviewTaskStates } from './asyncTasks';
import { formatMekaReviewError } from './errorFormatting';
import { groupRepoFilesByChangelist, isFileBlocked } from './selectionPolicy';
import { PICKER_FOOTER, PICKER_PANEL, PICKER_TITLE, repoKindLabel, type MekaReviewPickerProps } from './types';

interface RepoFilesProps extends MekaReviewPickerProps {
  sessionId: string;
  repo: MekaReviewCandidateRepo;
  selectedPaths: readonly string[];
  onConfirm: (paths: string[]) => void;
}

const ACTION_LABELS: Record<MekaReviewChangedFile['action'], string> = { add: 'A', edit: 'M', delete: 'D' };

export function MekaReviewRepoFilesDialog({
  bridge, tasks, sessionId, repo, selectedPaths, onConfirm, onClose, onCloseAutoFocus,
}: RepoFilesProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(() => new Set(selectedPaths));
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const [diff, setDiff] = useState<MekaReviewFileDiffResponse>();
  const task = useMekaReviewTaskStates(tasks).fileDiff;
  const term = query.trim().toLowerCase();
  const files = repo.changedFiles.filter(({ path }) => path.toLowerCase().includes(term));

  const readDiff = useCallback(() => {
    if (!expandedPath) return;
    setDiff(undefined);
    void tasks.run('fileDiff', ({ request }) => request((requestId) => bridge.readFileDiff({
      requestId,
      sessionId,
      targetType: repo.targetType,
      repoKey: repo.repoKey,
      targetKey: repo.targetKey,
      canonicalDir: repo.canonicalDir,
      workspaceId: repo.workspaceId,
      repositoryId: repo.repositoryId,
      remoteProjectId: repo.remoteProjectId,
      filePath: expandedPath,
    })), setDiff);
  }, [bridge, expandedPath, repo, sessionId, tasks]);

  useEffect(() => {
    readDiff();
    return () => tasks.cancel('fileDiff');
  }, [readDiff, tasks]);

  const changeSelection = (paths: string[], shouldSelect: (selected: boolean) => boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const path of paths) {
        if (shouldSelect(previous.has(path))) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  };

  const searchLabel = t('mekaReviewSubmit.filesSearchPlaceholder', '筛选文件路径…');
  const selectablePaths = (items: MekaReviewChangedFile[]) => items.filter((file) => !isFileBlocked(file)).map(({ path }) => path);
  const visiblePaths = selectablePaths(files);
  const effectiveSelection = selectablePaths(repo.changedFiles).filter((path) => selected.has(path));
  const isP4 = repo.repoKind === 'p4';
  const groups = isP4 ? groupRepoFilesByChangelist(files) : [{ changelist: null, shelved: false, files }];
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
        <Dialog.Content className={PICKER_PANEL} style={WINDOW_NO_DRAG_STYLE} onCloseAutoFocus={onCloseAutoFocus}>
          <header className="shrink-0 space-y-2 px-5 pt-5 pb-3">
            <Dialog.Title className={PICKER_TITLE}>{t('mekaReviewSubmit.filesPickerTitle', '文件修改列表')}</Dialog.Title>
            <Dialog.Description className="flex items-center gap-2 text-13 text-[var(--text-secondary)]">
              <span className="truncate" title={repo.canonicalDir ?? repo.depotRoot ?? repo.repoKey}>{repo.displayName}</span>
              <Badge>{repoKindLabel(t, repo.repoKind)}</Badge>
            </Dialog.Description>
            <SearchInput value={query} onChange={setQuery} placeholder={searchLabel} aria-label={searchLabel} />
            <div className="flex flex-wrap gap-1">
              <Button tone="quiet" size="sm" compact disabled={!visiblePaths.length} onClick={() => changeSelection(visiblePaths, () => true)}>
                {t('mekaReviewSubmit.selectAll', '全选')}
              </Button>
              <Button tone="quiet" size="sm" compact disabled={!visiblePaths.length} onClick={() => changeSelection(visiblePaths, () => false)}>
                {t('mekaReviewSubmit.deselectAll', '全不选')}
              </Button>
              <Button tone="quiet" size="sm" compact disabled={!visiblePaths.length} onClick={() => changeSelection(visiblePaths, (checked) => !checked)}>
                {t('mekaReviewSubmit.invertSelection', '反选')}
              </Button>
            </div>
          </header>
          <div className="min-h-0 space-y-2 overflow-y-auto px-5 pb-3">
            {groups.map((group) => {
              const paths = selectablePaths(group.files);
              const allSelected = paths.length > 0 && paths.every((path) => selected.has(path));
              return <section key={group.changelist ?? 'default'}>
                {isP4 && <label className="flex flex-wrap items-center gap-2 border-y border-[var(--border-default)] bg-[var(--surface)] px-2 py-2 text-12 font-medium text-[var(--text-primary)]">
                  <Checkbox
                    disabled={!paths.length}
                    checked={allSelected}
                    indeterminate={!allSelected && paths.some((path) => selected.has(path))}
                    onChange={() => changeSelection(paths, () => !allSelected)}
                  />
                  <span>{group.changelist
                    ? t('mekaReviewSubmit.numberedChangelist', '已编号 CL #{{id}}', { id: group.changelist })
                    : t('mekaReviewSubmit.defaultChangelist', '未入 CL / 默认 CL')}</span>
                  {group.shelved && <Badge>{t('mekaReviewSubmit.shelved', '已 Shelve')}</Badge>}
                </label>}
                <ul className="divide-y divide-[var(--border-default)]">
                  {group.files.map((file) => {
                    const expanded = expandedPath === file.path;
                    const blocked = isFileBlocked(file);
                    return (
                      <li key={file.path} className="py-1.5">
                        <div className="flex min-h-8 flex-wrap items-center gap-2">
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                            <Checkbox
                              aria-label={file.path}
                              checked={!blocked && selected.has(file.path)}
                              disabled={blocked}
                              onChange={(event) => {
                                const checked = event.currentTarget.checked;
                                changeSelection([file.path], () => checked);
                              }}
                            />
                            <Badge tone="outline">{ACTION_LABELS[file.action]}</Badge>
                            <span className="truncate font-mono text-12 text-[var(--text-primary)]" title={file.path}>{file.path}</span>
                          </label>
                          {file.conflict && <Badge tone="outline" className="text-[var(--text-danger)]">{t('mekaReviewSubmit.fileConflict', '存在冲突')}</Badge>}
                          {file.lockedBy && <Badge tone="outline" className="text-[var(--warning-fg)]" title={t('mekaReviewSubmit.fileLockedBy', '锁持有人：{{name}}', { name: file.lockedBy })}>
                            {t('mekaReviewSubmit.fileLocked', '已被他人锁定')}
                          </Badge>}
                          {file.binary ? <Badge>{t('mekaReviewSubmit.binaryFile', '二进制')}</Badge> : (
                            <Button
                              tone="quiet"
                              size="sm"
                              compact
                              aria-expanded={expanded}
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
                          <div className="my-1 rounded-md bg-[var(--surface)] p-2 text-12 text-[var(--text-secondary)]" aria-busy={task.status === 'loading'}>
                            {task.status === 'loading' ? <span role="status" className="flex items-center gap-2"><Spinner size={12} />{t('mekaReviewSubmit.loadingDiff', '正在读取变更…')}</span>
                            : isTaskFailure(task) ? (
                              <div className="flex items-center justify-between gap-2">
                                <span role="alert" className="break-words text-[var(--text-danger)]">{formatMekaReviewError(t, 'fileDiff', task)}</span>
                                <Button variant="secondary" size="sm" compact onClick={readDiff}>{t('mekaReviewSubmit.retry', '重试')}</Button>
                              </div>
                            ) : diff?.binary ? t('mekaReviewSubmit.binaryFile', '二进制') : diff && (
                              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[var(--text-primary)]">{diff.diff}</pre>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>;
            })}
          </div>
          <footer className={PICKER_FOOTER}>
            <Dialog.Close asChild>
              <Button variant="secondary">{t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant="cta" className="tabular-nums" onClick={() => onConfirm(effectiveSelection)}>
              {t('mekaReviewSubmit.confirmSelection', '确认选择（{{selected}} / {{total}}）', {
                selected: effectiveSelection.length,
                total: repo.changedFiles.length,
              })}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
