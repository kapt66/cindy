import { readStructuredSubmitError, redactSubmitErrorText, submitErrorMessage, type StructuredSubmitError } from '../../../shared/meka-submit-error';
import type { TFunction } from 'i18next';

import { extractIpcError, mapIpcErrorToI18nKey } from '@/utils/ipcError';
import { isMekaReviewOwnerApprovalErrorCode } from '../../../shared/meka-review-submit';
import type { TaskFailure, TaskSlot } from './asyncTasks';

export class MekaReviewAnalysisError extends Error {
  constructor(readonly reason: string | undefined, readonly detail: string | undefined, readonly details?: StructuredSubmitError) {
    super('Review analysis failed');
  }
}

export class MekaReviewRemoteRootMissingError extends Error {}

export function formatMekaReviewDetail(message: string, _source?: 'preflight'): string {
  return redactSubmitErrorText(message.replace(/^\[MEKA_REVIEW_[A-Z0-9_]+\]\s*/u, ''));
}

export function formatStructuredSubmitError(details: StructuredSubmitError | undefined): string {
  if (!details) return '';
  const { cause } = details;
  const output = [
    cause?.command, cause?.upstreamCode, cause?.failedStep, cause?.traceId,
    cause?.httpStatus === undefined ? undefined : 'HTTP ' + cause.httpStatus,
    cause?.exitCode === undefined ? undefined : 'exit ' + cause.exitCode, cause?.signal,
    cause?.stderrTail, cause?.stdoutTail, ...(cause?.remoteNotices ?? []), ...(cause?.conflictingPaths ?? []), cause?.lockedBy,
    ...details.suggestedActions,
  ].filter((entry): entry is string => Boolean(entry) && !details.summary.includes(entry!));
  return ['[' + details.code + '] ' + details.summary, ...new Set(output)].join('\n');
}

function formatScanStage(t: TFunction, detail: string): string | undefined {
  const stage = /^\[(collect_workspaces|p4_scan|psb_resolve|mcpr_scan)\]\s*/.exec(detail);
  if (!stage) return undefined;
  const label = stage[1] === 'collect_workspaces'
    ? t('mekaReviewSubmit.scanStageCollectWorkspaces', '收集工作区')
    : stage[1] === 'p4_scan'
      ? t('mekaReviewSubmit.scanStageP4', '扫描本地 P4')
      : stage[1] === 'mcpr_scan' ? t('mekaReviewSubmit.scanStageRemoteProject', '扫描远程项目仓库')
        : t('mekaReviewSubmit.scanStagePsb', '查询 PSB 仓库');
  const reason = formatMekaReviewDetail(detail.slice(stage[0].length));
  return reason ? label + ' · ' + reason : label;
}

export function formatMekaReviewScanDetail(t: TFunction, message: string): string {
  return formatScanStage(t, message) ?? (formatMekaReviewDetail(message) || t('mekaReviewSubmit.scanFailed', '扫描失败'));
}

function timeoutText(t: TFunction, slot: TaskSlot): string {
  switch (slot) {
    case 'reposLocal': return t('mekaReviewSubmit.p4ScanTimeout', '本地 P4 扫描超时');
    case 'reposRemote': return t('mekaReviewSubmit.remoteScanTimeout', '远程子仓同步超时');
    case 'reviewers': return t('mekaReviewSubmit.reviewersTimeout', '评审人加载超时');
    case 'jiraSearch': return t('mekaReviewSubmit.jiraTimeout', 'Jira 搜索超时');
    case 'fileDiff': return t('mekaReviewSubmit.diffTimeout', '变更读取超时');
    case 'aiAnalyze': return t('mekaReviewSubmit.aiTimeout', 'AI 分析超时，可重试或手动勾选');
    case 'approveListAddableRepos':
    case 'approveAddRepo':
    case 'approveSubmit': return t('mekaReviewSubmit.approvalTimeout', '等待房主确认超时');
    case 'unshelve':
    case 'approveUnshelve': return t('mekaReviewSubmit.unshelveTimeout', '恢复搁置改动超时，请刷新仓库确认结果。');
    case 'listAddableRepos':
    case 'addRepo': return t('mekaReviewSubmit.remoteScanTimeout', '远程子仓同步超时');
    case 'submit': return t('mekaReviewSubmit.submitTimeout', '提审请求超时，请确认看板状态后重试');
    default: return t('mekaReviewSubmit.reposTimeout', '仓库扫描超时');
  }
}

export function reviewApprovalErrorCode(error: unknown): string | undefined {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (typeof code === 'string' && (isMekaReviewOwnerApprovalErrorCode(code) || code.startsWith('MEKA_REVIEW_OWNER_'))) return code;
  const ipc = extractIpcError(error);
  const message = ipc?.message.replace(/^\[PRECONDITION_FAILED\]\s*/, '').trim() ??
    (typeof error === 'string' ? error.trim() : error instanceof Error ? error.message.trim() : '');
  return /(?:^|: Error: )\[?(MEKA_REVIEW_(?:APPROVAL|OWNER)_[A-Z_]+)(?:\]|$)/.exec(message)?.[1];
}

export function formatMekaReviewApprovalFailure(t: TFunction, task: TaskSlot, failure: TaskFailure): { message: string; warning: boolean } | undefined {
  const code = failure.status === 'error' ? reviewApprovalErrorCode(failure.error) : undefined;
  if (code === 'MEKA_REVIEW_APPROVAL_CANCELLED') return undefined;
  const warning = code === 'MEKA_REVIEW_APPROVAL_DENIED' || code === 'MEKA_REVIEW_OWNER_DENIED';
  return { message: formatMekaReviewError(t, task, failure), warning };
}

export function formatMekaReviewError(t: TFunction, task: TaskSlot | 'repos', failure: TaskFailure & { phase?: 'remote_vcs_poll' }): string {
  const slot = task === 'repos' ? failure.phase === 'remote_vcs_poll' ? 'reposRemote' : 'reposLocal' : task;
  if (failure.status === 'timeout') return timeoutText(t, slot);
  const { error } = failure;
  if (error instanceof MekaReviewRemoteRootMissingError) {
    return t('mekaReviewSubmit.remoteRootMissing', '未找到远程项目的主仓库，请刷新后重试');
  }
  switch (reviewApprovalErrorCode(error)) {
    case 'MEKA_REVIEW_APPROVAL_REQUIRED': return t('mekaReviewSubmit.approvalRequired', '此操作需要房主确认，请重新发起请求');
    case 'MEKA_REVIEW_APPROVAL_DENIED':
    case 'MEKA_REVIEW_OWNER_DENIED': return t('mekaReviewSubmit.approvalDenied', '房主拒绝了请求');
    case 'MEKA_REVIEW_APPROVAL_TIMEOUT':
    case 'MEKA_REVIEW_OWNER_TIMEOUT': return t('mekaReviewSubmit.approvalTimeout', '等待房主确认超时');
    case 'MEKA_REVIEW_OWNER_UNAVAILABLE': return t('mekaReviewSubmit.approvalUnavailable', '房主当前不可用，请稍后重试');
  }
  const structured = readStructuredSubmitError(error);
  if (structured) return formatStructuredSubmitError(structured);
  if (error instanceof MekaReviewAnalysisError) {
    if (error.reason === 'TIMEOUT') return timeoutText(t, slot);
    const message = error.detail && formatMekaReviewDetail(error.detail);
    return message || t('mekaReviewSubmit.aiFallbackError', 'AI 分析未完成，请手动勾选文件');
  }
  const normalized = typeof error === 'string' ? new Error(error) : error;
  const ipcError = extractIpcError(normalized);
  if (slot.startsWith('approve') && (ipcError?.code === 'DEVICE_LINK_UNAVAILABLE' ||
      ipcError?.code === 'DEVICE_LINK_DEVICE_OFFLINE' || ipcError?.code === 'DEVICE_LINK_NOT_CONNECTED' ||
      ipcError?.code === 'DEVICE_LINK_DEVICE_UNRESPONSIVE')) {
    return t('mekaReviewSubmit.approvalUnavailable', '房主当前不可用，请稍后重试');
  }
  const message = (ipcError?.message ?? submitErrorMessage(error)).replace(/^\[(?!INTERNAL\])[A-Z_0-9]+\]\s*/, '');
  const stageDetail = message ? formatScanStage(t, message) : undefined;
  if (ipcError?.code === 'MEKA_REVIEW_TIMEOUT' && stageDetail) return stageDetail;
  if (ipcError?.code === 'DEVICE_LINK_TIMEOUT' || ipcError?.code === 'MEKA_REVIEW_TIMEOUT') {
    return timeoutText(t, slot);
  }
  if (ipcError?.code.startsWith('DEVICE_LINK_') || ipcError?.code === 'PERMISSION_DENIED') {
    const key = mapIpcErrorToI18nKey(normalized);
    return t(key, t('ipcError.INTERNAL'));
  }
  return stageDetail ?? (formatMekaReviewDetail(message) || (slot === 'unshelve' || slot === 'approveUnshelve'
    ? t('mekaReviewSubmit.unshelveFailed', '无法恢复搁置改动，请刷新仓库后重试。') : t('ipcError.INTERNAL')));
}
