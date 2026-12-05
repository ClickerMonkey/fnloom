/**
 * The Context page's views on a real store: the Costs tab's rollups for a group and those under it (or the group
 * alone), stacked by kind of work, with every breakdown, the costliest items, cost per used item, a group budget with
 * its forecast and a receipt; usage counted per item per day; a saved trace listed and pruned; Activity's entries; a
 * thumbs down passing to the items a turn's trace kept; health's coverage gap; and a person who doesn't manage a group
 * seeing only their own spend.
 */
import { describe, expect, it } from 'vitest';
import { ActorId, BudgetId, ContextReceiptId, ContextTraceId, QualifiedName, TurnId, type ContextGroupView, type LedgerEntry } from '@fnloom/core';
import { RecordingBus, memoryLog, testStore } from '../testing.ts';
import { HubLedger } from '../execution/ledger.ts';
import { LedgerSpend } from '../execution/spend.ts';
import { ALICE_INFO, testSettings } from '../execution/testing.ts';
import { contextRecord } from '../contextor/testing.ts';
import { ContextInsight } from './index.ts';
import { topicOf } from './views.ts';

const ADA = ActorId.parse('act_ada');
const BOB = ActorId.parse('act_bob');
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 4, 12);
const ITEM = QualifiedName.parse('memory/holiday-pay');

const view = (id: string, level: ContextGroupView['level'], parent?: string): ContextGroupView => ({
  id, name: id, ...(parent === undefined ? {} : { parent }), owner: ADA, level, path: parent === undefined ? [id] : [parent, id], items: 0, proposals: 0, wellKnown: false,
});

async function rig(level: ContextGroupView['level'] = 'manage', has?: (capability: string) => boolean) {
  const store = await testStore();
  const bus = new RecordingBus();
  let n = 0;
  const ledger = new HubLedger({ store, bus, clock: () => NOW, random: () => String(++n), settings: testSettings() }, new LedgerSpend(store));
  const groups = [view('shared', level), view('grp_hr', level, 'shared'), view('documents', level)];
  const rule = { visibility: 'public' as const, with: [] };
  await store.table('contextGroups').put({ id: 'grp_hr', name: 'HR', parent: 'shared', owner: ADA, view: rule, add: rule, manage: rule, createdBy: ADA, createdAt: 0, updatedAt: 0 });
  const insight = new ContextInsight({
    store, clock: () => NOW, log: memoryLog().log, bus, days: 14, spend: () => new LedgerSpend(store),
    owners: () => ({ tree: () => Promise.resolve({ groups }) }),
    catalog: () => ({ context: () => Promise.resolve(undefined) }), decider: () => ({ model: () => Promise.resolve({ problem: 'none' }), ask: () => Promise.reject(new Error('none')) }),
    search: () => ({ search: () => Promise.resolve({ items: [] }) }), access: () => Promise.reject(new Error('unused')), llm: () => ({ chat: () => Promise.reject(new Error('unused')) }),
    explainModel: () => Promise.resolve(undefined), has,
  });
  return { store, ledger, insight, bus };
}

const line = (fields: Partial<LedgerEntry>): Omit<LedgerEntry, 'id' | 'at'> => ({ cost: 0.1, tokens: 100, actor: ADA, model: 'small', modelCall: 'mdl_1', purpose: 'x', ...fields });

describe('the Costs tab', () => {
  it('adds up a group and the groups under it, stacked, with every breakdown, the top items, budgets and receipts', async () => {
    const { store, ledger, insight } = await rig();
    await ledger.record(line({ cost: 0.3, attribution: { op: 'wording', group: 'shared', owner: ADA, item: ITEM, actor: ADA } }));
    await ledger.record(line({ cost: 0.2, attribution: { op: 'crawl', group: 'grp_hr', owner: BOB, source: 'src_drive', actor: BOB } }));
    await ledger.record(line({ cost: 5, attribution: { op: 'embed', group: 'documents', owner: ADA } }));
    await store.table('budgets').put({ id: BudgetId.parse('bgt_shared'), target: { scope: 'contextGroup', group: 'shared' }, period: { window: 30 * DAY }, maxCost: 1, onLimit: 'ask', setBy: ADA });
    await store.table('contextReceipts').put({
      id: ContextReceiptId.parse('crc_1'), kind: 'import', group: 'grp_hr', by: ADA, status: 'done', startedAt: NOW - DAY, files: { seen: 3, decided: 3, imported: 2, removed: 0 }, cost: 0.2, calls: 2, computeMs: 0, byOp: {},
    });
    await insight.usage.bump('loaded', [ITEM]);
    const costs = await insight.costs.view({ group: 'shared', days: 30, bucket: 'day', stack: 'op' }, { actor: ADA, admin: false });
    expect(costs.total).toBeCloseTo(0.5);
    expect(costs.series).toHaveLength(31);
    expect(costs.series.at(-1)?.parts).toEqual({ wording: 0.3, crawl: 0.2 });
    expect(costs.keys.map((key) => key.label)).toEqual(['Wording items', 'Context crawls']);
    expect(costs.by.group.map((slice) => [slice.key, Number(slice.cost.toFixed(2))])).toEqual([['shared', 0.3], ['grp_hr', 0.2]]);
    expect(costs.by.source.map((slice) => slice.label)).toEqual(['No source', 'src_drive']);
    expect(costs.top.items.map((slice) => slice.key)).toEqual([ITEM]);
    expect(costs.perUseful.find((one) => one.key === '')).toMatchObject({ used: 1, items: 1 });
    expect(costs.budgets).toHaveLength(1);
    expect(costs.budgets[0]?.spent).toBeCloseTo(0.5);
    expect(costs.receipts.map((one) => one.id)).toEqual(['crc_1']);
    // just this group
    const alone = await insight.costs.view({ group: 'shared', justThisGroup: true, days: 30, bucket: 'week', stack: 'group' }, { actor: ADA, admin: false });
    expect(alone.total).toBeCloseTo(0.3);
  });

  it('shows someone who only views a group the spend on their own items', async () => {
    const { ledger, insight } = await rig('view');
    await ledger.record(line({ cost: 0.3, attribution: { op: 'wording', group: 'shared', owner: ADA } }));
    await ledger.record(line({ cost: 0.2, attribution: { op: 'wording', group: 'shared', owner: BOB } }));
    expect((await insight.costs.view({ group: 'shared', days: 30, bucket: 'day', stack: 'op' }, { actor: BOB, admin: false })).total).toBeCloseTo(0.2);
  });
});

describe('usage, traces, activity, feedback and health', () => {
  it('counts uses per item per day and adds them up over a window', async () => {
    const { insight } = await rig();
    await insight.usage.bump('searched', [ITEM, ITEM]);
    await insight.usage.bump('loaded', [ITEM]);
    expect(await insight.usage.of([ITEM], 90)).toEqual([expect.objectContaining({ item: ITEM, searched: 1, loaded: 1, lastAt: NOW })]);
  });

  it('saves a trace, lists it by turn, passes a thumbs down to what it kept, shows it as a gap and as activity, and prunes it past its days', async () => {
    const { store, insight } = await rig();
    const turn = TurnId.parse('trn_1');
    await store.table('turns').put({
      id: turn, actor: ADA, user: { ...ALICE_INFO, id: ADA }, time: { now: 0, timeZone: 'UTC', local: '' }, status: 'done',
      limits: { priority: 'interactive', priorityFrom: { default: 'hub' }, turn: { cost: 1, time: 1 }, budgets: [] }, cost: 0, errors: 'feed-back', createdAt: 0,
    });
    const built = insight.tracer.builder('search', ADA);
    Object.assign(built.trace, { turn, text: 'Where do visitors park?', group: 'shared' });
    built.trace.search = { hits: [], judged: true, ms: 1, cost: 0 };
    await insight.tracer.save(built.finish());
    const kept = insight.tracer.builder('crawl', ADA);
    Object.assign(kept.trace, { turn, text: 'holiday pay' });
    kept.trace.nodes.push({ id: '0:>memory/holiday-pay', name: ITEM, depth: 0, via: 'start', loaded: true });
    await insight.tracer.save(kept.finish());
    const listed = await insight.tracer.list({ turn }, { actor: ADA, admin: true }, () => Promise.resolve(true));
    expect(listed.items).toHaveLength(2);
    const vote = await insight.views.vote({ turn, vote: 'down', note: 'Wrong rate' }, { actor: ADA, admin: true });
    expect(vote.items).toEqual([ITEM]);
    // the vote's items are kept a row each with it, so Review and Activity find it by the items' groups
    expect((await store.table('contextFeedbackItems').find({ where: { feedback: vote.id }, limit: 5 })).items).toEqual([{ feedback: vote.id, item: ITEM }]);
    // a second vote replaces the first, and its item rows
    expect((await insight.views.vote({ turn, vote: 'down' }, { actor: ADA, admin: true })).id).toBe(vote.id);
    expect(await store.table('contextFeedbackItems').count({ feedback: vote.id })).toBe(1);
    await store.table('context').put({ ...contextRecord(ITEM), group: 'shared' });
    expect((await insight.views.feedback({}, { actor: ADA, admin: true })).items.map((one) => one.id)).toEqual([vote.id]);
    expect((await insight.usage.of([ITEM], 90))[0]?.disliked).toBe(1);
    const health = await insight.views.health({ group: 'shared' }, { actor: ADA, admin: true });
    expect(health.gaps.map((gap) => gap.topic)).toEqual([topicOf('Where do visitors park?')]);
    const activity = await insight.activity.view({ group: 'shared', days: 30, limit: 50 }, { actor: ADA, admin: true });
    expect(activity.entries.map((entry) => entry.kind)).toContain('trace');
    await store.table('contextTraces').update(ContextTraceId.parse(listed.items[0]?.id ?? 'ctr_x'), { until: NOW - 1 });
    expect(await insight.tracer.prune()).toBe(1);
  });
});

describe('the Contributors tab', () => {
  it('is refused on a hub without the edition that includes it', async () => {
    const { insight } = await rig('manage', () => false);
    await expect(insight.views.contributors({ group: 'shared', days: 30 }, { actor: ADA, admin: true })).rejects.toMatchObject({ status: 403, code: 'PRO_ONLY' });
    const on = await rig('manage', (capability) => capability === 'people.manage');
    await expect(on.insight.views.contributors({ group: 'shared', days: 30 }, { actor: ADA, admin: true })).resolves.toMatchObject({ rows: [] });
  });
});

describe('a group budget set by its managers, and the Context page choices kept per person', () => {
  it('lets a manager set and clear their group’s budget, never above one that covers it, and tells the audit', async () => {
    const { store, insight, bus } = await rig();
    await store.table('budgets').put({ id: BudgetId.parse('bgt_hub'), target: { scope: 'hub' }, period: { window: 30 * DAY }, maxCost: 10, onLimit: 'refuse', setBy: ADA });
    await store.table('budgets').put({ id: BudgetId.parse('bgt_shared'), target: { scope: 'contextGroup', group: 'shared' }, period: { window: 30 * DAY }, maxCost: 2, onLimit: 'ask', setBy: ADA });
    // grp_hr is under shared: shared's $2 is the ceiling
    await expect(insight.budgets.set({ group: 'grp_hr', maxCost: 3, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false }))
      .rejects.toThrow('$3.00 is more than the shared group’s budget of $2.00'.replace('’', "'"));
    const { rule } = await insight.budgets.set({ group: 'grp_hr', maxCost: 1.5, days: 7, onLimit: 'wait' }, { actor: BOB, admin: false });
    expect(rule).toMatchObject({ target: { scope: 'contextGroup', group: 'grp_hr' }, period: { window: 7 * DAY }, maxCost: 1.5, onLimit: 'wait', setBy: BOB });
    // set again: the same rule, changed
    const again = await insight.budgets.set({ group: 'grp_hr', maxCost: 1, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false });
    expect(again.rule?.id).toBe(rule?.id);
    expect(await store.table('budgets').count()).toBe(3);
    expect(await insight.budgets.clear({ group: 'grp_hr' }, { actor: BOB, admin: false })).toEqual({ removed: true });
    expect(await store.table('budgets').count()).toBe(2);
    expect(bus.of('permission.changed').map((event) => [event.by, event.change])).toEqual([
      [BOB, { kind: 'context-budget', group: 'grp_hr', action: 'set', maxCost: 1.5, days: 7 }],
      [BOB, { kind: 'context-budget', group: 'grp_hr', action: 'set', maxCost: 1, days: 30 }],
      [BOB, { kind: 'context-budget', group: 'grp_hr', action: 'cleared' }],
    ]);
  });

  it('compares budgets over the same length of time', async () => {
    const { store, insight } = await rig();
    // $1 a day lets $30 through over 30 days, not $1
    await store.table('budgets').put({ id: BudgetId.parse('bgt_hub'), target: { scope: 'hub' }, period: { window: DAY }, maxCost: 1, onLimit: 'refuse', setBy: ADA });
    await expect(insight.budgets.set({ group: 'shared', maxCost: 20, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false })).resolves.toMatchObject({ rule: { maxCost: 20 } });
    await expect(insight.budgets.set({ group: 'grp_hr', maxCost: 25, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false }))
      .rejects.toThrow("$25.00 is more than the shared group's budget of $20.00 over 30 days");
    await expect(insight.budgets.set({ group: 'shared', maxCost: 31, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false }))
      .rejects.toThrow('$31.00 is more than the hub budget of $1.00 over 1 day (at most $30.00 over 30 days)');
  });

  it('lowers the budgets of groups under one that is lowered, and says so', async () => {
    const { store, insight, bus } = await rig();
    await insight.budgets.set({ group: 'shared', maxCost: 10, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false });
    await insight.budgets.set({ group: 'grp_hr', maxCost: 8, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false });
    const lowered = await insight.budgets.set({ group: 'shared', maxCost: 5, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false });
    expect(lowered.lowered).toEqual([{ group: 'grp_hr', maxCost: 5 }]);
    const hr = (await store.table('budgets').find({ limit: 10 })).items.find((one) => one.target.scope === 'contextGroup' && one.target.group === 'grp_hr');
    expect(hr?.maxCost).toBe(5);
    expect(bus.of('permission.changed').at(-1)?.change).toEqual({ kind: 'context-budget', group: 'grp_hr', action: 'set', maxCost: 5, days: 30 });
    // one under it that fits stays as it is
    expect((await insight.budgets.set({ group: 'shared', maxCost: 6, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false })).lowered).toBeUndefined();
  });

  it('refuses someone who only views the group', async () => {
    const { insight } = await rig('view');
    await expect(insight.budgets.set({ group: 'shared', maxCost: 1, days: 30, onLimit: 'ask' }, { actor: BOB, admin: false })).rejects.toThrow('only a manager');
    await expect(insight.budgets.clear({ group: 'shared' }, { actor: BOB, admin: false })).rejects.toThrow('only a manager');
  });

  it('keeps "Just this group" on the hub per person, off until chosen', async () => {
    const { insight } = await rig();
    expect(await insight.budgets.prefs(ADA)).toEqual({ justThisGroup: false });
    await insight.budgets.setPrefs({ justThisGroup: true }, ADA);
    expect(await insight.budgets.prefs(ADA)).toEqual({ justThisGroup: true });
    expect(await insight.budgets.prefs(BOB)).toEqual({ justThisGroup: false });
  });
});
