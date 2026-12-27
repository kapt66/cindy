import { useMemo, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatContextWindow, type ProviderView } from '@cindy/model-providers';
import type {
  MekaHubAgent,
  MekaHubQuotaSummary,
  MekaProviderHubCatalogSnapshot,
  MekaProviderHubSharedModel,
  MekaProviderHubSharedSource,
} from '../../../shared/mekaProviderHub';
import { ModelIconMark } from '@/components/new-chat/ModelIconMark';
import { QUOTA_TEXT_COLOR_CLASSES, QuotaBar } from '@/components/status/QuotaBar';
import {
  formatQuotaResetAt,
  formatQuotaResetCountdown,
} from '@/components/status/usageCardModel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import {
  formatMekaHubQuotaCompactWindow,
  formatMekaHubQuotaWindowLine,
  formatMekaHubQuotaWindowTitle,
  resolveMekaHubModelQuota,
  summarizeMekaHubQuotas,
  useMekaHubSourceQuotas,
  type MekaHubResolvedQuotaWindow,
} from '@/hooks/useMekaHubSourceQuotas';
import { localizedBrandName } from '@/lib/modelDisplayNames';
import { cn } from '@/lib/utils';
import {
  ALL_MEKA_HUB_AGENTS,
  evaluateMekaHubModelSelectable,
  evaluateMekaHubSharedSourceState,
  resolveMekaHubModelBrand,
  type MekaHubModelBlockReason,
  type MekaHubSourceStatusKind,
} from '@/lib/mekaProviderHubModel';

const BUILTIN_AGENT_LABELS: Record<Exclude<MekaHubAgent, 'acp'>, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  pi: 'Pi',
};

const EFFORT_ORDER: readonly string[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
];

const SOURCE_STATUS_I18N_KEY: Record<MekaHubSourceStatusKind, string> = {
  ready: 'newChat.modelSelector.mekaHub.statusReady',
  pairing: 'newChat.modelSelector.mekaHub.statusPairing',
  paused: 'newChat.modelSelector.mekaHub.statusPaused',
  offline: 'newChat.modelSelector.mekaHub.statusOffline',
  manual_conflict: 'newChat.modelSelector.mekaHub.statusManualConflict',
  local_workspace_only: 'newChat.modelSelector.mekaHub.statusLocalOnly',
  closed: 'newChat.modelSelector.mekaHub.statusClosed',
};

const SOURCE_DIAGNOSTIC_I18N_KEY: Record<MekaHubSourceStatusKind, string> = {
  ready: 'settings.providers.mekaHub.diagErrorOnly',
  pairing: 'settings.providers.mekaHub.diagPairing',
  paused: 'settings.providers.mekaHub.diagPaused',
  offline: 'settings.providers.mekaHub.diagOffline',
  manual_conflict: 'settings.providers.mekaHub.diagManualConflict',
  local_workspace_only: 'newChat.modelSelector.mekaHub.localWorkspaceOnlyHint',
  closed: 'settings.providers.mekaHub.diagClosed',
};

function settingsRowStatusI18nKey(reason: MekaHubModelBlockReason): string {
  if (reason === 'model_paused') return 'newChat.modelSelector.mekaHub.statusPaused';
  if (reason === 'model_closed') return 'newChat.modelSelector.mekaHub.statusClosed';
  if (reason === 'ready') return 'settings.providers.mekaHub.modelOpen';
  return SOURCE_STATUS_I18N_KEY[reason];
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

function collectModelEfforts(
  model: MekaProviderHubSharedModel,
  supportedAgents: readonly MekaHubAgent[],
): string[] {
  const found = new Set<string>();
  for (const agent of supportedAgents) {
    const efforts = model.agents[agent]?.efforts;
    if (!efforts?.length) continue;
    for (const effort of efforts) {
      const normalized = effort.trim();
      if (normalized) found.add(normalized);
    }
  }
  if (found.size === 0) return [];
  const ordered = EFFORT_ORDER.filter((level) => found.has(level));
  const extras = [...found].filter((level) => !EFFORT_ORDER.includes(level));
  return [...ordered, ...extras];
}

interface SourceDiagnosticItem {
  source: MekaProviderHubSharedSource;
  statusKind: MekaHubSourceStatusKind;
  errorDetail: string | null;
}

interface SourceQuotaCardItem {
  source: MekaProviderHubSharedSource;
  summary: MekaHubQuotaSummary;
  windows: readonly MekaHubResolvedQuotaWindow[];
}

export function MekaProviderHubDetailSection({
  catalog,
  refreshing,
  onRefresh,
  localProviders,
  remoteGroups,
}: {
  catalog: MekaProviderHubCatalogSnapshot;
  refreshing: boolean;
  onRefresh: () => void | Promise<unknown>;
  localProviders?: readonly ProviderView[];
  remoteGroups?: readonly { deviceId: string; providers: readonly ProviderView[] }[];
}) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const groupStatus = catalog.assignedGroup?.status ?? null;
  const { quotaBySourceId, nowMs } = useMekaHubSourceQuotas({
    catalog,
    enabled: true,
    localProviders,
    remoteGroups,
  });

  const sourceQuotaCards = useMemo<SourceQuotaCardItem[]>(() => {
    const rollup = summarizeMekaHubQuotas(
      catalog.sharedSources,
      quotaBySourceId,
      nowMs,
      groupStatus,
    );
    const rollupBySourceId = new Map(rollup.sources.map((item) => [item.source.sourceId, item]));
    const cards: SourceQuotaCardItem[] = [];
    const seen = new Set<string>();
    for (const source of catalog.sharedSources) {
      if (seen.has(source.sourceId)) continue;
      seen.add(source.sourceId);
      if (evaluateMekaHubSharedSourceState(source, { groupStatus }).kind !== 'ready') {
        continue;
      }
      const summary = quotaBySourceId.get(source.sourceId);
      if (!summary) continue;
      if (summary.state === 'disabled') {
        cards.push({ source, summary, windows: [] });
        continue;
      }
      const resolved = rollupBySourceId.get(source.sourceId);
      if (resolved && resolved.windows.length > 0) {
        cards.push({ source, summary, windows: resolved.windows });
      }
    }
    return cards;
  }, [catalog.sharedSources, groupStatus, nowMs, quotaBySourceId]);

  const sourceSummary = useMemo(() => {
    let onlineCount = 0;
    let pausedCount = 0;
    let issueCount = 0;
    const diagnostics: SourceDiagnosticItem[] = [];

    for (const source of catalog.sharedSources) {
      const state = evaluateMekaHubSharedSourceState(source, { groupStatus });
      const errorDetail = source.lastError?.trim() ? source.lastError.trim() : null;
      if (state.kind === 'ready' && !errorDetail) {
        onlineCount += 1;
      } else if (state.kind === 'paused' && !errorDetail) {
        pausedCount += 1;
      } else {
        issueCount += 1;
      }

      if (state.kind !== 'ready' || errorDetail !== null) {
        diagnostics.push({
          source,
          statusKind: state.kind,
          errorDetail,
        });
      }
    }

    return {
      totalCount: catalog.sharedSources.length,
      onlineCount,
      pausedCount,
      issueCount,
      diagnostics,
    };
  }, [catalog.sharedSources, groupStatus]);

  const flatModels = useMemo(() => {
    const visibleSources = catalog.sharedSources.filter((source) => source.sourceStatus !== 'closed');
    return visibleSources.flatMap((source) =>
      source.models
        .filter((model) => model.effectiveStatus !== 'closed')
        .map((model) => {
          const evaluation = evaluateMekaHubModelSelectable(source, model, { groupStatus });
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
          const efforts = collectModelEfforts(model, supportedAgents);
          return {
            key: `${source.sourceId}::${model.modelKey}`,
            source,
            model,
            evaluation,
            supportedAgents,
            wireIds,
            brand,
            localizedBrand,
            contextWindow,
            efforts,
          };
        }),
    );
  }, [catalog.sharedSources, groupStatus, t]);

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

  const assignedGroup = catalog.assignedGroup;
  const catalogErrorText = catalog.error?.trim() ? catalog.error.trim() : null;
  const isUnassigned = assignedGroup === null && flatModels.length === 0;

  return (
    <div
      data-testid="meka-provider-hub-settings-section"
      className="flex shrink-0 flex-col gap-3 border-t px-5 py-4"
      style={{ borderColor: 'var(--settings-theme-card-border)' }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <h3 className="text-13 font-semibold text-[var(--text-primary)]">
              {assignedGroup
                ? t('newChat.modelSelector.mekaHub.assignedGroupLabel', {
                    name: assignedGroup.name,
                  })
                : t('settings.providers.mekaHub.sharedTitle')}
            </h3>
            {assignedGroup?.status === 'paused' ? (
              <Badge
                tone="outline"
                size="xs"
                data-testid="meka-provider-hub-settings-group-paused"
              >
                {t('newChat.modelSelector.mekaHub.statusPaused')}
              </Badge>
            ) : null}
          </div>
          <p className="text-12 text-[var(--text-secondary)]">
            {t('settings.providers.mekaHub.sharedDesc')}
          </p>
          {sourceSummary.totalCount > 0 ? (
            <div
              data-testid="meka-provider-hub-source-summary"
              className="flex flex-wrap items-center gap-1.5 pt-0.5"
            >
              {sourceSummary.onlineCount > 0 ? (
                <Badge tone="neutral" size="xs" className="tabular-nums">
                  <span
                    aria-hidden="true"
                    className="mr-1 h-1.5 w-1.5 rounded-full bg-[var(--remote-status-ready)]"
                  />
                  {t('settings.providers.mekaHub.summaryOnline', {
                    count: sourceSummary.onlineCount,
                  })}
                </Badge>
              ) : null}
              {sourceSummary.pausedCount > 0 ? (
                <Badge tone="outline" size="xs" className="tabular-nums">
                  {t('settings.providers.mekaHub.summaryPaused', {
                    count: sourceSummary.pausedCount,
                  })}
                </Badge>
              ) : null}
              {sourceSummary.issueCount > 0 ? (
                <Badge
                  tone="outline"
                  size="xs"
                  className="border-[var(--error-border)] text-[var(--error-fg)] tabular-nums"
                >
                  {t('settings.providers.mekaHub.summaryIssue', {
                    count: sourceSummary.issueCount,
                  })}
                </Badge>
              ) : null}
              <span className="text-11 text-[var(--text-tertiary)] tabular-nums">
                {t('settings.providers.models.modelCount', { count: flatModels.length })}
              </span>
            </div>
          ) : null}
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={refreshing}
          disabled={refreshing}
          data-testid="meka-provider-hub-refresh-button"
          onClick={() => void onRefresh()}
        >
          <RefreshCw size={13} aria-hidden />
          {t('settings.providers.mekaHub.refreshCatalog')}
        </Button>
      </div>

      {sourceQuotaCards.length > 0 ? (
        <div
          data-testid="meka-provider-hub-source-quotas"
          className="flex flex-col gap-2 rounded-lg border px-3 py-2.5 text-12"
          style={{ borderColor: 'var(--settings-theme-card-border)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-[var(--text-primary)]">
              {t('providerShare.insights.quotaTitle')}
            </span>
          </div>
          <div className="flex flex-col gap-2">
            {sourceQuotaCards.map(({ source, summary, windows }) => {
              const updatedText =
                summary.state === 'available' && summary.updatedAt > 0
                  ? formatQuotaResetAt(
                      summary.updatedAt / 1000,
                      nowMs,
                      i18n?.resolvedLanguage ?? i18n?.language,
                    )
                  : null;
              return (
                <div
                  key={source.sourceId}
                  data-testid="meka-provider-hub-source-quota-card"
                  data-meka-hub-source-id={source.sourceId}
                  className="flex flex-col gap-1.5 rounded-md border px-2.5 py-2"
                  style={{ borderColor: 'var(--settings-theme-card-border)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {[source.providerName, source.ownerName, source.hostDeviceName]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {updatedText ? (
                      <span className="text-11 text-[var(--text-tertiary)] tabular-nums">
                        {t('providerShare.insights.updated', { time: updatedText })}
                      </span>
                    ) : null}
                  </div>
                  {summary.state === 'disabled' ? (
                    <span
                      data-testid="meka-provider-hub-source-quota-disabled"
                      className="text-11 text-[var(--text-tertiary)]"
                    >
                      {t('providerShare.insights.notShared')}
                    </span>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      {windows.map((window, index) => {
                        const title = formatMekaHubQuotaWindowTitle(window, t);
                        const resetText = formatQuotaResetCountdown(window.resetsAtSec, nowMs, t);
                        const percentText = window.resetPending
                          ? t('quotaCard.resetPending')
                          : window.isExhausted
                            ? t('quotaCard.exhausted')
                            : t('quotaCard.remainingPercent', {
                                percent: window.remainingPercent,
                              });
                        return (
                          <div
                            key={`${source.sourceId}:${index}`}
                            className="flex flex-col gap-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1.5 text-11">
                              <span className="truncate text-[var(--text-secondary)]">
                                {title}
                              </span>
                              <span className="flex items-center gap-1.5 tabular-nums">
                                <span
                                  className={cn(
                                    window.isExhausted
                                      ? 'text-[var(--text-tertiary)]'
                                      : QUOTA_TEXT_COLOR_CLASSES[window.severity] ??
                                          'text-[var(--text-primary)]',
                                  )}
                                >
                                  {percentText}
                                </span>
                                {resetText ? (
                                  <span className="text-[var(--text-tertiary)]">
                                    · {resetText}
                                  </span>
                                ) : null}
                              </span>
                            </div>
                            <QuotaBar
                              usedPercent={window.usedPercent}
                              showRemaining
                              severity={window.severity}
                              ariaLabel={title}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {catalogErrorText ? (
        <div
          role="alert"
          data-testid="meka-provider-hub-error-notice"
          className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-[var(--error-border)] bg-[var(--error-bg)] px-3 py-2.5 text-12"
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

      {sourceSummary.diagnostics.length > 0 ? (
        <div
          role="status"
          data-testid="meka-provider-hub-source-diagnostics"
          className="flex flex-col gap-2 rounded-lg border px-3 py-2.5 text-12"
          style={{ borderColor: 'var(--settings-theme-card-border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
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
          <div className="flex flex-col gap-1.5">
            {sourceSummary.diagnostics.map(({ source, statusKind, errorDetail }) => (
              <div
                key={source.sourceId}
                data-testid="meka-provider-hub-source-diagnostic-item"
                className="flex flex-col gap-0.5 rounded-md border px-2.5 py-1.5"
                style={{ borderColor: 'var(--settings-theme-card-border)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {source.providerName} · {source.ownerName} · {source.hostDeviceName}
                  </span>
                  <Badge
                    tone="outline"
                    size="xs"
                    className={
                      errorDetail || statusKind === 'offline' || statusKind === 'manual_conflict'
                        ? 'border-[var(--error-border)] text-[var(--error-fg)]'
                        : undefined
                    }
                  >
                    {t(SOURCE_STATUS_I18N_KEY[statusKind])}
                  </Badge>
                </div>
                <span className="text-11 text-[var(--text-secondary)]">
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

      {flatModels.length > 0 ? (
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder={t('settings.providers.models.search')}
          aria-label={t('settings.providers.models.search')}
          data-testid="meka-provider-hub-search-input"
        />
      ) : null}

      {isUnassigned ? (
        <p
          data-testid="meka-provider-hub-unassigned-empty"
          className="text-12 text-[var(--text-tertiary)]"
        >
          {t('newChat.modelSelector.mekaHub.unassignedGroupHint')}
        </p>
      ) : flatModels.length === 0 ? (
        <p
          data-testid="meka-provider-hub-empty-shared"
          className="text-12 text-[var(--text-tertiary)]"
        >
          {t('settings.providers.mekaHub.emptyShared')}
        </p>
      ) : filteredModels.length === 0 ? (
        <p
          data-testid="meka-provider-hub-search-empty"
          className="text-12 text-[var(--text-tertiary)]"
        >
          {t('settings.providers.models.noResults')}
        </p>
      ) : (
        <div
          data-testid="meka-provider-hub-settings-model-list"
          className="flex flex-col gap-1.5"
        >
          {filteredModels.map(
            ({
              key,
              source,
              model,
              evaluation,
              supportedAgents,
              wireIds,
              brand,
              contextWindow,
              efforts,
            }) => (
              <div
                key={key}
                data-testid="meka-provider-hub-settings-model"
                data-meka-hub-source-id={source.sourceId}
                className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-12"
                style={{ borderColor: 'var(--settings-theme-card-border)' }}
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <div className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
                    <ModelIconMark
                      providerId={brand?.logoKind ?? source.localProviderId}
                      name={brand?.label ?? source.providerName}
                      logoKind={brand?.logoKind}
                      withMargin={false}
                      colorClass="text-[var(--text-secondary)]"
                    />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {model.displayName}
                      </span>
                      {source.providerKind === 'plugin' ? (
                        <Badge
                          tone="outline"
                          size="xs"
                          data-testid="meka-provider-hub-settings-plugin-badge"
                        >
                          {t('settings.providers.mekaHub.pluginKindBadge')}
                        </Badge>
                      ) : null}
                      {supportedAgents.map((agent) => (
                        <Badge key={agent} tone="outline" size="xs">
                          {agent === 'acp'
                            ? source.providerName || t('newChat.modelSelector.mekaHub.engineAcp')
                            : BUILTIN_AGENT_LABELS[agent]}
                        </Badge>
                      ))}
                      {contextWindow !== null ? (
                        <Badge
                          tone="neutral"
                          size="xs"
                          className="tabular-nums"
                          data-testid="meka-provider-hub-settings-model-context"
                        >
                          {formatContextWindow(contextWindow)}
                        </Badge>
                      ) : null}
                    </div>
                    {wireIds.length > 0 ? (
                      <code
                        data-testid="meka-provider-hub-settings-model-wire-id"
                        className="truncate font-mono text-11 text-[var(--text-tertiary)]"
                      >
                        {wireIds.join(' · ')}
                      </code>
                    ) : null}
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-11 text-[var(--text-tertiary)]">
                      <span className="truncate">
                        {source.ownerName} · {source.providerName} · {source.hostDeviceName}
                      </span>
                      {efforts.length > 0 ? (
                        <span
                          data-testid="meka-provider-hub-settings-model-efforts"
                          className="truncate text-[var(--text-secondary)]"
                        >
                          {t('newChat.modelSelector.effortLabel')}:{' '}
                          {efforts
                            .map((effort) => t(`effortLevels.${effort}`, { defaultValue: effort }))
                            .join(' / ')}
                        </span>
                      ) : null}
                      {(() => {
                        if (!evaluation.selectable) return null;
                        const modelQuota = resolveMekaHubModelQuota(
                          quotaBySourceId.get(source.sourceId),
                          {
                            wireModelId: wireIds[0] ?? model.modelKey,
                            modelKey: model.modelKey,
                            displayName: model.displayName,
                            isAcp: source.providerKind === 'plugin',
                            nowMs,
                          },
                        );
                        if (!modelQuota) return null;
                        const compact = formatMekaHubQuotaCompactWindow(
                          modelQuota.primary,
                          nowMs,
                          t,
                        );
                        const titleText = modelQuota.windows
                          .map((window) => formatMekaHubQuotaWindowLine(window, nowMs, t))
                          .join(' · ');
                        const muted = modelQuota.isExhausted || modelQuota.isShortTermLimited;
                        return (
                          <span
                            data-testid="meka-provider-hub-settings-model-quota"
                            title={titleText}
                            className={cn(
                              'truncate tabular-nums',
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
                      })()}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor: evaluation.selectable
                        ? 'var(--remote-status-ready)'
                        : 'var(--border-default)',
                    }}
                  />
                  <Badge
                    tone={evaluation.selectable ? 'neutral' : 'outline'}
                    size="xs"
                    data-testid="meka-provider-hub-settings-model-status"
                  >
                    {t(settingsRowStatusI18nKey(evaluation.reasonKind))}
                  </Badge>
                </div>
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}
