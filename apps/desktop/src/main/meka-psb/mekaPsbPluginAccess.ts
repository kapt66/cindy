import { addAbortListener } from 'node:events';
import { buildPsbConnectionAudience } from '../remote-workspace/psbAuth.js';
import type { ConnectionAudienceResolution } from '../cindy-brain/connectionAudienceResolver.js';
import {
  mekaBearerHttpFailure, mekaCancelResponse, mekaObject, mekaReadJson, mekaToken,
  readMekaPsbModelScope, readMekaPsbModelToken, invalidateMekaPsbModelToken, requestMekaBearerJson,
  type MekaPsbModelAccessDeps,
} from './mekaPsbModelAccess.js';

const mekaPsbSubmissionRoot = '/api/submissions/';

type MekaPsbPluginRead =
  | { operation: 'submissions.capabilities'; callId: string }
  | { operation: 'submissions.detail'; callId: string; jiraKey: string };

type MekaPsbPluginReply =
  | { ok: true; status: number; data: Record<string, unknown> }
  | { ok: false; errorCode: 'INVALID_PARAMS' | 'PERMISSION_DENIED' | 'UNAVAILABLE' | 'INVALID_RESPONSE'; status?: number; psbCode?: string };

const mekaPsbPluginErrorCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['BAD_REQUEST'],
  401: ['AUTH_REQUIRED', 'AUTH_INVALID', 'AUTH_EXPIRED'],
  403: ['IDENTITY_NOT_LINKED', 'FORBIDDEN'],
  404: ['SUBMISSION_NOT_FOUND'],
  429: ['RATE_LIMITED'],
  503: ['AUTH_VERIFIER_UNAVAILABLE', 'PROVIDER_UNAVAILABLE'],
};

async function mekaPsbBeforeAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => { listener = addAbortListener(signal, () => reject(signal.reason)); }),
    ]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

function mekaPsbParsePluginRead(raw: unknown): MekaPsbPluginRead | null {
  const input = mekaObject(raw);
  if (!input || input.type !== 'host-request' || input.kind !== 'meka-psb' ||
      typeof input.callId !== 'string' || !/^[\w.:-]{1,128}$/.test(input.callId)) return null;
  const keys = Object.keys(input);
  if (input.operation === 'submissions.capabilities' && keys.length === 4) {
    return { operation: input.operation, callId: input.callId };
  }
  if (input.operation === 'submissions.detail' && keys.length === 5 &&
      typeof input.jiraKey === 'string' && input.jiraKey.length <= 64 && /^[A-Z][A-Z0-9_]*-[0-9]+$/.test(input.jiraKey)) {
    return { operation: input.operation, callId: input.callId, jiraKey: input.jiraKey };
  }
  return null;
}

function mekaPsbSafePluginData(data: Record<string, unknown>, token: string): boolean {
  const pending: unknown[] = [data];
  let visited = 0;
  while (pending.length) {
    if (++visited > 50_000) return false;
    const value = pending.pop();
    if (typeof value === 'string' && value.includes(token)) return false;
    if (!value || typeof value !== 'object') continue;
    for (const [key, entry] of Object.entries(value)) {
      if (key.includes(token) ||
          /^(?:__proto__|constructor|prototype|authorization|cookie|set-cookie|(?:access|refresh|id)[_-]?token|api[_-]?key|client[_-]?secret)$/i.test(key)) return false;
      pending.push(entry);
    }
  }
  return true;
}

export interface MekaPsbPluginAccessDeps extends MekaPsbModelAccessDeps {
  captureInstallation(instanceId: string): (() => void) | null;
  resolvePluginAuthorization(instanceId: string): ConnectionAudienceResolution | null;
  getModelCallSignal(instanceId: string, callId: string): AbortSignal | null;
  now?(): number;
}

export function createMekaPsbPluginAccess(deps: MekaPsbPluginAccessDeps) {
  const cardCalls = new Map<string, { expiresAt: number; assertCurrent: () => void }>();
  let active = 0;
  const now = () => deps.now?.() ?? Date.now();
  const cardKey = (instanceId: string, callId: string) => JSON.stringify([instanceId, callId]);

  function noteAuthenticatedMekaCardAction(instanceId: string, callIds: readonly string[], assertCurrent: () => void) {
    const expiresAt = now() + 60_000;
    for (const [key, grant] of cardCalls) if (grant.expiresAt <= now()) cardCalls.delete(key);
    for (const callId of callIds) {
      if (cardCalls.size >= 128) {
        const oldest = cardCalls.keys().next().value;
        if (oldest !== undefined) cardCalls.delete(oldest);
      }
      cardCalls.set(cardKey(instanceId, callId), { expiresAt, assertCurrent });
    }
  }

  async function handleMekaPsbPluginRead(instanceId: string, raw: unknown, senderCurrent: () => boolean): Promise<MekaPsbPluginReply> {
    const input = mekaPsbParsePluginRead(raw);
    if (!input) return { ok: false, errorCode: 'INVALID_PARAMS' };
    const denied = { ok: false, errorCode: 'PERMISSION_DENIED' } as const;
    let scope: ReturnType<typeof readMekaPsbModelScope>;
    try {
      if (!senderCurrent()) return denied;
      scope = readMekaPsbModelScope(deps);
    } catch { return denied; }
    if (!('key' in scope)) return denied;
    const path = mekaPsbSubmissionRoot +
      (input.operation === 'submissions.capabilities' ? 'capabilities' : input.jiraKey);
    const url = new URL(path, scope.origin);
    if (url.origin !== scope.origin || url.pathname !== path) return denied;
    const audience = buildPsbConnectionAudience(scope.orgSlug);
    const authorizationCurrent = () => {
      const authorization = deps.resolvePluginAuthorization(instanceId);
      // 逻辑身份以 audience 为准：Meka 开发渠道安装返回的 pluginSlug 是**物理** runtime id
      // （`meka-dev-<pluginId>-<8hex>`，见 connectionAudienceResolver），与市场安装不同；
      // 而 `buildPsbConnectionAudience` 固定拼 `<orgSlug>:meka-submit`，所以
      // `audience === audience` 已等价于「逻辑插件就是 meka-submit」。
      return authorization?.membershipId === scope.membershipId &&
        authorization.audience === audience && authorization.allowedHosts.includes(url.hostname);
    };
    let assertInstallation: (() => void) | null;
    let modelSignal: AbortSignal | null;
    try {
      assertInstallation = deps.captureInstallation(instanceId);
      if (!assertInstallation || !authorizationCurrent()) return denied;
      modelSignal = deps.getModelCallSignal(instanceId, input.callId);
    } catch { return denied; }
    const key = cardKey(instanceId, input.callId);
    const card = modelSignal ? undefined : cardCalls.get(key);
    const current = () => {
      try {
        if (!senderCurrent() || modelSignal?.aborted) return false;
        if (!modelSignal) {
          if (!card || card.expiresAt <= now() || cardCalls.get(key) !== card) return false;
          card.assertCurrent();
        }
        assertInstallation();
        const latest = readMekaPsbModelScope(deps);
        return 'key' in latest && latest.key === scope.key && authorizationCurrent();
      } catch { return false; }
    };
    if (!current()) return denied;
    if (active >= 8) return { ok: false, errorCode: 'UNAVAILABLE' };
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), 30_000);
    const signal = modelSignal ? AbortSignal.any([modelSignal, deadline.signal]) : deadline.signal;
    active += 1;
    try {
      const token = await mekaPsbBeforeAbort(readMekaPsbModelToken(deps, scope), signal);
      if (!current()) return denied;
      if (!token.ok || token.audience !== audience || !mekaToken(token.token) || signal.aborted) {
        return { ok: false, errorCode: 'UNAVAILABLE' };
      }
      const response = await requestMekaBearerJson(deps.fetch, url, 'GET', token.token, signal);
      const responseCurrent = current();
      if (!responseCurrent || signal.aborted) {
        mekaCancelResponse(response);
        return responseCurrent ? { ok: false, errorCode: 'UNAVAILABLE' } : denied;
      }
      const failure = mekaBearerHttpFailure(response, url);
      if (failure === 'redirect') {
        mekaCancelResponse(response);
        return { ok: false, errorCode: 'INVALID_RESPONSE' };
      }
      const json = /^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '');
      if (failure) {
        const allowedCodes = mekaPsbPluginErrorCodes[response.status];
        let psbCode: string | undefined;
        if (json && allowedCodes) {
          try {
            const error = mekaObject(mekaObject(await mekaReadJson(response, 8_192))?.error);
            if (typeof error?.code === 'string' && allowedCodes.includes(error.code)) psbCode = error.code;
          } catch {}
        } else mekaCancelResponse(response);
        if (!current()) return denied;
        if (signal.aborted) return { ok: false, errorCode: 'UNAVAILABLE' };
        if (response.status === 401) invalidateMekaPsbModelToken(deps, scope);
        return { ok: false, errorCode: 'UNAVAILABLE', status: response.status, ...(psbCode ? { psbCode } : {}) };
      }
      if (!json) {
        mekaCancelResponse(response);
        return { ok: false, errorCode: 'INVALID_RESPONSE' };
      }
      let data: Record<string, unknown> | null;
      try {
        const budget = input.operation === 'submissions.capabilities' ? 32_768 : 1_048_576;
        data = mekaObject(mekaObject(await mekaReadJson(response, budget))?.data);
      } catch {
        return !current() ? denied : { ok: false, errorCode: signal.aborted ? 'UNAVAILABLE' : 'INVALID_RESPONSE' };
      }
      if (!current()) return denied;
      if (signal.aborted) return { ok: false, errorCode: 'UNAVAILABLE' };
      if (!data || !mekaPsbSafePluginData(data, token.token) ||
          (input.operation === 'submissions.detail'
            ? data.jiraKey !== input.jiraKey || !Array.isArray(data.artifacts)
            : typeof data.syncEnabled !== 'boolean' || !mekaObject(data.jira) || !mekaObject(data.p4) || !mekaObject(data.gitlab))) {
        return { ok: false, errorCode: 'INVALID_RESPONSE' };
      }
      return { ok: true, status: response.status, data };
    } catch {
      return current() ? { ok: false, errorCode: 'UNAVAILABLE' } : denied;
    } finally {
      clearTimeout(timer);
      active -= 1;
    }
  }

  return { handleMekaPsbPluginRead, noteAuthenticatedMekaCardAction };
}
