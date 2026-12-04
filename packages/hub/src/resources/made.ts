/**
 * The context the hub made (memories, context made from resources) found by its origin in the database: the `context`
 * table holds every item of every system and every person's memories, so finding the few made from one resource (or
 * the few that are `/commands`) by reading them all and filtering in code grows with everything anyone ever saved.
 * The origin's fields are read inside its JSON column (`HubStore.lists`), filtered, ordered by name and paged there.
 */
import type { ContextRecord, Filter } from '@fnloom/core';
import { HUB_SYSTEM } from '../catalog/availability.ts';
import type { HubStore, ListColumn } from '../store/index.ts';

/** Where a hub-made item's origin and `/command` live in its `context` row. */
export const MADE_COLUMNS = {
  name: { column: 'name' },
  system: { column: 'system' },
  originType: { column: 'origin', path: '$.type' },
  originUri: { column: 'origin', path: '$.uri' },
  originSection: { column: 'origin', path: '$.section' },
  command: { column: 'decl', path: '$.command' },
} as const satisfies Readonly<Record<string, ListColumn>>;

/** A filter on one of `MADE_COLUMNS`. */
export type MadeFilter = Filter & { readonly field: keyof typeof MADE_COLUMNS };

/** Rows one read takes. */
const MADE_PAGE = 500;

/** The hub's own context items that match every filter, by name, read a page at a time. */
export async function madeItems(store: HubStore, filters: readonly MadeFilter[]): Promise<ContextRecord[]> {
  const out: ContextRecord[] = [];
  // in key order (an item's key is its name), by keyset after the last name read, so each read starts where the last
  // stopped instead of skipping past it again
  let after: string | undefined;
  for (;;) {
    const { items } = await store.lists.find({
      table: 'context', fields: MADE_COLUMNS, sort: [], offset: 0, limit: MADE_PAGE, count: false,
      filters: [{ field: 'system', op: 'is', value: HUB_SYSTEM }, ...filters, ...(after === undefined ? [] : [{ field: 'name', op: 'gt', value: after } as const])],
    });
    out.push(...items);
    const last = items.at(-1);
    if (items.length < MADE_PAGE || last === undefined) return out;
    after = last.name;
  }
}

/** How many of the hub's own context items match every filter, counted by the database. */
export async function madeCount(store: HubStore, filters: readonly MadeFilter[]): Promise<number> {
  const found = await store.lists.find({ table: 'context', fields: MADE_COLUMNS, filters: [{ field: 'system', op: 'is', value: HUB_SYSTEM }, ...filters], sort: [], offset: 0, limit: 1 });
  return found.total ?? 0;
}

/** The filters for the items made from a resource (any of `uris`). */
export function madeFromFilters(uris: readonly string[]): MadeFilter[] {
  return [{ field: 'originType', op: 'is', value: 'resource' }, uris.length === 1 && uris[0] !== undefined ? { field: 'originUri', op: 'is', value: uris[0] } : { field: 'originUri', op: 'in', values: [...uris] }];
}
