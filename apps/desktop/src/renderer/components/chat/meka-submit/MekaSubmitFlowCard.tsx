import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { dispatchGhostCardAction } from '@/cindy-brain/ghostCardActions';
import { getGhostCardSnapshot, projectMekaSubmitFlows } from '@/cindy-brain/ghostCardStore';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { cn } from '@/lib/utils';
import { GHOST_CARD_ACTION_PROMPT_MAX_LEN } from '@/../shared/ghost';
import type { MekaFlowAction, MekaFlowTone, MekaFlowView } from '../../../../shared/mekaSubmitFlow';
import type { MekaSubmitScope } from '../../../../shared/mekaSubmitScope';
import { MekaFlowHtmlBody } from '../GhostToolCard';
import { MekaFlowCardShell, type MekaFlowCardShellState } from './MekaFlowCardShell';
import { MekaSubmitChoicesBody, type MekaSubmitChoicesBodyHandle } from './MekaSubmitChoicesBody';
import {
  MekaSubmitScopeBody,
  type MekaSubmitScopeBodyHandle,
  resolveMekaSubmitScopeAction,
} from './MekaSubmitScopeBody';

/**
 * Meka 提交流程卡（renderer 侧的唯一流程卡）。
 *
 * 消费宿主投影出来的 `MekaFlowView` + 持久化 HTML：
 * - `user`：展开成 `header / body / footer`；正文是净化 HTML（宿主隐藏插件自带的
 *   action 按钮）、宿主原生文件清单（scope IPC）或原生候选列表（choices）。
 * - `agent`：44px 单行状态；`suspended` 墓碑显示「流程已暂停」且没有任何可点内容。
 * - `receipt`：历史里的静态回执卡，header + 可滚动正文、无 footer。
 *
 * 动作派发完全交给宿主：footer 只发一次性 card-action。声明了 `prompt` 的动作在
 * footer 上方开固定输入行（Enter 发送 / Esc 取消），提交后才带 `prompt` 派发；
 * choices.multi 的 `selection` 动作把勾选数组 JSON 放进 prompt；scope 选择不逐行上报，
 * 点击 continue/save/back 时才把 `{scopeToken, selection, intent}` 放进 prompt 交给
 * `batchAction`；cancel/skip 直接派发原 id（与旧卡行为一致）。
 */
export interface MekaSubmitFlowCardProps {
  view: MekaFlowView;
  html: string;
  callId: string;
  sessionId: string;
  /** dock = 输入框上方卡位；receipt = 历史回执。 */
  presentation?: 'dock' | 'receipt';
}

function mekaFlowStatusClass(tone: MekaFlowTone | undefined, paused: boolean): string {
  if (paused || tone === 'warning') return 'text-[var(--warning-fg)]';
  if (tone === 'danger') return 'text-[var(--text-danger)]';
  return 'text-[var(--text-secondary)]';
}

export function MekaSubmitFlowCard({
  view,
  html,
  callId,
  sessionId,
  presentation = 'dock',
}: MekaSubmitFlowCardProps) {
  const { t } = useTranslation();
  const receipt = presentation === 'receipt' || view.phase === 'receipt';
  const paused = !receipt && view.suspended === true;
  const state: MekaFlowCardShellState = receipt ? 'receipt' : view.phase === 'user' && !paused ? 'user' : 'agent';
  const wantsScope = state === 'user' && view.bodyKind === 'scope';
  const wantsChoices = state === 'user' && view.bodyKind === 'choices';
  const choices = view.choices;
  const scopeBodyRef = useRef<MekaSubmitScopeBodyHandle>(null);
  const choicesBodyRef = useRef<MekaSubmitChoicesBodyHandle>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [scopeLoaded, setScopeLoaded] = useState(false);
  const [scope, setScope] = useState<MekaSubmitScope | null>(null);
  const [selection, setSelection] = useState({ selected: 0, total: 0, canContinue: false });
  const [choicesSelected, setChoicesSelected] = useState<readonly string[]>([]);
  const [promptAction, setPromptAction] = useState<MekaFlowAction | null>(null);
  const [promptText, setPromptText] = useState('');

  const closePrompt = useCallback(() => {
    setPromptAction(null);
    setPromptText('');
  }, []);
  const promptRevision = useRef(view.revision);

  // 卡片换版 / 收成 agent / 回执时，旧的输入行不能继续挂在 footer 上。
  useEffect(() => {
    if (state !== 'user' || promptRevision.current !== view.revision) {
      promptRevision.current = view.revision;
      closePrompt();
    }
  }, [state, view.revision, closePrompt]);

  useEffect(() => {
    if (!wantsScope || !sessionId) return;
    const owner = getDataOwnerGeneration();
    let current = true;
    // 同一 callId 的下一版 user 卡可能换了仓库/scopeToken：按卡片修订重新拉取，
    // 旧请求由 cleanup 标记为失效，避免把上一版清单显示在新卡上。
    setScope(null);
    setScopeLoaded(false);
    void Promise.resolve()
      .then(() => window.electronAPI?.ghosts?.getMekaSubmitScope?.(sessionId, callId))
      .then(result => {
        if (!current || !isDataOwnerGenerationCurrent(owner)) return;
        setScope(result ?? null);
        setScopeLoaded(true);
      })
      .catch(() => {
        if (!current || !isDataOwnerGenerationCurrent(owner)) return;
        setScope(null);
        setScopeLoaded(true);
      });
    return () => { current = false; };
  }, [wantsScope, sessionId, callId, view.revision]);

  /** 只接受「当前仍可操作的同一张卡」的动作：卡被替换/收成 agent 后不再派发。 */
  const flowCardCurrent = useCallback((): boolean => {
    const active = projectMekaSubmitFlows(getGhostCardSnapshot(), sessionId).active;
    return !!active && active.callId === callId && active.view.runId === view.runId &&
      active.view.cardSeq === view.cardSeq && active.view.phase === 'user' && !active.view.suspended;
  }, [callId, sessionId, view.runId, view.cardSeq]);

  const dispatchAction = useCallback(async (actionId: string, prompt?: string): Promise<void> => {
    if (!flowCardCurrent()) return;
    setBusy(true);
    setFailed(false);
    let ok = false;
    try {
      ok = (await dispatchGhostCardAction(callId, actionId,
        prompt === undefined ? {} : { prompt })).ok;
    } catch {
      ok = false;
    }
    // 成功时保持 busy，等宿主把卡收成 agent/下一版（乐观收起与回滚由宿主裁决）；
    // 失败必须恢复可操作并给出提示，否则用户会以为点击丢了。
    if (!ok) {
      setBusy(false);
      setFailed(true);
    }
  }, [callId, flowCardCurrent]);

  const handleSelectionChange = useCallback((next: { selected: number; total: number; canContinue: boolean }) => {
    setSelection(next);
  }, []);

  const handleChoicesSelectionChange = useCallback((selected: readonly string[]) => {
    setChoicesSelected(selected);
  }, []);

  const runAction = useCallback((action: MekaFlowAction): void => {
    if (busy || action.disabled) return;
    // 声明式 prompt 动作：先在 footer 上方输入行里收文字，提交时才派发。
    // （prompt 优先于 scope intent；插件不会给同一个 scope 批量动作同时声明两者。）
    if (action.prompt !== undefined) {
      setPromptAction(action);
      setPromptText('');
      return;
    }
    // choices.single 的确定动作：派发当前选中的候选行 actionId，而不是 footer 动作本身。
    if (action.choice && wantsChoices && choices?.mode === 'single') {
      const optionId = choicesBodyRef.current?.selectedIds()[0];
      const option = choices.options.find(item => item.id === optionId);
      if (option?.actionId) void dispatchAction(option.actionId);
      return;
    }
    // choices.multi 的确认动作：把当前勾选一次性放进 prompt JSON 派发，而不是发裸动作。
    if (action.selection && wantsChoices && choices?.mode === 'multi') {
      void dispatchAction(action.id, JSON.stringify({ selected: choicesBodyRef.current?.selectedIds() ?? [] }));
      return;
    }
    if (!wantsScope) {
      void dispatchAction(action.id);
      return;
    }
    // 原生 scope 卡在清单不可读时 fail-closed：绝不让 footer 退化成直接派发插件动作。
    if (!scope) return;
    const target = resolveMekaSubmitScopeAction(scope, action);
    if (!target) return;
    if (target.kind === 'direct') {
      void dispatchAction(target.actionId);
      return;
    }
    void dispatchAction(scope.actions.batchAction, JSON.stringify({
      scopeToken: scope.scopeToken,
      selection: scopeBodyRef.current?.selection() ?? '',
      intent: target.intent,
    }));
  }, [busy, choices, dispatchAction, scope, wantsChoices, wantsScope]);

  const submitPrompt = useCallback((): void => {
    const action = promptAction;
    const text = promptText.trim();
    if (!action || !text || busy) return;
    closePrompt();
    void dispatchAction(action.id, text);
  }, [busy, closePrompt, dispatchAction, promptAction, promptText]);

  const isActionDisabled = useCallback((action: MekaFlowAction): boolean => {
    if (paused) return true;
    if (action.prompt !== undefined) return false;
    // 取消永远不因“选择为空”禁用（只受 paused/actionBusy/插件 disabled 影响）。
    if (action.role === 'cancel') return false;
    // single 候选：没有选中行时不能确定。
    if (action.choice && wantsChoices && choices?.mode === 'single') return choicesSelected.length === 0;
    // multi 候选：没有任何勾选时不能确认。
    if (action.selection && wantsChoices && choices?.mode === 'multi') return choicesSelected.length === 0;
    if (!wantsChoices) {
      if (!wantsScope) return false;
      if (!scopeLoaded || !scope) return true;
      // 宿主权威：scope 的继续只看本地选择；插件若带错 disabled 由插件侧修复，
      // 这里不因 intent 推断失败而误禁用。
      const target = resolveMekaSubmitScopeAction(scope, action);
      const isContinue = action.intent === 'continue' || action.role === 'primary' ||
        target?.kind === 'batch' && target.intent === 'continue';
      return isContinue ? !selection.canContinue : false;
    }
    return false;
  }, [choices?.mode, choicesSelected.length, paused, scope, scopeLoaded, selection.canContinue, wantsChoices, wantsScope]);

  const stage = view.stage;
  const status = view.status;
  const statusText = receipt
    ? status?.text
    : paused
      ? t('mekaSubmitFlow.paused')
      : state === 'agent'
        ? (status?.text ?? t('mekaSubmitFlow.working'))
        : (status?.text ?? t('mekaSubmitFlow.waiting'));
  const showBusy = !receipt && !paused && (state === 'agent' || status?.busy === true || status?.tone === 'busy');
  const statusClass = receipt
    ? 'text-[var(--text-secondary)]'
    : mekaFlowStatusClass(status?.tone, paused);

  const header: ReactNode = (
    <>
      {receipt ? (
        <span className="shrink-0 whitespace-nowrap text-12 text-[var(--text-secondary)]">{t('mekaSubmitFlow.receiptTitle')}</span>
      ) : stage ? (
        <span className="shrink-0 whitespace-nowrap text-12 text-[var(--text-secondary)]">
          {t('mekaSubmitFlow.step', { index: stage.index, total: stage.total })}
        </span>
      ) : null}
      {(receipt || stage) && stage?.title ? (
        <span aria-hidden="true" className="shrink-0 text-12 text-[var(--text-tertiary)]">·</span>
      ) : null}
      {stage?.title ? (
        <span className="min-w-0 truncate text-13 font-medium" title={stage.title}>{stage.title}</span>
      ) : null}
      <span
        className={cn('ms-auto flex min-w-0 shrink-0 items-center gap-1.5 text-12', statusClass)}
        aria-live={state === 'agent' ? 'polite' : undefined}
        title={statusText}
      >
        {statusText ? <span className="max-w-[36ch] truncate">{statusText}</span> : null}
        {showBusy ? (
          <span className="inline-flex min-w-0 shrink-0" data-meka-flow-busy="">
            <Spinner size={12} role="status" aria-label={t('mekaSubmitFlow.working')} />
          </span>
        ) : null}
      </span>
    </>
  );

  let body: ReactNode;
  if (state === 'agent') {
    body = null;
  } else if (receipt) {
    body = <MekaFlowHtmlBody callId={callId} html={html} sessionId={sessionId} receipt />;
  } else if (view.bodyKind === 'scope') {
    body = !scopeLoaded ? (
      <div role="status" className="grid h-full place-items-center p-3 text-12 text-[var(--text-secondary)]">
        <span className="inline-flex items-center gap-1.5">
          <Spinner size={14} aria-hidden="true" />
          {t('mekaSubmitFlow.loading')}
        </span>
      </div>
    ) : scope ? (
      <MekaSubmitScopeBody
        key={scope.scopeToken}
        ref={scopeBodyRef}
        scope={scope}
        disabled={busy}
        onSelectionChange={handleSelectionChange}
      />
    ) : (
      <p role="alert" className="p-3 text-12 text-[var(--text-danger)]">{t('mekaSubmitFlow.scopeUnavailable')}</p>
    );
  } else if (view.bodyKind === 'choices') {
    body = (
      <MekaSubmitChoicesBody
        ref={choicesBodyRef}
        choices={choices ?? { mode: 'multi', options: [] }}
        disabled={busy}
        onSelectionChange={handleChoicesSelectionChange}
      />
    );
  } else {
    body = <MekaFlowHtmlBody callId={callId} html={html} sessionId={sessionId} />;
  }

  // multi 候选的已选数常驻 footer 左侧（底部固定位置），滚动正文时也看得到。
  const choicesSelectionNote = !receipt && wantsChoices && choices?.mode === 'multi'
    ? t('mekaSubmitFlow.selectedCount', { count: choicesSelected.length })
    : undefined;
  const footerNote = busy
    ? <span role="status">{t('mekaSubmitFlow.dispatching')}</span>
    : failed
      ? <span role="alert" className="text-[var(--text-danger)]">{t('mekaSubmitFlow.failed')}</span>
      : choicesSelectionNote !== undefined
        ? <span aria-live="polite">{choicesSelectionNote}</span>
        : undefined;

  // prompt 动作的固定输入槽（footer 按钮行上方）：Enter 发送、Esc 取消；取消只关槽、不派发。
  const promptPlaceholder = promptAction?.prompt || t('chat.mivoAction.promptPlaceholder');
  const promptInput: ReactNode = state === 'user' && promptAction ? (
    <div className="flex w-full min-w-0 items-center gap-2">
      <Input
        size="sm"
        autoFocus
        type="text"
        className="min-w-0 flex-1"
        value={promptText}
        maxLength={GHOST_CARD_ACTION_PROMPT_MAX_LEN}
        onChange={setPromptText}
        placeholder={promptPlaceholder}
        ariaLabel={promptPlaceholder}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            submitPrompt();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            closePrompt();
          }
        }}
      />
      <Button size="sm" compact variant="primary" disabled={!promptText.trim() || busy} onClick={submitPrompt}>
        {t('chat.mivoAction.promptSend')}
      </Button>
      <Button size="sm" compact variant="secondary" tone="quiet" onClick={closePrompt}>
        {t('chat.mivoAction.promptCancel')}
      </Button>
    </div>
  ) : undefined;

  // selection/choice 动作补一个宿主说明性 title；按钮文案仍是插件内容。
  const footerActions = useMemo(
    () => view.actions.map(action => (action.selection || action.choice) && !action.title
      ? { ...action, title: t('mekaSubmitFlow.confirmSelection') }
      : action),
    [t, view.actions],
  );

  return (
    <MekaFlowCardShell
      state={state}
      label={receipt ? t('mekaSubmitFlow.receiptTitle') : t('mekaSubmitFlow.cardLabel')}
      header={header}
      bodyScroll={state !== 'user' || view.bodyKind !== 'scope'}
      bodyLabel={t('mekaSubmitFlow.bodyLabel')}
      actions={state === 'user' ? footerActions : undefined}
      onAction={runAction}
      actionDisabled={isActionDisabled}
      actionBusy={busy || promptAction !== null}
      footerNote={footerNote}
      footerInput={promptInput}
    >
      {body}
    </MekaFlowCardShell>
  );
}
