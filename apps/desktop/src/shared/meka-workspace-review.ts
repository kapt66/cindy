export const MEKA_WORKSPACE_REVIEW_CHANNELS = {
  read: 'meka-workspace-review:read',
  cancel: 'meka-workspace-review:cancel',
} as const;

export type MekaWorkspaceReviewQuery =
  | { readonly kind: 'jira'; readonly query: string }
  | { readonly kind: 'links'; readonly jiraKey: string; readonly linkId?: string }
  | { readonly kind: 'p4-revision'; readonly jiraKey: string; readonly linkId: string };

export type MekaWorkspaceReviewReadRequest = MekaWorkspaceReviewQuery & {
  readonly sessionId: string;
  readonly requestId: string;
};

export interface MekaWorkspaceReviewIssue {
  readonly key: string;
  readonly summary: string;
}

export type MekaWorkspaceReviewLink = {
  readonly id: string;
  readonly title: string;
  readonly repoKey: string;
} & (
  | { readonly kind: 'p4'; readonly reviewId: number; readonly shelfRevision: null; readonly depot: null }
  | { readonly kind: 'git'; readonly iid: number; readonly baseSha: string | null; readonly headSha: string | null }
);

export type MekaWorkspaceReviewFailure = 'not-configured' | 'not-authorized' | 'unavailable' | 'cancelled' | 'unsupported';

export type MekaWorkspaceP4ReviewResult =
  | {
      readonly kind: 'p4-preview';
      readonly canApply: false;
      readonly reviewId: number;
      readonly reviewVersion: number;
      readonly shelfChange: number;
      readonly depot: string;
      readonly files: readonly { readonly depotFile: string; readonly action: 'add' | 'edit' | 'delete' }[];
    }
  | {
      readonly kind: 'p4-unavailable';
      readonly reason: 'not-configured' | 'not-authorized' | 'not-linked' | 'approval-unverified' |
        'shelf-incomplete' | 'target-mismatch' | 'revision-mismatch' | 'unavailable';
    };

export type MekaWorkspaceReviewReadResult =
  | { readonly kind: 'jira'; readonly issues: readonly MekaWorkspaceReviewIssue[] }
  | { readonly kind: 'links'; readonly tracked: boolean; readonly links: readonly MekaWorkspaceReviewLink[] }
  | { readonly kind: 'failure'; readonly reason: MekaWorkspaceReviewFailure }
  | MekaWorkspaceP4ReviewResult;

export interface MekaWorkspaceReviewReadBridge {
  read(request: MekaWorkspaceReviewReadRequest): Promise<MekaWorkspaceReviewReadResult>;
  cancel(requestId: string): Promise<void>;
}

export function readMekaWorkspaceReviewRequest(raw: unknown): MekaWorkspaceReviewReadRequest | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const { sessionId, requestId } = record;
  if (typeof sessionId !== 'string' ||
      !/^[\w-]{1,128}$/.test(sessionId) || typeof requestId !== 'string' ||
      !/^[\w-]{1,128}$/.test(requestId)) return null;
  if (record.kind === 'jira' && Object.keys(record).length === 4 && typeof record.query === 'string') {
    const query = record.query.trim();
    if (query.length >= 2 && query.length <= 100) return { kind: 'jira', query, sessionId, requestId };
  }
  if ((record.kind === 'links' || record.kind === 'p4-revision') && typeof record.jiraKey === 'string' &&
      /^[A-Z][A-Z0-9_]{0,47}-[0-9]{1,15}$/.test(record.jiraKey)) {
    if (record.kind === 'links' && Object.keys(record).length === 4 && !('linkId' in record)) {
      return { kind: 'links', jiraKey: record.jiraKey, sessionId, requestId };
    }
    if (Object.keys(record).length === 5 && typeof record.linkId === 'string' &&
        /^[\w.-]{1,128}$/.test(record.linkId)) {
      return { kind: record.kind, jiraKey: record.jiraKey, linkId: record.linkId, sessionId, requestId };
    }
  }
  return null;
}
