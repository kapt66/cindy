import type { TFunction } from 'i18next';

export function mekaReviewStageLabel(t: TFunction, stage: string | undefined, existing = false): string {
  switch (stage) {
    case 'published': return t('mekaReviewSubmit.stagePublished', '已发布');
    case 'submitted':
    case 'collecting': return t('mekaReviewSubmit.stageQueued', '正在收集改动');
    case 'organizing_cl': return t('mekaReviewSubmit.stagePreparing', '准备变更清单');
    case 'pending_local_check': return t('mekaReviewSubmit.stageLocalChecking', 'AI 自动审查') + ' · ' + t('cindyMakeDoctor.checkStatus.pending', '待检查');
    case 'local_checking': return t('mekaReviewSubmit.stageLocalChecking', 'AI 自动审查');
    case 'local_fixing': return t('mekaReviewSubmit.stageLocalFixing', 'AI 自动修改');
    case 'local_check_failed': return t('mekaReviewSubmit.stageLocalChecking', 'AI 自动审查') + ' · ' + t('ccAgent.gitContext.pr.failed', '未通过');
    case 'local_check_passed': return t('mekaReviewSubmit.stageLocalChecking', 'AI 自动审查') + ' · ' + t('ccAgent.gitContext.pr.passed', '已通过');
    case 'waiting_related_submissions': return t('chat.ghostCall.prStatus.mergeWaiting', '等待合并');
    case 'merge_reviewing':
    case 'joint_reviewing':
    case 'remote_reviewing': return t('mekaReviewSubmit.stageRemoteReviewing', '合并审查');
    case 'merge_review_failed':
    case 'joint_review_failed': return t('mekaReviewSubmit.stageRemoteReviewing', '合并审查') + ' · ' + t('ccAgent.gitContext.pr.failed', '未通过');
    case 'merge_review_passed':
    case 'joint_review_passed': return t('mekaReviewSubmit.stageRemoteReviewing', '合并审查') + ' · ' + t('ccAgent.gitContext.pr.passed', '已通过');
    case 'gate_checking': return t('mekaReviewSubmit.stageGateChecking', '检查合入条件');
    case 'remote_fixing': return t('mekaReviewSubmit.stageRemoteFixing', 'AI 自动修改');
    case 'paused_local_limit':
    case 'paused_remote_manual':
    case 'paused_cleanup_blocked': return t('mekaReviewSubmit.stagePaused', '已暂停');
    case 'program_intervention':
    case 'waiting_human_approval': return t('mekaReviewSubmit.stageWaitingApproval', '待人工介入');
    case 'auto_submitting': return t('mekaReviewSubmit.stageSubmitting', '正在入库');
    case 'merge_failed': return t('ccAgent.gitContext.pr.merge', '合并') + ' · ' + t('ccAgent.gitContext.pr.failed', '失败');
    case 'failed':
      if (!existing) return t('ccAgent.gitContext.pr.failed', '未通过');
      return t('mekaSubmitCard.existing');
    case 'outcome_unknown': return t('mekaReviewSubmit.stageOutcomeUnknown', '入库结果待核实');
    case 'local_cleaning': return t('mekaReviewSubmit.stageCleaning', '正在清理');
    case 'completed': return t('mekaReviewSubmit.stageCompleted', '已完成');
    case 'cancelled': return t('mekaReviewSubmit.stageCancelled', '已取消');
    default: return existing ? t('mekaSubmitCard.existing') : t('mekaReviewSubmit.stagePending', '等待状态更新');
  }
}
