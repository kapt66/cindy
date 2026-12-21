import { toStructuredSubmitError, type StructuredSubmitError } from '../../shared/meka-submit-error.js';
import path from 'node:path';
import { z } from 'zod';
import type { GhostPsbWorkspaceBinding } from '@cindy/plugin-protocol';
import { MEKA_REVIEW_CONFIRM_ACTIONS, MEKA_REVIEW_CONFIRM_REASON_MAX_LENGTH, MEKA_REVIEW_JIRA_CONTEXT_MODES, MEKA_REVIEW_MERGE_ACTIONS,
  MEKA_REVIEW_TOAST_VARIANTS, MEKA_PERSON_PICKER_PREFILL_MAX, type MekaPersonPickerOptions, type MekaPersonPickerResult,
  type MekaReviewActionConfirmOptions, type MekaReviewActionConfirmResult, type MekaReviewChangedFile,
  type MekaReviewJiraContextOptions, type MekaReviewJiraContextResult, type MekaReviewToast } from '../../shared/meka-review-submit.js';
import type { MekaReviewDiagnosticsReport, MekaReviewDiagnosticsRequest } from '../../shared/meka-review-diagnostics.js';
import type { MekaAutoReviewEnableResult, MekaAutoReviewPanelReadiness, MekaAutoReviewSessionOpenResult,
  MekaAutoReviewSettingsDialogFocus, MekaAutoReviewSettingsFocus } from '../../shared/meka-automation-readiness.js';
import { mekaReviewMergeOptionsEditorSchema, mekaReviewMergePreviewTargetSchema, mekaReviewSubmitTargetSchema } from './mekaReviewActionConfirmBridge.js';
import { isIpcError, type MekaReviewErrorCode } from '../../shared/ipc-errors.js';
import type { McprReviewSnapshot } from '../meka-psb/mcprReviewProvider.js';
import { mekaValidationIssues } from '../meka-psb/mekaAutoReviewPsbClient.js';
import { P4CliDiagnostic } from '../meka-p4-host/p4CliDiscovery.js';
import {
  bindWorkspace, containsPath, createP4AtomicRunner, detectDigestDrift, evaluateAutoFixGuards, guardFileSchema, guardPolicySchema,
  relativeFile, workspaceDigests, workspaceDirectory,
  type ExecP4, type FileDigests, type GuardFile, type GuardPolicy, type P4CliProfile,
  type P4ReviewBinding, type WorkspaceFiles,
} from '../meka-p4-host/index.js';

export interface MekaP4Authorization {
  pluginId: string; workspaceRoot: string; isCurrent(): boolean; signal?: AbortSignal;
  boundDirectory?: string; inspectPaths?: string[];
  review?: P4ReviewBinding;
  expectedCleanupDigests?: FileDigests;
  checks?: MekaP4CheckBinding;
  revalidate?: () => Promise<void>;
  revalidateWrite?: () => Promise<void>;
  cli?: P4CliProfile;
}
export interface MekaP4CheckBinding {
  baseline: { files: GuardFile[]; fileDigests: FileDigests };
  authorizedPaths?: string[];
  guardPolicy?: GuardPolicy;
  captureChanges(input: { directory: string; isCurrent(): boolean; signal?: AbortSignal }): Promise<{
    files: GuardFile[]; fileDigests: FileDigests; diffText: string; selectedFiles?: GuardFile[];
  }>;
}
export interface MekaP4SlotDeps {
  legacyLocalCheckCompatibility?: boolean;
  openSettings?(action: 'open_plugin_settings' | 'open_model_settings'): boolean;
  inspectAutoReviewReadiness?(nudge?: boolean): Promise<MekaAutoReviewPanelReadiness | null>;
  enableAutoReview?(): Promise<MekaAutoReviewEnableResult | null>;
  configureAutoReview?(): Promise<MekaAutoReviewEnableResult | null>;
  openAutoReviewQuickSetup?(readiness: MekaAutoReviewPanelReadiness): Promise<MekaAutoReviewEnableResult | null>;
  openAutoReviewSettings?(focus: MekaAutoReviewSettingsFocus): boolean;
  openAutoReviewSettingsDialog?(focus?: MekaAutoReviewSettingsDialogFocus): boolean;
  openAutoReviewSession?(sessionId: string): Promise<MekaAutoReviewSessionOpenResult>;
  consumeAutoReviewUserGesture?(): boolean;
  showToast?(toast: MekaReviewToast): boolean;
  authorize(ghostId: string, callId: string | undefined, request: MekaP4WorkspaceRequest): Promise<MekaP4Authorization | null>;
  readSessionBinding?(sessionId: string, callId?: string): Promise<MekaP4SessionBinding | null>;
  readFocusedSession?(): Promise<MekaP4FocusedSession | null>;
  readReviewOriginCapability?(sessionId: string, callId?: string): Promise<{ sessionId: string; canStartReview: boolean } | null>;
  readReviewRunBinding?(runId: string): Promise<MekaP4ReviewRunBinding | null>;
  repushMcprReview?(input: Extract<MekaP4HostRequest, { action: 'repush_mcpr_review' }>): Promise<{
    externalReview: { mergeRequestIid: number; mergeRequestUrl: string; sourceBranch: string; targetBranch: string; commitSha: string };
    snapshot?: McprReviewSnapshot;
  } | null>;
  collectCandidateWorkspaces?(sessionId: string): Promise<MekaP4CandidateWorkspaces | null>;
  scanCandidateChanges?(sessionId: string, directories: string[]): Promise<MekaP4CandidateChanges | null>;
  openReviewDialog?(sessionId?: string): Promise<boolean>;
  pickPerson?(input: MekaPersonPickerOptions): Promise<MekaPersonPickerResult | null>;
  confirmReviewAction?(input: MekaReviewActionConfirmOptions): Promise<MekaReviewActionConfirmResult | null>;
  selectJiraReviewContext?(input: MekaReviewJiraContextOptions): Promise<MekaReviewJiraContextResult>;
  diagnoseReview?(input: MekaReviewDiagnosticsRequest, pluginSnapshot?: MekaReviewPluginSnapshot): Promise<MekaReviewAgentDiagnostics | null>;
  openReviewDiagnostics?(sessionId?: string): Promise<boolean>;
  acceptDiagnosticsSnapshot?(requestId: string, snapshot: MekaReviewPluginSnapshot): boolean;
  execP4?: ExecP4;
  cli?: P4CliProfile;
}
export interface MekaP4SessionBinding {
  sessionId: string;
  workingDir?: string;
  psbWorkspace?: GhostPsbWorkspaceBinding;
}
export interface MekaP4ReviewRunBinding {
  runId: string;
  sessionId: string;
  workingDir: string;
  deviceId: string;
}
export interface MekaP4FocusedSession {
  sessionId: string | null;
  title?: string;
  workingDir?: string;
  isPsbRemote?: boolean;
}
interface MekaP4CandidateSource {
  sourceKind: 'main_session' | 'orca_worker';
  sessionId: string;
  sourceSessionIds: string[];
  title?: string;
  workerLabel?: string;
}
export type MekaReviewOriginScope =
  | { kind: 'local_session' }
  | { kind: 'remote_workspace'; psbSessionId: string; workspaceId: string }
  | { kind: 'remote_project'; psbSessionId: string; remoteProjectId: string }
  | { kind: 'remote_mcpr_project'; remoteProjectId: string };

export interface MekaP4CandidateWorkspaces {
  originSessionId: string;
  originScope: MekaReviewOriginScope;
  deviceId: string;
  localCandidates: Array<MekaP4CandidateSource & { canonicalDir: string }>;
  linkedRemoteWorkspaces: Array<MekaP4CandidateSource & { psbSessionId: string; workspaceId: string }>;
  linkedRemoteProjects?: Array<MekaP4CandidateSource & { remoteProjectId: string; psbSessionId?: string }>;
  linkedMcprProjects?: Array<MekaP4CandidateSource & { remoteProjectId: string }>;
}
export interface MekaP4CandidateChanges {
  originSessionId: string;
  results: Array<{
    directory: string;
    hasChanges: boolean;
    p4Client?: string;
    p4DepotRoot?: string;
    files: Array<Omit<MekaReviewChangedFile, 'binary' | 'changelist'> & { isBinary: boolean; changelist?: string | number | null }>;
    warnings?: string[];
    error?: string;
  }>;
}
const runId = z.string().min(1).max(128).refine(value => !/[\s\p{Cc}]/u.test(value));
const callId = z.string().min(1).max(128).refine(value => !/[\s\p{Cc}]/u.test(value)).optional();
const envelope = { directory: z.string().min(1), callId, runId: runId.optional() };
const file = z.string().max(4096).refine(value => { try { relativeFile(value); return true; } catch { return false; } });
const digests = z.record(file, z.string().regex(/^[0-9a-f]{64}$/u).nullable());
const updateSource = {
  source: z.enum(['manual', 'local_fix']).optional(),
  leaseToken: z.string().min(1).max(256).regex(/^[^\s\p{Cc}]+$/u).optional(),
  expectedDigests: digests.optional(),
};
const paths = z.array(file).min(1).max(4096);
const cl = z.number().int().positive();
const reopenChangelists = z.array(cl).max(4096);
const sessionId = z.string().min(1).max(200).refine(value => !/[\s\p{Cc}]/u.test(value));
const dialogLabel = z.string().trim().min(1).max(160).regex(/^[^\p{Cc}]+$/u);
const pickerLabel = dialogLabel.optional();
const reviewTitle = z.string().trim().min(1).max(512);
const diagnosticText = z.string().max(512).nullish();
const reviewTargetType = z.enum(['local_p4', 'psb_remote_git', 'mcpr_remote_git']);
const pluginSnapshot = z.object({
  collectedAt: diagnosticText, pluginVersion: diagnosticText, endpoint: diagnosticText,
  polling: z.object({ active: z.boolean().optional(), lastTickAt: diagnosticText, lastError: diagnosticText,
    consecutiveFailures: z.number().int().nonnegative().optional(),
  }).optional(),
  ownedRunsCount: z.number().int().nonnegative().optional(),
  activeRuns: z.array(z.object({ runId: diagnosticText, jiraKey: diagnosticText, repoKey: diagnosticText,
    pipelineStage: diagnosticText, riskLevel: diagnosticText, autoMerge: z.boolean().optional(), pauseReason: diagnosticText,
    activeLeaseOwner: diagnosticText, localJournalStage: diagnosticText,
  })).max(256).optional(),
  recentEvents: z.array(z.object({ ts: diagnosticText, kind: diagnosticText, ok: z.boolean(), message: diagnosticText,
    runId: diagnosticText, jiraKey: diagnosticText, stage: diagnosticText,
  })).max(60).optional(),
});
export type MekaReviewPluginSnapshot = z.infer<typeof pluginSnapshot>;
type MekaReviewAgentDiagnostics = Pick<MekaReviewDiagnosticsReport, 'schemaVersion' | 'scope' | 'timedOut' | 'bottlenecks' | 'markdown'> & {
  sections: Partial<Record<keyof MekaReviewDiagnosticsReport['sections'], { status: string; durationMs: number }>>;
};

const requestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('capabilities') }),
  z.strictObject({ action: z.literal('show_toast'), message: z.string().max(200).trim().min(1), variant: z.enum(MEKA_REVIEW_TOAST_VARIANTS), callId }),
  z.strictObject({ action: z.literal('inspect_managed_automation'), managedKey: z.literal('local_check'), callId }),
  z.strictObject({ action: z.literal('ensure_managed_automation'), managedKey: z.literal('local_check'), syncDefaultModel: z.boolean().optional(), callId }),
  z.strictObject({ action: z.literal('toggle_managed_automation'), managedKey: z.literal('local_check'), enabled: z.boolean(), callId }),
  z.strictObject({ action: z.literal('open_managed_automation_runs'), managedKey: z.literal('local_check'), callId }),
  z.strictObject({ action: z.literal('open_plugin_settings'), managedKey: z.literal('local_check').optional(), callId }),
  z.strictObject({ action: z.literal('open_model_settings'), managedKey: z.literal('local_check').optional(), callId }),
  z.strictObject({ action: z.literal('inspect_auto_review_readiness'), nudge: z.literal(true).optional(), callId }),
  z.strictObject({ action: z.literal('enable_auto_review'), callId }),
  z.strictObject({ action: z.literal('configure_auto_review'), callId }),
  z.strictObject({ action: z.literal('select_jira_review_context'), runId, claimIfUnassigned: z.boolean().optional(),
    takeoverAssignee: z.boolean().optional(), resumeIfPaused: z.boolean().optional(),
    mode: z.enum(MEKA_REVIEW_JIRA_CONTEXT_MODES).optional(), expectedRevision: z.int().positive().optional(),
    titleHint: reviewTitle.optional(),
    jiraKeyHint: z.string().max(80).regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/iu).optional() }),
  z.strictObject({ action: z.literal('open_auto_review_settings'), focus: z.enum(['enable', 'model']), callId }),
  z.strictObject({ action: z.literal('open_auto_review_settings_dialog'), focus: z.enum(['enable', 'model', 'concurrency']).optional(), callId }),
  z.strictObject({ action: z.literal('open_auto_review_session'), sessionId }),
  z.strictObject({ action: z.literal('list_local_check_executions'), managedKey: z.literal('local_check'), callId }),
  z.strictObject({ action: z.literal('open_local_check_session'), managedKey: z.literal('local_check'), sessionId, callId }),
  z.strictObject({ action: z.literal('stop_local_check_session'), managedKey: z.literal('local_check'), reviewRunId: runId, sessionId, callId }),
  z.strictObject({ action: z.literal('focused_session') }),
  z.strictObject({ action: z.literal('review_origin_capability'), sessionId, callId }),
  z.strictObject({ action: z.literal('review_run_binding'), runId }),
  z.strictObject({ ...updateSource, action: z.literal('repush_mcpr_review'), runId, expectedRevision: z.number().int().positive().safe(),
    message: z.string().trim().min(1).max(4096).optional(), description: z.string().max(1000).optional() }),
  z.strictObject({ action: z.literal('session_binding'), sessionId, callId }),
  z.strictObject({ action: z.literal('collect_candidate_workspaces'), sessionId }),
  z.strictObject({ action: z.literal('open_review_dialog'), sessionId: sessionId.optional() }),
  z.strictObject({ action: z.literal('pick_person'), mode: z.enum(['single', 'multiple']).optional(),
    title: pickerLabel, searchPlaceholder: pickerLabel, confirmLabel: pickerLabel,
    selectedEmails: z.array(z.string().trim().toLowerCase()).transform(emails => [...new Set(emails.filter(Boolean))])
      .pipe(z.array(z.email().max(254)).max(MEKA_PERSON_PICKER_PREFILL_MAX)).optional(),
    currentEmail: z.email().max(254).nullish(), sessionId: sessionId.optional(), discipline: z.enum(['program', 'all']).optional() }),
  z.strictObject({ action: z.literal('confirm_review_action'), reviewAction: z.enum(MEKA_REVIEW_CONFIRM_ACTIONS),
    actionMode: z.literal('reassign').optional(),
    reviewTitle, jiraKey: pickerLabel, title: dialogLabel, description: z.string().trim().min(1).max(4096),
    confirmLabel: dialogLabel, cancelLabel: pickerLabel, tone: z.enum(['primary', 'warning', 'danger']).optional(),
    reason: z.strictObject({ visible: z.boolean(), required: z.boolean(), label: pickerLabel, placeholder: pickerLabel,
      maxLength: z.number().int().min(1).max(MEKA_REVIEW_CONFIRM_REASON_MAX_LENGTH).optional(),
    }).refine(reason => reason.visible || !reason.required).optional(),
    assigneePicker: z.strictObject({ required: z.boolean(), label: pickerLabel, placeholder: pickerLabel,
      pickerTitle: pickerLabel, pickerConfirmLabel: pickerLabel, discipline: z.enum(['program', 'all']).optional(),
      currentEmail: z.email().max(254).nullish(), currentName: z.string().trim().max(512).regex(/^[^\p{Cc}]*$/u).nullish(),
      preselectCurrent: z.boolean().optional(),
    }).optional(),
    affectedRuns: z.array(z.strictObject({ runId, jiraKey: pickerLabel, displayTitle: reviewTitle, stageLabel: dialogLabel,
      effectLabel: pickerLabel })).max(256).optional(),
    affectedRunsHeading: pickerLabel,
    detachConfirm: z.strictObject({ required: z.boolean(), label: z.string().trim().min(1).max(512) }).optional(),
    upstreamCloseOption: z.strictObject({ defaultChecked: z.boolean(), targetType: reviewTargetType.optional(),
      reviewRef: z.string().trim().min(1).max(256).regex(/^[^\p{Cc}\p{Cf}]+$/u).optional() }).optional(),
    mergeOptionsEditor: mekaReviewMergeOptionsEditorSchema.optional(),
    mergePreviewTarget: mekaReviewMergePreviewTargetSchema.optional(),
    submitTarget: mekaReviewSubmitTargetSchema.optional(),
    deadlineAt: z.int().positive().optional(),
    sessionId: sessionId.optional(), callId }).refine(input => !input.upstreamCloseOption || input.reviewAction === 'cancel')
    .refine(input => !input.mergePreviewTarget ||
      (MEKA_REVIEW_MERGE_ACTIONS.some(action => action === input.reviewAction) &&
        (!input.submitTarget || (input.submitTarget.runId === input.mergePreviewTarget.runId &&
          input.submitTarget.expectedRevision === input.mergePreviewTarget.expectedRevision)))),
  z.strictObject({ action: z.literal('diagnose_review'), sessionId: sessionId.optional(),
    runId: z.string().max(128).regex(/^[A-Za-z0-9_:-]+$/u).optional(),
    jiraKey: z.string().max(80).regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/iu).optional(), includeLogs: z.boolean().optional(), pluginSnapshot: pluginSnapshot.optional() }),
  z.strictObject({ action: z.literal('open_review_diagnostics'), sessionId: sessionId.optional() }),
  z.strictObject({ action: z.literal('diagnostics_snapshot_reply'), requestId: z.uuid(), pluginSnapshot }),
  z.strictObject({ action: z.literal('scan_candidate_changes'), sessionId,
    directories: z.array(z.string().min(1).max(4096).refine(value => !/\p{Cc}/u.test(value))).max(16) }),
  z.strictObject({ ...envelope, action: z.literal('inspect_workspace'), paths: paths.optional(), includeDiff: z.boolean().optional() }),
  z.strictObject({ ...envelope, ...updateSource, action: z.literal('prepare_cl'), jiraKey: z.string(), description: z.string().max(16384), paths,
    allowReopenFromChangelists: reopenChangelists.optional(), reuseChangelist: cl.optional() }),
  z.strictObject({ ...envelope, ...updateSource, action: z.literal('shelve_for_review'), changelist: cl, replaceShelf: z.boolean().optional(),
    ensureSwarmReview: z.boolean().optional(), existingReviewId: z.string().max(16).regex(/^[1-9]\d*$/u).optional(),
    reviewDescription: z.string().max(16384).optional(), swarmReviewers: z.array(z.string().min(1).max(128).regex(/^[^\s\p{Cc}]+$/u)).max(20).optional() }),
  z.strictObject({ ...envelope, action: z.literal('cleanup_after_submit'), changelist: cl, submittedChangelist: cl,
    expectedDigests: z.record(file, z.string().regex(/^[0-9a-f]{64}$/).nullable()) }),
  z.strictObject({ ...envelope, action: z.literal('local_check'), directory: envelope.directory.optional(),
    originSessionId: sessionId.optional(),
    targetType: z.enum(['local_p4', 'local_git', 'mcpr_remote_git', 'psb_remote_git']).optional(),
    leaseToken: updateSource.leaseToken, files: z.array(guardFileSchema.pick({ action: true, filetype: true }).extend({ path: file })).max(4096).optional(),
    policy: z.strictObject({
      policyRevision: z.string().trim().min(1), asciiPaths: z.boolean().optional(),
      allowedPathPrefixes: z.array(z.string()).optional(), maxFileBytes: z.number().int().nonnegative().optional(),
      encoding: z.literal('utf-8').optional(), protectedPaths: z.array(z.string()).optional(),
      checkerIds: z.array(z.string().min(1)).optional(),
    }).optional() }),
  z.strictObject({ ...envelope, action: z.literal('evaluate_guards'), authorizedPaths: paths.optional(), currentFiles: z.array(guardFileSchema.extend({ path: file })).max(4096).optional(),
    diffText: z.string().max(8 * 1024 * 1024).optional(), policy: guardPolicySchema.optional() }),
]);
export type MekaP4HostRequest = z.infer<typeof requestSchema>;
type MekaP4WorkspaceRequest = Exclude<MekaP4HostRequest, {
  action: 'session_binding' | 'focused_session' | 'review_origin_capability' | 'review_run_binding' | 'collect_candidate_workspaces' | 'scan_candidate_changes' | 'open_review_dialog' |
    'diagnose_review' | 'open_review_diagnostics' | 'diagnostics_snapshot_reply' | 'repush_mcpr_review' | 'pick_person' |
    'capabilities' | 'show_toast' | 'confirm_review_action' | 'inspect_managed_automation' | 'ensure_managed_automation' |
    'toggle_managed_automation' | 'open_managed_automation_runs' | 'list_local_check_executions' | 'open_local_check_session' |
    'stop_local_check_session' | 'open_plugin_settings' | 'open_model_settings' | 'local_check' |
    'inspect_auto_review_readiness' | 'enable_auto_review' | 'configure_auto_review' | 'open_auto_review_settings' |
    'open_auto_review_settings_dialog' | 'open_auto_review_session' | 'select_jira_review_context';
}>;
const failure = (code: 'INVALID_REQUEST' | 'PERMISSION_DENIED' | 'NOT_FOUND' | 'CANCELLED' | 'P4_FAILED' | 'MEKA_REVIEW_UNAVAILABLE', message: string) =>
  ({ ok: false as const, code, message });

const originFailure = (error: unknown, summary: string, stage: StructuredSubmitError['stage'] = 'discover') => {
  const code = isIpcError(error) && error.code === 'MEKA_REVIEW_UNAVAILABLE' ? error.code : 'P4_FAILED';
  const details = toStructuredSubmitError(error, { code, layer: 'host_ipc', stage, summary });
  return { ...failure(code, details.summary), details };
};

export function mekaReviewP4ErrorCode(error: P4CliDiagnostic): MekaReviewErrorCode {
  switch (error.code) {
    case 'P4_CROSS_CL_CONFLICT': return 'MEKA_REVIEW_P4_CROSS_CL_CONFLICT';
    case 'P4_INCOMPLETE_MOVE_PAIR': return 'MEKA_REVIEW_P4_INCOMPLETE_MOVE_PAIR';
    case 'P4_FILE_LOCKED':
    case 'P4_UNRESOLVED_CONFLICT': return 'MEKA_REVIEW_P4_LOCKED_OR_CONFLICT';
    case 'P4_AUTH_REQUIRED': return 'MEKA_REVIEW_AUTH_REQUIRED';
    case 'P4_TIMEOUT': return 'MEKA_REVIEW_TIMEOUT';
    default: return 'MEKA_REVIEW_P4_DIAGNOSTIC';
  }
}

function checkInventory(files: GuardFile[], digests: FileDigests) {
  const byPath = new Map<string, GuardFile>();
  for (const file of files) {
    const name = relativeFile(file.path);
    if (name !== file.path || byPath.has(name) || !Object.hasOwn(digests, name)) {
      throw new Error('Incomplete host review file inventory: ' + name);
    }
    if ((digests[name] === null) !== file.action.endsWith('delete')) {
      throw new Error('P4 file action does not match captured file presence: ' + name + ' (' + file.action + ')');
    }
    byPath.set(name, file);
  }
  if (byPath.size !== Object.keys(digests).length) throw new Error('Unexpected digest in host review file inventory');
  return byPath;
}
async function boundGuards(checks: MekaP4CheckBinding, workspace: WorkspaceFiles,
  root: string, isCurrent: () => boolean, signal?: AbortSignal) {
  const directory = workspace.root;
  if (directory !== root) throw new Error('Review checks must include the full authorized workspace');
  const baseline = checkInventory(checks.baseline.files, checks.baseline.fileDigests);
  if (!baseline.size) throw new Error('A host-bound review baseline is required');
  const snapshot = await checks.captureChanges({ directory, isCurrent, signal });
  if (!isCurrent()) throw new Error('Workspace authorization expired');
  const current = checkInventory(snapshot.files, snapshot.fileDigests);
  const paths = [...current.keys()];
  if ([...baseline.keys()].some(name => !current.has(name)) ||
    detectDigestDrift(snapshot.fileDigests, await workspaceDigests(workspace, paths)).length) {
    throw new Error('Incomplete or stale host review evidence');
  }

  const drift = new Set(detectDigestDrift(checks.baseline.fileDigests, snapshot.fileDigests));
  const changed = snapshot.files.filter(f => {
    const old = baseline.get(f.path);
    return drift.has(f.path) || !old || f.action !== old.action || f.filetype !== old.filetype ||
      f.isBinary !== old.isBinary || f.isExclusiveLock !== old.isExclusiveLock;
  }).map(f => ({ ...f, isBinary: f.isBinary || !!baseline.get(f.path)?.isBinary,
    isExclusiveLock: f.isExclusiveLock || !!baseline.get(f.path)?.isExclusiveLock }));
  const result = evaluateAutoFixGuards({ authorizedPaths: checks.authorizedPaths ?? [...baseline.keys()], currentFiles: changed, diffText: snapshot.diffText,
    policy: checks.guardPolicy, requiredDiffPaths: changed.filter(f => drift.has(f.path) && !f.isBinary && !f.isExclusiveLock &&
      !(snapshot.fileDigests[f.path] === null || (!baseline.has(f.path) && snapshot.fileDigests[f.path] === EMPTY_DIGEST))).map(f => f.path) });
  const selected = snapshot.selectedFiles ?? snapshot.files;
  return { result, checkedDigests: Object.fromEntries(selected.map(f => [f.path, snapshot.fileDigests[f.path]])) };
}
const EMPTY_DIGEST = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const retiredLocalCheck = {
  ok: false,
  error: 'LEGACY_LOCAL_CHECK_RETIRED',
  message: '旧版托管本地初检已下线，请前往「设置 → Meka 助理 → AI 自动审查」管理新版自动审查。',
} as const;

export async function handleMekaP4HostRequest(deps: MekaP4SlotDeps, ghostId: string, payload: unknown) {
  const parsed = requestSchema.safeParse(payload);
  if (!parsed.success) return failure('INVALID_REQUEST', `Invalid P4 host request · ${mekaValidationIssues(parsed.error.issues)}`);
  const request = parsed.data;
  const canControlAutoReview = !!deps.consumeAutoReviewUserGesture;
  if (request.action === 'capabilities') {
    const actions = [
      ...(deps.openSettings ? ['open_plugin_settings', 'open_model_settings'] as const : []),
      ...(deps.showToast ? ['show_toast'] as const : []),
      ...(deps.inspectAutoReviewReadiness ? ['inspect_auto_review_readiness'] as const : []),
      ...(canControlAutoReview && deps.enableAutoReview ? ['enable_auto_review'] as const : []),
      ...(canControlAutoReview && deps.configureAutoReview ? ['configure_auto_review'] as const : []),
      ...(canControlAutoReview && deps.openAutoReviewSettings ? ['open_auto_review_settings'] as const : []),
      ...(canControlAutoReview && deps.openAutoReviewSettingsDialog ? ['open_auto_review_settings_dialog'] as const : []),
      ...(deps.openAutoReviewSession ? ['open_auto_review_session'] as const : []),
      ...(deps.confirmReviewAction ? ['confirm_review_action'] as const : []),
      ...(deps.selectJiraReviewContext ? ['select_jira_review_context'] as const : [])];
    return { ok: true as const, result: { actions } };
  }
  if (request.action === 'show_toast') {
    if (request.callId !== undefined || !deps.showToast) return failure('PERMISSION_DENIED', 'Toast requires the Meka workspace panel');
    return deps.showToast({ message: request.message, variant: request.variant })
      ? { ok: true as const, result: { shown: true as const } }
      : failure('MEKA_REVIEW_UNAVAILABLE', 'The desktop window is unavailable');
  }
  if (request.action === 'select_jira_review_context') {
    if (!deps.selectJiraReviewContext) return failure('PERMISSION_DENIED', 'Jira review scope selection requires the Meka workspace panel');
    const { action: _, ...input } = request;
    try {
      return { ok: true as const, result: await deps.selectJiraReviewContext(input) };
    } catch (error) {
      return originFailure(error, 'Unable to open Jira review scope selection');
    }
  }
  if (request.action === 'open_plugin_settings' || request.action === 'open_model_settings') {
    if (!deps.openSettings || request.callId !== undefined) return failure('PERMISSION_DENIED', 'Settings require the Meka workspace panel');
    return deps.openSettings(request.action) ? { ok: true as const, result: { opened: true as const } }
      : failure('PERMISSION_DENIED', 'Settings require a panel click and an available window');
  }
  if (request.action === 'inspect_auto_review_readiness') {
    if (request.callId !== undefined || !deps.inspectAutoReviewReadiness)
      return failure('PERMISSION_DENIED', 'Automation readiness requires the Meka workspace panel');
    const result = await (request.nudge ? deps.inspectAutoReviewReadiness(true) : deps.inspectAutoReviewReadiness());
    return result ? { ok: true as const, result } : failure('PERMISSION_DENIED', 'Automation readiness authorization expired');
  }
  if (request.action === 'enable_auto_review' || request.action === 'configure_auto_review') {
    const configure = request.action === 'configure_auto_review';
    const activate = configure ? deps.configureAutoReview : deps.enableAutoReview;
    if (request.callId !== undefined || !activate || !deps.consumeAutoReviewUserGesture?.())
      return failure('PERMISSION_DENIED', 'Enabling automation requires a Meka workspace panel click');
    let result = await activate();
    if (!configure && result?.status === 'model_unavailable' && deps.openAutoReviewQuickSetup)
      result = await deps.openAutoReviewQuickSetup(result.readiness);
    if (!result) return failure('PERMISSION_DENIED', 'Automation activation authorization expired');
    if (result.status === 'model_unavailable' || result.status === 'unavailable') {
      return failure('MEKA_REVIEW_UNAVAILABLE', [result.reason, result.lastErrorDetail].filter(Boolean).join(' · ') || 'Automation is unavailable');
    }
    return { ok: true as const, result };
  }
  if (request.action === 'open_auto_review_settings') {
    if (request.callId !== undefined || !deps.openAutoReviewSettings || !deps.consumeAutoReviewUserGesture?.())
      return failure('PERMISSION_DENIED', 'Automation settings require a Meka workspace panel click');
    return deps.openAutoReviewSettings(request.focus) ? { ok: true as const, result: { opened: true as const } }
      : failure('MEKA_REVIEW_UNAVAILABLE', 'The desktop settings window is unavailable');
  }
  if (request.action === 'open_auto_review_settings_dialog') {
    if (request.callId !== undefined || !deps.openAutoReviewSettingsDialog || !deps.consumeAutoReviewUserGesture?.())
      return failure('PERMISSION_DENIED', 'Automation settings dialog requires a Meka workspace panel click');
    return deps.openAutoReviewSettingsDialog(request.focus) ? { ok: true as const, result: { opened: true as const } }
      : failure('MEKA_REVIEW_UNAVAILABLE', 'The desktop window is unavailable');
  }
  if (request.action === 'open_auto_review_session') {
    if (!deps.openAutoReviewSession) return failure('PERMISSION_DENIED', 'Opening an auto-review conversation requires the Meka workspace panel');
    try {
      const result = await deps.openAutoReviewSession(request.sessionId);
      if (result === 'opened') return { ok: true as const, result: { opened: true as const } };
      if (result === 'not_found') return failure('NOT_FOUND', '该自动审查对话已在本地删除，无法打开。');
      return failure('PERMISSION_DENIED', '当前账号的自动审查记录中找不到此对话，请刷新看板后重试。');
    } catch (error) {
      return originFailure(error, 'Unable to open the auto-review conversation');
    }
  }
  switch (request.action) {
    case 'inspect_managed_automation':
      return deps.legacyLocalCheckCompatibility
        ? { ok: true as const, result: { status: 'disabled' as const, deprecated: true, replacedBy: 'builtin_auto_review', issues: [], recentRuns: [] } }
        : failure('PERMISSION_DENIED', 'Local check controls require the Meka workspace panel');
    case 'list_local_check_executions':
      return deps.legacyLocalCheckCompatibility
        ? { ok: true as const, result: { executions: [], deprecated: true } }
        : failure('PERMISSION_DENIED', 'Local check controls require the Meka workspace panel');
    case 'ensure_managed_automation':
    case 'toggle_managed_automation':
    case 'open_managed_automation_runs':
    case 'open_local_check_session':
    case 'stop_local_check_session':
    case 'local_check':
      return deps.legacyLocalCheckCompatibility ? retiredLocalCheck
        : failure('PERMISSION_DENIED', 'Local check controls require the Meka workspace panel');
  }
  const cancelled = () => failure('CANCELLED', 'Workspace authorization expired');
  const updatesReview = request.action === 'prepare_cl' || request.action === 'shelve_for_review' || request.action === 'repush_mcpr_review';
  if (updatesReview && request.source === 'local_fix') {
    return deps.legacyLocalCheckCompatibility ? retiredLocalCheck
      : failure('PERMISSION_DENIED', 'Local check controls require the Meka workspace panel');
  }
  if (updatesReview && (request.leaseToken !== undefined || request.expectedDigests !== undefined)) {
    return failure('INVALID_REQUEST', 'Legacy repair evidence is not accepted for manual review updates');
  }
  if (request.action === 'diagnose_review' || request.action === 'open_review_diagnostics' || request.action === 'diagnostics_snapshot_reply') {
    try {
      if (request.action === 'diagnose_review' && deps.diagnoseReview) {
        const { action: _action, pluginSnapshot, ...input } = request;
        const result = await deps.diagnoseReview(input, pluginSnapshot);
        if (result) return { ok: true as const, result };
      }
      if (request.action === 'open_review_diagnostics' && await deps.openReviewDiagnostics?.(request.sessionId)) {
        return { ok: true as const, result: { opened: true as const } };
      }
      if (request.action === 'diagnostics_snapshot_reply' && deps.acceptDiagnosticsSnapshot?.(request.requestId, request.pluginSnapshot)) {
        return { ok: true as const, result: { accepted: true as const } };
      }
      return failure('PERMISSION_DENIED', 'Review diagnostics request is outside the authorized scope');
    } catch (error) {
      return originFailure(error, 'Unable to collect review diagnostics');
    }
  }
  if (request.action === 'open_review_dialog') {
    if (!deps.openReviewDialog) return failure('PERMISSION_DENIED', 'Plugin is not authorized to open the review dialog');
    try {
      return await deps.openReviewDialog(request.sessionId)
        ? { ok: true as const, result: { opened: true as const } }
        : failure('PERMISSION_DENIED', 'Review origin is outside the authorized scope');
    } catch (error) {
      return originFailure(error, 'Unable to open the review dialog');
    }
  }
  if (request.action === 'pick_person') {
    const { action: _action, ...options } = request;
    const result = await deps.pickPerson?.(options);
    return result
      ? { ok: true as const, result }
      : failure('PERMISSION_DENIED', 'Plugin is not authorized to open the person picker');
  }
  if (request.action === 'confirm_review_action') {
    const { action: _action, callId: originCallId, ...options } = request;
    if (originCallId !== undefined || !deps.confirmReviewAction)
      return failure('PERMISSION_DENIED', 'Review action confirmation requires the Meka workspace panel');
    if (options.reviewAction === 'cancel' && !options.submitTarget)
      return failure('MEKA_REVIEW_UNAVAILABLE', '请更新提审看板插件后重试。终止提审需要先确认上游评审已关闭。');
    const result = await deps.confirmReviewAction(options);
    return result
      ? { ok: true as const, result }
      : failure('PERMISSION_DENIED', 'Review origin is outside the authorized scope');
  }
  if (request.action === 'repush_mcpr_review') {
    try {
      const result = await deps.repushMcprReview?.(request);
      return result ? { ok: true as const, result } : failure('PERMISSION_DENIED', 'Review run is outside the authorized scope');
    } catch (error) {
      return originFailure(error, 'Unable to repush the GitLab merge request');
    }
  }
  if (request.action === 'review_run_binding') {
    if (!deps.readReviewRunBinding) return failure('PERMISSION_DENIED', 'Plugin is not authorized to read review run bindings');
    try {
      const result = await deps.readReviewRunBinding(request.runId);
      return result ? { ok: true as const, result } : failure('PERMISSION_DENIED', 'Review run is outside the authorized scope');
    } catch (error) {
      return originFailure(error, 'Review run binding lookup failed');
    }
  }
  if (request.action === 'review_origin_capability') {
    if (!deps.readReviewOriginCapability) return failure('PERMISSION_DENIED', 'Plugin is not authorized to read review capability');
    try {
      const result = await deps.readReviewOriginCapability(request.sessionId, request.callId);
      return result ? { ok: true as const, result } : failure('PERMISSION_DENIED', 'Review origin is outside the active tool call');
    } catch (error) {
      return originFailure(error, 'Review capability lookup failed');
    }
  }
  if (request.action === 'collect_candidate_workspaces' || request.action === 'scan_candidate_changes') {
    const { collectCandidateWorkspaces, scanCandidateChanges } = deps;
    const read = request.action === 'collect_candidate_workspaces'
      ? collectCandidateWorkspaces && (() => collectCandidateWorkspaces(request.sessionId))
      : scanCandidateChanges && (() => scanCandidateChanges(request.sessionId, request.directories));
    if (!read) return failure('PERMISSION_DENIED', 'Plugin is not authorized to inspect candidate workspaces');
    try {
      const result = await read();
      return result ? { ok: true as const, result } : failure('PERMISSION_DENIED', 'Candidate workspace request is outside the authorized scope');
    } catch (error) {
      return originFailure(error, 'Candidate workspace lookup failed');
    }
  }
  if (request.action === 'focused_session') {
    if (!deps.readFocusedSession) return failure('PERMISSION_DENIED', 'Plugin is not authorized to read focused session');
    try {
      const result = await deps.readFocusedSession();
      return { ok: true as const, result: result ?? { sessionId: null } };
    } catch (error) {
      return originFailure(error, 'Focused session lookup failed');
    }
  }
  if (request.action === 'session_binding') {
    if (!deps.readSessionBinding) return failure('PERMISSION_DENIED', 'Plugin is not authorized to read session bindings');
    try {
      const result = await deps.readSessionBinding(request.sessionId, request.callId);
      if (!result) return { ok: false as const, error: { code: 'SESSION_NOT_FOUND' as const, message: 'Session not found' } };
      return { ok: true as const, result };
    } catch (error) {
      return originFailure(error, 'Session binding lookup failed');
    }
  }
  let isCurrent = () => true;
  try {
    const auth = await deps.authorize(ghostId, request.callId, request);
    if (!auth || !['meka-workspace', 'meka-p4'].includes(auth.pluginId)) return failure('PERMISSION_DENIED', 'Plugin is not authorized for P4');
    isCurrent = () => !auth.signal?.aborted && auth.isCurrent();
    if (!isCurrent()) return cancelled();
    const requestedDirectory = auth.boundDirectory ?? request.directory;
    if (!requestedDirectory || !path.isAbsolute(requestedDirectory)) return failure('INVALID_REQUEST', 'Absolute workspace directory required');
    if (!containsPath(auth.workspaceRoot, requestedDirectory)) return failure('PERMISSION_DENIED', 'Directory outside authorized workspace');
    const root = await workspaceDirectory(auth.workspaceRoot);
    const workspace = await bindWorkspace(requestedDirectory, root), directory = workspace.root;
    if (!isCurrent()) return cancelled();
    const runner = createP4AtomicRunner({ execP4: deps.execP4, cli: auth.cli ?? deps.cli, review: auth.review, workspace, isCurrent,
      revalidate: auth.revalidate, revalidateWrite: auth.revalidateWrite,
      signal: auth.signal, authorizedRoot: root });
    const checkGuards = () => {
      if (!auth.checks) throw new Error('Host review evidence and project policy are required');
      return boundGuards(auth.checks, workspace, root, isCurrent, auth.signal);
    };
    const dispatch = async () => {
      switch (request.action) {
        case 'inspect_workspace': return runner.inspectWorkspace({ ...request, directory, paths: auth.inspectPaths ?? request.paths,
          includeDiff: request.includeDiff ?? auth.pluginId === 'meka-workspace' });
        case 'prepare_cl': return runner.prepareCl({ ...request, directory });
        case 'shelve_for_review': {
          let checkedDigests: FileDigests | undefined;
          if (request.ensureSwarmReview !== true) {
            const guards = await checkGuards();
            if (!guards.result.passed) return { status: 'blocked' as const, changelist: request.changelist, blocker: 'Host review guards did not pass' };
            checkedDigests = guards.checkedDigests;
          }
          const result = await runner.shelveForReview({ ...request, directory, checkedDigests });
          return result.status === 'shelved' && request.source === 'manual' ? { ...result, source: 'manual' as const } : result;
        }
        case 'cleanup_after_submit': return runner.cleanupAfterSubmit({ ...request, directory,
          expectedDigests: auth.expectedCleanupDigests ?? request.expectedDigests });
        case 'evaluate_guards': {
          const evidence = await checkGuards();
          return { ...evidence.result, fileDigests: evidence.checkedDigests };
        }
      }
    };
    const result = await dispatch();
    await auth.revalidate?.();
    return isCurrent() ? { ok: true as const, result } : cancelled();
  } catch (e) {
    if (!isCurrent()) return cancelled();
    if (e instanceof P4CliDiagnostic) {
      return { ...failure('P4_FAILED', e.message), details: { ...e.details, ...e.structuredError, code: e.structuredError.code } };
    }
    return originFailure(e, 'P4 host request failed', 'prepare');
  }
}

export type MekaP4HostReply = Awaited<ReturnType<typeof handleMekaP4HostRequest>>;
