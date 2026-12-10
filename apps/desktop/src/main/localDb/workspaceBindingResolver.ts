export interface WorkspaceBindingResolution {
  projectId: string;
  roleId: string;
  workspacePath: string;
}

export interface WorkspaceBindingResolveInput {
  workingDir: string | null;
  projectDir: string | null;
  remoteHostId?: string | null;
  agentDeviceId?: string | null;
}

export type WorkspaceBindingResolver = (
  input: WorkspaceBindingResolveInput,
) => Promise<WorkspaceBindingResolution | null>;

let resolver: WorkspaceBindingResolver | null = null;

export function setWorkspaceBindingResolver(next: WorkspaceBindingResolver | null): void {
  resolver = next;
}

export function hasWorkspaceBindingResolver(): boolean {
  return resolver !== null;
}

export async function resolveSessionWorkspaceBinding(
  input: WorkspaceBindingResolveInput,
): Promise<WorkspaceBindingResolution | null> {
  if (!resolver) return null;
  try {
    return await resolver(input);
  } catch (error) {
    console.warn('[meka] workspace binding resolution failed; keeping ordinary session', {
      workingDir: input.workingDir,
      projectDir: input.projectDir,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
