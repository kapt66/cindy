import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Play, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { MekaWorkspaceServerStartView } from '../../../../shared/meka-workspace-server-start';
import { useMekaExecutionTask } from '../operations/useMekaExecutionTask';
import type { MekaLocalWorkspaceManagementTarget } from './mekaWorkspaceManagementTarget';

export interface MekaWorkspaceServerStartProps {
  readonly target: MekaLocalWorkspaceManagementTarget;
  readonly visible: boolean;
}

const lastServerInstanceByProject = new Map<string, string>();

export function MekaWorkspaceServerStart(props: MekaWorkspaceServerStartProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  const { sessionId, projectId, directory } = props.target;
  const scopeKey = JSON.stringify([sessionId, projectId, directory]);
  return <MekaWorkspaceServerStartControl key={JSON.stringify([scopeKey, owner.dataOwnerId, owner.generation])}
    {...props} scopeKey={scopeKey} owner={owner} />;
}

function MekaWorkspaceServerStartControl({ target, visible, scopeKey, owner }: MekaWorkspaceServerStartProps & {
  readonly scopeKey: string;
  readonly owner: ReturnType<typeof getDataOwnerGeneration>;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<MekaWorkspaceServerStartView | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const current = useRef<{ visible: boolean; view: MekaWorkspaceServerStartView | null } | null>(null);
  const { sessionId, projectId } = target;
  const preferenceKey = JSON.stringify([owner.dataOwnerId, projectId]);
  const call = window.electronAPI?.mekaWorkspaceServerStart;
  const actionLabel = t('mekaWorkspaceServerStart.action');
  const readTask = useMekaExecutionTask({
    scopeKey: call && projectId ? scopeKey : null, visible, presentation: 'silent', title: actionLabel,
  });
  const task = useMekaExecutionTask({
    scopeKey: call && projectId ? scopeKey : null,
    visible,
    title: actionLabel,
    presentation: 'dialog',
    autoCloseOnSuccess: true,
    cancel: { disabledReason: t('mekaWorkspaceExecution.cannotTerminate') },
    restoreFocusTarget: () => button.current,
  });

  useLayoutEffect(() => {
    current.current = { visible, view };
    return () => { current.current = null; };
  }, [view, visible]);

  const triggerRead = readTask.trigger;
  const reload = useCallback((targetInstanceId = lastServerInstanceByProject.get(preferenceKey)) => {
    if (!call || !projectId || task.busy) return;
    return triggerRead(async () => {
      const result = await call({ sessionId, projectId, action: 'read', ...(targetInstanceId && { targetInstanceId }) })
        .catch(() => ({ status: 'unavailable' } as const));
      if (current.current && isDataOwnerGenerationCurrent(owner)) {
        if ('selectedInstanceId' in result && result.selectedInstanceId) {
          lastServerInstanceByProject.set(preferenceKey, result.selectedInstanceId);
        }
        setView(result);
      }
      return { outcome: result.status === 'unavailable' ? 'failed' : 'succeeded' };
    });
  }, [call, owner, preferenceKey, projectId, sessionId, task.busy, triggerRead]);

  const mekaReload = useRef(reload);
  useLayoutEffect(() => { mekaReload.current = reload; }, [reload]);
  useEffect(() => {
    if (visible) void mekaReload.current();
  }, [call, projectId, sessionId, visible]);

  function start() {
    if (!visible || !call || !projectId || (!task.busy && (readTask.busy || view?.status !== 'ready' || !view.instanceId))) return;
    const instanceId = view?.instanceId;
    const targetInstanceId = view?.selectedInstanceId;
    void task.trigger(async ({ report }) => {
      const latest = current.current;
      if (!latest?.visible || !instanceId || latest.view?.status !== 'ready' ||
          latest.view.instanceId !== instanceId || !isDataOwnerGenerationCurrent(owner)) {
        const message = t('mekaWorkspaceServerStart.unavailable');
        return { outcome: 'failed', message };
      }
      const starting = t('mekaWorkspaceServerStart.busy');
      report({ message: starting, log: starting });
      const result = await call({ sessionId, projectId, action: 'start', expectedInstanceId: instanceId,
        ...(targetInstanceId && { targetInstanceId }) })
        .catch(() => ({ status: 'unconfirmed', instanceId } as const));
      const mismatched = result.instanceId !== instanceId && (result.instanceId !== undefined || result.status === 'running');
      const next: MekaWorkspaceServerStartView = mismatched || result.status === 'ready'
        ? { status: 'unconfirmed' } : result;
      if (current.current && isDataOwnerGenerationCurrent(owner)) {
        setView(latest.view.candidates && !next.candidates
          ? { ...next, candidates: latest.view.candidates, selectedInstanceId: targetInstanceId }
          : next);
      }
      const message = t('mekaWorkspaceServerStart.' + next.status);
      report({ log: message });
      return { outcome: next.status === 'running' ? 'succeeded'
        : next.status === 'unconfirmed' || next.status === 'busy' ? 'unknown' : 'failed', message };
    });
  }

  const status = !projectId ? 'unbound' : !call ? 'plugin-unsupported' :
    task.busy ? 'busy' : readTask.busy ? 'loading' : view?.status ?? 'loading';
  const statusLabel = t(`mekaWorkspaceServerStart.${status}`);
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {view?.candidates && view.candidates.length > 1 && (
        <select aria-label={t('mekaWorkspaceServerStart.selectInstance')}
          className="h-8 min-w-0 max-w-48 rounded-md border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 text-11 text-[var(--text-primary)]"
          title={view.candidates.find(candidate => candidate.id === view.selectedInstanceId)?.label}
          value={view.selectedInstanceId} disabled={!visible || task.busy || readTask.busy}
          onChange={event => void reload(event.currentTarget.value)}>
          {view.candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
        </select>
      )}
      <span title={statusLabel} className="inline-flex">
        <Button ref={button} size="sm" variant="secondary" loading={task.busy} allowWhileLoading
          disabled={!visible || (!task.busy && status !== 'ready')} onClick={start}>
          <Play size={14} aria-hidden />
          {actionLabel}
        </Button>
      </span>
      {status !== 'ready' && (
        <span role="status" className="max-w-44 truncate text-11 text-[var(--text-secondary)]" title={statusLabel}>
          {statusLabel}
        </span>
      )}
      {projectId && call && (
        <Button size="sm" compact variant="secondary" tone="quiet" loading={readTask.busy} disabled={!visible || task.busy}
          aria-label={t('remoteWorkspace.dialog.refresh')} onClick={() => void reload()}>
          <RefreshCw size={14} aria-hidden />
        </Button>
      )}
      {task.dialog}
    </div>
  );
}
