/**
 * WL-31「新建本机 Meka 助理会话前提示 Meka 插件更新」的调用点接线契约（2026-11-30）。
 *
 * 生产入口只有三处：侧栏普通 / 正式流程两个「新建对话」动作，以及草稿页工作区选择器
 * 选中 Meka 项目（`source === 'meka-project'`）。「切换、返回或重新打开已有会话不得触发」
 * 是**调用点接线**：已有会话的点击走的是另一条路径，没有单个模块的运行时能断言它。
 *
 * 行为级覆盖（有更新时先问、「去更新」停止新建并跳插件页、「继续」继续新建、无更新静默、
 * 市场不可达 fail-open、`ghosts:changed` 后立即重读）在 unit tier 的
 * `mekaPluginUpdatePrompt.test.tsx`；本文件只补「这些入口是否仍然接着确认」。
 *
 * 为什么在 guard tier：断言的是跨文件调用点接线，不是单一模块的运行期行为；
 * `scripts/check-test-hygiene.mjs` 的 source-read 规则只允许这类静态契约出现在
 * `scripts/test-workspaces.config.mjs` 的 `desktopGuardInclude` 白名单里。
 * 规则与不变量见 `docs/dev-rules/meka-whitelist-verification.md` WL-31。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const read = (relative: string): string =>
  readFileSync(resolve(__dirname, relative), 'utf8').replace(/\r\n/g, '\n');

const sidebarUpperSource = read('../CCAgentSidebarUpper.tsx');
const newMakerDraftSource = read('../NewMakerDraftRoute.tsx');

/** 提示返回 false（用户选择「去更新」）时，新建动作必须停下，不能再建草稿。 */
const CONFIRM_CALL = 'if (!(await confirmBeforeNewMekaSession())) return;';

describe('Meka plugin update prompt wiring', () => {
  it('asks before both sidebar new-session actions and nowhere else in the sidebar', () => {
    expect(sidebarUpperSource).toContain(
      "import { useMekaPluginUpdatePrompt } from './hooks/useMekaPluginUpdatePrompt';",
    );
    expect(sidebarUpperSource).toContain(
      'const { confirmBeforeNewMekaSession } = useMekaPluginUpdatePrompt();',
    );
    // 侧栏里只允许两个调用点：已有会话的点击 / 切换 / 返回路径不得接确认。
    const calls = [...sidebarUpperSource.matchAll(/await confirmBeforeNewMekaSession\(\)/g)].map(
      (match) => match.index ?? -1,
    );
    expect(calls).toHaveLength(2);

    // 两个入口各自在打开草稿之前先问，不是把确认挂到别处。
    const regularStart = sidebarUpperSource.indexOf('const handleCreateRegularMeka =');
    const formalStart = sidebarUpperSource.indexOf('const handleCreateFormalMeka =');
    expect(regularStart).toBeGreaterThan(-1);
    expect(formalStart).toBeGreaterThan(regularStart);
    expect(calls[0]).toBeGreaterThan(regularStart);
    expect(calls[0]).toBeLessThan(formalStart);
    expect(calls[1]).toBeGreaterThan(formalStart);
    const regularHandler = sidebarUpperSource.slice(regularStart, formalStart);
    const formalEnd = sidebarUpperSource.indexOf('\n  });', formalStart);
    expect(formalEnd).toBeGreaterThan(calls[1]);
    const formalHandler = sidebarUpperSource.slice(formalStart, formalEnd);
    for (const [handler, nextAction] of [
      [regularHandler, "navigate('/cc-agent/new'"],
      [formalHandler, 'setFormalMekaProject(project)'],
    ]) {
      const confirmAt = handler.indexOf(CONFIRM_CALL);
      expect(confirmAt).toBeGreaterThanOrEqual(0);
      expect(handler.indexOf(nextAction)).toBeGreaterThan(confirmAt);
    }
  });

  it('asks before switching the draft when a Meka project is selected', () => {
    expect(newMakerDraftSource).toContain(
      "import { useMekaPluginUpdatePrompt } from './hooks/useMekaPluginUpdatePrompt';",
    );
    const branchStart = newMakerDraftSource.indexOf("if (source === 'meka-project') {");
    expect(branchStart).toBeGreaterThan(-1);
    const confirmAt = newMakerDraftSource.indexOf(CONFIRM_CALL, branchStart);
    expect(confirmAt).toBeGreaterThan(branchStart);
    // 确认通过后才读取项目并切到该草稿；返回 false 时根本走不到这里。
    expect(
      newMakerDraftSource.indexOf('mekaSelection.projects.find', confirmAt),
    ).toBeGreaterThan(confirmAt);
  });
});
