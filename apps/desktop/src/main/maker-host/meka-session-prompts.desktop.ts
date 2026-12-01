/**
 * PSB 会话提示词的 main 侧装配（desktop 专用）。
 *
 * 与 `meka-model-supply.desktop.ts` 同一套依赖注入：身份快照、Connection 取令牌、
 * PSB 站点根（`resolvePsbEndpoint`，正式／测试唯一开关）与出网 fetch。业务本身在
 * `meka-psb/mekaPsbSessionPrompts.ts`，这里只回答「注入层从哪拿数据」。
 *
 * 注册时机：main 启动期（`bootstrap-electron.ts`，与 Meka 模型供应同一段）。未注册时
 * 注入层不请求、不写入，等于零影响。
 */

import { getAuthState } from '../authManager.js';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { getConnectionTokenProvider } from '../cindy-brain/index.js';
import { registerMekaSessionPromptSource } from '../meka-injection/mekaSessionPromptSource.js';
import { createMekaSessionPromptReader } from '../meka-psb/mekaPsbSessionPrompts.js';
import type { MekaPsbModelAccessDeps } from '../meka-psb/mekaPsbModelAccess.js';
import { resolvePsbEndpoint } from '../remote-workspace/psbEndpoint.js';
import type {
  MekaSessionPromptEntry,
  MekaSessionPromptInput,
} from '../meka-injection/mekaInjectionTypes.js';

const mekaSessionPromptDeps: MekaPsbModelAccessDeps = {
  getAuthState,
  getPsbOrigin: () => resolvePsbEndpoint().origin,
  isOwnerTransitioning: isAppSessionBoundaryPending,
  tokens: {
    getToken: (input) => getConnectionTokenProvider().getToken(input),
    invalidate: (input) => getConnectionTokenProvider().invalidate(input),
  },
  // 与 `/api/meka/**` 既有两条业务（模型供应 / 模型过滤）同口径：直连 fetch，不走系统代理。
  fetch: (input, init) => globalThis.fetch(input, init),
};

/** 读一次当前会话适用的 PSB 会话提示词；失败 / 空 → `null`（注入层按不注入处理）。 */
export function readMekaPsbSessionPrompts(
  input: MekaSessionPromptInput = {},
): Promise<MekaSessionPromptEntry[] | null> {
  return createMekaSessionPromptReader(mekaSessionPromptDeps).read(input);
}

/** main 启动期调用一次：把生产数据源注册进 Meka 注入层（进程级注册，不需要撤销）。 */
export function startMekaSessionPromptSource(): void {
  registerMekaSessionPromptSource(readMekaPsbSessionPrompts);
}
