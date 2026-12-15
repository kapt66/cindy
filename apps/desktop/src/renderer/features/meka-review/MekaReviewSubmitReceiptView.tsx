import type { TFunction } from 'i18next';
import { CheckCircle2, ExternalLink, TriangleAlert } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';

import type { MekaReviewLocalRevertReceipt, MekaReviewSubmitBatchResponse, MekaReviewSubmitBatchRunReceipt } from '../../../shared/meka-review-submit';
import { formatMekaReviewDetail, formatStructuredSubmitError, humanSubmitSummary } from './errorFormatting';

type ReceiptRepoFallback = Pick<MekaReviewSubmitBatchRunReceipt,
  'repoKey' | 'targetKey' | 'displayName' | 'repoKind' | 'targetType' | 'fileCount' | 'submitSummary'>;

type ReceiptFallback = Pick<MekaReviewSubmitBatchResponse, 'jiraKey' | 'jiraTitle' | 'reviewers'> & {
  repos: ReceiptRepoFallback[];
};

export interface MekaReviewSubmitReceipt {
  response: MekaReviewSubmitBatchResponse;
  fallback: ReceiptFallback;
}

const CARD = 'min-w-0 space-y-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3';
const METADATA = 'flex flex-wrap gap-x-4 gap-y-1 break-words text-12 text-[var(--text-secondary)]';
const LINKS = 'flex flex-wrap gap-2';
const ERROR_DETAIL = 'break-words text-12 text-[var(--text-danger)]';

export function ReviewTechnicalDetails({ text }: { text: string }) {
  const { t } = useTranslation();
  if (!text) return null;
  return <details className="min-w-0 text-12 text-[var(--text-secondary)]">
    <summary className="cursor-pointer">{t('mekaReviewSubmit.diagTechnicalDetails', '查看技术详情')}</summary>
    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono">{text}</pre>
  </details>;
}

function normalizeTitle(title: string): string {
  return title.normalize('NFKC').replace(/[\s·•・|:—–-]+/gu, ' ').trim();
}

export function safeExternalHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password
      ? parsed.href : null;
  } catch {
    return null;
  }
}

export function ReceiptLink({ url, label }: { url: string | null; label: string }) {
  const { t } = useTranslation();
  if (!url) return null;
  const open = async () => {
    const failed = () => toast.error(t('mekaReviewSubmit.openExternalFailed', '无法打开外部链接'));
    try {
      if (!(await window.electronAPI?.openExternal?.(url))?.success) failed();
    } catch {
      failed();
    }
  };
  return <Button variant="secondary" tone="quiet" size="sm" compact onClick={() => void open()}>
    <ExternalLink size={12} aria-hidden="true" />{label}
  </Button>;
}

function stageLabel(t: TFunction, stage: string): string {
  switch (stage) {
    case 'published': return t('mekaReviewSubmit.stagePublished', '已发布');
    case 'submitted':
    case 'collecting': return t('mekaReviewSubmit.stageQueued', '正在收集改动');
    case 'organizing_cl': return t('mekaReviewSubmit.stagePreparing', '准备变更清单');
    case 'pending_local_check': return t('mekaReviewSubmit.stageLocalChecking', '本地初检') + ' · ' + t('cindyMakeDoctor.checkStatus.pending', '待检查');
    case 'local_checking': return t('mekaReviewSubmit.stageLocalChecking', '本地初检');
    case 'local_fixing': return t('mekaReviewSubmit.stageLocalFixing', '本地修复');
    case 'local_check_failed': return t('mekaReviewSubmit.stageLocalChecking', '本地初检') + ' · ' + t('ccAgent.gitContext.pr.failed', '未通过');
    case 'local_check_passed': return t('mekaReviewSubmit.stageLocalChecking', '本地初检') + ' · ' + t('ccAgent.gitContext.pr.passed', '已通过');
    case 'waiting_related_submissions': return t('chat.ghostCall.prStatus.mergeWaiting', '等待合并');
    case 'merge_reviewing':
    case 'joint_reviewing':
    case 'remote_reviewing': return t('mekaReviewSubmit.stageRemoteReviewing', '云端评审');
    case 'merge_review_failed':
    case 'joint_review_failed': return t('mekaReviewSubmit.stageRemoteReviewing', '云端评审') + ' · ' + t('ccAgent.gitContext.pr.failed', '未通过');
    case 'merge_review_passed':
    case 'joint_review_passed': return t('mekaReviewSubmit.stageRemoteReviewing', '云端评审') + ' · ' + t('ccAgent.gitContext.pr.passed', '已通过');
    case 'gate_checking': return t('mekaReviewSubmit.stageGateChecking', '检查合入条件');
    case 'remote_fixing': return t('mekaReviewSubmit.stageRemoteFixing', '云端修复');
    case 'paused_local_limit':
    case 'paused_remote_manual':
    case 'paused_cleanup_blocked': return t('mekaReviewSubmit.stagePaused', '已暂停');
    case 'program_intervention':
    case 'waiting_human_approval': return t('mekaReviewSubmit.stageWaitingApproval', '待程序终审');
    case 'auto_submitting': return t('mekaReviewSubmit.stageSubmitting', '正在入库');
    case 'merge_failed': return t('ccAgent.gitContext.pr.merge', '合并') + ' · ' + t('ccAgent.gitContext.pr.failed', '失败');
    case 'failed': return t('ccAgent.gitContext.pr.failed', '未通过');
    case 'outcome_unknown': return t('mekaReviewSubmit.stageOutcomeUnknown', '入库结果待核实');
    case 'local_cleaning': return t('mekaReviewSubmit.stageCleaning', '正在清理');
    case 'completed': return t('mekaReviewSubmit.stageCompleted', '已完成');
    case 'cancelled': return t('mekaReviewSubmit.stageCancelled', '已取消');
    default: return t('mekaReviewSubmit.stagePending', '等待状态更新');
  }
}

function localRevertLabel(t: TFunction, result: MekaReviewLocalRevertReceipt): string {
  switch (result.status) {
    case 'reverted': return t('mekaReviewSubmit.p4RevertDone', '已还原本地文件（仅保留搁置文件）');
    case 'partial': return t('mekaReviewSubmit.p4RevertPartial', '已还原 {{reverted}} 个文件，跳过 {{skipped}} 个', {
      reverted: result.revertedCount, skipped: result.skippedFiles?.length ?? 0,
    });
    case 'failed': return t('mekaReviewSubmit.p4RevertFailed', '还原失败，剩余本地文件已保留');
    case 'skipped': return t('mekaReviewSubmit.p4RevertSkipped', '未还原本地文件');
  }
}

function LocalRevert({ result }: { result: MekaReviewLocalRevertReceipt }) {
  const { t } = useTranslation();
  const reason = formatMekaReviewDetail(result.error ?? '');
  const detail = formatStructuredSubmitError(result.errorDetails);
  const tone = result.status === 'failed' ? ERROR_DETAIL : 'text-12 text-[var(--warning-fg)]';
  if (result.status === 'reverted') return <p className="text-12 text-[var(--text-secondary)]">{localRevertLabel(t, result)}</p>;
  return <div className="space-y-1">
    <p className={tone}>{localRevertLabel(t, result)}</p>
    {reason && <p className={tone}>{humanSubmitSummary(t, result.errorDetails, reason)}</p>}
    {!!result.skippedFiles?.length && <ul className="space-y-0.5 break-all font-mono text-12 text-[var(--text-secondary)]">
      {result.skippedFiles.map(file => <li key={file}>{file}</li>)}
    </ul>}
    <ReviewTechnicalDetails text={[detail, reason && !detail.includes(reason) && detail ? reason : ''].filter(Boolean).join('\n')} />
  </div>;
}

function RunReceipt({ run, fallback, batchTitle, batchPsbFailed, batchErrorDetail }: {
  run: MekaReviewSubmitBatchRunReceipt;
  fallback?: ReceiptRepoFallback;
  batchTitle: string;
  batchPsbFailed: boolean;
  batchErrorDetail: string;
}) {
  const { t } = useTranslation();
  const targetType = run.targetType ?? fallback?.targetType;
  const isP4 = targetType ? targetType === 'local_p4' : (run.repoKind ?? fallback?.repoKind) === 'p4';
  const fileCount = run.fileCount ?? fallback?.fileCount;
  const repoName = run.displayName || fallback?.displayName || run.repoKey;
  const repoAddress = run.remoteRepoAddress || run.repoKey;
  const title = run.submitTitle;
  const summary = run.submitSummary ?? fallback?.submitSummary;
  const branches = [run.branch, run.targetBranch].filter(Boolean).join(' → ');
  const publishFailed = run.publishStatus === 'failed';
  const psbFailed = run.psbStatus === 'failed' || (batchPsbFailed && !publishFailed);
  const runError = publishFailed ? run.publishError : psbFailed ? run.psbError : undefined;
  const structuredError = publishFailed ? run.publishErrorDetails : run.psbErrorDetails;
  const errorDetail = formatStructuredSubmitError(structuredError) || formatMekaReviewDetail(runError ?? '');
  const runUrl = publishFailed || psbFailed ? null : safeExternalHttpUrl(run.psbRunUrl) ?? safeExternalHttpUrl(run.trackingUrl);
  const reviewUrl = safeExternalHttpUrl(isP4 ? run.reviewUrl : run.mergeRequestUrl);
  const preparingP4 = ['submitted', 'collecting', 'organizing_cl'].includes(run.pipelineStage);
  const p4Hint = isP4 && !publishFailed && !psbFailed && !run.changelistId && !run.reviewId
    ? run.attached
      ? t('mekaReviewSubmit.receiptP4Attached', '已关联到已有提审单，可在 PSB 或 Meka 工作区看板查看 CL 与评审进度。')
      : preparingP4 && t('mekaReviewSubmit.receiptP4Queued', '正在准备 Swarm 评审。可在工作区看板查看进度。')
    : undefined;

  return <li className={CARD}>
    <div className="flex flex-wrap items-center gap-2">
      <Badge>{isP4 ? 'P4' : 'Git'}</Badge>
      <h4 className="min-w-0 break-words text-13 font-medium text-[var(--text-primary)]">{repoName}</h4>
      {fileCount !== undefined && <span className="text-12 tabular-nums text-[var(--text-secondary)]">
        {t('mekaReviewSubmit.receiptFileCount', '{{count}} 个文件', { count: fileCount })}
      </span>}
      {publishFailed ? (
        <Badge tone="outline" className="text-[var(--text-danger)]">{t('mekaReviewSubmit.receiptPublishFailed', '发布失败')}</Badge>
      ) : psbFailed ? (
        <Badge tone="outline" className="text-[var(--warning-fg)]">{t('mekaReviewSubmit.receiptPsbRunFailed', 'PSB 同步未确认')}</Badge>
      ) : !run.updated && <Badge tone="outline">{stageLabel(t, run.pipelineStage)}</Badge>}
      {run.updated && <Badge tone="outline" className="ml-auto">{t('mekaReviewSubmit.receiptUpdated', '已更新评审')}</Badge>}
      {run.attached && !run.updated && <Badge tone="plan">{t('mekaReviewSubmit.receiptAttached', '已关联原单')}</Badge>}
    </div>
    {errorDetail && (publishFailed || errorDetail !== batchErrorDetail) && <>
      <p className={ERROR_DETAIL}>{humanSubmitSummary(t, structuredError, formatMekaReviewDetail(runError ?? ''))}</p>
      {structuredError && <ReviewTechnicalDetails text={errorDetail} />}
    </>}
    {title && title !== batchTitle && <p className="break-words text-13 text-[var(--text-primary)]">{title}</p>}
    {summary && summary !== title && summary !== batchTitle && <p className="whitespace-pre-wrap break-words text-13 text-[var(--text-secondary)]">{summary}</p>}
    {repoAddress !== repoName && <p className="break-all text-12 text-[var(--text-secondary)]">{repoAddress}</p>}
    {isP4 ? <>
      {(run.changelistId || run.reviewId) && <div className={METADATA}>
        {run.changelistId && <span className="font-mono">CL #{run.changelistId}</span>}
        {run.reviewId && <span className="font-mono">Swarm #{run.reviewId}</span>}
      </div>}
      {run.localRevert ? <LocalRevert result={run.localRevert} />
        : p4Hint && <p className="text-12 text-[var(--text-secondary)]">{p4Hint}</p>}
    </> : (branches || run.mergeRequestIid || run.commitSha) && <div className={METADATA}>
      {branches && <span className="min-w-0 break-all font-mono">{branches}</span>}
      {run.mergeRequestIid && <span className="font-mono">!{run.mergeRequestIid}</span>}
      {run.commitSha && <span className="font-mono" title={run.commitSha}>{run.commitSha.slice(0, 8)}</span>}
    </div>}
    {(runUrl || reviewUrl) && <div className={LINKS}>
      <ReceiptLink url={reviewUrl} label={isP4 ? t('mekaReviewSubmit.receiptOpenSwarm', '查看 Swarm 评审')
        : t('mekaReviewSubmit.receiptOpenMr', '查看 MR')} />
      <ReceiptLink url={runUrl} label={t('mekaReviewSubmit.receiptOpenRun', '查看提审进度')} />
    </div>}
  </li>;
}

export function MekaReviewSubmitReceiptView({ receipt: { response, fallback }, onClose, onReturn }: {
  receipt: MekaReviewSubmitReceipt;
  onClose: () => void;
  onReturn?: () => void;
}) {
  const { t } = useTranslation();
  const primaryButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (document.activeElement === document.body) primaryButton.current?.focus();
  }, []);
  const jira = [response.jiraKey || fallback.jiraKey, response.jiraTitle || fallback.jiraTitle].filter(Boolean).join(' · ');
  const showJira = Boolean(jira) && normalizeTitle(jira) !== normalizeTitle(response.submitTitle);
  const reviewers = response.reviewers?.length ? response.reviewers : fallback.reviewers;
  const canMatchByOrder = response.runs.length === fallback.repos.length;
  const batchPsbFailed = response.psbStatus === 'failed';
  const failedPsbRuns = response.runs.filter((run) => run.psbStatus === 'failed');
  const psbFailed = batchPsbFailed || failedPsbRuns.length > 0;
  const psbError = response.psbError || failedPsbRuns.find((run) => run.psbError)?.psbError;
  const psbErrorDetails = response.psbErrorDetails ?? failedPsbRuns.find(run => run.psbErrorDetails)?.psbErrorDetails;
  const batchErrorDetail = psbFailed ? formatStructuredSubmitError(psbErrorDetails) || formatMekaReviewDetail(psbError ?? '') : '';
  const failedPublishes = response.runs.filter((run) => run.publishStatus === 'failed').length;
  const hasPublished = response.runs.some((run) => run.publishStatus !== 'failed' &&
    (run.publishStatus === 'created' || run.changelistId || run.reviewId || run.mergeRequestIid || run.reviewUrl || run.mergeRequestUrl));
  const hasFailure = psbFailed || failedPublishes > 0;
  const title = psbFailed
    ? hasPublished
      ? t('mekaReviewSubmit.receiptPublishedPsbFailed', '评审已发布，PSB 同步未确认')
      : t('mekaReviewSubmit.receiptPsbFailed', '无法确认 PSB 同步状态')
    : failedPublishes > 0
      ? failedPublishes === response.runs.length
        ? t('mekaReviewSubmit.receiptPublishFailed', '发布失败')
        : t('mekaReviewSubmit.receiptPartialPublish', '部分仓库发布失败')
      : t('mekaReviewSubmit.receiptTitle', '提审已提交');
  const batchUrl = batchPsbFailed ? null : safeExternalHttpUrl(response.psbBatchUrl);
  const repoCount = response.runs.length || fallback.repos.length;
  const canReturn = hasFailure && Boolean(onReturn);
  return <>
    <div className="min-h-0 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
      <section className={CARD}>
        <h3 className="flex items-center gap-2 text-14 font-medium text-[var(--text-primary)]">
          {hasFailure ? <TriangleAlert size={16} aria-hidden="true" className="shrink-0 text-[var(--warning-fg)]" />
            : <CheckCircle2 size={16} aria-hidden="true" />}
          {title}
        </h3>
        {batchErrorDetail && (psbErrorDetails ? <ReviewTechnicalDetails text={batchErrorDetail} />
          : <p className={ERROR_DETAIL + ' whitespace-pre-wrap'}>{batchErrorDetail}</p>)}
        <p className="break-words text-14 text-[var(--text-primary)]">{response.submitTitle}</p>
        {showJira && <p className="break-words text-13 text-[var(--text-secondary)]">{jira}</p>}
        {!!reviewers?.length && <dl className={METADATA}>
          <div className="flex min-w-0 flex-wrap gap-x-2">
            <dt>{t('mekaReviewSubmit.fieldReviewers', '评审人')}</dt>
            <dd className="min-w-0 break-all">{reviewers.join(', ')}</dd>
          </div>
        </dl>}
        <ReceiptLink url={batchUrl} label={t('mekaReviewSubmit.receiptOpenBatch', '查看批次进度')} />
      </section>
      {response.runs.length > 0 && <section className="space-y-2">
        <h3 className="text-13 font-medium text-[var(--text-primary)]">{t('mekaReviewSubmit.receiptRepos', '各仓库提交结果')}</h3>
        <ul className="space-y-2">
          {response.runs.map((run, index) => <RunReceipt key={run.runId || JSON.stringify([run.repoKey, run.targetKey])}
            run={run} batchTitle={response.submitTitle} batchPsbFailed={batchPsbFailed} batchErrorDetail={batchErrorDetail}
            fallback={fallback.repos.find((repo) => repo.targetKey === run.targetKey)
              ?? fallback.repos.find((repo) => repo.repoKey === run.repoKey)
              ?? (canMatchByOrder ? fallback.repos[index] : undefined)} />)}
        </ul>
      </section>}
    </div>
    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] px-4 py-3 sm:px-5">
      <p role="status" className="text-12 tabular-nums text-[var(--text-secondary)]">
        {hasFailure ? t('mekaReviewSubmit.receiptResultCount', '提交结果 · {{count}} 个仓库', { count: repoCount })
          : t('mekaReviewSubmit.receiptRepoCount', '已提交 {{count}} 个仓库', { count: repoCount })}
      </p>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button ref={canReturn ? undefined : primaryButton} variant={canReturn ? 'secondary' : 'cta'} compact onClick={onClose}>
          {t('mekaReviewSubmit.receiptClose', '关闭')}
        </Button>
        {canReturn && <Button ref={primaryButton} variant="cta" compact onClick={onReturn}>
          {t('mekaReviewSubmit.receiptReturnToEdit', '返回修改')}
        </Button>}
      </div>
    </footer>
  </>;
}
