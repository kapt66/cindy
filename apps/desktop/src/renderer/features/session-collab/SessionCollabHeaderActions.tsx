import { useContext, useState } from 'react';
import { Settings2, UserRoundPlus } from 'lucide-react';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { Tip } from '@/components/ui/tooltip';
import { SessionCollabClientContext } from './sessionCollab';
import { SessionCollabInviteModal } from './SessionCollabInviteModal';
import { SessionCollabSettingsDrawer } from './SessionCollabSettingsDrawer';
import { useCollabText } from './useCollabText';

export function SessionCollabHeaderActions({
  sessionId,
  readOnly = false,
  className,
}: {
  sessionId: string;
  readOnly?: boolean;
  className?: string;
}) {
  const client = useContext(SessionCollabClientContext);
  const text = useCollabText();
  const [invite, setInvite] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const btnClass = 'pointer-events-auto size-7 rounded-full p-0 text-titlebar-icon hover:bg-titlebar-button-hover';
  return <div data-testid="session-collab-actions" className={className ? `pointer-events-auto flex shrink-0 items-center gap-1 ${className}` : 'pointer-events-auto flex shrink-0 items-center gap-1'} style={WINDOW_NO_DRAG_STYLE}>
    <Tip text={text('invite')} side="bottom">
      <Button variant="secondary" size="sm" tone="quiet" className={btnClass} aria-label={text('invite')} disabled={readOnly} onClick={() => setInvite(true)}>
        <UserRoundPlus size={15} aria-hidden />
      </Button>
    </Tip>
    <Tip text={text('settings')} side="bottom">
      <Button variant="secondary" size="sm" tone="quiet" className={btnClass} aria-label={text('settings')} aria-expanded={settingsOpen} onClick={() => setSettingsOpen(true)}>
        <Settings2 size={15} aria-hidden />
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
