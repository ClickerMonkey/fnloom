/**
 * The rows extensions keep in the hub's database (`extensionRows`, core's `extension-rows.ts`): keyed by extension,
 * collection and id, read in order by time, filtered on their JSON fields by list reads, and kept with the rest of a
 * transaction.
 */
import type { JsonObject } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { testStore } from '../testing.ts';

const row = (id: string, at: number, data: JsonObject, collection = 'audit') => ({ extension: 'example-audit', collection, id, at, data });

describe('extension rows', () => {
  it('keep rows per extension and collection, read in order and by time', async () => {
    const store = await testStore();
    const rows = store.table('extensionRows');
    await rows.insert(row('0001', 10, { event: 'auth.signed-in', actor: 'act_a' }));
    await rows.insert(row('0002', 20, { event: 'admin.action', actor: 'act_b' }));
    await rows.insert(row('0003', 30, { event: 'auth.signed-in', actor: 'act_b' }));
    await rows.insert(row('0001', 15, { head: '0003' }, 'audit-head'));
    // the same id in another collection is another row; a taken key is refused
    await expect(rows.insert(row('0001', 99, {}))).rejects.toThrow();
    expect((await rows.get({ extension: 'example-audit', collection: 'audit', id: '0002' }))?.data).toEqual({ event: 'admin.action', actor: 'act_b' });
    const newest = await rows.find({ where: { extension: 'example-audit', collection: 'audit' }, order: [['id', 'desc']], limit: 2 });
    expect(newest.items.map((one) => one.id)).toEqual(['0003', '0002']);
    const after = await rows.find({ where: { extension: 'example-audit', collection: 'audit' }, order: [['id', 'desc']], limit: 2, ...(newest.cursor === undefined ? {} : { cursor: newest.cursor }) });
    expect(after.items.map((one) => one.id)).toEqual(['0001']);
    expect(await rows.count({ extension: 'example-audit', collection: 'audit', at: { lt: 25 } })).toBe(2);
    expect(await rows.remove({ extension: 'example-audit', collection: 'audit', id: '0001' })).toBe(true);
    expect(await rows.count({ extension: 'example-audit', collection: 'audit' })).toBe(2);
  });

  it('filter on fields inside their data in list reads', async () => {
    const store = await testStore();
    const rows = store.table('extensionRows');
    await rows.putAll([
      row('1', 1, { event: 'auth.signed-in', actor: 'act_a', detail: 'signed in with a password' }),
      row('2', 2, { event: 'admin.action', actor: 'act_b', detail: 'changed the model policy' }),
      row('3', 3, { event: 'auth.signed-in', actor: 'act_b', detail: 'signed in through Okta' }),
      row('9', 4, { event: 'auth.signed-in', actor: 'act_b' }, 'other'),
    ]);
    const fields = {
      extension: { column: 'extension' }, collection: { column: 'collection' }, at: { column: 'at' }, id: { column: 'id' },
      event: { column: 'data', path: '$.event' }, actor: { column: 'data', path: '$.actor' }, detail: { column: 'data', path: '$.detail' },
    };
    const found = await store.lists.find({
      table: 'extensionRows', fields, sort: [{ field: 'at', dir: 'desc' }], offset: 0, limit: 10,
      filters: [{ field: 'extension', op: 'is', value: 'example-audit' }, { field: 'collection', op: 'is', value: 'audit' }, { field: 'event', op: 'is', value: 'auth.signed-in' }, { field: 'actor', op: 'is', value: 'act_b' }],
    });
    expect(found.items.map((one) => one.id)).toEqual(['3']);
    const words = await store.lists.find({
      table: 'extensionRows', fields, sort: [{ field: 'at', dir: 'asc' }], offset: 0, limit: 10,
      filters: [{ field: 'collection', op: 'is', value: 'audit' }], words: { text: 'okta', columns: [fields.detail] },
    });
    expect(words.items.map((one) => one.id)).toEqual(['3']);
    expect(words.total).toBe(1);
  });

  it('commit or roll back with the transaction they are written in', async () => {
    const store = await testStore();
    await expect(store.tx(async (tx) => {
      await tx.table('extensionRows').insert(row('1', 1, { n: 1 }));
      throw new Error('stop');
    })).rejects.toThrow('stop');
    expect(await store.table('extensionRows').count({ collection: 'audit' })).toBe(0);
    await store.tx(async (tx) => { await tx.table('extensionRows').insert(row('1', 1, { n: 1 })); });
    expect(await store.table('extensionRows').count({ collection: 'audit' })).toBe(1);
  });
});
