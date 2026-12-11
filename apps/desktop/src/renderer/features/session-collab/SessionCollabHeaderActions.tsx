import { useContext, useState, type Ref } from 'react';
import { Settings2, UserRoundPlus } from 'lucide-react';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { Tip } from '@/components/ui/tooltip';
import { SessionCollabClientContext } from './sessionCollab';
import { SessionCollabInviteModal } from './SessionCollabInviteModal';
import { SessionCollabSettingsDrawer } from './SessionCollabSettingsDrawer';
import { useSessionCollabAccess, useSessionCollabMode, useSessionCollabSharedTaskGuest } from './SessionCollabHostProvider';
import { SessionCollabParticipantsPopover } from './SessionCollabParticipantsPopover';
import { resolveCollabSingleMode, supportsLocalCollabView, useCollabViewPrefs } from './collabViewPrefs';
import { useCollabText } from './useCollabText';

export function SessionCollabHeaderActions({
  sessionId,
  readOnly = false,
  className,
  containerRef,
}: {
  sessionId: string;
  readOnly?: boolean;
  className?: string;
  containerRef?: Ref<HTMLDivElement>;
}) {
  const client = useContext(SessionCollabClientContext);
  const access = useSessionCollabAccess(sessionId);
  const hostMode = useSessionCollabMode(sessionId);
  const sharedTaskGuest = useSessionCollabSharedTaskGuest(sessionId);
  const { layout, singleMode } = useCollabViewPrefs(sessionId);
  const localView = supportsLocalCollabView(access.accessMode, access.legacyDiscussion);
  const isGuest = sharedTaskGuest || access.isOwner === false;
  const mode = resolveCollabSingleMode(hostMode, singleMode, localView, isGuest);
  const text = useCollabText();
  const [invite, setInvite] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const btnClass = 'pointer-events-auto size-7 rounded-full p-0 text-titlebar-icon hover:bg-titlebar-button-hover';
  return <div ref={containerRef} data-testid="session-collab-actions" className={className ? `pointer-events-auto flex shrink-0 items-center gap-1 ${className}` : 'pointer-events-auto flex shrink-0 items-center gap-1'} style={WINDOW_NO_DRAG_STYLE}>
    <Tip text={text('invite')} side="bottom">
      <Button variant="secondary" size="sm" tone="quiet" className={btnClass} aria-label={text('invite')} disabled={readOnly} onClick={() => setInvite(true)}>
        <UserRoundPlus size={15} aria-hidden />
      </Button>
    </Tip>
    <SessionCollabParticipantsPopover sessionId={sessionId} client={client} readOnly={readOnly} triggerClassName={btnClass} />
    <Tip text={text('settings')} side="bottom">
      <Button variant="secondary" size="sm" tone="quiet" className={access.accessMode === 'off' ? btnClass : 'pointer-events-auto h-7 rounded-full px-2 text-11 text-titlebar-icon hover:bg-titlebar-button-hover'}
        aria-label={text('settings')} aria-expanded={settingsOpen} onClick={() => setSettingsOpen(true)}>
        {access.accessMode === 'off' ? <Settings2 size={15} aria-hidden /> : <>
          {text(localView && layout === 'dual' ? 'dualShort' : mode === 'group' ? 'groupShort' : 'agentShort')} · {text(access.accessMode === 'free' ? 'freeShort' : 'exclusiveShort')}
        </>}
      </Button>
    </Tip>
    <SessionCollabSettingsDrawer
      open={settingsOpen}
      sessionId={sessionId}
      client={client}
      readOnly={readOnly}
      onClose={() => setSettingsOpen(false)}
      onOpenInvite={readOnly ? undefined : () => {
        setSettingsOpen(false);
        setInvite(true);
      }}
    />
    {invite && <SessionCollabInviteModal client={client} sessionId={sessionId} readOnly={readOnly} onClose={() => setInvite(false)} />}
  </div>;
}
