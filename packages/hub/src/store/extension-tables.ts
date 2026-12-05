/**
 * Tables an extension owns (`HubExtension.tables`): declared like the hub's own (a row schema, the fields that key a
 * row, and indexes), made and upgraded by the store's `migrate()` with the hub's tables (columns from the row schema,
 * indexes, the `_tables` bookkeeping), and read and written as a `Table` (`HubStore.extensionTable`): the same codec,
 * filters, orders, cursors, totals and bulk deletes, inside `store.tx` too. They live in the hub's database, on every
 * driver (SQLite, or one an extension adds), in its backups and on the database every hub of a cluster shares.
 *
 * A table's name in the database is `x_<extension>_<table>`: the hub's tables never start with `x_`, and neither part
 * holds `_`, so two extensions' tables can't take the same name. For rows of a few kinds that need no columns of their
 * own, the shared `extensionRows` table is still there.
 */
import { compositeKey } from '@fnloom/core';
import type { z } from 'zod';
import type { RowDef } from './codec.ts';
import { StoreError } from './errors.ts';
import { type JsonIndex, type Layout, type ScalarKey, isScalarKind, layoutOf } from './schema.ts';

/** An extension's name, or one of its tables' names: lower case letters, digits and `-`. */
export const TABLE_PART = /^[a-z][a-z0-9-]*$/;

/** The prefix of every extension table's name in the database. */
export const EXTENSION_TABLE_PREFIX = 'x_';

/** The longest name a table may have in the database (Postgres keeps 63 characters of a name). */
const MAX_TABLE_NAME = 63;

/** The fields a table can be keyed by: required fields holding text or a number. */
export type KeyField<Row> = { [P in keyof Row]-?: Row[P] extends string | number ? P : never }[keyof Row] & string;

/** The JSON fields of a row: the ones stored as one JSON text column (objects, arrays, mixed values). */
export type JsonKey<Row> = Exclude<keyof Row & string, ScalarKey<Row>>;

/** The key a reader passes: the key field's value for a one-field key, else the key fields by name. */
export type KeyOfFields<Row, F extends readonly string[]> = F extends readonly [infer One extends keyof Row] ? Row[One] : Readonly<Pick<Row, F[number] & keyof Row>>;

/** What the store needs of any extension table to make it: its name, columns and indexes. */
export interface ExtensionTableInfo {
  /** The extension that owns it (`HubExtension.name`). */
  readonly extension: string;
  /** Its name within the extension. */
  readonly table: string;
  /** Its name in the database: `x_<extension>_<table>`. */
  readonly name: string;
  /** The key fields, in the order the stored key joins them. */
  readonly key: readonly string[];
  readonly layout: Layout;
  readonly indexes: ReadonlyArray<readonly string[]>;
  readonly jsonIndexes: readonly JsonIndex[];
}

/** An extension table, typed by its row and by the key its readers pass. */
export interface ExtensionTable<Row, Key> extends ExtensionTableInfo {
  readonly def: RowDef<Row, Key>;
}

/** How an extension declares one of its tables. */
export interface ExtensionTableSpec<Row, F extends readonly [KeyField<Row>, ...Array<KeyField<Row>>]> {
  /** The schema every row is parsed with on the way in and out: an object, or a union of objects. */
  readonly row: { safeParse(input: unknown): z.ZodSafeParseResult<Row> } & z.core.$ZodType;
  /** The fields that key a row, in order (a one-field key: readers pass its value; several: the fields by name). */
  readonly key: F;
  /** Secondary indexes: each an ordered list of scalar fields. */
  readonly indexes?: ReadonlyArray<readonly [ScalarKey<Row>, ...Array<ScalarKey<Row>>]>;
  /** Indexes on values inside JSON fields (`JsonIndex`), for list filters on them. */
  readonly jsonIndexes?: ReadonlyArray<JsonIndex<JsonKey<Row>, ScalarKey<Row>>>;
}

/**
 * Declare a table of an extension's: list it in the extension's `tables` (so `migrate()` makes it), then read and
 * write it with `store.extensionTable(table)`. Checked at once: the names, the key fields (required text or number
 * columns) and every index's columns.
 *
 * ```ts
 * export const WORDS = extensionTable('example-audit', 'words', {
 *   row: z.object({ word: z.string(), entry: z.number().int(), at: z.number().int() }),
 *   key: ['word', 'entry'],
 *   indexes: [['entry']],
 * });
 * ```
 */
export function extensionTable<Row, const F extends readonly [KeyField<Row>, ...Array<KeyField<Row>>]>(
  extension: string,
  table: string,
  spec: ExtensionTableSpec<Row, F>,
): ExtensionTable<Row, KeyOfFields<Row, F>> {
  if (!TABLE_PART.test(extension)) throw new StoreError('migration', `an extension table's extension is lower case letters, digits and -, not ${JSON.stringify(extension)}`);
  if (!TABLE_PART.test(table)) throw new StoreError('migration', `an extension table's name is lower case letters, digits and -, not ${JSON.stringify(table)}`);
  const name = `${EXTENSION_TABLE_PREFIX}${extension}_${table}`;
  if (name.length > MAX_TABLE_NAME) throw new StoreError('migration', `table ${name}: the extension's and table's names together are too long (at most ${MAX_TABLE_NAME - 3} letters)`);
  const layout = layoutOf(name, spec.row);
  const scalar = (column: string, what: string): void => {
    const kind = layout.get(column);
    if (kind === undefined || !isScalarKind(kind)) throw new StoreError('migration', `table ${name}: ${what} ${column} is not a scalar field of the row`);
  };
  const fields: readonly string[] = spec.key;
  for (const field of fields) {
    const kind = layout.get(field);
    if (kind !== 'text' && kind !== 'integer' && kind !== 'real') throw new StoreError('migration', `table ${name}: the key field ${field} is not a text or number field of the row`);
  }
  const indexes = (spec.indexes ?? []).map((columns) => [...columns]);
  for (const columns of indexes) for (const column of columns) scalar(column, 'the index column');
  const jsonIndexes: JsonIndex[] = (spec.jsonIndexes ?? []).map((index) => ({
    column: index.column, path: index.path,
    ...(index.before === undefined ? {} : { before: [...index.before] }), ...(index.then === undefined ? {} : { then: [...index.then] }),
  }));
  for (const index of jsonIndexes) {
    if (layout.get(index.column) !== 'json') throw new StoreError('migration', `table ${name}: the JSON index's column ${index.column} is not a JSON field of the row`);
    for (const column of [...(index.before ?? []), ...(index.then ?? [])]) scalar(column, "the JSON index's column");
  }
  const parts = (row: Readonly<Record<string, unknown>>): string => compositeKey(...fields.map((field) => String(row[field])));
  const def: RowDef<Row, KeyOfFields<Row, F>> = {
    row: spec.row,
    rowKey: (row) => parts(asRecord(row)),
    // a one-field key is the field's value; several are the fields by name
    key: (key) => (fields.length === 1 ? String(key) : parts(asRecord(key))),
  };
  return { extension, table, name, key: fields, layout, indexes, jsonIndexes, def };
}

/** A row or a key's parts seen as plain fields. */
function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null) throw new StoreError('invalid-row', `expected the key's fields, not ${JSON.stringify(value)}`);
  return Object.fromEntries(Object.entries(value));
}
