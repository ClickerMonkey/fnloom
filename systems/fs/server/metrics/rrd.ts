/**
 * The round robin of machine metrics, kept in fs's store (like RRDtool, but in tables): one table per tier
 * (`METRIC_TIERS`), each row a metric's slot with its average, maximum and how many samples went into it, and a
 * `metric_series` table naming each metric with its unit and the span its points cover.
 *
 * A sample at time `t` lands in each tier's slot `floor(t / step) mod slots`; the row also keeps `at`, the slot's
 * absolute number (`floor(t / step)`), so a row left from an earlier lap of the ring is told apart from a current one
 * and reads as a gap. Samples are kept in memory (`RoundRobin.record`) and written once per sync
 * (`RoundRobin.sync`), merged into what a slot already had; a read (`RoundRobin.read`) merges the written tiers with
 * the samples not written yet, so it is always current. A slot with nothing in it is null: a pause shows as a gap.
 */
import { migration, storeTables, type Migration, type StoreSource } from '@fnloom/sdk/server';
import { sql } from 'kysely';
import { z } from 'zod';
import { METRIC_POINTS_DEFAULT, METRIC_POINTS_MAX, METRIC_TIERS, type MetricTier, type MetricUnitValue } from '../../shared/metrics.ts';

/** A slot's numbers: the sum and count of its samples (so slots merge exactly) and its largest sample. */
export interface SlotValue {
  readonly sum: number;
  readonly n: number;
  readonly max: number;
}

/** A metric as the series table names it. */
export interface SeriesInfo {
  readonly name: string;
  readonly label: string;
  readonly unit: MetricUnitValue;
  /** Its first and last sample's time (ms), or null before any was written. */
  readonly first: number | null;
  readonly last: number | null;
}

/** One metric's points as a read gives them. */
export interface SeriesPoints {
  readonly unit: MetricUnitValue;
  /** The first point's time (ms). */
  readonly start: number;
  readonly avg: (number | null)[];
  readonly max: (number | null)[];
}

/** What a read gives: the seconds between points, the timeframe, and each metric's points. */
export interface ReadResult {
  readonly step: number;
  readonly from: number;
  readonly to: number;
  readonly series: ReadonlyMap<string, SeriesPoints>;
}

/** The tables, as Kysely sees them. */
export interface MetricTables {
  metric_series: { name: string; label: string; unit: string; first_at: number | null; last_at: number | null };
  metric_5s: TierRow;
  metric_1m: TierRow;
  metric_10m: TierRow;
  metric_1h: TierRow;
}

/** A tier row: a metric's slot in the ring, its absolute slot number, and its numbers. */
interface TierRow { series: string; slot: number; at: number; avg: number; max: number; n: number }

/** Names of the tier tables. */
type TierTable = MetricTier['table'];

/** fs's store migrations for the metrics: the series table and one table per tier. Never change one; add the next. */
export const metricMigrations = (id: string): Migration[] => [
  migration(id, async (db) => {
    const longText = db.engine === 'sqlserver' ? sql`nvarchar(400)` : sql`varchar(400)`;
    await db.schema.createTable('metric_series')
      .addColumn('name', 'varchar(200)', (c) => c.primaryKey())
      .addColumn('label', longText, (c) => c.notNull())
      .addColumn('unit', 'varchar(16)', (c) => c.notNull())
      .addColumn('first_at', 'bigint')
      .addColumn('last_at', 'bigint')
      .execute();
    for (const tier of METRIC_TIERS) {
      await db.schema.createTable(tier.table)
        .addColumn('series', 'varchar(200)', (c) => c.notNull())
        .addColumn('slot', 'integer', (c) => c.notNull())
        .addColumn('at', 'bigint', (c) => c.notNull())
        .addColumn('avg', 'real', (c) => c.notNull())
        .addColumn('max', 'real', (c) => c.notNull())
        .addColumn('n', 'integer', (c) => c.notNull())
        .addPrimaryKeyConstraint(`${tier.table}_pk`, ['series', 'slot'])
        .execute();
      await db.schema.createIndex(`${tier.table}_at`).on(tier.table).columns(['series', 'at']).execute();
    }
  }),
];

/** A tier row as engines give it back (Postgres sends `bigint` as text). */
const Row = z.object({ series: z.string(), at: z.coerce.number(), avg: z.coerce.number(), max: z.coerce.number(), n: z.coerce.number() });
const SeriesRow = z.object({ name: z.string(), label: z.string(), unit: z.enum(['percent', 'bytes', 'bytes/s', 'celsius', 'watts', 'count']), first_at: z.coerce.number().nullable(), last_at: z.coerce.number().nullable() });

/** The absolute slot a time (ms) falls in, in a tier. */
export function slotAt(t: number, tier: Pick<MetricTier, 'step'>): number {
  return Math.floor(t / 1000 / tier.step);
}

/** Where an absolute slot sits in a tier's ring. */
export function ringSlot(at: number, tier: Pick<MetricTier, 'slots'>): number {
  return ((at % tier.slots) + tier.slots) % tier.slots;
}

/** The finest tier that still holds the time `from` at `now`; the coarsest when none does. */
export function tierFor(from: number, now: number): MetricTier {
  const back = Math.max(0, now - from) / 1000;
  return METRIC_TIERS.find((tier) => tier.step * tier.slots >= back) ?? METRIC_TIERS[3];
}

/** The slots a read covers in its tier, how many slots make one point, and the first (aligned) slot. */
export function readPlan(from: number, to: number, now: number, points: number): { tier: MetricTier; first: number; end: number; by: number; start: number } {
  const tier = tierFor(from, now);
  // a tier holds its last `slots` slots up to now: anything before that is gone
  const oldest = slotAt(now, tier) - tier.slots + 1;
  const first = Math.max(slotAt(from, tier), oldest);
  const end = Math.max(first, slotAt(to, tier));
  const count = end - first + 1;
  const by = Math.max(1, Math.ceil(count / Math.max(1, points)));
  // aligned to `by`, so points don't shift as time passes
  const start = first - (((first % by) + by) % by);
  return { tier, first, end, by, start };
}

/** Merge two slot values. */
function merged(a: SlotValue | undefined, b: SlotValue): SlotValue {
  return a === undefined ? b : { sum: a.sum + b.sum, n: a.n + b.n, max: Math.max(a.max, b.max) };
}

/** A tier's slots of one metric as points: each `by` slots from `start` to `end` merged into one; null where empty. */
export function pointsOf(slots: ReadonlyMap<number, SlotValue>, plan: { first: number; end: number; by: number; start: number }): { avg: (number | null)[]; max: (number | null)[] } {
  const avg: (number | null)[] = [];
  const max: (number | null)[] = [];
  for (let s = plan.start; s <= plan.end; s += plan.by) {
    let sum = 0;
    let n = 0;
    let top = -Infinity;
    for (let k = s; k < s + plan.by && k <= plan.end; k++) {
      const value = k < plan.first ? undefined : slots.get(k);
      if (value === undefined || value.n === 0) { continue; }
      sum += value.sum;
      n += value.n;
      top = Math.max(top, value.max);
    }
    avg.push(n > 0 ? sum / n : null);
    max.push(n > 0 ? top : null);
  }
  return { avg, max };
}

/** What a metric is, for the series table, given as it is recorded. */
export interface MetricMeta {
  readonly label: string;
  readonly unit: MetricUnitValue;
}

/** Rows go in this many at a time (SQL Server takes at most 2100 parameters a statement). */
const CHUNK = 200;

/** `items` in runs of `size`. */
function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) { out.push(items.slice(i, i + size)); }
  return out;
}

/**
 * The round robin: samples recorded in memory, written to the store once per sync, read from both. One per fs
 * process; its store is handed over once it is open.
 */
export class RoundRobin {
  /** Samples not written yet: per tier, per metric, per absolute slot. */
  #pending = METRIC_TIERS.map(() => new Map<string, Map<number, SlotValue>>());
  /** What each metric is, as last recorded, and its first and last unwritten sample. */
  #meta = new Map<string, MetricMeta & { first: number; last: number }>();
  /** The series table as last read or written, so a list needs no query each time. */
  #known: Map<string, SeriesInfo> | undefined;
  #syncing: Promise<void> = Promise.resolve();

  /** Record a sample of some metrics at `t` (ms). Values that aren't finite are skipped. */
  record(t: number, values: ReadonlyMap<string, number>, meta: (name: string) => MetricMeta): void {
    for (const [name, value] of values) {
      if (!Number.isFinite(value)) { continue; }
      const known = this.#meta.get(name);
      this.#meta.set(name, { ...meta(name), first: Math.min(known?.first ?? t, t), last: Math.max(known?.last ?? t, t) });
      METRIC_TIERS.forEach((tier, i) => {
        const byName = this.#pending[i];
        if (byName === undefined) { return; }
        const slots = byName.get(name) ?? new Map<number, SlotValue>();
        const at = slotAt(t, tier);
        slots.set(at, merged(slots.get(at), { sum: value, n: 1, max: value }));
        byName.set(name, slots);
      });
    }
  }

  /** Whether anything waits to be written. */
  get dirty(): boolean {
    return this.#meta.size > 0;
  }

  /**
   * Write what was recorded since the last sync into the store, merged into each slot's row when it is the same lap of
   * the ring (else replacing it). Syncs run one at a time; on failure what was recorded stays to be written next time.
   */
  sync(store: StoreSource): Promise<void> {
    const work = this.#syncing.then(() => this.#syncNow(store));
    this.#syncing = work.catch(() => undefined);
    return work;
  }

  async #syncNow(store: StoreSource): Promise<void> {
    if (!this.dirty) { return; }
    const pending = this.#pending;
    const meta = this.#meta;
    // anything recorded while this sync writes waits for the next one
    this.#pending = METRIC_TIERS.map(() => new Map<string, Map<number, SlotValue>>());
    this.#meta = new Map();
    try {
      const known = await this.#series(store);
      await store.transaction().execute(async (tx) => {
        const db = storeTables<MetricTables>(tx);
        for (const [i, tier] of METRIC_TIERS.entries()) {
          const byName = pending[i];
          if (byName === undefined || byName.size === 0) { continue; }
          await this.#writeTier(db, tier.table, tier, byName);
        }
        for (const [name, m] of meta) {
          const was = known.get(name);
          const row = { name, label: m.label, unit: m.unit, first_at: Math.round(Math.min(was?.first ?? m.first, m.first)), last_at: Math.round(Math.max(was?.last ?? m.last, m.last)) };
          if (was === undefined) { await db.insertInto('metric_series').values(row).execute(); } else {
            await db.updateTable('metric_series').set({ label: row.label, unit: row.unit, first_at: row.first_at, last_at: row.last_at }).where('name', '=', name).execute();
          }
          known.set(name, { name, label: row.label, unit: row.unit, first: row.first_at, last: row.last_at });
        }
      });
    } catch (error) {
      // put it back in front of anything recorded meanwhile, to be written next time
      this.#known = undefined;
      this.#restore(pending, meta);
      throw error;
    }
  }

  /** Put unwritten samples back after a failed sync. */
  #restore(pending: Map<string, Map<number, SlotValue>>[], meta: Map<string, MetricMeta & { first: number; last: number }>): void {
    pending.forEach((byName, i) => {
      const now = this.#pending[i];
      if (now === undefined) { return; }
      for (const [name, slots] of byName) {
        const into = now.get(name) ?? new Map<number, SlotValue>();
        for (const [at, value] of slots) { into.set(at, merged(into.get(at), value)); }
        now.set(name, into);
      }
    });
    for (const [name, m] of meta) {
      const now = this.#meta.get(name);
      this.#meta.set(name, now === undefined ? m : { ...now, first: Math.min(now.first, m.first), last: Math.max(now.last, m.last) });
    }
  }

  /** Write one tier's slots: each merged with its row when the row is from the same lap, else replacing it. */
  async #writeTier(db: ReturnType<typeof storeTables<MetricTables>>, table: TierTable, tier: MetricTier, byName: ReadonlyMap<string, ReadonlyMap<number, SlotValue>>): Promise<void> {
    for (const [name, slots] of byName) {
      // within one sync a ring slot holds one lap: the newest
      const rows = new Map<number, { at: number; value: SlotValue }>();
      for (const [at, value] of slots) {
        const slot = ringSlot(at, tier);
        const had = rows.get(slot);
        if (had === undefined || had.at < at) { rows.set(slot, { at, value }); } else if (had.at === at) { rows.set(slot, { at, value: merged(had.value, value) }); }
      }
      for (const part of chunks([...rows.entries()], CHUNK)) {
        const existing = await db.selectFrom(table).select(['series', 'slot', 'at', 'avg', 'max', 'n']).where('series', '=', name).where('slot', 'in', part.map(([slot]) => slot)).execute();
        const was = new Map(existing.map((row) => [row.slot, Row.parse(row)]));
        const values = part.map(([slot, { at, value }]) => {
          const old = was.get(slot);
          const same = old !== undefined && old.at === at ? { sum: old.avg * old.n, n: old.n, max: old.max } : undefined;
          const next = merged(same, value);
          return { series: name, slot, at, avg: next.sum / next.n, max: next.max, n: next.n };
        });
        await db.deleteFrom(table).where('series', '=', name).where('slot', 'in', part.map(([slot]) => slot)).execute();
        await db.insertInto(table).values(values).execute();
      }
    }
  }

  /** The series table, read once and then kept up to date by the syncs. */
  async #series(store: StoreSource): Promise<Map<string, SeriesInfo>> {
    if (this.#known !== undefined) { return this.#known; }
    const rows = await storeTables<MetricTables>(store).selectFrom('metric_series').selectAll().execute();
    this.#known = new Map(rows.map((row) => SeriesRow.parse(row)).map((row) => [row.name, { name: row.name, label: row.label, unit: row.unit, first: row.first_at, last: row.last_at }]));
    return this.#known;
  }

  /**
   * Every metric: those written (from the store, when there is one) and those only recorded so far, by name, with the
   * span of their points.
   */
  async list(store: StoreSource | undefined): Promise<SeriesInfo[]> {
    // a sync moves what it writes out of memory before the store has it: wait for it
    await this.#syncing;
    const known = store === undefined ? new Map<string, SeriesInfo>() : await this.#series(store);
    const out = new Map(known);
    for (const [name, m] of this.#meta) {
      const was = out.get(name);
      out.set(name, { name, label: m.label, unit: m.unit, first: Math.min(was?.first ?? m.first, m.first), last: Math.max(was?.last ?? m.last, m.last) });
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  }

  /** The names of the metrics matching each pattern: a name as is, or a prefix with a trailing `*`. */
  async names(store: StoreSource | undefined, patterns: readonly string[]): Promise<{ names: string[]; missing: string[] }> {
    const all = (await this.list(store)).map((info) => info.name);
    const names = new Set<string>();
    const missing: string[] = [];
    for (const pattern of patterns) {
      const found = pattern.endsWith('*') ? all.filter((name) => name.startsWith(pattern.slice(0, -1))) : all.filter((name) => name === pattern);
      if (found.length === 0) { missing.push(pattern); }
      for (const name of found) { names.add(name); }
    }
    return { names: [...names], missing };
  }

  /**
   * Points of some metrics from `from` to `to` (ms) at `now`: the finest tier that still holds `from`, at most `points`
   * points each (neighbouring slots merged), the store's rows merged with what is not written yet.
   */
  async read(store: StoreSource | undefined, names: readonly string[], range: { from: number; to: number; now: number; points?: number | undefined }): Promise<ReadResult> {
    const points = Math.min(METRIC_POINTS_MAX, Math.max(1, range.points ?? METRIC_POINTS_DEFAULT));
    const plan = readPlan(range.from, range.to, range.now, points);
    const tierIndex = METRIC_TIERS.indexOf(plan.tier);
    const units = new Map((await this.list(store)).map((info) => [info.name, info.unit]));
    // taken before the store is read: a sync that starts meanwhile moves these into the store
    const unwrittenTier = this.#pending[tierIndex];
    const slots = new Map<string, Map<number, SlotValue>>(names.map((name) => [name, new Map()]));
    if (store !== undefined && names.length > 0) {
      for (const part of chunks(names, 50)) {
        const rows = await storeTables<MetricTables>(store).selectFrom(plan.tier.table).select(['series', 'at', 'avg', 'max', 'n'])
          .where('series', 'in', part).where('at', '>=', plan.first).where('at', '<=', plan.end).execute();
        for (const raw of rows) {
          const row = Row.parse(raw);
          slots.get(row.series)?.set(row.at, { sum: row.avg * row.n, n: row.n, max: row.max });
        }
      }
    }
    // what is recorded but not written yet goes on top
    for (const name of names) {
      const unwritten = unwrittenTier?.get(name);
      const into = slots.get(name);
      if (unwritten === undefined || into === undefined) { continue; }
      for (const [at, value] of unwritten) {
        if (at >= plan.first && at <= plan.end) { into.set(at, merged(into.get(at), value)); }
      }
    }
    const series = new Map<string, SeriesPoints>();
    for (const name of names) {
      const { avg, max } = pointsOf(slots.get(name) ?? new Map(), plan);
      series.set(name, { unit: units.get(name) ?? 'count', start: plan.start * plan.tier.step * 1000, avg, max });
    }
    return { step: plan.tier.step * plan.by, from: range.from, to: range.to, series };
  }
}
