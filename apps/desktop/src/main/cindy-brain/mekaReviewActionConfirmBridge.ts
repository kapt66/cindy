import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { MEKA_REVIEW_CONFIRM_REASON_DEFAULT_LENGTH, MEKA_REVIEW_CONFIRM_REASON_MAX_LENGTH,
  MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH, MEKA_REVIEW_MERGE_FIELD_MAX_LENGTH, MEKA_REVIEW_MERGE_JOBS_MAX_COUNT,
  type MekaReviewActionConfirmOptions, type MekaReviewActionConfirmRequest,
  type MekaReviewActionConfirmResult } from '../../shared/meka-review-submit.js';

export interface MekaReviewActionConfirmWindow {
  id: number;
  open(request: MekaReviewActionConfirmRequest): void;
  dismiss(requestId: string): void;
  onClosed(callback: () => void): () => void;
}

const cancelled = { cancelled: true } as const;
const mergeDescription = z.string().max(MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH);
const mergeField = z.string().max(MEKA_REVIEW_MERGE_FIELD_MAX_LENGTH);
const mergeJobs = z.array(mergeField.min(1)).max(MEKA_REVIEW_MERGE_JOBS_MAX_COUNT);

export const mekaReviewMergeOptionsEditorSchema = z.strictObject({
  provider: z.enum(['p4', 'gitlab']),
  defaultDescription: mergeDescription.optional(),
  defaultCleanupPendingChangelist: z.boolean().optional(),
  defaultJobs: mergeJobs.optional(),
  defaultFixStatus: mergeField.optional(),
  defaultSquash: z.boolean().optional(),
  defaultRemoveSourceBranch: z.boolean().optional(),
});

const responseSchema = z.strictObject({
  requestId: z.uuid(),
  cancelled: z.boolean(),
  reason: z.string().max(MEKA_REVIEW_CONFIRM_REASON_MAX_LENGTH).trim().optional(),
  assignee: z.strictObject({ email: z.email().max(254), name: z.string().trim().min(1).max(512).regex(/^[^\p{Cc}]+$/u) }).nullish(),
  confirmDetachGroup: z.boolean().optional(),
  mergeOptions: z.strictObject({
    p4: z.strictObject({ cleanupPendingChangelist: z.boolean().optional(), commitDescription: mergeDescription.optional(),
      jobs: mergeJobs.optional(), fixStatus: mergeField.optional() }).optional(),
    gitlab: z.strictObject({ commitMessage: mergeDescription.optional(), squash: z.boolean().optional(),
      removeSourceBranch: z.boolean().optional() }).optional(),
  }).optional(),
});
type Response = z.infer<typeof responseSchema>;

function resultFor(input: MekaReviewActionConfirmOptions, reply: Response): MekaReviewActionConfirmResult {
  const reason = input.reason?.visible ? reply.reason : undefined;
  const assignee = input.assigneePicker && reply.assignee;
  const detach = input.detachConfirm && reply.confirmDetachGroup === true;
  const provider = input.mergeOptionsEditor?.provider;
  const mergeOptions = provider && reply.mergeOptions;
  if (reply.cancelled || (input.reason?.required && !reason) ||
      (reason && reason.length > (input.reason?.maxLength ?? MEKA_REVIEW_CONFIRM_REASON_DEFAULT_LENGTH)) ||
      (input.assigneePicker?.required && !assignee) || (input.detachConfirm?.required && !detach) ||
      (provider && (!mergeOptions || !mergeOptions[provider] || (mergeOptions.p4 && mergeOptions.gitlab)))) return cancelled;
  return { cancelled: false, ...(reason && { reason }), ...(input.assigneePicker && { assignee: assignee ?? null }),
    ...(input.detachConfirm && { confirmDetachGroup: !!detach }), ...(mergeOptions && { mergeOptions }) };
}

export class MekaReviewActionConfirmBridge {
  private readonly pending = new Map<number, { requestId: string; respond(reply: Response): void }>();

  constructor(private readonly timeoutMs = 180_000) {}

  request(target: MekaReviewActionConfirmWindow, input: MekaReviewActionConfirmOptions, signal: AbortSignal): Promise<MekaReviewActionConfirmResult> {
    if (signal.aborted || this.pending.has(target.id)) return Promise.resolve(cancelled);
    const requestId = randomUUID();
    return new Promise(resolve => {
      let stopWatching: (() => void) | undefined;
      const finish = (result: MekaReviewActionConfirmResult, dismiss = false) => {
        if (this.pending.get(target.id)?.requestId !== requestId) return;
        this.pending.delete(target.id);
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        stopWatching?.();
        if (dismiss) {
          try { target.dismiss(requestId); } catch {}
        }
        resolve(result);
      };
      const cancel = () => finish(cancelled, true);
      const timer = setTimeout(cancel, this.timeoutMs);
      timer.unref();
      this.pending.set(target.id, { requestId, respond: reply => finish(resultFor(input, reply)) });
      signal.addEventListener('abort', cancel, { once: true });
      try {
        stopWatching = target.onClosed(cancel);
        if (this.pending.get(target.id)?.requestId === requestId) target.open({ ...input, requestId });
        else stopWatching();
      } catch {
        cancel();
      }
    });
  }

  respond(senderId: number, raw: unknown): boolean {
    const reply = responseSchema.safeParse(raw);
    const entry = this.pending.get(senderId);
    if (!reply.success || !entry || reply.data.requestId !== entry.requestId) return false;
    entry.respond(reply.data);
    return true;
  }
}
