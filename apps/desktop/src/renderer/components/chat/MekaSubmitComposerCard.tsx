import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ensureSessionCards,
  getGhostCardSnapshot,
  projectMekaSubmitCards,
  projectMekaSubmitFlows,
  subscribeGhostCards,
} from '@/cindy-brain/ghostCardStore';
import { dispatchGhostCardAction } from '@/cindy-brain/ghostCardActions';
import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, type DataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { MekaHostSubmitCard } from '@/features/meka-submit/MekaHostSubmitCard';
import { useMekaHostSubmitBridge } from '@/features/meka-submit/mekaHostSubmitBridge';
import { isMekaHostSubmitRunId } from '../../../shared/mekaHostSubmit';
import { parsePsbRemoteHostId } from '../../../shared/psb-remote-workspace';
import type { MekaSubmitScope } from '../../../shared/mekaSubmitScope';
import { GhostToolCard } from './GhostToolCard';
import { MekaSubmitScopeChooser } from './MekaSubmitScopeChooser';
import { MekaSubmitFlowCard } from './meka-submit/MekaSubmitFlowCard';

export function getMekaSubmitMounts({ session, sessionId, readOnly, remoteDeviceId, mekaHasHostBridge }: {
  session?: { id: string; mekaProjectId?: string | null; remoteHostId?: string | null; agentDeviceId?: string | null } | null;
  sessionId?: string | null;
  readOnly: boolean;
  remoteDeviceId?: string | null;
  mekaHasHostBridge: boolean;
}) {
  const mekaSubmitDock = Boolean(session && !readOnly && !remoteDeviceId && !session.remoteHostId && !session.agentDeviceId);
  // A PSB/MCPR agent may run remotely while its session and submit service belong to this desktop.
  const mekaHostSubmitEligible = Boolean(session && session.id === sessionId && isMekaHostSubmitRunId(sessionId)
    && !readOnly && !remoteDeviceId && !session.agentDeviceId && mekaHasHostBridge
    && (session.mekaProjectId?.trim() || parsePsbRemoteHostId(session.remoteHostId)));
  return { mekaSubmitDock, mekaHostSubmitEligible };
}

/**
 * 输入框上方的 Meka 提交卡位。
 *
 * 活跃的宿主提交优先占用卡位。旧插件的声明式卡和 HTML 卡作为迁移期回退。
 * 终态回执由 MessageStream 渲染。
 */
export function MekaSubmitComposerCard({ sessionId, mekaHostSubmitEligible = true, allowLegacyFallback = true }: {
  sessionId: string;
  mekaHostSubmitEligible?: boolean;
  allowLegacyFallback?: boolean;
}) {
  const { view, dispatch, settled } = useMekaHostSubmitBridge(mekaHostSubmitEligible ? sessionId : '');
  if (view && view.status !== 'completed' && view.status !== 'cancelled') {
    return <MekaHostSubmitCard view={view} onAction={dispatch} />;
  }
  if (!allowLegacyFallback || (mekaHostSubmitEligible && (!settled || view))) return null;
  return <MekaSubmitPluginComposerCard sessionId={sessionId} />;
}

function MekaSubmitPluginComposerCard({ sessionId }: { sessionId: string }) {
  const snapshot = useSyncExternalStore(subscribeGhostCards, getGhostCardSnapshot);
  useEffect(() => ensureSessionCards(sessionId), [sessionId]);
  const flows = useMemo(() => projectMekaSubmitFlows(snapshot, sessionId), [snapshot, sessionId]);
  const active = flows.active;
  if (active) {
    return (
      <MekaSubmitFlowCard
        key={`${active.callId}:${active.view.revision}`}
        view={active.view}
        html={active.entry.html}
        callId={active.callId}
        sessionId={sessionId}
      />
    );
  }
  return <MekaSubmitLegacyComposerCard sessionId={sessionId} />;
}

/** 隐患:旧卡的 HTML 卡路径原样保留（旧插件/新宿主不产生 mekaFlow 时走这里）。 */
function MekaSubmitLegacyComposerCard({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const snapshot = useSyncExternalStore(subscribeGhostCards, getGhostCardSnapshot);
  const { active } = useMemo(() => projectMekaSubmitCards(snapshot, sessionId), [snapshot, sessionId]);
  const callId = active?.callId;
  const entry = active?.entry;
  const mekaHasControls = !!entry && /\sdata-ghost-(?:action|form)=/.test(entry.html);
  const mekaCanReadScope = mekaHasControls && entry?.state !== 'working';
  const [loaded, setLoaded] = useState<{ callId: string; entry: NonNullable<typeof entry>; scope: MekaSubmitScope; owner: DataOwnerGeneration }>();
  const [htmlCallId, setHtmlCallId] = useState<string>();

  useEffect(() => {
    if (!callId || !entry || !mekaCanReadScope) return;
    const owner = getDataOwnerGeneration();
    let current = true;
    void Promise.resolve().then(() => window.electronAPI?.ghosts?.getMekaSubmitScope?.(sessionId, callId))
      .then(scope => {
        if (current) setLoaded(scope && isDataOwnerGenerationCurrent(owner) ? { callId, entry, scope, owner } : undefined);
      })
      .catch(() => { if (current) setLoaded(undefined); });
    return () => { current = false; };
  }, [callId, entry, sessionId, mekaCanReadScope]);

  if (!active) return null;
  const mekaOwner = getDataOwnerGeneration();
  const mekaCurrentCard = () => {
    if (!isDataOwnerGenerationCurrent(mekaOwner)) return;
    const latest = projectMekaSubmitCards(getGhostCardSnapshot(), sessionId).active;
    return latest?.callId === active.callId ? latest.entry : undefined;
  };
  const scope = mekaCanReadScope && loaded?.callId === active.callId && loaded.entry === active.entry &&
    isDataOwnerGenerationCurrent(loaded.owner) &&
    loaded.scope.files.every(file => !/^(?:[\\/]|[A-Za-z]:)/.test(file.path)) ? loaded : undefined;
  if (scope && htmlCallId !== active.callId) {
    return <MekaSubmitScopeChooser scope={scope.scope} key={`${active.callId}:${scope.scope.scopeToken}`}
      showHtml={() => setHtmlCallId(active.callId)}
      onAction={async (actionId, prompt) => {
        if (mekaCurrentCard() !== active.entry) return false;
        return (await dispatchGhostCardAction(active.callId, actionId, { prompt })).ok;
      }} />;
  }
  return (
    <>
      <GhostToolCard mekaSubmitPresentation="active"
        key={`${active.callId}:${active.presentation.runId}:${mekaHasControls}`} callId={active.callId} sessionId={sessionId}
        ghostId={active.entry.ghostId} html={active.entry.html} height={active.entry.height}
        mekaHasCurrentCard={() => mekaCurrentCard()?.html === active.entry.html} />
      {scope && <Button compact size="sm" variant="secondary" tone="quiet"
        onClick={() => setHtmlCallId(undefined)}>{t('mekaSubmitScope.useChooser')}</Button>}
    </>
  );
}
