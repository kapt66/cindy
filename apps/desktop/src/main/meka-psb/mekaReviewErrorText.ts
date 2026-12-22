import { homedir } from 'node:os';
import type { MekaReviewErrorCode } from '../../shared/ipc-errors.js';
import { readStructuredSubmitError, readSubmitErrorBody, readSubmitErrorCause, redactSubmitErrorText, submitErrorBodyRecord,
  serializeSubmitErrorMessage, submitErrorMessage, submitErrorRecord, toStructuredSubmitError, type StructuredSubmitError } from '../../shared/meka-submit-error.js';

export const cancelledReviewMessage = '提审请求已取消。';

export const fallbackMessages: Record<MekaReviewErrorCode, string> = {
  MEKA_REVIEW_AUTH_REQUIRED: '请先登录并授权 Meka 提审。',
  MEKA_REVIEW_INVALID_INPUT: '提审请求无效，请检查输入。',
  MEKA_REVIEW_SELECTION_LIMIT: '所选文件或仓库过多，请分批提审。',
  MEKA_REVIEW_SELECTION_CHANGED: '所选仓库或文件状态已变化，请刷新后重试。',
  MEKA_REVIEW_ACTIVE_RUN_CONFLICT: '当前仓库已有冲突的提审，请刷新后重试。',
  MEKA_REVIEW_P4_CROSS_CL_CONFLICT: '所选文件属于其他变更单，请检查所选文件。',
  MEKA_REVIEW_P4_INCOMPLETE_MOVE_PAIR: '请同时选择移动前后的文件。',
  MEKA_REVIEW_P4_LOCKED_OR_CONFLICT: '所选文件存在冲突或锁定，请处理后重试。',
  MEKA_REVIEW_P4_DIAGNOSTIC: 'Perforce 操作未完成，请检查工作区连接后重试。',
  MEKA_REVIEW_P4_UNSHELVE_CONFLICT: '本地文件存在冲突，暂时无法恢复搁置改动。',
  MEKA_REVIEW_P4_SHELF_NOT_FOUND: '没有找到可恢复的搁置改动。',
  MEKA_REVIEW_P4_CL_NOT_OWNED: '当前账号或工作区无法操作该变更单。',
  MEKA_REVIEW_GIT_CONFLICT: '所选 Git 文件存在冲突，请处理后重试。',
  MEKA_REVIEW_GIT_MID_OPERATION: '当前仓库有未完成的 Git 操作，请处理后重试。',
  MEKA_REVIEW_GIT_LFS_UNSUPPORTED: '当前提审不支持所选的 Git LFS 文件。',
  MEKA_REVIEW_GIT_CONFIG_UNSUPPORTED: '当前仓库的 Git 配置不支持提审。',
  MEKA_REVIEW_GIT_SYMLINK_UNSUPPORTED: '当前提审不支持所选的符号链接。',
  MEKA_REVIEW_GIT_FILE_TOO_LARGE: '所选文件过大，请调整范围后重试。',
  MEKA_REVIEW_GIT_LOCAL_COMMITS_UNPUBLISHED: '当前仓库仍有未推送的提交，请处理后重试。',
  MEKA_REVIEW_GIT_SUBMODULE_MERGE_FIRST: '请先合并对应的子模块改动。',
  MEKA_REVIEW_GIT_AUTH_OR_PUSH_FAILED: '未能推送 Git 改动，请检查仓库授权后重试。',
  MEKA_REVIEW_PROJECT_SESSION_ACTIVE: '请先结束该远程项目中的活跃任务。',
  MEKA_REVIEW_WORKSPACE_OCCUPIED: '工作区正被占用，请稍后重试。',
  MEKA_REVIEW_NODE_OFFLINE: '远程设备离线，请连接后重试。',
  MEKA_REVIEW_STALE_SNAPSHOT: '仓库状态已变化，请刷新后重试。',
  MEKA_REVIEW_TIMEOUT: '提审请求超时，请重试。',
  MEKA_REVIEW_UNAVAILABLE: '当前无法发起提审，请稍后重试。',
  MEKA_REVIEW_INTERNAL: '提审请求未完成，请稍后重试。',
};

export const safeReviewText = redactSubmitErrorText;

export const safePsbCode = (value: unknown) => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/u.test(value) ? value : undefined;

export function readPsbReviewFailure(error: Record<string, unknown>, stage: StructuredSubmitError['stage'] = 'register_psb', status?: number) {
  const details = submitErrorRecord(error.details);
  const failure = submitErrorRecord(error.failure);
  const psbCode = safePsbCode(error.code ?? failure?.code);
  const detailsCode = safePsbCode(error.detailsCode ?? details?.code);
  const lockedFiles = Array.isArray(details?.lockedFiles)
    ? details.lockedFiles.map(entry => submitErrorRecord(entry)).filter((entry): entry is Record<string, unknown> => Boolean(entry))
    : [];
  const lockedPaths = lockedFiles.map(entry => safeReviewText(entry.path)).filter(Boolean);
  const firstLock = lockedFiles[0];
  const firstLockHolder = firstLock
    ? [safeReviewText(firstLock.lockOwner), safeReviewText(firstLock.lockClient)].filter(Boolean).join('@') || undefined
    : undefined;
  const message = [details?.userSummary, details?.message, details?.messageZh, error.message, failure?.message]
    .map(text => safeReviewText(text)).find(Boolean);
  const parsedCause = readSubmitErrorCause(details);
  const structuredError = readStructuredSubmitError(error) ?? toStructuredSubmitError(undefined, {
    code: detailsCode ?? psbCode ?? (status === undefined ? 'PSB_REQUEST_FAILED' : 'PSB_HTTP_' + status),
    layer: 'psb', stage, summary: message || (status === undefined ? 'PSB returned an error without a message' : 'PSB returned HTTP ' + status),
    cause: {
      ...parsedCause,
      ...(lockedPaths.length && !parsedCause?.conflictingPaths?.length ? { conflictingPaths: lockedPaths } : {}),
      ...(firstLockHolder && !parsedCause?.lockedBy ? { lockedBy: firstLockHolder } : {}),
      httpStatus: status, upstreamCode: safePsbCode(details?.upstreamCode) ?? psbCode,
    },
    recoveryStrategy: stage === 'register_psb' && (status === undefined || status >= 500) ? 'readonly_reconcile' : 'user_action',
  });
  return { psbCode, detailsCode, message: structuredError.summary, structuredError };
}

export async function readPsbReviewError(response: Response, stage?: StructuredSubmitError['stage']) {
  const text = await readSubmitErrorBody(response).catch(submitErrorMessage);
  return readPsbReviewFailure(submitErrorBodyRecord(text) ?? { message: text }, stage, response.status);
}

export function redactSharedSubmitText(text: string, home = homedir()): string {
  const protectedText = redactSubmitErrorText(text).replace(
    /(?:(?<![A-Za-z0-9_.:/-])[A-Z]:(?!\/{2})[\\/]|\\{2}|(?<![\w.:/])\/(?![/*]))(?:(?![ \t]+\[redacted\b)[^\r\n"'<>|,;，。}\])])+/giu, '<local path>');
  const user = home.replace(/[\\/]+$/u, '').split(/[\\/]/u).at(-1);
  return user && user.length >= 3
    ? protectedText.replace(new RegExp('(?<![\\p{L}\\p{N}-])' + RegExp.escape(user) + '(?![\\p{L}\\p{N}-])', 'giu'), '[redacted user]')
    : protectedText;
}

export function sharedSubmitError(details: StructuredSubmitError | undefined): StructuredSubmitError | undefined {
  if (!details) return;
  const protect = (text: string) => redactSharedSubmitText(text);
  const cause = details.cause && Object.fromEntries(Object.entries(details.cause).map(([key, value]) =>
    [key, typeof value === 'string' ? protect(value) : Array.isArray(value) ? value.map(protect) : value]));
  return { ...details, summary: protect(details.summary), cause, suggestedActions: details.suggestedActions.map(protect) };
}

export function sharedReviewErrorMessage(error: unknown, code: MekaReviewErrorCode, message: unknown): string {
  const existing = readStructuredSubmitError(error);
  const details = sharedSubmitError(existing ?? toStructuredSubmitError(message, {
    code, layer: 'host_ipc', stage: 'prepare', summary: fallbackMessages[code],
  }))!;
  return existing ? serializeSubmitErrorMessage(details.summary, details) : details.summary;
}
