/**
 * An `@ayepi/work` backend over a system's store (`storeWorkBackend(ctx.store)`): its Queue and Store as tables in the
 * store, so queued work lives wherever the admin put the store (with the system, on the hub, or in Postgres or SQL
 * Server) and moves with it. PubSub stays in this process: a system instance is one process, and the work engine's
 * waiters also poll the store, so nothing needs to cross processes.
 *
 * It keeps `@ayepi/sqlite`'s semantics, written in SQL every engine takes (no `RETURNING`, no `ON CONFLICT`, no raw
 * transaction statements, so it also runs through the hub's statement guard):
 * - **Queue:** `push` with a delay and an optional dedupe key (a second push with the same key while the first is
 *   still queued does nothing). `pop(max, visibility)` first reclaims leases that lapsed (`attempt + 1`: a dead
 *   worker's item comes back), then leases up to `max` visible items, oldest first. The claim is one `UPDATE` that sets
 *   a fresh lease token on rows that have none, followed by a read of the rows holding that token, so two workers can
 *   never lease one item. `heartbeat`, `ack` and `fail` match the lease token, so a worker whose lease lapsed can't
 *   touch an item someone else holds now. `deadLetter` keeps the body and error; `size` counts leased and visible.
 * - **Store:** keys with an optional time to live; `get` never returns an expired key. `setIfNotExists` takes a key
 *   that is absent or expired, and exactly one caller wins. `increment` adds to an integer value (an expired key counts
 *   from 0, and a given ttl restarts with each one) in one transaction, so concurrent increments never lose one.
 *   Expired keys are swept every `sweepEvery` writes.
 *
 * Its tables (`work_queue`, `work_queue_dead`, `work_kv`) come from `workMigrations()`, which a system puts in its own
 * migration list. One set of tables holds any number of named queues (`queue: { name }`).
 */
import { sql, type Generated, type QueryCreator, type QueryExecutor } from 'kysely';
import type { Backend, PubSub, PulledWork, Queue, Store } from '@ayepi/work';
import { z } from 'zod';
import { migration, type Migration } from './migrations.ts';
import { storeTables, type StoreSource } from './tables.ts';

/** The work backend's tables, as Kysely sees them. */
export interface WorkTables {
  work_queue: {
    id: Generated<number>;
    /** Which queue in the shared table. */
    name: string;
    body: string;
    /** When it may be leased (ms since 1970). */
    visible_at: number;
    /** The token of the lease that holds it, if one does. */
    lease_token: string | null;
    /** When that lease lapses (ms). */
    lease_until: number | null;
    /** Deliveries so far (the next one is `attempt + 1`). */
    attempt: number;
    dedupe_key: string | null;
  };
  work_queue_dead: { id: Generated<number>; name: string; body: string; error: string; at: number };
  work_kv: { key: string; value: string; expires_at: number | null };
}

/**
 * What the backend needs of a store (`StoreSource`): its engine, its query executor and its transactions. `ctx.store`
 * is one, in every placement; the backend types its own tables over the store's executor, so a system's table
 * interface need not list them.
 */
export type WorkStoreSource = StoreSource;

/** Options for `storeWorkBackend`. */
export interface StoreWorkOptions {
  /** The clock leases, delays and expiry read (default `Date.now`). */
  readonly now?: () => number;
  /** Which queue in the shared table (default `'default'`). */
  readonly queue?: { readonly name?: string };
  /** Delete expired keys once every this many writes (default 1000). Reads never return an expired key anyway. */
  readonly sweepEvery?: number;
}

/** A dead-lettered body, as `dead()` lists it. */
export interface StoreDeadLetter {
  readonly body: string;
  readonly error: string;
  /** When it was dead-lettered (ms since 1970). */
  readonly at: number;
}

/** The Queue over a store, plus a look at its dead letters. Every operation is async. */
export interface StoreWorkQueue extends Queue {
  push(body: string, opts?: { readonly delay?: number; readonly dedupeKey?: string }): Promise<void>;
  pop(max: number, visibility: number): Promise<PulledWork[]>;
  heartbeat(pulled: PulledWork, visibility: number): Promise<void>;
  ack(pulled: PulledWork): Promise<void>;
  fail(pulled: PulledWork, delay?: number): Promise<void>;
  deadLetter(body: string, error: string): Promise<void>;
  /** Items in the queue, leased or not. */
  size(): Promise<number>;
  /** Dead-lettered bodies, oldest first (up to `limit`, default 100). */
  dead(limit?: number): Promise<StoreDeadLetter[]>;
}

/** The Store over a store's table. Every operation is async. */
export interface StoreWorkStore extends Store {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttl?: number): Promise<void>;
  delete(key: string): Promise<void>;
  setIfNotExists(key: string, value: string, ttl?: number): Promise<boolean>;
  increment(key: string, by: number, ttl?: number): Promise<number>;
}

/** In-process pub/sub: every subscriber in this process hears every publish. */
export interface StoreWorkPubSub extends PubSub {
  /** Drop every subscriber. */
  close(): void;
}

/** The three ports, to spread into `createWork`. */
export interface StoreWorkBackend extends Backend {
  readonly queue: StoreWorkQueue;
  readonly store: StoreWorkStore;
  readonly pubsub: StoreWorkPubSub;
}

/**
 * The work backend's tables, as migrations to put in the system's own list (`[...mine, ...workMigrations('002-work')]`).
 * `id` is the first part of their ids (default `work`), so they sort where the system lists them; once shipped it never
 * changes. Keys and names are `varchar` (SQL Server can't index longer text), bodies and values the engine's long text,
 * times `bigint` milliseconds.
 */
export function workMigrations(id = 'work'): Migration[] {
  return [
    migration(`${id}-001-tables`, async (db) => {
      const long = db.engine === 'sqlserver' ? sql`nvarchar(max)` : sql`text`;
      const queue = db.schema.createTable('work_queue');
      const dead = db.schema.createTable('work_queue_dead');
      // an id each engine counts up itself: SQLite's rowid, an identity column elsewhere
      const counted = db.engine === 'sqlite'
        ? { queue: queue.addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement()), dead: dead.addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement()) }
        : db.engine === 'postgres'
          ? { queue: queue.addColumn('id', 'bigint', (c) => c.primaryKey().generatedByDefaultAsIdentity()), dead: dead.addColumn('id', 'bigint', (c) => c.primaryKey().generatedByDefaultAsIdentity()) }
          : { queue: queue.addColumn('id', 'bigint', (c) => c.primaryKey().identity()), dead: dead.addColumn('id', 'bigint', (c) => c.primaryKey().identity()) };
      await counted.queue
        .addColumn('name', 'varchar(128)', (c) => c.notNull())
        .addColumn('body', long, (c) => c.notNull())
        .addColumn('visible_at', 'bigint', (c) => c.notNull())
        .addColumn('lease_token', 'varchar(64)')
        .addColumn('lease_until', 'bigint')
        .addColumn('attempt', 'integer', (c) => c.notNull().defaultTo(0))
        .addColumn('dedupe_key', 'varchar(450)')
        .execute();
      await db.schema.createIndex('work_queue_ready').on('work_queue').columns(['name', 'visible_at']).execute();
      await db.schema.createIndex('work_queue_leased').on('work_queue').columns(['name', 'lease_until']).execute();
      await db.schema.createIndex('work_queue_dedupe').on('work_queue').columns(['name', 'dedupe_key']).unique().where('dedupe_key', 'is not', null).execute();
      await counted.dead
        .addColumn('name', 'varchar(128)', (c) => c.notNull())
        .addColumn('body', long, (c) => c.notNull())
        .addColumn('error', long, (c) => c.notNull())
        .addColumn('at', 'bigint', (c) => c.notNull())
        .execute();
      await db.schema.createTable('work_kv')
        .addColumn('key', 'varchar(450)', (c) => c.primaryKey())
        .addColumn('value', long, (c) => c.notNull())
        .addColumn('expires_at', 'bigint')
        .execute();
      await db.schema.createIndex('work_kv_expires').on('work_kv').column('expires_at').execute();
    }),
  ];
}

/** The lease handle `pop` hands out: the row and the lease token. */
const Lease = z.object({ id: z.number(), token: z.string() });
/** Numbers as engines give them back: Postgres sends `bigint` as text. */
const Num = z.coerce.number();
const LeasedRow = z.object({ id: Num, body: z.string(), attempt: Num });
const IdRow = z.object({ id: Num });
const CountRow = z.object({ n: Num });
const DeadRow = z.object({ body: z.string(), error: z.string(), at: Num });
const ValueRow = z.object({ value: z.string() });
const DEAD_LIMIT = 100;
const SWEEP_EVERY = 1000;
/** How many times a pop makes up rows another worker claimed first. */
const CLAIM_ROUNDS = 3;

/**
 * Kysely over the work backend's tables on a store or one of its transactions (anything with `getExecutor()`, such
 * as `ctx.store` or a `tx`), typed by `WorkTables` whatever the system's own table interface is. For a system's own
 * reads and writes of them (an import, a look at the queue); the backend itself is `storeWorkBackend`.
 */
export function workTables(source: { getExecutor(): QueryExecutor }): QueryCreator<WorkTables> {
  return storeTables<WorkTables>(source);
}

/** How many rows an update or delete changed, as Kysely reports it. */
const changed = (result: { readonly numUpdatedRows?: bigint; readonly numDeletedRows?: bigint }): number => Number(result.numUpdatedRows ?? result.numDeletedRows ?? 0n);

/**
 * `@ayepi/work`'s Queue, Store and PubSub over a system's store (`ctx.store`), on every engine and placement. Its
 * tables come from `workMigrations()` in the system's migrations.
 *
 * ```ts
 * const backend = storeWorkBackend(ctx.store, { now: () => clock.now() });
 * const work = createWork({ work: [due] as const, ...backend });
 * ```
 */
export function storeWorkBackend(source: WorkStoreSource, options: StoreWorkOptions = {}): StoreWorkBackend {
  const now = options.now ?? Date.now;
  const name = options.queue?.name ?? 'default';
  const db = workTables(source);
  const inTransaction = <T>(fn: (tx: QueryCreator<WorkTables>) => Promise<T>): Promise<T> =>
    source.transaction().execute((tx) => fn(workTables(tx)));
  let writes = 0;
  const sweepEvery = Math.max(1, options.sweepEvery ?? SWEEP_EVERY);
  /** Every `sweepEvery` writes, delete the keys that expired. */
  const sweep = async (): Promise<void> => {
    writes += 1;
    if (writes % sweepEvery !== 0) { return; }
    await db.deleteFrom('work_kv').where('expires_at', 'is not', null).where('expires_at', '<=', now()).execute();
  };
  /** The lease of a handle this queue issued, or `null` for anything else. */
  const leaseOf = (pulled: PulledWork): z.infer<typeof Lease> | null => {
    const parsed = Lease.safeParse(pulled.handle);
    return parsed.success ? parsed.data : null;
  };
  /** A live value, or `undefined` when the key is absent or expired. */
  const read = async (key: string): Promise<string | undefined> => {
    const at = now();
    const row = await db.selectFrom('work_kv').select('value').where('key', '=', key)
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', at)])).executeTakeFirst();
    return row === undefined ? undefined : ValueRow.parse(row).value;
  };
  /** The ids of up to `max` visible, unleased items, oldest first (SQL Server says `top`, the others `limit`). */
  const visible = async (max: number, at: number): Promise<number[]> => {
    const base = db.selectFrom('work_queue').select('id').where('name', '=', name).where('lease_token', 'is', null).where('visible_at', '<=', at)
      .orderBy('visible_at').orderBy('id');
    const rows = await (source.engine === 'sqlserver' ? base.top(max) : base.limit(max)).execute();
    return rows.map((row) => IdRow.parse(row).id);
  };

  const queue: StoreWorkQueue = {
    async push(body, o) {
      const row = { name, body, visible_at: now() + (o?.delay ?? 0), attempt: 0, dedupe_key: o?.dedupeKey ?? null };
      const key = o?.dedupeKey;
      if (key === undefined || key === '') {
        await db.insertInto('work_queue').values({ ...row, dedupe_key: null }).execute();
        return;
      }
      const queued = async (): Promise<boolean> => (await db.selectFrom('work_queue').select('id').where('name', '=', name).where('dedupe_key', '=', key).executeTakeFirst()) !== undefined;
      if (await queued()) { return; }
      try {
        await db.insertInto('work_queue').values(row).execute();
      } catch (error) {
        // another push with the key got in first (the unique index): the same no-op
        if (!await queued()) { throw error; }
      }
    },
    async pop(max, visibility) {
      if (max <= 0) { return []; }
      const at = now();
      // a lapsed lease: the worker that held it is gone, so the item comes back as the next attempt
      await db.updateTable('work_queue').set((eb) => ({ lease_token: null, lease_until: null, attempt: eb('attempt', '+', 1) }))
        .where('name', '=', name).where('lease_token', 'is not', null).where('lease_until', '<=', at).execute();
      const token = crypto.randomUUID();
      let won = 0;
      // the claim: only rows still without a lease take this token, so a row two workers both saw goes to one; rows
      // another worker took first are made up from the next ones, a few times at most
      for (let round = 0; round < CLAIM_ROUNDS && won < max; round += 1) {
        const ids = await visible(max - won, at);
        if (ids.length === 0) { break; }
        won += changed(await db.updateTable('work_queue').set({ lease_token: token, lease_until: at + visibility })
          .where('id', 'in', ids).where('lease_token', 'is', null).executeTakeFirst());
      }
      if (won === 0) { return []; }
      const rows = await db.selectFrom('work_queue').select(['id', 'body', 'attempt']).where('lease_token', '=', token).orderBy('id').execute();
      return rows.map((row) => LeasedRow.parse(row)).map((row) => ({ body: row.body, handle: { id: row.id, token }, attempt: row.attempt + 1 }));
    },
    async heartbeat(pulled, visibility) {
      const lease = leaseOf(pulled);
      if (lease === null) { return; }
      await db.updateTable('work_queue').set({ lease_until: now() + visibility }).where('id', '=', lease.id).where('lease_token', '=', lease.token).execute();
    },
    async ack(pulled) {
      const lease = leaseOf(pulled);
      if (lease === null) { return; }
      await db.deleteFrom('work_queue').where('id', '=', lease.id).where('lease_token', '=', lease.token).execute();
    },
    async fail(pulled, delay) {
      const lease = leaseOf(pulled);
      if (lease === null) { return; }
      // this delivery is spent: the next pop hands it out as attempt + 1
      await db.updateTable('work_queue').set({ lease_token: null, lease_until: null, attempt: pulled.attempt, visible_at: now() + (delay ?? 0) })
        .where('id', '=', lease.id).where('lease_token', '=', lease.token).execute();
    },
    async deadLetter(body, error) {
      await db.insertInto('work_queue_dead').values({ name, body, error, at: now() }).execute();
    },
    async size() {
      const row = await db.selectFrom('work_queue').select((eb) => eb.fn.countAll().as('n')).where('name', '=', name).executeTakeFirst();
      return CountRow.parse(row ?? { n: 0 }).n;
    },
    async dead(limit = DEAD_LIMIT) {
      const base = db.selectFrom('work_queue_dead').select(['body', 'error', 'at']).where('name', '=', name).orderBy('id');
      const rows = await (source.engine === 'sqlserver' ? base.top(limit) : base.limit(limit)).execute();
      return rows.map((row) => DeadRow.parse(row));
    },
  };

  const store: StoreWorkStore = {
    get: read,
    async set(key, value, ttl) {
      const expires = ttl === undefined || ttl === 0 ? null : now() + ttl;
      const update = async (): Promise<number> => changed(await db.updateTable('work_kv').set({ value, expires_at: expires }).where('key', '=', key).executeTakeFirst());
      if (await update() === 0) {
        try {
          await db.insertInto('work_kv').values({ key, value, expires_at: expires }).execute();
        } catch (error) {
          // another write made the key first: this one overwrites it, as a set does
          if (await update() === 0) { throw error; }
        }
      }
      await sweep();
    },
    async delete(key) {
      await db.deleteFrom('work_kv').where('key', '=', key).execute();
    },
    async setIfNotExists(key, value, ttl) {
      await sweep();
      const at = now();
      const expires = ttl === undefined || ttl === 0 ? null : at + ttl;
      // an expired key is taken over in one conditional update: of two callers, the second finds it live
      const took = changed(await db.updateTable('work_kv').set({ value, expires_at: expires })
        .where('key', '=', key).where('expires_at', 'is not', null).where('expires_at', '<=', at).executeTakeFirst());
      if (took === 1) { return true; }
      try {
        await db.insertInto('work_kv').values({ key, value, expires_at: expires }).execute();
        return true;
      } catch (error) {
        // the key is there (the primary key refused the insert), so someone else holds it
        if (await read(key) !== undefined) { return false; }
        throw error;
      }
    },
    async increment(key, by, ttl) {
      await sweep();
      const once = (): Promise<number> => inTransaction(async (tx) => {
        const at = now();
        const expires = ttl === undefined || ttl === 0 ? null : at + ttl;
        // the sum is the database's, so it adds to the value as it is, locked for this transaction until it ends
        const added = changed(await tx.updateTable('work_kv').set({
          value: sql<string>`cast((case when expires_at is not null and expires_at <= ${at} then 0 else cast(value as bigint) end) + cast(${by} as bigint) as varchar(40))`,
          expires_at: expires,
        }).where('key', '=', key).executeTakeFirst());
        if (added === 0) {
          await tx.insertInto('work_kv').values({ key, value: String(Math.trunc(by)), expires_at: expires }).execute();
          return Math.trunc(by);
        }
        const row = await tx.selectFrom('work_kv').select('value').where('key', '=', key).executeTakeFirst();
        return Number(ValueRow.parse(row).value);
      });
      try {
        return await once();
      } catch (error) {
        // a first increment raced another one for the new key: the row is there now, so add to it
        if (await read(key) === undefined) { throw error; }
        return once();
      }
    },
  };

  const listeners = new Set<(message: string) => void>();
  const pubsub: StoreWorkPubSub = {
    publish(message) {
      for (const listener of [...listeners]) { listener(message); }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    close() { listeners.clear(); },
  };

  return { queue, store, pubsub };
}
