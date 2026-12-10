import type { createMekaReviewSubmitService } from '../meka-psb/mekaReviewSubmitService.js';

export const SHARED_MEKA_REVIEW_PROXY_OP = 'meka-workspace-review-v2';
export const mekaReviewActions = [
  'availability', 'search-jira', 'list-reviewers', 'list-candidates', 'scan-repo', 'read-file-diff', 'analyze-scope', 'cancel', 'submit-batch',
] as const;
export type MekaReviewAction = typeof mekaReviewActions[number];
export type MekaReviewProxyAction = MekaReviewAction | 'diagnose';

type ReviewService = ReturnType<typeof createMekaReviewSubmitService>;
type SharedMekaReviewServicePorts = Pick<Parameters<typeof createSharedMekaReview>[0], 'create' | 'invoke'>;
let sharedMekaReviewServicePorts: SharedMekaReviewServicePorts | undefined;

export function setSharedMekaReviewServicePorts(ports: SharedMekaReviewServicePorts): void {
  sharedMekaReviewServicePorts = ports;
}

export function getSharedMekaReviewServicePorts(): SharedMekaReviewServicePorts | undefined {
  return sharedMekaReviewServicePorts;
}
interface ReviewScope {
  peer: string;
  sessionId: string;
  sharedTaskId: string;
  memberId: string;
  accountId: string;
  isCurrent(): boolean;
}

type ActiveReviewScope = Pick<ReviewScope, 'peer' | 'sessionId'> & { dispose(): void };
const activeReviewScopes = new Set<ActiveReviewScope>();

/** Call after the host invalidates an inbound peer link or revokes shared review access to a session. */
export function disposeSharedMekaReviewServices(scope: { peer: string } | { sessionId: string }): void {
  for (const entry of activeReviewScopes) {
    if ('peer' in scope ? entry.peer === scope.peer : entry.sessionId === scope.sessionId) entry.dispose();
  }
}

export function readSharedMekaReviewProxy(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { op, action, input } = value as Record<string, unknown>;
  if (op !== SHARED_MEKA_REVIEW_PROXY_OP || (action !== 'diagnose' && !mekaReviewActions.some(item => item === action)) ||
      Object.keys(value).length !== 3 || !input || typeof input !== 'object' || Array.isArray(input) || 'deviceId' in input) return null;
  return { action: action as MekaReviewProxyAction, input: input as Record<string, unknown> };
}

export function mekaReviewActionSessionId(action: MekaReviewProxyAction, input: Record<string, unknown>): unknown {
  if (action === 'submit-batch') return input.originSessionId;
  return input.sessionId;
}

export function createSharedMekaReview(ports: {
  authorize(sessionId: string, current: () => boolean): Promise<(() => boolean) | null>;
  create(current: () => boolean, assertCanSubmit: () => Promise<void>): Promise<ReviewService>;
  invoke(service: ReviewService, action: MekaReviewProxyAction, input: unknown): Promise<unknown>;
  audit(message: string, fields: Record<string, unknown>): void;
}) {
  const instances = new Map<string, ActiveReviewScope & { current(): boolean; service: Promise<ReviewService> }>();
  const denied = () => new Error('MCP_APP_SOURCE_UNAVAILABLE');

  return async (scope: ReviewScope, request: NonNullable<ReturnType<typeof readSharedMekaReviewProxy>>): Promise<unknown> => {
    const { action, input } = request;
    const unavailable = () => {
      if (action === 'availability') return { available: false };
      throw denied();
    };
    if (!scope.isCurrent() || (action !== 'cancel' && mekaReviewActionSessionId(action, input) !== scope.sessionId)) return unavailable();
    let revoked = false;
    const requestCurrent = () => !revoked && scope.isCurrent();
    const admission = { peer: scope.peer, sessionId: scope.sessionId, dispose: () => { revoked = true; } };
    activeReviewScopes.add(admission);
    let approvalCurrent: (() => boolean) | null;
    try { approvalCurrent = await ports.authorize(scope.sessionId, requestCurrent); }
    finally { activeReviewScopes.delete(admission); }
    if (!requestCurrent() || !approvalCurrent?.()) return unavailable();
    const actor = { sharedTaskId: scope.sharedTaskId, memberId: scope.memberId, accountId: scope.accountId, sessionId: scope.sessionId };
    const key = JSON.stringify([scope.peer, actor]);
    for (const entry of instances.values()) if (!entry.current()) entry.dispose();
    let entry = instances.get(key);
    if (!entry) {
      if (action === 'cancel') return { cancelled: false };
      if (instances.size >= 128) instances.values().next().value?.dispose();
      const current = (): boolean => instances.get(key) === created && requestCurrent() && approvalCurrent();
      let ready: ReviewService | undefined;
      const service = Promise.resolve().then(() => {
        if (!current()) throw denied();
        return ports.create(current, async () => {
          if (!current()) throw denied();
          const latest = await ports.authorize(scope.sessionId, current);
          if (!latest?.() || !current()) throw denied();
        });
      }).then(value => {
        if (instances.get(key) === created) ready = value;
        else value.dispose();
        return value;
      });
      const created = { peer: scope.peer, sessionId: scope.sessionId, current, service, dispose() {
        if (instances.get(key) !== created) return;
        instances.delete(key);
        activeReviewScopes.delete(created);
        ready?.dispose();
      } };
      entry = created;
      instances.set(key, created);
      activeReviewScopes.add(created);
      void service.catch(created.dispose);
    }
    const service = await entry.service;
    const assertCurrent = () => {
      if (!requestCurrent() || !approvalCurrent() || !entry.current()) throw denied();
    };
    assertCurrent();
    if (action === 'submit-batch') ports.audit('shared review submission requested', actor);
    const result = await ports.invoke(service, action, input);
    if (action === 'submit-batch') ports.audit('shared review submission completed', actor);
    assertCurrent();
    return result;
  };
}
