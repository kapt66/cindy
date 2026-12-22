import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SearchInput } from '@/components/ui/search-input';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/lib/toast';
import type { MekaPersonPickerResponse, MekaReviewInfoOptions, MekaReviewReviewerOption,
  MekaReviewJiraIssue, MekaReviewDesktopSubmitBridge } from '../../../shared/meka-review-submit';
import { isTaskFailure, useMekaReviewAsyncTasks, useMekaReviewTaskStates } from './asyncTasks';
import { formatMekaReviewError } from './errorFormatting';
import { reviewerEmail } from './MekaReviewReviewerPickerDialog';
import { PICKER_FOOTER, PICKER_PANEL, PICKER_TITLE, REVIEWERS_MAX } from './types';

const normalize = (value: string) => value.toLowerCase().replace(/\s+/gu, '').replace(/^@/u, '');
const reviewerKeys = (person: MekaReviewReviewerOption) =>
  [person.name, person.email, person.email.split('@')[0], person.assignee, person.gitlabUsername, person.swarmUsername]
    .flatMap(value => value ? [normalize(value)] : []);

function preselectedPeople(people: MekaReviewReviewerOption[], values: string[] = []) {
  const selected = new Map<string, MekaReviewReviewerOption>();
  for (const value of values) {
    const term = normalize(value);
    if (!term) continue;
    const exact = people.filter(person => reviewerKeys(person).includes(term));
    const matches = exact.length ? exact : people.filter(person => reviewerKeys(person).some(key => key.includes(term)));
    if (matches.length === 1) selected.set(reviewerEmail(matches[0]), matches[0]);
  }
  return [...selected.values()];
}

export function MekaReviewConfirmDialog({ info, requestId, sessionId, bridge, onRespond, onCancel }: {
  info: MekaReviewInfoOptions;
  requestId: string;
  sessionId?: string;
  bridge: MekaReviewDesktopSubmitBridge;
  onRespond(response: MekaPersonPickerResponse): Promise<boolean>;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const [returnFocus] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const [jiraQuery, setJiraQuery] = useState(info.selectedJiraKey ?? '');
  const [prefillProjectKey, setPrefillProjectKey] = useState(info.selectedJiraKey?.split('-')[0]);
  const [jira, setJira] = useState<MekaReviewJiraIssue>();
  const [issues, setIssues] = useState<MekaReviewJiraIssue[]>([]);
  const [people, setPeople] = useState<MekaReviewReviewerOption[]>([]);
  const [selected, setSelected] = useState<MekaReviewReviewerOption[]>([]);
  const [personQuery, setPersonQuery] = useState('');
  const [revert, setRevert] = useState(info.defaultRevertAfterSubmit ?? true);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const prefillJira = useRef(info.selectedJiraKey);
  const touched = useRef(false);
  const refocus = useRef(false);
  const active = useRef(false);
  const jiraInput = useRef<HTMLInputElement>(null);
  const reviewerInput = useRef<HTMLInputElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const cancelRequest = useCallback((id: string) => bridge.cancel({ requestId: id }), [bridge]);
  const tasks = useMekaReviewAsyncTasks(cancelRequest);
  const { jiraSearch, reviewers } = useMekaReviewTaskStates(tasks);
  const projectKey = info.projectKey ?? prefillProjectKey;
  const term = jiraQuery.trim();
  const searchJira = useCallback(() => {
    setIssues([]);
    void tasks.run('jiraSearch', async ({ request, delay }) => {
      if (term && term !== prefillJira.current) await delay(300);
      return request(requestId => bridge.searchJira({ sessionId, requestId, query: term, projectKey }));
    }, ({ items }) => {
      const prefill = prefillJira.current;
      prefillJira.current = undefined;
      if (prefill) setJira(items.find(issue => issue.key.toUpperCase() === prefill.toUpperCase()));
      setIssues(items);
    });
  }, [bridge, projectKey, sessionId, tasks, term]);
  const loadPeople = useCallback(() => {
    void tasks.run('reviewers', ({ request }) => request(requestId => bridge.listReviewers({ sessionId, requestId })), ({ items }) => {
      const directory = [...new Map(items.filter(person => reviewerEmail(person)).map(person => [reviewerEmail(person), person])).values()];
      setPeople(directory);
      setSelected(preselectedPeople(directory, info.selectedReviewers));
    });
  }, [bridge, info.selectedReviewers, sessionId, tasks]);
  useEffect(() => {
    if (!jira) searchJira();
    return () => tasks.cancel('jiraSearch');
  }, [jira, searchJira, tasks]);
  useEffect(loadPeople, [loadPeople]);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const ready = !!jira && selected.length > 0;
  const focusPrimary = useCallback(() => {
    (ready ? confirmButton.current : !jira ? jiraInput.current : reviewerInput.current)?.focus();
  }, [jira, ready]);
  useLayoutEffect(() => {
    if (!touched.current || refocus.current) focusPrimary();
    refocus.current = false;
  }, [focusPrimary]);
  const chooseJira = (issue: MekaReviewJiraIssue) => {
    refocus.current = true;
    setJira(issue);
  };
  const submit = async () => {
    if (!jira || !ready || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const handled = await onRespond({ requestId, jira: { key: jira.key, summary: jira.summary },
        people: selected.map(({ email, name }) => ({ email, name: name || email })),
        ...(info.vcsKind === 'p4_review' && { revertAfterSubmit: revert }) });
      if (!handled && active.current) toast.error(t('mekaReviewSubmit.confirmReviewFailed', '无法发送提审确认'));
    } finally {
      submittingRef.current = false;
      if (active.current) setSubmitting(false);
    }
  };
  const handleKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    touched.current = true;
    if (event.key !== 'Enter') return;
    const target = event.target as HTMLElement;
    if (event.ctrlKey || event.metaKey || !target.closest('input,textarea,select,button,summary,[contenteditable],[role="listbox"]')) {
      event.preventDefault();
      void submit();
    }
  };
  const scope = info.vcsKind === 'p4_review'
    ? { label: 'Swarm Review', paths: info.scope.files, details: [info.scope.workspaceName || info.scope.workspacePath || info.scope.workspaceId, info.scope.changelist && 'CL ' + info.scope.changelist,
      info.scope.updateReviewId && 'Swarm #' + info.scope.updateReviewId, ...(info.scope.allowReopenFromChangelists ?? []).map(id => 'CL ' + id)] }
    : { label: 'GitLab MR', paths: info.scope.paths, details: [info.scope.instanceName || info.scope.instanceId, info.scope.submodulePath, info.scope.targetBranch] };
  const filtered = people.filter(person => !selected.includes(person) && reviewerKeys(person).some(key => key.includes(normalize(personQuery))));

  return <Dialog.Root open onOpenChange={open => { if (!open && !submittingRef.current) onCancel(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal-nested" />
      <Dialog.Content className={`modal-panel ${PICKER_PANEL}`} style={WINDOW_NO_DRAG_STYLE} aria-describedby={undefined}
        onPointerDownOutside={event => event.preventDefault()}
        onKeyDownCapture={handleKey} onPointerDownCapture={() => { touched.current = true; }}
        onOpenAutoFocus={event => { event.preventDefault(); focusPrimary(); }}
        onEscapeKeyDown={event => { if (event.isComposing || event.keyCode === 229) event.preventDefault(); }}
        onCloseAutoFocus={event => { if (returnFocus?.isConnected) { event.preventDefault(); returnFocus.focus(); } }}>
        <header className="shrink-0 space-y-2 px-5 pt-5 pb-3">
          <Dialog.Title className={PICKER_TITLE}>{t('mekaReviewSubmit.confirmReviewTitle', '确认本次提审')}</Dialog.Title>
          <div className="flex flex-wrap items-center gap-2"><Badge>{scope.label}</Badge>
            {info.summary && <p className="break-words text-13 text-[var(--text-primary)]">{info.summary}</p>}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-12 text-[var(--text-secondary)]">
            {scope.details.filter(Boolean).map((detail, index) => <span key={index} className="break-all">{detail}</span>)}
          </div>
          {scope.paths?.length ? <details className="text-13 text-[var(--text-secondary)]">
            <summary className="cursor-pointer">{t('mekaReviewSubmit.confirmReviewFileCount', '文件数 {{files}}', { files: scope.paths.length })}</summary>
            <ul className="mt-1 max-h-24 overflow-auto font-mono text-12">{scope.paths.map((path, index) => <li key={index} className="break-all">{path}</li>)}</ul>
          </details> : <p className="text-13 text-[var(--text-secondary)]">{t('mekaReviewSubmit.confirmReviewAllFiles', '范围内的全部改动文件')}</p>}
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto px-5 pb-4">
          <section className="space-y-1.5">
            <h3 className="text-13 font-medium">{t('mekaReviewSubmit.fieldJira', 'Jira 单')}</h3>
            {jira ? <div className="flex items-center gap-2 rounded-lg border border-[var(--border-default)] p-2 text-13">
              <Badge>{jira.key}</Badge><span className="min-w-0 flex-1 break-words">{jira.summary}</span>
              <Button size="sm" compact variant="secondary" disabled={submitting} onClick={() => {
                refocus.current = true;
                setPrefillProjectKey(undefined);
                setJira(undefined);
              }}>{t('mekaReviewSubmit.changeJira', '更换')}</Button>
            </div> : <>
              <SearchInput inputRef={jiraInput} value={jiraQuery} onChange={value => { prefillJira.current = undefined; setJiraQuery(value); setIssues([]); }}
                placeholder={t('mekaReviewSubmit.jiraSearchPlaceholder', '搜索 Jira 单号或标题，例如 SAGA2-101')}
                aria-label={t('mekaReviewSubmit.fieldJira', 'Jira 单')} />
              <div className="max-h-32 overflow-y-auto" aria-busy={jiraSearch.status === 'loading'}>
                {issues.map(issue => <Button key={issue.key} tone="quiet" className="w-full justify-start" onClick={() => chooseJira(issue)}>
                  <span className="font-mono">{issue.key}</span><span className="truncate">{issue.summary}</span>
                </Button>)}
                {jiraSearch.status === 'loading' && <Spinner size={12} />}
                {jiraSearch.status === 'success' && !issues.length && <p className="text-13 text-[var(--text-secondary)]">{t('mekaReviewSubmit.jiraEmpty', '未找到匹配的 Jira 单')}</p>}
                {isTaskFailure(jiraSearch) && <Button tone="quiet" onClick={searchJira}>{formatMekaReviewError(t, 'jiraSearch', jiraSearch)}</Button>}
              </div>
            </>}
          </section>
          <section className="space-y-1.5">
            <h3 className="text-13 font-medium">{t('mekaReviewSubmit.fieldReviewers', '评审人')}</h3>
            {!!selected.length && <div className="flex flex-wrap gap-1.5">{selected.map(person =>
              <Button key={person.email} title={person.email} size="sm" compact variant="secondary" disabled={submitting}
                aria-label={t('mekaReviewSubmit.confirmReviewRemovePerson', '移除 {{name}}', { name: person.name || person.email })}
                onClick={() => setSelected(selected.filter(row => row !== person))}>{person.name || person.email}<span aria-hidden>×</span></Button>)}</div>}
            <SearchInput inputRef={reviewerInput} value={personQuery} onChange={setPersonQuery} disabled={submitting}
              aria-label={t('mekaReviewSubmit.fieldReviewers', '评审人')}
              placeholder={t('mekaReviewSubmit.reviewerSearchPlaceholder', '搜索姓名、邮箱或职能…')} />
            <div className="max-h-32 overflow-y-auto" aria-busy={reviewers.status === 'loading'}>
              {filtered.map(person => <Button key={person.email} tone="quiet" className="w-full justify-start"
                aria-label={person.name ? person.name + ' ' + person.email : person.email}
                disabled={submitting || selected.length >= REVIEWERS_MAX} onClick={() => { setSelected([...selected, person]); setPersonQuery(''); }}>
                <span className="truncate">{person.name}</span><span className="truncate text-[var(--text-secondary)]">{person.email}</span>
              </Button>)}
              {reviewers.status === 'loading' && <Spinner size={12} />}
              {isTaskFailure(reviewers) && <Button tone="quiet" onClick={loadPeople}>{formatMekaReviewError(t, 'reviewers', reviewers)}</Button>}
            </div>
          </section>
          {info.vcsKind === 'p4_review' && <label className="flex items-center gap-2 text-13">
            <Checkbox checked={revert} disabled={submitting} onChange={() => setRevert(!revert)} />
            {info.scope.workspaceId
              ? t('mekaReviewSubmit.p4RevertRemoteOption', 'P4 提审后还原远程设备上的文件（仅保留搁置文件）')
              : t('mekaReviewSubmit.p4RevertOption', '提审后还原本地 P4 文件（保留搁置）')}
          </label>}
        </div>
        <footer className={PICKER_FOOTER}>
          <Dialog.Close asChild><Button variant="secondary" disabled={submitting}>{t('mekaReviewSubmit.cancel', '取消')}</Button></Dialog.Close>
          <Button ref={confirmButton} variant="cta" loading={submitting} disabled={!ready} onClick={() => void submit()}>
            {t('mekaReviewSubmit.confirmReviewTitle', '确认本次提审')}
          </Button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
