export function isFatalCrashReason(reason: string): boolean {
  if (reason === 'uncaughtException') return true;
  if (reason.startsWith('render-process-gone:')) return true;
  return false;
}
