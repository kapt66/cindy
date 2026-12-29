import { createHash } from 'node:crypto';
import {
  isOrganizationManagedProvider,
  unifiedModelKeyId,
  type ProviderView,
} from '@cindy/model-providers';
import type {
  MekaHubAgent,
  MekaHubModelAgentInfo,
  MekaHubProviderKind,
} from '../../shared/mekaProviderHub.js';
import {
  isPluginEngineModelDisabled,
  isPureHostRoutedPluginEngine,
  PLUGIN_ENGINE_DEFAULT_MODEL,
  pluginEngineHostProviderIdFromProviderId,
  type PluginEngineModel,
  type PluginEngineView,
} from '../../shared/pluginEngines.js';

export const MEKA_HUB_AGENTS: readonly MekaHubAgent[] = ['claude-code', 'codex', 'pi', 'acp'];
const PROVIDER_VIEW_HUB_AGENTS = ['claude-code', 'codex', 'pi'] as const;

export function computeMekaHubAccountHash(
  authRealm: 'cn' | 'global',
  dataOwnerId: string,
): string {
  return createHash('sha256')
    .update(`meka-hub:v1:${authRealm}:${dataOwnerId}`)
    .digest('hex');
}

export function classifyMekaHubProviderKind(
  provider: ProviderView,
  options?: { isGroup?: boolean },
): MekaHubProviderKind {
  if (options?.isGroup === true) return 'group';
  if (provider.id === 'cindy-local-ollama' || provider.auth.method === 'none') return 'local';
  if (provider.id === 'meka' || isOrganizationManagedProvider(provider) || provider.auth.method === 'managed') return 'managed';
  if (
    provider.subscriptionPool
    || provider.subscriptionAccount
    || provider.openAiAccount
    || provider.auth.native === 'claude'
    || provider.auth.native === 'codex'
    || provider.auth.native === 'xai'
  ) {
    return 'subscription';
  }
  return 'api';
}

export interface ProviderShareEligibilityResult {
  shareable: boolean;
  unshareableKind: 'policy' | 'runtime' | null;
  unshareableReason: string | null;
  warning: string | null;
  providerKind: MekaHubProviderKind;
}

export function evaluateProviderShareEligibility(
  provider: ProviderView,
  context: {
    isLocal: boolean;
    isGroup?: boolean;
    groupHasThirdPartyShare?: boolean;
  },
): ProviderShareEligibilityResult {
  const isGroup = context.isGroup === true;
  const providerKind = classifyMekaHubProviderKind(provider, { isGroup });

  if (provider.id === 'meka') {
    return {
      shareable: false,
      unshareableKind: 'policy',
      unshareableReason: 'Cindy Meka 托管供应商不可二次共享',
      warning: null,
      providerKind,
    };
  }
  if (isOrganizationManagedProvider(provider)) {
    return {
      shareable: false,
      unshareableKind: 'policy',
      unshareableReason: '组织托管（BYOK）供应商不可二次共享',
      warning: null,
      providerKind,
    };
  }
  if (provider.subscriptionPoolAlias === true) {
    return {
      shareable: false,
      unshareableKind: 'policy',
      unshareableReason: '订阅池别名不可直接共享，请共享对应的订阅容器',
      warning: null,
      providerKind,
    };
  }
  if (provider.id.startsWith('acp-plugin:')) {
    return {
      shareable: false,
      unshareableKind: 'policy',
      unshareableReason: '插件引擎（ACP）暂不支持通过 Meka 供应商中心共享',
      warning: null,
      providerKind,
    };
  }
  if (provider.id.startsWith('share:')) {
    return {
      shareable: false,
      unshareableKind: 'policy',
      unshareableReason: '他人共享的供应商不可二次转共享',
      warning: null,
      providerKind,
    };
  }
  if (provider.id === 'xd') {
    return {
      shareable: false,
      unshareableKind: 'policy',
      unshareableReason: '内置 XD 网关默认不开放组织共享',
      warning: null,
      providerKind,
    };
  }

  if (!provider.connected || provider.agents.length === 0) {
    return {
      shareable: false,
      unshareableKind: 'runtime',
      unshareableReason: '供应商未连接或无可用模型',
      warning: null,
      providerKind,
    };
  }

  if (!context.isLocal && provider.remoteInvocationEnabled !== true) {
    return {
      shareable: false,
      unshareableKind: 'runtime',
      unshareableReason: '该远端设备未开启远程调用，请先在该设备开启远程调用后共享',
      warning: null,
      providerKind,
    };
  }

  const warnings: string[] = [];
  if (isGroup && context.groupHasThirdPartyShare) {
    warnings.push('该供应商组包含第三方共享成员，仅自有成员可对外提供服务');
  }
  if (context.isLocal && provider.remoteInvocationEnabled !== true) {
    warnings.push('开启共享时将自动启用该供应商的远程调用');
  }
  const warning = warnings.length > 0 ? warnings.join('；') : null;

  return {
    shareable: true,
    unshareableKind: null,
    unshareableReason: null,
    warning,
    providerKind,
  };
}

export interface MekaHubExtractedModel {
  modelKey: string;
  displayName: string;
  agents: Partial<Record<MekaHubAgent, MekaHubModelAgentInfo>>;
}

export function extractProviderHubModels(provider: ProviderView): MekaHubExtractedModel[] {
  const byKey = new Map<string, MekaHubExtractedModel>();
  for (const agent of PROVIDER_VIEW_HUB_AGENTS) {
    if (!provider.agents.includes(agent)) continue;
    const models = provider.models[agent] ?? [];
    for (const model of models) {
      if (!model.id || model.disabled === true) continue;
      const modelKey = unifiedModelKeyId(model.id);
      let entry = byKey.get(modelKey);
      if (!entry) {
        entry = {
          modelKey,
          displayName: model.name || model.id,
          agents: {},
        };
        byKey.set(modelKey, entry);
      }
      if (!entry.agents[agent]) {
        const contextWindow =
          typeof model.contextWindowOverride === 'number'
          && Number.isSafeInteger(model.contextWindowOverride)
          && model.contextWindowOverride > 0
            ? model.contextWindowOverride
            : typeof model.contextWindow === 'number'
              && Number.isSafeInteger(model.contextWindow)
              && model.contextWindow > 0
              ? model.contextWindow
              : undefined;
        const maxOutput =
          typeof model.maxOutput === 'number'
          && Number.isSafeInteger(model.maxOutput)
          && model.maxOutput > 0
            ? model.maxOutput
            : undefined;
        const efforts = Array.isArray(model.efforts)
          ? model.efforts
            .map((effort) => (typeof effort === 'string' ? effort.trim() : ''))
            .filter((effort) => effort.length > 0)
          : [];
        const rawDefaultEffort = model.defaultEffort;
        const defaultEffort =
          rawDefaultEffort === null
            ? null
            : typeof rawDefaultEffort === 'string' && rawDefaultEffort.trim().length > 0
              ? rawDefaultEffort.trim()
              : undefined;
        entry.agents[agent] = {
          wireModelId: model.id,
          ...(contextWindow !== undefined ? { contextWindow } : {}),
          ...(maxOutput !== undefined ? { maxOutput } : {}),
          ...(efforts.length > 0 ? { efforts } : {}),
          ...(defaultEffort !== undefined ? { defaultEffort } : {}),
        };
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.modelKey.localeCompare(b.modelKey));
}

function strip1mSuffix(modelId: string): string {
  return modelId.endsWith('[1m]') ? modelId.slice(0, -4) : modelId;
}

export function expandOpenWireModelsForProvider(
  provider: ProviderView,
  openModelKeys: readonly string[],
  openWireModels?: Partial<Record<MekaHubAgent, readonly string[]>>,
): string[] {
  const allowedKeys = new Set(openModelKeys.map((key) => unifiedModelKeyId(key)));
  const allowedBaseClaudeKeys = new Set<string>();
  for (const key of openModelKeys) {
    allowedBaseClaudeKeys.add(strip1mSuffix(unifiedModelKeyId(key)));
  }
  for (const wire of openWireModels?.['claude-code'] ?? []) {
    allowedKeys.add(unifiedModelKeyId(wire));
    allowedBaseClaudeKeys.add(strip1mSuffix(unifiedModelKeyId(wire)));
  }

  const expanded = new Set<string>();

  for (const agent of PROVIDER_VIEW_HUB_AGENTS) {
    const explicitWires = new Set(openWireModels?.[agent] ?? []);
    const catalogModels = provider.models[agent] ?? [];
    for (const model of catalogModels) {
      if (!model.id) continue;
      const canonical = unifiedModelKeyId(model.id);
      const matchedDirect = allowedKeys.has(canonical) || explicitWires.has(model.id);
      if (matchedDirect) {
        expanded.add(model.id);
        if (agent === 'claude-code') {
          allowedBaseClaudeKeys.add(strip1mSuffix(canonical));
        }
      }
    }
  }

  const claudeModels = provider.models['claude-code'] ?? [];
  for (const model of claudeModels) {
    if (!model.id) continue;
    const canonical = unifiedModelKeyId(model.id);
    if (model.id.endsWith('[1m]') && allowedBaseClaudeKeys.has(strip1mSuffix(canonical))) {
      expanded.add(model.id);
    }
    if (!model.id.endsWith('[1m]') && allowedKeys.has(`${canonical}[1m]`)) {
      expanded.add(model.id);
    }
  }

  for (const agent of PROVIDER_VIEW_HUB_AGENTS) {
    for (const wire of openWireModels?.[agent] ?? []) {
      if (wire) expanded.add(wire);
    }
  }

  return [...expanded].sort();
}

export function selectablePluginEngineModels(engine: PluginEngineView): PluginEngineModel[] {
  const disabledIds = Array.isArray(engine.disabledModels)
    ? engine.disabledModels.flatMap((model) => (typeof model?.id === 'string' && model.id ? [model.id] : []))
    : [];
  return engine.models.filter(
    (model) =>
      typeof model?.id === 'string'
      && model.id.length > 0
      && model.id !== PLUGIN_ENGINE_DEFAULT_MODEL
      && !isPluginEngineModelDisabled(model.id, disabledIds),
  );
}

export function evaluatePluginEngineShareEligibility(
  engine: PluginEngineView,
  context: { isLocal: boolean },
): ProviderShareEligibilityResult {
  const providerKind: MekaHubProviderKind = 'plugin';

  if (isPureHostRoutedPluginEngine(engine)) {
    return {
      shareable: false,
      unshareableKind: 'policy',
      unshareableReason: '纯宿主模型代理型插件引擎不可直接共享',
      warning: null,
      providerKind,
    };
  }
  if (pluginEngineHostProviderIdFromProviderId(engine.providerId) !== null) {
    return {
      shareable: false,
      unshareableKind: 'policy',
      unshareableReason: '宿主模型绑定型插件引擎不可直接共享',
      warning: null,
      providerKind,
    };
  }
  if (engine.accountProviderOf) {
    return {
      shareable: false,
      unshareableKind: 'policy',
      unshareableReason: '独立账号视图不可直接共享，请共享主插件引擎',
      warning: null,
      providerKind,
    };
  }

  const selectableModels = selectablePluginEngineModels(engine);
  if (engine.availability.state === 'unavailable' || engine.suspended === true || selectableModels.length === 0) {
    return {
      shareable: false,
      unshareableKind: 'runtime',
      unshareableReason: '插件引擎当前不可用或无可用模型',
      warning: null,
      providerKind,
    };
  }

  if (engine.remoteUse?.shareSupported !== true) {
    return {
      shareable: false,
      unshareableKind: engine.remoteUse?.shareSupported === false ? 'policy' : 'runtime',
      unshareableReason: '该插件引擎不支持跨用户远程共享',
      warning: null,
      providerKind,
    };
  }

  if (!context.isLocal && engine.remoteUse?.enabled !== true) {
    return {
      shareable: false,
      unshareableKind: 'runtime',
      unshareableReason: '该远端设备未开启插件引擎远程调用，请先在该设备开启远程调用后共享',
      warning: null,
      providerKind,
    };
  }

  const warning = context.isLocal && engine.remoteUse?.enabled !== true
    ? '开启共享时将自动启用该插件引擎的远程调用'
    : null;

  return {
    shareable: true,
    unshareableKind: null,
    unshareableReason: null,
    warning,
    providerKind,
  };
}

export function extractPluginEngineHubModels(engine: PluginEngineView): MekaHubExtractedModel[] {
  const contextWindowByModelId = new Map<string, number>();
  for (const detail of engine.reportedModelDetails ?? []) {
    if (
      typeof detail?.modelId === 'string'
      && detail.modelId
      && typeof detail.contextWindow === 'number'
      && Number.isSafeInteger(detail.contextWindow)
      && detail.contextWindow > 0
    ) {
      contextWindowByModelId.set(detail.modelId, detail.contextWindow);
    }
  }

  const byKey = new Map<string, MekaHubExtractedModel>();
  for (const model of selectablePluginEngineModels(engine)) {
    const modelKey = unifiedModelKeyId(model.id);
    if (byKey.has(modelKey)) continue;
    const contextWindow = contextWindowByModelId.get(model.id);
    const efforts = Array.isArray(model.efforts)
      ? model.efforts
        .map((effort) => (typeof effort === 'string' ? effort.trim() : ''))
        .filter((effort) => effort.length > 0)
      : [];
    const rawDefaultEffort = engine.modelEfforts?.[model.id] ?? model.defaultEffort ?? model.declaredDefaultEffort;
    const defaultEffort =
      rawDefaultEffort === null
        ? null
        : typeof rawDefaultEffort === 'string' && rawDefaultEffort.trim().length > 0
          ? rawDefaultEffort.trim()
          : undefined;
    byKey.set(modelKey, {
      modelKey,
      displayName: model.displayName || model.id,
      agents: {
        acp: {
          wireModelId: model.id,
          ...(contextWindow !== undefined ? { contextWindow } : {}),
          ...(efforts.length > 0 ? { efforts } : {}),
          ...(defaultEffort !== undefined ? { defaultEffort } : {}),
        },
      },
    });
  }
  return [...byKey.values()].sort((a, b) => a.modelKey.localeCompare(b.modelKey));
}

export function expandOpenWireModelsForPluginEngine(
  engine: PluginEngineView,
  openModelKeys: readonly string[],
  openWireModels?: Partial<Record<MekaHubAgent, readonly string[]>>,
): string[] {
  const explicitAcpWires = new Set<string>();
  for (const wire of openWireModels?.acp ?? []) {
    if (typeof wire === 'string' && wire.length > 0 && wire !== PLUGIN_ENGINE_DEFAULT_MODEL) {
      explicitAcpWires.add(wire);
    }
  }
  const allowedKeys = new Set<string>();
  for (const key of openModelKeys) {
    if (typeof key === 'string' && key.length > 0 && key !== PLUGIN_ENGINE_DEFAULT_MODEL) {
      allowedKeys.add(unifiedModelKeyId(key));
    }
  }
  for (const wire of explicitAcpWires) {
    allowedKeys.add(unifiedModelKeyId(wire));
  }

  const expanded = new Set<string>();
  for (const model of selectablePluginEngineModels(engine)) {
    if (explicitAcpWires.has(model.id) || allowedKeys.has(unifiedModelKeyId(model.id))) {
      expanded.add(model.id);
    }
  }
  return [...expanded].sort();
}
