/**
 * The hub's own context found by its origin in the database: the items made from a resource, how many there are, and
 * the `/commands` a person sees, each reading only the rows it answers with (the `context` table holds every memory
 * anyone saved, and these reads run on every composer and every resource change).
 */
import { IDS, ResourceUri, SectionKey, type ContextRecord } from '@fnloom/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FixtureCatalog } from '../chat/testing.ts';
import type { SqliteStore } from '../store/sqlite.ts';
import { ReadCountingStore, testStore } from '../testing.ts';
import { visibleMade } from './context.ts';
import { madeCount, madeFromFilters, madeItems } from './made.ts';

const ME = IDS.actor.parse('act_me');
const THEM = IDS.actor.parse('act_them');
const DOC = ResourceUri.parse('fs://docs/guide.md');
const OTHER = ResourceUri.parse('fs://docs/other.md');

let base: SqliteStore;
let store: ReadCountingStore;
beforeEach(async () => {
  base = await testStore();
  store = new ReadCountingStore(base);
  const catalog = new FixtureCatalog();
  const memory = (i: number, extra: Partial<ContextRecord> = {}): ContextRecord => ({
    ...catalog.addContext('hub', { name: `memory-${i}`, description: `Memory ${i}` }), origin: { type: 'memory', scope: { to: 'user', user: i % 2 === 0 ? ME : THEM }, author: THEM }, ...extra,
  });
  const fromDoc = (name: string, uri: ResourceUri, section?: SectionKey): ContextRecord => ({
    ...catalog.addContext('hub', { name, description: name }), origin: { type: 'resource', uri, ...(section === undefined ? {} : { section }), version: 'v1', copy: 'snapshot' },
  });
  await base.table('context').putAll([
    ...Array.from({ length: 1_500 }, (_, i) => memory(i)),
    // two memories that are `/commands`: mine, and someone else's own
    memory(1_500, { decl: { ...memory(1_500).decl, command: { name: 'mine', args: [] } } }),
    memory(1_501, { decl: { ...memory(1_501).decl, command: { name: 'theirs', args: [] } } }),
    fromDoc('doc', DOC), fromDoc('doc-intro', DOC, SectionKey.parse('intro')), fromDoc('doc-usage', DOC, SectionKey.parse('usage')), fromDoc('other', OTHER),
    // a system's item is never the hub's
    catalog.addContext('fs', { name: 'guide', description: 'fs guide' }),
  ]);
});
afterEach(async () => {
  await base.close();
});

describe('the hub\'s own context by origin', () => {
  it('finds the items made from resources reading only those', async () => {
    expect((await madeItems(store, madeFromFilters([DOC]))).map((r) => r.name)).toEqual(['hub/doc', 'hub/doc-intro', 'hub/doc-usage']);
    expect(store.read('context')).toBe(3);
    expect((await madeItems(store, [...madeFromFilters([DOC, OTHER]), { field: 'originSection', op: 'empty' }])).map((r) => r.name)).toEqual(['hub/doc', 'hub/other']);
    expect(await madeCount(store, madeFromFilters([DOC]))).toBe(3);
    expect(store.read('context')).toBe(5 + 1);
  });

  it('offers a person the `/commands` they may see, reading only the items that are commands', async () => {
    store.reset();
    expect((await visibleMade(store, { actor: ME }, { commands: true })).map((r) => r.decl.command?.name)).toEqual(['mine']);
    expect(store.read('context')).toBe(2);
    expect((await visibleMade(store, { actor: THEM }, { commands: true })).map((r) => r.decl.command?.name)).toEqual(['mine', 'theirs']);
    // without `commands`, every made item the person may see: their memories and every resource's items
    expect(await visibleMade(store, { actor: ME })).toHaveLength(751 + 4);
  });
});
