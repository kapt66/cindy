/**
 * Meka 声明式流程卡：载荷校验 + 宿主状态机（两态/动作世代/墓碑/回执）。
 * 用纯 DI 假时钟，不碰 Electron；只测新流程，旧 HTML 卡路径由 cardService.test.ts 覆盖。
 */
import { describe, expect, it, vi } from 'vitest';

import { GhostCardService, type GhostCardRow, type GhostCardServiceDeps } from '../cardService';
import { mekaFlowViewOf, parseMekaFlowUi } from '../mekaSubmitFlow';
import { mekaDevSyntheticConfirmActionId, mekaSubmitHandoffRevision } from '../mekaSubmitApproval';
import {
  MEKA_SUBMIT_FLOW_UI_KIND,
  markMekaFlowMeta,
  mekaFlowMetaOf,
  readMekaFlowMeta,
} from '../../../shared/mekaSubmitFlow';
import { readMekaSubmitCard } from '../../../shared/mekaSubmitCard';
import { sanitizeGhostCardHtml } from '../cardSanitizer';

const RUN = 'run-mf3k2-1a2b3c4d';
const GHOST = 'registered-submit-instance';
const call = {
  ghostId: GHOST, tool: 'submit', toolUseId: null, mekaSubmitModelCall: true,
  sessionId: 'task', sessionInstanceId: 'live-instance', remoteHostId: null,
};

function makeService(overrides: Partial<GhostCardServiceDeps> = {}) {
  let nowMs = 1_000_000;
  const persist = vi.fn(async (_row: GhostCardRow) => {});
  const broadcast = vi.fn();
  const deps: GhostCardServiceDeps = {
    hasCardSlot: () => true,
    sanitize: (html: string) => ({ ok: true, html: `S:${html}` }),
    persist,
    broadcast,
    now: () => nowMs,
    ...overrides,
  };
  const svc = new GhostCardService(deps);
  return {
    svc, persist, broadcast,
    advance: (ms: number) => { nowMs += ms; },
  };
}

function rid(verb: string, seq: number): string {
  return `m48a3089f:${verb}:r${seq}`;
}

function flowUi(
  seq: number,
  phase: 'user' | 'agent' | 'receipt',
  actions: Array<{
    id: string;
    label?: string;
    variant?: 'primary' | 'secondary' | 'danger' | 'quiet';
    disabled?: boolean;
    prompt?: string;
    intent?: 'continue' | 'save' | 'back';
    selection?: boolean;
    choice?: boolean;
    role?: 'cancel' | 'secondary' | 'advice' | 'back' | 'primary';
  }> = [],
  body: Record<string, unknown> = { kind: 'html' },
) {
  return {
    kind: MEKA_SUBMIT_FLOW_UI_KIND,
    complete: true,
    version: 1,
    runId: RUN,
    cardSeq: seq,
    phase,
    stage: { index: 2, total: 4, title: '选择提交文件' },
    status: { text: '等待你选择' },
    actions: actions.map((action, index) => ({ label: `动作 ${index + 1}`, ...action })),
    body,
  };
}

function flowUpdate(seq: number, phase: 'user' | 'agent' | 'receipt', actions: Parameters<typeof flowUi>[2] = [], body: Record<string, unknown> = { kind: 'html' }) {
  return {
    type: 'card-update',
    callId: 'call',
    html: `<p>body ${seq}</p>`,
    state: phase === 'agent' ? 'working' as const : 'done' as const,
    mekaSubmitRunId: RUN,
    ui: flowUi(seq, phase, actions, body),
  };
}

function register() {
  const harness = makeService({ sanitize: sanitizeGhostCardHtml });
  harness.svc.registerCall('call', call);
  harness.svc.markMekaSubmitModelCard(GHOST, 'call', RUN, () => true);
  expect(harness.svc.registerMekaSubmitWait(GHOST, {
    type: 'meka-submit-wait-request', callId: 'call', runId: RUN,
  }, () => true)).toMatchObject({ ok: true, flowCard: 1 });
  return harness;
}

describe('parseMekaFlowUi', () => {
  it('accepts a user card whose actions carry the current revision', () => {
    const parsed = parseMekaFlowUi(flowUi(2, 'user', [
      { id: rid('continue', 2), variant: 'primary', intent: 'continue' },
      { id: rid('custom', 2), prompt: '输入 Jira 单号' },
    ]));
    expect(parsed?.bodyKind).toBe('html');
    expect(parsed?.actions).toEqual([
      { id: rid('continue', 2), label: '动作 1', variant: 'primary', intent: 'continue' },
      { id: rid('custom', 2), label: '动作 2', prompt: '输入 Jira 单号' },
    ]);
  });

  it('accepts choices body: single option actions are clickable but not footer actions', () => {
    const parsed = parseMekaFlowUi(flowUi(2, 'user', [
      { id: rid('custom', 2), prompt: '输入 Jira 单号' },
    ], {
      kind: 'choices', mode: 'single', note: 'AudioGroupItem 只在目标清单里',
      options: [
        { id: 'SAGA-30', label: 'SAGA-30 技能编辑器', detail: '来自 CL 6168872', actionId: rid('tk', 2) },
      ],
    }));
    expect(parsed?.bodyKind).toBe('choices');
    expect(parsed?.actions.map(action => action.id)).toEqual([rid('custom', 2)]);
    expect(parsed?.allowedActionIds.has(rid('tk', 2))).toBe(true);
    expect(parsed?.choices?.options[0]).toMatchObject({ id: 'SAGA-30', actionId: rid('tk', 2) });
    const view = mekaFlowViewOf(parsed!.ui);
    expect(view.bodyKind).toBe('choices');
    expect(view.choices?.mode).toBe('single');
    expect(view.choices?.note).toContain('AudioGroupItem');
  });

  it('accepts multi choices with a selection confirm and rejects malformed choices', () => {
    const parsed = parseMekaFlowUi(flowUi(2, 'user', [
      { id: rid('confirm', 2), variant: 'primary', selection: true },
    ], {
      kind: 'choices', mode: 'multi',
      options: [
        { id: 'alice', label: 'Alice', selected: true },
        { id: 'bob', label: 'Bob' },
      ],
    }));
    expect(parsed?.choices?.mode).toBe('multi');
    expect(parsed?.actions[0].selection).toBe(true);
    // single 缺 actionId、重复 option id、超过上限、agent 态带 choices 一律拒。
    expect(parseMekaFlowUi(flowUi(2, 'user', [{ id: rid('x', 2) }], {
      kind: 'choices', mode: 'single', options: [{ id: 'a', label: 'A' }],
    }))).toBeUndefined();
    expect(parseMekaFlowUi(flowUi(2, 'user', [{ id: rid('x', 2) }], {
      kind: 'choices', mode: 'multi', options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }],
    }))).toBeUndefined();
    expect(parseMekaFlowUi(flowUi(2, 'user', [{ id: rid('x', 2) }], {
      kind: 'choices', mode: 'multi',
      options: Array.from({ length: 13 }, (_, index) => ({ id: `o${index}`, label: `O${index}` })),
    }))).toBeUndefined();
    expect(parseMekaFlowUi(flowUi(2, 'agent', [{ id: rid('x', 2) }], {
      kind: 'choices', mode: 'multi', options: [{ id: 'a', label: 'A' }],
    }))).toBeUndefined();
  });

  it('copies footer role and choice flags and rejects unknown roles', () => {
    const parsed = parseMekaFlowUi(flowUi(2, 'user', [
      { id: rid('cancel', 2), role: 'cancel' },
      { id: rid('confirm', 2), variant: 'primary', role: 'primary', choice: true },
    ], {
      kind: 'choices', mode: 'single',
      options: [{ id: 'SAGA-30', label: 'SAGA-30', actionId: rid('tk', 2) }],
    }));
    expect(parsed?.actions).toMatchObject([
      { id: rid('cancel', 2), role: 'cancel' },
      { id: rid('confirm', 2), role: 'primary', choice: true },
    ]);
    expect(parseMekaFlowUi(flowUi(2, 'user', [{ id: rid('bad', 2), role: 'submit' as never }]))).toBeUndefined();
    expect(parseMekaFlowUi(flowUi(2, 'user', [{ id: rid('bad', 2), choice: 'yes' as never }]))).toBeUndefined();
  });

  it('rejects unknown action intents and overlong prompt placeholders', () => {
    expect(parseMekaFlowUi(flowUi(2, 'user', [{ id: rid('x', 2), intent: 'submit' as never }]))).toBeUndefined();
    expect(parseMekaFlowUi(flowUi(2, 'user', [{ id: rid('x', 2), prompt: 'x'.repeat(81) }]))).toBeUndefined();
  });

  it('rejects revision mismatch, phase/action contradictions and malformed scope', () => {
    expect(parseMekaFlowUi(flowUi(2, 'user', [{ id: rid('continue', 1) }]))).toBeUndefined();
    expect(parseMekaFlowUi(flowUi(2, 'user'))).toBeUndefined();
    expect(parseMekaFlowUi(flowUi(2, 'agent', [{ id: rid('continue', 2) }]))).toBeUndefined();
    expect(parseMekaFlowUi(flowUi(2, 'receipt', [{ id: rid('continue', 2) }]))).toBeUndefined();
    expect(parseMekaFlowUi({ ...flowUi(2, 'user', [{ id: rid('continue', 2) }]), runId: '' })).toBeUndefined();
    const scope = {
      scopeToken: 'scope-1', targetLabel: 'Repo', counts: { total: 1 },
      files: [{ id: 'f', path: 'src/a.ts', selected: true, suggested: false }],
      actions: { batchAction: rid('batch', 2), back: rid('back', 2), skip: rid('skip', 2), cancel: rid('cancel', 2) },
    };
    expect(parseMekaFlowUi(flowUi(2, 'user', [{ id: rid('batch', 2) }], { kind: 'scope', ...scope }))).toBeUndefined();
    const parsed = parseMekaFlowUi(flowUi(2, 'user', [
      { id: rid('batch', 2) }, { id: rid('back', 2) },
    ], {
      kind: 'scope',
      ...scope,
      actions: { batchAction: rid('batch', 2), back: rid('back', 2) },
    }));
    expect(parsed?.bodyKind).toBe('scope');
    expect(parsed?.scope?.files).toHaveLength(1);
  });
});

describe('dev-only batch approval source', () => {
  it('synthesizes a confirm action id that matches the card revision', () => {
    const actionId = mekaDevSyntheticConfirmActionId(RUN, 'r7');
    expect(mekaSubmitHandoffRevision(RUN, actionId)).toBe('r7');
    expect(mekaSubmitHandoffRevision(RUN, actionId + '!')).toBeUndefined();
  });
});

describe('GhostCardService declarative Meka flow', () => {
  it('accepts a user card, exposes it to renderer, and rejects stale action generations', async () => {
    const { svc, persist, broadcast, advance } = register();
    expect(svc.handleCardUpdate(GHOST, flowUpdate(2, 'user', [
      { id: rid('continue', 2), label: '继续', variant: 'primary' },
    ]), false, undefined, () => true, () => true, () => true, true)).toEqual({ accepted: true });

    const push = broadcast.mock.calls.at(-1)![0];
    expect(push.mekaFlow).toMatchObject({
      runId: RUN, cardSeq: 2, revision: 'r2', phase: 'user', bodyKind: 'html',
    });
    expect(push.mekaFlow.actions).toEqual([
      { id: rid('continue', 2), label: '继续', variant: 'primary' },
    ]);

    const row = persist.mock.calls.at(-1)![0];
    expect(readMekaSubmitCard(row.html)).toMatchObject({ phase: 'active', runId: RUN });
    expect(readMekaFlowMeta(row.html)).toMatchObject({ seq: 2, phase: 'user', bodyKind: 'html' });

    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('continue', 1))).toBeNull();
    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'other-task', rid('continue', 2))).toBeNull();
    const action = svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('continue', 2));
    expect(action?.isCurrent()).toBe(true);
    action?.record();
    expect(broadcast.mock.calls.at(-1)![0].mekaFlow).toMatchObject({ phase: 'agent', actions: [] });
    expect(action?.isCurrent()).toBe(true);

    // A newer working card does not invalidate the click that is being delivered.
    advance(1_500);
    expect(svc.handleCardUpdate(GHOST, flowUpdate(3, 'agent'), false, undefined, () => true, () => true, () => true, true).accepted).toBe(true);
    expect(action?.isCurrent()).toBe(true);
    expect(broadcast.mock.calls.at(-1)![0].mekaFlow).toMatchObject({ phase: 'agent', cardSeq: 3 });
    await svc.flushWrites();
  });

  it('keeps the next user generation actionable after recording the previous click', () => {
    const { svc } = register();
    expect(svc.handleCardUpdate(GHOST, flowUpdate(2, 'user', [{ id: rid('ok', 2) }]),
      false, undefined, () => true, () => true, () => true, true).accepted).toBe(true);
    const first = svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('ok', 2));
    expect(first?.isCurrent()).toBe(true);
    first?.record();

    // 插件在同一调用上发下一张 user 卡：上一世代的 lastAction 不能把新卡动作判成 stale。
    expect(svc.handleCardUpdate(GHOST, flowUpdate(3, 'user', [{ id: rid('ok', 3) }]),
      false, undefined, () => true, () => true, () => true, true).accepted).toBe(true);
    const next = svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('ok', 3));
    expect(next?.isCurrent()).toBe(true);

    // 同世代重复 prepare 仍按双击防抖拒绝。
    next?.record();
    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('ok', 3))?.isCurrent()).toBe(false);
  });

  it('accepts a choices option action for dispatch without listing it in footer actions', async () => {
    const { svc, broadcast } = register();
    expect(svc.handleCardUpdate(GHOST, flowUpdate(2, 'user', [
      { id: rid('custom', 2), prompt: '输入 Jira 单号' },
    ], {
      kind: 'choices', mode: 'single',
      options: [{ id: 'SAGA-30', label: 'SAGA-30', actionId: rid('tk', 2) }],
    }), false, undefined, () => true, () => true, () => true, true)).toEqual({ accepted: true });
    expect(broadcast.mock.calls.at(-1)![0].mekaFlow).toMatchObject({
      bodyKind: 'choices',
      choices: { mode: 'single', options: [{ id: 'SAGA-30', label: 'SAGA-30', actionId: rid('tk', 2) }] },
    });
    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('custom', 2))).not.toBeNull();
    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('tk', 2))).not.toBeNull();
    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('tk', 1))).toBeNull();
    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('not-a-choice', 2))).toBeNull();
  });

  it('rejects out-of-order cards and turns a settled flow into a non-interactive tombstone', () => {
    const { svc, broadcast } = register();
    expect(svc.handleCardUpdate(GHOST, flowUpdate(4, 'user', [{ id: rid('ok', 4) }]), false, undefined, () => true, () => true, () => true, true).accepted).toBe(true);
    expect(svc.handleCardUpdate(GHOST, flowUpdate(4, 'user', [{ id: rid('ok', 4) }]), false, undefined, () => true, () => true, () => true, true).reason).toBe('meka-flow-stale');
    expect(svc.handleCardUpdate(GHOST, flowUpdate(5, 'user', [{ id: rid('ok', 5) }]), false, undefined, () => true, () => true, () => true, false).reason).toBe('meka-flow-not-allowed');

    svc.finalizeCall('call');
    const tombstone = broadcast.mock.calls.at(-1)![0].mekaFlow;
    expect(tombstone).toMatchObject({ suspended: true, phase: 'agent', actions: [] });
    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('ok', 4))).toBeNull();
  });

  it('accepts a late receipt after settlement, keeps one receipt, and stops accepting active cards', () => {
    const { svc, broadcast, advance } = register();
    expect(svc.handleCardUpdate(GHOST, flowUpdate(6, 'user', [{ id: rid('ok', 6) }]), false, undefined, () => true, () => true, () => true, true).accepted).toBe(true);
    svc.finalizeCall('call');
    expect(broadcast.mock.calls.at(-1)![0].mekaFlow?.suspended).toBe(true);

    advance(60_000);
    expect(svc.handleCardUpdate(GHOST, flowUpdate(7, 'receipt'), false, undefined, () => true, () => true, () => true, true)).toEqual({ accepted: true });
    const receipt = broadcast.mock.calls.at(-1)![0];
    expect(receipt.mekaFlow).toMatchObject({ phase: 'receipt', actions: [] });
    expect(receipt.mekaFlow?.suspended).toBeUndefined();
    expect(readMekaFlowMeta(receipt.html)).toMatchObject({ seq: 7, phase: 'receipt' });

    advance(2_000);
    expect(svc.handleCardUpdate(GHOST, flowUpdate(8, 'user', [{ id: rid('ok', 8) }]), false, undefined, () => true, () => true, () => true, true).reason)
      .toBe('meka-flow-receipt-terminal');
  });

  it('serves the native scope only while the user owns the card', () => {
    const { svc } = register();
    const scope = {
      scopeToken: 'scope-1', targetLabel: 'saga2_project', counts: { total: 1 },
      files: [{ id: 'f1', path: 'src/a.ts', selected: false, suggested: true }],
      actions: { batchAction: rid('batch', 2), back: rid('back', 2) },
    };
    expect(svc.handleCardUpdate(GHOST, flowUpdate(2, 'user', [
      { id: rid('batch', 2) }, { id: rid('back', 2) },
    ], { kind: 'scope', ...scope, actions: { batchAction: rid('batch', 2), back: rid('back', 2) } }),
    false, undefined, () => true, () => true, () => true, true).accepted).toBe(true);
    expect(svc.readMekaSubmitScope('call', 'task')).toMatchObject({ scopeToken: 'scope-1' });
    const action = svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('batch', 2));
    action?.record();
    expect(svc.readMekaSubmitScope('call', 'task')).toBeNull();
    action?.revert();
    expect(svc.readMekaSubmitScope('call', 'task')).toMatchObject({ scopeToken: 'scope-1' });
  });

  it('does not let a non-submit call or an unmarked card mint a flow', () => {
    const { svc, broadcast } = makeService({ sanitize: sanitizeGhostCardHtml });
    svc.registerCall('call', { ...call, tool: 'submit_status' });
    svc.markMekaSubmitModelCard(GHOST, 'call', RUN, () => true);
    expect(svc.handleCardUpdate(GHOST, flowUpdate(2, 'user', [{ id: rid('ok', 2) }]), false, undefined, () => true, () => true, () => true, true).reason)
      .toBe('meka-flow-not-submit');
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('keeps an agent-owned card collapsed instead of tombstoning the handoff call', () => {
    const { svc, broadcast } = register();
    expect(svc.handleCardUpdate(GHOST, flowUpdate(2, 'agent'), false, undefined, () => true, () => true, () => true, true).accepted).toBe(true);
    svc.finalizeCall('call');
    expect(broadcast.mock.calls.at(-1)![0].mekaFlow).toMatchObject({ phase: 'agent', actions: [] });
    expect(broadcast.mock.calls.at(-1)![0].mekaFlow?.suspended).toBeUndefined();
  });

  it('keeps an in-flight flow actionable across the dispatcher reopen, and never revives a tombstone', () => {
    const { svc } = register();
    expect(svc.handleCardUpdate(GHOST, flowUpdate(2, 'user', [{ id: rid('ok', 2) }]), false, undefined, () => true, () => true, () => true, true).accepted).toBe(true);
    // cardActionDispatch 在派发前无条件 reopenForAction；新流程必须保持可派发。
    svc.reopenForAction('call', { ghostId: GHOST, sessionId: 'task' });
    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('ok', 2))).not.toBeNull();
    svc.finalizeCall('call');
    svc.reopenForAction('call', { ghostId: GHOST, sessionId: 'task' });
    expect(svc.prepareMekaFlowAction(GHOST, 'call', 'task', rid('ok', 2))).toBeNull();
  });

  it('persists the flow marker before the legacy meka marker so the old reader still matches', () => {
    const html = '<p>body</p>';
    const marked = markMekaFlowMeta(html, mekaFlowMetaOf(flowUi(3, 'receipt') as never)) + '<!--cindy:meka-submit:receipt:1:run%2D1-->';
    expect(readMekaSubmitCard(marked)).toMatchObject({ phase: 'receipt' });
    expect(readMekaFlowMeta(marked)).toMatchObject({ seq: 3, phase: 'receipt' });
  });
});
