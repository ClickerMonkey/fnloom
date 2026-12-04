/**
 * The store migration's `context-owners` step on an existing hub's data: owners and groups filled, per-item visibility
 * folded into sub-groups, flags between two people's personal items cleared, status history turned into the item's
 * history, and nothing done twice.
 */
import { describe, expect, it } from 'vitest';
import { ActorId, personGroupId, QualifiedName, SystemName, type AccessRecord, type ContextRecord } from '@fnloom/core';
import { memoryLog } from '../testing.ts';
import { ALICE, BOB, HUB_ACTOR, resourcesRig } from '../resources/testing.ts';
import { ActorScope } from '../access/scope.ts';
import { StoreAccessService } from '../access/service.ts';
import { migrateContextOwners } from './context-owners.ts';

const CAROL = ActorId.parse('act_carol');

function memory(name: string, author: ActorId, scope: 'user' | 'everyone', fields: Partial<ContextRecord> = {}): ContextRecord {
  return {
    name: QualifiedName.parse(name), system: SystemName.parse('hub'), origin: { type: 'memory', author, scope: scope === 'user' ? { to: 'user', user: author } : { to: 'everyone' } },
    decl: { name: name.slice(name.indexOf('/') + 1), description: name, content: name, imports: [], fns: [], suggestFns: [], suggest: 'both', visible: 'both', tags: [] },
    status: 'active', mentions: { context: [], fns: [] }, stale: false, updatedAt: 1, ...fields,
  };
}

describe('the context-owners migration', () => {
  it('fills owners and groups, folds per-item rows into sub-groups, clears cross-person flags and keeps history', async () => {
    const r = await resourcesRig();
    const { log } = memoryLog();
    const { store } = r;
    await store.table('actors').put({ id: HUB_ACTOR, kind: 'system', system: SystemName.parse('hub'), name: 'hub', about: '', createdAt: 0, disabled: false });
    const aliceOwn = memory('memory/alice-own', ALICE, 'user', {
      contradiction: { of: QualifiedName.parse('memory/bob-own'), reason: 'x', at: 1 },
      statusHistory: [{ status: 'hidden', from: 'active', by: ALICE, at: 5, reason: 'Off.' }, { status: 'active', from: 'hidden', by: ALICE, at: 6 }],
    });
    const bobOwn = memory('memory/bob-own', BOB, 'user', { contradiction: { of: QualifiedName.parse('memory/alice-own'), reason: 'x', at: 1 } });
    const narrowed = memory('memory/for-two', ALICE, 'everyone');
    const plain = memory('memory/for-all', BOB, 'everyone');
    const system: ContextRecord = { ...memory('fs/guide', HUB_ACTOR, 'everyone'), system: SystemName.parse('fs') };
    const { origin: _origin, ...declared } = system;
    for (const record of [aliceOwn, bobOwn, narrowed, plain, declared]) {
      // rows from before owners: no owner and no group column
      const { group: _group, owner: _owner, ...old } = record;
      await store.table('context').put(old);
    }
    const shared: AccessRecord = {
      key: 'context:memory/for-two', target: { kind: 'context', context: QualifiedName.parse('memory/for-two') }, sharing: { owner: ALICE, visibility: 'shared', with: [BOB] }, setBy: ALICE, updatedAt: 1,
    };
    const open: AccessRecord = { key: 'context:memory/for-all', target: { kind: 'context', context: QualifiedName.parse('memory/for-all') }, sharing: { owner: BOB, visibility: 'public', with: [] }, setBy: BOB, updatedAt: 1 };
    await store.table('access').put(shared);
    await store.table('access').put(open);

    expect(await migrateContextOwners(store, log, { now: 10, random: () => 'fixedid000000000000' })).toBeGreaterThan(0);
    const get = async (name: string): Promise<ContextRecord | undefined> => store.table('context').get(QualifiedName.parse(name));
    expect(await get('memory/alice-own')).toMatchObject({ owner: ALICE, group: personGroupId(ALICE) });
    expect((await get('memory/alice-own'))?.contradiction).toBeUndefined();
    expect((await get('memory/bob-own'))?.contradiction).toBeUndefined();
    expect(await get('fs/guide')).toMatchObject({ owner: HUB_ACTOR, group: 'systems/fs' });
    expect(await get('memory/for-all')).toMatchObject({ owner: BOB, group: 'shared' });
    // the narrowed item lives in a sub-group of Shared with the row's rule
    const two = await get('memory/for-two');
    expect(two?.group).toBe('grp_fixedid000000000');
    expect(await store.table('contextGroups').get('grp_fixedid000000000')).toMatchObject({ parent: 'shared', owner: ALICE, view: { visibility: 'shared', with: [BOB] } });
    expect(await store.table('access').count({})).toBe(0);
    // the groups named have rows
    for (const id of ['shared', 'people', personGroupId(ALICE), personGroupId(BOB), 'systems', 'systems/fs']) expect(await store.table('contextGroups').get(id)).toBeDefined();
    // status history became the history
    expect((await store.table('contextChanges').find({ where: { name: QualifiedName.parse('memory/alice-own') }, limit: 10 })).items.sort((a, b) => a.number - b.number).map((one) => one.reason ?? '')).toEqual(['Off.', '']);
    // who sees the narrowed item: Alice and Bob, not Carol
    const access = new StoreAccessService({
      store, bus: r.bus, clock: r.clock, catalog: { fn: () => Promise.resolve(undefined), context: (name) => store.table('context').get(name) }, hubActor: HUB_ACTOR,
      gate: () => Promise.resolve({ fn: () => undefined }), systemOf: () => undefined,
    });
    const ref = two ?? narrowed;
    expect((await access.scope(BOB)).seesContext(ref)).toBe(true);
    expect((await access.scope(CAROL)).seesContext(ref)).toBe(false);
    expect((await access.scope(CAROL)).seesContext(plain)).toBe(true);
    expect((await access.scope(CAROL)).seesContext(aliceOwn)).toBe(false);
    expect(new ActorScope({ actor: CAROL, admin: false, groups: new Set(), rows: new Map(), gate: { fn: () => undefined }, systemOf: () => undefined }).seesContext(aliceOwn)).toBe(true);
    // context visibility is the groups' now
    await expect(access.set(ALICE, { kind: 'context', context: QualifiedName.parse('memory/for-all') }, { visibility: 'private', with: [] })).rejects.toMatchObject({ status: 422 });

    // again: nothing to do
    expect(await migrateContextOwners(store, log, { now: 11 })).toBe(0);
  });

  it('does nothing on a store with no hub actor yet', async () => {
    const r = await resourcesRig();
    expect(await migrateContextOwners(r.store, memoryLog().log)).toBe(0);
  });
});
