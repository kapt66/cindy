import { useTranslation } from 'react-i18next';

// Feature-local fallback copy also works on hosts that have not shipped these keys yet.
const copy = {
  invite: ['邀请用户', 'Invite people'], settings: ['协作设置', 'Collaboration settings'],
  settingsDrawerTitle: ['设置', 'Settings'], close: ['关闭', 'Close'],
  search: ['搜索姓名、邮箱或职能', 'Search by name, email, or discipline'],
  noResults: ['没有匹配的成员', 'No matching people'], allowLink: ['允许链接加入', 'Allow joining by link'],
  copyLink: ['复制邀请链接', 'Copy invitation link'], copied: ['已复制', 'Copied'],
  regenerateLink: ['重新生成链接', 'Regenerate link'],
  missingLink: ['邀请链接已开启。重新生成链接将使旧链接失效。', 'Link access is on. Regenerating the link revokes the previous one.'],
  send: ['发送邀请', 'Send invitations'], cancel: ['取消', 'Cancel'],
  unavailable: ['当前无法连接 PSB 协作服务', 'PSB collaboration is unavailable'],
  forbidden: ['无权查看或管理此会话的协作信息', 'You don’t have permission to view or manage collaboration for this session'],
  unauthorized: ['身份凭证已失效，请重新登录', 'Your credentials have expired. Sign in again'],
  not_found: ['未找到该会话的协作记录', 'Collaboration details for this session were not found'],
  failed: ['操作失败，请重试', 'Could not complete the request. Try again.'],
  retry: ['重试', 'Retry'], loading: ['正在加载…', 'Loading…'],
  mode: ['会话模式', 'Session mode'], agent: ['AI 会话模式', 'AI session'], group: ['团队群聊模式', 'Team chat'],
  agentHint: ['发送消息直接由 AI 响应', 'Messages go directly to AI'],
  aiRole: ['固定 AI 执行角色', 'Assigned AI role'], groupHint: ['群聊模式下普通消息不触发 AI，输入 @AI 通知执行', 'In team chat, mention @AI to request action on a message.'],
  members: ['协作者', 'Collaborators'], noMembers: ['暂无协作者', 'No collaborators yet'],
  ownerTag: ['发起人', 'Owner'],
  removeMember: ['移除', 'Remove'], removeNamedMember: ['移除协作者 {{name}}', 'Remove collaborator {{name}}'],
  enabled: ['已开启', 'On'], disabled: ['已关闭', 'Off'],
  incoming: ['{{name}} 邀请你加入协作会话', '{{name}} invited you to collaborate'],
  issue: ['关联需求单', 'Related issue'], join: ['加入协作', 'Join session'], decline: ['暂不加入', 'Decline'],
  forward: ['转给 AI 执行', 'Send to AI'],
} as const;

export function useCollabText() {
  const { t, i18n } = useTranslation();
  return (key: keyof typeof copy, values?: Record<string, string>) => t(
    `sessionCollab.${key}`, { defaultValue: copy[key][i18n?.language?.startsWith('zh') ? 0 : 1], ...values },
  );
}
