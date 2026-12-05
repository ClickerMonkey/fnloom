/**
 * The SQL SQLite writes its own way (`StoreSql`, `driver.ts`): column types, JSON values and array elements, contains,
 * column introspection, null placement in an order, concatenation, upserts and generated keys.
 */
import { type FilterValue } from '@fnloom/core';
import { type ColumnDefinitionBuilder, type RawBuilder, type SqlBool, sql } from 'kysely';
import { z } from 'zod';
import type { StoreSql } from './driver.ts';
import type { ColumnKind } from './schema.ts';

/** How each column kind is declared in SQLite. */
export const SQLITE_COLUMN_TYPES = { text: 'text', integer: 'integer', real: 'real', bool: 'integer', json: 'text' } as const satisfies Record<ColumnKind, string>;

const ColumnInfo = z.object({ name: z.string() });

/** The SQL SQLite writes its own way. */
export const SQLITE_SQL: StoreSql = {
  columnTypes: SQLITE_COLUMN_TYPES,
  // JSON booleans and bool columns read back as 1 and 0
  cell: (value: FilterValue): string | number => (typeof value === 'boolean' ? (value ? 1 : 0) : value),
  jsonValue: (column, path) => sql`json_extract(${column}, ${path})`,
  // a JSON string reads back as its text already
  jsonText: (column, path) => sql`json_extract(${column}, ${path})`,
  anyElement: (column, path, match): RawBuilder<SqlBool> =>
    sql<SqlBool>`exists (select 1 from json_each(${column}, ${path}) as e where ${match(sql`${sql.ref('e.value')}`)})`,
  containsText: (value, needle) => sql<SqlBool>`instr(lower(cast(${value} as text)), ${needle.toLowerCase()}) > 0`,
  columns: async (db, table) => {
    const result = await sql`select name from pragma_table_info(${table})`.execute(db);
    return new Set(result.rows.map((row) => ColumnInfo.parse(row).name));
  },
  order: (value, direction) => (direction === 'asc' ? sql`${value} asc nulls first` : sql`${value} desc nulls last`),
  concat: (a, b) => sql`(${a} || ${b})`,
  upsert: async (db, { table, key, rows, conflict }) => {
    if (rows.length === 0) return 0n;
    const result = await db
      .insertInto(table)
      .values([...rows])
      .onConflict((oc) => (conflict === 'nothing'
        ? oc.column(key).doNothing()
        : oc.column(key).doUpdateSet((eb) => Object.fromEntries(conflict.update.map((column) => [column, eb.ref(`excluded.${column}`)])))))
      .executeTakeFirst();
    return result.numInsertedOrUpdatedRows ?? 0n;
  },
  // an `integer primary key` left out of an insert gets a fresh rowid
  generatedKey: (column: ColumnDefinitionBuilder) => column.primaryKey(),
};
