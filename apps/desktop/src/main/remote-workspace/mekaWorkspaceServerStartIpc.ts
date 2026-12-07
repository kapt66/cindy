import { readFileSync } from 'node:fs';
import path from 'node:path';
import { app, ipcMain } from 'electron';
import { eq } from 'drizzle-orm';

import { MEKA_WORKSPACE_SERVER_START_CHANNEL, type MekaWorkspaceServerStartRequest } from '../../shared/meka-workspace-server-start.js';
import { installedGhostStoragePart } from '../../shared/pluginIdentity.js';
import { ghostInstallApprovalToken } from '../../shared/ghost.js';
import { mcprRouteMatches } from '../../shared/mcpr-plugin-capability.js';
import { hasMekaAssistantBinding } from '../../shared/mekaAssistantSession.js';
import { readMekaWorkspaceBindings } from '../../shared/meka-workspace-bindings.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAuthState } from '../authManager.js';
import { findGhostForInstanceId, getGhostPipeDispatcher } from '../cindy-brain/index.js';
import { isGhostDisabledForWorkdir } from '../cindy-brain/ghostWorkdirPrefs.js';
import { getDbClient } from '../localDb/client/current.js';
import { getMekaProjectById } from '../localDb/ipc/mekaProjects.js';
import { sessions } from '../localDb/schema.js';
import { classifyRemoteSessionTransport } from '../maker-host/remote-session-routing.js';
import { getMekaRouterService } from '../meka-settings/ipc.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { getPsbRemoteService } from './index.js';
import { createMekaWorkspaceServerStart, MEKA_SERVER_START_NOT_DISPATCHED } from './mekaWorkspaceServerStart.js';

const MEKA_SERVER_PLUGIN = 'mcpr-project-manager';
const MEKA_SERVER_START_ROUTES = ['server-runtime.build.status', 'server-runtime.build.start', 'server-runtime.build.artifact'] as const;

function isCurrentServerBinding(projectId: string, instanceId: string): boolean {
  try {
    // Ghost's final dispatch guard is synchronous. Read the same atomically replaced settings as the router service.
    const settings = JSON.parse(readFileSync(path.join(app.getPath('userData'), 'meka-assistant-settings.json'), 'utf8')) as
      { projectRemoteInstanceIds?: Record<string, unknown> } | null;
    const values = settings?.projectRemoteInstanceIds?.[projectId];
    if (!Array.isArray(values)) return false;
    const ids = new Set(values.flatMap(value => typeof value === 'string' && value.trim() ? [value.trim()] : []));
    return ids.size === 1 && ids.has(instanceId);
  } catch {
    return false;
  }
}

function readMekaServerStartRequest(raw: unknown): MekaWorkspaceServerStartRequest | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const { sessionId, projectId, expectedInstanceId, action } = value;
  const validId = (id: unknown): id is string =>
    typeof id === 'string' && id === id.trim() && id.length > 0 && id.length <= 128;
  if (!validId(sessionId) || !validId(projectId)) return null;
  if (action === 'read') return { sessionId, projectId, action };
  if (action === 'start' && validId(expectedInstanceId)) return { sessionId, projectId, action, expectedInstanceId };
  return null;
}

export function registerMekaWorkspaceServerStartIpc(): void {
  const mekaOwner = () => {
    const { dataOwnerId, ownerGeneration, user } = getAuthState();
    return {
      scope: dataOwnerId ? JSON.stringify([dataOwnerId, user?.orgId ?? user?.orgSlug ?? null]) : null,
      generation: ownerGeneration,
      membership: user?.id ?? null,
    };
  };
  const readSession = async (sessionId: string) => {
    const [row] = await getDbClient().drizzle.select({
      mekaProjectId: sessions.mekaProjectId, mekaRoleId: sessions.mekaRoleId,
      remoteHostId: sessions.remoteHostId, agentDeviceId: sessions.agentDeviceId,
      workingDir: sessions.workingDir, status: sessions.status,
    }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    return row;
  };
  const run = createMekaWorkspaceServerStart({
    captureOwner: mekaOwner,
    ownerScope: owner => owner.scope,
    isOwnerCurrent: (owner) => {
      const latest = mekaOwner();
      return !isAppSessionBoundaryPending() && owner.scope === latest.scope &&
        owner.generation === latest.generation && owner.membership === latest.membership;
    },
    async resolvePsb({ sessionId, projectId }, isCurrent) {
      const row = await readSession(sessionId);
      if (!isCurrent() || !row || row.status === 'deleted') return 'unavailable';
      if (classifyRemoteSessionTransport(row.remoteHostId) !== 'psb') {
        return row.mekaProjectId === projectId && hasMekaAssistantBinding(row) ? null : 'unavailable';
      }
      const psbSessionId = parsePsbRemoteHostId(row.remoteHostId);
      if (!psbSessionId || row.agentDeviceId || (row.mekaProjectId && row.mekaProjectId !== projectId)) {
        return 'unavailable';
      }
      const service = getPsbRemoteService();
      const { session, workspace } = await service.sessionStatus(psbSessionId);
      if (!isCurrent() || session.id !== psbSessionId || session.workspaceId !== workspace.id) return 'unavailable';
      const latest = await readSession(sessionId);
      if (!isCurrent() || !latest || latest.status === 'deleted' || latest.remoteHostId !== row.remoteHostId ||
          latest.mekaProjectId !== row.mekaProjectId || latest.agentDeviceId) return 'unavailable';
      return { workspaceId: workspace.id, service };
    },
    async resolve({ sessionId, projectId }, isCurrent) {
      const row = await readSession(sessionId);
      if (!isCurrent() || row?.status === 'deleted' || row?.mekaProjectId !== projectId ||
          !hasMekaAssistantBinding(row) || row.agentDeviceId) return null;
      const transport = classifyRemoteSessionTransport(row.remoteHostId);
      if (transport !== 'local' && transport !== 'psb') return null;
      const project = await getMekaProjectById(projectId);
      if (!project?.path || project.configUnavailable || !isCurrent()) return null;
      const workdir = transport === 'psb' ? project.path : row.workingDir;
      if (!workdir || !/^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\])/.test(workdir) ||
          /^\/(?:psb-remote|mcpr)(?:\/|$)/.test(workdir)) return null;
      const router = getMekaRouterService();
      const bindings = await readMekaWorkspaceBindings({
        getProjectBindings: router.listProjectBindings, get: router.getConnectionStatus, listInstances: router.listInstances,
      }, projectId, isCurrent);
      if (bindings.status !== 'bound') return { bindings };
      const ghost = findGhostForInstanceId(MEKA_SERVER_PLUGIN);
      if (!ghost) return { bindings, plugin: 'plugin-missing' };
      const key = installedGhostStoragePart(ghost);
      const approval = ghostInstallApprovalToken(ghost.approval);
      const routes = ghost.manifest.mcpr?.routes;
      if (!ghost.enabled || ghost.approval.state !== 'approved' ||
          !routes || !MEKA_SERVER_START_ROUTES.every((route) => routes.some((pattern) => mcprRouteMatches(pattern, route))) ||
          !ghost.manifest.tools?.some((tool) => tool.name === 'call_tool') ||
          isGhostDisabledForWorkdir(key, workdir)) {
        return { bindings, plugin: 'plugin-unsupported' };
      }
      return {
        bindings,
        plugin: {
          key: JSON.stringify([key, approval, ghost.manifest.version]),
          async call(operation, instanceId) {
            const starting = operation === 'start_servers';
            const canDispatch = () => {
              const installed = findGhostForInstanceId(key);
              return isCurrent() && !!installed?.enabled && installed.approval.state === 'approved' &&
                ghostInstallApprovalToken(installed.approval) === approval &&
                installed.manifest.version === ghost.manifest.version && !isGhostDisabledForWorkdir(key, workdir) &&
                (!starting || isCurrentServerBinding(projectId, instanceId));
            };
            if (starting) {
              const latest = await readSession(sessionId).catch(() => undefined);
              if (!latest || latest.status === 'deleted' || latest.mekaProjectId !== projectId ||
                  latest.mekaRoleId !== row.mekaRoleId || latest.remoteHostId !== row.remoteHostId ||
                  latest.agentDeviceId || latest.workingDir !== row.workingDir) return MEKA_SERVER_START_NOT_DISPATCHED;
            }
            if (!canDispatch()) return starting ? MEKA_SERVER_START_NOT_DISPATCHED : null;
            let dispatchDenied = false;
            const reply = await getGhostPipeDispatcher().callGhostTool({
              ghostId: key,
              sessionId,
              tool: 'call_tool',
              args: { name: operation, args: { instanceId } },
              isCurrent: () => {
                const allowed = canDispatch();
                if (!allowed) dispatchDenied = true;
                return allowed;
              },
            });
            if (starting && dispatchDenied) return MEKA_SERVER_START_NOT_DISPATCHED;
            if (reply.ok) return reply.result;
            if (operation === 'meka_server_start_status' && reply.errorCode === 'UNKNOWN_OPERATION') {
              return { result: { instanceId, status: 'plugin-unsupported' } };
            }
            return null;
          },
        },
      };
    },
  });
  ipcMain.handle(MEKA_WORKSPACE_SERVER_START_CHANNEL, (event, raw: unknown) => {
    assertTrustedAppRendererEvent(event);
    const request = readMekaServerStartRequest(raw);
    return request && !isAppSessionBoundaryPending() ? run(request) : { status: 'unavailable' };
  });
}
