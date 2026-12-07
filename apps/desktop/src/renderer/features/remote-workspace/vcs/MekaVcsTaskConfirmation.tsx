import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/lib/toast';
import type { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { buildMekaVcsFileCommandTargetKey } from '../../../../shared/meka-remote-tasks';
import type { MekaVcsRequest, MekaVcsResult, MekaVcsSnapshot } from '../../../../shared/meka-workspace-vcs';
import type { MekaVcsBatchImpact, MekaVcsExecutionAction, MekaVcsExecutionTarget } from '../../../../shared/meka-workspace-vcs-execution';
import { MekaRemoteCommandButton } from '../operations/MekaRemoteCommandButton';
import { useMekaRemoteCommand } from '../operations/useMekaRemoteCommand';

export interface MekaVcsExecutionSource {
  readonly workspaceId: string;
  readonly call: (request: MekaVcsRequest) => Promise<MekaVcsResult>;
}
export type MekaVcsRestoreSelection = MekaVcsExecutionTarget & { readonly snapshot: MekaVcsSnapshot };
type MekaPullCatalogue = ReadonlyMap<string, { kind: 'git' | 'p4'; label: string; relPath: string; available: boolean }>;

const mekaBatchEffects = {
  add: 'mekaWorkspaceVcs.change.add', modify: 'mekaWorkspaceVcs.change.modified', delete: 'mekaWorkspaceVcs.change.deleted',
  'discard-worktree': 'mekaWorkspaceVcs.execution.batch.discardWorktree',
  'sync-file': 'mekaWorkspaceVcs.execution.batch.syncFile',
  'discard-default-edit': 'mekaWorkspaceVcs.execution.batch.discardDefaultEdit',
} as const;

function MekaBatchConfirmation({ impact, catalogue }: { impact: MekaVcsBatchImpact; catalogue: MekaPullCatalogue }) {
  const { t } = useTranslation();
  return <ul className="min-w-0 space-y-3 text-13" data-meka-batch-impact>
    {impact.rows.map((row) => <li key={row.repositoryId} className="min-w-0 [overflow-wrap:anywhere]">
      <p className="font-medium text-[var(--text-primary)]">{catalogue.get(row.repositoryId)?.label}</p>
      {row.state === 'blocked' ? <p>{t('mekaWorkspaceVcs.execution.state.blocked')} · {
        t(row.reason === 'p4-opened-only' ? 'mekaLocalWorkspaceVcs.p4Coverage.opened-only' : 'mekaWorkspaceVcs.execution.unavailable')
      }</p> : <>
        {row.kind === 'git' ? <p className="text-12"><bdi>HEAD {row.version.head}</bdi> → <bdi>{row.version.targetOid}</bdi></p>
          : row.version.kind === 'p4-sync' ? <p className="text-12">{t('mekaWorkspaceVcs.execution.batch.upperChange',
            { change: row.version.upperChange })}</p> : null}
        {row.state === 'unchanged' && <p>{t('mekaWorkspaceVcs.execution.batch.unchanged')}</p>}
        <ul className="min-w-0 space-y-0.5">
          {row.files.map((file) => <li key={file.relativePath}>
            <bdi>{file.relativePath}</bdi> · {t(mekaBatchEffects[file.effect])}
            {'haveRevision' in file && <> · <bdi>#{file.haveRevision}</bdi> → <bdi>#{file.targetRevision}</bdi></>}
          </li>)}
        </ul>
      </>}
    </li>)}
  </ul>;
}


interface MekaVcsConfirmationOptions {
  source?: MekaVcsExecutionSource;
  catalogue?: MekaPullCatalogue;
  actions: readonly MekaVcsExecutionAction[];
  canRestore: (selection: MekaVcsRestoreSelection) => boolean;
  authorized: boolean;
  current: () => boolean;
  writeBlocked: boolean;
  canStart: () => boolean;
  confirm?: ReturnType<typeof useConfirmDialog>['confirm'];
  mekaBlockWrite: (repositoryId?: string) => void;
  refreshSelected: () => void;
}

export function useMekaVcsTaskConfirmation(options: MekaVcsConfirmationOptions) {
  const { t } = useTranslation();
  const latest = useRef(options);
  latest.current = options;
  const pull = { commandId: 'workspace.vcs.pullAll' } as const;
  const reset = { commandId: 'workspace.vcs.resetAll' } as const;
  const pullCommand = useMekaRemoteCommand(pull);
  const resetCommand = useMekaRemoteCommand(reset);
  const busy = pullCommand.loading || resetCommand.loading;
  const available = !!options.source && !!options.catalogue && options.actions.length > 0;
  function mekaCommandOptions(action: MekaVcsExecutionAction, selection?: MekaVcsRestoreSelection) {
    const title = t(action === 'pull-all' ? 'mekaWorkspaceVcs.execution.pullAll'
      : action === 'reset-all' ? 'mekaWorkspaceVcs.execution.resetAll' : 'mekaWorkspaceVcs.revert');
    return {
      title,
      onUnconfirmed: () => latest.current.mekaBlockWrite(selection?.repositoryId),
      onSettled: (task: { state: string }) => {
        if (task.state === 'disconnected' || task.state === 'timed_out') latest.current.mekaBlockWrite(selection?.repositoryId);
        latest.current.refreshSelected();
      },
      prepare: async () => {
        const { source, catalogue, confirm } = latest.current;
        const current = () => latest.current.source === source && latest.current.current() &&
          latest.current.authorized && !latest.current.writeBlocked && latest.current.canStart() &&
          latest.current.actions.includes(action) && (!selection || latest.current.canRestore(selection)) &&
          !!catalogue && latest.current.catalogue?.size === catalogue.size &&
          [...catalogue].every(([id, entry]) => {
            const next = latest.current.catalogue?.get(id);
            return next && next.kind === entry.kind && next.relPath === entry.relPath && next.available === entry.available;
          });
        if (!source || !catalogue || !confirm || !current()) return false;
        let proofId: string | undefined;
        if (selection) {
          const proof = await source.call({ action: 'prepareRevert', managed: true, workspaceId: source.workspaceId,
            repositoryId: selection.repositoryId, snapshot: selection.snapshot });
          if (proof.kind !== 'prepared' || !current()) return false;
          proofId = proof.proofId;
        }
        if (action === 'restore-file' && (!selection || !proofId)) return false;
        const result = await source.call({
          action: 'prepareVcsExecution', workspaceId: source.workspaceId,
          intent: action === 'restore-file' && selection && proofId
            ? { action, repositoryId: selection.repositoryId, proofId }
            : { action: action === 'reset-all' ? 'reset-all' : 'pull-all' },
        });
        if (!current()) return false;
        if (result.kind !== 'mekaVcsExecutionPlan' || result.workspaceId !== source.workspaceId || result.action !== action ||
          (selection && (result.target?.repositoryId !== selection.repositoryId || result.target.relativePath !== selection.relativePath))) {
          toast.error(t('mekaWorkspaceVcs.execution.unavailable'));
          return false;
        }
        const impact = result.batchImpact;
        if (!selection && !impact) return false;
        const content = impact ? <MekaBatchConfirmation impact={impact} catalogue={catalogue} />
          : <p className="break-words">{selection?.relativePath}</p>;
        if (impact && impact.state !== 'confirmable') {
          await confirm({ title, content, showCancel: false, confirmText: t('mekaWorkspaceExecution.close'),
            description: t(impact.state === 'unchanged' ? 'mekaWorkspaceVcs.execution.batch.unchanged' : 'mekaWorkspaceVcs.execution.batch.blocked') });
          return false;
        }
        const { confirmationId, expiresAt } = result;
        if (!confirmationId || !expiresAt || expiresAt <= Date.now()) return false;
        return { payload: { confirmationId }, stillCurrent: () => current() && Date.now() < expiresAt,
          confirm: {
            title, confirmText: title, describeContent: !!selection, content,
            ...(selection ? { confirmVariant: 'destructive', description: t('mekaWorkspaceVcs.revertWarning') } as const : {}),
            ...(action === 'reset-all' ? { confirmVariant: 'destructive', description: t('mekaWorkspaceVcs.execution.batch.resetWarning') } as const : {}),
          },
        };
      },
    };
  }
  return {
    available, busy, blocksWrite: busy || options.writeBlocked,
    restore: (selection: MekaVcsRestoreSelection) => void pullCommand.mekaRun?.({
      commandId: 'workspace.vcs.fileRevert',
      targetKey: buildMekaVcsFileCommandTargetKey({ repositoryId: selection.repositoryId, path: selection.relativePath }),
    }, mekaCommandOptions('restore-file', selection)),
    toolbar: (available || busy) && options.authorized && <div className="ms-auto flex shrink-0 gap-1">
      {(options.actions.includes('pull-all') || pullCommand.loading) && <MekaRemoteCommandButton
        type="button" size="sm" compact variant="secondary" command={pull} options={mekaCommandOptions('pull-all')}
        disabled={options.writeBlocked || !options.canStart() || resetCommand.loading} />}
      {(options.actions.includes('reset-all') || resetCommand.loading) && <MekaRemoteCommandButton
        type="button" size="sm" compact variant="secondary" command={reset} options={mekaCommandOptions('reset-all')}
        disabled={options.writeBlocked || !options.canStart() || pullCommand.loading} />}
    </div>,
  };
}
