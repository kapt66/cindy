import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { SettingsDrawerScope, SettingsRow } from '@/components/ui/settings-rows';
import type {
  MekaHostSubmitDrilldown, MekaHostSubmitRunView, MekaHostSubmitTarget,
} from '../../../shared/mekaHostSubmit';

const mekaHostSubmitCopy = {
  card: ['mekaSubmitFlow.cardLabel', 'Submission flow', '提交流程'],
  body: ['mekaSubmitFlow.bodyLabel', 'Flow content', '流程正文'],
  receipt: ['mekaSubmitFlow.receiptTitle', 'Submission receipt', '提交回执'],
  collecting: ['mekaSubmitFlow.loading', 'Loading…', '正在读取…'],
  needs_input: ['mekaSubmitFlow.waiting', 'Waiting for your input', '等待你选择'],
  dispatching: ['mekaSubmitFlow.dispatching', 'Sending…', '正在发送…'],
  actionFailed: ['mekaSubmitFlow.failed', 'Could not apply the action. Try again.', '操作未成功，请重试。'],
  suggested: ['mekaSubmitScope.suggested', 'Suggested', '建议'],
  count: ['mekaSubmitScope.count', '{{selected}} of {{total}} selected', '已选 {{selected}} / {{total}}'],
  title: ['mekaHostSubmit.title', 'Submit changes', '提交改动'],
  ready: ['mekaHostSubmit.ready', 'Ready to submit', '已准备好'],
  agent_assist: ['mekaHostSubmit.agentAssist', 'Agent is helping with this submission', 'Agent 正在协助提交'],
  executing: ['mekaHostSubmit.executing', 'Submitting…', '正在提交…'],
  failed_recoverable: ['mekaHostSubmit.recoverable', 'Submission needs attention', '提交需要处理'],
  outcome_unknown: ['mekaHostSubmit.outcomeUnknown', 'Write outcome unknown', '写入结果未知'],
  unknownWarning: ['mekaHostSubmit.unknownWarning', 'Write outcome unknown. Automatic retry is disabled. Check the remote state first.', '写入结果未知，禁止自动重试。请先核实远端状态。'],
  waiting_dependency: ['mekaHostSubmit.waitingDependency', 'Waiting for dependency', '正在等待依赖'],
  completed: ['mekaHostSubmit.completed', 'Completed', '已完成'],
  cancelled: ['mekaHostSubmit.cancelled', 'Cancelled', '已取消'],
  pending: ['mekaHostSubmit.pending', 'Pending', '待处理'],
  skipped: ['mekaHostSubmit.skipped', 'Skipped', '已跳过'],
  waiting: ['mekaHostSubmit.waiting', 'Waiting', '等待中'],
  failed: ['mekaHostSubmit.failed', 'Failed', '失败'],
  unknown: ['mekaHostSubmit.unknown', 'Unknown', '未知'],
  partial: ['mekaHostSubmit.partial', 'Partially completed', '部分完成'],
  registered: ['mekaHostSubmit.registered', 'Registered', '已登记'],
  unregistered: ['mekaHostSubmit.unregistered', 'Not registered', '未登记'],
  ticket: ['mekaHostSubmit.ticket', 'Jira ticket', 'Jira 工单'],
  scope: ['mekaHostSubmit.scope', 'Files to submit', '提交范围'],
  review: ['mekaHostSubmit.review', 'Review method', '评审方式'],
  reviewers: ['mekaHostSubmit.reviewers', 'Reviewers', '评审人'],
  git_type: ['mekaHostSubmit.gitType', 'Git branch type', 'Git 分支类型'],
  summary: ['mekaHostSubmit.summary', 'Summary', '提交摘要'],
  brief: ['mekaHostSubmit.brief', 'Brief', '简述'],
  analysis: ['mekaHostSubmit.analysis', 'Agent analysis', 'Agent 解读'],
  missing: ['mekaHostSubmit.missing', 'Select a value', '待选择'],
  missingRequired: ['mekaHostSubmit.missingRequired', 'Complete the required fields to submit.', '补齐必填项后可确认提交。'],
  edit: ['mekaHostSubmit.edit', 'Edit', '修改'],
  editField: ['mekaHostSubmit.editField', 'Edit {{field}}', '修改{{field}}'],
  create: ['mekaHostSubmit.create', 'Create a review', '新建评审'],
  append: ['mekaHostSubmit.append', 'Append to an existing review', '追加已有评审'],
  reviewNumber: ['mekaHostSubmit.reviewNumber', 'Review #{{id}}', '评审 #{{id}}'],
  changelist: ['mekaHostSubmit.changelist', 'Changelist {{id}}', 'Changelist {{id}}'],
  cancel: ['mekaHostSubmit.cancel', 'Cancel submission', '暂不提交'],
  assist: ['mekaHostSubmit.assist', 'Ask Agent for help', '请 Agent 协助'],
  back: ['mekaHostSubmit.back', 'Back', '上一步'],
  confirm: ['mekaHostSubmit.confirm', 'Confirm and submit', '确认并提交'],
  done: ['mekaHostSubmit.done', 'Confirm', '确定'],
  target: ['mekaHostSubmit.target', 'Submission target', '提交目标'],
  skip: ['mekaHostSubmit.skip', 'Skip this target', '跳过此目标'],
  unskip: ['mekaHostSubmit.unskip', 'Include this target', '恢复此目标'],
  refresh: ['mekaHostSubmit.refresh', 'Refresh changes', '刷新改动'],
  manualTicket: ['mekaHostSubmit.manualTicket', 'Enter a ticket key', '手输单号'],
  invalidTicket: ['mekaHostSubmit.invalidTicket', 'Enter a Jira key such as SAGA-123.', '请输入 Jira 单号，例如 SAGA-123。'],
  closeInput: ['mekaHostSubmit.closeInput', 'Close input', '关闭输入'],
  reviewerLimit: ['mekaHostSubmit.reviewerLimit', 'Choose 1–3 reviewers.', '请选择 1–3 名评审人。'],
  excluded: ['mekaHostSubmit.excluded', '{{count}} unrelated files excluded', '已排除 {{count}} 个无关文件'],
  touched: ['mekaHostSubmit.touched', 'Changed in this task', '本任务改动'],
  dependency: ['mekaHostSubmit.dependency', 'Waiting on {{path}}', '等待子仓 {{path}}'],
  retry: ['mekaHostSubmit.retry', 'Retry failed targets', '重试失败项'],
  verify: ['mekaHostSubmit.verify', 'Verify remote state', '核实远端状态'],
  recheck: ['mekaHostSubmit.recheck', 'Check again', '重新检查'],
  logs: ['mekaHostSubmit.logs', 'Execution log', '执行日志'],
  errorCode: ['mekaHostSubmit.errorCode', 'Error code', '错误码'],
  reason: ['mekaHostSubmit.reason', 'Reason', '原因'],
  detail: ['mekaHostSubmit.detail', 'Details', '详情'],
  mergeRequest: ['mekaHostSubmit.mergeRequest', 'Merge request', '合并请求'],
  artifact: ['mekaHostSubmit.artifact', 'Submission result', '提交结果'],
  tracking: ['mekaHostSubmit.tracking', 'Track in PSB', '台账追踪'],
  registration: ['mekaHostSubmit.registration', 'Registration: {{status}}', '登记状态：{{status}}'],
  readOnlyNotice: ['mekaHostSubmit.readOnlyNotice', 'Read-only view. Only the task host can edit or confirm submission.', '只读视图：仅任务所属电脑可编辑或确认提交。'],
} as const;

export function useMekaHostSubmitText() {
  const { t, i18n } = useTranslation();
  return (name: keyof typeof mekaHostSubmitCopy, values?: Record<string, string | number>) => {
    const [key, en, zh] = mekaHostSubmitCopy[name];
    return t(key, { defaultValue: i18n?.language?.startsWith('zh') ? zh : en, ...values });
  };
}

export type MekaHostSubmitEdit = Exclude<MekaHostSubmitDrilldown, 'none'> | 'git_type';

export function MekaHostSubmitExcludedFiles({ target, compact = false }: { target: MekaHostSubmitTarget; compact?: boolean }) {
  const text = useMekaHostSubmitText();
  const excluded = target.files.flatMap(file => file.excludedNoiseReason ? [file.excludedNoiseReason] : []);
  if (!excluded.length) return null;
  const reasons = [...new Set(excluded)].join(' · ');
  return <span className={compact ? 'block truncate text-12 text-[var(--text-secondary)]' : 'block'} title={reasons}>
    {text('excluded', { count: excluded.length })} · {reasons}
  </span>;
}

export function MekaHostSubmitDependency({ target }: { target: MekaHostSubmitTarget }) {
  const text = useMekaHostSubmitText();
  const dependency = target.waitingDependency;
  if (!dependency && !target.waitingReason) return null;
  return <span className="block [overflow-wrap:anywhere] text-[var(--warning-fg)]">
    {dependency ? <>{text('dependency', { path: dependency.submodulePath })}<br />{dependency.reason}</> : target.waitingReason}
  </span>;
}

export function MekaHostSubmitOverviewBody({ view, onEdit, disabled, readOnly = false }: {
  view: MekaHostSubmitRunView;
  onEdit: (field: MekaHostSubmitEdit) => void;
  disabled: boolean;
  readOnly?: boolean;
}) {
  const text = useMekaHostSubmitText();
  const row = (field: MekaHostSubmitEdit, value: ReactNode) => {
    const reasons = view.missingItems.filter(item => item.field === field);
    return <SettingsRow
      flush
      title={text(field)}
      danger={reasons.some(item => item.blocking)}
      hint={<>
        <span className="block whitespace-pre-wrap [overflow-wrap:anywhere]">{value || text('missing')}</span>
        {reasons.map((item, index) => <span key={index} className="block [overflow-wrap:anywhere] text-[var(--warning-fg)]">
          {item.reason}
        </span>)}
      </>}
      trailing={readOnly ? undefined : <Button size="sm" compact variant="secondary" tone="quiet" disabled={disabled}
        aria-label={text('editField', { field: text(field) })} onClick={() => onEdit(field)}>{text('edit')}</Button>}
    />;
  };
  const showGitType = view.targets.some(target => target.kind !== 'p4') || view.missingItems.some(item => item.field === 'git_type');
  const scope = view.targets.length > 0 && view.targets.map(target => {
      const excluded = target.files.filter(file => file.excludedNoiseReason);
      return <span key={target.targetKey} className="block">
        {target.label}{' · '}{target.skipped ? text('skipped') : text('count', {
          selected: target.selectedPaths.length, total: target.files.length - excluded.length,
        })}
        {target.destination && <> · {target.destination}</>}
        {target.skipReason && <span className="block">{target.skipReason}</span>}
        {!target.skipped && target.selectedPaths.length > 0 && <span className="block">{target.selectedPaths.slice(0, 2).join(', ')}</span>}
        <MekaHostSubmitExcludedFiles target={target} />
        <MekaHostSubmitDependency target={target} />
      </span>;
  });
  const reviews = view.targets.length > 0 && view.targets.map(target => {
      const review = target.review;
      return <span key={target.targetKey} className="block">
        {target.label}{' · '}{target.skipped ? text('skipped') : review?.mode ? text(review.mode) : text('missing')}
        {review?.mode === 'append' && review.reviewId ? ' · ' + text('reviewNumber', { id: review.reviewId }) : ''}
      </span>;
  });
  return <SettingsDrawerScope>
    <div className="[container-type:inline-size]">
      <div className="grid grid-cols-1 gap-x-4 [@container(min-width:500px)]:grid-cols-2">
        <div className="min-w-0">
          {row('ticket', view.ticket && [view.ticket.key, view.ticket.title].filter(Boolean).join(' · '))}
          {row('scope', scope)}
        </div>
        <div className="min-w-0">
          {row('review', reviews)}
          {row('reviewers', view.reviewers.map(reviewer => reviewer.label).join(', '))}
          {showGitType && row('git_type', view.gitType)}
          {row('summary', [view.brief, view.summary].filter(Boolean).join('\n'))}
        </div>
      </div>
    </div>
    {view.analysis && <SettingsRow flush title={text('analysis')} hint={
      <span className="block whitespace-pre-wrap [overflow-wrap:anywhere]">
        {[view.analysis.headline, view.analysis.note, ...view.analysis.hints, view.analysis.basis].filter(Boolean).join('\n')}
      </span>
    } />}
  </SettingsDrawerScope>;
}
