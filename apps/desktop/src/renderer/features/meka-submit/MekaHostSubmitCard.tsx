import { useCallback, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { MekaFlowCardShell } from '@/components/chat/meka-submit/MekaFlowCardShell';
import {
  MekaSubmitChoicesBody, type MekaSubmitChoicesBodyProps,
} from '@/components/chat/meka-submit/MekaSubmitChoicesBody';
import {
  MekaSubmitScopeBody, type MekaSubmitScopeBodyHandle, type MekaSubmitScopeBodyProps,
} from '@/components/chat/meka-submit/MekaSubmitScopeBody';
import type { MekaFlowAction, MekaFlowChoices } from '../../../shared/mekaSubmitFlow';
import type { MekaSubmitScope } from '../../../shared/mekaSubmitScope';
import {
  isMekaJiraKey,
  type MekaHostSubmitRunView,
  type MekaHostSubmitTicketCandidate,
  type MekaHostSubmitUiAction,
} from '../../../shared/mekaHostSubmit';
import { useMekaHostSubmitBridge, type MekaHostSubmitDispatch } from './mekaHostSubmitBridge';
import { isMekaHostSubmitOutcomeUnknown, MekaHostSubmitExecutionBody } from './MekaHostSubmitExecutionBody';
import {
  MekaHostSubmitExcludedFiles, MekaHostSubmitOverviewBody, useMekaHostSubmitText, type MekaHostSubmitEdit,
} from './MekaHostSubmitOverviewBody';

export interface MekaHostSubmitCardProps {
  view: MekaHostSubmitRunView;
  onAction?: MekaHostSubmitDispatch;
  presentation?: 'dock' | 'receipt';
  readOnly?: boolean;
}

/** Mounted by the composer integration for the active session. */
export function MekaHostSubmitSessionCard({ sessionId }: { sessionId: string }) {
  const { view, dispatch } = useMekaHostSubmitBridge(sessionId);
  return view ? <MekaHostSubmitCard view={view} onAction={dispatch} /> : null;
}

export function MekaHostSubmitCard(props: MekaHostSubmitCardProps) {
  const { view } = props;
  return <MekaHostSubmitRunCard key={JSON.stringify([view.sessionId, view.runId])} {...props} />;
}

function MekaHostSubmitScopePicker({ scope, ...props }: MekaSubmitScopeBodyProps & { ref: Ref<MekaSubmitScopeBodyHandle> }) {
  // The legacy picker preselects suggested files at mount. Seed it from the host's
  // explicit selection, then expose the real suggestions before the first paint.
  const [showSuggestions, setShowSuggestions] = useState(false);
  useLayoutEffect(() => setShowSuggestions(true), []);
  return <MekaSubmitScopeBody {...props} scope={showSuggestions ? scope : {
    ...scope, files: scope.files.map(file => ({ ...file, suggested: false })),
  }} />;
}

function MekaHostSubmitChoicePicker({ choices, ...props }: MekaSubmitChoicesBodyProps) {
  // A sole candidate is auto-selected by the legacy picker at mount. An empty
  // host selection is intentional here, even when there's only one candidate.
  const [showOptions, setShowOptions] = useState(false);
  useLayoutEffect(() => setShowOptions(true), []);
  const seedEmpty = !showOptions && choices.mode === 'single' && choices.options.length === 1 && !choices.options[0]?.selected;
  return <MekaSubmitChoicesBody {...props} choices={seedEmpty ? { ...choices, options: [] } : choices} />;
}

interface MekaHostSubmitScopeDelta {
  added: ReadonlySet<string>;
  removed: ReadonlySet<string>;
}

function MekaHostSubmitRunCard({ view, onAction, presentation, readOnly = false }: MekaHostSubmitCardProps) {
  const text = useMekaHostSubmitText();
  const textOptions = {
    create: text('create'), touched: text('touched'),
  };
  const [gitTypeEditor, setGitTypeEditor] = useState(false);
  const [targetKey, setTargetKey] = useState('');
  const [sending, setSending] = useState(false);
  const submittedRevision = useRef<number>(undefined);
  const [failed, setFailed] = useState(false);
  const [manualTicket, setManualTicket] = useState(false);
  const [ticketDraft, setTicketDraft] = useState<string | null>(null);
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null);
  const [briefDraft, setBriefDraft] = useState<string | null>(null);
  const [scopeSaveCount, setScopeSaveCount] = useState(0);
  const [choiceSaveCount, setChoiceSaveCount] = useState(0);
  const summary = summaryDraft ?? view.summary;
  const brief = briefDraft ?? view.brief;
  const [choiceDrafts, setChoiceDrafts] = useState(() => new Map<string, readonly string[]>());
  const [scopeDrafts, setScopeDrafts] = useState(() => new Map<string, MekaHostSubmitScopeDelta>());
  const scopeBody = useRef<MekaSubmitScopeBodyHandle>(null);
  const pending = useRef(false);
  const receipt = presentation === 'receipt' || view.status === 'completed' || view.status === 'cancelled';
  const isReadOnly = readOnly && !receipt;
  const agent = !receipt && view.status === 'agent_assist';
  const outcomeUnknown = isMekaHostSubmitOutcomeUnknown(view);
  const draft = !receipt && !outcomeUnknown && (view.status === 'ready' || view.status === 'needs_input');
  const editor = view.drilldown === 'review' && gitTypeEditor ? 'git_type' : view.drilldown;
  const editing = !isReadOnly && (draft || view.status === 'failed_recoverable') && editor !== 'none' && !receipt && !outcomeUnknown;
  const manualOpen = editing && editor === 'ticket' && manualTicket;
  const awaitingExecution = () => !outcomeUnknown && submittedRevision.current === view.revision;
  const busy = sending || awaitingExecution();
  const blocked = busy || !onAction || isReadOnly;
  const ticketText = ticketDraft ?? view.ticket?.key ?? '';
  const validJiraKey = ticketText.trim().toUpperCase();
  const targets = editor === 'review' ? view.targets.filter(target => !target.skipped) : view.targets;
  const target = targets.find(item => item.targetKey === targetKey) ?? targets[0];
  const choiceField = JSON.stringify([editor, editor === 'review' ? target?.targetKey : undefined]);

  const send = async (action: MekaHostSubmitUiAction) => {
    if (!onAction || pending.current || awaitingExecution() || receipt || view.status === 'executing') return;
    if (agent && action.type !== 'cancel' && !(action.type === 'set_drilldown' && action.drilldown === 'none')) return;
    if (outcomeUnknown && action.type !== 'verify_remote' && action.type !== 'cancel') return;
    pending.current = true;
    setSending(true);
    setFailed(false);
    let applied = false;
    try {
      applied = await onAction({ runId: view.runId, revision: view.revision, action });
    } catch {
      // The host's authoritative view stays visible after a rejected action.
    }
    setFailed(!applied);
    if (applied) {
      switch (action.type) {
        case 'confirm_execute':
        case 'retry_failed': submittedRevision.current = view.revision; break;
        case 'set_scope':
          setScopeDrafts(previous => {
            const next = new Map(previous);
            next.delete(action.targetKey);
            return next;
          });
          setScopeSaveCount(count => count + 1);
          break;
        case 'set_summary': setSummaryDraft(null); setBriefDraft(null); break;
        case 'select_ticket':
          setTicketDraft(null);
          setManualTicket(false);
          // Both manual and candidate selection save the same Jira field.
          clearChoiceDraft();
          break;
        case 'select_review':
        case 'select_reviewers':
        case 'set_git_type': clearChoiceDraft(); break;
      }
    }
    pending.current = false;
    setSending(false);
  };

  const clearChoiceDraft = () => {
    setChoiceDrafts(previous => {
      const next = new Map(previous);
      next.delete(choiceField);
      return next;
    });
    setChoiceSaveCount(count => count + 1);
  };

  const edit = (field: MekaHostSubmitEdit) => {
    if (blocked || pending.current) return;
    setGitTypeEditor(field === 'git_type');
    void send({ type: 'set_drilldown', drilldown: field === 'git_type' ? 'review' : field });
  };
  const back = () => {
    setGitTypeEditor(false);
    void send({ type: 'set_drilldown', drilldown: 'none' });
  };

  useLayoutEffect(() => {
    setScopeDrafts(previous => {
      let next: typeof previous | undefined;
      for (const [key, delta] of previous) {
        const live = view.targets.find(item => item.targetKey === key);
        const available = new Set(live?.files.filter(file => !file.excludedNoiseReason).map(file => file.path));
        const added = new Set([...delta.added].filter(path => available.has(path)));
        const removed = new Set([...delta.removed].filter(path => available.has(path)));
        if (added.size === delta.added.size && removed.size === delta.removed.size) continue;
        next ??= new Map(previous);
        if (added.size || removed.size) next.set(key, { added, removed });
        else next.delete(key);
      }
      return next ?? previous;
    });
  }, [view.targets]);

  const scope = useMemo<MekaSubmitScope | null>(() => {
    if (editor !== 'scope' || !target) return null;
    const selected = new Set(target.selectedPaths);
    const delta = scopeDrafts.get(target.targetKey);
    return {
      scopeToken: target.targetKey,
      targetLabel: target.label,
      files: target.files.filter(file => !file.excludedNoiseReason).map(file => ({
        id: file.path,
        path: file.path,
        selected: (selected.has(file.path) || delta?.added.has(file.path) === true) && !delta?.removed.has(file.path),
        suggested: file.suggested ?? false,
        action: [file.action, file.touchedBySession && textOptions.touched].filter(Boolean).join(' · '),
        changelist: file.changelist === undefined ? undefined : String(file.changelist),
      })),
      actions: { batchAction: 'mekaHostSubmitScope' },
    };
  }, [editor, target, scopeDrafts, textOptions.touched]);

  // Reconcile the picker's internal selection only when the available paths or
  // host selection changes. Metadata-only pushes leave its search and selection mounted.
  const scopeKey = scope && target ? JSON.stringify([target.targetKey, scopeSaveCount,
    scope.files.map(file => file.path).sort(), [...target.selectedPaths].sort()]) : undefined;

  const hostChoices = useMemo<MekaFlowChoices | null>(() => {
    switch (editor) {
      case 'ticket': {
        const current = view.ticket;
        const candidates: MekaHostSubmitTicketCandidate[] = current && !view.ticketCandidates.some(ticket => ticket.key === current.key)
          ? [current, ...view.ticketCandidates] : view.ticketCandidates;
        return { mode: 'single', options: candidates.map(ticket => ({
          id: ticket.key, label: ticket.key, detail: [ticket.title, ticket.reason].filter(Boolean).join(' · '),
          selected: ticket.key === current?.key,
        })) };
      }
      case 'review':
        return { mode: 'single', options: target ? [
          { id: 'create', label: textOptions.create, selected: target.review?.mode === 'create' },
          ...(target.review?.candidates ?? []).filter(candidate => !candidate.targetKey || candidate.targetKey === target.targetKey)
            .map((candidate) => ({
              id: 'append:' + candidate.artifactId, label: candidate.label, detail: candidate.sourceBranch,
              selected: target.review?.mode === 'append' && target.review.artifactId === candidate.artifactId,
            })),
        ] : [] };
      case 'reviewers': {
        const selected = new Set(view.reviewers.map(reviewer => reviewer.email));
        const candidateEmails = new Set(view.reviewerCandidates.map(reviewer => reviewer.email));
        const candidates = [...view.reviewers.filter(reviewer => !candidateEmails.has(reviewer.email)), ...view.reviewerCandidates];
        return { mode: 'multi', options: candidates.map(reviewer => ({
          id: reviewer.email, label: reviewer.label, selected: selected.has(reviewer.email),
        })) };
      }
      case 'git_type':
        return { mode: 'single', options: view.gitAllowedTypes.map(type => ({
          id: type, label: type, selected: view.gitType === type,
        })) };
      default:
        return null;
    }
  }, [editor, target, textOptions.create, view.ticketCandidates, view.ticket, view.reviewers,
    view.reviewerCandidates, view.gitAllowedTypes, view.gitType]);

  const choiceDraft = choiceDrafts.get(choiceField);
  const choices = useMemo(() => {
    if (!hostChoices || !choiceDraft) return hostChoices;
    const selected = new Set(choiceDraft);
    return { ...hostChoices, options: hostChoices.options.map(option => ({ ...option, selected: selected.has(option.id) })) };
  }, [hostChoices, choiceDraft]);
  const choiceKey = hostChoices && JSON.stringify([choiceField, choiceSaveCount,
    hostChoices.options.map(option => option.id).sort(), hostChoices.options.filter(option => option.selected).map(option => option.id).sort()]);
  const selectedIds = useMemo(() => choices?.options.filter(option => option.selected).map(option => option.id) ?? [], [choices]);
  const choiceCount = selectedIds.length;
  const selectedPaths = scope?.files.filter(file => file.selected).map(file => file.path) ?? [];
  const changeTarget = (nextKey: string) => {
    if (nextKey === target?.targetKey) return;
    setTargetKey(nextKey);
  };
  const onScopeSelection = useCallback(() => {
    if (!scope || !target || !scopeBody.current) return;
    const bits = scopeBody.current.selection();
    const changed = scope.files.filter((file, index) => file.selected !== (bits[index] === '1'));
    if (!changed.length) return;
    const hostSelected = new Set(target.selectedPaths);
    setScopeDrafts(previous => {
      const existing = previous.get(target.targetKey);
      const added = new Set(existing?.added);
      const removed = new Set(existing?.removed);
      for (const { path, selected } of changed) {
        added.delete(path);
        removed.delete(path);
        const checked = !selected;
        if (checked !== hostSelected.has(path)) (checked ? added : removed).add(path);
      }
      const next = new Map(previous);
      if (added.size || removed.size) next.set(target.targetKey, { added, removed });
      else next.delete(target.targetKey);
      return next;
    });
  }, [scope, target]);

  const onChoicesSelection = useCallback((selected: readonly string[]) => {
    // The shared picker also reports its initial selection on mount. Only a
    // change relative to the displayed seed establishes a local draft.
    if (selected.length === selectedIds.length && selected.every(id => selectedIds.includes(id))) return;
    const hostSelected = hostChoices?.options.filter(option => option.selected).map(option => option.id) ?? [];
    setChoiceDrafts(previous => {
      const next = new Map(previous);
      if (selected.length === hostSelected.length && selected.every(id => hostSelected.includes(id))) next.delete(choiceField);
      else next.set(choiceField, selected);
      return next;
    });
  }, [choiceField, hostChoices, selectedIds]);

  const confirmEdit = () => {
    const first = selectedIds[0];
    if (editor === 'ticket' && isMekaJiraKey(first)) void send({ type: 'select_ticket', jiraKey: first });
    else if (editor === 'review' && target && first === 'create') void send({ type: 'select_review', targetKey: target.targetKey, mode: 'create' });
    else if (editor === 'review' && target && first?.startsWith('append:')) {
      void send({ type: 'select_review', targetKey: target.targetKey, mode: 'append', artifactId: first.slice('append:'.length) });
    } else if (editor === 'reviewers' && choiceCount > 0 && choiceCount <= 3) {
      void send({ type: 'select_reviewers', emails: selectedIds });
    } else if (editor === 'git_type' && first) void send({ type: 'set_git_type', gitType: first });
    else if (editor === 'scope' && target) {
      if (selectedPaths.length > 0) void send({ type: 'set_scope', targetKey: target.targetKey, selectedPaths });
    } else if (editor === 'summary') void send({ type: 'set_summary', summary, brief });
  };

  const actions: MekaFlowAction[] = [];
  const handlers = new Map<string, () => void>();
  const add = (id: string, label: string, role: MekaFlowAction['role'], handler: () => void, disabled = false) => {
    actions.push({ id, label, role, variant: role === 'primary' ? 'primary' : undefined, disabled });
    handlers.set(id, handler);
  };
  const cancel = () => add('cancel', text('cancel'), 'cancel', () => void send({ type: 'cancel' }));
  const assist = () => add('request_agent_assist', text('assist'), 'advice', () => void send({ type: 'request_agent_assist' }));
  const verify = () => add('verify_remote', text('verify'), 'primary', () => void send({ type: 'verify_remote' }));
  const partialNumberedCl = editor === 'scope' && typeof target?.changelist === 'number' && !target.skipped &&
    selectedPaths.length > 0 && selectedPaths.length < (scope?.files.length ?? 0);
  const canConfirm = view.canConfirm && !view.missingItems.some(item => item.blocking);
  if (!isReadOnly) {
    if (!receipt && !agent && view.status !== 'executing' && outcomeUnknown) {
      cancel();
      verify();
    } else if (draft || editing) {
      if (draft || view.failure?.nextActions.includes('cancel')) cancel();
      if (draft || view.failure?.nextActions.includes('request_agent_assist')) assist();
      if (editor === 'none') {
        add('refresh_facts', text('refresh'), 'secondary', () => void send({ type: 'refresh_facts' }));
        add('confirm_execute', text('confirm'), 'primary', () => void send({ type: 'confirm_execute' }), !canConfirm);
        if (!canConfirm) actions[actions.length - 1]!.title = view.missingItems.find(item => item.blocking)?.reason ?? text('missingRequired');
      } else {
        if (editor === 'ticket') add('manual_ticket', text('manualTicket'), 'secondary', () => setManualTicket(true));
        if (editor === 'scope' && target) {
          add('skip_target', text(target.skipped ? 'unskip' : 'skip'), 'secondary',
            () => void send({ type: 'skip_target', targetKey: target.targetKey, skipped: !target.skipped }));
        }
        add('back', text('back'), 'back', back);
        add('confirm_edit', text('done'), 'primary', confirmEdit,
          editor === 'scope' ? selectedPaths.length === 0 || !!target?.skipped || partialNumberedCl
            : editor !== 'summary' && (choiceCount === 0 || (editor === 'reviewers' && choiceCount > 3)));
      }
    } else if (!receipt) {
      if (view.status === 'collecting') cancel();
      if (view.status === 'waiting_dependency') {
        cancel();
        add('recheck_dependency', text('recheck'), 'primary', () => void send({ type: 'recheck_dependency' }));
      }
      if (view.status === 'failed_recoverable') {
        for (const action of new Set(view.failure?.nextActions ?? [])) {
          switch (action) {
            case 'cancel': cancel(); break;
            case 'request_agent_assist': assist(); break;
            case 'verify_remote': verify(); break;
            case 'refresh_facts':
              add(action, text('refresh'), 'secondary', () => void send({ type: 'refresh_facts' }));
              break;
            case 'set_drilldown': {
              const field = view.missingItems.find(item => item.blocking)?.field ?? (view.failure?.targetKey ? 'scope' : 'summary');
              add(action, text('edit'), 'secondary', () => {
                if (view.failure?.targetKey) setTargetKey(view.failure.targetKey);
                edit(field);
              });
              break;
            }
            case 'retry_failed':
              add(action, text('retry'), 'primary', () => void send({ type: 'retry_failed' }));
              break;
          }
        }
      }
    }
  }

  const targetPicker = (editor === 'scope' || editor === 'review') && targets.length > 1 && target
    ? <Select label={text('target')} value={target.targetKey} onValueChange={changeTarget}
      options={targets.map(item => ({ value: item.targetKey, label: item.label }))}
      width="full" size="compact" disabled={blocked} /> : null;

  const hasExclusions = target?.files.some(file => file.excludedNoiseReason);
  return <MekaFlowCardShell
    state={receipt ? 'receipt' : agent ? 'agent' : 'user'} label={text(receipt ? 'receipt' : 'card')} bodyLabel={text('body')}
    className={editing && scope ? '[@media(max-height:520px)]:max-h-[min(78dvh,360px)]'
      : draft && !editing ? '[@media(min-height:521px)]:max-h-[min(56dvh,440px)]' : undefined}
    header={<>
      {!agent && <h2 className="min-w-0 truncate text-13 font-medium">{text(receipt ? 'receipt' : editing ? editor as MekaHostSubmitEdit : 'title')}</h2>}
      {(view.status === 'executing' || view.status === 'collecting' || agent) && <Spinner size={12} aria-hidden="true" />}
      <span role="status" className="min-w-0 truncate text-12 text-[var(--text-secondary)]">{text(outcomeUnknown && !receipt && !agent ? 'outcome_unknown' : view.status)}</span>
      {agent && !isReadOnly && <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <Button size="sm" compact variant="secondary" tone="quiet" disabled={blocked} onClick={back}>{text('back')}</Button>
        <Button size="sm" compact variant="secondary" tone="quiet" disabled={blocked} onClick={() => void send({ type: 'cancel' })}>{text('cancel')}</Button>
      </div>}
      {editing && scope && targetPicker && <div className="ml-auto min-w-0 max-w-[55%]">{targetPicker}</div>}
    </>}
    bodyScroll={!(editing && scope)} actions={actions} actionBusy={blocked}
    actionDisabled={() => manualOpen} onAction={action => handlers.get(action.id)?.()}
    footerNote={isReadOnly ? <span role="status">{text('readOnlyNotice')}</span>
      : failed ? <span role="alert">{text('actionFailed')}</span>
      : busy ? <span role="status">{text('dispatching')}</span>
      : partialNumberedCl ? (view.missingItems.find(item => item.field === 'scope')?.reason ?? text('missingRequired'))
      : draft && editor === 'none' && !canConfirm ? text('missingRequired')
      : editor === 'reviewers' && choiceCount > 3 ? text('reviewerLimit') : undefined}
    footerInput={manualOpen ? <form className="flex flex-wrap items-start gap-2"
      onSubmit={event => {
        event.preventDefault();
        if (!isMekaJiraKey(validJiraKey) || blocked) return;
        void send({ type: 'select_ticket', jiraKey: validJiraKey });
      }}
      onKeyDown={event => { if (event.key === 'Escape') setManualTicket(false); }}
    >
      <div className="min-w-0 flex-1">
        <Input autoFocus aria-label={text('manualTicket')} maxLength={64} value={ticketText} disabled={blocked}
          aria-invalid={Boolean(ticketText) && !isMekaJiraKey(validJiraKey)}
          onChange={value => setTicketDraft(value === (view.ticket?.key ?? '') ? null : value)} />
        {ticketText && !isMekaJiraKey(validJiraKey) && <p className="text-12 text-[var(--text-danger)]">{text('invalidTicket')}</p>}
      </div>
      <Button size="sm" compact type="submit" disabled={blocked || !isMekaJiraKey(validJiraKey)}>{text('done')}</Button>
      <Button size="sm" compact type="button" variant="secondary" disabled={busy}
        onClick={() => setManualTicket(false)}>{text('closeInput')}</Button>
    </form> : undefined}
  >
    {editing && scope ? <>
      {hasExclusions && target && <div className="min-w-0 shrink-0 px-3 pt-1">
        <MekaHostSubmitExcludedFiles target={target} compact />
      </div>}
      <MekaHostSubmitScopePicker key={scopeKey} scope={scope} ref={scopeBody}
        disabled={blocked || !!target?.skipped} onSelectionChange={onScopeSelection} />
    </> : editing && choices ? <>
      {targetPicker}
      <MekaHostSubmitChoicePicker key={choiceKey} choices={choices}
        disabled={blocked || manualOpen} onSelectionChange={onChoicesSelection} />
    </> : editing && editor === 'summary' ? <div className="grid gap-2">
      <label className="grid gap-1 text-13">{text('brief')}
        <Input maxLength={60} value={brief} disabled={blocked} onChange={value => setBriefDraft(value === view.brief ? null : value)} />
      </label>
      <label className="grid gap-1 text-13">{text('summary')}
        <Textarea maxLength={500} value={summary} disabled={blocked} onChange={value => setSummaryDraft(value === view.summary ? null : value)} />
      </label>
    </div> : draft ? <MekaHostSubmitOverviewBody view={view} onEdit={edit} disabled={blocked} readOnly={isReadOnly} />
      : !agent ? <MekaHostSubmitExecutionBody view={view} /> : null}
  </MekaFlowCardShell>;
}
