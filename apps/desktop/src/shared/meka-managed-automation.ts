export const MEKA_MANAGED_AUTOMATION_ACTIONS = [
  'inspect_managed_automation', 'ensure_managed_automation', 'toggle_managed_automation', 'open_managed_automation_runs',
] as const;

export type MekaManagedAutomationRequest = { managedKey: 'local_check' } & (
  | { action: 'inspect_managed_automation' }
  | { action: 'ensure_managed_automation'; syncDefaultModel?: boolean }
  | { action: 'toggle_managed_automation'; enabled: boolean }
  | { action: 'open_managed_automation_runs' }
);

export type MekaManagedAutomationIssue =
  | 'MODEL_UNAVAILABLE' | 'TRIGGER_MISMATCH' | 'PRESET_OUTDATED' | 'EVENT_SOURCE_ERROR' | 'RECENT_RUN_FAILURES';

export interface MekaManagedAutomationHealth {
  status: 'missing' | 'disabled' | 'unhealthy' | 'healthy';
  scheduleId: string | null;
  name: string;
  presetVersion: number | null;
  expectedPresetVersion: number;
  issues: MekaManagedAutomationIssue[];
  model: { agentKind: string; model: string | null; providerId: string | null; valid: boolean; warning?: string } | null;
  eventSource: { plugin: string; state: 'listening' | 'disconnected' | 'error' | 'stopped' | 'unknown';
    reportedAt?: number; lastEventAt?: number; subscribed: boolean };
  recentRuns: Array<{ id: string; status: string; firedAt: number; finishedAt?: number; errorMsg?: string; sessionId?: string }>;
  consecutiveFailures: number;
  pendingEvents?: number;
}

export type MekaManagedAutomationErrorCode = 'NO_AVAILABLE_MODEL' | 'MANAGED_AUTOMATION_AMBIGUOUS' | 'MANAGED_AUTOMATION_UNAVAILABLE' | 'PERMISSION_DENIED';
