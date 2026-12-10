export const CONFIRM_DIALOG_DISMISS_KEY_GUARD_MS = 300;

export const CONFIRM_DIALOG_DISMISS_KEY_RECENCY_MS = 500;

const DISMISS_KEYS: ReadonlySet<string> = new Set(['Enter', 'Escape']);

const settledListeners = new Set<() => void>();

let openDialogs = 0;
let lastDialogKey: { key: string; at: number } | null = null;
let suppressed: { key: string; until: number } | null = null;

export function isConfirmDialogDismissKey(key: string): boolean {
  return DISMISS_KEYS.has(key);
}

export function noteConfirmDialogOpened(): void {
  openDialogs += 1;
  suppressed = null;
  lastDialogKey = null;
}

export function noteConfirmDialogDismissKey(key: string, now = Date.now()): void {
  if (!DISMISS_KEYS.has(key)) return;
  lastDialogKey = { key, at: now };
}

export function noteConfirmDialogSettled(now = Date.now()): void {
  openDialogs = Math.max(0, openDialogs - 1);
  const recentKey =
    lastDialogKey && now - lastDialogKey.at <= CONFIRM_DIALOG_DISMISS_KEY_RECENCY_MS
      ? lastDialogKey.key
      : null;
  lastDialogKey = null;
  suppressed = recentKey ? { key: recentKey, until: now + CONFIRM_DIALOG_DISMISS_KEY_GUARD_MS } : null;
  if (openDialogs !== 0) return;
  for (const listener of [...settledListeners]) {
    try {
      listener();
    } catch {
    }
  }
}

export function isConfirmDialogOpen(): boolean {
  return openDialogs > 0;
}

export function subscribeConfirmDialogSettled(listener: () => void): () => void {
  settledListeners.add(listener);
  return () => {
    settledListeners.delete(listener);
  };
}

export function shouldSwallowOutsideConfirmDialogKey(
  event: Pick<KeyboardEvent, 'key' | 'isComposing'> & { keyCode?: number },
  now = Date.now(),
): boolean {
  if (!DISMISS_KEYS.has(event.key)) return false;
  if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) return false;
  if (openDialogs > 0) return true;
  if (!suppressed) return false;
  if (now > suppressed.until) {
    suppressed = null;
    return false;
  }
  if (suppressed.key !== event.key) return false;
  suppressed = null;
  return true;
}

export function resetConfirmDialogKeyboardGuardState(): void {
  openDialogs = 0;
  lastDialogKey = null;
  suppressed = null;
}

export function __resetConfirmDialogKeyboardGuardForTests(): void {
  resetConfirmDialogKeyboardGuardState();
  settledListeners.clear();
}
