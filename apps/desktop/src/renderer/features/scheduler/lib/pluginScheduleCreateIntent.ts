import type { GhostScheduleDraftPush } from '../../../../shared/ghost';
import type { ScheduleFormState } from './scheduleFormLogic';

export interface PluginScheduleCreateIntent {
  kind: 'plugin-schedule-draft';
  primaryHostKey?: string;
  preRunPlugin?: { pluginId: string; onFailure: 'allow' };
  requestId: string;
  ghostId: string;
  ghostName: string;
  name: string;
  prompt: string;
  intervalMs?: number;
  routineEventTrigger?: GhostScheduleDraftPush['routineEventTrigger'];
}

export function pluginScheduleNavigationState(intent: PluginScheduleCreateIntent): {
  pluginScheduleDraft: PluginScheduleCreateIntent;
} {
  return { pluginScheduleDraft: intent };
}

export function readPluginScheduleCreateIntent(
  state: unknown,
): PluginScheduleCreateIntent | null {
  if (!state || typeof state !== 'object') return null;
  const candidate = (state as { pluginScheduleDraft?: unknown }).pluginScheduleDraft;
  if (!candidate || typeof candidate !== 'object') return null;
  const value = candidate as Partial<PluginScheduleCreateIntent>;
  if (
    value.kind !== 'plugin-schedule-draft' ||
    typeof value.requestId !== 'string' ||
    !value.requestId ||
    typeof value.ghostId !== 'string' ||
    !value.ghostId ||
    typeof value.ghostName !== 'string' ||
    !value.ghostName ||
    typeof value.name !== 'string' ||
    !value.name ||
    typeof value.prompt !== 'string' ||
    !value.prompt ||
    (value.primaryHostKey !== undefined && typeof value.primaryHostKey !== 'string') ||
    (value.preRunPlugin !== undefined && (!value.preRunPlugin || typeof value.preRunPlugin.pluginId !== 'string' ||
      !value.preRunPlugin.pluginId || value.preRunPlugin.onFailure !== 'allow')) ||
    (value.routineEventTrigger !== undefined && (!value.routineEventTrigger ||
      typeof value.routineEventTrigger.pluginId !== 'string' || !value.routineEventTrigger.pluginId.trim() ||
      typeof value.routineEventTrigger.eventName !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(value.routineEventTrigger.eventName) || value.intervalMs !== undefined)) ||
    (value.intervalMs !== undefined &&
      (typeof value.intervalMs !== 'number' ||
        !Number.isFinite(value.intervalMs) ||
        value.intervalMs <= 0))
  ) {
    return null;
  }
  return value as PluginScheduleCreateIntent;
}

function systemTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function buildPluginScheduleFormOverrides(
  intent: PluginScheduleCreateIntent,
): Partial<ScheduleFormState> {
  const trigger = intent.routineEventTrigger;
  return {
    ...(intent.primaryHostKey ? { primaryHostKey: intent.primaryHostKey } : {}),
    name: intent.name,
    prompt: intent.prompt,
    executionMode: 'agent',
    ...(intent.preRunPlugin ? { preRunHookEnabled: true, preRunSource: 'plugin' as const,
      preRunPluginId: intent.preRunPlugin.pluginId, preRunPluginOnFailure: intent.preRunPlugin.onFailure } : {}),
    ...(intent.intervalMs !== undefined ? { intervalMs: intent.intervalMs } : {}),
    ...(trigger ? { cronExpr: '0 9 * * *', webhookEnabled: true, webhookPreset: 'plugin', webhookSigned: true,
      webhookPluginSources: [{ plugin: trigger.pluginId, events: [trigger.eventName] }] } : {}),
    timezone: systemTimeZone(),
    recurring: true,
    manual: !!trigger,
    model: '',
    providerId: '',
    effort: '',
    fastMode: false,
    workspaceKind: 'dialogue',
    workingDir: '',
    useWorktree: false,
    targetSessionId: '',
    persistentSession: false,
  };
}
