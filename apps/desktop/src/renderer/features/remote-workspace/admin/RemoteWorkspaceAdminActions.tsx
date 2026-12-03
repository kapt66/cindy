import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Globe, Lock, LockOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tip } from '@/components/ui/tooltip';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
  type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import { extractIpcError } from '../../../../shared/ipcError';
import {
  psbFailureDescriptorForIpcCode,
} from '../../../../shared/psb-remote-workspace';
import {
  psbAdminContextActionBlockedKey,
  psbAdminContextCanOperate,
  type PsbWorkspaceAdminContext,
} from '../../../../shared/psb-workspace-admin';
import { tryGetPsbRemoteBridge } from '../bridge';
import { useMekaExecutionTask } from '../operations/useMekaExecutionTask';
import { psbFailureText } from '../psbFailureText';
import { hydrateWorkspaceVcsNotice } from '../vcs/vcsNoticeStore';
import { tryGetPsbWorkspaceAdminBridge } from './psbWorkspaceAdminBridge';
import { useMekaWorkspaceRelease } from './useMekaWorkspaceRelease';

interface RemoteWorkspaceAdminActionsProps {
  readonly context: PsbWorkspaceAdminContext;
  readonly onChanged: () => void | Promise<void>;
  readonly visible?: boolean;
}

export function RemoteWorkspaceAdminActions(props: RemoteWorkspaceAdminActionsProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const mekaScopeKey = JSON.stringify([owner.dataOwnerId, owner.generation, props.context.workspaceId]);
  return <MekaRemoteWorkspaceAdminActions key={mekaScopeKey} mekaOwner={owner} mekaScopeKey={mekaScopeKey} {...props} />;
}

async function hydrateMekaAdminActionNotice(workspaceId: string, isCurrent: () => boolean) {
  const bridge = tryGetPsbRemoteBridge();
  if (!bridge || typeof bridge.workspaceVcsNotice !== 'function' || !isCurrent()) return null;
  return hydrateWorkspaceVcsNotice(workspaceId, {
    ...bridge,
    async workspaceVcsNotice(input) {
      const result = await bridge.workspaceVcsNotice(input);
      if (!isCurrent()) throw new Error('Meka action scope changed');
      return result;
    },
  });
}

function MekaRemoteWorkspaceAdminActions({
  context, onChanged, visible = true, mekaOwner, mekaScopeKey,
}: RemoteWorkspaceAdminActionsProps & { mekaOwner: DataOwnerGeneration; mekaScopeKey: string }) {
  const { t } = useTranslation();
  const bridge = tryGetPsbWorkspaceAdminBridge();
  const mekaOccupy = useMekaExecutionTask({
    scopeKey: `${mekaScopeKey}:occupy`, presentation: 'silent', visible,
    title: t('remoteWorkspace.admin.actionOccupy'),
  });
  const mekaWeb = useMekaExecutionTask({
    scopeKey: `${mekaScopeKey}:web`, presentation: 'silent', visible,
    title: t('remoteWorkspace.admin.actionOpenWeb'),
  });
  const mekaInFlight = useRef(false);
  const mekaVisibility = useRef<object | null>(null);
  const mekaCurrent = useRef({ context, onChanged });
  useLayoutEffect(() => { mekaCurrent.current = { context, onChanged }; }, [context, onChanged]);
  useLayoutEffect(() => {
    mekaVisibility.current = visible ? {} : null;
    return () => { mekaVisibility.current = null; };
  }, [visible]);
  const releaseButton = useRef<HTMLButtonElement>(null);
  const webButton = useRef<HTMLButtonElement>(null);
  const release = useMekaWorkspaceRelease({
    context, visible, onChanged, restoreFocusTarget: () => releaseButton.current ?? webButton.current,
  });
  const releaseRunning = release.running;
  const showRelease = context.occupancy.byMe || releaseRunning;

  function mekaOccupancyAllowed(snapshot: PsbWorkspaceAdminContext) {
    if (psbAdminContextCanOperate(snapshot)) return true;
    toast.error(t(psbAdminContextActionBlockedKey(snapshot) ?? 'remoteWorkspace.admin.staleUnavailableAction'));
    return false;
  }

  function runAction(kind: 'occupy' | 'web') {
    const presentation = mekaVisibility.current;
    if (!bridge || !presentation || mekaInFlight.current || mekaOccupy.busy || mekaWeb.busy ||
        release.busy || !isDataOwnerGenerationCurrent(mekaOwner)) return;
    if (kind === 'occupy' && !mekaOccupancyAllowed(context)) return;
    const isCurrent = () => mekaVisibility.current === presentation &&
      document.visibilityState !== 'hidden' && isDataOwnerGenerationCurrent(mekaOwner);
    const task = kind === 'occupy' ? mekaOccupy : mekaWeb;
    mekaInFlight.current = true;
    const pending = task.trigger(async () => {
      try {
        if (!isCurrent()) return { outcome: 'cancelled' };
        if (kind === 'occupy' && !mekaOccupancyAllowed(mekaCurrent.current.context)) {
          return { outcome: 'failed' };
        }
        const input = { workspaceId: context.workspaceId };
        if (kind === 'web') {
          await bridge.openWebWorkspace(input);
        } else {
          await bridge.occupyWorkspace(input);
          if (isCurrent()) await hydrateMekaAdminActionNotice(context.workspaceId, isCurrent);
          if (isCurrent()) await mekaCurrent.current.onChanged();
          if (isCurrent()) toast.success(t('remoteWorkspace.admin.actionOccupyDone'));
        }
        return { outcome: 'succeeded' };
      } catch (error) {
        const ipc = extractIpcError(error);
        const descriptor = ipc && psbFailureDescriptorForIpcCode(ipc.code);
        const outcome = !descriptor || ipc?.code === 'PSB_UNREACHABLE' ? 'unknown' : 'failed';
        if (kind === 'web' && (ipc?.code === 'PSB_NOT_FOUND' || ipc?.code === 'NOT_FOUND')) {
          if (isCurrent()) toast.error(t('remoteWorkspace.admin.staleMissingTitle'));
          return { outcome: 'failed' };
        }
        if (kind === 'occupy' && descriptor?.noticeCode && isCurrent()) {
          const notice = await hydrateMekaAdminActionNotice(context.workspaceId, isCurrent);
          if (notice?.code === descriptor.noticeCode) return { outcome };
        }
        const key = descriptor?.messageKey;
        if (isCurrent()) {
          toast.error(key === 'remoteWorkspace.error.occupiedByOther' ? psbFailureText(t, error)
            : key ? t(key) : t('remoteWorkspace.error.unknown'));
        }
        return { outcome };
      }
    });
    const releaseSlot = () => { mekaInFlight.current = false; };
    if (pending) void pending.then(releaseSlot, releaseSlot);
    else releaseSlot();
  }

  async function startMekaRelease() {
    if (!mekaVisibility.current || mekaInFlight.current || mekaOccupy.busy || mekaWeb.busy ||
        !isDataOwnerGenerationCurrent(mekaOwner)) return;
    mekaInFlight.current = true;
    try {
      await release.start();
    } finally {
      mekaInFlight.current = false;
    }
  }

  return (
    <div data-testid="remote-workspace-admin-actions" className="flex shrink-0 items-center gap-1">
      {showRelease ? (
        <Button
          ref={releaseButton}
          type="button"
          size="sm"
          compact
          variant="secondary"
          className="[@container(max-width:320px)]:px-1"
          loading={release.busy}
          allowWhileLoading
          disabled={mekaOccupy.busy || mekaWeb.busy}
          onClick={() => void startMekaRelease()}
        >
          <LockOpen size={13} className="[@container(max-width:320px)]:hidden" aria-hidden />
          {t(releaseRunning ? 'mekaWorkspaceRelease.progress' : 'remoteWorkspace.admin.actionRelease')}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          compact
          variant="secondary"
          tone="quiet"
          loading={mekaOccupy.busy}
          disabled={mekaWeb.busy || release.busy}
          onClick={() => runAction('occupy')}
        >
          <Lock size={13} aria-hidden />
          {t('remoteWorkspace.admin.actionOccupy')}
        </Button>
      )}
      <Tip text={t('remoteWorkspace.admin.actionOpenWeb')} side="bottom">
        <Button
          ref={webButton}
          type="button"
          size="sm"
          compact
          variant="secondary"
          tone="quiet"
          className="w-7 px-0"
          aria-label={t('remoteWorkspace.admin.actionOpenWeb')}
          loading={mekaWeb.busy}
          disabled={mekaOccupy.busy || release.busy}
          onClick={() => runAction('web')}
        >
          <Globe size={14} aria-hidden />
        </Button>
      </Tip>
      {release.dialog}
    </div>
  );
}
