import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { BrowserWindow, ipcMain } from 'electron';
import { eq } from 'drizzle-orm';
import { installedGhostStoragePart } from '../../shared/pluginIdentity.js';
import { getActiveDataOwnerPushStamp, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAuthState } from '../authManager.js';
import { findGhostForInstanceId, getConnectionTokenProvider } from '../cindy-brain/index.js';
import { runMekaApprovedExecutor } from '../cindy-brain/mekaSubmitApproval.js';
import { getCurrentDbClientSnapshot, onCurrentDbClientInstalled } from '../localDb/client/current.js';
import { retainDbClient } from '../localDb/client/pendingOperations.js';
import { sessions } from '../localDb/schema.js';
import { getMekaProjectById } from '../localDb/ipc/mekaProjects.js';
import { createLogger } from '../logger.js';
import { setMekaRuntimeSubmitService } from '../mcp-integrations/meka-runtime-mcp.js';
import { createMekaPsbSubmitClient } from '../meka-psb/mekaPsbSubmitClient.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import { isTrustedTopLevelCindyRendererEvent, isTrustedCindyRendererWindow } from '../security/trustedAppRenderer.js';
import { createMekaSubmitDesktopWorkspacePorts, type MekaSubmitWrite } from './mekaSubmitAdapters.desktop.js';
import { createMekaSubmitEngine, type MekaHostSubmitService, type MekaSubmitPayload } from './mekaSubmitEngine.js';
import { registerMekaSubmitIpcHandlers } from './mekaSubmitIpc.js';
import { createMekaSubmitStore } from './mekaSubmitStore.js';

const mekaSubmitLog = createLogger('meka-host-submit');
const mekaApproval = new AsyncLocalStorage<{ write: MekaSubmitWrite; used: boolean; isCurrent: () => boolean }>();
const mekaDefined = <T extends object>(input: T): T =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as T;
const mekaPermissionDenied = { ok: false, errorCode: 'PERMISSION_DENIED', outcomeKnown: true };

function mekaReadContext() {
  const snapshot = getCurrentDbClientSnapshot();
  const stamp = getActiveDataOwnerPushStamp();
  if (!snapshot || !stamp.dataOwnerId || snapshot.userId !== stamp.dataOwnerId || isAppSessionBoundaryPending()) return null;
  const isCurrent = () => {
    const latest = getActiveDataOwnerPushStamp();
    return !isAppSessionBoundaryPending() && getCurrentDbClientSnapshot() === snapshot &&
      latest.dataOwnerId === stamp.dataOwnerId && latest.ownerGeneration === stamp.ownerGeneration;
  };
  return {
    store: createMekaSubmitStore<MekaSubmitPayload>({ db: snapshot.client.drizzle }), isCurrent,
    dbIdentity: snapshot.client,
    retainExecutionDb: () => retainDbClient(snapshot.client),
    async hasSession(sessionId: string) {
      if (!isCurrent()) return false;
      const row = await snapshot.client.drizzle.select({ id: sessions.id }).from(sessions)
        .where(eq(sessions.id, sessionId)).get();
      return !!row && isCurrent();
    },
  };
}

let mekaSubmitService: MekaHostSubmitService | undefined;
let mekaRecovery: { epoch: number; work: Promise<void> } | undefined;

function mekaRecoverOnReady() {
  const snapshot = getCurrentDbClientSnapshot();
  if (!snapshot || !mekaReadContext()) return;
  if (mekaRecovery?.epoch === snapshot.clientEpoch) return mekaRecovery.work;
  const work = Promise.resolve().then(async () => {
    if (snapshot !== getCurrentDbClientSnapshot() || !mekaReadContext()) {
      if (mekaRecovery?.epoch === snapshot.clientEpoch) mekaRecovery = undefined;
      return;
    }
    await getMekaHostSubmitService().recoverInterruptedExecutions();
  }).catch(() => {
    mekaSubmitLog.warn('Submit recovery could not complete');
  });
  mekaRecovery = { epoch: snapshot.clientEpoch, work };
  return work;
}

export function getMekaHostSubmitService(): MekaHostSubmitService {
  if (mekaSubmitService) return mekaSubmitService;
  const psb = createMekaPsbSubmitClient({
    getAuthState, getPsbOrigin: () => resolvePsbEndpoint().origin, isOwnerTransitioning: isAppSessionBoundaryPending,
    tokens: {
      getToken: input => getConnectionTokenProvider().getToken(input),
      invalidate: input => getConnectionTokenProvider().invalidate(input),
    },
    fetch: (input, init) => globalThis.fetch(input, init),
  });
  const workspace = createMekaSubmitDesktopWorkspacePorts({
    consumeWriteAuthorization(write) {
      const approval = mekaApproval.getStore();
      if (!approval || approval.used || !approval.isCurrent() || !isDeepStrictEqual(approval.write, write)) return false;
      approval.used = true;
      return true;
    },
    // The workspace adapter parses mcpr:<instanceId> directly and checks local
    // project bindings. PsbRemoteSession exposes a PSB workspaceId/clientId;
    // neither identifies a Router instance. Without an authoritative mapping
    // for psb:<sessionId>, the adapter reports the missing binding before Router I/O.
    resolveMekaPsbRouterInstance: async () => null,
  });
  mekaSubmitService = createMekaSubmitEngine({
    context() {
      const context = mekaReadContext();
      if (!context) return null;
      return { ...context, async hasSession(sessionId) {
        await mekaRecoverOnReady();
        return context.isCurrent() && context.hasSession(sessionId);
      } };
    },
    workspace, psb,
    async resolveMekaP4RepoKey(sessionId) {
      const snapshot = getCurrentDbClientSnapshot();
      if (!snapshot) return;
      const row = await snapshot.client.drizzle.select({ projectId: sessions.mekaProjectId }).from(sessions)
        .where(eq(sessions.id, sessionId)).get();
      if (!row?.projectId || getCurrentDbClientSnapshot() !== snapshot) return;
      const project = await getMekaProjectById(row.projectId);
      if (project && !project.configUnavailable && /^[a-z0-9._-]+$/i.test(project.name) &&
          getCurrentDbClientSnapshot() === snapshot) return 'p4:' + project.name;
    },
    async executeMekaP4(sessionId, directory, input, isCurrent) {
      const ghost = findGhostForInstanceId('meka-p4');
      if (!ghost || !isCurrent()) return mekaPermissionDenied;
      const executorInstanceId = installedGhostStoragePart(ghost);
      const args = mekaDefined(input);
      const { changelist, ...fields } = args;
      const wire = { ...fields, ...(typeof changelist === 'number' ? { changelist } : {}) };
      const entry = { instanceId: executorInstanceId, ghostId: executorInstanceId, tool: 'p4_submit', args: wire,
        targetId: sessionId, receipt: randomUUID() };
      return mekaApproval.run({ write: { kind: 'p4', sessionId, directory, executorInstanceId, args }, used: false, isCurrent },
        () => runMekaApprovedExecutor({ entry, sessionId, isCurrent, used: false },
          () => workspace.executeP4Submit(sessionId, args)));
    },
    async executeMekaGit(projectId, input, isCurrent) {
      const normalized = mekaDefined(input);
      return mekaApproval.run({ write: { kind: 'git', projectId, input: normalized }, used: false, isCurrent },
        () => workspace.executeGitSubmit(projectId, normalized));
    },
    warnMekaRecovery(unrecoverableRunIds) {
      mekaSubmitLog.warn('Interrupted submit rows require manual verification', { unrecoverableRunIds });
    },
  });
  return mekaSubmitService;
}

export function subscribeMekaHostSubmitEvents(listener: Parameters<MekaHostSubmitService['subscribe']>[0]) {
  return getMekaHostSubmitService().subscribe(listener);
}

let mekaIpcRegistered = false;
export function registerMekaHostSubmitIpc(): void {
  if (mekaIpcRegistered) return;
  mekaIpcRegistered = true;
  setMekaRuntimeSubmitService(() => getMekaHostSubmitService());
  registerMekaSubmitIpcHandlers({
    handle: (channel, handler) => ipcMain.handle(channel, handler),
    trusted: isTrustedTopLevelCindyRendererEvent, ownerStamp: getActiveDataOwnerPushStamp,
    isCurrent(stamp) {
      const latest = getActiveDataOwnerPushStamp();
      return !!stamp.dataOwnerId && !isAppSessionBoundaryPending() && latest.dataOwnerId === stamp.dataOwnerId &&
        latest.ownerGeneration === stamp.ownerGeneration;
    },
    windows: () => BrowserWindow.getAllWindows().filter(isTrustedCindyRendererWindow),
    service: getMekaHostSubmitService(),
  });
}

let mekaRecoveryRegistered = false;
export function startMekaHostSubmitRecovery(): void {
  if (mekaRecoveryRegistered) return;
  mekaRecoveryRegistered = true;
  const recover = () => {
    // The DB readiness event can fire within account installation.
    setImmediate(() => { void mekaRecoverOnReady(); });
  };
  onCurrentDbClientInstalled(recover);
  recover();
}
