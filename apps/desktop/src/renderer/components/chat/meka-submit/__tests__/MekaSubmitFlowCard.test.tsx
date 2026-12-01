// @vitest-environment jsdom
/**
 * 新版 Meka 提交流程卡的 renderer 契约测试。
 *
 * 覆盖宿主两态（user 展开 / agent 收起 / suspended 墓碑 / receipt 历史回执）、
 * footer 动作上限与溢出菜单、scope 选择 JSON 派发、派发失败回滚以及旧卡不出现的
 * 结构边界。真实 HTML 画布由模块替身代替；main 侧载荷校验、动作门禁与持久化不在
 * 本文件（见 ghostCardStore.test.ts 与 main 侧测试）。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MekaFlowAction, MekaFlowView } from '../../../../../shared/mekaSubmitFlow';
import type { MekaSubmitScope } from '../../../../../shared/mekaSubmitScope';
import { MekaSubmitFlowCard } from '../MekaSubmitFlowCard';
import { resolveMekaSubmitScopeAction } from '../MekaSubmitScopeBody';

const mekaStore = vi.hoisted(() => ({
  projection: { active: undefined, receipts: [] } as unknown,
}));
const mekaDispatch = vi.hoisted(() => vi.fn(async () => ({ ok: true }) as { ok: boolean }));
const mekaScopeRead = vi.hoisted(() => vi.fn(async () => null as unknown));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => key + (values ? ':' + JSON.stringify(values) : ''),
  }),
}));

vi.mock('@/cindy-brain/ghostCardStore', () => ({
  getGhostCardSnapshot: () => ({}),
  projectMekaSubmitFlows: () => mekaStore.projection,
}));

vi.mock('@/cindy-brain/ghostCardActions', () => ({
  dispatchGhostCardAction: mekaDispatch,
}));

vi.mock('@/contexts/dataOwnerGeneration', () => ({
  getDataOwnerGeneration: () => 1,
  isDataOwnerGenerationCurrent: () => true,
}));

vi.mock('../../GhostToolCard', () => ({
  MekaFlowHtmlBody: ({ html, receipt }: { html: string; receipt?: boolean }) => (
    <div data-testid="flow-html" data-receipt={receipt ? '1' : undefined}>{html}</div>
  ),
}));

const mekaCardHtml = '<p>persisted flow body</p>';
const mekaCallId = 'call-1';
const mekaSessionId = 'task-1';

const mekaScope: MekaSubmitScope = {
  scopeToken: 'scope-1',
  targetLabel: 'Cindy/ExampleRepository',
  files: [
    { id: 'one', path: 'README.md', selected: false, suggested: false },
    { id: 'two', path: 'Source/Preview.uasset', selected: false, suggested: false },
  ],
  actions: {
    batchAction: 'm1a2b3c4d:continue:r7',
    back: 'm1a2b3c4d:back:r7',
    skip: 'm1a2b3c4d:skip:r7',
    cancel: 'm1a2b3c4d:cancel:r7',
  },
};

const mekaActions = [
  { id: 'm1a2b3c4d:save:r7', label: '保存选择', variant: 'secondary' as const },
  { id: 'm1a2b3c4d:cancel:r7', label: '先不提交', variant: 'danger' as const },
  { id: 'm1a2b3c4d:continue:r7', label: '继续', variant: 'primary' as const },
];

function mekaView(overrides: Partial<MekaFlowView> = {}): MekaFlowView {
  return {
    runId: 'run-1',
    cardSeq: 7,
    revision: 'r7',
    phase: 'user',
    stage: { index: 2, total: 4, title: '选择提交文件' },
    status: { text: '等待你选择' },
    actions: mekaActions,
    bodyKind: 'html',
    ...overrides,
  };
}

function mekaProject(view: MekaFlowView) {
  mekaStore.projection = {
    active: {
      callId: mekaCallId,
      entry: { status: 'ready', ghostId: 'meka-submit', html: mekaCardHtml, height: 150 },
      view,
      restored: false,
    },
    receipts: [],
  };
}

function mekaRender(view: MekaFlowView) {
  mekaProject(view);
  return render(<MekaSubmitFlowCard view={view} html={mekaCardHtml} callId={mekaCallId} sessionId={mekaSessionId} />);
}

function mekaFooter() {
  return document.querySelector('[data-meka-flow-footer]');
}

beforeEach(() => {
  mekaDispatch.mockClear();
  mekaDispatch.mockResolvedValue({ ok: true });
  mekaScopeRead.mockReset();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { ghosts: { getMekaSubmitScope: mekaScopeRead } },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'electronAPI');
});

describe('MekaSubmitFlowCard', () => {
  it('renders the user state with step, status and native footer actions', () => {
    const view = mekaView({ status: { text: '等待你选择', busy: true } });
    const { container } = mekaRender(view);
    expect(screen.getByText(/mekaSubmitFlow\.step/)).toBeTruthy();
    expect(screen.getByText('选择提交文件')).toBeTruthy();
    expect(screen.getByText('等待你选择')).toBeTruthy();
    expect(container.querySelector('[data-meka-flow-state="user"]')).toBeTruthy();
    expect(container.querySelector('[data-meka-flow-busy]')).toBeTruthy();
    expect(container.querySelector('[data-meka-flow-body]')).toBeTruthy();
    expect(screen.getByTestId('flow-html').dataset.receipt).toBeUndefined();
    for (const label of ['保存选择', '先不提交', '继续']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(mekaFooter()?.querySelectorAll('button')).toHaveLength(3);
  });

  it('dispatches a clicked footer action once and keeps the draft on failure', async () => {
    const { unmount } = mekaRender(mekaView());
    fireEvent.click(screen.getByRole('button', { name: '保存选择' }));
    await waitFor(() => expect(mekaDispatch).toHaveBeenCalledWith(mekaCallId, 'm1a2b3c4d:save:r7', {}));
    expect(mekaDispatch).toHaveBeenCalledTimes(1);
    unmount();

    mekaDispatch.mockClear();
    mekaDispatch.mockResolvedValue({ ok: false });
    mekaRender(mekaView());
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('button', { name: '继续' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('keeps six right-side role actions direct next to cancel', () => {
    const view = mekaView({
      actions: [
        { id: 'm1a2b3c4d:save:r7', label: '保存选择', variant: 'secondary', role: 'secondary' },
        { id: 'm1a2b3c4d:extra1:r7', label: '额外一', variant: 'secondary', role: 'secondary' },
        { id: 'm1a2b3c4d:extra2:r7', label: '额外二', variant: 'secondary', role: 'secondary' },
        { id: 'm1a2b3c4d:advice:r7', label: '请 Agent 给建议', variant: 'quiet', role: 'advice' },
        { id: 'm1a2b3c4d:back:r7', label: '上一步', variant: 'secondary', role: 'back' },
        { id: 'm1a2b3c4d:continue:r7', label: '确定', variant: 'primary', role: 'primary' },
        { id: 'm1a2b3c4d:cancel:r7', label: '暂不提交', variant: 'danger', role: 'cancel' },
      ],
    });
    mekaRender(view);
    const footerButtons = [...(mekaFooter()?.querySelectorAll('button') ?? [])].map(button => button.textContent);
    expect(footerButtons).toEqual(['暂不提交', '保存选择', '额外一', '额外二', '请 Agent 给建议', '上一步', '确定']);
  });

  it('renders at most six direct actions and moves the rest into the more menu', async () => {
    const overflowAction = { id: 'm1a2b3c4d:advice:r7', label: '让 Agent 给建议', variant: 'quiet' as const };
    const extraActions = [
      { id: 'm1a2b3c4d:extra1:r7', label: '额外一', variant: 'secondary' as const },
      { id: 'm1a2b3c4d:extra2:r7', label: '额外二', variant: 'secondary' as const },
    ];
    const view = mekaView({
      actions: [...mekaActions, { id: 'm1a2b3c4d:back:r7', label: '返回', variant: 'secondary' }, overflowAction, ...extraActions],
    });
    mekaRender(view);
    const footerButtons = [...(mekaFooter()?.querySelectorAll('button') ?? [])].map(button => button.textContent);
    expect(footerButtons).toEqual([
      '保存选择', '先不提交', '继续', '返回', '让 Agent 给建议', '额外一', 'mekaSubmitFlow.moreActions',
    ]);
    expect(screen.queryByRole('button', { name: '额外二' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('button', { name: 'mekaSubmitFlow.moreActions' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: '额外二' }));
    await waitFor(() => expect(mekaDispatch).toHaveBeenCalledWith(mekaCallId, 'm1a2b3c4d:extra2:r7', {}));
  });

  it('lays out role-based footer actions in the fixed order: cancel left, then secondary, advice, back, primary', () => {
    const view = mekaView({
      actions: [
        { id: 'm1a2b3c4d:continue:r7', label: '继续', variant: 'primary', role: 'primary' },
        { id: 'm1a2b3c4d:advice:r7', label: '让 Agent 给建议', variant: 'quiet', role: 'advice' },
        { id: 'm1a2b3c4d:save:r7', label: '保存选择', variant: 'secondary', role: 'secondary' },
        { id: 'm1a2b3c4d:back:r7', label: '上一步', variant: 'secondary', role: 'back' },
        { id: 'm1a2b3c4d:cancel:r7', label: '暂不提交', variant: 'secondary', role: 'cancel' },
      ],
    });
    mekaRender(view);
    const footerButtons = [...(mekaFooter()?.querySelectorAll('[data-meka-flow-footer-actions] button') ?? [])];
    expect(footerButtons.map(button => button.textContent))
      .toEqual(['暂不提交', '保存选择', '让 Agent 给建议', '上一步', '继续']);
    // 取消固定红色，不依赖插件给 danger variant。
    expect(footerButtons[0]?.className).toContain('text-[var(--text-danger)]');
    // 固定位仍按动作 id 派发。
    fireEvent.click(footerButtons[3]!);
    expect(mekaDispatch).toHaveBeenCalledWith(mekaCallId, 'm1a2b3c4d:back:r7', {});
  });

  it('keeps zero-selected continue disabled, keeps cancel enabled and sends the scope selection as batch JSON', async () => {
    mekaScopeRead.mockResolvedValue(mekaScope);
    const view = mekaView({
      bodyKind: 'scope',
      actions: [
        { id: 'm1a2b3c4d:continue:r7', label: '继续', variant: 'primary', role: 'primary' },
        { id: 'm1a2b3c4d:back:r7', label: '返回', variant: 'secondary', role: 'back' },
        { id: 'm1a2b3c4d:skip:r7', label: '跳过此仓库', variant: 'secondary', role: 'secondary' },
        { id: 'm1a2b3c4d:cancel:r7', label: '取消提交', variant: 'danger', role: 'cancel' },
      ],
    });
    const { container } = mekaRender(view);
    const readme = await screen.findByRole('checkbox', { name: 'README.md' });
    expect(mekaScopeRead).toHaveBeenCalledWith(mekaSessionId, mekaCallId);
    // 扁平列表用仓内相对路径（目录 muted + 文件名），重名文件可区分。
    expect(container.textContent).toContain('Source/Preview.uasset');
    const next = screen.getByRole('button', { name: '继续' }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    // role 固定位：取消最左，右侧 secondary → back → primary。
    const footerButtons = [...(mekaFooter()?.querySelectorAll('[data-meka-flow-footer-actions] button') ?? [])]
      .map(button => button.textContent);
    expect(footerButtons).toEqual(['取消提交', '跳过此仓库', '返回', '继续']);
    expect((screen.getByRole('button', { name: '取消提交' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'mekaSubmitScope.useCard' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'mekaSubmitScope.title' })).toBeNull();
    await act(async () => { fireEvent.click(readme); });
    await waitFor(() => expect((screen.getByRole('button', { name: '继续' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    await waitFor(() => expect(mekaDispatch).toHaveBeenCalledWith(
      mekaCallId,
      'm1a2b3c4d:continue:r7',
      { prompt: JSON.stringify({ scopeToken: 'scope-1', selection: '10', intent: 'continue' }) },
    ));
  });

  it('defaults suggested files to selected and keeps a manual deselection', async () => {
    mekaScopeRead.mockResolvedValue({
      ...mekaScope,
      files: [
        { id: 'one', path: 'README.md', selected: false, suggested: true },
        { id: 'two', path: 'Source/Preview.uasset', selected: false, suggested: false },
      ],
    });
    mekaRender(mekaView({ bodyKind: 'scope' }));
    const readme = await screen.findByRole('checkbox', { name: 'README.md' });
    expect((readme as HTMLInputElement).checked).toBe(true);
    // 用户手动取消“建议”文件后保持取消（effect 不会重新勾上）。
    fireEvent.click(readme);
    await waitFor(() => expect((readme as HTMLInputElement).checked).toBe(false));
    await act(async () => { await Promise.resolve(); });
    expect((readme as HTMLInputElement).checked).toBe(false);
  });

  it('refetches the native scope when the same call keeps the next card revision', async () => {
    mekaScopeRead
      .mockResolvedValueOnce(mekaScope)
      .mockResolvedValueOnce({
        ...mekaScope,
        scopeToken: 'scope-2',
        files: [{ id: 'three', path: 'Docs/New.md', selected: true, suggested: false }],
        actions: { batchAction: 'm1a2b3c4d:continue:r8' },
      });
    const first = mekaView({
      bodyKind: 'scope',
      actions: [{ id: 'm1a2b3c4d:continue:r7', label: '继续', variant: 'primary' }],
    });
    const { rerender } = mekaRender(first);
    await screen.findByRole('checkbox', { name: 'README.md' });
    const next = mekaView({
      cardSeq: 8,
      revision: 'r8',
      bodyKind: 'scope',
      actions: [{ id: 'm1a2b3c4d:continue:r8', label: '继续', variant: 'primary' }],
    });
    mekaProject(next);
    rerender(<MekaSubmitFlowCard view={next} html={mekaCardHtml} callId={mekaCallId} sessionId={mekaSessionId} />);
    expect(await screen.findByRole('checkbox', { name: 'Docs/New.md' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'README.md' })).toBeNull();
    expect(mekaScopeRead).toHaveBeenCalledTimes(2);
  });

  it('maps scope footer actions to direct ids or batch intents', () => {
    expect(resolveMekaSubmitScopeAction(mekaScope, { id: 'm1a2b3c4d:cancel:r7' })).toEqual({ kind: 'direct', actionId: 'm1a2b3c4d:cancel:r7' });
    expect(resolveMekaSubmitScopeAction(mekaScope, { id: 'm1a2b3c4d:skip:r7' })).toEqual({ kind: 'direct', actionId: 'm1a2b3c4d:skip:r7' });
    expect(resolveMekaSubmitScopeAction(mekaScope, { id: 'm1a2b3c4d:back:r7' })).toEqual({ kind: 'batch', intent: 'back' });
    expect(resolveMekaSubmitScopeAction(mekaScope, { id: 'm1a2b3c4d:save:r7' })).toEqual({ kind: 'batch', intent: 'save' });
    expect(resolveMekaSubmitScopeAction(mekaScope, { id: 'm1a2b3c4d:continue:r7' })).toEqual({ kind: 'batch', intent: 'continue' });
    expect(resolveMekaSubmitScopeAction(mekaScope, { id: 'm1a2b3c4d:handoff:r7' })).toEqual({ kind: 'direct', actionId: 'm1a2b3c4d:handoff:r7' });
    // 插件声明 intent 时优先生效（continue=fl:done / save=fl:batch / back=bk）。
    expect(resolveMekaSubmitScopeAction(mekaScope, { id: 'm1a2b3c4d:fl:done:r7', intent: 'continue' }))
      .toEqual({ kind: 'batch', intent: 'continue' });
    expect(resolveMekaSubmitScopeAction(mekaScope, { id: 'm1a2b3c4d:fl:batch:r7', intent: 'save' }))
      .toEqual({ kind: 'batch', intent: 'save' });
    expect(resolveMekaSubmitScopeAction(mekaScope, { id: 'm1a2b3c4d:bk:r7', intent: 'back' }))
      .toEqual({ kind: 'batch', intent: 'back' });
  });

  it.each([
    ['continue', 'm1a2b3c4d:fl:done:r7'],
    ['save', 'm1a2b3c4d:fl:batch:r7'],
    ['back', 'm1a2b3c4d:bk:r7'],
  ] as const)('sends the declared scope intent %s through batchAction', async (intent, actionId) => {
    mekaScopeRead.mockResolvedValue(mekaScope);
    mekaRender(mekaView({
      bodyKind: 'scope',
      actions: [{ id: actionId, label: '执行', variant: 'primary', intent }],
    }));
    const readme = await screen.findByRole('checkbox', { name: 'README.md' });
    await act(async () => { fireEvent.click(readme); });
    await waitFor(() => expect((screen.getByRole('button', { name: '执行' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '执行' }));
    await waitFor(() => expect(mekaDispatch).toHaveBeenCalledWith(
      mekaCallId,
      mekaScope.actions.batchAction,
      { prompt: JSON.stringify({ scopeToken: 'scope-1', selection: '10', intent }) },
    ));
  });

  it('asks for the declared prompt in the fixed footer input slot and cancels without dispatch', async () => {
    const promptAction = { id: 'm1a2b3c4d:ask:r7', label: '让 Agent 补充', prompt: '输入补充说明' };
    const { unmount } = mekaRender(mekaView({ actions: [...mekaActions, promptAction] }));
    fireEvent.click(screen.getByRole('button', { name: promptAction.label }));
    expect(mekaDispatch).not.toHaveBeenCalled();
    // 固定输入槽出现在按钮行上方；按钮行保留但其它动作禁用。
    expect(document.querySelector('[data-meka-flow-footer-input]')).toBeTruthy();
    expect((screen.getByRole('button', { name: '保存选择' }) as HTMLButtonElement).disabled).toBe(true);
    const input = screen.getByRole('textbox', { name: '输入补充说明' });
    fireEvent.change(input, { target: { value: '  请优先处理 README  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(mekaDispatch).toHaveBeenCalledWith(
      mekaCallId, promptAction.id, { prompt: '请优先处理 README' },
    ));
    unmount();

    mekaDispatch.mockClear();
    mekaRender(mekaView({ actions: [promptAction] }));
    fireEvent.click(screen.getByRole('button', { name: promptAction.label }));
    fireEvent.change(screen.getByRole('textbox', { name: '输入补充说明' }), { target: { value: '不要发出' } });
    fireEvent.click(screen.getByRole('button', { name: 'chat.mivoAction.promptCancel' }));
    expect(mekaDispatch).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect((screen.getByRole('button', { name: promptAction.label }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('selects a single choice locally and dispatches it only from the footer confirm action', async () => {
    mekaRender(mekaView({
      bodyKind: 'choices',
      status: undefined,
      choices: {
        mode: 'single',
        note: 'Agent 解读：第二个候选更贴近当前上下文。',
        options: [
          { id: 'a', label: '候选 A', actionId: 'm1a2b3c4d:pick-a:r7' },
          { id: 'b', label: '候选 B', detail: '更贴近上下文', actionId: 'm1a2b3c4d:pick-b:r7' },
          { id: 'c', label: '候选 C', disabled: true, actionId: 'm1a2b3c4d:pick-c:r7' },
        ],
      },
      actions: [
        { id: 'm1a2b3c4d:cancel:r7', label: '暂不提交', variant: 'danger', role: 'cancel' },
        { id: 'm1a2b3c4d:confirm:r7', label: '确定', variant: 'primary', role: 'primary', choice: true },
      ],
    }));
    expect(screen.getByText('Agent 解读：第二个候选更贴近当前上下文。')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'mekaSubmitFlow.choicesLabel' })).toBeTruthy();
    const rows = document.querySelectorAll<HTMLButtonElement>('[data-meka-choice-row]');
    expect(rows).toHaveLength(3);
    expect(rows[2]?.disabled).toBe(true);
    const confirm = screen.getByRole('button', { name: '确定' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    // 点行只改本地单选态，不派发；footer 固定位：取消最左、确定最右。
    fireEvent.click(screen.getByRole('button', { name: /候选 B/ }));
    expect(mekaDispatch).not.toHaveBeenCalled();
    expect(rows[1]?.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(confirm.disabled).toBe(false));
    const footerButtons = [...(mekaFooter()?.querySelectorAll('[data-meka-flow-footer-actions] button') ?? [])]
      .map(button => button.textContent);
    expect(footerButtons).toEqual(['暂不提交', '确定']);
    fireEvent.click(confirm);
    await waitFor(() => expect(mekaDispatch).toHaveBeenCalledWith(mekaCallId, 'm1a2b3c4d:pick-b:r7', {}));
  });

  it('preselects the only available single choice and the plugin-marked single choice', async () => {
    const chooseActions: MekaFlowAction[] = [
      { id: 'm1a2b3c4d:cancel:r7', label: '暂不提交', variant: 'danger', role: 'cancel' },
      { id: 'm1a2b3c4d:confirm:r7', label: '确定', variant: 'primary', role: 'primary', choice: true },
    ];
    const first = mekaRender(mekaView({
      bodyKind: 'choices',
      choices: {
        mode: 'single',
        options: [
          { id: 'only', label: '唯一候选', actionId: 'm1a2b3c4d:pick-only:r7' },
          { id: 'blocked', label: '不可用候选', disabled: true, actionId: 'm1a2b3c4d:pick-blocked:r7' },
        ],
      },
      actions: chooseActions,
    }));
    const rows = document.querySelectorAll<HTMLButtonElement>('[data-meka-choice-row]');
    expect(rows[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(rows[1]?.getAttribute('aria-pressed')).toBe('false');
    const confirm = screen.getByRole('button', { name: '确定' }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    first.unmount();

    mekaRender(mekaView({
      bodyKind: 'choices',
      choices: {
        mode: 'single',
        options: [
          { id: 'a', label: '候选 A', actionId: 'm1a2b3c4d:pick-a:r7' },
          { id: 'b', label: '候选 B', selected: true, actionId: 'm1a2b3c4d:pick-b:r7' },
        ],
      },
      actions: chooseActions,
    }));
    const markedRows = document.querySelectorAll<HTMLButtonElement>('[data-meka-choice-row]');
    expect(markedRows[0]?.getAttribute('aria-pressed')).toBe('false');
    expect(markedRows[1]?.getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByRole('button', { name: '确定' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('packs the multi choice selection into the footer confirmation prompt', async () => {
    mekaRender(mekaView({
      bodyKind: 'choices',
      choices: {
        mode: 'multi',
        note: '选择参与评审的成员。',
        options: [
          { id: 'a', label: 'Alice', selected: true },
          { id: 'b', label: 'Bob' },
          { id: 'c', label: 'Carol' },
        ],
      },
      actions: [
        { id: 'm1a2b3c4d:confirm:r7', label: '确认评审人', variant: 'primary', selection: true },
        { id: 'm1a2b3c4d:cancel:r7', label: '取消提交', variant: 'danger' },
      ],
    }));
    expect(screen.getByText('mekaSubmitFlow.selectedCount:{"count":1}')).toBeTruthy();
    const confirm = screen.getByRole('button', { name: '确认评审人' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    // 取消全部勾选后确认动作禁用；再次勾选后恢复，并只带当前选中的 id。
    fireEvent.click(screen.getByRole('checkbox', { name: 'Alice' }));
    await waitFor(() => expect(screen.getByText('mekaSubmitFlow.selectedCount:{"count":0}')).toBeTruthy());
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bob' }));
    await waitFor(() => expect(screen.getByText('mekaSubmitFlow.selectedCount:{"count":1}')).toBeTruthy());
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(mekaDispatch).toHaveBeenCalledWith(
      mekaCallId,
      'm1a2b3c4d:confirm:r7',
      { prompt: JSON.stringify({ selected: ['b'] }) },
    ));
  });

  it('locks the agent row and turns suspended into a paused tombstone', () => {
    const agent = mekaView({ phase: 'agent', status: { text: '正在处理变更…', busy: true }, actions: [] });
    const { container, rerender } = mekaRender(agent);
    expect(container.querySelector('[data-meka-flow-state="agent"]')).toBeTruthy();
    expect(container.querySelector('[data-meka-flow-body]')).toBeNull();
    expect(mekaFooter()).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByText('正在处理变更…')).toBeTruthy();
    expect(container.querySelector('[data-meka-flow-busy]')).toBeTruthy();

    const suspended = mekaView({ phase: 'agent', status: undefined, actions: [], suspended: true });
    mekaProject(suspended);
    rerender(<MekaSubmitFlowCard view={suspended} html={mekaCardHtml} callId={mekaCallId} sessionId={mekaSessionId} />);
    expect(screen.getByText('mekaSubmitFlow.paused')).toBeTruthy();
    expect(container.querySelector('[data-meka-flow-busy]')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('renders a receipt without actions and with its static body', () => {
    const receipt = mekaView({ phase: 'receipt', status: { text: '已提交' }, actions: [] });
    const { container } = mekaRender(receipt);
    expect(container.querySelector('[data-meka-flow-state="receipt"]')).toBeTruthy();
    expect(screen.getByText('mekaSubmitFlow.receiptTitle')).toBeTruthy();
    expect(screen.getByText('已提交')).toBeTruthy();
    expect(mekaFooter()).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByTestId('flow-html').dataset.receipt).toBe('1');
  });
});
