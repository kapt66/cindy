import { isSharedTaskPeer, parseProviderSharePeer } from '@cindy/device-link';
import { getModel, isModelDisabled, isProviderDisabled, remoteProviderDisableKey, type AgentKind, type ModelDisableOverrides, type ProviderView } from '@cindy/model-providers';
import type { Effort, EngineKind } from '@cindy/maker-core';
import type { MekaAutoReviewModelSelection, MekaAutoReviewSettings } from '../../shared/meka-automation-readiness.js';
import {
  evaluatePsbAutoReviewCandidate, PSB_AUTO_REVIEW_UNAVAILABLE_KEYS,
  type PsbAutoReviewDeviceAvailability, type PsbAutoReviewRouteDecision, type PsbAutoReviewUnavailableReason,
} from '../../shared/mekaAutoReviewRoutePolicy.js';
import { resolveModelGroupCandidateEffort, type ModelGroupRoute } from '../../shared/modelGroups.js';
import {
  isPluginEngineEffort, pluginEngineKeyFromProviderId, type PluginEngineView,
} from '../../shared/pluginEngines.js';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare.js';
import { pickModelGroupCandidate } from '../model-groups/pick.js';
import { isMekaTunnelPluginEngineProviderAllowed } from '../model-groups/sshFilter.js';
import { autoReviewExecutionKey } from './mekaAutoReviewRecovery.js';

export interface ResolvedAutoReviewExecution {
  engine: EngineKind;
  model: string;
  providerId: string;
  reasoningEffort: Effort | undefined;
  fastMode: boolean | 'ultrafast' | undefined;
  agentDeviceId: string | null;
}

export interface AutoReviewRouteReadiness {
  preferredEngine: EngineKind;
  availableEngines: EngineKind[];
  reason?: RouteFailure['reason'];
}

type RouteFailure = Extract<PsbAutoReviewRouteDecision, { ok: false }> |
  { ok: false; reason: 'model-group-missing'; messageKey: 'mekaAutoReview.modelUnavailable' };
type RouteSelection = Omit<MekaAutoReviewModelSelection, 'agentKind' | 'effort'> & {
  agentKind?: EngineKind | 'cc';
  effort?: string;
};
type Admitted = { ok: true; execution: ResolvedAutoReviewExecution; efforts: readonly string[] };
type Assessment = Admitted | RouteFailure;

export class AutoReviewRouteUnavailable extends Error {
  constructor(readonly reason: RouteFailure['reason'], messageKey: string) {
    super(messageKey);
  }
}

interface AdmissionDeps {
  scope(): string | null;
  providers(selections: readonly RouteSelection[], assertCurrent: () => void): readonly ProviderView[] | Promise<readonly ProviderView[]>;
  modelGroup(groupId: string): ModelGroupRoute | null;
  auxiliaryRoutes(): readonly RouteSelection[];
  overrides(): ModelDisableOverrides;
  isDeviceOnline(deviceId: string): boolean | PsbAutoReviewDeviceAvailability | Promise<boolean | PsbAutoReviewDeviceAvailability>;
  localEngines(): readonly PluginEngineView[];
  remoteEngines(deviceId: string, assertCurrent: () => void): Promise<readonly PluginEngineView[]>;
  remoteProviders?(deviceId: string, assertCurrent: () => void): Promise<readonly ProviderView[]>;
  remoteCodexExecServerSupported?(): boolean | Promise<boolean>;
  hasApiKey(providerId: string, agent: AgentKind): boolean;
  hasGatewayKey(): boolean;
}

function denied(reason: PsbAutoReviewUnavailableReason): RouteFailure {
  return { ok: false, reason, messageKey: PSB_AUTO_REVIEW_UNAVAILABLE_KEYS[reason] };
}

function modelEngine(value: RouteSelection['agentKind']): EngineKind | undefined {
  return value === 'cc' ? 'claude-code' : value;
}

function selectedEffort(value: string | undefined, efforts: readonly string[], unknown = false): Effort | undefined {
  return isPluginEngineEffort(value) && (unknown || efforts.includes(value)) ? value : undefined;
}

export function createMekaAutoReviewRouteAdmission(deps: AdmissionDeps) {
  async function evaluate(config: RouteSelection = {}, signal?: AbortSignal, avoid?: ReadonlySet<string>) {
    const scope = deps.scope();
    const assertCurrent = () => {
      signal?.throwIfAborted();
      if (scope === null || scope !== deps.scope()) throw new Error('Auto-review account changed');
    };
    assertCurrent();
    const route = config.modelGroup ? deps.modelGroup(config.modelGroup) : null;
    if (config.modelGroup && !route) {
      return { selection: { ok: false, reason: 'model-group-missing', messageKey: 'mekaAutoReview.modelUnavailable' } satisfies RouteFailure,
        availableEngines: [] };
    }
    const explicit = Boolean(config.agentKind || config.providerId || config.model || config.agentDeviceId);
    const candidates = route ? route.candidates.filter(candidate => !candidate.off)
      : explicit ? [config] : deps.auxiliaryRoutes();
    const providers = await deps.providers(candidates, assertCurrent);
    assertCurrent();
    const overrides = deps.overrides();
    const deviceEngines = new Map<string, Promise<readonly PluginEngineView[]>>();
    const deviceProviders = new Map<string, Promise<readonly ProviderView[]>>();
    const isDisabled = (providerId: string, model: string, deviceId?: string | null) => {
      if (isProviderShareAgentDeviceId(deviceId)) return false;
      const key = deviceId ? remoteProviderDisableKey(deviceId, providerId) : providerId;
      return isProviderDisabled(overrides, key) || isModelDisabled(overrides, key, model);
    };

    const normalizeDeviceAvailability = (
      value: boolean | PsbAutoReviewDeviceAvailability,
    ): PsbAutoReviewDeviceAvailability => (typeof value === 'boolean' ? (value ? 'online' : 'offline') : value);

    async function assess(selection: RouteSelection): Promise<Assessment> {
      assertCurrent();
      const engine = modelEngine(selection.agentKind);
      const providerId = selection.providerId;
      const agentDeviceId = selection.agentDeviceId ?? null;
      const model = selection.model;
      if (!engine || !providerId || !model) return denied('model-unavailable');
      if (engine !== 'acp') {
        if (agentDeviceId) {
          if (isSharedTaskPeer(agentDeviceId) || parseProviderSharePeer(agentDeviceId)) {
            return denied('provider-unsupported');
          }
          if (engine === 'codex') {
            const supported = deps.remoteCodexExecServerSupported
              ? await deps.remoteCodexExecServerSupported()
              : true;
            assertCurrent();
            if (!supported) return denied('remote-builtin-engine');
          }
          const initialAvailability = normalizeDeviceAvailability(await deps.isDeviceOnline(agentDeviceId));
          assertCurrent();
          if (initialAvailability === 'unavailable') return denied('provider-unavailable');
          if (initialAvailability === 'offline') return denied('device-offline');
          if (isDisabled(providerId, model, agentDeviceId)) return denied('model-unavailable');
          if (!deviceProviders.has(agentDeviceId)) {
            deviceProviders.set(
              agentDeviceId,
              deps.remoteProviders
                ? deps.remoteProviders(agentDeviceId, assertCurrent).catch(() => [])
                : Promise.resolve([]),
            );
          }
          const remoteList = await deviceProviders.get(agentDeviceId);
          assertCurrent();
          const availability = normalizeDeviceAvailability(await deps.isDeviceOnline(agentDeviceId));
          assertCurrent();
          if (availability === 'unavailable') return denied('provider-unavailable');
          if (availability === 'offline') return denied('device-offline');
          const remoteProvider = remoteList?.find(item => item.id === providerId);
          const decision = evaluatePsbAutoReviewCandidate({
            agentKind: engine,
            providerId,
            provider: remoteProvider,
            model,
            agentDeviceId,
            deviceOnline: true,
            ...(isProviderShareAgentDeviceId(agentDeviceId) ? { shareAvailability: availability } : {}),
          });
          if (!decision.ok) return decision;
          const row = remoteProvider && getModel(remoteProvider, model, engine);
          if (!row || isDisabled(providerId, model, agentDeviceId)) return denied('model-unavailable');
          return {
            ok: true,
            efforts: row.efforts ?? [],
            execution: {
              engine,
              model,
              providerId,
              agentDeviceId,
              reasoningEffort: selectedEffort(selection.effort, row.efforts ?? [], row.effortsUnknown === true),
              fastMode: selection.fastMode,
            },
          };
        }
        const provider = providers.find(item => item.id === providerId);
        const decision = evaluatePsbAutoReviewCandidate({
          agentKind: engine, providerId, provider, model, agentDeviceId,
          hasApiKey: deps.hasApiKey(providerId, engine), hasGatewayKey: deps.hasGatewayKey(),
        });
        if (!decision.ok) return decision;
        const row = provider && getModel(provider, model, engine);
        if (!row || isDisabled(providerId, model)) return denied('model-unavailable');
        return { ok: true, efforts: row.efforts ?? [], execution: {
          engine, model, providerId, agentDeviceId,
          reasoningEffort: selectedEffort(selection.effort, row.efforts ?? [], row.effortsUnknown === true),
          fastMode: selection.fastMode,
        } };
      }
      if (agentDeviceId && (isSharedTaskPeer(agentDeviceId) || parseProviderSharePeer(agentDeviceId))) {
        return denied('provider-unsupported');
      }
      const key = pluginEngineKeyFromProviderId(providerId);
      if (key && !isMekaTunnelPluginEngineProviderAllowed(providerId)) return denied('provider-unsupported');
      if (agentDeviceId) {
        const initialAvailability = normalizeDeviceAvailability(await deps.isDeviceOnline(agentDeviceId));
        assertCurrent();
        if (initialAvailability === 'unavailable') return denied('engine-unavailable');
        if (initialAvailability === 'offline') return denied('device-offline');
      }
      if (!key || isDisabled(providerId, model, agentDeviceId)) return denied('engine-unavailable');
      if (agentDeviceId && !deviceEngines.has(agentDeviceId)) {
        deviceEngines.set(agentDeviceId, deps.remoteEngines(agentDeviceId, assertCurrent).catch(() => []));
      }
      const engines = agentDeviceId ? await deviceEngines.get(agentDeviceId) : deps.localEngines();
      assertCurrent();
      const availability = agentDeviceId ? normalizeDeviceAvailability(await deps.isDeviceOnline(agentDeviceId)) : 'online';
      assertCurrent();
      if (availability === 'unavailable') return denied('engine-unavailable');
      if (availability === 'offline') return denied('device-offline');
      const deviceOnline = agentDeviceId ? true : undefined;
      const view = engines?.find(item => item.key === key);
      if (!view || isDisabled(view.providerId, model, agentDeviceId)) return denied('engine-unavailable');
      if (view.disabledModels?.some(item => item.id === model)) return denied('model-unavailable');
      const efforts = view.models.find(item => item.id === model)?.efforts ?? [];
      const decision = evaluatePsbAutoReviewCandidate({ agentKind: engine, providerId, model, agentDeviceId,
        deviceOnline, pluginEngine: view });
      if (!decision.ok) return decision;
      return { ok: true, efforts, execution: { engine, model, providerId, agentDeviceId,
        reasoningEffort: selectedEffort(selection.effort, efforts) ?? selectedEffort(view.modelEfforts?.[model], efforts),
        fastMode: false,
      } };
    }

    if (route) {
      const results = await Promise.all(route.candidates.map(candidate => candidate.off ? denied('model-unavailable') : assess(candidate)));
      assertCurrent();
      const available = results.filter((result): result is Admitted => result.ok);
      const hasAlternative = available.some(result => !avoid?.has(autoReviewExecutionKey(result.execution)));
      const { index } = pickModelGroupCandidate(route, results.map((result, i) => ({
        available: result.ok && (!hasAlternative || !avoid?.has(autoReviewExecutionKey(result.execution))),
        modelName: route.candidates[i].model, sourceName: route.candidates[i].providerId, windows: null,
      })), { now: Date.now() });
      const picked = index === null ? undefined : results[index];
      if (!picked?.ok || index === null) return { selection: results.find((result): result is RouteFailure => !result.ok)
        ?? denied('model-unavailable'), availableEngines: [] };
      const reasoningEffort = selectedEffort(resolveModelGroupCandidateEffort(route, route.candidates[index], picked.efforts), picked.efforts)
        ?? picked.execution.reasoningEffort;
      return { selection: { ...picked, execution: { ...picked.execution, reasoningEffort } },
        availableEngines: [...new Set(available.map(result => result.execution.engine))] };
    }

    if (explicit) {
      const selection = await assess(config);
      assertCurrent();
      return { selection, availableEngines: selection.ok ? [selection.execution.engine] : [] };
    }

    const results = await Promise.all(candidates.map(assess));
    assertCurrent();
    const available = results.filter((result): result is Admitted => result.ok);
    return { selection: available[0] ?? results[0] ?? denied('model-unavailable'),
      availableEngines: [...new Set(available.map(result => result.execution.engine))] };
  }

  return {
    async validateAutoReviewModelSelection(config: MekaAutoReviewModelSelection) {
      return (await evaluate(config)).selection;
    },
    async resolveAutoReviewExecution(settings: MekaAutoReviewSettings, signal: AbortSignal, avoid?: ReadonlySet<string>): Promise<ResolvedAutoReviewExecution> {
      const { selection } = await evaluate(settings.modelSelection, signal, avoid);
      if (!selection.ok) throw new AutoReviewRouteUnavailable(selection.reason, selection.messageKey);
      return selection.execution;
    },
    async evaluateAutoReviewReadiness(settings: MekaAutoReviewSettings, signal?: AbortSignal): Promise<AutoReviewRouteReadiness> {
      const { selection, availableEngines } = await evaluate(settings.modelSelection, signal);
      return { preferredEngine: selection.ok ? selection.execution.engine
        : modelEngine(settings.modelSelection?.agentKind) ?? settings.preferredEngine, availableEngines,
        ...(!selection.ok && { reason: selection.reason }) };
    },
  };
}

