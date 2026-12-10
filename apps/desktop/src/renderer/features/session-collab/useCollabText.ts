import { useTranslation } from 'react-i18next';
import { extractIpcError } from '@/utils/ipcError';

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
  inviteOffline: ['当前设备未连接设备中继，暂时无法分享此本地会话。', 'This device is offline from the relay. Reconnect it to share the local session.'],
  joinOffline: ['当前无法连接共享会话的设备中继，请检查连接后重试。', 'The device relay for this session is offline. Check the connection and try again.'],
  guestLimit: ['此会话的共享人数已达上限。', 'This session has reached its collaborator limit.'],
  hostLimit: ['你分享的会话数量已达上限。关闭一个已分享的会话后再试。', 'You’ve reached the limit for sessions you can share. Stop sharing a session and try again.'],
  joinLimit: ['你加入的共享会话数量已达上限。退出一个共享会话后再试。', 'You’ve reached the limit for sessions you can join. Leave a shared session and try again.'],
  upgradeClient: ['当前客户端版本不支持此协作操作，请升级客户端。', 'Update Cindy to use this collaboration action.'],
  joinExpired: ['加入凭证已过期，请发起人发送新邀请。', 'The join ticket expired. Ask the session creator for a new invitation.'],
  joinFailed: ['已加入协作名单，但未能建立设备连接。', 'You’re on the collaborator list, but the device connection could not be established.'],
  retryJoin: ['重试加入', 'Retry joining'],
  joinedOpenLater: ['已加入协作。连接恢复后，可从侧栏打开该会话。', 'You joined the shared session. Open it from the sidebar once the connection is restored.'],
  needsDirectInvite: ['已加入协作名单。此本地会话需要发起人在线，通过「邀请用户」或分享码建立直连。', 'You’re on the collaborator list. To connect to this local session, ask the creator to come online and use Invite people or send a share code.'],
  retry: ['重试', 'Retry'], loading: ['正在加载…', 'Loading…'],
  mode: ['会话模式', 'Session mode'], agent: ['AI 会话模式', 'AI session'], group: ['团队群聊模式', 'Team chat'],
  agentHint: ['发送消息直接由 AI 响应', 'Messages go directly to AI'],
  aiRole: ['固定 AI 执行角色', 'Assigned AI role'], groupHint: ['群聊模式下普通消息不触发 AI，输入 @AI 通知执行', 'In team chat, mention @AI to request action on a message.'],
  members: ['协作者', 'Collaborators'], noMembers: ['暂无协作者', 'No collaborators yet'],
  participants: ['参与人', 'Participants'], participantCount: ['参与人（{{count}}）', 'Participants ({{count}})'],
  sharedSession: ['多人协作会话', 'Shared session'], leave: ['退出协作', 'Leave collaboration'],
  paused: ['协作已暂停', 'Collaboration paused'], accessEnded: ['该会话的协作已关闭，会话已暂时隐藏。', 'Collaboration was turned off. This session is temporarily hidden.'],
  left: ['已退出协作', 'You left the shared session'],
  access: ['协作权限', 'Collaboration access'], off: ['关', 'Off'], exclusive: ['独占模式', 'Exclusive'], free: ['自由模式', 'Free'],
  offHint: ['暂停共享并保留成员名单。', 'Pause sharing and retain the list of members.'],
  exclusiveHint: ['仅房主可发起 AI 执行，其他参与人可查看并参与群聊。', 'Only the host can trigger AI execution; other participants can view and join team chat.'],
  freeHint: ['参与人都可以发起 AI 执行。', 'Participants can each request AI execution.'],
  exclusiveShort: ['独占', 'Exclusive'], freeShort: ['自由', 'Free'],
  enableAccess: ['开启协作模式', 'Enable collaboration'],
  closeAccessTitle: ['关闭协作？', 'Turn off collaboration?'],
  closeAccess: ['关闭协作', 'Turn off collaboration'],
  closeAccessDescription: ['会话将切回单栏 AI 会话，邀请链接将失效。被分享人的会话将暂时消失，成员名单会保留，重新开启后恢复。', 'This returns the session to a single AI pane, revokes invitation links, and temporarily hides the session from collaborators. The member list is kept and restored when collaboration is turned back on.'],
  display: ['显示方式', 'Display'], single: ['单栏', 'Single pane'], dual: ['双栏', 'Dual pane'],
  dualHint: ['左侧 AI 会话，右侧团队群聊', 'AI session on the left and team chat on the right'],
  displayOff: ['开启协作后可使用群聊与双栏视图', 'Turn on collaboration to use team chat and the dual-pane view'],
  agentShort: ['AI 会话', 'AI session'], groupShort: ['团队群聊', 'Team chat'], dualShort: ['双栏协作', 'Dual collaboration'],
  ownerTag: ['发起人', 'Owner'],
  removeMember: ['移除', 'Remove'], removeNamedMember: ['移除协作者 {{name}}', 'Remove collaborator {{name}}'],
  enabled: ['已开启', 'On'], disabled: ['已关闭', 'Off'],
  incoming: ['{{name}} 邀请你加入协作会话', '{{name}} invited you to collaborate'],
  issue: ['关联需求单', 'Related issue'], join: ['加入协作', 'Join session'], decline: ['暂不加入', 'Decline'],
  forward: ['转给 AI 执行', 'Send to AI'],
} as const;

export function collabShareErrorKey(error: unknown, context: 'invite' | 'join'): keyof typeof copy | undefined {
  const message = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  const code = extractIpcError(error)?.code;
  if (code === 'DEVICE_LINK_NOT_CONNECTED' || /\bDEVICE_LINK_NOT_CONNECTED\b/.test(message)) {
    return context === 'invite' ? 'inviteOffline' : 'joinOffline';
  }
  if (code === 'SHARED_TASK_GUEST_LIMIT' || /\bSHARED_TASK_GUEST_LIMIT\b/.test(message)) return 'guestLimit';
  if (code === 'SHARED_TASK_HOST_LIMIT' || /\bSHARED_TASK_HOST_LIMIT\b/.test(message)) return 'hostLimit';
  if (code === 'SHARED_TASK_JOIN_LIMIT' || /\bSHARED_TASK_JOIN_LIMIT\b/.test(message)) return 'joinLimit';
  if (code === 'UNSUPPORTED_CAPABILITY' || /\bUNSUPPORTED_CAPABILITY\b/.test(message)) return 'upgradeClient';
  if (context === 'join' && /\b(?:[A-Z0-9_]+_)?(?:TICKET|INVITATION)_EXPIRED\b/.test(message)) return 'joinExpired';
  return undefined;
}

export function useCollabText() {
  const { t, i18n } = useTranslation();
  return (key: keyof typeof copy, values?: Record<string, string>) => t(
    `sessionCollab.${key}`, { defaultValue: copy[key][i18n?.language?.startsWith('zh') ? 0 : 1], ...values },
  );
}
