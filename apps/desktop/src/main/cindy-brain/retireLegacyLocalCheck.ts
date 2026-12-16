import { rmSync } from 'node:fs';
import type { Schedule, Scheduler } from '@cindy/maker-scheduler';
import { readAtomicFileSync } from '../utils/atomicWriteFile.js';

const eventName = 'local_check.pending';
const legacyName = 'Meka 自动本地初检';

function matchesLegacySchedule(schedule: Schedule, scheduleId: string | undefined): boolean {
  const trigger = schedule.webhookTrigger;
  const source = trigger?.source;
  return schedule.id === scheduleId || schedule.name === legacyName ||
    ('eventTrigger' in schedule && schedule.eventTrigger === eventName) ||
    trigger?.events?.includes(eventName) === true ||
    (source?.preset === 'plugin' && source.sources.some(rule => rule.events?.includes(eventName)));
}

export function createLegacyLocalCheckRetirement() {
  const running = new WeakMap<Scheduler, Map<string, Promise<void>>>();
  return function retire(scheduler: Scheduler, file: string, current: () => boolean): Promise<void> {
    if (!current()) return Promise.resolve();
    const byFile = running.get(scheduler) ?? new Map<string, Promise<void>>();
    running.set(scheduler, byFile);
    const pending = byFile.get(file);
    if (pending) return pending;
    const work = Promise.resolve().then(async () => {
      if (!current()) return false;
      const raw = readAtomicFileSync(file, { repair: false });
      let scheduleId: string | undefined;
      if (raw) {
        try {
          const record: unknown = JSON.parse(raw);
          if (record && typeof record === 'object' && 'scheduleId' in record && typeof record.scheduleId === 'string') {
            scheduleId = record.scheduleId;
          }
        } catch {}
      }
      const schedules = await scheduler.list();
      let failed = false;
      for (const schedule of schedules) {
        if (!current()) return false;
        if (!matchesLegacySchedule(schedule, scheduleId)) continue;
        try { await scheduler.delete(schedule.id); }
        catch { failed = true; }
      }
      if (failed || !current()) return false;
      if (raw !== null) {
        rmSync(file + '.bak', { force: true });
        rmSync(file, { force: true });
      }
      return true;
    }).catch(() => false).then(done => {
      if (!done) byFile.delete(file);
    });
    byFile.set(file, work);
    return work;
  };
}
