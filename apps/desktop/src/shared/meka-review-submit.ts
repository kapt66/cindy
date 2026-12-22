import type { StructuredSubmitError } from './meka-submit-error.js';
import { parseMcprRemoteHostId } from './meka-router.js';
import { isPsbSessionHeaderTransport } from './psb-remote-workspace.js';
import type {
  MekaReviewDiagnosticsReport, MekaReviewDiagnosticsRequest, MekaReviewSaveDiagnosticsRequest, MekaReviewSaveDiagnosticsResponse,
} from './meka-review-diagnostics.js';

export function isValidMekaGitTargetId(value: string): boolean {
  if (value.length < 1 || value.length > 512) return false;
  if (/[\p{Cc}\s]/u.test(value) || value.includes('\\') || /(?:^|[/:])\.{2}(?:[/:]|$)/u.test(value)) return false;
  return /^[A-Za-z0-9._-]{1,128}$/u.test(value)
    || /^psb:[A-Za-z0-9._-]+(?:::[A-Za-z0-9._:/-]+)?$/u.test(value)
    || /^psb-proj:[A-Za-z0-9._-]+(?:::[A-Za-z0-9._:/-]+)?$/u.test(value);
}

export function isMekaReviewRemoteHostId(remoteHostId: string | null | undefined): boolean {
  if (remoteHostId == null) return false;
  const instanceId = parseMcprRemoteHostId(remoteHostId);
  return isPsbSessionHeaderTransport(remoteHostId) || (instanceId !== null && /^[A-Za-z0-9._-]{1,128}$/u.test(instanceId));
}

export type MekaReviewRepoKind = 'p4' | 'git_root' | 'git_submodule';
export const MEKA_REVIEW_VCS_STATES = ['ready', 'stale', 'never_checked', 'scanning', 'local_pending',
  'error', 'offline', 'uninitialized', 'unknown'] as const;
export type MekaReviewVcsState = typeof MEKA_REVIEW_VCS_STATES[number];

export interface MekaReviewJiraIssue {
  key: string;
  summary: string;
  status: string;
  statusCategory?: string | null;
  issueType?: string | null;
  assignee?: string | null;
  url?: string | null;
  tracked?: boolean;
  stale?: boolean;
  description?: string | null;
}

export interface MekaReviewJiraSearchResponse {
  projectKey: string;
  source: 'live' | 'cache';
  items: MekaReviewJiraIssue[];
}

export interface MekaReviewReviewerOption {
  id: string;
  name: string;
  email: string;
  swarmUsername?: string;
  gitlabUsername?: string;
  assignee?: string | null;
  disciplines?: string[];
}

export const MEKA_PERSON_PICKER_PREFILL_MAX = 32;

export interface MekaPersonPickerOptions {
  mode?: 'single' | 'multiple';
  discipline?: 'program' | 'all';
  title?: string;
  searchPlaceholder?: string;
  confirmLabel?: string;
  currentEmail?: string | null;
  readonly selectedEmails?: readonly string[];
  sessionId?: string;
}

export type MekaPickedPerson = Pick<MekaReviewReviewerOption, 'email' | 'name'>;

export type MekaReviewLocalCheckAssignee = { email: string; name?: string };

export interface MekaP4ReviewScope {
  workspaceId?: string;
  readonly workspaceName?: string;
  workspacePath?: string;
  changelist?: string;
  updateReviewId?: string;
  files?: string[];
  allowReopenFromChangelists?: string[];
}

export interface MekaGitReviewScope {
  instanceId?: string;
  instanceName?: string;
  submodulePath?: string;
  targetBranch?: string;
  paths?: string[];
}

export type MekaReviewTarget =
  | { vcsKind: 'p4_review'; scope: MekaP4ReviewScope }
  | { vcsKind: 'gitlab_mr'; scope: MekaGitReviewScope };

export type MekaReviewInfoOptions = MekaReviewTarget & {
  needJira: boolean;
  needReviewers: boolean;
  summary?: string;
  projectKey?: string;
  selectedJiraKey?: string;
  selectedReviewers?: string[];
  defaultRevertAfterSubmit?: boolean;
};

export type MekaReviewInfoResult =
  | { cancelled: true; reason?: 'NO_DESKTOP_WINDOW' }
  | { cancelled: false; jiraKey: string; jiraTitle: string; reviewers: string[]; revertAfterSubmit?: boolean };

export type MekaPickedJira = Pick<MekaReviewJiraIssue, 'key' | 'summary'>;

export interface MekaPersonPickerResult {
  jira?: MekaPickedJira;
  cancelled: boolean;
  person: MekaPickedPerson | null;
  people: MekaPickedPerson[];
  revertAfterSubmit?: boolean;
}

export interface MekaPersonPickerRequest extends MekaPersonPickerOptions {
  reviewInfo?: MekaReviewInfoOptions;
  requestId: string;
}

export interface MekaPersonPickerResponse {
  jira?: MekaPickedJira;
  requestId: string;
  people: MekaPickedPerson[];
  revertAfterSubmit?: boolean;
}

export function cancelledMekaPersonPicker(): MekaPersonPickerResult {
  return { cancelled: true, person: null, people: [] };
}

export const MEKA_REVIEW_CONFIRM_ACTIONS = [
  'cancel', 'escalate_to_program_intervention', 'force_merge', 'approve_high_risk', 'reject_high_risk', 'retry_merge',
  'assign_local_check', 'assign_program_intervention', 'resume_local',
] as const;
export const MEKA_REVIEW_CONFIRM_REASON_DEFAULT_LENGTH = 512;
export const MEKA_REVIEW_CONFIRM_REASON_MAX_LENGTH = 512;
export const MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH = 16_384;
export const MEKA_REVIEW_MERGE_JOBS_MAX_COUNT = 20;
export const MEKA_REVIEW_MERGE_JOB_MAX_LENGTH = 128;
export const MEKA_REVIEW_MERGE_FIX_STATUS_MAX_LENGTH = 64;
export const MEKA_REVIEW_MERGE_RUN_MAX_COUNT = 64;

export const MEKA_REVIEW_MERGE_ACTIONS = ['approve_high_risk', 'force_merge', 'retry_merge'] as const;
export type MekaReviewMergeAction = typeof MEKA_REVIEW_MERGE_ACTIONS[number];
export type MekaReviewMergeScope = 'group' | 'single';

export interface MekaReviewMergePreviewTarget {
  runId: string;
  expectedRevision: number;
  psbOrigin?: string;
}

export interface MekaReviewMergePreviewRun {
  runId: string;
  revision: number;
  jiraKey: string;
  jiraUrl?: string | null;
  displayTitle: string;
  repoKey: string;
  repoDisplayName: string;
  remoteRepoAddress: string | null;
  targetType: 'local_p4' | 'psb_remote_p4' | 'psb_remote_git' | 'mcpr_remote_git';
  provider: 'p4' | 'gitlab';
  clNumber: number | null;
  reviewId: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
  reviewUrl: string | null;
  pipelineStage: string;
  stageLabel: string;
  alreadyLanded: boolean;
  landedRef: string | null;
  localCheckPassed: boolean;
  unreviewedWarning: string | null;
  currentAssignee: MekaPickedPerson | null;
  isDifferentAssignee: boolean;
  files: Array<{ path: string; action: 'add' | 'edit' | 'delete' | 'rename' | 'unknown'; protectedPath: boolean }>;
  totalFileCount: number;
  truncated: boolean;
  mergeOptionDefaults: {
    provider: 'p4'; defaultDescription: string; defaultCleanupPendingChangelist: boolean; defaultJobs: string[]; defaultFixStatus?: string;
  } | {
    provider: 'gitlab'; defaultCommitMessage: string; defaultSquash: boolean; defaultRemoveSourceBranch: boolean;
  };
  preflightWarnings: string[];
  preflightBlockers: string[];
  canApprove: boolean;
  canForceMerge: boolean;
  canRetryMerge: boolean;
  singleCanApprove?: boolean;
  singleCanForceMerge?: boolean;
  singleCanRetryMerge?: boolean;
  singlePreflightBlockers?: string[];
  singlePreflightWarnings?: string[];
}

export interface MekaReviewMergePreview {
  action: MekaReviewMergeAction;
  requestedRunId: string;
  jiraUrl?: string | null;
  scopeDefault: MekaReviewMergeScope;
  isJointGroup: boolean;
  groupId: string | null;
  canDetachSingle: boolean;
  summary: { totalCount: number; actionableCount: number; alreadyLandedCount: number; blockedCount: number;
    unreviewedCount: number; differentAssigneeCount: number };
  runs: MekaReviewMergePreviewRun[];
}

export function safeMekaReviewJiraUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\/[^/?#@]+/iu.test(value) ||
      /[\\\s\p{Cc}]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function selectedMekaMergeRuns(preview: MekaReviewMergePreview, scope: MekaReviewMergeScope) {
  return preview.runs.filter(run => !run.alreadyLanded && (scope === 'group' || run.runId === preview.requestedRunId));
}

export function canDetachMekaMergePreview(preview: MekaReviewMergePreview) {
  return preview.isJointGroup && preview.canDetachSingle && preview.action !== 'approve_high_risk';
}

export function mekaMergePreflight(run: MekaReviewMergePreviewRun, detached: boolean) {
  return {
    blockers: (detached ? run.singlePreflightBlockers : undefined) ?? run.preflightBlockers,
    warnings: (detached ? run.singlePreflightWarnings : undefined) ?? run.preflightWarnings,
    allowed: {
      approve_high_risk: (detached ? run.singleCanApprove : undefined) ?? run.canApprove,
      force_merge: (detached ? run.singleCanForceMerge : undefined) ?? run.canForceMerge,
      retry_merge: (detached ? run.singleCanRetryMerge : undefined) ?? run.canRetryMerge,
    },
  };
}

export function canConfirmMekaMergePreview(preview: MekaReviewMergePreview, target: MekaReviewMergePreviewTarget, scope: MekaReviewMergeScope) {
  const requested = preview.runs.find(run => run.runId === target.runId);
  if (!requested || requested.revision !== target.expectedRevision || requested.alreadyLanded ||
      (scope !== preview.scopeDefault && !(scope === 'single' && canDetachMekaMergePreview(preview)))) return false;
  const detached = scope === 'single' && canDetachMekaMergePreview(preview);
  return selectedMekaMergeRuns(preview, scope).every(run => {
    const { allowed, blockers } = mekaMergePreflight(run, detached);
    return allowed[preview.action] && !blockers.length;
  });
}

export interface MekaReviewMergeOptionsEditor {
  provider: 'p4' | 'gitlab';
  defaultDescription?: string;
  defaultCleanupPendingChangelist?: boolean;
  defaultJobs?: string[];
  defaultFixStatus?: string;
  defaultSquash?: boolean;
  defaultRemoveSourceBranch?: boolean;
}

export interface MekaReviewMergeOptions {
  p4?: { cleanupPendingChangelist?: boolean; commitDescription?: string; jobs?: string[]; fixStatus?: string };
  gitlab?: { commitMessage?: string; squash?: boolean; removeSourceBranch?: boolean };
}

export const MEKA_REVIEW_JIRA_CONTEXT_MAX_SELECTION = 32;
export const MEKA_REVIEW_JIRA_CONTEXT_SOURCES = ['auto_review_run', 'submission_artifact', 'p4_hub_review'] as const;
export const MEKA_REVIEW_JIRA_CONTEXT_MODES = ['select', 'claim', 'takeover', 'resume', 'restart'] as const;
export type MekaReviewJiraContextMode = typeof MEKA_REVIEW_JIRA_CONTEXT_MODES[number];
export const MEKA_REVIEW_JIRA_CONTEXT_REASON_MAX_LENGTH = 512;

export interface MekaReviewJiraContextOptions {
  runId: string;
  claimIfUnassigned?: boolean;
  takeoverAssignee?: boolean;
  resumeIfPaused?: boolean;
  mode?: MekaReviewJiraContextMode;
  expectedRevision?: number;
  titleHint?: string;
  jiraKeyHint?: string;
}

export interface MekaReviewJiraContextCandidate {
  contextKey: string;
  kind: 'gitlab_mr' | 'p4_swarm';
  source: typeof MEKA_REVIEW_JIRA_CONTEXT_SOURCES[number];
  runId: string | null;
  repoKey: string;
  externalId: string;
  anchorLabel: string;
  title: string;
  url: string | null;
  submitterName: string | null;
  submitterEmail: string | null;
  pipelineStage: string | null;
  stageLabel: string | null;
  updatedAt: number | null;
  isPrimaryTarget: boolean;
  isExplicitRelated: boolean;
}

export interface MekaReviewJiraContext {
  runId: string;
  projectKey: string;
  jiraKey: string;
  maxSelection: number;
  needsConfirmation: boolean;
  primary: MekaReviewJiraContextCandidate | null;
  candidates: MekaReviewJiraContextCandidate[];
  selection: { mode: 'explicit'; selectedKeys: string[]; updatedAt: number; updatedBy: { email: string; name: string } } | null;
  defaultSuggestedKeys: string[];
  summary: { totalCandidates: number; gitCount: number; p4Count: number;
    repos: Array<{ repoKey: string; kind: MekaReviewJiraContextCandidate['kind']; count: number }> };
}

export type MekaReviewJiraContextRequest = { kind: 'jira-context'; requestId: string } &
  Pick<MekaReviewJiraContextOptions, 'claimIfUnassigned' | 'takeoverAssignee' | 'mode' | 'titleHint' | 'jiraKeyHint'>;

export type MekaReviewJiraContextResult = { confirmed: false } |
  { confirmed: true; selectedKeys: string[]; selectedCount: number; claimed?: boolean; run?: unknown };

export interface MekaReviewActionConfirmOptions {
  reviewAction: typeof MEKA_REVIEW_CONFIRM_ACTIONS[number];
  actionMode?: 'reassign';
  reviewTitle: string;
  jiraKey?: string;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'warning' | 'danger';
  reason?: { visible: boolean; required: boolean; label?: string; placeholder?: string; maxLength?: number };
  assigneePicker?: {
    required: boolean;
    label?: string;
    placeholder?: string;
    pickerTitle?: string;
    pickerConfirmLabel?: string;
    discipline?: 'program' | 'all';
    currentEmail?: string | null;
    currentName?: string | null;
    preselectCurrent?: boolean;
  };
  affectedRuns?: Array<{ runId: string; jiraKey?: string; displayTitle: string; stageLabel: string; effectLabel?: string }>;
  affectedRunsHeading?: string;
  detachConfirm?: { required: boolean; label: string };
  upstreamCloseOption?: { defaultChecked: boolean; targetType?: MekaReviewTargetType; reviewRef?: string };
  mergeOptionsEditor?: MekaReviewMergeOptionsEditor;
  mergePreviewTarget?: MekaReviewMergePreviewTarget;
  submitTarget?: Pick<MekaReviewMergePreviewTarget, 'runId' | 'expectedRevision'>;
  deadlineAt?: number;
  sessionId?: string;
}

export interface MekaReviewActionConfirmRequest extends MekaReviewActionConfirmOptions {
  requestId: string;
}

export function canConfirmMekaReviewAssignee(picker: MekaReviewActionConfirmOptions['assigneePicker'],
  assignee: MekaPickedPerson | null | undefined): boolean {
  if (!picker) return true;
  if (!assignee) return !picker.required;
  return picker.preselectCurrent !== false || assignee.email.trim().toLowerCase() !== picker.currentEmail?.trim().toLowerCase();
}

export type MekaReviewActionConfirmDismissal = { requestId: string; timedOut?: true };

export type MekaReviewActionConfirmResult = { cancelled: true; timedOut?: true } | {
  cancelled: false;
  reason?: string;
  assignee?: MekaPickedPerson | null;
  confirmDetachGroup?: boolean;
  closeUpstreamReview?: true;
  mergeOptions?: MekaReviewMergeOptions;
  scope?: MekaReviewMergeScope;
  expectedRevisions?: Record<string, number>;
  perRunMergeOptions?: Record<string, MekaReviewMergeOptions>;
  executed?: true;
  run?: MekaReviewActionRun;
  outcome?: 'reconciled_completed';
};

export type MekaReviewActionConfirmResponse = { requestId: string } & MekaReviewActionConfirmResult;
export type MekaReviewActionSubmission = Extract<MekaReviewActionConfirmResult, { cancelled: false }> &
  Pick<MekaReviewActionConfirmOptions, 'actionMode'>;
export type MekaReviewActionRun = Record<string, unknown> & { id: string; revision: number; pipelineStage: string };
export type MekaReviewActionSubmissionReply = { ok: true; run: MekaReviewActionRun; outcome?: 'reconciled_completed' } | {
  errorDetails?: StructuredSubmitError;
  ok: false; reason: 'conflict' | 'timeout' | 'forbidden' | 'invalid' | 'unavailable' | 'too_large' | 'upstream_close_failed';
  message?: string;
  code?: string;
  cancelled?: boolean;
};
export const MEKA_REVIEW_ACTION_BODY_MAX_BYTES = 4 * 1024 * 1024;

export interface MekaReviewFileSubmittedGitReview {
  kind?: 'git';
  branch: string;
  targetBranch?: string;
  commitSha: string;
  mergeRequestUrl?: string;
  mergeRequestIid?: string;
  jiraKey?: string;
  submittedAt?: number;
}

export interface MekaReviewFileSubmittedP4Review {
  kind: 'p4';
  changelistId: string;
  reviewId?: string;
  reviewUrl?: string;
  shelfRevision?: string;
  jiraKey?: string;
  submittedAt?: number;
  psbRegistered?: boolean;
}

export type MekaReviewFileSubmittedReview =
  | MekaReviewFileSubmittedGitReview
  | MekaReviewFileSubmittedP4Review;

export function isP4SubmittedReview(
  review: MekaReviewFileSubmittedReview,
): review is MekaReviewFileSubmittedP4Review {
  return review.kind === 'p4';
}

export interface MekaReviewP4FileLock {
  lockOwner?: string;
  lockClient?: string;
  exclusive?: boolean;
  isOwnWorkspaceLock?: boolean;
}

export interface MekaReviewStaleBaseFile {
  path: string;
  haveRev: number;
  headRev: number;
}

export interface MekaReviewChangedFile {
  unopened?: boolean;
  path: string;
  action: 'add' | 'edit' | 'delete';
  binary?: boolean;
  changelist?: string | null;
  shelved?: boolean;
  conflict?: boolean;
  lockedBy?: string | null;
  haveRev?: number | null;
  headRev?: number | null;
  otherLock?: MekaReviewP4FileLock;
  movedFile?: string | null;
  submittedReview?: MekaReviewFileSubmittedReview;
}

export type MekaReviewTargetType = 'local_p4' | 'psb_remote_p4' | 'psb_remote_git' | 'mcpr_remote_git';

export function isMekaReviewP4TargetType(targetType: MekaReviewTargetType): targetType is 'local_p4' | 'psb_remote_p4' {
  return targetType === 'local_p4' || targetType === 'psb_remote_p4';
}

export function maxSelectedFilesForTarget(targetType: MekaReviewTargetType): number {
  if (targetType === 'mcpr_remote_git') return 128;
  if (targetType === 'psb_remote_p4') return 200;
  return 4096;
}

export type MekaReviewSubmissionMode = 'create' | 'update';

export const MEKA_REVIEW_OPEN_STAGES = [
  'submitted', 'pending_local_check', 'local_checking', 'local_fixing', 'local_check_failed', 'local_check_passed',
  'waiting_related_submissions', 'merge_reviewing', 'merge_review_failed', 'merge_review_passed', 'program_intervention',
  'auto_submitting', 'merge_failed', 'collecting', 'organizing_cl', 'paused_local_limit', 'remote_reviewing',
  'gate_checking', 'remote_fixing', 'paused_remote_manual', 'waiting_human_approval', 'outcome_unknown',
  'local_cleaning', 'paused_cleanup_blocked', 'joint_reviewing', 'joint_review_failed', 'joint_review_passed',
] as const;

export const MEKA_REVIEW_TERMINAL_STAGES = ['completed', 'cancelled'] as const;

export interface MekaReviewOpenTarget {
  runId: string;
  revision: number;
  pipelineStage: typeof MEKA_REVIEW_OPEN_STAGES[number];
  targetType: MekaReviewTargetType;
  repoKey: string;
  updatedAt: number;
  authorizedPaths: string[];
  localCheckAssignee?: MekaReviewLocalCheckAssignee | null;
  changelist?: number;
  reviewId?: string;
  reviewUrl?: string;
  shelfRevision?: string;
  mergeRequestIid?: number;
  mergeRequestUrl?: string;
  sourceBranch?: string;
  targetBranch?: string;
  commitSha?: string;
}

export interface MekaReviewCandidateRepo {
  targetType: MekaReviewTargetType;
  repoKind: MekaReviewRepoKind;
  repoKey: string;
  targetKey: string;
  displayName: string;
  depotRoot?: string | null;
  canonicalDir?: string | null;
  p4Client?: string | null;
  workspaceId?: string | null;
  repositoryId?: string | null;
  remoteProjectId?: string | null;
  rootCheckout?: boolean;
  sourceKind: 'main_session' | 'orca_worker' | 'account_remote_workspace' | 'account_remote_project';
  sessionId: string;
  sourceSessionIds: string[];
  vcsState?: MekaReviewVcsState;
  behindCount?: number | null;
  scanError?: string | null;
  scanErrorCode?: string;
  scanErrorDetails?: StructuredSubmitError;
  branch?: string | null;
  detachedHead?: boolean;
  headSha?: string | null;
  targetBranch?: string | null;
  truncated?: boolean;
  scanWarnings?: string[];
  hasChanges: boolean;
  changedFiles: MekaReviewChangedFile[];
  existingActiveRun?: { runId: string; pipelineStage: string; revision: number; autoMerge?: boolean } | null;
  openReviews?: MekaReviewOpenTarget[];
  openReviewsUnavailable?: boolean;
}

export interface MekaReviewCandidatesResponse {
  projectKey?: string;
  batchId: string | null;
  candidates: MekaReviewCandidateRepo[];
  warnings?: string[];
  remoteScanPending?: boolean;
}

export interface MekaReviewListCandidatesRequest {
  sessionId: string;
  jiraKey?: string;
  refreshRemoteVcs?: boolean;
  requestId?: string;
  deviceId?: string | null;
  scope?: 'all' | 'local' | 'remote';
  extraRemoteProjectIds?: string[];
  filterRemoteProjectId?: string;
}

export interface MekaReviewAddableRepo {
  remoteProjectId: string;
  displayName: string;
  repoKey?: string;
  branch?: string;
  alreadyIncluded: boolean;
  sourceKind: 'account_remote_project';
}

export interface MekaReviewListAddableReposRequest {
  sessionId: string;
  jiraKey?: string;
  requestId?: string;
  deviceId?: string | null;
  extraRemoteProjectIds?: string[];
  ownerApprovalRequested?: boolean;
}

export interface MekaReviewListAddableReposResult {
  supported: boolean;
  items: MekaReviewAddableRepo[];
}

export interface MekaReviewAddRepoRequest extends MekaReviewListAddableReposRequest {
  remoteProjectId: string;
}

export interface MekaReviewAddRepoResponse extends MekaReviewCandidatesResponse {
  remoteProjectId: string;
}

export interface MekaReviewFileDiffRequest {
  requestId?: string;
  sessionId: string;
  targetType: MekaReviewTargetType;
  repoKey: string;
  targetKey: string;
  canonicalDir?: string | null;
  workspaceId?: string | null;
  repositoryId?: string | null;
  remoteProjectId?: string | null;
  filePath: string;
}

export interface MekaReviewFileDiffResponse {
  diff: string;
  truncated?: boolean;
  binary?: boolean;
}

export const MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH = 1000;
export const MEKA_REVIEW_SUMMARY_MAX_LENGTH = 190;
export const MEKA_REVIEW_DESCRIPTION_MAX_LENGTH = 4000;

export interface MekaReviewScopeLockedRepo {
  targetKey: string;
  selectedPaths: string[];
  preserveText?: boolean;
}

export interface MekaReviewScopeAnalyzeRequest {
  requestId?: string;
  sessionId: string;
  jira: Pick<MekaReviewJiraIssue, 'key' | 'summary' | 'status' | 'issueType' | 'description'>;
  analysisHint?: string;
  priorAuthorizedPaths?: string[];
  lockedRepos?: MekaReviewScopeLockedRepo[];
  candidates: MekaReviewCandidateRepo[];
  extraRemoteProjectIds?: string[];
}

export interface MekaReviewScopeRepoSuggestion {
  targetKey: string;
  repoKey: string;
  selectedPaths: string[];
  reason: string;
  suggestedSummary?: string;
  suggestedDetail?: string;
}

export interface MekaReviewScopeAnalyzeResult {
  ok: boolean;
  cancelled?: boolean;
  errorCode?: 'NO_MODEL' | 'TIMEOUT' | 'PARSE_ERROR' | 'ABORTED' | 'FAILED';
  errorMessage?: string;
  errorDetails?: StructuredSubmitError;
  suggestedSummary?: string;
  skippedSubmittedCount?: number;
  repos: MekaReviewScopeRepoSuggestion[];
}

export interface MekaReviewSubmitBatchItem {
  targetType: MekaReviewTargetType;
  repoKey: string;
  targetKey: string;
  sourceKind: MekaReviewCandidateRepo['sourceKind'];
  sessionId: string;
  displayName?: string;
  rootCheckout?: boolean;
  workspaceId?: string | null;
  repositoryId?: string | null;
  remoteProjectId?: string | null;
  selectedPaths: string[];
  allowReopenFromChangelists?: number[];
  submissionMode?: MekaReviewSubmissionMode;
  updateRunId?: string;
  expectedRevision?: number;
  retryP4Registration?: MekaReviewP4RegistrationTarget;
  retryGitRegistration?: MekaReviewGitRegistrationTarget;
  localCheckAssignee?: MekaReviewLocalCheckAssignee | null;
  description?: string;
  submitSummary?: string;
}

export interface MekaReviewP4RegistrationTarget {
  changelistId: string;
  reviewId: string;
  shelfRevision: string;
}

export interface MekaReviewGitRegistrationTarget {
  batchId: string;
  externalReview: {
    mergeRequestIid: number;
    mergeRequestUrl: string;
    sourceBranch: string;
    targetBranch: string;
    commitSha: string;
  };
}

export interface MekaReviewSubmitBatchRequest {
  requestId?: string;
  originSessionId: string;
  deviceId?: string | null;
  jiraKey: string;
  jiraTitle?: string;
  submitSummary?: string;
  reviewers?: string[];
  autoMerge?: boolean;
  revertP4AfterShelve?: boolean;
  extraRemoteProjectIds?: string[];
  ownerApprovalRequested?: boolean;
  items: MekaReviewSubmitBatchItem[];
}

export interface MekaReviewExternalP4Review {
  changelist: number;
  reviewId: string;
  reviewUrl: string;
  shelfRevision?: string;
  depotRoot?: string;
  fileDigests?: Record<string, string>;
  files?: Array<{ path: string; action: 'add' | 'edit' | 'delete'; binary: boolean; digest?: string }>;
  diffStats?: { addedLines: number; deletedLines: number };
}

export type MekaReviewLocalRevertStatus = 'reverted' | 'partial' | 'skipped' | 'failed' | 'kept' | 'reopened';

export interface MekaReviewLocalRevertReceipt {
  status: MekaReviewLocalRevertStatus;
  revertedCount: number;
  skippedFiles?: string[];
  error?: string;
  errorDetails?: StructuredSubmitError;
}

export interface MekaReviewSubmitBatchRunReceipt {
  runId: string;
  repoKey: string;
  targetKey: string;
  attached: boolean;
  updated?: boolean;
  pipelineStage: string;
  displayName?: string;
  targetType?: MekaReviewTargetType;
  repoKind?: MekaReviewRepoKind;
  fileCount?: number;
  files?: string[];
  submitTitle?: string;
  submitSummary?: string;
  remoteRepoAddress?: string;
  changelistId?: string;
  sourceChangelist?: number;
  reviewId?: string;
  reviewUrl?: string;
  branch?: string;
  targetBranch?: string;
  mergeRequestIid?: string;
  mergeRequestUrl?: string;
  commitSha?: string;
  psbRunUrl?: string;
  trackingUrl?: string;
  shelfRevision?: string;
  diagnostics?: Record<string, unknown>;
  publishStatus?: 'created' | 'failed';
  publishError?: string;
  publishErrorDetails?: StructuredSubmitError;
  localRevert?: MekaReviewLocalRevertReceipt;
  staleBaseFiles?: MekaReviewStaleBaseFile[];
  psbStatus?: 'queued' | 'failed';
  psbError?: string;
  psbErrorDetails?: StructuredSubmitError;
  retryP4Registration?: MekaReviewP4RegistrationTarget;
  retryGitRegistration?: MekaReviewGitRegistrationTarget;
}

export interface MekaReviewSubmitBatchResponse {
  batchId: string;
  submitTitle: string;
  jiraKey?: string;
  jiraTitle?: string;
  reviewers?: string[];
  autoMerge?: boolean;
  psbBatchUrl?: string;
  psbStatus?: 'queued' | 'failed';
  psbError?: string;
  psbErrorDetails?: StructuredSubmitError;
  runs: MekaReviewSubmitBatchRunReceipt[];
}

export interface MekaReviewOpenRequestedPayload {
  sessionId?: string | null;
  deviceId?: string | null;
  resolveActiveSession?: boolean;
  source?: string;
}

export interface MekaReviewDiagnosticsRequestedPayload {
  sessionId?: string | null;
  deviceId?: string | null;
  source?: string;
}

export interface MekaReviewAvailabilityResult {
  available: boolean;
  errorDetails?: StructuredSubmitError;
  reason?: string;
  collabAccessMode?: 'free' | 'exclusive';
  addRepoRequiresApproval?: boolean;
  submitRequiresApproval?: boolean;
}

export const MEKA_REVIEW_OWNER_APPROVAL_ERROR_CODES = [
  'MEKA_REVIEW_APPROVAL_REQUIRED',
  'MEKA_REVIEW_APPROVAL_DENIED',
  'MEKA_REVIEW_APPROVAL_TIMEOUT',
  'MEKA_REVIEW_APPROVAL_CANCELLED',
] as const;
export type MekaReviewOwnerApprovalErrorCode = typeof MEKA_REVIEW_OWNER_APPROVAL_ERROR_CODES[number];

export function isMekaReviewOwnerApprovalErrorCode(code: unknown): code is MekaReviewOwnerApprovalErrorCode {
  return MEKA_REVIEW_OWNER_APPROVAL_ERROR_CODES.some(value => value === code);
}

export function createMekaReviewOwnerApprovalError(code: MekaReviewOwnerApprovalErrorCode) {
  return Object.assign(new Error(code), { code });
}

export type MekaReviewRepoApprovalAction = 'list-addable-repos' | 'add-repo';

export interface MekaReviewOwnerApprovalRequest {
  approvalId: string;
  requesterName: string;
  action: MekaReviewRepoApprovalAction | 'submit-batch' | 'share-diagnostic-logs' | 'unshelve-review';
  sessionId: string;
  summary: string;
  expiresAtMs: number;
}

export interface MekaReviewOwnerApprovalDecision {
  approvalId: string;
  approved: boolean;
}

export interface MekaReviewOwnerApprovalDismissed {
  approvalId: string;
}

export interface MekaReviewScanRepoRequest {
  sessionId: string;
  targetType: MekaReviewTargetType;
  repoKey: string;
  targetKey: string;
  canonicalDir?: string | null;
  workspaceId?: string | null;
  repositoryId?: string | null;
  remoteProjectId?: string | null;
  mode?: 'default' | 'reconcile';
  requestId?: string;
  deviceId?: string | null;
}

export interface MekaReviewScanRepoResponse {
  candidate: MekaReviewCandidateRepo;
}

export interface MekaReviewUnshelveRequest {
  sessionId: string;
  runId: string;
  expectedRevision?: number;
  clNumber: number;
  repoKey?: string;
  targetKey?: string;
  requestId?: string;
  deviceId?: string | null;
  ownerApprovalRequested?: boolean;
}

export type MekaReviewUnshelveErrorCode = 'MEKA_REVIEW_P4_UNSHELVE_CONFLICT' | 'MEKA_REVIEW_P4_SHELF_NOT_FOUND' | 'MEKA_REVIEW_P4_CL_NOT_OWNED';

export type MekaReviewUnshelveResult =
  | { ok: true; changelist: number; restoredFiles: string[]; shelvedCount: number }
  | { ok: false; errorCode: MekaReviewUnshelveErrorCode; conflictPaths?: string[] };

export interface MekaReviewSubmitBridge {
  availability: (params: { sessionId: string; deviceId?: string | null }) => Promise<MekaReviewAvailabilityResult>;
  searchJira: (params: { query?: string; projectKey?: string; requestId?: string; deviceId?: string | null; sessionId?: string | null }) => Promise<MekaReviewJiraSearchResponse>;
  listReviewers: (params?: { requestId?: string; deviceId?: string | null; sessionId?: string | null;
    purpose?: 'local_check_assignee' }) => Promise<{ items: MekaReviewReviewerOption[] }>;
  listCandidates: (params: MekaReviewListCandidatesRequest) => Promise<MekaReviewCandidatesResponse>;
  listAddableRepos?: (params: MekaReviewListAddableReposRequest) => Promise<MekaReviewListAddableReposResult>;
  addRepo?: (params: MekaReviewAddRepoRequest) => Promise<MekaReviewAddRepoResponse>;
  scanRepo: (params: MekaReviewScanRepoRequest) => Promise<MekaReviewScanRepoResponse>;
  readFileDiff: (params: MekaReviewFileDiffRequest & { deviceId?: string | null }) => Promise<MekaReviewFileDiffResponse>;
  analyzeScope: (params: MekaReviewScopeAnalyzeRequest & { deviceId?: string | null }) => Promise<MekaReviewScopeAnalyzeResult>;
  cancel: (params: { requestId: string; deviceId?: string | null }) => Promise<{ cancelled: boolean }>;
  submitBatch: (params: MekaReviewSubmitBatchRequest & { deviceId?: string | null }) => Promise<MekaReviewSubmitBatchResponse>;
  onOpenRequested: (callback: (payload: MekaReviewOpenRequestedPayload, ownerStamp?: unknown) => void) => () => void;
  diagnose?: (params?: MekaReviewDiagnosticsRequest) => Promise<MekaReviewDiagnosticsReport>;
  saveDiagnostics?: (params: MekaReviewSaveDiagnosticsRequest) => Promise<MekaReviewSaveDiagnosticsResponse>;
  onDiagnosticsRequested?: (callback: (payload: MekaReviewDiagnosticsRequestedPayload, ownerStamp?: unknown) => void) => () => void;
  onOwnerApprovalRequested?: (callback: (payload: MekaReviewOwnerApprovalRequest) => void) => () => void;
  onOwnerApprovalDismissed?: (callback: (payload: MekaReviewOwnerApprovalDismissed) => void) => () => void;
  respondOwnerApproval?: (decision: MekaReviewOwnerApprovalDecision) => Promise<{ accepted: boolean }>;
}

type DesktopReviewMethods = 'diagnose' | 'saveDiagnostics' | 'onDiagnosticsRequested' | 'listAddableRepos';

export const MEKA_REVIEW_TOAST_VARIANTS = ['info', 'success', 'warning', 'error'] as const;
export type MekaReviewToast = { message: string; variant: typeof MEKA_REVIEW_TOAST_VARIANTS[number] };

export const MEKA_REVIEW_AUTO_REVIEW_SETTINGS_REQUESTED_CHANNEL = 'meka-review-submit:auto-review-settings-requested';
export type MekaAutoReviewSettingsDialogRequest = {
  focus?: import('./meka-automation-readiness.js').MekaAutoReviewSettingsDialogFocus;
};

export type MekaReviewDesktopSubmitBridge = MekaReviewSubmitBridge & Required<Pick<MekaReviewSubmitBridge, DesktopReviewMethods>> & {
  respondAutoReviewQuickSetup?: (response: import('./meka-automation-readiness.js').MekaAutoReviewQuickSetupResponse) => Promise<import('./meka-automation-readiness.js').MekaAutoReviewQuickSetupReply>;
  onAutoReviewQuickSetupRequested?: (callback: (request: import('./meka-automation-readiness.js').MekaAutoReviewQuickSetupRequest, ownerStamp?: unknown) => void) => () => void;
  onAutoReviewQuickSetupDismissed?: (callback: (dismissal: import('./meka-automation-readiness.js').MekaAutoReviewQuickSetupDismissal) => void) => () => void;
  onAutoReviewSettingsRequested?: (callback: (request: MekaAutoReviewSettingsDialogRequest, ownerStamp?: unknown) => void) => () => void;
  unshelveReview: (request: MekaReviewUnshelveRequest) => Promise<MekaReviewUnshelveResult>;
  onToast?: (callback: (payload: MekaReviewToast, ownerStamp?: unknown) => void) => () => void;
  onPersonPickerRequested?: (callback: (request: MekaPersonPickerRequest, ownerStamp?: unknown) => void) => () => void;
  onPersonPickerDismissed?: (callback: (payload: Pick<MekaPersonPickerRequest, 'requestId'>) => void) => () => void;
  respondPersonPicker?: (response: MekaPersonPickerResponse) => Promise<{ handled: boolean }>;
  onReviewActionConfirmRequested?: (callback: (request: MekaReviewActionConfirmRequest, ownerStamp?: unknown) => void) => () => void;
  onReviewActionConfirmDismissed?: (callback: (payload: MekaReviewActionConfirmDismissal) => void) => () => void;
  respondReviewActionConfirm?: (response: MekaReviewActionConfirmResponse) => Promise<{ handled: boolean }>;
  fetchMergePreview?: (request: { requestId: string; refresh?: boolean }) => Promise<MekaReviewMergePreview>;
  submitReviewAction?: (request: MekaReviewActionConfirmResponse) => Promise<MekaReviewActionSubmissionReply>;
  onJiraContextRequested?: (callback: (request: MekaReviewJiraContextRequest, ownerStamp?: unknown) => void) => () => void;
  loadJiraContext?: (requestId: string) => Promise<MekaReviewJiraContext>;
  saveJiraContext?: (requestId: string, selectedKeys: string[], options?: { reason?: string }) => Promise<MekaReviewJiraContextResult>;
  cancelJiraContext?: (requestId: string) => Promise<MekaReviewJiraContextResult>;
  fetchFileDiff?: (request: { requestId: string; runId: string; path: string }) => Promise<MekaReviewFileDiffResponse>;
};

export function resolveMekaReviewRepoKind(
  targetType: MekaReviewTargetType,
  rootCheckout?: boolean,
): MekaReviewRepoKind {
  if (isMekaReviewP4TargetType(targetType)) return 'p4';
  return rootCheckout ? 'git_root' : 'git_submodule';
}

export function mekaReviewSingleLine(value?: string | null): string {
  return (value ?? '').toWellFormed().replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

export function formatMekaReviewTitle(input: {
  jiraKey?: string | null;
  jiraTitle?: string | null;
  submitSummary?: string | null;
  description?: string | null;
  fallbackEmpty?: string;
}): string {
  const jiraKey = mekaReviewSingleLine(input.jiraKey);
  const jiraTitle = mekaReviewSingleLine(input.jiraTitle);
  const submitSummary = mekaReviewSingleLine(input.submitSummary);
  let description = mekaReviewSingleLine(input.description);
  if (jiraKey) {
    const escapedKey = jiraKey.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
    const prefix = new RegExp('^(?:\\[' + escapedKey + '\\]|' + escapedKey + '(?![\\w-]))[ :：–—-]*', 'iu');
    description = description.replace(prefix, '');
  }
  const detail = jiraTitle && submitSummary
    ? jiraTitle + (jiraTitle.endsWith('。') ? '' : '。') + submitSummary
    : jiraTitle || submitSummary || description;
  return [jiraKey, detail].filter(Boolean).join(' ') || mekaReviewSingleLine(input.fallbackEmpty);
}
