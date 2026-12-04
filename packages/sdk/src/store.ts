/**
 * A system's own store, as its contract declares it and as its code sees it. Safe to import anywhere: only types come
 * from Kysely here; the runtime (opening the store, migrations, the dialects) is in `@fnloom/sdk/server`.
 *
 * ```ts
 * export const notes = system('notes', { description: 'Keeps notes.' })
 *   .with({ store: store({ description: 'Notes and their embeddings.', vectors: true }) });
 *
 * export const createImpl = () => notes.implement<NotesDb>({
 *   fns: { add: { async run({ title }, ctx) { await ctx.store.insertInto('notes').values({ id, title }).execute(); … } } },
 * });
 * ```
 *
 * `ctx.store` is Kysely over the store's tables (the interface the system writes for them), plus `vectors(name)`. The
 * same code runs on every placement: SQLite with the system, SQLite on the hub (statements travel over the link), or
 * Postgres and SQL Server.
 */
import { StoreDecl, type StoreEngine } from '@fnloom/core';
import type { z } from 'zod';
import type { Kysely, Transaction } from 'kysely';

/**
 * Declare the system's store (`.with({ store: store({ ... }) })`): what it holds, whether it keeps vectors, and the
 * engines it may run on (default every one; `['sqlite']` keeps it on the hub or with the system). Its migrations are
 * the server's (`serve(..., { store: { migrations } })`).
 */
export function store(input: z.input<typeof StoreDecl>): StoreDecl {
  return StoreDecl.parse(input);
}

/** A row of `_store_migrations`, the table every store keeps its applied migrations in. */
export interface StoreMigrationRow {
  /** The migration's id. */
  name: string;
  /** When it ran, as ISO text (Kysely's own column). */
  timestamp: string;
  /** The checksum of its code when it ran: a later change to it is refused. */
  checksum: string | null;
}

/**
 * The tables every store has, which a system's own table interface extends (`interface NotesDb extends StoreDb`). The
 * SDK keeps them; a system reads them at most.
 */
export interface StoreDb {
  _store_migrations: StoreMigrationRow;
}

/** One vector found near another: its key, its cosine distance (0 the same, 2 opposite) and a similarity score in [0, 1]. */
export interface VectorHit {
  readonly key: string;
  readonly distance: number;
  readonly score: number;
}

/**
 * A named set of vectors in the store (`ctx.store.vectors('note_text')`), each kept under a text key, all of the size
 * its migration made it with (`db.vectors.create(name, { dimensions })`). On SQLite it is a sqlite-vec `vec0` table,
 * on Postgres a pgvector column, on SQL Server 2025 a `VECTOR` column; distance is cosine everywhere.
 */
export interface StoreVectors {
  /** Add or replace the vector kept under `key`. */
  upsert(key: string, vector: readonly number[]): Promise<void>;
  /** Remove the vectors under these keys (missing ones are skipped). */
  remove(keys: string | readonly string[]): Promise<void>;
  /** The `k` nearest (default 10), nearest first; with `keys`, only among those. */
  nearest(vector: readonly number[], options?: { readonly k?: number; readonly keys?: readonly string[] }): Promise<VectorHit[]>;
}

/** A transaction on the store: Kysely's, plus vectors in the same transaction. */
export type StoreTransaction<Db> = Transaction<Db> & {
  vectors(name: string): StoreVectors;
};

/** `ctx.store.transaction()`: run a function in one transaction; it commits when the function resolves, else rolls back. */
export interface StoreTransactionBuilder<Db> {
  execute<T>(fn: (tx: StoreTransaction<Db>) => Promise<T>): Promise<T>;
}

/**
 * `ctx.store`: Kysely over the store's tables (`Db`), the same in every placement, plus its vectors. Its transactions
 * carry vectors too. On the hub a transaction holds the store's file for itself under a lease (30 s by default between
 * statements); a quiet one is rolled back.
 */
export type SystemStore<Db> = Omit<Kysely<Db>, 'transaction'> & {
  /** The engine it runs on. */
  readonly engine: StoreEngine;
  transaction(): StoreTransactionBuilder<Db>;
  vectors(name: string): StoreVectors;
};

