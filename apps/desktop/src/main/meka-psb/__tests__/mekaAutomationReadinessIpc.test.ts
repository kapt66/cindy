import type { IpcMain } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, MEKA_AUTOMATION_READINESS_IPC,
  type MekaAutomationReadinessStatus } from '../../../shared/meka-automation-readiness.js';
import { registerMekaAutomationReadinessIpc } from '../mekaAutomationReadinessIpc.js';

const { writePatchAtomic, getStatus, reportNow, readStored, modelListeners, setActiveSlots, notifyServerReachable, readRuntime, schedulerReadiness, storeOptions } = vi.hoisted(() => ({
  writePatchAtomic: vi.fn(),
  getStatus: vi.fn<() => unknown>(() => ({ lastError: 'network', lastErrorDetail: 'EAI_AGAIN' })),
  reportNow: vi.fn<() => Promise<MekaAutomationReadinessStatus>>(),
  readStored: vi.fn<() => Record<string, unknown>>(() => ({ enabled: true, maxConcurrency: 3 })),
  modelListeners: new Set<() => void>(), setActiveSlots: vi.fn(), notifyServerReachable: vi.fn(),
  readRuntime: vi.fn(),
  schedulerReadiness: { schedulerState: 'idle', activeSlots: 0, maxConcurrency: 3, lastSchedulerError: null },
  storeOptions: { current: undefined as { defaults: Record<string, unknown>; normalize: (raw: unknown) => Record<string, unknown> } | undefined },
}));

readRuntime.mockReturnValue(schedulerReadiness);
vi.mock('../mekaAutoReviewRuntime.js', () => ({ getMekaAutoReviewRuntimeSnapshot: readRuntime }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => 'scope', getActiveAppSession: () => ({ dataOwnerId: 'owner' }),
  isAppSessionBoundaryPending: () => false, ownerScopedUserDataPath: vi.fn(),
}));
vi.mock('../../cindy-brain/pluginTaskPrefsStore.js', () => ({
  onMekaAutoReviewModelChanged: (listener: () => void) => { modelListeners.add(listener); return () => modelListeners.delete(listener); },
  readPluginTaskConfig: () => ({ modelGroup: 'review-group' }),
}));
vi.mock('../../maker-host/override-settings-file.js', () => ({
  createOverrideSettingsFile: (options: { defaults: Record<string, unknown>; normalize: (raw: unknown) => Record<string, unknown> }) => {
    storeOptions.current = options;
    return { writePatchAtomic, invalidateIfChanged: vi.fn(), read: readStored };
  },
}));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: vi.fn() }));
vi.mock('../mekaAutomationReadinessService.js', () => ({
  startMekaAutomationReadinessService: () => ({
    getStatus, reportNow, setActiveSlots, notifyServerReachable, settingsChanged: vi.fn(), dispose: vi.fn(),
  }),
}));

function setup(deps: Partial<Parameters<ReturnType<typeof registerMekaAutomationReadinessIpc>['start']>[0]> = {}) {
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
  const ipc: Pick<IpcMain, 'handle' | 'removeHandler'> = {
    handle: (channel, listener) => { handlers.set(channel, listener); },
    removeHandler: channel => { handlers.delete(channel); },
  };
  const registration = registerMekaAutomationReadinessIpc(ipc);
  registration.start({ isOwnerTransitioning: () => false, ...deps } as Parameters<typeof registration.start>[0]);
  const invoke = (channel: string, input?: unknown) => handlers.get(channel)!({} as never, input);
  return { registration, invoke };
}

afterEach(() => vi.clearAllMocks());

const controlSignal = () => new AbortController().signal;
const current = () => true;
const settings = { ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, preferredEngine: 'pi' as const, modelSelection: { modelGroup: 'review-group' } };
const status: MekaAutomationReadinessStatus = {
  settings, lastReportedAt: null, lastSyncOk: false, lastError: null, availableEngines: [],
};

it('persists activation for the checked route and reports success only after the PSB acknowledgment', async ({ onTestFinished }) => {
  const ack = Promise.withResolvers<MekaAutomationReadinessStatus>();
  const evaluate = vi.fn(async () => ({ preferredEngine: 'pi' as const, availableEngines: ['pi' as const] }));
  const { registration } = setup({ evaluateAutoReviewReadiness: evaluate });
  onTestFinished(() => registration.dispose());
  getStatus.mockReturnValueOnce(status);
  reportNow.mockReturnValueOnce(ack.promise);
  const changed = vi.fn();
  registration.subscribeSettingsChange(changed);
  const settled = vi.fn();
  const result = registration.enableAndSync(current, controlSignal()).then(settled);
  await vi.waitFor(() => expect(reportNow).toHaveBeenCalledOnce());
  expect(writePatchAtomic).toHaveBeenCalledExactlyOnceWith({ enabled: true }, { assertWritable: expect.any(Function) });
  expect(changed).toHaveBeenCalledBefore(reportNow);
  expect(settled).not.toHaveBeenCalled();
  ack.resolve({ ...status, settings: { ...settings, enabled: true }, availableEngines: ['pi'], lastSyncOk: true });
  await result;
  expect(settled).toHaveBeenCalledExactlyOnceWith({ status: 'enabled', synced: true,
    readiness: { available: true, enabled: true, routeReady: true, lastSyncOk: true, ...schedulerReadiness } });
});

it('exposes the exact route reason without enabling, and rechecks authorization after evaluation', async ({ onTestFinished }) => {
  const route = { preferredEngine: 'pi' as const, availableEngines: [], reason: 'credential-unavailable' as const };
  const evaluate = vi.fn(async () => route);
  const { registration } = setup({ evaluateAutoReviewReadiness: evaluate });
  onTestFinished(() => registration.dispose());
  getStatus.mockReturnValueOnce(status).mockReturnValueOnce(status);
  const readiness = { available: true, enabled: false, routeReady: false, lastSyncOk: false, reason: route.reason, ...schedulerReadiness };
  await expect(registration.inspectReadiness(current, controlSignal())).resolves.toEqual(readiness);
  await expect(registration.enableAndSync(current, controlSignal())).resolves.toEqual({ status: 'model_unavailable', readiness, reason: route.reason });
  let authorized = true;
  evaluate.mockImplementationOnce(async () => { authorized = false; return route; });
  await expect(registration.enableAndSync(() => authorized, controlSignal())).resolves.toBeNull();
  expect(writePatchAtomic).not.toHaveBeenCalled();
  expect(reportNow).not.toHaveBeenCalled();
});

it('returns live scheduler diagnostics through the authorized readiness response', async ({ onTestFinished }) => {
  const route = { preferredEngine: 'pi' as const, availableEngines: ['pi' as const] };
  const evaluate = vi.fn(async () => route);
  const { registration } = setup({ evaluateAutoReviewReadiness: evaluate });
  onTestFinished(() => registration.dispose());
  getStatus.mockReturnValueOnce({ ...status, settings: { ...settings, enabled: true }, lastSyncOk: true })
    .mockReturnValueOnce({ ...status, settings: { ...settings, enabled: true }, lastSyncOk: true });
  const failure = { schedulerState: 'error', activeSlots: 1, maxConcurrency: 3, lastSchedulerError: 'HTTP 500 · Queue unavailable' };
  readRuntime.mockReturnValueOnce({ ...failure, lastPollAt: 12, preferredEngine: 'pi', modelLabel: 'selected-model' });
  await expect(registration.inspectReadiness(current, controlSignal())).resolves.toEqual({ available: true, enabled: true,
    routeReady: true, lastSyncOk: true, preferredEngine: 'pi', modelLabel: 'selected-model', ...failure });

  readRuntime.mockReturnValueOnce({ ...failure, lastPollAt: 13, preferredEngine: 'claude-code', modelLabel: null });
  await expect(registration.inspectReadiness(current, controlSignal())).resolves.toEqual({ available: true, enabled: true,
    routeReady: true, lastSyncOk: true, preferredEngine: 'claude-code', modelLabel: null, ...failure });

  let authorized = true;
  evaluate.mockImplementationOnce(async () => { authorized = false; return route; });
  await expect(registration.inspectReadiness(() => authorized, controlSignal())).resolves.toBeNull();
  expect(readRuntime).toHaveBeenCalledTimes(2);
});

it('identifies each invalid field and returns readiness diagnostics over IPC', async () => {
  const { registration, invoke } = setup();
  try {
    await expect(invoke(MEKA_AUTOMATION_READINESS_IPC.updateSettings, { enabled: 'true', maxConcurrency: 9 }))
      .rejects.toThrow(/enabled \(invalid_type\).*maxConcurrency \(too_big\)/u);
    expect(writePatchAtomic).not.toHaveBeenCalled();
    expect(invoke(MEKA_AUTOMATION_READINESS_IPC.getStatus)).toEqual({ lastError: 'network', lastErrorDetail: 'EAI_AGAIN' });
  } finally {
    registration.dispose();
  }
});

it('retains the filesystem code and redacts paths in save failures', async () => {
  const { registration, invoke } = setup();
  writePatchAtomic.mockRejectedValueOnce(Object.assign(new Error('permission denied, open /private/profile/settings.json'), { code: 'EACCES' }));
  try {
    await expect(invoke(MEKA_AUTOMATION_READINESS_IPC.updateSettings, { enabled: true }))
      .rejects.toThrow('EACCES · permission denied, open <path>');
  } finally {
    registration.dispose();
  }
});

it('shares current settings, slot reporting, and both settings change sources with the runtime', async () => {
  const { registration, invoke } = setup();
  const listener = vi.fn();
  const unsubscribe = registration.subscribeSettingsChange(listener);
  try {
    expect(registration.readSettings()).toMatchObject({ enabled: true, maxConcurrency: 3, modelSelection: { modelGroup: 'review-group' } });
    expect(registration.getStatusSnapshot()).toEqual(getStatus());
    registration.setActiveSlots(2);
    expect(setActiveSlots).toHaveBeenCalledWith(2);
    registration.notifyServerReachable();
    expect(notifyServerReachable).toHaveBeenCalledTimes(1);
    await invoke(MEKA_AUTOMATION_READINESS_IPC.updateSettings, { maxConcurrency: 3 });
    for (const notify of modelListeners) notify();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    for (const notify of modelListeners) notify();
    expect(listener).toHaveBeenCalledTimes(2);
  } finally {
    registration.dispose();
  }
  expect(modelListeners.size).toBe(0);
});

it('accepts concurrency values up to eight and defaults untouched stored settings to five', async () => {
  const { registration, invoke } = setup();
  try {
    expect(storeOptions.current?.defaults).toMatchObject({ maxConcurrency: 5 });
    expect(storeOptions.current?.normalize({ enabled: true, maxConcurrency: 5 })).toEqual({ enabled: true, maxConcurrency: 5 });
    expect(storeOptions.current?.normalize({ enabled: true, maxConcurrency: 8 })).toEqual({ enabled: true, maxConcurrency: 8 });
    expect(storeOptions.current?.normalize({ enabled: true, maxConcurrency: 9 })).toEqual(DEFAULT_MEKA_AUTO_REVIEW_SETTINGS);
    readStored.mockReturnValueOnce({ enabled: true });
    expect(registration.readSettings()).toMatchObject({ enabled: true, maxConcurrency: 5 });
    await invoke(MEKA_AUTOMATION_READINESS_IPC.updateSettings, { maxConcurrency: 5 });
    await invoke(MEKA_AUTOMATION_READINESS_IPC.updateSettings, { maxConcurrency: 8 });
    expect(writePatchAtomic).toHaveBeenNthCalledWith(1, { maxConcurrency: 5 }, { assertWritable: expect.any(Function) });
    expect(writePatchAtomic).toHaveBeenNthCalledWith(2, { maxConcurrency: 8 }, { assertWritable: expect.any(Function) });
    await expect(invoke(MEKA_AUTOMATION_READINESS_IPC.updateSettings, { maxConcurrency: 0 }))
      .rejects.toThrow(/maxConcurrency \(too_small\)/u);
  } finally {
    registration.dispose();
  }
});
