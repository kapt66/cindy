import { ErrorNotice } from '@/components/ui/error-notice';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, FolderOpen, X } from 'lucide-react';

import type { PluginTaskPreferences } from '@cindy/device-link';
import { getModel, remoteProviderDisableKey } from '@cindy/model-providers';
import { Button } from '@/components/ui/button';
import {
  useDeviceLinkConnectionStatus,
  useDeviceLinkDeviceList,
} from '@/features/device-link/useDeviceLinkDeviceList';
import { useModelPickerAgents } from '@/hooks/useAvailableAgents';
import { useApiKey } from '@/hooks/useApiKey';
import { useSelectableDevices } from '@/hooks/useControllableDevices';
import { useModelRouteDevices } from '@/hooks/useModelRouteDevices';
import { usePluginModelPickerEngines } from '@/hooks/usePluginModelPickerEngines';
import { useProviders } from '@/hooks/useProviders';
import { useCurrentAuthDeviceId } from '@/lib/authDeviceIdStore';
import { normalizePluginEngineDeviceId, PLUGIN_ENGINE_DEFAULT_MODEL, resolveActivePluginEngine } from '@/lib/pluginEngineSelection';
import { extractIpcError } from '@/utils/ipcError';
import { cn } from '@/lib/utils';
import { isMekaManagedPickerProvider, ModelSelector } from '@/components/new-chat/ModelSelector';
import { MODEL_FIELD_MIN_WIDTH_CLASS } from '@/components/new-chat/modelFieldWidth';
import { previewModelGroup, useModelGroups } from '@/features/model-groups/modelGroupsClient';
import { resolveDeviceModelGroup, useDeviceModelGroups } from '@/features/model-groups/remoteModelGroups';
import { PermissionSelector } from '@/components/new-chat/PermissionSelector';
import { expandMergedSources, findModelGroupRoute, MODEL_GROUPS_DEFAULTS, type ModelGroupCandidate, type ModelGroupSelection } from '../../shared/modelGroups';
import { getEffortForModel, getFastModeForModel } from '@/state/newMakerDraft';
import type { Effort } from '@/lib/userPreferences.types';
import { modelCatalogKey } from '../../shared/controlledModelCatalog';
import type { GhostErrandPermissionMode } from '../../shared/ghost.js';
import { isPluginTaskPermissionMode, PLUGIN_TASK_PERMISSION_MODES } from '../../shared/pluginTasks.js';
import { isMekaAutoReviewModelPrefsId, MEKA_AUTO_REVIEW_MODEL_PREFS_ID } from '../../shared/meka-automation-readiness.js';
import { redactSubmitErrorText } from '../../shared/meka-submit-error';
import { normalizeMekaHubCustomName } from '../../shared/mekaProviderHub';
import {
  evaluatePsbAutoReviewCandidate,
  evaluatePsbAutoReviewProviderShareAvailability,
  PSB_AUTO_REVIEW_UNAVAILABLE_KEYS,
  type PsbAutoReviewRouteDecision,
} from '../../shared/mekaAutoReviewRoutePolicy';
import { pluginEngineHostProviderIdFromProviderId, pluginEngineKeyFromProviderId } from '../../shared/pluginEngines';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare';
import { providerShareAgentDeviceId } from '@/features/provider-share/providerShareFormat';
import { useProviderShareReceived } from '@/features/provider-share/providerShareStore';
import { useMekaProviderHubCatalog } from '@/hooks/useMekaProviderHubCatalog';
import { useRemoteCodexExecServerSupport } from '@/hooks/useRemoteCodexExecServerSupport';
import {
  buildMekaHubDeviceLinkContext,
  evaluateMekaHubSharedSourceState,
  findMekaHubSource,
} from '@/lib/mekaProviderHubModel';
import { toast } from '@/lib/toast';
import { useMekaModelAllowlist } from '@/lib/useMekaModelAllowlist';

const TASK_EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);

interface TaskConfig {
  agentKind?: 'cc' | 'codex' | 'pi' | 'acp';
  model?: string;
  effort?: string;
  fastMode?: boolean | 'ultrafast';
  providerId?: string;
  agentDeviceId?: string | null;
  modelGroup?: string;
  permissionMode?: GhostErrandPermissionMode;
  workingDir?: string;
}

export function PluginTaskPrefs({
  ghostId,
  appearance = 'settings',
  legacyDefault = false,
  showTaskRows: requestedTaskRows = true,
  embeddedModel,
  remote,
  disabled = false,
}: {
  ghostId: string;
  appearance?: 'settings' | 'plugin';
  legacyDefault?: boolean;
  showTaskRows?: boolean;
  embeddedModel?: { title: string; settingId?: string; toastErrorsOnly?: boolean };
  remote?: {
    deviceId: string;
    value: PluginTaskPreferences;
    auxiliaryModelLabel: string | null;
    onChange(config: TaskConfig): Promise<PluginTaskPreferences>;
  };
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const mekaModel = !remote && isMekaAutoReviewModelPrefsId(ghostId);
  const prefsId = mekaModel ? MEKA_AUTO_REVIEW_MODEL_PREFS_ID : ghostId;
  const showTaskRows = requestedTaskRows && !mekaModel;
  const taskModel = showTaskRows || mekaModel;
  const allowPluginModels = taskModel;
  const [initial] = useState(() =>
    remote
      ? { config: {}, auxiliaryModelLabel: null, ready: true }
      : window.electronAPI.ghosts.errandPrefsSync(prefsId),
  );
  const [localConfig, setConfig] = useState<TaskConfig>(() => (initial.config ?? {}) as TaskConfig);
  const [snapshotReady, setSnapshotReady] = useState(initial.ready !== false);
  const [localAuxiliaryModelLabel, setLocalAuxiliaryModelLabel] = useState<string | null>(
    initial.auxiliaryModelLabel ?? null,
  );
  const config = remote ? (remote.value.config as TaskConfig) : localConfig;
  const auxiliaryModelLabel = remote
    ? remote.auxiliaryModelLabel
    : localAuxiliaryModelLabel;
  const saveLock = useRef(false);
  const pickerRequestSequence = useRef(0);
  const [pickerOpenRequest, setPickerOpenRequest] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { providers, disabledProviders } = useProviders();
  const { devices: selectableDevices, loaded: selectableDevicesLoaded } = useSelectableDevices();
  const deviceDirectory = useDeviceLinkDeviceList();
  const deviceLinkStatus = useDeviceLinkConnectionStatus();
  const selfDeviceId = useCurrentAuthDeviceId();
  const mekaHubDeviceLink = useMemo(
    () =>
      buildMekaHubDeviceLinkContext({
        linkStatus: deviceLinkStatus.linkStatus,
        allDevices: deviceDirectory,
        selectableDevices,
        selectableDevicesLoaded,
        selfDeviceId: selfDeviceId ?? deviceLinkStatus.selfDeviceId,
      }),
    [
      deviceLinkStatus.linkStatus,
      deviceLinkStatus.selfDeviceId,
      deviceDirectory,
      selectableDevices,
      selectableDevicesLoaded,
      selfDeviceId,
    ],
  );
  const { received: receivedShares } = useProviderShareReceived();
  const { catalog: mekaHubCatalog } = useMekaProviderHubCatalog();
  const autoReviewCodexExecServerSupported = useRemoteCodexExecServerSupport({
    psbAutoReview: mekaModel,
    enabled: mekaModel,
  });
  const { hasSavedKey, canReadKey, isReconciling } = useApiKey();
  const { selection: mekaModelAllowlist, refresh: refreshMekaModelAllowlist } = useMekaModelAllowlist(mekaModel ? prefsId : null);
  const managedSupplyReady = providers.some(provider => isMekaManagedPickerProvider(provider) &&
    evaluatePsbAutoReviewCandidate({ agentKind: 'codex', provider }).ok);
  const activateMekaModelSupply = useCallback(() => {
    if (!mekaModel || managedSupplyReady) return;
    void window.electronAPI?.mekaModelSupply?.activate?.()?.catch(() => undefined);
  }, [mekaModel, managedSupplyReady]);
  useEffect(activateMekaModelSupply, [activateMekaModelSupply]);
  const onMekaModelPickerOpen = useCallback(() => {
    activateMekaModelSupply();
    refreshMekaModelAllowlist();
  }, [activateMekaModelSupply, refreshMekaModelAllowlist]);

  const reportError = useCallback((message: string) => {
    setError(message);
    toast.error(message);
  }, []);

  const readMirror = useCallback(() => {
    const next = window.electronAPI.ghosts.errandPrefsSync(prefsId);
    setConfig((next.config ?? {}) as TaskConfig);
    setSnapshotReady(next.ready !== false);
    setLocalAuxiliaryModelLabel(next.auxiliaryModelLabel ?? null);
  }, [prefsId]);

  const save = useCallback(
    async (next: TaskConfig) => {
      if (disabled || saveLock.current || !snapshotReady) return false;
      saveLock.current = true;
      setError(null);
      setSaving(true);
      setConfig(next);
      try {
        const result = await (remote
          ? remote.onChange(next)
          : window.electronAPI.ghosts.setErrandConfig(prefsId, next as Record<string, unknown>));
        if (remote) setConfig((result.config ?? {}) as TaskConfig);
        return true;
      } catch (cause) {
        const detail = redactSubmitErrorText(extractIpcError(cause)?.message || (cause instanceof Error ? cause.message : ''));
        reportError(detail || t('settings.ghosts.errors.generic'));
        return false;
      } finally {
        saveLock.current = false;
        if (!remote) readMirror();
        setSaving(false);
      }
    },
    [disabled, remote, prefsId, snapshotReady, readMirror, reportError, t],
  );

  useEffect(() => {
    if (remote) return undefined;
    const subscribe = window.electronAPI.ghosts.onErrandPrefsChanged;
    if (typeof subscribe !== 'function') return undefined;
    const off = subscribe((payload) => {
      if (payload?.ghostId && payload.ghostId !== prefsId) return;
      if (saveLock.current) return;
      readMirror();
    });
    if (!saveLock.current) readMirror();
    return () => off();
  }, [prefsId, remote, readMirror]);

  const customized = [
    config.agentKind,
    config.model,
    config.providerId,
    config.effort,
    config.fastMode,
    config.modelGroup,
  ].some((value) => value !== undefined);
  const localGroups = useModelGroups(!remote, { includeHidden: mekaModel });
  const remoteGroups = useDeviceModelGroups(remote?.deviceId ?? null, !!remote);
  const groupsConfig = remote ? remoteGroups.config ?? MODEL_GROUPS_DEFAULTS : localGroups.config;
  const groupsAvailable = !remote || !!remoteGroups.config;

  const resolveAutoReviewShareAvailability = (
    targetDeviceId: string | null | undefined,
    providerId?: string | null,
  ) => {
    if (!targetDeviceId || !isProviderShareAgentDeviceId(targetDeviceId)) return undefined;
    const matched = receivedShares.find(
      (share) => providerShareAgentDeviceId(share.shareId) === targetDeviceId,
    );
    if (matched) return evaluatePsbAutoReviewProviderShareAvailability(matched);
    const hubSource = findMekaHubSource(mekaHubCatalog, {
      deviceId: targetDeviceId,
      providerId: providerId ?? undefined,
    });
    if (!hubSource) return 'unavailable' as const;
    const state = evaluateMekaHubSharedSourceState(hubSource, {
      groupStatus: mekaHubCatalog.assignedGroup?.status ?? null,
      deviceLink: mekaHubDeviceLink,
    });
    if (state.selectable) return 'online' as const;
    return state.kind === 'offline' ? ('offline' as const) : ('unavailable' as const);
  };

  const assessAutoReviewCandidate = (candidate: ModelGroupCandidate): PsbAutoReviewRouteDecision => {
    const { agentKind, agentDeviceId, providerId, model } = candidate;
    const unavailable = { ok: false, reason: 'model-unavailable', messageKey: PSB_AUTO_REVIEW_UNAVAILABLE_KEYS['model-unavailable'] } as const;
    const isDisabled = (id: string) => !isProviderShareAgentDeviceId(agentDeviceId)
      && disabledProviders?.[agentDeviceId ? remoteProviderDisableKey(agentDeviceId, id) : id] === true;
    if (candidate.off || !providerId || !model || isDisabled(providerId)) return unavailable;
    if (agentKind !== 'acp') {
      const normalizedAgent: 'claude-code' | 'codex' | 'pi' = agentKind === 'cc' ? 'claude-code' : agentKind;
      const shareAvailability = resolveAutoReviewShareAvailability(agentDeviceId, providerId);
      const deviceOnline = !agentDeviceId
        ? undefined
        : isProviderShareAgentDeviceId(agentDeviceId)
          ? shareAvailability === 'online'
          : deviceLinkStatus.linkStatus !== 'stopped' &&
            selectableDevices.some((device) => device.deviceId === agentDeviceId && device.online);
      const localProvider = !agentDeviceId
        ? providers.find((provider) => provider.id === providerId)
        : undefined;
      const hubSource = agentDeviceId
        ? findMekaHubSource(mekaHubCatalog, { deviceId: agentDeviceId, providerId })
        : undefined;
      const hubProvider = hubSource && !localProvider
        ? {
            id: hubSource.localProviderId,
            name: hubSource.providerName,
            source: 'user' as const,
            connected: evaluateMekaHubSharedSourceState(hubSource, {
              groupStatus: mekaHubCatalog.assignedGroup?.status ?? null,
              deviceLink: mekaHubDeviceLink,
            }).selectable,
            auth: { method: 'none' as const },
            agents: [normalizedAgent],
            routing: { [normalizedAgent]: { upstream: '', authStrategy: 'none' as const } },
            models: {
              [normalizedAgent]: hubSource.models
                .filter((item) => item.effectiveStatus === 'open' && Boolean(item.agents[normalizedAgent]))
                .map((item) => ({
                  id: item.agents[normalizedAgent]!.wireModelId,
                  name: item.displayName,
                  contextWindow: item.agents[normalizedAgent]!.contextWindow ?? 0,
                  efforts: [],
                  defaultEffort: null,
                  mode: 'chat' as const,
                  defaultEnabled: true,
                })),
            },
          }
        : undefined;
      return evaluatePsbAutoReviewCandidate({
        agentKind: normalizedAgent,
        agentDeviceId,
        providerId,
        model,
        provider: localProvider ?? hubProvider,
        remoteCodexExecServerSupported: autoReviewCodexExecServerSupported,
        ...(deviceOnline !== undefined ? { deviceOnline } : {}),
        ...(shareAvailability ? { shareAvailability } : {}),
        hasGatewayKey: canReadKey && !isReconciling ? hasSavedKey : undefined,
      });
    }

    if (pluginEngineHostProviderIdFromProviderId(providerId)) {
      return { ok: false, reason: 'provider-unsupported', messageKey: PSB_AUTO_REVIEW_UNAVAILABLE_KEYS['provider-unsupported'] };
    }
    const key = pluginEngineKeyFromProviderId(providerId);
    const shareAvailability = resolveAutoReviewShareAvailability(agentDeviceId, providerId);
    if (shareAvailability === 'unavailable') {
      return { ok: false, reason: 'engine-unavailable', messageKey: PSB_AUTO_REVIEW_UNAVAILABLE_KEYS['engine-unavailable'] };
    }
    const deviceOnline = isProviderShareAgentDeviceId(agentDeviceId)
      ? shareAvailability === 'online'
      : selectableDevices.some(device => device.deviceId === agentDeviceId && device.online);
    const route = { agentKind, agentDeviceId, providerId, model, deviceOnline };
    if (agentDeviceId && !deviceOnline) {
      return evaluatePsbAutoReviewCandidate(route);
    }
    const engine = key ? pluginEngines?.engines.find(item =>
      item.key === key && (item.deviceId ?? null) === (agentDeviceId ?? null)) : undefined;
    if (!engine || isDisabled(engine.providerId) || engine.disabledModels?.some(item => item.id === model)) {
      return evaluatePsbAutoReviewCandidate(route);
    }
    return evaluatePsbAutoReviewCandidate({ ...route, pluginEngine: engine });
  };

  const selectPluginModelGroup = async (
    selection: ModelGroupSelection,
    context?: { effort?: string; taskEffort?: true; fastMode?: true | 'ultrafast' },
  ): Promise<boolean> => {
    if (mekaModel) {
      const route = findModelGroupRoute(groupsConfig, selection);
      const candidates = route ? expandMergedSources(route, groupsConfig).candidates : [];
      let errorKey: string | undefined;
      for (const candidate of candidates) {
        const decision = assessAutoReviewCandidate(candidate);
        if (decision.ok) {
          return save({ permissionMode: config.permissionMode, workingDir: config.workingDir, modelGroup: selection.id });
        }
        errorKey ??= decision.messageKey;
      }
      reportError(t(errorKey ?? PSB_AUTO_REVIEW_UNAVAILABLE_KEYS['model-unavailable']));
      return false;
    }
    const routeContext = context && Object.keys(context).length > 0 ? context : undefined;
    const location = taskModel ? undefined : { agentDeviceId: null };
    const preview = remote
      ? await resolveDeviceModelGroup(remote.deviceId, selection, routeContext, location, { dryRun: true })
      : await previewModelGroup(selection, routeContext, location);
    if (preview?.outcome !== 'routed' || (!allowPluginModels && preview.route.agentKind === 'acp')) {
      reportError(t('settings.ghosts.modelPicker.unavailable'));
      return false;
    }
    const isAcp = preview.route.agentKind === 'acp';
    return save({
      ...config,
      agentKind: preview.route.agentKind,
      providerId: preview.route.providerId,
      model: isAcp ? (preview.route.model || PLUGIN_ENGINE_DEFAULT_MODEL) : preview.route.model,
      agentDeviceId: taskModel ? (preview.route.agentDeviceId ?? null) : null,
      effort: TASK_EFFORTS.has(preview.route.effort ?? '') ? preview.route.effort : undefined,
      fastMode: isAcp ? false : (preview.route.fastMode ?? false),
      modelGroup: selection.id,
    });
  };
  const vendor = config.agentKind;
  const isAcpVendor = vendor === 'acp';
  const builtinVendor = isAcpVendor ? undefined : vendor;
  const agentDeviceId = config.agentDeviceId ?? null;
  const effectiveAgentDeviceId = normalizePluginEngineDeviceId(agentDeviceId, remote?.deviceId, selfDeviceId);
  const builtinAgentDeviceId = isAcpVendor ? null : effectiveAgentDeviceId;
  const remoteRoutesSupported = taskModel && (!remote || remote.value.remoteRoutes === true);
  const routeDevices = useModelRouteDevices({
    controlledDeviceId: remote ? remote.deviceId : null,
    leadAgentDeviceId: builtinAgentDeviceId,
  });
  const pluginEngines = usePluginModelPickerEngines({
    enabled: allowPluginModels,
    allowRemote: remoteRoutesSupported,
    hostDeviceId: remote?.deviceId,
    active: { ...config, agentDeviceId: effectiveAgentDeviceId },
    onSelect: (selection) => save({
      ...config,
      agentKind: 'acp',
      providerId: selection.providerId,
      model: selection.modelId || PLUGIN_ENGINE_DEFAULT_MODEL,
      agentDeviceId: selection.deviceId ?? null,
      effort: TASK_EFFORTS.has(selection.effort ?? '') ? selection.effort : undefined,
      fastMode: false,
      modelGroup: undefined,
    }),
  });
  const hubSourceForAgentDevice = builtinAgentDeviceId
    ? findMekaHubSource(mekaHubCatalog, {
        deviceId: builtinAgentDeviceId,
        providerId: config.providerId,
      })
    : undefined;
  const agentDeviceName = builtinAgentDeviceId
    ? (routeDevices.devices?.find((device) => device.deviceId === builtinAgentDeviceId)?.name ??
        (hubSourceForAgentDevice
          ? (normalizeMekaHubCustomName(hubSourceForAgentDevice.customName) ??
              `${hubSourceForAgentDevice.ownerName} · ${hubSourceForAgentDevice.providerName}`)
          : null))
    : null;
  const hasMekaHubRemoteSources =
    mekaModel &&
    mekaHubCatalog.sharedSources.some(
      (source) => source.bindMode !== 'local_self' && source.sourceStatus !== 'closed',
    );
  const remoteAgent =
    remoteRoutesSupported &&
    ((routeDevices.devices?.length ?? 0) > 0 ||
      Boolean(builtinAgentDeviceId) ||
      hasMekaHubRemoteSources)
      ? {
          devices: routeDevices.devices ?? [],
          selectedDeviceId: builtinAgentDeviceId,
          ...(remote ? { homeDeviceId: remote.deviceId } : {}),
          ...(routeDevices.catalogHostDeviceId
            ? { catalogHostDeviceId: routeDevices.catalogHostDeviceId }
            : {}),
        }
      : undefined;
  const modelSource = !taskModel
    ? { localOnlyReason: 'one-shot-local-request' as const }
    : { remoteAgent };
  const triggerCatalogDeviceId = remoteAgent
    ? modelCatalogKey(builtinAgentDeviceId ?? remote?.deviceId, remoteAgent.catalogHostDeviceId)
    : remote?.deviceId;
  const pickerAgents = useModelPickerAgents(
    builtinVendor === 'cc' ? 'claude-code' : (builtinVendor ?? 'codex'),
    triggerCatalogDeviceId,
  );
  const activeHubAcpSource = isAcpVendor && effectiveAgentDeviceId
    ? findMekaHubSource(mekaHubCatalog, {
        deviceId: effectiveAgentDeviceId,
        providerId: config.providerId,
      })
    : undefined;
  const activeHubAcpPending = Boolean(
    activeHubAcpSource &&
      evaluateMekaHubSharedSourceState(activeHubAcpSource, {
        groupStatus: mekaHubCatalog.assignedGroup?.status ?? null,
        deviceLink: mekaHubDeviceLink,
      }).kind === 'pairing',
  );
  const savedPluginEngineUnavailable = isAcpVendor && pluginEngines && !pluginEngines.catalogueLoading
    && !activeHubAcpPending
    && !resolveActivePluginEngine(pluginEngines.engines, pluginEngines.active);
  const shownModel = config.model ?? '';
  const localMemory = !remote && !effectiveAgentDeviceId;
  const catalogAgent = builtinVendor === 'cc' ? 'claude-code' : builtinVendor;
  const catalogProvider = localMemory ? providers.find(provider => provider.id === config.providerId) : undefined;
  const catalogModel = catalogAgent && catalogProvider ? getModel(catalogProvider, shownModel, catalogAgent) : undefined;
  const shownEffort = (catalogModel?.efforts.length === 0
    ? ''
    : config.effort ?? (localMemory ? getEffortForModel(shownModel) : undefined) ?? '') as Effort;
  const shownFast = config.fastMode ?? (localMemory ? getFastModeForModel(shownModel) : false);
  const permissionMode =
    config.permissionMode ??
    (remote
      ? (remote.value.defaultPermissionMode as TaskConfig['permissionMode'])
      : legacyDefault
        ? 'plan'
        : 'ask') ??
    'ask';
  const restoreModel = (): Promise<boolean> =>
    save({ permissionMode: config.permissionMode, workingDir: config.workingDir });
  const followLabel = auxiliaryModelLabel
    ? t('settings.ghosts.detail.errandPrefs.followAuxiliary', { model: auxiliaryModelLabel })
    : t('settings.ghosts.detail.errandPrefs.followAuxiliaryUnset');

  const pickWorkingDir = async (): Promise<void> => {
    const result = await window.electronAPI.showOpenDirectoryDialog();
    if (!result.canceled && result.path) {
      await save({ ...config, workingDir: result.path });
    }
  };

  const textCls = appearance === 'plugin' ? 'text-13 leading-5' : 'text-12 leading-4';
  const row = (key: string, control: ReactNode): ReactNode => (
    mekaModel && key === 'model' ? control :
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2" data-plugin-task-row={key}>
      <span className={cn('w-24 shrink-0 text-[var(--text-secondary)]', textCls)}>
        {t(`settings.ghosts.detail.errandPrefs.${key}`)}
      </span>
      <div className={cn('flex flex-[1_1_200px] items-center gap-2', MODEL_FIELD_MIN_WIDTH_CLASS)}>{control}</div>
    </div>
  );

  return (
    <fieldset
      disabled={saving || disabled || !snapshotReady}
      className={cn(
        'ghost-errand-prefs min-w-0 max-w-full flex flex-col gap-3',
        !embeddedModel && 'rounded-xl border px-5 py-4 border-[var(--settings-theme-card-border)] bg-[var(--settings-theme-card-bg)]',
      )}
    >
      {!embeddedModel && <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Bot size={14} className="text-[var(--text-tertiary)]" />
          <p
            className={cn(
              'font-medium text-[var(--text-primary)]',
              appearance === 'plugin' ? 'text-14 leading-[1.571]' : 'text-13',
            )}
          >
            {t(mekaModel ? 'mekaAutoReview.model' : 'settings.ghosts.detail.errandPrefs.title')}
          </p>
        </div>
        <p className={cn('text-[var(--text-tertiary)]', textCls)}>
          {t(mekaModel ? 'mekaAutoReview.modelDescription' : `settings.ghosts.detail.errandPrefs.${showTaskRows ? 'desc' : 'descModelOnly'}`)}
        </p>
      </div>}

      {row(
        'model',
        <>
          <div className="min-w-0 flex-1">
            <ModelSelector
              purpose={taskModel ? 'task-config' : 'model-only'}
              executionTarget={mekaModel ? 'psb-auto-review' : undefined}
              remoteCodexExecServerSupported={mekaModel ? autoReviewCodexExecServerSupported : undefined}
              mekaModelAllowlist={mekaModelAllowlist}
              mekaModelAllowlistRefresh={mekaModel ? onMekaModelPickerOpen : undefined}
              {...(taskModel ? {} : { configurationEnabled: false })}
              {...modelSource}
              {...(triggerCatalogDeviceId ? { deviceId: triggerCatalogDeviceId } : {})}
              agentDevice={builtinAgentDeviceId && remoteAgent ? { deviceId: builtinAgentDeviceId, name: agentDeviceName } : undefined}
              openRequest={pickerOpenRequest}
              onOpenRequestConsumed={(request) => setPickerOpenRequest((pending) => pending === request ? 0 : pending)}
              disabled={saving || disabled}
              unifiedAgents={pickerAgents}
              pluginEngines={pluginEngines}
              readModelGroupDevices={remote ? remoteGroups.read : undefined}
              {...(groupsAvailable ? {
                modelGroups: {
                  config: groupsConfig,
                  active: config.modelGroup && groupsConfig.routes.some((r) => r.id === config.modelGroup)
                    ? { type: 'route' as const, id: config.modelGroup }
                    : null,
                  onSelect: (selection: ModelGroupSelection) => selectPluginModelGroup(selection),
                  onPickMerged: (
                    selection: ModelGroupSelection,
                    context: { effort?: string; taskEffort?: true; fastMode?: true | 'ultrafast' },
                  ) => selectPluginModelGroup(selection, context),
                  ...(remote ? {} : { onManage: () => { window.location.hash = '#/settings?tab=model-groups'; } }),
                },
              } : {})}
              onUnifiedSelect={({ engine, providerId, modelId, effort, fast, agentDevice }) =>
                save({
                  ...config,
                  agentKind: engine,
                  providerId,
                  model: modelId,
                  agentDeviceId: agentDevice?.deviceId ?? null,
                  effort: TASK_EFFORTS.has(effort ?? '') ? effort : undefined,
                  fastMode: fast,
                  modelGroup: undefined,
                })
              }
              modelId={isAcpVendor ? '' : shownModel}
              effort={isAcpVendor ? ('' as Effort) : shownEffort}
              fastMode={isAcpVendor ? false : shownFast}
              vendorKey={builtinVendor}
              currentProviderId={isAcpVendor ? null : (config.providerId ?? null)}
              triggerVariant="field"
              wrapFieldLabel={mekaModel}
              data-setting-id={embeddedModel?.settingId}
              popoverSide="bottom"
              dense={appearance !== 'plugin'}
              ariaContext={embeddedModel?.title ?? t('settings.ghosts.detail.errandPrefs.model')}
              fallbackOption={{
                active: !customized,
                label: followLabel,
                badge: t('newChat.modelSelector.follow.badgeFollow'),
                onSelect: () => (customized ? restoreModel() : undefined),
              }}
              onModelChange={(modelId) => {
                if (!builtinVendor) return false;
                return save({
                  ...config,
                  agentKind: builtinVendor,
                  model: modelId,
                  agentDeviceId: config.agentDeviceId,
                  effort: undefined,
                  fastMode: false,
                  modelGroup: undefined,
                });
              }}
              onEffortChange={(effort) => {
                if (!customized || !TASK_EFFORTS.has(effort)) return;
                return save({ ...config, effort, fastMode: isAcpVendor ? false : shownFast });
              }}
              onFastModeChange={(enabled) => {
                if (!customized || isAcpVendor) return false;
                return save({ ...config, fastMode: enabled });
              }}
              onProviderChange={(providerId, modelId, reconciledEffort, reconciledFast) => {
                if (!builtinVendor) return false;
                return save({
                  ...config,
                  agentKind: builtinVendor,
                  model: modelId ?? config.model,
                  effort: TASK_EFFORTS.has(reconciledEffort ?? '') ? reconciledEffort : undefined,
                  providerId: providerId ?? undefined,
                  agentDeviceId: providerId ? config.agentDeviceId : undefined,
                  fastMode: reconciledFast ?? false,
                  modelGroup: undefined,
                });
              }}
            />
          </div>
        </>,
      )}

      {effectiveAgentDeviceId && !mekaModel ? (
        <p className="text-12 leading-[1.667] text-[var(--text-tertiary)]">
          {t('settings.ghosts.detail.errandPrefs.remoteQuickAnswerHint')}
        </p>
      ) : null}

      {savedPluginEngineUnavailable && (
        <ErrorNotice role="status" message={t('orca.createWorker.savedModelUnavailable')} actions={(
          <>
            <Button type="button" size="sm" onClick={() => setPickerOpenRequest(++pickerRequestSequence.current)}>
              {t('orca.createWorker.reselectModel')}
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => void restoreModel()}>
              {t('settings.ghosts.detail.errandPrefs.restoreModel')}
            </Button>
          </>
        )} />
      )}

      {showTaskRows
        ? row(
            'permission',
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <PermissionSelector
                disabled={saving || disabled || !snapshotReady}
                permissionMode={permissionMode}
                fallbackModeLabel={
                  permissionMode === 'plan'
                    ? t('settings.ghosts.detail.errandPrefs.legacyPermission')
                    : permissionMode === 'acceptEdits'
                      ? t('newChat.permissionSelector.modes.claude-code.acceptEdits.label')
                      : undefined
                }
                vendorKey={builtinVendor}
                triggerVariant="field"
                ariaContext={t('settings.ghosts.detail.errandPrefs.permission')}
                allowedModes={PLUGIN_TASK_PERMISSION_MODES.filter(
                  (mode) => !remote || remote.value.permissionModes.includes(mode),
                )}
                onPermissionModeChange={(mode) => {
                  if (!isPluginTaskPermissionMode(mode)) return;
                  save({
                    ...config,
                    permissionMode: mode,
                  });
                }}
              />
              {legacyDefault && config.permissionMode === undefined ? (
                <p className="text-12 leading-4 text-[var(--text-tertiary)]">
                  {t('settings.ghosts.detail.errandPrefs.legacyPermissionHint')}
                </p>
              ) : null}
            </div>,
          )
        : null}

      {showTaskRows ? (
        remote ? (
          <p className="text-12 leading-5 text-[var(--text-tertiary)]">
            {t('settings.ghosts.remote.taskWorkdirBoundary')}
          </p>
        ) : (
          row(
            'workdir',
            <>
              <span
                className={cn('min-w-0 flex-1 truncate text-[var(--text-tertiary)]', textCls)}
                title={config.workingDir}
              >
                {config.workingDir ?? t('settings.ghosts.detail.errandPrefs.workdirDefault')}
              </span>
              {config.workingDir ? (
                <button
                  type="button"
                  onClick={() => save({ ...config, workingDir: undefined })}
                  aria-label={t('settings.ghosts.detail.errandPrefs.workdirClear')}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]"
                >
                  <X size={13} />
                </button>
              ) : null}
              <Button
                variant="secondary"
                size="md"
                compact
                type="button"
                onClick={() => void pickWorkingDir()}
                className="shrink-0"
              >
                <FolderOpen size={13} />
                {t('settings.ghosts.detail.errandPrefs.workdirPick')}
              </Button>
            </>,
          )
        )
      ) : null}

      {error && !embeddedModel?.toastErrorsOnly ? <ErrorNotice role="alert" message={error} /> : null}
    </fieldset>
  );
}
