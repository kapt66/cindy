import type { MekaReviewErrorCode } from '../../shared/ipc-errors.js';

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

export function safeReviewText(message: unknown) {
  const text = typeof message === 'string' ? message.trim() : '';
  return text.length <= 512 &&
    !/[\p{Cc}\p{Cf}\\/<>{}=@]|\b(?:Bearer|Basic|Cookie|P4PASSWD|P4TICKETS|leaseToken)\b|\b(?:token|password|secret|api[-_ ]?key)\b\s*[:：]|\beyJ[A-Za-z0-9_-]+|\b[A-Za-z0-9_-]{32,}\b/iu.test(text)
    ? text.replaceAll('工单', 'Jira Issue').replaceAll('会话', '任务') : '';
}
