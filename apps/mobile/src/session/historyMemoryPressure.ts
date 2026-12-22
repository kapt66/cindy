import { readJsHeapSnapshot } from '@/debug/runtimeHealth';

export function createHistoryPressureMonitor(
  release: () => { messageCacheMiBTotal: number; evictedCount: number },
  read = () => readJsHeapSnapshot()?.usedMb,
  now = () => performance.now(),
) {
  let lastCheck = -Infinity;
  let lastRelease = -Infinity;
  let previousHigh = false;
  function releaseIfDue(at: number) {
    if (at - lastRelease < 300_000) return;
    lastRelease = at;
    return release();
  }
  function sample() {
    const at = now();
    if (at - lastCheck < 30_000) return;
    lastCheck = at;
    const used = read() ?? 0;
    const high = Number.isFinite(used) && used >= 1024;
    const pressure = high && (previousHigh || used >= 1536);
    previousHigh = high;
    if (!pressure) return;
    releaseIfDue(at);
  }
  return {
    sample,
    trim() { releaseIfDue(now()); },
    resume() {
      previousHigh = false;
      sample();
    },
  };
}
