/**
 * The schedule system with its store in an external database for real, each when a server is given (the database
 * system's live settings: `DATABASE_TEST_POSTGRES_URL`, and `DATABASE_TEST_SQLSERVER` as `host:port:user:password`;
 * Docker runs both); skipped otherwise. Per server, in a fresh schema: the store migrates, a schedule is queued and
 * fires once at its time through the work queue in that database, an older `schedule.db` is brought in, and the
 * schema is dropped afterwards.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from '@ayepi/env';
import { QualifiedName, type ExternalEngine, type KindFnWire } from '@fnloom/core';
import { TEST_USER, testHub } from '@fnloom/sdk/testing';
import BetterSqlite3 from 'better-sqlite3';
import { sql } from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { schedule } from '../shared/index.ts';
import { scheduleEnv } from './env.ts';
import { createScheduleImpl } from './impl.ts';
import { importScheduleDb } from './import.ts';
import { ScheduleRow, scheduleMigrations, type ScheduleStore } from './store.ts';
import { Timer, type Clock, type ScheduleCtx } from './timer.ts';

const live = env({
  DATABASE_TEST_POSTGRES_URL: z.string().min(1).optional(),
  DATABASE_TEST_SQLSERVER: z.string().regex(/^[^:]+:\d+:[^:]+:.+$/).optional(),
}).parse();

interface Target {
  readonly engine: ExternalEngine;
  readonly connection: string;
}

const targets: Target[] = [];
if (live.DATABASE_TEST_POSTGRES_URL !== undefined) { targets.push({ engine: 'postgres', connection: live.DATABASE_TEST_POSTGRES_URL }); }
if (live.DATABASE_TEST_SQLSERVER !== undefined) {
  const [host = '', port = '1433', user = '', ...rest] = live.DATABASE_TEST_SQLSERVER.split(':');
  targets.push({ engine: 'sqlserver', connection: `sqlserver://${encodeURIComponent(user)}:${encodeURIComponent(rest.join(':'))}@${host}:${port}/master?encrypt=false&trustServerCertificate=true` });
}

const HOUR = 3_600_000;
/** Monday 30 November 2026, 09:00 in New York (EST, UTC-5). */
const MON_9 = Date.UTC(2026, 10, 30, 14, 0);
const FN = QualifiedName.parse('schedule/orders_report');
const TARGET = QualifiedName.parse('demo/orders_report');
const TABLES = ['schedules', 'firings', 'schedule_imports', 'work_queue', 'work_queue_dead', 'work_kv', '_store_columns', '_store_vectors', '_store_migrations', '_store_migrations_lock', '_store_checksums'];

/** A clock the test moves. */
class FakeClock implements Clock {
  t: number;
  constructor(t: number) { this.t = t; }
  now(): number { return this.t; }
}

const LISTED: KindFnWire = {
  fn: FN, kind: QualifiedName.parse('schedule/schedule'), owner: TEST_USER.id, title: 'Orders report', version: 1, removed: false, updatedAt: MON_9 - 48 * HOUR,
  payload: { fn: TARGET, when: { dayOfWeek: [1], times: ['09:00'] }, zone: 'America/New_York', args: { kind: 'new', type: { name: 'obj', props: {} }, value: {} } },
};

/** Drop the test's schema and everything in it. */
async function dropSchema(store: ScheduleStore, engine: ExternalEngine, schema: string): Promise<void> {
  if (engine === 'postgres') {
    await sql`drop schema ${sql.id(schema)} cascade`.execute(store);
    return;
  }
  for (const table of TABLES) { await sql`drop table if exists ${sql.table(`${schema}.${table}`)}`.execute(store); }
  await sql`drop schema ${sql.id(schema)}`.execute(store);
}

describe.skipIf(targets.length === 0)('schedule with its store in an external database', () => {
  for (const target of targets) {
    it(`${target.engine}: migrates, fires a schedule once at its time, and brings in an older schedule.db`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'schedule-live-'));
      const schema = `harness_schedule_${randomBytes(4).toString('hex')}`;
      const clock = new FakeClock(MON_9 - 2 * HOUR);
      const settings = { ...scheduleEnv.parse(), SCHEDULE_DB: join(dir, 'schedule.db'), SCHEDULE_POLL: 20 };
      const timer = new Timer({ settings, clock });
      const impl = createScheduleImpl({ settings, timer, clock });
      let ctx: ScheduleCtx | undefined;
      const kit = await testHub(schedule, { ...impl, lifecycle: { ...impl.lifecycle, started: (c) => { ctx = c; return Promise.resolve(); } } }, {
        config: {}, serve: { store: { migrations: scheduleMigrations } }, hub: { store: { placement: 'external', engine: target.engine, connection: target.connection, schema } },
      });
      const started = (): ScheduleCtx => {
        if (ctx === undefined) { throw new Error('not started'); }
        return ctx;
      };
      const store = started().store;
      try {
        expect(kit.hub.storeStatuses.at(-1)).toMatchObject({ state: 'ready', engine: target.engine });
        kit.hub.kindFns = [LISTED];
        kit.hub.onCall = () => Promise.resolve({ status: 'done', result: 'ok' });
        await timer.start(started());
        expect((await timer.store.schedule(FN))?.plannedAt).toBe(MON_9);
        clock.t = MON_9 + 5_000;
        await vi.waitFor(() => { expect(kit.hub.starts).toHaveLength(1); }, { timeout: 10_000 });
        expect(kit.hub.starts[0]).toMatchObject({ key: `schedule:${FN}@${String(MON_9)}` });

        // an older file with one more schedule comes in, and the rows read back as written
        const old = new BetterSqlite3(settings.SCHEDULE_DB);
        old.exec('CREATE TABLE schedules (fn TEXT PRIMARY KEY, value TEXT NOT NULL)');
        const other = ScheduleRow.parse({ fn: 'schedule/other', owner: TEST_USER.id, version: 2, lastAt: MON_9 - HOUR, count: 5 });
        old.prepare('INSERT INTO schedules (fn, value) VALUES (?, ?)').run(other.fn, JSON.stringify(other));
        old.close();
        const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        expect(await importScheduleDb(store, settings.SCHEDULE_DB, { now: clock.now(), log })).toMatchObject({ imported: true, schedules: 1 });
        expect(await timer.store.schedule('schedule/other')).toEqual(other);
      } finally {
        await timer.stop();
        await dropSchema(store, target.engine, schema).catch(() => undefined);
        await kit.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
