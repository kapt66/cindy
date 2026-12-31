import { useByokGroupQuota } from './useByokGroupQuota';
import { getGroupedUpstreamAccess, upstreamApplicationForModel, UpstreamApplicationGuide, upstreamPluginPreparation, useUpstreamApplicationDialog } from './UpstreamApplicationGuide';
import { useRemoteModelFavorites, type FavoriteStore } from '@/state/useRemoteModelFavorites';
import type { ControlledModelFavoriteSource } from '../../../shared/controlledModelCatalog';
import {
  parseProviderShareFavoriteSource,
  providerShareFavoriteRegionsOf,
  useProviderShareFavoriteKeysByDevice,
  useProviderShareFavorites,
  useProviderShareFavoriteSources,
} from '@/state/providerShareFavorites';
import {
  agentDeviceFavoriteSource,
  PLUGIN_ENGINE_FAVORITE_WIRE_AGENT,
} from '@cindy/device-link';
import {
  findPluginEngineForDisplay,
  boundByokPluginEffort,
  isPluginEngineSelectable,
  isPureHostRoutedPluginEngine,
  isSamePluginEngineChoice,
  isUnavailableLocalPluginEngine,
  matchingHostRoutedPluginHarnesses,
  PLUGIN_ENGINE_DEFAULT_MODEL,
  resolveHostRoutedPluginHarnessModelId,
  resolvePluginEngineEffort,
  type PluginEngineChoice,
} from '@/lib/pluginEngineSelection';
import { type PluginEngineEffort, isPluginEngineEffort, pluginEngineHostProviderIdFromProviderId, pluginEngineHostRoutedProviderId } from '../../../shared/pluginEngines';
import {
  boundByokEngineMessage,
  boundByokUnavailableKey,
  BoundByokPluginSettingsButton,
  findUnavailableBoundByokEngine,
} from '@/components/BoundByokEngineDetails';
import {
  isPluginEngineFavoriteActive,
  matchesPluginEngineFavoriteQuery,
  pluginEngineFavoriteConfig,
  pluginEngineFavoriteProviderId,
  resolvePluginEngineFavorite,
  type ResolvedPluginEngineFavorite,
} from '@/lib/pluginEngineFavorites';
import {
  activePluginEngineModelId,
  matchPluginEngineRows,
  PluginEngineFavoriteRow,
  PluginEngineModelConfig,
  PluginEnginesSection,
  usePluginEngineChoiceLabel,
  usePluginEngineEffortLabel,
  usePluginEngineModelLabel,
  type PluginEngineFavoritesController,
  type PluginEnginesPickerProps,
} from './PluginEnginesSection';
import {
  agentDeviceOfFavorite,
  LOCAL_MODEL_FAVORITE_STORE,
  useAgentDeviceFavorites,
} from '@/state/agentDeviceFavorites';
import {
  ensureProviderShareReceivedStarted,
  requestProviderShareFavoriteRegions,
} from '@/features/provider-share/providerShareStore';
import { toast } from '@/lib/toast';
import { localizedBrandName, localizedModelName, matchesModelName, modelBrand } from '@/lib/modelDisplayNames';
import { localizedModelDescription } from '@/lib/modelDescriptions';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { favoritesSyncFailureI18nKey } from './favoritesSyncFailure';
import { mekaFavoriteHasCandidate, type MekaPickerContains } from '@/lib/mekaModelAllowlist';
import { MEKA_MANAGED_MODEL_PROVIDER_ID } from '../../../shared/meka-model-supply-action';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaHubAgent,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedModel,
  type MekaProviderHubSharedSource,
} from '../../../shared/mekaProviderHub';
import {
  clearMekaHubSelectionOrigin,
  isSelectionOwnedByMekaHub,
  markSelectedFromMekaHub,
  useMekaHubSelectionOrigin,
} from '@/hooks/useMekaProviderHubCatalog';
import {
  formatMekaHubQuotaCompactWindow,
  formatMekaHubQuotaWindowLine,
  resolveMekaHubModelQuota,
  summarizeMekaHubQuotas,
  useMekaHubSourceQuotas,
  type MekaHubQuotasRollup,
  type ResolvedMekaHubModelQuota,
} from '@/hooks/useMekaHubSourceQuotas';
import { QUOTA_TEXT_COLOR_CLASSES } from '@/components/status/QuotaBar';
import { Tip } from '@/components/ui/tooltip';
import {
  collectMekaHubBrandsFromProjectedRows,
  disambiguateMekaHubSources,
  encodeMekaHubRecentProviderId,
  formatMekaHubFullSourceLabel,
  isBuiltinMekaHubAgent,
  isManagedByMekaHub,
  isMekaHubProjectedRowSelected,
  matchesMekaHubProjectedRowQuery,
  matchStoredCopyToMekaHubRow,
  mekaHubBlockReasonI18nKey,
  projectMekaHubRows,
  type MekaHubCollectionSelection,
  type MekaHubDeviceLinkContext,
  type MekaHubProjectedRow,
  type MekaHubTargetContext,
} from '@/lib/mekaProviderHubModel';
import { Badge } from '@/components/ui/badge';
import { Check, ChevronRight, History, LayoutGrid, Loader2, Sparkles, Star, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useInitialPaint } from '@/hooks/useInitialPaint';
import { SearchInput } from '@/components/ui/search-input';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

import {
  unifiedModelEntries,
  unifiedModelKeyId,
  isModelSelectableForNewRoute,
  type CatalogModel,
  type ProviderView,
  type UnifiedModelEntry,
} from '@cindy/model-providers';

import type { AgentKind } from '@/hooks/useAgentCapabilities';
import { cn } from '@/lib/utils';
import { modelPriceDiscountLabelValues, type ModelPricePresentation } from '@/lib/modelPriceFormat';
import type { Effort } from '@/lib/userPreferences.types';
import {
  clearModelEngineOverride,
  getModelEngineOverride,
  setModelEngineOverride,
  useModelEnginePrefsVersion,
} from '@/state/modelEnginePrefs';
import { modelConfigCopyIdentity, type ModelConfigCopy } from '@/state/modelConfigCopy';
import { useModelFavorites, type ModelFavoriteItem } from '@/state/modelFavorites';
import { useProviderModelMemoryVersion } from '@/state/providerModelMemory';
import {
  agentDeviceModelMemoryAccessors,
  useAgentDeviceModelMemoryVersion,
} from '@/state/agentDeviceModelMemory';
import { recordRecentModel, useRecentModels, type RecentModelItem } from '@/state/recentModels';

import { flashScrollbar } from '@/lib/scrollbarAutoHide';
import { stopWheelPropagation } from '@/lib/stopWheelPropagation';
import { MORPH_CONTENT_RESIZE_EVENT } from '@/components/ui/morph-popover';

import { isProviderShareAgentDeviceId } from '../../../shared/providerShare';

import { ModelConfigFlyout, type ModelConfigFlyoutState } from './ModelConfigFlyout';
import type { ModelMemoryAccessors } from './ModelSelector';
import type { ModelPickerPreferenceStore } from './modelPickerPreferences';
import { ProviderRailMark, UnifiedFlyoutHost } from './UnifiedFlyoutHost';
import { PluginEngineIcon } from '@/components/icons/PluginEngineIcon';
import { RouteSourceMark } from '@/components/icons/RouteSourceMark';
import { PickerSubTabs, type PickerSubTab } from './PickerSubTabs';
import { isSourceRouteProviderId } from '@/features/model-groups/sourceRouteProviders';
import { EffortQuickMenu, EffortQuickMenuPopover } from './EffortQuickMenu';
import { useEffortQuickMenuState, type EffortScrubOutcome } from './useEffortScrubGesture';
import { UnifiedModelRail } from './UnifiedModelRail';
import {
  useUnifiedRowActions,
  withOptimisticConfig,
  type UnifiedOptimisticConfig,
} from './useUnifiedRowActions';
import { useUnifiedModelWindow } from './useUnifiedModelWindow';
import { UnifiedModelRow } from './UnifiedModelRow';
import {
  UnifiedQuickConfigFooter,
  type UnifiedQuickConfigLeading,
} from './UnifiedQuickConfigFooter';
import { currentFocusedRow } from '@/components/ui/dropdown-menu-highlight';
import {
  COMPOSER_MENU_ROW,
  MenuHighlightLayer,
  menuPanelAttrs,
  menuRowAttrs,
  useMenuPanel,
  withMenuLabels,
} from '@/components/ui/menu-row';
import { ModelSourceUsageProvider, type PickerBalanceSource } from './ModelSourceDetails';
import { PluginAccountPreviewProvider, type PluginAccountPreviewTarget } from './ModelPickerAccount';
import { useOptionalAuthDeviceId } from '@/contexts/AuthContext';
import { ModelPoolQuotaSummary } from './ModelPoolQuota';
import type { ProviderGroupUsageOf, ProviderUsageScope } from './useProviderWeeklyQuota';
import {
  agentKindOfEngine,
  anchorKey,
  favoriteMatchesSelection,
  engineOfAgentKind,
  entryMatchesModelId,
  entryWireIds, entryModelIds, readEntryPreference,
  buildUnifiedListSections,
  buildUnifiedRail,
  computeSelectedRowScrollTop,
  enginePreferenceModelIds,
  priceTierOf,
  railItemKey,
  resolveFavoriteRowConfig,
  resolveUnifiedRowConfig,
  resolveStoredModelEntry,
  sameAnchor,
  unavailableFavoriteEntry,
  withRemoteModelGroupRailItems,
  withRemotePluginEngineRailItems,
  type DeviceModelGroupsRailTab,
  type ForeignFavoriteRow,
  type UnifiedAnchor,
  type UnifiedListRow,
  type UnifiedListSection,
  type BuiltInUnifiedListRow,
  type BoundPluginDisplayEntry,
  type ModelDisplayEntry,
  type UnifiedEngine,
  type PluginEngineRailTab,
  type UnifiedRailFilter,
  type UnifiedRailItem,
  type UnifiedRowConfig,
} from './unifiedModelSelection';

const FAVORITE_FEEDBACK_MS = 700;
const RAIL_ALL: UnifiedRailFilter = { kind: 'all' };
const BRAND_ALL = ':all';
const ALL_CELL_KEY = 'all';
const ALL_SUB_ALL = ':all';
const ALL_SUB_RECENT = ':recent';
const ALL_SUB_FAVORITES = ':favorites';
const ROUTE_CELL: UnifiedRailFilter = { kind: 'model-groups' };
const ROUTE_CELL_KEY = 'model-groups';
const ROUTE_ALL = ':all';
const ROUTE_GROUPS = ':groups';
const MODEL_BRAND_TABS_FROM = 3;
const MEKA_HUB_BRAND_TABS_MIN_ROWS = 10;
const EMPTY_MEKA_HUB_CATALOG = createEmptyMekaProviderHubCatalogSnapshot();
const noop = (): void => {};

function MekaHubRowSourceDetails({
  label,
  tooltipLabel,
  quota,
  nowMs,
  narrowLayout,
}: {
  label: string;
  tooltipLabel?: string;
  quota: ResolvedMekaHubModelQuota | null;
  nowMs: number;
  narrowLayout: boolean;
}) {
  const { t } = useTranslation();
  const compact = quota ? formatMekaHubQuotaCompactWindow(quota.primary, nowMs, t) : null;
  const detailLines = quota
    ? quota.windows.map((window) => formatMekaHubQuotaWindowLine(window, nowMs, t))
    : [];
  const accountCountLabel =
    quota?.accountCount && quota.accountCount > 1
      ? t('providerGroup.member.accountCount', { count: quota.accountCount })
      : null;
  const titleParts = [
    tooltipLabel ?? label,
    ...(accountCountLabel ? [accountCountLabel] : []),
    ...detailLines,
  ];
  const titleText = titleParts.join(' · ');
  const exhaustedOrLimited = Boolean(quota && (quota.isExhausted || quota.isShortTermLimited));
  const percentColorClass = quota
    ? exhaustedOrLimited
      ? 'text-[var(--text-tertiary)]'
      : QUOTA_TEXT_COLOR_CLASSES[quota.severity]
    : undefined;
  return (
    <div
      data-model-source-details
      data-meka-hub-quota-percent={quota && !quota.resetPending ? String(quota.remainingPercent) : undefined}
      title={titleText}
      className={cn(
        'flex w-0 min-w-full items-center gap-1 whitespace-nowrap pl-[26px] pt-px text-12 font-normal leading-[1.4] text-[var(--text-secondary)]',
        narrowLayout && 'w-auto min-w-0 shrink pl-0 pt-0',
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
      {compact ? (
        <>
          <span aria-hidden className="shrink-0">
            ·
          </span>
          <span
            data-meka-hub-row-quota
            className={cn(
              'shrink-0 tabular-nums',
              exhaustedOrLimited ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-secondary)]',
            )}
          >
            {compact.countdown}
            {compact.percentage !== null ? (
              <>
                {' '}
                <span className={percentColorClass}>{compact.percentage}</span>
              </>
            ) : null}
          </span>
        </>
      ) : null}
    </div>
  );
}

function MekaHubGroupQuotaSummary({
  rollup,
  nowMs,
}: {
  rollup: MekaHubQuotasRollup | null;
  nowMs: number;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!rollup || !rollup.hasAnyQuota) return null;

  const sourcePercents = rollup.sources
    .map((entry) => entry.primary?.remainingPercent)
    .filter((value): value is number => typeof value === 'number');
  const compactText =
    sourcePercents.length === 1
      ? `${sourcePercents[0]}%`
      : sourcePercents.length > 1 && sourcePercents.length <= 3
        ? sourcePercents.map((value) => `${value}%`).join(' · ')
        : rollup.hasExhausted
          ? t('quotaCard.exhausted')
          : rollup.lowestRemainingPercent !== null
            ? `${rollup.lowestRemainingPercent}%`
            : t('providerShare.insights.quotaTitle');
  const compactColorClass = rollup.hasExhausted
    ? 'text-[var(--quota-bar-crit)]'
    : rollup.hasLowWarning
      ? 'text-[var(--quota-bar-warn)]'
      : 'text-[var(--text-secondary)]';

  const disambiguatedSources = disambiguateMekaHubSources(
    rollup.sources.map((entry) => entry.source),
  );

  const details = (
    <div className="space-y-2">
      {rollup.sources.map((entry) => {
        const sourceTitle =
          disambiguatedSources.get(entry.source.sourceId)?.fullLabel ??
          formatMekaHubFullSourceLabel(entry.source);
        return (
          <div key={entry.source.sourceId} className="space-y-0.5">
            <div className="font-medium">
              {[
                sourceTitle,
                entry.accountCount && entry.accountCount > 1
                  ? t('providerGroup.member.accountCount', { count: entry.accountCount })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
            {entry.windows.map((window, index) => (
              <div
                key={index}
                className={
                  window.isExhausted
                    ? 'opacity-70'
                    : window.severity !== 'normal'
                      ? QUOTA_TEXT_COLOR_CLASSES[window.severity]
                      : undefined
                }
              >
                {formatMekaHubQuotaWindowLine(window, nowMs, t)}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );

  const ariaLabel = rollup.sources
    .map((entry) => {
      if (!entry.primary) return null;
      const sourceName =
        disambiguatedSources.get(entry.source.sourceId)?.compactLabel ??
        entry.source.providerName;
      return [sourceName, formatMekaHubQuotaWindowLine(entry.primary, nowMs, t)]
        .filter(Boolean)
        .join(' · ');
    })
    .filter(Boolean)
    .join(' · ');

  return (
    <Tip
      text={details}
      side="bottom"
      controlledOpen={open || undefined}
      onOpenChange={setOpen}
      contentClassName="max-w-[320px] break-words"
    >
      <button
        type="button"
        data-meka-hub-group-quota
        aria-expanded={open}
        aria-label={ariaLabel || t('providerShare.insights.quotaTitle')}
        onClick={() => setOpen((value) => !value)}
        className="ml-auto flex min-w-0 items-center justify-end gap-x-1 rounded-full text-12 font-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >
        <span className={cn('tabular-nums', compactColorClass)}>{compactText}</span>
      </button>
    </Tip>
  );
}
function boundPluginDisplayEntry(providerId: string, modelId: string, model?: CatalogModel): BoundPluginDisplayEntry {
  return {
    providerId,
    modelId,
    displayName: model?.name ?? modelId,
    ...(model?.icon === undefined ? {} : { icon: model.icon }),
    ...(model?.group === undefined ? {} : { group: model.group }),
    ...(model?.sortOrder === undefined ? {} : { sortOrder: model.sortOrder }),
    ...(model?.description === undefined ? {} : { description: model.description }),
    ...(model?.availability === undefined ? {} : { availability: model.availability }),
    ...(model?.upstreamAccess ? { upstreamAccess: model.upstreamAccess } : {}),
    ...(model?.upstreamGuide ? { upstreamGuide: model.upstreamGuide } : {}),
    capabilities: {},
  };
}

const NO_FAVORITES: readonly ModelFavoriteItem[] = [];
const NO_RECENT: readonly RecentModelItem[] = [];
const NO_PROVIDERS: readonly ProviderView[] = [];
const VIRTUAL_MODEL_LIST_MIN_ROWS = 80;

function createWidthMeasure(fontFamily: string) {
  const context = typeof CanvasRenderingContext2D === 'undefined'
    ? null
    : document.createElement('canvas').getContext('2d');
  const cache = new Map<string, number>();
  return (label: string, size: number, weight: number) => {
    const font = `${weight} ${size}px ${fontFamily}`;
    const key = `${font}\n${label}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    if (context && context.font !== font) context.font = font;
    const width = context?.measureText(label).width ?? label.length * size;
    cache.set(key, width);
    return width;
  };
}

export interface UnifiedSelectedRow {
  engine: UnifiedEngine;
  fast: boolean | 'ultrafast';
  favoriteUid: string | null;
  rowModelId: string;
  fromRecent?: true;
  effortChosen?: true;
  resetToRecommended?: true;
}

export interface UnifiedModelPanelProps {
  pinnedTop?: ReactNode;
  pinnedTopHasRows?: boolean;
  modelGroupsView?: ReactNode;
  modelGroupsAutoView?: ReactNode;
  hasMergedRoutes?: boolean;
  initialRouteTarget?: { kind: 'custom'; deviceId?: string } | { kind: 'merged'; providerId: string } | null;
  deviceModelGroupTabs?: readonly DeviceModelGroupsRailTab[];
  renderDeviceModelGroups?: (deviceId: string) => ReactNode;
  pluginEngines?: PluginEnginesPickerProps;
  onPluginEnginePicked?: () => void;
  pluginEngineTabs?: readonly PluginEngineRailTab[];
  renderPluginEngine?: (providerId: string, deviceId?: string) => ReactNode;
  favoritesPinned?: ReactNode;
  favoritesPinnedHasRows?: boolean;
  providers: readonly ProviderView[];
  quotaOpen?: boolean;
  providerOrder?: readonly string[];
  agents?: readonly AgentKind[];
  scope: 'draft' | 'session';
  isVisible: (providerId: string, model: CatalogModel, agent: AgentKind) => boolean;
  mekaPickerContains?: MekaPickerContains | null;
  mekaHub?: {
    catalog: MekaProviderHubCatalogSnapshot;
    showCollectionTab: boolean;
    quotaEnabled?: boolean;
    managedShareIds: ReadonlySet<string>;
    isRemoteWorkspace?: boolean;
    targetContext?: MekaHubTargetContext;
    deviceLink?: MekaHubDeviceLinkContext;
    receivedShares?: readonly {
      shareId: string;
      status: string;
      hostOnline?: boolean;
      hostDeviceOnline?: boolean;
      hostCapable?: boolean;
    }[];
    localOnly?: boolean;
    originScopeKey?: string | null;
    currentAgent: MekaHubAgent;
    canSwitchBuiltinAgent?: boolean;
    canRelocateSharedDevice?: boolean;
    activeSelectedViaHub?: boolean;
    activeSelection: MekaHubCollectionSelection;
    onSelectSharedModel: (args: {
      source: MekaProviderHubSharedSource;
      model: MekaProviderHubSharedModel;
      agent: MekaHubAgent;
      wireModelId: string;
      deviceId: string | null;
      effort: Effort | '';
      fast: boolean | 'ultrafast';
      favoriteUid?: string | null;
    }) => void | boolean | Promise<void | boolean>;
    onConfigureSharedModel?: (args: {
      source: MekaProviderHubSharedSource;
      model: MekaProviderHubSharedModel;
      agent: MekaHubAgent;
      wireModelId: string;
      deviceId: string | null;
      effort: Effort | '';
      fast: boolean | 'ultrafast';
      favoriteUid?: string | null;
    }) => void | boolean | Promise<void | boolean>;
    onSelectPluginEngine?: (args: {
      providerId: string;
      modelId: string;
      deviceId?: string;
      effort?: Effort;
    }) => void | boolean | Promise<void | boolean>;
    onConfigurePluginEngine?: (args: {
      providerId: string;
      modelId: string;
      deviceId?: string;
      effort?: Effort;
    }) => void | boolean | Promise<void | boolean>;
    onPrefetchSharedSource?: (source: MekaProviderHubSharedSource) => void;
  };
  excludeProvider?: (provider: ProviderView, agent: AgentKind) => boolean;
  listHiddenProviderIds?: ReadonlySet<string>;
  excludeModel?: (model: CatalogModel, provider: ProviderView, agent: AgentKind) => boolean;
  sourceVersion: string;
  query: string;
  onQueryChange?: (query: string) => void;
  selected: { providerId: string | null; modelId: string };
  selectedFavoriteUid?: string | null;
  liveAgentKind: AgentKind | null;
  fastMode?: boolean | 'ultrafast';
  selectedEffort?: Effort;
  thinkingEnabled?: boolean;
  onThinkingChangeLive?: (enabled: boolean) => void | boolean | Promise<void | boolean>;
  modelMemory?: ModelMemoryAccessors;
  preferenceStore?: ModelPickerPreferenceStore;
  agentFastModeCapable: (agent: AgentKind) => boolean;
  priceOf: (providerId: string, modelId: string, agent: AgentKind | null) => ModelPricePresentation | null;
  providerLabel: (providerId: string) => string;
  sourceRouteLabel?: (providerId: string, modelId: string) => string | undefined;
  providerHeading?: (providerId: string) => string;
  routeTabLabel?: (providerId: string) => string;
  effortLabelOf: (agent: AgentKind, effort: Effort) => string;
  interactionDisabled?: boolean;
  providerUsage?: ProviderUsageScope | null;
  providerGroupUsage?: ProviderGroupUsageOf;
  routeUsageMember?: (providerId: string) => { provider: ProviderView; agentDeviceId: string | null } | null;
  resolveStoredProviderAlias?: (
    providerId: string,
    modelId: string,
  ) => { providerId: string; modelId: string } | null;
  resolveStoredIdentity?: (
    providerId: string,
    modelId: string,
  ) => { providerId: string; modelId: string } | null;
  resolveStoredPluginEngineAlias?: (
    providerId: string,
    modelId: string,
    deviceId?: string | null,
  ) => { providerId: string; modelId: string } | null;
  resolveStoredPluginEngineIdentity?: (
    providerId: string,
    modelId: string,
  ) => { providerId: string; modelId: string; deviceId?: string } | null;
  includePaymentRequired?: boolean;
  paymentRequiredLabel?: string;
  paymentRequiredUnlockLabel?: string;
  onPaymentRequired?: () => void;
  configurationEnabled?: boolean | 'harness';
  recordRecentUsage?: boolean;
  rememberView?: boolean;
  revealSelectedConfig?: number | null;
  onRevealSelectedConfigConsumed?: (request: number) => void;
  isRouteDisabled?: (providerId: string, modelId: string, agent: AgentKind) => boolean;
  routeUnavailableNotice?: (providerId: string, modelId: string, agent: AgentKind) => string | null;
  selectionPolicy?: 'personalized' | 'official';
  deviceId?: string;
  sessionEngineFilter?: {
    currentAgent: AgentKind;
    runtimeAgent?: AgentKind;
    pendingTarget?: AgentKind;
    onCrossEngineConfigure?: NonNullable<UnifiedModelPanelProps['sessionEngineFilter']>['onCrossEngineSelect'];
    onCrossEngineSelect: (args: {
      providerId: string;
      modelId: string;
      targetAgent: AgentKind;
      effort: Effort | '';
      fast?: boolean | 'ultrafast';
      favoriteUid?: string | null;
    }) => void | boolean | Promise<void | boolean>;
  };
  followSession?: {
    active: boolean;
    label: string;
    detail?: string;
    onFollow: () => void | boolean | Promise<void | boolean>;
  };
  onSelect: (
    providerId: string,
    modelId: string,
    effort: Effort | '',
    config: UnifiedSelectedRow,
  ) => void | boolean | Promise<void | boolean>;
  onConfigure?: UnifiedModelPanelProps['onSelect'];
  onEffortChangeLive?: (effort: Effort) => void | boolean | Promise<void | boolean>;
  onSelectedFavoriteAnchorClear?: (
    providerId: string,
    modelId: string,
    effort: Effort | '',
    config: UnifiedSelectedRow,
  ) => void | boolean | Promise<void | boolean>;
  onFastModeChangeLive?: (enabled: boolean | 'ultrafast') => void | boolean | Promise<void | boolean>;
  panelElement: HTMLElement | null;
  overlayClassName?: string;
  catalogNotice?: ReactNode;
  emptyCatalogNotice?: ReactNode;
  remoteSources?: {
    localRailItems: readonly UnifiedRailItem[];
    localProviders: readonly ProviderView[];
    localUsageDeviceId?: string | null;
    localProviderLabel: (providerId: string) => string;
    groups: readonly {
      deviceId: string;
      providers: readonly ProviderView[];
      providerIds: readonly string[];
      entries: readonly UnifiedModelEntry[];
    }[];
    favoritesDeviceId?: string;
    shareFavoriteSources?: ReadonlyMap<string, ControlledModelFavoriteSource>;
    homeDeviceId?: string | null;
    unavailableDeviceIds?: readonly string[];
    onSelectDeviceFavorite?: (selection: {
      deviceId: string;
      providerId: string;
      modelId: string;
      effort: Effort | '';
      config: UnifiedSelectedRow;
    }) => void | boolean | Promise<void | boolean>;
    labelOf: (deviceId: string, providerId: string) => string;
    homeUnavailableReasonOf?: (deviceId: string, providerId: string) => string | undefined;
    active: { deviceId: string; providerId: string } | null;
    ready: boolean;
    failure?: ReactNode;
    status?: ReactNode;
    onActivate: (target: { deviceId: string; providerId: string } | null) => void;
  };
  narrowRows?: boolean;
  sizeFromCatalog?: boolean;
  compactEffortLabelOf?: (agent: AgentKind, effort: Effort) => string;
  quickConfig?: {
    leading: UnifiedQuickConfigLeading | null;
  };
}

function BoundByokUnavailableEngineRow({ engine }: { engine: PluginEngineChoice }) {
  const { t } = useTranslation();
  const reasonId = useId();
  const message = boundByokEngineMessage(engine);
  return (
    <div role="group" aria-label={engine.name}
      className="mt-1 rounded-lg border border-[var(--model-dropdown-border)] px-1.5 py-1">
      <button type="button" disabled aria-describedby={reasonId}
        className="flex min-h-7 w-full min-w-0 cursor-not-allowed items-center gap-1.5 text-left text-12 font-medium text-[var(--text-secondary)]">
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center grayscale" aria-hidden>
          <PluginEngineIcon iconDataUrl={engine.iconDataUrl} size={12} />
        </span>
        <span className="min-w-0 [overflow-wrap:anywhere]">{engine.name}</span>
      </button>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pl-[22px]">
        <p id={reasonId} className="min-w-0 grow basis-44 text-12 leading-[1.33333] text-[var(--text-secondary)] [overflow-wrap:anywhere]">
          {message || t('newChat.pluginEngines.unavailable')}
        </p>
        <BoundByokPluginSettingsButton instanceId={engine.ghostId} />
      </div>
    </div>
  );
}

export function UnifiedModelPanel(props: UnifiedModelPanelProps) {
  const panelRoot = useRef<HTMLDivElement>(null);
  const painted = useInitialPaint(() => true, panelRoot);
  const deferCatalog = !painted && (() => {
    const localRows = props.providers.reduce((count, provider) =>
      count + Object.values(provider.models).reduce((sum, models) => sum + models.length, 0), 0);
    const remoteRows = props.remoteSources?.groups.reduce((count, group) => count + group.entries.length, 0) ?? 0;
    return localRows + remoteRows >= 80;
  })();
  return <UnifiedModelPanelContent {...props} panelRoot={panelRoot} deferCatalog={deferCatalog} />;
}

function UnifiedModelPanelContent({
  panelRoot,
  deferCatalog,
  pinnedTop,
  pinnedTopHasRows = false,
  modelGroupsView,
  modelGroupsAutoView,
  hasMergedRoutes,
  initialRouteTarget = null,
  deviceModelGroupTabs,
  renderDeviceModelGroups,
  pluginEngines,
  onPluginEnginePicked,
  pluginEngineTabs: pluginEngineTabsProp,
  renderPluginEngine,
  favoritesPinned,
  favoritesPinnedHasRows = false,
  providers,
  quotaOpen = false,
  providerOrder,
  agents,
  scope,
  isVisible,
  mekaPickerContains,
  mekaHub,
  excludeProvider,
  listHiddenProviderIds,
  excludeModel,
  sourceVersion,
  query,
  onQueryChange,
  selected,
  selectedFavoriteUid = null,
  liveAgentKind,
  fastMode = false,
  selectedEffort,
  thinkingEnabled = true,
  onThinkingChangeLive,
  modelMemory,
  preferenceStore,
  agentFastModeCapable,
  priceOf,
  providerLabel,
  providerHeading = providerLabel,
  sourceRouteLabel,
  routeTabLabel,
  effortLabelOf,
  interactionDisabled = false,
  providerUsage = null,
  providerGroupUsage,
  routeUsageMember,
  resolveStoredProviderAlias,
  resolveStoredIdentity,
  resolveStoredPluginEngineAlias,
  resolveStoredPluginEngineIdentity,
  includePaymentRequired = false,
  paymentRequiredLabel,
  paymentRequiredUnlockLabel,
  onPaymentRequired,
  configurationEnabled = true,
  recordRecentUsage = false,
  rememberView: _rememberView,
  revealSelectedConfig = null,
  onRevealSelectedConfigConsumed,
  selectionPolicy = 'personalized',
  deviceId,
  isRouteDisabled,
  routeUnavailableNotice,
  sessionEngineFilter,
  followSession,
  onSelect,
  onConfigure,
  onSelectedFavoriteAnchorClear,
  onEffortChangeLive,
  onFastModeChangeLive,
  panelElement,
  overlayClassName,
  narrowRows = false,
  sizeFromCatalog = false,
  compactEffortLabelOf,
  catalogNotice,
  emptyCatalogNotice,
  remoteSources,
  quickConfig,
}: UnifiedModelPanelProps & { panelRoot: React.RefObject<HTMLDivElement | null>; deferCatalog: boolean }) {
  const { t } = useTranslation();
  const [thinkingMemoryVersion, refreshThinkingMemory] = useState(0);
  const storedFavorites = useModelFavorites();
  const isSharedProvider = isProviderShareAgentDeviceId(deviceId);
  const favoritesListDeviceId = remoteSources
    ? remoteSources.favoritesDeviceId
    : isSharedProvider ? undefined : deviceId;
  const remoteFavorites = useRemoteModelFavorites(favoritesListDeviceId);
  const sharedFavorites = useProviderShareFavorites(
    deviceId,
    storedFavorites,
    preferenceStore?.favorites ?? (remoteSources?.favoritesDeviceId ? remoteFavorites : undefined),
    remoteSources?.shareFavoriteSources,
  );
  const sharedFavoriteSources = useProviderShareFavoriteSources(remoteSources?.shareFavoriteSources);
  const shareFavoriteKeys = useProviderShareFavoriteKeysByDevice(
    remoteSources?.shareFavoriteSources,
    !!favoritesListDeviceId,
  );
  const hasRemoteSources = !!remoteSources;
  const favoritesHomeDeviceId = remoteSources?.homeDeviceId ?? null;
  const homeFavoriteStore: FavoriteStore = preferenceStore
    ? preferenceStore.favorites.store
    : favoritesListDeviceId
      ? remoteFavorites.store
      : LOCAL_MODEL_FAVORITE_STORE;
  const pluginEngineChoiceLabel = usePluginEngineChoiceLabel();
  const pluginEngineModelLabel = usePluginEngineModelLabel();
  const pluginEngineEffortLabel = usePluginEngineEffortLabel();
  const effectiveMekaOriginScopeKey = mekaHub?.showCollectionTab
    ? (mekaHub.originScopeKey === undefined ? 'draft' : mekaHub.originScopeKey)
    : null;
  const mekaHubQuotas = useMekaHubSourceQuotas({
    catalog: mekaHub?.catalog ?? EMPTY_MEKA_HUB_CATALOG,
    enabled: Boolean(mekaHub?.showCollectionTab && (mekaHub.quotaEnabled ?? true)),
    localProviders: remoteSources?.localProviders ?? providers,
    remoteGroups: remoteSources?.groups,
    deviceLink: mekaHub?.deviceLink,
  });
  const mekaHubQuotaRollup = useMemo(
    () =>
      mekaHub?.showCollectionTab
        ? summarizeMekaHubQuotas(
            mekaHub.catalog.sharedSources,
            mekaHubQuotas.quotaBySourceId,
            mekaHubQuotas.nowMs,
            mekaHub.catalog.assignedGroup?.status ?? null,
            mekaHub.deviceLink,
          )
        : null,
    [
      mekaHub?.catalog.assignedGroup?.status,
      mekaHub?.catalog.sharedSources,
      mekaHub?.deviceLink,
      mekaHub?.showCollectionTab,
      mekaHubQuotas.nowMs,
      mekaHubQuotas.quotaBySourceId,
    ],
  );
  const { visiblePluginEngines, hiddenLocalPluginEngines } = useMemo(() => {
    const visible: PluginEngineChoice[] = [];
    const hidden: PluginEngineChoice[] = [];
    for (const engine of pluginEngines?.engines ?? []) {
      const managedByHub =
        !!mekaHub?.showCollectionTab &&
        isManagedByMekaHub(mekaHub.catalog, {
          deviceId: engine.deviceId,
          providerId: engine.providerId,
        });
      if (managedByHub) continue;
      const localInstall = !engine.deviceId && !isSourceRouteProviderId(engine.providerId);
      const selectable = isPluginEngineSelectable(engine);
      const unavailableLocal = isUnavailableLocalPluginEngine(engine);
      const isActive = isSamePluginEngineChoice(pluginEngines?.active, engine);
      if (localInstall && engine.hidden === true && (selectable || unavailableLocal || isActive)) {
        hidden.push(engine);
      } else if ((engine.hidden !== true && (selectable || unavailableLocal)) || isActive) {
        visible.push(engine);
      }
    }
    return {
      visiblePluginEngines: pluginEngines
        ? {
            ...pluginEngines,
            engines: visible,
            onSelect: (selection: Parameters<typeof pluginEngines.onSelect>[0]) => {
              clearMekaHubSelectionOrigin(effectiveMekaOriginScopeKey);
              return pluginEngines.onSelect(selection);
            },
          }
        : undefined,
      hiddenLocalPluginEngines: hidden,
    };
  }, [pluginEngines, mekaHub?.showCollectionTab, mekaHub?.catalog, effectiveMekaOriginScopeKey]);
  const activeHiddenPluginEngine = pluginEngines?.active
    ? findPluginEngineForDisplay(hiddenLocalPluginEngines, pluginEngines.active)
    : undefined;
  const mergedPluginEngines = useMemo(
    () => (visiblePluginEngines?.engines ?? []).filter((engine) => isSourceRouteProviderId(engine.providerId)),
    [visiblePluginEngines],
  );
  const managedHubShareIds = mekaHub?.managedShareIds;
  const directPluginEngines = useMemo(
    () => [
      ...(visiblePluginEngines?.engines ?? []).filter((engine) =>
        !isSourceRouteProviderId(engine.providerId)
        && !(
          managedHubShareIds?.size &&
          engine.deviceId &&
          isProviderShareAgentDeviceId(engine.deviceId) &&
          managedHubShareIds.has(engine.deviceId.slice('share:'.length))
        )
        && (!isPureHostRoutedPluginEngine(engine) || !isPluginEngineSelectable(engine)
          || isSamePluginEngineChoice(pluginEngines?.active, engine))),
      ...(activeHiddenPluginEngine ? [activeHiddenPluginEngine] : []),
    ],
    [visiblePluginEngines, managedHubShareIds, pluginEngines?.active, activeHiddenPluginEngine],
  );
  const pluginEngineTabs = useMemo<readonly PluginEngineRailTab[] | undefined>(() => {
    if (pluginEngineTabsProp) return pluginEngineTabsProp;
    if (directPluginEngines.length === 0) return undefined;
    return directPluginEngines.map((engine) => ({
      providerId: engine.providerId,
      ...(engine.deviceId ? { deviceId: engine.deviceId } : {}),
      name: pluginEngineChoiceLabel(engine),
      ...(engine.iconDataUrl ? { iconDataUrl: engine.iconDataUrl } : {}),
      key: engine.key,
      ...(isPluginEngineSelectable(engine) && engine.reportsUsage ? { reportsUsage: true } : {}),
      ...(engine.accounts ? { accountPool: true } : {}),
    }));
  }, [pluginEngineTabsProp, directPluginEngines, pluginEngineChoiceLabel]);
  const pluginUsageScope = useMemo<ProviderUsageScope | null>(
    () =>
      providerUsage === null
        ? null
        : {
            deviceId: remoteSources ? (remoteSources.localUsageDeviceId ?? null) : (providerUsage.deviceId ?? null),
            taskId: providerUsage.taskId,
          },
    [providerUsage, remoteSources],
  );
  const selfDeviceId = useOptionalAuthDeviceId();
  const pluginAccountTargets = useMemo(() => {
    if (pluginUsageScope === null) return [];
    const targets = new Map<string, PluginAccountPreviewTarget>();
    for (const engine of pluginEngines?.engines ?? []) {
      if (!engine.accounts || !engine.reportsUsage || !isPluginEngineSelectable(engine)) continue;
      const scopedDevice = engine.deviceId ?? pluginUsageScope.deviceId ?? null;
      const deviceId = scopedDevice === selfDeviceId ? null : scopedDevice;
      if (isProviderShareAgentDeviceId(deviceId)) continue;
      targets.set(JSON.stringify([deviceId, engine.providerId]), { deviceId, providerId: engine.providerId });
    }
    return [...targets.values()];
  }, [pluginEngines?.engines, pluginUsageScope, selfDeviceId]);
  const agentDeviceFavorites = useAgentDeviceFavorites({
    deviceId: remoteSources?.active && !isSharedProvider ? deviceId : undefined,
    homeDeviceId: favoritesHomeDeviceId,
    home: preferenceStore?.favorites ?? (remoteSources?.favoritesDeviceId
      ? remoteFavorites
      : { items: storedFavorites, store: LOCAL_MODEL_FAVORITE_STORE }),
  });
  useEffect(() => {
    if (isSharedProvider || hasRemoteSources || mekaHub?.showCollectionTab) {
      ensureProviderShareReceivedStarted();
    }
  }, [isSharedProvider, hasRemoteSources, mekaHub?.showCollectionTab]);
  const homeFavoriteItems = remoteSources?.favoritesDeviceId ? remoteFavorites.items : null;
  useEffect(() => {
    if (homeFavoriteItems) requestProviderShareFavoriteRegions(providerShareFavoriteRegionsOf(homeFavoriteItems));
  }, [homeFavoriteItems]);
  const favorites = selectionPolicy === 'official' ? NO_FAVORITES
    : isSharedProvider ? sharedFavorites.items
    : remoteSources ? agentDeviceFavorites.items
    : preferenceStore ? preferenceStore.favorites.items
    : deviceId ? remoteFavorites.items : storedFavorites;
  const storedRecentModels = useRecentModels();
  const recentModels = selectionPolicy === 'official' || deviceId ? NO_RECENT : storedRecentModels;
  const enginePrefsVersion = useModelEnginePrefsVersion();
  const getEngineOverride = preferenceStore?.engines.get ?? getModelEngineOverride;
  const memoryVersion = useProviderModelMemoryVersion() + useAgentDeviceModelMemoryVersion();

  const sessionAgent = sessionEngineFilter?.currentAgent;

  const mekaHubOrigin = useMekaHubSelectionOrigin(effectiveMekaOriginScopeKey);
  const mekaProjectedRows = useMemo<MekaHubProjectedRow[]>(() => {
    if (deferCatalog || !mekaHub?.showCollectionTab) return [];
    return projectMekaHubRows({
      catalog: mekaHub.catalog,
      localProviders: remoteSources?.localProviders ?? providers,
      remoteGroups: remoteSources?.groups,
      livePluginEngines: pluginEngines?.engines,
      allowedBuiltinAgents: agents,
      isRemoteWorkspace: mekaHub.isRemoteWorkspace,
      targetContext: mekaHub.targetContext,
      receivedShares: mekaHub.receivedShares,
      deviceLink: mekaHub.deviceLink,
      scope,
      currentAgent: mekaHub.currentAgent,
      activeDeviceId: mekaHub.activeSelection.deviceId,
      canSwitchBuiltinAgent: Boolean(mekaHub.canSwitchBuiltinAgent),
      canRelocateSharedDevice: Boolean(mekaHub.canRelocateSharedDevice),
      canSelectPluginEngine: Boolean(mekaHub.onSelectPluginEngine),
      localOnly: Boolean(mekaHub.localOnly),
    });
  }, [
    deferCatalog,
    mekaHub?.showCollectionTab,
    mekaHub?.catalog,
    mekaHub?.isRemoteWorkspace,
    mekaHub?.targetContext,
    mekaHub?.receivedShares,
    mekaHub?.deviceLink,
    mekaHub?.currentAgent,
    mekaHub?.activeSelection.deviceId,
    mekaHub?.canSwitchBuiltinAgent,
    mekaHub?.canRelocateSharedDevice,
    mekaHub?.onSelectPluginEngine,
    mekaHub?.localOnly,
    remoteSources?.localProviders,
    remoteSources?.groups,
    providers,
    pluginEngines?.engines,
    agents,
    scope,
  ]);
  const mekaHubActiveTarget = useMemo(
    () =>
      pluginEngines?.active
        ? {
            deviceId: pluginEngines.active.deviceId ?? null,
            providerId: pluginEngines.active.providerId,
            modelId: pluginEngines.active.modelId,
          }
        : mekaHub
          ? {
              deviceId: mekaHub.activeSelection.deviceId,
              providerId: mekaHub.activeSelection.providerId,
              modelId: mekaHub.activeSelection.modelId,
            }
          : null,
    [
      pluginEngines?.active,
      mekaHub?.activeSelection.deviceId,
      mekaHub?.activeSelection.providerId,
      mekaHub?.activeSelection.modelId,
    ],
  );
  const effectiveActiveSelectedViaHub = useMemo(() => {
    if (!mekaHub?.showCollectionTab || !mekaHubActiveTarget) return false;
    if (mekaHub.activeSelectedViaHub !== undefined) return mekaHub.activeSelectedViaHub;
    return isSelectionOwnedByMekaHub(mekaHub.catalog, mekaHubActiveTarget, mekaHubOrigin);
  }, [
    mekaHub?.showCollectionTab,
    mekaHub?.activeSelectedViaHub,
    mekaHub?.catalog,
    mekaHubActiveTarget,
    mekaHubOrigin,
  ]);

  const selectionInitialTarget = useMemo((): { rail: UnifiedRailFilter; subs: Readonly<Record<string, string>> } => {
    const mekaHubTarget = (): { rail: UnifiedRailFilter; subs: Readonly<Record<string, string>> } => ({
      rail: { kind: 'provider', providerId: MEKA_MANAGED_MODEL_PROVIDER_ID },
      subs: {},
    });
    if (followSession?.active) return { rail: RAIL_ALL, subs: {} };
    if (initialRouteTarget?.kind === 'custom') {
      return initialRouteTarget.deviceId
        ? { rail: { kind: 'model-groups', deviceId: initialRouteTarget.deviceId }, subs: {} }
        : { rail: ROUTE_CELL, subs: { [ROUTE_CELL_KEY]: ROUTE_GROUPS } };
    }
    if (initialRouteTarget?.kind === 'merged') {
      return { rail: ROUTE_CELL, subs: { [ROUTE_CELL_KEY]: initialRouteTarget.providerId } };
    }
    if (pluginEngines?.active) {
      if (activeHiddenPluginEngine) return { rail: RAIL_ALL, subs: {} };
      if (isSourceRouteProviderId(pluginEngines.active.providerId)) {
        return { rail: ROUTE_CELL, subs: { [ROUTE_CELL_KEY]: pluginEngines.active.providerId } };
      }
      if (mekaHub?.showCollectionTab && effectiveActiveSelectedViaHub) {
        return mekaHubTarget();
      }
      return {
        rail: {
          kind: 'plugin-engine',
          providerId: pluginEngines.active.providerId,
          ...(pluginEngines.active.deviceId ? { deviceId: pluginEngines.active.deviceId } : {}),
        },
        subs: {},
      };
    }
    if (mekaHub?.showCollectionTab && effectiveActiveSelectedViaHub) {
      return mekaHubTarget();
    }
    if (selected.providerId && selected.modelId) {
      if (isSourceRouteProviderId(selected.providerId)) {
        return { rail: ROUTE_CELL, subs: { [ROUTE_CELL_KEY]: selected.providerId } };
      }
      const targetRail: UnifiedRailFilter = { kind: 'provider', providerId: selected.providerId };
      const brandKey = modelBrand({ id: selected.modelId })?.key;
      return {
        rail: targetRail,
        subs: brandKey ? { [railItemKey(targetRail)]: brandKey } : {},
      };
    }
    return { rail: RAIL_ALL, subs: {} };
  }, [
    followSession?.active,
    initialRouteTarget,
    pluginEngines?.active,
    activeHiddenPluginEngine,
    mekaHub,
    effectiveActiveSelectedViaHub,
    selected.providerId,
    selected.modelId,
  ]);
  const [rail, setRail] = useState<UnifiedRailFilter>(() => selectionInitialTarget.rail);
  const restoredRailKeyRef = useRef<string | null>(
    selectionInitialTarget.rail.kind === 'all' ? null : railItemKey(selectionInitialTarget.rail),
  );
  const railTouchedRef = useRef(false);
  const subTouchedRef = useRef(false);
  const [subPicks, setSubPicks] = useState<Readonly<Record<string, string>>>(() => selectionInitialTarget.subs);
  useEffect(() => {
    if (!railTouchedRef.current) {
      restoredRailKeyRef.current = selectionInitialTarget.rail.kind === 'all' ? null : railItemKey(selectionInitialTarget.rail);
      setRail(selectionInitialTarget.rail);
    }
    if (!subTouchedRef.current) {
      setSubPicks(selectionInitialTarget.subs);
    }
  }, [selectionInitialTarget]);
  const lastSessionAgentRef = useRef(sessionAgent);
  useEffect(() => {
    if (lastSessionAgentRef.current === sessionAgent) return;
    lastSessionAgentRef.current = sessionAgent;
    setRail((current) => (current.kind === 'engine' ? { kind: 'all' } : current));
  }, [sessionAgent]);
  const [flyAnchor, setFlyAnchor] = useState<UnifiedAnchor | null>(null);
  const [flyAnchorEl, setFlyAnchorEl] = useState<HTMLElement | null>(null);
  const [revealPinAnchor, setRevealPinAnchor] = useState<UnifiedAnchor | null>(null);
  const [justFavorited, setJustFavorited] = useState<string | null>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchRowRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const highlightListRef = useMenuPanel(listRef, {
    lockWidth: false,
    options: {
      current: (rows) =>
        currentFocusedRow(rows) ?? rows.find((r) => r.getAttribute('data-state') === 'open'),
    },
  });
  const favoriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const favoriteFeedbackMountedRef = useRef(true);
  const suppressScrollDismissRef = useRef(false);
  const previousSelectionRef = useRef<string | null>(null);
  const previousViewRef = useRef<string | null>(null);

  const predicatesRef = useRef({ isVisible, excludeProvider, excludeModel });
  predicatesRef.current = { isVisible, excludeProvider, excludeModel };
  const agentsKey = agents ? agents.join(',') : 'all';
  const liveEngineAgent =
    sessionEngineFilter?.pendingTarget
    ?? (isSourceRouteProviderId(selected.providerId) && liveAgentKind ? liveAgentKind : null)
    ?? sessionAgent
    ?? liveAgentKind;
  const keepModel =
    scope === 'session' && liveEngineAgent
      ? {
          providerId: selected.providerId,
          modelId: selected.modelId,
          agent: liveEngineAgent,
        }
      : null;
  const keepModelKey = keepModel
    ? `${keepModel.providerId ?? ''}::${keepModel.modelId}::${keepModel.agent}`
    : '';
  const entryOptions = (): Parameters<typeof unifiedModelEntries>[0] => ({
        providers,
        ...(!preferenceStore && (modelMemory?.editMany || configurationEnabled === false) ? { aliasPreferences: (providerId: string, agent: AgentKind, modelId: string) => ({
          engine: selectionPolicy === 'personalized' ? getEngineOverride(providerId, modelId) : undefined,
          customThinking: modelMemory?.getThinking?.(agent, providerId, modelId) !== undefined,
          customPrice: (() => { const p = priceOf(providerId, modelId, agent); return p?.kind === 'priced' && p.current.source === 'user-override'; })(),
          effort: modelMemory?.getEffort(agent, providerId, modelId),
          fast: modelMemory?.getFast(agent, providerId, modelId),
          visible: predicatesRef.current.isVisible(providerId, providers.find((p) => p.id === providerId)!.models[agent]!.find((m) => m.id === modelId)!, agent),
        }) } : {}),
        ...(agents ? { agents } : {}),
        isVisible: (providerId, model, agent) =>
          predicatesRef.current.isVisible(providerId, model, agent),
        excludeProvider: (provider, agent) =>
          predicatesRef.current.excludeProvider?.(provider, agent) ?? false,
        excludeModel: (model, provider, agent) =>
          predicatesRef.current.excludeModel?.(model, provider, agent) ?? false,
        includePaymentRequired,
        includeHiddenProviders: true,
        scope,
        ...(keepModel ? { keepModel } : {}),
  });
  const entries = useMemo(
    () => (deferCatalog ? [] : unifiedModelEntries(entryOptions())),
    [deferCatalog, providers, agentsKey, scope, sourceVersion, keepModelKey, includePaymentRequired, enginePrefsVersion, memoryVersion, modelMemory, selectionPolicy, configurationEnabled, priceOf, preferenceStore, getEngineOverride],
  );

  const userHiddenProviderIds = useMemo(
    () => new Set(providers.filter((provider) => provider.hidden === true).map((provider) => provider.id)),
    [providers],
  );
  const foldedProviderIds = useMemo<ReadonlySet<string> | undefined>(() => {
    if (userHiddenProviderIds.size === 0) return listHiddenProviderIds;
    return new Set([...(listHiddenProviderIds ?? []), ...userHiddenProviderIds]);
  }, [listHiddenProviderIds, userHiddenProviderIds]);
  const hiddenEntries = useMemo(
    () => {
      if (deferCatalog) return [];
      const listed = new Set(entries.flatMap((entry) =>
        entryModelIds(entry).map((modelId) => `${entry.providerId} ${modelId}`)));
      const listedByKey = new Map(entries.map((entry) => [`${entry.providerId} ${entry.modelId}`, entry]));
      const filteredByMeka = (entry: UnifiedModelEntry): boolean => {
        if (!mekaPickerContains) return false;
        const provider = providers.find((candidate) => candidate.id === entry.providerId);
        if (!provider) return false;
        return entry.candidates.some((agent) => {
          const model = provider.models[agent]?.find(
            (candidate) => candidate.id === entry.modelId
              || candidate.selectedInterface?.wireModelId === entry.modelId,
          );
          return model ? !mekaPickerContains(provider.id, model, agent) : false;
        });
      };
      return unifiedModelEntries({
        ...entryOptions(),
        isVisible: () => true,
      }).filter(
        (entry) =>
          !listHiddenProviderIds?.has(entry.providerId) &&
          !filteredByMeka(entry) &&
          (userHiddenProviderIds.has(entry.providerId) ||
            !entryModelIds(entry).some((modelId) => listed.has(`${entry.providerId} ${modelId}`))),
      ).map((entry) => listedByKey.get(`${entry.providerId} ${entry.modelId}`) ?? entry);
    },
    [deferCatalog, entries, listHiddenProviderIds, userHiddenProviderIds, mekaPickerContains, providers],
  );
  const resolvableEntries = useMemo(() => {
    const known = new Set(entries);
    const extra = hiddenEntries.filter((entry) => !known.has(entry));
    return extra.length > 0 ? [...entries, ...extra] : entries;
  }, [entries, hiddenEntries]);
  const hasPluginPicker = pluginEngines !== undefined;
  const boundPluginEntries = useMemo<BoundPluginDisplayEntry[]>(() => {
    if (deferCatalog || deviceId || !hasPluginPicker) return [];
    return providers.flatMap(provider => {
      if (!provider.byokPluginEngine || provider.suspended || provider.hidden) return [];
      const builtInIds = new Set(Object.values(provider.models).flatMap(models => models?.map(model => model.id) ?? []));
      const listedIds = new Set(entries.filter(entry => entry.providerId === provider.id).flatMap(entryModelIds));
      return (provider.byokPluginModels ?? []).filter(model =>
        model.byokPluginOnly !== false && !builtInIds.has(model.id) && !listedIds.has(model.id) &&
        model.defaultEnabled !== false && isModelSelectableForNewRoute(model.byokPluginOnly === true && model.upstreamAccess?.state === 'requires_application'
          ? { ...model, availability: 'available' } : model)
      ).map(model => boundPluginDisplayEntry(provider.id, model.id, model));
    });
  }, [deferCatalog, deviceId, entries, hasPluginPicker, providers]);
  const catalogProviderOrder = useMemo(() => boundPluginEntries.length
    ? [...(providerOrder ?? []), ...providers.map(provider => provider.id)]
    : providerOrder, [boundPluginEntries.length, providerOrder, providers]);
  const [hiddenExpanded, setHiddenExpanded] = useState(false);

  const localRailItems = remoteSources?.localRailItems;
  const remoteGroups = remoteSources?.groups;
  const mergedRouteIds = useMemo(
    () => [
      ...new Set([
        ...entries.map((entry) => entry.providerId).filter(isSourceRouteProviderId),
        ...mergedPluginEngines.map((engine) => engine.providerId),
      ]),
    ],
    [entries, mergedPluginEngines],
  );
  const hasModelGroupsView = modelGroupsView !== undefined || mergedRouteIds.length > 0 || !!hasMergedRoutes;
  const pluginEngineTabsKey = JSON.stringify((pluginEngineTabs ?? []).map((tab) => [tab.providerId, tab.deviceId ?? '']));
  const deviceModelGroupTabsKey = (deviceModelGroupTabs ?? []).map((tab) => tab.deviceId).join('\n');
  const railItems = useMemo<UnifiedRailItem[]>(() => {
    const localCatalog = buildUnifiedRail(
      [...entries, ...boundPluginEntries].filter(entry => !foldedProviderIds?.has(entry.providerId)), undefined, catalogProviderOrder,
    );
    const localProviderIds = new Set((localRailItems ?? []).map(railItemKey));
    const boundProviderIds = new Set(boundPluginEntries.map(entry => entry.providerId));
    const managedShareIds = mekaHub?.managedShareIds;
    const activeRemoteDevice = remoteSources?.active?.deviceId ?? null;
    const rawItems: UnifiedRailItem[] = !localRailItems ? localCatalog : [
      ...localRailItems,
      ...localCatalog.filter(item => item.kind === 'provider' && boundProviderIds.has(item.providerId) && !localProviderIds.has(railItemKey(item))),
      ...(remoteGroups ?? []).flatMap((group) =>
        group.providerIds
          .filter((providerId) => {
            if (
              remoteSources?.active &&
              remoteSources.active.deviceId === group.deviceId &&
              remoteSources.active.providerId === providerId
            ) {
              return true;
            }
            if (
              mekaHub?.showCollectionTab &&
              isManagedByMekaHub(mekaHub.catalog, {
                deviceId: group.deviceId,
                providerId,
              })
            ) {
              return false;
            }
            if (
              managedShareIds?.size &&
              isProviderShareAgentDeviceId(group.deviceId) &&
              group.deviceId !== activeRemoteDevice &&
              managedShareIds.has(group.deviceId.slice('share:'.length))
            ) {
              return false;
            }
            return true;
          })
          .map((providerId) => ({
            kind: 'remote-provider' as const,
            deviceId: group.deviceId,
            providerId,
          })),
      ),
    ];
    const hasMekaRail = rawItems.some(
      (item) => item.kind === 'provider' && item.providerId === MEKA_MANAGED_MODEL_PROVIDER_ID,
    );
    const items: UnifiedRailItem[] =
      mekaHub?.showCollectionTab && !hasMekaRail
        ? (() => {
            const allIdx = rawItems.findIndex((item) => item.kind === 'all');
            const mekaItem: UnifiedRailItem = { kind: 'provider', providerId: MEKA_MANAGED_MODEL_PROVIDER_ID };
            return allIdx >= 0
              ? [...rawItems.slice(0, allIdx + 1), mekaItem, ...rawItems.slice(allIdx + 1)]
              : [mekaItem, ...rawItems];
          })()
        : rawItems;
    const engineTabs = (JSON.parse(pluginEngineTabsKey) as Array<[string, string]>)
      .map(([providerId, deviceId]) => ({ providerId, ...(deviceId ? { deviceId } : {}) }));
    const groupTabs = deviceModelGroupTabsKey ? deviceModelGroupTabsKey.split('\n').map((deviceId) => ({ deviceId })) : [];
    if (!hasModelGroupsView && engineTabs.length === 0) return withRemoteModelGroupRailItems(items, groupTabs);
    const all = items.findIndex((item) => item.kind === 'all');
    const inserted: UnifiedRailItem[] = [
      ...(hasModelGroupsView ? [{ kind: 'model-groups' as const }] : []),
      ...engineTabs.filter((tab) => !tab.deviceId).map((tab) => ({ kind: 'plugin-engine' as const, providerId: tab.providerId })),
    ];
    return withRemoteModelGroupRailItems(withRemotePluginEngineRailItems(
      [...items.slice(0, all + 1), ...inserted, ...items.slice(all + 1)], engineTabs), groupTabs);
  }, [entries, boundPluginEntries, catalogProviderOrder, localRailItems, remoteGroups, hasModelGroupsView, pluginEngineTabsKey, deviceModelGroupTabsKey, foldedProviderIds, mekaHub?.showCollectionTab, mekaHub?.catalog, mekaHub?.managedShareIds, remoteSources?.active]);
  const railListed = rail.kind === 'all' || railItems.some((item) => railItemKey(item) === railItemKey(rail));
  useEffect(() => {
    if (railListed || restoredRailKeyRef.current === railItemKey(rail)) return;
    setRail({ kind: 'all' });
  }, [rail, railListed]);
  const remoteActiveDeviceId = remoteSources?.active?.deviceId ?? null;
  const remoteActiveProviderId = remoteSources?.active?.providerId ?? null;
  const remoteRail = useMemo<UnifiedRailFilter | null>(
    () =>
      remoteActiveDeviceId !== null && remoteActiveProviderId !== null
        ? { kind: 'remote-provider', deviceId: remoteActiveDeviceId, providerId: remoteActiveProviderId }
        : null,
    [remoteActiveDeviceId, remoteActiveProviderId],
  );
  const effectiveRail = remoteRail ?? (query.trim() || !railListed ? RAIL_ALL : rail);
  const mekaCollectionRailSelected =
    remoteRail === null &&
    railListed &&
    effectiveRail.kind === 'provider' &&
    effectiveRail.providerId === MEKA_MANAGED_MODEL_PROVIDER_ID &&
    !!mekaHub?.showCollectionTab;
  const remoteListPending = remoteRail !== null && !remoteSources?.ready;
  const hasAllRecentTab = selectionPolicy !== 'official' && !deviceId;
  const hasAllFavoritesTab = selectionPolicy !== 'official';
  const allCellOpen = effectiveRail.kind === 'all' && !query.trim() && (hasAllRecentTab || hasAllFavoritesTab);
  const pickedAllSub = subPicks[ALL_CELL_KEY];
  const allSub = !allCellOpen ? null
    : pickedAllSub === ALL_SUB_RECENT && hasAllRecentTab ? ALL_SUB_RECENT
      : pickedAllSub === ALL_SUB_FAVORITES && hasAllFavoritesTab ? ALL_SUB_FAVORITES
        : ALL_SUB_ALL;
  const routeCellOpen = effectiveRail.kind === 'model-groups' && !effectiveRail.deviceId && mergedRouteIds.length > 0;
  const hasUserRoutes = modelGroupsView !== undefined;
  const pickedRouteSub = subPicks[ROUTE_CELL_KEY];
  const routeSub = !routeCellOpen ? null
    : pickedRouteSub === ROUTE_GROUPS && hasUserRoutes ? ROUTE_GROUPS
      : pickedRouteSub && mergedRouteIds.includes(pickedRouteSub) ? pickedRouteSub
        : ROUTE_ALL;
  const selectedMergedPluginEngine = useMemo(
    () => (routeSub !== null && routeSub !== ROUTE_ALL && routeSub !== ROUTE_GROUPS
      ? mergedPluginEngines.find((engine) => engine.providerId === routeSub) ?? null
      : null),
    [routeSub, mergedPluginEngines],
  );
  const listRail = useMemo<UnifiedRailFilter>(
    () => (routeSub !== null && routeSub !== ROUTE_ALL && routeSub !== ROUTE_GROUPS && !selectedMergedPluginEngine
      ? { kind: 'provider', providerId: routeSub }
      : selectedMergedPluginEngine
        ? { kind: 'plugin-engine', providerId: selectedMergedPluginEngine.providerId }
        : allSub === ALL_SUB_RECENT
          ? { kind: 'recent' }
          : allSub === ALL_SUB_FAVORITES
            ? { kind: 'favorites' }
            : effectiveRail),
    [routeSub, selectedMergedPluginEngine, allSub, effectiveRail],
  );
  const routeAllEntries = useMemo(
    () => (routeSub === ROUTE_ALL ? entries.filter((entry) => isSourceRouteProviderId(entry.providerId)) : null),
    [routeSub, entries],
  );
  const handleRailSelect = useCallback(
    (item: UnifiedRailItem) => {
      railTouchedRef.current = true;
      if (item.kind === 'remote-provider') {
        setRail(RAIL_ALL);
        remoteSources?.onActivate({ deviceId: item.deviceId, providerId: item.providerId });
        return;
      }
      if (remoteSources?.active) remoteSources.onActivate(null);
      restoredRailKeyRef.current = null;
      setRail(item);
    },
    [remoteSources],
  );

  const isLiveRow = useCallback(
    (entry: UnifiedModelEntry, config: UnifiedRowConfig): boolean =>
      entryMatchesModelId(entry, selected.modelId) &&
      (selected.providerId === null || selected.providerId === entry.providerId) &&
      (liveEngineAgent == null || liveEngineAgent === config.agent),
    [liveEngineAgent, selected.modelId, selected.providerId],
  );

  const resolveStoredEntryWithAlias = useCallback(
    (providerId: string, modelId: string) => {
      const alias = resolveStoredProviderAlias?.(providerId, modelId);
      const aliased = alias ? resolveStoredModelEntry(resolvableEntries, alias.providerId, alias.modelId) : null;
      return aliased ?? resolveStoredModelEntry(resolvableEntries, providerId, modelId);
    },
    [resolvableEntries, resolveStoredProviderAlias],
  );

  const activeFavoriteUid = useMemo(() => {
    const item = favorites.find((favorite) => favorite.uid === selectedFavoriteUid);
    if (!item) return null;
    const entry = resolveStoredEntryWithAlias(item.providerId, item.modelId);
    return entry &&
      favoriteMatchesSelection({
        entry,
        item,
        selected,
        agent: liveEngineAgent,
        effort: selectedEffort,
        fast: fastMode,
        agentFastModeCapable,
      })
      ? item.uid
      : null;
  }, [
    resolveStoredEntryWithAlias,
    favorites,
    selectedFavoriteUid,
    selected.providerId,
    selected.modelId,
    liveEngineAgent,
    selectedEffort,
    fastMode,
    agentFastModeCapable,
  ]);

  const configOf = useCallback(
    (
      entry: UnifiedModelEntry,
      copy: ModelConfigCopy | undefined,
      railForConfig: UnifiedRailFilter,
    ): UnifiedRowConfig => {
      if (copy) {
        return resolveFavoriteRowConfig({ entry, item: copy, agentFastModeCapable });
      }
      void enginePrefsVersion;
      void memoryVersion;
      const isSelectedModelRow =
        entryMatchesModelId(entry, selected.modelId) &&
        (selected.providerId === null || selected.providerId === entry.providerId);
      const personalized = selectionPolicy === 'personalized';
      const resolved = resolveUnifiedRowConfig({
        entry,
        ...(personalized
          ? { engineOverride: entry.aliasEntries ? readEntryPreference(entry, entryModelIds(entry), getEngineOverride) : enginePreferenceModelIds(entry).map(id => getEngineOverride(entry.providerId, id)).find(value => value !== undefined) }
          : {}),
        ...(personalized
          ? {
              memoryEffort: (agent: AgentKind) =>
                readEntryPreference(entry, entryWireIds(entry, agent), (pid, id) => modelMemory?.getEffort(agent, pid, id)),
              memoryFast: (agent: AgentKind) =>
                readEntryPreference(entry, entryWireIds(entry, agent), (pid, id) => modelMemory?.getFast(agent, pid, id)),
            }
          : {}),
        agentFastModeCapable,
        ...(sessionAgent ? { pinnedEngine: engineOfAgentKind(sessionAgent) } : {}),
        ...(() => {
          if (isSelectedModelRow && liveEngineAgent) {
            return { forceEngine: engineOfAgentKind(liveEngineAgent) };
          }
          if (railForConfig.kind === 'engine' && entry.candidates.includes(railForConfig.agent)) {
            return { forceEngine: engineOfAgentKind(railForConfig.agent) };
          }
          return {};
        })(),
      });
      const live = isLiveRow(entry, resolved);
      const thinkingCustomized = resolved.agent === 'pi' && resolved.capability?.thinkingToggle === true &&
        (live ? !thinkingEnabled : modelMemory?.getThinking?.(
          resolved.agent, entry.providerId, resolved.wireModelId ?? entry.modelId,
        ) === false);
      const base = thinkingCustomized ? { ...resolved, customized: true } : resolved;
      if (!live) return base;
      const efforts: readonly string[] = base.efforts;
      const liveEffort =
        selectedEffort && efforts.includes(selectedEffort) ? selectedEffort : base.effort;
      const liveFast = base.fastCapable ? fastMode : false;
      if (liveEffort === base.effort && liveFast === base.fast) return base;
      return {
        ...base,
        effort: liveEffort,
        fast: liveFast,
        customized:
          base.customized ||
          !!liveFast ||
          (liveEffort !== null &&
            base.capability?.defaultEffort != null &&
            liveEffort !== base.capability.defaultEffort),
      };
    },
    [
      activeFavoriteUid,
      agentFastModeCapable,
      enginePrefsVersion,
      getEngineOverride,
      fastMode,
      isLiveRow,
      liveEngineAgent,
      memoryVersion,
      thinkingMemoryVersion,
      thinkingEnabled,
      modelMemory,
      selected.modelId,
      selected.providerId,
      selectedEffort,
      selectionPolicy,
      sessionAgent,
    ],
  );

  const effectiveEngineOf = useCallback(
    (entry: UnifiedModelEntry, favorite?: ModelConfigCopy): UnifiedEngine => {
      if (favorite) {
        return resolveFavoriteRowConfig({ entry, item: favorite }).engine;
      }
      void enginePrefsVersion;
      const isSelectedModelRow =
        entryMatchesModelId(entry, selected.modelId) &&
        (selected.providerId === null || selected.providerId === entry.providerId);
      return resolveUnifiedRowConfig({
        entry,
        ...(selectionPolicy === 'personalized'
          ? { engineOverride: entry.aliasEntries ? readEntryPreference(entry, entryModelIds(entry), getEngineOverride) : enginePreferenceModelIds(entry).map(id => getEngineOverride(entry.providerId, id)).find(value => value !== undefined) }
          : {}),
        ...(sessionAgent ? { pinnedEngine: engineOfAgentKind(sessionAgent) } : {}),
        ...(isSelectedModelRow && liveEngineAgent
          ? { forceEngine: engineOfAgentKind(liveEngineAgent) }
          : {}),
      }).engine;
    },
    [
      activeFavoriteUid,
      enginePrefsVersion,
      getEngineOverride,
      liveEngineAgent,
      selected.modelId,
      selected.providerId,
      selectionPolicy,
      sessionAgent,
    ],
  );

  const deviceFavoriteGroups = remoteSources?.groups;
  const unavailableDeviceIds = remoteSources?.unavailableDeviceIds;
  const deviceFavoritesEnabled =
    (!!remoteSources?.onSelectDeviceFavorite || !!mekaHub?.showCollectionTab) &&
    !remoteSources?.active &&
    selectionPolicy === 'personalized';
  const resolveDeviceFavorite = useMemo(() => {
    if (!deviceFavoritesEnabled) return undefined;
    return (item: ModelFavoriteItem): ForeignFavoriteRow | null => {
      if (mekaHub?.showCollectionTab && mekaProjectedRows.length > 0) {
        const matchedHub = matchStoredCopyToMekaHubRow(item, mekaProjectedRows, {
          homeDeviceId: favoritesHomeDeviceId,
          sharedFavoriteSources,
        });
        if (matchedHub) {
          const favorite: ModelFavoriteItem = {
            ...item,
            providerId: matchedHub.entry.providerId,
          };
          if (matchedHub.kind === 'acp') {
            return {
              entry: matchedHub.entry,
              favorite,
              agentDeviceId: matchedHub.sourceDeviceId ?? '',
              mekaHub: matchedHub,
              unavailable: true,
            };
          }
          const isManagedBuiltin = isManagedByMekaHub(mekaHub.catalog, {
            deviceId: matchedHub.sourceDeviceId,
            providerId: matchedHub.source.localProviderId,
          });
          if (isManagedBuiltin) {
            const blocked = !matchedHub.selectable;
            return {
              entry: matchedHub.entry,
              favorite,
              agentDeviceId: matchedHub.sourceDeviceId ?? '',
              mekaHub: matchedHub,
              ...(blocked ? { unavailable: true as const } : {}),
            };
          }
        }
      }
      const shareDeviceId = sharedFavoriteSources.get(item.providerId);
      const share = parseProviderShareFavoriteSource(item.providerId);
      const effectiveShareDeviceId =
        shareDeviceId ?? (share ? `share:${share.shareId}` : undefined);
      const source = share && effectiveShareDeviceId
        ? { deviceId: effectiveShareDeviceId, providerId: share.providerId }
        : agentDeviceOfFavorite(item.providerId, favoritesHomeDeviceId);
      if (!source) return null;
      const favorite: ModelFavoriteItem = { ...item, providerId: source.providerId };
      if (
        mekaHub?.showCollectionTab &&
        isManagedByMekaHub(mekaHub.catalog, {
          deviceId: source.deviceId,
          providerId: source.providerId,
        })
      ) {
        return {
          entry: unavailableFavoriteEntry(favorite),
          favorite,
          agentDeviceId: source.deviceId,
          unavailable: true,
        };
      }
      const group = deviceFavoriteGroups?.find((candidate) => candidate.deviceId === source.deviceId);
      if (group) {
        const ofProvider = group.entries.filter((candidate) => candidate.providerId === source.providerId);
        const entry = resolveStoredModelEntry(ofProvider, source.providerId, item.modelId);
        if (entry) return { entry, favorite, agentDeviceId: source.deviceId };
      }
      return unavailableDeviceIds?.includes(source.deviceId)
        ? {
            entry: unavailableFavoriteEntry(favorite),
            favorite,
            agentDeviceId: source.deviceId,
            unavailable: true,
          }
        : null;
    };
  }, [
    deviceFavoritesEnabled,
    favoritesHomeDeviceId,
    deviceFavoriteGroups,
    unavailableDeviceIds,
    sharedFavoriteSources,
    mekaProjectedRows,
    mekaHub?.showCollectionTab,
    mekaHub?.catalog,
    mekaHub?.isRemoteWorkspace,
  ]);

  const allPluginEnginesForFavorites = useMemo<readonly PluginEngineChoice[]>(() => {
    const base = pluginEngines?.engines ?? [];
    if (mekaProjectedRows.length === 0) return base;
    const extras: PluginEngineChoice[] = [];
    for (const row of mekaProjectedRows) {
      if (row.kind !== 'acp') continue;
      if (
        !base.some((engine) => isSamePluginEngineChoice(engine, row.engine)) &&
        !extras.some((engine) => isSamePluginEngineChoice(engine, row.engine))
      ) {
        extras.push(row.engine);
      }
    }
    return extras.length > 0 ? [...base, ...extras] : base;
  }, [pluginEngines?.engines, mekaProjectedRows]);

  const resolvePluginFavorite = useMemo(() => {
    if ((!pluginEngines && !mekaHub?.onSelectPluginEngine) || selectionPolicy === 'official') {
      return undefined;
    }
    return (item: ModelFavoriteItem, { localOnly = false } = {}): ResolvedPluginEngineFavorite | null => {
      const resolved = resolvePluginEngineFavorite(item, allPluginEnginesForFavorites, {
        localOnly,
        homeDeviceId: favoritesHomeDeviceId,
        sharedFavoriteSources,
        running: pluginEngines?.running,
        ...(resolveStoredPluginEngineAlias ? { resolveAlias: resolveStoredPluginEngineAlias } : {}),
      });
      if (
        resolved &&
        mekaHub?.showCollectionTab &&
        isManagedByMekaHub(mekaHub.catalog, {
          deviceId: resolved.engine.deviceId,
          providerId: resolved.engine.providerId,
        })
      ) {
        const matchedAcp = matchStoredCopyToMekaHubRow(item, mekaProjectedRows, {
          homeDeviceId: favoritesHomeDeviceId,
          sharedFavoriteSources,
        });
        if (!matchedAcp || matchedAcp.kind !== 'acp' || !matchedAcp.selectable) {
          return null;
        }
      }
      return resolved;
    };
  }, [
    pluginEngines,
    mekaHub?.onSelectPluginEngine,
    mekaHub?.showCollectionTab,
    mekaHub?.catalog,
    mekaHub?.isRemoteWorkspace,
    mekaProjectedRows,
    allPluginEnginesForFavorites,
    selectionPolicy,
    favoritesHomeDeviceId,
    sharedFavoriteSources,
    resolveStoredPluginEngineAlias,
  ]);
  const resolveBoundPluginFavorite = useCallback((item: ModelFavoriteItem): BoundPluginDisplayEntry | null => {
    if (deviceId || selectionPolicy !== 'personalized') return null;
    const providerId = pluginEngineHostProviderIdFromProviderId(item.providerId);
    if (!providerId?.startsWith('byok-')) return null;
    const provider = providers.find(candidate => candidate.id === providerId);
    const model = provider?.byokPluginModels?.find(candidate => candidate.id === item.modelId);
    return boundPluginDisplayEntry(providerId, item.modelId, model);
  }, [deviceId, selectionPolicy, providers]);
  const routeAllResolvableEntries = useMemo(
    () => (routeSub === ROUTE_ALL ? resolvableEntries.filter((entry) => isSourceRouteProviderId(entry.providerId)) : null),
    [routeSub, resolvableEntries],
  );
  const routeAllPluginFavorite = useMemo(() => {
    if (routeSub !== ROUTE_ALL || !resolvePluginFavorite || mergedPluginEngines.length === 0) return undefined;
    return (item: ModelFavoriteItem): ResolvedPluginEngineFavorite | null => {
      const resolved = resolvePluginFavorite(item, { localOnly: true });
      return resolved && mergedPluginEngines.some((engine) => isSamePluginEngineChoice(engine, resolved.engine))
        ? resolved
        : null;
    };
  }, [routeSub, resolvePluginFavorite, mergedPluginEngines]);
  const defaultPluginModelLabel = t('newChat.pluginEngines.defaultModel');
  const matchesPluginFavorite = useCallback(
    (resolved: ResolvedPluginEngineFavorite, q: string) =>
      matchesPluginEngineFavoriteQuery(resolved, q, defaultPluginModelLabel),
    [defaultPluginModelLabel],
  );

  const homeStoredFavorites = useMemo<readonly ModelFavoriteItem[]>(() => {
    if (selectionPolicy === 'official') return NO_FAVORITES;
    if (preferenceStore) return preferenceStore.favorites.items;
    if (remoteSources?.favoritesDeviceId) return remoteFavorites.items;
    return storedFavorites;
  }, [selectionPolicy, preferenceStore, remoteSources?.favoritesDeviceId, remoteFavorites.items, storedFavorites]);

  const mekaHubGroupMeta = useMemo(() => {
    if (!mekaHub?.showCollectionTab) return null;
    const assigned = mekaHub.catalog.assignedGroup;
    return {
      label: assigned ? `Cindy Meka · ${assigned.name}` : 'Cindy Meka',
      paused: assigned?.status === 'paused',
    };
  }, [mekaHub?.showCollectionTab, mekaHub?.catalog.assignedGroup]);

  const mekaHubFavoriteRows = useMemo<BuiltInUnifiedListRow[]>(() => {
    if (deferCatalog || !mekaHub?.showCollectionTab || selectionPolicy === 'official') return [];
    const rows: BuiltInUnifiedListRow[] = [];
    for (const item of homeStoredFavorites) {
      const matched = matchStoredCopyToMekaHubRow(item, mekaProjectedRows, {
        homeDeviceId: favoritesHomeDeviceId,
        sharedFavoriteSources,
      });
      if (!matched) continue;
      rows.push({
        anchor: {
          kind: 'fav',
          uid: item.uid,
          providerId: matched.entry.providerId,
          modelId: matched.entry.modelId,
        },
        entry: matched.entry,
        favorite: { ...item, providerId: matched.entry.providerId },
        mekaHub: matched,
        ...(matched.selectable ? {} : { unavailable: true as const }),
      });
    }
    return rows;
  }, [
    deferCatalog,
    mekaHub?.showCollectionTab,
    selectionPolicy,
    homeStoredFavorites,
    mekaProjectedRows,
    favoritesHomeDeviceId,
    sharedFavoriteSources,
  ]);

  const mekaHubMainRows = useMemo<BuiltInUnifiedListRow[]>(() => {
    if (deferCatalog || !mekaHub?.showCollectionTab) return [];
    return mekaProjectedRows.map((row): BuiltInUnifiedListRow => ({
      anchor: row.anchor,
      entry: row.entry,
      mekaHub: row,
      ...(row.selectable ? {} : { unavailable: true as const }),
    }));
  }, [deferCatalog, mekaHub?.showCollectionTab, mekaProjectedRows]);

  const listedSections = useMemo<UnifiedListSection[]>(
    () => {
      if (deferCatalog) return [];
      if (mekaCollectionRailSelected && mekaHub) {
        const result: ReturnType<typeof buildUnifiedListSections> = [];
        if (mekaHubFavoriteRows.length > 0) {
          result.push({ key: 'favorites', kind: 'favorites', rows: mekaHubFavoriteRows });
        }
        if (mekaHubMainRows.length > 0 && mekaHubGroupMeta) {
          result.push({
            key: 'group:meka-hub',
            kind: 'group',
            mekaHubGroup: mekaHubGroupMeta,
            rows: mekaHubMainRows,
          });
        }
        return result;
      }
      if (routeAllEntries) {
        return buildUnifiedListSections({
          entries: routeAllEntries,
          favorites,
          ...(routeAllPluginFavorite
            ? {
                resolvePluginEngineFavorite: routeAllPluginFavorite,
                matchesPluginEngineFavorite: matchesPluginFavorite,
              }
            : {}),
          query: '',
          rail: RAIL_ALL,
          effectiveEngineOf,
          providerOrder,
          ...(routeAllResolvableEntries && routeAllResolvableEntries !== routeAllEntries
            ? { resolveEntries: routeAllResolvableEntries }
            : {}),
          ...(resolveStoredProviderAlias ? { resolveStoredProviderAlias } : {}),
        });
      }
      const base = buildUnifiedListSections({
        entries,
        boundPluginEntries,
        favorites: mekaPickerContains && scope === 'draft' ? favorites.filter(item =>
          mekaFavoriteHasCandidate(entries, providers, mekaPickerContains, item.providerId, item.modelId, item.agent === 'cc' ? 'claude-code' : item.agent),
        ) : favorites,
        recentModels,
        resolveBoundPluginFavorite,
        ...(resolveDeviceFavorite ? { resolveForeignFavorite: resolveDeviceFavorite } : {}),
        ...(resolvePluginFavorite
          ? {
              resolvePluginEngineFavorite: resolvePluginFavorite,
              matchesPluginEngineFavorite: matchesPluginFavorite,
            }
          : {}),
        query,
        matchesQuery: (entry, q) => {
          if (matchesModelName({ id: entry.modelId, displayName: entry.displayName, description: entry.description }, q, t)) return true;
          if ('recommended' in entry) return false;
          const provider = providers.find(item => item.id === entry.providerId);
          return [provider?.name, provider?.byokPluginEngine?.name].some(value => value?.toLowerCase().includes(q));
        },
        rail: listRail,
        effectiveEngineOf,
        providerOrder: catalogProviderOrder,
        ...(foldedProviderIds?.size ? { listHiddenProviderIds: foldedProviderIds } : {}),
        ...(resolvableEntries !== entries ? { resolveEntries: resolvableEntries } : {}),
        ...(resolveStoredProviderAlias ? { resolveStoredProviderAlias } : {}),
      });

      if (listRail.kind === 'recent' && mekaHub?.showCollectionTab && mekaProjectedRows.length > 0) {
        const existingRecentKeys = new Set(
          base
            .filter((section) => section.kind === 'recent')
            .flatMap((section) => section.rows.map((row) => anchorKey(row.anchor))),
        );
        const mekaRecentRows: BuiltInUnifiedListRow[] = [];
        for (const item of recentModels) {
          const matched = matchStoredCopyToMekaHubRow(item, mekaProjectedRows, {
            homeDeviceId: favoritesHomeDeviceId,
            sharedFavoriteSources,
          });
          if (!matched) continue;
          if (query.trim() && !matchesMekaHubProjectedRowQuery(matched, query, t)) continue;
          const anchor: UnifiedAnchor = {
            kind: 'recent',
            key: modelConfigCopyIdentity(item),
            providerId: matched.entry.providerId,
            modelId: matched.entry.modelId,
          };
          if (existingRecentKeys.has(anchorKey(anchor))) continue;
          mekaRecentRows.push({
            anchor,
            entry: matched.entry,
            recent: { ...item, providerId: matched.entry.providerId },
            mekaHub: matched,
            ...(matched.selectable ? {} : { unavailable: true as const }),
          });
        }
        if (mekaRecentRows.length > 0) {
          const existingSection = base.find((section) => section.kind === 'recent');
          if (existingSection) {
            return base.map((section) =>
              section.kind === 'recent'
                ? {
                    ...section,
                    rows: [...section.rows, ...mekaRecentRows]
                      .sort((a, b) => (b.recent?.usedAt ?? 0) - (a.recent?.usedAt ?? 0))
                      .slice(0, 5),
                  }
                : section,
            );
          }
          return [
            {
              key: 'recent',
              kind: 'recent',
              rows: [...mekaRecentRows]
                .sort((a, b) => (b.recent?.usedAt ?? 0) - (a.recent?.usedAt ?? 0))
                .slice(0, 5),
            },
          ];
        }
      }

      if (
        listRail.kind === 'all' &&
        mekaHub?.showCollectionTab &&
        mekaHubGroupMeta &&
        mekaProjectedRows.length > 0
      ) {
        const localPluginVisible = visiblePluginEngines?.engines ?? [];
        const dedupedMekaRows: BuiltInUnifiedListRow[] = [];
        for (const projected of mekaProjectedRows) {
          if (query.trim() && !matchesMekaHubProjectedRowQuery(projected, query, t)) continue;
          if (projected.sourceDeviceId === null) {
            if (
              projected.kind === 'builtin' &&
              entries.some(
                (entry) =>
                  entry.providerId === projected.entry.providerId &&
                  !foldedProviderIds?.has(entry.providerId) &&
                  entryMatchesModelId(entry, projected.entry.modelId),
              )
            ) {
              continue;
            }
            if (
              projected.kind === 'acp' &&
              localPluginVisible.some((engine) => isSamePluginEngineChoice(engine, projected.engine))
            ) {
              continue;
            }
          }
          dedupedMekaRows.push({
            anchor: projected.anchor,
            entry: projected.entry,
            mekaHub: projected,
            ...(projected.selectable ? {} : { unavailable: true as const }),
          });
        }
        if (dedupedMekaRows.length > 0) {
          return [
            ...base,
            {
              key: 'group:meka-hub',
              kind: 'group',
              mekaHubGroup: mekaHubGroupMeta,
              rows: dedupedMekaRows,
            },
          ];
        }
      }
      return base;
    },
    [
      deferCatalog,
      mekaCollectionRailSelected,
      mekaHub,
      mekaHubFavoriteRows,
      mekaHubMainRows,
      mekaHubGroupMeta,
      mekaProjectedRows,
      entries,
      boundPluginEntries,
      providers,
      resolvableEntries,
      resolveStoredProviderAlias,
      favorites,
      recentModels,
      resolveDeviceFavorite,
      resolvePluginFavorite,
      resolveBoundPluginFavorite,
      matchesPluginFavorite,
      query,
      listRail,
      routeAllEntries,
      routeAllResolvableEntries,
      routeAllPluginFavorite,
      effectiveEngineOf,
      providerOrder,
      catalogProviderOrder,
      t,
      foldedProviderIds,
      scope,
      mekaPickerContains,
      favoritesHomeDeviceId,
      sharedFavoriteSources,
      visiblePluginEngines,
    ],
  );
  const hiddenSections = useMemo(
    () =>
      deferCatalog || (listRail.kind !== 'all' && listRail.kind !== 'provider')
        ? []
        : buildUnifiedListSections({
            entries: hiddenEntries,
            favorites: [],
            query,
            matchesQuery: (entry, q) => matchesModelName({
              id: entry.modelId, displayName: entry.displayName, description: entry.description,
            }, q, t),
            rail: listRail,
            effectiveEngineOf,
            providerOrder,
          }).map((section) => ({ ...section, key: `hidden:${section.key}`, hidden: true as const })),
    [deferCatalog, hiddenEntries, query, listRail, effectiveEngineOf, providerOrder, t],
  );
  const hiddenPluginRowCount = useMemo(() => {
    if (deferCatalog || listRail.kind !== 'all' || !hiddenLocalPluginEngines.length) return 0;
    return matchPluginEngineRows(
      hiddenLocalPluginEngines, query,
      (engine) => activePluginEngineModelId(pluginEngines?.active, engine),
      defaultPluginModelLabel.toLowerCase(),
    );
  }, [deferCatalog, listRail.kind, hiddenLocalPluginEngines, query, pluginEngines?.active, defaultPluginModelLabel]);
  const hiddenRowCount = hiddenSections.reduce((count, section) => count + section.rows.length, hiddenPluginRowCount);
  const selectedIsHidden = (hiddenPluginRowCount > 0 && !!activeHiddenPluginEngine) || hiddenSections.some((section) =>
    section.rows.some((row) =>
      !row.boundPluginOnly && !row.pluginEngine && row.entry.providerId === selected.providerId && entryMatchesModelId(row.entry, selected.modelId)));
  const hiddenShown = hiddenRowCount > 0 && (hiddenExpanded || selectedIsHidden || query.trim() !== '');
  const brandRailKey = effectiveRail.kind === 'provider' && !query.trim() ? railItemKey(effectiveRail) : null;
  const brandTabs = useMemo<PickerSubTab[] | null>(() => {
    if (!brandRailKey) return null;
    const brands = new Map<string, NonNullable<ReturnType<typeof modelBrand>>>();
    if (mekaCollectionRailSelected && mekaHub) {
      for (const brand of collectMekaHubBrandsFromProjectedRows(mekaProjectedRows)) {
        if (!brands.has(brand.key)) brands.set(brand.key, brand);
      }
    } else {
      for (const section of listedSections) {
        for (const row of section.rows) {
          const brand = row.pluginEngine ? undefined : modelBrand({ id: row.entry.modelId });
          if (brand && !brands.has(brand.key)) brands.set(brand.key, brand);
        }
      }
    }
    if (mekaCollectionRailSelected && mekaHub) {
      const showMekaBrandTabs =
        brands.size >= MODEL_BRAND_TABS_FROM ||
        (brands.size >= 2 && mekaProjectedRows.length >= MEKA_HUB_BRAND_TABS_MIN_ROWS);
      if (!showMekaBrandTabs) return null;
    } else if (brands.size < MODEL_BRAND_TABS_FROM) {
      return null;
    }
    const marks = [...brands.values()].map((brand) => ({
      id: `brand:${brand.key}`, name: localizedBrandName(brand, t), ...(brand.logoKind ? { logoKind: brand.logoKind } : {}),
    })) as unknown as ProviderView[];
    return [
      { key: BRAND_ALL, label: t('newChat.modelSelector.unified.railAll'), icon: <LayoutGrid size={15} /> },
      ...marks.map((mark) => ({
        key: mark.id.slice('brand:'.length), label: mark.name, icon: <ProviderRailMark providerId={mark.id} providers={marks} />,
      })),
    ];
  }, [brandRailKey, mekaCollectionRailSelected, mekaHub, mekaProjectedRows, listedSections, t]);
  const pickedBrand = brandRailKey ? subPicks[brandRailKey] : undefined;
  const activeBrand = brandTabs && pickedBrand && brandTabs.some((tab) => tab.key === pickedBrand) ? pickedBrand : BRAND_ALL;
  const pickBrand = useCallback((railKey: string, brand: string) => {
    subTouchedRef.current = true;
    const sub = brand === BRAND_ALL ? null : brand;
    setSubPicks((previous) => Object.fromEntries([
      ...Object.entries(previous).filter(([key]) => key !== railKey),
      ...(sub ? [[railKey, sub] as [string, string]] : []),
    ]));
  }, []);
  const allTabs = useMemo<PickerSubTab[] | null>(() => (allSub === null ? null : [
    { key: ALL_SUB_ALL, label: t('newChat.modelSelector.unified.railAll'), icon: <LayoutGrid size={15} /> },
    ...(hasAllRecentTab ? [{ key: ALL_SUB_RECENT, label: t('newChat.modelSelector.unified.railRecent'), icon: <History size={15} /> }] : []),
    ...(hasAllFavoritesTab ? [{
      key: ALL_SUB_FAVORITES,
      label: t('newChat.modelSelector.unified.railFavorites'),
      icon: <Star size={15} fill={allSub === ALL_SUB_FAVORITES ? 'currentColor' : 'none'} />,
    }] : []),
  ]), [allSub, hasAllRecentTab, hasAllFavoritesTab, t]);
  const routeTabs = useMemo<PickerSubTab[] | null>(() => (routeSub === null ? null : [
    { key: ROUTE_ALL, label: t('newChat.modelSelector.unified.railAll'), icon: <LayoutGrid size={15} /> },
    ...(hasUserRoutes ? [{ key: ROUTE_GROUPS, label: t('modelGroups.picker.autoTab'), icon: <Sparkles size={15} /> }] : []),
    ...mergedRouteIds.map((providerId) => {
      const mergedEngine = mergedPluginEngines.find((engine) => engine.providerId === providerId);
      if (mergedEngine) {
        const full = pluginEngineChoiceLabel(mergedEngine);
        const short = routeTabLabel?.(providerId)?.trim() || full;
        return {
          key: providerId,
          label: short,
          ...(full && full !== short ? { tip: full } : {}),
          icon: (
            <RouteSourceMark markSize={14}>
              <PluginEngineIcon iconDataUrl={mergedEngine.iconDataUrl} size={14} />
            </RouteSourceMark>
          ),
        };
      }
      const full = providerHeading(providerId);
      const short = routeTabLabel?.(providerId)?.trim() || full;
      return {
        key: providerId,
        label: short,
        ...(full && full !== short ? { tip: full } : {}),
        icon: (
          <RouteSourceMark markSize={14}>
            <ProviderRailMark providerId={providerId} providers={providers} />
          </RouteSourceMark>
        ),
      };
    }),
  ]), [routeSub, hasUserRoutes, mergedRouteIds, mergedPluginEngines, pluginEngineChoiceLabel, providerHeading, routeTabLabel, providers, t]);
  const sections = useMemo(() => {
    const all = hiddenShown ? [...listedSections, ...hiddenSections] : listedSections;
    if (activeBrand === BRAND_ALL) return all;
    return all
      .map((section) => ({
        ...section,
        rows: section.rows.filter((row) =>
          row.mekaHub
            ? row.mekaHub.brand?.key === activeBrand
            : !row.pluginEngine && modelBrand({ id: row.entry.modelId })?.key === activeBrand,
        ),
      }))
      .filter((section) => section.rows.length > 0);
  }, [hiddenShown, listedSections, hiddenSections, activeBrand]);

  const favoriteBalanceSources = useMemo(() => {
    const sources: PickerBalanceSource[] = [];
    const seen = new Map<string, Set<string>>();
    for (const section of sections) {
      for (const row of section.rows) {
        const deviceId = row.agentDeviceId;
        if (!deviceId || row.unavailable) continue;
        const providerId = row.entry.providerId;
        const provider = remoteGroups?.find(group => group.deviceId === deviceId)?.providers.find(item => item.id === providerId);
        if (!provider || seen.get(deviceId)?.has(providerId)) continue;
        const deviceProviders = seen.get(deviceId) ?? new Set<string>();
        deviceProviders.add(providerId);
        seen.set(deviceId, deviceProviders);
        sources.push({ provider, deviceId, group: providerGroupUsage?.(deviceId, providerId) });
      }
    }
    return sources;
  }, [sections, remoteGroups, providerGroupUsage]);

  const closeFlyout = useCallback(() => {
    setFlyAnchor(null);
    setFlyAnchorEl(null);
  }, []);
  useEffect(() => {
    favoriteFeedbackMountedRef.current = true;
    return () => {
      favoriteFeedbackMountedRef.current = false;
      if (favoriteTimerRef.current !== null) clearTimeout(favoriteTimerRef.current);
      favoriteTimerRef.current = null;
    };
  }, []);

  const [mekaOptimistic, setMekaOptimistic] = useState<UnifiedOptimisticConfig | null>(null);
  const [mekaAcpEffortOverrides, setMekaAcpEffortOverrides] = useState<Readonly<Record<string, PluginEngineEffort>>>({});
  const prefetchedHubSourceIdsRef = useRef<Set<string>>(new Set());

  const isMekaRowSelected = useCallback(
    (row: BuiltInUnifiedListRow): boolean => {
      if (!row.mekaHub || !mekaHub) return false;
      if (row.favorite) return false;
      if (row.recent) {
        if (!isMekaHubProjectedRowSelected(row.mekaHub, mekaHub.activeSelection)) return false;
        if (row.mekaHub.kind === 'acp') {
          const recentEffort = row.recent.effort ?? null;
          const activeEffort = mekaHub.activeSelection.effort ?? pluginEngines?.active?.effort ?? null;
          return recentEffort === activeEffort;
        }
        const activeAgent = mekaHub.activeSelection.agent ?? liveEngineAgent;
        if (activeAgent && activeAgent !== agentKindOfEngine(row.recent.agent)) return false;
        const activeEffort = mekaHub.activeSelection.effort ?? selectedEffort ?? null;
        if (activeEffort !== null && (row.recent.effort ?? null) !== activeEffort) return false;
        const activeFast = mekaHub.activeSelection.fast ?? fastMode ?? false;
        return (row.recent.fast ?? false) === activeFast;
      }
      return isMekaHubProjectedRowSelected(row.mekaHub, mekaHub.activeSelection);
    },
    [fastMode, liveEngineAgent, mekaHub, pluginEngines?.active?.effort, selectedEffort],
  );

  const isSelectedRow = useCallback(
    (anchor: UnifiedAnchor, entry: UnifiedModelEntry, row?: UnifiedListRow): boolean => {
      if (row && !row.boundPluginOnly && row.mekaHub) {
        return isMekaRowSelected(row);
      }
      if (anchor.kind === 'fav') return false;
      if (anchor.kind === 'recent') {
        const item = recentModels.find(
          (candidate) => modelConfigCopyIdentity(candidate) === anchor.key,
        );
        return (
          !!item &&
          favoriteMatchesSelection({
            entry,
            item,
            selected,
            agent: liveEngineAgent,
            effort: selectedEffort,
            fast: fastMode,
            agentFastModeCapable,
          })
        );
      }
      return (
        entryMatchesModelId(entry, selected.modelId) &&
        (selected.providerId === null || selected.providerId === anchor.providerId)
      );
    },
    [
      isMekaRowSelected,
      agentFastModeCapable,
      fastMode,
      liveEngineAgent,
      recentModels,
      selected.modelId,
      selected.providerId,
      selectedEffort,
    ],
  );

  const flashFavorite = (key: string) => {
    if (!favoriteFeedbackMountedRef.current) return;
    setJustFavorited(key);
    if (favoriteTimerRef.current !== null) clearTimeout(favoriteTimerRef.current);
    favoriteTimerRef.current = setTimeout(() => {
      favoriteTimerRef.current = null;
      setJustFavorited(null);
    }, FAVORITE_FEEDBACK_MS);
  };

  const {
    applyEngine,
    applyEffort,
    applyFast,
    resetToRecommended,
    addFavorite,
    removeFavorite,
    selectRow,
    pending: actionPending,
    optimistic: optimisticConfig,
    runExternal,
  } = useUnifiedRowActions({
    engineStore: preferenceStore?.engines,
    favoriteStore: isSharedProvider
      ? sharedFavorites.store
      : remoteSources ? agentDeviceFavorites.store : preferenceStore ? preferenceStore.favorites.store : deviceId ? remoteFavorites.store : undefined,
    onFavoriteError: () => toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed')),
    interactionDisabled,
    recordRecentUsage,
    resolveStoredIdentity,
    isLiveRow,
    liveEffort: selectedEffort,
    liveFast: fastMode,
    liveThinking: thinkingEnabled,
    modelMemory,
    onEffortChangeLive,
    onFastModeChangeLive,
    onThinkingChangeLive,
    onSelect: (providerId, id, effort, config) => {
      clearMekaHubSelectionOrigin(effectiveMekaOriginScopeKey);
      return onSelect(providerId, id, effort, config);
    },
    onConfigure,
    onSelectedFavoriteAnchorClear,
    sessionEngineFilter,
    sessionAgent,
    resolveEngineConfig: (entry, engine) =>
      resolveUnifiedRowConfig({
        entry,
        engineOverride: engine,
        memoryEffort: (agent) =>
          readEntryPreference(entry, entryWireIds(entry, agent), (pid, id) => modelMemory?.getEffort(agent, pid, id)),
        memoryFast: (agent) =>
          readEntryPreference(entry, entryWireIds(entry, agent), (pid, id) => modelMemory?.getFast(agent, pid, id)),
        agentFastModeCapable,
      }),
    resolveFavoriteConfig: (entry, favorite) =>
      resolveFavoriteRowConfig({ entry, item: favorite, agentFastModeCapable }),
    resolveDefaultRowConfig: (entry) =>
      resolveUnifiedRowConfig({
        entry,
        ...(selectionPolicy === 'personalized'
          ? { engineOverride: entry.aliasEntries ? readEntryPreference(entry, entryModelIds(entry), getEngineOverride) : enginePreferenceModelIds(entry).map(id => getEngineOverride(entry.providerId, id)).find(value => value !== undefined) }
          : {}),
        agentFastModeCapable,
        ...(sessionAgent ? { pinnedEngine: engineOfAgentKind(sessionAgent) } : {}),
      }),
    selectedFavoriteUid: activeFavoriteUid,
    onFavoriteFlash: flashFavorite,
    onBeforeRemoveFavorite: (anchor) => {
      if (sameAnchor(flyAnchor, anchor)) closeFlyout();
    },
  });

  const pluginFavoriteEncodeOptions = useMemo(
    () => ({
      homeDeviceId: favoritesHomeDeviceId,
      shareFavoriteKeys,
      wireLimit: !!favoritesListDeviceId,
    }),
    [favoritesHomeDeviceId, shareFavoriteKeys, favoritesListDeviceId],
  );
  const selectPluginEngineFavorite = (resolved: ResolvedPluginEngineFavorite) => {
    const isManagedHubPlugin =
      !!mekaHub?.showCollectionTab &&
      isManagedByMekaHub(mekaHub.catalog, {
        deviceId: resolved.engine.deviceId,
        providerId: resolved.engine.providerId,
      });
    if (isManagedHubPlugin && mekaHub) {
      const matchedAcp = mekaProjectedRows.find(
        (candidate): candidate is Extract<MekaHubProjectedRow, { kind: 'acp' }> =>
          candidate.kind === 'acp' &&
          candidate.sourceDeviceId === (resolved.engine.deviceId ?? null) &&
          candidate.engine.providerId === resolved.engine.providerId &&
          (candidate.pluginRow.id === resolved.row.id ||
            candidate.model.modelKey === resolved.row.id),
      );
      if (
        !matchedAcp ||
        !matchedAcp.selectable ||
        !mekaHub.onSelectPluginEngine
      ) {
        return;
      }
      markSelectedFromMekaHub(
        {
          deviceId: resolved.engine.deviceId ?? null,
          providerId: resolved.engine.providerId,
          modelId: resolved.row.id,
        },
        effectiveMekaOriginScopeKey,
      );
      void runExternal(async () => {
        const result = mekaHub.onSelectPluginEngine!({
          providerId: resolved.engine.providerId,
          modelId: resolved.row.id,
          ...(resolved.effort ? { effort: resolved.effort } : {}),
          ...(resolved.engine.deviceId ? { deviceId: resolved.engine.deviceId } : {}),
        });
        const applied = typeof result === 'object' ? await result : result;
        if (applied !== false && recordRecentUsage) {
          recordRecentModel({
            providerId: encodeMekaHubRecentProviderId(matchedAcp, shareFavoriteKeys),
            modelId: resolved.row.id,
            agent: PLUGIN_ENGINE_FAVORITE_WIRE_AGENT,
            ...(resolved.effort ? { effort: resolved.effort } : {}),
          });
        }
        return applied;
      });
      return;
    }
    if (!pluginEngines) return;
    clearMekaHubSelectionOrigin(effectiveMekaOriginScopeKey);
    void runExternal(async () => {
      const result = pluginEngines.onSelect({
        providerId: resolved.engine.providerId,
        modelId: resolved.row.id,
        ...(resolved.effort ? { effort: resolved.effort } : {}),
        ...(resolved.engine.deviceId ? { deviceId: resolved.engine.deviceId } : {}),
      });
      const applied = typeof result === 'object' ? await result : result;
      if (applied !== false) onPluginEnginePicked?.();
      return applied;
    });
  };
  const storedPluginFavoriteTarget = (
    engine: PluginEngineChoice,
    modelId?: string,
  ): { providerId: string; modelId: string; deviceId?: string } | null => {
    if (!isSourceRouteProviderId(engine.providerId)) {
      return {
        providerId: engine.providerId,
        modelId: modelId ?? '',
        ...(engine.deviceId ? { deviceId: engine.deviceId } : {}),
      };
    }
    if (!resolveStoredPluginEngineIdentity) return null;
    if (modelId !== undefined) {
      return resolveStoredPluginEngineIdentity(engine.providerId, modelId);
    }
    for (const model of engine.models) {
      const target = resolveStoredPluginEngineIdentity(engine.providerId, model.id);
      if (target && pluginEngineFavoriteProviderId(target, pluginFavoriteEncodeOptions) !== null) {
        return target;
      }
    }
    if (engine.defaultModelAllowed !== false) {
      const target = resolveStoredPluginEngineIdentity(engine.providerId, PLUGIN_ENGINE_DEFAULT_MODEL);
      if (target && pluginEngineFavoriteProviderId(target, pluginFavoriteEncodeOptions) !== null) {
        return target;
      }
    }
    return null;
  };
  const removePluginEngineFavorite = (uid: string) => {
    if (flyAnchor?.kind === 'fav' && flyAnchor.uid === uid) closeFlyout();
    void runExternal(async () => {
      try {
        await homeFavoriteStore.remove(uid);
      } catch {
        toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed'));
        return false;
      }
    });
  };
  const pluginEngineFavoritesController: PluginEngineFavoritesController | undefined =
    (pluginEngines || mekaHub?.onSelectPluginEngine) && selectionPolicy === 'personalized'
      ? {
          canFavorite: (engine, modelId) => {
            const target = storedPluginFavoriteTarget(engine, modelId);
            return !!target && pluginEngineFavoriteProviderId(target, pluginFavoriteEncodeOptions) !== null;
          },
          addFavorite: (engine, modelId, effort, flashKey) => {
            const target = storedPluginFavoriteTarget(engine, modelId);
            if (!target) return;
            const config = pluginEngineFavoriteConfig(
              target,
              target.modelId,
              effort,
              pluginFavoriteEncodeOptions,
            );
            if (!config) return;
            void runExternal(async () => {
              try {
                await homeFavoriteStore.add(config);
                flashFavorite(flashKey);
              } catch {
                toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed'));
                return false;
              }
            });
          },
          removeFavorite: removePluginEngineFavorite,
          updateFavoriteEffort: (resolved, nextEffort) => {
            if (nextEffort === resolved.effort) return true;
            return runExternal(async () => {
              const activePlugin =
                pluginEngines?.active ??
                (mekaHub?.activeSelection.agent === 'acp' && mekaHub.activeSelection.providerId
                  ? {
                      providerId: mekaHub.activeSelection.providerId,
                      modelId: mekaHub.activeSelection.modelId,
                      ...(mekaHub.activeSelection.deviceId
                        ? { deviceId: mekaHub.activeSelection.deviceId }
                        : {}),
                      ...(mekaHub.activeSelection.effort &&
                      isPluginEngineEffort(mekaHub.activeSelection.effort)
                        ? { effort: mekaHub.activeSelection.effort }
                        : {}),
                    }
                  : null);
              const live = isPluginEngineFavoriteActive(
                resolved,
                activePlugin,
                pluginEngines?.running,
              );
              const selectionBase = {
                providerId: resolved.engine.providerId,
                modelId: resolved.row.id,
                ...(resolved.engine.deviceId ? { deviceId: resolved.engine.deviceId } : {}),
              };
              const applyEffort =
                mekaHub?.onConfigurePluginEngine ??
                pluginEngines?.onSelectEffort ??
                pluginEngines?.onSelect ??
                mekaHub?.onSelectPluginEngine;
              if (live && applyEffort) {
                try {
                  const res = applyEffort({ ...selectionBase, effort: nextEffort });
                  const applied = typeof res === 'object' ? await res : res;
                  if (applied === false) return false;
                } catch {
                  return false;
                }
              }
              try {
                await homeFavoriteStore.update(resolved.favorite.uid, { effort: nextEffort });
              } catch {
                if (live && resolved.effort && applyEffort) {
                  try {
                    await applyEffort({ ...selectionBase, effort: resolved.effort });
                  } catch {
                  }
                }
                toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed'));
                return false;
              }
            });
          },
          justFavoritedKey: justFavorited,
          configurationEnabled: configurationEnabled === true,
          interactionDisabled: interactionDisabled || actionPending,
        }
      : undefined;

  const harnessOnly = configurationEnabled === 'harness';

  const mekaMemoryFor = useCallback(
    (sourceDeviceId: string | null): ModelMemoryAccessors | undefined =>
      sourceDeviceId === null
        ? modelMemory
        : (preferenceStore?.memoryForLocation?.(sourceDeviceId) ??
            agentDeviceModelMemoryAccessors(sourceDeviceId)),
    [modelMemory, preferenceStore],
  );

  const isMekaBuiltinLive = useCallback(
    (meta: Extract<MekaHubProjectedRow, { kind: 'builtin' }>, config: UnifiedRowConfig): boolean => {
      if (!mekaHub) return false;
      if (meta.sourceDeviceId !== mekaHub.activeSelection.deviceId) return false;
      if (meta.source.localProviderId !== mekaHub.activeSelection.providerId) return false;
      if (mekaHub.activeSelection.agent === 'acp') return false;
      if (!entryMatchesModelId(meta.entry, mekaHub.activeSelection.modelId)) return false;
      const activeAgent = mekaHub.activeSelection.agent;
      return activeAgent === null || activeAgent === config.agent;
    },
    [mekaHub],
  );

  const isMekaAcpLive = useCallback(
    (meta: Extract<MekaHubProjectedRow, { kind: 'acp' }>): boolean => {
      if (!mekaHub) return false;
      if (meta.sourceDeviceId !== mekaHub.activeSelection.deviceId) return false;
      if (meta.engine.providerId !== mekaHub.activeSelection.providerId) return false;
      if (mekaHub.activeSelection.agent && mekaHub.activeSelection.agent !== 'acp') return false;
      return (
        mekaHub.activeSelection.modelId === meta.pluginRow.id ||
        mekaHub.activeSelection.modelId === meta.model.modelKey
      );
    },
    [mekaHub],
  );

  const mekaBuiltinConfigOf = useCallback(
    (row: BuiltInUnifiedListRow): UnifiedRowConfig => {
      const meta = row.mekaHub!;
      const copy = row.favorite ?? row.recent;
      if (copy) {
        return withOptimisticConfig(
          row.anchor,
          resolveFavoriteRowConfig({ entry: row.entry, item: copy, agentFastModeCapable }),
          mekaOptimistic ?? optimisticConfig,
        );
      }
      void enginePrefsVersion;
      void memoryVersion;
      void thinkingMemoryVersion;
      const rowMemory = mekaMemoryFor(meta.sourceDeviceId);
      const personalized = selectionPolicy === 'personalized';
      const lockedSessionAgent =
        scope === 'session' &&
        mekaHub &&
        !mekaHub.canSwitchBuiltinAgent &&
        isBuiltinMekaHubAgent(mekaHub.currentAgent) &&
        row.entry.candidates.includes(mekaHub.currentAgent)
          ? mekaHub.currentAgent
          : null;
      const isActiveModel =
        !!mekaHub &&
        meta.sourceDeviceId === mekaHub.activeSelection.deviceId &&
        meta.source.localProviderId === mekaHub.activeSelection.providerId &&
        mekaHub.activeSelection.agent !== 'acp' &&
        entryMatchesModelId(row.entry, mekaHub.activeSelection.modelId);
      const activeBuiltinAgent =
        isActiveModel &&
        mekaHub?.activeSelection.agent &&
        isBuiltinMekaHubAgent(mekaHub.activeSelection.agent)
          ? mekaHub.activeSelection.agent
          : null;
      const resolved = resolveUnifiedRowConfig({
        entry: row.entry,
        ...(personalized
          ? {
              engineOverride: enginePreferenceModelIds(row.entry)
                .map((id) => getEngineOverride(row.entry.providerId, id))
                .find((value) => value !== undefined),
              memoryEffort: (agent: AgentKind) =>
                readEntryPreference(row.entry, entryWireIds(row.entry, agent), (pid, id) =>
                  rowMemory?.getEffort(agent, pid, id),
                ),
              memoryFast: (agent: AgentKind) =>
                readEntryPreference(row.entry, entryWireIds(row.entry, agent), (pid, id) =>
                  rowMemory?.getFast(agent, pid, id),
                ),
            }
          : {}),
        agentFastModeCapable,
        ...(scope === 'session' && mekaHub && isBuiltinMekaHubAgent(mekaHub.currentAgent)
          ? { pinnedEngine: engineOfAgentKind(mekaHub.currentAgent) }
          : {}),
        ...(lockedSessionAgent
          ? { forceEngine: engineOfAgentKind(lockedSessionAgent) }
          : activeBuiltinAgent
            ? { forceEngine: engineOfAgentKind(activeBuiltinAgent) }
            : {}),
      });
      const live = meta.kind === 'builtin' && isMekaBuiltinLive(meta, resolved);
      const liveThinking =
        mekaHub?.activeSelection.thinkingEnabled !== undefined
          ? mekaHub.activeSelection.thinkingEnabled
          : thinkingEnabled;
      const thinkingCustomized =
        resolved.agent === 'pi' &&
        resolved.capability?.thinkingToggle === true &&
        (live
          ? !liveThinking
          : rowMemory?.getThinking?.(
              resolved.agent,
              row.entry.providerId,
              resolved.wireModelId ?? row.entry.modelId,
            ) === false);
      let base = thinkingCustomized ? { ...resolved, customized: true } : resolved;
      if (live) {
        const liveEffortVal = mekaHub?.activeSelection.effort ?? selectedEffort;
        const liveFastVal = mekaHub?.activeSelection.fast ?? fastMode;
        const efforts: readonly string[] = base.efforts;
        const nextEffort =
          liveEffortVal && efforts.includes(liveEffortVal) ? liveEffortVal : base.effort;
        const nextFast = base.fastCapable ? liveFastVal : false;
        if (nextEffort !== base.effort || nextFast !== base.fast) {
          base = {
            ...base,
            effort: nextEffort,
            fast: nextFast,
            customized:
              base.customized ||
              !!nextFast ||
              (nextEffort !== null &&
                base.capability?.defaultEffort != null &&
                nextEffort !== base.capability.defaultEffort),
          };
        }
      }
      return withOptimisticConfig(row.anchor, base, mekaOptimistic ?? optimisticConfig);
    },
    [
      agentFastModeCapable,
      enginePrefsVersion,
      fastMode,
      getEngineOverride,
      isMekaBuiltinLive,
      mekaHub,
      mekaMemoryFor,
      mekaOptimistic,
      memoryVersion,
      optimisticConfig,
      scope,
      selectedEffort,
      selectionPolicy,
      thinkingEnabled,
      thinkingMemoryVersion,
    ],
  );

  const mekaAcpEffortOf = useCallback(
    (row: BuiltInUnifiedListRow): PluginEngineEffort | null => {
      const meta = row.mekaHub;
      if (!meta || meta.kind !== 'acp') return null;
      if (
        mekaOptimistic &&
        mekaOptimistic.anchorKey === anchorKey(row.anchor) &&
        mekaOptimistic.effort &&
        isPluginEngineEffort(mekaOptimistic.effort) &&
        meta.pluginRow.efforts.includes(mekaOptimistic.effort)
      ) {
        return mekaOptimistic.effort;
      }
      if (row.favorite) {
        return resolvePluginEngineEffort(meta.engine, meta.pluginRow.id, row.favorite.effort);
      }
      if (row.recent) {
        return resolvePluginEngineEffort(meta.engine, meta.pluginRow.id, row.recent.effort);
      }
      if (isMekaAcpLive(meta)) {
        const liveEffort = mekaHub?.activeSelection.effort ?? pluginEngines?.active?.effort;
        if (liveEffort && isPluginEngineEffort(liveEffort) && meta.pluginRow.efforts.includes(liveEffort)) {
          return liveEffort;
        }
      }
      const override = mekaAcpEffortOverrides[meta.rowKey];
      if (override && meta.pluginRow.efforts.includes(override)) return override;
      return meta.pluginRow.defaultEffort ?? meta.pluginRow.efforts[0] ?? null;
    },
    [isMekaAcpLive, mekaAcpEffortOverrides, mekaHub?.activeSelection.effort, mekaOptimistic, pluginEngines?.active?.effort],
  );

  const encodeMekaFavoriteProviderId = useCallback(
    (meta: MekaHubProjectedRow): string | null => {
      if (meta.kind === 'acp') {
        return pluginEngineFavoriteProviderId(meta.engine, pluginFavoriteEncodeOptions);
      }
      if (meta.source.bindMode === 'local_self' || meta.sourceDeviceId === null) {
        return meta.source.localProviderId;
      }
      if (meta.source.bindMode === 'own_device') {
        try {
          return agentDeviceFavoriteSource({
            deviceId: meta.sourceDeviceId,
            providerId: meta.source.localProviderId,
          });
        } catch {
          return null;
        }
      }
      const shareKey = shareFavoriteKeys.get(meta.sourceDeviceId);
      if (!shareKey || shareKey.providerId !== meta.source.localProviderId) return null;
      return shareKey.sourceKey;
    },
    [pluginFavoriteEncodeOptions, shareFavoriteKeys],
  );

  const canFavoriteMekaRow = useCallback(
    (row: BuiltInUnifiedListRow): boolean => {
      if (selectionPolicy !== 'personalized' || !row.mekaHub) return false;
      if (row.favorite) return true;
      if (!row.mekaHub.selectable) return false;
      return encodeMekaFavoriteProviderId(row.mekaHub) !== null;
    },
    [encodeMekaFavoriteProviderId, selectionPolicy],
  );

  const recordMekaRecent = useCallback(
    (meta: MekaHubProjectedRow, agent: UnifiedEngine, modelId: string, effort: Effort | null, fast: boolean | 'ultrafast') => {
      if (!recordRecentUsage) return;
      const storedProviderId = encodeMekaHubRecentProviderId(meta, shareFavoriteKeys);
      recordRecentModel({
        providerId: storedProviderId,
        modelId,
        agent,
        ...(effort ? { effort } : {}),
        ...(fast ? { fast } : {}),
      });
    },
    [recordRecentUsage, shareFavoriteKeys],
  );

  const prefetchMekaSource = useCallback(
    (source: MekaProviderHubSharedSource) => {
      if (!mekaHub?.onPrefetchSharedSource) return;
      if (source.bindMode === 'local_self') return;
      if (prefetchedHubSourceIdsRef.current.has(source.sourceId)) return;
      prefetchedHubSourceIdsRef.current.add(source.sourceId);
      mekaHub.onPrefetchSharedSource(source);
    },
    [mekaHub],
  );

  useEffect(() => {
    if (!mekaCollectionRailSelected || !mekaHub?.onPrefetchSharedSource) return;
    for (const row of mekaProjectedRows) {
      if (
        row.source.providerKind === 'plugin' &&
        row.source.bindMode !== 'local_self' &&
        row.selectable
      ) {
        prefetchMekaSource(row.source);
      }
    }
  }, [mekaCollectionRailSelected, mekaHub?.onPrefetchSharedSource, mekaProjectedRows, prefetchMekaSource]);

  const selectMekaRow = useCallback(
    (row: BuiltInUnifiedListRow) => {
      const meta = row.mekaHub;
      if (!meta || !mekaHub || !meta.selectable) return;
      if (meta.kind === 'acp') {
        if (!mekaHub.onSelectPluginEngine) return;
        const effort = mekaAcpEffortOf(row);
        markSelectedFromMekaHub(
          {
            deviceId: meta.sourceDeviceId,
            providerId: meta.engine.providerId,
            modelId: meta.pluginRow.id,
          },
          effectiveMekaOriginScopeKey,
        );
        void runExternal(async () => {
          const result = mekaHub.onSelectPluginEngine!({
            providerId: meta.engine.providerId,
            modelId: meta.pluginRow.id,
            ...(meta.sourceDeviceId ? { deviceId: meta.sourceDeviceId } : {}),
            ...(effort ? { effort } : {}),
          });
          const applied = typeof result === 'object' ? await result : result;
          if (applied !== false) {
            recordMekaRecent(meta, PLUGIN_ENGINE_FAVORITE_WIRE_AGENT, meta.pluginRow.id, effort, false);
          }
          return applied;
        });
        return;
      }
      const config = mekaBuiltinConfigOf(row);
      const wireModelId = config.wireModelId ?? meta.entry.modelId;
      markSelectedFromMekaHub(
        {
          deviceId: meta.sourceDeviceId,
          providerId: meta.source.localProviderId,
          modelId: wireModelId,
        },
        effectiveMekaOriginScopeKey,
      );
      void runExternal(async () => {
        const result = mekaHub.onSelectSharedModel({
          source: meta.source,
          model: meta.model,
          agent: config.agent,
          wireModelId,
          deviceId: meta.sourceDeviceId,
          effort: config.effort ?? '',
          fast: config.fast,
          favoriteUid: row.favorite?.uid ?? null,
        });
        const applied = typeof result === 'object' ? await result : result;
        if (applied !== false) {
          recordMekaRecent(meta, config.engine, wireModelId, config.effort, config.fast);
        }
        return applied;
      });
    },
    [effectiveMekaOriginScopeKey, mekaAcpEffortOf, mekaBuiltinConfigOf, mekaHub, recordMekaRecent, runExternal],
  );

  const configureMekaBuiltinRow = useCallback(
    (
      meta: Extract<MekaHubProjectedRow, { kind: 'builtin' }>,
      nextConfig: UnifiedRowConfig,
      favoriteUid: string | null,
    ) => {
      if (!mekaHub) return Promise.resolve(true);
      const wireModelId = nextConfig.wireModelId ?? meta.entry.modelId;
      markSelectedFromMekaHub(
        {
          deviceId: meta.sourceDeviceId,
          providerId: meta.source.localProviderId,
          modelId: wireModelId,
        },
        effectiveMekaOriginScopeKey,
      );
      const apply = mekaHub.onConfigureSharedModel ?? mekaHub.onSelectSharedModel;
      return Promise.resolve(
        apply({
          source: meta.source,
          model: meta.model,
          agent: nextConfig.agent,
          wireModelId,
          deviceId: meta.sourceDeviceId,
          effort: nextConfig.effort ?? '',
          fast: nextConfig.fast,
          favoriteUid,
        }),
      );
    },
    [effectiveMekaOriginScopeKey, mekaHub],
  );

  const isMekaBuiltinFavoriteLive = useCallback(
    (row: BuiltInUnifiedListRow, config: UnifiedRowConfig): boolean => {
      const meta = row.mekaHub;
      if (!row.favorite || !meta || meta.kind !== 'builtin' || !mekaHub) return false;
      if (!isMekaBuiltinLive(meta, config)) return false;
      const activeUid = mekaHub.activeSelection.favoriteUid ?? selectedFavoriteUid ?? null;
      if (activeUid !== null) return activeUid === row.favorite.uid;
      const liveEff = mekaHub.activeSelection.effort ?? selectedEffort ?? null;
      const liveFst = mekaHub.activeSelection.fast ?? fastMode ?? false;
      return (config.effort ?? null) === liveEff && config.fast === liveFst;
    },
    [fastMode, isMekaBuiltinLive, mekaHub, selectedEffort, selectedFavoriteUid],
  );

  const isMekaAcpFavoriteLive = useCallback(
    (row: BuiltInUnifiedListRow): boolean => {
      const meta = row.mekaHub;
      if (!row.favorite || !meta || meta.kind !== 'acp' || !mekaHub) return false;
      if (!isMekaAcpLive(meta)) return false;
      const activeUid = mekaHub.activeSelection.favoriteUid ?? selectedFavoriteUid ?? null;
      if (activeUid !== null) return activeUid === row.favorite.uid;
      const favEffort = isPluginEngineEffort(row.favorite.effort)
        ? row.favorite.effort
        : (meta.pluginRow.defaultEffort ?? null);
      const liveEff = mekaHub.activeSelection.effort ?? pluginEngines?.active?.effort ?? null;
      return favEffort === liveEff;
    },
    [isMekaAcpLive, mekaHub, pluginEngines?.active?.effort, selectedFavoriteUid],
  );

  const applyMekaBuiltinEngine = useCallback(
    (row: BuiltInUnifiedListRow, config: UnifiedRowConfig, nextEngine: UnifiedEngine) => {
      const meta = row.mekaHub;
      if (!meta || meta.kind !== 'builtin' || !mekaHub) return;
      const nextAgent = agentKindOfEngine(nextEngine);
      if (!meta.entry.candidates.includes(nextAgent)) return;
      if (harnessOnly) {
        const nextConfig = resolveUnifiedRowConfig({
          entry: meta.entry,
          forceEngine: nextEngine,
          agentFastModeCapable,
        });
        if (!meta.selectable) return;
        const wireModelId = nextConfig.wireModelId ?? meta.entry.modelId;
        markSelectedFromMekaHub(
          {
            deviceId: meta.sourceDeviceId,
            providerId: meta.source.localProviderId,
            modelId: wireModelId,
          },
          effectiveMekaOriginScopeKey,
        );
        void runExternal(() =>
          mekaHub.onSelectSharedModel({
            source: meta.source,
            model: meta.model,
            agent: nextConfig.agent,
            wireModelId,
            deviceId: meta.sourceDeviceId,
            effort: nextConfig.effort ?? '',
            fast: nextConfig.fast,
            favoriteUid: row.favorite?.uid ?? null,
          }),
        );
        return;
      }
      if (row.favorite) {
        const nextFav: ModelFavoriteItem = { ...row.favorite, agent: nextEngine };
        const nextConfig = resolveFavoriteRowConfig({
          entry: meta.entry,
          item: nextFav,
          agentFastModeCapable,
        });
        const live = isMekaBuiltinFavoriteLive(row, config);
        void runExternal(async () => {
          try {
            await homeFavoriteStore.update(row.favorite!.uid, {
              agent: nextEngine,
              effort: nextConfig.effort ?? undefined,
              fast: nextConfig.fast === 'ultrafast' ? 'ultrafast' : nextConfig.fast ? true : undefined,
            });
          } catch {
            toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed'));
            return false;
          }
          if (live) {
            return configureMekaBuiltinRow(meta, nextConfig, row.favorite!.uid);
          }
          return true;
        });
        return;
      }
      const rowMemory = mekaMemoryFor(meta.sourceDeviceId);
      const nextConfig = resolveUnifiedRowConfig({
        entry: meta.entry,
        engineOverride: nextEngine,
        memoryEffort: (agent) =>
          readEntryPreference(meta.entry, entryWireIds(meta.entry, agent), (pid, id) =>
            rowMemory?.getEffort(agent, pid, id),
          ),
        memoryFast: (agent) =>
          readEntryPreference(meta.entry, entryWireIds(meta.entry, agent), (pid, id) =>
            rowMemory?.getFast(agent, pid, id),
          ),
        agentFastModeCapable,
      });
      const live = isMekaBuiltinLive(meta, config);
      void runExternal(async () => {
        if (live) {
          const applied = await configureMekaBuiltinRow(meta, nextConfig, null);
          if (applied === false) return false;
        }
        if (preferenceStore?.engines) {
          preferenceStore.engines.set(meta.entry.providerId, meta.entry.modelId, nextEngine);
        } else {
          setModelEngineOverride(meta.entry.providerId, meta.entry.modelId, nextEngine);
        }
        return true;
      });
    },
    [
      agentFastModeCapable,
      configureMekaBuiltinRow,
      effectiveMekaOriginScopeKey,
      harnessOnly,
      homeFavoriteStore,
      isMekaBuiltinFavoriteLive,
      isMekaBuiltinLive,
      mekaHub,
      mekaMemoryFor,
      preferenceStore?.engines,
      runExternal,
      t,
    ],
  );

  const applyMekaBuiltinEffort = useCallback(
    (row: BuiltInUnifiedListRow, config: UnifiedRowConfig, effort: Effort) => {
      const meta = row.mekaHub;
      if (!meta || meta.kind !== 'builtin' || !mekaHub) return false;
      const key = anchorKey(row.anchor);
      setMekaOptimistic({ anchorKey: key, effort });
      const live = row.favorite ? isMekaBuiltinFavoriteLive(row, config) : isMekaBuiltinLive(meta, config);
      const nextConfig: UnifiedRowConfig = { ...config, effort };
      return runExternal(async () => {
        try {
          if (row.favorite) {
            try {
              await homeFavoriteStore.update(row.favorite.uid, { effort });
            } catch {
              toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed'));
              return false;
            }
            if (live) {
              if (onEffortChangeLive && !mekaHub.onConfigureSharedModel) {
                return onEffortChangeLive(effort);
              }
              return configureMekaBuiltinRow(meta, nextConfig, row.favorite.uid);
            }
            return true;
          }
          if (live) {
            const liveResult =
              onEffortChangeLive && !mekaHub.onConfigureSharedModel
                ? await onEffortChangeLive(effort)
                : await configureMekaBuiltinRow(meta, nextConfig, null);
            if (liveResult === false) return false;
          }
          const rowMemory = mekaMemoryFor(meta.sourceDeviceId);
          const wireModelId = config.wireModelId ?? meta.entry.modelId;
          rowMemory?.setEffort(config.agent, meta.entry.providerId, wireModelId, effort);
          return true;
        } finally {
          setMekaOptimistic((current) => (current?.anchorKey === key ? null : current));
        }
      });
    },
    [
      configureMekaBuiltinRow,
      homeFavoriteStore,
      isMekaBuiltinFavoriteLive,
      isMekaBuiltinLive,
      mekaHub,
      mekaMemoryFor,
      onEffortChangeLive,
      runExternal,
      t,
    ],
  );

  const applyMekaBuiltinFast = useCallback(
    (row: BuiltInUnifiedListRow, config: UnifiedRowConfig, enabled: boolean | 'ultrafast') => {
      const meta = row.mekaHub;
      if (!meta || meta.kind !== 'builtin' || !mekaHub) return false;
      const key = anchorKey(row.anchor);
      setMekaOptimistic({ anchorKey: key, fast: enabled });
      const live = row.favorite ? isMekaBuiltinFavoriteLive(row, config) : isMekaBuiltinLive(meta, config);
      const nextConfig: UnifiedRowConfig = { ...config, fast: enabled };
      return runExternal(async () => {
        try {
          if (row.favorite) {
            try {
              await homeFavoriteStore.update(row.favorite.uid, {
                fast: enabled === 'ultrafast' ? 'ultrafast' : enabled ? true : undefined,
              });
            } catch {
              toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed'));
              return false;
            }
            if (live) {
              if (onFastModeChangeLive && !mekaHub.onConfigureSharedModel) {
                return onFastModeChangeLive(enabled);
              }
              return configureMekaBuiltinRow(meta, nextConfig, row.favorite.uid);
            }
            return true;
          }
          if (live) {
            const liveResult =
              onFastModeChangeLive && !mekaHub.onConfigureSharedModel
                ? await onFastModeChangeLive(enabled)
                : await configureMekaBuiltinRow(meta, nextConfig, null);
            if (liveResult === false) return false;
          }
          const rowMemory = mekaMemoryFor(meta.sourceDeviceId);
          const wireModelId = config.wireModelId ?? meta.entry.modelId;
          rowMemory?.setFast(config.agent, meta.entry.providerId, wireModelId, enabled);
          return true;
        } finally {
          setMekaOptimistic((current) => (current?.anchorKey === key ? null : current));
        }
      });
    },
    [
      configureMekaBuiltinRow,
      homeFavoriteStore,
      isMekaBuiltinFavoriteLive,
      isMekaBuiltinLive,
      mekaHub,
      mekaMemoryFor,
      onFastModeChangeLive,
      runExternal,
      t,
    ],
  );

  const resetMekaBuiltinToRecommended = useCallback(
    (row: BuiltInUnifiedListRow, config: UnifiedRowConfig) => {
      const meta = row.mekaHub;
      if (!meta || meta.kind !== 'builtin' || !mekaHub) return;
      const live = isMekaBuiltinLive(meta, config);
      const rowMemory = mekaMemoryFor(meta.sourceDeviceId);
      const recommendedConfig = resolveUnifiedRowConfig({
        entry: meta.entry,
        agentFastModeCapable,
        ...(scope === 'session' && !mekaHub.canSwitchBuiltinAgent && isBuiltinMekaHubAgent(mekaHub.currentAgent)
          ? { forceEngine: engineOfAgentKind(mekaHub.currentAgent) }
          : {}),
      });
      void runExternal(async () => {
        if (live) {
          const applied = await configureMekaBuiltinRow(meta, recommendedConfig, null);
          if (applied === false) return false;
          if ((config.agent === 'pi' || recommendedConfig.agent === 'pi') && onThinkingChangeLive) {
            const thinkingApplied = await onThinkingChangeLive(true);
            if (thinkingApplied === false) return false;
          }
        }
        if (preferenceStore?.engines) {
          preferenceStore.engines.clear(meta.entry.providerId, meta.entry.modelId);
        } else {
          clearModelEngineOverride(meta.entry.providerId, meta.entry.modelId);
        }
        for (const agent of meta.entry.candidates) {
          const wireId = meta.entry.capabilities[agent]?.wireModelId ?? meta.entry.modelId;
          rowMemory?.clearEffort?.(agent, meta.entry.providerId, wireId);
          rowMemory?.clearFast?.(agent, meta.entry.providerId, wireId);
          rowMemory?.clearThinking?.(agent, meta.entry.providerId, wireId);
        }
        refreshThinkingMemory((value) => value + 1);
        return true;
      });
    },
    [
      agentFastModeCapable,
      configureMekaBuiltinRow,
      isMekaBuiltinLive,
      mekaHub,
      mekaMemoryFor,
      onThinkingChangeLive,
      preferenceStore?.engines,
      runExternal,
      scope,
    ],
  );

  const applyMekaAcpEffort = useCallback(
    (row: BuiltInUnifiedListRow, nextEffort: PluginEngineEffort) => {
      const meta = row.mekaHub;
      if (!meta || meta.kind !== 'acp' || !mekaHub) return false;
      const key = anchorKey(row.anchor);
      setMekaOptimistic({ anchorKey: key, effort: nextEffort });
      const live = row.favorite ? isMekaAcpFavoriteLive(row) : isMekaAcpLive(meta);
      const previousEffort = row.favorite
        ? (isPluginEngineEffort(row.favorite.effort)
            ? row.favorite.effort
            : (meta.pluginRow.defaultEffort ?? null))
        : (mekaAcpEffortOf(row) ?? meta.pluginRow.defaultEffort ?? null);
      const applyRemote =
        mekaHub.onConfigurePluginEngine ??
        pluginEngines?.onSelectEffort ??
        mekaHub.onSelectPluginEngine;
      return runExternal(async () => {
        try {
          if (row.favorite) {
            let liveUpdated = false;
            if (live && applyRemote) {
              const res = applyRemote({
                providerId: meta.engine.providerId,
                modelId: meta.pluginRow.id,
                ...(meta.sourceDeviceId ? { deviceId: meta.sourceDeviceId } : {}),
                effort: nextEffort,
              });
              const applied = typeof res === 'object' ? await res : res;
              if (applied === false) return false;
              liveUpdated = true;
            }
            try {
              await homeFavoriteStore.update(row.favorite.uid, { effort: nextEffort });
            } catch {
              if (liveUpdated && applyRemote && previousEffort && previousEffort !== nextEffort) {
                try {
                  const rollbackRes = applyRemote({
                    providerId: meta.engine.providerId,
                    modelId: meta.pluginRow.id,
                    ...(meta.sourceDeviceId ? { deviceId: meta.sourceDeviceId } : {}),
                    effort: previousEffort,
                  });
                  if (typeof rollbackRes === 'object') await rollbackRes;
                } catch {
                }
              }
              toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed'));
              return false;
            }
            return true;
          }
          if (live && applyRemote) {
            const res = applyRemote({
              providerId: meta.engine.providerId,
              modelId: meta.pluginRow.id,
              ...(meta.sourceDeviceId ? { deviceId: meta.sourceDeviceId } : {}),
              effort: nextEffort,
            });
            const applied = typeof res === 'object' ? await res : res;
            if (applied === false) return false;
          }
          setMekaAcpEffortOverrides((prev) => ({ ...prev, [meta.rowKey]: nextEffort }));
          return true;
        } finally {
          setMekaOptimistic((current) => (current?.anchorKey === key ? null : current));
        }
      });
    },
    [
      homeFavoriteStore,
      isMekaAcpFavoriteLive,
      isMekaAcpLive,
      mekaAcpEffortOf,
      mekaHub,
      pluginEngines?.onSelectEffort,
      runExternal,
      t,
    ],
  );

  const addMekaFavorite = useCallback(
    (row: BuiltInUnifiedListRow) => {
      const meta = row.mekaHub;
      if (!meta || !canFavoriteMekaRow(row)) return;
      const key = anchorKey(row.anchor);
      if (meta.kind === 'acp') {
        const effort = mekaAcpEffortOf(row);
        pluginEngineFavoritesController?.addFavorite(meta.engine, meta.pluginRow.id, effort, key);
        return;
      }
      const storedProviderId = encodeMekaFavoriteProviderId(meta);
      if (!storedProviderId) return;
      const config = mekaBuiltinConfigOf(row);
      const modelId = config.wireModelId ?? meta.entry.modelId;
      void runExternal(async () => {
        try {
          await homeFavoriteStore.add({
            providerId: storedProviderId,
            modelId,
            agent: config.engine,
            ...(config.effort ? { effort: config.effort } : {}),
            ...(config.fast ? { fast: config.fast } : {}),
          });
          flashFavorite(key);
        } catch {
          toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed'));
          return false;
        }
      });
    },
    [
      canFavoriteMekaRow,
      encodeMekaFavoriteProviderId,
      homeFavoriteStore,
      mekaAcpEffortOf,
      mekaBuiltinConfigOf,
      pluginEngineFavoritesController,
      runExternal,
      t,
    ],
  );

  const removeMekaFavorite = useCallback(
    (row: BuiltInUnifiedListRow) => {
      const favorite = row.favorite;
      if (!favorite) return;
      if (sameAnchor(flyAnchor, row.anchor)) closeFlyout();
      void runExternal(async () => {
        try {
          await homeFavoriteStore.remove(favorite.uid);
        } catch {
          toast.error(t('newChat.modelSelector.unified.favoritesSaveFailed'));
          return false;
        }
      });
    },
    [closeFlyout, flyAnchor, homeFavoriteStore, runExternal, t],
  );

  const flyTarget = useMemo(() => {
    if (!flyAnchor) return null;
    for (const section of sections) {
      for (const row of section.rows) {
        if (sameAnchor(row.anchor, flyAnchor)) return row;
      }
    }
    return null;
  }, [flyAnchor, sections]);

  const flyTargetLocked = flyTarget?.entry.upstreamAccess?.state === 'requires_application';
  useEffect(() => {
    if (flyAnchor && (!flyTarget || flyTargetLocked)) closeFlyout();
  }, [closeFlyout, flyAnchor, flyTarget, flyTargetLocked]);

  const quickMenu = useEffortQuickMenuState<UnifiedAnchor>(sameAnchor, {
    onBeforeOpen: closeFlyout,
  });

  const quickMenuTarget = useMemo(() => {
    if (!quickMenu.active) return null;
    for (const section of sections) {
      for (const row of section.rows) {
        if (sameAnchor(row.anchor, quickMenu.active.key)) return row;
      }
    }
    return null;
  }, [quickMenu.active, sections]);
  const quickMenuTargetLocked = quickMenuTarget?.entry.upstreamAccess?.state === 'requires_application';
  useEffect(() => {
    if (quickMenu.active && (!quickMenuTarget || quickMenuTargetLocked)) quickMenu.close();
  }, [quickMenu.active, quickMenu.close, quickMenuTarget, quickMenuTargetLocked]);
  const toggleQuickMenu = (anchor: UnifiedAnchor, element: HTMLElement) => {
    if (configurationEnabled !== true || interactionDisabled) return;
    quickMenu.toggle(anchor, element);
  };
  const openQuickMenuForScrub = (anchor: UnifiedAnchor, element: HTMLElement, initialPos: number) => {
    if (configurationEnabled !== true || interactionDisabled) return;
    quickMenu.openForScrub(anchor, element, initialPos);
  };
  const endQuickMenuScrub = (anchor: UnifiedAnchor, outcome: EffortScrubOutcome) => {
    quickMenu.endScrub(anchor, outcome);
  };

  const revealFlyout = useCallback((anchor: UnifiedAnchor, element: HTMLElement, toggle = false, force = false) => {
    if ((!configurationEnabled && !force) || interactionDisabled) return;
    quickMenu.close();
    if (toggle && sameAnchor(flyAnchor, anchor)) {
      closeFlyout();
      return;
    }
    setFlyAnchorEl((current) => (current === element ? current : element));
    setFlyAnchor((current) => (sameAnchor(current, anchor) ? current : anchor));
  }, [closeFlyout, configurationEnabled, flyAnchor, interactionDisabled, quickMenu]);

  const revealFlyoutForKeyboard = (anchor: UnifiedAnchor, element: HTMLElement, force = false) => {
    if ((!configurationEnabled && !force) || interactionDisabled) return;
    revealFlyout(anchor, element, false, force);
    requestAnimationFrame(() => {
      const focusable = flyoutRef.current?.querySelector<HTMLElement>(
        'button:not(:disabled), [role="slider"]:not([aria-disabled="true"])',
      );
      focusable?.focus();
    });
  };

  const sectionLabel = useCallback((section: (typeof sections)[number]): string =>
    section.mekaHubGroup
      ? section.mekaHubGroup.label
      : section.kind === 'favorites'
        ? t('newChat.modelSelector.unified.favoritesGroup')
        : section.kind === 'recent'
          ? t('newChat.modelSelector.unified.recentGroup')
          : section.group
            ? providerHeading(section.group.providerId)
            : '', [providerHeading, t]);

  const quotaProviderOf = (section: (typeof sections)[number]): string | null => {
    if (section.mekaHubGroup) return null;
    if (section.group?.type === 'provider') return section.group.providerId;
    const first = section.rows[0];
    if (!first || first.pluginEngine || first.mekaHub || section.rows.some(row => row.pluginEngine || row.agentDeviceId || row.mekaHub || row.entry.providerId !== first.entry.providerId)) return null;
    if (sections.some(other => other.group?.type === 'provider' && other.group.providerId === first.entry.providerId)) return null;
    const firstSourceSection = sections.find(other => other.rows.length > 0 && other.rows.every(row =>
      !row.pluginEngine && !row.agentDeviceId && !row.mekaHub && row.entry.providerId === first.entry.providerId));
    return firstSourceSection === section ? first.entry.providerId : null;
  };
  const favoritesSection = sections.find((section) => section.kind === 'favorites');
  const separateAllPrefix = listRail.kind === 'all' && (!!pinnedTop || !!visiblePluginEngines?.engines.length);
  const favoritesInPrefix = separateAllPrefix || routeSub === ROUTE_ALL;
  const listSections = useMemo(() => favoritesInPrefix ? sections.filter((section) => section.kind !== 'favorites') : sections, [favoritesInPrefix, sections]);
  const hasVisiblePluginEngineMatch =
    !!visiblePluginEngines &&
    matchPluginEngineRows(
      visiblePluginEngines.engines,
      query,
      (engine) => activePluginEngineModelId(visiblePluginEngines.active, engine),
      defaultPluginModelLabel.toLowerCase(),
    ) > 0;
  const hiddenDisclosure = hiddenRowCount > 0 ? (
    <button
      type="button"
      data-hidden-models-toggle
      aria-expanded={hiddenShown}
      title={t('newChat.modelSelector.unified.hiddenGroupHint')}
      onClick={() => setHiddenExpanded((open) => !open)}
      className={cn(
        'mt-1 flex w-full items-center gap-1 rounded-[8px] px-2.5 py-1.5 text-left text-12 font-medium leading-[1.33]',
        'text-[var(--cmd-palette-item-meta)] transition-colors hover:bg-[var(--surface-hover)]',
      )}
    >
      <ChevronRight
        size={12}
        aria-hidden
        className={cn('shrink-0 transition-transform motion-reduce:transition-none', hiddenShown && 'rotate-90')}
      />
      <span className="truncate">
        {t('newChat.modelSelector.unified.hiddenGroup', { count: hiddenRowCount })}
      </span>
    </button>
  ) : null;
  const hiddenPluginSection = hiddenShown && hiddenPluginRowCount > 0 && pluginEngines ? (
    <PluginEnginesSection
      picker={{ ...pluginEngines, engines: hiddenLocalPluginEngines }}
      query={query}
      usageScope={pluginUsageScope}
      showsSourceRow
      onPicked={() => onPluginEnginePicked?.()}
      {...(pluginEngineFavoritesController ? { favorites: pluginEngineFavoritesController } : {})}
      panelElement={panelElement}
      {...(overlayClassName !== undefined ? { overlayClassName } : {})}
    />
  ) : null;
  const hiddenListTail = <>
    {hiddenShown && listSections.some((section) => section.hidden) ? null : hiddenDisclosure}
    {hiddenPluginSection}
  </>;
  const hasRows = sections.some((section) => section.rows.length > 0);
  const hasLargeCatalog = resolvableEntries.length + boundPluginEntries.length + favorites.length + recentModels.length >= VIRTUAL_MODEL_LIST_MIN_ROWS;
  const [windowed, setWindowed] = useState(hasLargeCatalog);
  const waitingForWindow = hasLargeCatalog && !windowed && !flyAnchor;
  useLayoutEffect(() => {
    if (waitingForWindow && !listRef.current?.contains(document.activeElement)) setWindowed(true);
  }, [waitingForWindow]);
  const windowEnabled = windowed && hasRows && !remoteListPending && !catalogNotice && effectiveRail.kind !== 'model-groups' && effectiveRail.kind !== 'plugin-engine';
  const showUpstreamApplication = useUpstreamApplicationDialog();
  const rowUpstreamAccess = ({ entry, boundPluginOnly, agentDeviceId }: UnifiedListRow) => {
    if (entry.upstreamAccess?.state !== 'requires_application') return undefined;
    const provider = deviceId || agentDeviceId ? undefined : providers.find(item => item.id === entry.providerId);
    const modelIds = boundPluginOnly ? [entry.modelId] : entryModelIds(entry);
    return upstreamApplicationForModel(entry.providerId, entry, upstreamPluginPreparation(provider, modelIds));
  };
  const lockedRowProps = (row: UnifiedListRow, interactive: boolean, grouped = false) => {
    const { entry } = row;
    const paymentRequired = entry.availability === 'requires_payment';
    const access = rowUpstreamAccess(row);
    if (access) return {
      paymentRequired,
      upstreamApplication: { access, grouped },
      ...(interactive ? { onPaymentRequired: () => showUpstreamApplication(localizedModelName(entry.displayName, t), providerLabel(entry.providerId), access) } : {}),
    };
    return {
      paymentRequired,
      ...(paymentRequiredLabel ? { paymentRequiredLabel } : {}),
      ...(paymentRequiredUnlockLabel ? { paymentRequiredUnlockLabel } : {}),
      ...(interactive && onPaymentRequired ? { onPaymentRequired } : {}),
    };
  };
  const focusedProviderAccess = listRail.kind === 'provider'
    ? getGroupedUpstreamAccess(sections.flatMap(section => section.rows), row =>
        row.entry.providerId === listRail.providerId ? rowUpstreamAccess(row) : undefined)
    : undefined;
  const groupAccess = (section: (typeof sections)[number]) => !focusedProviderAccess && section.group?.type === 'provider'
    ? getGroupedUpstreamAccess(section.rows, rowUpstreamAccess)
    : undefined;
  const boundSelected = useCallback((row: Extract<UnifiedListRow, { boundPluginOnly: true }>) => {
    const active = pluginEngines?.active;
    if (!active || active.deviceId || active.modelId !== row.entry.modelId) return false;
    if (row.favorite) return listRail.kind === 'favorites' && active.providerId === row.favorite.providerId;
    return pluginEngineHostProviderIdFromProviderId(active.providerId) === row.entry.providerId;
  }, [pluginEngines?.active, listRail.kind]);
  const rowIsDisabled = (row: UnifiedListRow, knownConfig?: UnifiedRowConfig) => {
    if (interactionDisabled || actionPending || row.unavailable) return true;
    if (!row.boundPluginOnly && row.mekaHub) return !row.mekaHub.selectable;
    if (!isRouteDisabled || row.boundPluginOnly || row.agentDeviceId || row.pluginEngine || row.entry.upstreamAccess) return false;
    const config = knownConfig ?? withOptimisticConfig(
      row.anchor, configOf(row.entry, row.favorite ?? row.recent, effectiveRail), optimisticConfig,
    );
    return isRouteDisabled(row.entry.providerId, config.wireModelId ?? row.entry.modelId, config.agent);
  };
  const modelWindow = useUnifiedModelWindow({
    enabled: windowEnabled,
    sections: listSections,
    scrollRef,
    listRef,
    searchRowRef,
    flyAnchor: flyAnchor ?? revealPinAnchor ?? quickMenu.active?.key ?? null,
    isRowDisabled: rowIsDisabled,
    onNavigate: () => { needsEnsureVisibleRef.current = false; },
  });

  const viewKey = `${railItemKey(listRail)}::${query.trim().toLowerCase()}`;
  const needsEnsureVisibleRef = useRef(false);
  const ensureSelectedVisible = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !needsEnsureVisibleRef.current) return;
    if (el.clientHeight < 1) return;
    if (query.trim()) {
      el.scrollTop = 0;
      needsEnsureVisibleRef.current = false;
      return;
    }
    let rowTop: number;
    let rowBottom: number;
    if (windowEnabled) {
      const selectedIndex = modelWindow.items.findIndex((item) => item.row && (item.row.boundPluginOnly ? boundSelected(item.row) : isSelectedRow(item.row.anchor, item.row.entry, item.row)));
      const geometry = modelWindow.virtualizer.measurementsCache[selectedIndex];
      if (!geometry) {
        if (selectedIndex < 0) {
          el.scrollTop = 0;
          needsEnsureVisibleRef.current = false;
        }
        return;
      }
      const item = modelWindow.items[selectedIndex];
      rowTop = geometry.start + (item?.row && item.rowIndex > 0 ? 4 : 0);
      rowBottom = geometry.end;
    } else {
      const row = el.querySelector<HTMLElement>('[data-model-selected="true"]');
      if (!row) {
        el.scrollTop = 0;
        needsEnsureVisibleRef.current = false;
        return;
      }
      const listRect = el.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      rowTop = rowRect.top - listRect.top + el.scrollTop;
      rowBottom = rowRect.bottom - listRect.top + el.scrollTop;
    }
    const alignment = computeSelectedRowScrollTop({
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      headerInset: 0,
      rowTop,
      rowBottom,
    });
    if (alignment.oversized) {
      if (Math.abs(alignment.scrollTop - el.scrollTop) > 1) {
        suppressScrollDismissRef.current = true;
        el.scrollTop = alignment.scrollTop;
      }
      return;
    }
    if (Math.abs(alignment.scrollTop - el.scrollTop) <= 1) {
      needsEnsureVisibleRef.current = false;
      return;
    }
    const before = el.scrollTop;
    suppressScrollDismissRef.current = true;
    el.scrollTop = alignment.scrollTop;
    if (Math.abs(el.scrollTop - before) <= 1) {
      suppressScrollDismissRef.current = false;
      needsEnsureVisibleRef.current = false;
      return;
    }
  }, [windowEnabled, modelWindow.items, modelWindow.virtualizer, isSelectedRow, boundSelected, query]);
  useEffect(() => {
    if (deferCatalog) return;
    const el = scrollRef.current;
    if (!el) return;
    el.dispatchEvent(new CustomEvent(MORPH_CONTENT_RESIZE_EVENT, { bubbles: true }));
    const raf = requestAnimationFrame(() => {
      const selectionKey = `${selected.providerId ?? ''}::${selected.modelId}::${selectedFavoriteUid ?? ''}`;
      const previous = previousSelectionRef.current;
      previousSelectionRef.current = selectionKey;
      const previousView = previousViewRef.current;
      previousViewRef.current = viewKey;
      if (previous !== null && previous !== selectionKey) {
        needsEnsureVisibleRef.current = false;
        flashScrollbar(el);
        return;
      }
      if (previousView !== null && previousView === viewKey) return;
      needsEnsureVisibleRef.current = true;
      ensureSelectedVisible();
      flashScrollbar(el);
    });
    return () => cancelAnimationFrame(raf);
  }, [
    deferCatalog,
    ensureSelectedVisible,
    sections,
    viewKey,
    selected.modelId,
    selected.providerId,
    selectedFavoriteUid,
  ]);
  useEffect(() => {
    if (!windowEnabled || !needsEnsureVisibleRef.current) return;
    const raf = requestAnimationFrame(ensureSelectedVisible);
    return () => cancelAnimationFrame(raf);
  }, [windowEnabled, modelWindow.virtualItems, ensureSelectedVisible]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!needsEnsureVisibleRef.current) return;
      requestAnimationFrame(ensureSelectedVisible);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ensureSelectedVisible]);

  const handledRevealRequestRef = useRef<number | null>(null);
  const switchedViewForRevealRef = useRef<number | null>(null);
  const mountedAnchorAttemptRef = useRef<number | null>(null);
  useEffect(() => {
    if (typeof revealSelectedConfig !== 'number' || revealSelectedConfig <= 0) {
      setRevealPinAnchor(null);
      return;
    }
    if (
      handledRevealRequestRef.current === revealSelectedConfig ||
      deferCatalog ||
      remoteListPending ||
      (waitingForWindow && !listRef.current?.contains(document.activeElement))
    ) return;
    const consume = () => {
      setRevealPinAnchor(null);
      handledRevealRequestRef.current = revealSelectedConfig;
      onRevealSelectedConfigConsumed?.(revealSelectedConfig);
    };
    if (!configurationEnabled || interactionDisabled) {
      consume();
      return;
    }
    const targetRow = sections
      .flatMap((section) => section.rows)
      .find(
        (row) =>
          !row.favorite &&
          !row.recent &&
          !row.pluginEngine &&
          !row.boundPluginOnly &&
          !row.agentDeviceId &&
          isSelectedRow(row.anchor, row.entry, row),
      );
    if (!targetRow) {
      if (query.trim() !== '') {
        consume();
        return;
      }
      if (
        effectiveActiveSelectedViaHub &&
        mekaHub?.showCollectionTab &&
        switchedViewForRevealRef.current !== revealSelectedConfig &&
        mekaProjectedRows.some((item) => isMekaHubProjectedRowSelected(item, mekaHub.activeSelection))
      ) {
        switchedViewForRevealRef.current = revealSelectedConfig;
        railTouchedRef.current = true;
        subTouchedRef.current = true;
        restoredRailKeyRef.current = null;
        if (remoteSources?.active) remoteSources.onActivate(null);
        const mekaRail: UnifiedRailFilter = { kind: 'provider', providerId: MEKA_MANAGED_MODEL_PROVIDER_ID };
        setRail(mekaRail);
        setSubPicks((previous) => {
          const next = { ...previous };
          delete next[ALL_CELL_KEY];
          delete next[railItemKey(mekaRail)];
          return next;
        });
        return;
      }
      const canonicalEntry = [...entries, ...hiddenEntries].find(
        (entry) =>
          entryMatchesModelId(entry, selected.modelId) &&
          (selected.providerId === null || selected.providerId === entry.providerId),
      );
      if (!canonicalEntry || switchedViewForRevealRef.current === revealSelectedConfig) {
        consume();
        return;
      }
      if (remoteSources?.active) {
        if (remoteSources.active.providerId !== canonicalEntry.providerId) {
          switchedViewForRevealRef.current = revealSelectedConfig;
          railTouchedRef.current = true;
          subTouchedRef.current = true;
          restoredRailKeyRef.current = null;
          remoteSources.onActivate({ deviceId: remoteSources.active.deviceId, providerId: canonicalEntry.providerId });
        } else {
          consume();
        }
        return;
      }
      switchedViewForRevealRef.current = revealSelectedConfig;
      railTouchedRef.current = true;
      subTouchedRef.current = true;
      restoredRailKeyRef.current = null;
      if (isSourceRouteProviderId(canonicalEntry.providerId) && hasModelGroupsView) {
        setRail(ROUTE_CELL);
        setSubPicks((previous) => ({ ...previous, [ROUTE_CELL_KEY]: canonicalEntry.providerId }));
      } else if (railItems.some((item) => item.kind === 'provider' && item.providerId === canonicalEntry.providerId)) {
        const targetRail: UnifiedRailFilter = { kind: 'provider', providerId: canonicalEntry.providerId };
        const targetKey = railItemKey(targetRail);
        setRail(targetRail);
        setSubPicks((previous) => {
          const next = { ...previous };
          delete next[ALL_CELL_KEY];
          delete next[targetKey];
          return next;
        });
      } else {
        setRail(RAIL_ALL);
        setSubPicks((previous) => {
          const next = { ...previous };
          delete next[ALL_CELL_KEY];
          return next;
        });
      }
      return;
    }
    if (targetRow.unavailable || targetRow.entry.availability === 'requires_payment') {
      consume();
      return;
    }
    const targetAnchorKey = anchorKey(targetRow.anchor);
    const anchorEl =
      Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-unified-anchor]') ?? []).find(
        (node) => node.getAttribute('data-unified-anchor') === targetAnchorKey,
      ) ?? null;
    if (!anchorEl) {
      if (windowEnabled && mountedAnchorAttemptRef.current !== revealSelectedConfig) {
        mountedAnchorAttemptRef.current = revealSelectedConfig;
        setRevealPinAnchor(targetRow.anchor);
        const index = modelWindow.items.findIndex((item) => item.row && anchorKey(item.row.anchor) === targetAnchorKey);
        if (index >= 0) modelWindow.virtualizer.scrollToIndex(index, { align: 'center' });
        return;
      }
      consume();
      return;
    }
    consume();
    anchorEl.scrollIntoView?.({ block: 'nearest' });
    revealFlyout(targetRow.anchor, anchorEl, false, false);
  }, [
    configurationEnabled, deferCatalog, effectiveActiveSelectedViaHub, entries, hasModelGroupsView, hiddenEntries,
    interactionDisabled, isSelectedRow, mekaHub, mekaProjectedRows, modelWindow.items, modelWindow.virtualItems,
    modelWindow.virtualizer, onRevealSelectedConfigConsumed, query, railItems, remoteListPending,
    remoteSources, revealFlyout, revealPinAnchor, revealSelectedConfig, sections,
    selected.modelId, selected.providerId, waitingForWindow, windowEnabled,
  ]);

  const showsSourceRow =
    listRail.kind === 'all' ||
    listRail.kind === 'recent' ||
    listRail.kind === 'favorites' ||
    routeSub === ROUTE_ALL;

  const priceDisplayOf = useCallback(
    (
      entry: ModelDisplayEntry,
      config: UnifiedRowConfig | null,
    ): NonNullable<Parameters<typeof UnifiedModelRow>[0]['priceDisplay']> | null => {
      const price = priceOf(entry.providerId, config?.wireModelId ?? entry.modelId, config?.agent ?? null);
      const rowProvider = providers.find((item) => item.id === entry.providerId);
      const subscriptionRow =
        rowProvider?.access?.kind === 'subscription' &&
        (price === null ||
          price.kind !== 'priced' ||
          price.current.source === 'subscription-reference');
      if (subscriptionRow) return null;
      if (price?.kind === 'free') return { kind: 'free' };
      if (price?.kind !== 'priced') return null;
      const basis = price.original ?? price.current;
      const discountPct = price.discount !== undefined ? Math.round(price.discount * 100) : 0;
      return {
        kind: 'tier',
        tier: priceTierOf(basis.outputPerMtok, basis.currency),
        symbol: basis.currency === 'CNY' ? '¥' : '$',
        ...(discountPct > 0 && discountPct < 100
          ? {
              discountPct,
              paidPct: 100 - discountPct,
              title: t(
                'newChat.modelSelector.pricing.discount',
                modelPriceDiscountLabelValues(price.discount ?? 0),
              ),
            }
          : {}),
      };
    },
    [priceOf, providers, t],
  );

  const ownCatalog = !isSharedProvider && !remoteSources?.active;
  const organizationProviders = useMemo(() => new Set(providers.filter(provider => provider.source === 'organization').map(provider => provider.id)), [providers]);
  const groupQuota = useByokGroupQuota(panelRoot, quotaOpen && ownCatalog,
    entries.some(entry => organizationProviders.has(entry.providerId)
      && entry.availability !== 'requires_payment' && !entry.upstreamAccess));
  const quotaFor = (entry: ModelDisplayEntry, config: UnifiedRowConfig) => {
    if (!groupQuota || !organizationProviders.has(entry.providerId) || entry.upstreamAccess
      || entry.availability === 'requires_payment') return undefined;
    const group = groupQuota.models.get(config.wireModelId ?? entry.modelId);
    return group && { group, currency: groupQuota.currency, consoleUsageUrl: groupQuota.consoleUsageUrl };
  };
  const aggregateSourceLabel = (providerId: string): string | undefined =>
    ownCatalog && providerId === 'xd' ? undefined : providerLabel(providerId);

  type RowNavigationProps = Pick<ComponentProps<typeof UnifiedModelRow>, 'tabIndex' | 'position'>;
  const renderDeviceFavoriteRow = (row: BuiltInUnifiedListRow, sizer: boolean, navigation?: RowNavigationProps): ReactNode => {
    const rowDeviceId = row.agentDeviceId!;
    const favorite = row.favorite!;
    const group = remoteSources?.groups.find((candidate) => candidate.deviceId === rowDeviceId);
    const managedHubRow =
      mekaHub?.showCollectionTab &&
      isManagedByMekaHub(mekaHub.catalog, {
        deviceId: rowDeviceId,
        providerId: row.entry.providerId,
      })
        ? mekaProjectedRows.find(
            (candidate) =>
              candidate.kind === 'builtin' &&
              candidate.sourceDeviceId === rowDeviceId &&
              candidate.source.localProviderId === row.entry.providerId &&
              entryMatchesModelId(candidate.entry, favorite.modelId),
          )
        : undefined;
    const isManagedHubDeviceFavorite =
      !!mekaHub?.showCollectionTab &&
      isManagedByMekaHub(mekaHub.catalog, {
        deviceId: rowDeviceId,
        providerId: row.entry.providerId,
      });
    const rowProviders =
      group?.providers.length
        ? group.providers
        : managedHubRow
          ? [managedHubRow.provider]
          : NO_PROVIDERS;
    const provider = rowProviders.find((candidate) => candidate.id === row.entry.providerId);
    const label = isManagedHubDeviceFavorite
      ? (managedHubRow?.sourceDifferentiator
          ? `Cindy Meka · ${managedHubRow.sourceDifferentiator}`
          : 'Cindy Meka')
      : (remoteSources?.labelOf(rowDeviceId, row.entry.providerId) ?? row.entry.providerId);
    const config = resolveFavoriteRowConfig({ entry: row.entry, item: favorite, agentFastModeCapable });
    const managedHubQuota =
      managedHubRow && !row.unavailable
        ? resolveMekaHubModelQuota(
            mekaHubQuotas.quotaBySourceId.get(managedHubRow.source.sourceId),
            {
              wireModelId: config.wireModelId ?? managedHubRow.entry.modelId,
              modelKey: managedHubRow.model.modelKey,
              displayName: managedHubRow.model.displayName,
              isAcp: false,
              nowMs: mekaHubQuotas.nowMs,
            },
          )
        : null;
    const key = anchorKey(row.anchor);
    const rowElement = (
      <UnifiedModelRow
        key={key}
        narrow={narrowRows}
        {...(compactEffortLabelOf ? { compactEffortLabelOf } : {})}
        {...navigation}
        measurementOnly={sizer}
        entry={row.entry}
        anchor={row.anchor}
        config={config}
        sourceLabel={
          row.unavailable
            ? t('newChat.modelSelector.unified.remoteFavoriteUnavailable', { source: label })
            : label
        }
        {...(isManagedHubDeviceFavorite && !row.unavailable
          ? {
              renderSourceDetails: (narrowLayout: boolean) => (
                <MekaHubRowSourceDetails
                  label={label}
                  {...(managedHubRow ? { tooltipLabel: managedHubRow.fullSourceLabel } : {})}
                  quota={managedHubQuota}
                  nowMs={mekaHubQuotas.nowMs}
                  narrowLayout={narrowLayout}
                />
              ),
            }
          : {})}
        sourceNotice={remoteSources?.homeUnavailableReasonOf?.(rowDeviceId, row.entry.providerId)}
        selected={false}
        active={false}
        isFavoriteRow
        justFavorited={false}
        configurationEnabled={configurationEnabled}
        customizable={false}
        interactionDisabled={sizer || interactionDisabled || actionPending}
        selectionUnavailable={!!row.unavailable}
        {...lockedRowProps(row, !sizer)}
        effortLabelOf={effortLabelOf}
        providers={rowProviders}
        onReveal={noop}
        onRevealForKeyboard={noop}
        onSelect={
          sizer
            ? noop
            : () => {
                if (isManagedHubDeviceFavorite && mekaHub) {
                  if (
                    row.unavailable ||
                    !managedHubRow ||
                    !managedHubRow.selectable
                  ) {
                    return;
                  }
                  const wireModelId = config.wireModelId ?? row.anchor.modelId;
                  markSelectedFromMekaHub(
                    {
                      deviceId: rowDeviceId,
                      providerId: row.entry.providerId,
                      modelId: wireModelId,
                    },
                    effectiveMekaOriginScopeKey,
                  );
                  void runExternal(async () => {
                    const result = mekaHub.onSelectSharedModel({
                      source: managedHubRow.source,
                      model: managedHubRow.model,
                      agent: config.agent,
                      wireModelId,
                      deviceId: rowDeviceId,
                      effort: config.effort ?? '',
                      fast: config.fast,
                      favoriteUid: favorite.uid,
                    });
                    const applied = typeof result === 'object' ? await result : result;
                    if (applied !== false) {
                      recordMekaRecent(managedHubRow, config.engine, wireModelId, config.effort, config.fast);
                    }
                    return applied;
                  });
                  return;
                }
                void runExternal(() =>
                  remoteSources?.onSelectDeviceFavorite?.({
                    deviceId: rowDeviceId,
                    providerId: row.entry.providerId,
                    modelId: config.wireModelId ?? row.anchor.modelId,
                    effort: config.effort ?? '',
                    config: {
                      engine: config.engine,
                      fast: config.fast,
                      favoriteUid: favorite.uid,
                      rowModelId: row.anchor.modelId,
                    },
                  }),
                );
              }
        }
        onStar={
          sizer
            ? noop
            : selectionPolicy === 'personalized'
              ? () => removeFavorite(row.anchor, row.entry)
              : undefined
        }
      />
    );
    if (sizer) return rowElement;
    return (
      <ModelSourceUsageProvider
        key={key}
        isolated
        providers={provider ? [provider] : NO_PROVIDERS}
        scope={{ deviceId: rowDeviceId, taskId: rowDeviceId === providerUsage?.deviceId ? providerUsage.taskId : undefined }}
        {...(providerGroupUsage
          ? { groupUsageOf: (providerId: string) => providerGroupUsage(rowDeviceId, providerId) }
          : {})}
      >
        {rowElement}
      </ModelSourceUsageProvider>
    );
  };

  const widthSizerActive =
    !deferCatalog && (sizeFromCatalog || narrowRows || windowed || listRail.kind !== 'all' || query.trim() !== '');
  const widthSizerSections = useMemo(
    () => {
      if (!widthSizerActive) return [];
      const base = buildUnifiedListSections({
        entries: resolvableEntries,
        favorites,
        recentModels,
        ...(resolveDeviceFavorite ? { resolveForeignFavorite: resolveDeviceFavorite } : {}),
        ...(resolvePluginFavorite ? { resolvePluginEngineFavorite: resolvePluginFavorite } : {}),
        query: '',
        rail: RAIL_ALL,
        effectiveEngineOf,
        providerOrder,
        ...(listHiddenProviderIds?.size ? { listHiddenProviderIds } : {}),
        ...(resolveStoredProviderAlias ? { resolveStoredProviderAlias } : {}),
      });
      if (mekaHub?.showCollectionTab && mekaHubGroupMeta && mekaHubMainRows.length > 0) {
        return [
          ...base,
          {
            key: 'group:meka-hub',
            kind: 'group' as const,
            mekaHubGroup: mekaHubGroupMeta,
            rows: mekaHubMainRows,
          },
        ];
      }
      return base;
    },
    [
      widthSizerActive,
      resolvableEntries,
      resolveStoredProviderAlias,
      favorites,
      recentModels,
      resolveDeviceFavorite,
      resolvePluginFavorite,
      effectiveEngineOf,
      providerOrder,
      listHiddenProviderIds,
      mekaHub?.showCollectionTab,
      mekaHubGroupMeta,
      mekaHubMainRows,
    ],
  );
  const widthSizerRef = useRef<HTMLDivElement>(null);
  const [sizingFont, setSizingFont] = useState(() => {
    if (!widthSizerActive || typeof document === 'undefined') return null;
    const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
    return { family, measure: createWidthMeasure(family) };
  });
  const widthMeasure = sizingFont?.measure;
  useLayoutEffect(() => {
    const probe = widthSizerRef.current;
    if (!probe) return;
    const update = (fontsChanged = false) => {
      const next = getComputedStyle(probe).fontFamily || 'sans-serif';
      setSizingFont(current => current?.family === next && !fontsChanged
        ? current
        : { family: next, measure: createWidthMeasure(next) });
    };
    const onFontsLoaded = () => update(true);
    const onResize = () => update();
    update();
    document.fonts?.addEventListener('loadingdone', onFontsLoaded);
    window.addEventListener('resize', onResize);
    return () => {
      document.fonts?.removeEventListener('loadingdone', onFontsLoaded);
      window.removeEventListener('resize', onResize);
    };
  }, [widthSizerActive]);
  const widthCandidates = useMemo(() => {
    if (!widthMeasure) return null;
    let widestLabel = '';
    let labelWidth = -1;
    let widestRow: UnifiedListRow | undefined;
    let rowWidth = -1;
    for (const section of widthSizerSections) {
      const label = sectionLabel(section);
      const width = widthMeasure(label, 12, 500);
      if (width > labelWidth) {
        widestLabel = label;
        labelWidth = width;
      }
      for (const row of section.rows) {
        const { entry } = row;
        const config = row.boundPluginOnly
          ? null
          : row.mekaHub
            ? (row.mekaHub.kind === 'builtin' ? mekaBuiltinConfigOf(row) : null)
            : row.agentDeviceId && row.favorite
              ? resolveFavoriteRowConfig({ entry: row.entry, item: row.favorite })
              : configOf(row.entry, row.favorite ?? row.recent, RAIL_ALL);
        const price = row.agentDeviceId || row.mekaHub?.sourceDeviceId ? null : priceDisplayOf(entry, config);
        const name = widthMeasure(localizedModelName(entry.displayName, t), 14, 500);
        const acpEffort = !row.boundPluginOnly && row.mekaHub?.kind === 'acp' ? mekaAcpEffortOf(row) : null;
        const effort = configurationEnabled === true && config?.effort
          ? 4 + widthMeasure(effortLabelOf(config.agent, config.effort), 12, 400)
          : configurationEnabled === true && acpEffort
            ? 4 + widthMeasure(pluginEngineEffortLabel(acpEffort), 12, 400)
            : 0;
        const fast = configurationEnabled === true && config?.fast ? 15 : 0;
        const star = selectionPolicy === 'personalized' ? 28 : 0;
        const customize = configurationEnabled && !row.agentDeviceId && !row.recent ? 28 : 0;
        const badge = price?.kind === 'free'
          ? 24 + widthMeasure(t('newChat.modelSelector.pricing.free'), 10, 500)
          : price?.tier
            ? 8 + widthMeasure((price.symbol ?? '$').repeat(price.tier), 11, 600) + 0.5 * price.tier
              + (price.discountPct !== undefined ? 20 + widthMeasure(`↓${price.discountPct}%`, 10, 500) : 0)
            : 0;
        const payment = entry.availability === 'requires_payment' && !entry.upstreamAccess
          ? (paymentRequiredLabel ? 38 + widthMeasure(paymentRequiredLabel, 10, 400) : 0)
            + (paymentRequiredUnlockLabel ? 8 + widthMeasure(paymentRequiredUnlockLabel, 11, 500) : 0)
          : 0;
        const primary = 58 + name + Math.min(118, 12 + effort + fast) + star + customize + badge + payment;
        const description = !row.agentDeviceId && ownCatalog && entry.providerId === 'xd'
          && localizedModelDescription({ id: entry.modelId, group: entry.group }, t);
        const secondary = description
          ? 50 + Math.min(widthMeasure(providerHeading(entry.providerId), 12, 400), widthMeasure('0', 12, 400) * 30)
          : 0;
        const width = Math.max(primary, secondary);
        if (width > rowWidth) {
          widestRow = row;
          rowWidth = width;
        }
      }
    }
    return { label: widestLabel, row: widestRow };
  }, [widthMeasure, widthSizerSections, sectionLabel, configOf, mekaBuiltinConfigOf, mekaAcpEffortOf, pluginEngineEffortLabel, priceDisplayOf, configurationEnabled,
    effortLabelOf, selectionPolicy, paymentRequiredLabel, paymentRequiredUnlockLabel,
    ownCatalog, providerHeading, t]);

  const renderSectionLabel = (section: (typeof sections)[number]) => {
    if (section.mekaHubGroup) {
      return (
        <div
          data-testid="meka-hub-assigned-group-header"
          data-group-label={section.mekaHubGroup.label}
          className="flex flex-wrap items-center gap-1.5 px-2.5 pb-1 pt-2 text-12 font-medium leading-[1.33] text-[var(--cmd-palette-item-meta)]"
        >
          <span className="truncate">{section.mekaHubGroup.label}</span>
          {section.mekaHubGroup.paused ? (
            <Badge
              tone="outline"
              size="xs"
              data-testid="meka-hub-assigned-group-paused-badge"
            >
              {t('newChat.modelSelector.mekaHub.statusPaused')}
            </Badge>
          ) : null}
          {!section.mekaHubGroup.paused ? (
            <MekaHubGroupQuotaSummary
              rollup={mekaHubQuotaRollup}
              nowMs={mekaHubQuotas.nowMs}
            />
          ) : null}
        </div>
      );
    }
    const label = sectionLabel(section);
    const quotaProvider = quotaProviderOf(section);
    const quotaSourceName = quotaProvider && section.group?.type !== 'provider'
      ? providerHeading(quotaProvider)
      : undefined;
    const access = groupAccess(section);
    return (
      <>
        <div
          data-group-label={label}
          {...(section.group?.type === 'provider'
            ? { 'data-group-provider': section.group.providerId }
            : {})}
          className="flex flex-wrap items-center gap-1.5 px-2.5 pb-1 pt-2 text-12 font-medium leading-[1.33] text-[var(--cmd-palette-item-meta)]"
        >
          <span className="truncate">{label}</span>
          {quotaProvider && <ModelPoolQuotaSummary providerId={quotaProvider} {...(quotaSourceName ? { sourceName: quotaSourceName } : {})} />}
        </div>
        {access && section.group && <div className="px-2.5 pb-1">
          <UpstreamApplicationGuide access={access} provider={providerLabel(section.group.providerId)} disabled={interactionDisabled || actionPending} />
        </div>}
      </>
    );
  };
  const hostRoutedPluginOptions = (entry: ModelDisplayEntry, config: UnifiedRowConfig | null) => {
    if (!pluginEngines) return [];
    const provider = providers.find(item => item.id === entry.providerId);
    if (!config && !provider?.connected) return [];
    return matchingHostRoutedPluginHarnesses(pluginEngines.engines, entry, deviceId, provider).map(engine => {
      const routedProviderId = pluginEngineHostRoutedProviderId(engine.key, entry.providerId);
      const routedModelId = resolveHostRoutedPluginHarnessModelId(
        engine, entry, config?.agent, config?.wireModelId ?? entry.modelId,
      );
      const active = pluginEngines.active?.providerId === routedProviderId &&
        pluginEngines.active.modelId === routedModelId &&
        (pluginEngines.active.deviceId ?? null) === (engine.deviceId ?? null);
      const byokEffort = boundByokPluginEffort(engine, provider, routedModelId, active ? pluginEngines.active?.effort : undefined);
      const choose = (effort: PluginEngineEffort | null, effortOnly = false) => runExternal(async () => {
        const apply = effortOnly && active ? pluginEngines.onSelectEffort ?? pluginEngines.onSelect : pluginEngines.onSelect;
        const result = await apply({
          providerId: routedProviderId,
          modelId: routedModelId,
          permissionMode: engine.defaultPermissionMode,
          ...(effort ? { effort } : {}),
          ...(engine.deviceId ? { deviceId: engine.deviceId } : {}),
        });
        if (result !== false && !effortOnly) onPluginEnginePicked?.();
        return result;
      });
      return {
        engine,
        providerId: routedProviderId,
        active,
        ...(byokEffort ? { byokEffort, onSelectEffort: (effort: PluginEngineEffort) => choose(effort, true) } : {}),
        onSelect: () => {
          void choose(byokEffort ? byokEffort.effort : config?.effort && isPluginEngineEffort(config.effort) ? config.effort : null);
        },
      };
    });
  };
  const boundPluginOptions = (row: Extract<UnifiedListRow, { boundPluginOnly: true }>, provider: ProviderView | undefined) => {
    if (!provider?.connected || !provider.byokPluginEngine || provider.hidden || provider.suspended ||
      (provider.byokPluginInstallState && provider.byokPluginInstallState !== 'installed')) return [];
    const model = provider.byokPluginModels?.find(candidate => candidate.id === row.entry.modelId);
    if (!model || model.defaultEnabled === false || model.upstreamAccess?.state === 'requires_application'
      || !isModelSelectableForNewRoute(model)) return [];
    const options = hostRoutedPluginOptions(row.entry, null);
    const favorite = row.favorite;
    return favorite
      ? options.filter(option => option.providerId === favorite.providerId && option.engine.availability.state === 'available')
      : options;
  };
  const renderBoundOption = (row: Extract<UnifiedListRow, { boundPluginOnly: true }>, measurementOnly: boolean, navigation?: RowNavigationProps, grouped = false) => {
    const provider = providers.find(item => item.id === row.entry.providerId);
    const options = measurementOnly ? [] : boundPluginOptions(row, provider);
    const mainOption = options.find(option => option.active) ?? options[0];
    const unavailable = !measurementOnly && provider
      ? findUnavailableBoundByokEngine(pluginEngines?.engines ?? [], provider, row.entry.modelId)
      : undefined;
    const iconDataUrl = mainOption?.engine.iconDataUrl ?? unavailable?.iconDataUrl;
    const priceDisplay = priceDisplayOf(row.entry, null);
    const effort = configurationEnabled === true ? mainOption?.byokEffort?.effort : null;
    const controller = pluginEngineFavoritesController;
    const favorite = row.favorite ?? (mainOption
      ? favorites.find(item => item.providerId === mainOption.providerId && item.modelId === row.entry.modelId)
      : undefined);
    const favoriteTarget = mainOption?.engine.availability.state === 'available'
      ? { ...mainOption.engine, providerId: mainOption.providerId }
      : null;
    const locked = row.entry.upstreamAccess?.state === 'requires_application';
    const selectionUnavailable = !!row.favorite && !mainOption;
    return (
      <UnifiedModelRow
        key={anchorKey(row.anchor)}
        {...navigation}
        entry={row.entry}
        anchor={row.anchor}
        config={null}
        {...lockedRowProps(row, !measurementOnly, grouped)}
        pluginMark={measurementOnly ? <span className="h-3 w-3 shrink-0" /> : (
          <>
            <PluginEngineIcon iconDataUrl={iconDataUrl} size={12} />
            {effort && <span className="truncate">{pluginEngineEffortLabel(effort)}</span>}
          </>
        )}
        narrow={narrowRows}
        measurementOnly={measurementOnly}
        selected={!measurementOnly && !locked && boundSelected(row)}
        active={sameAnchor(flyAnchor, row.anchor)}
        isFavoriteRow={!!favorite}
        justFavorited={false}
        interactionDisabled={measurementOnly || rowIsDisabled(row)}
        selectionUnavailable={selectionUnavailable}
        customizable={!selectionUnavailable}
        sourceNotice={selectionUnavailable ? t('newChat.pluginEngines.unavailable') : undefined}
        {...(favorite ? { onStar: () => removePluginEngineFavorite(favorite.uid) }
          : controller && favoriteTarget && controller.canFavorite(favoriteTarget, row.entry.modelId)
            ? { onStar: () => controller.addFavorite(favoriteTarget, row.entry.modelId, null, anchorKey(row.anchor)) }
            : {})}
        effortLabelOf={effortLabelOf}
        providers={providers}
        {...(priceDisplay ? { priceDisplay } : {})}
        onReveal={(anchor, element, toggle) => revealFlyout(anchor, element, toggle, true)}
        onRevealForKeyboard={(anchor, element) => revealFlyoutForKeyboard(anchor, element, true)}
        onSelect={(element) => {
          if (options.length === 1 && mainOption?.engine.availability.state === 'available') mainOption.onSelect();
          else revealFlyout(row.anchor, element, false, true);
        }}
      />
    );
  };
  const mekaPrefetchSourceByAnchorKey = useMemo(() => {
    const map = new Map<string, MekaProviderHubSharedSource>();
    for (const section of sections) {
      for (const row of section.rows) {
        if (!row.boundPluginOnly && row.mekaHub && row.mekaHub.source.bindMode !== 'local_self') {
          map.set(anchorKey(row.anchor), row.mekaHub.source);
        }
      }
    }
    return map;
  }, [sections]);

  const handleListPrefetchEvent = useCallback(
    (event: React.SyntheticEvent<HTMLElement>) => {
      if (mekaPrefetchSourceByAnchorKey.size === 0) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const rowEl = target.closest('[data-unified-anchor]');
      const key = rowEl?.getAttribute('data-unified-anchor');
      if (!key) return;
      const source = mekaPrefetchSourceByAnchorKey.get(key);
      if (source) prefetchMekaSource(source);
    },
    [mekaPrefetchSourceByAnchorKey, prefetchMekaSource],
  );

  const renderMekaHubOption = (
    row: BuiltInUnifiedListRow,
    measurementOnly: boolean,
    navigation?: RowNavigationProps,
  ): ReactNode => {
    const meta = row.mekaHub!;
    const key = anchorKey(row.anchor);
    const recentRow = !!row.recent;
    const isFavRow = !!row.favorite;
    const selectionUnavailable = !meta.selectable;
    const notice = selectionUnavailable ? t(mekaHubBlockReasonI18nKey(meta.reasonKind)) : undefined;
    const inMekaContext =
      mekaCollectionRailSelected || (listRail.kind === 'all' && !recentRow && !isFavRow);
    const displaySourceLabel = inMekaContext
      ? meta.compactSourceLabel
      : isFavRow
        ? (meta.sourceDifferentiator ? `Cindy Meka · ${meta.sourceDifferentiator}` : 'Cindy Meka')
        : meta.sourceLabel;
    const canStar = !measurementOnly && canFavoriteMekaRow(row);
    const starHandler = canStar
      ? () => (isFavRow ? removeMekaFavorite(row) : addMekaFavorite(row))
      : undefined;
    const sourceQuotaSummary = mekaHubQuotas.quotaBySourceId.get(meta.source.sourceId);

    if (meta.kind === 'acp') {
      const acpQuota = selectionUnavailable
        ? null
        : resolveMekaHubModelQuota(sourceQuotaSummary, {
            wireModelId: meta.pluginRow.id,
            modelKey: meta.model.modelKey,
            displayName: meta.model.displayName,
            isAcp: true,
            nowMs: mekaHubQuotas.nowMs,
          });
      const acpEffort = mekaAcpEffortOf(row);
      const acpCustomizable = !recentRow && meta.selectable && (
        configurationEnabled === true &&
        (meta.pluginRow.efforts.length > 1 || canStar)
      );
      const acpIcon = (
        <PluginEngineIcon
          size={12}
          iconDataUrl={meta.engine.iconDataUrl}
          className="shrink-0"
        />
      );
      return (
        <UnifiedModelRow
          key={key}
          narrow={narrowRows}
          {...(compactEffortLabelOf ? { compactEffortLabelOf } : {})}
          {...navigation}
          measurementOnly={measurementOnly}
          entry={row.entry}
          anchor={row.anchor}
          config={null}
          pluginMark={
            measurementOnly ? (
              <span className="h-3 w-3 shrink-0" />
            ) : (
              <>
                {acpIcon}
                {configurationEnabled === true && acpEffort ? (
                  <span className="truncate">{pluginEngineEffortLabel(acpEffort)}</span>
                ) : null}
              </>
            )
          }
          {...(meta.pluginRow.efforts.length > 1
            ? {
                pluginQuickEffort: {
                  efforts: meta.pluginRow.efforts,
                  effort: acpEffort,
                  recommended: meta.pluginRow.defaultEffort ?? null,
                  labelOf: (level) => (isPluginEngineEffort(level) ? pluginEngineEffortLabel(level) : level),
                  icon: acpIcon,
                  title: meta.engine.name,
                },
              }
            : {})}
          sourceLabel={displaySourceLabel}
          sourceNotice={notice}
          renderSourceDetails={(narrowLayout) => (
            <MekaHubRowSourceDetails
              label={displaySourceLabel}
              tooltipLabel={meta.fullSourceLabel}
              quota={acpQuota}
              nowMs={mekaHubQuotas.nowMs}
              narrowLayout={narrowLayout}
            />
          )}
          selected={!measurementOnly && isMekaRowSelected(row)}
          active={!measurementOnly && sameAnchor(flyAnchor, row.anchor)}
          isFavoriteRow={isFavRow}
          justFavorited={!measurementOnly && justFavorited === key}
          configurationEnabled={configurationEnabled}
          customizable={acpCustomizable}
          interactionDisabled={measurementOnly || interactionDisabled || actionPending}
          selectionUnavailable={selectionUnavailable}
          effortLabelOf={effortLabelOf}
          providers={[meta.provider]}
          onReveal={measurementOnly || !acpCustomizable ? noop : revealFlyout}
          onRevealForKeyboard={measurementOnly || !acpCustomizable ? noop : revealFlyoutForKeyboard}
          onSelect={measurementOnly ? noop : () => selectMekaRow(row)}
          {...(!measurementOnly && configurationEnabled === true && acpCustomizable && meta.pluginRow.efforts.length > 1
            ? {
                onQuickConfig: toggleQuickMenu,
                quickConfigOpen: quickMenu.isOpen(row.anchor),
                quickEffortScrub: {
                  onEffortChange: (nextEffort) =>
                    isPluginEngineEffort(nextEffort) ? applyMekaAcpEffort(row, nextEffort) : false,
                  onScrubStart: openQuickMenuForScrub,
                  onScrubMove: quickMenu.updateScrubPos,
                  onScrubEnd: endQuickMenuScrub,
                },
              }
            : {})}
          {...(starHandler ? { onStar: starHandler } : {})}
        />
      );
    }

    const config = mekaBuiltinConfigOf(row);
    const builtinQuota = selectionUnavailable
      ? null
      : resolveMekaHubModelQuota(sourceQuotaSummary, {
          wireModelId: config.wireModelId ?? row.entry.modelId,
          modelKey: meta.model.modelKey,
          displayName: meta.model.displayName,
          isAcp: false,
          nowMs: mekaHubQuotas.nowMs,
        });
    const priceDisplay = meta.sourceDeviceId === null ? priceDisplayOf(row.entry, config) : null;
    const builtinCustomizable = !!configurationEnabled && !recentRow && meta.selectable;
    return (
      <UnifiedModelRow
        key={key}
        narrow={narrowRows}
        {...(compactEffortLabelOf ? { compactEffortLabelOf } : {})}
        {...navigation}
        measurementOnly={measurementOnly}
        entry={row.entry}
        anchor={row.anchor}
        config={config}
        sourceLabel={displaySourceLabel}
        sourceNotice={notice}
        renderSourceDetails={(narrowLayout) => (
          <MekaHubRowSourceDetails
            label={displaySourceLabel}
            tooltipLabel={meta.fullSourceLabel}
            quota={builtinQuota}
            nowMs={mekaHubQuotas.nowMs}
            narrowLayout={narrowLayout}
          />
        )}
        selected={!measurementOnly && isMekaRowSelected(row)}
        active={!measurementOnly && sameAnchor(flyAnchor, row.anchor)}
        isFavoriteRow={isFavRow}
        justFavorited={!measurementOnly && justFavorited === key}
        {...(priceDisplay ? { priceDisplay } : {})}
        configurationEnabled={configurationEnabled}
        customizable={builtinCustomizable}
        interactionDisabled={measurementOnly || interactionDisabled || actionPending}
        selectionUnavailable={selectionUnavailable}
        effortLabelOf={effortLabelOf}
        providers={[meta.provider]}
        onReveal={measurementOnly || !builtinCustomizable ? noop : revealFlyout}
        onRevealForKeyboard={measurementOnly || !builtinCustomizable ? noop : revealFlyoutForKeyboard}
        onSelect={measurementOnly ? noop : () => selectMekaRow(row)}
        {...(!measurementOnly && configurationEnabled === true && builtinCustomizable
          ? {
              onQuickConfig: toggleQuickMenu,
              quickConfigOpen: quickMenu.isOpen(row.anchor),
              quickEffortScrub: {
                onEffortChange: (nextEffort) => applyMekaBuiltinEffort(row, config, nextEffort),
                onScrubStart: openQuickMenuForScrub,
                onScrubMove: quickMenu.updateScrubPos,
                onScrubEnd: endQuickMenuScrub,
              },
            }
          : {})}
        {...(starHandler ? { onStar: starHandler } : {})}
      />
    );
  };

  const resolveManagedHubPluginFavorite = (
    pluginFav: ResolvedPluginEngineFavorite,
  ): {
    isManagedHubPlugin: boolean;
    managedHubRow: MekaHubProjectedRow | undefined;
    favoriteSourceLabel: string | undefined;
    flyoutSourceLabel: string | undefined;
    tooltipLabel: string | undefined;
  } => {
    const isManagedHubPlugin =
      !!mekaHub?.showCollectionTab &&
      isManagedByMekaHub(mekaHub.catalog, {
        deviceId: pluginFav.engine.deviceId,
        providerId: pluginFav.engine.providerId,
      });
    if (!isManagedHubPlugin) {
      return {
        isManagedHubPlugin: false,
        managedHubRow: undefined,
        favoriteSourceLabel: undefined,
        flyoutSourceLabel: undefined,
        tooltipLabel: undefined,
      };
    }
    const targetDeviceId = pluginFav.engine.deviceId ?? null;
    const targetCanonical = unifiedModelKeyId(pluginFav.row.id);
    const managedHubRow = mekaProjectedRows.find(
      (candidate) =>
        candidate.kind === 'acp' &&
        candidate.sourceDeviceId === targetDeviceId &&
        candidate.source.localProviderId === pluginFav.engine.providerId &&
        (candidate.pluginRow.id === pluginFav.row.id ||
          unifiedModelKeyId(candidate.pluginRow.id) === targetCanonical),
    );
    return {
      isManagedHubPlugin: true,
      managedHubRow,
      favoriteSourceLabel: managedHubRow?.sourceDifferentiator
        ? `Cindy Meka · ${managedHubRow.sourceDifferentiator}`
        : 'Cindy Meka',
      flyoutSourceLabel: managedHubRow?.sourceLabel ?? 'Cindy Meka',
      tooltipLabel: managedHubRow?.fullSourceLabel,
    };
  };

  const renderOption = (row: UnifiedListRow, navigation?: RowNavigationProps, grouped = false) => {
    if (row.boundPluginOnly) return renderBoundOption(row, false, navigation, grouped);
    if (row.mekaHub) return renderMekaHubOption(row, false, navigation);
    if (row.pluginEngine) {
      const managedPlugin = resolveManagedHubPluginFavorite(row.pluginEngine);
      return (
        <PluginEngineFavoriteRow
          key={anchorKey(row.anchor)}
          resolved={row.pluginEngine}
          {...(managedPlugin.favoriteSourceLabel
            ? { sourceLabelOverride: managedPlugin.favoriteSourceLabel }
            : {})}
          {...(managedPlugin.tooltipLabel
            ? { sourceTooltipOverride: managedPlugin.tooltipLabel }
            : {})}
          {...navigation}
          anchor={row.anchor}
          active={sameAnchor(flyAnchor, row.anchor)}
          usageScope={pluginUsageScope}
          configurationEnabled={configurationEnabled === true}
          interactionDisabled={interactionDisabled || actionPending}
          onSelect={() => selectPluginEngineFavorite(row.pluginEngine!)}
          {...(selectionPolicy === 'personalized' && pluginEngineFavoritesController
            ? { onRemove: () => pluginEngineFavoritesController.removeFavorite(row.pluginEngine!.favorite.uid) }
            : {})}
          onReveal={revealFlyout}
          onRevealForKeyboard={revealFlyoutForKeyboard}
          {...(pluginEngineFavoritesController ? {
            onQuickConfig: toggleQuickMenu,
            quickConfigOpen: quickMenu.isOpen(row.anchor),
            quickEffortScrub: {
              onEffortChange: (effort) => pluginEngineFavoritesController.updateFavoriteEffort(row.pluginEngine!, effort),
              onScrubStart: openQuickMenuForScrub,
              onScrubMove: quickMenu.updateScrubPos,
              onScrubEnd: endQuickMenuScrub,
            },
          } : {})}
        />
      );
    }
    if (row.agentDeviceId) return renderDeviceFavoriteRow(row, false, navigation);
    const config = withOptimisticConfig(
      row.anchor,
      configOf(row.entry, row.favorite ?? row.recent, effectiveRail),
      optimisticConfig,
    );
    const key = anchorKey(row.anchor);
    const priceDisplay = priceDisplayOf(row.entry, config);
    const matchingFavorite = row.recent
      ? favorites.find((favorite) => {
          if (resolveStoredEntryWithAlias(favorite.providerId, favorite.modelId) !== row.entry) return false;
          const favoriteConfig = resolveFavoriteRowConfig({
            entry: row.entry,
            item: favorite,
            agentFastModeCapable,
          });
          return (
            favoriteConfig.engine === config.engine &&
            favoriteConfig.effort === config.effort &&
            favoriteConfig.fast === config.fast
          );
        })
      : undefined;
    const recentRow = !!row.recent;
    const starredFavorite = row.favorite ?? matchingFavorite;
    const rowDisabled = rowIsDisabled(row, config);
    const routeNotice = rowDisabled
      ? routeUnavailableNotice?.(
          row.entry.providerId,
          config.wireModelId ?? row.entry.modelId,
          config.agent,
        ) ?? undefined
      : undefined;
    return (
      <UnifiedModelRow
        key={key}
        narrow={narrowRows}
        {...(compactEffortLabelOf ? { compactEffortLabelOf } : {})}
        {...navigation}
        entry={row.entry}
        anchor={row.anchor}
        config={config}
        sourceLabel={sourceRouteLabel?.(row.entry.providerId, row.entry.modelId)
          ?? (showsSourceRow ? aggregateSourceLabel(row.entry.providerId) : undefined)}
        sourceNotice={remoteActiveDeviceId
          ? remoteSources?.homeUnavailableReasonOf?.(remoteActiveDeviceId, row.entry.providerId)
          : routeNotice}
        selected={!row.entry.upstreamAccess && isSelectedRow(row.anchor, row.entry)}
        active={sameAnchor(flyAnchor, row.anchor)}
        isFavoriteRow={!!starredFavorite}
        justFavorited={justFavorited === key}
        {...(priceDisplay ? { priceDisplay } : {})}

        configurationEnabled={configurationEnabled}
        customizable={!!configurationEnabled && !recentRow}
        interactionDisabled={rowDisabled}
        {...lockedRowProps(row, true, grouped)}
        groupQuota={quotaFor(row.entry, config)}
        effortLabelOf={effortLabelOf}
        providers={providers}
        onReveal={recentRow ? noop : revealFlyout}
        onRevealForKeyboard={recentRow ? noop : revealFlyoutForKeyboard}
        onSelect={() => selectRow(row.anchor, config, starredFavorite, row.entry)}
        {...(configurationEnabled === true && !recentRow ? {
          onQuickConfig: toggleQuickMenu,
          quickConfigOpen: quickMenu.isOpen(row.anchor),
          quickEffortScrub: {
            onEffortChange: (effort) => applyEffort(row.anchor, row.entry, config, effort),
            onScrubStart: openQuickMenuForScrub,
            onScrubMove: quickMenu.updateScrubPos,
            onScrubEnd: endQuickMenuScrub,
          },
        } : {})}
        onStar={
          selectionPolicy === 'personalized'
            ? recentRow
              ? () =>
                  matchingFavorite
                    ? removeFavorite(
                        {
                          kind: 'fav',
                          uid: matchingFavorite.uid,
                          providerId: matchingFavorite.providerId,
                          modelId: matchingFavorite.modelId,
                        },
                        row.entry,
                      )
                    : addFavorite(row.anchor, config)
              : () =>
                  row.favorite
                    ? removeFavorite(row.anchor, row.entry)
                    : addFavorite(row.anchor, config)
            : undefined
        }
      />
    );
  };

  const renderSection = (section: (typeof sections)[number], previous?: (typeof sections)[number]) => {
    const grouped = !!(focusedProviderAccess || groupAccess(section));
    return (
      <div key={section.key} role="group" aria-label={sectionLabel(section)}>
        {section.hidden && !previous?.hidden ? hiddenDisclosure : null}
        {renderSectionLabel(section)}
        {section.rows.map((row) => renderOption(row, undefined, grouped))}
      </div>
    );
  };
  const visibleGroups = new Map<number, typeof modelWindow.virtualItems>();
  for (const measurement of modelWindow.virtualItems) {
    const index = modelWindow.items[measurement.index]!.sectionIndex;
    const group = visibleGroups.get(index);
    if (group) group.push(measurement);
    else visibleGroups.set(index, [measurement]);
  }

  const boundPluginUnavailable = (provider: ProviderView, modelId: string) => {
    const unavailable = findUnavailableBoundByokEngine(pluginEngines?.engines ?? [], provider, modelId);
    if (unavailable) return <BoundByokUnavailableEngineRow engine={unavailable} />;
    return (
      <div className="flex items-center justify-between gap-2 px-2 py-1 text-12 text-[var(--text-secondary)]">
        <span className="min-w-0">
          {provider.byokPluginEngine?.name || t('newChat.pluginEngines.genericName')} · {t(boundByokUnavailableKey(provider))}
        </span>
        {!provider.byokPluginBindingInvalid && provider.byokPluginInstallState !== 'installing' && provider.byokPluginInstallState !== 'installed' && (
          <Button size="sm" variant="secondary" disabled={interactionDisabled || actionPending}
            onClick={() => void runExternal(async () => {
              const status = await window.electronAPI.modelAccess.retryByok(provider.byokPluginEngine?.pluginId);
              if (status.bindingRetry !== 'unconfirmed') return true;
              toast.warning(t('newChat.pluginEngines.byokBindingUnconfirmed'));
              return false;
            })}>
            {t(provider.byokPluginInstallState === 'confirmation-required' ? 'newChat.pluginEngines.byokReviewInstall' : 'newChat.pluginEngines.byokRetryInstall')}
          </Button>
        )}
      </div>
    );
  };
  const listPrefix = (
    <>
      {followSession && (
        <>
          <button
            type="button"
            disabled={interactionDisabled || actionPending}
            onClick={() => void runExternal(followSession.onFollow)}
            role="option"
            aria-selected={followSession.active}
            data-follow-session-row
            {...menuRowAttrs({ checked: followSession.active, disabled: interactionDisabled })}
            className={cn(
              COMPOSER_MENU_ROW,
              'flex w-full items-center justify-between px-3 py-2 text-left',
              followSession.active && 'bg-sidebar-item-hover data-[menu-active]:bg-transparent',
              interactionDisabled && 'cursor-not-allowed opacity-50',
            )}
          >
            {withMenuLabels(
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium leading-5">{followSession.label}</span>
                {followSession.detail && (
                  <span data-follow-detail className="truncate text-12 font-normal leading-[1.4] text-[var(--text-secondary)]">
                    {followSession.detail}
                  </span>
                )}
              </span>,
            )}
            {followSession.active && (
              <Check size={15} className="ml-2 shrink-0 text-[var(--model-item-check)]" />
            )}
          </button>
          <div className="mx-1 my-1 h-px bg-[var(--cmd-palette-border)]" />
        </>
      )}
      {sessionEngineFilter?.pendingTarget && (
        <div
          role="note"
          data-cross-engine-warning
          title={t('newChat.modelSelector.unified.crossEngineWarning')}
          className={cn(
            'flex items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-11 leading-[1.5] text-[var(--warning-fg)]',
            'w-0 min-w-full',
          )}
        >
          <TriangleAlert size={12} className="shrink-0" />
          <span className="min-w-0 break-words">
            {t('newChat.modelSelector.unified.crossEngineWarning')}
          </span>
        </div>
      )}
      {mekaCollectionRailSelected &&
      mekaProjectedRows.length > 0 &&
      mekaProjectedRows.every((row) => !row.selectable && row.reasonKind === 'local_workspace_only') ? (
        <div
          role="note"
          data-testid="meka-hub-remote-workspace-guidance"
          className="mx-2 mb-1 rounded-md border border-[var(--model-dropdown-border)] px-2.5 py-1.5 text-11 leading-[1.4] text-[var(--text-secondary)]"
        >
          {t('newChat.modelSelector.mekaHub.localWorkspaceOnlyHint')}
        </div>
      ) : null}
      {favoritesListDeviceId && remoteFavorites.error ? <div role="status" className="px-3 py-2 text-13 text-[var(--text-secondary)]">{t(favoritesSyncFailureI18nKey(remoteFavorites.errorCode))}</div> : null}
      {separateAllPrefix && !catalogNotice && !remoteListPending && (
        <>
          {favoritesSection ? renderSection(favoritesSection) : null}
          {pinnedTop ?? null}
          {visiblePluginEngines && visiblePluginEngines.engines.length > 0 ? (
            <PluginEnginesSection
              picker={visiblePluginEngines}
              query={query}
              usageScope={pluginUsageScope}
              showsSourceRow={showsSourceRow}
              onPicked={() => onPluginEnginePicked?.()}
              {...(pluginEngineFavoritesController ? { favorites: pluginEngineFavoritesController } : {})}
              configurationEnabled={configurationEnabled === true}
              interactionDisabled={interactionDisabled || actionPending}
              panelElement={panelElement}
              {...(overlayClassName !== undefined ? { overlayClassName } : {})}
            />
          ) : null}
        </>
      )}
      {favoritesPinned && listRail.kind === 'favorites' && !query.trim() ? favoritesPinned : null}
      {!remoteListPending && remoteRail !== null ? remoteSources?.status : null}
      {routeTabs && routeSub === ROUTE_ALL && !remoteListPending && !catalogNotice ? (
        <>
          {favoritesSection ? renderSection(favoritesSection) : null}
          {modelGroupsView ?? null}
          {visiblePluginEngines && mergedPluginEngines.length > 0 ? (
            <PluginEnginesSection
              picker={{ ...visiblePluginEngines, engines: mergedPluginEngines }}
              query=""
              usageScope={pluginUsageScope}
              showsSourceRow={showsSourceRow}
              onPicked={() => onPluginEnginePicked?.()}
              {...(pluginEngineFavoritesController ? { favorites: pluginEngineFavoritesController } : {})}
              configurationEnabled={configurationEnabled === true}
              interactionDisabled={interactionDisabled || actionPending}
              panelElement={panelElement}
              {...(overlayClassName !== undefined ? { overlayClassName } : {})}
            />
          ) : null}
        </>
      ) : null}
    </>
  );

  const pinnedSubTabs = deferCatalog ? null
    : allTabs && allSub !== null && !remoteListPending ? (
      <PickerSubTabs
        tabs={allTabs}
        active={allSub}
        onSelect={(sub) => pickBrand(ALL_CELL_KEY, sub)}
        disabled={interactionDisabled}
        label={t('newChat.modelSelector.unified.railAll')}
        className="px-2.5 py-2"
      />
    ) : brandTabs && brandRailKey && !remoteListPending && !catalogNotice ? (
      <PickerSubTabs
        tabs={brandTabs}
        active={activeBrand}
        onSelect={(brand) => pickBrand(brandRailKey, brand)}
        disabled={interactionDisabled}
        label={t('newChat.modelSelector.unified.brandTabs')}
        className="px-2.5 py-2"
      />
    ) : routeTabs && routeSub !== null && !remoteListPending && !catalogNotice ? (
      <PickerSubTabs
        tabs={routeTabs}
        active={routeSub}
        onSelect={(sub) => pickBrand(ROUTE_CELL_KEY, sub)}
        disabled={interactionDisabled}
        label={t('modelGroups.title')}
        className="px-2.5 py-2"
      />
    ) : null;

  const panelContent = (
    <div
      ref={panelRoot}
      className={cn(
        'flex min-h-0 min-w-0 shrink',
        deferCatalog && '[[data-morph-side]_&]:w-[min(460px,calc(100vw-48px))] [[data-morph-side]_&]:max-w-full',
      )}
      style={{ height: '428px' }}
    >
      <UnifiedModelRail
        providerUsage={providerUsage}
        {...(providerGroupUsage ? { providerGroupUsage } : {})}
        {...(routeUsageMember ? { routeUsageMember } : {})}
        {...(mekaHub?.managedShareIds.size ? { hiddenShareIds: mekaHub.managedShareIds } : {})}
        {...(mekaHub?.showCollectionTab ? { mekaHubCatalog: mekaHub.catalog } : {})}
        {...(mekaHubQuotaRollup ? { mekaHubQuotaRollup, mekaHubQuotaNowMs: mekaHubQuotas.nowMs } : {})}
        items={railItems}
        active={effectiveRail}
        onSelect={handleRailSelect}
        providers={providers}
        providerLabel={providerHeading}
        interactionDisabled={interactionDisabled || actionPending}
        {...(pluginEngineTabs?.length ? { pluginEngineTabs } : {})}
        {...(deviceModelGroupTabs?.length ? { modelGroupDeviceTabs: deviceModelGroupTabs } : {})}
        {...(remoteSources
          ? {
              remoteSources: {
                localProviders: remoteSources.localProviders,
                localUsageDeviceId: remoteSources.localUsageDeviceId,
                localProviderLabel: remoteSources.localProviderLabel,
                providersOf: (deviceId: string) =>
                  remoteSources.groups.find((group) => group.deviceId === deviceId)?.providers ?? [],
                labelOf: remoteSources.labelOf,
              },
            }
          : {})}
      />

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {pinnedSubTabs ? (
          <div
            data-pinned-sub-tabs
            className="w-0 min-w-full shrink-0 border-b border-[var(--model-dropdown-border)]"
          >
            {pinnedSubTabs}
          </div>
        ) : null}
        <div
          ref={scrollRef}
          data-model-list-scroll
          className={cn(
            'relative',
            'morph-panel-list-scroll flex min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain p-2 pb-3 [scrollbar-gutter:stable]',
            sizeFromCatalog && widthCandidates?.row && 'w-0 min-w-full',
            'overflow-x-hidden',
            'min-h-0',
            windowEnabled && '[overflow-anchor:none]',
          )}
          onWheel={stopWheelPropagation}
          onScroll={() => {
            if (suppressScrollDismissRef.current) {
              suppressScrollDismissRef.current = false;
              return;
            }
            needsEnsureVisibleRef.current = false;
          }}
        >
          {onQueryChange ? (
            <div ref={searchRowRef} data-model-search-row className="w-0 min-w-full shrink-0 pb-1.5">
              <SearchInput
                surface="panel"
                disabled={interactionDisabled}
                value={query}
                onChange={onQueryChange}
                placeholder={t('newChat.modelSelector.search.placeholderAll')}
                aria-label={t('newChat.modelSelector.search.placeholderAll')}
              />
            </div>
          ) : null}
          <div
            ref={highlightListRef}
            role="listbox"
            aria-label={t('newChat.modelSelector.modelListAria')}
            tabIndex={windowed ? -1 : undefined}
            onKeyDown={windowEnabled ? modelWindow.onKeyDown : undefined}
            onMouseOverCapture={handleListPrefetchEvent}
            onFocusCapture={(event) => {
              handleListPrefetchEvent(event);
              if (windowEnabled) modelWindow.onFocus(event);
            }}
            onBlurCapture={windowEnabled ? modelWindow.onBlur : waitingForWindow ? (event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setWindowed(true);
            } : undefined}
            {...menuPanelAttrs}
            className="relative flex min-w-0 flex-1 flex-col"
          >
            <MenuHighlightLayer />
            <div ref={modelWindow.prefixRef} className="shrink-0">
              {focusedProviderAccess && listRail.kind === 'provider' && (
                <div className="px-2.5 pb-1">
                  <UpstreamApplicationGuide access={focusedProviderAccess} provider={providerLabel(listRail.providerId)} disabled={interactionDisabled || actionPending} />
                </div>
              )}
              {deferCatalog ? null : listPrefix}
            </div>
            {deferCatalog ? (
              <div
                role="status"
                className="flex flex-1 items-center justify-center gap-1.5 px-3 text-13 text-[var(--text-tertiary)]"
              >
                <Spinner size={14} />
                {t('newChat.modelSelector.trigger.loading')}
              </div>
            ) : effectiveRail.kind === 'model-groups' && (routeSub === null || routeSub === ROUTE_GROUPS) ? (
            (effectiveRail.deviceId
              ? renderDeviceModelGroups?.(effectiveRail.deviceId)
              : routeSub === ROUTE_GROUPS
                ? (modelGroupsAutoView ?? modelGroupsView)
                : modelGroupsView) ?? null
          ) : effectiveRail.kind === 'model-groups' && selectedMergedPluginEngine && visiblePluginEngines ? (
            <>
              {favoritesSection ? renderSection(favoritesSection) : null}
              <PluginEnginesSection
                picker={{ ...visiblePluginEngines, engines: [selectedMergedPluginEngine] }}
                query=""
                usageScope={pluginUsageScope}
                showsSourceRow={false}
                onPicked={() => onPluginEnginePicked?.()}
                {...(pluginEngineFavoritesController ? { favorites: pluginEngineFavoritesController } : {})}
                configurationEnabled={configurationEnabled === true}
                interactionDisabled={interactionDisabled || actionPending}
                panelElement={panelElement}
                {...(overlayClassName !== undefined ? { overlayClassName } : {})}
              />
            </>
          ) : effectiveRail.kind === 'plugin-engine' ? (
            <>
              {favoritesSection ? renderSection(favoritesSection) : null}
              {visiblePluginEngines ? (
                <PluginEnginesSection
                  picker={{
                    ...visiblePluginEngines,
                    engines: directPluginEngines.filter((engine) =>
                      isSamePluginEngineChoice(engine, {
                        providerId: effectiveRail.providerId,
                        deviceId: effectiveRail.deviceId,
                      }),
                    ),
                  }}
                  query=""
                  usageScope={pluginUsageScope}
                  showsSourceRow={false}
                  onPicked={() => onPluginEnginePicked?.()}
                  {...(pluginEngineFavoritesController ? { favorites: pluginEngineFavoritesController } : {})}
                  configurationEnabled={configurationEnabled === true}
                  interactionDisabled={interactionDisabled || actionPending}
                  panelElement={panelElement}
                  {...(overlayClassName !== undefined ? { overlayClassName } : {})}
                />
              ) : (
                renderPluginEngine?.(effectiveRail.providerId, effectiveRail.deviceId) ?? null
              )}
            </>
          ) : remoteListPending ? (
            remoteSources?.failure ?? (
              <div
                role="status"
                className="flex items-center justify-center gap-1.5 px-3 py-6 text-13 text-[var(--text-tertiary)]"
              >
                <span className="inline-flex shrink-0 animate-spinner motion-reduce:animate-none">
                  <Loader2 size={13} />
                </span>
                {t('newChat.modelSelector.unified.remoteLoading')}
              </div>
            )
          ) : catalogNotice ? (
            <>
              {(listRail.kind === 'all' || listRail.kind === 'favorites') && favoritesSection ? renderSection(favoritesSection) : null}
              {listRail.kind === 'all' && pinnedTop ? pinnedTop : null}
              {listRail.kind === 'all' && visiblePluginEngines && visiblePluginEngines.engines.length > 0 ? (
                <PluginEnginesSection
                  picker={visiblePluginEngines}
                  query={query}
                  usageScope={pluginUsageScope}
                  showsSourceRow={showsSourceRow}
                  onPicked={() => onPluginEnginePicked?.()}
                  {...(pluginEngineFavoritesController ? { favorites: pluginEngineFavoritesController } : {})}
                  configurationEnabled={configurationEnabled === true}
                  interactionDisabled={interactionDisabled || actionPending}
                  panelElement={panelElement}
                  {...(overlayClassName !== undefined ? { overlayClassName } : {})}
                />
              ) : null}
              {catalogNotice}
              {hiddenPluginRowCount > 0 ? hiddenDisclosure : null}
              {hiddenPluginSection}
            </>
          ) : !hasRows && hiddenRowCount === 0 && !(routeSub === ROUTE_ALL && (hasUserRoutes || mergedPluginEngines.length > 0)) && !(listRail.kind === 'all' && (pinnedTopHasRows || hasVisiblePluginEngineMatch))
            && !(favoritesPinnedHasRows && listRail.kind === 'favorites' && !query.trim()) ? (
            mekaCollectionRailSelected && mekaHub && !query.trim() ? (
              mekaHub.catalog.assignedGroup === null ? (
                <div
                  data-testid="meka-hub-unassigned-empty"
                  className="w-0 min-w-full px-3 py-6 text-center text-13 text-[var(--text-tertiary)]"
                >
                  {t('newChat.modelSelector.mekaHub.unassignedGroupHint')}
                </div>
              ) : (
                <div
                  data-testid="meka-hub-empty-notice"
                  className="w-0 min-w-full px-3 py-6 text-center text-13 text-[var(--text-tertiary)]"
                >
                  {t('newChat.modelSelector.mekaHub.emptyForEngine')}
                </div>
              )
            ) : emptyCatalogNotice ?? (
              <div className="w-0 min-w-full px-3 py-6 text-center text-13 text-[var(--text-tertiary)]">
                {!query.trim() && listRail.kind === 'favorites'
                  ? t('newChat.modelSelector.unified.favoritesEmpty')
                  : !query.trim() && listRail.kind === 'recent'
                    ? t('newChat.modelSelector.unified.recentEmpty')
                    : t('newChat.modelSelector.search.noResults')}
              </div>
            )
          ) : (
            windowEnabled ? (
              <>
              <div
                ref={modelWindow.canvasRef}
                className="relative w-full shrink-0"
                style={{ height: modelWindow.virtualizer.getTotalSize() }}
              >
                {Array.from(visibleGroups, ([index, items]) => {
                  const section = listSections[index]!;
                  const grouped = !!(focusedProviderAccess || groupAccess(section));
                  return (
                    <div key={section.key} role="group" aria-label={sectionLabel(section)} className="absolute inset-x-0 top-0">
                      {items.map((measurement) => {
                        const item = modelWindow.items[measurement.index]!;
                        return (
                          <div
                            key={item.key}
                            ref={modelWindow.virtualizer.measureElement}
                            className="absolute inset-x-0"
                            style={{
                              top: measurement.start - modelWindow.scrollMargin,
                              paddingTop: item.row && item.rowIndex > 0 ? 4 : undefined,
                            }}
                            data-index={measurement.index}
                            data-window-key={item.key}
                          >
                            {item.row ? renderOption(item.row, {
                              tabIndex: modelWindow.entryKey === item.key ? 0 : -1,
                              position: { index: item.rowIndex + 1, total: section.rows.length },
                            }, grouped) : <>
                              {section.hidden && !listSections[index - 1]?.hidden ? hiddenDisclosure : null}
                              {renderSectionLabel(section)}
                            </>}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
              {hiddenListTail}
              </>
            ) : <>{listSections.map((section, index) => renderSection(section, listSections[index - 1]))}{hiddenListTail}</>
          )}
          </div>
        </div>
        {widthSizerActive && (
          <div
            ref={widthSizerRef}
            aria-hidden
            role="presentation"
            data-width-sizer
            className="morph-panel-list-scroll invisible h-0 overflow-hidden px-2 [scrollbar-gutter:stable]"
          >
            {widthCandidates && (
              <>
                <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-12 font-medium leading-[1.33]">
                  <span className="truncate">{widthCandidates.label}</span>
                </div>
                {widthCandidates.row && ((row) => {
                  if (!row.boundPluginOnly && row.mekaHub) {
                    return renderMekaHubOption(row, true);
                  }
                  if (row.pluginEngine) {
                    const managedPlugin = resolveManagedHubPluginFavorite(row.pluginEngine);
                    return (
                      <PluginEngineFavoriteRow
                        key={anchorKey(row.anchor)}
                        resolved={row.pluginEngine}
                        {...(managedPlugin.favoriteSourceLabel
                          ? { sourceLabelOverride: managedPlugin.favoriteSourceLabel }
                          : {})}
                        {...(managedPlugin.tooltipLabel
                          ? { sourceTooltipOverride: managedPlugin.tooltipLabel }
                          : {})}
                        anchor={row.anchor}
                        active={false}
                        measurementOnly
                        configurationEnabled={configurationEnabled === true}
                        interactionDisabled
                        onSelect={noop}
                        onRemove={noop}
                        onReveal={noop}
                        onRevealForKeyboard={noop}
                      />
                    );
                  }
                  if (row.boundPluginOnly) return renderBoundOption(row, true);
                  if (row.agentDeviceId) return renderDeviceFavoriteRow(row, true);
                  const config = configOf(row.entry, row.favorite ?? row.recent, RAIL_ALL);
                  const priceDisplay = priceDisplayOf(row.entry, config);
                  return (
                    <UnifiedModelRow
                      key={anchorKey(row.anchor)}
                      measurementOnly
                      entry={row.entry}
                      anchor={row.anchor}
                      config={config}
                      sourceLabel={sourceRouteLabel?.(row.entry.providerId, row.entry.modelId) ?? aggregateSourceLabel(row.entry.providerId)}
                      selected={false}
                      active={false}
                      isFavoriteRow={!!row.favorite}
                      justFavorited={false}
                      {...(priceDisplay ? { priceDisplay } : {})}

                      configurationEnabled={configurationEnabled}
                      customizable={!!configurationEnabled && !row.recent}
                      interactionDisabled
                      {...lockedRowProps(row, false)}
                      groupQuota={quotaFor(row.entry, config)}
                      effortLabelOf={effortLabelOf}
                      providers={providers}
                      onReveal={noop}
                      onRevealForKeyboard={noop}
                      onSelect={noop}
                      onStar={selectionPolicy === 'personalized' ? noop : undefined}
                    />
                  );
                })(widthCandidates.row)}
              </>
            )}
          </div>
        )}
      </div>

      {flyTarget && !flyTargetLocked && flyAnchorEl && (configurationEnabled || flyTarget.boundPluginOnly) && (
        <UnifiedFlyoutHost
          anchorEl={flyAnchorEl}
          panelElement={panelElement}
          flyoutRef={flyoutRef}
          repositionKey={sections}
          {...(overlayClassName !== undefined ? { className: overlayClassName } : {})}
          onDismiss={closeFlyout}
        >
          {(() => {
            const target = flyTarget;
            if (target.boundPluginOnly) {
              const provider = providers.find(item => item.id === target.entry.providerId);
              const options = boundPluginOptions(target, provider);
              return (
                <ModelConfigFlyout
                  entry={target.entry}
                  deviceId={deviceId}
                  config={null}
                  state="recommended"
                  sourceLabel={providerLabel(target.entry.providerId)}
                  price={priceOf(target.entry.providerId, target.entry.modelId, null)}
                  effortLabelOf={effortLabelOf}
                  disabled={interactionDisabled || actionPending}
                  harnessOnly
                  pluginHarnesses={options}
                  boundPluginUnavailable={provider && !options.length
                    ? boundPluginUnavailable(provider, target.entry.modelId) : undefined}
                  onEngineChange={noop}
                  onEffortChange={noop}
                  onFastChange={noop}
                  onResetToRecommended={noop}
                  onAddFavorite={noop}
                  onRemoveFavorite={noop}
                />
              );
            }
            if (!target.boundPluginOnly && target.mekaHub) {
              const meta = target.mekaHub;
              if (meta.kind === 'acp') {
                const currentEffort = mekaAcpEffortOf(target);
                const customized =
                  !target.favorite &&
                  currentEffort !== null &&
                  meta.pluginRow.defaultEffort != null &&
                  currentEffort !== meta.pluginRow.defaultEffort;
                const canFav = canFavoriteMekaRow(target);
                return (
                  <PluginEngineModelConfig
                    engine={meta.engine}
                    row={meta.pluginRow}
                    label={pluginEngineModelLabel(meta.pluginRow)}
                    effort={currentEffort}
                    effortLabel={pluginEngineEffortLabel}
                    sourceLabelOverride={meta.sourceLabel}
                    sourceTooltipOverride={meta.fullSourceLabel}
                    state={target.favorite ? 'favorite' : customized ? 'customized' : 'recommended'}
                    canFavorite={!target.favorite && canFav}
                    justFavorited={justFavorited === anchorKey(target.anchor)}
                    disabled={interactionDisabled || actionPending || !meta.selectable}
                    onChange={(nextEffort) => applyMekaAcpEffort(target, nextEffort)}
                    {...(!target.favorite && canFav
                      ? { onAddFavorite: () => addMekaFavorite(target) }
                      : {})}
                    {...(target.favorite
                      ? { onRemoveFavorite: () => removeMekaFavorite(target) }
                      : {})}
                    {...(customized && meta.pluginRow.defaultEffort
                      ? {
                          onResetToRecommended: () =>
                            applyMekaAcpEffort(target, meta.pluginRow.defaultEffort!),
                        }
                      : {})}
                  />
                );
              }
              const config = mekaBuiltinConfigOf(target);
              const state: ModelConfigFlyoutState = target.favorite
                ? 'favorite'
                : config.customized
                  ? 'customized'
                  : 'recommended';
              const rowMemory = mekaMemoryFor(meta.sourceDeviceId);
              const live = isMekaBuiltinLive(meta, config);
              const liveThinking =
                mekaHub?.activeSelection.thinkingEnabled !== undefined
                  ? mekaHub.activeSelection.thinkingEnabled
                  : thinkingEnabled;
              const engineLocked =
                !harnessOnly && scope === 'session' && !mekaHub?.canSwitchBuiltinAgent;
              return (
                <ModelConfigFlyout
                  overlayContentClassName={overlayClassName}
                  entry={target.entry}
                  deviceId={meta.sourceDeviceId ?? undefined}
                  config={config}
                  state={state}
                  sourceLabel={meta.sourceLabel}
                  sourceTooltip={meta.fullSourceLabel}
                  price={
                    meta.sourceDeviceId === null
                      ? priceOf(
                          target.entry.providerId,
                          config.wireModelId ?? target.entry.modelId,
                          config.agent,
                        )
                      : null
                  }
                  effortLabelOf={effortLabelOf}
                  justFavorited={justFavorited === anchorKey(target.anchor)}
                  canFavorite={canFavoriteMekaRow(target)}
                  disabled={interactionDisabled || actionPending || !meta.selectable}
                  harnessOnly={harnessOnly}
                  engineLocked={engineLocked}
                  onEngineChange={(nextEngine) => {
                    if (engineLocked) return;
                    applyMekaBuiltinEngine(target, config, nextEngine);
                  }}
                  onEffortChange={(nextEffort) =>
                    applyMekaBuiltinEffort(target, config, nextEffort)
                  }
                  onFastChange={(enabled) =>
                    applyMekaBuiltinFast(target, config, enabled)
                  }
                  thinking={
                    target.favorite || target.recent
                      ? undefined
                      : {
                          enabled: live
                            ? liveThinking
                            : (rowMemory?.getThinking?.(
                                config.agent,
                                target.entry.providerId,
                                config.wireModelId ?? target.entry.modelId,
                              ) ?? true),
                          disabled: live
                            ? !onThinkingChangeLive
                            : !rowMemory?.setThinking,
                          onChange: (enabled) => {
                            void runExternal(async () => {
                              if (live) return onThinkingChangeLive?.(enabled);
                              rowMemory?.setThinking?.(
                                config.agent,
                                target.entry.providerId,
                                config.wireModelId ?? target.entry.modelId,
                                enabled,
                              );
                              refreshThinkingMemory((value) => value + 1);
                            });
                          },
                        }
                  }
                  onResetToRecommended={() => resetMekaBuiltinToRecommended(target, config)}
                  onAddFavorite={() => addMekaFavorite(target)}
                  onRemoveFavorite={() => removeMekaFavorite(target)}
                />
              );
            }
            if (target.pluginEngine) {
              const pluginTarget = target.pluginEngine;
              const managedPlugin = resolveManagedHubPluginFavorite(pluginTarget);
              return (
                <PluginEngineModelConfig
                  engine={pluginTarget.engine}
                  row={pluginTarget.row}
                  label={pluginEngineModelLabel(pluginTarget.row)}
                  effort={pluginTarget.effort}
                  effortLabel={pluginEngineEffortLabel}
                  {...(managedPlugin.flyoutSourceLabel
                    ? { sourceLabelOverride: managedPlugin.flyoutSourceLabel }
                    : {})}
                  {...(managedPlugin.tooltipLabel
                    ? { sourceTooltipOverride: managedPlugin.tooltipLabel }
                    : {})}
                  state="favorite"
                  disabled={interactionDisabled || actionPending}
                  onChange={(effort) =>
                    pluginEngineFavoritesController?.updateFavoriteEffort(pluginTarget, effort)
                  }
                  onRemoveFavorite={() =>
                    pluginEngineFavoritesController?.removeFavorite(pluginTarget.favorite.uid)
                  }
                />
              );
            }
            const config = withOptimisticConfig(
              target.anchor,
               configOf(target.entry, target.favorite ?? target.recent, effectiveRail),
              optimisticConfig,
            );
            const state: ModelConfigFlyoutState = target.favorite
              ? 'favorite'
              : config.customized
                ? 'customized'
                : 'recommended';
            return (
              <ModelConfigFlyout
                overlayContentClassName={overlayClassName}
                entry={target.entry}
                deviceId={deviceId}
                config={config}
                state={state}
                sourceLabel={providerLabel(target.entry.providerId)}
                price={priceOf(
                  target.entry.providerId,
                  config.wireModelId ?? target.entry.modelId,
                  config.agent,
                )}
                effortLabelOf={effortLabelOf}
                justFavorited={justFavorited === anchorKey(target.anchor)}
                canFavorite={selectionPolicy === 'personalized'}
                disabled={
                  interactionDisabled ||
                  actionPending ||
                  !!isRouteDisabled?.(
                    target.entry.providerId,
                    config.wireModelId ?? target.entry.modelId,
                    config.agent,
                  )
                }
                harnessOnly={harnessOnly}
                engineLocked={!harnessOnly && effectiveRail.kind === 'engine'}
                boundPluginUnavailable={!deviceId && pluginEngines ? (() => {
                  const provider = providers.find(item => item.id === target.entry.providerId);
                  if (!provider?.byokPluginEngine || !provider.byokPluginModels?.some(model => model.id === target.entry.modelId)) return undefined;
                  return matchingHostRoutedPluginHarnesses(pluginEngines.engines, target.entry, deviceId, provider)
                    .some(engine => engine.boundByokModels !== undefined) && provider.byokPluginInstallState !== 'confirmation-required'
                    ? undefined : boundPluginUnavailable(provider, target.entry.modelId);
                })() : undefined}
                pluginHarnesses={hostRoutedPluginOptions(target.entry, config)}
                onEngineChange={(engine) => {
                  if (harnessOnly) {
                    const next = resolveUnifiedRowConfig({ entry: target.entry, forceEngine: engine });
                    if (next.engine !== engine || rowIsDisabled(target, next)) return;
                    void selectRow(target.anchor, next, undefined, target.entry);
                    return;
                  }
                  if (effectiveRail.kind === 'engine') return;
                  applyEngine(target.anchor, target.entry, config, engine);
                }}
                onEffortChange={(effort) =>
                  applyEffort(target.anchor, target.entry, config, effort)
                }
                onFastChange={(enabled) => applyFast(target.anchor, target.entry, config, enabled)}
                thinking={target.favorite || target.recent ? undefined : {
                  enabled: isLiveRow(target.entry, config) ? thinkingEnabled
                    : modelMemory?.getThinking?.(config.agent, target.entry.providerId,
                        config.wireModelId ?? target.entry.modelId) ?? true,
                  disabled: isLiveRow(target.entry, config) ? !onThinkingChangeLive : !modelMemory?.setThinking,
                  onChange: enabled => {
                    void runExternal(async () => {
                      if (isLiveRow(target.entry, config)) return onThinkingChangeLive?.(enabled);
                      modelMemory?.setThinking?.(config.agent, target.entry.providerId,
                        config.wireModelId ?? target.entry.modelId, enabled);
                      refreshThinkingMemory(value => value + 1);
                    });
                  },
                }}
                onResetToRecommended={() => {
                  void Promise.resolve(resetToRecommended(target.anchor, target.entry, config))
                    .finally(() => refreshThinkingMemory(value => value + 1));
                }}
                onAddFavorite={() => addFavorite(target.anchor, config)}
                onRemoveFavorite={() => removeFavorite(target.anchor, target.entry)}
              />
            );
          })()}
        </UnifiedFlyoutHost>
      )}
    </div>
  );
  const quickFooter = quickConfig ? <UnifiedQuickConfigFooter leading={quickConfig.leading} /> : null;
  const quickMenuPopover = quickMenu.active && quickMenuTarget && !quickMenuTargetLocked && !quickMenuTarget.boundPluginOnly && (!quickMenuTarget.agentDeviceId || !!quickMenuTarget.mekaHub)
    ? (() => {
        const activeQuickMenu = quickMenu.active;
        const target = quickMenuTarget;
        const close = () => quickMenu.closeIf(activeQuickMenu.key);
        if (!target.boundPluginOnly && target.mekaHub) {
          const meta = target.mekaHub;
          if (meta.kind === 'acp') {
            const currentEffort = mekaAcpEffortOf(target);
            return (
              <EffortQuickMenuPopover
                anchor={activeQuickMenu.element}
                label={`${pluginEngineModelLabel(meta.pluginRow)} ${t('newChat.modelSelector.options')}`}
                className={overlayClassName}
                scrubbing={activeQuickMenu.scrubbing}
                scrubbingRef={quickMenu.scrubbingRef}
                onClose={close}
              >
                <EffortQuickMenu
                  efforts={meta.pluginRow.efforts}
                  effort={currentEffort}
                  recommended={meta.pluginRow.defaultEffort ?? null}
                  labelOf={(level) => (isPluginEngineEffort(level) ? pluginEngineEffortLabel(level) : level)}
                  onEffortChange={(level) =>
                    isPluginEngineEffort(level) ? applyMekaAcpEffort(target, level) : false
                  }
                  speed={null}
                  disabled={interactionDisabled || actionPending || !meta.selectable}
                  externalDragChannel={quickMenu.dragChannel}
                />
              </EffortQuickMenuPopover>
            );
          }
          const config = mekaBuiltinConfigOf(target);
          const thinkingToggle = config.agent === 'pi' && config.capability?.thinkingToggle === true;
          return (
            <EffortQuickMenuPopover
              anchor={activeQuickMenu.element}
              label={`${localizedModelName(target.entry.displayName, t)} ${t('newChat.modelSelector.options')}`}
              className={overlayClassName}
              scrubbing={activeQuickMenu.scrubbing}
              scrubbingRef={quickMenu.scrubbingRef}
              onClose={close}
            >
              <EffortQuickMenu
                efforts={thinkingToggle ? [] : config.efforts}
                effort={config.effort}
                recommended={config.capability?.defaultEffort ?? null}
                labelOf={(level) => effortLabelOf(config.agent, level)}
                onEffortChange={(level) => applyMekaBuiltinEffort(target, config, level)}
                speed={config.fastCapable
                  ? {
                      value: config.fast,
                      ultrafast: config.capability?.supportsUltrafastMode === true,
                      onChange: (enabled) => applyMekaBuiltinFast(target, config, enabled),
                    }
                  : null}
                disabled={interactionDisabled || actionPending || !meta.selectable}
                externalDragChannel={quickMenu.dragChannel}
              />
            </EffortQuickMenuPopover>
          );
        }
        if (target.pluginEngine) {
          const pluginTarget = target.pluginEngine;
          return (
            <EffortQuickMenuPopover
              anchor={activeQuickMenu.element}
              label={`${pluginEngineModelLabel(pluginTarget.row)} ${t('newChat.modelSelector.options')}`}
              className={overlayClassName}
              scrubbing={activeQuickMenu.scrubbing}
              scrubbingRef={quickMenu.scrubbingRef}
              onClose={close}
            >
              <EffortQuickMenu
                efforts={pluginTarget.row.efforts}
                effort={pluginTarget.effort}
                recommended={pluginTarget.row.defaultEffort ?? null}
                labelOf={(effort) => (isPluginEngineEffort(effort) ? pluginEngineEffortLabel(effort) : effort)}
                onEffortChange={(effort) => isPluginEngineEffort(effort)
                  ? (pluginEngineFavoritesController?.updateFavoriteEffort(pluginTarget, effort) ?? false)
                  : false}
                speed={null}
                disabled={interactionDisabled || actionPending}
                externalDragChannel={quickMenu.dragChannel}
              />
            </EffortQuickMenuPopover>
          );
        }
        const config = withOptimisticConfig(
          target.anchor,
          configOf(target.entry, target.favorite ?? target.recent, effectiveRail),
          optimisticConfig,
        );
        const thinkingToggle = config.agent === 'pi' && config.capability?.thinkingToggle === true;
        return (
          <EffortQuickMenuPopover
            anchor={activeQuickMenu.element}
            label={`${localizedModelName(target.entry.displayName, t)} ${t('newChat.modelSelector.options')}`}
            className={overlayClassName}
            scrubbing={activeQuickMenu.scrubbing}
            scrubbingRef={quickMenu.scrubbingRef}
            onClose={close}
          >
            <EffortQuickMenu
              efforts={thinkingToggle ? [] : config.efforts}
              effort={config.effort}
              recommended={config.capability?.defaultEffort ?? null}
              labelOf={(effort) => effortLabelOf(config.agent, effort)}
              onEffortChange={(effort) => applyEffort(target.anchor, target.entry, config, effort)}
              speed={config.fastCapable
                ? {
                    value: config.fast,
                    ultrafast: config.capability?.supportsUltrafastMode === true,
                    onChange: (enabled) => applyFast(target.anchor, target.entry, config, enabled),
                  }
                : null}
              disabled={
                interactionDisabled ||
                !!isRouteDisabled?.(target.entry.providerId, config.wireModelId ?? target.entry.modelId, config.agent)
              }
              externalDragChannel={quickMenu.dragChannel}
            />
          </EffortQuickMenuPopover>
        );
      })()
    : null;
  return (
    <ModelSourceUsageProvider
      providers={providers}
      scope={providerUsage}
      favoriteBalanceSources={favoriteBalanceSources}
      {...(providerGroupUsage
        ? {
            groupUsageOf: (providerId: string) =>
              providerGroupUsage(remoteSources?.active?.deviceId ?? null, providerId),
          }
        : {})}
    >
      <PluginAccountPreviewProvider targets={pluginAccountTargets}>
        {panelContent}
        {quickFooter}
        {quickMenuPopover}
      </PluginAccountPreviewProvider>
    </ModelSourceUsageProvider>
  );
}
