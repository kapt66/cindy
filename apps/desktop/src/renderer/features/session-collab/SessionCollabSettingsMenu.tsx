import { useCallback, useContext, useId } from 'react';
import { Bot, Link2, Sparkles, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useOptionalConfirmDialog } from '@/components/ui/confirm-dialog-provider';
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
import { SessionCollabDiscussionContext, useSessionCollabAccess, useSessionCollabSharedTaskGuest } from './SessionCollabHostProvider';
import { type CollabAccessMode, type SessionCollabClient, type SessionCollabState, useCollabAction, useCollabRead, useSessionCollabState } from './sessionCollab';
import { resetCollabViewLayout, resolveCollabSingleMode, supportsLocalCollabView, useCollabViewPrefs } from './collabViewPrefs';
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
  const id = useId();
  const confirmation = useOptionalConfirmDialog();
  const access = useSessionCollabAccess(sessionId);
  const sharedTaskGuest = useSessionCollabSharedTaskGuest(sessionId);
  const { layout, singleMode, setLayout, setSingleMode } = useCollabViewPrefs(sessionId);
  const discussion = useContext(SessionCollabDiscussionContext);
  const session = useSessionCollabState(client, sessionId);
  const modeRead = useCollabRead(useCallback(async () => discussion?.getMode(sessionId), [discussion, sessionId]));
  const modeWrite = useCollabAction();
  const refresh = useCollabAction();
  const remove = useCollabAction();
  const accessWrite = useCollabAction();
  const state = session.value;
  const accessMode = state?.accessMode === undefined && !client.setAccessMode ? undefined
    : access.available ? access.accessMode : state?.accessMode;
  const paused = accessMode === 'off';
  const isGuest = sharedTaskGuest || (access.isOwner ?? state?.isOwner) === false;
  const localView = supportsLocalCollabView(accessMode, access.legacyDiscussion);
  const canManage = !readOnly && !isGuest;
  const modeLocked = readOnly || paused || (!localView && accessMode === 'exclusive' && !canManage);
  const mode = discussion ? modeRead.value : state;
  const displayedLayout = localView ? layout : 'single';
  const effectiveSingleMode = resolveCollabSingleMode(mode?.mode, singleMode, localView, isGuest);
  const modeDisabled = modeLocked || (!localView && modeWrite.busy);
  const modeUnavailable = discussion ? modeRead.failed : session.failed;
  const detailsError = session.errorCode ?? refresh.errorCode;
  const refreshDetails = () => refresh.run(() => client.getSession(sessionId), session.setValue);

  function setMode(next: SessionCollabState['mode']) {
    if (modeDisabled) return;
    if (localView) {
      setSingleMode(next);
      return;
    }
    if (discussion) {
      void modeWrite.run(() => discussion.setMode(sessionId, next), receipt => {
        modeRead.setValue(receipt);
        if (state && !remove.locked.current) void refreshDetails();
      });
    } else {
      void modeWrite.run(() => client.setMode(sessionId, next), session.setValue);
    }
  }

  function setAccessMode(next: CollabAccessMode) {
    if (!canManage || !state || !client.setAccessMode || next === accessMode) return;
    void accessWrite.run(async () => {
      if (next === 'off' && (!confirmation || !await confirmation.confirm({
        title: text('closeAccessTitle'), description: text('closeAccessDescription'),
        confirmText: text('closeAccess'), cancelText: text('cancel'), confirmVariant: 'destructive',
      }))) return false;
      await client.setAccessMode!(sessionId, next);
      return true;
    }, changed => {
      if (!changed) return;
      if (next === 'off') resetCollabViewLayout(sessionId);
      session.setValue(current => current && { ...current, accessMode: next,
        ...(next === 'off' && { mode: 'agent', inviteLink: null, inviteLinkEnabled: false }) });
      access.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-5">
      {accessMode !== undefined && <SettingsSection title={text('access')}>
        <SettingsCard>
          {(['off', 'exclusive', 'free'] as const).map(option => <SettingsRow key={option} title={text(option)} hint={text(`${option}Hint`)}
            trailing={<input type="radio" name={`${id}-access`} aria-label={text(option)} checked={accessMode === option}
              disabled={!canManage || !client.setAccessMode || accessWrite.busy} onChange={() => setAccessMode(option)}
              className="h-4 w-4 accent-[var(--accent-primary)]" />} />)}
        </SettingsCard>
      </SettingsSection>}
      {accessWrite.failed && <SettingsNotice tone="error">{text('failed')}</SettingsNotice>}
      {paused ? <SettingsSection title={text('display')}>
        <SettingsCard><SettingsRow disabled title={text('single')} hint={text('displayOff')} /></SettingsCard>
      </SettingsSection> : (localView || mode) ? (
        <SettingsSection title={text('display')}>
          <SettingsCard>
            {localView && (['single', 'dual'] as const).map(option => <SettingsRow key={option}
              title={text(option)} hint={option === 'dual' ? text('dualHint') : undefined}
              trailing={<input type="radio" name={`${id}-layout`} aria-label={text(option)} checked={layout === option}
                disabled={readOnly} onChange={() => setLayout(option)} className="h-4 w-4 accent-[var(--accent-primary)]" />} />)}
            {displayedLayout === 'single' && <fieldset disabled={modeDisabled} className="m-0 border-0 p-0">
              <legend className="sr-only">{text('mode')}</legend>
              {(['agent', 'group'] as const).map((option, index) => {
                const selected = effectiveSingleMode === option;
                const Icon = option === 'agent' ? Bot : Users;
                return (
                  <label
                    key={option}
                    className={cn(
                      'flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left transition-colors',
                      index > 0 && SETTINGS_DIVIDER,
                      modeDisabled ? 'cursor-default opacity-60' : 'cursor-pointer hover:bg-[var(--surface-hover)]',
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
                      name={`${id}-discussion`}
                      aria-label={text(option)}
                      checked={selected}
                      onChange={() => setMode(option)}
                      className="h-4 w-4 shrink-0 accent-[var(--accent-primary)]"
                    />
                  </label>
                );
              })}
            </fieldset>}
            {displayedLayout === 'single' && effectiveSingleMode === 'group' && mode && (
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
                          canManage && person.id !== state.sessionOwnerId ? (
                            <Button
                              variant="secondary"
                              tone="quiet"
                              size="xs"
                              disabled={paused || remove.busy || refresh.busy}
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
                value={text(!paused && state.inviteLinkEnabled ? 'enabled' : 'disabled')}
                chevron={canManage && !paused && !!onOpenInvite}
                onClick={canManage && !paused ? onOpenInvite : undefined}
              />
            </SettingsCard>
          </SettingsSection>
        </>
      )}
    </div>
  );
}
