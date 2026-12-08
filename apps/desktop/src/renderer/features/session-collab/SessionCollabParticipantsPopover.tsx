import { useId } from 'react';
import { Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useSessionCollabAccess, useSessionCollabViewerEmail } from './SessionCollabHostProvider';
import { useCollabAction, type SessionCollabClient } from './sessionCollab';
import { useCollabText } from './useCollabText';

function memberInitials(name: string): string {
  const trimmed = name.trim();
  return trimmed ? Array.from(trimmed)[0]!.toUpperCase() : '?';
}

export function SessionCollabParticipantsPopover({ sessionId, client, readOnly, triggerClassName }: {
  sessionId: string;
  client: SessionCollabClient | null;
  readOnly: boolean;
  triggerClassName: string;
}) {
  const text = useCollabText();
  const titleId = useId();
  const access = useSessionCollabAccess(sessionId);
  const viewerEmail = useSessionCollabViewerEmail();
  const action = useCollabAction();
  if (access.memberCount <= 1) return null;
  const paused = access.accessMode === 'off';
  const canLeave = access.isOwner === false && !paused && !readOnly && !!client?.leaveSession && access.members.length > 0;
  const ownRows = viewerEmail ? access.members.filter(person =>
    person.id !== access.sessionOwnerId && person.email?.trim().toLowerCase() === viewerEmail) : [];
  const selfId = ownRows.length === 1 ? ownRows[0].id : undefined;
  const leave = () => void action.run(() => client!.leaveSession!(sessionId));
  const label = text('participantCount', { count: String(access.memberCount) });
  return <Popover onOpenChange={open => { if (open) access.refresh(); }}>
    <PopoverTrigger asChild>
      <Button variant="secondary" size="sm" tone="quiet"
        className={`${triggerClassName} !w-auto gap-0.5 px-1.5 ${paused ? 'opacity-60' : ''}`} aria-label={label}>
        <Users size={15} aria-hidden /><span aria-hidden className="text-11 tabular-nums">{access.memberCount}</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" aria-labelledby={titleId} className="w-72 overflow-hidden p-0">
      <header className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2">
        <h2 id={titleId} className="text-12 font-medium text-[var(--text-secondary)]">{text('participants')}</h2>
        <span className="text-11 tabular-nums text-[var(--text-secondary)]">{access.memberCount}</span>
      </header>
      {paused && <p className="bg-[var(--surface-chip)]/50 px-3 py-1.5 text-12 text-[var(--text-secondary)]">{text('paused')}</p>}
      <ul className="max-h-64 space-y-0.5 overflow-y-auto p-1.5">
        {access.members.map(person => {
          const initiator = person.id === access.sessionOwnerId;
          const removable = !!client && access.isOwner === true && !!access.sessionOwnerId && !initiator && !readOnly && !paused;
          const self = canLeave && selfId === person.id;
          return <li key={person.id} className="flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-[var(--surface-hover)]">
            <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-chip)] text-12 font-medium text-[var(--text-secondary)]">
              {memberInitials(person.name)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-13 font-medium text-[var(--text-primary)]">{person.name}</span>
                {initiator && <span className="shrink-0 rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 text-[var(--text-secondary)]">{text('ownerTag')}</span>}
              </div>
              {person.email && <p className="truncate text-11 text-[var(--text-secondary)]">{person.email}</p>}
            </div>
            {removable && <Button variant="secondary" tone="quiet" size="xs" className="shrink-0" disabled={action.busy}
              aria-label={text('removeNamedMember', { name: person.name })}
              onClick={() => void action.run(() => client.removeCollaborator(sessionId, person.id), access.refresh)}>{text('removeMember')}</Button>}
            {self && <Button variant="secondary" tone="quiet" size="xs" className="shrink-0" disabled={action.busy} onClick={leave}>{text('leave')}</Button>}
          </li>;
        })}
      </ul>
      {!access.members.length && <p role="status" className="px-3 pb-2 text-12 text-[var(--text-secondary)]">{text(access.loading ? 'loading' : 'unavailable')}</p>}
      {canLeave && !selfId && <footer className="flex justify-end border-t border-[var(--border-subtle)] p-1.5">
        <Button variant="secondary" tone="quiet" size="xs" disabled={action.busy} onClick={leave}>{text('leave')}</Button>
      </footer>}
      {action.failed && <p role="alert" className="px-3 pb-2 text-12 text-[var(--text-danger)]">{text('failed')}</p>}
    </PopoverContent>
  </Popover>;
}
