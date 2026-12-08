import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useState } from 'react';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { Switch } from '@/components/ui/switch';
import { type CollabEnableOptions, type SessionCollabClient, useCollabAction, useCollabRead, useSessionCollabState } from './sessionCollab';
import { collabShareErrorKey, useCollabText } from './useCollabText';

export interface SessionCollabInviteModalProps {
  sessionId: string;
  client: SessionCollabClient | null;
  onClose(): void;
  readOnly?: boolean;
}

export function SessionCollabInviteModal({ client, sessionId, onClose, readOnly }: SessionCollabInviteModalProps) {
  const text = useCollabText();
  const action = useCollabAction();
  return <Dialog.Root open onOpenChange={open => { if (!open && !action.locked.current) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal" />
      <Dialog.Content
        aria-describedby={undefined}
        onPointerDownOutside={event => event.preventDefault()}
        onInteractOutside={event => event.preventDefault()}
        className="modal-panel fixed inset-0 z-modal-raised m-auto flex h-fit max-h-[85vh] w-[min(28rem,calc(100vw-2rem))] flex-col gap-4 overflow-y-auto p-5 outline-none"
      >
        <Dialog.Title className="text-base font-semibold">{text('invite')}</Dialog.Title>
        {client ? <InviteForm key={sessionId} client={client} sessionId={sessionId} onClose={onClose} action={action} readOnly={readOnly} /> : <>
          <p role="status">{text('unavailable')}</p>
          <Dialog.Close asChild><Button variant="secondary">{text('cancel')}</Button></Dialog.Close>
        </>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function InviteForm({ client, sessionId, onClose, action, readOnly = false }: SessionCollabInviteModalProps & {
  client: SessionCollabClient; action: ReturnType<typeof useCollabAction>;
}) {
  const text = useCollabText();
  const directory = useCollabRead(useCallback(() => client.listPeople(), [client]));
  const session = useSessionCollabState(client, sessionId);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [shareError, setShareError] = useState<ReturnType<typeof collabShareErrorKey>>();
  const [enableAccessMode, setEnableAccessMode] = useState<CollabEnableOptions['enableAccessMode']>('exclusive');
  const term = query.toLocaleLowerCase().trim();
  const results = directory.value?.filter(person => [person.name, person.email, ...(person.disciplines ?? [])]
    .some(field => field?.toLocaleLowerCase().includes(term)));
  const state = session.value;
  const off = state?.accessMode === 'off';
  const writable = !readOnly && !!state && state.isOwner !== false;
  const link = state?.inviteLinkEnabled ? state.inviteLink : null;
  function runShareAction<T>(request: () => Promise<T>, success: (result: T) => void) {
    return action.run(async () => {
      setShareError(undefined);
      try {
        return await request();
      } catch (error) {
        setShareError(collabShareErrorKey(error, 'invite'));
        throw error;
      }
    }, success);
  }
  function setLink(enabled: boolean) {
    if (!writable || !state) return;
    setCopied(false);
    void runShareAction(() => enabled && off ? client.setInviteLink(sessionId, enabled, { enableAccessMode }) : client.setInviteLink(sessionId, enabled),
      inviteLink => session.setValue({
        ...state,
        ...(enabled && state.collabState === 'uninitialized' ? { collabState: 'initialized' } : {}),
        ...(enabled && off ? { accessMode: enableAccessMode } : {}),
        inviteLink,
        inviteLinkEnabled: enabled,
      }));
  }
  return <>
    {off && <label className="flex items-center justify-between gap-2 text-13">
      {text('enableAccess')}
      <select disabled={!writable || action.busy} value={enableAccessMode} className="rounded-md border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 py-1"
        onChange={event => setEnableAccessMode(event.currentTarget.value === 'free' ? 'free' : 'exclusive')}>
        <option value="exclusive">{text('exclusive')}</option><option value="free">{text('free')}</option>
      </select>
    </label>}
    <SearchInput value={query} onChange={setQuery} aria-label={text('search')} placeholder={text('search')} />
    <div className="max-h-56 min-h-16 space-y-1 overflow-y-auto">
      {directory.errorCode ? <InviteReadError message={text(directory.errorCode)} retryLabel={text('retry')} onRetry={directory.retry} /> :
        !results ? <p role="status">{text('loading')}</p> : !results.length ? <p role="status">{text('noResults')}</p> : results.map(person => {
          const member = state?.members.some(item => item.id === person.id);
          return <label key={person.id} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted">
            <input type="checkbox" checked={member || selected.includes(person.id)} disabled={!writable || member || action.busy}
              onChange={e => setSelected(e.target.checked ? [...selected, person.id] : selected.filter(id => id !== person.id))} />
            <span className="min-w-0"><span className="block truncate text-sm">{person.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{[person.email, ...(person.disciplines ?? [])].filter(Boolean).join(' · ')}</span>
            </span>
          </label>;
        })}
    </div>
    {session.errorCode ? (
      <div className="space-y-2 border-t pt-3">
        <p className="text-sm">{text('allowLink')}</p>
        <InviteReadError message={text(session.errorCode)} retryLabel={text('retry')} onRetry={session.retry} />
      </div>
    ) : (
      <label className="flex items-center justify-between gap-2 border-t pt-3 text-sm">{text('allowLink')}
        <Switch checked={state?.inviteLinkEnabled ?? false} disabled={!writable || action.busy} onCheckedChange={setLink} />
      </label>
    )}
    {state?.inviteLinkEnabled && <div className="flex flex-wrap items-center gap-2">
      {!link && <p className="flex-1 text-sm text-muted-foreground">{text('missingLink')}</p>}
      <Button variant="secondary" size="sm" disabled={!writable || action.busy} onClick={() => setLink(true)}>{text('regenerateLink')}</Button>
    </div>}
    {link && <div className="flex items-center gap-2"><input readOnly value={link} aria-label={text('copyLink')} className="min-w-0 flex-1 select-all bg-transparent text-xs" />
      <Button variant="secondary" size="sm" disabled={action.busy} onClick={() => {
        setShareError(undefined);
        void action.run(() => navigator.clipboard.writeText(link), () => setCopied(true));
      }}>
        {text(copied ? 'copied' : 'copyLink')}</Button>
    </div>}
    {action.failed && <p role="alert" className="text-sm text-destructive">{text(shareError ?? 'failed')}</p>}
    <div className="flex justify-end gap-2"><Button variant="secondary" disabled={action.busy} onClick={onClose}>{text('cancel')}</Button>
      <Button disabled={!writable || action.busy || !selected.length} onClick={() => {
        if (writable) void runShareAction(() => off ? client.invite(sessionId, selected, { enableAccessMode }) : client.invite(sessionId, selected), onClose);
      }}>
        {text('send')}{selected.length > 0 && ' (' + selected.length + ')'}
      </Button>
    </div>
  </>;
}

function InviteReadError({ message, retryLabel, onRetry }: { message: string; retryLabel: string; onRetry(): void }) {
  return <div className="flex flex-wrap items-center gap-2">
    <p role="alert" className="min-w-0 flex-1 text-sm text-destructive">{message}</p>
    <Button variant="secondary" size="xs" onClick={onRetry}>{retryLabel}</Button>
  </div>;
}
