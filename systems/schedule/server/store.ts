/**
 * What the timer keeps in the schedule system's store (`ctx.store`, wherever the admin put it: with the system, on the
 * hub, or in Postgres or SQL Server), beside its `@ayepi/work` queue (`storeWorkBackend`, the `work_*` tables): one
 * row per schedule (its version, the last firing instant it handled, the firing queued next, the refusal last told,
 * the last firing that ran for `previous`, how many firings came before, an overlap-queued firing) and one row per
 * recent firing (its status, run, record and whether its owner was told), which maps a settled run back to its firing
 * and counts a person's firings in a day.
 *
 * The firing records themselves are the hub's (`schedule/Firing`, the owner's); these rows are rebuilt from those
 * records and `kindFns` when the store is lost (only firings not yet recorded are lost then).
 *
 * Every method is one step, run one at a time in this process (as the synchronous SQLite file they replace was), so a
 * change made of a read and a write (`updateSchedule`, `updateFiring`) never loses another made meanwhile.
 */
import { migration, t, workMigrations, type Migration } from '@fnloom/sdk/server';
import type { StoreDb, SystemStore } from '@fnloom/sdk';
import { z } from 'zod';
import { ActorId, QualifiedName, RecordId, RunId } from '@fnloom/core';
import { FiringShape, FiringStatus, OccurrenceKey, PreviousFiring } from '../shared/types.ts';

/** A schedule as the timer knows it. */
export const ScheduleRow = z.object({
  fn: QualifiedName,
  owner: ActorId,
  version: z.number().int(),
  /** The latest planned instant handled (fired, missed or skipped), or when the timer first saw it. */
  lastAt: z.number().int(),
  /** The instant of the firing queued next; absent when nothing is queued (paused, or it ends). */
  plannedAt: z.number().int().optional(),
  /** The refusal reason last told, so one reason is told once until a firing runs again. */
  refused: z.string().optional(),
  /** The refusal reason the admins were last told (its owner is gone), kept apart from the owner's so neither is told twice. */
  adminsTold: z.string().optional(),
  /** The last firing that ran or failed, for the args program's `previous`. */
  previous: PreviousFiring.optional(),
  /** Firings that became runs. */
  count: z.number().int().min(0),
  /** A firing waiting for the running one to settle (overlap `queue`). */
  queued: z.object({ at: z.number().int(), key: OccurrenceKey }).optional(),
  /** When its old firing records were last pruned. */
  prunedAt: z.number().int().optional(),
});
export type ScheduleRow = z.infer<typeof ScheduleRow>;

/** Why the schedule's own rules ended a firing's run (rather than the run itself): it shows in its status and summary. */
export const EndReason = z.enum(['replaced', 'expired', 'refused']);
export type EndReason = z.infer<typeof EndReason>;

/** One recent firing as the timer tracks it. */
export const FiringRow = z.object({
  /** `<fn>@<instant>` for a planned firing, `<fn>@run:<run>` for "run now". */
  id: z.string(),
  fn: QualifiedName,
  owner: ActorId,
  at: z.number().int(),
  status: FiringStatus,
  /** The schedule run the firing became. */
  run: RunId.optional(),
  /** Its `schedule/Firing` record. */
  record: RecordId.optional(),
  /** The record's value as last saved. */
  value: FiringShape,
  /** While waiting for approval: when it gives up. */
  until: z.number().int().optional(),
  /** Missed firings found with it (it ran late after them): its notice says so. */
  missed: z.number().int().min(0),
  /** Why the schedule's rules ended its run. */
  reason: EndReason.optional(),
  /** Its person (or the run above it) cancelled it. */
  byPerson: z.boolean(),
  /** Whether telling its owner was decided (sent, or not to be sent). */
  told: z.boolean(),
  created: z.number().int(),
});
export type FiringRow = z.infer<typeof FiringRow>;

/**
 * The timer's tables, as Kysely sees them. `value` is the whole row as JSON (`t.json()`); the other columns are the
 * ones it is looked up by. Times are milliseconds (`bigint`).
 */
export interface ScheduleDb extends StoreDb {
  schedules: { fn: string; value: unknown };
  firings: { id: string; fn: string; owner: string; at: number; status: string; run: string | null; created: number; value: unknown };
  /** Old files already brought into the store (`schedule.db`), so a second start never brings one in twice. */
  schedule_imports: { source: string; at: number };
}

/** The schedule system's store, as its code sees it. */
export type ScheduleStore = SystemStore<ScheduleDb>;

/**
 * The store's migrations, in order: the timer's tables, then the work queue's (`work_queue`, `work_queue_dead`,
 * `work_kv`). Keys are `varchar` (SQL Server can't index longer text); never change one once shipped.
 */
export const scheduleMigrations: readonly Migration[] = [
  migration('001-timer', async (db) => {
    await db.schema.createTable('schedules')
      .addColumn('fn', 'varchar(255)', (c) => c.primaryKey())
      .addColumn('value', t.json(), (c) => c.notNull())
      .execute();
    await db.schema.createTable('firings')
      .addColumn('id', 'varchar(450)', (c) => c.primaryKey())
      .addColumn('fn', 'varchar(255)', (c) => c.notNull())
      .addColumn('owner', 'varchar(128)', (c) => c.notNull())
      .addColumn('at', 'bigint', (c) => c.notNull())
      .addColumn('status', 'varchar(32)', (c) => c.notNull())
      .addColumn('run', 'varchar(128)')
      .addColumn('created', 'bigint', (c) => c.notNull())
      .addColumn('value', t.json(), (c) => c.notNull())
      .execute();
    await db.schema.createIndex('firings_run').on('firings').column('run').execute();
    await db.schema.createIndex('firings_fn').on('firings').columns(['fn', 'status']).execute();
    await db.schema.createIndex('firings_owner').on('firings').columns(['owner', 'created']).execute();
    await db.schema.createTable('schedule_imports')
      .addColumn('source', 'varchar(255)', (c) => c.primaryKey())
      .addColumn('at', 'bigint', (c) => c.notNull())
      .execute();
  }),
  ...workMigrations('002-work'),
];

/** Numbers as engines give them back: Postgres sends `bigint` and counts as text. */
const CountRow = z.object({ n: z.coerce.number() });
const ValueRow = z.object({ value: z.unknown() });
const IdValueRow = z.object({ id: z.string(), value: z.unknown() });

/** The statuses of a firing that is still going. */
const ACTIVE: readonly FiringStatus[] = ['running', 'waiting'];

/** How many rows an update changed, as Kysely reports it. */
const updated = (result: { readonly numUpdatedRows: bigint }): number => Number(result.numUpdatedRows);

/** The timer's tables in the store, one step at a time. */
export class TimerStore {
  readonly db: ScheduleStore;
  #turn: Promise<unknown> = Promise.resolve();

  constructor(db: ScheduleStore) {
    this.db = db;
  }

  /** Run one step after the ones before it. */
  #step<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#turn.then(work, work);
    this.#turn = next.catch(() => undefined);
    return next;
  }

  // ─── schedules ──────────────────────────────────────────────────────────────

  schedule(fn: string): Promise<ScheduleRow | undefined> {
    return this.#step(() => this.#schedule(fn));
  }

  schedules(): Promise<ScheduleRow[]> {
    return this.#step(async () => {
      const rows = await this.db.selectFrom('schedules').select('value').orderBy('fn').execute();
      return rows.map((row) => ScheduleRow.parse(ValueRow.parse(row).value));
    });
  }

  putSchedule(row: ScheduleRow): Promise<ScheduleRow> {
    return this.#step(() => this.#putSchedule(row));
  }

  /** Change a schedule's row; nothing when there is none. */
  updateSchedule(fn: string, change: (row: ScheduleRow) => ScheduleRow): Promise<ScheduleRow | undefined> {
    return this.#step(async () => {
      const row = await this.#schedule(fn);
      return row === undefined ? undefined : this.#putSchedule(change(row));
    });
  }

  removeSchedule(fn: string): Promise<void> {
    return this.#step(async () => { await this.db.deleteFrom('schedules').where('fn', '=', fn).execute(); });
  }

  async #schedule(fn: string): Promise<ScheduleRow | undefined> {
    const row = await this.db.selectFrom('schedules').select('value').where('fn', '=', fn).executeTakeFirst();
    return row === undefined ? undefined : ScheduleRow.parse(ValueRow.parse(row).value);
  }

  async #putSchedule(row: ScheduleRow): Promise<ScheduleRow> {
    const value = ScheduleRow.parse(row);
    const changed = updated(await this.db.updateTable('schedules').set({ value }).where('fn', '=', value.fn).executeTakeFirst());
    if (changed === 0) { await this.db.insertInto('schedules').values({ fn: value.fn, value }).execute(); }
    return value;
  }

  // ─── firings ────────────────────────────────────────────────────────────────

  firing(id: string): Promise<FiringRow | undefined> {
    return this.#step(() => this.#firing(id));
  }

  firingByRun(run: string): Promise<FiringRow | undefined> {
    return this.#step(async () => {
      const row = await this.db.selectFrom('firings').select('value').where('run', '=', run).executeTakeFirst();
      return row === undefined ? undefined : FiringRow.parse(ValueRow.parse(row).value);
    });
  }

  putFiring(row: FiringRow): Promise<FiringRow> {
    return this.#step(() => this.#putFiring(row));
  }

  /** Change a firing's row; nothing when there is none. */
  updateFiring(id: string, change: (row: FiringRow) => FiringRow): Promise<FiringRow | undefined> {
    return this.#step(async () => {
      const row = await this.#firing(id);
      return row === undefined ? undefined : this.#putFiring(change(row));
    });
  }

  removeFiring(id: string): Promise<void> {
    return this.#step(async () => { await this.db.deleteFrom('firings').where('id', '=', id).execute(); });
  }

  /** The schedule's firing still going (running or waiting), if one is. */
  active(fn: string): Promise<FiringRow | undefined> {
    return this.#step(async () => {
      const row = await this.db.selectFrom('firings').select('value').where('fn', '=', fn).where('status', 'in', ACTIVE).orderBy('at', 'desc').executeTakeFirst();
      return row === undefined ? undefined : FiringRow.parse(ValueRow.parse(row).value);
    });
  }

  /** Every firing still going. */
  allActive(): Promise<FiringRow[]> {
    return this.#step(async () => {
      const rows = await this.db.selectFrom('firings').select('value').where('status', 'in', ACTIVE).execute();
      return rows.map((row) => FiringRow.parse(ValueRow.parse(row).value));
    });
  }

  /** Settled firings whose telling wasn't decided yet (the system stopped between the two). */
  untold(): Promise<FiringRow[]> {
    return this.#step(async () => {
      const rows = await this.db.selectFrom('firings').select('value').where('status', 'not in', ACTIVE).execute();
      return rows.map((row) => FiringRow.parse(ValueRow.parse(row).value)).filter((row) => !row.told);
    });
  }

  /** How many firings of a person's became runs since a time (the firings-per-day limit). */
  startedSince(owner: string, since: number): Promise<number> {
    return this.#step(async () => {
      const row = await this.db.selectFrom('firings').select((eb) => eb.fn.countAll().as('n'))
        .where('owner', '=', owner).where('created', '>=', since).where('run', 'is not', null).executeTakeFirst();
      return CountRow.parse(row ?? { n: 0 }).n;
    });
  }

  /** Forget settled firings older than a time whose telling was decided (their records stay in the hub). */
  forgetBefore(before: number): Promise<void> {
    return this.#step(async () => {
      const rows = await this.db.selectFrom('firings').select(['id', 'value']).where('created', '<', before).where('status', 'not in', ACTIVE).execute();
      const told = rows.map((row) => IdValueRow.parse(row)).filter((row) => FiringRow.parse(row.value).told).map((row) => row.id);
      if (told.length > 0) { await this.db.deleteFrom('firings').where('id', 'in', told).execute(); }
    });
  }

  async #firing(id: string): Promise<FiringRow | undefined> {
    const row = await this.db.selectFrom('firings').select('value').where('id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : FiringRow.parse(ValueRow.parse(row).value);
  }

  async #putFiring(row: FiringRow): Promise<FiringRow> {
    const value = FiringRow.parse(row);
    // a firing's fn, owner, instant and creation never change: only its status, run and value do
    const changed = updated(await this.db.updateTable('firings').set({ status: value.status, run: value.run ?? null, value }).where('id', '=', value.id).executeTakeFirst());
    if (changed === 0) {
      await this.db.insertInto('firings').values({ id: value.id, fn: value.fn, owner: value.owner, at: value.at, status: value.status, run: value.run ?? null, created: value.created, value }).execute();
    }
    return value;
  }
}
