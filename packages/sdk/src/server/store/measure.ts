/**
 * Measuring a store for the admin's Storage panel: each table's row count (at most `STORE_TABLES_SHOWN`), and for a
 * SQLite file its size. A store with the system measures itself; an external database lists the tables of its schema
 * from `information_schema` (Postgres and SQL Server both have it) and isn't sized. A store on the hub is measured by
 * the hub, which holds the file.
 */
import { sql } from 'kysely';
import { STORE_TABLES_SHOWN, isStoreBookkeeping, userTables, type StoreMeasure, type StoreTableCount } from '@fnloom/core';
import { z } from 'zod';
import { storeTable, type AnyKysely, type StorePlace } from './vectors.ts';

/** A row of `sqlite_master`. */
const MasterRow = z.object({ name: z.string(), type: z.string(), sql: z.string().nullable() });

/** A count, which Postgres gives as text (a bigint) and the others as a number. */
const CountRow = z.object({ n: z.union([z.number(), z.string(), z.bigint()]) });

/** A table's name from `information_schema.tables`. */
const NameRow = z.object({ name: z.string() });

/** The rows of each named table, the first `STORE_TABLES_SHOWN` of them. */
async function countTables(db: AnyKysely, place: StorePlace, names: readonly string[]): Promise<{ tables: StoreTableCount[]; more: boolean }> {
  const tables: StoreTableCount[] = [];
  for (const name of names.slice(0, STORE_TABLES_SHOWN)) {
    const result = await sql`select count(*) as n from ${storeTable(place, name)}`.execute(db);
    tables.push({ name, rows: Number(CountRow.parse(result.rows[0] ?? { n: 0 }).n) });
  }
  return { tables, more: names.length > STORE_TABLES_SHOWN };
}

/** Measure a SQLite store: its tables from `sqlite_master` (`userTables`), and its file's size as `bytes` gives it. */
export async function measureSqlite(db: AnyKysely, bytes: () => Promise<number>, now: number): Promise<StoreMeasure> {
  const master = await sql`select name, type, sql from sqlite_master`.execute(db);
  const names = userTables(z.array(MasterRow).parse(master.rows));
  const { tables, more } = await countTables(db, { engine: 'sqlite' }, names);
  return { bytes: await bytes(), tables, at: now, ...(more ? { more } : {}) };
}

/** Measure an external store: the base tables of its schema (the store's own bookkeeping left out); no size. */
export async function measureExternal(db: AnyKysely, place: StorePlace & { readonly schema: string }, now: number): Promise<StoreMeasure> {
  const listed = await sql`select table_name as name from information_schema.tables where table_schema = ${place.schema} and table_type = 'BASE TABLE' order by table_name`.execute(db);
  const names = z.array(NameRow).parse(listed.rows).map((row) => row.name).filter((name) => !isStoreBookkeeping(name));
  const { tables, more } = await countTables(db, place, names);
  return { tables, at: now, ...(more ? { more } : {}) };
}
