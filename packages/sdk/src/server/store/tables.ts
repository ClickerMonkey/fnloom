/**
 * A typed view of some of a store's tables, whatever table interface the store itself is typed by. A part of a system
 * that keeps tables of its own in the store (an index, a queue) types them with its own interface over `ctx.store`'s
 * executor, so it needs neither the system's whole `Db` nor a cast:
 *
 * ```ts
 * interface IndexTables { snapshots: { key: string; at: number } }
 * const rows = await storeTables<IndexTables>(ctx.store).selectFrom('snapshots').selectAll().execute();
 * await ctx.store.transaction().execute((tx) => storeTables<IndexTables>(tx).deleteFrom('snapshots').execute());
 * ```
 *
 * The view runs on the store's own executor, so its statements go where the store's do (with the system, over the
 * link to the hub, or to Postgres or SQL Server) with its plugins (portable types, the external schema).
 */
import { QueryCreator, type QueryExecutor } from 'kysely';
import type { StoreEngine } from '@fnloom/core';

/** What a view of a store needs: its engine, its query executor and its transactions. `ctx.store` is one. */
export interface StoreSource {
  readonly engine: StoreEngine;
  getExecutor(): QueryExecutor;
  transaction(): { execute<T>(fn: (tx: { getExecutor(): QueryExecutor }) => Promise<T>): Promise<T> };
}

/** Kysely's query builders over a store or one of its transactions (`ctx.store`, a `tx`), typed by `T`. */
export function storeTables<T>(source: { getExecutor(): QueryExecutor }): QueryCreator<T> {
  return new QueryCreator<T>({ executor: source.getExecutor() });
}
