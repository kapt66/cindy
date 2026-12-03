import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

/** 统一风格的空态：图标 + 标题 + 一句说明，居中；不摆假按钮。 */
export function AdminEmptyState({
  icon: Icon,
  title,
  hint,
  testId,
  tone = 'neutral',
  action,
}: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly hint?: string;
  readonly testId?: string;
  readonly tone?: 'neutral' | 'failed';
  readonly action?: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="flex h-full min-h-0 flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <Icon
        size={22}
        className={tone === 'failed' ? 'text-[var(--error-fg)]' : 'text-[var(--text-tertiary)]'}
        aria-hidden
      />
      <p className="text-13 font-medium text-[var(--text-primary)]">{title}</p>
      {hint ? (
        <p className="max-w-[360px] text-12 leading-[1.667] text-[var(--text-secondary)]">{hint}</p>
      ) : null}
      {action}
    </div>
  );
}
