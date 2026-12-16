import type { PluginTaskPreferences } from '@cindy/device-link';
import { isMekaWorkspaceGhostId, parsePluginInstanceId } from './pluginIdentity.js';

export const MEKA_AUTO_REVIEW_ENGINES = ['claude-code', 'codex', 'pi', 'acp'] as const;
export const MEKA_AUTO_REVIEW_CONCURRENCY = [1, 2, 3, 4] as const;
export const MEKA_AUTO_REVIEW_MODEL_PREFS_ID = 'meka-workspace';
export type MekaAutoReviewEngine = typeof MEKA_AUTO_REVIEW_ENGINES[number];
export type MekaAutoReviewModelSelection = Omit<PluginTaskPreferences['config'], 'permissionMode'>;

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
  maxConcurrency: 2,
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
export type MekaAutoReviewSchedulerState = 'disabled' | 'idle' | 'running' | 'error';

export interface MekaAutoReviewPanelReadiness {
  available: boolean;
  enabled: boolean;
  routeReady: boolean;
  lastSyncOk: boolean;
  reason?: string;
  lastErrorDetail?: string;
  readonly schedulerState?: MekaAutoReviewSchedulerState;
  readonly activeSlots?: number;
  readonly maxConcurrency?: number;
  readonly lastSchedulerError?: string | null;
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
