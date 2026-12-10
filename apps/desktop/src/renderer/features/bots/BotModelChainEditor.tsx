import { useRef, type ReactNode } from 'react';

import { DefaultOverrideControls } from '@/components/settings/DefaultOverrideControls';
import { SettingsRow } from '@/components/ui/settings-rows';
import type { AgentKind } from '@/hooks/useAgentCapabilities';
import { useDeviceProviders } from '@/hooks/useDeviceProviders';
import { normalizePluginEngineDeviceId, usePickerPluginEngines } from '@/hooks/usePickerPluginEngines';
import { PLUGIN_ENGINE_DEFAULT_MODEL, type PluginEngineSelection } from '@/lib/pluginEngineSelection';
import { providerAccountLabel, providerDisplayName } from '@/lib/providerDisplayName';
import { toast } from '@/lib/toast';
import { ModelRouteSelector } from '@/components/new-chat/ModelRouteSelector';
import { MODEL_FIELD_MIN_WIDTH_CLASS } from '@/components/new-chat/modelFieldWidth';
import { cn } from '@/lib/utils';
import type { MakerVendor } from '@/lib/ccAgent.types';
import { previewModelGroup, useModelGroups } from '@/features/model-groups/modelGroupsClient';
import {
  BOT_MODEL_CHAIN_MAX,
  type BotHarness,
  type BotModelRoute,
} from '../../../shared/botModelChain';
import { MODEL_GROUPS_DEFAULTS, type ModelGroupSelection, type ModelGroupsConfig } from '../../../shared/modelGroups';
import { isPluginEngineEffort } from '../../../shared/pluginEngines';
import { useBotTranslation } from './botPronounContext';
import { ResetGroupButton } from '@/components/ui/reset-buttons';

function vendorFor(harness: BotHarness): 'cc' | 'codex' | 'pi' {
  return harness === 'claude' ? 'cc' : harness === 'acp' ? 'pi' : harness;
}

function harnessFor(vendor: 'cc' | 'codex' | 'pi' | 'acp'): BotHarness {
  return vendor === 'cc' ? 'claude' : vendor;
}

function agentKindFor(vendor: 'cc' | 'codex' | 'pi'): AgentKind {
  return vendor === 'cc' ? 'claude-code' : vendor;
}

export function BotModelChainEditor({
  'data-setting-id': settingId,
  value,
  onChange: onValueChange,
  disabled = false,
  hiddenVendors = [],
  remote = false,
  allowPluginEngines = true,
  deviceId,
  label,
  onRestoreDefault,
  onNavigateToProviders,
  layout = 'inline',
  settingsRows,
  hostModelGroups,
}: {
  'data-setting-id'?: string;
  value: BotModelRoute[];
  onChange: (next: BotModelRoute[]) => void;
  disabled?: boolean;
  hiddenVendors?: MakerVendor[];
  remote?: boolean;
  allowPluginEngines?: boolean;
  deviceId?: string;
  label?: string;
  onRestoreDefault?: () => void;
  onNavigateToProviders?: () => void;
  layout?: 'inline' | 'settings';
  settingsRows?: { primaryLabel: string; primaryHint?: string; primaryLead?: ReactNode; hideCustomizedBadge?: boolean };
  hostModelGroups?: ModelGroupsConfig;
}) {
  const { t } = useBotTranslation();
  const catalog = useDeviceProviders(deviceId);
  const routes = value.slice(0, BOT_MODEL_CHAIN_MAX);
  const onChange = (next: BotModelRoute[]) => {
    if (!disabled) onValueChange(next);
  };
  const visibleVendors = (['pi', 'codex', 'cc'] as const)
    .filter((vendor) => !hiddenVendors.includes(vendor));
  const unifiedAgents = visibleVendors.map(agentKindFor);
  const pluginEnginesAllowed = !remote && allowPluginEngines;
  const pickerPluginEngines = usePickerPluginEngines({
    enabled: pluginEnginesAllowed,
    hostDeviceId: deviceId,
    rememberedDeviceIds: routes.filter((route) => route.harness === 'acp').map((route) => route.agentDeviceId),
  });

  const localGroups = !deviceId;
  const { config: localGroupsConfig } = useModelGroups(localGroups);
  const groupsAllowed = localGroups || (!!deviceId && !!hostModelGroups);
  const groupsConfig = localGroups ? localGroupsConfig : hostModelGroups ?? MODEL_GROUPS_DEFAULTS;

  const merge = (route: BotModelRoute, patch: Partial<BotModelRoute>): BotModelRoute => {
    const next = { ...route, ...patch };
    if ('modelGroup' in patch && !patch.modelGroup) delete next.modelGroup;
    return next;
  };
  const replace = (index: number, patch: Partial<BotModelRoute>) => {
    if (disabled) return;
    const editable = routes.length
      ? routes
      : [{ harness: 'pi' as const, model: '', providerId: null, effort: '', fastMode: false }];
    onChange(editable.map((route, at) => (at === index ? merge(route, patch) : route)));
  };
  const latest = useRef({ entryAt: (_index: number): BotModelRoute | undefined => undefined, replace });
  latest.current = {
    entryAt: (index) => routes[index],
    replace,
  };
  const pickSeq = useRef(0);
  const lastUnified = useRef<{ index: number; patch: Partial<BotModelRoute> } | null>(null);
  const pickGroup = async (index: number, selection: ModelGroupSelection) => {
    const seq = ++pickSeq.current;
    const group = groupsConfig.routes.find((route) => route.id === selection.id);
    const name = group?.name ?? '';
    const before = latest.current.entryAt(index);
    const chosenFrom = before?.model ?? '';
    const previousGroup = before?.modelGroup;
    const canUseGroupKind = (kind: 'cc' | 'codex' | 'pi' | 'acp'): boolean =>
      kind === 'acp' ? pluginEnginesAllowed : visibleVendors.includes(kind);
    if (!localGroups) {
      const source = chosenFrom ? undefined
        : group?.candidates.find((candidate) => !candidate.off && canUseGroupKind(candidate.agentKind));
      if (!chosenFrom && !source) {
        toast.warning(t('modelGroups.picker.chooseUnavailable', { name }));
        return;
      }
      replace(index, source ? {
        harness: harnessFor(source.agentKind),
        model: source.model,
        providerId: source.providerId,
        effort: group?.effort ?? '',
        fastMode: false,
        agentDeviceId: source.agentDeviceId ?? null,
        modelGroup: selection.id,
      } : { modelGroup: selection.id });
      return;
    }
    replace(index, { modelGroup: selection.id });
    const result = await previewModelGroup(selection);
    const entry = latest.current.entryAt(index);
    const stillChosen = entry ? entry.modelGroup === selection.id && entry.model === chosenFrom : !chosenFrom;
    if (seq !== pickSeq.current || !stillChosen) return;
    if (result?.outcome !== 'routed' || !canUseGroupKind(result.route.agentKind)) {
      toast.warning(t('modelGroups.picker.chooseUnavailable', { name }));
      latest.current.replace(index, { modelGroup: previousGroup });
      return;
    }
    const { route } = result;
    latest.current.replace(index, {
      harness: harnessFor(route.agentKind),
      model: route.model,
      providerId: route.providerId,
      effort: route.effort ?? '',
      fastMode: false,
      agentDeviceId: route.agentDeviceId ?? null,
      modelGroup: selection.id,
    });
  };
  const picker = (route: BotModelRoute, index: number, wrapperClassName = cn('flex-[1_1_200px]', MODEL_FIELD_MIN_WIDTH_CLASS)) => {
    const routeIsPluginEngine = route.harness === 'acp' && !!route.providerId;
    const pluginDeviceId = normalizePluginEngineDeviceId(route.agentDeviceId, pickerPluginEngines.localDeviceId);
    const showPluginEngines = pluginEnginesAllowed
      && (pickerPluginEngines.engines.length > 0 || pickerPluginEngines.hasSources || routeIsPluginEngine);
    const selectPluginModel = (selection: PluginEngineSelection, modelGroup?: string) => {
      replace(index, {
        harness: 'acp',
        ...(route.agentDeviceId || selection.deviceId ? { agentDeviceId: selection.deviceId ?? null } : {}),
        providerId: selection.providerId,
        model: selection.modelId || PLUGIN_ENGINE_DEFAULT_MODEL,
        effort: selection.effort ?? '',
        fastMode: false,
        modelGroup,
      });
    };
    return (
      <div className={wrapperClassName}>
        <ModelRouteSelector
          purpose="task-config"
          disabled={disabled}
          deviceId={deviceId}
          agentDeviceId={routeIsPluginEngine ? undefined : route.agentDeviceId}
          sshRemote={remote && !deviceId}
          vendorKey={vendorFor(route.harness)}
          modelId={route.model}
          effort={route.effort}
          currentProviderId={routeIsPluginEngine ? null : route.providerId}
          checkSavedSource={!!route.model && !remote && !deviceId && !route.agentDeviceId && !routeIsPluginEngine && !route.modelGroup}
          agentIdentity={{ vendorKey: vendorFor(route.harness), state: 'current' }}
          triggerVariant="field"
          popoverSide="bottom"
          ariaContext={t('bots.modelChain.routeLabel', { index: index + 1 })}
          excludeSubscriptionDirect={remote && !deviceId}
          excludeChatBridgedCodex={remote && !deviceId}
          fastMode={routeIsPluginEngine ? false : route.fastMode}
          onModelChange={(model) => replace(index, { model, modelGroup: undefined })}
          onEffortChange={(effort) => replace(index, { effort })}
          onFastModeChange={(fastMode) => replace(index, { fastMode: routeIsPluginEngine ? false : fastMode })}
          onNavigateToProviders={remote || deviceId ? undefined : onNavigateToProviders}
          configurationEnabled
          unifiedPanel
          unifiedAgents={unifiedAgents}
          pluginEngines={showPluginEngines ? {
            engines: pickerPluginEngines.engines,
            active: routeIsPluginEngine && route.model
              ? {
                  providerId: route.providerId!,
                  ...(pluginDeviceId ? { deviceId: pluginDeviceId } : {}),
                  modelId: route.model,
                  ...(isPluginEngineEffort(route.effort) ? { effort: route.effort } : {}),
                }
              : null,
            catalogueLoading: routeIsPluginEngine && pickerPluginEngines.isDeviceSettled?.(pluginDeviceId) === false,
            readCatalogue: pickerPluginEngines.readCatalogue,
            onSelect: (selection) => selectPluginModel(selection),
            onSelectMerged: selectPluginModel,
          } : undefined}
          onUnifiedSelect={(selection) => {
            if (!visibleVendors.includes(selection.engine)) return false;
            const patch: Partial<BotModelRoute> = {
              harness: harnessFor(selection.engine),
              ...(route.agentDeviceId || selection.agentDevice ? { agentDeviceId: selection.agentDevice?.deviceId ?? null } : {}),
              providerId: selection.providerId,
              model: selection.modelId,
              effort: selection.effort ?? '',
              fastMode: selection.fast,
              modelGroup: undefined,
            };
            lastUnified.current = { index, patch };
            replace(index, patch);
            return true;
          }}
          {...(groupsAllowed ? {
            modelGroups: {
              config: groupsConfig,
              memberPinned: !!route.providerId && !route.modelGroup,
              active: route.modelGroup && groupsConfig.routes.some((item) => item.id === route.modelGroup)
                ? { type: 'route' as const, id: route.modelGroup }
                : null,
              onSelect: (selection: ModelGroupSelection) => { void pickGroup(index, selection); },
              ...(!remote ? {
                onAttach: (selection: ModelGroupSelection) => {
                  const last = lastUnified.current;
                  lastUnified.current = null;
                  if (last?.index !== index) return;
                  replace(index, { ...last.patch, modelGroup: selection.id });
                },
              } : {}),
              ...(localGroups ? { onManage: () => { window.location.hash = '#/settings?tab=model-groups'; } } : {}),
            },
          } : {})}
          unknownModelLabel={(model) => t('bots.modelUnavailable', { model })}
          unknownModelDescription={t('settings.auxiliaryModels.unavailable')}
        />
        {deviceId && !routeIsPluginEngine && !route.agentDeviceId && route.providerId
          ? (() => {
              const provider = catalog.providers.find((item) => item.id === route.providerId);
              return provider ? (
                <p className="mt-1 break-words px-2 text-12 text-[var(--text-secondary)]">
                  {providerAccountLabel(
                    providerDisplayName(provider, t),
                    provider.openAiAccount?.identity?.trim() ||
                      provider.subscriptionAccount?.identity?.trim(),
                    t,
                    provider.customName,
                  )}
                </p>
              ) : null;
            })()
          : null}
      </div>
    );
  };
  const primaryRoute =
    routes[0] ?? { harness: 'pi' as const, model: '', providerId: null, effort: '', fastMode: false };

  if (layout === 'settings' && settingsRows) {
    return (
      <div className="min-w-0" data-testid="bot-model-chain-editor" data-setting-id={settingId}>
        <SettingsRow
          className="cindy-segmented-row"
          title={settingsRows.primaryLead ? (
            <span className="flex min-w-0 items-center gap-2.5">
              <span className="flex shrink-0">{settingsRows.primaryLead}</span>
              <span className="min-w-0 [overflow-wrap:anywhere]">{settingsRows.primaryLabel}</span>
            </span>
          ) : settingsRows.primaryLabel}
          hint={settingsRows.primaryHint}
          trailing={
            <div className={cn('flex flex-[1_1_16rem] flex-wrap items-center gap-2', MODEL_FIELD_MIN_WIDTH_CLASS)}>
              {onRestoreDefault ? (
                <DefaultOverrideControls
                  isCustomized
                  showCustomizedBadge={!settingsRows.primaryLead && !settingsRows.hideCustomizedBadge}
                  disabled={disabled}
                  onReset={() => {
                    if (!disabled) onRestoreDefault();
                  }}
                />
              ) : null}
              {picker(primaryRoute, 0)}
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div className="min-w-0" data-testid="bot-model-chain-editor" data-setting-id={settingId}>
      <div className="flex min-w-0 flex-wrap items-start gap-3">
        {label ? (
          <span className="shrink-0 pt-1 text-12 leading-5 text-[var(--text-secondary)]">{label}</span>
        ) : null}
        {picker(primaryRoute, 0)}
        {onRestoreDefault ? (
          <ResetGroupButton
            disabled={disabled}
            onClick={() => {
              if (!disabled) onRestoreDefault();
            }}
            label={t('bots.model.restoreDefault')}
          />
        ) : null}
      </div>
    </div>
  );
}
