/**
 * The round robin of machine metrics in fs's store (a real SQLite store from the SDK's `testStore`, migrated with
 * `fsMigrations`): the tier maths (slots, the ring, the tier a read picks and how points merge), a sync merging into a
 * slot written before, wraparound replacing a slot from an earlier lap, gaps reading as null, and reads that merge the
 * store with what is not written yet.
 */
import { testStore } from '@fnloom/sdk/server/testing';
import { storeTables } from '@fnloom/sdk/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { METRIC_TIERS } from '../../shared/metrics.ts';
import { fsMigrations } from '../snapshots.ts';
import { RoundRobin, pointsOf, readPlan, ringSlot, slotAt, tierFor, type MetricTables } from './rrd.ts';

const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const meta = () => ({ label: 'CPU', unit: 'percent' as const });
const one = (name: string, value: number) => new Map([[name, value]]);

describe('tier maths', () => {
  it('puts a time in its slot and its slot in the ring', () => {
    const fine = METRIC_TIERS[0];
    expect(slotAt(0, fine)).toBe(0);
    expect(slotAt(4_999, fine)).toBe(0);
    expect(slotAt(5_000, fine)).toBe(1);
    expect(ringSlot(720, fine)).toBe(0);
    expect(ringSlot(721, fine)).toBe(1);
    expect(ringSlot(-1, fine)).toBe(719);
  });

  it('picks the finest tier that still holds the start of the range', () => {
    const now = 1_000 * DAY;
    expect(tierFor(now - HOUR, now).step).toBe(5);
    expect(tierFor(now - HOUR - S, now).step).toBe(60);
    expect(tierFor(now - 2 * DAY, now).step).toBe(60);
    expect(tierFor(now - 7 * DAY, now).step).toBe(600);
    expect(tierFor(now - 31 * DAY, now).step).toBe(600);
    expect(tierFor(now - 365 * DAY, now).step).toBe(3600);
    // past two years there is nothing finer, and the coarsest is used
    expect(tierFor(now - 5 * 365 * DAY, now).step).toBe(3600);
    // a timeframe in the past is judged by how far back from now it starts
    expect(readPlan(now - 3 * DAY, now - 3 * DAY + HOUR, now, 800).tier.step).toBe(600);
  });

  it('caps the points by merging neighbouring slots, aligned so points don\'t shift', () => {
    const now = 1_000 * DAY;
    const plan = readPlan(now - HOUR, now, now, 800);
    expect(plan.tier.step).toBe(5);
    expect(plan.by).toBe(1);
    const coarse = readPlan(now - HOUR, now, now, 60);
    // the hour holds 720 slots (its oldest is gone): 12 slots a point
    expect(coarse.by).toBe(12);
    expect(coarse.start % coarse.by).toBe(0);
    expect(coarse.start).toBeLessThanOrEqual(coarse.first);
  });

  it('never reads slots older than the tier holds', () => {
    const now = 1_000 * DAY;
    const plan = readPlan(now - 10 * 365 * DAY, now, now, 800);
    expect(plan.first).toBe(slotAt(now, plan.tier) - plan.tier.slots + 1);
  });

  it('merges slots into points, weighted by their samples, and leaves empty ones null', () => {
    const slots = new Map([[10, { sum: 30, n: 3, max: 15 }], [11, { sum: 10, n: 1, max: 10 }], [14, { sum: 5, n: 1, max: 5 }]]);
    const { avg, max } = pointsOf(slots, { first: 10, end: 15, by: 2, start: 10 });
    expect(avg).toEqual([10, null, 5]);
    expect(max).toEqual([15, null, 5]);
  });
});

describe('RoundRobin in the store', () => {
  let store: Awaited<ReturnType<typeof testStore>>;
  beforeEach(async () => { store = await testStore(fsMigrations); });
  afterEach(async () => { await store.close(); });

  it('reads what is not written yet, then the same once it is', async () => {
    const rr = new RoundRobin();
    const t0 = 100 * DAY;
    for (let i = 0; i < 6; i++) { rr.record(t0 + i * 5 * S, one('cpu', 10 * i), meta); }
    const range = { from: t0, to: t0 + 30 * S, now: t0 + 30 * S };
    const before = await rr.read(store.store, ['cpu'], range);
    expect(before.step).toBe(5);
    expect(before.series.get('cpu')?.avg.slice(0, 6)).toEqual([0, 10, 20, 30, 40, 50]);
    await rr.sync(store.store);
    expect(rr.dirty).toBe(false);
    const after = await rr.read(store.store, ['cpu'], range);
    expect(after.series.get('cpu')?.avg.slice(0, 6)).toEqual([0, 10, 20, 30, 40, 50]);
    // a new round robin on the same store (fs started again) reads it back
    const again = await new RoundRobin().read(store.store, ['cpu'], range);
    expect(again.series.get('cpu')?.avg.slice(0, 6)).toEqual([0, 10, 20, 30, 40, 50]);
  });

  it('merges a sync into a slot an earlier sync wrote, keeping the average and the max exact', async () => {
    const rr = new RoundRobin();
    const t0 = 100 * DAY;
    rr.record(t0, one('cpu', 10), meta);
    rr.record(t0 + S, one('cpu', 20), meta);
    await rr.sync(store.store);
    rr.record(t0 + 2 * S, one('cpu', 60), meta);
    await rr.sync(store.store);
    const read = await rr.read(store.store, ['cpu'], { from: t0, to: t0 + 4 * S, now: t0 + 4 * S });
    expect(read.series.get('cpu')?.avg[0]).toBeCloseTo(30);
    expect(read.series.get('cpu')?.max[0]).toBe(60);
    // the minute tier got the same three samples
    const minute = await storeTables<MetricTables>(store.store).selectFrom('metric_1m').selectAll().execute();
    expect(minute).toHaveLength(1);
    expect(Number(minute[0]?.n)).toBe(3);
  });

  it('replaces a slot from an earlier lap of the ring, so old numbers never show as new', async () => {
    const rr = new RoundRobin();
    const t0 = 100 * DAY;
    rr.record(t0, one('cpu', 90), meta);
    await rr.sync(store.store);
    // one lap of the 5-second ring later: the same ring slot
    const lap = t0 + 720 * 5 * S;
    rr.record(lap, one('cpu', 5), meta);
    await rr.sync(store.store);
    const rows = await storeTables<MetricTables>(store.store).selectFrom('metric_5s').selectAll().where('series', '=', 'cpu').execute();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]?.n)).toBe(1);
    expect(Number(rows[0]?.avg)).toBe(5);
    const read = await rr.read(store.store, ['cpu'], { from: lap - 30 * S, to: lap, now: lap });
    expect(read.series.get('cpu')?.avg.filter((v) => v !== null)).toEqual([5]);
  });

  it('shows a pause as a gap', async () => {
    const rr = new RoundRobin();
    const t0 = 100 * DAY;
    rr.record(t0, one('cpu', 10), meta);
    rr.record(t0 + 20 * S, one('cpu', 30), meta);
    await rr.sync(store.store);
    const read = await rr.read(store.store, ['cpu'], { from: t0, to: t0 + 20 * S, now: t0 + 20 * S });
    expect(read.series.get('cpu')?.avg).toEqual([10, null, null, null, 30]);
  });

  it('reads a long range from a coarser tier, with a slot\'s max across its samples', async () => {
    const rr = new RoundRobin();
    const t0 = 100 * DAY;
    for (let i = 0; i < 120; i++) { rr.record(t0 + i * MIN, one('cpu', i === 60 ? 100 : 10), meta); }
    await rr.sync(store.store);
    const now = t0 + 3 * DAY;
    const read = await rr.read(store.store, ['cpu'], { from: t0, to: t0 + 2 * HOUR, now, points: 20 });
    expect(read.step).toBe(600);
    const avg = read.series.get('cpu')?.avg ?? [];
    const max = read.series.get('cpu')?.max ?? [];
    expect(avg).toHaveLength(13);
    expect(Math.max(...max.map((v) => v ?? 0))).toBe(100);
    expect(avg.filter((v) => v !== null).every((v) => v >= 10)).toBe(true);
  });

  it('lists every metric with its unit and the span written, and expands a trailing *', async () => {
    const rr = new RoundRobin();
    const t0 = 100 * DAY;
    rr.record(t0, new Map([['cpu', 1], ['cpu.0', 2], ['cpu.1', 3]]), (name) => ({ label: name, unit: 'percent' }));
    rr.record(t0 + 5 * S, new Map([['memory', 1e9]]), () => ({ label: 'Memory', unit: 'bytes' }));
    await rr.sync(store.store);
    const listed = await rr.list(store.store);
    expect(listed.map((m) => m.name)).toEqual(['cpu', 'cpu.0', 'cpu.1', 'memory']);
    expect(listed.find((m) => m.name === 'memory')).toMatchObject({ unit: 'bytes', first: t0 + 5 * S, last: t0 + 5 * S });
    expect(await rr.names(store.store, ['cpu.*', 'disk.read'])).toEqual({ names: ['cpu.0', 'cpu.1'], missing: ['disk.read'] });
  });

  it('keeps what a failed sync was given, to write next time', async () => {
    const rr = new RoundRobin();
    rr.record(100 * DAY, one('cpu', 10), meta);
    await store.close();
    await expect(rr.sync(store.store)).rejects.toThrow();
    expect(rr.dirty).toBe(true);
    store = await testStore(fsMigrations);
    await rr.sync(store.store);
    const read = await rr.read(store.store, ['cpu'], { from: 100 * DAY, to: 100 * DAY, now: 100 * DAY });
    expect(read.series.get('cpu')?.avg).toEqual([10]);
  });
});
