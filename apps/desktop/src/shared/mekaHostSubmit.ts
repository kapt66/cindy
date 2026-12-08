import type { IpcError } from './ipc-errors.js';

export const MEKA_HOST_SUBMIT_GET_CHANNEL = 'meka-host-submit:get';
export const MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL = 'meka-host-submit:receipts';
export const MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL = 'meka-host-submit:remote-read';
export const MEKA_HOST_SUBMIT_OPEN_CHANNEL = 'meka-host-submit:open';
export const MEKA_HOST_SUBMIT_ACTION_CHANNEL = 'meka-host-submit:action';
export const MEKA_HOST_SUBMIT_UPDATED_EVENT = 'meka-host-submit:updated';
export const MEKA_HOST_SUBMIT_LOG_EVENT = 'meka-host-submit:log';

export type MekaHostSubmitStatus =
  | 'collecting' | 'ready' | 'needs_input' | 'agent_assist' | 'executing'
  | 'failed_recoverable' | 'outcome_unknown' | 'waiting_dependency' | 'completed' | 'cancelled';

export type MekaHostSubmitDrilldown = 'none' | 'ticket' | 'scope' | 'review' | 'reviewers' | 'summary';
export type MekaHostSubmitTargetStatus =
  | 'pending' | 'ready' | 'skipped' | 'waiting' | 'executing' | 'completed' | 'failed' | 'unknown';
export type MekaHostSubmitRegistrationStatus = 'registered' | 'pending' | 'unregistered';

export interface MekaHostSubmitFile {
  /** Full relative path in this target, using forward slashes. */
  path: string;
  absPath?: string;
  action: string;
  changelist?: number | 'default' | 'unassigned';
  touchedBySession?: boolean;
  suggested?: boolean;
  excludedNoiseReason?: string;
}

export interface MekaHostSubmitArtifact {
  artifactUrl?: string;
  reviewId?: number;
  changeList?: number;
  mergeRequestUrl?: string;
  registrationStatus?: MekaHostSubmitRegistrationStatus;
}

export interface MekaHostSubmitTarget {
  targetKey: string;
  kind: 'p4' | 'git' | 'git-submodule';
  label: string;
  destination: string;
  rootPath?: string;
  changelist?: MekaHostSubmitFile['changelist'];
  instanceId?: string;
  submodulePath?: string;
  repoKey?: string;
  files: MekaHostSubmitFile[];
  selectedPaths: string[];
  skipped: boolean;
  skipReason?: string;
  autoMatchedReason?: string;
  waitingReason?: string;
  waitingDependency?: MekaHostSubmitWaitingDependency;
  status: MekaHostSubmitTargetStatus;
  review?: MekaHostSubmitReviewSelection | { mode: null; candidates: MekaHostSubmitReviewCandidate[] };
  artifact?: MekaHostSubmitArtifact;
  failure?: MekaHostSubmitFailure;
}

export interface MekaHostSubmitWaitingDependency {
  dependsOnTargetKey?: string;
  submodulePath: string;
  reason: string;
}

export interface MekaHostSubmitTicket {
  key: string;
  title: string;
  source: string;
  url?: string;
  changelist?: MekaHostSubmitFile['changelist'];
}

export interface MekaHostSubmitTicketCandidate extends MekaHostSubmitTicket {
  reason?: string;
}

export interface MekaHostSubmitReviewCandidate {
  artifactId: string;
  label: string;
  reviewId?: number;
  mergeRequestUrl?: string;
  sourceBranch?: string;
  targetKey?: string;
}

export interface MekaHostSubmitReviewSelection {
  mode: 'create' | 'append';
  artifactId?: string;
  reviewId?: number;
  mergeRequestUrl?: string;
  sourceBranch?: string;
  candidates: MekaHostSubmitReviewCandidate[];
}

export interface MekaHostSubmitReviewer {
  email: string;
  name: string;
  label: string;
  historyCount?: number;
  source: string;
}

export interface MekaHostSubmitAnalysis {
  headline: string;
  note: string;
  hints: string[];
  basis?: string;
}

export interface MekaHostSubmitFailure {
  code: string;
  message: string;
  reason?: string;
  detail?: string;
  targetKey?: string;
  recoverable: boolean;
  outcomeKnown: boolean;
  nextActions: MekaHostSubmitFailureAction[];
}

export interface MekaHostSubmitExecutionLogLine {
  at: number;
  targetKey?: string;
  level: 'info' | 'warn' | 'error';
  text: string;
}

export interface MekaHostSubmitReceiptTarget extends MekaHostSubmitArtifact {
  targetKey: string;
  label: string;
  status: MekaHostSubmitTargetStatus;
  failure?: MekaHostSubmitFailure;
}

export interface MekaHostSubmitReceipt {
  status: 'completed' | 'partial';
  summary: string;
  jiraKey: string;
  jiraLabel: string;
  trackingUrl?: string;
  reviewers: MekaHostSubmitReviewer[];
  targets: MekaHostSubmitReceiptTarget[];
}

export interface MekaHostSubmitMissingItem {
  field: 'ticket' | 'scope' | 'review' | 'reviewers' | 'git_type';
  reason: string;
  blocking: boolean;
}

/** Authoritative Main projection. Times are Unix milliseconds; revision is monotonically increasing per run. */
export interface MekaHostSubmitRunView {
  runId: string;
  sessionId: string;
  revision: number;
  status: MekaHostSubmitStatus;
  drilldown: MekaHostSubmitDrilldown;
  ticket: MekaHostSubmitTicket | null;
  ticketCandidates: MekaHostSubmitTicketCandidate[];
  targets: MekaHostSubmitTarget[];
  reviewers: MekaHostSubmitReviewer[];
  reviewerCandidates: MekaHostSubmitReviewer[];
  gitType: string | null;
  gitAllowedTypes: string[];
  brief: string;
  summary: string;
  analysis: MekaHostSubmitAnalysis | null;
  missingItems: MekaHostSubmitMissingItem[];
  canConfirm: boolean;
  executionLogs: MekaHostSubmitExecutionLogLine[];
  failure: MekaHostSubmitFailure | null;
  receipt: MekaHostSubmitReceipt | null;
  createdAt: number;
  updatedAt: number;
}

export type MekaHostSubmitUiAction =
  | { type: 'select_ticket'; jiraKey: string }
  | { type: 'set_scope'; targetKey: string; selectedPaths: string[] }
  | { type: 'skip_target'; targetKey: string; skipped: boolean }
  | { type: 'select_review'; targetKey: string; mode: 'create' }
  | { type: 'select_review'; targetKey: string; mode: 'append'; artifactId: string }
  | { type: 'select_reviewers'; emails: string[] }
  | { type: 'set_git_type'; gitType: string }
  | { type: 'set_summary'; summary: string; brief?: string }
  | { type: 'set_drilldown'; drilldown: MekaHostSubmitDrilldown }
  | { type: 'refresh_facts' }
  | { type: 'request_agent_assist' }
  | { type: 'confirm_execute' }
  | { type: 'retry_failed' }
  | { type: 'recheck_dependency' }
  | { type: 'verify_remote' }
  | { type: 'cancel' };

/** Uses the same discriminants as the UI action. The UI supplies the drilldown when opening an editor. */
export type MekaHostSubmitFailureAction = Extract<MekaHostSubmitUiAction, {
  type: 'retry_failed' | 'refresh_facts' | 'set_drilldown' | 'request_agent_assist' | 'verify_remote' | 'cancel';
}>['type'];

export interface MekaHostSubmitGetInput {
  sessionId: string;
  runId?: string;
}

export interface MekaHostSubmitReceiptsInput {
  sessionId: string;
  ownerGeneration: number;
}

export type MekaHostSubmitReceiptsResult =
  | { ok: true; receipts: MekaHostSubmitRunView[] }
  | { ok: false; error: IpcError };

export interface MekaHostSubmitOpenInput extends MekaSubmitOpenInput {
  sessionId: string;
}

export interface MekaHostSubmitActionInput {
  runId: string;
  revision: number;
  action: MekaHostSubmitUiAction;
}

export type MekaHostSubmitRemoteReadInput =
  | { op: 'get'; sessionId: string; runId?: string }
  | { op: 'receipts'; sessionId: string };

export interface MekaHostSubmitUpdatedPayload {
  /** Top-level sessionId for device-link `session:<id>` topic routing (append-only). */
  sessionId?: string;
  run: MekaHostSubmitRunView;
}

export interface MekaHostSubmitLogPayload {
  sessionId: string;
  runId: string;
  revision: number;
  line: MekaHostSubmitExecutionLogLine;
}

/** Session and workspace authority come from the runtime MCP call's host context. */
export interface MekaSubmitOpenInput {
  jiraKey?: string;
  hint?: string;
  brief?: string;
  summary?: string;
  analysis?: MekaHostSubmitAnalysis;
}

/** Requests may name a session or run inside the MCP call's authorized scope. */
export interface MekaSubmitStatusInput {
  sessionId?: string;
  runId?: string;
}

/** Status returns the same projection that the card and execution window consume. */
export type MekaSubmitStatusResult =
  | { ok: true; run: MekaHostSubmitRunView | null }
  | { ok: false; failure: MekaHostSubmitFailure };

export type MekaSubmitOpenResult =
  | { ok: true; run: MekaHostSubmitRunView }
  | { ok: false; failure: MekaHostSubmitFailure };

/** Suggestions and handoff only. The user confirms execution through a separate IPC action. */
export interface MekaSubmitUpdateInput {
  runId: string;
  revision: number;
  brief?: string;
  summary?: string;
  analysis?: MekaHostSubmitAnalysis;
  suggestedTicketKey?: string;
  suggestedFilesByTarget?: Record<string, string[]>;
  suggestedReviewers?: string[];
  resumeToUser?: boolean;
}

export type MekaSubmitUpdateResult = MekaSubmitOpenResult;
export type MekaHostSubmitActionResult = MekaSubmitOpenResult;

export function isMekaHostSubmitRunId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
}

export function isMekaJiraKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && /^[A-Z][A-Z0-9_]*-[0-9]+$/.test(value);
}

export function isMekaHostSubmitRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isMekaHostSubmitDrilldown(value: unknown): value is MekaHostSubmitDrilldown {
  return value === 'none' || value === 'ticket' || value === 'scope' || value === 'review'
    || value === 'reviewers' || value === 'summary';
}

/** Syntax only. Main must still verify target membership against the current run. */
export function isMekaHostSubmitRelativePath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2_000
    && !/^[A-Za-z]:|[\\\u0000-\u001f\u007f]/u.test(value)
    && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** Strip host-local filesystem paths before forwarding a read-only snapshot across device-link. */
export function projectMekaHostSubmitRunForRemote(run: MekaHostSubmitRunView): MekaHostSubmitRunView {
  return {
    ...run,
    targets: run.targets.map((target) => {
      const { rootPath: _rootPath, files, ...restTarget } = target;
      return {
        ...restTarget,
        files: files.map(({ absPath: _absPath, ...restFile }) => restFile),
      };
    }),
  };
}
