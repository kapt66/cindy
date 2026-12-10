import * as Dialog from '@radix-ui/react-dialog';
import { Activity, Sparkles, X } from 'lucide-react';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type JSX } from 'react';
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
  MekaReviewCandidatesResponse,
  MekaReviewJiraIssue,
  MekaReviewReviewerOption,
  MekaReviewScopeRepoSuggestion,
  MekaReviewSubmitBatchResponse,
  MekaReviewSubmitBridge,
} from '../../../shared/meka-review-submit';
import { MekaReviewJiraPickerDialog } from './MekaReviewJiraPickerDialog';
import { MekaReviewRepoFilesDialog } from './MekaReviewRepoFilesDialog';
import { MekaReviewReviewerPickerDialog, reviewerEmail } from './MekaReviewReviewerPickerDialog';
import { isTaskFailure, REMOTE_SCAN_DELAYS_MS, useMekaReviewAsyncTasks, useMekaReviewTaskStates } from './asyncTasks';
import { formatMekaReviewError, formatMekaReviewScanDetail, MekaReviewAnalysisError } from './errorFormatting';
import { captureFileSelection, defaultSelectedPaths, isFileBlocked, numberedChangelist, resolveFileSelection, selectedReopenChangelists } from './selectionPolicy';
import { repoKindLabel, REVIEWERS_MAX } from './types';

export interface MekaReviewSubmitDialogProps {
  open: boolean;
  sessionId: string | null;
  deviceId?: string | null;
  onClose: () => void;
  onSubmitted?: (result: MekaReviewSubmitBatchResponse) => void;
  onOpenDiagnostics?: () => void;
}

type Picker = { type: 'jira' | 'reviewers' } | { type: 'files'; repoKey: string };
type FileSelection = Map<string, ReadonlyMap<string, string | null>>;
const FORM_ROW = 'grid grid-cols-[116px_minmax(0,1fr)_auto] items-center gap-x-3 py-3';
const FIELD_LABEL = 'whitespace-nowrap text-13 font-medium text-[var(--text-primary)]';

function repoIdentity(repo: MekaReviewCandidateRepo): string {
  return JSON.stringify([repo.targetType, repo.repoKey, repo.targetKey]);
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

function OpenMekaReviewSubmitDialog({ sessionId, deviceId, onClose, onSubmitted, onOpenDiagnostics }: MekaReviewSubmitDialogProps): JSX.Element {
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
  const cancelRequest = useCallback((requestId: string) => bridge?.cancel({ requestId }) ?? Promise.resolve(), [bridge]);
  const tasks = useMekaReviewAsyncTasks(cancelRequest);
  const task = useMekaReviewTaskStates(tasks);
  const hasAnyLoading = Object.values(task).some(({ status }) => status === 'loading');
  const loadingRepos = task.repos.status === 'loading';
  const analyzing = task.aiAnalyze.status === 'loading';
  const submitting = task.submit.status === 'loading';
  const collabEmails = useCollabReviewerEmails(sessionId);
  const [jira, setJira] = useState<MekaReviewJiraIssue>();
  const [summary, setSummary] = useState('');
  const [reviewerOptions, setReviewerOptions] = useState<MekaReviewReviewerOption[]>();
  const [reviewerSelection, setReviewerSelection] = useState<MekaReviewReviewerOption[]>();
  const [autoMerge, setAutoMerge] = useState(false);
  const [repos, setRepos] = useState<MekaReviewCandidateRepo[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [projectKey, setProjectKey] = useState<string>();
  const [selection, setSelection] = useState<FileSelection>(() => new Map());
  const [picker, setPicker] = useState<Picker>();
  const [analysisFeedback, setAnalysisFeedback] = useState<MekaReviewScopeRepoSuggestion[]>();
  const opener = useRef<HTMLElement | null>(null);
  const pickerTrigger = useRef<HTMLButtonElement | null>(null);
  const autoMergeHintId = useId();
  const reviewerHintId = useId();
  const autoMergeLabel = t('mekaReviewSubmit.autoMerge', '自动合并');

  const loadReviewers = useCallback(() => {
    if (!api || !sessionId) return;
    void tasks.run('reviewers', ({ request }) => request((requestId) => api.listReviewers({
      requestId, ...(deviceId && { deviceId, sessionId }),
    })), ({ items }) => {
      const byEmail = new Map<string, MekaReviewReviewerOption>();
      for (const person of items) {
        const email = reviewerEmail(person);
        if (email && person.disciplines?.includes('program') && !byEmail.has(email)) byEmail.set(email, person);
      }
      setReviewerOptions([...byEmail.values()]);
    });
  }, [api, deviceId, sessionId, tasks]);

  const shouldLoadReviewers = collabEmails.size > 0 || picker?.type === 'reviewers';
  useEffect(() => {
    if (shouldLoadReviewers && tasks.getSnapshot().reviewers.status === 'idle') loadReviewers();
  }, [loadReviewers, shouldLoadReviewers, tasks]);

  const reviewers = reviewerSelection ?? (Array.isArray(reviewerOptions)
    ? reviewerOptions.filter((person) => collabEmails.has(reviewerEmail(person))).slice(0, REVIEWERS_MAX)
    : []);

  const loadRepos = useCallback((refresh = false) => {
    if (!bridge || !sessionId) return;
    const updateRepos = (result: MekaReviewCandidatesResponse) => {
      setRepos(result.candidates);
      setWarnings(result.warnings ?? []);
      setProjectKey(result.projectKey);
    };
    void tasks.run('repos', async ({ request, signal, setPhase, delay }) => {
      const listCandidates = (refreshRemoteVcs?: boolean) => request((requestId) => bridge.listCandidates({
        sessionId, requestId, ...(refreshRemoteVcs !== undefined && { refreshRemoteVcs }), ...(deviceId && { deviceId }),
      }));
      let result = await listCandidates(refresh ? true : undefined);
      let poll = 0;
      while (result.remoteScanPending || result.candidates.some((repo) => repo.vcsState === 'scanning')) {
        signal.throwIfAborted();
        updateRepos(result);
        setPhase('remote_vcs_poll');
        await delay(REMOTE_SCAN_DELAYS_MS[Math.min(poll++, REMOTE_SCAN_DELAYS_MS.length - 1)]);
        result = await listCandidates(false);
      }
      return result;
    }, (result) => {
      updateRepos(result);
      setSelection((previous) => {
        const next: FileSelection = new Map();
        for (const repo of result.candidates) {
          const key = repoIdentity(repo);
          if (previous.has(key)) next.set(key, captureFileSelection(repo, new Set(resolveFileSelection(repo, previous.get(key)))));
        }
        return next;
      });
    });
  }, [bridge, deviceId, sessionId, tasks]);

  useEffect(() => { void loadRepos(); }, [loadRepos]);

  const clearAnalysis = () => {
    tasks.cancel('aiAnalyze');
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
    const scanWarning = repo.scanWarnings?.find((warning) => warning.trim()) ?? warnings.find((warning) => warning.trim() && !warning.trimStart().startsWith('['));
    const error = repo.scanError?.trim() || (repo.vcsState === 'local_pending' && !repo.changedFiles.length ? scanWarning : undefined);
    const pending = repo.vcsState === 'scanning';
    const key = repoIdentity(repo);
    const paths = error || pending ? [] : resolveFileSelection(repo, selection.get(key));
    const conflicts = repo.changedFiles.filter((file) => file.conflict).length;
    const changelists = repo.repoKind === 'p4' ? new Set(repo.changedFiles.flatMap((file) => numberedChangelist(file) ?? [])).size : 0;
    return { repo, key, paths, error, pending, conflicts, changelists, localP4: repo.targetType === 'local_p4' };
  });
  const scannableRepos = rows.filter(({ error, pending }) => !error && !pending).map(({ repo }) => repo);
  const hasChanges = scannableRepos.some(({ changedFiles }) => changedFiles.some((file) => !isFileBlocked(file)));
  const analyze = () => {
    if (!bridge || !sessionId || !jira || !hasChanges || tasks.hasAnyLoading()) return;
    setAnalysisFeedback(undefined);
    void tasks.run('aiAnalyze', async ({ request }) => {
      const result = await request((requestId) => bridge.analyzeScope({ requestId, sessionId, jira, candidates: scannableRepos, ...(deviceId && { deviceId }) }));
      if (!result.ok && !result.cancelled) throw new MekaReviewAnalysisError(result.errorCode, result.errorMessage);
      return result;
    }, (result) => {
      if (!result.ok) return;
      const suggestions = new Map(result.repos.map((repo) => [JSON.stringify([repo.repoKey, repo.targetKey]), repo]));
      const next: FileSelection = new Map();
      for (const repo of scannableRepos) {
        const suggestion = suggestions.get(JSON.stringify([repo.repoKey, repo.targetKey]));
        const key = repoIdentity(repo);
        const allowed = new Set([...defaultSelectedPaths(repo), ...resolveFileSelection(repo, selection.get(key))]);
        const paths = new Set(suggestion?.selectedPaths.filter((path) => allowed.has(path)));
        next.set(key, captureFileSelection(repo, paths));
      }
      setSelection(next);
      setSummary(result.suggestedSummary ?? '');
      setAnalysisFeedback(result.repos.filter(({ reason }) => Boolean(reason)));
    });
  };

  const included = rows.filter(({ paths }) => paths.length > 0);
  const fileCount = included.reduce((total, { paths }) => total + paths.length, 0);
  const canSubmit = Boolean(bridge && sessionId && jira && included.length > 0 && reviewers.length > 0 && !hasAnyLoading);
  const submit = () => {
    if (!canSubmit || !bridge || !sessionId || !jira || tasks.hasAnyLoading()) return;
    void tasks.run('submit', ({ request }) => request((requestId) => bridge.submitBatch({
        requestId,
        originSessionId: sessionId,
        jiraKey: jira.key,
        jiraTitle: jira.summary,
        ...(summary.trim() && { submitSummary: summary.trim() }),
        ...(deviceId && { deviceId }),
        autoMerge,
        reviewers: reviewers.map(reviewerEmail),
        items: included.map(({ repo, paths }) => {
          const reopen = selectedReopenChangelists(repo, new Set(paths));
          return {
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
            ...(reopen.length > 0 && { allowReopenFromChangelists: reopen }),
          };
        }),
      })), (result) => {
      onClose();
      onSubmitted?.(result);
    });
  };

  const openPicker = (next: Picker, trigger: HTMLButtonElement) => {
    pickerTrigger.current = trigger;
    setPicker(next);
  };
  const refreshRepos = () => {
    loadRepos(true);
  };
  const pickerProps = bridge && {
    bridge,
    tasks,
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
  const scanningLocal = rows.some(({ localP4, pending }) => pending && localP4);
  const repoFailure = isTaskFailure(task.repos) ? formatMekaReviewError(t, 'repos', task.repos, { scanningLocal }) : undefined;
  const remotePoll = task.repos.status === 'loading' && task.repos.phase === 'remote_vcs_poll' && !scanningLocal;
  const missingReviewer = reviewers.length === 0 && !hasAnyLoading;

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && tasks.getSnapshot().submit.status !== 'loading') onClose(); }}>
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
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-default)] px-5 py-4">
            <div>
              <Dialog.Title className="text-18 font-medium text-[var(--text-primary)]">{t('mekaReviewSubmit.title', '提审')}</Dialog.Title>
              <Dialog.Description className="mt-1 text-12 text-[var(--text-secondary)]">
                {t('mekaReviewSubmit.brandLabel', 'Meka 工作区')}
              </Dialog.Description>
            </div>
            {onOpenDiagnostics && (
              <Button variant="secondary" size="sm" compact onClick={onOpenDiagnostics}>
                <Activity size={14} aria-hidden="true" />{t('mekaReviewSubmit.diagOpen', '诊断')}
              </Button>
            )}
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
                {loadingRepos && <p role="status" className="flex items-center gap-2 py-1.5 text-13 font-medium text-[var(--text-primary)]">
                  <Spinner size={12} />{remotePoll
                    ? t('mekaReviewSubmit.syncingRemoteRepos', '正在同步远程子仓变更…')
                    : t('mekaReviewSubmit.loadingRepos', '正在扫描关联仓库…')}
                </p>}
                {rows.length > 0 ? (
                  <ul className="divide-y divide-[var(--border-default)]" aria-busy={loadingRepos}>
                    {rows.map(({ key, repo, paths, error, pending, conflicts, changelists, localP4 }) => (
                      <li key={key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-1.5 first:pt-0">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <Tip text={repo.canonicalDir ?? repo.depotRoot ?? repo.repoKey} mono>
                            <span className="truncate text-13 font-medium text-[var(--text-primary)]">{repo.displayName}</span>
                          </Tip>
                          <Badge>{repoKindLabel(t, repo.repoKind)}</Badge>
                          {repo.branch && <span title={repo.targetBranch ?? repo.branch} className="max-w-full truncate font-mono text-11 text-[var(--text-secondary)]">{repo.branch}</span>}
                          {repo.detachedHead && <Badge tone="outline" title={repo.headSha ?? undefined}>{t('mekaReviewSubmit.detachedHead', '分离 HEAD')}</Badge>}
                          {repo.truncated && <Badge tone="outline" className="text-[var(--warning-fg)]">{t('mekaReviewSubmit.truncatedScan', '扫描结果已截断')}</Badge>}
                          {repo.existingActiveRun && <Badge tone="outline" title={t('mekaReviewSubmit.existingRunHint', '此仓库已有进行中的提审，本次提交会附着到已有记录')}>
                            {t('mekaReviewSubmit.activeRunBadge', '进行中')}
                          </Badge>}
                          {changelists > 0 && <Badge tone="outline" className="tabular-nums">{t('mekaReviewSubmit.numberedClCount', '已编号 CL · {{count}}', { count: changelists })}</Badge>}
                          {conflicts > 0 && <Badge tone="outline" className="tabular-nums text-[var(--text-danger)]">{t('mekaReviewSubmit.conflictCount', '冲突 · {{count}}', { count: conflicts })}</Badge>}
                          {pending && loadingRepos && (
                            <span className="flex items-center gap-1.5 text-12 text-[var(--text-secondary)]" role="status"><Spinner size={12} />{localP4
                              ? t('mekaReviewSubmit.scanningLocalP4', '正在扫描本地未打开变更…')
                              : t('mekaReviewSubmit.repoScanning', '扫描变更中…')}</span>
                          )}
                          {(error || (pending && !loadingRepos)) ? (
                            <span className="basis-full break-words text-12 text-[var(--text-danger)]" role="alert">
                              {error
                                ? <><span className="font-medium">{t('mekaReviewSubmit.scanFailed', '扫描失败')}</span> · {formatMekaReviewScanDetail(t, error)}</>
                                : task.repos.status === 'timeout'
                                  ? localP4 ? t('mekaReviewSubmit.p4ScanTimeout', '本地 P4 扫描超时') : t('mekaReviewSubmit.remoteScanTimeout', '远程子仓同步超时')
                                  : repoFailure}
                            </span>
                          ) : !pending && (
                            <span className="text-12 tabular-nums text-[var(--text-secondary)]">
                              {repo.changedFiles.length
                                ? t('mekaReviewSubmit.fileCountSelected', '已选 {{selected}} / 共 {{total}} 个文件', { selected: paths.length, total: repo.changedFiles.length })
                                : t('mekaReviewSubmit.fileCountZero', '0 个修改')}
                            </span>
                          )}
                          {pending && localP4 && repo.changedFiles.length > 0 && (
                            <details className="basis-full text-12 text-[var(--text-secondary)]">
                              <summary className="cursor-pointer tabular-nums">{t('mekaReviewSubmit.openedFileCount', '已发现 {{count}} 个打开的文件', { count: repo.changedFiles.length })}</summary>
                              <ul className="max-h-36 overflow-y-auto pl-4">
                                {repo.changedFiles.map(({ path }) => <li key={path} className="break-all font-mono">{path}</li>)}
                              </ul>
                            </details>
                          )}
                          {repo.scanWarnings?.filter((warning) => warning !== error).map((warning, index) => (
                            <span key={index} className="basis-full break-words text-12 text-[var(--warning-fg)]">{formatMekaReviewScanDetail(t, warning)}</span>
                          ))}
                        </div>
                        {error || (pending && !loadingRepos) ? (
                          <Button variant="secondary" size="sm" compact disabled={loadingRepos || analyzing || submitting} onClick={refreshRepos}>
                            {t('mekaReviewSubmit.retryScan', '重试')}
                          </Button>
                        ) : (
                          <Button variant="secondary" size="sm" compact disabled={pending || !repo.changedFiles.length || loadingRepos || analyzing || submitting} onClick={(event) => openPicker({ type: 'files', repoKey: key }, event.currentTarget)}>
                            {t('mekaReviewSubmit.selectFiles', '选择文件')}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : !loadingRepos && !repoFailure && (
                  <p className="py-1.5 text-13 text-[var(--text-secondary)]">{t('mekaReviewSubmit.noRepos', '暂无关联仓库')}</p>
                )}
                {repoFailure && (
                  <div className="flex items-center justify-between gap-2 py-1.5">
                    <p role="alert" className="text-12 text-[var(--text-danger)]">
                      {repoFailure}
                    </p>
                    <Button variant="secondary" size="sm" compact disabled={analyzing || submitting} onClick={refreshRepos}>
                      {t('mekaReviewSubmit.retryScan', '重试')}
                    </Button>
                  </div>
                )}
                {warnings.filter((warning) => !rows.some(({ error, repo }) => error === warning || repo.scanWarnings?.includes(warning))).map((warning, index) => (
                  <p key={index} className="break-words py-1.5 text-12 text-[var(--warning-fg)]">{formatMekaReviewScanDetail(t, warning)}</p>
                ))}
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
                        <Button variant="secondary" size="sm" compact disabled={Boolean(analysisDisabled) || hasAnyLoading} onClick={analyze}>
                          <Sparkles size={14} aria-hidden="true" />{t('mekaReviewSubmit.aiAnalyze', 'AI 自动分析关联文件')}
                        </Button>
                      </span>
                    </Tip>
                  )}
                  <Button className="ml-auto" tone="quiet" size="sm" compact disabled={!bridge || !sessionId || loadingRepos || analyzing || submitting} onClick={refreshRepos}>
                    {t('mekaReviewSubmit.refreshRepos', '刷新仓库')}
                  </Button>
                </div>
                {isTaskFailure(task.aiAnalyze) && (
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <p role="alert" className="break-words text-12 text-[var(--text-danger)]">{formatMekaReviewError(t, 'aiAnalyze', task.aiAnalyze)}</p>
                    <Button variant="secondary" size="sm" compact disabled={hasAnyLoading} onClick={analyze}>{t('mekaReviewSubmit.retry', '重试')}</Button>
                  </div>
                )}
                {analysisFeedback && (
                  <details className="mt-2 text-12 text-[var(--text-secondary)]">
                    <summary className="cursor-pointer">{t('mekaReviewSubmit.aiApplied', '已按 Jira 自动勾选关联文件')}</summary>
                    <dl className="mt-1.5 space-y-1.5 pl-3">
                      {analysisFeedback.map(({ repoKey, targetKey, reason }) => (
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
              <div className={FIELD_LABEL}>
                {t('mekaReviewSubmit.fieldReviewers', '评审人')} <span aria-hidden="true">*</span>
              </div>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {task.reviewers.status === 'loading' && <span role="status" className="flex items-center gap-1.5 text-12 text-[var(--text-secondary)]"><Spinner size={12} />{t('mekaReviewSubmit.loadingReviewers', '正在加载评审人…')}</span>}
                {isTaskFailure(task.reviewers) && <div className="flex flex-wrap items-center gap-1.5">
                  <span role="alert" className="break-words text-12 text-[var(--text-danger)]">{formatMekaReviewError(t, 'reviewers', task.reviewers)}</span>
                  <Button variant="secondary" size="sm" compact disabled={submitting} onClick={loadReviewers}>{t('mekaReviewSubmit.retry', '重试')}</Button>
                </div>}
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
              {hasAnyLoading && <p role="status" className="mt-1">{t('mekaReviewSubmit.waitForTasks', '等待后台任务完成…')}</p>}
              {missingReviewer && <p id={reviewerHintId} className="mt-1">{t('mekaReviewSubmit.needReviewer', '请选择至少 1 位评审人')}</p>}
              {isTaskFailure(task.submit) && <p role="alert" className="mt-1 break-words text-[var(--text-danger)]">{formatMekaReviewError(t, 'submit', task.submit)}</p>}
            </div>
            <Dialog.Close asChild>
              <Button variant="secondary" disabled={submitting}>{t('mekaReviewSubmit.cancel', '取消')}</Button>
            </Dialog.Close>
            <Button variant="cta" disabled={!canSubmit} aria-busy={submitting} aria-describedby={missingReviewer ? reviewerHintId : undefined} onClick={submit}>
              {submitting ? <><Spinner size={12} />{t('mekaReviewSubmit.submitting', '提审中…')}</>
                : isTaskFailure(task.submit) ? t('mekaReviewSubmit.retrySubmit', '重试提审') : t('mekaReviewSubmit.submit', '发起提审')}
            </Button>
          </footer>

          {pickerProps && picker?.type === 'jira' && <MekaReviewJiraPickerDialog {...pickerProps} projectKey={projectKey} onSelect={selectJira} />}
          {pickerProps && picker?.type === 'reviewers' && <MekaReviewReviewerPickerDialog {...pickerProps} onRetry={loadReviewers} people={reviewerOptions} collabEmails={collabEmails} reviewers={reviewers} onConfirm={(people) => {
            setReviewerSelection(people);
            setPicker(undefined);
          }} />}
          {pickerProps && filePicker && sessionId && <MekaReviewRepoFilesDialog
            {...pickerProps}
            key={filePicker.key}
            sessionId={sessionId}
            repo={filePicker.repo}
            selectedPaths={filePicker.paths}
            onConfirm={(paths) => {
              clearAnalysis();
              setSelection((previous) => new Map(previous).set(filePicker.key, captureFileSelection(filePicker.repo, new Set(paths))));
              setPicker(undefined);
            }}
          />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
