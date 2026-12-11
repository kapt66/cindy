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
  disciplines: z.array(z.string()).refine((disciplines) => disciplines.includes('program')),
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
const entrySchema = z.tuple([z.string().min(1), draftSchema]);
let cache: { raw: string | null; drafts: Drafts } = { raw: null, drafts: new Map() };
let pendingWrite = false;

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

function readDrafts(): Drafts {
  if (!pendingWrite) {
    try {
      const raw = localStorage.getItem(REVIEW_SUBMIT_SESSION_DRAFT_KEY);
      if (raw !== cache.raw) cache = { raw, drafts: decodeDrafts(raw) };
    } catch {
    }
  }
  return cache.drafts;
}

export function readReviewSubmitSessionDraft(scope: string): ReviewSubmitSessionDraft | undefined {
  return readDrafts().get(scope);
}

export function saveReviewSubmitSessionDraft(scope: string, draft: ReviewSubmitSessionDraft): void {
  const parsed = draftSchema.safeParse(draft);
  if (!parsed.success) return;
  const drafts = new Map(readDrafts());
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
  if (raw === cache.raw && !pendingWrite) return;
  cache = { raw, drafts };
  try {
    localStorage.setItem(REVIEW_SUBMIT_SESSION_DRAFT_KEY, raw);
    pendingWrite = false;
  } catch {
    pendingWrite = true;
  }
}

export const __testing = {
  reset(): void {
    cache = { raw: null, drafts: new Map() };
    pendingWrite = false;
  },
};
