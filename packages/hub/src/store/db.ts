/**
 * The database handle every part of the store works through, whatever the driver: Kysely over the stored tables, and
 * the scope a piece of work runs in (the whole store, or one open transaction). The driver makes the scopes (the SQLite
 * driver's are in `sqlite-connection.ts`).
 *
 * Kysely sees the hub tables structurally (any table, any column, cells of SQL values) because their names and
 * columns are derived from core's schemas at runtime; the typing that matters is the row schema each cell set is
 * parsed with on the way out. The store's own bookkeeping tables (`AuxDb`) are named, so their columns are checked.
 */
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { AuxDb } from './auxTables.ts';

/** A value as SQLite stores it. */
export type Cell = string | number | bigint | Uint8Array | null;

/** A row as the database returns it, before it is decoded and parsed. */
export interface StoredRow {
  [column: string]: Cell;
}

/** The database as Kysely sees it: the bookkeeping tables by name, and any other table of stored rows. */
export interface StoredDb extends AuxDb {
  [table: string]: StoredRow;
}

/** Kysely over the stored tables. */
export type Db = Kysely<StoredDb>;

/** Parses a raw cell read with `sql` (Kysely types raw rows by assertion, so they are checked here instead). */
export const CellSchema = z.union([z.string(), z.number(), z.bigint(), z.instanceof(Uint8Array), z.null()]);

/** Where a piece of store work runs: the whole store, or inside one transaction. */
export interface Scope {
  /** The executor: Kysely on the store, or the open transaction. */
  readonly db: Db;
  /** Whether this scope is a transaction (work in it commits or rolls back together). */
  readonly inTransaction: boolean;
  /** Run `fn` atomically: in a new transaction on the store, in a savepoint inside a transaction. */
  atomic<T>(fn: (scope: Scope) => Promise<T>): Promise<T>;
  /**
   * Run synchronous work on the raw connection with nothing else using it. On the store this waits for the
   * connection (so it never lands inside someone's open transaction); inside a transaction it runs at once, as part
   * of it.
   */
  exclusive<T>(fn: () => T): Promise<T>;
}
