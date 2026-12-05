/**
 * Context cost attribution: a settled line with an attribution writes its shares (split by weight), the day's rollup
 * (one call per line in each row it touches) and its receipt; context group budgets count a group and every group
 * under it, source budgets their source; a line without one writes nothing.
 */
import { describe, expect, it } from 'vitest';
import { ActorId, BudgetId, ContextReceiptId, ModelCallId, QualifiedName, type ContextGroupRecord, type LedgerEntry } from '@fnloom/core';
import { ReadCountingStore, RecordingBus, testStore } from '../testing.ts';
import { HubLedger } from '../execution/ledger.ts';
import { LedgerSpend } from '../execution/spend.ts';
import { testSettings } from '../execution/testing.ts';
import { shareRows } from './spend.ts';
import { contextReach, coversContext, groupReader } from './scope.ts';
import { contextUsed } from './budgets.ts';

const ALICE = ActorId.parse('act_alice');
const CALL = ModelCallId.parse('mdl_1');
const A = QualifiedName.parse('hub/a');
const B = QualifiedName.parse('hub/b');
const DAY = 86_400_000;
const AT = Date.UTC(2026, 11, 4, 12);

function group(id: string, parent?: string): ContextGroupRecord {
  const rule = { visibility: 'public' as const, with: [] };
  return { id, name: id, ...(parent === undefined ? {} : { parent }), owner: ALICE, view: rule, add: rule, manage: rule, createdBy: ALICE, createdAt: 0, updatedAt: 0 };
}

async function rig(now = AT) {
  const store = await testStore();
  let n = 0;
  const ledger = new HubLedger({ store, bus: new RecordingBus(), clock: () => now, random: () => String(++n), settings: testSettings() }, new LedgerSpend(store));
  await store.table('contextGroups').putAll([group('shared'), group('grp_team', 'shared'), group('grp_sub', 'grp_team')]);
  return { store, ledger };
}

const line = (fields: Partial<LedgerEntry> = {}): Omit<LedgerEntry, 'id' | 'at'> => ({ cost: 0.3, tokens: 300, actor: ALICE, model: 'small', modelCall: CALL, purpose: 'ctx_crawl', ...fields });

describe('context spend', () => {
  it('splits a line into shares by weight, each share in its own group', () => {
    const rows = shareRows({ ...line(), id: 'led_1', at: AT, attribution: { op: 'crawl', actor: ALICE } }, [
      { item: A, group: 'grp_team', weight: 1 }, { item: B, group: 'grp_sub', weight: 2 },
    ]);
    expect(rows.map((row) => [row.item, row.group, Number(row.cost.toFixed(4)), Number(row.share.toFixed(4))])).toEqual([[A, 'grp_team', 0.1, 0.3333], [B, 'grp_sub', 0.2, 0.6667]]);
    expect(rows.every((row) => row.op === 'crawl' && row.actor === ALICE && row.call === CALL)).toBe(true);
  });

  it('writes shares, the day rollup and the receipt for an attributed line, and nothing for one without', async () => {
    const { store, ledger } = await rig();
    const receipt = ContextReceiptId.parse('crc_1');
    await store.table('contextReceipts').put({
      id: receipt, kind: 'import', group: 'grp_team', by: ALICE, status: 'running', startedAt: AT, files: { seen: 0, decided: 0, imported: 0, removed: 0 }, cost: 0, calls: 0, computeMs: 0, byOp: {},
    });
    await ledger.record(line({ attribution: { op: 'wording', group: 'grp_team', item: A, receipt } }));
    await ledger.record(line({ attribution: { op: 'crawl' } }), [{ item: A, group: 'grp_team', weight: 1 }, { item: B, group: 'grp_team', weight: 1 }]);
    await ledger.record(line({ cost: 1 }));
    expect(await store.table('modelCallShares').count()).toBe(3);
    const days = (await store.table('contextSpendDaily').find({ limit: 10 })).items;
    const team = days.filter((day) => day.group === 'grp_team');
    // the crawl's two shares in one rollup row: one call, its whole cost
    expect(team.map((day) => [day.day, day.op, Number(day.cost.toFixed(4)), day.calls]).sort()).toEqual([['2026-12-04', 'crawl', 0.3, 1], ['2026-12-04', 'wording', 0.3, 1]]);
    const after = await store.table('contextReceipts').get(receipt);
    expect(after?.cost).toBeCloseTo(0.3);
    expect(after?.byOp).toEqual({ wording: 0.3 });
    expect(after?.calls).toBe(1);
  });

  it('counts a compute line as computer time, not a call', async () => {
    const { store, ledger } = await rig();
    await ledger.record({ cost: 0.01, tokens: 0, actor: ALICE, purpose: 'compute', computeMs: 1500, attribution: { op: 'convert', group: 'grp_team', source: 'src_drive' } });
    const [day] = (await store.table('contextSpendDaily').find({ limit: 10 })).items;
    expect(day).toMatchObject({ op: 'convert', source: 'src_drive', calls: 0, computeMs: 1500 });
  });

  it('covers a group budget for work in the group or under it, and a source budget for its source', async () => {
    const { store } = await rig();
    const groupOf = await groupReader(store, ['grp_sub']);
    const reach = contextReach({ op: 'crawl' }, [{ group: 'grp_sub', weight: 1 }, { source: 'src_zip', weight: 1 }], groupOf);
    expect([...reach.groups].sort()).toEqual(['grp_sub', 'grp_team', 'shared']);
    expect(coversContext({ scope: 'contextGroup', group: 'grp_team' }, reach)).toBe(true);
    expect(coversContext({ scope: 'contextGroup', group: 'people' }, reach)).toBe(false);
    expect(coversContext({ scope: 'source', source: 'src_zip' }, reach)).toBe(true);
    expect(coversContext({ scope: 'source', source: 'src_other' }, reach)).toBe(false);
  });

  it('refuses hub work over a context group budget, and counts the group and every group under it', async () => {
    const { store, ledger } = await rig();
    await ledger.record(line({ cost: 0.9, attribution: { op: 'wording', group: 'grp_sub' } }));
    await store.table('budgets').put({ id: BudgetId.parse('bgt_team'), target: { scope: 'contextGroup', group: 'grp_team' }, period: { window: DAY }, maxCost: 1, onLimit: 'refuse', setBy: ALICE });
    const rule = await store.table('budgets').get(BudgetId.parse('bgt_team'));
    if (rule === undefined) throw new Error('no budget');
    expect((await ledger.used(rule, { now: AT + 1 })).cost).toBeCloseTo(0.9);
    const refused = await ledger.reserveWork({ work: { purpose: 'ctx_crawl', actor: ALICE, attribution: { op: 'crawl', group: 'grp_sub' } }, estimate: 0.5, model: 'small' });
    expect(refused.ok).toBe(false);
    // work in another group is not held against it
    const elsewhere = await ledger.reserveWork({ work: { purpose: 'ctx_crawl', actor: ALICE, attribution: { op: 'crawl', group: 'people' } }, estimate: 0.5, model: 'small' });
    expect(elsewhere.ok).toBe(true);
    // all time: read from the daily rollup
    await store.table('budgets').put({ ...rule, period: 'all-time' });
    expect((await ledger.used({ ...rule, period: 'all-time' }, { now: AT + 1 })).cost).toBeCloseTo(0.9);
  });

  it("adds up a group budget in the database: no share or rollup rows read, only the subtree's groups, each line once", async () => {
    const { store, ledger } = await rig();
    // groups elsewhere in the tree, and spend in them
    await store.table('contextGroups').putAll(Array.from({ length: 300 }, (_, i) => group(`grp_other${String(i)}`, 'documents')));
    for (let i = 0; i < 40; i++) await ledger.record(line({ cost: 1, attribution: { op: 'crawl', group: `grp_other${String(i)}` } }));
    // one line split over two groups under grp_team: its cost once in all, one call
    await ledger.record(line({ cost: 0.6, attribution: { op: 'crawl' } }), [{ group: 'grp_team', weight: 1 }, { group: 'grp_sub', weight: 2 }]);
    await ledger.record(line({ cost: 0.2, attribution: { op: 'wording', group: 'grp_sub' } }));
    const counting = new ReadCountingStore(store);
    const windowed = await contextUsed(counting, { scope: 'contextGroup', group: 'grp_team' }, AT - DAY);
    expect(windowed.cost).toBeCloseTo(0.8);
    expect(windowed.calls).toBe(2);
    expect(windowed.tokens).toBeCloseTo(600);
    const allTime = await contextUsed(counting, { scope: 'contextGroup', group: 'grp_team' }, undefined);
    expect(allTime.cost).toBeCloseTo(0.8);
    expect(allTime.calls).toBe(3);
    expect(counting.read('modelCallShares')).toBe(0);
    expect(counting.read('contextSpendDaily')).toBe(0);
    expect(counting.read('ledger')).toBe(0);
    // the subtree, one level at a time: grp_team's one child, for each of the two reads
    expect(counting.read('contextGroups')).toBe(2);
    const source = await contextUsed(counting, { scope: 'source', source: 'src_none' }, AT - DAY);
    expect(source).toEqual({ cost: 0, tokens: 0, calls: 0 });
    // a budget that caps calls counts the split line once all time too (the rollup has it in two rows)
    expect((await contextUsed(counting, { scope: 'contextGroup', group: 'grp_team' }, undefined, { exactCalls: true })).calls).toBe(2);
    expect(counting.read('ledger') + counting.read('modelCallShares')).toBe(0);
  });

  it('adds up an open subtree (a well-known parent) without reading every group spend names', async () => {
    const { store, ledger } = await rig();
    // a group made under a person's own group (which has no row), and spend in many people's groups and elsewhere
    await store.table('contextGroups').put(group('grp_mine', 'people/act_alice'));
    await ledger.record(line({ cost: 0.25, attribution: { op: 'wording', group: 'grp_mine' } }));
    for (let i = 0; i < 30; i++) await ledger.record(line({ cost: 0.01, attribution: { op: 'wording', group: `people/act_p${String(i)}` } }));
    await ledger.record(line({ cost: 5, attribution: { op: 'wording', group: 'grp_team' } }));
    await ledger.record(line({ cost: 7, attribution: { op: 'wording', group: 'peoplex' } }));
    const counting = new ReadCountingStore(store);
    for (const since of [AT - DAY, undefined]) {
      expect((await contextUsed(counting, { scope: 'contextGroup', group: 'people' }, since)).cost).toBeCloseTo(0.25 + 0.3);
    }
    // the spend's groups are never read into the hub to be checked one by one
    expect(counting.read('contextGroups')).toBe(0);
    expect(counting.read('contextSpendDaily') + counting.read('modelCallShares')).toBe(0);
  });

  it("counts a well-known group's children that have no row (a person's own group) under it", async () => {
    const { store, ledger } = await rig();
    await ledger.record(line({ cost: 0.4, attribution: { op: 'wording', group: 'people/act_alice' } }));
    await ledger.record(line({ cost: 0.1, attribution: { op: 'wording', group: 'grp_team' } }));
    expect((await contextUsed(store, { scope: 'contextGroup', group: 'people' }, AT - DAY)).cost).toBeCloseTo(0.4);
    expect((await contextUsed(store, { scope: 'contextGroup', group: 'people' }, undefined)).cost).toBeCloseTo(0.4);
    expect((await contextUsed(store, { scope: 'contextGroup', group: 'people/act_alice' }, AT - DAY)).calls).toBe(1);
  });

  it("reads only the groups on a call's line up the tree to see which budgets cover it", async () => {
    const { store } = await rig();
    await store.table('contextGroups').putAll(Array.from({ length: 300 }, (_, i) => group(`grp_other${String(i)}`, 'documents')));
    const counting = new ReadCountingStore(store);
    const reach = contextReach({ op: 'crawl', group: 'grp_sub' }, undefined, await groupReader(counting, ['grp_sub']));
    expect([...reach.groups].sort()).toEqual(['grp_sub', 'grp_team', 'shared']);
    expect(counting.read('contextGroups')).toBe(3);
  });
});
