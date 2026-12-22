import { createHash, randomBytes } from 'node:crypto';
import { isValidMekaGitTargetId, type MekaReviewTarget } from '../../shared/meka-review-submit.js';

type Binding = {
  dataOwnerId: string;
  sessionId: string;
  vcsKind: MekaReviewTarget['vcsKind'];
  targetScopeHash: string;
};

type ConfirmedSelection = { jiraKey: string; reviewers: string[] };
export type ReviewConfirmationIssue = { mode: 'desktop_modal' | 'headless_chat_fallback'; revertAfterSubmit?: boolean }
  & Partial<ConfirmedSelection>;
export type AutomationReviewConfirmationTarget = MekaReviewTarget & Pick<Binding, 'dataOwnerId' | 'sessionId'>;
export interface AutomationReviewConfirmationOptions {
  runId: string;
  jiraKey: string;
  reviewers: readonly string[];
  revertAfterSubmit?: boolean;
  ttlMs?: number;
}
type AutomationReviewConfirmationIssue = ConfirmedSelection & {
  mode: 'automation_scoped';
  runId: string;
  revertAfterSubmit: boolean;
};
export type ReviewConfirmationRequest = ConfirmedSelection & { chatConfirmed?: boolean; keepLocalEdits?: boolean };
type Confirmation = Binding & Partial<ConfirmedSelection> & ({ mode: ReviewConfirmationIssue['mode'] }
  | Pick<AutomationReviewConfirmationIssue, 'mode' | 'runId'>) & {
  revertAfterSubmit?: boolean;
  token: string;
  issuedAtMs: number;
  expiresAtMs: number;
  state: 'available' | 'in_flight' | 'consumed';
};

export type ReviewConfirmationClaim = { token: string; revertAfterSubmit?: boolean };

function sorted(values?: string[]) {
  return values?.length ? [...new Set(values)].sort() : undefined;
}

export function targetScopeHash(target: MekaReviewTarget, platform = process.platform) {
  const scope = target.vcsKind === 'p4_review' ? (() => {
    const { workspaceId, workspacePath, changelist, updateReviewId, files, allowReopenFromChangelists } = target.scope;
    const root = workspacePath?.replaceAll('\\', '/').replace(/\/$/u, '');
    return [workspaceId, platform === 'win32' ? root?.toLowerCase() : root, changelist?.toLowerCase() === 'default' ? undefined : changelist,
      updateReviewId, sorted(files), sorted(allowReopenFromChangelists)];
  })() : [target.scope.instanceId, target.scope.submodulePath, target.scope.targetBranch, sorted(target.scope.paths)];
  return createHash('sha256').update(JSON.stringify([target.vcsKind, scope])).digest('hex');
}

function normalizedReviewers(reviewers?: string[]) {
  return sorted(reviewers?.map(email => email.trim().toLowerCase()));
}

const TTL_MS = 600_000;

export function createMekaReviewConfirmationStore(now = Date.now) {
  const entries = new Map<string, { record: Confirmation; claim?: ReviewConfirmationClaim }>();
  function issue(binding: Binding, selection: ReviewConfirmationIssue | AutomationReviewConfirmationIssue, ttlMs: number) {
    const issuedAtMs = now();
    for (const [token, { record }] of entries) {
      if (record.expiresAtMs <= issuedAtMs || record.state === 'consumed') entries.delete(token);
    }
    const token = randomBytes(24).toString('base64url');
    entries.set(token, { record: { ...binding, ...selection, token,
      jiraKey: selection.jiraKey?.toUpperCase(), reviewers: normalizedReviewers(selection.reviewers),
      issuedAtMs, expiresAtMs: issuedAtMs + ttlMs, state: 'available' } });
    return token;
  }

  return {
    reset() { entries.clear(); },
    issue(binding: Binding, selection: ReviewConfirmationIssue) {
      if (selection.mode !== 'desktop_modal' && selection.mode !== 'headless_chat_fallback') {
        throw new Error('Invalid interactive review confirmation mode');
      }
      return issue(binding, selection, TTL_MS);
    },
    issueAutomationConfirmation(target: AutomationReviewConfirmationTarget, options: AutomationReviewConfirmationOptions) {
      const { dataOwnerId, sessionId, vcsKind } = target;
      const { runId, reviewers, revertAfterSubmit = false, ttlMs = TTL_MS } = options;
      const jiraKey = options.jiraKey.trim();
      const hasScope = target.vcsKind === 'p4_review'
        ? /^[1-9]\d{0,15}$/u.test(target.scope.updateReviewId ?? '') && Number.isSafeInteger(Number(target.scope.updateReviewId))
        : isValidMekaGitTargetId(target.scope.instanceId ?? '')
          && Boolean(target.scope.paths?.length && target.scope.paths.every(path => path.trim()));
      if (!dataOwnerId.trim() || !sessionId.trim() || !runId.trim() || !hasScope
        || (jiraKey && !/^[A-Za-z][A-Za-z0-9_]{0,47}-[1-9]\d{0,14}$/u.test(jiraKey))
        || reviewers.some(reviewer => !reviewer.trim())
        || !Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
        throw new Error('Invalid automation review confirmation scope');
      }
      return issue({ dataOwnerId, sessionId, vcsKind, targetScopeHash: targetScopeHash(target) }, {
        mode: 'automation_scoped', runId, jiraKey, reviewers: [...reviewers], revertAfterSubmit,
      }, ttlMs);
    },
    claim(token: string, binding: Binding, request: ReviewConfirmationRequest, hasDesktopWindow: boolean): ReviewConfirmationClaim | undefined {
      const entry = entries.get(token);
      const record = entry?.record;
      if (!entry || !record || record.state !== 'available' || record.expiresAtMs <= now() ||
          record.dataOwnerId !== binding.dataOwnerId || record.sessionId !== binding.sessionId ||
          record.vcsKind !== binding.vcsKind || record.targetScopeHash !== binding.targetScopeHash ||
          ((record.mode === 'automation_scoped' || record.jiraKey) && (record.jiraKey ?? '') !== request.jiraKey.trim().toUpperCase()) ||
          ((record.mode === 'automation_scoped' || record.reviewers) && JSON.stringify(record.reviewers ?? []) !== JSON.stringify(normalizedReviewers(request.reviewers) ?? [])) ||
          request.keepLocalEdits !== undefined && record.revertAfterSubmit !== !request.keepLocalEdits ||
          record.mode === 'headless_chat_fallback' && (!request.chatConfirmed || hasDesktopWindow)) return;
      record.state = 'in_flight';
      return entry.claim = { token, revertAfterSubmit: record.revertAfterSubmit };
    },
    release(claim: ReviewConfirmationClaim) {
      const entry = entries.get(claim.token);
      if (entry?.claim !== claim || entry.record.state !== 'in_flight') return;
      entry.claim = undefined;
      entry.record.state = 'available';
    },
    consume(claim: ReviewConfirmationClaim, hasDesktopWindow: boolean) {
      const entry = entries.get(claim.token);
      if (entry?.claim !== claim || entry.record.state !== 'in_flight' || entry.record.expiresAtMs <= now() ||
          entry.record.mode === 'headless_chat_fallback' && hasDesktopWindow) return false;
      entry.record.state = 'consumed';
      return true;
    },
  };
}
