import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { runMekaApprovedExecutor, type MekaExecutorBinding } from '../cindy-brain/mekaSubmitApproval.js';
import type { MekaSubmitWrite } from './mekaSubmitAdapters.desktop.js';

const mekaPermissionDenied = { ok: false, errorCode: 'PERMISSION_DENIED', outcomeKnown: true };

type MekaApprovalScope = {
  write: MekaSubmitWrite;
  used: boolean;
  dispatched: boolean;
  isCurrent: () => boolean;
  p4Binding?: MekaExecutorBinding;
};

/**
 * Main-owned write approval gate for native Meka submissions.
 * Keeps read-only preflight checks (such as `p4_status`) outside `runMekaApprovedExecutor`
 * and activates the single-shot executor confirmation scope ONLY for the approved `p4_submit` call.
 */
export function createMekaHostSubmitApprovalGate() {
  const scope = new AsyncLocalStorage<MekaApprovalScope>();
  return {
    consumeWriteAuthorization(write: MekaSubmitWrite): boolean {
      const approval = scope.getStore();
      if (!approval || approval.used || !approval.isCurrent() || !isDeepStrictEqual(approval.write, write)) return false;
      approval.used = true;
      return true;
    },
    runApprovedP4Dispatch<T>(write: Extract<MekaSubmitWrite, { kind: 'p4' }>, dispatch: () => Promise<T>): Promise<T> {
      const approval = scope.getStore();
      if (!approval || !approval.used || approval.dispatched || !approval.p4Binding ||
          !approval.isCurrent() || !isDeepStrictEqual(approval.write, write)) {
        return Promise.resolve(mekaPermissionDenied as T);
      }
      approval.dispatched = true;
      return runMekaApprovedExecutor(approval.p4Binding, dispatch);
    },
    runP4Write<T>(
      input: {
        sessionId: string;
        directory: string;
        executorInstanceId: string;
        args: Extract<MekaSubmitWrite, { kind: 'p4' }>['args'];
        isCurrent: () => boolean;
      },
      run: () => Promise<T>,
    ): Promise<T> {
      const { changelist, ...fields } = input.args;
      const wire = { ...fields, ...(typeof changelist === 'number' ? { changelist } : {}) };
      const entry = {
        instanceId: input.executorInstanceId,
        ghostId: input.executorInstanceId,
        tool: 'p4_submit',
        args: wire,
        targetId: input.sessionId,
        receipt: randomUUID(),
      };
      return scope.run({
        write: {
          kind: 'p4', sessionId: input.sessionId, directory: input.directory,
          executorInstanceId: input.executorInstanceId, args: input.args,
        },
        used: false,
        dispatched: false,
        isCurrent: input.isCurrent,
        p4Binding: { entry, sessionId: input.sessionId, isCurrent: input.isCurrent, used: false },
      }, run);
    },
    runGitWrite<T>(
      input: { projectId: string; input: Extract<MekaSubmitWrite, { kind: 'git' }>['input']; isCurrent: () => boolean },
      run: () => Promise<T>,
    ): Promise<T> {
      return scope.run({
        write: { kind: 'git', projectId: input.projectId, input: input.input },
        used: false,
        dispatched: false,
        isCurrent: input.isCurrent,
      }, run);
    },
  };
}
