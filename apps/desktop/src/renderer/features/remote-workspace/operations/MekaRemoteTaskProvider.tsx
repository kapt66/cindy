import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';

import { useOptionalConfirmDialog, type ConfirmOptions } from '@/components/ui/confirm-dialog-provider';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  buildMekaRemoteTaskSlotKey, createInitialMekaWorkspaceTaskState, getMekaRemoteCommandSpec,
  isMekaRemoteTaskActive, planMekaCommandButtonClick, reduceMekaWorkspaceTaskState, shouldAutoCloseMekaTaskDialog,
  type MekaRemoteCommandId, type MekaRemoteTaskDispatchInput, type MekaRemoteTaskRecord,
  type MekaWorkspaceTaskEvent, type MekaWorkspaceTaskState,
} from '../../../../shared/meka-remote-tasks';
import { tryGetPsbRemoteBridge, type PsbRemoteBridge } from '../bridge';
import { MekaRemoteTaskExecutionDialog } from './MekaWorkspaceExecutionDialog';

export interface MekaRemoteCommandOptions {
  readonly title?: string;
  readonly description?: string;
  readonly confirm?: ConfirmOptions;
  readonly autoCloseOnSuccess?: boolean;
  readonly silent?: boolean;
  readonly stillCurrent?: () => boolean;
  readonly onUnconfirmed?: () => void;
  readonly prepare?: () => Promise<boolean | { payload: unknown; confirm: ConfirmOptions; stillCurrent?: () => boolean }>;
  readonly mekaRetry?: (task: MekaRemoteTaskRecord) => { label: string; run: () => void } | undefined;
  readonly onSettled?: (task: MekaRemoteTaskRecord) => void | Promise<void>;
}

export type MekaRemoteWorkspaceCommand = Omit<MekaRemoteTaskDispatchInput, 'workspaceId' | 'clientId'>;

interface MekaTaskContextValue {
  readonly state: MekaWorkspaceTaskState;
  readonly pending: ReadonlySet<string>;
  readonly available: boolean;
  mekaSlot(input: MekaRemoteWorkspaceCommand): string;
  mekaRun(input: MekaRemoteWorkspaceCommand, options?: MekaRemoteCommandOptions): Promise<MekaRemoteTaskRecord | undefined>;
}

const MekaTaskContext = createContext<MekaTaskContextValue | null>(null);

export function useMekaRemoteTaskContext() {
  return useContext(MekaTaskContext);
}

interface MekaTaskProviderProps {
  readonly workspaceId?: string;
  readonly clientId?: string;
  readonly visible?: boolean;
  readonly bridge?: PsbRemoteBridge | null;
  readonly children: ReactNode;
}

export function MekaRemoteTaskProvider(props: MekaTaskProviderProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  return <MekaRemoteTaskScope key={JSON.stringify([props.workspaceId, props.clientId, owner.generation])}
    {...props} owner={owner} />;
}

function MekaRemoteTaskScope({
  workspaceId, clientId, visible = true, children, bridge = tryGetPsbRemoteBridge(), owner,
}: MekaTaskProviderProps & { owner: ReturnType<typeof getDataOwnerGeneration> }) {
  const { t } = useTranslation();
  const mekaTranslate = useRef(t);
  mekaTranslate.current = t;
  const confirm = useOptionalConfirmDialog()?.confirm;
  const [state, setState] = useState(createInitialMekaWorkspaceTaskState);
  const mekaState = useRef(state);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const mekaPending = useRef(new Set<string>());
  const [presentation, setPresentation] = useState<{ slot: string; options: MekaRemoteCommandOptions } | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const mekaCancelPending = useRef<string | null>(null);
  const mekaSettlers = useRef(new Map<string, (task: MekaRemoteTaskRecord | undefined) => void>());
  const mekaOverrides = useRef(new Map<string, MekaRemoteCommandOptions>());
  const mekaDetailReads = useRef(new Set<string>());
  const mekaLogReads = useRef(new Map<string, Promise<unknown>>());
  const mekaMount = useRef(false);
  const mekaPresentation = useRef(presentation);
  const mekaPendingInteracted = useRef(false);
  const available = !!(workspaceId && clientId && bridge?.mekaTaskDispatch && bridge.mekaTaskSubscribe &&
    bridge.mekaTaskUnsubscribe && bridge.onMekaTaskEvent);

  const mekaCurrent = useCallback(() => mekaMount.current && isDataOwnerGenerationCurrent(owner), [owner]);
  const mekaReduce = useCallback((event: MekaWorkspaceTaskEvent) => {
    if (!mekaCurrent()) return;
    const next = reduceMekaWorkspaceTaskState(mekaState.current, event);
    mekaState.current = next;
    setState(next);
    for (const [id, settle] of mekaSettlers.current) {
      const task = next.tasksById[id];
      if (task && !isMekaRemoteTaskActive(task.state)) {
        mekaSettlers.current.delete(id);
        settle(task);
      }
    }
  }, [mekaCurrent]);
  const mekaPresent = useCallback((value: typeof presentation) => {
    mekaPresentation.current = value;
    setPresentation(value);
  }, []);

  useEffect(() => {
    mekaMount.current = true;
    const settlements = mekaSettlers.current;
    return () => {
      mekaMount.current = false;
      for (const settle of settlements.values()) settle(undefined);
      settlements.clear();
    };
  }, []);

  useEffect(() => {
    if (!available || !workspaceId || !bridge?.onMekaTaskEvent || !bridge.mekaTaskSubscribe || !bridge.mekaTaskUnsubscribe) return;
    const subscriptionId = crypto.randomUUID();
    const unsubscribe = bridge.mekaTaskUnsubscribe;
    const input = { workspaceId, subscriptionId };
    let live = true;
    const unlisten = bridge.onMekaTaskEvent((event) => {
      if (!live || !mekaCurrent() || event.workspaceId !== workspaceId) return;
      switch (event.type) {
        case 'connectionState': mekaReduce({ type: 'connectionStateChanged', next: event.connectionState }); break;
        case 'task.snapshot': {
          const previous = mekaState.current;
          mekaReduce({ type: 'snapshot', tasks: event.tasks });
          const snapshotIds = new Set(event.tasks.map(({ taskId }) => taskId));
          for (const known of Object.values(previous.tasksById)) {
            if (!known || snapshotIds.has(known.taskId) || mekaDetailReads.current.has(known.taskId) ||
              previous.mekaUnavailableTaskIds.includes(known.taskId) ||
              (previous.openDialogTaskId !== known.taskId && !isMekaRemoteTaskActive(known.state))) continue;
            const { taskId } = known;
            mekaDetailReads.current.add(taskId);
            const mekaUnavailable = () => {
              const current = mekaState.current;
              if (current.tasksById[taskId] !== known || !isMekaRemoteTaskActive(known.state)) return;
              mekaReduce({ type: 'mekaTaskObservationUnavailable', taskId });
              const settle = mekaSettlers.current.get(taskId);
              mekaSettlers.current.delete(taskId);
              settle?.(undefined);
            };
            void (async () => {
              try {
                const detail = await bridge.mekaTaskDetail?.({ taskId });
                if (!live || !mekaCurrent()) return;
                if (!detail || detail.taskId !== taskId || detail.workspaceId !== workspaceId || detail.clientId !== clientId) {
                  mekaUnavailable();
                  return;
                }
                mekaReduce({ type: 'taskUpdated', task: detail });
              } catch (error) {
                if (!live || !mekaCurrent()) return;
                const code = extractIpcError(error)?.code;
                if (code === 'PSB_NOT_FOUND' || code === 'PERMISSION_DENIED') mekaUnavailable();
              } finally {
                mekaDetailReads.current.delete(taskId);
              }
            })();
          }
          break;
        }
        case 'task.updated': mekaReduce({ type: 'taskUpdated', task: event.task }); break;
        case 'task.settled': mekaReduce({ type: 'taskSettled', task: event.task }); break;
        case 'task.log': mekaReduce({ type: 'taskLogsAppended', taskId: event.taskId, entries: event.entries, truncated: event.truncated }); break;
        case 'task.error': toast.error(mekaTaskErrorText(mekaTranslate.current, event.code, 'subscriptionFailed')); break;
      }
    });
    const subscribed = bridge.mekaTaskSubscribe(input);
    void subscribed.catch(() => {
      if (live && mekaCurrent()) toast.error(mekaTranslate.current('mekaRemoteTask.subscriptionFailed'));
    });
    return () => {
      live = false;
      unlisten();
      // Serialize the unsubscribe after an in-flight subscribe for StrictMode and quick workspace switches.
      void subscribed.then(() => unsubscribe(input), () => undefined).catch(() => undefined);
    };
  }, [available, bridge, clientId, mekaCurrent, mekaReduce, workspaceId]);

  const mekaSlot = (input: MekaRemoteWorkspaceCommand) => buildMekaRemoteTaskSlotKey({
    ...input, workspaceId, clientId: clientId ?? '',
  });

  const mekaOpen = (taskId: string, options: MekaRemoteCommandOptions) => {
    mekaPresent(null);
    setDialogError(null);
    mekaOverrides.current.set(taskId, options);
    mekaReduce({ type: 'openDialog', taskId });
  };

  async function mekaRun(input: MekaRemoteWorkspaceCommand, options: MekaRemoteCommandOptions = {}) {
    if (!available || !workspaceId || !clientId || !bridge?.mekaTaskDispatch || !mekaCurrent()) return;
    const slot = mekaSlot(input);
    const spec = getMekaRemoteCommandSpec(input.commandId);
    const long = spec.executionClass === 'long' && spec.ui.showWindow;
    const title = options.title ?? mekaCommandTitle(input.commandId, t);
    const display = { ...options, title, description: options.description ?? mekaCommandDescription(input.commandId, t) };
    const plan = planMekaCommandButtonClick(mekaState.current, { commandId: input.commandId, slotKey: slot });
    if (plan.effect === 'open-dialog') {
      mekaOpen(plan.taskId, display);
      if (!options.onSettled || mekaPending.current.has(slot) || mekaSettlers.current.has(plan.taskId)) return;
      const settled = await new Promise<MekaRemoteTaskRecord | undefined>((resolve) => {
        mekaSettlers.current.set(plan.taskId, resolve);
      });
      if (!settled || !mekaCurrent()) return;
      await options.onSettled(settled);
      return settled;
    }
    if (plan.effect === 'noop') return;
    if (mekaPending.current.has(slot)) {
      if (long && mekaPendingInteracted.current) mekaPresent({ slot, options: display });
      return;
    }
    mekaPending.current.add(slot);
    setPending(new Set(mekaPending.current));
    let dispatching = false;
    try {
      const prepared = options.prepare ? await options.prepare() : true;
      if (!prepared || !mekaCurrent()) return;
      const dynamic = typeof prepared === 'object' ? prepared : undefined;
      const gated = spec.ui.confirmMode === 'confirm' || options.confirm !== undefined || dynamic !== undefined;
      if (gated && (!confirm || !await confirm(dynamic?.confirm ?? options.confirm ?? {
        title, description: display.description, confirmText: title, confirmVariant: 'destructive',
      }))) return;
      if (!mekaCurrent() || dynamic?.stillCurrent?.() === false || options.stillCurrent?.() === false) return;
      const checked = planMekaCommandButtonClick(mekaState.current, { commandId: input.commandId, slotKey: slot });
      if (checked.effect !== 'dispatch') {
        if (checked.effect === 'open-dialog') mekaOpen(checked.taskId, display);
        return;
      }
      if (long) {
        mekaPendingInteracted.current = false;
        mekaReduce({ type: 'closeDialog' });
        setDialogError(null);
        mekaPresent({ slot, options: display });
      }
      dispatching = true;
      const { task } = await bridge.mekaTaskDispatch({
        ...input, workspaceId, clientId, ...(dynamic ? { payload: dynamic.payload } : {}),
        ...(gated ? { confirm: true } : {}),
      });
      dispatching = false;
      if (!mekaCurrent()) return;
      const foreground = mekaPresentation.current?.slot === slot;
      if (long) {
        mekaOverrides.current.set(task.taskId, display);
        if (foreground) mekaPresent(null);
      }
      mekaReduce({ type: foreground ? 'taskDispatched' : 'taskUpdated', task });
      if (foreground && mekaPendingInteracted.current) mekaReduce({ type: 'markDialogUserInteracted' });
      const current = mekaState.current.tasksById[task.taskId] ?? task;
      const settled = isMekaRemoteTaskActive(current.state)
        ? await new Promise<MekaRemoteTaskRecord | undefined>((resolve) => {
            mekaSettlers.current.set(task.taskId, resolve);
          })
        : current;
      if (!mekaCurrent()) return;
      if (!settled) {
        options.onUnconfirmed?.();
        if (!long && !options.silent) toast.error(t('mekaRemoteTask.errors.MEKA_TASK_OBSERVATION_UNAVAILABLE'));
        return;
      }
      if (!long && !options.silent) {
        if (settled.state === 'succeeded') toast.success(t('mekaRemoteTask.completed', { title }));
        else toast.error(settled.errorZh || t('mekaRemoteTask.outcome', { title, state: t('mekaRemoteTask.state.' + settled.state) }));
      }
      await options.onSettled?.(settled);
      return settled;
    } catch (error) {
      if (!mekaCurrent()) return;
      const failure = extractIpcError(error);
      if (dispatching && (!failure || failure.code === 'PSB_UNREACHABLE' || failure.code === 'INTERNAL')) {
        options.onUnconfirmed?.();
      }
      const message = mekaTaskErrorText(t, failure?.message || failure?.code, 'dispatchFailed', failure?.code);
      if (mekaPresentation.current?.slot === slot) setDialogError(message);
      else if (!options.silent) toast.error(message);
      return;
    } finally {
      mekaPending.current.delete(slot);
      if (mekaCurrent()) setPending(new Set(mekaPending.current));
    }
  }

  const task = state.openDialogTaskId ? state.tasksById[state.openDialogTaskId] : undefined;
  const log = task ? state.logsByTaskId[task.taskId] : undefined;
  const display = task ? mekaOverrides.current.get(task.taskId) : presentation?.options;

  const mekaObservationUnavailable = !!task && state.mekaUnavailableTaskIds.includes(task.taskId);
  const mekaHistoryMissing = !!log?.entries.length && !log.truncated && log.entries[0].seq > 1;
  useEffect(() => {
    if (!visible || !task || !bridge?.mekaTaskLogs || mekaObservationUnavailable ||
      state.connectionState === 'reconnecting' || mekaLogReads.current.has(task.taskId)) return;
    const lastSeq = mekaHistoryMissing ? 0 : log?.lastSeq ?? 0;
    if (lastSeq >= task.lastLogSeq) return;
    const reads = mekaLogReads.current;
    const flight = bridge.mekaTaskLogs({ taskId: task.taskId, afterSeq: lastSeq }).then((reply) => {
      if (reply.taskId === task.taskId) mekaReduce({
        type: 'taskLogsAppended', taskId: task.taskId, entries: reply.entries, truncated: reply.truncated,
      });
    }).catch(() => undefined).finally(() => reads.delete(task.taskId));
    reads.set(task.taskId, flight);
  }, [bridge, log?.lastSeq, mekaHistoryMissing, mekaObservationUnavailable, mekaReduce, state.connectionState, task, visible]);

  const mekaClose = useCallback(() => {
    if (mekaPresentation.current) mekaPendingInteracted.current = true;
    mekaPresent(null);
    setDialogError(null);
    mekaReduce({ type: 'closeDialog' });
  }, [mekaPresent, mekaReduce]);

  useEffect(() => {
    if (!visible || !task) return;
    const override = display?.autoCloseOnSuccess;
    const candidate = override === undefined ? state : {
      ...state, tasksById: { ...state.tasksById, [task.taskId]: {
        ...task, ui: { ...task.ui, autoCloseOnSuccess: override },
      } as MekaRemoteTaskRecord },
    };
    if (!shouldAutoCloseMekaTaskDialog(candidate, task.taskId)) return;
    const timer = setTimeout(mekaClose, task.ui.autoCloseDelayMs);
    return () => clearTimeout(timer);
  }, [display?.autoCloseOnSuccess, mekaClose, state, task, visible]);

  async function mekaCancel() {
    if (!task?.cancellable || !isMekaRemoteTaskActive(task.state) || task.state === 'cancelling' ||
      mekaCancelPending.current === task.taskId || !bridge?.mekaTaskCancel) return;
    const id = task.taskId;
    mekaCancelPending.current = id;
    setCancelling(id);
    mekaReduce({ type: 'markDialogUserInteracted' });
    try {
      const receipt = await bridge.mekaTaskCancel({ taskId: id });
      mekaReduce({ type: 'taskUpdated', task: receipt });
    } catch (error) {
      const failure = extractIpcError(error);
      if (mekaCurrent()) setDialogError(mekaTaskErrorText(t, failure?.message, 'cancelUnconfirmed', failure?.code));
    } finally {
      if (mekaCancelPending.current === id) mekaCancelPending.current = null;
      if (mekaCurrent()) setCancelling((prev) => prev === id ? null : prev);
    }
  }

  return (
    <MekaTaskContext.Provider value={{ state, pending, available, mekaSlot, mekaRun }}>
      {children}
      {visible && (task || presentation) ? (
        <MekaRemoteTaskExecutionDialog
          key={task?.slotKey ?? presentation?.slot}
          title={display?.title ?? (task ? mekaCommandTitle(task.commandId, t) : '')}
          description={display?.description ?? (task ? mekaCommandDescription(task.commandId, t) : '')}
          task={task} log={log} error={mekaObservationUnavailable
            ? t('mekaRemoteTask.errors.MEKA_TASK_OBSERVATION_UNAVAILABLE') : dialogError}
          mekaObservationUnavailable={mekaObservationUnavailable}
          mekaRetry={task && !pending.has(task.slotKey) ? display?.mekaRetry?.(task) : undefined}
          reconnecting={state.connectionState === 'reconnecting'}
          cancelling={!!task && cancelling === task.taskId}
          onCancel={bridge?.mekaTaskCancel ? () => void mekaCancel() : undefined}
          onClose={mekaClose}
          onInteract={() => {
            if (!task) mekaPendingInteracted.current = true;
            mekaReduce({ type: 'markDialogUserInteracted' });
          }}
        />
      ) : null}
    </MekaTaskContext.Provider>
  );
}

function mekaCommandTitle(id: MekaRemoteCommandId, t: ReturnType<typeof useTranslation>['t']) {
  return t('mekaRemoteTask.commands.' + id.replaceAll('.', '_') + '.title', {
    defaultValue: getMekaRemoteCommandSpec(id).titleZh,
  });
}

function mekaCommandDescription(id: MekaRemoteCommandId, t: ReturnType<typeof useTranslation>['t']) {
  return t('mekaRemoteTask.commands.' + id.replaceAll('.', '_') + '.description', {
    defaultValue: getMekaRemoteCommandSpec(id).descriptionZh,
  });
}

function mekaTaskErrorText(
  t: ReturnType<typeof useTranslation>['t'], reason: string | undefined, fallback: string, code?: string,
) {
  const localized = reason && /^[A-Z][A-Z_]+$/.test(reason)
    ? t('mekaRemoteTask.errors.' + reason, { defaultValue: '' }) : '';
  return localized || (code && t('mekaRemoteTask.errors.' + code, { defaultValue: '' })) ||
    t('mekaRemoteTask.' + fallback);
}
