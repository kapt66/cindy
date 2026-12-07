import { useCallback, useContext } from 'react';
import { Button } from '@/components/ui/button';
import { SessionCollabDiscussionContext } from './SessionCollabHostProvider';
import { type SessionCollabClient, type SessionCollabState, useCollabAction, useCollabRead, useSessionCollabState } from './sessionCollab';
import { useCollabText } from './useCollabText';

export interface SessionCollabSettingsMenuProps { sessionId: string; client: SessionCollabClient; readOnly?: boolean }

export function SessionCollabSettingsMenu({ sessionId, client, readOnly = false }: SessionCollabSettingsMenuProps) {
  const text = useCollabText();
  const discussion = useContext(SessionCollabDiscussionContext);
  const session = useSessionCollabState(client, sessionId);
  const modeRead = useCollabRead(useCallback(async () => discussion?.getMode(sessionId), [discussion, sessionId]));
  const modeWrite = useCollabAction();
  const refresh = useCollabAction();
  const remove = useCollabAction();
  const state = session.value;
  const mode = discussion ? modeRead.value : state;
  const modeUnavailable = discussion ? modeRead.failed : session.failed;
  const refreshDetails = () => refresh.run(() => client.getSession(sessionId), session.setValue);
  function setMode(next: SessionCollabState['mode']) {
    if (readOnly) return;
    if (discussion) {
      void modeWrite.run(() => discussion.setMode(sessionId, next), receipt => {
        modeRead.setValue(receipt);
        if (state && !remove.locked.current) void refreshDetails();
      });
    } else {
      void modeWrite.run(() => client.setMode(sessionId, next), session.setValue);
    }
  }
  return <div className="space-y-3 text-sm">
    {mode ? <fieldset className="space-y-1" disabled={readOnly || modeWrite.busy}>
      <legend className="mb-1 font-medium">{text('mode')}</legend>
      {(['agent', 'group'] as const).map(option => <label key={option} className="flex items-center gap-2 rounded-md py-1">
        <input type="radio" name="discussion-mode" checked={mode.mode === option} onChange={() => setMode(option)} />
        {text(option)}
      </label>)}
    </fieldset> : modeUnavailable
      ? discussion && <div role="alert">{text('failed')} <Button variant="secondary" onClick={modeRead.retry}>{text('retry')}</Button></div>
      : discussion && <p role="status">{text('loading')}</p>}
    {mode?.mode === 'group' && <div className="space-y-1 text-xs text-muted-foreground">
      <p>{text('aiRole')} · {mode.aiRoleName}</p><p>{text('groupHint')}</p>
    </div>}
    {modeWrite.failed && <p role="alert" className="text-destructive">{text('failed')}</p>}
    {session.failed || refresh.failed ? <div role="alert" className="border-t pt-3">
      {text('unavailable')} <Button variant="secondary" onClick={session.failed ? session.retry : refreshDetails}>{text('retry')}</Button>
    </div> : !state ? <p role="status">{text('loading')}</p> : <>
    {remove.failed && <p role="alert" className="text-destructive">{text('failed')}</p>}
    <section className="border-t pt-3"><h3 className="mb-1 font-medium">{text('members')}</h3>
      {state.members.length ? <ul className="max-h-32 space-y-1 overflow-y-auto">
        {state.members.map(person => <li key={person.id} className="flex items-center justify-between gap-2">
          <span className="truncate">{person.name}</span>
          {!readOnly && person.id !== state.sessionOwnerId && <Button variant="secondary" tone="quiet" size="xs"
            disabled={remove.busy || refresh.busy} aria-label={text('removeNamedMember', { name: person.name })}
            onClick={() => void remove.run(() => client.removeCollaborator(sessionId, person.id),
              () => session.setValue(current => current && { ...current, members: current.members.filter(member => member.id !== person.id) }))}>
            {text('removeMember')}
          </Button>}
        </li>)}
      </ul> : <p>{text('noMembers')}</p>}
    </section>
    <div className="flex items-center justify-between gap-2 border-t pt-3"><span>{text('allowLink')}</span>
      <span className="text-muted-foreground">{text(state.inviteLinkEnabled ? 'enabled' : 'disabled')}</span></div>
    </>}
  </div>;
}
