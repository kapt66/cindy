import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import type { MekaVcsBranchEvent } from '../../../../shared/meka-workspace-vcs';
import { useMekaExecutionTask, type MekaExecutionTaskReport, type MekaExecutionTaskResult } from '../operations/useMekaExecutionTask';
import type { MekaBranchTransition, MekaVcsRevisionOperations } from './MekaVcsRevisionView';

type MekaBranchPort = Required<Pick<MekaVcsRevisionOperations, 'switchBranch' | 'receipt' | 'cancelBranch'>>;
type MekaBranchReport = (update: MekaExecutionTaskReport) => void;

interface MekaBranchRun {
  readonly repositoryId: string;
  readonly port: MekaBranchPort;
  readonly stage: string;
  report: MekaBranchReport;
  readonly completion: Promise<MekaExecutionTaskResult>;
  readonly resolve: (result: MekaExecutionTaskResult) => void;
  readonly ownerCurrent: () => boolean;
  readonly blockWrite: (id: string) => void;
  operationId?: string;
  events: readonly MekaVcsBranchEvent[];
  after: number;
  checks: number;
  checking: boolean;
  canCancel: boolean;
  cancelSent: boolean;
  cancelUnknown?: boolean;
  deadline?: number;
}

const mekaRuns = new Map<string, MekaBranchRun>();
const mekaListeners = new Set<() => void>();
const MEKA_BRANCH_CHECK_MS = 1500;
const MEKA_BRANCH_MAX_CHECKS = 20;
const MEKA_BRANCH_DEADLINE_MS = 240_000;
const MEKA_BRANCH_MAX_SCOPES = 128;

function subscribeMekaBranch(listener: () => void) {
  mekaListeners.add(listener);
  return () => { mekaListeners.delete(listener); };
}

function notifyMekaBranch() {
  for (const listener of mekaListeners) listener();
}

interface MekaBranchOptions {
  scope: string;
  repositoryId?: string;
  repositoryLabel?: string;
  restoreFocusTarget: () => HTMLElement | null;
  enabled: boolean;
  authorized: boolean;
  canStartWrite: boolean;
  isCurrent: () => boolean;
  ownerCurrent: () => boolean;
  blockWrite: (repositoryId: string) => void;
  afterWrite: (repositoryId: string) => void;
}

export function useMekaVcsBranchExecution(options: MekaBranchOptions) {
  const { t } = useTranslation();
  const { scope, enabled, authorized, repositoryId } = options;
  const latest = useRef(options);
  const reopenButton = useRef<HTMLButtonElement>(null);
  const authority = useRef({ authorized, generation: 0 });
  if (authority.current.authorized !== authorized) {
    authority.current = { authorized, generation: authority.current.generation + 1 };
  }
  latest.current = options;
  const run = useSyncExternalStore(subscribeMekaBranch, () => mekaRuns.get(scope));
  const current = run && run.repositoryId === repositoryId ? run : undefined;
  const cancelEnabled = useSyncExternalStore(subscribeMekaBranch, () => {
    const active = mekaRuns.get(scope);
    return !!active && active.repositoryId === repositoryId && active.canCancel && !active.cancelSent;
  });
  const taskKey = JSON.stringify(['git-branch', scope, repositoryId, authority.current.generation]);

  function canObserve() {
    const now = latest.current;
    return now.scope === scope && now.enabled && now.authorized && now.repositoryId === repositoryId && now.isCurrent();
  }

  function live(active: MekaBranchRun) {
    return mekaRuns.get(scope) === active;
  }

  function row(active: MekaBranchRun, status: string) {
    return { id: active.repositoryId, stage: active.stage, status: t('mekaWorkspaceVcs.execution.state.' + status) };
  }

  function settle(active: MekaBranchRun, outcome: MekaExecutionTaskResult['outcome'], message?: string) {
    if (!live(active)) return;
    window.clearTimeout(active.deadline);
    if (outcome === 'unknown' && active.ownerCurrent()) active.blockWrite(active.repositoryId);
    active.report({ rows: [row(active, outcome)] });
    mekaRuns.delete(scope);
    active.resolve({ outcome, message });
    notifyMekaBranch();
  }

  function failUnknown(active: MekaBranchRun) {
    settle(active, 'unknown', t('mekaWorkspaceVcs.revision.switchUnknown'));
  }

  function publishBranchLog(active: MekaBranchRun, event: MekaVcsBranchEvent) {
    active.report({ log: t('mekaWorkspaceVcs.revision.switchEvents.' + event.code) });
  }

  function reportBranchProgress(active: MekaBranchRun) {
    active.report({
      rows: [row(active, active.cancelSent && !active.cancelUnknown ? 'stopping'
        : active.checks ? 'running' : active.operationId ? 'dispatched' : 'submitting')],
      message: active.cancelUnknown ? t('mekaWorkspaceVcs.revision.switchCancelUnknown') : undefined,
    });
  }

  function cancelMekaBranch() {
    const active = mekaRuns.get(scope);
    if (!active?.operationId || active.repositoryId !== repositoryId ||
      !active.canCancel || active.cancelSent || !canObserve() || !active.ownerCurrent()) return;
    active.cancelSent = true;
    notifyMekaBranch();
    active.report({ rows: [row(active, 'stopping')] });
    return active.port.cancelBranch(active.repositoryId, active.operationId).catch(() => false).then((acknowledged) => {
      if (!live(active) || !active.ownerCurrent() || acknowledged) return;
      active.cancelUnknown = true;
      reportBranchProgress(active);
      throw new Error('Meka branch cancel acknowledgement unavailable');
    });
  }

  const task = useMekaExecutionTask({
    scopeKey: taskKey, presentation: 'dialog', title: t('mekaWorkspaceVcs.revision.switchBranch'),
    visible: enabled && authorized,
    autoCloseOnSuccess: false,
    cancel: cancelEnabled ? { request: cancelMekaBranch } : undefined,
    restoreFocusTarget: () => reopenButton.current ?? latest.current.restoreFocusTarget(),
  });

  function reopen() {
    if (!current || !canObserve()) return;
    void task.trigger(({ report }) => {
      if (!live(current) || !canObserve() || !current.ownerCurrent()) {
        return Promise.resolve({ outcome: 'unknown', message: t('mekaWorkspaceVcs.revision.switchUnknown') });
      }
      current.report = report;
      reportBranchProgress(current);
      for (const event of current.events) publishBranchLog(current, event);
      return current.completion;
    });
  }

  const canStart = !run && !task.busy && mekaRuns.size < MEKA_BRANCH_MAX_SCOPES;

  function startMekaBranch(port: MekaBranchPort, change: MekaBranchTransition, name: string) {
    const repositoryLabel = options.repositoryLabel;
    if (!repositoryId || !repositoryLabel || !canObserve() || !latest.current.canStartWrite || mekaRuns.has(scope) ||
      mekaRuns.size >= MEKA_BRANCH_MAX_SCOPES) return;
    return task.trigger(({ report }) => {
      if (!canObserve() || !latest.current.canStartWrite || mekaRuns.has(scope) || mekaRuns.size >= MEKA_BRANCH_MAX_SCOPES) {
        return Promise.resolve({ outcome: 'failed' });
      }
      let resolve!: MekaBranchRun['resolve'];
      const completion = new Promise<MekaExecutionTaskResult>((finish) => { resolve = finish; });
      const active: MekaBranchRun = {
        repositoryId, port, stage: repositoryLabel + ' · ' + name, report, completion, resolve,
        ownerCurrent: options.ownerCurrent, blockWrite: options.blockWrite,
        events: [], after: 0, checks: 0, checking: false, canCancel: false, cancelSent: false,
      };
      mekaRuns.set(scope, active);
      active.deadline = window.setTimeout(() => failUnknown(active), MEKA_BRANCH_DEADLINE_MS);
      notifyMekaBranch();
      reportBranchProgress(active);
      void port.switchBranch(repositoryId, change).catch(() => ({ kind: 'unknown' as const })).then((result) => {
        if (!live(active)) return;
        if (!active.ownerCurrent() || result.kind === 'unknown') {
          failUnknown(active);
        } else if (result.kind === 'accepted') {
          active.operationId = result.operationId;
          reportBranchProgress(active);
          notifyMekaBranch();
        } else {
          if (result.kind === 'stale' && canObserve()) latest.current.afterWrite(repositoryId);
          settle(active, 'failed', t('mekaWorkspaceVcs.revision.' + (result.kind === 'stale' ? 'switchStale' : 'switchFailed')));
        }
      });
      return completion;
    });
  }

  const receiptReady = useSyncExternalStore(subscribeMekaBranch, () => {
    const active = mekaRuns.get(scope);
    return active?.operationId && active.repositoryId === repositoryId && !active.checking ? active.checks + 1 : 0;
  });

  useLayoutEffect(() => {
    if (!authorized && run) failUnknown(run);
  }, [authorized, run]);

  useEffect(() => {
    const operationId = current?.operationId;
    if (!enabled || !authorized || !current || !operationId || !receiptReady || !canObserve()) return;
    const timer = window.setTimeout(() => {
      if (!live(current) || current.checking || !canObserve()) return;
      if (!current.ownerCurrent() || current.checks >= MEKA_BRANCH_MAX_CHECKS) {
        failUnknown(current);
        return;
      }
      current.checking = true;
      current.checks += 1;
      notifyMekaBranch();
      void current.port.receipt(current.repositoryId, operationId, current.after)
        .catch(() => ({ kind: 'unknown' as const })).then((reply) => {
          if (!live(current)) return;
          if (!current.ownerCurrent() || reply.kind === 'unknown') {
            failUnknown(current);
            return;
          }
          const events = [...current.events, ...reply.events];
          if (new Set(events.map(({ code }) => code)).size !== events.length) {
            failUnknown(current);
            return;
          }
          for (const event of reply.events) publishBranchLog(current, event);
          current.events = events;
          current.after = reply.after;
          current.canCancel = reply.canCancel;
          current.cancelSent ||= reply.cancelRequested;
          if (reply.cancelRequested) current.cancelUnknown = false;
          current.checking = false;
          if (reply.status === 'pending') {
            reportBranchProgress(current);
            notifyMekaBranch();
          } else if (reply.status === 'unknown') {
            failUnknown(current);
          } else {
            if (canObserve()) latest.current.afterWrite(current.repositoryId);
            settle(current, reply.status === 'succeeded' ? 'succeeded' : 'failed',
              reply.status === 'rejected' ? t('mekaWorkspaceVcs.revision.switchFailed') : undefined);
          }
        });
    }, MEKA_BRANCH_CHECK_MS);
    return () => window.clearTimeout(timer);
  }, [scope, repositoryId, enabled, authorized, current, receiptReady]);

  return {
    start: startMekaBranch,
    canStart,
    busy: !!run || task.busy,
    canReopen: !!current && authorized && enabled,
    reopenTask: reopen,
    reopen: current && authorized && enabled ? <Button ref={reopenButton} type="button" size="sm" compact className="shrink-0"
      variant="secondary" onClick={reopen}>
      {t('mekaWorkspaceVcs.revision.switchExecution')}
    </Button> : null,
    dialog: task.dialog,
  };
}
