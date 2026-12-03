import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import type { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import type { MekaVcsRequest, MekaVcsResult, MekaVcsSnapshot } from '../../../../shared/meka-workspace-vcs';
import {
  isMekaVcsExecutionTerminal, MEKA_VCS_EXECUTION_LOG_LIMIT, readMekaVcsExecutionRequest,
  type MekaVcsBatchImpact, type MekaVcsExecutionAction, type MekaVcsExecutionIntent, type MekaVcsExecutionLog,
  type MekaVcsExecutionRow, type MekaVcsExecutionTarget, type MekaVcsExecutionView,
} from '../../../../shared/meka-workspace-vcs-execution';
import {
  useMekaExecutionTask, type MekaExecutionTaskReport, type MekaExecutionTaskResult,
} from '../operations/useMekaExecutionTask';

export interface MekaVcsExecutionSource {
  readonly workspaceId: string;
  readonly call: (request: MekaVcsRequest) => Promise<MekaVcsResult>;
}

export type MekaVcsRestoreSelection = MekaVcsExecutionTarget & { readonly snapshot: MekaVcsSnapshot };

type MekaPullCatalogue = ReadonlyMap<string, { kind: 'git' | 'p4'; label: string; relPath: string; available: boolean }>;
type MekaPullReport = (report: MekaExecutionTaskReport) => void;

interface MekaPullAttempt {
  readonly action: MekaVcsExecutionAction;
  readonly target?: MekaVcsRestoreSelection;
  readonly opener: object;
  readonly scope: string;
  readonly source: MekaVcsExecutionSource;
  readonly catalogue: MekaPullCatalogue;
  readonly ownerCurrent: () => boolean;
  readonly blockWrite: () => void;
  readonly confirmation: AbortController;
  plan?: readonly MekaVcsExecutionRow[];
  view?: MekaVcsExecutionView;
  report?: MekaPullReport;
  completion?: Promise<MekaExecutionTaskResult>;
  resolve?: (result: MekaExecutionTaskResult) => void;
  log: string[];
  checks: number;
  reading: boolean;
  canCancel: boolean;
  cancelSent: boolean;
  deadline?: number;
}

const mekaPullAttempts = new Map<string, MekaPullAttempt>();
const mekaPullListeners = new Set<() => void>();
const MEKA_PULL_ATTEMPT_LIMIT = 64;
const MEKA_PULL_STATUS_MS = 5_000;
const MEKA_PULL_MAX_CHECKS = 180;
const MEKA_PULL_OBSERVE_MS = 15 * 60_000;
const mekaPullLogLabels = {
  'proof-verified': 'mekaWorkspaceVcs.execution.state.checking',
  'fetch-started': 'mekaWorkspaceVcs.execution.pullAll',
  'apply-started': 'mekaWorkspaceVcs.execution.state.running',
  'verifying-result': 'mekaWorkspaceVcs.execution.state.awaiting-receipt',
  'stop-request-observed': 'mekaWorkspaceVcs.execution.state.stopping',
} satisfies Record<MekaVcsExecutionLog['code'], string>;
const mekaPullProgressLabels = {
  verify: 'mekaWorkspaceVcs.execution.state.checking',
  fetch: 'mekaWorkspaceVcs.execution.pullAll',
  apply: 'mekaWorkspaceVcs.execution.state.running',
  'verify-result': 'mekaWorkspaceVcs.execution.state.awaiting-receipt',
  stopping: 'mekaWorkspaceVcs.execution.state.stopping',
} satisfies Record<NonNullable<MekaVcsExecutionRow['progress']>['phase'], string>;

function subscribeMekaPull(listener: () => void) {
  mekaPullListeners.add(listener);
  return () => { mekaPullListeners.delete(listener); };
}

function notifyMekaPull() {
  for (const listener of mekaPullListeners) listener();
}

function mekaPullSameCatalogue(plan: readonly MekaVcsExecutionRow[], catalogue: MekaPullCatalogue | undefined) {
  return !!catalogue && plan.length > 0 && plan.length <= MEKA_PULL_ATTEMPT_LIMIT && plan.length === catalogue.size &&
    new Set(plan.map(({ repositoryId }) => repositoryId)).size === plan.length &&
    plan.every(({ repositoryId, kind }) => catalogue.get(repositoryId)?.kind === kind);
}

function mekaExecutionPlanMatches(rows: readonly MekaVcsExecutionRow[], catalogue: MekaPullCatalogue | undefined,
  restore?: MekaVcsRestoreSelection, target?: MekaVcsExecutionTarget) {
  return restore ? target?.repositoryId === restore.repositoryId && target.relativePath === restore.relativePath &&
    rows.length === 1 && rows[0].repositoryId === restore.repositoryId && rows[0].kind === 'git' &&
    catalogue?.get(restore.repositoryId)?.kind === 'git' : !target && mekaPullSameCatalogue(rows, catalogue);
}

function mekaBatchPlanMatches(impact: MekaVcsBatchImpact | undefined, rows: readonly MekaVcsExecutionRow[],
  catalogue: MekaPullCatalogue | undefined) {
  if (!impact || !catalogue || impact.rows.length !== rows.length) return false;
  const state = impact.rows.some((row) => row.state === 'blocked') ? 'blocked'
    : impact.rows.some((row) => row.state === 'ready') ? 'confirmable' : 'unchanged';
  return impact.state === state && impact.rows.every((row, index) => row.repositoryId === rows[index]?.repositoryId &&
    row.kind === rows[index]?.kind && (state !== 'confirmable' || catalogue.get(row.repositoryId)?.available === true));
}

function mekaBatchSameInventory(original: MekaPullCatalogue, current: MekaPullCatalogue | undefined) {
  return !!current && original.size === current.size && [...original].every(([id, repository]) => {
    const latest = current.get(id);
    return latest?.kind === repository.kind && latest.relPath === repository.relPath && latest.available === repository.available;
  });
}

const mekaBatchEffects = {
  add: 'mekaWorkspaceVcs.change.add', modify: 'mekaWorkspaceVcs.change.modified', delete: 'mekaWorkspaceVcs.change.deleted',
  'discard-worktree': 'mekaWorkspaceVcs.execution.batch.discardWorktree',
  'sync-file': 'mekaWorkspaceVcs.execution.batch.syncFile',
  'discard-default-edit': 'mekaWorkspaceVcs.execution.batch.discardDefaultEdit',
} as const;

function MekaBatchConfirmation({ impact, catalogue }: { impact: MekaVcsBatchImpact; catalogue: MekaPullCatalogue }) {
  const { t } = useTranslation();
  return <ul className="min-w-0 space-y-3 text-13" data-meka-batch-impact>
    {impact.rows.map((row) => <li key={row.repositoryId} className="min-w-0 [overflow-wrap:anywhere]">
      <p className="font-medium text-[var(--text-primary)]">{catalogue.get(row.repositoryId)?.label}</p>
      {row.state === 'blocked' ? <p>{t('mekaWorkspaceVcs.execution.state.blocked')} · {
        t(row.reason === 'p4-opened-only' ? 'mekaLocalWorkspaceVcs.p4Coverage.opened-only' : 'mekaWorkspaceVcs.execution.unavailable')
      }</p> : <>
        {row.kind === 'git' ? <p className="text-12"><bdi>HEAD {row.version.head}</bdi> → <bdi>{row.version.targetOid}</bdi></p>
          : row.version.kind === 'p4-sync' ? <p className="text-12">{t('mekaWorkspaceVcs.execution.batch.upperChange',
            { change: row.version.upperChange })}</p> : null}
        {row.state === 'unchanged' && <p>{t('mekaWorkspaceVcs.execution.batch.unchanged')}</p>}
        <ul className="min-w-0 space-y-0.5">
          {row.files.map((file) => <li key={file.relativePath}>
            <bdi>{file.relativePath}</bdi> · {t(mekaBatchEffects[file.effect])}
            {'haveRevision' in file && <> · <bdi>#{file.haveRevision}</bdi> → <bdi>#{file.targetRevision}</bdi></>}
          </li>)}
        </ul>
      </>}
    </li>)}
  </ul>;
}

interface MekaVcsExecutionOptions {
  scope: string;
  writeScope: string;
  source?: MekaVcsExecutionSource;
  catalogue?: MekaPullCatalogue;
  actions: readonly MekaVcsExecutionAction[];
  canRestore: (selection: MekaVcsRestoreSelection) => boolean;
  ownerCurrent: () => boolean;
  current: () => boolean;
  authorized: boolean;
  visible: boolean;
  writeBlocked: boolean;
  canStart: () => boolean;
  blockWrite: () => void;
  confirm?: ReturnType<typeof useConfirmDialog>['confirm'];
  refreshSelected: (status: MekaVcsExecutionView) => void;
}

export function useMekaVcsExecution(options: MekaVcsExecutionOptions) {
  const { t } = useTranslation();
  const { scope, writeScope, source, catalogue, visible, authorized } = options;
  const latest = useRef(options);
  latest.current = options;
  const authority = useRef({ authorized, generation: 0 });
  if (authority.current.authorized !== authorized) {
    authority.current = { authorized, generation: authority.current.generation + 1 };
  }
  const pullButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const opener = useRef({});
  const pullTitle = t('mekaWorkspaceVcs.execution.pullAll');
  const resetTitle = t('mekaWorkspaceVcs.execution.resetAll');
  const restoreTitle = t('mekaWorkspaceVcs.revert');
  const attempt = useSyncExternalStore(subscribeMekaPull, () => mekaPullAttempts.get(writeScope));
  const active = attempt?.scope === scope ? attempt : undefined;
  const receipt = useSyncExternalStore(subscribeMekaPull, () => {
    const record = mekaPullAttempts.get(writeScope);
    return record?.scope === scope && record.view && !record.reading ? record.checks + 1 : 0;
  });
  const canCancel = useSyncExternalStore(subscribeMekaPull, () => {
    const record = mekaPullAttempts.get(writeScope);
    return !!record && record.scope === scope && record.canCancel && !record.cancelSent;
  });

  function mekaPullCurrent() {
    const now = latest.current;
    return now.scope === scope && now.visible && now.authorized && now.current();
  }

  function mekaPullLive(record: MekaPullAttempt) {
    return mekaPullAttempts.get(writeScope) === record;
  }

  function mekaPullRows(record: MekaPullAttempt, rows: readonly MekaVcsExecutionRow[]) {
    return rows.map(({ repositoryId, state, progress }) => ({
      id: repositoryId, stage: [record.catalogue.get(repositoryId)?.label, record.target?.relativePath].filter(Boolean).join(' · '),
      status: t('mekaWorkspaceVcs.execution.state.' + state),
      message: progress && Object.hasOwn(mekaPullProgressLabels, progress.phase)
        ? t(mekaPullProgressLabels[progress.phase]) + (progress.percent !== undefined ? ' · ' + progress.percent + '%' : '')
        : undefined,
    }));
  }

  function mekaPullFinish(record: MekaPullAttempt, result: MekaExecutionTaskResult) {
    if (!mekaPullLive(record)) return;
    window.clearTimeout(record.deadline);
    record.confirmation.abort();
    if (result.outcome === 'unknown' && record.ownerCurrent()) record.blockWrite();
    mekaPullAttempts.delete(writeScope);
    record.resolve?.(result);
    notifyMekaPull();
  }

  function mekaPullUnknown(record: MekaPullAttempt) {
    mekaPullFinish(record, { outcome: 'unknown', message: t('mekaWorkspaceVcs.mekaWritesPaused') });
  }

  function mekaPullView(record: MekaPullAttempt, view: MekaVcsExecutionView) {
    const previousAfter = record.view?.nextAfter ?? 0;
    const planned = record.plan;
    if (!planned || view.workspaceId !== record.source.workspaceId || view.action !== record.action ||
      !readMekaVcsExecutionRequest({ action: 'readVcsExecution', executionId: view.executionId }, record.source.workspaceId) ||
      (record.view && view.executionId !== record.view.executionId) ||
      view.rows.length !== planned.length || view.rows.some((row, index) =>
        row.repositoryId !== planned[index].repositoryId || row.kind !== planned[index].kind) ||
      view.logLines.length > MEKA_VCS_EXECUTION_LOG_LIMIT ||
      (view.logsTruncated && view.logLines.length !== MEKA_VCS_EXECUTION_LOG_LIMIT)) return false;
    let cursor = previousAfter;
    const messages = view.logsTruncated ? [t('mekaWorkspaceExecution.logsTruncated')] : [];
    for (const [index, line] of view.logLines.entries()) {
      const label = planned.some((row) => row.repositoryId === line.repositoryId && row.state === 'pending')
        ? record.catalogue.get(line.repositoryId)?.label : undefined;
      if (!label || !Object.hasOwn(mekaPullLogLabels, line.code) || !Number.isSafeInteger(line.sequence) ||
        (index === 0 && view.logsTruncated ? line.sequence <= cursor + 1 : line.sequence !== cursor + 1)) return false;
      cursor = line.sequence;
      messages.push(label + ' · ' + t(mekaPullLogLabels[line.code]));
    }
    if (view.nextAfter !== cursor) return false;
    record.view = view;
    record.log = [...record.log, ...messages].slice(-200);
    record.report?.({ rows: mekaPullRows(record, view.rows) });
    for (const log of messages) record.report?.({ log });
    return true;
  }

  async function mekaPullCancel() {
    const record = mekaPullAttempts.get(writeScope);
    const executionId = record?.view?.executionId;
    if (!record || record.scope !== scope || !executionId || !record.canCancel || record.cancelSent || !mekaPullCurrent()) return;
    record.cancelSent = true;
    notifyMekaPull();
    const response = await record.source.call({
      action: 'cancelVcsExecution', workspaceId: record.source.workspaceId, executionId,
    }).catch(() => null);
    if (!mekaPullLive(record) || !record.ownerCurrent()) return;
    if (response?.kind !== 'mekaVcsExecutionCancelRequested' || response.workspaceId !== record.source.workspaceId ||
      response.executionId !== executionId) throw new Error('Meka pull cancellation was not confirmed');
  }

  const taskOptions = {
    presentation: 'dialog' as const, visible: visible && authorized, autoCloseOnSuccess: true,
    cancel: canCancel ? { request: mekaPullCancel } : undefined,
  };
  const pullTask = useMekaExecutionTask({
    ...taskOptions, scopeKey: JSON.stringify(['pull-all', scope, authority.current.generation]), title: pullTitle,
    restoreFocusTarget: () => pullButton.current,
  });
  const restoreTask = useMekaExecutionTask({
    ...taskOptions, scopeKey: JSON.stringify(['restore-file', scope, authority.current.generation]), title: restoreTitle,
    restoreFocusTarget: () => restoreFocus.current,
  });
  const resetTask = useMekaExecutionTask({
    ...taskOptions, scopeKey: JSON.stringify(['reset-all', scope, authority.current.generation]), title: resetTitle,
    restoreFocusTarget: () => resetButton.current,
  });
  const taskBusy = pullTask.busy || resetTask.busy || restoreTask.busy;

  useLayoutEffect(() => {
    if (!authorized && active) {
      if (active.completion) mekaPullUnknown(active);
      else mekaPullFinish(active, { outcome: 'cancelled' });
    }
  }, [authorized, active]);

  useEffect(() => {
    return () => {
      const pending = mekaPullAttempts.get(writeScope);
      if (pending?.opener === opener.current && !pending.completion) mekaPullFinish(pending, { outcome: 'cancelled' });
    };
  }, [writeScope, visible]);

  useEffect(() => {
    const view = active?.view;
    if (!active || !view || !visible || !authorized || !receipt || !mekaPullCurrent()) return;
    const timer = window.setTimeout(() => {
      if (!mekaPullLive(active) || active.reading || !mekaPullCurrent()) return;
      if (!active.ownerCurrent() || active.checks >= MEKA_PULL_MAX_CHECKS) {
        mekaPullUnknown(active);
        return;
      }
      active.reading = true;
      active.checks += 1;
      notifyMekaPull();
      void active.source.call({
        action: 'readVcsExecution', workspaceId: active.source.workspaceId, executionId: view.executionId,
        ...(view.nextAfter ? { after: view.nextAfter } : {}),
      }).catch(() => null).then((response) => {
        if (!mekaPullLive(active)) return;
        active.reading = false;
        if (!active.ownerCurrent() || response?.kind !== 'mekaVcsExecutionStatus' || !mekaPullView(active, response)) {
          mekaPullUnknown(active);
        } else if (isMekaVcsExecutionTerminal(response.state)) {
          if (mekaPullCurrent()) latest.current.refreshSelected(response);
          mekaPullFinish(active, {
            outcome: response.state === 'succeeded' || response.state === 'cancelled' ? response.state : 'failed',
            message: response.state === 'succeeded' || response.state === 'cancelled'
              ? undefined : t('mekaWorkspaceVcs.execution.state.' + response.state),
          });
        } else if (response.state === 'unknown') {
          mekaPullUnknown(active);
        } else {
          active.cancelSent ||= response.cancelRequested;
          active.canCancel = response.canCancel && response.state === 'running';
          notifyMekaPull();
        }
      });
    }, MEKA_PULL_STATUS_MS);
    return () => window.clearTimeout(timer);
  }, [active, receipt, visible, authorized, scope]);

  async function mekaVcsInvoke(action: MekaVcsExecutionAction, restore?: MekaVcsRestoreSelection) {
    const task = action === 'pull-all' ? pullTask : action === 'reset-all' ? resetTask : restoreTask;
    const title = action === 'pull-all' ? pullTitle : action === 'reset-all' ? resetTitle : restoreTitle;
    const existing = mekaPullAttempts.get(writeScope);
    if (existing) {
      if (existing.action !== action || existing.scope !== scope || !existing.completion || !mekaPullCurrent()) return;
      void task.trigger(({ report }) => {
        if (!mekaPullLive(existing) || !existing.completion) return Promise.resolve({ outcome: 'unknown' });
        existing.report = report;
        report({ rows: mekaPullRows(existing, existing.view?.rows ?? existing.plan ?? []) });
        for (const log of existing.log) report({ log });
        return existing.completion;
      });
      return;
    }
    const canDispatch = () => mekaPullCurrent() && latest.current.actions.includes(action) && latest.current.canStart() &&
      (action === 'restore-file' ? !!restore && latest.current.canRestore(restore) : !restore);
    if (!source || !catalogue || !options.confirm || !canDispatch() ||
      mekaPullAttempts.size >= MEKA_PULL_ATTEMPT_LIMIT) return;
    if (restore) {
      restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    const record: MekaPullAttempt = {
      action, target: restore, scope, source, catalogue, opener: opener.current,
      ownerCurrent: options.ownerCurrent, blockWrite: options.blockWrite,
      confirmation: new AbortController(), log: [], checks: 0, reading: false, canCancel: false, cancelSent: false,
    };
    mekaPullAttempts.set(writeScope, record);
    notifyMekaPull();
    const unavailable = { outcome: 'failed', message: t('mekaWorkspaceVcs.execution.unavailable') } as const;
    try {
      let intent: MekaVcsExecutionIntent;
      if (restore) {
        const proof = await source.call({
          action: 'prepareRevert', managed: true, workspaceId: source.workspaceId,
          repositoryId: restore.repositoryId, snapshot: restore.snapshot,
        });
        if (!mekaPullLive(record) || !canDispatch()) return;
        if (proof.kind !== 'prepared' || !readMekaVcsExecutionRequest({
          action: 'prepareVcsExecution', intent: { action: 'restore-file', repositoryId: restore.repositoryId,
            proofId: proof.proofId },
        }, source.workspaceId)) {
          await task.trigger(async () => unavailable);
          return;
        }
        intent = { action: 'restore-file', repositoryId: restore.repositoryId, proofId: proof.proofId };
      } else if (action !== 'restore-file') {
        intent = { action };
      } else return;
      const prepared = await source.call({
        action: 'prepareVcsExecution', workspaceId: source.workspaceId, intent,
      });
      if (!mekaPullLive(record) || !canDispatch()) return;
      if (prepared.kind !== 'mekaVcsExecutionPlan' || prepared.workspaceId !== source.workspaceId ||
        prepared.action !== action || !mekaExecutionPlanMatches(prepared.rows, catalogue, restore, prepared.target) ||
        (!restore && !mekaBatchPlanMatches(prepared.batchImpact, prepared.rows, catalogue))) {
        await task.trigger(async () => unavailable);
        return;
      }
      record.plan = prepared.rows;
      const { confirmationId, expiresAt } = prepared;
      const batch = !restore ? prepared.batchImpact : undefined;
      const batchContent = batch ? <MekaBatchConfirmation impact={batch} catalogue={catalogue} /> : undefined;
      if (batch && batch.state !== 'confirmable') {
        await options.confirm({ title, content: batchContent, showCancel: false,
          confirmText: t('mekaWorkspaceExecution.close'),
          description: t(batch.state === 'unchanged' ? 'mekaWorkspaceVcs.execution.batch.unchanged'
            : 'mekaWorkspaceVcs.execution.batch.blocked') }, record.confirmation.signal);
        return;
      }
      if (!confirmationId || !expiresAt || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
        !readMekaVcsExecutionRequest({ action: 'submitVcsExecution', confirmationId }, source.workspaceId) ||
        !prepared.rows.some((row) => row.state === 'pending')) {
        await task.trigger(async ({ report }) => {
          report({ rows: mekaPullRows(record, prepared.rows) });
          return unavailable;
        });
        return;
      }
      const confirmed = await options.confirm({
        title: restore ? t('mekaWorkspaceVcs.confirmRevert') : title,
        confirmText: title, describeContent: !!restore,
        ...(restore ? { confirmVariant: 'destructive', description: t('mekaWorkspaceVcs.revertWarning') } as const : {}),
        ...(action === 'reset-all' ? { confirmVariant: 'destructive',
          description: t('mekaWorkspaceVcs.execution.batch.resetWarning') } as const : {}),
        content: batchContent ?? <ul className="space-y-1 text-13">
          {mekaPullRows(record, prepared.rows).map(({ id, stage, status }) =>
            <li key={id} className="break-words">{stage} · {status}</li>)}
        </ul>,
      }, record.confirmation.signal);
      if (!confirmed || !mekaPullLive(record) || !canDispatch() || expiresAt <= Date.now() ||
        (batch && !mekaBatchSameInventory(catalogue, latest.current.catalogue)) ||
        !mekaExecutionPlanMatches(prepared.rows, latest.current.catalogue, restore, prepared.target)) return;
      await task.trigger(({ report }) => {
        if (!mekaPullLive(record) || !canDispatch() || expiresAt <= Date.now() ||
          (batch && !mekaBatchSameInventory(catalogue, latest.current.catalogue)) ||
          !mekaExecutionPlanMatches(prepared.rows, latest.current.catalogue, restore, prepared.target)) return Promise.resolve(unavailable);
        record.report = report;
        record.completion = new Promise<MekaExecutionTaskResult>((resolve) => { record.resolve = resolve; });
        report({ rows: mekaPullRows(record, prepared.rows), message: t('mekaWorkspaceVcs.execution.state.submitting') });
        void source.call({ action: 'submitVcsExecution', workspaceId: source.workspaceId, confirmationId })
          .catch(() => null).then((response) => {
            if (!mekaPullLive(record)) return;
            if (record.ownerCurrent() && response?.kind === 'mekaVcsExecutionAccepted' &&
              response.state === 'running' && mekaPullView(record, response)) {
              report({ message: undefined });
              record.deadline = window.setTimeout(() => mekaPullUnknown(record), MEKA_PULL_OBSERVE_MS);
              notifyMekaPull();
            } else if (response?.kind === 'rejected' || response?.kind === 'stale' || response?.kind === 'unavailable') {
              mekaPullFinish(record, unavailable);
            } else {
              mekaPullUnknown(record);
            }
          });
        return record.completion;
      });
    } catch {
      if (mekaPullLive(record) && mekaPullCurrent()) await task.trigger(async () => unavailable);
    } finally {
      if (mekaPullLive(record) && !record.completion) mekaPullFinish(record, { outcome: 'cancelled' });
    }
  }

  const available = !!source && !!catalogue && options.actions.length > 0;
  const pullAvailable = available && options.actions.includes('pull-all');
  const resetAvailable = available && options.actions.includes('reset-all');
  const restoring = active?.action === 'restore-file' && !!active.completion;
  return {
    available,
    busy: !!attempt || taskBusy,
    blocksWrite: !!attempt || taskBusy || options.writeBlocked,
    restore: (selection: MekaVcsRestoreSelection) => void mekaVcsInvoke('restore-file', selection),
    toolbar: (available || active) && authorized && <div className="ms-auto flex shrink-0 gap-1">
      {(pullAvailable || active?.action === 'pull-all') && <Button ref={pullButton} type="button" size="sm" compact variant="secondary"
        aria-busy={active?.action === 'pull-all' || pullTask.busy}
        disabled={active?.action !== 'pull-all' && (!!attempt || options.writeBlocked || !options.canStart())}
        onClick={() => void mekaVcsInvoke('pull-all')}>{pullTitle}</Button>}
      {restoring && <Button type="button" size="sm" compact variant="secondary" aria-busy
        onClick={() => void mekaVcsInvoke('restore-file')}>{restoreTitle}</Button>}
      <Button ref={resetButton} type="button" size="sm" compact variant="secondary"
        aria-busy={active?.action === 'reset-all' || resetTask.busy}
        disabled={active?.action !== 'reset-all' && (!resetAvailable || !!attempt || options.writeBlocked || !options.canStart())}
        title={!resetAvailable ? t('mekaWorkspaceVcs.execution.unavailable') : undefined}
        onClick={() => void mekaVcsInvoke('reset-all')}>{resetTitle}</Button>
    </div>,
    dialog: <>{pullTask.dialog}{resetTask.dialog}{restoreTask.dialog}</>,
  };
}
