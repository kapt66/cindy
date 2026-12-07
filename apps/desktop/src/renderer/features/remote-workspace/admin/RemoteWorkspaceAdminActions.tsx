import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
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
  return <MekaRemoteWorkspaceAdminActions key={mekaScopeKey} mekaOwner={owner} {...props} />;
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
  context, onChanged, visible = true, mekaOwner,
}: RemoteWorkspaceAdminActionsProps & { mekaOwner: DataOwnerGeneration }) {
  const { t } = useTranslation();
  const bridge = tryGetPsbWorkspaceAdminBridge();
  const [mekaAction, setMekaAction] = useState<'occupy' | 'web' | null>(null);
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
    context, visible, onChanged,
  });
  const releaseRunning = release.running;
  const showRelease = context.occupancy.byMe || releaseRunning;

  function mekaOccupancyAllowed(snapshot: PsbWorkspaceAdminContext) {
    if (psbAdminContextCanOperate(snapshot)) return true;
    toast.error(t(psbAdminContextActionBlockedKey(snapshot) ?? 'remoteWorkspace.admin.staleUnavailableAction'));
    return false;
  }

  async function runAction(kind: 'occupy' | 'web') {
    const presentation = mekaVisibility.current;
    if (!bridge || !presentation || mekaInFlight.current ||
        release.busy || !isDataOwnerGenerationCurrent(mekaOwner)) return;
    if (kind === 'occupy' && !mekaOccupancyAllowed(context)) return;
    const isCurrent = () => mekaVisibility.current === presentation &&
      document.visibilityState !== 'hidden' && isDataOwnerGenerationCurrent(mekaOwner);
    mekaInFlight.current = true;
    setMekaAction(kind);
    try {
      if (!isCurrent()) return;
      if (kind === 'occupy' && !mekaOccupancyAllowed(mekaCurrent.current.context)) return;
      const input = { workspaceId: context.workspaceId };
      if (kind === 'web') {
        await bridge.openWebWorkspace(input);
        return;
      }
      await bridge.occupyWorkspace(input);
      if (isCurrent()) await hydrateMekaAdminActionNotice(context.workspaceId, isCurrent);
      if (isCurrent()) await mekaCurrent.current.onChanged();
      if (isCurrent()) toast.success(t('remoteWorkspace.admin.actionOccupyDone'));
    } catch (error) {
      if (!isCurrent()) return;
      const ipc = extractIpcError(error);
      const descriptor = ipc && psbFailureDescriptorForIpcCode(ipc.code);
      if (kind === 'web' && (ipc?.code === 'PSB_NOT_FOUND' || ipc?.code === 'NOT_FOUND')) {
        toast.error(t('remoteWorkspace.admin.staleMissingTitle'));
        return;
      }
      if (kind === 'occupy' && descriptor?.noticeCode) {
        const notice = await hydrateMekaAdminActionNotice(context.workspaceId, isCurrent);
        if (notice?.code === descriptor.noticeCode) return;
      }
      const key = descriptor?.messageKey;
      if (isCurrent()) toast.error(key === 'remoteWorkspace.error.occupiedByOther' ? psbFailureText(t, error)
        : key ? t(key) : t('remoteWorkspace.error.unknown'));
    } finally {
      mekaInFlight.current = false;
      setMekaAction(null);
    }
  }

  async function startMekaRelease() {
    if (!mekaVisibility.current || mekaInFlight.current ||
        !isDataOwnerGenerationCurrent(mekaOwner)) return;
    await release.start();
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
          disabled={!release.available || mekaAction !== null}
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
          loading={mekaAction === 'occupy'}
          disabled={mekaAction === 'web' || release.busy}
          onClick={() => void runAction('occupy')}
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
          loading={mekaAction === 'web'}
          disabled={mekaAction === 'occupy' || release.busy}
          onClick={() => void runAction('web')}
        >
          <Globe size={14} aria-hidden />
        </Button>
      </Tip>
    </div>
  );
}
