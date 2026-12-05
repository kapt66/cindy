import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
  type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import {
  MekaWorkspaceExecutionDialog,
  type MekaWorkspaceExecutionDialogProps,
  type MekaWorkspaceExecutionLogs,
  type MekaWorkspaceExecutionRow,
} from './MekaWorkspaceExecutionDialog';

export interface MekaExecutionTaskResult {
  readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  readonly message?: string;
}

export interface MekaExecutionTaskReport {
  readonly rows?: readonly MekaWorkspaceExecutionRow[];
  readonly progress?: MekaWorkspaceExecutionDialogProps['progress'];
  readonly message?: string;
  readonly log?: string;
}

export type MekaExecutionTaskRun = (input: {
  readonly report: (report: MekaExecutionTaskReport) => void;
}) => Promise<MekaExecutionTaskResult>;

export interface MekaExecutionTaskOptions {
  readonly scopeKey: string | null;
  readonly presentation: 'dialog' | 'silent';
  readonly title: string;
  readonly visible?: boolean;
  readonly autoCloseOnSuccess?: boolean;
  readonly details?: ReactNode;
  readonly cancel?: { readonly request: () => void | Promise<void> } | { readonly disabledReason: string };
  readonly restoreFocusTarget?: () => HTMLElement | null;
}

type MekaExecutionTaskSlot = {
  readonly id: number;
  readonly scopeKey: string;
  readonly owner: DataOwnerGeneration;
  readonly title: string;
  readonly mekaSilent: boolean;
  open: boolean;
  rows: readonly MekaWorkspaceExecutionRow[];
  progress?: MekaExecutionTaskReport['progress'];
  message?: string;
  logs: MekaWorkspaceExecutionLogs['lines'];
  logSequence: number;
  logsTruncated: boolean;
  cancelState: 'idle' | 'requested' | 'unconfirmed';
  result?: MekaExecutionTaskResult;
  start?: () => void;
  discard?: () => void;
};

const MEKA_EXECUTION_MAX_LOG_LINES = 200;
const MEKA_EXECUTION_MAX_LOG_LENGTH = 2048;

function mekaExecutionNeedsAttention(result?: MekaExecutionTaskResult) {
  return result?.outcome === 'failed' || result?.outcome === 'unknown';
}

function mekaExecutionDocumentVisible() {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function subscribeMekaExecutionVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}

export function mekaExecutionLogText(value: string): string {
  return Array.from(value.slice(0, MEKA_EXECUTION_MAX_LOG_LENGTH))
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code === 9 || code === 10 || (code > 31 && (code < 127 || code > 159));
    })
    .join('')
    .trim();
}

function mekaExecutionAppendLog(slot: MekaExecutionTaskSlot, value: string) {
  const text = mekaExecutionLogText(value);
  if (!text) return;
  const remaining = MEKA_EXECUTION_MAX_LOG_LINES - 1;
  slot.logsTruncated ||= value.length > MEKA_EXECUTION_MAX_LOG_LENGTH || slot.logs.length > remaining;
  slot.logs = [...slot.logs.slice(-remaining), { sequence: ++slot.logSequence, text }];
}

export function useMekaExecutionTask(options: MekaExecutionTaskOptions) {
  const { t } = useTranslation();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  const documentVisible = useSyncExternalStore(subscribeMekaExecutionVisibility, mekaExecutionDocumentVisible, () => true);
  const visible = options.visible !== false && documentVisible;
  const { scopeKey } = options;
  const [revision, refresh] = useReducer((previous: number) => previous + 1, 0);
  const slots = useRef(new Map<string, MekaExecutionTaskSlot>());
  const nextId = useRef(0);
  const mounted = useRef(false);
  const current = useRef({ options, visible, owner });

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const slot of slots.current.values()) slot.discard?.();
      slots.current.clear();
    };
  }, []);

  useLayoutEffect(() => {
    current.current = { options, visible, owner };
    let changed = false;
    for (const slot of slots.current.values()) {
      const sameOwner = slot.owner === owner;
      const sameScope = sameOwner && slot.scopeKey === scopeKey;
      if (!sameOwner || (!sameScope && (slot.result || slot.start))) {
        slot.discard?.();
        slots.current.delete(slot.scopeKey);
        changed = true;
      } else if (slot.open && (!sameScope || options.presentation === 'silent' ||
          (!visible && !mekaExecutionNeedsAttention(slot.result)))) {
        slot.open = false;
        changed = true;
      }
    }
    if (changed) refresh();
  });

  const isCurrent = useCallback((key: string, taskOwner: DataOwnerGeneration) =>
    mounted.current && current.current.options.scopeKey === key && isDataOwnerGenerationCurrent(taskOwner), []);

  const isVisible = useCallback((key: string, taskOwner: DataOwnerGeneration) =>
    isCurrent(key, taskOwner) && current.current.visible && mekaExecutionDocumentVisible(), [isCurrent]);

  const ownsSlot = useCallback((slot: MekaExecutionTaskSlot) =>
    mounted.current && slots.current.get(slot.scopeKey) === slot && isDataOwnerGenerationCurrent(slot.owner), []);

  const startQueued = useCallback((slot: MekaExecutionTaskSlot) => {
    if (!ownsSlot(slot) || !isCurrent(slot.scopeKey, slot.owner) || !slot.start) return;
    const start = slot.start;
    slot.start = undefined;
    slot.discard = undefined;
    start();
  }, [isCurrent, ownsSlot]);

  useEffect(() => {
    if (scopeKey === null) return;
    const slot = slots.current.get(scopeKey);
    if (slot?.owner !== owner || (options.presentation === 'dialog' && visible && slot.open)) return;
    startQueued(slot);
  }, [options.presentation, owner, revision, scopeKey, startQueued, visible]);

  const trigger = useCallback((
    run: MekaExecutionTaskRun,
    mekaSilent = false,
  ): Promise<MekaExecutionTaskResult | undefined> | undefined => {
    if (!scopeKey || !isVisible(scopeKey, owner)) return;
    const config = current.current.options;
    const active = slots.current.get(scopeKey);
    if (active?.owner === owner && !active.result) {
      if (config.presentation === 'dialog' && !active.mekaSilent && !active.open) {
        active.open = true;
        refresh();
      }
      return;
    }

    const slot: MekaExecutionTaskSlot = {
      id: ++nextId.current, scopeKey, owner, title: config.title, mekaSilent,
      open: config.presentation === 'dialog' && !mekaSilent,
      rows: [], logs: [], logSequence: 0, logsTruncated: false, cancelState: 'idle',
    };
    const report = (update: MekaExecutionTaskReport) => {
      if (!ownsSlot(slot) || slot.result) return;
      if (update.rows !== undefined) slot.rows = [...update.rows];
      if ('progress' in update) slot.progress = update.progress;
      if ('message' in update) slot.message = update.message;
      if (typeof update.log === 'string') mekaExecutionAppendLog(slot, update.log);
      if (isCurrent(scopeKey, owner)) refresh();
    };
    const pending = new Promise<MekaExecutionTaskResult | undefined>((resolve) => {
      slot.discard = () => resolve(undefined);
      const settle = (outcome: MekaExecutionTaskResult) => {
        if (!ownsSlot(slot)) {
          resolve(undefined);
          return;
        }
        const relevant = isCurrent(scopeKey, owner);
        const stillVisible = isVisible(scopeKey, owner);
        const dialogPresentation = current.current.options.presentation === 'dialog' && !slot.mekaSilent;
        const mustShowOutcome = mekaExecutionNeedsAttention(outcome);
        if (!relevant || !dialogPresentation || (outcome.outcome === 'succeeded' && config.autoCloseOnSuccess) ||
            (!mustShowOutcome && (!stillVisible || !slot.open))) {
          slots.current.delete(scopeKey);
        } else {
          slot.result = outcome;
          slot.message = outcome.message ?? (mustShowOutcome ? t('mekaWorkspaceReview.actionFailed') : undefined);
          slot.open = true;
        }
        if (relevant) refresh();
        resolve(stillVisible || (slot.mekaSilent && relevant) ? outcome : undefined);
      };
      slot.start = () => {
        if (!ownsSlot(slot) || !isCurrent(scopeKey, owner)) {
          resolve(undefined);
          return;
        }
        void (async () => {
          let result: MekaExecutionTaskResult;
          try {
            result = await run({ report });
          } catch {
            result = { outcome: 'unknown', message: t('mekaWorkspaceReview.actionFailed') };
          }
          settle(result);
        })();
      };
    });
    slots.current.set(scopeKey, slot);
    refresh();
    return pending;
  }, [isCurrent, isVisible, owner, ownsSlot, scopeKey, t]);

  const selected = scopeKey === null ? undefined : slots.current.get(scopeKey);
  const task = selected?.owner === owner ? selected : undefined;
  const busy = Boolean(task && !task.result);

  function close(task: MekaExecutionTaskSlot) {
    if (!ownsSlot(task) || !isCurrent(task.scopeKey, task.owner)) return;
    task.open = false;
    if (task.result) slots.current.delete(task.scopeKey);
    refresh();
  }

  function terminate(task: MekaExecutionTaskSlot) {
    if (!ownsSlot(task) || !isVisible(task.scopeKey, task.owner) || task.result || task.start ||
        task.cancelState !== 'idle') return;
    const cancel = current.current.options.cancel;
    if (!cancel || !('request' in cancel)) return;
    task.cancelState = 'requested';
    refresh();
    void (async () => {
      try {
        await cancel.request();
      } catch {
        if (!ownsSlot(task) || task.result) return;
        task.cancelState = 'unconfirmed';
        mekaExecutionAppendLog(task, t('mekaWorkspaceReview.actionFailed'));
        if (isCurrent(task.scopeKey, task.owner)) refresh();
      }
    })();
  }

  const dialog = options.presentation === 'dialog' && task && !task.mekaSilent ? (
    <MekaWorkspaceExecutionDialog
      key={task.id}
      title={task.title}
      open={visible && task.open}
      phase={task.result ? 'terminal' : task.cancelState === 'requested' ? 'cancelling' : 'running'}
      rows={task.rows}
      progress={task.progress}
      message={task.message}
      details={options.details}
      logs={{ lines: task.logs, truncated: task.logsTruncated }}
      cancel={task.cancelState === 'unconfirmed' ? { disabledReason: t('mekaWorkspaceExecution.cannotTerminate') }
        : options.cancel && 'request' in options.cancel ? { request: () => terminate(task) } : options.cancel}
      onClose={() => close(task)}
      restoreFocusTarget={options.restoreFocusTarget}
      shouldRestoreFocus={() => isVisible(task.scopeKey, task.owner)}
      onOpenReady={() => startQueued(task)}
    />
  ) : null;

  return { busy, dialog, trigger };
}
