import { toStructuredSubmitError, type StructuredSubmitError } from '../../shared/meka-submit-error.js';
import path from 'node:path';
import { z } from 'zod';
import type { GhostPsbWorkspaceBinding } from '@cindy/plugin-protocol';
import { MEKA_REVIEW_CONFIRM_ACTIONS, MEKA_REVIEW_CONFIRM_REASON_MAX_LENGTH, MEKA_REVIEW_MERGE_ACTIONS, MEKA_REVIEW_TOAST_VARIANTS,
  type MekaPersonPickerOptions, type MekaPersonPickerResult, type MekaReviewActionConfirmOptions,
  type MekaReviewActionConfirmResult, type MekaReviewChangedFile, type MekaReviewToast, type MekaReviewUpdateTarget } from '../../shared/meka-review-submit.js';
import type { MekaReviewDiagnosticsReport, MekaReviewDiagnosticsRequest } from '../../shared/meka-review-diagnostics.js';
import { MEKA_MANAGED_AUTOMATION_ACTIONS, type MekaLocalCheckExecutionRequest, type MekaManagedAutomationRequest } from '../../shared/meka-managed-automation.js';
import { MekaManagedAutomationError, runMekaManagedAutomation } from './mekaManagedAutomation.js';
import type { MekaLocalCheckExecutions } from './mekaLocalCheckExecutions.js';
import { mekaReviewMergeOptionsEditorSchema, mekaReviewMergePreviewTargetSchema, mekaReviewSubmitTargetSchema } from './mekaReviewActionConfirmBridge.js';
import { isIpcError, type MekaReviewErrorCode } from '../../shared/ipc-errors.js';
import type { McprReviewSnapshot } from '../meka-psb/mcprReviewProvider.js';
import { createLogger } from '../logger.js';
import { recordMekaReviewEvent, redactMekaReviewDiagnosticText } from '../meka-psb/mekaReviewEventRing.js';
import { P4CliDiagnostic } from '../meka-p4-host/p4CliDiscovery.js';
import {
  bindWorkspace, containsPath, createP4AtomicRunner, detectDigestDrift, evaluateAutoFixGuards, guardFileSchema, guardPolicySchema,
  localCheckTargets, localFileSchema, localPolicySchema, p4ScanDiagnosticCode, relativeFile, runLocalCheck, workspaceDigests, workspaceDirectory,
  type ExecP4, type FileDigests, type GuardFile, type GuardPolicy, type LocalPolicy, type P4CliProfile,
  type LocalCheckResult, type P4ReviewBinding, type ProjectCheckers, type WorkspaceFiles,
} from '../meka-p4-host/index.js';

export interface MekaP4Authorization {
  pluginId: string; workspaceRoot: string; isCurrent(): boolean; signal?: AbortSignal;
  boundDirectory?: string; inspectPaths?: string[];
  review?: P4ReviewBinding;
  expectedCleanupDigests?: FileDigests;
  checks?: MekaP4CheckBinding;
  shelfCheck?: { policyRevision: string; run(): Promise<LocalCheckResult> };
  revalidate?: () => Promise<void>;
  revalidateWrite?: () => Promise<void>;
  cli?: P4CliProfile;
}
export interface MekaP4CheckBinding {
  baseline: { files: GuardFile[]; fileDigests: FileDigests };
  authorizedPaths?: string[];
  policy: LocalPolicy;
  guardPolicy?: GuardPolicy;
  requireAutoFixGuards?: boolean;
  projectCheckers: ProjectCheckers;
  captureChanges(input: { directory: string; isCurrent(): boolean; signal?: AbortSignal }): Promise<{
    files: GuardFile[]; fileDigests: FileDigests; diffText: string; selectedFiles?: GuardFile[];
  }>;
}
export interface MekaP4SlotDeps {
  managedAutomation?(request: MekaManagedAutomationRequest): ReturnType<typeof runMekaManagedAutomation>;
  localCheckExecution?(request: MekaLocalCheckExecutionRequest): ReturnType<MekaLocalCheckExecutions['request']>;
  recordManagedAutomationFailure?(message: string): void;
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
  checkGitReview?(input: Extract<MekaP4HostRequest, { action: 'local_check' }>): Promise<LocalCheckResult | null>;
  collectCandidateWorkspaces?(sessionId: string): Promise<MekaP4CandidateWorkspaces | null>;
  scanCandidateChanges?(sessionId: string, directories: string[]): Promise<MekaP4CandidateChanges | null>;
  openReviewDialog?(sessionId?: string, updateTarget?: MekaReviewUpdateTarget): Promise<boolean>;
  pickPerson?(input: MekaPersonPickerOptions): Promise<MekaPersonPickerResult | null>;
  confirmReviewAction?(input: MekaReviewActionConfirmOptions): Promise<MekaReviewActionConfirmResult | null>;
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
const updateLabel = (length: number) => z.string().trim().min(1).max(length).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const updatePerson = z.strictObject({ email: z.email().max(254), name: updateLabel(256).optional() });
const reviewTargetType = z.enum(['local_p4', 'psb_remote_git', 'mcpr_remote_git']);
const updateTargetSchema = z.strictObject({
  runId: z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/u),
  expectedRevision: z.int().positive().optional(), jiraKey: z.string().max(80).regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/u),
  jiraTitle: updateLabel(512).optional(), repoKey: updateLabel(512), targetKey: updateLabel(4096).optional(),
  targetType: reviewTargetType, clNumber: z.int().positive().optional(), reviewRef: updateLabel(256).optional(),
  failureSummary: z.string().max(4000).regex(/^[^\p{Cc}\p{Cf}\r\n\t]*(?:[\r\n\t][^\p{Cc}\p{Cf}\r\n\t]*)*$/u).optional(),
  authorizedPaths: z.array(file).max(4096).optional(), reviewers: z.array(updatePerson).max(20).optional(),
  localCheckAssignee: updatePerson.nullable().optional(), workspaceReverted: z.boolean().optional(),
});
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
  z.strictObject({ action: z.enum(['open_plugin_settings', 'open_model_settings']), managedKey: z.literal('local_check'), callId }),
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
  z.strictObject({ action: z.literal('open_review_dialog'), sessionId: sessionId.optional(), updateTarget: updateTargetSchema.optional() }),
  z.strictObject({ action: z.literal('pick_person'), mode: z.enum(['single', 'multiple']).optional(),
    title: pickerLabel, searchPlaceholder: pickerLabel, confirmLabel: pickerLabel,
    currentEmail: z.email().max(254).nullish(), sessionId: sessionId.optional(), discipline: z.enum(['program', 'all']).optional() }),
  z.strictObject({ action: z.literal('confirm_review_action'), reviewAction: z.enum(MEKA_REVIEW_CONFIRM_ACTIONS),
    reviewTitle, jiraKey: pickerLabel, title: dialogLabel, description: z.string().trim().min(1).max(4096),
    confirmLabel: dialogLabel, cancelLabel: pickerLabel, tone: z.enum(['primary', 'warning', 'danger']).optional(),
    reason: z.strictObject({ visible: z.boolean(), required: z.boolean(), label: pickerLabel, placeholder: pickerLabel,
      maxLength: z.number().int().min(1).max(MEKA_REVIEW_CONFIRM_REASON_MAX_LENGTH).optional(),
    }).refine(reason => reason.visible || !reason.required).optional(),
    assigneePicker: z.strictObject({ required: z.boolean(), label: pickerLabel, placeholder: pickerLabel,
      pickerTitle: pickerLabel, pickerConfirmLabel: pickerLabel, discipline: z.enum(['program', 'all']).optional(),
      currentEmail: z.email().max(254).nullish(), currentName: z.string().trim().max(512).regex(/^[^\p{Cc}]*$/u).nullish(),
    }).optional(),
    affectedRuns: z.array(z.strictObject({ runId, jiraKey: pickerLabel, displayTitle: reviewTitle, stageLabel: dialogLabel,
      effectLabel: pickerLabel })).max(256).optional(),
    affectedRunsHeading: pickerLabel,
    detachConfirm: z.strictObject({ required: z.boolean(), label: z.string().trim().min(1).max(512) }).optional(),
    upstreamCloseOption: z.strictObject({ defaultChecked: z.boolean(), targetType: reviewTargetType.optional(), reviewRef: updateLabel(256).optional() }).optional(),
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
    targetType: z.enum(localCheckTargets).optional(),
    leaseToken: updateSource.leaseToken, files: z.array(localFileSchema.extend({ path: file })).max(4096).optional(), policy: localPolicySchema.optional() }),
  z.strictObject({ ...envelope, action: z.literal('evaluate_guards'), authorizedPaths: paths.optional(), currentFiles: z.array(guardFileSchema.extend({ path: file })).max(4096).optional(),
    diffText: z.string().max(8 * 1024 * 1024).optional(), policy: guardPolicySchema.optional() }),
]);
export type MekaP4HostRequest = z.infer<typeof requestSchema>;
type MekaP4WorkspaceRequest = Exclude<MekaP4HostRequest, {
  action: 'session_binding' | 'focused_session' | 'review_origin_capability' | 'review_run_binding' | 'collect_candidate_workspaces' | 'scan_candidate_changes' | 'open_review_dialog' |
    'diagnose_review' | 'open_review_diagnostics' | 'diagnostics_snapshot_reply' | 'repush_mcpr_review' | 'pick_person' |
    'capabilities' | 'show_toast' | 'confirm_review_action' | MekaManagedAutomationRequest['action'] | MekaLocalCheckExecutionRequest['action'];
}>;
const failure = (code: 'INVALID_REQUEST' | 'PERMISSION_DENIED' | 'CANCELLED' | 'P4_FAILED' | 'MEKA_REVIEW_UNAVAILABLE' | 'LOCAL_FIX_DIGEST_DRIFT' | 'LOCAL_FIX_SCOPE_VIOLATION', message: string) =>
  ({ ok: false as const, code, message });

export class LocalFixRejected extends Error {
  constructor(readonly code: 'LOCAL_FIX_DIGEST_DRIFT' | 'LOCAL_FIX_SCOPE_VIOLATION', message: string) { super(message); }
}

export function assertLocalFixDigests(expected: FileDigests, actual: FileDigests) {
  if (detectDigestDrift(expected, actual).length)
    throw new LocalFixRejected('LOCAL_FIX_DIGEST_DRIFT', 'Files changed after the repair snapshot was captured');
}

export function reviewUpdateSource(input: { source?: 'manual' | 'local_fix'; leaseToken?: string }) {
  return { ...(input.source ? { source: input.source } : {}), ...(input.leaseToken ? { leaseToken: input.leaseToken } : {}) };
}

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
async function boundCheck(action: 'evaluate_guards' | 'local_check', checks: MekaP4CheckBinding, workspace: WorkspaceFiles,
  root: string, isCurrent: () => boolean, signal?: AbortSignal, expectedPolicyRevision?: string) {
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

  if (action === 'local_check') {
    if (expectedPolicyRevision && expectedPolicyRevision !== checks.policy.policyRevision) throw new Error('Host policy revision changed');
    const selected = snapshot.selectedFiles ?? snapshot.files;
    if (!selected.length || selected.some(f => current.get(f.path) !== f)) throw new Error('Incomplete host-selected changelist inventory');
    const result = await runLocalCheck({ directory, files: selected, policy: checks.policy, targetType: 'local_p4',
      authorizedPaths: checks.authorizedPaths }, checks.projectCheckers, isCurrent, root, workspace);
    if (detectDigestDrift(snapshot.fileDigests, await workspaceDigests(workspace, paths)).length) throw new Error('Files changed during local checks');
    return { result, fileDigests: snapshot.fileDigests, checkedDigests: Object.fromEntries(selected.map(f => [f.path, snapshot.fileDigests[f.path]])) };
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
  return { result, fileDigests: snapshot.fileDigests, changed, checkedDigests: Object.fromEntries(selected.map(f => [f.path, snapshot.fileDigests[f.path]])) };
}
const EMPTY_DIGEST = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const log = createLogger('meka-p4');

export async function handleMekaP4HostRequest(deps: MekaP4SlotDeps, ghostId: string, payload: unknown) {
  const parsed = requestSchema.safeParse(payload);
  if (!parsed.success) return failure('INVALID_REQUEST', 'Invalid P4 host request');
  const request = parsed.data;
  if (request.action === 'capabilities') {
    const actions = [...MEKA_MANAGED_AUTOMATION_ACTIONS.filter(action =>
      isLocalCheckExecutionAction(action) ? deps.localCheckExecution : deps.managedAutomation),
      ...(deps.showToast ? ['show_toast'] as const : []),
      ...(deps.confirmReviewAction ? ['confirm_review_action'] as const : [])];
    return { ok: true as const, result: { actions } };
  }
  if (request.action === 'show_toast') {
    if (request.callId !== undefined || !deps.showToast) return failure('PERMISSION_DENIED', 'Toast requires the Meka workspace panel');
    return deps.showToast({ message: request.message, variant: request.variant })
      ? { ok: true as const, result: { shown: true as const } }
      : failure('MEKA_REVIEW_UNAVAILABLE', 'The desktop window is unavailable');
  }
  if ('managedKey' in request) {
    const { callId: originCallId, ...action } = request;
    if (action.action === 'list_local_check_executions' || action.action === 'open_local_check_session' || action.action === 'stop_local_check_session') {
      if (!deps.localCheckExecution || originCallId !== undefined) return failure('PERMISSION_DENIED', 'Local check controls require the Meka workspace panel');
      try { return { ok: true as const, result: await deps.localCheckExecution(action) }; }
      catch (error) {
        if (error instanceof MekaManagedAutomationError) return { ok: false as const, code: error.code, message: error.message };
        return originFailure(error, 'Local check session is unavailable', 'diagnose');
      }
    }
    if (!deps.managedAutomation || (originCallId !== undefined && action.action !== 'inspect_managed_automation'))
      return failure('PERMISSION_DENIED', 'Managed automation changes require a panel click');
    try {
      return { ok: true as const, result: await deps.managedAutomation(action) };
    } catch (error) {
      if (error instanceof MekaManagedAutomationError) return { ok: false as const, code: error.code, message: error.message };
      const message = redactMekaReviewDiagnosticText(error instanceof Error ? error.message : 'Unknown scheduler failure', undefined, 300);
      const errorCode = 'MEKA_REVIEW_UNAVAILABLE';
      log.warn('Managed automation request failed', { action: action.action, errorCode, message });
      if (deps.recordManagedAutomationFailure) deps.recordManagedAutomationFailure(message);
      else recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'meka-p4', action: action.action, ok: false, errorCode, message });
      return { ...failure(errorCode, message), details: toStructuredSubmitError(error, {
        code: errorCode, layer: 'host_ipc', stage: 'diagnose', summary: 'Managed automation is unavailable',
      }) };
    }
  }
  const cancelled = () => failure('CANCELLED', 'Workspace authorization expired');
  const updatesReview = request.action === 'prepare_cl' || request.action === 'shelve_for_review' || request.action === 'repush_mcpr_review';
  const localFix = updatesReview && request.source === 'local_fix';
  if (updatesReview && !localFix && (request.leaseToken !== undefined || request.expectedDigests !== undefined))
    return failure('INVALID_REQUEST', 'Lease tokens and expected file digests require local_fix');
  const repairDigests = localFix ? request.expectedDigests : undefined;
  if (localFix && (!request.leaseToken || !repairDigests || !Object.keys(repairDigests).length ||
    Object.keys(repairDigests).length > 4096 || !request.runId))
    return failure('INVALID_REQUEST', 'Local fixes require a PSB run, lease token, and expected file digests');
  if (request.action === 'local_check' && request.targetType !== undefined && request.targetType !== 'local_p4') {
    if (!request.runId || !deps.checkGitReview) return failure('PERMISSION_DENIED', 'A host-bound Git review is required');
    try {
      const result = await deps.checkGitReview(request);
      return result ? { ok: true as const, result } : failure('PERMISSION_DENIED', 'Git review check is not authorized');
    } catch (error) {
      return originFailure(error, 'Unable to capture Git review evidence');
    }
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
      return await deps.openReviewDialog(request.sessionId, ...(request.updateTarget ? [request.updateTarget] as const : []))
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
      return error instanceof LocalFixRejected ? failure(error.code, error.message) : originFailure(error, 'Unable to repush the GitLab merge request');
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
    const verifyRepair = async () => {
      if (!localFix) return;
      const names = Object.keys(repairDigests!);
      const authorized = new Set(auth.checks?.authorizedPaths);
      if (!names.length || names.some(name => !authorized.has(name)))
        throw new LocalFixRejected('LOCAL_FIX_SCOPE_VIOLATION', 'Repair evidence must be within the authorized review paths');
      const actual = await workspaceDigests(workspace, names);
      if (detectDigestDrift(repairDigests!, actual).length)
        throw new P4CliDiagnostic('Files changed after the repair snapshot was captured', undefined, 'P4_WORKSPACE_DRIFT');
    };
    const runner = createP4AtomicRunner({ execP4: deps.execP4, cli: auth.cli ?? deps.cli, review: auth.review, workspace, isCurrent,
      revalidate: auth.revalidate, revalidateWrite: localFix ? async () => { await auth.revalidateWrite?.(); await verifyRepair(); } : auth.revalidateWrite,
      signal: auth.signal, authorizedRoot: root });
    const check = async (action: 'evaluate_guards' | 'local_check') => {
      if (!auth.checks) throw new Error('Host review evidence and project policy are required');
      const revision = request.action === 'local_check' ? request.policy?.policyRevision : undefined;
      return boundCheck(action, auth.checks, workspace, root, isCurrent, auth.signal, revision);
    };
    const repairGuards = async () => {
      await verifyRepair();
      const guards = await check('evaluate_guards').catch(async error => { await verifyRepair(); throw error; });
      if (!guards.changed || !guards.result.passed ||
        guards.changed.some(file => !auth.checks?.authorizedPaths?.includes(file.path)))
        throw new LocalFixRejected('LOCAL_FIX_SCOPE_VIOLATION', 'Host auto-fix guards did not pass');
      const checked = Object.fromEntries(Object.keys(repairDigests!).flatMap(name =>
        Object.hasOwn(guards.checkedDigests, name) ? [[name, guards.checkedDigests[name]]] : []));
      assertLocalFixDigests(repairDigests!, checked);
      return guards;
    };
    const dispatch = async () => {
      switch (request.action) {
        case 'inspect_workspace': return runner.inspectWorkspace({ ...request, directory, paths: auth.inspectPaths ?? request.paths,
          includeDiff: request.includeDiff ?? auth.pluginId === 'meka-workspace' });
        case 'prepare_cl':
          if (localFix) await repairGuards();
          return runner.prepareCl({ ...request, directory });
        case 'shelve_for_review': {
          const finishShelf = async (checkedDigests?: FileDigests) => {
            const result = await runner.shelveForReview({ ...request, directory, checkedDigests });
            return result.status === 'shelved' ? { ...result, ...reviewUpdateSource(request) } : result;
          };
          if (localFix) {
            const guards = await repairGuards();
            const result = await finishShelf(guards.checkedDigests);
            if (result.status === 'blocked' && result.code === 'P4_WORKSPACE_DRIFT') throw new LocalFixRejected('LOCAL_FIX_DIGEST_DRIFT', result.blocker);
            return result;
          }
          if (request.ensureSwarmReview === true) return finishShelf();
          const { result, fileDigests, checkedDigests } = await check('local_check');
          const blocked = (blocker: string) => ({ status: 'blocked' as const, changelist: request.changelist, blocker });
          if (!result.passed) return blocked('Host project checks did not pass');
          if (auth.checks?.requireAutoFixGuards) {
            const guards = await check('evaluate_guards');
            if (!guards.result.passed || detectDigestDrift(fileDigests, guards.fileDigests).length) return blocked('Host auto-fix guards did not pass');
          }
          return finishShelf(checkedDigests);
        }
        case 'cleanup_after_submit': return runner.cleanupAfterSubmit({ ...request, directory,
          expectedDigests: auth.expectedCleanupDigests ?? request.expectedDigests });
        case 'local_check': {
          if (!auth.shelfCheck) return (await check('local_check')).result;
          const revision = request.policy?.policyRevision;
          if (revision && revision !== auth.shelfCheck.policyRevision) throw new Error('Host policy revision changed');
          return auth.shelfCheck.run();
        }
        case 'evaluate_guards': {
          const evidence = await check('evaluate_guards');
          return { ...evidence.result, fileDigests: evidence.checkedDigests };
        }
      }
    };
    const result = await dispatch();
    await auth.revalidate?.();
    return isCurrent() ? { ok: true as const, result } : cancelled();
  } catch (e) {
    if (!isCurrent()) return cancelled();
    if (e instanceof LocalFixRejected) return failure(e.code, e.message);
    if (localFix && p4ScanDiagnosticCode(e) === 'P4_WORKSPACE_DRIFT')
      return failure('LOCAL_FIX_DIGEST_DRIFT', e instanceof Error ? e.message : 'Repair files changed before the write');
    if (e instanceof P4CliDiagnostic) {
      return { ...failure('P4_FAILED', e.message), details: { ...e.details, ...e.structuredError, code: e.structuredError.code } };
    }
    return originFailure(e, 'P4 host request failed', 'prepare');
  }
}

function isLocalCheckExecutionAction(action: typeof MEKA_MANAGED_AUTOMATION_ACTIONS[number]): action is MekaLocalCheckExecutionRequest['action'] {
  return action === 'list_local_check_executions' || action === 'open_local_check_session' || action === 'stop_local_check_session';
}
export type MekaP4HostReply = Awaited<ReturnType<typeof handleMekaP4HostRequest>>;
