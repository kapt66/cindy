import type { MekaReviewSubmitPrefill, MekaReviewUpdateTarget } from '../../../shared/meka-review-submit';

export interface OpenMekaReviewDialogPayload {
  sessionId: string | null;
  deviceId?: string | null;
  updateTarget?: MekaReviewUpdateTarget;
  prefill?: MekaReviewSubmitPrefill;
}

export interface OpenMekaReviewDiagnosticsPayload extends OpenMekaReviewDialogPayload {
  returnFocus?: () => void;
}

const listeners = new Set<(payload: OpenMekaReviewDialogPayload) => void>();
const diagnosticsListeners = new Set<(payload: OpenMekaReviewDiagnosticsPayload) => void>();

export function openMekaReviewDialog(payload: OpenMekaReviewDialogPayload): void {
  for (const listener of listeners) listener(payload);
}

export function subscribeOpenMekaReviewDialog(listener: (payload: OpenMekaReviewDialogPayload) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function openMekaReviewDiagnostics(payload: OpenMekaReviewDiagnosticsPayload): void {
  for (const listener of diagnosticsListeners) listener(payload);
}

export function subscribeOpenMekaReviewDiagnostics(listener: (payload: OpenMekaReviewDiagnosticsPayload) => void): () => void {
  diagnosticsListeners.add(listener);
  return () => { diagnosticsListeners.delete(listener); };
}
