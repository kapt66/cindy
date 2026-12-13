import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';

export const TASK_TIMEOUT_MS = {
  reposLocal: 25_000, reposRemote: 25_000, reviewers: 15_000, jiraSearch: 15_000, fileDiff: 15_000, aiAnalyze: 90_000, submit: 120_000,
  listAddableRepos: 25_000, addRepo: 25_000,
  approveListAddableRepos: 95_000, approveAddRepo: 95_000, approveSubmit: 135_000,
  unshelve: 75_000, approveUnshelve: 150_000,
} as const;
export const REPO_SCAN_TIMEOUT_MS = 15_000;
export const REPO_RECONCILE_TIMEOUT_MS = 90_000;
export const REPO_SCAN_DELAYS_MS = [1_500, 2_000, 3_000] as const;

type FixedSlot = keyof typeof TASK_TIMEOUT_MS;
type RepoSlot = `repoScan:${string}` | `repoReconcile:${string}`;
export type TaskSlot = FixedSlot | RepoSlot;
export type TaskFailure = { status: 'error'; error: unknown } | { status: 'timeout' };
export type TaskState = { status: 'idle' | 'success' } | { status: 'loading'; startedAt: number; previousFailure?: TaskFailure } | TaskFailure;
type TaskStates = Record<FixedSlot, TaskState> & Partial<Record<RepoSlot, TaskState>>;

const idle: TaskState = { status: 'idle' };
const initialStates: TaskStates = {
  reposLocal: idle, reposRemote: idle, reviewers: idle, jiraSearch: idle, fileDiff: idle, aiAnalyze: idle, submit: idle,
  listAddableRepos: idle, addRepo: idle, approveListAddableRepos: idle, approveAddRepo: idle, approveSubmit: idle,
  unshelve: idle, approveUnshelve: idle,
};

interface TaskContext {
  signal: AbortSignal;
  delay: (ms: number) => Promise<void>;
  request: <T>(send: (requestId: string) => Promise<T>) => Promise<T>;
}

function abortable<T>(signal: AbortSignal, execute: (resolve: (result: T) => void, reject: (error: unknown) => void) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    const cleanup = () => signal.removeEventListener('abort', abort);
    try {
      execute((value) => { cleanup(); resolve(value); }, (error) => { cleanup(); reject(error); });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export function isTaskFailure(state: TaskState | undefined): state is TaskFailure {
  return state?.status === 'error' || state?.status === 'timeout';
}

function timeoutFor(slot: TaskSlot): number {
  if (slot.startsWith('repoScan:')) return REPO_SCAN_TIMEOUT_MS;
  if (slot.startsWith('repoReconcile:')) return REPO_RECONCILE_TIMEOUT_MS;
  return TASK_TIMEOUT_MS[slot as FixedSlot];
}

export function createMekaReviewAsyncTasks(cancelRequest?: (requestId: string) => Promise<unknown>) {
  let states = initialStates;
  type Execution = {
    controller: AbortController;
    timer: ReturnType<typeof setTimeout>;
    requestId?: string;
  };
  const listeners = new Set<() => void>();
  const running = new Map<TaskSlot, Execution>();
  const publish = (slot: TaskSlot, state: TaskState) => {
    states = { ...states, [slot]: state };
    for (const listener of listeners) listener();
  };
  const current = (slot: TaskSlot, execution: Execution) => running.get(slot) === execution;
  const finish = (slot: TaskSlot, execution: Execution, state: TaskState) => {
    if (!current(slot, execution)) return false;
    running.delete(slot);
    clearTimeout(execution.timer);
    publish(slot, state);
    return true;
  };
  const stop = (slot: TaskSlot, execution: Execution, state: TaskState) => {
    if (!finish(slot, execution, state)) return;
    execution.controller.abort();
    if (execution.requestId && cancelRequest) {
      const requestId = execution.requestId;
      void Promise.resolve().then(() => cancelRequest(requestId)).catch(() => undefined);
    }
  };
  const cancel = (slot: TaskSlot) => {
    const execution = running.get(slot);
    if (execution) stop(slot, execution, idle);
    else if (states[slot] && states[slot] !== idle) publish(slot, idle);
  };

  return {
    getSnapshot: () => states,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    hasAnyLoading: () => running.size > 0,
    cancel,
    cancelAll: () => { for (const slot of Object.keys(states) as TaskSlot[]) cancel(slot); },
    async run<T>(slot: TaskSlot, work: (context: TaskContext) => Promise<T>, onSuccess?: (result: T) => void): Promise<void> {
      const previous = states[slot];
      cancel(slot);
      const controller = new AbortController();
      const timeout = () => stop(slot, execution, { status: 'timeout' });
      const execution: Execution = {
        controller, timer: setTimeout(timeout, timeoutFor(slot)),
      };
      const { signal } = controller;
      running.set(slot, execution);
      publish(slot, { status: 'loading', startedAt: Date.now(), ...(isTaskFailure(previous) && { previousFailure: previous }) });
      const context: TaskContext = {
        signal,
        delay: (ms) => abortable(signal, (resolve, reject) => {
          const abort = () => { clearTimeout(timer); reject(signal.reason); };
          const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
          signal.addEventListener('abort', abort, { once: true });
        }),
        request: async (send) => {
          signal.throwIfAborted();
          const requestId = crypto.randomUUID();
          execution.requestId = requestId;
          try {
            return await abortable(signal, (resolve, reject) => { void send(requestId).then(resolve, reject); });
          } finally {
            execution.requestId = undefined;
          }
        },
      };
      try {
        const value = await work(context);
        if (current(slot, execution)) {
          onSuccess?.(value);
          finish(slot, execution, { status: 'success' });
        }
      } catch (error) {
        finish(slot, execution, { status: 'error', error });
      }
    },
  };
}

export type MekaReviewAsyncTasks = ReturnType<typeof createMekaReviewAsyncTasks>;

export function useMekaReviewAsyncTasks(cancelRequest?: (requestId: string) => Promise<unknown>): MekaReviewAsyncTasks {
  const tasks = useMemo(() => createMekaReviewAsyncTasks(cancelRequest), [cancelRequest]);
  useLayoutEffect(() => () => tasks.cancelAll(), [tasks]);
  return tasks;
}

export function useMekaReviewTaskStates(tasks: MekaReviewAsyncTasks): TaskStates {
  return useSyncExternalStore(tasks.subscribe, tasks.getSnapshot);
}
