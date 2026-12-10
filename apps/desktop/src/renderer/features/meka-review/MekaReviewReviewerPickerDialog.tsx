import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SearchInput } from '@/components/ui/search-input';
import { Spinner } from '@/components/ui/spinner';

import type { MekaReviewReviewerOption } from '../../../shared/meka-review-submit';
import { PICKER_FOOTER, PICKER_PANEL, PICKER_TITLE, REVIEWERS_MAX, type MekaReviewPickerProps } from './types';

interface ReviewerPickerProps extends MekaReviewPickerProps {
  reviewers: MekaReviewReviewerOption[];
  onConfirm: (reviewers: MekaReviewReviewerOption[]) => void;
}

function reviewerEmail(person: MekaReviewReviewerOption): string {
  return person.email.trim().toLowerCase();
}

export function MekaReviewReviewerPickerDialog({
  bridge, reviewers, onConfirm, onClose, onCloseAutoFocus,
}: ReviewerPickerProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<MekaReviewReviewerOption[] | 'failed'>();
  const [selected, setSelected] = useState(() => new Map(reviewers.map((person) => [reviewerEmail(person), person])));

  useEffect(() => {
    let current = true;
    void bridge.listReviewers().then(
      ({ items }) => {
        if (!current) return;
        const byEmail = new Map<string, MekaReviewReviewerOption>();
        for (const person of items) {
          const email = reviewerEmail(person);
          if (email && !byEmail.has(email)) byEmail.set(email, person);
        }
        setPeople([...byEmail.values()]);
      },
      () => { if (current) setPeople('failed'); },
    );
    return () => { current = false; };
  }, [bridge]);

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
          <div className="min-h-24 overflow-y-auto px-5 pb-3" aria-busy={!people}>
            {!people ? <Spinner className="m-2 text-[var(--text-secondary)]" /> : people === 'failed' ? (
              <p role="alert" className="py-2 text-13 text-[var(--text-secondary)]">
                {t('ipcError.INTERNAL', '操作失败，请稍后重试。')}
              </p>
            ) : matches.length === 0 ? (
              <p className="py-2 text-13 text-[var(--text-secondary)]">
                {t('mekaReviewSubmit.reviewerEmpty', '未找到匹配成员')}
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-default)]">
                {matches.map((person) => {
                  const email = reviewerEmail(person);
                  const checked = selected.has(email);
                  const disabled = !checked && selected.size >= REVIEWERS_MAX;
                  return (
                    <li key={email}>
                      <label className="flex items-center gap-2.5 py-2 text-13 text-[var(--text-primary)]">
                        <Checkbox
                          aria-label={person.name || person.email}
                          checked={checked}
                          disabled={disabled}
                          onChange={() => setSelected((previous) => {
                            const next = new Map(previous);
                            if (next.has(email)) next.delete(email);
                            else if (next.size < REVIEWERS_MAX) next.set(email, person);
                            return next;
                          })}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{person.name || person.email}</span>
                          {person.name && <span className="block truncate text-12 text-[var(--text-secondary)]">{person.email}</span>}
                        </span>
                        {person.disciplines?.length ? (
                          <span className="max-w-[40%] truncate text-12 text-[var(--text-secondary)]">{person.disciplines.join(' · ')}</span>
                        ) : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <footer className={PICKER_FOOTER}>
            <div className="mr-auto flex items-center gap-2">
              <Button tone="quiet" compact disabled={!selected.size} onClick={() => setSelected(new Map())}>
                {t('mekaReviewSubmit.clear', '清空')}
              </Button>
              <span className="text-12 tabular-nums text-[var(--text-secondary)]" aria-live="polite">
                {selected.size} / {REVIEWERS_MAX}
              </span>
            </div>
            <Dialog.Close asChild>
              <Button variant="secondary">{t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant="cta" onClick={() => onConfirm([...selected.values()])}>
              {t('mekaReviewSubmit.confirm', '确定')}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
