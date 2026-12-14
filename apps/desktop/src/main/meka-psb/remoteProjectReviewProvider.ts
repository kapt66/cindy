import type {
  MekaReviewCandidateRepo,
  MekaReviewFileDiffResponse,
  MekaReviewSubmitBatchItem,
} from '../../shared/meka-review-submit.js';

export type RemoteProjectReviewTarget = 'mcpr_remote_git' | 'psb_remote_git';

export interface RemoteProjectReviewRoot {
  remoteProjectId: string;
  displayName: string;
  repoKey: string;
  branch?: string;
}

export interface RemoteProjectReviewCandidate<T extends RemoteProjectReviewTarget = RemoteProjectReviewTarget>
  extends Omit<MekaReviewCandidateRepo, 'targetType' | 'repoKind' | 'sessionId' | 'sourceSessionIds'> {
  targetType: T;
  repoKind: 'git_root' | 'git_submodule';
  remoteProjectId: string;
  rootCheckout: boolean;
  submodulePath?: string;
  workspaceBusy?: boolean;
}

export interface RemoteProjectReviewScan<T extends RemoteProjectReviewTarget = RemoteProjectReviewTarget> {
  policy: { branchPrefix?: string; allowedTypes: string[]; targetBranch?: string };
  candidates: RemoteProjectReviewCandidate<T>[];
}

export interface RemoteProjectReviewPublishItem {
  remoteProjectId: string;
  submodulePath?: string;
  submoduleTargetBranch?: string;
  selectedPaths: readonly string[];
  submitTitle: string;
  description?: MekaReviewSubmitBatchItem['description'];
  message?: string;
  type?: string;
  branch?: string;
  checkout?: Pick<RemoteProjectReviewCandidate, 'branch' | 'detachedHead' | 'targetBranch'> & {
    policy: RemoteProjectReviewScan['policy'];
  };
}

export interface RemoteProjectReviewReceipt {
  remoteProjectId: string;
  submodulePath?: string;
  repoKey: string;
  mergeRequestIid: number;
  mergeRequestUrl: string;
  sourceBranch: string;
  targetBranch: string;
  commitSha: string;
  diagnostics?: Record<string, unknown>;
}

export interface RemoteProjectReviewProvider<T extends RemoteProjectReviewTarget = RemoteProjectReviewTarget> {
  listAddableRoots(): Promise<RemoteProjectReviewRoot[]>;
  scanProjectRepos(remoteProjectId: string): Promise<RemoteProjectReviewScan<T>>;
  readFileDiff(remoteProjectId: string, filePath: string, submodulePath?: string): Promise<MekaReviewFileDiffResponse>;
  publishReview(items: readonly RemoteProjectReviewPublishItem[]): Promise<RemoteProjectReviewReceipt[]>;
}
