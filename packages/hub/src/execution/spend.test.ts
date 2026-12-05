/**
 * Spend is added up by the database: a budget is checked before every model call and the ledger grows with each, so
 * reading its lines to add them up would get slower with every call the hub ever made.
 */
import { IDS, qualify, type BudgetRule } from '@fnloom/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { actorId, ledger } from '../store/fixtures.ts';
import type { SqliteStore } from '../store/sqlite.ts';
import { ReadCountingStore, testStore } from '../testing.ts';
import { LedgerSpend, hubWorkSpend } from './spend.ts';

let base: SqliteStore;
let store: ReadCountingStore;
beforeEach(async () => {
  base = await testStore();
  store = new ReadCountingStore(base);
  await base.table('ledger').putAll(Array.from({ length: 1_200 }, (_, i) => ledger(i, {
    at: 1_000 + i, cost: 0.01, tokens: 2, fn: qualify('hub', `fn${i % 3}`), actor: actorId(i % 2),
    // every fourth line is the hub's own work (no run), with a purpose on every other one of those
    ...(i % 4 === 0 ? { run: undefined, ...(i % 8 === 0 ? { purpose: 'search' } : {}) } : {}),
  })));
});
afterEach(async () => {
  await base.close();
});

const rule = (target: BudgetRule['target'], period: BudgetRule['period']): BudgetRule => ({ id: IDS.budget.parse('bgt_1'), target, period, maxCost: 1, onLimit: 'refuse', setBy: actorId(1) });

describe('ledger spend', () => {
  it('adds up a budget\'s lines without reading them', async () => {
    const spend = new LedgerSpend(store);
    const all = await spend.used(rule({ scope: 'hub' }, 'all-time'), { now: 5_000 });
    expect(all.calls).toBe(1_200);
    expect(all.tokens).toBe(2_400);
    expect(all.cost).toBeCloseTo(12);
    const fn = await spend.used(rule({ scope: 'fn', fn: qualify('hub', 'fn1') }, { window: 200 }), { now: 2_200 });
    // lines at 2_001..2_199 of fn1: i = 1_001..1_199 with i % 3 = 1
    expect(fn.calls).toBe(66);
    expect((await spend.used(rule({ scope: 'user', user: actorId(7) }, 'all-time'), { now: 5_000 })).calls).toBe(0);
    expect(store.read('ledger')).toBe(0);
  });

  it('adds up the hub\'s own work by purpose without reading its lines', async () => {
    const DAY = 86_400_000;
    const work = await hubWorkSpend(store, 2_199 + DAY - 100);
    // the day holds lines at 2_100.., the month every line; 300 lines have no run, half with purpose `search`
    expect(work.month.map((p) => [p.purpose, p.calls])).toEqual([['hub', 150], ['search', 150]]);
    expect(work.day.map((p) => p.calls).reduce((a, b) => a + b, 0)).toBe(25);
    expect(store.read('ledger')).toBe(0);
  });
});
