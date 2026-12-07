import { useContext, useState } from 'react';
import { Settings2, UserRoundPlus } from 'lucide-react';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SessionCollabClientContext } from './sessionCollab';
import { SessionCollabInviteModal } from './SessionCollabInviteModal';
import { SessionCollabSettingsMenu } from './SessionCollabSettingsMenu';
import { useCollabText } from './useCollabText';

export function SessionCollabHeaderActions({ sessionId, readOnly = false }: { sessionId: string; readOnly?: boolean }) {
  const client = useContext(SessionCollabClientContext);
  const text = useCollabText();
  const [invite, setInvite] = useState(false);
  return <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-1" style={WINDOW_NO_DRAG_STYLE}>
    <Button variant="secondary" size="sm" tone="quiet" className="size-7 p-0" aria-label={text('invite')} title={text('invite')} disabled={readOnly} onClick={() => setInvite(true)}>
      <UserRoundPlus size={15} aria-hidden />
    </Button>
    <Popover><PopoverTrigger asChild><Button variant="secondary" size="sm" tone="quiet" className="size-7 p-0" aria-label={text('settings')} title={text('settings')}>
      <Settings2 size={15} aria-hidden />
    </Button></PopoverTrigger>
      <PopoverContent align="end" aria-label={text('settings')}>{client ? <SessionCollabSettingsMenu sessionId={sessionId} client={client} readOnly={readOnly} /> : <p role="status">{text('unavailable')}</p>}</PopoverContent>
    </Popover>
    {invite && <SessionCollabInviteModal client={client} sessionId={sessionId} readOnly={readOnly} onClose={() => setInvite(false)} />}
  </div>;
}
