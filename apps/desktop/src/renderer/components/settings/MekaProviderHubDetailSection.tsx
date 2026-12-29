import { useMemo, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, ChevronRight, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatContextWindow, type ProviderView } from '@cindy/model-providers';
import type {
  MekaHubAgent,
  MekaHubQuotaSummary,
  MekaProviderHubCatalogSnapshot,
  MekaProviderHubSharedModel,
  MekaProviderHubSharedSource,
} from '../../../shared/mekaProviderHub';
import {
  getDataOwnerGeneration,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { ModelIconMark } from '@/components/new-chat/ModelIconMark';
import { QUOTA_TEXT_COLOR_CLASSES } from '@/components/status/QuotaBar';
import { QuotaHoverCard } from '@/components/status/QuotaHoverCard';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import {
  formatMekaHubQuotaCompactWindow,
  formatMekaHubQuotaWindowLine,
  formatMekaHubQuotaWindowTitle,
  resolveMekaHubModelQuota,
  resolveMekaHubQuotaWindows,
  summarizeMekaHubQuotas,
  useMekaHubSourceQuotas,
  type MekaHubQuotaAccountView,
  type MekaHubResolvedQuotaWindow,
} from '@/hooks/useMekaHubSourceQuotas';
import { localizedBrandName } from '@/lib/modelDisplayNames';
import { cn } from '@/lib/utils';
import {
  useDeviceLinkConnectionStatus,
  useDeviceLinkDeviceList,
} from '@/features/device-link/useDeviceLinkDeviceList';
import { useSelectableDevices } from '@/hooks/useControllableDevices';
import { useCurrentAuthDeviceId } from '@/lib/authDeviceIdStore';
import {
  ALL_MEKA_HUB_AGENTS,
  buildMekaHubDeviceLinkContext,
  evaluateMekaHubModelSelectable,
  evaluateMekaHubSharedSourceState,
  resolveMekaHubModelBrand,
  type MekaHubModelBlockReason,
  type MekaHubSourceStatusKind,
} from '@/lib/mekaProviderHubModel';
import {
  ReadOnlyProviderModelSection,
  type ReadOnlyProviderModel,
} from './ReadOnlyProviderModels';

const EMPTY_EXPANDED_SOURCE_IDS: ReadonlySet<string> = new Set();

function subscribeOwner(listener: () => void): () => void {
  return typeof subscribeDataOwnerGeneration === 'function'
    ? subscribeDataOwnerGeneration(listener)
    : () => {};
}

function accountEmptyStatusI18nKey(state: MekaHubQuotaAccountView['state']): string {
  if (state === 'limited') return 'quotaCard.exhausted';
  if (state === 'ready') return 'providerShare.insights.unavailable';
  return `providerShare.insights.${state}`;
}

const SOURCE_STATUS_I18N_KEY: Record<MekaHubSourceStatusKind, string> = {
  ready: 'newChat.modelSelector.mekaHub.statusReady',
  pairing: 'newChat.modelSelector.mekaHub.statusPairing',
  paused: 'newChat.modelSelector.mekaHub.statusPaused',
  offline: 'newChat.modelSelector.mekaHub.statusOffline',
  device_link_stopped: 'newChat.modelSelector.mekaHub.statusDeviceLinkStopped',
  device_unreachable: 'newChat.modelSelector.mekaHub.statusDeviceUnreachable',
  manual_conflict: 'newChat.modelSelector.mekaHub.statusManualConflict',
  local_workspace_only: 'newChat.modelSelector.mekaHub.statusLocalOnly',
  closed: 'newChat.modelSelector.mekaHub.statusClosed',
};

const SOURCE_DIAGNOSTIC_I18N_KEY: Record<MekaHubSourceStatusKind, string> = {
  ready: 'settings.providers.mekaHub.diagErrorOnly',
  pairing: 'settings.providers.mekaHub.diagPairing',
  paused: 'settings.providers.mekaHub.diagPaused',
  offline: 'settings.providers.mekaHub.diagOffline',
  device_link_stopped: 'settings.providers.mekaHub.diagDeviceLinkStopped',
  device_unreachable: 'settings.providers.mekaHub.diagDeviceUnreachable',
  manual_conflict: 'settings.providers.mekaHub.diagManualConflict',
  local_workspace_only: 'newChat.modelSelector.mekaHub.localWorkspaceOnlyHint',
  closed: 'settings.providers.mekaHub.diagClosed',
};

function isErrorSeveritySourceStatus(statusKind: MekaHubSourceStatusKind): boolean {
  return (
    statusKind === 'offline' ||
    statusKind === 'manual_conflict' ||
    statusKind === 'device_link_stopped' ||
    statusKind === 'device_unreachable'
  );
}

function isErrorSeverityModelBlockReason(reason: MekaHubModelBlockReason): boolean {
  return (
    reason === 'offline' ||
    reason === 'manual_conflict' ||
    reason === 'device_link_stopped' ||
    reason === 'device_unreachable'
  );
}

function settingsRowStatusI18nKey(reason: MekaHubModelBlockReason): string {
  if (reason === 'model_paused') return 'newChat.modelSelector.mekaHub.statusPaused';
  if (reason === 'model_closed') return 'newChat.modelSelector.mekaHub.statusClosed';
  if (reason === 'ready') return 'settings.providers.mekaHub.modelOpen';
  return SOURCE_STATUS_I18N_KEY[reason];
}

function formatMekaHubSourceLabel(source: MekaProviderHubSharedSource): string {
  const providerName = source.providerName?.trim() || '';
  const deviceName = source.hostDeviceName?.trim() || '';
  const ownerName = source.ownerName?.trim() || '';
  if (source.bindMode === 'own_device' || source.bindMode === 'local_self') {
    return [providerName, deviceName].filter(Boolean).join(' · ');
  }
  const includeOwner =
    Boolean(ownerName) &&
    (!deviceName || !deviceName.toLowerCase().includes(ownerName.toLowerCase()));
  return [providerName, includeOwner ? ownerName : null, deviceName].filter(Boolean).join(' · ');
}

function collectModelWireIds(
  model: MekaProviderHubSharedModel,
  supportedAgents: readonly MekaHubAgent[],
): string[] {
  const seen = new Set<string>();
  const wireIds: string[] = [];
  for (const agent of supportedAgents) {
    const wireId = model.agents[agent]?.wireModelId?.trim();
    if (!wireId || seen.has(wireId)) continue;
    seen.add(wireId);
    wireIds.push(wireId);
  }
  return wireIds;
}

function collectModelContextWindow(
  model: MekaProviderHubSharedModel,
  supportedAgents: readonly MekaHubAgent[],
): number | null {
  let maxWindow: number | null = null;
  for (const agent of supportedAgents) {
    const contextWindow = model.agents[agent]?.contextWindow;
    if (typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0) {
      maxWindow = maxWindow === null ? contextWindow : Math.max(maxWindow, contextWindow);
    }
  }
  return maxWindow;
}

interface SourceDiagnosticItem {
  source: MekaProviderHubSharedSource;
  statusKind: MekaHubSourceStatusKind;
  errorDetail: string | null;
}

export interface MekaProviderHubDetailSectionProps {
  catalog: MekaProviderHubCatalogSnapshot;
  refreshing: boolean;
  onRefresh: () => void | Promise<unknown>;
  localProviders?: readonly ProviderView[];
}

export function MekaProviderHubDetailSection({
  catalog,
  refreshing,
  onRefresh,
  localProviders,
}: MekaProviderHubDetailSectionProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const groupStatus = catalog.assignedGroup?.status ?? null;
  const deviceLinkStatus = useDeviceLinkConnectionStatus();
  const allDevices = useDeviceLinkDeviceList();
  const { devices: selectableDevices, loaded: selectableDevicesLoaded } = useSelectableDevices();
  const selfDeviceId = useCurrentAuthDeviceId();
  const mekaHubDeviceLink = useMemo(
    () =>
      buildMekaHubDeviceLinkContext({
        linkStatus: deviceLinkStatus.linkStatus,
        selectableDevices,
        selectableDevicesLoaded,
        allDevices,
        selfDeviceId: selfDeviceId ?? deviceLinkStatus.selfDeviceId,
      }),
    [
      deviceLinkStatus.linkStatus,
      deviceLinkStatus.selfDeviceId,
      selectableDevices,
      selectableDevicesLoaded,
      allDevices,
      selfDeviceId,
    ],
  );
  const currentOwner = useSyncExternalStore(subscribeOwner, getDataOwnerGeneration);
  const ownerKey = `${currentOwner?.dataOwnerId ?? ''}:${currentOwner?.generation ?? 0}`;
  const [expandedState, setExpandedState] = useState<{
    ownerKey: string;
    sourceIds: ReadonlySet<string>;
  }>(() => ({ ownerKey, sourceIds: EMPTY_EXPANDED_SOURCE_IDS }));
  const expandedSourceIds =
    expandedState.ownerKey === ownerKey ? expandedState.sourceIds : EMPTY_EXPANDED_SOURCE_IDS;
  const toggleSourceExpanded = (sourceId: string) => {
    setExpandedState((prev) => {
      const base = prev.ownerKey === ownerKey ? prev.sourceIds : EMPTY_EXPANDED_SOURCE_IDS;
      const next = new Set(base);
      if (next.has(sourceId)) next.delete(sourceId);
      else next.add(sourceId);
      return { ownerKey, sourceIds: next };
    });
  };
  const { quotaBySourceId, accountsBySourceId, nowMs } = useMekaHubSourceQuotas({
    catalog,
    enabled: true,
    localProviders,
    deviceLink: mekaHubDeviceLink,
  });

  const sourceQuotaCards = useMemo(() => {
    const rollup = summarizeMekaHubQuotas(
      catalog.sharedSources,
      quotaBySourceId,
      nowMs,
      groupStatus,
      mekaHubDeviceLink,
    );
    const resolvedBySourceId = new Map(rollup.sources.map((item) => [item.source.sourceId, item]));
    const cards: Array<{
      source: MekaProviderHubSharedSource;
      summary: MekaHubQuotaSummary;
      windows: readonly MekaHubResolvedQuotaWindow[];
    }> = [];
    for (const source of catalog.sharedSources) {
      if (source.sourceStatus === 'closed') continue;
      const summary = quotaBySourceId.get(source.sourceId) ?? source.quotaSummary ?? null;
      if (!summary) continue;
      if (summary.state === 'disabled') {
        if (
          evaluateMekaHubSharedSourceState(source, {
            groupStatus,
            deviceLink: mekaHubDeviceLink,
          }).kind !== 'ready'
        ) {
          continue;
        }
        cards.push({ source, summary, windows: [] });
        continue;
      }
      const resolved = resolvedBySourceId.get(source.sourceId);
      if (resolved && resolved.windows.length > 0) {
        cards.push({ source, summary, windows: resolved.windows });
      }
    }
    return cards;
  }, [catalog.sharedSources, groupStatus, mekaHubDeviceLink, nowMs, quotaBySourceId]);

  const diagnostics = useMemo<SourceDiagnosticItem[]>(() => {
    const items: SourceDiagnosticItem[] = [];
    for (const source of catalog.sharedSources) {
      const state = evaluateMekaHubSharedSourceState(source, {
        groupStatus,
        deviceLink: mekaHubDeviceLink,
      });
      const errorDetail = source.lastError?.trim() ? source.lastError.trim() : null;
      if (state.kind !== 'ready' || errorDetail !== null) {
        items.push({
          source,
          statusKind: state.kind,
          errorDetail,
        });
      }
    }
    return items;
  }, [catalog.sharedSources, groupStatus, mekaHubDeviceLink]);

  const flatModels = useMemo(() => {
    const visibleSources = catalog.sharedSources.filter((source) => source.sourceStatus !== 'closed');
    return visibleSources.flatMap((source) =>
      source.models
        .filter((model) => model.effectiveStatus !== 'closed')
        .map((model) => {
          const evaluation = evaluateMekaHubModelSelectable(source, model, {
            groupStatus,
            deviceLink: mekaHubDeviceLink,
          });
          const supportedAgents = ALL_MEKA_HUB_AGENTS.filter(
            (agent) => model.agents[agent] !== undefined,
          );
          const wireIds = collectModelWireIds(model, supportedAgents);
          const primaryWireId = wireIds[0] ?? model.modelKey;
          const brand = resolveMekaHubModelBrand({
            modelKey: model.modelKey,
            wireModelId: primaryWireId,
            displayName: model.displayName,
            providerName: source.providerName,
            resolvedAgent: supportedAgents[0] ?? null,
          });
          const localizedBrand = brand ? localizedBrandName(brand, t) : null;
          const contextWindow = collectModelContextWindow(model, supportedAgents);
          return {
            key: `${source.sourceId}::${model.modelKey}`,
            source,
            model,
            evaluation,
            wireIds,
            primaryWireId,
            brand,
            localizedBrand,
            contextWindow,
          };
        }),
    );
  }, [catalog.sharedSources, groupStatus, mekaHubDeviceLink, t]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredModels = useMemo(() => {
    if (!normalizedQuery) return flatModels;
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    return flatModels.filter((item) => {
      const haystack = [
        item.model.displayName,
        item.model.modelKey,
        ...item.wireIds,
        item.brand?.key,
        item.brand?.label,
        item.localizedBrand,
        item.source.providerName,
        item.source.ownerName,
        item.source.hostDeviceName,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [flatModels, normalizedQuery]);

  const readOnlyModels = useMemo<ReadOnlyProviderModel[]>(
    () =>
      filteredModels.map(
        ({ key, source, model, evaluation, primaryWireId, brand, contextWindow }) => {
          const subtitleParts = [
            primaryWireId,
            contextWindow !== null ? formatContextWindow(contextWindow) : null,
            formatMekaHubSourceLabel(source),
          ].filter((part): part is string => Boolean(part));

          let trailing: React.ReactNode = null;
          if (!evaluation.selectable) {
            trailing = (
              <span
                data-testid="meka-provider-hub-settings-model-status"
                className={cn(
                  'text-12',
                  isErrorSeverityModelBlockReason(evaluation.reasonKind)
                    ? 'text-[var(--error-fg)]'
                    : 'text-[var(--text-tertiary)]',
                )}
              >
                {t(settingsRowStatusI18nKey(evaluation.reasonKind))}
              </span>
            );
          } else {
            const modelQuota = resolveMekaHubModelQuota(quotaBySourceId.get(source.sourceId), {
              wireModelId: primaryWireId,
              modelKey: model.modelKey,
              displayName: model.displayName,
              isAcp: source.providerKind === 'plugin',
              nowMs,
            });
            if (modelQuota) {
              const compact = formatMekaHubQuotaCompactWindow(modelQuota.primary, nowMs, t);
              const titleText = modelQuota.windows
                .map((window) => formatMekaHubQuotaWindowLine(window, nowMs, t))
                .join(' · ');
              const muted = modelQuota.isExhausted || modelQuota.isShortTermLimited;
              trailing = (
                <span
                  data-testid="meka-provider-hub-settings-model-quota"
                  title={titleText}
                  className={cn(
                    'text-12 tabular-nums',
                    muted ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-secondary)]',
                  )}
                >
                  {compact.countdown}
                  {compact.percentage !== null ? (
                    <>
                      {' '}
                      <span
                        className={
                          muted
                            ? 'text-[var(--text-tertiary)]'
                            : QUOTA_TEXT_COLOR_CLASSES[modelQuota.severity]
                        }
                      >
                        {compact.percentage}
                      </span>
                    </>
                  ) : null}
                </span>
              );
            }
          }

          return {
            key,
            id: primaryWireId,
            name: model.displayName,
            icon: (
              <ModelIconMark
                providerId={brand?.logoKind ?? source.localProviderId}
                name={brand?.label ?? source.providerName}
                logoKind={brand?.logoKind}
                withMargin={false}
                colorClass="text-[var(--text-secondary)]"
              />
            ),
            subtitle: subtitleParts.join(' · '),
            trailing,
          };
        },
      ),
    [filteredModels, nowMs, quotaBySourceId, t],
  );

  const assignedGroup = catalog.assignedGroup;
  const catalogErrorText = catalog.error?.trim() ? catalog.error.trim() : null;
  const isUnassigned = assignedGroup === null && flatModels.length === 0;
  const modelsNote = isUnassigned
    ? t('newChat.modelSelector.mekaHub.unassignedGroupHint')
    : flatModels.length === 0
      ? t('settings.providers.mekaHub.emptyShared')
      : filteredModels.length === 0
        ? t('settings.providers.models.noResults')
        : null;
  const modelsNoteTestId = isUnassigned
    ? 'meka-provider-hub-unassigned-empty'
    : flatModels.length === 0
      ? 'meka-provider-hub-empty-shared'
      : filteredModels.length === 0
        ? 'meka-provider-hub-search-empty'
        : undefined;

  return (
    <div
      data-testid="meka-provider-hub-settings-section"
      className="flex min-h-0 flex-1 flex-col"
    >
      {assignedGroup?.status === 'paused' ? (
        <div
          role="status"
          data-testid="meka-provider-hub-settings-group-paused"
          className="shrink-0 border-t px-5 py-3 text-13 text-[var(--text-secondary)]"
          style={{ borderColor: 'var(--settings-theme-card-border)' }}
        >
          {t('settings.providers.mekaHub.diagPaused')}
        </div>
      ) : null}

      {catalogErrorText ? (
        <div
          role="alert"
          data-testid="meka-provider-hub-error-notice"
          className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-t px-5 py-3 text-12"
          style={{ borderColor: 'var(--settings-theme-card-border)' }}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangle
              size={14}
              aria-hidden
              className="mt-0.5 shrink-0 text-[var(--error-fg)]"
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-[var(--text-primary)]">
                {t('settings.providers.mekaHub.catalogError')}
              </span>
              <code
                data-testid="meka-provider-hub-error-detail"
                className="break-all font-mono text-11 text-[var(--error-fg)]"
              >
                {catalogErrorText}
              </code>
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={refreshing}
            disabled={refreshing}
            data-testid="meka-provider-hub-error-retry-button"
            onClick={() => void onRefresh()}
          >
            <RefreshCw size={12} aria-hidden />
            {t('settings.providers.mekaHub.retry')}
          </Button>
        </div>
      ) : null}

      {sourceQuotaCards.length > 0 ? (
        <div data-testid="meka-provider-hub-source-quotas" className="flex shrink-0 flex-col">
          {sourceQuotaCards.map(({ source, summary, windows }) => {
            const liveAccounts =
              summary.state === 'disabled' ? [] : (accountsBySourceId.get(source.sourceId) ?? []);
            const displayAccountCount =
              summary.state === 'disabled'
                ? null
                : liveAccounts.length > 1
                  ? liveAccounts.length
                  : summary.accountCount && summary.accountCount > 1
                    ? summary.accountCount
                    : null;
            const canExpandAccounts = summary.state !== 'disabled' && liveAccounts.length > 1;
            const isExpanded = canExpandAccounts && expandedSourceIds.has(source.sourceId);

            return (
              <div
                key={source.sourceId}
                data-testid="meka-provider-hub-source-quota-card"
                data-meka-hub-source-id={source.sourceId}
                className="shrink-0 border-t"
                style={{ borderColor: 'var(--settings-theme-card-border)' }}
              >
                <div className="flex items-center justify-between gap-2 px-5 pb-1 pt-3">
                  <span
                    className="min-w-0 truncate text-13 font-medium"
                    style={{ color: 'var(--settings-section-title)' }}
                  >
                    {formatMekaHubSourceLabel(source)}
                  </span>
                  {displayAccountCount !== null ? (
                    canExpandAccounts ? (
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        data-testid="meka-provider-hub-source-account-toggle"
                        onClick={() => toggleSourceExpanded(source.sourceId)}
                        className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-12 tabular-nums text-[var(--text-tertiary)] transition-colors hover:text-[var(--text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <span>
                          {t('providerGroup.member.accountCount', { count: displayAccountCount })}
                        </span>
                        <span
                          className={cn(
                            'inline-flex transition-transform duration-150',
                            isExpanded && 'rotate-90',
                          )}
                        >
                          <ChevronRight size={13} aria-hidden />
                        </span>
                      </button>
                    ) : (
                      <span
                        data-testid="meka-provider-hub-source-account-count"
                        className="shrink-0 text-12 tabular-nums text-[var(--text-tertiary)]"
                      >
                        {t('providerGroup.member.accountCount', { count: displayAccountCount })}
                      </span>
                    )
                  ) : null}
                </div>
                {summary.state === 'disabled' ? (
                  <p
                    data-testid="meka-provider-hub-source-quota-disabled"
                    className="px-5 pb-3 pt-1 text-12 text-[var(--text-tertiary)]"
                  >
                    {t('providerShare.insights.notShared')}
                  </p>
                ) : isExpanded ? (
                  <div
                    data-testid="meka-provider-hub-source-account-list"
                    className="space-y-2.5 px-5 pb-3 pt-1"
                  >
                    <p
                      data-testid="meka-provider-hub-source-account-group-note"
                      className="text-12 leading-[1.5] text-[var(--text-secondary)]"
                    >
                      {t('providerShare.insights.groupNote')}
                    </p>
                    {liveAccounts.map((account, accountIndex) => {
                      const resolvedAccountWindows = resolveMekaHubQuotaWindows(
                        account.windows,
                        nowMs,
                      );
                      return (
                        <div
                          key={accountIndex}
                          data-testid="meka-provider-hub-source-account-item"
                          className="overflow-hidden rounded-xl border border-[var(--settings-theme-card-border)] bg-[var(--settings-theme-card-bg)]"
                        >
                          <h4 className="px-4 pt-2.5 text-13 font-medium text-[var(--text-primary)]">
                            {t('providerShare.insights.account', { number: accountIndex + 1 })}
                          </h4>
                          {resolvedAccountWindows.length > 0 ? (
                            <QuotaHoverCard
                              variant="embedded"
                              hideIdentity
                              account={{
                                windows: resolvedAccountWindows.map((window, index) => ({
                                  key: `${source.sourceId}:${accountIndex}:${index}`,
                                  title: formatMekaHubQuotaWindowTitle(window, t),
                                  showRemaining: true,
                                  window: {
                                    utilization: window.usedPercent,
                                    resetsAt: window.resetsAtSec,
                                    severity: window.severity,
                                  },
                                  ...(window.windowMinutes
                                    ? { paceWindowMinutes: window.windowMinutes }
                                    : {}),
                                })),
                                ...(account.updatedAt && account.updatedAt > 0
                                  ? { updatedAt: account.updatedAt }
                                  : {}),
                              }}
                              nowMs={nowMs}
                            />
                          ) : (
                            <p
                              data-testid="meka-provider-hub-source-account-empty-status"
                              className="px-4 py-2.5 text-12 text-[var(--text-secondary)]"
                            >
                              {t(accountEmptyStatusI18nKey(account.state))}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="px-1 pb-2">
                    <QuotaHoverCard
                      variant="embedded"
                      hideIdentity
                      account={{
                        windows: windows.map((window, index) => ({
                          key: `${source.sourceId}:${index}`,
                          title: formatMekaHubQuotaWindowTitle(window, t),
                          showRemaining: true,
                          window: {
                            utilization: window.usedPercent,
                            resetsAt: window.resetsAtSec,
                            severity: window.severity,
                          },
                          ...(window.windowMinutes
                            ? { paceWindowMinutes: window.windowMinutes }
                            : {}),
                        })),
                        ...(summary.updatedAt > 0 ? { updatedAt: summary.updatedAt } : {}),
                      }}
                      nowMs={nowMs}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      {diagnostics.length > 0 ? (
        <div
          role="status"
          data-testid="meka-provider-hub-source-diagnostics"
          className="flex shrink-0 flex-col gap-2 border-t px-5 py-3 text-12"
          style={{ borderColor: 'var(--settings-theme-card-border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-13 font-medium text-[var(--text-primary)]">
              <AlertTriangle size={13} aria-hidden className="shrink-0 text-[var(--error-fg)]" />
              <span>{t('settings.providers.mekaHub.diagnosticsTitle')}</span>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={refreshing}
              disabled={refreshing}
              data-testid="meka-provider-hub-diagnostics-retry-button"
              onClick={() => void onRefresh()}
            >
              <RefreshCw size={12} aria-hidden />
              {t('settings.providers.mekaHub.retry')}
            </Button>
          </div>
          <div className="flex flex-col divide-y divide-[var(--settings-theme-card-border)]">
            {diagnostics.map(({ source, statusKind, errorDetail }) => (
              <div
                key={source.sourceId}
                data-testid="meka-provider-hub-source-diagnostic-item"
                className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-medium text-[var(--text-primary)]">
                    {formatMekaHubSourceLabel(source)}
                  </span>
                  <span
                    data-testid="meka-provider-hub-source-diagnostic-status"
                    className={cn(
                      'shrink-0 text-12',
                      errorDetail || isErrorSeveritySourceStatus(statusKind)
                        ? 'text-[var(--error-fg)]'
                        : 'text-[var(--text-tertiary)]',
                    )}
                  >
                    {t(SOURCE_STATUS_I18N_KEY[statusKind])}
                  </span>
                </div>
                <span className="text-12 text-[var(--text-secondary)]">
                  {t(SOURCE_DIAGNOSTIC_I18N_KEY[statusKind])}
                </span>
                {errorDetail ? (
                  <code
                    data-testid="meka-provider-hub-source-diagnostic-error"
                    className="break-all font-mono text-11 text-[var(--error-fg)]"
                  >
                    {errorDetail}
                  </code>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <ReadOnlyProviderModelSection
        title={t('settings.providers.remote.modelsTitle')}
        models={readOnlyModels}
        note={modelsNote}
        noteTestId={modelsNoteTestId}
        toolbar={
          flatModels.length > 0 ? (
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder={t('settings.providers.models.search')}
              aria-label={t('settings.providers.models.search')}
              data-testid="meka-provider-hub-search-input"
            />
          ) : undefined
        }
        onRefresh={() => void onRefresh()}
        refreshing={refreshing}
        refreshButtonTestId="meka-provider-hub-refresh-button"
        testId="meka-provider-hub-settings-model-list"
      />
    </div>
  );
}
