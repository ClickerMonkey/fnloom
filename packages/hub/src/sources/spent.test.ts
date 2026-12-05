/**
 * A source's budget check (before every batch it decides) reads only the syncs of its budget's period, picked by the
 * database, not every sync the source ever ran.
 */
import { describe, expect, it } from 'vitest';
import { ActorId, ContextSourceId, NO_COUNTS, SourceSyncId, type SourceSyncRecord } from '@fnloom/core';
import { ReadCountingStore, testStore } from '../testing.ts';
import { sourceSpent } from './service.ts';

const SOURCE = ContextSourceId.parse('csr_drive');
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 4, 12);

const sync = (n: number, startedAt: number, cost: number): SourceSyncRecord => ({
  id: SourceSyncId.parse(`ssy_${String(n)}`), source: SOURCE, number: n, mode: 'sync', by: ActorId.parse('act_ada'), startedAt, status: 'done', counts: NO_COUNTS,
  cost: { decide: cost, llm: 0, convert: 0, calls: 1 }, listed: true,
});

describe('a source budget’s spend', () => {
  it('reads only the period’s syncs', async () => {
    const store = await testStore();
    // a year of daily syncs, and two today
    await store.table('sourceSyncs').putAll([...Array.from({ length: 365 }, (_, n) => sync(n + 1, NOW - (n + 1) * DAY, 1)), sync(400, NOW - 1000, 0.25), sync(401, NOW - 10, 0.5)]);
    const counting = new ReadCountingStore(store);
    expect(await sourceSpent(counting, { id: SOURCE, budget: { maxCost: 5, period: 'day' } }, NOW)).toBeCloseTo(0.75);
    expect(counting.read('sourceSyncs')).toBe(2);
    expect(await sourceSpent(store, { id: SOURCE, budget: { maxCost: 5, period: 'total' } }, NOW)).toBeCloseTo(365.75);
  });
});
