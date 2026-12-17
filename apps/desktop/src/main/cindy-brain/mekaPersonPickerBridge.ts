import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { cancelledMekaPersonPicker, MEKA_PERSON_PICKER_PREFILL_MAX, type MekaPersonPickerRequest, type MekaPersonPickerResult,
  type MekaPickedJira, type MekaPickedPerson } from '../../shared/meka-review-submit.js';

export interface MekaPersonPickerWindow {
  id: number;
  open(request: MekaPersonPickerRequest): void;
  dismiss(requestId: string): void;
  onClosed(callback: () => void): () => void;
}

const responseSchema = z.strictObject({
  requestId: z.uuid(),
  revertAfterSubmit: z.boolean().optional(),
  jira: z.strictObject({
    key: z.string().regex(/^[A-Z][A-Z0-9_]{0,47}-[1-9]\d{0,14}$/i),
    summary: z.string().trim().min(1).max(4096),
  }).optional(),
  people: z.array(z.strictObject({
    email: z.string().trim().max(254).pipe(z.email()),
    name: z.string().trim().min(1).max(512).regex(/^[^\p{Cc}]+$/u),
  })).max(MEKA_PERSON_PICKER_PREFILL_MAX),
});

export class MekaPersonPickerBridge {
  private readonly pending = new Map<number, {
    requestId: string;
    limit: number;
    finish(people: MekaPickedPerson[], jira?: MekaPickedJira, revertAfterSubmit?: boolean, dismiss?: boolean): void;
  }>();

  constructor(private readonly timeoutMs = 300_000) {}

  request(target: MekaPersonPickerWindow, input: Omit<MekaPersonPickerRequest, 'requestId'>, signal: AbortSignal): Promise<MekaPersonPickerResult> {
    if (signal.aborted || this.pending.has(target.id)) return Promise.resolve(cancelledMekaPersonPicker());
    const requestId = randomUUID();
    return new Promise(resolve => {
      let stopWatching: (() => void) | undefined;
      const finish = (people: MekaPickedPerson[], jira?: MekaPickedJira, revertAfterSubmit?: boolean, dismiss = false) => {
        if (this.pending.get(target.id)?.requestId !== requestId) return;
        this.pending.delete(target.id);
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        stopWatching?.();
        if (dismiss) {
          try { target.dismiss(requestId); } catch {}
        }
        const complete = people.length > 0 && (input.reviewInfo ? Boolean(jira) : !jira);
        resolve(complete ? { cancelled: false, person: people[0], people, ...(jira && { jira }),
          ...(input.reviewInfo?.vcsKind === 'p4_review' && revertAfterSubmit !== undefined && { revertAfterSubmit }) } : cancelledMekaPersonPicker());
      };
      const cancel = () => finish([], undefined, undefined, true);
      const timer = setTimeout(cancel, this.timeoutMs);
      timer.unref();
      const limit = input.mode === 'single' ? 1 : !input.reviewInfo && input.selectedEmails ? MEKA_PERSON_PICKER_PREFILL_MAX : 20;
      this.pending.set(target.id, { requestId, limit, finish });
      signal.addEventListener('abort', cancel, { once: true });
      try {
        stopWatching = target.onClosed(() => finish([]));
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
    if (!reply.success || !entry || reply.data.requestId !== entry.requestId || reply.data.people.length > Math.max(20, entry.limit)) return false;
    const people = [...new Map(reply.data.people.map(person => [person.email.toLowerCase(), person])).values()];
    if (people.length > entry.limit) entry.finish([]);
    else entry.finish(people, reply.data.jira, reply.data.revertAfterSubmit);
    return true;
  }
}
