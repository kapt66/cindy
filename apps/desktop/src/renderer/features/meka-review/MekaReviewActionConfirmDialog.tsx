import * as Dialog from '@radix-ui/react-dialog';
import { ChevronRight, CircleAlert, ClipboardCheck, TriangleAlert, UserRound, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/input';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { extractIpcError } from '@/utils/ipcError';

import { canConfirmMekaMergePreview, canConfirmMekaReviewAssignee, canDetachMekaMergePreview, MEKA_REVIEW_ACTION_BODY_MAX_BYTES, MEKA_REVIEW_CONFIRM_REASON_DEFAULT_LENGTH,
  MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH, safeMekaReviewJiraUrl, selectedMekaMergeRuns, type MekaPickedPerson, type MekaReviewActionConfirmRequest,
  type MekaReviewActionConfirmResult, type MekaReviewDesktopSubmitBridge, type MekaReviewMergeOptionsEditor,
  type MekaReviewFileDiffResponse, type MekaReviewMergePreview as Preview, type MekaReviewMergeOptions,
  type MekaReviewActionSubmissionReply, type MekaReviewMergePreviewRun } from '../../../shared/meka-review-submit';
import { MekaReviewMergeFilesDialog } from './MekaReviewMergeFilesDialog';
import { MekaReviewMergePreview } from './MekaReviewMergePreview';
import { ReceiptLink } from './MekaReviewSubmitReceiptView';
import { MekaProjectPersonPickerDialog } from './MekaReviewReviewerPickerDialog';
import { formatMekaReviewDetail } from './errorFormatting';
import { PICKER_FOOTER, PICKER_TITLE } from './types';

const toneStyles = {
  primary: { Icon: ClipboardCheck, badge: 'bg-[var(--surface-chip)] text-[var(--text-primary)]' },
  warning: { Icon: TriangleAlert, badge: 'bg-[var(--warning-bg-soft)] text-[var(--warning-fg)]' },
  danger: { Icon: CircleAlert, badge: 'bg-[color-mix(in_srgb,var(--text-danger)_10%,transparent)] text-[var(--text-danger)]' },
};
const warningButton = [
  'text-[var(--warning-fg)] [--button-face-bg:var(--warning-bg-soft)] [--button-face-border:transparent]',
  'enabled:[&:not([aria-disabled=true])]:hover:[--button-face-bg:color-mix(in_srgb,var(--warning-fg)_18%,var(--surface-elevated))] enabled:[&:not([aria-disabled=true])]:hover:[--button-face-border:transparent]',
  'enabled:[&:not([aria-disabled=true])]:active:[--button-face-bg:color-mix(in_srgb,var(--warning-fg)_24%,var(--surface-elevated))] enabled:[&:not([aria-disabled=true])]:active:[--button-face-border:transparent]',
].join(' ');

interface MergeDraft {
  provider: 'p4' | 'gitlab';
  description: string;
  cleanupPendingChangelist: boolean;
  squash: boolean;
  removeSourceBranch: boolean;
}

function initialMergeDraft(editor: MekaReviewMergeOptionsEditor): MergeDraft {
  return {
    provider: editor.provider, description: editor.defaultDescription ?? '',
    cleanupPendingChangelist: editor.defaultCleanupPendingChangelist ?? true,
    squash: editor.defaultSquash ?? false, removeSourceBranch: editor.defaultRemoveSourceBranch ?? true,
  };
}

function mergeOptionsFor(draft: MergeDraft): MekaReviewMergeOptions {
  if (draft.provider === 'gitlab') return { gitlab: {
    commitMessage: draft.description, squash: draft.squash, removeSourceBranch: draft.removeSourceBranch,
  } };
  return { p4: { cleanupPendingChangelist: draft.cleanupPendingChangelist, commitDescription: draft.description } };
}

function defaultsFor(run: MekaReviewMergePreviewRun): MergeDraft {
  const defaults = run.mergeOptionDefaults;
  return initialMergeDraft(defaults.provider === 'p4' ? defaults : { ...defaults, defaultDescription: defaults.defaultCommitMessage });
}

function draftChanges(draft: MergeDraft, defaults: MergeDraft): Partial<MergeDraft> {
  return Object.fromEntries(Object.entries(draft).filter(([key, value]) => value !== defaults[key as keyof MergeDraft]));
}

function changedOptions(draft: MergeDraft, run: MekaReviewMergePreviewRun): MekaReviewMergeOptions | undefined {
  const { description, cleanupPendingChangelist, squash, removeSourceBranch } = draftChanges(draft, defaultsFor(run));
  const content = description?.trim() ? description : undefined;
  if (draft.provider === 'p4') return content !== undefined || cleanupPendingChangelist !== undefined ? {
    p4: { ...(content !== undefined && { commitDescription: content }), ...(cleanupPendingChangelist !== undefined && { cleanupPendingChangelist }) },
  } : undefined;
  return content !== undefined || squash !== undefined || removeSourceBranch !== undefined ? {
    gitlab: { ...(content !== undefined && { commitMessage: content }), ...(squash !== undefined && { squash }),
      ...(removeSourceBranch !== undefined && { removeSourceBranch }) },
  } : undefined;
}

function useMergePreview(requestId: string, enabled: boolean, direct: boolean, fetch: MekaReviewDesktopSubmitBridge['fetchMergePreview']) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ attempt: number; preview?: Preview; drafts: Record<string, MergeDraft>; failure?: 'auth' | 'unavailable' }>({
    attempt: -1, drafts: {},
  });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      if (!fetch) throw new Error('Preview unavailable');
      return fetch({ requestId, ...(direct && attempt > 0 && { refresh: true }) });
    }).then(preview => {
      if (!active || !preview) return;
      setState(previous => {
        const drafts = Object.fromEntries(preview.runs.map(run => {
          const old = previous.preview?.runs.find(item => item.runId === run.runId);
          const defaults = defaultsFor(run);
          const prior = previous.drafts[run.runId];
          if (!old || old.provider !== run.provider || !prior) return [run.runId, defaults];
          return [run.runId, old.revision === run.revision ? prior : direct ? { ...defaults, ...draftChanges(prior, defaultsFor(old)) } : defaults];
        }));
        return { attempt, preview, drafts };
      });
    }, (error: unknown) => {
      if (active) setState(previous => ({ ...previous, attempt,
        failure: extractIpcError(error)?.code === 'MEKA_REVIEW_AUTH_REQUIRED' ? 'auth' : 'unavailable' }));
    });
    return () => { active = false; };
  }, [attempt, direct, enabled, fetch, requestId]);
  return {
    ...state, refreshed: state.attempt > 0 && !state.failure, loading: state.attempt !== attempt,
    failure: state.attempt === attempt ? state.failure : undefined,
    refresh: () => setAttempt(value => value + 1),
    change: (runId: string, draft: MergeDraft) => setState(previous => ({ ...previous, drafts: { ...previous.drafts, [runId]: draft } })),
  };
}

function MergeOptionsFields({ draft, onChange, flat = false }: {
  draft: MergeDraft;
  onChange: (draft: MergeDraft) => void;
  flat?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const p4 = draft.provider === 'p4';
  const checkboxClass = 'flex cursor-pointer items-start gap-2 text-13 text-[var(--text-primary)]';
  return <fieldset className={cn('min-w-0 space-y-3', !flat && 'rounded-xl border border-[var(--border-default)] bg-[var(--surface)] px-3 pb-3')}>
    <legend className={cn('text-13 font-medium', flat ? 'mb-1.5' : 'px-1')}>{t('mekaReviewSubmit.mergeOptionsHeading')}</legend>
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
        aria-describedby={id + '-trailer-hint ' + id + '-count'} />
      <p className="flex items-start justify-between gap-2 text-12 text-[var(--text-secondary)]">
        <span id={id + '-trailer-hint'}>{t('mekaReviewSubmit.mergeTrailerHint')}</span>
        <span id={id + '-count'} className="shrink-0 tabular-nums">{draft.description.length} / {MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH}</span>
      </p>
    </div>
    {!p4 && <>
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

export function MekaReviewActionConfirmDialog({ request, bridge, onFinish, onRelogin }: {
  request: MekaReviewActionConfirmRequest;
  bridge: Pick<MekaReviewDesktopSubmitBridge, 'listReviewers' | 'cancel' | 'fetchMergePreview' | 'fetchFileDiff' | 'submitReviewAction'>;
  onFinish: (result: MekaReviewActionConfirmResult) => void;
  onRelogin?: () => void;
}) {
  const { t } = useTranslation();
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const [filesRun, setFilesRun] = useState<MekaReviewMergePreviewRun>();
  const filesOpener = useRef<HTMLButtonElement>(null);
  const [diffCache] = useState(() => new Map<string, Promise<MekaReviewFileDiffResponse>>());
  const { assigneePicker: picker, reason, mergePreviewTarget, mergeOptionsEditor: editor, tone = 'primary' } = request;
  const detachConfirm = mergePreviewTarget ? undefined : request.detachConfirm;
  const cancellingReview = request.reviewAction === 'cancel';
  const [assignee, setAssignee] = useState<MekaPickedPerson | null>(() => picker?.preselectCurrent !== false && picker?.currentEmail
    ? { email: picker.currentEmail, name: picker.currentName || picker.currentEmail } : null);
  const [note, setNote] = useState('');
  const [detach, setDetach] = useState(false);
  const [merge, setMerge] = useState<MergeDraft | undefined>(() => !mergePreviewTarget && editor ? initialMergeDraft(editor) : undefined);
  const [single, setSingle] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const [submissionError, setSubmissionError] = useState<Pick<Extract<MekaReviewActionSubmissionReply, { ok: false }>, 'reason' | 'message'>>();
  const submissionErrorReason = submissionError?.reason;
  const direct = !!request.submitTarget;
  const mergePreview = useMergePreview(request.requestId, !!mergePreviewTarget, direct, bridge.fetchMergePreview);
  const { preview, loading, failure, drafts } = mergePreview;
  const detachSingle = preview && single && canDetachMekaMergePreview(preview);
  const scope = detachSingle ? 'single' : preview?.scopeDefault;
  const selected = preview && scope ? selectedMekaMergeRuns(preview, scope) : [];
  const latestRevision = preview?.runs.find(run => run.runId === preview.requestedRunId)?.revision;
  const currentTarget = mergePreviewTarget && direct && mergePreview.refreshed && latestRevision
    ? { ...mergePreviewTarget, expectedRevision: latestRevision } : mergePreviewTarget;
  const stale = !!preview && latestRevision !== currentTarget?.expectedRevision;
  const reasonId = useId();
  const requiredLabel = t('mekaReviewSubmit.actionRequired');
  const optionalLabel = t('mekaReviewSubmit.actionOptional');
  const assigneeLabel = picker?.label ?? t('mekaReviewSubmit.actionAssignee');
  const pickerTitle = picker?.pickerTitle ?? t('mekaReviewSubmit.personPickerTitle', '选择成员');
  const maxLength = reason?.maxLength ?? MEKA_REVIEW_CONFIRM_REASON_DEFAULT_LENGTH;
  const { Icon, badge } = toneStyles[tone];
  const jiraKey = request.jiraKey?.trim();
  const jiraUrl = safeMekaReviewJiraUrl(preview?.jiraUrl) ??
    safeMekaReviewJiraUrl(preview?.runs.find(run => run.runId === preview.requestedRunId)?.jiraUrl);
  const reviewTitle = request.reviewTitle.trim();
  const hasJiraPrefix = jiraKey && reviewTitle.toUpperCase().startsWith(jiraKey.toUpperCase()) &&
    !/^\d/u.test(reviewTitle.slice(jiraKey.length));
  const trimmed = note.trim();
  const previewReady = preview && scope && currentTarget && !loading && !failure && (!detachSingle || detach) &&
    canConfirmMekaMergePreview(preview, currentTarget, scope);
  const canConfirm = (!cancellingReview || direct) && !submitting && submissionErrorReason !== 'conflict' && !picking && !filesRun
    && canConfirmMekaReviewAssignee(picker, assignee) && (!reason?.required || !!trimmed)
    && (!detachConfirm?.required || detach) && (!mergePreviewTarget || !!previewReady);
  const submissionMessage = (failure: NonNullable<typeof submissionError>) => formatMekaReviewDetail(failure.message ?? '') ||
    t(failure.reason === 'conflict' ? mergePreviewTarget ? 'mekaReviewSubmit.actionConflict' : 'mekaReviewSubmit.actionConflictReopen'
      : failure.reason === 'timeout' ? 'mekaReviewSubmit.actionTimedOut'
        : failure.reason === 'forbidden' ? 'mekaReviewSubmit.actionForbidden'
          : failure.reason === 'invalid' ? 'mekaReviewSubmit.actionInvalid'
            : failure.reason === 'too_large' ? 'mekaReviewSubmit.actionTooLarge'
              : failure.reason === 'upstream_close_failed' ? 'mekaReviewSubmit.actionCloseUpstreamFailed' : 'mekaReviewSubmit.actionSubmitFailed');
  const submit = (result: Extract<MekaReviewActionConfirmResult, { cancelled: false }>) => {
    if (!direct) return onFinish(result);
    if (inFlight.current) return;
    const { cancelled: _cancelled, ...fields } = result;
    const body = { ...fields, action: request.reviewAction, ...(request.actionMode && { mode: request.actionMode }),
      expectedRevision: currentTarget?.expectedRevision ?? request.submitTarget?.expectedRevision };
    const rejectSubmission = (failure: Extract<MekaReviewActionSubmissionReply, { ok: false }>) => {
      setSubmissionError(failure);
      inFlight.current = false;
      setSubmitting(false);
      if (cancellingReview && !failure.cancelled) {
        const message = submissionMessage(failure);
        toast.error(failure.code && !message.includes(failure.code) ? message + ' (' + failure.code + ')' : message);
      }
    };
    if (new TextEncoder().encode(JSON.stringify(body)).byteLength > MEKA_REVIEW_ACTION_BODY_MAX_BYTES) {
      return rejectSubmission({ ok: false, reason: 'too_large' });
    }
    if (!bridge.submitReviewAction) return rejectSubmission({ ok: false, reason: 'unavailable' });
    inFlight.current = true;
    setSubmitting(true);
    setSubmissionError(undefined);
    void bridge.submitReviewAction({ requestId: request.requestId, ...result }).then(reply => {
      if (!reply.ok) rejectSubmission(reply);
    }, (error: unknown) => {
      const ipc = extractIpcError(error);
      rejectSubmission({ ok: false, reason: 'unavailable', message: ipc?.message, code: ipc?.code });
    });
  };
  const confirm = () => {
    if (!canConfirm) return;
    const result = { cancelled: false as const, ...(trimmed && { reason: trimmed }), ...(picker && { assignee }),
      ...(cancellingReview && { closeUpstreamReview: true as const }) };
    if (mergePreviewTarget && scope && previewReady) {
      const expectedRevisions = Object.fromEntries(selected.map(run => [run.runId, run.revision]));
      const perRunMergeOptions = Object.fromEntries(selected.flatMap(run => {
        const options = direct ? changedOptions(drafts[run.runId], run) : mergeOptionsFor(drafts[run.runId]);
        return options ? [[run.runId, options]] : [];
      }));
      submit({ ...result, scope, expectedRevisions, perRunMergeOptions, confirmDetachGroup: !!detachSingle,
        ...(selected.length === 1 && { mergeOptions: perRunMergeOptions[selected[0].runId] }) });
      return;
    }
    if (mergePreviewTarget) return;
    const mergeOptions = merge && mergeOptionsFor(merge);
    submit({ ...result,
      ...(detachConfirm && { confirmDetachGroup: detach }), ...(mergeOptions && { mergeOptions }) });
  };
  const refreshPreview = () => {
    setSubmissionError(undefined);
    setDetach(false);
    diffCache.clear();
    mergePreview.refresh();
  };

  return <>
    <Dialog.Root open onOpenChange={open => { if (!open && !inFlight.current) onFinish({ cancelled: true }); }}>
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
          onPointerDownOutside={event => event.preventDefault()}
        >
          <header className="shrink-0 space-y-3 border-b border-[var(--border-default)] px-5 py-4">
            <div className="flex items-start gap-3">
              <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', badge)}><Icon size={18} aria-hidden /></span>
              <div className="min-w-0 flex-1">
                <Dialog.Title className={cn(PICKER_TITLE, 'break-words')}>{request.title}</Dialog.Title>
              </div>
              <Dialog.Close asChild>
                <Button compact size="sm" tone="quiet" disabled={submitting} className="size-7 px-0" aria-label={t('mekaReviewSubmit.actionClose')}>
                  <X size={16} aria-hidden />
                </Button>
              </Dialog.Close>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone="outline" className="min-w-0 shrink justify-start gap-2 px-2.5 py-1">
                {jiraKey && !hasJiraPrefix && <span className="shrink-0">{jiraKey}</span>}
                <span className="truncate" title={reviewTitle}>{reviewTitle}</span>
              </Badge>
              <ReceiptLink url={jiraUrl} label={t('mekaReviewSubmit.openJira')} />
            </div>
          </header>
          <div className="min-h-0 overflow-y-auto px-5 py-4" aria-busy={submitting}>
            <fieldset className="min-w-0 space-y-4" disabled={submitting}>
            <Dialog.Description className={cn('whitespace-pre-wrap break-words text-13 text-[var(--text-secondary)]',
              request.reviewAction === 'approve_high_risk' && request.description.startsWith('git ') &&
              'rounded-md bg-[var(--surface)] px-3 py-2 font-mono text-[var(--text-primary)]')}>
              {cancellingReview ? t('mekaReviewSubmit.actionCloseUpstreamHint') : request.description}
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
                  </> : <span className="block truncate text-13 text-[var(--text-placeholder)]">
                    {picker.placeholder ?? (picker.preselectCurrent === false ? t('settings.auxiliaryModels.emptySlot') : assigneeLabel)}
                  </span>}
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
            {merge && <MergeOptionsFields draft={merge} onChange={setMerge} />}
            {mergePreviewTarget && <MekaReviewMergePreview preview={preview} loading={loading} failed={!!failure}
              stale={stale} single={!!detachSingle} detachConfirmed={detach}
              onRefresh={refreshPreview}
              onFiles={(run, opener) => { filesOpener.current = opener; setFilesRun(run); }}
              onSingle={value => { setSingle(value); setDetach(false); }} onDetachConfirmed={setDetach}
              renderOptions={run => <MergeOptionsFields flat draft={drafts[run.runId]}
                onChange={draft => mergePreview.change(run.runId, draft)} />} />}
            </fieldset>
          </div>
          {failure && <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2">
            <p role="alert" className="min-w-0 flex-[1_1_15rem] break-words text-13 text-[var(--text-danger)]">
              {t(failure === 'auth' ? 'mekaReviewSubmit.mergePreviewAuthRequired' : 'mekaReviewSubmit.mergePreviewFailed')}
            </p>
            {failure === 'auth' && onRelogin && <Button variant="secondary" size="sm" compact onClick={() => {
              onFinish({ cancelled: true });
              onRelogin();
            }}>{t('mekaReviewSubmit.diagRelogin')}</Button>}
            <Button variant="secondary" size="sm" compact onClick={refreshPreview}>{t('mekaReviewSubmit.retry', '重试')}</Button>
          </div>}
          {submissionError && !cancellingReview && <p role="alert" className="shrink-0 px-5 py-2 text-13 text-[var(--text-danger)]">
            {submissionMessage(submissionError)}
          </p>}
          <footer className={PICKER_FOOTER}>
            <Dialog.Close asChild>
              <Button variant="secondary" ref={cancelButton} disabled={submitting}>{request.cancelLabel ?? t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant={tone === 'warning' ? 'primary' : 'cta'} tone={tone === 'danger' ? 'danger-solid' : 'default'}
              className={cn('h-auto min-h-8 min-w-0 whitespace-normal break-words', tone === 'warning' && warningButton)}
              disabled={!canConfirm} loading={submitting} onClick={confirm}>
              {submitting ? t('mekaReviewSubmit.actionSubmitting') : request.confirmLabel}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {filesRun && <MekaReviewMergeFilesDialog run={filesRun} requestId={request.requestId} fetchFileDiff={bridge.fetchFileDiff}
      cache={diffCache} onClose={() => setFilesRun(undefined)}
      onCloseAutoFocus={event => { event.preventDefault(); filesOpener.current?.focus(); }} />}
    {picking && picker && <MekaProjectPersonPickerDialog bridge={bridge} sessionId={request.sessionId} mode="single"
      purpose="local_check_assignee"
      title={pickerTitle} confirmLabel={picker.pickerConfirmLabel}
      currentEmail={picker.currentEmail} selectedEmails={assignee ? [assignee.email] : []}
      onClose={() => setPicking(false)}
      onCloseAutoFocus={event => { event.preventDefault(); pickerButton.current?.focus(); }}
      onConfirm={([person]) => {
        if (person && !canConfirmMekaReviewAssignee(picker, person)) {
          toast.warning([pickerTitle, t('mekaReviewSubmit.currentAssignee', '当前经办'), person.name || person.email].join(' · '));
          return;
        }
        if (person) setAssignee({ email: person.email, name: person.name || person.email });
        setPicking(false);
      }} />}
  </>;
}
