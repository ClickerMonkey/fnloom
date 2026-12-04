/**
 * Vectors in a store, one small API on every engine (`ctx.store.vectors(name)`), cosine distance everywhere:
 * - **SQLite:** a sqlite-vec `vec0` table, `_vec_<name>(key text primary key, embedding float[N] distance_metric=cosine)`;
 * - **Postgres:** a pgvector table, `_vec_<name>(key text primary key, embedding vector(N))`, searched with `<=>`;
 * - **SQL Server 2025:** `_vec_<name>([key] nvarchar(450) primary key, embedding vector(N))`, searched with
 *   `VECTOR_DISTANCE('cosine', ...)`.
 *
 * A migration makes a set (`db.vectors.create(name, { dimensions })`); each set's size is kept in `_store_vectors`, so
 * a vector of another size is refused before it reaches the database. Vectors go to the database as JSON text
 * (`[0.1, 0.2]`), which every engine reads as a vector, so they ride the link like any other parameter.
 */
import { sql, type Kysely, type RawBuilder } from 'kysely';
import { VECTOR_DIMENSIONS_MAX, type StoreEngine } from '@fnloom/core';
import { z } from 'zod';
import type { StoreVectors, VectorHit } from '../../store.ts';

/** A vector set's name: it becomes part of a table name, so it is a plain identifier. */
export const VectorSetName = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/, 'A vector set name is lowercase letters, digits and underscores, starting with a letter.');

/** The bookkeeping table of vector sets and their sizes. */
export const VECTORS_TABLE = '_store_vectors';

/** A row of `_store_vectors`. */
const VectorSetRow = z.object({ name: z.string(), dimensions: z.coerce.number().int().min(1) });
/** A row a nearest search gives. */
const HitRow = z.object({ key: z.string(), distance: z.coerce.number() });

/** Any Kysely over a store, typed loosely: vectors are raw SQL and never use the system's table types. */
export type AnyKysely = Kysely<Record<string, Record<string, unknown>>>;

/** Where a store's tables are: its engine, and for an external store its schema. */
export interface StorePlace {
  readonly engine: StoreEngine;
  readonly schema?: string | undefined;
}

/** A table of the store, qualified by its schema when it has one. */
export function storeTable(place: StorePlace, name: string): RawBuilder<unknown> {
  return place.schema === undefined ? sql.table(name) : sql.table(`${place.schema}.${name}`);
}

/** The table a vector set lives in. */
function setTable(place: StorePlace, name: string): RawBuilder<unknown> {
  return storeTable(place, `_vec_${VectorSetName.parse(name)}`);
}

/** A vector as JSON text, checked: finite numbers of the set's size. */
function vectorText(name: string, dimensions: number, vector: readonly number[]): string {
  if (vector.length !== dimensions) { throw new Error(`Vector set ${name} holds vectors of ${dimensions} numbers; this one has ${vector.length}.`); }
  if (!vector.every(Number.isFinite)) { throw new Error(`Vector set ${name}: a vector holds a value that isn't a finite number.`); }
  return JSON.stringify(vector);
}

/** Similarity in [0, 1] from cosine distance in [0, 2]. */
export const similarity = (distance: number): number => Math.min(1, Math.max(0, 1 - distance));

/**
 * Whether one of the store's tables is there. Asked of the database's own catalog rather than written as
 * `create table if not exists`, which SQL Server doesn't take.
 */
export async function hasTable(db: AnyKysely, place: StorePlace, name: string): Promise<boolean> {
  const found = place.engine === 'sqlite'
    ? await sql`select 1 as found from sqlite_master where type = 'table' and name = ${name}`.execute(db)
    : await sql`select 1 as found from information_schema.tables where table_schema = ${place.schema ?? ''} and table_name = ${name}`.execute(db);
  return found.rows.length > 0;
}

/** Make the bookkeeping table if it isn't there. */
export async function ensureVectorsTable(db: AnyKysely, place: StorePlace): Promise<void> {
  if (await hasTable(db, place, VECTORS_TABLE)) { return; }
  await db.schema.createTable(VECTORS_TABLE)
    .addColumn('name', 'varchar(64)', (c) => c.primaryKey())
    .addColumn('dimensions', 'integer', (c) => c.notNull())
    .execute();
}

/** The size of a vector set, or why there is none. */
async function sizeOf(db: AnyKysely, name: string): Promise<number> {
  const row = await db.selectFrom(VECTORS_TABLE).select(['name', 'dimensions']).where('name', '=', name).executeTakeFirst();
  if (row === undefined) { throw new Error(`The store has no vector set ${name}: a migration makes it with db.vectors.create('${name}', { dimensions }).`); }
  return VectorSetRow.parse(row).dimensions;
}

/**
 * Make a vector set of a size (in a migration). Making one that is there at the same size does nothing; at another
 * size it is refused, since its vectors could no longer be compared: drop it first.
 */
export async function createVectorSet(db: AnyKysely, place: StorePlace, name: string, dimensions: number): Promise<void> {
  VectorSetName.parse(name);
  const most = VECTOR_DIMENSIONS_MAX[place.engine];
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > most) { throw new Error(`Vector set ${name}: dimensions must be a whole number from 1 to ${most} on ${place.engine}, not ${dimensions}.`); }
  await ensureVectorsTable(db, place);
  const found = await db.selectFrom(VECTORS_TABLE).select(['name', 'dimensions']).where('name', '=', name).executeTakeFirst();
  if (found !== undefined) {
    const size = VectorSetRow.parse(found).dimensions;
    if (size === dimensions) { return; }
    throw new Error(`Vector set ${name} is made with ${size} dimensions, not ${dimensions}: drop it (db.vectors.drop) before making it again.`);
  }
  const table = setTable(place, name);
  const size = sql.raw(String(dimensions));
  switch (place.engine) {
    case 'sqlite':
      await sql`create virtual table ${table} using vec0(key text primary key, embedding float[${size}] distance_metric=cosine)`.execute(db);
      break;
    case 'postgres':
      await sql`create extension if not exists vector`.execute(db).catch(() => undefined);
      await sql`create table ${table} (key text primary key, embedding vector(${size}) not null)`.execute(db);
      break;
    case 'sqlserver':
      await sql`create table ${table} ([key] nvarchar(450) not null primary key, embedding vector(${size}) not null)`.execute(db);
      break;
  }
  await db.insertInto(VECTORS_TABLE).values({ name, dimensions }).execute();
}

/** Drop a vector set and its vectors (in a migration). */
export async function dropVectorSet(db: AnyKysely, place: StorePlace, name: string): Promise<void> {
  VectorSetName.parse(name);
  await ensureVectorsTable(db, place);
  await sql`drop table if exists ${setTable(place, name)}`.execute(db);
  await db.deleteFrom(VECTORS_TABLE).where('name', '=', name).execute();
}

/** The vectors of one set, on an executor (the store, or a transaction of it). */
export function vectorSet(db: AnyKysely, place: StorePlace, name: string): StoreVectors {
  const table = setTable(place, name);
  return {
    async upsert(key: string, vector: readonly number[]): Promise<void> {
      const text = vectorText(name, await sizeOf(db, name), vector);
      switch (place.engine) {
        case 'sqlite':
          // vec0 has no upsert: replace by deleting first
          await sql`delete from ${table} where key = ${key}`.execute(db);
          await sql`insert into ${table} (key, embedding) values (${key}, ${text})`.execute(db);
          return;
        case 'postgres':
          await sql`insert into ${table} (key, embedding) values (${key}, ${text}::vector) on conflict (key) do update set embedding = excluded.embedding`.execute(db);
          return;
        case 'sqlserver':
          await sql`delete from ${table} where [key] = ${key}`.execute(db);
          await sql`insert into ${table} ([key], embedding) values (${key}, cast(${text} as vector(${sql.raw(String(vector.length))})))`.execute(db);
          return;
      }
    },
    async remove(keys: string | readonly string[]): Promise<void> {
      const list = typeof keys === 'string' ? [keys] : [...keys];
      if (list.length === 0) { return; }
      const column = place.engine === 'sqlserver' ? sql.raw('[key]') : sql.raw('key');
      await sql`delete from ${table} where ${column} in (${sql.join(list)})`.execute(db);
    },
    async nearest(vector: readonly number[], options: { readonly k?: number; readonly keys?: readonly string[] } = {}): Promise<VectorHit[]> {
      const dimensions = await sizeOf(db, name);
      const text = vectorText(name, dimensions, vector);
      const k = Math.max(1, Math.min(4096, Math.floor(options.k ?? 10)));
      const keys = options.keys === undefined ? undefined : [...options.keys];
      if (keys?.length === 0) { return []; }
      const rows = await nearestRows(db, place, table, text, dimensions, k, keys);
      return rows.map((row) => HitRow.parse(row)).map((hit) => ({ key: hit.key, distance: hit.distance, score: similarity(hit.distance) }));
    },
  };
}

/** The `k` nearest rows (key and distance), on one engine; among `keys` when given. */
async function nearestRows(db: AnyKysely, place: StorePlace, table: RawBuilder<unknown>, text: string, dimensions: number, k: number, keys: string[] | undefined): Promise<unknown[]> {
  switch (place.engine) {
    case 'sqlite': {
      // sqlite-vec applies an `in` list after the KNN's k, so a listed search measures the listed rows directly
      const result = keys === undefined
        ? await sql`select key, distance from ${table} where embedding match ${text} and k = ${k} order by distance`.execute(db)
        : await sql`select key, vec_distance_cosine(embedding, ${text}) as distance from ${table} where key in (${sql.join(keys)}) order by distance limit ${k}`.execute(db);
      return result.rows;
    }
    case 'postgres': {
      const among = keys === undefined ? sql`` : sql`where key in (${sql.join(keys)})`;
      const result = await sql`select key, embedding <=> ${text}::vector as distance from ${table} ${among} order by distance limit ${k}`.execute(db);
      return result.rows;
    }
    case 'sqlserver': {
      const among = keys === undefined ? sql`` : sql`where [key] in (${sql.join(keys)})`;
      const size = sql.raw(String(dimensions));
      const result = await sql`select top (${k}) [key] as [key], vector_distance('cosine', embedding, cast(${text} as vector(${size}))) as distance from ${table} ${among} order by distance`.execute(db);
      return result.rows;
    }
  }
}
