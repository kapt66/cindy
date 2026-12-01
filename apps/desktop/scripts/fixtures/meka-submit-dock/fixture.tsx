import { useMemo, useSyncExternalStore } from 'react';
import { useAttachments } from '../../../src/renderer/hooks/useAttachments';
import { ChatInput } from '../../../src/renderer/components/new-chat/ChatInput';
import { MekaSubmitComposerCard } from '../../../src/renderer/components/chat/MekaSubmitComposerCard';
import { MekaSubmitFlowCard } from '../../../src/renderer/components/chat/meka-submit/MekaSubmitFlowCard';
import {
  getGhostCardSnapshot,
  ingestCardPush,
  projectMekaSubmitFlows,
  subscribeGhostCards,
} from '../../../src/renderer/cindy-brain/ghostCardStore';
import { sanitizeGhostCardHtml } from '../../../src/main/cindy-brain/cardSanitizer';
import { markMekaSubmitCard } from '../../../src/shared/mekaSubmitCard';
import { markMekaFlowMeta, type MekaFlowChoices, type MekaFlowMeta, type MekaFlowView } from '../../../src/shared/mekaSubmitFlow';
import { getDefaultVoiceInputSettings } from '../../../src/shared/voiceInputData';
import type { MekaSubmitScope } from '../../../src/shared/mekaSubmitScope';
import { ctx, mountPage, subscription } from '../../ui-page/harness';

const mekaSession = 'meka-submit-fixture';
const mekaSmallScope = ctx.case === 'meka-small-flat';
const mekaFlowCase = ctx.case.startsWith('flow-')
  || ctx.case === 'ticket-choices'
  || ctx.case === 'reviewers-choices'
  || ctx.case === 'prompt-input';
const mekaScope: MekaSubmitScope = {
  scopeToken: 'fixture-scope',
  targetLabel: 'Cindy/ExampleRepository',
  files: mekaSmallScope ? [
    { id: 'readme', path: 'README.md', selected: true, suggested: true },
    { id: 'preview', path: 'Source/Preview.uasset', selected: false, suggested: false },
    { id: 'notes', path: 'Docs/Notes.md', selected: false, suggested: false },
  ] : Array.from({ length: 480 }, (_, index) => ({
    id: String(index),
    path: `Source/Feature-${Math.floor(index / 80)}/Deep/Gameplay/Visuals/${index}-${index === 0 ? 'Long'.repeat(36) : 'Preview'}.uasset`,
    selected: index === 0,
    suggested: index % 3 === 0,
  })),
  actions: { batchAction: 'm:batch', back: 'm:back', skip: 'm:skip', cancel: 'm:cancel' },
};
const mekaTitle = '<h3 style="margin:0">确认提交</h3>';
const mekaDetails = Array.from({ length: 28 }, (_, index) => `<p>检查项目路径 ${index}: Source/Feature/Deep/Gameplay/Visuals/${'long'.repeat(36)}</p>`).join('');
const mekaActions = '<button data-ghost-action="m:cancel">先不提交</button> <button data-ghost-action="m:confirm">确认提交</button>';
const mekaLegacyHtml = `<div style="padding:12px">${mekaTitle}${mekaDetails}${mekaActions}</div>`;

/* ── 新版声明式流程卡（fixture 伪造宿主 mekaFlow 投影）────────────────────
 * 插件真实载荷由 main 校验后推送；这里直接构造同样的 `MekaFlowView` 与持久化
 * 标记，验证 renderer 的卡壳/两态/scope/回执，不覆盖 main 的校验与派发门禁。
 */
const mekaFlowCallId = 'meka-flow-fixture';
const mekaFlowRunId = 'meka-flow-run';
const mekaFlowCardSeq = 7;
const mekaFlowStage = { index: 2, total: 4, title: '选择提交文件' };
const mekaFlowScope: MekaSubmitScope = {
  scopeToken: 'meka-flow-scope',
  targetLabel: 'Cindy/ExampleRepository',
  files: [
    { id: 'readme', path: 'README.md', selected: false, suggested: true },
    { id: 'preview', path: 'Source/Preview.uasset', selected: false, suggested: false },
    { id: 'notes', path: 'Docs/Notes.md', selected: false, suggested: false },
  ],
  actions: {
    batchAction: 'm1a2b3c4d:continue:r7',
    back: 'm1a2b3c4d:back:r7',
    skip: 'm1a2b3c4d:skip:r7',
    cancel: 'm1a2b3c4d:cancel:r7',
  },
};
const mekaFlowBodyHtml = `<div style="padding:12px;line-height:1.5">
  <p style="margin:0 0 8px">本次提交将包含以下变更，请先确认路径与范围。</p>
  ${Array.from({ length: 16 }, (_, index) => `<p style="margin:0 0 8px">检查项目路径 ${index}: Source/Feature/Deep/Gameplay/Visuals/${'long'.repeat(24)}</p>`).join('')}
  <button data-ghost-action="m1b2c3d4:cancel:r7">正文里的旧式按钮</button>
</div>`;
const mekaFlowReceiptHtml = `<div style="padding:12px;line-height:1.5">
  <p style="margin:0 0 8px">已提交 3 个文件到 Cindy/ExampleRepository。</p>
  ${Array.from({ length: 14 }, (_, index) => `<p style="margin:0 0 6px">Source/Feature/Deep/Gameplay/Visuals/${index}-Preview.uasset</p>`).join('')}
</div>`;

/* ── 原生候选（choices）与 prompt 输入槽的夹具数据 ───────────────────── */
const mekaTicketChoices: MekaFlowChoices = {
  mode: 'single',
  note: 'Agent 解读：根据“登录页偶发白屏”的描述，最接近的是 MEKA-1421；它的复现步骤与本次现象一致，最近一次改动在登录态刷新逻辑。\n如果目标是修复崩溃而不是体验问题，可以改选 MEKA-1388；两个工单的处理人不同，选错会多一次转派。',
  options: [
    { id: 'ticket-1421', label: 'MEKA-1421 登录页偶发白屏', detail: 'P2 · 指派给 Lin', actionId: 'm1a2b3c4d:tk1421:r7' },
    { id: 'ticket-1388', label: 'MEKA-1388 登录态刷新崩溃', detail: 'P1 · 指派给 Yu', actionId: 'm1a2b3c4d:tk1388:r7' },
    { id: 'ticket-1502', label: 'MEKA-1502 登录页样式回归', detail: 'P3 · 指派给 Bo', actionId: 'm1a2b3c4d:tk1502:r7' },
  ],
};
const mekaReviewerChoices: MekaFlowChoices = {
  mode: 'multi',
  note: 'Agent 解读：这次改动涉及登录与权限模块，建议至少包含一位权限模块的代码所有者。Alice 本周在休假，如需快速响应可改选 Bob。',
  options: [
    { id: 'alice', label: 'Alice Chen', detail: '@alice · 权限模块', selected: true },
    { id: 'bob', label: 'Bob Li', detail: '@bob · 登录模块' },
    { id: 'carol', label: 'Carol Wu', detail: '@carol · 前端基础' },
  ],
};
const mekaPromptBodyHtml = `<div style="padding:12px;line-height:1.5">
  <p style="margin:0 0 8px">提交前可以补充一段说明，Agent 会一并转交给插件。</p>
  <p style="margin:0 0 8px">建议写明这次改动的目的、影响范围，以及需要特别留意的验证步骤。</p>
</div>`;

type MekaFlowFixtureCase =
  | 'user-html' | 'user-scope' | 'agent' | 'suspended' | 'receipt'
  | 'ticket-choices' | 'reviewers-choices' | 'prompt-input';

function mekaFlowFixtureView(): { view: MekaFlowView; meta: MekaFlowMeta; html: string } {
  const kind = (ctx.case.startsWith('flow-') ? ctx.case.slice('flow-'.length) : ctx.case) as MekaFlowFixtureCase;
  const common = {
    runId: mekaFlowRunId,
    cardSeq: mekaFlowCardSeq,
    revision: `r${mekaFlowCardSeq}`,
    stage: mekaFlowStage,
  };
  if (kind === 'ticket-choices') {
    const view: MekaFlowView = {
      ...common,
      phase: 'user',
      status: { text: '等待你确认工单', tone: 'neutral' },
      actions: [
        { id: 'm1a2b3c4d:confirm-ticket:r7', label: '确定', variant: 'primary', role: 'primary', choice: true },
        { id: 'm1a2b3c4d:cancel:r7', label: '暂不提交', variant: 'secondary', role: 'cancel' },
      ],
      bodyKind: 'choices',
      choices: mekaTicketChoices,
    };
    return { view, meta: { ...mekaFlowMetaOf(view) }, html: '<p>choices</p>' };
  }
  if (kind === 'reviewers-choices') {
    const view: MekaFlowView = {
      ...common,
      phase: 'user',
      status: { text: '等待你选择评审人', tone: 'neutral' },
      actions: [
        { id: 'm1a2b3c4d:confirm-reviewers:r7', label: '确定', variant: 'primary', role: 'primary', selection: true },
        { id: 'm1a2b3c4d:cancel:r7', label: '暂不提交', variant: 'secondary', role: 'cancel' },
      ],
      bodyKind: 'choices',
      choices: mekaReviewerChoices,
    };
    return { view, meta: { ...mekaFlowMetaOf(view) }, html: '<p>choices</p>' };
  }
  if (kind === 'prompt-input') {
    const view: MekaFlowView = {
      ...common,
      phase: 'user',
      status: { text: '等待补充说明', tone: 'neutral' },
      actions: [
        { id: 'm1a2b3c4d:note:r7', label: '补充说明', prompt: '输入补充说明', variant: 'secondary', role: 'secondary' },
        { id: 'm1a2b3c4d:cancel:r7', label: '暂不提交', variant: 'secondary', role: 'cancel' },
      ],
      bodyKind: 'html',
    };
    return { view, meta: { ...mekaFlowMetaOf(view) }, html: mekaPromptBodyHtml };
  }
  if (kind === 'user-html') {
    const view: MekaFlowView = {
      ...common,
      phase: 'user',
      status: { text: '等待你选择', tone: 'neutral', busy: true },
      // 故意打乱数组顺序：宿主按 role 排成固定位（取消最左，右侧 secondary→advice→back→primary）。
      actions: [
        { id: 'm1a2b3c4d:advice:r7', label: '请 Agent 给建议', variant: 'quiet', role: 'advice' },
        { id: 'm1a2b3c4d:save:r7', label: '保存选择', variant: 'secondary', role: 'secondary' },
        { id: 'm1a2b3c4d:continue:r7', label: '确定', variant: 'primary', role: 'primary' },
        { id: 'm1a2b3c4d:cancel:r7', label: '暂不提交', variant: 'secondary', role: 'cancel' },
        { id: 'm1a2b3c4d:back:r7', label: '上一步', variant: 'secondary', role: 'back' },
        { id: 'm1a2b3c4d:extra:r7', label: '复制链接', variant: 'secondary', role: 'secondary' },
      ],
      bodyKind: 'html',
    };
    return { view, meta: { ...mekaFlowMetaOf(view) }, html: mekaFlowBodyHtml };
  }
  if (kind === 'user-scope') {
    const view: MekaFlowView = {
      ...common,
      phase: 'user',
      status: { text: '等待你选择文件', tone: 'neutral' },
      actions: [
        { id: mekaFlowScope.actions.batchAction, label: '确定', variant: 'primary', role: 'primary' },
        { id: mekaFlowScope.actions.back!, label: '上一步', variant: 'secondary', role: 'back' },
        { id: mekaFlowScope.actions.cancel!, label: '暂不提交', variant: 'secondary', role: 'cancel' },
        { id: mekaFlowScope.actions.skip!, label: '跳过此仓库', variant: 'secondary', role: 'secondary' },
      ],
      bodyKind: 'scope',
    };
    return { view, meta: { ...mekaFlowMetaOf(view) }, html: '<p>scope</p>' };
  }
  if (kind === 'agent' || kind === 'suspended') {
    const view: MekaFlowView = {
      ...common,
      phase: 'agent',
      status: kind === 'agent' ? { text: '正在处理变更…', busy: true } : undefined,
      actions: [],
      bodyKind: 'html',
      ...(kind === 'suspended' ? { suspended: true as const } : {}),
    };
    return { view, meta: { ...mekaFlowMetaOf(view) }, html: '<p>flow</p>' };
  }
  const view: MekaFlowView = {
    ...common,
    phase: 'receipt',
    status: { text: '已提交', tone: 'neutral' },
    actions: [],
    bodyKind: 'html',
  };
  return { view, meta: { ...mekaFlowMetaOf(view) }, html: mekaFlowReceiptHtml };
}

function mekaFlowMetaOf(view: MekaFlowView): MekaFlowMeta {
  return {
    v: 1,
    runId: view.runId,
    seq: view.cardSeq,
    phase: view.phase,
    ...(view.stage ? { stage: view.stage } : {}),
    ...(view.status ? { status: view.status } : {}),
    bodyKind: view.bodyKind,
  };
}

function mekaSanitizeFixtureHtml(html: string): string {
  const mekaHasBuffer = typeof globalThis.Buffer !== 'undefined';
  if (!mekaHasBuffer) Object.defineProperty(globalThis, 'Buffer', {
    configurable: true, value: { byteLength: (value: string) => new TextEncoder().encode(value).length },
  });
  try {
    const sanitized = sanitizeGhostCardHtml(html);
    if (!sanitized.ok) throw new Error(`Fixture card rejected by sanitizer: ${sanitized.reason}`);
    return sanitized.html;
  } finally {
    if (!mekaHasBuffer) Reflect.deleteProperty(globalThis, 'Buffer');
  }
}

function mekaInstallFixtureCard(html: string) {
  ingestCardPush({
    callId: 'meka-dock-fixture', ghostId: 'meka-submit', sessionId: mekaSession, toolUseId: null, height: 150,
    html: markMekaSubmitCard(mekaSanitizeFixtureHtml(html), { runId: 'meka-dock-fixture', phase: 'active', startedAt: 1 }),
  });
}

function mekaInstallFlowFixtureCard() {
  const { view, meta, html } = mekaFlowFixtureView();
  // 持久化标记顺序：正文 → meka-flow 元数据 → 旧 meka-submit 标记（与 main 落库一致）。
  ingestCardPush({
    callId: mekaFlowCallId,
    ghostId: 'meka-submit',
    sessionId: mekaSession,
    toolUseId: null,
    height: 150,
    html: markMekaSubmitCard(markMekaFlowMeta(mekaSanitizeFixtureHtml(html), meta),
      { runId: mekaFlowRunId, phase: view.phase === 'receipt' ? 'receipt' : 'active', startedAt: 1 }),
    mekaFlow: view,
  });
}

function MekaDockFixture() {
  const attachments = useAttachments(mekaSession);
  const snapshot = useSyncExternalStore(subscribeGhostCards, getGhostCardSnapshot);
  const flowReceipts = useMemo(
    () => mekaFlowCase ? projectMekaSubmitFlows(snapshot, mekaSession).receipts : [],
    [snapshot],
  );
  return <main className="flex h-screen min-w-0 flex-col gap-2 bg-[var(--surface-base)] p-3 text-[var(--text-primary)]">
    <button type="button" hidden onClick={event => {
      if (mekaFlowCase) {
        mekaInstallFlowFixtureCard();
        return;
      }
      const html = ctx.case === 'framed' || ctx.case === 'meka-jira' || ctx.case === 'meka-reviewers'
        || ctx.case.startsWith('meka-final-')
        ? event.currentTarget.dataset.mekaFixtureHtml
        : mekaLegacyHtml;
      if (!html) throw new Error('This case requires HTML generated by the plugin');
      mekaInstallFixtureCard(html);
    }}>Show fixture card</button>
    <div className="min-h-0 flex-1 overflow-auto">
      {flowReceipts.map(card => (
        <div key={card.callId} className="mt-3.5">
          <MekaSubmitFlowCard view={card.view} html={card.entry.html} callId={card.callId}
            sessionId={mekaSession} presentation="receipt" />
        </div>
      ))}
    </div>
    <MekaSubmitComposerCard sessionId={mekaSession} />
    <ChatInput attachmentState={attachments} sessionId={mekaSession} initialWorkingDir="/fixture"
      runtimeAgentKind="claude-code" vendorKey="cc" initialPermissionMode="bypassPermissions"
      showFolderPicker={false} disableAutofocus onSend={async () => { throw new Error('Fixture must not send'); }} />
  </main>;
}

void mountPage({
  route: '/chat/meka-submit-fixture',
  host: {
    maker: {
      onDesktopCommandTriggered: subscription('command'),
      onSessionCredentialSwitchApplied: subscription('applied'),
      onSessionCredentialSwitchFailed: subscription('failed'),
      onPiPackagesChanged: subscription('packages'),
      listAgentSkills: async () => ({ success: true, skills: [] }),
      getSessionAgentSwitchIntent: async () => null,
      getPluginWriteAccessRecovery: async () => ({ available: false }),
    },
    voiceInput: {
      getDataSnapshot: () => ({ settings: { ...getDefaultVoiceInputSettings('darwin'), playInteractionSound: false } }),
      onDataChanged: subscription('voice'),
      getMicrophonePermissionCached: () => ({ ok: true, status: 'granted' }),
      onGlobalShortcutTrigger: subscription('shortcut'),
    },
    deviceLink: { onRemotePush: subscription('push') },
    ghosts: {
      listSync: () => ({ ghosts: [] }),
      onCardUpdated: subscription('meka-card'),
      getMekaSubmitScope: async () => ctx.case === 'flow-user-scope' ? mekaFlowScope
        : ctx.case === 'default' || mekaSmallScope ? mekaScope : null,
      dispatchCardAction: async (callId: string, actionId: string, prompt?: string) => {
        const dataset = document.documentElement.dataset;
        dataset.mekaFixtureActionCount = String(Number(dataset.mekaFixtureActionCount ?? 0) + 1);
        dataset.mekaFixtureAction = JSON.stringify(
          prompt === undefined ? [callId, actionId] : [callId, actionId, prompt],
        );
        return { ok: true };
      },
    },
  },
  render: () => <MekaDockFixture />,
});
