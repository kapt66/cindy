import * as Dialog from '@radix-ui/react-dialog';
import { Activity, ChevronRight, RefreshCw, Sparkles, X } from 'lucide-react';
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
import { isTaskFailure, REPO_SCAN_DELAYS_MS, useMekaReviewAsyncTasks, useMekaReviewTaskStates } from './asyncTasks';
import { formatMekaReviewError, formatMekaReviewScanDetail, MekaReviewAnalysisError } from './errorFormatting';
import { captureFileSelection, isFileBlocked, numberedChangelist, resolveFileSelection, selectedReopenChangelists } from './selectionPolicy';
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
type RepoDraft = { summary?: string; detail?: string };
const FORM_ROW = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 py-3 sm:grid-cols-[116px_minmax(0,1fr)_auto]';
const FIELD_LABEL = 'whitespace-nowrap text-13 font-medium text-[var(--text-primary)]';
const REPO_SCOPES = { local: 'reposLocal', remote: 'reposRemote' } as const;
type RepoScope = keyof typeof REPO_SCOPES;
const SCOPES: RepoScope[] = ['local', 'remote'];
const EMPTY_SELECTION = new Map<string, string | null>();
const REPO_SUMMARY_MAX_LENGTH = 120;
const REPO_DETAIL_MAX_LENGTH = 4_000;

function repoIdentity(repo: MekaReviewCandidateRepo): string {
  return JSON.stringify([repo.targetType, repo.repoKey, repo.targetKey]);
}

function repoScanSlot(repo: MekaReviewCandidateRepo): `repoScan:${string}` {
  return `repoScan:${repoIdentity(repo)}`;
}

function isDuplicateScanWarning(warning: string): boolean {
  return /^Unable to scan a local P4 workspace[.!]?$/iu.test(warning.trim());
}

function AnalysisElapsedTime({ startedAt }: { startedAt?: number }) {
  const { t } = useTranslation();
  const [sampledAt, setSampledAt] = useState(Date.now);
  useEffect(() => {
    if (startedAt === undefined) return;
    const timer = setInterval(() => setSampledAt(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);

  const elapsed = startedAt === undefined ? 0 : Math.floor((sampledAt - startedAt) / 1_000);
  return (
    <span aria-hidden="true" className="inline-grid shrink-0 text-12 tabular-nums">
      <span className="invisible col-start-1 row-start-1">({t('usageDetails.durationSeconds', '{{value}}s', { value: 88 })})</span>
      {elapsed >= 10 && <span className="col-start-1 row-start-1">({t('usageDetails.durationSeconds', '{{value}}s', { value: elapsed })})</span>}
    </span>
  );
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
  const [refreshingRepos, setRefreshingRepos] = useState(false);
  const hasAnyLoading = refreshingRepos || tasks.hasAnyLoading();
  const loadingRepos = task.reposLocal.status === 'loading' || task.reposRemote.status === 'loading';
  const analyzing = task.aiAnalyze.status === 'loading';
  const submitting = task.submit.status === 'loading';
  const collabEmails = useCollabReviewerEmails(sessionId);
  const [jira, setJira] = useState<MekaReviewJiraIssue>();
  const [repoDrafts, setRepoDrafts] = useState(() => new Map<string, RepoDraft>());
  const [expandedDetails, setExpandedDetails] = useState(() => new Set<string>());
  const [reviewerOptions, setReviewerOptions] = useState<MekaReviewReviewerOption[]>();
  const [reviewerSelection, setReviewerSelection] = useState<MekaReviewReviewerOption[]>();
  const [autoMerge, setAutoMerge] = useState(false);
  const [discoveries, setDiscoveries] = useState<Partial<Record<RepoScope, MekaReviewCandidatesResponse>>>({});
  const [showEmptyRepos, setShowEmptyRepos] = useState(false);
  const repos = useMemo(() => SCOPES.flatMap((scope) => discoveries[scope]?.candidates ?? []), [discoveries]);
  const projectKey = discoveries.local?.projectKey || discoveries.remote?.projectKey;
  const [selection, setSelection] = useState<FileSelection>(() => new Map());
  const [picker, setPicker] = useState<Picker>();
  const [analysisFeedback, setAnalysisFeedback] = useState<MekaReviewScopeRepoSuggestion[]>();
  const opener = useRef<HTMLElement | null>(null);
  const pickerTrigger = useRef<HTMLButtonElement | null>(null);
  const autoMergeHintId = useId();
  const reviewerHintId = useId();
  const repoFieldId = useId();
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

  const updateRepo = useCallback((candidate: MekaReviewCandidateRepo) => {
    const key = repoIdentity(candidate);
    const scope = candidate.targetType === 'local_p4' ? 'local' : 'remote';
    setDiscoveries((previous) => {
      const discovery = previous[scope];
      if (!discovery) return previous;
      return { ...previous, [scope]: { ...discovery,
        candidates: discovery.candidates.map((repo) => repoIdentity(repo) === key ? candidate : repo),
      } };
    });
    setSelection((previous) => {
      const current = previous.get(key);
      if (!current) return previous;
      return new Map(previous).set(key, captureFileSelection(candidate, new Set(resolveFileSelection(candidate, current))));
    });
  }, []);

  const scanRepo = useCallback((repo: MekaReviewCandidateRepo) => {
    if (!bridge || !sessionId) return;
    const { targetType, repoKey, targetKey, canonicalDir, workspaceId, repositoryId, remoteProjectId } = repo;
    return tasks.run(repoScanSlot(repo), async ({ request, delay }) => {
      let poll = 0;
      for (;;) {
        const { candidate } = await request((requestId) => bridge.scanRepo({
          sessionId, requestId, targetType, repoKey, targetKey, canonicalDir, workspaceId, repositoryId, remoteProjectId,
          mode: 'default', ...(deviceId && { deviceId }),
        }));
        if (candidate.vcsState !== 'scanning') return candidate;
        await delay(REPO_SCAN_DELAYS_MS[Math.min(poll++, REPO_SCAN_DELAYS_MS.length - 1)]);
      }
    }, updateRepo);
  }, [bridge, deviceId, sessionId, tasks, updateRepo]);

  const loadRepos = useCallback(async (scope: RepoScope, rescan = false) => {
    if (!bridge || !sessionId) return;
    const scans: Promise<void>[] = [];
    await tasks.run(REPO_SCOPES[scope], ({ request }) => request((requestId) => bridge.listCandidates({
      sessionId, requestId, scope, ...(scope === 'remote' && { refreshRemoteVcs: false }), ...(deviceId && { deviceId }),
    })), (result) => {
      setDiscoveries((previous) => ({ ...previous, [scope]: result }));
      if (rescan) {
        for (const repo of result.candidates) {
          const scan = scanRepo(repo);
          if (scan) scans.push(scan);
        }
      }
    });
    await Promise.all(scans);
  }, [bridge, deviceId, sessionId, scanRepo, tasks]);

  useEffect(() => { for (const scope of SCOPES) void loadRepos(scope); }, [loadRepos]);

  const refreshRepos = async () => {
    if (!bridge || !sessionId || refreshingRepos || tasks.hasAnyLoading()) return;
    setRefreshingRepos(true);
    try {
      await Promise.all(SCOPES.map((scope) => loadRepos(scope, true)));
    } finally {
      setRefreshingRepos(false);
    }
  };

  useEffect(() => {
    for (const repo of repos) {
      const state = tasks.getSnapshot()[repoScanSlot(repo)];
      if (repo.vcsState === 'scanning' && (!state || state.status === 'idle')) void scanRepo(repo);
    }
  }, [repos, scanRepo, tasks]);

  const clearAnalysis = () => {
    tasks.cancel('aiAnalyze');
    setAnalysisFeedback(undefined);
  };

  const selectJira = (issue: MekaReviewJiraIssue) => {
    if (issue.key !== jira?.key) {
      clearAnalysis();
      if (jira) {
        setRepoDrafts(new Map());
        setExpandedDetails(new Set());
      }
    }
    setJira(issue);
    setPicker(undefined);
  };

  const rows = repos.map((repo, index) => {
    const key = repoIdentity(repo);
    const slot = repoScanSlot(repo);
    const scanTask = task[slot];
    const failure = scanTask?.status === 'loading' ? scanTask.previousFailure : scanTask;
    const error = isTaskFailure(failure) ? formatMekaReviewError(t, slot, failure) : repo.scanError?.trim();
    const failed = Boolean(error) || repo.vcsState === 'error' || repo.vcsState === 'offline' || repo.vcsState === 'uninitialized';
    const waitingForScan = repo.vcsState === 'scanning' && !isTaskFailure(scanTask);
    const pending = scanTask?.status === 'loading' || waitingForScan || task[`repoReconcile:${key}`]?.status === 'loading';
    const paths = failed || waitingForScan ? [] : resolveFileSelection(repo, selection.get(key) ?? EMPTY_SELECTION);
    const confirmedEmpty = !repo.changedFiles.length && !failed && (repo.vcsState === undefined || repo.vcsState === 'ready');
    const conflicts = repo.changedFiles.filter((file) => file.conflict).length;
    const changelists = repo.repoKind === 'p4' ? new Set(repo.changedFiles.flatMap((file) => numberedChangelist(file) ?? [])).size : 0;
    return { repo, key, index, paths, error, failed, confirmedEmpty, pending, waitingForScan, conflicts, changelists, localP4: repo.targetType === 'local_p4' };
  });
  const scannableRepos = rows.filter(({ failed, pending }) => !failed && !pending).map(({ repo }) => repo);
  const hasChanges = scannableRepos.some(({ changedFiles }) => changedFiles.some((file) => !isFileBlocked(file)));
  const updateRepoDraft = (key: string, fields: RepoDraft) => {
    setRepoDrafts((previous) => new Map(previous).set(key, { ...previous.get(key), ...fields }));
  };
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
      const suggestedDrafts = new Map<string, RepoDraft>();
      for (const repo of scannableRepos) {
        const suggestion = suggestions.get(JSON.stringify([repo.repoKey, repo.targetKey]));
        const key = repoIdentity(repo);
        const previouslySelected = new Set(resolveFileSelection(repo, selection.get(key) ?? EMPTY_SELECTION));
        const allowed = new Set(repo.changedFiles.filter((file) => !isFileBlocked(file) && (
          repo.repoKind !== 'p4' || !numberedChangelist(file) || previouslySelected.has(file.path)
        )).map(({ path }) => path));
        const paths = new Set(suggestion?.selectedPaths.filter((path) => allowed.has(path)));
        next.set(key, captureFileSelection(repo, paths));
        const summary = suggestion?.suggestedSummary?.trim();
        const detail = suggestion?.suggestedDetail?.trim();
        if ((summary || detail) && repo.changedFiles.length > 0) suggestedDrafts.set(key, {
          ...(summary && { summary: summary.slice(0, REPO_SUMMARY_MAX_LENGTH) }),
          ...(detail && { detail: detail.slice(0, REPO_DETAIL_MAX_LENGTH) }),
        });
      }
      setSelection(next);
      if (suggestedDrafts.size > 0) {
        setRepoDrafts((previous) => {
          const next = new Map(previous);
          for (const [key, fields] of suggestedDrafts) next.set(key, { ...previous.get(key), ...fields });
          return next;
        });
      }
      setAnalysisFeedback(result.repos.filter(({ reason }) => Boolean(reason)));
    });
  };

  const included = rows.filter(({ paths }) => paths.length > 0);
  const selectedRepoCount = included.length;
  const selectedFileCount = included.reduce((total, { paths }) => total + paths.length, 0);
  const canSubmit = Boolean(bridge && sessionId && jira && reviewers.length > 0 && selectedRepoCount > 0 &&
    selectedFileCount > 0 && !hasAnyLoading && !rows.some(({ waitingForScan }) => waitingForScan));
  const submit = () => {
    if (!canSubmit || !bridge || !sessionId || !jira || tasks.hasAnyLoading()) return;
    void tasks.run('submit', ({ request }) => request((requestId) => bridge.submitBatch({
        requestId,
        originSessionId: sessionId,
        jiraKey: jira.key,
        jiraTitle: jira.summary,
        ...(deviceId && { deviceId }),
        autoMerge,
        reviewers: reviewers.map(reviewerEmail),
        items: included.map(({ repo, key, paths }) => {
          const reopen = selectedReopenChangelists(repo, new Set(paths));
          const draft = repoDrafts.get(key);
          const submitSummary = draft?.summary?.trim();
          const description = draft?.detail?.trim();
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
            ...(submitSummary && { submitSummary }),
            ...(description && { description }),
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
    : !hasChanges && !hasAnyLoading ? t('mekaReviewSubmit.aiNoChanges', '当前没有可分析的变更文件') : undefined;
  const discoveryIssues = SCOPES.flatMap((scope) => {
    const slot = REPO_SCOPES[scope];
    const state = task[slot];
    const failure = state.status === 'loading' ? state.previousFailure : state;
    const messages = isTaskFailure(failure) ? [formatMekaReviewError(t, slot, failure)] : [];
    for (const warning of discoveries[scope]?.warnings ?? []) {
      if (warning.trim() && !isDuplicateScanWarning(warning) && !rows.some(({ repo }) =>
        repo.scanError === warning || repo.scanWarnings?.includes(warning))) {
        messages.push(formatMekaReviewScanDetail(t, warning));
      }
    }
    return messages.length ? [{ scope, messages: [...new Set(messages)] }] : [];
  });
  const missingReviewer = reviewers.length === 0 && !hasAnyLoading;
  // Keep an expanded empty row in place when its refresh starts.
  const activeRows = rows.filter(({ confirmedEmpty }) => !confirmedEmpty);
  const emptyRows = rows.filter(({ confirmedEmpty }) => confirmedEmpty);
  const refreshLabel = t('mekaReviewSubmit.refreshRepoFiles', '刷新该仓库修改文件');
  const summaryLabel = t('mekaReviewSubmit.repoSummaryLabel', '提交概览');
  const summaryPlaceholder = t('mekaReviewSubmit.repoSummaryPlaceholder', '等待 AI 自动生成，或输入一句话总结');
  const detailLabel = t('mekaReviewSubmit.repoDetailLabel', '详细说明');
  const detailFilled = t('mekaReviewSubmit.repoDetailFilled', '已填');
  const detailPlaceholder = t('mekaReviewSubmit.repoDetailPlaceholder', '等待 AI 自动生成，或补充改动详情');

  const renderRepoRow = ({ key, index, repo, paths, error, failed, confirmedEmpty, pending, conflicts, changelists, localP4 }: typeof rows[number]) => (
    <li key={key} className="overflow-hidden rounded-xl border border-[var(--border-default)]/70 bg-[var(--surface)]/50">
      <div className="grid items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 self-center">
          <Badge>{repoKindLabel(t, repo.repoKind)}</Badge>
          <Tip text={repo.canonicalDir ?? repo.depotRoot ?? repo.repoKey} mono>
            <span className="truncate text-13 font-medium text-[var(--text-primary)]">{repo.displayName}</span>
          </Tip>
          {(repo.changedFiles.length > 0 || (confirmedEmpty && !pending)) && <span className="text-12 tabular-nums text-[var(--text-secondary)]">
            {repo.changedFiles.length
              ? t('mekaReviewSubmit.fileCountSelected', '已选 {{selected}} / 共 {{total}} 个文件', { selected: paths.length, total: repo.changedFiles.length })
              : t('mekaReviewSubmit.fileCountZero', '0 个修改')}
          </span>}
          {!localP4 && repo.sourceKind === 'account_remote_workspace' && (
            <Badge tone="outline">{t('mekaReviewSubmit.sourceRemoteWorkspace', '远程工作区')}</Badge>
          )}
          {!localP4 && repo.sourceKind === 'account_remote_project' && (
            <Badge tone="outline">{t('mekaReviewSubmit.sourceRemoteProject', '远程项目')}</Badge>
          )}
          {repo.branch && <span title={repo.targetBranch ?? repo.branch} className="max-w-full truncate font-mono text-11 text-[var(--text-secondary)]">{repo.branch}</span>}
          {repo.detachedHead && <Badge tone="outline" title={repo.headSha ?? undefined}>{t('mekaReviewSubmit.detachedHead', '分离 HEAD')}</Badge>}
          {repo.truncated && <Badge tone="outline" className="text-[var(--warning-fg)]">{t('mekaReviewSubmit.truncatedScan', '扫描结果已截断')}</Badge>}
          {repo.existingActiveRun && <Badge tone="outline" title={t('mekaReviewSubmit.existingRunHint', '此仓库已有进行中的提审，本次提交会附着到已有记录')}>
            {t('mekaReviewSubmit.activeRunBadge', '进行中')}
          </Badge>}
          {changelists > 0 && <Badge tone="outline" className="tabular-nums">{t('mekaReviewSubmit.numberedClCount', '已编号 CL · {{count}}', { count: changelists })}</Badge>}
          {conflicts > 0 && <Badge tone="outline" className="tabular-nums text-[var(--text-danger)]">{t('mekaReviewSubmit.conflictCount', '冲突 · {{count}}', { count: conflicts })}</Badge>}
          {failed && <span className="basis-full break-words text-12 text-[var(--text-danger)]" role="alert">
            {t('mekaReviewSubmit.scanFailed', '扫描失败')}{error && !isDuplicateScanWarning(error) && <> · {formatMekaReviewScanDetail(t, error)}</>}
          </span>}
          {repo.scanWarnings?.filter((warning) => warning !== error && !isDuplicateScanWarning(warning)).map((warning, warningIndex) => (
            <span key={warningIndex} className="basis-full break-words text-12 text-[var(--warning-fg)]">{formatMekaReviewScanDetail(t, warning)}</span>
          ))}
        </div>
        <div className="flex shrink-0 items-center justify-end gap-1">
          <Button variant="secondary" size="sm" compact disabled={failed || pending || refreshingRepos || (!localP4 && !repo.changedFiles.length) || analyzing || submitting}
            onClick={(event) => openPicker({ type: 'files', repoKey: key }, event.currentTarget)}>
            {t('mekaReviewSubmit.selectFiles', '选择文件')}
          </Button>
          <Tip text={refreshLabel}>
            <Button variant="secondary" tone="quiet" size="sm" compact className="w-7" aria-label={refreshLabel} aria-busy={pending}
              disabled={pending || refreshingRepos || analyzing || submitting} onClick={() => void scanRepo(repo)}>
              <span className={pending ? 'inline-flex motion-safe:animate-spin' : 'inline-flex'}>
                <RefreshCw size={14} aria-hidden="true" />
              </span>
            </Button>
          </Tip>
        </div>
      </div>
      {!failed && repo.changedFiles.length > 0 && (
        <div className="border-t border-[var(--border-default)]/50 bg-[var(--surface-elevated)]/40 px-3.5 py-2 focus-within:bg-[var(--surface-elevated)]/80">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label htmlFor={`${repoFieldId}-summary-${index}`} className="shrink-0 text-12 text-[var(--text-secondary)]">{summaryLabel}</label>
            <input id={`${repoFieldId}-summary-${index}`} type="text"
              className="min-w-0 flex-[1_1_6rem] border-0 bg-transparent text-13 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus:outline-none disabled:text-[var(--text-disabled)]"
              value={repoDrafts.get(key)?.summary ?? ''} onChange={(event) => updateRepoDraft(key, { summary: event.currentTarget.value })}
              maxLength={REPO_SUMMARY_MAX_LENGTH} placeholder={summaryPlaceholder} disabled={analyzing || submitting} />
            <Button tone="quiet" size="sm" compact className="ml-auto" aria-expanded={expandedDetails.has(key)} aria-controls={`${repoFieldId}-detail-${index}`}
              disabled={analyzing || submitting} onClick={() => setExpandedDetails((previous) => {
                const next = new Set(previous);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              })}>
              {detailLabel}{repoDrafts.get(key)?.detail?.trim() && <> · {detailFilled}</>}
            </Button>
          </div>
          <div id={`${repoFieldId}-detail-${index}`} className="mt-2 border-t border-[var(--border-default)]/50 pt-2" hidden={!expandedDetails.has(key)}>
            {expandedDetails.has(key) && (
              <textarea aria-label={detailLabel} rows={3} maxLength={REPO_DETAIL_MAX_LENGTH}
                className="block w-full resize-y border-0 bg-transparent text-13 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus:outline-none disabled:text-[var(--text-disabled)]"
                value={repoDrafts.get(key)?.detail ?? ''} onChange={(event) => updateRepoDraft(key, { detail: event.currentTarget.value })}
                placeholder={detailPlaceholder} disabled={analyzing || submitting} />
            )}
          </div>
        </div>
      )}
    </li>
  );

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && tasks.getSnapshot().submit.status !== 'loading') onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal" />
        <Dialog.Content
          className="modal-panel fixed inset-0 z-modal m-auto flex h-fit max-h-[min(82vh,760px)] w-[min(780px,calc(100vw-32px))] flex-col overflow-hidden focus:outline-none sm:w-[min(780px,calc(100vw-48px))]"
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
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-default)] px-4 py-4 sm:px-5">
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
          <div className="min-h-0 divide-y divide-[var(--border-default)] overflow-y-auto px-4 sm:px-5" aria-busy={submitting}>
            <div className={FORM_ROW}>
              <div className={FIELD_LABEL}>
                {t('mekaReviewSubmit.fieldJira', 'Jira 单')}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-13 text-[var(--text-primary)] max-sm:col-span-2 max-sm:row-start-2 max-sm:empty:hidden">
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
              <h3 className={FIELD_LABEL + ' py-1.5 max-sm:col-span-2'}>{t('mekaReviewSubmit.fieldRepos', '仓库')}</h3>
              <div className="col-span-2 min-w-0">
                {repos.length === 0 && (loadingRepos && !refreshingRepos ? (
                  <p role="status" className="flex items-center gap-2 py-1.5 text-13 text-[var(--text-secondary)]">
                    <Spinner size={12} />{t('mekaReviewSubmit.loadingRepos', '正在扫描关联仓库…')}
                  </p>
                ) : discoveryIssues.length === 0 && (
                  <p className="py-1.5 text-13 text-[var(--text-secondary)]">{t('mekaReviewSubmit.noRepos', '暂无关联仓库')}</p>
                ))}
                {rows.length > 0 && (
                  <ul className="space-y-2">
                    {activeRows.map(renderRepoRow)}
                    {emptyRows.length > 0 && (
                      <li key="empty-repos" className="py-1.5">
                        <Button variant="secondary" tone="quiet" size="sm" compact aria-expanded={showEmptyRepos}
                          onClick={() => setShowEmptyRepos((open) => !open)}>
                          <ChevronRight size={14} aria-hidden="true" className={showEmptyRepos ? 'rotate-90' : undefined} />
                          {t('mekaReviewSubmit.unchangedRepos', '无修改的仓库（{{count}}）', { count: emptyRows.length })}
                        </Button>
                      </li>
                    )}
                    {showEmptyRepos && emptyRows.map(renderRepoRow)}
                  </ul>
                )}
                {discoveryIssues.map(({ scope, messages }) => (
                  <div key={scope} className="flex items-center justify-between gap-2 py-1.5">
                    <div role="alert" className="min-w-0 break-words text-12 text-[var(--text-danger)]">
                      {messages.map((message) => <p key={message}>{message}</p>)}
                    </div>
                    <Button variant="secondary" size="sm" compact loading={task[REPO_SCOPES[scope]].status === 'loading'}
                      disabled={refreshingRepos || analyzing || submitting} onClick={() => void loadRepos(scope)}>
                      {t('mekaReviewSubmit.retryScan', '重试')}
                    </Button>
                  </div>
                ))}
                <div className="flex min-h-8 flex-wrap items-center justify-end gap-2 pt-1.5">
                  <Button variant="secondary" size="sm" compact loading={refreshingRepos} disabled={!bridge || !sessionId || hasAnyLoading} onClick={() => void refreshRepos()}>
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
                {t('mekaReviewSubmit.fieldReviewers', '评审人')}
              </div>
              <div className="flex min-w-0 flex-wrap gap-1.5 max-sm:col-span-2 max-sm:row-start-2 max-sm:empty:hidden">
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
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] px-4 py-3 sm:px-5">
            <div className="min-w-0 flex-[1_1_8rem] break-words text-12 tabular-nums text-[var(--text-secondary)]">
              {t('mekaReviewSubmit.footerSummary', '将提交 {{repoCount}} 个仓库 · 共 {{fileCount}} 个文件', {
                repoCount: selectedRepoCount, fileCount: selectedFileCount,
              })}
              <p id={reviewerHintId} className="mt-1 min-h-4" role={hasAnyLoading ? 'status' : undefined}>
                {hasAnyLoading ? t('mekaReviewSubmit.waitForTasks', '等待后台任务完成…')
                  : missingReviewer ? t('mekaReviewSubmit.needReviewer', '请选择至少 1 位评审人') : null}
              </p>
              {isTaskFailure(task.submit) && <p role="alert" className="mt-1 break-words text-[var(--text-danger)]">{formatMekaReviewError(t, 'submit', task.submit)}</p>}
            </div>
            <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
              <Dialog.Close asChild>
                <Button variant="secondary" compact disabled={submitting} onClick={(event) => {
                  if (!analyzing) return;
                  event.preventDefault();
                  clearAnalysis();
                }}>
                  <span className="inline-grid text-center">
                    <span className={cn('col-start-1 row-start-1', analyzing && 'invisible')} aria-hidden={analyzing}>
                      {t('mekaReviewSubmit.cancel', '取消')}
                    </span>
                    <span className={cn('col-start-1 row-start-1', !analyzing && 'invisible')} aria-hidden={!analyzing}>
                      {t('mekaReviewSubmit.aiCancel', '取消分析')}
                    </span>
                  </span>
                </Button>
              </Dialog.Close>
              <Tip text={analysisDisabled}>
                <span className="inline-flex" tabIndex={analysisDisabled ? 0 : undefined}>
                  <Button variant="secondary" compact aria-busy={analyzing || undefined} disabled={Boolean(analysisDisabled) || hasAnyLoading}
                    aria-label={analyzing ? t('mekaReviewSubmit.aiAnalyzing', '正在分析关联文件…') : undefined} onClick={analyze}>
                    <span aria-hidden="true" className="inline-flex size-3.5 shrink-0 items-center justify-center">
                      {analyzing ? <Spinner size={14} /> : <Sparkles size={14} />}
                    </span>
                    {t('mekaReviewSubmit.aiAnalyze', 'AI 自动分析关联文件')}
                    <AnalysisElapsedTime startedAt={task.aiAnalyze.status === 'loading' ? task.aiAnalyze.startedAt : undefined} />
                  </Button>
                </span>
              </Tip>
              <Button variant="cta" compact disabled={!canSubmit} aria-busy={submitting} aria-describedby={missingReviewer ? reviewerHintId : undefined} onClick={submit}>
                {submitting ? <><Spinner size={12} />{t('mekaReviewSubmit.submitting', '提审中…')}</>
                  : isTaskFailure(task.submit) ? t('mekaReviewSubmit.retrySubmit', '重试提审') : t('mekaReviewSubmit.submit', '发起提审')}
              </Button>
            </div>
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
            deviceId={deviceId}
            selectedPaths={filePicker.paths}
            onRepoUpdated={updateRepo}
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
