import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, RefreshCw } from 'lucide-react';

import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { ErrorNotice } from '@/components/ui/error-notice';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

import {
  psbWorkspaceHealth,
  type PsbRemoteWorkspace,
} from '../../../../shared/psb-remote-workspace';
import { psbFailureText } from '../psbFailureText';
import { WorkspaceVcsNoticeView } from '../vcs/WorkspaceVcsNoticeView';
import { psbFailureDiagnosticText } from '../dialog/psbFailure';
import { PsbWorkspaceRow } from '../dialog/PsbWorkspaceRow';
import { usePsbOccupyConfirmation } from '../dialog/PsbOccupyNoteConfirm';
import type { RemoteWorkspacePickerCreated } from '../dialog/psbSessionIdentity';
import { psbWorkspaceNote, psbWorkspaceRowDisplayName } from '../dialog/psbWorkspaceDisplay';
import { usePsbWorkspaceListKeyboard } from '../dialog/usePsbWorkspaceListKeyboard';
import { usePsbWorkspaceSelection } from '../dialog/usePsbWorkspaceSelection';

export interface PsbWorkspacePickerProps {
  open: boolean;
  selectedWorkspaceId: string | null;
  onSelect: (created: RemoteWorkspacePickerCreated) => void;
  onCreate: () => void;
  disabled?: boolean;
}

export function PsbWorkspacePicker({
  open,
  selectedWorkspaceId,
  onSelect,
  onCreate,
  disabled = false,
}: PsbWorkspacePickerProps) {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const confirmOccupyWithNote = usePsbOccupyConfirmation();
  const selection = usePsbWorkspaceSelection({ open, disabled });

  const selectedIndex = selection.workspaces.findIndex(
    (workspace) => workspace.id === selectedWorkspaceId,
  );

  const keyboard = usePsbWorkspaceListKeyboard({
    role: 'listbox',
    ariaLabel: t('remoteWorkspace.dialog.tabExisting'),
    itemCount: selection.workspaces.length,
    isEnabled: (index) => {
      const workspace = selection.workspaces[index];
      return !!workspace && psbWorkspaceHealth(workspace).canStartSession;
    },
    selectedIndex,
    onMoveFocus: () => undefined,
  });

  const handleActivate = useCallback(
    async (workspace: PsbRemoteWorkspace) => {
      if (disabled || selection.pendingOccupy) return;
      const outcome = selection.requestSelect(workspace);
      if (outcome.kind === 'blocked') return;
      if (outcome.kind === 'selected') {
        const created = selection.handoffSelection();
        if (created) onSelect(created);
        return;
      }
      const name =
        selection.labels.get(workspace.id)?.name ?? psbWorkspaceRowDisplayName(workspace);
      const confirmation = await confirmOccupyWithNote({
        confirm,
        workspaceName: name,
        initialNote: psbWorkspaceNote(workspace),
      });
      if (!confirmation.confirmed) {
        selection.cancelOccupy();
        return;
      }
      const created = await selection.confirmOccupy(confirmation.note);
      if (!created) return;
      const handoff = selection.handoffSelection();
      if (handoff) onSelect(handoff);
    },
    [confirm, confirmOccupyWithNote, disabled, onSelect, selection, t],
  );

  return (
    <div data-testid="psb-workspace-picker" className="flex flex-col">
      <div className="flex items-center justify-between px-3 pb-1 pt-2">
        <span className="text-xs font-normal text-[var(--folder-label)]">
          {t('remoteWorkspace.dialog.tabExisting')}
        </span>
        <button
          type="button"
          aria-label={t('remoteWorkspace.dialog.refresh')}
          title={t('remoteWorkspace.dialog.refresh')}
          disabled={selection.listLoading || selection.busy || disabled}
          onClick={() => void selection.refresh()}
          className="inline-flex size-5 items-center justify-center rounded-full text-[var(--folder-item-path)] hover:bg-[var(--surface-hover)] disabled:opacity-40"
        >
          <span
            className={selection.listLoading ? 'inline-flex animate-spin motion-reduce:animate-none' : 'inline-flex'}
            aria-hidden="true"
          >
            <RefreshCw size={12} />
          </span>
        </button>
      </div>

      {selection.listError ? (
        <ErrorNotice
          className="mx-1 mb-1"
          message={psbFailureText(t, selection.listError)}
          description={psbFailureDiagnosticText(selection.listError) ?? undefined}
          actions={
            <button
              type="button"
              disabled={selection.listLoading}
              onClick={() => void selection.refresh()}
              className="text-xs font-medium text-[var(--error-fg)] underline-offset-2 hover:underline disabled:opacity-40"
            >
              {t('remoteWorkspace.dialog.refresh')}
            </button>
          }
        />
      ) : null}

      <div
        data-folder-picker-scroll="true"
        className="pending-queue-scroll max-h-[216px] overflow-y-auto overscroll-contain"
        {...keyboard.containerProps}
        aria-busy={selection.busy || undefined}
      >
        {selection.listLoading && selection.workspaces.length === 0 ? (
          <div className="flex items-center gap-2 px-3 py-[10px] text-sm text-[var(--folder-item-path)]">
            <Spinner size={14} />
            {t('remoteWorkspace.dialog.workspaceListLoading')}
          </div>
        ) : null}
        {!selection.listLoading && !selection.listError && selection.workspaces.length === 0 ? (
          <div className="px-3 py-[10px] text-sm text-[var(--folder-item-path)]">
            {t('remoteWorkspace.dialog.workspaceListEmpty')}
          </div>
        ) : null}
        {selection.workspaces.map((workspace: PsbRemoteWorkspace, index: number) => (
          <PsbWorkspaceRow
            key={workspace.id}
            workspace={workspace}
            health={psbWorkspaceHealth(workspace)}
            labels={
              selection.labels.get(workspace.id) ?? {
                name: workspace.title || workspace.id,
                secondary: null,
              }
            }
            selected={workspace.id === selectedWorkspaceId}
            occupying={selection.occupyingId === workspace.id}
            busy={selection.busy}
            disabled={disabled}
            testId={`psb-picker-workspace-row-${workspace.id}`}
            keyboardProps={keyboard.getItemProps(index)}
            onActivate={() => {
              if (disabled) return;
              keyboard.noteActivated(index);
              void handleActivate(workspace);
            }}
          />
        ))}
      </div>

      {selection.vcsNotice ? (
        <div className="mx-1 mt-1" data-testid="psb-picker-vcs-notice-slot">
          <WorkspaceVcsNoticeView
            workspaceId={selection.vcsNotice.workspaceId}
            notice={selection.vcsNotice.notice}
            variant="inline"
          />
        </div>
      ) : null}

      {selection.visibleActionError ? (
        <ErrorNotice
          className="mx-1 mt-1"
          message={psbFailureText(t, selection.visibleActionError)}
          description={psbFailureDiagnosticText(selection.visibleActionError) ?? undefined}
        />
      ) : null}

      <div className="mx-2 my-1 h-px bg-[var(--folder-picker-border)]" />
      <button
        type="button"
        data-testid="psb-picker-create-workspace"
        disabled={disabled || selection.busy}
        onClick={onCreate}
        className={cn(
          'flex w-full items-center gap-3 rounded-[8px] px-3 py-[10px] text-left transition-colors outline-none',
          'hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
          'disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent',
        )}
      >
        <Plus size={16} className="shrink-0 text-[var(--folder-item-icon)]" />
        <span className="relative top-px text-sm font-medium text-[var(--folder-item-name)]">
          {t('remoteWorkspace.dialog.createWorkspace')}
        </span>
      </button>
    </div>
  );
}
