import { useState } from 'react';
import { Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useSessionCollabAccess, useSessionCollabViewerEmail } from './SessionCollabHostProvider';
import { useCollabAction, type SessionCollabClient } from './sessionCollab';
import { useCollabText } from './useCollabText';

export function SessionCollabParticipantsPopover({ sessionId, client, readOnly, triggerClassName }: {
  sessionId: string;
  client: SessionCollabClient | null;
  readOnly: boolean;
  triggerClassName: string;
}) {
  const text = useCollabText();
  const access = useSessionCollabAccess(sessionId);
  const viewerEmail = useSessionCollabViewerEmail();
  const [expanded, setExpanded] = useState<string | null>(null);
  const action = useCollabAction();
  if (access.memberCount <= 1) return null;
  const paused = access.accessMode === 'off';
  const canLeave = access.isOwner === false && !paused && !readOnly && !!client?.leaveSession && access.members.length > 0;
  const ownRows = viewerEmail ? access.members.filter(person => person.email?.trim().toLowerCase() === viewerEmail) : [];
  const selfId = ownRows.length === 1 ? ownRows[0].id : undefined;
  const leave = () => void action.run(() => client!.leaveSession!(sessionId));
  const label = text('participantCount', { count: String(access.memberCount) });
  return <Popover onOpenChange={open => { setExpanded(null); if (open) access.refresh(); }}>
    <PopoverTrigger asChild>
      <Button variant="secondary" size="sm" tone="quiet"
        className={`${triggerClassName} !w-auto gap-0.5 px-1.5 ${paused ? 'opacity-60' : ''}`} aria-label={label}>
        <Users size={15} aria-hidden /><span aria-hidden className="text-11 tabular-nums">{access.memberCount}</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" aria-label={text('participants')} className="w-64 p-2">
      {paused && <p className="px-2 py-1 text-12 text-[var(--text-secondary)]">{text('paused')}</p>}
      <ul className="max-h-56 overflow-y-auto">
        {access.members.map(person => {
          const initiator = person.id === access.sessionOwnerId;
          const removable = !!client && access.isOwner && !!access.sessionOwnerId && !initiator && !readOnly && !paused;
          const self = canLeave && !initiator && selfId === person.id;
          return <li key={person.id} className="px-2 py-1.5 text-13">
            {removable || self ? <button type="button" className="w-full rounded text-start hover:bg-[var(--surface-hover)]" aria-expanded={expanded === person.id}
              onClick={() => setExpanded(expanded === person.id ? null : person.id)}>{person.name}</button> : <span>{person.name}</span>}
            {initiator && <span className="ms-2 text-11 text-[var(--text-secondary)]">{text('ownerTag')}</span>}
            {removable && expanded === person.id && <Button size="xs" variant="secondary" disabled={action.busy}
              onClick={() => void action.run(() => client.removeCollaborator(sessionId, person.id), () => { setExpanded(null); access.refresh(); })}>
              {text('removeMember')}
            </Button>}
            {self && expanded === person.id && <Button size="xs" variant="secondary" disabled={action.busy} onClick={leave}>{text('leave')}</Button>}
          </li>;
        })}
      </ul>
      {!access.members.length && <p role="status" className="px-2 py-1 text-12">{text(access.loading ? 'loading' : 'unavailable')}</p>}
      {canLeave && !selfId && <Button size="xs" variant="secondary" disabled={action.busy} onClick={leave}>{text('leave')}</Button>}
      {action.failed && <p role="alert" className="px-2 py-1 text-12">{text('failed')}</p>}
    </PopoverContent>
  </Popover>;
}
