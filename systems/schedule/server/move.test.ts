/**
 * The schedule timer across a move of its store. The timer takes `ctx.store` once, in `started`, and builds its work
 * queue on it; a move closes the store's connection and opens another on the new side, and `started` doesn't run
 * again. `ctx.store` forwards each statement to whatever connection is open (waiting while the store moves), so the
 * timer's queue goes on: a firing planned before the move to the hub starts after it, from the hub's file.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InstanceName, QualifiedName, SystemName, type InstanceRef, type Json, type KindFnWire } from '@fnloom/core';
import { movingStores } from '@fnloom/hub/stores/testing';
import type { RunningSystem } from '@fnloom/sdk/server';
import { FakeHub } from '@fnloom/sdk/server/testing';
import { TEST_USER } from '@fnloom/sdk/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { schedule } from '../shared/index.ts';
import { scheduleEnv } from './env.ts';
import { createScheduleImpl } from './impl.ts';
import { scheduleMigrations } from './store.ts';
import { Timer, type Clock } from './timer.ts';

const HOUR = 3_600_000;
/** Monday 30 November 2026, 09:00 in New York (EST, UTC-5). */
const MON_9 = Date.UTC(2026, 10, 30, 14, 0);
const TARGET = QualifiedName.parse('demo/orders_report');
const TARGET_ARGS = { name: 'obj', props: { day: { type: { name: 'text' } } } };
const REF: InstanceRef = { system: SystemName.parse('schedule'), instance: InstanceName.parse('main') };

/** A clock the test moves. */
class FakeClock implements Clock {
  t: number;
  constructor(t: number) { this.t = t; }
  now(): number { return this.t; }
  set(t: number): void { this.t = t; }
}

/** Mondays at 9:00 New York time, calling the target with the firing's day. */
const body: Json = {
  fn: TARGET, when: { dayOfWeek: [1], times: ['09:00'] }, zone: 'America/New_York',
  args: { kind: 'new', type: TARGET_ARGS, value: { day: { kind: 'get', path: [{ prop: 'fire' }, { prop: 'day' }] } } },
};

const Count = z.object({ n: z.coerce.number() });

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) { await step(); }
  cleanup = [];
});

describe('the schedule timer across a move of its store', () => {
  it('keeps its queue: a firing planned with the system starts after the store moved to the hub', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'schedule-move-'));
    const clock = new FakeClock(MON_9 - 2 * HOUR);
    const settings = { ...scheduleEnv.parse(), SCHEDULE_DB: join(dir, 'timer.db'), SCHEDULE_POLL: 10, SCHEDULE_RETRY: 50 };
    const timer = new Timer({ settings, clock });
    const rig = movingStores({ dir: join(dir, 'hub-stores'), ref: REF, store: schedule.defs.store, dataDir: join(dir, 'state', 'data') });
    const hub = new FakeHub({ config: {} });
    rig.attach(hub);
    cleanup.push(async () => { await timer.stop(); await rig.host.closeAll(); rmSync(dir, { recursive: true, force: true }); });
    const running: RunningSystem<'schedule'> = await hub.host().start(schedule, createScheduleImpl({ settings, timer }), {
      version: '0.0.0-test', hub: 'ws://hub.test/link', state: join(dir, 'state'), store: { migrations: scheduleMigrations },
    });
    cleanup.push(() => running.stop());
    await running.ready();
    hub.onCall = (call) => Promise.resolve(call.fn === 'hub/fns_get'
      ? { status: 'done', result: { fn: TARGET, kind: 'native', description: 'Orders of a day.', version: 1, available: true, args: TARGET_ARGS, returns: TARGET_ARGS } }
      : { status: 'done', result: {} });
    const listed: KindFnWire = { fn: QualifiedName.parse('schedule/orders_report'), kind: QualifiedName.parse('schedule/schedule'), owner: TEST_USER.id, title: 'Orders report', version: 1, payload: body, removed: false, updatedAt: clock.now() };
    hub.kindFns = [listed];
    await hub.peer().call('event', { type: 'fns', added: [listed.fn], removed: [], changed: [] });
    await vi.waitFor(async () => { expect((await timer.store.schedule('schedule/orders_report'))?.plannedAt).toBe(MON_9); });

    await rig.move({ placement: 'hub' });
    expect(rig.record().store?.placement).toEqual({ placement: 'hub' });
    // the timer's tables are in the hub's file now
    const there = await rig.host.run(REF, { sql: 'select count(*) as n from schedules', params: [] });
    expect(Count.parse(there.rows[0]).n).toBe(1);

    // the queue the timer built in `started`, on the store it kept, still delivers the firing
    clock.set(MON_9 + 5_000);
    await vi.waitFor(() => { expect(hub.starts).toHaveLength(1); }, { timeout: 10_000 });
    expect(hub.starts[0]?.key).toBe(`schedule:schedule/orders_report@${String(MON_9)}`);
    expect((await timer.store.schedule('schedule/orders_report'))?.plannedAt).toBe(MON_9 + 7 * 24 * HOUR);
  });
});
