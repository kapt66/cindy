export const MEKA_WORKSPACE_RELEASE_CHANNELS = {
  READ: 'psb-remote:meka-workspace-release:read',
  CONFIRM: 'psb-remote:meka-workspace-release:confirm',
} as const;

export interface MekaWorkspaceReleaseExpected {
  readonly personId: string | null;
  readonly occupiedAt: number | null;
}

export interface MekaWorkspaceReleaseOccupancy extends MekaWorkspaceReleaseExpected {
  readonly name: string;
  readonly isMine: boolean;
  readonly canRelease: boolean;
}

export const MEKA_WORKSPACE_RELEASE_RESOURCE_KINDS = [
  'agent-session', 'agent-tunnel', 'agent-process', 'desktop-session', 'stream-viewers',
  'client-operation', 'provision-attempt', 'vcs-operation', 'share',
] as const;
export const MEKA_WORKSPACE_RELEASE_MODES = ['release', 'admin-release', 'reconcile'] as const;
export const MEKA_WORKSPACE_RELEASE_RUN_STATES = [
  'running', 'succeeded', 'succeeded-with-residuals', 'failed', 'interrupted',
] as const;

export interface MekaWorkspaceReleaseResource {
  readonly kind: (typeof MEKA_WORKSPACE_RELEASE_RESOURCE_KINDS)[number];
  readonly kindZh: string;
  readonly state: 'cleared' | 'pending' | 'unknown';
  readonly count: number;
  readonly reasonZh: string | null;
}

export interface MekaWorkspaceReleaseRun {
  readonly workspaceId: string;
  readonly releaseId: string;
  readonly mode: (typeof MEKA_WORKSPACE_RELEASE_MODES)[number];
  readonly state: (typeof MEKA_WORKSPACE_RELEASE_RUN_STATES)[number];
  readonly phase: string;
  readonly phaseZh: string;
  readonly startedAt: number;
  readonly heartbeatAt: number;
  readonly finishedAt: number | null;
  readonly elapsedMs: number;
  readonly resources: readonly MekaWorkspaceReleaseResource[];
  readonly residualCount: number;
  readonly actorName: string;
  readonly clientOnline: boolean;
  readonly errorZh: string | null;
}

export interface ReadMekaWorkspaceReleaseRequest {
  readonly workspaceId: string;
  readonly expectedReleaseId?: string;
}

export interface ReleaseMekaWorkspaceWithTeardownRequest {
  readonly workspaceId: string;
  readonly expected: MekaWorkspaceReleaseExpected;
  readonly confirmationId: string;
}

export type MekaWorkspaceReleaseFailure =
  | { readonly code: 'RELEASE_CONFIRM_REQUIRED'; readonly resources: readonly MekaWorkspaceReleaseResource[];
      readonly lossZh: readonly string[] }
  | { readonly code: 'RELEASE_IN_PROGRESS'; readonly releaseId: string | null; readonly actorName: string | null;
      readonly startedAt: number | null; readonly elapsedMs: number | null; readonly phase: string | null }
  | { readonly code: 'RELEASE_BLOCKED'; readonly releaseId: string; readonly phase: string;
      readonly reasonZh: string; readonly resources: readonly MekaWorkspaceReleaseResource[] }
  | { readonly code: 'WORKSPACE_RESIDUAL_UNRESOLVED'; readonly items: readonly MekaWorkspaceReleaseResource[];
      readonly nextZh: string }
  | { readonly code: 'OCCUPANCY_CHANGED'; readonly occupancy: MekaWorkspaceReleaseOccupancy | null }
  | { readonly code: 'AUTH_REQUIRED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CLIENT_OFFLINE' |
      'SCOPE_CHANGED' | 'STALE_CONFIRMATION' | 'RELEASE_CHANGED' | 'UNAVAILABLE' | 'INVALID_RESPONSE' |
      'REQUEST_REJECTED' | 'OUTCOME_UNKNOWN' };

type MekaWorkspaceReleaseRefusal =
  | { readonly kind: 'rejected'; readonly reason: MekaWorkspaceReleaseFailure }
  | { readonly kind: 'unsupported' };

export type ReadMekaWorkspaceReleaseResult = MekaWorkspaceReleaseRefusal | {
  readonly kind: 'ready';
  readonly workspaceId: string;
  readonly occupancy: MekaWorkspaceReleaseOccupancy;
  readonly release: MekaWorkspaceReleaseRun | null;
  readonly residuals: readonly MekaWorkspaceReleaseResource[];
  readonly canRetry: boolean;
  readonly confirmationId: string | null;
};

export type ReleaseMekaWorkspaceWithTeardownResult = MekaWorkspaceReleaseRefusal
  | { readonly kind: 'unknown' }
  | { readonly kind: 'settled'; readonly workspaceId: string; readonly occupancy: MekaWorkspaceReleaseOccupancy;
      readonly release: MekaWorkspaceReleaseRun | null; readonly residuals: readonly MekaWorkspaceReleaseResource[] }
  | { readonly kind: 'accepted'; readonly workspaceId: string; readonly releaseId: string;
      readonly mode: MekaWorkspaceReleaseRun['mode']; readonly attached: boolean;
      readonly resources: readonly MekaWorkspaceReleaseResource[] };

export interface MekaWorkspaceReleaseBridge {
  readMekaWorkspaceRelease(input: ReadMekaWorkspaceReleaseRequest): Promise<ReadMekaWorkspaceReleaseResult>;
  releaseMekaWorkspaceWithTeardown(input: ReleaseMekaWorkspaceWithTeardownRequest):
    Promise<ReleaseMekaWorkspaceWithTeardownResult>;
}
