/**
 * Reads the Context page's views share, each done by the database as far as it can: a scope's groups are passed to SQL
 * (`group in (…)`, or a semi-join), never applied to rows after they are read; items' home groups are read by key, each
 * once; and a newest-first list reads one page.
 */
import { contextHomeGroup, type ContextFeedbackItem, type ContextRecord, type QualifiedName } from '@fnloom/core';
import { selectOf, type HubStore, type Order, type SubSelect, type Table, type Where } from '../store/index.ts';
import { rows } from '../store/rows.ts';

/** A scope's groups as a column filter. */
export function groupIn(groups: ReadonlySet<string>): { in: string[] } {
  return { in: [...groups] };
}

/**
 * The items whose home group is in `groups` and that match `where`: by the `group` column in SQL, plus the few items
 * the store migration hasn't placed yet (no `group`), whose home group is worked out from the item.
 */
export async function* scopeItems(store: HubStore, groups: ReadonlySet<string>, where: Where<ContextRecord> = {}): AsyncGenerator<ContextRecord> {
  yield* rows(store.table('context'), { where: { ...where, group: groupIn(groups) } });
  yield* await unplaced(store, groups, where);
}

/** The items in a scope that match `where` and have no `group` yet (none once the store migration has run). */
export async function unplaced(store: HubStore, groups: ReadonlySet<string>, where: Where<ContextRecord> = {}): Promise<ContextRecord[]> {
  const out: ContextRecord[] = [];
  for await (const record of rows(store.table('context'), { where: { ...where, group: { exists: false } } })) {
    if (groups.has(contextHomeGroup(record))) out.push(record);
  }
  return out;
}

/** How many items in a scope match `where`, counted by the database (and the unplaced ones, `unplaced`). */
export async function countItems(store: HubStore, groups: ReadonlySet<string>, where: Where<ContextRecord>, loose: readonly ContextRecord[], also: (record: ContextRecord) => boolean): Promise<number> {
  return await store.table('context').count({ ...where, group: groupIn(groups) }) + loose.filter(also).length;
}

/** Split names into lists one `in` filter can bind. */
export function chunks<T>(values: readonly T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < values.length; at += size) out.push(values.slice(at, at + size));
  return out;
}

/** The filter that picks a scope's item names in another table's `name`/`item` column (a semi-join on the items' groups). */
export function scopeNames(groups: ReadonlySet<string>): { inSelect: SubSelect } {
  return selectOf('context', 'name', { group: groupIn(groups) });
}

/**
 * The filter that picks, on a vote's `id`, the votes whose answer used an item in a scope's groups: a semi-join through
 * the votes' items (`contextFeedbackItems`) on the items' groups, plus the few items not yet placed, by name.
 */
export async function scopeVotes(store: HubStore, groups: ReadonlySet<string>): Promise<{ inSelect: SubSelect }> {
  const loose = chunks((await unplaced(store, groups)).map((record) => record.name));
  const items: Where<ContextFeedbackItem> = loose.length === 0 ? { item: scopeNames(groups) } : { $or: [{ item: scopeNames(groups) }, ...loose.map((names) => ({ item: { in: names } }))] };
  return selectOf('contextFeedbackItems', 'feedback', items);
}

/** Items' home groups, read by key (each once, through `memo`); undefined for an item that is gone. */
export async function homeGroups(store: HubStore, names: Iterable<QualifiedName>, memo: Map<string, string | undefined>): Promise<(name: string) => string | undefined> {
  const wanted = [...new Set(names)].filter((name) => !memo.has(name));
  const table = store.table('context');
  const found = await Promise.all(wanted.map((name) => table.get(name)));
  wanted.forEach((name, index) => { const record = found[index]; memo.set(name, record === undefined ? undefined : contextHomeGroup(record)); });
  return (name) => memo.get(name);
}

/**
 * The newest `want` rows a query matches, in its order, from one read of `want + 1` rows (every filter, the scope's
 * included, is the database's). `more`: rows past `want` exist.
 */
export async function newest<Row, Key>(
  table: Table<Row, Key>, query: { where: Where<Row>; order: Order<Row>; unread?: Readonly<Record<string, unknown>> | undefined }, want: number,
): Promise<{ rows: Row[]; more: boolean }> {
  const { items } = await table.find({ ...query, limit: want + 1 });
  return { rows: items.slice(0, want), more: items.length > want };
}
