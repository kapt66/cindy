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

export type MekaFlowCardShellState = 'user' | 'agent' | 'receipt';

const DIRECT_ACTION_LIMIT = 6;
const MEKA_FLOW_ROLE_ORDER: Record<MekaFlowActionRole, number> = {
  cancel: 0,
  secondary: 1,
  advice: 2,
  back: 3,
  primary: 4,
};
const MEKA_FLOW_CARD_HEIGHT = {
  user: 'h-auto min-h-[160px] max-h-[min(48dvh,440px)]',
  agent: 'h-11',
  receipt: 'h-auto min-h-[112px] max-h-[clamp(200px,45dvh,420px)]',
} as const;

export interface MekaFlowCardShellProps {
  state: MekaFlowCardShellState;
  label: string;
  header: ReactNode;
  children?: ReactNode;
  bodyScroll?: boolean;
  bodyLabel?: string;
  actions?: readonly MekaFlowAction[];
  onAction?: (action: MekaFlowAction) => void;
  actionDisabled?: (action: MekaFlowAction) => boolean;
  actionBusy?: boolean;
  footerNote?: ReactNode;
  footerInput?: ReactNode;
  footerOverride?: ReactNode;
  className?: string;
  bodyRef?: RefObject<HTMLDivElement | null>;
}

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
  left: MekaFlowAction[];
  directRight: MekaFlowAction[];
  overflow: MekaFlowAction[];
}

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
  const { direct: directRight, overflow } = splitActions(right);
  return { left, directRight, overflow };
}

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
              ? 'min-w-0 overflow-y-auto overscroll-contain px-3 py-2 [scrollbar-gutter:stable] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]'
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
