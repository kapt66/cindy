import { ChevronRight, RotateCw, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

import { canDetachMekaMergePreview, mekaMergePreflight, type MekaReviewMergePreview as Preview, type MekaReviewMergePreviewRun } from '../../../shared/meka-review-submit';
import { formatMekaReviewDetail } from './errorFormatting';
import { ReceiptLink, safeExternalHttpUrl } from './MekaReviewSubmitReceiptView';

export function MergeRepositoryLink({ run }: { run: MekaReviewMergePreviewRun }) {
  const { t } = useTranslation();
  let link = safeExternalHttpUrl(run.reviewUrl);
  if (link && run.provider === 'gitlab') {
    const url = new URL(link);
    if (/\/merge_requests\/\d+\/?$/u.test(url.pathname)) url.pathname = url.pathname.replace(/\/$/u, '') + '/diffs';
    link = url.href;
  }
  const label = run.provider === 'p4' ? t('mekaReviewSubmit.mergeOpenSwarm') : t('mekaReviewSubmit.mergeOpenGitLab');
  return <ReceiptLink url={link} label={label} />;
}

function MergeRepository({ run, expanded, renderOptions, onFiles, loading, single }: {
  run: MekaReviewMergePreviewRun;
  expanded: boolean;
  renderOptions: (run: MekaReviewMergePreviewRun) => ReactNode;
  onFiles: (run: MekaReviewMergePreviewRun, opener: HTMLButtonElement) => void;
  loading: boolean;
  single: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<boolean>();
  const showOptions = !run.alreadyLanded && (open ?? expanded);
  const { warnings, blockers } = mekaMergePreflight(run, single);
  const protectedCount = run.files.filter(file => file.protectedPath).length;
  const ref = run.provider === 'p4' && run.clNumber ? 'CL ' + run.clNumber : run.sourceBranch;
  const heading = <>
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <Badge>{run.provider === 'p4' ? 'P4' : 'Git'}</Badge>
      <span className="min-w-0 truncate text-13 font-medium" title={run.repoDisplayName || run.repoKey}>{run.repoDisplayName || run.repoKey}</span>
      <span className="text-12 tabular-nums text-[var(--text-secondary)]">{t('mekaReviewSubmit.mergeRepoFileCount', { total: run.totalFileCount })}</span>
      {protectedCount > 0 && <Badge tone="outline" className="text-[var(--warning-fg)] tabular-nums">
        {t('mekaReviewSubmit.mergeProtectedCount', { total: protectedCount })}
      </Badge>}
      <Badge tone="outline">{run.alreadyLanded ? t('mekaReviewSubmit.mergeLandedSkipped') : run.stageLabel}</Badge>
    </span>
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-12 text-[var(--text-secondary)]">
      {ref && <span className="break-all font-mono">{ref}</span>}
      {run.currentAssignee && <span className="break-words">{run.currentAssignee.name || run.currentAssignee.email}</span>}
      {run.isDifferentAssignee && !run.alreadyLanded && <Badge tone="outline" className="text-[var(--warning-fg)]">{t('mekaReviewSubmit.mergeCosign')}</Badge>}
      {run.landedRef && run.alreadyLanded && <span className="break-all font-mono">{run.landedRef}</span>}
    </span>
  </>;
  return <li className="overflow-hidden rounded-xl border border-[color-mix(in_srgb,var(--border-default)_70%,transparent)] bg-[color-mix(in_srgb,var(--surface)_50%,transparent)]">
    <div className="grid items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
      {run.alreadyLanded ? <div className="min-w-0 space-y-1">{heading}</div> :
        <button type="button" aria-expanded={showOptions} onClick={() => setOpen(!showOptions)}
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
          <ChevronRight size={14} aria-hidden className={cn('shrink-0', showOptions && 'rotate-90')} />
          <span className="min-w-0 space-y-1">{heading}</span>
        </button>}
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
        <Button variant="secondary" tone="quiet" size="sm" compact disabled={loading || (!run.files.length && !run.truncated)}
          onClick={event => onFiles(run, event.currentTarget)}>{t('mekaReviewSubmit.mergeViewFiles')}</Button>
        <MergeRepositoryLink run={run} />
      </div>
    </div>
    {showOptions && <div className="space-y-3 border-t border-[var(--border-default)] px-3.5 py-3">
      {[...new Set([run.unreviewedWarning, ...warnings].filter(Boolean))].map(warning => (
        <p key={warning} className="break-words text-12 text-[var(--warning-fg)]">
          {formatMekaReviewDetail(warning ?? '', 'preflight') || t('mekaReviewSubmit.mergeReviewWarning')}
        </p>
      ))}
      {blockers.map((blocker, index) => <p key={index} className="break-words text-12 text-[var(--text-danger)]">
        {formatMekaReviewDetail(blocker, 'preflight') || t('mekaReviewSubmit.mergeBlocked')}
      </p>)}
      {renderOptions(run)}
    </div>}
  </li>;
}

export function MekaReviewMergePreview({ preview, loading, failed, stale, single, detachConfirmed, onRefresh, onSingle, onDetachConfirmed, onFiles,
  renderOptions }: {
  preview?: Preview;
  loading: boolean;
  failed: boolean;
  stale: boolean;
  single: boolean;
  detachConfirmed: boolean;
  onRefresh: () => void;
  onSingle: (single: boolean) => void;
  onDetachConfirmed: (confirmed: boolean) => void;
  onFiles: (run: MekaReviewMergePreviewRun, opener: HTMLButtonElement) => void;
  renderOptions: (run: MekaReviewMergePreviewRun) => ReactNode;
}) {
  const { t } = useTranslation();
  const runs = preview?.runs.filter(run => !single || run.runId === preview.requestedRunId) ?? [];
  const requested = single && runs[0] ? mekaMergePreflight(runs[0], true) : undefined;
  const ready = preview && requested && requested.allowed[preview.action] && requested.blockers.length === 0;
  const summary = requested ? { totalCount: 1, actionableCount: ready ? 1 : 0, alreadyLandedCount: 0,
    blockedCount: ready ? 0 : 1, unreviewedCount: Number(!runs[0].localCheckPassed),
    differentAssigneeCount: Number(Boolean(runs[0]?.isDifferentAssignee)) } : preview?.summary;
  const files = runs.reduce((count, run) => count + run.totalFileCount, 0);
  return <section className="space-y-3" aria-busy={loading}>
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-14 font-medium">{t('mekaReviewSubmit.mergePreviewHeading')}</h3>
      <Button size="sm" variant="secondary" compact onClick={onRefresh} loading={loading}>
        <RotateCw size={13} aria-hidden />{failed ? t('mekaReviewSubmit.retry', '重试') : t('mekaReviewSubmit.mergeRefresh')}
      </Button>
    </div>
    {loading && !preview && <div role="status" className="space-y-2">
      <p className="text-12 text-[var(--text-secondary)]">{t('mekaReviewSubmit.mergePreviewLoading')}</p>
      <div aria-hidden className="h-10 rounded-lg bg-[var(--surface-chip)]" />
      <div aria-hidden className="h-20 rounded-lg bg-[var(--surface-chip)]" />
    </div>}
    {failed && <p role="alert" className="text-13 text-[var(--text-danger)]">{t('mekaReviewSubmit.mergePreviewFailed')}</p>}
    {stale && <p role="alert" className="text-13 text-[var(--text-danger)]">{t('mekaReviewSubmit.mergePreviewStale')}</p>}
    {preview && summary && <>
      <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-[var(--surface-chip)] px-3 py-2 text-13 tabular-nums">
        <span>{t('mekaReviewSubmit.mergeTotalRepos', { total: summary.totalCount })}</span>
        <span>{t('mekaReviewSubmit.mergeReadyRepos', { total: summary.actionableCount })}</span>
        <span>{t('mekaReviewSubmit.mergeSkippedRepos', { total: summary.alreadyLandedCount })}</span>
        <span>{t('mekaReviewSubmit.mergeFileList', { total: files })}</span>
      </div>
      <div className="flex flex-wrap gap-2 text-[var(--warning-fg)]">
        {summary.unreviewedCount > 0 && <Badge tone="outline">{t('mekaReviewSubmit.mergeUnreviewedRepos', { total: summary.unreviewedCount })}</Badge>}
        {summary.differentAssigneeCount > 0 && <Badge tone="outline">{t('mekaReviewSubmit.mergeCosignRepos', { total: summary.differentAssigneeCount })}</Badge>}
        {runs.some(run => run.files.some(file => file.protectedPath)) && <Badge tone="outline">{t('mekaReviewSubmit.mergeProtectedPath')}</Badge>}
        {summary.blockedCount > 0 && <Badge tone="outline" className="text-[var(--text-danger)]">{t('mekaReviewSubmit.mergeBlockedRepos', { total: summary.blockedCount })}</Badge>}
      </div>
      <ul className="space-y-2">{runs.map(run => <MergeRepository key={run.runId} run={run} renderOptions={renderOptions} loading={loading || failed} onFiles={onFiles} single={single}
        expanded={run.runId === preview.requestedRunId || Boolean(run.unreviewedWarning || run.preflightWarnings.length ||
          run.preflightBlockers.length || run.files.some(file => file.protectedPath))} />)}</ul>
      {canDetachMekaMergePreview(preview) && <details className="group/detach rounded-lg border border-[var(--border-default)] px-3 py-2">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-13">
          <ChevronRight size={14} aria-hidden className="shrink-0 group-open/detach:rotate-90" />
          {t('mekaReviewSubmit.mergeDetachHeading')}
        </summary>
        <div className="mt-2 space-y-2">
          <label className="flex cursor-pointer items-center gap-2 text-13">
            <Checkbox checked={single} onChange={event => onSingle(event.target.checked)} />
            {t('mekaReviewSubmit.mergeDetachSingle')}
          </label>
          {single && <label className={cn('flex cursor-pointer items-start gap-2 rounded-lg p-2 text-13',
            'bg-[var(--warning-bg-soft)] text-[var(--warning-fg)]')}>
            <Checkbox checked={detachConfirmed} onChange={event => onDetachConfirmed(event.target.checked)} />
            <TriangleAlert size={14} aria-hidden className="shrink-0" />
            {t('mekaReviewSubmit.mergeDetachRisk')}
          </label>}
        </div>
      </details>}
    </>}
  </section>;
}
