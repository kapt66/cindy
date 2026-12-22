import { desktopTaskWriter } from '../maker-ipc/pluginTaskWriterCore.js';
import { inspectSettingsJson, isSettingsRecord } from '../maker-host/inspect-settings-json.js';
import { validateOptionalSettingsFields } from '../maker-host/settings-inspection.js';
import path from 'node:path';

import {
  GHOST_ERRAND_PERMISSION_MODES,
  type GhostErrandPermissionMode,
} from '../../shared/ghost.js';
import { desktopMakerLogger } from '../maker-host/logger-adapter.js';
import { createOverrideSettingsFile, type OverrideSettingsFile } from '../maker-host/override-settings-file.js';
import { ownerScopedUserDataPath } from '../appSessionState.js';
import { decodeCatalogModelPin } from '../../shared/catalogModelPin.js';
import { isPluginTaskAgentDeviceId, PLUGIN_TASK_ROUTE_ID_MAX_LENGTH } from '../../shared/pluginTasks.js';
import { PLUGIN_ENGINE_EFFORTS } from '../../shared/pluginEngines.js';
import { isMekaAutoReviewModelPrefsId, MEKA_AUTO_REVIEW_MODEL_PREFS_ID } from '../../shared/meka-automation-readiness.js';
import { assertGhostPrefsWritable, relocateGhostPreferenceMaps } from './ghostPreferenceRelocation.js';
import {
  GHOST_CINDY_PREFS_FILE,
  clearLegacyOverrides,
  readLegacyOneshotPins,
  readLegacyOneshotPinsStrict,
} from './cindyPrefsStore.js';

export function clampPluginTaskPermissionMode(value: unknown, fallback: GhostErrandPermissionMode = 'ask'): GhostErrandPermissionMode {
  return typeof value === 'string' && (GHOST_ERRAND_PERMISSION_MODES as readonly string[]).includes(value)
    ? value as GhostErrandPermissionMode : fallback;
}

const log = desktopMakerLogger.child('errand-prefs-store');

export async function relocateGhostErrandPrefs(from: string, to: string): Promise<void> {
  const leaveWriter = desktopTaskWriter.enter();
  try {
    await relocateGhostPreferenceMaps('ghost-errand-prefs.json', ['errand', 'sessions'], from, to, () => {
      store = createStore();
    });
  } finally { leaveWriter(); }
}

export const PLUGIN_TASK_AGENT_KINDS = ['cc', 'codex', 'pi', 'acp'] as const;
export type PluginTaskAgentKind = (typeof PLUGIN_TASK_AGENT_KINDS)[number];

export const PLUGIN_TASK_EFFORTS = [...PLUGIN_ENGINE_EFFORTS, 'persistent'] as const;
export type PluginTaskEffort = (typeof PLUGIN_TASK_EFFORTS)[number];

export interface PluginTaskConfig {
  agentKind?: PluginTaskAgentKind;
  model?: string;
  effort?: PluginTaskEffort;
  fastMode?: boolean | 'ultrafast';
  providerId?: string;
  agentDeviceId?: string | null;
  modelGroup?: string;
  permissionMode?: GhostErrandPermissionMode;
  workingDir?: string;
}

interface PluginTaskPrefs {
  errand: Record<string, PluginTaskConfig>;
  sessions: Record<string, string>;
}

function sessionMapKey(ghostId: string, sessionKey?: string): string {
  return sessionKey ? `${ghostId}#${sessionKey}` : ghostId;
}

const DEFAULTS: PluginTaskPrefs = { errand: {}, sessions: {} };

let readSelfDeviceId: () => string | null = () => null;

export function normalizePluginTaskAgentDeviceId(deviceId: string | null | undefined): string | null | undefined {
  return typeof deviceId === 'string' && deviceId === readSelfDeviceId() ? null : deviceId;
}

export function isPluginTaskDeviceIdentityReady(): boolean {
  return Boolean(readSelfDeviceId());
}

export function projectPluginTaskConfig(config: PluginTaskConfig): PluginTaskConfig {
  if (!config?.agentKind || !config.model || !config.providerId) return config;
  const agentDeviceId = normalizePluginTaskAgentDeviceId(config.agentDeviceId);
  return agentDeviceId === config.agentDeviceId ? config : { ...config, agentDeviceId };
}

function projectPluginTaskConfigs(errand: PluginTaskPrefs['errand']): PluginTaskPrefs['errand'] {
  return Object.fromEntries(Object.entries(errand).map(([id, config]) => [id, { ...projectPluginTaskConfig(config) }]));
}

function isModelGroupId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 128;
}

function normalizeConfig(raw: unknown, autoReview = false): PluginTaskConfig {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const cfg: PluginTaskConfig = {};
  if (
    typeof r.agentKind === 'string' &&
    (PLUGIN_TASK_AGENT_KINDS as readonly string[]).includes(r.agentKind)
  ) {
    cfg.agentKind = r.agentKind as PluginTaskAgentKind;
  }
  if (typeof r.model === 'string' && r.model.length > 0 && r.model.length <= PLUGIN_TASK_ROUTE_ID_MAX_LENGTH) {
    cfg.model = r.model;
  }
  if (
    typeof r.effort === 'string' &&
    (PLUGIN_TASK_EFFORTS as readonly string[]).includes(r.effort)
  ) {
    cfg.effort = r.effort as PluginTaskEffort;
  }
  if ((typeof r.fastMode === 'boolean' || r.fastMode === 'ultrafast')
    && (cfg.agentKind !== 'acp' || r.fastMode === false)) cfg.fastMode = r.fastMode;
  if (typeof r.providerId === 'string' && r.providerId.length > 0 && r.providerId.length <= PLUGIN_TASK_ROUTE_ID_MAX_LENGTH
    && (cfg.agentKind !== 'acp' || r.providerId.startsWith('acp-plugin:'))) {
    cfg.providerId = r.providerId;
  }
  if ((r.agentDeviceId === null || isPluginTaskAgentDeviceId(r.agentDeviceId)) && cfg.agentKind && cfg.model && cfg.providerId) {
    cfg.agentDeviceId = r.agentDeviceId;
  }
  if (isModelGroupId(r.modelGroup) && (autoReview || (cfg.agentKind && cfg.model && cfg.providerId))) {
    cfg.modelGroup = r.modelGroup.trim();
  }
  if (
    typeof r.permissionMode === 'string' &&
    (GHOST_ERRAND_PERMISSION_MODES as readonly string[]).includes(r.permissionMode)
  ) {
    cfg.permissionMode = r.permissionMode as GhostErrandPermissionMode;
  }
  if (typeof r.workingDir === 'string' && r.workingDir.length > 0 && r.workingDir.length <= 1024) {
    cfg.workingDir = r.workingDir;
  }
  return cfg;
}

function normalize(raw: unknown): PluginTaskPrefs {
  if (!raw || typeof raw !== 'object') return { errand: {}, sessions: {} };
  const errandRaw = (raw as { errand?: unknown }).errand;
  const errand: PluginTaskPrefs['errand'] = {};
  if (errandRaw && typeof errandRaw === 'object') {
    for (const [ghostId, cfgRaw] of Object.entries(errandRaw as Record<string, unknown>)) {
      const cfg = normalizeConfig(cfgRaw, isMekaAutoReviewModelPrefsId(ghostId));
      if (Object.keys(cfg).length > 0) errand[ghostId] = cfg;
    }
  }
  const sessionsRaw = (raw as { sessions?: unknown }).sessions;
  const sessions: PluginTaskPrefs['sessions'] = {};
  if (sessionsRaw && typeof sessionsRaw === 'object') {
    for (const [ghostId, v] of Object.entries(sessionsRaw as Record<string, unknown>)) {
      if (typeof v === 'string' && v.length > 0 && v.length <= 128) sessions[ghostId] = v;
    }
  }
  return { errand, sessions };
}

function createStore(): OverrideSettingsFile<PluginTaskPrefs> {
  const file = createOverrideSettingsFile<PluginTaskPrefs>({
    filePath: () => ownerScopedUserDataPath('ghost-errand-prefs.json'),
    defaults: DEFAULTS,
    normalize,
    log,
    label: 'ghost-errand-prefs',
    preserveUnreadableFile: true,
  });
  return {
    ...file,
    commitAtomic: (mutation, options) => file.commitAtomic((current, overrides) => {
      const change = typeof mutation === 'function' ? mutation(current, overrides) : mutation;
      const errand = change.set?.errand;
      if (!errand) return change;
      const projected = Object.fromEntries(
        Object.entries(errand).map(([id, config]) => [id, projectPluginTaskConfig(config)]),
      );
      return { ...change, set: { ...change.set, errand: projected } };
    }, options),
  };
}

let store = createStore();
const mekaModelListeners = new Set<() => void>();

export function onMekaAutoReviewModelChanged(listener: () => void): () => void {
  mekaModelListeners.add(listener);
  return () => { mekaModelListeners.delete(listener); };
}

function mekaModelConfig(config: PluginTaskConfig): PluginTaskConfig {
  const { agentKind, model, providerId, agentDeviceId, effort, fastMode, modelGroup } = projectPluginTaskConfig(config);
  return model && agentKind ? { agentKind, model, providerId, agentDeviceId, effort, fastMode, modelGroup }
    : modelGroup ? { modelGroup } : {};
}

function readMekaModelConfig(errand: PluginTaskPrefs['errand'], ghostId: string): PluginTaskConfig {
  const canonical = errand[MEKA_AUTO_REVIEW_MODEL_PREFS_ID];
  if (canonical?.model || canonical?.modelGroup) return mekaModelConfig(canonical);
  const candidates = [errand[ghostId], ...Object.keys(errand).sort()
    .filter(isMekaAutoReviewModelPrefsId).map(id => errand[id])];
  const legacy = candidates.find(config => config?.modelGroup || (config?.model && config.agentKind));
  return legacy ? mekaModelConfig(legacy) : {};
}

export function inspectGhostErrandPrefs(root: string) {
  return inspectSettingsJson(path.join(root, 'ghost-errand-prefs.json'), raw => {
    validateOptionalSettingsFields(raw, { errand: isSettingsRecord });
    if (isSettingsRecord(raw.errand)) for (const config of Object.values(raw.errand)) {
      if (!isSettingsRecord(config)) throw new Error('invalid errand preferences');
      const normalized = normalizeConfig(config);
      for (const key of ['agentKind', 'model', 'effort', 'fastMode', 'providerId', 'modelGroup', 'permissionMode', 'workingDir']) {
        if (key === 'modelGroup' && isModelGroupId(config.modelGroup)) continue;
        if (Object.hasOwn(config, key) && !Object.hasOwn(normalized, key)) throw new Error('invalid errand preference');
      }
    }
    const prefs = normalize({ errand: raw.errand });
    return { ...prefs, errand: projectPluginTaskConfigs(prefs.errand) };
  });
}

export interface PluginTaskConfigValidationContext {
  ghostId?: string;
}

type PluginTaskConfigValidator = (
  config: PluginTaskConfig, previous?: PluginTaskConfig, context?: PluginTaskConfigValidationContext,
) => Promise<void>;
let validateSelection: PluginTaskConfigValidator | null = null;
export function setPluginTaskConfigValidator(
  validator: PluginTaskConfigValidator,
  selfDeviceId?: () => string | null,
): void {
  validateSelection = validator;
  readSelfDeviceId = selfDeviceId ?? (() => null);
}
export async function validatePluginTaskConfig(
  raw: unknown, previous?: PluginTaskConfig | null, context?: PluginTaskConfigValidationContext,
): Promise<void> {
  const autoReview = context?.ghostId !== undefined && isMekaAutoReviewModelPrefsId(context.ghostId);
  const config = normalizeConfig(raw, autoReview);
  if (raw && typeof raw === 'object') {
    for (const key of ['agentKind', 'model', 'providerId', 'agentDeviceId', 'modelGroup', 'effort', 'fastMode', 'permissionMode', 'workingDir'] as const) {
      const value = (raw as Record<string, unknown>)[key];
      if (key === 'agentDeviceId' && value === null) continue;
      if (key === 'modelGroup' && isModelGroupId(value)) continue;
      if (value !== undefined && config[key] === undefined) {
        throw new Error(`任务配置 ${key} 无效，请重新选择`);
      }
    }
  }
  const hasRoute = config.agentKind || config.model || config.providerId;
  if (autoReview ? !hasRoute && !config.modelGroup && !config.agentDeviceId
    : !hasRoute && config.effort === undefined && config.fastMode === undefined) return;
  if (!validateSelection) throw new Error('模型服务尚未就绪，请稍后重试');
  await validateSelection(projectPluginTaskConfig(config), previous ? projectPluginTaskConfig(previous) : undefined, context);
}

type LegacyPinMerge =
  | { kind: 'ignored' }
  | { kind: 'kept' }
  | { kind: 'migrated'; config: PluginTaskConfig };

function mergeLegacyPin(current: PluginTaskConfig, pin: string): LegacyPinMerge {
  const route = decodeCatalogModelPin(pin);
  if (!route || route.agentDeviceId) return { kind: 'ignored' };
  if (current.model !== undefined) return { kind: 'kept' };
  const rest: PluginTaskConfig = { ...current };
  delete rest.effort;
  delete rest.fastMode;
  delete rest.agentDeviceId;
  const next = normalizeConfig({
    ...rest,
    agentKind: route.agentKind === 'claude-code' ? 'cc' : 'codex',
    providerId: route.providerId,
    model: route.model,
  });
  if (next.model === undefined || next.providerId === undefined) return { kind: 'ignored' };
  return { kind: 'migrated', config: next };
}

function projectLegacyPins(
  errand: Record<string, PluginTaskConfig>,
  legacy: Record<string, string | null>,
): Record<string, PluginTaskConfig> {
  const projected: Record<string, PluginTaskConfig> = { ...errand };
  for (const [ghostId, pin] of Object.entries(legacy)) {
    if (pin === null) continue;
    const merged = mergeLegacyPin(projected[ghostId] ?? {}, pin);
    if (merged.kind === 'migrated') projected[ghostId] = merged.config;
  }
  return projected;
}

function readLegacyPinsForProjection(): Record<string, string | null> | null {
  try {
    return readLegacyOneshotPins();
  } catch (error) {
    log.warn('legacy plugin oneshot pins unavailable for projection', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

const legacyPinMigrationDone = new Set<string>();

function migrateLegacyOneshotPins(): void {
  if (!desktopTaskWriter.accepting) return;
  let scope: string;
  try {
    scope = ownerScopedUserDataPath(GHOST_CINDY_PREFS_FILE);
  } catch {
    return;
  }
  if (legacyPinMigrationDone.has(scope)) return;
  try {
    const legacy = readLegacyOneshotPins();
    if (legacy) {
      assertGhostPrefsWritable('ghost-errand-prefs.json');
      store.invalidateIfChanged();
      const errand = projectPluginTaskConfigs(store.read().errand);
      const migrated: string[] = [];
      const kept: string[] = [];
      const dropped: string[] = [];
      for (const [ghostId, pin] of Object.entries(legacy)) {
        if (pin === null) continue;
        const merged = mergeLegacyPin(errand[ghostId] ?? {}, pin);
        if (merged.kind === 'kept') {
          kept.push(ghostId);
          continue;
        }
        if (merged.kind === 'ignored') {
          dropped.push(ghostId);
          continue;
        }
        errand[ghostId] = merged.config;
        migrated.push(ghostId);
      }
      if (migrated.length > 0) store.writePatch({ errand });
      clearLegacyOverrides();
      log.info('legacy plugin oneshot pins migrated to plugin model preference', {
        source: GHOST_CINDY_PREFS_FILE,
        migrated,
        keptExistingModel: kept,
        droppedUnsupportedPins: dropped,
      });
    }
    legacyPinMigrationDone.add(scope);
  } catch (error) {
    log.warn('legacy plugin oneshot pin migration failed; will retry', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function readPluginTaskConfig(ghostId: string, options?: { allowMigrate?: boolean }): PluginTaskConfig {
  if (options?.allowMigrate !== false) migrateLegacyOneshotPins();
  store.invalidateIfChanged();
  const errand = store.read().errand;
  return isMekaAutoReviewModelPrefsId(ghostId) ? readMekaModelConfig(errand, MEKA_AUTO_REVIEW_MODEL_PREFS_ID)
    : projectPluginTaskConfig(errand[ghostId] ?? {});
}

export function readAllPluginTaskConfigs(options?: { allowMigrate?: boolean }): Record<string, PluginTaskConfig> {
  if (options?.allowMigrate !== false) {
    migrateLegacyOneshotPins();
  }
  store.invalidateIfChanged();
  let errand = store.read().errand;
  if (options?.allowMigrate === false) {
    const legacy = readLegacyPinsForProjection();
    if (legacy) errand = projectLegacyPins(errand, legacy);
  }
  return projectPluginTaskConfigs(errand);
}

export function readAllPluginTaskConfigsStrict(): Record<string, PluginTaskConfig> {
  store.invalidateIfChanged();
  let errand = store.readStrict().errand;
  const legacy = readLegacyOneshotPinsStrict();
  if (legacy) errand = projectLegacyPins(errand, legacy);
  return projectPluginTaskConfigs(errand);
}

export function writePluginTaskConfig(ghostId: string, config: unknown): PluginTaskConfig {
  desktopTaskWriter.assertOpen();
  assertGhostPrefsWritable('ghost-errand-prefs.json');
  migrateLegacyOneshotPins();
  store.invalidateIfChanged();
  const errand = projectPluginTaskConfigs(store.read().errand);
  const autoReview = isMekaAutoReviewModelPrefsId(ghostId);
  const normalized = normalizeConfig(config, autoReview);
  if (autoReview) {
    const cfg = mekaModelConfig(normalized);
    for (const id of Object.keys(errand).filter(isMekaAutoReviewModelPrefsId)) {
      const { permissionMode, workingDir } = errand[id];
      if (permissionMode || workingDir) errand[id] = { permissionMode, workingDir };
      else delete errand[id];
    }
    if (cfg.model || cfg.modelGroup) errand[MEKA_AUTO_REVIEW_MODEL_PREFS_ID] = { ...errand[MEKA_AUTO_REVIEW_MODEL_PREFS_ID], ...cfg };
    store.writePatch({ errand });
    for (const listener of mekaModelListeners) listener();
    return cfg;
  }
  const cfg = projectPluginTaskConfig(normalized);
  if (Object.keys(cfg).length === 0) delete errand[ghostId];
  else errand[ghostId] = cfg;
  store.writePatch({ errand });
  log.info('ghost errand config written', { ghostId, keys: Object.keys(cfg) });
  return cfg;
}

export function readGhostErrandSessionId(ghostId: string, sessionKey?: string): string | null {
  store.invalidateIfChanged();
  return store.read().sessions[sessionMapKey(ghostId, sessionKey)] ?? null;
}

export function writeGhostErrandSessionId(
  ghostId: string,
  sessionId: string | null,
  sessionKey?: string,
): void {
  desktopTaskWriter.assertOpen();
  assertGhostPrefsWritable('ghost-errand-prefs.json');
  store.invalidateIfChanged();
  const key = sessionMapKey(ghostId, sessionKey);
  const sessions = { ...store.read().sessions };
  if (sessionId === null) delete sessions[key];
  else sessions[key] = sessionId;
  store.writePatch({ sessions });
  log.info('ghost errand session mapping written', { ghostId, sessionKey: sessionKey ?? null, sessionId });
}

export const __testing = {
  normalize,
  normalizeConfig,
  sessionMapKey,
  resetLegacyPinMigration: () => legacyPinMigrationDone.clear(),
};
export const getHostPluginErrandStore = () => store;
