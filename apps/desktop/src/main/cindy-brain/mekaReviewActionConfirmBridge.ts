import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { canConfirmMekaMergePreview, MEKA_REVIEW_CONFIRM_REASON_DEFAULT_LENGTH, MEKA_REVIEW_CONFIRM_REASON_MAX_LENGTH,
  MEKA_REVIEW_MERGE_ACTIONS, MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH, MEKA_REVIEW_MERGE_FIX_STATUS_MAX_LENGTH,
  MEKA_REVIEW_MERGE_JOB_MAX_LENGTH, MEKA_REVIEW_MERGE_JOBS_MAX_COUNT, MEKA_REVIEW_MERGE_RUN_MAX_COUNT, selectedMekaMergeRuns,
  type MekaReviewActionConfirmOptions, type MekaReviewActionConfirmRequest,
  type MekaReviewActionConfirmResult, type MekaReviewMergePreview } from '../../shared/meka-review-submit.js';
import { mergeRunIdSchema } from '../meka-psb/mekaPsbMergePreview.js';

export interface MekaReviewActionConfirmWindow {
  id: number;
  open(request: MekaReviewActionConfirmRequest): void;
  dismiss(requestId: string): void;
  onClosed(callback: () => void): () => void;
}

const cancelled = { cancelled: true } as const;
const mergeDescription = z.string().max(MEKA_REVIEW_MERGE_DESCRIPTION_MAX_LENGTH);
const mergeFixStatus = z.string().max(MEKA_REVIEW_MERGE_FIX_STATUS_MAX_LENGTH);
const mergeJobs = z.array(z.string().min(1).max(MEKA_REVIEW_MERGE_JOB_MAX_LENGTH)).max(MEKA_REVIEW_MERGE_JOBS_MAX_COUNT);
const mergeOptionsSchema = z.strictObject({
  p4: z.strictObject({ cleanupPendingChangelist: z.boolean().optional(), commitDescription: mergeDescription.optional(),
    jobs: mergeJobs.optional(), fixStatus: mergeFixStatus.trim().transform(value => value || undefined).optional(),
  }).transform(({ fixStatus, ...rest }) => fixStatus ? { ...rest, fixStatus } : rest).optional(),
  gitlab: z.strictObject({ commitMessage: mergeDescription.optional(), squash: z.boolean().optional(),
    removeSourceBranch: z.boolean().optional() }).optional(),
});
const revision = z.int().positive();
const boundedRunCount = (items: Record<string, unknown>) => Object.keys(items).length <= MEKA_REVIEW_MERGE_RUN_MAX_COUNT;

export const mekaReviewMergePreviewTargetSchema = z.strictObject({
  runId: mergeRunIdSchema, expectedRevision: revision, psbOrigin: z.string().max(2048).optional(),
});

export const mekaReviewMergeOptionsEditorSchema = z.strictObject({
  provider: z.enum(['p4', 'gitlab']),
  defaultDescription: mergeDescription.optional(),
  defaultCleanupPendingChangelist: z.boolean().optional(),
  defaultJobs: mergeJobs.optional(),
  defaultFixStatus: mergeFixStatus.optional(),
  defaultSquash: z.boolean().optional(),
  defaultRemoveSourceBranch: z.boolean().optional(),
});

const responseSchema = z.strictObject({
  requestId: z.uuid(),
  cancelled: z.boolean(),
  reason: z.string().max(MEKA_REVIEW_CONFIRM_REASON_MAX_LENGTH).trim().optional(),
  assignee: z.strictObject({ email: z.email().max(254), name: z.string().trim().min(1).max(512).regex(/^[^\p{Cc}]+$/u) }).nullish(),
  confirmDetachGroup: z.boolean().optional(),
  mergeOptions: mergeOptionsSchema.optional(),
  scope: z.enum(['group', 'single']).optional(),
  expectedRevisions: z.record(mergeRunIdSchema, revision).refine(boundedRunCount).optional(),
  perRunMergeOptions: z.record(mergeRunIdSchema, mergeOptionsSchema).refine(boundedRunCount).optional(),
});
type Response = z.infer<typeof responseSchema>;

function resultFor(input: MekaReviewActionConfirmOptions, reply: Response, preview?: MekaReviewMergePreview): MekaReviewActionConfirmResult {
  const reason = input.reason?.visible ? reply.reason : undefined;
  const assignee = input.assigneePicker && reply.assignee;
  const detach = reply.confirmDetachGroup === true;
  const provider = input.mergeOptionsEditor?.provider;
  const mergeOptions = provider && reply.mergeOptions;
  if (reply.cancelled || (input.reason?.required && !reason) ||
      (reason && reason.length > (input.reason?.maxLength ?? MEKA_REVIEW_CONFIRM_REASON_DEFAULT_LENGTH)) ||
      (input.assigneePicker?.required && !assignee)) return cancelled;
  const base = { cancelled: false as const, ...(reason && { reason }), ...(input.assigneePicker && { assignee: assignee ?? null }) };
  if (input.mergePreviewTarget) {
    const { scope, expectedRevisions, perRunMergeOptions } = reply;
    if (!preview || !scope || !expectedRevisions || !perRunMergeOptions ||
        !canConfirmMekaMergePreview(preview, input.mergePreviewTarget, scope) ||
        detach !== (preview.isJointGroup && scope === 'single')) return cancelled;
    const runs = selectedMekaMergeRuns(preview, scope);
    if (Object.keys(expectedRevisions).length !== runs.length || Object.keys(perRunMergeOptions).length !== runs.length ||
        runs.some(run => {
          const options = perRunMergeOptions[run.runId];
          return expectedRevisions[run.runId] !== run.revision || !options?.[run.provider] || (options.p4 && options.gitlab);
        })) return cancelled;
    return { ...base, scope, expectedRevisions, perRunMergeOptions, confirmDetachGroup: detach,
      ...(runs.length === 1 && { mergeOptions: perRunMergeOptions[runs[0].runId] }) };
  }
  if ((input.detachConfirm?.required && !detach) ||
      (provider && (!mergeOptions || !mergeOptions[provider] || (mergeOptions.p4 && mergeOptions.gitlab)))) return cancelled;
  return { ...base, ...(input.detachConfirm && { confirmDetachGroup: detach }), ...(mergeOptions && { mergeOptions }) };
}

export class MekaReviewActionConfirmBridge {
  private readonly pending = new Map<number, { requestId: string; input: MekaReviewActionConfirmOptions;
    preview?: MekaReviewMergePreview; previewRequest?: AbortController; respond(reply: Response): void }>();

  constructor(private readonly timeoutMs = 180_000) {}

  request(target: MekaReviewActionConfirmWindow, input: MekaReviewActionConfirmOptions, signal: AbortSignal): Promise<MekaReviewActionConfirmResult> {
    if (signal.aborted || this.pending.has(target.id)) return Promise.resolve(cancelled);
    const requestId = randomUUID();
    return new Promise(resolve => {
      let stopWatching: (() => void) | undefined;
      const finish = (result: MekaReviewActionConfirmResult, dismiss = false) => {
        if (this.pending.get(target.id)?.requestId !== requestId) return;
        this.pending.delete(target.id);
        entry.previewRequest?.abort();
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
      const entry: NonNullable<ReturnType<typeof this.pending.get>> = {
        requestId, input, respond: reply => finish(resultFor(input, reply, entry.preview)),
      };
      this.pending.set(target.id, entry);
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

  beginPreview(senderId: number, requestId: string) {
    const entry = this.pending.get(senderId);
    if (!entry || entry.requestId !== requestId || !entry.input.mergePreviewTarget) return null;
    const action = MEKA_REVIEW_MERGE_ACTIONS.find(value => value === entry.input.reviewAction);
    if (!action) return null;
    entry.previewRequest?.abort();
    entry.preview = undefined;
    const controller = new AbortController();
    entry.previewRequest = controller;
    return {
      input: { ...entry.input.mergePreviewTarget, action }, signal: controller.signal,
      accept: (preview: MekaReviewMergePreview) => {
        if (controller.signal.aborted) return false;
        entry.preview = preview;
        return true;
      },
    };
  }

  fileDiffTarget(senderId: number, requestId: string, runId: string, path: string) {
    const entry = this.pending.get(senderId);
    if (!entry || entry.requestId !== requestId || !entry.previewRequest || entry.previewRequest.signal.aborted ||
        !entry.preview?.runs.some(run => run.runId === runId && run.files.some(file => file.path === path))) return null;
    return { input: { runId, path, psbOrigin: entry.input.mergePreviewTarget?.psbOrigin }, signal: entry.previewRequest.signal };
  }

  respond(senderId: number, raw: unknown): boolean {
    const reply = responseSchema.safeParse(raw);
    const entry = this.pending.get(senderId);
    if (!reply.success || !entry || reply.data.requestId !== entry.requestId) return false;
    entry.respond(reply.data);
    return true;
  }
}
