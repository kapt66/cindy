import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';

export const TASK_TIMEOUT_MS = {
  repos: 25_000, reviewers: 15_000, jiraSearch: 15_000, fileDiff: 15_000, aiAnalyze: 60_000, submit: 60_000,
} as const;
export const REMOTE_SCAN_BUDGET_MS = 40_000;
export const REMOTE_SCAN_DELAYS_MS = [1_500, 2_000, 3_000] as const;

export type TaskSlot = keyof typeof TASK_TIMEOUT_MS;
type TaskPhase = 'remote_vcs_poll';
export type TaskFailure = { status: 'error'; error: unknown; phase?: TaskPhase } | { status: 'timeout'; phase?: TaskPhase };
export type TaskState = { status: 'idle' | 'success' } | { status: 'loading'; phase?: TaskPhase } | TaskFailure;
type TaskStates = Record<TaskSlot, TaskState>;

const idle: TaskState = { status: 'idle' };
const initialStates: TaskStates = {
  repos: idle, reviewers: idle, jiraSearch: idle, fileDiff: idle, aiAnalyze: idle, submit: idle,
};

interface TaskContext {
  signal: AbortSignal;
  setPhase: (phase: TaskPhase) => void;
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

export function isTaskFailure(state: TaskState): state is TaskFailure {
  return state.status === 'error' || state.status === 'timeout';
}

export function createMekaReviewAsyncTasks(cancelRequest?: (requestId: string) => Promise<unknown>) {
  let states = initialStates;
  let generation = 0;
  type Execution = {
    generation: number;
    controller: AbortController;
    timer: ReturnType<typeof setTimeout>;
    requestId?: string;
    phase?: TaskPhase;
  };
  const listeners = new Set<() => void>();
  const running = new Map<TaskSlot, Execution>();
  const publish = (slot: TaskSlot, state: TaskState) => {
    states = { ...states, [slot]: state };
    for (const listener of listeners) listener();
  };
  const current = (slot: TaskSlot, execution: Execution) => running.get(slot)?.generation === execution.generation;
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
      // A failed cancel receipt cannot keep a timed-out IPC request loading.
      const requestId = execution.requestId;
      void Promise.resolve().then(() => cancelRequest(requestId)).catch(() => undefined);
    }
  };
  const cancel = (slot: TaskSlot) => {
    const execution = running.get(slot);
    if (execution) stop(slot, execution, idle);
    else if (states[slot] !== idle) publish(slot, idle);
  };

  return {
    getSnapshot: () => states,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    hasAnyLoading: () => running.size > 0,
    cancel,
    cancelAll: () => { for (const slot of Object.keys(initialStates) as TaskSlot[]) cancel(slot); },
    async run<T>(slot: TaskSlot, work: (context: TaskContext) => Promise<T>, onSuccess?: (result: T) => void): Promise<void> {
      cancel(slot);
      const controller = new AbortController();
      const timeout = () => stop(slot, execution, { status: 'timeout', phase: execution.phase });
      const execution: Execution = {
        generation: ++generation, controller,
        timer: setTimeout(timeout, slot === 'repos' ? REMOTE_SCAN_BUDGET_MS : TASK_TIMEOUT_MS[slot]),
      };
      const { signal } = controller;
      running.set(slot, execution);
      publish(slot, { status: 'loading' });
      const context: TaskContext = {
        signal,
        setPhase: (phase) => {
          if (current(slot, execution)) {
            execution.phase = phase;
            publish(slot, { status: 'loading', phase });
          }
        },
        delay: (ms) => abortable(signal, (resolve, reject) => {
          const abort = () => { clearTimeout(timer); reject(signal.reason); };
          const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
          signal.addEventListener('abort', abort, { once: true });
        }),
        request: async (send) => {
          signal.throwIfAborted();
          const requestId = crypto.randomUUID();
          execution.requestId = requestId;
          const timer = slot === 'repos' ? setTimeout(timeout, TASK_TIMEOUT_MS.repos) : undefined;
          try {
            return await abortable(signal, (resolve, reject) => { void send(requestId).then(resolve, reject); });
          } finally {
            clearTimeout(timer);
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
        finish(slot, execution, { status: 'error', error, phase: execution.phase });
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
