import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useCollabAction } from './sessionCollab';
import { useCollabText } from './useCollabText';

export interface SessionCollabInvite {
  id: string;
  inviterName: string;
  sessionTitle: string;
  jiraKey?: string;
}
export type RespondToInvite = (inviteId: string, decision: 'accept' | 'decline') => Promise<void>;
export interface SessionCollabInviteConfirmDialogProps {
  invite: SessionCollabInvite;
  onRespond: RespondToInvite;
  onResolved(): void;
}

export function SessionCollabInviteConfirmDialog({ invite, onRespond, onResolved }: SessionCollabInviteConfirmDialogProps) {
  const text = useCollabText();
  const action = useCollabAction();
  function respond(decision: 'accept' | 'decline') {
    void action.run(() => onRespond(invite.id, decision), onResolved);
  }
  return <ConfirmDialog open loading={action.busy} title={text('incoming', { name: invite.inviterName })}
    description={invite.sessionTitle} content={<>
      {invite.jiraKey && <p>{text('issue')} · {invite.jiraKey}</p>}
      {action.failed && <p role="alert" className="text-destructive">{text('failed')}</p>}
    </>} describeContent confirmText={text('join')} cancelText={text('decline')}
    onConfirm={() => respond('accept')} onCancel={() => respond('decline')}
    onOpenChange={open => { if (!open && !action.locked.current) respond('decline'); }} />;
}

/** Mount once in the account-scoped main window; multiple sessions may invite at once. */
export function SessionCollabInviteInbox({ subscribe, onRespond }: {
  subscribe(receive: (invite: SessionCollabInvite) => void): () => void;
  onRespond: RespondToInvite;
}) {
  const [queue, setQueue] = useState<SessionCollabInvite[]>([]);
  useEffect(() => subscribe(invite => setQueue(items => items.some(item => item.id === invite.id) ? items : [...items, invite])), [subscribe]);
  const invite = queue[0];
  return invite ? <SessionCollabInviteConfirmDialog key={invite.id} invite={invite} onRespond={onRespond}
    onResolved={() => setQueue(items => items.filter(item => item.id !== invite.id))} /> : null;
}
