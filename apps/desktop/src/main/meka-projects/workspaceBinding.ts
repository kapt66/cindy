import { mekaDefaultRoleId } from '../../shared/meka-projects.js';
import { normalizeWorkingDirForStorage, workingDirComparisonKey } from '../../shared/workingDir.js';
import { listMekaProjectsForRuntime } from '../localDb/ipc/mekaProjects.js';
import { createLogger } from '../logger.js';
import type {
  WorkspaceBindingResolveInput,
  WorkspaceBindingResolution,
} from '../localDb/workspaceBindingResolver.js';

const log = createLogger('meka-workspace-binding');

function pathKey(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  return workingDirComparisonKey(String(raw), { windows: process.platform === 'win32' });
}

function resolutionFor(
  project: { id: string; path?: string | null },
  workspacePath: string,
): WorkspaceBindingResolution {
  return {
    projectId: project.id,
    roleId: mekaDefaultRoleId(project.id),
    workspacePath,
  };
}

export async function resolveMekaWorkspaceBinding(
  input: WorkspaceBindingResolveInput,
): Promise<WorkspaceBindingResolution | null> {
  if (input.remoteHostId || input.agentDeviceId) return null;

  const projectDirKey = pathKey(input.projectDir);
  const workingDirKey = pathKey(input.workingDir);
  if (!projectDirKey && !workingDirKey) return null;

  let projects: Awaited<ReturnType<typeof listMekaProjectsForRuntime>>;
  try {
    projects = await listMekaProjectsForRuntime();
  } catch (error) {
    log.warn('failed to list Meka projects for workspace binding', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }

  const candidates = [projectDirKey, workingDirKey].filter(
    (key): key is string => key !== null,
  );
  if (candidates.length === 0) return null;

  for (const candidate of candidates) {
    for (const project of projects) {
      if (project.configUnavailable) continue;
      const workspacePath = normalizeWorkingDirForStorage(project.path);
      if (!workspacePath) continue;
      const key = pathKey(workspacePath);
      if (!key) continue;
      if (key === candidate) return resolutionFor(project, workspacePath);
    }
  }
  return null;
}
