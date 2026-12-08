import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import { resolveBotGroupMentions } from '@cindy/maker-shared/botGroupMentions';
import { useTranslation } from 'react-i18next';
import { ComposerCard, COMPOSER_CONTENT_CLASS } from '@/components/new-chat/ComposerCard';
import { SendButton } from '@/components/new-chat/SendButton';
import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration, type DataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { STANDARD_CHAT_MESSAGE_WIDTH, useProportionalWidth } from '@/hooks/useProportionalWidth';
import type { ChatMessage } from '@/lib/makerChatStore';
import { DISCUSSION_EXECUTOR_ROLE_NAME, type CollabAccessMode, type SessionDiscussionMode, type SessionDiscussionPost, type SessionDiscussionPostResult } from '../../../shared/sessionDiscussionMode';
import { SessionHumanChatRow } from './HumanChatBubble';
import type { useSessionCollabAccess } from './SessionCollabHostProvider';

export function useSessionCollabViewAccess(
  { sessionId, owner }: { sessionId?: string; owner: DataOwnerGeneration },
  collabAccess: Pick<ReturnType<typeof useSessionCollabAccess>, 'accessMode' | 'available' | 'isOwner' | 'sessionOwnerId' | 'refresh'>,
  discussion: { mode: SessionDiscussionMode | 'legacy'; accessMode?: CollabAccessMode } | undefined,
  sharedTaskGuest: boolean,
) {
  // A missing PSB summary row defaults to off. A shared-task mirror can lack a local PSB binding.
  const psbAccessAvailable = collabAccess.available &&
    !(sharedTaskGuest && collabAccess.accessMode === 'off' && collabAccess.sessionOwnerId === undefined);
  const accessMode = psbAccessAvailable ? collabAccess.accessMode : discussion?.accessMode;
  const ownershipPending = psbAccessAvailable && accessMode === 'exclusive' && collabAccess.sessionOwnerId === undefined;
  const refresh = collabAccess.refresh;
  const refreshedScope = useRef<{ sessionId: string; owner: DataOwnerGeneration } | undefined>(undefined);
  useEffect(() => {
    if (!sessionId || !ownershipPending) {
      refreshedScope.current = undefined;
      return;
    }
    if (!isDataOwnerGenerationCurrent(owner) ||
        (refreshedScope.current?.sessionId === sessionId && refreshedScope.current.owner === owner)) return;
    refreshedScope.current = { sessionId, owner };
    refresh();
  }, [sessionId, owner, ownershipPending, refresh]);

  const aiCollabReadOnly = accessMode === 'exclusive' &&
    (sharedTaskGuest || (psbAccessAvailable && !ownershipPending && !collabAccess.isOwner));
  const groupChannel = accessMode === 'free' || accessMode === 'exclusive';
  // Pre-V2 hosts expose a discussion mode but lack the independent group channel.
  const legacyDiscussion = accessMode === undefined && (discussion?.mode === 'group' || discussion?.mode === 'agent');
  return { groupChannel, hasDiscussion: groupChannel || legacyDiscussion, aiCollabReadOnly };
}

export function mentionsTeamExecutor(text: string, name: string): boolean {
  return resolveBotGroupMentions(text, { members: [{ botId: name, name }], allLabels: [] }).botIds.includes(name);
}

interface TeamChatProps {
  sessionId: string;
  messages: readonly ChatMessage[];
  executorRoleName?: string;
  canTriggerAI: boolean;
  readOnly?: boolean;
  visible?: boolean;
  post?(payload: SessionDiscussionPost): Promise<SessionDiscussionPostResult>;
  onForwardToAI?(messageId: string): Promise<void>;
}

const groupDraftChanges = new EventTarget();
const TeamPaneInTabs = createContext(false);

function readGroupDrafts(key: string): Record<string, string> {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  } catch { return {}; }
}

function readGroupDraft(key: string, ownerId: string | null): string {
  const draft = readGroupDrafts(key)[ownerId ?? ''];
  return typeof draft === 'string' ? draft : '';
}

function writeGroupDraft(key: string, ownerId: string | null, text: string) {
  const drafts = { ...readGroupDrafts(key), [ownerId ?? '']: text };
  if (!text) delete drafts[ownerId ?? ''];
  try {
    if (Object.keys(drafts).length) localStorage.setItem(key, JSON.stringify(drafts));
    else localStorage.removeItem(key);
    groupDraftChanges.dispatchEvent(new Event(key));
  } catch { /* The editor remains usable if storage is unavailable. */ }
}

export function SessionTeamChatPane(props: TeamChatProps) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  return <TeamChatContent key={JSON.stringify([owner.dataOwnerId, props.sessionId])} {...props} owner={owner} />;
}

function TeamChatContent({ sessionId, messages, executorRoleName = DISCUSSION_EXECUTOR_ROLE_NAME, canTriggerAI,
  readOnly = false, visible = true, post, onForwardToAI, owner }: TeamChatProps & { owner: DataOwnerGeneration }) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const inTabs = useContext(TeamPaneInTabs);
  const { containerRef } = useProportionalWidth(STANDARD_CHAT_MESSAGE_WIDTH);
  const key = `collab-group-draft:${sessionId}`;
  const [draft, setDraft] = useState(() => readGroupDraft(key, owner.dataOwnerId));
  const draftRef = useRef(draft);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const messagesInGroup = messages.filter(message => message.role === 'human_chat');
  const tail = messagesInGroup.at(-1)?.clientId;
  const mentionDenied = t('sessionCollab.exclusiveMention', { defaultValue: zh
    ? '当前为独占模式，仅发起人可 @AI 执行' : 'Only the session creator can mention @AI in exclusive mode.' });
  const inputLabel = t('sessionCollab.groupInput', { defaultValue: zh ? '发消息给同事' : 'Message the team' });
  const title = t('sessionCollab.group', { defaultValue: zh ? '团队群聊' : 'Team chat' });
  const statusHint = canTriggerAI ? t('sessionCollab.groupPaneHint', { role: executorRoleName, defaultValue: zh
    ? `普通消息仅同事可见 · @${executorRoleName} 通知执行`
    : `Messages are visible to teammates · Mention @${executorRoleName} to run a task` })
    : t('sessionCollab.groupPaneExclusive', { defaultValue: zh ? '仅发起人可 @AI' : 'Only the session creator can mention @AI' });
  useLayoutEffect(() => {
    if (visible && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [visible, tail, messagesInGroup.length]);
  useEffect(() => {
    mounted.current = true;
    const sync = () => {
      const next = readGroupDraft(key, owner.dataOwnerId);
      draftRef.current = next;
      setDraft(next);
    };
    const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) sync(); };
    groupDraftChanges.addEventListener(key, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      mounted.current = false;
      groupDraftChanges.removeEventListener(key, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [key, owner.dataOwnerId]);

  function changeDraft(next: string) {
    if (!isDataOwnerGenerationCurrent(owner)) return;
    draftRef.current = next;
    setDraft(next);
    writeGroupDraft(key, owner.dataOwnerId, next);
  }

  async function send() {
    const sentDraft = draftRef.current;
    const text = sentDraft.trim();
    if (!text || readOnly || busyRef.current || !isDataOwnerGenerationCurrent(owner)) return;
    if (!canTriggerAI && mentionsTeamExecutor(text, executorRoleName)) { setError(mentionDenied); return; }
    const clientId = crypto.randomUUID();
    const payload = { clientId, text, channel: 'group' } as const;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const receipt = await (post ? post(payload) : window.electronAPI.sessionDiscussion.post(sessionId, payload));
      if (!(receipt?.kind === 'human_chat' && receipt.messageId) && !(receipt?.kind === 'queued' && receipt.clientId === clientId)) {
        throw new Error('Invalid group chat receipt');
      }
      if (!isDataOwnerGenerationCurrent(owner)) return;
      if (readGroupDraft(key, owner.dataOwnerId) === sentDraft) writeGroupDraft(key, owner.dataOwnerId, '');
      if (mounted.current && draftRef.current === sentDraft) {
        draftRef.current = '';
        setDraft('');
      }
    } catch (cause) {
      if (mounted.current && isDataOwnerGenerationCurrent(owner)) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(/COLLAB_EXCLUSIVE_OWNER_ONLY/.test(message) ? mentionDenied
          : t('sessionCollab.groupSendFailed', { defaultValue: zh
            ? '发送失败，草稿已保留。' : 'Could not send. Your draft was kept.' }));
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function insertExecutor() {
    const field = input.current;
    if (!field || !canTriggerAI || readOnly) return;
    const { selectionStart: from, selectionEnd: to } = field;
    const before = draftRef.current.slice(0, from);
    const mention = `${before && !/\s$/.test(before) ? ' ' : ''}@${executorRoleName} `;
    changeDraft(before + mention + draftRef.current.slice(to));
    requestAnimationFrame(() => {
      if (input.current !== field) return;
      field.focus();
      field.setSelectionRange(from + mention.length, from + mention.length);
    });
  }

  return <section ref={containerRef} className="flex h-full min-h-0 min-w-0 flex-col" aria-label={title}>
    {!inTabs && <header className="flex h-10 shrink-0 items-center pl-4 pr-[var(--content-top-right-actions-inset,0px)]">
      <h2 className="min-w-0 truncate text-12 font-medium text-[var(--text-secondary)]">{title}</h2>
    </header>}
    <div ref={transcript} className="min-h-0 flex-1 overflow-y-auto px-4 pb-3" role="log">
      {messagesInGroup.length ? messagesInGroup.map(message => <SessionHumanChatRow key={message.clientId} message={message}
        canForwardToAI={canTriggerAI && !readOnly} onForwardToAI={onForwardToAI} />)
        : <p className="px-2 py-6 text-center text-13 text-[var(--text-secondary)]">{t('sessionCollab.groupEmpty', { defaultValue: zh
          ? '还没有群聊消息。' : 'No team messages yet.' })}</p>}
    </div>
    <form onSubmit={event => { event.preventDefault(); void send(); }} className="shrink-0 px-[var(--cindy-input-pad,10px)] pb-5">
      <div className="mx-auto w-[var(--cindy-input-width,100%)] max-w-full">
        {error && <p role="alert" className="mb-2 px-1 text-12 text-[var(--text-danger)]">{error}</p>}
        <ComposerCard className={COMPOSER_CONTENT_CLASS}>
          <textarea ref={input} rows={1} value={draft} placeholder={inputLabel} aria-label={inputLabel} readOnly={readOnly}
            className="min-h-[22px] max-h-[180px] w-full resize-none overflow-y-auto bg-transparent text-13 leading-[1.692] text-[var(--chat-input-text)] outline-none [field-sizing:content] placeholder:text-[var(--chat-input-placeholder-subtle)]"
            onChange={event => { changeDraft(event.target.value); setError(undefined); }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              void send();
            }} />
          <div className="mt-0.5 flex min-w-0 select-none items-center justify-between gap-2">
            <div className="min-w-0">
              {canTriggerAI && !readOnly && <Button type="button" variant="secondary" tone="quiet" size="xs" className="px-1.5" onClick={insertExecutor}>@{executorRoleName}</Button>}
            </div>
            <SendButton disabled={readOnly || busy || !draft.trim()} onClick={() => void send()}
              ariaLabel={t('newChat.sendButton.send', { defaultValue: zh ? '发送' : 'Send' })} />
          </div>
        </ComposerCard>
        {/* The AI composer stack leaves 10px plus the status row's 6px margin. */}
        <footer className="mt-4 flex h-6 items-center px-1 text-12 leading-none text-[var(--text-secondary)]">
          <span className="truncate" title={statusHint}>{statusHint}</span>
        </footer>
      </div>
    </form>
  </section>;
}

export function SessionCollabPanes({ enabled, sessionId, splitRatio, setSplitRatio, ai, team, aiRef }: {
  enabled: boolean;
  sessionId?: string;
  splitRatio: number;
  setSplitRatio(ratio: number): void;
  ai: ReactNode;
  team(visible: boolean): ReactNode;
  aiRef: Ref<HTMLDivElement>;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<{ sessionId?: string; pane: 'ai' | 'team' }>();
  const dragging = useRef<number | null>(null);
  const id = useId();
  const clamp = (ratio: number) => Math.max(0.3, Math.min(0.75, ratio));
  const ratio = clamp(splitRatio);
  useLayoutEffect(() => {
    const node = container.current;
    if (!enabled || !node) return;
    setWidth(node.getBoundingClientRect().width);
    const observer = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? 0));
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled]);
  const narrow = enabled && width < 720;
  const active = selected?.sessionId === sessionId ? selected?.pane ?? 'ai' : 'ai';
  const showAi = !narrow || active === 'ai';
  const showTeam = enabled && (!narrow || active === 'team');
  return <div ref={container} className="flex h-full min-h-0 min-w-0 flex-col">
    {narrow && <div role="tablist" className="flex shrink-0 gap-1 border-b px-3 py-1">
      {(['ai', 'team'] as const).map(pane => <button key={pane} id={`${id}-${pane}-tab`} type="button" role="tab"
        aria-controls={`${id}-${pane}`} aria-selected={active === pane}
        className={active === pane ? 'rounded-md bg-muted px-3 py-1 text-sm font-medium' : 'rounded-md px-3 py-1 text-sm text-muted-foreground'}
        onClick={() => setSelected({ sessionId, pane })}>
        {pane === 'ai' ? t('sessionCollab.agent', { defaultValue: zh ? 'AI 会话' : 'AI session' })
          : t('sessionCollab.group', { defaultValue: zh ? '团队群聊' : 'Team chat' })}
      </button>)}
    </div>}
    <div className="flex min-h-0 min-w-0 flex-1">
      <div ref={aiRef} id={`${id}-ai`} hidden={!showAi} role={narrow ? 'tabpanel' : undefined}
        aria-labelledby={narrow ? `${id}-ai-tab` : undefined} className="relative h-full min-w-0"
        style={enabled && !narrow ? { flexBasis: `${ratio * 100}%`, flexShrink: 0 } : { width: '100%' }}>{ai}</div>
      {enabled && !narrow && <div role="separator" tabIndex={0} aria-orientation="vertical"
        aria-label={zh ? '调整协作分栏宽度' : 'Resize collaboration panes'} aria-valuemin={30} aria-valuemax={75} aria-valuenow={Math.round(ratio * 100)}
        className="group flex w-2 shrink-0 cursor-col-resize touch-none select-none justify-center focus-visible:outline-none"
        onPointerDown={event => {
          if (event.button !== 0) return;
          dragging.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (dragging.current !== event.pointerId) return;
          const bounds = container.current?.getBoundingClientRect();
          if (bounds?.width) setSplitRatio(clamp((event.clientX - bounds.left) / bounds.width));
        }}
        onLostPointerCapture={() => { dragging.current = null; }}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setSplitRatio(clamp(ratio + (event.key === 'ArrowLeft' ? -0.02 : 0.02)));
        }}>
        <span aria-hidden className="pointer-events-none h-full w-px bg-[var(--border-default)] transition-colors group-hover:bg-[var(--text-tertiary)] group-focus-visible:bg-[var(--focus-ring)]" />
      </div>}
      {enabled && <div id={`${id}-team`} hidden={!showTeam} role={narrow ? 'tabpanel' : undefined}
        aria-labelledby={narrow ? `${id}-team-tab` : undefined} className="h-full min-w-0 flex-1">
        <TeamPaneInTabs.Provider value={narrow}>{team(showTeam)}</TeamPaneInTabs.Provider>
      </div>}
    </div>
  </div>;
}
