import { useCallback, useSyncExternalStore } from 'react';

export type CollabViewLayout = 'single' | 'dual';

type ViewPrefs = { layout: CollabViewLayout; splitRatio: number };
const defaults: ViewPrefs = { layout: 'single', splitRatio: 0.62 };
const keyPrefix = 'cindy.collab-view:';
const values = new Map<string, ViewPrefs>();
const listeners = new Set<() => void>();
const preferenceKey = (sessionId?: string) => keyPrefix + JSON.stringify(sessionId ?? null);

function read(key: string): ViewPrefs {
  const cached = values.get(key);
  if (cached) return cached;
  let value = defaults;
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null') as Partial<ViewPrefs> | null;
    if (saved) value = {
      layout: saved.layout === 'dual' ? 'dual' : 'single',
      splitRatio: typeof saved.splitRatio === 'number' && Number.isFinite(saved.splitRatio)
        ? Math.max(0, Math.min(1, saved.splitRatio)) : defaults.splitRatio,
    };
  } catch { /* Keep preferences available when storage is disabled. */ }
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

function update(key: string, patch: Partial<ViewPrefs>) {
  const previous = read(key);
  const next = { ...previous, ...patch };
  if (next.layout === previous.layout && next.splitRatio === previous.splitRatio) return;
  values.set(key, next);
  try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* Retain the in-memory preference. */ }
  for (const listener of listeners) listener();
}

export function useCollabViewPrefs(sessionId?: string) {
  const key = preferenceKey(sessionId);
  const prefs = useSyncExternalStore(subscribe, () => read(key), () => defaults);
  const setLayout = useCallback((layout: CollabViewLayout) => update(key, { layout }), [key]);
  const setSplitRatio = useCallback((splitRatio: number) => {
    if (Number.isFinite(splitRatio)) update(key, { splitRatio: Math.max(0, Math.min(1, splitRatio)) });
  }, [key]);
  return { ...prefs, setLayout, setSplitRatio };
}

export function resetCollabViewLayout(sessionId: string) {
  update(preferenceKey(sessionId), { layout: 'single' });
}
