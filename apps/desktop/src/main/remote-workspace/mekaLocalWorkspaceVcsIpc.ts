import { ipcMain, type WebContents } from 'electron';
import { eq } from 'drizzle-orm';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { MEKA_LOCAL_WORKSPACE_VCS_CANCEL_CHANNEL, MEKA_LOCAL_WORKSPACE_VCS_CHANNEL } from '../../shared/meka-local-workspace-vcs.js';
import { hasMekaAssistantBinding } from '../../shared/mekaAssistantSession.js';
import { readMekaWorkspaceBindings } from '../../shared/meka-workspace-bindings.js';
import { mekaVcsRecord } from '../../shared/meka-workspace-vcs.js';
import { installedGhostStoragePart } from '../../shared/pluginIdentity.js';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAuthState } from '../authManager.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { createMekaLocalWorkspaceVcsReader } from './mekaLocalWorkspaceVcs.js';

function isMekaLocalVcsPath(value: string) {
  return path.isAbsolute(value) && !/^[\\/]{2}|^\/(?:psb-remote|mcpr)(?:\/|$)/.test(value);
}

export function registerMekaLocalWorkspaceVcsIpc(): void {
  const pending = new WeakMap<WebContents, string>();
  const read = createMekaLocalWorkspaceVcsReader({
    async resolve(sessionId) {
      const [{ getDbClient }, { sessions }, { getMekaProjectById }] = await Promise.all([
        import('../localDb/client/current.js'), import('../localDb/schema.js'), import('../localDb/ipc/mekaProjects.js'),
      ]);
      const [row] = await getDbClient().drizzle.select({
        mekaProjectId: sessions.mekaProjectId, mekaRoleId: sessions.mekaRoleId, workingDir: sessions.workingDir,
        remoteHostId: sessions.remoteHostId, agentDeviceId: sessions.agentDeviceId,
      }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
      if (!row?.mekaProjectId || !hasMekaAssistantBinding(row) || row.remoteHostId || row.agentDeviceId ||
          !row.workingDir || !isMekaLocalVcsPath(row.workingDir)) return null;
      const project = await getMekaProjectById(row.mekaProjectId);
      if (!project?.path || project.configUnavailable || !isMekaLocalVcsPath(project.path)) return null;
      const [root, directory] = await Promise.all([realpath(project.path), realpath(row.workingDir)]);
      const relative = path.relative(root, directory);
      if (!isMekaLocalVcsPath(root) || !isMekaLocalVcsPath(directory) || relative === '..' ||
          relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || !(await stat(directory)).isDirectory()) return null;
      return { projectId: row.mekaProjectId, directory };
    },
    async readP4(sessionId, directory) {
      const [{ findGhostForInstanceId, getGhostPipeDispatcher }, { isGhostDisabledForWorkdir }] = await Promise.all([
        import('../cindy-brain/index.js'), import('../cindy-brain/ghostWorkdirPrefs.js'),
      ]);
      const ghost = findGhostForInstanceId('meka-p4');
      const tool = ghost?.manifest.tools?.find((tool) => tool.name === 'p4_status');
      const scoped = mekaVcsRecord(mekaVcsRecord(tool?.parameters?.properties)?.mekaWorkspaceDirectory);
      if (!ghost?.enabled || ghost.approval.state !== 'approved' || scoped?.type !== 'string') return null;
      const ghostId = installedGhostStoragePart(ghost);
      if (isGhostDisabledForWorkdir(ghostId, directory)) return null;
      const reply = await getGhostPipeDispatcher().callGhostTool({
        ghostId, sessionId, tool: 'p4_status', args: { mekaWorkspaceDirectory: directory }, timeoutMs: 15_000,
      });
      return reply.ok ? reply.result : null;
    },
    async readBindings(projectId, current) {
      const { getMekaRouterService } = await import('../meka-settings/ipc.js');
      const router = getMekaRouterService();
      return readMekaWorkspaceBindings({
        getProjectBindings: router.listProjectBindings, get: router.getConnectionStatus, listInstances: router.listInstances,
      }, projectId, current);
    },
    async readRouterRevision(projectId, instanceId) {
      const { getMekaRouterService } = await import('../meka-settings/ipc.js');
      return getMekaRouterService().getMekaLocalVcsRevision(projectId, instanceId);
    },
    async readGit(projectId, instanceId, submodulePath) {
      const { getMekaRouterService } = await import('../meka-settings/ipc.js');
      const response = await getMekaRouterService().callProjectCapability(projectId, 'git.preview', {
        instanceId, refresh: false, requireExactScope: true,
        ...(submodulePath ? { submodulePath } : {}),
      });
      return response.ok && response.route === 'git.preview' ? response.output : null;
    },
  });
  ipcMain.handle(MEKA_LOCAL_WORKSPACE_VCS_CHANNEL, async (event, sessionId: unknown, readId: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (typeof readId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(readId) ||
        typeof sessionId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(sessionId) || isAppSessionBoundaryPending()) {
      return { kind: 'unavailable' };
    }
    pending.set(event.sender, readId);
    const owner = getAuthState();
    try {
      return await read(sessionId, () => {
        const current = getAuthState();
        return pending.get(event.sender) === readId && !event.sender.isDestroyed() && !isAppSessionBoundaryPending() &&
          owner.dataOwnerId === current.dataOwnerId && owner.ownerGeneration === current.ownerGeneration;
      });
    } finally {
      if (pending.get(event.sender) === readId) pending.delete(event.sender);
    }
  });
  ipcMain.handle(MEKA_LOCAL_WORKSPACE_VCS_CANCEL_CHANNEL, (event, readId: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (pending.get(event.sender) === readId) pending.delete(event.sender);
  });
}
