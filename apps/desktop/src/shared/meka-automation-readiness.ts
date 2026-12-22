import type { PluginTaskPreferences } from '@cindy/device-link';
import { isMekaWorkspaceGhostId, parsePluginInstanceId } from './pluginIdentity.js';

export const MEKA_AUTO_REVIEW_ENGINES = ['claude-code', 'codex', 'pi', 'acp'] as const;
export const MEKA_AUTO_REVIEW_CONCURRENCY = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export const MEKA_AUTO_REVIEW_MIN_CONCURRENCY = MEKA_AUTO_REVIEW_CONCURRENCY[0];
export const MEKA_AUTO_REVIEW_MAX_CONCURRENCY = MEKA_AUTO_REVIEW_CONCURRENCY[MEKA_AUTO_REVIEW_CONCURRENCY.length - 1];
export const MEKA_AUTO_REVIEW_MODEL_PREFS_ID = 'meka-workspace';
export const MEKA_AUTO_REVIEW_SCHEDULE_ID = 'meka-auto-review';
export const MEKA_AUTO_REVIEW_TRIGGER_SOURCE = 'meka-auto-review';
export const MEKA_AUTO_REVIEW_READONLY_SCHEDULE_MESSAGE = 'Meka AI 自动审查由提审工作区自动触发，不支持在此手动运行或改为定时任务。';
export type MekaAutoReviewEngine = typeof MEKA_AUTO_REVIEW_ENGINES[number];
export type MekaAutoReviewModelSelection = Omit<PluginTaskPreferences['config'], 'permissionMode'>;

export function isMekaAutoReviewManagedScheduleId(scheduleId: string | null | undefined): boolean {
  return scheduleId === MEKA_AUTO_REVIEW_SCHEDULE_ID;
}

export function isMekaAutoReviewModelPrefsId(id: string): boolean {
  return isMekaWorkspaceGhostId(id) || isMekaWorkspaceGhostId(parsePluginInstanceId(id)?.ghostId);
}

export interface MekaAutoReviewSettings {
  enabled: boolean;
  preferredEngine: MekaAutoReviewEngine;
  modelSelection?: MekaAutoReviewModelSelection;
  maxConcurrency: number;
}

export const DEFAULT_MEKA_AUTO_REVIEW_SETTINGS: Readonly<MekaAutoReviewSettings> = Object.freeze({
  enabled: false,
  preferredEngine: 'claude-code',
  maxConcurrency: 5,
});

export interface MekaAutomationReadinessHeartbeat {
  deviceId: string;
  online: boolean;
  automationEnabled: boolean;
  preferredEngine: string;
  availableEngines: string[];
  activeSlots: number;
  maxSlots: number;
}

export type MekaAutomationReadinessError = 'authentication' | 'timeout' | 'rateLimited' | 'serviceUnavailable' | 'network';

export interface MekaAutomationReadinessStatus {
  lastReportedAt: number | null;
  lastSyncOk: boolean;
  lastError: MekaAutomationReadinessError | null;
  lastErrorDetail?: string | null;
  settings: MekaAutoReviewSettings;
  availableEngines: string[];
}

export type MekaAutoReviewSettingsFocus = 'enable' | 'model';
export type MekaAutoReviewSettingsDialogFocus = 'enable' | 'model' | 'concurrency';
export type MekaAutoReviewSchedulerState = 'disabled' | 'idle' | 'running' | 'error';

export interface MekaAutoReviewRunSessionEntry {
  readonly sessionId: string;
  readonly phase: 'review' | 'fix';
  readonly round: number;
  readonly title: string;
  readonly engine: string;
  readonly model?: string;
  readonly status: 'running' | 'completed' | 'failed' | 'superseded';
  readonly startedAt: number;
  readonly lastActiveAt: number;
  readonly subAction: string;
}

export type MekaAutoReviewSessionsByRunId = Record<string, {
  latest: MekaAutoReviewRunSessionEntry;
  history: MekaAutoReviewRunSessionEntry[];
}>;

export type MekaAutoReviewSessionOpenResult = 'opened' | 'not_found' | 'permission_denied';

export interface MekaAutoReviewPanelReadiness {
  available: boolean;
  enabled: boolean;
  routeReady: boolean;
  lastSyncOk: boolean;
  reason?: string;
  lastErrorDetail?: string;
  readonly preferredEngine?: string | null;
  readonly modelLabel?: string | null;
  readonly schedulerState?: MekaAutoReviewSchedulerState;
  readonly activeSlots?: number;
  readonly maxConcurrency?: number;
  readonly lastSchedulerError?: string | null;
  readonly capacityNotice?: string | null;
  readonly sessionsByRunId?: MekaAutoReviewSessionsByRunId;
}

type PanelEnableReadiness = { readiness: MekaAutoReviewPanelReadiness; reason?: string; lastErrorDetail?: string };

export type MekaAutoReviewEnableResult = { status: 'cancelled'; readiness?: MekaAutoReviewPanelReadiness } | PanelEnableReadiness & (
  { status: 'enabled'; synced: true } |
  { status: 'enabled_sync_failed'; synced: false } |
  { status: 'model_unavailable' | 'unavailable' }
);

export type MekaAutoReviewQuickSetupRequest = { requestId: string; readiness: MekaAutoReviewPanelReadiness };
export type MekaAutoReviewQuickSetupDismissal = { requestId: string };
export type MekaAutoReviewQuickSetupResponse = { requestId: string; action: 'cancel' | 'complete' };
export type MekaAutoReviewQuickSetupReply = { closed: boolean; result?: MekaAutoReviewEnableResult };

export const MEKA_AUTOMATION_READINESS_IPC = {
  getStatus: 'meka-settings:auto-review:get-status',
  updateSettings: 'meka-settings:auto-review:update-settings',
} as const;

export interface MekaAutomationReadinessBridge {
  getStatus(): Promise<MekaAutomationReadinessStatus>;
  updateSettings(patch: Partial<MekaAutoReviewSettings>): Promise<MekaAutomationReadinessStatus>;
}
