const listeners = new Set<(sessionId: string) => void>();
type SessionStopper = (sessionId: string, stillOwned: () => boolean) => Promise<void>;
let stopSession: SessionStopper | undefined;

export function setAgentInputSessionStopper(stop: SessionStopper): void {
  stopSession = stop;
}

export function stopAgentInputSession(sessionId: string, stillOwned: () => boolean): Promise<void> | undefined {
  return stopSession?.(sessionId, stillOwned);
}

export function onAgentInputSessionStopped(listener: (sessionId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyAgentInputSessionStopped(sessionId: string): void {
  for (const listener of listeners) listener(sessionId);
}
