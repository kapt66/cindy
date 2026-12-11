import { useCallback, useSyncExternalStore } from 'react';
import { getDataOwnerGeneration, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { readSessionDiscussionMode, type CollabAccessMode, type SessionDiscussionMode } from '../../../shared/sessionDiscussionMode';

export type CollabViewLayout = 'single' | 'dual';

type ViewPrefs = { layout: CollabViewLayout; splitRatio: number; singleMode?: SessionDiscussionMode };
const defaults: ViewPrefs = { layout: 'single', splitRatio: 0.62 };
const keyPrefix = 'cindy.collab-view:';
const values = new Map<string, ViewPrefs>();
const listeners = new Set<() => void>();
function preferenceKey(accountId: string | null, sessionId?: string): string {
  return keyPrefix + JSON.stringify(accountId ? [accountId, sessionId ?? null] : sessionId ?? null);
}

function read(key: string, legacyKey: string): ViewPrefs {
  const cached = values.get(key);
  if (cached) return cached;
  let value = defaults;
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? window.localStorage.getItem(legacyKey) ?? 'null') as Partial<ViewPrefs> | null;
    if (saved) value = {
      singleMode: readSessionDiscussionMode(saved.singleMode),
      layout: saved.layout === 'dual' ? 'dual' : 'single',
      splitRatio: typeof saved.splitRatio === 'number' && Number.isFinite(saved.splitRatio)
        ? Math.max(0, Math.min(1, saved.splitRatio)) : defaults.splitRatio,
    };
  } catch { }
  values.set(key, value);
  return value;
}

function onStorage(event: StorageEvent) {
  if (event.key === null) values.clear();
  else if (event.key.startsWith(keyPrefix)) values.delete(event.key);
  else return;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

function update(key: string, legacyKey: string, patch: Partial<ViewPrefs>) {
  const previous = read(key, legacyKey);
  const next = { ...previous, ...patch };
  if (next.layout === previous.layout && next.splitRatio === previous.splitRatio && next.singleMode === previous.singleMode) return;
  values.set(key, next);
  try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { }
  for (const listener of listeners) listener();
}

export function useCollabViewPrefs(sessionId?: string) {
  const { dataOwnerId } = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const key = preferenceKey(dataOwnerId, sessionId);
  const legacyKey = preferenceKey(null, sessionId);
  const prefs = useSyncExternalStore(subscribe, () => read(key, legacyKey), () => defaults);
  const setLayout = useCallback((layout: CollabViewLayout) => update(key, legacyKey, { layout }), [key, legacyKey]);
  const setSplitRatio = useCallback((splitRatio: number) => {
    if (Number.isFinite(splitRatio)) update(key, legacyKey, { splitRatio: Math.max(0, Math.min(1, splitRatio)) });
  }, [key, legacyKey]);
  const setSingleMode = useCallback((singleMode: SessionDiscussionMode) => update(key, legacyKey, { singleMode }), [key, legacyKey]);
  return { ...prefs, setLayout, setSplitRatio, setSingleMode };
}

export function resetCollabViewLayout(sessionId: string) {
  update(preferenceKey(getDataOwnerGeneration().dataOwnerId, sessionId), preferenceKey(null, sessionId), { layout: 'single', singleMode: undefined });
}

export function supportsLocalCollabView(accessMode: CollabAccessMode | undefined, legacy?: boolean): boolean {
  return !legacy && (accessMode === 'free' || accessMode === 'exclusive');
}

export function resolveCollabSingleMode<Mode extends SessionDiscussionMode | 'legacy' | undefined>(
  hostMode: Mode, singleMode: SessionDiscussionMode | undefined, localView: boolean, isGuest: boolean,
): Mode | SessionDiscussionMode {
  if (!localView || hostMode === 'legacy') return hostMode;
  return singleMode ?? (isGuest ? 'group' : 'agent');
}
