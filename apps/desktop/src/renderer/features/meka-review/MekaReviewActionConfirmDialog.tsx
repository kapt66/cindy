import * as Dialog from '@radix-ui/react-dialog';
import { ChevronRight, CircleAlert, ClipboardCheck, TriangleAlert, UserRound, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Textarea } from '@/components/ui/input';
import { cn } from '@/lib/utils';

import { canConfirmMekaMergePreview, canDetachMekaMergePreview, MEKA_REVIEW_CONFIRM_REASON_DEFAULT_LENGTH,
  MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH, MEKA_REVIEW_MERGE_FIX_STATUS_MAX_LENGTH, MEKA_REVIEW_MERGE_JOB_MAX_LENGTH,
  MEKA_REVIEW_MERGE_JOBS_MAX_COUNT, selectedMekaMergeRuns, type MekaPickedPerson, type MekaReviewActionConfirmRequest,
  type MekaReviewActionConfirmResult, type MekaReviewDesktopSubmitBridge, type MekaReviewMergeOptionsEditor,
  type MekaReviewMergePreview as Preview, type MekaReviewMergeOptions } from '../../../shared/meka-review-submit';
import { MekaReviewMergePreview } from './MekaReviewMergePreview';
import { MekaProjectPersonPickerDialog } from './MekaReviewReviewerPickerDialog';
import { PICKER_FOOTER, PICKER_TITLE } from './types';

const toneStyles = {
  primary: { Icon: ClipboardCheck, badge: 'bg-[var(--surface-chip)] text-[var(--text-primary)]' },
  warning: { Icon: TriangleAlert, badge: 'bg-[var(--warning-bg-soft)] text-[var(--warning-fg)]' },
  danger: { Icon: CircleAlert, badge: 'bg-[color-mix(in_srgb,var(--text-danger)_10%,transparent)] text-[var(--text-danger)]' },
};
const warningButton = 'text-[var(--warning-fg)] [--button-face-bg:var(--warning-bg-soft)] [--button-face-border:var(--warning-bg-soft)] enabled:hover:[--button-face-bg:color-mix(in_srgb,var(--warning-fg)_18%,var(--surface-elevated))] enabled:active:[--button-face-bg:color-mix(in_srgb,var(--warning-fg)_24%,var(--surface-elevated))]';

interface MergeDraft {
  provider: 'p4' | 'gitlab';
  description: string;
  cleanupPendingChangelist: boolean;
  jobs: string;
  fixStatus: string;
  squash: boolean;
  removeSourceBranch: boolean;
}

function initialMergeDraft(editor: MekaReviewMergeOptionsEditor): MergeDraft {
  return {
    provider: editor.provider, description: editor.defaultDescription ?? '',
    cleanupPendingChangelist: editor.defaultCleanupPendingChangelist ?? true,
    jobs: editor.defaultJobs?.join(', ') ?? '', fixStatus: editor.defaultFixStatus ?? '',
    squash: editor.defaultSquash ?? false, removeSourceBranch: editor.defaultRemoveSourceBranch ?? true,
  };
}

function draftJobs(draft: MergeDraft) {
  return draft.provider === 'p4' ? draft.jobs.split(/[\s,，]+/u).filter(Boolean) : [];
}

function jobsInvalid(draft: MergeDraft) {
  const jobs = draftJobs(draft);
  return jobs.length > MEKA_REVIEW_MERGE_JOBS_MAX_COUNT || jobs.some(job => job.length > MEKA_REVIEW_MERGE_JOB_MAX_LENGTH);
}

function mergeOptionsFor(draft: MergeDraft): MekaReviewMergeOptions {
  if (draft.provider === 'gitlab') return { gitlab: {
    commitMessage: draft.description, squash: draft.squash, removeSourceBranch: draft.removeSourceBranch,
  } };
  const fixStatus = draft.fixStatus.trim();
  return { p4: { cleanupPendingChangelist: draft.cleanupPendingChangelist, commitDescription: draft.description,
    jobs: draftJobs(draft), ...(fixStatus && { fixStatus }) } };
}

function useMergePreview(requestId: string, enabled: boolean, fetch: MekaReviewDesktopSubmitBridge['fetchMergePreview']) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ attempt: number; preview?: Preview; drafts: Record<string, MergeDraft>; failed?: boolean }>({
    attempt: -1, drafts: {},
  });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      if (!fetch) throw new Error('Preview unavailable');
      return fetch({ requestId });
    }).then(preview => {
      if (!active || !preview) return;
      setState(previous => {
        const drafts = Object.fromEntries(preview.runs.map(run => {
          const old = previous.preview?.runs.find(item => item.runId === run.runId);
          const defaults = run.mergeOptionDefaults;
          return [run.runId, old?.revision === run.revision && old.provider === run.provider && previous.drafts[run.runId] ||
            initialMergeDraft(defaults.provider === 'p4' ? defaults : { ...defaults, defaultDescription: defaults.defaultCommitMessage })];
        }));
        return { attempt, preview, drafts };
      });
    }, () => { if (active) setState(previous => ({ ...previous, attempt, failed: true })); });
    return () => { active = false; };
  }, [attempt, enabled, fetch, requestId]);
  return {
    ...state, loading: state.attempt !== attempt, failed: state.attempt === attempt && state.failed === true,
    refresh: () => setAttempt(value => value + 1),
    change: (runId: string, draft: MergeDraft) => setState(previous => ({ ...previous, drafts: { ...previous.drafts, [runId]: draft } })),
  };
}

function MergeOptionsFields({ draft, onChange, invalidJobs }: {
  draft: MergeDraft;
  onChange: (draft: MergeDraft) => void;
  invalidJobs: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const p4 = draft.provider === 'p4';
  const checkboxClass = 'flex cursor-pointer items-start gap-2 text-13 text-[var(--text-primary)]';
  return <fieldset className="min-w-0 space-y-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface)] px-3 pb-3">
    <legend className="px-1 text-13 font-medium">{t('mekaReviewSubmit.mergeOptionsHeading')}</legend>
    {p4 && <label className={checkboxClass}>
      <Checkbox checked={draft.cleanupPendingChangelist} onChange={event => onChange({ ...draft, cleanupPendingChangelist: event.target.checked })} />
      {t('mekaReviewSubmit.mergeCleanupPending')}
    </label>}
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-13 font-medium">
        {p4 ? t('mekaReviewSubmit.mergeCommitDescription') : t('mekaReviewSubmit.mergeCommitMessage')}
      </label>
      <Textarea id={id} className="block resize-none" rows={3} maxLength={MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH}
        value={draft.description} onChange={description => onChange({ ...draft, description })}
        aria-describedby={id + '-count'} />
      <p id={id + '-count'} className="text-right text-12 tabular-nums text-[var(--text-secondary)]">
        {draft.description.length} / {MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH}
      </p>
    </div>
    {p4 ? <details className="group">
      <summary className={cn('inline-flex cursor-pointer list-none items-center gap-1 text-13 font-medium',
        invalidJobs && 'text-[var(--text-danger)]')}>
        <ChevronRight size={14} className="shrink-0 group-open:rotate-90" aria-hidden />
        {t('mekaReviewSubmit.mergeMoreOptions')}
      </summary>
      <div className="mt-2 space-y-3">
        <label className="block space-y-1.5 text-13">
          <span>{t('mekaReviewSubmit.mergeJobs')}</span>
          <Input value={draft.jobs} onChange={jobs => onChange({ ...draft, jobs })} error={invalidJobs}
            aria-invalid={invalidJobs || undefined} aria-describedby={id + '-jobs-hint'} />
        </label>
        <p id={id + '-jobs-hint'} className={cn('text-12', invalidJobs ? 'text-[var(--text-danger)]' : 'text-[var(--text-secondary)]')}>
          {t('mekaReviewSubmit.mergeJobsHint', { count: MEKA_REVIEW_MERGE_JOBS_MAX_COUNT, length: MEKA_REVIEW_MERGE_JOB_MAX_LENGTH })}
        </p>
        <label className="block space-y-1.5 text-13">
          <span>{t('mekaReviewSubmit.mergeFixStatus')}</span>
          <Input value={draft.fixStatus} onChange={fixStatus => onChange({ ...draft, fixStatus })} maxLength={MEKA_REVIEW_MERGE_FIX_STATUS_MAX_LENGTH} />
        </label>
      </div>
    </details> : <>
      <label className={checkboxClass}>
        <Checkbox checked={draft.removeSourceBranch} onChange={event => onChange({ ...draft, removeSourceBranch: event.target.checked })} />
        {t('mekaReviewSubmit.mergeRemoveSourceBranch')}
      </label>
      <label className={checkboxClass}>
        <Checkbox checked={draft.squash} onChange={event => onChange({ ...draft, squash: event.target.checked })} />
        {t('mekaReviewSubmit.mergeSquash')}
      </label>
    </>}
  </fieldset>;
}

export function MekaReviewActionConfirmDialog({ request, bridge, onFinish }: {
  request: MekaReviewActionConfirmRequest;
  bridge: Pick<MekaReviewDesktopSubmitBridge, 'listReviewers' | 'cancel' | 'fetchMergePreview'>;
  onFinish: (result: MekaReviewActionConfirmResult) => void;
}) {
  const { t } = useTranslation();
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const { assigneePicker: picker, reason, mergePreviewTarget, mergeOptionsEditor: editor, tone = 'primary' } = request;
  const detachConfirm = mergePreviewTarget ? undefined : request.detachConfirm;
  const [assignee, setAssignee] = useState<MekaPickedPerson | null>(() => picker?.currentEmail
    ? { email: picker.currentEmail, name: picker.currentName || picker.currentEmail } : null);
  const [note, setNote] = useState('');
  const [detach, setDetach] = useState(false);
  const [merge, setMerge] = useState<MergeDraft | undefined>(() => !mergePreviewTarget && editor ? initialMergeDraft(editor) : undefined);
  const [single, setSingle] = useState(false);
  const mergePreview = useMergePreview(request.requestId, !!mergePreviewTarget, bridge.fetchMergePreview);
  const { preview, loading, failed, drafts } = mergePreview;
  const detachSingle = preview && single && canDetachMekaMergePreview(preview);
  const scope = detachSingle ? 'single' : preview?.scopeDefault;
  const selected = preview && scope ? selectedMekaMergeRuns(preview, scope) : [];
  const stale = !!preview && preview.runs.find(run => run.runId === preview.requestedRunId)?.revision !== mergePreviewTarget?.expectedRevision;
  const reasonId = useId();
  const requiredLabel = t('mekaReviewSubmit.actionRequired');
  const optionalLabel = t('mekaReviewSubmit.actionOptional');
  const assigneeLabel = picker?.label ?? t('mekaReviewSubmit.actionAssignee');
  const maxLength = reason?.maxLength ?? MEKA_REVIEW_CONFIRM_REASON_DEFAULT_LENGTH;
  const { Icon, badge } = toneStyles[tone];
  const trimmed = note.trim();
  const invalidJobs = !!merge && jobsInvalid(merge);
  const previewReady = preview && scope && mergePreviewTarget && !loading && !failed && (!detachSingle || detach) &&
    canConfirmMekaMergePreview(preview, mergePreviewTarget, scope) && selected.every(run => !jobsInvalid(drafts[run.runId]));
  const canConfirm = !picking && (!picker?.required || assignee !== null) && (!reason?.required || !!trimmed)
    && (!detachConfirm?.required || detach) && !invalidJobs && (!mergePreviewTarget || !!previewReady);
  const confirm = () => {
    const result = { cancelled: false as const, ...(trimmed && { reason: trimmed }), ...(picker && { assignee }) };
    if (mergePreviewTarget && scope && previewReady) {
      const expectedRevisions = Object.fromEntries(selected.map(run => [run.runId, run.revision]));
      const perRunMergeOptions = Object.fromEntries(selected.map(run => [run.runId, mergeOptionsFor(drafts[run.runId])]));
      onFinish({ ...result, scope, expectedRevisions, perRunMergeOptions, confirmDetachGroup: !!detachSingle,
        ...(selected.length === 1 && { mergeOptions: perRunMergeOptions[selected[0].runId] }) });
      return;
    }
    if (mergePreviewTarget) return;
    const mergeOptions = merge && mergeOptionsFor(merge);
    onFinish({ ...result,
      ...(detachConfirm && { confirmDetachGroup: detach }), ...(mergeOptions && { mergeOptions }) });
  };

  return <>
    <Dialog.Root open onOpenChange={open => { if (!open) onFinish({ cancelled: true }); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
        <Dialog.Content
          className={cn('modal-panel fixed inset-0 z-modal-nested m-auto flex h-fit max-h-[calc(100vh-32px)] w-[calc(100vw-32px)] flex-col overflow-hidden focus:outline-none',
            mergePreviewTarget ? 'max-w-2xl' : 'max-w-md')}
          style={WINDOW_NO_DRAG_STYLE}
          onOpenAutoFocus={event => {
            event.preventDefault();
            (pickerButton.current ?? cancelButton.current)?.focus();
          }}
          onCloseAutoFocus={event => {
            if (!opener?.isConnected) return;
            event.preventDefault();
            opener.focus();
          }}
        >
          <header className="shrink-0 space-y-3 border-b border-[var(--border-default)] px-5 py-4">
            <div className="flex items-start gap-3">
              <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', badge)}><Icon size={18} aria-hidden /></span>
              <div className="min-w-0 flex-1">
                <Dialog.Title className={cn(PICKER_TITLE, 'break-words')}>{request.title}</Dialog.Title>
              </div>
              <Dialog.Close asChild>
                <Button compact size="sm" tone="quiet" className="size-7 px-0" aria-label={t('mekaReviewSubmit.actionClose')}>
                  <X size={16} aria-hidden />
                </Button>
              </Dialog.Close>
            </div>
            <Badge tone="outline" className="max-w-full justify-start gap-2 px-2.5 py-1">
              {request.jiraKey && <span className="shrink-0">{request.jiraKey}</span>}
              <span className="truncate" title={request.reviewTitle}>{request.reviewTitle}</span>
            </Badge>
          </header>
          <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
            <Dialog.Description className="whitespace-pre-wrap break-words text-13 text-[var(--text-secondary)]">
              {request.description}
            </Dialog.Description>
            {picker && <div className="space-y-1.5">
              <div id={reasonId + '-assignee'} className="flex items-center gap-2 text-13 font-medium">
                {assigneeLabel}<span className={picker.label ? 'sr-only' : 'text-12 font-normal text-[var(--text-secondary)]'}>{picker.required ? requiredLabel : optionalLabel}</span>
              </div>
              <button type="button" ref={pickerButton} aria-describedby={reasonId + '-assignee'} onClick={() => setPicking(true)}
                className="flex w-full items-center gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface)] px-3 py-2.5 text-left hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--surface-chip)] text-[var(--text-secondary)]">
                  <UserRound size={16} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  {assignee ? <>
                    <span className="block truncate text-13 font-medium">{assignee.name}</span>
                    <span className="block truncate text-12 text-[var(--text-secondary)]">{assignee.email}</span>
                  </> : <span className="block truncate text-13 text-[var(--text-placeholder)]">{picker.placeholder ?? assigneeLabel}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-1 text-12 text-[var(--text-secondary)]">
                  {assignee ? t('mekaReviewSubmit.actionChangeAssignee') : t('mekaReviewSubmit.actionChooseAssignee')}
                  <ChevronRight size={14} aria-hidden />
                </span>
              </button>
            </div>}
            {!!request.affectedRuns?.length && <section className="space-y-1.5">
              <h3 className="text-13 font-medium">{request.affectedRunsHeading ?? t('mekaReviewSubmit.actionAffectedRuns')}</h3>
              <ul className="divide-y divide-[var(--border-default)] rounded-xl border border-[var(--border-default)] bg-[var(--surface)]">
                {request.affectedRuns.map(run => <li key={run.runId} className="space-y-1 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 flex-1 break-words text-13 font-medium">{[run.jiraKey, run.displayTitle].filter(Boolean).join(' · ')}</span>
                    <Badge tone="outline" className="max-w-full whitespace-normal break-words">{run.stageLabel}</Badge>
                  </div>
                  {run.effectLabel && <p className="break-words text-12 text-[var(--text-secondary)]">{run.effectLabel}</p>}
                </li>)}
              </ul>
            </section>}
            {detachConfirm && <label className="flex items-start gap-2 rounded-xl bg-[var(--warning-bg-soft)] px-3 py-2.5 text-13 text-[var(--warning-fg)]">
              <Checkbox className="mt-0.5 shrink-0" checked={detach} required={detachConfirm.required} onChange={event => setDetach(event.target.checked)} />
              <span className="break-words">{detachConfirm.label}</span>
            </label>}
            {reason?.visible && <div className="space-y-1.5">
              <label htmlFor={reasonId} className="flex items-center gap-2 text-13 font-medium">
                {reason.label ?? t('mekaReviewSubmit.actionReason')}
                <span className={reason.label ? 'sr-only' : 'text-12 font-normal text-[var(--text-secondary)]'}>{reason.required ? requiredLabel : optionalLabel}</span>
              </label>
              <textarea id={reasonId} className="block w-full resize-none rounded-xl border border-[var(--border-default)] bg-[var(--surface)] px-3 py-2 text-13 placeholder:text-[var(--text-placeholder)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                rows={3} required={reason.required} maxLength={maxLength} value={note} onChange={event => setNote(event.target.value)}
                placeholder={reason.placeholder ?? t('mekaReviewSubmit.actionReasonPlaceholder')} aria-describedby={reasonId + '-count'} />
              <p id={reasonId + '-count'} className="text-right text-12 tabular-nums text-[var(--text-secondary)]">{note.length} / {maxLength}</p>
            </div>}
            {merge && <MergeOptionsFields draft={merge} onChange={setMerge} invalidJobs={invalidJobs} />}
            {mergePreviewTarget && <MekaReviewMergePreview preview={preview} loading={loading} failed={failed}
              stale={stale} single={!!detachSingle} detachConfirmed={detach} onRefresh={() => { setDetach(false); mergePreview.refresh(); }}
              onSingle={value => { setSingle(value); setDetach(false); }} onDetachConfirmed={setDetach}
              renderOptions={run => <MergeOptionsFields draft={drafts[run.runId]} invalidJobs={jobsInvalid(drafts[run.runId])}
                onChange={draft => mergePreview.change(run.runId, draft)} />} />}
          </div>
          <footer className={PICKER_FOOTER}>
            <Dialog.Close asChild>
              <Button variant="secondary" ref={cancelButton}>{request.cancelLabel ?? t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant={tone === 'warning' ? 'primary' : 'cta'} tone={tone === 'danger' ? 'danger-solid' : 'default'}
              className={cn('h-auto min-h-8 min-w-0 whitespace-normal break-words', tone === 'warning' && warningButton)}
              disabled={!canConfirm} onClick={confirm}>
              {request.confirmLabel}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {picking && picker && <MekaProjectPersonPickerDialog bridge={bridge} sessionId={request.sessionId} mode="single"
      purpose={picker.discipline === 'all' ? 'local_check_assignee' : 'reviewers'}
      title={picker.pickerTitle ?? t('mekaReviewSubmit.personPickerTitle', '选择成员')} confirmLabel={picker.pickerConfirmLabel}
      currentEmail={picker.currentEmail} selectedEmails={assignee ? [assignee.email] : []}
      onClose={() => setPicking(false)}
      onCloseAutoFocus={event => { event.preventDefault(); pickerButton.current?.focus(); }}
      onConfirm={([person]) => {
        if (person) setAssignee({ email: person.email, name: person.name || person.email });
        setPicking(false);
      }} />}
  </>;
}
