export const MEKA_MANAGED_AUTOMATION_ACTIONS = [
  'inspect_managed_automation', 'ensure_managed_automation', 'toggle_managed_automation', 'open_managed_automation_runs',
  'open_plugin_settings', 'open_model_settings',
  'list_local_check_executions', 'open_local_check_session', 'stop_local_check_session',
] as const;

export interface MekaLocalCheckExecution {
  reviewRunId: string;
  revision: number;
  state: 'queued' | 'starting' | 'running' | 'paused_by_user' | 'failed' | 'completed';
  scheduleRunId?: string;
  sessionId?: string;
  phaseLabel?: string;
  startedAt?: number;
  finishedAt?: number;
  errorMessage?: string;
}

export type MekaLocalCheckExecutionRequest = { managedKey: 'local_check' } & (
  | { action: 'list_local_check_executions' }
  | { action: 'open_local_check_session'; sessionId: string }
  | { action: 'stop_local_check_session'; reviewRunId: string; sessionId: string }
);

export type MekaManagedAutomationRequest = { managedKey: 'local_check' } & (
  | { action: 'inspect_managed_automation' }
  | { action: 'ensure_managed_automation'; syncDefaultModel?: boolean }
  | { action: 'toggle_managed_automation'; enabled: boolean }
  | { action: 'open_managed_automation_runs' }
  | { action: 'open_plugin_settings' | 'open_model_settings' }
);

export type MekaManagedAutomationIssue =
  | 'MODEL_UNAVAILABLE' | 'TRIGGER_MISMATCH' | 'PRESET_OUTDATED' | 'EVENT_SOURCE_ERROR' | 'RECENT_RUN_FAILURES';

export type MekaManagedAutomationRecoveryAction =
  | { kind: 'ensure_managed_automation'; syncDefaultModel?: boolean }
  | { kind: 'open_plugin_settings' | 'open_model_settings' | 'open_automation_runs' | 'open_diagnostics' };

export interface MekaManagedAutomationHealth {
  status: 'missing' | 'disabled' | 'unhealthy' | 'healthy';
  scheduleId: string | null;
  name: string;
  presetVersion: number | null;
  expectedPresetVersion: number;
  issues: MekaManagedAutomationIssue[];
  model: { agentKind: string; model: string | null; providerId: string | null; valid: boolean; warning?: string;
    source?: 'plugin' | 'default'; modelGroup?: string | null; warningCode?: string | null;
    fallbackReason?: 'remote_plugin_model' | null } | null;
  eventSource: { plugin: string; state: 'listening' | 'disconnected' | 'error' | 'stopped' | 'unknown';
    reportedAt?: number; lastEventAt?: number; subscribed: boolean };
  recentRuns: Array<{ id: string; status: string; firedAt: number; finishedAt?: number; errorMsg?: string; sessionId?: string }>;
  consecutiveFailures: number;
  pendingEvents?: number;
  reconcileWarning?: string;
  recoveryAction?: MekaManagedAutomationRecoveryAction | null;
}

export type MekaManagedAutomationErrorCode = 'NO_AVAILABLE_MODEL' | 'MODEL_UNAVAILABLE' | 'MANAGED_AUTOMATION_AMBIGUOUS' | 'MANAGED_AUTOMATION_UNAVAILABLE' | 'PERMISSION_DENIED';
