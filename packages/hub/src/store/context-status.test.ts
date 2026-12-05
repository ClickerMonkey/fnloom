import { QualifiedName, SystemName, type ContextRecord } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { memoryLog, ReadCountingStore, testStore } from '../testing.ts';
import { MIGRATED_HIDDEN_REASON, migrateContextStatus, migratedStatus } from './context-status.ts';

/** A context row as an older hub stored it: no status, maybe `disabled`. */
function old(name: string, extra: Partial<ContextRecord> = {}): ContextRecord {
  return {
    name: QualifiedName.parse(name), system: SystemName.parse(name.slice(0, name.indexOf('/'))), status: 'active', stale: false, updatedAt: 42, mentions: { context: [], fns: [] },
    decl: { name: name.slice(name.indexOf('/') + 1), description: name, imports: [], fns: [], suggestFns: [], suggest: 'both', visible: 'both', tags: [] }, ...extra,
  };
}

describe('the context-status migration', () => {
  it('turns disabled into hidden, keeps the rest active, gives every row a last-modified time, and is idempotent', async () => {
    const store = await testStore();
    const { log } = memoryLog();
    await store.table('context').put(old('fs/off', { disabled: true }));
    await store.table('context').put(old('fs/on', { disabled: false }));
    await store.table('context').put(old('fs/plain'));
    expect(await migrateContextStatus(store, log)).toBe(3);
    const off = await store.table('context').get(QualifiedName.parse('fs/off'));
    expect(off).toMatchObject({ status: 'hidden', statusReason: MIGRATED_HIDDEN_REASON, lastModified: 42 });
    expect(off).not.toHaveProperty('disabled');
    // what was there before counts as checked for duplicates: the check covers what comes in from now on
    expect(off?.checked?.contentHash).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/));
    expect(await store.table('context').get(QualifiedName.parse('fs/on'))).toMatchObject({ status: 'active', lastModified: 42 });
    expect(await store.table('context').count({ status: 'hidden' })).toBe(1);
    expect(await store.table('context').count({ status: 'active' })).toBe(2);
    // run again: nothing left to do
    expect(await migrateContextStatus(store, log)).toBe(0);
  });

  it('reads only the rows it changes, so a start on a migrated hub reads none', async () => {
    const base = await testStore();
    const { log } = memoryLog();
    await base.table('context').putAll(Array.from({ length: 1_200 }, (_, i) => old(`fs/done${String(i)}`, { lastModified: 1 })));
    await base.table('context').put(old('fs/off', { disabled: true, lastModified: 1 }));
    const store = new ReadCountingStore(base);
    expect(await migrateContextStatus(store, log)).toBe(1);
    expect(store.read('context')).toBe(1);
    store.reset();
    expect(await migrateContextStatus(store, log)).toBe(0);
    expect(store.read('context')).toBe(0);
  });

  it('leaves a row with its own status alone, and never un-hides a status it did not set', () => {
    expect(migratedStatus(old('fs/a', { lastModified: 1 }), true)).toBeUndefined();
    expect(migratedStatus(old('fs/b', { disabled: true, status: 'pending_removal', lastModified: 1 }), true)).toMatchObject({ status: 'pending_removal' });
  });
});
