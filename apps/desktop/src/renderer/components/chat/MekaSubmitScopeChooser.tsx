import { useCallback, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { MekaSubmitScope, MekaSubmitScopeIntent } from '../../../shared/mekaSubmitScope';
import { MekaSubmitScopeBody, type MekaSubmitScopeBodyHandle } from './meka-submit/MekaSubmitScopeBody';

const mekaScopeActionRow = 'flex flex-wrap items-center gap-1 [@media(max-height:400px)]:grid [@media(max-height:400px)]:auto-cols-fr [@media(max-height:400px)]:grid-flow-col [@media(max-height:400px)]:items-stretch';
const mekaScopeToolbarButton = '[@media(max-height:400px)]:h-auto [@media(max-height:400px)]:min-h-6 [@media(max-height:400px)]:min-w-0 [@media(max-height:400px)]:whitespace-normal [@media(max-height:400px)]:px-1 [@media(max-height:400px)]:py-0.5 [@media(max-height:400px)]:text-center [@media(max-height:400px)]:text-12 [@media(max-height:400px)]:leading-[1] [@media(max-height:400px)]:[overflow-wrap:anywhere]';

/**
 * 旧 HTML 卡路径的原生文件选择器（兼容保持：卡头/卡脚/「使用原卡片」都在这里）。
 *
 * 选择/树/搜索/筛选/平铺本体已抽到 `meka-submit/MekaSubmitScopeBody`，由新流程卡
 * 与这条旧路径共用。旧卡行为逐项保留：
 * - 卡头：`选择文件` 标题 + 目标仓 + 已选计数；
 * - 卡脚：取消提交 / 跳过此仓库 / 返回 / 保存选择 / 继续；
 * - 第四行：使用原卡片 + 滚动提示 + 发送中/失败提示；
 * - 全部动作经 `onAction`（旧 composer 注入）派发，back/save/continue 仍以
 *   `batchAction` + `{scopeToken, selection, intent}` JSON 派发。
 */
export function MekaSubmitScopeChooser({
  scope, onAction, showHtml,
}: {
  scope: MekaSubmitScope;
  onAction: (actionId: string, prompt?: string) => Promise<boolean>;
  showHtml: () => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const bodyRef = useRef<MekaSubmitScopeBodyHandle>(null);
  const [selection, setSelection] = useState(() => ({
    selected: scope.files.filter(file => file.selected || file.suggested).length,
    total: scope.files.length,
    canContinue: scope.files.some(file => file.selected || file.suggested),
  }));
  const [listOverflows, setListOverflows] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const dispatched = useRef(false);

  async function sendMekaAction(actionId: string, prompt?: string) {
    if (dispatched.current) return;
    dispatched.current = true;
    setPending(true);
    setFailed(false);
    if (!await onAction(actionId, prompt)) {
      dispatched.current = false;
      setPending(false);
      setFailed(true);
    }
  }

  function applyMekaSelection(intent: MekaSubmitScopeIntent) {
    void sendMekaAction(scope.actions.batchAction, JSON.stringify({
      scopeToken: scope.scopeToken,
      selection: bodyRef.current?.selection() ?? '',
      intent,
    }));
  }

  const onSelectionChange = useCallback((next: typeof selection) => setSelection(next), []);
  const onOverflowChange = useCallback((overflows: boolean) => setListOverflows(overflows), []);

  return (
    <section aria-labelledby={headingId} className="grid max-h-[clamp(240px,68dvh,420px)] w-full min-w-0 grid-rows-[auto_minmax(48px,1fr)_auto_auto] rounded-lg border border-border bg-[var(--surface-elevated)] text-foreground [@media(max-height:400px)]:max-h-[calc(100dvh-124px)]">
      <fieldset disabled={pending} className="contents">
        <div className="grid min-w-0 gap-1.5 px-2.5 pb-1.5 pt-2.5 [@media(max-height:400px)]:gap-1 [@media(max-height:400px)]:px-1.5 [@media(max-height:400px)]:py-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 [@media(max-height:400px)]:flex-nowrap">
            <h3 id={headingId} className="shrink-0 text-13 font-semibold">{t('mekaSubmitScope.title')}</h3>
            <div title={scope.targetLabel} className="order-last min-w-0 basis-full truncate text-12 text-muted-foreground [@media(max-height:400px)]:order-none [@media(max-height:400px)]:flex-1">{scope.targetLabel}</div>
            <span aria-live="polite" className="ms-auto shrink-0 text-12 text-muted-foreground">
              {t('mekaSubmitScope.count', { selected: selection.selected, total: selection.total })}
            </span>
          </div>
        </div>
        <MekaSubmitScopeBody ref={bodyRef} scope={scope} disabled={pending} showTargetCount={false}
          onSelectionChange={onSelectionChange} onOverflowChange={onOverflowChange} />
        <div className={cn(mekaScopeActionRow, 'min-w-0 justify-end px-2.5 py-2 [@media(max-height:400px)]:px-1.5 [@media(max-height:400px)]:py-1')}>
          {scope.actions.cancel && <Button compact size="sm" className={mekaScopeToolbarButton} variant="secondary" disabled={pending}
            onClick={() => void sendMekaAction(scope.actions.cancel!)}>{t('mekaSubmitScope.cancel')}</Button>}
          {scope.actions.skip && <Button compact size="sm" className={mekaScopeToolbarButton} variant="secondary" disabled={pending}
            onClick={() => void sendMekaAction(scope.actions.skip!)}>{t('mekaSubmitScope.skip')}</Button>}
          {scope.actions.back && <Button compact size="sm" className={mekaScopeToolbarButton} variant="secondary" disabled={pending}
            onClick={() => applyMekaSelection('back')}>{t('mekaSubmitScope.back')}</Button>}
          <Button compact size="sm" className={mekaScopeToolbarButton} variant="secondary" disabled={pending}
            onClick={() => applyMekaSelection('save')}>{t('mekaSubmitScope.save')}</Button>
          <Button compact size="sm" className={mekaScopeToolbarButton} variant="cta" disabled={pending || !selection.canContinue}
            onClick={() => applyMekaSelection('continue')}>{t('mekaSubmitScope.continue')}</Button>
        </div>
      </fieldset>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 px-2.5 pb-1.5 [@media(max-height:400px)]:px-1.5 [@media(max-height:400px)]:pb-1">
        <Button compact size="sm" className={mekaScopeToolbarButton} variant="secondary" tone="quiet" onClick={showHtml}>{t('mekaSubmitScope.useCard')}</Button>
        {listOverflows && !pending && !failed &&
          <span className="ml-auto text-12 text-muted-foreground">{t('mekaSubmitScope.scrollHint')}</span>}
        {pending && <span role="status" className="text-12 text-muted-foreground">{t('mekaSubmitScope.waiting')}</span>}
        {failed && <span role="alert" className="text-12 text-[var(--text-danger)]">{t('mekaSubmitScope.failed')}</span>}
      </div>
    </section>
  );
}
