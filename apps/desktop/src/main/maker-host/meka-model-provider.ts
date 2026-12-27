import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ServerResponse } from 'node:http';
import type { RequestTransform, RoutingDecision } from '@cindy/anthropic-compat-proxy';
import {
  clampEffortToSupported, defaultEffortForCapabilities, DEFAULT_CUSTOM_CONTEXT_WINDOW, findBaseModel,
  type CatalogModel, type DiscoveredModel, type Effort, type ModelRegistry, type Provider,
} from '@cindy/model-providers';
import { mekaBearerHttpFailure, mekaCancelResponse, mekaObject, parseMekaHttpsUrl } from '../meka-psb/mekaPsbModelAccess.js';
import {
  MEKA_MODEL_SUPPLY_SOURCE_ID, MEKA_MODEL_SUPPLY_WIRE_PROTOCOL,
  type MekaModelSupplyService,
} from './meka-model-supply.js';

type MekaProviderSupply = Pick<MekaModelSupplyService, 'readSnapshot' | 'readCredentials' | 'readCredentialSignal' | 'rejectMekaCredential'>;
export type MekaManagedUnavailableReason = 'identity-not-linked' | 'forbidden' | 'unauthorized' | 'unavailable';

let mekaSupplyReader: (() => MekaProviderSupply) | undefined;
let mekaProviderHubConnectedReader: (() => boolean) | undefined;
let mekaSub2ApiCatalogIncluded = true;
const mekaManagedProviders = new WeakMap<Provider, { connected: boolean; unavailableReason?: MekaManagedUnavailableReason }>();

export function setMekaManagedSupplyReader(reader: (() => MekaProviderSupply) | undefined): void {
  mekaSupplyReader = reader;
}

export function setMekaProviderHubCatalogConnectedReader(reader: (() => boolean) | undefined): void {
  mekaProviderHubConnectedReader = reader;
}

export function setMekaSub2ApiCatalogIncluded(included: boolean): void {
  mekaSub2ApiCatalogIncluded = included;
}

export function isMekaSub2ApiCatalogIncluded(): boolean {
  return mekaSub2ApiCatalogIncluded;
}

export function getMekaManagedSupply(): MekaProviderSupply | undefined {
  return mekaSupplyReader?.();
}

export function isMekaManagedProvider(provider: Provider | undefined): boolean {
  return provider !== undefined && mekaManagedProviders.has(provider);
}

export function isMekaManagedProviderConnected(provider: Provider): boolean {
  return mekaManagedProviders.get(provider)?.connected === true;
}

export function getMekaManagedProviderUnavailableReason(provider: Provider): MekaManagedUnavailableReason | undefined {
  return mekaManagedProviders.get(provider)?.unavailableReason;
}

export function mekaEffortMetadata(model: DiscoveredModel, registry: ModelRegistry | undefined) {
  const discovered = model.discoveredMetadata;
  const exactDefaults = findBaseModel(registry, model.id)?.defaults;
  const declaredEfforts = discovered?.efforts ?? exactDefaults?.efforts;
  const efforts = [...(declaredEfforts ?? [])];
  const intended = discovered?.defaultEffort !== undefined ? discovered.defaultEffort : exactDefaults?.defaultEffort;
  const defaultEffort = efforts.length && intended !== null
    ? intended === undefined ? defaultEffortForCapabilities(efforts) : clampEffortToSupported(intended, efforts) as Effort
    : null;
  return { efforts, effortsUnknown: declaredEfforts === undefined, defaultEffort };
}

function mekaResponsesModels(snapshot: ReturnType<MekaProviderSupply['readSnapshot']>, registry: ModelRegistry | undefined): CatalogModel[] {
  if (snapshot.state !== 'ready') return [];
  return snapshot.models.map(model => {
    const metadata = model.discoveredMetadata;
    return {
      id: model.id, name: model.name, opaqueModelId: true, mode: 'chat',
      ...(metadata?.nativeApi !== undefined ? { nativeApi: metadata.nativeApi } : {}),
      discoveredMetadata: metadata,
      contextWindow: model.contextWindow ?? DEFAULT_CUSTOM_CONTEXT_WINDOW,
      ...(model.contextWindow !== undefined ? { contextWindowVerified: true } : {}),
      ...mekaEffortMetadata(model, registry),
    } satisfies CatalogModel;
  });
}

export function buildMekaManagedProvider(
  supply: MekaProviderSupply,
  registry?: ModelRegistry,
  options?: { hubConnected?: boolean; includeSub2ApiModels?: boolean },
): Provider {
  const includeSub2ApiModels = options?.includeSub2ApiModels !== false;
  const snapshot = includeSub2ApiModels ? supply.readSnapshot() : null;
  const models = snapshot ? mekaResponsesModels(snapshot, registry) : [];
  const provider: Provider = {
    id: MEKA_MODEL_SUPPLY_SOURCE_ID,
    name: 'Cindy Meka',
    source: 'builtin',
    agents: ['codex'],
    auth: { method: 'managed' },
    routing: { codex: { upstream: '', authStrategy: 'api-key-header', wireProtocol: MEKA_MODEL_SUPPLY_WIRE_PROTOCOL } },
    models: { codex: models },
  };
  const hubConnected = options?.hubConnected ?? (mekaProviderHubConnectedReader?.() === true);
  const connected = includeSub2ApiModels
    ? (snapshot?.state === 'ready' || snapshot?.state === 'empty' || hubConnected)
    : hubConnected;
  const unavailableReason: MekaManagedUnavailableReason | undefined =
    !includeSub2ApiModels || connected || snapshot?.state !== 'unavailable'
      ? undefined
      : snapshot.reason === 'identity-not-linked' || snapshot.reason === 'forbidden' || snapshot.reason === 'unauthorized'
        ? snapshot.reason
        : 'unavailable';
  mekaManagedProviders.set(provider, { connected, ...(unavailableReason ? { unavailableReason } : {}) });
  return provider;
}

function mekaRespond(res: ServerResponse, status: number, code: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error: { code } }));
}

export function mekaResponsesBaseUrl(baseUrl: string): URL | null {
  const base = parseMekaHttpsUrl(baseUrl);
  if (!base) return null;
  const basePath = base.pathname.replace(/\/+$/, '');
  const prefix = /(?:\/v\d+|\/backend-api\/codex)$/i.test(basePath) ? basePath : basePath + '/v1';
  base.pathname = prefix;
  return base;
}

export function buildMekaLocalCodexDecision(
  supply: MekaProviderSupply,
  model: string,
  isCurrent: () => boolean,
  fetcher: typeof fetch = globalThis.fetch,
  prepare?: RequestTransform,
  readMekaRegistry?: () => ModelRegistry | undefined,
): RoutingDecision {
  const lease = supply.readCredentialSignal();
  return {
    localHandler: async ({ parsedBody, ctx, res }) => {
      const path = ctx.url.split('?', 1)[0];
      const mekaSnapshot = supply.readSnapshot();
      if (!isCurrent() || !lease || lease.aborted || (mekaSnapshot.state !== 'ready' && mekaSnapshot.state !== 'empty')) {
        return mekaRespond(res, 503, 'meka_model_connection_unavailable');
      }
      const mekaModels = mekaSnapshot.state === 'ready' ? mekaSnapshot.models : [];
      if (ctx.method === 'GET' && (path === '/models' || path === '/v1/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ object: 'list', data: mekaModels.map(item => ({ id: item.id, object: 'model' })) }));
        return;
      }
      const body = mekaObject(parsedBody);
      if (ctx.method !== 'POST' || (path !== '/responses' && path !== '/v1/responses') ||
        !body || body.model !== model || !mekaModels.some(item => item.id === model)) {
        return mekaRespond(res, 403, 'meka_model_route_unsupported');
      }
      const credentials = supply.readCredentials();
      const endpoint = credentials && mekaResponsesBaseUrl(credentials.baseUrl);
      if (!endpoint || !credentials || lease.aborted || !isCurrent()) {
        return mekaRespond(res, 503, 'meka_model_connection_unavailable');
      }
      endpoint.pathname += '/responses';
      const disconnected = new AbortController();
      const abortOnClose = () => disconnected.abort();
      res.once('close', abortOnClose);
      const signal = AbortSignal.any([lease, disconnected.signal]);
      try {
        const prepared = mekaObject(await prepare?.(body, ctx) ?? body);
        if (signal.aborted || supply.readCredentialSignal() !== lease || !isCurrent() || prepared?.model !== model) {
          if (!res.destroyed) mekaRespond(res, 503, 'meka_model_connection_unavailable');
          return;
        }
        const mekaCurrentSnapshot = supply.readSnapshot();
        const mekaCurrentModel = mekaCurrentSnapshot.state === 'ready'
          ? mekaCurrentSnapshot.models.find(item => item.id === model) : undefined;
        if (!mekaCurrentModel) {
          if (!res.destroyed) mekaRespond(res, 403, 'meka_model_route_unsupported');
          return;
        }
        let outbound = prepared;
        const reasoning = mekaObject(prepared.reasoning);
        if (reasoning && Object.hasOwn(reasoning, 'effort') &&
            !mekaEffortMetadata(mekaCurrentModel, readMekaRegistry?.()).efforts.some(effort => effort === reasoning.effort)) {
          const { effort: _unsupported, ...rest } = reasoning;
          outbound = { ...prepared };
          if (Object.keys(rest).length) outbound.reasoning = rest;
          else delete outbound.reasoning;
        }
        const reply = await fetcher(endpoint, {
          method: 'POST', body: JSON.stringify(outbound), signal,
          redirect: 'manual', credentials: 'omit', cache: 'no-store',
          headers: {
            Authorization: 'Bearer ' + credentials.apiKey,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
          },
        });
        const mekaFailure = mekaBearerHttpFailure(reply, endpoint);
        const leaseCurrent = supply.readCredentialSignal() === lease;
        if (leaseCurrent && !signal.aborted && isCurrent() && mekaFailure === 'unauthorized') {
          supply.rejectMekaCredential(lease);
        }
        if (!leaseCurrent || signal.aborted || !isCurrent() || mekaFailure || !reply.body) {
          mekaCancelResponse(reply);
          if (!res.destroyed) mekaRespond(res, 502, 'meka_model_upstream_unavailable');
          return;
        }
        const contentType = reply.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase();
        if (contentType !== 'text/event-stream' && contentType !== 'application/json') {
          mekaCancelResponse(reply);
          return mekaRespond(res, 502, 'meka_model_upstream_unavailable');
        }
        res.writeHead(reply.status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
        await pipeline(Readable.fromWeb(reply.body as unknown as import('node:stream/web').ReadableStream), res, { signal });
      } catch {
        if (!res.destroyed) {
          if (res.headersSent) res.destroy();
          else mekaRespond(res, 502, 'meka_model_upstream_unavailable');
        }
      } finally {
        res.removeListener('close', abortOnClose);
      }
    },
  };
}
