import type { ProviderShareReceived } from '@cindy/device-link';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';

import { MekaProviderMark } from '@/components/icons/MekaProviderMark';
import { Button } from '@/components/ui/button';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { SETTINGS_PAGE_TITLE_CLASS, SettingsCard } from '@/components/ui/settings-rows';
import { useOptionalAuthUser } from '@/contexts/AuthContext';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
} from '@/contexts/dataOwnerGeneration';
import {
  useDeviceLinkConnectionStatus,
  useDeviceLinkDeviceList,
} from '@/features/device-link/useDeviceLinkDeviceList';
import {
  isProviderManagementOutdated,
  providerShareManagementCommand,
} from '@/features/provider-group/providerManagement';
import { useSelectableDevices } from '@/hooks/useControllableDevices';
import { usePluginEngines } from '@/hooks/usePluginEngines';
import { useProviders } from '@/hooks/useProviders';
import { useCurrentAuthDeviceId } from '@/lib/authDeviceIdStore';
import {
  buildMekaHubDeviceLinkContext,
  disambiguateMekaHubSources,
  evaluateMekaHubSharedSourceState,
  type MekaHubSharedSourceEvaluation,
} from '@/lib/mekaProviderHubModel';
import {
  normalizeMekaHubCustomName,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedSource,
} from '../../../shared/mekaProviderHub';
import { pluginEngineKeyFromProviderId } from '../../../shared/pluginEngines';
import type {
  ProviderOwnUsageView,
  ProviderShareMemberView,
  ProviderUsageHistoryView,
} from '../../../shared/providerShare';
import type { ProviderShareInsights } from '../../../shared/providerShareInsights';
import {
  mergeMekaHubUsageSources,
  type MekaHubUsageMergeResult,
  type MekaHubUsageSourceInput,
} from './mekaHubUsageMerge';
import { providerShareGate } from './providerShareFormat';
import { ProviderShareInsightsSection } from './ProviderShareInsightsSection';
import { ProviderShareManagePage } from './ProviderShareManagePage';
import { ProviderUsageSection, type ProviderUsageStatus } from './ProviderUsageSection';
import { useShareTimeFormat } from './useShareTimeFormat';

export interface MekaHubShareManagePageProps {
  catalog: MekaProviderHubCatalogSnapshot;
  receivedShares: readonly ProviderShareReceived[];
  backLabel?: string;
  onBack: () => void;
}

const ALL_TAB_ID = '__all__';
const SUMMARY_REFRESH_INTERVAL_MS = 60_000;

function isOwnDeviceOfflineEvaluation(kind: MekaHubSharedSourceEvaluation['kind']): boolean {
  return (
    kind === 'device_link_stopped' ||
    kind === 'device_unreachable' ||
    kind === 'offline'
  );
}

function sourceTabLabel(
  source: MekaProviderHubSharedSource,
  disambiguatedCompact?: string,
): string {
  const customName = normalizeMekaHubCustomName(source.customName);
  if (customName) return disambiguatedCompact || customName;
  const provider = source.providerName.trim();
  const device = source.hostDeviceName.trim();
  if (provider && device) return `${provider} · ${device}`;
  return provider || device || source.sourceId;
}

function isLocalOwnedSource(
  source: MekaProviderHubSharedSource,
  selfDeviceId: string | null,
): boolean {
  return (
    source.bindMode === 'local_self' ||
    (source.bindMode === 'own_device' &&
      Boolean(selfDeviceId) &&
      source.hostDeviceId === selfDeviceId)
  );
}

function membersFromOwned(
  owned: { shares?: readonly { providerId: string; members: readonly ProviderShareMemberView[] }[] } | null,
  providerId: string,
): ProviderShareMemberView[] | null {
  if (!owned || !Array.isArray(owned.shares)) return null;
  const list: ProviderShareMemberView[] = [];
  for (const share of owned.shares) {
    if (share.providerId === providerId) {
      list.push(...share.members);
    }
  }
  return list;
}

export function MekaHubShareManagePage({
  catalog,
  receivedShares,
  backLabel,
  onBack,
}: MekaHubShareManagePageProps): JSX.Element {
  const { t } = useTranslation();
  const time = useShareTimeFormat();
  const user = useOptionalAuthUser();
  const { providers } = useProviders();
  const deviceLinkStatus = useDeviceLinkConnectionStatus();
  const allDevices = useDeviceLinkDeviceList();
  const { devices: selectableDevices, loaded: selectableDevicesLoaded } = useSelectableDevices();
  const authDeviceId = useCurrentAuthDeviceId();

  const deviceLinkContext = useMemo(
    () =>
      buildMekaHubDeviceLinkContext({
        linkStatus: deviceLinkStatus.linkStatus,
        selectableDevices,
        selectableDevicesLoaded,
        allDevices,
        selfDeviceId: authDeviceId ?? deviceLinkStatus.selfDeviceId,
      }),
    [
      allDevices,
      authDeviceId,
      deviceLinkStatus.linkStatus,
      deviceLinkStatus.selfDeviceId,
      selectableDevices,
      selectableDevicesLoaded,
    ],
  );
  const selfDeviceId = deviceLinkContext.selfDeviceId ?? null;
  const groupStatus = catalog.assignedGroup?.status ?? null;

  const activeSources = useMemo(() => {
    const deduped: MekaProviderHubSharedSource[] = [];
    const seen = new Set<string>();
    for (const source of catalog.sharedSources) {
      if (source.sourceStatus === 'closed') continue;
      if (seen.has(source.sourceId)) continue;
      seen.add(source.sourceId);
      deduped.push(source);
    }
    return deduped;
  }, [catalog.sharedSources]);

  const receivedByShareId = useMemo(() => {
    const map = new Map<string, ProviderShareReceived>();
    for (const share of receivedShares) {
      map.set(share.shareId, share);
    }
    return map;
  }, [receivedShares]);

  const evaluationBySourceId = useMemo(() => {
    const map = new Map<string, MekaHubSharedSourceEvaluation>();
    for (const source of activeSources) {
      map.set(
        source.sourceId,
        evaluateMekaHubSharedSourceState(source, {
          groupStatus,
          deviceLink: deviceLinkContext,
        }),
      );
    }
    return map;
  }, [activeSources, deviceLinkContext, groupStatus]);

  const [selectedTab, setSelectedTab] = useState<string>(() =>
    activeSources.length === 1 ? activeSources[0]!.sourceId : ALL_TAB_ID,
  );

  const effectiveTab = useMemo(() => {
    if (activeSources.length === 0) return ALL_TAB_ID;
    if (activeSources.length === 1) return activeSources[0]!.sourceId;
    if (selectedTab === ALL_TAB_ID) return ALL_TAB_ID;
    return activeSources.some((source) => source.sourceId === selectedTab)
      ? selectedTab
      : ALL_TAB_ID;
  }, [activeSources, selectedTab]);

  const tabOptions = useMemo<SegmentedOption<string>[]>(() => {
    if (activeSources.length <= 1) return [];
    const disambiguated = disambiguateMekaHubSources(activeSources);
    return [
      { value: ALL_TAB_ID, label: t('settings.providers.mekaHub.usageManage.allTab') },
      ...activeSources.map((source) => ({
        value: source.sourceId,
        label: sourceTabLabel(source, disambiguated.get(source.sourceId)?.compactLabel),
      })),
    ];
  }, [activeSources, t]);

  const hasOwnedActiveSource = useMemo(
    () => activeSources.some((source) => source.bindMode !== 'share'),
    [activeSources],
  );

  const hasLocalPluginEngine = useMemo(
    () =>
      activeSources.some(
        (source) =>
          isLocalOwnedSource(source, selfDeviceId) &&
          pluginEngineKeyFromProviderId(source.localProviderId) !== null,
      ),
    [activeSources, selfDeviceId],
  );
  const localPluginEngines = usePluginEngines(hasLocalPluginEngine);

  const summaryFetchKey = useMemo(() => {
    if (activeSources.length === 0) return '';
    return activeSources
      .map((source) => {
        if (source.bindMode === 'share') {
          const matchedShare = source.cindyShareId
            ? receivedByShareId.get(source.cindyShareId) ?? null
            : null;
          return [
            source.sourceId,
            source.bindMode,
            source.cindyShareId ?? '',
            matchedShare ? matchedShare.shareId : '',
            matchedShare ? matchedShare.status : '',
            matchedShare ? (matchedShare.hostCapable ? '1' : '0') : '0',
            matchedShare ? (matchedShare.hostOnline ? '1' : '0') : '0',
          ].join(':');
        }
        const localHost = isLocalOwnedSource(source, selfDeviceId);
        const evalState = evaluationBySourceId.get(source.sourceId);
        const offlineShortCircuit =
          !localHost && evalState ? isOwnDeviceOfflineEvaluation(evalState.kind) : false;
        return [
          source.sourceId,
          source.bindMode,
          localHost ? 'local' : source.hostDeviceId,
          source.localProviderId,
          offlineShortCircuit ? 'offline' : 'ready',
        ].join(':');
      })
      .join('|');
  }, [activeSources, evaluationBySourceId, receivedByShareId, selfDeviceId]);

  const selfDisplayName = user?.name?.trim() || t('settings.userProfile.local.name');
  const selfAvatarUrl = user?.avatar ?? null;

  const summaryInputsRef = useRef({
    activeSources,
    evaluationBySourceId,
    receivedByShareId,
    selfDeviceId,
    selfDisplayName,
    selfAvatarUrl,
  });
  summaryInputsRef.current = {
    activeSources,
    evaluationBySourceId,
    receivedByShareId,
    selfDeviceId,
    selfDisplayName,
    selfAvatarUrl,
  };

  const [summaryState, setSummaryState] = useState<{
    ownerKey: string;
    loading: boolean;
    fetchableCount: number;
    result: MekaHubUsageMergeResult | null;
  }>({
    ownerKey: '',
    loading: false,
    fetchableCount: 0,
    result: null,
  });
  const fetchSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const summaryLoaderRef = useRef<((mode: 'foreground' | 'silent') => Promise<void>) | null>(null);

  const owner = getDataOwnerGeneration();
  const ownerKey = `${owner.dataOwnerId ?? ''}:${owner.generation}`;

  const handleRefreshSummary = useCallback(() => {
    void summaryLoaderRef.current?.('foreground');
  }, []);

  useEffect(() => {
    if (effectiveTab !== ALL_TAB_ID || !summaryFetchKey) return;

    let alive = true;
    const capturedOwner = getDataOwnerGeneration();
    const capturedOwnerKey = `${capturedOwner.dataOwnerId ?? ''}:${capturedOwner.generation}`;

    const runLoad = async (mode: 'foreground' | 'silent') => {
      const {
        activeSources: sourcesSnapshot,
        evaluationBySourceId: evalSnapshot,
        receivedByShareId: receivedSnapshot,
        selfDeviceId: selfDeviceSnapshot,
        selfDisplayName: selfNameSnapshot,
        selfAvatarUrl: selfAvatarSnapshot,
      } = summaryInputsRef.current;
      if (!alive || sourcesSnapshot.length === 0) return;
      if (mode === 'silent' && inFlightRef.current) return;

      const seq = ++fetchSeqRef.current;
      inFlightRef.current = true;
      const isCurrent = () =>
        alive && seq === fetchSeqRef.current && isDataOwnerGenerationCurrent(capturedOwner);

      if (mode === 'foreground') {
        setSummaryState((previous) => ({
          ownerKey: capturedOwnerKey,
          loading: true,
          fetchableCount: previous.ownerKey === capturedOwnerKey ? previous.fetchableCount : 0,
          result: previous.ownerKey === capturedOwnerKey ? previous.result : null,
        }));
      }

      try {
        let fetchableCount = 0;
        const ownedPromiseByHost = new Map<
          string,
          Promise<{ shares?: readonly { providerId: string; members: readonly ProviderShareMemberView[] }[] } | null>
        >();
        const getOwnedForHost = (targetDeviceId: string | undefined) => {
          const hostKey = targetDeviceId ?? '__local__';
          let promise = ownedPromiseByHost.get(hostKey);
          if (!promise) {
            promise = providerShareManagementCommand(
              { action: 'owned', range: 'all' },
              targetDeviceId,
            ).catch(() => null);
            ownedPromiseByHost.set(hostKey, promise);
          }
          return promise;
        };

        const tasks = sourcesSnapshot.map(async (source): Promise<MekaHubUsageSourceInput> => {
          const evalState = evalSnapshot.get(source.sourceId);

          if (source.bindMode === 'share') {
            const matchedShare = source.cindyShareId
              ? receivedSnapshot.get(source.cindyShareId) ?? null
              : null;
            if (!matchedShare || matchedShare.status !== 'active' || !matchedShare.hostCapable) {
              return {
                source,
                status: matchedShare && !matchedShare.hostCapable ? 'unavailable' : 'offline',
              };
            }
            fetchableCount++;
            try {
              const view = (await window.electronAPI.providerShare.command({
                action: 'insights',
                shareId: matchedShare.shareId,
                includeUsage: true,
              })) as ProviderShareInsights | null;
              if (!view) {
                return { source, status: 'unavailable' };
              }
              if (!view.capabilities.usage) {
                return { source, status: 'usage-not-shared' };
              }
              if (view.status.usage !== 'ready' || !view.usage) {
                return { source, status: 'unavailable' };
              }
              return {
                source,
                status: 'ready',
                sharedUsage: view.usage,
                selfDisplayName: selfNameSnapshot,
                selfAvatarUrl: selfAvatarSnapshot,
              };
            } catch {
              return { source, status: 'failed' };
            }
          }

          const localHost = isLocalOwnedSource(source, selfDeviceSnapshot);
          if (!localHost && evalState && isOwnDeviceOfflineEvaluation(evalState.kind)) {
            return { source, status: 'offline' };
          }
          fetchableCount++;
          const targetDeviceId = localHost ? undefined : source.hostDeviceId;
          try {
            const ownedPromise = getOwnedForHost(targetDeviceId);
            let history: ProviderUsageHistoryView | null = null;
            let legacyOwn: ProviderOwnUsageView | null = null;
            try {
              history = await providerShareManagementCommand(
                { action: 'usage-history', providerId: source.localProviderId },
                targetDeviceId,
              );
            } catch (error) {
              if (targetDeviceId && isProviderManagementOutdated(error)) {
                legacyOwn = await providerShareManagementCommand(
                  { action: 'own-usage', providerId: source.localProviderId, range: 'all' },
                  targetDeviceId,
                ).catch(() => null);
              } else {
                throw error;
              }
            }
            const owned = await ownedPromise;
            const members = membersFromOwned(owned, source.localProviderId);
            if (!history && !legacyOwn) {
              return { source, status: 'failed' };
            }
            return {
              source,
              status: 'ready',
              history,
              legacyOwn,
              members,
              selfDisplayName: selfNameSnapshot,
              selfAvatarUrl: selfAvatarSnapshot,
            };
          } catch {
            return { source, status: 'failed' };
          }
        });

        const settled = await Promise.allSettled(tasks);
        if (!isCurrent()) return;

        const inputs: MekaHubUsageSourceInput[] = settled.map((entry, index) =>
          entry.status === 'fulfilled'
            ? entry.value
            : { source: sourcesSnapshot[index]!, status: 'failed' },
        );

        const merged = mergeMekaHubUsageSources(inputs, {
          defaultSelfName: selfNameSnapshot,
        });

        setSummaryState({
          ownerKey: capturedOwnerKey,
          loading: false,
          fetchableCount,
          result: merged,
        });
      } finally {
        if (seq === fetchSeqRef.current) {
          inFlightRef.current = false;
        }
      }
    };

    summaryLoaderRef.current = runLoad;
    void runLoad('foreground');

    const offOwned = hasOwnedActiveSource
      ? window.electronAPI?.providerShare?.onOwnedChanged?.(() => {
          void runLoad('silent');
        })
      : undefined;
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') {
        void runLoad('silent');
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        void runLoad('silent');
      }
    }, SUMMARY_REFRESH_INTERVAL_MS);

    return () => {
      alive = false;
      if (summaryLoaderRef.current === runLoad) {
        summaryLoaderRef.current = null;
      }
      fetchSeqRef.current += 1;
      inFlightRef.current = false;
      offOwned?.();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(timer);
    };
  }, [effectiveTab, hasOwnedActiveSource, ownerKey, summaryFetchKey]);

  const currentSummary = summaryState.ownerKey === ownerKey ? summaryState : null;
  const mergeResult = currentSummary?.result ?? null;
  const summaryLoading = currentSummary ? currentSummary.loading : effectiveTab === ALL_TAB_ID && activeSources.length > 0;
  const allFetchableFailed =
    !summaryLoading &&
    Boolean(mergeResult) &&
    !mergeResult!.hasAnyData &&
    (currentSummary?.fetchableCount ?? 0) > 0 &&
    mergeResult!.failedCount === currentSummary!.fetchableCount;

  const usageStatus: ProviderUsageStatus = summaryLoading
    ? 'loading'
    : mergeResult?.hasAnyData
      ? 'ready'
      : allFetchableFailed
        ? 'failed'
        : 'ready';

  const selectedSource =
    effectiveTab === ALL_TAB_ID
      ? null
      : activeSources.find((source) => source.sourceId === effectiveTab) ?? null;

  const scopeNotes = useMemo(() => {
    if (!mergeResult) return [];
    const parts: string[] = [
      t('settings.providers.mekaHub.usageManage.scopeSummary', {
        included: mergeResult.includedCount,
        total: mergeResult.totalCount,
      }),
    ];
    if (mergeResult.notSharedCount > 0) {
      parts.push(
        t('settings.providers.mekaHub.usageManage.notSharedCount', {
          count: mergeResult.notSharedCount,
        }),
      );
    }
    const unavailableTotal = mergeResult.offlineCount + mergeResult.unavailableCount;
    if (unavailableTotal > 0) {
      parts.push(
        t('settings.providers.mekaHub.usageManage.offlineCount', {
          count: unavailableTotal,
        }),
      );
    }
    if (mergeResult.failedCount > 0) {
      parts.push(
        t('settings.providers.mekaHub.usageManage.failedCount', {
          count: mergeResult.failedCount,
        }),
      );
    }
    return parts;
  }, [mergeResult, t]);

  const renderSingleSource = (source: MekaProviderHubSharedSource) => {
    const label = sourceTabLabel(source);
    if (source.bindMode === 'share') {
      const matchedShare = source.cindyShareId
        ? receivedByShareId.get(source.cindyShareId) ?? null
        : null;
      if (!matchedShare || matchedShare.status !== 'active' || !matchedShare.hostCapable) {
        return (
          <SettingsCard className="mt-4 px-5 py-4" data-testid="meka-hub-source-unavailable">
            <p className="text-13 font-medium text-[var(--text-primary)]">
              {t('settings.providers.mekaHub.usageManage.shareUnavailableTitle', { source: label })}
            </p>
            <p className="mt-1 text-12 leading-[1.5] text-[var(--text-secondary)]">
              {t('settings.providers.mekaHub.usageManage.shareUnavailableDesc')}
            </p>
          </SettingsCard>
        );
      }
      return (
        <ProviderShareInsightsSection
          key={matchedShare.shareId}
          share={matchedShare}
          variant="usageSubpage"
        />
      );
    }

    const localHost = isLocalOwnedSource(source, selfDeviceId);
    const evalState = evaluationBySourceId.get(source.sourceId);
    if (!localHost && evalState && isOwnDeviceOfflineEvaluation(evalState.kind)) {
      return (
        <SettingsCard className="mt-4 px-5 py-4" data-testid="meka-hub-source-offline">
          <p className="text-13 font-medium text-[var(--text-primary)]">
            {t('settings.providers.mekaHub.usageManage.sourceOfflineTitle', { source: label })}
          </p>
          <p className="mt-1 text-12 leading-[1.5] text-[var(--text-secondary)]">
            {t('settings.providers.mekaHub.usageManage.sourceOfflineDesc')}
          </p>
        </SettingsCard>
      );
    }

    const targetDeviceId = localHost ? undefined : source.hostDeviceId;
    const isLocalPluginEngine =
      localHost && pluginEngineKeyFromProviderId(source.localProviderId) !== null;
    const localPluginEngine = isLocalPluginEngine
      ? localPluginEngines.find((engine) => engine.providerId === source.localProviderId)
      : undefined;
    const localProvider =
      localHost && !isLocalPluginEngine
        ? providers.find((item) => item.id === source.localProviderId)
        : undefined;
    const gate = providerShareGate({
      remoteControlEnabled: localHost ? deviceLinkStatus.linkStatus !== 'stopped' : true,
      invocationEnabled: localHost
        ? isLocalPluginEngine
          ? !localPluginEngine || localPluginEngine.remoteUse?.enabled === true
          : !localProvider || localProvider.remoteInvocationEnabled !== false
        : true,
    });

    return (
      <div className="mt-4">
        <ProviderShareManagePage
          key={`${targetDeviceId ?? 'local'}:${source.localProviderId}`}
          embedded
          providerId={source.localProviderId}
          providerName={normalizeMekaHubCustomName(source.customName) ?? source.providerName}
          providerIcon={<MekaProviderMark size={18} />}
          gate={gate}
          deviceId={targetDeviceId}
          deviceName={source.hostDeviceName}
          onBack={onBack}
        />
      </div>
    );
  };

  const pageTitle =
    activeSources.length > 0 && !hasOwnedActiveSource
      ? t('providerShare.insights.usageTitle')
      : t('settings.providers.mekaHub.usageManage.title');

  return (
    <div
      className="scrollbar-hide flex h-full min-h-0 flex-col overflow-y-auto overflow-x-hidden pb-8"
      data-testid="meka-hub-share-manage"
    >
      <button
        type="button"
        onClick={onBack}
        className="mb-4 inline-flex h-8 shrink-0 items-center gap-2 self-start whitespace-nowrap rounded-full px-2 text-13 font-medium text-[var(--settings-section-sublabel)] transition-colors hover:bg-sidebar-item-hover hover:text-[var(--settings-section-title)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] [&_svg]:shrink-0"
      >
        <ArrowLeft size={16} aria-hidden />
        {backLabel ?? t('settings.providers.title')}
      </button>

      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <div
          aria-hidden="true"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--settings-integration-avatar-border)] bg-[var(--settings-integration-avatar-bg)] text-[var(--settings-integration-avatar-icon)]"
        >
          <MekaProviderMark size={18} />
        </div>
        <h2 className={`min-w-0 flex-1 ${SETTINGS_PAGE_TITLE_CLASS}`}>
          {pageTitle}
        </h2>
        {effectiveTab === ALL_TAB_ID && activeSources.length > 0 && (
          <Button
            variant="secondary"
            size="sm"
            disabled={summaryLoading}
            onClick={handleRefreshSummary}
          >
            <span
              className={
                summaryLoading
                  ? 'inline-flex animate-spin motion-reduce:animate-none'
                  : 'inline-flex'
              }
            >
              <RefreshCw size={14} aria-hidden />
            </span>
            {t('settings.providers.mekaHub.usageManage.refresh')}
          </Button>
        )}
      </div>

      {tabOptions.length > 0 && (
        <div className="mt-4 shrink-0 overflow-x-auto pb-1">
          <SegmentedControl
            role="tablist"
            value={effectiveTab}
            onValueChange={setSelectedTab}
            aria-label={t('settings.providers.mekaHub.usageManage.tabSwitcherAria')}
            options={tabOptions}
            density="sm"
          />
        </div>
      )}

      {activeSources.length === 0 ? (
        <SettingsCard className="mt-4 px-5 py-4" data-testid="meka-hub-empty-sources">
          <p className="text-13 text-[var(--text-secondary)]">
            {t('settings.providers.mekaHub.usageManage.emptySources')}
          </p>
        </SettingsCard>
      ) : effectiveTab === ALL_TAB_ID ? (
        <div data-testid="meka-hub-summary-tab">
          {scopeNotes.length > 0 && (
            <p
              role="status"
              data-testid="meka-hub-scope-banner"
              className="mt-4 rounded-lg bg-[var(--surface-chip)] px-3 py-2 text-12 leading-[1.5] text-[var(--text-secondary)]"
            >
              {scopeNotes.join(' · ')}
            </p>
          )}
          {!summaryLoading && mergeResult && !mergeResult.hasAnyData && !allFetchableFailed ? (
            <SettingsCard className="mt-4 px-5 py-4" data-testid="meka-hub-summary-empty">
              <p className="text-13 text-[var(--text-secondary)]">
                {t('settings.providers.mekaHub.usageManage.emptySummary')}
              </p>
            </SettingsCard>
          ) : (
            <ProviderUsageSection
              providerId="meka"
              sharedUsage={mergeResult?.usage ?? null}
              history={null}
              status={usageStatus}
              legacyOwn={null}
              members={[]}
              selfDeviceName={null}
              groupConfig={null}
              time={time}
            />
          )}
        </div>
      ) : selectedSource ? (
        <div data-testid="meka-hub-single-source-tab">{renderSingleSource(selectedSource)}</div>
      ) : null}
    </div>
  );
}
