import { randomBytes } from 'node:crypto';
import type { SharedTaskMekaReviewRequest, SharedTaskMekaReviewResponse } from '@cindy/device-link';

interface ReviewBinding {
  sessionId: string;
  instanceId: string;
  approvalRevision: string;
  title: string;
  /** Host-only fences for the session row and the approved registry entry. */
  sessionRevision: string;
  instance: object;
}

interface ReviewScope {
  peer: string;
  sessionId: string;
  sharedTaskId: string;
  memberId: string;
  accountId: string;
  isCurrent(): boolean;
}

const formLifetimeMs = 5 * 60_000;
const maxForms = 256;
const denied = () => new Error('MCP_APP_SOURCE_UNAVAILABLE');
const keyOf = (scope: ReviewScope) => JSON.stringify([scope.peer, scope.sessionId, scope.sharedTaskId, scope.memberId, scope.accountId]);

export function createSharedMekaReview(ports: {
  read(sessionId: string, current: () => boolean): Promise<ReviewBinding | null>;
  execute(binding: ReviewBinding, jiraKey: string, scope: ReviewScope, assertCurrent: () => Promise<void>, signal: AbortSignal): Promise<string>;
  now?(): number;
}) {
  const forms = new Map<string, { token: string; expiry: number; scope: ReviewScope; binding: ReviewBinding }>();
  const running = new Set<string>();
  const now = ports.now ?? (() => Date.now());

  return async (scope: ReviewScope, request: SharedTaskMekaReviewRequest): Promise<SharedTaskMekaReviewResponse> => {
    if (!scope.isCurrent()) {
      if (request.action === 'availability') return { available: false };
      throw denied();
    }
    const key = keyOf(scope);
    if (request.action === 'availability' || request.action === 'open') {
      const binding = await ports.read(scope.sessionId, scope.isCurrent);
      if (request.action === 'availability') return binding && scope.isCurrent()
        ? { available: true, title: binding.title } : { available: false };
      if (!binding || !scope.isCurrent() || running.has(key)) throw denied();
      const time = now();
      for (const [id, item] of forms) if (item.expiry <= time || !item.scope.isCurrent()) forms.delete(id);
      if (!forms.has(key) && forms.size >= maxForms) throw denied();
      const token = randomBytes(32).toString('hex');
      forms.set(key, { token, expiry: time + formLifetimeMs, scope, binding });
      return { token, form: { title: binding.title, submitText: '发起提审', label: 'JiraKey', maxLength: 64 } };
    }
    const form = forms.get(key);
    if (!form || form.token !== request.token || form.expiry <= now() || running.has(key)) throw denied();
    // Consume before any await. Neither a relay replay nor a parallel submit can run twice.
    forms.delete(key);
    running.add(key);
    const current = () => scope.isCurrent() && form.scope.isCurrent();
    const assertCurrent = async () => {
      if (!current()) throw denied();
      const latest = await ports.read(scope.sessionId, current);
      if (!current() || !latest || latest.instance !== form.binding.instance ||
          latest.approvalRevision !== form.binding.approvalRevision || latest.sessionRevision !== form.binding.sessionRevision)
        throw denied();
    };
    const lifetime = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(90_000)]);
    const watcher = setInterval(() => { if (!current()) lifetime.abort(denied()); }, 100);
    watcher.unref?.();
    try {
      await assertCurrent();
      signal.throwIfAborted();
      const runId = await ports.execute(form.binding, request.jiraKey, scope, assertCurrent, signal);
      await assertCurrent();
      if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(runId)) throw new Error('MCP_APP_ACTION_FAILED');
      return { registered: true, runId };
    } finally {
      clearInterval(watcher);
      lifetime.abort();
      running.delete(key);
    }
  };
}
