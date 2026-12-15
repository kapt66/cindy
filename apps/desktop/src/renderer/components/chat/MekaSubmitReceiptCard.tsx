import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useInstalledGhosts } from '@/cindy-brain/useInstalledGhosts';
import { findLocalMekaReviewBoard } from '@/cindy-brain/SharedMekaReviewButton';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { openPluginInSidebar } from '@/features/right-sidebar/pluginPlacement';
import { toast } from '@/lib/toast';
import { safeMekaSubmitHttpsUrl } from '../../../shared/meka-submit-receipt';
import type { MekaSubmitChatReceipt } from './mekaSubmitReceiptProjection';

const existingStages: ReadonlyMap<string, string> = new Map([
  ['published', 'mekaReviewSubmit.stagePublished'],
  ['submitted', 'mekaReviewSubmit.stageQueued'],
  ['collecting', 'mekaReviewSubmit.stageQueued'],
  ['organizing_cl', 'mekaReviewSubmit.stagePreparing'],
  ['pending_local_check', 'mekaReviewSubmit.stageLocalChecking'],
  ['local_checking', 'mekaReviewSubmit.stageLocalChecking'],
  ['local_fixing', 'mekaReviewSubmit.stageLocalFixing'],
  ['waiting_related_submissions', 'chat.ghostCall.prStatus.mergeWaiting'],
  ['merge_reviewing', 'mekaReviewSubmit.stageRemoteReviewing'],
  ['joint_reviewing', 'mekaReviewSubmit.stageRemoteReviewing'],
  ['remote_reviewing', 'mekaReviewSubmit.stageRemoteReviewing'],
  ['gate_checking', 'mekaReviewSubmit.stageGateChecking'],
  ['remote_fixing', 'mekaReviewSubmit.stageRemoteFixing'],
  ['paused_local_limit', 'mekaReviewSubmit.stagePaused'],
  ['paused_remote_manual', 'mekaReviewSubmit.stagePaused'],
  ['paused_cleanup_blocked', 'mekaReviewSubmit.stagePaused'],
  ['program_intervention', 'mekaReviewSubmit.stageWaitingApproval'],
  ['waiting_human_approval', 'mekaReviewSubmit.stageWaitingApproval'],
  ['auto_submitting', 'mekaReviewSubmit.stageSubmitting'],
  ['outcome_unknown', 'mekaReviewSubmit.stageOutcomeUnknown'],
  ['local_cleaning', 'mekaReviewSubmit.stageCleaning'],
  ['completed', 'mekaReviewSubmit.stageCompleted'],
  ['cancelled', 'mekaReviewSubmit.stageCancelled'],
]);

export function MekaSubmitReceiptCard({ receipt }: { receipt: MekaSubmitChatReceipt }) {
  const { t } = useTranslation();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const board = findLocalMekaReviewBoard(useInstalledGhosts(Boolean(owner.dataOwnerId)));
  const p4 = receipt.kind === 'p4_review';
  const status = receipt.existing ? existingStages.get(receipt.pipelineStage ?? '') ?? 'mekaSubmitCard.existing' : 'mekaReviewSubmit.stagePublished';
  const title = [receipt.jiraKey, receipt.summary].filter(Boolean).join(' ');
  const repo = [receipt.repository, receipt.submodulePath].filter(Boolean).join(' · ');
  const count = receipt.filesCount === undefined ? undefined : t('mekaSubmitCard.files', { count: receipt.filesCount });
  const people = receipt.reviewers.length ? t('mekaSubmitCard.reviewers', { names: receipt.reviewers.join(t('mekaSubmitCard.separator')) }) : undefined;
  const urls = [
    [receipt.reviewUrl, p4 ? 'mekaSubmitCard.openSwarm' : 'mekaSubmitCard.openMr'],
    [receipt.jiraUrl, 'mekaSubmitCard.openJira'],
    [receipt.psbUrl, 'mekaSubmitCard.openPsb'],
  ] as const;
  const revert = receipt.revert === 'reverted' ? 'mekaSubmitCard.reverted'
    : receipt.revert === 'kept' ? 'mekaSubmitCard.kept'
      : receipt.revert === 'partial' ? 'mekaSubmitCard.partial'
        : receipt.revert === 'failed' ? 'mekaReviewSubmit.p4RevertFailed'
          : receipt.revert === 'skipped' ? 'mekaReviewSubmit.p4RevertSkipped' : undefined;
  const warned = receipt.revert === 'partial' || receipt.revert === 'failed' || receipt.revert === 'skipped';
  const open = async (url: string) => {
    try {
      if ((await window.electronAPI?.openExternal?.(url))?.success) return;
    } catch {}
    toast.error(t('mekaReviewSubmit.openExternalFailed'));
  };
  return <section aria-label={title} className="w-full max-w-xl space-y-2 rounded-md border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3">
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone="outline">{p4 ? 'P4 Swarm' : 'GitLab MR'}</Badge>
      <Badge tone="outline">{t(status)}</Badge>
      <span className="text-12 tabular-nums text-[var(--text-secondary)]">
        {p4 ? '#' + receipt.externalId + (receipt.changelist ? ' · CL ' + receipt.changelist : '') : '!' + receipt.externalId}
      </span>
    </div>
    <div className="break-words text-13 font-medium text-[var(--text-primary)]">{title}</div>
    {repo && <p className="truncate text-12 text-[var(--text-secondary)]" title={repo}>{repo}</p>}
    {(people || count || revert) && <p className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5 text-12 text-[var(--text-secondary)]">
      {people && <span className="min-w-0 truncate" title={people}>{people}</span>}
      {count && <span>{count}</span>}
      {revert && <span className={warned ? 'text-[var(--warning-fg)]' : undefined}>{t(revert)}</span>}
    </p>}
    <div className="flex flex-wrap gap-1">
      {urls.map(([value, label]) => {
        const url = safeMekaSubmitHttpsUrl(value);
        return url && <Button key={label} type="button" size="sm" tone="quiet" variant="secondary" compact
          onClick={() => void open(url)}>{t(label)}</Button>;
      })}
      {board && <Button type="button" size="sm" tone="quiet" variant="secondary" compact onClick={() => {
        if (isDataOwnerGenerationCurrent(owner)) void openPluginInSidebar(board, 'panel', 'left');
      }}>{t('mekaReviewSubmit.reviewBoard')}</Button>}
    </div>
  </section>;
}
