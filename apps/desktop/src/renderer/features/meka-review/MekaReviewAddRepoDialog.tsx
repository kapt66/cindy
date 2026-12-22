import * as Dialog from '@radix-ui/react-dialog';
import { GitBranch } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { Spinner } from '@/components/ui/spinner';

import { PICKER_FOOTER, PICKER_PANEL, PICKER_TITLE } from './types';

export interface MekaReviewAddRepoItem {
  remoteProjectId: string;
  displayName: string;
  repoKey?: string;
  branch?: string;
  alreadyIncluded: boolean;
}

export interface MekaReviewAddRepoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly MekaReviewAddRepoItem[];
  loading: boolean;
  error?: string | null;
  onRetry: () => void;
  onSelect: (remoteProjectId: string) => void;
}

function AddRepoPicker({ items, loading, error, onRetry, onSelect }: Omit<MekaReviewAddRepoDialogProps, 'open' | 'onOpenChange'>) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = items.filter(({ displayName, repoKey, branch }) =>
    [displayName, repoKey, branch].some((value) => value?.toLowerCase().includes(term)));
  const searchLabel = t('mekaReviewSubmit.addRepoSearchPlaceholder', '按仓库名或分支筛选');

  return (
    <>
      <header className="shrink-0 space-y-2 px-5 pt-5 pb-3">
        <Dialog.Title className={PICKER_TITLE}>{t('mekaReviewSubmit.addRepoTitle', '添加仓库')}</Dialog.Title>
        <SearchInput value={query} onChange={setQuery} placeholder={searchLabel} aria-label={searchLabel} />
      </header>
      {loading ? (
        <p role="status" className="flex items-center gap-2 px-5 pb-4 text-13 text-[var(--text-secondary)]">
          <Spinner size={12} />{t('newChat.addRemoteProject.loading', '加载中…')}
        </p>
      ) : error ? (
        <div className="flex items-start justify-between gap-2 px-5 pb-4">
          <p role="alert" className="min-w-0 break-words text-13 text-[var(--text-danger)]">{error}</p>
          <Button size="sm" compact variant="secondary" onClick={onRetry}>{t('mekaReviewSubmit.retry', '重试')}</Button>
        </div>
      ) : matches.length === 0 ? (
        <p className="px-5 pb-4 text-13 text-[var(--text-secondary)]">
          {term && items.length > 0
            ? t('ccAgent.workdirBrowse.searchPanel.noResults', '没有匹配结果')
            : t('mekaReviewSubmit.addRepoEmpty', '暂无更多可添加的远程项目')}
        </p>
      ) : (
        <ul className="min-h-0 divide-y divide-[var(--border-default)] overflow-y-auto px-5 pb-3">
          {matches.map(({ remoteProjectId, displayName, repoKey, branch, alreadyIncluded }) => (
            <li key={remoteProjectId}>
              <Button
                tone="quiet"
                className="h-auto min-h-10 w-full min-w-0 justify-between gap-2 rounded-md px-2 py-2 text-start text-[var(--text-primary)] disabled:text-[var(--text-secondary)] disabled:opacity-100"
                disabled={alreadyIncluded}
                onClick={() => onSelect(remoteProjectId)}
              >
                <span className="min-w-0">
                  <span className="block truncate" title={displayName}>{displayName}</span>
                  {(branch || repoKey) && (
                    <span className="flex min-w-0 items-center gap-3 font-mono text-12 font-normal text-[var(--text-secondary)]">
                      {branch && (
                        <span className="flex min-w-0 items-center gap-1">
                          <GitBranch size={12} aria-hidden />
                          <span className="truncate" title={branch}>{branch}</span>
                        </span>
                      )}
                      {repoKey && <span className="truncate" title={repoKey}>{repoKey}</span>}
                    </span>
                  )}
                </span>
                {alreadyIncluded && <Badge>{t('mekaReviewSubmit.addRepoAdded', '已添加')}</Badge>}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <footer className={PICKER_FOOTER}>
        <Dialog.Close asChild>
          <Button variant="secondary">{t('mekaReviewSubmit.cancel', '取消')}</Button>
        </Dialog.Close>
      </footer>
    </>
  );
}

export function MekaReviewAddRepoDialog({ open, onOpenChange, onSelect, ...pickerProps }: MekaReviewAddRepoDialogProps) {
  const trigger = useRef<HTMLElement | null>(null);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
        <Dialog.Content
          aria-describedby={undefined}
          className={`modal-panel ${PICKER_PANEL}`}
          style={WINDOW_NO_DRAG_STYLE}
          onPointerDownOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={() => {
            trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <AddRepoPicker {...pickerProps} onSelect={(remoteProjectId) => {
            onSelect(remoteProjectId);
            onOpenChange(false);
          }} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
