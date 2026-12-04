/**
 * Bringing an older version's `schedule.db` into the store, with the store with the system and on the hub: the old
 * file is made as that version made it (its own tables, and `@ayepi/sqlite`'s work queue with a firing due, a wait
 * for approval and an item a worker held when it stopped). On the first start its schedules, firings, pending queue
 * items and live work keys are in the store and the file is renamed `schedule.db.imported`; the schedule then fires
 * once at its time. A copy that already went in is never brought in twice, and a start with no old file does nothing.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqliteBackend } from '@ayepi/sqlite';
import { createWork, defineWork } from '@ayepi/work';
import { QualifiedName, type KindFnWire } from '@fnloom/core';
import { workTables } from '@fnloom/sdk/server';
import { TEST_USER, testHub } from '@fnloom/sdk/testing';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { schedule } from '../shared/index.ts';
import { scheduleEnv } from './env.ts';
import { createScheduleImpl } from './impl.ts';
import { importScheduleDb } from './import.ts';
import { PLACEMENTS, storePlacement } from './placements.ts';
import { FiringRow, ScheduleRow, type ScheduleStore } from './store.ts';
import { Timer, type Clock, type ScheduleCtx } from './timer.ts';

const HOUR = 3_600_000;
/** Monday 30 November 2026, 09:00 in New York (EST, UTC-5). */
const MON_9 = Date.UTC(2026, 10, 30, 14, 0);
const START = MON_9 - 2 * HOUR;
const FN = QualifiedName.parse('schedule/orders_report');
const TARGET = QualifiedName.parse('demo/orders_report');

/** A clock the test moves. */
class FakeClock implements Clock {
  t: number;
  constructor(t: number) { this.t = t; }
  now(): number { return this.t; }
}

/** The schedule as `kindFns` lists it: Mondays at 9:00 in New York, fixed args. */
const LISTED: KindFnWire = {
  fn: FN, kind: QualifiedName.parse('schedule/schedule'), owner: TEST_USER.id, title: 'Orders report', version: 1, removed: false, updatedAt: START - 24 * HOUR,
  payload: { fn: TARGET, when: { dayOfWeek: [1], times: ['09:00'] }, zone: 'America/New_York', args: { kind: 'new', type: { name: 'obj', props: {} }, value: {} } },
};

/** What the older version knew of the schedule: it ran last week, three times in all, and queued Monday's firing. */
const OLD_SCHEDULE = ScheduleRow.parse({ fn: FN, owner: TEST_USER.id, version: 1, lastAt: MON_9 - 7 * 24 * HOUR, plannedAt: MON_9, count: 3 });
/** Last week's firing, settled and told. */
const OLD_FIRING = FiringRow.parse({
  id: `${FN}@${String(MON_9 - 7 * 24 * HOUR)}`, fn: FN, owner: TEST_USER.id, at: MON_9 - 7 * 24 * HOUR, status: 'ran', missed: 0, byPerson: false, told: true, created: START - HOUR,
  value: { schedule: FN, version: 1, at: MON_9 - 7 * 24 * HOUR, key: '2026-11-23T09:00', manual: false, status: 'ran', notified: true },
});
/** When the item the old version's worker held became visible: after the new start's clock, so it waits in the queue. */
const HELD_AT = MON_9 - HOUR;

/**
 * The file an older version left: its tables as it made them, and its `@ayepi/sqlite` queue (prefix `work_`) with
 * Monday's `due` item, an `expire` wait, and a `due` a worker had leased when it stopped.
 */
async function makeOldFile(file: string): Promise<void> {
  const db = new BetterSqlite3(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS schedules (fn TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS firings (
      id TEXT PRIMARY KEY, fn TEXT NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL,
      run TEXT, created INTEGER NOT NULL, value TEXT NOT NULL
    );
  `);
  db.prepare('INSERT INTO schedules (fn, value) VALUES (?, ?)').run(FN, JSON.stringify(OLD_SCHEDULE));
  db.prepare('INSERT INTO firings (id, fn, owner, at, status, run, created, value) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)')
    .run(OLD_FIRING.id, OLD_FIRING.fn, OLD_FIRING.owner, OLD_FIRING.at, OLD_FIRING.status, OLD_FIRING.created, JSON.stringify(OLD_FIRING));
  let now = START;
  const backend = sqliteBackend(db, { prefix: 'work_', now: () => now, pubsub: { poll: false } });
  const due = defineWork('due', (_input: { fn: string; at: number }, ctx) => ctx.void());
  const expire = defineWork('expire', (_input: { id: string }, ctx) => ctx.void());
  const work = createWork({ work: [due, expire] as const, ...backend, now: () => now, autoStart: false });
  work.enqueue(due({ fn: FN, at: MON_9 }), { runAt: MON_9 });
  work.enqueue(expire({ id: OLD_FIRING.id }), { runAt: MON_9 + HOUR });
  work.enqueue(due({ fn: 'schedule/gone', at: HELD_AT }), { runAt: HELD_AT });
  await vi.waitFor(() => { expect(backend.queue.size()).toBe(3); });
  // a worker held the last one when the old version stopped
  now = HELD_AT;
  expect(backend.queue.pop(1, 60_000).map((item) => item.attempt)).toEqual([1]);
  await work.stop();
  backend.pubsub.close();
  db.close();
}

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) { await step(); }
  cleanup = [];
});

/** The system served on `dir` with the old file at `file`; the timer starts once the test has listed the schedule. */
async function served(placement: (typeof PLACEMENTS)[number], dir: string, file: string) {
  const clock = new FakeClock(START);
  const settings = { ...scheduleEnv.parse(), SCHEDULE_DB: file, SCHEDULE_POLL: 10, SCHEDULE_RETRY: 50 };
  const timer = new Timer({ settings, clock });
  const impl = createScheduleImpl({ settings, timer, clock });
  let ctx: ScheduleCtx | undefined;
  const where = storePlacement(placement, dir);
  // the timer starts once the schedule is listed, as the hub would list it at its first start
  const kit = await testHub(schedule, { ...impl, lifecycle: { ...impl.lifecycle, started: (c) => { ctx = c; return Promise.resolve(); } } }, { ...where.options, config: {} });
  cleanup.push(async () => { await kit.stop(); await timer.stop(); await where.close(); rmSync(dir, { recursive: true, force: true }); });
  kit.hub.kindFns = [LISTED];
  kit.hub.onCall = (call) => Promise.resolve(call.fn === 'hub/fns_get'
    ? { status: 'done', result: { fn: TARGET, kind: 'native', description: 'Orders.', version: 1, available: true, args: { name: 'obj', props: {} }, returns: { name: 'text' } } }
    : { status: 'done', result: 'ok' });
  const started = (): ScheduleCtx => {
    if (ctx === undefined) { throw new Error('not started'); }
    return ctx;
  };
  await timer.start(started());
  const store: ScheduleStore = started().store;
  return { kit, clock, timer, store, ctx: started() };
}

/** The queue's items as the store holds them, oldest first. */
async function queued(store: ScheduleStore): Promise<Array<{ type: string; attempt: number; visible_at: number }>> {
  const rows = await workTables(store).selectFrom('work_queue').select(['body', 'attempt', 'visible_at']).orderBy('id').execute();
  return rows.map((row) => ({ type: Envelope.parse(JSON.parse(row.body)).type, attempt: row.attempt, visible_at: row.visible_at }));
}

/** What the test reads of a work item's body: its work type. */
const Envelope = z.object({ type: z.string() });

describe('an older schedule.db', () => {
  for (const placement of PLACEMENTS) {
    it(`is brought into the store ${placement === 'hub' ? 'on the hub' : 'with the system'} once, then renamed, and the schedule fires at its time`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'schedule-import-'));
      const file = join(dir, 'schedule.db');
      await makeOldFile(file);
      const s = await served(placement, dir, file);
      expect(existsSync(file)).toBe(false);
      expect(existsSync(`${file}.imported`)).toBe(true);
      // the schedule kept its place (last firing, count) and was queued again from it
      expect(await s.timer.store.schedule(FN)).toMatchObject({ lastAt: OLD_SCHEDULE.lastAt, count: 3, plannedAt: MON_9 });
      expect(await s.timer.store.firing(OLD_FIRING.id)).toEqual(OLD_FIRING);
      expect(await s.store.selectFrom('schedule_imports').select('source').execute()).toEqual([{ source: 'schedule.db' }]);
      // the old queue's three items came over (the held one as its next attempt), and Monday's due was queued again
      expect(await queued(s.store)).toEqual([
        { type: 'due', attempt: 0, visible_at: MON_9 },
        { type: 'expire', attempt: 0, visible_at: MON_9 + HOUR },
        { type: 'due', attempt: 1, visible_at: HELD_AT },
        { type: 'due', attempt: 0, visible_at: MON_9 },
      ]);
      // Monday comes: one firing, whichever of its two due items comes first
      s.clock.t = MON_9 + 5_000;
      await vi.waitFor(() => { expect(s.kit.hub.starts).toHaveLength(1); });
      expect(s.kit.hub.starts[0]).toMatchObject({ fn: FN, key: `schedule:${FN}@${String(MON_9)}` });
      await vi.waitFor(async () => { expect((await queued(s.store)).filter((item) => item.visible_at <= MON_9 + 5_000)).toEqual([]); });
      expect(s.kit.hub.starts).toHaveLength(1);

      // a copy that went in already (a start that stopped before the rename) is only renamed
      copyFileSync(`${file}.imported`, file);
      const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      expect(await importScheduleDb(s.store, file, { now: MON_9, log })).toEqual({ imported: false, reason: 'already' });
      expect(existsSync(file)).toBe(false);
      // last week's firing once, and Monday's
      expect((await s.store.selectFrom('firings').select('id').orderBy('at').execute()).map((row) => row.id)).toEqual([OLD_FIRING.id, `${FN}@${String(MON_9)}`]);
      // and with no old file there is nothing to do
      expect(await importScheduleDb(s.store, join(dir, 'missing.db'), { now: MON_9, log })).toEqual({ imported: false, reason: 'none' });
      expect(log.error).not.toHaveBeenCalled();

      // a file that isn't a database fails the copy: logged, left where it is for the next start
      const broken = join(dir, 'broken.db');
      writeFileSync(broken, 'not a database');
      expect(await importScheduleDb(s.store, broken, { now: MON_9, log })).toEqual({ imported: false, reason: 'failed' });
      expect(existsSync(broken)).toBe(true);
      expect(log.error).toHaveBeenCalledOnce();
    });
  }
});
