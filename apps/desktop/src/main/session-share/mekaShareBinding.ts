import type { FormalSessionData } from '../../shared/meka-formal.js';

import type { DbClient } from '../localDb/client/DbClient.js';
import { getMekaProjectById } from '../localDb/ipc/mekaProjects.js';
import { resolveMekaProjectWorkspacePath } from '../localDb/mekaWorkspace.js';
import { createLogger } from '../logger.js';
import { getMekaP4SettingsService } from '../meka-settings/ipc.js';

import type {
  XdtshareMekaFormalSection,
  XdtshareMekaLegacyRole,
  XdtshareMekaManifest,
} from './xdtshareFormat.pure.js';

const log = createLogger('meka-share-binding');

export type ShareMekaUnavailableReason =
  | 'project-missing'
  | 'role-missing'
  | 'workspace-unresolved'
  | 'legacy-scope'
  | 'error';

export interface ShareMekaBindingIdentity {
  projectId: string | null;
  roleId: string | null;
  legacyRole: XdtshareMekaLegacyRole | null;
  projectName: string | null;
  roleName: string | null;
}

export type ShareMekaBindingResolution =
  | { present: false }
  | ({
      present: true;
      status: 'bound';
      workingDir: string;
      extraDirs: string[];
      formal: FormalSessionData | null;
      targetJson: string | null;
    } & ShareMekaBindingIdentity)
  | ({
      present: true;
      status: 'unavailable';
      reason: ShareMekaUnavailableReason;
    } & ShareMekaBindingIdentity);

export interface ShareMekaPreview {
  present: boolean;
  status: 'bound' | 'unavailable';
  projectId: string | null;
  roleId: string | null;
  legacyRole: XdtshareMekaLegacyRole | null;
  projectName: string | null;
  roleName: string | null;
  reason: 'none' | ShareMekaUnavailableReason;
}

export const NO_SHARE_MEKA_PREVIEW: ShareMekaPreview = {
  present: false,
  status: 'unavailable',
  projectId: null,
  roleId: null,
  legacyRole: null,
  projectName: null,
  roleName: null,
  reason: 'none',
};

export function toShareMekaPreview(resolution: ShareMekaBindingResolution): ShareMekaPreview {
  if (!resolution.present) return NO_SHARE_MEKA_PREVIEW;
  return {
    present: true,
    status: resolution.status,
    projectId: resolution.projectId,
    roleId: resolution.roleId,
    legacyRole: resolution.legacyRole,
    projectName: resolution.projectName,
    roleName: resolution.roleName,
    reason: resolution.status === 'bound' ? 'none' : resolution.reason,
  };
}

export async function resolveShareMekaBinding(
  section: XdtshareMekaManifest | undefined,
  deps: { getDbClient: () => DbClient },
): Promise<ShareMekaBindingResolution> {
  if (!section) return { present: false };
  const projectId = section.projectId ?? null;
  const roleId = section.roleId ?? null;
  const legacyRole = section.legacyRole ?? null;
  const identity = { projectId, roleId, legacyRole, projectName: null, roleName: null };
  if (!projectId || !roleId) {
    return {
      present: true,
      ...identity,
      status: 'unavailable',
      reason:
        !projectId && !roleId && legacyRole
          ? 'legacy-scope'
          : projectId
            ? 'role-missing'
            : 'project-missing',
    };
  }
  try {
    const project = await getMekaProjectById(projectId);
    if (!project) {
      return { present: true, ...identity, status: 'unavailable', reason: 'project-missing' };
    }
    const projectName = project.displayName || project.name || projectId;
    const roleRow = await deps.getDbClient().queryOne<{
      projectId: string;
      name: string;
      displayName: string;
    }>(
      'SELECT project_id AS projectId, name, display_name AS displayName FROM meka_roles WHERE id = ? LIMIT 1',
      [roleId],
    );
    if (!roleRow || roleRow.projectId !== project.id) {
      return {
        present: true,
        ...identity,
        projectName,
        status: 'unavailable',
        reason: 'role-missing',
      };
    }
    const roleName = roleRow.displayName || roleRow.name || roleId;
    let workingDir: string | null = null;
    try {
      workingDir = await resolveMekaProjectWorkspacePath(project.path, {
        readP4RootPath: async () => (await getMekaP4SettingsService().get()).p4RootPath,
      });
    } catch (error) {
      log.info('shared meka project workspace is not configured on this machine', {
        projectId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (!workingDir) {
      return {
        present: true,
        ...identity,
        projectName,
        roleName,
        status: 'unavailable',
        reason: 'workspace-unresolved',
      };
    }
    return {
      present: true,
      ...identity,
      projectName,
      roleName,
      status: 'bound',
      workingDir,
      extraDirs: [
        ...new Set(
          (project.additionalPaths ?? []).filter(
            (item): item is string => typeof item === 'string' && item.trim().length > 0,
          ),
        ),
      ],
      formal: normalizeSharedFormal(section.formal),
      targetJson: section.target === undefined ? null : JSON.stringify(section.target),
    };
  } catch (error) {
    log.warn('shared meka binding resolution failed', {
      projectId,
      roleId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { present: true, ...identity, status: 'unavailable', reason: 'error' };
  }
}

function normalizeSharedFormal(
  section: XdtshareMekaFormalSection | null | undefined,
): FormalSessionData | null {
  if (!section) return null;
  const type = section.type.trim();
  const link = section.link.trim();
  const ref = section.ref.trim();
  if (!type || !link || !ref) return null;
  return { type, link, ref, content: section.content ?? null };
}
