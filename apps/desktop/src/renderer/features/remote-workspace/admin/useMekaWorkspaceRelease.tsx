import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { useOptionalConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import type {
  MekaWorkspaceReleaseExpected,
  MekaWorkspaceReleaseFailure,
  MekaWorkspaceReleaseResource,
  MekaWorkspaceReleaseRun,
  ReadMekaWorkspaceReleaseResult,
} from '../../../../shared/meka-workspace-release';
import {
  psbAdminContextActionBlockedKey,
  psbAdminContextCanOperate,
  type PsbWorkspaceAdminContext,
} from '../../../../shared/psb-workspace-admin';
import { tryGetPsbRemoteBridge } from '../bridge';
import { psbWorkspaceInstanceName } from '../dialog/psbWorkspaceDisplay';
import { useMekaExecutionTask, type MekaExecutionTaskReport, type MekaExecutionTaskResult } from '../operations/useMekaExecutionTask';

type ReleaseSnapshot = Extract<ReadMekaWorkspaceReleaseResult, { kind: 'ready' }>;
type ReleaseRows = readonly MekaWorkspaceReleaseResource[];
type MekaReleaseRetry = { readonly id: string; readonly expected: MekaWorkspaceReleaseExpected };
type MekaReleaseRunning = {
  readonly phase: 'running'; readonly id: string; readonly expected: MekaWorkspaceReleaseExpected;
  readonly resources: ReleaseRows; readonly messageKey: string; readonly stage?: string;
};
type MekaReleaseTerminal = {
  readonly phase: 'terminal'; readonly resources: ReleaseRows; readonly messageKey: string;
  readonly outcome?: MekaExecutionTaskResult['outcome']; readonly retry?: MekaReleaseRetry;
};
type ReleaseView = MekaReleaseRunning | MekaReleaseTerminal;
type MekaExecutionReport = (update: MekaExecutionTaskReport) => void;

const MEKA_RELEASE_READ_DELAY_MS = 2_000;
const MEKA_RELEASE_READ_LIMIT = 30;
const MEKA_RELEASE_KEY = 'mekaWorkspaceRelease';

function mekaReleaseObservedLock(context: PsbWorkspaceAdminContext): { personId?: string; occupiedAt: number } | null {
  if (!context.occupancy.occupied || !context.occupancy.byMe) return null;
  const observed = context.occupancy.mekaTransferSnapshot;
  if (observed) return { personId: observed.expectedPersonId, occupiedAt: observed.expectedOccupiedAt };
  const observedAt = context.mekaOverview?.occupiedAt;
  return typeof observedAt === 'number' && Number.isSafeInteger(observedAt) && observedAt >= 0
    ? { occupiedAt: observedAt } : null;
}

function mekaReleaseSameLock(left: MekaWorkspaceReleaseExpected | null, right: MekaWorkspaceReleaseExpected) {
  return left?.personId === right.personId && left?.occupiedAt === right.occupiedAt;
}

function mekaReleaseMatchesObserved(
  observed: ReturnType<typeof mekaReleaseObservedLock>,
  actual: MekaWorkspaceReleaseExpected,
) {
  return actual.personId !== null && observed?.occupiedAt === actual.occupiedAt &&
    (observed.personId === undefined || observed.personId === actual.personId);
}

function mekaReleaseTerminal(message: string, outcome: MekaExecutionTaskResult['outcome']): MekaReleaseTerminal {
  return { phase: 'terminal', resources: [], messageKey: `${MEKA_RELEASE_KEY}.${message}`, outcome };
}

function mekaReleaseFailureView(reason: MekaWorkspaceReleaseFailure): MekaReleaseTerminal {
  switch (reason.code) {
    case 'RELEASE_BLOCKED':
      return { phase: 'terminal', resources: reason.resources, messageKey: `${MEKA_RELEASE_KEY}.blocked` };
    case 'WORKSPACE_RESIDUAL_UNRESOLVED':
      return { phase: 'terminal', resources: reason.items, messageKey: `${MEKA_RELEASE_KEY}.residualBlocked` };
    case 'RELEASE_CONFIRM_REQUIRED':
      return { phase: 'terminal', resources: reason.resources, messageKey: `${MEKA_RELEASE_KEY}.confirmAgain` };
    case 'CLIENT_OFFLINE':
      return { phase: 'terminal', resources: [], messageKey: 'remoteWorkspace.error.clientOffline' };
    case 'AUTH_REQUIRED':
      return { phase: 'terminal', resources: [], messageKey: 'remoteWorkspace.error.auth' };
    case 'FORBIDDEN':
    case 'NOT_FOUND':
      return { phase: 'terminal', resources: [], messageKey: 'remoteWorkspace.admin.staleMissingTitle' };
    case 'OCCUPANCY_CHANGED':
    case 'SCOPE_CHANGED':
    case 'STALE_CONFIRMATION':
    case 'RELEASE_CHANGED':
      return { phase: 'terminal', resources: [], messageKey: `${MEKA_RELEASE_KEY}.changed` };
    case 'RELEASE_IN_PROGRESS':
      return { phase: 'terminal', resources: [], messageKey: `${MEKA_RELEASE_KEY}.alreadyRunning` };
    case 'OUTCOME_UNKNOWN':
      return mekaReleaseTerminal('unknown', 'unknown');
    case 'UNAVAILABLE':
    case 'INVALID_RESPONSE':
      return { phase: 'terminal', resources: [], messageKey: `${MEKA_RELEASE_KEY}.unavailable` };
    default:
      return { phase: 'terminal', resources: [], messageKey: `${MEKA_RELEASE_KEY}.failed` };
  }
}

function mekaReleaseResources(...groups: ReleaseRows[]): ReleaseRows {
  const combined = new Map<MekaWorkspaceReleaseResource['kind'], MekaWorkspaceReleaseResource>();
  for (const group of groups) {
    for (const item of group) combined.set(item.kind, item);
  }
  return Array.from(combined.values());
}

function mekaReleaseRunView(
  run: MekaWorkspaceReleaseRun,
  snapshot: Pick<ReleaseSnapshot, 'residuals' | 'canRetry' | 'occupancy'>,
  expected: MekaWorkspaceReleaseExpected,
): ReleaseView {
  const resources = mekaReleaseResources(run.resources, snapshot.residuals);
  if (run.state === 'running') {
    return { phase: 'running', id: run.releaseId, expected, resources, messageKey: `${MEKA_RELEASE_KEY}.running`,
      stage: /^P[0-9]$/.test(run.phase) ? run.phaseZh : undefined };
  }
  const residual = run.state === 'succeeded-with-residuals' || snapshot.residuals.length > 0 ||
    run.residualCount > 0 || resources.some((item) => item.state !== 'cleared');
  const failed = run.state === 'failed' || run.state === 'interrupted';
  const vacant = snapshot.occupancy.personId === null && snapshot.occupancy.occupiedAt === null;
  const sameOwner = snapshot.occupancy.isMine && snapshot.occupancy.canRelease &&
    mekaReleaseSameLock(expected, snapshot.occupancy);
  const retry = snapshot.canRetry && (failed || residual) && (vacant || sameOwner)
    ? { id: run.releaseId, expected: { personId: snapshot.occupancy.personId, occupiedAt: snapshot.occupancy.occupiedAt } }
    : undefined;
  const message = failed ? (sameOwner ? 'failedHeld' : 'failed')
    : !vacant ? 'changed' : residual ? 'partial' : 'finished';
  return { phase: 'terminal', resources, messageKey: `${MEKA_RELEASE_KEY}.${message}`, retry,
    outcome: failed ? 'failed' : residual || !vacant ? 'unknown' : 'succeeded' };
}

function useMekaReleaseDocumentVisible() {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}

export function useMekaWorkspaceRelease({
  context, visible, onChanged, restoreFocusTarget,
}: {
  readonly context: PsbWorkspaceAdminContext;
  readonly visible: boolean;
  readonly onChanged: () => void | Promise<void>;
  readonly restoreFocusTarget: () => HTMLElement | null;
}) {
  const { t, i18n } = useTranslation();
  const bridge = tryGetPsbRemoteBridge();
  const confirm = useOptionalConfirmDialog()?.confirm;
  const readMethod = bridge?.readMekaWorkspaceRelease;
  const writeMethod = bridge?.releaseMekaWorkspaceWithTeardown;
  const documentVisible = useMekaReleaseDocumentVisible();
  const foreground = visible && documentVisible;
  const owner = getDataOwnerGeneration();
  const id = context.workspaceId;
  const title = psbWorkspaceInstanceName({ directoryName: context.directoryName, workspaceTitle: context.title });
  const lock = mekaReleaseObservedLock(context);
  const current = useRef({ context, foreground, onChanged });
  const mounted = useRef(false);
  const preparing = useRef(false);
  const [isPreparing, setPreparing] = useState(false);
  const [paused, setPaused] = useState(false);
  const [retry, setRetry] = useState<MekaReleaseRetry>();
  const wake = useRef<(() => void) | null>(null);
  const manualRead = useRef(0);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      wake.current?.();
    };
  }, []);

  useLayoutEffect(() => {
    const previous = current.current;
    current.current = { context, foreground, onChanged };
    const previousLock = mekaReleaseObservedLock(previous.context);
    if (previous.foreground !== foreground || previous.context.workspaceId !== id ||
        psbAdminContextCanOperate(previous.context) !== psbAdminContextCanOperate(context) ||
        previous.context.occupancy.occupied !== context.occupancy.occupied ||
        previousLock?.personId !== lock?.personId || previousLock?.occupiedAt !== lock?.occupiedAt) {
      wake.current?.();
    }
  }, [context, foreground, id, lock?.occupiedAt, lock?.personId, onChanged]);

  const details = retry || paused ? (
    <Button className="mt-3" type="button" variant="secondary" disabled={isPreparing}
      onClick={() => {
        if (retry) void start(retry);
        else {
          manualRead.current += 1;
          wake.current?.();
        }
      }}>
      {t(retry ? `${MEKA_RELEASE_KEY}.retry` : 'remoteWorkspace.dialog.refresh')}
    </Button>
  ) : undefined;
  const task = useMekaExecutionTask({
    scopeKey: id, visible, presentation: 'dialog', title: t(`${MEKA_RELEASE_KEY}.windowTitle`, { name: title }),
    autoCloseOnSuccess: true, cancel: { disabledReason: t('mekaWorkspaceExecution.cannotTerminate') },
    details, restoreFocusTarget,
  });

  function isCurrent() {
    return mounted.current && isDataOwnerGenerationCurrent(owner) && current.current.context.workspaceId === id;
  }

  function isForeground() {
    return isCurrent() && current.current.foreground && document.visibilityState !== 'hidden';
  }

  function stillOwnsExpected(expected: MekaWorkspaceReleaseExpected) {
    const latest = current.current.context;
    return psbAdminContextCanOperate(latest) && (expected.personId === null
      ? !latest.occupancy.occupied && !latest.occupancy.byMe
      : mekaReleaseMatchesObserved(mekaReleaseObservedLock(latest), expected));
  }

  function hasChangedOccupancy(expected: MekaWorkspaceReleaseExpected) {
    const latest = current.current.context;
    return !psbAdminContextCanOperate(latest) || (
      latest.occupancy.occupied && !mekaReleaseMatchesObserved(mekaReleaseObservedLock(latest), expected)
    );
  }

  async function refreshWorkspace() {
    if (isForeground()) await Promise.resolve().then(() => {
      if (isForeground()) return current.current.onChanged();
    }).catch(() => undefined);
  }

  function reportView(report: MekaExecutionReport, view: ReleaseView) {
    report({
      message: t(view.messageKey),
      rows: [
        ...(view.phase === 'running' && view.stage ? [{ id: 'stage', stage: view.stage }] : []),
        ...view.resources.map((item) => ({
          id: item.kind,
          stage: `${t(`${MEKA_RELEASE_KEY}.resource.${item.kind}`)}${item.count > 1 ? ` × ${new Intl.NumberFormat(i18n.language).format(item.count)}` : ''}`,
          status: t(`${MEKA_RELEASE_KEY}.resourceState.${item.state}`),
        })),
      ],
    });
  }

  function terminal(report: MekaExecutionReport, view: MekaReleaseTerminal): MekaExecutionTaskResult {
    reportView(report, view);
    if (isCurrent()) {
      setPaused(false);
      setRetry(view.retry);
    }
    return { outcome: view.outcome ?? 'failed', message: t(view.messageKey) };
  }

  function waitForRead(delay?: number) {
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        if (wake.current === finish) wake.current = null;
        resolve();
      };
      const timer = delay === undefined ? undefined : setTimeout(finish, delay);
      wake.current = finish;
    });
  }

  async function observeRelease(
    report: MekaExecutionReport, original: MekaReleaseRunning,
  ): Promise<MekaExecutionTaskResult> {
    if (!bridge || !readMethod) return terminal(report, mekaReleaseTerminal('unavailable', 'unknown'));
    reportView(report, original);
    let remaining = MEKA_RELEASE_READ_LIMIT;
    let pausedAt: number | undefined;
    while (isCurrent()) {
      if (!isForeground()) {
        await waitForRead();
        continue;
      }
      if (hasChangedOccupancy(original.expected)) {
        await refreshWorkspace();
        return terminal(report, mekaReleaseTerminal('changed', 'unknown'));
      }
      if (pausedAt !== undefined) {
        if (manualRead.current === pausedAt) {
          await waitForRead();
          continue;
        }
        pausedAt = undefined;
        remaining = MEKA_RELEASE_READ_LIMIT;
        setPaused(false);
      }

      const snapshot = await readMethod.call(bridge, { workspaceId: id, expectedReleaseId: original.id })
        .catch(() => null);
      if (!isCurrent()) break;
      if (!isForeground()) continue;
      if (hasChangedOccupancy(original.expected)) {
        await refreshWorkspace();
        return terminal(report, mekaReleaseTerminal('changed', 'unknown'));
      }
      if (snapshot?.kind === 'ready') {
        if (snapshot.workspaceId !== id || snapshot.release?.workspaceId !== id ||
            snapshot.release.releaseId !== original.id ||
            (snapshot.occupancy.personId !== null && !mekaReleaseSameLock(original.expected, snapshot.occupancy))) {
          await refreshWorkspace();
          return terminal(report, mekaReleaseTerminal('changed', 'unknown'));
        }
        const next = mekaReleaseRunView(snapshot.release, snapshot, original.expected);
        if (next.phase === 'terminal') {
          reportView(report, next);
          await refreshWorkspace();
          return terminal(report, next);
        }
        reportView(report, next);
        if (--remaining > 0) {
          await waitForRead(MEKA_RELEASE_READ_DELAY_MS);
          continue;
        }
      } else if (snapshot?.kind === 'rejected' && [
        'RELEASE_CHANGED', 'SCOPE_CHANGED', 'NOT_FOUND', 'FORBIDDEN', 'AUTH_REQUIRED', 'OCCUPANCY_CHANGED',
      ].includes(snapshot.reason.code)) {
        return terminal(report, { ...mekaReleaseFailureView(snapshot.reason), outcome: 'unknown' });
      }

      pausedAt = manualRead.current;
      report({ message: t(`${MEKA_RELEASE_KEY}.observationPaused`) });
      setPaused(true);
    }
    return { outcome: 'unknown' };
  }

  async function start(retryRequest?: MekaReleaseRetry) {
    if (!isForeground() || preparing.current) return;
    if (task.busy) {
      void task.trigger(async () => ({ outcome: 'cancelled' }));
      return;
    }
    if (!psbAdminContextCanOperate(context)) {
      toast.error(t(psbAdminContextActionBlockedKey(context) ?? 'remoteWorkspace.admin.staleUnavailableAction'));
      return;
    }
    if (!readMethod || !writeMethod || !bridge) {
      toast.error(t(`${MEKA_RELEASE_KEY}.desktopUnsupported`));
      return;
    }
    const showFailure = (view: MekaReleaseTerminal) => {
      if (retryRequest || view.resources.length > 0) {
        setRetry(undefined);
        void task.trigger(async ({ report }) => terminal(report, view));
      } else {
        toast.error(t(view.messageKey));
      }
    };
    if (retryRequest ? !stillOwnsExpected(retryRequest.expected) : !lock) {
      showFailure(mekaReleaseTerminal('changed', 'failed'));
      void refreshWorkspace();
      return;
    }
    preparing.current = true;
    setPreparing(true);
    try {
      const snapshot = await readMethod.call(bridge, { workspaceId: id }).catch(() => null);
      if (!isForeground()) return;
      if (snapshot?.kind === 'unsupported') return showFailure(mekaReleaseTerminal('serverUnsupported', 'failed'));
      if (!snapshot) return showFailure(mekaReleaseTerminal('unavailable', 'unknown'));
      if (snapshot.kind === 'rejected') {
        if (snapshot.reason.code === 'OCCUPANCY_CHANGED') void refreshWorkspace();
        return showFailure(mekaReleaseFailureView(snapshot.reason));
      }
      const expected = retryRequest?.expected ?? {
        personId: snapshot.occupancy.personId, occupiedAt: snapshot.occupancy.occupiedAt,
      };
      if (snapshot.workspaceId !== id || (snapshot.release && snapshot.release.workspaceId !== id) ||
          !stillOwnsExpected(expected) ||
          (retryRequest ? !mekaReleaseSameLock(snapshot.occupancy, retryRequest.expected)
            : !snapshot.occupancy.isMine || !mekaReleaseMatchesObserved(lock, snapshot.occupancy))) {
        void refreshWorkspace();
        return showFailure(mekaReleaseTerminal('changed', 'failed'));
      }
      if (retryRequest && (!snapshot.canRetry || snapshot.release?.releaseId !== retryRequest.id ||
          snapshot.release.state === 'running')) return showFailure(mekaReleaseTerminal('changed', 'failed'));
      if (snapshot.release?.state === 'running') {
        const existing = mekaReleaseRunView(snapshot.release, snapshot, expected);
        if (existing.phase === 'running') void task.trigger(({ report }) => observeRelease(report, existing));
        return;
      }
      const { confirmationId } = snapshot;
      if (!confirmationId || (expected.personId !== null && (!snapshot.occupancy.isMine || !snapshot.occupancy.canRelease))) {
        return showFailure(mekaReleaseTerminal('unavailable', 'unknown'));
      }
      const resources = mekaReleaseResources(
        snapshot.release?.resources.filter((item) => item.state !== 'cleared') ?? [], snapshot.residuals);
      if (!confirm) return showFailure(mekaReleaseTerminal('desktopUnsupported', 'failed'));
      const confirmed = await confirm({
        title: t(`${MEKA_RELEASE_KEY}.confirmTitle`, { name: title }),
        description: t(`${MEKA_RELEASE_KEY}.confirmDescription`),
        content: <ul className="list-disc space-y-1 pl-4 text-13 text-[var(--confirm-desc)]">
          {context.desktopSession && context.desktopSession !== 'none' &&
            !resources.some((item) => item.kind === 'desktop-session') ? <li>{t(`${MEKA_RELEASE_KEY}.loss.desktop-session`)}</li> : null}
          {resources.filter((item) => item.kind !== 'share').map((item) =>
            <li key={item.kind}>{t(`${MEKA_RELEASE_KEY}.loss.${item.kind}`)}</li>)}
          <li>{t(`${MEKA_RELEASE_KEY}.loss.share`)}</li>
          {!context.clientOnline ? <li>{t(`${MEKA_RELEASE_KEY}.offlineWarning`)}</li> : null}
        </ul>,
        describeContent: true,
        confirmText: t(`${MEKA_RELEASE_KEY}.confirmAction`),
        confirmVariant: 'destructive',
      });
      if (!isForeground() || !confirmed) return;
      if (!stillOwnsExpected(expected)) {
        void refreshWorkspace();
        return showFailure(mekaReleaseTerminal('changed', 'failed'));
      }

      setRetry(undefined);
      void task.trigger(async ({ report }) => {
        if (!isForeground()) return { outcome: 'cancelled' };
        if (!stillOwnsExpected(expected)) {
          void refreshWorkspace();
          return terminal(report, mekaReleaseTerminal('changed', 'failed'));
        }
        report({ message: t(`${MEKA_RELEASE_KEY}.running`) });
        const result = await writeMethod.call(bridge, { workspaceId: id, expected, confirmationId })
          .catch(() => ({ kind: 'unknown' } as const));
        if (!isCurrent()) return { outcome: 'unknown' };
        const acceptedId = result.kind === 'accepted' && result.workspaceId === id ? result.releaseId
          : result.kind === 'rejected' && result.reason.code === 'RELEASE_IN_PROGRESS' && stillOwnsExpected(expected)
            ? result.reason.releaseId : null;
        if (acceptedId) {
          return observeRelease(report, {
            phase: 'running', id: acceptedId, expected, messageKey: `${MEKA_RELEASE_KEY}.running`,
            resources: result.kind === 'accepted' ? result.resources : [],
          });
        }
        if (result.kind === 'unsupported') return terminal(report, mekaReleaseTerminal('serverUnsupported', 'failed'));
        if (result.kind === 'rejected') {
          const { reason } = result;
          const failure = mekaReleaseFailureView(reason);
          if (reason.code === 'OCCUPANCY_CHANGED') void refreshWorkspace();
          if (reason.code === 'RELEASE_BLOCKED' && isForeground()) {
            const latest = await readMethod.call(bridge, { workspaceId: id, expectedReleaseId: reason.releaseId })
              .catch(() => null);
            if (isForeground() && latest?.kind === 'ready' && latest.workspaceId === id &&
                latest.release?.workspaceId === id &&
                latest.release?.releaseId === reason.releaseId) {
              const observed = mekaReleaseRunView(latest.release, latest, expected);
              if (observed.phase === 'terminal' && observed.retry) {
                return terminal(report, {
                  ...failure, retry: observed.retry, resources: mekaReleaseResources(reason.resources, observed.resources),
                });
              }
            }
          }
          return terminal(report, failure);
        }
        if (result.kind === 'settled' && result.workspaceId === id && result.occupancy.personId === null &&
            result.occupancy.occupiedAt === null) {
          if (result.release && (result.release.workspaceId !== id || result.release.state === 'running')) {
            return terminal(report, mekaReleaseTerminal('unknown', 'unknown'));
          }
          const rows = mekaReleaseResources(result.release?.resources ?? [], result.residuals);
          const failed = result.release?.state === 'failed' || result.release?.state === 'interrupted';
          const partial = result.release?.state === 'succeeded-with-residuals' ||
            (result.release?.residualCount ?? 0) > 0 || rows.some((row) => row.state !== 'cleared');
          await refreshWorkspace();
          return terminal(report, { phase: 'terminal', resources: rows,
            outcome: failed ? 'failed' : partial ? 'unknown' : 'succeeded',
            messageKey: failed ? `${MEKA_RELEASE_KEY}.failed` : partial ? `${MEKA_RELEASE_KEY}.partial` : result.release
              ? `${MEKA_RELEASE_KEY}.finished` : 'remoteWorkspace.admin.actionReleaseDone' });
        }
        return terminal(report, mekaReleaseTerminal('unknown', 'unknown'));
      });
    } finally {
      preparing.current = false;
      if (isCurrent()) setPreparing(false);
    }
  }

  return { busy: isPreparing || task.busy, running: task.busy, dialog: task.dialog, start };
}
