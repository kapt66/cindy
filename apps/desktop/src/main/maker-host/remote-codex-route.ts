import { createHash } from 'node:crypto';

import type { ProviderView } from '@cindy/model-providers';
import type { RemoteCodexRouteHandle, RemoteCodexRouteInput } from '@cindy/maker-core';
import { isMekaRemoteLocalProviderUrl, isModelDisabled, isProviderDisabled } from '@cindy/model-providers';

import {
  parsePsbRemoteHostId,
  psbSessionNeedsRebind,
  psbWorkspaceWritable,
  type PsbSessionStatusResult,
} from '../../shared/psb-remote-workspace.js';
import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { isDeviceLinkInvoke } from '../device-link/invoke-context.js';
import { findMekaAutoReviewWorkspaceBinding } from '../meka-psb/mekaAutoReviewWorkspaceBinding.js';
import { mekaObject } from '../meka-psb/mekaPsbModelAccess.js';
import { getMekaRouterService } from '../meka-settings/ipc.js';
import { remoteCodexProviderAvailability } from '../../shared/remoteCodexAvailability.js';
import type {
  RemoteCodexOauthEgressSupport,
  RemoteCodexProviderUnavailableReason,
} from '../../shared/remoteCodexAvailability.js';
import { getActiveCatalog } from './active-catalog.js';
import { readClaudeApiKey } from './auth-adapters.js';
import { buildCodexGatewayBaseUrl, CODEX_OAUTH_UPSTREAM } from './codex-gateway-config.desktop.js';
import { readModelDisableOverrides } from './model-disable-store.js';
import {
  getProviderRouteCredentialRevision,
  hasCustomProviderKey,
  inferProviderIdForModel,
  isProviderRouteMutationInProgress,
  resolveProviderRouteDecision,
} from './provider-route.js';
import { classifyRemoteSessionTransport } from './remote-session-routing.js';
import { getMekaManagedSupply, isMekaManagedProvider, mekaEffortMetadata, mekaResponsesBaseUrl } from './meka-model-provider.js';
import { MEKA_MODEL_SUPPLY_SOURCE_ID } from './meka-model-supply.js';
import { getPsbSessionStatusStore } from './psb-session-status.js';

const CODEX_AGENT = 'codex' as const;

const MAX_ROUTE_MATERIALS = 256;

export interface RemoteCodexRouteMaterial {
  routeKey: string;
  credentialMode: 'gateway-key' | 'provider-oauth';
  authKind: 'gateway-key' | 'api-key' | 'host-egress';
  endpoint: string;
  apiKey?: string;
  httpHeaders?: Record<string, string>;
  envHeaders?: Record<string, string>;
  envValues?: Record<string, string>;
  egress?: {
    providerId: string;
    model: string;
    upstream: string;
    remoteHostId: string;
    sessionId: string;
    ownerScope: string;
    credentialRevision: number;
  };
  mekaLease?: {
    remoteHostId: string;
    transport: 'psb' | 'mcpr';
    signal: AbortSignal;
    assertWrite(line?: string): void;
  };
}

const routeMaterials = new Map<string, RemoteCodexRouteMaterial>();
const mekaLeaseRevisions = new WeakMap<AbortSignal, number>();
let mekaNextLeaseRevision = 0;

export function resetRemoteCodexRouteCacheForTests(): void {
  routeMaterials.clear();
}

export async function resolveRemoteCodexRoute(
  input: RemoteCodexRouteInput,
): Promise<RemoteCodexRouteHandle | null> {
  const transport = classifyRemoteSessionTransport(input.remoteHostId);
  const providerId = input.providerId?.trim() || null;
  if (transport !== 'local' && providerId && mekaManagedRouteSelected(providerId)) {
    if (transport !== 'psb' && transport !== 'mcpr') {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `requires a PSB or MCPRouter transport (got "${transport}"); switch to a supported remote workspace or pick another model provider`);
    }
    const material = transport === 'psb'
      ? await materializeMekaPsbRoute(input)
      : await materializeMekaMcprRoute(input);
    rememberRouteMaterial(material);
    return { routeKey: material.routeKey, credentialMode: material.credentialMode, mekaExactModel: true };
  }
  if (transport !== 'psb' && transport !== 'mcpr') return null;

  const resolvedProviderId = providerId || inferProviderIdForModel(input.model, CODEX_AGENT);
  if (resolvedProviderId && mekaManagedRouteSelected(resolvedProviderId)) {
    throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `was inferred implicitly for "${transport}"; select ${MEKA_MODEL_SUPPLY_SOURCE_ID} explicitly in the model picker`);
  }
  const material =
    resolvedProviderId === null || resolvedProviderId === 'xd'
      ? materializeGatewayRoute()
      : await materializeProviderRoute(input, resolvedProviderId);

  rememberRouteMaterial(material);
  return { routeKey: material.routeKey, credentialMode: material.credentialMode };
}

export function readRemoteCodexRouteMaterial(
  handle: RemoteCodexRouteHandle,
  remoteHostId?: string,
): RemoteCodexRouteMaterial {
  const material = routeMaterials.get(handle.routeKey);
  if (!material) {
    throw new Error(
      `[REMOTE_CODEX_ROUTE_NOT_MATERIALIZED] remote Codex route material "${handle.routeKey}" is not available in this host process; start the remote task again`,
    );
  }
  if (material.credentialMode !== handle.credentialMode) {
    throw new Error(
      `[REMOTE_CODEX_ROUTE_NOT_MATERIALIZED] remote Codex route material "${handle.routeKey}" has a different credential mode; start the remote task again`,
    );
  }
  if (material.mekaLease) {
    if (remoteHostId !== material.mekaLease.remoteHostId || handle.mekaExactModel !== true) {
      throw providerUnsupported(
        MEKA_MODEL_SUPPLY_SOURCE_ID,
        handle.mekaExactModel !== true
          ? 'route handle is missing explicit Meka exact-model binding; retry sending'
          : `route material is bound to remoteHostId "${material.mekaLease.remoteHostId}", not requested "${remoteHostId ?? ''}"; reopen or retry the task`,
      );
    }
    material.mekaLease.assertWrite();
  }
  routeMaterials.delete(material.routeKey);
  routeMaterials.set(material.routeKey, material);
  return material;
}

export function mekaManagedRouteSelected(providerId: string): boolean {
  return providerId === MEKA_MODEL_SUPPLY_SOURCE_ID &&
    isMekaManagedProvider(getActiveCatalog().providers.find(provider => provider.id === providerId));
}

function mekaRouteTransient(reason: string): Error {
  return providerUpdating(MEKA_MODEL_SUPPLY_SOURCE_ID, reason);
}

function currentMekaLease(): {
  supply: NonNullable<ReturnType<typeof getMekaManagedSupply>>;
  signal: AbortSignal;
  ownerScope: string;
} {
  const supply = getMekaManagedSupply();
  const signal = supply?.readCredentialSignal();
  if (!supply || !signal) throw mekaRouteTransient('has no current credential lease');
  if (signal.aborted) throw mekaRouteTransient('credential lease is being renewed');
  if (isAppSessionBoundaryPending()) throw mekaRouteTransient('is changing the signed-in session');
  return { supply, signal, ownerScope: activeOwnerScopeKey() };
}

function createMekaRouteGuard(
  input: RemoteCodexRouteInput,
  lease: ReturnType<typeof currentMekaLease>,
  transport: 'psb' | 'mcpr',
): (effort?: unknown) => void {
  return (effort?: unknown) => {
    if (isDeviceLinkInvoke()) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `cannot bind a ${transport.toUpperCase()} Codex route from a device-link remote invoke; send from the desktop host directly`);
    }
    if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== lease.ownerScope) {
      throw mekaRouteTransient('owner session changed');
    }
    if (lease.signal.aborted || getMekaManagedSupply() !== lease.supply ||
        lease.supply.readCredentialSignal() !== lease.signal || !mekaManagedRouteSelected(MEKA_MODEL_SUPPLY_SOURCE_ID)) {
      throw mekaRouteTransient('is reconnecting or its credential lease changed');
    }
    const snapshot = lease.supply.readSnapshot();
    if (snapshot.state !== 'ready') throw mekaRouteTransient('is still connecting');
    const model = snapshot.models.find(candidate => candidate.id === input.model);
    const access = readModelDisableOverrides();
    if (!model || isProviderDisabled(access, MEKA_MODEL_SUPPLY_SOURCE_ID) ||
        isModelDisabled(access, MEKA_MODEL_SUPPLY_SOURCE_ID, input.model)) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'does not offer the selected Codex model');
    }
    const { efforts, effortsUnknown } = mekaEffortMetadata(model, getActiveCatalog().modelRegistry);
    if (effort != null && effort !== '' && !effortsUnknown && !efforts.some(value => value === effort)) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'does not offer the selected reasoning effort');
    }
  };
}

function mekaRouteEndpoint(credentials: { baseUrl: string }, transport: 'psb' | 'mcpr'): URL {
  const endpoint = mekaResponsesBaseUrl(credentials.baseUrl);
  const hostname = endpoint?.hostname.replace(/\.+$/, '') ?? '';
  if (!endpoint || !hostname || hostname === 'localhost' || hostname.endsWith('.localhost') ||
      hostname === '0.0.0.0' || hostname === '[::]' ||
      hostname.startsWith('[::ffff:') || isMekaRemoteLocalProviderUrl(`https://${hostname}/`)) {
    const hostLabel = endpoint ? `${endpoint.protocol}//${endpoint.hostname}` : 'invalid URL';
    throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `configured endpoint "${hostLabel}" is unreachable from a ${transport.toUpperCase()} remote machine (must be non-loopback HTTPS)`);
  }
  return endpoint;
}

function mekaLeaseRevision(signal: AbortSignal): number {
  let revision = mekaLeaseRevisions.get(signal);
  if (revision === undefined) {
    revision = ++mekaNextLeaseRevision;
    mekaLeaseRevisions.set(signal, revision);
  }
  return revision;
}

function createMekaWriteAssertion(
  input: RemoteCodexRouteInput,
  transport: 'psb' | 'mcpr',
  assertCurrent: (effort?: unknown) => void,
): (line?: string) => void {
  return (line) => {
    assertCurrent();
    if (line === undefined) return;
    let request;
    try { request = mekaObject(JSON.parse(line)); }
    catch { throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `could not parse Codex protocol payload for ${transport.toUpperCase()} route validation; retry the turn`); }
    const params = mekaObject(request?.method && request.params);
    if (!params) return;
    const plan = mekaObject(mekaObject(params.collaborationMode)?.settings);
    if ((request?.method === 'turn/start' && params.model !== input.model) ||
        (params.model != null && params.model !== input.model) ||
        (plan && plan.model !== input.model)) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'does not offer the selected Codex model');
    }
    assertCurrent(params.effort);
    assertCurrent(params.reasoningEffort);
    if (plan) assertCurrent(plan.reasoning_effort);
  };
}

export type RemoteCodexMcprInstanceState = 'available' | 'unavailable' | 'unknown';
type RemoteCodexMcprInstanceReader = (instanceId: string) => Promise<RemoteCodexMcprInstanceState>;
let mcprInstanceReaderOverride: RemoteCodexMcprInstanceReader | undefined;

export function setRemoteCodexMcprInstanceReaderForTests(
  reader: RemoteCodexMcprInstanceReader | undefined,
): void {
  mcprInstanceReaderOverride = reader;
}

async function readMcprInstanceState(instanceId: string): Promise<RemoteCodexMcprInstanceState> {
  if (mcprInstanceReaderOverride) return mcprInstanceReaderOverride(instanceId);
  try {
    const instance = (await getMekaRouterService().listInstances())
      .find(candidate => candidate.id === instanceId);
    return instance?.supported && instance.available ? 'available' : 'unavailable';
  } catch {
    return 'unknown';
  }
}

async function materializeMekaPsbRoute(input: RemoteCodexRouteInput): Promise<RemoteCodexRouteMaterial> {
  const psbSessionId = parsePsbRemoteHostId(input.remoteHostId);
  const { sessionId } = input;
  if (!psbSessionId) {
    throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `invalid PSB remote host id "${input.remoteHostId}" (expected "psb:<sessionId>"); reopen the task in a valid PSB workspace`);
  }
  if (!sessionId) {
    throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'missing local app session id to bind the PSB Codex route; reopen the task and retry');
  }
  if (isDeviceLinkInvoke()) {
    throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'cannot bind a PSB Codex route from a device-link remote invoke; send from the desktop host directly');
  }
  const lease = currentMekaLease();
  const assertCurrentRoute = createMekaRouteGuard(input, lease, 'psb');
  const automation = findMekaAutoReviewWorkspaceBinding(sessionId);
  const assertCurrent = (effort?: unknown) => {
    assertCurrentRoute(effort);
    if (automation && (automation.remoteHostId !== input.remoteHostId || automation.ownerScope !== lease.ownerScope ||
        automation.signal.aborted || findMekaAutoReviewWorkspaceBinding(sessionId) !== automation)) {
      throw providerUnsupported(
        MEKA_MODEL_SUPPLY_SOURCE_ID,
        automation.signal.aborted
          ? `auto-review binding for session "${sessionId}" has been cancelled; wait for the next run`
          : automation.remoteHostId !== input.remoteHostId
            ? `auto-review binding remoteHostId "${automation.remoteHostId}" does not match requested "${input.remoteHostId}"; reopen or retry the review`
            : `auto-review binding for session "${sessionId}" is no longer current for the signed-in owner scope; refresh and retry`,
      );
    }
  };
  assertCurrent(input.mekaSelectedEffort);
  if (!automation) {
    let status: PsbSessionStatusResult | null;
    try {
      status = await getPsbSessionStatusStore()?.readMekaSessionForCredential(psbSessionId) ?? null;
    } catch {
      throw mekaRouteTransient('could not read its PSB session status');
    }
    assertCurrent(input.mekaSelectedEffort);
    if (!status) throw mekaRouteTransient('could not read its PSB session status');
    const { session, workspace } = status;
    const occupancy = workspace.occupancy;
    if (session.id !== psbSessionId) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `PSB session mismatch: requested "${psbSessionId}" but status returned "${session.id}"; refresh and retry`);
    }
    if (session.workspaceId !== workspace.id || session.clientId !== workspace.clientId) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `PSB session "${session.id}" does not match workspace "${workspace.id}" (client "${workspace.clientId}"); reopen the session in this workspace`);
    }
    if (session.agentKind !== CODEX_AGENT) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `PSB session "${session.id}" uses engine "${session.agentKind}", not "${CODEX_AGENT}"; switch the task engine or reopen with Codex`);
    }
    if (psbSessionNeedsRebind(session.status)) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `PSB session "${session.id}" is in status "${session.status}" and needs rebind/rebuild; retry sending or reopen the task to reconnect`);
    }
    if (!occupancy.occupied || !occupancy.byMe || !occupancy.personId) {
      throw providerUnsupported(
        MEKA_MODEL_SUPPLY_SOURCE_ID,
        !occupancy.occupied
          ? `PSB workspace "${workspace.id}" is not occupied; occupy the workspace before using ${MEKA_MODEL_SUPPLY_SOURCE_ID}`
          : `PSB workspace "${workspace.id}" is not occupied by you; ask the current holder to release it or pick another workspace`,
      );
    }
    if (occupancy.personId !== session.createdBy.personId) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `PSB session "${session.id}" was created by "${session.createdBy.personId}", not current workspace occupant "${occupancy.personId}"; start your own session in this workspace`);
    }
    const writable = psbWorkspaceWritable(workspace);
    if (!writable.ok) {
      throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `PSB workspace "${workspace.id}" is not writable (${writable.reason ?? 'unknown'}); wait for the workspace client to come online and become ready`);
    }
  }

  const credentials = lease.supply.readCredentials();
  if (!credentials) throw mekaRouteTransient('credential lease changed while preparing the route');
  const endpoint = mekaRouteEndpoint(credentials, 'psb');
  const revision = mekaLeaseRevision(lease.signal);
  return {
    routeKey: digest(JSON.stringify([MEKA_MODEL_SUPPLY_SOURCE_ID, input.sessionId, input.remoteHostId, input.model, revision])),
    credentialMode: 'provider-oauth',
    authKind: 'api-key',
    endpoint: endpoint.href,
    get apiKey() {
      assertCurrent();
      const current = lease.supply.readCredentials();
      if (!current) throw mekaRouteTransient('credential lease changed while preparing the route');
      return current.apiKey;
    },
    mekaLease: {
      remoteHostId: input.remoteHostId,
      transport: 'psb',
      signal: automation ? AbortSignal.any([lease.signal, automation.signal]) : lease.signal,
      assertWrite: createMekaWriteAssertion(input, 'psb', assertCurrent),
    },
  };
}

async function materializeMekaMcprRoute(input: RemoteCodexRouteInput): Promise<RemoteCodexRouteMaterial> {
  const mcprInstanceId = parseMcprRemoteHostId(input.remoteHostId);
  if (!mcprInstanceId) {
    throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `invalid MCPRouter remote host id "${input.remoteHostId}"; reopen the task on a valid MCPRouter instance`);
  }
  if (!input.sessionId) {
    throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'missing local app session id to bind the MCPRouter Codex route; reopen the task and retry');
  }
  if (isDeviceLinkInvoke()) {
    throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, 'cannot bind an MCPRouter Codex route from a device-link remote invoke; send from the desktop host directly');
  }
  const lease = currentMekaLease();
  const assertCurrent = createMekaRouteGuard(input, lease, 'mcpr');
  assertCurrent(input.mekaSelectedEffort);

  const instanceState = await readMcprInstanceState(mcprInstanceId);
  if (instanceState === 'unavailable') {
    throw providerUnsupported(MEKA_MODEL_SUPPLY_SOURCE_ID, `MCPRouter instance "${mcprInstanceId}" is unavailable or offline; start the instance and retry`);
  }
  if (instanceState === 'unknown') throw mekaRouteTransient('could not confirm its MCPRouter instance');
  assertCurrent(input.mekaSelectedEffort);

  const credentials = lease.supply.readCredentials();
  if (!credentials) throw mekaRouteTransient('credential lease changed while preparing the route');
  const endpoint = mekaRouteEndpoint(credentials, 'mcpr');
  const revision = mekaLeaseRevision(lease.signal);
  return {
    routeKey: digest(JSON.stringify([MEKA_MODEL_SUPPLY_SOURCE_ID, input.sessionId, input.remoteHostId, input.model, revision])),
    credentialMode: 'provider-oauth',
    authKind: 'api-key',
    endpoint: endpoint.href,
    get apiKey() {
      assertCurrent();
      const current = lease.supply.readCredentials();
      if (!current) throw mekaRouteTransient('credential lease changed while preparing the route');
      return current.apiKey;
    },
    mekaLease: {
      remoteHostId: input.remoteHostId,
      transport: 'mcpr',
      signal: lease.signal,
      assertWrite: createMekaWriteAssertion(input, 'mcpr', assertCurrent),
    },
  };
}

function materializeGatewayRoute(): RemoteCodexRouteMaterial {
  const apiKey = readClaudeApiKey();
  if (!apiKey) {
    throw new Error(
      '[REMOTE_CODEX_GATEWAY_KEY_REQUIRED] Remote Codex sessions need this desktop\'s AI Gateway key; sign in or pick an API-key Provider for the remote session',
    );
  }
  const endpoint = buildCodexGatewayBaseUrl();
  return {
    routeKey: buildRouteKey({
      providerId: 'xd',
      endpoint,
      authKind: 'gateway-key',
      apiKey,
      credentialRevision: 0,
    }),
    credentialMode: 'gateway-key',
    authKind: 'gateway-key',
    endpoint,
    apiKey,
  };
}

async function materializeProviderRoute(
  input: RemoteCodexRouteInput,
  providerId: string,
): Promise<RemoteCodexRouteMaterial> {
  if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);

  const provider = getActiveCatalog().providers.find((candidate) => candidate.id === providerId);
  if (!provider) {
    throw providerUnsupported(providerId, 'is not available in this desktop catalog');
  }
  const routing = provider.routing[CODEX_AGENT];
  if (!routing) {
    throw providerUnsupported(providerId, 'has no Codex route on this desktop');
  }
  if (provider.auth?.method === 'oauth') {
    return await materializeOauthEgressRoute(input, providerId, provider);
  }
  if (routing.disabled) {
    throw providerUnsupported(providerId, 'route is disabled; update or re-enable it first');
  }
  if (routing.authStrategy === 'none') throw providerAvailabilityError(providerId, 'no-auth');
  const hasApiKey = hasCustomProviderKey(providerId, CODEX_AGENT);
  if (!hasApiKey) {
    if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);
    throw providerUnsupported(
      providerId,
      'has no API key stored on this desktop; connect or repair the Provider first',
    );
  }
  const resolved = await resolveProviderRouteDecision(
    providerId,
    CODEX_AGENT,
    readClaudeApiKey(),
    input.model,
    input.sessionId,
  );
  if (!resolved) {
    if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);
    throw providerUnsupported(providerId, 'has no Codex route for the selected model');
  }
  if (resolved.routing.disabled) {
    throw providerUnsupported(providerId, 'route is disabled; update or re-enable it first');
  }

  const decision = resolved.decision;
  if (!decision || decision.localHandler) {
    if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);
    throw providerUnsupported(providerId, 'route did not resolve to remote-usable credentials');
  }
  const endpoint = decision.upstreamOverride?.trim();
  if (!endpoint) {
    throw providerUnsupported(providerId, 'route did not resolve an upstream endpoint');
  }
  const resolvedAvailability = remoteCodexProviderAvailability({
    providerId,
    provider: {
      ...provider,
      routing: {
        ...provider.routing,
        codex: { ...resolved.routing, requestPath: decision.pathOverride ?? resolved.routing.requestPath },
      },
    },
    model: input.model,
    endpoint,
    hasApiKey: true,
  });
  if (!resolvedAvailability.ok) {
    throw providerAvailabilityError(providerId, resolvedAvailability.reason);
  }
  const headers = { ...(decision.headerOverride ?? {}) };
  const authorizationName = Object.keys(headers).find(
    (name) => name.toLowerCase() === 'authorization',
  );
  const authorization = authorizationName ? headers[authorizationName] : undefined;
  const bearer = authorization ? /^\s*Bearer\s+(.+)$/i.exec(authorization) : null;
  const apiKey = bearer?.[1]?.trim();
  if (!authorizationName || !apiKey) {
    throw providerUnsupported(
      providerId,
      'route did not resolve a Bearer API key; remote Codex cannot authenticate this source',
    );
  }
  delete headers[authorizationName];

  const httpHeaders: Record<string, string> = {};
  const envHeaders: Record<string, string> = {};
  const envValues: Record<string, string> = {};
  for (const name of Object.keys(headers).sort()) {
    const value = headers[name];
    if (value === undefined) continue;
    const safeName = sanitizeHeaderText(name);
    const safeValue = sanitizeHeaderText(value);
    if (!safeName || !safeValue) continue;
    if (
      routing.forceCindyCodexOriginator === true
      && safeName.toLowerCase() === 'originator'
    ) {
      httpHeaders[safeName] = safeValue;
      continue;
    }
    const envName = `XDT_CODEX_HDR_${Object.keys(envHeaders).length}`;
    envHeaders[safeName] = envName;
    envValues[envName] = safeValue;
  }

  const credentialRevision = getProviderRouteCredentialRevision(providerId);
  return {
    routeKey: buildRouteKey({
      providerId,
      endpoint,
      authKind: 'api-key',
      apiKey,
      httpHeaders,
      envHeaders,
      envValues,
      credentialRevision,
    }),
    credentialMode: 'provider-oauth',
    authKind: 'api-key',
    endpoint,
    apiKey,
    ...(Object.keys(httpHeaders).length > 0 ? { httpHeaders } : {}),
    ...(Object.keys(envHeaders).length > 0 ? { envHeaders, envValues } : {}),
  };
}

type RemoteCodexOauthEgressSupportReader = (
  transport: 'psb' | 'mcpr',
  remoteHostId: string,
) => Promise<RemoteCodexOauthEgressSupport>;
let oauthEgressSupportOverride: RemoteCodexOauthEgressSupportReader | undefined;

export function setRemoteCodexOauthEgressSupportForTests(
  reader: RemoteCodexOauthEgressSupportReader | undefined,
): void {
  oauthEgressSupportOverride = reader;
}

export async function readRemoteCodexOauthEgressSupport(
  transport: 'psb' | 'mcpr',
  remoteHostId: string,
): Promise<RemoteCodexOauthEgressSupport> {
  if (oauthEgressSupportOverride) return oauthEgressSupportOverride(transport, remoteHostId);
  if (transport === 'psb') return 'unsupported';
  const instanceId = parseMcprRemoteHostId(remoteHostId);
  if (!instanceId) return 'unsupported';
  try {
    const instance = (await getMekaRouterService().listInstances())
      .find(candidate => candidate.id === instanceId);
    if (!instance || !instance.supported || !instance.available) return 'unsupported';
    return instance.capabilities?.hostEgress === true ? 'supported' : 'unsupported';
  } catch {
    return 'unknown';
  }
}

async function materializeOauthEgressRoute(
  input: RemoteCodexRouteInput,
  providerId: string,
  provider: Pick<ProviderView, 'id' | 'source' | 'auth' | 'routing'>,
): Promise<RemoteCodexRouteMaterial> {
  const transport = classifyRemoteSessionTransport(input.remoteHostId);
  if (transport !== 'psb' && transport !== 'mcpr') throw providerNativeOauth(providerId);
  if (isDeviceLinkInvoke()) {
    throw providerUnsupported(providerId, 'cannot carry a signed-in subscription from a device-link invoke');
  }
  const routing = provider.routing[CODEX_AGENT];
  if (!routing || routing.authStrategy !== 'oauth-passthrough') {
    throw providerUnsupported(providerId, 'is not an OAuth passthrough Codex route on this desktop');
  }
  if (routing.upstream !== CODEX_OAUTH_UPSTREAM) {
    throw providerUnsupported(providerId, 'does not route to the supported subscription upstream');
  }
  if (provider.id !== 'openai' && provider.auth?.native !== 'codex') {
    throw providerUnsupported(providerId, 'is not an OpenAI-Codex subscription account');
  }
  if (isProviderRouteMutationInProgress(providerId)) throw providerUpdating(providerId);

  const support = await readRemoteCodexOauthEgressSupport(transport, input.remoteHostId);
  if (support === 'unknown') {
    throw providerUpdating(providerId, 'could not confirm that the remote runtime supports subscription egress');
  }
  if (support !== 'supported') throw providerOauthEgressUnsupported(providerId);
  if (!input.sessionId) {
    throw providerUnsupported(providerId, 'has no app session to bind the subscription credential to');
  }
  const availability = remoteCodexProviderAvailability({
    providerId,
    provider,
    model: input.model,
    endpoint: routing.upstream,
    hasApiKey: true,
    transport,
    oauthEgress: support,
  });
  if (!availability.ok) throw providerAvailabilityError(providerId, availability.reason);

  const credentialRevision = getProviderRouteCredentialRevision(providerId);
  return {
    routeKey: digest(JSON.stringify([
      'host-egress',
      providerId,
      input.sessionId,
      input.remoteHostId,
      input.model,
      credentialRevision,
    ])),
    credentialMode: 'provider-oauth',
    authKind: 'host-egress',
    endpoint: routing.upstream,
    egress: {
      providerId,
      model: input.model,
      upstream: routing.upstream,
      remoteHostId: input.remoteHostId,
      sessionId: input.sessionId,
      ownerScope: activeOwnerScopeKey(),
      credentialRevision,
    },
  };
}

function providerAvailabilityError(
  providerId: string,
  reason: RemoteCodexProviderUnavailableReason,
): Error {
  if (reason === 'subscription-oauth') return providerNativeOauth(providerId);
  if (reason === 'no-auth') {
    return providerLocalOnly(
      providerId,
      'has no authentication; a remote session cannot reach this host',
    );
  }
  if (reason === 'loopback') {
    return providerLocalOnly(
      providerId,
      'points at this host\'s loopback, which the remote machine cannot reach',
    );
  }
  return providerUnsupported(
    providerId,
    `is not expressible for remote Codex (${reason}); pick a gateway or API-key model`,
  );
}

interface RouteKeyInput {
  providerId: string;
  endpoint: string;
  authKind: 'gateway-key' | 'api-key';
  apiKey: string;
  httpHeaders?: Record<string, string>;
  envHeaders?: Record<string, string>;
  envValues?: Record<string, string>;
  credentialRevision: number;
}

function buildRouteKey(input: RouteKeyInput): string {
  const httpHeaders = Object.keys(input.httpHeaders ?? {})
    .sort()
    .map((name) => [name, digest(input.httpHeaders![name]!)]);
  const envHeaders = Object.keys(input.envHeaders ?? {})
    .sort()
    .map((name) => {
      const envName = input.envHeaders![name]!;
      return [name, envName, digest(input.envValues?.[envName] ?? '')];
    });
  return digest(JSON.stringify({
    providerId: input.providerId,
    endpoint: input.endpoint,
    authKind: input.authKind,
    key: digest(input.apiKey),
    httpHeaders,
    envHeaders,
    credentialRevision: input.credentialRevision,
  }));
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sanitizeHeaderText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function rememberRouteMaterial(material: RemoteCodexRouteMaterial): void {
  routeMaterials.delete(material.routeKey);
  routeMaterials.set(material.routeKey, material);
  if (routeMaterials.size <= MAX_ROUTE_MATERIALS) return;
  const oldest = routeMaterials.keys().next();
  if (!oldest.done) routeMaterials.delete(oldest.value);
}

function providerUpdating(
  providerId: string,
  reason = 'credentials are being updated on this desktop',
): Error {
  return new Error(
    `[REMOTE_PROVIDER_UPDATING] provider "${providerId}" ${reason}; retry in a moment`,
  );
}

function providerNativeOauth(providerId: string): Error {
  return new Error(
    `[REMOTE_NATIVE_OAUTH_UNAVAILABLE] provider "${providerId}" uses a subscription login that stays on this desktop; pick a gateway or API-key model for the remote session`,
  );
}

function providerOauthEgressUnsupported(providerId: string): Error {
  return new Error(
    `[REMOTE_CODEX_OAUTH_EGRESS_UNSUPPORTED] provider "${providerId}" needs a remote runtime with host-egress support; update the remote runtime or pick a gateway or API-key model`,
  );
}

function providerLocalOnly(providerId: string, reason: string): Error {
  return new Error(
    `[REMOTE_LOCAL_ONLY_PROVIDER] provider "${providerId}" ${reason}`,
  );
}

function providerUnsupported(providerId: string, reason: string): Error {
  return new Error(`[REMOTE_PROVIDER_UNSUPPORTED] provider "${providerId}" ${reason}`);
}
