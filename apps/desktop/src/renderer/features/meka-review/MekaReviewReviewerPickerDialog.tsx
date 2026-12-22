import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SearchInput } from '@/components/ui/search-input';
import { Spinner } from '@/components/ui/spinner';

import type { MekaReviewReviewerOption, MekaReviewSubmitBridge } from '../../../shared/meka-review-submit';
import { isTaskFailure, useMekaReviewAsyncTasks, useMekaReviewTaskStates } from './asyncTasks';
import { formatMekaReviewError } from './errorFormatting';
import { PICKER_FOOTER, PICKER_PANEL, PICKER_TITLE, REVIEWERS_MAX, type MekaReviewPickerProps } from './types';

interface PersonPickerProps extends Omit<MekaReviewPickerProps, 'bridge' | 'onCloseAutoFocus'> {
  reviewers?: MekaReviewReviewerOption[];
  people: MekaReviewReviewerOption[] | undefined;
  onRetry: () => void;
  collabEmails?: ReadonlySet<string>;
  mode?: 'single' | 'multiple';
  title?: string;
  searchPlaceholder?: string;
  confirmLabel?: string;
  emptyLabel?: string;
  currentEmail?: string | null;
  selectedEmails?: readonly string[];
  maxSelection?: number;
  summary?: string;
  jiraKey?: string;
  onReselectJira?: (people: MekaReviewReviewerOption[]) => void;
  requireSelection?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
  onConfirm: (reviewers: MekaReviewReviewerOption[]) => void;
}

export function reviewerEmail(person: MekaReviewReviewerOption): string {
  return person.email.trim().toLowerCase();
}

export function MekaPersonPickerDialog({
  people, tasks, onRetry, collabEmails, reviewers = [], onConfirm, onClose, onCloseAutoFocus,
  mode = 'multiple', title, searchPlaceholder, confirmLabel, emptyLabel, currentEmail, selectedEmails,
  summary, jiraKey, onReselectJira, requireSelection, maxSelection = REVIEWERS_MAX,
}: PersonPickerProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<MekaReviewReviewerOption[]>();
  const single = mode === 'single';
  const initial = selectedEmails
    ? [...new Set(selectedEmails.map((email) => email.trim().toLowerCase()))]
      .flatMap((email) => people?.find((person) => reviewerEmail(person) === email) ?? [])
    : reviewers;
  const selection = draft ?? initial;
  const selected = single ? selection.slice(0, 1) : selection;
  const task = useMekaReviewTaskStates(tasks).reviewers;

  const term = query.trim().toLowerCase();
  const matches = Array.isArray(people) ? people.filter((person) => (
    [person.name, person.email, person.assignee, ...(person.disciplines ?? [])]
      .some((value) => value?.toLowerCase().includes(term))
  )) : [];
  const searchLabel = searchPlaceholder ?? t('mekaReviewSubmit.reviewerSearchPlaceholder', '搜索姓名、邮箱或职能…');
  const assigneeEmail = currentEmail?.trim().toLowerCase();

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
        <Dialog.Content
          aria-describedby={undefined}
          className={`modal-panel ${PICKER_PANEL}`}
          style={WINDOW_NO_DRAG_STYLE}
          onPointerDownOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <header className="shrink-0 space-y-2 px-5 pt-5 pb-3">
            <Dialog.Title className={PICKER_TITLE}>{title ?? t('mekaReviewSubmit.reviewerPickerTitle', '选择评审人')}</Dialog.Title>
            {summary && <p className="break-words text-13 text-[var(--text-secondary)]">{summary}</p>}
            {jiraKey && <div className="flex items-center gap-2">
              <Badge>{jiraKey}</Badge>
              {onReselectJira && <Button compact tone="quiet" onClick={() => onReselectJira(selected)}>
                {t('mekaReviewSubmit.reselectJira', '重选 Jira')}
              </Button>}
            </div>}
            <SearchInput value={query} onChange={setQuery} placeholder={searchLabel} aria-label={searchLabel} />
          </header>
          <div className="min-h-24 overflow-y-auto px-5 pb-3" aria-busy={task.status === 'loading'}>
            {task.status === 'loading' ? (
              <p role="status" className="flex items-center gap-2 py-2 text-13 text-[var(--text-secondary)]">
                <Spinner size={12} />{title ? t('mekaReviewSubmit.loadingPeople', '正在加载成员…')
                  : t('mekaReviewSubmit.loadingReviewers', '正在加载评审人…')}
              </p>
            ) : isTaskFailure(task) ? (
              <div className="flex items-center justify-between gap-2 py-2">
                <p role="alert" className="break-words text-13 text-[var(--text-danger)]">{formatMekaReviewError(t, 'reviewers', task)}</p>
                <Button size="sm" compact variant="secondary" onClick={onRetry}>{t('mekaReviewSubmit.retry', '重试')}</Button>
              </div>
            ) : matches.length === 0 ? (
              <p className="py-2 text-13 text-[var(--text-secondary)]">
                {emptyLabel ?? t('mekaReviewSubmit.reviewerEmpty', '未找到匹配成员')}
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-default)]">
                {matches.map((person) => {
                  const email = reviewerEmail(person);
                  const checked = selected.some((item) => reviewerEmail(item) === email);
                  const member = <>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{person.name || person.email}</span>
                      {person.name && <span className="block truncate text-12 text-[var(--text-secondary)]">{person.email}</span>}
                    </span>
                    {email === assigneeEmail && <Badge>{t('mekaReviewSubmit.currentAssignee', '当前经办')}</Badge>}
                    {collabEmails?.has(email) && <Badge>{t('mekaReviewSubmit.collabMemberTag', '协作中')}</Badge>}
                  </>;
                  return (
                    <li key={email}>
                      {single ? <button
                        type="button"
                        aria-pressed={checked}
                        className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-13 text-[var(--text-primary)] hover:bg-[var(--surface-hover)] aria-pressed:bg-[var(--surface-chip)]"
                        onClick={() => setDraft([person])}
                      >{member}</button> : <label className="flex items-center gap-2.5 py-2 text-13 text-[var(--text-primary)]">
                        <Checkbox
                          aria-label={person.name || person.email}
                          checked={checked}
                          disabled={!checked && selected.length >= maxSelection}
                          onChange={() => setDraft(checked
                            ? selected.filter((item) => reviewerEmail(item) !== email)
                            : [...selected, person])}
                        />
                        {member}
                      </label>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <footer className={PICKER_FOOTER}>
            {!single && <div className="mr-auto flex items-center gap-2">
              <Button tone="quiet" compact disabled={!selected.length} onClick={() => setDraft([])}>
                {t('mekaReviewSubmit.clear', '清空')}
              </Button>
              <span className="text-12 tabular-nums text-[var(--text-secondary)]" aria-live="polite">
                {selected.length} / {maxSelection}
              </span>
            </div>}
            <Dialog.Close asChild>
              <Button variant="secondary">{t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant="cta" disabled={(single || requireSelection) && selected.length === 0} onClick={() => onConfirm(selected)}>
              {confirmLabel ?? t('mekaReviewSubmit.confirm', '确定')}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export { MekaPersonPickerDialog as MekaReviewReviewerPickerDialog };

interface ProjectPersonPickerProps extends Omit<PersonPickerProps, 'people' | 'tasks' | 'onRetry'> {
  bridge: Pick<MekaReviewSubmitBridge, 'listReviewers' | 'cancel'>;
  selectedReviewers?: string[];
  sessionId?: string;
  purpose?: 'reviewers' | 'local_check_assignee';
}

export function MekaProjectPersonPickerDialog({ bridge, sessionId, purpose, selectedReviewers, ...props }: ProjectPersonPickerProps) {
  const [people, setPeople] = useState<MekaReviewReviewerOption[]>();
  const cancel = useCallback((requestId: string) => bridge.cancel({ requestId }), [bridge]);
  const tasks = useMekaReviewAsyncTasks(cancel);
  const load = useCallback(() => {
    void tasks.run('reviewers', ({ request }) => request(requestId => bridge.listReviewers({
      requestId, sessionId, ...(purpose === 'local_check_assignee' && { purpose }),
    })), ({ items }) => {
      const byEmail = new Map<string, MekaReviewReviewerOption>();
      for (const person of items) {
        const email = reviewerEmail(person);
        if (email && !byEmail.has(email)) byEmail.set(email, person);
      }
      setPeople([...byEmail.values()]);
    });
  }, [bridge, purpose, sessionId, tasks]);
  useLayoutEffect(load, [load]);

  const selectedEmails = selectedReviewers?.flatMap(value => {
    const key = value.trim().toLowerCase().replace(/^@/u, '');
    const matches = people?.filter(person => [person.email, person.email.split('@')[0], person.name, person.id,
      person.swarmUsername, person.gitlabUsername, person.assignee]
      .some(field => field?.trim().toLowerCase() === key));
    return matches?.length === 1 ? [matches[0].email] : [];
  });
  return <MekaPersonPickerDialog {...props} selectedEmails={selectedEmails ?? props.selectedEmails} people={people} tasks={tasks} onRetry={load} />;
}
