import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Schedule, Scheduler } from '@cindy/maker-scheduler';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLegacyLocalCheckRetirement } from '../retireLegacyLocalCheck.js';

let directory: string;
let file: string;

beforeEach(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), 'retired-local-check-'));
  file = path.join(directory, 'local_check.json');
});

afterEach(() => rmSync(directory, { force: true, recursive: true }));

function fixture(schedules: Array<Partial<Schedule> & { eventTrigger?: string }> = []) {
  const list = vi.fn(async () => schedules as Schedule[]);
  const deleteSchedule = vi.fn(async (_id: string) => {});
  const scheduler = { list, delete: deleteSchedule } as unknown as Scheduler;
  return { list, deleteSchedule, scheduler, retire: createLegacyLocalCheckRetirement() };
}

it('checks one clean schedule store without writing or rescanning', async () => {
  const { list, deleteSchedule, scheduler, retire } = fixture();
  await retire(scheduler, file, () => true);
  await retire(scheduler, file, () => true);
  expect(list).toHaveBeenCalledOnce();
  expect(deleteSchedule).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

it('removes the bound schedule and legacy triggers once and leaves unrelated schedules intact', async () => {
  writeFileSync(file + '.bak', JSON.stringify({ scheduleId: 'bound' }));
  const { list, deleteSchedule, scheduler, retire } = fixture([
    { id: 'bound', name: 'Renamed' },
    { id: 'named', name: 'Meka 自动本地初检' },
    { id: 'event', eventTrigger: 'local_check.pending' },
    { id: 'webhook', webhookTrigger: { endpointId: 'test', events: [], maxRuns: 1,
      source: { preset: 'plugin', sources: [{ plugin: 'workspace', events: ['local_check.pending'] }] } } },
    { id: 'retained', name: 'Keep', eventTrigger: 'unrelated.pending' },
  ]);
  await Promise.all([retire(scheduler, file, () => true), retire(scheduler, file, () => true)]);
  expect(list).toHaveBeenCalledOnce();
  expect(deleteSchedule.mock.calls.flat()).toEqual(['bound', 'named', 'event', 'webhook']);
  expect(existsSync(file + '.bak')).toBe(false);
});

it('retains the record for retry after a storage failure or an account change', async () => {
  writeFileSync(file, JSON.stringify({ scheduleId: 'bound' }));
  const { list, deleteSchedule, scheduler, retire } = fixture([{ id: 'bound' }]);
  let active = true;
  list.mockImplementationOnce(async () => {
    active = false;
    return [{ id: 'bound' } as Schedule];
  });
  await retire(scheduler, file, () => active);
  expect(deleteSchedule).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(true);
  deleteSchedule.mockRejectedValueOnce(new Error('Storage unavailable'));
  await retire(scheduler, file, () => true);
  expect(existsSync(file)).toBe(true);
  await retire(scheduler, file, () => true);
  expect(deleteSchedule).toHaveBeenCalledTimes(2);
  expect(existsSync(file)).toBe(false);
});
