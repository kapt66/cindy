/** A dedicated native review operation on the existing MCP Apps channel. */
export const SHARED_TASK_MEKA_REVIEW_OP = 'meka-workspace-review-v1';

export type SharedTaskMekaReviewRequest = { op: typeof SHARED_TASK_MEKA_REVIEW_OP } & (
  | { action: 'availability' }
  | { action: 'open' }
  | { action: 'submit'; token: string; jiraKey: string }
);

export type SharedTaskMekaReviewResponse =
  | { available: boolean; title?: string }
  | { token: string; form: { title: string; submitText: string; label: string; maxLength: number } }
  | { registered: true; runId: string };

export function readSharedTaskMekaReviewRequest(value: unknown): SharedTaskMekaReviewRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const { op, action, token, jiraKey } = input;
  if (op !== SHARED_TASK_MEKA_REVIEW_OP) return null;
  if (action === 'availability' || action === 'open') {
    return Object.keys(input).every(key => key === 'op' || key === 'action') ? { op, action } : null;
  }
  if (action !== 'submit' || !Object.keys(input).every(key => ['op', 'action', 'token', 'jiraKey'].includes(key)) ||
      typeof token !== 'string' || !/^[a-f0-9]{64}$/u.test(token) || typeof jiraKey !== 'string' || jiraKey.length > 64)
    return null;
  const normalized = jiraKey.trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/u.test(normalized) ? { op, action, token, jiraKey: normalized } : null;
}
