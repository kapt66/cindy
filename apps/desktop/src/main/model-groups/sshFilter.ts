/**
 * SSH 远程主机智能路由候选过滤(纯 Node，Desktop 与 Node Host 共用)：
 * - 禁止跨 agentDeviceId(SSH 与远程 Agent / 分享供应商互斥)
 * - 禁止订阅直连前缀模型(chatgpt/、xai/ 等本机代理桥接模型)
 * - Codex 仅允许目标 SSH 主机原生 `openai` 订阅目录中存在的模型
 * - Claude Code / Pi 剔除 `isLocalOnlyProviderForAgent` 标为仅本机可用的来源
 */
import {
  isLocalOnlyProviderForAgent,
  isSubscriptionDirectModel,
  CHATGPT_MODEL_PREFIX,
  type AgentKind,
  type ProviderView,
  type RoutingDescriptor,
} from '@cindy/model-providers';
import type { ModelGroupCandidate } from '../../shared/modelGroups.js';
import { remoteCodexProviderAvailability, type RemoteCodexOauthEgressSupport } from '../../shared/remoteCodexAvailability.js';
import { classifyRemoteSessionTransport } from '../maker-host/remote-session-routing.js';

const SSH_CODEX_CACHE_TTL_MS = 15_000;

export function createSshModelGroupSupport(ports: {
  listSshCodexProviders?: (hostId: string) => Promise<ProviderView[]>;
  now?: () => number;
}) {
  const codexCache = new Map<string, { at: number; views: ProviderView[] | null }>();
  const now = ports.now ?? Date.now;

  async function sshCodexViews(hostId: string): Promise<ProviderView[] | null> {
    if (!ports.listSshCodexProviders) return null;
    const cached = codexCache.get(hostId);
    if (cached && now() - cached.at < SSH_CODEX_CACHE_TTL_MS) return cached.views;
    try {
      const views = await ports.listSshCodexProviders(hostId);
      codexCache.set(hostId, { at: now(), views });
      return views;
    } catch {
      codexCache.set(hostId, { at: now(), views: null });
      return null;
    }
  }

  async function sshFilter(
    sshHostId: string,
    candidate: ModelGroupCandidate,
    view: ProviderView | undefined,
  ): Promise<boolean> {
    if (candidate.agentDeviceId) return false;
    if (candidate.agentKind === 'acp') return false;
    if (isSubscriptionDirectModel(candidate.model)) return false;
    if (candidate.agentKind === 'codex') {
      if (candidate.providerId !== 'openai') return false;
      const remoteViews = await sshCodexViews(sshHostId);
      const remoteModels = remoteViews?.[0]?.models.codex;
      // 读不到远端 Codex 目录时拒绝，不把本机 Codex 错路由过去。
      return Boolean(remoteModels?.some((item) => item.id === candidate.model));
    }
    const agent: AgentKind = candidate.agentKind === 'cc' ? 'claude-code' : 'pi';
    if (!view) return false;
    return !isLocalOnlyProviderForAgent(view, agent);
  }

  return { sshFilter, sshCodexViews };
}

export function createSshModelGroupFilter(ports: {
  listSshCodexProviders?: (hostId: string) => Promise<ProviderView[]>;
  now?: () => number;
}) {
  return createSshModelGroupSupport(ports).sshFilter;
}

/** Per-selection route checks. The target's egress capability is read at most once. */
export function createMekaTunnelModelGroupFilter(ports: {
  codexRouting(view: ProviderView, model: string): RoutingDescriptor | null;
  hasCodexApiKey(providerId: string): boolean;
  isProviderUpdating(providerId: string): boolean;
  hasMekaLease(): boolean;
  readCodexEgress(remoteHostId: string): Promise<RemoteCodexOauthEgressSupport>;
  claudeByok(providerId: string, model: string): Promise<boolean>;
  piByok(remoteHostId: string, providerId: string, model: string): Promise<boolean>;
}) {
  return (remoteHostId: string) => {
    const transport = classifyRemoteSessionTransport(remoteHostId);
    let egress: Promise<RemoteCodexOauthEgressSupport> | undefined;
    return async ({ providerId, agentKind, model }: ModelGroupCandidate, view: ProviderView | undefined) => {
      if (transport !== 'psb' && transport !== 'mcpr') return false;
      const subscriptionDirect = isSubscriptionDirectModel(model);
      if (subscriptionDirect && (transport !== 'mcpr' || agentKind !== 'codex'
        || !model.startsWith(CHATGPT_MODEL_PREFIX) || view?.auth?.method !== 'oauth')) return false;
      if (providerId === 'xd') return true;
      if (!view || ports.isProviderUpdating(providerId)) return false;
      if (agentKind === 'codex') {
        const routing = ports.codexRouting(view, model);
        const availability = remoteCodexProviderAvailability({
          providerId,
          provider: routing && view.auth?.method !== 'oauth' ? { ...view, routing: { ...view.routing, codex: routing } } : view,
          model,
          transport,
          endpoint: routing?.upstream,
          hasApiKey: routing?.authStrategy === 'api-key-header' ? ports.hasCodexApiKey(providerId) : undefined,
          oauthEgress: transport === 'mcpr' && view.auth?.method === 'oauth' && (providerId === 'openai' || view.auth.native === 'codex')
            ? await (egress ??= ports.readCodexEgress(remoteHostId))
            : 'unsupported',
        });
        if (!availability.ok) return false;
        if (subscriptionDirect) return availability.kind === 'host-egress';
        if (availability.kind === 'managed-supply') return ports.hasMekaLease();
        return availability.kind !== 'api-key' || !!routing?.upstream;
      }
      if (view.auth?.method !== 'apiKey') return false;
      if (agentKind === 'cc') return ports.claudeByok(providerId, model);
      return agentKind === 'pi' && ports.piByok(remoteHostId, providerId, model);
    };
  };
}
