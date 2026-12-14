import * as Dialog from '@radix-ui/react-dialog';
import { parseSharedTaskPeer } from '@cindy/device-link';
import { Activity, ChevronDown, ChevronRight, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import { useCallback, useContext, useEffect, useEffectEvent, useId, useMemo, useRef, useState, useSyncExternalStore, type JSX } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tip } from '@/components/ui/tooltip';
import { useOptionalAuthUser } from '@/contexts/AuthContext';
import { getDataOwnerGeneration, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useRemoteProjectSessionById } from '@/features/device-link/remoteProjectsStore';
import { SessionCollabClientContext, type SessionCollabState } from '@/features/session-collab/sessionCollab';
import { useSessionCollabAccess, useSessionCollabViewerEmail } from '@/features/session-collab/SessionCollabHostProvider';
import { useCCSessionById } from '@/hooks/useCCSessions';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { extractIpcError } from '@/utils/ipcError';

import type {
  MekaReviewAvailabilityResult,
  MekaReviewCandidateRepo,
  MekaReviewCandidatesResponse,
  MekaReviewJiraIssue,
  MekaReviewListAddableReposResult,
  MekaReviewLocalCheckAssignee,
  MekaReviewOpenTarget,
  MekaReviewReviewerOption,
  MekaReviewScopeLockedRepo,
  MekaReviewSubmitBatchItem,
  MekaReviewSubmitBatchRequest,
  MekaReviewSubmitBatchResponse,
  MekaReviewSubmitBridge,
  MekaReviewUnshelveResult,
  MekaReviewUpdateTarget,
} from '../../../shared/meka-review-submit';
import { isMekaReviewRemoteHostId, maxSelectedFilesForTarget, MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH } from '../../../shared/meka-review-submit';
import { parseMcprRemoteHostId } from '../../../shared/meka-router';
import { parsePsbRemoteHostId } from '../../../shared/psb-remote-workspace';
import { MekaReviewAddRepoDialog } from './MekaReviewAddRepoDialog';
import { MekaReviewJiraPickerDialog } from './MekaReviewJiraPickerDialog';
import { MekaReviewRepoFilesDialog } from './MekaReviewRepoFilesDialog';
import { MekaPersonPickerDialog, MekaReviewReviewerPickerDialog, reviewerEmail } from './MekaReviewReviewerPickerDialog';
import { MekaReviewSubmitReceiptView, type MekaReviewSubmitReceipt } from './MekaReviewSubmitReceiptView';
import { isTaskFailure, REPO_SCAN_DELAYS_MS, useMekaReviewAsyncTasks, useMekaReviewTaskStates, type TaskSlot } from './asyncTasks';
import { formatMekaReviewApprovalFailure, formatMekaReviewError, formatMekaReviewScanDetail,
  MekaReviewAnalysisError, MekaReviewRemoteRootMissingError } from './errorFormatting';
import { readP4RevertPreference, writeP4RevertPreference } from './p4RevertPreference';
import { readReviewSubmitSessionDraft, saveReviewSubmitSessionDraft, type ReviewSubmitSessionDraft } from './reviewSubmitSessionDraft';
import { captureFileSelection, hasIncompleteP4RegistrationSelection, isFileBlocked, isPendingP4Registration, isShelvedChangelistBlocked, numberedChangelist, resolveFileSelection, retainFileSelection, selectedReopenChangelists, shelvedChangelists } from './selectionPolicy';
import { repoKindLabel, REVIEWERS_MAX } from './types';

export interface MekaReviewSubmitDialogProps {
  open: boolean;
  sessionId: string | null;
  deviceId?: string | null;
  updateTarget?: MekaReviewUpdateTarget;
  onClose: () => void;
  onSubmitted?: (result: MekaReviewSubmitBatchResponse) => void;
  onOpenDiagnostics?: () => void;
}

type ApprovalAction = { type: 'list' | 'submit' | 'retry-registration' } | { type: 'add'; projectId: string } | { type: 'unshelve'; repo: MekaReviewCandidateRepo };
type Picker = { type: 'jira' | 'reviewers' | 'localCheckAssignee' | 'addRepo' } | { type: 'files'; repoKey: string };
type FileSelection = Map<string, ReadonlyMap<string, string | null>>;
type RepoDraft = { summary?: string; detail?: string };
type FileSelectionState = { selection: FileSelection; manualFilesRepos: Set<string> };
type RepoDraftState = { repoDrafts: Map<string, RepoDraft>; manualTextRepos: Set<string> };
type AnalysisFeedback = {
  selectedFiles: number;
  selectedRepos: number;
  skippedNumberedCount: number;
  skippedBlockedCount: number;
  skippedP4BlockedCount: number;
  skippedShelvedCount: number;
  skippedSubmittedCount: number;
  draftUpdatedCount: number;
  protectedRepoCount: number;
};
const FIELD_LABEL = 'whitespace-nowrap text-13 font-medium text-[var(--text-primary)]';
const FIELD_ROW = '-mx-2 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md px-2 py-1';
const MISSING_FIELD = 'bg-[color-mix(in_srgb,var(--text-danger)_5%,transparent)] ring-1 ring-inset ring-[color:color-mix(in_srgb,var(--text-danger)_25%,transparent)]';
const FIELD_HINT = 'text-12 text-[var(--text-danger)]';
const WARNING_TEXT = 'text-[var(--warning-fg)]';
const REPO_SCOPES = { local: 'reposLocal', remote: 'reposRemote' } as const;
type RepoScope = keyof typeof REPO_SCOPES;
const SCOPES: RepoScope[] = ['local', 'remote'];
const LOCAL_SCOPE: RepoScope[] = ['local'];
const REMOTE_SCOPE: RepoScope[] = ['remote'];
const APPROVAL_SLOTS = ['approveListAddableRepos', 'approveAddRepo', 'approveSubmit', 'approveUnshelve'] as const;
const EMPTY_SELECTION = new Map<string, string | null>();
const REPO_SUMMARY_MAX_LENGTH = 120;
const REPO_DETAIL_MAX_LENGTH = 4_000;

function formatSkippedSubmitted(t: TFunction, count: number): string {
  return count > 0 ? t('mekaReviewSubmit.aiResultSkippedSubmitted', '已自动跳过 {{count}} 个已提审文件。', { count }) : '';
}

function formatAnalysisFeedback(t: TFunction, feedback: AnalysisFeedback): string {
  const { selectedFiles: files, selectedRepos: repos, skippedNumberedCount, skippedBlockedCount,
    skippedP4BlockedCount, skippedShelvedCount, skippedSubmittedCount, draftUpdatedCount: drafts, protectedRepoCount } = feedback;
  const skipped = skippedNumberedCount + skippedBlockedCount + skippedP4BlockedCount + skippedShelvedCount + skippedSubmittedCount;
  const result = files > 0
    ? t('mekaReviewSubmit.aiResultSelected', 'AI 分析完成：已勾选 {{files}} 个文件（{{repos}} 个仓库）。', { files, repos })
    : skipped > 0 || protectedRepoCount > 0 || drafts > 0
      ? t('mekaReviewSubmit.aiResultNoSelection', 'AI 分析完成：未自动勾选文件。')
      : t('mekaReviewSubmit.aiResultNoMatch', 'AI 分析完成：未发现与当前 Jira 单匹配的改动文件，请手动选择。');
  return [
    result,
    protectedRepoCount > 0 && t('mekaReviewSubmit.aiResultProtected', '已保留 {{repos}} 个仓库的人工勾选或文案。', { repos: protectedRepoCount }),
    drafts > 0 && t('mekaReviewSubmit.aiResultDrafts', '已生成 {{drafts}} 个仓库的提交文案。', { drafts }),
    skippedNumberedCount > 0 && t('mekaReviewSubmit.aiResultNumbered', '{{skipped}} 个推荐文件位于编号 CL，请在「选择文件」中手动勾选。', { skipped: skippedNumberedCount }),
    skippedBlockedCount > 0 && t('mekaReviewSubmit.aiResultBlocked', '{{skipped}} 个推荐文件处于锁定或冲突状态，无法自动勾选。', { skipped: skippedBlockedCount }),
    skippedP4BlockedCount > 0 && t('mekaReviewSubmit.aiResultP4Blocked', '{{skipped}} 个推荐的 P4 文件已被他人锁定或存在待解决冲突。', { skipped: skippedP4BlockedCount }),
    skippedShelvedCount > 0 && t('mekaReviewSubmit.aiResultShelved', '{{skipped}} 个推荐文件位于已有搁置文件的 CL，无法勾选。', { skipped: skippedShelvedCount }),
    formatSkippedSubmitted(t, skippedSubmittedCount),
  ].filter(Boolean).join(' ');
}

function repoIdentity(repo: Pick<MekaReviewCandidateRepo, 'targetType' | 'repoKey' | 'targetKey'>): string {
  return JSON.stringify([repo.targetType, repo.repoKey, repo.targetKey]);
}

function scopedRepositories(candidates: MekaReviewCandidateRepo[], target: MekaReviewUpdateTarget | undefined): MekaReviewCandidateRepo[] {
  if (!target) return candidates;
  const eligible = candidates.filter(repo => repo.targetType === target.targetType);
  const exact = target.targetKey && eligible.find(repo => repo.targetKey === target.targetKey);
  if (exact) return [exact];
  const fallback = eligible.filter(repo => repo.repoKey === target.repoKey);
  return fallback.length === 1 ? fallback : [];
}

function scopedReviewerSelection(reviewers: MekaReviewUpdateTarget['reviewers']): MekaReviewReviewerOption[] | undefined {
  if (!reviewers) return undefined;
  const selected = new Map<string, MekaReviewReviewerOption>();
  for (const { email, name } of reviewers) {
    const normalized = email.trim().toLowerCase();
    if (normalized && !selected.has(normalized)) selected.set(normalized, { id: normalized, email: normalized, name: name || normalized });
  }
  return [...selected.values()].slice(0, REVIEWERS_MAX);
}

function unshelveFailureMessage(t: TFunction, error: Extract<MekaReviewUnshelveResult, { ok: false }>): string {
  switch (error.errorCode) {
    case 'MEKA_REVIEW_P4_UNSHELVE_CONFLICT':
      return t('mekaReviewSubmit.unshelveConflict', '有文件与本机改动冲突。请先处理冲突再重试。');
    case 'MEKA_REVIEW_P4_SHELF_NOT_FOUND':
      return t('mekaReviewSubmit.unshelveMissingShelf', '原 CL 中没有可恢复的搁置改动。');
    case 'MEKA_REVIEW_P4_CL_NOT_OWNED':
      return t('mekaReviewSubmit.unshelveWrongWorkspace', '原 CL 不属于当前 P4 用户或工作区。');
  }
}

function selectedReview(repo: MekaReviewCandidateRepo, choices: ReadonlyMap<string, string | null>): MekaReviewOpenTarget | undefined {
  const runId = choices.get(repoIdentity(repo));
  return runId === null ? undefined : repo.openReviews?.find((review) => review.runId === runId) ?? repo.openReviews?.[0];
}

function reviewNumber(review: MekaReviewOpenTarget): string | undefined {
  if (review.targetType === 'local_p4') {
    if (review.reviewId) return 'Swarm #' + review.reviewId;
    if (review.changelist) return 'CL #' + review.changelist;
  }
  return review.mergeRequestIid ? '!' + review.mergeRequestIid : undefined;
}

function ReviewTargetMenu({ reviews, target, disabled, onSelect }: {
  reviews: MekaReviewOpenTarget[];
  target?: MekaReviewOpenTarget;
  disabled: boolean;
  onSelect: (runId: string | null) => void;
}) {
  const { t } = useTranslation();
  const number = target && reviewNumber(target);
  const updateLabel = t('mekaReviewSubmit.reviewTargetUpdate', '更新评审');
  const label = number ? t('mekaReviewSubmit.reviewTargetUpdateNumber', '更新 {{target}}', { target: number })
    : target ? updateLabel : t('mekaReviewSubmit.reviewTargetCreate', '新建评审');
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="secondary" tone="quiet" size="sm" compact className="w-32 justify-between" disabled={disabled} title={label}>
        <span className="min-w-0 truncate">{label}</span><ChevronDown size={12} aria-hidden="true" className="shrink-0" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuRadioGroup value={target?.runId ?? ''} onValueChange={(value) => onSelect(value || null)}>
        {reviews.map((review) => (
          <DropdownMenuRadioItem key={review.runId} value={review.runId} className="max-w-72 gap-3">
            <span className="min-w-0 truncate">{reviewNumber(review) ?? review.sourceBranch ?? updateLabel}</span>
            <span className="ml-auto shrink-0 text-12 tabular-nums text-[var(--text-secondary)]">
              {t('mekaReviewSubmit.reviewTargetRevision', 'rev. {{revision}}', { revision: review.revision })}
            </span>
          </DropdownMenuRadioItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuRadioItem value="">{t('mekaReviewSubmit.reviewTargetCreateIndependent', '新建独立评审')}</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function retainRepoSelections(previous: FileSelectionState, candidates: readonly MekaReviewCandidateRepo[],
  shelfFor: (repo: MekaReviewCandidateRepo) => string | undefined, target?: MekaReviewUpdateTarget): FileSelectionState {
  const selection = new Map(previous.selection);
  const manualFilesRepos = new Set(previous.manualFilesRepos);
  let changed = false;
  for (const candidate of candidates) {
    if (candidate.scanError || (candidate.vcsState && candidate.vcsState !== 'ready')) continue;
    const key = repoIdentity(candidate);
    const current = selection.get(key);
    const allowedShelfCl = shelfFor(candidate);
    if (target && !current && candidate.changedFiles.length > 0) {
      const prior = captureFileSelection(candidate, new Set(target.authorizedPaths), allowedShelfCl);
      selection.set(key, prior.size ? prior : captureFileSelection(candidate, new Set(candidate.changedFiles.map(file => file.path)), allowedShelfCl));
      changed = true;
      continue;
    }
    if (!current?.size) continue;
    const retained = retainFileSelection(candidate, current, allowedShelfCl);
    if (current === retained) continue;
    changed = true;
    selection.set(key, retained);
    if (!retained.size && !target) manualFilesRepos.delete(key);
  }
  return changed ? { selection, manualFilesRepos } : previous;
}

function repoDisplayName(repo: MekaReviewCandidateRepo, candidates: MekaReviewCandidateRepo[]): string {
  if (repo.repoKind !== 'git_submodule') return repo.displayName;
  const roots = candidates.filter((candidate) => candidate.repoKind === 'git_root' && candidate.targetType === repo.targetType);
  const childDir = repo.canonicalDir?.replaceAll('\\', '/');
  const parent = roots.find((candidate) => repo.remoteProjectId && candidate.remoteProjectId === repo.remoteProjectId) ??
    roots.find((candidate) => repo.workspaceId && candidate.workspaceId === repo.workspaceId) ??
    roots.filter((candidate) => candidate.canonicalDir &&
      childDir?.startsWith(candidate.canonicalDir.replaceAll('\\', '/').replace(/\/+$/, '') + '/'))
      .sort((left, right) => (right.canonicalDir?.length ?? 0) - (left.canonicalDir?.length ?? 0))[0];
  const rootName = parent?.displayName.trim();
  if (!rootName || repo.displayName === rootName || repo.displayName.startsWith(rootName + ':')) return repo.displayName;
  return rootName + ': ' + repo.displayName;
}

function isManualProjectRepo(repo: MekaReviewCandidateRepo, projectId: string): boolean {
  return repo.sourceKind === 'account_remote_project' && repo.remoteProjectId === projectId;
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
  const { accessMode, members } = snapshot;
  return useMemo(() => {
    const emails = new Set<string>();
    if (accessMode && accessMode !== 'off' && (email || selfId)) {
      for (const member of members) {
        const address = member.email?.trim().toLowerCase();
        if (address && member.id !== selfId && address !== email) emails.add(address);
      }
    }
    return emails;
  }, [accessMode, members, email, selfId]);
}

export function MekaReviewSubmitDialog(props: MekaReviewSubmitDialogProps): JSX.Element | null {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const user = useOptionalAuthUser();
  if (!props.open) return null;
  const ownerId = owner.dataOwnerId ?? user?.id ?? (user?.email?.trim().toLowerCase() || 'default');
  const scope = JSON.stringify([ownerId, props.sessionId, props.deviceId ?? 'local']);
  return <OpenMekaReviewSubmitDialog key={JSON.stringify([scope, props.updateTarget?.runId ?? null, props.updateTarget?.expectedRevision ?? null])}
    {...props} draftScope={props.sessionId && !props.updateTarget ? scope : undefined} />;
}

function OpenMekaReviewSubmitDialog({ sessionId, deviceId, updateTarget, onClose, onSubmitted, onOpenDiagnostics, draftScope }:
  MekaReviewSubmitDialogProps & { draftScope?: string }): JSX.Element {
  const { t } = useTranslation();
  const updateScope = updateTarget ? updateTarget.targetType === 'local_p4' ? 'local' : 'remote' : undefined;
  const repoScopes = updateScope === 'local' ? LOCAL_SCOPE : updateScope === 'remote' ? REMOTE_SCOPE : SCOPES;
  const allowedShelfCl = updateScope === 'local' && updateTarget?.clNumber ? String(updateTarget.clNumber) : undefined;
  const failureSummary = updateTarget?.failureSummary?.trim();
  const updateRef = allowedShelfCl ? 'CL #' + allowedShelfCl : updateTarget?.reviewRef;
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
  const unshelveReview = api?.unshelveReview;
  const cancelRequest = useCallback((requestId: string) => bridge?.cancel({ requestId }) ?? Promise.resolve(), [bridge]);
  const tasks = useMekaReviewAsyncTasks(cancelRequest);
  const assigneeTasks = useMekaReviewAsyncTasks(cancelRequest);
  const task = useMekaReviewTaskStates(tasks);
  const sharedHost = parseSharedTaskPeer(deviceId)?.role === 'host';
  const session = useCCSessionById(deviceId ? undefined : sessionId ?? undefined);
  const collabAccess = useSessionCollabAccess(sharedHost ? sessionId ?? undefined : undefined);
  const sharedSession = useRemoteProjectSessionById(sharedHost ? sessionId ?? undefined : undefined);
  const collabClosed = sharedHost && collabAccess.available && collabAccess.accessMode === 'off';
  const ownerOffline = sharedHost && sharedSession?.deviceLinkDeviceId === deviceId &&
    sharedSession?.deviceLinkConnectionStatus === 'disconnected';
  const [availability, setAvailability] = useState<MekaReviewAvailabilityResult & { requestFailed?: boolean }>();
  const [availabilityAttempt, setAvailabilityAttempt] = useState(0);
  useEffect(() => {
    if (!sharedHost || !bridge || !sessionId) return;
    let active = true;
    setAvailability(undefined);
    void bridge.availability({ sessionId, deviceId }).then((result) => {
      if (active) setAvailability(result);
    }, (error: unknown) => {
      if (active) setAvailability({ available: false, requestFailed: true, reason: extractIpcError(error)?.code });
    });
    return () => { active = false; };
  }, [availabilityAttempt, bridge, collabClosed, deviceId, ownerOffline, sessionId, sharedHost]);
  const permissionsReady = !sharedHost || (!collabClosed && !ownerOffline && availability?.available === true);
  const offlineReply = availability?.available === false && (
    availability.reason === 'DEVICE_LINK_DEVICE_OFFLINE' || availability.reason === 'DEVICE_LINK_NOT_CONNECTED' ||
    availability.reason === 'DEVICE_LINK_UNAVAILABLE' || availability.reason === 'DEVICE_LINK_DEVICE_UNRESPONSIVE');
  const sharedAvailabilityIssue = collabClosed
    ? t('mekaReviewSubmit.sharedCollaborationClosed', '房主已关闭协同权限。')
    : ownerOffline || offlineReply
      ? t('mekaReviewSubmit.sharedOwnerOffline', '房主设备当前离线。')
      : availability?.available === false
        ? availability.requestFailed ? t('mekaReviewSubmit.sharedAvailabilityFailed')
          : t('mekaReviewSubmit.sharedReviewUnsupported', '当前任务暂不支持共享提审。')
        : undefined;
  const addNeedsApproval = sharedHost && availability?.addRepoRequiresApproval === true;
  const submitNeedsApproval = sharedHost && (availability?.submitRequiresApproval ?? availability?.collabAccessMode === 'exclusive');
  const submitSlot = submitNeedsApproval ? 'approveSubmit' : 'submit';
  const addableTask = task.listAddableRepos;
  const approvalWaiting = APPROVAL_SLOTS.find((slot) => task[slot].status === 'loading');
  const [approvalAction, setApprovalAction] = useState<ApprovalAction>();
  const approvalTrigger = useRef<HTMLButtonElement | null>(null);
  const cancelApprovalButton = useRef<HTMLButtonElement>(null);
  const [addable, setAddable] = useState<MekaReviewListAddableReposResult>();
  const canAddRepos = !updateTarget && permissionsReady &&
    (addNeedsApproval ? Boolean(bridge?.listAddableRepos && bridge.addRepo) : addable?.supported);
  const [extraRemoteProjectIds, setExtraRemoteProjectIds] = useState<string[]>([]);
  const manualRepoKeys = useRef(new Map<string, Set<string>>());
  const [refreshingRepos, setRefreshingRepos] = useState(false);
  const hasAnyLoading = refreshingRepos || tasks.hasAnyLoading();
  const loadingRepos = task.reposLocal.status === 'loading' || task.reposRemote.status === 'loading';
  const analyzing = task.aiAnalyze.status === 'loading';
  const submitting = task.submit.status === 'loading' || task.approveSubmit.status === 'loading';
  const unshelveSlot = sharedHost ? 'approveUnshelve' : 'unshelve';
  const restoringShelf = task[unshelveSlot].status === 'loading';
  const [restoredShelf, setRestoredShelf] = useState(false);
  const [unshelveProblem, setUnshelveProblem] = useState<{ message: string; paths: string[] }>();
  const [receipt, setReceipt] = useState<MekaReviewSubmitReceipt & { request: MekaReviewSubmitBatchRequest }>();
  const collabEmails = useCollabReviewerEmails(sessionId);
  const [sessionDraft, setSessionDraft] = useState<ReviewSubmitSessionDraft>(() => updateTarget ? {
    jira: { key: updateTarget.jiraKey, summary: updateTarget.jiraTitle ?? '', status: '' },
    analysisHint: (failureSummary ? t('mekaReviewSubmit.updateAnalysisHint', '修复本次初检指出的问题：{{summary}}', { summary: failureSummary }) : '')
      .slice(0, MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH),
    reviewers: scopedReviewerSelection(updateTarget.reviewers),
  } : (draftScope ? readReviewSubmitSessionDraft(draftScope) : undefined) ?? { analysisHint: '' });
  const { jira, analysisHint, reviewers: reviewerSelection } = sessionDraft;
  const lockedJiraKey = updateTarget?.jiraKey;
  useEffect(() => {
    if (!bridge || !lockedJiraKey) return;
    const requestId = crypto.randomUUID();
    let pending = true;
    void bridge.searchJira({ query: lockedJiraKey, requestId }).then(({ items }) => {
      if (!pending) return;
      pending = false;
      const issue = items.find(({ key }) => key === lockedJiraKey);
      if (issue) setSessionDraft(previous => ({ ...previous, jira: issue }));
    }, () => { pending = false; });
    return () => {
      if (!pending) return;
      pending = false;
      void cancelRequest(requestId).catch(() => undefined);
    };
  }, [bridge, cancelRequest, lockedJiraKey]);
  const jiraScope = useRef({ key: jira?.key });
  const [reviewChoices, setReviewChoices] = useState(() => new Map<string, string | null>());
  const setReviewerSelection = (reviewers: MekaReviewReviewerOption[]) => {
    setSessionDraft((previous) => ({ ...previous, reviewers }));
  };
  const [{ repoDrafts, manualTextRepos }, setRepoDraftState] = useState<RepoDraftState>(() => ({
    repoDrafts: new Map(), manualTextRepos: new Set(),
  }));
  const [expandedDetails, setExpandedDetails] = useState(() => new Set<string>());
  const [reviewerOptions, setReviewerOptions] = useState<MekaReviewReviewerOption[]>();
  const [assigneeOptions, setAssigneeOptions] = useState<MekaReviewReviewerOption[]>();
  const [assigneeSelection, setAssigneeSelection] = useState<MekaReviewLocalCheckAssignee | null | undefined>(() => updateTarget?.localCheckAssignee);
  const user = useOptionalAuthUser();
  const selfEmail = user?.email?.trim().toLowerCase();
  const accountName = user?.name?.trim();
  const directoryName = (assigneeOptions ?? []).concat(reviewerOptions ?? [], reviewerSelection ?? [])
    .find(person => reviewerEmail(person) === selfEmail)?.name?.trim();
  const selfName = !accountName || accountName.toLowerCase() === selfEmail?.split('@')[0] || accountName.toLowerCase() === selfEmail
    ? directoryName || accountName : accountName;
  const selfAssignee = selfEmail ? { email: selfEmail, ...(selfName && { name: selfName }) } : undefined;
  const [autoMerge, setAutoMerge] = useState(false);
  const isLocalSession = !deviceId;
  const [revertP4AfterShelve, setRevertP4AfterShelve] = useState(() => isLocalSession && readP4RevertPreference());
  const [discoveries, setDiscoveries] = useState<Partial<Record<RepoScope, MekaReviewCandidatesResponse>>>({});
  const [showEmptyRepos, setShowEmptyRepos] = useState(false);
  const [showSubmittedRepos, setShowSubmittedRepos] = useState(false);
  const repos = useMemo(() => SCOPES.flatMap((scope) => discoveries[scope]?.candidates ?? []), [discoveries]);
  const remoteHostId = session?.remoteHostId;
  const remoteProject = !deviceId && isMekaReviewRemoteHostId(remoteHostId) && (
    parseMcprRemoteHostId(remoteHostId) !== null ||
    (parsePsbRemoteHostId(remoteHostId) !== null && (
      session?.workingDir?.startsWith('/psb-project/') ||
      discoveries.remote?.candidates.some(repo => repo.targetType === 'psb_remote_git' && repo.remoteProjectId)
    ))
  );
  const projectKey = discoveries.local?.projectKey?.trim() || discoveries.remote?.projectKey?.trim() || undefined;
  const [{ selection, manualFilesRepos }, setFileSelection] = useState<FileSelectionState>(() => ({
    selection: new Map(), manualFilesRepos: new Set(),
  }));
  const [picker, setPicker] = useState<Picker>();
  const opener = useRef<HTMLElement | null>(null);
  const pickerTrigger = useRef<HTMLButtonElement | null>(null);
  const autoMergeHintId = useId();
  const jiraHintId = useId();
  const reviewerHintId = useId();
  const assigneeHeadingId = useId();
  const reposHeadingId = useId();
  const repoFieldId = useId();
  const autoMergeLabel = t('mekaReviewSubmit.autoMerge', '自动合并');
  const p4RevertLabel = isLocalSession
    ? t('mekaReviewSubmit.p4RevertOption', 'P4 提审后还原本地文件（仅保留搁置文件）')
    : t('mekaReviewSubmit.p4RevertRemoteOption', 'P4 提审后还原远程设备上的文件（仅保留搁置文件）');

  const toastTaskFailure = useCallback((slot: TaskSlot) => {
    const failure = tasks.getSnapshot()[slot];
    if (!isTaskFailure(failure)) return;
    const notification = formatMekaReviewApprovalFailure(t, slot, failure);
    if (notification?.warning) toast.warning(notification.message);
    else if (notification) toast.error(notification.message);
  }, [t, tasks]);

  const loadAddableRepos = useCallback((jiraKey?: string, extraProjectIds: string[] = [], ownerApprovalRequested = false) => {
    const list = bridge?.listAddableRepos;
    if (!list || !sessionId) return;
    const slot = ownerApprovalRequested ? 'approveListAddableRepos' : 'listAddableRepos';
    return tasks.run(slot, ({ request }) => request((requestId) => list({
      sessionId, requestId, jiraKey, ...(deviceId && { deviceId }),
      ...(extraProjectIds.length > 0 && { extraRemoteProjectIds: extraProjectIds }),
      ...(ownerApprovalRequested && { ownerApprovalRequested }),
    })), (result) => {
      setAddable(result);
      if (ownerApprovalRequested) setPicker({ type: 'addRepo' });
    });
  }, [bridge, deviceId, sessionId, tasks]);

  useEffect(() => {
    if (!updateTarget && permissionsReady && !addNeedsApproval) void loadAddableRepos();
  }, [addNeedsApproval, loadAddableRepos, permissionsReady, updateTarget]);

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

  const shouldLoadReviewers = Boolean(updateTarget?.reviewers?.length) || collabEmails.size > 0 || picker?.type === 'reviewers';
  useEffect(() => {
    if (shouldLoadReviewers && tasks.getSnapshot().reviewers.status === 'idle') loadReviewers();
  }, [loadReviewers, shouldLoadReviewers, tasks]);
  const loadAssignees = useCallback(() => {
    if (!api || !sessionId) return;
    void assigneeTasks.run('reviewers', ({ request }) => request(requestId => api.listReviewers({
      requestId, sessionId, ...(deviceId && { deviceId }), purpose: 'local_check_assignee',
    })), ({ items }) => {
      const byEmail = new Map<string, MekaReviewReviewerOption>();
      for (const person of items) {
        const email = reviewerEmail(person);
        if (email && !byEmail.has(email)) byEmail.set(email, person);
      }
      setAssigneeOptions([...byEmail.values()]);
    });
  }, [api, deviceId, sessionId, assigneeTasks]);
  useEffect(() => {
    if (picker?.type === 'localCheckAssignee' && assigneeTasks.getSnapshot().reviewers.status === 'idle') loadAssignees();
  }, [assigneeTasks, loadAssignees, picker?.type]);

  const defaultReviewers = useMemo(() => reviewerOptions
    ?.filter((person) => collabEmails.has(reviewerEmail(person))).slice(0, REVIEWERS_MAX) ?? [], [collabEmails, reviewerOptions]);
  const reviewers = updateTarget && reviewerSelection && reviewerOptions
    ? reviewerSelection.map(person => reviewerOptions.find(option => reviewerEmail(option) === reviewerEmail(person)) ?? person)
    : reviewerSelection ?? defaultReviewers;
  const rememberedReviewers = reviewerSelection ?? (defaultReviewers.length ? defaultReviewers : undefined);
  useEffect(() => {
    if (draftScope) saveReviewSubmitSessionDraft(draftScope, { jira, analysisHint, reviewers: rememberedReviewers });
  }, [draftScope, jira, analysisHint, rememberedReviewers]);

  const updateRepo = useCallback((candidate: MekaReviewCandidateRepo) => {
    const key = repoIdentity(candidate);
    const scope = candidate.targetType === 'local_p4' ? 'local' : 'remote';
    setDiscoveries((previous) => {
      const discovery = previous[scope];
      if (!discovery) return previous;
      return { ...previous, [scope]: { ...discovery,
        candidates: discovery.candidates.map((repo) => repoIdentity(repo) === key
          ? { ...candidate, openReviews: repo.openReviews, openReviewsUnavailable: repo.openReviewsUnavailable } : repo),
      } };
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

  const loadRepos = useCallback(async (scope: RepoScope, rescan = false, extraProjectIds: string[] = [],
    onDiscovered?: (candidates: MekaReviewCandidateRepo[]) => void) => {
    if (!bridge || !sessionId || !permissionsReady) return;
    const jiraKey = jiraScope.current.key;
    const scans: Promise<void>[] = [];
    await tasks.run(REPO_SCOPES[scope], ({ request }) => request((requestId) => bridge.listCandidates({
      sessionId, requestId, scope, ...(jiraKey && { jiraKey }), ...(scope === 'remote' && {
        refreshRemoteVcs: false,
        ...(extraProjectIds.length > 0 && { extraRemoteProjectIds: extraProjectIds }),
      }),
      ...(deviceId && { deviceId }),
    })), (response) => {
      const result = { ...response, candidates: scopedRepositories(response.candidates, updateTarget) };
      for (const repo of result.candidates) {
        if (repo.remoteProjectId && isManualProjectRepo(repo, repo.remoteProjectId)) manualRepoKeys.current.get(repo.remoteProjectId)?.add(repoIdentity(repo));
      }
      setDiscoveries((previous) => {
        const prior = new Map(previous[scope]?.candidates.map(repo => [repoIdentity(repo), repo.openReviews]));
        return { ...previous, [scope]: { ...result, candidates: result.candidates.map(repo => repo.openReviewsUnavailable
          ? { ...repo, openReviews: prior.get(repoIdentity(repo)) ?? repo.openReviews } : repo) } };
      });
      onDiscovered?.(result.candidates);
      if (rescan) {
        for (const repo of result.candidates) {
          if (!deviceId && repo.targetType === 'mcpr_remote_git' && repo.vcsState === 'ready' && !repo.scanError) continue;
          const scan = scanRepo(repo);
          if (scan) scans.push(scan);
        }
      }
    });
    await Promise.all(scans);
  }, [bridge, deviceId, permissionsReady, sessionId, scanRepo, tasks, updateTarget]);

  const loadCurrentRepos = useEffectEvent(() => {
    for (const scope of repoScopes) {
      if (permissionsReady) void loadRepos(scope, false, extraRemoteProjectIds);
      else tasks.cancel(REPO_SCOPES[scope]);
    }
  });
  useEffect(() => { loadCurrentRepos(); }, [loadRepos, repoScopes]);

  const refreshRepos = async (rescan = true) => {
    if (!bridge || !sessionId || !permissionsReady || hasAnyLoading || tasks.hasAnyLoading()) return;
    const scopeAtRefresh = jiraScope.current;
    const targets = new Map(rows.flatMap(({ key, reviewTarget }) => reviewTarget ? [[key, reviewTarget.runId] as const] : []));
    const closed = new Map<string, boolean>();
    setRefreshingRepos(true);
    try {
      if (!updateTarget && rescan && !addable && permissionsReady && !addNeedsApproval) loadAddableRepos(jira?.key, extraRemoteProjectIds);
      await Promise.all(repoScopes.map((scope) => loadRepos(scope, rescan, extraRemoteProjectIds, (candidates) => {
        if (updateTarget) return;
        for (const repo of candidates) {
          const key = repoIdentity(repo);
          const previousRunId = targets.get(key);
          if (previousRunId && !repo.openReviewsUnavailable && !repo.openReviews?.some(({ runId }) => runId === previousRunId)) {
            closed.set(key, Boolean(repo.openReviews?.length));
          }
        }
      })));
      if (closed.size && jiraScope.current === scopeAtRefresh) {
        setReviewChoices((previous) => new Map([...previous].filter(([key]) => !closed.has(key))));
        const modes = [...closed.values()];
        toast.warning([
          modes.includes(true) && t('mekaReviewSubmit.reviewTargetClosedUpdate', '原评审已关闭，已切换至最新评审。'),
          modes.includes(false) && t('mekaReviewSubmit.reviewTargetClosedCreate', '原评审已关闭，已切换为新建评审。'),
        ].filter(Boolean).join(' '));
      }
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

  const removeRepo = (projectId: string) => {
    if (hasAnyLoading || tasks.hasAnyLoading()) return;
    const keys = manualRepoKeys.current.get(projectId);
    if (!keys) return;
    manualRepoKeys.current.delete(projectId);
    setExtraRemoteProjectIds((ids) => ids.filter((id) => id !== projectId));
    setDiscoveries((previous) => previous.remote ? { ...previous, remote: { ...previous.remote,
      candidates: previous.remote.candidates.filter((repo) => !isManualProjectRepo(repo, projectId)),
    } } : previous);
    setFileSelection((previous) => ({
      selection: new Map([...previous.selection].filter(([key]) => !keys.has(key))),
      manualFilesRepos: new Set([...previous.manualFilesRepos].filter((key) => !keys.has(key))),
    }));
    setRepoDraftState((previous) => ({
      repoDrafts: new Map([...previous.repoDrafts].filter(([key]) => !keys.has(key))),
      manualTextRepos: new Set([...previous.manualTextRepos].filter((key) => !keys.has(key))),
    }));
    setExpandedDetails((previous) => new Set([...previous].filter((key) => !keys.has(key))));
    setReviewChoices((previous) => new Map([...previous].filter(([key]) => !keys.has(key))));
    for (const key of keys) tasks.cancel(`repoScan:${key}`);
    tasks.cancel('aiAnalyze');
  };

  const addableItems = (addable?.items ?? []).map((item) => ({ ...item,
    alreadyIncluded: item.alreadyIncluded || extraRemoteProjectIds.includes(item.remoteProjectId) ||
      repos.some((repo) => repo.remoteProjectId === item.remoteProjectId),
  }));
  const addRepo = (projectId: string, ownerApprovalRequested = false) => {
    if (!bridge || !sessionId || !permissionsReady || hasAnyLoading || tasks.hasAnyLoading() ||
        !addableItems.some((item) => item.remoteProjectId === projectId && !item.alreadyIncluded)) return;
    if (addNeedsApproval && !ownerApprovalRequested) {
      setApprovalAction({ type: 'add', projectId });
      return;
    }
    const slot = ownerApprovalRequested ? 'approveAddRepo' : 'addRepo';
    const extraProjectIds = [...extraRemoteProjectIds, projectId];
    void tasks.run(slot, async ({ request }) => {
      const add = ownerApprovalRequested || !deviceId ? bridge.addRepo : undefined;
      if (ownerApprovalRequested && !add) throw new Error('MEKA_REVIEW_OWNER_UNAVAILABLE');
      const result = await request((requestId) => add ? add({
        sessionId, requestId, jiraKey: jira?.key, remoteProjectId: projectId, extraRemoteProjectIds,
        ...(deviceId && { deviceId }), ...(ownerApprovalRequested && { ownerApprovalRequested }),
      }) : bridge.listCandidates({
        sessionId, requestId, scope: 'remote', refreshRemoteVcs: true,
        ...(jira && { jiraKey: jira.key }),
        extraRemoteProjectIds: extraProjectIds, filterRemoteProjectId: projectId, ...(deviceId && { deviceId }),
      }));
      const projectRepos = result.candidates.filter((repo) => isManualProjectRepo(repo, projectId));
      if (!projectRepos.some(({ repoKind }) => repoKind === 'git_root')) throw new MekaReviewRemoteRootMissingError();
      return { ...result, candidates: projectRepos };
    }, (result) => {
      manualRepoKeys.current.set(projectId, new Set(result.candidates.map(repoIdentity)));
      setExtraRemoteProjectIds(extraProjectIds);
      setDiscoveries((previous) => ({ ...previous, remote: {
        ...result,
        candidates: [...(previous.remote?.candidates ?? []), ...result.candidates],
        warnings: [...(previous.remote?.warnings ?? []), ...(result.warnings ?? [])],
      } }));
      toast.success(t('mekaReviewSubmit.approvalRepoAdded', '已添加仓库'));
    }).then(() => toastTaskFailure(slot));
  };

  const selectJira = (issue?: MekaReviewJiraIssue) => {
    if (issue?.key !== jira?.key) {
      jiraScope.current = { key: issue?.key };
      setReviewChoices(new Map());
      if (jira) setAssigneeSelection(undefined);
      setDiscoveries((previous) => Object.fromEntries(SCOPES.map((scope) => {
        const discovery = previous[scope];
        return [scope, discovery && { ...discovery, candidates: discovery.candidates.map((repo) => ({
          ...repo, openReviews: undefined, openReviewsUnavailable: undefined,
        })) }];
      })));
      for (const scope of SCOPES) void loadRepos(scope, false, extraRemoteProjectIds);
      tasks.cancel('aiAnalyze');
      setFileSelection((previous) => ({ ...previous, manualFilesRepos: new Set() }));
      setRepoDraftState({ repoDrafts: new Map(), manualTextRepos: new Set() });
      setExpandedDetails(new Set());
    }
    setSessionDraft((previous) => ({
      ...previous,
      jira: issue,
      analysisHint: issue && issue.key === previous.jira?.key ? previous.analysisHint : '',
    }));
    setPicker(undefined);
  };

  const reviewFor = useCallback((repo: MekaReviewCandidateRepo) => updateTarget
    ? repo.openReviews?.find(review => review.runId === updateTarget.runId)
    : jira ? selectedReview(repo, reviewChoices) : undefined, [jira, reviewChoices, updateTarget]);
  const shelfFor = useCallback((repo: MekaReviewCandidateRepo) => {
    const review = reviewFor(repo);
    return !repo.openReviewsUnavailable && review?.targetType === 'local_p4' && review.changelist
      ? String(review.changelist) : undefined;
  }, [reviewFor]);
  useEffect(() => {
    setFileSelection(previous => retainRepoSelections(previous, repos, shelfFor, updateTarget));
  }, [repos, shelfFor, updateTarget]);

  const rows = repos.map((repo, index) => {
    const key = repoIdentity(repo);
    const slot = repoScanSlot(repo);
    const scanTask = task[slot];
    const failure = scanTask?.status === 'loading' ? scanTask.previousFailure : scanTask;
    const error = isTaskFailure(failure) ? formatMekaReviewError(t, slot, failure) : repo.scanError?.trim();
    const failed = Boolean(error) || repo.vcsState === 'error' || repo.vcsState === 'offline' || repo.vcsState === 'uninitialized';
    const waitingForScan = repo.vcsState === 'scanning' && !isTaskFailure(scanTask);
    const pending = scanTask?.status === 'loading' || waitingForScan || task[`repoReconcile:${key}`]?.status === 'loading';
    const shelfCl = shelfFor(repo);
    const paths = failed || waitingForScan ? [] : resolveFileSelection(repo, selection.get(key) ?? EMPTY_SELECTION, shelfCl);
    const confirmedEmpty = !repo.changedFiles.length && !failed && (repo.vcsState === undefined || repo.vcsState === 'ready');
    const conflicts = repo.changedFiles.filter((file) => file.conflict).length;
    const shelvedClIds = shelvedChangelists(repo, shelfCl);
    const changelists = repo.repoKind === 'p4'
      ? new Set(repo.changedFiles.flatMap((file) => file.submittedReview ? [] : numberedChangelist(file) ?? [])).size : 0;
    const registrationCount = repo.changedFiles.filter(isPendingP4Registration).length;
    const submittedCount = repo.changedFiles.filter((file) => file.submittedReview && !isPendingP4Registration(file)).length;
    const pendingCount = repo.changedFiles.length - submittedCount - registrationCount;
    const submittedOnly = !failed && !pending && pendingCount === 0 && registrationCount === 0 && submittedCount > 0 && paths.length === 0;
    const reviewTarget = reviewFor(repo);
    const registrationSelectionInvalid = hasIncompleteP4RegistrationSelection(repo, paths, jira?.key, Boolean(reviewTarget));
    return { repo, key, index, paths, error, failed, confirmedEmpty, pending, waitingForScan, conflicts, changelists, shelvedClIds,
      submittedCount, pendingCount, submittedOnly, reviewTarget, shelfCl, registrationCount, registrationSelectionInvalid,
      localP4: repo.targetType === 'local_p4' };
  });
  const scopedIssue = updateScope && discoveries[updateScope] && !loadingRepos && !refreshingRepos && (
    rows.length === 0 ? t('mekaReviewSubmit.updateRepoMissing', '找不到原提审关联的仓库。请确认工作区后刷新。')
      : rows[0].repo.openReviewsUnavailable ? t('mekaReviewSubmit.openReviewLookupFailed')
      : !rows[0].reviewTarget ? t('mekaReviewSubmit.updateRunUnavailable', '原提审单已关闭或状态已变更，无法直接更新。') : undefined
  );
  const scannableRows = rows.filter(({ failed, pending }) => !failed && !pending);
  const scannableRepos = scannableRows.map(({ repo }) => repo);
  const hasAnalyzableChanges = scannableRows.some(({ key, repo, paths, shelvedClIds }) =>
    (manualFilesRepos.has(key) && paths.length > 0 && !manualTextRepos.has(key)) ||
    repo.changedFiles.some((file) => !file.submittedReview && !isFileBlocked(file, shelvedClIds)));
  const updateRepoDraft = (key: string, fields: RepoDraft) => {
    setRepoDraftState((previous) => {
      const draft = { ...previous.repoDrafts.get(key), ...fields };
      const manualTextRepos = new Set(previous.manualTextRepos);
      if (draft.summary?.trim() || draft.detail?.trim()) manualTextRepos.add(key);
      else manualTextRepos.delete(key);
      return { repoDrafts: new Map(previous.repoDrafts).set(key, draft), manualTextRepos };
    });
  };
  const analyze = () => {
    if (!bridge || !sessionId || !jira || !hasAnalyzableChanges || hasAnyLoading || tasks.hasAnyLoading()) return;
    const trimmedHint = analysisHint.trim();
    const lockedRepos: MekaReviewScopeLockedRepo[] = [];
    const protectedKeys = new Set<string>();
    for (const { repo, key, paths } of scannableRows) {
      const preserveText = manualTextRepos.has(key);
      if (!repo.changedFiles.length || (!manualFilesRepos.has(key) && !preserveText)) continue;
      protectedKeys.add(key);
      lockedRepos.push({ targetKey: repo.targetKey, selectedPaths: paths, preserveText });
    }
    let skippedOnFailure = 0;
    void tasks.run('aiAnalyze', async ({ request }) => {
      const result = await request((requestId) => bridge.analyzeScope({
        requestId, sessionId, jira, candidates: scannableRepos, ...(deviceId && { deviceId }),
        ...(trimmedHint && { analysisHint: trimmedHint }),
        ...(updateTarget?.authorizedPaths && { priorAuthorizedPaths: updateTarget.authorizedPaths }),
        ...(lockedRepos.length > 0 && { lockedRepos }),
        ...(extraRemoteProjectIds.length > 0 && { extraRemoteProjectIds }),
      }));
      if (!result.ok && !result.cancelled) {
        skippedOnFailure = result.skippedSubmittedCount ?? 0;
        throw new MekaReviewAnalysisError(result.errorCode, result.errorMessage, result.errorDetails);
      }
      return result;
    }, (result) => {
      if (!result.ok) return;
      const suggestions = new Map(result.repos.map((repo) => [JSON.stringify([repo.repoKey, repo.targetKey]), repo]));
      const next = new Map(selection);
      const suggestedDrafts = new Map<string, RepoDraft>();
      let selectedFiles = 0;
      let selectedRepos = 0;
      let skippedNumberedCount = 0;
      let skippedBlockedCount = 0;
      let skippedP4BlockedCount = 0;
      let skippedShelvedCount = 0;
      let filteredSubmittedCount = 0;
      const selectionLimitMessages: string[] = [];
      for (const { repo, key, paths: previousPaths, pendingCount, shelvedClIds, shelfCl } of scannableRows) {
        const suggestion = suggestions.get(JSON.stringify([repo.repoKey, repo.targetKey]));
        if (!protectedKeys.has(key)) {
          const previouslySelected = new Set(previousPaths);
          const recommended = new Set(suggestion?.selectedPaths);
          const paths = new Set<string>();
          for (const file of repo.changedFiles) {
            if (!recommended.delete(file.path)) continue;
            if (file.submittedReview) {
              filteredSubmittedCount++;
            } else if (isShelvedChangelistBlocked(file, shelvedClIds)) {
              skippedShelvedCount++;
            } else if (isFileBlocked(file)) {
              if (repo.repoKind === 'p4') skippedP4BlockedCount++;
              else skippedBlockedCount++;
            } else if (repo.repoKind === 'p4' && numberedChangelist(file) && !previouslySelected.has(file.path)) {
              skippedNumberedCount++;
            } else {
              paths.add(file.path);
            }
          }
          const limit = maxSelectedFilesForTarget(repo.targetType);
          if (paths.size > limit) selectionLimitMessages.push(t('mekaReviewSubmit.fileSelectionLimit', '{{repo}} 一次最多可提审 {{limit}} 个文件。', {
            repo: repo.displayName, limit,
          }));
          const applied = captureFileSelection(repo, paths, shelfCl);
          selectedFiles += applied.size;
          if (applied.size > 0) selectedRepos++;
          next.set(key, applied);
        }
        if (manualTextRepos.has(key) || (!protectedKeys.has(key) && pendingCount === 0)) continue;
        const summary = suggestion?.suggestedSummary?.trim();
        const detail = suggestion?.suggestedDetail?.trim();
        if ((summary || detail) && repo.changedFiles.length > 0) suggestedDrafts.set(key, {
          ...(summary && { summary: summary.slice(0, REPO_SUMMARY_MAX_LENGTH) }),
          ...(detail && { detail: detail.slice(0, REPO_DETAIL_MAX_LENGTH) }),
        });
      }
      setFileSelection((previous) => ({ ...previous, selection: next }));
      if (suggestedDrafts.size > 0) {
        setRepoDraftState((previous) => {
          const repoDrafts = new Map(previous.repoDrafts);
          for (const [key, fields] of suggestedDrafts) repoDrafts.set(key, { ...repoDrafts.get(key), ...fields });
          return { ...previous, repoDrafts };
        });
      }
      const skippedSubmittedCount = Math.max(result.skippedSubmittedCount ?? 0, filteredSubmittedCount);
      const message = formatAnalysisFeedback(t, {
        selectedFiles, selectedRepos, skippedNumberedCount, skippedBlockedCount, skippedP4BlockedCount, skippedShelvedCount, skippedSubmittedCount,
        draftUpdatedCount: suggestedDrafts.size, protectedRepoCount: protectedKeys.size,
      });
      if (selectionLimitMessages.length > 0) {
        toast.warning([message, ...selectionLimitMessages].join(' '));
      } else if (skippedNumberedCount + skippedBlockedCount + skippedP4BlockedCount + skippedShelvedCount + skippedSubmittedCount > 0 ||
        (selectedFiles === 0 && suggestedDrafts.size === 0)) {
        toast.warning(message);
      } else {
        toast.success(message);
      }
    }).then(() => {
      const failure = tasks.getSnapshot().aiAnalyze;
      if (isTaskFailure(failure)) {
        const message = formatMekaReviewError(t, 'aiAnalyze', failure);
        toast.error([message, formatSkippedSubmitted(t, skippedOnFailure)].filter(Boolean).join(' '));
      }
    });
  };

  const included = rows.filter(({ paths }) => paths.length > 0);
  const assigneeFor = (target: MekaReviewOpenTarget | undefined) => assigneeSelection !== undefined
    ? assigneeSelection
    : target?.localCheckAssignee === undefined ? selfAssignee : target.localCheckAssignee;
  const assigneeRows = included.length ? included : rows.filter(({ reviewTarget }) => reviewTarget);
  const currentAssignee = assigneeFor(assigneeRows[0]?.reviewTarget);
  const mixedAssignees = assigneeRows.some(({ reviewTarget }) =>
    assigneeFor(reviewTarget)?.email.toLowerCase() !== currentAssignee?.email.toLowerCase());
  const selectAssigneeLabel = t('mekaReviewSubmit.selectLocalCheckAssignee', '选择经办人');
  const includesLocalP4 = included.some(({ localP4 }) => localP4);
  const selectedRepoCount = included.length;
  const selectedFileCount = included.reduce((total, { paths }) => total + paths.length, 0);
  const unverifiedReviewRows = included.filter(({ repo, key }) => repo.openReviewsUnavailable && reviewChoices.get(key) !== null);
  const canSubmit = Boolean(permissionsReady && bridge && sessionId && jira && reviewers.length > 0 && selectedRepoCount > 0 && !scopedIssue &&
    selectedFileCount > 0 && !hasAnyLoading && !rows.some(({ waitingForScan, registrationSelectionInvalid }) => waitingForScan || registrationSelectionInvalid) &&
    unverifiedReviewRows.length === 0);
  const submit = (ownerApprovalRequested = false) => {
    if (!canSubmit || !bridge || !sessionId || !jira || tasks.hasAnyLoading()) return;
    if (submitNeedsApproval && !ownerApprovalRequested) {
      setApprovalAction({ type: 'submit' });
      return;
    }
    const reviewerEmails = reviewers.map(reviewerEmail);
    const fallback: MekaReviewSubmitReceipt['fallback'] = {
      jiraKey: jira.key,
      jiraTitle: jira.summary,
      reviewers: reviewerEmails,
      autoMerge,
      repos: included.map(({ repo, key, paths }) => ({
        repoKey: repo.repoKey,
        targetKey: repo.targetKey,
        targetType: repo.targetType,
        repoKind: repo.repoKind,
        displayName: repo.displayName,
        fileCount: paths.length,
        submitSummary: repoDrafts.get(key)?.summary?.trim(),
      })),
    };
    const submission: MekaReviewSubmitBatchRequest = {
        originSessionId: sessionId,
        jiraKey: jira.key,
        jiraTitle: jira.summary,
        ...(deviceId && { deviceId }),
        ...(extraRemoteProjectIds.length > 0 && { extraRemoteProjectIds }),
        autoMerge,
        ...(includesLocalP4 && { revertP4AfterShelve }),
        ...(ownerApprovalRequested && { ownerApprovalRequested }),
        reviewers: reviewerEmails,
        items: included.map(({ repo, key, paths, reviewTarget, shelfCl }): MekaReviewSubmitBatchItem => {
          const reopen = selectedReopenChangelists(repo, new Set(paths), shelfCl);
          const draft = repoDrafts.get(key);
          const submitSummary = draft?.summary?.trim();
          const description = draft?.detail?.trim();
          const localCheckAssignee = assigneeFor(reviewTarget);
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
            ...(localCheckAssignee !== undefined ? { localCheckAssignee } : {}),
            ...(updateTarget ? { submissionMode: 'update', updateRunId: updateTarget.runId, expectedRevision: reviewTarget?.revision ?? updateTarget.expectedRevision }
              : reviewTarget ? { submissionMode: 'update', updateRunId: reviewTarget.runId, expectedRevision: reviewTarget.revision }
              : { submissionMode: 'create' }),
            ...(submitSummary && { submitSummary }),
            ...(description && { description }),
            ...(reopen.length > 0 && { allowReopenFromChangelists: reopen }),
          };
        }),
    };
    void tasks.run(submitSlot, ({ request }) => request((requestId) => bridge.submitBatch({ ...submission, requestId })), (result) => {
      setReceipt({ response: result, fallback, request: submission });
      if (result.runs.some(({ localRevert }) => localRevert?.status === 'partial' || localRevert?.status === 'failed')) {
        toast.warning(t('mekaReviewSubmit.p4RevertWarning', 'P4 文件未全部还原，请查看各仓库提交结果。'));
      }
      onSubmitted?.(result);
    }).then(() => {
      const failed = tasks.getSnapshot()[submitSlot];
      if (updateTarget && failed.status === 'error' && extractIpcError(failed.error)?.code === 'MEKA_REVIEW_SELECTION_CHANGED') {
        toast.warning(t('mekaReviewSubmit.updateRunUnavailable', '原提审单已关闭或状态已变更，无法直接更新。'));
        void refreshRepos();
      } else toastTaskFailure(submitSlot);
    });
  };

  const failedRegistrationRuns = receipt?.response.runs.filter(run => run.psbStatus === 'failed') ?? [];
  const gitRegistrationItems = receipt?.request.items.flatMap(item => {
    if (item.targetType !== 'mcpr_remote_git') return [];
    const retryGitRegistration = failedRegistrationRuns.find(run => run.targetKey === item.targetKey &&
      run.targetType === item.targetType)?.retryGitRegistration;
    return retryGitRegistration ? [{ ...item, retryGitRegistration }] : [];
  }) ?? [];
  const retryGitBatchId = gitRegistrationItems[0]?.retryGitRegistration.batchId;
  const retryRegistrationItems = retryGitBatchId
    ? gitRegistrationItems.filter(item => item.retryGitRegistration.batchId === retryGitBatchId)
    : receipt?.request.items.flatMap(item => {
      if (item.targetType !== 'local_p4') return [];
      const retryP4Registration = failedRegistrationRuns.find(run => run.targetKey === item.targetKey && run.retryP4Registration)?.retryP4Registration;
      return retryP4Registration ? [{ ...item, retryP4Registration }] : [];
    });

  const retryRegistration = (ownerApprovalRequested = false) => {
    if (!receipt || !retryRegistrationItems?.length || !bridge || !permissionsReady || tasks.hasAnyLoading()) return;
    if (submitNeedsApproval && !ownerApprovalRequested && !receipt.request.ownerApprovalRequested) {
      setApprovalAction({ type: 'retry-registration' });
      return;
    }
    const submission = { ...receipt.request, items: retryRegistrationItems, ...(ownerApprovalRequested && { ownerApprovalRequested }) };
    let received = false;
    void tasks.run(submitSlot, ({ request }) => request(requestId => bridge.submitBatch({ ...submission, requestId })), result => {
      received = true;
      const targets = new Set(retryRegistrationItems.map(item => item.targetKey));
      const runs = receipt.response.runs.map(run => {
        if (run.psbStatus !== 'failed' || (!retryGitBatchId && (!targets.has(run.targetKey) || !run.retryP4Registration))) return run;
        const next = result.runs.find(next => next.targetKey === run.targetKey && next.targetType === run.targetType);
        if (!next) return run;
        return next.psbStatus === 'queued' ? next : {
          ...run, psbError: next.psbError ?? next.publishError ?? result.psbError ?? run.psbError,
          retryP4Registration: next.retryP4Registration ?? run.retryP4Registration,
          retryGitRegistration: next.retryGitRegistration ?? run.retryGitRegistration,
        };
      });
      const failedRun = runs.find(run => run.psbStatus === 'failed');
      const wholeBatch = Boolean(retryGitBatchId) || runs.length === targets.size;
      setReceipt({ ...receipt, request: { ...receipt.request, ownerApprovalRequested: submission.ownerApprovalRequested }, response: {
        ...result, runs, psbStatus: failedRun ? 'failed' : result.psbStatus, psbError: failedRun?.psbError ?? result.psbError,
        batchId: wholeBatch ? result.batchId : '', psbBatchUrl: wholeBatch ? result.psbBatchUrl : undefined,
      } });
      onSubmitted?.(result);
    }).then(() => {
      if (received) void refreshRepos(false);
      else toastTaskFailure(submitSlot);
    });
  };

  const returnToForm = () => {
    if (!receipt || tasks.getSnapshot()[submitSlot].status === 'loading') return;
    const finished = new Set(receipt.response.runs.filter(run => run.publishStatus !== 'failed' &&
      (run.psbStatus === 'queued' || (receipt.response.psbStatus !== 'failed' && run.psbStatus !== 'failed'))).map(run => run.targetKey));
    const submittedKeys = new Set(receipt.request.items.filter(item => finished.has(item.targetKey)).map(repoIdentity));
    setFileSelection(previous => ({
      selection: new Map([...previous.selection].filter(([key]) => !submittedKeys.has(key))),
      manualFilesRepos: new Set([...previous.manualFilesRepos].filter(key => !submittedKeys.has(key))),
    }));
    setReceipt(undefined);
  };

  const openAddRepoPicker = (trigger: HTMLButtonElement) => {
    if (tasks.hasAnyLoading()) return;
    approvalTrigger.current = trigger;
    if (addNeedsApproval) setApprovalAction({ type: 'list' });
    else {
      setPicker({ type: 'addRepo' });
      loadAddableRepos(jira?.key, extraRemoteProjectIds);
    }
  };

  const restoreShelf = (repo: MekaReviewCandidateRepo, ownerApprovalRequested = false) => {
    const clNumber = updateTarget?.clNumber;
    const row = rows.find(current => current.repo === repo);
    if (!unshelveReview || !sessionId || !updateTarget || !clNumber || !row?.localP4 || !row.confirmedEmpty ||
      restoredShelf || scopedIssue || !permissionsReady || hasAnyLoading || tasks.hasAnyLoading()) return;
    if (sharedHost && !ownerApprovalRequested) {
      setApprovalAction({ type: 'unshelve', repo });
      return;
    }
    setUnshelveProblem(undefined);
    void tasks.run(unshelveSlot, ({ request }) => request(requestId => unshelveReview({
      requestId, sessionId, clNumber, runId: updateTarget.runId, repoKey: updateTarget.repoKey,
      ...(updateTarget.targetKey && { targetKey: updateTarget.targetKey }),
      expectedRevision: row.reviewTarget?.revision ?? updateTarget.expectedRevision,
      ...(deviceId && { deviceId }), ...(ownerApprovalRequested && { ownerApprovalRequested }),
    })), result => {
      if (!result.ok) {
        const message = unshelveFailureMessage(t, result);
        if (result.conflictPaths?.length) setUnshelveProblem({ message, paths: result.conflictPaths });
        toast.error(message);
        return;
      }
      setRestoredShelf(true);
      toast.success(t('mekaReviewSubmit.unshelveSuccess', '已将 CL #{{cl}} 的搁置改动恢复到工作区。', { cl: result.changelist }));
      void scanRepo(repo);
    }).then(() => {
      const failure = tasks.getSnapshot()[unshelveSlot];
      if (!isTaskFailure(failure)) return;
      const notification = formatMekaReviewApprovalFailure(t, unshelveSlot, failure);
      if (!notification) return;
      if (notification.warning) toast.warning(notification.message);
      else toast.error(notification.message);
    });
  };

  const confirmApprovalRequest = () => {
    setApprovalAction(undefined);
    if (!approvalAction || !permissionsReady || tasks.hasAnyLoading()) return;
    if (approvalAction.type === 'list') {
      void loadAddableRepos(jira?.key, extraRemoteProjectIds, true)?.then(() => toastTaskFailure('approveListAddableRepos'));
    } else if (approvalAction.type === 'add') addRepo(approvalAction.projectId, true);
    else if (approvalAction.type === 'unshelve') restoreShelf(approvalAction.repo, true);
    else if (approvalAction.type === 'retry-registration') retryRegistration(true);
    else submit(true);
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
  const filePickerRepo = filePicker?.repo;
  const namedFilePickerRepo = useMemo(() => {
    if (!filePickerRepo) return;
    const displayName = repoDisplayName(filePickerRepo, repos);
    return displayName === filePickerRepo.displayName ? filePickerRepo : { ...filePickerRepo, displayName };
  }, [filePickerRepo, repos]);
  const analysisDisabled = !jira
    ? t('mekaReviewSubmit.aiNeedJira', '请先选择关联的 Jira 单')
    : !hasAnalyzableChanges && !hasAnyLoading ? t('mekaReviewSubmit.aiNoChanges', '当前没有可分析的变更文件') : undefined;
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
  const missingReviewer = reviewers.length === 0 && task.reviewers.status !== 'loading';
  const recommendAnalysis = Boolean(jira && reviewers.length > 0 && hasAnalyzableChanges && selectedFileCount === 0 && (!hasAnyLoading || analyzing));
  const footerStatus = approvalWaiting
    ? t('mekaReviewSubmit.approvalWaiting', '正在等待房主确认…')
    : selectedFileCount > 0
      ? t('mekaReviewSubmit.footerSummary', '将提交 {{repoCount}} 个仓库 · 共 {{fileCount}} 个文件', {
        repoCount: selectedRepoCount, fileCount: selectedFileCount,
      })
      : hasAnyLoading
        ? t('mekaReviewSubmit.waitForTasks', '等待后台任务完成…')
        : recommendAnalysis ? t('mekaReviewSubmit.guideSelectFilesOrAi', '请选择待提审文件，或点击「AI 自动分析」') : '';
  const highlightFileSelection = selectedFileCount === 0 && !loadingRepos && !refreshingRepos && !rows.some(({ pending }) => pending);
  const activeRows = updateTarget ? rows : rows.filter(({ confirmedEmpty, submittedOnly }) => !confirmedEmpty && !submittedOnly);
  const submittedRows = updateTarget ? [] : rows.filter(({ submittedOnly }) => submittedOnly);
  const emptyRows = updateTarget ? [] : rows.filter(({ confirmedEmpty }) => confirmedEmpty);
  const refreshLabel = t('mekaReviewSubmit.refreshRepoFiles', '刷新该仓库修改文件');
  const removeLabel = t('mekaReviewSubmit.removeRepo', '移除仓库');
  const summaryLabel = t('mekaReviewSubmit.repoSummaryLabel', '提交概览');
  const summaryPlaceholder = t('mekaReviewSubmit.repoSummaryPlaceholder', '等待 AI 自动生成，或输入一句话总结');
  const detailLabel = t('mekaReviewSubmit.repoDetailLabel', '详细说明');
  const detailFilled = t('mekaReviewSubmit.repoDetailFilled', '已填');
  const detailPlaceholder = t('mekaReviewSubmit.repoDetailPlaceholder', '等待 AI 自动生成，或补充改动详情');

  const renderOpenReviewLookupWarning = (blocked: typeof rows) => (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-[var(--warning-bg-soft)] px-3 py-2">
      <p role="alert" className="min-w-0 flex-[1_1_15rem] text-12 text-[var(--warning-fg)]">{t('mekaReviewSubmit.openReviewLookupFailed')}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" tone="quiet" size="sm" compact disabled={hasAnyLoading}
          onClick={() => void refreshRepos(false)}>{t('mekaReviewSubmit.retryOpenReviewLookup')}</Button>
        <Button variant="secondary" tone="quiet" size="sm" compact disabled={hasAnyLoading} onClick={() => {
          if (blocked.some(({ reviewTarget }) => reviewTarget)) setAssigneeSelection(undefined);
          setReviewChoices(previous => {
            const next = new Map(previous);
            for (const { key } of blocked) next.set(key, null);
            return next;
          });
        }}>{t('mekaReviewSubmit.createNewReview')}</Button>
      </div>
    </div>
  );

  const renderRepoRow = (row: typeof rows[number]) => {
    const { key, index, repo, paths, error, failed, confirmedEmpty, pending, conflicts, changelists, localP4, pendingCount, submittedCount,
      reviewTarget, shelvedClIds, registrationCount, registrationSelectionInvalid } = row;
    const missingFiles = highlightFileSelection && !failed && pendingCount > 0;
    const summary = repoDrafts.get(key)?.summary ?? '';
    const missingSummary = paths.length > 0 && !summary.trim();
    const movingChangelists = localP4 && !reviewTarget ? selectedReopenChangelists(repo, new Set(paths))
      .filter((id) => !shelvedClIds.has(String(id))) : [];

    return <li key={key} className="overflow-hidden rounded-xl border border-[color-mix(in_srgb,var(--border-default)_70%,transparent)] bg-[color-mix(in_srgb,var(--surface)_50%,transparent)]">
      <div className="grid items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0 space-y-0.5 self-center">
          <div className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap">
            <Badge>{repo.repoKind === 'p4' ? repoKindLabel(t, repo.repoKind) : 'Git'}</Badge>
            <Tip text={repo.canonicalDir ?? repo.depotRoot ?? repo.repoKey} mono>
              <span className="truncate text-13 font-medium text-[var(--text-primary)]">{repoDisplayName(repo, repos)}</span>
            </Tip>
            {(repo.changedFiles.length > 0 || (confirmedEmpty && !pending)) && <span className={cn('text-12 tabular-nums', missingFiles ? WARNING_TEXT : 'text-[var(--text-secondary)]')}>
              {submittedCount > 0
                ? t('mekaReviewSubmit.pendingFileCount', '已选 {{selected}} · 待提审 {{pending}}', { selected: paths.length, pending: pendingCount })
                : pendingCount > 0
                  ? t('mekaReviewSubmit.fileCountSelected', '已选 {{selected}} / 共 {{total}} 个文件', { selected: paths.length, total: pendingCount })
                  : t('mekaReviewSubmit.fileCountZero', '0 个修改')}
            </span>}
            {submittedCount > 0 && <Badge tone="outline" className="tabular-nums">
              {t('mekaReviewSubmit.submittedFileCount', '已提审 · {{submitted}}', { submitted: submittedCount })}
            </Badge>}
            {registrationCount > 0 && <Badge tone="outline" className="tabular-nums text-[var(--warning-fg)]">
              {t('mekaReviewSubmit.pendingP4RegistrationCount', '待补登 PSB · {{count}}', { count: registrationCount })}
            </Badge>}
            {!localP4 && repo.sourceKind === 'account_remote_workspace' && (
              <Badge tone="outline">{t('mekaReviewSubmit.sourceRemoteWorkspace', '远程工作区')}</Badge>
            )}
            {!localP4 && repo.sourceKind === 'account_remote_project' && (
              <Badge tone="outline">{t('mekaReviewSubmit.sourceRemoteProject', '远程项目')}</Badge>
            )}
            {repo.detachedHead && <Badge tone="outline" title={repo.headSha ?? undefined}>{t('mekaReviewSubmit.detachedHead', '未关联分支')}</Badge>}
            {repo.truncated && <Badge tone="outline" className="text-[var(--warning-fg)]">{t('mekaReviewSubmit.truncatedScan', '扫描结果已截断')}</Badge>}
            {repo.openReviews === undefined && repo.existingActiveRun && <Badge tone="outline" title={t('mekaReviewSubmit.existingRunHint', '此仓库已有进行中的提审，本次提交会更新已有记录')}>
              {t('mekaReviewSubmit.activeRunBadge', '进行中')}
            </Badge>}
            {changelists > 0 && <Badge tone="outline" className="tabular-nums">{t('mekaReviewSubmit.numberedClCount', '已编号 CL · {{count}}', { count: changelists })}</Badge>}
            {conflicts > 0 && <Badge tone="outline" className={cn('tabular-nums', repo.repoKind === 'p4' ? 'text-[var(--warning-fg)]' : 'text-[var(--text-danger)]')}>
              {repo.repoKind === 'p4' ? t('mekaReviewSubmit.resolveCount', '待解决冲突 · {{count}}', { count: conflicts })
                : t('mekaReviewSubmit.conflictCount', '冲突 · {{count}}', { count: conflicts })}
            </Badge>}
          </div>
          {repo.branch && <p title={repo.branch} className="truncate font-mono text-11 text-[var(--text-secondary)]">{repo.branch}</p>}
          {registrationSelectionInvalid && <p role="alert" className="text-12 text-[var(--warning-fg)]">
            {t('mekaReviewSubmit.pendingP4RegistrationSelection', '补登需要选择原 Jira 单和新建评审，并仅勾选同一个搁置变更单的全部文件。')}
          </p>}
          {failed && <p className="break-words text-12 text-[var(--text-danger)]" role="alert">
            {t('mekaReviewSubmit.scanFailed', '扫描失败')}{error && !isDuplicateScanWarning(error) && <> · {formatMekaReviewScanDetail(t, error)}</>}
          </p>}
          {repo.scanWarnings?.filter((warning) => warning !== error && !isDuplicateScanWarning(warning)).map((warning, warningIndex) => (
            <p key={warningIndex} className="break-words text-12 text-[var(--warning-fg)]">{formatMekaReviewScanDetail(t, warning)}</p>
          ))}
        </div>
        <div className="flex shrink-0 items-center justify-end gap-1">
          {updateTarget ? <Badge tone="outline" className="max-w-56 truncate" title={updateRef}>
            {updateRef ? t('mekaReviewSubmit.updateReviewLockedRef', '更新原评审 · {{ref}}', { ref: updateRef })
              : t('mekaReviewSubmit.updateReviewLocked', '更新原评审')}
          </Badge> : jira && !!repo.openReviews?.length && <ReviewTargetMenu reviews={repo.openReviews} target={reviewTarget}
            disabled={hasAnyLoading} onSelect={(runId) => {
              if (runId !== (reviewTarget?.runId ?? null)) setAssigneeSelection(undefined);
              setReviewChoices((previous) => new Map(previous).set(key, runId));
            }} />}
          {!updateTarget && jira && repo.openReviewsUnavailable && reviewChoices.get(key) === null && !repo.openReviews?.length &&
            <Badge tone="outline">{t('mekaReviewSubmit.reviewTargetCreate', '新建评审')}</Badge>}
          <Button variant="secondary" tone="quiet" size="sm" compact
            className={cn(missingFiles && WARNING_TEXT, missingFiles && '[--button-face-bg:color-mix(in_srgb,var(--warning-fg)_7%,transparent)] [--button-face-border:color-mix(in_srgb,var(--warning-fg)_30%,transparent)]')}
            disabled={failed || pending || refreshingRepos || (!localP4 && !repo.changedFiles.length) || analyzing || submitting || restoringShelf}
            onClick={(event) => openPicker({ type: 'files', repoKey: key }, event.currentTarget)}>
            {t('mekaReviewSubmit.selectFiles', '选择文件')}
          </Button>
          <Tip text={refreshLabel}>
            <Button variant="secondary" tone="quiet" size="sm" compact className="w-7" aria-label={refreshLabel} aria-busy={pending}
              disabled={pending || refreshingRepos || analyzing || submitting || restoringShelf} onClick={() => void scanRepo(repo)}>
              <span className={pending ? 'inline-flex motion-safe:animate-spin' : 'inline-flex'}>
                <RefreshCw size={14} aria-hidden="true" />
              </span>
            </Button>
          </Tip>
          {repo.repoKind === 'git_root' && repo.remoteProjectId && extraRemoteProjectIds.includes(repo.remoteProjectId) &&
              isManualProjectRepo(repo, repo.remoteProjectId) && (
            <Tip text={removeLabel}>
              <Button variant="secondary" tone="quiet" size="sm" compact className="w-7" aria-label={removeLabel}
                disabled={hasAnyLoading} onClick={() => { if (repo.remoteProjectId) removeRepo(repo.remoteProjectId); }}>
                <X size={14} aria-hidden="true" />
              </Button>
            </Tip>
          )}
        </div>
      </div>
      {localP4 && allowedShelfCl && confirmedEmpty && !restoredShelf && <div className="space-y-2 border-t border-[var(--border-default)] px-3.5 py-3">
        <p className="text-12 text-[var(--text-secondary)]">
          {t('mekaReviewSubmit.unshelveDescription', '工作区没有未提交的改动。可从 CL #{{cl}} 恢复搁置改动，继续修改并更新提审。如无需保留改动，可回看板中止提审。', { cl: allowedShelfCl })}
        </p>
        {unshelveReview && <Button variant="cta" size="sm" loading={restoringShelf}
          disabled={hasAnyLoading || pending || Boolean(scopedIssue) || !permissionsReady} onClick={event => {
            approvalTrigger.current = event.currentTarget;
            restoreShelf(repo);
          }}>{t('mekaReviewSubmit.unshelveRestore', '恢复搁置改动到本机')}</Button>}
        {unshelveProblem && <div role="alert" className="space-y-1 break-words text-12 text-[var(--text-danger)]">
          <p>{unshelveProblem.message}</p>
          <ul className="max-h-24 list-disc overflow-y-auto ps-4 font-mono">
            {unshelveProblem.paths.map(path => <li key={path}>{path}</li>)}
          </ul>
        </div>}
      </div>}
      {!updateTarget && jira && paths.length > 0 && repo.openReviewsUnavailable && reviewChoices.get(key) !== null &&
        <div className="px-3.5 pb-2">{renderOpenReviewLookupWarning([row])}</div>}
      {paths.length > 0 && (
        <div className="border-t border-[color-mix(in_srgb,var(--border-default)_50%,transparent)] bg-[color-mix(in_srgb,var(--surface-elevated)_40%,transparent)] px-3.5 py-2 focus-within:bg-[color-mix(in_srgb,var(--surface-elevated)_80%,transparent)]">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className={cn('flex min-w-0 flex-[1_1_12rem] items-center gap-2 rounded-md px-2 py-1', missingSummary &&
              'bg-[color-mix(in_srgb,var(--warning-fg)_6%,transparent)] ring-1 ring-inset ring-[color:color-mix(in_srgb,var(--warning-fg)_30%,transparent)]')}>
              <label htmlFor={`${repoFieldId}-summary-${index}`}
                className={cn('shrink-0 text-12', missingSummary ? WARNING_TEXT : 'text-[var(--text-secondary)]')}>{summaryLabel}</label>
              <input id={`${repoFieldId}-summary-${index}`} type="text"
                className={cn('min-w-0 flex-[1_1_6rem] border-0 bg-transparent text-13 text-[var(--text-primary)] focus:outline-none disabled:text-[var(--text-disabled)]', missingSummary
                  ? 'placeholder:text-[color:color-mix(in_srgb,var(--warning-fg)_65%,var(--text-placeholder))]'
                  : 'placeholder:text-[var(--text-placeholder)]')}
                value={summary} onChange={(event) => updateRepoDraft(key, { summary: event.currentTarget.value })}
                maxLength={REPO_SUMMARY_MAX_LENGTH} placeholder={summaryPlaceholder} disabled={analyzing || submitting} />
            </div>
            {movingChangelists.length > 0 && <span className={cn('text-12', WARNING_TEXT)}>
              {t('mekaReviewSubmit.reviewTargetMoveChangelists', '将从 {{changelists}} 移入新 CL', {
                changelists: movingChangelists.map((id) => 'CL #' + id).join(', '),
              })}
            </span>}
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
          <div id={`${repoFieldId}-detail-${index}`} className="mt-2 border-t border-[color-mix(in_srgb,var(--border-default)_50%,transparent)] pt-2" hidden={!expandedDetails.has(key)}>
            {expandedDetails.has(key) && (
              <textarea aria-label={detailLabel} rows={3} maxLength={REPO_DETAIL_MAX_LENGTH}
                className="block w-full resize-none border-0 bg-transparent text-13 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus:outline-none disabled:text-[var(--text-disabled)]"
                value={repoDrafts.get(key)?.detail ?? ''} onChange={(event) => updateRepoDraft(key, { detail: event.currentTarget.value })}
                placeholder={detailPlaceholder} disabled={analyzing || submitting} />
            )}
          </div>
        </div>
      )}
    </li>;
  };

  return (
    <Dialog.Root open onOpenChange={(open) => {
      if (open) return;
      const current = tasks.getSnapshot();
      if (current.submit.status === 'loading' || current.approveSubmit.status === 'loading' || current.unshelve.status === 'loading') return;
      if (approvalWaiting) tasks.cancel(approvalWaiting);
      else onClose();
    }}>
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
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            const current = tasks.getSnapshot();
            if (current.submit.status === 'loading' || current.approveSubmit.status === 'loading' || current.unshelve.status === 'loading') event.preventDefault();
          }}
        >
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-default)] px-4 py-4 sm:px-5">
            <div>
              <Dialog.Title className="text-18 font-medium text-[var(--text-primary)]">{updateTarget
                ? updateRef ? t('mekaReviewSubmit.updateTitleRef', '更新提审 · {{ref}}（{{jira}}）', { ref: updateRef, jira: updateTarget.jiraKey })
                  : t('mekaReviewSubmit.updateTitle', '更新提审 · {{jira}}', { jira: updateTarget.jiraKey })
                : t('mekaReviewSubmit.title', '提审')}</Dialog.Title>
              <Dialog.Description className="mt-1 text-12 text-[var(--text-secondary)]">
                {remoteProject ? t('mekaReviewSubmit.remoteProjectScope', '远程项目（不含本机仓库）')
                  : t('mekaReviewSubmit.brandLabel', 'Meka 工作区')}
              </Dialog.Description>
            </div>
            {onOpenDiagnostics && (!sharedAvailabilityIssue || receipt) && (
              <Button variant="secondary" tone="quiet" size="sm" compact disabled={Boolean(receipt && submitting)} onClick={onOpenDiagnostics}>
                <Activity size={14} aria-hidden="true" />{t('mekaReviewSubmit.diagOpen', '诊断')}
              </Button>
            )}
          </header>
          {receipt ? <MekaReviewSubmitReceiptView receipt={receipt} onClose={onClose} onReturn={returnToForm}
            retrying={submitting} retryDisabled={!permissionsReady || hasAnyLoading}
            onRetryRegistration={retryRegistrationItems?.length ? (event) => {
              approvalTrigger.current = event.currentTarget;
              retryRegistration();
            } : undefined}
            cancelApproval={approvalWaiting === 'approveSubmit' ? () => tasks.cancel(approvalWaiting) : undefined} /> : <>
          {sharedAvailabilityIssue && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-default)] bg-[var(--warning-bg-soft)] px-4 py-2 sm:px-5">
            <p role="alert" className="min-w-0 flex-1 text-13 text-[var(--warning-fg)]">{sharedAvailabilityIssue}</p>
            <Button variant="secondary" tone="quiet" size="sm" compact onClick={() => {
              collabAccess.refresh();
              setAvailabilityAttempt(value => value + 1);
            }}>{t('mekaReviewSubmit.retry', '重试')}</Button>
            {onOpenDiagnostics && <Button variant="secondary" tone="quiet" size="sm" compact onClick={onOpenDiagnostics}>
              <Activity size={14} aria-hidden="true" />{t('mekaReviewSubmit.diagOpen', '诊断')}
            </Button>}
          </div>}
          <div className="min-h-0 space-y-4 overflow-y-auto px-4 py-4 sm:space-y-5 sm:px-5" aria-busy={submitting}>
            {failureSummary && <div className="rounded-lg bg-[var(--warning-bg-soft)] px-3 py-2 text-12 text-[var(--warning-fg)]">
              {failureSummary.length > 180 ? <details className="group">
                <summary className="cursor-pointer">
                  <span className="font-medium">{t('mekaReviewSubmit.updateFailureSummary', '待修复初检问题')}</span>
                  <span className="line-clamp-2 break-words group-open:hidden">{failureSummary}</span>
                </summary>
                <p className="whitespace-pre-wrap break-words">{failureSummary}</p>
              </details> : <>
                <p className="font-medium">{t('mekaReviewSubmit.updateFailureSummary', '待修复初检问题')}</p>
                <p className="whitespace-pre-wrap break-words">{failureSummary}</p>
              </>}
            </div>}
            <section aria-labelledby={jiraHintId + '-label'} className={cn(FIELD_ROW, !jira && MISSING_FIELD)}>
              <div className="min-w-0 space-y-0.5">
                <h3 id={jiraHintId + '-label'} className={FIELD_LABEL}>{t('mekaReviewSubmit.fieldJira', 'Jira 单')}</h3>
                {!jira && <p id={jiraHintId} className={FIELD_HINT}>{t('mekaReviewSubmit.guideMissingJira', '请选择关联的 Jira 单')}</p>}
                {jira && <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-13 text-[var(--text-secondary)]">
                  <span className="shrink-0 font-mono font-semibold">{jira.key}</span>
                  <span className="min-w-0 truncate" title={jira.summary}>{jira.summary}</span>
                </div>}
              </div>
              {!updateTarget && <Button variant="secondary" tone="quiet" size="sm" compact aria-describedby={!jira ? jiraHintId : undefined}
                disabled={!bridge || !sessionId || submitting || task.addRepo.status === 'loading' || task.approveAddRepo.status === 'loading'}
                onClick={(event) => openPicker({ type: 'jira' }, event.currentTarget)}>
                {jira ? t('mekaReviewSubmit.changeJira', '更换') : t('mekaReviewSubmit.selectJira', '选择 Jira 单')}
              </Button>}
              {jira && (
                <label className="mt-1 min-w-0 basis-full space-y-1">
                  <span className="block text-12 text-[var(--text-secondary)]">{t('mekaReviewSubmit.analysisHintLabel', 'AI 分析提示')}</span>
                  <Textarea className="block resize-none py-1.5" rows={2} maxLength={MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH}
                    value={analysisHint} disabled={analyzing || submitting}
                    onChange={(analysisHint) => setSessionDraft((previous) => ({ ...previous, analysisHint }))}
                    placeholder={t('mekaReviewSubmit.analysisHintPlaceholder', '可选 · 补充本次改动意图或筛选范围，仅用于 AI 自动分析，不计入提审')} />
                </label>
              )}
            </section>

            <section aria-labelledby={reviewerHintId + '-label'} className={cn(FIELD_ROW, missingReviewer && MISSING_FIELD)}>
              <div className="min-w-0 space-y-0.5">
                <h3 id={reviewerHintId + '-label'} className={FIELD_LABEL}>{t('mekaReviewSubmit.fieldReviewers', '评审人')}</h3>
                {missingReviewer && <p id={reviewerHintId} className={FIELD_HINT}>{t('mekaReviewSubmit.guideMissingReviewer', '请至少选择 1 位程序评审人')}</p>}
                <div className="flex min-w-0 flex-wrap gap-1.5 empty:hidden">
                  {task.reviewers.status === 'loading' && <span role="status" className="flex items-center gap-1.5 text-12 text-[var(--text-secondary)]"><Spinner size={12} />{t('mekaReviewSubmit.loadingReviewers', '正在加载评审人…')}</span>}
                  {isTaskFailure(task.reviewers) && <div className="flex flex-wrap items-center gap-1.5">
                    <span role="alert" className="break-words text-12 text-[var(--text-danger)]">{formatMekaReviewError(t, 'reviewers', task.reviewers)}</span>
                    <Button variant="secondary" tone="quiet" size="sm" compact disabled={submitting} onClick={loadReviewers}>{t('mekaReviewSubmit.retry', '重试')}</Button>
                  </div>}
                  {reviewers.map((person) => (
                    <Button key={person.email} variant="secondary" tone="quiet" size="xs" compact className="max-w-full" disabled={submitting} title={person.email} onClick={() => setReviewerSelection(reviewers.filter(({ email }) => email !== person.email))}>
                      <span className="sr-only">{t('mekaReviewSubmit.clear', '清空')} </span>
                      <span className="truncate">{person.name || person.email}</span><X size={12} aria-hidden="true" />
                    </Button>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-1">
                {reviewers.length > 0 && <Button tone="quiet" size="sm" compact disabled={submitting} onClick={() => setReviewerSelection([])}>{t('mekaReviewSubmit.clear', '清空')}</Button>}
                <Button variant="secondary" tone="quiet" size="sm" compact aria-describedby={missingReviewer ? reviewerHintId : undefined}
                  disabled={!bridge || !sessionId || submitting} onClick={(event) => openPicker({ type: 'reviewers' }, event.currentTarget)}>
                  {reviewers.length ? t('mekaReviewSubmit.changeReviewers', '修改') : t('mekaReviewSubmit.selectReviewers', '选择评审人')}
                </Button>
              </div>
            </section>

            <section aria-labelledby={assigneeHeadingId} className={FIELD_ROW}>
              <div className="min-w-0 space-y-0.5">
                <h3 id={assigneeHeadingId} className={FIELD_LABEL}>{t('mekaReviewSubmit.fieldLocalCheckAssignee', '本地初检经办人')}</h3>
                <p className="max-w-full truncate text-13 text-[var(--text-secondary)]" title={mixedAssignees ? undefined : currentAssignee?.email}>
                  {mixedAssignees ? t('mekaReviewSubmit.mixedLocalCheckAssignees', '按各仓库的经办人提交')
                     : currentAssignee === null ? t('mekaReviewSubmit.localCheckUnassigned', '未指派（待认领）')
                    : currentAssignee?.name || currentAssignee?.email || t('mekaReviewSubmit.localCheckSubmitter', '提交人')}
                </p>
              </div>
              <div className="flex flex-wrap justify-end gap-1">
                {currentAssignee === null && !mixedAssignees
                  ? <Button tone="quiet" size="sm" compact disabled={!selfAssignee || submitting} onClick={() => setAssigneeSelection(selfAssignee)}>
                      {t('mekaReviewSubmit.assignLocalCheckToMe', '指派给我')}
                    </Button>
                  : <Button tone="quiet" size="sm" compact disabled={submitting} onClick={() => setAssigneeSelection(null)}>
                       {t('mekaReviewSubmit.leaveLocalCheckUnassigned', '取消指派')}
                    </Button>}
                <Button variant="secondary" tone="quiet" size="sm" compact disabled={!bridge || !sessionId || submitting}
                  onClick={(event) => openPicker({ type: 'localCheckAssignee' }, event.currentTarget)}>
                  {currentAssignee || mixedAssignees ? t('mekaReviewSubmit.changeLocalCheckAssignee', '更换经办人') : selectAssigneeLabel}
                </Button>
              </div>
            </section>

            <section aria-labelledby={reposHeadingId} className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <h3 id={reposHeadingId} className={FIELD_LABEL}>{t('mekaReviewSubmit.fieldRepos', '仓库')}</h3>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                  {canAddRepos && (
                    <Button variant="secondary" tone="quiet" size="sm" compact disabled={hasAnyLoading}
                      onClick={(event) => openAddRepoPicker(event.currentTarget)}>
                      <Plus size={14} aria-hidden="true" />{t('mekaReviewSubmit.addRepo', '添加仓库')}
                    </Button>
                  )}
                  <Button variant="secondary" tone="quiet" size="sm" compact aria-busy={refreshingRepos || undefined}
                    disabled={!bridge || !sessionId || !permissionsReady || hasAnyLoading} onClick={() => void refreshRepos()}>
                    <span className={cn('inline-flex', refreshingRepos && 'motion-safe:animate-spin')}>
                      <RefreshCw size={14} aria-hidden="true" />
                    </span>
                    {t('mekaReviewSubmit.refreshRepos', '刷新仓库')}
                  </Button>
                </div>
              </div>
              {permissionsReady && <div>
                {scopedIssue && <p role="alert" className={cn('rounded-lg px-3 py-2', MISSING_FIELD, FIELD_HINT)}>{scopedIssue}</p>}
                {!scopedIssue && repos.length === 0 && (loadingRepos && !refreshingRepos ? (
                  <p role="status" className="flex items-center gap-2 py-1.5 text-13 text-[var(--text-secondary)]">
                    <Spinner size={12} />{t('mekaReviewSubmit.loadingRepos', '正在扫描关联仓库…')}
                  </p>
                ) : discoveryIssues.length === 0 && (
                  <p className="py-1.5 text-13 text-[var(--text-secondary)]">{canAddRepos
                    ? t('mekaReviewSubmit.noReposAddGuidance', '当前任务未关联仓库。点击上方「添加仓库」选择个人远程项目，或打开项目目录中的任务提审本地修改。')
                    : t('mekaReviewSubmit.noRepos', '当前任务未关联仓库。打开项目目录中的任务可提审本地修改。')}</p>
                ))}
                {rows.length > 0 && (
                  <ul className="space-y-2">
                    {activeRows.map(renderRepoRow)}
                    {submittedRows.length > 0 && (
                      <li key="submitted-repos" className="py-1.5">
                        <Button variant="secondary" tone="quiet" size="sm" compact aria-expanded={showSubmittedRepos}
                          onClick={() => setShowSubmittedRepos((open) => !open)}>
                          <ChevronRight size={14} aria-hidden="true" className={showSubmittedRepos ? 'rotate-90' : undefined} />
                          {t('mekaReviewSubmit.submittedRepos', '已提审的仓库（{{count}}）', { count: submittedRows.length })}
                        </Button>
                      </li>
                    )}
                    {showSubmittedRepos && submittedRows.map(renderRepoRow)}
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
                    <Button variant="secondary" tone="quiet" size="sm" compact loading={task[REPO_SCOPES[scope]].status === 'loading'}
                      disabled={hasAnyLoading} onClick={() => void loadRepos(scope, false, extraRemoteProjectIds)}>
                      {t('mekaReviewSubmit.retryScan', '重试')}
                    </Button>
                  </div>
                ))}
              </div>}
            </section>
            <label className="flex cursor-pointer items-start gap-2 text-13 text-[var(--text-primary)]">
              <Checkbox aria-label={autoMergeLabel} aria-describedby={autoMergeHintId} className="mt-0.5" checked={autoMerge} disabled={submitting} onChange={(event) => setAutoMerge(event.currentTarget.checked)} />
              <span>
                <span className="block font-medium">{autoMergeLabel}</span>
                <span id={autoMergeHintId} className="mt-0.5 block text-12 text-[var(--text-secondary)]">
                  {t('mekaReviewSubmit.autoMergeHint', '勾选后，本地与远程审查通过且为低风险时自动合并；未勾选则进入人工审查')}
                </span>
              </span>
            </label>
            {rows.some(({ localP4 }) => localP4) && (
              <label className="flex cursor-pointer items-start gap-2 text-13 text-[var(--text-primary)]">
                <Checkbox className="mt-0.5" checked={revertP4AfterShelve} disabled={submitting} onChange={(event) => {
                  const enabled = event.currentTarget.checked;
                  setRevertP4AfterShelve(enabled);
                  if (isLocalSession) writeP4RevertPreference(enabled);
                }} />
                <span className="font-medium">{p4RevertLabel}</span>
              </label>
            )}
          </div>
          {!updateTarget && jira && unverifiedReviewRows.length > 0 && <div className="shrink-0 px-4 pb-2 sm:px-5">
            {renderOpenReviewLookupWarning(unverifiedReviewRows)}
          </div>}
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] px-4 py-3 sm:px-5">
            <div role="status" title={footerStatus || undefined} className="min-w-0 min-h-4 flex-[1_1_8rem] truncate text-12 leading-4 tabular-nums text-[var(--text-secondary)]">
              {footerStatus}
            </div>
            <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
              <Dialog.Close asChild>
                <Button ref={cancelApprovalButton} variant="secondary" tone="quiet" compact disabled={(submitting || restoringShelf) && !approvalWaiting} onClick={(event) => {
                  const slot = approvalWaiting ?? (analyzing ? 'aiAnalyze' : undefined);
                  if (!slot) return;
                  event.preventDefault();
                  tasks.cancel(slot);
                }}>
                  <span className="inline-grid text-center">
                    <span className={cn('col-start-1 row-start-1', (analyzing || approvalWaiting) && 'invisible')} aria-hidden={analyzing || Boolean(approvalWaiting)}>
                      {t('mekaReviewSubmit.cancel', '取消')}
                    </span>
                    <span className={cn('col-start-1 row-start-1', !analyzing && 'invisible')} aria-hidden={!analyzing}>
                      {t('mekaReviewSubmit.aiCancel', '取消分析')}
                    </span>
                    {sharedHost && <span className={cn('col-start-1 row-start-1', !approvalWaiting && 'invisible')} aria-hidden={!approvalWaiting}>
                      {t('mekaReviewSubmit.approvalCancelRequest', '取消请求')}
                    </span>}
                  </span>
                </Button>
              </Dialog.Close>
              <Tip text={analysisDisabled}>
                <span className="inline-flex" tabIndex={analysisDisabled ? 0 : undefined}>
                  <Button variant={recommendAnalysis ? 'cta' : 'secondary'} compact aria-busy={analyzing || undefined} disabled={Boolean(analysisDisabled) || hasAnyLoading}
                    aria-label={analyzing ? t('mekaReviewSubmit.aiAnalyzing', '正在分析关联文件…') : undefined} onClick={analyze}>
                    <span aria-hidden="true" className="inline-flex size-3.5 shrink-0 items-center justify-center">
                      {analyzing ? <Spinner size={14} /> : <Sparkles size={14} />}
                    </span>
                    {t('mekaReviewSubmit.aiAnalyze', 'AI 自动分析关联文件')}
                    <AnalysisElapsedTime startedAt={task.aiAnalyze.status === 'loading' ? task.aiAnalyze.startedAt : undefined} />
                  </Button>
                </span>
              </Tip>
              <Button variant={canSubmit || submitting ? 'cta' : 'secondary'} tone={canSubmit || submitting ? 'default' : 'quiet'}
                compact disabled={!canSubmit} aria-busy={submitting} onClick={(event) => {
                  approvalTrigger.current = event.currentTarget;
                  submit();
                }}>
                {submitting ? <><Spinner size={12} />{t('mekaReviewSubmit.submitting', '提审中…')}</>
                  : isTaskFailure(task[submitSlot]) ? t('mekaReviewSubmit.retrySubmit', '重试提审')
                  : updateTarget ? t('mekaReviewSubmit.updateSubmit', '更新提审') : t('mekaReviewSubmit.submit', '发起提审')}
              </Button>
            </div>
          </footer>

          {picker?.type === 'addRepo' && <MekaReviewAddRepoDialog
            open
            onOpenChange={(open) => {
              if (!open) {
                tasks.cancel('listAddableRepos');
                setPicker(undefined);
              }
            }}
            items={addableItems}
            loading={addableTask.status === 'loading'}
            error={isTaskFailure(addableTask) ? formatMekaReviewError(t, 'listAddableRepos', addableTask) : undefined}
            onRetry={() => loadAddableRepos(jira?.key, extraRemoteProjectIds)}
            onSelect={(projectId) => addRepo(projectId)}
          />}
          {pickerProps && picker?.type === 'jira' && <MekaReviewJiraPickerDialog {...pickerProps} projectKey={projectKey} onSelect={selectJira} />}
          {pickerProps && picker?.type === 'reviewers' && <MekaReviewReviewerPickerDialog {...pickerProps} onRetry={loadReviewers} people={reviewerOptions} collabEmails={collabEmails} reviewers={reviewers} onConfirm={(people) => {
            setReviewerSelection(people);
            setPicker(undefined);
          }} />}
          {pickerProps && picker?.type === 'localCheckAssignee' && <MekaPersonPickerDialog {...pickerProps} tasks={assigneeTasks}
            mode="single" title={selectAssigneeLabel} people={assigneeOptions} onRetry={loadAssignees}
            currentEmail={mixedAssignees ? undefined : currentAssignee?.email}
            selectedEmails={mixedAssignees || !currentAssignee ? [] : [currentAssignee.email]}
            onConfirm={([person]) => {
              if (!person) return;
              setAssigneeSelection({ email: reviewerEmail(person), ...(person.name && { name: person.name }) });
              setPicker(undefined);
            }} />}
          {pickerProps && filePicker && namedFilePickerRepo && sessionId && <MekaReviewRepoFilesDialog
            {...pickerProps}
            key={filePicker.key}
            sessionId={sessionId}
            repo={namedFilePickerRepo}
            deviceId={deviceId}
            allowedShelfCl={filePicker.shelfCl}
            selectedPaths={filePicker.paths}
            onRepoUpdated={updateRepo}
            onConfirm={(paths) => {
              const selected = captureFileSelection(filePicker.repo, new Set(paths), filePicker.shelfCl);
              if (selected.size !== filePicker.paths.length || filePicker.paths.some((path) => !selected.has(path))) {
                tasks.cancel('aiAnalyze');
                setFileSelection((previous) => ({
                  selection: new Map(previous.selection).set(filePicker.key, selected),
                  manualFilesRepos: new Set(previous.manualFilesRepos).add(filePicker.key),
                }));
              }
              setPicker(undefined);
            }}
          />}
          </>}
          {approvalAction && <ConfirmDialog
            open
            onOpenChange={(open) => { if (!open) setApprovalAction(undefined); }}
            title={t('mekaReviewSubmit.approvalSendTitle', '向房主发送确认请求？')}
            description={t('mekaReviewSubmit.approvalSendDescription', '此操作需要房主确认。发送请求后，你可以随时取消。')}
            content={approvalAction.type === 'submit' && includesLocalP4 && (
              <p className="text-13 text-[var(--text-secondary)]">
                {revertP4AfterShelve
                  ? t('mekaReviewSubmit.p4RevertApprovalOn', '将在房主设备上还原已搁置的 P4 文件。')
                  : t('mekaReviewSubmit.p4RevertApprovalOff', '将保留房主设备上的 P4 本地修改。')}
              </p>
            )}
            cancelText={t('mekaReviewSubmit.cancel', '取消')}
            confirmText={t('mekaReviewSubmit.approvalSendConfirm', '发送请求')}
            restoreFocusTarget={() => APPROVAL_SLOTS.some((slot) => tasks.getSnapshot()[slot].status === 'loading')
              ? cancelApprovalButton.current : approvalTrigger.current}
            onConfirm={confirmApprovalRequest}
          />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
