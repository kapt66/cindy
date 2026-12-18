import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createIpcError } from '../../shared/ipc-errors.js';
import { MEKA_REVIEW_JIRA_CONTEXT_REASON_MAX_LENGTH, type MekaReviewJiraContext, type MekaReviewJiraContextOptions,
  type MekaReviewJiraContextRequest, type MekaReviewJiraContextResult } from '../../shared/meka-review-submit.js';
import { jiraContextKeys } from '../meka-psb/mekaPsbReviewClient.js';

interface ContextWindow {
  id: number;
  open(request: MekaReviewJiraContextRequest): void;
  dismiss(requestId: string): void;
  onClosed(callback: () => void): () => void;
}

interface ContextPort {
  load(signal: AbortSignal): Promise<MekaReviewJiraContext>;
  save(keys: string[], signal: AbortSignal, options?: { reason?: string }): Promise<{ run: unknown; claimed?: boolean }>;
}

const requestId = z.uuid();
const reason = z.string().max(MEKA_REVIEW_JIRA_CONTEXT_REASON_MAX_LENGTH).optional();
const response = z.discriminatedUnion('jiraContextAction', [
  z.strictObject({ jiraContextAction: z.literal('load'), requestId }),
  z.strictObject({ jiraContextAction: z.literal('cancel'), requestId }),
  z.strictObject({ jiraContextAction: z.literal('save'), requestId, selectedKeys: jiraContextKeys, reason }),
]);
const cancelled = { confirmed: false } as const;
const unavailable = () => createIpcError('MEKA_REVIEW_UNAVAILABLE', '此审查范围窗口已失效，请重新打开。');

interface PendingContext {
  id: string;
  controller: AbortController;
  port: ContextPort;
  loading?: Promise<MekaReviewJiraContext>;
  saving: boolean;
  candidates?: Set<string>;
  finish(value: MekaReviewJiraContextResult, dismiss: boolean): void;
}

export class MekaReviewJiraContextBridge {
  private readonly pending = new Map<number, PendingContext>();

  request(target: ContextWindow, input: MekaReviewJiraContextOptions, signal: AbortSignal, port: ContextPort): Promise<MekaReviewJiraContextResult> {
    if (signal.aborted) return Promise.resolve(cancelled);
    if (this.pending.has(target.id)) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '请先完成已打开的 Jira 审查范围选择。');
    const id = randomUUID();
    return new Promise(resolve => {
      const controller = new AbortController();
      let stopWatching: (() => void) | undefined;
      const finish = (value: MekaReviewJiraContextResult, dismiss: boolean) => {
        if (this.pending.get(target.id)?.id !== id) return;
        this.pending.delete(target.id);
        controller.abort();
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        stopWatching?.();
        if (dismiss) {
          try { target.dismiss(id); } catch {}
        }
        resolve(value);
      };
      const cancel = () => finish(cancelled, true);
      const timer = setTimeout(cancel, 180_000);
      timer.unref();
      this.pending.set(target.id, { id, port, controller, saving: false, finish });
      signal.addEventListener('abort', cancel, { once: true });
      try {
        stopWatching = target.onClosed(cancel);
        if (this.pending.get(target.id)?.id === id) target.open({
          kind: 'jira-context', requestId: id, claimIfUnassigned: input.claimIfUnassigned,
          takeoverAssignee: input.takeoverAssignee, mode: input.mode, jiraKeyHint: input.jiraKeyHint, titleHint: input.titleHint,
        });
        else stopWatching();
      } catch {
        cancel();
      }
    });
  }

  async respond(senderId: number, raw: unknown) {
    const reply = response.parse(raw);
    const entry = this.pending.get(senderId);
    if (!entry || entry.id !== reply.requestId || entry.saving) throw unavailable();
    if (reply.jiraContextAction === 'cancel') {
      entry.finish(cancelled, true);
      return cancelled;
    }
    const signal = entry.controller.signal;
    if (reply.jiraContextAction === 'load') {
      if (entry.loading) return entry.loading;
      entry.candidates = undefined;
      entry.loading = entry.port.load(signal).then(data => {
        signal.throwIfAborted();
        entry.candidates = new Set(data.candidates.map(item => item.contextKey));
        return data;
      }).finally(() => { entry.loading = undefined; });
      return entry.loading;
    }
    const { selectedKeys } = reply;
    const trimmedReason = reply.reason?.trim() || undefined;
    const candidates = entry.candidates;
    if (!candidates || selectedKeys.some(key => !candidates.has(key))) {
      throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '选中的提审已不在候选范围内，请重新加载。');
    }
    entry.saving = true;
    try {
      const { run, claimed } = await entry.port.save(selectedKeys, signal, trimmedReason ? { reason: trimmedReason } : undefined);
      signal.throwIfAborted();
      const result = { confirmed: true as const, selectedKeys, selectedCount: selectedKeys.length, claimed, run };
      entry.finish(result, true);
      return result;
    } finally {
      entry.saving = false;
    }
  }
}
