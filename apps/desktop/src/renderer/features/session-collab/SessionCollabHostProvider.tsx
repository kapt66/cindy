import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { getDataOwnerGeneration, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { MekaCollabIpcInvite } from '../../../shared/mekaCollabIpc';
import { SessionCollabInviteInbox, type RespondToInvite } from './SessionCollabInviteConfirmDialog';
import { SessionCollabClientContext, type SessionCollabClient, type SessionCollabState } from './sessionCollab';

type CollabAvailability = { signal: AbortSignal; epoch: number };
type DiscussionModeState = Pick<SessionCollabState, 'mode' | 'aiRoleName'>;

export const SessionCollabDiscussionContext = createContext<{
  getMode(sessionId: string): Promise<DiscussionModeState>;
  setMode(sessionId: string, mode: DiscussionModeState['mode']): Promise<DiscussionModeState>;
} | null>(null);

export function useSessionCollabAvailability(enabled: boolean): CollabAvailability | null {
  const api = window.electronAPI?.mekaCollab;
  const [availability, setAvailability] = useState<CollabAvailability | null>(null);
  const epoch = useRef(0);
  useEffect(() => {
    if (!enabled || !api?.onAvailabilityChanged || !api.getAvailability) return;
    let disposed = false;
    let pushed = false;
    let controller: AbortController | null = null;
    const update = (available: boolean) => {
      if (disposed) return;
      if (!available) {
        controller?.abort();
        controller = null;
        setAvailability(null);
      } else if (!controller) {
        controller = new AbortController();
        setAvailability({ signal: controller.signal, epoch: ++epoch.current });
      }
    };
    const unsubscribe = api.onAvailabilityChanged(available => {
      pushed = true;
      update(available);
    });
    void api.getAvailability().then(available => {
      if (!pushed) update(available);
    }).catch(() => {});
    return () => {
      disposed = true;
      controller?.abort();
      unsubscribe();
    };
  }, [api, enabled]);
  return enabled && !availability?.signal.aborted ? availability : null;
}

interface Props {
  availability: CollabAvailability | null;
  showInbox: boolean;
  onJoined(sessionId: string, isCurrent: () => boolean): void | Promise<void>;
  children: ReactNode;
}

export function SessionCollabHostProvider({ availability, showInbox, onJoined, children }: Props) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const api = window.electronAPI?.mekaCollab;
  const discussion = window.electronAPI?.sessionDiscussion;
  const services = useMemo(() => {
    if (!availability || owner.dataOwnerId === null || !api || !discussion) return null;
    const generation = owner.generation;
    const isCurrent = () => !availability.signal.aborted && getDataOwnerGeneration() === owner;
    function assertCurrent() {
      if (!isCurrent()) throw new Error('Collaboration account changed or unavailable');
    }
    async function scoped<T>(invoke: () => Promise<T>): Promise<T> {
      assertCurrent();
      const result = await invoke();
      assertCurrent();
      return result;
    }
    const mode = {
      async getMode(id: string): Promise<DiscussionModeState> {
        const result = await scoped(() => discussion.getMode(id));
        return { mode: result.mode, aiRoleName: result.executorRoleName };
      },
      async setMode(id: string, next: DiscussionModeState['mode']): Promise<DiscussionModeState> {
        const receipt = await scoped(() => discussion.setMode(id, next, generation));
        return { mode: receipt.mode, aiRoleName: receipt.executorRoleName };
      },
    };
    const getSession = (id: string): Promise<SessionCollabState> => scoped(() => api.getSession(generation, id));
    const client: SessionCollabClient = {
      getSession,
      listPeople: () => scoped(() => api.listPeople(generation)),
      invite: (id, people) => scoped(() => api.invite(generation, id, people)),
      setInviteLink: (id, enabled) => scoped(() => api.setInviteLink(generation, id, enabled)),
      removeCollaborator: (id, person) => scoped(() => api.removeCollaborator(generation, id, person)),
      async setMode(id, next) {
        const details = await getSession(id);
        return { ...details, ...await mode.setMode(id, next) };
      },
    };
    return { mode, client };
  }, [availability, api, discussion, owner]);
  return <SessionCollabClientContext.Provider value={services?.client ?? null}>
    <SessionCollabDiscussionContext.Provider value={services?.mode ?? null}>
      {children}
    </SessionCollabDiscussionContext.Provider>
    {availability && owner.dataOwnerId !== null && showInbox && api && <CollabInbox
      key={JSON.stringify([owner, availability.epoch])} api={api} owner={owner} onJoined={onJoined} availability={availability.signal} />}
  </SessionCollabClientContext.Provider>;
}

function CollabInbox({ api, owner, onJoined, availability }: {
  api: NonNullable<Window['electronAPI']>['mekaCollab'];
  owner: ReturnType<typeof getDataOwnerGeneration>;
  onJoined: Props['onJoined'];
  availability: AbortSignal;
}) {
  const [invites, setInvites] = useState<readonly MekaCollabIpcInvite[]>([]);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const lifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const isCurrent = () => !controller.signal.aborted && !availability.aborted && getDataOwnerGeneration() === owner;
    let pushed = false;
    const unsubscribe = api.onPendingInvitesUpdated(payload => {
      if (!isCurrent() ||
          payload.dataOwnerId !== owner.dataOwnerId || payload.ownerGeneration !== owner.generation) return;
      pushed = true;
      setInvites(payload.invites);
    });
    if (isCurrent()) {
      void api.listPendingInvites(owner.generation).then(items => {
        if (!pushed && isCurrent()) setInvites(items);
      }).catch(() => { /* The host continues polling for the current account. */ });
    }
    return () => { controller.abort(); unsubscribe(); };
  }, [api, availability, owner]);
  const current = invites.find(invite => !answered.has(invite.id));
  const subscribe = useCallback((receive: (invite: MekaCollabIpcInvite) => void) => {
    if (current) receive(current);
    return () => {};
  }, [current]);
  const respond: RespondToInvite = async (inviteId, decision) => {
    const controller = lifetime.current;
    const isCurrent = () => !!controller && !controller.signal.aborted && !availability.aborted && getDataOwnerGeneration() === owner;
    if (!isCurrent()) return;
    const result = await api.respondInvite(owner.generation, inviteId, decision);
    if (!isCurrent()) return;
    setAnswered(previous => new Set(previous).add(inviteId));
    if (decision === 'accept' && result?.sessionId) await onJoined(result.sessionId, isCurrent);
  };
  return current ? <SessionCollabInviteInbox key={current.id} subscribe={subscribe} onRespond={respond} /> : null;
}
