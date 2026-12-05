/**
 * A list served whole by the database (`HubStore.lists`): its filters, free text, sort and page are SQL over one table,
 * with each field read where it lives in the row (`columns`, `columns.ts`), or worked out from it in SQL (a duration).
 * Who may see a row is SQL too (`access`, from the viewer's scope: `store/visibility.ts`), so a person who sees few rows
 * of a large table reads only those. What SQL leaves to the hub (which system serves a URI) is checked on each row as
 * the page fills, a chunk at a time, so a page is always full and never repeats or skips a row. The cursor is the offset
 * into the SQL order where the next page starts. Nothing is loaded to be filtered, matched or counted.
 *
 * A field SQL can't read (`inHub`: one whose stored key isn't a plain name) is evaluated here only when a query filters
 * or sorts on it: then the rows SQL narrows to, up to the scan bound, are evaluated by the shared evaluator.
 */
import { fieldOf, sortOf, type FieldValueOption, type Filter, type ListField, type ListName, type ListQuery, type Page, type RowOf, type TableName } from '@fnloom/core';
import type { AccessScope, AccessService } from '../access/index.ts';
import type { HubStore, ListColumn, ListCondition } from '../store/index.ts';
import type { Viewer } from '../store/visibility.ts';
import { evaluate, valuesOf } from './evaluate.ts';
import type { FieldAccessors, ListSource, QueryViewer } from './index.ts';

/** The most rows one read of a checked list takes while it fills a page. */
const MAX_CHUNK = 1_000;

/** How a list reads from its table. */
export interface SqlSourceOptions<L extends ListName, K extends TableName> {
  readonly list: L;
  readonly table: K;
  readonly store: HubStore;
  readonly access: Pick<AccessService, 'scope'>;
  /** Where each list field lives in the row, and any other column `own` filters on. */
  readonly columns: { readonly [F in ListField<L>]: ListColumn } & Readonly<Record<string, ListColumn>>;
  readonly fields: FieldAccessors<L, RowOf<K>>;
  /** The columns free text matches: the list's text fields and what else its rows are found by. */
  readonly text: readonly ListColumn[];
  /** The filters every read gets for its viewer, as SQL (a person's own rows). */
  readonly own?: (viewer: QueryViewer) => Filter[];
  /** Conditions every read gets for its viewer that filters can't say (their own chats or those shared with them). */
  readonly ownSql?: (viewer: QueryViewer) => ListCondition[];
  /** Who may see a row, as SQL, from the viewer's scope (`AccessScope.viewer`); the row check (`sees`) runs as well. */
  readonly visible?: (viewer: Viewer) => ListCondition;
  /** Refuse a viewer who may not read the list at all. */
  readonly allow?: (viewer: QueryViewer) => void;
  /** Whether the viewer sees a row, where SQL can't say (or, with `visible`, a second check of what it said). */
  readonly sees?: (scope: AccessScope, row: RowOf<K>) => boolean;
  /** Which rows the hub shows anyone now, whoever asks (the people a hub for one person keeps are left out). */
  readonly shown?: () => Promise<(row: RowOf<K>) => boolean>;
  /** Fields SQL can't read: a query on them is evaluated in the hub over the rows SQL narrows to (up to `scan`). */
  readonly inHub?: ReadonlyArray<ListField<L>>;
  /** Large fields the list never shows, left in the database (`ListFind.unread`). */
  readonly unread?: Readonly<Record<string, unknown>>;
  /** Count the matches of each page (at most `scan` of them; more says `partial`). */
  readonly total?: boolean;
  /** Rows per page when the query doesn't say. */
  readonly page: number;
  /** The most rows a count, a values menu over a list field, or an in-hub evaluation reads. */
  readonly scan: number;
}

/** A list over one table, run in SQL. */
export class SqlSource<L extends ListName, K extends TableName> implements ListSource<L, RowOf<K>> {
  readonly list: L;
  readonly fields: FieldAccessors<L, RowOf<K>>;
  readonly #o: SqlSourceOptions<L, K>;

  constructor(options: SqlSourceOptions<L, K>) {
    this.list = options.list;
    this.fields = options.fields;
    this.#o = options;
  }

  async page(query: ListQuery, viewer: QueryViewer): Promise<Page<RowOf<K>> & { total?: number; partial?: true }> {
    this.#o.allow?.(viewer);
    const { store, table, columns, text } = this.#o;
    const read = await this.#reader(viewer);
    const limit = query.limit ?? this.#o.page;
    const words = query.text?.trim() ?? '';
    const filters = [...(this.#o.own?.(viewer) ?? []), ...(query.filters ?? [])];
    if (this.#inHub(query)) return this.#evaluated(query, viewer, read);
    const base = { table, fields: columns, filters, conditions: read.conditions, sort: sortOf(this.list, query), ...(this.#o.unread === undefined ? {} : { unread: this.#o.unread }), ...(words === '' ? {} : { words: { text: words, columns: text } }) };
    const items: Array<RowOf<K>> = [];
    let offset = offsetOf(query.cursor);
    const counted = this.#o.total === true ? await this.#count(base) : undefined;
    // the database's count holds every row SQL lets through; when the hub's own check left one out, the count is made
    // again here over what the check keeps, so a total never counts rows the viewer can't see
    let dropped = false;
    const total = async () => (counted === undefined ? {} : dropped ? await this.#countChecked(base, read) : counted);
    // one past the page first; when the viewer's check left rows out, each next chunk is twice as large (to a bound), so
    // a viewer who sees few rows of a large table takes a few reads, not one per page's worth of rows
    let chunkSize = limit + 1;
    for (;;) {
      const chunk = await store.lists.find({ ...base, offset, limit: chunkSize, count: false });
      for (const [index, row] of chunk.items.entries()) {
        if (!read.sees(row)) { dropped = true; continue; }
        if (items.length === limit) return { items, cursor: String(offset + index), ...(await total()) };
        items.push(row);
      }
      offset += chunk.items.length;
      if (chunk.items.length < chunkSize) return { items, ...(await total()) };
      chunkSize = Math.max(chunkSize, Math.min(MAX_CHUNK, chunkSize * 2));
    }
  }

  /** The matches the hub's check keeps, counted here over at most the scan bound of them (`partial` past it). */
  async #countChecked(base: Omit<Parameters<HubStore['lists']['find']>[0], 'offset' | 'limit' | 'count'>, read: Reader<RowOf<K>>): Promise<{ total: number; partial?: true }> {
    const { store, scan } = this.#o;
    const found = await store.lists.find({ ...base, table: this.#o.table, sort: [], offset: 0, limit: scan + 1, count: false });
    const total = found.items.slice(0, scan).filter(read.sees).length;
    return found.items.length > scan ? { total, partial: true } : { total };
  }

  /** The matches counted by the database, up to the scan bound (`partial` past it). */
  async #count(base: Omit<Parameters<HubStore['lists']['find']>[0], 'offset' | 'limit' | 'count'>): Promise<{ total: number; partial?: true }> {
    const found = await this.#o.store.lists.find({ ...base, sort: [], offset: 0, limit: 1, count: { cap: this.#o.scan } });
    const total = found.total ?? 0;
    return found.capped === true ? { total, partial: true } : { total };
  }

  /** Whether a query filters or sorts on a field SQL can't read. */
  #inHub(query: ListQuery): boolean {
    const inHub: ReadonlyArray<string> = this.#o.inHub ?? [];
    if (inHub.length === 0) return false;
    return (query.filters ?? []).some((filter) => inHub.includes(filter.field)) || sortOf(this.list, query).some((key) => inHub.includes(key.field));
  }

  /** A query on a field SQL can't read: the rows SQL narrows to (its other filters, access), up to the scan bound, evaluated here. */
  async #evaluated(query: ListQuery, viewer: QueryViewer, read: Reader<RowOf<K>>): Promise<Page<RowOf<K>> & { total: number; partial?: true }> {
    const inHub: ReadonlyArray<string> = this.#o.inHub ?? [];
    const { store, table, columns, scan } = this.#o;
    const filters = [...(this.#o.own?.(viewer) ?? []), ...(query.filters ?? []).filter((filter) => !inHub.includes(filter.field))];
    const found = await store.lists.find({ table, fields: columns, filters, conditions: read.conditions, sort: [], offset: 0, limit: scan + 1, count: false, ...(this.#o.unread === undefined ? {} : { unread: this.#o.unread }) });
    const rows = found.items.slice(0, scan).filter(read.sees);
    return { ...evaluate(rows, query, { list: this.list, fields: this.fields }, this.#o.page), ...(found.items.length > scan ? { partial: true as const } : {}) };
  }

  /** A field's values with counts, grouped and counted by the database over the rows the viewer sees. */
  async values(field: ListField<L>, prefix: string | undefined, limit: number, viewer: QueryViewer): Promise<FieldValueOption[]> {
    this.#o.allow?.(viewer);
    const { store, table, columns, scan } = this.#o;
    const read = await this.#reader(viewer);
    const filters = this.#o.own?.(viewer) ?? [];
    const named: Readonly<Record<string, ListColumn | undefined>> = columns;
    const column = named[field];
    const inHub: ReadonlyArray<string> = this.#o.inHub ?? [];
    // rows the hub keeps out that SQL doesn't (a one-person hub's other people) must never be counted, nor named
    const checkedHere = this.#o.shown !== undefined || (this.#o.sees !== undefined && this.#o.visible === undefined);
    if (column === undefined || column.each === true || inHub.includes(field) || checkedHere) {
      // a list of values per row (tags, forms), a field SQL can't read, or rows checked here: counted over the newest rows the viewer sees
      const found = await store.lists.find({ table, fields: columns, filters, conditions: read.conditions, sort: sortOf(this.list, {}), offset: 0, limit: scan, count: false });
      return valuesOf(found.items.filter(read.sees), { list: this.list, fields: this.fields }, field, prefix, limit);
    }
    const start = prefix?.trim().toLowerCase() ?? '';
    // a few more than asked: the database matches the prefix anywhere, the menu at a word's start
    const counted = await store.lists.values({ table, fields: columns, field, filters, conditions: read.conditions, holding: start === '' ? undefined : start, limit: start === '' ? limit : limit * 4 });
    const decl = fieldOf(this.list, field);
    const counts = new Map<string | number | boolean, number>();
    for (const value of decl?.values ?? []) counts.set(value, 0);
    for (const { value, count } of counted) {
      const reading = readingOf(value, decl?.type);
      if (reading !== undefined) counts.set(reading, (counts.get(reading) ?? 0) + count);
    }
    return [...counts.entries()]
      .filter(([value]) => start === '' || String(value).toLowerCase().split(/[^a-z0-9]+/).some((word) => word.startsWith(start)) || String(value).toLowerCase().startsWith(start))
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), undefined, { sensitivity: 'base', numeric: true }))
      .slice(0, limit)
      .map(([value, count]) => ({ value, count }));
  }

  /** What a read needs for its viewer: the SQL conditions, and the row check for what SQL leaves to the hub. */
  async #reader(viewer: QueryViewer): Promise<Reader<RowOf<K>>> {
    const { sees, shown, visible } = this.#o;
    const kept = shown === undefined ? () => true : await shown();
    const own = this.#o.ownSql?.(viewer) ?? [];
    if (sees === undefined && visible === undefined) return { conditions: own, sees: kept };
    const scope = await this.#o.access.scope(viewer.id);
    const conditions = visible === undefined || scope.viewer === undefined ? own : [...own, visible(scope.viewer)];
    return { conditions, sees: (row) => kept(row) && (sees === undefined || sees(scope, row)) };
  }
}

/** What one read of a list keeps to for its viewer. */
interface Reader<Row> {
  readonly conditions: readonly ListCondition[];
  readonly sees: (row: Row) => boolean;
}

/** A value the database grouped by, as the list's field reads (a flag stored as 1 or 0 is a flag). */
function readingOf(value: unknown, type: string | undefined): string | number | boolean | undefined {
  if (value === null || value === undefined) return undefined;
  if (type === 'boolean') return value === true || value === 1 || value === '1' || value === 'true';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return Number(value);
  return undefined;
}

/** A page cursor as an offset (the start when absent or unreadable). */
export function offsetOf(cursor: string | undefined): number {
  return cursor === undefined ? 0 : Math.max(0, Number.parseInt(cursor, 10) || 0);
}
