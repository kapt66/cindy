/**
 * PSB 会话提示词的**进程级数据源注册点**（注入层内部，不是第二个注入入口）。
 *
 * 为什么是注册而不是在 `mekaResolvePlan.ts` 里静态 import PSB/鉴权模块：
 * - 注入层在 8 个启动路径上被调用（桌面 / IM / hook / Goal），逐个改调用点只为传一个
 *   可选数据源，会把「首次启动注入」这件事分散到各处；
 * - PSB 读取实现要拿 `authManager` / `cindy-brain` 的 Connection token / 系统代理端点，
 *   注入层只应依赖 `localDb` 这一层。把实现放在 main 侧启动期注册，保持依赖方向不变
 *   （与 `meka-runtime-mcp.ts` 的进程级注册同一模式）。
 *
 * 语义：**没有注册源 = 零影响**（不请求、不写 prompt）。测试用 `deps.readSessionPrompts`
 * 直接注入假实现，不依赖本注册表。
 */

import type { MekaSessionPromptReader } from './mekaInjectionTypes.js';

let registered: MekaSessionPromptReader | undefined;

/** 注册进程级数据源；传 `undefined` 可撤销（退出 / 测试清理）。 */
export function registerMekaSessionPromptSource(reader: MekaSessionPromptReader | undefined): void {
  registered = reader;
}
export function getMekaSessionPromptSource(): MekaSessionPromptReader | undefined {
  return registered;
}
