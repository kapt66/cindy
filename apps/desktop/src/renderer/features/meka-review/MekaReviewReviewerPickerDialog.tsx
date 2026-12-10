import * as Dialog from '@radix-ui/react-dialog';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SearchInput } from '@/components/ui/search-input';
import { Spinner } from '@/components/ui/spinner';

import type { MekaReviewReviewerOption } from '../../../shared/meka-review-submit';
import { isTaskFailure, useMekaReviewTaskStates } from './asyncTasks';
import { formatMekaReviewError } from './errorFormatting';
import { PICKER_FOOTER, PICKER_PANEL, PICKER_TITLE, REVIEWERS_MAX, type MekaReviewPickerProps } from './types';

interface ReviewerPickerProps extends Omit<MekaReviewPickerProps, 'bridge'> {
  reviewers: MekaReviewReviewerOption[];
  people: MekaReviewReviewerOption[] | undefined;
  onRetry: () => void;
  collabEmails: ReadonlySet<string>;
  onConfirm: (reviewers: MekaReviewReviewerOption[]) => void;
}

export function reviewerEmail(person: MekaReviewReviewerOption): string {
  return person.email.trim().toLowerCase();
}

export function MekaReviewReviewerPickerDialog({
  people, tasks, onRetry, collabEmails, reviewers, onConfirm, onClose, onCloseAutoFocus,
}: ReviewerPickerProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<MekaReviewReviewerOption[]>();
  const selected = draft ?? reviewers;
  const task = useMekaReviewTaskStates(tasks).reviewers;

  const term = query.trim().toLowerCase();
  const matches = Array.isArray(people) ? people.filter((person) => (
    [person.name, person.email, person.assignee, ...(person.disciplines ?? [])]
      .some((value) => value?.toLowerCase().includes(term))
  )) : [];
  const searchLabel = t('mekaReviewSubmit.reviewerSearchPlaceholder', '搜索姓名、邮箱或职能…');

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
        <Dialog.Content
          aria-describedby={undefined}
          className={PICKER_PANEL}
          style={WINDOW_NO_DRAG_STYLE}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <header className="shrink-0 space-y-2 px-5 pt-5 pb-3">
            <Dialog.Title className={PICKER_TITLE}>{t('mekaReviewSubmit.reviewerPickerTitle', '选择评审人')}</Dialog.Title>
            <SearchInput value={query} onChange={setQuery} placeholder={searchLabel} aria-label={searchLabel} />
          </header>
          <div className="min-h-24 overflow-y-auto px-5 pb-3" aria-busy={task.status === 'loading'}>
            {task.status === 'loading' ? (
              <p role="status" className="flex items-center gap-2 py-2 text-13 text-[var(--text-secondary)]">
                <Spinner size={12} />{t('mekaReviewSubmit.loadingReviewers', '正在加载评审人…')}
              </p>
            ) : isTaskFailure(task) ? (
              <div className="flex items-center justify-between gap-2 py-2">
                <p role="alert" className="break-words text-13 text-[var(--text-danger)]">{formatMekaReviewError(t, 'reviewers', task)}</p>
                <Button size="sm" compact variant="secondary" onClick={onRetry}>{t('mekaReviewSubmit.retry', '重试')}</Button>
              </div>
            ) : matches.length === 0 ? (
              <p className="py-2 text-13 text-[var(--text-secondary)]">
                {t('mekaReviewSubmit.reviewerEmpty', '未找到匹配成员')}
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-default)]">
                {matches.map((person) => {
                  const email = reviewerEmail(person);
                  const checked = selected.some((item) => reviewerEmail(item) === email);
                  const disabled = !checked && selected.length >= REVIEWERS_MAX;
                  return (
                    <li key={email}>
                      <label className="flex items-center gap-2.5 py-2 text-13 text-[var(--text-primary)]">
                        <Checkbox
                          aria-label={person.name || person.email}
                          checked={checked}
                          disabled={disabled}
                          onChange={() => setDraft(checked
                            ? selected.filter((item) => reviewerEmail(item) !== email)
                            : [...selected, person])}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{person.name || person.email}</span>
                          {person.name && <span className="block truncate text-12 text-[var(--text-secondary)]">{person.email}</span>}
                        </span>
                        {collabEmails.has(email) && <Badge>{t('mekaReviewSubmit.collabMemberTag', '协作中')}</Badge>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <footer className={PICKER_FOOTER}>
            <div className="mr-auto flex items-center gap-2">
              <Button tone="quiet" compact disabled={!selected.length} onClick={() => setDraft([])}>
                {t('mekaReviewSubmit.clear', '清空')}
              </Button>
              <span className="text-12 tabular-nums text-[var(--text-secondary)]" aria-live="polite">
                {selected.length} / {REVIEWERS_MAX}
              </span>
            </div>
            <Dialog.Close asChild>
              <Button variant="secondary">{t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant="cta" onClick={() => onConfirm(selected)}>
              {t('mekaReviewSubmit.confirm', '确定')}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
