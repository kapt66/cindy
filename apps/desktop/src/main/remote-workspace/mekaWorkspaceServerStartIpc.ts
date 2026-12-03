import { ipcMain } from 'electron';
import { eq } from 'drizzle-orm';

import { MEKA_WORKSPACE_SERVER_START_CHANNEL, type MekaWorkspaceServerStartRequest } from '../../shared/meka-workspace-server-start.js';
import { installedGhostStoragePart } from '../../shared/pluginIdentity.js';
import { ghostInstallApprovalToken } from '../../shared/ghost.js';
import { mcprRouteMatches } from '../../shared/mcpr-plugin-capability.js';
import { hasMekaAssistantBinding } from '../../shared/mekaAssistantSession.js';
import { readMekaWorkspaceBindings } from '../../shared/meka-workspace-bindings.js';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAuthState } from '../authManager.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { createMekaWorkspaceServerStart } from './mekaWorkspaceServerStart.js';

const MEKA_SERVER_PLUGIN = 'mcpr-project-manager';
const MEKA_SERVER_START_ROUTES = ['server-runtime.build.status', 'server-runtime.build.start', 'server-runtime.build.artifact'] as const;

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
    const { dataOwnerId, ownerGeneration } = getAuthState();
    return JSON.stringify([dataOwnerId, ownerGeneration]);
  };
  const run = createMekaWorkspaceServerStart({
    captureOwner: mekaOwner,
    isOwnerCurrent: (owner) => !isAppSessionBoundaryPending() && owner === mekaOwner(),
    async resolve({ sessionId, projectId }, isCurrent) {
      const [{ getDbClient }, { sessions }, { getMekaProjectById }, { getMekaRouterService },
        { findGhostForInstanceId, getGhostPipeDispatcher }, { isGhostDisabledForWorkdir }] = await Promise.all([
        import('../localDb/client/current.js'),
        import('../localDb/schema.js'),
        import('../localDb/ipc/mekaProjects.js'),
        import('../meka-settings/ipc.js'),
        import('../cindy-brain/index.js'),
        import('../cindy-brain/ghostWorkdirPrefs.js'),
      ]);
      const [row] = await getDbClient().drizzle.select({
        mekaProjectId: sessions.mekaProjectId, mekaRoleId: sessions.mekaRoleId,
        remoteHostId: sessions.remoteHostId, agentDeviceId: sessions.agentDeviceId,
        workingDir: sessions.workingDir,
      }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
      if (row?.mekaProjectId !== projectId || !hasMekaAssistantBinding(row) || row.remoteHostId || row.agentDeviceId ||
          !row.workingDir || !/^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\])/.test(row.workingDir) ||
          /^\/(?:psb-remote|mcpr)(?:\/|$)/.test(row.workingDir)) return null;
      const project = await getMekaProjectById(projectId);
      if (!project?.path || project.configUnavailable || !isCurrent()) return null;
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
          isGhostDisabledForWorkdir(key, row.workingDir)) {
        return { bindings, plugin: 'plugin-unsupported' };
      }
      return {
        bindings,
        plugin: {
          key: JSON.stringify([key, approval, ghost.manifest.version]),
          async call(operation, instanceId) {
            const installed = findGhostForInstanceId(key);
            if (!installed?.enabled || installed.approval.state !== 'approved' ||
                ghostInstallApprovalToken(installed.approval) !== approval ||
                installed.manifest.version !== ghost.manifest.version ||
                isGhostDisabledForWorkdir(key, row.workingDir)) return null;
            const reply = await getGhostPipeDispatcher().callGhostTool({
              ghostId: key,
              sessionId,
              tool: 'call_tool',
              args: { name: operation, args: { instanceId } },
            });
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
