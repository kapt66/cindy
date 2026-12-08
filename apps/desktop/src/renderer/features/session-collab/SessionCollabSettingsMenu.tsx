import { useCallback, useContext } from 'react';
import { Bot, Link2, Sparkles, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  SETTINGS_DIVIDER,
  SETTINGS_HINT,
  SettingsCard,
  SettingsNotice,
  SettingsRow,
  SettingsRowIcon,
  SettingsSection,
} from '@/components/ui/settings-rows';
import { cn } from '@/lib/utils';
import { SessionCollabDiscussionContext } from './SessionCollabHostProvider';
import { type SessionCollabClient, type SessionCollabState, useCollabAction, useCollabRead, useSessionCollabState } from './sessionCollab';
import { useCollabText } from './useCollabText';

export interface SessionCollabSettingsMenuProps {
  sessionId: string;
  client: SessionCollabClient;
  readOnly?: boolean;
  onOpenInvite?: () => void;
}

function memberInitials(name: string): string {
  const trimmed = name.trim();
  return trimmed ? Array.from(trimmed)[0]!.toUpperCase() : '?';
}

export function SessionCollabSettingsMenu({
  sessionId,
  client,
  readOnly = false,
  onOpenInvite,
}: SessionCollabSettingsMenuProps) {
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
  const detailsError = session.errorCode ?? refresh.errorCode;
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

  return (
    <div className="flex flex-col gap-5">
      {mode ? (
        <SettingsSection title={text('mode')}>
          <SettingsCard>
            <fieldset disabled={readOnly || modeWrite.busy} className="m-0 border-0 p-0">
              <legend className="sr-only">{text('mode')}</legend>
              {(['agent', 'group'] as const).map((option, index) => {
                const selected = mode.mode === option;
                const Icon = option === 'agent' ? Bot : Users;
                return (
                  <label
                    key={option}
                    className={cn(
                      'flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left transition-colors',
                      index > 0 && SETTINGS_DIVIDER,
                      readOnly || modeWrite.busy ? 'cursor-default opacity-60' : 'cursor-pointer hover:bg-[var(--surface-hover)]',
                    )}
                  >
                    <SettingsRowIcon>
                      <Icon size={16} aria-hidden />
                    </SettingsRowIcon>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-13 font-medium leading-[1.38] text-[var(--text-primary)]">
                        {text(option)}
                      </span>
                      <span className={cn('mt-0.5', SETTINGS_HINT)}>
                        {text(option === 'agent' ? 'agentHint' : 'groupHint')}
                      </span>
                    </span>
                    <input
                      type="radio"
                      name="discussion-mode"
                      aria-label={text(option)}
                      checked={selected}
                      onChange={() => setMode(option)}
                      className="h-4 w-4 shrink-0 accent-[var(--accent-primary)]"
                    />
                  </label>
                );
              })}
            </fieldset>
            {mode.mode === 'group' && (
              <SettingsRow
                lead={
                  <SettingsRowIcon>
                    <Sparkles size={15} aria-hidden />
                  </SettingsRowIcon>
                }
                title={`${text('aiRole')} · ${mode.aiRoleName}`}
              />
            )}
          </SettingsCard>
        </SettingsSection>
      ) : modeUnavailable ? (
        discussion && (
          <SettingsNotice
            tone="error"
            action={<Button variant="secondary" size="xs" onClick={modeRead.retry}>{text('retry')}</Button>}
          >
            {text('failed')}
          </SettingsNotice>
        )
      ) : (
        discussion && (
          <SettingsSection title={text('mode')}>
            <SettingsCard>
              <SettingsRow title={<span role="status" className="text-[var(--text-secondary)]">{text('loading')}</span>} />
            </SettingsCard>
          </SettingsSection>
        )
      )}

      {modeWrite.failed && <SettingsNotice tone="error">{text('failed')}</SettingsNotice>}

      {detailsError ? (
        <SettingsNotice
          tone="error"
          action={
            detailsError === 'unavailable' ? (
              <Button variant="secondary" size="xs" onClick={session.failed ? session.retry : refreshDetails}>
                {text('retry')}
              </Button>
            ) : undefined
          }
        >
          {text(detailsError)}
        </SettingsNotice>
      ) : !state ? (
        <SettingsSection title={text('members')}>
          <SettingsCard>
            <SettingsRow title={<span role="status" className="text-[var(--text-secondary)]">{text('loading')}</span>} />
          </SettingsCard>
        </SettingsSection>
      ) : (
        <>
          {remove.failed && <SettingsNotice tone="error">{text('failed')}</SettingsNotice>}

          <SettingsSection title={text('members')} count={state.members.length}>
            <SettingsCard>
              {state.members.length ? (
                <ul className="m-0 max-h-64 list-none overflow-y-auto p-0">
                  {state.members.map(person => (
                    <li key={person.id} className={SETTINGS_DIVIDER}>
                      <SettingsRow
                        media
                        lead={
                          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--surface-chip)] text-12 font-medium text-[var(--text-secondary)]">
                            {memberInitials(person.name)}
                          </span>
                        }
                        title={person.name}
                        tag={person.id === state.sessionOwnerId ? text('ownerTag') : undefined}
                        hint={person.email}
                        trailing={
                          !readOnly && person.id !== state.sessionOwnerId ? (
                            <Button
                              variant="secondary"
                              tone="quiet"
                              size="xs"
                              disabled={remove.busy || refresh.busy}
                              aria-label={text('removeNamedMember', { name: person.name })}
                              onClick={() =>
                                void remove.run(
                                  () => client.removeCollaborator(sessionId, person.id),
                                  () =>
                                    session.setValue(
                                      current =>
                                        current && {
                                          ...current,
                                          members: current.members.filter(member => member.id !== person.id),
                                        },
                                    ),
                                )
                              }
                            >
                              {text('removeMember')}
                            </Button>
                          ) : undefined
                        }
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <SettingsRow title={<span className="text-[var(--text-secondary)]">{text('noMembers')}</span>} />
              )}
            </SettingsCard>
          </SettingsSection>

          <SettingsSection>
            <SettingsCard>
              <SettingsRow
                lead={
                  <SettingsRowIcon>
                    <Link2 size={15} aria-hidden />
                  </SettingsRowIcon>
                }
                title={text('allowLink')}
                value={text(state.inviteLinkEnabled ? 'enabled' : 'disabled')}
                chevron={!readOnly && !!onOpenInvite}
                onClick={!readOnly && onOpenInvite ? onOpenInvite : undefined}
              />
            </SettingsCard>
          </SettingsSection>
        </>
      )}
    </div>
  );
}
