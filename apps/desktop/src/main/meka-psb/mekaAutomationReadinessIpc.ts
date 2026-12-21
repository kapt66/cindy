import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import {
  DEFAULT_MEKA_AUTO_REVIEW_SETTINGS,
  MEKA_AUTOMATION_READINESS_IPC,
  MEKA_AUTO_REVIEW_ENGINES,
  MEKA_AUTO_REVIEW_MAX_CONCURRENCY,
  MEKA_AUTO_REVIEW_MIN_CONCURRENCY,
  MEKA_AUTO_REVIEW_MODEL_PREFS_ID,
  type MekaAutomationReadinessStatus,
  type MekaAutoReviewEnableResult,
  type MekaAutoReviewPanelReadiness,
  type MekaAutoReviewSettings,
} from '../../shared/meka-automation-readiness.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending, ownerScopedUserDataPath } from '../appSessionState.js';
import { createLogger } from '../logger.js';
import { onMekaAutoReviewModelChanged, readPluginTaskConfig } from '../cindy-brain/pluginTaskPrefsStore.js';
import { createOverrideSettingsFile } from '../maker-host/override-settings-file.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { redactMekaReviewDiagnosticText } from './mekaReviewEventRing.js';
import { mekaOperationErrorDetail, mekaValidationIssues } from './mekaAutoReviewPsbClient.js';
import { getMekaAutoReviewRuntimeSnapshot, nudgeMekaAutoReviewScheduler } from './mekaAutoReviewRuntime.js';
import { startMekaAutomationReadinessService } from './mekaAutomationReadinessService.js';

const settingsSchema = z.object({
  enabled: z.boolean(),
  preferredEngine: z.enum(MEKA_AUTO_REVIEW_ENGINES).optional(),
  maxConcurrency: z.number().int().min(MEKA_AUTO_REVIEW_MIN_CONCURRENCY).max(MEKA_AUTO_REVIEW_MAX_CONCURRENCY),
});
const patchSchema = settingsSchema.omit({ preferredEngine: true }).partial().strict();
type StoredSettings = z.infer<typeof settingsSchema>;
const store = createOverrideSettingsFile<StoredSettings>({
  filePath: () => ownerScopedUserDataPath('meka-auto-review-settings.json'),
  scopeKey: activeOwnerScopeKey,
  defaults: DEFAULT_MEKA_AUTO_REVIEW_SETTINGS,
  normalize: (raw) => {
    const parsed = settingsSchema.safeParse(raw);
    return parsed.success ? parsed.data : { ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS };
  },
  label: 'meka auto-review',
  log: createLogger('mekaAutoReviewSettings'),
});

function hasStableOwner(): boolean {
  return !isAppSessionBoundaryPending() && getActiveAppSession().dataOwnerId !== null;
}

function readSchedulerReadiness() {
  const {
    schedulerState, activeSlots, maxConcurrency, lastSchedulerError, capacityNotice, preferredEngine, modelLabel, sessionsByRunId,
  } = getMekaAutoReviewRuntimeSnapshot();
  return {
    schedulerState,
    activeSlots,
    maxConcurrency,
    lastSchedulerError,
    ...(capacityNotice !== undefined && { capacityNotice }),
    ...(preferredEngine !== undefined && { preferredEngine }),
    ...(modelLabel !== undefined && { modelLabel }),
    ...(sessionsByRunId && { sessionsByRunId }),
  };
}

export function registerMekaAutomationReadinessIpc(ipc: Pick<IpcMain, 'handle' | 'removeHandler'>) {
  type ServiceDeps = Omit<Parameters<typeof startMekaAutomationReadinessService>[0], 'readSettings'>;
  let service: ReturnType<typeof startMekaAutomationReadinessService> | undefined;
  let serviceDeps: ServiceDeps | undefined;
  const settingsListeners = new Set<() => void>();
  const settingsChanged = (immediate = false) => {
    service?.settingsChanged({ immediate });
    for (const listener of settingsListeners) listener();
  };
  const offModelChange = onMekaAutoReviewModelChanged(() => settingsChanged(true));

  function readSettings(): MekaAutoReviewSettings {
    if (!hasStableOwner()) return { ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS };
    store.invalidateIfChanged();
    const stored = store.read();
    const modelSelection = readPluginTaskConfig(MEKA_AUTO_REVIEW_MODEL_PREFS_ID, { allowMigrate: false });
    return { ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, ...stored,
      ...(modelSelection.modelGroup || modelSelection.model || modelSelection.providerId || modelSelection.agentKind
        ? { modelSelection } : {}) };
  }

  function getStatusSnapshot(): MekaAutomationReadinessStatus {
    return service?.getStatus() ?? {
      lastReportedAt: null, lastSyncOk: false, lastError: null, lastErrorDetail: null, availableEngines: [], settings: readSettings(),
    };
  }

  function requireService() {
    if (!service) throwIpcError('PRECONDITION_FAILED', 'Local auto-review reporting is unavailable');
    return service;
  }

  function ownerGuard(isAuthorized: () => boolean) {
    const owner = activeOwnerScopeKey();
    return () => hasStableOwner() && activeOwnerScopeKey() === owner && isAuthorized();
  }

  function assertCurrent(isCurrent: () => boolean) {
    if (!isCurrent()) throwIpcError('PRECONDITION_FAILED', 'Auto-review settings account is unavailable');
  }

  async function writeSettings(patch: Partial<StoredSettings>, assertWritable: () => void, immediate = false) {
    assertWritable();
    try {
      await store.writePatchAtomic(patch, { assertWritable });
    } catch (error) {
      assertWritable();
      const detail = redactMekaReviewDiagnosticText(mekaOperationErrorDetail(error), undefined, 512);
      throwIpcError('PRECONDITION_FAILED', ['Auto-review settings could not be saved', detail].filter(Boolean).join(' · '));
    }
    assertWritable();
    settingsChanged(immediate);
  }

  async function inspectReadiness(isAuthorized: () => boolean, signal: AbortSignal, nudge?: boolean): Promise<MekaAutoReviewPanelReadiness | null> {
    const deps = serviceDeps;
    const activeService = service;
    const isCurrent = ownerGuard(() => !signal.aborted && isAuthorized() && service === activeService);
    if (!isCurrent()) return null;
    if (!deps || deps.isOwnerTransitioning()) {
      return { available: false, enabled: false, routeReady: false, lastSyncOk: false, reason: 'reporting-unavailable', ...readSchedulerReadiness() };
    }
    const settings = readSettings();
    if (nudge && settings.enabled) nudgeMekaAutoReviewScheduler();
    const selection = JSON.stringify(settings.modelSelection);
    try {
      const route = await deps.evaluateAutoReviewReadiness(settings, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
      if (!isCurrent()) return null;
      const status = getStatusSnapshot();
      if (JSON.stringify(status.settings.modelSelection) !== selection) {
        return { available: false, enabled: status.settings.enabled, routeReady: false, lastSyncOk: false,
          reason: 'model-selection-changed', ...readSchedulerReadiness() };
      }
      const routeReady = route.availableEngines.includes(route.preferredEngine);
      return { available: true, enabled: status.settings.enabled, routeReady, lastSyncOk: routeReady && status.lastSyncOk,
        ...(!routeReady && { reason: route.reason ?? 'model-unavailable' }),
        ...(status.lastErrorDetail && { lastErrorDetail: status.lastErrorDetail }), ...readSchedulerReadiness() };
    } catch (error) {
      if (!isCurrent()) return null;
      const lastErrorDetail = mekaOperationErrorDetail(error, [], 512);
      return { available: false, enabled: readSettings().enabled, routeReady: false, lastSyncOk: false, reason: 'route-check-failed',
        ...(lastErrorDetail && { lastErrorDetail }), ...readSchedulerReadiness() };
    }
  }

  async function enableAndSync(isAuthorized: () => boolean, signal: AbortSignal): Promise<MekaAutoReviewEnableResult | null> {
    const activeService = service;
    const isCurrent = ownerGuard(() => !signal.aborted && isAuthorized() && service === activeService);
    if (!isCurrent()) return null;
    const selection = JSON.stringify(readSettings().modelSelection);
    const readiness = await inspectReadiness(isCurrent, signal);
    if (!isCurrent() || !readiness) return null;
    if (!activeService || !readiness.available) {
      return { status: 'unavailable', readiness, reason: readiness.reason, lastErrorDetail: readiness.lastErrorDetail };
    }
    if (!readiness.routeReady) return { status: 'model_unavailable', readiness, reason: readiness.reason };
    const assertWritable = () => {
      assertCurrent(isCurrent);
      if (JSON.stringify(readSettings().modelSelection) !== selection) {
        throwIpcError('PRECONDITION_FAILED', 'The auto-review model changed during activation');
      }
    };
    try {
      if (!readiness.enabled) await writeSettings({ enabled: true }, assertWritable, true);
      const status = await activeService.reportNow();
      if (!isCurrent()) return null;
      const enabled = status.settings.enabled;
      const routeReady = status.availableEngines.includes(status.settings.preferredEngine);
      const synced = enabled && routeReady && status.lastSyncOk;
      const latest = { available: true, enabled, routeReady, lastSyncOk: synced, ...readSchedulerReadiness() };
      if (synced) return { status: 'enabled', synced: true, readiness: latest };
      const reason = !enabled ? 'automation-disabled' : status.lastError ?? (routeReady ? 'heartbeat-not-acknowledged' : 'model-unavailable');
      const detail = { readiness: { ...latest, reason }, reason, lastErrorDetail: status.lastErrorDetail ?? undefined };
      return enabled ? { status: 'enabled_sync_failed', synced: false, ...detail } : { status: 'unavailable', ...detail };
    } catch (error) {
      if (!isCurrent()) return null;
      return { status: 'unavailable', readiness, reason: 'enable-failed', lastErrorDetail: mekaOperationErrorDetail(error, [], 512) };
    }
  }

  ipc.handle(MEKA_AUTOMATION_READINESS_IPC.getStatus, (event) => {
    assertTrustedAppRendererEvent(event);
    return requireService().getStatus();
  });
  ipc.handle(MEKA_AUTOMATION_READINESS_IPC.updateSettings, async (event: IpcMainInvokeEvent, input: unknown) => {
    assertTrustedAppRendererEvent(event);
    const activeService = requireService();
    const parsed = patchSchema.safeParse(input);
    if (!parsed.success) throwIpcError('INVALID_PARAMS', `Invalid auto-review settings · ${mekaValidationIssues(parsed.error.issues)}`);
    if (!Object.keys(parsed.data).length) throwIpcError('INVALID_PARAMS', 'Invalid auto-review settings · no fields to update');
    const isCurrent = ownerGuard(() => true);
    const assertWritable = () => {
      assertTrustedAppRendererEvent(event);
      assertCurrent(isCurrent);
    };
    await writeSettings(parsed.data, assertWritable);
    return activeService.getStatus();
  });

  return {
    start(deps: ServiceDeps) {
      serviceDeps ??= deps;
      service ??= startMekaAutomationReadinessService({ ...deps, readSettings });
    },
    inspectReadiness,
    enableAndSync,
    readSettings,
    getStatusSnapshot,
    setActiveSlots(count: number) { service?.setActiveSlots(count); },
    notifyServerReachable() { service?.notifyServerReachable(); },
    subscribeSettingsChange(listener: () => void) {
      settingsListeners.add(listener);
      return () => { settingsListeners.delete(listener); };
    },
    dispose() {
      offModelChange();
      settingsListeners.clear();
      ipc.removeHandler(MEKA_AUTOMATION_READINESS_IPC.getStatus);
      ipc.removeHandler(MEKA_AUTOMATION_READINESS_IPC.updateSettings);
      service?.dispose();
      service = undefined;
      serviceDeps = undefined;
    },
  };
}
