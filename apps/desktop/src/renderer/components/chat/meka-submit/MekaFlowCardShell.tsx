import type { ReactNode, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { MekaFlowAction, MekaFlowActionRole } from '../../../../shared/mekaSubmitFlow';

/**
 * Meka 提交流程卡外壳：宿主权威的两态 + 统一三段结构。
 *
 * 卡片只有一个权威结构——`header → body（唯一滚动区）→ footer`。流程卡与历史回执
 * 都经由这里排版，插件只提供 header 文案与正文，不再自己画卡头/卡脚。
 *
 * 高度契约（2026-12-02 调整为内容自适应；超出上限才由 body 滚动）：
 * - `user`：至少 160px、最多 `min(48dvh,440px)`；矮窗下也由 max-height 约束。
 * - `agent`：固定 44px 单行，不可操作（本组件不渲染 body/footer）。
 * - `receipt`：内容自适应，最多 `clamp(200px,45dvh,420px)`。
 *
 * footer 动作：取消固定最左；右侧最多 6 个直出（role 排序），其余进「更多操作」；
 * 全部颜色走语义 token，亮/暗一致。
 */
export type MekaFlowCardShellState = 'user' | 'agent' | 'receipt';

/** 直出按钮上限（legacy 无 role 路径）；有 role 时左侧取消 + 右侧 4 个固定位。 */
const DIRECT_ACTION_LIMIT = 6;
const MEKA_FLOW_ROLE_ORDER: Record<MekaFlowActionRole, number> = {
  cancel: 0,
  secondary: 1,
  advice: 2,
  back: 3,
  primary: 4,
};
/** 溢出时优先保留的固定位（越靠前越重要）。 */
const MEKA_FLOW_CARD_HEIGHT = {
  // 内容自适应：选项/确认/回执不再被固定高度撑出大块空白；超过高度上限时仍由
  // body 成为唯一滚动区，footer 固定。
  user: 'h-auto min-h-[160px] max-h-[min(48dvh,440px)]',
  agent: 'h-11',
  receipt: 'h-auto min-h-[112px] max-h-[clamp(200px,45dvh,420px)]',
} as const;

export interface MekaFlowCardShellProps {
  state: MekaFlowCardShellState;
  /** 卡片区域的无障碍名称（流程 / 提交流程 / 回执）。 */
  label: string;
  /** header 行内容（步骤、标题、状态、busy 指示）。 */
  header: ReactNode;
  /** body 内容；`agent` 态忽略。 */
  children?: ReactNode;
  /** body 是否由外壳提供滚动：HTML 正文与回执为 true；原生 scope 正文自己滚为 false。 */
  bodyScroll?: boolean;
  bodyLabel?: string;
  /** footer 动作，仅 `user` 态渲染。 */
  actions?: readonly MekaFlowAction[];
  onAction?: (action: MekaFlowAction) => void;
  /** 单个动作是否禁用（例如 scope 0 选中时禁用 continue）。 */
  actionDisabled?: (action: MekaFlowAction) => boolean;
  /** 派发在途：全部 footer 动作禁用。 */
  actionBusy?: boolean;
  /** footer 左侧的提示（发送中 / 失败）。 */
  footerNote?: ReactNode;
  /** 按钮行上方的固定输入槽（例如 prompt 动作的输入行）；按钮行仍保留。 */
  footerInput?: ReactNode;
  /** 整体替换 footer 按钮行内容（普通动作已由 footerInput 覆盖，保留给特殊布局）。 */
  footerOverride?: ReactNode;
  className?: string;
  bodyRef?: RefObject<HTMLDivElement | null>;
}

/** primary 是「本步主操作」；溢出处优先保它，避免主操作被折进菜单。 */
function splitActions(actions: readonly MekaFlowAction[]): {
  direct: MekaFlowAction[];
  overflow: MekaFlowAction[];
} {
  if (actions.length <= DIRECT_ACTION_LIMIT) return { direct: [...actions], overflow: [] };
  const direct = actions.slice(0, DIRECT_ACTION_LIMIT);
  const primary = actions.slice(DIRECT_ACTION_LIMIT).find(action => action.variant === 'primary');
  if (!primary || direct.some(action => action.variant === 'primary')) {
    return { direct, overflow: actions.slice(DIRECT_ACTION_LIMIT) };
  }
  const displaced = direct[DIRECT_ACTION_LIMIT - 1]!;
  direct[DIRECT_ACTION_LIMIT - 1] = primary;
  return {
    direct,
    overflow: [displaced, ...actions.slice(DIRECT_ACTION_LIMIT).filter(action => action !== primary)],
  };
}

interface MekaFlowFooterLayout {
  /** 永远最左（红色）：role:'cancel'。 */
  left: MekaFlowAction[];
  directRight: MekaFlowAction[];
  overflow: MekaFlowAction[];
}

/**
 * footer 固定位：取消最左，右侧依次 secondary → advice → back → primary。
 * 插件不给 role 时保留旧顺序与旧溢出策略（兼容旧载荷）。
 */
function layoutActions(actions: readonly MekaFlowAction[]): MekaFlowFooterLayout {
  if (!actions.some(action => action.role !== undefined)) {
    const { direct, overflow } = splitActions(actions);
    return { left: [], directRight: direct, overflow };
  }
  const roleOf = (action: MekaFlowAction): MekaFlowActionRole => action.role ?? 'secondary';
  const left = actions.filter(action => roleOf(action) === 'cancel');
  const right = actions
    .filter(action => roleOf(action) !== 'cancel')
    .map((action, index) => ({ action, index }))
    .sort((a, b) => MEKA_FLOW_ROLE_ORDER[roleOf(a.action)] - MEKA_FLOW_ROLE_ORDER[roleOf(b.action)] ||
      a.index - b.index)
    .map(item => item.action);
  // 右侧按固定顺序尽量全部直出（功能按钮可能有多个）；只有超过上限才进溢出菜单，
  // 且主操作永远留在直出位。
  const { direct: directRight, overflow } = splitActions(right);
  return { left, directRight, overflow };
}

/** 契约变体 → 共享 Button 的变体/色调；role:'cancel' 固定红色，primary 用标准 primary。 */
function actionAppearance(action: MekaFlowAction): {
  variant: 'primary' | 'secondary';
  tone?: 'quiet' | 'danger';
} {
  if (action.role === 'cancel') return { variant: 'secondary', tone: 'danger' };
  switch (action.variant) {
    case 'primary':
      return { variant: 'primary' };
    case 'danger':
      return { variant: 'secondary', tone: 'danger' };
    case 'quiet':
      return { variant: 'secondary', tone: 'quiet' };
    default:
      return { variant: 'secondary' };
  }
}

export function MekaFlowCardShell({
  state,
  label,
  header,
  children,
  bodyScroll = true,
  bodyLabel,
  actions,
  onAction,
  actionDisabled,
  actionBusy = false,
  footerNote,
  footerInput,
  footerOverride,
  className,
  bodyRef,
}: MekaFlowCardShellProps) {
  const { t } = useTranslation();
  const footerActions: MekaFlowFooterLayout = state === 'user'
    ? layoutActions(actions ?? [])
    : { left: [], directRight: [], overflow: [] };
  const runAction = (action: MekaFlowAction): void => {
    if (actionBusy || action.disabled || actionDisabled?.(action)) return;
    onAction?.(action);
  };
  const renderFooterAction = (action: MekaFlowAction) => {
    const appearance = actionAppearance(action);
    return (
      <Button
        key={action.id}
        size="sm"
        compact
        variant={appearance.variant}
        tone={appearance.tone}
        disabled={actionBusy || !!action.disabled || !!actionDisabled?.(action)}
        title={action.title}
        onClick={() => runAction(action)}
      >
        {action.label}
      </Button>
    );
  };
  return (
    <section
      aria-label={label}
      data-meka-flow-state={state}
      className={cn(
        'flex w-full min-w-0 shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-[var(--surface-elevated)] text-foreground',
        MEKA_FLOW_CARD_HEIGHT[state],
        className,
      )}
    >
      {state === 'agent' ? (
        <div className="flex h-full min-w-0 items-center gap-2 px-3 [@media(max-height:399.98px)]:px-2">
          {header}
        </div>
      ) : (
        <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-3 [@media(max-height:399.98px)]:min-h-10 [@media(max-height:399.98px)]:px-2">
          {header}
        </div>
      )}

      {state !== 'agent' ? (
        <div
          ref={bodyRef}
          data-meka-flow-body=""
          role="region"
          aria-label={bodyLabel}
          tabIndex={0}
          className={cn(
            'min-h-0 flex-1',
            bodyScroll
              ? 'min-w-0 overflow-y-auto overscroll-contain px-3 py-2 [scrollbar-gutter:stable] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring)]'
              : 'flex min-w-0 flex-col overflow-hidden',
          )}
        >
          {children}
        </div>
      ) : null}

      {state === 'user' ? (
        <div
          data-meka-flow-footer=""
          role="group"
          aria-label={t('mekaSubmitFlow.actionsLabel')}
          className="shrink-0 border-t border-border px-3 py-1.5 [@media(max-height:399.98px)]:px-2 [@media(max-height:399.98px)]:py-1"
        >
          {footerInput !== undefined ? (
            <div data-meka-flow-footer-input="" className="mb-1.5">
              {footerInput}
            </div>
          ) : null}
          <div data-meka-flow-footer-actions="" className="flex min-w-0 items-start gap-2">
            {footerOverride !== undefined ? footerOverride : (
              <>
                {footerActions.left.map(renderFooterAction)}
                {footerNote ? (
                  <div className="min-w-0 truncate text-12 text-[var(--text-secondary)]">{footerNote}</div>
                ) : null}
                <div className="ml-auto flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
                  {footerActions.directRight.map(renderFooterAction)}
                  {footerActions.overflow.length ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="sm"
                          compact
                          variant="secondary"
                          disabled={actionBusy}
                          aria-label={t('mekaSubmitFlow.moreActions')}
                        >
                          {t('mekaSubmitFlow.moreActions')}
                          <ChevronDown size={12} aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" sideOffset={4}>
                        {footerActions.overflow.map(action => (
                          <DropdownMenuItem
                            key={action.id}
                            variant={action.variant === 'danger' ? 'danger' : 'default'}
                            disabled={actionBusy || !!action.disabled || !!actionDisabled?.(action)}
                            onSelect={() => runAction(action)}
                          >
                            {action.label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
