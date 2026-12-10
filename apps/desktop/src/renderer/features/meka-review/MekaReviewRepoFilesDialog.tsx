import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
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
import { PICKER_FOOTER, PICKER_PANEL, PICKER_TITLE, repoKindLabel, type MekaReviewPickerProps } from './types';

interface RepoFilesProps extends MekaReviewPickerProps {
  sessionId: string;
  repo: MekaReviewCandidateRepo;
  selectedPaths: readonly string[];
  onSelectionChange: () => void;
  onConfirm: (paths: string[]) => void;
}

const ACTION_LABELS: Record<MekaReviewChangedFile['action'], string> = { add: 'A', edit: 'M', delete: 'D' };

export function MekaReviewRepoFilesDialog({
  bridge, sessionId, repo, selectedPaths, onSelectionChange, onConfirm, onClose, onCloseAutoFocus,
}: RepoFilesProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(() => new Set(selectedPaths));
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const [diff, setDiff] = useState<MekaReviewFileDiffResponse | 'failed'>();
  const term = query.trim().toLowerCase();
  const files = repo.changedFiles.filter(({ path }) => path.toLowerCase().includes(term));

  useEffect(() => {
    if (!expandedPath) return;
    let current = true;
    void bridge.readFileDiff({
      sessionId,
      targetType: repo.targetType,
      repoKey: repo.repoKey,
      targetKey: repo.targetKey,
      canonicalDir: repo.canonicalDir,
      workspaceId: repo.workspaceId,
      repositoryId: repo.repositoryId,
      remoteProjectId: repo.remoteProjectId,
      filePath: expandedPath,
    }).then(
      (result) => { if (current) setDiff(result); },
      () => { if (current) setDiff('failed'); },
    );
    return () => { current = false; };
  }, [bridge, expandedPath, repo, sessionId]);

  const changeSelection = (paths: string[], shouldSelect: (selected: boolean) => boolean) => {
    onSelectionChange();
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
  const visiblePaths = files.map(({ path }) => path);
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
              <Button tone="quiet" size="sm" compact disabled={!files.length} onClick={() => changeSelection(visiblePaths, () => true)}>
                {t('mekaReviewSubmit.selectAll', '全选')}
              </Button>
              <Button tone="quiet" size="sm" compact disabled={!files.length} onClick={() => changeSelection(visiblePaths, () => false)}>
                {t('mekaReviewSubmit.deselectAll', '全不选')}
              </Button>
              <Button tone="quiet" size="sm" compact disabled={!files.length} onClick={() => changeSelection(visiblePaths, (checked) => !checked)}>
                {t('mekaReviewSubmit.invertSelection', '反选')}
              </Button>
            </div>
          </header>
          <ul className="min-h-0 divide-y divide-[var(--border-default)] overflow-y-auto px-5 pb-3">
            {files.map((file) => {
              const expanded = expandedPath === file.path;
              return (
                <li key={file.path} className="py-1.5">
                  <div className="flex min-h-8 items-center gap-2">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <Checkbox
                        aria-label={file.path}
                        checked={selected.has(file.path)}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          changeSelection([file.path], () => checked);
                        }}
                      />
                      <Badge tone="outline">{ACTION_LABELS[file.action]}</Badge>
                      <span className="truncate font-mono text-12 text-[var(--text-primary)]" title={file.path}>{file.path}</span>
                    </label>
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
                    <div className="my-1 rounded-md bg-[var(--surface)] p-2 text-12 text-[var(--text-secondary)]" aria-busy={!diff}>
                      {!diff ? <Spinner size={14} /> : diff === 'failed' ? (
                        <span role="alert">{t('ipcError.INTERNAL', '操作失败，请稍后重试。')}</span>
                      ) : diff.binary ? t('mekaReviewSubmit.binaryFile', '二进制') : (
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[var(--text-primary)]">{diff.diff}</pre>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <footer className={PICKER_FOOTER}>
            <Dialog.Close asChild>
              <Button variant="secondary">{t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant="cta" className="tabular-nums" onClick={() => onConfirm([...selected])}>
              {t('mekaReviewSubmit.confirmSelection', '确认选择（{{selected}} / {{total}}）', {
                selected: selected.size,
                total: repo.changedFiles.length,
              })}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
