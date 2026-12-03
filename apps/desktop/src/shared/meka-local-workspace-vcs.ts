import type { MekaVcsWorkspaceSnapshot } from './meka-workspace-vcs.js';

export const MEKA_LOCAL_WORKSPACE_VCS_CHANNEL = 'meka-local-workspace:vcs-read';
export const MEKA_LOCAL_WORKSPACE_VCS_CANCEL_CHANNEL = 'meka-local-workspace:vcs-cancel';

export type MekaLocalP4Coverage = 'opened-only' | 'partial' | 'complete';

export type MekaLocalWorkspaceVcsResult =
  | {
    readonly kind: 'snapshot';
    readonly snapshot: MekaVcsWorkspaceSnapshot;
    readonly p4Coverage?: MekaLocalP4Coverage;
    readonly gitCatalogueLimited?: boolean;
  }
  | { readonly kind: 'readFailed' | 'unavailable' };
