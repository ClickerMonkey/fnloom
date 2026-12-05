/**
 * The data steps that copy what rows keep inside JSON into the columns and rows the database filters by: each fills
 * every page of a table (more than one store page here), only what is missing, and a second run changes nothing.
 */
import { describe, expect, it } from 'vitest';
import { ActorId, ContextChangeId, ContextFeedbackId, QualifiedName, TurnId, type ContextChangeRecord } from '@fnloom/core';
import { contextRecord } from '../contextor/testing.ts';
import { testStore } from '../testing.ts';
import { fillChangeGroups, fillFeedbackItems } from './column-fills.ts';
import { allRows } from './rows.ts';

const ADA = ActorId.parse('act_ada');
const name = (n: number): QualifiedName => QualifiedName.parse(`memory/item-${String(n)}`);

describe('the column fills', () => {
  it('give each change its group then: its version’s, else its item’s now; none for an item that is gone', async () => {
    const store = await testStore();
    await store.table('context').putAll(Array.from({ length: 10 }, (_, n) => ({ ...contextRecord(name(n)), group: `grp_${String(n % 2)}` })));
    const change = (n: number, item: number, fields: Partial<ContextChangeRecord> = {}): ContextChangeRecord => ({
      id: ContextChangeId.parse(`cch_${String(n).padStart(5, '0')}`), name: name(item), action: 'edit', by: ADA, number: n + 1, at: n, ...fields,
    });
    const versioned = { ...contextRecord(name(3)), group: 'grp_moved' };
    // 1200 changes: three store pages; one with a version in another group, one of an item that is gone
    await store.table('contextChanges').putAll([
      ...Array.from({ length: 1198 }, (_, n) => change(n, n % 10)),
      change(1198, 3, { snapshot: { decl: versioned.decl, status: 'active', group: 'grp_moved' } }), change(1199, 99),
    ]);
    expect(await fillChangeGroups(store)).toBe(1199);
    const rows = await allRows(store.table('contextChanges'), { where: {}, unread: { snapshot: undefined } });
    expect(rows.filter((one) => one.group === 'grp_0')).toHaveLength(599);
    expect(rows.find((one) => one.number === 1199)?.group).toBe('grp_moved');
    expect(rows.find((one) => one.number === 1200)?.group).toBeUndefined();
    expect(await fillChangeGroups(store)).toBe(0);
  });

  it('give each vote a row per item it used', async () => {
    const store = await testStore();
    await store.table('contextFeedback').putAll(Array.from({ length: 700 }, (_, n) => ({
      id: ContextFeedbackId.parse(`cfb_${String(n)}`), turn: TurnId.parse(`trn_${String(n)}`), by: ADA, vote: 'down' as const, items: [name(n % 5), name(5 + (n % 3))], at: n,
    })));
    expect(await fillFeedbackItems(store)).toBe(1400);
    expect(await fillFeedbackItems(store)).toBe(1400);
    expect(await store.table('contextFeedbackItems').count()).toBe(1400);
    expect(await store.table('contextFeedbackItems').count({ item: name(0) })).toBe(140);
  });
});
