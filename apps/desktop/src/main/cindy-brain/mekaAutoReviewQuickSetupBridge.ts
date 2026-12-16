import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import type { MekaAutoReviewEnableResult, MekaAutoReviewPanelReadiness, MekaAutoReviewQuickSetupDismissal,
  MekaAutoReviewQuickSetupReply, MekaAutoReviewQuickSetupRequest } from '../../shared/meka-automation-readiness.js';

interface QuickSetupWindow {
  id: number;
  open(request: MekaAutoReviewQuickSetupRequest): void;
  dismiss(dismissal: MekaAutoReviewQuickSetupDismissal): void;
  onClosed(callback: () => void): () => void;
}

interface PendingSetup {
  requestId: string;
  enableAndSync(signal: AbortSignal): Promise<MekaAutoReviewEnableResult | null>;
  controller: AbortController;
  submitting: boolean;
  finish(result: MekaAutoReviewEnableResult, notify: boolean): void;
}

const responseSchema = z.strictObject({ requestId: z.uuid(), action: z.enum(['cancel', 'complete']) });
const cancelled = { status: 'cancelled' } as const;

export class MekaAutoReviewQuickSetupBridge {
  private readonly pending = new Map<number, PendingSetup>();

  constructor(private readonly timeoutMs = 180_000) {}

  request(target: QuickSetupWindow, readiness: MekaAutoReviewPanelReadiness, signal: AbortSignal,
    enableAndSync: PendingSetup['enableAndSync']): Promise<MekaAutoReviewEnableResult> {
    if (signal.aborted || this.pending.has(target.id)) return Promise.resolve(cancelled);
    const requestId = randomUUID();
    return new Promise(resolve => {
      let stopWatching: (() => void) | undefined;
      const controller = new AbortController();
      const finish = (result: MekaAutoReviewEnableResult, notify: boolean) => {
        if (this.pending.get(target.id)?.requestId !== requestId) return;
        this.pending.delete(target.id);
        controller.abort();
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        stopWatching?.();
        if (notify) {
          try { target.dismiss({ requestId }); } catch {}
        }
        resolve(result);
      };
      const cancel = () => finish(cancelled, true);
      const timer = setTimeout(cancel, this.timeoutMs);
      timer.unref();
      this.pending.set(target.id, { requestId, enableAndSync, controller, submitting: false, finish });
      signal.addEventListener('abort', cancel, { once: true });
      try {
        stopWatching = target.onClosed(cancel);
        if (this.pending.get(target.id)?.requestId === requestId) target.open({ requestId, readiness });
        else stopWatching();
      } catch {
        cancel();
      }
    });
  }

  async respond(senderId: number, raw: unknown): Promise<MekaAutoReviewQuickSetupReply> {
    const parsed = responseSchema.safeParse(raw);
    const entry = this.pending.get(senderId);
    if (!parsed.success || !entry || parsed.data.requestId !== entry.requestId) return { closed: false };
    if (parsed.data.action === 'cancel') {
      entry.finish(cancelled, false);
      return { closed: true };
    }
    if (entry.submitting) return { closed: false };
    entry.submitting = true;
    try {
      const result = await entry.enableAndSync(entry.controller.signal);
      if (entry.controller.signal.aborted) return { closed: true };
      if (!result) {
        entry.finish(cancelled, false);
        return { closed: true };
      }
      if (result.status !== 'enabled' || result.synced !== true) return { closed: false, result };
      entry.finish(result, false);
      return { closed: true, result };
    } catch (error) {
      if (entry.controller.signal.aborted) return { closed: true };
      throw error;
    } finally {
      entry.submitting = false;
    }
  }
}
