/**
 * Cindy → PSB「会话提示词」（`GET /api/meka/session-prompts`）的只读客户端。
 *
 * 产品口径（2026-12-01，owner 定稿）：
 * - 只用于 **Meka 助理会话的首次启动**（本地 Meka 会话 / PSB 远程工作区会话）；
 * - **只带 `workspaceType` 一个参数**（`local` / `remote`；无法判定时不传、由 PSB 按「不区分」
 *   处理），项目维度隐藏、不传；
 * - 返回里有提示词就注入，为空 / 失败 / 畸形一律忽略，**绝不阻断会话启动**；
 * - 只读、不写、不重试（401 只失效一次 token 缓存；与 `/api/meka/**` 其它读口同口径）。
 *
 * 时间预算：**2s 是这次读取的总等待上限**（含取 Connection JWT），不是只包 PSB 请求——
 * 签发链路不可取消，所以用 `Promise.race` 到点即返回 null，后台自行收尾（请求本身会收到
 * abort）；绝不能把会话创建阻塞在签发链路的 15s 级超时上（复盘见
 * `docs/dev-rules/meka-psb-host-access.md` 的「Meka 会话提示词」节）。
 *
 * 复用 `mekaPsbModelAccess.ts` 的共享底层：身份快照 + Connection JWT + Bearer HTTP +
 * 有界 JSON 读取，与模型过滤 / 模型领钥同一套鉴权与端点解析（`resolvePsbEndpoint`）。
 * 路径拼接**不要**走 `remote-workspace/psbEndpoint.ts` 的 `resolvePsbUrl`——那条只允许
 * `/api/cindy/remote/` 命名空间。
 */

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

/** 读取总等待上限（含取令牌）：读一次就完的清单类接口，与模型过滤同一档（2s）。 */
const MEKA_SESSION_PROMPTS_TIMEOUT_MS = 2_000;

/** 响应体上限（过滤口 512 KiB 同档）。 */
const MEKA_SESSION_PROMPTS_RESPONSE_BYTES = 512 * 1024;

/** 条目数上限：防止服务端异常返回把 system 前缀撑爆。 */
const MEKA_SESSION_PROMPTS_MAX_ENTRIES = 200;

/** PSB 的写入校验上限（`MEKA_SESSION_PROMPT_LIMITS`：标题 120 / 正文 20,000 UTF-16）。 */
const MEKA_SESSION_PROMPT_MAX_TITLE = 120;
const MEKA_SESSION_PROMPT_MAX_CONTENT = 20_000;

/**
 * 不允许出现在标题/正文里的字符：C0（保留 `\t`/`\n`/`\r`）、DEL、C1、Unicode 行分隔符与
 * 双向控制符。命中即视为来源异常，整包丢弃（防用换行分隔符/不可见字符绕过 marker 中和）。
 */
const MEKA_SESSION_PROMPT_CONTROL_CHARS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

const log = createLogger('meka-session-prompts');

function workspaceTypeOf(input: MekaSessionPromptInput): MekaSessionWorkspaceType | undefined {
  const type = input.workspaceType;
  // 运行期白名单：只有闭集里的值才会发出去，其它（含被 `as` 绕过的脏值）按「不区分」处理。
  return type === 'local' || type === 'remote' ? type : undefined;
}

/** 正文/标题里出现本次 Bearer token 视为来源异常（内容会进 system prompt 并送往模型供应商）。 */
function reflectsToken(value: string, token: string): boolean {
  return token.length >= 8 && value.includes(token);
}

/**
 * 解析响应信封并校验形状。
 *
 * 分两类处理：
 * - **结构错误**（信封/`data.prompts` 形状、条目非对象、`id` 非正整数、字段类型不对、超长、
 *   控制字符、token 反射）⇒ **整包丢弃**：来源已不可信，不能注入半份配置；
 * - **内容级空条目**（`content` 只有空白）⇒ 跳过该条（合法 PSB 写入不会出现，但单条脏数据
 *   不应让整个功能静默失效）。
 *
 * 范围字段 `workspace` / `workspaceType` 与时间戳一律忽略（0.1.147 起可能为 `null`）。
 */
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
    // 标题按单行渲染契约：带换行/行分隔符的标题一律视为来源异常（防伪造 marker 行）。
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
  /**
   * 读一次当前会话适用的提示词。
   *
   * 返回 `null` 表示「本会话没有可注入的会话语义提示词」或「这次读取不值得重试」：
   * 未登录 / 非组织 membership / PSB 不可达 / 401 / 403 / 400（旧 PSB 还没放开可选参数）/
   * 畸形响应 / 超时，全部归一到 `null`，由调用方按「不注入」处理。
   */
  async function read(
    input: MekaSessionPromptInput = {},
  ): Promise<MekaSessionPromptEntry[] | null> {
    const scope = readMekaPsbModelScope(deps);
    if ('state' in scope) {
      log.debug('meka session prompts skipped', { stage: scope.stage, reason: scope.reason });
      return null;
    }
    // 等待令牌/请求期间可能换账号或换站点：返回前必须复核身份快照还是同一次。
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
      // 三态：明确本地 / 明确远程才带参数；无法判定时**不传**（PSB 按「不区分」处理）。
      if (workspaceType) url.searchParams.set('workspaceType', workspaceType);
      response = await requestMekaBearerJson(deps.fetch, url, 'GET', auth.token, signal);
      if (signal.aborted || !isCurrent()) {
        mekaCancelResponse(response);
        if (signal.aborted) log.debug('meka session prompts skipped', { stage: 'timeout' });
        return null;
      }
      const failure = mekaBearerHttpFailure(response, url);
      if (failure) {
        // 401 = token 失效：只失效缓存、不重放（下一次会话启动会重新取）；400 = 旧 PSB 仍要求
        // 必填参数。都不值得在这里重试或打断启动。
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
      // 诊断用：只记条数、总字符数与工作区类型，**永不记正文/标题**。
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
          // 本地到点 abort 与真实请求错误要分开归因，否则排障会误判 PSB。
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
