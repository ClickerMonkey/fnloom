import { ActorId, QualifiedName, SessionId, type Actor, type ContextGroupRecord, type ContextRecord, type ShareRule } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { FixtureCatalog } from '../chat/testing.ts';
import { contextRecord } from '../contextor/testing.ts';
import { StoreAccessService } from '../access/service.ts';
import { seesContextAs } from '../access/scope.ts';
import { CONTEXT_COLUMNS } from '../query/columns.ts';
import { ReadCountingStore, RecordingBus, testStore } from '../testing.ts';
import { rebuildGroupTree } from './context-tree.ts';
import type { HubStore } from './index.ts';
import { allRows } from './rows.ts';
import { contextVisible } from './visibility.ts';

const HUB = ActorId.parse('act_hub');
const ADA = ActorId.parse('act_ada');
const BEN = ActorId.parse('act_ben');
const CAL = ActorId.parse('act_cal');
const DOT = ActorId.parse('act_dot');
const TEAM = ActorId.parse('act_team');
const CREW = ActorId.parse('act_crew');
const PEOPLE = [ADA, BEN, CAL, DOT];
const groupsOf = (actor: ActorId): ActorId[] => (actor === CAL || actor === DOT ? [TEAM] : actor === BEN ? [CREW] : []);

const person = (id: ActorId, role: 'admin' | 'member'): Actor => ({ id, kind: 'user', name: id, email: `${id}@x`, role, about: '', createdAt: 0, disabled: false });
const rule = (visibility: ShareRule['visibility'], ...with_: ActorId[]): ShareRule => ({ visibility, with: visibility === 'shared' ? with_ : [] });
const group = (id: string, fields: Partial<ContextGroupRecord> = {}): ContextGroupRecord => ({
  id, name: id, owner: HUB, view: rule('public'), add: rule('public'), manage: rule('private'), createdBy: HUB, createdAt: 0, updatedAt: 0, ...fields,
});

async function world(store: HubStore) {
  for (const actor of [person(ADA, 'admin'), person(BEN, 'member'), person(CAL, 'member'), person(DOT, 'member')]) await store.table('actors').insert(actor);
  await store.table('memberships').putAll([
    { group: TEAM, user: CAL, addedBy: ADA, addedAt: 0 }, { group: TEAM, user: DOT, addedBy: ADA, addedAt: 0 }, { group: CREW, user: BEN, addedBy: ADA, addedAt: 0 },
  ]);
  const access = new StoreAccessService({
    store, bus: new RecordingBus(), clock: () => 5, catalog: new FixtureCatalog(), hubActor: HUB, gate: () => Promise.resolve({ fn: () => undefined }),
    systemOf: () => undefined,
  });
  return access;
}

/** A tree with every kind of rule: public, private, shared with people and groups, owned by groups, nested, and well-known groups changed. */
const GROUPS: ContextGroupRecord[] = [
  group('shared'), group('documents', { view: rule('shared', TEAM) }),
  group('grp_open', { parent: 'shared' }),
  group('grp_team', { parent: 'shared', owner: TEAM, view: rule('private'), manage: rule('private') }),
  group('grp_team_sub', { parent: 'grp_team', view: rule('shared', DOT) }),
  group('grp_ben', { parent: 'shared', owner: BEN, view: rule('shared', CAL), manage: rule('private') }),
  group('grp_ben_sub', { parent: 'grp_ben', view: rule('public') }),
  group('grp_crew_manage', { parent: 'grp_team', view: rule('private'), manage: rule('shared', CREW) }),
  group('grp_orphan_child', { parent: 'grp_gone' }),
  group(`people/${CAL}`, { parent: 'people', owner: CAL, view: rule('shared', BEN), manage: rule('private') }),
  group('people', { manage: rule('shared', DOT) }),
  group('grp_under_ben_person', { parent: `people/${BEN}`, view: rule('public') }),
];

const HOMES = [...GROUPS.map((g) => g.id), 'plans', 'systems', 'systems/fs', `people/${ADA}`, `people/${BEN}`, `people/${DOT}`, 'grp_gone'];

/** Items in every home, owned by each person, a group or nobody, as memories of each scope, from resources, and a system's own. */
function items(): ContextRecord[] {
  const out: ContextRecord[] = [];
  let n = 0;
  const name = () => QualifiedName.parse(`hub/item_${n++}`);
  for (const home of HOMES) {
    for (const owner of [undefined, ADA, BEN, CAL, TEAM, CREW]) {
      out.push({ ...contextRecord(name()), group: home, ...(owner === undefined ? {} : { owner }) });
    }
    for (const author of [BEN, CAL]) {
      for (const scope of [{ to: 'everyone' as const }, { to: 'user' as const, user: DOT }, { to: 'session' as const, session: SessionId.parse('ses_one') }]) {
        out.push({ ...contextRecord(name(), { origin: { type: 'memory', scope, author } }), group: home });
      }
    }
    out.push({ ...contextRecord(name()), group: home, createdBy: CAL });
  }
  return out;
}

describe('who sees which context item, in SQL', () => {
  it('lists exactly what the scope checks one item at a time would keep, for every person and in a chat', async () => {
    const store = await testStore();
    const access = await world(store);
    await store.table('contextGroups').putAll(GROUPS);
    await store.table('context').putAll(items());
    const all = await allRows(store.table('context'));
    for (const actor of PEOPLE) {
      for (const session of [undefined, SessionId.parse('ses_one')]) {
        const scope = await access.scope(actor);
        const viewer = scope.viewer;
        if (viewer === undefined) throw new Error('the scope has no viewer');
        // an item whose group is gone (and not well known) is seen by its owner only; the scope's checks one item at a
        // time don't know which groups are gone (they read only the groups given to or kept from the person)
        const orphan = (record: ContextRecord) => actor !== ADA && record.group === 'grp_gone' && !(record.owner === actor || (record.owner !== undefined && groupsOf(actor).includes(record.owner)))
          && !(record.owner === undefined && (record.origin?.type === 'memory' ? record.origin.author === actor : record.createdBy === actor || groupsOf(actor).includes(record.createdBy ?? HUB)));
        const expected = all.filter((record) => !orphan(record) && seesContextAs(scope, record, session)).map((r) => r.name).sort();
        const found = await store.lists.find({
          table: 'context', fields: CONTEXT_COLUMNS, filters: [], sort: [], offset: 0, limit: 10_000, count: false,
          conditions: [{ sql: (dialect) => contextVisible(dialect, { ...viewer, session }) }],
        });
        expect({ actor, session, names: found.items.map((r) => r.name).sort() }).toEqual({ actor, session, names: expected });
      }
    }
  });

  it('keeps the tree up to date as groups are written, moved and removed, the same as making it again', async () => {
    const store = await testStore();
    await store.table('contextGroups').putAll(GROUPS);
    await store.table('contextGroups').update('grp_team', { parent: 'documents' });
    await store.table('contextGroups').update('grp_ben', { view: rule('private') });
    await store.table('contextGroups').remove('grp_open');
    await store.tx(async (tx) => { await tx.table('contextGroups').put(group('grp_new', { parent: 'grp_ben_sub' })); });
    const kept = { tree: await allRows(store.table('contextGroupTree')), grants: await allRows(store.table('contextGroupGrants')) };
    await rebuildGroupTree(store);
    const made = { tree: await allRows(store.table('contextGroupTree')), grants: await allRows(store.table('contextGroupGrants')) };
    expect(kept).toEqual(made);
    // a moved group's sub-groups walk through its new parent
    expect(made.tree.filter((l) => l.group === 'grp_team_sub').sort((a, b) => a.depth - b.depth).map((l) => l.ancestor)).toEqual(['grp_team_sub', 'grp_team', 'documents']);
    // a removed group keeps nothing
    expect(made.tree.some((l) => l.group === 'grp_open' || l.ancestor === 'grp_open')).toBe(false);
  });

  it('reads a person\'s scope without the tree, the groups or every rule', async () => {
    const base = await testStore();
    const access = await world(base);
    // 2,000 groups, each private to someone else, under a public parent: none is the person's
    await base.table('contextGroups').putAll(Array.from({ length: 2_000 }, (_, i) => group(`grp_${i}`, { parent: 'shared', owner: ADA, view: rule('private') })));
    const counting = new ReadCountingStore(base);
    const counted = new StoreAccessService({
      store: counting, bus: new RecordingBus(), clock: () => 5, catalog: new FixtureCatalog(), hubActor: HUB, gate: () => Promise.resolve({ fn: () => undefined }), systemOf: () => undefined,
    });
    const scope = await counted.scope(BEN);
    expect(scope.seesContext({ ...contextRecord(QualifiedName.parse('hub/x')), group: 'grp_7' })).toBe(false);
    expect(scope.seesContext({ ...contextRecord(QualifiedName.parse('hub/y')), group: 'shared' })).toBe(true);
    expect(counting.read('contextGroups')).toBe(0);
    // the groups kept from them are read as ids (one row of the tree each), not as groups with their rules
    expect(counting.read('contextGroupTree')).toBe(2_000);
    expect(access).toBeDefined();
  });
});
