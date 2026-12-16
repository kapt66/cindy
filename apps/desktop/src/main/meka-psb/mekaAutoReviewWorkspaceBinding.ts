interface MekaAutoReviewWorkspaceBinding {
  readonly ownerScope: string;
  readonly remoteHostId: string;
  readonly signal: AbortSignal;
}

const bindings = new Map<string, MekaAutoReviewWorkspaceBinding>();

export function bindMekaAutoReviewWorkspace(sessionId: string, binding: MekaAutoReviewWorkspaceBinding): () => void {
  binding.signal.throwIfAborted();
  if (bindings.has(sessionId)) throw new Error('Automation session already has a PSB workspace');
  const lifetime = new AbortController();
  const current = { ...binding, signal: AbortSignal.any([binding.signal, lifetime.signal]) };
  bindings.set(sessionId, current);
  return () => {
    if (bindings.get(sessionId) === current) bindings.delete(sessionId);
    lifetime.abort();
  };
}

export function findMekaAutoReviewWorkspaceBinding(sessionId: string): MekaAutoReviewWorkspaceBinding | undefined {
  return bindings.get(sessionId);
}
