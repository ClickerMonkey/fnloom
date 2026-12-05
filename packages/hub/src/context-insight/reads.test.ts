/**
 * The Context page's views read what they show, not the whole table: a scope's groups, windows, kinds and people are
 * asked of the database, spend is added up by it, and newest-first lists read only a page or so. Each view runs on a
 * store with a large group outside the scope (`documents`), counting the rows each table's reads bring into the hub.
 */
import { describe, expect, it } from 'vitest';
import {
  ActorId, ContextChangeId, ContextFeedbackId, ContextTraceId, QualifiedName, TurnId, type ContextChangeRecord, type ContextFeedbackRecord, type ContextGroupView, type ContextRecord,
  type ContextSpendDay, type ContextTrace, type ModelCallShare,
} from '@fnloom/core';
import { RecordingBus, ReadCountingStore, memoryLog, testStore } from '../testing.ts';
import { LedgerSpend } from '../execution/spend.ts';
import { contextRecord } from '../contextor/testing.ts';
import type { HubStore } from '../store/index.ts';
import { fillChangeGroups, fillFeedbackItems } from '../store/column-fills.ts';
import { ContextInsight } from './index.ts';

const ADA = ActorId.parse('act_ada');
const BOB = ActorId.parse('act_bob');
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 4, 12);
/** Rows outside the scope, per table. */
const MANY = 300;

const view = (id: string, parent?: string): ContextGroupView => ({
  id, name: id, ...(parent === undefined ? {} : { parent }), owner: ADA, level: 'manage', path: parent === undefined ? [id] : [parent, id], items: 0, proposals: 0, wellKnown: false,
});

const name = (group: string, n: number): QualifiedName => QualifiedName.parse(`memory/${group.replace(/[^a-z]/g, '')}-${String(n)}`);
const item = (group: string, n: number, fields: Partial<ContextRecord> = {}): ContextRecord => ({ ...contextRecord(name(group, n)), group, updatedAt: NOW - n * DAY, ...fields });

let changes = 0;
const change = (record: ContextRecord, action: ContextChangeRecord['action'], by: ActorId, at: number): ContextChangeRecord => ({
  id: ContextChangeId.parse(`cch_${String(++changes)}`), name: record.name, action, by, number: changes, at,
});

const share = (n: number, group: string, cost: number, actor: string): ModelCallShare => ({
  id: `led_${group}${String(n)}:0`, ledger: `led_${group}${String(n)}`, call: `mdl_${String(n)}`, at: NOW - DAY, op: 'wording', group, owner: ADA, source: '', item: name(group, n % 5),
  actor, model: 'small', share: 1, cost, tokens: 10,
});

const day = (group: string, actor: string, cost: number): ContextSpendDay => ({
  day: '2026-12-03', group, owner: ADA, source: '', op: 'wording', model: 'small', actor, cost, tokens: 10, calls: 1, computeMs: 0, updatedAt: NOW,
});

const trace = (n: number, kind: ContextTrace['kind'], group: string, at: number): ContextTrace => ({
  id: ContextTraceId.parse(`ctr_${group.replace(/[^a-z]/g, '')}${String(n)}`), kind, status: 'done', by: ADA, group, text: `question ${String(n)}`, nodes: [], calls: [], cost: 0, tokens: 0, ms: 1, at, until: NOW + DAY,
});

/** A store with a scope (`shared` and `grp_hr` under it: 6 items) and a large group outside it (`documents`). */
async function seeded(): Promise<HubStore> {
  const store = await testStore();
  const inside = [...Array.from({ length: 5 }, (_, n) => item('grp_hr', n)), item('shared', 0, { validUntil: NOW - 1 })];
  const outside = Array.from({ length: MANY }, (_, n) => item('documents', n));
  await store.table('context').putAll([...inside, ...outside]);
  // made long ago; the scope's items edited by Bob in the window, the others' edits older but still in it
  await store.table('contextChanges').putAll([
    ...[...inside, ...outside].map((record) => change(record, 'create', ADA, NOW - 200 * DAY)),
    ...inside.flatMap((record) => Array.from({ length: 5 }, (_, k) => change(record, 'edit', BOB, NOW - DAY + k))),
    ...outside.map((record) => change(record, 'edit', ADA, NOW - 2 * DAY)),
  ]);
  await store.table('modelCallShares').putAll([share(1, 'grp_hr', 0.25, BOB), share(2, 'shared', 0.5, ADA), ...Array.from({ length: MANY }, (_, n) => share(n, 'documents', 1, ADA))]);
  await store.table('contextSpendDaily').putAll([day('grp_hr', BOB, 0.25), day('shared', ADA, 0.5), ...Array.from({ length: MANY }, (_, n) => day('documents', `act_${String(n)}`, 1))]);
  await store.table('contextTraces').putAll([
    ...Array.from({ length: 3 }, (_, n) => trace(n, 'search', 'shared', NOW - 10 - n)), ...Array.from({ length: MANY }, (_, n) => trace(n, 'test', 'documents', NOW - DAY - n)),
  ]);
  const vote = (n: number, items: QualifiedName[], at: number): ContextFeedbackRecord => ({ id: ContextFeedbackId.parse(`cfb_${String(n)}`), turn: TurnId.parse(`trn_${String(n)}`), by: ADA, vote: 'down', items, at });
  await store.table('contextFeedback').putAll([vote(0, [name('grp_hr', 1)], NOW - 1), ...Array.from({ length: MANY }, (_, n) => vote(n + 1, [name('documents', n)], NOW - DAY - n))]);
  for (const actor of [ADA, BOB]) await store.table('actors').put({ id: actor, kind: 'user', name: actor === ADA ? 'Ada' : 'Bob', about: '', email: `${actor}@example.com`, role: 'member', createdAt: 0, disabled: false });
  // the rows above are stored as before changes kept their group and votes their items: the data steps fill them
  await fillChangeGroups(store);
  await fillFeedbackItems(store);
  return store;
}

/** The insight services on a counting store. */
function insightOn(store: HubStore): ContextInsight {
  const groups = [view('shared'), view('grp_hr', 'shared'), view('documents')];
  return new ContextInsight({
    store, clock: () => NOW, log: memoryLog().log, bus: new RecordingBus(), days: 14, spend: () => new LedgerSpend(store),
    owners: () => ({ tree: () => Promise.resolve({ groups }) }),
    catalog: () => ({ context: () => Promise.resolve(undefined) }), decider: () => ({ model: () => Promise.resolve({ problem: 'none' }), ask: () => Promise.reject(new Error('none')) }),
    search: () => ({ search: () => Promise.resolve({ items: [] }) }), access: () => Promise.reject(new Error('unused')), llm: () => ({ chat: () => Promise.reject(new Error('unused')) }),
    explainModel: () => Promise.resolve(undefined),
  });
}

const MANAGER = { actor: ADA, admin: false };

describe('the Context page reads its scope, not every row', () => {
  it('counts health in the database', async () => {
    const counting = new ReadCountingStore(await seeded());
    const health = await insightOn(counting).views.health({ group: 'shared' }, MANAGER);
    expect(health).toMatchObject({ items: 6, due: 1, old: 0, stale: 0, unused: 6, newest: NOW, oldest: NOW - 4 * DAY });
    // the newest and the oldest item, one row each
    expect(counting.read('context')).toBe(2);
    expect(counting.read('contextTraces')).toBe(3);
  });

  it('adds up contributors from the scope’s items and the window, never all history', async () => {
    const counting = new ReadCountingStore(await seeded());
    const { rows } = await insightOn(counting).views.contributors({ group: 'shared', days: 30 }, MANAGER);
    expect(rows.map((one) => [one.actor, one.agent, one.added, one.edited, Number(one.cost.toFixed(2))])).toEqual([[BOB, false, 0, 30, 0.25], [ADA, false, 0, 0, 0.5]]);
    expect(rows.find((one) => one.actor === ADA)?.survival90).toBe(1);
    // the scope's items' create changes only, and no spend rows
    expect(counting.read('contextChanges')).toBe(6);
    expect(counting.read('modelCallShares')).toBe(0);
    expect(counting.read('context')).toBe(0);
  });

  it('adds up costs in the database, reading only the scope’s rollup rows and the names it shows', async () => {
    const counting = new ReadCountingStore(await seeded());
    const costs = await insightOn(counting).costs.view({ group: 'shared', days: 30, bucket: 'day', stack: 'op' }, MANAGER);
    expect(costs.total).toBeCloseTo(0.75);
    expect(costs.by.actor.map((slice) => slice.label)).toEqual(['Ada', 'Bob']);
    expect(costs.top.items.map((slice) => [slice.key, slice.calls])).toEqual([[name('shared', 2), 1], [name('grp_hr', 1), 1]]);
    expect(counting.read('modelCallShares')).toBe(0);
    expect(counting.read('contextSpendDaily')).toBe(2);
    expect(counting.read('actors')).toBe(2);
  });

  it('reads a page of activity per kind, newest first', async () => {
    const counting = new ReadCountingStore(await seeded());
    const activity = await insightOn(counting).activity.view({ group: 'shared', days: 30, limit: 5, kinds: ['change', 'proposal', 'trace', 'receipt'] }, MANAGER);
    expect(activity.entries.map((entry) => entry.kind)).toEqual(['trace', 'trace', 'trace', 'change', 'change']);
    expect(activity.more).toBe(true);
    // the page's changes and one more (not the window's 330), the scope's three traces, and no item
    expect(counting.read('contextChanges')).toBe(6);
    expect(counting.read('contextTraces')).toBe(3);
    expect(counting.read('context')).toBe(0);
  });

  it('reads only a scope’s changes, however many newer ones other groups have', async () => {
    const store = await seeded();
    // the scope's oldest change, behind many pages of the large group's newer ones
    const old = item('grp_hr', 1);
    const others = Array.from({ length: 3000 }, (_, n) => item('documents', n % MANY));
    await store.table('contextChanges').putAll([
      { ...change(old, 'move', BOB, NOW - 20 * DAY), group: 'grp_hr' }, ...others.map((record, n) => ({ ...change(record, 'edit', ADA, NOW - 3 * DAY + n), group: 'documents' })),
    ]);
    const counting = new ReadCountingStore(store);
    const insight = insightOn(counting);
    const activity = await insight.activity.view({ group: 'grp_hr', days: 30, limit: 200, kinds: ['change'] }, MANAGER);
    expect(activity.entries).toHaveLength(26);
    expect(activity.entries.at(-1)).toMatchObject({ item: old.name, what: 'moved', group: 'grp_hr' });
    expect(activity.more).toBe(false);
    expect(counting.read('contextChanges')).toBe(26);
    expect(counting.read('context')).toBe(0);
  });

  it('lists a scope’s down votes for Review from the database, reading only them', async () => {
    const store = await seeded();
    const vote = (n: number, items: QualifiedName[], at: number): ContextFeedbackRecord => ({ id: ContextFeedbackId.parse(`cfb_x${String(n)}`), turn: TurnId.parse(`trn_x${String(n)}`), by: ADA, vote: 'down', items, at });
    // an old vote that used one scope item among others, behind 3000 newer votes on the large group
    await store.table('contextFeedback').putAll([vote(0, [name('documents', 2), name('shared', 0)], NOW - 30 * DAY), ...Array.from({ length: 3000 }, (_, n) => vote(n + 1, [name('documents', n % MANY)], NOW - n))]);
    await fillFeedbackItems(store);
    const counting = new ReadCountingStore(store);
    const insight = insightOn(counting);
    const review = await insight.views.feedback({ group: 'shared' }, MANAGER);
    expect(review.items.map((one) => one.id)).toEqual(['cfb_0', 'cfb_x0']);
    expect(counting.read('contextFeedback')).toBe(2);
    expect(counting.read('context')).toBe(0);
    const activity = await insight.activity.view({ group: 'shared', days: 60, limit: 50, kinds: ['feedback'] }, MANAGER);
    expect(activity.entries.map((entry) => entry.id)).toEqual(['cfb_0', 'cfb_x0']);
    expect(activity.more).toBe(false);
  });

  it('lists traces of a kind and of the scope’s groups in the database', async () => {
    const counting = new ReadCountingStore(await seeded());
    const page = await insightOn(counting).tracer.list({ group: 'shared', kind: 'search' }, MANAGER, () => Promise.resolve(true));
    expect(page.items.map((one) => one.id)).toEqual(['ctr_shared0', 'ctr_shared1', 'ctr_shared2']);
    expect(counting.read('contextTraces')).toBe(3);
  });

  it('pages traces with an exact cursor', async () => {
    const insight = insightOn(await seeded());
    const first = await insight.tracer.list({ group: 'shared', limit: 2 }, MANAGER, () => Promise.resolve(true));
    expect(first.items.map((one) => one.id)).toEqual(['ctr_shared0', 'ctr_shared1']);
    const next = await insight.tracer.list({ group: 'shared', limit: 2, cursor: first.cursor }, MANAGER, () => Promise.resolve(true));
    expect(next.items.map((one) => one.id)).toEqual(['ctr_shared2']);
  });

  it('adds up uses per item in the database', async () => {
    const store = await seeded();
    const insight = insightOn(store);
    await insight.usage.bump('loaded', [name('grp_hr', 1)]);
    await insight.usage.bump('searched', [name('grp_hr', 1), name('shared', 0)]);
    const counting = new ReadCountingStore(store);
    const used = await insightOn(counting).usage.used(NOW - DAY);
    expect(used.get(name('grp_hr', 1))).toMatchObject({ loaded: 1, searched: 1 });
    expect(counting.read('contextUsageDaily')).toBe(0);
  });
});
