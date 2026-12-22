import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

import type { MekaReviewJiraIssue } from '../../../shared/meka-review-submit';
import { isTaskFailure, useMekaReviewTaskStates } from './asyncTasks';
import { formatMekaReviewError } from './errorFormatting';
import { PICKER_FOOTER, PICKER_PANEL, PICKER_TITLE, type MekaReviewPickerProps } from './types';

interface JiraPickerProps extends MekaReviewPickerProps {
  projectKey?: string;
  sessionId?: string;
  selectedJiraKey?: string;
  summary?: string;
  twoSteps?: boolean;
  onSelect: (issue: MekaReviewJiraIssue) => void;
}

type SearchResult = { query: string; projectKey?: string; items: MekaReviewJiraIssue[] };

export function MekaReviewJiraPickerDialog({
  bridge, tasks, projectKey, sessionId, selectedJiraKey, summary, twoSteps, onSelect, onClose, onCloseAutoFocus,
}: JiraPickerProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState(selectedJiraKey ?? '');
  const [result, setResult] = useState<SearchResult>();
  const [activeIndex, setActiveIndex] = useState(-1);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const term = query.trim();
  const task = useMekaReviewTaskStates(tasks).jiraSearch;
  const current = result?.query === term && result.projectKey === projectKey ? result : undefined;
  const items = current?.items ?? [];
  const activeId = activeIndex >= 0 && items[activeIndex] ? listId + '-' + activeIndex : undefined;

  const search = useCallback(() => {
    setResult(undefined);
    setActiveIndex(-1);
    void tasks.run('jiraSearch', async ({ delay, request }) => {
      if (term) await delay(300);
      return request((requestId) => bridge.searchJira({ query: term, projectKey, requestId, ...(sessionId && { sessionId }) }));
    }, ({ items }) => {
      setResult({ query: term, projectKey, items });
      if (selectedJiraKey && term === selectedJiraKey) setActiveIndex(items.findIndex(issue => issue.key === selectedJiraKey));
    });
  }, [bridge, projectKey, selectedJiraKey, sessionId, tasks, term]);

  useEffect(() => {
    search();
    return () => tasks.cancel('jiraSearch');
  }, [search, tasks]);

  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || !items.length) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onSelect(items[Math.max(0, activeIndex)]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown'
        ? Math.min(activeIndex + 1, items.length - 1)
        : activeIndex < 0 ? items.length - 1 : Math.max(activeIndex - 1, 0);
      setActiveIndex(next);
      document.getElementById(listId + '-' + next)?.scrollIntoView?.({ block: 'nearest' });
    }
  };

  const searchLabel = t('mekaReviewSubmit.jiraSearchPlaceholder', '搜索 Jira 单号或标题，例如 SAGA2-101');
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
        <Dialog.Content
          className={`modal-panel ${PICKER_PANEL}`}
          style={WINDOW_NO_DRAG_STYLE}
          onPointerDownOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => { event.preventDefault(); input.current?.focus(); }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <header className="shrink-0 space-y-2 px-5 pt-5 pb-3">
            <Dialog.Title className={PICKER_TITLE}>
              {t('mekaReviewSubmit.jiraPickerTitle', '选择 Jira 单')}{twoSteps && ' (1/2)'}
            </Dialog.Title>
            <Dialog.Description className="text-13 text-[var(--text-secondary)]">
              {summary ?? t('mekaReviewSubmit.jiraPickerSubtitle', '选择本次改动关联的 Jira 单')}
            </Dialog.Description>
            <SearchInput
              inputRef={input}
              value={query}
              onChange={(value) => {
                if (value.trim() !== term) setResult(undefined);
                setQuery(value);
                setActiveIndex(-1);
              }}
              placeholder={searchLabel}
              aria-label={searchLabel}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={activeId}
              onKeyDown={handleSearchKey}
            />
          </header>
          <div className="min-h-24 overflow-y-auto px-5 pb-4" aria-busy={task.status === 'loading'}>
            <div id={listId} role="listbox" aria-label={t('mekaReviewSubmit.fieldJira', 'Jira 单')} className="space-y-1.5">
              {items.map((issue, index) => (
                <div
                  key={issue.key}
                  id={listId + '-' + index}
                  role="option"
                  aria-selected={index === activeIndex}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelect(issue)}
                  className={cn(
                    'flex min-h-10 cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-[var(--border-default)] px-2.5 py-2 text-13 text-[var(--text-primary)] hover:bg-[var(--surface-hover-soft)]',
                    index === activeIndex && 'bg-[var(--surface-chip)]',
                  )}
                >
                  <span className="shrink-0 font-mono text-12 font-semibold">{issue.key}</span>
                  <span className="min-w-24 flex-1 truncate" title={issue.summary}>{issue.summary}</span>
                  {issue.status && <Badge>{issue.status}</Badge>}
                  {issue.assignee && <span className="text-12 text-[var(--text-secondary)]">{issue.assignee}</span>}
                </div>
              ))}
            </div>
            {task.status === 'loading' && <p role="status" className="flex items-center gap-2 py-2 text-13 text-[var(--text-secondary)]">
              <Spinner size={12} />{t('mekaReviewSubmit.loadingJira', '正在搜索 Jira 单…')}
            </p>}
            {isTaskFailure(task) ? (
              <div className="flex items-center justify-between gap-2 py-2">
                <p role="alert" className="break-words text-13 text-[var(--text-danger)]">{formatMekaReviewError(t, 'jiraSearch', task)}</p>
                <Button size="sm" compact variant="secondary" onClick={search}>{t('mekaReviewSubmit.retry', '重试')}</Button>
              </div>
            ) : current && items.length === 0 && (
              <p className="py-2 text-13 text-[var(--text-secondary)]">
                {t('mekaReviewSubmit.jiraEmpty', '未找到匹配的 Jira 单')}
              </p>
            )}
          </div>
          <footer className={PICKER_FOOTER}>
            <Dialog.Close asChild>
              <Button variant="secondary">{t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
