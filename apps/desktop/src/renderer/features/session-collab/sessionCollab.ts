import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSplitPaneFocus } from '@/features/cc-agent/splitPaneFocus';
import type { CollabAccessMode } from '../../../shared/mekaCollabIpc';
export type { CollabAccessMode } from '../../../shared/mekaCollabIpc';

export interface SessionCollabActionTarget {
  sessionId: string;
  readOnly: boolean;
}

export const SessionCollabTargetRegisterContext = createContext<
  ((target: SessionCollabActionTarget | null) => void) | null
>(null);

export function useRegisterSessionCollabTarget(target: SessionCollabActionTarget | null): void {
  const register = useContext(SessionCollabTargetRegisterContext);
  const focused = useSplitPaneFocus();
  useLayoutEffect(() => {
    if (!register || !focused) return;
    register(target);
    return () => {
      register(null);
    };
  }, [focused, register, target]);
}

export interface CollabPerson {
  id: string;
  name: string;
  email?: string;
  disciplines?: readonly string[];
  avatarUrl?: string;
}
export type CollabEnableOptions = { enableAccessMode: Exclude<CollabAccessMode, 'off'> };
export type SessionCollabSummaries = Readonly<Record<string, { accessMode: CollabAccessMode; memberCount: number }>>;
export interface SessionCollabState {
  collabState?: 'initialized' | 'uninitialized';
  mode: 'agent' | 'group';
  aiRoleName: string;
  members: readonly CollabPerson[];
  sessionOwnerId?: string;
  inviteLink: string | null;
  inviteLinkEnabled: boolean;
  accessMode?: CollabAccessMode;
  isOwner?: boolean;
  memberCount?: number;
}
export interface SessionCollabClient {
  getSession(sessionId: string): Promise<SessionCollabState>;
  listPeople(): Promise<readonly CollabPerson[]>;
  invite(sessionId: string, personIds: readonly string[], options?: CollabEnableOptions): Promise<void>;
  setInviteLink(sessionId: string, enabled: boolean, options?: CollabEnableOptions): Promise<string | null>;
  setAccessMode?(sessionId: string, accessMode: CollabAccessMode): Promise<unknown>;
  leaveSession?(sessionId: string): Promise<void>;
  getSessionsSummary?(sessionIds: readonly string[]): Promise<SessionCollabSummaries>;
  removeCollaborator(sessionId: string, personId: string): Promise<void>;
  setMode(sessionId: string, mode: SessionCollabState['mode']): Promise<SessionCollabState>;
}
/** Supplied by the account-scoped shell adapter for PSB and the discussion IPC. */
export const SessionCollabClientContext = createContext<SessionCollabClient | null>(null);

export type SessionCollabErrorCode = 'unauthorized' | 'forbidden' | 'not_found' | 'unavailable';

function readCollabErrorCode(error: unknown): SessionCollabErrorCode {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  switch (/\bPSB_COLLAB_(UNAUTHORIZED|FORBIDDEN|NOT_FOUND|UNAVAILABLE)\b/.exec(message)?.[1]) {
    case 'UNAUTHORIZED': return 'unauthorized';
    case 'FORBIDDEN': return 'forbidden';
    case 'NOT_FOUND': return 'not_found';
    default: return 'unavailable';
  }
}

/** Popovers and dialogs mount per session and read authoritative state on each open. */
export function useCollabRead<T>(load: () => Promise<T>) {
  const [value, setValue] = useState<T>();
  const [errorCode, setErrorCode] = useState<SessionCollabErrorCode>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setValue(undefined);
    setErrorCode(undefined);
    void load().then(
      result => { if (current) setValue(result); },
      error => { if (current) setErrorCode(readCollabErrorCode(error)); },
    );
    return () => { current = false; };
  }, [load, attempt]);
  return { value, setValue, errorCode, failed: errorCode !== undefined, retry: () => setAttempt(count => count + 1) };
}

export function useSessionCollabState(client: SessionCollabClient, sessionId: string) {
  return useCollabRead(useCallback(() => client.getSession(sessionId), [client, sessionId]));
}

export function useCollabAction() {
  const [busy, setBusy] = useState(false);
  const [errorCode, setErrorCode] = useState<SessionCollabErrorCode>();
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function run<T>(request: () => Promise<T>, success?: (result: T) => void) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setErrorCode(undefined);
    try {
      const result = await request();
      if (mounted.current) success?.(result);
    } catch (error) {
      if (mounted.current) setErrorCode(readCollabErrorCode(error));
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return { run, busy, errorCode, failed: errorCode !== undefined, locked };
}
