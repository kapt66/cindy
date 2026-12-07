import {
  connectedProvidersForAgent,
  effectiveSourceIdForModel,
  getModel,
  isOpenAiSubscriptionProvider,
  type AgentKind,
  type ProviderView,
} from '@cindy/model-providers';
import { deriveModelsFromProviders, filterChatBridgedCodexProviders } from '@/lib/providerModels';
import { asSshRemoteHostId, type SshRemoteHostId } from '@/lib/remoteCodexModelHost';
import { extractIpcError } from '@/utils/ipcError';
import { classifySshCodexReadinessError, sshCodexReadinessErrorKeys } from '@/lib/sshCodexCatalog';
import type { Effort } from '@/lib/userPreferences.types';
import { isSubscriptionDirectModel } from '../../../shared/subscriptionModels';
import { resolveNewMakerDraftEffort } from './newMakerDraftModelPrefs';

export const sshModelSelectionErrorKeys = {
  'catalog-loading': 'settings.remote.startSession.modelCatalogLoading',
  'catalog-error': 'settings.remote.startSession.modelCatalogFailed',
  ...sshCodexReadinessErrorKeys,
  'no-route': 'settings.remote.startSession.noCompatibleModel',
  'unsupported-codex-source': 'settings.remote.startSession.unsupportedCodexSource',
} as const;

/** Preserve a local creation failure across the remote-folder dialog callback. */
export class SshModelSelectionError extends Error {
  constructor(readonly reason: keyof typeof sshModelSelectionErrorKeys) {
    super(reason);
    this.name = 'SshModelSelectionError';
  }
}

/**
 * Resolve new SSH Codex tasks from the execution host, never the controller login.
 *
 * `hostId` 既接受 brand 过的 {@link SshRemoteHostId}（草稿页已经过 transport 分类的入口），
 * 也接受普通字符串（设置页 / 旧调用点）：函数内部**统一**过一次 `asSshRemoteHostId`，
 * `mcpr:` / `psb:` 隧道身份因此永远不会触发「按主机读远端 Codex 清单」——它们的模型面就是
 * 本机 AI Gateway 目录，喂给 SSH 探针只会得到 `SSH_EXEC_FAILED` 并被渲染成假告警。
 * 判据只有一份（`lib/remoteCodexModelHost.ts`），不在这里手写前缀。
 */
export async function loadSshSessionModelSelection(
  hostId: SshRemoteHostId | string, args: Parameters<typeof resolveSshSessionModelSelection>[0] = {
    agentKind: 'codex', providers: [], loading: false, loadFailed: false,
  },
): Promise<ReturnType<typeof resolveSshSessionModelSelection>> {
  if (args.agentKind !== 'codex') return resolveSshSessionModelSelection(args);
  const sshHostId = asSshRemoteHostId(hostId);
  if (sshHostId === null) return resolveSshSessionModelSelection(args);
  try {
    const providers = await window.electronAPI.remoteSsh.listCodexModels(sshHostId);
    return resolveSshSessionModelSelection({
      ...args, providers, loading: false, loadFailed: false,
      // Callers carry controller draft preferences, not a choice for this host.
      // The remote projection puts its default first and supplies its own effort.
      preferred: undefined,
      getPresetEffort: undefined, getPresetFast: undefined,
    });
  } catch (error) {
    const readinessError = classifySshCodexReadinessError(error);
    if (readinessError) return { ok: false, reason: readinessError };
    return { ok: false, reason: extractIpcError(error)?.code === 'PRECONDITION_FAILED' ? 'catalog-loading' : 'catalog-error' };
  }
}

/** Resolve catalog models within the SSH adapter's implemented routing boundary.
 * Codex uses the remote default login: controller gateway/custom/account routes
 * are not forwarded by maker-host, and thread/start sends the model unchanged.
 * This does not discover remote credentials or prove remote network connectivity. */
export function resolveSshSessionModelSelection(args: {
  providers: ProviderView[];
  loading: boolean;
  loadFailed: boolean;
  agentKind: AgentKind;
  preferred?: { model: string; providerId?: string | null; effort?: Effort; fastMode: boolean | 'ultrafast' };
  getPresetEffort?: (agent: AgentKind, providerId: string, model: string) => Effort | undefined;
  getPresetFast?: (agent: AgentKind, providerId: string, model: string) => boolean | undefined;
}):
  | { ok: false; reason: keyof typeof sshModelSelectionErrorKeys }
  | { ok: true; model: string; providerId: string; effort: Effort | null; fastMode: boolean | 'ultrafast' } {
  if (args.loadFailed) return { ok: false, reason: 'catalog-error' };
  if (args.loading) return { ok: false, reason: 'catalog-loading' };
  const { agentKind, preferred } = args;
  // Do not silently move an explicitly selected connection to another account.
  if (agentKind === 'codex' && preferred?.providerId && preferred.providerId !== 'openai') {
    return { ok: false, reason: 'unsupported-codex-source' };
  }
  const routeProviders =
    agentKind === 'codex'
      ? args.providers.filter(
          (provider) => provider.id === 'openai' && isOpenAiSubscriptionProvider(provider),
        )
      : args.providers;
  if (agentKind === 'codex' && routeProviders.length === 0) {
    return { ok: false, reason: 'unsupported-codex-source' };
  }
  const providers = filterChatBridgedCodexProviders(
    connectedProvidersForAgent(routeProviders, agentKind),
    agentKind,
    true,
  ).filter((provider) => !provider.modelDiscoveryFailure);
  const models = deriveModelsFromProviders(providers, agentKind, {
    admissionFiltered: true,
  }).filter((model) => !isSubscriptionDirectModel(model.id));
  const model = preferred && models.some((candidate) => candidate.id === preferred.model)
    ? preferred.model
    : models[0]?.id;
  if (!model) return { ok: false, reason: 'no-route' };

  // A stale preference may be replaced only while creating a new task. Pin the
  // selected source so runtime defaults cannot return to a local-only account.
  const providerId =
    effectiveSourceIdForModel(providers, preferred?.providerId, model, agentKind) ??
    effectiveSourceIdForModel(providers, null, model, agentKind);
  const provider = providers.find((candidate) => candidate.id === providerId);
  const descriptor = provider && getModel(provider, model, agentKind);
  if (!providerId || !descriptor) return { ok: false, reason: 'no-route' };
  return {
    ok: true,
    model,
    providerId,
    effort: resolveNewMakerDraftEffort({
      currentEffort: preferred?.effort ?? descriptor.defaultEffort ?? descriptor.efforts[0] ?? 'medium',
      presetEffort: args.getPresetEffort?.(agentKind, providerId, model),
      efforts: descriptor.efforts,
      defaultEffort: descriptor.defaultEffort,
      effortsUnknown: descriptor.effortsUnknown === true,
    }),
    fastMode:
      descriptor.supportsFastMode === true &&
      (args.getPresetFast?.(agentKind, providerId, model) ?? preferred?.fastMode ?? false),
  };
}
