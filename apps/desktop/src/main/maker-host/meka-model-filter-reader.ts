import type { MekaModelFilterSelection } from '../../shared/meka-model-filter.js';
import {
  mekaBearerHttpFailure,
  mekaCancelResponse,
  mekaObject,
  invalidateMekaPsbModelToken,
  mekaReadJson,
  mekaToken,
  readMekaPsbModelScope,
  readMekaPsbModelToken,
  requestMekaPsbModelOperation,
  type MekaPsbModelAccessDeps,
  type MekaPsbModelFilterCategory,
} from '../meka-psb/mekaPsbModelAccess.js';

const MEKA_FILTER_TIMEOUT_MS = 2_000;
const MEKA_FILTER_RESPONSE_BYTES = 512 * 1024;
const MEKA_FILTER_MODEL_COUNT = 500;
const MEKA_FILTER_MODEL_ID_LENGTH = 200;

function mekaFilterIds(
  value: unknown,
  category: MekaPsbModelFilterCategory,
  token: string,
): string[] | null {
  const envelope = mekaObject(value);
  const list = mekaObject(envelope?.data);
  if (
    envelope?.error != null ||
    list?.category !== category ||
    !Array.isArray(list.models) ||
    !list.models.length ||
    list.models.length > MEKA_FILTER_MODEL_COUNT
  )
    return null;
  const ids = new Set<string>();
  for (const entry of list.models) {
    const model = mekaObject(entry);
    const id = model?.modelId;
    if (
      model?.selected !== true ||
      typeof id !== 'string' ||
      id.length > MEKA_FILTER_MODEL_ID_LENGTH ||
      !/^[A-Za-z0-9._:/@+-]+$/.test(id) ||
      ids.has(id) ||
      id === token ||
      (token.length >= 8 && id.includes(token))
    )
      return null;
    ids.add(id);
  }
  return [...ids];
}

export function createMekaModelFilterReader(deps: MekaPsbModelAccessDeps) {
  let inflight: {
    key: string;
    controller: AbortController;
    promise: Promise<MekaModelFilterSelection | null>;
  } | null = null;

  function clear(): void {
    const previous = inflight;
    inflight = null;
    previous?.controller.abort();
  }

  function readScope() {
    const scope = readMekaPsbModelScope(deps);
    if (inflight && ('state' in scope || scope.key !== inflight.key)) clear();
    return scope;
  }

  function readForSession(): Promise<MekaModelFilterSelection | null> {
    const scope = readScope();
    if ('state' in scope) return Promise.resolve(null);
    if (inflight) return inflight.promise;
    const controller = new AbortController();
    const { signal } = controller;
    const aborted = new Promise<null>((resolve) =>
      signal.addEventListener('abort', () => resolve(null), { once: true }),
    );
    const isCurrent = () => {
      const current = readScope();
      return (
        !('state' in current) &&
        current.key === scope.key &&
        inflight?.controller === controller
      );
    };
    const readCategory = async (category: MekaPsbModelFilterCategory, token: string) => {
      let response: Response | null = null;
      try {
        const read = requestMekaPsbModelOperation(
          deps,
          scope,
          { kind: 'selected-models', category },
          token,
          signal,
        );
        // 截止计时只作废这一路；已完成的另一路仍要参与组合。超时后到达的响应
        // 也要 cancel，避免 socket 泄漏。
        response = await Promise.race([
          read.response.then((late) => {
            if (!signal.aborted) return late;
            mekaCancelResponse(late);
            return null;
          }),
          aborted,
        ]);
        if (!response || !isCurrent()) {
          if (response) mekaCancelResponse(response);
          return null;
        }
        const failure = mekaBearerHttpFailure(response, read.url);
        if (failure) {
          if (failure === 'unauthorized') invalidateMekaPsbModelToken(deps, scope);
          mekaCancelResponse(response);
          return null;
        }
        const json = await Promise.race([
          mekaReadJson(response, MEKA_FILTER_RESPONSE_BYTES),
          aborted,
        ]);
        if (!json) return null;
        return mekaFilterIds(json, category, token);
      } catch {
        if (response) mekaCancelResponse(response);
        return null;
      }
    };
    const run = async (): Promise<MekaModelFilterSelection | null> => {
      if (!isCurrent()) return null;
      const auth = await Promise.race([readMekaPsbModelToken(deps, scope), aborted]);
      if (!auth || !isCurrent() || !auth.ok || !mekaToken(auth.token)) return null;
      const [cindyAi, codex] = await Promise.all([
        readCategory('cindy-ai', auth.token),
        readCategory('openai-codex', auth.token),
      ]);
      if (!isCurrent()) return null;
      // 每一路独立回退：某一路失败 / 为空 / 超时只放开该供应商，另一路的选中集继续生效。
      if (!cindyAi && !codex) return null;
      return { xd: cindyAi ?? [], 'openai-codex': codex ?? [] };
    };
    const timer = setTimeout(() => controller.abort(), MEKA_FILTER_TIMEOUT_MS);
    timer.unref();
    const promise = Promise.resolve()
      .then(run)
      .catch(() => null)
      .then((result) => (isCurrent() ? result : null))
      .finally(() => {
        clearTimeout(timer);
        if (inflight?.controller === controller) clear();
      });
    inflight = { key: scope.key, controller, promise };
    return promise;
  }

  return {
    readForSession,
    syncScope: () => {
      readScope();
    },
    clear,
  };
}
