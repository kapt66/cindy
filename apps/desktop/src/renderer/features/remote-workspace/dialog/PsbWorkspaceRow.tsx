import { useId } from 'react';
import { Check, Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';
import { Spinner } from '@/components/ui/spinner';

import type {
  PsbRemoteWorkspace,
  PsbWorkspaceHealth,
} from '../../../../shared/psb-remote-workspace';
import { formatWorkspaceOccupancy } from '../occupancyLabel';
import {
  psbWorkspaceNote,
  psbWorkspaceUnavailableReason,
  type PsbWorkspaceRowLabels,
} from './psbWorkspaceDisplay';
import { WorkspaceStatusBadge } from './WorkspaceStatusBadge';

const ROW_CLASS = cn(
  'flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors outline-none',
  'border-[var(--border-default)]',
);
const MEKA_ROW_BUTTON_CLASS = cn(
  'focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
  'disabled:cursor-not-allowed disabled:opacity-60',
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-60',
  'enabled:hover:bg-[var(--surface-hover)]',
);
const ROW_SELECTED_CLASS = 'border-[var(--accent-emphasis)] bg-[var(--surface-hover)]';

function formatMekaOccupancyElapsed(mekaElapsedSeconds: number): string {
  return [
    Math.floor(mekaElapsedSeconds / 3_600),
    Math.floor((mekaElapsedSeconds % 3_600) / 60),
    mekaElapsedSeconds % 60,
  ]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

export interface PsbWorkspaceRowKeyboardProps {
  readonly role: 'radio' | 'option';
  readonly tabIndex: number;
  readonly 'aria-checked'?: boolean;
  readonly 'aria-selected'?: boolean;
  readonly ref: (element: HTMLButtonElement | null) => void;
  readonly onFocus: () => void;
}

export interface PsbWorkspaceRowProps {
  readonly workspace: PsbRemoteWorkspace;
  readonly health: PsbWorkspaceHealth;
  readonly mekaOccupancyNow?: number;
  readonly mekaReadOnly?: boolean;
  readonly labels: PsbWorkspaceRowLabels;
  readonly selected: boolean;
  readonly occupying: boolean;
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly testId: string;
  readonly keyboardProps: PsbWorkspaceRowKeyboardProps;
  readonly onActivate: () => void;
}

export function PsbWorkspaceRow({
  workspace,
  health,
  mekaOccupancyNow,
  mekaReadOnly = false,
  labels,
  selected,
  occupying,
  busy,
  disabled = false,
  testId,
  keyboardProps,
  onActivate,
}: PsbWorkspaceRowProps) {
  const { t } = useTranslation();
  const mekaElapsedId = useId();
  const note = psbWorkspaceNote(workspace);
  const unavailable = !health.canStartSession;
  const rowDisabled = unavailable || disabled;
  const hoverHint =
    health.lock === 'other' ? psbWorkspaceUnavailableReason(workspace, health, t) : null;
  const lockLabel =
    health.lock === 'mine' ? formatWorkspaceOccupancy(workspace.occupancy, t) : null;
  const mekaOccupant =
    mekaOccupancyNow !== undefined && workspace.occupancy.occupied
      ? (lockLabel ?? formatWorkspaceOccupancy(workspace.occupancy, t))
      : null;
  const mekaOccupiedAt = workspace.occupancy.occupiedAt;
  const mekaElapsedSeconds =
    mekaOccupancyNow !== undefined && mekaOccupiedAt !== null && mekaOccupiedAt > 0
      ? Math.max(0, Math.floor((mekaOccupancyNow - mekaOccupiedAt) / 1_000))
      : null;
  const occupyingLabel = occupying ? t('remoteWorkspace.dialog.confirmOccupy.occupying') : null;
  const mekaBadgeLabel = t(health.badgeKey);
  const mekaRowName = [labels.name, labels.secondary, mekaOccupant ?? lockLabel, mekaBadgeLabel]
    .filter(Boolean)
    .join(' · ');
  const mekaDialogRow = mekaOccupancyNow !== undefined;
  const mekaWorkspaceLabel = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span
        className={cn(
          'w-full truncate text-13 font-medium',
          mekaDialogRow && !mekaReadOnly && (rowDisabled || busy || occupying)
            ? 'text-[var(--text-secondary)]'
            : 'text-[var(--text-primary)]',
        )}
        title={
          mekaDialogRow && labels.name !== workspace.id
            ? `${labels.name} · ${workspace.id}`
            : workspace.id
        }
      >
        {labels.name}
      </span>
      {labels.secondary ? (
        <span
          className="w-full truncate text-12 text-[var(--text-secondary)]"
          title={labels.secondary}
        >
          {labels.secondary}
        </span>
      ) : null}
      {note ? (
        <span
          className="w-full truncate text-11 text-[var(--text-secondary)]"
          title={note}
          data-testid={`${testId}-note`}
        >
          {note}
        </span>
      ) : null}
    </span>
  );
  const mekaStatusBadge = (
    <WorkspaceStatusBadge
      tone={health.tone}
      label={mekaBadgeLabel}
      className={
        mekaDialogRow
          ? 'min-w-0 shrink whitespace-normal text-right [overflow-wrap:anywhere]'
          : undefined
      }
    />
  );
  const mekaLock = lockLabel ? (
    <span
      title={lockLabel}
      aria-label={lockLabel}
      className="inline-flex shrink-0 text-[var(--accent-emphasis)]"
    >
      <Lock size={12} aria-hidden />
    </span>
  ) : null;

  const mekaRowContent = (
    <>
      {!mekaReadOnly ? (
        <span className="flex size-4 shrink-0 items-center justify-center">
          {occupying ? (
            <Spinner size={14} />
          ) : selected ? (
            <Check size={14} className="text-[var(--accent-emphasis)]" aria-hidden />
          ) : null}
        </span>
      ) : null}
      {mekaDialogRow ? (
        <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 text-12 [@container(min-width:27rem)]:grid-cols-[minmax(0,7fr)_minmax(0,5fr)_minmax(9ch,max-content)_7rem]">
          {mekaWorkspaceLabel}
          {mekaOccupant ? (
            <span
              className="col-start-1 row-start-2 truncate font-medium text-[var(--text-primary)] [@container(min-width:27rem)]:col-start-2 [@container(min-width:27rem)]:row-start-1"
              title={mekaOccupant}
            >
              {mekaOccupant}
            </span>
          ) : null}
          {mekaOccupant && mekaElapsedSeconds !== null ? (
            <time
              id={mekaElapsedId}
              className="col-start-2 row-start-2 justify-self-end whitespace-nowrap tabular-nums text-[var(--text-secondary)] [@container(min-width:27rem)]:col-start-3 [@container(min-width:27rem)]:row-start-1"
              dateTime={`PT${mekaElapsedSeconds}S`}
            >
              {formatMekaOccupancyElapsed(mekaElapsedSeconds)}
            </time>
          ) : null}
          <span className="col-start-2 row-start-1 flex max-w-[42cqi] items-center gap-1.5 justify-self-end [@container(min-width:27rem)]:col-start-4 [@container(min-width:27rem)]:max-w-full">
            {mekaLock}
            {mekaStatusBadge}
          </span>
        </span>
      ) : (
        <>
          {mekaWorkspaceLabel}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {mekaStatusBadge}
            {mekaLock}
          </span>
        </>
      )}
    </>
  );

  if (mekaReadOnly) {
    return (
      <li data-testid={testId} className={ROW_CLASS}>
        {mekaRowContent}
      </li>
    );
  }

  return (
    <button
      {...keyboardProps}
      type="button"
      data-testid={testId}
      data-selected={selected ? 'true' : undefined}
      data-available={health.canStartSession ? 'true' : 'false'}
      data-lock-state={health.lock}
      data-occupying={occupying ? 'true' : undefined}
      title={hoverHint ?? occupyingLabel ?? undefined}
      disabled={rowDisabled}
      aria-label={mekaOccupancyNow !== undefined ? mekaRowName : undefined}
      aria-describedby={mekaOccupant && mekaElapsedSeconds !== null ? mekaElapsedId : undefined}
      aria-busy={occupying || undefined}
      aria-disabled={rowDisabled || busy || occupying ? true : undefined}
      onClick={() => {
        if (rowDisabled || busy || occupying) return;
        onActivate();
      }}
      className={cn(
        ROW_CLASS,
        MEKA_ROW_BUTTON_CLASS,
        mekaDialogRow && 'disabled:opacity-100 aria-disabled:opacity-100',
        selected && ROW_SELECTED_CLASS,
      )}
    >
      {mekaRowContent}
    </button>
  );
}
