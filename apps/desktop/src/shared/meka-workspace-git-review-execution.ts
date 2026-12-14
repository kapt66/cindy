import type { StructuredSubmitError } from './meka-submit-error';
import type { MekaWorkspaceGitReviewRequest } from './meka-workspace-git-review';

export interface MekaWorkspaceGitReviewConfirmation {
  kind: 'confirm';
  id: string;
  action: 'apply' | 'undo';
  expiresAt: number;
  version: { repositoryKey: string; reviewId: number; baseSha: string; headSha: string; submodulePath?: string };
  files: readonly { path: string; action: 'add' | 'modify' | 'delete' }[];
  conflicts: readonly string[];
}

export type MekaWorkspaceGitReviewExecutionResult =
  | { kind: 'blocked'; reason: 'invalid' | 'not-authorized' | 'unavailable' | 'stale' | 'busy' | 'conflict' |
      'recovery-required' | 'cancelled'; conflicts?: readonly string[]; errorDetails?: StructuredSubmitError }
  | { kind: 'outcome-unknown'; id: string; errorDetails?: StructuredSubmitError }
  | { kind: 'recovery-required'; id: string }
  | {
      kind: 'receipt';
      id: string;
      action: 'apply' | 'undo';
      status: 'complete' | 'partial' | 'conflict' | 'not-applied' | 'unknown';
      files: readonly { path: string; status: 'not-started' | 'written' | 'conflict' | 'unknown' }[];
    };

export type MekaWorkspaceGitReviewExecutionCommand =
  | { kind: 'prepare'; selection: MekaWorkspaceGitReviewRequest; sourceId?: string }
  | { kind: 'execute' | 'receipt'; selection: MekaWorkspaceGitReviewRequest; id: string };
