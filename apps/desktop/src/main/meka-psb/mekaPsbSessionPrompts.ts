import { createLogger } from '../logger.js';
import {
  invalidateMekaPsbModelToken,
  mekaBearerHttpFailure,
  mekaCancelResponse,
  mekaObject,
  mekaReadJson,
  mekaToken,
  readMekaPsbModelScope,
  readMekaPsbModelToken,
  requestMekaBearerJson,
  type MekaPsbModelAccessDeps,
} from './mekaPsbModelAccess.js';
import type {
  MekaSessionPromptEntry,
  MekaSessionPromptInput,
  MekaSessionWorkspaceType,
} from '../meka-injection/mekaInjectionTypes.js';

export const MEKA_SESSION_PROMPTS_PATH = '/api/meka/session-prompts';

const MEKA_SESSION_PROMPTS_TIMEOUT_MS = 2_000;

const MEKA_SESSION_PROMPTS_RESPONSE_BYTES = 512 * 1024;

const MEKA_SESSION_PROMPTS_MAX_ENTRIES = 200;

const MEKA_SESSION_PROMPT_MAX_TITLE = 120;
const MEKA_SESSION_PROMPT_MAX_CONTENT = 20_000;

const MEKA_SESSION_PROMPT_CONTROL_CHARS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

const log = createLogger('meka-session-prompts');

function workspaceTypeOf(input: MekaSessionPromptInput): MekaSessionWorkspaceType | undefined {
  const type = input.workspaceType;
  return type === 'local' || type === 'remote' ? type : undefined;
}

function reflectsToken(value: string, token: string): boolean {
  return token.length >= 8 && value.includes(token);
}

export function parseMekaSessionPrompts(
  value: unknown,
  token?: string,
): MekaSessionPromptEntry[] | null {
  const envelope = mekaObject(value);
  if (!envelope || envelope.error != null) return null;
  const data = mekaObject(envelope.data);
  const prompts = data?.prompts;
  if (!Array.isArray(prompts) || prompts.length > MEKA_SESSION_PROMPTS_MAX_ENTRIES) return null;
  const entries: MekaSessionPromptEntry[] = [];
  for (const raw of prompts) {
    const entry = mekaObject(raw);
    if (!entry) return null;
    const { id, title, content } = entry;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) return null;
    if (
      typeof title !== 'string' ||
      typeof content !== 'string' ||
      title.length > MEKA_SESSION_PROMPT_MAX_TITLE ||
      content.length > MEKA_SESSION_PROMPT_MAX_CONTENT
    ) {
      return null;
    }
    if (/[\r\n\u2028\u2029\u0085]/u.test(title)) return null;
    if (
      MEKA_SESSION_PROMPT_CONTROL_CHARS.test(title) ||
      MEKA_SESSION_PROMPT_CONTROL_CHARS.test(content)
    ) {
      return null;
    }
    if (token && (reflectsToken(title, token) || reflectsToken(content, token))) return null;
    if (content.trim().length === 0) continue;
    entries.push({ id, title: title.trim(), content });
  }
  return entries;
}

export function createMekaSessionPromptReader(deps: MekaPsbModelAccessDeps) {
  async function read(
    input: MekaSessionPromptInput = {},
  ): Promise<MekaSessionPromptEntry[] | null> {
    const scope = readMekaPsbModelScope(deps);
    if ('state' in scope) {
      log.debug('meka session prompts skipped', { stage: scope.stage, reason: scope.reason });
      return null;
    }
    const isCurrent = (): boolean => {
      const current = readMekaPsbModelScope(deps);
      return !('state' in current) && current.key === scope.key;
    };
    const controller = new AbortController();
    const { signal } = controller;
    const workspaceType = workspaceTypeOf(input);
    let response: Response | undefined;

    const run = async (): Promise<MekaSessionPromptEntry[] | null> => {
      const auth = await readMekaPsbModelToken(deps, scope);
      if (signal.aborted) {
        log.debug('meka session prompts skipped', { stage: 'timeout' });
        return null;
      }
      if (!isCurrent()) return null;
      if (!auth.ok || !mekaToken(auth.token)) {
        log.debug('meka session prompts skipped', { stage: 'token' });
        return null;
      }
      const url = new URL(MEKA_SESSION_PROMPTS_PATH, scope.origin);
      if (workspaceType) url.searchParams.set('workspaceType', workspaceType);
      response = await requestMekaBearerJson(deps.fetch, url, 'GET', auth.token, signal);
      if (signal.aborted || !isCurrent()) {
        mekaCancelResponse(response);
        if (signal.aborted) log.debug('meka session prompts skipped', { stage: 'timeout' });
        return null;
      }
      const failure = mekaBearerHttpFailure(response, url);
      if (failure) {
        if (failure === 'unauthorized') invalidateMekaPsbModelToken(deps, scope);
        log.debug('meka session prompts skipped', {
          stage: 'http',
          reason: failure,
          status: response.status,
        });
        mekaCancelResponse(response);
        return null;
      }
      const parsed = parseMekaSessionPrompts(
        await mekaReadJson(response, MEKA_SESSION_PROMPTS_RESPONSE_BYTES),
        auth.token,
      );
      if (signal.aborted) {
        log.debug('meka session prompts skipped', { stage: 'timeout' });
        return null;
      }
      if (!isCurrent()) return null;
      if (!parsed) {
        log.debug('meka session prompts skipped', { stage: 'shape' });
        return null;
      }
      log.debug('meka session prompts read', {
        workspaceType: workspaceType ?? 'all',
        count: parsed.length,
        chars: parsed.reduce((sum, entry) => sum + entry.content.length, 0),
      });
      return parsed;
    };

    const timer = setTimeout(() => controller.abort(), MEKA_SESSION_PROMPTS_TIMEOUT_MS);
    timer.unref();
    const aborted = new Promise<null>((resolve) => {
      signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    try {
      return await Promise.race([
        aborted,
        run().catch(() => {
          if (response) mekaCancelResponse(response);
          log.debug('meka session prompts skipped', {
            stage: signal.aborted ? 'timeout' : 'request',
          });
          return null;
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  return { read };
}
