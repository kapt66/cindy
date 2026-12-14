import { toStructuredSubmitError } from '../../shared/meka-submit-error.js';
import { readMekaWorkspaceGitReviewRequest, type MekaWorkspaceGitReviewRequest } from '../../shared/meka-workspace-git-review.js';
import type {
  MekaWorkspaceGitReviewConfirmation, MekaWorkspaceGitReviewExecutionCommand, MekaWorkspaceGitReviewExecutionResult,
} from '../../shared/meka-workspace-git-review-execution.js';

const mekaReviewOperationId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const mekaReviewConfirmLimit = 128;
type MekaReviewRouterSelection = Omit<MekaWorkspaceGitReviewRequest, 'sessionId' | 'targetId'> & { instanceId: string };
type MekaReviewRouterCommand = MekaWorkspaceGitReviewExecutionCommand extends infer Command
  ? Command extends MekaWorkspaceGitReviewExecutionCommand ? Omit<Command, 'selection'> & { selection: MekaReviewRouterSelection } : never
  : never;

interface MekaReviewResolvedScope {
  readonly ownerId: string;
  readonly routerId: string;
  readonly instanceId: string;
  readonly checkoutId: string;
  readonly repositoryKey: string;
  readonly bindingGeneration: string;
}

interface MekaWorkspaceGitReviewExecutionDeps {
  resolveCurrentScope(selection: MekaWorkspaceGitReviewRequest): Promise<MekaReviewResolvedScope | null>;
  confirmInMain(selection: MekaWorkspaceGitReviewRequest, prepared: MekaWorkspaceGitReviewConfirmation): Promise<boolean>;
  dispatch(command: MekaReviewRouterCommand, scope: MekaReviewResolvedScope): Promise<MekaWorkspaceGitReviewExecutionResult | MekaWorkspaceGitReviewConfirmation>;
  now?: () => number;
}

function mekaReviewCheckoutKey(scope: MekaReviewResolvedScope) {
  return JSON.stringify([scope.ownerId, scope.routerId, scope.instanceId, scope.checkoutId]);
}

function mekaReviewTerminalReceipt(result: MekaWorkspaceGitReviewExecutionResult | MekaWorkspaceGitReviewConfirmation,
  id: string, action: MekaWorkspaceGitReviewConfirmation['action']) {
  return result.kind === 'receipt' && result.id === id && result.action === action && result.status !== 'unknown' &&
    result.files.length > 0 && result.files.every(file => file.status === 'written' || file.status === 'not-started' || file.status === 'conflict') &&
    (result.status === 'complete' && result.files.every(file => file.status === 'written') ||
      result.status === 'partial' && result.files.some(file => file.status === 'written') && result.files.some(file => file.status !== 'written') ||
      result.status === 'conflict' && result.files.every(file => file.status !== 'written') && result.files.some(file => file.status === 'conflict') ||
      result.status === 'not-applied' && result.files.every(file => file.status === 'not-started'));
}

export function createMekaWorkspaceGitReviewExecutor(deps?: MekaWorkspaceGitReviewExecutionDeps) {
  const pending = new Map<string, { checkout: string; generation: string; selection: string; prepared: MekaWorkspaceGitReviewConfirmation }>();
  const preparing = new Set<{ checkout: string; invalidated: boolean }>();
  const prompting = new Set<{ checkout: string; invalidated: boolean }>();
  const unresolved = new Map<string, {
    id: string; action: MekaWorkspaceGitReviewConfirmation['action']; selection: MekaReviewRouterSelection; repositoryKey: string;
  }>();
  const now = deps?.now ?? Date.now;
  return async (raw: unknown): Promise<MekaWorkspaceGitReviewExecutionResult | MekaWorkspaceGitReviewConfirmation> => {
    if (!deps) return { kind: 'blocked', reason: 'unavailable' };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'blocked', reason: 'invalid' };
    const { kind, selection, id, sourceId } = raw as Record<string, unknown>;
    const selected = readMekaWorkspaceGitReviewRequest(selection);
    if (!selected || (kind !== 'prepare' && kind !== 'execute' && kind !== 'receipt')) return { kind: 'blocked', reason: 'invalid' };
    if (kind === 'prepare' ? id !== undefined ||
      (sourceId !== undefined && (typeof sourceId !== 'string' || !mekaReviewOperationId.test(sourceId)))
      : sourceId !== undefined || typeof id !== 'string' || !mekaReviewOperationId.test(id)) {
      return { kind: 'blocked', reason: 'invalid' };
    }
    const { jiraKey, linkId, targetId, submodulePath } = selected;
    const routerSelection = { jiraKey, linkId, instanceId: targetId, submodulePath };
    const selectionKey = JSON.stringify(selected);
    let sent = false;
    try {
      const scope = await deps.resolveCurrentScope(selected);
      if (!scope || scope.instanceId !== targetId || !scope.ownerId || !scope.routerId ||
          !scope.checkoutId || !scope.repositoryKey || !scope.bindingGeneration) return { kind: 'blocked', reason: 'not-authorized' };
      const checkout = mekaReviewCheckoutKey(scope);
      const isCurrent = async () => {
        const current = await deps.resolveCurrentScope(selected);
        return current !== null && mekaReviewCheckoutKey(current) === checkout &&
          current.repositoryKey === scope.repositoryKey && current.bindingGeneration === scope.bindingGeneration;
      };
      const recovery = unresolved.get(checkout);
      if ((recovery && recovery.repositoryKey !== scope.repositoryKey) ||
          (kind === 'receipt' && !recovery && [...unresolved.values()].some(item => item.id === id))) {
        return { kind: 'blocked', reason: 'not-authorized' };
      }
      if (recovery && (kind !== 'receipt' || id !== recovery.id)) return { kind: 'recovery-required', id: recovery.id };
      if (kind === 'prepare') {
        for (const [handle, ticket] of pending) {
          if (ticket.prepared.expiresAt <= now()) pending.delete(handle);
        }
        if (pending.size + preparing.size >= mekaReviewConfirmLimit) return { kind: 'blocked', reason: 'busy' };
        const attempt = { checkout, invalidated: false };
        preparing.add(attempt);
        let result;
        try {
          result = await deps.dispatch({ kind, selection: routerSelection, sourceId: sourceId as string | undefined }, scope);
          if (!await isCurrent()) return { kind: 'blocked', reason: 'cancelled' };
        } finally {
          preparing.delete(attempt);
        }
        const active = unresolved.get(checkout);
        if (active) return { kind: 'recovery-required', id: active.id };
        if (attempt.invalidated) return { kind: 'blocked', reason: 'stale' };
        if (result.kind !== 'confirm') return result.kind === 'blocked' ? result : { kind: 'blocked', reason: 'unavailable' };
        const time = now();
        if (!mekaReviewOperationId.test(result.id) || result.action !== (sourceId === undefined ? 'apply' : 'undo') ||
          !Number.isSafeInteger(result.expiresAt) || result.expiresAt <= time || result.expiresAt > time + 70_000 ||
          result.version.submodulePath !== submodulePath || result.version.repositoryKey !== scope.repositoryKey || !result.files.length ||
          pending.has(result.id) || pending.size >= mekaReviewConfirmLimit) return { kind: 'blocked', reason: 'unavailable' };
        pending.set(result.id, { checkout, generation: scope.bindingGeneration, selection: selectionKey, prepared: structuredClone(result) });
        return result;
      }
      if (typeof id !== 'string') return { kind: 'blocked', reason: 'invalid' };
      if (kind === 'execute') {
        const ticket = pending.get(id);
        if (!ticket || ticket.checkout !== checkout || ticket.generation !== scope.bindingGeneration ||
            ticket.prepared.version.repositoryKey !== scope.repositoryKey ||
            ticket.selection !== selectionKey || ticket.prepared.expiresAt <= now()) {
          return { kind: 'blocked', reason: 'stale' };
        }
        pending.delete(id);
        const prompt = { checkout, invalidated: false };
        prompting.add(prompt);
        try {
          if (!await deps.confirmInMain(selected, ticket.prepared) || !await isCurrent()) return { kind: 'blocked', reason: 'cancelled' };
        } finally {
          prompting.delete(prompt);
        }
        if (ticket.prepared.expiresAt <= now()) return { kind: 'blocked', reason: 'stale' };
        const active = unresolved.get(checkout);
        if (active) return { kind: 'recovery-required', id: active.id };
        if (prompt.invalidated) return { kind: 'blocked', reason: 'stale' };
        unresolved.set(checkout, { id, action: ticket.prepared.action, selection: routerSelection, repositoryKey: scope.repositoryKey });
        for (const [handle, candidate] of pending) {
          if (candidate.checkout === checkout) pending.delete(handle);
        }
        for (const attempt of [...preparing, ...prompting]) {
          if (attempt.checkout === checkout) attempt.invalidated = true;
        }
        sent = true;
      }
      const active = sent ? unresolved.get(checkout) : recovery;
      const result = await deps.dispatch({ kind, selection: active?.selection ?? routerSelection, id }, scope);
      if (!await isCurrent() || result.kind === 'confirm' ||
        ('id' in result && result.id !== id) || (active && result.kind === 'receipt' && result.action !== active.action)) {
        return sent ? { kind: 'outcome-unknown', id } : { kind: 'blocked', reason: 'unavailable' };
      }
      if (active && unresolved.get(checkout) === active && mekaReviewTerminalReceipt(result, id, active.action)) {
        unresolved.delete(checkout);
      } else if (sent && (result.kind !== 'receipt' || result.status !== 'unknown')) {
        return { kind: 'outcome-unknown', id };
      }
      return result;
    } catch (error) {
      const errorDetails = toStructuredSubmitError(error, {
        code: 'WORKSPACE_GIT_REVIEW_EXECUTION_FAILED', layer: 'host_ipc', stage: sent ? 'publish' : 'prepare',
        summary: 'The workspace Git review command returned no receipt', recoveryStrategy: sent ? 'readonly_reconcile' : 'user_action',
      });
      return sent && typeof id === 'string' ? { kind: 'outcome-unknown', id, errorDetails } : { kind: 'blocked', reason: 'unavailable', errorDetails };
    }
  };
}
