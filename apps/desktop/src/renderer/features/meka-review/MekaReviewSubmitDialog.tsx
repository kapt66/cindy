import * as Dialog from '@radix-ui/react-dialog';
import { Sparkles, X } from 'lucide-react';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type JSX } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Spinner } from '@/components/ui/spinner';
import { Tip } from '@/components/ui/tooltip';
import { useOptionalAuthUser } from '@/contexts/AuthContext';
import { getDataOwnerGeneration, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { SessionCollabClientContext, type SessionCollabState } from '@/features/session-collab/sessionCollab';
import { useSessionCollabAccess, useSessionCollabViewerEmail } from '@/features/session-collab/SessionCollabHostProvider';
import { cn } from '@/lib/utils';

import type {
  MekaReviewCandidateRepo,
  MekaReviewJiraIssue,
  MekaReviewReviewerOption,
  MekaReviewScopeRepoSuggestion,
  MekaReviewSubmitBatchResponse,
  MekaReviewSubmitBridge,
} from '../../../shared/meka-review-submit';
import { MekaReviewJiraPickerDialog } from './MekaReviewJiraPickerDialog';
import { MekaReviewRepoFilesDialog } from './MekaReviewRepoFilesDialog';
import { MekaReviewReviewerPickerDialog, reviewerEmail } from './MekaReviewReviewerPickerDialog';
import { cancelReviewRequest, repoKindLabel, REVIEWERS_MAX } from './types';

export interface MekaReviewSubmitDialogProps {
  open: boolean;
  sessionId: string | null;
  deviceId?: string | null;
  onClose: () => void;
  onSubmitted?: (result: MekaReviewSubmitBatchResponse) => void;
}

type Picker = { type: 'jira' | 'reviewers' } | { type: 'files'; repoKey: string };
type FileSelection = Map<string, ReadonlySet<string>>;
type AnalysisFeedback = { type: 'applied'; repos: MekaReviewScopeRepoSuggestion[] } | { type: 'failed' };

const FORM_ROW = 'grid grid-cols-[84px_minmax(0,1fr)_auto] items-center gap-x-3 py-3';
const FIELD_LABEL = 'text-13 font-medium text-[var(--text-primary)]';

function repoIdentity(repo: MekaReviewCandidateRepo): string {
  return JSON.stringify([repo.targetType, repo.repoKey, repo.targetKey]);
}

function selectedPaths(repo: MekaReviewCandidateRepo, selection: FileSelection): string[] {
  const override = selection.get(repoIdentity(repo));
  return repo.changedFiles.map(({ path }) => path).filter((path) => !override || override.has(path));
}

function useCollabReviewerEmails(sessionId: string | null): ReadonlySet<string> {
  const access = useSessionCollabAccess(sessionId ?? undefined);
  const viewerEmail = useSessionCollabViewerEmail();
  const user = useOptionalAuthUser();
  const collabClient = useContext(SessionCollabClientContext);
  const { refresh } = access;
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const [fallbackAccess, setFallbackAccess] = useState<{ owner: typeof owner; state: SessionCollabState }>();

  useEffect(() => {
    if (!sessionId) return;
    if (collabClient) {
      refresh();
      return;
    }
    // The app-level dialog can open outside the layout's collaboration provider.
    const api = window.electronAPI?.mekaCollab;
    if (!api || owner.dataOwnerId === null || access.available) return;
    let current = true;
    void api.getSession(owner.generation, sessionId).then((state) => {
      if (current && getDataOwnerGeneration() === owner) setFallbackAccess({ owner, state });
    }).catch(() => undefined);
    return () => { current = false; };
  }, [access.available, collabClient, owner, refresh, sessionId]);

  const snapshot = access.available ? access : fallbackAccess?.owner === owner ? fallbackAccess.state : access;
  const email = (viewerEmail ?? user?.email)?.trim().toLowerCase();
  const selfId = snapshot.isOwner ? snapshot.sessionOwnerId : undefined;
  const emails = new Set<string>();
  if (snapshot.accessMode && snapshot.accessMode !== 'off' && (email || selfId)) {
    for (const member of snapshot.members) {
      const address = member.email?.trim().toLowerCase();
      if (address && member.id !== selfId && address !== email) emails.add(address);
    }
  }
  return emails;
}

export function MekaReviewSubmitDialog(props: MekaReviewSubmitDialogProps): JSX.Element | null {
  if (!props.open) return null;
  return <OpenMekaReviewSubmitDialog key={JSON.stringify([props.sessionId, props.deviceId ?? null])} {...props} />;
}

function OpenMekaReviewSubmitDialog({ sessionId, deviceId, onClose, onSubmitted }: MekaReviewSubmitDialogProps): JSX.Element {
  const { t } = useTranslation();
  const api = window.electronAPI?.mekaReviewSubmit;
  const bridge = useMemo<MekaReviewSubmitBridge | undefined>(() => {
    if (!api || !deviceId) return api;
    return {
      ...api,
      searchJira: (params) => api.searchJira({ ...params, deviceId, sessionId }),
      readFileDiff: (params) => api.readFileDiff({ ...params, deviceId }),
      cancel: (params) => api.cancel({ ...params, deviceId }),
    };
  }, [api, deviceId, sessionId]);
  const collabEmails = useCollabReviewerEmails(sessionId);
  const [jira, setJira] = useState<MekaReviewJiraIssue>();
  const [summary, setSummary] = useState('');
  const [reviewerOptions, setReviewerOptions] = useState<MekaReviewReviewerOption[] | 'failed'>();
  const [reviewerSelection, setReviewerSelection] = useState<MekaReviewReviewerOption[]>();
  const [autoMerge, setAutoMerge] = useState(false);
  const [repos, setRepos] = useState<MekaReviewCandidateRepo[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [projectKey, setProjectKey] = useState<string>();
  const [selection, setSelection] = useState<FileSelection>(() => new Map());
  const [loadingRepos, setLoadingRepos] = useState(Boolean(bridge && sessionId));
  const [scanFailed, setScanFailed] = useState(false);
  const [picker, setPicker] = useState<Picker>();
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisFeedback, setAnalysisFeedback] = useState<AnalysisFeedback>();
  const [submitting, setSubmitting] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const analysisRequest = useRef<string | null>(null);
  const scanGeneration = useRef(0);
  const active = useRef(false);
  const submissionPending = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const pickerTrigger = useRef<HTMLButtonElement | null>(null);
  const autoMergeHintId = useId();
  const autoMergeLabel = t('mekaReviewSubmit.autoMerge', '自动合并');

  const shouldLoadReviewers = collabEmails.size > 0 || picker?.type === 'reviewers';
  useEffect(() => {
    if (!api || !sessionId || !shouldLoadReviewers || reviewerOptions !== undefined) return;
    let current = true;
    const request = deviceId ? api.listReviewers({ deviceId, sessionId }) : api.listReviewers();
    void request.then(({ items }) => {
      if (!current) return;
      const byEmail = new Map<string, MekaReviewReviewerOption>();
      for (const person of items) {
        const email = reviewerEmail(person);
        if (email && person.disciplines?.includes('program') && !byEmail.has(email)) byEmail.set(email, person);
      }
      setReviewerOptions([...byEmail.values()]);
    }, () => { if (current) setReviewerOptions('failed'); });
    return () => { current = false; };
  }, [api, deviceId, reviewerOptions, sessionId, shouldLoadReviewers]);

  const reviewers = reviewerSelection ?? (Array.isArray(reviewerOptions)
    ? reviewerOptions.filter((person) => collabEmails.has(reviewerEmail(person))).slice(0, REVIEWERS_MAX)
    : []);

  const cancelAnalysisRequest = useCallback(() => {
    const requestId = analysisRequest.current;
    analysisRequest.current = null;
    if (bridge && requestId) cancelReviewRequest(bridge, requestId);
  }, [bridge]);

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      scanGeneration.current++;
      cancelAnalysisRequest();
    };
  }, [cancelAnalysisRequest]);

  const loadRepos = useCallback(async (refresh = false) => {
    if (!bridge || !sessionId) return;
    const generation = ++scanGeneration.current;
    setLoadingRepos(true);
    setScanFailed(false);
    try {
      const result = await bridge.listCandidates({ sessionId, ...(refresh && { refreshRemoteVcs: true }), ...(deviceId && { deviceId }) });
      if (generation !== scanGeneration.current) return;
      setRepos(result.candidates);
      setWarnings(result.warnings ?? []);
      setProjectKey(result.projectKey);
      setSelection((previous) => {
        const next: FileSelection = new Map();
        for (const repo of result.candidates) {
          const key = repoIdentity(repo);
          if (previous.has(key)) next.set(key, new Set(selectedPaths(repo, previous)));
        }
        return next;
      });
    } catch {
      if (generation === scanGeneration.current) setScanFailed(true);
    } finally {
      if (generation === scanGeneration.current) setLoadingRepos(false);
    }
  }, [bridge, deviceId, sessionId]);

  useEffect(() => { void loadRepos(); }, [loadRepos]);

  const clearAnalysis = () => {
    cancelAnalysisRequest();
    setAnalyzing(false);
    setAnalysisFeedback(undefined);
  };

  const selectJira = (issue: MekaReviewJiraIssue) => {
    if (issue.key !== jira?.key) {
      clearAnalysis();
      setSummary('');
    }
    setJira(issue);
    setPicker(undefined);
  };

  const rows = repos.map((repo) => {
    const error = repo.scanError?.trim() || (repo.vcsState === 'local_pending' && !repo.changedFiles.length ? warnings[0] : undefined);
    return { repo, key: repoIdentity(repo), paths: error ? [] : selectedPaths(repo, selection), error };
  });
  const scannableRepos = rows.filter(({ error }) => !error).map(({ repo }) => repo);
  const hasChanges = scannableRepos.some(({ changedFiles }) => changedFiles.length > 0);
  const analyze = async () => {
    if (!bridge || !sessionId || !jira || !hasChanges || analysisRequest.current) return;
    const requestId = crypto.randomUUID();
    analysisRequest.current = requestId;
    setAnalyzing(true);
    setAnalysisFeedback(undefined);
    try {
      const result = await bridge.analyzeScope({ requestId, sessionId, jira, candidates: scannableRepos, ...(deviceId && { deviceId }) });
      if (analysisRequest.current !== requestId) return;
      if (!result.ok) {
        if (!result.cancelled) setAnalysisFeedback({ type: 'failed' });
        return;
      }
      const suggestions = new Map(result.repos.map((repo) => [JSON.stringify([repo.repoKey, repo.targetKey]), repo]));
      const next: FileSelection = new Map();
      for (const repo of scannableRepos) {
        const suggestion = suggestions.get(JSON.stringify([repo.repoKey, repo.targetKey]));
        next.set(repoIdentity(repo), new Set(suggestion?.selectedPaths ?? []));
      }
      setSelection(next);
      setSummary(result.suggestedSummary ?? '');
      setAnalysisFeedback({ type: 'applied', repos: result.repos.filter(({ reason }) => Boolean(reason)) });
    } catch {
      if (analysisRequest.current === requestId) setAnalysisFeedback({ type: 'failed' });
    } finally {
      if (analysisRequest.current === requestId) {
        analysisRequest.current = null;
        setAnalyzing(false);
      }
    }
  };

  const included = rows.filter(({ paths }) => paths.length > 0);
  const fileCount = included.reduce((total, { paths }) => total + paths.length, 0);
  const submit = async () => {
    if (!bridge || !sessionId || !jira || !included.length || submissionPending.current) return;
    clearAnalysis();
    submissionPending.current = true;
    setSubmitting(true);
    setSubmitFailed(false);
    let result: MekaReviewSubmitBatchResponse;
    try {
      result = await bridge.submitBatch({
        originSessionId: sessionId,
        jiraKey: jira.key,
        jiraTitle: jira.summary,
        ...(summary.trim() && { submitSummary: summary.trim() }),
        ...(deviceId && { deviceId }),
        autoMerge,
        reviewers: reviewers.map(reviewerEmail),
        items: included.map(({ repo, paths }) => ({
          targetType: repo.targetType,
          repoKey: repo.repoKey,
          targetKey: repo.targetKey,
          sourceKind: repo.sourceKind,
          sessionId: repo.sessionId,
          displayName: repo.displayName,
          rootCheckout: repo.rootCheckout,
          workspaceId: repo.workspaceId,
          repositoryId: repo.repositoryId,
          remoteProjectId: repo.remoteProjectId,
          selectedPaths: paths,
        })),
      });
    } catch {
      submissionPending.current = false;
      if (active.current) {
        setSubmitting(false);
        setSubmitFailed(true);
      }
      return;
    }
    if (active.current) {
      onClose();
      onSubmitted?.(result);
    }
  };

  const openPicker = (next: Picker, trigger: HTMLButtonElement) => {
    if (next.type === 'reviewers' && reviewerOptions === 'failed') setReviewerOptions(undefined);
    pickerTrigger.current = trigger;
    setPicker(next);
  };
  const refreshRepos = () => {
    clearAnalysis();
    void loadRepos(true);
  };
  const pickerProps = bridge && {
    bridge,
    onClose: () => setPicker(undefined),
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      pickerTrigger.current?.focus();
    },
  };
  const filePicker = picker?.type === 'files' ? rows.find(({ key }) => key === picker.repoKey) : undefined;
  const analysisDisabled = !jira
    ? t('mekaReviewSubmit.aiNeedJira', '请先选择关联的 Jira 单')
    : !hasChanges ? t('mekaReviewSubmit.aiNoChanges', '当前没有可分析的变更文件') : undefined;
  const errorMessage = t('ipcError.INTERNAL', '操作失败，请稍后重试。');

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !submissionPending.current) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal" />
        <Dialog.Content
          className="modal-panel fixed inset-0 z-modal m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(640px,calc(100vw-32px))] flex-col overflow-hidden focus:outline-none"
          style={WINDOW_NO_DRAG_STYLE}
          onOpenAutoFocus={() => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            opener.current?.focus();
          }}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <header className="shrink-0 border-b border-[var(--border-default)] px-5 py-4">
            <Dialog.Title className="text-18 font-medium text-[var(--text-primary)]">{t('mekaReviewSubmit.title', '提审')}</Dialog.Title>
            <Dialog.Description className="mt-1 text-12 text-[var(--text-secondary)]">
              {t('mekaReviewSubmit.brandLabel', 'Meka 工作区')}
            </Dialog.Description>
          </header>
          <div className="min-h-0 divide-y divide-[var(--border-default)] overflow-y-auto px-5" aria-busy={submitting}>
            <div className={FORM_ROW}>
              <div className={FIELD_LABEL}>
                {t('mekaReviewSubmit.fieldJira', 'Jira 单')} <span aria-hidden="true">*</span>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-13 text-[var(--text-primary)]">
                {jira && <>
                  <span className="shrink-0 font-mono font-semibold">{jira.key}</span>
                  <span className="min-w-16 flex-1 truncate" title={jira.summary}>{jira.summary}</span>
                </>}
              </div>
              <Button variant="secondary" size="sm" compact disabled={!bridge || !sessionId || submitting} onClick={(event) => openPicker({ type: 'jira' }, event.currentTarget)}>
                {jira ? t('mekaReviewSubmit.changeJira', '更换') : t('mekaReviewSubmit.selectJira', '选择 Jira 单')}
              </Button>
            </div>

            <div className={cn(FORM_ROW, 'items-start')}>
              <h3 className={FIELD_LABEL + ' py-1.5'}>{t('mekaReviewSubmit.fieldRepos', '仓库')}</h3>
              <div className="col-span-2 min-w-0">
                {rows.length > 0 ? (
                  <ul className="divide-y divide-[var(--border-default)]" aria-busy={loadingRepos}>
                    {rows.map(({ key, repo, paths, error }) => (
                      <li key={key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-1.5 first:pt-0">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <Tip text={repo.canonicalDir ?? repo.depotRoot ?? repo.repoKey} mono>
                            <span className="truncate text-13 font-medium text-[var(--text-primary)]">{repo.displayName}</span>
                          </Tip>
                          <Badge>{repoKindLabel(t, repo.repoKind)}</Badge>
                          {repo.existingActiveRun && <Badge tone="outline">{t('mekaReviewSubmit.activeRunBadge', '进行中')}</Badge>}
                          {error ? (
                            <span className="basis-full break-words text-12 text-[var(--text-danger)]" role="alert">
                              <span className="font-medium">{t('mekaReviewSubmit.scanFailed', '扫描失败')}</span> · {error}
                            </span>
                          ) : (
                            <span className="text-12 tabular-nums text-[var(--text-secondary)]">
                              {repo.changedFiles.length
                                ? t('mekaReviewSubmit.fileCountSelected', '已选 {{selected}} / 共 {{total}} 个文件', { selected: paths.length, total: repo.changedFiles.length })
                                : t('mekaReviewSubmit.fileCountZero', '0 个修改')}
                            </span>
                          )}
                        </div>
                        {error ? (
                          <Button variant="secondary" size="sm" compact disabled={loadingRepos || submitting} onClick={refreshRepos}>
                            {t('mekaReviewSubmit.retryScan', '重试')}
                          </Button>
                        ) : (
                          <Button variant="secondary" size="sm" compact disabled={!repo.changedFiles.length || loadingRepos || submitting} onClick={(event) => openPicker({ type: 'files', repoKey: key }, event.currentTarget)}>
                            {t('mekaReviewSubmit.selectFiles', '选择文件')}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : loadingRepos ? (
                  <p role="status" className="flex items-center gap-2 py-1.5 text-13 text-[var(--text-secondary)]">
                    <Spinner size={14} />{t('mekaReviewSubmit.loadingRepos', '正在扫描关联仓库…')}
                  </p>
                ) : !scanFailed && (
                  <p className="py-1.5 text-13 text-[var(--text-secondary)]">{t('mekaReviewSubmit.noRepos', '暂无关联仓库')}</p>
                )}
                {scanFailed && (
                  <div className="flex items-center justify-between gap-2 py-1.5">
                    <p role="alert" className="text-12 text-[var(--text-danger)]">
                      {t('mekaReviewSubmit.scanFailed', '扫描失败')} · {errorMessage}
                    </p>
                    <Button variant="secondary" size="sm" compact disabled={loadingRepos || submitting} onClick={refreshRepos}>
                      {t('mekaReviewSubmit.retryScan', '重试')}
                    </Button>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5">
                  {analyzing ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span role="status" className="flex items-center gap-2 text-12 text-[var(--text-secondary)]">
                        <Spinner size={14} />{t('mekaReviewSubmit.aiAnalyzing', '正在分析关联文件…')}
                      </span>
                      <Button tone="quiet" size="sm" compact onClick={clearAnalysis}>{t('mekaReviewSubmit.aiCancel', '取消分析')}</Button>
                    </div>
                  ) : (
                    <Tip text={analysisDisabled}>
                      <span className="inline-flex" tabIndex={analysisDisabled ? 0 : undefined}>
                        <Button variant="secondary" size="sm" compact disabled={Boolean(analysisDisabled) || loadingRepos || submitting} onClick={() => { void analyze(); }}>
                          <Sparkles size={14} aria-hidden="true" />{t('mekaReviewSubmit.aiAnalyze', 'AI 自动分析关联文件')}
                        </Button>
                      </span>
                    </Tip>
                  )}
                  <Button className="ml-auto" tone="quiet" size="sm" compact disabled={!bridge || !sessionId || loadingRepos || submitting} onClick={refreshRepos}>
                    {t('mekaReviewSubmit.refreshRepos', '刷新仓库')}
                  </Button>
                </div>
                {analysisFeedback?.type === 'failed' && (
                  <p role="status" className="mt-2 text-12 text-[var(--text-secondary)]">
                    {t('mekaReviewSubmit.aiFallbackError', 'AI 分析未完成，请手动勾选文件')}
                  </p>
                )}
                {analysisFeedback?.type === 'applied' && (
                  <details className="mt-2 text-12 text-[var(--text-secondary)]">
                    <summary className="cursor-pointer">{t('mekaReviewSubmit.aiApplied', '已按 Jira 自动勾选关联文件')}</summary>
                    <dl className="mt-1.5 space-y-1.5 pl-3">
                      {analysisFeedback.repos.map(({ repoKey, targetKey, reason }) => (
                        <div key={JSON.stringify([repoKey, targetKey])}>
                          <dt className="font-medium text-[var(--text-primary)]">{repos.find((repo) => repo.repoKey === repoKey && repo.targetKey === targetKey)?.displayName ?? repoKey}</dt>
                          <dd className="break-words">{reason}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}
              </div>
            </div>

            <div className={FORM_ROW}>
              <div className={FIELD_LABEL}>{t('mekaReviewSubmit.fieldReviewersOptional', '评审人（可选）')}</div>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {reviewers.map((person) => (
                  <Button key={person.email} size="xs" compact className="max-w-full" disabled={submitting} title={person.email} onClick={() => setReviewerSelection(reviewers.filter(({ email }) => email !== person.email))}>
                    <span className="sr-only">{t('mekaReviewSubmit.clear', '清空')} </span>
                    <span className="truncate">{person.name || person.email}</span><X size={12} aria-hidden="true" />
                  </Button>
                ))}
              </div>
              <div className="flex justify-end gap-1">
                {reviewers.length > 0 && <Button tone="quiet" size="sm" compact disabled={submitting} onClick={() => setReviewerSelection([])}>{t('mekaReviewSubmit.clear', '清空')}</Button>}
                <Button variant="secondary" size="sm" compact disabled={!bridge || !sessionId || submitting} onClick={(event) => openPicker({ type: 'reviewers' }, event.currentTarget)}>
                  {reviewers.length ? t('mekaReviewSubmit.changeReviewers', '修改') : t('mekaReviewSubmit.selectReviewers', '选择评审人')}
                </Button>
              </div>
            </div>
            <label className="flex cursor-pointer items-start gap-2 py-3 text-13 text-[var(--text-primary)]">
              <Checkbox aria-label={autoMergeLabel} aria-describedby={autoMergeHintId} className="mt-0.5" checked={autoMerge} disabled={submitting} onChange={(event) => setAutoMerge(event.currentTarget.checked)} />
              <span>
                <span className="block font-medium">{autoMergeLabel}</span>
                <span id={autoMergeHintId} className="mt-0.5 block text-12 text-[var(--text-secondary)]">
                  {t('mekaReviewSubmit.autoMergeHint', '勾选后，本地与远程审查通过且为低风险时自动合并；未勾选则进入人工审查')}
                </span>
              </span>
            </label>
          </div>
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] px-5 py-3">
            <div className="flex-1 text-12 tabular-nums text-[var(--text-secondary)]">
              {t('mekaReviewSubmit.footerSummary', '将提交 {{repoCount}} 个仓库 · 共 {{fileCount}} 个文件', {
                repoCount: included.length, fileCount,
              })}
              {submitFailed && <p role="alert" className="mt-1">{errorMessage}</p>}
            </div>
            <Dialog.Close asChild>
              <Button variant="secondary" disabled={submitting}>{t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant="cta" disabled={!jira || !included.length || loadingRepos || analyzing || submitting} aria-busy={submitting} onClick={() => { void submit(); }}>
              {submitting ? t('mekaReviewSubmit.submitting', '提审中…') : t('mekaReviewSubmit.submit', '发起提审')}
            </Button>
          </footer>

          {pickerProps && picker?.type === 'jira' && <MekaReviewJiraPickerDialog {...pickerProps} projectKey={projectKey} onSelect={selectJira} />}
          {pickerProps && picker?.type === 'reviewers' && <MekaReviewReviewerPickerDialog {...pickerProps} people={reviewerOptions} collabEmails={collabEmails} reviewers={reviewers} onConfirm={(people) => {
            setReviewerSelection(people);
            setPicker(undefined);
          }} />}
          {pickerProps && filePicker && sessionId && <MekaReviewRepoFilesDialog
            {...pickerProps}
            key={filePicker.key}
            sessionId={sessionId}
            repo={filePicker.repo}
            selectedPaths={filePicker.paths}
            onSelectionChange={() => { if (analysisRequest.current) clearAnalysis(); }}
            onConfirm={(paths) => {
              clearAnalysis();
              setSelection((previous) => new Map(previous).set(filePicker.key, new Set(paths)));
              setPicker(undefined);
            }}
          />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
