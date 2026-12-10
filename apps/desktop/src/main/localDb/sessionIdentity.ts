import { resolveSessionWorkspaceBinding } from './workspaceBindingResolver.js';

export interface SessionCreateIdentityInput {
  workspaceKind: 'project' | 'dialogue' | 'meka';
  workingDir?: string | null;
  projectDir?: string | null;
  remoteHostId?: string | null;
  agentDeviceId?: string | null;
  mekaProjectId?: string | null;
  mekaRoleId?: string | null;
}

export interface SessionCreateIdentity {
  workspaceKind: 'project' | 'dialogue' | 'meka';
  mekaProjectId: string | null;
  mekaRoleId: string | null;
  projectDir: string | null;
}

function normalizeId(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function resolveSessionIdentityForCreate(
  input: SessionCreateIdentityInput,
): Promise<SessionCreateIdentity> {
  const explicitProjectId = normalizeId(input.mekaProjectId);
  const explicitRoleId = normalizeId(input.mekaRoleId);
  if (Boolean(explicitProjectId) !== Boolean(explicitRoleId)) {
    throw new Error('Meka session binding requires both a project and a role');
  }
  if (explicitProjectId && explicitRoleId) {
    return {
      workspaceKind: input.workspaceKind === 'meka' ? 'project' : input.workspaceKind,
      mekaProjectId: explicitProjectId,
      mekaRoleId: explicitRoleId,
      projectDir: input.projectDir ?? null,
    };
  }

  if (input.remoteHostId) {
    return {
      workspaceKind: input.workspaceKind,
      mekaProjectId: null,
      mekaRoleId: null,
      projectDir: input.projectDir ?? null,
    };
  }

  const resolution = await resolveSessionWorkspaceBinding({
    workingDir: input.workingDir ?? null,
    projectDir: input.projectDir ?? null,
    remoteHostId: null,
    agentDeviceId: null,
  });
  if (!resolution) {
    return {
      workspaceKind: input.workspaceKind,
      mekaProjectId: null,
      mekaRoleId: null,
      projectDir: input.projectDir ?? null,
    };
  }
  return {
    workspaceKind: 'project',
    mekaProjectId: resolution.projectId,
    mekaRoleId: resolution.roleId,
    projectDir: resolution.workspacePath,
  };
}

