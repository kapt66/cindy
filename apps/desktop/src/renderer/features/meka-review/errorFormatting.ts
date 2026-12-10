import type { TFunction } from 'i18next';

import { extractIpcError, mapIpcErrorToI18nKey } from '@/utils/ipcError';
import type { TaskFailure, TaskSlot } from './asyncTasks';

export class MekaReviewAnalysisError extends Error {
  constructor(readonly reason: string | undefined, readonly detail: string | undefined) {
    super('Review analysis failed');
  }
}

export function formatMekaReviewDetail(message: string): string {
  return message.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 600);
}

function formatScanStage(t: TFunction, detail: string): string | undefined {
  const stage = /^\[(collect_workspaces|p4_scan|psb_resolve)\]\s*/.exec(detail);
  if (!stage) return undefined;
  const label = stage[1] === 'collect_workspaces'
    ? t('mekaReviewSubmit.scanStageCollectWorkspaces', '收集工作区')
    : stage[1] === 'p4_scan'
      ? t('mekaReviewSubmit.scanStageP4', '扫描本地 P4')
      : t('mekaReviewSubmit.scanStagePsb', '查询 PSB 仓库');
  const reason = detail.slice(stage[0].length);
  return reason ? label + ' · ' + reason : label;
}

export function formatMekaReviewScanDetail(t: TFunction, message: string): string {
  const detail = formatMekaReviewDetail(message);
  return formatScanStage(t, detail) ?? detail;
}

function timeoutText(t: TFunction, slot: TaskSlot): string {
  switch (slot) {
    case 'reposLocal': return t('mekaReviewSubmit.p4ScanTimeout', '本地 P4 扫描超时');
    case 'reposRemote': return t('mekaReviewSubmit.remoteScanTimeout', '远程子仓同步超时');
    case 'reviewers': return t('mekaReviewSubmit.reviewersTimeout', '评审人加载超时');
    case 'jiraSearch': return t('mekaReviewSubmit.jiraTimeout', 'Jira 搜索超时');
    case 'fileDiff': return t('mekaReviewSubmit.diffTimeout', '变更读取超时');
    case 'aiAnalyze': return t('mekaReviewSubmit.aiTimeout', 'AI 分析超时，可重试或手动勾选');
    case 'submit': return t('mekaReviewSubmit.submitTimeout', '提审请求超时，请确认看板状态后重试');
    default: return t('mekaReviewSubmit.reposTimeout', '仓库扫描超时');
  }
}

export function formatMekaReviewError(t: TFunction, task: TaskSlot | 'repos', failure: TaskFailure & { phase?: 'remote_vcs_poll' }): string {
  const slot = task === 'repos' ? failure.phase === 'remote_vcs_poll' ? 'reposRemote' : 'reposLocal' : task;
  if (failure.status === 'timeout') return timeoutText(t, slot);
  const { error } = failure;
  if (error instanceof MekaReviewAnalysisError) {
    if (error.reason === 'TIMEOUT') return timeoutText(t, slot);
    const message = error.detail && formatMekaReviewDetail(error.detail);
    return message || t('mekaReviewSubmit.aiFallbackError', 'AI 分析未完成，请手动勾选文件');
  }
  const normalized = typeof error === 'string' ? new Error(error) : error;
  const ipcError = extractIpcError(normalized);
  const message = ipcError && ipcError.code !== 'INTERNAL'
    ? formatMekaReviewDetail(ipcError.message.replace(/^\[[A-Z_0-9]+\]\s*/, '')) : '';
  const stageDetail = message ? formatScanStage(t, message) : undefined;
  if (ipcError?.code === 'MEKA_REVIEW_TIMEOUT' && stageDetail) return stageDetail;
  if (ipcError?.code === 'DEVICE_LINK_TIMEOUT' || ipcError?.code === 'MEKA_REVIEW_TIMEOUT') {
    return timeoutText(t, slot);
  }
  if (ipcError?.code.startsWith('DEVICE_LINK_') || ipcError?.code === 'PERMISSION_DENIED') {
    const key = mapIpcErrorToI18nKey(normalized);
    return t(key, t('ipcError.INTERNAL'));
  }
  return stageDetail ?? (message || t('ipcError.INTERNAL'));
}
