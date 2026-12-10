import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Cast, Eye, Link2, Minimize2, MousePointerClick, Play, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tip } from '@/components/ui/tooltip';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  getDataOwnerGeneration,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { useMekaRemoteCommand } from '../operations/useMekaRemoteCommand';
import { useOptionalConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { psbFailureText } from '../psbFailureText';
import { confirmAndOccupyPsbWorkspaceDetailed } from '../occupyRequired';
import { RemoteWorkspaceAdminServerView } from './RemoteWorkspaceAdminServer';
import { useWorkspaceServer } from './useWorkspaceServer';

import {
  psbAdminContextActionBlockedKey,
  psbAdminContextIsStale,
  type PsbWorkspaceAdminContext,
  type PsbWorkspaceAdminStreamStatus,
} from '../../../../shared/psb-workspace-admin';
import {
  createPsbStreamPlayer,
  type PsbStreamPlayer,
  type PsbStreamPlayerStats,
} from '../stream/psbStreamPlayer';
import {
  adminStreamPhaseConnected,
  adminStreamStartDisabled,
  adminStreamStopDisabled,
  useAdminStreamSession,
} from './useAdminStreamSession';
import { useFullscreen } from './useFullscreen';
import { useStreamHud } from './useStreamHud';
import { tryGetPsbWorkspaceAdminBridge } from './psbWorkspaceAdminBridge';
import { usePsbStreamCursor } from './usePsbStreamCursor';
import { usePsbStreamInteraction } from './usePsbStreamInteraction';

const EMPTY_VALUE = '—';

function mekaObserveStreamCanvas(
  canvas: HTMLCanvasElement,
  onPaint: () => void,
): HTMLCanvasElement {
  return new Proxy(canvas, {
    get(target, key) {
      if (key !== 'getContext') return Reflect.get(target, key, target);
      return (kind: '2d') => {
        const context = target.getContext(kind);
        if (!context) return null;
        return new Proxy(context, {
          get(contextTarget, contextKey) {
            const value = Reflect.get(contextTarget, contextKey, contextTarget);
            if (typeof value !== 'function') return value;
            if (contextKey !== 'drawImage') return value.bind(contextTarget);
            return (...args: unknown[]) => {
              Reflect.apply(value, contextTarget, args);
              onPaint();
            };
          },
        });
      };
    },
    set(target, key, value) {
      return Reflect.set(target, key, value, target);
    },
  });
}

function streamReasonHintKey(
  context: PsbWorkspaceAdminContext,
  status: PsbWorkspaceAdminStreamStatus | null,
): string | null {
  const reasonCode = status?.reasonCode ?? context.reasonCode;
  const desktopSession = status?.desktopSession ?? context.desktopSession;
  if (reasonCode === 'CLIENT_NO_STREAMING' || status?.capability === false) {
    return 'remoteWorkspace.session.streamUnsupported';
  }
  if (reasonCode === 'NO_DESKTOP_SESSION' || desktopSession === 'none') {
    return 'remoteWorkspace.admin.streamReasonNoDesktop';
  }
  if (reasonCode === 'CAPTURE_NOT_READY' || desktopSession === 'starting') {
    return 'remoteWorkspace.admin.streamReasonCaptureNotReady';
  }
  return null;
}

function desktopSessionLabel(
  t: ReturnType<typeof useTranslation>['t'],
  state: PsbWorkspaceAdminContext['desktopSession'],
): string {
  if (state === 'none') return t('remoteWorkspace.admin.desktopSessionNone');
  if (state === 'starting') return t('remoteWorkspace.admin.desktopSessionStarting');
  if (state === 'running') return t('remoteWorkspace.admin.desktopSessionRunning');
  return EMPTY_VALUE;
}

interface MekaAdminStreamConnectionProps {
  readonly context: PsbWorkspaceAdminContext;
  readonly active?: boolean;
  readonly shellVisible?: boolean;
}

export function RemoteWorkspaceAdminConnection(props: MekaAdminStreamConnectionProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  return (
    <MekaAdminStreamConnection
      key={JSON.stringify([owner.dataOwnerId, owner.generation, props.context.workspaceId])}
      {...props}
    />
  );
}

function MekaAdminStreamConnection({
  context,
  active,
  shellVisible,
}: MekaAdminStreamConnectionProps) {
  const { t } = useTranslation();
  const bridge = tryGetPsbWorkspaceAdminBridge();
  const workspaceId = context.workspaceId;
  const panelVisible = active !== false && shellVisible !== false;
  const server = useWorkspaceServer({
    context,
    visible: panelVisible && !psbAdminContextIsStale(context),
  });
  const stale = psbAdminContextIsStale(context);
  const blockedActionKey = stale ? psbAdminContextActionBlockedKey(context) : null;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<PsbStreamPlayer | null>(null);
  const mekaStreamButtonRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const [playerUnavailable, setPlayerUnavailable] = useState(false);
  const mekaVisible = active !== false && shellVisible !== false;
  const mekaConfirm = useOptionalConfirmDialog();
  const mekaOccupancySignal = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    mekaOccupancySignal.current = controller;
    return () => controller.abort();
  }, [workspaceId, mekaVisible]);
  const mekaLatest = useRef({ context, mekaVisible });
  mekaLatest.current = { context, mekaVisible };
  async function mekaPrepareSession() {
    const signal = mekaOccupancySignal.current?.signal;
    const mekaCurrent = () => !signal?.aborted && mountedRef.current &&
      mekaLatest.current.mekaVisible && mekaLatest.current.context.workspaceId === workspaceId;
    const now = mekaLatest.current;
    if (!now.mekaVisible || now.context.workspaceId !== workspaceId || psbAdminContextIsStale(now.context)) return false;
    if (now.context.occupancy.byMe) return true;
    if (!bridge || !mekaConfirm || now.context.occupancy.occupied) return false;
    const result = await confirmAndOccupyPsbWorkspaceDetailed({
      t, bridge, workspaceId, workspaceName: context.title,
      confirm: async (copy) => await mekaConfirm.confirm(copy, signal) && mekaCurrent(),
    });
    if (!mekaCurrent()) return false;
    if (result.status === 'failed') toast.error(psbFailureText(t, result.error));
    return result.status === 'occupied';
  }
  const translateRef = useRef(t);
  translateRef.current = t;
  const translate = useCallback(() => translateRef.current, []);

  const hudRef = useRef<ReturnType<typeof useStreamHud> | null>(null);

  const session = useAdminStreamSession({
    bridge,
    workspaceId,
    blockedActionKey,
    contextViewerSessionId: context.viewerSessionId,
    visible: mekaVisible,
    onFrame: (payload) => {
      playerRef.current?.push(payload);
      hudRef.current?.recordFrame(payload.byteLength);
    },
    onClearPicture: () => {
      playerRef.current?.clear();
      hudRef.current?.reset();
    },
    translate,
  });
  const { phase, status, viewerSessionIdRef } = session;
  const mekaStartTask = useMekaRemoteCommand({ commandId: 'session.start' }, {
    title: t('remoteWorkspace.session.start'), autoCloseOnSuccess: true, prepare: mekaPrepareSession,
    onSettled: (task) => { if (task.state === 'succeeded') return session.start(); },
  });
  const mekaRepairTask = useMekaRemoteCommand({ commandId: 'session.repair' }, { prepare: mekaPrepareSession });
  const mekaUnityStart = useMekaRemoteCommand({ commandId: 'workspace.unity.playmode', targetKey: 'start',
    payload: { action: 'start' } }, { title: t('remoteWorkspace.admin.unityPlayModeStart'), onSettled: () => server.refresh() });
  const mekaUnityStop = useMekaRemoteCommand({ commandId: 'workspace.unity.playmode', targetKey: 'stop',
    payload: { action: 'stop' } }, { title: t('remoteWorkspace.admin.unityPlayModeStop'), onSettled: () => server.refresh() });
  const unityPlaymodeBusy = mekaUnityStart.loading ? 'start' : mekaUnityStop.loading ? 'stop' : null;
  const hud = useStreamHud({ playerRef, phase });
  hudRef.current = hud;
  const fullscreen = useFullscreen(stageRef);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const player = createPsbStreamPlayer(
      mekaObserveStreamCanvas(canvas, session.reportMekaFramePainted),
      {
        onFailure: (playerFailure) => {
          if (!mountedRef.current) return;
          const translateNow = translateRef.current;
          session.reportFailure(
            translateNow('remoteWorkspace.session.streamFailed', {
              message:
                playerFailure === 'unsupported'
                  ? translateNow('remoteWorkspace.session.streamUnsupported')
                  : translateNow('remoteWorkspace.error.unknown'),
            }),
          );
        },
      },
    );
    if (!player) {
      setPlayerUnavailable(true);
      return undefined;
    }
    setPlayerUnavailable(false);
    playerRef.current = player;
    return () => {
      playerRef.current = null;
      player.dispose();
    };
  }, [session.reportFailure, session.reportMekaFramePainted]);

  const interaction = usePsbStreamInteraction({
    workspaceId,
    stageRef,
    canvasRef,
    streaming: phase === 'streaming',
    remoteSize: { width: status?.width ?? null, height: status?.height ?? null },
    fullscreen: fullscreen.isFullscreen,
    onSendError: session.reportInputError,
  });

  usePsbStreamCursor({
    bridge,
    canvasRef,
    stageRef,
    viewerSessionIdRef,
    active: adminStreamPhaseConnected(phase),
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const entered = await fullscreen.toggle();
    if (!entered) return;
    try {
      stageRef.current?.focus({ preventScroll: true });
    } catch {
    }
    interaction.requestKeyboardLock();
  }, [fullscreen, interaction]);

  const playing = adminStreamPhaseConnected(phase);
  const unavailable = !bridge || playerUnavailable;
  const startDisabled = adminStreamStartDisabled({
    bridgeReady: Boolean(bridge),
    playerAvailable: !playerUnavailable,
    capable: status?.capability ?? true,
    phase,
  });
  const stopDisabled = adminStreamStopDisabled({ bridgeReady: Boolean(bridge), phase });

  const reasonHintKey = streamReasonHintKey(context, status);
  const psbHint = status?.lastErrorZh?.trim() || context.lastErrorZh?.trim() || null;
  const statusText =
    phase === 'streaming'
      ? t('remoteWorkspace.session.streamLive')
      : mekaStartTask.loading
        ? t('remoteWorkspace.admin.streamAccessStarting')
        : phase === 'connecting' || phase === 'waiting-frame' || phase === 'starting'
          ? t('remoteWorkspace.session.streamWaiting')
          : t('remoteWorkspace.session.streamIdle');
  const overlayText = unavailable ? t('remoteWorkspace.session.streamUnsupported') : statusText;
  const overlayHint = blockedActionKey ? t(blockedActionKey)
    : unavailable || playing || phase === 'starting' || mekaStartTask.loading ? null
    : reasonHintKey ? t(reasonHintKey) : psbHint || t('remoteWorkspace.admin.streamStartHint');
  const resolution =
    status?.width != null && status.height != null
      ? `${status.width} × ${status.height}`
      : EMPTY_VALUE;
  const encoder = status?.encoder?.trim() || EMPTY_VALUE;
  const fps = status?.fps != null ? `${status.fps} fps` : EMPTY_VALUE;
  const lastError = status?.lastErrorZh?.trim() || context.lastErrorZh?.trim() || EMPTY_VALUE;
  const reasonCode = status?.reasonCode ?? context.reasonCode ?? EMPTY_VALUE;
  const desktopSession = desktopSessionLabel(t, status?.desktopSession ?? context.desktopSession);
  const fullscreenLabel = fullscreen.isFullscreen
    ? t('remoteWorkspace.admin.exitFullscreen')
    : t('remoteWorkspace.admin.enterFullscreen');
  const inputState = interaction.capture
    ? 'captured'
    : interaction.interactive
      ? 'interactive'
      : 'readonly';
  const inputLabel =
    inputState === 'captured'
      ? t('remoteWorkspace.admin.inputCaptured')
      : inputState === 'interactive'
        ? t('remoteWorkspace.admin.inputInteractive')
        : t('remoteWorkspace.admin.inputReadOnly');
  const capturedHintKey =
    window.electronAPI?.platform === 'darwin'
      ? 'remoteWorkspace.admin.inputCapturedHintMac'
      : 'remoteWorkspace.admin.inputCapturedHintWindows';
  const inputHint =
    inputState === 'captured'
      ? t(capturedHintKey)
      : inputState === 'interactive'
        ? t('remoteWorkspace.admin.inputInteractiveHint')
        : t('remoteWorkspace.admin.inputReadOnlyHint');
  const inputHintId = `remote-workspace-admin-stream-input-hint-${workspaceId}`;

  const hudPlayerStats: PsbStreamPlayerStats | null = hud.snapshot?.playerStats ?? null;
  const hudCodec =
    [status?.encoder?.trim(), hudPlayerStats?.codec?.trim()].filter(Boolean).join(' / ') ||
    EMPTY_VALUE;
  const hudFps = hud.snapshot?.fps != null ? `${Math.round(hud.snapshot.fps)} fps` : EMPTY_VALUE;
  const hudBitrate =
    hud.snapshot?.mbps != null ? `${hud.snapshot.mbps.toFixed(2)} Mbps` : EMPTY_VALUE;
  const hudDecode =
    hudPlayerStats?.decodeLatencyAvgMs != null
      ? `${hudPlayerStats.decodeLatencyAvgMs.toFixed(1)} ms${
          hudPlayerStats.decodeLatencyP95Ms != null
            ? ` (p95 ${hudPlayerStats.decodeLatencyP95Ms.toFixed(1)} ms)`
            : ''
        }`
      : EMPTY_VALUE;
  const hudDropped = hudPlayerStats ? String(hudPlayerStats.droppedFrames) : EMPTY_VALUE;
  const hudQueue = hudPlayerStats ? String(hudPlayerStats.queueDepth) : EMPTY_VALUE;

  type UnityMode = 'local' | 'intranet' | 'custom';
  const unityStatus = server.status?.unity as
    (NonNullable<typeof server.status>['unity'] & { readonly mode?: UnityMode }) | null | undefined;
  const unityValue = unityStatus?.value ?? null;
  const unityMode = unityStatus?.mode ?? null;
  const unityLocalAddress = server.status?.config
    ? `127.0.0.1:${String(server.status.config.agentPort)}`
    : null;
  const unityModeLabel =
    unityMode === 'local'
      ? t('remoteWorkspace.admin.serverLocal')
      : unityMode === 'intranet'
        ? t('remoteWorkspace.admin.serverIntranet')
        : unityMode === 'custom'
          ? t('remoteWorkspace.admin.serverCustom')
          : t('remoteWorkspace.admin.factServerAddress');
  const unityReadFailed = server.readErrorZh !== null || server.readState === 'failed';
  const unityAddressText = unityReadFailed
    ? t('remoteWorkspace.server.readFailed')
    : unityStatus && unityValue !== null
      ? `${unityModeLabel}（${unityValue}）`
      : EMPTY_VALUE;
  const switchUnityServer = async (mode: 'local' | 'intranet') => {
    if (!unityLocalAddress || server.busy || stale) return;
    const result =
      mode === 'local'
        ? await server.runAction('set-unity-address', { address: unityLocalAddress })
        : await server.runAction('clear-unity-address');
    if (result?.outcome === 'succeeded') {
      toast.success(t('remoteWorkspace.admin.switchServerDone'));
      await server.refresh();
    } else if (result?.outcome) {
      toast.warning(t('remoteWorkspace.admin.switchServerFailed'));
      await server.refresh();
    }
  };

  const unityPlaymodeDisabledReason = stale
    ? t('remoteWorkspace.admin.unityPlayModeStale')
    : !context.occupancy.byMe
      ? t('remoteWorkspace.admin.unityPlayModeNotOccupied')
      : !mekaUnityStart.available || !server.status || server.status.supported === false
        ? t('remoteWorkspace.admin.unityPlayModeUnavailable')
        : unityPlaymodeBusy
          ? t('remoteWorkspace.admin.unityPlayModeBusy')
          : null;

  const runUnityPlaymode = (action: 'start' | 'stop') => {
    if (!unityPlaymodeDisabledReason) void (action === 'start' ? mekaUnityStart.run() : mekaUnityStop.run());
  };

  const clientControls = (
    <div
      data-testid="remote-workspace-admin-client-controls"
      className="flex min-w-0 flex-nowrap items-center gap-1"
    >
      <Tip
        text={unityPlaymodeDisabledReason ?? t('remoteWorkspace.admin.unityPlayModeHint')}
        side="bottom"
      >
        <span className="inline-flex">
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            className="px-1 text-10"
            loading={unityPlaymodeBusy === 'start'}
            disabled={unityPlaymodeDisabledReason !== null}
            data-testid="remote-workspace-admin-unity-start"
            onClick={() => void runUnityPlaymode('start')}
          >
            <Play size={10} aria-hidden />
            {t('remoteWorkspace.admin.startUnity')}
          </Button>
        </span>
      </Tip>
      <Tip
        text={unityPlaymodeDisabledReason ?? t('remoteWorkspace.admin.unityPlayModeHint')}
        side="bottom"
      >
        <span className="inline-flex">
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            className="px-1 text-10"
            loading={unityPlaymodeBusy === 'stop'}
            disabled={unityPlaymodeDisabledReason !== null}
            data-testid="remote-workspace-admin-unity-stop"
            onClick={() => void runUnityPlaymode('stop')}
          >
            <Square size={10} aria-hidden />
            {t('remoteWorkspace.admin.stopUnity')}
          </Button>
        </span>
      </Tip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            className="px-1 text-10"
            aria-label={`${t('remoteWorkspace.admin.switchServer')}: ${unityModeLabel}`}
            disabled={!unityLocalAddress || server.busy || stale}
          >
            <Link2 size={10} aria-hidden />
            {unityModeLabel}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => void switchUnityServer('local')}>
            {t('remoteWorkspace.admin.serverLocal')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void switchUnityServer('intranet')}>
            {t('remoteWorkspace.admin.serverIntranet')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  const controls = (
    <div
      data-testid="remote-workspace-admin-stream-controls"
      role="group"
      aria-label={t('remoteWorkspace.admin.streamInfo')}
      className="flex w-full flex-nowrap items-center gap-1 overflow-hidden"
    >
      {!mekaStartTask.loading && (playing || phase === 'stopping') ? (
        <Button
          ref={mekaStreamButtonRef}
          type="button"
          size="xs"
          compact
          variant="secondary"
          tone="quiet"
          disabled={stopDisabled}
          onClick={session.stop}
        >
          {t('remoteWorkspace.session.stop')}
        </Button>
      ) : (
        <Button
          ref={mekaStreamButtonRef}
          type="button"
          size="xs"
          compact
          variant="secondary"
          tone="quiet"
          disabled={!mekaStartTask.available || (!mekaStartTask.loading && (startDisabled || stale))}
          loading={mekaStartTask.loading}
          allowWhileLoading
          onClick={() => void mekaStartTask.run()}
        >
          {t('remoteWorkspace.session.start')}
        </Button>
      )}
      <Button size="xs" compact variant="secondary" tone="quiet"
        disabled={!mekaRepairTask.available || (!mekaRepairTask.loading && (stale || !context.clientOnline))}
        allowWhileLoading loading={mekaRepairTask.loading} onClick={() => void mekaRepairTask.run()}>
        {t('mekaRemoteTask.desktopRepair')}
      </Button>
      <Button
        type="button"
        size="xs"
        compact
        variant="secondary"
        tone="quiet"
        data-testid="remote-workspace-admin-stream-info-toggle"
        aria-pressed={hud.open}
        aria-controls={hud.open ? 'remote-workspace-admin-stream-info' : undefined}
        onClick={hud.toggle}
      >
        {t('remoteWorkspace.admin.streamInfo')}
      </Button>
      <div className="ml-auto flex w-full min-w-0 flex-nowrap items-center justify-end gap-1 [@container(min-width:561px)]:w-auto">
        <Tip text={inputHint} side="bottom">
          <span
            tabIndex={0}
            role="note"
            aria-describedby={inputHintId}
            data-testid="remote-workspace-admin-stream-input-state"
            data-input-state={inputState}
            className={cn(
              'flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm text-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
              interaction.interactive
                ? 'text-[var(--text-secondary)]'
                : 'text-[var(--text-tertiary)]',
            )}
          >
            {interaction.interactive ? (
              <MousePointerClick size={11} aria-hidden />
            ) : (
              <Eye size={11} aria-hidden />
            )}
            {inputLabel}
          </span>
        </Tip>
        <span id={inputHintId} className="sr-only">
          {inputHint}
        </span>
        <span
          data-testid="remote-workspace-admin-stream-status"
          role="status"
          aria-live="polite"
          title={statusText}
          className="min-w-0 truncate text-11 text-[var(--text-secondary)]"
        >
          {statusText}
        </span>
        <Tip text={fullscreenLabel} side="bottom">
          <Button
            type="button"
            size="xs"
            compact
            variant="secondary"
            tone="quiet"
            aria-label={fullscreenLabel}
            aria-pressed={fullscreen.isFullscreen}
            onClick={() => void toggleFullscreen()}
          >
            {fullscreenLabel}
          </Button>
        </Tip>
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col [container-type:inline-size]">
      <div
        data-testid="remote-workspace-admin-connection-controls"
        className="flex shrink-0 flex-row overflow-hidden border-b border-[var(--border-default)] [@container(max-width:560px)]:flex-col"
      >
        <section
          data-testid="remote-workspace-admin-client-column"
          className="flex min-h-0 w-1/2 min-w-0 flex-col overflow-hidden [@container(max-width:560px)]:w-full [@container(max-width:560px)]:border-b [@container(max-width:560px)]:border-[var(--border-default)]"
        >
          <div className="flex h-9 shrink-0 flex-nowrap items-center gap-1 overflow-hidden border-b border-[var(--border-default)] px-2">
            {clientControls}
          </div>
          <dl className="grid min-w-0 grid-cols-2 gap-2 p-2.5 text-11">
            <div className="min-w-0">
              <dt className="text-[var(--text-secondary)]">
                {t('remoteWorkspace.admin.factServerAddress')}
              </dt>
              <dd
                data-testid="remote-workspace-admin-client-server-address"
                className="mt-0.5 break-words text-13 font-medium text-[var(--text-primary)]"
              >
                {unityAddressText}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[var(--text-secondary)]">
                {t('remoteWorkspace.admin.clientUnityPlatform')}
              </dt>
              <dd
                data-testid="remote-workspace-admin-client-unity-platform"
                className="mt-0.5 break-words text-13 font-medium text-[var(--text-primary)]"
              >
                Linux
              </dd>
            </div>
          </dl>
        </section>
        <aside
          data-testid="remote-workspace-admin-server-column"
          className="flex min-h-0 w-1/2 min-w-0 flex-col overflow-hidden border-l border-[var(--border-default)] [@container(max-width:560px)]:w-full [@container(max-width:560px)]:border-b [@container(max-width:560px)]:border-l-0 [@container(max-width:560px)]:border-[var(--border-default)]"
        >
          <RemoteWorkspaceAdminServerView
            server={server}
            context={context}
            compact
            visible={panelVisible}
          />
        </aside>
      </div>
      <div
        data-testid="remote-workspace-admin-stream-controls-row"
        className="flex shrink-0 flex-nowrap items-center overflow-hidden border-b border-[var(--border-default)] px-2 py-1.5"
      >
        {controls}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <div
          ref={stageRef}
          data-testid="remote-workspace-admin-stream-stage"
          data-fullscreen={fullscreen.isFullscreen ? 'true' : undefined}
          data-interactive={interaction.interactive ? 'true' : undefined}
          data-stream-keyboard-lock={interaction.keyboardLock}
          tabIndex={interaction.interactive ? 0 : undefined}
          aria-label={interaction.interactive ? inputLabel : undefined}
          className={cn(
            'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[hsl(var(--surface-hsl))] outline-none',
            'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]',
            fullscreen.isFullscreen && 'h-full w-full',
          )}
        >
          <canvas
            ref={canvasRef}
            aria-hidden
            data-testid="remote-workspace-admin-stream-canvas"
            data-has-picture={phase === 'streaming' ? 'true' : 'false'}
            className={cn('h-full w-full object-contain', phase !== 'streaming' && 'hidden')}
          />
          {hud.open ? (
            <div
              id="remote-workspace-admin-stream-info"
              data-testid="remote-workspace-admin-stream-info"
              role="group"
              aria-label={t('remoteWorkspace.admin.streamInfo')}
              className="pointer-events-auto absolute right-2 top-2 z-20 w-[252px] cursor-default rounded-xl border border-[var(--lightbox-toolbar-border)] bg-[var(--lightbox-toolbar-bg)] p-2.5 text-11 leading-[1.455] text-[var(--lightbox-toolbar-fg)] shadow-[shadow:var(--shadow-menu)] backdrop-blur-sm"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--lightbox-toolbar-fg-hover)]">
                  {t('remoteWorkspace.admin.streamInfo')}
                </span>
                <Tip text={t('remoteWorkspace.admin.streamInfoClose')} side="left">
                  <button
                    type="button"
                    aria-label={t('remoteWorkspace.admin.streamInfoClose')}
                    onClick={hud.close}
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-[var(--lightbox-toolbar-fg)] transition-colors hover:bg-[var(--lightbox-toolbar-hover-bg)] hover:text-[var(--lightbox-toolbar-fg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <X size={12} aria-hidden />
                  </button>
                </Tip>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                <dt>{t('remoteWorkspace.session.detailResolution')}</dt>
                <dd className="text-right text-[var(--lightbox-toolbar-fg-hover)]">{resolution}</dd>
                <dt>{t('remoteWorkspace.admin.streamInfoCodec')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-codec"
                  className="truncate text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudCodec}
                </dd>
                <dt>{t('remoteWorkspace.session.detailFps')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-fps"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudFps}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoBitrate')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-bitrate"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudBitrate}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoDecodeTime')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-decode"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudDecode}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoDropped')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-dropped"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudDropped}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoQueue')}</dt>
                <dd
                  data-testid="remote-workspace-admin-stream-info-queue"
                  className="text-right text-[var(--lightbox-toolbar-fg-hover)]"
                >
                  {hudQueue}
                </dd>
                <dt>{t('remoteWorkspace.admin.streamInfoConnection')}</dt>
                <dd className="text-right text-[var(--lightbox-toolbar-fg-hover)]">{statusText}</dd>
              </dl>
            </div>
          ) : null}
          {phase !== 'streaming' ? (
            <div
              data-testid="remote-workspace-admin-stream-overlay"
              tabIndex={0}
              role="status"
              className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 rounded-sm px-4 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]"
            >
              <Cast size={22} className="text-[var(--text-tertiary)]" aria-hidden />
              <p className="text-12 leading-[1.667] text-[var(--text-secondary)]">{overlayText}</p>
              {overlayHint ? (
                <p
                  className={cn(
                    'max-w-[360px] break-words text-11 leading-[1.455]',
                    'text-[var(--text-tertiary)]',
                  )}
                >
                  {overlayHint}
                </p>
              ) : null}
            </div>
          ) : null}
          {fullscreen.isFullscreen ? (
            <Tip text={t('remoteWorkspace.admin.exitFullscreenEsc')} side="left">
              <Button
                type="button"
                size="md"
                variant="secondary"
                tone="quiet"
                aria-label={fullscreenLabel}
                className="absolute bottom-3 right-3 z-20 w-8 cursor-default px-0"
                onClick={() => void toggleFullscreen()}
              >
                <Minimize2 size={15} aria-hidden />
              </Button>
            </Tip>
          ) : null}
        </div>
      </div>
    </div>
  );
}
