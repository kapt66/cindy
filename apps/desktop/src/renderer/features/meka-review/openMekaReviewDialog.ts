export interface OpenMekaReviewDialogPayload {
  sessionId: string | null;
  deviceId?: string | null;
}

const listeners = new Set<(payload: OpenMekaReviewDialogPayload) => void>();

export function openMekaReviewDialog(payload: OpenMekaReviewDialogPayload): void {
  for (const listener of listeners) listener(payload);
}

export function subscribeOpenMekaReviewDialog(listener: (payload: OpenMekaReviewDialogPayload) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
