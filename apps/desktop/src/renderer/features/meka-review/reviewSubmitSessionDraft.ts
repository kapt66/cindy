import { z } from 'zod';

import { MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH, type MekaReviewJiraIssue, type MekaReviewReviewerOption } from '../../../shared/meka-review-submit';
import { REVIEWERS_MAX } from './types';

export const REVIEW_SUBMIT_SESSION_DRAFT_KEY = 'cindy:meka-review-submit:drafts:v1';
const MAX_DRAFTS = 50;
const MAX_STORAGE_LENGTH = 1_000_000;

const jiraSchema = z.strictObject({
  key: z.string().trim().min(1),
  summary: z.string(),
  status: z.string(),
  statusCategory: z.string().nullish(),
  issueType: z.string().nullish(),
  assignee: z.string().nullish(),
  url: z.string().nullish(),
  tracked: z.boolean().optional(),
  stale: z.boolean().optional(),
  description: z.string().nullish(),
});
const reviewerSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  email: z.email(),
  assignee: z.string().nullish(),
  disciplines: z.array(z.string()).optional(),
});
const draftSchema = z.strictObject({
  jira: jiraSchema.optional(),
  analysisHint: z.string().max(MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH),
  reviewers: z.array(reviewerSchema).max(REVIEWERS_MAX).optional(),
});

export interface ReviewSubmitSessionDraft {
  jira?: MekaReviewJiraIssue;
  analysisHint: string;
  reviewers?: MekaReviewReviewerOption[];
}

type Drafts = Map<string, ReviewSubmitSessionDraft>;
interface DraftCacheEntry {
  raw: string | null;
  drafts: Drafts;
  pendingWrite: boolean;
}
const entrySchema = z.tuple([z.string().min(1), draftSchema]);
const caches = new Map<string, DraftCacheEntry>();

export function reviewSubmitSessionDraftStorageKey(ownerId?: string | null): string {
  const normalized = typeof ownerId === 'string' ? ownerId.trim() : '';
  return normalized ? `${REVIEW_SUBMIT_SESSION_DRAFT_KEY}:${normalized}` : REVIEW_SUBMIT_SESSION_DRAFT_KEY;
}

function getCacheEntry(storageKey: string): DraftCacheEntry {
  let entry = caches.get(storageKey);
  if (!entry) {
    entry = { raw: null, drafts: new Map(), pendingWrite: false };
    caches.set(storageKey, entry);
  }
  return entry;
}

function decodeDrafts(raw: string | null): Drafts {
  const drafts: Drafts = new Map();
  if (!raw || raw.length > MAX_STORAGE_LENGTH) return drafts;
  try {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) return drafts;
    for (const value of entries.slice(-MAX_DRAFTS)) {
      const entry = entrySchema.safeParse(value);
      if (entry.success) drafts.set(...entry.data);
    }
  } catch {
  }
  return drafts;
}

function readDrafts(ownerId?: string | null): Drafts {
  const storageKey = reviewSubmitSessionDraftStorageKey(ownerId);
  const entry = getCacheEntry(storageKey);
  if (!entry.pendingWrite) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw !== entry.raw) {
        entry.raw = raw;
        entry.drafts = decodeDrafts(raw);
      }
    } catch {
    }
  }
  return entry.drafts;
}

export function readReviewSubmitSessionDraft(
  scope: string,
  ownerId?: string | null,
): ReviewSubmitSessionDraft | undefined {
  return readDrafts(ownerId).get(scope);
}

export function saveReviewSubmitSessionDraft(
  scope: string,
  draft: ReviewSubmitSessionDraft,
  ownerId?: string | null,
): void {
  const parsed = draftSchema.safeParse(draft);
  if (!parsed.success) return;
  const storageKey = reviewSubmitSessionDraftStorageKey(ownerId);
  const entry = getCacheEntry(storageKey);
  const drafts = new Map(readDrafts(ownerId));
  const existed = drafts.delete(scope);
  if (draft.jira || draft.analysisHint || draft.reviewers !== undefined) {
    drafts.set(scope, parsed.data);
  } else if (!existed) {
    return;
  }
  while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
  let raw = JSON.stringify([...drafts]);
  while (raw.length > MAX_STORAGE_LENGTH) {
    drafts.delete(drafts.keys().next().value!);
    raw = JSON.stringify([...drafts]);
  }
  if (raw === entry.raw && !entry.pendingWrite) return;
  entry.raw = raw;
  entry.drafts = drafts;
  try {
    localStorage.setItem(storageKey, raw);
    entry.pendingWrite = false;
  } catch {
    entry.pendingWrite = true;
  }
}

export function clearReviewSubmitSessionDrafts(ownerId?: string | null): void {
  const storageKey = reviewSubmitSessionDraftStorageKey(ownerId);
  caches.delete(storageKey);
  try {
    localStorage.removeItem(storageKey);
  } catch {
  }
}

export const __testing = {
  reset(): void {
    caches.clear();
  },
};
