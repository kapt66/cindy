import { ChevronRight, RotateCw, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

import { canDetachMekaMergePreview, type MekaReviewMergePreview as Preview, type MekaReviewMergePreviewRun } from '../../../shared/meka-review-submit';
import { formatMekaReviewDetail } from './errorFormatting';
import { ReceiptLink, safeExternalHttpUrl } from './MekaReviewSubmitReceiptView';

function MergeRepository({ run, expanded, renderOptions }: {
  run: MekaReviewMergePreviewRun;
  expanded: boolean;
  renderOptions: (run: MekaReviewMergePreviewRun) => ReactNode;
}) {
  const { t } = useTranslation();
  const [filesExpanded, setFilesExpanded] = useState(false);
  const fileLabels = {
    add: t('mekaReviewSubmit.mergeFileAdded'), edit: t('mekaReviewSubmit.mergeFileChanged'),
    delete: t('mekaReviewSubmit.mergeFileDeleted'), rename: t('mekaReviewSubmit.mergeFileRenamed'),
    unknown: t('mekaReviewSubmit.mergeFileUnknown'),
  };
  let link = safeExternalHttpUrl(run.reviewUrl);
  if (link && run.provider === 'gitlab') {
    const url = new URL(link);
    if (/\/merge_requests\/\d+\/?$/u.test(url.pathname)) url.pathname = url.pathname.replace(/\/$/u, '') + '/diffs';
    link = url.href;
  }
  const linkLabel = run.provider === 'p4' ? t('mekaReviewSubmit.mergeOpenSwarm') : t('mekaReviewSubmit.mergeOpenGitLab');
  const ref = run.provider === 'p4' && run.clNumber ? 'CL ' + run.clNumber : run.sourceBranch;
  return <details open={expanded} className="group/repo min-w-0 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2.5 text-13">
      <ChevronRight size={14} aria-hidden className="shrink-0 group-open/repo:rotate-90" />
      <span className="min-w-0 flex-1 break-words font-medium">{run.repoDisplayName || run.repoKey}</span>
      <Badge>{run.provider === 'p4' ? 'P4' : 'Git'}</Badge>
      <Badge tone="outline">{run.alreadyLanded ? t('mekaReviewSubmit.mergeLandedSkipped') : run.stageLabel}</Badge>
    </summary>
    <div className="space-y-3 border-t border-[var(--border-default)] p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-12 text-[var(--text-secondary)]">
        {ref && <span className="break-all font-mono">{ref}</span>}
        {run.currentAssignee && <span className="break-words">{run.currentAssignee.name || run.currentAssignee.email}</span>}
        {run.isDifferentAssignee && !run.alreadyLanded && <Badge tone="outline" className="text-[var(--warning-fg)]">{t('mekaReviewSubmit.mergeCosign')}</Badge>}
        {run.landedRef && run.alreadyLanded && <span className="break-all font-mono">{run.landedRef}</span>}
        <ReceiptLink url={link} label={linkLabel} />
      </div>
      {run.files.length > 0 && <section className="space-y-1.5">
        <h4 className="text-13 font-medium">{t('mekaReviewSubmit.mergeFileList', { total: run.totalFileCount })}</h4>
        <ul className="max-h-48 divide-y divide-[var(--border-default)] overflow-y-auto rounded-lg border border-[var(--border-default)]">
          {run.files.slice(0, filesExpanded ? run.files.length : 8).map((file, index) =>
            <li key={file.path + ':' + index} className="flex min-w-0 items-start gap-2 px-2 py-1.5 text-12">
              <Badge tone="outline">{fileLabels[file.action]}</Badge>
              <span className="min-w-0 flex-1 break-all font-mono">{file.path}</span>
              {file.protectedPath && <Badge tone="outline" className="text-[var(--warning-fg)]">{t('mekaReviewSubmit.mergeProtectedPath')}</Badge>}
            </li>)}
        </ul>
        {run.files.length > 8 && <Button variant="secondary" size="sm" compact aria-expanded={filesExpanded}
          onClick={() => setFilesExpanded(value => !value)}>
          {filesExpanded ? t('mekaReviewSubmit.mergeCollapseFiles') : t('mekaReviewSubmit.mergeExpandFiles')}
        </Button>}
      </section>}
      {run.truncated && <p className="text-12 text-[var(--text-secondary)]">{t('mekaReviewSubmit.mergeFilesTruncated')}</p>}
      {!run.alreadyLanded && <>
        {[...new Set([run.unreviewedWarning, ...run.preflightWarnings].filter(Boolean))].map(warning => (
          <p key={warning} className="break-words text-12 text-[var(--warning-fg)]">
            {formatMekaReviewDetail(warning ?? '') || t('mekaReviewSubmit.mergeReviewWarning')}
          </p>
        ))}
        {run.preflightBlockers.map((blocker, index) => <p key={index} className="break-words text-12 text-[var(--text-danger)]">
          {formatMekaReviewDetail(blocker) || t('mekaReviewSubmit.mergeBlocked')}
        </p>)}
        {renderOptions(run)}
      </>}
    </div>
  </details>;
}

export function MekaReviewMergePreview({ preview, loading, failed, stale, single, detachConfirmed, onRefresh, onSingle, onDetachConfirmed,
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
  renderOptions: (run: MekaReviewMergePreviewRun) => ReactNode;
}) {
  const { t } = useTranslation();
  const summary = preview?.summary;
  const files = preview?.runs.reduce((count, run) => count + run.totalFileCount, 0);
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
        {preview.runs.some(run => run.files.some(file => file.protectedPath)) && <Badge tone="outline">{t('mekaReviewSubmit.mergeProtectedPath')}</Badge>}
        {summary.blockedCount > 0 && <Badge tone="outline" className="text-[var(--text-danger)]">{t('mekaReviewSubmit.mergeBlockedRepos', { total: summary.blockedCount })}</Badge>}
      </div>
      {preview.runs.map(run => <MergeRepository key={run.runId} run={run} renderOptions={renderOptions}
        expanded={run.runId === preview.requestedRunId || Boolean(run.unreviewedWarning || run.preflightWarnings.length ||
          run.preflightBlockers.length || run.files.some(file => file.protectedPath))} />)}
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
