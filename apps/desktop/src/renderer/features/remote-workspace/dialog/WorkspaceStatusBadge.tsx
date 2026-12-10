import { cn } from '@/lib/utils';

import type { PsbWorkspaceTone } from '../../../../shared/psb-remote-workspace';

const TONE_TEXT_CLASS: Record<PsbWorkspaceTone, string> = {
  ok: 'text-[var(--remote-status-ready)]',
  warn: 'text-[var(--warning-fg)]',
  bad: 'text-[var(--error-fg)]',
  idle: 'text-[var(--text-tertiary)]',
};

export interface WorkspaceStatusBadgeProps {
  readonly tone: PsbWorkspaceTone;
  readonly label: string;
  readonly title?: string | null;
  readonly dataBadgeTone?: boolean;
  readonly className?: string;
}

export function WorkspaceStatusBadge({
  tone,
  label,
  title,
  dataBadgeTone = true,
  className,
}: WorkspaceStatusBadgeProps) {
  return (
    <span
      title={title ?? undefined}
      data-badge-tone={dataBadgeTone ? tone : undefined}
      className={cn(
        'inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-1.5 text-10 font-medium leading-[1.4]',
        'border-[color-mix(in_srgb,currentColor_35%,transparent)]',
        TONE_TEXT_CLASS[tone],
        className,
      )}
    >
      {label}
    </span>
  );
}
