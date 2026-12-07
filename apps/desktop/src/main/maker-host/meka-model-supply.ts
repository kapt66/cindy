import { createHash } from 'node:crypto';
import { parseModelsListResponse, providerWireProtocolForApi, type DiscoveredModel } from '@cindy/model-providers';
import { MEKA_MANAGED_MODEL_PROVIDER_ID } from '../../shared/meka-model-supply-action.js';
import {
  invalidateMekaPsbModelToken, mekaBearerHttpFailure, mekaCancelResponse, mekaObject, mekaReadJson, mekaToken,
  parseMekaHttpsUrl, readMekaPsbModelScope, readMekaPsbModelToken, requestMekaBearerJson, requestMekaPsbModelOperation,
  type MekaPsbModelAccessDeps, type MekaPsbModelScope,
} from '../meka-psb/mekaPsbModelAccess.js';
import { PSB_FORMAL_HOST, PSB_TEST_HOST } from '../remote-workspace/psbEndpoint.js';

export const MEKA_MODEL_SUPPLY_SOURCE_ID = MEKA_MANAGED_MODEL_PROVIDER_ID;
export const MEKA_MODEL_SUPPLY_WIRE_PROTOCOL = 'openai-responses';

// One deadline for issuer, PSB's potentially paginated claim, and model discovery.
const MEKA_SUPPLY_TIMEOUT_MS = 40_000;
const MEKA_SUPPLY_CREDENTIAL_BYTES = 32 * 1024;
const MEKA_SUPPLY_MODELS_BYTES = 2 * 1024 * 1024;
const MEKA_SUPPLY_MINUTE = 60_000;
const MEKA_SUPPLY_COLD_JITTER_MS = 30_000;
const MEKA_SUPPLY_BACKOFF_MINUTES = [1, 5, 15] as const;
const MEKA_SUPPLY_MAX_REJECTED_KEYS = 32;
const MEKA_SUPPLY_REJECTED_KEY_COOLDOWN_MS = 5 * MEKA_SUPPLY_MINUTE;

/** Prune expired fingerprints and return the earliest active cooldown at capacity. */
export function mekaRejectedKeysRetryAt(rejected: Map<string, number>, now: number): number {
  let earliest = Infinity;
  for (const [fingerprint, until] of rejected) {
    if (until <= now) rejected.delete(fingerprint);
    else earliest = Math.min(earliest, until);
  }
  return rejected.size >= MEKA_SUPPLY_MAX_REJECTED_KEYS ? earliest : 0;
}

/** Record an in-flight rejection even if another lease filled the last slot. */
export function rememberMekaRejectedKey(rejected: Map<string, number>, fingerprint: string, now: number): void {
  const retryAt = mekaRejectedKeysRetryAt(rejected, now);
  if (retryAt && !rejected.has(fingerprint)) {
    for (const [key, until] of rejected) {
      if (until === retryAt) {
        rejected.delete(key);
        break;
      }
    }
  }
  rejected.set(fingerprint, now + MEKA_SUPPLY_REJECTED_KEY_COOLDOWN_MS);
}

type MekaSupplyStage = 'identity' | 'token' | 'psb' | 'models';
type MekaSupplyFailureReason = 'signed-out' | 'organization-required' | 'scope-changed' |
  'invalid-url' | 'unauthorized' | 'forbidden' | 'identity-not-linked' | 'redirect' | 'unavailable' |
  'rate-limited' | 'timeout' | 'malformed' | 'duplicate-model-id' | 'provider-conflict' | 'expired' |
  'owner-catalog-not-ready' | 'invalid-connection-token' | 'invalid-credential' | 'invalid-expiry';

type MekaSupplyDiagnostic =
  | { phase: MekaSupplyStage; event: 'blocked' | 'failed'; reason: MekaSupplyFailureReason }
  | { phase: 'token' | 'psb' | 'models'; event: 'started' }
  | { phase: 'models'; event: 'discovered'; total: number; responses: number };

type MekaSupplyFailure = {
  readonly state: 'unavailable';
  readonly stage: MekaSupplyStage;
  readonly reason: MekaSupplyFailureReason;
};

type MekaSupplyOutcome = MekaSupplyFailure | { readonly state: 'empty' } |
  { readonly state: 'ready'; readonly models: readonly DiscoveredModel[] };
type MekaSupplySource = { readonly source: typeof MEKA_MODEL_SUPPLY_SOURCE_ID };
export type MekaSupplySnapshot = MekaSupplySource & (MekaSupplyOutcome | { readonly state: 'idle' | 'loading' });
export type MekaSupplyRefreshResult = MekaSupplySource & MekaSupplyOutcome;

export interface MekaSupplyCredentials {
  readonly source: typeof MEKA_MODEL_SUPPLY_SOURCE_ID;
  readonly baseUrl: string;
  readonly apiKey: string;
}

export interface MekaModelSupplyService {
  readSnapshot(): MekaSupplySnapshot;
  connect(): Promise<MekaSupplyRefreshResult>;
  refresh(): Promise<MekaSupplyRefreshResult>;
  refreshModels(): Promise<MekaSupplyRefreshResult>;
  refreshModelsIfStale(intervalMs: number): Promise<MekaSupplyRefreshResult | null>;
  readCredentials(): MekaSupplyCredentials | null;
  readCredentialSignal(): AbortSignal | null;
  rejectMekaCredential(lease: AbortSignal): void;
  setMekaBackgroundEnabled(enabled: boolean): void;
  syncScope(): boolean;
  recoverIfUnavailable(): void;
  recoverOnNetworkRestored(): void;
  clear(): void;
}

interface MekaSupplyDeps extends MekaPsbModelAccessDeps {
  deriveModelsUrl(baseUrl: string): string;
  readMekaProviderGate?(ownerId: string): 'unavailable' | 'provider-conflict' | undefined;
  onMekaChanged?(): void;
  onMekaDiagnostic?(diagnostic: MekaSupplyDiagnostic): void;
  mekaRandom?(): number;
}

function mekaFailure(stage: MekaSupplyStage, reason: MekaSupplyFailureReason): MekaSupplyFailure {
  return { state: 'unavailable', stage, reason };
}

const MEKA_PSB_ERROR_BYTES = 4_096;

/** 从 PSB 403 响应体中只提取白名单业务码（不透传原文），无法解析时回退为通用 forbidden。 */
async function readPsbForbiddenFailureReason(
  response: Response,
): Promise<'identity-not-linked' | 'forbidden'> {
  try {
    const parsed = mekaObject(await mekaReadJson(response, MEKA_PSB_ERROR_BYTES));
    const code = mekaObject(parsed?.error)?.code;
    return code === 'IDENTITY_NOT_LINKED' ? 'identity-not-linked' : 'forbidden';
  } catch {
    return 'forbidden';
  }
}

/**
 * 归一化主机名：WHATWG URL 保留尾点（`https://psb.example.test./` 的 hostname 仍是
 * `psb.example.test.`，`%2E` 也会被归一成尾点，`..` 会原样保留成 `..`），而尾点只是
 * 同一个部署的等价写法；去掉**全部**尾点并小写后再比较（`...` 逐个去掉不能只去一个）。
 */
function mekaHostKey(url: URL): string {
  return url.hostname.replace(/\.+$/, '').toLowerCase();
}

/** 归一化来源比较键：scheme + 归一化主机名 + 非默认端口（URL 默认端口序列化为空）。 */
function mekaOriginKey(value: URL | string): string | null {
  let url: URL;
  try { url = typeof value === 'string' ? new URL(value) : value; } catch { return null; }
  return `${url.protocol}//${mekaHostKey(url)}${url.port ? ':' + url.port : ''}`;
}

function mekaSourced<Result extends object>(result: Result): MekaSupplySource & Result {
  return Object.freeze({ ...structuredClone(result), source: MEKA_MODEL_SUPPLY_SOURCE_ID });
}

function isMekaResponsesModel(model: DiscoveredModel, raw: unknown): boolean {
  const row = mekaObject(raw);
  const mekaModes = [row?.mode, mekaObject(row?.model_info)?.mode, model.discoveredMetadata?.mode];
  return mekaModes.every(mode => mode === undefined || mode === 'chat') &&
    ['nativeApi', 'native_api', 'api', 'wireProtocol', 'wire_protocol'].every(field => {
      const api = row?.[field];
      return api === undefined || (typeof api === 'string' &&
        providerWireProtocolForApi(api) === MEKA_MODEL_SUPPLY_WIRE_PROTOCOL);
    });
}

function mekaCredentialFingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

function mekaRetryAfterMs(response: Response): number {
  const value = response.headers.get('Retry-After');
  if (!value) return 0;
  const duration = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
  return Number.isFinite(duration) ? Math.max(0, Math.min(duration, Number.MAX_SAFE_INTEGER - Date.now())) : 0;
}

function mekaParseModels(raw: unknown, modelsUrl: URL, secrets: readonly string[]): MekaSupplyFailure |
  { readonly state: 'parsed'; total: number; models: DiscoveredModel[] } {
  const object = mekaObject(raw);
  if (object?.error != null || (object?.error_code !== undefined && object.error_code !== 0)) {
    return mekaFailure('models', 'malformed');
  }
  const rows = Array.isArray(raw) ? raw : Array.isArray(object?.data) ? object.data : object?.models;
  if (!Array.isArray(rows)) return mekaFailure('models', 'malformed');
  const parsed = parseModelsListResponse(raw, modelsUrl.href);
  if (!parsed) return mekaFailure('models', 'malformed');
  if (parsed.length !== rows.length) {
    const seen = new Set<string>();
    for (const row of rows) {
      const id = parseModelsListResponse([row])?.[0]?.id;
      if (!id) return mekaFailure('models', 'malformed');
      if (seen.has(id)) return mekaFailure('models', 'duplicate-model-id');
      seen.add(id);
    }
    return mekaFailure('models', 'malformed');
  }
  if (parsed.some(({ id }) => id !== id.trim() || /[\u0000-\u001f\u007f]/u.test(id))) {
    return mekaFailure('models', 'malformed');
  }
  const models = parsed.map(({ discoveredSource: _suppliedSource, ...model }) => model);
  const serialized = JSON.stringify(models);
  if (secrets.some(secret => serialized.includes(JSON.stringify(secret)) || (secret.length >= 8 && serialized.includes(secret)))) {
    return mekaFailure('models', 'malformed');
  }
  return {
    state: 'parsed', total: models.length, models: models.filter((model, index) => isMekaResponsesModel(model, rows[index])),
  };
}

export function createMekaModelSupplyService(deps: MekaSupplyDeps): MekaModelSupplyService {
  let scopeKey: string | undefined;
  let last: MekaSupplyOutcome | undefined;
  let credentials: MekaSupplyCredentials | null = null;
  let credentialLease: AbortController | null = null;
  let inflight: { controller: AbortController; promise: Promise<MekaSupplyRefreshResult> } | null = null;
  let mekaBackground = false;
  let mekaBackgroundTimer: NodeJS.Timeout | undefined;
  let mekaDueAt: number | null = null;
  let mekaExpiresAt: number | null = null;
  let mekaManualAt = 0;
  let mekaRetryAfterAt = 0;
  let mekaFailureCount = 0;
  let lastModelsSyncStartedAt = 0;
  let mekaGateDiagnostic: MekaSupplyFailureReason | undefined;
  const mekaRejectedKeys = new Map<string, number>();
  const mekaJitter = (ms: number) => Math.floor((deps.mekaRandom ?? Math.random)() * ms);

  function cancelMekaTimer(): void {
    clearTimeout(mekaBackgroundTimer);
    mekaBackgroundTimer = undefined;
  }

  function revokeMekaLease(): void {
    const previousLease = credentialLease;
    credentials = null;
    credentialLease = null;
    previousLease?.abort();
  }

  function clear(): void {
    const previous = inflight;
    inflight = null;
    last = undefined;
    revokeMekaLease();
    scopeKey = undefined;
    cancelMekaTimer();
    mekaDueAt = null;
    mekaExpiresAt = null;
    mekaManualAt = 0;
    mekaRetryAfterAt = 0;
    mekaFailureCount = 0;
    lastModelsSyncStartedAt = 0;
    mekaRejectedKeys.clear();
    previous?.controller.abort();
  }

  function expireMekaLease(): void {
    if (mekaExpiresAt === null || Date.now() < mekaExpiresAt) return;
    mekaExpiresAt = null;
    if (credentials) rememberMekaRejectedKey(mekaRejectedKeys, mekaCredentialFingerprint(credentials.apiKey), Date.now());
    revokeMekaLease();
    last = mekaFailure('models', 'expired');
    mekaFailureCount = 0;
    mekaDueAt = Date.now();
    queueMicrotask(() => deps.onMekaChanged?.());
  }

  function readScope(): MekaPsbModelScope | MekaSupplyFailure {
    const scope = readMekaPsbModelScope(deps);
    if ('state' in scope) {
      clear();
      return scope;
    }
    const mekaGate = deps.readMekaProviderGate?.(scope.auth.dataOwnerId!);
    if (mekaGate) {
      clear();
      return mekaFailure('identity', mekaGate === 'unavailable' ? 'owner-catalog-not-ready' : mekaGate);
    }
    if (scopeKey !== scope.key) {
      clear();
      scopeKey = scope.key;
      mekaDueAt = Date.now() + mekaJitter(MEKA_SUPPLY_COLD_JITTER_MS);
    }
    expireMekaLease();
    return scope;
  }

  function scheduleMekaBackground(): void {
    if (!mekaBackground || scopeKey === undefined || mekaBackgroundTimer !== undefined) return;
    const attemptAt = !inflight && mekaDueAt !== null
      ? Math.max(mekaDueAt, mekaManualAt, mekaRejectedKeysRetryAt(mekaRejectedKeys, Date.now()))
      : Infinity;
    const dueAt = Math.min(
      mekaExpiresAt ?? Infinity,
      attemptAt,
    );
    if (!Number.isFinite(dueAt)) return;
    mekaBackgroundTimer = setTimeout(() => {
      mekaBackgroundTimer = undefined;
      const changed = syncMekaScope(false);
      const now = Date.now();
      if (!changed && scopeKey !== undefined && mekaBackground && !inflight && mekaDueAt !== null &&
        now >= Math.max(mekaDueAt, mekaManualAt, mekaRejectedKeysRetryAt(mekaRejectedKeys, now))) {
        void start(true);
      } else {
        scheduleMekaBackground();
      }
    }, Math.min(Math.max(0, dueAt - Date.now()), 2_147_483_647));
    mekaBackgroundTimer.unref();
  }

  function syncMekaScope(schedule = true): boolean {
    const prior = scopeKey;
    const scope = readScope();
    const blocked = 'state' in scope ? scope.reason : undefined;
    if ('state' in scope && blocked !== mekaGateDiagnostic && blocked !== 'signed-out') {
      deps.onMekaDiagnostic?.({ phase: scope.stage, event: 'blocked', reason: scope.reason });
    }
    mekaGateDiagnostic = blocked;
    if (prior !== scopeKey) deps.onMekaChanged?.();
    if (schedule) {
      cancelMekaTimer();
      scheduleMekaBackground();
    }
    return prior !== scopeKey;
  }

  function rejectMekaCredential(lease: AbortSignal): void {
    if ('state' in readScope() || credentialLease?.signal !== lease || !credentials) return;
    rememberMekaRejectedKey(mekaRejectedKeys, mekaCredentialFingerprint(credentials.apiKey), Date.now());
    revokeMekaLease();
    mekaExpiresAt = null;
    last = mekaFailure('models', 'unauthorized');
    mekaFailureCount = 0;
    mekaDueAt = Math.max(Date.now(), mekaManualAt);
    cancelMekaTimer();
    scheduleMekaBackground();
    deps.onMekaChanged?.();
  }

  function recoverIfUnavailable(): void {
    if (!mekaBackground || 'state' in readScope() || credentials || inflight ||
      last?.state !== 'unavailable' || mekaDueAt !== null) return;
    mekaFailureCount = 0;
    const now = Date.now();
    mekaDueAt = now < mekaManualAt ? mekaManualAt : now + mekaJitter(MEKA_SUPPLY_COLD_JITTER_MS);
    scheduleMekaBackground();
  }

  /**
   * 网络恢复时立刻为不可用连接重排恢复（跳出 5m/15m 本地退避，仍尊重服务端 Retry-After
   * 与被拒密钥冷却；已健康、在途或无权账号均为无操作）。
   */
  function recoverOnNetworkRestored(): void {
    if (!mekaBackground || 'state' in readScope() || credentials || inflight ||
      last?.state !== 'unavailable') return;
    const now = Date.now();
    const earliest = Math.max(now, mekaRetryAfterAt);
    mekaFailureCount = 0;
    mekaManualAt = Math.min(mekaManualAt, earliest);
    mekaDueAt = earliest;
    cancelMekaTimer();
    scheduleMekaBackground();
  }

  function start(explicitRefresh: boolean, bypassBackoff = false): Promise<MekaSupplyRefreshResult> {
    const scope = readScope();
    if ('state' in scope) {
      deps.onMekaDiagnostic?.({ phase: scope.stage, event: 'blocked', reason: scope.reason });
      return Promise.resolve(mekaSourced(scope));
    }
    if (inflight) return inflight.promise;
    if (!explicitRefresh && last) return Promise.resolve(mekaSourced(last));
    const now = Date.now();
    const cooldownUntil = bypassBackoff
      ? Math.max(mekaRetryAfterAt, mekaRejectedKeysRetryAt(mekaRejectedKeys, now))
      : Math.max(mekaManualAt, mekaRejectedKeysRetryAt(mekaRejectedKeys, now));
    if (now < cooldownUntil) {
      return Promise.resolve(mekaSourced(last ?? mekaFailure('psb', 'unavailable')));
    }
    cancelMekaTimer();
    const controller = new AbortController();
    const { signal } = controller;
    const isCurrent = () => {
      const current = readScope();
      return !signal.aborted && !('state' in current) && current.key === scope.key &&
        inflight?.controller === controller;
    };
    let stage: MekaSupplyStage = 'token';
    const changed = () => mekaFailure('identity', 'scope-changed');
    let candidateCredentials: (MekaSupplyCredentials & { expiresAt: number | null }) | null = null;
    let mekaListedCount = 0;
    let mekaRetryAfter = 0;

    const run = async (): Promise<MekaSupplyOutcome> => {
      const mekaConnectionTokens: string[] = [];
      let psbResponse: Response;
      for (let attempt = 0; ; attempt++) {
        if (!isCurrent()) return changed();
        stage = 'token';
        deps.onMekaDiagnostic?.({ phase: 'token', event: 'started' });
        const auth = await readMekaPsbModelToken(deps, scope);
        if (!isCurrent()) return changed();
        if (!auth.ok) return mekaFailure('token', 'unavailable');
        if (!mekaToken(auth.token)) return mekaFailure('token', 'invalid-connection-token');
        mekaConnectionTokens.push(auth.token);
        stage = 'psb';
        deps.onMekaDiagnostic?.({ phase: 'psb', event: 'started' });
        const claim = requestMekaPsbModelOperation(deps, scope, { kind: 'credential' }, auth.token, signal);
        psbResponse = await claim.response;
        if (!isCurrent()) { mekaCancelResponse(psbResponse); return changed(); }
        const supplyFailure = mekaBearerHttpFailure(psbResponse, claim.url);
        if (!supplyFailure) break;
        if (supplyFailure === 'rate-limited' || supplyFailure === 'unavailable') mekaRetryAfter = mekaRetryAfterMs(psbResponse);
        if (supplyFailure === 'forbidden') {
          const forbiddenReason = await readPsbForbiddenFailureReason(psbResponse);
          if (!isCurrent()) return changed();
          return mekaFailure('psb', forbiddenReason);
        }
        mekaCancelResponse(psbResponse);
        if (supplyFailure === 'unauthorized') {
          invalidateMekaPsbModelToken(deps, scope, auth.token);
          if (attempt === 0) continue;
        }
        return mekaFailure('psb', supplyFailure);
      }
      let supply: Record<string, unknown> | null;
      try { supply = mekaObject(mekaObject(await mekaReadJson(psbResponse, MEKA_SUPPLY_CREDENTIAL_BYTES))?.data); }
      catch { return mekaFailure('psb', 'malformed'); }
      if (!isCurrent()) return changed();
      if (!supply || !mekaToken(supply.apiKey) || mekaConnectionTokens.includes(supply.apiKey)) return mekaFailure('psb', 'invalid-credential');
      const expiresAt = mekaObject(supply.config)?.expiresAt;
      if (expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) ||
        expiresAt <= 0 || expiresAt > 8_640_000_000_000_000)) return mekaFailure('psb', 'invalid-expiry');
      const baseUrl = parseMekaHttpsUrl(supply.baseUrl);
      if (!baseUrl || mekaOriginKey(baseUrl) === mekaOriginKey(scope.origin) ||
        [PSB_FORMAL_HOST, PSB_TEST_HOST].some(host => mekaHostKey(baseUrl) === host)) {
        return mekaFailure('psb', 'invalid-url');
      }
      stage = 'models';
      const fingerprint = mekaCredentialFingerprint(supply.apiKey);
      mekaRejectedKeysRetryAt(mekaRejectedKeys, Date.now());
      if (mekaRejectedKeys.has(fingerprint)) return mekaFailure('models', 'unauthorized');
      if (expiresAt !== null) {
        if (credentials?.apiKey === supply.apiKey && credentials.baseUrl === baseUrl.href &&
          (mekaExpiresAt === null || expiresAt < mekaExpiresAt)) {
          mekaExpiresAt = expiresAt;
          expireMekaLease();
          cancelMekaTimer();
          scheduleMekaBackground();
        }
        if (Date.now() >= expiresAt) {
          rememberMekaRejectedKey(mekaRejectedKeys, fingerprint, Date.now());
          return mekaFailure('models', 'expired');
        }
      }
      let modelsUrl: URL | null;
      try { modelsUrl = parseMekaHttpsUrl(deps.deriveModelsUrl(baseUrl.href)); } catch { modelsUrl = null; }
      if (!modelsUrl || mekaOriginKey(modelsUrl) !== mekaOriginKey(baseUrl)) return mekaFailure('models', 'invalid-url');
      deps.onMekaDiagnostic?.({ phase: 'models', event: 'started' });
      lastModelsSyncStartedAt = Date.now();
      const modelsResponse = await requestMekaBearerJson(deps.fetch, modelsUrl, 'GET', supply.apiKey, signal);
      if (!isCurrent()) { mekaCancelResponse(modelsResponse); return changed(); }
      const modelsFailure = mekaBearerHttpFailure(modelsResponse, modelsUrl);
      if (modelsFailure) {
        if (modelsFailure === 'rate-limited' || modelsFailure === 'unavailable') mekaRetryAfter = mekaRetryAfterMs(modelsResponse);
        mekaCancelResponse(modelsResponse);
        if (modelsFailure === 'unauthorized') {
          if (credentials?.apiKey === supply.apiKey && credentials.baseUrl === baseUrl.href && credentialLease) {
            rejectMekaCredential(credentialLease.signal);
          } else {
            rememberMekaRejectedKey(mekaRejectedKeys, fingerprint, Date.now());
          }
        }
        return mekaFailure('models', modelsFailure);
      }
      let models: ReturnType<typeof mekaParseModels>;
      try { models = mekaParseModels(await mekaReadJson(modelsResponse, MEKA_SUPPLY_MODELS_BYTES), modelsUrl, [...mekaConnectionTokens, supply.apiKey]); }
      catch { return mekaFailure('models', 'malformed'); }
      if (models.state === 'unavailable') return models;
      candidateCredentials = mekaSourced({ baseUrl: baseUrl.href, apiKey: supply.apiKey, expiresAt });
      mekaListedCount = models.total;
      return models.models.length ? { state: 'ready', models: models.models } : { state: 'empty' };
    };

    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, MEKA_SUPPLY_TIMEOUT_MS);
    timer.unref();
    const aborted = new Promise<MekaSupplyOutcome>(resolve => {
      signal.addEventListener('abort', () => resolve(timedOut ? mekaFailure(stage, 'timeout') : changed()), { once: true });
    });
    const promise = Promise.race([aborted, Promise.resolve().then(run).catch(() => mekaFailure(stage, 'unavailable'))])
      .then(result => {
        const current = readScope();
        if ('state' in current || current.key !== scope.key || inflight?.controller !== controller) {
          deps.onMekaDiagnostic?.({ phase: 'identity', event: 'failed', reason: 'scope-changed' });
          return mekaSourced(changed());
        }
        const previous = last;
        let outcome = result;
        const candidate = candidateCredentials;
        if (candidate) {
          const fingerprint = mekaCredentialFingerprint(candidate.apiKey);
          if (candidate.expiresAt !== null && Date.now() >= candidate.expiresAt) {
            if (credentials?.apiKey === candidate.apiKey) {
              mekaExpiresAt = candidate.expiresAt;
              expireMekaLease();
            } else {
              rememberMekaRejectedKey(mekaRejectedKeys, fingerprint, Date.now());
            }
            outcome = mekaFailure('models', 'expired');
          } else if (mekaRejectedKeys.has(fingerprint)) {
            outcome = mekaFailure('models', 'unauthorized');
          } else if (outcome.state !== 'unavailable') {
            deps.onMekaDiagnostic?.({
              phase: 'models', event: 'discovered', total: mekaListedCount,
              responses: outcome.state === 'ready' ? outcome.models.length : 0,
            });
          }
        }
        const sameMekaCredential = candidate && credentials?.baseUrl === candidate.baseUrl && credentials.apiKey === candidate.apiKey;
        if (candidate && (outcome.state === 'ready' ||
          (outcome.state === 'empty' && (sameMekaCredential || last?.state !== 'ready')))) {
          const previousLease = credentialLease;
          credentials = mekaSourced({ baseUrl: candidate.baseUrl, apiKey: candidate.apiKey });
          mekaExpiresAt = candidate.expiresAt;
          if (!sameMekaCredential) credentialLease = new AbortController();
          last = outcome;
          if (!sameMekaCredential) previousLease?.abort();
        } else if (!credentials) {
          last = outcome;
        }
        if (outcome.state === 'unavailable') {
          deps.onMekaDiagnostic?.({ phase: outcome.stage, event: 'failed', reason: outcome.reason });
        }
        inflight = null;
        const now = Date.now();
        const retryingAutomatically = mekaDueAt !== null && !credentials && outcome.state === 'unavailable';
        mekaFailureCount = retryingAutomatically ? Math.min(mekaFailureCount + 1, 4) : 0;
        const retryMinutes = MEKA_SUPPLY_BACKOFF_MINUTES[mekaFailureCount - 1];
        const retryDelay = retryMinutes === undefined
          ? 0
          : retryMinutes * MEKA_SUPPLY_MINUTE + mekaJitter(MEKA_SUPPLY_COLD_JITTER_MS);
        mekaManualAt = now + Math.max(MEKA_SUPPLY_MINUTE, retryDelay, mekaRetryAfter);
        mekaRetryAfterAt = mekaRetryAfter > 0 ? Math.max(mekaRetryAfterAt, now + mekaRetryAfter) : 0;
        mekaDueAt = retryDelay ? mekaManualAt : null;
        cancelMekaTimer();
        scheduleMekaBackground();
        if (JSON.stringify(previous) !== JSON.stringify(last) || !credentials) deps.onMekaChanged?.();
        return mekaSourced(last ?? mekaFailure('psb', 'unavailable'));
      }).finally(() => clearTimeout(timer));
    inflight = { controller, promise };
    scheduleMekaBackground();
    if (!credentials) deps.onMekaChanged?.();
    return promise;
  }

  /**
   * 仅刷新模型清单（对齐 Cindy AI 的刷新策略）：已有有效租约时直接用现有凭证请求
   * Sub2API `/models`，不重复向 PSB 领钥；尚无有效凭证时才走 `start(true)` 领钥并发现。
   * 临时失败保留已有健康目录（LKG），但向调用方返回本次真实失败结果以便正确退避与提示。
   */
  function refreshModels(): Promise<MekaSupplyRefreshResult> {
    const scope = readScope();
    if ('state' in scope) {
      deps.onMekaDiagnostic?.({ phase: scope.stage, event: 'blocked', reason: scope.reason });
      return Promise.resolve(mekaSourced(scope));
    }
    if (inflight) return inflight.promise;
    const activeCredentials = credentials;
    const activeLease = credentialLease;
    if (!activeCredentials || !activeLease || activeLease.signal.aborted) {
      return start(true, true);
    }
    const fingerprint = mekaCredentialFingerprint(activeCredentials.apiKey);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, activeLease.signal]);
    const changed = () => mekaFailure('identity', 'scope-changed');
    const isCurrent = () => {
      const current = readScope();
      return !signal.aborted && !('state' in current) && current.key === scope.key &&
        inflight?.controller === controller &&
        credentials?.apiKey === activeCredentials.apiKey &&
        credentials?.baseUrl === activeCredentials.baseUrl &&
        credentialLease === activeLease;
    };
    let mekaListedCount = 0;
    let mekaUnauthorized = false;
    let mekaRetryAfter = 0;

    const run = async (): Promise<MekaSupplyOutcome> => {
      const baseUrl = parseMekaHttpsUrl(activeCredentials.baseUrl);
      if (!baseUrl) return mekaFailure('models', 'invalid-url');
      let modelsUrl: URL | null;
      try { modelsUrl = parseMekaHttpsUrl(deps.deriveModelsUrl(baseUrl.href)); } catch { modelsUrl = null; }
      if (!modelsUrl || mekaOriginKey(modelsUrl) !== mekaOriginKey(baseUrl)) {
        return mekaFailure('models', 'invalid-url');
      }
      deps.onMekaDiagnostic?.({ phase: 'models', event: 'started' });
      lastModelsSyncStartedAt = Date.now();
      const modelsResponse = await requestMekaBearerJson(deps.fetch, modelsUrl, 'GET', activeCredentials.apiKey, signal);
      if (!isCurrent()) { mekaCancelResponse(modelsResponse); return changed(); }
      const modelsFailure = mekaBearerHttpFailure(modelsResponse, modelsUrl);
      if (modelsFailure) {
        if (modelsFailure === 'rate-limited' || modelsFailure === 'unavailable') {
          mekaRetryAfter = mekaRetryAfterMs(modelsResponse);
        }
        mekaCancelResponse(modelsResponse);
        if (modelsFailure === 'unauthorized') mekaUnauthorized = true;
        return mekaFailure('models', modelsFailure);
      }
      let models: ReturnType<typeof mekaParseModels>;
      try {
        models = mekaParseModels(
          await mekaReadJson(modelsResponse, MEKA_SUPPLY_MODELS_BYTES),
          modelsUrl,
          [activeCredentials.apiKey],
        );
      } catch {
        return mekaFailure('models', 'malformed');
      }
      if (models.state === 'unavailable') return models;
      mekaListedCount = models.total;
      return models.models.length ? { state: 'ready', models: models.models } : { state: 'empty' };
    };

    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, MEKA_SUPPLY_TIMEOUT_MS);
    timer.unref();
    const aborted = new Promise<MekaSupplyOutcome>(resolve => {
      signal.addEventListener('abort', () => resolve(timedOut ? mekaFailure('models', 'timeout') : changed()), { once: true });
    });
    const promise = Promise.race([aborted, Promise.resolve().then(run).catch(() => mekaFailure('models', 'unavailable'))])
      .then((result): Promise<MekaSupplyRefreshResult> | MekaSupplyRefreshResult => {
        const current = readScope();
        if ('state' in current || current.key !== scope.key || inflight?.controller !== controller) {
          deps.onMekaDiagnostic?.({ phase: 'identity', event: 'failed', reason: 'scope-changed' });
          return mekaSourced(changed());
        }
        inflight = null;
        if (mekaUnauthorized) {
          if (credentialLease === activeLease) rejectMekaCredential(activeLease.signal);
          deps.onMekaDiagnostic?.({ phase: 'models', event: 'failed', reason: 'unauthorized' });
          const now = Date.now();
          if (now >= Math.max(mekaRetryAfterAt, mekaRejectedKeysRetryAt(mekaRejectedKeys, now))) {
            return start(true, true);
          }
          return mekaSourced(mekaFailure('models', 'unauthorized'));
        }
        if (credentials?.apiKey !== activeCredentials.apiKey ||
          credentials?.baseUrl !== activeCredentials.baseUrl ||
          activeLease.signal.aborted) {
          const failure = last?.state === 'unavailable' ? last : mekaFailure('models', 'scope-changed');
          return mekaSourced(failure);
        }
        mekaRejectedKeysRetryAt(mekaRejectedKeys, Date.now());
        if (mekaRejectedKeys.has(fingerprint)) {
          return mekaSourced(mekaFailure('models', 'unauthorized'));
        }
        if (result.state === 'ready' || result.state === 'empty') {
          const previous = last;
          last = result;
          deps.onMekaDiagnostic?.({
            phase: 'models', event: 'discovered', total: mekaListedCount,
            responses: result.state === 'ready' ? result.models.length : 0,
          });
          if (JSON.stringify(previous) !== JSON.stringify(last)) deps.onMekaChanged?.();
          return mekaSourced(result);
        }
        if (mekaRetryAfter > 0) {
          const until = Date.now() + mekaRetryAfter;
          mekaManualAt = Math.max(mekaManualAt, until);
          mekaRetryAfterAt = Math.max(mekaRetryAfterAt, until);
        }
        deps.onMekaDiagnostic?.({ phase: result.stage, event: 'failed', reason: result.reason });
        return mekaSourced(result);
      }).finally(() => clearTimeout(timer));
    inflight = { controller, promise };
    return promise;
  }

  function refreshModelsIfStale(intervalMs: number): Promise<MekaSupplyRefreshResult | null> {
    const scope = readScope();
    if ('state' in scope || !credentials || !credentialLease || credentialLease.signal.aborted || inflight) {
      return Promise.resolve(null);
    }
    if (Date.now() - lastModelsSyncStartedAt < intervalMs) {
      return Promise.resolve(null);
    }
    return refreshModels();
  }

  return {
    readSnapshot: () => {
      const scope = readScope();
      return mekaSourced('state' in scope ? scope : inflight && !credentials ? { state: 'loading' } : last ?? { state: 'idle' });
    },
    connect: () => start(false),
    refresh: () => start(true),
    refreshModels,
    refreshModelsIfStale,
    readCredentials: () => 'state' in readScope() || last?.state !== 'ready' || !credentials ? null : mekaSourced(credentials),
    readCredentialSignal: () => 'state' in readScope() ? null : credentialLease?.signal ?? null,
    rejectMekaCredential,
    setMekaBackgroundEnabled: enabled => {
      mekaBackground = enabled;
      if (enabled) syncMekaScope();
      else clear();
    },
    syncScope: syncMekaScope,
    recoverIfUnavailable,
    recoverOnNetworkRestored,
    clear,
  };
}
