import { normalizeWorkingDirForStorage, workingDirComparisonKey } from '../../shared/workingDir.js';
import { listMekaProjectsForRuntime } from '../localDb/ipc/mekaProjects.js';
import { createLogger } from '../logger.js';

const log = createLogger('meka-workspace-catalog');

export interface MekaProjectWorkspaceEntry {
  projectId: string;
  name: string;
  path: string;
  lastUsedAtMs: number;
}

export async function listMekaProjectWorkspaceEntries(): Promise<MekaProjectWorkspaceEntry[]> {
  let projects: Awaited<ReturnType<typeof listMekaProjectsForRuntime>>;
  try {
    projects = await listMekaProjectsForRuntime();
  } catch (error) {
    log.warn('failed to list Meka projects for workspace catalog', {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
  const seen = new Set<string>();
  const out: MekaProjectWorkspaceEntry[] = [];
  for (const project of projects) {
    if (project.configUnavailable) continue;
    const workspacePath = normalizeWorkingDirForStorage(project.path);
    if (!workspacePath) continue;
    const key = workingDirComparisonKey(workspacePath, { windows: process.platform === 'win32' });
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      projectId: project.id,
      name: project.displayName?.trim() || project.name,
      path: workspacePath,
      lastUsedAtMs: 0,
    });
  }
  return out;
}
